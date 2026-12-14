const fs = require('node:fs/promises');
const path = require('node:path');

async function build() {
  const root = path.resolve(__dirname, '..');
  const kit = path.resolve(root, '../common/plugin');
  const runtime = ['artifact-parser', 'command-parser', 'errors', 'project-root', 'schema-validator', 'validator', 'traceability', 'identity-registry', 'trace-store', 'status-store'];
  await fs.mkdir(path.join(root, 'vendor/runtime'), { recursive: true });
  await fs.mkdir(path.join(root, 'media'), { recursive: true });
  for (const name of runtime) await fs.copyFile(path.join(kit, `runtime/${name}.mjs`), path.join(root, `vendor/runtime/${name}.mjs`));
  await fs.cp(path.join(kit, 'schemas'), path.join(root, 'vendor/schemas'), { recursive: true });
  await fs.copyFile(path.resolve(root, '../LICENSE'), path.join(root, 'LICENSE'));
  for (const name of ['common.css', 'sidebar.css', 'sidebar.js', 'chat.css', 'chat.js', 'workspace.css', 'workspace.js', 'sdd.svg']) {
    await fs.copyFile(path.join(root, 'src/ui', name), path.join(root, 'media', name));
  }
  console.log('Built UI assets and bundled the SDD kit validation runtime.');
}

build().catch(error => { console.error(error); process.exitCode = 1; });
