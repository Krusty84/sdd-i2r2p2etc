import { readFile } from "node:fs/promises";
import path from "node:path";

import { formatMessage, Idea2GoError } from "./errors.mjs";
import {
  assertApprovedArtifactUnchanged,
  recordApprovalIdentifiers
} from "./identity-registry.mjs";
import { findProjectRoot } from "./project-root.mjs";
import { transition } from "./state-machine.mjs";
import {
  loadRuntimeMessages,
  loadWorkflow,
  PLUGIN_ROOT,
  readStatus,
  withStatusLock,
  writeStatusAtomic
} from "./status-store.mjs";
import {
  assertStoredTraceMatches,
  readTrace,
  writeTraceAtomic
} from "./trace-store.mjs";
import { validateArtifact } from "./validator.mjs";

function formatNextStep(status, workflow, messages) {
  const stage = workflow.stages.find(item => item.id === status.currentStage);
  const state = status.stages[status.currentStage].state;

  if (state === "draft") {
    return formatMessage(messages, "nextDraft", {
      artifact: stage.artifact,
      skill: `$${stage.skill}`,
      stage: stage.id
    });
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

function assertFrozenArtifacts(status, workflow, validation) {
  for (const workflowStage of workflow.stages) {
    if (!validation.entityIds[workflowStage.id]) {
      continue;
    }

    const stageState = status.stages[workflowStage.id].state;
    if (stageState === "approved") {
      assertApprovedArtifactUnchanged({
        status,
        workflowStage,
        entityIds: validation.entityIds[workflowStage.id],
        digest: validation.digests[workflowStage.id]
      });
    }
  }
}

function removeStageLinks(trace, workflow, stageId) {
  const stageIndex = workflow.stages.findIndex(stage => stage.id === stageId);
  const removedPrefixes = new Set(
    workflow.stages.slice(stageIndex).map(stage => `${stage.entityPrefix}-`)
  );

  return {
    ...trace,
    links: trace.links.filter(link =>
      ![link.source, link.target].some(id =>
        [...removedPrefixes].some(prefix => id.startsWith(prefix))
      )
    )
  };
}

export async function executeControlCommand({
  cwd,
  command,
  permissionMode = "default",
  pluginRoot = PLUGIN_ROOT
}) {
  const projectRoot = await findProjectRoot(cwd);
  const workflow = await loadWorkflow(pluginRoot);
  const messages = await loadRuntimeMessages(projectRoot, pluginRoot);
  const statusPath = path.join(projectRoot, ".agents", "STATUS.json");
  const tracePath = path.join(projectRoot, ".agents", "TRACE.json");

  if (permissionMode === "bypassPermissions") {
    throw new Idea2GoError(
      "IDEA2GO-SECURITY-001",
      formatMessage(messages, "bypassPermissionsDenied")
    );
  }

  try {
    return await withStatusLock(statusPath, async () => {
      const status = await readStatus(statusPath, { pluginRoot, workflow });
      const stageId = command.action === "reopen" ? command.stageId : status.currentStage;
      const next = transition({
        status,
        workflow,
        stageId,
        action: command.action
      });
      const trace = await readTrace(tracePath, { pluginRoot, workflow });
      const traceContent = await readFile(tracePath);
      let nextTrace = null;

      if (command.action === "reopen") {
        const lastApproved = workflow.stages.findLast(stage =>
          status.stages[stage.id].state === "approved"
        );
        const validation = await validateArtifact({
          projectRoot,
          pluginRoot,
          workflow,
          stageId: lastApproved.id
        });
        assertFrozenArtifacts(status, workflow, validation);
        assertStoredTraceMatches(trace, validation.links);
      }

      if (command.action === "approve") {
        const validation = await validateArtifact({
          projectRoot,
          pluginRoot,
          workflow,
          stageId
        });

        assertFrozenArtifacts(status, workflow, validation);
        const approvedTrace = removeStageLinks(
          { schemaVersion: 1, links: validation.links },
          workflow,
          stageId
        );
        assertStoredTraceMatches(trace, approvedTrace.links);

        const workflowStage = workflow.stages.find(stage => stage.id === stageId);
        recordApprovalIdentifiers({
          previousStatus: status,
          nextStatus: next,
          workflowStage,
          entityIds: validation.entityIds[stageId],
          digest: validation.digests[stageId]
        });
        nextTrace = {
          schemaVersion: 1,
          links: validation.links
        };
      }

      if (command.action === "reject" || command.action === "reopen") {
        nextTrace = removeStageLinks(trace, workflow, stageId);
      }

      let traceChanged = false;
      try {
        if (nextTrace) {
          await writeTraceAtomic(tracePath, nextTrace, { pluginRoot, workflow });
          traceChanged = true;
        }

        await writeStatusAtomic(statusPath, next, {
          expectedRevision: status.revision,
          pluginRoot,
          workflow
        });
      } catch (error) {
        if (traceChanged) {
          try {
            await writeTraceAtomic(tracePath, trace, { pluginRoot, workflow, content: traceContent });
          } catch (rollbackError) {
            throw new Idea2GoError(
              "IDEA2GO-TRACE-010",
              `STATUS.json update failed and TRACE.json rollback failed: ${rollbackError.message}`,
              { cause: error }
            );
          }
        }
        throw error;
      }

      const subsequentStages = workflow.stages
        .slice(workflow.stages.findIndex(stage => stage.id === stageId) + 1)
        .map(stage => stage.id);
      return {
        message: [
          formatMessage(messages, `${command.action}Succeeded`, {
            stage: stageId,
            subsequent: subsequentStages.length > 0
              ? formatMessage(messages, "reapprovalRequired", { stages: subsequentStages.join(", ") })
              : formatMessage(messages, "noSubsequentStages")
          }),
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
