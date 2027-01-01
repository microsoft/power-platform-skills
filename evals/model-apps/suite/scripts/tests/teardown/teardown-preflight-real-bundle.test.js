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
  world.org.answer = (req) => (req.method === 'GET' && at(req).startsWith("/EntityDefinitions(LogicalName='contoso_note')?$select=LogicalName,IsCustomEntity") ? json({ error: { code: '0x80060888', message: 'not found' } }, 404) : undefined);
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
test('forms switched on for a table that is then not deleted are switched off again, exactly those; one that can not be is named', async (t) => {
  const form = { entity: 'contoso_ticket', name: 'Desk ticket', layout: 'auto', columns: ['contoso_name'], deactivateOtherMainForms: true };
  for (const [what, refused, stopped] of [['the table is refused', false, false], ['the run stops before it', false, true], ['the switch-off is refused', true, false]]) {
    await t.test(what, async () => {
      const world = await built(specOf({ forms: [form], views: [{ entity: 'contoso_ticket', name: 'My tickets', columns: ['contoso_name'] }] }));
      // A colleague's form, switched off by hand after the build: nothing tells it from one that the build switched off.
      world.org.seedRow('systemforms', { objecttypecode: 'contoso_ticket', type: 2, name: 'Colleague', formactivationstate: 0, isdefault: false, formxml: '<form/>', ismanaged: false }, { published: true });
      const before = stateOf(world.org, 'contoso_ticket');
      assert.deepEqual([before.Information[0], before.Colleague[0]], [0, 0]);
      world.org.answer = (req) => (req.method === 'DELETE' && (stopped ? /^\/savedqueries/ : /^\/EntityDefinitions/).test(at(req)) ? json(IN_USE, 400)
        : refused && req.method === 'PATCH' && /"formactivationstate":0/.test(String(req.body)) ? json({ error: { code: '0x8004F661', message: 'You must have at least one active Main form.' } }, 400) : undefined);
      const { result, writes, text } = await teardown(world);
      assert.equal(result.ok, false);
      assert.equal(Boolean(result.survivors), stopped);
      assert.ok(!writes.some((one) => /isdefault/.test(one)));
      const after = stateOf(world.org, 'contoso_ticket');
      const on = ['Information', 'Colleague'].filter((name) => after[name][0] === 1);
      const switched = writes.filter((one) => /^PATCH \/systemforms.*"formactivationstate":1/.test(one));
      assert.equal(switched.length, 1, 'one form that is on is enough');
      assert.equal(on.length, refused ? 1 : 0);
      const named = (text.match(/form "[^"]*" of contoso_ticket \([^)]*\) was switched off before this teardown.*could not be switched off again/g) || []).map((one) => /"([^"]*)"/.exec(one)[1]);
      assert.deepEqual(named, on);
    });
  }
});

test('a flow whose switch-off got no answer is switched on again when the delete is refused, or the step says that it may be off', async (t) => {
  for (const [what, readBack, on, says] of [
    ['the row says it is off', null, 1, /switched on again, as it was/],
    ['the row can not be read', () => json({ error: { code: '0x80040220', message: 'denied' } }, 403), 0, /may be switched off.*[Ss]witch it on in Power Apps/],
  ]) {
    await t.test(what, async () => {
      const world = await built(specOf({ businessProcessFlows: [{ ...FLOW, entity: 'contoso_ticket', name: 'Handle ticket' }] }));
      const flow = () => world.org.find('workflows', (row) => row.name === 'Handle ticket' && Number(row.type) === 1)[0];
      assert.equal(flow().statecode, 1);
      let lost = false;
      world.org.answer = async (req, real) => {
        const path = at(req);
        if (!path.startsWith('/workflows')) return undefined;
        if (req.method === 'PATCH' && !lost) { await real(); lost = true; return json({ error: { code: '0x80040216', message: 'An unexpected error occurred.' } }, 500); }
        if (req.method === 'DELETE') return json(IN_USE, 400);
        return lost && readBack && req.method === 'GET' ? readBack() : undefined;
      };
      const { result } = await teardown(world);
      assert.equal(result.ok, false);
      assert.match(result.errors[0].message, says);
      assert.equal(flow().statecode, on);
      if (on) return;
      // Run again: a flow that is off already may have been switched off by the run before. It is not switched on on a guess.
      world.org.answer = (req) => (req.method === 'DELETE' && at(req).startsWith('/workflows') ? json(IN_USE, 400) : undefined);
      const again = await teardown(world);
      assert.match(again.result.errors[0].message, /was off before this teardown.*an earlier teardown may have switched it off.*[Ss]witch it on in Power Apps/);
      assert.equal(flow().statecode, 0);
    });
  }
});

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
