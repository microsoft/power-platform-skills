#!/usr/bin/env node
'use strict';
// Records, from the writer's four library files as they stood before they moved into the engine (scripts/lib/build-writer/{entry,run,
// steps,run-feature-state}.js at BASE below), every library function they reached, and how: taken when the file loaded (a destructuring
// require at the top of the file: the function is the export as it stood then, called bare) or looked up when the code ran (a require
// inside a function: the export as it stands then, called bare when destructured there, as a method of its module when called off the
// require). The table is what writer-library-calls.test.js drives its probes from: a later change to the writer that takes one of these
// at another moment, or calls it with another receiver, fails there.
//
//   node scripts/tests/helpers/record-writer-library-calls.js --write   # record the fixture again from BASE
//   node scripts/tests/helpers/record-writer-library-calls.js --check   # the fixture equals what BASE answers
//
// Only the library's own modules (`../<name>.js`, scripts/lib) are listed: an engine module the files required moved with them, under the
// same relative path, so its capture moment moved with the file that took it. The text of a file is read with `git show BASE:<path>`, so
// the record needs the commit in the local clone, nothing more. Lines are matched, not parsed: the four files keep one require per
// statement, and a destructuring require at column 0 is the only top-level form they use, e.g.
//   const { makeRunner, reportPartialPush, checkLocalizedLabelLanguages } = require('../entity-provision.js');   (load, bare)
//   require('../publication-barrier.js');                                                                       (load, no function)
//     const { runPushPreview, previewItemsFromPlan } = require('../push-preview.js');                           (call, bare)
//     ... require('../view-publication-recovery.js').visit({ ... })                                             (call, module)
// A renamed binding (`dashboardKey: declaredDashboardKey`) is listed by its export's name.

const { REPO_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const BASE = 'f08d1ea16';
const FILES = ['entry.js', 'run.js', 'steps.js', 'run-feature-state.js'];
const FIXTURE = path.join(__dirname, '..', 'fixtures', 'writer-library-calls.json');
const REPO = path.resolve(REPO_ROOT);

function namesOf(list) {
  return list.split(',').map((part) => part.trim()).filter(Boolean).map((part) => part.split(':')[0].trim());
}

function record() {
  const rows = [];
  for (const file of FILES) {
    const from = `scripts/lib/build-writer/${file}`;
    const text = execFileSync('git', ['show', `${BASE}:plugins/model-apps/${from}`], { cwd: REPO, encoding: 'utf8' });
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*\/\//.test(line)) continue;
      const top = /^const \{([^}]+)\} = require\('\.\.\/([\w-]+\.js)'\);/.exec(line);
      if (top) {
        for (const name of namesOf(top[1])) rows.push({ from, module: `scripts/lib/${top[2]}`, name, moment: 'load', receiver: 'bare' });
        continue;
      }
      if (/^require\('\.\.\/[\w-]+\.js'\);/.test(line)) continue;
      for (const m of line.matchAll(/const \{([^}]+)\} = require\('\.\.\/([\w-]+\.js)'\)/g)) {
        for (const name of namesOf(m[1])) rows.push({ from, module: `scripts/lib/${m[2]}`, name, moment: 'call', receiver: 'bare' });
      }
      for (const m of line.matchAll(/require\('\.\.\/([\w-]+\.js)'\)\.(\w+)\(/g)) {
        rows.push({ from, module: `scripts/lib/${m[1]}`, name: m[2], moment: 'call', receiver: 'module' });
      }
    }
  }
  return { recordedFrom: BASE, rows };
}

if (require.main === module) {
  const table = `${JSON.stringify(record(), null, 2)}\n`;
  if (process.argv.includes('--write')) {
    fs.writeFileSync(FIXTURE, table);
    process.stdout.write(`wrote ${path.relative(process.cwd(), FIXTURE)}\n`);
  } else if (process.argv.includes('--check')) {
    const same = fs.readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n') === table;
    process.stdout.write(same ? 'writer-library-calls: fixture matches\n' : 'writer-library-calls: fixture differs from the record\n');
    process.exitCode = same ? 0 : 1;
  } else {
    process.stdout.write(table);
  }
}

module.exports = { record, FIXTURE, BASE };
