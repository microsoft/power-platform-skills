'use strict';

const assert = require('node:assert/strict');

const PROJECT = '<entities><entity>contoso_project</entity></entities>';
const TASK = '<entities><entity>contoso_task</entity></entities>';

// The rejected envelope falls back to publishTargets' worker pool. Its app waits for every table worker.
// Keep the exact sequence outside the declared slice, and the multiplicity and body of every send inside it.
function orderTablePair(published, start) {
  return [...published.slice(0, start), ...published.slice(start, start + 2).sort(), ...published.slice(start + 2)];
}

function assertTablePairControl(want, start) {
  const before = want.slice(0, start);
  const after = want.slice(start + 2);
  assert.deepEqual(orderTablePair([...before, TASK, PROJECT, ...after], start), want, 'either table may go first');
  for (const wrong of [
    [...before, PROJECT, PROJECT, ...after],
    [...before, PROJECT, ...after],
    [...before.slice(0, -1), PROJECT, before.at(-1), TASK, ...after],
    [...before, ...after, PROJECT, TASK],
  ]) assert.notDeepEqual(orderTablePair(wrong, start), want, 'a duplicate, missing, early or late send must still fail');
}

module.exports = { PROJECT, TASK, orderTablePair, assertTablePairControl };
