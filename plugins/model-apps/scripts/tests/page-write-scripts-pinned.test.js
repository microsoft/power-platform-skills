'use strict'; // @test area=cli layer=entry kind=golden
// Pins what the five write scripts whose logic runs as engine operations (genpage, genpage-upload, add-page-to-solution, data-fix,
// dataverse-request) do for every command-line case their output goldens already run (helpers/cli-cases-env-*.js), plus the cases
// those goldens never reach (a packaging run that adds, a refused or unanswered write, a plan applied, resumed and reverted): the
// exit status, stdout, stderr and files cli-characterization.js records, AND every request each run handed its Dataverse layer, in
// order, with its method, URL, headers and body (helpers/page-write-pin-preload.js). The output goldens say what a maker sees; this
// one also says what the environment was sent, so moving the logic behind an operation cannot change the wire while the output
// stays the same. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const { makeTempDir } = require('./helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runCases } = require('./helpers/cli-characterization.js');
const reads = require('./helpers/cli-cases-env-reads.js');
const writes = require('./helpers/cli-cases-env-writes.js');
const { GOLDEN_DIR, UPDATE } = require('./helpers/golden.js');

const HELPERS = path.join(__dirname, 'helpers');
const RECORDER = path.join(HELPERS, 'page-write-pin-preload.js');
const PIN_ORG = path.join(HELPERS, 'page-pin-org-preload.js');
const ARGV_IDS = path.join(HELPERS, 'page-pin-argv-preload.js');
const DATA_FIX_ORG = path.join(HELPERS, 'data-fix-org-preload.js');
const DATA_FIX = path.resolve(__dirname, '..', 'data-fix.js');
const { ENV } = reads;
const APP = '11111111-1111-4111-8111-111111111111';
const PAGE = '22222222-2222-4222-8222-222222222222';
const PAGE2 = '33333333-3333-4333-8333-333333333333';
const REF = '44444444-4444-4444-8444-444444444444';

// --- add-page-to-solution.js and dataverse-request.js over the scripted org --------------------------------------------------
const scripted = (script, id, argv, answers, extra = {}) => ({ script, id, argv, preloads: [PIN_ORG], env: { PAGE_PIN_ORG: JSON.stringify({ answers }) }, ...extra });
const typeOf = (logicalName, code) => ({ method: 'GET', pathIncludes: `EntityDefinitions(LogicalName='${logicalName}')`, status: 200, body: { ObjectTypeCode: code } });
const refRow = { method: 'GET', pathIncludes: "connectionreferencelogicalname eq 'contoso_ref'", status: 200, body: { value: [{ connectionreferenceid: REF }] } };
const added = { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 200, body: { id: '55555555-5555-4555-8555-555555555555' } };
const PACKAGED = [typeOf('uxagentproject', 10200), typeOf('connectionreference', 10300), refRow, added];
function addPageCases() {
  const s = 'add-page-to-solution.js';
  return [
    scripted(s, 'pin/app-pages-refs', [ENV, 'ContosoCore', APP, '--page-ids', `${PAGE},${PAGE2.toUpperCase()},${PAGE}`, '--connection-refs', 'contoso_ref'], PACKAGED),
    scripted(s, 'pin/pages-only', [ENV, 'ContosoCore', '--page-ids', PAGE], PACKAGED),
    scripted(s, 'pin/app-only', [ENV, 'ContosoCore', APP], PACKAGED),
    scripted(s, 'pin/refs-only-not-found', [ENV, 'ContosoCore', '--connection-refs', 'contoso_missing'], PACKAGED),
    scripted(s, 'pin/ref-id-not-guid', [ENV, 'ContosoCore', '--connection-refs', 'contoso_ref'], [typeOf('connectionreference', 10300), { ...refRow, body: { value: [{ connectionreferenceid: 42 }] } }]),
    scripted(s, 'pin/type-unresolved', [ENV, 'ContosoCore', '--page-ids', PAGE], [{ ...typeOf('uxagentproject', 0), body: { ObjectTypeCode: 'x' } }]),
    scripted(s, 'pin/add-refused-403', [ENV, 'ContosoCore', APP, '--page-ids', PAGE], [typeOf('uxagentproject', 10200), { ...added, status: 403, body: { error: { code: '0x80040220', message: 'Principal user is missing prvWriteSolution privilege.' } } }]),
    scripted(s, 'pin/add-no-answer', [ENV, 'ContosoCore', APP], [{ method: 'POST', pathIncludes: 'AddSolutionComponent', error: 'socket hang up' }]),
    // `contract/nothing-to-add` (no app, no flag) gets the usage text; an empty id list is what reaches "Nothing to add".
    scripted(s, 'pin/nothing-to-add', [ENV, 'ContosoCore', '--page-ids', ','], PACKAGED),
    scripted(s, 'pin/no-token', [ENV, 'ContosoCore', APP], PACKAGED, { env: { PAGE_PIN_ORG: JSON.stringify({ answers: PACKAGED, noToken: true }) } }),
  ];
}
function requestCases() {
  const s = 'dataverse-request.js';
  const created = { method: 'POST', pathIncludes: 'accounts', status: 204, body: null, headers: { 'odata-entityid': `${ENV}/api/data/v9.2/accounts(${PAGE})` } };
  return [
    scripted(s, 'pin/post-inline-headers', [ENV, 'post', 'accounts', '--body', '{"name":"A"}', '--include-headers', '--timeout', '5000'], [created]),
    scripted(s, 'pin/patch-refused-412', [ENV, 'PATCH', `accounts(${PAGE})`, '--body', '{"name":"B"}'], [{ method: 'PATCH', status: 412, body: { error: { code: '0x80060882', message: 'The version of the existing record does not match the RowVersion property provided.' } } }]),
    scripted(s, 'pin/delete', [ENV, 'DELETE', `accounts(${PAGE})`], [{ method: 'DELETE', status: 204, body: null }]),
    scripted(s, 'pin/path-escapes-root', [ENV, 'GET', '..%2Fv9.0%2FWhoAmI'], []),
    scripted(s, 'pin/path-escapes-plain', [ENV, 'GET', '../../XRMServices/2011/Organization.svc'], []),
    scripted(s, 'pin/post-no-answer', [ENV, 'POST', 'accounts', '--body', '{"name":"A"}'], [{ method: 'POST', error: 'socket hang up' }]),
    scripted(s, 'pin/get-no-answer', [ENV, 'GET', 'WhoAmI'], [{ method: 'GET', error: 'socket hang up' }]),
    scripted(s, 'pin/no-token', [ENV, 'GET', 'WhoAmI'], [], { env: { PAGE_PIN_ORG: JSON.stringify({ answers: [], noToken: true }) } }),
    // The contract case with a bad method runs with no token and stops there; with one it reaches what the method does.
    scripted(s, 'pin/bad-method', [ENV, 'FETCH', 'WhoAmI'], [{ status: 200, body: { UserId: PAGE } }]),
    scripted(s, 'pin/bad-env-with-path', ['https://contoso.crm.dynamics.com/api', 'GET', 'WhoAmI'], []),
  ];
}

// --- genpage-upload.js past the checks its contract cases stop before ---------------------------------------------------------
// The shared contract cases run with no token, so `bad-page-id` stops at the app-name read and the missing prompt / agent-message
// cases at the data-source read; `fake/refused-403` refuses every request, so it stops at the first read. These run the same
// command lines over the fake page tables, so each reaches the check or the write it is named for.
function uploadCases() {
  const base = writes.genpageUpload().find((c) => c.id === 'fake/create');
  const argv = base.argv;
  const world = (w) => ({ FAKE_GENPAGE: JSON.stringify(w) });
  const at = (id, a, w) => ({ ...base, id, argv: a, env: { ...base.env, ...world(w) } });
  const without = (flag) => argv.filter((x, i) => x !== flag && argv[i - 1] !== flag);
  return [
    // The app the fake page tables serve (helpers/fake-genpage-server.js, APP_ID), as `contract/bad-page-id` names it.
    at('pin/bad-page-id', [...argv, '--app-id', '22222222-2222-4222-8222-222222222222', '--page-id', 'not-a-guid'], { pages: [], app: true }),
    at('pin/without-prompt-file', without('--prompt-file'), { pages: [] }),
    at('pin/without-agent-message-file', without('--agent-message-file'), { pages: [] }),
    at('pin/create-refused-403', argv, { pages: [], refuse: { status: 403, writes: true } }),
  ];
}

// --- data-fix.js: a plan applied, resumed and reverted ------------------------------------------------------------------------
// A plan's id and digest are minted at random, so the steps before the one pinned run in the case's setup (with the same fake
// org, whose rows each step writes back to its state file), and the ids reach the pinned command line through page-pin-argv-preload.
function dataFixCases() {
  const base = writes.dataFix().find((c) => c.id === 'fake/plan');
  const planArgv = base.argv;
  const head = (verb) => [verb, '--env', ENV, '--app-dir', 'app', '--plan-id', '<plan-id>'];
  const step = (ctx, argv) => {
    const tmp = `${ctx.run}.setup-tmp`;
    fs.mkdirSync(tmp, { recursive: true });
    const env = { ...process.env, FAKE_DATA_FIX_ORG: `${ctx.run}.fake-org.json`, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: `${ctx.run}.setup-config`, TMP: tmp, TEMP: tmp, TMPDIR: tmp };
    const run = spawnSync(process.execPath, ['--require', DATA_FIX_ORG, DATA_FIX, ...argv], { cwd: ctx.run, env, encoding: 'utf8' });
    return JSON.parse(run.stdout);
  };
  const ids = (ctx) => `${ctx.run}.ids.json`;
  const steps = (upTo) => (ctx) => {
    const plan = step(ctx, planArgv);
    const found = { planId: plan.planId, planDigest: plan.planDigest };
    const sub = (argv) => argv.map((a) => (a === '<plan-id>' ? found.planId : a === '<plan-digest>' ? found.planDigest : a));
    if (upTo === 'applied' || upTo === 'review') step(ctx, sub([...head('apply'), '--approve', '<plan-digest>']));
    if (upTo === 'review') found.revertDigest = step(ctx, sub(head('revert'))).revertDigest;
    fs.writeFileSync(ids(ctx), JSON.stringify(found));
  };
  const pinned = (id, argv, upTo, state) => {
    const c = { ...base, id, argv, preloads: [DATA_FIX_ORG, ARGV_IDS], normalize: [...base.normalize, [/\b[0-9a-f]{64}\b/g, '<digest>'], [/revert-review-[0-9a-f]{12}/g, 'revert-review-<id>']], volatileFiles: true };
    const env = (ctx) => ({ ...base.env(ctx), PAGE_PIN_ARGV_IDS: ids(ctx) });
    const setup = (ctx) => {
      base.setup(ctx);
      steps(upTo)(ctx);
      if (state) {
        const file = `${ctx.run}.fake-org.json`;
        fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...state }));
      }
    };
    return { ...c, env, setup };
  };
  return [
    pinned('pin/apply', [...head('apply'), '--approve', '<plan-digest>'], 'planned'),
    pinned('pin/apply-batch-size', [...head('apply'), '--approve', '<plan-digest>', '--batch-size', '1'], 'planned'),
    // The contract case with this flag has no plan on disk, so it stops before the flag is read; this one has a real plan.
    pinned('pin/apply-batch-size-not-a-number', [...head('apply'), '--approve', '<plan-digest>', '--batch-size', 'many'], 'planned'),
    pinned('pin/apply-wrong-digest', [...head('apply'), '--approve', 'nope'], 'planned'),
    pinned('pin/apply-refused-403', [...head('apply'), '--approve', '<plan-digest>'], 'planned', { batchAnswer: { statusCode: 403, body: JSON.stringify({ error: { code: '0x80040220', message: 'Principal user is missing prvWrite privilege.' } }) } }),
    pinned('pin/resume-after-apply', [...head('resume'), '--approve', '<plan-digest>'], 'applied'),
    pinned('pin/revert-review', head('revert'), 'applied'),
    pinned('pin/revert', [...head('revert'), '--approve', '<revert-digest>'], 'review'),
  ];
}

const FAMILIES = [writes.genpage, writes.genpageUpload, writes.addPageToSolution, writes.dataFix, reads.dataverseRequest, addPageCases, requestCases, uploadCases, dataFixCases];

/** Every case, each run under the recorder, which loads the case's own preloads (if any) inside it. */
function pinnedCases(logDir) {
  return FAMILIES.flatMap((f) => f()).map((c, i) => {
    const log = path.join(logDir, `${i}.json`);
    const inner = c.preloads || (c.preload ? [c.preload] : []);
    const env = (ctx) => ({
      ...(typeof c.env === 'function' ? c.env(ctx) : (c.env || {})),
      PAGE_PIN_INNER_PRELOADS: inner.join(path.delimiter),
      PAGE_PIN_REQUEST_LOG: log,
    });
    const { preloads, ...rest } = c;
    return { ...rest, preload: RECORDER, env, log };
  });
}

const name = (script) => `page-write-pins-${script.replace(/\.js$/, '')}.json`;
// The data-fix runs' ids and digests travel in URLs and bodies too; the recorder renames GUIDs, so only a digest is left to replace.
const normalizeRequests = (requests) => JSON.parse(JSON.stringify(requests).replace(/\b[0-9a-f]{64}\b/g, '<digest>'));

// The one intended difference from the pins, which keep what the scripts did before they became engine operations. dataverse-request's
// guards (a Dataverse origin, a path under the Web API root) are now the dataverse.request operation's, checked before its port is
// called; before, they were checked inside lib/dataverse-auth.js dataverseRequest, so the recorder saw that function entered. Nothing
// reached the wire or the Azure CLI in either version — the pinned entry is the in-process function call, never an http, client or az
// one — and what is printed, the exit code and the files are still compared whole. Only for these runs is that one function-call
// entry left out of what is expected, and the run must then record no request of any kind.
const GUARD_IN_OPERATION = { 'dataverse-request.js': new Set(['contract/bad-env', 'pin/bad-env-with-path', 'pin/path-escapes-plain', 'pin/path-escapes-root']) };
function expectedOf(script, id, pinned) {
  if (!(GUARD_IN_OPERATION[script] || new Set()).has(id)) return pinned;
  // A pin recorded again after the change already holds no request for these runs; one recorded before holds just the function call.
  const before = pinned.requests.length === 1 && pinned.requests[0].via === 'dataverseRequest';
  assert.ok(before || pinned.requests.length === 0, `${id}: a refused request pinned more than the one function call`);
  return { ...pinned, requests: [] };
}

let recorded;
function all() {
  if (recorded) return recorded;
  const work = makeTempDir('page-write-pins-');
  const logDir = path.join(work, 'logs');
  fs.mkdirSync(logDir);
  const cases = pinnedCases(logDir);
  recorded = runCases(path.join(work, 'runs'), cases, { concurrency: 2 }).then((records) => {
    for (const c of cases) {
      const record = records[c.script][c.id];
      record.requests = fs.existsSync(c.log) ? normalizeRequests(JSON.parse(fs.readFileSync(c.log, 'utf8'))) : null;
      // An applied or reverted plan's journal, approval and review files stamp the clock and the random plan id into their
      // content (and the review's name carries a digest prefix), so for those runs only the set of files written is pinned.
      if (c.volatileFiles && record.files) {
        record.files = Object.fromEntries(Object.keys(record.files).map((k) => [k.replace(/revert-review-[0-9a-f]{12}/, 'revert-review-<id>'), '<content varies>']).sort());
      }
    }
    return records;
  });
  return recorded;
}

for (const script of ['genpage.js', 'genpage-upload.js', 'add-page-to-solution.js', 'data-fix.js', 'dataverse-request.js']) {
  test(`${script} prints, writes and sends exactly what its pin recorded`, { timeout: 30 * 60 * 1000 }, async () => {
    const records = (await all())[script];
    const file = path.join(GOLDEN_DIR, name(script));
    const text = JSON.stringify(records, null, 2) + '\n';
    if (UPDATE) {
      fs.writeFileSync(file, text);
      return;
    }
    const expected = JSON.parse(fs.readFileSync(file, 'utf8'));
    const problems = [];
    for (const id of new Set([...Object.keys(expected), ...Object.keys(records)])) {
      if (!(id in records) || !(id in expected)) { problems.push(`${id}: ${id in records ? 'new' : 'no longer run'}`); continue; }
      expected[id] = expectedOf(script, id, expected[id]);
      for (const field of ['argv', 'exit', 'stdout', 'stderr', 'files', 'requests']) {
        if (JSON.stringify(expected[id][field]) === JSON.stringify(records[id][field])) continue;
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
    assert.deepEqual(problems, [], `${script} no longer does what golden/${name(script)} pinned`);
  });
}
