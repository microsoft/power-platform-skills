'use strict';
// The tests of one stored set of schedule replays (helpers/replay-lifecycle.js describes the sets): the whole lifecycle is run once,
// every phase replaying its stored schedule, and each phase is a test of its own that checks
//   - the merged trace it produced equals its recording, byte for byte (on a difference, the message classifies it as
//     record-schedule-replays.js would and names the command that re-records);
//   - every invariant in replay-trace.js holds on it;
//   - the fake environment saw no request it does not model;
//   - in the in-order set, its requests match the lifecycle trail test's recording (golden/lifecycle-trail.<phase>.txt) the way that
//     test compares them — per span between publishes, counted, with body shapes; not an ordered sequence — so the replay is the
//     same lifecycle that test pins; in the theme downloads (family 'theme'), its requests equal the in-order run's own trail and what the
//     download captured equals its capture (the `<phase>.{trail,capture}.txt` recordings), which both sets' runs must give.
// The in-order set is EAGER and its tests say so in their titles: a diagnostic, not evidence that a change is order-neutral
// (replay-lifecycle.js SETS). The held set's tests are the evidence, and only when its stored schedules are replayed unchanged.
// A replay that cannot follow its schedule (a completion the schedule names is never asked, or one is asked the schedule does not
// name) throws, naming it; the phase it happened in and every phase after it fail with that message.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./temp-dirs.js');
const { runSet, PHASES, THEME_PHASES, SETS, storedFor, captureText, recordingFile, sidecarFile, readSidecar } = require('./replay-lifecycle.js');
const { parseSchedule } = require('./schedule-replay.js');
const { checkInvariants, classifyChange } = require('./replay-trace.js');
const { isRecordedTrace } = require('./seeded-names.js');
const { GOLDEN_DIR } = require('./golden.js');
const { recordingsSkip } = require('./recordings-dir.js');

const RECORD = 'node scripts/tests/record-schedule-replays.js';
const norm = (text) => String(text).replace(/\r\n/g, '\n');

// The recordings are of the older read, which the command line keeps for --include-managed (record-schedule-replays.js runs it):
// route 'older' replays that read. Route 'command line' replays the command line's own download, app.read through the Node host,
// against the same recordings. It differs from them in one way only, inside the hidden staging folder the download makes in the
// output folder and removes before it ends: app.read's staging port (host/node/staging.js) writes each page file straight into
// <staging>/pages/, where the older read wrote the tree into a swap folder in it and renamed that to pages/, e.g.
//   recorded   file write download/.download-pages.<pid>.0f2259de.tmp/.pages-replace.<pid>.75c91629.tmp/new/<page>/page.tsx #…
//              file rename download/.download-pages.<pid>.0f2259de.tmp/.pages-replace.<pid>.75c91629.tmp/new -> download/.download-pages.<pid>.0f2259de.tmp/pages
//   replayed   file write download/.download-pages.<pid>.16294e59.tmp/pages/<page>/page.tsx #…
// and, the swap folder's name not being drawn, the seeded names of the hidden folders made after it differ (.<pid>.<8 hex>.tmp).
// Every request, release, record, printed line and outcome, and every file left behind, is the same: the comparison takes exactly
// that out of both traces (and the trace's count of record operations, which counts the rename), and pins the difference itself:
// the replay renames nothing there, and each staging folder it writes pages into is one rename in the recording.
const STAGED_SWAP = /\.download-pages\.<pid>\.[0-9a-f]{8}\.tmp\/\.pages-replace\.<pid>\.[0-9a-f]{8}\.tmp\/new\//g;
const STAGED_RENAME = /^file rename \S*\.download-pages\.<pid>\.[0-9a-f]{8}\.tmp\/\.pages-replace\.<pid>\.[0-9a-f]{8}\.tmp\/new -> \S*\.download-pages\.<pid>\.[0-9a-f]{8}\.tmp\/pages$/;
const stagedRenames = (text) => norm(text).split('\n').filter((line) => STAGED_RENAME.test(line)).length;
const stagedTrees = (text) => new Set(norm(text).match(/\.download-pages\.<pid>\.[0-9a-f]{8}\.tmp\/pages\//g) || []).size;
const withoutStagingInternals = (text) => norm(text).split('\n').filter((line) => !STAGED_RENAME.test(line))
  .map((line) => line.replace(STAGED_SWAP, '.download-pages.<pid>.<staging>.tmp/pages/').replace(/\.<pid>\.[0-9a-f]{8}\.tmp/g, '.<pid>.<staging>.tmp'))
  .join('\n').replace(/^(# [^\n]*), \d+ record operations/, '$1, <n> record operations');

function replaySetTests(set, { family = 'lifecycle', route = 'older' } = {}) {
  if (route !== 'older' && route !== 'command line') throw new Error(`replaySetTests: no route ${route}`);
  const skip = recordingsSkip('schedule-replay');
  if (skip) {
    test(`${family} ${set} replay (${route})`, { skip }, () => {});
    return;
  }
  const phases = family === 'theme' ? THEME_PHASES : PHASES;
  const stored = Object.fromEntries(phases.map((phase) => [phase, storedFor(phase, set)]));
  let runP;
  const replayed = () => runP || (runP = (async () => {
    const missing = phases.filter((phase) => stored[phase].schedule === null || stored[phase].trace === null);
    if (missing.length) throw new Error(`no stored ${set} recording for ${missing.join(', ')}; run ${RECORD} --set ${set}`);
    const results = {};
    await runSet(set, {
      legacyRead: route === 'older',
      family,
      root: makeTempDir(`schedule-replay-${set}-`),
      schedules: Object.fromEntries(phases.map((phase) => [phase, parseSchedule(stored[phase].schedule)])),
      onPhase: (phase, result) => { results[phase] = result; },
    });
    return results;
  })());

  const label = (SETS[set].kind === 'eager-diagnostic' ? `${set} (eager, a diagnostic — not order-neutrality evidence)` : `${set} (held)`) + (route === 'older' ? '' : ', the command line through app.read,');
  for (const phase of phases) {
    const how = stored[phase].sequential ? 'the in-order schedule, held (a sequential phase)' : `its ${set} schedule`;
    test(`${label} ${phase}: replaying ${how} gives its recorded trace, and every invariant holds`, async () => {
      const result = (await replayed())[phase];
      if (route === 'command line') {
        assert.equal(stagedRenames(result.text), 0, `${set} ${phase}: app.read's staging renames no swap folder into the staging folder`);
        assert.equal(stagedRenames(stored[phase].trace), stagedTrees(result.text), `${set} ${phase}: each tree app.read stages is one rename in the recording`);
        assert.equal(withoutStagingInternals(result.text), withoutStagingInternals(stored[phase].trace), `${set} ${phase}: beyond the staging folder's internals, the trace differs from the older read's recording`);
      } else if (!isRecordedTrace(stored[phase].trace, result.text)) {
        const verdict = classifyChange(stored[phase].trace, result.text);
        assert.fail([
          `${set} ${phase}: the trace differs from ${recordingFile(phase, stored[phase].set, 'trace')} (${verdict.kind}):`,
          ...verdict.lines.slice(0, 40).map((line) => `    ${line}`),
          `If the change is intended, explain it, re-record on a developer machine (${RECORD}) and review the diff.`,
        ].join('\n'));
      }
      const broken = Object.entries(checkInvariants(result.events));
      assert.deepEqual(broken.map(([name, v]) => `${name}: ${v[0]}`), [], `${set} ${phase}: an invariant is broken`);
      assert.deepEqual(result.unexpected, [], `${set} ${phase}: the fake saw requests it does not model`);
      if (family === 'theme') {
        for (const [kind, text] of [['trail', result.trail()], ['capture', captureText(result)]]) {
          const recorded = readSidecar(phase, kind);
          assert.notEqual(recorded, null, `no ${sidecarFile(phase, kind)}; run ${RECORD} --set in-order`);
          assert.equal(text, recorded, `${set} ${phase}: the download's ${kind} differs from ${sidecarFile(phase, kind)}`);
        }
      } else if (set === 'in-order') {
        const golden = path.join(GOLDEN_DIR, `lifecycle-trail.${phase}.txt`);
        assert.equal(result.trail(), norm(fs.readFileSync(golden, 'utf8')),
          `${phase}: the in-order replay's requests differ from golden/lifecycle-trail.${phase}.txt (per span between publishes)`);
      }
    });
  }
}

module.exports = { replaySetTests };
