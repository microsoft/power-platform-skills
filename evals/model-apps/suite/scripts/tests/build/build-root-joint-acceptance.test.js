'use strict'; // @test area=build layer=root kind=behaviour
// The configuration writer (C) and the managed creates family (M) accept each other's calls on the engine route (C→M: the writer's
// value and exact edit through the family's terminals; M→C: the family's protected create running the writer's own body), through the assembled
// build root (engine/tests/helpers/build-host-for-test.js) with the production makers (engine/build/lease-makers.js) and the production
// terminal and readers parts (host/engine-build-parts.js). Only the socket is fake: the root is pinned to a Dataverse-shaped https
// origin whose connections reach a loopback TLS server (helpers/secure-build-root.js), which answers as the fake config org does.
// The root's store is the org's own binding store, latched as a build latches it. Each pass is the engine body's configuration,
// composed as the body composes it (configuration-build.js carriedConfiguration over the lease's bound view and operations).
// The M→C exits drive every protected kind on one lease, the build body's own protected create, a lost answer, a proved no-start and an
// incomplete carrier. The last three drive the build body itself (host/sdk-build.js, sealed by an engine entry pair) on the same root: a web
// resource's create and update, its write again by a recorded id, and a stable chart create retried after its answer was lost.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { MC_KIT } = require('../helpers/gate-pairs.js');
const DRIVERS = require('../../../../../../plugins/model-apps/scripts/host/build-create-drivers.js');
// Each lease's bindings as the root's hookup hands them to the lease's selection, recorded and forwarded unchanged (before the
// root's modules load, so the hookup takes this export): an ordinary set only opens through these, so the M.set tests reach them.
const SELECTED = [];
{
  const selectLeasePort = DRIVERS.selectLeasePort;
  DRIVERS.selectLeasePort = (hookup, args, leaseBindings) => { SELECTED.push(leaseBindings); return selectLeasePort(hookup, args, leaseBindings); };
}
const { makers: PRODUCTION } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { secureBuildRoot, ORG, countingSeal } = require('../helpers/secure-build-root.js');
const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { engineInput } = require('../../../../../../plugins/model-apps/engine/build/host-select.js');
const { carriedConfiguration, createEngineConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
const { API, RULE, SOL, configSpec, configHarness, configPass, savedUnpublishedRule } = require('../helpers/protected-config-harness.js');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createEngineEntry, openBuildBindingGroups } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { STAGES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');
const { runManagedFeature } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { writeUnconfirmedWebResources, readUnconfirmedWebResources } = require('../../../../../../plugins/model-apps/scripts/host/web-resource-records.js');
const { TERMINAL } = require('../helpers/build-root-witness.js');
const { D_KIT } = require('../helpers/gate-pairs-dispatch.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const KV = '/subscriptions/00000000-0000-4000-8000-000000000001/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/vault-sample/secrets/key-sample';
const VAR_SPEC = configSpec({ customApis: [], environmentVariables: [{ schemaName: 'contoso_Key', type: 'secret' }] });
const deployment = (spec) => readDeploymentBindings((spec.environmentVariables || []).length ? { EnvironmentVariables: [{ SchemaName: 'contoso_Key', Value: KV }] } : {}, spec);
// The carrier exactly as the command's engine input makes it from the maker's deployment settings (engine/build/host-select.js engineInput):
// each binding lookup handed over as frozen entries, never the Maps the command holds.
const carrier = (spec) => engineInput({
  env: ORG, spec, workspaceDir: makeTempDir('root-joint-carrier-'), authoringLanguageCode: 1033, throttle: null, seal: () => {}, bootstrap: {},
  opts: { apply: true, configurationBindings: deployment(spec) }, gates: { workflow: () => false, managed: () => true },
}).configuration;
const isValuePost = (r) => r.method === 'POST' && /\/environmentvariablevalues(\?|$)/.test(r.path);
const isApiPost = (r) => r.method === 'POST' && /\/customapis(\?|$)/.test(r.path);
const writes = (seen) => seen.filter((r) => r.method !== 'GET');
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);
const header = (r, name) => Object.entries(r.headers || {}).filter(([k]) => k.toLowerCase() === name.toLowerCase()).map(([, v]) => v);
const never = async () => { throw new Error('the work ran'); };

// The loopback socket answers as the fake config org of `h` answers the same request (its origin is the root's).
const bridge = (h) => async (request) => {
  const a = await h.org.request({ url: `${ORG}${request.path}`, method: request.method, headers: request.headers, body: request.body === '' ? undefined : request.body });
  const body = typeof a.body === 'string' ? (a.body === '' ? undefined : JSON.parse(a.body)) : a.body;
  // The socket sets its own Content-Type and Content-Length: a second spelling of either is a response the client refuses.
  const headers = Object.fromEntries(Object.entries(a.headers || {}).filter(([k]) => !/^content-(type|length)$/i.test(k)));
  return { status: a.statusCode, headers, body };
};

// The assembled root over the org of `h`, its store latched (unless `latch` is false), every seal's operations and lease record kept.
// `answer` is the socket (the org of `h` unless given), `terminal` the terminal part (the production one unless given).
async function jointRoot(h, spec, { latch = true, answer = bridge(h), terminal = engineBuildParts(ORG).terminal, pair = null, maker = PRODUCTION.configuration } = {}) {
  const sealed = [];
  const seal = (ops, ref) => { sealed.push({ ops, ref }); return pair ? pair.seal(ops, ref) : Object.freeze({}); };
  const r = await secureBuildRoot({
    spec, answer, configuration: carrier(spec), extra: { managedCreate: MC_KIT }, seal,
    makers: { configuration: maker }, terminal, readers: engineBuildParts(ORG).readers,
  });
  if (latch) r.built.latchBindingGroups({ store: h.store });
  return { ...r, sealed, lease: () => sealed.at(-1) };
}

// The production terminal part, watched: `claims` keeps the token of each claim the root's context admits (the authority asks it once
// per lease claim), `recorded` the recorded inputs of each value write (its classifier is made from them once, before anything is sent).
function watchedTerminal() {
  const T = engineBuildParts(ORG).terminal;
  const watch = { claims: [], recorded: [] };
  watch.terminal = Object.freeze({
    ...T,
    classifierFor: (recorded) => { watch.recorded.push(recorded); return T.classifierFor(recorded); },
    protectedConfigurationFor: (...args) => {
      const made = T.protectedConfigurationFor(...args);
      const { ctx } = made;
      const claim = ctx.claimValue;
      Object.defineProperty(ctx, 'claimValue', { value: (token, asked) => { watch.claims.push(token); return Reflect.apply(claim, ctx, [token, asked]); } });
      return made;
    },
  });
  return watch;
}

// The engine body's configuration of the lease `l` ({ops, ref}): its carried view and scope, asked once.
const carried = (l) => carriedConfiguration(l.ref.bound, l.ops);
// One data-model pass over a carried view and scope, through the lease SDK `sdk`. `port(p)` is the port handed in place of the
// selected one (the selected one itself unless given), `edits(e)` the edit terminal in place of the scope's.
async function enginePass({ view, scope }, sdk, spec, { port = (p) => p, edits = (e) => e, opts = {} } = {}) {
  const runtime = createEngineConfigurationRuntime({ spec, sdk, opts: { configurationBindings: deployment(spec), ...opts }, appUniqueName: 'contoso_configured' },
    { ...view, port: port(view.port) }, { ...scope, edits: edits(scope.edits) });
  await runtime.preflight();
  const result = await runtime.apply('data-model');
  runtime.throwIfIncomplete(result);
  return result;
}

// A first build whose value POST the service refuses: the definition landed, and the attempt stays pending owing its value.
async function owedValue() {
  let refuse = true;
  const h = await configHarness({ intercept: (req) => (refuse && req.method === 'POST' && req.path.split('?')[0] === '/environmentvariablevalues' ? { statusCode: 400, body: { error: { code: '0x80072040', message: 'the Key Vault reference was refused' } } } : undefined) });
  await assert.rejects(configPass(h, VAR_SPEC, { configurationBindings: deployment(VAR_SPEC) }), (e) => e.code === 'configuration-incomplete');
  assert.ok(h.store.readGroup('environmentVariable', 'contoso_key').pending, 'the value is owed');
  refuse = false;
  return h;
}
const OVERWRITE = { authorizedOverwrite: new Set(['environmentVariable:contoso_key']) };
// The claim of the owed value of `h` as the protected port asks it: the pending value row, a capture of its attempt. The planned
// value is a stand-in: only a value write that is accepted would read it, and every write of these pairs is refused.
function askedOf(h) {
  const pending = h.store.readGroup('environmentVariable', 'contoso_key').pending;
  const value = pending.rowProtocol.rows.find((row) => row.kind === 'environmentVariableValue');
  const [capture] = h.ctx.captureReadOnly([pending.token]);
  return [pending.token, { id: value.id, parentId: value.parentId, capture, declarationSha256: pending.declarationSha256 }, { planned: Object.freeze({}), key: value.key }];
}

// The lease's operations with its creation entrance watched, never replaced: the body's own adapter (host/configuration-body-creates.js,
// bound by the runtime the carried scope makes) still calls the lease's entrance, and the work the lease's driver runs is still the
// body's own (host/configuration-artifacts.js applyCreate), after `during(entry)` sees the pair the driver hands it. `runs` keeps each descriptor.
const watchedOps = (ops, { during = null, after = null, runs = [] } = {}) => {
  const C = ops.configuration;
  const creates = Object.freeze({ run: (desc, work) => {
    runs.push(desc);
    return C.creates.run(desc, async (ids, grant, writer) => {
      const entry = { desc, ids, grant, writer };
      if (during) await during(entry);
      try { return await work(ids, grant, writer); } finally { if (after) after(entry); }
    });
  } });
  return Object.freeze({ ...ops, configuration: Object.freeze({ ...C, creates }) });
};
test('C→M: an owed value completes through the lease\'s own value terminal on the assembled root — one admission, one POST with Prefer and no solution header, committed; the view a finished lease selected is refused unsent in the next', async () => {
  const h = await owedValue();
  const watch = watchedTerminal();
  const r = await jointRoot(h, VAR_SPEC, { terminal: watch.terminal });
  try {
    let kept;
    await r.built.withAttempt('attempt', async () => { kept = { ...carried(r.lease()), sdk: r.lease().ref.sdk }; });
    await r.built.withAttempt('attempt', async () => {
      const mark = r.seen.length;
      const stale = await failure(enginePass(kept, kept.sdk, VAR_SPEC, { opts: OVERWRITE }));
      assert.ok(stale, 'the finished lease\'s view completes nothing');
      assert.deepEqual(writes(r.seen.slice(mark)), [], 'and writes nothing');
      assert.ok(h.store.readGroup('environmentVariable', 'contoso_key').pending, 'the value is still owed');
      const l = r.lease();
      const { token } = h.store.readGroup('environmentVariable', 'contoso_key').pending;
      await enginePass(carried(l), l.ref.sdk, VAR_SPEC, { opts: OVERWRITE });
      const posts = r.seen.slice(mark).filter(isValuePost);
      assert.equal(posts.length, 1, 'the value, once, at the root\'s socket');
      assert.deepEqual(watch.claims, [token], 'one admission of the value, by its attempt');
      assert.equal(watch.recorded.length, 1, 'one value write');
      assert.deepEqual(header(posts[0], 'Prefer'), ['return=representation']);
      assert.deepEqual(header(posts[0], 'MSCRM.SolutionUniqueName'), [], 'never in the solution');
    });
    assert.equal(h.store.readGroup('environmentVariable', 'contoso_key').pending, null, 'the attempt committed');
  } finally { await r.close(); }
});

test('C→M across two roots: a claim and its terminal are honoured only by the lease that claimed them — another root\'s pair, a crossed or copied half, or the pair kept into the next lease is refused unsent, its label never read; an ended lease is refused lease-finished', async () => {
  const hs = [await owedValue(), await owedValue()];
  const rs = [await jointRoot(hs[0], VAR_SPEC), await jointRoot(hs[1], VAR_SPEC)];
  try {
    let labels = 0;
    const opts = { get label() { labels += 1; return 'crossed'; } };
    const pairs = [];
    const refusals = [];
    let both;
    const claimed = new Promise((resolve) => { both = resolve; });
    let done;
    const checked = new Promise((resolve) => { done = resolve; });
    const marks = rs.map((r) => r.seen.length);
    let kept;
    await Promise.all(rs.map((r, i) => r.built.withAttempt('attempt', async () => {
      const { ops } = r.lease();
      pairs[i] = await ops.configuration.claimValue(...askedOf(hs[i]));
      if (pairs.filter(Boolean).length === 2) both();
      await claimed;
      if (i === 1) return checked;
      kept = ops.configuration;
      const [mine, theirs] = pairs;
      for (const [what, claim, terminal] of [
        ['another root\'s whole pair', theirs.claimed, theirs.terminal],
        ['a foreign terminal', mine.claimed, theirs.terminal],
        ['a foreign claim', theirs.claimed, mine.terminal],
        ['a copied claim', Object.freeze({ ...mine.claimed }), mine.terminal],
        ['the halves exchanged', mine.terminal, mine.claimed],
      ]) refusals.push([what, await failure(ops.configuration.valueWrite(claim, terminal, opts))]);
      done();
      return null;
    })));
    for (const [what, e] of refusals) assert.equal(e && e.code, TERMINAL_CODES.REFUSED, what);
    await rs[0].built.withAttempt('attempt', async () => {
      const [mine] = pairs;
      const next = await failure(rs[0].lease().ops.configuration.valueWrite(mine.claimed, mine.terminal, opts));
      assert.equal(next && next.code, TERMINAL_CODES.REFUSED, 'the pair kept into the next lease');
      const ended = await failure(kept.valueWrite(mine.claimed, mine.terminal, opts));
      assert.equal(ended && ended.code, TERMINAL_CODES.LEASE, 'the ended lease');
    });
    assert.equal(labels, 0, 'no refused write read its label');
    rs.forEach((r, i) => assert.deepEqual(writes(r.seen.slice(marks[i])), [], 'nothing was written at either socket'));
  } finally { await Promise.all(rs.map((r) => r.close())); }
});

// The planned value the writer claims the owed value of `h` with: taken from a first root's classifier as the writer's value write
// there is refused by the service (the value stays owed), so a pair claimed on the next root carries the writer's own plan, as the
// writer's claim does. A root's context admits one claim of a value per run, so the pair is claimed on a root of its own.
async function writerPlan(h) {
  const watch = watchedTerminal();
  const org = bridge(h);
  const refusing = (request) => (isValuePost(request) ? { status: 400, body: { error: { code: '0x80072040', message: 'the Key Vault reference was refused' } } } : org(request));
  const first = await jointRoot(h, VAR_SPEC, { answer: refusing, terminal: watch.terminal });
  try {
    await first.built.withAttempt('attempt', async () => {
      const l = first.lease();
      assert.ok(await failure(enginePass(carried(l), l.ref.sdk, VAR_SPEC, { opts: OVERWRITE })), 'the first value write is refused by the service');
    });
  } finally { await first.close(); }
  assert.ok(h.store.readGroup('environmentVariable', 'contoso_key').pending, 'the value is still owed');
  return watch.recorded[0].planned;
}

test('C→M in one lease: after another root\'s pair, a foreign or copied half and the halves exchanged are refused, the lease\'s genuine pair still sends — one value POST at its own root\'s socket, none at the other\'s, its label read once', async () => {
  const hs = [await owedValue(), await owedValue()];
  const planned = await writerPlan(hs[0]);
  const rs = [await jointRoot(hs[0], VAR_SPEC), await jointRoot(hs[1], VAR_SPEC)];
  try {
    let labels = 0;
    const opts = { get label() { labels += 1; return 'genuine'; } };
    const pairs = [];
    const refusals = [];
    let sent;
    let both;
    const claimed = new Promise((resolve) => { both = resolve; });
    let done;
    const checked = new Promise((resolve) => { done = resolve; });
    const marks = rs.map((r) => r.seen.length);
    await Promise.all(rs.map((r, i) => r.built.withAttempt('attempt', async () => {
      const { ops } = r.lease();
      const [token, asked, op] = askedOf(hs[i]);
      pairs[i] = await ops.configuration.claimValue(token, asked, i === 0 ? { ...op, planned } : op);
      if (pairs.filter(Boolean).length === 2) both();
      await claimed;
      if (i === 1) return checked;
      const [mine, theirs] = pairs;
      try {
        for (const [what, claim, terminal] of [
          ['another root\'s whole pair', theirs.claimed, theirs.terminal],
          ['a foreign terminal', mine.claimed, theirs.terminal],
          ['a foreign claim', theirs.claimed, mine.terminal],
          ['a copied claim', Object.freeze({ ...mine.claimed }), mine.terminal],
          ['the halves exchanged', mine.terminal, mine.claimed],
        ]) refusals.push([what, await failure(ops.configuration.valueWrite(claim, terminal, opts))]);
        assert.equal(labels, 0, 'no refused write read its label');
        sent = await ops.configuration.valueWrite(mine.claimed, mine.terminal, opts);
      } finally { done(); }
      return null;
    })));
    for (const [what, e] of refusals) assert.equal(e && e.code, TERMINAL_CODES.REFUSED, what);
    assert.ok(sent && typeof sent === 'object', 'the genuine pair answered its checked set');
    assert.equal(labels, 1, 'its label, read once');
    assert.equal(rs[0].seen.slice(marks[0]).filter(isValuePost).length, 1, 'the value, once, at its own root\'s socket');
    assert.deepEqual(writes(rs[1].seen.slice(marks[1])), [], 'nothing at the other root\'s');
  } finally { await Promise.all(rs.map((r) => r.close())); }
});

// A stale-epoch pair (the same value claimed twice in one lease) cannot arise on the root: the root's context admits one claim of a
// value per run (host/managed-create-context.js claimValue), so the second claim is refused before the authority records it. The
// authority's own stale-epoch refusal is pinned per component (build-root-terminals.test.js).
test('C→M epoch: a value claimed again in the same lease is refused by the root\'s context, unsent, before a second pair is made', async () => {
  const h = await owedValue();
  const r = await jointRoot(h, VAR_SPEC);
  try {
    await r.built.withAttempt('attempt', async () => {
      const { ops } = r.lease();
      const first = await ops.configuration.claimValue(...askedOf(h));
      assert.ok(first.claimed && first.terminal, 'the first claim');
      const mark = r.seen.length;
      const again = await failure(ops.configuration.claimValue(...askedOf(h)));
      assert.equal(again && again.code, 'managed-settlement-pending', 'the second claim');
      assert.deepEqual(writes(r.seen.slice(mark)), [], 'nothing sent');
    });
  } finally { await r.close(); }
});

// What an ordinary set of the managed port is handed: `attempts` its entries, and a classifier, delete code and result check that a
// refused set never runs. Each call of them, and each read of the `label` getter, is counted in `counts`.
const setArgs = (attempts, counts) => ({
  attempts, classify: () => { counts.classified += 1; throw new Error('classified'); }, deleteCode: engineBuildParts(ORG).terminal.deleteCode,
  get label() { counts.labels += 1; return 'ordinary'; }, acceptResult: () => { counts.accepted += 1; throw new Error('accepted'); },
});
// Set arguments carrying an `artifact` (`value`) in the form `how` names; an accessor's getter is counted in `counts.artifacts`.
function withArtifact(how, args, counts, value) {
  if (how === 'inherited') return Object.create({ artifact: value }, Object.getOwnPropertyDescriptors(args));
  const desc = { 'a value terminal': { value, enumerable: true }, undefined: { value: undefined, enumerable: true }, 'non-enumerable': { value },
    'an accessor': { get() { counts.artifacts += 1; return value; }, enumerable: true } }[how];
  return Object.defineProperty(args, 'artifact', desc);
}
const ARTIFACTS = ['a value terminal', 'undefined', 'non-enumerable', 'an accessor', 'inherited'];
const REFUSAL = Symbol.for('power-platform-skills.gate-refusal');

// Each case handed to the lease's ordinary managed set (`ops.managed.set`) on one lease that claimed the owed value: `build(pair,
// counts)` answers the set's arguments from the lease's own pair `{claimed, terminal}`. Answers, per case, the set's refusal, what
// it read and ran on the way, what reached the socket, and whether the value's store record stayed as it was.
async function atOrdinarySet(cases) {
  const h = await owedValue();
  const r = await jointRoot(h, VAR_SPEC);
  const record = () => JSON.stringify(h.store.readGroup('environmentVariable', 'contoso_key'));
  try {
    const out = [];
    await r.built.withAttempt('attempt', async () => {
      const { ops } = r.lease();
      const pair = await ops.configuration.claimValue(...askedOf(h));
      for (const [what, build] of cases) {
        const counts = { labels: 0, classified: 0, accepted: 0, sends: 0, artifacts: 0 };
        const before = record();
        const mark = r.seen.length;
        const error = await failure(ops.managed.set(build(pair, counts), async () => { counts.sends += 1; }));
        out.push({ what, error, counts, sent: r.seen.slice(mark), kept: record() === before });
      }
    });
    return out;
  } finally { await r.close(); }
}
function assertRefusedUnsent(out) {
  for (const { what, error, counts, sent, kept } of out) {
    assert.equal(error && error.code, TERMINAL_CODES.REFUSED, what);
    assert.deepEqual(error[REFUSAL], { sentBefore: 0 }, `${what}: marked unsent`);
    assert.deepEqual(counts, { labels: 0, classified: 0, accepted: 0, sends: 0, artifacts: 0 }, `${what}: nothing read or run`);
    assert.deepEqual(sent, [], `${what}: nothing at the socket`);
    assert.ok(kept, `${what}: the value's record was not marked`);
  }
}

test('M.set: a value terminal as an entry (alone or among others) or as the whole arguments, a look-alike record, and arguments carrying an `artifact` in any form are refused typed and unsent before anything is read — no label, classifier, result check or send, nothing at the socket or the store', async () => {
  assertRefusedUnsent(await atOrdinarySet([
    ['a value terminal as an entry', ({ terminal }, c) => setArgs([terminal], c)],
    ['a value terminal after a copied claim', ({ claimed, terminal }, c) => setArgs([{ ...claimed }, terminal], c)],
    ['a value terminal as the whole arguments', ({ terminal }) => terminal],
    ['an empty record', () => ({})],
    ['no entries', (pair, c) => setArgs([], c)],
    ['a list as the arguments', ({ terminal }) => [terminal]],
    ['no record', () => null],
    ...ARTIFACTS.map((how) => [`an artifact, ${how}`, ({ claimed, terminal }, c) => withArtifact(how, setArgs([{ ...claimed }], c), c, terminal)]),
  ]));
});
test('M.set: the record the value entrance\'s claimValue answered (`claimed`), a copy of it or its bare { token, epoch }, alone, twice or mixed, is refused typed and unsent at the ordinary managed set before anything is read — the entrance\'s bound classifier and paired write are never bypassed', async () => {
  assertRefusedUnsent(await atOrdinarySet([
    ['the value claim as an entry', ({ claimed }, c) => setArgs([claimed], c)],
    ['a copy of it', ({ claimed }, c) => setArgs([{ ...claimed }], c)],
    ['its bare { token, epoch }', ({ claimed: { token, epoch } }, c) => setArgs([{ token, epoch }], c)],
    ['the value claim twice', ({ claimed }, c) => setArgs([claimed, claimed], c)],
    ['the value claim and a copy', ({ claimed }, c) => setArgs([claimed, { ...claimed }], c)],
  ]));
});
test('M.set, the four together on the assembled root: a value terminal (as an entry or the arguments), an `artifact` whose getter never runs, the lease\'s own value claim, its copies, another root\'s claim and mixed lists — a label getter defined first — are each refused typed and unsent with nothing read, run, marked or sent; then the lease\'s own pair still posts once through C→M, and its spent claim is refused again', async () => {
  const hs = [await owedValue(), await owedValue()];
  const planned = await writerPlan(hs[0]);
  const rs = [await jointRoot(hs[0], VAR_SPEC), await jointRoot(hs[1], VAR_SPEC)];
  const record = () => JSON.stringify(hs[0].store.readGroup('environmentVariable', 'contoso_key'));
  try {
    let labels = 0;
    const opts = { get label() { labels += 1; return 'genuine'; } };
    const pairs = [];
    const bindings = [];
    const out = [];
    let sent;
    let reused;
    let both;
    const claimed = new Promise((resolve) => { both = resolve; });
    let done;
    const checked = new Promise((resolve) => { done = resolve; });
    const marks = rs.map((r) => r.seen.length);
    await Promise.all(rs.map((r, i) => r.built.withAttempt('attempt', async () => {
      const { ops } = r.lease();
      const [token, asked, op] = askedOf(hs[i]);
      // The lease's selection is made synchronously as its first operation opens, so the bindings recorded then are this lease's.
      const at = SELECTED.length;
      const claiming = ops.configuration.claimValue(token, asked, i === 0 ? { ...op, planned } : op);
      bindings[i] = SELECTED[at];
      pairs[i] = await claiming;
      if (pairs.filter(Boolean).length === 2) both();
      await claimed;
      if (i === 1) return checked;
      const [mine, theirs] = pairs;
      try {
        // Each set's arguments: its label a getter defined before its entries, so a set that enumerated them first would read it.
        const labelFirst = (attempts, c) => {
          const rest = Object.getOwnPropertyDescriptors(setArgs(attempts, c));
          delete rest.label;
          return Object.defineProperties({ get label() { c.labels += 1; return 'first'; } }, rest);
        };
        for (const [what, build] of [
          ['a value terminal as an entry', (c) => labelFirst([mine.terminal], c)],
          ['a value terminal as the arguments', () => mine.terminal],
          ['an artifact getter beside a copied claim', (c) => withArtifact('an accessor', labelFirst([{ ...mine.claimed }], c), c, mine.terminal)],
          ['the value claim', (c) => labelFirst([mine.claimed], c)],
          ['a copy of the value claim', (c) => labelFirst([Object.freeze({ ...mine.claimed })], c)],
          ['its bare { token, epoch }', (c) => labelFirst([{ token: mine.claimed.token, epoch: mine.claimed.epoch }], c)],
          ['the value claim and its terminal', (c) => labelFirst([mine.claimed, mine.terminal], c)],
          ['a copy, then the value claim', (c) => labelFirst([{ ...mine.claimed }, mine.claimed], c)],
          ['another root\'s claim', (c) => labelFirst([theirs.claimed], c)],
          ['another root\'s terminal beside this lease\'s claim', (c) => labelFirst([mine.claimed, theirs.terminal], c)],
        ]) {
          const counts = { labels: 0, classified: 0, accepted: 0, sends: 0, artifacts: 0 };
          const before = record();
          const mark = r.seen.length;
          const error = await failure(ops.managed.set(build(counts), async () => { counts.sends += 1; }));
          out.push({ what, error, counts, sent: r.seen.slice(mark), kept: record() === before });
        }
        // The same misshapen arguments through the one entrance an ordinary set opens at, the lease's selected port's own binding:
        // refused by their shape there too, the artifact never read (its getter would count).
        assert.ok(bindings[0] && bindings[0] !== bindings[1], 'each lease its own selection');
        for (const [what, build] of [
          ['a value terminal as an entry, at the port', (c) => labelFirst([mine.terminal], c)],
          ['a value terminal as the arguments, at the port', () => mine.terminal],
          ['a copy, then the value terminal, at the port', (c) => labelFirst([{ ...mine.claimed }, mine.terminal], c)],
          ...ARTIFACTS.map((how) => [`an artifact, ${how}, at the port`, (c) => withArtifact(how, labelFirst([{ ...mine.claimed }], c), c, mine.terminal)]),
        ]) {
          const counts = { labels: 0, classified: 0, accepted: 0, sends: 0, artifacts: 0 };
          const before = record();
          const mark = r.seen.length;
          const error = await failure(bindings[0].managedPort.set(build(counts), async () => { counts.sends += 1; }));
          out.push({ what, error, counts, sent: r.seen.slice(mark), kept: record() === before });
        }
        assert.equal(labels, 0, 'no value write ran');
        const mark = r.seen.length;
        sent = await ops.configuration.valueWrite(mine.claimed, mine.terminal, opts);
        assert.equal(r.seen.slice(mark).filter(isValuePost).length, 1, 'the lease\'s own pair, once');
        const counts = { labels: 0, classified: 0, accepted: 0, sends: 0, artifacts: 0 };
        const after = r.seen.length;
        const error = await failure(ops.managed.set(labelFirst([mine.claimed], counts), async () => { counts.sends += 1; }));
        reused = { what: 'the value claim after its write', error, counts, sent: r.seen.slice(after), kept: true };
      } finally { done(); }
      return null;
    })));
    assertRefusedUnsent([...out, reused]);
    assert.ok(sent && typeof sent === 'object', 'the genuine pair answered its checked set');
    assert.equal(labels, 1, 'its label, read once');
    assert.equal(rs[0].seen.slice(marks[0]).filter(isValuePost).length, 1, 'one value POST in all, at its own root\'s socket');
    assert.deepEqual(writes(rs[1].seen.slice(marks[1])), [], 'nothing at the other root\'s');
  } finally { await Promise.all(rs.map((r) => r.close())); }
});
test('the ordinary set the lease\'s selected port owes still opens on the assembled root: a saved duplicate rule\'s owed publication posts once at the root\'s socket and settles', async () => {
  const h = await configHarness();
  const { spec } = await savedUnpublishedRule(h);
  const r = await jointRoot(h, spec);
  const isPublish = (q) => q.method === 'POST' && /PublishDuplicateRule/.test(q.path);
  try {
    assert.ok(h.store.readGroup('duplicateRule', 'email').pending, 'the publication is owed');
    const mark = r.seen.length;
    await r.built.withAttempt('attempt', async () => {
      const l = r.lease();
      await enginePass(carried(l), l.ref.sdk, spec);
    });
    assert.equal(r.seen.slice(mark).filter(isPublish).length, 1, 'the owed publication, once, at the root\'s socket');
    assert.equal(h.store.readGroup('duplicateRule', 'email').pending, null, 'settled');
  } finally { await r.close(); }
});

test('M→C: a protected create on the assembled root is the selected port\'s own body through the lease\'s configuration input — one POST in the solution at the root\'s socket, committed; its writer kept past the operation, or the input past its lease, is refused unsent', async () => {
  const h = await configHarness();
  const spec = configSpec();
  const r = await jointRoot(h, spec);
  try {
    const runs = [];
    const works = [];
    let kept;
    let mark;
    await r.built.withAttempt('attempt', async () => {
      const l = r.lease();
      kept = l.ops.configuration;
      mark = r.seen.length;
      await enginePass(carried({ ...l, ops: watchedOps(l.ops, { runs, during: (entry) => { works.push(entry); } }) }), l.ref.sdk, spec);
      assert.equal(runs.length, 1, 'one create, handed to the lease\'s input');
      const posts = r.seen.slice(mark).filter(isApiPost);
      assert.equal(posts.length, 1, 'the create, once, at the root\'s socket');
      assert.deepEqual(header(posts[0], 'MSCRM.SolutionUniqueName'), [SOL], 'in the lease\'s solution');
      const [{ writer, grant }] = works;
      const late = await failure(writer.push(grant));
      assert.equal(late && late.code, TERMINAL_CODES.REFUSED, 'a writer kept past its operation');
    });
    const ended = await failure(kept.creates.run(runs[0], never));
    assert.equal(ended && ended.code, TERMINAL_CODES.LEASE, 'the input of an ended lease');
    assert.equal(r.seen.slice(mark).filter(isApiPost).length, 1, 'nothing more left');
    const group = h.store.readGroup('customApi', 'contoso_calc');
    assert.equal(group.pending, null);
    assert.ok(group.committed, 'the attempt committed');
  } finally { await r.close(); }
});

test('M→C across two roots: two same-row creates interleave; an exchanged writer or grant is refused with nothing sent, neither spent — each genuine pair then pushes once at its own root\'s socket', async () => {
  const hs = [await configHarness(), await configHarness()];
  const spec = configSpec();
  const rs = [await jointRoot(hs[0], spec), await jointRoot(hs[1], spec)];
  try {
    const entries = [];
    const crossed = [];
    let release;
    const entered = new Promise((resolve) => { release = resolve; });
    const marks = rs.map((r) => r.seen.length);
    let done;
    const finished = new Promise((resolve) => { done = resolve; });
    let quiet;
    const during = (i) => async (entry) => {
      entries[i] = entry;
      if (entries.filter(Boolean).length === 2) release();
      await entered;
      // The other work waits until the exchange is over, so nothing it sends can be read as the exchange's.
      if (i !== 0) { await finished; return; }
      const [mine, theirs] = entries;
      const before = rs.map((r) => r.seen.length);
      for (const [writer, grant] of [[mine.writer, theirs.grant], [theirs.writer, mine.grant]]) crossed.push(await failure(writer.push(grant)));
      quiet = rs.flatMap((r, k) => r.seen.slice(before[k]));
      done();
    };
    await Promise.all(rs.map((r, i) => r.built.withAttempt('attempt', async () => {
      const l = r.lease();
      await enginePass(carried({ ...l, ops: watchedOps(l.ops, { during: during(i) }) }), l.ref.sdk, spec);
    })));
    assert.equal(crossed.length, 2);
    for (const e of crossed) assert.equal(e && e.code, TERMINAL_CODES.REFUSED, 'another root\'s writer or grant');
    assert.deepEqual(quiet, [], 'nothing reached either socket while they were exchanged');
    rs.forEach((r, i) => {
      assert.equal(r.seen.slice(marks[i]).filter(isApiPost).length, 1, 'each create left once, at its own root');
      assert.ok(hs[i].store.readGroup('customApi', 'contoso_calc').committed);
    });
  } finally { await Promise.all(rs.map((r) => r.close())); }
});

const API2 = Object.freeze({ ...API, uniqueName: 'contoso_Calc2' });
const uniqueNameOf = (r) => JSON.parse(r.body).uniquename;

test('M→C in one lease: two creates of two rows interleave in the same lease; each crossed writer and grant is refused with nothing sent, neither spent — then each genuine pair pushes once — one POST per row at the root\'s socket, both committed', async () => {
  const h = await configHarness();
  const r = await jointRoot(h, configSpec({ customApis: [API, API2] }));
  try {
    const entries = [];
    const crossed = [];
    let release;
    const entered = new Promise((resolve) => { release = resolve; });
    let done;
    const finished = new Promise((resolve) => { done = resolve; });
    let quiet;
    const during = (i) => async (entry) => {
      entries[i] = entry;
      if (entries.filter(Boolean).length === 2) release();
      await entered;
      // The other work waits until the exchange is over, so nothing it sends can be read as the exchange's.
      if (i !== 0) { await finished; return; }
      const [mine, theirs] = entries;
      const before = r.seen.length;
      for (const [writer, grant] of [[mine.writer, theirs.grant], [theirs.writer, mine.grant]]) crossed.push(await failure(writer.push(grant)));
      quiet = r.seen.slice(before);
      done();
    };
    let mark;
    await r.built.withAttempt('attempt', async () => {
      const l = r.lease();
      mark = r.seen.length;
      await Promise.all([API, API2].map((api, i) => enginePass(carried({ ...l, ops: watchedOps(l.ops, { during: during(i) }) }), l.ref.sdk, configSpec({ customApis: [api] }))));
    });
    assert.equal(crossed.length, 2);
    for (const e of crossed) assert.equal(e && e.code, TERMINAL_CODES.REFUSED, 'the other create\'s writer or grant');
    assert.deepEqual(quiet, [], 'nothing reached the socket while they were exchanged');
    const posts = r.seen.slice(mark).filter(isApiPost);
    assert.deepEqual(posts.map(uniqueNameOf).sort(), ['contoso_Calc', 'contoso_Calc2'], 'one POST per row');
    for (const key of ['contoso_calc', 'contoso_calc2']) {
      assert.equal(h.store.readGroup('customApi', key).pending, null, key);
      assert.ok(h.store.readGroup('customApi', key).committed, `${key} committed`);
    }
  } finally { await r.close(); }
});

// A Custom API bound by an earlier protected build, then declared with another description: the item is an authorised update.
const described = () => configSpec({ customApis: [{ ...API, description: 'Adds two numbers' }] });

test('C→M exact edit: the writer hands an update of a bound Custom API to the lease\'s own edit terminal — one target, its normalized id, one PATCH at the root\'s socket, saved', async () => {
  const h = await configHarness();
  await configPass(h, configSpec());
  const spec = described();
  const r = await jointRoot(h, spec);
  try {
    await r.built.withAttempt('attempt', async () => {
      const l = r.lease();
      const targets = [];
      const mark = r.seen.length;
      const result = await enginePass(carried(l), l.ref.sdk, spec, { edits: (e) => Object.freeze({ run: (target, work) => { targets.push(target); return e.run(target, work); } }) });
      const id = h.store.readGroup('customApi', 'contoso_calc').committed.root.id;
      assert.deepEqual(targets.map((t) => [t.kind, t.id]), [['customApi', id.toLowerCase()]], 'one exact target, its id normalized');
      assert.equal(result.outcome.saved.length, 1, 'saved');
      const sent = writes(r.seen.slice(mark));
      assert.deepEqual(sent.map((s) => `${s.method} ${s.path.split('?')[0].replace(/^\/api\/data\/v9\.\d/, '')}`), [`PATCH /customapis(${id.toLowerCase()})`], 'one update, at the root\'s socket');
    });
  } finally { await r.close(); }
});

test('an unlatched store: the lease\'s carrier and every entrance of its configuration input refuse protected-store-missing, unsent — never a plain push', async () => {
  const h = await configHarness();
  const spec = configSpec();
  const r = await jointRoot(h, spec, { latch: false });
  try {
    await r.built.withAttempt('attempt', async () => {
      const { ops, ref } = r.lease();
      const mark = r.seen.length;
      for (const [what, call] of [
        ['the bound view', () => ref.bound.configurationView()],
        ['the carrier', () => carriedConfiguration(ref.bound, ops)],
        ['a claim', () => ops.configuration.claimValue('token', {}, {})],
        ['a value write', () => ops.configuration.valueWrite({}, {}, {})],
        ['a create', () => ops.configuration.creates.run({ kind: 'customApi', key: 'contoso_calc', childKeys: [] }, never)],
        ['an edit', () => ops.configuration.edits.run({ kind: 'customApi', key: 'contoso_calc', id: '00000000-0000-4000-8000-000000000001' }, never)],
      ]) {
        const e = await failure((async () => call())());
        assert.equal(e && e.code, TERMINAL_CODES.STORE_MISSING, what);
      }
      assert.deepEqual(r.seen.slice(mark), [], 'nothing was sent');
    });
  } finally { await r.close(); }
});

// ---- The engine build body on the root: a web resource's create and update, and the recorded-id and draft-retry controls ----

const NO_PAGES = Object.freeze({ dispose: async () => ({}) });
const EMPTY = Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: null });
const API_ROOT = /^\/api\/data\/v9\.\d/;
const at = (r) => `${r.method} ${r.path.replace(API_ROOT, '').split('?')[0]}`;
// The build body itself (host/sdk-build.js), sealed by an engine entry pair as the root seals a lease, on the assembled root with its
// production managed maker (each create the body runs on a lease's creation port kept in `creates`, per lease: countingSeal).
// Each of `attempts` is one attempt `(build) => …`: `build(spec, opts)` runs the build's `phases` over that lease's sealed operations and the store the root latched.
// `before(dir)` prepares the workspace. `marks` holds the socket's request count at the start of each attempt.
async function bodyRoot({ spec, answer, phases, attempts, before = () => {} }) {
  const pair = createEngineEntry();
  const counting = countingSeal(pair.seal);
  const r = await secureBuildRoot({
    spec, answer, extra: { dispatch: D_KIT, managedCreate: MC_KIT }, configuration: EMPTY, seal: counting.seal,
    terminal: Object.freeze({ ...TERMINAL, runManagedFeature, protectedConfigurationFor: engineBuildParts(ORG).terminal.protectedConfigurationFor }),
  });
  const errors = [];
  const marks = [];
  const dir = makeTempDir('root-joint-body-');
  try {
    before(dir);
    const groups = openBuildBindingGroups(spec, { apply: true, env: ORG, workspaceDir: dir, appDir: dir });
    r.built.latchBindingGroups(groups);
    for (const work of attempts) {
      marks.push(r.seen.length);
      errors.push(await failure(r.built.withAttempt('attempt', (lease) => work((s, opts = {}) => pair.run(s, {
        apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORG, bindingGroups: groups, phases, genpage: NO_PAGES, warn: () => {}, ...opts,
      }, lease.ops)))));
    }
  } finally { await r.close(); }
  return { errors, creates: counting.creates.map((lease) => lease.map((t) => `${t.kind} ${t.key} ${t.id}`)), marks, dir, seen: r.seen, during: (i) => r.seen.slice(marks[i], marks[i + 1]) };
}

const WR = 'contoso_/scripts/form.js';
const WR_ROW = 'abababab-abab-4bab-8bab-abababababab';
const WR_NEW = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const wrSpec = (content, extra = {}) => configSpec({ customApis: [], webResources: [{ name: WR, type: 'js', content, ...extra }] });
// Dataverse's web resources: `rows` holds each row's content by id (its name is WR). A create answers 204 and the new row's
// address; a PATCH replaces the content; a read by id answers the row with its content (both layers share one version token).
//   GET  /webresourceset?$select=webresourceid,name,webresourcetype&$filter=name eq '<name>'   the row of that name
//   GET  /webresourceset(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=…          its saved layer
//   GET  /webresourceset(<id>)?$select=…                                                       its published layer, with content
//   GET  /RetrieveDependentComponents(…)                                                       none
function wrOrg(rows = new Map()) {
  const row = (id) => ({ '@odata.etag': 'W/"7"', webresourceid: id, name: WR, webresourcetype: 3, content: b64(rows.get(id)) });
  return (request) => {
    const p = request.path.replace(API_ROOT, '');
    if (request.method === 'GET' && p.startsWith('/webresourceset?')) return { status: 200, body: { value: [...rows.keys()].map(row) } };
    if (request.method === 'GET' && p.startsWith('/RetrieveDependentComponents')) return { status: 200, body: { value: [] } };
    const byId = /^\/webresourceset\(([0-9a-f-]{36})\)/.exec(p);
    if (byId && request.method === 'GET') return rows.has(byId[1]) ? { status: 200, body: row(byId[1]) } : { status: 404, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } };
    if (byId && request.method === 'PATCH') { rows.set(byId[1], Buffer.from(JSON.parse(request.body).content, 'base64').toString('utf8')); return { status: 204 }; }
    if (request.method === 'POST' && p === '/webresourceset') {
      rows.set(WR_NEW, Buffer.from(JSON.parse(request.body).content, 'base64').toString('utf8'));
      return { status: 204, headers: { 'OData-EntityId': `${ORG}/api/data/v9.0/webresourceset(${WR_NEW})` } };
    }
    return null;
  };
}
// The CLI hands the build no managed-artifacts store, so no binding is kept for the row: a rebuild updates it with the web resource's
// own approval (--authorize adopt:webresource:<name>), as build-model-app.js hands it.
const ADOPT = Object.freeze({ authorizedWebResourceAdoption: new Set([WR.toLowerCase()]) });
const published = (r) => /<webresource>([0-9a-f-]{36})<\/webresource>/.exec(r.body)[1];
const added = (r) => `${JSON.parse(r.body).ComponentType} ${JSON.parse(r.body).ComponentId}`;

test('a web resource on the engine body: a declared web resource is created, then its content updated with its approval, each written once through the lease SDK at the root\'s socket, published by its id and read back', async () => {
  const rows = new Map();
  const { errors, during } = await bodyRoot({
    spec: wrSpec('var a = 1;', { reconcile: 'declared' }), answer: wrOrg(rows), phases: ['web-resources'],
    attempts: [(build) => build(wrSpec('var a = 1;', { reconcile: 'declared' })), (build) => build(wrSpec('var a = 2;', { reconcile: 'declared' }), ADOPT)],
  });
  assert.deepEqual(errors, [null, null], errors.filter(Boolean).map((e) => e.stack).join('\n'));
  for (const [i, write, id] of [[0, 'POST /webresourceset', WR_NEW], [1, `PATCH /webresourceset(${WR_NEW})`, WR_NEW]]) {
    const sent = writes(during(i));
    assert.deepEqual(sent.map(at).filter((s) => /webresourceset/.test(s)), [write], `attempt ${i}: one write of the row`);
    const publish = sent.filter((r) => at(r) === 'POST /PublishXml');
    assert.deepEqual(publish.map(published), [id], `attempt ${i}: one publish, by the row's id`);
    const readBack = during(i).filter((r) => r.method === 'GET' && r.path.includes(`webresourceset(${id})`) && r.path.includes('content'));
    assert.ok(readBack.length >= 1 && during(i).indexOf(readBack.at(-1)) > during(i).indexOf(publish[0]), `attempt ${i}: read back after its publish`);
  }
  assert.deepEqual(writes(during(0)).filter((r) => at(r) === 'POST /AddSolutionComponent').map(added), [`61 ${WR_NEW}`], 'the new row joins the solution');
  assert.equal(rows.get(WR_NEW), 'var a = 2;');
});

test('the recorded-id control on the engine body: a web resource whose earlier write was not confirmed is written again by its recorded id — no lookup by name, one PATCH, published and read back, then the receipt is cleared', async () => {
  const rows = new Map([[WR_ROW, 'var a = 0;']]);
  const spec = wrSpec('var a = 1;');
  const { errors, during, dir } = await bodyRoot({
    spec, answer: wrOrg(rows), phases: ['web-resources'], attempts: [(build) => build(spec)],
    before: (d) => writeUnconfirmedWebResources(d, ORG, new Map([[WR.toLowerCase(), { name: WR, id: WR_ROW }]])),
  });
  assert.deepEqual(errors, [null], errors.filter(Boolean).map((e) => e.stack).join('\n'));
  const sent = during(0);
  assert.equal(sent.filter((r) => r.path.includes('/webresourceset?')).length, 0, 'never looked up by name');
  assert.deepEqual(writes(sent).map(at).filter((s) => /webresourceset/.test(s)), [`PATCH /webresourceset(${WR_ROW})`]);
  assert.deepEqual(writes(sent).filter((r) => at(r) === 'POST /PublishXml').map(published), [WR_ROW]);
  assert.deepEqual(writes(sent).filter((r) => at(r) === 'POST /AddSolutionComponent').map(added), [`61 ${WR_ROW}`]);
  assert.equal(rows.get(WR_ROW), 'var a = 1;');
  assert.equal(readUnconfirmedWebResources(dir, ORG).has(WR.toLowerCase()), false, 'the receipt is cleared');
});

// A declared chart created at its reserved row (createIdentity "stable-v1"). The first push's answer is lost after the row is made.
const CHART_SPEC = Object.freeze({
  solution: { uniqueName: 'ContosoStable', displayName: 'Contoso Stable', publisherPrefix: 'contoso' },
  app: { name: 'Stable Ids', uniqueName: 'contoso_stableids' }, createIdentity: 'stable-v1',
  entities: [{ schemaName: 'contoso_item', displayName: 'Item', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  charts: [{ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
});
function chartOrg() {
  let lost = false;
  return (request) => {
    const set = /EntityDefinitions\(LogicalName='(savedqueryvisualization|solution)'\)\?\$select=EntitySetName$/.exec(request.path);
    if (set) return { status: 200, body: { EntitySetName: set[1] === 'solution' ? 'solutions' : 'savedqueryvisualizations', LogicalName: set[1] } };
    if (request.method === 'POST' && /\/savedqueryvisualizations(\?|$)/.test(request.path) && !lost) { lost = true; return { drop: true }; }
    if (request.method === 'GET' && /\/savedqueryvisualizations\([0-9a-f-]{36}\)/.test(request.path)) return { status: 404, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } };
    return null;
  };
}

test('the draft-retry control on the engine body: a stable chart create whose answer is lost is pushed once through its lease\'s creation port; the next attempt keeps the local draft at the same reserved row and stops before it sends, never pushing again', async () => {
  const { errors, creates, during } = await bodyRoot({ spec: CHART_SPEC, answer: chartOrg(), phases: ['charts'], attempts: [(build) => build(CHART_SPEC), (build) => build(CHART_SPEC)] });
  assert.deepEqual(errors.map((e) => e && e.code), ['chart-write-unknown', 'create-completion-required']);
  assert.equal(creates[0].length, 1, 'one create, on the first lease\'s port');
  const id = creates[0][0].split(' ').at(-1);
  assert.deepEqual(creates.slice(1), [[]], 'the retry never reaches the next lease\'s port');
  assert.match(errors[0].message, new RegExp(`the local draft of the chart ${id} was kept`));
  assert.match(errors[1].message, new RegExp(`the local copy of the chart ${id} in the workspace holds a local create the server never acknowledged`));
  assert.deepEqual(writes(during(0)).map(at), ['POST /savedqueryvisualizations'], 'pushed once');
  assert.deepEqual(during(1).map(at), [`GET /savedqueryvisualizations(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`], 'the retry reads whether the row is there, and sends nothing');
});

// ---- M→C exits: every kind on one lease, the body itself, a lost answer, a proved no-start and an incomplete carrier ----

const ALL_SPEC = configSpec({
  environmentVariables: [{ schemaName: 'contoso_Key', type: 'secret' }],
  connectionReferences: [{ logicalName: 'contoso_sp', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' }],
  duplicateDetectionRules: [RULE],
});
const pathOf = (r) => r.path.replace(API_ROOT, '').split('?')[0];
const ROOT_POSTS = Object.freeze({ environmentVariable: '/environmentvariabledefinitions', connectionReference: '/connectionreferences', customApi: '/customapis', duplicateRule: '/duplicaterules' });
const isRootPost = (r) => r.method === 'POST' && Object.values(ROOT_POSTS).includes(pathOf(r));
const isPublish = (r) => r.method === 'POST' && /^\/duplicaterules\([0-9a-f-]{36}\)\/Microsoft\.Dynamics\.CRM\.PublishDuplicateRule$/i.test(pathOf(r));
const addedId = (r) => JSON.parse(r.body).ComponentId;

test('M→C, all four kinds on one assembled lease: a variable with its value, a connection reference, a Custom API with its parameters and a rule with its condition are each the selected port\'s own body through the lease\'s creation entrance — the reserved root and child ids, one root POST each in the solution, the children\'s membership after, all committed', async () => {
  const h = await configHarness();
  const r = await jointRoot(h, ALL_SPEC);
  try {
    const works = [];
    const selected = SELECTED.length;
    let mark;
    await r.built.withAttempt('attempt', async () => {
      const l = r.lease();
      mark = r.seen.length;
      await enginePass(carried({ ...l, ops: watchedOps(l.ops, {
        during: (entry) => { entry.from = r.seen.length; works.push(entry); },
        after: (entry) => { entry.to = r.seen.length; },
      }) }), l.ref.sdk, ALL_SPEC);
    });
    assert.equal(SELECTED.length - selected, 1, 'one selected port');
    assert.deepEqual(works.map((w) => w.desc.kind), ['environmentVariable', 'connectionReference', 'customApi', 'duplicateRule']);
    const sent = writes(r.seen.slice(mark));
    assert.equal(sent.filter(isRootPost).length, 4, 'each row posted once in the whole pass');
    assert.equal(sent.filter(isValuePost).length, 1, 'the value, once');
    assert.equal(sent.filter(isPublish).length, 1, 'the rule\'s publication, once');
    const children = [];
    for (const w of works) {
      const { kind, key } = w.desc;
      const group = h.store.readGroup(kind, key.toLowerCase());
      assert.equal(group.pending, null, kind);
      assert.ok(group.committed, `${kind} committed`);
      const { root, records } = group.committed;
      assert.equal(w.ids.id, root.id, `${kind}: the work holds the reserved root id`);
      const childIds = Object.values(w.ids.childIds);
      assert.deepEqual(records.map((x) => x.id).sort(), [root.id, ...childIds].sort(), `${kind}: the committed rows are the reserved ones`);
      assert.ok(records.every((x) => x.origin === 'created'), kind);
      const inside = writes(r.seen.slice(w.from, w.to));
      const [post, ...rest] = inside;
      assert.equal(pathOf(post), ROOT_POSTS[kind], `${kind}: its root first`);
      assert.deepEqual(header(post, 'MSCRM.SolutionUniqueName'), [SOL], `${kind}: in the lease's solution`);
      for (const id of [root.id, ...(kind === 'environmentVariable' ? [] : childIds)]) assert.ok(post.body.includes(id), `${kind}: ${id} in its root POST`);
      if (kind === 'environmentVariable') {
        assert.deepEqual(rest.map((x) => [isValuePost(x), header(x, 'MSCRM.SolutionUniqueName')]), [[true, []]], 'then its value, outside the solution header');
        assert.ok(rest[0].body.includes(childIds[0]), 'the value at its reserved id');
      } else if (kind === 'duplicateRule') {
        assert.deepEqual(rest.map((x) => [isPublish(x), header(x, 'MSCRM.SolutionUniqueName')]), [[true, []]], 'then its publication');
        assert.ok(pathOf(rest[0]).includes(root.id), 'the rule published at its id');
        children.push(...childIds);
      } else {
        assert.deepEqual(rest, [], `${kind}: nothing else inside its work`);
        if (kind === 'customApi') children.push(...childIds);
      }
    }
    assert.equal(children.length, 3, 'two parameters and a condition');
    assert.deepEqual(sent.filter((x) => pathOf(x) === '/AddSolutionComponent').map(addedId).filter((id) => children.includes(id)).sort(), [...children].sort(),
      'each child joins the solution once, under its reserved id');
  } finally { await r.close(); }
});

test('M→C from the build body itself: the engine entry pair runs the data phase over the lease\'s sealed operations, and its protected create is handed to the lease\'s creation entrance once — one POST in the solution at the root\'s socket, committed', async () => {
  const h = await configHarness();
  const spec = configSpec();
  const pair = createEngineEntry();
  const runs = [];
  const r = await jointRoot(h, spec, { pair, maker: (input) => {
    const made = PRODUCTION.configuration(input);
    return Object.freeze({ ...made, creates: Object.freeze({ run: (desc, work) => { runs.push(desc); return made.creates.run(desc, work); } }) });
  } });
  try {
    const dir = makeTempDir('root-joint-protected-body-');
    const mark = r.seen.length;
    const err = await failure(r.built.withAttempt('attempt', (lease) => pair.run(spec, {
      apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORG, phases: STAGES.data, genpage: NO_PAGES, warn: () => {}, emit: () => {},
    }, lease.ops)));
    assert.equal(err, null, err && `${err.code}: ${err.message}`);
    assert.deepEqual(runs.map((d) => [d.kind, d.key]), [['customApi', 'contoso_calc']], 'one create, through the lease\'s entrance');
    const group = h.store.readGroup('customApi', 'contoso_calc');
    assert.equal(group.pending, null);
    const posts = r.seen.slice(mark).filter(isApiPost);
    assert.equal(posts.length, 1, 'once, at the root\'s socket');
    assert.deepEqual(header(posts[0], 'MSCRM.SolutionUniqueName'), [SOL]);
    assert.ok(posts[0].body.includes(group.committed.root.id), 'at the reserved id');
  } finally { await r.close(); }
});

// One protected Custom API create on the assembled root whose first POST the socket answers with `first(req)`; then a rerun in a new
// lease. Each pass keeps its error, the ids its work held, the socket's writes and the org's own requests (what the service received).
async function lossPasses(first) {
  const h = await configHarness();
  const spec = configSpec();
  const socket = bridge(h);
  let armed = true;
  const r = await jointRoot(h, spec, { answer: async (req) => {
    if (!armed || !isApiPost(req)) return socket(req);
    armed = false;
    return first(req, socket);
  } });
  const passes = [];
  try {
    for (let i = 0; i < 2; i += 1) {
      const pass = { works: [], mark: r.seen.length, served: h.org.requests.length };
      await r.built.withAttempt('attempt', async () => {
        const l = r.lease();
        pass.err = await failure(enginePass(carried({ ...l, ops: watchedOps(l.ops, { during: (entry) => { pass.works.push(entry.ids); } }) }), l.ref.sdk, spec));
      });
      pass.sent = writes(r.seen.slice(pass.mark));
      pass.received = h.org.requests.slice(pass.served).filter(isApiPost);
      pass.group = h.store.readGroup('customApi', 'contoso_calc');
      passes.push(pass);
    }
  } finally { await r.close(); }
  return { h, passes };
}

test('M→C, a lost answer after a physical POST: the create stays pending at its reserved id on disk, and a rerun in a new lease never posts it again', async () => {
  const { h, passes: [lost, rerun] } = await lossPasses(async (req, socket) => { await socket(req); return { drop: true }; });
  assert.equal(lost.err && lost.err.code, 'configuration-incomplete');
  assert.match(lost.err.message, /customApi contoso_Calc \(create-outcome-unknown\)/);
  assert.equal(lost.sent.filter(isApiPost).length, 1, 'one request at the socket');
  assert.equal(lost.received.length, 1, 'which the service received');
  const { pending } = lost.group;
  assert.ok(pending, 'the attempt is kept');
  assert.equal(pending.root.id, lost.works[0].id, 'at the id the work held');
  assert.ok(pending.rowProtocol.rows.every((row) => row.dispatched === true), 'marked dispatched');
  assert.ok(lost.sent.filter(isApiPost)[0].body.includes(pending.root.id));
  assert.equal(h.org.rows('customapis').length, 1, 'the row landed');
  assert.ok(rerun.err, 'the rerun stops');
  assert.deepEqual(rerun.works, [], 'its create never runs');
  assert.deepEqual(rerun.sent, [], 'nothing at the socket');
  assert.deepEqual(rerun.received, []);
  assert.deepEqual(rerun.group.pending, pending, 'the kept attempt, unchanged on disk');
  assert.equal(h.org.rows('customapis').length, 1);
});

test('M→C, a proved no-start: a create the service refused unstarted is released with nothing pending, and a rerun in a new lease creates it once at the same reserved id', async () => {
  const { h, passes: [refused, rerun] } = await lossPasses(async () => ({ status: 400, headers: {}, body: { error: { code: '0x80040203', message: 'refused' } } }));
  assert.equal(refused.err && refused.err.code, 'configuration-incomplete');
  assert.match(refused.err.message, /customApi contoso_Calc \(create-refused\)/);
  assert.equal(refused.sent.filter(isApiPost).length, 1, 'one request at the socket');
  assert.deepEqual(refused.received, [], 'none the service received');
  assert.deepEqual(refused.group, { committed: null, pending: null, effects: [] }, 'nothing pending on disk');
  assert.equal(rerun.err, null, rerun.err && `${rerun.err.code}: ${rerun.err.message}`);
  assert.deepEqual(rerun.works.map((ids) => ids.id), [refused.works[0].id], 'the same reserved id');
  assert.equal(rerun.sent.filter(isApiPost).length, 1, 'posted once');
  assert.equal(rerun.received.length, 1);
  assert.equal(rerun.group.committed.root.id, refused.works[0].id, 'committed at it');
  assert.equal(h.org.rows('customapis').length, 1, 'one row in all');
});

test('M→C, an incomplete carrier: lease operations without the creation entrance are refused configuration-carrier-missing before the view is selected — nothing read, sent or stored', async () => {
  const h = await configHarness();
  const spec = configSpec();
  const r = await jointRoot(h, spec);
  try {
    await r.built.withAttempt('attempt', async () => {
      const l = r.lease();
      const { creates: _, ...partial } = l.ops.configuration;
      const selected = SELECTED.length;
      const mark = r.seen.length;
      assert.throws(() => carried({ ...l, ops: Object.freeze({ ...l.ops, configuration: Object.freeze(partial) }) }), (e) => e.code === 'configuration-carrier-missing');
      assert.equal(SELECTED.length, selected, 'no view selected');
      assert.deepEqual(r.seen.slice(mark), [], 'nothing at the socket');
    });
    assert.deepEqual(h.store.readGroup('customApi', 'contoso_calc'), { committed: null, pending: null, effects: [] }, 'nothing stored');
  } finally { await r.close(); }
});
// The view's draft-retry control on the engine body (its lost create keeps its draft and reserved id into the next lease, and a lost
// publication after an acknowledged create is sent once ever) is in build-root-stable-creates.test.js, over the same sealed root.