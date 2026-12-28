'use strict';
// Every command that keeps something in a private folder, up to that folder, in one process and with the real programs: node without-powershell-child.js <plugin root> <profile folder>
// Prints one JSON line: what became of each, and the access list of what it made as `icacls /save` writes it. The plugin root is an argument, so that a released version can be asked the same.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { setup, filterFix } = require('./data-fix-journal-setup.js');

const [root, profile] = process.argv.slice(2);
const host = (name) => path.join(root, 'scripts', 'host', name);
const has = (name) => fs.existsSync(host(name));
if (process.env.POWERSHELL_WAY === 'silent' && has('windows-access-helper.js')) Object.assign(require(host('windows-access-helper.js')).limits, { startMs: 1500 });
// "name\r\nD:PAI(...)\r\n", in UTF-16
function listOf(target) {
  const out = path.join(profile, 'list.txt');
  const done = spawnSync(path.join(process.env.SystemRoot, 'System32', 'icacls.exe'), [target, '/save', out, '/L'], { encoding: 'utf8', windowsHide: true });
  const text = done.status === 0 ? fs.readFileSync(out).toString('utf16le').split('\r\n')[1] : `icacls exited ${done.status}`;
  fs.rmSync(out, { force: true });
  return text;
}
const said = (error) => `${error.code}: ${error.reason || error.message}`;

async function settingsImport() {
  let seen = null;
  const spawn = async (...given) => {
    const args = given.flat(3);
    const copy = args[args.indexOf('--settings-file') + 1];
    seen = { bytes: fs.readFileSync(copy, 'utf8'), folder: listOf(path.dirname(copy)), file: listOf(copy) };
    return { status: 0, stdout: 'Solution Imported successfully.', stderr: '' };
  };
  await require(host('solution-settings-node.js')).importThroughPac({ env: 'https://contoso.crm.dynamics.com', packagePath: path.join(profile, 'solution.zip'), settingsBytes: Buffer.from('{"a":1}') }, (text) => text, { code: 'X', message: 'x' }, { pac: { spawn }, leaving: (text) => text });
  return seen;
}
async function dataFix() {
  const runner = require(host('data-fix-runner.js'));
  const s = setup({ rows: 2 });
  const base = { ...s.base, appDir: path.join(profile, 'app') };
  const plan = await runner.planDataFix({ ...base, request: filterFix });
  const applied = await runner.applyApprovedPlan({ ...base, planId: plan.planId, approve: plan.planDigest });
  const { revertDigest } = await runner.revertApplied({ ...base, planId: plan.planId });
  const reverted = await runner.revertApplied({ ...base, planId: plan.planId, approve: revertDigest });
  const files = [...new Set(fs.readdirSync(plan.folder).map((name) => listOf(path.join(plan.folder, name))))];
  return { applied: applied.operation.status, reverted: reverted.operation.status, folder: listOf(plan.folder), files };
}
async function appCreate() {
  if (!has('app-create-journal.js')) return 'keeps no record';
  const { createJournal, openJournal } = require(host('app-create-journal.js'));
  const file = path.join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR, 'model-apps', 'app-create', `${'a'.repeat(64)}.json`);
  const made = await createJournal(file, { kind: 'open' });
  if (!made.journal) return made;
  made.journal.close();
  const again = await openJournal(file);
  if (!again.journal) return again;
  again.journal.close();
  return { folder: listOf(path.dirname(file)), file: listOf(file) };
}
async function pageCreate() {
  if (!has('page-create-record.js')) return 'keeps no record';
  const genpage = { create: async ({ beforeSend }) => { await beforeSend('7c9e6679-7425-40de-944b-e07fc1f90ae7', { sourceSha256: 'a'.repeat(64) }); return {}; } };
  await require(host('page-create-record.js')).recordedPageCreate(genpage, { env: 'https://contoso.crm.dynamics.com', 'app-id': '0f8fad5b-d9cb-469f-a165-70867728950e', 'code-file': 'page.tsx' }, { name: 'Account Metrics', source: 'export default function Page() { return null; }' });
  const dir = path.join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR, 'model-apps', 'page-create');
  const [name] = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  return name ? { folder: listOf(dir), file: listOf(path.join(dir, name)) } : 'no record';
}

(async () => {
  const outcome = {};
  for (const [name, run] of Object.entries({ settingsImport, dataFix, appCreate, pageCreate })) {
    const from = Date.now();
    // eslint-disable-next-line no-await-in-loop
    outcome[name] = await run().catch(said);
    outcome[`${name}Ms`] = Date.now() - from;
  }
  outcome.left = fs.readdirSync(process.env.TEMP).filter((name) => /^model-apps-(?:list|account)-/.test(name));
  console.log(JSON.stringify(outcome));
  process.exit(0);
})();
