'use strict'; // @test area=gates layer=root kind=behaviour
// The dispatch token a workflow effect's send is marked with, as each build route mints it, and why its spelling is not cosmetic.
// The managed binding store charges every write's positive serialized growth to the sending attempt's completion reservation and
// never refunds a later shrink (managed-bindings.js mutate), and admits the next obligation only if the file, every pending
// attempt's unused reservation and the shared reserve fit. A token four bytes shorter on two charged growths leaves eight more
// bytes held after the token is cleared, so the engine route must mint what today's route mints — a lowercase version-4 UUID —
// for the store to decide the next obligation the same way. A token already written in the older 32-hex spelling stays valid
// as written: it is opaque, never rewritten, and still fences its own dispatch.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { witness } = require('../helpers/build-root-witness.js');
const { createBuildHostForTest } = require('../../../engine/tests/helpers/build-host-for-test.js');
const { makers: { workflow } } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { createWorkflowWire, ORIGIN } = require('../helpers/workflow-wire.js');
const { wireAnswer, end, RUNS } = require('../helpers/workflow-port-settle.js');
const { sdkOver } = require('../helpers/managed-wire.js');
const { D_KIT } = require('../helpers/gate-pairs-dispatch.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const org = require('../helpers/route-oracle-org.js');
const { DECLARED_FEATURES } = require('../../../../../../plugins/model-apps/engine/contract/declared-features.js');
const { CODES, MAX_BYTES } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { uuidV4FromBytes } = require('../../../../../../plugins/model-apps/engine/ports/entropy.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createDeferredWorkflowGate } = require('../../../../../../plugins/model-apps/scripts/host/deferred-workflow-gate.js');
const { runSdkBuild, openBuildBindingGroups, createEngineEntry } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { configuration, leaseCreates } = require('../helpers/plain-configuration-lease.js');

// The business rule, its table and the app of the route oracle's build scenarios (fixtures/route-oracle/build/scenarios.js), so
// the reservation measured here is the one that recording's refused activation measures.
const RULE_TABLE = {
  schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: [
    { schemaName: 'contoso_status', displayName: 'Status', type: 'Choice', options: ['Open', 'Closed'] },
    { schemaName: 'contoso_notes', displayName: 'Notes', type: 'Memo' },
  ],
};
const RULE = {
  entity: 'contoso_project', name: 'Hide notes when closed', reconcile: 'declared',
  conditions: [{ key: 'closed', field: 'contoso_status', operator: 'Equals', value: '100000001', dataType: 'Picklist' }],
  actions: [{ key: 'hide-notes', type: 'SetVisibility', field: 'contoso_notes', visible: false }],
};
const SPEC = org.spec({ minimumPluginVersion: '2.21.0', entities: [RULE_TABLE], businessRules: [RULE] });
// The next obligation: a declared process flow, admitted (prepareAttempt) before anything of it is sent.
const FLOW = {
  name: 'Project process', entity: 'contoso_project', reconcile: 'declared',
  stages: [{ key: 'triage', name: 'Triage', steps: [{ key: 'status', name: 'Status', field: 'contoso_status', required: true }] }],
};
const AS = Object.freeze({
  rule: Object.freeze({ spec: SPEC, features: ['rules'], phases: ['business-rules'] }),
  bpf: Object.freeze({ spec: { ...SPEC, businessProcessFlows: [FLOW] }, features: ['bpf'], phases: ['business-process-flows'] }),
});
const NO_PAGES = Object.freeze({ dispose: async () => ({}) });

async function declared(as, fn) {
  const was = as.features.map((f) => DECLARED_FEATURES[f]);
  for (const f of as.features) DECLARED_FEATURES[f] = true;
  try { return await fn(); } finally { as.features.forEach((f, i) => { DECLARED_FEATURES[f] = was[i]; }); }
}

// The engine route: the build lease's root, its workflow port and its bound runners, the real managed-feature contract as the
// terminal part, over `wire`. Its entropy port answers zero bytes, so every token it mints is the same value, unless `entropy` is
// given: the host the witness composes is then handed write-root parts whose transport carries that port.
async function engineRun(as, { wire, dir, entropy = null }) {
  const barrier = createPublicationBarrier();
  const factory = entropy && ((parts) => createBuildHostForTest({ ...parts, writeRoot: (input) => { const made = parts.writeRoot(input); return { ...made, transport: { ...made.transport, entropy } }; } }));
  const w = await witness({ makers: { workflow }, workflow: 'deferred', terminal: RUNS, serverAnswer: wireAnswer(wire), writeRootExtra: { barrier, dispatch: D_KIT }, ...(factory ? { factory } : {}) });
  try {
    return await w.built.withAttempt('attempt', async (lease) => {
      const groups = openBuildBindingGroups(as.spec, { apply: true, env: ORIGIN, workspaceDir: dir, appDir: dir, barrier });
      w.built.latchBindingGroups(groups);
      const at = w.counts.sealed.at(-1);
      const root = at.ops.workflow;
      const port = Object.freeze({ effect: (record, work) => root.effect(record, work), bindStore: (...given) => root.bindStore(...given) });
      const pair = createEngineEntry();
      const sealed = pair.seal(Object.freeze({ configuration, workflow: port }), { state: () => 'ready', sdk: lease.sdk, provisionSdk: lease.provisionSdk, creates: leaseCreates, bound: at.ref.bound });
      try {
        return { out: await declared(as, () => pair.run(as.spec, {
          apply: true, publish: false, workspaceDir: dir, appDir: dir, env: w.server.origin, bindingGroups: groups, phases: as.phases, genpage: NO_PAGES, warn: () => {},
        }, sealed)) };
      } catch (err) { return { err }; }
    });
  } finally { await end(w); }
}

// Today's route over the same declarations, wire and workspace.
async function todayRun(as, { wire, dir }) {
  const barrier = createPublicationBarrier();
  const sendObserver = createAttemptSendObserver();
  const workflowEffectGate = createDeferredWorkflowGate();
  const { sdk } = await sdkOver(wire, { barrier, observer: sendObserver, workflowEffectGate });
  const opts = { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {}, phases: as.phases, publicationBarrier: barrier, sendObserver, workflowEffectGate };
  try { return { out: await declared(as, () => runSdkBuild(as.spec, opts)) }; } catch (err) { return { err }; }
}
const ROUTES = Object.freeze({ today: todayRun, engine: engineRun });

const openStore = (dir) => openBuildBindingGroups(SPEC, { apply: true, env: ORIGIN, workspaceDir: dir, appDir: dir, barrier: createPublicationBarrier() }).store;
const storeFileOf = (dir) => openStore(dir).file;
const read = (file) => fs.readFileSync(file, 'utf8');
const stopOf = (r) => { const out = []; for (let e = r.err || (r.out && r.out.error), n = 0; e && n < 10; e = e.cause, n += 1) out.push(`${e.code || ''} ${e.message || ''}`); return out.join(' | '); };
const sends = (wire, from = 0) => wire.lines(from).filter((l) => !l.startsWith('GET '));
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const isActivation = (e) => e.method === 'PATCH' && e.body && e.body.statecode === 1;
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const tokensIn = (text) => JSON.parse(text).workflowEffects.map((e) => e.dispatchToken).filter((t) => t !== null);
const usedOf = (text) => JSON.parse(text).attempts[0].completionReserve.used;
// A store text with every GUID (the store's own random tokens and generations, a route's dispatch tokens, the rows' derived ids)
// written as zeros of the same length: what is left is the shape and the size, which both routes must share. A token of any
// other spelling is left as it is.
const shapeOf = (text) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (g) => g.replace(/[0-9a-f]/g, '0'));

// Every text the store renames into place while `fn` runs (writeFileAtomic: a temporary file renamed over the store).
async function writesDuring(file, fn) {
  const texts = [];
  const real = fs.renameSync;
  fs.renameSync = function tapped(from, to) {
    if (path.resolve(String(to)) === path.resolve(file)) texts.push(read(from));
    return real.apply(this, arguments);
  };
  try { return { result: await fn(), texts }; } finally { fs.renameSync = real; }
}

// A workspace holding `text` as its store, over a wire holding `rows`.
function workspaceWith(text, rows) {
  const wire = createWorkflowWire();
  for (const [id, row] of rows) wire.rows.set(id, JSON.parse(JSON.stringify(row)));
  const dir = makeTempDir('wf-token-at-');
  const file = storeFileOf(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return { wire, dir, file };
}
const rowsOf = (wire) => JSON.parse(JSON.stringify([...wire.rows]));

// ----- The refused pair: the rule is created Draft, a maker saves it between the build's read and its activation, and the
// conditional activation is answered 412 (the route oracle's `workflow-rule-activation-refused`). The create's dispatch and the
// activation's are both charged to the attempt's reservation; the 412 then clears the activation's token.
const refused = {};
async function refusedPair(route) {
  if (!refused[route]) {
    refused[route] = (async () => {
      const wire = createWorkflowWire();
      const dir = makeTempDir('wf-token-refused-');
      wire.advance((e) => e.method === 'PATCH' && /^workflows\(/i.test(e.path));
      const { result, texts } = await writesDuring(storeFileOf(dir), () => ROUTES[route](AS.rule, { wire, dir }));
      return { result, texts, rows: rowsOf(wire) };
    })();
  }
  return refused[route];
}

test('the refused activation: every store write is the same on both routes, each dispatch token a lowercase version-4 UUID, and the reservation ends at 1875 bytes used on both', async () => {
  const today = await refusedPair('today');
  const engine = await refusedPair('engine');
  for (const r of [today, engine]) {
    assert.match(stopOf(r.result), /^create-completion-required .*changed on the server .*so it was not activated.*HTTP 412/);
    assert.ok(r.texts.length >= 2, `${r.texts.length} store writes`);
  }
  assert.deepEqual(engine.texts.map((t) => Buffer.byteLength(t)), today.texts.map((t) => Buffer.byteLength(t)), 'every write is the same size on both routes');
  assert.deepEqual(engine.texts.map(usedOf), today.texts.map(usedOf), 'every write charges the reservation the same');
  engine.texts.forEach((text, i) => assert.equal(shapeOf(text), shapeOf(today.texts[i]), `store write ${i + 1} is the same on both routes`));
  for (const [route, r] of Object.entries({ today, engine })) {
    const minted = r.texts.flatMap(tokensIn);
    assert.ok(minted.length >= 2, `${route}: the create's and the activation's dispatches were marked`);
    for (const token of minted) assert.match(token, V4, `${route}: a dispatch token is a lowercase version-4 UUID`);
    assert.equal(usedOf(r.texts.at(-1)), 1875, `${route}: the reservation used`);
    const state = JSON.parse(r.texts.at(-1)).workflowEffects.find((e) => e.effect === 'state');
    assert.deepEqual([state.state, state.dispatchToken], ['definitely-unsent', null], `${route}: the 412 cleared the activation's token`);
  }
});

// ----- The next obligation after the refused pair. A committed form group of the same app carries the padding (its declared
// description), so the file is filled to exactly what the next admission may use. The padding is found from the store's own
// refusal on today's route (its message names the file, the bytes held for pending attempts and the shared reserve), never by
// recomputing the store's budget here; the same padding then seeds both routes.
const FILLER_KEY = 'contoso_project/filler';
const FILLER_FORM = '33333333-3333-4333-8333-333333333333';
const TABLE = { type: 'table', table: 'contoso_project' };
const H = (c) => c.repeat(64);
function addFiller(store) {
  const token = store.prepareAttempt({ family: 'form', key: FILLER_KEY, baseGeneration: null, root: { kind: 'form', key: FILLER_KEY, id: FILLER_FORM }, knownScopes: [TABLE], declarationSha256: H('e'), publication: { scope: TABLE, state: 'owed' } });
  store.markSending(token, { proofVersion: 1, proofSchema: 'form-v1', rootId: FILLER_FORM, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
  store.noteSaved(token, { proof: { savedSha256: H('1') }, acknowledgedRoot: true });
  const { environmentFingerprint } = store.snapshot().envelope;
  store.commitGroup({
    token, baseGeneration: null,
    records: [{ formatVersion: 1, appUniqueName: SPEC.app.uniqueName, environmentFingerprint, kind: 'form', key: FILLER_KEY, id: FILLER_FORM, intentSha256: H('a'), origin: 'created' }],
    proof: { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: H('4') },
    consumerState: { declaration: { name: 'Filler', description: '' }, children: {}, proofSchema: 'form-v1' },
    publication: { scope: TABLE, state: 'not-needed', desiredSha256: null, dispatchToken: null },
  });
  // Pending attempts of the same app, prepared and never sent, each holding the completion reservation the store keeps free for it.
  // They take most of the budget, so the padding (and the file every run reads and rewrites at each store write) stays under a
  // megabyte instead of filling the whole budget, which cost each admitted build tens of seconds. They name no scope, so they
  // withhold no publish (a scoped one would be reported as withheld on today's route only). The boundary is decided as before, by the
  // store's own sum of the file, every pending reservation (the rule attempt's included) and the shared reserve.
  RESERVES.forEach((completionBytes, i) => {
    const key = `contoso_project/reserve-${i}`;
    const id = `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`;
    store.prepareAttempt({ family: 'form', key, baseGeneration: null, root: { kind: 'form', key, id }, knownScopes: [], declarationSha256: H(String(i)), completionBytes });
  });
}
const RESERVES = [8, 8, 8, 3].map((mib) => mib * (1 << 20));
// The store as the store itself writes it (JSON indented by two, one newline), with the filler's description `padding` spaces long (no letter
// run, which a writer could take for the test wire's fake access token and redact) and the rule attempt's `used` moved by `nudge`.
function rewrite(file, { padding, nudge = 0 }) {
  const data = JSON.parse(read(file));
  data.groups.find((g) => g.key === FILLER_KEY).consumerState.declaration.description = ' '.repeat(padding);
  data.attempts.find((a) => a.family === 'rule').completionReserve.used += nudge;
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}
// One run of the process flow over the route's refused pair, the store padded.
async function obligation(route, seed) {
  const pair = await refusedPair(route);
  const at = workspaceWith(pair.texts.at(-1), pair.rows);
  addFiller(openStore(at.dir));
  rewrite(at.file, seed);
  const before = read(at.file);
  const mark = at.wire.log.length;
  const r = await ROUTES[route](AS.bpf, at);
  const stop = stopOf(r);
  return { stop, full: stop.includes(CODES.storeFull), sent: sends(at.wire, mark), unchanged: read(at.file) === before };
}
const FULL = /would be (\d+) bytes with (\d+) more held for the completion of pending attempts and (\d+) kept free/;

test('the next obligation after the refused activation is decided by the real store the same way on both routes: admitted at the exact fit, refused one byte over with nothing written or sent', async () => {
  const probe = 1 << 20;
  const over = await obligation('today', { padding: probe });
  const [, bytes, held, shared] = (FULL.exec(over.stop) || []).map(Number);
  assert.ok(bytes && held && shared, `the probe is refused by the store: ${over.stop}`);
  const exact = probe - (bytes + held + shared - MAX_BYTES);
  const decisions = {};
  for (const route of Object.keys(ROUTES)) {
    decisions[route] = { fit: await obligation(route, { padding: exact }), over: await obligation(route, { padding: exact + 1 }) };
    const { fit, over: past } = decisions[route];
    assert.ok(!fit.full, `${route}: the exact fit is admitted: ${fit.stop}`);
    assert.ok(fit.sent.some((l) => l.startsWith('POST workflows')), `${route}: and the flow is sent: ${fit.stop} ${fit.sent}`);
    assert.ok(past.full, `${route}: one byte over is refused by the store: ${past.stop}`);
    assert.match(past.stop, new RegExp(`would be \\d+ bytes with ${held} more held`), `${route}: with what the probe measured held`);
    assert.deepEqual(past.sent, [], `${route}: nothing is sent`);
    assert.ok(past.unchanged, `${route}: nothing is written`);
  }
  assert.deepEqual(decisions.engine, decisions.today, 'both routes decide, send and refuse alike');
  // One byte of `used` moves the boundary by one byte, so the exact comparison above is a sharp one.
  const tighter = await obligation('engine', { padding: exact, nudge: -1 });
  assert.ok(tighter.full && tighter.unchanged && tighter.sent.length === 0, `one byte less used refuses the exact fit: ${tighter.stop}`);
  const looser = await obligation('engine', { padding: exact + 1, nudge: 1 });
  assert.ok(!looser.full, `one byte more used admits one byte over: ${looser.stop}`);
});

// ----- An outstanding dispatch: the activation reaches the wire and its answer is lost, so the store holds the effect as
// `dispatching` under the token its route minted. The store file and the wire's rows are copied at the moment the activation
// reaches the wire (what a process stopped there leaves), and each route reopens what each route left.
const outstanding = {};
async function outstandingRun(route, entropy = null) {
  const wire = createWorkflowWire();
  const dir = makeTempDir('wf-token-out-');
  const file = storeFileOf(dir);
  let held = null;
  const tapped = { ...wire, request: async (req) => {
    if (held === null && String(req.method).toUpperCase() === 'PATCH') held = { text: read(file), rows: rowsOf(wire) };
    return wire.request(req);
  } };
  wire.script(isActivation, { error: 'socket hang up', code: 'ECONNRESET', unapplied: true });
  await ROUTES[route](AS.rule, { wire: tapped, dir, entropy });
  return held;
}
const outstandingOf = (route) => { outstanding[route] = outstanding[route] || outstandingRun(route); return outstanding[route]; };
const stateOf = (text) => JSON.parse(text).workflowEffects.find((e) => e.effect === 'state');
// The row as the lost activation, carried out after all, leaves it: Active, one version on.
const activated = (rows) => rows.map(([id, row]) => [id, row.statecode === undefined ? row : { ...row, statecode: 1, statuscode: 2, version: row.version + 1 }]);

// The held dispatch's own token is noted against it; every stale one is refused with nothing written.
function fencesOwnToken(held, stale, what) {
  const { token, dispatchToken } = stateOf(held.text);
  for (const other of stale) {
    const at = workspaceWith(held.text, held.rows);
    assert.notEqual(other, dispatchToken);
    assert.equal(codeOf(() => openStore(at.dir).noteEffectOutcome(token, 'unconfirmed', { dispatchToken: other })), CODES.outcomeStale, `${what}: ${other} is refused`);
    assert.equal(read(at.file), held.text, `${what}: and nothing is written for ${other}`);
  }
  const at = workspaceWith(held.text, held.rows);
  assert.equal(codeOf(() => openStore(at.dir).noteEffectOutcome(token, 'unconfirmed', { dispatchToken })), null, `${what}: its own token fences the dispatch`);
  assert.deepEqual([stateOf(read(at.file)).state, stateOf(read(at.file)).dispatchToken], ['unconfirmed', dispatchToken], `${what}: noted under that token, kept as written`);
}

// The rerun over a held dispatch, the row left Draft (the activation was not carried out) or Active (it was), with every store
// write it made.
async function rerun(held, route, rowsAre) {
  const at = workspaceWith(held.text, rowsAre === 'active' ? activated(held.rows) : held.rows);
  const { result: r, texts } = await writesDuring(at.file, () => ROUTES[route](AS.rule, at));
  return { stop: stopOf(r), lines: at.wire.lines(), text: read(at.file), writes: texts };
}
// A recovery never respells a dispatch token: every token any of its writes carries is one the held store already carried.
function keepsTokens(writes, held, what) {
  const had = new Set(tokensIn(held.text));
  assert.ok(writes.some((t) => tokensIn(t).length > 0), `${what}: a write still carries the dispatch`);
  writes.forEach((t, i) => { for (const token of tokensIn(t)) assert.ok(had.has(token), `${what}: write ${i + 1} carries ${token}, not a token it was given`); });
}
const baselines = {};
const baseline = async (rowsAre) => { baselines[rowsAre] = baselines[rowsAre] || rerun(await outstandingOf('today'), 'today', rowsAre); return baselines[rowsAre]; };

test('an outstanding activation dispatch left by either route is reopened by either: its own token fences it, a stale one is refused, nothing uncertain is sent again, and the recovery is today\'s', async () => {
  const today = await outstandingOf('today');
  const engine = await outstandingOf('engine');
  assert.deepEqual(engine.rows, today.rows, 'both routes left the same row');
  assert.equal(shapeOf(engine.text), shapeOf(today.text), 'and the same store, token spelling and reservation included');
  for (const [route, held] of Object.entries({ today, engine })) {
    const { state, dispatchToken } = stateOf(held.text);
    assert.equal(state, 'dispatching', `${route}: the activation is outstanding`);
    assert.match(dispatchToken, V4, `${route}: under a lowercase version-4 UUID`);
    // A token differing from the held one only in letter case is another token: tokens are opaque and compared exactly. (The
    // engine route's token here is drawn from zero bytes and has no letters; its case variant is pinned with lettered draws below.)
    const cased = dispatchToken.toUpperCase() === dispatchToken ? [] : [dispatchToken.toUpperCase()];
    if (route === 'today') assert.equal(cased.length, 1, 'today\'s token has letters to change');
    fencesOwnToken(held, [crypto.randomUUID(), dispatchToken.replace(/-/g, ''), `${dispatchToken.slice(0, -1)}${dispatchToken.endsWith('0') ? '1' : '0'}`, ...cased], `${route}'s dispatch`);
  }
  const draft = await baseline('draft');
  const active = await baseline('active');
  assert.match(draft.stop, /^managed-settlement-pending .*is not proved yet and is not sent again/, 'today\'s recovery of an unproved activation');
  assert.equal(active.stop, '', 'today\'s recovery of an activation carried out builds');
  for (const [from, held] of Object.entries({ today, engine })) {
    for (const route of Object.keys(ROUTES)) {
      const what = `${from} -> ${route}`;
      const d = await rerun(held, route, 'draft');
      assert.deepEqual([d.stop, d.lines], [draft.stop, draft.lines], `${what}, still Draft: today's recovery`);
      assert.ok(!d.lines.some((l) => l.startsWith('PATCH')), `${what}: the uncertain activation is not sent again`);
      assert.equal(d.text, held.text, `${what}: the outstanding dispatch is kept byte for byte`);
      const a = await rerun(held, route, 'active');
      assert.deepEqual([a.stop, a.lines], [active.stop, active.lines], `${what}, carried out: today's recovery`);
      assert.deepEqual(a.writes.map(shapeOf), active.writes.map(shapeOf), `${what}: every store write of the recovery is today's`);
      keepsTokens(a.writes, held, what);
      assert.equal(shapeOf(a.text), shapeOf(active.text), `${what}: settled as today's route settles it`);
    }
  }
});

// The store the engine route wrote before its tokens were UUIDs, copied as the activation reached the wire: the create's and the
// outstanding activation's dispatches under the 32-hex spelling (its entropy port here answers zero bytes), and the reservation
// that spelling charged (1867). Kept as written: its text (the store's own JSON, indented by two, one newline) has this SHA-256.
const PRE_FIX_SEED_SHA256 = '3d4b1a3dcc772e7d9a471add751c24d73a3ab9946dc07dffb08baf829e83728a';
const RULE_KEY = 'contoso_project/Hide notes when closed';
const RULE_ID = '93353558-8c29-5b40-8d93-4ef9ed410c68';
const ATTEMPT = 'a809cb84-25be-4d5e-9573-706d68ac97b8';
const HEX_ZERO = '0'.repeat(32);
const preFixEffect = (token, effect, request, rest) => ({
  token, attemptToken: ATTEMPT, baseGeneration: null, family: 'rule', key: RULE_KEY, rowId: RULE_ID, effect, request, ...rest, dispatchToken: HEX_ZERO,
});
const PRE_FIX_SEED = {
  schemaVersion: 1,
  environmentFingerprint: 'e18dcb8d70cd77ed3905a49454684aaf8edc4648e1861d5a311caa9937e07c15',
  appUniqueName: 'contoso_oraclebuild',
  solutionUniqueName: 'ContosoOracleBuild',
  revision: 10,
  groups: [],
  attempts: [{
    family: 'rule', key: RULE_KEY, token: ATTEMPT, baseGeneration: null, phase: 'state-pending',
    root: { kind: 'business-rule', key: RULE_KEY, id: RULE_ID },
    knownScopes: [],
    declarationSha256: '9f92ea4533cc6a87b7719a70535f8c0c22de8a9b0674414bd37ff18724193d42',
    declaration: RULE,
    expected: {
      proofVersion: 1, proofSchema: 'business-rule/declared-1', rootId: RULE_ID, baseProofSha256: null,
      sentProjectionSha256: 'cd87949cb4a48bc4e13a2ec1847ae52923cb8218ac21e6eb8ab4841072ffe6ae',
      preservationSha256: '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945',
      baseObservation: null, children: [],
    },
    acknowledgedRoot: true,
    savedObservation: { phase: 'state-pending', proof: null, acknowledgedRoot: true },
    publication: null,
    completionReserve: { bytes: 262913, used: 1867 },
    sendWindow: { possible: 2, notStarted: 0, epoch: 1 },
  }],
  workflowEffects: [
    preFixEffect('d5336fc9-46c1-4da0-800b-007ef35b38d2', 'create', { method: 'POST', shape: 'rule-create' }, {
      desiredSha256: 'f36845831011c1ae6146ad5500984de4e68d14eb4b0b52c20a2c88b754a8ffce', desiredState: null, expectedVersion: null, state: 'confirmed',
    }),
    preFixEffect('12fb95ed-0461-4bd4-b975-ca52374cf30b', 'state', { method: 'PATCH', shape: 'workflow-patch' }, {
      desiredSha256: null, desiredState: 'Active', expectedVersion: 'W/"1"', state: 'dispatching',
    }),
  ],
};

test('a store written before the engine route minted UUIDs, its activation outstanding under a 32-hex token, is reopened by both routes as written: that token fences it, nothing uncertain is sent again, and the recovery is today\'s', async () => {
  const text = `${JSON.stringify(PRE_FIX_SEED, null, 2)}\n`;
  assert.equal(crypto.createHash('sha256').update(text, 'utf8').digest('hex'), PRE_FIX_SEED_SHA256, 'the seed is the text the earlier route wrote');
  const { rows } = await outstandingOf('today');
  assert.deepEqual(rows.map(([id]) => id), [RULE_ID], 'the rule\'s row is the one the seed names');
  const held = { text, rows };
  // The UUID the engine route now mints from the same zero draw is a different token, not an alias of the stored one.
  fencesOwnToken(held, ['00000000-0000-4000-8000-000000000000', crypto.randomUUID(), 'A'.repeat(32)], 'the earlier dispatch');
  const draft = await baseline('draft');
  const active = await baseline('active');
  const recovered = {};
  for (const route of Object.keys(ROUTES)) {
    const d = await rerun(held, route, 'draft');
    assert.deepEqual([d.stop, d.lines], [draft.stop, draft.lines], `${route}, still Draft: today's recovery`);
    assert.ok(!d.lines.some((l) => l.startsWith('PATCH')), `${route}: the uncertain activation is not sent again`);
    assert.equal(d.text, text, `${route}: the seed is kept byte for byte, its 32-hex token included`);
    const a = await rerun(held, route, 'active');
    assert.deepEqual([a.stop, a.lines], [active.stop, active.lines], `${route}, carried out: today's recovery`);
    // While the recovery settles the effects, every write still carries the 32-hex token as the seed wrote it.
    keepsTokens(a.writes, held, route);
    recovered[route] = a.writes.map(shapeOf);
  }
  assert.deepEqual(recovered.engine, recovered.today, 'both routes write the same recovery of the seed');
});

// A counting entropy port whose draws all differ and spell hex letters, noting each draw's size and bytes.
function countingEntropy() {
  const draws = [];
  return {
    draws,
    bytes(size) {
      const n = draws.length;
      const b = Uint8Array.from({ length: size }, (_, i) => (0xa7 + 29 * n + 13 * i) & 0xff);
      draws.push({ size, bytes: Uint8Array.from(b) });
      return b;
    },
  };
}

test('the engine route mints each dispatch token from exactly one sixteen-byte draw, that draw as a version-4 UUID, and refuses its token in another letter case', async () => {
  const entropy = countingEntropy();
  const wire = createWorkflowWire();
  const dir = makeTempDir('wf-token-draw-');
  wire.advance((e) => e.method === 'PATCH' && /^workflows\(/i.test(e.path));
  const { texts } = await writesDuring(storeFileOf(dir), () => engineRun(AS.rule, { wire, dir, entropy }));
  const minted = [...new Set(texts.flatMap(tokensIn))];
  assert.equal(minted.length, 2, 'the create\'s and the activation\'s dispatches');
  for (const token of minted) assert.match(token, V4);
  const sixteen = entropy.draws.filter((d) => d.size === 16).map((d) => uuidV4FromBytes(d.bytes));
  assert.deepEqual(sixteen, minted, 'one draw of sixteen bytes per token, in order, the token spelled from it');
  const held = await outstandingRun('engine', countingEntropy());
  const { dispatchToken } = stateOf(held.text);
  assert.match(dispatchToken, /[a-f]/, 'a token with letters');
  fencesOwnToken(held, [dispatchToken.toUpperCase()], 'the engine route\'s lettered dispatch');
});
