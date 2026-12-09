'use strict';
// Counts the exceptions thrown while `fn` runs, caught or not, through a same-thread inspector session that pauses on every
// exception (https://chromedevtools.github.io/devtools-protocol/v8/Debugger/#method-setPauseOnExceptions) and resumes at once.
// A same-thread session's `Debugger.paused` is delivered synchronously, as the throw happens, so the count covers a synchronous `fn`
// exactly. It is how a test pins work that leaves no other trace: support/clone.js's brand probes each throw a TypeError it
// catches, and a copy that skips them throws none.
const inspector = require('node:inspector');

function counting() {
  const session = new inspector.Session();
  session.connect();
  let thrown = 0;
  session.on('Debugger.paused', () => {
    thrown += 1;
    session.post('Debugger.resume');
  });
  session.post('Debugger.enable');
  session.post('Debugger.setPauseOnExceptions', { state: 'all' });
  return {
    thrown: () => thrown,
    stop() {
      session.post('Debugger.setPauseOnExceptions', { state: 'none' });
      session.post('Debugger.disable');
      session.disconnect();
    },
  };
}

function thrownDuring(fn) {
  const counter = counting();
  try {
    const value = fn();
    return { value, thrown: counter.thrown() };
  } finally {
    counter.stop();
  }
}

// The same for an asynchronous `fn`: every exception thrown on this thread until its promise settles, other work included, so a
// caller compares two counts taken alike rather than reading one as exact.
async function thrownWhile(fn) {
  const counter = counting();
  try {
    const value = await fn();
    return { value, thrown: counter.thrown() };
  } finally {
    counter.stop();
  }
}

module.exports = { thrownDuring, thrownWhile };