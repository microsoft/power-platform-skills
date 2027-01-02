'use strict'; // @test area=features layer=root kind=behaviour
// A declared form end to end on the engine route: the family's own settle (engine/features/forms/form-layout-reconcile.js reconcileDeclaredForm)
// through the REAL lease publication, managed lifecycle and dispatch over a write root on Node's HTTP, and the real binding
// store on disk (helpers/epoch-grant-lease.js). A form keeps no create receipt of its own: its apply edits the SDK workspace
// and pushes, and the contract alone records what was saved. Its membership leaves through the child the lifecycle hands the
// callback, as the build's forms phase sends it (sdk-build.js, the declared form's ensureMembership). The loopback server is a
// front over the one-row systemform store of helpers/form-store-harness.js, which the settle's own SDK reads too.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { grantLease, settled, SOL } = require('../helpers/epoch-grant-lease.js');
const { createHarness, NOTES_CLASS_ID } = require('../helpers/form-store-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { createIntentCatalog } = require('../../../../../../plugins/model-apps/engine/contract/creates-catalog.js');
const { ensureSolutionComponent } = require('../../../../../../plugins/model-apps/engine/managed/membership.js');
const { compileFormIntent } = require('../../../../../../plugins/model-apps/engine/features/forms/artifact-intent.js');
const flr = require('../../../../../../plugins/model-apps/scripts/host/form-layout-reconcile.js');

const WRITES = ['prepareAttempt', 'markSending', 'noteAttemptDispatch', 'noteDashboardCreateDraft', 'noteDashboardCreateDispatch', 'noteDashboardCreateAnswer', 'noteSaved', 'commitGroup', 'retireUnsentAttempt', 'retireProvenUnsentAttempt', 'abandonAttempt'];
const KEYED = ['noteDashboardCreateDraft', 'noteDashboardCreateDispatch', 'noteDashboardCreateAnswer', 'noteSaved'];
const FORM_TYPE = 60;

const specOf = (fields) => {
  const form = { entity: 'new_ticket', name: 'Main', formType: 'Main', layout: 'explicit', prune: false, notes: false, reconcile: 'declared',
    tabs: [{ name: 'tab_main', label: 'Overview', sections: [{ name: 'main', label: 'Main', fields }] }] };
  return {
    solution: { uniqueName: 'FormProbe', displayName: 'Form Probe', publisherPrefix: 'new' },
    app: { name: 'Form Probe', uniqueName: 'new_formprobe' },
    entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', existing: true, primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [
      { schemaName: 'new_code', displayName: 'Code', type: 'Text' }, { schemaName: 'new_area', displayName: 'Area', type: 'Text' },
    ] }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
    forms: [form],
  };
};
const SPEC = specOf(['new_name', 'new_code']);
const FORM = SPEC.forms[0];
const KEY = flr.formLayoutKey(FORM);
const catalog = () => createIntentCatalog([flr.formCatalogIntent(FORM, { solution: 'FormProbe' })]);
const FORM_ID = catalog().identityFor(flr.FAMILY, KEY).id;
const halt = (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label} did not settle (${code})`), { code, phase, cause, retry: 'never' });
const codesOf = (err) => { const out = []; for (let e = err; e && out.length < 8; e = e.cause) out.push(e.code); return out; };

// One lease, and in it `body(run, out)`: `run(spec, opts)` settles the form once, as one invocation of the forms phase does,
// with a fresh SDK over the attempt's own Dataverse client. `opts.membership(arg, m, sdk)` stands in for the build's
// membership callback (default: the build's own, through the handed child, or the run's SDK when none is handed);
// `opts.wrap(sdk)` may wrap that SDK. `out.events` are the store's writes for the attempt (a keyed note says so) and every
// request other than a read, in order; `out.calls` the membership callback's arity and what it sent.
async function lease(body, { ends = 'ok' } = {}) {
  const h = createHarness({ formId: FORM_ID });
  const out = { events: [], calls: [], applies: [], unexpected: [] };
  const ev = out.events;
  const real = {};
  const override = Object.fromEntries(WRITES.map((name) => [name, (...a) => {
    ev.push(KEYED.includes(name) ? `${name} ${a[2] ? 'keyed' : 'unkeyed'}` : name);
    return real.store[name](...a);
  }]));
  const answer = async (req, entry) => {
    if (entry.method !== 'GET') ev.push(`${entry.method} ${entry.path.split('?')[0].split('/').pop().replace(/\(.*\)$/, '')}`);
    const url = `https://contoso.crm.dynamics.com${entry.path}`;
    try {
      const r = entry.method === 'GET' ? await h.httpClient.get(url) : await h.httpClient[entry.method.toLowerCase()](url, entry.body ? JSON.parse(entry.body) : null);
      const text = r.status === 204 || r.body == null ? '' : JSON.stringify(r.body);
      return { status: r.status, headers: { ...(text ? { 'Content-Type': 'application/json' } : {}), ...(r.headers || {}) }, body: text };
    } catch (err) {
      out.unexpected.push(`${entry.method} ${entry.path}: ${err.message}`);
      return 500;
    }
  };
  try {
    await grantLease(async (ctx) => {
      real.store = ctx.real;
      const runner = ctx.lc.managed('provision');
      // What the solution holds, as the build's one read of it per run answers (sdk-build.js solutionMembers): an added form is held.
      const ids = new Set();
      const held = { has: async (id) => ids.has(id), note: (id) => ids.add(id) };
      const run = async (spec, { membership, wrap, extra = {} } = {}) => {
        const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('form-lease-')), instanceUrl: ctx.origin, httpClient: { ...ctx.view.dataverse }, languageCode: 1033 });
        await sdk.initWorkspace();
        if (wrap) wrap(sdk);
        const ensureMembership = async (arg, ...rest) => {
          const call = { arity: 1 + rest.length, sent: null };
          out.calls.push(call);
          const m = rest[0];
          if (membership) { call.sent = await settled(membership(arg, m, sdk)); return; }
          if (!arg.root || !arg.root.id) return;
          call.sent = await settled(ensureSolutionComponent(m || sdk, held, { componentId: arg.root.id, componentType: FORM_TYPE, solutionUniqueName: SOL }, { table: 'new_ticket' }));
        };
        // The lifecycle's own apply, seen: how many arguments it hands a form's apply.
        const runFeature = (args) => runner({ ...args, apply: (...a) => { out.applies.push(a.length); return args.apply(...a); } });
        return flr.reconcileDeclaredForm({
          form: spec.forms[0], spec, def: compileFormIntent(spec, spec.forms[0], { notesClassId: NOTES_CLASS_ID }), sdk, resolveExisting: async () => (h.store.row.formxml ? FORM_ID : undefined),
        }, { store: ctx.store, barrier: ctx.barrier, halt, catalog: catalog(), ensureMembership, phase: 'forms', ...extra }, runFeature).catch((err) => ({ err }));
      };
      await body(run, out, ctx);
    }, { override, answer, ends });
  } finally {
    h.cleanup();
  }
  assert.deepEqual(out.unexpected, [], 'every request the settle sent was one the form store answers');
  return out;
}
const since = (out, at) => out.events.slice(at);
const attemptsOf = (ctx) => ctx.real.snapshot().envelope.attempts;

test('a new declared form with new children on the engine route: one push, the contract\'s own keyed saved note, its add through the handed child, then the commit; no create receipt of the family\'s own', async () => {
  let group;
  let attempts;
  const out = await lease(async (run, o, ctx) => {
    const r = await run(SPEC);
    assert.equal(r.err, undefined, String(r.err && r.err.stack));
    group = ctx.real.readGroup(flr.FAMILY, KEY).committed;
    attempts = attemptsOf(ctx);
  });
  assert.deepEqual(out.events, ['prepareAttempt', 'markSending', 'noteAttemptDispatch', 'POST systemforms', 'noteSaved keyed', 'noteAttemptDispatch', 'POST AddSolutionComponent', 'commitGroup']);
  assert.deepEqual(out.applies, [1], 'a form\'s apply is handed no receipt of a dashboard');
  assert.deepEqual(out.calls, [{ arity: 2, sent: true }], 'one add, through the child the lifecycle handed');
  assert.ok(group, 'committed');
  const created = group.records.filter((x) => x.origin === 'created').map((x) => x.key);
  assert.ok(created.includes(KEY) && created.length > 1, `the root and its new children are recorded created: ${created}`);
  assert.equal(attempts.some((a) => a.dashboardCreate), false, 'no create receipt of a dashboard');
});

test('an update of a declared form, and an unchanged one, keep no create receipt: the update\'s one push is saved by the contract alone, and the unchanged form sends nothing', async () => {
  let at;
  let mid;
  let attempts;
  const out = await lease(async (run, o, ctx) => {
    assert.equal((await run(SPEC)).err, undefined);
    at = o.events.length;
    const r = await run(specOf(['new_name', 'new_code', 'new_area']));
    assert.equal(r.err, undefined, String(r.err && r.err.stack));
    mid = o.events.length;
    const again = await run(specOf(['new_name', 'new_code', 'new_area']));
    assert.equal(again.err, undefined, String(again.err && again.err.stack));
    attempts = attemptsOf(ctx);
  });
  assert.deepEqual(out.events.slice(at, mid), ['prepareAttempt', 'markSending', 'noteAttemptDispatch', 'PATCH systemforms', 'noteSaved keyed', 'commitGroup']);
  assert.deepEqual(since(out, mid).filter((e) => !/^(prepareAttempt|noteSaved|commitGroup|retire)/.test(e)), [], 'the unchanged form marks and sends nothing');
  assert.equal(out.events.some((e) => /^noteDashboardCreate/.test(e)), false, 'no dashboard create note on any run');
  assert.equal(attempts.some((a) => a.dashboardCreate), false);
  assert.ok(out.applies.every((n) => n === 1), String(out.applies));
});

const MEMBER = Object.freeze({ componentId: FORM_ID, componentType: FORM_TYPE, solutionUniqueName: SOL });
const adds = (out) => out.events.filter((e) => e === 'POST AddSolutionComponent').length;

test('a form\'s add leaves through no other sender: the build\'s own SDK, a child kept past its callback, another attempt\'s child, or its own child after a raw write of the store\'s handle — each refused unsent', async () => {
  const cases = {
    'the build\'s own SDK': async (run) => [(await run(SPEC, { membership: (arg, m, sdk) => sdk.addSolutionComponent(MEMBER) })).err, null],
    'a child kept past its callback': async (run) => {
      let kept = null;
      const r = await run(SPEC, { membership: (arg, m) => { kept = m; } });
      return [r.err, await settled(kept.addSolutionComponent(MEMBER))];
    },
    'another attempt\'s child': async (run) => {
      let kept = null;
      assert.equal((await run(SPEC, { membership: (arg, m) => { kept = m; } })).err, undefined);
      return [(await run(specOf(['new_name', 'new_code', 'new_area']), { membership: () => kept.addSolutionComponent(MEMBER) })).err, null];
    },
    'its own child after a raw write': async (run, ctx) => [(await run(SPEC, { membership: (arg, m) => {
      const a = attemptsOf(ctx).find((x) => x.sendWindow);
      ctx.real.noteAttemptDispatch(a.token, a.sendWindow.epoch);
      return m.addSolutionComponent(MEMBER);
    } })).err, null],
  };
  for (const [name, body] of Object.entries(cases)) {
    let late;
    const out = await lease(async (run, o, ctx) => { [, late] = await body(run, ctx); });
    assert.equal(adds(out), 0, `${name}: ${out.events}`);
    for (const c of out.calls) assert.notEqual(c.sent, true, `${name}: refused (${c.sent})`);
    if (late !== null) assert.notEqual(late, 204, `${name}: the kept child is refused`);
    else assert.ok(out.calls.some((c) => typeof c.sent === 'string'), `${name}: the add was asked for and refused: ${JSON.stringify(out.calls)}`);
  }
});

// The push reaches the store, then its answer is lost: the attempt is left pending, its create sent and never acknowledged.
const answerLost = (sdk) => {
  const push = sdk.pushArtifact.bind(sdk);
  sdk.pushArtifact = async (...a) => { await push(...a); throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); };
};

test('a pending form create that the next run proves without sending opens no window and claims nothing: its membership callback is handed no child', async () => {
  let at;
  let calls;
  let group;
  const out = await lease(async (run, o, ctx) => {
    const lost = await run(SPEC, { wrap: answerLost });
    assert.ok(codesOf(lost.err).includes('form-layout-write-unknown'), String(codesOf(lost.err)));
    at = o.events.length;
    calls = o.calls.length;
    // Its create was never acknowledged, so binding the proved row takes the form's adoption approval.
    const r = await run(SPEC, { extra: { authorizedAdoption: new Set([`form:${KEY}`]) } });
    assert.equal(r.err, undefined, String(r.err && r.err.stack));
    group = ctx.real.readGroup(flr.FAMILY, KEY).committed;
  });
  assert.ok(group, 'proved and committed');
  // No new attempt, window or mark for the form: its one send is the add, through the run's own SDK on today's screened
  // route (marked as any ordinary send is), and the commit.
  assert.deepEqual(since(out, at), ['noteAttemptDispatch', 'POST AddSolutionComponent', 'commitGroup']);
  assert.deepEqual(out.calls.slice(calls).map((c) => c.arity), [1], 'no child: recovery claims no send of its own');
});