'use strict'; // @test area=hosts layer=unit kind=behaviour
// The Node host's staging port (scripts/host/node/staging.js): the conformance cases every host passes, over a real folder, and
// what only a folder on disk can do — a link put in place of a folder the host made, a write that fails part way.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createNodeStaging } = require('../../../../../../plugins/model-apps/scripts/host/node/staging.js');
const { baselinePath } = require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');
const { registerStagingConformance } = require('../../../engine/tests/port-conformance/staging.js');

const ENV = 'https://contoso.crm.dynamics.com';
const bytesOf = (text) => new TextEncoder().encode(text);
const specText = (generation) => JSON.stringify({ solution: { uniqueName: 'S', publisherPrefix: 'new' }, app: { name: generation, uniqueName: 'new_a' } });
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const linkType = process.platform === 'win32' ? 'junction' : 'dir';
const ioError = (code) => Object.assign(new Error(`injected ${code}`), { code });

function tempApp() {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-staging-')));
}

// The maker's folder as the conformance cases read it: the generation the spec and the baseline name, and each page file by its key.
function visibleIn(outDir) {
  const nameIn = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).app.name; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  };
  const pagesRoot = path.join(outDir, 'pages');
  let tree = null;
  if (fs.existsSync(pagesRoot)) {
    tree = {};
    for (const id of fs.readdirSync(pagesRoot)) {
      for (const file of fs.readdirSync(path.join(pagesRoot, id))) tree[`pages/${id}/${file}`] = fs.readFileSync(path.join(pagesRoot, id, file), 'utf8');
    }
  }
  return { spec: nameIn(path.join(outDir, 'app-spec.json')), tree, baseline: nameIn(baselinePath(path.join(outDir, '.maker-workspace'))) };
}

const stagingFolders = (outDir) => fs.readdirSync(outDir).filter((name) => name.startsWith('.download-pages.'));

// A real fs with one armed fault: the next commit fails at the step named, once. `took` makes the failing rename happen before it
// throws. EIO is not a Windows lock code, so renameWithRetry does not repeat the faulted rename.
function faultyFs(outDir) {
  const pagesRoot = path.join(outDir, 'pages');
  const specPath = path.join(outDir, 'app-spec.json');
  let armed = null;
  const faulty = Object.create(fs);
  faulty.lstatSync = function lstatSync(p, ...rest) {
    if (armed && armed.at === 'checks' && same(p, pagesRoot)) { armed = null; throw ioError('EACCES'); }
    return fs.lstatSync(p, ...rest);
  };
  faulty.renameSync = function renameSync(from, to) {
    if (armed && armed.at === 'tree' && same(to, pagesRoot)) {
      // With its effect: the new tree moved in, then a failure reported — and the move back of the previous tree fails as well, so
      // what shows is what took effect.
      if (path.basename(from) === 'new') {
        if (armed.took) { fs.renameSync(from, to); armed = { at: 'tree', back: true }; throw ioError('EIO'); }
        armed = null;
        throw ioError('EIO');
      }
      if (armed.back) { armed = null; throw ioError('EIO'); }
    }
    if (armed && armed.at === 'spec' && same(to, specPath)) {
      const took = armed.took;
      armed = null;
      if (took) fs.renameSync(from, to);
      throw ioError('EIO');
    }
    return fs.renameSync(from, to);
  };
  return { fs: faulty, arm: (at, took) => { armed = { at, took }; }, armedAt: () => armed && armed.at };
}

async function nodeFixture({ limits } = {}) {
  const outDir = tempApp();
  const fault = faultyFs(outDir);
  const warnings = [];
  const host = createNodeStaging({
    outDir,
    environment: ENV,
    appUniqueName: 'new_a',
    warn: (line) => warnings.push(line),
    ...(limits ? { limits } : {}),
    fs: fault.fs,
    writeBaseline: (...args) => {
      if (fault.armedAt() === 'baseline') { fault.arm(null); throw ioError('EIO'); }
      return require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js').writeBaseline(...args);
    },
  });
  return {
    port: host.port,
    spec: specText,
    visible: () => visibleIn(outDir),
    scratch: () => stagingFolders(outDir).length,
    inject: (at, took) => fault.arm(at, took),
    fragments: false,
    finish: async () => {
      assert.deepEqual(warnings, [], 'no warning in a conformance case');
      fs.rmSync(outDir, { recursive: true, force: true });
    },
  };
}

registerStagingConformance('node host', nodeFixture);

// ---- what only a folder on disk can do -----------------------------------------------------------------------------------------
function nodeHost(options = {}) {
  const outDir = tempApp();
  const warnings = [];
  const host = createNodeStaging({ outDir, environment: ENV, appUniqueName: 'new_a', warn: (line) => warnings.push(line), ...options });
  return { outDir, warnings, host, done: () => fs.rmSync(outDir, { recursive: true, force: true }) };
}

test('node staging: no staging folder is made until the first page file is written; a spec alone makes none', async () => {
  const { outDir, host, done } = nodeHost();
  try {
    const session = await host.port.open({ purpose: 'download' });
    assert.deepEqual(stagingFolders(outDir), [], 'open makes nothing');
    await session.write('app-spec.json', bytesOf(specText('new')));
    assert.deepEqual(stagingFolders(outDir), [], 'the spec is kept in memory');
    await session.write('pages/p1/page.tsx', bytesOf('page'));
    assert.equal(stagingFolders(outDir).length, 1, 'the first page write makes it');
    assert.deepEqual(await session.commit(), { kind: 'published', baseline: 'written' });
    assert.deepEqual(stagingFolders(outDir), [], 'the commit removes it');
    assert.equal(host.failure(), null);
  } finally { done(); }
});

test('node staging: a staging folder replaced by a link before the commit is refused, and pages/ is not touched', async () => {
  const { outDir, warnings, host, done } = nodeHost();
  try {
    fs.mkdirSync(path.join(outDir, 'pages', 'p0'), { recursive: true });
    fs.writeFileSync(path.join(outDir, 'pages', 'p0', 'page.tsx'), 'maker');
    const session = await host.port.open({ purpose: 'download' });
    await session.write('pages/p1/page.tsx', bytesOf('page'));
    await session.write('app-spec.json', bytesOf(specText('new')));
    const [name] = stagingFolders(outDir);
    const moved = path.join(outDir, 'moved');
    fs.renameSync(path.join(outDir, name), moved);
    fs.symlinkSync(moved, path.join(outDir, name), linkType);
    assert.deepEqual(await session.commit(), { kind: 'refused' });
    assert.deepEqual(visibleIn(outDir), { spec: null, tree: { 'pages/p0/page.tsx': 'maker' }, baseline: null });
    const failure = host.failure();
    assert.equal(failure.step, 'checks');
    assert.equal(failure.subject, 'staging-folder');
    assert.equal(failure.error.code, 'UNSAFE_OUTPUT');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^WARNING: the download's staging folder .* was not removed: /);
    assert.ok(fs.existsSync(path.join(moved, 'pages', 'p1', 'page.tsx')), 'nothing was removed through the link');
    await session.abort();
  } finally { done(); }
});

// The commit's read-back is the last read of a staged page before it is published, and it is held to what the host itself wrote:
// the file is a plain file with one name, of the size and the bytes written. A staged file replaced afterwards — by a hard link to
// a file outside, or rewritten in place under its one name — is refused at 'checks', and pages/ is not touched.
for (const tamper of ['hard-link', 'rewritten']) {
  test(`node staging: a staged page file ${tamper === 'hard-link' ? 'replaced by a hard link' : 'rewritten in place'} before the commit is refused, and pages/ is not touched`, async () => {
    const { outDir, host, done } = nodeHost();
    try {
      fs.mkdirSync(path.join(outDir, 'pages', 'p0'), { recursive: true });
      fs.writeFileSync(path.join(outDir, 'pages', 'p0', 'page.tsx'), 'maker');
      const session = await host.port.open({ purpose: 'download' });
      await session.write('pages/p1/page.tsx', bytesOf('page'));
      await session.write('app-spec.json', bytesOf(specText('new')));
      assert.deepEqual(await session.read('pages/p1/page.tsx'), bytesOf('page'), 'what the read was handed back');
      const staged = path.join(outDir, stagingFolders(outDir)[0], 'pages', 'p1', 'page.tsx');
      fs.unlinkSync(staged);
      if (tamper === 'hard-link') {
        const outside = path.join(outDir, 'outside.txt');
        fs.writeFileSync(outside, 'tampered');
        fs.linkSync(outside, staged);
      } else {
        fs.writeFileSync(staged, 'pagX');
      }
      assert.deepEqual(await session.commit(), { kind: 'refused' });
      assert.deepEqual(visibleIn(outDir), { spec: null, tree: { 'pages/p0/page.tsx': 'maker' }, baseline: null });
      const failure = host.failure();
      assert.equal(failure.step, 'checks');
      assert.equal(failure.subject, 'staging-folder');
      assert.equal(failure.error.code, 'UNSAFE_OUTPUT');
      await session.abort();
    } finally { done(); }
  });
}

test('node staging: a page write that fails part way leaves a session that refuses its commit', async () => {
  const faulty = Object.create(fs);
  let fail = true;
  faulty.openSync = function openSync(p, ...rest) {
    if (fail && p.includes('.download-pages.')) { fail = false; throw ioError('ENOSPC'); }
    return fs.openSync(p, ...rest);
  };
  const { outDir, host, done } = nodeHost({ fs: faulty });
  try {
    const session = await host.port.open({ purpose: 'download' });
    await assert.rejects(session.write('pages/p1/page.tsx', bytesOf('page')));
    await assert.rejects(session.write('app-spec.json', bytesOf(specText('new'))), /an earlier write failed/);
    assert.deepEqual(await session.commit(), { kind: 'refused' });
    assert.deepEqual(stagingFolders(outDir), [], 'the staging folder is removed');
    assert.deepEqual(visibleIn(outDir), { spec: null, tree: null, baseline: null });
    await session.abort();
  } finally { done(); }
});

test('node staging: a link at .maker-workspace is named in a warning, not followed, and the baseline is not written', async () => {
  const { outDir, warnings, host, done } = nodeHost();
  try {
    const elsewhere = path.join(outDir, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(outDir, '.maker-workspace'), linkType);
    const session = await host.port.open({ purpose: 'download' });
    await session.write('app-spec.json', bytesOf(specText('new')));
    assert.deepEqual(await session.commit(), { kind: 'published', baseline: 'not-written' });
    assert.equal(visibleIn(outDir).spec, 'new');
    assert.deepEqual(fs.readdirSync(elsewhere), [], 'nothing written through the link');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^WARNING: /);
    assert.deepEqual([host.failure().step, host.failure().subject, host.failure().error.code], ['baseline', 'baseline', 'UNSAFE_OUTPUT']);
  } finally { done(); }
});

test('node staging: a pages/ that cannot be replaced is refused before anything is written, and the refusal is kept', async () => {
  const { outDir, host, done } = nodeHost();
  try {
    const elsewhere = path.join(outDir, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(outDir, 'pages'), linkType);
    const session = await host.port.open({ purpose: 'download' });
    await session.write('pages/p1/page.tsx', bytesOf('page'));
    await session.write('app-spec.json', bytesOf(specText('new')));
    assert.deepEqual(await session.commit(), { kind: 'refused' });
    assert.equal(fs.existsSync(path.join(outDir, 'app-spec.json')), false);
    assert.deepEqual(fs.readdirSync(elsewhere), []);
    assert.deepEqual([host.failure().step, host.failure().subject, host.failure().error.code], ['checks', 'pages', 'UNSAFE_OUTPUT']);
  } finally { done(); }
});

// The managed download's two last checks (download-model-app.js's order): the binding store unchanged since the restore first read
// it, then — after the page tree and the spec are known to be replaceable — the fragments file, and only then the tree and the spec.
function managedHost(steps, { storeCheck, fragments } = {}) {
  return nodeHost({
    managed: {
      storeCheck: storeCheck || (() => { steps.push('store'); }),
      fragments: fragments || (() => { steps.push(`fragments:${fs.existsSync(path.join(steps.outDir, 'app-spec.json'))}`); }),
    },
  });
}

test('node staging: a managed publication checks the store, then writes the fragments file, before the tree and the spec', async () => {
  const steps = [];
  const { outDir, host, done } = managedHost(steps);
  steps.outDir = outDir;
  try {
    const session = await host.port.open({ purpose: 'download' });
    await session.write('pages/p1/page.tsx', bytesOf('page'));
    await session.write('app-spec.json', bytesOf(specText('new')));
    assert.deepEqual(await session.commit(), { kind: 'published', baseline: 'written' });
    assert.deepEqual([...steps], ['store', 'fragments:false']);
    assert.equal(visibleIn(outDir).spec, 'new');
  } finally { done(); }
});

test('node staging: a managed store that changed, or a fragments file that cannot be written, refuses the publication with nothing written', async () => {
  for (const [subject, hooks] of [
    ['managed-store', { storeCheck: () => { throw Object.assign(new Error('the store changed'), { code: 'managed-store-changed' }); } }],
    ['managed-fragments', { fragments: () => { throw Object.assign(new Error('no fragments'), { code: 'EACCES' }); } }],
  ]) {
    const steps = [];
    const { outDir, host, done } = managedHost(steps, hooks);
    steps.outDir = outDir;
    try {
      const session = await host.port.open({ purpose: 'download' });
      await session.write('pages/p1/page.tsx', bytesOf('page'));
      await session.write('app-spec.json', bytesOf(specText('new')));
      assert.deepEqual(await session.commit(), { kind: 'refused' }, subject);
      assert.deepEqual([host.failure().step, host.failure().subject], ['checks', subject]);
      assert.deepEqual(visibleIn(outDir), { spec: null, tree: null, baseline: null }, subject);
      assert.deepEqual(stagingFolders(outDir), [], subject);
      assert.deepEqual([...steps], subject === 'managed-store' ? [] : ['store'], subject);
    } finally { done(); }
  }
});

test('node staging: a managed publication with no page tree still refuses a spec it cannot replace before its fragments file is written', async () => {
  const steps = [];
  const { outDir, host, done } = managedHost(steps);
  steps.outDir = outDir;
  try {
    fs.mkdirSync(path.join(outDir, 'app-spec.json'));
    const session = await host.port.open({ purpose: 'download' });
    await session.write('app-spec.json', bytesOf(specText('new')));
    assert.deepEqual(await session.commit(), { kind: 'refused' });
    assert.deepEqual([host.failure().step, host.failure().subject], ['checks', 'spec']);
    assert.deepEqual([...steps], ['store']);
  } finally { done(); }
});

test('node staging: the options are checked when the host is made', () => {
  const ok = { outDir: 'x', environment: ENV, appUniqueName: 'a', warn: () => {} };
  for (const name of ['outDir', 'environment', 'appUniqueName']) {
    assert.throws(() => createNodeStaging({ ...ok, [name]: '' }), new RegExp(name));
  }
  assert.throws(() => createNodeStaging({ ...ok, warn: undefined }), /warn/);
  assert.throws(() => createNodeStaging({ ...ok, limits: { maxEntries: -1, maxTotalBytes: 1 } }));
  assert.throws(() => createNodeStaging({ ...ok, managed: { storeCheck: () => {} } }), /managed/);
  assert.equal(createNodeStaging(ok).failure(), null);
});

// ---- two downloads into one folder ---------------------------------------------------------------------------------------------
// The second download's commit is made while the first is publishing — right after the first has moved its page tree in and before
// it writes its spec — as two processes can interleave. Without one lock over the whole publication both passed the earlier spec's
// check and both answered published, leaving the spec and baseline of the one beside the page tree of the other.
test('node staging: a second download into the same folder cannot publish while the first holds the folder', async () => {
  const outDir = tempApp();
  const pagesRoot = path.join(outDir, 'pages');
  let second = null;
  let other = null;
  const hooked = Object.create(fs);
  hooked.renameSync = function renameSync(from, to) {
    const result = fs.renameSync(from, to);
    if (other && same(to, pagesRoot)) { const run = other; other = null; second = run(); }
    return result;
  };
  const make = (extra) => createNodeStaging({ outDir, environment: ENV, appUniqueName: 'new_a', warn: () => {}, priorSpec: { absent: true }, ...extra });
  try {
    const first = make({ fs: hooked });
    const later = make({ leaseDeps: { attempts: 1 } });
    const a = await first.port.open({ purpose: 'download' });
    const b = await later.port.open({ purpose: 'download' });
    await a.write('app-spec.json', bytesOf(specText('first')));
    await a.write('pages/p1/page.tsx', bytesOf('first page'));
    await b.write('app-spec.json', bytesOf(specText('second')));
    await b.write('pages/p2/page.tsx', bytesOf('second page'));
    other = () => b.commit();
    assert.deepEqual(await a.commit(), { kind: 'published', baseline: 'written' });
    assert.ok(second, 'the second commit ran while the first was publishing');
    assert.deepEqual(await second, { kind: 'refused' });
    assert.deepEqual([later.failure().step, later.failure().subject, later.failure().error.code], ['checks', 'publish-lock', 'DOWNLOAD_LOCKED']);
    assert.match(later.failure().error.message, /\.download-publish\.lock/);
    assert.deepEqual(visibleIn(outDir), { spec: 'first', tree: { 'pages/p1/page.tsx': 'first page' }, baseline: 'first' });
    assert.equal(fs.existsSync(path.join(outDir, '.download-publish.lock')), false, 'the lock is let go');
  } finally { fs.rmSync(outDir, { recursive: true, force: true }); }
});

test('node staging: a publication lock left by a download proven gone does not block the next one', async () => {
  const { ownerStamp } = require('../../../../../../plugins/model-apps/scripts/host/process-owner.js');
  const owner = { probe: () => 'gone' };
  const { outDir, host, done } = nodeHost({ leaseDeps: { attempts: 1, owner } });
  try {
    fs.writeFileSync(path.join(outDir, '.download-publish.lock'), JSON.stringify({ ...ownerStamp({ ...owner, pid: process.pid + 1 }), rnd: 'x' }));
    const session = await host.port.open({ purpose: 'download' });
    await session.write('app-spec.json', bytesOf(specText('new')));
    assert.deepEqual(await session.commit(), { kind: 'published', baseline: 'written' });
    assert.equal(fs.existsSync(path.join(outDir, '.download-publish.lock')), false);
  } finally { done(); }
});

test('node staging: a download removes the staging folders a stopped download left, and only those', () => {
  const { removeStalePageStages } = require('../../../../../../plugins/model-apps/scripts/host/node/page-tree-swap.js');
  const outDir = tempApp();
  const elsewhere = tempApp();
  try {
    // 101 stopped (gone), 202 still staging (alive), 303 cannot be checked (unknown); the folder of this process and names of another
    // shape are never candidates; a junction named as a gone download's stage is not followed and stays. 606 is gone too, but its
    // folder was modified one second less than a day before the clock's reading, so it may be another machine's download into a shared
    // folder: it stays. The day is measured on the clock handed in, against each folder's last-modified time.
    const states = { 101: 'gone', 202: 'alive', 303: 'unknown', 404: 'gone', 606: 'gone' };
    const asked = [];
    const probe = (pid) => { asked.push(pid); return states[pid]; };
    const names = ['.download-pages.101.0a1b2c3d.tmp', '.download-pages.202.0a1b2c3d.tmp', '.download-pages.303.0a1b2c3d.tmp',
      '.download-pages.505.0a1b2c3d.tmp', '.download-pages.101.0A1B2C3E.tmp', '.download-pages.101.tmp', '.pages-replace.101.0a1b2c3d.tmp', 'pages',
      '.download-pages.606.0a1b2c3d.tmp'];
    for (const name of names) {
      fs.mkdirSync(path.join(outDir, name, 'pages', 'p1'), { recursive: true });
      fs.writeFileSync(path.join(outDir, name, 'pages', 'p1', 'page.tsx'), 'x');
    }
    const DAY_MS = 24 * 60 * 60 * 1000;
    const modified = 1_700_000_000;
    for (const name of names) fs.utimesSync(path.join(outDir, name), modified, name.includes('.606.') ? modified + 1 : modified);
    const clock = { now: () => modified * 1000 + DAY_MS };
    fs.writeFileSync(path.join(elsewhere, 'keep.txt'), 'kept');
    fs.symlinkSync(elsewhere, path.join(outDir, '.download-pages.404.0a1b2c3d.tmp'), 'junction');
    assert.deepEqual(removeStalePageStages(outDir, { probe, clock, pid: 505 }), ['.download-pages.101.0a1b2c3d.tmp']);
    assert.deepEqual(fs.readdirSync(outDir).sort(), [...names.slice(1), '.download-pages.404.0a1b2c3d.tmp'].sort());
    assert.deepEqual(asked.sort(), [101, 202, 303, 404, 606], 'the pid of this process, and names of another shape, are not asked about');
    assert.equal(fs.readFileSync(path.join(elsewhere, 'keep.txt'), 'utf8'), 'kept', 'nothing is removed through a link');
    assert.deepEqual(removeStalePageStages(outDir, { probe, clock: { now: () => modified * 1000 + DAY_MS + 1000 }, pid: 505 }), ['.download-pages.606.0a1b2c3d.tmp'], 'a day after its last change, it goes too');
    assert.deepEqual(removeStalePageStages(path.join(outDir, 'missing'), { probe, clock }), [], 'a folder that is not there has nothing to remove');
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.rmSync(elsewhere, { recursive: true, force: true });
  }
});