'use strict'; // @test area=cli layer=entry kind=behaviour
// A dashboard decision key (`--authorize resume|keep|relinquish:dashboard-create:<id>/<generation>`, `relinquish:dashboard-record:<sha256>`),
// through the real command line: the invocation records the one decision under the app's build lease and STOPS. It is routed before the auth
// check, the language read, the SDK and completion telemetry, so neither an accepted nor a refused key makes a network request or starts a
// process (a preloaded spy counts every socket, HTTP request and child process the command opens). A key that has been used, one given with
// another key, one on a dry run and one given while a build of the same app holds the workspace authorize nothing and leave the record as it was.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { appUniqueName } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { withAppBuildLease, isBuildLeaseActive } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const { openDashboardJournal, readJournalFile, journalFile, applyDashboardDecision } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-create-journal.js');
const { environmentFingerprint, workspaceRoot } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');

const SCRIPT = path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js');
const ENV = 'https://contoso.crm.dynamics.com';
const ID = '3f2b8a10-5c4d-4e6f-8a9b-0c1d2e3f4a5b';
const spec = {
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
  app: { name: 'Decision Probe' },
  entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
};
const APP = appUniqueName(spec);

// Every way out of the process this command could take: a spy preloaded into it appends one line per attempt and refuses it.
const SPY = `'use strict';
const fs = require('node:fs');
const log = (what) => { fs.appendFileSync(process.env.DECISION_SPY_LOG, what + '\\n'); throw new Error('network spy: ' + what); };
for (const m of ['http', 'https']) { const mod = require('node:' + m); mod.request = () => log(m + '.request'); mod.get = () => log(m + '.get'); }
const net = require('node:net'); net.connect = net.createConnection = () => log('net.connect');
require('node:tls').connect = () => log('tls.connect');
const cp = require('node:child_process'); for (const f of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) cp[f] = () => log('child_process.' + f);
if (typeof globalThis.fetch === 'function') globalThis.fetch = () => log('fetch');
`;

async function setup() {
  const dir = makeTempDir('dashboard-decision-cli-');
  const specPath = path.join(dir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const workspaceDir = path.join(dir, '.maker-workspace');
  fs.mkdirSync(workspaceDir);
  const spy = path.join(dir, 'spy.js');
  fs.writeFileSync(spy, SPY);
  const azureConfig = path.join(dir, 'azure-config');
  fs.mkdirSync(azureConfig);
  // A held entry, written the way a build writes one: under the app's build lease, by one compare-and-swap.
  const entry = await withAppBuildLease({ workspaceDir, appUniqueName: APP }, (lease) => {
    const journal = openDashboardJournal({ workspaceDir, environment: ENV, appUniqueName: APP, solutionUniqueName: 'contoso', leaseOk: () => isBuildLeaseActive(lease, workspaceDir, APP) });
    const held = journal.next(journal.draft('Orders', ID, { sha256: 'a'.repeat(64), tablet: false }, { name: 'Orders' }), { state: 'created', pub: 'done', held: { reason: 'conflict' } });
    assert.deepStrictEqual(journal.cas('Orders', undefined, held), { ok: true });
    return held;
  });
  const file = journalFile(workspaceRoot(workspaceDir), environmentFingerprint(ENV), APP.toLowerCase(), 'contoso');
  const run = (...authorize) => {
    const spyLog = path.join(dir, `spy-${Date.now()}-${Math.random()}.log`);
    const r = spawnSync(process.execPath, ['--require', spy, SCRIPT, '--env', ENV, '--spec', `@${specPath}`, ...authorize], {
      encoding: 'utf8',
      timeout: 60000,
      // No az on PATH and an empty Azure CLI profile: nothing this command could reach would find a token.
      env: { ...process.env, PATH: path.dirname(process.execPath), AZURE_CONFIG_DIR: azureConfig, DECISION_SPY_LOG: spyLog, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    });
    const calls = fs.existsSync(spyLog) ? fs.readFileSync(spyLog, 'utf8').trim().split('\n').filter(Boolean) : [];
    return { status: r.status, out: `${r.stdout}${r.stderr}`, calls };
  };
  return { dir, workspaceDir, file, entry, run, bytes: () => fs.readFileSync(file, 'utf8') };
}

test('an accepted keep is recorded under the lease, rotates the generation, makes no network call and stops; the same key again authorizes nothing', async () => {
  const s = await setup();
  const key = `keep:dashboard-create:${ID}/${s.entry.decision}`;
  const first = s.run('--apply', '--authorize', key);
  assert.strictEqual(first.status, 0, first.out);
  assert.match(first.out, new RegExp(`Recorded keep:dashboard-create:${ID}: the build now uses ${ID} as dashboard \\\\"Orders\\\\".*may still take effect.*Nothing was sent; run the build again\\.`));
  assert.deepStrictEqual(first.calls, []);
  const after = readJournalFile(s.file, environmentFingerprint(ENV), APP.toLowerCase(), 'contoso').entries.get('orders');
  assert.strictEqual(after.held.reason, 'kept');
  assert.notStrictEqual(after.decision, s.entry.decision);
  const recorded = s.bytes();
  const again = s.run('--apply', '--authorize', key);
  assert.strictEqual(again.status, 1, again.out);
  assert.match(again.out, /was not used: no record holds that id and decision .*Nothing was recorded or sent\./);
  assert.deepStrictEqual(again.calls, []);
  assert.strictEqual(s.bytes(), recorded);
});

test('a refused key — on a dry run, beside another key, or malformed — changes nothing and makes no network call', async () => {
  const s = await setup();
  const before = s.bytes();
  const key = `relinquish:dashboard-create:${ID}/${s.entry.decision}`;
  for (const [args, said] of [
    [['--authorize', key], /a dashboard key is recorded by an --apply run/],
    [['--apply', '--authorize', key, '--authorize', 'adopt:view:contoso_order:Open'], /a dashboard key must be given alone/],
    [['--apply', '--authorize', `relinquish:dashboard-create:${ID}/*`], /wildcards are not accepted|not a dashboard key/],
    [['--apply', '--authorize', `RESUME:dashboard-create:${ID}/${s.entry.decision}`], /not a dashboard key as the build prints it/],
  ]) {
    const r = s.run(...args);
    assert.strictEqual(r.status, 1, r.out);
    assert.match(r.out, said);
    assert.deepStrictEqual(r.calls, []);
    assert.strictEqual(s.bytes(), before);
  }
});

test('a decision while a build of the same app holds the workspace is refused by its lease, and the record is unchanged', async () => {
  const s = await setup();
  const before = s.bytes();
  const r = await withAppBuildLease({ workspaceDir: s.workspaceDir, appUniqueName: APP }, () => s.run('--apply', '--authorize', `relinquish:dashboard-create:${ID}/${s.entry.decision}`));
  assert.strictEqual(r.status, 1, r.out);
  assert.match(r.out, /another build may be applying/);
  assert.deepStrictEqual(r.calls, []);
  assert.strictEqual(s.bytes(), before);
});

test('a record write or decision with a capability that is let go, or that is for another workspace, is refused and writes nothing', async () => {
  const s = await setup();
  const before = s.bytes();
  const other = makeTempDir('dashboard-decision-other-');
  let released;
  await withAppBuildLease({ workspaceDir: s.workspaceDir, appUniqueName: APP }, (lease) => { released = lease; });
  const foreign = await withAppBuildLease({ workspaceDir: other, appUniqueName: APP }, (lease) => {
    for (const [lease2, root] of [[released, s.workspaceDir], [lease, s.workspaceDir]]) {
      const leaseOk = () => isBuildLeaseActive(lease2, root, APP);
      const journal = openDashboardJournal({ workspaceDir: s.workspaceDir, environment: ENV, appUniqueName: APP, solutionUniqueName: 'contoso', leaseOk });
      const known = journal.entry('Orders');
      assert.match(journal.cas('Orders', known, undefined).why, /does not hold the app's build lease/);
      const key = { token: `keep:dashboard-create:${ID}/${known.decision}`, action: 'keep', id: ID, decision: known.decision };
      assert.match(applyDashboardDecision({ workspaceDir: s.workspaceDir, environment: ENV, appUniqueName: APP, solutionUniqueName: 'contoso', leaseOk }, key).message, /does not hold the app's build lease/);
    }
    return true;
  });
  assert.strictEqual(foreign, true);
  assert.strictEqual(s.bytes(), before);
});
