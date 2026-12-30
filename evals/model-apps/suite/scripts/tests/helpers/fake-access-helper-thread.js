'use strict';
// A stand-in for the thread host/windows-access-helper.js starts (host/windows-access-helper-worker.js): the same messages, on the same port and the same shared signal, and NO program. What
// the program would have printed is scripted by the test (`workerData.plan`), so a start that never comes, a request that is never answered and a program that ends early can be had on every
// platform, without Windows PowerShell, and without waiting for a real program to be slow.
//
//   plan.start    'ready' (the default): `{ pid }`, then the line `ready`
//                 'silent': nothing at all                          'no-ready': `{ pid }`, and then nothing
//                 'ended': `{ pid }`, then it ends before `ready`   'not-started': it ends with no pid (the program could not be started)
//                 'not-ready': `{ pid }`, then a line that is not `ready`
//   plan.answers  one per request, in order (then 'echo'):
//                 'echo': `<n> ok` and the request's values as the helper would give them back      { value: text }: `<n> ok <text>`
//                 'no': `<n> no`    'silent': no answer    'ended': the program ends    'garbage': a line that is not an answer
//                 'overflow-at-end': no answer, and the overflow is marked when the thread is asked to end the program (as the real thread marks one it finds while the program is ended)
// Like the real thread, it says `{ ended }` once, and last; and it acknowledges a request to end (null) with it.
const { workerData } = require('node:worker_threads');

const { port, signal: shared, plan = {} } = workerData;
const signal = new Int32Array(shared);
const answers = [...(plan.answers || [])];
const encoded = (text) => (text === '' ? '-' : Buffer.from(text, 'utf16le').toString('base64'));
let stopped = false;
let overflowAtEnd = false;

const hand = (message) => {
  Atomics.add(signal, 1, 1);
  port.postMessage(message);
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
};
const stop = (why) => {
  if (stopped) return;
  stopped = true;
  if (overflowAtEnd) Atomics.store(signal, 2, 1);
  hand({ ended: why });
};

port.on('message', (line) => {
  if (line === null) {
    stop('ended');
    return;
  }
  if (stopped) return;
  // `<n> <verb> <value> [<value>]`, each value base64 of UTF-16 (host/windows-access-helper.js, HOW IT IS ASKED).
  const [id, verb, ...values] = line.split(' ');
  const how = answers.length > 0 ? answers.shift() : 'echo';
  if (how === 'echo') hand({ line: `${id} ok ${verb === 'read' ? `${values[0]} -` : values[0]}` });
  else if (how && typeof how === 'object') hand({ line: `${id} ok ${encoded(how.value)}` });
  else if (how === 'no') hand({ line: `${id} no` });
  else if (how === 'ended') stop('exited 1');
  else if (how === 'garbage') hand({ line: 'not an answer' });
  else if (how === 'overflow-at-end') overflowAtEnd = true;
  else if (how !== 'silent') throw new Error(`the stand-in thread has no answer ${JSON.stringify(how)}`);
});

const start = plan.start || 'ready';
const PID = 424242;
if (start === 'not-started') stop('could not be started: ENOENT');
else if (start !== 'silent') {
  hand({ pid: PID });
  if (start === 'ready') hand({ line: 'ready' });
  else if (start === 'not-ready') hand({ line: 'hello' });
  else if (start === 'ended') stop('exited 1');
  else if (start !== 'no-ready') throw new Error(`the stand-in thread has no start ${JSON.stringify(start)}`);
}
