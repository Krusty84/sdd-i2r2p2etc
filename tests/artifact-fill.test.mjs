/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { onTestFinished, test } from "bun:test";

import { parseIdea, parseRequirements, parseTasks } from "../common/plugin/runtime/artifact-parser.mjs";
import { clearGenerated } from "../common/plugin/runtime/traceability.mjs";
import { executeControlCommand } from "../common/plugin/runtime/controller.mjs";
import {
  createInstalledProject,
  removeProject,
  SOURCE_ROOT,
  VALID_IDEA_EN,
  VALID_IDEA_RU,
  VALID_REQUIREMENTS_EN,
  VALID_REQUIREMENTS_RU,
  VALID_TASKS_EN,
  VALID_TASKS_RU,
  writeArtifact
} from "./helpers.mjs";

const stages = ["idea", "requirements", "tasks"];
const valid = {
  en: [VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN],
  ru: [VALID_IDEA_RU, VALID_REQUIREMENTS_RU, VALID_TASKS_RU]
};
const locations = {
  en: [["Problem", "block 1"], ["REQ-001", "Requirement"], ["TASK-001", "Objective"]],
  ru: [["Проблема", "block 1"], ["REQ-001", "Требование"], ["TASK-001", "Цель"]]
};
const parsers = [parseIdea, parseRequirements, parseTasks];
const samples = {
  en: [
    ["Teams lose decisions between planning and implementation.", "Describe the problem or opportunity."],
    ["The system shall change state only after an exact explicit Idea2Go decision skill invocation.", "The system shall ..."],
    ["Implement exact command parsing and deterministic transitions.", "Describe the implementation objective."]
  ],
  ru: [
    ["Решения теряются между планированием и реализацией.", "Опишите проблему или возможность."],
    ["Система меняет состояние только после явного вызова навыка решения Idea2Go.", "Система должна ..."],
    ["Реализовать разбор явных команд и детерминированные переходы.", "Опишите цель реализации."]
  ]
};
const listSamples = {
  en: [
    ["None.", "Open Questions"],
    ["- A legal exact command changes state once.", "REQ-001", "Acceptance Criteria"],
    ["- State machine tests.", "TASK-001", "Deliverables"]
  ],
  ru: [
    ["Нет.", "Открытые вопросы"],
    ["- Допустимая явная команда меняет состояние один раз.", "REQ-001", "Критерии приёмки"],
    ["- Тесты машины состояний.", "TASK-001", "Результаты"]
  ]
};

function approve(project) {
  return executeControlCommand({
    cwd: project.root,
    command: { action: "approve" },
    pluginRoot: project.pluginRoot
  });
}

async function snapshot(root) {
  const entries = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile())
    .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)))
    .sort();
  return Promise.all(entries.map(async relative => [relative, await readFile(path.join(root, relative))]));
}

async function prepare(locale, stageIndex) {
  const project = await createInstalledProject(locale);
  onTestFinished(() => removeProject(project.root));
  for (let index = 0; index < stageIndex; index += 1) {
    await writeArtifact(project.root, `${stages[index].toUpperCase()}.md`, valid[locale][index]);
    await approve(project);
  }
  // Detect even a rollback that serializes equivalent JSON with different whitespace.
  for (const filename of ["STATUS.json", "TRACE.json"]) {
    const file = path.join(project.root, ".agents", filename);
    await writeFile(file, JSON.stringify(JSON.parse(await readFile(file, "utf8"))) + "\n\n");
  }
  return project;
}

async function assertRejected(project, location) {
  const before = await snapshot(project.root);
  await assert.rejects(approve(project), error => {
    assert.equal(error.code, "IDEA2GO-VALIDATION-002");
    for (const part of location) assert.ok(error.message.includes(part), error.message);
    return true;
  });
  assert.deepEqual(await snapshot(project.root), before, "failed approve must preserve every file byte-for-byte");

  const result = spawnSync(project.validatorPath, [], { cwd: project.root, encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /IDEA2GO-VALIDATION-002/u);
  for (const part of location) assert.ok(result.stderr.includes(part), result.stderr);
  assert.deepEqual(await snapshot(project.root), before, "standalone validator must not write any files");
}

for (const locale of ["en", "ru"]) {
  for (const [stageIndex, stage] of stages.entries()) {
    test(`${locale} ${stage}: rejects the canonical template with only angle placeholders replaced`, async () => {
      const project = await prepare(locale, stageIndex);
      const template = await readFile(path.join(project.pluginRoot, "templates", `${stage}.md`), "utf8");
      await writeArtifact(project.root, `${stage.toUpperCase()}.md`, template.replace(/<(?!!--)[^>\n]+>/g, "x"));
      await assertRejected(project, locations[locale][stageIndex]);
    });

    test(`${locale} ${stage}: both entry points reject partial prompts and isolated ellipses without writes`, async () => {
      const project = await prepare(locale, stageIndex);
      const [filled, prompt] = samples[locale][stageIndex];
      const [listText, ...listLocation] = listSamples[locale][stageIndex];
      const cases = [
        [filled, prompt, locations[locale][stageIndex]],
        [filled, ` \t${prompt.split(" ").join(" \t\n  ")}  `, locations[locale][stageIndex]],
        ...["...", "…"].flatMap(ellipsis => [
          [filled, ` \t${ellipsis}  `, locations[locale][stageIndex]],
          [listText, `- Completed work.\n- ${ellipsis}\n- Reviewed work.`, [...listLocation, "list item"]]
        ])
      ];
      for (const [original, replacement, location] of cases) {
        await writeArtifact(project.root, `${stage.toUpperCase()}.md`, valid[locale][stageIndex].replace(original, replacement));
        await assertRejected(project, location);
      }
      const templatePath = path.join(project.pluginRoot, "templates", `${stage}.md`);
      const template = await readFile(templatePath, "utf8");
      const installedPrompt = "Describe the decision required by this installed template.";
      await writeFile(templatePath, template.replace(prompt, installedPrompt));
      await writeArtifact(project.root, `${stage.toUpperCase()}.md`, valid[locale][stageIndex].replace(filled, installedPrompt));
      await assertRejected(project, locations[locale][stageIndex]);
    });

    test(`${locale} ${stage}: accepts filled artifacts, x, and prompts mentioned in longer blocks`, async () => {
      const project = await prepare(locale, stageIndex);
      const template = await readFile(path.join(project.pluginRoot, "templates", `${stage}.md`), "utf8");
      const [filled, prompt] = samples[locale][stageIndex];
      const [listText] = listSamples[locale][stageIndex];
      const contents = [
        valid[locale][stageIndex],
        valid[locale][stageIndex].replace(filled, "x"),
        valid[locale][stageIndex].replace(filled, `The guide says: ${prompt} The reviewed decision is documented here.`),
        valid[locale][stageIndex].replace(listText, "- A pending operation shows ... while running.\n- The label changes to … during loading.")
      ];
      for (const content of contents) {
        assert.doesNotThrow(() => parsers[stageIndex](content, template));
        await writeArtifact(project.root, `${stage.toUpperCase()}.md`, content);
        const before = await snapshot(project.root);
        const result = spawnSync(project.validatorPath, [], { cwd: project.root, encoding: "utf8" });
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(await snapshot(project.root), before);
      }
      // Approve a document containing all the positive variants together.
      const content = valid[locale][stageIndex]
        .replace(filled, `x\n\nThe guide says: ${prompt} The reviewed decision is documented here.`)
        .replace(listText, "- A pending operation shows ... while running.\n- The label changes to … during loading.");
      await writeArtifact(project.root, `${stage.toUpperCase()}.md`, content);
      await approve(project);
      assert.equal(clearGenerated(await readFile(path.join(project.root, "docs", `${stage.toUpperCase()}.md`), "utf8")), content);
    });
  }
}

for (const locale of ["en", "ru"]) {
  const rationale = locale === "en" ? "**Rationale:**" : "**Обоснование:**";

  test(`${locale} idea: rejects the old goals section and requires expectation rationale`, async () => {
    const project = await prepare(locale, 0);
    const idea = valid[locale][0];
    const goals = locale === "en" ? "## Goals" : "## Цели";
    const actors = locale === "en" ? "## Actors" : "## Участники";
    await writeArtifact(project.root, "IDEA.md", idea.replace(actors, `${goals}\n\nx\n\n${actors}`));
    await assertRejected(project, [goals]);
    await writeArtifact(project.root, "IDEA.md", idea.replace(rationale, ""));
    await assertRejected(project, ["EXP-001"]);
  });

  test(`${locale} requirements: rejects the old rationale field and requires acceptance criteria`, async () => {
    const project = await prepare(locale, 1);
    const requirements = valid[locale][1];
    const criteria = locale === "en" ? "**Acceptance Criteria:**" : "**Критерии приёмки:**";
    await writeArtifact(project.root, "REQUIREMENTS.md", requirements.replace(criteria, `${rationale}\n\nx\n\n${criteria}`));
    await assertRejected(project, ["REQ-001"]);
    await writeArtifact(project.root, "REQUIREMENTS.md", requirements.replace(criteria, ""));
    await assertRejected(project, ["REQ-001"]);
  });

  test(`${locale} idea: checks every prose section against its own template block`, async () => {
    const template = await readFile(path.join(SOURCE_ROOT, "locales", locale, "templates", "idea.md"), "utf8");
    const sections = locale === "en"
      ? ["Problem", "Actors", "Considered Alternatives", "Constraints", "Assumptions", "Out of Scope", "Open Questions"]
      : ["Проблема", "Участники", "Рассмотренные варианты", "Ограничения", "Допущения", "Вне области проекта", "Открытые вопросы"];
    for (const section of sections) {
      const body = new RegExp(`(?<=## ${section}\\n\\n)[\\s\\S]*?(?=\\n## |$)`, "u");
      const prompt = template.match(body)[0].trim();
      const content = valid[locale][0].replace(body, `${prompt}\n`);
      assert.throws(() => parseIdea(content, template), error =>
        error.code === "IDEA2GO-VALIDATION-002" && error.message.includes(section)
      );
    }
    const [filled, prompt] = samples[locale][0];
    const actors = locale === "en" ? "Developers and reviewers." : "Разработчики и ревьюеры.";
    assert.doesNotThrow(() => parseIdea(valid[locale][0].replace(actors, prompt), template), "a prompt in another section is not a match");
    assert.doesNotThrow(() => parseIdea(valid[locale][0].replace(filled, `### ${prompt}\n\n${filled}`), template), "headings are not content prompts");
    for (const section of locale === "en" ? ["Constraints", "Open Questions"] : ["Ограничения", "Открытые вопросы"]) {
      const body = new RegExp(`(?<=## ${section}\\n\\n)[\\s\\S]*?(?=\\n## |$)`, "u");
      assert.doesNotThrow(() => parseIdea(valid[locale][0].replace(body, locale === "en" ? "None.\n" : "Нет.\n"), template));
    }
    for (const marker of ["-", "*", "+", "1.", "1)"]) {
      for (const ellipsis of ["...", "…"]) {
        const content = valid[locale][0].replace(filled, `- A filled item.\n${marker} ${ellipsis}\n- Another filled item.`);
        assert.throws(() => parseIdea(content, template), error =>
          error.code === "IDEA2GO-VALIDATION-002" && error.message.includes("list item 2")
        );
      }
    }
  });

  for (const [stageIndex, stage] of stages.entries()) {
    test(`${locale} ${stage}: derives field and list prompts from the supplied template for every record`, async () => {
      const template = await readFile(path.join(SOURCE_ROOT, "locales", locale, "templates", `${stage}.md`), "utf8");
      const prefix = ["EXP", "REQ", "TASK"][stageIndex];
      const record = valid[locale][stageIndex].match(/^### [\s\S]*?(?=^## )/mu)[0];
      const fields = [...record.matchAll(/\*\*([^*\n]+):\*\*/gu)].map(match => match[1]);
      const referenceCount = stageIndex === 0 ? 0 : 1;
      for (const field of fields.slice(referenceCount)) {
        const body = new RegExp(`(?<=\\*\\*${field}:\\*\\*)[\\s\\S]*?(?=\\n\\*\\*|\\n## |$)`, "u");
        const canonicalValue = template.match(body)[0];
        assert.throws(() => parsers[stageIndex](valid[locale][stageIndex].replace(body, canonicalValue), template), {
          code: "IDEA2GO-VALIDATION-002"
        });
        const prompt = "Complete the locally installed content instruction.";
        const secondRecord = record.replace(`${prefix}-001`, `${prefix}-002`).replace(body, `\n\n- Filled item.\n- ${prompt}\n- Another filled item.\n\n`);
        const content = valid[locale][stageIndex].replace(record, record + secondRecord);
        for (const templateValue of [prompt, `- ${prompt.split(" ").join(" \t\n  ")}`]) {
          const localTemplate = template.replace(body, `\n\n${templateValue}\n`);
          assert.throws(() => parsers[stageIndex](content, localTemplate), error =>
            error.code === "IDEA2GO-VALIDATION-002" && error.message.includes(`${prefix}-002`) && error.message.includes(field) && error.message.includes("list item 2")
          );
          assert.doesNotThrow(() => parsers[stageIndex](content.replace(prompt, `Reviewed instruction: ${prompt} The result is attached.`), localTemplate));
        }
        for (const ellipsis of ["...", "…"]) {
          for (const value of [`\n\n${ellipsis}\n`, ` - ${ellipsis}\n`]) {
            const incomplete = valid[locale][stageIndex].replace(body, value);
            assert.throws(() => parsers[stageIndex](incomplete, template), error =>
              error.code === "IDEA2GO-VALIDATION-002" && error.message.includes(`${prefix}-001`) && error.message.includes(field)
            );
          }
        }
      }
    });

    test(`${locale} ${stage}: excludes titles, field labels, IDs, and traceability rows from prompts`, async () => {
      const template = await readFile(path.join(SOURCE_ROOT, "locales", locale, "templates", `${stage}.md`), "utf8");
      const [filled, prompt] = samples[locale][stageIndex];
      const content = valid[locale][stageIndex]
        .replace(/^(### .+ — ).+$/mu, `$1${prompt}`)
        .replace(filled, valid[locale][stageIndex].match(/\*\*([^*\n]+):\*\*/u)[1])
        .replace(/^(\| (?:REQ|TASK)-001 \|).*$/mu, `$1 ... | ${prompt} |`);
      assert.doesNotThrow(() => parsers[stageIndex](content, template));
    });
  }
}
