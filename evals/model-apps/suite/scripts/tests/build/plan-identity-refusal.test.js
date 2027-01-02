'use strict'; // @test area=build layer=entry kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A spec the plan cannot name an app for (no `app`, or no `solution` beside an app without a uniqueName) is refused by the dispatcher's
// app.plan as every other invalid spec is: the plan's own answer (exit 1) with the validation's errors, which name each missing part, and
// no host, workspace or request is made for it. (It used to be a failed operation with the text of a TypeError.)
// The corpus (helpers/app-spec-contract-corpus.js) holds 157 such specs; every one is planned in one --batch, and one of each shape
// alone, byte for byte. fixtures/plan-identity-refusal.json is that answer, recorded by
// `node scripts/tests/build/plan-identity-refusal.test.js --record <a checkout's plugins/model-apps>`.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { readCorpus } = require('../helpers/app-spec-contract-corpus.js');
const { appUniqueName } = require('../../../../../../plugins/model-apps/engine/contract/app-unique-name.js');

const ROOT = path.resolve(PLUGIN_ROOT);
const ENV = 'https://contoso.crm.dynamics.com';
const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'plan-identity-refusal.json');

// The corpus specs that parse to an object whose app cannot be named, in the corpus's key order.
function unnameable() {
  const out = [];
  for (const [key, text] of Object.entries(readCorpus().specs)) {
    let spec;
    try { spec = JSON.parse(text); } catch { continue; }
    if (!spec || typeof spec !== 'object') continue;
    try { appUniqueName(spec); } catch (error) { out.push({ key, spec, message: error.message }); }
  }
  return out;
}

function node(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_NONINTERACTIVE: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
  });
}

// A run folder's path is not the same text on every machine (a /var -> /private/var link on macOS, a short name on a Windows runner,
// a user id on the temporary workspaces' folder on Linux and macOS): each spelling becomes <run>, the id is dropped, line ends are LF.
function scrubberFor(run) {
  const spellings = [...new Set([fs.realpathSync.native(run), run])].flatMap((p) => [p, p.replace(/\\/g, '/'), JSON.stringify(p).slice(1, -1)]);
  return (text) => spellings.reduce((t, p) => t.split(p).join('<run>'), text)
    .replace(/power-platform-skills-model-apps-\d+/g, 'power-platform-skills-model-apps').replace(/\r\n/g, '\n');
}

async function answersOf(root) {
  const cases = unnameable();
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-identity-'));
  const scrub = scrubberFor(run);
  try {
    const ws = path.join(run, 'ws');
    const lines = cases.map((c, i) => {
      const file = path.join(run, `request-${i}.json`);
      fs.writeFileSync(file, JSON.stringify({ env: ENV, workspaceDir: ws, spec: c.spec, options: { appDir: run, livePlan: false, profile: 'plan' } }));
      return ['app.plan', '--input', file];
    });
    fs.writeFileSync(path.join(run, 'batch.json'), JSON.stringify(lines));
    const modelapps = path.join(root, 'scripts', 'modelapps.js');
    const firstOf = (message) => cases.findIndex((c) => c.message === message);
    const shapes = [...new Set(cases.map((c) => c.message))].map(firstOf);
    const [batch, ...alone] = await Promise.all([
      node([modelapps, '--batch', '@batch.json'], run),
      ...shapes.map((i) => node([modelapps, 'app.plan', '--input', `@request-${i}.json`], run)),
    ]);
    return {
      count: cases.length,
      batch: { status: batch.status, envelopes: scrub(batch.stdout).split('\n').filter(Boolean).map((line, i) => ({ key: cases[i].key, envelope: JSON.parse(line) })), stderr: scrub(batch.stderr) },
      alone: alone.map((r, n) => ({ key: cases[shapes[n]].key, status: r.status, stdout: scrub(r.stdout), stderr: scrub(r.stderr) })),
      workspaceMade: fs.existsSync(ws),
    };
  } finally {
    fs.rmSync(run, { recursive: true, force: true });
  }
}

if (require.main === module && process.argv[2] === '--record') {
  answersOf(path.resolve(process.argv[3])).then((answers) => fs.writeFileSync(FIXTURE, `${JSON.stringify(answers, null, 1)}\n`));
} else {
  test('every spec the plan cannot name an app for is refused with what it lacks: the recorded exit, envelope and bytes, and no workspace made', async () => {
    const reference = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    assert.equal(reference.count, 157, 'the corpus still holds the 157 specs the reference was recorded over');
    assert.ok(reference.alone.length >= 2, 'one of each shape alone');
    assert.ok(reference.batch.envelopes.every(({ envelope: e }) => e.ok && e.result.payload.errors.some((error) => /^(app|solution)\.\w+ is required$/.test(error))), 'each answer names a missing part');
    assert.deepEqual(await answersOf(ROOT), reference);
  });
}
