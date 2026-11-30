'use strict'; // @test area=teardown layer=unit kind=transition
// The REGISTERED app.teardown.plan held to the command line's own plan, case by case.
//
// Each case of the plan's differential oracle (helpers/teardown-plan-oracle.js, its goldens recorded from the command line before any
// of the plan moved) is planned twice over the same environment and the same workspace:
//   1. by the command line's dry run, in process (helpers/teardown-plan-replay.js recordPlan), which must still be the plan its golden
//      recorded — the same requests in the same order, the same result on stdout, the same lines on stderr and the same exit;
//   2. by the registered operation, `createEngine(...).run`, over the Node host's read-only records port on the same workspace and
//      ONE GLOBAL ORDER of the command line's requests (app-read-replay.js hostAnswering): the n-th request it sends must be the n-th
//      the command line sent, or it is refused unsent.
// The two must answer the same plan, the same failed steps and the same lines, except for the approved differences tabled below,
// each asserted as the exact pair it is.
//
// Then the workspace evidence the command line's plan reads, through the operation: a workspace never made is never made (no
// folder, no mkdir); a record retired between the listing and its read; a listing or a record the host is denied; and records the
// RELEASED writer wrote in a process of its own (fixtures/teardown-plan-released, see its provenance.json), read by both.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CASES } = require('./helpers/teardown-plan-oracle.js');
const { normalizer } = require('./helpers/download-oracle.js');
const { recordPlan, planBuilds, runPlanInNode, wire } = require('./helpers/teardown-plan-replay.js');
const { hostAnswering } = require('./helpers/app-read-replay.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { onRoute } = require('./helpers/guarded-route.js');
const { cliEmit } = require('../teardown-model-app.js');
const { receiptNameKind } = require('../../engine/contract/page-ownership-names.js');
const { createNodeRecords } = require('../host/node/records.js');
const { createNodeClock } = require('../host/node/clock.js');

// The cases plan over builds made once for the file (helpers/teardown-plan-replay.js planBuilds): a dry run changes nothing there.
const BUILDS = planBuilds(makeTempDir('teardown-plan-engine-builds-'));

const GOLDEN_DIR = path.join(__dirname, 'golden', 'teardown-plan-oracle');
const RELEASED = path.join(__dirname, 'fixtures', 'teardown-plan-released');
const PAGES_STEP = 'generative pages proven for this app';
// The golden as recorded on today's route, read on the loaded bundle's (helpers/guarded-route.js: the page manifest planned last).
const golden = (name) => onRoute.golden(JSON.parse(fs.readFileSync(path.join(GOLDEN_DIR, `${name}.json`), 'utf8')));

// The lines the command line prints for a plan (teardown-model-app.js cliEmit, apply off), from the operation's `lines`.
function render(lines) {
  const out = [];
  const emit = cliEmit((line) => out.push(line), { apply: false });
  for (const line of lines) emit({ ...line, status: 'plan' });
  return out;
}
// The plan's own lines among what the command line logged: a phase heading or a step.
const planLines = (log) => log.filter((line) => /^\n▶ |^ {2}\[\d+\/\d+\] ▢ /.test(line));
const withoutLines = ({ lines, ...rest }) => rest;
// The command line names a record by its absolute path; the operation by its record name (the folder is the host's, never the
// engine's to print). `strip` takes the workspace's path off every record named under it, in a result or a line.
const stripper = (workspace) => {
  const plain = `${workspace}${path.sep}`;
  const escaped = JSON.stringify(plain).slice(1, -1);
  return (value) => JSON.parse(JSON.stringify(value).split(escaped).join(''));
};

async function bothPlans(t, name, options = {}) {
  const root = makeTempDir('teardown-plan-engine-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const recorded = await recordPlan(name, { builds: BUILDS, root, ...(options.workspace ? { workspace: options.workspace } : {}) });
  if (recorded.skipped) return { skipped: recorded.skipped };
  const answering = hostAnswering(recorded.sent);
  const { answer, warnings } = await runPlanInNode(answering, recorded, { diagnostics: 'full', ...(options.records ? { records: options.records(recorded) } : {}) });
  return { root, recorded, answering, answer, warnings };
}

// THE APPROVED DIFFERENCES, each the exact pair it is (the report lists them with their traces):
//   record-name  a record the plan cannot read is named by its record name, not by the absolute path of the folder it is in;
//   refused      incomplete ownership evidence the command line read past is a FAILED preview: a name spelt like a record in another
//                case (which a file system may fold onto the record), and more page-ownership names than a hosted runtime's listing
//                reads (these runs hand no record limits of their own; the command line hands its far higher ones, and plans the
//                overflow case as before);
//                the preview stops at the pages step, so it sends none of the reads the command line then sent;
//   envelope     a spec the structural validation refuses is the engine's SPEC_INVALID, its errors the command line's.
const APPROVED = Object.freeze({
  'malformed-receipt': { kind: 'record-name' },
  'misnamed-receipt': { kind: 'record-name' },
  'alias-receipt': { kind: 'refused', why: /^The capitalisation of PAGE-OWNERSHIP\.created\.[0-9a-f]{64}\.json differs from the name a build writes; check its original filename in a backup of this workspace before renaming it\.$/ },
  overflow: { kind: 'refused', why: /^The workspace folder has more than 256 names that look like page records; check that `--workspace` points to the workspace this app was built with\.$/ },
  'invalid-spec': { kind: 'envelope' },
});

for (const name of Object.keys(CASES)) {
  test(`${name}: the registered operation plans what the command line's recorded plan does`, async (t) => {
    const ran = await bothPlans(t, name);
    if (ran.skipped) { t.skip(ran.skipped); return; }
    const { root, recorded, answering, answer } = ran;
    const g = golden(name);

    // The command line still plans exactly what its golden recorded.
    const normalize = normalizer({ work: path.join(root, 'case'), port: 0 });
    assert.deepEqual(recorded.sent.map((x) => `${x.method} ${wire(x.url)}`), g.requests.map((r) => r.replace(/ \[h\d+\]$/, '')), 'the command line sends what it sent');
    assert.equal(`${normalize(JSON.stringify(recorded.result))}\n`, g.stdout, 'the command line answers what it answered');
    assert.ok(g.stderr.includes(normalize(planLines(recorded.log).join('\n'))), 'the command line prints the lines it printed');
    assert.equal(g.exit, recorded.result.ok ? 0 : 1);

    assert.deepEqual(answering.offOrder, [], 'every request is the command line\'s, in its order');
    const approved = APPROVED[name];
    if (!approved || approved.kind === 'record-name') {
      const strip = approved ? stripper(recorded.workspace) : (value) => value;
      assert.equal(answering.sentCount(), recorded.sent.length, 'the operation sends every request the command line sent');
      assert.equal(answer.ok, true, JSON.stringify(answer.error));
      assert.deepEqual(withoutLines(answer.result), strip(recorded.result));
      assert.deepEqual(render(answer.result.lines), strip(planLines(recorded.log)));
      if (approved) {
        assert.equal(recorded.result.ok, false);
        assert.ok(recorded.result.errors.every((e) => e.message.startsWith(recorded.workspace)), 'the command line names the path');
        assert.ok(answer.result.errors.every((e) => /^page-ownership\.created\.[0-9a-f]{64}\.json is not a readable/.test(e.message)), 'the operation names the record');
        assert.ok(!JSON.stringify(answer).includes(path.join(root, 'case')), 'no path of the host\'s folder is in the answer');
      }
    } else if (approved.kind === 'refused') {
      assert.equal(recorded.result.ok, true, 'the command line read past it');
      assert.ok(recorded.sent.length > 0);
      assert.equal(answering.sentCount(), 0, 'the preview stops at the pages step');
      assert.equal(answer.ok, true);
      const { result } = answer;
      assert.equal(result.ok, false);
      assert.equal(result.dryRun, true);
      assert.equal(result.errors.length, 1);
      assert.equal(result.errors[0].step, PAGES_STEP);
      assert.match(result.errors[0].message, approved.why);
      const at = recorded.result.plan.findIndex((label) => label.startsWith(PAGES_STEP));
      assert.equal(result.plan[at], `${PAGES_STEP} (page discovery failed: ${result.errors[0].message})`);
      assert.deepEqual(result.plan.filter((_, i) => i !== at), recorded.result.plan.filter((_, i) => i !== at), 'every other step is the command line\'s');
      assert.deepEqual(result.lines.map((l) => l.label), result.plan);
    } else {
      assert.equal(recorded.result.ok, false);
      assert.equal(recorded.sent.length, 0);
      assert.equal(answering.sentCount(), 0);
      assert.equal(answer.ok, false);
      assert.equal(answer.error.code, 'SPEC_INVALID');
      assert.equal(answer.error.outcome, 'nothing');
      assert.deepEqual(answer.error.details.errors, recorded.result.errors);
    }
  });
}

test('under safe diagnostics a plan answers codes and counts, and a failed preview is refused with nothing named', async (t) => {
  const root = makeTempDir('teardown-plan-engine-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pages = await recordPlan('pages', { builds: BUILDS, root: path.join(root, 'a') });
  const ok = (await runPlanInNode(hostAnswering(pages.sent), pages)).answer;
  assert.equal(ok.ok, true, JSON.stringify(ok.error));
  assert.equal(ok.result.ok, true);
  assert.equal(ok.result.lines.length, pages.result.plan.length);
  const text = JSON.stringify(ok);
  for (const label of pages.result.plan) assert.ok(!text.includes(label), `no label in the safe answer: ${label}`);
  assert.ok(!text.includes('Kitchen'));

  const malformed = await recordPlan('malformed-receipt', { builds: BUILDS, root: path.join(root, 'b') });
  const failed = (await runPlanInNode(hostAnswering(malformed.sent), malformed)).answer;
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'OPERATION_FAILED');
  assert.equal(failed.error.outcome, 'nothing');
  assert.equal(failed.error.message, "operation 'app.teardown.plan' failed; it changed nothing");
  assert.equal(failed.result, null);
  assert.ok(!JSON.stringify(failed).includes('page-ownership'), 'no record name in the safe refusal');
});

// A workspace that was never made stays unmade: the read-only port looks (lstat) and creates nothing, not even transiently.
for (const name of ['no-workspace', 'no-workspace-navigated']) {
  test(`${name}: the folder the plan reads is never made`, async (t) => {
    const root = makeTempDir('teardown-plan-engine-');
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const recorded = await recordPlan(name, { builds: BUILDS, root });
    const app = path.dirname(recorded.workspace);
    const before = fs.readdirSync(app).sort();
    assert.ok(!fs.existsSync(recorded.workspace));
    const made = [];
    const { mkdirSync, mkdtempSync } = fs;
    fs.mkdirSync = (...args) => { made.push(args[0]); return mkdirSync.apply(fs, args); };
    fs.mkdtempSync = (...args) => { made.push(args[0]); return mkdtempSync.apply(fs, args); };
    let answer;
    try {
      ({ answer } = await runPlanInNode(hostAnswering(recorded.sent), recorded, { diagnostics: 'full' }));
    } finally {
      fs.mkdirSync = mkdirSync;
      fs.mkdtempSync = mkdtempSync;
    }
    assert.equal(answer.ok, true);
    assert.deepEqual(withoutLines(answer.result), recorded.result);
    assert.deepEqual(made, [], 'no folder was made');
    assert.ok(!fs.existsSync(recorded.workspace));
    assert.deepEqual(fs.readdirSync(app).sort(), before);
  });
}

// A record listed and then retired before its read (positively absent under the same root) is skipped, as the command line
// skips a record gone between its listing and its read: the page it named is then no page of this app's by receipt.
test('a record retired between the listing and its read is skipped, as the command line skips it', async (t) => {
  let retired = null;
  const ran = await bothPlans(t, 'pages', {
    records: (recorded) => (port) => Object.freeze({
      ...port,
      read: (name) => {
        if (!retired && name.startsWith('page-ownership.created.')) { retired = name; fs.unlinkSync(path.join(recorded.workspace, name)); }
        return port.read(name);
      },
    }),
  });
  assert.ok(retired, 'a record was retired');
  const empty = golden('empty-workspace');
  const { answer } = ran;
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.equal(`${JSON.stringify(withoutLines(answer.result))}\n`, empty.stdout, 'the plan of a workspace with no record of the page');
});

// A receipt whose OPENED descriptor has no link (deleted after the open: its bytes are no longer what the name holds) refuses the
// whole listing, even though the next enumeration no longer shows the entry: a later enumeration never turns that observation into
// "no record". The link count is answered 0 for that descriptor and the name is removed when it is closed, so every platform runs it.
test('a receipt that loses its link once opened fails the preview, though the entry is then gone from the folder', async (t) => {
  let armed = false;
  let trapped = null;
  let unlinked = null;
  const real = { openSync: fs.openSync, fstatSync: fs.fstatSync, closeSync: fs.closeSync };
  t.mock.method(fs, 'openSync', function opening(target, ...rest) {
    const fd = real.openSync.call(this, target, ...rest);
    if (armed && trapped === null && /^page-ownership\.created\./.test(path.basename(String(target)))) trapped = { fd, file: String(target) };
    return fd;
  });
  t.mock.method(fs, 'fstatSync', function stat(fd, ...rest) {
    const st = real.fstatSync.call(this, fd, ...rest);
    if (!trapped || fd !== trapped.fd) return st;
    return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { nlink: typeof st.nlink === 'bigint' ? 0n : 0 });
  });
  t.mock.method(fs, 'closeSync', function closing(fd, ...rest) {
    real.closeSync.call(this, fd, ...rest);
    if (trapped && fd === trapped.fd) { fs.unlinkSync(trapped.file); unlinked = trapped.file; trapped = { fd: -1 }; }
  });
  const ran = await bothPlans(t, 'pages', {
    records: () => (port) => Object.freeze({
      ...port,
      list: (prefix) => { armed = true; try { return port.list(prefix); } finally { armed = false; } },
    }),
  });
  assert.ok(unlinked, 'a receipt was opened and then lost its name');
  const { recorded, answering, answer } = ran;
  assert.equal(recorded.result.ok, true);
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.equal(answer.result.ok, false, JSON.stringify(answer.result.plan));
  assert.deepEqual(answer.result.errors, [{ step: PAGES_STEP, message: 'the page-ownership records could not be listed (not a plain file)' }]);
  assert.equal(answering.sentCount(), 0, 'the preview stops at the pages step');
});

// A listing or a record the host is DENIED (EACCES, injected deterministically on every platform) fails the preview on both
// sides: the command line throws Node's error (its path in it), the operation names what it could not read and why.
for (const target of ['listing', 'record']) {
  test(`a ${target} the host is denied fails the preview on both sides`, async (t) => {
    const root = makeTempDir('teardown-plan-engine-');
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    // The workspace by each name it has: as made under the temporary folder, and its real path, which the command line reads a
    // record by (a hosted Windows runner's temporary folder is an 8.3 name, `C:\Users\RUNNER~1\…`; macOS's is under /var, a link to
    // /private/var).
    const denied = (p, ws) => {
      if (typeof p !== 'string') return false;
      const resolved = path.resolve(p);
      return target === 'listing' ? ws.includes(resolved) : ws.includes(path.dirname(resolved)) && /^page-ownership\.created\./.test(path.basename(resolved));
    };
    let ws = null;
    const real = { readdirSync: fs.readdirSync, opendirSync: fs.opendirSync, readFileSync: fs.readFileSync, openSync: fs.openSync };
    const deny = (name) => function (p, ...rest) {
      if (ws && denied(p, ws)) throw Object.assign(new Error(`EACCES: permission denied, ${name} '${p}'`), { code: 'EACCES', syscall: name, path: p });
      return real[name].call(fs, p, ...rest);
    };
    for (const name of Object.keys(real)) fs[name] = deny(name);
    t.after(() => { for (const [name, fn] of Object.entries(real)) fs[name] = fn; });
    // The workspace is made first (no injection while the case writes it), then denied for both plans.
    const recorded = await recordPlan('pages', {
      builds: BUILDS,
      root,
      workspace: (built, at) => {
        fs.mkdirSync(at);
        for (const name of real.readdirSync(built.workspace).filter((n) => n.startsWith('page-ownership.'))) fs.copyFileSync(path.join(built.workspace, name), path.join(at, name));
        ws = [path.resolve(at), fs.realpathSync.native(at)];
      },
    });
    const answering = hostAnswering(recorded.sent);
    const { answer } = await runPlanInNode(answering, recorded, { diagnostics: 'full' });
    for (const [name, fn] of Object.entries(real)) fs[name] = fn;

    assert.equal(recorded.result.ok, false);
    assert.equal(recorded.result.errors.length, 1);
    assert.match(recorded.result.errors[0].message, /EACCES/);
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    assert.equal(answer.result.ok, false);
    assert.deepEqual(answer.result.errors.map((e) => e.step), [PAGES_STEP]);
    if (target === 'listing') assert.match(answer.result.errors[0].message, /^the page-ownership records could not be listed \(access to the workspace folder was denied: check that this account may list and read it\)$/);
    else assert.match(answer.result.errors[0].message, /^page-ownership\.created\.[0-9a-f]{64}\.json is not a readable page-ownership record \(access was denied: check that this account may read the file\)/);
    assert.equal(answering.sentCount(), recorded.sent.length);
    assert.deepEqual(answering.offOrder, []);
    const at = recorded.result.plan.findIndex((label) => label.startsWith(PAGES_STEP));
    assert.deepEqual(answer.result.plan.filter((_, i) => i !== at), recorded.result.plan.filter((_, i) => i !== at));
  });
}

// A listing that REJECTS is a failed page step whatever it rejects with. A falsy value, or an object that is no error, has no words
// of its own: the step then says that it failed without a readable reason. Read by its truthiness, such a rejection was a clean plan.
test('a listing rejected with a value that is falsy or no error fails the preview, never a clean plan', async (t) => {
  const root = makeTempDir('teardown-plan-engine-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const recorded = await recordPlan('pages', { builds: BUILDS, root });
  const NO_REASON = 'the page step failed without a readable reason, so which pages this app made is not known - re-run the teardown';
  const cases = [
    [undefined, NO_REASON], [null, NO_REASON], ['', NO_REASON], [0, NO_REASON], [false, NO_REASON], [{}, NO_REASON],
    [{ message: 'an object that only looks like an error' }, NO_REASON], [new Error(''), NO_REASON], ['   ', NO_REASON],
    ['the listing broke', 'the listing broke'], [new TypeError('the listing broke'), 'the listing broke'],
  ];
  for (const [rejected, reason] of cases) {
    const what = typeof rejected === 'object' && rejected !== null ? JSON.stringify(rejected) : String(rejected);
    const answering = hostAnswering(recorded.sent);
    const { answer } = await runPlanInNode(answering, recorded, {
      diagnostics: 'full',
      records: (port) => Object.freeze({ ...port, list: () => Promise.reject(rejected) }),
    });
    assert.equal(answer.ok, true, `${what}: ${JSON.stringify(answer.error)}`);
    assert.equal(answer.result.ok, false, what);
    assert.equal(answer.result.dryRun, true, what);
    assert.deepEqual(answer.result.errors, [{ step: PAGES_STEP, message: reason }], what);
    assert.ok(answer.result.plan.includes(`${PAGES_STEP} (page discovery failed: ${reason})`), `${what}: ${JSON.stringify(answer.result.plan)}`);
    // Under safe diagnostics the failed preview is the operation's refusal.
    const safe = (await runPlanInNode(hostAnswering(recorded.sent), recorded, {
      records: (port) => Object.freeze({ ...port, list: () => Promise.reject(rejected) }),
    })).answer;
    assert.equal(safe.ok, false, what);
    assert.equal(safe.error.code, 'OPERATION_FAILED', what);
  }
});

// NAMES UNDER THE PREFIX, as pairs with the command line. A record's name under another spelling a file system may fold onto it (by
// the receipts' one classifier, engine/contract/page-ownership-names.js: dots or spaces at its end, a character whose compatibility
// form or case is the record's, an invisible or combining character) is a FAILED preview where the command line read past it — an
// approved strengthening. Every other name, a backup in another case among them, is ignored by both, and the plans are the same.
// Each case runs over BOTH Node records ports the operation admits: the read-only reader a command line hands it, and a full store
// (scripts/host/node/records.js), whose listing of the receipt family takes the same classifier.
const STORES = {
  'the read-only reader': null,
  'a full store': (recorded) => () => createNodeRecords({ root: recorded.workspace, clock: createNodeClock() }).port,
};
const builtReceipts = (built, ws, extra) => {
  fs.mkdirSync(ws);
  const names = fs.readdirSync(built.workspace).filter((n) => n.startsWith('page-ownership.'));
  for (const name of names) fs.copyFileSync(path.join(built.workspace, name), path.join(ws, name));
  extra(ws, names[0], fs.readFileSync(path.join(ws, names[0])));
};
const hashOf = (n) => n.split('.')[2];
const SPELLINGS = [
  ['a dot at its end', (n) => `${n}.`],
  ['a space at its end', (n) => `${n} `],
  ['a long s for an s', (n) => n.replace('ownership', 'owner\u017fhip')],
  ['a zero-width non-joiner inside the prefix', (n) => n.replace('page-ownership', 'page-\u200cownership')],
  ['a zero-width non-joiner inside the hash', (n) => n.replace(hashOf(n), `${hashOf(n).slice(0, 10)}\u200c${hashOf(n).slice(10)}`)],
  ['full-width letters', (n) => n.replace('page', '\uff50\uff41\uff47\uff45')],
  ['a combining mark', (n) => n.replace('page', 'pa\u0301ge')],
  // A dotless i is no ASCII letter, but its upper case is 'I': a volume that compares names upper-cased folds it onto the record's.
  ['a dotless i for the i of the prefix', (n) => n.replace('ownership', 'ownersh\u0131p')],
];
const anotherSpelling = (file) => `The spelling of ${file} can be read as a page record's name on another file system; check its original filename in a backup of this workspace before renaming it.`;
for (const [label, spell] of SPELLINGS) for (const [store, records] of Object.entries(STORES)) {
  test(`a receipt's name with ${label}, alone in the folder, fails the preview over ${store}; the command line read past it`, async (t) => {
    // The variant REPLACES the receipt (installed alone, never written over the canonical file, which a volume that equates the two
    // would keep), and the case is judged by the spelling the folder then actually holds.
    let stored = null;
    let variant = null;
    const ran = await bothPlans(t, 'pages', {
      ...(records ? { records } : {}),
      workspace: (built, ws) => builtReceipts(built, ws, (at, first, bytes) => {
        variant = spell(first);
        fs.unlinkSync(path.join(at, first));
        fs.writeFileSync(path.join(at, variant), bytes);
        const before = new Set(fs.readdirSync(built.workspace));
        stored = fs.readdirSync(at).filter((n) => !before.has(n));
      }),
    });
    const { recorded, answering, answer } = ran;
    assert.equal(recorded.result.ok, true, 'the command line read past it');
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    if (stored.length === 0) {
      t.diagnostic(`${label}: this volume stored it under the canonical spelling; both plans are the command line's`);
      assert.deepEqual(withoutLines(answer.result), recorded.result);
      return;
    }
    assert.equal(stored.length, 1, JSON.stringify(stored));
    assert.equal(receiptNameKind(stored[0]), 'alias', `the folder holds ${JSON.stringify(stored[0])}`);
    if (stored[0] !== variant) t.diagnostic(`${label}: this volume stored ${JSON.stringify(variant)} as ${JSON.stringify(stored[0])}`);
    assert.equal(answering.sentCount(), 0, 'the preview stops at the pages step');
    assert.equal(answer.result.ok, false);
    assert.deepEqual(answer.result.errors, [{ step: PAGES_STEP, message: anotherSpelling(stored[0]) }]);
    const at = recorded.result.plan.findIndex((l) => l.startsWith(PAGES_STEP));
    assert.deepEqual(answer.result.plan.filter((_, i) => i !== at), recorded.result.plan.filter((_, i) => i !== at));
  });
}
// An editor's or a copy's backup keeps an ASCII character no supported volume folds away ('~', ' (1)'), so it is no receipt's name.
for (const [store, records] of Object.entries(STORES)) test(`backups of a receipt are ignored by both over ${store}: the same plan as the command line`, async (t) => {
  const ran = await bothPlans(t, 'pages', {
    ...(records ? { records } : {}),
    workspace: (built, ws) => builtReceipts(built, ws, (at, first, bytes) => {
      fs.writeFileSync(path.join(at, first.replace(/^page-ownership\.created\./, 'page-ownership.CREATED.').replace(/\.json$/, '.backup.json')), bytes);
      for (const backup of [`${first}.bak`, `${first}~`, first.replace(/\.json$/, ' (1).json'), 'page-ownership.backup.json']) fs.writeFileSync(path.join(at, backup), bytes);
    }),
  });
  const { recorded, answering, answer } = ran;
  assert.equal(recorded.result.ok, true);
  assert.deepEqual(answering.offOrder, []);
  assert.equal(answering.sentCount(), recorded.sent.length);
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.deepEqual(withoutLines(answer.result), recorded.result);
  assert.deepEqual(render(answer.result.lines), planLines(recorded.log));
});

// Records the RELEASED writer wrote (fixtures/teardown-plan-released), read by the command line and by the operation: the
// same candidates in the same order, the same verdicts, the same reads after them and the same exit. Their bytes are the fixture's.
const provenance = JSON.parse(fs.readFileSync(path.join(RELEASED, 'provenance.json'), 'utf8'));
test('the released records are the bytes their provenance names', () => {
  const { createHash } = require('node:crypto');
  for (const [set, { files }] of Object.entries(provenance.sets)) {
    assert.deepEqual(fs.readdirSync(path.join(RELEASED, set)).sort(), Object.keys(files).sort(), set);
    for (const [name, sha] of Object.entries(files)) assert.equal(createHash('sha256').update(fs.readFileSync(path.join(RELEASED, set, name))).digest('hex'), sha, `${set}/${name}`);
  }
});
for (const set of Object.keys(provenance.sets)) {
  test(`released records, ${set}: the operation plans what the command line plans`, async (t) => {
    const ran = await bothPlans(t, 'pages', {
      workspace: (built, ws) => {
        fs.mkdirSync(ws);
        for (const name of fs.readdirSync(path.join(RELEASED, set))) fs.copyFileSync(path.join(RELEASED, set, name), path.join(ws, name));
      },
    });
    const { recorded, answering, answer } = ran;
    const strip = stripper(recorded.workspace);
    assert.deepEqual(answering.offOrder, []);
    assert.equal(answering.sentCount(), recorded.sent.length);
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    assert.deepEqual(withoutLines(answer.result), strip(recorded.result));
    assert.deepEqual(render(answer.result.lines), strip(planLines(recorded.log)));
  });
}
