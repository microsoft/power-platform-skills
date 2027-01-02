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
const usingFolders = new Set();

test.after(async () => {
  // node:test can report a timeout before the async test body has finished unwinding.
  await Promise.allSettled(usingFolders);
  // A folder a child process just used can refuse its removal for a moment on Windows (helpers/remove-tree.js).
  for (const dir of made.splice(0)) removeTreeSync(dir);
  // On Windows the plugin may still be making its private folder in the configuration folder, in a thread a build started and did not need; its own exit handler, registered by then, waits for
  // that thread (host/private-account-folder.js). So that folder is removed once more, after it.
  if (configDir) process.once('exit', () => removeTreeSync(configDir));
});

function beforeTempCleanup(work) {
  usingFolders.add(work);
  const done = () => usingFolders.delete(work);
  work.then(done, done);
  return work;
}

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

let configDir = null;

/**
 * The POWER_PLATFORM_SKILLS_CONFIG_DIR to give a plugin script this test file runs as a process of its own, made on first use and
 * removed with the file's other folders. A script that reports its run (build-model-app, genpage-upload) starts a detached telemetry
 * sender; the opt-out stops it sending, not logging the event under its config folder, and with no folder named that log goes to the
 * real home's ~/.power-platform-skills — a session folder per run, for good. A helper that removes NODE_TEST_CONTEXT from its child
 * (which otherwise keeps the event from being reported at all) must name this folder too.
 * @returns {string}
 */
function childConfigDir() {
  configDir ??= makeTempDir('child-config-');
  return configDir;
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

/**
 * Gives THIS test file's process its own POWER_PLATFORM_SKILLS_CONFIG_DIR (childConfigDir's folder), and returns it. A test that runs
 * a placed page create in process must call it first: it keeps a record, under the config folder, of a
 * create that did not finish, which the next run of the same command reads. Under the real home, a record a test left would outlive the
 * suite and steer a later run of the same test, and a test file running beside it at the same moment could meet it.
 * @returns {string}
 */
function ownConfigDir() {
  process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = childConfigDir();
  return process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR;
}

module.exports = { makeTempDir, childConfigDir, ownConfigDir, withoutPath, beforeTempCleanup };
