'use strict'; // @test area=engine-core layer=unit kind=behaviour
// app.list on a hosted engine (engine/operations/app-list-hosted.js, engine/read/saved-app.js): one app found by its id, unique name or display
// name, asked through the public entry under the hosting profile with its cell on (it is 'later' as registered), over a fake Dataverse that answers the filters it is sent.
//
// Proved here: the order of the lookups and what each answers; that two apps are never one, also when a later page fails; that an answer which is
// not whole is never "none" or "one"; that the published layer is asked only after a whole saved answer without the app; that the session can
// ask for nothing else; that no app is chosen beforehand; the same answers in a realm with no host global. And isEmptyShell, by the validator's
// own findings.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const { composePorts } = require('./helpers/native-run-ports.js');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { engineDir, engine: nodeEngine } = registeredEngine({ hostingOn: ['app.list'] });
const { validateAppSpec, migrateAppSpec } = require('../../../../../plugins/model-apps/engine/contract/app-spec.js');
const { NO_TABLE_FINDING } = require('../../../../../plugins/model-apps/engine/contract/app-navigation.js');
const { isEmptyShell, MAX_PAGES, MAX_CANDIDATES } = require('../../../../../plugins/model-apps/engine/read/saved-app.js');
const { createAppFindReads } = require('../../../../../plugins/model-apps/engine/transport/app-find-reads.js');

const CORE = path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs');
require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
const core = require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
const ROOT = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const SAVED = 'appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n, name, uniquename, componentstate = 0) => ({ appmoduleid: id(n), name, uniquename, componentstate });
const app = (n, name, uniqueName, more = {}) => ({ id: id(n), name, uniqueName, ...more });

// An environment of apps: `saved` and `published` rows, matched as the service matches a name (any case). `answer(asked, n)`: another answer
// to the nth request, or undefined. `asked` is { layer, by, value, page, columns }.
async function find(reference, { saved = [], published = [], answer = () => undefined, app: chosen = null, input = { app: reference }, cancelAt = 0, realm = { E: nodeEngine, sdkCore: core, compose: composePorts, cross: (fn) => fn } } = {}) {
  const sent = [];
  const composed = realm.compose(realm.E, realm.sdkCore, realm.cross(async (text) => {
    const { method, url, body } = JSON.parse(text);
    assert.deepEqual([method, body], ['GET', null]);
    const [at, query] = url.slice(ROOT.length + 1).split('?');
    const options = Object.fromEntries(query.split('&').map((part) => [part.slice(0, part.indexOf('=')), decodeURIComponent(part.slice(part.indexOf('=') + 1))]));
    const [, column, value] = /^(\w+) eq (.*)$/.exec(options.$filter);
    const asked = { layer: at.toLowerCase() === SAVED.toLowerCase() ? 'saved' : 'published', by: column, value: value.replace(/^'|'$/g, '').replace(/''/g, "'"), page: Number(options.$skiptoken || 1), columns: options.$select, url };
    sent.push(`${asked.layer} ${asked.by}${asked.page > 1 ? ` page ${asked.page}` : ''}`);
    if (sent.length === cancelAt) composed.cancel();
    const rows = (asked.layer === 'saved' ? saved : published).filter((r) => String(r[column]).toLowerCase() === asked.value.toLowerCase());
    const given = answer(asked, sent.length);
    const { status, body: said } = given === undefined ? { status: 200, body: { value: rows } } : given;
    return JSON.stringify({ status, headers: { 'content-type': ['application/json'] }, body: [...Buffer.from(JSON.stringify(said))] });
  }));
  const envelope = JSON.parse(await composed.run('app.list', JSON.stringify(input), chosen, '{}'));
  return { ...envelope, sent };
}
const found = async (...args) => { const answer = await find(...args); assert.equal(answer.ok, true, JSON.stringify(answer.error)); return answer.result; };
const page = (value, next) => ({ status: 200, body: { value, ...(next === undefined ? {} : { '@odata.nextLink': next }) } });
const nextOf = (asked, n = 2) => `${asked.url.replace(/&\$skiptoken=\d+$/, '')}&$skiptoken=${n}`;

test('an app is found by its id, its unique name, then its display name; one never published is found, and told apart', async () => {
  const saved = [row(1, 'Sales', 'contoso_sales'), row(2, 'Draft', 'contoso_draft', 1), row(3, 'Edited', 'contoso_edited', 1), row(4, 'contoso_sales', 'contoso_other')];
  const published = [row(1), row(3), row(4)];
  const env = { saved, published };
  const SALES = app(1, 'Sales', 'contoso_sales', { published: true, unpublishedChanges: false });
  for (const [reference, result, sent] of [
    [id(1), { status: 'found', matchedBy: 'id', app: SALES }, ['saved appmoduleid', 'published appmoduleid']],
    ['CONTOSO_Sales', { status: 'found', matchedBy: 'uniqueName', app: SALES }, ['saved uniquename', 'published appmoduleid']], // though it is another app's display name
    ['draft', { status: 'found', matchedBy: 'displayName', app: app(2, 'Draft', 'contoso_draft', { published: false, unpublishedChanges: true }) }, ['saved uniquename', 'saved name', 'published appmoduleid']],
    ['Edited', { status: 'found', matchedBy: 'displayName', app: app(3, 'Edited', 'contoso_edited', { published: true, unpublishedChanges: true }) }, ['saved uniquename', 'saved name', 'published appmoduleid']],
    ['Nothing', { status: 'none' }, ['saved uniquename', 'saved name', 'published uniquename', 'published name']],
    [id(9), { status: 'none' }, ['saved appmoduleid', 'published appmoduleid']],
  ]) {
    const answer = await find(reference, env);
    assert.deepEqual([answer.result, answer.sent], [result, sent], reference);
  }
});

test('one app answered in both of its layers is one app, by its saved name; two apps are never one', async () => {
  const both = [row(1, 'Sales', 'contoso_sales', 0), row(1, 'SALES', 'contoso_sales', 1)];
  assert.deepEqual((await found('Sales', { saved: both, published: [row(1)] })).app, app(1, 'SALES', 'contoso_sales', { published: true, unpublishedChanges: true }));
  const shared = [...both, row(2, 'sales', 'contoso_sales2')];
  assert.deepEqual(await found('Sales', { saved: shared }), { status: 'ambiguous', matchedBy: 'displayName', count: 2, complete: true, candidates: [app(1, 'SALES', 'contoso_sales'), app(2, 'sales', 'contoso_sales2')] });
  const many = await found('Sales', { saved: Array.from({ length: MAX_CANDIDATES + 5 }, (_, i) => row(i + 1, 'Sales', `contoso_${i}`)) });
  assert.deepEqual([many.count, many.candidates.length], [MAX_CANDIDATES + 5, MAX_CANDIDATES]);
});

test('a name reaches the service as it is, whatever its characters mean in a URL', async () => {
  for (const name of [' Sales', 'Sales\u00a0', 'A\\B', "R&D #1 +50%", "O'Brien", 'Ventes été', '売上', 'a%26b', '$filter=x', 'A/B?c=d']) {
    const answer = await found(name, { saved: [row(1, name, 'contoso_a', 1)] });
    assert.deepEqual([answer.status, answer.app && answer.app.name], ['found', name], name);
  }
});

test('an app whose rows do not say who it is, or say it in two ways, is not found', async () => {
  const sales = row(1, 'Sales', 'contoso_a', 1);
  for (const [label, reference, rows] of [
    ['no unique name', 'Sales', [{ ...sales, uniquename: undefined }]],
    ['a blank unique name', 'Sales', [{ ...sales, uniquename: ' ' }]],
    ['only an id', id(1), [{ appmoduleid: id(1) }]],
    ['no display name', 'contoso_a', [{ ...sales, name: null }]],
    ['two unique names in two layers', 'Sales', [row(1, 'Sales', 'contoso_a', 0), row(1, 'Sales', 'contoso_b', 1)]],
    ['two current rows', 'Sales', [sales, sales]],
    ['no current row of two', 'Sales', [row(1, 'Sales', 'contoso_a', 0), row(1, 'Sales', 'contoso_a', 0)]],
  ]) {
    for (const layer of ['saved', 'published']) {
      const answer = await found(reference, { answer: (asked) => (asked.layer === layer && (asked.by !== 'uniquename' || reference !== 'Sales') ? page(rows) : undefined) });
      assert.deepEqual(answer, { status: 'undecided', why: 'partial' }, `${label}, ${layer}`);
    }
  }
  // Two apps are two, also when one of them does not say its unique name; the list is then not a whole one.
  const two = await found('Sales', { answer: (asked) => (asked.layer === 'saved' && asked.by === 'name' ? page([sales, { ...row(2, 'Sales', ''), uniquename: null }]) : undefined) });
  assert.deepEqual(two, { status: 'ambiguous', matchedBy: 'displayName', count: 2, complete: false, candidates: [app(1, 'Sales', 'contoso_a'), { id: id(2), name: 'Sales' }] });
});

test('names are compared as the service compares them, and a row it answered under another name leaves the search undecided', async () => {
  const answering = (rows) => ({ answer: (asked) => (asked.layer === 'saved' && asked.by === 'name' ? page(rows) : undefined) });
  assert.equal((await found('Creme Brulee  ', answering([row(1, 'Crème Brûlée', 'contoso_a', 1)]))).app.name, 'Crème Brûlée');
  assert.equal((await found('Cafe', answering([row(1, 'CAFÉ', 'contoso_a'), row(2, 'cafe ', 'contoso_b')]))).status, 'ambiguous');
  for (const rows of [[row(1, 'Other', 'contoso_a')], [{ name: 'Sales' }], [row(1, 'Sales', 'contoso_a'), null], [row(1, 'Sales', 'contoso_a'), row(2, 'Other', 'contoso_b')]]) {
    assert.deepEqual(await found('Sales', answering(rows)), { status: 'undecided', why: 'partial' }, JSON.stringify(rows));
  }
});

test('an answer that is not whole is undecided, never none or one; two apps it already shows stay two', async () => {
  const first = [row(1, 'Sales', 'contoso_a')];
  const second = [row(2, 'Sales', 'contoso_b')];
  const byName = (pages) => ({ answer: (asked) => (asked.layer === 'saved' && asked.by === 'name' ? pages(asked) : undefined) });
  const failed = { status: 404, body: { error: { message: 'no' } } };
  for (const [label, pages, why] of [
    ['refused', () => ({ status: 403, body: { error: { message: 'no' } } }), 'forbidden'],
    ['failed', () => failed, 'failed'],
    ['no list', () => ({ status: 200, body: {} }), 'partial'],
    ['more rows, no link', () => ({ status: 200, body: { value: first, '@Microsoft.Dynamics.CRM.morerecords': true } }), 'partial'],
    ['a link to another lookup', (asked) => page(first, nextOf(asked).replace('Sales', 'Other')), 'partial'],
    ['a link that is not text', () => page(first, 7), 'partial'],
    ['a link that comes back', (asked) => page(first, nextOf(asked)), 'partial'],
    ['a next page that fails', (asked) => (asked.page === 1 ? page(first, nextOf(asked)) : failed), 'failed'],
    ['pages without end', (asked) => page([], nextOf(asked, asked.page + 1)), 'limit'],
  ]) {
    const answer = await find('Sales', byName(pages));
    assert.deepEqual([answer.ok, answer.result], [true, { status: 'undecided', why }], label);
    assert.ok(!answer.sent.some((line) => line.startsWith('published')), `${label}: the published layer settles nothing`);
    assert.ok(answer.sent.length <= MAX_PAGES + 1, label);
  }
  // Nor does a unique name that could not be looked up lead on to the display name.
  const unread = await find('Sales', { saved: first, answer: (asked) => (asked.by === 'uniquename' ? failed : undefined) });
  assert.deepEqual([unread.result, unread.sent], [{ status: 'undecided', why: 'failed' }, ['saved uniquename']]);
  // Two apps on the pages that were read are two, whatever the next page would say.
  const shown = await found('Sales', byName((asked) => (asked.page === 1 ? page([...first, ...second], nextOf(asked)) : failed)));
  assert.deepEqual([shown.status, shown.count, shown.complete], ['ambiguous', 2, false]);
  // A next page is read, also when its link names the set in another case.
  const paged = await found('Sales', byName((asked) => (asked.page === 1 ? page(first, nextOf(asked).replace('/appmodules/', '/AppModules/')) : page(second))));
  assert.deepEqual([paged.status, paged.complete], ['ambiguous', true]);
});

test('one app is not found by an answer that counts two, or says there are more', async () => {
  const one = [row(1, 'Sales', 'contoso_a', 1)];
  for (const [claim, status] of [[{ '@odata.count': 1 }, 'found'], [{ '@odata.count': 2 }, 'undecided'], [{ '@odata.count': 0 }, 'undecided'], [{ '@odata.count': null }, 'undecided'], [{ '@Microsoft.Dynamics.CRM.morerecords': true }, 'undecided']]) {
    const { result } = await find('Sales', { answer: (asked) => ({ status: 200, body: asked.by === 'name' && asked.layer === 'saved' ? { ...claim, value: one } : { value: [] } }) });
    assert.equal(result.status, status, JSON.stringify(claim));
  }
});

test('the published layer is asked after a whole saved answer without the app, by the same rules; an unread published state is not told', async () => {
  const only = { published: [row(1, 'Sales', 'contoso_sales')] };
  assert.deepEqual(await found('contoso_sales', only), { status: 'found', matchedBy: 'uniqueName', app: app(1, 'Sales', 'contoso_sales', { published: true }) });
  assert.equal((await found('Sales', { published: [row(1, 'Sales', 'contoso_a'), row(2, 'Sales', 'contoso_b')] })).status, 'ambiguous');
  assert.deepEqual(await found('Sales', { answer: (asked) => (asked.layer === 'published' ? { status: 403, body: {} } : undefined) }), { status: 'undecided', why: 'forbidden' });
  const unknown = await found('contoso_sales', { saved: [row(1, 'Sales', 'contoso_sales', 1)], answer: (asked) => (asked.layer === 'published' ? { status: 403, body: {} } : undefined) });
  assert.deepEqual(unknown.app, app(1, 'Sales', 'contoso_sales', { unpublishedChanges: true }));
  // Published in the saved layer and no published row: deleted in between.
  assert.deepEqual(await found('contoso_sales', { saved: [row(1, 'Sales', 'contoso_sales', 0)] }), { status: 'undecided', why: 'changed' });
});

test('no app is chosen beforehand: one that is handed is refused, as is a call without a reference; nothing is sent', async () => {
  for (const [label, options, code] of [
    ['an app is chosen', { app: 'contoso_sales' }, 'INVALID_INPUT'],
    ['no reference', { input: {} }, 'INVALID_INPUT'],
    ['the command line\'s search', { input: { search: 'Sales' } }, 'INVALID_INPUT'],
    ['an empty reference', { input: { app: '  ' } }, 'INVALID_INPUT'],
    ['a reference that is not well-formed text', { input: { app: 'Sales \ud800' } }, 'INVALID_INPUT'],
    ['a reference longer than any name', { input: { app: 'x'.repeat(257) } }, 'INVALID_INPUT'],
  ]) {
    const answer = await find('Sales', options);
    assert.deepEqual([answer.ok, answer.error && answer.error.code, answer.error && answer.error.outcome, answer.sent], [false, code, 'nothing', []], label);
  }
  const cancelled = await find('Sales', { cancelAt: 1 });
  assert.deepEqual([cancelled.ok, cancelled.error.code, cancelled.sent.length], [false, 'OPERATION_FAILED', 1]);
  assert.equal(cancelled.error.outcome, 'nothing');
});

test('the session can ask for the apps the reference names, and for nothing else', () => {
  const reads = createAppFindReads("O'Brien");
  const PUBLISHED_ROW = `appmodules?$select=appmoduleid&$filter=appmoduleid eq ${id(1)}`;
  const at = (target, root = '/api/data/v9.0/') => { const [where, query = ''] = target.split('?'); return reads.refusal(root, where, query) === null; };
  const columns = '$select=appmoduleid,name,uniquename,componentstate';
  const lookup = `${SAVED}?${columns}&$filter=${encodeURIComponent("name eq 'O''Brien'")}`;
  for (const target of [lookup, `${lookup}&$skiptoken=%3Ccookie%3E`, lookup.replace('appmodules', 'AppModules'), lookup.replace('name%20eq', 'uniquename%20eq'), lookup.replace(`/${SAVED.split('/')[1]}`, '')]) assert.ok(at(target), target);
  for (const target of [
    SAVED, 'appmodules', `${SAVED}?${columns}`, lookup.replace('Brien', 'Neil'), lookup.replace('componentstate', 'description'), `${lookup}&$top=5`, `${lookup}&$expand=roles`, `${lookup}&$skiptoken=`,
    `${lookup}%20or%20name%20ne%20null`, `appmodules(${id(1)})?$select=name`, `${SAVED}/$count`, 'appmodules?$select=appmoduleid&$filter=statecode eq 0', 'solutions?$select=solutionid', 'WhoAmI', '$batch',
  ]) assert.ok(!at(target), target);
  assert.ok(!at(lookup, '/api/data/v9.2/'));
  // Whether an app is published may be asked only of one a saved lookup of this session answered under that name.
  const told = (target, body, status = 200) => reads.observe(`${ROOT}/${target}`, { status, body });
  const brien = { appmoduleid: id(1), name: "O'Brien", uniquename: 'contoso_a', componentstate: 0 };
  assert.ok(!at(PUBLISHED_ROW), 'before any answer');
  told(lookup, { value: [brien] }, 403);
  told(lookup, { value: [{ ...brien, name: 'Another' }, null] });
  told(lookup.replace(`/${SAVED.split('/')[1]}`, ''), { value: [brien] });
  told('solutions?$select=solutionid', { value: [brien] });
  assert.ok(!at(PUBLISHED_ROW), 'none of these is a saved lookup that answered it');
  told(lookup, { value: [brien] });
  assert.ok(at(PUBLISHED_ROW));
  for (const target of [PUBLISHED_ROW.replace(id(1), id(2)), `${PUBLISHED_ROW} or appmoduleid eq ${id(2)}`, PUBLISHED_ROW.replace('=appmoduleid&', '=name&'), `${PUBLISHED_ROW}&$skiptoken=1`]) assert.ok(!at(target), target);
});

test('in a realm with no host global the hosted single script finds the same apps', async () => {
  const { bundleEngine } = require('../../../../../plugins/model-apps/scripts/host/bundle-engine.js');
  const { createRealmCopy } = require('./helpers/realm-copy.js');
  const context = vm.createContext({});
  const evaluate = (code, { filename }) => vm.runInContext(code, context, { filename });
  const copy = createRealmCopy({ realm: { evaluate } });
  const realm = {
    E: evaluate(bundleEngine({ root: engineDir }).code, { filename: 'hosted-engine.bundle.js' }),
    sdkCore: evaluate(`(function () { const module = { exports: {} }; (function (exports, module) {${fs.readFileSync(CORE, 'utf8')}\n})(module.exports, module); return module.exports; })()`, { filename: 'cds-maker-sdk.core.cjs' }),
    compose: evaluate(`(${composePorts})`, { filename: 'native-run-ports.js' }),
    cross: (fn) => copy.toBare(fn),
  };
  const env = { saved: [row(1, 'Sales', 'contoso_a', 1), row(2, 'Sales', 'contoso_b')], published: [row(2)] };
  for (const reference of ['contoso_a', 'Sales', id(2), 'Nothing']) assert.deepEqual(await find(reference, { ...env, realm }), await find(reference, env), reference);
  assert.deepEqual(Object.keys(context), []);
});

test('an empty app shell is a spec the validator finds nothing else wrong with', () => {
  const shell = () => ({ schemaVersion: 2, solution: { uniqueName: 'ContosoNew', displayName: 'New', publisherPrefix: 'contoso' }, app: { name: 'New app' }, entities: [], appShell: { areas: [] } });
  const judged = (change = () => {}) => {
    const spec = migrateAppSpec(shell());
    change(spec);
    const validation = validateAppSpec(spec, { profile: 'plan', reconstructed: true }, {});
    return [isEmptyShell(spec, validation), validation.errors || []];
  };
  assert.deepEqual(judged(), [true, [NO_TABLE_FINDING]]);
  const [broken, errors] = judged((s) => { s.languageCode = 'english'; });
  assert.ok(!broken && errors.includes(NO_TABLE_FINDING) && errors.length > 1, JSON.stringify(errors));
  const [withTable] = judged((s) => { s.entities = [{ schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }]; });
  assert.equal(withTable, false, 'a spec that is good is no shell');
  // The words alone are not enough: a table or a navigation entry beside the finding is something else.
  const said = { ok: false, errors: [NO_TABLE_FINDING] };
  assert.equal(isEmptyShell({ ...shell(), entities: [{}] }, said), false);
  assert.equal(isEmptyShell({ ...shell(), appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ url: 'https://contoso.example', title: 'T' }] }] }] } }, said), false);
  assert.equal(isEmptyShell(shell(), { ok: true, errors: [] }), false);
  assert.equal(isEmptyShell(shell(), { ok: false, errors: [] }), false);
});
