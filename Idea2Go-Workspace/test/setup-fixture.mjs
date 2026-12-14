/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { installToProject } from '../../installer-lib.mjs';
import { writeArtifact, VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN, VALID_IDEA_RU, VALID_REQUIREMENTS_RU, VALID_TASKS_RU } from '../../tests/helpers.mjs';
const [root, locale = 'en', stage = 'idea'] = process.argv.slice(2);
const { resourceRoot } = await installToProject({ targetRoot: root, locale });
const documents = locale === 'ru' ? [VALID_IDEA_RU, VALID_REQUIREMENTS_RU, VALID_TASKS_RU] : [VALID_IDEA_EN, VALID_REQUIREMENTS_EN, VALID_TASKS_EN];
const names = ['IDEA.md', 'REQUIREMENTS.md', 'TASKS.md'];
for (const [i, content] of documents.entries()) await writeArtifact(root, names[i], content);
const { executeControlCommand } = await import('../../common/plugin/runtime/controller.mjs');
for (let index = 0; index < ['idea', 'requirements', 'tasks', 'complete'].indexOf(stage); index++) {
  await executeControlCommand({ cwd: root, pluginRoot: resourceRoot, command: { action: 'approve' } });
}
