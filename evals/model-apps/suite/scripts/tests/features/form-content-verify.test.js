'use strict'; // @test area=features layer=unit kind=behaviour
// What is on a form: when a missing part fails, when it is a warning, and when verify says that it did not compare (engine/verify/form-content-checks.js).
// Each layer's answer is given here; build/form-content-real-bundle.test.js has the same over a built app and a real build.
const test = require('node:test');
const assert = require('node:assert/strict');
const ENGINE = '../../../../../../plugins/model-apps/engine';
const { checkFormContent, readFormParts } = require(`${ENGINE}/verify/form-content-checks.js`);
const { createFormWrites, partsOfSpec } = require(`${ENGINE}/features/forms/form-parts.js`);
const { createVerifyReader } = require(`${ENGINE}/verify/verify-reader.js`);
const { renderVerification } = require(`${ENGINE}/verify/verify-console.js`);
const { READER_HOST_MEMBERS } = require(`${ENGINE}/contract/app-verify-ports.js`);

const ID = '11111111-1111-4111-8111-111111111111';
const CARD = '22222222-2222-4222-8222-222222222222';
const FIELD = '{4273EDBD-AC1D-40D3-9FB2-095C621B552D}';
const LIB = 'new_lib.js';

const field = (name, more = '') => `<row><cell id="{c-${name}}"><control id="${name}" classid="${FIELD}" datafieldname="${name}" ${more}/></cell></row>`;
const GRID = '<row><cell id="{c-g}"><control id="Tasks" classid="{E7A81278-8635-4D9E-8D4D-59480B391C5B}"><parameters><TargetEntityType>new_task</TargetEntityType><RelationshipName>new_ticket_new_task</RelationshipName></parameters></control></cell></row>';
const quickView = (id = CARD) => `<row><cell id="{c-q}"><control id="card" classid="{5C5600E0-1D6E-4205-A272-BE80DA87FD42}" datafieldname="new_ownerid"><parameters><QuickForms>&lt;QuickFormIds&gt;&lt;QuickFormId entityname="new_owner"&gt;${id}&lt;/QuickFormId&gt;&lt;/QuickFormIds&gt;</QuickForms></parameters></control></cell></row>`;
const TIMELINE = '<row><cell id="{c-t}" auto="false"><control id="notescontrol" classid="{06375649-C143-495E-A496-C962E5B4488E}" /></cell></row>';
const event = (name, attribute, ...functions) => `<event name="${name}" application="false" active="false"${attribute ? ` attribute="${attribute}"` : ''}><Handlers>${functions.map((fn) => `<Handler functionName="${fn}" libraryName="${LIB}" enabled="true" parameters="" passExecutionContext="true" />`).join('')}</Handlers></event>`;
const EVENTS = event('onchange', 'new_price', 'App.sum') + event('onchange', 'new_count', 'App.sum');
const FIELDS = ['new_name', 'new_price', 'new_count', 'new_ownerid'].map((name) => field(name)).join('');
const xmlOf = ({ fields = FIELDS, grid = GRID, card = quickView(), events = EVENTS, header = '', extra = '' } = {}) => `<form><tabs><tab name="t"><columns><column width="100%"><sections><section name="s"><rows>${fields}${grid}${card}${TIMELINE}${extra}</rows></section></sections></column></columns></tab></tabs><header id="{h}"><rows>${header}</rows></header><events>${events}</events></form>`;
const WHOLE = xmlOf();

const spec = (form = {}) => ({
  solution: { publisherPrefix: 'new' },
  entities: [
    { schemaName: 'new_ticket', primaryAttribute: { schemaName: 'new_name' }, columns: [{ schemaName: 'new_price', type: 'Money' }, { schemaName: 'new_count', type: 'Integer' }] },
    { schemaName: 'new_task', primaryAttribute: { schemaName: 'new_name' }, columns: [] }, { schemaName: 'new_owner', primaryAttribute: { schemaName: 'new_name' }, columns: [] },
  ],
  relationships: [
    { type: 'OneToMany', referenced: 'new_ticket', referencing: 'new_task', lookup: { schemaName: 'new_ticketid' } },
    { type: 'OneToMany', referenced: 'new_owner', referencing: 'new_ticket', lookup: { schemaName: 'new_ownerid' } },
  ],
  forms: [{
    entity: 'new_ticket', name: 'Ticket', subgrids: [{ childEntity: 'new_task' }], quickViews: [{ lookup: 'new_ownerid', targetEntity: 'new_owner', form: 'Card' }],
    events: ['new_price', 'new_count'].map((attribute) => ({ event: 'onchange', attribute, library: LIB, function: 'App.sum' })), ...form,
  }],
});

// Judges the form with `first` as the published answer the pass read, and `saved` and then each of `published` as the answers after that.
async function judge({ first = WHOLE, saved = first, published = [first], form, view = { id: 'v' }, again = [0, 0], ...more } = {}) {
  const asked = [];
  const answers = [...published];
  const answer = (value) => (typeof value === 'string' ? { ok: true, xml: value } : value);
  const of = spec(form);
  const out = await checkFormContent({
    spec: of, form: of.forms[0], id: ID, xml: first, tabs: [{ columns: [{ sections: [{ name: 's', rows: [] }] }] }], judged: new Set(), again,
    layer: async (id, which, afterMs) => { assert.equal(id, ID); asked.push(afterMs === undefined ? which : `${which} again`); return answer(which === 'saved' ? saved : answers.length > 1 ? answers.shift() : answers[0]); },
    quickViewId: async () => CARD, viewOf: async () => view, ...more,
  });
  return { ...out, asked };
}
const silent = ({ failed, warned, unverified }) => assert.deepEqual({ failed, warned, unverified }, { failed: [], warned: [], unverified: [] });
const only = (out, kind, pattern) => {
  for (const other of ['failed', 'warned', 'unverified']) if (other !== kind) assert.deepEqual(out[other], [], other);
  assert.equal(out[kind].length, 1, JSON.stringify(out[kind]));
  assert.match(out[kind][0], pattern);
};
const without = { grid: xmlOf({ grid: '' }), card: xmlOf({ card: '' }), handler: xmlOf({ events: event('onchange', 'new_price', 'App.sum') }), field: xmlOf({ fields: FIELDS.replace(field('new_count'), '') }) };
const NAMES = { grid: /the sub-grid of new_task/, card: /the quick view on new_ownerid/, handler: /the onchange handler App\.sum \(new_lib\.js\) for new_count/, field: /the field new_count/ };

test('a form that has all of it: nothing is said and nothing more is asked', async () => {
  const out = await judge();
  silent(out);
  assert.deepEqual(out.asked, []);
});

for (const [part, xml] of Object.entries(without)) {
  const kind = part === 'field' ? 'warned' : 'failed';
  test(`${part}: in neither layer it is ${kind}; in one of them it never fails`, async () => {
    const gone = await judge({ first: xml });
    only(gone, kind, NAMES[part]);
    assert.deepEqual(gone.asked, ['saved', 'published'], 'the saved form, and the published one once more');
    only(await judge({ first: xml, saved: WHOLE }), 'warned', /saved, not published yet: /);
    silent(await judge({ first: WHOLE, saved: xml }));
  });
}

test('an answer that proves nothing is said as not compared, whichever layer gave it', async () => {
  for (const bad of [{ ok: false, why: 'HTTP 202' }, { ok: false, why: 'the answer is not this form' }, WHOLE.slice(0, -20), '<systemform/>']) {
    for (const more of [{ saved: bad }, { published: [bad] }]) only(await judge({ first: without.grid, ...more }), 'unverified', /not compared: the sub-grid of new_task/);
  }
  const broken = await judge({ first: WHOLE.slice(0, -20) });
  only(broken, 'unverified', /not compared/);
  assert.deepEqual(broken.asked, []);
});

test('a form somebody is at work on is not judged: it is published and the part taken out of the saved one between two reads', async () => {
  only(await judge({ first: without.grid, saved: without.grid, published: [WHOLE] }), 'unverified', /the form was changed while it was read/);
  // Another part differs between the two published answers.
  only(await judge({ first: without.grid, saved: without.grid, published: [xmlOf({ grid: '', card: '' })] }), 'unverified', /the form was changed while it was read/);
});

test('a part is what it is by its own structure, wherever it stands', async () => {
  const moved = FIELDS.replace(field('new_ownerid'), '');
  silent(await judge({ first: xmlOf({ fields: moved, header: field('new_ownerid') }) }));
  only(await judge({ first: xmlOf({ fields: moved }) }), 'warned', /the field new_ownerid/); // the quick view on that lookup is not the field
  only(await judge({ first: xmlOf({ fields: FIELDS.replace(field('new_count'), ''), header: field('new_count').replace('id="new_count"', 'id="header_process_new_count"') }) }), 'warned', /the field new_count/);
  silent(await judge({ first: WHOLE.replace('<rows>', '<rows><!-- </section></rows> -->') }));
  silent(await judge({ first: xmlOf({ fields: FIELDS.replace(field('new_price'), field('new_price', 'label="a > b" ')) }) }));
  only(await judge({ first: `${without.grid.replace('<rows>', `<rows><!-- ${GRID} -->`)}` }), 'failed', NAMES.grid);
});

test('a handler belongs to the event it stands in, not to the one beside it', () => {
  const keys = (events) => [...readFormParts(xmlOf({ events })).keys].filter((key) => key.startsWith('handler:'));
  assert.deepEqual(keys(EVENTS), ['handler:onchange|new_price|App.sum|new_lib.js', 'handler:onchange|new_count|App.sum|new_lib.js']);
  assert.deepEqual(keys(event('onload', null) + event('onsave', null, 'App.a', 'App.b')), ['handler:onsave||App.a|new_lib.js', 'handler:onsave||App.b|new_lib.js']);
  assert.deepEqual(keys(`${event('onload', null)}<Handler functionName="App.lost" libraryName="${LIB}" />`), [], 'one that stands in no event is none');
});

test('what a designer chose is not missing: a handler switched off, a grid with another view, a part that nobody asked for', async () => {
  silent(await judge({ first: WHOLE.replace(/enabled="true"/g, 'enabled="false"').replace('<TargetEntityType>', '<ViewId>{9}</ViewId><TargetEntityType>') }));
  silent(await judge({ first: xmlOf({ extra: field('new_other'), events: EVENTS + event('onload', null, 'Their.start') }) }));
});

test('a quick view that shows another form is a warning, and is not asked about where it is not known which form it is to show', async () => {
  const other = xmlOf({ card: quickView('33333333-3333-4333-8333-333333333333') });
  only(await judge({ first: other }), 'warned', /shows another form than 'Card'/);
  silent(await judge({ first: other, quickViewId: async () => null }));
});

test('alone: a part a build would leave out today is a warning; whether it would is not guessed', async () => {
  only(await judge({ first: without.grid, view: { unverified: 'none', none: true } }), 'warned', /a build would leave it out: its table has no view to show/);
  only(await judge({ first: without.grid, view: { unverified: 'HTTP 503' } }), 'unverified', /the sub-grid of new_task/);
  only(await judge({ first: without.grid, tabs: [] }), 'warned', /no tab to put it in/);
  only(await judge({ first: without.card, tabs: [{ columns: [{ sections: [] }] }] }), 'warned', /no section to put it in/);
  only(await judge({ first: without.grid, view: { missing: 'its own view is not there yet' } }), 'failed', NAMES.grid); // the next build makes that view first
});

test('a sub-grid only autoSubgrids adds is a warning, and the fields of a layout with tabs are left to their own check', async () => {
  const auto = { subgrids: undefined, autoSubgrids: true };
  only(await judge({ first: without.grid, form: auto }), 'warned', NAMES.grid);
  const tabs = [{ name: 't', sections: [{ name: 's', fields: ['new_name', 'new_count'] }] }];
  silent(await judge({ first: without.field, form: { tabs } }));
  only(await judge({ first: without.grid, form: { tabs } }), 'failed', NAMES.grid);
  silent(await judge({ first: without.field, judged: new Set(['new_count']) })); // a read-only field that is not there has failed already
});

// What a build's own verify is handed: the last push of the form's XML the service answered as saved.
function writesFor(keep = () => true, after = () => {}) {
  const writes = createFormWrites();
  const def = {};
  const of = spec();
  writes.sent(`{${ID.toUpperCase()}}`, new Set(partsOfSpec(of, of.forms[0]).map(({ key }) => key).filter(keep)));
  writes.bind(0, def, ID);
  after(writes, def);
  return writes.of(0);
}
const GRID_KEY = 'grid:new_ticket_new_task';

test('in a build: a part it sent and neither layer has fails; on a form it did not send nothing is judged', async () => {
  only(await judge({ first: without.grid, inline: true, writes: writesFor() }), 'failed', /although this build sent it: the sub-grid of new_task/);
  for (const writes of [undefined, createFormWrites().of(0), { ...writesFor(), id: CARD }]) {
    const out = await judge({ first: '<form/>', inline: true, writes });
    silent(out);
    assert.deepEqual(out.asked, []);
  }
});

test('in a build: a form made the default, added to a solution or published, and not sent, is not one it sent', () => {
  const writes = createFormWrites();
  writes.bind(0, {}, ID);
  assert.equal(writes.of(0), undefined);
  writes.rewritten(ID);
  assert.equal(writes.of(0), undefined);
});

test('in a build: what it left out never fails, and is said once: here only where the build said nothing', async () => {
  const left = (said) => writesFor((key) => key !== GRID_KEY, (writes, def) => writes.leftOut(def, GRID_KEY, 'its table has no view to show', said));
  silent(await judge({ first: without.grid, inline: true, writes: left(true) }));
  only(await judge({ first: without.grid, inline: true, writes: left(false) }), 'warned', /was left out: its table has no view to show/);
  silent(await judge({ first: without.grid, inline: true, writes: writesFor((key) => key !== GRID_KEY) })); // not attempted
});

test('in a build: a form written again after its push, for its roles or its order, warns and does not fail', async () => {
  only(await judge({ first: without.grid, inline: true, writes: writesFor(undefined, (writes) => writes.rewritten(ID)) }), 'warned', /the form was written again after that/);
});

test('in a build: a published answer that is late is asked for again, at most three times, and never fails', async () => {
  const late = async (published) => judge({ first: without.grid, saved: WHOLE, published, inline: true, writes: writesFor() });
  const asks = (n) => ['saved', 'published', ...Array(n).fill('published again')];
  for (const [published, n] of [[[WHOLE], 0], [[without.grid, WHOLE], 1], [[without.grid, without.grid, WHOLE], 2]]) {
    const out = await late(published);
    silent(out);
    assert.deepEqual(out.asked, asks(n));
  }
  const never = await late([without.grid]);
  only(never, 'warned', /saved, not published yet/);
  assert.deepEqual(never.asked, asks(2));
});

test('a warning is printed beside its check and is in the result, and changes neither the verdict nor the count', () => {
  const checks = [{ kind: 'form', name: 'Ticket', present: true, detail: '' }, { kind: 'form-content', name: 'new_ticket.Ticket', present: true, detail: '', warning: 'saved, not published yet: x' }];
  const lines = [];
  const { ok, result } = renderVerification({ report: { ok: true, checks, missing: [] }, warnings: ['of the spec'] }, (line) => lines.push(line()));
  assert.equal(ok, true);
  assert.deepEqual(lines, ['  \u2713 form: Ticket\n', '  \u26a0 form-content: new_ticket.Ticket \u2014 saved, not published yet: x\n', '\n\u2713 verify PASS (2/2 present)\n']);
  assert.deepEqual(result.warnings, ['of the spec', 'form-content:new_ticket.Ticket (saved, not published yet: x)']);
});

test('a layer counts only as a 200 that is this form with its XML', async () => {
  const host = Object.fromEntries(READER_HOST_MEMBERS.map((member) => [member, () => undefined]));
  const waits = [];
  host.setTimer = (fn, delayOf) => { waits.push(delayOf()); fn(); };
  let res;
  const paths = [];
  const reader = createVerifyReader({ dataverse: { get: async (path) => { paths.push(path); if (res instanceof Error) throw res; return res; } }, queryRecords: async () => [] }, 'app', {}, host);
  const body = { formid: ID, formxml: WHOLE };
  res = { status: 200, body };
  assert.deepEqual(await reader.formLayer(`{${ID.toUpperCase()}}`, 'published'), { ok: true, xml: WHOLE });
  assert.deepEqual(await reader.formLayer(ID, 'saved', 2000), { ok: true, xml: WHOLE });
  assert.deepEqual(waits, [2000]);
  assert.deepEqual(paths.map((path) => path.toLowerCase()), [`/systemforms(${ID})?$select=formid,formxml`, `/systemforms(${ID})/microsoft.dynamics.crm.retrieveunpublished()?$select=formid,formxml`]);
  for (const bad of [{ status: 202, body }, { status: 404, body: {} }, { status: 200, body: { ...body, formid: CARD } }, { status: 200, body: { formid: ID, formxml: '' } }, { status: 200, body: null }, { status: 200, body: { formid: ID } }, undefined, Object.assign(new Error('reset'), { code: 'ECONNRESET' })]) {
    res = bad;
    assert.equal((await reader.formLayer(ID, 'saved')).ok, false, JSON.stringify(bad));
  }
});
