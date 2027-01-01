'use strict';
// The small scenarios of the schedule replay's named witnesses (schedule-replay-witnesses.test.js), shared with the child process
// that replays them under a planted change to the code under test (replay-plant-child.js): the specs, one build under replay on a
// fresh fake environment, the stable rebuild of witness a, and the helpers that read a merged trace (replay-trace.js events).
require('./replay-determinism.js');
const assert = require('node:assert/strict');
const { openLifecycle } = require('./replay-lifecycle.js');
const { createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');

const TABLE = 'contoso_item';
const SHELL = { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: TABLE, title: 'Items' }] }] }] };
const ENTITY = {
  schemaName: TABLE, displayName: 'Item', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: [{ schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['A', 'B'] }],
};
const base = (more) => ({
  schemaVersion: 2, minimumPluginVersion: '2.21.0',
  solution: { uniqueName: 'ContosoWitness', displayName: 'Contoso Witness', publisherPrefix: 'contoso' },
  app: { name: 'Witness', uniqueName: 'contoso_witness' },
  entities: [ENTITY], appShell: SHELL, ...more,
});
// Two plain charts on one table: the charts phase runs them as two workers at once (runner.mapLimit), so their creates are
// outstanding together.
const twoCharts = () => base({
  charts: [
    { entity: TABLE, name: 'First Kinds', chartType: 'Pie', groupBy: 'contoso_kind', measure: 'count' },
    { entity: TABLE, name: 'Second Kinds', chartType: 'Column', groupBy: 'contoso_kind', measure: 'count' },
  ],
});
// Witness a: chart A declared (managed, edited between the two builds by its chart type), chart B plain, on one table.
const declaredChart = { entity: TABLE, name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' };
const plainChart = { entity: TABLE, name: 'Plain Kinds', chartType: 'Column', groupBy: 'contoso_kind', measure: 'count' };
const stableCharts = (chartType) => base({ createIdentity: 'stable-v1', charts: [{ ...declaredChart, chartType }, plainChart] });

// ---- reading a trace -----------------------------------------------------------------------------------------------------------------
const bodyOf = (e) => String((e && e.body) || (e && e.req && e.req.body) || '');
const sends = (r, pred = () => true) => r.events.filter((e) => e.type === 'send' && pred(e));
const indexOf = (r, pred) => r.events.findIndex(pred);
const answerAt = (r, send) => indexOf(r, (e) => e.type === 'answer' && e.send === send.send);
const sendAt = (r, send) => r.events.indexOf(send);
const lineAt = (r, re) => indexOf(r, (e) => e.type === 'line' && re.test(e.text));
const lines = (r, re) => r.events.filter((e) => e.type === 'line' && re.test(e.text)).map((e) => e.text);
const isChartCreate = (e) => e.method === 'POST' && /^\/savedqueryvisualizations\?/.test(e.target);
const named = (name) => (e) => bodyOf(e).includes(`"name":"${name}"`);
// Without the publish of the solution's creation record, by its id, the one version 8 UUID here: it follows every other when a build ends, and no witness is about it.
const OF_RECORD = /<webresource>\{[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}\}<\/webresource>/;
const isPublish = (e) => e.method === 'POST' && /^\/PublishXml/.test(e.target) && !OF_RECORD.test(typeof e.body === 'string' ? e.body : JSON.stringify(e.body));
const chartRows = (lc, name) => [...lc.org.rowsOf('savedqueryvisualizations').values()].filter((row) => row.data.name === name);
const firstAsked = (list) => list[0];
const lastAsked = (list) => list[list.length - 1];

// The answers two witnesses force: the first chart's create refused (b, d), and the first conditional PATCH of a default view lost (f).
const refuseFirstChart = (e) => (isChartCreate(e) && named('First Kinds')(e) ? { kind: 'status', status: 400 } : undefined);
// A chooser that holds the second chart's create for as long as anything else is outstanding, and answers the rest in request order.
const holdSecondChart = (list) => list.find((e) => !(isChartCreate(e) && named('Second Kinds')(e))) || list[0];
function loseFirstViewPatch() {
  let lost = null;
  const answerFor = (e) => {
    if (lost || e.method !== 'PATCH' || !/^\/savedqueries\(/.test(e.target)) return undefined;
    lost = e.target;
    return { kind: 'lost' };
  };
  return { answerFor, lost: () => lost };
}

// One build of `spec` under replay, on a fresh fake environment in the empty folder `root` (a test makes it with temp-dirs.js; the
// child process is handed one). `answerFor` and `choose` as createReplay takes them (held: nothing is answered until the chooser
// releases it); `sleep` records the waits of the CLI's retry loop instead of taking them.
async function witness(spec, { root, choose = firstAsked, answerFor, gated = false, createMakerSdk: factory, run } = {}) {
  const lc = await openLifecycle({ root, ...(factory ? { createMakerSdk: factory } : {}) });
  const waits = [];
  const options = { gated, sleep: async (ms) => { waits.push(ms); } };
  const r = await lc.phase('build', { run: run ? () => run(lc, options) : () => lc.harness.build(spec, options), choose, answerFor, eager: false });
  assert.deepEqual(r.unexpected, [], 'the fake saw only requests it models');
  return { lc, r, waits };
}

// Witness a's rebuild. A stable-v1 build of both charts first (as the CLI runs it: gated, with an attempt send observer); then neither
// chart is in the solution and the table is in it without its subcomponents (rootcomponentbehavior 1), as when a maker added the table
// on its own; then the rebuild, with chart A's type changed, under `choose` and with or without the send observer.
async function sharedMembership({ root, choose, observed }) {
  const lc = await openLifecycle({ root });
  const built = await lc.phase('build', { run: () => lc.harness.build(stableCharts('Pie'), { gated: true, sendObserver: createAttemptSendObserver() }), eager: true });
  assert.equal(built.value && built.value.result.ok, true, built.text);
  const id = (name) => chartRows(lc, name)[0].id.toLowerCase();
  const ids = { a: id('By Kind'), b: id('Plain Kinds') };
  const components = lc.org.rowsOf('solutioncomponents');
  const bare = (v) => String(v).replace(/[{}]/g, '').toLowerCase();
  for (const [key, row] of [...components]) {
    if (bare(row.data.objectid) === ids.a || bare(row.data.objectid) === ids.b) components.delete(key);
    else if (row.data.componenttype === 1) row.data.rootcomponentbehavior = 1;
  }
  const r = await lc.phase('rebuild', {
    run: () => lc.harness.build(stableCharts('Column'), { gated: true, ...(observed ? { sendObserver: createAttemptSendObserver() } : {}) }),
    choose, eager: false,
  });
  assert.deepEqual(r.unexpected, []);
  assert.equal(r.value && r.value.result.ok, true, r.text);
  return { r, ids };
}

// What the rebuild did with B's add: the order of the two adds, whether B's add left before A's step finished (A's window open), and
// whether the bindings store was written in the run of file and line events just before B's add.
function sharedMembershipShape({ r, ids }) {
  const reads = sends(r, (e) => e.method === 'GET' && /^\/solutioncomponents\?/.test(e.target));
  assert.equal(reads.length, 1, 'one membership read, shared by both workers');
  const adds = sends(r, (e) => e.method === 'POST' && e.target === '/AddSolutionComponent');
  for (const add of adds) assert.ok(sendAt(r, add) > answerAt(r, reads[0]), 'each add waits for the one read');
  const aWrite = sends(r, (e) => e.method === 'PATCH' && /^\/savedqueryvisualizations\(/.test(e.target));
  assert.equal(aWrite.length, 1, "A's managed write");
  const order = adds.map((e) => (JSON.parse(bodyOf(e)).ComponentId.toLowerCase() === ids.a ? 'A' : 'B'));
  assert.deepEqual([...order].sort(), ['A', 'B']);
  const bAt = sendAt(r, adds[order.indexOf('B')]);
  let storeWritten = false;
  for (let i = bAt - 1; i >= 0 && (r.events[i].type === 'file' || r.events[i].type === 'line'); i -= 1) {
    const e = r.events[i];
    if (e.type === 'file' && e.op === 'replace' && /managed-bindings\.[^/]*\.json$/.test(e.rel)) storeWritten = true;
  }
  return { order: order.join(''), insideAsWindow: bAt < lineAt(r, /✓ chart "By Kind"/), storeWritten };
}

module.exports = {
  TABLE, twoCharts, stableCharts,
  bodyOf, sends, indexOf, answerAt, sendAt, lineAt, lines, isChartCreate, named, isPublish, chartRows, firstAsked, lastAsked,
  refuseFirstChart, holdSecondChart, loseFirstViewPatch, witness, sharedMembership, sharedMembershipShape,
};
