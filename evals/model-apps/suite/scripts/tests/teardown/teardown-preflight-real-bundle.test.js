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

test('on a table that goes no form is made the default; only the forms the build itself switched off are on again', async (t) => {
  for (const [off, patches] of [[false, []], [true, ['{"formactivationstate":1}']]]) {
    await t.test(off ? 'deactivateOtherMainForms' : 'an ordinary form', async () => {
      const world = await built(specOf({ forms: [{ entity: 'contoso_ticket', name: 'Desk ticket', layout: 'auto', columns: ['contoso_name'], ...(off ? { deactivateOtherMainForms: true } : {}) }] }));
      // Somebody switched the stock form off by hand: not this build's doing, so it stays off, and ours goes with the table.
      const others = mains(world.org, 'contoso_ticket').map((form) => form.name).filter((name) => name !== 'Desk ticket');
      assert.ok(others.length);
      await arrange(world.org, { table: 'contoso_ticket', off: others, byDefault: 'Desk ticket' });
      const { result, writes } = await teardown(world);
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.deepEqual(writes.filter((one) => /^PATCH \/systemforms/.test(one)).map((one) => one.replace(/^\S+ \S+ /, '')), patches);
      assert.equal(world.org.find('solutions', (one) => one.uniquename === 'ContosoDesk').length, 0, 'everything went');
    });
  }
});

const FORM = { entity: 'contact', name: 'Desk contact', layout: 'auto', columns: ['fullname'] };
const mains = (org, table = 'contact') => org.find('systemforms', (form) => form.objecttypecode === table && Number(form.type) === 2);
const stateOf = (org) => Object.fromEntries(mains(org).map((form) => [form.name, [form.formactivationstate, form.isdefault === true]]));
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
