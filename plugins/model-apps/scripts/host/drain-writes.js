'use strict';
// The wait a command makes for the lines it printed on its way, before it prints its result and ends with `process.exit`.
//
// WHY. On Linux and macOS a write to a pipe that the pipe cannot take at once is queued, and `process.exit` drops the queue
// (https://nodejs.org/api/process.html#a-note-on-process-io). makeWritesBlocking (output-redaction.js) covers a process's LAST writes; it cannot help
// lines ALREADY queued when it is called. The lines of a plan or a teardown preview are written in one go, with no turn of the event loop
// between them, so everything past what the pipe took at once (64 KiB on Linux) was lost: a plan of 30,604 steps printed 2 MB of lines and a
// reader got between 8 KB and 0.25 MB of them, with exit status 0 and the whole result on stdout.
//
// A command loads this file only when its stderr holds such lines, so a run whose lines were taken as they came - and any run on Windows - pays
// nothing for it.
const { Writable } = require('node:stream');

/**
 * Waits until `stream` has handed on what was written to it so far; at once where nothing is queued (`writableLength` 0): a terminal, a file, any
 * pipe on Windows, a pipe whose reader kept up. A reader that has stopped reading holds the process here, as a blocking
 * last write does. One that closed its end does not: the queued write fails, and that is no error of the command, whose result is still to be
 * printed - so the stream's error is listened for, for as long as the process still runs. Never rejects.
 *
 * The wait is an empty write's callback, made by the stream's own class and not through the guards of output-redaction.js, which read each write
 * for a token and would take an empty one for the end of an escape.
 * @param {import('node:stream').Writable} stream
 */
async function drainWrites(stream) {
  if (!(stream.writableLength > 0)) return;
  try {
    stream.on('error', () => {});
    await new Promise((resolve) => { Writable.prototype.write.call(stream, '', resolve); });
  } catch {
    // Not a stream of Node's own (a test's stand-in): there is nothing of it to wait for.
  }
}

module.exports = { drainWrites };
