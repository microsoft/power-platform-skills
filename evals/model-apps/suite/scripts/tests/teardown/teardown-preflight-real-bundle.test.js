'use strict'; // @test area=teardown layer=root kind=behaviour
// What a teardown settles before its first delete (engine/teardown/preflight.js), on the real build, the real teardown and the real SDK over the fake
// lifecycle organization: a managed app or solution is refused, a main form that a staying table needs is kept with what it uses, no form of another
// maker is changed there, and the table of a process flow is named - in the dry run as in the run.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const table = (schemaName, more = {}) => ({ schemaName, displayName: schemaName.slice(8), pluralName: `${schemaName.slice(8)}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, ...more });
const CONTACT = { schemaName: 'contact', displayName: 'Contact', pluralName: 'Contacts', existing: true, primaryAttribute: { schemaName: 'fullname', displayName: 'Full Name' } };
const specOf = (parts = {}) => ({
  schemaVersion: 2, minimumPluginVersion: '2.21.0',
  solution: { uniqueName: 'ContosoDesk', displayName: 'Desk', publisherPrefix: 'contoso' },
  app: { name: 'Desk' }, entities: [table('contoso_ticket')], relationships: [], ...parts,
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_ticket', title: 'Tickets' }] }] }] },
});

// An organization whose teardown reads can be answered otherwise: `org.answer(req, real)`, or undefined for the real answer.
function organization() {
  const org = createLifecycleOrg();
  const real = org.request.bind(org);
  org.real = real;
  org.request = async (req) => (org.answer && await org.answer(req, () => real(req))) || real(req);
  return org;
}
const json = (body, statusCode = 200) => ({ statusCode, headers: { 'content-type': 'application/json; odata.metadata=minimal' }, body: JSON.stringify(body) });
async function built(spec, org = organization()) {
  const harness = createLifecycleHarness(org, makeTempDir('preflight-'));
  const { result } = await harness.build(spec, {});
  assert.equal(result.ok, true, JSON.stringify(result.errors || result.error));
  return { org, harness, spec };
}
async function teardown({ org, harness, spec }, apply = true) {
  const mark = org.mark();
  const { result, log } = await harness.teardown(spec, { apply });
  const writes = org.since(mark).filter((r) => r.method !== 'GET').map((r) => `${r.method} ${(r.path || r.url).replace(/^.*\/v9\.\d/, '')} ${r.body == null ? '' : typeof r.body === 'string' ? r.body : JSON.stringify(r.body)}`);
  return { result, writes, text: (log || []).join('\n') };
}
const both = async (world) => [await teardown(world, false), await teardown(world, true)];
// One app for the tests whose teardown is refused: each proves that nothing was sent, so the next finds it as it was.
let plainApp = null;
const plain = () => (plainApp = plainApp || built(specOf()));

for (const [what, set, name, says] of [
  ['a managed solution', 'solutions', 'solution', /Solution 'ContosoDesk' is installed here as a managed solution\..*Nothing was deleted\./],
  ['a managed app', 'appmodules', 'app', /App 'contoso_desk' is installed here as part of a managed solution\..*Nothing was deleted\./],
]) {
  test(`${what} of the spec's name is refused before anything is sent, whether or not the other is there`, async (t) => {
    const world = await plain();
    const rows = world.org.find(set, (one) => one.uniquename === (set === 'solutions' ? 'ContosoDesk' : 'contoso_desk'));
    assert.equal(rows.length, 1);
    t.after(() => { rows[0].ismanaged = false; world.org.answer = null; });
    rows[0].ismanaged = true;
    for (const other of ['there', 'absent']) {
      const otherSet = set === 'solutions' ? 'appmodules' : 'solutions';
      if (other === 'absent') world.org.answer = (req) => (req.method === 'GET' && new RegExp(`/${otherSet}[/?]`).test(req.url) ? json({ value: [] }) : undefined);
      for (const { result, writes } of await both(world)) {
        assert.equal(result.ok, false);
        assert.deepEqual(writes, [], `${name}, the other ${other}`);
        assert.match(result.errors[0].message, says);
      }
    }
  });
}

for (const [what, answered] of [
  ['without the flag', (rows) => json({ value: rows.map(({ ismanaged, ...row }) => row) })],
  ['with the flag as text', (rows) => json({ value: rows.map((row) => ({ ...row, ismanaged: 'false' })) })],
  ['refused (403)', () => json({ error: { code: '0x80040220', message: 'Principal user is missing prvReadSolution privilege' } }, 403)],
  ['that says more rows exist', () => json({ value: [], '@Microsoft.Dynamics.CRM.morerecords': true })],
  ['that counts a row it does not hold', () => json({ value: [], '@odata.count': 1 })],
  ['that is no list', () => json({})],
]) {
  test(`an answer ${what} to "is it managed" is not "no": nothing is sent, for the solution and for the app`, async (t) => {
    const world = await plain();
    t.after(() => { world.org.answer = null; });
    for (const set of ['solutions', 'appmodules']) {
      world.org.answer = async (req, real) => (req.method === 'GET' && new RegExp(`/${set}[/?].*ismanaged`).test(req.url) ? answered(JSON.parse((await real()).body).value) : undefined);
      for (const { result, writes } of await both(world)) {
        assert.equal(result.ok, false, set);
        assert.deepEqual(writes, [], set);
        assert.match(result.errors[0].message, /could not be read \(.*\)\. Nothing was deleted\. Run the teardown again\./);
      }
    }
  });
}

const FORM = { entity: 'contact', name: 'Desk contact', layout: 'auto', columns: ['fullname'] };
const mains = (org, table = 'contact') => org.find('systemforms', (form) => form.objecttypecode === table && Number(form.type) === 2);
const stateOf = (org, table) => Object.fromEntries(mains(org, table).map((form) => [form.name, [form.formactivationstate, form.isdefault === true]]));
// The main forms of a table as another maker has them: `on` and `off` by name; `byDefault` names the default one.
async function arrange(org, { table = 'contact', off = [], byDefault }) {
  for (const form of mains(org, table)) { form.formactivationstate = off.includes(form.name) ? 0 : 1; form.isdefault = form.name === byDefault; }
  const { statusCode } = await org.request({ method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml', headers: {}, body: JSON.stringify({ ParameterXml: `<importexportxml><entities><entity>${table}</entity></entities></importexportxml>` }) });
  assert.equal(statusCode, 204);
}
function withOthers(org = organization()) {
  for (const name of ['Sales contact', 'Old contact']) org.seedRow('systemforms', { objecttypecode: 'contact', type: 2, name, formactivationstate: 1, isdefault: false, formxml: '<form/>', ismanaged: true }, { published: true });
  return org;
}

test('our form is not the default and another is on: it goes, and no other form of the table is changed', async (t) => {
  const world = await built(specOf({ entities: [table('contoso_ticket'), CONTACT], forms: [FORM] }), withOthers());
  await arrange(world.org, { off: ['Old contact'], byDefault: 'Sales contact' });
  await t.test('an answer that leaves the default flag out is not "not the default": nothing is sent', async () => {
    world.org.answer = async (req, real) => (req.method === 'GET' && /\/systemforms.*isdefault/.test(req.url) ? json({ value: JSON.parse((await real()).body).value.map(({ isdefault, ...row }) => row) }) : undefined);
    for (const { result, writes } of await both(world)) {
      assert.equal(result.ok, false);
      assert.deepEqual(writes, []);
      assert.match(result.errors[0].message, /^The main forms of contact could not be read \(a row does not say what was asked for\)\. Nothing was deleted\./);
    }
    world.org.answer = null;
  });
  const { result, writes } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(writes.filter((one) => /^PATCH \/systemforms/.test(one)), []);
  const left = stateOf(world.org);
  assert.equal(left['Desk contact'], undefined);
  assert.deepEqual([left['Sales contact'], left['Old contact']], [[1, true], [0, false]]);
});

for (const [what, state, why] of [
  ['the default form', { off: [], byDefault: 'Desk contact' }, /it is the default form of contact.*Make another form the default in Power Apps, then run the teardown again/],
  ['the last form that is on', { off: ['Sales contact', 'Old contact', 'Information', 'Contact'], byDefault: 'Sales contact' }, /it is the only main form of contact that is on.*Switch another form on and publish it in Power Apps, then run the teardown again/],
]) {
  test(`${what} of a table that stays is kept and named, the run ends well, and a second teardown and the next build work`, async () => {
    const world = await built(specOf({ entities: [table('contoso_ticket'), CONTACT], forms: [FORM] }), withOthers());
    await arrange(world.org, state);
    const before = stateOf(world.org);
    const [dry, run] = await both(world);
    for (const { result, text } of [dry, run]) {
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.match(text, new RegExp(`form "Desk contact" \\(contact\\) \\(kept .*${why.source}`));
      assert.match(text, /solution ContosoDesk \(kept/);
    }
    assert.deepEqual(stateOf(world.org), before, 'no form of the table was changed');
    assert.equal(world.org.find('appmodules', () => true).length, 0, 'the app is gone');
    assert.deepEqual(run.result.stays, ['form "Desk contact" (contact)', 'solution ContosoDesk'], 'what --clear-workspace keeps the folder for');
    assert.equal(world.org.find('solutions', (one) => one.uniquename === 'ContosoDesk').length, 1, 'the solution stays with the form');
    const again = await teardown(world);
    assert.equal(again.result.ok, true, JSON.stringify(again.result.errors));
    assert.deepEqual(again.writes.filter((one) => /systemforms|solutions/.test(one)), []);

    const rebuilt = await world.harness.build(world.spec, {});
    assert.equal(rebuilt.result.ok, true, JSON.stringify(rebuilt.result.errors || rebuilt.result.error));
    assert.equal(mains(world.org).filter((form) => form.name === 'Desk contact').length, 1, 'the kept form is used again, not made twice');
    // The maker did what the line said: everything goes.
    await arrange(world.org, { byDefault: 'Sales contact' });
    const last = await teardown(world);
    assert.equal(last.result.ok, true, JSON.stringify(last.result.errors));
    assert.equal(stateOf(world.org)['Desk contact'], undefined);
    assert.equal(world.org.find('solutions', (one) => one.uniquename === 'ContosoDesk').length, 0);
  });
}

test('what a kept form uses stays with it, and with a lookup the table it points at; what it does not use goes', async () => {
  const spec = specOf({
    entities: [table('contoso_ticket'), table('contoso_note'), CONTACT],
    relationships: [{ type: 'OneToMany', referenced: 'contoso_ticket', referencing: 'contact', lookup: { schemaName: 'contoso_TicketId', displayName: 'Ticket' } }],
    webResources: [{ name: 'contoso_desk.js', displayName: 'Desk', type: 'js', content: 'var Desk={on:function(c){}};' }, { name: 'contoso_free.js', displayName: 'Free', type: 'js', content: 'var Free={};' }],
    forms: [{ ...FORM, columns: ['fullname', 'contoso_ticketid'], events: [{ event: 'onload', library: 'contoso_desk.js', function: 'Desk.on' }] }],
  });
  const world = await built(spec, withOthers());
  await arrange(world.org, { byDefault: 'Desk contact' });
  const [dry, run] = await both(world);
  for (const { result, text } of [dry, run]) {
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    for (const kept of [/web resource contoso_desk\.js \(kept — form "Desk contact" on contact stays and uses it\)/, /relationship contoso_ticket_contact \(kept/, /table contoso_ticket \(kept with its rows/]) assert.match(text, kept);
  }
  assert.ok(run.writes.some((one) => /^DELETE \/EntityDefinitions/.test(one)), 'the table it does not use goes');
  const left = JSON.stringify(world.org.inventory());
  assert.ok(left.includes('contoso_ticket_contact') && !left.includes('contoso_note'));
  assert.deepEqual(world.org.find('webresourceset', (one) => /contoso_(desk|free)\.js/.test(one.name)).map((one) => one.name), ['contoso_desk.js']);
});

test('the table of a process flow is named with its data, in the dry run and in the run', async () => {
  const flow = { entity: 'contoso_ticket', name: 'Handle ticket', stages: [{ name: 'Start', steps: [{ name: 'Name', field: 'contoso_name' }] }] };
  const [dry, run] = await both(await built(specOf({ businessProcessFlows: [flow] })));
  assert.match(dry.text, /business process flow "Handle ticket" \(contoso_ticket\) \(deletes also its table new_handleticket, which holds where every record stands in the flow\)/);
  assert.match(run.text, /business process flow "Handle ticket" \(contoso_ticket\) \(1 deleted, with its table new_handleticket, which held where every record stands in the flow\)/);
  assert.equal(run.result.ok, true, JSON.stringify(run.result.errors));
  assert.deepEqual(run.result.deleted.processFlowTables, ['new_handleticket']);
});

// A table the environment does not have: its type code cannot be resolved (400, in the base language), its definition is not there, and the list of tables has no row of it.
const NO_TABLE = { error: { code: '0x80041102', message: 'La entidad no se ha encontrado.' } };
const at = (req) => decodeURIComponent(String(req.url).replace(/\+/g, ' ')).replace(/^.*\/v9\.\d/, '');
const isListOf = (path, name) => path.startsWith('/EntityDefinitions?') && path.includes(`LogicalName eq '${name}'`);
const typedBy = (path, name) => /(?:returnedtypecode|primaryentitytypecode|objecttypecode|primaryentity) eq '/.test(path) && path.includes(`'${name}'`);
const NOTE_PARTS = {
  entities: [table('contoso_ticket'), table('contoso_note', { columns: [{ schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['Short', 'Long'] }] })],
  views: [{ entity: 'contoso_note', name: 'My notes', columns: ['contoso_name'] }],
  charts: [{ entity: 'contoso_note', name: 'Notes by kind', chartType: 'Pie', groupBy: 'contoso_kind', measure: 'count' }],
  forms: [{ entity: 'contoso_note', name: 'Desk note', layout: 'auto', columns: ['contoso_name'] }],
};
const FLOW = { entity: 'contoso_note', name: 'Handle note', stages: [{ name: 'Start', steps: [{ name: 'Name', field: 'contoso_name' }] }] };

test('an app whose table was never made, or went in an earlier run, is removed: its flow, form, chart and views are not there', async () => {
  for (const status of ['Active', 'Draft']) {
    const world = await built(specOf());
    world.spec = specOf({ ...NOTE_PARTS, businessProcessFlows: [{ ...FLOW, status }] });
    world.org.answer = (req) => {
      const path = at(req);
      if (req.method !== 'GET' || !path.includes('contoso_note')) return undefined;
      return isListOf(path, 'contoso_note') ? json({ value: [] }) : typedBy(path, 'contoso_note') ? json(NO_TABLE, 400) : path.startsWith('/EntityDefinitions(') ? json({ error: { code: '0x80060888', message: 'not found' } }, 404) : undefined;
    };
    for (const { result } of await both(world)) assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(world.org.find('solutions', (one) => one.uniquename === 'ContosoDesk').length, 0);
  }
});

test('a table that one answer does not know and the list of tables has is not gone: asked again a few times, then nothing is sent', async () => {
  const world = await built(specOf({ ...NOTE_PARTS, businessProcessFlows: [FLOW] }));
  let refusals = Infinity;
  let asked = 0;
  world.org.answer = (req) => {
    if (req.method !== 'GET' || !/^\/workflows\?\$select=workflowid,uniquename/.test(at(req)) || refusals <= 0) return undefined;
    refusals -= 1;
    asked += 1;
    return json(NO_TABLE, 400);
  };
  const refused = await teardown(world);
  assert.equal(refused.result.ok, false);
  assert.deepEqual(refused.writes, []);
  assert.equal(asked, 4, 'a bounded number of times');
  // Nor is it when its definition answers 404: a gateway gives one too.
  const answer = world.org.answer;
  world.org.answer = (req) => (req.method === 'GET' && at(req).startsWith("/EntityDefinitions(LogicalName='contoso_note')?$select=LogicalName,MetadataId") ? json({ error: { code: '0x80060888', message: 'not found' } }, 404) : undefined);
  const missed = await teardown(world);
  assert.match(missed.result.errors[0].message, /its definition is not found, and the list of tables has it/);
  assert.deepEqual(missed.writes, []);
  world.org.answer = answer;
  refusals = 2; // the answers of the seconds after a delete: they go back and forth
  const { result, text } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.match(text, /with its table new_handlenote/);
});

test('a form that one read shows and the next one misses is asked for again, not a reason to refuse', async () => {
  const world = await built(specOf({ entities: [table('contoso_ticket'), CONTACT], forms: [FORM] }), withOthers());
  await arrange(world.org, { byDefault: 'Desk contact' });
  let missed = 1;
  world.org.answer = async (req, real) => {
    if (req.method !== 'GET' || !/^\/systemforms.*isdefault/.test(at(req)) || missed-- <= 0) return undefined;
    return json({ value: JSON.parse((await real()).body).value.filter((row) => !/Desk/.test(row.name || '') && row.isdefault !== true) });
  };
  const { result, text } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.match(text, /form "Desk contact" \(contact\) \(kept/);
});

test('of two forms of ours that are the only ones on, one stays: the default one, else the first of the spec; the other goes, and no form is switched on', async () => {
  const CALL = { ...FORM, name: 'Call contact' };
  for (const [byDefault, stays, goes] of [[undefined, 'Desk contact', 'Call contact'], ['Call contact', 'Call contact', 'Desk contact']]) {
    const world = await built(specOf({ entities: [table('contoso_ticket'), CONTACT], forms: [FORM, CALL] }), withOthers());
    const others = mains(world.org).map((form) => form.name).filter((name) => ![FORM.name, CALL.name].includes(name));
    await arrange(world.org, { off: others, byDefault });
    // What Dataverse does with the delete of the last main form that is on.
    world.org.answer = (req) => {
      const id = req.method === 'DELETE' && (/^\/systemforms\(([^)]+)\)/.exec(at(req)) || [])[1];
      const on = id ? mains(world.org).filter((form) => form.formactivationstate === 1) : [];
      return id && on.length === 1 && on[0].formid === id ? json({ error: { code: '0x8004F661', message: 'You must have at least one active Main form.' } }, 400) : undefined;
    };
    const before = stateOf(world.org);
    const [dry, run] = await both(world);
    for (const { result, text } of [dry, run]) {
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.match(text, new RegExp(`form "${stays}" \\(contact\\) \\(kept`));
      assert.doesNotMatch(text, new RegExp(`form "${goes}" \\(contact\\) \\(kept`));
    }
    delete before[goes];
    assert.deepEqual(stateOf(world.org), before);
  }
});

const IN_USE = { error: { code: '0x8004f01f', message: 'The component cannot be deleted because it is referenced by 2 other components.' } };
test('the solution step deletes only a solution that it reads as unmanaged, whatever was true before the run', async (t) => {
  for (const [what, change, ok, says] of [
    ['installed as managed meanwhile', (row) => { row.ismanaged = true; }, true, /solution ContosoDesk \(.*installed as managed.*would also remove its tables and their rows.*Power Apps.*\)/],
    ['an answer without the flag', null, false, /solution ContosoDesk.*does not say whether it is managed.*is kept/],
  ]) {
    await t.test(what, async () => {
      const world = await built(specOf());
      let deleting = false;
      const solution = world.org.find('solutions', (one) => one.uniquename === 'ContosoDesk')[0];
      world.org.answer = async (req, real) => {
        if (req.method === 'DELETE' && !deleting) { deleting = true; if (change) change(solution); }
        if (change || !deleting || req.method !== 'GET' || !/\/solutions\?/.test(req.url)) return undefined;
        return json({ value: JSON.parse((await real()).body).value.map(({ ismanaged, ...row }) => row) });
      };
      const { result, writes, text } = await teardown(world);
      assert.equal(result.ok, ok, JSON.stringify(result.errors));
      assert.ok(writes.some((one) => /^DELETE \/EntityDefinitions/.test(one)), 'the steps before it ran');
      assert.deepEqual(writes.filter((one) => /solution/i.test(one)), []);
      assert.match(text, says);
    });
  }
});

test('a view that came with its table is left to it: it goes with a table that goes, stays on one that stays, and the teardown goes on', async () => {
  const refusal = { error: { code: '0x8004022f', message: 'System-defined views cannot be deleted.' } };
  const view = (entity, name, column) => ({ entity, name, columns: [column] });
  const world = await built(specOf({ entities: [table('contoso_ticket'), CONTACT], views: [view('contoso_ticket', 'Active tickets', 'contoso_name'), view('contoso_ticket', 'My tickets', 'contoso_name'), view('contact', 'Active Contacts', 'fullname')] }));
  const stock = world.org.find('savedqueries', (row) => /^Active (tickets|Contacts)$/.test(row.name)).map((row) => row.savedqueryid.toLowerCase());
  assert.equal(stock.length, 2, 'the build took the stock views over');
  world.org.answer = (req) => (req.method === 'DELETE' && stock.some((id) => req.url.toLowerCase().includes(`savedqueries(${id})`)) ? json(refusal, 400) : undefined);
  const { result, text } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.match(text, /view "Active tickets" \(contoso_ticket\) \(0 deleted, 1 left to its table: the view came with the table, and goes or stays with it\)/);
  assert.deepEqual(world.org.find('savedqueries', (row) => /^(Active|My) (tickets|Contacts)$/.test(row.name)).map((row) => row.name), ['Active Contacts']);
  assert.equal(world.org.find('solutions', (one) => one.uniquename === 'ContosoDesk').length, 0, 'the steps after it ran');
  assert.equal((await teardown(world)).result.ok, true, 'and so does a teardown run again');

  // The same words under another code are another failure: the run stops there, as before.
  const other = await built(specOf({ views: [view('contoso_ticket', 'My tickets', 'contoso_name')] }));
  other.org.answer = (req) => (req.method === 'DELETE' && /savedqueries\(/.test(req.url) ? json({ error: { ...refusal.error, code: '0x80040265' } }, 400) : undefined);
  const stopped = await teardown(other);
  assert.equal(stopped.result.ok, false);
  assert.equal(other.org.find('solutions', (one) => one.uniquename === 'ContosoDesk').length, 1);
});

// What Dataverse refuses of a delete, over the forms as saved and as published (the facts are measured live): the last main form that is on of a table; a view
// or a quick view form that a form shows; a relationship that a form uses; and a table while another table's lookup points at it or another table's form shows it.
function asDataverse(org, more = () => undefined) {
  const inUse = (what) => json({ error: { code: '0x8004f01f', message: `The ${what} component cannot be deleted because it is referenced by 1 other components.` } }, 400);
  org.answer = async (req, real) => {
    const own = await more(req, real);
    if (own) return own;
    if (req.method !== 'DELETE') return undefined;
    const path = at(req);
    const id = (/\(([0-9a-f-]{36})\)/i.exec(path) || [])[1];
    const rows = async (layer) => JSON.parse((await org.real({ method: 'GET', url: `https://contoso.crm.dynamics.com/api/data/v9.0/systemforms${layer}?$select=formid,objecttypecode,type,formactivationstate,formxml`, headers: {} })).body).value;
    const forms = [...await rows('/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()'), ...await rows('')].map((form) => ({ ...form, xml: String(form.formxml).toLowerCase() }));
    const shownBy = (text, but = () => false) => forms.some((form) => !but(form) && form.xml.includes(String(text).toLowerCase()));
    if (path.startsWith('/systemforms(')) {
      const form = forms.find((one) => one.formid === id);
      if (!form) return undefined;
      const on = new Set(forms.filter((one) => one.objecttypecode === form.objecttypecode && Number(one.type) === 2 && one.formactivationstate === 1).map((one) => one.formid));
      if (Number(form.type) === 2 && on.size === 1 && on.has(id)) return json({ error: { code: '0x8004F661', message: 'You must have at least one active Main form.' } }, 400);
      return shownBy(id, (one) => one.formid === id) ? inUse('SystemForm') : undefined;
    }
    if (path.startsWith('/savedqueries(')) return shownBy(id) ? inUse('SavedQuery') : undefined;
    const relationships = [...org.metadata.relationships.values()];
    if (path.startsWith('/RelationshipDefinitions(')) {
      const gone = relationships.find((one) => String(one.MetadataId).toLowerCase() === String(id).toLowerCase());
      return gone && (shownBy(gone.SchemaName) || (gone.ReferencingAttribute && shownBy(`"${gone.ReferencingAttribute}"`))) ? inUse('EntityRelationship') : undefined;
    }
    const table = (/^\/EntityDefinitions\(LogicalName='(\w+)'\)/.exec(path) || [])[1];
    if (!table) return undefined;
    const pointed = relationships.some((one) => one.ReferencedEntity === table && one.ReferencingEntity !== table && /^contoso_/.test(one.SchemaName));
    const others = (form) => form.objecttypecode === table;
    const views = org.find('savedqueries', (view) => view.returnedtypecode === table).map((view) => view.savedqueryid);
    const quick = forms.filter((form) => form.objecttypecode === table && Number(form.type) !== 2).map((form) => form.formid);
    return pointed || [...views, ...quick].some((one) => shownBy(one, others)) ? inUse('Entity') : undefined;
  };
}
const asColleague = async (org, set, id, body) => { const { statusCode } = await org.real({ method: 'PATCH', url: `https://contoso.crm.dynamics.com/api/data/v9.0/${set}(${id})`, headers: {}, body: JSON.stringify(body) }); assert.ok(statusCode < 300, String(statusCode)); };
const publishTable = async (org, name) => { const { statusCode } = await org.real({ method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml', headers: {}, body: JSON.stringify({ ParameterXml: `<importexportxml><entities><entity>${name}</entity></entities></importexportxml>` }) }); assert.ok(statusCode < 300, String(statusCode)); };
const formWrites = (writes) => writes.filter((one) => /^PATCH \/systemforms/.test(one));
// A parent with a sub-grid of its child, each with a form that is the only one on: neither table can go first.
const PARENT = {
  entities: [table('contoso_ticket'), table('contoso_note')],
  relationships: [{ type: 'OneToMany', referenced: 'contoso_ticket', referencing: 'contoso_note', lookup: { schemaName: 'contoso_TicketId', displayName: 'Ticket' } }],
  views: [{ entity: 'contoso_note', name: 'Open notes', columns: ['contoso_name'] }],
  forms: [
    { entity: 'contoso_ticket', name: 'Desk ticket', layout: 'auto', columns: ['contoso_name'], deactivateOtherMainForms: true, subgrids: [{ childEntity: 'contoso_note', view: 'Open notes', label: 'Notes' }] },
    { entity: 'contoso_note', name: 'Desk note', layout: 'auto', columns: ['contoso_name', 'contoso_ticketid'], deactivateOtherMainForms: true },
  ],
};

for (const both of [true, false]) test(`two tables that hold each other through our ${both ? 'two forms, each the only one' : 'form, the only one of the parent'} that is on, go completely: our own form is emptied, and no other form is written`, async () => {
  const world = await built(specOf({ ...PARENT, forms: PARENT.forms.map((form, i) => (i && !both ? { ...form, deactivateOtherMainForms: false } : form)) }));
  const ours = mains(world.org, 'contoso_ticket').find((form) => form.name === 'Desk ticket').formid;
  // The form as a maker of another language has it: what is written keeps to that language.
  await asColleague(world.org, 'systemforms', ours, { formxml: mains(world.org, 'contoso_ticket').find((form) => form.formid === ours).formxml.replace(/languagecode="1033"/g, 'languagecode="1031"') });
  await publishTable(world.org, 'contoso_ticket');
  asDataverse(world.org);
  const { result, writes } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const languages = [...new Set(formWrites(writes).join('').match(/languagecode=\\?"\d+/g).map((one) => one.slice(-4)))];
  assert.deepEqual(languages, ['1031']);
  assert.deepEqual(formWrites(writes).map((one) => one.includes(ours) && /^PATCH \S+ \{"formxml":/.test(one)), [true]);
  assert.deepEqual([...world.org.metadata.tables.keys()].filter((name) => /^contoso_/.test(name)), []);
  assert.equal(world.org.find('solutions', (one) => one.uniquename === 'ContosoDesk').length, 0);
});

test('what the only form that is on shows of another table goes after its table, and no form is written; it stays when that table does', async () => {
  const world = await built(specOf({
    entities: [table('contoso_client'), table('contoso_ticket')],
    relationships: [{ type: 'OneToMany', referenced: 'contoso_client', referencing: 'contoso_ticket', lookup: { schemaName: 'contoso_ClientId', displayName: 'Client' } }],
    forms: [
      { entity: 'contoso_client', name: 'Client card', formType: 'QuickView', columns: ['contoso_name'] },
      { entity: 'contoso_ticket', name: 'Desk ticket', layout: 'auto', columns: ['contoso_name', 'contoso_clientid'], deactivateOtherMainForms: true, quickViews: [{ lookup: 'contoso_clientid', targetEntity: 'contoso_client', form: 'Client card' }] },
    ],
  }));
  const sent = [];
  let refuses = true;
  asDataverse(world.org, (req) => {
    if (req.method === 'DELETE') sent.push(at(req));
    return refuses && req.method === 'DELETE' && at(req).startsWith("/EntityDefinitions(LogicalName='contoso_ticket')") ? json(IN_USE, 400) : undefined;
  });
  const card = world.org.find('systemforms', (form) => form.name === 'Client card')[0].formid;
  const first = await teardown(world);
  assert.equal(first.result.ok, false);
  assert.match(first.text, /form "Client card" \(contoso_client\) \(kept \u2014 form "Desk ticket" of contoso_ticket stays and uses it\)/);
  assert.match(first.text, /table contoso_client \(kept \u2014 /);
  assert.ok(!sent.some((path) => path.includes(card) || path.includes('contoso_client')), sent.join('\n'));
  refuses = false;
  const { result, writes } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(formWrites([...first.writes, ...writes]), []);
  assert.deepEqual([...world.org.metadata.tables.keys()].filter((name) => /^contoso_/.test(name)), []);
  assert.equal(world.org.find('solutions', (one) => one.uniquename === 'ContosoDesk').length, 0);
});

const contentsOf = async (org, id) => { const out = []; for (const layer of ['/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()', '']) out.push(...JSON.parse((await org.real({ method: 'GET', url: `https://contoso.crm.dynamics.com/api/data/v9.0/systemforms${layer}?$select=formid,formxml&$filter=formid eq ${id}`, headers: {} })).body).value.map((row) => row.formxml)); return out; };
test('a colleague\'s form that is off is never switched on, also when the table is then refused; our emptied form gets its content back', async () => {
  const world = await built(specOf({
    ...PARENT,
    webResources: [{ name: 'contoso_desk.js', displayName: 'Desk', type: 'js', content: 'var Desk={on:function(c){}};' }],
    forms: PARENT.forms.map((form, i) => (i ? form : { ...form, events: [{ event: 'onload', library: 'contoso_desk.js', function: 'Desk.on' }] })),
  }));
  const ours = mains(world.org, 'contoso_ticket').find((form) => form.name === 'Desk ticket').formid;
  const content = await contentsOf(world.org, ours);
  world.org.seedRow('systemforms', { objecttypecode: 'contoso_ticket', type: 2, name: 'Colleague', formactivationstate: 0, isdefault: false, formxml: '<form/>', ismanaged: false }, { published: true });
  const before = stateOf(world.org, 'contoso_ticket');
  asDataverse(world.org, (req) => (req.method === 'DELETE' && at(req).startsWith("/EntityDefinitions(LogicalName='contoso_ticket')") ? json(IN_USE, 400) : undefined));
  const { result, writes, text } = await teardown(world);
  assert.equal(result.ok, false);
  assert.ok(!writes.some((one) => /formactivationstate|isdefault/.test(one)), formWrites(writes).join('\n'));
  assert.deepEqual(stateOf(world.org, 'contoso_ticket'), before);
  assert.match(text, /form "Desk ticket" of contoso_ticket was emptied .*the table stays\. Its content was put back and published, but for what this run has deleted of what it showed; a build puts that back/);
  assert.match(text, /web resource contoso_desk\.js \(kept \u2014 form "Desk ticket" of contoso_ticket stays and uses it\)/);
  assert.equal(world.org.find('webresourceset', (one) => one.name === 'contoso_desk.js').length, 1);
  // All of it but the sub-grid, whose view and relationship are gone by then, saved and published.
  const bare = content[0].replace(/<control\s(?:[^>]*?\/>|[\s\S]*?<\/control>)/gi, (control) => (/<ViewId>/i.test(control) ? '' : control));
  assert.notEqual(bare, content[0]);
  assert.deepEqual(await contentsOf(world.org, ours), [bare, bare]);
  // A build after that goes through.
  world.org.answer = null;
  const again = (await world.harness.build(world.spec, {})).result;
  assert.equal(again.ok, true, JSON.stringify(again.errors || again.error));
  const notes = world.org.find('savedqueries', (view) => view.name === 'Open notes')[0].savedqueryid;
  assert.ok(mains(world.org, 'contoso_ticket').find((form) => form.name === 'Desk ticket').formxml.toLowerCase().includes(notes));
});

const TICKET = (req) => req.method === 'DELETE' && at(req).startsWith("/EntityDefinitions(LogicalName='contoso_ticket')");
const isFormWrite = (req) => req.method === 'PATCH' && at(req).startsWith('/systemforms(');
const isOwnPublish = (req) => req.method === 'POST' && /\/PublishXml/.test(req.url) && /contoso_ticket<\/entity>/.test(String(req.body));
// As Dataverse now and then does (measured live): the text that is written is kept, but for one label, which it stores as "".
const blankLabelOn = (nth) => { let n = 0; return (req) => { if (TICKET(req)) return json(IN_USE, 400); if (isFormWrite(req) && (n += 1) === nth) req.body = JSON.stringify({ formxml: JSON.parse(req.body).formxml.replace(/(<label [^<>]*?description=")[^"]+/, '$1') }); return undefined; }; };
const THEIRS = '<form><tabs><!-- theirs --></tabs></form>';
// A colleague saves the form right before the `nth` write of it is read for, or right after it.
const savesAround = (org, ours, nth, when, formxml = () => THEIRS) => {
  let n = 0;
  return async (req, real) => {
    if (TICKET(req)) return json(IN_USE, 400);
    if (isFormWrite(req)) n += 1;
    if (when === 'before' && n === nth - 1 && /savedqueryvisualizations.*componentstate ne 0/.test(at(req))) { n = nth; await asColleague(org, 'systemforms', ours, { formxml: formxml() }); }
    if (when !== 'after' || !isFormWrite(req) || n !== nth) return undefined;
    const answer = await real();
    await asColleague(org, 'systemforms', ours, { formxml: formxml() });
    return answer;
  };
};
for (const [what, arrange, says, kept] of [
  ['somebody changed the emptied form meanwhile: it is left as it is', (org, ours) => async (req) => { if (!TICKET(req)) return undefined; await asColleague(org, 'systemforms', ours, { formxml: '<form><tabs><!-- theirs --></tabs></form>' }); return json(IN_USE, 400); }, /was emptied .*could NOT be put back \(it is no longer as this teardown left it, so it is left as it is\)/, (now) => /theirs/.test(now[0])],
  ['somebody saved it right after the emptying: theirs is not written over, and not published', (org, ours) => { let first = true; return async (req, real) => { if (TICKET(req)) return json(IN_USE, 400); if (!first || req.method !== 'PATCH' || !at(req).startsWith('/systemforms(')) return undefined; first = false; const answer = await real(); await asColleague(org, 'systemforms', ours, { formxml: '<form><tabs><!-- theirs --></tabs></form>' }); return answer; }; }, /could not be emptied \(somebody changed it meanwhile\)/, (now, before) => /theirs/.test(now[0]) && now[1] === before[1]],
  ['another form of the table has a change that is not published: nothing is written or published', (org) => { const theirs = org.seedRow('systemforms', { objecttypecode: 'contoso_ticket', type: 7, name: 'Quick', formactivationstate: 1, isdefault: false, formxml: '<form/>', ismanaged: false }, { published: true }); return asColleague(org, 'systemforms', theirs.formid, { formxml: '<form><tabs/></form>' }).then(() => (req) => (TICKET(req) ? json(IN_USE, 400) : undefined)); }, /could not be emptied \(contoso_ticket has changes that are saved and not published: form "Quick"\)/, (now, before, writes) => now[0] === before[0] && now[1] === before[1] && !writes.some((one) => /contoso_ticket<\/entity>/.test(one))],
  ['the emptying got no answer, and Dataverse keeps it in another spelling: nothing is claimed', (org, ours) => { let lost = false; return async (req, real) => { if (TICKET(req)) return json(IN_USE, 400); if (lost || req.method !== 'PATCH' || !at(req).startsWith('/systemforms(')) return undefined; lost = true; await asColleague(org, 'systemforms', ours, { formxml: JSON.parse(req.body).formxml.replace(/ \/>/g, '/>') }); throw new Error('socket hang up'); }; }, /was to be emptied for the delete of its table, which stays, and whether it was is not known \(no answer came: .*look at it in Power Apps/, (now, before) => now[0] !== before[0]],
  ['the emptying got no answer, and had been done', (org) => { let lost = false; return async (req, real) => { if (TICKET(req)) return json(IN_USE, 400); if (lost || req.method !== 'PATCH' || !at(req).startsWith('/systemforms(')) return undefined; lost = true; await real(); throw new Error('socket hang up'); }; }, /was emptied .*Its content was put back and published/, (now, before) => now[0] === before[0] && now[1] === before[1]],
  ['the form had a change that is not published: it is not emptied', (org, ours) => asColleague(org, 'systemforms', ours, { formxml: mains(org, 'contoso_ticket').find((form) => form.formid === ours).formxml.replace('Notes', 'Our notes') }).then(() => (req) => (TICKET(req) ? json(IN_USE, 400) : undefined)), /could not be emptied \(it has a change that is saved and not published\)/, (now, before) => now[0] === before[0] && now[1] === before[1]],
  ['somebody published a change just before the emptying: nothing is written', (org, ours) => { let first = true; return async (req) => { if (TICKET(req)) return json(IN_USE, 400); if (!first || req.method !== 'PATCH' || !at(req).startsWith('/systemforms(')) return undefined; first = false; await asColleague(org, 'systemforms', ours, { formxml: '<form><tabs><!-- theirs --></tabs></form>' }); await publishTable(org, 'contoso_ticket'); return undefined; }; }, /could not be emptied \(somebody changed it meanwhile\)/, (now) => now.every((xml) => /theirs/.test(xml))],
  ['Dataverse stored a label of the emptied form as "": it is still ours, and gets its content back', () => blankLabelOn(1), /was emptied .*Its content was put back and published/, (now) => now[0] === now[1] && /contoso_name/.test(now[0]) && !/6d1f0000/.test(now[0])],
  ['somebody gave a label of the emptied form other words: that is his, and is left', (org, ours) => async (req) => { if (!TICKET(req)) return undefined; const [now] = await contentsOf(org, ours); await asColleague(org, 'systemforms', ours, { formxml: now.replace('description="General"', 'description="Theirs"') }); return json(IN_USE, 400); }, /could NOT be put back \(it is no longer as this teardown left it/, (now) => /description="Theirs"/.test(now[0]) && !/Theirs/.test(now[1])],
  ['somebody saved it right before the emptying: nothing is written', (org, ours) => savesAround(org, ours, 1, 'before'), /could not be emptied \(somebody changed it meanwhile\)/, (now, before, writes) => now[0] === THEIRS && now[1] === before[1] && !/6d1f0000/.test(writes.join(''))],
  ['somebody saved it right after its content was put back: theirs is not published, and the run does not claim otherwise', (org, ours) => savesAround(org, ours, 2, 'after'), /could NOT be put back \(somebody saved it at the same moment, and what is saved now is theirs: it was not published\)/, (now) => now[0] === THEIRS && !/theirs/.test(now[1])],
  ['Dataverse stored a label of the content as "" when it was put back: it is published, and the label is named', () => blankLabelOn(2), /Its content was put back and published.*\. Dataverse left a label of it blank: look at its labels in Power Apps/, (now) => now[0] === now[1] && /description=""/.test(now[0])],
  ['another app uses the other table, so nothing can go: it is neither emptied nor filled again', (org) => { const note = org.metadata.tables.get('contoso_note').MetadataId.toLowerCase(); return (req) => (TICKET(req) ? json(IN_USE, 400) : req.method === 'GET' && at(req).toLowerCase().startsWith(`/retrievedependenciesfordelete(objectid=${note},componenttype=1)`) ? json({ value: [{ dependentcomponenttype: 80, dependentcomponentobjectid: 'dddddddd-0000-4000-8000-000000000001' }] }) : undefined); }, /table contoso_note \(kept with its rows \u2014 .* uses it/, (now, before, writes) => now[0] === before[0] && now[1] === before[1] && !formWrites(writes).length && !writes.some((one) => /contoso_ticket<\/entity>/.test(one))],
  ['another publish was running when it was to be published: it is sent again after a wait', () => { let locked = true; return (req) => { if (TICKET(req)) return json(IN_USE, 400); if (!locked || !isOwnPublish(req)) return undefined; locked = false; return json({ error: { code: '0x80071151', message: 'Cannot start the requested operation [Publish] because there is another [Publish] running at this moment.' } }, 429); }; }, /was emptied .*Its content was put back and published/, (now) => now[0] === now[1] && /contoso_name/.test(now[0]) && !/6d1f0000/.test(now[0])],
  ['putting it back is refused', () => { let n = 0; return (req) => { if (TICKET(req)) return json(IN_USE, 400); return req.method === 'PATCH' && at(req).startsWith('/systemforms(') && (n += 1) === 2 ? json({ error: { code: '0x80040220', message: 'missing prvWriteForm' } }, 403) : undefined; }; }, /was emptied .*could NOT be put back \(missing prvWriteForm\): look at it in Power Apps, or build the app again/, () => true],
]) test(`an emptied form whose table stays - ${what}`, async () => {
  const world = await built(specOf(PARENT));
  const ours = mains(world.org, 'contoso_ticket').find((form) => form.name === 'Desk ticket').formid;
  const answer = await arrange(world.org, ours);
  const before = await contentsOf(world.org, ours);
  asDataverse(world.org, answer);
  const { result, writes, text } = await teardown(world);
  assert.equal(result.ok, says.source.startsWith('table '), 'a table that is kept from the start is no failure');
  assert.match(text, says);
  const now = await contentsOf(world.org, ours);
  assert.ok(kept(now, before, writes), now.join('\n'));
});

for (const blank of [false, true]) test(`a form that an earlier teardown emptied and could not fill again is named by the next one${blank ? ', also when Dataverse blanked a label of the saved one alone' : ''}`, async () => {
  const world = await built(specOf(PARENT));
  let n = 0;
  asDataverse(world.org, (req) => (TICKET(req) ? json(IN_USE, 400) : isFormWrite(req) && (n += 1) === 2 ? json({ error: { code: '0x80040220', message: 'missing prvWriteForm' } }, 403) : undefined));
  assert.match((await teardown(world)).text, /could NOT be put back \(missing prvWriteForm\)/);
  if (blank) {
    const ours = mains(world.org, 'contoso_ticket').find((form) => form.name === 'Desk ticket').formid;
    await asColleague(world.org, 'systemforms', ours, { formxml: (await contentsOf(world.org, ours))[0].replace('description="General"', 'description=""') });
    const [saved, published] = await contentsOf(world.org, ours);
    assert.ok(saved !== published && /description=""/.test(saved));
  }
  const { text, writes } = await teardown(world);
  assert.match(text, /form "Desk ticket" of contoso_ticket is still as an earlier teardown left it, with nothing but the name, and its table stays: build the app again to fill it/);
  assert.deepEqual(formWrites(writes), []);
});

// Somebody's change that is saved and not published, on a table whose stock views the run would reset and whose publish it would send.
const LINKED = { entities: [table('contoso_ticket'), table('contoso_note')], relationships: PARENT.relationships, forms: [{ entity: 'contoso_note', name: 'Desk note', layout: 'auto', columns: ['contoso_name'] }] };
const NOTE = (req) => req.method === 'DELETE' && at(req).startsWith("/EntityDefinitions(LogicalName='contoso_note')");
const stockView = (org) => org.find('savedqueries', (view) => view.returnedtypecode === 'contoso_note' && /contoso_ticketid/.test(view.layoutxml))[0];
const bothLayers = async (org, set, id, column) => { const out = []; for (const layer of ['/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()', '']) out.push(JSON.parse((await org.real({ method: 'GET', url: `https://contoso.crm.dynamics.com/api/data/v9.0/${set}${layer}?$select=${column}&$filter=${set === 'systemforms' ? 'formid' : 'savedqueryid'} eq ${id}`, headers: {} })).body).value[0][column]); return out; };
for (const [what, change] of [
  ['a form', (org) => ['systemforms', org.seedRow('systemforms', { objecttypecode: 'contoso_note', type: 2, name: 'Theirs', formactivationstate: 1, isdefault: false, formxml: '<form/>', ismanaged: false }, { published: true }).formid, 'formxml', THEIRS, /form "Theirs"/]],
  ['one of the stock views that would be reset', (org) => { const view = stockView(org); return ['savedqueries', view.savedqueryid, 'layoutxml', view.layoutxml.replace('width="', 'width="1'), new RegExp(`view "${view.name}"`)]; }],
]) {
  test(`a saved, unpublished change of ${what} on a table that stays is neither published nor written over, and is named`, async () => {
    const world = await built(specOf(LINKED));
    const [set, id, column, theirs, named] = change(world.org);
    const [, live] = await bothLayers(world.org, set, id, column);
    await asColleague(world.org, set, id, { [column]: theirs });
    asDataverse(world.org, (req) => (NOTE(req) ? json(IN_USE, 400) : undefined));
    const { result, writes, text } = await teardown(world);
    assert.equal(result.ok, false);
    assert.deepEqual(await bothLayers(world.org, set, id, column), [theirs, live], writes.join('\n'));
    assert.ok(!writes.some((one) => /^PATCH \/savedqueries|contoso_note<\/entity>/.test(one)), writes.join('\n'));
    const line = text.split('\n').find((one) => one.includes('reset default views for contoso_note')) || '';
    assert.match(line, named);
    assert.match(line, /kept as they are/);
    assert.match(text, /relationship contoso_ticket_contoso_note \(kept for now \u2014 it goes with table contoso_note\. Should that stay: .*Publish or undo them in Power Apps/);
  });
}
test('the same on a table that goes: nothing is published, the lookup goes with the table, and the app goes in one run', async () => {
  const world = await built(specOf(LINKED));
  await asColleague(world.org, 'savedqueries', stockView(world.org).savedqueryid, { layoutxml: stockView(world.org).layoutxml.replace('width="', 'width="1') });
  asDataverse(world.org);
  const { result, writes } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.ok(!writes.some((one) => /PublishXml/.test(one)), writes.join('\n'));
  assert.deepEqual([...world.org.metadata.tables.keys()].filter((name) => /^contoso_/.test(name)), []);
  assert.equal((await teardown(world)).result.ok, true);
});
test('whether a table has such a change can not be read: nothing of it is written or published', async () => {
  const world = await built(specOf(LINKED));
  asDataverse(world.org, (req) => (req.method === 'GET' && /^\/savedqueries\/.*componentstate ne 0/.test(at(req)) ? json({ error: { code: '0x80040220', message: 'missing prvReadQuery' } }, 403) : undefined));
  const { result, writes, text } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.ok(!writes.some((one) => /^PATCH \/savedqueries|PublishXml/.test(one)), writes.join('\n'));
  assert.match(text, /reset default views for contoso_note .*could not be read \(.*missing prvReadQuery/);
});

test('when Dataverse refuses to empty our own form, no other form is written for it, and the run says what to do', async () => {
  const world = await built(specOf(PARENT));
  asDataverse(world.org, (req) => (req.method === 'PATCH' && at(req).startsWith('/systemforms(') ? json({ error: { code: '0x80048417', message: 'The form XML is not valid.' } }, 400) : undefined));
  const { result, writes, text } = await teardown(world);
  assert.equal(result.ok, false);
  assert.deepEqual(formWrites(writes), [], 'the refused one is not listed');
  assert.match(text, /form "Desk ticket" of contoso_ticket shows what has to be deleted before its table, and could not be emptied \(.*not valid.*\): take the sub-grids off it/);
  assert.equal(world.org.find('solutions', (one) => one.uniquename === 'ContosoDesk').length, 1);
  world.org.answer = null;
  asDataverse(world.org);
  assert.equal((await teardown(world)).result.ok, true, 'and once it can be, the next run finishes');
});

// A build by 2.4.0 replaced the columns of stock views of a table it only added a lookup to by the name and the lookup (measured live).
test('a lookup that stands on stock views of a table that stays is taken out of them, and only that; anything else that holds it is left and named', async (t) => {
  const LAYOUT = (...columns) => `<grid name="resultset" object="2"><row name="result" id="contactid">${columns.map((name) => `<cell name="${name}" width="150" />`).join('')}</row></grid>`;
  const FETCH = (...columns) => `<fetch><entity name="contact">${columns.map((name) => `<attribute name="${name}" />`).join('')}</entity></fetch>`;
  const viewOf = (org, name) => org.find('savedqueries', (one) => one.returnedtypecode === 'contact' && one.name === name)[0].savedqueryid;
  const isMarkRead = (req, set) => req.method === 'GET' && at(req).startsWith(`/${set}/`) && /componentstate ne 0/.test(at(req));
  for (const [what, view, goes, arrange = null, says = null, parts = {}] of [
    ['stock views alone', {}, true],
    ['stock views, and a view of the app that this run has deleted and nothing has published yet', {}, true, (org) => { const ours = viewOf(org, 'Our contacts'); return (req) => (isMarkRead(req, 'savedqueries') ? json({ value: [{ savedqueryid: ours, name: 'Our contacts', componentstate: 3 }] }) : undefined); }, null, { views: [{ entity: 'contact', name: 'Our contacts', columns: ['fullname'] }] }],
    ['a form of the table that a colleague saved and did not publish', {}, false, (org) => asColleague(org, 'systemforms', org.seedRow('systemforms', { objecttypecode: 'contact', type: 2, name: 'Sales', formactivationstate: 1, isdefault: true, formxml: '<form/>', ismanaged: false }, { published: true }).formid, { formxml: '<form><tabs/></form>' }), /nothing was changed there: contact has changes that are saved and not published, .*: form "Sales"\. Publish or undo them/],
    ['the very view, which a colleague changed and did not publish', {}, false, (org) => asColleague(org, 'savedqueries', viewOf(org, 'Active Contacts'), { layoutxml: LAYOUT('fullname', 'contoso_ticketid', 'emailaddress1') }), /: view "Active Contacts"\. Publish or undo them/],
    ['a chart that was deleted and is still published', {}, false, () => (req) => (isMarkRead(req, 'savedqueryvisualizations') ? json({ value: [{ savedqueryvisualizationid: '00000000-0000-4000-8000-0000000000d1', name: 'By city', componentstate: 3 }] }) : undefined), /: chart "By city" \(deleted\)\. Publish or undo them/],
    ['what is not published can not be read', {}, false, () => (req) => (isMarkRead(req, 'savedqueries') ? json({ error: { code: '0x80040220', message: 'missing prvReadQuery' } }, 403) : undefined), /nothing was changed there: whether contact has changes that are saved and not published, .* could not be read \(/],
    ['a stock view that filters by it', { fetchxml: FETCH('fullname').replace('</entity>', '<filter><condition attribute="contoso_ticketid" operator="not-null" /></filter></entity>') }, false],
    ['a view of somebody else', { ismanaged: false, canbedeleted: { Value: true, CanBeChanged: true } }, false],
  ]) {
    await t.test(what, async () => {
      const world = await built(specOf({ entities: [table('contoso_ticket'), CONTACT], relationships: [{ type: 'OneToMany', referenced: 'contoso_ticket', referencing: 'contact', lookup: { schemaName: 'contoso_TicketId', displayName: 'Ticket' } }], ...parts }));
      const columns = ['fullname', 'contoso_ticketid'];
      const seed = (name, more = {}) => world.org.seedRow('savedqueries', { name, description: null, returnedtypecode: 'contact', querytype: 0, isdefault: false, isquickfindquery: false, ismanaged: true, canbedeleted: { Value: false, CanBeChanged: false }, fetchxml: FETCH(...columns), layoutxml: LAYOUT(...columns), ...more }, { published: true });
      for (const [name, more] of [['Active Contacts', {}], ['Inactive Contacts', view]]) seed(name, more);
      const shown = async (layer) => JSON.parse((await world.org.real({ method: 'GET', url: `https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries${layer}?$select=savedqueryid,name,fetchxml,layoutxml&$filter=returnedtypecode eq 'contact'`, headers: {} })).body).value;
      const holding = async () => [...await shown('/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()'), ...await shown('')].filter((row) => `${row.fetchxml}${row.layoutxml}`.includes('contoso_ticketid')).map((row) => row.savedqueryid);
      const more = arrange ? await arrange(world.org) : null;
      world.org.answer = async (req) => {
        const path = at(req);
        if (typeof more === 'function' && more(req)) return more(req);
        if (path.startsWith('/RetrieveDependenciesForDelete(') && path.includes('ComponentType=10')) return json({ value: [...new Set(await holding())].map((id) => ({ dependentcomponenttype: 26, dependentcomponentobjectid: id, requiredcomponenttype: 10 })) });
        const relationship = [...world.org.metadata.relationships.values()].find((one) => /^contoso_/.test(one.SchemaName) && one.ReferencingEntity === 'contact');
        if (req.method === 'DELETE' && ((path.startsWith('/RelationshipDefinitions(') && (await holding()).length) || (path.startsWith("/EntityDefinitions(LogicalName='contoso_ticket')") && relationship))) return json({ error: { code: '0x8004f01f', message: 'The component cannot be deleted because it is referenced by 2 other components.' } }, 400);
        return undefined;
      };
      const before = await shown('');
      const { result, writes, text } = await teardown(world);
      const viewWrites = writes.filter((one) => /^PATCH \/savedqueries/.test(one));
      if (what === 'a view of somebody else') { // what somebody else's view shows is known before the first delete (ownership.js), so nothing fails on it
        assert.equal(result.ok, true, JSON.stringify(result.errors));
        assert.match(text, /relationship contoso_\w+ \(kept \u2014 view "Inactive Contacts" on contact uses it\. In Power Apps: .*then run the teardown again\)/);
        assert.match(text, /table contoso_ticket \(kept with its rows \u2014 relationship|table contoso_ticket \(kept with its rows \u2014 lookup/);
        assert.deepEqual(writes.filter((one) => /savedqueries|RelationshipDefinitions|EntityDefinitions|PublishXml/.test(one)), []);
        return;
      }
      assert.equal(result.ok, goes, JSON.stringify(result.errors));
      if (!goes) {
        assert.deepEqual(viewWrites, []);
        assert.deepEqual(await shown(''), before);
        assert.match(JSON.stringify(result.errors), /Still referenced by: view/);
        if (says) assert.match(text, says);
        assert.ok(!writes.some((one) => /PublishXml/.test(one)), 'nothing is published');
        return;
      }
      assert.equal(viewWrites.length, 2);
      for (const row of await shown('')) assert.deepEqual([row.fetchxml, row.layoutxml], [FETCH('fullname'), LAYOUT('fullname')], row.name);
      assert.match(text, /contoso_ticketid was taken out of view "Active Contacts" of contact.*It now shows: fullname\. If columns are missing there, an early version of this tool replaced them.*Add them in Power Apps/);
      assert.equal(world.org.metadata.tables.has('contoso_ticket'), false);
      assert.equal(world.org.find('solutions', (one) => one.uniquename === 'ContosoDesk').length, 0);
    });
  }
});

const ticketFlow = (org) => org.find('workflows', (row) => row.name === 'Handle ticket' && Number(row.type) === 1)[0];
test('a flow whose delete is refused is switched on again only when this run is known to have switched it off and nobody touched it since', async (t) => {
  const refuse = (req) => (req.method === 'DELETE' && at(req).startsWith('/workflows') ? json(IN_USE, 400) : undefined);
  const switchesOff = (req) => req.method === 'PATCH' && at(req).startsWith('/workflows') && /"statecode":0/.test(String(req.body));
  const byColleague = (org) => org.real({ method: 'PATCH', url: `https://contoso.crm.dynamics.com/api/data/v9.0/workflows(${ticketFlow(org).workflowid})`, headers: {}, body: JSON.stringify({ statecode: 0, statuscode: 1 }) });
  for (const [what, answer, on, says] of [
    ['answered, and untouched', () => refuse, 1, /It is switched on again, as it was\./],
    ['answered, and then changed by somebody else', (org) => async (req) => { const refused = refuse(req); if (refused) await byColleague(org); return refused; }, 0, /somebody changed it since.*left as it is.*switch it on in Power Apps/],
    ['never arrived, and a colleague switched it off', (org) => async (req) => { if (switchesOff(req)) { await byColleague(org); return json({ error: { code: '0x80040216', message: 'An unexpected error occurred.' } }, 500); } return refuse(req); }, 0, /switch-off for the delete got no answer.*is off now.*not known.*switch it on in Power Apps/],
    ['arrived, and its answer was lost', () => async (req, real) => { if (switchesOff(req)) { await real(); return json({ error: { code: '0x80040216', message: 'An unexpected error occurred.' } }, 500); } return refuse(req); }, 0, /switch-off for the delete got no answer.*is off now.*not known.*switch it on in Power Apps/],
  ]) {
    await t.test(what, async () => {
      const world = await built(specOf({ businessProcessFlows: [{ ...FLOW, entity: 'contoso_ticket', name: 'Handle ticket' }] }));
      assert.equal(ticketFlow(world.org).statecode, 1);
      world.org.answer = answer(world.org);
      const { result } = await teardown(world);
      assert.equal(result.ok, false);
      assert.match(result.errors[0].message, says);
      assert.equal(ticketFlow(world.org).statecode, on);
    });
  }
});

test('an empty answer to one query by a table proves nothing: the run goes on when the list of tables does not have it', async () => {
  const world = await built(specOf());
  const rule = { entity: 'contoso_note', name: 'Lock note', conditions: [{ field: 'contoso_name', operator: 'ContainsData' }], actions: [{ type: 'LockUnlock', field: 'contoso_name', lock: true }] };
  world.spec = specOf({ entities: NOTE_PARTS.entities, businessRules: [rule], businessProcessFlows: [FLOW] });
  let looked = false; // the look before the first delete is over
  world.org.answer = (req) => {
    const path = at(req);
    if (req.method === 'DELETE') looked = true;
    if (req.method !== 'GET' || !path.includes('contoso_note')) return undefined;
    if (isListOf(path, 'contoso_note')) return json({ value: [] });
    if (path.startsWith('/EntityDefinitions(')) return json({ error: { code: '0x80060888', message: 'not found' } }, 404);
    if (/category eq 2/.test(path)) return json({ value: [] });
    return typedBy(path, 'contoso_note') ? (looked || !/uniquename/.test(path) ? json(NO_TABLE, 400) : json({ value: [] })) : undefined;
  };
  const { result } = await teardown(world);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(world.org.find('solutions', (one) => one.uniquename === 'ContosoDesk').length, 0);
});

test('the app that was looked at before the first delete is the app that is deleted', async (t) => {
  const isStepFind = (req) => req.method === 'GET' && /^\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=[^&]*appmoduleidunique/.test(at(req)) && /uniquename eq 'contoso_desk'/.test(at(req));
  for (const [what, change, says] of [
    ['another one has the name by then', (row) => ({ ...row, appmoduleid: '00000000-0000-4000-8000-0000000000c1' }), /is not the one that was looked at before the first delete/],
    ['it is managed by then', (row) => ({ ...row, ismanaged: true }), /installed here as part of a managed solution/],
    ['the answer does not say', ({ ismanaged, ...row }) => row, /does not say whether it is managed/],
  ]) {
    await t.test(what, async () => {
      const world = await built(specOf());
      world.org.answer = async (req, real) => (isStepFind(req) ? json({ value: JSON.parse((await real()).body).value.map(change) }) : undefined);
      const { result, writes } = await teardown(world);
      assert.equal(result.ok, false);
      assert.deepEqual(writes, []);
      assert.match(result.errors[0].message, says);
    });
  }
});

test('an empty find does not make an app that was just seen gone: it is asked for by its id', async (t) => {
  const isStepFind = (req) => req.method === 'GET' && /^\/appmodules\/[^?]*\?\$select=[^&]*appmoduleidunique,ismanaged/.test(at(req)) && /uniquename eq 'contoso_desk'/.test(at(req));
  const isExact = (req) => req.method === 'GET' && /^\/appmodules\([0-9a-f-]{36}\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)/.test(at(req)) && /ismanaged/.test(at(req));
  for (const [what, exact, ok, appLeft] of [
    ['it is there, and is deleted by that id', null, true, 0],
    ['its own 404: it is gone, and the run goes on', () => json({ error: { code: '0x80040217', message: 'appmodule With Id = x Does Not Exist' } }, 404), true, 1],
    ['another 404 is no proof', () => json({ error: { code: '0x80060888', message: 'Resource not found' } }, 404), false, 1],
    ['a failure that only speaks of 404 is no proof', () => { throw new Error('HTTP 404 from proxy: Resource not found'); }, false, 1],
    ['it can not be read', () => json({ error: { code: '0x80040216', message: 'An unexpected error occurred.' } }, 500), false, 1],
  ]) {
    await t.test(what, async () => {
      const world = await built(specOf());
      world.org.answer = (req) => (isStepFind(req) ? json({ value: [] }) : exact && isExact(req) ? exact() : undefined);
      const { result, writes } = await teardown(world);
      assert.equal(result.ok, ok, JSON.stringify(result.errors));
      assert.equal(world.org.find('appmodules', (one) => one.uniquename === 'contoso_desk').length, appLeft);
      if (!ok) {
        assert.deepEqual(writes, []);
        assert.match(result.errors[0].message, /which was there before the first delete, still is could not be read .*Nothing was deleted/);
      }
    });
  }
});
