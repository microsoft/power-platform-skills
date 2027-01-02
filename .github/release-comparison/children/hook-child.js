'use strict';
// Runs one hook as the host does — its own process, the event as JSON on stdin — and prints what the host would see: the exit code (2 stops
// the tool call), and both streams. The recorder watches this process, so a hook's answer is compared like any command's output.
//   node hook-child.js <hook file> <base64 of the event>
// The telemetry events it hands over (egress-guard.js puts them on descriptor 3, and this waits for its end) are printed too, one a line, so every field is
// compared but the two that are drawn, where they have that form:
//   {"time":"2026-12-27T17:02:12.572Z","name":"event","data":{"pluginName":"model-apps",…,"correlationId":"0e5c62d7-…","eventName":"skill_started",…}}
const { spawnSync } = require('node:child_process');

const [hook, event] = process.argv.slice(2);
const ran = spawnSync(process.execPath, [hook], { input: Buffer.from(event, 'base64'), stdio: ['pipe', 'pipe', 'pipe', 'pipe'], encoding: 'utf8', windowsHide: true, timeout: 180000, cwd: process.cwd(), env: { ...process.env, REGRESS_EVENTS: '1' } });
const events = String((ran.output || [])[3] || '').replace(/\}(?=\{"time")/g, '}\n').replace(/"time":"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '"time":"<time>"').replace(/"correlationId":"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"/g, '"correlationId":"<random id>"');
process.stdout.write(`exit ${ran.status === null ? ran.signal || (ran.error && ran.error.code) : ran.status}\n--- stdout\n${ran.stdout}\n--- stderr\n${ran.stderr}\n${events ? `--- telemetry\n${events}\n` : ''}`);
