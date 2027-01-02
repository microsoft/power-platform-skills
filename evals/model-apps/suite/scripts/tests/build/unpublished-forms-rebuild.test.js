'use strict'; // @test area=build layer=entry kind=behaviour
// A rebuild and a form or dashboard somebody saved and did not publish (engine/build/writer/others-work.js, goes-live.js, unpublished-forms.js), end to end: the build command against the stateful fake Dataverse. A first run
// builds the app; the measured run builds it again. In between a form or dashboard is changed in its saved layer, as a hand in Power Apps would, or an earlier build of the same
// workspace stops, or is killed, between its form write and its publish. Looked at is what reached the service and what the maker reads; a printed approval is followed as printed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { measure } = require('../helpers/memory-budget.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const ENV = 'https://contoso.crm.dynamics.com';
const TABLE = 'contoso_order';
const MANY = 'Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
const STATE = '$filter=componentstate eq 1';
// The lists of what is saved and not published, one for each kind, whatever the app holds.
const LISTS = [`/systemforms/${MANY}?$select=formid,name,objecttypecode,componentstate,versionnumber,type&${STATE}`, `/savedqueries/${MANY}?$select=savedqueryid,name,returnedtypecode,componentstate,versionnumber,_modifiedby_value&${STATE}`,
  `/savedqueryvisualizations/${MANY}?$select=savedqueryvisualizationid,name,primaryentitytypecode,componentstate,versionnumber,_modifiedby_value&${STATE}`];
const LIST = LISTS[0];
const NAMES = '/systemforms?$select=formid,name&$filter=type eq 0';
// The reads before the first write that place what is listed: the app's components, the tables' ids, the dashboards' published names.
const beforeWrites = (run) => { const at = run.sent.findIndex((r) => r.method !== 'GET'); return at < 0 ? run.sent : run.sent.slice(0, at); };
const placed = (run) => beforeWrites(run).filter((r) => (/^\/appmodulecomponents\?\$select=objectid,componenttype&\$filter=_appmoduleidunique_value eq [^ ]*$/.test(r.at) || /^\/EntityDefinitions\?\$select=LogicalName,MetadataId&/.test(r.at) || r.at === NAMES)).length;
const entityOf = (name, label, more = {}, note = false) => ({ schemaName: name, displayName: label, pluralName: `${label}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_city', displayName: 'City', type: 'Choice', options: ['Oslo', 'Bergen'] }, ...(note ? [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text' }] : [])], ...more });
const specOf = ({ fields = ['contoso_name', 'contoso_city'], note = false, table = {}, second = false, dashboard = false, chart = {}, tab = null, forms = true, view = ['contoso_name'] } = {}) => ({
  schemaVersion: 2, solution: { uniqueName: 'ContosoOrders', displayName: 'Contoso Orders', publisherPrefix: 'contoso' }, app: { name: 'Orders', uniqueName: 'contoso_orders' },
  entities: [entityOf(TABLE, 'Order', table, note), ...(second ? [entityOf('contoso_parcel', 'Parcel')] : [])],
  ...(forms ? { forms: [{ entity: TABLE, name: 'Order main', formType: 'Main', ...(tab ? { tabs: [{ name: 'tab_work', label: tab, sections: [{ name: 'section_work', label: 'Work', fields }] }] } : { fields }) }] } : {}),
  views: [{ entity: TABLE, name: 'Open orders', columns: view }],
  charts: [{ entity: TABLE, name: 'By city', chartType: 'Column', groupBy: 'contoso_city', measure: 'count', ...chart }],
  ...(dashboard ? { dashboards: [{ name: 'Operations', tiles: [{ type: 'chart', entity: TABLE, chart: 'By city', view: 'Open orders' }] }] } : {}),
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Orders', subAreas: [{ entity: TABLE, title: 'Orders' }, ...(second ? [{ entity: 'contoso_parcel', title: 'Parcels' }] : []), ...(dashboard ? [{ dashboard: 'Operations', title: 'Operations' }] : [])] }] }] },
});
const WIDER = { fields: ['contoso_name', 'contoso_city', 'contoso_note'], note: true };
const jsonOf = (answer) => (typeof answer.body === 'string' ? JSON.parse(answer.body) : answer.body);
const refusedPublish = { statusCode: 403, headers: { 'content-type': 'application/json' }, body: { error: { code: '0x80040220', message: 'This account may not publish.' } } };
// The service stores form XML in words of its own (a dashboard's create is proved by what it reads back, so only a form's here): a tab's and a section's attributes in another order.
const inItsOwnWords = (xml) => xml.replace(/<(tab|section) (id="[^"]*") (name="[^"]*")/g, '<$1 $3 $2');
// Ends the process it is loaded into once the folder it runs in holds the file `die`: a build killed while it waits for an answer.
const PROBE = "setInterval(() => { if (require('node:fs').existsSync('die')) process.kill(process.pid, 'SIGKILL'); }, 10).unref();";

/**
 * The run of `after` over the app built from `first`. `middle`: a spec the same workspace builds in between, by a run that stops: every publish of it is refused, or, with `killed`, its
 * process dies right after the form was written, as its next write (the default form) was applied and not answered. `between(edit, run)` then acts: `edit(name, patch)` saves a form, as anybody's hand does, and answers what an approval names it by, `<id>@<version>`; `edit.publish()` puts all live.
 * `first: null`: there is no earlier build but that one. `meanwhile(org, at)` acts right after that run's first change of a form was applied, before it is answered.
 * `answer(request, org, at)` answers for the service in the measured run.
 */
async function rebuild(after, { first = specOf(), middle = null, killed = false, meanwhile = null, between = null, more = [], publish = true, translate = null, answer = () => undefined, plugin, middlePlugin } = {}) {
  const command = (spec, flags = [], publish = true) => (run) => {
    fs.writeFileSync(path.join(run, 'app', 'app-spec.json'), JSON.stringify(spec));
    return ['--env', ENV, '--spec', `@${path.join(run, 'app', 'app-spec.json')}`, '--workspace', path.join(run, 'workspace'), '--apply', ...(publish ? ['--publish'] : []), ...flags];
  };
  const root = makeTempDir('unpublished-forms-');
  fs.writeFileSync(path.join(root, 'probe.js'), PROBE);
  let stage = first ? 'first' : 'middle';
  const sent = [];
  const built = first && { script: 'build-model-app.js', args: command(first) };
  const stopped = middle && { script: 'build-model-app.js', stops: true, args: (run) => { stage = 'middle'; stopped.run = run; return command(middle)(run); }, ...(first ? { setup: built } : {}) };
  const result = await measure({
    command: { name: 'unpublished-forms', script: 'build-model-app.js', setup: stopped || built, args: command(after, more, publish) },
    input: 'small', root, traceGc: false, closeStdin: true, timeoutMs: 120000, setupNodeFlags: ['--require', path.join(root, 'probe.js')],
    prepare: async (run, { org }) => {
      fs.rmSync(path.join(run, 'die'), { force: true });
      const ask = async (method, at, body) => { const a = await org.request({ method, url: `${ENV}/api/data/v9.0${at}`, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); assert.ok(a.statusCode < 300, `${method} ${at}: ${a.statusCode}`); return a.body ? jsonOf(a) : null; };
      const edit = async (name, patch) => {
        const { formid } = (await ask('GET', '/systemforms')).value.find((r) => r.name === name);
        await ask('PATCH', `/systemforms(${formid})`, typeof patch === 'function' ? patch(await ask('GET', `/systemforms(${formid})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`)) : patch);
        return `${formid}@${(await ask('GET', `/systemforms(${formid})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`)).versionnumber}`;
      };
      edit.publish = () => ask('POST', '/PublishXml', { ParameterXml: `<importexportxml><entities><entity>${TABLE}</entity></entities></importexportxml>` });
      if (between) await between(edit, run);
      if (translate) translate(org);
      stage = 'measured';
    },
    inspect: ({ run }) => ({ 
      code: fs.readFileSync(path.join(run, 'workspace', 'build-log.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).code).filter(Boolean).pop(),
      notes: fs.readdirSync(path.join(run, 'workspace')).filter((name) => name.startsWith('form-writes.')),
    }),
    answer: async (request, org) => {
      const at = decodeURIComponent(new URL(request.url, ENV).pathname + new URL(request.url, ENV).search).replace(/^\/api\/data\/v9\.\d/, '');
      if (stage === 'middle') {
        if (meanwhile && request.method === 'PATCH' && /^\/systemforms\(/.test(at) && /formxml/.test(String(request.body))) { const whole = await org.request(request); const act = meanwhile; meanwhile = null; await act(org, at.replace(/\?.*$/, '')); return whole; }
        if (/PublishXml/.test(at)) return refusedPublish;
        if (killed && request.method === 'PATCH' && /^\/systemforms\(/.test(at) && /isdefault/.test(String(request.body))) { await org.request(request); fs.writeFileSync(path.join(stopped.run, 'die'), ''); return new Promise(() => {}); }
      }
      if (stage === 'measured') {
        sent.push({ method: request.method, at, body: String(request.body || '') });
        const own = await answer(request, org, at);
        if (own) return own;
      }
      const whole = await org.request(request);
      if (stage === 'first' || request.method !== 'GET' || !/^\/systemforms/.test(at) || whole.statusCode !== 200) return whole;
      const body = jsonOf(whole);
      for (const row of Array.isArray(body.value) ? body.value : [body]) if (typeof row.formxml === 'string' && Number(row.type) !== 0) row.formxml = inItsOwnWords(row.formxml);
      return { ...whole, body };
    },
    ...(plugin ? { plugin } : {}),
  });
  const writes = sent.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.at.replace(/\([^)]{36}\)/g, '(id)').replace(/\?.*$/, '')}`);
  return { status: result.status, said: `${result.stderr}\n${result.stdout}`, error: result.stderr, sent, writes, ...result.inspected,
    lists: LISTS.map((list) => sent.filter((r) => r.at === list).length), published: (table = TABLE) => sent.filter((r) => /PublishXml/.test(r.at) && r.body.includes(`<entity>${table}</entity>`)).length,
    // The reads that compare one form in its two layers.
    compared: sent.filter((r) => r.method === 'GET' && /^\/systemforms\([^)]{36}\)/.test(r.at) && r.at.endsWith('$select=formid,name,description,formxml,formactivationstate,type,objecttypecode,componentstate')).length };
}
const passes = (run, what) => assert.equal(run.status, 0, `${what || ''} ${run.said.slice(-1800)}`);
const stops = (run, what) => { assert.deepEqual([run.status, run.code], [1, 'unpublished-form-changes'], `${what || ''} ${run.said.slice(-1800)}`); assert.deepEqual(run.writes, [], 'nothing was written'); assert.doesNotMatch(run.said, /was not published/, 'and no line says what was not published'); };
const printedFlags = (said) => {
  const lines = said.split('\n').filter((line) => /^\s*--authorize /.test(line));
  assert.ok(new Set(lines).size <= 1, 'one line holds them all');
  return [...(lines[0] || '').matchAll(/--authorize (?:"([^"]*)"|'([^']*)'|(\S+))/g)].flatMap((m) => ['--authorize', m[1] ?? m[2] ?? m[3]]);
};
const caption = (row) => ({ formxml: row.formxml.replace(/(<label description=")[^"]*/, '$1Half a caption') });

test('with nothing unpublished the run asks one list of each kind before its first write and nothing more: changed or not, with and without --publish', async () => {
  for (const [after, publish] of [[specOf(WIDER), true], [specOf(), true], [specOf(), false]]) {
    const healthy = await rebuild(after, { publish });
    passes(healthy);
    assert.deepEqual([healthy.lists, healthy.compared, placed(healthy)], [[1, 1, 1], 0, 0]);
    for (const list of LISTS) assert.ok(healthy.sent.findIndex((r) => r.at === list) < healthy.sent.findIndex((r) => r.method !== 'GET'), 'before the first write');
    if (publish) assert.deepEqual([healthy.published() > 0, healthy.notes], [true, []], 'what the run noted of its form writes is over once they are live');
  }
});

test('unpublished changes of a form stop the rebuild before it writes anything; the approval as printed lets it go on', async () => {
  let id;
  const between = async (edit) => { id = await edit('Order main', caption); };
  const stopped = await rebuild(specOf(WIDER), { between });
  stops(stopped);
  assert.deepEqual([stopped.lists, stopped.compared, placed(stopped)], [[1, 1, 1], 2, 0]);
  assert.doesNotMatch(stopped.said, /publish those tables in Power Apps|stopped before its publish phase/, 'and nothing advises to publish it');
  assert.match(stopped.error, /form "Order main" on contoso_order has unpublished changes: saved, and not published\. This build would put them live, so it stopped before it wrote anything\. They may be your own, or what a build that stopped left: Dataverse does not say who saved a form or a dashboard\. To go on, publish or undo them in Power Apps, and run the same command again\. Or, once you have checked the changes, accept them as they are now with\s+--authorize "publish:form:/);
  assert.doesNotMatch(stopped.error, /another account|somebody/);
  const flags = printedFlags(stopped.error);
  assert.deepEqual(flags, ['--authorize', `publish:form:${id}`]);
  // Ids differ from one run to the next, so the approval is given for the row of its own run.
  const given = ['--authorize', null];
  const approved = await rebuild(specOf(WIDER), { between: async (edit) => { given[1] = `publish:form:${await edit('Order main', caption)}`; }, more: given });
  passes(approved);
  assert.ok(approved.published() > 0);
});

test('a new name, a deactivation, and a change of a form the App Spec does not name are unpublished changes of its table too; one undone by hand is none', async () => {
  const renamed = await rebuild(specOf(), { between: (edit) => edit('Order main', { name: 'Order draft' }) });
  stops(renamed);
  assert.match(renamed.error, /form "Order draft" \(published as "Order main"\) on contoso_order has unpublished changes/);
  stops(await rebuild(specOf(), { between: (edit) => edit('Information', { formactivationstate: 0 }) }), 'deactivated');
  const both = await rebuild(specOf(), { between: async (edit) => { await edit('Information', caption); await edit('Order main', caption); } });
  stops(both, 'two');
  assert.equal(printedFlags(both.error).length, 4);
  const undone = await rebuild(specOf(), { between: async (edit) => { let before; await edit('Order main', (row) => { before = row.formxml; return caption(row); }); await edit('Order main', { formxml: before }); } });
  passes(undone);
  assert.deepEqual([undone.compared, undone.published() > 0], [2, true]);
});

test('a run that publishes no table asks nothing about its forms; one that comes to publish a table after all stops before that publish', async () => {
  const between = (edit) => edit('Order main', caption);
  const data = await rebuild(specOf(), { between, more: ['--stage', 'data'] });
  passes(data);
  assert.deepEqual([data.lists, data.compared, data.published()], [[0, 0, 0], 0, 0]);
  const defined = await rebuild(specOf({ table: { duplicateDetectionEnabled: true } }), { between, more: ['--stage', 'data'] });
  assert.deepEqual([defined.status, defined.code, defined.published()], [1, 'unpublished-form-changes', 0], defined.said.slice(-1500));
  assert.match(defined.error, /so it stopped before that: nothing of contoso_order was published by this run\. They may be your own/);
});

const reshaped = (row) => ({ formxml: row.formxml.replace('<form', '<form headerdensity="HighWithControls"') });
const more = (spec, ...names) => ({ ...spec, dashboards: [...spec.dashboards, ...names.map((name) => ({ ...spec.dashboards[0], name }))] });
test('a changed dashboard of the app stops every build that publishes the app, one that says nothing about it too; one of no app and a form of another app\'s table stop none', async () => {
  const spec = specOf({ dashboard: true });
  let key;
  const between = async (edit) => { key = await edit('Operations', reshaped); };
  for (const publish of [true, false]) {
    const stopped = await rebuild(spec, { first: spec, between, publish });
    stops(stopped, `--publish ${publish}`);
    assert.match(stopped.error, /dashboard "Operations" has unpublished changes: saved, and not published\. This build would put them live, so it stopped before it wrote anything\./);
    assert.deepEqual(printedFlags(stopped.error), ['--authorize', `publish:dashboard:${key}`]);
    assert.ok(placed(stopped) <= 3);
  }
  const given = ['--authorize', null];
  passes(await rebuild(spec, { first: spec, between: async (edit) => { await between(edit); given[1] = `publish:dashboard:${key}`; }, more: given }), 'approved');
  // The same change of a dashboard no app holds, and one of a table this app does not have.
  const elsewhere = await rebuild(specOf(), { first: more(spec, 'Sales'), between, more: ['--allow-destructive'], translate: (org) => { const components = org.rowsOf('appmodulecomponents'); for (const [id, row] of [...components]) if (Number(row.data.componenttype) === 60) components.delete(id); } });
  passes(elsewhere, 'of no app');
  assert.equal(elsewhere.compared, 0);
});

// A downloaded spec pins its dashboard by id, which still holds it after a new name; a spec that names it alone finds it by the published name. Neither answer may depend on which entry comes first.
const withNew = (spec, pin, newFirst) => { const old = { ...spec.dashboards[0], ...(pin ? { dashboardId: pin } : {}) }; const made = { ...spec.dashboards[0], name: 'Sales' }; return { ...spec, dashboards: newFirst ? [made, old] : [old, made] }; };
for (const newFirst of [true, false]) {
  test(`a dashboard of the spec renamed and not published stops the build that makes another, ${newFirst ? 'the new one first' : 'the new one last'} in the spec`, async () => {
    const first = specOf({ dashboard: true });
    const after = withNew(first, null, newFirst);
    const renamed = (pinned, note) => async (edit) => { note.id = await edit('Operations', (row) => ({ name: 'Operations now', ...reshaped(row) })); if (pinned) after.dashboards.find((d) => d.name === 'Operations').dashboardId = note.id.split('@')[0]; };
    const pinned = {};
    const stopped = await rebuild(after, { first, between: renamed(true, pinned) });
    stops(stopped, 'pinned');
    assert.match(stopped.error, /dashboard "Operations now" \(published as "Operations"\) has unpublished changes/);
    assert.deepEqual(printedFlags(stopped.error), ['--authorize', `publish:dashboard:${pinned.id}`]);

    delete after.dashboards.find((d) => d.name === 'Operations').dashboardId;
    const named = {};
    const late = await rebuild(after, { first, between: renamed(false, named) });
    assert.deepEqual([late.status, late.code], [1, 'unpublished-form-changes'], `by name ${late.said.slice(-1800)}`);
    assert.deepEqual(printedFlags(late.error), ['--authorize', `publish:dashboard:${named.id}`]);
    assert.equal(late.sent.filter((r) => /PublishXml/.test(r.at) && /<dashboard>/.test(r.body)).length, 0, 'no dashboard was published');
  });
}

test('rows of other apps, many of them, cost the lists and the reads that place them, and nothing for each', async () => {
  const many = Array.from({ length: 500 }, (_, at) => ({ componentstate: 1, versionnumber: 900000 + at, _modifiedby_value: '99999999-9999-4999-8999-999999999999', name: `Theirs ${at}` }));
  const id = (at) => `77777777-7777-4777-8777-${String(at).padStart(12, '0')}`;
  const pages = [0, 1].map((page) => `${ENV}/api/data/v9.0/savedqueries/${MANY}?$skiptoken=${page}`);
  const healthy = await rebuild(specOf(), { answer: async (request, org, at) => {
    const body = (value, next) => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: { value, ...(next ? { '@odata.nextLink': next } : {}) } });
    const views = (from) => many.slice(from, from + 250).map((row, n) => ({ ...row, savedqueryid: id(from + n), returnedtypecode: `contoso_other${(from + n) % 90}` }));
    if (at === LISTS[1]) return body(views(0), pages[1]);
    return at.endsWith('$skiptoken=1') ? body(views(250)) : undefined;
  } });
  passes(healthy);
  assert.deepEqual([healthy.lists, healthy.compared, placed(healthy)], [[1, 1, 1], 0, 3], 'the app once, and the 90 tables in two reads');
});

test('a form and a view with unpublished changes are one message with one line that accepts both', async () => {
  const other = '99999999-9999-4999-8999-999999999999';
  const stopped = await rebuild(specOf({ view: ['contoso_name', 'contoso_city'] }), {
    between: (edit) => edit('Order main', caption),
    translate: (org) => {
      const row = [...org.rowsOf('savedqueries').values()].find((one) => one.data.name === 'Open orders');
      Object.assign(row, { version: 9999, data: { ...row.data, versionnumber: 9999, _modifiedby_value: other, fetchxml: row.data.fetchxml.replace('</entity>', '<order attribute="contoso_city" descending="true" /></entity>') } });
    },
  });
  stops(stopped);
  assert.match(stopped.error, /Also, another account saved a change and did not publish it: on contoso_order view "Open orders"/);
  assert.deepEqual(printedFlags(stopped.error).filter((f) => f !== '--authorize').map((f) => f.replace(/[0-9a-f-]{36}@\d+$/, '<id>')), ['publish:form:<id>', 'publish:view:<id>']);
});

test('what this workspace\'s own build wrote on a form and did not publish is finished without a question: a build that stopped, and one killed right after the write', async () => {
  for (const killed of [false, true]) {
    const next = await rebuild(specOf(WIDER), { middle: specOf(WIDER), killed });
    passes(next, killed ? 'killed' : 'stopped');
    assert.ok(next.published() > 0);
    assert.equal(next.compared, 2, 'by what it sent, compared with both layers');
    const touched = await rebuild(specOf(WIDER), { middle: specOf(WIDER), killed, between: (edit) => edit('Order main', caption) });
    stops(touched, 'and changed by a hand since');
  }
});

test('a workspace an older version left half done holds no note of its form writes, so its own form is asked about once', async () => {
  const forget = (edit, run) => { for (const name of fs.readdirSync(path.join(run, 'workspace'))) if (name.startsWith('form-writes.')) fs.rmSync(path.join(run, 'workspace', name)); };
  const stopped = await rebuild(specOf(WIDER), { middle: specOf(WIDER), between: forget });
  stops(stopped);
  assert.match(stopped.error, /or what a build that stopped left/);
});

test('a list that cannot be read stops the build before it writes anything', async () => {
  for (const list of LISTS) {
    const failed = await rebuild(specOf(), { answer: async (request, org, at) => (at === list ? { statusCode: 403, headers: { 'content-type': 'application/json' }, body: { error: { code: '0x80040220', message: 'Not allowed.' } } } : undefined) });
    assert.deepEqual([failed.status, failed.code, failed.writes], [1, 'unpublished-changes-unread', []], failed.said.slice(-1500));
    assert.match(failed.error, /what is saved and not published could not be read \(the saved [a-z ]+: HTTP 403.*Not allowed\.\), and this build puts such changes live, whoever saved them\. So it stopped before it wrote anything\. Run the same command again/);
  }
});

test('an approval is for the version the stop showed: a later save is asked about again, and says so; one without a version is no approval', async () => {
  const given = ['--authorize', null];
  let newer;
  const again = await rebuild(specOf(), { between: async (edit) => { given[1] = `publish:form:${await edit('Order main', caption)}`; newer = await edit('Order main', (row) => ({ formxml: row.formxml.replace('Half a caption', 'More of it') })); }, more: given });
  stops(again);
  assert.match(again.error, /The approval given for form "Order main" was for an earlier version: changed again since\./);
  assert.deepEqual(printedFlags(again.error), ['--authorize', `publish:form:${newer}`]);
  const bare = await rebuild(specOf(), { between: async (edit) => { given[1] = `publish:form:${(await edit('Order main', caption)).split('@')[0]}`; }, more: given });
  assert.equal(bare.status, 1);
  assert.match(bare.said, /is not publish:form:<form id>@<version> \(give the whole approval the stop printed/);
  assert.deepEqual(bare.writes, []);
});

test('the stop says of a form the App Spec lays out that its labels are put back whatever is accepted', async () => {
  const spec = specOf({ tab: 'Work' });
  const stopped = await rebuild(spec, { first: spec, between: (edit) => edit('Order main', caption) });
  stops(stopped);
  assert.match(stopped.error, /The App Spec lays out form "Order main" itself, so this build also puts back the labels and the arrangement the App Spec gives it, whatever you accept\./);
  assert.doesNotMatch((await rebuild(specOf(), { between: (edit) => edit('Order main', caption) })).error, /lays out/);
});

test('a description in a language the signed-in account does not read is an unpublished change too', async () => {
  const undone = async (edit) => { let before; await edit('Order main', (row) => { before = row.formxml; return caption(row); }); await edit('Order main', { formxml: before }); };
  stops(await rebuild(specOf(), { between: undone, translate: (org) => { for (const row of org.rowsOf('systemforms').values()) if (row.data.name === 'Order main') row.translations = { data: { description: { 1041: 'Hankei' } }, published: {} }; } }));
});

test('a declared chart or view the service would not write over, since somebody changed it meanwhile, holds its table: their change is not published', async () => {
  for (const [list, set, item] of [['charts', 'savedqueryvisualizations', { chart: { reconcile: 'declared', description: 'New words.' } }], ['views', 'savedqueries', { view: ['contoso_name', 'contoso_city'] }]]) {
    const declare = (spec) => ({ ...spec, [list]: spec[list].map((one) => ({ ...one, reconcile: 'declared' })) });
    const conflicted = await rebuild(declare(specOf(item)), { first: declare(specOf()), more: ['--authorize', `adopt:${list.slice(0, -1)}:${TABLE}/${specOf()[list][0].name}`], answer: async (request, org, at) => (request.method === 'PATCH' && at.startsWith(`/${set}(`)
      ? { statusCode: 412, headers: { 'content-type': 'application/json' }, body: { error: { code: '0x80060882', message: 'The version of the existing record does not match the RowVersion property provided.' } } } : undefined) });
    assert.equal(conflicted.status, 1, list);
    assert.equal(conflicted.published(), 0, `${list}: ${conflicted.said.slice(-1500)}`);
    assert.match(conflicted.said, /table contoso_order was not published/);
  }
});

test('a tab label the App Spec names is put back, and only then a line says so', async () => {
  const spec = specOf({ tab: 'Work' });
  const line = /form Order main: the tab label "Half a caption" was changed back to "Work", as the App Spec says\./;
  const put = await rebuild(spec, { first: spec, between: async (edit) => { await edit('Order main', caption); await edit.publish(); } });
  passes(put);
  assert.match(put.said, line);
  const same = await rebuild(spec, { first: spec });
  passes(same);
  assert.doesNotMatch(same.said, /the tab label/);
});

test('somebody\'s save between this build\'s write and its read-back is that somebody\'s, not the build\'s', async () => {
  const renamed = async (org, at) => { const answer = await org.request({ method: 'PATCH', url: `${ENV}/api/data/v9.0${at}`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Order theirs' }) }); assert.ok(answer.statusCode < 300); };
  const stopped = await rebuild(specOf(WIDER), { middle: specOf(WIDER), meanwhile: renamed });
  stops(stopped);
  assert.match(stopped.error, /form "Order theirs" \(published as "Order main"\)/);
});

test('a new description alone is an unpublished change', async () => {
  stops(await rebuild(specOf(), { between: (edit) => edit('Information', { description: 'Half a sentence' }) }));
});

test('a first build killed before its publish meets its own forms without a question, made the default form or not', async () => {
  const next = await rebuild(specOf(WIDER), { first: null, middle: specOf(WIDER), killed: true, more: ['--allow-destructive'] });
  passes(next);
  assert.ok(next.published() > 0);
});

// Declared forms: their own settlement stops at a saved change it did not make, where it comes first. A publish before it, or a form it is not bound to, is the look's.
const declared = (spec, more = {}) => ({ ...spec, forms: spec.forms.map((form) => ({ ...form, reconcile: 'declared' })), ...more });
const fresh = (edit, run) => { for (const name of fs.readdirSync(path.join(run, 'workspace'))) if (name !== 'build-log.jsonl') fs.rmSync(path.join(run, 'workspace', name), { recursive: true, force: true }); };
test('a declared form is left to its own settlement only where that judges the change before the table is published', async () => {
  const spec = declared(specOf({ tab: 'Work' }));
  const own = await rebuild(spec, { first: spec, between: (edit) => edit('Order main', caption) });
  assert.equal(own.status, 1);
  assert.match(own.said, /has a saved change this build did not make/, 'its own settlement says it');
  assert.equal(own.published(), 0);
  const deactivated = await rebuild(spec, { first: spec, between: (edit) => edit('Order main', { formactivationstate: 0 }) });
  stops(deactivated, 'no settlement compares whether a form is active');
  const defined = declared(specOf({ tab: 'Work', table: { duplicateDetectionEnabled: true } }));
  for (const between of [(edit) => edit('Order main', caption), async (edit, run) => { await edit('Order main', caption); fresh(edit, run); }]) {
    const data = await rebuild(defined, { first: spec, between, more: ['--stage', 'data'] });
    assert.deepEqual([data.status, data.code, data.published()], [1, 'unpublished-form-changes', 0], data.said.slice(-1500));
  }
});
