'use strict'; // @test area=engine-core layer=unit kind=golden
// The data fix decides which rows are rewritten and keeps what it needs to undo them: a private folder per plan
// (`<appDir>/.data-fix/<planId>/`: plan.json, review.txt, approval.json, the journal and the results), a lease on the
// environment and table, and an app's build lease. Pinned here as a golden of plain data, captured from the module before it
// took its folder, leases and clock as ports, so a change that alters one decision, request, word, code or persisted file fails:
// a clean run end to end (apply, again, resume, revert review, a wrong digest, revert, again); its records corrupt, missing or cut
// short by a crash between a send and its result; an answer lost mid-run; a lease held by a live writer or caught mid-write, a
// build of the app holding its lease, a later write under another lease scope; rows changed or deleted since the plan; a plan with
// nothing to write; an approval from another user. Temp folders, the plan's own ids and digests, and times are replaced by stable
// names (and a lease's age), so the golden reads the same on every machine; the comparison ignores how git checked it out (LF or CRLF).
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const assert = require('node:assert/strict');
const { assertGolden, GOLDEN_DIR } = require('../helpers/golden.js');
const { readGoldenText } = require('../helpers/golden-text.js');
const { sdkErrorName } = require('../helpers/sdk-error-name.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const runner = require('../../../../../../plugins/model-apps/scripts/host/data-fix-runner.js');
const { withAppBuildLease, applyWorkspaceOf } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
const { ORIGIN, SENTINEL, USER, ORG, createDataFixOrg } = require('../helpers/data-fix-org.js');

const NAME = 'data-fix-runner-vectors.json';
const TOKEN = 'x'.repeat(48);
const APP = 'contoso_Tickets';
const TICKETS = [0, 1, 2, 3].map((i) => `0a5e1c2d-0000-4000-8000-00000000000${i}`);
const BU = '0a5e1c2d-0000-4000-8000-000000000099';
const FIXED = new Set([...TICKETS, USER, ORG, BU].map((g) => g.toLowerCase()));
const filterFix = { table: 'contoso_ticket', filter: "contoso_status eq 'open'", set: { contoso_note: 'fixed' }, maxRows: 10 };

// The fake environment with fixed row ids, so the plan's row order (and every id after it) is the same on every run.
function seededOrg() {
  return createDataFixOrg({
    seed: {
      tickets: TICKETS.map((id, i) => [id, { contoso_ticketid: id, contoso_name: `Ticket ${i}`, contoso_note: `${SENTINEL}-${i}`, contoso_status: 'open', etag: `W/"${101 + i}"` }]),
      version: 104,
      identity: { UserId: USER, OrganizationId: ORG, BusinessUnitId: BU },
    },
  });
}

function setup() {
  const org = seededOrg();
  const appDir = makeTempDir('data-fix-golden-app-');
  const sdkDir = makeTempDir('data-fix-golden-sdk-');
  const httpClient = createAzHttpClient(ORIGIN, { getToken: () => TOKEN, request: org.request, sleep: async () => {} });
  const makeSdk = (client) => createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(sdkDir), instanceUrl: ORIGIN, httpClient: client });
  return { org, appDir, sdkDir, base: { origin: ORIGIN, httpClient, makeSdk, appDir } };
}

// One step: what the runner returned, or what it threw — its own error's code, words and details, or another's name and words
// (an SDK error by its export's name — helpers/sdk-error-name.js — as the bundle's minified class names move with every SDK bump).
async function step(log, name, fn) {
  try {
    log.push({ step: name, ok: await fn() });
  } catch (err) {
    log.push({ step: name, error: { name: err && (sdkErrorName(err) || err.name), code: err && err.code, message: err && (err.publicMessage || err.message), ...(err && err.details !== undefined ? { details: err.details } : {}) } });
  }
}

// Every file under the app's .data-fix folder, by its path there: JSON as read, text as it is.
function tree(appDir) {
  const root = path.join(appDir, runner.OPERATIONS_DIR);
  const out = {};
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const rel = path.relative(root, file).split(path.sep).join('/');
      if (fs.statSync(file).isDirectory()) { walk(file); continue; }
      const text = fs.readFileSync(file, 'utf8');
      try { out[rel] = name.endsWith('.json') ? JSON.parse(text) : text; } catch { out[rel] = { unparsed: text }; }
    }
  };
  walk(root);
  return out;
}

// What was sent that is not a read, in order.
const writes = (org) => org.requests.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`);

// Stable names for what differs between runs and machines: the temp folders (compared without regard to case, as the lease scope
// folds the workspace's case on Windows), a path's separators, the plan's own ids (in order of first appearance; the seeded row,
// user and organization ids stay), digests, the review file a digest names, times, and this process's id.
function normalize(value, dirs) {
  let text = JSON.stringify(value);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const [dir, label] of dirs) text = text.replace(new RegExp(esc(JSON.stringify(dir).slice(1, -1)), 'gi'), label);
  text = text.replace(/\\\\/g, '/');
  const guids = new Map();
  text = text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (g) => {
    const key = g.toLowerCase();
    if (FIXED.has(key)) return g;
    if (!guids.has(key)) guids.set(key, `<id-${guids.size + 1}>`);
    return guids.get(key);
  });
  const digests = new Map();
  text = text.replace(/\b[0-9a-f]{64}\b/g, (d) => {
    if (!digests.has(d)) digests.set(d, `<digest-${digests.size + 1}>`);
    return digests.get(d);
  });
  text = text.replace(/revert-review-([0-9a-f]{12})\.txt/g, (m, prefix) => {
    const full = [...digests.keys()].find((d) => d.startsWith(prefix));
    return `revert-review-${full ? digests.get(full) : '<unknown>'}.txt`;
  });
  text = text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<at>');
  text = text.replace(new RegExp(`\\bpid ${process.pid}\\b`, 'g'), 'pid <pid>');
  // A lease's age as the lease store prints it: a whole number for a token's age (`now() - at`), a fraction for an empty lock's
  // (Date.now() less the file's mtimeMs) — and below zero when that time is ahead of Date.now(), e.g. "-595.29931640625".
  text = text.replace(/\(age -?\d+(?:\.\d+)?ms\)/g, '(age <ms>)');
  return JSON.parse(text);
}

async function scenario(name, body) {
  const s = setup();
  const log = [];
  await body(s, (label, fn) => step(log, label, fn));
  return normalize({ scenario: name, steps: log, writes: writes(s.org), files: tree(s.appDir) }, [[s.appDir, '<app>'], [s.sdkDir, '<sdk>']]);
}

const plan = (s) => runner.planDataFix({ ...s.base, request: filterFix });
const lockFile = (appDir) => path.join(appDir, runner.OPERATIONS_DIR, `data-fix.${sha256(`${ORIGIN}|contoso_ticket`).slice(0, 16)}.lock`);

const LEASE_SCENARIO = 'leases held, and later writes under another lease scope';

// `lockAheadMs` moves the empty lock's file time that far past Date.now(), as a file system clock ahead of this one, or a wall clock
// stepped back between the write and the look, does: the lease then reports a negative, fractional age.
function leaseScenario(lockAheadMs = 0) {
  return scenario(LEASE_SCENARIO, async (s, at) => {
    const planned = await plan(s);
    const id = planned.planId;
    const lock = lockFile(s.appDir);
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }));
    await at('apply while a live writer holds the lease', () => runner.applyApprovedPlan({ ...s.base, planId: id, approve: planned.planDigest }));
    fs.writeFileSync(lock, '');
    if (lockAheadMs) { const t = (Date.now() + lockAheadMs) / 1000; fs.utimesSync(lock, t, t); }
    await at('apply while a writer is caught mid-write (an empty lock)', () => runner.applyApprovedPlan({ ...s.base, planId: id, approve: planned.planDigest }));
    fs.rmSync(lock);
    await withAppBuildLease({ workspaceDir: applyWorkspaceOf({ appDir: s.appDir }), appUniqueName: APP }, () => at('apply while a build of the app holds its lease', () => runner.applyApprovedPlan({ ...s.base, appUniqueName: APP, planId: id, approve: planned.planDigest })));
    await at('apply bound to the app', () => runner.applyApprovedPlan({ ...s.base, appUniqueName: APP, planId: id, approve: planned.planDigest }));
    await at('resume without the app', () => runner.resumeRemaining({ ...s.base, planId: id, approve: planned.planDigest }));
    await at('resume in another workspace', () => runner.resumeRemaining({ ...s.base, appUniqueName: APP, workspaceDir: path.join(s.appDir, 'elsewhere'), planId: id, approve: planned.planDigest }));
    await at('revert review without the app', () => runner.revertApplied({ ...s.base, planId: id }));
    await at('resume bound to the app, its name in another case', () => runner.resumeRemaining({ ...s.base, appUniqueName: APP.toUpperCase(), planId: id, approve: planned.planDigest }));
    await at('revert bound to the app, with a wrong digest', () => runner.revertApplied({ ...s.base, appUniqueName: APP, planId: id, approve: 'e'.repeat(64) }));
  });
}

async function dataFixVectors() {
  const out = [];
  out.push(await scenario('a clean run end to end', async (s, at) => {
    const planned = await plan(s);
    const id = planned.planId;
    await at('apply', () => runner.applyApprovedPlan({ ...s.base, planId: id, approve: planned.planDigest }));
    await at('apply again', () => runner.applyApprovedPlan({ ...s.base, planId: id, approve: planned.planDigest }));
    await at('resume with nothing left', () => runner.resumeRemaining({ ...s.base, planId: id, approve: planned.planDigest }));
    let review = null;
    await at('revert review', async () => { review = await runner.revertApplied({ ...s.base, planId: id }); return review; });
    await at('revert review again', () => runner.revertApplied({ ...s.base, planId: id }));
    await at('revert with a wrong digest', () => runner.revertApplied({ ...s.base, planId: id, approve: 'e'.repeat(64) }));
    await at('revert', () => runner.revertApplied({ ...s.base, planId: id, approve: review.revertDigest }));
    await at('revert again', () => runner.revertApplied({ ...s.base, planId: id, approve: review.revertDigest }));
    await at('resume after the revert', () => runner.resumeRemaining({ ...s.base, planId: id, approve: planned.planDigest }));
    await at('a plan id that is not a GUID', () => runner.resumeRemaining({ ...s.base, planId: 'not-a-plan', approve: planned.planDigest }));
  }));
  out.push(await scenario('records corrupt, missing, or cut short by a crash', async (s, at) => {
    const planned = await plan(s);
    const id = planned.planId;
    const dir = planned.folder;
    const keep = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
    const put = (name, text) => fs.writeFileSync(path.join(dir, name), text);
    const planText = keep('plan.json');
    put('approval.json', '{ not json');
    await at('apply with a corrupt approval', () => runner.applyApprovedPlan({ ...s.base, planId: id, approve: planned.planDigest }));
    fs.rmSync(path.join(dir, 'approval.json'));
    put('plan.json', '{ not json');
    await at('apply with a corrupt plan', () => runner.applyApprovedPlan({ ...s.base, planId: id, approve: planned.planDigest }));
    fs.rmSync(path.join(dir, 'plan.json'));
    await at('apply with no plan', () => runner.applyApprovedPlan({ ...s.base, planId: id, approve: planned.planDigest }));
    await at('revert with no plan', () => runner.revertApplied({ ...s.base, planId: id }));
    put('plan.json', planText);
    await at('apply', () => runner.applyApprovedPlan({ ...s.base, planId: id, approve: planned.planDigest }));
    const result = fs.readdirSync(dir).find((n) => /^result-/.test(n));
    const resultText = keep(result);
    put(result, '{ not json');
    await at('resume with a corrupt result', () => runner.resumeRemaining({ ...s.base, planId: id, approve: planned.planDigest }));
    await at('revert with a corrupt result', () => runner.revertApplied({ ...s.base, planId: id }));
    put(result, resultText);
    const entry = 'journal-002-apply-result.json';
    const entryText = keep(entry);
    fs.rmSync(path.join(dir, entry));
    await at('resume after a crash between a send and its result', () => runner.resumeRemaining({ ...s.base, planId: id, approve: planned.planDigest }));
    await at('revert after a crash between a send and its result', () => runner.revertApplied({ ...s.base, planId: id }));
    put(entry, entryText);
    const sendText = keep('journal-001-apply-send.json');
    put('journal-001-apply-send.json', '{ not json');
    await at('resume with a corrupt send entry', () => runner.resumeRemaining({ ...s.base, planId: id, approve: planned.planDigest }));
    put('journal-001-apply-send.json', sendText);
    put('approval.json', '{ not json');
    await at('apply again with a corrupt approval', () => runner.applyApprovedPlan({ ...s.base, planId: id, approve: planned.planDigest }));
    put('approval.json', JSON.stringify({ planDigest: 'f'.repeat(64) }));
    await at('apply again under another plan\'s approval', () => runner.applyApprovedPlan({ ...s.base, planId: id, approve: planned.planDigest }));
  }));
  out.push(await scenario('an answer lost mid-run, then resumed', async (s, at) => {
    const planned = await plan(s);
    let batches = 0;
    s.org.onBatch = async () => {
      batches += 1;
      if (batches === 1) return { statusCode: 502, headers: { 'content-type': 'text/html' }, body: '<html>bad gateway</html>' };
      return null;
    };
    await at('apply', () => runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest, options: { batchSize: 1 } }));
    await at('resume', () => runner.resumeRemaining({ ...s.base, planId: planned.planId, approve: planned.planDigest }));
    await at('resume again', () => runner.resumeRemaining({ ...s.base, planId: planned.planId, approve: planned.planDigest }));
    await at('revert review', () => runner.revertApplied({ ...s.base, planId: planned.planId }));
  }));
  out.push(await leaseScenario());
  out.push(await scenario('rows changed or deleted since the plan', async (s, at) => {
    const planned = await plan(s);
    s.org.touch(TICKETS[1], 'another maker');
    s.org.tickets.delete(TICKETS[2]);
    await at('apply', () => runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest }));
    s.org.touch(TICKETS[0], 'changed after our write');
    let review = null;
    await at('revert review', async () => { review = await runner.revertApplied({ ...s.base, planId: planned.planId }); return review; });
    await at('revert', () => runner.revertApplied({ ...s.base, planId: planned.planId, approve: review.revertDigest }));
  }));
  out.push(await scenario('a plan with nothing to write', async (s, at) => {
    let planned = null;
    await at('plan', async () => { planned = await runner.planDataFix({ ...s.base, request: { ...filterFix, filter: "contoso_status eq 'closed'" } }); return planned; });
    await at('apply', () => runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest }));
    await at('resume', () => runner.resumeRemaining({ ...s.base, planId: planned.planId, approve: planned.planDigest }));
    await at('revert', () => runner.revertApplied({ ...s.base, planId: planned.planId }));
  }));
  out.push(await scenario('an approval from another user or environment', async (s, at) => {
    const planned = await plan(s);
    s.org.identity = { ...s.org.identity, UserId: '33333333-3333-4333-8333-333333333333' };
    await at('apply as another user', () => runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest }));
    await at('revert as another user', () => runner.revertApplied({ ...s.base, planId: planned.planId }));
    s.org.identity = { ...s.org.identity, UserId: USER, OrganizationId: '44444444-4444-4444-8444-444444444444' };
    await at('apply in another environment', () => runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest }));
  }));
  out.push(await scenario('options the SDK refuses before writing, then the apply again', async (s, at) => {
    const planned = await plan(s);
    await at('apply with a batch size the SDK refuses', () => runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest, options: { batchSize: -1 } }));
    await at('apply again', () => runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest }));
    await at('resume', () => runner.resumeRemaining({ ...s.base, planId: planned.planId, approve: planned.planDigest }));
  }));
  out.push(await scenario('a recorded plan or remaining rows changed on disk', async (s, at) => {
    const planned = await plan(s);
    const dir = planned.folder;
    const planFile = path.join(dir, 'plan.json');
    const planText = fs.readFileSync(planFile, 'utf8');
    const record = JSON.parse(planText);
    record.plan.rows[0].after = { contoso_note: 'not what was approved' };
    fs.writeFileSync(planFile, JSON.stringify(record));
    await at('apply a plan changed after its digest', () => runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest }));
    await at('revert review of a plan changed after its digest', () => runner.revertApplied({ ...s.base, planId: planned.planId }));
    fs.writeFileSync(planFile, planText);
    let batches = 0;
    s.org.onBatch = async () => { batches += 1; return batches === 1 ? { statusCode: 502, headers: { 'content-type': 'text/html' }, body: '<html>bad gateway</html>' } : null; };
    await at('apply, its first answer lost', () => runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest, options: { batchSize: 1 } }));
    const result = fs.readdirSync(dir).find((n) => /^result-/.test(n));
    const body = JSON.parse(fs.readFileSync(path.join(dir, result), 'utf8'));
    const attempted = body.outcomes.find((o) => o.status !== 'notAttempted');
    if (body.remaining && attempted) body.remaining.rows.unshift({ ...body.remaining.rows[0], id: attempted.id });
    fs.writeFileSync(path.join(dir, result), JSON.stringify(body));
    await at('resume with an attempted row among the remaining', () => runner.resumeRemaining({ ...s.base, planId: planned.planId, approve: planned.planDigest }));
  }));
  out.push(await scenario('a revert cut short, then continued under a new review', async (s, at) => {
    const planned = await plan(s);
    await at('apply', () => runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest }));
    let review = null;
    await at('revert review', async () => { review = await runner.revertApplied({ ...s.base, planId: planned.planId }); return review; });
    let batches = 0;
    s.org.onBatch = async () => { batches += 1; return batches === 2 ? { statusCode: 502, headers: { 'content-type': 'text/html' }, body: '<html>bad gateway</html>' } : null; };
    await at('revert, its second answer lost', () => runner.revertApplied({ ...s.base, planId: planned.planId, approve: review.revertDigest, options: { batchSize: 1 } }));
    s.org.onBatch = null;
    let again = null;
    await at('revert review of what is left', async () => { again = await runner.revertApplied({ ...s.base, planId: planned.planId }); return again; });
    await at('the continuation under the first review', () => runner.revertApplied({ ...s.base, planId: planned.planId, approve: review.revertDigest }));
    await at('the continuation', () => runner.revertApplied({ ...s.base, planId: planned.planId, approve: again && again.revertDigest }));
    // Two review files whose names hold random digests would list in a random order: keep the first as a step instead.
    await at('the first review, as written', async () => fs.readFileSync(review.review, 'utf8'));
    fs.rmSync(review.review);
  }));
  return out;
}

// One line per scenario step and file, so a change reads as the decision it changed.
function vectorText(vectors) {
  const lines = [];
  for (const v of vectors) {
    lines.push(`# ${v.scenario}`);
    for (const s of v.steps) lines.push(JSON.stringify(s));
    lines.push(JSON.stringify({ writes: v.writes }));
    for (const [file, content] of Object.entries(v.files)) lines.push(JSON.stringify({ file, content }));
  }
  return `${lines.join('\n')}\n`;
}

test('the data fix decisions, requests, words and persisted files match the golden (Node)', async () => {
  assertGolden(NAME, vectorText(await dataFixVectors()));
});

// An empty lock whose file time is ahead of Date.now() is refused with a negative, fractional age (the store's words, as released):
// the lease scenario still reads as its section of the golden.
test('the lease scenario matches its golden section when the empty lock\'s file time is ahead of the clock', async () => {
  const golden = readGoldenText(path.join(GOLDEN_DIR, NAME)).split('\n');
  const from = golden.indexOf(`# ${LEASE_SCENARIO}`);
  const to = golden.findIndex((line, i) => i > from && line.startsWith('# '));
  assert.ok(from >= 0 && to > from, 'the golden has the lease scenario');
  const section = `${golden.slice(from, to).join('\n')}\n`;
  for (const aheadMs of [60.3, 600.3]) {
    const text = vectorText([await leaseScenario(aheadMs)]);
    assert.match(text, /lease held by pid null \(age <ms>\)/, `${aheadMs}ms ahead`);
    assert.equal(text, section, `${aheadMs}ms ahead`);
  }
});

test('the golden compares the same under a CRLF checkout', () => {
  // A Windows checkout may write the committed LF golden with CRLF: the shared reader gives the same text for both.
  const lf = readGoldenText(path.join(GOLDEN_DIR, NAME));
  const crlfFile = path.join(makeTempDir('golden-crlf-'), NAME);
  fs.writeFileSync(crlfFile, lf.replace(/\n/g, '\r\n'));
  assert.notEqual(fs.readFileSync(crlfFile, 'utf8'), lf);
  assert.equal(readGoldenText(crlfFile), lf);
  assert.ok(!lf.includes('\r\n'));
});

// The engine module over plain-ECMAScript ports and a stand-in SDK (engine/tests/helpers/data-fix-port-vectors.js): what it decides,
// records, leases and writes, pinned, and the same INSIDE a hosted realm (the hosting worker's globals only), where nothing the module
// reaches for can come from Node.
const PORT_NAME = 'data-fix-port-vectors.json';
const portText = (v) => `${[...v.steps.map((s) => JSON.stringify(s)), JSON.stringify({ log: v.log }), ...v.files.map((x) => JSON.stringify(x)), JSON.stringify({ cutLog: v.cut.log }), ...v.cut.files.map((x) => JSON.stringify(x))].join('\n')}\n`;

test('the data fix over plain ports matches its golden (Node, the engine module)', async () => {
  const { dataFixPortVectors } = require('../../../engine/tests/helpers/data-fix-port-vectors.js');
  assertGolden(PORT_NAME, portText(await dataFixPortVectors(require('../../../../../../plugins/model-apps/engine/data/fix-runner.js'))));
});

// Each port and method is read ONCE, when the module is made: a getter-backed port set that answers undefined from its second read on
// (scripts/tests/helpers/flipping-ports.js) gives the same golden, and no port was read twice.
test('the data fix reads each port once, when it is made', async () => {
  const { flippingPorts, readAgain } = require('../helpers/flipping-ports.js');
  let reads;
  const wrap = (ports) => { const flipped = flippingPorts(ports); reads = flipped.reads; return flipped.ports; };
  const { dataFixPortVectors } = require('../../../engine/tests/helpers/data-fix-port-vectors.js');
  assertGolden(PORT_NAME, portText(await dataFixPortVectors(require('../../../../../../plugins/model-apps/engine/data/fix-runner.js'), wrap)));
  assert.deepEqual(readAgain(reads), []);
});

test('the data fix over plain ports matches its golden (bare V8)', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({ entries: { subject: 'data/fix-runner.js' }, helpers: { vectors: 'data-fix-port-vectors.js' } });
  const copy = createRealmCopy({ realm: hosted.realm });
  const vectors = await copy.toHost(hosted.helpers.vectors.dataFixPortVectors)(copy.toHost(hosted.engine.subject));
  assertGolden(PORT_NAME, portText(vectors));
  assert.deepEqual(hosted.trespass(), [], 'the module reached for nothing the hosting worker lacks');
});

test('a host that hands the data fix too few ports is refused by name, before anything is read or made', () => {
  const { createDataFixRunner } = require('../../../../../../plugins/model-apps/engine/data/fix-runner.js');
  const calls = [];
  const spy = (name) => () => { calls.push(name); };
  const group = (name, members) => Object.fromEntries(members.map((m) => [m, spy(`${name}.${m}`)]));
  const files = group('files', ['join', 'resolve', 'basename', 'dirname', 'readText', 'readdir', 'mkdirp']);
  const clock = group('clock', ['now']);
  const operations = group('operations', ['exists', 'mkdirNew', 'createPrivate', 'appendPrivate', 'readLines', 'acquireLease', 'releaseLease', 'withAppBuildLease', 'applyWorkspaceOf', 'platform']);
  for (const ports of [undefined, null, {}, { files: null, clock, operations }, { files, clock, operations: null }, { files, clock }, { files, operations }, { clock, operations }, { files: { ...files, mkdirp: undefined }, clock, operations }, { files, clock: {}, operations }, { files, clock, operations: { ...operations, platform: undefined } }, { files, clock, operations: { ...operations, appendPrivate: undefined } }, { files, clock, operations: { ...operations, readLines: undefined } }]) {
    assert.throws(() => createDataFixRunner(ports), (err) => err.code === 'PORT_MISSING' && /createDataFixRunner/.test(err.message));
  }
  const made = createDataFixRunner({ files, clock, operations });
  assert.deepEqual(Object.keys(made).sort(), ['applyApprovedPlan', 'approvePlan', 'planDataFix', 'resumeRemaining', 'revertApplied']);
  assert.deepEqual(calls, [], 'checking and making read, write and lease nothing');
});