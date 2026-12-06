#!/usr/bin/env node
'use strict';
// Writes fixtures/ungated-sdk-trace.json: the trace of what the compat SDK (engine/transport/sdk-facade.js) touches on an
// ungated transport (helpers/ungated-sdk-trace.js), recorded from the module AS IT WAS at the commit before a gate run's call
// entry existed — read from git, never from today's file — so the fixture is the old module's behaviour, not a pin of the new.
//
//   node scripts/tests/record-ungated-sdk-trace.js            record and write the fixture
//   node scripts/tests/record-ungated-sdk-trace.js --check    record and compare; exit 1 at the first difference, writing nothing
//   ... --fixture <path>                                      the file to write or compare instead of the committed fixture (tests)
//
// sdk-facade-slice.test.js compares today's module with this fixture on every run, and with the old module itself when git
// can show that commit (a full clone).
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BASE_COMMIT, ungatedTraces, loadBaseCompat } = require('./helpers/ungated-sdk-trace.js');

const FIXTURE = path.join(__dirname, 'fixtures', 'ungated-sdk-trace.json');
const VENDOR = path.join(PLUGIN_ROOT, 'scripts', 'vendor');

// An argument it does not know is refused rather than ignored: a mistyped `--check` would otherwise record and rewrite the fixture.
function parseArgs(argv) {
  const opts = { check: false, fixture: FIXTURE };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--check') opts.check = true;
    else if (argv[i] === '--fixture') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw Object.assign(new Error('--fixture needs a value'), { usage: true });
      opts.fixture = path.resolve(value);
      i += 1;
    } else throw Object.assign(new Error(`unknown argument ${argv[i]}`), { usage: true });
  }
  return opts;
}

// The first line on which the two texts differ, as a message; null when they are the same. Git checks the fixture out with CRLF
// line ends where `core.autocrlf` is on, and the recording is LF with no raw CR in it (JSON escapes one), so CRLF is read as LF.
function firstDifference(expected, found) {
  const [want, have] = [expected, found.replace(/\r\n/g, '\n')].map((text) => text.split('\n'));
  for (let i = 0; i < Math.max(want.length, have.length); i += 1) {
    if (want[i] !== have[i]) {
      const show = (line) => (line === undefined ? '(no line)' : JSON.stringify(line.length > 200 ? `${line.slice(0, 200)}…` : line));
      return `line ${i + 1}: recorded ${show(want[i])}, fixture has ${show(have[i])}`;
    }
  }
  return null;
}

async function main(opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ungated-sdk-trace-'));
  try {
    const base = loadBaseCompat(dir);
    if (!base) throw new Error(`git cannot show ${BASE_COMMIT} here: record from a full clone`);
    const SDK_NODE = require(path.join(VENDOR, 'cds-maker-sdk.node.cjs'));
    const SDK_CORE = require(path.join(VENDOR, 'cds-maker-sdk.v2.core.cjs'));
    const traces = await ungatedTraces(base.createCompatMakerSdkFactory, { SDK_CORE, SDK_NODE, dir: path.join(dir, 'run') });
    const text = `${JSON.stringify({ source: BASE_COMMIT, traces }, null, 2)}\n`;
    const shown = path.relative(process.cwd(), opts.fixture);
    if (!opts.check) {
      fs.writeFileSync(opts.fixture, text);
      process.stdout.write(`wrote ${shown} from ${BASE_COMMIT}\n`);
      return;
    }
    let found;
    try {
      found = fs.readFileSync(opts.fixture, 'utf8');
    } catch (error) {
      process.stderr.write(`${shown} cannot be read (${error.code || error.message})\n`);
      process.exitCode = 1;
      return;
    }
    const difference = firstDifference(text, found);
    if (difference) {
      process.stderr.write(`${shown} is not what ${BASE_COMMIT} records: ${difference}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`ok ${shown} is what ${BASE_COMMIT} records\n`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

let opts;
try {
  opts = parseArgs(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error.message}\nUsage: node scripts/tests/record-ungated-sdk-trace.js [--check] [--fixture <path>]\n`);
  process.exitCode = 2;
}
if (opts) {
  main(opts).catch((error) => {
    process.stderr.write(`${(error && error.stack) || error}\n`);
    process.exitCode = 1;
  });
}
