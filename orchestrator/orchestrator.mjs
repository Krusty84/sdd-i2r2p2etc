/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { open, mkdir, rename } from "node:fs/promises";
import path from "node:path";

import { AgentError, assertAgentResult } from "../adapters/contract.mjs";
import { Idea2GoError, formatMessage } from "../core/errors.mjs";
import { findProjectRoot } from "../core/storage/project-root.mjs";
import {
  assertNoTransaction, digest, readProjectText, resolveProjectPath
} from "../core/storage/project-root.mjs";
import { readProjectConfig } from "../core/storage/status-store.mjs";
import { withProjectLock } from "../core/storage/transaction.mjs";
import {
  assertProjectValid, inspectProject, projectContext
} from "../core/validation/validator.mjs";
import {
  DEFAULT_CONTEXT_WINDOW_TOKENS, RESERVED_OUTPUT_TOKEN_RATIO,
  effectiveUserMessage, estimateTokens, prepareWorkspace, readWorkspaceDraft, renderAgentMessage,
  upstreamStages, writeDialogueArchive
} from "./context.mjs";
import {
  dialogueWindow, getOrCreateRun, readSessions, recordTurn, saveSessions, switchAgent
} from "./sessions.mjs";

export const DEFAULT_TURN_TIMEOUT_MS = 600000;

/**
 * The external orchestrator. It owns the agent lifecycle, the isolated agent
 * workspace, the multi-step dialogue with the user, and the only path through
 * which an agent draft can enter the project:
 *
 *   agent writes the draft in .agents/runs/<id>/workspace
 *     -> Idea2Go validates it against the real project state
 *     -> Idea2Go saves it into the project
 *
 * Workflow state changes (STATUS, TRACE, revisions) happen exclusively through
 * the deterministic control commands that only the user can initiate
 * (`idea2go approve`, `idea2go reject`). Agent text is never interpreted as a
 * command; a draft is detected by comparing workspace bytes, not by trusting
 * the agent's self-report.
 */
export class Orchestrator {
  #projectRoot;
  #pluginRoot;
  #workflow;
  #messages;
  #config;
  #registry;
  #active = null;

  constructor({ projectRoot, pluginRoot, workflow, messages, config, registry }) {
    this.#projectRoot = projectRoot;
    this.#pluginRoot = pluginRoot;
    this.#workflow = workflow;
    this.#messages = messages;
    this.#config = config;
    this.#registry = registry;
  }

  /** Attaches to the Idea2Go project that contains `cwd`. */
  static async attach({ cwd, registry }) {
    const projectRoot = await findProjectRoot(cwd);
    const context = await projectContext(projectRoot);
    const config = await readProjectConfig(projectRoot);
    return new Orchestrator({ ...context, config, registry });
  }

  get projectRoot() {
    return this.#projectRoot;
  }

  get workflow() {
    return this.#workflow;
  }

  get config() {
    return this.#config;
  }

  /** Cancels the running agent turn, if any. Returns true when a turn was active. */
  async cancel(reason = "cancelled by user") {
    const active = this.#active;
    if (!active) return false;
    return active.adapter.cancel(active.session, reason);
  }

  #context() {
    return {
      projectRoot: this.#projectRoot,
      pluginRoot: this.#pluginRoot,
      workflow: this.#workflow,
      messages: this.#messages
    };
  }

  // The context window of the selected model: an explicit configuration
  // override wins, then the adapter's knowledge of the model, then the
  // conservative fallback.
  async #resolveContextWindow(adapter, agentId) {
    const section = this.#config.agents?.[agentId];
    if (Number.isSafeInteger(section?.contextWindowTokens) && section.contextWindowTokens > 0) {
      return section.contextWindowTokens;
    }
    return (await adapter.getContextWindow(section?.model ?? null)) ?? DEFAULT_CONTEXT_WINDOW_TOKENS;
  }

  // The tokens left for the restored dialogue after the message itself
  // (header, stage instructions, current input), the current artifact in the
  // workspace and the reserved reply capacity. Measured on the message before
  // any dialogue is attached: those parts must always fit.
  #dialogueBudget(request, workspaceDraft, contextWindowTokens) {
    const reservedOutputTokens = Math.floor(contextWindowTokens * RESERVED_OUTPUT_TOKEN_RATIO);
    const messageTokens = estimateTokens(renderAgentMessage(request));
    const artifactTokens = estimateTokens(workspaceDraft ?? "");
    return {
      contextWindowTokens,
      reservedOutputTokens,
      messageTokens,
      artifactTokens,
      inputTokens: estimateTokens(effectiveUserMessage(request.userMessage)),
      dialogueTokens: contextWindowTokens - reservedOutputTokens - messageTokens - artifactTokens
    };
  }

  #buildRequest({ stage, status, instructions, run, restore, userMessage, includeDialogue, contextWindowTokens, workspaceDraft }) {
    const request = {
      stage: stage.id,
      locale: this.#config.locale,
      instructions,
      context: {
        currentState: status.stages[stage.id].state,
        artifact: stage.artifact,
        template: `templates/${path.basename(stage.template)}`,
        webSearch: this.#config.webSearch?.[stage.id] === true,
        restore,
        workspace: run.workspace,
        registry: {
          maxIssued: status.stages[stage.id].registry.maxIssued,
          activeIds: [...status.stages[stage.id].registry.activeIds],
          retiredIds: [...status.stages[stage.id].registry.retiredIds]
        },
        upstream: upstreamStages(this.#workflow, stage.id)
          .filter(upstream => status.stages[upstream.id].state === "approved")
          .map(upstream => ({ stage: upstream.id, artifact: upstream.artifact, state: "approved" }))
      },
      userMessage
    };
    const budget = this.#dialogueBudget(request, workspaceDraft, contextWindowTokens);
    const window = includeDialogue || restore
      ? dialogueWindow(run, {
          currentMessage: effectiveUserMessage(userMessage), budgetTokens: budget.dialogueTokens
        })
      : { dialogue: [], omitted: 0 };
    if (window.dialogue.length) request.context.priorDialogue = window.dialogue;
    if (window.omitted) request.context.priorDialogueOmitted = window.omitted;
    return { request, budget };
  }

  /**
   * Runs one agent turn for the current stage. Returns the outcome; never
   * throws for agent failures that were normalized into a result with
   * type "error".
   */
  async turn({ agentId, userMessage = "", timeoutMs, onProgress }) {
    const context = this.#context();
    const sessions = await readSessions(this.#projectRoot);

    const status = await withProjectLock(this.#projectRoot, async () => {
      // A pending decision journal means the project needs recovery; never
      // read mid-transaction state for a new agent turn.
      await assertNoTransaction(this.#projectRoot);
      const project = await inspectProject(context);
      return project.status;
    }, true);

    const stage = this.#workflow.stages.find(item => item.id === status.currentStage);
    if (status.stages[stage.id].state === "approved") {
      return { workflowComplete: true, message: formatMessage(this.#messages, "workflowComplete") };
    }

    const adapter = this.#registry.get(agentId);
    const detection = await adapter.detect();
    if (!detection.available) {
      throw new AgentError("IDEA2GO-AGENT-003",
        `Agent ${agentId} is not available. Executable ${adapter.manifest.executable} was not found.` +
        (this.#config.agents?.[agentId]?.executable ? "" : " You can set an absolute path with agents.use or in .agents/config.json."));
    }
    const capabilities = await adapter.getCapabilities();

    const run = getOrCreateRun(sessions, { stageId: stage.id, agentId, projectRoot: this.#projectRoot });
    const switched = run.agentId === agentId ? false : switchAgent(run, agentId);
    let restore = switched;

    const { workspaceDraft: seededDraft, instructions } = await prepareWorkspace({
      projectRoot: this.#projectRoot, pluginRoot: this.#pluginRoot,
      workflow: this.#workflow, status, currentStageId: stage.id, run
    });
    const contextWindowTokens = await this.#resolveContextWindow(adapter, agentId);

    const includeDialogue = capabilities.sessionResume === false;
    let { request, budget } = this.#buildRequest({
      stage, status, instructions, run, restore, userMessage, includeDialogue, contextWindowTokens, workspaceDraft: seededDraft
    });

    let session = null;
    let resumed = false;
    if (capabilities.sessionResume && run.nativeSessionId) {
      try {
        session = await adapter.resumeSession(run.nativeSessionId, { workspace: run.workspace });
        resumed = true;
      } catch {
        // The native session is gone (for example the agent's storage was
        // cleared). Restore the context in a new session below.
        restore = true;
      }
    }
    if (!session) {
      // Every fresh native session over prior dialogue is a restoration: the
      // history must be replayed whether the old session was lost, invalid,
      // absent after a restart, or the adapter cannot resume at all.
      if (run.transcript.length > 0) restore = true;
      if (restore) {
        ({ request, budget } = this.#buildRequest({
          stage, status, instructions, run, restore, userMessage, includeDialogue, contextWindowTokens, workspaceDraft: seededDraft
        }));
      }
      session = await adapter.startSession(request);
    }

    // Omitted dialogue never disappears: the complete stored transcript is
    // in the workspace archive the message points to.
    if (request.context.priorDialogueOmitted > 0) {
      await writeDialogueArchive(run.workspace, run.transcript);
    }

    const options = {
      message: renderAgentMessage(request),
      timeoutMs: this.#config.agents?.[agentId]?.timeoutMs ?? timeoutMs ?? DEFAULT_TURN_TIMEOUT_MS,
      onProgress
    };
    await adapter.validateConfig();

    recordTurn(run, "user", effectiveUserMessage(userMessage));
    // The input is durable before the agent runs: a termination during the
    // agent request never loses it.
    await saveSessions(this.#projectRoot, sessions);
    if (budget.dialogueTokens < 0) {
      // The message itself (instructions, artifact or input) cannot fit the
      // model's window; the input stays stored and the turn is refused.
      throw new AgentError("IDEA2GO-AGENT-007",
        `This turn does not fit the model context window of ${budget.contextWindowTokens} tokens ` +
        `(reply reserve ${budget.reservedOutputTokens}; stage message ~${budget.messageTokens} tokens, ` +
        `of which the user input is ~${budget.inputTokens}; current artifact ~${budget.artifactTokens} tokens). ` +
        "Shorten the user message or the current artifact, or use a model with a larger context window " +
        "(agents.<id>.contextWindowTokens overrides the estimate). The message is kept in the stored history.");
    }
    this.#active = { adapter, session };
    let result;
    try {
      result = await adapter.sendMessage(session, request, options);
      await assertAgentResult(result);
    } catch (error) {
      if (error instanceof AgentError && resumed) {
        // A resumed turn failed; never resume the same broken session twice.
        run.nativeSessionId = null;
        await saveSessions(this.#projectRoot, sessions);
        throw new AgentError(error.code, `${error.message}\n\n${formatMessage(this.#messages, "sessionLostRestoreHint")}`);
      }
      throw error;
    } finally {
      this.#active = null;
    }

    recordTurn(run, "agent", result.content);
    if (result.sessionId) run.nativeSessionId = result.sessionId;
    // The reply is durable as soon as it arrives.
    await saveSessions(this.#projectRoot, sessions);

    const outcome = {
      result,
      stage: stage.id,
      artifact: stage.artifact,
      restored: !resumed && restore,
      resumed,
      savedDraft: false,
      validationErrors: []
    };

    // Draft detection compares bytes. The agent's reported type never
    // influences whether a project file changes.
    const workspaceDraft = await readWorkspaceDraft(run.workspace, stage.artifact);
    const projectDraft = await readProjectText(this.#projectRoot, stage.artifact, true);
    if (workspaceDraft !== null && workspaceDraft !== projectDraft) {
      try {
        await this.#saveDraft(stage, workspaceDraft, run);
        run.projectDraftDigest = digest(workspaceDraft);
        outcome.savedDraft = true;
      } catch (error) {
        if (error instanceof Idea2GoError && error.code === "IDEA2GO-STATE-004") {
          outcome.draftConflict = true;
        } else {
          outcome.validationErrors.push(error.message);
        }
      }
    }

    await saveSessions(this.#projectRoot, sessions);
    return outcome;
  }

  /**
   * The only write path from an agent workspace into the project. Validates
   * the draft against the real project state (approved documents included)
   * before anything is written, and refuses concurrent project changes.
   */
  async #saveDraft(stage, content, run) {
    const context = this.#context();
    await withProjectLock(this.#projectRoot, async () => {
      await assertNoTransaction(this.#projectRoot);
      const status = (await inspectProject(context)).status;
      if (status.stages[stage.id].state !== "draft") {
        throw new Idea2GoError("IDEA2GO-STATE-004", `${stage.id} is not in draft state.`);
      }
      const current = await readProjectText(this.#projectRoot, stage.artifact, true);
      if ((current === null ? null : digest(current)) !== run.projectDraftDigest) {
        throw new Idea2GoError("IDEA2GO-STATE-004",
          `${stage.artifact} changed outside this turn. Nothing was saved; the next turn re-reads the project.`);
      }
      const project = await inspectProject({
        ...context, overrides: new Map([[stage.artifact, content]])
      });
      assertProjectValid(project, stage.id);

      const target = await resolveProjectPath(this.#projectRoot, stage.artifact);
      await mkdir(path.dirname(target), { recursive: true });
      const temporary = `${target}.idea2go-draft.tmp`;
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(content, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, target);
      const directory = await open(path.dirname(target), "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    });
  }
}
