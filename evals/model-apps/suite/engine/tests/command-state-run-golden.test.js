'use strict'; // @test area=features layer=recorded kind=golden
// What the command-state run decides and sends must not change by a byte. Its `apply` WRITES command rows (the hidden / disabled state of a
// button) in a maker's environment, so every request it hands its client is pinned — method, url, body and headers, in order — for a dry
// run's plan and for every step of an apply, and so is every decision: an approval missing or no longer matching the row, a row changed after
// it was read, a write refused, unanswered or answered without the flags, a row that drifts after its write or by the end, a publication not
// seen, a retry with the same observer. Every case of helpers/command-state-run-cases.js gives the answer recorded in
// fixtures/command-state-run.json, which was captured from scripts/host/command-state-run.js over scripts/lib/command-state-transport.js
// before either moved (the helper's 'lib' mode: neither module was handed a port). The transport's library binding is gone; the run's
// stays, for the build's callers that hand it no url port.
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runCommandStateRunCases, PARSED_TEXTS } = require('./helpers/command-state-run-cases.js');
const { createHostedRealm } = require('./helpers/hosted-realm.js');

const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'command-state-run.json'), 'utf8'));

test('the recording covers a plan, a complete apply, and every refusal and unknown outcome of a row write', () => {
  const codes = new Set(recorded.cases.flatMap((c) => c.steps.map((s) => s.error && s.error.code)).filter(Boolean));
  for (const code of Object.values(recorded.vocabulary.CODES).filter((c) => !/phase-unsupported|publish-required|keyed-unsupported|legacy-create-conflict/.test(c))) {
    assert.ok(codes.has(code), `a case stops with ${code}`);
  }
  const outcomes = new Set(recorded.cases.flatMap((c) => c.result.rows.map((r) => r.outcome)));
  for (const outcome of recorded.vocabulary.ROW_OUTCOMES) assert.ok(outcomes.has(outcome), `a row ends ${outcome}`);
  const patches = recorded.cases.flatMap((c) => c.steps.flatMap((s) => s.sent.filter((r) => Array.isArray(r))));
  assert.ok(patches.length > 20 && patches.every(([method, , , options]) => method === 'PATCH' && /^W\/"\d+"$/.test(options.headers['If-Match'])), 'every write is a conditional PATCH');
  assert.ok(recorded.cases.every((c) => c.unexpected.length === 0), 'the in-memory org answered every request');
  const idle = recorded.cases.find((c) => c.name === 'apply where every row is already as declared');
  assert.ok(idle && idle.steps.length === 4 && idle.steps.every((s) => !s.error && s.sent.every((r) => typeof r === 'string')), 'an apply with nothing to change completes and sends only reads');
  assert.ok(idle.result.rows.every((r) => r.outcome === 'unchanged'));
});

// The url port the engine is handed below answers from a table made here, with Node's parser, of every text the cases hand it: an
// in-memory url port, so the bare realm needs no parser of its own and the run's approval keys are decided by the facts alone.
const urlTableText = () => {
  const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
  return JSON.stringify(Object.fromEntries(PARSED_TEXTS.map((text) => [text, nodeUrlFacts(text)])));
};
// An answer made with a url port also lists each text the port was asked that the table lacks: none may be, or a key was decided by a miss.
const withTable = (text) => {
  const { asked, ...answer } = JSON.parse(text);
  assert.deepEqual(asked, [], 'the url port was asked only texts the table holds');
  return answer;
};

test('engine/features/commands/command-state-run.js over a url port and the engine transport gives every case the recorded answer', async () => {
  const run = require('../../../../../plugins/model-apps/engine/features/commands/command-state-run.js');
  const transport = require('../../../../../plugins/model-apps/engine/features/commands/command-state-transport.js');
  assert.deepEqual(withTable(await runCommandStateRunCases(run, transport, 'engine', urlTableText())), recorded);
});

test('the library binds the engine run to Node\'s parser and re-exports every other value of it, in the same order', async () => {
  const engine = require('../../../../../plugins/model-apps/engine/features/commands/command-state-run.js');
  const lib = require('../../../../../plugins/model-apps/scripts/host/command-state-run.js');
  assert.deepEqual(Object.keys(lib), Object.keys(engine));
  for (const name of Object.keys(engine).filter((n) => n !== 'createCommandStateRun')) assert.equal(lib[name], engine[name], name);
  assert.equal(lib.createCommandStateRun.length, 1, 'its callers keep the one-argument factory');
  assert.deepEqual(withTable(await runCommandStateRunCases(lib, require('../../../../../plugins/model-apps/engine/features/commands/command-state-transport.js'), 'lib-run', urlTableText())), recorded);
});

// Node learns a CommonJS module's named exports by reading its source, not by running it, so an ES-module importer of the old path
// (`import { createCommandStateRun } from '…/scripts/host/command-state-run.js'`) finds only the names the binding writes out as plain
// identifiers. The list is what the same import found in the released module before it moved.
test('an ES-module importer of the library path finds every named export it found before the move', async () => {
  const { pathToFileURL } = require('node:url');
  const namespace = await import(pathToFileURL(path.join(PLUGIN_ROOT, 'scripts', 'host', 'command-state-run.js')).href);
  assert.deepEqual(Object.keys(namespace).filter((k) => k !== 'default' && k !== 'module.exports').sort(), [
    'CODES', 'DRIFT_BEFORE', 'KIND_WHOLE', 'READ_PHASES', 'REMEDY', 'ROW_MESSAGES', 'ROW_OUTCOMES', 'ROW_PHRASES', 'checkRowRecord', 'commandStateHalt',
    'commandStateMode', 'commandStateSpecHalt', 'createCommandStatePublicationObserver', 'createCommandStateRowStore', 'createCommandStateRun',
    'renderRowHistory', 'rowKind',
  ]);
  const lib = require('../../../../../plugins/model-apps/scripts/host/command-state-run.js');
  for (const name of Object.keys(lib)) assert.equal(namespace[name], lib[name], name);
});

test('on the hosting worker\'s bare V8 the engine run gives every case the recorded answer and reaches for nothing', async () => {
  const hosted = createHostedRealm({
    entries: { run: 'features/commands/command-state-run.js', transport: 'features/commands/command-state-transport.js' },
    helpers: { cases: 'command-state-run-cases.js' },
  });
  assert.deepEqual(withTable(await hosted.helpers.cases.runCommandStateRunCases(hosted.engine.run, hosted.engine.transport, 'engine', urlTableText())), recorded);
  assert.deepEqual(hosted.trespass(), [], 'the run reads nothing the hosting worker lacks');
});

test('a host that hands the engine run no url port is refused by name, before the options are read or the transport is asked anything', () => {
  const { createCommandStateRun } = require('../../../../../plugins/model-apps/engine/features/commands/command-state-run.js');
  const asked = [];
  const transport = new Proxy({}, { get(_, name) { asked.push(`transport.${String(name)}`); return async () => ({}); } });
  const options = new Proxy({ transport, origin: 'https://contoso.crm.dynamics.com' }, { get(target, name) { asked.push(`options.${String(name)}`); return target[name]; } });
  for (const ports of [undefined, null, {}, { url: null }, { url: {} }, { url: { parse: 'x' } }, { get url() { throw new Error('no'); } }]) {
    assert.throws(() => createCommandStateRun(options, ports), { name: 'TypeError', code: 'PORT_MISSING', ports: ['url.parse'],
      message: 'createCommandStateRun: the host must supply url.parse' });
  }
  assert.deepEqual(asked, []);
});

// The run reads the environment's origin once, when it is made, and every approval key it decides after that — the plan's, and each row's
// own step's just before its write — is hashed from that one canonical origin: the host's parser is never asked again mid-apply, so a parser
// that stops answering between two approved writes cannot make the second look stale (one row written, the other refused).
test('a run asks the url port for its origin once, so a parser that stops answering mid-apply does not refuse the next approved row', async () => {
  const { memoryOrg, commandRow } = require('./helpers/command-state-run-cases.js');
  const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
  const { createCommandStateRun, createCommandStatePublicationObserver } = require('../../../../../plugins/model-apps/engine/features/commands/command-state-run.js');
  const { createCommandStateTransport } = require('../../../../../plugins/model-apps/engine/features/commands/command-state-transport.js');
  const origin = 'https://contoso.crm.dynamics.com';
  const [T1, MD1, R1, R2] = ['new_ticket', '44444444-4444-4444-8444-444444444444', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'];
  const spec = {
    minimumPluginVersion: '2.24.0', app: { name: 'Support', uniqueName: 'contoso_Support' }, entities: [{ schemaName: T1 }],
    commandStates: [R1, R2].map((rowId) => ({ entity: T1, location: 'MainTab', scope: 'table', rowId, hidden: true })),
  };
  let withdrawn = false;
  const org = memoryOrg({ rows: [commandRow(R1, T1, MD1), commandRow(R2, T1, MD1)], afterPatch: async () => { withdrawn = true; } });
  const transport = createCommandStateTransport({ client: org.client, apiUrl: (p) => `${origin}/api/data/v9.0${p}` }, { url: { parse: nodeUrlFacts } });
  const planned = await createCommandStateRun({ spec, transport, origin }, { url: { parse: nodeUrlFacts } }).plan();
  const approvals = { rows: new Set(planned.rows.map((r) => r.approval)), tables: new Set(planned.tables.map((t) => t.token)) };
  assert.equal(approvals.rows.size, 2);
  const asked = [];
  const parse = (text) => { asked.push(text); return withdrawn ? null : nodeUrlFacts(text); };
  const observer = createCommandStatePublicationObserver();
  const run = createCommandStateRun({ spec, transport, origin, approvals, observer }, { url: { parse } });
  org.sent.length = 0;
  for (const step of ['preflight', 'recheckAll', 'applyRows']) await run[step]();
  observer.observePlain([...new Set(run.requiredTables())], { ok: true });
  await run.assertComplete();
  assert.deepEqual(org.sent.filter(Array.isArray).map(([method, url]) => `${method} ${url}`), [R1, R2].map((id) => `PATCH ~/appactions(${id})`));
  assert.deepEqual(run.result().rows.map((r) => r.outcome), ['acknowledged', 'acknowledged']);
  assert.deepEqual(asked, [origin], 'the origin is parsed once, when the run is made');
});

test('a run whose origin the url port cannot read is refused by name before any request', async () => {
  const { memoryOrg, commandRow } = require('./helpers/command-state-run-cases.js');
  const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
  const { createCommandStateRun, CODES } = require('../../../../../plugins/model-apps/engine/features/commands/command-state-run.js');
  const { createCommandStateTransport } = require('../../../../../plugins/model-apps/engine/features/commands/command-state-transport.js');
  const origin = 'https://contoso.crm.dynamics.com';
  const R1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const spec = {
    minimumPluginVersion: '2.24.0', app: { name: 'Support', uniqueName: 'contoso_Support' }, entities: [{ schemaName: 'new_ticket' }],
    commandStates: [{ entity: 'new_ticket', location: 'MainTab', scope: 'table', rowId: R1, hidden: true }],
  };
  for (const parse of [() => null, () => { throw new Error('no parser'); }]) {
    const org = memoryOrg({ rows: [commandRow(R1, 'new_ticket', '44444444-4444-4444-8444-444444444444')] });
    const transport = createCommandStateTransport({ client: org.client, apiUrl: (p) => `${origin}/api/data/v9.0${p}` }, { url: { parse: nodeUrlFacts } });
    const run = createCommandStateRun({ spec, transport, origin, approvals: { rows: new Set(), tables: new Set() } }, { url: { parse } });
    for (const step of ['plan', 'preflight']) {
      await assert.rejects(run[step](), { code: CODES.transport, message: /commandStates: the environment's https origin is not known/ }, step);
    }
    assert.deepEqual(org.sent, [], 'nothing was sent');
  }
});