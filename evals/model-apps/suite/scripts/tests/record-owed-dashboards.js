#!/usr/bin/env node
'use strict';
// Record the publishes of a declared dashboard release 2.31.1 leaves owed (helpers/owed-dashboards.js DEBTS), as features/dashboard-older-attempts.test.js goes on
// with them: the files of the app's workspace, both layers of the dashboard, and whether that release's own next build pays the debt or stops. Run over
// `git archive` of that release, e.g.
//   git archive <commit of 2.31.1> plugins/model-apps | tar -x -C <dir>
//   node scripts/tests/record-owed-dashboards.js --out scripts/tests/fixtures/owed-dashboards.json.gz <dir>
// The environment is this checkout's stand-in, as for record-older-dashboard-attempts.js. No test writes the fixture.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { ORIGIN, LANGUAGES, DEBTS, specOf, dashboardOf, otherOf, captioned, environment, sentOf } = require('./helpers/owed-dashboards.js');

async function build(root, { wire, dir, dashboard, as }) {
  const load = (name) => require(path.join(root, 'plugins', 'model-apps', 'scripts', 'host', name));
  const { createMakerSdk, createNodeWorkspaceStorage } = load('sdk-bundle.js');
  const barrier = load('publication-barrier.js').createPublicationBarrier();
  const sendObserver = load('managed-feature-contract.js').createAttemptSendObserver();
  const httpClient = load('sdk-http-client.js').createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(40), request: barrier.gateRequest(sendObserver.wrap(wire.request)), sleep: async () => {} });
  const copies = fs.mkdtempSync(path.join(os.tmpdir(), 'owed-dashboard-sdk-'));
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(copies), instanceUrl: ORIGIN, httpClient, languageCode: as });
  await sdk.initWorkspace();
  const at = wire.log.length;
  let stop = null;
  try {
    await load('sdk-build.js').runSdkBuild(specOf(dashboard), { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {}, phases: ['dashboards'], publicationBarrier: barrier, sendObserver, publicationSettle: { sleep: async () => {} }, provisionedLanguages: async () => LANGUAGES });
  } catch (e) { stop = String(e.message).split('\n')[0]; } finally { fs.rmSync(copies, { recursive: true, force: true }); }
  return { stop, sent: sentOf(wire.log.slice(at)) };
}

async function leave(root, { built, hidden, same, drafted, unpublished }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owed-dashboard-'));
  const { wire, account } = environment();
  const other = otherOf(built);
  if (hidden) account.hide = other;
  const run = (name) => build(root, { wire, dir, dashboard: dashboardOf(name), as: built });
  const first = await run('Karte');
  if (first.stop) throw new Error(first.stop);
  const rows = (change) => { for (const layer of [wire.saved, wire.published]) for (const row of layer.values()) if (row.formxml) change(row, layer); };
  if (same) {
    rows((row) => { row.formxml = captioned(row.formxml, other, 'Plan'); });
    const again = await run('Karte');
    if (again.stop) throw new Error(again.stop);
  }
  account.cutAfterMember = true;
  await run('Plan');
  account.cutAfterMember = false;
  const files = () => Object.fromEntries(fs.readdirSync(dir).filter((n) => /^managed-bindings\..+\.json$/.test(n)).map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')]));
  const group = () => JSON.parse(Object.values(files())[0]).groups.find((g) => g.family === 'dashboard');
  const made = group();
  if (made.publication.state !== 'owed' || made.proofSchema !== 'dashboard-v1') throw new Error(`no such debt: ${made.publication.state} ${made.proofSchema}`);
  if (drafted) {
    if (unpublished) wire.published.clear();
    rows((row, layer) => { if (layer === wire.saved) row.formxml = captioned(row.formxml, other, 'Entwurf'); });
    // Where that release would publish the draft too, it is cut off before it could.
    account.cutAfterMember = !!unpublished;
    await run('Plan');
    account.cutAfterMember = false;
    const now = group();
    if (now.proof.savedSha256 === made.proof.savedSha256 || now.publication.desiredSha256 !== made.publication.desiredSha256 || now.publication.state !== 'owed') throw new Error('not proved again with the debt kept');
  }
  const left = { files: files(), saved: [...wire.saved.values()].map((r) => ({ ...r })), published: [...wire.published.values()].map((r) => ({ ...r })) };
  const next = await run('Plan');
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...left, next };
}

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--out');
  const [root] = args.filter((a, i) => i !== at && i !== at + 1);
  if (at < 0 || !args[at + 1] || !root) throw new Error('usage: record-owed-dashboards.js --out <file> <checkout of 2.31.1>');
  const recorded = {};
  for (const [name, debt] of Object.entries(DEBTS)) {
    recorded[name] = await leave(path.resolve(root), debt);
    console.log(`${name}: next ${recorded[name].next.stop ? recorded[name].next.stop.slice(0, 160) : 'done'} ${recorded[name].next.sent}`);
  }
  fs.writeFileSync(path.resolve(args[at + 1]), zlib.gzipSync(JSON.stringify(recorded), { level: 9 }));
}
if (require.main === module) main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
