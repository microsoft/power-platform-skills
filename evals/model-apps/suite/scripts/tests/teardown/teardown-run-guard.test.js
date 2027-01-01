'use strict'; // @test area=teardown layer=root kind=behaviour
// The run guard of a teardown (engine/teardown/run-guard.js): the stop rule — a protected or unresolved row this teardown owns ends the
// run at the step that met it — holds by construction, because everything effectful the runner does goes through the guard, and the
// guard runs nothing once it has recorded a survivor. Each case below is a way the rule was once broken at a call site the runner
// enforced it at by hand; a source scan proves no effectful call stands outside the guard; and a scheduling trace proves that, with no
// kind guarded (today's bundle), the guard adds no promise turn and reorders nothing.
//
// No handler is guarded on today's bundle, so the cases mark stand-in handlers `guarded: true` (scripts/tests/helpers/teardown-world.js).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planTeardown, runTeardown: productRunTeardown, KIND_HANDLERS } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
const { answeringPreflight } = require('../helpers/teardown-preflight-answers.js');
const runTeardown = answeringPreflight(productRunTeardown);
const runGuard = require('../../../../../../plugins/model-apps/engine/teardown/run-guard.js');
const { CAUSES } = require('../../../../../../plugins/model-apps/engine/teardown/delete-outcomes.js');
const records = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { widgetSpec, APP, widgetWorld, ENV } = require('../helpers/teardown-world.js');
const { unguardedEffects, missingEffectModules, RUNNERS } = require('../helpers/teardown-effects.js');

const sdkError = (code, message, status) => Object.assign(new Error(message), code ? { code } : {}, status ? { statusCode: status } : {});
const conflict = () => sdkError('VERSION_CONFLICT', 'Version conflict for savedquery/v-1: local=W/"7", server=W/"9". Re-fetch and reapply changes.', 412);
const notFound = () => sdkError(null, 'Does Not Exist', 404);
const receipt = (answer) => (answer && answer.receipt) || null;
const G = (n) => `6f3c1b2a-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VIEW = 'view "Open widgets" (new_widget)';

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contoso-teardown-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// The run's events, and a run that must not throw: every case reads the result.
const eventsOf = (run) => run.events.map((e) => e.label);

// --- order by construction ------------------------------------------------------------------------------------------------------------

test('a guarded relationship from a table to itself is never run as `table → relationship`: the plan is refused before anything is sent', async (t) => {
  const self = { relationships: [{ type: 'OneToMany', referenced: 'new_widget', referencing: 'new_widget', lookup: { schemaName: 'new_ParentWidgetId' } }] };
  const world = widgetWorld(t, {
    guarded: false,
    extra: { spec: self, handlers: (rows, writes) => ({ relationship: { guarded: true, receipt, resolve: async () => [{ id: 'rel', schemaName: 'rel' }], del: async () => { writes.push('rel'); throw conflict(); } } }) },
  });
  const kinds = planTeardown(widgetSpec(self)).map((s) => s.kind);
  assert.ok(kinds.indexOf('table') < kinds.indexOf('relationship'), 'the planner schedules a self-referencing 1:N after its table');
  const { result, line } = await world.run();
  assert.deepStrictEqual(world.writes, [], 'not the table, and not the relationship');
  assert.strictEqual(result.ok, false);
  assert.deepStrictEqual(result.survivors.map((r) => [r.outcome, r.cause]), [['unresolved', 'order-unsafe']]);
  assert.strictEqual(line(/^table /).skip, 'not-attempted');
});

test('which kinds are guarded is read once, before the first effect: a handler changed during discovery changes nothing in the run', async (t) => {
  const baseline = widgetWorld(t, { guarded: false, extra: { handlers: (rows, writes) => ({ globalChoice: { resolve: async () => [{ id: 'choice' }], del: async () => { writes.push('choice'); throw conflict(); } } }) } });
  const control = await baseline.run();
  // The view's find marks the choice's handler guarded in the table of handlers, mid-run.
  const flipped = widgetWorld(t, {
    guarded: false,
    resolveView: (rows) => { KIND_HANDLERS.globalChoice.guarded = true; return rows.has('view') ? [{ id: 'view' }] : []; },
    extra: { handlers: (rows, writes) => ({ globalChoice: { resolve: async () => [{ id: 'choice' }], del: async () => { writes.push('choice'); throw conflict(); } } }) },
  });
  const run = await flipped.run();
  assert.deepStrictEqual([flipped.writes, eventsOf(run)], [baseline.writes, eventsOf(control)], 'the run is the unguarded one');
  assert.strictEqual(run.result.survivors, undefined);
  // A resolver that marks its own handler guarded (`this.guarded = true`) is handed a frozen view: the assignment fails its step, as any
  // resolver error does, and the step is not guarded.
  const own = widgetWorld(t, {
    guarded: false,
    extra: { handlers: (rows, writes) => ({ globalChoice: { resolve: async function resolve() { this.guarded = true; return [{ id: 'choice' }]; }, del: async () => { writes.push('choice'); throw conflict(); } } }) },
  });
  const ownRun = await own.run();
  assert.strictEqual(ownRun.result.survivors, undefined);
  assert.ok(!own.writes.includes('choice'));
  assert.notStrictEqual(KIND_HANDLERS.globalChoice.guarded, true);
});

// --- listings validated to the leaf ---------------------------------------------------------------------------------------------------

test('a guarded page find that answered no complete listing — `{}`, null, a 403 — stops the run before the app is deleted', async (t) => {
  for (const answer of [() => ({}), () => null, () => { throw sdkError(null, 'Principal user is missing prvReadWebResource privilege', 403); }]) {
    const world = widgetWorld(t, {
      guarded: false,
      extra: {
        spec: APP,
        handlers: (rows, writes) => ({
          app: { resolve: async () => [{ id: 'app' }], del: async () => { writes.push('app'); } },
          genpage: { guarded: true, receipt, resolve: async () => answer(), del: async () => { writes.push('page'); return { receipt: 'deleted' }; } },
        }),
      },
    });
    const { result } = await world.run({ workspaceDir: workspace(t) });
    assert.deepStrictEqual(world.writes, [], String(answer));
    assert.strictEqual(result.ok, false);
    assert.deepStrictEqual(result.survivors.map((r) => [r.outcome, r.cause]), [['unresolved', 'resolve-unproven']], String(answer));
  }
});

test('a guarded listing whose kept rows are not whole rows — `kept: [{}]`, `kept: [null]` — is unresolved, not a list of reasons', async (t) => {
  for (const kept of [[{}], [null], [{ id: 'v', name: 'v' }]]) {
    const world = widgetWorld(t, { resolveView: () => ({ items: [], kept }) });
    const { result } = await world.run();
    assert.deepStrictEqual(world.writes, [], JSON.stringify(kept));
    assert.deepStrictEqual(result.survivors, [{ step: VIEW, id: null, outcome: 'unresolved', cause: 'resolve-unproven' }]);
  }
});

test('an ambiguous 400 — "failed to verify whether the component is system-managed" — is unresolved and stops the run, never "undeletable"', async (t) => {
  const world = widgetWorld(t, { viewDelete: [sdkError(null, 'Failed to verify whether the component is system-managed', 400)] });
  const { result } = await world.run();
  assert.deepStrictEqual(world.writes, ['view']);
  assert.deepStrictEqual(result.survivors.map((r) => [r.id, r.outcome, r.cause]), [['view', 'unresolved', 'ambiguous']]);
  assert.ok(['table', 'choice', 'solution'].every((r) => world.rows.has(r)));
});

// --- evidence --------------------------------------------------------------------------------------------------------------------------

// The guarded page step: two pages, the first deleted with its receipt, the second refused; `afterRefusal` runs once the refusal is sent.
function pagesWorld(t, { dir, afterRefusal = () => {} }) {
  const app = planTeardown(widgetSpec(APP)).find((s) => s.kind === 'genpage').target.appUnique;
  records.recordPagePending(dir, app, 'one', G(1), 'One', ENV, 'a'.repeat(64));
  records.recordPagePending(dir, app, 'two', G(2), 'Two', ENV, 'b'.repeat(64));
  const world = widgetWorld(t, {
    views: [],
    extra: {
      spec: APP,
      handlers: (rows, writes) => ({
        genpage: {
          guarded: true,
          receipt,
          resolve: async () => [{ id: G(1), key: 'one', name: 'One' }, { id: G(2), key: 'two', name: 'Two' }],
          del: async (sdk, item) => {
            writes.push(item.id);
            if (item.id === G(1)) return { receipt: 'deleted' };
            afterRefusal();
            throw conflict();
          },
        },
      }),
    },
  });
  return { world, app };
}
const formScan = { dataverse: { get: async () => ({ status: 200, body: { value: [] } }) } };

test('page bookkeeping cannot lose a survivor: a workspace write that fails after page B is refused leaves B in the result, and nothing after it is sent', async (t) => {
  const dir = workspace(t);
  let failWrites = false;
  const original = fs.unlinkSync;
  fs.unlinkSync = (p, ...rest) => {
    if (failWrites && path.resolve(String(p)).toLowerCase().startsWith(path.resolve(dir).toLowerCase())) throw Object.assign(new Error(`EACCES: permission denied, unlink '${p}'`), { code: 'EACCES' });
    return original.call(fs, p, ...rest);
  };
  t.after(() => { fs.unlinkSync = original; });
  const { world, app } = pagesWorld(t, { dir, afterRefusal: () => { failWrites = true; } });
  const { result } = await world.run({ workspaceDir: dir, sdk: formScan });
  assert.deepStrictEqual(world.writes, [G(1), G(2)], 'not the table, the choice or the solution');
  assert.deepStrictEqual(result.survivors.map((r) => [r.id, r.outcome]), [[G(2), 'protected']]);
  assert.deepStrictEqual(result.settled, [{ step: 'generative pages proven for this app', id: G(1) }], 'what was settled before the stop is said so');
  assert.deepStrictEqual([...records.readPendingCreations(dir, app, ENV).keys()], ['two'], 'page A\'s evidence was settled before B was sent');
});

test('a pending create is consumed only by a delete the service acknowledged: an unguarded page found absent keeps it when a later step stops the run', async (t) => {
  const dir = workspace(t);
  const app = planTeardown(widgetSpec(APP)).find((s) => s.kind === 'genpage').target.appUnique;
  records.recordPagePending(dir, app, 'one', G(1), 'One', ENV, 'a'.repeat(64));
  const world = widgetWorld(t, {
    viewDelete: [conflict()],
    extra: {
      spec: APP,
      handlers: (rows, writes) => ({
        genpage: { resolve: async () => [{ id: G(1), key: 'one', name: 'One' }], confirmAbsent: async () => true, del: async (sdk, item) => { writes.push(item.id); throw notFound(); } },
      }),
    },
  });
  const { result } = await world.run({ workspaceDir: dir, sdk: formScan });
  assert.deepStrictEqual(result.survivors.map((r) => r.id), ['view']);
  assert.deepStrictEqual([...records.readPendingCreations(dir, app, ENV).keys()], ['one'], 'a 404 the read confirmed is not this run\'s delete: the request may still land');
});

// --- one id, one attempt ---------------------------------------------------------------------------------------------------------------

test('an id an unguarded step sent a delete is not sent again by a guarded one: the run-wide map is consulted by every handler', async (t) => {
  const world = widgetWorld(t, {
    guarded: false,
    resolveView: (rows) => (rows.has('view') ? [{ id: G(7) }] : []),
    extra: { handlers: (rows, writes) => ({ globalChoice: { guarded: true, receipt, resolve: async () => [{ id: G(7).toUpperCase() }], del: async () => { writes.push('choice'); return { receipt: 'deleted' }; } } }) },
  });
  const { result, line } = await world.run();
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  assert.deepStrictEqual(world.writes, [G(7), 'table', 'solution']);
  assert.match(line(/^global choice /).label, /1 already handled/);
});

// --- nothing after the stop ------------------------------------------------------------------------------------------------------------

test('after the stop, a form deferred to the tables step is not read again', async (t) => {
  const two = { entities: [widgetSpec().entities[0], { schemaName: 'new_gadget', primaryAttribute: { schemaName: 'new_name' }, columns: [] }] };
  const [first] = planTeardown(widgetSpec(two)).filter((s) => s.kind === 'table').map((s) => s.target.logical);
  const spec = { ...two, forms: [{ entity: first, name: 'Main' }] };
  const reads = [];
  const world = widgetWorld(t, {
    guarded: false,
    extra: {
      spec,
      handlers: (rows, writes) => ({
        form: { resolve: async () => [{ id: G(3), entity: first }], del: async () => { writes.push('form'); throw Object.assign(new Error('the last active Main form'), { lastMainFormRefusal: { id: G(3), entity: first } }); } },
        table: { guarded: true, receipt, resolve: async (sdk, target) => [{ id: target.logical }], del: async (sdk, item) => { writes.push(item.id); if (item.id !== first) throw conflict(); return { receipt: 'deleted' }; } },
      }),
    },
  });
  const { result } = await world.run({ sdk: { dataverse: { get: async (...a) => { reads.push(a); return { status: 404, body: {} }; } } } });
  assert.strictEqual(result.survivors.length, 1);
  assert.deepStrictEqual(reads.filter(([path]) => path.includes(`(${G(3)})`)), [], 'no saved-layer or published-layer read of the deferred form');
});

test('after the stop, a reset that queued its table\'s publish is not published; it is said to stay saved', async (t) => {
  const spec = {
    entities: [widgetSpec().entities[0], { schemaName: 'new_part', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    relationships: [{ type: 'OneToMany', referenced: 'new_widget', referencing: 'new_part', lookup: { schemaName: 'new_WidgetId' } }],
  };
  assert.ok(planTeardown(widgetSpec(spec)).some((s) => s.kind === 'resetDefaultViews'));
  const published = [];
  const warnings = [];
  const world = widgetWorld(t, {
    guarded: false,
    extra: {
      spec,
      handlers: (rows, writes) => ({
        resetDefaultViews: {
          guarded: true,
          receipt,
          resolve: async (sdk, target) => [{ id: target.entityLogical }],
          del: async (sdk, item, ctx) => { writes.push('reset'); ctx.owedByTable.set(item.id, { table: item.id, type: 'view', id: 'view0' }); return {}; },
        },
      }),
    },
  });
  const publish = async (...a) => { published.push(a); return {}; };
  const sdk = { publishArtifact: publish, publishArtifacts: publish, enrichDefaultViews: async () => ({}), resolveArtifact: async () => [] };
  const result = await runTeardown(widgetSpec(spec), { apply: true, env: ENV }, { sdk, emit: () => {}, warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(result.survivors.map((r) => [r.outcome, r.cause]), [['unresolved', 'receipt-unproven']]);
  assert.deepStrictEqual(published, []);
  assert.match(warnings.join('\n'), /saved and was not published: the teardown stopped/);
});

test('a callback that throws after the stop cannot drop the survivor: the run returns its result, survivors and all', async (t) => {
  const world = widgetWorld(t, { viewDelete: [conflict()] });
  const emit = (e) => { if (e.skip === 'not-attempted') throw new Error('the reporter failed'); };
  const result = await runTeardown(widgetSpec(), { apply: true, env: ENV }, { sdk: { resolveArtifact: async () => [] }, emit });
  assert.deepStrictEqual(world.writes, ['view']);
  assert.strictEqual(result.ok, false);
  assert.deepStrictEqual(result.survivors.map((r) => [r.id, r.outcome]), [['view', 'protected']]);
  assert.ok(result.errors.some((e) => e.message === 'the reporter failed'));
});

// --- the proof by source -----------------------------------------------------------------------------------------------------------------

const PLUGIN = path.join(PLUGIN_ROOT);
const source = (file) => fs.readFileSync(path.join(PLUGIN, file), 'utf8');
const [BINDING, APPLY, RUN] = RUNNERS;

test('every effectful call of the runner stands inside the run guard: the source scan finds none outside it', () => {
  assert.deepStrictEqual(RUNNERS, ['scripts/host/sdk-teardown.js', 'engine/teardown/apply.js', 'engine/teardown/run.js']);
  for (const file of RUNNERS) assert.deepStrictEqual(unguardedEffects(source(file), file), [], file);
});

test('the scan sees a raw send, read or write planted outside the guard, and a helper that hides one', () => {
  const src = source(APPLY);
  const at = 'async function runTeardownSteps(spec, opts, deps, deferredResetPublishes, guard, checked, holder) {';
  assert.ok(src.includes(at));
  const plant = (code, extra = '') => unguardedEffects(src.replace(at, `${at}\n  ${code}`) + extra, APPLY).map((f) => f.site);
  assert.deepStrictEqual(plant("await sdk.deleteRecord('savedquery', 'x');"), ['sdk.deleteRecord(…)']);
  assert.deepStrictEqual(plant("await sdk.dataverse.get('x');"), ['sdk.dataverse.get(…)']);
  // A member read where the SDK places it (engine/support/sdk-families.js) is the same call on the SDK; the families alone are not one.
  assert.deepStrictEqual(plant("await familiesOf(sdk).records.queryRecords('role', {});"), ['familiesOf(sdk).records.queryRecords(\u2026)']);
  assert.deepStrictEqual(plant("if (typeof familiesOf(sdk).records.queryRecords !== 'function') return;"), []);
  // A record function the factory takes from the page-ownership records it makes over its ports.
  assert.deepStrictEqual(plant('completePageDeletions(opts.workspaceDir, spec, [], opts.env);'), ['completePageDeletions']);
  assert.deepStrictEqual(plant("await guard.handler('view').del(sdk, {});"), ['.del(…)']);
  assert.deepStrictEqual(plant('await GUARDED_HANDLERS.view.del(sdk, {});'), ['.del(…)']);
  assert.deepStrictEqual(plant('const later = settleDeferredResetPublishes;'), ['settleDeferredResetPublishes']);
  assert.deepStrictEqual(plant('await sneak(sdk);', '\nfunction sneak(sdk) { return sdk.deleteRecord(\'x\', \'y\'); }\n'), ['sdk.deleteRecord(…)']);
  // The same helper called only inside the guard is contained.
  assert.deepStrictEqual(plant("await guard.effect('delete', () => sneak(sdk));", '\nfunction sneak(sdk) { return sdk.deleteRecord(\'x\', \'y\'); }\n'), []);
  assert.deepStrictEqual(plant("await someOtherModule.remove(sdk, 'x');"), ['remove(sdk, …)']);
  // An app delete that bypasses its sitemap proof: imported from an effect module that now lives in engine/, so a stale
  // EFFECT_MODULES entry for its old path would leave it unseen.
  assert.deepStrictEqual(plant("await deleteAppWithoutSitemap(dv, 'x');"), ['deleteAppWithoutSitemap']);
  // A helper declared in the factory's body is the module's own: one that hides a send and is called outside the guard is seen in it,
  // and the factory itself never counts as a contained helper.
  const factoryAt = 'function createTeardownApply(ports) {';
  assert.ok(src.includes(factoryAt));
  const inFactory = (helper, call) => unguardedEffects(src.replace(factoryAt, `${factoryAt}\n  ${helper}`).replace(at, `${at}\n  ${call}`), APPLY);
  assert.deepStrictEqual(inFactory("function hide(sdk) { return sdk.deleteRecord('x', 'y'); }", 'await hide(sdk);').map((f) => [f.site, f.in]), [['sdk.deleteRecord(…)', 'hide']]);
  assert.deepStrictEqual(inFactory("function hide(sdk) { return sdk.deleteRecord('x', 'y'); }", "await guard.effect('delete', () => hide(sdk));"), []);
});

test('the scan sees an effect planted in the run or the binding outside the guard', () => {
  const src = source(RUN);
  const at = 'async function runTeardown(spec, opts = {}, deps = {}) {';
  assert.ok(src.includes(at));
  const plant = (code) => unguardedEffects(src.replace(at, `${at}\n  ${code}`), RUN).map((f) => f.site);
  assert.deepStrictEqual(plant('fence.open({ environment: opts.env, spec });'), ['fence.open(…)']);
  assert.deepStrictEqual(plant('views.stopHeld(null, {}, {});'), ['views.stopHeld(…)']);
  assert.deepStrictEqual(plant('await deps.sdk.deleteRecord(\'x\', \'y\'); const sdk = deps.sdk; await sdk.deleteRecord(\'x\', \'y\');'), ['sdk.deleteRecord(…)']);
  assert.deepStrictEqual(plant("await KIND_HANDLERS.view.del(deps.sdk, {});"), ['.del(…)']);
  // The binding hands the fence over as a port, which the run calls inside the guard; a call of it in the binding itself is seen.
  const binding = source(BINDING);
  const handed = 'module.exports = {';
  assert.ok(binding.includes(handed));
  assert.deepStrictEqual(unguardedEffects(binding.replace(handed, `openStandaloneManagedFence({ spec: {} });\n${handed}`), BINDING).map((f) => f.site), ['openStandaloneManagedFence']);
  assert.throws(() => unguardedEffects(src, 'scripts/lib/other.js'), /needs the scanned file's path/);
});

test('every effect module the scan lists exists, and one left at a moved module\'s old path is named: the scan never silently loses it', () => {
  assert.deepStrictEqual(missingEffectModules(), []);
  // The old path is assembled from parts: a search-and-replace of moved paths would rewrite a literal one to the module's new
  // home, which would turn this into a list of two existing files.
  const oldPath = ['scripts', 'lib', 'app-sitemap-dangling.js'].join('/');
  assert.deepStrictEqual(missingEffectModules([oldPath, 'engine/features/app/app-sitemap-dangling.js']), [oldPath]);
});

// --- today: a pass-through ---------------------------------------------------------------------------------------------------------------

// The trace of one unguarded run: each handler call, and the ticks of a microtask ticker running alongside. A promise turn added or
// removed anywhere in the run moves a call relative to the ticks; the order of the calls is in it too.
async function traceOf(t, effect) {
  const original = runGuard.createRunGuard;
  if (effect) {
    runGuard.createRunGuard = (...a) => {
      const g = original(...a);
      return Object.create(g, { effect: { value: effect(g) } });
    };
  }
  try {
    const trace = [];
    const world = widgetWorld(t, { guarded: false, views: ['v1', 'v2'], viewDelete: [undefined, conflict()], extra: { spec: APP } });
    for (const [kind, h] of Object.entries(KIND_HANDLERS)) {
      KIND_HANDLERS[kind] = { ...h, resolve: async (...a) => { trace.push(`${kind}.resolve`); return h.resolve(...a); }, del: async (...a) => { trace.push(`${kind}.del`); return h.del(...a); } };
    }
    let ticks = 0;
    const tick = () => { if (ticks++ < 4000) { trace.push('.'); queueMicrotask(tick); } };
    queueMicrotask(tick);
    const { result } = await world.run();
    ticks = Infinity;
    return { trace: trace.join(' ').replace(/(?:\. )+/g, (m) => `${m.length / 2}x `), result };
  } finally {
    runGuard.createRunGuard = original;
  }
}

test('with no kind guarded the guard is a pass-through: no promise turn added, nothing reordered — and an added turn would show', async (t) => {
  const real = await traceOf(t, null);
  const raw = await traceOf(t, () => (kind, fn) => fn());
  const turn = await traceOf(t, () => (kind, fn) => { const v = fn(); return v && typeof v.then === 'function' ? v.then(async (x) => { await null; return x; }) : v; });
  assert.ok(/view\.del/.test(real.trace) && /table\.del/.test(real.trace), real.trace);
  assert.strictEqual(real.trace, raw.trace);
  assert.deepStrictEqual(real.result, raw.result);
  assert.notStrictEqual(turn.trace, real.trace, 'the control — one more turn per effect — is seen');
});

test('the guard runs nothing once stopped, and keeps every survivor it was told of', () => {
  const guard = runGuard.createRunGuard({ handlers: { view: { guarded: true } } });
  let ran = 0;
  assert.strictEqual(guard.effect('read', () => { ran += 1; return 'x'; }), 'x');
  guard.stop([{ step: VIEW, id: 'v', outcome: 'protected', cause: 'changed-since-read' }]);
  assert.ok(runGuard.isStopped(guard.effect('delete', () => { ran += 1; })));
  guard.raise(Object.assign(new Error('later'), { survivorRows: [{ step: 'table', id: null, outcome: 'unresolved', cause: 'step-failed' }] }));
  guard.raise(new Error('a throw with no rows'));
  assert.strictEqual(ran, 1);
  assert.deepStrictEqual(guard.survivors().map((r) => [r.step, r.outcome, r.cause]), [[VIEW, 'protected', 'changed-since-read'], ['table', 'unresolved', 'step-failed']]);
  assert.strictEqual(CAUSES['step-failed'].outcome, 'unresolved');
});
