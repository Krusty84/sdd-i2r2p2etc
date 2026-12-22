/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { open, readFile, rename } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";

import { AgentError } from "../adapters/contract.mjs";
import { createRegistry } from "../adapters/registry.mjs";
import { parseArguments, UsageError } from "./args.mjs";
import { formatError, formatMessage, Idea2GoError } from "../core/errors.mjs";
import { exportSpecification } from "../core/export/export.mjs";
import { readSessions } from "../orchestrator/sessions.mjs";
import { initializeProjectState } from "../core/storage/project-init.mjs";
import { findProjectRoot, STATUS } from "../core/storage/project-root.mjs";
import { readProjectConfig, readStatus } from "../core/storage/status-store.mjs";
import { withProjectLock } from "../core/storage/transaction.mjs";
import { executeControlCommand } from "../core/workflow/controller.mjs";
import { validateExistingArtifacts } from "../core/validation/standalone-validator.mjs";
import { projectContext } from "../core/validation/validator.mjs";
import { assertDialogueStage, Orchestrator } from "../orchestrator/orchestrator.mjs";

// The kit root that contains this CLI: <project>/.agents/idea2go when
// installed, or the repository root when run from the source tree.
export const KIT_ROOT = path.resolve(import.meta.dir, "..");
const ADAPTERS_ROOT = path.join(KIT_ROOT, "adapters");

function text(locale, en, ru) {
  return locale === "ru" ? ru : en;
}

function requireBun() {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(process.versions.bun ?? "");
  const major = Number(match?.[1] ?? 0);
  const minor = Number(match?.[2] ?? 0);
  if (!match || major < 1 || (major === 1 && minor < 4)) {
    throw new Idea2GoError("IDEA2GO-INSTALL-003", "Bun 1.4.0 or newer is required.");
  }
}

// The registry works with and without an initialized project: agent listing
// and detection must be possible before `idea2go init`.
async function createKitRegistry(projectRoot, config) {
  if (projectRoot && !config) {
    try {
      config = await readProjectConfig(projectRoot);
    } catch (error) {
      if (!(error instanceof Idea2GoError)) throw error;
    }
  }
  return createRegistry({ adaptersRoot: ADAPTERS_ROOT, config });
}

async function attachedProject() {
  return findProjectRoot(process.cwd());
}

async function commandStatus(locale) {
  const projectRoot = await attachedProject();
  const config = await readProjectConfig(projectRoot);
  const { pluginRoot, workflow } = await projectContext(projectRoot);
  const status = await withProjectLock(projectRoot, async () =>
    readStatus(path.join(projectRoot, STATUS), { pluginRoot, workflow }), true);

  const lines = [
    `Revision: ${status.revision}`,
    `Stage: ${status.currentStage} (${status.stages[status.currentStage].state})`,
    ...workflow.stages.map(stage =>
      `- ${stage.id}: ${status.stages[stage.id].state} — ${stage.artifact}`)
  ];
  lines.push(`${text(locale, "Active agent", "Активный агент")}: ${config.activeAgent ?? text(locale, "not selected", "не выбран")}`);
  process.stdout.write(lines.join("\n") + "\n");
}

async function commandValidate() {
  const projectRoot = await attachedProject();
  const { pluginRoot } = await projectContext(projectRoot);
  const locale = (await readProjectConfig(projectRoot)).locale;
  const result = await validateExistingArtifacts({ cwd: process.cwd(), pluginRoot });
  process.stdout.write([
    text(locale, "Idea2Go validation succeeded.", "Проверка Idea2Go пройдена."),
    ...result.artifacts.map(item => `- ${item.stage}: ${item.path}`),
    ""
  ].join("\n"));
}

async function commandExport(directory) {
  const target = path.resolve(directory);
  const { revision, locale } = await exportSpecification(await attachedProject(), target);
  process.stdout.write(text(locale,
    `Exported revision ${revision} to ${target}.`,
    `Ревизия ${revision} экспортирована в ${target}.`) + "\n");
}

async function commandApprove(stageId) {
  const result = await executeControlCommand({ cwd: process.cwd(), command: { action: "approve", stageId } });
  process.stdout.write(result.message + "\n");
}

async function commandReject(arguments_) {
  const command = { action: arguments_.action, stageId: arguments_.stageId };
  const result = await executeControlCommand({ cwd: process.cwd(), command });
  process.stdout.write(result.message + "\n");
}

async function commandAgents(arguments_) {
  const projectRoot = await attachedProject().catch(error => {
    if (error instanceof Idea2GoError && error.code === "IDEA2GO-INTERNAL-002") return null;
    throw error;
  });
  const registry = await createKitRegistry(projectRoot);

  if (arguments_.subcommand === "use") {
    if (!projectRoot) {
      throw new UsageError("No Idea2Go project found. Run idea2go init first.");
    }
    if (!registry.has(arguments_.agentId)) {
      throw new Idea2GoError("IDEA2GO-AGENT-001", `Unknown agent: ${arguments_.agentId}`);
    }
    const config = await readProjectConfig(projectRoot);
    await registry.get(arguments_.agentId).validateConfig();
    config.activeAgent = arguments_.agentId;
    config.agents = { ...config.agents, [arguments_.agentId]: config.agents?.[arguments_.agentId] ?? {} };
    await adapterConfigWrite(projectRoot, config);

    process.stdout.write(text(config.locale,
      `Active agent set to ${arguments_.agentId}.`,
      `Активный агент установлен: ${arguments_.agentId}.`) + "\n");
    return;
  }

  const detections = await registry.detectAll();
  if (arguments_.json) {
    process.stdout.write(JSON.stringify(detections, null, 2) + "\n");
    return;
  }

  let locale = "en";
  try {
    locale = (await readProjectConfig(projectRoot)).locale;
  } catch {
    // Listing works before initialization; default to English labels.
  }
  for (const detection of detections) {
    const state = detection.available
      ? text(locale, `available (${detection.version ?? "?"})`, `доступен (${detection.version ?? "?"})`)
      : text(locale, "not found", "не найден");
    process.stdout.write(`- ${detection.id} — ${detection.name}: ${state}\n`);
  }
  if (arguments_.subcommand === "detect") {
    process.stdout.write(text(locale, "Capabilities:", "Возможности:") + "\n");
    for (const detection of detections.filter(item => item.capabilities)) {
      process.stdout.write(`  ${detection.id}: ${Object.entries(detection.capabilities)
        .filter(([, value]) => value === true).map(([key]) => key).join(", ") || "none"}\n`);
    }
  }
}

async function adapterConfigWrite(projectRoot, config) {
  const target = path.join(projectRoot, ".agents", "config.json");
  const handle = await open(`${target}.tmp`, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(config, null, 2) + "\n", "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(`${target}.tmp`, target);
}

async function commandInit(arguments_) {
  const projectRoot = path.resolve(process.cwd());

  let locale = arguments_.locale;
  let webSearch = arguments_.webSearch;
  if (locale === undefined || webSearch === undefined) {
    const readline = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (locale === undefined) {
        const answer = await readline.question("Select language / Выберите язык [en/ru]: ");
        locale = answer.trim() === "ru" ? "ru" : "en";
      }
      if (webSearch === undefined) {
        const answer = await readline.question(text(locale,
          "Allow Internet search during authoring stages? [Y/n] ",
          "Разрешить интернет-поиск на этапах подготовки? [Y/n] "));
        webSearch = !/^\s*(n|no|н|нет)/iu.test(answer);
      }
    } finally {
      readline.close();
    }
  }

  let activeAgent;
  let agents;
  if (arguments_.agent !== undefined) {
    if (arguments_.model !== undefined || arguments_.reasoningEffort !== undefined) {
      const section = {};
      if (arguments_.model !== undefined) section.model = arguments_.model;
      if (arguments_.reasoningEffort !== undefined) section.reasoningEffort = arguments_.reasoningEffort;
      if (arguments_.timeoutMs !== undefined) section.timeoutMs = arguments_.timeoutMs;
      activeAgent = arguments_.agent;
      agents = { [arguments_.agent]: section };
    } else {
      activeAgent = arguments_.agent;
      agents = { [arguments_.agent]: {} };
    }
  } else if (arguments_.model !== undefined || arguments_.reasoningEffort !== undefined) {
    throw new UsageError("--model and --reasoning-effort require --agent.");
  }

  const registry = await createRegistry({
    adaptersRoot: path.join(KIT_ROOT, "adapters"),
    config: { agents: agents ?? {} }
  });
  if (activeAgent !== undefined) {
    if (!registry.has(activeAgent)) {
      throw new Idea2GoError("IDEA2GO-AGENT-001", `Unknown agent: ${activeAgent}`);
    }
    await registry.get(activeAgent).validateConfig();
  }

  await initializeProjectState({
    projectRoot, pluginRoot: KIT_ROOT, locale, webSearch, activeAgent, agents
  });
  process.stdout.write(text(locale,
    `Idea2Go project initialized in ${projectRoot}. Run ./idea2go start to begin.`,
    `Проект Idea2Go инициализирован в ${projectRoot}. Запустите ./idea2go start, чтобы начать.`) + "\n");
}

function printTurnOutcome(outcome, messages, locale) {
  if (outcome.workflowComplete) {
    process.stdout.write(outcome.message + "\n");
    return "complete";
  }
  if (outcome.restored) {
    process.stdout.write(formatMessage(messages, "contextRestored") + "\n");
  }
  process.stdout.write(`\nAgent:\n${outcome.result.content}\n`);
  if (outcome.savedDraft) {
    process.stdout.write("\n" + formatMessage(messages, "draftSaved", { file: outcome.artifact }) + "\n");
  } else if (outcome.draftConflict) {
    process.stdout.write("\n" + formatMessage(messages, "draftConflict") + "\n");
  } else if (outcome.validationErrors.length) {
    process.stdout.write("\n" + formatMessage(messages, "draftInvalid") + "\n" +
      outcome.validationErrors.join("\n") + "\n");
  }
  return "continue";
}

async function prepareDialogue(context, config, registry, agentId = config.activeAgent) {
  const locale = config.locale;
  if (!agentId) {
    throw new Idea2GoError("IDEA2GO-CLI-001", text(locale,
      "No active agent is selected. Run `idea2go agents use <agent-id>` or pass --agent.",
      "Активный агент не выбран. Выполните `idea2go agents use <id>` или укажите --agent."));
  }
  if (!registry.has(agentId)) {
    throw new Idea2GoError("IDEA2GO-AGENT-001", `Unknown agent: ${agentId}`);
  }
  const adapter = registry.get(agentId);
  const detection = await adapter.detect();
  if (!detection.available) {
    throw new AgentError("IDEA2GO-AGENT-003", text(locale,
      `Agent ${agentId} is not available (${adapter.manifest.executable}). Fix the installation or choose another agent with \`idea2go agents use\`.`,
      `Агент ${agentId} недоступен (${adapter.manifest.executable}). Исправьте установку или выберите другого агента: \`idea2go agents use\`.`));
  }

  const orchestrator = new Orchestrator({ ...context, config, registry });
  let cancelled = false;
  async function turn({ userMessage, ...options }, onInvalid) {
    cancelled = false;
    for (let retry = 0; ; retry += 1) {
      const outcome = await orchestrator.turn({ agentId, userMessage, ...options });
      if (cancelled || !outcome.validationErrors?.length || retry === 2) return outcome;
      const diagnostic = [formatMessage(context.messages, "draftInvalid"), ...outcome.validationErrors].join("\n");
      onInvalid(diagnostic);
      userMessage = diagnostic + "\n" + formatMessage(context.messages, "fixDraft");
    }
  }
  return {
    agentId, turn,
    cancel() {
      cancelled = true;
      return orchestrator.cancel();
    }
  };
}

async function commandStart(arguments_) {
  const projectRoot = await attachedProject();
  const context = await projectContext(projectRoot);
  const { pluginRoot, workflow, messages } = context;
  const config = await readProjectConfig(projectRoot);
  const locale = config.locale;
  const dialogue = await prepareDialogue(context, config, await createKitRegistry(projectRoot, config), arguments_.agent);
  const { agentId } = dialogue;
  let interrupted = false;
  process.on("SIGINT", () => {
    interrupted = true;
    dialogue.cancel();
  });

  function turnWithValidationRetry(userMessage) {
    return dialogue.turn({ userMessage, timeoutMs: arguments_.timeoutMs, stageId: arguments_.stageId },
      diagnostic => process.stdout.write("\n" + diagnostic + "\n"));
  }

  if (arguments_.message !== undefined) {
    const outcome = await turnWithValidationRetry(arguments_.message);
    printTurnOutcome(outcome, messages, locale);
    if (outcome.validationErrors?.length) process.exitCode = 1;
    return;
  }

  const status = await withProjectLock(projectRoot, async () =>
    readStatus(path.join(projectRoot, STATUS), { pluginRoot, workflow }), true);
  if (arguments_.stageId !== undefined) assertDialogueStage(status, arguments_.stageId, messages);
  const stage = workflow.stages.find(item => item.id === status.currentStage);
  process.stdout.write([
    text(locale, `Stage: ${stage.id} (${status.stages[stage.id].state})`, `Этап: ${stage.id} (${status.stages[stage.id].state})`),
    text(locale, `Agent: ${agentId}. Describe your idea in ordinary language, or answer the agent's questions.`,
      `Агент: ${agentId}. Опишите замысел обычным языком или отвечайте на вопросы агента.`),
    text(locale, "Empty input continues the stage; /exit or Ctrl-D quits.",
      "Пустой ввод продолжает этап; /exit или Ctrl-D завершает."),
    ""
  ].join("\n"));

  const readline = createInterface({ input: process.stdin, output: process.stdout });
  readline.on("SIGINT", () => {
    process.stdout.write("\n");
    readline.close();
    process.exit(130);
  });
  try {
    while (true) {
      const line = await readline.question(text(locale, "You> ", "Вы> "));
      if (line.trim() === "/exit") break;
      try {
        const outcome = await turnWithValidationRetry(line.trim() === "" ? "" : line);
        if (printTurnOutcome(outcome, messages, locale) === "complete") break;
      } catch (error) {
        if (interrupted) {
          process.stdout.write(text(locale, "\nTurn cancelled.\n", "\nХод отменён.\n"));
          interrupted = false;
          continue;
        }
        process.stdout.write(`\n${error instanceof Idea2GoError || error instanceof AgentError ? formatError(error) : error.message}\n`);
      }
    }
  } finally {
    readline.close();
    process.removeAllListeners("SIGINT");
  }
}

async function commandDoctor(arguments_) {
  requireBun();
  const findings = [];
  let config;
  try {
    const projectRoot = await attachedProject();
    await projectContext(projectRoot);
    config = await readProjectConfig(projectRoot);
    await readSessions(projectRoot);
    findings.push({ check: "project", ok: true, detail: projectRoot });
  } catch (error) {
    findings.push({ check: "project", ok: false, detail: error.message });
  }

  const activeAgent = config?.activeAgent;
  const registry = await createRegistry({ adaptersRoot: ADAPTERS_ROOT, config });
  let activeFinding;
  for (const detection of await registry.detectAll()) {
    const finding = {
      check: `agent:${detection.id}`,
      ok: detection.available,
      detail: detection.available
        ? `${detection.executable} (${detection.version ?? "?"})`
        : text("en", `executable ${detection.id} not found`, `исполняемый файл ${detection.id} не найден`)
    };
    if (detection.error) finding.detail = detection.error;
    try {
      if (detection.available) await registry.get(detection.id).validateConfig();
    } catch (error) {
      finding.ok = false;
      finding.detail = error.message;
    }
    if (detection.id === activeAgent) {
      const state = !detection.available ? "not available" : finding.ok ? "available" : "invalid configuration";
      activeFinding = { check: "activeAgent", ok: finding.ok, detail: `${activeAgent}: ${state}` };
    } else if (!finding.ok) {
      finding.warning = true;
    }
    findings.push(finding);
  }

  if (activeFinding) {
    findings.push(activeFinding);
  } else if (activeAgent) {
    findings.push({
      check: "activeAgent", ok: false,
      detail: `Unknown agent: ${activeAgent}. Installed adapters: ${registry.ids().join(", ") || "none"}.`
    });
  } else if (config) {
    findings.push({ check: "activeAgent", ok: false, warning: true, detail: "not selected" });
  }

  const failed = findings.filter(finding => !finding.ok && !finding.warning);
  if (arguments_.json) {
    process.stdout.write(JSON.stringify({
      bun: process.versions.bun,
      findings,
      ok: failed.length === 0
    }, null, 2) + "\n");
  } else {
    for (const finding of findings) {
      const label = finding.ok ? "ok" : finding.warning ? "WARN" : "FAIL";
      process.stdout.write(`${label.padEnd(6)}${finding.check}: ${finding.detail}\n`);
    }
  }
  if (failed.length) process.exitCode = 1;
}

const USAGE = `idea2go [<stage>] <command> [options]

<stage> is idea, requirements or tasks. It binds start, approve and reject to
that stage. Without it, the command applies to the current stage.

Commands:
  init [--locale en|ru] [--agent <id>] [--web-search true|false] [--model <m>] [--reasoning-effort <e>] [--timeout <s>]
  [<stage>] start [--agent <id>] [--message <text>] [--timeout <s>]
  status
  validate
  export <directory>     export an approved specification and Node.js validator
  [<stage>] approve
  [<stage>] reject        rejects a draft stage; reopens an approved stage
  reject [idea|requirements|tasks]
  agents list|detect [--json]
  agents use <agent-id>
  doctor [--json]
  help`;

export async function main(argv = process.argv.slice(2)) {
  const useTui = argv.length === 0 && process.stdin.isTTY === true &&
    process.stdout.isTTY === true && process.env.TERM !== "dumb";
  if (useTui) {
    let locale;
    try {
      const projectRoot = await attachedProject();
      const config = await readProjectConfig(projectRoot);
      locale = config.locale;
      const { runOrchestrator } = await import(path.join(KIT_ROOT, "tui/dist/orchestrator.mjs"));
      await runOrchestrator({ projectRoot, config, createKitRegistry, prepareDialogue });
    } catch (error) {
      process.stderr.write(text(locale, "Cannot open Idea2Go TUI.", "Не удалось открыть интерфейс Idea2Go.") +
        "\n" + error.message + "\n./idea2go status\n./idea2go start\n");
      process.exitCode = 1;
    }
    return;
  }
  let parsed;
  try {
    parsed = parseArguments(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.code}\n\n${error.message}\n\n${USAGE}\n`);
      process.exitCode = 2;
      return;
    }
    throw error;
  }

  try {
    switch (parsed.command) {
      case "help":
        process.stdout.write(USAGE + "\n\nRun ./idea2go in an interactive terminal to open the project TUI.\n" +
          "Run ./idea2go start for the text dialogue.\n");
        return;
      case "init":
        return await commandInit(parsed);
      case "start":
        return await commandStart(parsed);
      case "status": {
        const projectRoot = await attachedProject();
        return await commandStatus((await readProjectConfig(projectRoot)).locale);
      }
      case "validate":
        return await commandValidate();
      case "export":
        return await commandExport(parsed.directory);
      case "approve":
        return await commandApprove(parsed.stageId);
      case "reject":
        return await commandReject(parsed);
      case "agents":
        return await commandAgents(parsed);
      case "doctor":
        return await commandDoctor(parsed);
      default:
        throw new Idea2GoError("IDEA2GO-INTERNAL-001", `Unhandled command: ${parsed.command}`);
    }
  } catch (error) {
    process.stdout.write(`${formatError(error)}\n`);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await main();
}
