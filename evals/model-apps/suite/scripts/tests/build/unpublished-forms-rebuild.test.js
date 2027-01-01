'use strict'; // @test area=build layer=entry kind=behaviour
// A rebuild and a form somebody saved and did not publish (engine/build/writer/unpublished-forms.js), end to end: the build command against the stateful fake Dataverse. A first run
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
const LIST = '/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid,name,type,objecttypecode,versionnumber&$filter=componentstate eq 1';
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
// The service stores form XML in words of its own: here, a tab's and a section's attributes in another order.
const inItsOwnWords = (xml) => xml.replace(/<(tab|section) (id="[^"]*") (name="[^"]*")/g, '<$1 $3 $2');
// Ends the process it is loaded into once the folder it runs in holds the file `die`: a build killed while it waits for an answer.
const PROBE = "setInterval(() => { if (require('node:fs').existsSync('die')) process.kill(process.pid, 'SIGKILL'); }, 10).unref();";

/**
 * The run of `after` over the app built from `first`. `middle`: a spec the same workspace builds in between, by a run that stops: every publish of it is refused, or, with `killed`, its
 * process dies right after the form was written, as its next write (the default form) was applied and not answered. `between(edit, run)` then acts: `edit(name, patch)` saves a form, as anybody's hand does, and `edit.publish()` puts all live.
 * `answer(request, org, at)` answers for the service in the measured run.
 */
async function rebuild(after, { first = specOf(), middle = null, killed = false, between = null, more = [], answer = () => undefined, plugin, middlePlugin } = {}) {
  const command = (spec, flags = [], publish = true) => (run) => {
    fs.writeFileSync(path.join(run, 'app', 'app-spec.json'), JSON.stringify(spec));
    return ['--env', ENV, '--spec', `@${path.join(run, 'app', 'app-spec.json')}`, '--workspace', path.join(run, 'workspace'), '--apply', ...(publish ? ['--publish'] : []), ...flags];
  };
  const root = makeTempDir('unpublished-forms-');
  fs.writeFileSync(path.join(root, 'probe.js'), PROBE);
  let stage = 'first';
  const sent = [];
  const built = { script: 'build-model-app.js', args: command(first) };
  const stopped = middle && { script: 'build-model-app.js', stops: true, args: (run) => { stage = 'middle'; stopped.run = run; return command(middle)(run); }, setup: built };
  const result = await measure({
    command: { name: 'unpublished-forms', script: 'build-model-app.js', setup: stopped || built, args: command(after, more) },
    input: 'small', root, traceGc: false, closeStdin: true, timeoutMs: 120000, setupNodeFlags: ['--require', path.join(root, 'probe.js')],
    prepare: async (run, { org }) => {
      fs.rmSync(path.join(run, 'die'), { force: true });
      const ask = async (method, at, body) => { const a = await org.request({ method, url: `${ENV}/api/data/v9.0${at}`, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); assert.ok(a.statusCode < 300, `${method} ${at}: ${a.statusCode}`); return a.body ? jsonOf(a) : null; };
      const edit = async (name, patch) => {
        const { formid } = (await ask('GET', '/systemforms')).value.find((r) => r.name === name);
        await ask('PATCH', `/systemforms(${formid})`, typeof patch === 'function' ? patch(await ask('GET', `/systemforms(${formid})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`)) : patch);
        return formid;
      };
      edit.publish = () => ask('POST', '/PublishXml', { ParameterXml: `<importexportxml><entities><entity>${TABLE}</entity></entities></importexportxml>` });
      if (between) await between(edit, run);
      stage = 'measured';
    },
    inspect: ({ run }) => ({
      code: fs.readFileSync(path.join(run, 'workspace', 'build-log.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line).code).filter(Boolean).pop(),
      notes: fs.readdirSync(path.join(run, 'workspace')).filter((name) => name.startsWith('form-writes.')),
    }),
    answer: async (request, org) => {
      const at = decodeURIComponent(new URL(request.url, ENV).pathname + new URL(request.url, ENV).search).replace(/^\/api\/data\/v9\.\d/, '');
      if (stage === 'middle') {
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
      for (const row of Array.isArray(body.value) ? body.value : [body]) if (typeof row.formxml === 'string') row.formxml = inItsOwnWords(row.formxml);
      return { ...whole, body };
    },
    ...(plugin ? { plugin } : {}),
  });
  const writes = sent.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.at.replace(/\([^)]{36}\)/g, '(id)').replace(/\?.*$/, '')}`);
  return { status: result.status, said: `${result.stderr}\n${result.stdout}`, error: result.stderr, sent, writes, ...result.inspected,
    lists: sent.filter((r) => r.at === LIST).length, published: (table = TABLE) => sent.filter((r) => /PublishXml/.test(r.at) && r.body.includes(`<entity>${table}</entity>`)).length,
    // The reads that compare one form in its two layers.
    compared: sent.filter((r) => r.method === 'GET' && /^\/systemforms\([^)]{36}\)/.test(r.at) && r.at.endsWith('$select=formid,name,formxml,formactivationstate,type,objecttypecode,componentstate')).length };
}
const passes = (run, what) => assert.equal(run.status, 0, `${what || ''} ${run.said.slice(-1800)}`);
const stops = (run, what) => { assert.deepEqual([run.status, run.code], [1, 'unpublished-form-changes'], `${what || ''} ${run.said.slice(-1800)}`); assert.deepEqual(run.writes, [], 'nothing was written'); };
const printedFlags = (said) => {
  const lines = said.split('\n').filter((line) => /^\s*--authorize /.test(line));
  assert.ok(new Set(lines).size <= 1, 'one line holds them all');
  return [...(lines[0] || '').matchAll(/--authorize (?:"([^"]*)"|'([^']*)'|(\S+))/g)].flatMap((m) => ['--authorize', m[1] ?? m[2] ?? m[3]]);
};
const caption = (row) => ({ formxml: row.formxml.replace(/(<label description=")[^"]*/, '$1Half a caption') });

test('with no unpublished form the run asks one question of the forms and nothing more', async () => {
  for (const after of [specOf(WIDER), specOf()]) {
    const healthy = await rebuild(after);
    passes(healthy);
    assert.deepEqual([healthy.lists, healthy.compared, healthy.published() > 0], [1, 0, true]);
    assert.ok(healthy.sent.findIndex((r) => r.at === LIST) < healthy.sent.findIndex((r) => r.method !== 'GET'), 'before the first write');
    assert.deepEqual(healthy.notes, [], 'what the run noted of its form writes is over once they are live');
  }
});

test('unpublished changes of a form stop the rebuild before it writes anything; the approval as printed lets it go on', async () => {
  let id;
  const between = async (edit) => { id = await edit('Order main', caption); };
  const stopped = await rebuild(specOf(WIDER), { between });
  stops(stopped);
  assert.deepEqual([stopped.lists, stopped.compared], [1, 2]);
  assert.match(stopped.error, /form "Order main" on contoso_order has unpublished changes: saved, and not published\. This build publishes contoso_order, which would put them live, so it stopped before it wrote anything\. They may be your own, or what a build that stopped left: Power Apps does not say who saved a form\. To go on, publish or undo them in Power Apps, and run the same command again\. Or, once you have checked the changes, accept them with\s+--authorize publish:form:/);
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
  assert.deepEqual([data.lists, data.compared, data.published()], [0, 0, 0]);
  const defined = await rebuild(specOf({ table: { duplicateDetectionEnabled: true } }), { between, more: ['--stage', 'data'] });
  assert.deepEqual([defined.status, defined.code, defined.published()], [1, 'unpublished-form-changes', 0], defined.said.slice(-1500));
  assert.match(defined.error, /so it stopped before that\. They may be your own/);
});

test('a changed dashboard of the app is named as one', async () => {
  const spec = specOf({ dashboard: true });
  const stopped = await rebuild(spec, { first: spec, between: (edit) => edit('Operations', (row) => ({ formxml: row.formxml.replace('<form', '<form headerdensity="HighWithControls"') })) });
  stops(stopped);
  assert.match(stopped.error, /dashboard "Operations" has unpublished changes: saved, and not published\. This build publishes the app,/);
  assert.match(printedFlags(stopped.error)[1], /^publish:dashboard:/);
});

test('a form and a view with unpublished changes are one message with one line that accepts both', async () => {
  const other = '99999999-9999-4999-8999-999999999999';
  const stopped = await rebuild(specOf({ view: ['contoso_name', 'contoso_city'] }), {
    between: (edit) => edit('Order main', caption),
    answer: async (request, org, at) => {
      if (!/^\/savedqueries\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)/.test(at) || !at.includes('_modifiedby_value')) return undefined;
      const whole = await org.request(request); const body = jsonOf(whole);
      for (const row of body.value) if (row.name === 'Open orders') Object.assign(row, { componentstate: 1, _modifiedby_value: other });
      return { ...whole, body };
    },
  });
  stops(stopped);
  assert.match(stopped.error, /Also, another account saved a change and did not publish it: on contoso_order view "Open orders"/);
  assert.deepEqual(printedFlags(stopped.error).filter((f) => f !== '--authorize').map((f) => f.replace(/[0-9a-f-]{36}$/, '<id>')), ['publish:form:<id>', `adopt:view:${TABLE}/Open orders`]);
});

test('what this workspace\'s own build wrote on a form and did not publish is finished without a question: a build that stopped, and one killed right after the write', async () => {
  for (const killed of [false, true]) {
    const next = await rebuild(specOf(WIDER), { middle: specOf(WIDER), killed });
    passes(next, killed ? 'killed' : 'stopped');
    assert.ok(next.published() > 0);
    assert.equal(next.compared, killed ? 2 : 0, 'a version read back after the write needs no comparison');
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

test('a list of forms that cannot be read stops nothing, and is said', async () => {
  const failed = await rebuild(specOf(), { answer: async (request, org, at) => (at === LIST ? { statusCode: 403, headers: { 'content-type': 'application/json' }, body: { error: { code: '0x80040220', message: 'Not allowed.' } } } : undefined) });
  passes(failed);
  assert.match(failed.said, /could not check whether forms have unpublished changes \(the saved forms: HTTP 403: Not allowed\.\); the build goes on/);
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