/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Workflow decisions are exact user messages interpreted by the installed kit's hooks.
// The extension never writes STATUS, TRACE, registries, or approved artifacts.
function approvalBlockers(model, stageId) {
  const stage = model.stages.find(s => s.id === stageId);
  if (!stage) return ['Unknown stage'];
  const blockers = [];
  if (stage.state !== 'draft') blockers.push(`${stage.id} is ${stage.state}`);
  if (!stage.exists) blockers.push(`${stage.artifact} does not exist`);
  for (const error of model.errors) {
    const owner = model.stages.find(s => s.artifact === error.file);
    if (!owner || model.stages.indexOf(owner) <= model.stages.indexOf(stage)) blockers.push(`${error.file}: ${error.message}`);
  }
  return [...new Set(blockers)];
}

function stagePrompt(action, model, stageId) {
  const stage = model.stages.find(s => s.id === model.currentStage);
  if (action === 'approve') {
    const blockers = approvalBlockers(model, stage.id);
    if (blockers.length) throw new Error(blockers.join('\n'));
    return '$idea2go-approve';
  }
  if (action === 'reject') {
    if (stage.state !== 'draft') throw new Error('Use Reopen to revise an approved stage.');
    return '$idea2go-reject';
  }
  if (action === 'reopen') {
    const target = model.stages.find(s => s.id === stageId);
    if (!target || target.state !== 'approved') throw new Error('Only an approved stage can be reopened.');
    return `$idea2go-reject ${target.id}`;
  }
  if (action === 'draft') {
    if (stage.state !== 'draft') throw new Error('The workflow is complete. Reopen an approved stage to revise it.');
    return `$${stage.skill}`;
  }
  if (action === 'review') return `Review ${stage.artifact} against the installed Idea2Go workflow and its upstream artifacts. Report actionable issues in the language of the artifact. Do not modify files or approve stages.`;
  throw new Error(`Unknown action: ${action}`);
}

function chatDisplayText(text) {
  if (!/^(?:\$idea2go-[^\n]+|The Idea2Go workflow is complete\.[^\n]*)\n\n\[Idea2Go Chat context\]\n/.test(text)) return text;
  const separator = '\n\nUser message:\n';
  const start = text.indexOf(separator);
  return start === -1 ? text : text.slice(start + separator.length);
}

module.exports = { approvalBlockers, stagePrompt, chatDisplayText };
