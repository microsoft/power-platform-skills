#!/usr/bin/env node
'use strict';
// Record the differential oracle of the command line's teardown plan (helpers/teardown-plan-oracle.js): one golden per case
// (golden/teardown-plan-oracle/<case>.json), and the pin of each case's approved record (<case>.approved.json).
//
// No test writes a golden: this command is the only writer, and it writes only a golden that is MISSING, and only when two runs of
// its case answer the same record. The goldens are the command line's plan as it was before any of it moved, so one that exists is
// never changed here — a run that answers otherwise is reported (with the first fields that differ) and the command fails. Since
// the switch the command line's plan is the engine's, and the older plan the goldens were recorded from is retired: a golden is
// run (and a missing one written) only from a checkout before the switch (--scripts). Without --scripts the stored golden is a
// fixed input, and the switched command line is held to the case's APPROVED record, derived from it (approvedRecord). A missing
// pin is written only when the switched command line answers that record exactly; one that exists is never changed here either.
//
// The goldens' file effects are Windows' (helpers/teardown-plan-oracle.js, recordDifferences): on Windows a run must answer its golden
// byte for byte; elsewhere its neutral part must, and its file effects are held to what they prove. So a golden is written on Windows
// only — one recorded elsewhere would hold every Windows run to another platform's file effects.
//
//   node scripts/tests/record-teardown-plan-oracle.js             write the missing approved pins
//   node scripts/tests/record-teardown-plan-oracle.js --check     write nothing (exit 1 if a golden or pin is missing or differs)
//   node scripts/tests/record-teardown-plan-oracle.js --case pages
//   node scripts/tests/record-teardown-plan-oracle.js --scripts <dir>    run the command line in <dir> (a plugin's scripts folder) as
//                                                                        it is, against the goldens only, writing a missing one (a checkout
//                                                                        before the switch)
const oracle = require('./helpers/teardown-plan-oracle.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { CASES, runCase, goldenFile, recordText, recordDifferences, GOLDEN_DIR, TEARDOWN, approvedRecord, approvedFile, approvedPin } = oracle;
const args = process.argv.slice(2);
const check = args.includes('--check');
const only = args.includes('--case') ? args[args.indexOf('--case') + 1] : null;
const scripts = args.includes('--scripts') ? path.resolve(args[args.indexOf('--scripts') + 1]) : undefined;
if (scripts && !fs.existsSync(path.join(scripts, path.basename(TEARDOWN)))) {
  console.error(`--scripts ${scripts}: no ${path.basename(TEARDOWN)} there`);
  process.exit(2);
}
if (only && !CASES[only]) {
  console.error(`unknown case ${only}; the cases are: ${Object.keys(CASES).join(', ')}`);
  process.exit(2);
}
if (!check && (process.env.CI || process.env.GITHUB_ACTIONS || process.env.TF_BUILD)) {
  console.error('record-teardown-plan-oracle: refusing to write goldens under CI; run it on a developer machine and review the diff');
  process.exit(2);
}
const exact = process.platform === 'win32';

const readOrNull = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null);
function firstDifferences(a, b) {
  const out = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) out.push(key);
  }
  return out;
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'teardown-plan-oracle-'));
  let failed = false;
  try {
    if (!check) fs.mkdirSync(GOLDEN_DIR, { recursive: true });
    for (const name of Object.keys(CASES)) {
      if (only && name !== only) continue;
      if (!scripts) {
        if (readOrNull(goldenFile(name)) === null) { failed = true; console.log(`missing     ${name}: a golden is recorded only from a checkout before the switch (--scripts <dir>)`); continue; }
        if (!(await switchedAnswers(name, root))) failed = true;
        continue;
      }
      // The older plan: the scripts folder given as it is (a checkout before the switch).
      const older = { scripts };
      const ran = await runCase(CASES[name], { root, ...older });
      if (ran.skipped) { console.log(`skipped     ${name}: ${ran.skipped}`); continue; }
      const text = recordText(ran.record);
      const stored = readOrNull(goldenFile(name));
      const differences = stored === null ? [] : recordDifferences(ran.record, JSON.parse(stored), { before: ran.before });
      if (stored === text && differences.length === 0) console.log(`identical   ${name}`);
      else if (stored !== null && !exact && differences.length === 0) console.log(`answers     ${name} (the neutral part identical; file effects held to their rule)`);
      else if (stored !== null) {
        failed = true;
        console.log(`DIFFERENT   ${name}: ${(differences.length ? differences : firstDifferences(JSON.parse(stored), ran.record)).join(', ')} (a golden is never changed here)`);
        continue;
      } else if (check) { failed = true; console.log(`missing     ${name}`); continue; } else if (!exact) { failed = true; console.log(`missing     ${name}: goldens are recorded on Windows only; nothing written`); continue; } else {
        const again = await runCase(CASES[name], { root, ...older });
        if (recordText(again.record) !== text) {
          failed = true;
          console.log(`UNSTABLE    ${name}: two runs differ in ${firstDifferences(ran.record, again.record).join(', ')}; nothing written`);
          continue;
        }
        fs.writeFileSync(goldenFile(name), text);
        console.log(`written     ${name}`);
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  process.exitCode = failed ? 1 : 0;
}

// The switched command line, against the case's approved record (derived from the stored golden). True when it answers it.
async function switchedAnswers(name, root) {
  const approved = approvedRecord(name, JSON.parse(readOrNull(goldenFile(name))));
  const pin = readOrNull(approvedFile(name));
  const pinText = `${JSON.stringify(approvedPin(approved), null, 2)}\n`;
  const switched = await runCase(CASES[name], { root });
  if (switched.skipped) { console.log(`skipped     ${name}: ${switched.skipped}`); return true; }
  const off = recordDifferences(switched.record, approved.record, { before: switched.before, scratch: false });
  const answers = off.length === 0 && (!exact || recordText(switched.record) === recordText(approved.record));
  if (pin !== null && pin !== pinText) { console.log(`DIFFERENT   ${name} (approved): the pin is not the derivation's (a pin is never changed here)`); return false; }
  if (!answers) { console.log(`DIFFERENT   ${name} (approved): ${off.join(', ') || firstDifferences(approved.record, switched.record).join(', ')}`); return false; }
  if (pin !== null) { console.log(`approved    ${name} (${approved.differences.join(', ')})`); return true; }
  if (check || !exact) { console.log(`missing     ${name} (approved pin)`); return false; }
  fs.writeFileSync(approvedFile(name), pinText);
  console.log(`written     ${name} (approved pin)`);
  return true;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
