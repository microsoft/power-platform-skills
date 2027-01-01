'use strict';
// What a stop of a form lists (save-conflict.js): every difference between the states it was decided on, in words. Nothing is decided here. Pure.
const { differences, has } = require('../../support/form-differences.js');

const say = (value) => (value === undefined ? 'nothing' : JSON.stringify(value));
const within = (one, other) => one === other || [[one, other], [other, one]].some(([a, b]) => b.startsWith(`${a.slice(0, -1)},`));

/** What the environment has that the earlier save had not read, each with what this build makes of it: lines for a maker. Never empty where the two differ. */
function changedThere(base, server, wanted) {
  const touched = differences(server, wanted);
  return differences(base, server).map(({ text, what, kind, from, to }) => {
    const hit = touched.find((one) => within(one.text, text) && one.kind !== 'order');
    const now = { value: `changed there from ${say(from)} to ${say(to)}`, added: 'added there', removed: 'taken out there', order: `changed there from ${[from].flat().join(', ')} to ${[to].flat().join(', ')}` }[kind];
    // What was taken out may come back at a later save of the same run (a handler, a quick view, a page), which this one does not show.
    const then = !hit ? (kind === 'removed' ? 'this build puts it back if the spec has it' : 'this build keeps it so') : hit.kind === 'value' ? `this build would save ${say(hit.to)}` : hit.kind === 'added' ? 'this build would save it again' : 'this build would take it out';
    return `${what}: ${now}, ${then}`;
  });
}

/** What the edit that was not saved had changed and neither the environment nor this build's copy has, as lines. */
function leftOfEdit(base, local, server, wanted) {
  const there = [server, wanted].flatMap((state) => differences(base, state));
  return differences(base, local).filter((one) => !there.some((other) => other.kind === one.kind && other.text === one.text && has(other.to, one.to))).map(({ what, kind, from, to }) => `${what}: ${{ value: `${say(to)} in the edit that was not saved (before: ${say(from)})`, added: 'added in the edit that was not saved', removed: 'taken out in the edit that was not saved', order: `${[to].flat().join(', ')} in the edit that was not saved` }[kind]}`);
}

module.exports = { changedThere, leftOfEdit };
