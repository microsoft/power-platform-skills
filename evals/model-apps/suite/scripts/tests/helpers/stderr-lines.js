'use strict';
// What a run writes to standard error, for a test that starts another run before the first has ended. Setting process.stderr.write in each run and putting back what was found there gives the lines of one to
// the other, and leaves the stream taken for the tests that follow, unless the runs end in the reverse order they began in. Here one writer is in place while any run is under way, and hands each write to
// the run whose async context it is made in; a write made in none goes to the stream.
const { AsyncLocalStorage } = require('node:async_hooks');

const linesOfRun = new AsyncLocalStorage();
let running = 0;
let stream;
/** Runs `work` and answers what it answers, what it writes to standard error added to `lines`. */
async function withStderrLines(lines, work) {
  if (running === 0) {
    stream = process.stderr.write;
    process.stderr.write = function write(text, ...rest) {
      const mine = linesOfRun.getStore();
      if (!mine) return stream.call(process.stderr, text, ...rest);
      mine.push(String(text));
      return true;
    };
  }
  running += 1;
  try { return await linesOfRun.run(lines, work); } finally {
    running -= 1;
    if (running === 0) process.stderr.write = stream;
  }
}

module.exports = { withStderrLines };
