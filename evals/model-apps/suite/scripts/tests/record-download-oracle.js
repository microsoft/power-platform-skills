#!/usr/bin/env node
'use strict';
// Record the differential oracle of the command line's download (helpers/download-oracle.js): one golden per case
// (evals/model-apps/engine/recordings/download-oracle/<case>.json) and, for each case an approved difference names, its expected record on the new route
// (derived from goldens only; <case>.approved.json pins it by digest).
//
// No test writes a golden: this command is the only writer, and it writes only a golden that is MISSING. The goldens are the command
// line's download as it was before its switch to the engine, so one that exists is never changed here — a run that answers otherwise is
// reported (with the first fields that differ) and the command fails. To record a new case, add it to CASES and run this; a golden is
// written only when two runs of its case answer the same record.
//
//   node scripts/tests/record-download-oracle.js             write the missing goldens
//   node scripts/tests/record-download-oracle.js --check     write nothing (exit 1 if a golden is missing or differs)
//   node scripts/tests/record-download-oracle.js --case kitchen
//   node scripts/tests/record-download-oracle.js --scripts <dir>    run the command line in <dir> (a plugin's scripts folder) instead
//
// --scripts records (or checks) the command line of another commit, exported whole, e.g.
//   git archive <commit> plugins/model-apps | tar -x -C <dir>      then --scripts <dir>/plugins/model-apps/scripts
// The goldens were recorded that way from the command line as it was before its download moved; this checkout's command line --checks
// identical to them, but for the cases an approved difference names, which it answers exactly as their approved record.
const oracle = require('./helpers/download-oracle.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { CASES, APPROVED, runCase, approvedRecord, approvedPin, matchesApproved, goldenFile, approvedFile, recordText, GOLDEN_DIR } = oracle;
const args = process.argv.slice(2);
const check = args.includes('--check');
const only = args.includes('--case') ? args[args.indexOf('--case') + 1] : null;
const scripts = args.includes('--scripts') ? path.resolve(args[args.indexOf('--scripts') + 1]) : undefined;
if (scripts && !fs.existsSync(path.join(scripts, 'download-model-app.js'))) {
  console.error(`--scripts ${scripts}: no download-model-app.js there`);
  process.exit(2);
}
if (only && !CASES[only]) {
  console.error(`unknown case ${only}; the cases are: ${Object.keys(CASES).join(', ')}`);
  process.exit(2);
}
if (!check && (process.env.CI || process.env.GITHUB_ACTIONS || process.env.TF_BUILD)) {
  console.error('record-download-oracle: refusing to write goldens under CI; run it on a developer machine and review the diff');
  process.exit(2);
}

const readOrNull = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null);
function firstDifferences(a, b) {
  const out = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) out.push(key);
  }
  return out;
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'download-oracle-'));
  let failed = false;
  try {
    if (!check) fs.mkdirSync(GOLDEN_DIR, { recursive: true });
    for (const name of Object.keys(CASES)) {
      if (only && name !== only) continue;
      const ran = await runCase(CASES[name], { root, scripts });
      if (ran.skipped) { console.log(`skipped     ${name}: ${ran.skipped}`); continue; }
      const text = recordText(ran.record);
      const stored = readOrNull(goldenFile(name));
      // A case an approved difference names answers, from this checkout's command line, exactly that difference's record (derived from
      // the goldens alone, approvedRecord) — its golden is the command line's before the switch, and it stays as it was recorded.
      if (APPROVED[name] && !scripts && stored !== null) {
        const twinGolden = readOrNull(goldenFile(APPROVED[name].twin));
        const approved = twinGolden === null ? null : approvedRecord(name, JSON.parse(stored), JSON.parse(twinGolden));
        if (approved && matchesApproved(ran.record, approved)) { console.log(`approved    ${name}`); continue; }
        failed = true;
        const expected = approved ? approved.record : JSON.parse(stored);
        console.log(`DIFFERENT   ${name}: ${firstDifferences(expected, ran.record).join(', ')} (from its approved record; a golden is never changed here)`);
        continue;
      }
      if (stored === text) { console.log(`identical   ${name}`); continue; }
      if (stored !== null) {
        failed = true;
        console.log(`DIFFERENT   ${name}: ${firstDifferences(JSON.parse(stored), ran.record).join(', ')} (a golden is never changed here)`);
        continue;
      }
      if (check) { failed = true; console.log(`missing     ${name}`); continue; }
      const again = await runCase(CASES[name], { root, scripts });
      if (recordText(again.record) !== text) {
        failed = true;
        console.log(`UNSTABLE    ${name}: two runs differ in ${firstDifferences(ran.record, again.record).join(', ')}; nothing written`);
        continue;
      }
      fs.writeFileSync(goldenFile(name), text);
      console.log(`written     ${name}`);
    }
    for (const [name, { twin }] of Object.entries(APPROVED)) {
      if (only && name !== only && twin !== only) continue;
      const golden = readOrNull(goldenFile(name));
      const twinGolden = readOrNull(goldenFile(twin));
      if (golden === null || twinGolden === null) { console.log(`no goldens  ${name}.approved (needs ${name} and ${twin})`); continue; }
      const text = recordText(approvedPin(approvedRecord(name, JSON.parse(golden), JSON.parse(twinGolden))));
      const stored = readOrNull(approvedFile(name));
      if (stored === text) { console.log(`identical   ${name}.approved`); continue; }
      if (stored !== null || check) { failed = true; console.log(`${stored === null ? 'missing  ' : 'DIFFERENT'}   ${name}.approved`); continue; }
      fs.writeFileSync(approvedFile(name), text);
      console.log(`written     ${name}.approved`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
