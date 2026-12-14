// Real app-server trust setup in an isolated, disposable Codex configuration. No model turn.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFileSync } = require('node:child_process');
const { CodexClient } = require('../src/codex/client');
const { setupTrust, kitHooks } = require('../src/codex/trust');

(async () => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'idea2go-trust-smoke-'));
  const root = path.join(await fs.realpath(temporary), 'kit.test "quoted" \'проект\'');
  const configDir = path.join(temporary, 'codex-config');
  await fs.mkdir(root); await fs.mkdir(configDir);
  execFileSync('bun', [path.join(__dirname, '../test/setup-fixture.mjs'), root, 'en', 'tasks']);
  await fs.writeFile(path.join(configDir, 'config.toml'), '[projects."/unrelated/project"]\ntrust_level = "untrusted"\n[hooks.state.unrelated]\nenabled = false\ntrusted_hash = "keep"\n');
  const client = new CodexClient({ cwd: root, spawnProcess: (command, args, options) => spawn(command, args, {
    ...options, env: { ...process.env, CODEX_HOME: configDir },
  }) });
  let writes = 0;
  const request = client.request.bind(client);
  client.request = (method, params) => { if (method === 'config/batchWrite') writes++; return request(method, params); };
  const configure = () => setupTrust({ client, root, check() {}, report: message => console.log(message),
    reconnect: async () => { client.dispose(); await client.connect(); },
  });
  try {
    await client.connect();
    await configure();
    assert.equal(writes, 2);
    const result = await client.request('hooks/list', { cwds: [root] });
    assert.ok(kitHooks(result, root).every(h => h.enabled && h.trustStatus === 'trusted'));
    await configure(); assert.equal(writes, 2, 'ready trust is not rewritten');
    const hooksPath = path.join(root, '.codex/hooks.json');
    const hooks = JSON.parse(await fs.readFile(hooksPath, 'utf8'));
    hooks.hooks.UserPromptSubmit[0].hooks[0].timeout = 11;
    await fs.writeFile(hooksPath, JSON.stringify(hooks));
    await configure(); assert.equal(writes, 3, 'modified hook hash trusted');
    const config = await client.request('config/read', { cwd: root, includeLayers: true });
    assert.equal(config.config.projects['/unrelated/project'].trust_level, 'untrusted');
    assert.deepEqual(config.config.hooks.state.unrelated, { enabled: false, trusted_hash: 'keep' });
    console.log('IDEA2GO_TRUST_SMOKE_PASSED: project trust, two hook hashes, idempotence, modified hook, literal path, unrelated settings preserved.');
  } finally { client.dispose(); await fs.rm(temporary, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
