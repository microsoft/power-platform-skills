'use strict'; // @test area=build layer=entry kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The build command line's dry run, pinned where the route oracle's recordings would be too large or cannot replay the folder's
// state: a 5 MB spec file, and a workspace folder that is read-only. Each runs the real command line in a process of its own with
// --no-live-plan (a plan from the spec alone: nothing is sent), and its exit code, stdout and stderr are compared with what the
// command printed for them as recorded in fixtures/plan-entry-pins.json. The run folder is printed as `<run>` there.
//
//   MODEL_APPS_RECORD_PLAN_PINS=1 node --test scripts/tests/build/plan-entry-pins.test.js   writes the fixture from the code as it is
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readGoldenText } = require('../helpers/golden-text.js');
const { specs } = require('../fixtures/route-oracle/build/scenarios.js');

const ENTRY = path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js');
const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'plan-entry-pins.json');
const RECORD = process.env.MODEL_APPS_RECORD_PLAN_PINS === '1';
const ARGV = ['--env', 'https://contoso.crm.dynamics.com', '--spec', '@app-spec.json', '--non-interactive', '--no-live-plan'];

// The spec as JSON, then whitespace to 5 MB: JSON allows it after the value, so the file is read and parsed whole and plans as the spec does.
const FIVE_MB = 5 * 1024 * 1024;
const largeText = () => { const text = `${JSON.stringify(specs.appSpec(), null, 2)}\n`; return text + ' '.repeat(FIVE_MB - Buffer.byteLength(text)); };

const CASES = {
  'spec-5mb': { write: (app) => fs.writeFileSync(path.join(app, 'app-spec.json'), largeText()), argv: ARGV },
  'workspace-read-only': {
    write: (app) => {
      fs.writeFileSync(path.join(app, 'app-spec.json'), `${JSON.stringify(specs.appSpec(), null, 2)}\n`);
      const workspace = path.join(app, 'read-only-workspace');
      fs.mkdirSync(workspace);
      fs.chmodSync(workspace, 0o555);
      return () => fs.chmodSync(workspace, 0o755);
    },
    argv: [...ARGV, '--workspace', 'read-only-workspace'],
  },
};

function runCase(name) {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-pin-'));
  const app = path.join(run, 'app');
  fs.mkdirSync(app);
  const undo = CASES[name].write(app);
  try {
    const out = spawnSync(process.execPath, [ENTRY, ...CASES[name].argv], {
      cwd: app, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_NONINTERACTIVE: '' },
    });
    // The run folder in what was printed as `<run>`: as made and as the system resolves it (macOS reaches the temporary folder through
    // a link, /var → /private/var; a Windows runner through a short name, RUNNER~1), each in either spelling of its separators. The
    // plugin's own temporary folder carries the user id on Linux and macOS (host/temp-workspace.js) and none on Windows: the id is dropped.
    const spellings = [...new Set([fs.realpathSync.native(run), run])].flatMap((p) => [p, p.replace(/\\/g, '/')]);
    const scrub = (text) => spellings.reduce((t, p) => t.split(p).join('<run>'), text)
      .replace(/power-platform-skills-model-apps-\d+/g, 'power-platform-skills-model-apps').replace(/\r\n/g, '\n');
    return { status: out.status, stdout: scrub(out.stdout), stderr: scrub(out.stderr) };
  } finally {
    if (typeof undo === 'function') undo();
    fs.rmSync(run, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

if (RECORD) {
  test('record the dry-run pins', () => {
    const recorded = Object.fromEntries(Object.keys(CASES).map((name) => [name, runCase(name)]));
    fs.writeFileSync(FIXTURE, `${JSON.stringify(recorded, null, 1)}\n`);
  });
} else {
  const pinned = JSON.parse(readGoldenText(FIXTURE));
  for (const name of Object.keys(CASES)) {
    test(`a dry run (${name}) prints and ends as pinned`, () => {
      assert.deepEqual(runCase(name), pinned[name]);
    });
  }
}
