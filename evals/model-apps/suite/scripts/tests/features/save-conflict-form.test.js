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
  assert.deepEqual(said(BASE, titled, BASE), ['the field name in the section "Main": its label: changed there from "name" to "Title", this build would save "name"']);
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

test('of entries that nothing tells apart nothing is promised once the build changes that list, and they are said with their place', () => {
  const blank = (label) => ({ id: '', control: null, label, bag: { a: [], c: [] } });
  const [A, B, C] = ['A', 'B', 'C'].map(blank);
  const of = (...cells) => form([section('s1', 'Main', row(...cells))]);
  const lines = said(of(A, B), of(B, A), of(B, C, A));
  assert.equal(lines.length, 2);
  for (const [i, line] of lines.entries()) { assert.match(line, new RegExp(`^the text "[AB]" \\(place ${i + 1}\\) in the section "Main": its label: changed there from "[AB]" to "[AB]", this build may change it$`)); assert.doesNotMatch(line, /"C"/); }
  // Left as it is there, it is promised; and another list is another matter.
  for (const line of said(of(A, B), of(B, A), of(B, A))) assert.match(line, /this build keeps it so$/);
  const two = (cells, label) => { const copy = of(...cells); copy.tabs[0].label = label; return copy; };
  for (const line of said(two([A, B], 'General'), two([B, A], 'General'), two([B, A], 'Ours'))) assert.match(line, /this build keeps it so$/);
  // Three to two: the build takes one out of a list that had grown.
  for (const line of said(of(A, A), of(A, A, B), of(A, B))) assert.match(line, /this build may change it$/);
});

test('a field that is in another section now is said as moved, with both ends, and so is what the build makes of it', () => {
  const [name, budget] = [field('1', 'name'), field('2', 'budget')];
  const two = (first, second, third) => form([section('s1', 'Main', ...first), section('s2', 'More', ...second), ...(third ? [section('s3', 'Last', ...third)] : [])]);
  const before = two([row(name), row(budget)], [row(field('3', 'phone'))], []);
  const there = two([row(name)], [row(field('3', 'phone')), row(budget)], []);
  const moved = 'the field budget: moved there from the section "Main" to the section "More", ';
  assert.deepEqual(said(before, there, there), [`${moved}this build keeps it so`]);
  assert.deepEqual(said(before, there, before), [`${moved}this build would move it back`]);
  // Put back as the spec has it, under an id drawn anew.
  assert.deepEqual(said(before, there, two([row(name), row(added('budget'))], [row(field('3', 'phone'))], [])), [`${moved}this build would move it back and put it in anew, with the settings of the spec`]);
  assert.deepEqual(said(before, there, two([row(name)], [row(field('3', 'phone'))], [row(budget)])), [`${moved}this build would move it to the section "Last"`]);
  assert.deepEqual(said(before, there, two([row(name)], [row(field('3', 'phone'))], [])), [`${moved}this build would take it out`]);
  assert.deepEqual(said(before, two([row(name)], [row(field('3', 'phone')), row(field('2', 'budget', { label: 'Theirs' }))], []), before), ['the field budget: moved there from the section "Main" to the section "More" and changed (its label from "budget" to "Theirs"), this build would move it back and change it (its label from "Theirs" to "budget")']);
  // What became of their other settings is said of each, the label once: it is in the copy twice.
  const labelled = (label, more = {}, ...others) => ({ ...field('2', 'budget', { label, ...more }), bag: { a: [['id', '2']], c: [{ i: 0, node: { n: 'labels', a: [], c: [[label, '1033'], ...others].map(([text, language]) => ({ n: 'label', a: [['description', text], ['languagecode', language]], c: [] })) } }] } });
  const placed = (cell, back) => two([row(name), ...(back ? [row(cell)] : [])], [row(field('3', 'phone')), ...(back ? [] : [row(cell)])], []);
  const relabelled = (...wanted) => said(placed(labelled('budget'), true), placed(labelled('Theirs', { isReadOnly: true }), false), placed(labelled(...wanted), true));
  const change = 'the field budget: moved there from the section "Main" to the section "More" and changed (its label from "budget" to "Theirs", its control.isReadOnly from nothing to true), this build would move it back';
  assert.deepEqual(relabelled('Theirs', { isReadOnly: true }), [`${change} and keep its label "Theirs", its control.isReadOnly true`]);
  // A label in another language that came with it, is another text or went, in words and with its text.
  const in1036 = (was, is, kept) => said(placed(labelled('budget', {}, ...was), true), placed(labelled('budget', {}, ...is), false), placed(labelled('budget', {}, ...kept), true))[0].split(' to the section "More" and ')[1];
  const [LES, LEURS] = [['Le budget', '1036'], ['Leur budget', '1036']];
  assert.deepEqual([in1036([], [LEURS], [LEURS]), in1036([], [LEURS], []), in1036([LES], [LEURS], [LES]), in1036([LES], [], [])], [
    'changed (its label in the language 1036 added ("Leur budget")), this build would move it back and keep its label in the language 1036 "Leur budget"',
    'changed (its label in the language 1036 added ("Leur budget")), this build would move it back and change it (its label in the language 1036 removed ("Leur budget"))',
    'changed (its label in the language 1036 from "Le budget" to "Leur budget"), this build would move it back and change it (its label in the language 1036 from "Leur budget" to "Le budget")',
    'changed (its label in the language 1036 removed ("Le budget")), this build would move it back and keep its label in the language 1036 as it is there']);
  const two1036 = main(row(labelled('budget', {}, LEURS)));
  assert.deepEqual(said(main(row(labelled('budget'))), two1036, two1036), ['the field budget in the section "Main": its label in the language 1036: added there ("Leur budget"), this build keeps it so']);
  assert.deepEqual(relabelled('Theirs'), [`${change} and change it (its control.isReadOnly from true to nothing) and keep its label "Theirs"`]);
  // The build puts one of its own there, under an id drawn anew.
  assert.match(said(before, two([row(name)], [row(field('3', 'phone')), row(field('2', 'budget', { label: 'Theirs' }))], []), two([row(name), row(added('budget'))], [row(field('3', 'phone'))], []))[0], /, this build would move it back and put it in anew, with the settings of the spec, so what was changed of it there is not kept \(its label\)$/);
  // One that was put in there, which the build puts where the spec has it, is not taken out.
  assert.deepEqual(said(two([row(name)], [], []), two([row(name)], [row(budget)], []), two([row(name), row(budget)], [], [])), ['the field budget in the section "More": added there, this build would move it to the section "Main"']);
  // And one that was taken out there and that the build puts into another section.
  assert.deepEqual(said(before, two([row(name)], [row(field('3', 'phone'))], []), two([row(name)], [row(field('3', 'phone')), row(added('budget'))], [])), ['the field budget in the section "Main": taken out there, this build would put it into the section "More"']);
  // The edit that was not confirmed had moved it: nobody else's.
  assert.equal(changedThere(before, there, there, there)[0].own, true);
  assert.deepEqual(leftOfEdit(before, there, before, before), ['the field budget: moved from the section "Main" to the section "More" in the edit that was not saved']);
});

test('a row that is left empty is one the others can be told from, and two of them are not', () => {
  const [name, note] = [field('1', 'name'), field('2', 'note')];
  const saving = main(row(name), row(), row(added('note')));
  assert.equal(said(main(row(name), row(note)), main(row(name), row()), saving)[0], 'the field note in the section "Main": taken out there, this build would save it again');
  for (const line of said(main(row(name), row(note), row()), main(row(name), row(), row()), main(row(name), row(), row(), row(added('note'))))) assert.match(line, /this build may change it$/);
});

test('a list that gained or lost an entry of nothing gives a list all the same', () => {
  for (const at of [(copy) => copy.tabs, (copy) => copy.tabs[0].columns, (copy) => copy.tabs[0].columns[0].sections, (copy) => copy.tabs[0].columns[0].sections[0].rows, (copy) => copy.tabs[0].columns[0].sections[0].rows[0].cells, (copy) => copy.bag.c]) {
    const more = structuredClone(BASE);
    at(more).push(null);
    for (const [base, there] of [[BASE, more], [more, BASE]]) {
      for (const wanted of [base, there]) assert.ok(said(base, there, wanted).length > 0);
      assert.ok(leftOfEdit(base, there, base, base).length > 0);
    }
  }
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

test('whatever somebody and the build do with the fields of three sections, each sentence is what the saved form then has', () => {
  let seed = 11;
  const draw = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const [names, sections] = [['name', 'budget', 'phone', 'city', 'street'], ['Main', 'More', 'Last', null]];
  // Where each field is, and its label.
  const next = (state) => Object.fromEntries(names.map((name) => { const [at, label] = state[name]; return [name, [draw(3) ? at : sections[draw(4)], draw(4) ? label : `L${draw(3)}`]]; }));
  // A section with nothing in it is not there at all, in one half of the cases.
  const rowsOf = (cells, pairs) => (pairs ? cells.flatMap((cell, n) => (n % 2 ? [] : [row(...cells.slice(n, n + 2))])) : cells.map((cell) => row(cell)));
  const shape = (state, ids, bare, pairs) => form(sections.slice(0, 3).filter((title) => !bare || names.some((name) => state[name][0] === title)).map((title) => section(title, title, ...rowsOf(names.filter((name) => state[name][0] === title).map((name) => field(ids(name), name, { label: state[name][1] })), pairs))));
  let [said, unknown] = [0, 0];
  for (let i = 0; i < 3000; i++) {
    const before = Object.fromEntries(names.map((name) => [name, [sections[draw(4)], name]]));
    const there = next(before);
    const wanted = next(there);
    // A field the build puts in again has an id drawn anew.
    const [base, server, saving] = [[before, String], [there, String], [wanted, (name) => (there[name][0] ? name : `drawn-${name}`)]].map(([state, ids]) => shape(state, ids, i % 2 === 1, i % 4 > 1));
    const lines = changedThere(base, base, server, saving);
    for (const name of names) {
      const mine = lines.filter(({ line }) => line.startsWith(`the field ${name}`)).map(({ line }) => line);
      const [[was], [is, label], [then, saved]] = [before[name], there[name], wanted[name]];
      if (was && is && was !== is) assert.equal(mine.length, 1, `case ${i} ${name}: ${mine.join(' | ')}`);
      for (const line of mine) {
        said += 1;
        const promise = line.slice(line.lastIndexOf(', this build ') + 2);
        const text = `case ${i}: ${line} | there ${is} ${label}, saved ${then} ${saved}`;
        const moved = /^this build would (?:move it to|put it into) the section "([^"]*)"/.exec(promise);
        // Where it is moved and its label is another one as well, the promise says so, and also where the label somebody gave it as they moved it stays.
        if (was && is && is !== was && /^this build would move it/.test(promise) && !/ put it in anew/.test(promise)) assert.equal(promise.includes(` and keep its label ${JSON.stringify(label)}`), before[name][1] !== label && saved === label, text);
        if (/^this build would move it/.test(promise)) assert.equal(promise.includes(` from ${JSON.stringify(label)} to ${JSON.stringify(saved)})`) || / put it in anew/.test(promise), saved !== label, text);
        if (promise === 'this build may change it') unknown += 1;
        else if (promise === 'this build keeps it so') assert.deepEqual([then, saved], [is, label], text);
        else if (promise === 'this build would take it out' || promise === 'this build puts it back if the spec has it') assert.equal(then, null, text);
        else if (promise.startsWith('this build would move it back') || promise === 'this build would save it again') assert.equal(then, was, text);
        else if (moved) assert.equal(then, moved[1], text);
        else if (/^this build would save "/.test(promise)) assert.deepEqual([then, `this build would save ${JSON.stringify(saved)}`], [is, promise], text);
        else { assert.match(promise, /keeps it, but would change in it|this build keeps it/, text); assert.equal(then, is, text); }
      }
    }
  }
  assert.ok(said > 3000 && unknown < said / 5, `${unknown} of ${said} could not be told`);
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
        if (what === 0) at.reverse(); else if (what === 1) at.splice(draw(at.length + 1), 1); else if (at.length) at.splice(draw(at.length + 1), 0, draw(6) ? structuredClone(at[draw(at.length)]) : null);
      } else if (name === undefined || what === 0) at.more = draw(9); else if (what === 1) delete at[name]; else if (what === 2) at[name] = null; else if (typeof at[name] === 'string') at[name] = `v${draw(3)}`;
    }
    const same = canonical(copy) === canonical(start);
    for (const [a, b] of [[start, copy], [copy, start]]) {
      const found = differences(a, b);
      assert.equal(found.length === 0, same, `case ${i}`);
      assert.equal(said(a, b, a).length > 0, !same);
      for (const one of found) assert.ok(one.what && !/undefined/.test(one.what), one.what);
    }
  }
});
