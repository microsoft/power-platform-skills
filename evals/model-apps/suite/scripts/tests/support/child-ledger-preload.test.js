'use strict'; // @test area=support layer=unit kind=guard
// The leftover attribution of helpers/child-ledger-preload.js: a process counts as the batch's only by an id the ledger holds AND a
// start time that fits it, because Windows reuses a freed id within seconds and other runs on the machine take them.
const test = require('node:test');
const assert = require('node:assert/strict');
const { attribute } = require('../helpers/child-ledger-preload.js');

const T0 = 1_000_000;
const CHECKOUT = 'd:\\checkout';
const opts = { since: T0, self: new Set([1]), mentions: [CHECKOUT] };
const start = (pid, t, test = 'a test') => ({ ev: 'start', pid, ppid: 1, t, origin: 'scripts/tests/x.test.js', test, cmd: 'x.test.js' });
const spawn = (pid, t, test = 'a test') => ({ ev: 'spawn', how: 'spawn', pid, t, origin: 'scripts/tests/x.test.js', test, cmd: 'node child.js' });
const exit = (pid, t) => ({ ev: 'exit', pid, t });
const proc = (pid, ppid, created, cmd = 'node elsewhere.js') => ({ pid, ppid, created, name: 'node.exe', cmd });
const pids = (r) => r.left.map((p) => p.pid).sort((a, b) => a - b);

test('a live child the ledger started, and what it started, are leftovers named by their test', () => {
  const r = attribute([start(10, T0), spawn(11, T0 + 100, 'leaves a child')], [proc(11, 10, T0 + 150), proc(12, 11, T0 + 400)], opts);
  assert.deepEqual(pids(r), [11, 12]);
  assert.ok(r.left.every((p) => p.test === 'leaves a child'));
  assert.deepEqual(r.unattributed, []);
});

test('an id the ledger once held, now another process\'s, is not the batch\'s, nor is anything that process started', () => {
  const lines = [start(10, T0), spawn(20, T0 + 100), exit(20, T0 + 900)];
  // 20 ended and was given to a process started later; 21 is that process's child.
  const r = attribute(lines, [proc(20, 4, T0 + 60_000), proc(21, 20, T0 + 61_000)], opts);
  assert.deepEqual(pids(r), []);
});

test('a test worker whose end is not recorded: a live holder of its id with another start time is not it, nor are its children', () => {
  const r = attribute([start(30, T0)], [proc(30, 4, T0 + 60_000), proc(31, 30, T0 + 61_000, `node ${CHECKOUT}\\x.js`)], opts);
  assert.deepEqual(pids(r), []);
});

test('the orphan of an ended ledger process counts only when it started while that process ran', () => {
  const lines = [start(10, T0), spawn(40, T0 + 100), exit(40, T0 + 5_000)];
  assert.deepEqual(pids(attribute(lines, [proc(41, 40, T0 + 2_000)], opts)), [41]);
  assert.deepEqual(pids(attribute(lines, [proc(41, 40, T0 + 30_000)], opts)), []);
});

test('the orphan of a ledger process whose end is unknown counts only when it names this checkout; otherwise it is not reported', () => {
  const lines = [start(50, T0)];
  assert.deepEqual(pids(attribute(lines, [proc(51, 50, T0 + 2_000, `node ${CHECKOUT}\\scripts\\x.js`)], opts)), [51]);
  const r = attribute(lines, [proc(51, 50, T0 + 2_000)], opts);
  assert.deepEqual(pids(r), []);
  assert.deepEqual(r.unattributed, []);
});

test('a process naming this checkout that started during the batch but that the ledger cannot place is reported unattributed', () => {
  const r = attribute([start(10, T0)], [proc(60, 4, T0 + 500, `node ${CHECKOUT}\\y.js`), proc(61, 4, T0 - 500, `node ${CHECKOUT}\\y.js`), proc(1, 4, T0 + 500, `node ${CHECKOUT}\\driver.js`)], opts);
  assert.deepEqual(r.unattributed.map((p) => p.pid), [60]);
});

test('another command of the shell or agent that ran the driver is not the batch\'s, though it names this checkout', () => {
  // 3 (an agent) ran 2 (a shell), which ran the driver 1; 70 is the agent's next shell, 71 an orphan whose parent is gone.
  const table = [proc(3, 0, T0 - 9_000), proc(2, 3, T0 - 5_000), proc(1, 2, T0 - 4_000), proc(70, 3, T0 + 500, `pwsh -c dir ${CHECKOUT}`), proc(71, 99, T0 + 500, `node ${CHECKOUT}\\y.js`)];
  assert.deepEqual(attribute([start(10, T0)], table, opts).unattributed.map((p) => p.pid), [71]);
});
