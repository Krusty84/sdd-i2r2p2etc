import { Idea2GoError } from "./errors.mjs";
import { findProjectRoot, resolveProjectPath } from "./project-root.mjs";
import { loadWorkflow, PLUGIN_ROOT } from "./status-store.mjs";
import { validateArtifact } from "./validator.mjs";

async function artifactExists(projectRoot, artifact) {
  try {
    await resolveProjectPath(projectRoot, artifact, { mustExist: true });
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") {
      return false;
    }

    throw error;
  }
}

export async function validateExistingArtifacts({ cwd, pluginRoot = PLUGIN_ROOT }) {
  const projectRoot = await findProjectRoot(cwd);
  const workflow = await loadWorkflow(pluginRoot);
  const existingStages = [];

  for (const stage of workflow.stages) {
    if (await artifactExists(projectRoot, stage.artifact)) {
      existingStages.push(stage);
    }
  }

  if (existingStages.length === 0) {
    throw new Idea2GoError(
      "IDEA2GO-VALIDATION-001",
      "No Idea2Go artifacts found in docs."
    );
  }

  const lastStage = existingStages.at(-1);
  await validateArtifact({
    projectRoot,
    pluginRoot,
    workflow,
    stageId: lastStage.id
  });

  return {
    projectRoot,
    artifacts: existingStages.map(stage => ({
      stage: stage.id,
      path: stage.artifact
    }))
  };
}
