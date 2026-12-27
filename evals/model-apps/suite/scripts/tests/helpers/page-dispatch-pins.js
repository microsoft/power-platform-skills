'use strict';
// Pins the one-process dispatcher's page operations (scripts/modelapps.js page.upload, page.command) against the page command lines
// (scripts/genpage-upload.js, scripts/genpage.js): each case below is run as a process by each route (helpers/page-dispatch-pin-child.js)
// over the same fake page tables, and what it sent (every request, in order, its body by hash and size), what it did in its folder (every
// file effect, in order: the lease and fence files, the page's files), its exit, its result and the world and files it left are compared.
// The script's run is the record (golden/page-dispatch-pins.json); the dispatcher's must be the same, its result being the envelope's
// `result` (a success) or the printed outcome it carries (`error.details.outcome`), which is what the script printed.
//
//   node scripts/tests/helpers/page-dispatch-pins.js --check     run both routes, compare each with the record (exit 1 on a difference)
//   node scripts/tests/helpers/page-dispatch-pins.js --write     record it again from the scripts (only for an intended change)
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { APP_ID, APP_EXISTING_PAGE_ID } = require('./fake-genpage-server.js');
const { runFolderNormaliser, slashRunPaths, withoutUid, workspacesLeftIn } = require('./run-folder.js');

const GOLDEN = path.resolve(__dirname, '..', 'golden', 'page-dispatch-pins.json');
const CHILD = path.join(__dirname, 'page-dispatch-pin-child.js');
const HOLDER = path.join(__dirname, 'page-upload-pin-child.js');
const SAMPLES = path.resolve(PLUGIN_ROOT, 'samples');
const ENV = 'https://contoso.crm.dynamics.com';
const P1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const P2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const P1_SOURCE = 'export default function Page() { return <div>Hello</div>; }\n';
const PAGES = [
  { id: P1, name: 'Overview', source: P1_SOURCE, config: { dataSources: ['account'], model: '' }, prompt: 'Make an overview' },
  { id: P2, name: 'alpha', config: { dataSources: ['account'], model: '' }, prompt: 'Two' },
  { id: APP_EXISTING_PAGE_ID, name: 'Existing', config: { dataSources: ['account'], model: '' }, prompt: 'In the app' },
];
const FIXED = [P1, P2, APP_ID, APP_EXISTING_PAGE_ID];
// The fake app's unique name, which names its pages lease and its managed binding store.
const APP_UNIQUE = 'contoso_review';

// LF whatever the checkout gave the sample: the pinned bodies carry the page source.
const files = (dir) => {
  fs.writeFileSync(path.join(dir, 'page.tsx'), fs.readFileSync(path.join(SAMPLES, '1-account-grid.tsx'), 'utf8').replace(/\r\n/g, '\n'));
  fs.writeFileSync(path.join(dir, 'prompt.txt'), 'Show accounts in a grid\n');
  fs.writeFileSync(path.join(dir, 'message.txt'), 'Here is your page.\n');
  fs.writeFileSync(path.join(dir, 'local.tsx'), P1_SOURCE);
  fs.mkdirSync(path.join(dir, 'app'));
};
const debt = (dir) => {
  files(dir);
  const appDir = path.join(dir, 'app');
  fs.writeFileSync(path.join(appDir, 'app-spec.json'), JSON.stringify({ app: { uniqueName: APP_UNIQUE }, solution: { uniqueName: 'ContosoEdits' } }));
  const { seedManagedDebt } = require('./managed-debt.js');
  seedManagedDebt({ workspaceDir: path.join(appDir, '.maker-workspace'), environment: ENV, appUniqueName: APP_UNIQUE, solutionUniqueName: 'ContosoEdits' }, { table: 'account' });
};
const UPLOAD = ['--env', ENV, '--code-file', 'page.tsx', '--prompt-file', 'prompt.txt', '--agent-message-file', 'message.txt', '--name', 'Accounts', '--data-sources', 'account'];
const PLACED = [...UPLOAD, '--app-id', APP_ID, '--add-to-sitemap', '--app-dir', 'app'];
const APP = { pages: PAGES, app: true };
const TURN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
// An update of P1 from page.tsx, its base marker saying the deployed page was `deployed` when it was taken.
const UPDATE = [...UPLOAD, '--app-id', APP_ID, '--page-id', P1, '--app-dir', 'app'];
const marked = (deployed) => (dir) => {
  files(dir);
  const { writeMarker, pageHash } = require('../../../../../../plugins/model-apps/scripts/host/genpage-base.js');
  const code = path.join(dir, 'page.tsx');
  writeMarker(code, { pageId: P1, appId: APP_ID, deployedSha256: pageHash(deployed), localSha256: pageHash(fs.readFileSync(code, 'utf8')), source: 'download' });
};
const upload = (id, argv, more = {}) => ({ id: `upload/${id}`, entry: 'upload', argv, ...more });
const command = (id, argv, more = {}) => ({ id: `command/${id}`, entry: 'command', argv, ...more });

const CASES = [
  upload('create', UPLOAD),
  upload('create-placed', PLACED, { world: APP }),
  upload('refused-before-read', ['--env', ENV, '--code-file', 'nowhere.tsx', ...UPLOAD.slice(4)]),
  upload('managed-debt', PLACED, { world: APP, setup: debt }),
  upload('lease-held', PLACED, { world: APP, hold: APP_UNIQUE }),
  upload('publish-failed', PLACED, { world: { pages: PAGES, app: { publishFailures: 1 } } }),
  upload('sigint-placed', PLACED, { world: APP, sigintAtWrite: true }),
  // Every spelling of a switch the command line reads, read as it reads them; a word that is not a flag is passed over.
  upload('draft-placed', [...PLACED, '--draft'], { world: APP }),
  upload('draft-true', [...UPLOAD, '--draft=true']),
  upload('draft-false', [...UPLOAD, '--draft=false']),
  upload('draft-word', [...UPLOAD, '--draft=yes']),
  upload('switches-false', [...UPLOAD, '--app-id', APP_ID, '--app-dir', 'app', '--add-to-sitemap=false', '--clear-data-sources=false', '--overwrite-deployed=false'], { world: APP }),
  upload('positional', [...UPLOAD, 'stray']),
  upload('turn', [...PLACED, '--turn-id', TURN], { world: APP }),
  upload('update', UPDATE, { world: { pages: PAGES, app: { published: [P1] } }, setup: marked(P1_SOURCE) }),
  upload('update-overwrite-false', [...UPDATE, '--overwrite-deployed=false'], { world: { pages: PAGES, app: { published: [P1] } }, setup: marked('export const changed = 1;\n') }),
  upload('update-overwrite', [...UPDATE, '--overwrite-deployed=true'], { world: { pages: PAGES, app: { published: [P1] } }, setup: marked('export const changed = 1;\n') }),
  command('list', ['list', '--env', ENV], { world: { pages: PAGES } }),
  command('list-in-app', ['list', '--env', ENV, '--app-id', APP_ID, '--include-unpublished'], { world: { pages: PAGES, app: { savedOnly: [P2] } } }),
  command('download', ['download', '--env', ENV, '--page-id', `${P1},${P2}`, '--output-directory', 'out'], { world: { pages: PAGES } }),
  command('types', ['types', '--env', ENV, '--data-sources', 'account', '--output-file', 'out/RuntimeTypes.ts', '--detail', 'colors'], { world: { pages: PAGES } }),
  command('add-to-app', ['add-to-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2, '--app-dir', 'app'], { world: APP }),
  command('add-to-app-managed-debt', ['add-to-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2, '--app-dir', 'app'], { world: APP, setup: debt }),
  command('add-to-app-lease-held', ['add-to-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2, '--app-dir', 'app'], { world: APP, hold: APP_UNIQUE }),
  command('add-to-app-publish-fails', ['add-to-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2, '--app-dir', 'app'], { world: { pages: PAGES, app: { publishFailures: 1 } } }),
  command('add-to-app-draft-titled', ['add-to-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2, '--app-dir', 'app', '--draft', '--title', 'Accounts'], { world: APP }),
  command('remove-from-app', ['remove-from-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2, '--app-dir', 'app', '--allow-empty-navigation'], { world: { pages: PAGES, app: { published: [P2] } } }),
  command('remove-from-app-draft', ['remove-from-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2, '--app-dir', 'app', '--allow-empty-navigation', '--draft'], { world: { pages: PAGES, app: { published: [P2] } } }),
  command('remove-from-app-managed-debt', ['remove-from-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2, '--app-dir', 'app', '--allow-empty-navigation'], { world: { pages: PAGES, app: { published: [P2] } }, setup: debt }),
  command('remove-from-app-lease-held', ['remove-from-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2, '--app-dir', 'app', '--allow-empty-navigation'], { world: { pages: PAGES, app: { published: [P2] } }, hold: APP_UNIQUE }),
  command('remove-from-app-publish-fails', ['remove-from-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2, '--app-dir', 'app', '--allow-empty-navigation'], { world: { pages: PAGES, app: { published: [P2], publishFailures: 1 } } }),
  command('types-plain', ['types', '--env', ENV, '--data-sources', 'account', '--output-file', 'out/RuntimeTypes.ts'], { world: { pages: PAGES } }),
  command('types-descriptions', ['types', '--env', ENV, '--data-sources', 'account', '--output-file', 'out/RuntimeTypes.ts', '--detail', 'descriptions'], { world: { pages: PAGES } }),
  command('delete', ['delete', '--env', ENV, '--page-id', P2, '--allow-destructive'], { world: APP }),
  command('delete-unconfirmed', ['delete', '--env', ENV, '--page-id', P2], { world: APP }),
  command('prepare-compiler-refresh', ['prepare-compiler-refresh', '--env', ENV, '--page-id', P1, '--file', 'local.tsx', '--output-file', 'out/base.tsx'], { world: { pages: PAGES } }),
];

// Every file under the folder, with its content's hash once the run's folder and minted ids are written as tokens (the managed store's
// name carries a hash of the folder). A lock holds its holder's process id and the time it was taken: its name is listed, not what it holds.
const VOLATILE = new Set(['recordedAt', 'intent', 'requestSha256', 'effectiveInputsSha256', 'intentSha256']);
const steady = (text) => { try { return JSON.stringify(JSON.parse(text), (k, v) => (VOLATILE.has(k) ? '<volatile>' : v)); } catch { return text; } };
function listFiles(dir, norm) {
  const out = [];
  const walk = (at, rel) => {
    for (const name of fs.readdirSync(at).sort()) {
      const abs = path.join(at, name);
      const r = rel ? `${rel}/${name}` : name;
      if (fs.lstatSync(abs).isDirectory()) { out.push(`${r}/`); walk(abs, r); continue; }
      if (/\.lock(\.|$)/.test(name)) { out.push(r.replace(/[0-9a-f]{64}/g, '<hash>')); continue; }
      const text = steady(norm(fs.readFileSync(abs, 'utf8')));
      out.push(`${r.replace(/[0-9a-f]{64}/g, '<hash>')} ${crypto.createHash('sha256').update(text).digest('hex').slice(0, 12)}`);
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

// The route's result as the script printed it: the script's stdout is its payload; the dispatcher's is one envelope, whose result (a
// success) or carried outcome (a failure) is that payload.
function resultOf(route, stdout) {
  let parsed;
  try { parsed = JSON.parse(stdout); } catch { return { unparsed: stdout }; }
  if (route === 'script') return parsed;
  return parsed.ok ? parsed.result : (parsed.error && parsed.error.details && parsed.error.details.outcome) || { envelopeError: parsed.error };
}

async function runCase(c, route, scratch) {
  const root = path.join(scratch, `${route}-${c.id.replace('/', '-')}`);
  const work = path.join(root, 'work');
  for (const d of [work, path.join(root, 'tmp'), path.join(root, 'config')]) fs.mkdirSync(d, { recursive: true });
  (c.setup || files)(work);
  const log = path.join(root, 'log.json');
  const argv = route === 'script' ? c.argv : [c.entry === 'upload' ? 'page.upload' : 'page.command', ...c.argv];
  fs.writeFileSync(path.join(root, 'case.json'), JSON.stringify({ route, entry: c.entry, argv, world: c.world || { pages: [] }, root: work, fixedIds: FIXED, sigintAtWrite: !!c.sigintAtWrite }));
  const tmp = path.join(root, 'tmp');
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: path.join(root, 'config'), TMP: tmp, TEMP: tmp, TMPDIR: tmp };
  delete env.NODE_OPTIONS;
  let holder = null;
  if (c.hold) {
    holder = spawnNode([HOLDER, '--hold', path.join(work, 'app'), c.hold], { cwd: work, env });
    await new Promise((resolve, reject) => {
      holder.child.stdout.on('data', () => { if (holder.stdout.includes('held')) resolve(); });
      holder.done.then((r) => reject(new Error(`the lease holder ended: ${r.stderr}`)));
    });
  }
  const run = await spawnNode([CHILD, path.join(root, 'case.json'), log], { cwd: work, env }).done;
  if (holder) { holder.child.stdin.end(); await holder.done; }
  const toRun = runFolderNormaliser(work);
  const recorded = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : null;
  // Ids the run minted, named in order of first appearance in what it printed; the run's folder as <RUN>.
  const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const names = new Map();
  const fixed = new Set(FIXED);
  const norm = (text) => withoutUid(slashRunPaths(toRun(String(text)))).replace(/\r\n/g, '\n')
    .replace(GUID, (id) => (fixed.has(id.toLowerCase()) ? id : (names.has(id.toLowerCase()) || names.set(id.toLowerCase(), `<new-${names.size + 1}>`), names.get(id.toLowerCase()))));
  // An interrupt with no listener ends the process as the platform does: a SIGINT on POSIX, exit status 1 on Windows. Either is `interrupted`.
  const interrupted = c.sigintAtWrite && (run.signal === 'SIGINT' || (process.platform === 'win32' && run.status === 1 && !run.stdout));
  const result = resultOf(route, norm(run.stdout).trim());
  // What the run left in the plugin's temp folder, found by its name on either platform: `power-platform-skills-model-apps-<uid>` on POSIX
  // (helpers/run-folder.js). The count is the same on every platform: host/temp-workspace.js removes a run's workspaces at its `exit` event,
  // and the interrupt has no listener, so its default action ends the process with no `exit` event on POSIX (a SIGINT) and on Windows (the
  // process is terminated, status 1) alike — each workspace the run made is left, for a later run's sweep.
  const left = workspacesLeftIn(tmp);
  return {
    exit: interrupted ? 'interrupted' : run.signal ? `signal ${run.signal}` : run.status,
    result: typeof result === 'object' && result ? JSON.parse(steady(JSON.stringify(result))) : result,
    trace: recorded ? recorded.trace : null,
    world: recorded ? recorded.world : null,
    files: listFiles(work, norm),
    workspacesLeft: left,
    ...(route === 'dispatch' ? { stderr: norm(run.stderr).split('\n').filter(Boolean) } : {}),
  };
}

// The record holds what the script did; the dispatcher's stderr is its own (its warnings), so it is returned beside, not compared.
const comparable = (outcome) => { const { stderr, ...rest } = outcome; return rest; };

async function runAll({ routes = ['script', 'dispatch'], only } = {}) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'page-dispatch-pins-'));
  try {
    const jobs = CASES.filter((c) => !only || only.includes(c.id)).flatMap((c) => routes.map((route) => ({ c, route })));
    const out = { script: {}, dispatch: {} };
    // Six at a time: each run is a process of its own, and the machine is shared.
    for (let i = 0; i < jobs.length; i += 6) {
      const batch = jobs.slice(i, i + 6);
      const results = await Promise.all(batch.map(({ c, route }) => runCase(c, route, scratch)));
      batch.forEach(({ c, route }, k) => { out[route][c.id] = results[k]; });
    }
    return out;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}

const readGolden = () => JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));

// Each route's cases that differ from the record: `[route, id, pinned, now]`.
function differences(golden, out) {
  const rows = [];
  for (const route of Object.keys(out)) {
    for (const id of Object.keys({ ...golden, ...out[route] })) {
      if (!out[route][id]) continue;
      const now = comparable(out[route][id]);
      if (JSON.stringify(golden[id]) !== JSON.stringify(now)) rows.push([route, id, golden[id], now]);
    }
  }
  return rows;
}

module.exports = { CASES, GOLDEN, runAll, readGolden, differences, comparable, files };

if (require.main === module) {
  (async () => {
    const mode = process.argv[2];
    if (mode === '--write') {
      const out = await runAll({ routes: ['script'] });
      fs.writeFileSync(GOLDEN, `${JSON.stringify({ about: 'genpage-upload.js and genpage.js as command lines over the fake page tables, which modelapps.js page.upload and page.command must match: helpers/page-dispatch-pins.js', cases: out.script }, null, 1)}\n`);
      process.stdout.write(`wrote ${Object.keys(out.script).length} cases\n`);
      return;
    }
    const out = await runAll();
    const differ = differences(readGolden().cases, out);
    for (const [route, id, pinned, now] of differ) process.stdout.write(`differs (${route}): ${id}\n  pinned: ${JSON.stringify(pinned)}\n  now:    ${JSON.stringify(now)}\n`);
    process.stdout.write(differ.length ? `${differ.length} run(s) differ\n` : `all ${CASES.length} cases as pinned, by both routes\n`);
    process.exitCode = differ.length ? 1 : 0;
  })();
}
