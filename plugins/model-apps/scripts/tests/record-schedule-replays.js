#!/usr/bin/env node
'use strict';
// Record the schedule replays of the lifecycle: the stored schedules and the merged traces schedule-replay-in-order.test.js and
// schedule-replay-seeded.test.js replay and compare (evals/model-apps/engine/recordings/schedule-replay/<phase>.<set>.{schedule,trace}.txt; the sets are described
// in helpers/replay-lifecycle.js), and of the theme downloads schedule-replay-theme.test.js replays (theme-<scenario>.<set>.…, with the
// in-order run's request trail and capture beside them: theme-<scenario>.{trail,capture}.txt).
//
// No test writes a recording: this command is the only writer, and it is run deliberately, on a developer machine, when a change to the
// code under test (an SDK uptake, a skill change) is meant to change what the lifecycle does. For every recording it prints what kind of
// change it is, so the diff can be reviewed before it is committed:
//   identical   nothing changed
//   reads       the writes (with where each write's answer arrived), records, printed lines and outcome are the same and in the same
//               order; reads were added, removed or moved (listed, counted by request) — what a newer SDK that reads differently is
//               expected to produce
//   reordered   the same writes, answers to writes, records, lines and outcome, some in another order (a seeded schedule regenerated
//               after reads changed releases other completions at the same step)
//   other       anything else, with the first items that differ
// The labels triage a re-recording; they do not show that a change is order-neutral. That evidence is the held (seed1) replays of the
// stored schedules passing UNCHANGED on the changed code — run the tests before re-recording, not after. The in-order set is eager, a
// diagnostic: re-recording it after a change shows nothing about order neutrality (helpers/replay-lifecycle.js SETS).
// The seeded schedules are generated again from their seed: a schedule names completions by what was asked, so one recorded before
// reads changed no longer replays after.
//
// It refuses to write a set when the in-order trail no longer equals the lifecycle trail test's recording (re-record that one first:
// see lifecycle-trail-golden-real-bundle.test.js; the theme downloads keep their own trail, classified here like a trace), when a trace breaks an invariant (replay-trace.js), or when the fake environment saw
// a request it does not model.
//
//   node scripts/tests/record-schedule-replays.js            record every set
//   node scripts/tests/record-schedule-replays.js --check    classify only; write nothing (exit 1 if anything would change)
//   node scripts/tests/record-schedule-replays.js --set seed1
require('./helpers/replay-determinism.js');
const fs = require('node:fs');
const path = require('node:path');
const { runSet, SETS, RECORDING_DIR, recordingFile, readRecording, captureText, sidecarFile } = require('./helpers/replay-lifecycle.js');
const { scheduleText } = require('./helpers/schedule-replay.js');
const { checkInvariants, classifyChange } = require('./helpers/replay-trace.js');
const { GOLDEN_DIR } = require('./helpers/golden.js');
const { isRecordedTrace } = require('./helpers/seeded-names.js');

const args = process.argv.slice(2);
const check = args.includes('--check');
const setArg = args.includes('--set') ? args[args.indexOf('--set') + 1] : null;
if (setArg && !SETS[setArg]) {
  console.error(`unknown set ${setArg}; the sets are: ${Object.keys(SETS).join(', ')}`);
  process.exit(2);
}
if (!check && (process.env.CI || process.env.GITHUB_ACTIONS || process.env.TF_BUILD)) {
  console.error('record-schedule-replays: refusing to write recordings under CI; run it on a developer machine and review the diff');
  process.exit(2);
}

const readOrNull = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const norm = (text) => String(text).replace(/\r\n/g, '\n');

// The in-order recordings, as this run made them (or as stored, when only another set is recorded): a seeded phase whose schedule and
// trace are the in-order ones is sequential, and nothing of it is stored for the seeded set.
const inOrder = new Map();

async function recordSet(set, family) {
  const pending = [];
  const problems = [];
  // The older read, which no product path takes any more: the recordings are of it, and moving them to app.read would move bytes
  // inside the staging folder, so they stay. schedule-replay-command-line.test.js
  // holds the command line's own route, app.read, to them (helpers/replay-set-tests.js names the one difference it is allowed).
  await runSet(set, {
    family,
    legacyRead: true,
    onPhase: (phase, result, recorded) => {
      if (result.unexpected.length) problems.push(`${phase}: the fake saw ${result.unexpected.length} request(s) it does not model, first ${JSON.stringify(result.unexpected[0]).slice(0, 200)}`);
      if (!recorded) return;
      if (set === 'in-order' && family === 'lifecycle') {
        const golden = readOrNull(path.join(GOLDEN_DIR, `lifecycle-trail.${phase}.txt`));
        if (golden === null || norm(golden) !== result.trail()) problems.push(`${phase}: the in-order request trail differs from golden/lifecycle-trail.${phase}.txt; re-record that first`);
      }
      const broken = checkInvariants(result.events);
      for (const [name, violations] of Object.entries(broken)) problems.push(`${phase}: ${name}: ${violations[0]}${violations.length > 1 ? ` (and ${violations.length - 1} more)` : ''}`);
      const entry = { phase, schedule: scheduleText(result.schedule), trace: result.text };
      // The theme downloads have no lifecycle trail recording to agree with: their in-order run keeps its own, and what it captured.
      if (set === 'in-order' && family === 'theme') entry.sidecars = { trail: result.trail(), capture: captureText(result) };
      if (set === 'in-order') inOrder.set(phase, entry);
      else {
        const base = inOrder.get(phase) || { schedule: readRecording(phase, 'in-order', 'schedule'), trace: readRecording(phase, 'in-order', 'trace') };
        entry.sequential = base.schedule === entry.schedule && base.trace === entry.trace;
      }
      pending.push(entry);
    },
  });
  let changed = 0;
  for (const entry of pending) {
    const { phase, schedule, trace, sequential, sidecars } = entry;
    for (const [kind, text] of Object.entries(sidecars || {})) {
      const before = readOrNull(sidecarFile(phase, kind));
      const same = before !== null && norm(before) === text;
      if (!same) changed += 1;
      console.log(`${set} ${phase} ${kind}: ${before === null ? 'new' : same ? 'identical' : 'other'}`);
    }
    const traceFile = recordingFile(phase, set, 'trace');
    const scheduleFile = recordingFile(phase, set, 'schedule');
    if (sequential) {
      const had = fs.existsSync(scheduleFile);
      if (had) changed += 1;
      console.log(`${set} ${phase}: sequential (never two completions outstanding at once): replays the in-order schedule, held${had ? '; its stored seeded recording is removed' : ''}`);
      continue;
    }
    const before = readOrNull(traceFile);
    // The seeded byte stream's position depends on the machine's temp folder (helpers/seeded-names.js: no hold off Windows, an access
    // list read back from a folder made again), so a trace that differs only in where its hidden names were drawn is the recording: it
    // is reported identical, and the recording is kept.
    if (before !== null && isRecordedTrace(norm(before), trace)) entry.stored = norm(before);
    const verdict = classifyChange(before, entry.stored ?? trace);
    const previousSchedule = readOrNull(scheduleFile);
    const scheduleSame = previousSchedule !== null && norm(previousSchedule) === schedule;
    if (verdict.kind !== 'identical' || !scheduleSame) changed += 1;
    const count = (text) => (text === null ? 0 : norm(text).split('\n').filter(Boolean).length);
    console.log(`${set}${SETS[set].kind === 'eager-diagnostic' ? ' (eager, diagnostic)' : ' (held)'} ${phase}: ${verdict.kind}${scheduleSame ? '' : ` (schedule: ${count(previousSchedule)} -> ${count(schedule)} completions)`}`);
    for (const line of verdict.lines) console.log(`    ${line}`);
  }
  if (problems.length) {
    console.log(`${set}: NOT written:`);
    for (const p of problems) console.log(`    ${p}`);
    return { changed, refused: true };
  }
  if (!check) {
    fs.mkdirSync(RECORDING_DIR, { recursive: true });
    for (const { phase, schedule, trace, stored, sequential, sidecars } of pending) {
      for (const [kind, text] of Object.entries(sidecars || {})) fs.writeFileSync(sidecarFile(phase, kind), text);
      if (sequential) {
        for (const kind of ['schedule', 'trace']) fs.rmSync(recordingFile(phase, set, kind), { force: true });
        continue;
      }
      fs.writeFileSync(recordingFile(phase, set, 'schedule'), schedule);
      fs.writeFileSync(recordingFile(phase, set, 'trace'), stored ?? trace);
    }
  }
  return { changed, refused: false };
}

(async () => {
  let changed = 0;
  let refused = false;
  for (const set of setArg ? [setArg] : Object.keys(SETS)) {
    for (const family of ['lifecycle', 'theme']) {
      const r = await recordSet(set, family);
      changed += r.changed;
      refused = refused || r.refused;
    }
  }
  if (fs.existsSync(RECORDING_DIR)) {
    const total = fs.readdirSync(RECORDING_DIR).reduce((sum, name) => sum + fs.statSync(path.join(RECORDING_DIR, name)).size, 0);
    console.log(`recordings: ${(total / 1024).toFixed(0)} KB in ${path.relative(process.cwd(), RECORDING_DIR) || RECORDING_DIR}`);
  }
  process.exitCode = refused || (check && changed) ? 1 : 0;
})().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
