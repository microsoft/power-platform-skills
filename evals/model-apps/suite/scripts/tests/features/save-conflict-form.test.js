'use strict'; // @test area=features layer=unit kind=behaviour

// What a stop of a form lists (engine/features/app/save-conflict-form.js, engine/support/form-differences.js): every difference between two states of it, in words where a part has a name and by its
// place where it has none. Whether the build stops is decided without it (save-conflict.js isExact).

const test = require('node:test');
const assert = require('node:assert/strict');
const { canonical } = require('../../../../../../plugins/model-apps/engine/features/app/save-conflict-facts.js');
const { differences } = require('../../../../../../plugins/model-apps/engine/support/form-differences.js');
const { changedThere, leftOfEdit } = require('../../../../../../plugins/model-apps/engine/features/app/save-conflict-form.js');

const said = (base, server, wanted, local = base) => changedThere(base, local, server, wanted).map(({ line }) => line);
const TEXT = '4273EDBD-AC1D-40D3-9FB2-095C621B552D';
// As the SDK hands a saved cell over, and as a run adds one.
const field = (id, name, more = {}) => ({ id, visible: true, colspan: 1, control: { id: `c${id}`, classId: TEXT, fieldName: name, label: name, parameters: {}, bag: { a: [], c: [] }, ...more }, bag: { a: [['id', id]], c: [] } });
const added = (name, more = {}) => ({ id: `drawn-${Math.random()}`, control: { id: 'x', fieldName: name, ...more } });
const row = (...cells) => ({ cells });
const section = (id, label, ...rows) => ({ id, name: `section_${id}`, label, columns: 2, rows });
const handler = (run, on = 'onload', enabled = 'true') => ({ n: 'event', a: [['name', on], ['active', 'false']], c: [{ n: 'Handlers', a: [], c: [{ n: 'Handler', a: [['functionName', run], ['libraryName', 'new_/a.js'], ['handlerUniqueId', '{1}'], ['enabled', enabled]], c: [] }] }] });
const form = (sections, { events = [], ...more } = {}) => ({ id: 'f', name: 'Loan', tabs: [{ id: 't', name: 'tab_0', label: 'General', columns: [{ width: '100%', sections }] }], bag: { a: [], c: [{ i: 1, node: { n: 'header', a: [], c: [] } }, { i: 2, node: { n: 'events', a: [], c: events } }] }, ...more });
const main = (...rows) => form([section('s1', 'Main', ...rows)]);
const BASE = main(row(field('1', 'name'), field('2', 'budget')), row(field('3', 'phone')));

test('a field taken off, one put in, one changed and one moved are each said as that, with what this build makes of it', () => {
  const wanted = (...rows) => main(...rows);
  const off = main(row(field('1', 'name')), row(field('3', 'phone')));
  assert.deepEqual(said(BASE, off, wanted(row(field('1', 'name'), added('budget')), row(field('3', 'phone')))), ['the field budget in the section "Main": taken out there, this build would save it again']);
  assert.deepEqual(said(BASE, off, off), ['the field budget in the section "Main": taken out there, this build puts it back if the spec has it']);
  const more = main(...BASE.tabs[0].columns[0].sections[0].rows, row(field('7', 'city')));
  assert.deepEqual([said(BASE, more, more), said(BASE, more, BASE)], [['the field city in the section "Main": added there, this build keeps it so'], ['the field city in the section "Main": added there, this build would take it out']]);
  const titled = main(row(field('1', 'name', { label: 'Title' }), field('2', 'budget')), row(field('3', 'phone')));
  assert.deepEqual(said(BASE, titled, BASE), ['the field name in the section "Main": its control.label: changed there from "name" to "Title", this build would save "name"']);
  const turned = main(row(field('3', 'phone')), row(field('1', 'name'), field('2', 'budget')));
  assert.deepEqual(said(BASE, turned, turned), ['the order in the section "Main" in the tab "General" (rows): changed there from the field name beside the field budget, the field phone to the field phone, the field name beside the field budget, this build keeps it so']);
});

test('a part somebody gave another label is still that part, and what the build makes of what is in it is said of it', () => {
  const renamed = (label, ...rows) => { const copy = structuredClone(main(...rows)); copy.tabs[0].label = label; copy.tabs[0].bag = { a: [], c: [{ i: 0, node: { n: 'labels', a: [], c: [{ n: 'label', a: [['description', label], ['languagecode', '1033']], c: [] }] } }] }; return copy; };
  const rows = BASE.tabs[0].columns[0].sections[0].rows;
  const base = renamed('General', ...rows);
  const there = renamed('Theirs', ...rows, row(field('7', 'city')));
  assert.deepEqual(said(base, there, renamed('General', ...rows)), ['the tab "General": its label: changed there from "General" to "Theirs", this build would save "General"', 'the field city in the section "Main": added there, this build would take it out']);
  assert.deepEqual(said(base, there, there), ['the tab "General": its label: changed there from "General" to "Theirs", this build keeps it so', 'the field city in the section "Main": added there, this build keeps it so']);
  // A section of somebody that stays, with a field in it that does not.
  const withSection = (...cells) => form([section('s1', 'Main', ...rows), section('s9', 'Extra', ...cells)]);
  assert.deepEqual(said(BASE, withSection(row(field('7', 'city')), row(field('8', 'street'))), withSection(row(field('8', 'street')))), ['the section "Extra" in the tab "General": added there, this build keeps it, but would change in it the field city in the section "Extra" (taken out)']);
  const turned = main(rows[1], rows[0]);
  assert.match(said(BASE, turned, BASE)[0], /this build would put them in the order the field name beside the field budget, the field phone$/);
});

test('what the edit that was not confirmed has as well is said so, and is nobody else\'s', () => {
  const there = main(...BASE.tabs[0].columns[0].sections[0].rows, row(field('7', 'city')), row(field('8', 'street')));
  const edit = main(...BASE.tabs[0].columns[0].sections[0].rows, row(added('city')));
  assert.deepEqual(changedThere(BASE, edit, there, there), [
    { line: 'the field city in the section "Main": added there, as the earlier edit that was not confirmed has it, this build keeps it so', own: true, kept: true },
    { line: 'the field street in the section "Main": added there, this build keeps it so', own: false, kept: true }]);
});

test('no promise of a part the copy does not have as it is there', () => {
  // Nothing tells these cells apart, and the build puts one before them.
  const blank = (label) => ({ id: '', control: null, label, bag: { a: [], c: [] } });
  const [base, there, wanted] = [[blank('a'), blank('b')], [blank('a'), blank('B')], [blank('new'), blank('a'), blank('B')]].map((cells) => main(...cells.map((cell) => row(cell))));
  for (const line of said(base, there, wanted)) assert.doesNotMatch(line, /keeps/);
});

test('a handler is said with its event, and an attribute of the XML by its name', () => {
  const [one, two] = [[handler('open')], [handler('open', 'onload', 'false')]].map((events) => form([], { events }));
  assert.deepEqual(said(one, two, one), ['the handler open (new_/a.js) in the event onload: its enabled: changed there from "true" to "false", this build would save "true"']);
  assert.match(said(one, two, two)[0], /this build keeps it so, but for what the spec says of it$/, 'the events are saved later in the run');
  assert.deepEqual(said(one, form([]), one), ['the event onload: taken out there, this build would save it again']);
});

test('of the edit that was not saved only what nobody has is listed, whatever ids it was drawn', () => {
  const edit = main(row(field('1', 'name'), field('2', 'budget')), row(field('3', 'phone')), row(added('city')), row(added('street', { label: 'By hand' })));
  const now = main(row(field('1', 'name'), field('2', 'budget')), row(field('3', 'phone')), row(added('city')), row(added('street')));
  assert.deepEqual(leftOfEdit(BASE, edit, BASE, now), ['the field street in the section "Main": added in the edit that was not saved']);
  assert.deepEqual(leftOfEdit(BASE, { ...BASE, description: 'Ours.' }, BASE, BASE), ['the form: its description: "Ours." in the edit that was not saved (before: nothing)']);
  assert.deepEqual(leftOfEdit(BASE, edit, edit, BASE), []);
});

test('two states that are not the same always give a difference, and two that are give none', () => {
  let seed = 7;
  const draw = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const places = (value, found = []) => { if (value && typeof value === 'object') { found.push(value); for (const part of Object.values(value)) places(part, found); } return found; };
  const start = form([section('s1', 'Main', row(field('1', 'name'), field('2', 'budget')), row(field('3', 'phone')), row({ id: '', control: null, bag: { a: [], c: [] } })), section('s2', 'Main', row(field('4', 'name')), row(field('5', 'name')))], { events: [handler('open'), handler('keep', 'onsave'), handler('open')] });
  for (let i = 0; i < 1500; i++) {
    const copy = structuredClone(start);
    for (let n = 1 + draw(3); n > 0; n--) {
      const all = places(copy);
      const at = all[draw(all.length)];
      const names = Object.keys(at);
      const name = names[draw(names.length)];
      const what = draw(5);
      if (Array.isArray(at)) {
        if (what === 0) at.reverse(); else if (what === 1) at.splice(draw(at.length + 1), 1); else if (at.length) at.splice(draw(at.length + 1), 0, structuredClone(at[draw(at.length)]));
      } else if (name === undefined || what === 0) at.more = draw(9); else if (what === 1) delete at[name]; else if (what === 2) at[name] = null; else if (typeof at[name] === 'string') at[name] = `v${draw(3)}`;
    }
    const same = canonical(copy) === canonical(start);
    for (const [a, b] of [[start, copy], [copy, start]]) {
      const found = differences(a, b);
      assert.equal(found.length === 0, same, `case ${i}`);
      assert.equal(said(a, b, a).length, found.length);
      for (const one of found) assert.ok(one.what && !/undefined/.test(one.what), one.what);
    }
  }
});
