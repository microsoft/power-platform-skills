'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { environment, cut, PUBLISH } = require('./publish-once-env.js');
const { createLifecycleHarness, kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS } = require('./lifecycle-harness.js');
const { makeTempDir } = require('./temp-dirs.js');

const UNIQUE = 'contoso_kitchensink';
const creates = (set) => (r) => r.method === 'POST' && r.where.split('?')[0] === `/${set}`;
const afterFirst = (is) => { let met = false; return (r) => { const before = met; met = met || is(r); return before && is(r); }; };
const publishesApp = (r) => r.xml !== undefined && /<appmodule>/.test(r.xml);

// The files of an app in the workspace: the copy, and what records that it was synced.
const APP_FILE = /[\\/]\.maker-workspace[\\/](?:\.metadata[\\/])?apps[\\/][^\\/]+\.json$/;
/**
 * An environment whose requests a case can meet: `stop({ when, how, after, times })` arms one for the next run; `first` is done before it is carried out.
 * `killedAtWrite`: from that request on, the run ends just before its n-th change to a file of an app in the workspace, and no later one is made.
 */
function world() {
  const env = environment();
  const forward = env.org.request;
  const attempted = [];
  let rule = null;
  let dead = null;
  env.org.request = async (req) => {
    if (dead && dead.now) return new Promise(() => {});
    const url = new URL(req.url);
    const seen = { method: req.method, where: decodeURIComponent(url.pathname + url.search).replace(/^\/api\/data\/v9\.\d/, ''), ...(PUBLISH.test(url.pathname) ? { xml: JSON.parse(req.body).ParameterXml } : {}) };
    attempted.push(seen);
    const met = rule && rule.left > 0 && rule.when(seen, rule.harness);
    if (rule && rule.met && rule.after && req.method !== 'GET') return rule.after();
    if (rule?.holdCreateReplies?.(seen)) {
      // Carry out every create but give none of their answers to the build. A
      // sibling must not start committing its local baseline before this cut.
      rule.creates.push(forward(req));
      if (met) {
        rule.met = true;
        rule.left -= 1;
        await Promise.all(rule.creates);
        dead.end();
      }
      return new Promise(() => {});
    }
    if (!met) return forward(req);
    rule.met = true;
    rule.left -= 1;
    if (rule.first) { await rule.first(); return forward(req); }
    if (rule.how === 'killed before') { dead.end(); return new Promise(() => {}); }
    if (rule.how === 'killed after') { await forward(req); dead.end(); return new Promise(() => {}); }
    if (rule.how === 'lost') { await forward(req); throw cut(); }
    return rule.how();
  };
  const w = {
    env,
    folder: null,
    apps: () => [...env.org.rowsOf('appmodules').values()].filter((a) => a.data.uniquename === UNIQUE).map((a) => [a.id, Boolean(a.published)]),
    // One run of the command in the maker's app folder. A killed run is left hanging and its folder copied, without the lock its process held.
    async run(spec = kitchenSinkSpec(), { stop = null, authorize = KITCHEN_SINK_GRANT_KEYS, ...options } = {}) {
      // What a killed run had under way side by side reaches nothing after it, and no answer reaches the run: a run after it has its own.
      const mine = { over: false };
      const request = async (req) => { const answer = mine.over ? null : await env.org.request(req); return mine.over ? new Promise(() => {}) : answer; };
      const harness = createLifecycleHarness(Object.create(env.org, { request: { value: request } }), makeTempDir('unfinished-app-'));
      rule = stop && { ...stop, harness, met: false, left: stop.times || 1, creates: [] };
      if (w.folder) {
        fs.cpSync(w.folder.appDir, harness.appDir, { recursive: true });
        for (const name of fs.readdirSync(harness.workspaceDir)) if (name.endsWith('.lock')) fs.rmSync(path.join(harness.workspaceDir, name), { recursive: true });
      }
      const files = fs.promises;
      const io = { rename: files.rename, unlink: files.unlink };
      let writes = 0;
      if (stop && stop.killedAtWrite) for (const name of Object.keys(io)) files[name] = async (...args) => {
        if (!rule || !rule.met || !APP_FILE.test(String(args[args.length - 1]))) return io[name].apply(files, args);
        writes += 1;
        if (writes < stop.killedAtWrite) return io[name].apply(files, args);
        if (dead) dead.end();
        return new Promise(() => {});
      };
      const mark = env.wire.length;
      const before = attempted.length;
      const killed = new Promise((resolve) => { dead = { now: false, end() { this.now = mine.over = true; resolve({ killed: true }); } }; });
      const ended = await Promise.race([killed, harness.build(spec, { sleep: async () => {}, authorize, ...options }).then((out) => ({ out }), (halt) => ({ halt }))]);
      dead = null;
      Object.assign(files, io);
      w.folder = harness;
      if (stop) assert.equal(rule.met, true, 'the case met its request');
      return { ...ended, sent: env.wire.slice(mark), attempted: attempted.slice(before), warnings: ended.out ? ended.out.warnings : [] };
    },
  };
  return w;
}
// Unattended, as a scheduled run is: an app the guard takes for one that exists is refused.
const UNATTENDED = Object.freeze({ nonInteractive: true });
const refusedBy = (run) => (run.halt ? { code: run.halt.code, message: run.halt.message } : { code: run.out.result.ok ? 'finished' : 'refused', message: (run.out.result.errors || [run.out.result.error]).join('\n') });
const finished = (run, w, id) => {
  assert.equal(run.halt, undefined, run.halt && run.halt.message);
  assert.equal(run.out.result.ok, true, JSON.stringify(run.out.result).slice(0, 400));
  assert.deepEqual(w.apps(), [[id, true]], 'one app of this name, the one the first run made, published');
};

const mapsOf = (w) => [...w.env.org.rowsOf('sitemaps').values()].filter((s) => s.data.sitemapnameunique === UNIQUE);
const send = async (w, method, where, body) => {
  const answer = await w.env.org.request({ method, url: `${w.env.org.origin}/api/data/v9.0${where}`, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(answer.statusCode < 300, `${method} ${where} answered ${answer.statusCode}: ${answer.body}`);
};
const publish = (w, id) => send(w, 'POST', '/PublishXml', { ParameterXml: `<importexportxml><appmodules><appmodule>${id}</appmodule></appmodules></importexportxml>` });

// Seen live: the service answered the app's first publish 204 and the answer was lost, so the app is live and the workspace holds its create as not confirmed.
/** A build whose app's first publish took effect with its answer lost: `{ w, id, map, halt }`. */
async function liveUnconfirmed() {
  const w = world();
  const first = await w.run(undefined, { stop: { when: publishesApp, how: 'lost' }, authorize: [] });
  const [[id, live]] = w.apps();
  assert.equal(live, true);
  return { w, id, map: mapsOf(w)[0], halt: first.halt };
}

// An edit of the navigation, saved and not published: only the saved copy has it. Off (the navigation read plainly): it is not seen, and overwritten.
const editNavigation = async (w, edit) => {
  const [map] = mapsOf(w);
  const xml = edit(map.data.sitemapxml);
  assert.notEqual(xml, map.data.sitemapxml);
  await send(w, 'PATCH', `/sitemaps(${map.id})`, { sitemapxml: xml });
};

// What a maker did to the app between the two runs. Off (the changes not compared): each is overwritten without a word.
const edits = {
  'its name was changed': (w, id) => send(w, 'PATCH', `/appmodules(${id})`, { name: 'Renamed Kitchen' }),
  'its description was changed': (w, id) => send(w, 'PATCH', `/appmodules(${id})`, { description: 'Edited by hand.' }),
  'its navigation was changed': (w) => editNavigation(w, (xml) => xml.replace('Title="Tasks"', 'Title="My tasks"')),
};

// Everything a live app holds, each removed, added or changed, in the saved copy, in both or in the published one alone (where the thing has two): [what, the words it is told by, edit].
const appRow = (w, id) => w.env.org.rowsOf('appmodules').get(id);
const membersOf = (w, id) => [...w.env.org.rowsOf('appmodulecomponents').values()].filter((c) => c.data._appmoduleidunique_value === appRow(w, id).data.appmoduleidunique);
const isDashboard = (w, id) => w.env.org.rowsOf('systemforms').get(id).data.type === 0;
const COMPONENTS = {
  table: { type: 1, ref: (x) => ({ '@odata.id': `contoso_tables(${x})` }), other: () => 'abcdef00-0000-4000-8000-0000000000e1' },
  form: { type: 60, set: 'systemforms', kind: 'systemform', key: 'formid', is: (w, x) => !isDashboard(w, x) },
  dashboard: { type: 60, set: 'systemforms', kind: 'systemform', key: 'formid', is: isDashboard, other: (w) => { const row = [...w.env.org.rowsOf('systemforms').values()].find((r) => r.data.type === 0); const id = 'abcdef00-0000-4000-8000-0000000000e2'; w.env.org.rowsOf('systemforms').set(id, { ...row, id, data: { ...row.data, formid: id, name: 'Another overview' }, published: { ...row.published, formid: id, name: 'Another overview' } }); return id; } },
  view: { type: 26, set: 'savedqueries', kind: 'savedquery', key: 'savedqueryid' },
  chart: { type: 59, set: 'savedqueryvisualizations', kind: 'savedqueryvisualization', key: 'savedqueryvisualizationid', other: () => 'abcdef00-0000-4000-8000-0000000000e3' },
};
const componentEdit = (name, action) => async (w, id) => {
  const { type, set, kind, key, is = () => true, ref = (x) => ({ '@odata.type': `Microsoft.Dynamics.CRM.${kind}`, [key]: x }), other } = COMPONENTS[name];
  const held = membersOf(w, id).filter((c) => c.data.componenttype === type && (type !== 60 || is(w, c.data.objectid))).map((c) => c.data.objectid);
  const which = action === 'Remove' ? held[0] : other ? other(w) : [...w.env.org.rowsOf(set).keys()].find((x) => is(w, x) && !held.includes(x));
  assert.ok(which, `${name} to ${action}`);
  await send(w, 'POST', `/${action}AppComponents`, { AppId: id, Components: [ref(which)] });
};
const rolesOf = (w, id) => w.env.org.request({ method: 'GET', url: `${w.env.org.origin}/api/data/v9.0/appmodules(${id})/appmoduleroles_association?$select=roleid`, headers: {} }).then((answer) => JSON.parse(answer.body).value.map((row) => row.roleid));
const settingNamed = (w, id, name) => settingsOf(w, id).find((row) => w.env.org.rowsOf('settingdefinitions').get(row.data._settingdefinitionid_value).data.uniquename === name);
const addSetting = (w, id, name, value) => send(w, 'POST', '/appsettings', { 'parentappmoduleid@odata.bind': `/appmodules(${id})`, 'settingdefinitionid@odata.bind': `/settingdefinitions(${[...w.env.org.rowsOf('settingdefinitions').values()].find((s) => s.data.uniquename === name).id})`, value });
const addRole = async (w, id) => { const held = await rolesOf(w, id); await send(w, 'POST', `/appmodules(${id})/appmoduleroles_association/$ref`, { '@odata.id': `${w.env.org.origin}/api/data/v9.0/roles(${[...w.env.org.rowsOf('roles').keys()].find((x) => !held.includes(x))})` }); };
const [FORM_SINCE, VIEW_SINCE] = ['abcdef00-0000-4000-8000-0000000000f1', 'abcdef00-0000-4000-8000-0000000000f2'];
/** A Main form or a public view of a table of the app, made now: a copy of the first the table has. */
const madeSince = async (w, set, key, id, is) => {
  const { data } = [...w.env.org.rowsOf(set).values()].find((row) => is(row.data));
  const { createdon, modifiedon, versionnumber, publishedon, componentstate, ...rest } = data;
  await send(w, 'POST', `/${set}`, { ...rest, [key]: id, name: 'Made since', isdefault: false });
  return id;
};
const formMadeSince = (w) => madeSince(w, 'systemforms', 'formid', FORM_SINCE, (d) => d.objecttypecode === 'contoso_project' && Number(d.type) === 2);
const viewMadeSince = (w) => madeSince(w, 'savedqueries', 'savedqueryid', VIEW_SINCE, (d) => d.returnedtypecode === 'contoso_project' && Number(d.querytype) === 0);
const chartMadeSince = (w) => madeSince(w, 'savedqueryvisualizations', 'savedqueryvisualizationid', 'abcdef00-0000-4000-8000-0000000000f4', (d) => d.primaryentitytypecode === 'contoso_project');
/** The file the first run's create left of what it sent (features/app/app-sent-record.js). */
const sentFile = (w, id) => path.join(w.folder.workspaceDir, '.metadata', 'apps', `${id}.sent.json`);
/** The saved copy of the app given a layer of its own, and a view taken out of that layer or of the published one. */
async function inOneLayer(w, id, layer) {
  const app = appRow(w, id);
  const [published, own] = [app.data.appmoduleidunique, 'abcdef00-0000-4000-8000-0000000000f3'];
  const rows = w.env.org.rowsOf('appmodulecomponents');
  for (const row of membersOf(w, id)) { const copy = `${row.id.slice(0, -2)}${row.id.endsWith('ee') ? 'ef' : 'ee'}`; rows.set(copy, { ...row, id: copy, data: { ...row.data, appmodulecomponentid: copy, _appmoduleidunique_value: own } }); }
  app.data = { ...app.data, appmoduleidunique: own };
  const from = layer === 'saved' ? own : published;
  rows.delete([...rows.values()].find((row) => row.data._appmoduleidunique_value === from && row.data.componenttype === 26).id);
}
const settingsOf = (w, id) => [...w.env.org.rowsOf('appsettings').values()].filter((row) => row.data._parentappmoduleid_value === id);
const iconOf = (w, id) => [...w.env.org.rowsOf('webresourceset').keys()].find((icon) => icon !== appRow(w, id).data.webresourceid);
const patchApp = (body) => (w, id) => send(w, 'PATCH', `/appmodules(${id})`, typeof body === 'function' ? body(w, id) : body);
const LIVE_IN_PART = /is live, but not all of it: its components are saved and not in the published app\..*so the build does not publish it again, and the app was kept\. Open the app in Power Apps, check it and publish it there\./;
const LAYERED = [
  ['its name changed', 'its name was changed', edits['its name was changed']],
  ['its description changed', 'its description was changed', edits['its description was changed']],
  ['its description removed', 'its description was changed', patchApp({ description: null })],
  ['a routing description added', 'its routing description was changed', patchApp({ aiappdescription: 'For projects.' })],
  ['its navigation style changed', 'its navigation style or form factor was changed', patchApp({ navigationtype: 1 })],
  ['its icon changed', 'its icon was changed', patchApp((w, id) => ({ webresourceid: iconOf(w, id) }))],
  ['an entry of its navigation changed', 'its navigation was changed', edits['its navigation was changed']],
  ['an entry of its navigation removed', 'its navigation was changed', (w) => editNavigation(w, (xml) => xml.replace(/<SubArea [^>]*Entity="contoso_task"[\s\S]*?<\/SubArea>/, ''))],
  ['an entry added to its navigation', 'its navigation was changed', (w) => editNavigation(w, (xml) => xml.replace('</Group>', '<SubArea Id="mine" Url="https://contoso.com" /></Group>'))],
  ['a setting changed', 'its settings were changed', (w, id) => send(w, 'PATCH', `/appsettings(${settingNamed(w, id, 'HeaderAndNavigationRefresh').id})`, { value: '0' })],
];
const PLAIN = [
  ...Object.keys(COMPONENTS).flatMap((name) => [[`a ${name} removed`, 'a component of it was removed', componentEdit(name, 'Remove')],
    [`a ${name} added`, COMPONENTS[name].type === 60 ? 'a form or dashboard was added to it' : 'a component was added to it', componentEdit(name, 'Add')]]),
  ['the access of a role removed', 'the access of a role to it was removed', async (w, id) => send(w, 'DELETE', `/appmodules(${id})/appmoduleroles_association(${(await rolesOf(w, id)).find((role) => w.env.org.rowsOf('roles').get(role).data.name === 'System Administrator')})/$ref`)],
  ['a setting removed', 'its settings were changed', (w, id) => send(w, 'DELETE', `/appsettings(${settingNamed(w, id, 'HeaderAndNavigationRefresh').id})`)],
  ['a setting the spec declares set', 'its settings were changed', async (w, id) => { await addSetting(w, id, 'NewLookAlwaysOn', 'false'); await publish(w, id); }],
  ['a setting nobody published yet', 'its settings were changed', (w, id) => send(w, 'PATCH', `/appsettings(${settingNamed(w, id, 'AppChannel').id})`, { value: '2' })],
  // Made after the app, and put in it: a create made now would send it as well. Off (what was sent worked out from today's tables): taken for one the create sent, and an exact list takes it out.
  ['a form made since added', 'a form or dashboard was added to it', async (w, id) => send(w, 'POST', '/AddAppComponents', { AppId: id, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid: await formMadeSince(w) }] })],
  ['a view made since added', 'a component was added to it', async (w, id) => send(w, 'POST', '/AddAppComponents', { AppId: id, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.savedquery', savedqueryid: await viewMadeSince(w) }] })],
  // An edit that is not published gives the saved copy a layer of its own, with components of its own. Off (one layer read): the other's change is not seen.
  // Saved as it was sent and not in the published app: a publish that stopped half-way looks the same, so the build says what to check.
  ['a view removed from its published layer alone', LIVE_IN_PART, (w, id) => inOneLayer(w, id, 'published')],
  ['a view removed from its saved layer alone', 'a component of it was removed', (w, id) => inOneLayer(w, id, 'saved')],
];
// The saved copy put back once the edit is published: only the copy people use has it.
const publishedAlone = (edit) => async (w, id) => {
  const rows = () => [appRow(w, id), mapsOf(w)[0], ...settingsOf(w, id)];
  const before = rows().map((row) => [row, { ...row.data }]);
  await edit(w, id);
  await publish(w, id);
  for (const [row, data] of before) row.data = data;
};
const MATRIX = [...PLAIN.map((row) => [...row]), ...LAYERED.flatMap(([what, told, edit]) => [
  [`${what}, saved`, told, edit],
  [`${what}, saved and published`, told, async (w, id) => { await edit(w, id); await publish(w, id); }],
  [`${what}, published alone`, /setting|style/.test(what) ? told : 'its published copy was changed', publishedAlone(edit)],
])];
/** All a live app is, as one text: its rows, its navigation, what it holds, who may open it. */
const stateOf = async (w, id) => JSON.stringify([appRow(w, id).data, appRow(w, id).published, mapsOf(w).map((m) => [m.data, m.published]), membersOf(w, id).map((c) => `${c.data.componenttype}:${c.data.objectid}`).sort(), (await rolesOf(w, id)).sort(), settingsOf(w, id).map((row) => [row.data, row.published])]);

const BEFORE_ITS_NAVIGATION = (r) => r.method === 'POST' && r.where === '/$batch';

module.exports = {
  UNIQUE, creates, afterFirst, publishesApp, world, UNATTENDED, refusedBy, finished, mapsOf, send, publish, liveUnconfirmed,
  editNavigation, edits, appRow, membersOf, componentEdit, rolesOf, addRole, settingNamed, addSetting, FORM_SINCE, formMadeSince, viewMadeSince, chartMadeSince,
  sentFile, publishedAlone, MATRIX, stateOf, BEFORE_ITS_NAVIGATION,
};
