'use strict'; // @test area=build layer=entry kind=behaviour
// What the engine route owes a maker's run when it is reached from the real entry (main(), runBuildCommand) on the engine route, with
// the real body (host/sdk-build.js) on the production root and its production parts over an in-memory socket
// (helpers/engine-entry-route.js). Each test names the behaviour the route keeps at the entry, where the root's own tests pin it on
// a witness or over doubles.
//
// The run's publication barriers are counted from their one factory. The body (host/sdk-build.js) and the write parts
// (host/build-write-parts.js) take `createPublicationBarrier` when they are loaded, so the count is installed here, before anything
// that loads them; each test file runs in its own process, so no other file sees it.
const barrierModule = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const barriersMade = [];
const createBarrier = barrierModule.createPublicationBarrier;
barrierModule.createPublicationBarrier = (...args) => {
  const barrier = createBarrier(...args);
  barriersMade.push({ barrier, by: String(new Error().stack).split('\n')[2] || '' });
  return barrier;
};
// The same way, the body's opening of a plain dashboard's publication is heard (it takes `openPlainDashboardPublication` when it is
// loaded): `onPlainOpened` sees what the body hands it — the root's ordinary port and the run's barrier — and changes nothing.
const plainModule = require('../../../../../../plugins/model-apps/scripts/host/dashboard-plain-publication.js');
const openPlain = plainModule.openPlainDashboardPublication;
let onPlainOpened = null;
plainModule.openPlainDashboardPublication = (args) => {
  if (onPlainOpened) onPlainOpened(args);
  return openPlain(args);
};

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { test } = require('node:test');
const assert = require('node:assert');
const realSdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { openBuildBindingGroups } = realSdkBuild;
const { describeWithheld } = barrierModule;
const { appFolder } = require('../helpers/build-command-harness.js');
const { engineHostOver } = require('../helpers/engine-host-fixture.js');
const { workspaceParent } = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
const realJournal = require('../../../../../../plugins/model-apps/scripts/host/build-journal.js');
const entry = require('../helpers/engine-entry-route.js');
const { engineEntryOver, tokenFor, ENVIRONMENT, POWER_APPS, PUBLISH, RESUME_ARGV, mainRun, todayRun, ok, bindingStore, ruleSpec, workflowsOn, PROJECT, plainDashboardSpec, dashboardCreates, dashboardJournal } = entry;
const { CONNECTION, SHAREPOINT, INVENTORY, inventorySpec, platformOn, processesStarted } = entry;
const { connectionRow } = require('../helpers/fake-power-platform.js');
const { linesOf, ORACLE } = require('../helpers/route-oracle-kit.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');
const org = require('../helpers/route-oracle-org.js');
const { createWorkflowWire } = require('../helpers/workflow-wire.js');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { haltDisplay } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');

// Each non-GET request on the wire, keyed `METHOD collection` (the path's first segment, without its key or query).
function writesOf(wire) {
  const counts = {};
  for (const w of wire) {
    if (w.method === 'GET') continue;
    const k = `${w.method} ${w.url.replace(/^.*\/api\/data\/v9\.\d\//, '').replace(/[(?].*$/, '')}`;
    counts[k] = (counts[k] || 0) + 1;
  }
  return counts;
}

const ITEM = { schemaName: 'contoso_item', displayName: { 1033: 'Item' }, pluralName: 'Items', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['A', 'B'] }] };
// Two declared views on one table and one on another, a chart, a declared main form and a declared dashboard, made at stable ids; a
// localized label and the dashboard's tile captions are two readers of the provisioned languages.
const declaredSpec = () => org.spec({
  minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [PROJECT, ITEM],
  views: [
    { entity: 'contoso_project', name: 'Open Projects', reconcile: 'declared', columns: ['contoso_name', 'contoso_status'] },
    { entity: 'contoso_project', name: 'All Projects', reconcile: 'declared', columns: ['contoso_name'] },
    { entity: 'contoso_item', name: 'Items', reconcile: 'declared', columns: ['contoso_name', 'contoso_kind'] },
  ],
  charts: [{ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' }],
  forms: [{ entity: 'contoso_project', name: 'Project', layout: 'explicit', reconcile: 'declared', tabs: [{ label: 'General', sections: [{ label: 'Details', fields: ['contoso_name', 'contoso_status'] }] }] }],
  dashboards: [{ name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }],
});
test('on the engine route the production root is ended once with the build\'s outcome, before the command\'s outer end', async (t) => {
  const run = await mainRun(t, org.spec());
  ok(run);
  const { log } = run.fixture;
  assert.strictEqual(log.roots.length, 1, 'one root');
  assert.deepStrictEqual(log.order, ['settle', 'settleOuter'], 'the root\'s end, then the outer end, each once');
  assert.strictEqual(log.ends.length, 1);
  assert.strictEqual(log.ends[0].thrown, null);
  assert.strictEqual(log.ends[0].r && log.ends[0].r.ok, true, 'the end is handed the build\'s own success');
});

test('on the engine route the sign-in check\'s identity read is the run\'s only one, and the provisioned languages are read only for a reader that needs them, once', async (t) => {
  const plain = await mainRun(t, org.spec());
  ok(plain);
  assert.deepStrictEqual(plain.route.signIn, ['auth', 'WhoAmI'], 'the sign-in check sent the one identity read');
  assert.strictEqual(plain.route.wire.filter((w) => /\/WhoAmI\b/.test(w.url)).length, 0, 'the root sent none of its own');
  assert.deepStrictEqual(plain.route.languageReads, [], 'no reader needed the provisioned languages');
  // An explicit authoring language (checked by the real resolver before the root exists), a localized label and dashboard tile captions
  // need them: one read for the invocation, never one per reader as the ambient route reads them.
  const captioned = await mainRun(t, declaredSpec(), { argv: ['--language-code', '1033'], modules: { './host/entity-provision.js': require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js') } });
  ok(captioned);
  assert.deepStrictEqual(captioned.route.signIn, ['auth', 'WhoAmI']);
  assert.deepStrictEqual(captioned.route.languageReads, ['provisioned'], 'read once');
});

test('on the engine route the run makes one publication barrier, the write parts\', and every lease the root seals carries it beside a publication port', async (t) => {
  const seals = [];
  const sdkBuild = {
    ...realSdkBuild,
    openApplyEntry: (binding) => {
      const pair = realSdkBuild.openApplyEntry(binding);
      return Object.freeze({
        seal: (ops, lease) => {
          const d = Object.getOwnPropertyDescriptor(ops, 'publication');
          seals.push({ publication: Boolean(d && 'value' in d && typeof d.value === 'function'), barrier: lease && lease.publicationBarrier });
          return pair.seal(ops, lease);
        },
        run: pair.run,
      });
    },
  };
  const before = barriersMade.length;
  const run = await mainRun(t, org.spec(), { modules: { './host/sdk-build.js': sdkBuild } });
  ok(run);
  const made = barriersMade.slice(before);
  assert.strictEqual(made.length, 1, `one barrier was made: ${made.map((m) => m.by).join(' | ')}`);
  assert.match(made[0].by, /build-write-parts\.js/, 'by the write parts');
  const [writeRoot] = run.fixture.log.writeRoots;
  assert.strictEqual(writeRoot.barrier, made[0].barrier, 'the write parts carry it');
  assert.strictEqual(run.fixture.log.built[0].publicationBarrier, made[0].barrier, 'the root ends with it');
  assert.ok(seals.length >= 2, `the root sealed its leases (${seals.length})`);
  assert.deepStrictEqual(seals.map((s) => s.publication), seals.map(() => true), 'every sealed lease has its publication port');
  assert.ok(seals.every((s) => s.barrier === made[0].barrier), 'every sealed lease carries the one barrier');
});

test('on the engine route a hold an earlier run left keeps the real body\'s publish of its table off the wire and the warning names the table; once the hold is cleared the next run publishes the table once', async (t) => {
  const spec = org.spec();
  const folder = appFolder(spec);
  const TABLE = 'contoso_project';
  const opened = () => openBuildBindingGroups(spec, { apply: true, env: ENVIRONMENT, workspaceDir: folder.workspaceDir, appDir: folder.appDir, barrier: createBarrier() });
  const token = opened().store.prepareAttempt({ family: 'form', key: `${TABLE}/main`, baseGeneration: null, root: { kind: 'form', key: `${TABLE}/main`, id: '11111111-1111-4111-8111-111111111111' },
    knownScopes: [{ type: 'table', table: TABLE }], declarationSha256: 'e'.repeat(64) });
  const tablePublishes = (wire) => wire.filter((w) => /\/PublishXml$/.test(w.url) && new RegExp(`<entity>${TABLE}</entity>`).test(w.body || ''));
  const orgOf = org.makeOrg();
  const held = await mainRun(t, spec, { folder, orgOf });
  assert.strictEqual(held.settled.thrown && held.settled.thrown.code, 'publication-withheld', 'the run ends withheld');
  assert.deepStrictEqual(tablePublishes(held.route.wire), [], 'the held table\'s publish never left');
  const withheld = held.fixture.log.built[0].withheld();
  assert.deepStrictEqual(withheld.map((w) => w.table), [TABLE], 'the root names the held table');
  assert.ok(withheld.every((w) => held.run.cli.stderrText().includes(describeWithheld(w))), 'the warning names it');
  opened().store.retireUnsentAttempt({ token, baseGeneration: null });
  const cleared = await mainRun(t, spec, { folder, orgOf });
  ok(cleared);
  assert.strictEqual(tablePublishes(cleared.route.wire).length, 1, 'the table is published once');
});

test('on the engine route an app with two declared views on one table, a view on another, a chart, a declared form and a declared dashboard builds at the default concurrency, each made once at its own id and published', async (t) => {
  const run = await mainRun(t, declaredSpec());
  ok(run);
  const writes = writesOf(run.route.wire);
  assert.strictEqual(writes['POST savedqueries'], 3, 'each view created once');
  assert.strictEqual(writes['POST savedqueryvisualizations'], 1, 'the chart created once');
  assert.strictEqual(writes['POST systemforms'], 2, 'the form and the dashboard created once each');
  const ids = run.route.wire.filter((w) => w.method === 'POST' && /\/(savedqueries|savedqueryvisualizations|systemforms)\?/.test(w.url)).map((w) => {
    const body = JSON.parse(w.body);
    return body.savedqueryid || body.savedqueryvisualizationid || body.formid;
  });
  assert.strictEqual(new Set(ids).size, 6, `each create names its own id: ${ids.join(', ')}`);
  assert.ok(writes['POST PublishXml'] >= 1, 'published');
  assert.doesNotMatch(run.run.cli.stderrText(), /TypeError/, 'no create met a missing part');
});

// What today's route and the switched entry send for the same spec against the same organisation, as `METHOD url body`, each GUID
// named by the order it first appears in (every run mints its own) and each quote and space escaped as Node sends it (the socket sees
// them escaped, today's client hands them unescaped). Only the documented differences are then taken out: the engine route sends no
// more provisioned-language reads than today, and a new app reads the caller's identity once rather than twice.
const LANGUAGE_READ = /\/organizations\?\$select=languagecode/;
const WHO_AM_I = /\/WhoAmI(\(\))?$/;
// The creation record is compared opened: its ids are named like all others, and its times are each run's own.
function sameShape(wire) {
  const ids = new Map();
  const named = (text) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (g) => {
    const key = g.toLowerCase();
    if (!ids.has(key)) ids.set(key, `<id${ids.size}>`);
    return ids.get(key);
  });
  return wire.map((w) => named(`${w.method} ${w.url.replace(/'/g, '%27').replace(/ /g, '%20')}${w.method === 'GET' ? '' : ` ${openRecords(w.body || '').replace(TIMESTAMP, '<time>').replace(/(_buildrecord_)[0-9a-f]{8}/, '$1<id>')}`}`));
}
test('on the engine route an undeclared dashboard builds through the real entry: one create, one publish, one solution add, the publish recorded as sent, and today\'s requests in today\'s order', async (t) => {
  const spec = plainDashboardSpec();
  const today = await todayRun(spec, { folder: appFolder(spec), orgOf: org.makeOrg(), argv: PUBLISH });
  assert.strictEqual(today.exit, 0, today.stderr.slice(-600));
  const folder = appFolder(spec);
  const orgOf = org.makeOrg();
  // The record as it stands when the dashboard's publish and its solution add leave.
  const seen = {};
  const peek = (req) => {
    const step = /\/PublishXml$/.test(req.url) && /<dashboard>/.test(req.body || '') ? 'publish' : /\/AddSolutionComponent$/.test(req.url) && /"ComponentType":60\b/.test(req.body || '') ? 'add' : null;
    if (step) seen[step] = dashboardJournal(folder).flatMap((j) => Object.values(j.entries).map((e) => [e.state, e.pub, e.mem]));
    return null;
  };
  const run = await mainRun(t, spec, { folder, orgOf, answer: peek });
  ok(run);
  const creates = dashboardCreates(run.route.wire);
  assert.strictEqual(creates.length, 1, 'one create');
  const id = JSON.parse(creates[0].body).formid;
  assert.strictEqual(run.route.wire.filter((w) => /\/PublishXml$/.test(w.url) && (w.body || '').includes(`<dashboard>${id}</dashboard>`)).length, 1, 'one publish of it');
  assert.strictEqual(run.route.wire.filter((w) => /\/AddSolutionComponent$/.test(w.url) && JSON.parse(w.body).ComponentId === id && JSON.parse(w.body).ComponentType === 60).length, 1, 'one solution add of it');
  assert.deepStrictEqual(seen, { publish: [['created', 'may-have-been-applied', 'owed']], add: [['created', 'done', 'uncertain']] },
    'each step is recorded as sent before it leaves: the publish as possibly applied, then done, before the add leaves as possibly made');
  assert.deepStrictEqual(dashboardJournal(folder).flatMap((j) => Object.keys(j.entries)), [], 'both owed steps recorded as done: no entry is left');
  const language = (wire) => wire.filter((w) => LANGUAGE_READ.test(w.url)).length;
  assert.ok(language(run.route.wire) <= language(today.wire), 'no more provisioned-language reads than today');
  const allowed = (wire) => wire.filter((w) => !LANGUAGE_READ.test(w.url) && !WHO_AM_I.test(w.url));
  assert.deepStrictEqual(sameShape(allowed(run.route.wire)), sameShape(allowed(today.wire)), 'today\'s reads and writes, in today\'s order, with today\'s URLs and bodies');
  assert.deepStrictEqual(Object.keys(run.run.printed.payload.created).sort(), Object.keys(today.payload.created).sort(), 'the same parts reported as made');
  const again = await mainRun(t, spec, { folder, orgOf, argv: RESUME_ARGV });
  ok(again);
  assert.strictEqual(dashboardCreates(again.route.wire).length, 0, 'the record holds it as made: a re-run creates nothing');
  assert.strictEqual(again.route.wire.filter((w) => /\/PublishXml$/.test(w.url) && (w.body || '').includes(`<dashboard>${id}</dashboard>`)).length, 0, 'and publishes it no more');
});

const refusedFirst = (fn) => { try { fn(); return 'registered'; } catch (e) { return e && e.code; } };
test('at the switched entry the root admits a dashboard\'s ordinary publish only as its record issued it: a copied or an invented registration is refused with nothing marked or sent for it, the genuine publish leaves once, and the port refuses once its lease has ended', async (t) => {
  const spec = plainDashboardSpec();
  const folder = appFolder(spec);
  const record = () => JSON.stringify(dashboardJournal(folder));
  const INVENTED = '66666666-6666-4666-8666-666666666666';
  const tried = {};
  let port;
  onPlainOpened = ({ ordinary, barrier }) => {
    port = ordinary;
    // The barrier's ordinary hold queries, in turn: the first is the record's own, as it is about to issue the genuine registration.
    const screen = barrier.publishScreen;
    let n = 0;
    barrier.publishScreen = function publishScreen() {
      const answered = screen.call(this);
      return { ...answered, ordinaryHold: (token, id) => {
        const hold = answered.ordinaryHold(token, id);
        if ((n += 1) === 1) {
          tried.live = hold !== null;
          const before = record();
          for (const [name, claim] of [['copied', Object.freeze({ dashboardId: id, token })], ['invented', Object.freeze({ dashboardId: INVENTED, token })]]) {
            const sel = Object.freeze({});
            tried[name] = refusedFirst(() => port.register(sel, claim));
            tried[`${name} selection`] = refusedFirst(() => port.publication(sel));
          }
          tried.unmarked = record() === before;
        }
        return hold;
      } };
    };
  };
  t.after(() => { onPlainOpened = null; });
  const run = await mainRun(t, spec, { folder });
  ok(run);
  assert.strictEqual(tried.live, true, 'the genuine hold was live as they were tried');
  assert.strictEqual(tried.copied, TERMINAL_CODES.REFUSED, 'a frozen copy of the genuine pair registers nothing');
  assert.strictEqual(tried.invented, TERMINAL_CODES.REFUSED, 'an invented pair registers nothing');
  assert.notStrictEqual(tried['copied selection'], 'registered', 'the copied pair\'s selection is unknown');
  assert.notStrictEqual(tried['invented selection'], 'registered', 'the invented pair\'s selection is unknown');
  assert.strictEqual(tried.unmarked, true, 'nothing was marked for them');
  const publishes = run.route.wire.filter((w) => /\/PublishXml$/.test(w.url) && /<dashboard>/.test(w.body || ''));
  const id = JSON.parse(dashboardCreates(run.route.wire)[0].body).formid;
  assert.deepStrictEqual(publishes.map((w) => JSON.parse(w.body).ParameterXml), [`<importexportxml><dashboards><dashboard>${id}</dashboard></dashboards></importexportxml>`], 'the genuine publish leaves once, and nothing for them');
  const ended = refusedFirst(() => port.register(Object.freeze({}), Object.freeze({ dashboardId: id, token: 'dashboard-plain-publication:' + id + '#2' })));
  assert.ok(ended !== 'registered' && ended !== undefined, 'nothing is registered once its lease has ended');
});

test('the root\'s own options a caller hands the command never reach the body and are never looked into: the body runs on the root\'s', async (t) => {
  const route = engineEntryOver(t);
  const touched = [];
  // A value any look into would show: every trap of it is noted (copying the option itself looks at nothing inside it).
  const sentinel = (key) => new Proxy({}, Object.fromEntries(['get', 'has', 'ownKeys', 'getOwnPropertyDescriptor', 'set', 'defineProperty', 'getPrototypeOf', 'apply']
    .map((trap) => [trap, (...args) => { touched.push(`${key} ${trap}`); return Reflect[trap](...args); }])));
  const opts = Object.fromEntries(['creates', 'publicationBarrier', 'sdk', 'provisionSdk', 'bound', 'connections'].map((key) => [key, sentinel(key)]));
  const before = barriersMade.length;
  const { fixture, result } = route.apply(org.spec(), { opts });
  const out = await result;
  assert.strictEqual(out.ok, true, JSON.stringify(out).slice(0, 400));
  assert.deepStrictEqual(touched, [], 'nothing looked into a caller\'s value');
  assert.strictEqual(barriersMade.length - before, 1, 'the body made no barrier of its own');
  assert.strictEqual(fixture.log.built[0].publicationBarrier, barriersMade[before].barrier, 'the run\'s one barrier is the root\'s');
});

test('on the engine route a business rule whose activation the service keeps refusing (412, the row unchanged) is sent once per run against the version it was proved at, each run re-claiming the attempt once', async (t) => {
  const spec = ruleSpec();
  const folder = appFolder(spec);
  const orgOf = org.makeOrg();
  const wf = createWorkflowWire();
  let creates = 0;
  const activations = (wire) => wire.filter((w) => w.method === 'PATCH' && /\/workflows\(/i.test(w.url));
  for (const run of [1, 2, 3]) {
    // The service refuses the activation's version token and applies nothing: the row stays the Draft the run proved.
    wf.script((e) => e.method === 'PATCH' && /^workflows\(/i.test(e.path), { statusCode: 412, unapplied: true, body: { error: { code: '0x80060882', message: 'The version of the existing record does not match the RowVersion property provided.' } } });
    const r = await mainRun(t, spec, { folder, orgOf, answer: workflowsOn(wf) });
    assert.strictEqual(r.settled.thrown && r.settled.thrown.code, 'managed-settlement-pending', `run ${run} stops pending`);
    creates += r.route.wire.filter((w) => w.method === 'POST' && /CreateProcessWithWfomJson/.test(w.url)).length;
    const sent = activations(r.route.wire);
    assert.strictEqual(sent.length, 1, `run ${run}: one conditional activation`);
    assert.strictEqual(Object.entries(sent[0].headers).find(([k]) => k.toLowerCase() === 'if-match')?.[1], 'W/"1"', `run ${run}: against the version the rule was proved at`);
    assert.match(r.run.cli.stderrText(), /activate the rule yourself if it is as declared/, `run ${run}: the stop tells the maker the way out`);
    const [attempt] = bindingStore(folder).attempts;
    assert.strictEqual(attempt.sendWindow.epoch, run, `run ${run}: the attempt is claimed once more`);
  }
  assert.strictEqual(creates, 1, 'the rule is created once, by the first run');
});

// The maker's stop line when this run's own activation mark is refused because its claim of the attempt was broken: a write that is
// not this invocation's own lands between its state-pending note and its mark (planted at the row read the activation is held to).
// The store refuses the mark with nothing written, so no activation leaves; the maker is told so, by the declared rule or flow and row,
// and how to finish. A run whose scope also failed to retire must still report this refusal first, not the retirement.
const FLOW = { name: 'Project process', entity: 'contoso_project', reconcile: 'declared', stages: [{ key: 'triage', name: 'Triage', steps: [{ key: 'status', name: 'Status', field: 'contoso_status', required: true }] }] };
const ACTIVATED = {
  rule: { spec: ruleSpec, noun: 'rule', label: /Hide notes when closed/ },
  bpf: { spec: () => org.spec({ minimumPluginVersion: '2.21.0', entities: ruleSpec().entities, businessProcessFlows: [FLOW] }), noun: 'process flow', label: /Project process/ },
};
// The workflow answers, with `plant()` run once at the first row read after the create — after the run's state-pending note, before its mark.
const plantedAt = (wf, plant) => {
  const pass = workflowsOn(wf);
  let [created, done] = [false, false];
  return async (req, text) => {
    if (/\/workflows(?:\(|\?|$)/i.test(req.url) && req.method === 'GET' && created && !done) { done = true; plant(); }
    const answered = await pass(req, text);
    if (answered && req.method === 'POST') created = true;
    return answered;
  };
};
const storeOf = (spec, folder) => openBuildBindingGroups(spec, { apply: true, env: ENVIRONMENT, workspaceDir: folder.workspaceDir, appDir: folder.appDir, barrier: createBarrier() }).store;
const attemptOf = (store, family) => store.snapshot().envelope.attempts.find((a) => a.family === family);
for (const [family, kind] of Object.entries(ACTIVATED)) {
  test(`from main(), a ${family} whose state-pending note is written again without this run's claim before its activation mark stops on the refused mark: no activation sent, the attempt kept, the maker told how to finish`, async (t) => {
    const spec = kind.spec();
    const folder = appFolder(spec);
    const wf = createWorkflowWire();
    let token = null;
    const r = await mainRun(t, spec, { folder, answer: plantedAt(wf, () => {
      const store = storeOf(spec, folder);
      token = attemptOf(store, family).token;
      store.noteSaved(token, { proof: null, acknowledgedRoot: true, phase: 'state-pending' });
    }) });
    assert.ok(token, 'the plant ran');
    const stderr = r.run.cli.stderrText();
    const stop = r.settled.thrown;
    assert.strictEqual(stop && stop.code, 'managed-settlement-pending', `the primary stop is the refused mark: ${stop && stop.code} ${stop && stop.message}`);
    assert.match(stop.message, kind.label, 'it names the declared one');
    assert.ok(stop.message.includes(attemptOf(storeOf(spec, folder), family).root.id), 'and its row');
    assert.match(stop.message, /this run sent no activation/);
    assert.match(stop.message, /attempt is kept/);
    assert.ok(stop.message.includes(`Activate the ${kind.noun} yourself if it is as declared, then rerun.`), stop.message);
    // The primary diagnostic is the family's failed step; the lease's own cleanup is reported after it, never in its place.
    const primary = stderr.split('\n').find((l) => l.includes('✗')) || '';
    assert.ok(primary.includes('managed-settlement-pending') && primary.includes('this run sent no activation'), `stderr leads with it: ${stderr.slice(-800)}`);
    assert.ok(primary.includes(`Activate the ${kind.noun} yourself if it is as declared, then rerun.`), primary);
    assert.ok(!/lease-failed|did not retire/.test(primary), primary);
    assert.deepStrictEqual(r.route.wire.filter((w) => w.method === 'PATCH' && /\/workflows\(/i.test(w.url)), [], 'no activation left');
    const state = bindingStore(folder).workflowEffects.find((e) => e.effect === 'state');
    assert.ok(!state || (state.state === 'definitely-unsent' && state.dispatchToken === null), `nothing marked: ${JSON.stringify(state)}`);
    assert.strictEqual(attemptOf(storeOf(spec, folder), family).token, token, 'the attempt is kept');
  });
}

// The same refusal when the write that broke the claim is another run's reclaim of the attempt: the first run's activation was refused
// (412, the row unchanged), and this rerun reclaims it; between this rerun's state-pending note and its mark the rival claims it again,
// over the store as it then is. The rival's claim is the store's last write, byte for byte, and the maker is told to let that run finish.
test('from main(), a rerun whose reclaimed activation mark is refused because another run claimed the attempt after it stops without sending: the rival\'s claim kept byte for byte, the maker told to wait for that run', async (t) => {
  const spec = ruleSpec();
  const folder = appFolder(spec);
  const orgOf = org.makeOrg();
  const wf = createWorkflowWire();
  wf.script((e) => e.method === 'PATCH' && /^workflows\(/i.test(e.path), { statusCode: 412, unapplied: true, body: { error: { code: '0x80060882', message: 'The version of the existing record does not match the RowVersion property provided.' } } });
  const first = await mainRun(t, spec, { folder, orgOf, answer: workflowsOn(wf) });
  assert.strictEqual(first.settled.thrown && first.settled.thrown.code, 'managed-settlement-pending', 'the first run\'s activation is refused');
  const { fingerprint } = require('../../../../../../plugins/model-apps/engine/managed/managed-activation-reclaim.js');
  const file = path.join(folder.workspaceDir, fs.readdirSync(folder.workspaceDir).find((n) => /^managed-bindings\..+\.json$/.test(n)));
  let [rival, left] = [null, null];
  const pass = workflowsOn(wf);
  const r = await mainRun(t, spec, { folder, orgOf, answer: async (req, text) => {
    // At the row read this rerun's activation is held to: its claim (epoch 2) is made and noted state-pending.
    if (/\/workflows\(/i.test(req.url) && req.method === 'GET' && rival === null) {
      const store = storeOf(spec, folder);
      const a = attemptOf(store, 'rule');
      if (a.sendWindow.epoch === 2 && a.phase === 'state-pending') {
        rival = store.markSending(a.token, a.expected, { observed: true, claim: 'reclaim', resumeObservation: fingerprint(store.snapshot().envelope, 'rule', a.key) }, Object.freeze({})).epoch;
        left = fs.readFileSync(file);
      }
    }
    return pass(req, text);
  } });
  assert.strictEqual(rival, 3, 'the rival claims the attempt after this rerun did');
  const stop = r.settled.thrown;
  assert.strictEqual(stop && stop.code, 'managed-settlement-pending', `${stop && stop.code} ${stop && stop.message}`);
  const primary = r.run.cli.stderrText().split('\n').find((l) => l.includes('✗')) || '';
  assert.ok(primary.includes('managed-settlement-pending') && primary.includes('this run sent no activation'), primary);
  assert.ok(primary.includes('Wait for that run to finish, then rerun before any manual action'), primary);
  assert.ok(!/Activate the rule yourself/i.test(primary), 'no manual activation while that run holds the attempt');
  assert.deepStrictEqual(r.route.wire.filter((w) => w.method === 'PATCH' && /\/workflows\(/i.test(w.url)), [], 'no activation left');
  assert.ok(fs.readFileSync(file).equals(left), 'the store is byte for byte as the rival\'s claim left it');
  const state = bindingStore(folder).workflowEffects.find((e) => e.effect === 'state');
  assert.ok(state.state === 'definitely-unsent' && state.dispatchToken === null, JSON.stringify(state));
});

test('on the engine route an advisory verify that cannot run is a warning: the build reached from the real entry still succeeds, its writes made', async (t) => {
  const realVerifySpec = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
  const failing = { ...realVerifySpec, verifySpec: async () => { throw new Error('the verify read failed'); } };
  const r = await mainRun(t, declaredSpec(), { argv: [...PUBLISH, '--verify'], modules: { './host/verify-spec.js': failing } });
  ok(r);
  assert.match(r.run.cli.stderrText(), /verify step could not run \(build itself succeeded\): the verify read failed/);
  assert.ok(writesOf(r.route.wire)['POST savedqueries'] > 0, 'the build wrote before its verify');
});

// ---- The connection inventory ----------------------------------------------------------------------------------------------------------------
// A connection reference's binding is proven against the environment's connections. The route oracle's recording of today's cold apply
// that binds a reference (build/configuration-create-401) pins the reads: right after the reference's own read, the organisation on the
// Dataverse session, then the environment's platform row and its connections on the Power Apps service, before the next write.
const INVENTORY_SCENARIO = 'configuration-create-401';
const REFERENCES = /^GET https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0\/connectionreferences\?/;
// The sends from the reference's read up to and including the next write: the socket's `{ method, url, headers }`, or the
// recording's `{"ev":"send","method":"GET","url":"…","headers":[["Authorization","string","Bearer …"],…]}` lines as [name, value].
const afterReferences = (sends) => {
  const at = sends.findIndex((s) => REFERENCES.test(`${s.method} ${s.url}`));
  const next = sends.findIndex((s, i) => i > at && s.method !== 'GET');
  return sends.slice(at + 1, next + 1);
};
const todaysInventory = () => afterReferences(linesOf(path.join(ORACLE, 'build'), INVENTORY_SCENARIO).filter((l) => l.ev === 'send'))
  .map((l) => ({ method: l.method, url: l.url, headers: l.headers.map(([name, , value]) => [name, value]) }));
// An apply from main() on the engine route with the reference bound to a connection by the deployment settings, as a maker hands them.
async function inventoryRun(t, connectionReferences, platform) {
  const spec = inventorySpec(connectionReferences);
  const folder = appFolder(spec);
  const settings = path.join(folder.appDir, 'deployment-settings.json');
  fs.writeFileSync(settings, JSON.stringify({ EnvironmentVariables: [], ConnectionReferences: connectionReferences.map((r) => ({ LogicalName: r.logicalName, ConnectionId: CONNECTION, ConnectorId: r.connectorId })) }));
  const started = processesStarted(t);
  const run = await mainRun(t, spec, { folder, orgOf: org.makeOrg({ org: { configuration: true } }), argv: [...PUBLISH, '--deployment-settings', settings], answer: platformOn(platform) });
  return { run, started };
}

test('on the engine route a connection reference\'s binding is proven with today\'s three reads, in today\'s order, URLs and headers, on the injected socket: the organisation with the Dataverse token and its evidence, the platform reads with the Power Apps token and none', { skip: recordingsSkip('route-oracle') }, async (t) => {
  const { run, started } = await inventoryRun(t, [{ logicalName: 'contoso_sp', connectorId: SHAREPOINT, name: 'SharePoint' }], [connectionRow({ id: CONNECTION, apiId: SHAREPOINT, displayName: 'SharePoint' })]);
  ok(run);
  assert.strictEqual(run.fixture.log.roots.length, 1, 'the production root');
  const saved = run.run.printed.payload.created.configuration.saved.map((c) => [c.kind, c.key, c.action]);
  assert.deepStrictEqual(saved, [['environmentVariable', 'contoso_ApiBase', 'create'], ['connectionReference', 'contoso_sp', 'create']], 'both items saved: the binding was proven');
  const reference = run.route.wire.filter((w) => w.method === 'POST' && /\/connectionreferences$/.test(w.url)).map((w) => JSON.parse(w.body).connectionid);
  assert.deepStrictEqual(reference, [CONNECTION], 'the reference was created bound to the connection the environment holds');
  const today = todaysInventory();
  const engine = afterReferences(run.route.wire);
  // The socket sees each URL as Node sends it; the recording holds it as the client handed it: the organisation read's quotes escaped.
  assert.deepStrictEqual(engine.map((w) => `${w.method} ${w.url}`), today.map((s) => `${s.method} ${s.url.replace(/'/g, '%27')}`), 'today\'s reads, in today\'s order, with today\'s URLs and queries, then the same next write');
  const reads = engine.slice(0, 3);
  assert.strictEqual(reads.length, 3);
  assert.ok(reads.every((w) => INVENTORY.test(w.url)));
  const tokens = [tokenFor(ENVIRONMENT), tokenFor(POWER_APPS), tokenFor(POWER_APPS)];
  // The recording carries the recorder's one fake token for both audiences; here each audience has its own.
  const todayHeaders = today.slice(0, 3).map((s, i) => s.headers.map(([name, value]) => [name, name === 'Authorization' ? `Bearer ${tokens[i]}` : value]));
  assert.deepStrictEqual(reads.map((w) => Object.entries(w.headers)), todayHeaders, 'today\'s headers, in order, each read with its own audience\'s token');
  const evidenced = run.fixture.log.writeRoots[0].evidence.attempts().map((a) => a.request).filter((q) => INVENTORY.test(q) || /\/providers\//.test(q));
  assert.deepStrictEqual(evidenced, [`GET ${new URL(reads[0].url).pathname}${new URL(reads[0].url).search}`], 'the organisation read is the Dataverse session\'s, with its evidence; neither platform read has any');
  assert.deepStrictEqual(started, [], 'no process started: the SDK read succeeded, so pac was not');
});

test('on the engine route a spec that declares no connection reference reads no connection inventory and no Power Apps token', async (t) => {
  const { run, started } = await inventoryRun(t, [], [connectionRow({ id: CONNECTION, apiId: SHAREPOINT, displayName: 'SharePoint' })]);
  ok(run);
  assert.deepStrictEqual(run.route.wire.filter((w) => INVENTORY.test(w.url)).map((w) => w.url), []);
  assert.deepStrictEqual(run.route.tokens.filter((k) => k.audience === POWER_APPS), []);
  assert.deepStrictEqual(started, []);
});

// A protected spec (configurationIdentity "stable-v1") whose environment variable and connection reference both take their binding from
// the deployment settings, as a maker hands them: the root's protected port reads each binding by name.
const BOUND_VALUE = 'https://value.contoso.example';
const boundSpec = () => org.spec({ minimumPluginVersion: '2.25.0', configurationIdentity: 'stable-v1',
  environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', name: 'API base', defaultValue: 'https://default.contoso.example' }],
  connectionReferences: [{ logicalName: 'contoso_sp', connectorId: SHAREPOINT, name: 'SharePoint' }] });
function boundWorld(spec) {
  const folder = appFolder(spec);
  const settings = path.join(folder.appDir, 'deployment-settings.json');
  fs.writeFileSync(settings, JSON.stringify({ EnvironmentVariables: [{ SchemaName: 'contoso_ApiBase', Value: BOUND_VALUE }],
    ConnectionReferences: [{ LogicalName: 'contoso_sp', ConnectionId: CONNECTION, ConnectorId: SHAREPOINT }] }));
  return { folder, orgOf: org.makeOrg({ org: { configuration: true } }), argv: [...PUBLISH, '--deployment-settings', settings],
    platform: platformOn([connectionRow({ id: CONNECTION, apiId: SHAREPOINT, displayName: 'SharePoint' })]) };
}

test('on the engine route a protected build whose environment variable and connection reference are bound by the deployment settings completes as today: the definition read sent, both bindings written, today\'s requests in today\'s order and today\'s outcome', async (t) => {
  const spec = boundSpec();
  const before = boundWorld(spec);
  const today = await todayRun(spec, { folder: before.folder, orgOf: before.orgOf, answer: before.platform, argv: before.argv, t });
  assert.strictEqual(today.exit, 0, today.stderr.slice(-600));
  const world = boundWorld(spec);
  const run = await mainRun(t, spec, { folder: world.folder, orgOf: world.orgOf, argv: world.argv, answer: world.platform });
  ok(run);
  const definitionReads = (wire) => wire.filter((w) => w.method === 'GET' && /\/environmentvariabledefinitions\([0-9a-f-]{36}\)/.test(w.url)).length;
  assert.ok(definitionReads(run.route.wire) > 0, 'the definition is read at its own id');
  assert.strictEqual(definitionReads(run.route.wire), definitionReads(today.wire), 'as often as today');
  const posted = (wire, set) => wire.filter((w) => w.method === 'POST' && new RegExp(`/${set}\\?`).test(w.url)).map((w) => JSON.parse(w.body));
  assert.deepStrictEqual(posted(run.route.wire, 'environmentvariablevalues').map((b) => b.value), [BOUND_VALUE], 'the value the settings bind');
  assert.deepStrictEqual(posted(run.route.wire, 'connectionreferences').map((b) => b.connectionid), [CONNECTION], 'the reference bound to its connection');
  const allowed = (wire) => wire.filter((w) => !LANGUAGE_READ.test(w.url) && !WHO_AM_I.test(w.url));
  assert.deepStrictEqual(sameShape(allowed(run.route.wire)), sameShape(allowed(today.wire)), 'today\'s reads and writes, in today\'s order, with today\'s URLs and bodies');
  assert.deepStrictEqual(run.run.printed.payload.created.configuration, today.payload.created.configuration, 'today\'s configuration outcome');
});

// The protected port's create identity lookup (its resolve) reads the identity's row through host/configuration-create-bindings.js. A throw
// planted there, only while that lookup is on the stack, stands for a lookup that fails: by a typed failure of a read or the store, or by a
// defect of the code itself. `writesAfter` is every request that is not a read sent once the lookup has thrown.
const RESOLVE_FRAME = /at (async )?Object\.resolve \([^)]*configuration-protected\.js/;
async function resolveThrowing(t, thrown) {
  const bindings = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
  const spec = boundSpec();
  const world = boundWorld(spec);
  const read = bindings.readConfigurationRow;
  const seen = { at: null, wire: null };
  const mock = t.mock.method(bindings, 'readConfigurationRow', function (...args) {
    if (seen.at === null && RESOLVE_FRAME.test(String(new Error().stack))) { seen.at = seen.wire.length; throw thrown(); }
    return Reflect.apply(read, this, args);
  });
  const route = engineEntryOver(t, { org: world.orgOf, answer: world.platform });
  seen.wire = route.wire;
  const started = route.main(spec, { argv: world.argv, folder: world.folder });
  const settled = await started.result;
  mock.mock.restore();
  assert.notStrictEqual(seen.at, null, 'the create identity lookup ran');
  return { settled, cli: started.run.cli, folder: world.folder, writesAfter: route.wire.slice(seen.at).filter((w) => w.method !== 'GET').map((w) => `${w.method} ${w.url}`) };
}
const filesUnder = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? filesUnder(path.join(dir, d.name)) : [path.join(dir, d.name)])) : []);
const printed = (cli) => `${cli.stdoutText()}\n${cli.stderrText()}`;
const causesOf = (error) => { const chain = []; for (let e = error; e && chain.length < 10; e = e.cause) chain.push(e); return chain; };

test('on the engine route an unexpected defect inside the create identity lookup surfaces as a defect with a sanitized cause, not as an item that could not be verified, and nothing is written after it', async (t) => {
  // A defect's own message can quote anything it had in hand: the host, a connection id, a token, a key of the maker's.
  const quoted = ['defect-host.contoso.example', '00000000-0000-0000-0000-00000000d3fe', 'Bearer defect-token-value', 'contoso_DefectKey'];
  const { settled, cli, folder, writesAfter } = await resolveThrowing(t, () => new TypeError(`Cannot read properties of undefined (reading 'contoso_DefectKey') ${quoted.join(' ')}`));
  const halt = settled.thrown;
  assert.ok(halt, 'the run halts');
  const sanitized = 'create identity: the environmentVariable lookup failed on an internal error (TypeError)';
  assert.strictEqual(halt.code, 'CONFIGURATION_RESOLVE_DEFECT');
  assert.strictEqual(haltDisplay(halt).message, `data-model failed: ${sanitized}`, 'what the maker reads names the lookup and the class of the defect alone');
  assert.ok(causesOf(halt).some((e) => e.message === sanitized && e.code === 'CONFIGURATION_RESOLVE_DEFECT'), 'its cause is the sanitized defect');
  assert.ok(!/create-identity-unverified|not completed/.test(printed(cli)), 'never reported as an item that could not be verified');
  assert.ok(printed(cli).includes(`✗ configuration — ${sanitized}`), 'the configuration step names the defect');
  assert.deepStrictEqual(writesAfter, [], 'nothing is written after the defect');
  const seen = [printed(cli), ...causesOf(halt).map((e) => `${e.message} ${e.stack}`), ...filesUnder(folder.workspaceDir).map((f) => fs.readFileSync(f, 'utf8'))].join('\n');
  for (const value of quoted) assert.ok(!seen.includes(value), `${value} is never printed, kept or carried`);
  // Every built-in programming-error class is a defect, not only a TypeError.
  for (const Defect of [RangeError, SyntaxError, ReferenceError]) {
    const other = await resolveThrowing(t, () => new Defect('contoso_DefectKey'));
    assert.strictEqual(other.settled.thrown && other.settled.thrown.code, 'CONFIGURATION_RESOLVE_DEFECT', Defect.name);
    assert.strictEqual(haltDisplay(other.settled.thrown).message, `data-model failed: create identity: the environmentVariable lookup failed on an internal error (${Defect.name})`, Defect.name);
  }
});

test('on the engine route a failure of a read or the store inside the create identity lookup, typed or not, still stops the item as today: unverified, with today\'s message and code', async (t) => {
  const refused = 'environmentVariable contoso_ApiBase (create-identity-unverified)';
  const failed = (failure, code) => [failure, () => Object.assign(new Error(`${failure} at contoso_ApiBase`), { code })];
  for (const [failure, thrown] of [failed('the port\'s own stop', 'create-identity-unverified'), failed('a read that failed', 'CONNECTION_ERROR'), failed('the store not yet settled', 'managed-settlement-pending'), failed('a read that failed with no code', undefined),
    // A built-in error class that carries a code (Node's own, e.g. a URL that does not parse) is a typed failure, not a defect.
    ['a coded TypeError', () => Object.assign(new TypeError('Invalid URL'), { code: 'ERR_INVALID_URL' })]]) {
    const { settled, cli } = await resolveThrowing(t, thrown);
    assert.strictEqual(settled.thrown && settled.thrown.code, 'configuration-incomplete', failure);
    assert.strictEqual(haltDisplay(settled.thrown).message, `data-model failed: 1 configuration item not completed: ${refused}`, failure);
    assert.ok(printed(cli).includes(`✗ configuration — 1 configuration item not completed: ${refused}`), failure);
  }
});

// ---- A changed-only apply: what each route decides and records ---------------------------------------------------------------------
// The inner build ends the run's root once it has applied, and the changed-only flow around it then decides on its own result: it adds
// its decision, and it can turn the inner success into a failure (the workspace changed while it ran). What the command reports, and
// whether it records a deployed baseline, is that outer result on both routes.
const KITCHEN = 'KitchenPage.tsx';
const pageSpec = () => {
  const app = org.spec();
  app.pages = [{ key: 'overview', name: 'Kitchen Page', purpose: 'A project overview.', dataSources: ['contoso_project'], source: { kind: 'tsx', codeFile: KITCHEN } }];
  app.appShell.areas[0].groups[0].subAreas.push({ page: 'overview', title: 'Kitchen Page' });
  return app;
};
const writePage = (folder, text) => fs.writeFileSync(path.join(folder.appDir, KITCHEN), `import * as React from 'react';\nexport default function KitchenPage() { return <div>${text}</div>; }\n`);
const lastApplied = (folder) => { const p = path.join(folder.workspaceDir, 'last-applied.json'); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null; };
const CHANGED_ONLY = [...RESUME_ARGV, '--changed-only'];
const httpClient = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const makeClient = httpClient.createAzHttpClient;
const { TOKEN } = require('../helpers/reach-cli.js');
const { openRecords, TIMESTAMP } = require('../helpers/lifecycle-trail-format.js');
const snapshots = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');

// One world per route: its own app folder and organisation. `step(argv)` runs one apply there and answers how it ended, what it decided
// and the deployed baseline it left. The organisation mints each page's id at random, so an id is named by the order it was first seen in
// the world: the same page keeps its name from one step to the next.
function worldOn(t, route, spec) {
  const folder = appFolder(spec);
  writePage(folder, 'Kitchen');
  const orgOf = org.makeOrg();
  const ids = new Map();
  const named = (text) => text && text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => { if (!ids.has(id)) ids.set(id, `<page-${ids.size + 1}>`); return ids.get(id); });
  const run = async (argv) => {
    if (route === 'engine') {
      const out = await mainRun(t, spec, { folder, orgOf, argv });
      return { exit: out.settled.exitCode, payload: out.run.printed.payload, stderr: out.run.cli.stderrText() };
    }
    // Today's page backend makes an HTTP client of its own (host/genpage-sdk.js), whose token is the Azure CLI's: answered for this run only.
    const client = t.mock.method(httpClient, 'createAzHttpClient', (env, opts = {}) => makeClient(env, { ...opts, getToken: () => TOKEN, sleep: async () => {} }));
    try {
      const out = await todayRun(spec, { folder, orgOf, argv });
      return { exit: out.exit, payload: out.payload, stderr: out.stderr };
    } finally { client.mock.restore(); }
  };
  return {
    folder,
    async step(argv = CHANGED_ONLY) {
      const out = await run(argv);
      const { changedOnly = null, errors = [] } = out.payload || {};
      return { exit: out.exit, decision: changedOnly && changedOnly.decision, reason: changedOnly && changedOnly.reason, errors, baseline: named(lastApplied(folder)), stderr: out.stderr };
    },
  };
}
const outcome = ({ exit, decision, reason, baseline }) => ({ exit, decision, reason, baseline });

test('on the engine route a changed-only apply decides and records as today\'s route: a cold full build and a verified fast page build report today\'s decision and leave today\'s deployed baseline, page hashes included, and a no-op after them keeps it', async (t) => {
  const spec = pageSpec();
  const steps = {};
  for (const route of ['today', 'engine']) {
    const w = worldOn(t, route, spec);
    const cold = await w.step();
    writePage(w.folder, 'Edited');
    const fast = await w.step();
    const noop = await w.step();
    steps[route] = { cold, fast, noop };
    for (const [what, s] of Object.entries(steps[route])) assert.strictEqual(s.exit, 0, `${route} ${what}: ${s.stderr.slice(-600)}`);
    assert.deepStrictEqual([cold.decision, fast.decision, noop.decision], ['full', 'fast', 'noop'], route);
    const hash = (s) => JSON.parse(s.baseline).pages[0].__contentSha;
    assert.notStrictEqual(hash(fast), hash(cold), `${route}: the fast build recorded the edited page`);
    assert.strictEqual(noop.baseline, fast.baseline, `${route}: the no-op keeps the baseline the fast build left`);
  }
  for (const what of ['cold', 'fast', 'noop']) assert.deepStrictEqual(outcome(steps.engine[what]), outcome(steps.today[what]), what);
});

// A generation that moves after the inner build succeeded, as a teardown or another build would move it: just before the flow writes
// the snapshot that would bless this run (host/changed-only-flow.js, its compare-and-swap), so the inner build and its end are done.
function moveBeforeTheSnapshotWrite(t) {
  const cas = snapshots.casWriteSnapshot;
  const armed = { on: false };
  t.mock.method(snapshots, 'casWriteSnapshot', function write(ws, ...rest) {
    if (armed.on) {
      armed.on = false;
      const held = snapshots.readSnapshot(ws);
      assert.ok(cas(ws, { ...held, generation: 'another-generation' }, held.generation).ok, 'the generation moved');
    }
    return Reflect.apply(cas, this, [ws, ...rest]);
  });
  return armed;
}

test('on the engine route a generation that moves after the inner build succeeded fails the changed-only apply as today: the conflict, its decision and exit code are reported, no deployed baseline is written or overwritten and the snapshot is not re-blessed', async (t) => {
  const spec = pageSpec();
  const armed = moveBeforeTheSnapshotWrite(t);
  const seen = {};
  for (const route of ['today', 'engine']) {
    // A cold full build.
    const cold = worldOn(t, route, spec);
    armed.on = true;
    const full = await cold.step();
    assert.strictEqual(armed.on, false, `${route}: the move was made`);
    assert.strictEqual(full.exit, 1, `${route} full: ${full.stderr.slice(-600)}`);
    assert.match(full.errors.join(' '), /the workspace changed while this build ran/, `${route} full`);
    assert.strictEqual(full.decision, 'full', route);
    assert.strictEqual(full.baseline, null, `${route} full: no deployed baseline is created`);
    assert.notStrictEqual((snapshots.readSnapshot(cold.folder.workspaceDir) || {}).eligible, true, `${route} full: nothing blessed`);
    // A verified fast page build over a world a clean cold build left.
    const warm = worldOn(t, route, spec);
    const before = await warm.step();
    assert.strictEqual(before.exit, 0, `${route}: ${before.stderr.slice(-600)}`);
    writePage(warm.folder, 'Edited');
    armed.on = true;
    const fast = await warm.step();
    assert.strictEqual(fast.exit, 1, `${route} fast: ${fast.stderr.slice(-600)}`);
    assert.match(fast.errors.join(' '), /the workspace changed while this fast apply ran/, `${route} fast`);
    assert.strictEqual(fast.decision, 'fast', route);
    assert.strictEqual(fast.baseline, before.baseline, `${route} fast: the deployed baseline is not overwritten`);
    assert.notStrictEqual(snapshots.readSnapshot(warm.folder.workspaceDir).eligible, true, `${route} fast: the snapshot is not re-blessed`);
    seen[route] = [outcome(full), outcome(fast)];
  }
  assert.deepStrictEqual(seen.engine, seen.today);
});

// A fast page apply is blessed only by a verify that ran and passed (host/changed-only-flow.js: a fast decision needs `verify.ok`, where a full
// one accepts no verify at all). The inline verify is answered as failed for the fast step alone, through the command's own verify module, so
// the cold build before it is the real one and leaves the baseline the failed fast apply must not overwrite. After it the next apply cannot
// trust the snapshot and builds in full again.
test('on the engine route a fast changed-only page apply whose verify fails exits 1 with its decision and the failed verify: the deployed baseline is not overwritten and the snapshot is not re-blessed', async (t) => {
  const spec = pageSpec();
  const folder = appFolder(spec);
  writePage(folder, 'Kitchen');
  const orgOf = org.makeOrg();
  const verifyModule = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
  const failing = { on: false, calls: 0 };
  const modules = { './host/verify-spec.js': { ...verifyModule, verifySpec: async (...args) => {
    if (!failing.on) return verifyModule.verifySpec(...args);
    failing.calls += 1;
    return { ok: false, checks: [{ kind: 'page', name: 'overview' }], missing: [{ kind: 'page', name: 'overview' }] };
  } } };
  const step = async () => {
    const out = await mainRun(t, spec, { folder, orgOf, argv: CHANGED_ONLY, modules });
    return { exit: out.settled.exitCode, payload: out.run.printed.payload || {}, stderr: out.run.cli.stderrText() };
  };
  const cold = await step();
  assert.strictEqual(cold.exit, 0, cold.stderr.slice(-600));
  assert.strictEqual(cold.payload.changedOnly.decision, 'full');
  const baseline = lastApplied(folder);
  assert.ok(baseline, 'the cold build left a deployed baseline');
  assert.strictEqual(snapshots.readSnapshot(folder.workspaceDir).eligible, true);
  writePage(folder, 'Edited');
  failing.on = true;
  const fast = await step();
  failing.on = false;
  assert.strictEqual(failing.calls, 1, 'the fast apply ran its verify once');
  assert.strictEqual(fast.exit, 1, fast.stderr.slice(-600));
  assert.strictEqual(fast.payload.changedOnly.decision, 'fast');
  assert.strictEqual(fast.payload.ok, true, 'the upload succeeded, but verification did not');
  assert.strictEqual(fast.payload.verify.ok, false, 'the failed verify is reported');
  assert.strictEqual(lastApplied(folder), baseline, 'the deployed baseline is not overwritten');
  assert.notStrictEqual(snapshots.readSnapshot(folder.workspaceDir).eligible, true, 'the snapshot is not re-blessed');
  // Control: with the verify answering again the next apply does not trust the snapshot the failed one left, though the change is one a
  // fast apply could make: it builds in full and records the edit. (A full build over an app it did not make records an uncertified
  // baseline, so that snapshot is not eligible either: only a cold build that made the app, or a verified fast one, blesses.)
  const after = await step();
  assert.strictEqual(after.exit, 0, after.stderr.slice(-600));
  assert.strictEqual(after.payload.changedOnly.decision, 'full');
  assert.strictEqual(after.payload.changedOnly.classify.verdict, 'fast', 'the change alone would have been a fast apply');
  assert.match(after.payload.changedOnly.reason, /snapshot not eligible/);
  assert.notStrictEqual(lastApplied(folder), baseline, 'the edited page is recorded');
});

// The identity a changed-only snapshot is bound to (host/changed-only-flow.js resolveLiveIdentity, identityMatches): the organisation
// (WhoAmI) and the app (found by its unique name). A snapshot recorded against another organisation or another app, or an app deleted
// since, says nothing about what this environment holds, so a changed-only apply over it cannot be fast or a no-op: it falls back to a
// full build: every page is built again (an unchanged one is read and left as it is) and the site map is written again. Only the fallback that proved it made a fresh app (the deleted one) records
// an eligible baseline; the other two leave the snapshot unblessed. The organisation's own identity is fixed, so a foreign organisation
// or app is planted in the snapshot, which is the same mismatch seen from the other side.
test('on the engine route a changed-only apply over a snapshot of another organisation, of another app, or of an app since deleted falls back to a full build of every page and the site map', async (t) => {
  const spec = pageSpec();
  const folder = appFolder(spec);
  writePage(folder, 'Kitchen');
  const orgOf = org.makeOrg();
  const step = async () => {
    const mark = orgOf.mark();
    const out = await mainRun(t, spec, { folder, orgOf, argv: CHANGED_ONLY });
    return { exit: out.settled.exitCode, payload: out.run.printed.payload || {}, stderr: out.run.cli.stderrText(), writes: orgOf.writeNames(mark) };
  };
  const cold = await step();
  assert.strictEqual(cold.exit, 0, cold.stderr.slice(-600));
  assert.strictEqual(cold.payload.changedOnly.decision, 'full');
  const eligible = snapshots.readSnapshot(folder.workspaceDir);
  assert.strictEqual(eligible.eligible, true, 'a verified cold build establishes an eligible baseline');
  const appOf = () => orgOf.find('appmodules', (row) => row.uniquename === spec.app.uniqueName).map((row) => row.appmoduleid);
  assert.deepStrictEqual(appOf(), [eligible.appId]);
  // The control: over the same snapshot, nothing changed, the apply is a no-op that writes nothing.
  const noop = await step();
  assert.strictEqual(noop.payload.changedOnly.decision, 'noop', noop.stderr.slice(-600));
  assert.deepStrictEqual(noop.writes, []);
  for (const identity of ['foreign-org', 'foreign-app', 'deleted']) {
    const planted = { ...eligible };
    if (identity === 'foreign-org') planted.orgId = '11111111-0000-4000-8000-000000000002';
    if (identity === 'foreign-app') planted.appId = '22222222-0000-4000-8000-000000000003';
    snapshots.writeSnapshotAtomic(folder.workspaceDir, planted);
    if (identity === 'deleted') {
      const res = await orgOf.request({ url: `${ENVIRONMENT}/api/data/v9.2/appmodules(${eligible.appId})`, method: 'DELETE', headers: {} });
      assert.strictEqual(res.status || res.statusCode, 204, 'the app is deleted');
    }
    const fallback = await step();
    assert.strictEqual(fallback.exit, 0, `${identity}: ${fallback.stderr.slice(-600)}`);
    assert.strictEqual(fallback.payload.changedOnly.decision, 'full', `${identity} cannot be fast or a no-op`);
    assert.match(fallback.payload.changedOnly.reason, identity === 'foreign-org' ? /orgId mismatch/ : identity === 'foreign-app' ? /appId mismatch/ : /app not found live/);
    assert.deepStrictEqual(Object.keys(fallback.payload.created.pages), ['overview'], `${identity}: the pages phase built every page`);
    assert.ok(fallback.writes.includes('PATCH sitemaps'), `${identity}: the site map is written again: ${JSON.stringify(fallback.writes)}`);
    const [live] = appOf();
    assert.strictEqual(fallback.payload.created.app, live, `${identity}: the build reports the app the environment holds`);
    if (identity === 'deleted') assert.notStrictEqual(live, eligible.appId, 'a fresh app was made in place of the deleted one');
    else assert.strictEqual(live, eligible.appId, `${identity}: the app the environment holds is kept`);
    assert.strictEqual(snapshots.readSnapshot(folder.workspaceDir).eligible, identity === 'deleted', `${identity}: only the proven fresh replacement is eligible`);
  }
});

test('on the engine route a partial apply that is not changed-only ends as today: no decision and no deployed baseline', async (t) => {
  const spec = pageSpec();
  const seen = {};
  for (const route of ['today', 'engine']) {
    const out = await worldOn(t, route, spec).step([...RESUME_ARGV, '--stage', 'data']);
    assert.strictEqual(out.exit, 0, `${route}: ${out.stderr.slice(-600)}`);
    assert.strictEqual(out.decision, null, route);
    assert.strictEqual(out.baseline, null, `${route}: a partial apply records no deployed baseline`);
    seen[route] = outcome(out);
  }
  assert.deepStrictEqual(seen.engine, seen.today);
});

// A dry run from the real entry with each option the dry run's closing line reads: `app.plan` admits a closed set of options
// (engine/operations/app-plan.js PLAN_OPTIONS), so what that line needs is set inside runBuildCommand, never in the command's options.
test('a --changed-only or --stage data dry run from the real entry is admitted by the plan and ends with its summary', async (t) => {
  const spec = pageSpec();
  for (const argv of [['--changed-only'], ['--changed-only', '--no-live-plan'], ['--stage', 'data']]) {
    const folder = appFolder(spec);
    writePage(folder, 'Kitchen');
    const run = engineEntryOver(t).main(spec, { apply: false, folder, argv: ['--non-interactive', ...argv] });
    const settled = await run.result;
    const stderr = run.run.cli.stderrText();
    assert.strictEqual(settled.exitCode, 0, `${argv.join(' ')}: ${settled.thrown ? settled.thrown.message : JSON.stringify(run.run.printed.payload).slice(0, 600)} ${stderr.slice(-600)}`);
    assert.strictEqual(run.run.printed.payload.dryRun, true, argv.join(' '));
    assert.match(stderr, /▢ dry run — /, argv.join(' '));
  }
});
// ---- The command's workspaces are bound before its journal opens --------------------------------------------------------------------
// Each file under `dir` by its path, with its content's hash.
function treeOf(dir) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue;
    const at = path.join(e.parentPath || e.path, e.name);
    out[path.relative(dir, at)] = crypto.createHash('sha256').update(fs.readFileSync(at)).digest('hex');
  }
  return out;
}
// The throwaway workspaces the bases make (host/temp-workspace.js: `model-app-<pid>-<random>` in the plugin's own temp folder), by name.
// Only this process's: the folder is shared, and another test file's process makes `model-app-` throwaways of its own there.
const throwaways = () => (fs.existsSync(workspaceParent()) ? fs.readdirSync(workspaceParent()).filter((n) => n.startsWith(`model-app-${process.pid}-`)) : []);
const journalEvents = (tree, folder) => (tree['build-log.jsonl'] ? fs.readFileSync(path.join(folder.workspaceDir, 'build-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).event) : []);
// One run from main() on the engine route over the real engine host, whose bases are heard: at each of the host's steps ('parts', 'root',
// 'bases', 'bases made', 'bases released') and immediately before and after the journal's run-start (host/build-journal.js openJournal,
// the command's own, made to throw when `journalFails`), the app's workspace files and the throwaways made since the run began are taken.
async function cutRun(t, spec, { folder, argv = RESUME_ARGV, orgOf = org.makeOrg(), answer = null, journalFails = false }) {
  const route = engineEntryOver(t, { org: orgOf, answer });
  const already = throwaways();
  const cuts = [];
  const cut = (at) => {
    const workspace = treeOf(folder.workspaceDir);
    cuts.push(Object.freeze({ at, workspace, events: journalEvents(workspace, folder), throwaways: throwaways().filter((n) => !already.includes(n)).map((n) => treeOf(path.join(workspaceParent(), n))) }));
  };
  const mine = engineHostOver(route.socket, { trace: { push: cut } });
  const journal = { ...realJournal, openJournal: (...args) => {
    cut('before run-start');
    if (journalFails) throw new Error('the journal could not be opened');
    const opened = realJournal.openJournal(...args);
    cut('after run-start');
    return opened;
  } };
  const started = route.main(spec, { argv, folder, modules: { './host/engine-build-host.js': mine.exports, './host/build-journal.js': journal } });
  const settled = await started.result;
  return { route, ...started, settled, cuts, at: (name) => cuts.find((c) => c.at === name), log: mine.log, order: cuts.map((c) => c.at), left: throwaways().filter((n) => !already.includes(n)) };
}
const BOUND_ORDER = ['parts', 'root', 'bases', 'bases made', 'before run-start', 'after run-start', 'bases released'];

test('on the engine route the command\'s two bases are prepared before its journal opens: for a plain and a configuration apply, the throwaway is made and the app folder\'s workspace initialized before run-start, and the journal, its status and an eligible snapshot are untouched until run-start', async (t) => {
  // A plain apply over a workspace a clean changed-only build left eligible.
  const spec = pageSpec();
  const world = worldOn(t, 'engine', spec);
  assert.strictEqual((await world.step()).exit, 0);
  const snapshot = path.join(world.folder.workspaceDir, snapshots.SNAPSHOT_FILE);
  assert.strictEqual(snapshots.readSnapshot(world.folder.workspaceDir).eligible, true, 'the snapshot was left eligible');
  const kept = treeOf(world.folder.workspaceDir);
  const keptEvents = journalEvents(kept, world.folder);
  const plain = await cutRun(t, spec, { folder: world.folder });
  ok(plain);
  assert.deepStrictEqual(plain.order, BOUND_ORDER, 'the bases are prepared, once, before the journal\'s run-start');
  for (const name of ['bases', 'bases made', 'before run-start']) {
    const c = plain.at(name);
    for (const file of ['build-log.jsonl', 'build-status.json', snapshots.SNAPSHOT_FILE, 'manifest.json']) assert.strictEqual(c.workspace[file], kept[file], `${name}: ${file} as the last run left it`);
  }
  assert.deepStrictEqual(plain.at('bases').throwaways, [], 'nothing made before the bases');
  assert.strictEqual(plain.at('bases made').throwaways.length, 1, 'the solution base\'s throwaway is made with the bases');
  assert.deepStrictEqual(plain.at('before run-start').throwaways, plain.at('bases made').throwaways);
  const started = plain.at('after run-start');
  assert.deepStrictEqual(started.events, [...keptEvents, 'run-start'], 'the run-start is the run\'s first journal line');
  assert.strictEqual(started.workspace[snapshots.SNAPSHOT_FILE], kept[snapshots.SNAPSHOT_FILE], 'the eligible snapshot is untouched at run-start');
  assert.notStrictEqual(snapshots.readSnapshot(world.folder.workspaceDir).eligible, true, 'and invalidated by the apply after it, as today');
  assert.ok(fs.existsSync(snapshot));
  assert.deepStrictEqual(plain.left, [], 'the throwaway is removed when the run ends');
  // A configuration apply into a fresh app folder: its workspace is initialized, and the solution base's throwaway is too.
  const bound = boundWorld(boundSpec());
  const configured = await cutRun(t, boundSpec(), { folder: bound.folder, orgOf: bound.orgOf, argv: bound.argv, answer: bound.platform });
  ok(configured);
  assert.deepStrictEqual(configured.order, BOUND_ORDER);
  assert.strictEqual(configured.at('bases').workspace['manifest.json'], undefined, 'the app folder\'s workspace is not initialized before the bases');
  for (const name of ['bases made', 'before run-start']) {
    const c = configured.at(name);
    assert.ok(c.workspace['manifest.json'], `${name}: the app folder's workspace is initialized`);
    assert.deepStrictEqual(c.events, [], `${name}: nothing journaled`);
    for (const file of ['build-status.json', snapshots.SNAPSHOT_FILE]) assert.strictEqual(c.workspace[file], undefined, `${name}: no ${file}`);
    assert.strictEqual(c.throwaways.length, 1);
    assert.ok(Object.keys(c.throwaways[0]).length > 0, `${name}: the configuration's solution base initialized its throwaway`);
  }
  assert.deepStrictEqual(configured.at('after run-start').events, ['run-start']);
  assert.deepStrictEqual(configured.left, []);
});

test('on the engine route a workspace bound to another environment, or malformed, refuses the run before its journal opens: no journal line, status or snapshot is written, nothing is sent, no build body runs and nothing is left behind', async (t) => {
  for (const [what, corrupt, code] of [
    ['bound to another environment', (text) => text.split(ENVIRONMENT).join('https://fabrikam.crm.dynamics.com'), /belongs to a different environment/],
    ['malformed', () => 'not json', /manifest|JSON/i],
  ]) {
    const spec = pageSpec();
    const world = worldOn(t, 'engine', spec);
    assert.strictEqual((await world.step()).exit, 0, what);
    assert.strictEqual(snapshots.readSnapshot(world.folder.workspaceDir).eligible, true, `${what}: the snapshot was left eligible before the refused run`);
    const manifest = path.join(world.folder.workspaceDir, 'manifest.json');
    const was = fs.readFileSync(manifest, 'utf8');
    fs.writeFileSync(manifest, corrupt(was));
    assert.notStrictEqual(fs.readFileSync(manifest, 'utf8'), was, `${what}: the manifest was changed`);
    const kept = treeOf(world.folder.workspaceDir);
    const run = await cutRun(t, spec, { folder: world.folder });
    // The error main() rejects with (its catch prints it and exits 1; the harness has none, so the rejection is the run's answer).
    const refused = run.settled.thrown;
    assert.match(`${refused && refused.message}`, code, `${what}: the binding's refusal is the run's`);
    assert.deepStrictEqual(run.order, ['parts', 'root', 'bases'], `${what}: refused at the bases, before the journal`);
    assert.deepStrictEqual(treeOf(world.folder.workspaceDir), kept, `${what}: the workspace is as it was`);
    assert.deepStrictEqual(run.route.wire, [], `${what}: nothing sent`);
    assert.deepStrictEqual(run.log.built, [], `${what}: no root was handed to the command, so no build body ran`);
    assert.deepStrictEqual(run.left, [], `${what}: no throwaway is left`);
    assert.ok(fs.existsSync(world.folder.appDir), `${what}: the app folder is kept`);
  }
});

test('on the engine route a journal that cannot be opened ends the root once and releases the bases it prepared once, keeping the app folder', async (t) => {
  const spec = pageSpec();
  const folder = appFolder(spec);
  writePage(folder, 'Kitchen');
  const run = await cutRun(t, spec, { folder, argv: PUBLISH, journalFails: true });
  assert.strictEqual(run.settled.thrown && run.settled.thrown.message, 'the journal could not be opened', 'the journal\'s failure is the run\'s');
  assert.deepStrictEqual(run.order, ['parts', 'root', 'bases', 'bases made', 'before run-start', 'bases released']);
  assert.deepStrictEqual(run.log.bases, ['prepare', 'made', 'release'], 'prepared once and released once');
  assert.deepStrictEqual(run.log.order, ['settleOuter'], 'the root ended once, by the outer net');
  assert.deepStrictEqual(run.route.wire, [], 'nothing sent');
  assert.deepStrictEqual(run.left, []);
  assert.ok(fs.existsSync(folder.appDir) && fs.existsSync(folder.workspaceDir), 'the app folder is kept');
});

// ---- The page source is removed where the pages phase ends ----------------------------------------------------------------------------
// The attempt's page backend is its lease's, and its throwaway workspace (host/genpage-sdk.js: `genpage-<pid>-<random>` in the plugin's temp
// folder, holding every page's source) is removed by the pages phase as it ends, before it releases the app's pages lock, as today's route
// removes the backend it makes itself: a failure in a later phase must find no page source left behind.
const makerSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const STORAGE_CALLS = ['readText', 'writeTextAtomic', 'deleteFile', 'deleteByPrefix', 'ensureContainer', 'exists'];
// The app's pages lock (host/sdk-build.js acquireAppPagesLease: `app-pages.<hash>.lock` in the app's workspace) is held.
const pagesLocked = (folder) => fs.existsSync(folder.workspaceDir) && fs.readdirSync(folder.workspaceDir).some((n) => n.startsWith('app-pages.'));
// Whether a page workspace holds the page's own source (a file is read only while it is still there: the workspace is being written).
const holdsPage = (dir) => {
  try {
    return fs.readdirSync(dir, { recursive: true }).some((n) => { const at = path.join(dir, String(n)); return fs.statSync(at).isFile() && fs.readFileSync(at, 'utf8').includes('KitchenPage'); });
  } catch { return false; }
};
async function until(done, what) {
  for (const end = Date.now() + 5000; !done();) {
    if (Date.now() > end) throw new Error(`still waiting: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// One page apply from main() on the engine route whose page work is watched; `result` settles with the run:
//   made       each page workspace this process made, in order (host/genpage-sdk.js takes its storage from host/maker-sdk.js);
//   storage    `storage(name, args, call)` answers each of their storage calls (`call()` makes the real one);
//   seen       at each request the run sends: whether the pages lock is held, which page workspaces are on disk and hold the page, and stderr by then;
//   face       ace(genpage): operations that stand in for the backend's own in the body's view of it;
//   disposals  each disposal the body asks of its page backend, through `dispose(real)`: whether the pages lock was held then, and its answer;
//   thrown     what the body threw.
function watchedPageRun(t, { argv = PUBLISH, storage = (name, args, call) => call(), dispose = (real) => real(), face = () => ({}), answer = () => null } = {}) {
  const spec = pageSpec();
  const folder = appFolder(spec);
  writePage(folder, 'Kitchen');
  const made = [];
  const realStorage = makerSdk.createNodeWorkspaceStorage;
  t.mock.method(makerSdk, 'createNodeWorkspaceStorage', (dir, ...rest) => {
    const own = realStorage(dir, ...rest);
    if (!path.basename(dir).startsWith(`genpage-${process.pid}-`)) return own;
    made.push(dir);
    const heard = {};
    for (const name of STORAGE_CALLS) heard[name] = (...args) => storage(name, args, () => own[name](...args));
    return heard;
  });
  const disposals = [];
  const thrown = [];
  const hear = (genpage) => Object.freeze({ ...genpage, ...face(genpage), dispose: () => {
    const asked = { locked: pagesLocked(folder), on: made.filter((d) => fs.existsSync(d)) };
    disposals.push(asked);
    return dispose(() => genpage.dispose()).then((answer) => { asked.answer = answer; return answer; });
  } });
  const body = { ...realSdkBuild, openApplyEntry: (binding) => {
    const real = realSdkBuild.openApplyEntry(binding);
    return Object.freeze({ seal: real.seal, run: (s, o, sealed) => real.run(s, o.genpage ? Object.freeze({ ...o, genpage: hear(o.genpage) }) : o, sealed).catch((e) => { thrown.push(e); throw e; }) });
  } };
  const seen = [];
  let started = null;
  const route = engineEntryOver(t, { org: org.makeOrg(), answer: (req) => {
    const locked = pagesLocked(folder);
    seen.push({ url: `${req.method} ${req.url.replace(/^.*\/api\/data\/v9\.\d\//, '')}`, locked, on: made.filter((d) => fs.existsSync(d)), source: locked ? made.filter(holdsPage) : [], stderr: started ? started.run.cli.stderrText() : '' });
    return answer(req);
  } });
  started = route.main(spec, { argv, folder, modules: { './host/sdk-build.js': body } });
  const result = started.result.then((settled) => {
    const firstLocked = seen.findIndex((s) => s.locked);
    const after = firstLocked < 0 ? undefined : seen.slice(firstLocked).find((s) => !s.locked);
    return { settled, stderr: started.run.cli.stderrText(), afterPages: after, left: made.filter((d) => fs.existsSync(d)) };
  });
  return { folder, made, seen, disposals, thrown, result };
}

test('on the engine route the pages phase removes this attempt\'s page source before it releases the app\'s pages lock: at the first request after the pages phase it is already gone, not only at the run\'s end; a clean one is not warned about', async (t) => {
  const run = watchedPageRun(t);
  const out = await run.result;
  assert.strictEqual(out.settled.exitCode, 0, out.stderr.slice(-600));
  assert.deepStrictEqual(out.left, [], 'nothing is left at the end, on either route');
  assert.ok(out.afterPages, 'a request follows the pages phase');
  const during = run.seen.slice(0, run.seen.indexOf(out.afterPages));
  // The pages phase's workspaces (one per language its backend works in).
  const pages = run.made.filter((d) => during.some((s) => s.on.includes(d)));
  assert.ok(pages.length > 0 && run.seen.some((s) => s.locked && pages.some((d) => s.source.includes(d))), 'the pages phase held the page\'s source in its workspace');
  assert.deepStrictEqual(out.afterPages.on.filter((d) => pages.includes(d)), [], `at the first request after the pages phase (${out.afterPages.url}) its page source is gone`);
  assert.deepStrictEqual(run.disposals.map((d) => [d.locked, d.on]), [[true, pages]], 'the body disposed its backend once, while its pages lock was held');
  assert.deepStrictEqual(run.disposals[0].answer, { left: [] });
  assert.doesNotMatch(out.stderr, /page workspace could not be removed/, 'a backend that left nothing is not warned about');
});

// The pages phase's page listing gives up while the listing it started is still making its workspace: the first storage call of that
// workspace is held under a gate, and the listing answers the body that it failed, which halts the phase.
function abandonedListing() {
  let open;
  let reached;
  const gate = new Promise((resolve) => { open = resolve; });
  const started = new Promise((resolve) => { reached = resolve; });
  const state = { held: 'not yet', open };
  state.storage = (name, args, call) => {
    if (state.held !== 'not yet') return call();
    state.held = 'held';
    reached();
    return gate.then(call).finally(() => { state.held = 'settled'; });
  };
  state.face = (genpage) => ({ enumerateEnv: () => {
    genpage.enumerateEnv().catch(() => {});
    return started.then(() => ({ ok: false, error: 'the page listing could not be read' }));
  } });
  return state;
}
test('on the engine route a halt inside the pages phase while a page storage call is under way keeps the pages lock until that call has settled and the workspace is removed; the halt is the run\'s', async (t) => {
  const hold = abandonedListing();
  const run = watchedPageRun(t, { storage: hold.storage, face: hold.face });
  try {
    await until(() => hold.held === 'held' && (run.disposals.length > 0 || !pagesLocked(run.folder)), 'the pages phase to end');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.strictEqual(hold.held, 'held', 'the page storage call is still under way');
    assert.deepStrictEqual(run.disposals.map((d) => [d.locked, d.on]), [[true, run.made]], 'the halted pages phase disposed its backend, with the lock held');
    assert.strictEqual(run.made.length, 1);
    assert.ok(pagesLocked(run.folder), 'the pages lock is held while the backend\'s disposal waits for the call');
    assert.ok(fs.existsSync(run.made[0]), 'the workspace is kept until the call settles');
  } finally {
    hold.open();
    await run.result.catch(() => {});
  }
  const out = await run.result;
  assert.strictEqual(hold.held, 'settled');
  assert.notStrictEqual(out.settled.exitCode, 0, out.stderr.slice(-600));
  assert.deepStrictEqual(run.thrown.map((e) => e.code), ['pages-existence-failed'], 'one attempt, halted in its pages phase');
  assert.strictEqual(run.thrown[0].disposeFailure, undefined, 'a disposal that succeeded is no failure');
  assert.deepStrictEqual(run.disposals[0].answer, { left: [] });
  assert.ok(!pagesLocked(run.folder), 'the lock is released');
  assert.deepStrictEqual(out.left, [], 'the workspace is removed');
});
test('on the engine route a page workspace the pages phase could not remove is reported once, naming it, as the phase disposes of it, and not again at the attempt\'s end', async (t) => {
  const rm = fs.rmSync;
  let refused = null;
  t.mock.method(fs, 'rmSync', function rmSync(target, ...rest) {
    if (refused === null && path.basename(String(target)).startsWith(`genpage-${process.pid}-`)) { refused = String(target); throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); }
    return Reflect.apply(rm, this, [target, ...rest]);
  });
  const run = watchedPageRun(t);
  const out = await run.result;
  try {
    assert.strictEqual(out.settled.exitCode, 0, out.stderr.slice(-600));
    assert.strictEqual(refused, run.made[0], 'the pages phase\'s workspace is the one that could not be removed');
    assert.deepStrictEqual(run.disposals.map((d) => d.answer), [{ left: [refused] }], 'the body\'s disposal answered what it left');
    const warning = `page source may be left on disk: ${refused}`;
    assert.strictEqual(out.stderr.split(warning).length - 1, 1, `reported once: ${out.stderr.slice(-800)}`);
    assert.ok(out.afterPages && out.afterPages.stderr.includes(warning), 'reported as the pages phase disposed of it, before the run went on');
  } finally { if (refused || run.made[0]) rm(refused || run.made[0], { recursive: true, force: true }); }
});

test('on the engine route a page backend whose disposal fails after a pages phase that succeeded fails the attempt with that failure; after a halt, the halt stays the error and carries it, reported once; the lock is released either way, a dispose() that throws as it is called included, and the disposal is not asked again', async (t) => {
  // A dispose() that throws as it is called, rather than rejecting, is the same failure, and the lock is released all the same.
  for (const [halted, sync] of [[false, false], [true, false], [false, true]]) {
    const failure = new Error('the page backend could not be disposed');
    const asked = [];
    const run = watchedPageRun(t, {
      ...(halted ? { face: () => ({ enumerateEnv: async () => ({ ok: false, error: 'the page listing could not be read' }) }) } : {}),
      dispose: (real) => { asked.push('dispose'); if (sync) throw failure; return real().then(() => { throw failure; }); },
    });
    const out = await run.result;
    assert.notStrictEqual(out.settled.exitCode, 0, `${halted}/${sync}: ${out.stderr.slice(-600)}`);
    assert.deepStrictEqual(asked, ['dispose'], `${halted}/${sync}: disposed once, never again after it failed`);
    assert.strictEqual(run.thrown.length, 1, `${halted}/${sync}: one attempt`);
    if (halted) {
      assert.strictEqual(run.thrown[0].code, 'pages-existence-failed', 'the halt stays the error');
      assert.strictEqual(run.thrown[0].disposeFailure, failure, 'and carries the disposal\'s failure');
      assert.ok(!Object.keys(run.thrown[0]).includes('disposeFailure'));
    } else {
      assert.strictEqual(run.thrown[0], failure, 'the disposal\'s failure is the attempt\'s error');
      assert.ok(out.afterPages === undefined || !/PublishXml|PublishAllXml/.test(out.afterPages.url), 'nothing after the pages phase is published');
    }
    assert.doesNotMatch(out.stderr, /disposeFailure/, `${halted}/${sync}: not reported again through the attempt's own disposal`);
    assert.ok(!pagesLocked(run.folder), `${halted}/${sync}: the lock is released`);
    assert.deepStrictEqual(out.left, [], `${halted}/${sync}: the workspace is removed`);
  }
});