'use strict'; // @test area=build layer=entry kind=pin
// The build route a run takes is decided once, at the entrance of runBuildCommand (build-model-app.js, engine/build/host-select.js), from
// the invocation alone: an apply without a push preview takes the engine route, a plan and a preview (no --apply) the plan host
// (host/build-plan-host.js), and an apply asking for a push preview is refused before anything runs.
// These tests drive the real entry over the build-command harness with the selection left to the product, as a maker's run has it. This
// file never requires host/engine-build-host.js itself, so the module cache can tell whether anything else did.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { appFolder: folderFor, command } = require('../helpers/build-command-harness.js');
const { engineEntryOver, tokenFor, ENVIRONMENT } = require('../helpers/engine-entry-route.js');
const { spec: oracleSpec } = require('../helpers/route-oracle-org.js');
const { buildHostOf } = require('../../../../../../plugins/model-apps/engine/build/host-select.js');

const ENGINE_HOST_MODULE = path.join(PLUGIN_ROOT, 'scripts', 'host', 'engine-build-host.js');

const SPEC = {
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
  app: { name: 'Route Probe' },
  entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
};

// A plan is a run without --apply; a preview is the push preview, asked for with or without --apply.
const OPERATIONS = [
  ['an apply', { apply: true }],
  ['a plan', { apply: false }],
  ['a preview', { apply: false, previewPush: true }],
  ['an apply asking for a preview push', { apply: true, previewPush: true }],
];

const eligible = (opts) => opts.apply === true && opts.previewPush !== true;
// What a selection may look at beyond whether a host is named: whether the run is an apply without a push preview and, when it is not,
// whether it is an apply at all (a plan or a preview goes to the plan host).
const ELIGIBILITY = ['input get opts', 'opts get apply', 'opts get previewPush'];
const selectionReads = (opts) => ['input own host', ...(opts.apply === true ? ELIGIBILITY : ELIGIBILITY.slice(0, 2)), ...(eligible(opts) ? [] : ['opts get apply'])];
const PLAN_DOUBLE = 'plan-host-double';

// Every look the command takes at its input and the input's options: the property read, a presence check and a key listing, in order.
function traced(target, log, at) {
  return new Proxy(target, {
    get(t, key, receiver) { log.push(`${at} get ${String(key)}`); return Reflect.get(t, key, receiver); },
    has(t, key) { log.push(`${at} has ${String(key)}`); return Reflect.has(t, key); },
    getOwnPropertyDescriptor(t, key) { log.push(`${at} own ${String(key)}`); return Reflect.getOwnPropertyDescriptor(t, key); },
    ownKeys(t) { log.push(`${at} keys`); return Reflect.ownKeys(t); },
  });
}

// One run of the real entry with no host given (or with `host`, when one is): what it read of its input, which doubles ran, how often the
// engine host's and the plan host's modules were asked for through the command's own require, what the plan host's double was asked to
// make (it refuses with PLAN_DOUBLE, so nothing is sent), and the outcome.
async function runAt(opts, { host } = {}) {
  const folder = folderFor(SPEC);
  let engineAsked = 0;
  let planAsked = 0;
  const planMade = [];
  const planBuildHost = Object.freeze({ make: async (made) => { planMade.push(made); throw Object.assign(new Error('the plan host double makes nothing'), { code: PLAN_DOUBLE }); } });
  const run = command(folder, { apply: opts.apply, modules: {
    './host/engine-build-host.js': new Proxy({}, { get: () => { engineAsked += 1; return undefined; } }),
    './host/build-plan-host.js': new Proxy({}, { get: (_t, key) => { planAsked += 1; return key === 'planBuildHost' ? planBuildHost : undefined; } }),
  } });
  const reads = [];
  const input = traced({
    env: 'https://contoso.crm.dynamics.com', spec: JSON.parse(JSON.stringify(SPEC)), languageCode: undefined, changedOnly: false,
    workspaceDir: folder.workspaceDir, acknowledgeQuarantined: undefined,
    opts: traced({ ...opts, appDir: folder.appDir, workspaceDir: folder.workspaceDir }, reads, 'opts'),
    ...(host === undefined ? {} : { host }),
  }, reads, 'input');
  let outcome;
  try {
    const out = await run.cli.exports.runBuildCommand(input);
    outcome = { ok: out.ok, code: out.code };
  } catch (error) {
    outcome = { threw: error && error.code };
  }
  return { reads, calls: run.calls, engineAsked, planAsked, planMade, outcome };
}

test('loading the build command does not load the engine host', () => {
  command(folderFor(SPEC));
  assert.strictEqual(require.cache[ENGINE_HOST_MODULE], undefined, 'host/engine-build-host.js is not in the module cache after the command loads');
});

// A run's reads of its input with the selection's own taken out: its look at whether a host is named and the reads straight after it that
// are a prefix of `selection` (whether the run is an apply without a push preview, or the named host).
function withoutSelection(reads, selection) {
  const at = reads.indexOf('input own host');
  assert.ok(at >= 0, 'the selection looked at whether a host is named');
  let end = at + 1;
  while (end - at - 1 < selection.length && reads[end] === selection[end - at - 1]) end += 1;
  return [...reads.slice(0, at), ...reads.slice(end)];
}

// An apply asking for a push preview (which the command line refuses before it gets here) has no host: it is refused at the entrance,
// before the sign-in check, and nothing is read of its input after the selection's own reads.
test('an apply asking for a push preview is refused before anything runs: neither the engine nor the plan host is asked for', async () => {
  for (const [what, opts] of OPERATIONS.filter(([, o]) => o.apply === true && !eligible(o))) {
    const seen = await runAt(opts);
    assert.deepStrictEqual([seen.engineAsked, seen.planAsked], [0, 0], `${what}: no host is asked for`);
    assert.deepStrictEqual(seen.calls, [], `${what}: no sign-in check, no language read, no SDK`);
    assert.deepStrictEqual(seen.outcome, { threw: 'build-host-refused' }, `${what}: refused`);
    assert.deepStrictEqual(seen.reads.slice(seen.reads.indexOf('input own host')), selectionReads(opts), `${what}: nothing is read after the selection`);
  }
  assert.strictEqual(require.cache[ENGINE_HOST_MODULE], undefined, 'host/engine-build-host.js was never loaded by any run');
});

test('an unnamed apply asks for the engine host once, and the command makes no SDK of its own', async () => {
  const seen = await runAt({ apply: true });
  assert.strictEqual(seen.engineAsked, 1, 'the engine host is asked for, once');
  assert.strictEqual(seen.planAsked, 0, 'the plan host is not asked for');
  assert.ok(!seen.calls.includes('sdk'), `the command's own SDK is never made (${seen.calls.join(', ')})`);
});

// A plan and a preview go to the plan host: it is asked for once and makes the run's SDKs itself, so the command makes none of its own
// (the double refuses, so the run ends there with its code).
test('an unnamed plan or preview asks for the plan host once, never the engine host, and the command makes no SDK of its own', async () => {
  for (const [what, opts] of OPERATIONS.filter(([, o]) => o.apply !== true)) {
    const seen = await runAt(opts);
    assert.deepStrictEqual([seen.engineAsked, seen.planAsked, seen.planMade.length], [0, 1, 1], `${what}: the plan host is asked for and made once`);
    assert.strictEqual(seen.planMade[0].previewPush, opts.previewPush === true, `${what}: the plan host is told whether to preview`);
    assert.ok(!seen.calls.includes('sdk'), `${what}: the command's own SDK is never made (${seen.calls.join(', ')})`);
    assert.deepStrictEqual(seen.outcome, { threw: PLAN_DOUBLE }, `${what}: the plan host's refusal is the run's`);
  }
  assert.strictEqual(require.cache[ENGINE_HOST_MODULE], undefined, 'host/engine-build-host.js was never loaded by any run');
});

// What the selection looks at: whether a host is named and, for an unnamed run, whether it is an apply without a push preview.
test('the selection looks only at whether a host is named and whether the run is an apply without a push preview', () => {
  for (const [what, opts] of OPERATIONS) {
    const looked = [];
    const engine = Object.freeze({});
    const plan = Object.freeze({});
    let chosen;
    try { chosen = buildHostOf(traced({ opts: traced({ ...opts }, looked, 'opts') }, looked, 'input'), { engine: () => engine, plan: () => plan }); } catch (error) { chosen = error.code; }
    const expected = eligible(opts) ? 'engine' : opts.apply === true ? 'refused' : 'plan';
    assert.strictEqual(chosen, { engine, plan, refused: 'build-host-refused' }[expected], `${what}: ${expected}`);
    assert.deepStrictEqual(looked, selectionReads(opts), `${what}: ${looked.join(', ')}`);
  }
});

// A caller that names any host but the engine host is refused, whatever the operation: nothing runs and the plan host is not asked for.
test('a run naming a host that is not the engine host is refused before anything runs, and the selection looks only at that host', async () => {
  for (const [what, opts] of OPERATIONS) {
    const looked = [];
    const named = Object.freeze({ make: async () => { throw new Error('never made'); } });
    assert.throws(() => buildHostOf(traced({ host: named, opts: traced({ ...opts }, looked, 'opts') }, looked, 'input'), { engine: () => Object.freeze({}), plan: () => { throw new Error('not asked'); } }), { code: 'build-host-refused' }, what);
    assert.deepStrictEqual(looked, ['input own host', 'input get host'], `${what}: only the named host is looked at`);
    const lookalike = await runAt(opts, { host: Object.freeze({}) });
    assert.deepStrictEqual(lookalike.calls, [], `${what} naming a look-alike host: nothing ran`);
    assert.strictEqual(lookalike.outcome.threw, 'build-host-refused', `${what} naming a look-alike host: refused as before`);
  }
});

test('an apply started at the real entry runs on the engine host: one production root over its parts, the real body on the root\'s socket, and on the command\'s own path only the sign-in check and the language read', async (t) => {
  const route = engineEntryOver(t);
  const { run, fixture, result } = route.main(oracleSpec(), { argv: ['--publish', '--non-interactive'] });
  const settled = await result;
  assert.deepStrictEqual(settled, { exitCode: 0 }, `the run ends well (${run.cli.stderrText().slice(-400)})`);
  assert.strictEqual(run.printed.ok, true, 'it prints a success');
  assert.deepStrictEqual(fixture.log.parts, [[ENVIRONMENT]], 'the production parts are made once, for the environment');
  assert.strictEqual(fixture.log.roots.length, 1, 'one root is made');
  assert.strictEqual(fixture.log.ends.length, 1, 'and ended once');
  assert.deepStrictEqual(run.calls, ['language', 'baseline'], 'the command\'s own SDK is never made');
  assert.deepStrictEqual(route.signIn, ['auth', 'WhoAmI'], 'the command\'s own path sends only the sign-in check\'s identity read');
  assert.ok(route.wire.some((r) => r.method === 'POST' && /PublishXml/.test(r.url)), 'the body\'s requests reach the root\'s socket');
  assert.deepStrictEqual(route.wire.filter((r) => r.headers.Authorization !== `Bearer ${tokenFor(ENVIRONMENT)}`), [], 'every request on the socket carries the environment\'s own token');
  assert.strictEqual(route.ambientSockets.attempts, 0, 'nothing opened a connection of its own');
  assert.deepStrictEqual(route.org.unexpected, [], 'the organisation answered every request it was sent');
});
