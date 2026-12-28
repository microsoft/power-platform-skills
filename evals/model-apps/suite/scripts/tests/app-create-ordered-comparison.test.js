'use strict'; // @test area=support layer=entry kind=guard
// The app half of the ordered comparison's own proof (helpers/app-create-ordered-comparison.js over helpers/app-create-ordered-preload.js,
// around the page half's unchanged helpers/create-ordered-comparison.js and helpers/create-ordered-trace-preload.js). Both runs here use this
// checkout's plugin, so every run of a scenario must be the same as the one before it, and every deliberate change made to the second run
// (`perturb`) must be found, at the event where it was made. The four the design names:
//   - one character of a fixed id on the command line (the first page's);
//   - one unrelated file left behind by a create that failed (in the work folder, and beside the kept record);
//   - one byte of a request sent before the fault, in `role:uncoded` (the app's POST) - also under that scenario's approved stop, which
//     must not excuse it;
//   - a module loaded that the run does not load, and one the run loads later loaded first;
// and beside them an environment read, a random draw and one byte of a request header. A trace that does not reach the end of its run is a
// difference too, and the scenario list is the named one: one healthy create, thirteen routes x five failed answers and the extensions.
// The family comparison beside it (helpers/app-create-family-comparison.js) is held to its named list here too, so a catalog case added,
// dropped or renamed shows up when the tests run, not only when that comparison is next run.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PLUGIN_ROOT, REPO_ROOT } = require('./helpers/plugin-root.js');
const { SCENARIOS, EXTENSIONS, ROUTES, EXPECT, PAGE_A, compareScenario, runOnce, differences } = require('./helpers/app-create-ordered-comparison.js');
const family = require('./helpers/app-create-family-comparison.js');

const scenario = (id) => {
  const sc = [...SCENARIOS, ...EXTENSIONS].find((s) => s.id === id);
  assert.ok(sc, `no scenario ${id}`);
  return sc;
};
const roots = fs.mkdtempSync(path.join(os.tmpdir(), 'app-ordered-'));
let rootCount = 0;
const freshRoot = () => path.join(roots, String((rootCount += 1)));
// The same tree on both sides: the whole run must be the same (no stop, no record of its own: both sides keep the same files).
const compare = (id, perturb) => compareScenario(scenario(id), { baseTree: PLUGIN_ROOT, headTree: PLUGIN_ROOT, root: freshRoot(), perturb, expect: {} });
const mainEvents = (run) => run.events.filter((e) => e[1] === 0).map((e) => JSON.stringify([e[1], ...e.slice(2, e[e.length - 1] === 'record' ? -1 : undefined)]));
const onlyTraceDifference = (r) => {
  assert.equal(r.differences.length, 1, JSON.stringify(r.differences, null, 1).slice(0, 4000));
  const [d] = r.differences;
  assert.equal(d.section, 'trace');
  assert.equal(d.thread, 'main');
  return d;
};
// A change that moves what the run goes on to do (an id it sends, a draw that moves every later draw): its first difference is the trace's.
const firstTraceDifference = (r) => {
  const [d] = r.differences;
  assert.ok(d, 'the change was found');
  assert.equal(d.section, 'trace', JSON.stringify(r.differences, null, 1).slice(0, 4000));
  assert.equal(d.thread, 'main');
  return d;
};
const firstIndex = (run, predicate) => {
  const at = mainEvents(run).findIndex((e) => predicate(JSON.parse(e)));
  assert.ok(at >= 0, 'the run has no such event');
  return at;
};
const isWriteDispatch = (e) => e[1] === 'dispatch' && e[2] !== 'GET';
// One byte of the app's name in the app's POST (write 1): the service still takes it, so the run goes on to the role write and its fault.
const BYTE = { kind: 'request-before-fault', write: 1, from: '"name":"Account Metrics"', to: '"name":"Account Metricz"' };

process.on('exit', () => fs.rmSync(roots, { recursive: true, force: true, maxRetries: 5 }));

it('the scenarios are the named ones: a healthy create, 13 routes x 5 failed answers, and the 19 extensions', () => {
  const kinds = ['coded', 'uncoded', 'intermediary', 'lost', 'truncated'];
  const routes = ['app', 'sitemap', 'attach', 'role', 'setting', 'setting-update', 'member-1', 'member-2', 'member-3', 'member-4', 'publish', 'rollback-batch', 'rollback-delete'];
  assert.deepEqual(ROUTES.map((r) => r.id), routes);
  assert.deepEqual(SCENARIOS.map((s) => s.id), ['healthy', ...routes.flatMap((r) => kinds.map((k) => `${r}:${k}`))]);
  const lookups = ['role-template', 'setting-definition', 'setting-row'];
  assert.deepEqual(EXTENSIONS.map((s) => s.id), ['role-plus-second-add', ...lookups.map((l) => `lookup-failed:${l}`), ...lookups.map((l) => `lookup-malformed:${l}`),
    'setting-no-op', 'uppercase-business-guid', 'missing-page-name', 'draft', 'residual-n',
    ...['app', 'sitemap', 'attach', 'role', 'setting', 'member-1', 'publish'].map((w) => `interrupted:${w}`)]);
  assert.equal(EXPECT.size, 85);
});

it('the family comparison runs the 145 scenarios its manifest names, one for one and in order', () => {
  assert.equal(family.MANIFEST.length, 145);
  assert.deepEqual(family.scenarios(REPO_ROOT).map((s) => s.id), family.MANIFEST);
});

describe('two runs of one tree are the same', { concurrency: 1 }, () => {
  for (const id of ['healthy', 'role:uncoded', 'attach:lost', 'interrupted:setting']) {
    it(id, async () => {
      const r = await compare(id);
      assert.deepEqual(r.differences, []);
      assert.ok(r.base.events.length > 1000, 'the trace is a whole run');
    });
  }
});

describe('each deliberate change is found at the event where it was made', { concurrency: 1 }, () => {
  it('one character of the first page\'s id on the command line: at the first event that names the page', async () => {
    const r = await compare('healthy', { kind: 'guid-character', id: PAGE_A });
    const d = firstTraceDifference(r);
    assert.equal(d.index, firstIndex(r.base, (e) => JSON.stringify(e).includes(PAGE_A)));
    assert.ok(d.base.includes(PAGE_A), d.base);
    assert.ok(d.head.includes(`${PAGE_A.slice(0, -1)}0`) && !d.head.includes(PAGE_A), d.head);
  });

  it('a file left behind by a create that failed: in the files, and nowhere else', async () => {
    const r = await compare('role:uncoded', { kind: 'leave-file', at: 'work/left-behind.txt' });
    assert.equal(r.base.exit.status, 1, 'the create fails');
    assert.equal(r.differences.length, 1, JSON.stringify(r.differences, null, 1));
    const [d] = r.differences;
    assert.equal(d.section, 'files');
    assert.deepEqual(d.missing, []);
    assert.deepEqual(d.extra.map((f) => f.split(' ')[0]), ['work/left-behind.txt']);
  });

  it('a file left beside the kept record: in the files, and nowhere else', async () => {
    const r = await compare('role:uncoded', { kind: 'leave-file', at: 'config/model-apps/app-create/left-behind.txt' });
    assert.ok(r.base.files.some((f) => /^config\/model-apps\/app-create\/[0-9a-f]{64}\.json /.test(f)), 'the failed create keeps its record there');
    assert.equal(r.differences.length, 1, JSON.stringify(r.differences, null, 1));
    assert.deepEqual(r.differences[0].extra.map((f) => f.split(' ')[0]), ['config/model-apps/app-create/left-behind.txt']);
  });

  it('one byte of the app\'s POST in role:uncoded, sent before the fault: at that request', async () => {
    const r = await compare('role:uncoded', BYTE);
    const d = firstTraceDifference(r);
    assert.equal(d.index, firstIndex(r.base, isWriteDispatch));
    assert.match(d.base, /^\[0,"dispatch","POST","[^"]*\/appmodules"/);
    assert.match(d.head, /^\[0,"dispatch","POST","[^"]*\/appmodules"/);
    assert.notEqual(d.base, d.head);
  });

  it('the same byte under role:uncoded\'s approved stop: the stop does not excuse it', async () => {
    const sc = scenario('role:uncoded');
    const expect = EXPECT.get(sc.id);
    assert.ok(expect.stop, 'role:uncoded is an approved stop');
    const base = await runOnce(sc, PLUGIN_ROOT, freshRoot());
    const head = await runOnce(sc, PLUGIN_ROOT, freshRoot(), { perturb: BYTE });
    const found = differences(sc, base, head, { expect, healthyBase: base, refs: { reread: [], report: [] } });
    const [d] = found;
    assert.ok(d && d.section === 'trace', JSON.stringify(found, null, 1).slice(0, 4000));
    assert.equal(d.index, firstIndex(base, isWriteDispatch));
    assert.match(d.head, /^\[0,"dispatch","POST","[^"]*\/appmodules"/);
  });

  it('a module loaded that the run does not load: at that load', async () => {
    const before = await runOnce(scenario('healthy'), PLUGIN_ROOT, freshRoot());
    const loaded = new Set(before.events.filter((e) => e[2] === 'load').map((e) => e[3]));
    const module = fs.readdirSync(path.join(PLUGIN_ROOT, 'scripts', 'host')).filter((f) => f.endsWith('.js')).sort().find((f) => !loaded.has(`<PLUGIN>/scripts/host/${f}`));
    assert.ok(module, 'a host module the create does not load');
    const r = await compare('healthy', { kind: 'load', module: `scripts/host/${module}` });
    const d = firstTraceDifference(r);
    assert.ok(d.head.startsWith(`[0,"load","<PLUGIN>/scripts/host/${module}"`), d.head);
  });

  it('a module the run loads later, loaded first: at that load', async () => {
    const before = await runOnce(scenario('healthy'), PLUGIN_ROOT, freshRoot());
    // The first module apps.js itself loads (not the record's: a record load is the record's own, and may move).
    const first = before.events.find((e) => e[2] === 'load' && e[4] === '<PLUGIN>/scripts/apps.js' && e[e.length - 1] !== 'record');
    assert.ok(first, 'apps.js loads a module');
    const module = first[3].replace('<PLUGIN>/', '');
    const r = await compare('healthy', { kind: 'load', module });
    const d = firstTraceDifference(r);
    assert.ok(d.head.startsWith(`[0,"load","<PLUGIN>/${module}"`), d.head);
    assert.ok(d.index < firstIndex(r.base, (e) => e[1] === 'load' && e[2] === `<PLUGIN>/${module}`), 'earlier than the run loads it');
  });

  it('an environment read: at the read', async () => {
    const d = onlyTraceDifference(await compare('healthy', { kind: 'env-read' }));
    assert.equal(d.head, '[0,"env","get","APP_ORDERED_CONTROL"]');
  });

  it('a random id drawn: at the draw', async () => {
    const r = await compare('healthy', { kind: 'draw' });
    const d = firstTraceDifference(r);
    assert.equal(d.headIndex, firstIndex(r.head, (e) => e[1] === 'draw'));
    assert.match(d.head, /^\[0,"draw","randomUUID","[0-9a-f-]{36}"\]$/);
  });

  it('one byte of a request header: at the first write', async () => {
    const r = await compare('healthy', { kind: 'header-byte', write: 1 });
    const d = firstTraceDifference(r);
    assert.equal(d.index, firstIndex(r.base, isWriteDispatch));
    assert.match(d.head, /^\[0,"dispatch","POST",/);
  });
});

it('a trace that does not reach the end of its run is a difference', async () => {
  const sc = scenario('healthy');
  const run = await runOnce(sc, PLUGIN_ROOT, freshRoot());
  assert.deepEqual(differences(sc, run, run), []);
  const cut = { ...run, events: run.events.filter((e) => !['exit', 'end'].includes(e[2])) };
  assert.deepEqual(differences(sc, run, cut).map((d) => [d.section, d.run]), [['incomplete', 'head']]);
});
