'use strict'; // @test area=build layer=entry kind=behaviour
// A form, view or chart of a table made moments before can read back with the table `none`, or none at all: the server that answers has not got the table in its metadata cache yet (seen live, a first build).
// The SDK keeps that in its copy and publishes by it: <entity>none</entity>, which Dataverse refuses with 400 0x80041102. The build knows the table, from its own create of the row or from having
// found it by its table, so the row is handed on under that one (engine/transport/collection-answers.js nameRowTables), a publish of no table is never sent, and a table whose publish was really refused is said at the end.
// Whole builds over the REAL vendored SDK and the plugin's own HTTP client, on the stateful fake Dataverse.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { nameRowTables, rowMemory, WRITTEN_ROWS } = require(path.join(PLUGIN_ROOT, 'engine', 'transport', 'collection-answers.js'));

const { createMakerSdk } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'maker-sdk.js'));

const LIMIT = { timeout: 240000 };
const KINDS = { systemforms: ['formid', 'objecttypecode'], savedqueries: ['savedqueryid', 'returnedtypecode'], savedqueryvisualizations: ['savedqueryvisualizationid', 'primaryentitytypecode'] };
const pathOf = (r) => decodeURIComponent(r.url).replace(/^.*\/api\/data\/v9\.\d/, '');
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const NOT_FOUND = { error: { code: '0x80041102', message: "The entity with a name = 'none' with namemapping = 'Logical' was not found in the MetadataCache." } };
const entitiesOf = (r) => [...String(JSON.parse(r.body).ParameterXml).matchAll(/<entity>([^<]*)<\/entity>/g)].map((m) => m[1]);

async function world(answerOf) {
  const org = createLifecycleOrg();
  let sent = [], printed = [];
  const request = async (req) => {
    sent.push(req);
    if (req.method === 'POST' && pathOf(req) === '/PublishXml' && entitiesOf(req).some((name) => !name || name === 'none')) return json(400, NOT_FOUND);
    return (await answerOf(req, org)) || org.request(req);
  };
  // As an apply makes its two SDKs (scripts/host/build-root-bases.js makeApplyBases): one memory for both, and one for each run.
  const memories = new WeakMap();
  const memoryOf = (client) => { if (!memories.has(client)) memories.set(client, rowMemory()); return memories.get(client); };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('publish-none-'), { createMakerSdk: (options) => createMakerSdk({ ...options, rowTables: memoryOf(options.httpClient) }), observer: { line: (kind, text) => { if (kind === 'warn') printed.push(text); } } });
  return { org, build: async (spec, options = {}) => {
    sent = [];
    printed = [];
    const { result, warnings = [] } = await harness.build(spec, { authorize: KITCHEN_SINK_GRANT_KEYS, verify: false, ...options }).catch((stop) => ({ result: { ok: false, error: stop.message, code: stop.code }, warnings: printed }));
    return { result, warnings, message: String(result.error || ((result.errors || [])[0] || {}).message || (result.errors || [])[0] || ''), sent: sent.map((r) => `${r.method} ${pathOf(r).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')}`), published: sent.filter((r) => r.method === 'POST' && pathOf(r) === '/PublishXml').map(entitiesOf) };
  } };
}
// Reads of the saved layer of the rows this run made, answered with `value` for their table.
const forgets = (value) => {
  const made = new Set();
  return async (req, org) => {
    const at = pathOf(req);
    const [, set, id] = /^\/(systemforms|savedqueries|savedqueryvisualizations)(?:\(([^)]+)\))?/.exec(at) || [];
    if (!set) return null;
    const [key, table] = KINDS[set];
    if (req.method === 'POST' && !id) {
      const answer = await org.request(req);
      const row = JSON.parse(req.body);
      if (row[table] && row[table] !== 'none') made.add(String((answer.body && JSON.parse(answer.body)[key]) || row[key]).toLowerCase()); // a dashboard is of no table
      return answer;
    }
    if (req.method !== 'GET' || !id || !made.has(id.toLowerCase())) return null;
    const answer = await org.request(req);
    const body = answer.body ? JSON.parse(answer.body) : null;
    return body && table in body ? { ...answer, body: JSON.stringify({ ...body, [table]: value }) } : answer;
  };
};

test('a first build whose own forms, views and charts read back with the table none, null or empty publishes them under their table, and sends what a healthy build sends', LIMIT, async () => {
  const healthy = await (await world(() => null)).build(kitchenSinkSpec());
  assert.equal(healthy.result.ok, true, healthy.message);
  for (const value of ['none', null, '']) {
    const r = await (await world(forgets(value))).build(kitchenSinkSpec());
    assert.equal(r.result.ok, true, r.message);
    assert.deepEqual(r.published.flat().filter((name) => !/^contoso_/.test(name)), healthy.published.flat().filter((name) => !/^contoso_/.test(name)), JSON.stringify(value));
    assert.deepEqual(r.warnings.filter((w) => /publish/i.test(w)), healthy.warnings.filter((w) => /publish/i.test(w)), JSON.stringify(value));
    assert.deepEqual([...r.sent].sort(), [...healthy.sent].sort(), JSON.stringify(value));
  }
});

// The client the SDK sends through, alone: what it learns, what it answers, what it does not send.
const ID = '11111111-2222-4333-8444-555555555555';
function plain(answers) {
  const sent = [];
  const call = (method) => async (url, body) => { sent.push(`${method} ${url}`); return answers(method, url, body); };
  return { sent, client: { get: call('GET'), post: call('POST'), patch: call('PATCH') } };
}
const BASE = 'https://contoso.crm.dynamics.com/api/data/v9.0';
for (const [set, [key, table]] of Object.entries(KINDS)) {
  test(`${set}: the table of a row is known from its create, from a lookup by table and name, and from an answer that named it`, async () => {
    const lookup = `${BASE}/${set}?$select=${key}&$filter=${encodeURIComponent(`${table} eq 'contoso_log' and name eq 'it''s'`)}&$top=2`;
    for (const teach of [
      (c) => c.post(`${BASE}/${set}?$select=${key}`, { name: 'A', [table]: 'contoso_log' }),
      (c) => c.get(lookup),
      (c) => c.get(`${BASE}/${set}?$select=${key},${table}&$filter=${key} eq ${ID}`),
    ]) {
      const { client, sent } = plain((method, url) => (method === 'POST' ? { status: 201, body: { [key]: ID.toUpperCase() } }
        : url === lookup ? { status: 200, body: { value: [{ [key]: ID }] } }
          : /\?/.test(url) && !/\(/.test(url) ? { status: 200, body: { value: [{ [key]: ID, [table]: 'contoso_log' }] } }
            : { status: 200, headers: { etag: 'W/"1"' }, body: { [key]: ID, [table]: 'none', name: 'A' } }));
      const named = nameRowTables(client);
      const read = `${BASE}/${set}(${ID})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=${key},${table}`;
      assert.equal((await named.get(read)).body[table], 'none', 'not known yet');
      await teach(named);
      assert.deepEqual(await named.get(read), { status: 200, headers: { etag: 'W/"1"' }, body: { [key]: ID, [table]: 'contoso_log', name: 'A' } });
      assert.equal(sent.length, 3, 'nothing is asked for it');
    }
  });
}

test('the two SDKs of an apply share what is known, and the SDKs of a dry run go through no such layer', async () => {
  const { makeApplyBases, makeBuildBases } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'build-root-bases.js'));
  const { requestClientOf } = require(path.join(PLUGIN_ROOT, 'engine', 'transport', 'dataverse-requests.js'));
  const { client } = plain((method, url) => (/WhoAmI/.test(url) ? { status: 200, body: { OrganizationId: ID, UserId: ID, BusinessUnitId: ID } } : { status: 200, body: { value: [] } }));
  const written = async (make, persistent) => {
    const bases = await make({ env: 'https://contoso.crm.dynamics.com', spec: {}, workspaceDir: makeTempDir('publish-none-bases-'), persistent }, client);
    try { return [bases.sdk, bases.provisionSdk].map((sdk) => requestClientOf(sdk).httpClient[WRITTEN_ROWS]); } finally { bases.release(); }
  };
  const [solution, provision] = await written(makeApplyBases, true);
  assert.ok(solution && solution === provision);
  assert.deepEqual(await written(makeBuildBases, false), [undefined, undefined]);
});

test('a request the layer has nothing to do with is the client\'s own, its promise too, and so is every write', async () => {
  const promises = [];
  const call = () => { const answer = Promise.resolve({ status: 204 }); promises.push(answer); return answer; };
  const named = nameRowTables({ get: call, post: call, patch: call, patchRaw: call, delete: call });
  const given = [named.get(`${BASE}/EntityDefinitions`), named.post(`${BASE}/PublishXml`, { ParameterXml: '<entity>contoso_log</entity>' }), named.post(`${BASE}/accounts`, {}), named.post(`${BASE}/systemforms`, {}), named.patch(`${BASE}/systemforms(${ID})`, {}), named.patchRaw(`${BASE}/accounts(${ID})`, ''), named.delete(`${BASE}/systemforms(${ID})`)];
  assert.equal(promises.length, given.length);
  given.forEach((answer, i) => assert.equal(answer, promises[i], String(i)));
});

test('a row the build knows nothing of stays as it was answered', async () => {
  // A dashboard is for no table: `none` is its right answer.
  const other = nameRowTables(plain((method) => (method === 'POST' ? { status: 201, body: { formid: ID } } : { status: 200, body: { formid: ID, objecttypecode: 'none' } })).client);
  await other.post(`${BASE}/systemforms`, { type: 0, name: 'Overview' });
  assert.equal((await other.get(`${BASE}/systemforms(${ID})`)).body.objecttypecode, 'none');
  // The default views of a table have a rule of their own in the SDK (view-defs.js defaultViewStop): a list of them teaches nothing.
  const views = nameRowTables(plain((_, url) => (/\(/.test(url) ? { status: 200, body: { savedqueryid: ID, returnedtypecode: 'none' } } : { status: 200, body: { value: [{ savedqueryid: ID }] } })).client);
  await views.get(`${BASE}/savedqueries?$select=savedqueryid&$filter=returnedtypecode eq 'contoso_log' and querytype eq 0`);
  assert.equal((await views.get(`${BASE}/savedqueries(${ID})`)).body.returnedtypecode, 'none');
});

test('two rows of different kinds may have one id: what is known of the one says nothing of the other', async () => {
  const { client } = plain((method, url) => (method === 'POST' ? { status: 201, body: { formid: ID } } : { status: 200, body: { savedqueryid: ID, returnedtypecode: 'none', url } }));
  const named = nameRowTables(client);
  await named.post(`${BASE}/systemforms`, { objecttypecode: 'contoso_log' });
  assert.equal((await named.get(`${BASE}/savedqueries(${ID})`)).body.returnedtypecode, 'none');
});

test('a lookup teaches a table only when its whole filter says one: another row can have answered an `or`', async () => {
  const learns = async (filter) => {
    const { client } = plain((_, url) => (/\(/.test(url.split('?')[0]) ? { status: 200, body: { formid: ID, objecttypecode: 'none' } } : { status: 200, body: { value: [{ formid: ID }] } }));
    const named = nameRowTables(client);
    await named.get(`${BASE}/systemforms?$select=formid&$filter=${encodeURIComponent(filter)}&$top=2`);
    return (await named.get(`${BASE}/systemforms(${ID})`)).body.objecttypecode;
  };
  for (const filter of ["objecttypecode eq 'contoso_log' and name eq 'A' and type eq 2", "objecttypecode eq 'contoso_log' and name eq 'this or that'", "objecttypecode eq 'contoso_log' and name eq 'it''s' and type eq 2"]) assert.equal(await learns(filter), 'contoso_log', filter);
  for (const filter of ["objecttypecode eq 'contoso_log' and name eq 'A' or type eq 0", "objecttypecode eq 'contoso_log' and name eq 'A' and (type eq 2 or type eq 0)", "objecttypecode eq 'contoso_log' and name ne 'A'", "objecttypecode eq 'contoso_log' and name eq 'A' and not (type eq 2)",
    "objecttypecode eq 'contoso_log' and name eq 'A' and objecttypecode eq 'contoso_task'", "objecttypecode eq 'contoso_log' and name eq 'A", "objecttypecode eq 'contoso_log'"]) assert.equal(await learns(filter), 'none', filter);
});

test('a publish that names no table is never sent, and is answered as the refusal it would get; any other is sent as it is', async () => {
  const { client, sent } = plain(() => ({ status: 204 }));
  const named = nameRowTables(client);
  const publish = (...names) => named.post(`${BASE}/PublishXml`, { ParameterXml: `<importexportxml><entities>${names.map((n) => `<entity>${n}</entity>`).join('')}</entities></importexportxml>` });
  for (const names of [['none'], [''], ['contoso_log', ' None ']]) {
    const answer = await publish(...names);
    assert.deepEqual([answer.status, answer.body.error.code], [400, '0x80041102']);
    assert.match(answer.body.error.message, /did not say which table .* was not sent/);
  }
  assert.deepEqual(sent, []);
  assert.equal((await publish('contoso_log', 'contoso_nonessential')).status, 204);
  assert.equal(sent.length, 1);
});

// --- a table whose publish was really refused -------------------------------------------------------------------------------------
// Once the app is there: a refusal before it stops the build, at the step that publishes.
const refusesPublishOf = (table) => {
  let app = false;
  return (req) => {
    if (req.method === 'POST' && /^\/appmodules(\?|$|\()/.test(pathOf(req))) app = true;
    return app && req.method === 'POST' && pathOf(req) === '/PublishXml' && entitiesOf(req).includes(table) ? json(403, { error: { code: '0x80040220', message: 'Principal user is missing prvPublishCustomization privilege' } }) : null;
  };
};
const PENDING_READ = /^GET \/(savedqueries|systemforms|savedqueryvisualizations)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=.*componentstate/;

test('a table whose publish was refused, with saved changes of this build that are not live, leaves the build unfinished: it says which and what to do, and the same command then finishes it', LIMIT, async () => {
  let refused = true, asked = 0;
  const no = refusesPublishOf('contoso_project');
  const { build } = await world(async (req, org) => {
    if (!PENDING_READ.test(`${req.method} ${pathOf(req)}`)) return refused ? no(req) : null;
    asked += 1;
    const answer = await org.request(req), body = JSON.parse(answer.body);
    if (!/contoso_project/.test(pathOf(req))) return answer;
    // The form this build saved, renamed since; and a view and a form of the same name a colleague has saved there, which are not the build's to report, default views enriched or not.
    const mine = org.find('systemforms', (f) => f.objecttypecode === 'contoso_project' && f.name === 'Project' && Number(f.type) === 2)[0];
    const values = { systemforms: [{ formid: mine.formid, name: 'Project, renamed', objecttypecode: 'contoso_project', componentstate: 1 }, { formid: ID, name: 'Project', objecttypecode: 'contoso_project', componentstate: 1 }],
      savedqueries: [{ savedqueryid: ID, name: 'Draft of a colleague', returnedtypecode: 'contoso_project', componentstate: 1 }] };
    const set = pathOf(req).split('/')[1];
    return json(200, { ...body, value: values[set] || [] });
  });
  const r = await build(kitchenSinkSpec());
  assert.equal(r.result.ok, false);
  assert.match(r.message, /table contoso_project: its publish was refused \(HTTP 403.*\), so these changes of this build are saved but not live: form 'Project, renamed'\. Once the cause is cleared, run the same command again\./);
  assert.equal(r.result.code, 'TABLE_PUBLISH_REFUSED');
  // The line printed when the publish failed still names what it covers.
  assert.ok(r.warnings.some((w) => /^publish .*form Project\b.* FAILED: .*the change is SAVED but the runtime still serves/.test(w)), r.warnings.join('\n'));
  assert.ok(asked > 0);
  refused = false;
  asked = 0;
  const again = await build(kitchenSinkSpec());
  assert.deepEqual([again.result.ok, asked], [true, 0], again.message);
});

test('a refused publish whose changes a later publish made live ends the build as finished, and says that they are live; an unreadable answer is said too', LIMIT, async () => {
  const others = (set) => (set === 'systemforms' ? [{ formid: ID, name: 'Project', objecttypecode: 'contoso_project', componentstate: 1 }] : set === 'savedqueries' ? [{ savedqueryid: ID, name: 'Draft', returnedtypecode: 'contoso_project', componentstate: 1 }] : []);
  for (const [state, words] of [
    // Only what a colleague saved is not live: a form that is called as the build's is, and a view, though the build enriched the default views of the table.
    [others, /table contoso_project: its publish was refused above\. What this run saved there is live, but not view 'Draft', form 'Project': an earlier run or somebody else saved that\. The next publish of the table makes it live\./],
    [0, /table contoso_project: its publish was refused above, but everything this build saved there is live now\./], [null, /table contoso_project: its publish was refused above, and whether what this build saved there is live could not be read \(.*\)\. Look at it in the app, or run the same command again\./]]) {
    const no = refusesPublishOf('contoso_project');
    const { build } = await world(async (req, org) => {
      if (!PENDING_READ.test(`${req.method} ${pathOf(req)}`) || !/contoso_project/.test(pathOf(req))) return no(req);
      if (state === null) return json(403, { error: { code: '0x80040220', message: 'no' } });
      const answer = await org.request(req), body = JSON.parse(answer.body);
      if (typeof state === 'function') return json(200, { ...body, value: state(pathOf(req).split('/')[1]) });
      return json(200, { ...body, value: body.value.map((row) => ({ ...row, componentstate: state })) });
    });
    const r = await build(kitchenSinkSpec());
    assert.equal(r.result.ok, true, r.message);
    assert.equal(r.warnings.filter((w) => words.test(w)).length, 1, r.warnings.join('\n'));
  }
});

// --- a build without --publish ----------------------------------------------------------------------------------------------------
// It has no publish phase: each view and form publishes its table as it is saved, and the app is published after them. Measured live: an app published after a form was saved and before the
// form's table was leaves the form's new labels at the old text for good, whatever is published later. So a table refused here stops the build before the app, as it does with --publish.
const PLAIN = { publish: false };
const withoutIcon = () => { const spec = kitchenSinkSpec(); delete spec.entities[0].vectorIcon; delete spec.forms[0].securityRoles; return spec; }; // the icon's own publish stops by itself, and the roles of a form are saved after the last publish
const renamed = () => { const spec = withoutIcon(); spec.forms[0].description = 'The project record, renamed.'; return spec; };
const WRITES_APP = /^(PATCH|POST) \/(appmodules|sitemaps|AddAppComponents)/;
const formsNotLive = (org) => org.unpublished().filter((row) => row.startsWith('systemforms '));
const publishesApp = (r) => r.published.some((names) => !names.length);
const ofTable = (r, table) => r.published.filter((names) => names.includes(table)).length;
const NO = json(400, { error: { code: '0x80040220', message: 'The publish was refused (test)' } });
// `refuse(n)`: whether the n-th publish that names the project table, counted from 1 in each build, is refused.
async function refusing() {
  const state = { refuse: () => false, n: 0 };
  const made = await world((req) => (req.method === 'POST' && pathOf(req) === '/PublishXml' && entitiesOf(req).includes('contoso_project') && state.refuse(state.n += 1) ? NO : null));
  return { org: made.org, build: (spec, refuse = () => false) => { Object.assign(state, { refuse, n: 0 }); return made.build(spec, PLAIN); } };
}

test('without --publish: a table whose publish is refused stops the build before the app is written, it says so, and the same command then makes the change live', LIMIT, async () => {
  const { org, build } = await refusing();
  assert.equal((await build(withoutIcon())).result.ok, true);
  const healthy = await build(withoutIcon());
  const stopped = await build(renamed(), () => true);
  assert.deepEqual([stopped.result.ok, stopped.result.code], [false, 'reconciled-publish-failed'], stopped.message);
  assert.match(stopped.message, /publish .*form Project\b.* FAILED before the app was written: .*The changes are saved\. Once the cause is cleared, run the same command again: it publishes these tables first, and then the app\./);
  assert.deepEqual([publishesApp(stopped), stopped.sent.filter((line) => WRITES_APP.test(line))], [false, []]);
  assert.ok(formsNotLive(org).includes('systemforms Project'));
  const again = await build(renamed());
  assert.equal(again.result.ok, true, again.message);
  assert.ok(again.published.findLastIndex((names) => names.includes('contoso_project')) < again.published.findIndex((names) => !names.length), 'the table, then the app');
  assert.deepEqual(formsNotLive(org), []);
  assert.equal(ofTable(again, 'contoso_project'), ofTable(healthy, 'contoso_project'), 'and it sends what a healthy build sends');
});

test('without --publish: the first build stops so too, before it creates the app, and the same command finishes it', LIMIT, async () => {
  const { org, build } = await refusing();
  const stopped = await build(withoutIcon(), () => true);
  assert.equal(stopped.result.code, 'reconciled-publish-failed', stopped.message);
  assert.deepEqual(stopped.sent.filter((line) => WRITES_APP.test(line)), []);
  const again = await build(withoutIcon());
  assert.equal(again.result.ok, true, again.message);
  assert.deepEqual(formsNotLive(org), []);
});

test('without --publish: a table refused once is paid by its next publish, and sent again before the app only when none came', LIMIT, async () => {
  const { org, build } = await refusing();
  await build(withoutIcon());
  const count = ofTable(await build(withoutIcon()), 'contoso_project');
  assert.ok(count > 1);
  for (const [refused, sent] of [[1, count], [count, count + 1]]) {
    const r = await build(renamed(), (n) => n === refused);
    assert.equal(r.result.ok, true, r.message);
    assert.equal(ofTable(r, 'contoso_project'), sent, `refused at ${refused} of ${count}`);
    assert.ok(publishesApp(r));
    assert.deepEqual(formsNotLive(org), []);
  }
});

// --- a write whose answer never came ---------------------------------------------------------------------------------------------
const lost = () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); };
test('a row counts as written from the moment its write is handed over, and is taken out only when Dataverse clearly refused it and no other write of the run put it there', async () => {
  for (const [set, [key, table]] of Object.entries(KINDS)) {
    const row = `${set}(${ID})`, other = ID.replace(/5$/, '6');
    const after = async (...steps) => {
      let answer;
      const call = async () => answer();
      const named = nameRowTables({ get: call, post: call, patch: call, patchRaw: call });
      for (const [method, id, reply] of steps) {
        answer = typeof reply === 'function' ? reply : () => reply;
        const url = method === 'post' ? `${BASE}/${set}` : `${BASE}/${set}(${ID})`;
        await named[method](url, { name: 'A', [table]: 'contoso_log', ...(id ? { [key]: id } : {}) }).catch((e) => assert.equal(e.code, 'ECONNRESET'));
      }
      const written = named[WRITTEN_ROWS];
      return [written.has(row), written.mayHave(row, 'contoso_log'), written.mayHave(row, 'contoso_task')];
    };
    const made = { status: 201, body: { [key]: ID } }, no = { status: 403, body: {} };
    for (const [what, expected, ...steps] of [
      ['a create whose answer was lost', [true, false, false], ['post', ID, lost]],
      ['a create a gateway answered', [true, false, false], ['post', ID, { status: 502 }]],
      ['a change whose answer was lost', [true, false, false], ['patch', null, lost]],
      ['the same by the other method', [true, false, false], ['patchRaw', null, lost]],
      // The client sends a write again after a 502, and the second can meet what the first has done: 412.
      ['a write answered 412', [true, false, false], ['post', ID, { status: 412 }]],
      ['a refused create', [false, false, false], ['post', ID, no]],
      ['a refused change', [false, false, false], ['patch', null, no]],
      ['a refused change after a good create', [true, false, false], ['post', null, made], ['patch', null, no]],
      ['a refused change after a lost create', [true, false, false], ['post', ID, lost], ['patch', null, no]],
      ['a good change after a refused one', [true, false, false], ['patch', null, no], ['patch', null, { status: 204 }]],
      ['a create that says no id, its answer lost', [false, true, false], ['post', null, lost]],
      ['a create that says no id, refused', [false, false, false], ['post', null, no]],
      ['another row', [false, false, false], ['post', other, lost]],
    ]) assert.deepEqual(await after(...steps), expected, `${set}: ${what}`);
  }
});

// The connection ends after the create was applied; the SDK reads the row back at the id it sent, takes it, and the build goes on. A change that ends so stops the build at the view, so it never comes to this.
test('a view whose create was applied and its answer lost is this build\'s own, where its table could not be published', LIMIT, async () => {
  const no = refusesPublishOf('contoso_project');
  let view = null;
  const { build } = await world(async (req, org) => {
    const at = pathOf(req);
    if (PENDING_READ.test(`${req.method} ${at}`) && /contoso_project/.test(at)) return json(200, { ...JSON.parse((await org.request(req)).body), value: view && at.startsWith('/savedqueries/') ? [view] : [] });
    if (view || req.method !== 'POST' || !/^\/savedqueries(\?|$)/.test(at) || JSON.parse(req.body).returnedtypecode !== 'contoso_project') return no(req);
    const { savedqueryid, name, returnedtypecode } = JSON.parse(req.body);
    assert.ok((await org.request(req)).statusCode < 300);
    view = { savedqueryid, name, returnedtypecode, componentstate: 1 };
    return { error: 'socket hang up', code: 'ECONNRESET' };
  });
  const r = await build(kitchenSinkSpec());
  assert.ok(view);
  assert.deepEqual([r.result.ok, r.result.code], [false, 'TABLE_PUBLISH_REFUSED'], r.message);
  assert.ok(r.message.includes(`so these changes of this build are saved but not live: view '${view.name}'.`), r.message);
  assert.doesNotMatch(r.warnings.join('\n'), /somebody else/);
});
test('a create that named no id and whose answer was lost: what is not live there may be this run\'s, is not called somebody else\'s, and leaves the build unfinished', async () => {
  const { settleRefusedPublishes } = require(path.join(PLUGIN_ROOT, 'engine', 'build', 'writer', 'publication.js'));
  const say = async (reply) => {
    const call = async (url) => (/componentstate/.test(url) ? { status: 200, body: { value: /savedqueries\//.test(url) ? [{ savedqueryid: ID, name: 'Open', returnedtypecode: 'contoso_log', componentstate: 1 }] : [] } } : reply());
    const httpClient = nameRowTables({ get: call, post: call, patch: call });
    await httpClient.post(`${BASE}/savedqueries`, { name: 'Open', returnedtypecode: 'contoso_log' }).catch(() => {});
    const warnings = [], left = [];
    await settleRefusedPublishes(new Map([['contoso_log', { error: Object.assign(new Error('HTTP 403'), { code: 'CONNECTION_ERROR', statusCode: 403, cause: { error: { code: '0x80040220', message: 'no' } } }) }]]), { client: { httpClient, get: (at) => httpClient.get(BASE + at) }, warn: (w) => warnings.push(w), markIncomplete: (m) => left.push(m), checked: false });
    return { warnings, left };
  };
  const unknown = await say(lost);
  assert.deepEqual(unknown.warnings, []);
  assert.deepEqual(unknown.left.map((m) => m.code), ['TABLE_PUBLISH_REFUSED']);
  assert.match(unknown.left[0].message, /so what is saved there is not live: view 'Open'\. This run may have saved it: the answer to a create was lost\. Once the cause is cleared, run the same command again\./);
  const refused = await say(() => ({ status: 403, body: {} }));
  assert.deepEqual(refused.left, []);
  assert.match(refused.warnings.join(), /not view 'Open': an earlier run or somebody else saved that/);
});
