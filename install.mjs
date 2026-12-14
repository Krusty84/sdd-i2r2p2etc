/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";

import {
  cleanupCopiedDistribution,
  InstallError,
  MODEL_OPTIONS,
  installToProject,
  validateInstallationSelections,
} from "./installer-lib.mjs";

const USAGE = [
  "Usage: install.sh [--target <directory>] [--locale en|ru]",
  "  [--model <model-id>] [--reasoning-effort <effort>]",
  "  [--web-search true|false]",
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
    model: null,
    reasoningEffort: null,
    webSearch: null,
  };
  const keys = {
    "--target": "target",
    "--locale": "locale",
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

  if (
    selections.locale !== null &&
    !new Set(["en", "ru"]).has(selections.locale)
  ) {
    argumentError();
  }
  if (selections.target !== null && selections.target.length === 0) {
    argumentError();
  }
  const modelOption = MODEL_OPTIONS.find(
    (option) => option.id === selections.model,
  );
  if (selections.model !== null && !modelOption) {
    argumentError();
  }
  if (
    selections.reasoningEffort !== null &&
    !MODEL_OPTIONS.some((option) =>
      option.reasoningEfforts.includes(selections.reasoningEffort),
    )
  ) {
    argumentError();
  }
  if (
    modelOption &&
    selections.reasoningEffort !== null &&
    !modelOption.reasoningEfforts.includes(selections.reasoningEffort)
  ) {
    argumentError();
  }

  return selections;
}

export function parseLocaleArgument(args) {
  return parseInstallerArguments(args).locale;
}

async function askChoice(ask, title, choices, invalidMessage) {
  while (true) {
    const list = choices
      .map((choice, index) => `${index + 1}. ${choice}`)
      .join("\n");
    const answer = await ask(`${title}\n\n${list}\n\n> `);
    const index = Number(answer.trim()) - 1;
    if (Number.isInteger(index) && choices[index] !== undefined) {
      return choices[index];
    }
    process.stdout.write(`${invalidMessage}\n`);
  }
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

async function completeInstallerSelections(selections) {
  const installationSelections = {
    locale: selections.locale,
    model: selections.model,
    reasoningEffort: selections.reasoningEffort,
    webSearch: selections.webSearch,
  };
  if (Object.values(installationSelections).every((value) => value !== null)) {
    validateInstallationSelections(selections);
    return selections;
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
      ).then((choice) => (choice === "English" ? "en" : "ru")));
    const messages = {
      en: {
        model: "Select Codex model",
        effort: "Select reasoning effort",
        invalid: "Enter one of the listed numbers.",
      },
      ru: {
        model: "Выберите модель Codex",
        effort: "Выберите уровень усилий",
        invalid: "Введите один из указанных номеров.",
      },
    }[locale];
    const compatibleModels =
      selections.reasoningEffort === null
        ? MODEL_OPTIONS
        : MODEL_OPTIONS.filter((option) =>
            option.reasoningEfforts.includes(selections.reasoningEffort),
          );
    const model =
      selections.model ??
      (await askChoice(
        ask,
        messages.model,
        compatibleModels.map((option) => option.id),
        messages.invalid,
      ));
    const modelOption = MODEL_OPTIONS.find((option) => option.id === model);
    const reasoningEffort =
      selections.reasoningEffort ??
      (await askChoice(
        ask,
        messages.effort,
        modelOption.reasoningEfforts,
        messages.invalid,
      ));
    const webSearch =
      selections.webSearch ?? (await askWebSearchPermission(ask, locale));
    const completed = {
      ...selections,
      locale,
      model,
      reasoningEffort,
      webSearch,
    };
    validateInstallationSelections(completed);
    return completed;
  } finally {
    readline.close();
  }
}

export function formatPostInstallHelp(locale) {
  const messages = {
    en: [
      "Installation complete. Next steps:",
      "1. Start a new Codex session in this project, verify project trust, and use /hooks to review and trust both Idea2Go hooks.",
      "2. Work through the stages: idea -> requirements -> tasks.",
      "3. Enter each Idea2Go command in the Codex chat as a separate message, not in the terminal.",
      "",
      "IDEA example:",
      "1. Send $idea2go-idea to create or revise docs/IDEA.md.",
      "2. Review the resulting artifact.",
      "3. Invoke $idea2go-approve to accept the current stage, or $idea2go-reject to revise it.",
      "4. Approval freezes the artifact and unlocks requirements. Continue with $idea2go-requirements.",
      "",
      "Command reference:",
      "- Read .agents/STATUS.json to inspect stage states and artifact paths.",
      "- Run ./Idea2Go-Validator in the terminal without arguments to check project state and documents.",
      "- $idea2go-idea, $idea2go-requirements, $idea2go-tasks — create or update an artifact.",
      "- $idea2go-approve — generate traceability, approve the current stage and unlock the next one, if any.",
      "- $idea2go-reject — keep the current stage in draft for revision.",
      "- After an interruption with a pending journal, the next decision only recovers state.",
    ],
    ru: [
      "Установка завершена. Что делать дальше:",
      "1. Запустите новую сессию Codex в этом проекте, проверьте доверие к проекту и через /hooks проверьте и разрешите оба хука Idea2Go.",
      "2. Последовательно пройдите этапы: idea -> requirements -> tasks.",
      "3. Вводите каждую команду Idea2Go в чат Codex отдельным сообщением, не в терминале.",
      "",
      "Пример для этапа IDEA:",
      "1. Отправьте $idea2go-idea, чтобы создать или доработать docs/IDEA.md.",
      "2. Изучите полученный артефакт.",
      "3. Явно вызовите $idea2go-approve, чтобы утвердить текущий этап, или $idea2go-reject, чтобы отклонить и доработать.",
      "4. После утверждения артефакт будет заморожен и откроется этап requirements. Продолжите с $idea2go-requirements.",
      "",
      "Справочник команд:",
      "- Просматривайте .agents/STATUS.json, чтобы узнать состояния этапов и пути к артефактам.",
      "- Запустите ./Idea2Go-Validator в терминале без аргументов, чтобы проверить состояние проекта и документы.",
      "- $idea2go-idea, $idea2go-requirements, $idea2go-tasks — создать или обновить артефакт.",
      "- $idea2go-approve — создать трассировку, утвердить этап и открыть следующий, если он есть.",
      "- $idea2go-reject — оставить текущий этап в статусе draft для доработки.",
      "- Если после сбоя остался журнал, следующая команда решения только восстановит состояние.",
    ],
  };

  return `${messages[locale].join("\n")}\n`;
}

export async function main(args = process.argv.slice(2)) {
  try {
    const selections = await completeInstallerSelections(
      parseInstallerArguments(args),
    );
    const { target, locale, model, reasoningEffort, webSearch } = selections;
    const targetRoot = path.resolve(target ?? process.cwd());
    const selectionMessages = {
      en: {
        title: "Installation settings:",
        target: "Target project",
        language: "Language",
        model: "Model",
        effort: "Reasoning effort",
        webSearch: "Internet search",
        allowed: "allowed",
        disabled: "disabled",
      },
      ru: {
        title: "Параметры установки:",
        target: "Целевой проект",
        language: "Язык",
        model: "Модель",
        effort: "Уровень усилий",
        webSearch: "Интернет-поиск",
        allowed: "разрешён",
        disabled: "отключён",
      },
    }[locale];

    process.stdout.write(
      [
        "",
        selectionMessages.title,
        `- ${selectionMessages.target}: ${targetRoot}`,
        `- ${selectionMessages.language}: ${locale}`,
        `- ${selectionMessages.model}: ${model}`,
        `- ${selectionMessages.effort}: ${reasoningEffort}`,
        `- ${selectionMessages.webSearch}: ${
          webSearch ? selectionMessages.allowed : selectionMessages.disabled
        }`,
        "",
      ].join("\n"),
    );

    const result = await installToProject({
      targetRoot,
      locale,
      model,
      reasoningEffort,
      webSearch,
    });
    const messages = {
      en: {
        filesInstalled: `Idea2Go files installed in ${result.targetRoot}.`,
        resources: "Resources",
        configuration: "Codex config",
        distributionRemoved: "Unchanged distribution files removed",
        distributionPreserved:
          "Changed, unknown, or non-regular distribution paths kept",
        cleanupWarning: "Cleanup warning",
        permissionsNotice:
          "Normal operation does not require danger-full-access or bypass permissions.",
      },
      ru: {
        filesInstalled: `Файлы Idea2Go установлены в ${result.targetRoot}.`,
        resources: "Ресурсы",
        configuration: "Конфигурация Codex",
        distributionRemoved: "Удалено неизменённых файлов дистрибутива",
        distributionPreserved:
          "Сохранено изменённых, неизвестных или нестандартных объектов дистрибутива",
        cleanupWarning: "Предупреждение очистки",
        permissionsNotice:
          "Для обычной работы не требуются danger-full-access или обход разрешений.",
      },
    }[locale];

    process.stdout.write(`\n${messages.filesInstalled}\n`);

    const cleanup = await cleanupCopiedDistribution(result.targetRoot);
    for (const warning of cleanup.warnings) {
      process.stderr.write(`${messages.cleanupWarning}: ${warning}\n`);
    }

    process.stdout.write(
      [
        `${messages.resources}: ${result.resourceRoot}`,
        `Skills: ${result.skillsRoot}`,
        `Hooks: ${result.hooksPath}`,
        `${messages.configuration}: ${result.codexConfigPath}`,
        `Validator: ${result.validatorPath}`,
        ...(cleanup.removed.length > 0
          ? [`${messages.distributionRemoved}: ${cleanup.removed.length}.`]
          : []),
        ...(cleanup.preserved.length > 0
          ? [`${messages.distributionPreserved}: ${cleanup.preserved.length}.`]
          : []),
        "",
        formatPostInstallHelp(locale),
        messages.permissionsNotice,
        "",
      ].join("\n"),
    );
  } catch (error) {
    const code =
      error instanceof InstallError ? error.code : "IDEA2GO-INSTALL-999";
    process.stderr.write(`${code}\n\n${error.message}\n`);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await main();
}
