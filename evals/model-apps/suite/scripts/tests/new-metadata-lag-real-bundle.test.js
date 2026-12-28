'use strict'; // @test area=build layer=root kind=behaviour
// A first build that is faster than the service: a relationship's create, or the insert of the sample rows that bind its lookup, is refused because a server does not know yet
// what the build made a moment ago (engine/features/tables/new-metadata-lag.js). The real SDK and the plugin's own HTTP client over the stateful fake: the build waits and sends
// the same request again, only for what this run made; anything else is final, and nothing is written twice. Off: the build stops with the service's raw text, as 2.30.0 did.
const test = require('node:test');
const assert = require('node:assert/strict');
const { answer, cut } = require('./helpers/publish-once-env.js');
const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS } = require('./helpers/lifecycle-harness.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');

// The two answers as they came, the ids and the version of the cache replaced; the second goes on with the service's stack.
const NOT_CACHED = (id) => answer(400, '0x80041102', `The entity with EntityId = '${id}' was not found in the MetadataCache.LazyDynamicMetadataCache with version 9495075 and timestamp 9495075`);
const undeclared = (set, name) => `Error identified in Payload provided by the user for Entity :'${set}', For more information on this error please follow this help link https://go.microsoft.com/fwlink/?linkid=2195293  ---->  InnerException : Microsoft.OData.ODataException: An undeclared property '${name}' which only has property annotations in the payload but no property value was found in the payload. In OData, only declared navigation properties and declared named streams can be represented as properties without values.\r\n   at Microsoft.OData.JsonLight.ODataJsonLightResourceDeserializer.ReadUndeclaredProperty()`;
const UNDECLARED = (set, name) => answer(400, '0x80048d19', undeclared(set, name));

const INSERTS = { task: /^\/contoso_tasks\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/, project: /^\/contoso_projects\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/ };
const PROJECT_TASK = /"ReferencedEntity":"contoso_project","ReferencingEntity":"contoso_task"/;
const TASK_TAG = /"Entity1LogicalName":"contoso_task"/;
const ofApollo = { $parent: { entity: 'contoso_project', match: { contoso_name: 'Apollo' } } };

// One environment and one app folder. `run(fault)`: a build whose request `fault.when` meets is answered by `fault.how`, `fault.times` times, before the fake sees it.
// `posts`: the writes of the run by path and body; `waits`: the waits the build took, which take no time here: the clock is moved on by them (and by `fault.takes`, for each answer).
function world(change = () => {}) {
  const org = createLifecycleOrg();
  const forward = org.request;
  let state = null;
  org.request = async (req) => {
    const where = decodeURIComponent(new URL(req.url).pathname).replace(/^\/api\/data\/v9\.\d/, '');
    const body = typeof req.body === 'string' ? req.body : '';
    if (req.method !== 'GET') state.sent.push({ where, body });
    const { fault } = state;
    if (!fault || state.met >= (fault.times || 1) || !(fault.methods || ['POST']).includes(req.method) || !fault.when.test(where) || (fault.body && !fault.body.test(body))) return forward(req);
    state.met += 1;
    state.clock += fault.takes || 0;
    return fault.how(state.met, () => forward(req), req);
  };
  const harness = createLifecycleHarness(org, makeTempDir('new-lag-'));
  const spec = () => { const s = kitchenSinkSpec(); change(s); return s; };
  const w = {
    org,
    tableId: (logical) => org.metadata.tables.get(logical).MetadataId,
    rows: (set, column) => [...org.rowsOf(set).values()].map((r) => r.data[column]).sort(),
    async run(fault = null, options = {}) {
      state = { fault, met: 0, sent: [], clock: 0 };
      const waits = [];
      // The host's waits for a new table's lag are Node's own timer and clock, looked up when they are called (scripts/host/sdk-build.js nodeWriterPorts).
      const own = { setTimeout: globalThis.setTimeout, now: Date.now };
      globalThis.setTimeout = (fn, ms, ...rest) => {
        if (!(ms >= 1000 && ms <= 10000)) return own.setTimeout(fn, ms, ...rest);
        waits.push(ms);
        state.clock += ms;
        return own.setTimeout(fn, 0, ...rest);
      };
      Date.now = () => own.now() + state.clock;
      let halt;
      let out;
      try { out = await harness.build(options.spec || spec(), options); } catch (error) { halt = error; } finally { globalThis.setTimeout = own.setTimeout; Date.now = own.now; }
      const posts = (when, body) => state.sent.filter((r) => when.test(r.where) && (!body || body.test(r.body)));
      return { halt, out, waits, posts, met: state.met, said: [...(out ? out.warnings : []), ...(out ? out.log : [])].join('\n') };
    },
  };
  return w;
}
const finished = (run) => { assert.equal(run.halt, undefined, run.halt && run.halt.message); assert.equal(run.out.result.ok, true, JSON.stringify([run.out.result, run.out.warnings])); };
const raw = /MetadataCache|InnerException|undeclared property/;
const relationships = (w, id) => ({ when: /^\/RelationshipDefinitions$/, body: PROJECT_TASK, how: () => NOT_CACHED(id ? id(w) : w.tableId('contoso_project')) });
const inserts = (set, name, more) => ({ when: INSERTS[set], how: () => UNDECLARED(`contoso_${set}s`, name), ...more });

test('a relationship refused because its new table is not known yet is sent again after a wait, and the build goes on', async () => {
  for (const [what, fault, body] of [
    ['the parent of a 1:N', (w) => ({ ...relationships(w), times: 2 }), PROJECT_TASK],
    ['the child of a 1:N', (w) => ({ ...relationships(w, () => w.tableId('contoso_task')), times: 2 }), PROJECT_TASK],
    ['a table of an N:N', (w) => ({ ...relationships(w, () => w.tableId('contoso_tag')), body: TASK_TAG, times: 2 }), TASK_TAG],
  ]) {
    const w = world();
    const run = await w.run(fault(w));
    finished(run);
    assert.equal(run.met, 2, what);
    const sent = run.posts(/^\/RelationshipDefinitions$/, body);
    assert.equal(sent.length, 3, what);
    assert.equal(new Set(sent.map((r) => r.body)).size, 1, 'the same request each time');
    assert.equal(run.waits.length, 2);
    assert.ok(run.waits[0] >= 1000 && run.waits[0] <= 1250 && run.waits[1] >= 2000 && run.waits[1] <= 2500, String(run.waits));
    assert.match(run.said, /was refused because Dataverse does not know table contoso_(?:project|task|tag) yet/);
    assert.doesNotMatch(run.said, raw);
  }
});

test('sample rows refused because their new lookup is not known yet are sent again after a wait, and are there once', async () => {
  const w = world();
  const run = await w.run(inserts('task', 'contoso_ProjectId', { times: 3 }));
  finished(run);
  const sent = run.posts(INSERTS.task);
  assert.deepEqual([sent.length, new Set(sent.map((r) => r.body)).size, run.waits.length], [4, 1, 3]);
  assert.equal(run.posts(INSERTS.project).length, 1, 'the rows before them are not sent again');
  assert.deepEqual([w.rows('contoso_projects', 'contoso_name'), w.rows('contoso_tasks', 'contoso_title')], [['Apollo'], ['Kickoff']]);
});

// The build runs again whole after a condition that passes, and then finds the table, or the relationship, an earlier attempt of the same run made. Off (only this attempt's own creates
// known): the second attempt stops.
test('what an earlier attempt of the same run made counts as made by this run', async () => {
  const LOCK = () => answer(429, '0x80071151', 'Cannot start another [EntityCustomization] because there is a previous [Import] running at this moment.');
  const TWICE = /\u25b6 data-model[^]*\u25b6 data-model/;
  const w = world();
  const table = await w.run({ when: /^\/RelationshipDefinitions$/, body: PROJECT_TASK, times: Infinity, how: (n, forward) => {
    if (n === 1) return LOCK();
    return n === 2 ? NOT_CACHED(w.tableId('contoso_project')) : forward();
  } });
  finished(table);
  assert.match(table.said, TWICE);
  assert.equal(table.met, 3);

  const rows = world();
  const reads = { failed: 0, refused: 0 };
  const run = await rows.run({ when: /^\/contoso_projects$|^\/contoso_tasks\/Microsoft/, methods: ['GET', 'POST'], times: Infinity, how: (n, forward, req) => {
    if (req.method === 'GET' && reads.failed < 6) { reads.failed += 1; return answer(503, '0x80072321', 'Unavailable.'); }
    if (req.method === 'POST' && !reads.refused) { reads.refused = 1; return UNDECLARED('contoso_tasks', 'contoso_ProjectId'); }
    return forward();
  } });
  finished(run);
  assert.match(run.said, TWICE);
  assert.deepEqual([reads.refused, run.posts(INSERTS.task).length, rows.rows('contoso_tasks', 'contoso_title')], [1, 2, ['Kickoff']]);
});

// Rows of one table that name each other go in parts, and the first is written by the time the second is refused. `keyless`: one row has no name, so no later build can match the table's rows.
const parts = (keyless) => (s) => {
  s.sampleData.contoso_project.push({ contoso_name: 'Gemini', ...ofApollo }, { ...(keyless ? { contoso_headcount: 7 } : { contoso_name: 'Mercury' }), $parent: { entity: 'contoso_project', match: { contoso_name: 'Apollo' } } });
};
test('of rows that go in parts, only the refused part is sent again: the part before it is written once', async () => {
  for (const keyless of [false, true]) {
    const w = world(parts(keyless));
    const second = { body: /contoso_ParentProjectId@odata\.bind/ };
    const run = await w.run(inserts('project', 'contoso_ParentProjectId', { ...second, times: 2 }));
    finished(run);
    assert.deepEqual([run.posts(INSERTS.project).length, run.posts(INSERTS.project, second.body).length, run.met], [4, 3, 2]);
    assert.deepEqual(w.rows('contoso_projects', 'contoso_name'), keyless ? ['Apollo', 'Gemini', undefined] : ['Apollo', 'Gemini', 'Mercury']);
  }
});

// A run after a stopped one finds the tables, so the spec's grants on them need the maker's approval: the stop says that too (build-halts.js nameWhatRerunNeeds).
const APPROVED = { authorize: KITCHEN_SINK_GRANT_KEYS };
const again = 'Run the same command again in a few minutes: it finds what is already there and finishes the build. If this build stopped before it gave the spec\u2019s roles their access, the next run also asks for approval of that access, and lists the --authorize keys.';
test('a relationship still refused when the time is up stops the build in plain words, and the same command finishes it', async () => {
  const w = world();
  const run = await w.run({ ...relationships(w), times: Infinity });
  assert.deepEqual([run.halt && run.halt.phase, run.halt.retry, run.met, run.waits.length], ['data-model', 'never', 5, 4]);
  assert.match(run.halt.message, /^data-model failed: relationship contoso_project_contoso_task is not there yet\. Dataverse has not caught up with table contoso_project, which this build made a moment ago: it refused 5 request\(s\) in 1[5-9] seconds \(HTTP 400 0x80041102\), and nothing of them was written\. /);
  assert.ok(run.halt.message.endsWith(again), run.halt.message);
  const rerun = await w.run(null, APPROVED);
  finished(rerun);
  assert.equal(rerun.posts(/^\/EntityDefinitions$/).length, 0, 'the tables are found, not made again');
  assert.deepEqual([w.rows('contoso_projects', 'contoso_name'), w.rows('contoso_tasks', 'contoso_title')], [['Apollo'], ['Kickoff']]);
});

test('a service that is slow to answer is not waited for longer than a new table\'s lag may take', async () => {
  for (const [what, fault, phase] of [
    ['a relationship', (w) => relationships(w), 'data-model'],
    ['sample rows', () => inserts('task', 'contoso_ProjectId'), 'sample-data'],
  ]) {
    const w = world();
    const run = await w.run({ ...fault(w), times: Infinity, takes: 25000 });
    assert.deepEqual([run.halt && run.halt.phase, run.met], [phase, 4], `${what}: 60 seconds of waits and sends after the first refusal, and none past them`);
  }
});

test('sample rows still refused when the time is up stop the build in plain words, and the same command finishes it with every row once', async () => {
  for (const [what, change, fault, rows] of [
    ['a child', undefined, inserts('task', 'contoso_ProjectId'), [['Apollo'], ['Kickoff']]],
    ['a later part with a key', parts(false), inserts('project', 'contoso_ParentProjectId', { body: /contoso_ParentProjectId@/ }), [['Apollo', 'Gemini', 'Mercury'], ['Kickoff']]],
  ]) {
    const w = world(change);
    const run = await w.run({ ...fault, times: Infinity });
    assert.deepEqual([run.halt && run.halt.phase, run.halt.retry, run.met], ['sample-data', 'never', 5], what);
    assert.match(run.halt.message, /^sample-data failed: sample rows of contoso_(?:task are|project are) not there yet(?:, except the first 1)?\. Dataverse has not caught up with lookup contoso_\w+ of table contoso_(?:task|project), which this build made a moment ago: /);
    assert.ok(run.halt.message.endsWith(again), run.halt.message);
    finished(await w.run(null, APPROVED));
    assert.deepEqual([w.rows('contoso_projects', 'contoso_name'), w.rows('contoso_tasks', 'contoso_title')], rows, what);
  }
});

// The rule for rows without a key: a later build adds them only to an empty table, and none that bind to rows it leaves as they are (unkeyed-sample-rows.js). So here the same command alone
// does not finish the build, and the stop says what does: each table is emptied in the order it gives, no row of which may still be bound to, and the same command then finishes the build
// with every row there once, under its parent. Off (only the direct parents named): the run after it ends in SAMPLE_DATA_PARENT_NOT_ADDED, or finishes with rows that lost their parent.
const table = (name, more) => ({ schemaName: `contoso_${name}`, displayName: name, pluralName: `${name}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_size', displayName: 'Size', type: 'Integer' }], ...more });
const lookup = (parent, child) => ({ type: 'OneToMany', referenced: `contoso_${parent}`, referencing: `contoso_${child}`, lookup: { schemaName: `contoso_${parent}ref`, displayName: parent } });
const under = (parent, match) => ({ $parent: { entity: `contoso_${parent}`, match } });
const GRAPHS = {
  'a parent without a key': { rows: { project: [{ contoso_name: 'Apollo' }, { contoso_headcount: 7 }] }, removed: 'contoso_project' },
  'a parent and its parent without a key': {
    links: [['region', 'project']],
    rows: { region: [{ contoso_size: 1 }], project: [{ contoso_headcount: 7, ...under('region', { contoso_size: 1 }) }], task: [{ contoso_title: 'Kickoff', ...under('project', { contoso_headcount: 7 }) }] },
    removed: 'contoso_project, contoso_region',
  },
  'two parents without a key, one above the other, and rows with a key under the upper one': {
    links: [['region', 'project'], ['region', 'site']],
    rows: { region: [{ contoso_size: 1 }], site: [{ contoso_name: 'North', ...under('region', { contoso_size: 1 }) }], project: [{ contoso_headcount: 7, ...under('region', { contoso_size: 1 }) }], task: [{ contoso_title: 'Kickoff', ...under('project', { contoso_headcount: 7 }) }] },
    removed: /^contoso_(?:site, contoso_project|project, contoso_site), contoso_region$/,
  },
  'a parent with a key under one without': {
    links: [['region', 'project']],
    rows: { region: [{ contoso_size: 1 }], project: [{ contoso_name: 'Apollo', ...under('region', { contoso_size: 1 }) }] },
    removed: null,
  },
  'a parent without a key of a table that comes later': {
    links: [['region', 'visit'], ['task', 'visit']],
    rows: { region: [{ contoso_size: 1 }], project: [{ contoso_name: 'Apollo' }], visit: [{ contoso_name: 'First', $parents: [under('region', { contoso_size: 1 }).$parent, under('task', { contoso_title: 'Kickoff' }).$parent] }] },
    removed: 'contoso_region',
  },
};
const PARTS = {
  'an earlier part without a key': { rows: { project: [{ contoso_name: 'Apollo' }, { contoso_headcount: 7, ...ofApollo }] }, removed: 'contoso_project' },
  'an earlier part without a key, under a parent without one': {
    links: [['region', 'project']],
    rows: { region: [{ contoso_size: 1 }], project: [{ contoso_name: 'Apollo', ...under('region', { contoso_size: 1 }) }, { contoso_headcount: 7, ...ofApollo }] },
    removed: 'contoso_project, contoso_region',
  },
};
const NEW = ['region', 'site', 'visit'];
for (const [what, { links = [], rows, removed }, fault] of [
  ...Object.entries(GRAPHS).map(([name, graph]) => [name, graph, inserts('task', 'contoso_ProjectId')]),
  ...Object.entries(PARTS).map(([name, graph]) => [name, graph, inserts('project', 'contoso_ParentProjectId', { body: /contoso_ParentProjectId@/ })]),
]) {
  test(`the stop names every table whose rows must go, in an order in which they can, and the same command then finishes the build: ${what}`, async () => {
    const change = (s) => {
      s.entities.unshift(...NEW.filter((name) => links.flat().includes(name)).map((name) => table(name)));
      s.relationships.push(...links.map(([parent, child]) => lookup(parent, child)));
      for (const [name, given] of Object.entries(rows)) s.sampleData[`contoso_${name}`] = given;
    }; // first, so that their rows are written before the ones that are refused
    const w = world(change);
    // Every row, by what it holds of its own and of its parents: `Kickoff < 7 < 1`.
    const all = () => ['region', 'site', 'project', 'task', 'visit'].flatMap((name) => { try { return [...w.org.rowsOf(`contoso_${name}s`).values()]; } catch { return []; } });
    const tree = () => {
      const byId = new Map(all().map((row) => [row.id, row]));
      const say = (row) => [row.data.contoso_title || row.data.contoso_name || row.data.contoso_headcount || row.data.contoso_size,
        ...Object.entries(row.data).filter(([key, value]) => /^_contoso_\w+_value$/.test(key) && value).map(([key, id]) => `${key.slice(9, -6)}: ${byId.has(id) ? say(byId.get(id)) : 'LOST'}`).sort()].join(' < ');
      return [...byId.values()].map(say).sort();
    };
    const healthy = world(change);
    const stopped = await w.run({ ...fault, times: Infinity });
    assert.equal(stopped.halt && stopped.halt.code, 'metadata-not-ready', stopped.halt && stopped.halt.message);
    assert.doesNotMatch(stopped.halt.message, raw);
    const [, one, several] = /First remove the sample rows of (?:(contoso_\w+)|these tables, in this order: ([\w, ]+))\. Then run the same command again/.exec(stopped.halt.message) || [];
    const steps = (one || several || '').split(', ').filter(Boolean);
    if (removed === null) { assert.ok(stopped.halt.message.includes(again), stopped.halt.message); assert.deepEqual(steps, []); }
    else assert.match(steps.join(', '), removed instanceof RegExp ? removed : new RegExp(`^${removed}$`));
    for (const name of steps) {
      const own = w.org.rowsOf(`${name}s`);
      for (const id of [...own.keys()]) {
        assert.deepEqual(all().filter((row) => row.set !== `${name}s` && Object.values(row.data).includes(id)).map((row) => row.set), [], `${name}: a row is still bound to`);
        own.delete(id);
      }
    }
    finished(await w.run(null, APPROVED));
    const there = tree();
    finished(await healthy.run());
    const theirs = (() => { const mine = w.org; w.org = healthy.org; try { return tree(); } finally { w.org = mine; } })();
    assert.deepEqual(there, theirs, 'the rows of a build that was never stopped');
  });
}

// Everything that is not that answer about something this run made is final: sent once, with the service's own words. `before`: a build of the spec without the thing, or with it.
const other = '99999999-0000-4000-8000-000000000009';
const older = (s) => { s.relationships = []; s.forms = s.forms.filter((f) => f.formType === 'QuickCreate'); delete s.forms.subgrids; s.sampleData = {}; };
const cutOff = (given) => ({ ...given, body: given.body.slice(0, -40) });
test('any other refusal of a relationship is final', async () => {
  for (const [what, how, before] of [
    ['the id of another new table', (w) => NOT_CACHED(w.tableId('contoso_tag'))],
    ['other words', () => answer(400, '0x80041102', 'The entity with ObjectTypeCode = 10021 was not found in the MetadataCache.LazyDynamicMetadataCache with version 1')],
    ['the words after others', (w) => answer(400, '0x80041102', `Error: ${JSON.parse(NOT_CACHED(w.tableId('contoso_project')).body).error.message}`)],
    ['another code', (w) => answer(400, '0x80040216', JSON.parse(NOT_CACHED(w.tableId('contoso_project')).body).error.message)],
    ['another status', (w) => ({ ...NOT_CACHED(w.tableId('contoso_project')), statusCode: 404 })],
    ['an answer that is cut', (w) => cutOff(NOT_CACHED(w.tableId('contoso_project')))],
    ['tables that were there before', (w) => NOT_CACHED(w.tableId('contoso_project')), older],
    ['tables that were there before, an id nobody knows', () => NOT_CACHED(other), older],
  ]) {
    const w = world();
    if (before) { const s = kitchenSinkSpec(); before(s); finished(await w.run(null, { spec: s, sampleData: false })); }
    const run = await w.run({ when: /^\/RelationshipDefinitions$/, body: PROJECT_TASK, how: () => how(w), times: Infinity });
    assert.ok(run.halt, what);
    assert.equal(run.halt.phase, 'data-model', `${what}: ${run.halt.message}`);
    assert.deepEqual([run.posts(/^\/RelationshipDefinitions$/, PROJECT_TASK).length, run.waits], [1, []], what);
    assert.doesNotMatch(run.halt.message, /has not caught up/, what);
  }
});

// That the id is the table's MetadataId has not been measured. Off (a table named all the same): the maker is told of a table that may not be the one.
test('an id nobody knows is taken for a new table\'s only when every table of the relationship is new, and no table is then named', async () => {
  const w = world();
  const run = await w.run({ ...relationships(w, () => other), times: 1 });
  finished(run);
  assert.equal(run.waits.length, 1);
  assert.match(run.said, /relationship contoso_project_contoso_task was refused because Dataverse does not know one of its tables yet, which this build made a moment ago/);
  const v = world();
  const stopped = await v.run({ ...relationships(v, () => other), times: Infinity });
  assert.match(stopped.halt.message, /^data-model failed: relationship contoso_project_contoso_task is not there yet\. Dataverse has not caught up with one of its tables, which this build made a moment ago: it refused 5 request\(s\)/);
});

// Off (a count of its own for each relationship, or for each part of the rows): eight requests are sent again.
test('the requests sent again for one new table are counted together', async () => {
  const w = world();
  const both = { when: /^\/RelationshipDefinitions$/, body: /"ReferencedEntity":"contoso_project"/ };
  const run = await w.run({ ...both, times: Infinity, how: (n, forward) => (n === 4 ? forward() : NOT_CACHED(w.tableId('contoso_project'))) });
  assert.equal(run.halt && run.halt.code, 'metadata-not-ready');
  assert.equal(run.posts(both.when, both.body).length, 6, 'three refusals and the create of the first relationship; then the second, sent again once');
  assert.match(run.halt.message, /relationship contoso_project_contoso_project is not there yet\. .*it refused 5 request\(s\)/);

  const v = world((s) => { s.sampleData.contoso_project.push({ contoso_name: 'Gemini', ...ofApollo }, { contoso_name: 'Mercury', $parent: { entity: 'contoso_project', match: { contoso_name: 'Gemini' } } }); });
  const parted = await v.run({ when: INSERTS.project, body: /contoso_ParentProjectId@/, times: Infinity, how: (n, forward) => (n === 4 ? forward() : UNDECLARED('contoso_projects', 'contoso_ParentProjectId')) });
  assert.equal(parted.halt && parted.halt.code, 'metadata-not-ready');
  assert.equal(parted.posts(INSERTS.project).length, 7, 'the first part; three refusals and the insert of the second; then the third, sent again once');
  assert.match(parted.halt.message, /sample rows of contoso_project are not there yet, except the first 2\. /);
  finished(await v.run(null, APPROVED));
  assert.deepEqual(v.rows('contoso_projects', 'contoso_name'), ['Apollo', 'Gemini', 'Mercury']);
});

test('any other refusal of the sample rows is final, and none of them is written', async () => {
  const lookup = ['contoso_tasks', 'contoso_ProjectId'];
  for (const [what, how, before, change] of [
    ['a property no relationship of this run made', () => UNDECLARED('contoso_tasks', 'contoso_projectidd')],
    ['another table\'s lookup', () => UNDECLARED('contoso_tasks', 'contoso_ParentProjectId')],
    ['the lookup in another case', () => UNDECLARED('contoso_tasks', 'contoso_projectid')],
    ['the lookup in another case, bound so by the row', () => UNDECLARED('contoso_tasks', 'contoso_projectid'), false, (s) => { s.sampleData.contoso_task = [{ contoso_title: 'Kickoff', 'contoso_projectid@odata.bind': '/contoso_projects(11111111-0000-4000-8000-000000000001)' }]; }],
    ['another set', () => UNDECLARED('contoso_projects', 'contoso_ProjectId')],
    ['other words', () => answer(400, '0x80048d19', "Error identified in Payload provided by the user for Entity :'contoso_tasks', ---->  InnerException : Microsoft.OData.ODataException: Does not support untyped value in non-open type.")],
    ['another code', () => answer(400, '0x80040216', undeclared(...lookup))],
    ['another status', () => ({ ...UNDECLARED(...lookup), statusCode: 403 })],
    ['an answer that is cut', () => cutOff(UNDECLARED(...lookup))],
    ['a lookup that was there before', () => UNDECLARED(...lookup), true],
  ]) {
    const w = world(change);
    if (before) finished(await w.run(null, { sampleData: false }));
    const run = await w.run({ when: INSERTS.task, how, times: Infinity });
    assert.equal(run.halt && run.halt.phase, 'sample-data', `${what}: ${run.halt && run.halt.message}`);
    assert.deepEqual([run.posts(INSERTS.task).length, run.waits, w.rows('contoso_tasks', 'contoso_title')], [1, [], []], what);
    assert.doesNotMatch(run.halt.message, /has not caught up/, what);
  }
});

// The insert may have run: whatever came first decides, and what follows it is not asked.
test('rows whose insert got no answer are not sent again, not even when it was sent again for the lag', async () => {
  const w = world();
  const run = await w.run({ when: INSERTS.task, times: 2, how: async (n, forward) => { if (n === 1) return UNDECLARED('contoso_tasks', 'contoso_ProjectId'); await forward(); throw cut(); } });
  assert.match(run.halt.message, /got no answer that says whether it ran/);
  assert.deepEqual([run.posts(INSERTS.task).length, w.rows('contoso_tasks', 'contoso_title')], [2, ['Kickoff']]);
});
