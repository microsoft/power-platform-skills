'use strict';
// The detached processes a plugin script a test runs leaves behind, and a wait for them to end.
//
// A script that reports its run (build-model-app, genpage-upload, smoke-eval) starts the telemetry sender detached and returns
// without waiting for it (lib/telemetry/lib/emit-spawn.js). Under the opt-out it still writes the event under its config folder,
// so it can outlive the run that started it, and the test that ran it:
//   - on Windows it holds the folder it was started in (the run's) until it ends, so a test that removes that folder is refused
//     (EPERM) for as long as it runs;
//   - anywhere, a sender still running when the test removes its config folder makes that folder again (`mkdir -p`) and leaves it.
// A helper that runs a script to its end starts it with track(), and once it has ended awaits waitForDetached() before it
// answers: the test then removes folders nothing of the run still uses.
//
// Loaded with `--require` in the child (track() gives the flag and the variable), this module notes the pid of every process the
// child starts with `detached: true` in the file the variable names, one per line, e.g.
//   12345
//   12399
// It only notes them: what the child starts, and how, is unchanged. Required by the test itself (for track / waitForDetached), the
// variable is unset there and nothing is installed.
const fs = require('node:fs');

const ENV = 'MODEL_APPS_TEST_DETACHED_PIDS';

function install(file) {
  const childProcess = require('node:child_process');
  const { spawn } = childProcess;
  // Replaced on the module object before any plugin module loads, so one that destructures `spawn` at load (emit-spawn.js does)
  // takes this one.
  childProcess.spawn = function spawnNotingDetached(...args) {
    const child = spawn.apply(this, args);
    // spawn(command[, args][, options]): the options are the first plain object after the command.
    const options = args.slice(1).find((a) => a && typeof a === 'object' && !Array.isArray(a));
    if (options && options.detached && Number.isInteger(child.pid)) {
      try { fs.appendFileSync(file, `${child.pid}\n`); } catch { /* a note that cannot be written must not change the run */ }
    }
    return child;
  };
}

if (process.env[ENV]) install(process.env[ENV]);

/**
 * The environment and the node flags that make a child note its detached processes in `file`.
 * @param {object} env - the child's environment
 * @param {string} file - where the pids go: a folder the test removes, outside anything a test records
 * @returns {{ env: object, args: string[] }} `args` go before the script (node's own flags)
 */
function track(env, file) {
  return { env: { ...env, [ENV]: file }, args: ['--require', __filename] };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, and is another user's (a pid reused since); ESRCH: gone.
    return error.code === 'EPERM';
  }
};

/**
 * Waits until every process in `pids` has ended, or the limit has passed. The sender with a config folder of the test's own ends in
 * well under a second; the limit is for one held up by a busy machine.
 *
 * A pid still running at the limit is NOT ended: it may no longer be the process that was noted. Windows hands a pid out again within
 * seconds while a suite starts processes (with twelve workers starting node, about a third of the ended senders' pids were taken again
 * within 20 s, the first after under 3 s), and a sender that ended before this wait began, or between two looks, leaves its pid to whatever
 * starts next — at times another test file's own process. Ending it killed that file with no failing test, only node:test's `'test failed'`
 * some 20 s after it started, and its temporary folders left behind. Nothing cheap tells the two apart there (host/process-owner.js
 * reads a start time on Linux only), so the wait stops and leaves the process alone: a sender that really is still running is then
 * named by the removal it holds up, or by the folder it leaves (scripts/run-tests.js).
 * @param {number[]} pids
 * @param {number} [limitMs]
 * @returns {Promise<number[]>} the pids still running at the limit (none when every process ended)
 */
async function waitForPids(pids, limitMs = 20000) {
  const until = Date.now() + limitMs;
  for (let left = pids.filter(alive); left.length; left = left.filter(alive)) {
    if (Date.now() > until) return left;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return [];
}

/**
 * Waits for every process noted in `file` (track) to end; none noted, or no file, is no wait.
 * @param {string} file
 * @param {number} [limitMs]
 */
async function waitForDetached(file, limitMs) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  await waitForPids(text.split('\n').filter(Boolean).map(Number).filter(Number.isInteger), limitMs);
}

module.exports = { track, waitForDetached, waitForPids };
