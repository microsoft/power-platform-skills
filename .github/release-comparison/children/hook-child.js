'use strict';
// Runs one hook as the host does — its own process, the event as JSON on stdin — and prints what the host would see: the exit code (2 stops
// the tool call), and both streams. The recorder watches this process, so a hook's answer is compared like any command's output.
//   node hook-child.js <hook file> <base64 of the event>
//
// A telemetry hook ends at once and leaves its local log to a process it does not wait for (lib/telemetry/lib/emit-spawn.js), some 0.1 s later: a
// snapshot taken before that lacked the log on one version or the other by chance. So the guard (egress-guard.js) names each such process on
// descriptor 3, and this waits until all of them have ended and the log holds one whole JSON line for each. It is the content that ends the
// wait, never a pause. The lines are printed, so every field is compared; only the time of the event and the random id of the run are replaced,
// and only when they have that form. A log that does not come is said, so it is a difference when only one version has it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const LONGEST_MS = Number(process.env.REGRESS_HOOK_LONGEST_MS || 60000);
const LOGS = path.join(os.homedir(), '.power-platform-skills', 'telemetry');
const runs = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Every line of every events.jsonl; one that is not whole yet (no line end, or no JSON) makes it null. A line:
//   {"time":"2026-12-27T17:02:12.572Z","name":"event","data":{"pluginName":"model-apps",…,"correlationId":"0e5c62d7-…","eventName":"skill_started",…}}
// The recorder holds this process's clock still, so the time is held against that of the file, and the wait is counted on the steady clock.
const steady = () => Number(process.hrtime.bigint() / 1000000n);
function shown(event, written) {
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(event.time) && Math.abs(written - Date.parse(event.time)) < 300000) event.time = '<time>';
  if (event.data && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(event.data.correlationId)) event.data.correlationId = '<random id>';
  return JSON.stringify(event);
}
function loggedLines(dir = LOGS) {
  const lines = [];
  for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true, recursive: true }) : []) {
    if (entry.name !== 'events.jsonl') continue;
    const file = path.join(entry.parentPath || entry.path, entry.name);
    const text = fs.readFileSync(file, 'utf8');
    if (!text.endsWith('\n')) return null;
    for (const line of text.trimEnd().split('\n')) { try { lines.push(shown(JSON.parse(line), fs.statSync(file).mtimeMs)); } catch { return null; } }
  }
  return lines.sort();
}
function telemetryOf(pids) {
  const until = steady() + LONGEST_MS;
  for (;;) {
    const ended = !pids.some(runs);
    const lines = loggedLines();
    if (ended && lines !== null && lines.length >= pids.length) return lines.join('\n');
    if (ended) return `the log holds ${lines === null ? 'a broken line' : `${lines.length} line(s)`} for ${pids.length} event(s)`;
    if (steady() > until) return `the log was not finished in ${LONGEST_MS} ms`;
    // A blocking wait: a timer of this process would be recorded as one of the command's.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
}

const [hook, event] = process.argv.slice(2);
const ran = spawnSync(process.execPath, [hook], { input: Buffer.from(event, 'base64'), stdio: ['pipe', 'pipe', 'pipe', 'pipe'], encoding: 'utf8', windowsHide: true, timeout: 180000, cwd: process.cwd(), env: { ...process.env, REGRESS_NAME_LOGGERS: '3' } });
const loggers = String((ran.output || [])[3] || '').split('\n').filter(Boolean).map(Number);
process.stdout.write(`exit ${ran.status === null ? ran.signal || (ran.error && ran.error.code) : ran.status}\n--- stdout\n${ran.stdout}\n--- stderr\n${ran.stderr}\n${loggers.length ? `--- telemetry\n${telemetryOf(loggers)}\n` : ''}`);
