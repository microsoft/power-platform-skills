'use strict'; // @test area=teardown layer=recorded kind=golden
// The route oracle of teardown: the committed recordings under evals/model-apps/engine/recordings/route-oracle/teardown say what the command line does
// (helpers/route-oracle-recorder.js), and record-route-oracle.js --check replays and compares them. They are recordings of the shipped
// --apply on the engine route (helpers/teardown-engine-entry.js; the scenario module says `route: 'product'`), whose Node requests
// the recorder answers below the engine, so a fault planted in a send is planted there (kit.wrapProductRequest); the one scenario
// below the entry (gate-below-entry) still drives the request port the recorder fakes. These tests prove the
// check is one a later change can be held to: it passes on today's code, it passes where the recordings must still be read
// (a copy of the plugin with no git, no scenario modules, and with named modules denied), it fails on each planted fault of
// the kinds it exists to catch, it passes on each change it says it does not see (SCOPE.doesNotSee), and a recording is
// reproducible to the byte.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const recorder = require('./helpers/route-oracle-recorder.js');
const kit = require('./helpers/route-oracle-kit.js');
const { recordingsSkip } = require('./helpers/recordings-dir.js');

const { ORACLE, tempDir, runner, copyPlugin, lib, wrapProductRequest, SWITCH_MARKER, deniedAfterSwitch } = kit;
const RECORDINGS = path.join(ORACLE, 'teardown');
const skip = recordingsSkip('route-oracle');

const fixtureNames = () => kit.fixtureNames(RECORDINGS);
const linesOf = (name) => kit.linesOf(RECORDINGS, name);

test('every scenario has a recording, each one well-formed, within its size, and stating its scope', { skip }, () => {
  kit.assertRecordingsWellFormed('teardown');
});

test('the recordings cover a transport retry, a delayed answer and the transport gate deciding', { skip }, () => {
  assert.ok(linesOf('retry-transient').some((l) => l.ev === 'send' && l.attempt === 2), 'a second attempt of one call');
  assert.ok(linesOf('delayed-response')[0].completions.some((c) => c.delayMs > 0), 'an answer that waits');
  const below = linesOf('gate-below-entry');
  assert.equal(below[0].source.level, 'below-entry');
  assert.ok(below.some((l) => l.ev === 'stdout' && /withheld/.test(l.text)), 'the gate withholds a table');
  // Through the client the real entry built: a probe the gate trims (sent), one it withholds and one it refuses (not sent).
  const probed = linesOf('gate-at-entry-client');
  assert.equal(probed[0].source.entry, 'scripts/tests/helpers/teardown-engine-entry.js');
  assert.deepEqual(probed.filter((l) => l.ev === 'probe').map((l) => l.name), probed[0].inputs.probes.map((p) => p.name));
  assert.equal(probed.filter((l) => l.ev === 'no-send').length >= 2, true);
});

// The gate boundary (SCOPE.sees: gate): each physical send (each attempt) of another method than GET or HEAD made through the gated
// client follows the gate's verdict on it, and a request the gate answered itself is never sent. The publication gate's verdict
// is `publication` below the entry (gateRequest) and `publish` on the engine route (publishScreen, asked at each publish). The
// engine route refuses, unsent, a request the gate trimmed after its port call (settled `gate-scope-refused`): its verdicts
// are owed no send.
test('every write teardown sends follows the publication gate\'s verdict on it', { skip }, () => {
  for (const name of fixtureNames()) {
    const lines = linesOf(name);
    if (!lines.some((l) => l.ev === 'gate')) continue;
    const pending = new Map();
    const opOfOffer = new Map();
    for (const l of lines) {
      if (l.ev === 'offer') opOfOffer.set(l.o, `${l.call.toUpperCase()} ${l.url}`);
      if (l.ev === 'settle' && l.error && l.error.code === 'gate-scope-refused') pending.delete(opOfOffer.get(l.o));
      if (l.ev === 'gate' && ['publication', 'publish'].includes(l.gate) && ['pass', 'cut'].includes(l.verdict)) pending.set(l.op, (pending.get(l.op) || 0) + 1);
      if (l.ev === 'send' && !/^(GET|HEAD) /.test(l.op) && pending.get(l.op)) pending.set(l.op, pending.get(l.op) - 1);
    }
    assert.ok([...pending.values()].every((n) => n === 0), `${name}: a verdict with no send after it ${JSON.stringify([...pending])}`);
  }
  const probed = linesOf('gate-at-entry-client').filter((l) => l.ev === 'gate');
  assert.deepEqual([...new Set(probed.map((l) => l.verdict))].sort(), ['answered', 'cut', 'pass']);
});

// Two reads of one target in flight at once, sharing one frozen options object, the first answered last: each send and each
// answer belongs to the offer whose call made it, by identity alone.
test('two same-method calls in flight at once are each matched to their own sends', { skip }, () => {
  const lines = linesOf('gate-at-entry-client');
  const at = lines.findIndex((l) => l.ev === 'probe' && l.name === 'overlapping-reads');
  assert.ok(at > 0);
  const after = lines.slice(at + 1);
  let settled = 0;
  const window = after.slice(0, after.findIndex((l) => l.ev === 'settle' && ++settled === 2) + 1);
  const offers = window.filter((l) => l.ev === 'offer');
  const sends = window.filter((l) => l.ev === 'send');
  const answers = window.filter((l) => l.ev === 'answer');
  const settles = window.filter((l) => l.ev === 'settle');
  assert.equal(offers.length, 2);
  assert.equal(new Set(offers.map((o) => o.url)).size, 1, 'one target');
  assert.deepEqual(sends.map((s) => [s.call, s.offer]), [[1, offers[0].o], [2, offers[1].o]]);
  assert.ok(window.indexOf(sends[1]) < window.indexOf(answers[0]), 'both are in flight before either is answered');
  assert.deepEqual(answers.map((a) => a.call), [2, 1], 'the first is answered last');
  assert.deepEqual(settles.map((s) => s.o), [offers[1].o, offers[0].o]);
  assert.notDeepEqual(settles[0].value, settles[1].value, 'each offer settles with its own answer');
});

test('--check replays every teardown recording identically', { skip }, (t) => {
  const work = tempDir(t, 'check');
  const { status, out } = runner(['--check', '--operation', 'teardown'], { work });
  assert.equal(status, 0, out);
  for (const name of fixtureNames()) assert.match(out, new RegExp(`ok {3}teardown/${name}: identical`));
});

test('--check passes in a copy of the plugin with no git and no scenario module, with the switched route\'s modules denied', { skip }, (t) => {
  const { root, copy, runnerPath } = copyPlugin(t);
  const copied = path.join(copy, 'scripts', 'tests', 'fixtures', 'route-oracle', 'teardown');
  assert.equal(fs.existsSync(path.join(copy, 'scripts', 'tests', 'route-oracle.test.js')), false);
  assert.equal(fs.existsSync(path.join(copied, 'scenarios.js')), false);
  assert.ok(fs.existsSync(path.join(copied, 'gate-below-entry.js')));
  const deny = deniedAfterSwitch().flatMap((m) => ['--deny', m]);
  const plain = runner(['--check', '--operation', 'teardown', ...deny], { work: root, runnerPath });
  assert.equal(plain.status, 0, plain.out);
  assert.match(plain.out, new RegExp(`route oracle check: ${fixtureNames().length} ok, 0 failed`));
});

// In a folder of its own, so the real marker can land in the fixture folder without this test changing: no marker denies
// nothing, an empty marker is refused, and a marker's modules are read one a line.
test('the deny list: none without a switch marker, and a switch marker must name what it deleted', (t) => {
  assert.ok(Array.isArray(deniedAfterSwitch()), 'the live marker, if there is one, names modules');
  const dir = tempDir(t, 'marker');
  assert.deepEqual(deniedAfterSwitch(dir), []);
  fs.writeFileSync(path.join(dir, SWITCH_MARKER), '# the old route\n\n');
  assert.throws(() => deniedAfterSwitch(dir), /names no module/);
  fs.writeFileSync(path.join(dir, SWITCH_MARKER), '# the old route\nscripts/lib/a.js\r\nscripts/lib/b.js\n');
  assert.deepEqual(deniedAfterSwitch(dir), ['scripts/lib/a.js', 'scripts/lib/b.js']);
});

test('the deny hook fails a check whose entry requires a denied module, and does not see a native import()', { skip }, (t) => {
  const { root, copy, runnerPath } = copyPlugin(t);
  const planted = 'scripts/lib/route-oracle-planted.js';
  const plantedEsm = 'scripts/lib/route-oracle-planted.mjs';
  fs.writeFileSync(path.join(copy, ...planted.split('/')), "'use strict';\nmodule.exports = {};\n");
  fs.writeFileSync(path.join(copy, ...plantedEsm.split('/')), 'export const planted = true;\n');
  // Denied but never loaded: the hook is installed and the check still passes.
  const unused = runner(['--check', '--only', 'no-debt', '--deny', planted], { work: root, runnerPath });
  assert.equal(unused.status, 0, unused.out);
  const entry = path.join(copy, 'scripts', 'teardown-model-app.js');
  const source = fs.readFileSync(entry, 'utf8');
  const anchor = "const fs = require('node:fs');";
  assert.ok(source.includes(anchor), 'the entry loads node:fs on a line of its own');
  fs.writeFileSync(entry, source.replace(anchor, `require('./lib/route-oracle-planted.js');\nimport('./lib/route-oracle-planted.mjs').catch(() => {});\n${anchor}`));
  // Loaded and not denied: the planted modules change nothing the oracle sees.
  const allowed = runner(['--check', '--only', 'no-debt'], { work: root, runnerPath });
  assert.equal(allowed.status, 0, allowed.out);
  // The stated limit (SCOPE.doesNotSee): the hook sits on CommonJS resolution, so a denied module loaded by import() passes.
  assert.ok(recorder.SCOPE.doesNotSee.some((s) => /import\(\)/.test(s)));
  const esm = runner(['--check', '--only', 'no-debt', '--deny', plantedEsm], { work: root, runnerPath });
  assert.equal(esm.status, 0, esm.out);
  // Required and denied: the check fails, and says the module was denied.
  const denied = runner(['--check', '--only', 'no-debt', '--deny', planted], { work: root, runnerPath });
  assert.equal(denied.status, 1, denied.out);
  assert.match(denied.out, /FAIL teardown\/no-debt/);
  assert.match(denied.out, /route-oracle-planted\.js is denied|"ev":"denied-module"/);
});

// Planted faults, each a file `--require`d after the recorder: what a later route that drops, changes or reorders an effect
// would do. Each must fail the comparison, and the diff must point at the line it broke.
// The barrier every run makes (host/publication-barrier.js), changed as it is made.
const wrapBarrier = (body) => `'use strict';
const pb = require(${lib('host', 'publication-barrier.js')});
const make = pb.createPublicationBarrier;
pb.createPublicationBarrier = (...args) => {
  const barrier = make(...args);
  ${body}
  return barrier;
};
`;
const FAULTS = {
  // A durable mark missing: the first fsync is skipped, as a route that lost the join between writing a record and making it
  // durable would.
  'dropped-join': {
    code: kit.DROP_FIRST_FSYNC,
    diff: /^\s*- +\d+ \{"ev":"mark","op":"fsyncSync"/m,
  },
  // A header of every send changes its casing.
  'changed-header-casing': {
    code: kit.LOWERCASE_PRODUCT_MAXVERSION,
    diff: /^\s*\+ +\d+ .*\["odata-maxversion","string","4\.0"\]/m,
  },
  // A header VALUE changes inside effect-bearing data: the If-Match of the view whose ETag is a timestamp.
  'changed-if-match-timestamp': {
    code: wrapProductRequest(`
  const headers = { ...options.headers };
  for (const k of Object.keys(headers)) if (k.toLowerCase() === 'if-match') headers[k] = String(headers[k]).replace('2024-06-01', '2024-06-02');
  return send(target, { ...options, headers });`),
    diff: /^\s*\+ +\d+ .*\["If-Match","string","W\/\\"2024-06-02T00:00:00Z\\""\]/m,
  },
  // Two sends trade places: the two relationship deletes go out in the other order.
  'reordered-sends': {
    code: kit.swapProductUrls('/RelationshipDefinitions(0a7c1e00-0000-4000-8000-000000000031)', '/RelationshipDefinitions(0a7c1e00-0000-4000-8000-000000000032)'),
    diff: /^\s*\+ +\d+ .*"op":"DELETE [^"]*\/RelationshipDefinitions\(0a7c1e00-0000-4000-8000-000000000032\)","call":1,"attempt":1,"offer":34,/m,
  },
  // A transport policy input changes: the time a write may wait.
  'changed-timeout': {
    code: wrapProductRequest(`
  return send(target, options.method === 'PATCH' ? { ...options, timeout: 1 } : options);`),
    diff: /^\s*\+ +\d+ .*"policy":\{"agent":\{"type":"Agent"\},"timeout":1\}/m,
  },
  // A write under the temporary folder through the promise API, before the first request.
  'stray-async-write': {
    code: `'use strict';
require('node:fs').promises.writeFile(require('node:path').join(require('node:os').tmpdir(), 'stray.txt'), 'stray');
`,
    diff: /^\s*\+ +\d+ \{"ev":"mark","op":"promises\.writeFile","path":"<temp>\/stray\.txt"/m,
  },
  // A write under the run folder after the result was printed.
  'write-after-settlement': {
    code: `'use strict';
process.on('exit', () => require('node:fs').writeFileSync(require('node:path').join(process.cwd(), 'late.txt'), 'late'));
`,
    diff: /^\s*\+ +\d+ \{"ev":"mark","op":"writeFileSync","path":"<run>\/app\/late\.txt"/m,
    message: /a durable write under the run folder after the run printed its result: writeFileSync <run>\/app\/late\.txt/,
  },
  // A header the product sends whose name the recorder once used for its own bookkeeping: recorded as sent, never erased.
  'header-named-like-an-old-offer-tag': {
    code: wrapProductRequest(`
  return send(target, { ...options, headers: { ...options.headers, 'x-route-oracle-offer': 'app-value' } });`),
    diff: /^\s*\+ +\d+ .*\["x-route-oracle-offer","string","app-value"\]/m,
  },
  // A socket asked for below the port (SCOPE.doesNotSee "below the port"): refused, and an event of its own.
  'socket-asked-for': {
    code: wrapProductRequest(`
  try { require('node:net').connect(443, 'contoso.crm.dynamics.com'); } catch { /* refused */ }
  return send(target, options);`),
    diff: /^\s*\+ +\d+ \{"ev":"network-refused","what":"net\.connect"\}/m,
  },
  // The barrier permits what it holds: the upstream trim of the reset publish is lost.
  'barrier-permits-everything': {
    scenario: 'debt-publish-trimmed',
    code: wrapBarrier('barrier.allow = () => true;'),
    diff: /^\s*[-+] +\d+ /m,
  },
};

for (const [name, fault] of Object.entries(FAULTS)) {
  test(`a planted fault fails the check: ${name}`, { skip }, (t) => {
    const scenario = fault.scenario || 'no-debt';
    const work = tempDir(t, name);
    const preload = path.join(work, `${name}.js`);
    fs.writeFileSync(preload, fault.code);
    const { status, out } = runner(['--check', '--only', scenario, '--preload', preload], { work });
    assert.equal(status, 1, out);
    assert.match(out, new RegExp(`FAIL teardown/${scenario}`));
    assert.match(out, fault.diff, out);
    if (fault.message) assert.match(out, fault.message, out);
  });
}

// What the oracle says it does not see (SCOPE.doesNotSee) passes the check: a read of the barrier's state.
test('a change the oracle does not see passes: an extra read of the barrier', { skip }, (t) => {
  assert.ok(recorder.SCOPE.doesNotSee.some((s) => /barrier/.test(s)));
  const work = tempDir(t, 'blocks');
  const preload = path.join(work, 'blocks.js');
  fs.writeFileSync(preload, wrapBarrier('const allow = barrier.allow.bind(barrier); barrier.allow = (table, p) => { barrier.blocks(table); return allow(table, p); };'));
  const { status, out } = runner(['--check', '--only', 'debt-publish-trimmed', '--preload', preload], { work });
  assert.equal(status, 0, out);
});

// Each of the other omissions SCOPE.doesNotSee declares, made for real: the check passes, as the header says it will.
const OMITTED = {
  // How long the client waits between attempts: every wait of half a second or more cut to a millisecond.
  'back-off time': {
    scenario: 'retry-transient',
    code: `'use strict';
const wait = global.setTimeout;
global.setTimeout = function shortWait(fn, ms, ...rest) { return wait(fn, Number(ms) >= 500 ? 1 : ms, ...rest); };
`,
  },
  // Reads, an open for reading, and metadata changes.
  'file reads and metadata changes': {
    code: `'use strict';
const fs = require('node:fs');
fs.readFileSync(__filename);
fs.statSync(__filename);
fs.chmodSync(__filename, 0o644);
const now = new Date();
fs.utimesSync(__filename, now, now);
const fd = fs.openSync(__filename, 'r');
fs.readSync(fd, Buffer.alloc(4), 0, 4, 0);
fs.closeSync(fd);
`,
  },
  // The form a body is handed over in: the engine's Buffer handed over as a plain Uint8Array of the same bytes.
  'the form a body was handed over in': {
    code: wrapProductRequest(`
  const req = send(target, options);
  const asBytes = (chunk) => {
    if (!Buffer.isBuffer(chunk)) return chunk;
    global.__oracleOmissionSeen = true;
    return new Uint8Array(chunk);
  };
  const write = req.write;
  const end = req.end;
  req.write = (chunk, ...more) => write.call(req, asBytes(chunk), ...more);
  req.end = (chunk, ...more) => end.call(req, asBytes(chunk), ...more);
  return req;`),
  },
  // A non-enumerable request option, and the loss of the request scope a request carried (a copy drops both).
  'non-enumerable request options': {
    code: wrapProductRequest(`
  const copy = { ...options };
  Object.defineProperty(copy, 'oracleUnseen', { value: { any: 'thing' }, enumerable: false });
  global.__oracleOmissionSeen = true;
  return send(target, copy);`),
  },
};
for (const [name, omission] of Object.entries(OMITTED)) {
  test(`a declared omission passes the check: ${name}`, { skip }, (t) => {
    const scenario = omission.scenario || 'no-debt';
    const work = tempDir(t, name.replace(/\W+/g, '-'));
    const preload = path.join(work, 'omission.js');
    // A plant that sets `__oracleOmissionSeen` must have met what it changes: a run in which it never fired ends otherwise, so
    // the check would fail rather than pass on a change it never made.
    const witnessed = /__oracleOmissionSeen/.test(omission.code) ? "process.on('exit', () => { if (!global.__oracleOmissionSeen) process.exitCode = 97; });\n" : '';
    fs.writeFileSync(preload, omission.code + witnessed);
    const { status, out } = runner(['--check', '--only', scenario, '--preload', preload], { work });
    assert.equal(status, 0, out);
  });
}

// Platform-only code (SCOPE.doesNotSee): a write made inside holdParent of scripts/host/temp-workspace.js is not recorded.
test('a declared omission passes the check: a write made under platform-only code', { skip }, (t) => {
  const { root, copy, runnerPath } = copyPlugin(t);
  const file = path.join(copy, 'scripts', 'host', 'temp-workspace.js');
  const anchor = 'function holdParent(parent, deps, stamp) {\n';
  const source = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(source.split(anchor).length, 2);
  fs.writeFileSync(file, source.replace(anchor, `${anchor}  { const f = path.join(require('node:os').tmpdir(), 'platform-only.txt'); fs.writeFileSync(f, 'x'); fs.unlinkSync(f); }\n`));
  const { status, out } = runner(['--check', '--only', 'no-debt'], { work: root, runnerPath });
  assert.equal(status, 0, out);
});

// Records one scenario with a preload into a folder of the test's own, then checks that recording with each other preload.
function recordThenCheck(t, name, scenario, recordCode, checks) {
  const work = tempDir(t, name);
  const preload = (label, code) => { const p = path.join(work, `${label}.js`); fs.writeFileSync(p, code); return p; };
  const recorded = path.join(work, 'recorded');
  const rec = runner(['--only', scenario, '--source-sha', '0'.repeat(40), '--out-dir', recorded, '--preload', preload('record', recordCode)], { work });
  assert.equal(rec.status, 0, rec.out);
  return Object.fromEntries(Object.entries(checks).map(([label, code]) => [label, runner(['--check', '--only', scenario, '--fixtures-dir', recorded, '--preload', preload(label, code)], { work })]));
}
// At the first request, before it is sent: work of a preload's own, awaited, so it falls at one place in the stream. Node hands
// the request object back at once, so what waits is its hand-over (`end`), where the recorder records the send.
const atFirstRequest = (body) => wrapProductRequest(`
  const req = send(target, options);
  if (global.__oracleFirst) return req;
  global.__oracleFirst = true;
  const end = req.end;
  req.end = (...args) => { (async () => { ${body} })().then(() => end.apply(req, args)); return req; };
  return req;`);

// Order kept where it may be causal: two awaited writes, one after the other, in the other order fail; the same order passes.
test('two sequential async writes in the other order fail the check', (t) => {
  const writes = (first, second) => atFirstRequest(`
      const p = require('node:path').join(require('node:os').tmpdir(), 'sequential.txt');
      const fsp = require('node:fs').promises;
      await fsp.writeFile(p, '${first}');
      await fsp.writeFile(p, '${second}');
      await fsp.unlink(p);`);
  const runs = recordThenCheck(t, 'sequential', 'no-debt', writes('a', 'b'), { same: writes('a', 'b'), reversed: writes('b', 'a') });
  assert.equal(runs.same.status, 0, runs.same.out);
  assert.equal(runs.reversed.status, 1, runs.reversed.out);
  assert.match(runs.reversed.out, /"op":"promises\.writeFile","path":"<temp>\/sequential\.txt"/);
});

// Only overlapping calls are put in a canonical order (SCOPE.normalized): their completion order does not matter; an order in
// which each call was issued after the one before completed does.
test('the canonical order sorts overlapping async marks only', () => {
  const mark = (op, p, issued, seen) => ({ ev: 'mark', op, path: p, asyncIssued: issued, asyncSeen: seen });
  const bare = (l) => JSON.stringify(l);
  // a and b issued together (2 issued by the time either completed): either completion order gives one listing.
  const overlapped = recorder.canonicalOrder([mark('promises.writeFile', 'b', 2, 2), mark('promises.writeFile', 'a', 1, 2)]).map(bare);
  assert.deepEqual(recorder.canonicalOrder([mark('promises.writeFile', 'a', 1, 2), mark('promises.writeFile', 'b', 2, 2)]).map(bare), overlapped);
  assert.ok(overlapped.every((l) => !/asyncIssued|asyncSeen/.test(l)), 'the causal numbers are dropped');
  // b issued after a completed (a saw 1 issued): kept as it happened, so the other order is another listing.
  const ab = recorder.canonicalOrder([mark('promises.writeFile', 'b', 1, 1), mark('promises.writeFile', 'a', 2, 2)]).map(bare);
  const ba = recorder.canonicalOrder([mark('promises.writeFile', 'a', 1, 1), mark('promises.writeFile', 'b', 2, 2)]).map(bare);
  assert.notDeepEqual(ab, ba);
  assert.match(ab[0], /"path":"b"/);
  // Never past another event.
  const fenced = recorder.canonicalOrder([mark('promises.writeFile', 'b', 1, 2), { ev: 'stdout', text: 'x' }, mark('promises.writeFile', 'a', 2, 2)]).map(bare);
  assert.match(fenced[0], /"path":"b"/);
  // A causal pair bridged by a third mark: b issued after a completed (a saw 2 issued, b is the 3rd), and c issued before a
  // completed and completing after b: c may move, b never moves before a, whatever c's line sorts as.
  for (const cPath of ['0', 'z']) {
    const bridged = recorder.canonicalOrder([mark('promises.writeFile', 'z-a', 1, 2), mark('promises.writeFile', 'b', 3, 3), mark('promises.writeFile', cPath, 2, 3)]).map(bare);
    const at = (p) => bridged.findIndex((l) => l.includes(`"path":"${p}"`));
    assert.ok(at('z-a') < at('b'), `the causal pair keeps its order (${bridged.join(' ')})`);
  }
});

// The bytes written through a write stream (SCOPE.doesNotSee): its creation is a mark, what goes through it is not.
test('a declared omission passes the check: the bytes written through a write stream', (t) => {
  const stream = (text) => `'use strict';
require('node:fs').createWriteStream(require('node:path').join(require('node:os').tmpdir(), 'streamed.txt')).end('${text}');
`;
  const runs = recordThenCheck(t, 'stream', 'no-debt', stream('a'), { other: stream('b') });
  assert.equal(runs.other.status, 0, runs.other.out);
});

// The cancel port a request port is made with: what isCancelled() answers at each send is compared; the rest of the port is
// not used by the fake port (SCOPE.doesNotSee). Made below the entry (gate-below-entry), the one teardown scenario whose sends go
// through the request port the recorder fakes (host/node-transport.js nodeTransport); the entry's own sends are the engine's.
test('a cancel port: a send seeing it cancelled fails the check, and its subscribe() is outside the oracle', (t) => {
  const withCancel = (cancelled, subscribe) => `'use strict';
const transport = require(${lib('host', 'node-transport.js')});
const make = transport.nodeTransport;
transport.nodeTransport = (env, overrides = {}) => make(env, { ...overrides, cancel: { isCancelled: () => ${cancelled}, subscribe: ${subscribe} } });
`;
  const quiet = '() => () => {}';
  const runs = recordThenCheck(t, 'cancel-port', 'gate-below-entry', withCancel(false, quiet), {
    same: withCancel(false, quiet),
    subscribeDiffers: withCancel(false, "() => { throw new Error('never asked'); }"),
    cancelled: withCancel(true, quiet),
  });
  assert.equal(runs.same.status, 0, runs.same.out);
  assert.equal(runs.subscribeDiffers.status, 0, runs.subscribeDiffers.out);
  assert.equal(runs.cancelled.status, 1, runs.cancelled.out);
  assert.match(runs.cancelled.out, /^\s*\+ +\d+ .*"cancelled":true/m);
});

// Every omission the header declares is one a test here makes for real (or, for sockets, shows refused).
test('every declared omission has its test', () => {
  const tested = [/^barrier queries/, /^below the port/, /^back-off time/, /^native import\(\)/, /^file reads/, /^the form a body/, /^code that runs on one platform/, /^which of several overlapping/, /^non-enumerable request options/, /^the cancel port beyond/];
  for (const entry of recorder.SCOPE.doesNotSee) assert.equal(tested.filter((re) => re.test(entry)).length, 1, `an omission with no test: ${entry}`);
  assert.equal(tested.length, recorder.SCOPE.doesNotSee.length);
});

// The transport gate's verdicts are events (SCOPE.sees, from a test-side wrapper of the barrier): removing the gate — the
// publication screen the engine route asks at each publish it hands over (publishScreen), and the gate the scenario below the
// entry wraps its port in (gateRequest) — fails every recording in which the gate decided. On the plain command-line ones the
// gate passed every publish the teardown made (the teardown asks the barrier before it builds a publish), so they differ only
// in the missing verdicts — no send, answer or write moves; one that never builds a publish (the debt withholds it) has no
// verdict to lose and stays identical; the two that offer the gate what it exists to stop, through the entry's client and below
// the entry, differ in what is sent too.
test('removing the transport gate removes its verdicts, and changes what is sent only where the gate is probed', { skip }, (t) => {
  const work = tempDir(t, 'no-gate');
  const preload = path.join(work, 'no-gate.js');
  fs.writeFileSync(preload, wrapBarrier(`const publishScreen = barrier.publishScreen.bind(barrier);
  barrier.publishScreen = () => ({ ...publishScreen(), screen: (req) => ({ req }) });
  barrier.gateRequest = (request) => request;`));
  const only = ['no-debt', 'debt-publish-trimmed', 'debt-publish-withheld', 'gate-at-entry-client', 'gate-below-entry'].flatMap((n) => ['--only', n]);
  const { status, out } = runner(['--check', ...only, '--preload', preload], { work });
  assert.equal(status, 1, out);
  const sections = Object.fromEntries(out.split(/^(?=ok {3}|FAIL )/m).map((s) => [(s.match(/^(?:ok|FAIL)\s+([^\s:]+)/) || [])[1], s]));
  const changed = (name) => (sections[`teardown/${name}`] || '').split('\n').filter((l) => /^\s+[+-] +\d+ /.test(l));
  for (const plain of ['no-debt', 'debt-publish-trimmed']) {
    assert.match(out, new RegExp(`FAIL teardown/${plain}`));
    const lines = changed(plain);
    assert.ok(lines.length > 0, out);
    assert.ok(lines.every((l) => /^\s+- +\d+ \{"ev":"gate","gate":"publish",.*"verdict":"pass"\}$/.test(l)), lines.join('\n'));
  }
  assert.match(out, /ok {3}teardown\/debt-publish-withheld: identical/);
  for (const probed of ['gate-at-entry-client', 'gate-below-entry']) {
    assert.match(out, new RegExp(`FAIL teardown/${probed}`));
    assert.ok(changed(probed).some((l) => /\{"ev":"send"/.test(l)), out);
  }
});

// The same removal made in the source the entry runs (engine/gates/dispatch-facets.js: the one place a handed-over request is
// shown to the barrier's publication screen): the recording through the entry's client fails.
test('removing the gate from the entry\'s source fails the recording that probes the entry\'s client', { skip }, (t) => {
  const { root, copy, runnerPath } = copyPlugin(t);
  const entry = path.join(copy, 'engine', 'gates', 'dispatch-facets.js');
  const gated = 'const s = port.screen(shown, permit ? { token: permit.token, own: permit.own } : null);';
  const source = fs.readFileSync(entry, 'utf8');
  assert.equal(source.split(gated).length, 2, 'the run shows a handed-over request to the publication screen once');
  fs.writeFileSync(entry, source.replace(gated, 'const s = { req: shown };'));
  const { status, out } = runner(['--check', '--only', 'gate-at-entry-client'], { work: root, runnerPath });
  assert.equal(status, 1, out);
  assert.match(out, /FAIL teardown\/gate-at-entry-client/);
});
test('recording twice gives the same bytes', { skip }, (t) => {
  const work = tempDir(t, 'record');
  const sha = '0'.repeat(40);
  const first = runner(['--operation', 'teardown', '--source-sha', sha, '--out-dir', path.join(work, 'first')], { work });
  assert.equal(first.status, 0, first.out);
  const second = runner(['--operation', 'teardown', '--source-sha', sha, '--out-dir', path.join(work, 'second')], { work });
  assert.equal(second.status, 0, second.out);
  const names = fs.readdirSync(path.join(work, 'first', 'teardown')).sort();
  assert.deepEqual(names, fixtureNames().map((n) => `${n}.jsonl`));
  for (const file of names) {
    assert.ok(fs.readFileSync(path.join(work, 'first', 'teardown', file)).equals(fs.readFileSync(path.join(work, 'second', 'teardown', file))), `${file} differs between two recordings`);
  }
});

// A Linux owner stamp (host/process-owner.js ownerStamp) adds the pid namespace and the process's start, both different from run to run;
// the recording of a lock left in the run folder, and of one written as it runs, is the one a run on any other system makes.
test('a lock stamped on Linux records the text, bytes and hash of the same lock stamped elsewhere', (t) => {
  const recordOf = (stamp) => {
    const work = tempDir(t, 'linux-stamp');
    const dirs = Object.fromEntries(['run', 'temp', 'home', 'bin', 'work'].map((d) => [d, path.join(work, d)]));
    for (const d of Object.values(dirs)) fs.mkdirSync(d);
    for (const s of ['stdout', 'stderr']) { dirs[s] = path.join(work, `${s}.txt`); fs.writeFileSync(dirs[s], ''); }
    const text = JSON.stringify({ v: 1, pid: 4242, at: 1735689600000, host: 'oracle-host', ...stamp, rnd: 'workspace-take' });
    fs.writeFileSync(path.join(dirs.run, 'apply-snapshot.lock'), text);
    const events = [{ ev: 'host', pid: 4242 }, { ev: 'mark', op: 'writeFileSync', path: path.join(dirs.run, 'apply-snapshot.lock'), data: { text } }];
    return recorder.oracleLines({}, { events, dirs, azCalls: [], exit: { status: 0 } }).split('\n').slice(1).filter((l) => !/"ev":"(temp|home)-left"/.test(l)).join('\n');
  };
  const elsewhere = recordOf({ platform: 'win32' });
  assert.match(elsewhere, /"ev":"file","path":"<run>\/apply-snapshot\.lock"/);
  assert.equal(recordOf({ platform: 'linux', ns: 'pid:[4026531836]', start: '0f8e7d6c-1111-4222-8333-944455556666:4711' }), elsewhere);
});
