'use strict'; // @test area=hosts layer=root kind=behaviour
// The hosting package as it is built (.github/hosting-package/build.js, assemble.js, manifest.js): one package is assembled from this checkout
// and then broken in every way its check is there for. That two systems build the same bytes of one commit is the workflow's to show
// (test-model-apps-hosting-package); here, that a commit's files are taken as git stores them, whatever this checkout's line ends are.
const { before, test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { REPO_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const FOLDER = path.join(REPO_ROOT, '.github', 'hosting-package');
const { assemble } = require(path.join(FOLDER, 'assemble.js'));
const { materialise, NEEDS } = require(path.join(FOLDER, 'build.js'));
const { manifestProblems, packageProblems } = require(path.join(FOLDER, 'manifest.js'));
const { problems } = require(path.join(FOLDER, 'schema-check.js'));
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const git = (...args) => spawnSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout;
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');

let out;
let made;
before(() => { out = path.join(makeTempDir('hosting-package-'), 'package'); made = assemble(COMMIT, out); });

test('the package is whole: its own check finds nothing, its text has LF line ends, and its name is made from its commit', () => {
  assert.deepEqual(packageProblems(out), []);
  assert.equal(made.release.split('-hosting.')[1], `g${COMMIT.slice(0, 12)}`);
  const manifest = JSON.parse(read(out, 'manifest.json'));
  assert.equal(made.sha256, crypto.createHash('sha256').update(fs.readFileSync(path.join(out, 'manifest.json'))).digest('hex'));
  for (const { file, role } of manifest.artifacts) if (role !== 'sdk') assert.ok(!read(out, ...file.split('/')).includes('\r'), file);
  assert.match(read(out, 'NOTICES.txt'), /MIT License[\s\S]*Microsoft[\s\S]*lodash \S+ \(MIT\)/);
});

test('the manifest and the wire schema say the same of what can be called and what it needs', () => {
  const schema = JSON.parse(read(out, 'schema', 'engine-schema.json'))['x-operations'];
  const manifest = JSON.parse(read(out, 'manifest.json'));
  // Each error an answer can have is in the list of codes a host maps, and a code beside them is one of a call that never was an answer.
  const errors = JSON.parse(read(out, 'schema', 'engine-schema.json')).$defs.error.oneOf.map((d) => d.$ref.split('error.')[1]);
  assert.deepEqual(errors.filter((code) => !manifest.errorCodes.includes(code)), []);
  const callable = manifest.operations.filter((o) => o.state === 'callable');
  assert.deepEqual(callable.map((o) => o.id), Object.keys(schema));
  for (const { id, kind, ports } of callable) {
    // The contract does not list what every call needs.
    assert.deepEqual([kind, ports], [schema[id].kind, [...schema[id].ports.filter((p) => !['cancel', 'url'].includes(p.capability)), ...schema[id].later]], id);
  }
});

test('the files of the package run a portable case, and the answer fits the schema beside them', { timeout: 240000 }, async () => {
  const context = vm.createContext({});
  const evaluate = (code) => vm.runInContext(code, context);
  const { portable, portableRunner } = JSON.parse(read(out, 'conformance', 'cases.json'));
  const engine = evaluate(read(out, 'engine', 'engine.js'));
  const core = evaluate(`(function () { const module = { exports: {} }; (function (module, exports) {${read(out, 'sdk', 'cds-maker-sdk.core.cjs')}\n})(module, module.exports); return module.exports; })()`);
  const schema = JSON.parse(read(out, 'schema', 'engine-schema.json'));
  const given = portable.find((c) => c.id === 'C47' && c.answer.result.status === 'ready');
  const { passed, runs } = JSON.parse(await evaluate(portableRunner)(engine, core).run(JSON.stringify(given)));
  assert.equal(passed, true);
  for (const { answer } of runs) assert.deepEqual(problems(schema.$defs['answer.data.plan'], answer, schema), []);
});

test('a package with a changed, missing or unlisted file is not taken', () => {
  const broken = (change) => {
    const copy = path.join(makeTempDir('hosting-package-broken-'), 'package');
    fs.cpSync(out, copy, { recursive: true });
    change(copy);
    return packageProblems(copy).join('\n');
  };
  assert.match(broken((at) => fs.appendFileSync(path.join(at, 'engine', 'engine.js'), '\n')), /engine\/engine\.js is not the file the manifest names/);
  assert.match(broken((at) => fs.rmSync(path.join(at, 'NOTICES.txt'))), /NOTICES\.txt is missing/);
  assert.match(broken((at) => fs.writeFileSync(path.join(at, 'engine', 'more.js'), '')), /engine\/more\.js is in no list/);
  assert.match(broken((at) => fs.writeFileSync(path.join(at, 'manifest.json'), '{')), /manifest\.json can not be read/);
  // A case file that lost a case, with a manifest that names the new bytes: only the contract's list finds it.
  assert.match(broken((at) => {
    const [file, list] = [path.join(at, 'conformance', 'cases.json'), path.join(at, 'manifest.json')];
    const cases = JSON.parse(fs.readFileSync(file, 'utf8'));
    cases.cases.pop();
    fs.writeFileSync(file, JSON.stringify(cases));
    const manifest = JSON.parse(fs.readFileSync(list, 'utf8'));
    const bytes = fs.readFileSync(file);
    Object.assign(manifest.artifacts.find((a) => a.role === 'conformance'), { bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
    fs.writeFileSync(list, JSON.stringify(manifest));
  }), /has not each package case/);
});

test('a manifest is held to the contract, in its form and beyond it', () => {
  const whole = JSON.parse(read(out, 'manifest.json'));
  const with_ = (change) => { const m = JSON.parse(JSON.stringify(whole)); change(m); return manifestProblems(m).join('\n'); };
  const artifact = (m, role) => m.artifacts.find((a) => a.role === role);
  const op = (m, id) => m.operations.find((o) => o.id === id);
  assert.equal(with_(() => {}), '');
  for (const [change, said] of [
    [(m) => { m.contract.major = 2; }, /major: is 2/],
    [(m) => { m.artifacts = m.artifacts.filter((a) => a.role !== 'schema'); }, /has 0 entries/],
    [(m) => { m.artifacts.push({ ...artifact(m, 'schema'), id: 'other', file: 'schema/other.json' }); }, /has 2 entries/],
    [(m) => { artifact(m, 'schema').code = true; }, /code: is true/],
    [(m) => { artifact(m, 'guide').code = true; }, /a file of the role guide is no code/],
    [(m) => { artifact(m, 'engine').code = false; }, /a file of the role engine is code/],
    [(m) => { artifact(m, 'guide').file = 'guides/../../a.md'; }, /is not of the form/],
    [(m) => { artifact(m, 'notices').id = 'engine'; }, /two artifacts are called engine/],
    [(m) => { artifact(m, 'notices').file = 'ENGINE/engine.js'; }, /two artifacts are the file engine\/engine\.js/],
    [(m) => { m.operations.push({ ...op(m, 'spec.lint'), id: 'app.extend.plan' }); }, /app\.extend\.plan is an operation of the host, never of the package/],
    [(m) => { m.contract.minor += 1; m.operations.push({ ...op(m, 'spec.lint'), id: 'run.follow' }); }, /run\.follow is an operation of the host/],
    [(m) => { m.operations.push({ ...op(m, 'spec.lint'), id: 'app.publish' }); }, /app\.publish is no operation of contract 1\.1/],
    [(m) => { m.operations = m.operations.filter((o) => o.id !== 'app.plan'); }, /app\.plan is missing/],
    [(m) => { m.operations.push(op(m, 'spec.lint')); }, /spec\.lint is listed twice/],
    [(m) => { op(m, 'data.add').kind = 'read'; }, /data\.add: its kind is not what the engine declares/],
    [(m) => { op(m, 'data.plan').ports.shift(); }, /data\.plan: its ports is not what the engine declares/],
    [(m) => { op(m, 'data.add').ports.find((p) => p.capability === 'http').access = 'read'; }, /data\.add: its ports is not what the engine declares/],
    [(m) => { delete op(m, 'data.plan').ports.find((p) => p.capability === 'http').signing; }, /signing: is missing/],
    [(m) => { op(m, 'app.build').ports.find((p) => p.when).at = undefined; delete op(m, 'app.build').ports.find((p) => p.when).at; }, /at: is missing beside when/],
    [(m) => { m.limits.approvalSeconds = 901; }, /901 is over 900/],
    [(m) => { op(m, 'app.build').state = 'callable'; }, /app\.build: its state is not/],
    [(m) => { op(m, 'data.plan').state = 'notCallable'; }, /data\.plan: its state is not/],
    [(m) => { op(m, 'data.plan').ports.find((p) => p.capability === 'http').access = 'write'; }, /data\.plan: its ports is not/],
    [(m) => { op(m, 'data.plan').ports.find((p) => p.capability === 'http').signing = ['engine']; }, /data\.plan: its ports is not/],
    [(m) => { op(m, 'app.verify').ports = op(m, 'app.verify').ports.filter((p) => p.capability !== 'storage'); }, /app\.verify: its ports is not/],
    [(m) => { op(m, 'app.build').ports.find((p) => p.when).when = 'sometimes'; }, /app\.build: its ports is not/],
    [(m) => { op(m, 'spec.lint').ports.push({ capability: 'clock' }); }, /spec\.lint: its ports is not/],
    [(m) => { m.requires = ['operation:app.publish']; }, /it requires operation:app\.publish, which nobody here knows/],
    [(m) => { m.requires = ['feature:entities', 'feature:teleport']; }, /^it requires feature:teleport, which/],
    [(m) => { m.requires = ['rule:noAssignment', 'rule:no']; }, /^it requires rule:no, which/],
    [(m) => { m.requires = ['capability:resume']; }, /capability:resume/],
  ]) assert.match(with_(change), said);
  // What a later minor adds and does not require is passed over, and what is known is still held to the engine.
  const later = (m) => { m.contract.minor += 1; m.operations.push({ ...op(m, 'spec.lint'), id: 'app.publish' }); };
  assert.equal(with_(later), '');
  assert.match(with_((m) => { later(m); m.requires = ['operation:app.publish']; }), /requires operation:app\.publish/);
  assert.match(with_((m) => { later(m); op(m, 'app.build').state = 'callable'; }), /app\.build: its state is not/);
  // In another order it says the same.
  assert.equal(with_((m) => { m.operations.reverse(); op(m, 'app.build').ports.reverse(); m.requires = ['operation:app.plan', 'feature:entities', 'rule:noAssignment']; }), '');
});

test('the files of a commit are written as git stores them', () => {
  const head = git('rev-parse', 'HEAD').trim();
  const at = path.join(makeTempDir('hosting-package-commit-'), 'files');
  const stored = git('ls-tree', '-r', head, '--', ...NEEDS).split('\n').filter(Boolean).map((line) => /^\d+ blob ([0-9a-f]+)\t"?(.+?)"?$/.exec(line).slice(1));
  // HEAD holds this folder once the change that adds it is committed; before, there is nothing to take.
  if (!stored.some(([, name]) => name.startsWith('.github/hosting-package/'))) { assert.throws(() => materialise(head, at), /the commit has no/); return; }
  materialise(head, at);
  assert.ok(stored.length > 100);
  // The id of a blob is the SHA-1 of "blob <size>\0" and its bytes. https://git-scm.com/book/en/v2/Git-Internals-Git-Objects
  for (const [object, name] of stored) {
    const bytes = fs.readFileSync(path.join(at, ...name.split('/')));
    assert.equal(crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), object, name);
  }
});

test('the build takes a whole commit id and a new folder, and says so', () => {
  const run = (...args) => { const r = spawnSync(process.execPath, [path.join(FOLDER, 'build.js'), ...args], { encoding: 'utf8' }); return [r.status, r.stderr]; };
  const fresh = path.join(makeTempDir('hosting-package-args-'), 'new');
  for (const [args, status, said] of [
    [['--commit', 'HEAD', '--out', fresh], 1, /takes the whole id of a commit/], [['--commit', COMMIT, '--out', fresh], 1, /git cat-file failed/],
    [['--commit', COMMIT, '--out', out], 1, /is there already/], [[], 2, /^usage/], [['--check', fresh], 1, /manifest\.json can not be read/],
  ]) {
    const [code, stderr] = run(...args);
    assert.deepEqual([code, said.test(stderr)], [status, true], stderr);
  }
  assert.ok(!fs.existsSync(fresh));
  assert.deepEqual(run('--check', out), [0, '']);
});
