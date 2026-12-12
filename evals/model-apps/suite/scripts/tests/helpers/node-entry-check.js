'use strict';
// The shared check behind both plugins' SDK Node entry tests (model-apps' sdk-node-entry.test.js, pcf's pcf-sdk-entry.test.js):
// loading the entry, and then using it for an XML read, leaves the process as it found it. Each scenario runs node-entry-probe.js
// in a fresh child of the running Node, so a fact about load (a global installed, an environment variable read, a timer started)
// is about this entry alone.
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const PROBE = path.join(__dirname, 'node-entry-probe.js');

// The environment reads loading the entry makes, in order, recorded from the build before the hosting steps: the vendored core's
// settings module reads its fallback region once per cloud table at load. The hosting steps must not move a read (to first use, or
// out of the load), add one or drop one, so this list is the PARENT build's, not re-recorded from the new one.
const LOAD_ENV_READS = Object.freeze(Array.from({ length: 7 }, () => 'load SETTINGS_FALLBACK_REGION'));

// What the read answers: the field only the FormXML names when the entry's own XML stand-in parses it; when the host already has
// XML constructors, the SDK uses the host's (this probe's host parser always throws), so the read is refused with that parser's
// words - which proves the host constructor was used and not replaced.
const ANSWERS = Object.freeze({
  absent: 'contoso_badge',
  window: 'contoso_badge',
  present: "refused: the form's formxml is not well-formed (the host parser), so it cannot be round-tripped",
});

function probeEntry(entry, scenario) {
  const run = spawnSync(process.execPath, [PROBE, entry, scenario], { encoding: 'utf8', timeout: 60000 });
  const line = String(run.stdout || '').trim().split('\n').pop();
  let report;
  try {
    report = JSON.parse(line);
  } catch {
    throw new Error(`the probe of ${entry} (${scenario}) printed no report: exit ${run.status}\n${run.stdout}\n${run.stderr}`);
  }
  return { ...report, exit: run.status };
}

// The whole expected report for a scenario, so a failure shows every field that moved at once.
function expectedReport(scenario) {
  return {
    changes: { load: [], use: [] },
    env: [...LOAD_ENV_READS],
    timers: [],
    active: [],
    read: ANSWERS[scenario],
    exit: 0,
  };
}

module.exports = { SCENARIOS: Object.keys(ANSWERS), probeEntry, expectedReport };
