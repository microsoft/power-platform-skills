'use strict';
// A run of the suite that stands still used to end at the job's own limit, with a log that said nothing of why: node:test reports the files in their order and prints nothing of those behind one that is not done. So the
// process that starts the files (node-test-suite.js, here the COORDINATOR) has them watched, by a thread of its own, and there are two ways to stand still:
//
//   A FILE NEVER ENDS. Once no file has ended for some minutes, each that is still running is named, with the processes it started where the system can list them, and stopped. node:test then counts it as failed, prints
//   what it had said, and goes on with the rest. A file has ended when its process is gone and its output is closed (ChildProcess 'close'); one that left a process behind that holds its output is waited for all the same.
//   THE COORDINATOR ITSELF STANDS STILL. It can read a file's report wrong as the file ends and then loop for good (nested-test-run.js in the model-apps suite says how; macOS and Windows, Node 20). Nothing in that process runs any more, no
//   timer either, which is why the watch is a thread with a loop of its own: it hears a beat from the coordinator, and when that stops for some minutes it says so, names the files whose report was still to be read, stops
//   what is left of them and then the whole run. The run is red; starting it again is what helps.
// https://nodejs.org/api/child_process.html#event-close, https://nodejs.org/api/worker_threads.html
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { ChildProcess, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const LIMIT_ENV = 'MODEL_APPS_TEST_STALL_MS';
const STALL_MS = 8 * 60 * 1000;
// A file known to be slow is given this many times what it was last measured at (test-durations.json), for a machine that is slower still.
const SLOWER = 3;
// How much of the limit the coordinator may be silent for. It only reads and prints: nothing it does takes long.
const SILENT = 1 / 4;
const lasted = (ms) => (ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`);

// Every process of the system, asked once: [{ pid, parent, state, line }], or nothing on Windows, where `taskkill /T` walks the tree itself.
//   ps -A -o pid= -o ppid= -o stat= -o etime= -o args=   ->   "  4711  4702 S       12:03 /usr/local/bin/node engine/tests/x.test.js"; stat Z: it has ended, and its parent has not taken note of it yet.
// Each column by itself: on macOS everything after an '=' is the heading of that one column.
function processes() {
  if (process.platform === 'win32') return [];
  const { stdout } = spawnSync('ps', ['-A', ...['pid=', 'ppid=', 'stat=', 'etime=', 'args='].flatMap((column) => ['-o', column])], { encoding: 'utf8', timeout: 20000, maxBuffer: 1 << 26 });
  return String(stdout || '').split('\n').map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(line)).filter(Boolean)
    .map(([, pid, parent, state, age, args]) => ({ pid: Number(pid), parent: Number(parent), state, line: `${pid} (${age}) ${args.slice(0, 300)}` }));
}
// What `pid` started, and what that started.
function startedBy(pid, all) {
  const tree = all.filter((row) => row.parent === pid);
  for (let i = 0; i < tree.length; i += 1) tree.push(...all.filter((row) => row.parent === tree[i].pid && !tree.includes(row)));
  return tree;
}
function isGone(pid, all) {
  if (all.some((row) => row.pid === pid && row.state.startsWith('Z'))) return true;
  try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
}
function stop(pid, tree) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 20000 });
  for (const one of [...tree.map((row) => row.pid), pid]) { try { process.kill(one, 'SIGKILL'); } catch { /* gone */ } }
}

// THE THREAD. It is told `{ start: { pid, file, isKnownFor } }`, `{ end: pid }` and `{ beat: true }`, and answers `{ stopped: words, pid }` for a file it stopped.
function watch({ limitMs }) {
  const running = new Map(); // pid -> { file, started, until: when it may be called hung }
  let lastEnd = performance.now();
  let lastBeat = lastEnd;
  // Not process.stderr: a thread's goes through the coordinator, which may be what stands still. A pipe nobody has read from for a moment answers EAGAIN.
  const say = (text) => {
    const bytes = Buffer.from(text);
    for (let from = 0, tries = 0; from < bytes.length && tries < 200;) {
      try { from += fs.writeSync(2, bytes, from); } catch (error) { if (error.code !== 'EAGAIN') return; tries += 1; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); }
    }
  };
  parentPort.on('message', ({ start, end }) => {
    const at = performance.now();
    lastBeat = at;
    if (start) running.set(start.pid, { file: start.file, started: at, until: at + Math.max(limitMs, SLOWER * 1000 * start.isKnownFor) });
    if (end !== undefined && running.delete(end)) lastEnd = at;
  });
  const look = () => {
    const at = performance.now();
    if (at - lastBeat >= limitMs * SILENT) {
      const all = processes();
      say(`\nThe process that starts the test files and reads their reports has stood still for ${lasted(at - lastBeat)}. This is a known fault of node:test (nested-test-run.js in the model-apps suite says how), not of a test. Not done yet:\n`);
      for (const [pid, { file, started }] of running) {
        say(`  ${file}, started ${lasted(at - started)} ago${isGone(pid, all) ? ': it has ended, and its report was being read' : ''}\n`);
        stop(pid, startedBy(pid, all));
      }
      say('The run is stopped here and counts as failed. Start it again.\n');
      process.kill(process.pid, 'SIGKILL'); // the whole process: process.exit() would end this thread alone
      return;
    }
    if (at - lastEnd < limitMs) return;
    const hung = [...running].filter(([, { until }]) => at >= until);
    if (!hung.length) return;
    const all = processes();
    say(`\nNo test file has ended for ${lasted(at - lastEnd)}. Still running:\n`);
    // All is said and told before anything is stopped: the coordinator can be done, and this thread with it, the moment the last file ends.
    const stops = hung.map(([pid, { file, started }]) => {
      const tree = startedBy(pid, all);
      const words = `${file}, for ${lasted(at - started)}${isGone(pid, all) ? ' (its own process has ended; something it started still holds its output)' : ''}`;
      say(`  ${words}\n${tree.map(({ line }) => `    ${line}\n`).join('')}`);
      parentPort.postMessage({ stopped: words, pid });
      return () => stop(pid, tree);
    });
    say('They are stopped and count as failed.\n');
    for (const one of stops) one();
    lastEnd = performance.now(); // the files behind them have their own time
  };
  setInterval(look, Math.min(10000, Math.max(100, limitMs / 8)));
}

/**
 * Has the processes node:test starts for `files` watched, from now on: call it before node:test starts any.
 * @param {string[]} files as they are handed to node:test
 * @param {{ cwd?: string, limitMs?: number, seconds?: Record<string, number> }} [options] `seconds`: what each file was last measured at
 * @returns {{ stopped: () => string[] }} the files that were stopped, in words
 */
function watchForStall(files, { cwd = process.cwd(), limitMs = Number(process.env[LIMIT_ENV]) || STALL_MS, seconds = {} } = {}) {
  const named = new Map(files.map((file) => [path.resolve(cwd, file), file]));
  const children = new Map();
  const stopped = [];
  // Without the preloads of this process (the watch of port roles): the thread runs nothing of the product.
  const thread = new Worker(__filename, { workerData: { stallWatch: { limitMs } }, execArgv: [], env: { ...process.env, NODE_OPTIONS: '' } });
  thread.on('message', ({ stopped: words, pid }) => {
    stopped.push(words);
    // What a process outside of the file's tree holds open is let go of: the file then counts as ended.
    const child = children.get(pid);
    setTimeout(() => { for (const stream of child ? [child.stdout, child.stderr] : []) if (stream) stream.destroy(); }, Math.min(5000, limitMs)).unref();
  });
  thread.on('error', (error) => process.stderr.write(`the watch over the test files ended: ${error.message}\n`)); // the run goes on without it
  setInterval(() => thread.postMessage({ beat: true }), Math.min(5000, limitMs * SILENT / 4)).unref();
  thread.unref();
  const { spawn } = ChildProcess.prototype;
  ChildProcess.prototype.spawn = function watchedSpawn(options) {
    const answer = spawn.call(this, options);
    const file = [...((options && options.args) || [])].reverse().map((arg) => named.get(path.resolve(cwd, String(arg)))).find(Boolean);
    if (file && this.pid !== undefined) {
      const { pid } = this;
      children.set(pid, this);
      thread.postMessage({ start: { pid, file, isKnownFor: seconds[file.split(path.sep).join('/')] || 0 } });
      this.once('close', () => { children.delete(pid); thread.postMessage({ end: pid }); });
    }
    return answer;
  };
  return { stopped: () => stopped };
}

if (!isMainThread && workerData && workerData.stallWatch) watch(workerData.stallWatch);

module.exports = { watchForStall, LIMIT_ENV, STALL_MS };
