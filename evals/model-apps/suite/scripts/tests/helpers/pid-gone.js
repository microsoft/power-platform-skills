'use strict';
// Proves the precondition of a test whose next step takes over what a child process that died left behind (a lease, a workspace): that no process
// has the dead owner's pid. The production code takes a dead owner's lease over only once `process.kill(pid, 0)` answers ESRCH (host/process-owner.js),
// and on Windows, where there is no cheap start time to tell two processes with one pid apart, a freed pid is often handed to another process within
// seconds on a busy machine: the icacls or PowerShell that the next run starts, or anyone's. The next run then rightly keeps the lease ("another
// build may be applying …"), and such a run cannot show a takeover at all.
// So these helpers check the premise, never the product: they wait (bounded) for the pid to be free, and then the step under test runs ONCE and its
// first answer is the one the test asserts. Nothing here runs a product step again, so a product that wrongly refuses fails the test.
// https://nodejs.org/api/process.html#processkillpid-signal
const PID_GONE_WAIT_MS = 60000;

// Whether `pid` names a process now: kill(pid, 0) succeeds, or answers EPERM (it exists and is another user's). ESRCH is "no such process"; any
// other answer says nothing about the pid, so it is thrown rather than read either way.
function pidInUse(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e && e.code === 'ESRCH') return false;
    if (e && e.code === 'EPERM') return true;
    throw new Error(`probing pid ${pid} failed unexpectedly: ${(e && (e.code || e.message)) || e}`, { cause: e });
  }
}

// Waits until no process has `pid`. A reuser is usually short-lived, so a bounded wait restores the premise; one that outlives the wait means
// Windows gave the dead owner's pid to another live process, and the test says exactly that instead of asserting a takeover it cannot see.
async function untilPidGone(pid, ms = PID_GONE_WAIT_MS) {
  const until = Date.now() + ms;
  while (pidInUse(pid)) {
    if (Date.now() > until) {
      throw new Error(`pid ${pid}, of an owner that has ended, still names another live process after ${ms} ms (the system gave it out again): `
        + 'this test cannot show a takeover of what that owner left');
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// Proves the dead owner's `pid` free, then runs `step` once and answers its first result. The pid is the one the test itself spawned and
// reaped: a caller that cannot name it has no premise to prove, and is refused rather than let through to a takeover it cannot show.
async function onceOwnerGone(pid, step, ms = PID_GONE_WAIT_MS) {
  if (!Number.isInteger(pid) || pid <= 0) throw new TypeError(`onceOwnerGone needs the pid of the owner that ended, not ${pid}`);
  await untilPidGone(pid, ms);
  return step();
}

// For the message of an assertion on such a first result: the pid can still be given out again between the check above and the step's own probe,
// and when that is what happened the failure says so — it fails all the same. `ranAs` is the pid the step ran as, when it was a process of its own:
// Windows ignores a pid's low two bits, so a pid in the same group of four names the same process.
function reuseNote(pid, ranAs) {
  if (pid === null || pid === undefined) return '';
  const slot = (p) => (process.platform === 'win32' ? Math.floor(p / 4) : p);
  const why = 'the system gave the dead owner\'s pid out again after it was seen free, so this run could not show a takeover';
  if (ranAs !== undefined && slot(ranAs) === slot(pid)) return ` [the run itself had pid ${ranAs}, the dead owner's ${pid}: ${why}]`;
  try {
    return pidInUse(pid) ? ` [pid ${pid}, the dead owner's, names a live process again: ${why}]` : '';
  } catch {
    return '';
  }
}

module.exports = { untilPidGone, onceOwnerGone, reuseNote, pidInUse };
