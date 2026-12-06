'use strict';
// Pins scripts/genpage-upload.js as a command line: for each case below, one process (helpers/page-upload-pin-child.js) over the fake
// page tables, and what it printed, its exit, every request it sent, what its Node side captured (when, and called how), the world it
// left and the files in its folder. Recorded from the script before its rules moved into the engine (engine/features/pages/page-upload.js);
// page-upload-pins.test.js holds every later version to it.
//
//   node scripts/tests/helpers/page-upload-pins.js --check     compare with golden/page-upload-pins.json (exit 1 on a difference)
//   node scripts/tests/helpers/page-upload-pins.js --write     record it again (only for an intended change)
//
// The cases are the command line's forms that no other pin drives as a process: the argument forms (`--x=value`, a switch given a value,
// a missing value, an unknown flag), a draft placed in an app, a create under a caller-held turn, an update and a changed deployed page,
// the app's pages lease held by ANOTHER process, the managed debt of the app's workspace (`publication-withheld`), and an interrupt at the
// first write.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { APP_ID, APP_EXISTING_PAGE_ID } = require('./fake-genpage-server.js');
const { runFolderNormaliser, slashRunPaths, withoutUid, workspacesLeftIn } = require('./run-folder.js');

const GOLDEN = path.resolve(__dirname, '..', 'golden', 'page-upload-pins.json');
const CHILD = path.join(__dirname, 'page-upload-pin-child.js');
const SAMPLES = path.resolve(PLUGIN_ROOT, 'samples');
const ENV = 'https://contoso.crm.dynamics.com';
const P2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TURN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PAGES = [
  { id: P2, name: 'alpha', config: { dataSources: ['account'], model: '' }, prompt: 'Two' },
  { id: APP_EXISTING_PAGE_ID, name: 'Existing', config: { dataSources: ['account'], model: '' }, prompt: 'In the app' },
];
const FIXED = [P2, APP_ID, APP_EXISTING_PAGE_ID, TURN];
const SEEDED_SOURCE = 'export default function Page() { return null; }\n';
// The fake app's unique name, which names its pages lease and its managed binding store.
const APP_UNIQUE = 'contoso_review';

// LF whatever the checkout gave the sample: the pinned bodies carry the page source.
const files = (dir) => {
  fs.writeFileSync(path.join(dir, 'page.tsx'), fs.readFileSync(path.join(SAMPLES, '1-account-grid.tsx'), 'utf8').replace(/\r\n/g, '\n'));
  fs.writeFileSync(path.join(dir, 'prompt.txt'), 'Show accounts in a grid\n');
  fs.writeFileSync(path.join(dir, 'message.txt'), 'Here is your page.\n');
  fs.writeFileSync(path.join(dir, 'name.txt'), 'Accounts $100\r\n');
  fs.writeFileSync(path.join(dir, 'connectors.json'), '[]');
  fs.mkdirSync(path.join(dir, 'app'));
};
const marked = (deployed) => (dir) => {
  files(dir);
  const { writeMarker, pageHash } = require('../../../../../../plugins/model-apps/scripts/host/genpage-base.js');
  const code = path.join(dir, 'page.tsx');
  writeMarker(code, { pageId: P2, appId: APP_ID, deployedSha256: pageHash(deployed), localSha256: pageHash(fs.readFileSync(code, 'utf8')), source: 'download' });
};
const UPLOAD = ['--env', ENV, '--code-file', 'page.tsx', '--prompt-file', 'prompt.txt', '--agent-message-file', 'message.txt', '--name', 'Accounts', '--data-sources', 'account'];
const PLACED = [...UPLOAD, '--app-id', APP_ID, '--add-to-sitemap', '--app-dir', 'app'];
const UPDATE = [...UPLOAD, '--app-id', APP_ID, '--page-id', P2];
const APP = { pages: PAGES, app: true };

const CASES = [
  { id: 'usage/no-env', argv: ['--code-file', 'page.tsx'] },
  { id: 'args/unknown-flag', argv: [...UPLOAD, '--nope'] },
  { id: 'args/missing-value', argv: ['--env', ENV, '--code-file'] },
  { id: 'args/draft-yes', argv: [...UPLOAD, '--draft=yes'] },
  { id: 'args/draft-false', argv: [...UPLOAD, '--draft=false'] },
  { id: 'args/name-equals', argv: [...UPLOAD.slice(0, 8), '--name=Accounts Grid', '--data-sources', 'account'] },
  { id: 'args/name-and-name-file', argv: [...UPLOAD, '--name-file', 'name.txt'] },
  { id: 'args/sitemap-false', argv: [...UPLOAD, '--app-id', APP_ID, '--add-to-sitemap=false'], world: APP },
  { id: 'args/sitemap-without-app', argv: [...UPLOAD, '--add-to-sitemap'] },
  { id: 'args/clear-and-sources', argv: [...UPLOAD, '--clear-data-sources'] },
  { id: 'args/compiled-code-file', argv: [...UPLOAD, '--compiled-code-file', 'page.js'] },
  { id: 'args/turn-without-app-dir', argv: [...UPLOAD, '--turn-id', TURN] },
  { id: 'args/turn-not-a-guid', argv: [...UPLOAD, '--turn-id', 'not-a-turn', '--app-dir', 'app'] },
  { id: 'create/name-file-connectors', argv: [...UPLOAD.slice(0, 8), '--name-file', 'name.txt', '--data-sources', 'account', '--connectors', 'connectors.json'] },
  { id: 'create/griffel-refused', argv: UPLOAD, setup: (dir) => { files(dir); fs.writeFileSync(path.join(dir, 'page.tsx'), "import { makeStyles } from '@fluentui/react-components';\nconst useStyles = makeStyles({ root: { borderWidth: '1px' } });\nexport default function Page() { useStyles(); return null; }\n"); } },
  { id: 'create/placed-draft', argv: [...PLACED, '--draft'], world: APP },
  { id: 'create/turn', argv: [...PLACED, '--turn-id', TURN], world: APP },
  { id: 'update/plain', argv: UPDATE, world: { pages: PAGES, app: { published: [P2] } }, setup: marked(SEEDED_SOURCE) },
  { id: 'update/deployed-changed', argv: UPDATE, world: { pages: PAGES, app: { published: [P2] } }, setup: marked('export const changed = 1;\n') },
  { id: 'update/overwrite-deployed', argv: [...UPDATE, '--overwrite-deployed'], world: { pages: PAGES, app: { published: [P2] } }, setup: marked('export const changed = 1;\n') },
  { id: 'lease/held-by-another-process', argv: PLACED, world: APP, hold: APP_UNIQUE },
  {
    id: 'fence/managed-debt', argv: PLACED, world: APP,
    setup: (dir) => {
      files(dir);
      const appDir = path.join(dir, 'app');
      fs.writeFileSync(path.join(appDir, 'app-spec.json'), JSON.stringify({ app: { uniqueName: APP_UNIQUE }, solution: { uniqueName: 'ContosoEdits' } }));
      const { seedManagedDebt } = require('./managed-debt.js');
      seedManagedDebt({ workspaceDir: path.join(appDir, '.maker-workspace'), environment: ENV, appUniqueName: APP_UNIQUE, solutionUniqueName: 'ContosoEdits' }, { table: 'account' });
    },
  },
  { id: 'sigint/first-write', argv: UPLOAD, sigintAtWrite: true },
  { id: 'sigint/first-write-placed', argv: PLACED, world: APP, sigintAtWrite: true },
];

// Every file under the folder, with its content's hash once the run's folder and minted ids are written as tokens (the managed store's
// name carries a hash of the folder, so names are listed as they are only below `app/.maker-workspace` by their kind).
// The time a marker was recorded, and the turn's hashes over what the run minted (the new page's id), differ from run to run.
const VOLATILE = new Set(['recordedAt', 'intent', 'requestSha256', 'effectiveInputsSha256', 'intentSha256']);
const steady = (text) => { try { return JSON.stringify(JSON.parse(text), (k, v) => (VOLATILE.has(k) ? '<volatile>' : v)); } catch { return text; } };
function listFiles(dir, norm) {
  const out = [];
  const walk = (at, rel) => {
    for (const name of fs.readdirSync(at).sort()) {
      const abs = path.join(at, name);
      const r = rel ? `${rel}/${name}` : name;
      if (fs.lstatSync(abs).isDirectory()) { out.push(`${r}/`); walk(abs, r); continue; }
      // A lock holds its holder's process id and the time it was taken: its name is pinned, not what it holds.
      if (/\.lock(\.|$)/.test(name)) { out.push(r.replace(/[0-9a-f]{64}/g, '<hash>')); continue; }
      const text = steady(norm(fs.readFileSync(abs, 'utf8')));
      out.push(`${r.replace(/[0-9a-f]{64}/g, '<hash>')} ${require('node:crypto').createHash('sha256').update(text).digest('hex').slice(0, 12)}`);
    }
  };
  walk(dir, '');
  return out;
}

function spawnNode(args, opts) {
  const child = spawn(process.execPath, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const out = { stdout: '', stderr: '' };
  child.stdout.on('data', (d) => { out.stdout += d; });
  child.stderr.on('data', (d) => { out.stderr += d; });
  out.done = new Promise((resolve) => child.on('close', (status, signal) => resolve({ ...out, status, signal })));
  out.child = child;
  return out;
}

async function runCase(c, scratch) {
  const root = path.join(scratch, c.id.replace('/', '-'));
  const work = path.join(root, 'work');
  for (const d of [work, path.join(root, 'tmp'), path.join(root, 'config')]) fs.mkdirSync(d, { recursive: true });
  (c.setup || files)(work);
  const log = path.join(root, 'log.json');
  fs.writeFileSync(path.join(root, 'case.json'), JSON.stringify({ argv: c.argv, world: c.world || { pages: [] }, root: work, fixedIds: FIXED, sigintAtWrite: !!c.sigintAtWrite }));
  const tmp = path.join(root, 'tmp');
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: path.join(root, 'config'), TMP: tmp, TEMP: tmp, TMPDIR: tmp };
  delete env.NODE_OPTIONS;
  let holder = null;
  if (c.hold) {
    holder = spawnNode([CHILD, '--hold', path.join(work, 'app'), c.hold], { cwd: work, env });
    await new Promise((resolve, reject) => {
      holder.child.stdout.on('data', () => { if (holder.stdout.includes('held')) resolve(); });
      holder.done.then((r) => reject(new Error(`the lease holder ended: ${r.stderr}`)));
    });
  }
  const run = await spawnNode([CHILD, path.join(root, 'case.json'), log], { cwd: work, env }).done;
  if (holder) { holder.child.stdin.end(); await holder.done; }
  const toRun = runFolderNormaliser(work);
  const recorded = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : null;
  // Ids the run minted, named as the child named them (in order of first appearance in its trace); the run's folder as <RUN>.
  const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const names = new Map();
  const fixed = new Set(FIXED);
  const norm = (text) => withoutUid(slashRunPaths(toRun(String(text)))).replace(/\r\n/g, '\n')
    .replace(GUID, (id) => (fixed.has(id.toLowerCase()) ? id : (names.has(id.toLowerCase()) || names.set(id.toLowerCase(), `<new-${names.size + 1}>`), names.get(id.toLowerCase()))));
  // An interrupt with no listener ends the process as the platform does: a SIGINT on POSIX, exit status 1 on Windows. Either is `interrupted`.
  const interrupted = c.sigintAtWrite && (run.signal === 'SIGINT' || (process.platform === 'win32' && run.status === 1));
  const parsed = (() => { try { return JSON.parse(steady(norm(run.stdout))); } catch { return norm(run.stdout); } })();
  // What the run left in the plugin's temp folder, found by its name on either platform: `power-platform-skills-model-apps-<uid>` on POSIX
  // (helpers/run-folder.js). The count is the same on every platform: host/temp-workspace.js removes a run's workspaces at its `exit` event,
  // and the interrupt has no listener, so its default action ends the process with no `exit` event on POSIX (a SIGINT) and on Windows (the
  // process is terminated, status 1) alike — each workspace the run made is left, for a later run's sweep.
  const left = workspacesLeftIn(tmp);
  return {
    argv: c.argv.map((a) => norm(a)),
    exit: interrupted ? 'interrupted' : run.signal ? `signal ${run.signal}` : run.status,
    stdout: parsed,
    stderr: norm(run.stderr).split('\n').filter(Boolean),
    trace: recorded ? recorded.trace : null,
    world: recorded ? recorded.world : null,
    files: listFiles(work, norm),
    workspacesLeft: left,
  };
}

async function runAll({ only } = {}) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'page-upload-pins-'));
  try {
    const cases = CASES.filter((c) => !only || only.includes(c.id));
    const out = {};
    // Four at a time: each case is a process of its own, and the machine is shared.
    for (let i = 0; i < cases.length; i += 4) {
      const batch = cases.slice(i, i + 4);
      const results = await Promise.all(batch.map((c) => runCase(c, scratch)));
      batch.forEach((c, k) => { out[c.id] = results[k]; });
    }
    return out;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}

const readGolden = () => JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));

// The capture table: every retained Node capture the cases called — its name, when it was taken from its module (at the entry's import, or
// during the run), its receiver and its argument count — one row per distinct way.
const capturesOf = (cases) => [...new Set(Object.values(cases).flatMap((c) => (c.trace || [])
  .filter((e) => e[0] === 'call' || e[0] === 'file')
  .map((e) => `${e[1]} | ${e[2] === 'import' ? 'import' : 'run'} | ${e[3]} | ${e[4]}`)))].sort();

module.exports = { CASES, GOLDEN, runAll, readGolden, capturesOf };

if (require.main === module) {
  (async () => {
    const mode = process.argv[2];
    const out = await runAll();
    if (mode === '--write') {
      fs.writeFileSync(GOLDEN, `${JSON.stringify({ about: 'genpage-upload.js as a command line over the fake page tables: helpers/page-upload-pins.js. captures: name | taken at | receiver | argument count', captures: capturesOf(out), cases: out }, null, 1)}\n`);
      process.stdout.write(`wrote ${Object.keys(out).length} cases\n`);
      return;
    }
    const golden = readGolden().cases;
    const differ = Object.keys({ ...golden, ...out }).filter((id) => JSON.stringify(golden[id]) !== JSON.stringify(out[id]));
    for (const id of differ) process.stdout.write(`differs: ${id}\n  pinned: ${JSON.stringify(golden[id])}\n  now:    ${JSON.stringify(out[id])}\n`);
    process.stdout.write(differ.length ? `${differ.length} case(s) differ\n` : `all ${Object.keys(out).length} cases as pinned\n`);
    process.exitCode = differ.length ? 1 : 0;
  })();
}
