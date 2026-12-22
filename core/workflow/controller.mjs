/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { isDeepStrictEqual } from "node:util";
import { formatMessage, Idea2GoError } from "../errors.mjs";
import { findProjectRoot, STATUS, TRACE } from "../storage/project-root.mjs";
import { transition } from "./state-machine.mjs";
import { readStatus } from "../storage/status-store.mjs";
import { readTrace } from "../storage/trace-store.mjs";
import { clearGenerated } from "../traceability/traceability.mjs";
import { commitDecision, recoverTransaction, withProjectLock } from "../storage/transaction.mjs";
import { approvedLinks, assertProjectValid, inspectProject, projectContext } from "../validation/validator.mjs";

function formatNextStep(status, workflow, messages) {
  const stage = workflow.stages.find(item => item.id === status.currentStage);
  const state = status.stages[status.currentStage].state;

  if (state === "draft") {
    return formatMessage(messages, "nextDraft", { artifact: stage.artifact });
  }

  return formatMessage(messages, "workflowComplete");
}

function localizedError(error, messages) {
  if (!(error instanceof Idea2GoError)) {
    return error;
  }

  let key = null;
  if (error.code === "IDEA2GO-STATE-003") {
    key = "statusInvalid";
  } else if (error.code.startsWith("IDEA2GO-STATE-")) {
    key = "transitionDenied";
  } else if (error.code.startsWith("IDEA2GO-VALIDATION-")) {
    key = "validationFailed";
  } else if (error.code.startsWith("IDEA2GO-TRACE-")) {
    key = "traceabilityFailed";
  } else if (error.code.startsWith("IDEA2GO-SECURITY-")) {
    key = "securityDenied";
  }

  if (!key) {
    return error;
  }

  const prefix = formatMessage(messages, key);
  return new Idea2GoError(error.code, `${prefix}\n\n${error.message}`, { cause: error });
}

export async function executeControlCommand({ cwd, command, permissionMode = "default", pluginRoot, expectedFiles }) {
  const projectRoot = await findProjectRoot(cwd);
  const context = await projectContext(projectRoot, pluginRoot);
  const { workflow, messages } = context;
  if (permissionMode === "bypassPermissions") {
    throw new Idea2GoError("IDEA2GO-SECURITY-001", formatMessage(messages, "bypassPermissionsDenied"));
  }

  try {
    return await withProjectLock(projectRoot, async () => {
      const recovered = await recoverTransaction(context);
      if (recovered) {
        const { status, result } = recovered;
        return { status, recovered: true, message: formatMessage(messages, result, { revision: status.revision }) };
      }

      const project = await inspectProject(context);
      const { status, documents, proposed, problems, models } = project;
      // Check the snapshot the user reviewed under the same lock as the decision.
      if (expectedFiles && !isDeepStrictEqual(project.files, expectedFiles)) {
        return { status, stale: true };
      }
      // A named stage binds the decision to that stage, whatever the current
      // stage is when the lock is granted. Reject of an approved stage reopens it.
      const { action: requested, stageId: named } = command;
      const stageId = named ?? status.currentStage;
      const action = requested === "reject" && named !== undefined && status.stages[named]?.state === "approved"
        ? "reopen"
        : requested;
      const next = transition({ status, workflow, stageId, action });
      assertProjectValid(project, action === "approve" ? stageId : undefined);
      const changes = new Map();
      const stage = status.stages[stageId];

      if (action === "approve") {
        const document = documents[stageId];
        if (!document) {
          throw new Idea2GoError("IDEA2GO-VALIDATION-001", `Required artifact does not exist: ${stage.artifact}`);
        }
        next.stages[stageId].registry = proposed.stages[stageId].registry;
        if (document.rendered !== document.draft) changes.set(stage.artifact, document.rendered);
      }

      if (action === "reopen") {
        for (const { id, artifact } of workflow.stages) {
          const content = project.files.get(artifact);
          if (!content || id === "idea" || next.stages[id].state === "approved") continue;
          const draft = clearGenerated(content);
          if (draft !== content) changes.set(artifact, draft);
        }
      }

      const trace = { revision: next.revision, links: approvedLinks(next, models) };
      changes.set(TRACE, JSON.stringify(trace, null, 2) + "\n");
      changes.set(STATUS, JSON.stringify(next, null, 2) + "\n");
      await readTrace(TRACE, { ...context, raw: changes.get(TRACE) });
      await readStatus(STATUS, { ...context, raw: changes.get(STATUS) });
      await commitDecision(context, project, changes, next.revision);

      const subsequent = workflow.stages.slice(workflow.stages.findIndex(item => item.id === stageId) + 1);
      const warnings = problems.map(({ file, error }) =>
        formatMessage(messages, "staleArtifact", { file, reason: error.message })
      );
      return {
        message: [
          formatMessage(messages, `${action}Succeeded`, {
            stage: stageId,
            subsequent: subsequent.length
              ? formatMessage(messages, "reapprovalRequired", { stages: subsequent.map(item => item.id).join(", ") })
              : formatMessage(messages, "noSubsequentStages")
          }),
          ...warnings,
          "",
          formatNextStep(next, workflow, messages)
        ].join("\n"),
        status: next
      };
    });
  } catch (error) {
    throw localizedError(error, messages);
  }
}
