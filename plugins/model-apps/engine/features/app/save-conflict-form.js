'use strict';
// What a stop of a form lists (save-conflict.js): every difference between the states it was decided on, in words. Nothing is decided here. Pure.
const { differences, has, named, labelText, withoutRepeatedLabels } = require('../../support/form-differences.js');
const { canonical } = require('./save-conflict-facts.js');

const say = (value) => (value === undefined ? 'nothing' : JSON.stringify(value));
const textOf = (one) => (labelText(one) === undefined ? '' : ` (${say(labelText(one))})`);
const isIn = (path, head) => path.length >= head.length && head.every((step, i) => step === path[i]);
const pathOf = (place) => JSON.parse(place);
const inside = (one, other) => one !== other && isIn(pathOf(one), pathOf(other));
// Steps after the layout save these of the same form in the same run, from the spec: what they make of it is not in the copy that is looked at here.
const LATER = /\b(handler|event|library|page|DisplayConditions)\b/;
const [KEPT, UNKNOWN] = ['this build keeps it so', 'this build may change it'];

// The list whose entries nothing tells apart that a place leads through, or null. There a step says only how far down the list it was ("place 3").
function countedList(place) {
  const path = pathOf(place);
  const at = path.findIndex((step) => /^place \d+$/.test(step));
  return at < 0 ? null : path.slice(0, at);
}
// Whether the two are in one such list: then what the build changes there can not be told from what was changed there before.
const isMixedUp = (one, other) => [[one, other], [other, one]].some(([a, b]) => { const list = countedList(a); return !!list && isIn(pathOf(b), list); });

const lastStep = (place) => pathOf(place).pop();
const isSameThing = (one, other) => one.name === other.name && (lastStep(one.place) === lastStep(other.place) || /^the (field|page) /.test(one.name));
const cellOf = (value) => (value && Array.isArray(value.cells) && value.cells.length === 1 ? value.cells[0] : value);
const listOf = (place) => canonical(pathOf(place).slice(0, -1));

// The cells of a section, a column or a tab that came or went as a whole, each as if it had alone: at the place it has where its section stays.
function cellsIn(value, path, within) {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value.cells)) return value.cells.map((cell) => ({ cell, key: named(cell).key, name: named(cell).label })).filter(({ key }) => key).map(({ cell, key, name }) => ({ value: cell, place: canonical([...path, key]), name, within }));
  const { key, label, column } = named(value);
  const own = path.at(-1) === key || column ? within : label;
  const parts = ['columns', 'sections', 'rows'].filter((name) => Array.isArray(value[name]));
  return parts.flatMap((name) => value[name].flatMap((part) => cellsIn(part, name === 'rows' ? [...path, 'rows'] : [...path, named(part).key], named(part).label && !named(part).column && name !== 'rows' ? named(part).label : own)));
}
const isWhole = ({ kind, from, to }) => (kind === 'added' || kind === 'removed') && ['columns', 'sections', 'rows'].some((name) => Array.isArray(((to || from) || {})[name]));
const withCells = (found) => found.concat(found.filter(isWhole).flatMap((whole) => cellsIn(whole.to || whole.from, pathOf(whole.place), whole.name)
  .map(({ value, ...cell }) => ({ ...cell, text: cell.place, part: cell.place, kind: whole.kind, [whole.kind === 'added' ? 'to' : 'from']: value, of: whole }))));

// A row is nothing of its own: one that came or went with several cells is those cells.
const withoutRows = (found) => found.flatMap((one) => {
  const row = (one.kind === 'added' && one.to) || (one.kind === 'removed' && one.from);
  if (!row || !Array.isArray(row.cells) || row.cells.length < 2 || !row.cells.every((cell) => named(cell).key) || countedList(one.place)) return [one];
  return cellsIn(row, pathOf(one.place).slice(0, -1), one.within).map(({ value, ...cell }) => ({ ...one, ...cell, text: canonical([...pathOf(one.text).slice(0, -1), cell.name]), part: cell.place, what: `${cell.name}${one.within ? ` in ${one.within}` : ''}`, [one.kind === 'added' ? 'to' : 'from']: value }));
});

/** The differences, with what is gone in one place and there in another as one: kind 'moved', { gone, come }. Also where the section around it came or went. */
function withMoves(list) {
  const found = withCells(withoutRows(list));
  const pair = new Map();
  for (const gone of found.filter(({ kind }) => kind === 'removed')) {
    const came = found.filter((one) => one.kind === 'added' && isSameThing(one, gone));
    if (came.length === 1 && found.filter((one) => one.kind === 'removed' && isSameThing(one, came[0])).length === 1) pair.set(gone, came[0]);
  }
  // What went along with its section has not moved in it.
  for (const [gone, come] of pair) if (gone.of && come.of && pair.get(gone.of) === come.of) pair.delete(gone);
  const taken = new Set(pair.values());
  return found.filter((one) => !taken.has(one) && (!one.of || pair.has(one))).map((gone) => {
    const come = pair.get(gone);
    return come ? { ...come, kind: 'moved', what: come.name, from: gone.from, gone, come } : gone;
  });
}
const placeOf = (one) => one.within || 'the form';
function wayOf({ gone, come, from, to, name }) {
  const way = listOf(gone.place) === listOf(come.place) ? `within ${placeOf(come)}` : placeOf(gone) === placeOf(come) ? `from ${placeOf(gone)} to another ${placeOf(come).replace(/^the /, '')}` : `from ${placeOf(gone)} to ${placeOf(come)}`;
  const changes = withoutRepeatedLabels(differences(cellOf(from), cellOf(to), name)).filter((one) => !/: its (bag\.)?(id|uniqueid)$/i.test(one.what)).map((one) => ({ ...one, what: one.what.startsWith(`${name}: `) ? one.what.slice(name.length + 2) : one.what }));
  return { way, changes, changed: changes.length ? ` and changed (${listed(changes)})` : '' };
}
const listed = (changes) => changes.map((one) => `${one.what} ${one.kind === 'value' ? `from ${say(one.from)} to ${say(one.to)}` : `${one.kind}${textOf(one)}`}`).join(', ');
// What a thing that was moved there, and that this build moves again, has after the save: the settings the build writes itself (`again`: from the form there to the copy that is saved), and of those
// somebody changed as they moved it (`there`: null where it was not moved but put in) each that stays, or does not.
function settingsAfter(again, there) {
  const { changes } = wayOf(again);
  const theirs = there ? there.changes : [];
  const isWritten = (one) => changes.some((other) => other.place === one.place || inside(other.place, one.place) || inside(one.place, other.place));
  const [gone, kept] = [theirs.filter(isWritten), theirs.filter((one) => !isWritten(one))];
  const keeps = kept.length ? ` and keep ${kept.map((one) => `${one.what} ${one.kind === 'value' ? say(one.to) : one.kind === 'added' && textOf(one) ? say(labelText(one)) : 'as it is there'}`).join(', ')}` : '';
  if (lastStep(again.gone.place) === lastStep(again.come.place)) return `${changes.length ? ` and change it (${listed(changes)})` : ''}${keeps}`;
  return changes.length ? ` and put it in anew, with the settings of the spec${gone.length ? `, so what was changed of it there is not kept (${gone.map((one) => one.what).join(', ')})` : ''}${keeps}` : keeps;
}

// What the save would make of one thing that was changed there. `touched`: all that differs between the form there and the copy that would be saved; `after`: what that copy differs in from the
// form as it was. Every sentence is a promise, so it says that something stays only where the copy has the very same change; where that cannot be told, it says so.
function outcome(one, touched, after) {
  const { text, place, kind, what, to } = one;
  if (touched.some((other) => isMixedUp(place, other.place) || (other.gone && isMixedUp(place, other.gone.place)))) return UNKNOWN;
  const again = touched.find((other) => other.kind === 'moved' && other.gone.place === place && isSameThing(other, one));
  if (again && (kind === 'moved' || kind === 'added')) {
    const too = settingsAfter(again, one.gone ? wayOf(one) : null);
    return `${one.gone && listOf(again.come.place) === listOf(one.gone.place) ? 'this build would move it back' : `this build would move it to ${placeOf(again.come)}`}${too}`;
  }
  if (touched.some((other) => other.kind === 'moved' && (other.gone.place === place || inside(place, other.gone.place)))) return UNKNOWN;
  const plain = touched.filter((other) => other.kind !== 'moved');
  if (kind === 'removed') { // put in again, under an id drawn anew, or where the spec has it
    const back = plain.filter((other) => other.kind === 'added' && isSameThing(other, one));
    if (back.length === 1 && back[0].text !== text) return `this build would put it into ${placeOf(back[0])}`;
    if (back.length) return 'this build would save it again';
  }
  const hit = plain.find((other) => other.place === place && (other.kind === 'order') === (kind === 'order')) || plain.find((other) => other.kind !== 'order' && inside(place, other.place));
  if (hit && hit.kind === 'order') return `this build would put them in the order ${[hit.to].flat().join(', ')}`;
  if (hit && hit.kind === 'removed' && plain.some((other) => other.kind === 'added' && isSameThing(other, one))) return UNKNOWN;
  if (hit) return { value: `this build would save ${say(hit.to)}`, added: 'this build would save it again', removed: 'this build would take it out' }[hit.kind];
  const inner = touched.filter((other) => inside(other.place, place) || (other.gone && inside(other.gone.place, place)));
  if (inner.length) return `this build keeps it, but would change in it ${inner.map((other) => `${other.what} (${{ value: `to ${say(other.to)}`, added: 'added', removed: 'taken out', order: 'another order', moved: other.gone && `moved ${wayOf(other).way}` }[other.kind]})`).join(', ')}`;
  if (!after.some((other) => other.kind === kind && other.place === place && canonical(other.to) === canonical(to))) return UNKNOWN;
  if (kind === 'removed') return 'this build puts it back if the spec has it';
  return LATER.test(what) ? 'this build keeps it so, but for what the spec says of it' : KEPT;
}
/**
 * What the environment has that the earlier save had not read, each with what this build makes of it: [{ line, own, kept }], never empty where the two differ. `own`: the edit that was not
 * confirmed has the same, so it need not be anybody's; `kept`: this build leaves it as it is.
 */
function changedThere(base, local, server, wanted) {
  const [touched, edited, after] = [[server, wanted], [base, local], [base, wanted]].map((two) => withMoves(differences(...two)));
  return withMoves(withoutRepeatedLabels(differences(base, server))).map((one) => {
    const { what, kind, from, to } = one;
    const { way, changed } = one.gone ? wayOf(one) : {};
    const now = { value: `changed there from ${say(from)} to ${say(to)}`, added: `added there${textOf(one)}`, removed: `taken out there${textOf(one)}`, moved: `moved there ${way}${changed}`, order: `changed there from ${[from].flat().join(', ')} to ${[to].flat().join(', ')}` }[kind];
    const own = edited.some((edit) => edit.kind === kind && (edit.text === one.text || edit.place === one.place) && (kind === 'removed' || has(to, edit.to)));
    const then = outcome(one, touched, after);
    return { line: `${what}: ${now}${own ? ', as the earlier edit that was not confirmed has it' : ''}, ${then}`, own, kept: then === KEPT };
  });
}

/** What the edit that was not saved had changed and neither the environment nor this build's copy has, as lines. */
function leftOfEdit(base, local, server, wanted) {
  const there = [server, wanted].flatMap((state) => differences(base, state));
  const left = differences(base, local).filter((one) => !there.some((other) => other.kind === one.kind && other.text === one.text && has(other.to, one.to)));
  return withMoves(left).map((one) => { const { what, kind, from, to } = one; return `${what}: ${{ value: `${say(to)} in the edit that was not saved (before: ${say(from)})`, added: 'added in the edit that was not saved', removed: 'taken out in the edit that was not saved', moved: one.gone && `moved ${wayOf(one).way}${wayOf(one).changed} in the edit that was not saved`, order: `${[to].flat().join(', ')} in the edit that was not saved` }[kind]}`; });
}

module.exports = { changedThere, leftOfEdit };
