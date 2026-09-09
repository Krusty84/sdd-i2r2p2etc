const path = require('node:path');
const { CodexClient } = require('../src/codex/client');
const cwd = path.resolve(process.argv[2] || process.cwd());
const client = new CodexClient({ cwd, log: () => {} });
client.on('request', request => client.rejectRequest(request.id));
(async () => {
  try {
    await client.connect();
    const account = await client.request('account/read', { refreshToken: false });
    const hooks = await client.request('hooks/list', { cwds: [cwd] });
    const skills = await client.request('skills/list', { cwds: [cwd], forceReload: true });
    const models = await client.request('model/list', {});
    const thread = await client.request('thread/start', { cwd, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'on-request' });
    console.log(JSON.stringify({ initialized: true, authenticated: !!account.account, modelCount: models.data.length,
      ephemeralThreadCreated: !!thread.thread.id,
      hooks: hooks.data.flatMap(entry => entry.hooks.filter(h => h.sourcePath === path.join(cwd, '.codex/hooks.json')).map(h => ({ event: h.eventName, enabled: h.enabled, trust: h.trustStatus }))),
      skills: skills.data.flatMap(entry => entry.skills.filter(s => s.name.startsWith('idea2go-')).map(s => ({ name: s.name, enabled: s.enabled }))),
    }, null, 2));
  } finally { client.dispose(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
