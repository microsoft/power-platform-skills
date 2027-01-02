'use strict'; // @test area=teardown layer=root kind=behaviour
// Which tables, relationships, process flows and apps a teardown deletes (engine/teardown/ownership.js), on the real build, the real teardown and the real SDK over the fake lifecycle
// organization: those that are proved to be this app's or approved by their id, and that nothing outside uses. Each outside user alone, in the dry run and in the run.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { decodeBase64, encodeBase64 } = require('../../../../../../plugins/model-apps/engine/support/base64.js');
const { decodeUtf8, encodeUtf8, UTF8_MODES } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');

const table = (schemaName, more = {}) => ({ schemaName, displayName: schemaName.slice(8), pluralName: `${schemaName.slice(8)}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, ...more });
const CONTACT = { schemaName: 'contact', displayName: 'Contact', pluralName: 'Contacts', existing: true, primaryAttribute: { schemaName: 'fullname', displayName: 'Full Name' } };
const specOf = (parts = {}) => ({
  schemaVersion: 2, minimumPluginVersion: '2.21.0',
  solution: { uniqueName: 'ContosoDesk', displayName: 'Desk', publisherPrefix: 'contoso' },
  app: { name: 'Desk' }, entities: [table('contoso_ticket'), table('contoso_note')], relationships: [], ...parts,
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_ticket', title: 'Tickets' }] }] }] },
});
const TICKET_ON_CONTACT = { type: 'OneToMany', referenced: 'contoso_ticket', referencing: 'contact', lookup: { schemaName: 'contoso_ContactTicket', displayName: 'Ticket' } };
const json = (body, statusCode = 200) => ({ statusCode, headers: { 'content-type': 'application/json; odata.metadata=minimal' }, body: JSON.stringify(body) });
const other = (name) => `dddddddd-0000-4000-8000-${String(name).padStart(12, '0')}`;

function organization() {
  const org = createLifecycleOrg();
  const real = org.request.bind(org);
  org.real = real;
  org.request = async (req) => (org.answer && await org.answer(req, () => real(req))) || real(req);
  return org;
}
async function built(spec = specOf(), org = organization()) {
  const harness = createLifecycleHarness(org, makeTempDir('ownership-'));
  const { result } = await harness.build(spec, {});
  assert.equal(result.ok, true, JSON.stringify(result.errors || result.error));
  return { org, harness, spec };
}
async function teardown({ org, harness, spec }, apply = true, choice = null) {
  const mark = org.mark();
  const { result, log } = await harness.teardown(spec, { apply, choice });
  const sent = org.since(mark);
  assert.deepEqual(org.unexpected, [], 'the service knew every request');
  const writes = sent.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${(r.path || r.url).replace(/^.*\/v9\.\d/, '')}`);
  return { result, writes, sent, text: (log || []).join('\n') };
}
const tablesOf = (org) => ['contoso_ticket', 'contoso_note'].filter((name) => org.metadata.tables.has(name));
const lineOf = ({ text, result }, label) => (result.plan || result.skipped || []).find((line) => line.startsWith(label)) || text.split('\n').find((line) => line.includes(label)) || '';
// The creation record as the build wrote it, changed: null takes it away.
function record(org, change) {
  const [row] = org.creationRecords();
  assert.ok(row, 'the build kept a record');
  const held = change(JSON.parse(decodeUtf8(decodeBase64(row.content), UTF8_MODES.REPLACE)));
  if (held === null) org.rowsOf('webresourceset').delete(row.webresourceid); else row.content = encodeBase64(encodeUtf8(JSON.stringify(held)));
}
const withEntries = (each) => (held) => ({ ...held, entries: held.entries.map((entry) => ({ ...entry, ...each(entry) })) });
// A row of somebody else.
const seed = (org, set, data) => org.seedRow(set, data, { published: true });
const idOfTable = (org, name) => org.metadata.tables.get(name).MetadataId.toLowerCase();

test('an ordinary app goes completely in one run, and nothing is asked', async () => {
  const world = await built(specOf({ entities: [table('contoso_ticket'), table('contoso_note'), CONTACT], relationships: [TICKET_ON_CONTACT, { type: 'OneToMany', referenced: 'contoso_ticket', referencing: 'contoso_note', lookup: { schemaName: 'contoso_NoteTicket', displayName: 'Ticket' } }] }));
  const dry = await teardown(world, false);
  assert.equal(dry.result.ok, true, JSON.stringify(dry.result.errors));
  assert.equal(dry.result.offer, undefined);
  assert.deepEqual(dry.writes, []);
  const { result } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(tablesOf(world.org), []);
  assert.equal(world.org.find('appmodules', (one) => one.uniquename === 'contoso_desk').length, 0);
  assert.equal(result.skipped.some((line) => /kept/.test(line)), false, JSON.stringify(result.skipped));
  const again = await teardown(world);
  assert.equal(again.result.ok, true, JSON.stringify(again.result.errors));
  assert.deepEqual(again.writes, []);
});

test('a change of the app\u2019s own navigation that somebody saved and did not publish goes with the app, and the dry run says so', async () => {
  const world = await built();
  const lineOfApp = async () => lineOf(await teardown(world, false), 'app module "Desk"');
  assert.doesNotMatch(await lineOfApp(), /navigation/);
  const [map] = world.org.find('sitemaps', (one) => one.sitemapnameunique === 'contoso_desk');
  const { statusCode } = await world.org.real({ method: 'PATCH', url: `https://contoso.crm.dynamics.com/api/data/v9.0/sitemaps(${map.sitemapid})`, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sitemapxml: map.sitemapxml.replace('Tickets', 'Our tickets') }) });
  assert.equal(statusCode, 204);
  assert.match(await lineOfApp(), /\(deleted with its navigation, with a change that is not published\)/);
  const { result } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

const HERS = other(40);
const saver = (row, by, on) => { for (const layer of [row.data, row.published]) if (layer) Object.assign(layer, { _modifiedby_value: by, modifiedon: on }); };
test('who saved the app and its navigation last, when that is somebody else, is said in the dry run and in the run; the name is asked for once', async () => {
  const names = (sent) => sent.filter((r) => /\/systemusers\(/.test(r.path || r.url)).length;
  for (const [who, arrange, says, asks, refused] of [
    ['nobody else', () => {}, null, 0],
    ['both, by one colleague', (app, map) => { saver(app, HERS, '2026-12-01T10:24:50Z'); saver(map, HERS, '2026-12-02T08:00:00Z'); }, /as it was last saved by Anna Example on 2026-12-01 10:24 UTC; with its navigation, last saved by Anna Example on 2026-12-02 08:00 UTC/, 1],
    ['an account whose name can not be read', (app) => saver(app, other(41), '2026-12-01T10:24:50Z'), /as it was last saved by another account \(dddddddd-0000-4000-8000-000000000041\) on 2026-12-01 10:24 UTC/, 1],
    ['a colleague whose name may not be read', (app) => saver(app, HERS, '2026-12-01T10:24:50Z'), /as it was last saved by another account \(dddddddd-0000-4000-8000-000000000040\) on 2026-12-01 10:24 UTC/, 1, true],
  ]) {
    const world = await built();
    if (refused) world.org.answer = async (req, real) => { if (!/\/systemusers\(/.test(req.url)) return undefined; await real(); return json({ error: { code: '0x80040220', message: 'missing privilege' } }, 403); };
    seed(world.org, 'systemusers', { systemuserid: HERS, fullname: 'Anna Example', domainname: 'anna@contoso.onmicrosoft.com', _businessunitid_value: other(1) });
    const only = (set) => [...world.org.rowsOf(set).values()][0];
    arrange(only('appmodules'), only('sitemaps'));
    for (const apply of [false, true]) {
      const run = await teardown(world, apply);
      assert.equal(run.result.ok, true, JSON.stringify(run.result.errors));
      const line = apply ? run.text.split('\n').find((one) => one.includes('app module "Desk"')) : lineOf(run, 'app module "Desk"');
      if (says) assert.match(line, says, who); else assert.doesNotMatch(line, /saved/, who);
      assert.equal(names(run.sent), asks, who);
    }
  }
});

// What does not prove it, each on its own: the table is kept, or offered where the maker can say so, and nothing is sent.
const NOT_PROVED = [
  ['no record at all', () => null],
  ['an entry of which the app is not known', withEntries(() => ({ app: null }))],
  ['an entry of another app', withEntries(() => ({ app: other(1) }))],
  ['an entry without the time of the answer', withEntries(() => ({ answeredAt: null }))],
  ['a part made more than 2 seconds after the answer, as one that an import brought back', withEntries(() => ({ answeredAt: '2026-09-30T23:59:57.000Z' }))],
  ['a part made more than 10 minutes before the answer', withEntries(() => ({ answeredAt: '2026-10-01T00:10:01.000Z' }))],
  ['the record of another solution', (held) => ({ ...held, solution: other(2) })],
  ['the record of another organization', (held) => ({ ...held, organization: other(3) })],
  ['a record that is not whole', (held) => ({ ...held, entries: [{}] })],
];
for (const [what, change] of NOT_PROVED) {
  test(`${what}: nothing is deleted before the maker has said which parts, and then those go`, async () => {
    const world = await built();
    record(world.org, change);
    const dry = await teardown(world, false);
    assert.equal(dry.result.ok, true, JSON.stringify(dry.result.errors));
    assert.equal(dry.result.offer.ids.length, 2, 'its two tables; the app is the one of that unique name');
    assert.match(dry.text, /It is not known whether this app’s build made what follows/);
    assert.match(dry.text, new RegExp(`--delete-unproved <id>,<id> --approve ${dry.result.offer.digest}`));
    assert.match(lineOf(dry, 'table contoso_ticket'), /kept with its rows unless it is approved/);
    const plain = await teardown(world);
    assert.equal(plain.result.ok, false);
    assert.deepEqual(plain.writes, []);
    assert.match(plain.result.errors[0].message, /Nothing was deleted\. Say which of them to delete/);
    assert.deepEqual(plain.result.offer.ids, dry.result.offer.ids, 'the run shows the same list');
    const { result } = await teardown(world, true, { ids: dry.result.offer.ids, digest: dry.result.offer.digest });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.deepEqual(tablesOf(world.org), []);
  });
}
for (const at of ['2026-10-01T00:10:00.000Z', '2026-09-30T23:59:58.000Z']) {
  test(`a part made just within the time of the answer (${at}) is proved`, async () => {
    const world = await built();
    record(world.org, withEntries(() => ({ answeredAt: at })));
    assert.equal((await teardown(world, false)).result.offer, undefined);
  });
}

test('the maker leaves a part out, and it stays', async () => {
  const world = await built();
  record(world.org, () => null);
  const { offer } = (await teardown(world, false)).result;
  const note = idOfTable(world.org, 'contoso_note');
  const { result } = await teardown(world, true, { ids: offer.ids.filter((id) => id !== note), digest: offer.digest });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(tablesOf(world.org), ['contoso_note']);
  assert.match(lineOf({ result, text: '' }, 'table contoso_note'), /left out of what was approved/);
  assert.match(lineOf({ result, text: '' }, 'solution ContosoDesk'), /still holds what stays/);
});

test('a build that stopped after it made the app, and one that finished it: the app and its tables go, also when the record does not list the app', async () => {
  for (const listed of [true, false]) {
    const org = organization();
    const harness = createLifecycleHarness(org, makeTempDir('ownership-'));
    const spec = specOf();
    // As when the build is killed: right after the app's create nothing reaches the environment any more.
    let stop = true;
    let dead = false;
    org.answer = async (req, real) => {
      if (dead) return json({ error: { code: '0x80040220', message: 'gone' } }, 403);
      if (!stop || req.method !== 'POST' || !/\/appmodules(\?|$)/.test(req.url)) return undefined;
      const made = await real();
      dead = true;
      return made;
    };
    const first = await harness.build(spec, {}).then(({ result }) => result.ok, () => false);
    assert.equal(first, false, 'the first build stops');
    const [app] = org.find('appmodules', (one) => one.uniquename === 'contoso_desk');
    assert.ok(app, 'with its app made');
    stop = false;
    dead = false;
    assert.equal((await harness.build(spec, {})).result.ok, true);
    assert.equal(org.find('appmodules', (one) => one.uniquename === 'contoso_desk')[0].appmoduleid, app.appmoduleid, 'and the second finishes that one');
    if (!listed) record(org, (held) => ({ ...held, entries: held.entries.filter((entry) => entry.kind !== 'app') }));
    const world = { org, harness, spec };
    assert.equal((await teardown(world, false)).result.offer, undefined);
    const { result } = await teardown(world);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.deepEqual(tablesOf(org), []);
    assert.equal(org.find('appmodules', (one) => one.uniquename === 'contoso_desk').length, 0);
  }
});

test('an approval holds for what was shown only: another digest, a part that came on it since, or an id that was not on the list deletes nothing', async () => {
  const world = await built();
  record(world.org, () => null);
  const { offer } = (await teardown(world, false)).result;
  const refused = async (choice, says) => {
    const { result, writes } = await teardown(world, true, choice);
    assert.equal(result.ok, false);
    assert.deepEqual(writes, []);
    assert.match(result.errors[0].message, says);
  };
  await refused({ ids: offer.ids, digest: '0000000000000000' }, /has changed since\. Nothing was deleted/);
  await refused({ ids: [...offer.ids, other(4)], digest: offer.digest }, /is not on the list of what can be approved/);
  seed(world.org, 'savedqueries', { name: 'My open tickets', returnedtypecode: 'contoso_ticket', querytype: 0, fetchxml: '<fetch/>', layoutxml: '<grid/>', canbedeleted: { Value: true, CanBeChanged: true }, createdon: '2026-12-01T00:00:00Z' });
  await refused({ ids: offer.ids, digest: offer.digest }, /has changed since/);
  const next = (await teardown(world, false)).result.offer;
  assert.match(next.lines.join('\n'), /also on it, and not in the spec: view "My open tickets"/);
});

// Each outside user of a table alone. The table stays with its rows, is named with what keeps it and what to do, nothing else on it is deleted, the run ends well, and a second teardown
// and a build after the user is gone work. `put` makes the user and answers what takes it away again.
const shows = (set, org, more) => { const row = seed(org, set, more); return () => org.rowsOf(set).delete(row[org.infoOfSet(set).id].toLowerCase()); };
const OUTSIDE = [
  ['another app', /app "Sales" uses it\. In Power Apps: Apps > Sales > Delete, or take the table out of the app/, (org) => {
    const app = seed(org, 'appmodules', { name: 'Sales', uniquename: 'contoso_sales', clienttype: 4, appmoduleidunique: other(10) });
    const held = seed(org, 'appmodulecomponents', { objectid: idOfTable(org, 'contoso_ticket'), componenttype: 1, rootcomponentbehavior: 0, _appmoduleidunique_value: other(10) });
    return () => { org.rowsOf('appmodules').delete(app.appmoduleid); org.rowsOf('appmodulecomponents').delete(held.appmodulecomponentid); };
  }],
  ['a view of another table', /view "Contacts with tickets" on contact uses it/, (org) => shows('savedqueries', org, { name: 'Contacts with tickets', returnedtypecode: 'contact', querytype: 0, ismanaged: false, canbedeleted: { Value: true }, fetchxml: '<fetch><entity name="contact"><link-entity name="contoso_ticket"/></entity></fetch>', layoutxml: '<grid/>' })],
  ['a chart of another table', /chart "Tickets by contact" on contact uses it/, (org) => shows('savedqueryvisualizations', org, { name: 'Tickets by contact', primaryentitytypecode: 'contact', datadescription: '<fetch><entity name="contact"><link-entity name="contoso_ticket"/></entity></fetch>', presentationdescription: '<Chart/>' })],
  ['a dashboard', /dashboard "All work" uses it/, (org) => shows('systemforms', org, { name: 'All work', objecttypecode: 'none', type: 0, formactivationstate: 1, formxml: '<form><TargetEntityType>contoso_ticket</TargetEntityType></form>' })],
  ['a command button', /command button "Escalate" on contoso_ticket uses it/, (org) => shows('appactions', org, { name: 'x!y', uniquename: 'x!y', buttonlabeltext: 'Escalate', context: 1, contextvalue: 'contoso_ticket', location: 0, type: 0 })],
  ['a column visualization', /column visualization "msdyn_contoso_ticket_contoso_cost_customrenderers" on contoso_ticket uses it/, (org) => shows('controlconfigurations', org, { name: 'CustomRenderersConfiguration', uniquename: 'msdyn_contoso_ticket_contoso_cost_customrenderers', entitylogicalname: 'contoso_ticket', metadatajson: '{}' })],
  ['a process flow, also when it is switched off', /process flow "Escalation" on contoso_ticket uses it\. In Power Apps: .*Processes > Escalation: switch it off, then delete it/, (org) => shows('workflows', org, { name: 'Escalation', uniquename: 'new_escalation', category: 4, type: 1, primaryentity: 'contoso_ticket', statecode: 0, statuscode: 1, businessprocesstype: 0 })],
  ['a business rule on it', /business rule "Lock price" on contoso_ticket uses it\. In Power Apps: Tables > contoso_ticket > Business rules > Lock price: deactivate it, then delete it/, (org) => shows('workflows', org, { name: 'Lock price', uniquename: null, category: 2, type: 1, primaryentity: 'contoso_ticket', statecode: 1, statuscode: 2 })],
  ['a lookup on a table that stays', /lookup contoso_theirs on contact uses it\. In Power Apps: Tables > contact > Columns > contoso_theirs > Delete/, (org) => {
    const made = org.metadata.makeOneToMany({ SchemaName: 'contoso_theirs_rel', ReferencedEntity: 'contoso_ticket', ReferencingEntity: 'contact', Lookup: { SchemaName: 'contoso_Theirs', DisplayName: 'Theirs' } });
    org.metadata.relationships.set('contoso_theirs_rel', made.relationship);
    return () => { org.metadata.relationships.delete('contoso_theirs_rel'); org.metadata.tables.get('contact').Attributes.delete('contoso_theirs'); };
  }],
];
for (const [what, says, put] of OUTSIDE) {
  test(`${what} of somebody else keeps the table, and only that one`, async () => {
    const world = await built(specOf({ views: [{ entity: 'contoso_ticket', name: 'Open tickets', columns: ['contoso_name'] }] }));
    const away = put(world.org);
    const before = JSON.stringify(world.org.contents()['table contoso_ticket']);
    const dry = await teardown(world, false);
    assert.equal(dry.result.ok, true, JSON.stringify(dry.result.errors));
    assert.match(lineOf(dry, 'table contoso_ticket'), says);
    assert.match(lineOf(dry, 'table contoso_ticket'), /^table contoso_ticket \(kept with its rows .*then run the teardown again\)$/);
    const { result } = await teardown(world);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.deepEqual(tablesOf(world.org), ['contoso_ticket']);
    assert.equal(JSON.stringify(world.org.contents()['table contoso_ticket']), before);
    assert.match(lineOf({ result }, 'view "Open tickets"'), /table contoso_ticket stays/);
    assert.equal(world.org.find('savedqueries', (one) => one.name === 'Open tickets').length, 1);
    assert.match(lineOf({ result }, 'solution ContosoDesk'), /kept/);
    assert.equal((await teardown(world)).result.ok, true);
    away();
    const last = await teardown(world);
    assert.equal(last.result.ok, true, JSON.stringify(last.result.errors));
    assert.deepEqual(tablesOf(world.org), []);
  });
}

const TAGS = { type: 'ManyToMany', entity1: 'contoso_ticket', entity2: 'contact', schemaName: 'contoso_ticket_contact' };
test('a view that only joins the link table of an N:N keeps the table, which no other answer names', async () => {
  const world = await built(specOf({ entities: [table('contoso_ticket'), table('contoso_note'), CONTACT], relationships: [TAGS] }));
  const link = [...world.org.metadata.relationships.values()].find((one) => one.IntersectEntityName).IntersectEntityName;
  const view = seed(world.org, 'savedqueries', { name: 'Tagged', returnedtypecode: 'contact', querytype: 0, ismanaged: false, canbedeleted: { Value: true }, fetchxml: `<fetch><entity name="contact"><link-entity name="${link}"/></entity></fetch>`, layoutxml: '<grid/>' });
  const { result } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(tablesOf(world.org), ['contoso_ticket']);
  assert.match(lineOf({ result }, 'table contoso_ticket'), /view "Tagged" on contact uses it/);
  assert.match(lineOf({ result }, 'relationship contoso_ticket_contact'), /table contoso_ticket stays/);
  world.org.rowsOf('savedqueries').delete(view.savedqueryid);
  assert.equal((await teardown(world)).result.ok, true);
  assert.deepEqual(tablesOf(world.org), []);
});

test('our lookup on a table that stays: somebody else\'s form that shows it keeps the lookup, and with it the table it points at', async () => {
  const world = await built(specOf({ entities: [table('contoso_ticket'), table('contoso_note'), CONTACT], relationships: [TICKET_ON_CONTACT] }));
  const form = seed(world.org, 'systemforms', { name: 'Sales contact', objecttypecode: 'contact', type: 2, formactivationstate: 1, isdefault: false, formxml: '<form><control datafieldname="contoso_contactticket"/></form>' });
  const { result, writes } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(tablesOf(world.org), ['contoso_ticket']);
  assert.ok(world.org.metadata.tables.get('contact').Attributes.has('contoso_contactticket'), 'the lookup and its values are there');
  assert.match(lineOf({ result }, 'relationship contoso_'), /form "Sales contact" on contact uses it/);
  assert.equal(writes.some((one) => /RelationshipDefinitions|contoso_ticket/.test(one)), false, writes.join('\n'));
  world.org.rowsOf('systemforms').delete(form.formid);
  assert.equal((await teardown(world)).result.ok, true);
  assert.deepEqual(tablesOf(world.org), []);
});

test('a table made by hand in the app\'s solution under a name of the spec is not proved, and the list says how much older than the app it can be', async () => {
  const world = await built();
  const id = idOfTable(world.org, 'contoso_note');
  record(world.org, (held) => ({ ...held, entries: held.entries.filter((entry) => entry.id !== id) }));
  for (const row of world.org.rowsOf('solutioncomponents').values()) if (row.data.objectid.toLowerCase() === id) row.data.createdon = '2026-10-13T00:00:00Z';
  const dry = await teardown(world, false);
  assert.deepEqual(dry.result.offer.ids, [id]);
  assert.match(dry.result.offer.lines[0], /^1\. table contoso_note \u2014 about 0 rows, which are deleted; made 2026-10-01 00:00 UTC; it came into solution ContosoDesk 12 days later, so it may be older than the app\n {5}[0-9a-f-]{36}$/);
  const none = await teardown(world, true, { ids: [], digest: dry.result.offer.digest });
  assert.equal(none.result.ok, true, JSON.stringify(none.result.errors));
  assert.deepEqual(tablesOf(world.org), ['contoso_note'], 'what is proved goes, what was not approved stays');
});

for (const [what, arrange, says] of [
  ['in no solution of the app', (org, id) => { for (const [key, row] of org.rowsOf('solutioncomponents')) if (row.data.objectid.toLowerCase() === id) org.rowsOf('solutioncomponents').delete(key); }, /it is not in solution ContosoDesk\. If it can go, in Power Apps: Tables > contoso_note > Delete/],
  ['in a second unmanaged solution', (org, id) => { const two = seed(org, 'solutions', { uniquename: 'Shared', friendlyname: 'Shared', version: '1.0', ismanaged: false, isvisible: true, _publisherid_value: other(11) }); seed(org, 'solutioncomponents', { _solutionid_value: two.solutionid, objectid: id, componenttype: 1, rootcomponentbehavior: 0 }); }, /it is also in solution Shared/],
]) {
  test(`a table that is not proved and is ${what} is not offered: it stays and says what to do`, async () => {
    const world = await built();
    const id = idOfTable(world.org, 'contoso_note');
    record(world.org, (held) => ({ ...held, entries: held.entries.filter((entry) => entry.id !== id) }));
    arrange(world.org, id);
    const { result } = await teardown(world);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(result.offer, undefined);
    assert.match(lineOf({ result }, 'table contoso_note'), says);
    assert.deepEqual(tablesOf(world.org), ['contoso_note']);
  });
}

// Two tables with one collection name: Dataverse once put the other team's into the app.
test('a table of another team that the app contains is not in the spec: it is not read, not offered and not deleted', async () => {
  for (const known of [true, false]) {
    const world = await built();
    const theirs = world.org.metadata.makeTable({ SchemaName: 'contoso_tickete', EntitySetName: 'contoso_tickets', DisplayName: 'Ticket', DisplayCollectionName: 'Tickets', Attributes: [] });
    world.org.metadata.tables.set('contoso_tickete', theirs);
    const app = world.org.find('appmodules', (one) => one.uniquename === 'contoso_desk')[0];
    seed(world.org, 'appmodulecomponents', { objectid: theirs.MetadataId, componenttype: 1, rootcomponentbehavior: 0, _appmoduleidunique_value: app.appmoduleidunique });
    if (!known) record(world.org, () => null);
    const dry = await teardown(world, false);
    if (!known) assert.equal(dry.result.offer.ids.includes(theirs.MetadataId.toLowerCase()), false);
    const { result, sent } = await teardown(world, true, known ? null : { ids: dry.result.offer.ids, digest: dry.result.offer.digest });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal([...dry.sent, ...sent].some((one) => decodeURIComponent(one.path || one.url).toLowerCase().includes(theirs.MetadataId.toLowerCase()) || /contoso_tickete/.test(one.path || one.url)), false);
    assert.ok(world.org.metadata.tables.has('contoso_tickete'));
    assert.deepEqual(tablesOf(world.org), []);
  }
});

test('what goes with a table and is not in the spec is named before and after, and does not keep it', async () => {
  const world = await built();
  const theirs = { ...world.org.metadata.tables.get('contoso_ticket').Attributes.get('contoso_name'), MetadataId: other(13), LogicalName: 'contoso_cost', SchemaName: 'contoso_Cost', IsPrimaryName: false };
  world.org.metadata.tables.get('contoso_ticket').Attributes.set('contoso_cost', theirs);
  seed(world.org, 'savedqueries', { name: 'Theirs', returnedtypecode: 'contoso_ticket', querytype: 0, ismanaged: false, canbedeleted: { Value: true }, fetchxml: '<fetch/>', layoutxml: '<grid/>', createdon: '2026-12-01T00:00:00Z' });
  const dry = await teardown(world, false);
  assert.match(lineOf(dry, 'table contoso_ticket'), /deleted with column contoso_Cost and view "Theirs", which the spec does not name/);
  const { result, text } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.match(text, /table contoso_ticket \(1 deleted, with column contoso_Cost and view "Theirs", which the spec does not name\)/);
});

// `same`: how many looks at the table find the one that was there; a delete that Dataverse did not start, as something else was changing the environment, has one more before it is sent again.
for (const [when, same, sends] of [['between the look and its delete', 1, 0], ['while its delete waits to be sent again', 2, 1]]) test(`a table that was deleted and made again ${when} is not deleted`, async () => {
  const world = await built();
  const id = idOfTable(world.org, 'contoso_ticket');
  let looks = 0;
  let refused = 0;
  world.org.answer = async (req, real) => {
    if (req.method === 'DELETE' && /EntityDefinitions\(LogicalName='contoso_ticket'\)/.test(req.url) && (refused += 1)) return json({ error: { code: '0x80071151', message: 'Cannot start the requested operation [Delete] because there is another [Publish] running at this moment.' } }, 429);
    if (req.method !== 'GET' || !/EntityDefinitions\(LogicalName='contoso_ticket'\)\?\$select=LogicalName(,|%2C)MetadataId/.test(decodeURIComponent(req.url))) return undefined;
    looks += 1;
    const answer = await real();
    return looks <= same ? answer : json({ ...JSON.parse(answer.body), MetadataId: other(12) });
  };
  const { result } = await teardown(world);
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /table contoso_ticket was not deleted: it is not the one that was looked at before the first delete/);
  assert.equal(refused, sends);
  assert.equal(idOfTable(world.org, 'contoso_ticket'), id);
});

// Every read the decision rests on, refused, cut short or without what it was asked for: nothing is sent.
const READS = [
  ['the table', /EntityDefinitions\(LogicalName='contoso_ticket'\)/, 'body'],
  ['who uses the table', /RetrieveDependenciesForDelete/, 'list'],
  ['the views', /savedqueries\//, 'list'], ['the forms', /systemforms\/[^?]*\?\$select=formid,name,objecttypecode,type&\$filter=\(/, 'list'], ['the charts', /savedqueryvisualizations\//, 'list'],
  ['the business rules', /workflows\?/, 'list'], ['the navigation', /sitemaps\//, 'list'], ['the organization', /WhoAmI/, 'body'], ['the record', /webresourceset\([0-9a-f-]{36}\)/, 'body'],
  ['the solutions', /solutioncomponents\?/, 'list'],
];
test('a read that is refused, fails, is cut short or lacks a field deletes nothing and says so', async () => {
  const world = await built();
  record(world.org, (held) => ({ ...held, entries: held.entries.filter((entry) => entry.kind !== 'table') }));
  for (const [what, match, kind] of READS) {
    const ways = [['403', () => json({ error: { code: '0x80040220', message: 'no right' } }, 403)], ['a server error', () => json({ error: { code: '0x0', message: 'busy' } }, 500)], ['an empty body', () => json({})]];
    if (kind === 'list') ways.push(['more rows than it holds', () => json({ value: [], '@Microsoft.Dynamics.CRM.morerecords': true })], ['a row without its columns', () => json({ value: [{}] })], ['no completed read', () => json({ value: [] }, 202)], ['a row that is marked removed', async (real) => { const read = JSON.parse((await real()).body); return json({ ...read, value: read.value.length ? read.value.map((row) => ({ ...row, '@removed': { reason: 'deleted' } })) : [{}] }); }]);
    for (const [how, answer] of ways) {
      world.org.answer = (req, real) => (req.method === 'GET' && match.test(decodeURIComponent(req.url)) ? answer(real) : undefined);
      for (const apply of [false, true]) {
        const { result, writes } = await teardown(world, apply);
        assert.equal(result.ok, false, `${what}: ${how}`);
        assert.deepEqual(writes, [], `${what}: ${how}`);
        assert.match(result.errors[0].message, /could not be read \(.*\)\. Nothing was deleted\. Run the teardown again\./s, `${what}: ${how}`);
      }
    }
  }
  world.org.answer = null;
});

const FLOW = { entity: 'contoso_ticket', name: 'Handle ticket', stages: [{ name: 'Start', steps: [{ name: 'Name', field: 'contoso_name' }] }] };
const flowRow = (org) => org.find('workflows', (row) => row.name === 'Handle ticket' && Number(row.type) === 1)[0];
test('another app uses the table of our process flow: the flow stays and stays switched on, its table and the table it is on stay', async () => {
  const world = await built(specOf({ businessProcessFlows: [FLOW] }));
  world.org.seedProcessFlowTable(flowRow(world.org).uniquename);
  const flowTable = idOfTable(world.org, flowRow(world.org).uniquename);
  const app = seed(world.org, 'appmodules', { name: 'Sales', uniquename: 'contoso_sales', clienttype: 4, appmoduleidunique: other(10) });
  seed(world.org, 'appmodulecomponents', { objectid: flowTable, componenttype: 1, rootcomponentbehavior: 0, _appmoduleidunique_value: other(10) });
  const { result, writes } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.match(lineOf({ result }, 'business process flow "Handle ticket"'), /app "Sales" uses it/);
  assert.match(lineOf({ result }, 'table contoso_ticket'), /process flow "Handle ticket" on contoso_ticket uses it/);
  assert.equal(flowRow(world.org).statecode, 1);
  assert.equal(writes.some((one) => /workflows/.test(one)), false, 'it was never switched off');
  assert.deepEqual(tablesOf(world.org), ['contoso_ticket']);
  world.org.rowsOf('appmodules').delete(app.appmoduleid);
  assert.equal((await teardown(world)).result.ok, true);
  assert.deepEqual(tablesOf(world.org), []);
  assert.equal(flowRow(world.org), undefined);
});

test('a process flow that a build took over is not proved: it is offered with the table it is on', async () => {
  const world = await built(specOf({ businessProcessFlows: [FLOW] }));
  const id = flowRow(world.org).workflowid.toLowerCase();
  record(world.org, (held) => ({ ...held, entries: held.entries.filter((entry) => entry.id !== id) }));
  const dry = await teardown(world, false);
  assert.deepEqual(dry.result.offer.ids, [id]);
  assert.match(lineOf(dry, 'table contoso_ticket'), /process flow "Handle ticket" on contoso_ticket uses it\)$/, 'only the flow is in the way, and it is on the list');
  const { result } = await teardown(world, true, { ids: [id], digest: dry.result.offer.digest });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(tablesOf(world.org), []);
});

test('a process flow that was deleted by hand and made again by somebody under its name is kept and named, and not offered', async () => {
  const world = await built(specOf({ businessProcessFlows: [FLOW] }));
  const id = flowRow(world.org).workflowid.toLowerCase();
  // The record has the one the build made, whose id was another.
  record(world.org, (held) => ({ ...held, entries: held.entries.map((entry) => (entry.id === id ? { ...entry, id: other(7) } : entry)) }));
  const dry = await teardown(world, false);
  assert.equal(dry.result.offer, undefined, JSON.stringify(dry.result.offer));
  const { result, writes } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  for (const run of [dry, { result, text: '' }]) assert.match(lineOf(run, 'business process flow "Handle ticket"'), /kept \u2014 this app\u2019s build made another process flow of this name, and somebody made this one\. If it can go, in Power Apps: .*Processes > Handle ticket/);
  assert.ok(!writes.some((one) => one.includes(`/workflows(${id})`)), writes.join('\n'));
  assert.ok(flowRow(world.org));
  assert.deepEqual(tablesOf(world.org), ['contoso_ticket'], 'the table it is on stays with it');
});

test('our form that an earlier teardown left empty, on a table that somebody uses by now, is named with how to fill it', async () => {
  const world = await built(specOf({ forms: [{ entity: 'contoso_ticket', name: 'Desk ticket', layout: 'auto', columns: ['contoso_name'] }] }));
  const [form] = world.org.find('systemforms', (one) => one.name === 'Desk ticket');
  const emptied = '<form><tabs><tab id="{6d1f0000-0000-4000-8000-000000000001}"><columns><column><sections><section><rows><row><cell><control id="contoso_name" /></cell></row></rows></section></sections></column></columns></tab></tabs></form>';
  for (const layer of ['data', 'published']) world.org.rowsOf('systemforms').get(form.formid)[layer].formxml = emptied;
  seed(world.org, 'savedqueries', { name: 'Contacts with tickets', returnedtypecode: 'contact', querytype: 0, statecode: 0, statuscode: 1, isdefault: false, ismanaged: false, canbedeleted: { Value: true }, fetchxml: '<fetch><entity name="contact"><link-entity name="contoso_ticket"/></entity></fetch>', layoutxml: '<grid/>' });
  for (const run of [await teardown(world, false), await teardown(world)]) assert.match(lineOf(run, 'form "Desk ticket"'), /table contoso_ticket stays; the form is still as an earlier teardown left it, with nothing but the name.*build the app again to fill it/);
});

const ON_CONTACT = { entities: [table('contoso_ticket'), table('contoso_note'), CONTACT], relationships: [TICKET_ON_CONTACT], forms: [{ entity: 'contact', name: 'Desk contact', layout: 'auto', columns: ['fullname', 'contoso_ContactTicket'] }] };
function withStockForm(org = organization()) {
  seed(org, 'systemforms', { objecttypecode: 'contact', type: 2, name: 'Contact main', formactivationstate: 1, isdefault: true, formxml: '<form/>', ismanaged: true });
  return org;
}
test('our own form on a table that stays shows our lookup: a record that has the form too, as no build writes it yet, lets the app go in one run', async () => {
  const world = await built(specOf(ON_CONTACT), withStockForm());
  for (const form of world.org.find('systemforms', (one) => one.objecttypecode === 'contact' && one.type === 2)) { form.formactivationstate = 1; form.isdefault = form.name === 'Contact main'; }
  const [{ formid }] = world.org.find('systemforms', (one) => one.name === 'Desk contact');
  record(world.org, (held) => ({ ...held, entries: [...held.entries, { ...held.entries[0], kind: 'form', id: formid, name: 'Desk contact', table: 'contact' }] }));
  await world.org.request({ method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml', headers: {}, body: JSON.stringify({ ParameterXml: '<importexportxml><entities><entity>contact</entity></entities></importexportxml>' }) });
  const { result } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.offer, undefined);
  assert.deepEqual(tablesOf(world.org), []);
  assert.equal(world.org.metadata.tables.get('contact').Attributes.has('contoso_contactticket'), false);
  assert.equal(world.org.find('systemforms', (one) => one.name === 'Desk contact').length, 0);
});

test('our form on a table that stays is in no record, and is asked for once; a record of an older version without dashboards and buttons is read', async () => {
  const world = await built(specOf(ON_CONTACT), withStockForm());
  for (const form of world.org.find('systemforms', (one) => one.objecttypecode === 'contact' && one.type === 2)) { form.formactivationstate = 1; form.isdefault = form.name === 'Contact main'; }
  await world.org.request({ method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml', headers: {}, body: JSON.stringify({ ParameterXml: '<importexportxml><entities><entity>contact</entity></entities></importexportxml>' }) });
  record(world.org, (held) => ({ ...held, entries: held.entries.filter((entry) => ['app', 'flow', 'lookup', 'many-to-many', 'table'].includes(entry.kind)) }));
  const dry = await teardown(world, false);
  assert.equal(dry.result.offer.ids.length, 1);
  assert.match(dry.result.offer.lines[0], /^1\. form "Desk contact" on contact \u2014 is deleted/);
  const { result } = await teardown(world, true, { ids: dry.result.offer.ids, digest: dry.result.offer.digest });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(tablesOf(world.org), []);
});

test('a build after something was kept works, and the app then goes', async () => {
  const world = await built();
  const view = seed(world.org, 'savedqueries', { name: 'Contacts with tickets', returnedtypecode: 'contact', querytype: 0, statecode: 0, statuscode: 1, isdefault: false, ismanaged: false, canbedeleted: { Value: true }, fetchxml: '<fetch><entity name="contact"><link-entity name="contoso_ticket"/></entity></fetch>', layoutxml: '<grid/>' });
  assert.equal((await teardown(world)).result.ok, true);
  assert.deepEqual(tablesOf(world.org), ['contoso_ticket']);
  const { result } = await world.harness.build(world.spec, {});
  assert.equal(result.ok, true, JSON.stringify(result.errors || result.error));
  world.org.rowsOf('savedqueries').delete(view.savedqueryid);
  const dry = await teardown(world, false);
  assert.equal(dry.result.offer.ids.length, 1, 'the app that is there now is not the one that the older table was made for, and the maker is asked');
  const last = await teardown(world, true, { ids: dry.result.offer.ids, digest: dry.result.offer.digest });
  assert.equal(last.result.ok, true, JSON.stringify(last.result.errors));
  assert.deepEqual(tablesOf(world.org), []);
});
