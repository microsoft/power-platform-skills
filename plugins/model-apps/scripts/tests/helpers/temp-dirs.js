'use strict';
// Temporary folders for a test file, removed when the file's tests are done.
//
// node --test runs every test file in its own process, several at once, and a folder a test leaves in the OS temp
// folder stays there for good. A full run of this suite used to leave about 260 of them, so a developer's temp folder
// grew by hundreds of thousands of entries. scripts/run-tests.js now runs the suite in a temporary folder of its own and
// fails when anything is left in it, so a test must remove what it makes; this is the shared way to do that.
//
// The removal is registered as a root `after` hook of the test file that loads this module, so a folder can outlive the
// test that made it (some tests hand a folder to the next), but never the file. Require this module at the TOP of a test
// file: node:test attaches a hook to the test that is running when the hook is registered, so a hook registered from
// inside a test would run when that one test ends, and the folders made by later tests would be left behind.
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { removeTreeSync } = require('./remove-tree.js');

const made = [];

test.after(() => {
  // A folder a child process just used can refuse its removal for a moment on Windows (helpers/remove-tree.js).
  for (const dir of made.splice(0)) removeTreeSync(dir);
});

/**
 * A new, empty folder under the OS temp folder, removed after the last test of the file that loaded this module.
 * @param {string} prefix - the start of the folder's name (mkdtemp adds six random characters)
 * @returns {string} the folder's path
 */
function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}

/**
 * `text` with every mention of `dir` — as written, and as JSON writes it (a Windows path's backslashes doubled) — replaced by `<dir>`.
 * A message that names a file by its full path carries the name of the OS temp folder, which is the machine's and not the code's: a check
 * that the message never says a word (`delete`) failed whenever the temp folder's own path held it. Check the words with the path taken out.
 * @param {string} text
 * @param {string} dir
 * @returns {string}
 */
function withoutPath(text, dir) {
  // An empty `dir` would split between every character and leave a word check nothing to find: refused, so a check can never pass that way.
  if (typeof dir !== 'string' || dir.length === 0) throw new TypeError('withoutPath: a non-empty dir is required');
  return [dir, JSON.stringify(dir).slice(1, -1)].reduce((out, spelling) => out.split(spelling).join('<dir>'), text);
}

module.exports = { makeTempDir, withoutPath };
