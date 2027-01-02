'use strict'; // @test area=features layer=unit kind=behaviour
// What is on a form: when a missing part fails, when it is a warning, and when verify says that it did not compare (engine/verify/form-content-checks.js).
// Each layer's answer is given here; build/form-content-real-bundle.test.js has the same over a built app and a real build.
const test = require('node:test');
const assert = require('node:assert/strict');
const ENGINE = '../../../../../../plugins/model-apps/engine';
const { checkFormContent } = require(`${ENGINE}/verify/form-content-checks.js`);
const { readFormParts } = require(`${ENGINE}/features/forms/form-parts.js`);
const { createFormWrites } = require(`${ENGINE}/features/forms/form-writes.js`);
const { createVerifyReader } = require(`${ENGINE}/verify/verify-reader.js`);
const { renderVerification } = require(`${ENGINE}/verify/verify-console.js`);
const { READER_HOST_MEMBERS } = require(`${ENGINE}/contract/app-verify-ports.js`);

const ID = '11111111-1111-4111-8111-111111111111';
const CARD = '22222222-2222-4222-8222-222222222222';
const FIELD = '{4273EDBD-AC1D-40D3-9FB2-095C621B552D}';
const LIB = 'new_lib.js';
const GRID_KEY = 'grid:new_ticket_new_task';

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
  const savedAnswers = [].concat(saved);
  const answer = (value) => (typeof value === 'string' ? { ok: true, xml: value } : value);
  const of = spec(form);
  const out = await checkFormContent({
    spec: of, form: of.forms[0], id: ID, xml: first, tabs: [{ columns: [{ sections: [{ name: 's', rows: [] }] }] }], judged: new Set(), again,
    layer: async (id, which, afterMs) => { assert.equal(id, ID); asked.push(afterMs === undefined ? which : `${which} again`); const left = which === 'saved' ? savedAnswers : answers; return answer(left.length > 1 ? left.shift() : left[0]); },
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
  test(`${part}: in neither layer it is a warning that says what adds it; only a build that sent it fails`, async () => {
    const gone = await judge({ first: xml });
    only(gone, 'warned', NAMES[part]);
    assert.match(gone.warned[0], /^not on the form(?:, so it does not run)?: [^;]* \u2014 a full build adds it$/);
    assert.deepEqual(gone.asked, ['saved', 'published'], 'the saved form, and the published one once more');
    only(await judge({ first: xml, saved: WHOLE }), 'warned', /saved, not published yet: /);
    silent(await judge({ first: WHOLE, saved: xml }));
    only(await judge({ first: xml, inline: true, writes: writesFor() }), part === 'field' ? 'warned' : 'failed', NAMES[part]);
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
  only(await judge({ first: without.grid, saved: without.grid, published: [WHOLE] }), 'unverified', /the form was not the same each time it was read/);
  // Another part differs between the two published answers.
  only(await judge({ first: without.grid, saved: without.grid, published: [xmlOf({ grid: '', card: '' })] }), 'unverified', /the form was not the same each time it was read/);
});

test('published answers that differ are not compared, whichever two of them it is, also where the first and the last agree', async () => {
  const neither = xmlOf({ events: '' });
  const [a, b] = [event('onchange', 'new_price', 'App.sum'), event('onchange', 'new_count', 'App.sum')].map((events) => xmlOf({ events }));
  const out = await judge({ first: neither, saved: b, published: [a, neither, neither], inline: true, writes: writesFor() });
  assert.deepEqual(out.failed, []);
  assert.match(out.unverified.join('|'), /^not compared: the onchange handler App\.sum \(new_lib\.js\) for new_price \(the form was not the same each time[^|]*$/);
  assert.match(out.warned.join('|'), /^saved, not published yet: [^|;]* for new_count[^|]*$/);
  assert.deepEqual(out.asked, ['saved', 'published', 'saved again', 'published', 'saved again', 'published']);
  // Two parts on their way out to the readers, never both in one answer.
  only(await judge({ first: neither, saved: WHOLE, published: [b, a, neither], inline: true, writes: writesFor() }), 'unverified', /for new_price; .* for new_count \(the form was not/);
});

test('a first answer that is another form\'s row is not compared, and asks for nothing', async () => {
  const out = await judge({ first: without.grid, ofAnother: true });
  only(out, 'unverified', /the answer is not this form/);
  assert.deepEqual(out.asked, []);
});

test('one text written in two ways is one part: a character reference, a CDATA section, a comment', async () => {
  const ways = (name) => [name.replace('_', '&#95;'), name.replace('_', '&#x5F;'), `<![CDATA[${name}]]>`, `${name.slice(0, 4)}<!-- a > b -->${name.slice(4)}`, `\r\n ${name} `];
  for (const name of ways('new_ticket_new_task')) silent(await judge({ first: xmlOf({ grid: GRID.replace('new_ticket_new_task', name) }) }));
  const ids = ways('x_').map((way) => way.replace('x', CARD.slice(0, 1)).replace(/_|&#95;|&#x5F;/, CARD.slice(1))).filter((id) => !id.includes('x'));
  const inText = (id) => quickView().replace(CARD, id.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  for (const id of ids.concat(CARD.toUpperCase(), `{${CARD}}`, `&#50;${CARD.slice(1)}`)) {
    silent(await judge({ first: xmlOf({ card: inText(id) }) }));
    silent(await judge({ first: xmlOf({ card: quickView().replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(CARD, id) }) }));
  }
  const other = CARD.replace('2', '3');
  only(await judge({ first: xmlOf({ card: inText(`<!-- ${CARD} -->${other}`) }) }), 'warned', /shows another form than 'Card'/);
  only(await judge({ first: xmlOf({ card: quickView(other).replace(/&lt;/g, '<').replace(/&gt;/g, '>') }) }), 'warned', /shows another form/);
  only(await judge({ first: xmlOf({ card: quickView().replace('<QuickForms>', '<QuickForms><![CDATA[').replace('</QuickForms>', ']]></QuickForms>').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(CARD, other) }) }), 'warned', /shows another form/);
});

test('a library is the same in any case, a function is not', async () => {
  silent(await judge({ first: WHOLE.replace(/new_lib\.js/g, 'New_LIB.js') }));
  only(await judge({ first: WHOLE.replace(/App\.sum/g, 'App.Sum') }), 'warned', /^not on the form, so they do not run: the onchange handler App\.sum \(new_lib\.js\) for new_price; .* for new_count \u2014 a full build adds them$/);
});

test('a part is what it is by its own structure, wherever it stands', async () => {
  const moved = FIELDS.replace(field('new_ownerid'), '');
  silent(await judge({ first: xmlOf({ fields: moved, header: field('new_ownerid') }) }));
  only(await judge({ first: xmlOf({ fields: moved }) }), 'warned', /the field new_ownerid/); // the quick view on that lookup is not the field
  only(await judge({ first: xmlOf({ fields: FIELDS.replace(field('new_count'), ''), header: field('new_count').replace('id="new_count"', 'id="header_process_new_count"') }) }), 'warned', /the field new_count/);
  silent(await judge({ first: WHOLE.replace('<rows>', '<rows><!-- </section></rows> -->') }));
  silent(await judge({ first: xmlOf({ fields: FIELDS.replace(field('new_price'), field('new_price', 'label="a > b" ')) }) }));
  only(await judge({ first: `${without.grid.replace('<rows>', `<rows><!-- ${GRID} -->`)}` }), 'warned', NAMES.grid);
});

test('a handler belongs to the event it stands in, not to the one beside it', () => {
  const keys = (events) => [...readFormParts(xmlOf({ events })).keys].filter((key) => key.startsWith('handler:'));
  assert.deepEqual(keys(EVENTS), ['handler:onchange|new_price|App.sum|new_lib.js', 'handler:onchange|new_count|App.sum|new_lib.js']);
  assert.deepEqual(keys(event('onload', null) + event('onsave', null, 'App.a', 'App.b')), ['handler:onsave||App.a|new_lib.js', 'handler:onsave||App.b|new_lib.js']);
  assert.deepEqual(keys(`${event('onload', null)}<Handler functionName="App.lost" libraryName="${LIB}" />`), [], 'one that stands in no event is none');
});

test('several parts that no form has: one warning for what does not run, one for what is not there', async () => {
  const both = await judge({ first: xmlOf({ grid: '', events: '' }) });
  assert.deepEqual([both.failed, both.unverified], [[], []]);
  assert.match(both.warned.join('|'), /^not on the form, so they do not run: [^|]*for new_price; [^|]*for new_count[^|]*\|not on the form: the sub-grid of new_task \u2014 a full build adds it$/);
  const two = await judge({ first: xmlOf({ grid: '', card: '' }) });
  only(two, 'warned', /^not on the form: the sub-grid of new_task; the quick view on new_ownerid \u2014 a full build adds them$/);
});

test('a handler the spec has running and the form has switched off is said by verify alone, from the answer it has', async () => {
  const off = (text, n = 1) => { let left = n; return text.replace(/enabled="true"/g, (found) => (left-- > 0 ? 'enabled="false"' : found)); };
  const one = await judge({ first: off(WHOLE) });
  only(one, 'warned', /^on the form and switched off, so it does not run: the onchange handler App\.sum \(new_lib\.js\) for new_price \u2014 a build does not switch it on: .* if it is meant to be off$/);
  assert.deepEqual(one.asked, []);
  only(await judge({ first: off(WHOLE, 2) }), 'warned', /so they do not run: .* for new_price; .* for new_count \u2014 a build does not switch them on/);
  only(await judge({ first: WHOLE.replace('enabled="true"', 'enabled="0"') }), 'warned', /switched off/);
  silent(await judge({ first: WHOLE.replace(/enabled="true" /g, '') }));
  silent(await judge({ first: off(WHOLE), inline: true, writes: writesFor() }));
  silent(await judge({ first: WHOLE, saved: off(WHOLE, 2) })); // what users have is the published one
  const events = ['new_price', 'new_count'].map((attribute) => ({ event: 'onchange', attribute, library: LIB, function: 'App.sum', enabled: attribute !== 'new_price' }));
  silent(await judge({ first: off(WHOLE), form: { events } }));
  silent(await judge({ first: xmlOf({ events: EVENTS + off(event('onchange', 'new_price', 'App.sum')) }) })); // it stands there twice, once switched on
  silent(await judge({ first: xmlOf({ events: EVENTS + off(event('onload', null, 'Their.start')) }) }));
});

test('what a designer chose is not missing: a grid with another view, a part that nobody asked for', async () => {
  silent(await judge({ first: WHOLE.replace('<TargetEntityType>', '<ViewId>{9}</ViewId><TargetEntityType>') }));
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
  only(await judge({ first: without.grid, view: { missing: 'its own view is not there yet' } }), 'warned', /^not on the form: .* a full build adds it$/); // the next build makes that view first
});

test('a sub-grid only autoSubgrids adds is a warning, and the fields of a layout with tabs are left to their own check', async () => {
  const auto = { subgrids: undefined, autoSubgrids: true };
  only(await judge({ first: without.grid, form: auto }), 'warned', /^not on the form: the sub-grid of new_task \u2014 a full build adds it$/);
  only(await judge({ first: without.grid, form: auto, view: { unverified: 'none', none: true } }), 'warned', /a build would leave it out: its table has no view to show/);
  const tabs = [{ name: 't', sections: [{ name: 's', fields: ['new_name', 'new_count'] }] }];
  silent(await judge({ first: without.field, form: { tabs } }));
  only(await judge({ first: without.grid, form: { tabs } }), 'warned', NAMES.grid);
  silent(await judge({ first: without.field, judged: new Set(['new_count']) })); // a read-only field that is not there has failed already
});

// What a build's own verify is handed: what the requests that left carried, and how each was answered. `send(body, answer, more)` is one of them.
const API = 'https://contoso.crm.dynamics.com/api/data/v9.0';
// A refusal as the plugin's HTTP client hands it on: with its own account of the sends of that write (transport/http-client.js HTTP_SEND_HISTORY).
const refused = (status, earlierAmbiguous = false, code = status === 429 ? '0x80072322' : '0x80040203') => ({ status, body: Object.defineProperty({ error: { code } }, Symbol.for('power-platform-skills.http-send-history'), { value: { sends: 1, earlierAmbiguous } }) });
function ledger() {
  const writes = createFormWrites();
  const def = {};
  const send = (body, answer = { status: 204 }, { verb = 'patch', url = `${API}/systemforms(${ID.toUpperCase()})?$select=formid` } = {}) => { const answered = writes.heard(verb, [url, body, {}]); if (answered) answered(answer); };
  writes.bind(0, def, `{${ID}}`);
  return { writes, def, send, of: () => writes.of(0) };
}
function writesFor(xml = WHOLE, after = () => {}) {
  const made = ledger();
  made.send({ formxml: xml });
  after(made);
  return made.of();
}

test('in a build: a part it sent and neither layer has fails; on a form it did not send nothing is judged', async () => {
  only(await judge({ first: without.grid, inline: true, writes: writesFor() }), 'failed', /although this build sent it: the sub-grid of new_task/);
  for (const writes of [undefined, createFormWrites().of(0), { ...writesFor(), id: CARD }]) {
    const out = await judge({ first: '<form/>', inline: true, writes });
    silent(out);
    assert.deepEqual(out.asked, []);
  }
});

test('in a build: only FormXML the service saved counts, by the id the request or its answer names', () => {
  const keys = (...writes) => { const made = ledger(); for (const write of writes) made.send(...write); const of = made.of(); return of && [...of.keys].filter((key) => key === GRID_KEY); };
  assert.equal(keys(), undefined);
  for (const write of [
    [{ isdefault: true }], [{ name: 'Ticket', description: 'x' }], // the form was made the default, or renamed
    [{ formxml: WHOLE }, refused(403)], [{ formxml: WHOLE }, null], [{ formxml: WHOLE }, { status: 202 }],
    [{ formxml: WHOLE }, { status: 204 }, { url: `${API}/systemforms(${CARD})` }], [{ formxml: WHOLE }, { status: 204 }, { url: `${API}/savedqueries(${ID})` }],
    [{ formxml: WHOLE }, { status: 200 }, { verb: 'get' }],
  ]) assert.equal(keys(write), undefined, JSON.stringify(write[2] || write[1] || write[0]).slice(0, 80));
  const post = { verb: 'post', url: `${API}/systemforms` };
  for (const write of [
    [{ formxml: WHOLE }], [JSON.stringify({ formxml: WHOLE })], [JSON.stringify({ formxml: WHOLE }), { status: 204 }, { verb: 'patchRaw' }],
    [{ formid: ID, formxml: WHOLE }, { status: 201 }, post], [{ formxml: WHOLE }, { status: 201, body: { formid: ID } }, post],
    [{ formxml: WHOLE }, { status: 204, headers: { 'OData-EntityId': `${API}/systemforms(${ID})` } }, post],
  ]) assert.deepEqual(keys(write), [GRID_KEY], JSON.stringify(write[2] || {}));
  assert.deepEqual(keys([{ formxml: WHOLE }], [{ formxml: without.grid }]), [], 'the last one saved');
  assert.deepEqual(keys([{ formxml: WHOLE }], [{ formxml: without.grid }, refused(400)]), [GRID_KEY], 'a refused one changes nothing');
});

test('a write is handed back as it is, and nothing that fails while it is noted reaches it', async () => {
  const url = `${API}/systemforms(${ID})`;
  const broken = { get formxml() { throw new Error('no'); } };
  for (const body of [{ formxml: WHOLE }, broken, null]) {
    for (const answer of [Promise.resolve({ status: 204 }), Promise.reject(new Error('reset')), { status: 204 }, undefined]) {
      const { writes } = ledger();
      assert.equal(writes.hear('patch', [url, body], answer), answer);
      await Promise.resolve(answer).catch(() => {});
      assert.equal(writes.of(0) && Boolean(writes.of(0).unreadable), body === broken ? true : body && answer && (await Promise.resolve(answer).catch(() => null)) ? false : undefined);
    }
  }
});

test('an answer that cannot be listened to is handed back too, and takes the verdict', () => {
  const { writes } = ledger();
  const answer = Object.defineProperty(Promise.resolve({ status: 204 }), 'then', { get() { throw new Error('no'); } });
  assert.equal(writes.hear('patch', [`${API}/systemforms(${ID})`, { formxml: WHOLE }], answer), answer);
  assert.equal(writes.of(0).unreadable, true);
});

test('in a build: what it sent and verify cannot read takes the verdict, and nothing else', async () => {
  const body = { get formxml() { throw new Error('no'); } };
  for (const write of [body, '{ "formxml": ', { formxml: '<form>' }]) {
    const made = ledger();
    made.send({ formxml: WHOLE });
    made.send(write);
    only(await judge({ first: without.grid, inline: true, writes: made.of() }), 'unverified', /what this build sent for it could not be read/);
  }
});

test('in a build: what it left out never fails, and is said once: here only where the build said nothing', async () => {
  const left = (said) => writesFor(without.grid, ({ writes, def }) => writes.leftOut(def, 'grid', 'new_ticket_new_task', 'its table has no view to show', said));
  silent(await judge({ first: without.grid, inline: true, writes: left(true) }));
  only(await judge({ first: without.grid, inline: true, writes: left(false) }), 'warned', /was left out: its table has no view to show/);
  silent(await judge({ first: without.grid, inline: true, writes: writesFor(without.grid) })); // not attempted
});

test('in a build: a part that a later write of its own no longer carried, or may have replaced, is named in a warning and does not fail', async () => {
  const later = (...args) => judge({ first: without.grid, inline: true, writes: writesFor(WHOLE, ({ send }) => { for (const write of args) send(...write); }) });
  const dropped = await later([{ formxml: without.grid }]);
  only(dropped, 'warned', /the sub-grid of new_task was sent and is not on the form: when this build wrote the form again later, it was no longer there/);
  assert.deepEqual(dropped.asked, ['saved', 'published'], 'its last write is without it, so it is not waited for');
  // The last four: a throttle that is not the service protection limits' own, and a refusal of a write sent before with no clear answer, or with no account of that.
  for (const lost of [null, { status: 500 }, refused(412), refused(408), refused(429, false, '0x80040216'), refused(429, true), { status: 429 }, { status: 403, body: 'no' }]) only(await later([{ formxml: WHOLE }, lost]), 'warned', /the sub-grid of new_task was sent .* got no clear answer and may have replaced it/);
  only(await later([{ formxml: WHOLE }, null], [{ formxml: WHOLE }]), 'failed', NAMES.grid); // the one after it was saved
  only(await later([{ formxml: WHOLE }]), 'failed', NAMES.grid); // its roles or its order, which carry the whole form
  for (const status of [400, 403, 429]) only(await later([{ formxml: WHOLE }, refused(status)]), 'failed', NAMES.grid);
});

test('in a build: a part it sent is looked for three times in both layers before it fails; an answer that comes late never fails', async () => {
  const look = (saved, published) => judge({ first: without.grid, saved, published, inline: true, writes: writesFor() });
  const gone = await look([without.grid], [without.grid]);
  only(gone, 'failed', NAMES.grid);
  assert.match(gone.failed[0], /: the sub-grid of new_task \u2014 neither the saved nor the published form has it; run verify again, and if it still says so, build again$/);
  assert.deepEqual(gone.asked, ['saved', 'published', 'saved again', 'published', 'saved again', 'published']);
  silent(await look([without.grid, without.grid, WHOLE], [without.grid, without.grid, WHOLE]));
  silent(await look([without.grid, WHOLE], [WHOLE]));
  for (const [saved, published] of [[[without.grid], [WHOLE]], [[without.grid, xmlOf({ grid: '', card: '' })], [without.grid]], [[without.grid, WHOLE], [without.grid]]]) only(await look(saved, published), 'unverified', /not compared: the sub-grid of new_task \(the form was not the same each time/);
  only(await look([without.grid, { ok: false, why: 'HTTP 503' }], [without.grid]), 'unverified', /HTTP 503/);
  const alone = await judge({ first: without.grid });
  only(alone, 'warned', NAMES.grid);
  assert.deepEqual(alone.asked, ['saved', 'published'], 'by itself, verify follows no write');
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
  assert.deepEqual(lines, ['  \u2713 form: Ticket\n', '  \u26a0 form-content: new_ticket.Ticket \u2014 saved, not published yet: x\n', '\n\u2713 verify PASS (1/1 present, 1 warning)\n']);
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
