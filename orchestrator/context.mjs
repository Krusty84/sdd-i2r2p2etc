/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { Idea2GoError } from "../core/errors.mjs";
import { digest, readProjectText, resolveProjectPath } from "../core/storage/project-root.mjs";

/**
 * Builds the agent-independent stage context: the isolated workspace content
 * and the normalized message every adapter delivers to its CLI.
 *
 * The agent only sees the workspace. Idea2Go copies approved upstream
 * documents, the canonical template, the instructions file and the current
 * draft into it. Nothing outside the workspace is writable by design, and
 * Idea2Go never copies project files back without validation.
 */

export async function stageInstructions(pluginRoot, stageId) {
  try {
    return await readFile(path.join(pluginRoot, "instructions", `${stageId}.md`), "utf8");
  } catch (error) {
    throw new Idea2GoError(
      "IDEA2GO-INTERNAL-003",
      `Missing stage instructions for ${stageId} in ${pluginRoot}/instructions. Reinstall Idea2Go.`
    );
  }
}

export function upstreamStages(workflow, currentStageId) {
  return workflow.stages.slice(0, workflow.stages.findIndex(stage => stage.id === currentStageId));
}

async function writeWorkspaceFile(workspace, relative, content) {
  const target = path.join(workspace, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

/**
 * Refreshes the isolated workspace before a turn.
 *
 * - The instructions and template are always refreshed from the installed kit.
 * - Approved upstream artifacts are copied into the workspace every turn.
 * - The current draft is seeded from the project only when the project copy
 *   changed since the last seed or save; otherwise the agent's workspace copy
 *   (which may hold newer, not yet saved work) is kept.
 *
 * Returns the workspace draft content (or null).
 */
export async function prepareWorkspace({ projectRoot, pluginRoot, workflow, status, currentStageId, run }) {
  const stage = workflow.stages.find(item => item.id === currentStageId);
  const workspace = run.workspace;
  const templateName = path.basename(stage.template);

  const instructions = await stageInstructions(pluginRoot, stage.id);
  await writeWorkspaceFile(workspace, "AGENTS.md", instructions);
  await writeWorkspaceFile(workspace, path.join("templates", templateName),
    await readFile(await resolveProjectPath(projectRoot, path.join(pluginRoot, stage.template)), "utf8"));

  for (const upstream of upstreamStages(workflow, currentStageId)) {
    if (status.stages[upstream.id].state !== "approved") continue;
    await writeWorkspaceFile(workspace, upstream.artifact,
      await readProjectText(projectRoot, upstream.artifact));
  }

  const projectDraft = await readProjectText(projectRoot, stage.artifact, true);
  const projectDigest = projectDraft === null ? null : digest(projectDraft);
  let workspaceDraft = null;
  try {
    workspaceDraft = await readFile(path.join(workspace, stage.artifact), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  if (workspaceDraft === null || run.projectDraftDigest !== projectDigest) {
    if (projectDraft !== null) {
      await writeWorkspaceFile(workspace, stage.artifact, projectDraft);
      workspaceDraft = projectDraft;
    } else if (workspaceDraft !== null && run.projectDraftDigest === null) {
      // A fresh run without a project draft keeps nothing from an older run.
      workspaceDraft = null;
    }
    run.projectDraftDigest = projectDigest;
  }

  return { workspaceDraft, instructions };
}

export async function readWorkspaceDraft(workspace, artifact) {
  try {
    return await readFile(path.join(workspace, artifact), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// The text recorded in the transcript and rendered for an empty user input.
// One shared definition: the dialogue window compares transcript entries
// against exactly this string.
export function effectiveUserMessage(userMessage) {
  return userMessage === "" ? "(Continue the stage work.)" : userMessage;
}

// The conservative fallback context window (tokens) when neither the
// configuration nor the adapter knows the selected model's limit.
export const DEFAULT_CONTEXT_WINDOW_TOKENS = 32768;
// The share of the window kept free for the agent's reply and its work.
export const RESERVED_OUTPUT_TOKEN_RATIO = 0.25;
// The workspace file that always holds the complete stored dialogue; the
// agent message points here whenever dialogue is omitted.
export const DIALOGUE_ARCHIVE = "prior-dialogue.md";

// Deterministic token estimate, no model call: about three characters per
// token. Overestimating tokens is safe (the restored window shrinks); the
// stored history is never shortened.
export function estimateTokens(text) {
  return Math.ceil((text ?? "").length / 3);
}

export async function writeDialogueArchive(workspace, transcript) {
  const body = transcript
    .map(entry => `## ${entry.role} — ${entry.at}\n\n${entry.text}`)
    .join("\n\n");
  await writeWorkspaceFile(workspace, DIALOGUE_ARCHIVE,
    "# Complete Idea2Go dialogue\n\n" +
    "The full interview history stored by Idea2Go for this stage. The most recent " +
    "part is delivered in the agent message; consult this file for the earlier dialogue.\n\n" +
    body + "\n");
}

/**
 * Renders the single message all adapters pass to their CLI. Rendering lives
 * here, not in adapters: every agent receives byte-identical stage context.
 */
export function renderAgentMessage(request) {
  const { stage, instructions, context, userMessage } = request;
  const header = [
    "[Idea2Go stage context]",
    `Stage: ${stage} (${context.currentState})`,
    `Artifact: ${context.artifact}`,
    `Template: ${context.template}`,
    `Internet search: ${context.webSearch ? "allowed" : "disabled"} for this stage`,
    ...(context.registry ? [`Identifier registry of this stage: maxIssued ${context.registry.maxIssued}` +
      (context.registry.activeIds.length ? `, active ${context.registry.activeIds.join(", ")}` : ", no active IDs") +
      (context.registry.retiredIds.length ? `, retired (never reuse) ${context.registry.retiredIds.join(", ")}` : "")] : []),
    ...(context.upstream?.length
      ? [`Approved upstream documents in this workspace: ${context.upstream.map(item => item.artifact).join(", ")}`]
      : [])
  ];
  if (context.restore) {
    header.push("This turn starts a new session. The full context and prior dialogue were restored from Idea2Go data.");
  }
  header.push(
    "Write only the artifact named above. The deterministic Idea2Go runtime controls workflow state; you never approve or reject stages."
  );

  const sections = [header.join("\n"), "", "[Idea2Go stage instructions]", "", instructions];
  if (context.priorDialogue?.length || context.priorDialogueOmitted > 0) {
    sections.push("", "[Prior dialogue restored from Idea2Go data]");
    if (context.priorDialogueOmitted > 0) {
      sections.push(`(${context.priorDialogueOmitted} earlier messages are stored in the Idea2Go history and are omitted here. ` +
        `The complete dialogue is in ${DIALOGUE_ARCHIVE} in this workspace; read it when you need the earlier interview.)`);
    }
    sections.push(...(context.priorDialogue ?? []).map(entry => `${entry.role}: ${entry.text}`));
  }
  sections.push("", "[User message]", effectiveUserMessage(userMessage));
  return sections.join("\n");
}
