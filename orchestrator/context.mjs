/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { readFile } from "node:fs/promises";
import path from "node:path";

import { Idea2GoError } from "../core/errors.mjs";
import { digest, readProjectText, resolveProjectPath } from "../core/storage/project-root.mjs";
import { secureReadFile, secureWriteFile } from "../core/storage/secure-fs.mjs";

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

// Every orchestrator write inside the isolated workspace goes through the
// boundary-enforcing mechanism: no symlink, hard link, or special file is
// ever written through, and no path can leave the workspace.
function writeWorkspaceFile(workspace, relative, content) {
  return secureWriteFile(workspace, relative, content);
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
 * Returns the workspace draft content (or null) and the project draft digest
 * as of this seed. The caller persists the digest through the session update
 * mechanism; this function never writes session state.
 */
export async function prepareWorkspace({ projectRoot, pluginRoot, workflow, status, currentStageId, workspace, projectDraftDigest }) {
  const stage = workflow.stages.find(item => item.id === currentStageId);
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
  const newProjectDigest = projectDraft === null ? null : digest(projectDraft);
  let workspaceDraft = await readWorkspaceDraft(workspace, stage.artifact);

  if (workspaceDraft === null || projectDraftDigest !== newProjectDigest) {
    if (projectDraft !== null) {
      await writeWorkspaceFile(workspace, stage.artifact, projectDraft);
      workspaceDraft = projectDraft;
    } else if (workspaceDraft !== null && projectDraftDigest === null) {
      // A fresh run without a project draft keeps nothing from an older run.
      workspaceDraft = null;
    }
    projectDraftDigest = newProjectDigest;
  }

  return { workspaceDraft, instructions, projectDraftDigest };
}

// Reads the agent's draft through the boundary mechanism: a symlink, a
// hard link, or a special file planted in place of the draft is refused
// instead of being read.
export function readWorkspaceDraft(workspace, artifact) {
  return secureReadFile(workspace, artifact);
}

// The text recorded in the transcript and rendered for an empty user input.
// One shared definition: the dialogue window compares transcript entries
// against exactly this string.
export function effectiveUserMessage(userMessage) {
  return userMessage === "" ? "(Continue the stage work.)" : userMessage;
}

// The workspace file that holds the complete stored dialogue of the stage.
// It is the only delivery channel for the history: the agent message carries
// a reference to it, never the dialogue itself.
export const DIALOGUE_ARCHIVE = "prior-dialogue.md";

export async function writeDialogueArchive(workspace, transcript) {
  const body = transcript
    .map(entry => `## ${entry.role} — ${entry.at}\n\n${entry.text}`)
    .join("\n\n");
  await writeWorkspaceFile(workspace, DIALOGUE_ARCHIVE,
    "# Complete Idea2Go dialogue\n\n" +
    "The full interview history stored by Idea2Go for this stage. " +
    "The current user message is delivered in the agent message; read this file for the earlier dialogue.\n\n" +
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
    header.push("This turn starts a new session. The stage context was restored from Idea2Go data.");
  }
  header.push(
    "Write only the artifact named above. The deterministic Idea2Go runtime controls workflow state; you never approve or reject stages."
  );

  const sections = [header.join("\n"), "", "[Idea2Go stage instructions]", "", instructions];
  if (context.restore) {
    // The restored dialogue is never embedded: the agent reads it from the
    // workspace files below and manages the context window itself.
    sections.push("", "Restore the stage context using the available workspace files:", "",
      ...context.restoreFiles.map(file => `- ${file}`), "",
      "Read the relevant files before continuing.",
      "Manage the context window using your native mechanisms.");
  }
  sections.push("", "[User message]", effectiveUserMessage(userMessage));
  return sections.join("\n");
}
