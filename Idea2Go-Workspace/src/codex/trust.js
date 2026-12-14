/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

const path = require('node:path');

function kitHooks(result, root) {
  const entry = result.data?.find(item => path.resolve(item.cwd) === root);
  if (!entry || entry.errors?.length) throw new Error(`Не удалось загрузить хуки проекта. ${JSON.stringify(entry?.errors || [])}`);
  return [['userPromptSubmit', 'user-prompt-submit.mjs'], ['preToolUse', 'pre-tool-use.mjs']].map(([event, file]) => {
    const handler = path.join(root, '.agents/idea2go/runtime', file);
    // The installer quotes both shell arguments. Also accept an unquoted, whitespace-free handler.
    const quoted = `'${handler.replace(/'/g, `'"'"'`)}'`;
    const matches = entry.hooks.filter(h => h.eventName === event && h.handlerType === 'command' &&
      h.sourcePath === path.join(root, '.codex/hooks.json') &&
      (h.command?.endsWith(` ${quoted}`) || (!/[\s'"$`\\]/.test(handler) && h.command?.endsWith(` ${handler}`))));
    if (matches.length !== 1) throw new Error(`Хук Idea2Go ${event}: ${matches.length ? 'найдено несколько определений' : 'не найден'}. Проверьте установку kit и .codex/hooks.json.`);
    return matches[0];
  });
}

async function setupTrust({ client, root, check, reconnect, report }) {
  const read = () => client.request('config/read', { cwd: root, includeLayers: true });
  const write = async (snapshot, keyPath, value) => {
    check();
    const layer = snapshot.layers?.find(item => item.name.type === 'user' && !item.name.profile);
    if (!layer || layer.disabledReason) throw new Error(`Пользовательская конфигурация Codex недоступна для настройки: ${layer?.disabledReason || 'слой user не найден'}. Проверьте ограничения администратора.`);
    try {
      await client.request('config/batchWrite', { edits: [{ keyPath, value, mergeStrategy: 'upsert' }],
        filePath: layer.name.file, expectedVersion: layer.version, reloadUserConfig: true });
    } catch (error) {
      throw new Error(`Не удалось сохранить доверие в ${layer.name.file}. Проверьте доступ к файлу и ограничения администратора. Если конфигурация изменилась одновременно, повторите настройку. ${error.message}`);
    }
    check();
    await reconnect();
  };
  report('Проверка доверия к проекту…');
  let config = await read();
  check();
  if (config.config.projects?.[root]?.trust_level !== 'trusted') {
    report('Настройка доверия к проекту…');
    await write(config, 'projects', { [root]: { trust_level: 'trusted' } });
    config = await read();
    check();
    if (config.config.projects?.[root]?.trust_level !== 'trusted') throw new Error('Codex не применил доверие к проекту. Проверьте ограничения администратора.');
  }
  const disabled = config.layers?.find(layer => layer.name.type === 'project' && layer.name.dotCodexFolder === path.join(root, '.codex') && layer.disabledReason);
  if (disabled) throw new Error(`Конфигурация проекта отключена: ${disabled.disabledReason}`);
  report('Проверка хуков Idea2Go…');
  const hooks = kitHooks(await client.request('hooks/list', { cwds: [root] }), root);
  check();
  const pending = hooks.filter(hook => !hook.enabled || !['trusted', 'managed'].includes(hook.trustStatus));
  if (pending.length) {
    if (pending.some(hook => hook.trustStatus === 'managed')) throw new Error('Хук Idea2Go отключён администратором. Обратитесь к администратору и повторите настройку.');
    if (pending.some(hook => !hook.key || !hook.currentHash)) throw new Error('Codex не вернул ключ или хеш хука Idea2Go. Обновите Codex и повторите настройку.');
    report('Настройка доверия к хукам Idea2Go…');
    config = await read();
    await write(config, 'hooks.state', Object.fromEntries(pending.map(hook => [hook.key, { enabled: true, trusted_hash: hook.currentHash }])));
  }
  const [hookResult, skillResult] = await Promise.all([
    client.request('hooks/list', { cwds: [root] }),
    client.request('skills/list', { cwds: [root], forceReload: true }),
  ]);
  check();
  if (kitHooks(hookResult, root).some(hook => !hook.enabled || !['trusted', 'managed'].includes(hook.trustStatus))) {
    throw new Error('Codex не подтвердил доверие к хукам Idea2Go. Проверьте изменения .codex/hooks.json и ограничения администратора, затем повторите настройку.');
  }
  const skills = skillResult.data?.find(entry => path.resolve(entry.cwd) === root);
  if (!skills || skills.errors?.length) throw new Error(`Не удалось загрузить навыки Idea2Go. ${JSON.stringify(skills?.errors || [])}`);
  for (const stage of ['idea', 'requirements', 'tasks', 'approve', 'reject']) {
    const name = `idea2go-${stage}`;
    if (!skills.skills.some(skill => skill.name === name && skill.enabled && skill.path === path.join(root, '.agents/skills', name, 'SKILL.md'))) {
      throw new Error(`Навык ${name} недоступен. Проверьте установку kit и настройки Codex.`);
    }
  }
}

module.exports = { setupTrust, kitHooks };
