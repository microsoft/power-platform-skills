'use strict';
// Runs one maker command in an OS process of its own (helpers/ordinary-view-process.js) over an organisation THIS process holds, so
// a sequence of runs — a stopped view create, its rerun, a teardown, the next build — shares only the folder on disk and the
// organisation, as a maker's runs do. `answer(req, text, from)` sees every request first (from: 'engine', 'today' or 'teardown') and
// answers it, or null to let the organisation answer.
const path = require('node:path');
const { fork } = require('node:child_process');
const { childConfigDir } = require('./temp-dirs.js');
const { track, waitForDetached } = require('./detached-children.js');
const { onceOwnerGone, reuseNote } = require('./pid-gone.js');

const CHILD = path.join(__dirname, 'ordinary-view-process.js');
// A body the organisation answers as bytes crosses the channel as base64.
const sendable = (res) => (res && Buffer.isBuffer(res.body) ? { ...res, body: undefined, b64: res.body.toString('base64') } : res);
let runs = 0;
const killedOwners = new Map();

async function inProcess(job, { orgOf, answer = null }) {
  const workspace = job.folder.workspaceDir;
  const killed = killedOwners.get(workspace);
  if (!killed) return runChild(job, orgOf, answer);
  // Keep the premise for the first reopen, without retrying or skipping a refused
  // build. The child can itself get the dead owner's pid after this check.
  return onceOwnerGone(killed, async () => {
    const run = await runChild(job, orgOf, answer);
    const blocked = ['build-locked', 'workspace-busy', 'pages-locked'].includes(run.failure?.code);
    if (!blocked && killedOwners.get(workspace) === killed) killedOwners.delete(workspace);
    const note = blocked && reuseNote(killed, run.pid);
    return note ? { ...run, stderr: run.stderr + note + '\n' } : run;
  });
}

function runChild(job, orgOf, answer) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    // The child is a command, not a test file: node:test must not take over its output. Without the mark, a build reports its run, so
    // the telemetry sender it starts is given a config folder this test file removes, never the real home (temp-dirs.js childConfigDir),
    // and is waited for before the run answers: a sender still running at the file's end would make that folder again after its removal.
    delete env.NODE_TEST_CONTEXT;
    env.POWER_PLATFORM_SKILLS_CONFIG_DIR = childConfigDir();
    // A pid file of this run's own, as helpers/cli-characterization.js keeps one per run: the config folder is one for the whole test
    // process, and a file shared by every run made each build wait for the sender of every build before it. Windows hands an ended
    // sender's pid to the next process within seconds (detached-children.js), so one of those pids alive again held each later build
    // for the whole 20 s limit: a file of a few dozen builds then took many minutes.
    runs += 1;
    const pids = path.join(env.POWER_PLATFORM_SKILLS_CONFIG_DIR, `detached-${process.pid}-${runs}.pids`);
    const tracked = track(env, pids);
    const child = fork(CHILD, [], { env: tracked.env, execArgv: [...process.execArgv, ...tracked.args], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let log = '';
    let out = null;
    let stopped = null;
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    child.on('message', async (m) => {
      if (stopped) return;
      if (m.t === 'done') { out = m.out; return; }
      try {
        const res = m.t === 'answer' ? (answer ? await answer(m.req, m.req.body, m.from) : null) : await orgOf.request(m.req);
        if (!stopped) child.send({ reply: m.n, res: sendable(res === undefined ? null : res) });
      } catch (error) {
        if (stopped) return;
        stopped = { error };
        child.kill();
      }
    });
    child.on('exit', async (code) => {
      await waitForDetached(pids);
      if (stopped) {
        killedOwners.set(job.folder.workspaceDir, child.pid);
        return reject(stopped.error);
      }
      if (!out) return reject(new Error(`the ${job.kind} process ended (${code}) without its result:\n${log.slice(-3000)}`));
      if (out.thrown) return reject(new Error(`the ${job.kind} process threw:\n${out.thrown}`));
      return resolve({ ...out, log });
    });
    child.send({ ...job, origin: orgOf.origin });
  });
}

module.exports = { inProcess };
