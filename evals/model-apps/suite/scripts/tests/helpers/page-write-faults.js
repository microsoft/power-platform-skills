'use strict';
// Pins what the page write scripts do when ONE of their writes fails, for every write in turn, and what the same command line does when it
// is run again over the world that failure left: a lost answer (the write carried out, its answer never seen) and a refusal (401, 412,
// 429, 500). helpers/page-fault-driver.js runs each command line in process over the fake page tables and prints every answer and every
// request (method, path, a hash of its body); page-write-faults-*.test.js compare that with golden/page-write-faults-<script>.json, recorded from the scripts
// before their logic became engine operations. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { makeTempDir } = require('./temp-dirs.js');
const { GOLDEN_DIR, UPDATE } = require('./golden.js');
const { APP_ID, APP_EXISTING_PAGE_ID } = require('./fake-genpage-server.js');

const DRIVER = path.join(__dirname, 'page-fault-driver.js');
const SAMPLES = path.resolve(PLUGIN_ROOT, 'samples');
const ENV = 'https://contoso.crm.dynamics.com';
const KINDS = ['lost', '401', '412', '429', '500'];
const P2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PAGES = [
  { id: P2, name: 'alpha', config: { dataSources: ['account'], model: '' }, prompt: 'Two' },
  { id: APP_EXISTING_PAGE_ID, name: 'Existing', config: { dataSources: ['account'], model: '' }, prompt: 'In the app' },
];
const FIXED = [P2, APP_ID, APP_EXISTING_PAGE_ID];
const SEEDED_SOURCE = 'export default function Page() { return null; }\n';

// The sample is written with LF line ends whatever the checkout gave it (a Windows checkout with autocrlf has CRLF, a Linux / macOS
// runner LF): the pinned request bodies carry the page source, so its bytes must be the same on every runner.
const uploadFiles = (dir) => {
  fs.writeFileSync(path.join(dir, 'page.tsx'), fs.readFileSync(path.join(SAMPLES, '1-account-grid.tsx'), 'utf8').replace(/\r\n/g, '\n'));
  fs.writeFileSync(path.join(dir, 'prompt.txt'), 'Show accounts in a grid\n');
  fs.writeFileSync(path.join(dir, 'message.txt'), 'Here is your page.\n');
};
const UPLOAD = ['--env', ENV, '--code-file', 'page.tsx', '--prompt-file', 'prompt.txt', '--agent-message-file', 'message.txt', '--name', 'Accounts', '--data-sources', 'account'];

const CASES = [
  { id: 'upload/create', script: 'genpage-upload.js', argv: UPLOAD, world: { pages: [] }, setup: uploadFiles },
  { id: 'upload/create-placed', script: 'genpage-upload.js', argv: [...UPLOAD, '--app-id', APP_ID, '--add-to-sitemap'], world: { pages: PAGES, app: true }, setup: uploadFiles },
  {
    id: 'upload/update', script: 'genpage-upload.js', argv: [...UPLOAD, '--app-id', APP_ID, '--page-id', P2], world: { pages: PAGES, app: { published: [P2] } },
    setup: (dir) => {
      uploadFiles(dir);
      const { writeMarker, pageHash } = require('../../../../../../plugins/model-apps/scripts/host/genpage-base.js');
      const code = path.join(dir, 'page.tsx');
      writeMarker(code, { pageId: P2, appId: APP_ID, deployedSha256: pageHash(SEEDED_SOURCE), localSha256: pageHash(fs.readFileSync(code, 'utf8')), source: 'download' });
    },
  },
  { id: 'genpage/add-to-app', script: 'genpage.js', argv: ['add-to-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2], world: { pages: PAGES, app: true } },
  { id: 'genpage/remove-from-app', script: 'genpage.js', argv: ['remove-from-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2], world: { pages: PAGES, app: { published: [P2] } } },
  { id: 'genpage/delete', script: 'genpage.js', argv: ['delete', '--env', ENV, '--page-id', P2, '--allow-destructive'], world: { pages: PAGES, app: true } },
];

// One child per case and kind: each runs the clean command line (to count its writes) and then that kind of fault at every write in turn.
function runChild(work, c, kind) {
  const dir = path.join(work, `${c.id.replace('/', '-')}-${kind}`);
  fs.mkdirSync(path.join(dir, 'template'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tmp'));
  if (c.setup) c.setup(path.join(dir, 'template'));
  fs.writeFileSync(path.join(dir, 'case.json'), JSON.stringify({ script: c.script, argv: c.argv, world: c.world, kinds: [kind], fixedIds: FIXED }));
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: path.join(dir, 'config'), TMP: path.join(dir, 'tmp'), TEMP: path.join(dir, 'tmp'), TMPDIR: path.join(dir, 'tmp') };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [DRIVER, 'case.json'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`${c.id} ${kind}: the driver exited ${code}: ${Buffer.concat(err).toString('utf8')}`));
      resolve(JSON.parse(Buffer.concat(out).toString('utf8')));
    });
  });
}

/** Runs the cases of one script and compares them with golden/page-write-faults-<name>.json (UPDATE_GOLDENS=1 writes it). */
async function checkFaults(name, script) {
  const cases = CASES.filter((c) => c.script === script);
  const work = makeTempDir('page-write-faults-');
  const jobs = cases.flatMap((c) => KINDS.map((kind) => ({ c, kind })));
  const results = new Array(jobs.length);
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  let next = 0;
  const worker = async () => { while (next < jobs.length) { const i = next++; results[i] = await runChild(work, jobs[i].c, jobs[i].kind); } };
  await Promise.all(Array.from({ length: Math.max(2, Math.min(4, cpus - 1)) }, worker));
  const records = {};
  jobs.forEach(({ c }, i) => { records[c.id] = { ...(records[c.id] || {}), ...results[i] }; });
  const golden = path.join(GOLDEN_DIR, `page-write-faults-${name}.json`);
  if (UPDATE) {
    fs.writeFileSync(golden, `${JSON.stringify(records, null, 1)}\n`);
    return;
  }
  const expected = JSON.parse(fs.readFileSync(golden, 'utf8'));
  const problems = [];
  for (const id of new Set([...Object.keys(expected), ...Object.keys(records)])) {
    for (const run of new Set([...Object.keys(expected[id] || {}), ...Object.keys(records[id] || {})])) {
      const e = JSON.stringify((expected[id] || {})[run]);
      const a = JSON.stringify((records[id] || {})[run]);
      if (e !== a) problems.push(`${id} ${run}\n    expected ${String(e).slice(0, 900)}\n    actual   ${String(a).slice(0, 900)}`);
    }
  }
  assert.deepEqual(problems, [], `${script} no longer does what golden/${path.basename(golden)} pinned`);
}

module.exports = { checkFaults, CASES, KINDS };