'use strict'; // @test area=genpage layer=entry kind=behaviour
// The page scripts take what their hosts work with when they are loaded — the `fs`, `path` and `crypto` modules, the page readers, the
// spec migration, the page-file rules — as they always took it, and call each on the object they always called it on: a module or a
// reader replaced after start-up is not the one that runs, and a path that never read one (a stamp, a prepare) still reads none. A
// refusal is said inside the check that decides it, so a print that fails there is answered by that check, as before. Each case runs in
// a process of its own, so what it replaces cannot reach another.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { runFolderNormaliser } = require('../helpers/run-folder.js');

const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');
const GOOD = 'export default function P() { return <div>ok</div>; }\n';
const ENV = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };

// Runs `body` in a fresh process with `S` (the scripts folder) and `D` (the case's folder) defined; `say(value)` prints the answer.
function child(dir, body) {
  const code = `'use strict';
const S = ${JSON.stringify(SCRIPTS)};
const D = ${JSON.stringify(dir)};
const path = require('node:path');
const say = (value) => process.stdout.write('ANSWER ' + JSON.stringify(value) + '\\n');
${body}`;
  const r = spawnSync(process.execPath, ['-e', code], { cwd: dir, env: ENV, encoding: 'utf8', timeout: 60000 });
  const line = r.stdout.split('\n').find((l) => l.startsWith('ANSWER '));
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, answer: line ? JSON.parse(line.slice('ANSWER '.length)) : undefined };
}

const withFiles = (prefix, files) => {
  const dir = makeTempDir(prefix);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text, 'utf8');
  return dir;
};

test('the worker gate uses the page reader it took at start-up, on the object it always used, and a stamp reads none', () => {
  const dir = makeTempDir('captures-worker-');
  const r = child(dir, `
const views = require(path.join(S, 'host', 'typescript-views.js'));
const original = views.guessedPageViews;
const receivers = [];
// Installed before the script is loaded, so the script takes this reader: it records what it is called on.
views.guessedPageViews = function (...args) {
  receivers.push({ frozen: Object.isFrozen(this), keys: Object.keys(this) });
  return original.apply(this, args);
};
const worker = require(path.join(S, 'genpage-worker-output.js'));
// After start-up the readers are replaced by ones that refuse to be read at all.
Object.defineProperty(views, 'guessedPageViews', { configurable: true, get() { throw new Error('a reader was read after start-up'); } });
Object.defineProperty(views, 'typescriptViews', { configurable: true, get() { throw new Error('a reader was read after start-up'); } });
Object.defineProperty(views, 'parseViews', { configurable: true, get() { throw new Error('a reader was read after start-up'); } });
const stamp = worker.stampPageTarget({ filePath: path.join(D, 'page.tsx') });
// A worker writes the page after the stamp; the gate checks it was written.
require('node:fs').writeFileSync(path.join(D, 'page.tsx'), ${JSON.stringify(GOOD)}, 'utf8');
const validate = worker.validatePageOutput({ filePath: path.join(D, 'page.tsx') });
say({ stamp: stamp.ok, validate: validate.ok, receivers });`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.answer.stamp, true);
  assert.equal(r.answer.validate, true);
  assert.ok(r.answer.receivers.length > 0);
  for (const receiver of r.answer.receivers) assert.deepStrictEqual(receiver, { frozen: true, keys: ['guessedPageViews'] });
});

test('the promotion calls the structural reader and the navigation reader each on the object it always used, read once at start-up', () => {
  const dir = withFiles('captures-promote-', { 'one.tsx': GOOD });
  const r = child(dir, `
const views = require(path.join(S, 'host', 'typescript-views.js'));
const original = views.guessedPageViews;
const receivers = [];
views.guessedPageViews = function (...args) {
  receivers.push(Object.keys(this).join(','));
  return original.apply(this, args);
};
const promote = require(path.join(S, 'promote-intent-pages.js'));
let late = 0;
for (const name of ['guessedPageViews', 'typescriptViews', 'parseViews']) {
  Object.defineProperty(views, name, { configurable: true, get() { late += 1; throw new Error('a reader was read after start-up'); } });
}
const answer = promote.validatePage({ key: 'one', source: { kind: 'intent', codeFile: 'one.tsx' } }, D, {});
say({ answer, receivers, late });`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.answer.late, 0);
  assert.deepStrictEqual(r.answer.answer, { key: 'one', file: 'one.tsx', problems: [] });
  // The structural gate's own object, then the navigation readers' object for each navigation read.
  assert.equal(r.answer.receivers[0], 'guessedPageViews');
  assert.ok(r.answer.receivers.length > 1);
  for (const keys of r.answer.receivers.slice(1)) assert.equal(keys, 'typescriptViews,parseViews,guessedPageViews');
});

test('the page plan is written with the spec migration and the page-file rule taken at start-up', () => {
  const dir = makeTempDir('captures-plan-');
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify({ app: { name: 'A' }, pages: [{ key: 'overview', name: 'Overview', source: { kind: 'intent' } }] }), 'utf8');
  const r = child(dir, `
const script = require(path.join(S, 'write-page-plan.js'));
require(path.join(S, 'host', 'app-spec.js')).migrateAppSpec = () => { throw new Error('replaced after start-up'); };
require(path.join(S, 'host', 'page-file-targets.js')).pageFileProblems = () => { throw new Error('replaced after start-up'); };
process.argv = [process.execPath, 'write-page-plan.js', '--spec', '@' + path.join(D, 'app-spec.json'), '--working-dir', D];
script.main();`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).ok, true);
  assert.ok(fs.existsSync(path.join(dir, 'app-builder-page-plan.md')));
});

test('the plan gate reads Pages tables with the reader it took at start-up, called bare, and a prepare reads none', () => {
  const plan = ['## Genpage Plan', '', '### Pages (1 total)', '| Page | File | Purpose | Entities |', '|------|------|---------|----------|', '| Page | page.tsx | One | x |', ''].join('\n');
  const dir = withFiles('captures-provenance-', { 'genpage-plan.md': plan });
  const r = child(dir, `
const targets = require(path.join(S, 'host', 'page-file-targets.js'));
const original = targets.pagesTables;
const receivers = [];
targets.pagesTables = function (...args) { receivers.push(this === undefined ? 'bare' : typeof this); return original(...args); };
const gate = require(path.join(S, 'genpage-plan-provenance.js'));
Object.defineProperty(targets, 'pagesTables', { configurable: true, get() { throw new Error('a reader was read after start-up'); } });
const planned = gate.planTargets(${JSON.stringify(plan)}, { kind: 'create' });
const prepared = gate.preparePlanProvenance({ planPath: path.join(D, 'genpage-plan.md') });
say({ planned, prepared: prepared.ok, error: prepared.error, receivers });`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepStrictEqual(r.answer.planned, { kind: 'create', targets: ['page.tsx'] });
  assert.equal(r.answer.prepared, true, r.answer.error);
  assert.deepStrictEqual(r.answer.receivers, ['bare']);
});

test('the fs and path modules replaced after start-up are not the ones the page writers use', () => {
  const dir = makeTempDir('captures-modules-');
  fs.writeFileSync(path.join(dir, 'page.tsx'), GOOD, 'utf8');
  fs.writeFileSync(path.join(dir, 'genpage-plan.md'), '# plan\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify({ app: { name: 'A' }, pages: [{ key: 'overview', name: 'Overview', source: { kind: 'intent' } }] }), 'utf8');
  fs.mkdirSync(path.join(dir, 'out'));
  const r = child(dir, `
const worker = require(path.join(S, 'genpage-worker-output.js'));
const gate = require(path.join(S, 'genpage-plan-provenance.js'));
const manifest = require(path.join(S, 'generate-page-manifest.js'));
const plan = require(path.join(S, 'write-page-plan.js'));
const fs = require('node:fs');
// From here on a fresh load of fs, path or crypto answers a stand-in whose every function refuses: only a host that loads its modules
// after start-up reaches it. The shared --spec reader is not a page host: it has always loaded fs when it is called, so it gets the real one.
const Module = require('node:module');
const load = Module._load;
const late = (real) => new Proxy(real, { get: (t, k) => (typeof t[k] === 'function' ? () => { throw new Error('a module was loaded after start-up'); } : t[k]) });
const stand = { fs: late(fs), path: late(path), crypto: late(require('node:crypto')) };
Module._load = function (request, parent, ...rest) {
  const name = String(request).replace(/^node:/, '');
  const shared = parent && /dataverse-auth\.js$/.test(parent.filename || '');
  return !shared && Object.prototype.hasOwnProperty.call(stand, name) ? stand[name] : load.call(this, request, parent, ...rest);
};
const answers = {};
answers.stamp = worker.stampPageTarget({ filePath: path.join(D, 'page.tsx') }).ok;
answers.prepare = gate.preparePlanProvenance({ planPath: path.join(D, 'genpage-plan.md') }).ok;
const out = path.join(D, 'out');
answers.manifest = manifest.writeIfAllowed(path.join(out, 'package.json'), '{}\\n', false, fs.realpathSync(out));
say(answers);
process.argv = [process.execPath, 'write-page-plan.js', '--spec', '@' + path.join(D, 'app-spec.json'), '--working-dir', D];
plan.main();`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepStrictEqual(r.answer, { stamp: true, prepare: true, manifest: { wrote: true } });
  assert.ok(fs.existsSync(path.join(dir, 'app-builder-page-plan.md')));
});

test('a manifest replace reads the permission bits inside its own failure answer, and writes to the name it checked', () => {
  const dir = makeTempDir('captures-mode-');
  fs.writeFileSync(path.join(dir, 'package.json'), '{}\n', 'utf8');
  const r = child(dir, `
const fs = require('node:fs');
const manifest = require(path.join(S, 'generate-page-manifest.js'));
const target = path.join(D, 'package.json');
const lstat = fs.lstatSync;
// The entry of the file replaced answers its mode through a counter; the second run refuses the last read the first run made.
let reads = 0;
let refuseAt = Infinity;
fs.lstatSync = function (p, ...rest) {
  const st = lstat.call(this, p, ...rest);
  if (path.basename(String(p)) !== 'package.json') return st;
  const mode = st.mode;
  return Object.defineProperty(st, 'mode', { configurable: true, get() { reads += 1; if (reads === refuseAt) throw new Error('mode-read-' + reads); return mode; } });
};
const root = fs.realpathSync(D);
manifest.writeIfAllowed(target, '{ }\\n', true, root);
refuseAt = reads;
reads = 0;
let failure = null;
try { manifest.writeIfAllowed(target, '{  }\\n', true, root); } catch (e) { failure = { code: e.code, message: e.message }; }
say({ refuseAt, failure, left: fs.readdirSync(D).sort(), text: fs.readFileSync(target, 'utf8') });`);
  assert.equal(r.status, 0, r.stderr);
  const target = path.join(dir, 'package.json');
  assert.deepStrictEqual(r.answer.failure, { code: 'IO_ERROR', message: `failed to write ${target}: mode-read-${r.answer.refuseAt}` });
  assert.deepStrictEqual(r.answer.left, ['package.json']);
  assert.equal(r.answer.text, '{ }\n');
});

test('a prepare reads the parsed plan path as it always did: its name and extension, not its folder', () => {
  const dir = withFiles('captures-parse-', { 'genpage-plan.md': '# plan\n' });
  const r = child(dir, `
const gate = require(path.join(S, 'genpage-plan-provenance.js'));
const parse = path.parse;
path.parse = (p) => Object.defineProperty(parse(p), 'dir', { get() { throw new Error('the folder was read'); } });
const prepared = gate.preparePlanProvenance({ planPath: path.join(D, 'genpage-plan.md') });
say({ ok: prepared.ok, error: prepared.error, quarantined: prepared.quarantinedPath && path.basename(prepared.quarantinedPath) });`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.answer.ok, true, r.answer.error);
  assert.match(r.answer.quarantined, /^genpage-plan\.stale-[0-9a-f]{12}\.md$/);
});

test('a refusal whose print fails is answered by the check that decided it, as before', () => {
  const dir = makeTempDir('captures-sinks-');
  const notAFolder = path.join(dir, 'file-not-folder');
  fs.writeFileSync(notAFolder, 'x', 'utf8');
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify({ app: { name: 'A' }, pages: [{ key: 'overview', name: 'Overview', source: { kind: 'intent' } }] }), 'utf8');
  const toRun = runFolderNormaliser(dir);
  // The page plan: the first write to stderr fails, inside the working folder's inspection.
  const plan = child(dir, `
const script = require(path.join(S, 'write-page-plan.js'));
const write = process.stderr.write;
let first = true;
process.stderr.write = function (...args) { if (first) { first = false; throw new Error('sink refused'); } return write.apply(this, args); };
process.argv = [process.execPath, 'write-page-plan.js', '--spec', '@' + path.join(D, 'app-spec.json'), '--working-dir', ${JSON.stringify(notAFolder)}];
script.main();`);
  assert.equal(plan.status, 1);
  assert.equal(toRun(plan.stderr), 'cannot inspect the working directory <RUN>' + path.sep + 'file-not-folder (Error: sink refused); fix its permissions or pass another one\n');
  // The manifest: the first console.error fails, inside the working folder's inspection.
  // The command runs as itself (its main is not exported), after a preload that makes the first console.error fail.
  const preload = path.join(dir, 'first-error-fails.js');
  fs.writeFileSync(preload, "const error = console.error; let first = true; console.error = function (...a) { if (first) { first = false; throw new Error('sink refused'); } return error.apply(this, a); };\n", 'utf8');
  const manifest = spawnSync(process.execPath, ['-r', preload, path.join(SCRIPTS, 'generate-page-manifest.js'), path.join(dir, 'missing'), 'page'], { cwd: dir, env: ENV, encoding: 'utf8', timeout: 60000 });
  assert.equal(manifest.status, 2);
  assert.equal(manifest.stderr, 'error: failed to stat working directory: sink refused\n');
});

test('a run folder reached through a link is named by the same token in either form, raw or as JSON writes it', () => {
  const real = makeTempDir('captures-real-');
  const link = path.join(makeTempDir('captures-link-'), 'run');
  // A junction needs no privilege on Windows; elsewhere a directory link is what macOS's /var is.
  fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
  const target = fs.realpathSync.native(link);
  assert.notEqual(target, link);
  const toRun = runFolderNormaliser(link);
  const page = path.join(target, 'page.tsx');
  assert.equal(toRun(`${page} ${JSON.stringify(page)} ${path.join(link, 'x')}`), `<RUN>${path.sep}page.tsx ${JSON.stringify('<RUN>' + path.sep + 'page.tsx')} <RUN>${path.sep}x`);
});
