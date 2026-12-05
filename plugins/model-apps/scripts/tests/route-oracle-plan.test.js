'use strict'; // @test area=build layer=recorded kind=golden
// The plan recordings of the route oracle (evals/.../route-oracle/plan, scenarios in fixtures/route-oracle/plan/scenarios.js):
// the build command line's dry run and --preview-push, recorded on the product route (the recorder's switch, nothing injected).
// record-route-oracle.js --check replays each byte for byte; this file pins what a dry run must never do whatever host runs it —
// send a write, change the app folder, or leave a temporary folder behind — and that each is a recording of the product route, so
// a later change of route is measured against them rather than re-recorded around.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const kit = require('./helpers/route-oracle-kit.js');
const { recordingsSkip } = require('./helpers/recordings-dir.js');

const ROOT = path.join(require('./helpers/recordings-dir.js').recordingsDir('route-oracle'), 'plan');
const { scenarios } = require('./fixtures/route-oracle/plan/scenarios.js');
const skip = recordingsSkip('route-oracle');
// The dry run's reads the build sends on the port without the SDK client (route-oracle-build.test.js OFFERLESS): its identity
// and language reads.
const OFFERLESS = { 'scripts/build-model-app.js': [/^GET \S+\/v9\.2\/WhoAmI$/, /^GET \S+\/organizations\?\$select=languagecode&\$top=1$/] };

function read(name) {
  const [header, ...events] = fs.readFileSync(path.join(ROOT, `${name}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { header, events };
}
const recorded = () => fs.readdirSync(ROOT).filter((f) => f.endsWith('.jsonl')).map((f) => f.replace(/\.jsonl$/, '')).sort();
const sha256 = (text) => require('crypto').createHash('sha256').update(text, 'utf8').digest('hex');
const stdoutOf = (name) => JSON.parse(read(name).events.filter((e) => e.ev === 'stdout').map((e) => e.text).join(''));
const stderrOf = (name) => read(name).events.filter((e) => e.ev === 'stderr').map((e) => e.text).join('');
// The dry runs whose spec is refused (a spec that fails validation, a spec file that starts with a byte order mark): they end 1,
// and the second prints nothing on stdout.
const REFUSED = ['plan-refused-spec', 'plan-spec-bom'];

test('every plan scenario has a recording, each one well-formed, within its size, and stating its scope', { skip }, () => {
  kit.assertRecordingsWellFormed('plan', { offerless: OFFERLESS });
});

// What makes these pins: the dry run replayed through today's command line must print, send and leave what it did when recorded,
// compared request by request, and stdout, stderr and the exit whole. Reading the recordings alone (the tests below) proves
// nothing about the code.
test('--check replays every plan recording identical on the product route', { skip }, (t) => {
  const work = kit.tempDir(t, 'check-plan');
  const { status, out } = kit.runner(['--check', '--operation', 'plan'], { work });
  assert.strictEqual(status, 0, out);
  for (const name of recorded()) assert.match(out, new RegExp(`ok {3}plan/${name}: identical`));
  assert.match(out, new RegExp(`route oracle check: ${recorded().length} ok, 0 failed`));
  assert.doesNotMatch(out, /judged by comparison/);
});

test('--check passes for a plan recording in a copy of the plugin with no git and no scenario module', { skip }, (t) => {
  const { root, copy, runnerPath } = kit.copyPlugin(t);
  assert.strictEqual(fs.existsSync(path.join(copy, 'scripts', 'tests', 'fixtures', 'route-oracle', 'plan', 'scenarios.js')), false);
  const deny = kit.deniedAfterSwitch().flatMap((m) => ['--deny', m]);
  const { status, out } = kit.runner(['--check', '--only', 'preview-view-edit', ...deny], { work: root, runnerPath });
  assert.strictEqual(status, 0, out);
  assert.match(out, /ok {3}plan\/preview-view-edit: identical/);
  assert.match(out, /route oracle check: 1 ok, 0 failed/);
});

// A word added to the dry run's summary line is a difference.
test('--check fails a plan recording when the dry run\'s summary line changes', { skip }, (t) => {
  const { root, copy, runnerPath } = kit.copyPlugin(t);
  // The dry run's console lines are the engine's (engine/build/build-console.js); the command line prints what they return.
  const entry = path.join(copy, 'engine', 'build', 'build-console.js');
  const text = fs.readFileSync(entry, 'utf8');
  const line = '(${r.planItems.length} steps). ${closing}`';
  assert.ok(text.includes(line), 'the dry run\'s summary line is where the plant expects it');
  fs.writeFileSync(entry, text.replace(line, '(${r.planItems.length} steps). PLANTED ${closing}`'));
  const { status, out } = kit.runner(['--check', '--only', 'plan-cold'], { work: root, runnerPath });
  assert.strictEqual(status, 1, out);
  assert.match(out, /FAIL plan\/plan-cold\n[\s\S]*\n {5}\+ +\d+ \{"ev":"stderr","text":"[^\n]*PLANTED/);
});

test('every plan scenario is recorded, on the build command line, on the product route', () => {
  assert.deepStrictEqual(recorded(), Object.keys(scenarios).sort());
  for (const name of recorded()) {
    const { source } = read(name).header;
    assert.deepStrictEqual([source.entry, source.route, source.selection], ['scripts/build-model-app.js', 'product', undefined], name);
  }
});

test('a dry run sends no write: every request it sends is a GET', () => {
  for (const name of recorded()) {
    const writes = read(name).events.filter((e) => e.ev === 'send' && e.method !== 'GET').map((e) => e.op);
    assert.deepStrictEqual(writes, [], name);
  }
});

// The run folder holds the app folder (and, for a linked workspace, the workspace beside it). After the run every file in it is
// the file the run started with — same path, same bytes (a large file is recorded by its digest) — and none is added.
test('a dry run leaves the app folder as it found it and no temporary folder behind', () => {
  for (const name of recorded()) {
    const { header, events } = read(name);
    const before = new Map(header.inputs.files.map((f) => [f.path, f.text !== undefined ? sha256(f.text) : f.base64 !== undefined ? require('crypto').createHash('sha256').update(Buffer.from(f.base64, 'base64')).digest('hex') : null]));
    const after = new Map(events.filter((e) => e.ev === 'file').map((e) => [e.path, e.sha256 || sha256(e.text)]));
    assert.deepStrictEqual([...after.keys()].sort(), [...before.keys()].sort(), `${name}: the files in the run folder`);
    for (const [file, digest] of after) assert.strictEqual(digest, before.get(file), `${name}: ${file} changed`);
    for (const ev of ['temp-left', 'home-left']) assert.deepStrictEqual(events.find((e) => e.ev === ev).entries, [], `${name}: ${ev}`);
    const status = REFUSED.includes(name) ? 1 : 0;
    assert.deepStrictEqual(events.find((e) => e.ev === 'end'), { ev: 'end', status }, `${name}: a dry run ends ${status}, whatever it could read`);
  }
});

// A preview shows the build's own edit of a view it reuses and a chart it would create (host/sdk-build.js previewTargetOf); a form
// and the app are reconciled only while the build runs, so each is listed, never dropped, as `noTypedTarget`.
test('a push preview attempts no write and previews the edit the apply would send: a view edited, a chart created, nothing', () => {
  const previews = recorded().filter((n) => n.startsWith('preview-'));
  assert.deepStrictEqual(previews, ['preview-chart-create', 'preview-nothing', 'preview-view-edit']);
  const shown = (name) => stdoutOf(name).pushPreview.previews.map((p) => ({ key: p.key, action: p.action, outcome: p.outcome, localChanges: p.localChanges }));
  const view = (action, localChanges) => ({ key: 'view:contoso_project:Open Projects', action, outcome: 'ready', localChanges });
  assert.deepStrictEqual(shown('preview-view-edit'), [view('update', [{ pointer: '/description', type: 'modified' }, { pointer: '/columns/2', type: 'added' }])]);
  assert.deepStrictEqual(shown('preview-chart-create'), [view('noChange', []), { key: 'chart:contoso_project:Projects by Status', action: 'create', outcome: 'ready', localChanges: [{ pointer: '', type: 'added' }] }]);
  assert.deepStrictEqual(shown('preview-nothing'), [view('noChange', [])]);
  for (const name of previews) {
    const out = stdoutOf(name).pushPreview;
    assert.strictEqual(out.writeAttempts, 0, name);
    const unevaluated = out.notEvaluated.map((n) => n.key);
    for (const key of ['form:contoso_project:Project', 'app::5']) assert.ok(unevaluated.includes(key), `${name}: ${key} is listed as not evaluated`);
  }
  for (const name of recorded().filter((n) => !n.startsWith('preview-') && n !== 'plan-spec-bom')) {
    assert.strictEqual(stdoutOf(name).pushPreview, undefined, `${name}: no preview unless asked`);
  }
});

test('a dry run with --no-live-plan sends nothing and says its plan is from the spec alone', () => {
  assert.deepStrictEqual(read('plan-offline').events.filter((e) => e.ev === 'send'), []);
  assert.match(stderrOf('plan-offline'), /dry run — 12 steps, spec-only \(no live probe; --no-live-plan\)/);
});

test('a folder bound to another environment is named on the dry run, which still plans', () => {
  const { events } = read('plan-folder-elsewhere');
  const stderr = events.filter((e) => e.ev === 'stderr').map((e) => e.text).join('');
  assert.match(stderr, /workspace belongs to: https:\/\/fabrikam\.crm\.dynamics\.com/);
  assert.match(stderr, /dry run — 0 to create, 6 already present/);
});

// The plugin's version is ONE fact per process: the Node engine host and the App Spec binding (host/app-spec.js) read the manifest
// through the same cache (host/plugin-version.js), so a run reads it at most once. When the engine host kept a cache of its own, a dry
// run read the manifest twice — once for the engine, once when the spec's minimum version was judged — and a manifest replaced in
// between (a plugin refresh overlapping the run) turned a stock plan from success into "the running plugin is 1.0.0". The preload
// answers the first read as the file is, and every later read as the same manifest at version 1.0.0, saying on stderr that it was
// read again; the recordings were made with one read, so a second read differs from them (stderr, and for a plan its exit).
test('a plan and a teardown read the plugin manifest at most once, so a manifest replaced mid-run changes nothing', { skip }, (t) => {
  const work = kit.tempDir(t, 'manifest-once');
  const preload = path.join(work, 'manifest-replaced.js');
  const manifests = [path.join(kit.PLUGIN, '.plugin', 'plugin.json'), path.join(kit.PLUGIN, '.claude-plugin', 'plugin.json')].map((p) => p.toLowerCase());
  fs.writeFileSync(preload, `'use strict';
const fs = require('node:fs'); const path = require('node:path');
const manifests = new Set(${JSON.stringify(manifests)});
const real = fs.readFileSync; let reads = 0;
fs.readFileSync = function (p, ...rest) {
  if (typeof p !== 'string' || !manifests.has(path.resolve(p).toLowerCase())) return real.call(this, p, ...rest);
  reads += 1;
  const answer = real.call(this, p, ...rest);
  if (reads === 1) return answer;
  process.stderr.write('the plugin manifest was read again\\n');
  const text = JSON.stringify({ ...JSON.parse(String(answer)), version: '1.0.0' });
  return rest[0] !== undefined && rest[0] !== null ? text : Buffer.from(text);
};
`);
  for (const args of [['--only', 'plan-configuration', '--only', 'plan-declared'], ['--operation', 'teardown']]) {
    const { status, out } = kit.runner(['--check', ...args, '--preload', preload], { work });
    assert.strictEqual(status, 0, out);
    assert.match(out, /route oracle check: \d+ ok, 0 failed/);
  }
});