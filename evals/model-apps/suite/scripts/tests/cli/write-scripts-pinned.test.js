'use strict'; // @test area=cli layer=entry kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Pins what the six write scripts whose logic moved into engine operations (apps, configuration-recovery, provision-entities,
// provision-solution, solution-settings, create-connection-reference) do for every command-line case their goldens already run
// (helpers/cli-cases-env-*.js): the exit status, stdout, stderr and files cli-characterization.js records, AND every request each
// run handed the Dataverse transport, in order, with its method, URL, headers and body (helpers/write-request-recorder-preload.js).
// The output goldens (golden/cli-<script>.json) say what a maker sees; this one also says what the environment was sent, so moving
// the logic behind an engine operation cannot change the wire while the output stays the same.
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runCases, refuseSystemEnded } = require('../helpers/cli-characterization.js');
const reads = require('../helpers/cli-cases-env-reads.js');
const writes = require('../helpers/cli-cases-env-writes.js');
const { GOLDEN_DIR, UPDATE } = require('../helpers/golden.js');
const { copy } = require('../helpers/cli-case-kit.js');

const RECORDER = path.join(SORTED_TESTS_DIR, 'helpers', 'write-request-recorder-preload.js');
const FAMILIES = [reads.apps, reads.solutionSettings, reads.createConnectionReference, writes.provisionSolution, writes.provisionEntities, writes.configurationRecovery];
const CONFIG_ORG = path.join(SORTED_TESTS_DIR, 'helpers', 'write-pin-config-org-preload.js');
const SPEC = path.resolve(PLUGIN_ROOT, 'samples', 'app-spec.support-desk.json');
const { ENV } = reads;
// The scripts whose requests are pinned where they reach the socket (WRITE_PIN_AT_SOCKET, helpers/write-request-recorder-preload.js):
// solution-settings.js's long action reads the import job back inside the ImportSolution request, and those reads are sent too.
const AT_SOCKET = new Set(['solution-settings.js']);

// The goldens' generic fake stops provision-solution and provision-entities at sign-in ("az is not on PATH"), so these cases run
// them over the strict fake configuration org too: a solution made, a named publisher, a refused write, and entities planned
// then applied. Whatever that fake does not model it answers 501, which is pinned like any other answer.
const org = (script, id, argv, scenario = {}, extra = {}) => ({ script, id, argv, preload: CONFIG_ORG, env: { WRITE_PIN_ORG: JSON.stringify(scenario) }, ...extra });
const spec = (ctx) => copy(ctx, SPEC, 'app/app-spec.json');
function extraCases() {
  const sol = [ENV, 'ContosoCore', 'Contoso Core'];
  const ent = ['--env', ENV, '--input', '@app/app-spec.json'];
  return [
    org('provision-solution.js', 'org/create', sol),
    org('provision-solution.js', 'org/create-with-flags', [...sol, '--publisher', 'contoso', '--version', '2.1.0.0', '--description', 'Caf\u00e9']),
    org('provision-solution.js', 'org/publisher-missing', [...sol, '--publisher', 'nobody']),
    org('provision-solution.js', 'org/exists', [ENV, 'ContosoSol', 'Contoso Sol']),
    // The version is not checked before it is sent (contract/bad-version stops at sign-in): what Dataverse is sent for it is pinned here.
    org('provision-solution.js', 'org/bad-version', [...sol, '--version', 'not-a-version']),
    org('provision-solution.js', 'org/create-refused-403', sol, { refuse: { method: 'POST', path: '/solutions', status: 403, message: 'Principal user is missing prvCreateSolution privilege.' } }),
    org('provision-entities.js', 'org/plan', ent, {}, { setup: spec }),
    org('provision-entities.js', 'org/apply', [...ent, '--apply'], {}, { setup: spec }),
  ];
}

/** The goldens' cases, each run under the recorder, which loads the case's own preload (if any) inside it. */
function pinnedCases(logDir) {
  return [...FAMILIES.flatMap((f) => f()), ...extraCases()].map((c, i) => {
    const log = path.join(logDir, `${i}.json`);
    const env = (ctx) => ({
      ...(typeof c.env === 'function' ? c.env(ctx) : (c.env || {})),
      ...((REACHES[c.script] || []).includes(c.id) && !c.id.startsWith('org/') ? { WRITE_PIN_AZ_TOKEN: '1' } : {}),
      ...(AT_SOCKET.has(c.script) ? { WRITE_PIN_AT_SOCKET: '1' } : {}),
      WRITE_PIN_INNER_PRELOAD: c.preload || '',
      WRITE_PIN_REQUEST_LOG: log,
    });
    return { ...c, preload: RECORDER, env, log };
  });
}

const name = (script) => `write-pins-${script.replace(/\.js$/, '')}.json`;

// apps.js create names a new app `<slug>_<8 random hex>` (crypto.randomBytes), and the name travels in URLs and bodies; the GUIDs
// are already renamed by the recorder, so only that suffix is replaced (as the output golden's NEW_APP_IDS does for stdout).
const REQUEST_NORMALIZE = { 'apps.js': [[/(account_metrics)_[0-9a-f]{8}\b/g, '$1_<suffix>']] };
const normalizeRequests = (script, requests) => (REQUEST_NORMALIZE[script] || [])
  .reduce((text, [re, to]) => text.replace(re, to), JSON.stringify(requests));

let recorded;
function all() {
  if (recorded) return recorded;
  const work = makeTempDir('write-pins-');
  const logDir = path.join(work, 'logs');
  fs.mkdirSync(logDir);
  const cases = pinnedCases(logDir);
  recorded = runCases(path.join(work, 'runs'), cases, { concurrency: 2 }).then((records) => {
    for (const c of cases) {
      records[c.script][c.id].requests = fs.existsSync(c.log) ? JSON.parse(normalizeRequests(c.script, JSON.parse(fs.readFileSync(c.log, 'utf8')))) : null;
    }
    return records;
  });
  return recorded;
}

for (const script of ['apps.js', 'configuration-recovery.js', 'create-connection-reference.js', 'provision-entities.js', 'provision-solution.js', 'solution-settings.js']) {
  test(`${script} prints, writes and sends exactly what its pin recorded`, { timeout: 30 * 60 * 1000 }, async () => {
    const records = (await all())[script];
    const file = path.join(GOLDEN_DIR, name(script));
    const text = JSON.stringify(records, null, 2) + '\n';
    if (UPDATE) {
      refuseSystemEnded(script, name(script), records);
      fs.writeFileSync(file, text);
      return;
    }
    const expected = JSON.parse(fs.readFileSync(file, 'utf8'));
    const problems = [];
    for (const id of new Set([...Object.keys(expected), ...Object.keys(records)])) {
      if (!(id in records) || !(id in expected)) { problems.push(`${id}: ${id in records ? 'new' : 'no longer run'}`); continue; }
      for (const field of ['argv', 'exit', 'stdout', 'stderr', 'files', 'requests']) {
        if (JSON.stringify(expected[id][field]) !== JSON.stringify(records[id][field])) {
          if (field === 'requests' && Array.isArray(expected[id].requests) && Array.isArray(records[id].requests)) {
            const e = expected[id].requests;
            const a = records[id].requests;
            const at = e.findIndex((r, i) => JSON.stringify(r) !== JSON.stringify(a[i]));
            const i = at < 0 ? e.length : at;
            problems.push(`${id}: request ${i} of ${e.length} (now ${a.length}) differs\n    expected ${JSON.stringify(e[i])}\n    actual   ${JSON.stringify(a[i])}`);
            continue;
          }
          problems.push(`${id}: ${field} differs\n    expected ${JSON.stringify(expected[id][field]).slice(0, 800)}\n    actual   ${JSON.stringify(records[id][field]).slice(0, 800)}`);
        }
      }
    }
    assert.deepEqual(problems, [], `${script} no longer does what golden/${name(script)} pinned`);
  });
}

// A pin is only worth what it reaches: each of these names a refusal or a check that happens AFTER sign-in, so its case must get
// past sign-in and record the request it names. Read from the goldens, so a regenerated golden that falls back to the "no Azure CLI"
// stop fails here rather than pinning nothing.
const REACHES = {
  'provision-solution.js': ['fake/401', 'fake/404', 'org/bad-version', 'org/exists'],
  'provision-entities.js': ['fake/401', 'fake/404'],
};
test('the pins that name a refused or checked request reach it and record it', () => {
  const problems = [];
  for (const [script, ids] of Object.entries(REACHES)) {
    const golden = JSON.parse(fs.readFileSync(path.join(GOLDEN_DIR, name(script)), 'utf8'));
    for (const id of ids) {
      const c = golden[id];
      if (!c) { problems.push(`${script} ${id}: not pinned`); continue; }
      if (/not on PATH/.test(c.stderr)) problems.push(`${script} ${id}: stops at sign-in`);
      if (!Array.isArray(c.requests) || c.requests.length === 0) problems.push(`${script} ${id}: records no request`);
    }
  }
  // A solution whose unique name is taken is refused by Dataverse, so the case that names it must fail, not report a create.
  if (JSON.parse(fs.readFileSync(path.join(GOLDEN_DIR, name('provision-solution.js')), 'utf8'))['org/exists'].exit === 0) problems.push('provision-solution.js org/exists: exits 0');
  assert.deepEqual(problems, []);
});

// The recorder must record a request once however late the transport calls down to `auth.makeRequest`: a transport that awaits
// before it does (a token read, a retry's sleep) is still inside the recorded client request, and so is a `dataverseRequest`
// that delegates to makeRequest.
test('the request recorder records a request once when the transport reaches makeRequest after an await', () => {
  const { spawnSync } = require('node:child_process');
  const work = makeTempDir('write-pins-recorder-');
  const log = path.join(work, 'log.json');
  const script = [
    "const path = require('node:path');",
    `const HOST = ${JSON.stringify(path.resolve(PLUGIN_ROOT, 'scripts', 'host'))};`,
    "const auth = require(path.join(HOST, 'dataverse-auth.js'));",
    "const client = require(path.join(HOST, 'sdk-http-client.js'));",
    "const viaAuth = async (req) => { await new Promise((r) => setTimeout(r, 5)); await auth.makeRequest(req); return { statusCode: 200, headers: {}, body: '{}' }; };",
    "const http = client.createAzHttpClient('https://contoso.crm.dynamics.com', { request: viaAuth, getToken: () => 't' });",
    "(async () => { await http.get('https://contoso.crm.dynamics.com/api/data/v9.2/accounts'); await auth.dataverseRequest('https://contoso.crm.dynamics.com', 'GET', 'contacts'); })();",
  ].join('\n');
  const env = { ...process.env, WRITE_PIN_REQUEST_LOG: log, WRITE_PIN_INNER_PRELOAD: path.join(SORTED_TESTS_DIR, 'helpers', 'write-pin-recorder-probe-preload.js') };
  const run = spawnSync(process.execPath, ['--require', RECORDER, '-e', script], { env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const vias = JSON.parse(fs.readFileSync(log, 'utf8')).map((r) => `${r.via} ${r.method}`);
  assert.deepEqual(vias, ['client GET', 'dataverseRequest GET']);
});

// At the socket (WRITE_PIN_AT_SOCKET=1) every request that reaches makeRequest is recorded, a request sent from inside another one
// (a long action's read of its job) included, and the two upper layers record nothing of their own.
test('the request recorder at the socket records a request sent from inside another one', () => {
  const { spawnSync } = require('node:child_process');
  const work = makeTempDir('write-pins-recorder-socket-');
  const log = path.join(work, 'log.json');
  const script = [
    "const path = require('node:path');",
    `const HOST = ${JSON.stringify(path.resolve(PLUGIN_ROOT, 'scripts', 'host'))};`,
    "const auth = require(path.join(HOST, 'dataverse-auth.js'));",
    "const client = require(path.join(HOST, 'sdk-http-client.js'));",
    "const job = { method: 'GET', url: 'https://contoso.crm.dynamics.com/api/data/v9.2/asyncoperations(1)', headers: {} };",
    "const withRead = async (req) => { await auth.makeRequest(req); await auth.makeRequest(job); return { statusCode: 200, headers: {}, body: '{}' }; };",
    "const http = client.createAzHttpClient('https://contoso.crm.dynamics.com', { request: withRead, getToken: () => 't' });",
    "(async () => { await http.post('https://contoso.crm.dynamics.com/api/data/v9.2/ImportSolution', {}); await auth.dataverseRequest('https://contoso.crm.dynamics.com', 'GET', 'contacts'); })();",
  ].join('\n');
  const env = { ...process.env, WRITE_PIN_AT_SOCKET: '1', WRITE_PIN_REQUEST_LOG: log, WRITE_PIN_INNER_PRELOAD: path.join(SORTED_TESTS_DIR, 'helpers', 'write-pin-recorder-probe-preload.js') };
  const run = spawnSync(process.execPath, ['--require', RECORDER, '-e', script], { env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const seen = JSON.parse(fs.readFileSync(log, 'utf8')).map((r) => `${r.via} ${r.method} ${r.url.replace(/^.*\/v9\.2\//, '')}`);
  assert.deepEqual(seen, ['socket POST ImportSolution', 'socket GET asyncoperations(1)', 'socket GET contacts']);
});
