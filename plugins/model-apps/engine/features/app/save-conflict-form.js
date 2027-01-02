'use strict';
// What a stop of a form lists (save-conflict.js): every difference between the states it was decided on, in words. Nothing is decided here. Pure.
const { differences, has } = require('../../support/form-differences.js');
const { canonical } = require('./save-conflict-facts.js');

const say = (value) => (value === undefined ? 'nothing' : JSON.stringify(value));
const inside = (one, other) => one !== other && one.startsWith(`${other.slice(0, -1)},`);
// Steps after the layout save these of the same form in the same run, from the spec: what they make of it is not in the copy that is looked at here.
const LATER = /\b(handler|event|library|page|DisplayConditions)\b/;

// What the save would make of one thing that was changed there. `touched`: all that differs between the form there and the copy that would be saved; `after`: what that copy differs in from the
// form as it was. Every sentence is a promise, so it says that something stays only where the copy has the very same change; where that cannot be told, it says so.
function outcome({ text, place, kind, what, to }, touched, after) {
  const hit = touched.find((one) => one.place === place && (one.kind === 'order') === (kind === 'order')) || touched.find((one) => one.kind !== 'order' && inside(place, one.place))
    || (kind === 'removed' && touched.find((one) => one.kind === 'added' && one.text === text)); // put in again, under an id drawn anew
  if (hit && hit.kind === 'order') return `this build would put them in the order ${[hit.to].flat().join(', ')}`;
  if (hit) return { value: `this build would save ${say(hit.to)}`, added: 'this build would save it again', removed: 'this build would take it out' }[hit.kind];
  const inner = touched.filter((one) => inside(one.place, place));
  if (inner.length) return `this build keeps it, but would change in it ${inner.map((one) => `${one.what} (${{ value: `to ${say(one.to)}`, added: 'added', removed: 'taken out', order: 'another order' }[one.kind]})`).join(', ')}`;
  if (!after.some((one) => one.kind === kind && one.place === place && canonical(one.to) === canonical(to))) return 'this build may change it';
  if (kind === 'removed') return 'this build puts it back if the spec has it';
  return LATER.test(what) ? 'this build keeps it so, but for what the spec says of it' : KEPT;
}
const KEPT = 'this build keeps it so';
// A part has its label twice: as its own, and in the XML beside the other languages. The SDK writes the second from the first as it saves, so only the first says what this build makes of it.
const isSaidBefore = (one, all) => /: its labels\.label \d+\.description$/.test(one.what) && all.some((other) => other.part === one.part && /: its (control\.)?label$/.test(other.what) && other.kind === one.kind && other.from === one.from && other.to === one.to);

/**
 * What the environment has that the earlier save had not read, each with what this build makes of it: [{ line, own, kept }], never empty where the two differ. `own`: the edit that was not
 * confirmed has the same, so it need not be anybody's; `kept`: this build leaves it as it is.
 */
function changedThere(base, local, server, wanted) {
  const [touched, edited, after] = [[server, wanted], [base, local], [base, wanted]].map((two) => differences(...two));
  return differences(base, server).filter((one, i, all) => !isSaidBefore(one, all)).map((one) => {
    const { what, kind, from, to } = one;
    const now = { value: `changed there from ${say(from)} to ${say(to)}`, added: 'added there', removed: 'taken out there', order: `changed there from ${[from].flat().join(', ')} to ${[to].flat().join(', ')}` }[kind];
    const own = edited.some((edit) => edit.kind === kind && (edit.text === one.text || edit.place === one.place) && (kind === 'removed' || has(to, edit.to)));
    const then = outcome(one, touched, after);
    return { line: `${what}: ${now}${own ? ', as the earlier edit that was not confirmed has it' : ''}, ${then}`, own, kept: then === KEPT };
  });
}

/** What the edit that was not saved had changed and neither the environment nor this build's copy has, as lines. */
function leftOfEdit(base, local, server, wanted) {
  const there = [server, wanted].flatMap((state) => differences(base, state));
  return differences(base, local).filter((one) => !there.some((other) => other.kind === one.kind && other.text === one.text && has(other.to, one.to))).map(({ what, kind, from, to }) => `${what}: ${{ value: `${say(to)} in the edit that was not saved (before: ${say(from)})`, added: 'added in the edit that was not saved', removed: 'taken out in the edit that was not saved', order: `${[to].flat().join(', ')} in the edit that was not saved` }[kind]}`);
}

module.exports = { changedThere, leftOfEdit };
