/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { realpath } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";

import { isAgentId } from "./adapters/contract.mjs";
import { createRegistry } from "./adapters/registry.mjs";
import {
  cleanupCopiedDistribution,
  InstallError,
  installToProject,
  shellQuote,
  validateInstallationSelections,
} from "./installer-lib.mjs";

const USAGE = [
  "Usage: install.sh [--target <directory>] [--locale en|ru]",
  "  [--agent <codex|opencode|deepseek-harness|qwen-code|zcode|...>]",
  "  [--model <model-id>] [--reasoning-effort <effort>]",
  "  [--web-search true|false]",
  "",
  "Run without arguments in an interactive terminal to open the wizard.",
  "Any argument selects the text CLI. Use ./install.sh --target . for prompts.",
  "Supply --locale, --agent and --web-search to skip all prompts.",
  "--model and --reasoning-effort are validated by the selected agent's adapter.",
].join("\n");

function argumentError() {
  throw new InstallError("IDEA2GO-INSTALL-003", USAGE);
}

export function parseInstallerArguments(args) {
  if (args.length % 2 !== 0) {
    argumentError();
  }

  const selections = {
    target: null,
    locale: null,
    agent: null,
    model: null,
    reasoningEffort: null,
    webSearch: null,
  };
  const keys = {
    "--target": "target",
    "--locale": "locale",
    "--agent": "agent",
    "--model": "model",
    "--reasoning-effort": "reasoningEffort",
    "--web-search": "webSearch",
  };

  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const key = keys[flag];
    const value = args[index + 1];
    if (!key || value === undefined || selections[key] !== null) {
      argumentError();
    }

    if (key === "webSearch") {
      if (!new Set(["true", "false"]).has(value)) {
        argumentError();
      }
      selections[key] = value === "true";
    } else {
      selections[key] = value;
    }
  }

  if (selections.locale !== null && !new Set(["en", "ru"]).has(selections.locale)) {
    argumentError();
  }
  if (selections.target !== null && selections.target.length === 0) {
    argumentError();
  }
  if (selections.agent !== null && !isAgentId(selections.agent)) {
    argumentError();
  }
  if (selections.model !== null || selections.reasoningEffort !== null) {
    if (selections.agent === null) {
      argumentError();
    }
  }
  return selections;
}

export function parseLocaleArgument(args) {
  return parseInstallerArguments(args).locale;
}

async function askChoice(ask, title, choices, invalidMessage, first = 1) {
  while (true) {
    const list = choices
      .map((choice, index) => `${index + first}. ${choice}`)
      .join("\n");
    const answer = await ask(`${title}\n\n${list}\n\n> `);
    const number = Number(answer.trim());
    if (answer.trim() && Number.isInteger(number) && choices[number - first] !== undefined) {
      return number;
    }
    process.stdout.write(`${invalidMessage}\n`);
  }
}

async function askModel(ask, ui, adapter, capabilities, cwd) {
  const models = await adapter.getModelOptions(cwd).catch(() => null) ?? [];
  const labels = models.map(({ id, displayName, isDefault }) => {
    const name = displayName && displayName !== id ? `${displayName} (${id})` : id;
    return isDefault ? `${name} — ${ui.default}` : name;
  });
  const first = models.length ? 0 : 1;
  const choice = await askChoice(ask, models.length ? ui.model : ui.unavailableModels,
    [ui.settings, ...labels, ui.manual], ui.invalid, first);
  if (choice === first) return null;
  const option = models[choice - first - 1];
  if (!option) {
    let model;
    do {
      model = (await ask(ui.id)).trim();
    } while (!model);
    return { model };
  }

  const config = { model: option.id };
  if (capabilities.reasoningEffort && option.reasoningEfforts?.length) {
    const { reasoningEfforts, defaultReasoningEffort } = option;
    const label = defaultReasoningEffort ? `${ui.default} (${defaultReasoningEffort})` : ui.default;
    const effort = await askChoice(ask, ui.effort, [label, ...reasoningEfforts], ui.invalid, 0);
    if (effort !== 0) config.reasoningEffort = reasoningEfforts[effort - 1];
  }
  return config;
}

async function askWebSearchPermission(ask, locale) {
  const messages = {
    en: {
      question: "Allow Internet search during Idea2Go authoring stages? [Y/n] ",
      invalid: "Enter Y or n.",
      yes: new Set(["y", "yes"]),
      no: new Set(["n", "no"]),
    },
    ru: {
      question: "Разрешить интернет-поиск на этапах подготовки Idea2Go? [Y/n] ",
      invalid: "Введите Y или n.",
      yes: new Set(["д", "да", "y", "yes"]),
      no: new Set(["н", "нет", "n", "no"]),
    },
  }[locale];

  while (true) {
    const answer = (await ask(messages.question)).trim().toLowerCase();
    if (answer === "" || messages.yes.has(answer)) {
      return true;
    }
    if (messages.no.has(answer)) {
      return false;
    }
    process.stdout.write(`${messages.invalid}\n`);
  }
}

function agentConfigFrom(selections) {
  const config = {};
  if (selections.model !== null) config.model = selections.model;
  if (selections.reasoningEffort !== null) config.reasoningEffort = selections.reasoningEffort;
  return config;
}

async function completeInstallerSelections(selections) {
  const installation = {
    target: selections.target,
    locale: selections.locale,
    agentId: selections.agent,
    agentConfig: selections.model !== null || selections.reasoningEffort !== null
      ? agentConfigFrom(selections)
      : null,
    webSearch: selections.webSearch,
  };
  if (installation.locale !== null && installation.agentId !== null && installation.webSearch !== null) {
    await validateInstallationSelections(installation);
    return { ...installation, model: selections.model, reasoningEffort: selections.reasoningEffort };
  }

  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const lines = readline[Symbol.asyncIterator]();
  const ask = async (prompt) => {
    process.stdout.write(prompt);
    const { value, done } = await lines.next();
    if (done) {
      throw new InstallError(
        "IDEA2GO-INSTALL-003",
        "Installation selection cancelled. No files were modified.",
      );
    }
    return value;
  };
  try {
    const locale =
      selections.locale ??
      (await askChoice(
        ask,
        "Select language / Выберите язык",
        ["English", "Русский"],
        "Enter 1 for English or 2 for Русский.",
      ).then((choice) => (choice === 1 ? "en" : "ru")));
    const ui = {
      en: {
        agent: "Select the AI agent",
        unavailable: "not detected — install it later and run `./idea2go doctor`",
        model: "Select model",
        effort: "Select reasoning effort",
        unavailableModels: "Could not retrieve the model list.",
        settings: "Use agent settings",
        manual: "Enter a model ID manually",
        id: "Model ID: ",
        default: "Default",
        invalid: "Enter one of the listed numbers.",
      },
      ru: {
        agent: "Выберите AI-агента",
        unavailable: "не обнаружен — установите его позже и выполните `./idea2go doctor`",
        model: "Выберите модель",
        effort: "Выберите уровень рассуждения",
        unavailableModels: "Не удалось получить перечень моделей.",
        settings: "Использовать настройки агента",
        manual: "Ввести идентификатор вручную",
        id: "Идентификатор модели: ",
        default: "По умолчанию",
        invalid: "Введите один из указанных номеров.",
      },
    }[locale];
    const availableNote = locale === "ru"
      ? " (доступные при поиске агенты отмечены)"
      : " (installed agents are marked available)";

    const registry = await createRegistry({ adaptersRoot: path.join(import.meta.dir, "adapters") });
    const detections = selections.agent === null
      ? (await registry.detectAll()).filter(detection => detection.id !== "mock")
      : [];
    const agentId =
      selections.agent ??
      (await askChoice(
        ask,
        `${ui.agent}${availableNote}`,
        detections.map(detection =>
          `${detection.id}${detection.available ? "" : ` — ${ui.unavailable}`}`),
        ui.invalid
      ).then((choice) => detections[choice - 1].id));

    let agentConfig = installation.agentConfig;
    if (!agentConfig) {
      const adapter = registry.get(agentId);
      const capabilities = await adapter.getCapabilities();
      if (capabilities.modelSelection) {
        agentConfig = await askModel(ask, ui, adapter, capabilities, path.resolve(selections.target ?? "."));
      }
    }
    const model = agentConfig?.model ?? null;
    const reasoningEffort = agentConfig?.reasoningEffort ?? null;

    const webSearch = selections.webSearch ?? (await askWebSearchPermission(ask, locale));
    const completed = {
      target: selections.target,
      locale,
      agentId,
      agentConfig,
      webSearch,
      model,
      reasoningEffort
    };
    await validateInstallationSelections(completed);
    return completed;
  } finally {
    readline.close();
  }
}

export function formatPostInstallHelp(locale, targetRoot) {
  const messages = {
    en: [
      "Installation complete. Next steps:",
      "1. Run `./idea2go doctor` to verify the project, agents and configuration.",
      "2. Run `./idea2go` for the terminal interface or `./idea2go start` for the text dialogue.",
      "3. Review the saved draft, then run `./idea2go approve` or `./idea2go reject` in the terminal.",
      "",
      "Work through the stages in order: idea -> requirements -> tasks.",
      "",
      "IDEA example:",
      "1. `./idea2go start` and describe your idea in ordinary language.",
      "2. Answer the agent's questions; it writes docs/IDEA.md in an isolated workspace.",
      "3. Idea2Go validates the draft and saves it into the project.",
      "4. Run `./idea2go approve` to accept the stage and unlock requirements.",
      "",
      "Command reference:",
      "- `./idea2go status` — inspect stage states, revision and the active agent (stored in .agents/STATUS.json).",
      "- `./idea2go agents list|detect` and `./idea2go agents use <id>` — switch agents at any time.",
      "- `./idea2go reject requirements` — reopen an approved stage for revision.",
      "- `./Idea2Go-Validator` — review errors in the read-only terminal interface.",
      "- `./Idea2Go-Validator check` — run one text check.",
      "- Every workflow decision is yours: the agent never approves or rejects anything.",
    ],
    ru: [
      "Установка завершена. Что делать дальше:",
      "1. Выполните `./idea2go doctor`, чтобы проверить проект, агентов и конфигурацию.",
      "2. Запустите `./idea2go` для работы в терминальном интерфейсе или `./idea2go start` для текстового диалога.",
      "3. Изучите сохранённый черновик, затем выполните `./idea2go approve` или `./idea2go reject` в терминале.",
      "",
      "Проходите этапы по порядку: idea -> requirements -> tasks.",
      "",
      "Пример для этапа IDEA:",
      "1. `./idea2go start` и опишите замысел обычным языком.",
      "2. Отвечайте на вопросы агента; он пишет docs/IDEA.md в изолированном рабочем каталоге.",
      "3. Idea2Go проверяет черновик и сохраняет его в проект.",
      "4. Выполните `./idea2go approve`, чтобы утвердить этап и открыть requirements.",
      "",
      "Справочник команд:",
      "- `./idea2go status` — состояния этапов, ревизия и активный агент (хранятся в .agents/STATUS.json).",
      "- `./idea2go agents list|detect` и `./idea2go agents use <id>` — смена агента в любой момент.",
      "- `./idea2go reject requirements` — открыть подтверждённый этап для пересмотра.",
      "- `./Idea2Go-Validator` — разбор ошибок в терминале без записи.",
      "- `./Idea2Go-Validator check` — однократная текстовая проверка.",
      "- Каждое решение о состоянии принимает пользователь: агент ничего не утверждает и не отклоняет.",
    ],
  };

  const lines = messages[locale];
  if (targetRoot) lines.splice(1, 0, `cd ${shellQuote(targetRoot)}`);
  return `${lines.join("\n")}\n`;
}

async function executeInstallation(selections, uiLocale) {
  const { target, locale, agentId, agentConfig, webSearch, model, reasoningEffort } = selections;
  const targetRoot = path.resolve(target ?? process.cwd());
  if (!uiLocale) {
    const selectionMessages = {
      en: {
        title: "Installation settings:",
        target: "Target project",
        language: "Language",
        agent: "Agent",
        model: "Model",
        effort: "Reasoning effort",
        webSearch: "Internet search",
        allowed: "allowed",
        disabled: "disabled",
        notSet: "(agent default)",
      },
      ru: {
        title: "Параметры установки:",
        target: "Целевой проект",
        language: "Язык",
        agent: "Агент",
        model: "Модель",
        effort: "Уровень усилий",
        webSearch: "Интернет-поиск",
        allowed: "разрешён",
        disabled: "отключён",
        notSet: "(по умолчанию агента)",
      },
    }[locale];

    process.stdout.write(
      [
        "",
        selectionMessages.title,
        `- ${selectionMessages.target}: ${targetRoot}`,
        `- ${selectionMessages.language}: ${locale}`,
        `- ${selectionMessages.agent}: ${agentId}`,
        `- ${selectionMessages.model}: ${model ?? selectionMessages.notSet}`,
        `- ${selectionMessages.effort}: ${reasoningEffort ?? selectionMessages.notSet}`,
        `- ${selectionMessages.webSearch}: ${
          webSearch ? selectionMessages.allowed : selectionMessages.disabled
        }`,
        "",
      ].join("\n"),
    );
  }

  const result = await installToProject({
    targetRoot,
    locale,
    agentId,
    agentConfig,
    webSearch,
  });
  const messages = {
    en: {
      filesInstalled: `Idea2Go files installed in ${result.targetRoot}.`,
      resources: "Runtime",
      launcher: "CLI launcher",
      distributionRemoved: "Unchanged distribution files removed",
      distributionPreserved:
        "Changed, unknown, or non-regular distribution paths kept",
      cleanupWarning: "Cleanup warning",
      permissionsNotice:
        "Normal operation does not require full-access or bypass modes.",
    },
    ru: {
      filesInstalled: `Файлы Idea2Go установлены в ${result.targetRoot}.`,
      resources: "Среда выполнения",
      launcher: "Лаунчер CLI",
      distributionRemoved: "Удалено неизменённых файлов дистрибутива",
      distributionPreserved:
        "Сохранено изменённых, неизвестных или нестандартных объектов дистрибутива",
      cleanupWarning: uiLocale ? "Не все файлы дистрибутива удалось проверить или удалить" : "Предупреждение очистки",
      permissionsNotice:
        "Для обычной работы не требуются режимы полного доступа или обхода разрешений.",
    },
  }[locale];

  process.stdout.write(`\n${messages.filesInstalled}\n`);

  // In-place cleanup can remove the directory the installer was launched from.
  const currentRoot = await realpath(process.cwd());
  const cleanup = await cleanupCopiedDistribution(result.targetRoot);
  for (const warning of cleanup.warnings) {
    process.stderr.write(`${messages.cleanupWarning}: ${warning}\n`);
  }

  process.stdout.write(
    [
      `${messages.resources}: ${result.resourceRoot}`,
      `${messages.launcher}: ${result.cliPath}`,
      `${uiLocale === "ru" ? "Валидатор" : "Validator"}: ${result.validatorPath}`,
      ...(cleanup.removed.length > 0
        ? [`${messages.distributionRemoved}: ${cleanup.removed.length}.`]
        : []),
      ...(cleanup.preserved.length > 0
        ? [`${messages.distributionPreserved}: ${cleanup.preserved.length}.`]
        : []),
      "",
      formatPostInstallHelp(uiLocale ?? locale, currentRoot === result.targetRoot ? undefined : result.targetRoot),
      messages.permissionsNotice,
      "",
    ].join("\n"),
  );
}

async function loadWizard() {
  try {
    const { runWizard } = await import("./tui/dist/installer.mjs");
    if (typeof runWizard !== "function") throw new Error("Missing runWizard export.");
    return runWizard;
  } catch (error) {
    throw new InstallError("IDEA2GO-INSTALL-006",
      `Cannot load the installer wizard: ${error.message}\nRun the text installer: ./install.sh --target .`);
  }
}

export async function main(args = process.argv.slice(2)) {
  const useTui = args.length === 0 &&
    process.stdin.isTTY === true &&
    process.stdout.isTTY === true &&
    process.env.TERM !== "dumb";
  let uiLocale;
  const ignoreInterrupt = () => {};
  try {
    let selections;
    if (useTui) {
      const runWizard = await loadWizard();
      const result = await runWizard();
      if (result.cancelled) return;
      ({ selections, uiLocale } = result);
      // Ink has released the terminal. Protect writes from a late Ctrl+C.
      process.on("SIGINT", ignoreInterrupt);
    } else {
      selections = await completeInstallerSelections(parseInstallerArguments(args));
    }
    await executeInstallation(selections, uiLocale);
  } catch (error) {
    const code = error instanceof InstallError || (useTui && error.code)
      ? error.code : "IDEA2GO-INSTALL-999";
    const title = uiLocale === "ru" ? "Ошибка установки.\n" : uiLocale ? "Installation failed.\n" : "";
    process.stderr.write(`${code}\n\n${title}${error.message}\n`);
    process.exitCode = 1;
  } finally {
    if (useTui) process.off("SIGINT", ignoreInterrupt);
  }
}

if (import.meta.main) {
  await main();
}
