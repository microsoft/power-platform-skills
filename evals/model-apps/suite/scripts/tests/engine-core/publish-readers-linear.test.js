'use strict'; // @test area=engine-core layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start

// Two readers of a PublishXml body run before anything is sent, so each must stay linear in the body it reads:
//   - parameterTargets (engine/gates/publish-request.js, the gate's byte copy of host/publication-barrier.js's) found the
//     children of the root and of every list by filtering every element of the document, which is quadratic in a wide
//     ParameterXml (a 256 KB one of empty `<nodes/>` once took about 18 seconds);
//   - the trim's ENTITY_ELEMENT and DASHBOARD_ELEMENT (engine/gates/publish-trim.js, and the barrier's own) matched the
//     white space around a name with \s* on both sides of a lazy [^<]*?, which is cubic in a run of white space inside an
//     element left open.
//
// The work is counted, not timed. parameterTargets: every property read of an element the strict reader answers, through
// a counting copy of the live module. The trim: a child node runs it under V8's regular expression interpreter with its
// bytecode trace on, and the steps between two marker patterns are its regular expression work, over short runs. On every
// runtime, which expressions read a run is pinned too, each with at most one quantifier that can take white space, and a
// run that fills the publish budget is trimmed untraced; Node 20 and 22 do not print the trace in their release builds,
// so there the pins alone hold.
//
// The answers must not change: fixtures/publish-targets.base.js and fixtures/publish-trim.base.js are FROZEN ORACLES — do
// not edit. They are the readers as they were before, byte for byte; their SHA-256 are pinned below, so any edit to them
// fails. The live readers and they must answer alike for every ParameterXml in the committed route recordings and for
// generated ones with runs of white space wherever a name can hold one.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { spawn } = require('node:child_process');
const P = require('../../../../../../plugins/model-apps/engine/gates/publish-request.js');
const T = require('../../../../../../plugins/model-apps/engine/gates/publish-trim.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { recordingsDir, recordingsSkip } = require('../helpers/recordings-dir.js');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');

const TARGETS_BASE = path.join(SORTED_TESTS_DIR, 'fixtures', 'publish-targets.base.js');
const TARGETS_SHA256 = '3493e746b95729b57bb4da2982503341eafebadea9ff2c953fa557aa413cf66c';
const TRIM_BASE = path.join(SORTED_TESTS_DIR, 'fixtures', 'publish-trim.base.js');
const TRIM_SHA256 = 'e4a630145d757fe9a32a2ed227999f6e4022ca5ec9d397420007dfea092f956a';
const STRICT_XML = require.resolve('../../../../../../plugins/model-apps/engine/codec/strict-xml.js');
const GATE = require.resolve('../../../../../../plugins/model-apps/engine/gates/publish-request.js');
const TRIM = require.resolve('../../../../../../plugins/model-apps/engine/gates/publish-trim.js');
const URL_XML = 'https://contoso.crm.dynamics.com/api/data/v9.2/PublishXml';
const CAP = P.PUBLISH_TEXT_BUDGET;
const D = '55555555-5555-4555-8555-555555555555';
// The old trim expressions, as fixtures/publish-trim.base.js spells them; the barrier spelled them so too.
const OLD = { entity: /<entity>\s*([^<]*?)\s*<\/entity>/gi, dashboard: /<dashboard>\s*([^<]*?)\s*<\/dashboard>/gi };
const LINEAR = { entity: /<entity>([^<]*)<\/entity>/gi, dashboard: /<dashboard>([^<]*)<\/dashboard>/gi };

// The live parameterTargets compiled again beside its module, with the strict reader answering elements that count every
// property read; the live module and the strict reader are left as they were.
function countingTargets() {
  const real = require(STRICT_XML);
  const counter = { reads: 0 };
  const count = (e) => new Proxy(e, { get(o, k) { counter.reads += 1; return o[k]; } });
  require.cache[STRICT_XML].exports = { ...real, readXmlElements: (...a) => { const r = real.readXmlElements(...a); return r.ok ? { ...r, elements: r.elements.map(count) } : r; } };
  try {
    const filename = path.join(path.dirname(GATE), 'publish-request.counting.js');
    const m = new Module(filename, module);
    m.filename = filename;
    m.paths = Module._nodeModulePaths(path.dirname(filename));
    m._compile(fs.readFileSync(GATE, 'utf8'), filename);
    return { parameterTargets: m.exports.parameterTargets, counter };
  } finally {
    require.cache[STRICT_XML].exports = real;
  }
}

const doc = (inner) => `<importexportxml>${inner}</importexportxml>`;
const request = (xml, extra = {}) => ({ method: 'POST', url: URL_XML, headers: Object.freeze({ 'Content-Type': 'application/json', ...extra }), body: JSON.stringify({ ParameterXml: xml }) });

test('parameterTargets reads each element a bounded number of times, however wide the document', () => {
  const { parameterTargets, counter } = countingTargets();
  const reads = (xml) => { counter.reads = 0; parameterTargets(xml); return counter.reads; };
  const shapes = { 'empty containers': '<nodes/>', 'empty lists': '<entities></entities>', 'one-table lists': '<entities><entity>a</entity></entities>' };
  for (const [name, unit] of Object.entries(shapes)) {
    // Twice the elements must cost about twice the reads (a filter of every element for each list costs four times as many).
    const small = reads(doc(unit.repeat(500)));
    assert.ok(Number.isInteger(small) && small > 0, `the reads were counted: ${name}`);
    assert.ok(reads(doc(unit.repeat(1000))) <= 2 * small + 64, `${name}: the reads grow with the elements, not their square`);
  }
  // At the publish budget: the widest ParameterXml of empty containers, and of empty lists, the gate reads.
  for (const unit of ['<nodes/>', '<entities></entities>']) {
    const units = Math.floor((CAP - doc('').length) / unit.length);
    const xml = doc(unit.repeat(units));
    assert.ok(P.withinBudget(xml), 'within the budget');
    const elements = units + 1;
    const n = reads(xml);
    assert.ok(Number.isInteger(n) && n > 0 && n <= 32 * elements, `${unit}: ${elements} elements cost ${n} reads: at most 32 an element`);
  }
});

// The work of keeping the targets once each, counted apart from element reads: every scan of an array by membership
// (includes, indexOf and kin) costs its length. A list of distinct names kept in an array costs the square of the names.
function membershipWork(fn) {
  const kin = ['includes', 'indexOf', 'lastIndexOf', 'some', 'find', 'findIndex'];
  const saved = Object.fromEntries(kin.map((k) => [k, Array.prototype[k]]));
  let work = 0;
  let calls = 0;
  for (const k of kin) Array.prototype[k] = function (...a) { work += this.length; calls += 1; return saved[k].apply(this, a); };
  let answer;
  try { answer = fn(); } finally { Object.assign(Array.prototype, saved); }
  return { work, calls, answer };
}

test('parameterTargets keeps distinct targets in work that grows with them, not their square', () => {
  const wide = (n) => doc(`<entities>${Array.from({ length: n }, (_, i) => `<entity>t${i}</entity>`).join('')}</entities><dashboards><dashboard>${D}</dashboard></dashboards>`);
  const at = (n) => {
    const { work, answer } = membershipWork(() => P.parameterTargets(wide(n)));
    assert.equal(answer && answer.length, n + 1, `${n} distinct names were read`);
    assert.ok(Number.isInteger(work) && work > 0, `${n} names: the membership work was counted (got ${work})`);
    return work;
  };
  const small = at(1000);
  assert.ok(at(2000) <= 2 * small + 64, 'twice the names cost about twice the membership work');
});

// The command line's barrier keeps the held tables and dashboards a publish names as it cuts them (screenPublish) or as it
// reads a `$batch` (namedBlocked). The ambient route reads either with no budget of its own, so the names it keeps are as
// many as the app holds: kept in an array, each was looked up among all those before it — 11,000 held names in a 256 KB
// publish took about a second. The answer keeps the order they are named in.
test('the barrier keeps the held names a publish or a batch names in work that grows with them, not their square', () => {
  const API = 'https://contoso.crm.dynamics.com/api/data/v9.2';
  const xmlOf = (ns) => doc(`<entities>${ns.map((t) => `<entity>${t}</entity>`).join('')}</entities><dashboards><dashboard>${D}</dashboard></dashboards><y>z</y>`);
  const publish = (ns) => ({ method: 'POST', url: `${API}/PublishXml`, headers: {}, body: JSON.stringify({ ParameterXml: xmlOf(ns) }) });
  const batch = (ns) => ({ method: 'POST', url: `${API}/$batch`, headers: { 'content-type': 'multipart/mixed;boundary=b' },
    body: ['--b', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', `POST ${API}/PublishXml HTTP/1.1`, 'Content-Type: application/json', '', publish(ns).body, '--b--', ''].join('\r\n') });
  for (const [what, request] of [['a PublishXml', publish], ['a $batch', batch]]) {
    const at = (n) => {
      const ns = Array.from({ length: n }, (_, i) => `t${i}`);
      const barrier = createPublicationBarrier();
      barrier.hold('h', [...ns.map((table) => ({ type: 'table', table })), { type: 'dashboard', id: D }], [], 'held');
      const port = barrier.publishScreen();
      // Each name twice, so that every one is looked up again once kept.
      const { work, calls, answer } = membershipWork(() => port.screen(request([...ns, ...ns])));
      const named = [...ns, `dashboard ${D}`];
      if (request === publish) assert.deepEqual([Boolean(answer.req), answer.hit], [true, named], `${what} of ${n} held names: sent trimmed, every name cut once, in order`);
      else assert.ok(JSON.stringify(answer.answer).includes(`publishes ${named.join(', ')} was not sent`), `${what} of ${n} held names: withheld, every name once, in order`);
      assert.ok(Number.isInteger(calls) && calls >= n, `${what} of ${n} names: the barrier's array reads were seen (got ${calls})`);
      return work;
    };
    const small = at(1000);
    assert.ok(at(2000) <= 2 * small + 64, `${what}: twice the names cost about twice the membership work`);
  }
});

// A shown request whose ParameterXml lists one `kind` element whole and then one left open on a run of `n` spaces, and the
// barrier's answer with the whole one cut: the trim reads the run in both.
function openRequests(kind, n) {
  const name = kind === 'entity' ? 'account' : D;
  const open = (head) => doc(`<${kind}s>${head}<${kind}>${' '.repeat(n)}x</${kind}s>`);
  return { shown: Object.freeze(request(open(`<${kind}>${name}</${kind}>`))), now: request(open('')), name };
}
const cutHolds = (cut, kind, name) => Boolean(cut && cut[kind === 'entity' ? 'tables' : 'dashboards'].has(name));

// Runs V8's regular expression interpreter with its bytecode trace over `body` (script text that must leave its answer
// checked) between two marker patterns, in a child: answers the interpreter steps between the markers, or null when this
// runtime prints no trace. The trace is about 100 bytes a step, so it is counted as it streams rather than buffered.
function tracedSteps(body) {
  const script = `/^START_MARK\\d*$/.exec("START_MARK1");\n${body}\n/^END_MARK\\d*$/.exec("END_MARK1");`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--regexp-interpret-all', '--no-regexp-tier-up', '--trace-regexp-bytecodes', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let state = 0;
    let steps = 0;
    let carry = '';
    child.stdout.setEncoding('latin1');
    child.stdout.on('data', (chunk) => {
      const lines = (carry + chunk).split('\n');
      carry = lines.pop();
      for (const l of lines) {
        if (state === 0 && l.includes('Pattern /^START_MARK')) state = 1;
        else if (state === 1 && l.includes('Pattern /^END_MARK')) state = 2;
        else if (state === 1 && l.startsWith('pc = ')) steps += 1;
      }
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(state === 2 ? steps : null) : reject(new Error(`the counting child exited ${code}`))));
  });
}

// The trim's steps over openRequests(kind, n), its answer checked in the child.
function trimSteps(kind, n) {
  return tracedSteps([
    `const T = require(${JSON.stringify(TRIM)}); const D = ${JSON.stringify(D)}; const URL_XML = ${JSON.stringify(URL_XML)};`,
    `const doc = ${doc.toString()}; const request = ${request.toString()}; const cutHolds = ${cutHolds.toString()};`,
    `const { shown, now, name } = (${openRequests.toString()})(${JSON.stringify(kind)}, ${n}); const read = T.readRequest(now);`,
    'const cut = T.trimCut(shown, read);',
    `if (!cutHolds(cut, ${JSON.stringify(kind)}, name)) process.exit(3);`,
  ].join('\n'));
}

// A work bound holds only for work that was observed: a probe that answered no count (null, 0, not an integer) fails here
// rather than passing a `<=` comparison.
function observed(steps, what) {
  assert.ok(Number.isInteger(steps) && steps > 0, `${what}: the trace counted the trim (got ${steps})`);
  return steps;
}

const KINDS = ['entity', 'dashboard'];

// Which expressions read a run left open, pinned on every runtime: each reads the run once from each place it can start
// (one quantifier that can take white space, between literals). Every regular expression run reaches
// RegExp.prototype.exec (ECMAScript RegExpExec), so a wrapper sees them all. A short run is pinned first, so an expression
// that is not linear fails here before the budget's run is read; then the trim reads that run, untraced, and answers.
test('only expressions linear in a run of white space read one left open, up to the publish budget', () => {
  const linear = new Set([LINEAR.entity.source, LINEAR.dashboard.source, String.raw`<entities>\s*<\/entities>`, String.raw`<dashboards>\s*<\/dashboards>`,
    String.raw`<([A-Za-z_][\w.-]*)(\s[^<>]*)?>\s*<\/\1>|<[A-Za-z_][\w.-]*(\s[^<>]*)?\/>`]);
  for (const kind of KINDS) {
    const { shown, now, name } = openRequests(kind, 512);
    const run = ' '.repeat(512);
    const seen = new Set();
    const exec = RegExp.prototype.exec;
    RegExp.prototype.exec = function (s) { if (String(s).includes(run)) seen.add(this.source); return exec.call(this, s); };
    let cut;
    try { cut = T.trimCut(shown, T.readRequest(now)); } finally { RegExp.prototype.exec = exec; }
    assert.ok(cutHolds(cut, kind, name), `${kind}: the trim was read`);
    assert.deepEqual([...seen].filter((s) => !linear.has(s)), [], `${kind}: only expressions linear in the run read it`);
    assert.ok(seen.has(LINEAR[kind].source), `${kind}: the trim read the run`);
    // At the publish budget: the longest run a shown body within it holds.
    const cap = CAP - openRequests(kind, 0).shown.body.length;
    const at = openRequests(kind, cap);
    assert.ok(P.withinBudget(at.shown.body) && !P.withinBudget(openRequests(kind, cap + 1).shown.body), `${kind}: a run of ${cap} fills the budget`);
    assert.ok(cutHolds(T.trimCut(at.shown, T.readRequest(at.now)), kind, at.name), `${kind}: a run of ${cap} is trimmed`);
  }
});

// Counted where this runtime prints the trace. Twice the run must cost less than twice the steps (a cubic match costs
// eight times as many); the runs stay short, so a cubic expression put back fails in milliseconds rather than streaming
// gigabytes of trace.
test('a run of white space inside an open element costs the trim regular expression work linear in the run', async (t) => {
  if (await tracedSteps('0;') === null) {
    t.skip('this runtime prints no regular expression trace: the expressions are pinned above');
    return;
  }
  for (const kind of KINDS) {
    const small = observed(await trimSteps(kind, 40), `${kind}: a run of 40`);
    assert.ok(observed(await trimSteps(kind, 80), `${kind}: a run of 80`) <= 2 * small, `${kind}: the steps grow with the run, not its cube`);
  }
});

// A frozen reader requires the plugin's modules by the relative paths it had when it sat in the plugin's scripts/tests/fixtures/,
// and it may not be edited (its hash is pinned). The suite now lives outside the plugin (evals/model-apps/suite), so the reader is
// compiled under the name it had there, where those relative paths still reach the plugin's engine/.
function loadFrozen(file) {
  const filename = path.join(PLUGIN_ROOT, 'scripts', 'tests', 'fixtures', path.basename(file));
  const m = new Module(filename, module);
  m.filename = filename;
  m.paths = Module._nodeModulePaths(path.dirname(filename));
  m._compile(fs.readFileSync(file, 'utf8'), filename);
  return m.exports;
}

test('the frozen readers are the ones pinned', () => {
  const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), 'utf8').digest('hex');
  assert.equal(sha(TARGETS_BASE), TARGETS_SHA256);
  assert.equal(sha(TRIM_BASE), TRIM_SHA256);
});

test('the live readers answer as the frozen ones for every recorded ParameterXml and for runs of white space anywhere', { skip: recordingsSkip('route-oracle') }, () => {
  const OLD_TARGETS = loadFrozen(TARGETS_BASE);
  const OLD_TRIM = loadFrozen(TRIM_BASE);
  const port = createPublicationBarrier().publishScreen();
  const corpus = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.jsonl')) {
        for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
          if (!line.includes('"ev":"send"') || !line.includes('ParameterXml')) continue;
          const r = JSON.parse(line);
          if (!r.body || typeof r.body.text !== 'string') continue;
          corpus.push([`${e.name}#${r.op}#${r.call}`, JSON.parse(r.body.text).ParameterXml]);
        }
      }
    }
  };
  walk(recordingsDir('route-oracle'));
  assert.ok(corpus.length >= 60, `the recordings hold the publishes the build, verify and teardown routes send (found ${corpus.length})`);
  assert.ok(corpus.some(([, x]) => /<entity>/.test(x)), 'the recordings publish tables');
  // Runs inside an element left open stay at 100: the frozen trim is cubic there. A 64 KB run sits where it is linear.
  const runs = ['', ' ', '\t', '\r\n', '\n \t', '\v\f', '\u00a0', '\u2028', '\u2029', '\ufeff', '\u3000 \t', ' '.repeat(100)];
  for (const ws of runs) {
    const label = JSON.stringify(ws.length > 8 ? `${ws.length} spaces` : ws);
    corpus.push([`entity padded ${label}`, doc(`<entities><entity>${ws}Account${ws}</entity><entity>contact</entity></entities>`)],
      [`entity inner ${label}`, doc(`<entities><entity>con${ws}tact</entity></entities>`)],
      [`entity of only ${label}`, doc(`<entities><entity>${ws}</entity><entity>account</entity></entities>`)],
      [`entity left open ${label}`, doc(`<entities><entity>account</entity><entity>${ws}x${ws}</entities>`)],
      [`dashboard padded ${label}`, doc(`<dashboards><dashboard>${ws}{${D.toUpperCase()}}${ws}</dashboard></dashboards>`)],
      [`dashboard left open ${label}`, doc(`<dashboards><dashboard>${ws}${D}${ws}</dashboards>`)],
      [`around elements ${label}`, `${ws}${doc(`${ws}<entities>${ws}<entity>account</entity>${ws}</entities>${ws}<nodes/>${ws}`)}${ws}`],
      [`list of only ${label}`, doc(`<entities>${ws}</entities><dashboards>${ws}</dashboards><entities><entity>a</entity></entities>`)]);
  }
  const limit = ' '.repeat(65536);
  corpus.push(['64 KB run leading a name', doc(`<entities><entity>${limit}account</entity><entity>contact</entity></entities>`)],
    ['64 KB run around the lists', doc(`${limit}<entities><entity>account</entity></entities>${limit}<nodes/>`)],
    ['wide: 2000 empty containers', doc('<nodes/>'.repeat(2000))],
    ['wide: 1000 one-table lists', doc('<entities><entity>account</entity></entities>'.repeat(1000))],
    ['wide: 1000 tables in one list, repeated', doc(`<entities>${'<entity>a</entity><entity>B</entity>'.repeat(500)}</entities>`)],
    ['wide: 2000 distinct tables', doc(`<entities>${Array.from({ length: 2000 }, (_, i) => `<entity>t${i}</entity>`).join('')}</entities>`)],
    ['uppercase', doc(`<ENTITIES><ENTITY>ACCOUNT</ENTITY></ENTITIES><Dashboards><Dashboard>${D}</Dashboard></Dashboards>`)],
    ['both lists and a container', doc(`<entities>\n <entity> account </entity></entities><dashboards><dashboard>${D}</dashboard></dashboards><nodes/>`)],
    ['empty', ''], ['root only', '<importexportxml/>'], ['root paired and empty', doc('')], ['no markup', 'account'],
    ['a spaced tag', doc('<entities><entity >account</entity></entities>')], ['an empty leaf', doc('<entities><entity/></entities>')],
    ['a nested leaf', doc('<entities><entity><entity>a</entity></entity></entities>')], ['too deep', doc('<a><b><c><d/></c></b></a>')],
    ['a comment', doc('<entities><entity>a<!-- -->b</entity></entities>')], ['CDATA', doc('<entities><entity><![CDATA[a]]></entity></entities>')],
    ['a reference', doc('<entities><entity>a&amp;b</entity></entities>')], ['an attribute', doc('<entities a="1"><entity>a</entity></entities>')],
    ['a prefix', doc('<x:entities><entity>a</entity></x:entities>')], ['a leaf under the root', doc('<entity>a</entity>')],
    ['a leaf in the other list', doc('<dashboards><entity>a</entity></dashboards>')], ['another container', doc('<appmodules><appmodule>x</appmodule></appmodules>')],
    ['mismatched', '<importexportxml><entities><entity>a</entities></entity></importexportxml>'], ['text after', `${doc('')}x`],
    ['a declaration', `<?xml version="1.0"?>${doc('')}`], ['two roots', `${doc('')}${doc('')}`], ['other root', '<x><entities><entity>a</entity></entities></x>'],
    ['duplicates', doc('<entities><entity>a</entity><entity> A </entity></entities><dashboards><dashboard>{ab}</dashboard><dashboard>AB</dashboard></dashboards>')]);

  let trims = 0;
  for (const [name, xml] of corpus) {
    assert.deepEqual(P.parameterTargets(xml), OLD_TARGETS.parameterTargets(xml), `targets: ${name}`);
    assert.deepEqual(port.targets(request(xml)), OLD_TARGETS.parameterTargets(xml), `the barrier's targets: ${name}`);
    // The match spans are the old ones; each name is the old one before the white space around it is cut, which every
    // reader of a name does first (publish-trim nameKey; the barrier's tableKey and dashboardKey).
    for (const kind of ['entity', 'dashboard']) {
      const was = Array.from(xml.matchAll(OLD[kind]), (m) => [m.index, m[0], m[1]]);
      assert.deepEqual(Array.from(xml.matchAll(LINEAR[kind]), (m) => [m.index, m[0], m[1].trim()]), was, `${kind} elements: ${name}`);
    }
    const shown = Object.freeze(request(xml, { 'Content-Length': '1' }));
    const names = (re) => Array.from(xml.matchAll(re), (m) => m[1].trim().toLowerCase());
    const tables = names(OLD.entity);
    const dashboards = names(OLD.dashboard);
    const cuts = [{ tables: new Set(), dashboards: new Set() }, { tables: new Set(tables), dashboards: new Set(dashboards) },
      ...tables.slice(0, 3).map((t) => ({ tables: new Set([t]), dashboards: new Set() })), ...dashboards.slice(0, 3).map((d) => ({ tables: new Set(), dashboards: new Set([d]) }))];
    for (const cut of cuts) {
      const built = OLD_TRIM.applyTrim(shown, cut);
      assert.deepEqual(T.applyTrim(shown, cut), built, `applyTrim: ${name}`);
      for (const now of [built, built && { ...built, body: built.body.replace('</importexportxml>', ' </importexportxml>') }, { ...shown }]) {
        if (!now) continue;
        const was = OLD_TRIM.trimCut(shown, OLD_TRIM.readRequest(now));
        assert.deepEqual(T.trimCut(shown, T.readRequest(now)), was, `trimCut: ${name}`);
        if (was) trims += 1;
      }
    }
  }
  assert.ok(trims >= 60, `the corpus exercised the trim (${trims})`);
});
