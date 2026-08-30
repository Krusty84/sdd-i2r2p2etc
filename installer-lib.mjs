import { spawn } from "node:child_process";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

const SOURCE_ROOT = import.meta.dir;
export const MODEL_OPTIONS = [
  {
    id: "gpt-5.6-sol",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
  },
  {
    id: "gpt-5.6-terra",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
  },
  {
    id: "gpt-5.6-luna",
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
  },
  { id: "gpt-5.5", reasoningEfforts: ["low", "medium", "high", "xhigh"] },
  { id: "gpt-5.4", reasoningEfforts: ["low", "medium", "high", "xhigh"] },
  { id: "gpt-5.4-mini", reasoningEfforts: ["low", "medium", "high", "xhigh"] },
  {
    id: "gpt-5.3-codex-spark",
    reasoningEfforts: ["low", "medium", "high", "xhigh"],
  },
];
const OWNED_TARGETS = [
  ".agents/STATUS.json",
  ".agents/STATUS.json.tmp",
  ".agents/STATUS.json.lock",
  ".agents/STATUS",
  ".agents/TRACE.json",
  ".agents/TRACE.json.tmp",
  ".agents/config.json",
  ".agents/plugins/marketplace.json",
  ".agents/plugins/idea2go-workflow",
  ".codex/config.toml",
  ".codex/config.toml.idea2go-source",
  "Idea2Go-Validator.sh",
];
const DISTRIBUTION_ONLY_TARGETS = [
  "tests",
  "common",
  "locales",
  "install.mjs",
  "install.sh",
  "installer-lib.mjs",
  "package.json",
  "ARCHITECTURE.md",
  "HOW_TO_ADD_A_NEW_STAGE.md",
];

export class InstallError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "InstallError";
    this.code = code;
  }
}

export function assertSupportedBunRuntime(version = process.versions.bun) {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(version ?? "");
  const major = Number(match?.[1] ?? 0);
  const minor = Number(match?.[2] ?? 0);

  if (!match || major < 1 || (major === 1 && minor < 4)) {
    throw new InstallError(
      "IDEA2GO-INSTALL-003",
      "Bun 1.4.0 or newer is required.",
    );
  }
}

export function validateInstallationSelections({
  locale,
  model,
  reasoningEffort,
  webSearch,
}) {
  if (!new Set(["en", "ru"]).has(locale)) {
    throw new InstallError(
      "IDEA2GO-INSTALL-003",
      `Unsupported locale: ${locale}`,
    );
  }

  const modelOption = MODEL_OPTIONS.find((option) => option.id === model);
  if (!modelOption) {
    throw new InstallError(
      "IDEA2GO-INSTALL-003",
      `Unsupported model: ${model}`,
    );
  }
  if (!modelOption.reasoningEfforts.includes(reasoningEffort)) {
    throw new InstallError(
      "IDEA2GO-INSTALL-003",
      `Unsupported reasoning effort for ${model}: ${reasoningEffort}`,
    );
  }
  if (typeof webSearch !== "boolean") {
    throw new InstallError(
      "IDEA2GO-INSTALL-003",
      "Web-search permission must be true or false.",
    );
  }
}

function formatCodexConfig(model, reasoningEffort) {
  return [
    "# Relevant model IDs available to ChatGPT-account users in Codex:",
    "# gpt-5.6-sol, gpt-5.6-terra, gpt-5.6-luna, gpt-5.5, gpt-5.4,",
    "# gpt-5.4-mini, gpt-5.3-codex-spark",
    `model = "${model}"`,
    `model_reasoning_effort = "${reasoningEffort}"`,
    "",
  ].join("\n");
}

async function exists(target) {
  try {
    return await lstat(target);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function assertSafeParent(target, label) {
  const stat = await exists(target);
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
    throw new InstallError(
      "IDEA2GO-INSTALL-002",
      `${label} must be a real directory when it already exists: ${target}`,
    );
  }
}

export async function preflightInstallation(
  targetRoot,
  { ignoredTargets = [] } = {},
) {
  const root = path.resolve(targetRoot);
  const conflicts = [];
  const ignored = new Set(ignoredTargets);

  await assertSafeParent(path.join(root, ".agents"), ".agents");
  await assertSafeParent(
    path.join(root, ".agents", "plugins"),
    ".agents/plugins",
  );
  await assertSafeParent(path.join(root, ".codex"), ".codex");

  for (const relative of OWNED_TARGETS) {
    if (!ignored.has(relative) && (await exists(path.join(root, relative)))) {
      conflicts.push(relative);
    }
  }

  if (conflicts.length > 0) {
    throw new InstallError(
      "IDEA2GO-INSTALL-001",
      [
        "Idea2Go installation conflict.",
        "",
        "Existing target(s):",
        ...conflicts.map((item) => `- ${item}`),
        "",
        "No files were modified.",
        "Resolve the conflict manually and run the installer again.",
      ].join("\n"),
    );
  }

  return root;
}

async function stageInstallation({
  sourceRoot,
  targetRoot,
  locale,
  model,
  reasoningEffort,
  webSearch,
}) {
  const stagingRoot = await mkdtemp(path.join(targetRoot, ".idea2go-install-"));
  const agentsRoot = path.join(stagingRoot, ".agents");
  const codexRoot = path.join(stagingRoot, ".codex");
  const pluginRoot = path.join(agentsRoot, "plugins", "idea2go-workflow");

  try {
    await mkdir(path.join(agentsRoot, "plugins"), { recursive: true });
    await mkdir(codexRoot, { recursive: true });
    await cp(
      path.join(sourceRoot, "common", "config", "STATUS.json"),
      path.join(agentsRoot, "STATUS.json"),
      { errorOnExist: true, force: false },
    );
    await cp(
      path.join(sourceRoot, "common", "config", "TRACE.json"),
      path.join(agentsRoot, "TRACE.json"),
      { errorOnExist: true, force: false },
    );
    await cp(
      path.join(sourceRoot, "common", "config", "marketplace.json"),
      path.join(agentsRoot, "plugins", "marketplace.json"),
      { errorOnExist: true, force: false },
    );
    await writeFile(
      path.join(agentsRoot, "config.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          locale,
          webSearch: {
            idea: webSearch,
            requirements: webSearch,
            tasks: webSearch,
          },
        },
        null,
        2,
      )}\n`,
      { encoding: "utf8", flag: "wx", mode: 0o600 },
    );
    await writeFile(
      path.join(codexRoot, "config.toml"),
      formatCodexConfig(model, reasoningEffort),
      { encoding: "utf8", flag: "wx", mode: 0o600 },
    );
    await cp(path.join(sourceRoot, "common", "plugin"), pluginRoot, {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
    await cp(
      path.join(sourceRoot, "common", "utility", "Idea2Go-Validator.sh"),
      path.join(stagingRoot, "Idea2Go-Validator.sh"),
      { errorOnExist: true, force: false },
    );

    for (const directory of ["skills", "templates", "messages"]) {
      await cp(
        path.join(sourceRoot, "locales", locale, directory),
        path.join(pluginRoot, directory),
        { recursive: true, errorOnExist: true, force: false },
      );
    }

    return stagingRoot;
  } catch (error) {
    await rm(stagingRoot, { recursive: true, force: true });
    throw error;
  }
}

async function commitInstallation(
  targetRoot,
  stagingRoot,
  { replaceCodexConfig = false } = {},
) {
  const targetAgents = path.join(targetRoot, ".agents");
  const pluginsPath = path.join(targetAgents, "plugins");
  const codexPath = path.join(targetRoot, ".codex");
  const agentsExisted = Boolean(await exists(targetAgents));
  const pluginsExisted = Boolean(await exists(pluginsPath));
  const codexExisted = Boolean(await exists(codexPath));
  const codexConfig = path.join(codexPath, "config.toml");
  const codexConfigBackup = path.join(codexPath, "config.toml.idea2go-source");
  const committed = [];
  let codexConfigBackedUp = false;

  try {
    await mkdir(pluginsPath, { recursive: true });
    await mkdir(codexPath, { recursive: true });
    if (replaceCodexConfig && (await exists(codexConfig))) {
      await rename(codexConfig, codexConfigBackup);
      codexConfigBackedUp = true;
    }

    const moves = [
      [
        path.join(stagingRoot, ".agents", "STATUS.json"),
        path.join(targetAgents, "STATUS.json"),
      ],
      [
        path.join(stagingRoot, ".agents", "TRACE.json"),
        path.join(targetAgents, "TRACE.json"),
      ],
      [
        path.join(stagingRoot, ".agents", "config.json"),
        path.join(targetAgents, "config.json"),
      ],
      [
        path.join(stagingRoot, ".agents", "plugins", "marketplace.json"),
        path.join(pluginsPath, "marketplace.json"),
      ],
      [
        path.join(stagingRoot, ".agents", "plugins", "idea2go-workflow"),
        path.join(pluginsPath, "idea2go-workflow"),
      ],
      [path.join(stagingRoot, ".codex", "config.toml"), codexConfig],
      [
        path.join(stagingRoot, "Idea2Go-Validator.sh"),
        path.join(targetRoot, "Idea2Go-Validator.sh"),
      ],
    ];

    for (const [source, target] of moves) {
      await rename(source, target);
      committed.push(target);
    }
    if (codexConfigBackedUp) {
      await rm(codexConfigBackup);
      codexConfigBackedUp = false;
    }
  } catch (error) {
    for (const target of committed.reverse()) {
      await rm(target, { recursive: true, force: true });
    }
    if (codexConfigBackedUp) {
      await rename(codexConfigBackup, codexConfig);
    }
    if (!pluginsExisted) {
      await rm(pluginsPath, { recursive: true, force: true }).catch(() => {});
    }
    if (!agentsExisted) {
      await rm(targetAgents, { recursive: true, force: true }).catch(() => {});
    }
    if (!codexExisted) {
      await rm(codexPath, { recursive: true, force: true }).catch(() => {});
    }
    throw error;
  }
}

export async function installToProject({
  targetRoot,
  locale,
  model = "gpt-5.6-sol",
  reasoningEffort = "high",
  webSearch = true,
  sourceRoot = SOURCE_ROOT,
}) {
  assertSupportedBunRuntime();
  validateInstallationSelections({ locale, model, reasoningEffort, webSearch });

  const inPlace = path.resolve(targetRoot) === path.resolve(sourceRoot);
  const root = await preflightInstallation(targetRoot, {
    ignoredTargets: inPlace ? [".codex/config.toml"] : [],
  });
  const stagingRoot = await stageInstallation({
    sourceRoot,
    targetRoot: root,
    locale,
    model,
    reasoningEffort,
    webSearch,
  });
  const targetAgents = path.join(root, ".agents");

  try {
    await commitInstallation(root, stagingRoot, {
      replaceCodexConfig: inPlace,
    });
  } catch (error) {
    throw new InstallError(
      "IDEA2GO-INSTALL-004",
      `Installation failed; newly created extension targets were rolled back: ${error.message}`,
      { cause: error },
    );
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }

  return {
    targetRoot: root,
    pluginRoot: path.join(targetAgents, "plugins", "idea2go-workflow"),
    marketplacePath: path.join(targetAgents, "plugins", "marketplace.json"),
    codexConfigPath: path.join(root, ".codex", "config.toml"),
    validatorPath: path.join(root, "Idea2Go-Validator.sh"),
  };
}

export async function cleanupCopiedDistribution(
  targetRoot,
  { sourceRoot = SOURCE_ROOT } = {},
) {
  const root = path.resolve(targetRoot);
  if (root !== path.resolve(sourceRoot)) {
    return [];
  }

  const removed = [];
  for (const relative of DISTRIBUTION_ONLY_TARGETS) {
    const target = path.join(root, relative);
    if (await exists(target)) {
      await rm(target, { recursive: true, force: true });
      removed.push(relative);
    }
  }
  return removed;
}

function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(
          new Error(
            `${command} ${args.join(" ")} exited with ${code}: ${(stderr || stdout).trim()}`,
          ),
        );
      }
    });
  });
}

export async function registerInstallation(
  targetRoot,
  { env = process.env } = {},
) {
  const root = path.resolve(targetRoot);

  try {
    await run("codex", ["plugin", "marketplace", "add", root, "--json"], {
      cwd: root,
      env,
    });
    await run(
      "codex",
      ["plugin", "add", "idea2go-workflow@idea2go-local", "--json"],
      {
        cwd: root,
        env,
      },
    );
  } catch (error) {
    throw new InstallError(
      "IDEA2GO-INSTALL-005",
      [
        "Idea2Go files were installed, but automatic Codex registration failed.",
        error.message,
        "",
        "Run these supported commands manually:",
        `codex plugin marketplace add ${JSON.stringify(root)}`,
        "codex plugin add idea2go-workflow@idea2go-local",
      ].join("\n"),
      { cause: error },
    );
  }
}

export function installerSourceRoot() {
  return SOURCE_ROOT;
}
