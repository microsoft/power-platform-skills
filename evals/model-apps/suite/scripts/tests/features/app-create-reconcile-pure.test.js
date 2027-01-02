'use strict'; // @test area=features layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The pure half of the rerun of an interrupted unnamed `apps.js create`: the canonical decoders and the closed list of equivalents, the ten
// operation descriptors against the requests the real SDK sends, and every journal transition the one interpreter accepts or refuses. No process,
// no file and no network: each case is a value in and a value (or a stop) out.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const PLUGIN = process.env.APP_RERUN_PLUGIN_ROOT || path.join(SORTED_TESTS_DIR, '..', '..', '..', '..', '..', 'plugins', 'model-apps');
const C = require(path.join(PLUGIN, 'engine', 'features', 'app', 'create-canonical.js'));
const K = require(path.join(PLUGIN, 'engine', 'features', 'app', 'create-contract.js'));
const R = require(path.join(PLUGIN, 'engine', 'features', 'app', 'create-reconcile.js'));
const O = require(path.join(PLUGIN, 'engine', 'features', 'app', 'create-observe.js'));

const SERVICE = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const id = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-00000000abcd`;
const XML = `<SiteMap IntroducedVersion="7.0.0.0"><Area Id="area_0" ShowGroups="true"><Titles><Title LCID="1033" Title="Main" /></Titles>`
  + `<Group Id="group_0"><Titles><Title LCID="1033" Title="Pages" /></Titles><SubArea Id="sub_0" GenPageId="${id(9)}" VectorIcon="/WebResources/x.svg">`
  + `<Titles><Title LCID="1033" Title="Overview" /></Titles></SubArea></Group></Area></SiteMap>`;
const manifest = (over = {}) => ({
  service: SERVICE,
  app: { id: id(1), name: 'Account Metrics', uniqueName: 'account_metrics_d6b69259', description: '', clientType: 4, formFactor: 1, navigationType: 0, icon: '953b9fac-1e5e-e611-80d6-00155ded156f' },
  sitemap: { id: id(2), uniqueName: 'account_metrics_d6b69259', name: 'account_metrics_d6b69259', profile: 'genpage-nav-1', xml: XML },
  views: [id(3)], pages: [{ id: id(9), type: 10372 }], solution: { id: id(5), uniqueName: 'ContosoCore', system: false }, publish: true,
  report: { languageCode: 1033, titles: ['Overview'], dataSources: ['account'], pinWarnings: [] }, ...over,
});
const stops = (fn, re) => assert.throws(fn, (e) => e instanceof C.Stop && (!re || re.test(`${e.where}: ${e.message}`)));

test('decoders: equivalents on the closed list hold and nothing else is equal', () => {
  assert.equal(C.guidOf(`{${id(1).toUpperCase()}}`, 'x'), id(1));
  stops(() => C.guidOf(`{${id(1)}`, 'x'));
  stops(() => C.guidOf(1, 'x'));
  assert.equal(C.firstDifference({ v: '2' }, { v: 2 }), 'v', '2 is not "2"');
  assert.equal(C.firstDifference({ v: null }, {}), 'v', 'missing is not null');
  assert.equal(C.firstDifference({ a: 1, b: 2 }, { b: 2, a: 1 }), null, 'key order');
  assert.equal(C.firstDifference({ x: [1] }, { x: 1 }), 'x', 'a value is not a list of it');
  assert.equal(C.firstDifference({ appmoduleid: id(1) }, { appmoduleid: id(1).toUpperCase() }, { ids: ['appmoduleid'] }), null, 'GUID case at an id');
  assert.equal(C.firstDifference({ name: id(1) }, { name: id(1).toUpperCase() }, { ids: ['appmoduleid'] }), 'name', 'GUID case elsewhere is business text');
  assert.equal(C.firstDifference({ description: '' }, {}, { emptyDescription: true }), null);
  assert.equal(C.firstDifference({ description: 'x' }, {}, { emptyDescription: true }), 'description');
  assert.equal(C.firstDifference({ C: [{ id: 'A' }] }, { C: [{ id: 'a' }] }, { ids: ['C.*.id'] }), 'C.0.id', 'not a GUID: compared exactly');
  stops(() => C.collectionOf({ value: [], '@odata.nextLink': 'x' }, 'x'), /continuation|nextLink|incomplete|part of/i);
  stops(() => C.sortedSet([{ k: id(1) }, { k: id(1).toUpperCase() }], 'k', 'x'));
  assert.equal(C.keyOf(`${SERVICE}/appmodules(${id(1).toUpperCase()})`, 'appmodules', 'x', { base: SERVICE }), id(1));
  stops(() => C.keyOf(`${SERVICE}/sitemaps(${id(1)})`, 'appmodules', 'x', { base: SERVICE }));
  stops(() => C.keyOf(`https://other.crm.dynamics.com/api/data/v9.0/appmodules(${id(1)})`, 'appmodules', 'x', { base: SERVICE }));
});

test('decoders: a site map is equal under attribute order, quotes, entities and title order only', () => {
  const canon = (x) => C.canonicalXml(x, 'nav');
  const base = canon(XML);
  assert.equal(canon(XML.replace('Id="area_0" ShowGroups="true"', "ShowGroups='true'  Id=\"area_0\"")), base);
  assert.equal(canon(XML.replace(`GenPageId="${id(9)}"`, `GenPageId="${id(9).toUpperCase()}"`)), base);
  const two = XML.replace('<Title LCID="1033" Title="Main" />', '<Title LCID="1033" Title="Main" /><Title LCID="1036" Title="Principal" />');
  assert.equal(canon(two), canon(XML.replace('<Title LCID="1033" Title="Main" />', '<Title LCID="1036" Title="Principal" /><Title LCID="1033" Title="Main" />')));
  assert.notEqual(canon(XML.replace('Title="Overview"', 'Title="overview"')), base, 'titles are business text');
  assert.notEqual(canon(XML.replace('VectorIcon="/WebResources/x.svg"', '')), base, 'a lost attribute');
  stops(() => canon(XML.replace('<Title LCID="1033" Title="Main" />', '<Title LCID="1033" Title="Main" /><Title LCID="1033" Title="Other" />')), /two titles/);
  stops(() => canon(XML.replace('<Titles>', '<!-- x --><Titles>')));
  stops(() => canon(XML.replace('Title="Main"', 'Title="<![CDATA[x]]>"')));
});

test('decoders: a page is chosen only from rows that each say which page it is', () => {
  const un = (s) => s.replace(/%20/g, ' ');
  const row = (over) => ({ uxagentprojectid: id(9), name: 'Overview', componentstate: 0, ...over });
  assert.equal(C.pageOf(id(9), [row()], un).title, 'Overview');
  assert.equal(C.pageOf(id(9), [row({ name: 'My%20Page' })], un).title, 'My Page');
  assert.equal(C.pageOf(id(9), [row({ name: null })], un).title, id(9));
  assert.equal(C.pageOf(id(9), [row({ name: undefined })], un).title, id(9));
  assert.equal(C.pageOf(id(9), [row({ name: '' })], un).title, id(9));
  assert.equal(C.pageOf(id(9), [row({ name: 'Old' }), row({ componentstate: 1, name: 'New' })], un).title, 'New');
  for (const bad of [[row({ name: ['x'] })], [row({ name: { a: 1 } })], [row({ name: 7 })], [row({ componentstate: '0' })], [row({ componentstate: 2 })],
    [row(), row()], [row({ componentstate: 1 }), row({ componentstate: 1 })], [row(), row({ uxagentprojectid: id(8) })], [row({ uxagentprojectid: 'x' })], []]) {
    stops(() => C.pageOf(id(9), bad, un));
  }
});

// The healthy create's calls, as the SDK makes them at the client boundary (create-contract.js header): { method, url, body, options }.
const healthy = (m, key, b) => { const { method, url, body, options } = K.buildRecoveryRequest(m, key, b); return { method, url, body, options }; };
const BIND = { role: { roleId: id(6), roleRoot: id(6) }, setting: { definitionId: id(7), method: 'POST' } };

test('descriptors: the operation list follows the solution and the publish choice', () => {
  assert.deepEqual(K.operationsOf(manifest()).map((o) => o.key), ['app', 'sitemap', 'attach', 'role', 'setting', 'member/app', 'member/sitemap', 'member/page/0', 'publish']);
  assert.deepEqual(K.operationsOf(manifest({ publish: false, solution: { id: id(5), uniqueName: 'Default', system: true } })).map((o) => o.key), ['app', 'sitemap', 'attach', 'role', 'setting']);
});

test('descriptors: each healthy request is authorized, and each perturbation of it is not', () => {
  const m = manifest();
  for (const { key } of K.operationsOf(m)) {
    const b = BIND[K.familyOf(key)] || {};
    const ok = healthy(m, key, b);
    K.authorizeOutgoing(m, key, b, ok);
    K.authorizeOutgoing(m, key, b, { ...ok, options: undefined, ...(key === 'sitemap' ? { options: ok.options } : {}) });
    const { body } = ok;
    const headers = (ok.options && ok.options.headers) || {};
    const variants = {
      method: { ...ok, method: ok.method === 'POST' ? 'PUT' : 'POST' },
      origin: { ...ok, url: ok.url.replace('contoso', 'fabrikam') },
      version: { ...ok, url: ok.url.replace('v9.0', 'v9.2') },
      query: { ...ok, url: `${ok.url}${ok.url.includes('?') ? '&' : '?'}$top=1` },
      'added header': { ...ok, options: { headers: { ...headers, 'If-Match': '*' } } },
      'added option': { ...ok, options: { ...ok.options, timeout: 1 } },
      'added field': { ...ok, body: { ...body, extra: 1 } },
      'missing field': { ...ok, body: Object.fromEntries(Object.entries(body).slice(1)) },
      'a text body': { ...ok, body: JSON.stringify(body) },
      ...(key === 'sitemap' ? { 'missing header': { ...ok, options: {} }, 'twice header': { ...ok, options: { headers: { ...headers, prefer: 'return=representation' } } } } : {}),
    };
    for (const [k, v] of Object.entries(variants)) assert.throws(() => K.authorizeOutgoing(m, key, b, v), C.Stop, `${key}: ${k} is not authorized`);
  }
});

test('descriptors: business values compare exactly; ids fold case only where they are ids', () => {
  const m = manifest();
  const app = healthy(m, 'app', {});
  const { body } = app;
  K.authorizeOutgoing(m, 'app', {}, { ...app, body: { ...body, appmoduleid: id(1).toUpperCase() } });
  K.authorizeOutgoing(m, 'app', {}, { ...app, body: { ...body, description: null } });
  for (const bad of [{ clienttype: '4' }, { name: 'account metrics' }, { uniquename: 'ACCOUNT_METRICS_D6B69259' }, { appmoduleid: id(4) }, { description: 'x' }]) {
    assert.throws(() => K.authorizeOutgoing(m, 'app', {}, { ...app, body: { ...body, ...bad } }), C.Stop, JSON.stringify(bad));
  }
  const nav = healthy(m, 'sitemap', {});
  const nb = nav.body;
  K.authorizeOutgoing(m, 'sitemap', {}, { ...nav, body: { ...nb, sitemapxml: nb.sitemapxml.replace(/"/g, "'") } });
  assert.throws(() => K.authorizeOutgoing(m, 'sitemap', {}, { ...nav, body: { ...nb, sitemapname: 'other' } }), C.Stop, 'the navigation\'s name');
  // A navigation that is not the recorded one is a conflict the caller records, not an ordinary refusal.
  assert.throws(() => K.authorizeOutgoing(m, 'sitemap', {}, { ...nav, body: { ...nb, sitemapxml: nb.sitemapxml.replace('Overview', 'Other') } }), (e) => e instanceof C.Stop && e.navigation === true);
  const att = healthy(m, 'attach', {});
  const ab = att.body;
  assert.throws(() => K.authorizeOutgoing(m, 'attach', {}, { ...att, body: { ...ab, Components: ab.Components.slice().reverse() } }), C.Stop, 'component order');
  const role = healthy(m, 'role', BIND.role);
  assert.throws(() => K.authorizeOutgoing(m, 'role', BIND.role, { ...role, body: { '@odata.id': `${SERVICE}/roles(${id(8)})` } }), C.Stop, 'another role');
  assert.throws(() => K.authorizeOutgoing(m, 'role', {}, role), C.Stop, 'an unbound role');
  const set = healthy(m, 'setting', BIND.setting);
  assert.throws(() => K.authorizeOutgoing(m, 'setting', BIND.setting, { ...set, body: { ...set.body, value: 2 } }), C.Stop, '2 is not "2"');
  const patch = { definitionId: id(7), method: 'PATCH', rowId: id(10) };
  K.authorizeOutgoing(m, 'setting', patch, healthy(m, 'setting', patch));
  assert.throws(() => K.authorizeOutgoing(m, 'setting', patch, set), C.Stop, 'a POST where a PATCH is bound');
  assert.throws(() => K.buildRecoveryRequest(m, 'setting', { definitionId: id(7), method: 'PATCH' }), C.Stop, 'a PATCH with no row');
});

test('descriptors: only the SDK\'s own rollback of this attempt is authorized', () => {
  const m = manifest();
  const del = { method: 'DELETE', url: `${SERVICE}/appmodules(${id(1)})`, options: {} };
  assert.deepEqual(K.authorizeRollback(m, del).targets, ['app']);
  assert.throws(() => K.authorizeRollback(m, { ...del, options: { headers: { 'If-Match': '*' } } }), C.Stop, 'a DELETE the SDK does not condition');
  assert.throws(() => K.authorizeRollback(m, { ...del, url: `${SERVICE}/appmodules(${id(4)})` }), C.Stop);
  assert.throws(() => K.authorizeRollback(m, { ...del, url: `${SERVICE}/sitemaps(${id(2)})` }), C.Stop);
  const b = `batch_${id(20)}`; const c = `changeset_${id(21)}`;
  const part = (n, t, x) => `--${c}\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\nContent-ID: ${n}\r\n\r\nDELETE ${SERVICE}${t} HTTP/1.1\r\n${x}\r\n`;
  const body = `--${b}\r\nContent-Type: multipart/mixed;boundary=${c}\r\n\r\n${part(1, `/appmodules(${id(1)})`, '')}${part(2, `/sitemaps(${id(2)})`, 'If-Match: W/"2001"\r\n')}--${c}--\r\n--${b}--\r\n`;
  const batch = { method: 'POST', url: `${SERVICE}/$batch`, options: { headers: { 'Content-Type': `multipart/mixed;boundary=${b}` } }, body };
  assert.deepEqual(K.authorizeRollback(m, batch, { etag: 'W/"2001"' }).targets, ['app', 'sitemap']);
  assert.throws(() => K.authorizeRollback(m, batch, { etag: 'W/"2002"' }), C.Stop, 'a newly read token');
  assert.throws(() => K.authorizeRollback(m, batch, {}), C.Stop, 'no token bound');
  assert.throws(() => K.authorizeRollback(m, { ...batch, body: body.replace('Content-ID: 2', 'Content-ID: 3') }, { etag: 'W/"2001"' }), C.Stop);
  assert.throws(() => K.authorizeRollback(m, { ...batch, body: body.replace(`sitemaps(${id(2)})`, `sitemaps(${id(4)})`) }, { etag: 'W/"2001"' }), C.Stop);
});

test('descriptors: answers settle only on their proved shapes', () => {
  const m = manifest();
  const clean = { sends: 1, earlierAmbiguous: false };
  const ent = (set, x) => ({ 'OData-EntityId': `${SERVICE}/${set}(${x})` });
  const s = (key, a, b = {}) => K.settleAnswer(m, key, b, a);
  assert.equal(s('app', { status: 204, headers: ent('appmodules', id(1)), body: '', ...clean }).disposition, 'A');
  assert.equal(s('app', { status: 204, headers: ent('appmodules', id(4)), body: '', ...clean }).disposition, 'U', 'another app named');
  assert.equal(s('app', { status: 204, headers: {}, body: '', ...clean }).disposition, 'U', 'no identity');
  assert.equal(s('app', { status: 200, headers: { 'Content-Type': 'text/html' }, body: '<html>ok</html>', ...clean }).disposition, 'U', 'an HTML success page');
  assert.deepEqual(s('sitemap', { status: 201, headers: {}, body: JSON.stringify({ sitemapid: id(2), '@odata.etag': 'W/"2001"' }), ...clean }), { disposition: 'A', facts: { etag: 'W/"2001"' } });
  assert.equal(s('sitemap', { status: 201, headers: {}, body: JSON.stringify({ sitemapid: id(4) }), ...clean }).disposition, 'U');
  assert.equal(s('member/app', { status: 200, headers: {}, body: JSON.stringify({ id: id(30) }), ...clean }).disposition, 'A');
  assert.equal(s('member/app', { status: 200, headers: {}, body: '{}', ...clean }).disposition, 'U');
  assert.deepEqual(s('setting', { status: 204, headers: ent('appsettings', id(10)), body: '', ...clean }, BIND.setting), { disposition: 'A', facts: { rowId: id(10) } });
  assert.equal(s('setting', { status: 204, headers: ent('appsettings', id(11)), body: '', ...clean }, { ...BIND.setting, method: 'PATCH', rowId: id(10) }).disposition, 'U');
  const env = JSON.stringify({ error: { code: '0x80040220', message: 'denied' } });
  assert.deepEqual(s('role', { status: 403, headers: {}, body: env, ...clean }, BIND.role), { disposition: 'W', refusal: { code: '0x80040220', message: 'denied' } });
  for (const [why, a] of Object.entries({
    'uncoded': { status: 403, body: JSON.stringify({ error: { message: 'denied' } }), ...clean },
    'two envelopes': { status: 403, body: JSON.stringify({ error: { code: 'a', message: 'b' }, Error: { code: 'a', message: 'b' } }), ...clean },
    'ambiguous history': { status: 403, body: env, sends: 2, earlierAmbiguous: true },
    '500': { status: 500, body: env, ...clean },
    '503': { status: 503, body: env, ...clean },
    'plain 429': { status: 429, body: env, ...clean },
    'lost': { lost: true },
  })) assert.equal(s('role', { headers: {}, ...a }, BIND.role).disposition, 'U', why);
  assert.equal(s('role', { status: 429, headers: {}, body: env, ...clean, serviceProtection: true, askedMs: 5000 }, BIND.role).disposition, 'W');
  assert.equal(s('role', { notSent: true }, BIND.role).disposition, 'N');
});

test('descriptors: a rollback answer proves removal only part by part', () => {
  const m = manifest();
  const b = `batchresponse_${id(22)}`; const c = `changesetresponse_${id(23)}`;
  const part = (n, status = '204 No Content') => `--${c}\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\nContent-ID: ${n}\r\n\r\nHTTP/1.1 ${status}\r\nOData-Version: 4.0\r\n\r\n\r\n`;
  const answer = (parts) => ({ status: 200, headers: { 'Content-Type': `multipart/mixed; boundary=${b}` }, body: `--${b}\r\nContent-Type: multipart/mixed; boundary=${c}\r\n\r\n${parts}--${c}--\r\n--${b}--\r\n` });
  const batch = { kind: 'batch' };
  assert.deepEqual(K.settleRollback(m, batch, answer(part(1) + part(2))), { disposition: 'A', removed: ['app', 'sitemap'] });
  for (const [why, a] of Object.entries({
    'one part': answer(part(1)), 'a part failed': answer(part(1) + part(2, '412 Precondition Failed')), 'ids swapped': answer(part(2) + part(1)),
    'an id twice': answer(part(1) + part(1)), 'cut short': { ...answer(part(1) + part(2)), body: answer(part(1) + part(2)).body.slice(0, -12) },
    'not multipart': { status: 200, headers: { 'Content-Type': 'application/json' }, body: '{}' }, lost: { lost: true },
  })) assert.equal(K.settleRollback(m, batch, a).disposition, 'U', why);
  assert.deepEqual(K.settleRollback(m, { kind: 'delete' }, { status: 204, headers: {}, body: '' }), { disposition: 'A', removed: ['app'] });
  assert.equal(K.settleRollback(m, { kind: 'delete' }, { status: 500, headers: {}, body: '' }).disposition, 'U');
  assert.equal(K.settleRollback(m, { kind: 'delete' }, { notSent: true }).disposition, 'N');
});

// ---- the journal ----------------------------------------------------------------------------------------------------------------------
const journal = (...lines) => [{ kind: 'open', manifest: manifest() }, ...lines].map((l, i) => ({ seq: i + 1, ...l }));
const ann = (key) => ({ kind: 'announce', key });
const ack = (key, extra = {}) => ({ kind: 'settle', key, disposition: 'A', ...extra });
const bind = (key, facts) => ({ kind: 'bind', key, facts });
// The bindings exactly as the SDK's lookups make them (create-resume.js lookupLine): the role with its root role (null for none), the setting's
// definition and then its method - a POST, or a PATCH of the app's row with the text it held.
const ROLE_BIND = bind('role', { roleId: id(6), roleRoot: id(6) });
const SETTING_BINDS = [bind('setting', { definitionId: id(7) }), bind('setting', { method: 'POST' })];
const PATCH_BINDS = (preimage = '1') => [bind('setting', { definitionId: id(7) }), bind('setting', { rowId: id(10), method: 'PATCH', preimage })];
const PREFIX = {
  app: [ack('app')],
  sitemap: [ann('sitemap'), ack('sitemap', { facts: { etag: 'W/"2001"' } })],
  attach: [ann('attach'), ack('attach')],
  role: [ROLE_BIND, ann('role'), ack('role')],
  setting: [...SETTING_BINDS, ann('setting'), ack('setting', { facts: { rowId: id(10) } })],
  'member/app': [ann('member/app'), ack('member/app')],
  'member/sitemap': [ann('member/sitemap'), ack('member/sitemap')],
  'member/page/0': [ann('member/page/0'), ack('member/page/0')],
  publish: [ann('publish'), ack('publish')],
};
const ORDER = Object.keys(PREFIX);
const through = (n) => ORDER.slice(0, n).flatMap((k) => PREFIX[k]);
const allEqual = (extra = {}) => ({ ...Object.fromEntries(ORDER.map((k) => [k, { state: 'equal' }])), ...extra });
const absentFrom = (n, extra = {}) => ({ ...Object.fromEntries(ORDER.map((k, i) => [k, { state: i < n ? 'equal' : 'absent' }])), solution: { state: 'equal' }, ...extra });

test('fold: each legal prefix folds, and its next operation is the next in order', () => {
  for (let n = 0; n <= ORDER.length; n += 1) {
    const s = R.fold(journal(...through(n)));
    assert.equal(s.next, ORDER[n] || null, `after ${n}`);
    assert.equal(s.pending, n === 0 ? 'app' : null, 'the open line makes the app pending');
    if (n < ORDER.length) assert.equal(R.fold(journal(...through(n), ...PREFIX[ORDER[n]].slice(0, -1))).pending, ORDER[n]);
  }
});

test('fold: a journal no legal run could have written is refused', () => {
  const base = journal(...through(3));
  const cases = {
    'a gap': base.map((l, i) => (i === 2 ? { ...l, seq: 9 } : l)),
    'opened twice': journal({ kind: 'open', manifest: manifest() }),
    'an unknown kind': journal({ kind: 'guess', key: 'app' }),
    'an unknown field': journal({ ...ann('app'), extra: 1 }),
    'a missing field': journal({ kind: 'announce' }),
    'the app announced': journal(ann('app')),
    'out of order': journal(ack('app'), ann('attach')),
    'two pending': journal(ann('sitemap')),
    'settled twice': journal(ack('app'), ack('app')),
    'settled unannounced': journal(ack('app'), ack('sitemap')),
    'settled as U': journal({ kind: 'settle', key: 'app', disposition: 'U' }),
    'W on a required op': journal({ kind: 'settle', key: 'app', disposition: 'W', refusal: {}, warning: 'x' }),
    'a conflict while the app is pending': journal({ kind: 'conflict', key: 'app', why: 'x' }),
    'a conflict out of order': journal(ack('app'), { kind: 'conflict', key: 'attach', why: 'x' }),
    'a line after a conflict': journal(ack('app'), { kind: 'conflict', key: 'sitemap', why: 'x' }, ann('sitemap')),
    'facts on F': journal(...through(4), { kind: 'outcome', key: 'setting', disposition: 'F', warning: 'x', facts: { rowId: id(10) } }),
    'an unknown navigation profile': [{ seq: 1, kind: 'open', manifest: manifest({ sitemap: { ...manifest().sitemap, profile: 'genpage-nav-0' } }) }],
    'no page type in a custom solution': [{ seq: 1, kind: 'open', manifest: manifest({ pages: [{ id: id(9), type: null }] }) }],
    'a title per page missing': [{ seq: 1, kind: 'open', manifest: manifest({ report: { ...manifest().report, titles: [] } }) }],
    'L without provenance': journal(...through(3), ROLE_BIND, ann('role'), { kind: 'settle', key: 'role', disposition: 'L', warning: K.warningOf('role', 'x') }),
    'F on publish': journal(...through(8), { kind: 'outcome', key: 'publish', disposition: 'F', warning: 'x' }),
    'K with a warning': journal(...through(4), { kind: 'outcome', key: 'setting', disposition: 'K', warning: 'x' }),
    'role announced unbound': journal(...through(3), ann('role')),
    'a fact rebound': journal(...through(3), ROLE_BIND, bind('role', { roleId: id(8), roleRoot: id(8) })),
    'a foreign fact': journal(...through(3), bind('role', { rowId: id(6) })),
    'a not-an-op key': journal({ kind: 'announce', key: 'rollback' }),
    'a bad manifest': [{ seq: 1, kind: 'open', manifest: { ...manifest(), extra: 1 } }],
    'an upper-case manifest id': [{ seq: 1, kind: 'open', manifest: manifest({ views: [id(3).toUpperCase()] }) }],
    'a rollback around an acknowledged sitemap': journal(...through(2), { kind: 'rollback-announce', rollback: 'delete' }),
    'a rollback of an unknown kind': journal(ack('app'), ann('sitemap'), { kind: 'rollback-announce', rollback: 'purge' }),
    'a second rollback after N': journal(ack('app'), ann('sitemap'), { kind: 'rollback-announce', rollback: 'delete' }, { kind: 'rollback-settle', disposition: 'N' }, { kind: 'rollback-announce', rollback: 'delete' }),
    'rollback settled U': journal(ack('app'), ann('sitemap'), { kind: 'rollback-announce', rollback: 'delete' }, { kind: 'rollback-settle', disposition: 'U' }),
    'a forward write inside a rollback': journal(ack('app'), ann('sitemap'), { kind: 'rollback-announce', rollback: 'delete' }, ack('sitemap')),
    'next attempt after rollback N': journal(ack('app'), ann('sitemap'), { kind: 'rollback-announce', rollback: 'delete' }, { kind: 'rollback-settle', disposition: 'N' }, { kind: 'next-attempt', attempt: 2 }),
    'next attempt after rollback U': journal(ack('app'), ann('sitemap'), { kind: 'rollback-announce', rollback: 'delete' }, { kind: 'next-attempt', attempt: 2 }),
    'next attempt with an unresolved sitemap': journal(ack('app'), ann('sitemap'), { kind: 'rollback-announce', rollback: 'delete' }, { kind: 'rollback-settle', disposition: 'A' }, { kind: 'next-attempt', attempt: 2 }),
    'a skipped attempt': journal(...through(2), ann('attach'), { kind: 'rollback-announce', rollback: 'batch' }, { kind: 'rollback-settle', disposition: 'A' }, { kind: 'next-attempt', attempt: 3 }),
    'next attempt without a rollback': journal({ kind: 'next-attempt', attempt: 2 }),
  };
  for (const [why, lines] of Object.entries(cases)) assert.throws(() => R.fold(lines), C.Stop, why);
});

test('fold: a closed rollback starts the next attempt with the same ids; page memberships carry across', () => {
  const refusedNav = [ack('app'), ann('sitemap'), { kind: 'settle', key: 'sitemap', disposition: 'N', provenance: 'refused' }, { kind: 'rollback-announce', rollback: 'delete' }, { kind: 'rollback-settle', disposition: 'A' }];
  let s = R.fold(journal(...refusedNav));
  assert.deepEqual(s.rollback.unresolved, []);
  assert.deepEqual(R.decide(s, { app: { state: 'absent' }, sitemap: { state: 'absent' }, solution: { state: 'equal' } }), { action: 'next-attempt', attempt: 2 });
  assert.equal(R.decide(s, { app: { state: 'equal' }, sitemap: { state: 'absent' } }).action, 'stop', 'the removed app is still there');
  s = R.fold(journal(...refusedNav, { kind: 'next-attempt', attempt: 2 }));
  assert.equal(s.attempt, 2); assert.equal(s.next, 'app'); assert.equal(s.ops.size, 0); assert.equal(s.pending, 'app', 'the next attempt begins with its app pending');
  assert.throws(() => R.fold(journal(...refusedNav, { kind: 'next-attempt', attempt: 2 }, ann('app'))), C.Stop, 'and never announces it');
  const batchAround = [ack('app'), ...PREFIX.sitemap, ann('attach'), { kind: 'rollback-announce', rollback: 'batch' }, { kind: 'rollback-settle', disposition: 'A' }];
  assert.deepEqual(R.fold(journal(...batchAround)).rollback.unresolved, [], 'the change set removes app and navigation, the attachment with the app');
  const pageThenRolledBack = journal(...through(7), ...PREFIX['member/page/0']);
  assert.equal(R.fold(pageThenRolledBack).pageMembers.get('member/page/0').disposition, 'A');
});

test('decide: every disposition against every observation', () => {
  const obsStates = ['equal', 'absent', 'preimage', 'hidden', 'stop'];
  // The legal outcomes: which (disposition, observation) pairs carry on and which stop, for one operation in the middle of the create.
  const carriesOn = {
    A: ['equal'], U: ['equal'], W: ['absent'], F: ['absent'], L: ['absent'], K: ['equal'], N: ['absent', 'preimage'],
  };
  const lineFor = {
    A: [...PREFIX.setting], U: [...SETTING_BINDS, ann('setting')],
    W: [...SETTING_BINDS, ann('setting'), { kind: 'settle', key: 'setting', disposition: 'W', refusal: { code: 'c', message: 'm' }, warning: K.warningOf('setting', 'm') }],
    F: [{ kind: 'outcome', key: 'setting', disposition: 'F', warning: K.SETTING_ABSENT }], L: [{ kind: 'outcome', key: 'setting', disposition: 'L', warning: K.warningOf('setting', 'HTTP 500') }],
    K: [SETTING_BINDS[0], { kind: 'outcome', key: 'setting', disposition: 'K', warning: null, facts: { rowId: id(10) } }], N: [],
  };
  for (const [d, lines] of Object.entries(lineFor)) {
    const s = R.fold(journal(...through(4), ...lines));
    for (const st of obsStates) {
      const r = R.decide(s, absentFrom(4, { setting: st === 'stop' ? { state: 'stop', why: 'unreadable' } : { state: st } }));
      const expect = carriesOn[d].includes(st) ? (d === 'N' ? 'resume' : 'resume') : 'stop';
      assert.equal(r.action, expect, `${d} observed ${st}`);
      if (expect === 'resume') assert.equal(r.from, d === 'N' ? 'setting' : 'member/app', `${d} observed ${st}`);
      if (r.action === 'stop') assert.equal(r.key, 'setting');
    }
  }
});

test('decide: retire only when the whole prefix is proved; U never replays on absence', () => {
  assert.deepEqual(R.decide(R.fold(journal(...through(9))), allEqual()), { action: 'retire', adopt: [], warnings: [] });
  const pendingApp = R.fold(journal());
  assert.equal(R.decide(pendingApp, absentFrom(0)).action, 'stop', 'an announced app that is absent is not resent');
  assert.deepEqual(R.decide(pendingApp, absentFrom(1)), { action: 'resume', from: 'sitemap', adopt: [{ key: 'app', facts: {} }], warnings: [] });
  assert.equal(R.decide(R.fold(journal(...through(2))), absentFrom(1)).action, 'stop', 'an acknowledged navigation that is gone');
  assert.equal(R.decide(R.fold(journal(...through(2))), absentFrom(2, { publish: { state: 'equal' } })).action, 'stop', 'a later effect that was never sent');
  const pageAlready = R.decide(R.fold(journal(...through(6))), absentFrom(6, { 'member/page/0': { state: 'equal' } }));
  assert.deepEqual(pageAlready.adopt, [{ key: 'member/page/0', facts: {}, provenance: 'observed' }]);
  assert.equal(pageAlready.from, 'member/sitemap');
  assert.equal(R.decide(R.fold(journal(...through(6))), absentFrom(6, { 'member/page/0': { state: 'stop', why: 'x' } })).action, 'stop');
});

test('decide: a hidden role is read by the layer the rerun read, never by the publish choice', () => {
  const layer = (l) => ({ app: { state: 'equal', layer: l }, role: { state: 'hidden' } });
  for (const publish of [true, false]) {
    const fold = (lines) => R.fold([{ seq: 1, kind: 'open', manifest: manifest({ publish }) }, ...lines.map((l, i) => ({ seq: i + 2, ...l }))]);
    const acked = fold(through(4));
    assert.equal(R.decide(acked, absentFrom(4, layer('draft'))).action, 'resume', `an acknowledged role on a draft (publish ${publish})`);
    assert.equal(R.decide(acked, absentFrom(4, layer('published'))).action, 'stop', `a published app shows its association (publish ${publish})`);
    assert.equal(R.decide(acked, absentFrom(4, { role: { state: 'hidden' } })).action, 'stop', 'no layer read');
    const uncertain = fold([...through(3), ROLE_BIND, ann('role')]);
    assert.equal(R.decide(uncertain, absentFrom(4, layer('draft'))).action, 'stop', 'an uncertain role write is never proved by a hidden read');
    const found = fold([...through(3), { kind: 'outcome', key: 'role', disposition: 'F', warning: K.ROLE_ABSENT }]);
    assert.deepEqual(R.decide(found, absentFrom(4, layer('draft'))), { action: 'resume', from: 'setting', adopt: [], warnings: [K.ROLE_ABSENT] });
    assert.equal(R.decide(fold(through(3)), absentFrom(3, layer('draft'))).from, 'role', 'a role never sent, on a draft');
    assert.equal(R.decide(fold(through(3)), absentFrom(3, layer('published'))).action, 'stop');
  }
});

test('decide: a recorded conflict stops, and a resume that adds to the solution needs it as the create found it', () => {
  const conflict = R.fold(journal(ack('app'), { kind: 'conflict', key: 'sitemap', why: 'the navigation is not the recorded one' }));
  assert.deepEqual(R.decide(conflict, absentFrom(1)), { action: 'stop', key: 'sitemap', why: 'the navigation is not the recorded one' });
  assert.deepEqual(R.decide(R.fold(journal(...through(4))), absentFrom(4, { solution: { state: 'stop', why: 'it is managed now' } })), { action: 'stop', key: 'solution', why: 'it is managed now' });
  assert.deepEqual(R.decide(R.fold(journal(...through(8))), absentFrom(8, { solution: { state: 'stop', why: 'x' } })), { action: 'stop', key: 'solution', why: 'x' }, 'the solution is held before every resume, the last one included');
  const system = manifest({ publish: false, solution: { id: id(5), uniqueName: 'Default', system: true }, pages: [{ id: id(9), type: null }] });
  const sys = R.fold([{ seq: 1, kind: 'open', manifest: system }]);
  assert.equal(R.decide(sys, { app: { state: 'absent' }, sitemap: { state: 'absent' } }).action, 'stop', 'an app pending from the open line that is absent is not resent');
});

test('decide: a rollback whose outcome is not proved stops', () => {
  const s = R.fold(journal(ack('app'), ann('sitemap'), { kind: 'rollback-announce', rollback: 'delete' }));
  assert.equal(R.decide(s, absentFrom(0)).action, 'stop');
  const n = R.fold(journal(ack('app'), ann('sitemap'), { kind: 'settle', key: 'sitemap', disposition: 'N', provenance: 'refused' }, { kind: 'rollback-announce', rollback: 'delete' }, { kind: 'rollback-settle', disposition: 'N' }));
  assert.deepEqual(R.decide(n, absentFrom(1)), { action: 'resume', from: 'sitemap', adopt: [], warnings: [] }, 'a refused rollback leaves the app; the refused navigation is sent again within the attempt');
  assert.equal(n.next, 'sitemap', 'an operation settled N is still the next to send');
  const resent = R.fold(journal(ack('app'), ann('sitemap'), { kind: 'settle', key: 'sitemap', disposition: 'N', provenance: 'refused' }, { kind: 'rollback-announce', rollback: 'delete' }, { kind: 'rollback-settle', disposition: 'N' }, ...PREFIX.sitemap));
  assert.equal(resent.next, 'attach', 'and its resend is announced and settled again');
  const unsent = [...through(4), ...SETTING_BINDS, ann('setting'), { kind: 'settle', key: 'setting', disposition: 'N', provenance: 'unsent' }];
  assert.equal(R.fold(journal(...unsent, ann('setting'), ack('setting', { facts: { rowId: id(10) } }))).next, 'member/app', 'a setting proved unsent is sent again');
});

// A settle line's provenance says how its producer proved it (create-resume.js settleLine): N 'refused' (a required write) or 'unsent', A and
// W none; no write settles as L. A corroboration has none, or 'observed' for a page membership already present at the next operation.
test('fold: a settle or corroboration carries only the provenance its producer writes', () => {
  const navSettled = (extra) => journal(ack('app'), ann('sitemap'), { kind: 'settle', key: 'sitemap', ...extra });
  const roleSettled = (extra) => journal(...through(3), ROLE_BIND, ann('role'), { kind: 'settle', key: 'role', ...extra });
  const pageNext = (extra) => journal(...through(7), { kind: 'corroborate', key: 'member/page/0', facts: {}, ...extra });
  const refused = {
    'N with none': navSettled({ disposition: 'N' }),
    'N observed': navSettled({ disposition: 'N', provenance: 'observed' }),
    'N of another letter case': navSettled({ disposition: 'N', provenance: 'Refused' }),
    'N as a number': navSettled({ disposition: 'N', provenance: 1 }),
    'N as null': navSettled({ disposition: 'N', provenance: null }),
    'N as a list': navSettled({ disposition: 'N', provenance: ['refused'] }),
    'L refused': roleSettled({ disposition: 'L', warning: 'x', provenance: 'refused' }),
    'A refused': journal({ kind: 'settle', key: 'app', disposition: 'A', provenance: 'refused' }),
    'A unsent': navSettled({ disposition: 'A', provenance: 'unsent', facts: { etag: 'W/"1"' } }),
    'W unsent': roleSettled({ disposition: 'W', refusal: { code: 'c', message: 'm' }, warning: 'x', provenance: 'unsent' }),
    'a corroboration refused': journal({ kind: 'corroborate', key: 'app', facts: {}, provenance: 'refused' }),
    'a corroboration as null': journal({ kind: 'corroborate', key: 'app', facts: {}, provenance: null }),
    'a pending app corroborated as observed': journal({ kind: 'corroborate', key: 'app', facts: {}, provenance: 'observed' }),
    'a page that is not next, as observed': journal(...through(5), { kind: 'corroborate', key: 'member/page/0', facts: {}, provenance: 'observed' }),
    'a pending page, as observed': journal(...through(7), ann('member/page/0'), { kind: 'corroborate', key: 'member/page/0', facts: {}, provenance: 'observed' }),
    // No write settles as L (a lookup that failed is an outcome), and only a required write's refusal is N refused (an optional one's is W).
    'L unsent': roleSettled({ disposition: 'L', warning: K.warningOf('role', 'x'), provenance: 'unsent' }),
    'an optional write refused as N': roleSettled({ disposition: 'N', provenance: 'refused' }),
  };
  for (const [why, lines] of Object.entries(refused)) assert.throws(() => R.fold(lines), C.Stop, why);
  for (const [why, lines] of Object.entries({
    'N refused': navSettled({ disposition: 'N', provenance: 'refused' }),
    'N unsent': navSettled({ disposition: 'N', provenance: 'unsent' }),
    'an optional write unsent': roleSettled({ disposition: 'N', provenance: 'unsent' }),
    'A with none': navSettled({ disposition: 'A', facts: { etag: 'W/"1"' } }),
    'W with none': roleSettled({ disposition: 'W', refusal: { code: 'c', message: 'm' }, warning: K.warningOf('role', 'm') }),
    'a pending app corroborated': journal({ kind: 'corroborate', key: 'app', facts: {} }),
    'the next page, as observed': pageNext({ provenance: 'observed' }),
  })) assert.doesNotThrow(() => R.fold(lines), why);
});

// ---- the producer grammar -------------------------------------------------------------------------------------------------------------
// Every line shape a producer writes (the ledger, scripts/host/app-create-ledger.js, and create-resume.js lookupLine / settleLine /
// resumeCreate), each at the step that writes it. Each row folds; each change of one of its fields, below, is refused unless it is listed in
// ACCEPTED as the shape of another row or another value the same producer writes. A row's manifest leaves are the open line's own check
// (checkManifest above) and the inventory's.
const REFUSAL = { code: '0x80040216', message: 'The request was refused.' };
const rolledBackNav = [ack('app'), ann('sitemap'), { kind: 'settle', key: 'sitemap', disposition: 'N', provenance: 'refused' }];
const GRAMMAR = {
  'open': [[], { kind: 'open', manifest: manifest() }],
  'announce': [through(1), ann('sitemap')],
  'settle A': [[...through(2), ann('attach')], ack('attach')],
  'settle A etag': [[ack('app'), ann('sitemap')], ack('sitemap', { facts: { etag: 'W/"2001"' } })],
  'settle A row of a POST': [[...through(4), ...SETTING_BINDS, ann('setting')], ack('setting', { facts: { rowId: id(10) } })],
  'settle A row of a PATCH': [[...through(4), ...PATCH_BINDS(), ann('setting')], ack('setting', { facts: { rowId: id(10) } })],
  'settle W': [[...through(3), ROLE_BIND, ann('role')], { kind: 'settle', key: 'role', disposition: 'W', refusal: { ...REFUSAL }, warning: K.warningOf('role', REFUSAL.message) }],
  'settle N refused': [[ack('app'), ann('sitemap')], { kind: 'settle', key: 'sitemap', disposition: 'N', provenance: 'refused' }],
  'settle N unsent': [[...through(3), ROLE_BIND, ann('role')], { kind: 'settle', key: 'role', disposition: 'N', provenance: 'unsent' }],
  'bind role': [through(3), ROLE_BIND],
  'bind role without a root': [through(3), bind('role', { roleId: id(6), roleRoot: null })],
  'bind setting definition': [through(4), SETTING_BINDS[0]],
  'bind setting POST': [[...through(4), SETTING_BINDS[0]], SETTING_BINDS[1]],
  'bind setting PATCH': [[...through(4), SETTING_BINDS[0]], PATCH_BINDS()[1]],
  'outcome F role': [through(3), { kind: 'outcome', key: 'role', disposition: 'F', warning: K.ROLE_ABSENT }],
  'outcome F setting': [through(4), { kind: 'outcome', key: 'setting', disposition: 'F', warning: K.SETTING_ABSENT }],
  'outcome L role': [through(3), { kind: 'outcome', key: 'role', disposition: 'L', warning: K.warningOf('role', 'HTTP 500') }],
  'outcome L setting definition': [through(4), { kind: 'outcome', key: 'setting', disposition: 'L', warning: K.warningOf('setting', 'HTTP 500') }],
  'outcome L setting row': [[...through(4), SETTING_BINDS[0]], { kind: 'outcome', key: 'setting', disposition: 'L', warning: K.warningOf('setting', 'HTTP 500') }],
  'outcome K': [[...through(4), SETTING_BINDS[0]], { kind: 'outcome', key: 'setting', disposition: 'K', warning: null, facts: { rowId: id(10) } }],
  'conflict': [[ack('app')], { kind: 'conflict', key: 'sitemap', why: 'its navigation is not the navigation this create recorded' }],
  'corroborate pending': [[ack('app'), ann('sitemap')], { kind: 'corroborate', key: 'sitemap', facts: {} }],
  'corroborate pending POST': [[...through(4), ...SETTING_BINDS, ann('setting')], { kind: 'corroborate', key: 'setting', facts: { rowId: id(10) } }],
  'corroborate keyless POST': [[...through(4), ...SETTING_BINDS, ann('setting'), ack('setting')], { kind: 'corroborate', key: 'setting', facts: { rowId: id(10) } }],
  'corroborate observed page': [through(7), { kind: 'corroborate', key: 'member/page/0', facts: {}, provenance: 'observed' }],
  'rollback-announce delete': [rolledBackNav, { kind: 'rollback-announce', rollback: 'delete' }],
  'rollback-announce batch': [[...through(2), ann('attach'), { kind: 'settle', key: 'attach', disposition: 'N', provenance: 'refused' }], { kind: 'rollback-announce', rollback: 'batch' }],
  'rollback-settle A': [[...rolledBackNav, { kind: 'rollback-announce', rollback: 'delete' }], { kind: 'rollback-settle', disposition: 'A' }],
  'rollback-settle N': [[...rolledBackNav, { kind: 'rollback-announce', rollback: 'delete' }], { kind: 'rollback-settle', disposition: 'N' }],
  'next-attempt': [[...rolledBackNav, { kind: 'rollback-announce', rollback: 'delete' }, { kind: 'rollback-settle', disposition: 'A' }], { kind: 'next-attempt', attempt: 2 }],
};
// The changes of one field that leave a line some producer writes: the row they become, or why the value is another legal one.
const ACCEPTED = {
  'settle A etag /facts remove': 'settle A (an answer without an ETag)',
  'settle A row of a POST /facts remove': 'settle A (a POST answered without its row)',
  'settle A row of a PATCH /facts remove': 'settle A (a PATCH answered without its row)',
  'settle W /refusal/code substitute': 'another code the platform refused with',
  'bind role /facts/roleRoot null': 'bind role without a root',
  'bind setting PATCH /facts/preimage substitute': 'another text the row held',
  'conflict /why substitute': 'another reason the navigation differed',
};
const GUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// One field changed one way: removed, null, retyped, wrapped in a list, its value malformed (a GUID, an ETag or an enumerated word made
// another word; a number the next one), a GUID in upper case, or a field added beside it.
function* fieldChanges(line) {
  const walk = function* (value, p) {
    const isObj = value !== null && typeof value === 'object' && !Array.isArray(value);
    if (p.length) {
      yield [p, 'remove'];
      if (value !== null) yield [p, 'null'];
      yield [p, 'wrap'];
      if (!isObj) {
        yield [p, 'retype'];
        yield [p, 'substitute'];
        if (typeof value === 'string' && GUID_SHAPE.test(value)) yield [p, 'case'];
      }
    }
    if (isObj) {
      yield [p, 'add'];
      // The manifest's own leaves are checkManifest's: the open line is changed only as a whole.
      if (p[0] !== 'manifest') for (const k of Object.keys(value)) yield* walk(value[k], [...p, k]);
    }
  };
  yield* walk(line, []);
}
function changed(line, p, op) {
  const out = JSON.parse(JSON.stringify(line));
  if (!p.length) return { ...out, extra: 1 };
  const parent = p.slice(0, -1).reduce((o, k) => o[k], out);
  const k = p[p.length - 1];
  const v = parent[k];
  if (op === 'remove') delete parent[k];
  else if (op === 'null') parent[k] = null;
  else if (op === 'wrap') parent[k] = [v];
  else if (op === 'retype') parent[k] = typeof v === 'number' ? String(v) : v === null ? 0 : 7;
  else if (op === 'substitute') parent[k] = typeof v === 'number' ? v + 1 : v === null ? 'x' : `${v}~`;
  else if (op === 'case') parent[k] = v.toUpperCase();
  else if (op === 'add') parent[k] = { ...v, extra: 1 };
  return out;
}
const seqd = (lines) => lines.map((l, i) => ({ ...l, seq: i + 1 }));
const rowJournal = (before, line) => seqd(line.kind === 'open' ? [line] : [{ kind: 'open', manifest: manifest() }, ...before, line]);

test('fold: every line a producer writes folds, and every other shape of each is refused', () => {
  const accepted = [];
  let cells = 0;
  for (const [row, [before, line]] of Object.entries(GRAMMAR)) {
    assert.doesNotThrow(() => R.fold(rowJournal(before, line)), `${row}: the producer's line folds`);
    for (const [p, op] of fieldChanges({ seq: 0, ...line })) {
      cells += 1;
      const journalOf = () => {
        const lines = rowJournal(before, line);
        const last = lines.length - 1;
        lines[last] = changed(lines[last], p, op);
        return lines;
      };
      const name = `${row} /${p.join('/')} ${op}`.replace('/ ', ' ');
      let folded = true;
      try { R.fold(journalOf()); } catch (e) {
        if (!(e instanceof C.Stop)) throw e;
        folded = false;
      }
      if (folded) accepted.push(name);
    }
  }
  assert.deepEqual(accepted.sort(), Object.keys(ACCEPTED).sort(), 'no change of a producer\'s line is accepted unless it is another line a producer writes');
  assert.ok(cells > 300, `every field of every row was changed (${cells})`);
  console.log(`producer grammar: ${Object.keys(GRAMMAR).length} rows, ${cells} changes, ${accepted.length} accepted as listed`);
});

// Each field is legal alone; these are combinations no producer writes, or a line at a step its producer never writes it at.
test('fold: a producer\'s line in a combination or at a step its producer never writes is refused', () => {
  const [settleRowBefore] = GRAMMAR['settle A row of a POST'];
  const [patchBefore] = GRAMMAR['settle A row of a PATCH'];
  const [keylessBefore] = GRAMMAR['corroborate keyless POST'];
  const def = SETTING_BINDS[0];
  const cases = {
    'an acknowledgement with empty facts': [[ack('app'), ann('sitemap')], ack('sitemap', { facts: {} })],
    'an ETag on a setting': [settleRowBefore, ack('setting', { facts: { etag: 'W/"1"' } })],
    'a row on a navigation': [[ack('app'), ann('sitemap')], ack('sitemap', { facts: { rowId: id(10) } })],
    'facts on an attachment': [[...through(2), ann('attach')], ack('attach', { facts: {} })],
    'an ETag that is no weak ETag': [[ack('app'), ann('sitemap')], ack('sitemap', { facts: { etag: '"2001"' } })],
    'a PATCH answered with another row': [patchBefore, ack('setting', { facts: { rowId: id(11) } })],
    'a refusal on a required write as W': [[ack('app'), ann('sitemap')], { kind: 'settle', key: 'sitemap', disposition: 'W', refusal: { ...REFUSAL }, warning: K.warningOf('role', REFUSAL.message) }],
    'a W whose warning is of another message': [[...through(3), ROLE_BIND, ann('role')], { kind: 'settle', key: 'role', disposition: 'W', refusal: { ...REFUSAL }, warning: K.warningOf('role', 'another') }],
    'a W with a blank code': [[...through(3), ROLE_BIND, ann('role')], { kind: 'settle', key: 'role', disposition: 'W', refusal: { code: ' ', message: REFUSAL.message }, warning: K.warningOf('role', REFUSAL.message) }],
    'a W with the setting\'s words on the role': [[...through(3), ROLE_BIND, ann('role')], { kind: 'settle', key: 'role', disposition: 'W', refusal: { ...REFUSAL }, warning: K.warningOf('setting', REFUSAL.message) }],
    'an optional write refused as N': [[...through(3), ROLE_BIND, ann('role')], { kind: 'settle', key: 'role', disposition: 'N', provenance: 'refused' }],
    'a settle as L': [[...through(3), ROLE_BIND, ann('role')], { kind: 'settle', key: 'role', disposition: 'L', warning: K.warningOf('role', 'HTTP 500') }],
    'a PATCH of a row that already holds the value': [[...through(4), def], bind('setting', { rowId: id(10), method: 'PATCH', preimage: K.SETTING_VALUE })],
    'a POST with a row': [[...through(4), def], bind('setting', { rowId: id(10), method: 'POST' })],
    'a POST with a preimage': [[...through(4), def], bind('setting', { method: 'POST', preimage: '1' })],
    'a PATCH without its row': [[...through(4), def], bind('setting', { method: 'PATCH', preimage: '1' })],
    'a PATCH without its preimage': [[...through(4), def], bind('setting', { rowId: id(10), method: 'PATCH' })],
    'another method': [[...through(4), def], bind('setting', { rowId: id(10), method: 'PUT', preimage: '1' })],
    'the method before the definition': [through(4), SETTING_BINDS[1]],
    'the definition and the method in one line': [through(4), bind('setting', { definitionId: id(7), method: 'POST' })],
    'a role without its root': [through(3), bind('role', { roleId: id(6) })],
    'a role and a setting fact': [through(3), bind('role', { roleId: id(6), roleRoot: null, method: 'POST' })],
    'a binding while a write is pending': [[...through(4), def, ann('setting')], SETTING_BINDS[1]],
    'a role found absent after it was bound': [[...through(3), ROLE_BIND], { kind: 'outcome', key: 'role', disposition: 'F', warning: K.ROLE_ABSENT }],
    'a role whose lookup failed after it was bound': [[...through(3), ROLE_BIND], { kind: 'outcome', key: 'role', disposition: 'L', warning: K.warningOf('role', 'HTTP 500') }],
    'a definition found absent after it was bound': [[...through(4), def], { kind: 'outcome', key: 'setting', disposition: 'F', warning: K.SETTING_ABSENT }],
    'a row lookup that failed after the method': [[...through(4), ...SETTING_BINDS], { kind: 'outcome', key: 'setting', disposition: 'L', warning: K.warningOf('setting', 'HTTP 500') }],
    'a row that holds the value before the definition': [through(4), { kind: 'outcome', key: 'setting', disposition: 'K', warning: null, facts: { rowId: id(10) } }],
    'a row that holds the value after the method': [[...through(4), ...SETTING_BINDS], { kind: 'outcome', key: 'setting', disposition: 'K', warning: null, facts: { rowId: id(10) } }],
    'no role found, in the setting\'s words': [through(3), { kind: 'outcome', key: 'role', disposition: 'F', warning: K.SETTING_ABSENT }],
    'K on the role': [through(3), { kind: 'outcome', key: 'role', disposition: 'K', warning: null, facts: { rowId: id(10) } }],
    'an outcome of a required operation': [[ack('app')], { kind: 'outcome', key: 'sitemap', disposition: 'L', warning: K.warningOf('role', 'x') }],
    'a conflict on the role': [through(3), { kind: 'conflict', key: 'role', why: 'x' }],
    'a blank conflict': [[ack('app')], { kind: 'conflict', key: 'sitemap', why: ' ' }],
    'a pending POST corroborated without its row': [settleRowBefore, { kind: 'corroborate', key: 'setting', facts: {} }],
    'a pending PATCH corroborated with a row': [patchBefore, { kind: 'corroborate', key: 'setting', facts: { rowId: id(10) } }],
    'a pending navigation corroborated with a row': [[ack('app'), ann('sitemap')], { kind: 'corroborate', key: 'sitemap', facts: { rowId: id(10) } }],
    'a keyed acknowledged setting corroborated': [[...keylessBefore.slice(0, -1), ack('setting', { facts: { rowId: id(10) } })], { kind: 'corroborate', key: 'setting', facts: { rowId: id(10) } }],
    'a keyless setting corroborated without its row': [keylessBefore, { kind: 'corroborate', key: 'setting', facts: {} }],
    'a keyless setting corroborated as observed': [keylessBefore, { kind: 'corroborate', key: 'setting', facts: { rowId: id(10) }, provenance: 'observed' }],
    'an acknowledged role corroborated': [[...through(3), ...PREFIX.role], { kind: 'corroborate', key: 'role', facts: {} }],
    'an observed page with a row': [through(7), { kind: 'corroborate', key: 'member/page/0', facts: { rowId: id(10) }, provenance: 'observed' }],
    'a change set rolled back with no ETag bound': [[ack('app'), ann('sitemap'), ack('sitemap'), ann('attach'), { kind: 'settle', key: 'attach', disposition: 'N', provenance: 'refused' }], { kind: 'rollback-announce', rollback: 'batch' }],
    'a rollback around a write proved never sent': [[ack('app'), ann('sitemap'), { kind: 'settle', key: 'sitemap', disposition: 'N', provenance: 'unsent' }], { kind: 'rollback-announce', rollback: 'delete' }],
    'a DELETE around the attachment': [[...through(2), ann('attach'), { kind: 'settle', key: 'attach', disposition: 'N', provenance: 'refused' }], { kind: 'rollback-announce', rollback: 'delete' }],
    'a rollback settled U': [[...rolledBackNav, { kind: 'rollback-announce', rollback: 'delete' }], { kind: 'rollback-settle', disposition: 'U' }],
    'an attempt that does not follow': [GRAMMAR['next-attempt'][0], { kind: 'next-attempt', attempt: 3 }],
  };
  for (const [why, [before, line]] of Object.entries(cases)) assert.throws(() => R.fold(rowJournal(before, line)), C.Stop, why);
});

// The target solution is read again before ANY next attempt and ANY resume, a system solution's too (its id is as fixed as any other's): a
// replaced, renamed, managed or unreadable solution is not the one the record names, and nothing is sent to it.
test('decide: a next attempt and every resume need the solution the create found, system solutions included', () => {
  const system = manifest({ solution: { id: id(5), uniqueName: 'Default', system: true }, pages: [{ id: id(9), type: null }] });
  const open = (m, ...lines) => R.fold([{ seq: 1, kind: 'open', manifest: m }, ...lines.map((l, i) => ({ seq: i + 2, ...l }))]);
  const navRolledBack = [ack('app'), ann('sitemap'), { kind: 'settle', key: 'sitemap', disposition: 'N', provenance: 'refused' }, { kind: 'rollback-announce', rollback: 'delete' }, { kind: 'rollback-settle', disposition: 'A' }];
  const attachRolledBack = [ack('app'), ...PREFIX.sitemap, ann('attach'), { kind: 'rollback-announce', rollback: 'batch' }, { kind: 'rollback-settle', disposition: 'A' }];
  const gone = (solution) => ({ app: { state: 'absent' }, sitemap: { state: 'absent' }, ...(solution === undefined ? {} : { solution }) });
  const other = { state: 'stop', why: 'it is another solution now' };
  for (const m of [manifest(), system]) {
    const label = m.solution.system ? 'a system solution' : 'a custom solution';
    for (const [around, lines] of [['DELETE', navRolledBack], ['change set', attachRolledBack]]) {
      assert.deepEqual(R.decide(open(m, ...lines), gone({ state: 'equal' })), { action: 'next-attempt', attempt: 2 }, `${label}, ${around}: the same solution`);
      assert.deepEqual(R.decide(open(m, ...lines), gone(other)), { action: 'stop', key: 'solution', why: other.why }, `${label}, ${around}: another solution`);
      assert.equal(R.decide(open(m, ...lines), gone()).action, 'stop', `${label}, ${around}: the solution not read`);
      // A next attempt after a next attempt: the second rollback is held the same way.
      const again = [...lines, { kind: 'next-attempt', attempt: 2 }, ...lines];
      assert.deepEqual(R.decide(open(m, ...again), gone({ state: 'equal' })), { action: 'next-attempt', attempt: 3 }, `${label}, ${around} twice: the same solution`);
      assert.equal(R.decide(open(m, ...again), gone(other)).action, 'stop', `${label}, ${around} twice: another solution`);
    }
    // A resume, from the navigation or after the last membership (a system solution has none: its publish is next).
    const order = K.operationsOf(m).map((o) => o.key);
    for (const n of [1, order.length - 1]) {
      const lines = order.slice(0, n).flatMap((k) => PREFIX[k]);
      const obs = (solution) => ({ ...Object.fromEntries(order.map((k, i) => [k, { state: i < n ? 'equal' : 'absent' }])), ...(solution === undefined ? {} : { solution }) });
      assert.equal(R.decide(open(m, ...lines), obs({ state: 'equal' })).action, 'resume', `${label}, resumed from ${order[n]}: the same solution`);
      assert.deepEqual(R.decide(open(m, ...lines), obs(other)), { action: 'stop', key: 'solution', why: other.why }, `${label}, resumed from ${order[n]}: another solution`);
      assert.equal(R.decide(open(m, ...lines), obs()).action, 'stop', `${label}, resumed from ${order[n]}: the solution not read`);
    }
    // A retire sends nothing, and does not need it.
    const all = order.flatMap((k) => PREFIX[k]);
    assert.equal(R.decide(open(m, ...all), Object.fromEntries(order.map((k) => [k, { state: 'equal' }]))).action, 'retire', `${label}: a whole prefix retires`);
  }
});

// ---- the observer ---------------------------------------------------------------------------------------------------------------------
// A platform as the rerun reads it: each declared read answered from `rows`, anything else a read no observer may make.
function platform({ m = manifest(), app = [], nav = [], comps = {}, roles = [{ roleid: id(6), _parentrootroleid_value: id(6) }], assoc = [], defs = [{ settingdefinitionid: id(7), uniquename: 'HeaderAndNavigationRefresh' }],
  settings = [], members = [], solution = [{ solutionid: id(5), uniquename: 'ContosoCore', ismanaged: false }], pageType = 10372, broken = {} } = {}) {
  const coll = (value) => ({ status: 200, body: { value } });
  const answers = {
    [O.READS.app(m)]: coll(app), [O.READS.sitemap(m)]: coll(nav), [O.READS.roles()]: coll(roles), [O.READS.association(m)]: Array.isArray(assoc) ? coll(assoc) : assoc,
    [O.READS.definitions()]: coll(defs), [O.READS.settings(m, id(7))]: coll(settings), [O.READS.solution(m)]: coll(solution), [O.READS.pageType()]: { status: 200, body: { ObjectTypeCode: pageType } },
    ...Object.fromEntries([[62, comps[62] || []], [26, comps[26] || []]].map(([t, v]) => [O.READS.components(id(40), t), coll(v.map((o) => ({ objectid: o, componenttype: t })))])),
    ...Object.fromEntries([[80, id(1)], [62, id(2)], [10372, id(9)]].map(([t, o]) => [O.READS.member(m, t, o), coll(members.includes(t) ? [{ solutioncomponentid: id(50), componenttype: t, objectid: o }] : [])])),
  };
  return async (p) => {
    if (broken[p]) return broken[p]();
    if (!Object.prototype.hasOwnProperty.call(answers, p)) throw new Error(`an undeclared read ${p}`);
    return answers[p];
  };
}
const appRow = (componentstate, over = {}) => ({ appmoduleid: id(1), appmoduleidunique: id(40), name: 'Account Metrics', uniquename: 'account_metrics_d6b69259', description: null, componentstate,
  clienttype: 4, formfactor: 1, navigationtype: 0, webresourceid: '953b9fac-1e5e-e611-80d6-00155ded156f', ...over });
const navRow = (over = {}) => ({ sitemapid: id(2), sitemapnameunique: 'account_metrics_d6b69259', sitemapname: 'account_metrics_d6b69259', sitemapxml: XML.replace(/"/g, "'"), ...over });
const states = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.state]));

test('observer: each effect is read by its recorded ids, and only exact evidence is equal or absent', async () => {
  const pending = R.fold(journal());
  assert.deepEqual(states(await O.observe(pending, platform())), { app: 'absent', sitemap: 'absent', attach: 'absent', role: 'absent', setting: 'absent', 'member/app': 'absent', 'member/sitemap': 'absent', 'member/page/0': 'absent', publish: 'absent', solution: 'equal' });
  const all = R.fold(journal(...through(9)));
  const done = await O.observe(all, platform({ app: [appRow(0)], nav: [navRow()], comps: { 62: [id(2)], 26: [id(3)] }, assoc: [{ roleid: id(6) }], settings: [{ appsettingid: id(10), value: '2', _settingdefinitionid_value: id(7), _parentappmoduleid_value: id(1) }], members: [80, 62, 10372] }));
  assert.deepEqual(states(done), { app: 'equal', sitemap: 'equal', attach: 'equal', role: 'equal', setting: 'equal', 'member/app': 'equal', 'member/sitemap': 'equal', 'member/page/0': 'equal', publish: 'equal', solution: 'equal' });
  assert.equal(done.app.layer, 'published');
  assert.deepEqual(R.decide(all, done), { action: 'retire', adopt: [], warnings: [] });
  const draft = await O.observe(R.fold(journal(...through(4))), platform({ app: [appRow(1)], nav: [navRow()], comps: { 62: [id(2)], 26: [id(3)] }, assoc: { status: 404, body: { error: { code: '0x80040217', message: 'x' } } } }));
  assert.equal(draft.app.layer, 'draft'); assert.equal(draft.role.state, 'hidden');
  for (const [why, over, key] of [
    ['another name', { app: [appRow(1, { name: 'Other' })] }, 'app'],
    ['a foreign navigation XML', { app: [appRow(1)], nav: [navRow({ sitemapxml: XML.replace('Overview', 'Other') })] }, 'sitemap'],
    ['a component it did not attach', { app: [appRow(1)], nav: [navRow()], comps: { 62: [id(2), id(41)], 26: [id(3)] } }, 'attach'],
    ['a published app hides its roles', { app: [appRow(0)], nav: [navRow()], assoc: { status: 404, body: {} } }, 'role'],
    ['a role someone else associated', { app: [appRow(0)], nav: [navRow()], assoc: [{ roleid: id(42) }] }, 'role'],
    ['the setting twice', { app: [appRow(1)], settings: [1, 2].map((n) => ({ appsettingid: id(10 + n), value: '2', _settingdefinitionid_value: id(7), _parentappmoduleid_value: id(1) })) }, 'setting'],
    ['a managed solution', { solution: [{ solutionid: id(5), uniquename: 'ContosoCore', ismanaged: true }] }, 'solution'],
    ['a changed page type', { pageType: 10373 }, 'solution'],
  ]) assert.equal((await O.observe(R.fold(journal(...through(3))), platform(over)))[key].state, 'stop', why);
  const lost = O.READS.app(manifest());
  assert.equal((await O.observe(pending, platform({ broken: { [lost]: () => { throw new Error('socket hang up'); } } }))).app.state, 'stop', 'a read with no answer');
  assert.equal((await O.observe(pending, platform({ broken: { [lost]: async () => ({ status: 200, body: { value: [], '@odata.nextLink': 'x' } }) } }))).app.state, 'stop', 'part of a collection');
  assert.equal((await O.observe(pending, platform({ broken: { [lost]: async () => ({ status: 503, body: {} }) } }))).app.state, 'stop', 'a failed read is not absence');
});

test('observer: a role and a setting the create looked up are looked up again', async () => {
  const found = R.fold(journal(...through(3), { kind: 'outcome', key: 'role', disposition: 'F', warning: K.ROLE_ABSENT }));
  assert.equal((await O.observe(found, platform({ app: [appRow(1)], nav: [navRow()], comps: { 62: [id(2)], 26: [id(3)] }, assoc: { status: 404, body: {} } }))).role.state, 'stop', 'the role exists now');
  assert.equal((await O.observe(found, platform({ roles: [], app: [appRow(1)], nav: [navRow()], comps: { 62: [id(2)], 26: [id(3)] }, assoc: { status: 404, body: {} } }))).role.state, 'hidden');
  const bound = R.fold(journal(...through(3), bind('role', { roleId: id(6), roleRoot: id(6) })));
  assert.equal((await O.observe(bound, platform({ roles: [{ roleid: id(6), _parentrootroleid_value: id(43) }] }))).role.state, 'stop', 'another root role');
  const patch = (preimage) => R.fold(journal(...through(4), ...PATCH_BINDS(preimage)));
  const row = (value, rowId = id(10)) => ({ appsettingid: rowId, value, _settingdefinitionid_value: id(7), _parentappmoduleid_value: id(1) });
  const at = (s, settings) => O.observe(s, platform({ app: [appRow(1)], nav: [navRow()], comps: { 62: [id(2)], 26: [id(3)] }, assoc: { status: 404, body: {} }, settings }));
  assert.equal((await at(patch('1'), [row('1')])).setting.state, 'preimage');
  assert.equal((await at(patch('1'), [row('2')])).setting.state, 'equal');
  for (const [why, settings] of [['dropped', []], ['replaced', [row('1', id(11))]], ['changed', [row('0')]], ['duplicated', [row('1'), row('1', id(11))]]]) {
    assert.equal((await at(patch('1'), settings)).setting.state, 'stop', why);
  }
  // The definition the create bound is defined under another id now, which holds no row of the app: that is not the absence of the bound
  // setting but a definition the record does not describe.
  const posted = R.fold(journal(...through(4), ...SETTING_BINDS, ann('setting')));
  const redefined = platform({ app: [appRow(1)], nav: [navRow()], comps: { 62: [id(2)], 26: [id(3)] }, assoc: { status: 404, body: {} }, defs: [{ settingdefinitionid: id(44), uniquename: 'HeaderAndNavigationRefresh' }],
    broken: { [O.READS.settings(manifest(), id(44))]: async () => ({ status: 200, body: { value: [] } }) } });
  assert.equal((await O.observe(posted, redefined)).setting.state, 'stop', 'the bound definition has another id now');
});

// The solution is read with the app and the navigation, before a closed rollback returns, a system solution's too; a system solution's page
// type is not read. Each authored default of the app is read back and compared as written.
test('observer: the solution is read for every decision, and the app\'s authored defaults as the create wrote them', async () => {
  const system = manifest({ solution: { id: id(5), uniqueName: 'Default', system: true }, pages: [{ id: id(9), type: null }] });
  const open = (m, ...lines) => R.fold([{ seq: 1, kind: 'open', manifest: m }, ...lines.map((l, i) => ({ seq: i + 2, ...l }))]);
  const rolledBack = [ack('app'), ann('sitemap'), { kind: 'settle', key: 'sitemap', disposition: 'N', provenance: 'refused' }, { kind: 'rollback-announce', rollback: 'delete' }, { kind: 'rollback-settle', disposition: 'A' }];
  for (const m of [manifest(), system]) {
    const label = m.solution.system ? 'a system solution' : 'a custom solution';
    const name = m.solution.uniqueName;
    const at = (solution, extra = {}) => O.observe(open(m, ...rolledBack), platform({ m, solution, ...extra }));
    const same = await at([{ solutionid: id(5), uniquename: name, ismanaged: false }]);
    assert.deepEqual(states(same), { app: 'absent', sitemap: 'absent', solution: 'equal' }, `${label}: a closed rollback reads the solution`);
    assert.deepEqual(R.decide(open(m, ...rolledBack), same), { action: 'next-attempt', attempt: 2 });
    for (const [why, solution] of [
      ['another id', [{ solutionid: id(55), uniquename: name, ismanaged: false }]],
      ['managed', [{ solutionid: id(5), uniquename: name, ismanaged: true }]],
      ['another unique name', [{ solutionid: id(5), uniquename: `${name}2`, ismanaged: false }]],
      ['gone', []],
      ['twice', [{ solutionid: id(5), uniquename: name, ismanaged: false }, { solutionid: id(55), uniquename: name, ismanaged: false }]],
    ]) {
      const obs = await at(solution);
      assert.equal(obs.solution.state, 'stop', `${label}: ${why}`);
      assert.deepEqual(R.decide(open(m, ...rolledBack), obs).action, 'stop', `${label}: ${why}: no next attempt`);
    }
    const unread = await at([], { broken: { [O.READS.solution(m)]: async () => ({ status: 503, body: {} }) } });
    assert.equal(unread.solution.state, 'stop', `${label}: unreadable`);
    // A system solution's page type is never read; a custom solution's is, and a failed read of it is no solution as the create found it.
    const typeless = await at([{ solutionid: id(5), uniquename: name, ismanaged: false }], { broken: { [O.READS.pageType()]: async () => ({ status: 500, body: {} }) } });
    assert.equal(typeless.solution.state, m.solution.system ? 'equal' : 'stop', `${label}: the page type read fails`);
  }
  const resumed = R.fold(journal(...through(3)));
  const wrote = (over) => O.observe(resumed, platform({ app: [appRow(1, over)], nav: [navRow()], comps: { 62: [id(2)], 26: [id(3)] }, assoc: { status: 404, body: {} } }));
  assert.equal((await wrote({})).app.state, 'equal', 'as written');
  assert.equal((await wrote({ webresourceid: '953B9FAC-1E5E-E611-80D6-00155DED156F' })).app.state, 'equal', 'the icon id in upper case is the same id');
  for (const [why, over] of [
    ['another client type', { clienttype: 2 }], ['the client type as text', { clienttype: '4' }], ['no client type', { clienttype: null }],
    ['another form factor', { formfactor: 2 }], ['the form factor as text', { formfactor: '1' }], ['no form factor', { formfactor: undefined }],
    ['another navigation type', { navigationtype: 1 }], ['the navigation type as text', { navigationtype: '0' }], ['no navigation type', { navigationtype: null }],
    ['another icon', { webresourceid: id(60) }], ['no icon', { webresourceid: null }], ['an icon that is no id', { webresourceid: 'icon' }],
  ]) assert.equal((await wrote(over)).app.state, 'stop', why);
});

// A setting POST whose record names no row yet (acknowledged without its key, or sent and not answered) and whose row the rerun proved: the
// row is handed back with whatever stop the rerun meets - an earlier read, a later one or the solution's - so the next rerun holds that row and
// never adopts one put in its place. Nothing else is bound so, and a row is bound once.
test('decide: the setting row a rerun proved is kept whatever stops it, and only that row', () => {
  const ROW = id(11);
  const found = { state: 'equal', facts: { rowId: ROW } };
  const keep = [{ key: 'setting', facts: { rowId: ROW } }];
  const unreadable = { state: 'stop', why: 'it could not be read' };
  const keyless = [...through(4), ...SETTING_BINDS, ann('setting'), ack('setting')];
  const pending = [...through(4), ...SETTING_BINDS, ann('setting')];
  const resentNav = [...rolledBackNav, { kind: 'rollback-announce', rollback: 'delete' }, { kind: 'rollback-settle', disposition: 'N' }, ...PREFIX.sitemap,
    ...PREFIX.attach, ...PREFIX.role, ...SETTING_BINDS, ann('setting'), ack('setting')];
  const obs = (extra) => absentFrom(5, { setting: found, ...extra });
  const KEPT = [
    ['an acknowledged POST, the navigation read failing', keyless, obs({ sitemap: unreadable }), 'sitemap'],
    ['an acknowledged POST, the attachment read failing', keyless, obs({ attach: unreadable }), 'attach'],
    ['an acknowledged POST, the role read failing', keyless, obs({ role: unreadable }), 'role'],
    ['an unanswered POST, the navigation read failing', pending, obs({ sitemap: unreadable }), 'sitemap'],
    ['an unanswered POST, a later read failing', pending, obs({ 'member/app': unreadable }), 'member/app'],
    ['an acknowledged POST, the solution not as the create found it', keyless, obs({ solution: unreadable }), 'solution'],
    ['an acknowledged POST after a refused rollback, the navigation read failing', resentNav, obs({ sitemap: unreadable }), 'sitemap'],
  ];
  for (const [why, lines, seen, key] of KEPT) {
    const d = R.decide(R.fold(journal(...lines)), seen);
    assert.deepEqual(d, { action: 'stop', key, why: 'it could not be read', adopt: keep }, `${why}: the row is kept, once`);
  }
  const s = (lines, change = () => {}) => { const folded = R.fold(journal(...lines)); change(folded); return folded; };
  const NEVER = [
    ['a PATCH', s([...through(4), ...PATCH_BINDS(), ann('setting')]), obs({ sitemap: unreadable })],
    ['K: the row already held the value', s([...through(4), SETTING_BINDS[0], { kind: 'outcome', key: 'setting', disposition: 'K', warning: null, facts: { rowId: id(10) } }]), obs({ sitemap: unreadable })],
    ['F: no definition found', s([...through(4), { kind: 'outcome', key: 'setting', disposition: 'F', warning: K.SETTING_ABSENT }]), obs({ sitemap: unreadable })],
    ['L: the lookup failed', s([...through(4), SETTING_BINDS[0], { kind: 'outcome', key: 'setting', disposition: 'L', warning: K.warningOf('setting', 'HTTP 500') }]), obs({ sitemap: unreadable })],
    ['W: the POST was refused', s([...pending.slice(0, -1), ann('setting'), { kind: 'settle', key: 'setting', disposition: 'W', refusal: { ...REFUSAL }, warning: K.warningOf('setting', REFUSAL.message) }]), obs({ sitemap: unreadable })],
    ['N: the POST was proved never sent', s([...pending, { kind: 'settle', key: 'setting', disposition: 'N', provenance: 'unsent' }]), obs({ sitemap: unreadable })],
    ['a setting not reached', s(through(4)), obs({ sitemap: unreadable })],
    ['a setting past an operation never sent', s(keyless, (f) => f.ops.set('attach', { disposition: 'N', provenance: 'unsent' })), obs({ sitemap: unreadable })],
    ['an app read as absent', s(keyless), obs({ app: { state: 'absent' }, sitemap: unreadable })],
    ['an app that could not be read', s(keyless), obs({ app: unreadable })],
    ['a setting read that contradicts the record', s(keyless), obs({ setting: { state: 'stop', why: 'the row is another one' }, sitemap: unreadable })],
    ['a row the record already names', s([...through(4), ...SETTING_BINDS, ann('setting'), ack('setting', { facts: { rowId: id(10) } })]), obs({ sitemap: unreadable })],
    ['a recorded conflict', s(keyless, (f) => { f.conflict = { key: 'sitemap', why: 'the navigation is not the recorded one' }; }), obs()],
    ['a rollback not proved', s(keyless, (f) => { f.rollback = { kind: 'delete', around: 'sitemap', frozen: 'sitemap', disposition: 'U' }; }), obs()],
    ['a closed rollback', s(keyless, (f) => { f.rollback = { kind: 'delete', around: 'sitemap', frozen: 'sitemap', disposition: 'A', unresolved: [] }; }),
      obs({ app: { state: 'absent' }, sitemap: { state: 'absent' } })],
  ];
  for (const [why, state, seen] of NEVER) {
    const d = R.decide(state, seen);
    assert.ok(!(d.adopt || []).some((a) => a.key === 'setting' && a.facts.rowId === ROW), `${why}: no setting row is taken: ${JSON.stringify(d)}`);
  }
  // Bound once: a rerun that proves everything adopts the row as it always did, with no second line for it.
  assert.deepEqual(R.decide(R.fold(journal(...keyless)), obs()), { action: 'resume', from: 'member/app', adopt: keep, warnings: [] });
  assert.deepEqual(R.decide(R.fold(journal(...pending)), obs()), { action: 'resume', from: 'member/app', adopt: keep, warnings: [] });
  // The other operations' corroborations are made as before: on a resume, and never on a stop.
  const attachPending = [...through(2), ann('attach')];
  assert.deepEqual(R.decide(R.fold(journal(...attachPending)), absentFrom(3)), { action: 'resume', from: 'role', adopt: [{ key: 'attach', facts: {} }], warnings: [] });
  assert.deepEqual(R.decide(R.fold(journal(...attachPending)), absentFrom(3, { role: unreadable })), { action: 'stop', key: 'role', why: 'it could not be read' });
});
