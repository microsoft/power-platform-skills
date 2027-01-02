'use strict'; // @test area=hosts layer=unit kind=behaviour
// The Node sources adapter (scripts/host/node/sources.js): the sources conformance cases on a real folder under both spelling
// policies, then what the conformance cases cannot reach — the volume's own spellings, links and junctions, hard links, entries
// swapped between their listing and their open, long paths, the folder bounds. Every folder these tests make is under one
// mkdtemp folder of their own, removed at the end.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { registerSourcesConformance, SOURCE_FILES } = require('../../../engine/tests/port-conformance/sources.js');
const { checkSourceSnapshot } = require('../../../../../../plugins/model-apps/engine/ports/sources.js');
const { createNodeSources } = require('../../../../../../plugins/model-apps/scripts/host/node/sources.js');

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'node-sources-'));
test.after(() => { fs.rmSync(BASE, { recursive: true, force: true }); });

// A folder whose names are compared exactly, so two spellings of one name can be staged: Linux folders are; a Windows folder is
// made so with fsutil (no administrator needed; folders made in it inherit it); a macOS volume folds by default.
function caseSensitiveFolder() {
  const dir = path.join(BASE, 'exact');
  fs.mkdirSync(dir);
  if (process.platform === 'win32') {
    const made = spawnSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', dir, 'enable'], { encoding: 'utf8', windowsHide: true });
    if (made.status !== 0) return { dir, exact: false };
  }
  fs.writeFileSync(path.join(dir, 'probe'), 'a');
  const exact = !fs.existsSync(path.join(dir, 'PROBE'));
  fs.rmSync(path.join(dir, 'probe'));
  return { dir, exact };
}
const EXACT = caseSensitiveFolder();
const FOLDING = path.join(BASE, 'folding');
fs.mkdirSync(FOLDING);
const folds = !fs.existsSync(path.join(FOLDING, 'probe')) && (() => {
  fs.writeFileSync(path.join(FOLDING, 'probe'), 'a');
  const answer = fs.existsSync(path.join(FOLDING, 'PROBE'));
  fs.rmSync(path.join(FOLDING, 'probe'));
  return answer;
})();

const at = (dir, logical) => path.join(dir, ...logical.split('/'));
function write(dir, logical, text) {
  const file = at(dir, logical);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function folderOf(parent, files = SOURCE_FILES) {
  const dir = fs.mkdtempSync(path.join(parent, 'src-'));
  for (const [logical, text] of Object.entries(files)) write(dir, logical, text);
  return dir;
}
// The errno code a planted problem or a failed listing is made with, through the adapter's fault seam: a real denial is shown
// apart (below), since a test cannot take a Windows user's own read permission away portably.
const CODES = { denied: 'EACCES', 'not-a-file': 'ENOTDIR', unsafe: 'ELOOP' };
const LIMITS = Object.freeze({ maxFiles: 8, maxBytes: 64, maxTotalBytes: 100 });

for (const spellings of ['local', 'strict']) {
  registerSourcesConformance(`node sources (${spellings} spellings)`, async () => {
    const dir = folderOf(EXACT.dir);
    const faults = new Map();
    const adapter = createNodeSources({ root: dir, profile: 'local', spellings, limits: LIMITS, deps: { fault: (op, logical) => faults.get(`${op}:${logical}`) } });
    return {
      port: adapter.port,
      change: (logical, text) => (text === null ? fs.rmSync(at(dir, logical), { force: true }) : write(dir, logical, text)),
      plant: (logical, kind) => { write(dir, logical, ''); faults.set(`open:${logical}`, CODES[kind]); },
      failListing: (prefix, kind) => { faults.set(`list:${prefix}`, CODES[kind]); },
      visits: () => adapter.state().visited,
      limits: LIMITS,
      stagesAliases: EXACT.exact,
      namesOnlyByListing: true,
      finish: async ({ misuse }) => {
        assert.equal(adapter.state().refused, misuse, 'requests refused as misuse');
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  });
}

// ---- the adapter itself ----------------------------------------------------------------------------------------------------
const OUTSIDE = path.join(BASE, 'outside');
fs.mkdirSync(OUTSIDE);
const SECRET = 'SECRET-OUTSIDE-THE-ROOT';
for (const name of ['home.tsx', 'about.tsx', 'util.ts', 'app.json']) fs.writeFileSync(path.join(OUTSIDE, name), SECRET);
// A link to a folder that a test can make without administrator rights: a junction on Windows, a symbolic link elsewhere.
const linkFolder = (target, link) => fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
const local = (dir, options = {}) => createNodeSources({ root: dir, profile: 'local', ...options });
const take = async (adapter, request) => {
  const snapshot = await adapter.port.snapshot(request);
  assert.deepEqual(checkSourceSnapshot(snapshot, { form: 'files' }), []);
  return snapshot;
};
// Every path the snapshot answers for, as { path: text | { problem } } — and never a byte from outside the root.
function view(snapshot) {
  const out = {};
  for (const file of snapshot.files) {
    const text = Buffer.from(file.bytes).toString('utf8');
    assert.ok(!text.includes(SECRET), `${file.path} holds bytes from outside the root`);
    out[file.path] = text;
  }
  for (const { path: p, prefix, kind } of snapshot.problems) out[p === undefined ? prefix : p] = { problem: kind };
  return out;
}
const fresh = (files) => folderOf(BASE, files);
// A case that cannot run here is skipped visibly, with its reason. Under CI on Linux a case marked `linux` must run: a skip there
// would hide the one platform that shows it.
function cannot(t, reason, { linux = false } = {}) {
  if (linux && process.env.CI && process.platform === 'linux') assert.fail(`required under CI on Linux, but: ${reason}`);
  t.skip(reason);
}

test('node sources: what it declares — the form, its spellings, never hosting — and the hosting profile refused on every platform', () => {
  const dir = fresh();
  const made = local(dir);
  assert.equal(made.port.form, 'files');
  assert.equal(made.description.spellings, 'local');
  assert.equal(made.description.hosting, false);
  assert.equal(local(dir, { spellings: 'strict' }).description.spellings, 'strict');
  // The options are checked first, then the profile is refused whatever this platform's confinement is.
  assert.throws(() => createNodeSources({ root: dir, profile: 'hosting', spellings: 'local' }), TypeError);
  assert.throws(() => createNodeSources({ root: dir, profile: 'hosting' }), /hosting profile .* refused/);
  assert.throws(() => local('relative/folder'), TypeError);
  assert.throws(() => local(dir, { limits: { maxFiles: -1 } }), TypeError);
});

test('node sources (Linux): folders and files are opened through their parent\'s descriptor — declared as descriptors, not as hosting', (t) => {
  if (process.platform !== 'linux') { cannot(t, `descriptor-relative opens through /proc are Linux only; this is ${process.platform}`); return; }
  const made = local(fresh());
  if (made.description.confinement !== 'descriptors') { cannot(t, '/proc/self/fd does not resolve a folder\'s descriptor here', { linux: true }); return; }
  assert.equal(made.description.hosting, false);
});

test('node sources (Windows and macOS): each open is reached by its full path and checked from the root down — declared as checked', (t) => {
  if (process.platform === 'linux') { cannot(t, 'Linux opens through descriptors (the case above)'); return; }
  assert.equal(local(fresh()).description.confinement, 'checked');
});

test('node sources: the root is anchored when the adapter is made — a folder replaced or a link moved afterwards is refused, nothing read', async () => {
  const dir = fresh();
  const adapter = local(dir);
  await take(adapter, { include: ['lib/util.ts'], prefixes: [] });
  fs.renameSync(dir, `${dir}-moved`);
  fs.mkdirSync(dir);
  write(dir, 'lib/util.ts', SECRET);
  await assert.rejects(adapter.port.snapshot({ include: ['lib/util.ts'], prefixes: [] }), { code: 'root-changed' });
  // Reached through a link: the link's target is the root; the link moved to another folder is refused.
  const link = path.join(BASE, `link-${path.basename(dir)}`);
  linkFolder(`${dir}-moved`, link);
  const linked = local(link);
  assert.deepEqual(view(await take(linked, { include: ['lib/util.ts'], prefixes: [] })), { 'lib/util.ts': SOURCE_FILES['lib/util.ts'] });
  fs.rmSync(link, { recursive: false, force: true });
  linkFolder(dir, link);
  await assert.rejects(linked.port.snapshot({ include: ['lib/util.ts'], prefixes: [] }), { code: 'root-changed' });
});

test('node sources: on a folding volume a wrong letter case is answered under the local spellings, unsafe under strict; a prefix is matched exactly', async (t) => {
  if (!folds) { t.skip('this volume compares names exactly'); return; }
  const dir = folderOf(FOLDING);
  const request = { spec: 'APP.json', include: ['Lib/Util.ts'], prefixes: [] };
  assert.deepEqual(view(await take(local(dir), request)), { 'APP.json': SOURCE_FILES['app.json'], 'Lib/Util.ts': SOURCE_FILES['lib/util.ts'] });
  assert.deepEqual(view(await take(local(dir, { spellings: 'strict' }), request)), { 'APP.json': { problem: 'unsafe' }, 'Lib/Util.ts': { problem: 'unsafe' } });
  assert.deepEqual(view(await take(local(dir), { include: [], prefixes: ['PAGES/'] })), { 'PAGES/': { problem: 'unsafe' } });
  // The same entry named again under another spelling, through a prefix that also captures it: one name would be in the capture
  // twice, so neither the include nor the prefix is answered as if it were the only one.
  assert.deepEqual(view(await take(local(dir), { include: ['LIB/util.ts'], prefixes: ['lib/'] })), { 'LIB/util.ts': { problem: 'unsafe' }, 'lib/': { problem: 'unsafe' } });
  // A spelling whose real entry is the host's own folder is outside every namespace, whatever the volume answers.
  write(dir, '.maker-workspace/apply-snapshot.json', SECRET);
  await assert.rejects(local(dir).port.snapshot({ include: ['.Maker-Workspace/apply-snapshot.json'], prefixes: [] }), TypeError);
});

// The 8.3 short name the volume gives `name` in `dir`, when it gives one (`dir /x` lists it).
function shortName(dir, name) {
  if (process.platform !== 'win32') return null;
  const listed = spawnSync('cmd.exe', ['/d', '/c', 'dir', '/x', '/a', dir], { encoding: 'utf8', windowsHide: true });
  for (const line of (listed.stdout || '').split(/\r?\n/)) {
    const cells = line.trim().split(/\s+/);
    if (line.trimEnd().endsWith(` ${name}`) && cells.length >= 5) {
      const short = cells[cells.length - 2];
      if (short.includes('~') && short !== name) return short;
    }
  }
  return null;
}

test('node sources: a short 8.3 name resolves to its entry under the local spellings (one entry, by identity) and is unsafe under strict', async (t) => {
  const dir = fresh({ 'app.json': '{}', 'long-folder-name/component-file.tsx': 'export const c = 1;\n' });
  write(dir, '.maker-workspace/apply-snapshot.json', SECRET);
  const folder = shortName(dir, 'long-folder-name');
  const reserved = shortName(dir, '.maker-workspace');
  if (!folder) { t.skip('the volume gives no short names'); return; }
  const file = shortName(path.join(dir, 'long-folder-name'), 'component-file.tsx') || 'component-file.tsx';
  const named = `${folder}/${file}`;
  assert.deepEqual(view(await take(local(dir), { include: [named], prefixes: [] })), { [named]: 'export const c = 1;\n' });
  assert.deepEqual(view(await take(local(dir, { spellings: 'strict' }), { include: [named], prefixes: [] })), { [named]: { problem: 'unsafe' } });
  // Captured by the root as well: the include is unsafe, and the listing keeps the entry under its own name.
  assert.deepEqual(view(await take(local(dir), { include: [named], prefixes: [''] })), {
    [named]: { problem: 'unsafe' }, 'app.json': '{}', 'long-folder-name/component-file.tsx': 'export const c = 1;\n',
  });
  if (reserved) assert.deepEqual(view(await take(local(dir), { include: [`${reserved}/apply-snapshot.json`], prefixes: [] })), { [`${reserved}/apply-snapshot.json`]: { problem: 'unsafe' } });
});

test('node sources: a link or a junction to a folder under the root is unsafe, listed or named, and nothing behind it is read', async () => {
  const dir = fresh();
  linkFolder(OUTSIDE, path.join(dir, 'pages', 'linked'));
  assert.deepEqual(view(await take(local(dir), { include: ['pages/linked/home.tsx'], prefixes: [] })), { 'pages/linked/home.tsx': { problem: 'unsafe' } });
  assert.deepEqual(view(await take(local(dir), { include: [], prefixes: ['pages/'] })), {
    'pages/about.tsx': SOURCE_FILES['pages/about.tsx'], 'pages/home.tsx': SOURCE_FILES['pages/home.tsx'], 'pages/linked': { problem: 'unsafe' },
  });
  // Both at once would answer 'pages/linked' as an entry and as a folder of another: not one path set, so the prefix fails.
  assert.deepEqual(view(await take(local(dir), { include: ['pages/linked/home.tsx'], prefixes: ['pages/'] })), {
    'pages/linked/home.tsx': { problem: 'unsafe' }, 'pages/': { problem: 'unsafe' },
  });
});

test('node sources: a symbolic link to a file outside the root is unsafe, listed or named', async (t) => {
  const dir = fresh();
  try {
    fs.symlinkSync(path.join(OUTSIDE, 'util.ts'), path.join(dir, 'lib', 'leak.ts'), 'file');
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    cannot(t, 'a file symbolic link needs a privilege (or developer mode) this account lacks', { linux: true });
    return;
  }
  assert.deepEqual(view(await take(local(dir), { include: ['lib/leak.ts'], prefixes: ['lib/'] })), {
    'lib/leak.ts': { problem: 'unsafe' }, 'lib/util.ts': SOURCE_FILES['lib/util.ts'],
  });
});

test('node sources: a file with a second link (perhaps outside the root) is unsafe, listed or named', async () => {
  const dir = fresh();
  const outside = path.join(OUTSIDE, `hard-${path.basename(dir)}.ts`);
  fs.writeFileSync(outside, SECRET);
  fs.linkSync(outside, path.join(dir, 'lib', 'hard.ts'));
  assert.deepEqual(view(await take(local(dir), { include: ['lib/hard.ts'], prefixes: [] })), { 'lib/hard.ts': { problem: 'unsafe' } });
  assert.deepEqual(view(await take(local(dir), { include: [], prefixes: ['lib/'] })), { 'lib/hard.ts': { problem: 'unsafe' }, 'lib/util.ts': SOURCE_FILES['lib/util.ts'] });
});

// Swap the folder `pages` for a link to OUTSIDE (which holds the same file names), and back.
const swapOut = (dir) => { fs.renameSync(path.join(dir, 'pages'), path.join(dir, 'pages-real')); linkFolder(OUTSIDE, path.join(dir, 'pages')); };
const swapBack = (dir) => { fs.unlinkSync(path.join(dir, 'pages')); fs.renameSync(path.join(dir, 'pages-real'), path.join(dir, 'pages')); };
const SWAP_REQUESTS = [{ include: ['pages/home.tsx'], prefixes: [] }, { include: [], prefixes: ['pages/'] }, { include: [], prefixes: [''] }];
// What a capture answers for pages/home.tsx: its own entry, or the prefix that failed in its place.
const homeOf = (answer) => answer['pages/home.tsx'] || answer['pages/'] || answer[''];

test('node sources: an ancestor swapped for a link before a file\'s open — and swapped back before the checks after its read — is never read through', async () => {
  for (const [swapAt, backAt] of [['listed', null], ['open', null], ['listed', 'read'], ['open', 'read']]) {
    for (const request of SWAP_REQUESTS) {
      const dir = fresh();
      let state = 0;
      const deps = {
        between: (stage, logical) => {
          if (logical !== 'pages/home.tsx') return;
          if (stage === swapAt && state === 0) { swapOut(dir); state = 1; } else if (stage === backAt && state === 1) { swapBack(dir); state = 2; }
        },
      };
      const adapter = local(dir, { deps });
      const home = homeOf(view(await take(adapter, request)));
      const label = `swapped at ${swapAt}${backAt ? `, back at ${backAt}` : ''}: ${JSON.stringify(request)}`;
      assert.notEqual(state, 0, label);
      if (adapter.description.confinement === 'descriptors') {
        // Opens are made through the folder's own descriptor, taken before the swap: the file read is the one under the root.
        assert.ok(home === SOURCE_FILES['pages/home.tsx'] || home.problem === 'unsafe', label);
      } else {
        assert.deepEqual(home, { problem: 'unsafe' }, label);
      }
    }
  }
});

// A time well before the test, given to a file so a rewrite now gives it another modification time even on a volume whose clock
// ticks coarsely (the listing's and the open's observations are compared, not the bytes).
const PAST = new Date(Date.now() - 3600 * 1000);
test('node sources: a file replaced, grown or rewritten in place at the same size between its listing and the checks after its read is unsafe', async () => {
  const cases = {
    // Moved out of the root, not removed: Node 20 on Windows removes a file the adapter holds open without POSIX semantics, so its
    // name stays taken until the close and the new file could not be made in its place.
    replaced: (file) => { fs.renameSync(file, path.join(fresh({}), 'home.tsx')); fs.writeFileSync(file, `${SOURCE_FILES['pages/home.tsx']}// another file\n`); },
    grown: (file) => fs.appendFileSync(file, '// more\n'),
    rewritten: (file) => fs.writeFileSync(file, SOURCE_FILES['pages/home.tsx'].replace('1', '9')),
  };
  for (const [name, act] of Object.entries(cases)) {
    for (const stage of ['listed', 'open', 'read']) {
      for (const request of [{ include: [], prefixes: ['pages/'] }, { include: ['pages/home.tsx'], prefixes: [] }]) {
        const dir = fresh();
        fs.utimesSync(at(dir, 'pages/home.tsx'), PAST, PAST);
        const deps = { between: (at1, logical) => { if (at1 === stage && logical === 'pages/home.tsx') act(at(dir, logical)); } };
        const home = homeOf(view(await take(local(dir, { deps }), request)));
        assert.deepEqual(home, { problem: 'unsafe' }, `${name} at ${stage}: ${JSON.stringify(request)}`);
      }
    }
  }
});

test('node sources: a named file rewritten at the same size after its read, before a prefix lists it, fails that prefix instead of reusing the old bytes', async () => {
  const dir = fresh();
  fs.utimesSync(at(dir, 'pages/home.tsx'), PAST, PAST);
  const deps = { between: (stage, logical) => { if (stage === 'listing' && logical === 'pages/') fs.writeFileSync(at(dir, 'pages/home.tsx'), SOURCE_FILES['pages/home.tsx'].replace('1', '9')); } };
  assert.deepEqual(view(await take(local(dir, { deps }), { include: ['pages/home.tsx'], prefixes: ['pages/'] })), {
    'pages/home.tsx': SOURCE_FILES['pages/home.tsx'], 'pages/': { problem: 'unsafe' },
  });
});

test('node sources: a name that begins with U+FEFF is that name — listed, named and read back exactly, never another entry', async () => {
  const dir = fresh();
  write(dir, 'pages/\uFEFFnote.txt', 'with a mark');
  const listed = view(await take(local(dir), { include: [], prefixes: ['pages/'] }));
  assert.deepEqual(listed, { 'pages/about.tsx': SOURCE_FILES['pages/about.tsx'], 'pages/home.tsx': SOURCE_FILES['pages/home.tsx'], 'pages/\uFEFFnote.txt': 'with a mark' });
  assert.deepEqual(view(await take(local(dir, { spellings: 'strict' }), { include: ['pages/\uFEFFnote.txt'], prefixes: [] })), { 'pages/\uFEFFnote.txt': 'with a mark' });
});

test('node sources: a listed entry that cannot be inspected is a path problem when the listing shows a file, and fails the covering prefix when it may be a folder', async () => {
  const dir = fresh({ ...SOURCE_FILES, 'pages/sub/deep.tsx': 'export const deep = 1;\n' });
  const faulted = (faults) => local(dir, { deps: { fault: (op, logical) => faults[`${op}:${logical}`] } });
  assert.deepEqual(view(await take(faulted({ 'inspect:pages/home.tsx': 'EACCES' }), { include: [], prefixes: ['pages/'] })), {
    'pages/about.tsx': SOURCE_FILES['pages/about.tsx'], 'pages/home.tsx': { problem: 'denied' }, 'pages/sub/deep.tsx': 'export const deep = 1;\n',
  });
  // Its descendants are unknown, so the listing of pages/ is not complete: the prefix fails, with the entry's kind.
  assert.deepEqual(view(await take(faulted({ 'inspect:pages/sub': 'EACCES' }), { include: [], prefixes: ['pages/'] })), { 'pages/': { problem: 'denied' } });
  assert.deepEqual(view(await take(faulted({ 'inspect:pages/sub': 'ENOENT' }), { include: [], prefixes: ['pages/'] })), { 'pages/': { problem: 'unsafe' } });
});

test('node sources: a folder on a named path\'s way that cannot be entered answers its own kind — denied is not reported as a change', async () => {
  const dir = fresh();
  const faulted = local(dir, { deps: { fault: (op, logical) => (op === 'enter' && logical === 'pages/' ? 'EACCES' : undefined) } });
  assert.deepEqual(view(await take(faulted, { include: ['pages/home.tsx', 'lib/util.ts'], prefixes: [] })), {
    'pages/home.tsx': { problem: 'denied' }, 'lib/util.ts': SOURCE_FILES['lib/util.ts'],
  });
  assert.deepEqual(view(await take(faulted, { include: [], prefixes: ['pages/'] })), { 'pages/': { problem: 'denied' } });
});

// The process that swaps `pages` for a link to OUTSIDE and back, until the file `stop` is there. Putting the folder back is tried until it is back: a name that is taken for a moment is free in the next.
// A state no attempt can leave is another matter, and it looked from outside like a process that had gone silent. So every attempt looks at `stop`, and a racer stopped there says what it met
// ("stuck ..."): a racer that says nothing at all is a process that does not run. One such state is no fault: the rename back answers an error although it was made, so the folder is there and every
// further attempt fails (`unlink` of a folder, and nothing left to rename). The folder is back then, so the racer goes on, and counts it. `before`: code run first, to make a fault.
const racerSource = (dir, stop, before = '') => `
    const fs = require('node:fs'); const path = require('node:path');
    const dir = ${JSON.stringify(dir)}, outside = ${JSON.stringify(OUTSIDE)}, stop = ${JSON.stringify(stop)};
    const pages = path.join(dir, 'pages'), real = path.join(dir, 'pages-real');
    const kind = process.platform === 'win32' ? 'junction' : 'dir';
    const what = (name) => { try { const at = fs.lstatSync(name); return at.isSymbolicLink() ? 'a link' : at.isDirectory() ? 'a folder' : 'a file'; } catch (e) { return e.code; } };
    let swaps = 0, answered = 0, stuck = '', ready = false;
    ${before}
    while (!stuck && !fs.existsSync(stop)) {
      try { fs.renameSync(pages, real); } catch { continue; }
      try { fs.symlinkSync(outside, pages, kind); swaps += 1; } catch {}
      for (let tries = 1; ; tries += 1) {
        try { try { fs.unlinkSync(pages); } catch (e) { if (e.code !== 'ENOENT') throw e; } fs.renameSync(real, pages); break; } catch (e) {
          if (what(pages) === 'a folder' && what(real) === 'ENOENT') { answered += 1; break; }
          if (fs.existsSync(stop)) { stuck = 'after ' + tries + ' tries to put the folder back: ' + e.syscall + ' answers ' + e.code + ', pages is ' + what(pages) + ', pages-real is ' + what(real); break; }
        }
      }
      if (swaps && !ready) { ready = true; process.stdout.write('ready\\n'); }
    }
    if (stuck) process.stdout.write('stuck ' + stuck + '\\n');
    process.stdout.write('swaps ' + swaps + (answered ? ', put back ' + answered + ' times by a rename that answered an error' : '') + '\\n');
  `;
const racing = () => { const dir = fresh(); return [dir, path.join(BASE, `stop-${path.basename(dir)}`)]; };
const startRacer = (dir, stop, before) => {
  const racer = spawn(process.execPath, ['-e', racerSource(dir, stop, before)], { stdio: ['ignore', 'pipe', 'inherit'] });
  let said = '';
  const heard = new Set();
  const notify = () => { for (const wait of heard) wait(); };
  racer.stdout.on('data', (chunk) => { said += chunk; notify(); });
  let outcome;
  let error;
  racer.once('error', (err) => { error = err; });
  // 'exit' can precede the final bytes on stdout. The diagnostic (and the swap count) need the drained pipe.
  const closed = new Promise((resolve) => racer.once('close', (code, signal) => {
    outcome = error ? { code, signal, error: error.message } : { code, signal };
    notify();
    resolve(outcome);
  }));
  // Waits, at most `ms`, until the racer has said `what`.
  const until = (what, ms) => new Promise((resolve) => {
    const finish = () => { clearTimeout(timer); heard.delete(check); resolve(said.includes(what)); };
    const check = () => { if (outcome || said.includes(what)) finish(); };
    const timer = setTimeout(finish, ms);
    heard.add(check);
    check();
  });
  // Tells the racer to stop. Bounded: one that does not is killed, and the case fails rather than hang. Answers how it ended, null when it was killed, and what it had said.
  const halt = async () => {
    fs.writeFileSync(stop, '');
    let deadline;
    try {
      const ended = await Promise.race([closed, new Promise((resolve) => { deadline = setTimeout(() => resolve(null), 20000); })]);
      if (!ended) { racer.kill('SIGKILL'); await closed; }
      return { ended, said };
    } finally {
      clearTimeout(deadline);
    }
  };
  return { until, halt };
};

test('node sources: a real process swapping a folder for a link to outside the root, in a loop, never gets a byte from outside into a capture', async (t) => {
  const [dir, stop] = racing();
  const { until, halt } = startRacer(dir, stop);
  let read = 0;
  let unsafe = 0;
  let ended;
  let said;
  let sawLink = false;
  try {
    // The captures start only once the racer is swapping, so a late start cannot pass for a race that was lost.
    assert.ok(await until('ready', 20000), 'the racer swapped the folder once within 20 s');
    const adapter = local(dir);
    const started = Date.now();
    while (Date.now() - started < 1500) {
      for (const request of SWAP_REQUESTS) {
        const home = homeOf(view(await take(adapter, request)));
        if (home === SOURCE_FILES['pages/home.tsx']) read += 1; else unsafe += 1;
      }
      await new Promise((resolve) => { setImmediate(resolve); });
    }
    // Seen from here on the disk, not taken from the racer's own count: the folder really is a link at times while it runs.
    for (const end = Date.now() + 5000; !sawLink && Date.now() < end;) {
      try { sawLink = fs.lstatSync(path.join(dir, 'pages')).isSymbolicLink(); } catch { /* between its renames */ }
    }
  } finally {
    ({ ended, said } = await halt());
  }
  assert.ok(ended, `the racer did not close within 20 s of being told to stop; output: ${JSON.stringify(said)}`);
  assert.doesNotMatch(said, /^stuck/m, 'the racer could always put the folder back');
  assert.deepEqual(ended, { code: 0, signal: null });
  const swaps = Number((said.match(/swaps (\d+)/) || [])[1]);
  t.diagnostic(`swaps: ${said.match(/swaps (.*)/)[1]}; pages/home.tsx read ${read} times, refused or missing ${unsafe} times`);
  // Ready was said at the first swap; more than one means it went on swapping while the captures ran.
  assert.ok(swaps > 1, `the racer swapped the folder during the captures (${swaps} swaps)`);
  assert.ok(read + unsafe > 0, 'captures ran against it');
  assert.ok(sawLink, 'the folder was seen as a link while the racer ran');
});

test('the racer reports readiness once even if later links cannot be made', async () => {
  const { until, halt } = startRacer(...racing(), `const link = fs.symlinkSync; let links = 0;
    fs.symlinkSync = (...args) => { if (++links === 1) return link(...args);
      if (links === 3) process.stdout.write('refused twice\\n');
      throw Object.assign(new Error('link refused'), { code: 'EPERM' }); };`);
  let result;
  try { assert.ok(await until('refused twice', 20000)); } finally { result = await halt(); }
  assert.deepEqual(result.ended, { code: 0, signal: null });
  assert.match(result.said, /^ready\nrefused twice\nswaps 1\n$/);
});

// Off (the racer going on once the folder is back, or its look at the stop file while it is not): the first never stops, and the second is killed after 20 s with nothing said.
test('the racer of the case above goes on after a rename that was made and answered an error, and one that cannot put the folder back says so and stops', async () => {
  // The third time the folder is put back goes wrong; the racer says so, and says when it has put it back twice more.
  const faulty = (body) => `const rename = fs.renameSync; let backs = 0;
    fs.renameSync = (from, to) => { if (from !== real) return rename(from, to); backs += 1; if (backs === 5) process.stdout.write('went on\\n'); if (backs !== 3) return rename(from, to); process.stdout.write('met\\n'); ${body} };`;
  const madeAndRefused = startRacer(...racing(), faulty("rename(from, to); throw Object.assign(new Error('made'), { code: 'EINTR', syscall: 'rename' });"));
  let on;
  try { assert.ok(await madeAndRefused.until('went on', 20000)); } finally { on = await madeAndRefused.halt(); }
  assert.deepEqual(on.ended, { code: 0, signal: null });
  assert.match(on.said, /^ready\nmet\nwent on\nswaps \d+, put back 1 times by a rename that answered an error\n$/);
  const gone = startRacer(...racing(), faulty('fs.rmSync(real, { recursive: true }); backs = 9; return rename(from, to);'));
  let left;
  try { assert.ok(await gone.until('met', 20000)); } finally { left = await gone.halt(); }
  assert.deepEqual(left.ended, { code: 0, signal: null });
  assert.match(left.said, /^ready\nmet\nstuck after \d+ tries to put the folder back: rename answers ENOENT, pages is ENOENT, pages-real is ENOENT\nswaps 3\n$/);
});

test('node sources: paths longer than 260 characters are captured, and a read-only file is read', async () => {
  const deep = Array.from({ length: 12 }, (_, i) => `folder-with-a-long-name-${i}`).join('/');
  const dir = fresh({ 'app.json': '{}', [`${deep}/leaf.ts`]: 'export const leaf = 1;\n', 'lib/ro.ts': 'export const ro = 1;\n' });
  assert.ok(at(dir, `${deep}/leaf.ts`).length > 300);
  fs.chmodSync(at(dir, 'lib/ro.ts'), 0o444);
  try {
    assert.deepEqual(view(await take(local(dir), { include: [`${deep}/leaf.ts`, 'lib/ro.ts'], prefixes: [''] })), {
      'app.json': '{}', [`${deep}/leaf.ts`]: 'export const leaf = 1;\n', 'lib/ro.ts': 'export const ro = 1;\n',
    });
  } finally {
    fs.chmodSync(at(dir, 'lib/ro.ts'), 0o644);
  }
});

// Take this account's read permission on `target` away, by ACL on Windows and by mode elsewhere; null when it cannot be done.
function denyRead(target) {
  if (process.platform === 'win32') {
    const who = spawnSync('whoami.exe', [], { encoding: 'utf8', windowsHide: true }).stdout.trim();
    if (!who) return null;
    const denied = spawnSync('icacls.exe', [target, '/deny', `${who}:(R)`], { encoding: 'utf8', windowsHide: true });
    if (denied.status !== 0) return null;
    return stopped(target, () => spawnSync('icacls.exe', [target, '/remove:d', who], { windowsHide: true }));
  }
  if (typeof process.getuid === 'function' && process.getuid() === 0) return null;
  const mode = fs.statSync(target).mode;
  fs.chmodSync(target, fs.statSync(target).isDirectory() ? 0o311 : 0o000);
  return stopped(target, () => fs.chmodSync(target, mode));
}

// `undo` when a read of `target` is now refused, and null (the denial undone) when it is not. A denying ACE does not stop every
// account: Node opens a file with backup semantics (libuv's fs__open), which a token with the backup privilege reads past, and a
// hosted Windows runner's administrator read the denied file. With nothing the account cannot read, the test has no premise.
function stopped(target, undo) {
  try {
    if (fs.statSync(target).isDirectory()) fs.readdirSync(target); else fs.readFileSync(target);
  } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') return undo;
    undo();
    throw e;
  }
  undo();
  return null;
}

test('node sources: a file the account cannot read is denied, and a folder it cannot list fails the prefix that covers it', async (t) => {
  const dir = fresh();
  const undoFile = denyRead(at(dir, 'pages/home.tsx'));
  const cannot = 'this account cannot be denied a read (it is the superuser, or reads past a denying ACE)';
  if (!undoFile) { t.skip(cannot); return; }
  try {
    assert.deepEqual(view(await take(local(dir), { include: ['lib/util.ts'], prefixes: ['pages/'] })), {
      'lib/util.ts': SOURCE_FILES['lib/util.ts'], 'pages/about.tsx': SOURCE_FILES['pages/about.tsx'], 'pages/home.tsx': { problem: 'denied' },
    });
  } finally { undoFile(); }
  const undoFolder = denyRead(at(dir, 'pages'));
  if (!undoFolder) { t.skip(cannot); return; }
  try {
    const answer = view(await take(local(dir), { include: ['lib/util.ts'], prefixes: ['pages/', 'lib/'] }));
    assert.deepEqual(answer['pages/'], { problem: 'denied' });
    assert.equal(answer['lib/util.ts'], SOURCE_FILES['lib/util.ts']);
  } finally { undoFolder(); }
});

test('node sources: the folder bounds — too many folders, or a folder too large to look through for a named path, refuse the capture whole', async () => {
  const dir = fresh({ 'app.json': '{}' });
  for (let i = 0; i < 6; i += 1) fs.mkdirSync(at(dir, `empty/${i}`), { recursive: true });
  await assert.rejects(local(dir, { limits: { maxFolders: 4 } }).port.snapshot({ include: [], prefixes: [''] }), { code: 'too-large', bound: 'maxFolders' });
  for (let i = 0; i < 6; i += 1) write(dir, `wide/${i}.ts`, 'w');
  await assert.rejects(local(dir, { limits: { maxScan: 4 } }).port.snapshot({ include: ['wide/1.ts'], prefixes: [] }), { code: 'too-large', bound: 'maxScan' });
  assert.deepEqual(view(await take(local(dir, { limits: { maxScan: 6 } }), { include: ['wide/1.ts'], prefixes: [] })), { 'wide/1.ts': 'w' });
});

test('node sources: the bounds are charged before the work — a named path over the count bound is never opened', async () => {
  const seen = [];
  const deps = { between: (stage, logical) => { seen.push(`${stage}:${logical}`); } };
  await assert.rejects(local(fresh(), { limits: { maxFiles: 0 }, deps }).port.snapshot({ include: ['lib/util.ts'], prefixes: [] }), { code: 'too-large' });
  assert.deepEqual(seen, []);
});

// Two prefixes, each failing late: its files are listed and read, then a folder under it cannot be listed.
const LATE = { 'a/1.ts': 'x'.repeat(30), 'a/2.ts': 'x'.repeat(30), 'a/3.ts': 'x'.repeat(30), 'a/z/x.ts': 'x', 'b/1.ts': 'x'.repeat(30), 'b/2.ts': 'x'.repeat(30), 'b/3.ts': 'x'.repeat(30), 'b/z/x.ts': 'x' };
test('node sources: the work of a failed prefix stays charged — consecutive late failures cannot pass a bound piecemeal', async () => {
  const dir = fresh(LATE);
  const request = { include: [], prefixes: ['a/', 'b/'] };
  const faults = { 'list:a/z/': 'EACCES', 'list:b/z/': 'EACCES' };
  const make = (limits) => local(dir, { limits, deps: { fault: (op, logical) => faults[`${op}:${logical}`] } });
  const failed = { 'a/': { problem: 'denied' }, 'b/': { problem: 'denied' } };
  // Entries read from listings: the root's two (looked through to find a/ and b/), then four in each prefix.
  const fits = make({ maxVisits: 10 });
  assert.deepEqual(view(await take(fits, request)), failed);
  assert.deepEqual({ visited: fits.state().visited, looked: fits.state().looked }, { visited: 8, looked: 2 });
  await assert.rejects(make({ maxVisits: 9 }).port.snapshot(request), { code: 'too-large' });
  // Folders listed: the root, a/, a/z/, b/, b/z/.
  assert.deepEqual(view(await take(make({ maxFolders: 5 }), request)), failed);
  await assert.rejects(make({ maxFolders: 4 }).port.snapshot(request), { code: 'too-large' });
  // Bytes read: 90 in each prefix, none of them answered.
  assert.deepEqual(view(await take(make({ maxReadBytes: 180 }), request)), failed);
  await assert.rejects(make({ maxReadBytes: 179 }).port.snapshot(request), { code: 'too-large' });
});

test('node sources: the folders a named path is looked up through are work charged too', async () => {
  const dir = fresh({ 'app.json': '{}' });
  for (let i = 0; i < 6; i += 1) write(dir, `wide/${i}.ts`, 'w');
  const request = { include: ['wide/1.ts'], prefixes: [] };
  // The root's two entries, then wide/'s six.
  assert.deepEqual(view(await take(local(dir, { limits: { maxVisits: 8 } }), request)), { 'wide/1.ts': 'w' });
  await assert.rejects(local(dir, { limits: { maxVisits: 7 } }).port.snapshot(request), { code: 'too-large' });
});

// Every bound against one tree, each alone (the others far off): exactly at it the capture is whole; one over — at the first, a
// middle or the last charge of the sequence, or only once a second prefix adds to what a first one spent — the capture is refused
// whole, naming the bound, and nothing of it is answered. Root: f/ and g/; f/: three files; g/: two files and y/; g/y/: one file;
// every file three bytes.
const BOUND_TREE = { 'f/1.ts': 'aaa', 'f/2.ts': 'bbb', 'f/3.ts': 'ccc', 'g/1.ts': 'ddd', 'g/2.ts': 'eee', 'g/y/1.ts': 'fff' };
const FAR = Object.freeze({ maxFiles: 1000, maxBytes: 1000, maxTotalBytes: 100000, maxFolders: 1000, maxScan: 1000, maxVisits: 100000, maxReadBytes: 100000 });
const NAMED_F = { include: ['f/1.ts', 'f/2.ts', 'f/3.ts'], prefixes: [] };
const PREFIX_F = { include: [], prefixes: ['f/'] };
// [bound, sequence, request, limits]: `at` is the bound's exact use; `first`, `middle`, `last` one under the use up to that charge;
// `spread` one under the use of all the prefixes together, each of which alone stays within it.
const BOUND_ROWS = [
  // Bytes read, charged just before each read: 3 + 3 + 3.
  ['maxReadBytes', 'named', NAMED_F, { at: 9, first: 2, middle: 5, last: 8 }],
  ['maxReadBytes', 'one prefix', PREFIX_F, { at: 9, first: 2, middle: 5, last: 8 }],
  ['maxReadBytes', 'two prefixes', { include: [], prefixes: ['f/', 'g/'] }, { at: 18, spread: 17 }],
  // Answered entries: one per named path (before it is looked up), one per listed file.
  ['maxFiles', 'named', NAMED_F, { at: 3, first: 0, middle: 1, last: 2 }],
  ['maxFiles', 'one prefix', PREFIX_F, { at: 3, first: 0, middle: 1, last: 2 }],
  ['maxFiles', 'two prefixes', { include: [], prefixes: ['f/', 'g/'] }, { at: 6, spread: 5 }],
  // Entries read from folders: the root's two (looked through once, the look reused), then f/'s three — looked through for the
  // named paths, walked for the prefix; g/'s three and g/y/'s one walked for the second prefix.
  ['maxVisits', 'named', NAMED_F, { at: 5, first: 0, middle: 2, last: 4 }],
  ['maxVisits', 'one prefix', PREFIX_F, { at: 5, first: 0, middle: 2, last: 4 }],
  ['maxVisits', 'two prefixes', { include: [], prefixes: ['f/', 'g/'] }, { at: 9, spread: 8 }],
  // Names one look holds: the root's two, then f/'s three (a named path) or g/'s three (the way down to a prefix g/y/); a prefix
  // walk is bounded by the others, not by this one.
  ['maxScan', 'named', { include: ['f/2.ts'], prefixes: [] }, { at: 3, first: 0, middle: 1, last: 2 }],
  ['maxScan', 'one prefix', { include: [], prefixes: ['g/y/'] }, { at: 3, first: 0, middle: 1, last: 2 }],
  ['maxScan', 'two prefixes', { include: [], prefixes: ['f/', 'g/y/'] }, { at: 3, spread: 2 }],
];
test('node sources: every bound, exactly at it and one over anywhere in the sequence — over refuses the whole capture, naming the bound, and answers nothing', async () => {
  const dir = fresh(BOUND_TREE);
  const make = (bound, limit) => local(dir, { limits: { ...FAR, [bound]: limit } });
  const refused = (bound) => (e) => e && e.code === 'too-large' && e.bound === bound;
  for (const [bound, sequence, request, limits] of BOUND_ROWS) {
    const label = `${bound}, ${sequence}`;
    const whole = make(bound, limits.at);
    const answer = view(await take(whole, request));
    assert.ok(Object.values(answer).every((value) => typeof value === 'string'), `${label}: exactly at the bound, every path is answered: ${JSON.stringify(answer)}`);
    if (bound === 'maxVisits') assert.equal(whole.state().visited + whole.state().looked, limits.at, `${label}: the use is the one counted`);
    for (const where of ['first', 'middle', 'last', 'spread']) {
      if (limits[where] === undefined) continue;
      let answered = null;
      await assert.rejects(make(bound, limits[where]).port.snapshot(request).then((snapshot) => { answered = snapshot; return snapshot; }), refused(bound), `${label}: one over at the ${where} charge`);
      assert.equal(answered, null, `${label}, ${where}: nothing partial was answered`);
      if (where === 'spread') {
        // Work bounds and answer bounds add up across prefixes, so each prefix alone stays within the limit; a look's bound is per
        // look, so there the first prefix passes alone and the second is the one over.
        const alone = bound === 'maxScan' ? request.prefixes.slice(0, 1) : request.prefixes;
        for (const prefix of alone) await take(make(bound, limits[where]), { include: [], prefixes: [prefix] });
      }
    }
  }
  // The entry that ends a look is read, so it is charged: as a visit, and as looked at.
  const ended = make('maxScan', 2);
  await assert.rejects(ended.port.snapshot({ include: ['f/2.ts'], prefixes: [] }), refused('maxScan'));
  assert.equal(ended.state().looked, 5, 'the root\'s two and f/\'s three, the last of which ended the look');
  const none = local(dir, { limits: { ...FAR, maxVisits: 0, maxScan: 0 } });
  await assert.rejects(none.port.snapshot({ include: ['f/2.ts'], prefixes: [] }), refused('maxVisits'));
  assert.equal(none.state().looked, 1);
});

test('node sources: a folder looked through again after it changed is listed again — a sibling that now folds onto a named path is seen', async (t) => {
  if (!EXACT.exact) { t.skip('no folder here compares names exactly, so two spellings of one name cannot be staged'); return; }
  const dir = folderOf(EXACT.dir);
  const deps = { between: (stage, logical) => { if (stage === 'read' && logical === 'pages/home.tsx') write(dir, 'pages/About.tsx', SECRET); } };
  assert.deepEqual(view(await take(local(dir, { deps }), { include: ['pages/home.tsx', 'pages/about.tsx'], prefixes: [] })), {
    'pages/home.tsx': SOURCE_FILES['pages/home.tsx'], 'pages/about.tsx': { problem: 'unsafe' },
  });
});

test('node sources (Windows): a named segment the volume answers for another entry — a stream, a trailing dot, a device — is unsafe before it is opened', async (t) => {
  if (process.platform !== 'win32') { t.skip('Windows names only'); return; }
  const dir = fresh();
  fs.writeFileSync(`${at(dir, 'app.json')}:hidden`, SECRET);
  const request = { include: ['app.json:hidden', 'app.json.', 'lib/util.ts ', 'CON', 'lib/nul.ts', 'lib/a?.ts'], prefixes: [] };
  assert.deepEqual(view(await take(local(dir), request)), Object.fromEntries(request.include.map((p) => [p, { problem: 'unsafe' }])));
});

test('node sources (Windows): a listed name the volume would answer for another entry (a trailing dot) fails the prefix that lists it, and no other entry is read under it', async (t) => {
  if (process.platform !== 'win32') { t.skip('Windows names only'); return; }
  const dir = fresh();
  // Only a \\?\ path keeps the trailing dot; every other spelling of the name opens pages/home.tsx.
  const dotted = `\\\\?\\${at(dir, 'pages/home.tsx')}.`;
  fs.writeFileSync(dotted, SECRET);
  try {
    assert.deepEqual(view(await take(local(dir), { include: ['lib/util.ts'], prefixes: ['pages/'] })), { 'lib/util.ts': SOURCE_FILES['lib/util.ts'], 'pages/': { problem: 'unsafe' } });
  } finally {
    fs.unlinkSync(dotted);
  }
});

test('node sources: a name that is not a string — not UTF-8 on POSIX, an unpaired surrogate on Windows — fails the prefix that covers it', async (t) => {
  const dir = fresh();
  // POSIX: the bytes FF FE are no UTF-8. Windows: Node passes a path's bytes as WTF-8, so ED A0 80 makes a name holding the lone
  // surrogate U+D800, which a Windows volume keeps and which is no Unicode string.
  const bad = process.platform === 'win32' ? [0xed, 0xa0, 0x80] : [0xff, 0xfe];
  try {
    // In pages/ itself: `at(dir, 'pages/')` has no trailing separator, so the name would be made beside it.
    fs.writeFileSync(Buffer.concat([Buffer.from(at(dir, 'pages') + path.sep), Buffer.from([...bad, 0x2e, 0x74, 0x73])]), 'x');
  } catch (error) {
    // APFS refuses a name that is not UTF-8 (EILSEQ), so such an entry cannot exist there.
    if (error.code !== 'EILSEQ') throw error;
    cannot(t, 'this volume refuses names that are not UTF-8', { linux: true });
    return;
  }
  assert.equal(fs.readdirSync(at(dir, 'pages')).length, 3);
  assert.deepEqual(view(await take(local(dir), { include: ['lib/util.ts'], prefixes: ['pages/'] })), { 'lib/util.ts': SOURCE_FILES['lib/util.ts'], 'pages/': { problem: 'unsafe' } });
});

test('node sources: a real U+FFFD in a listed name is read — except on Windows with a libuv before 1.47, which fails the prefix that lists it', async () => {
  const dir = fresh();
  write(dir, 'pages/\ufffd.ts', 'export const replaced = 4;\n');
  // libuv before 1.47 (Node 20) lists an unpaired surrogate on Windows as U+FFFD too, so there a listed U+FFFD cannot be told from
  // a name that is no string, and it is refused rather than read as a name the volume may not hold (host/node/source-checks.js,
  // LOSSY_NAMES). Every other system lists the name as it is, so the real file is read like any other.
  const [major, minor] = process.versions.uv.split('.').map(Number);
  const lossy = process.platform === 'win32' && major === 1 && minor < 47;
  const pages = Object.fromEntries(Object.entries(SOURCE_FILES).filter(([p]) => p.startsWith('pages/')));
  assert.deepEqual(view(await take(local(dir), { include: ['lib/util.ts'], prefixes: ['pages/'] })), {
    'lib/util.ts': SOURCE_FILES['lib/util.ts'],
    ...(lossy ? { 'pages/': { problem: 'unsafe' } } : { ...pages, 'pages/\ufffd.ts': 'export const replaced = 4;\n' }),
  });
});

test('node sources (POSIX): a named pipe is not-a-file and never blocks the read', async (t) => {
  if (process.platform === 'win32') { cannot(t, `a named pipe is not a folder entry on ${process.platform}`); return; }
  const dir = fresh();
  const fifo = spawnSync('mkfifo', [at(dir, 'lib/pipe.ts')]);
  if (fifo.status !== 0) { cannot(t, `mkfifo is not available (${fifo.error ? fifo.error.code : fifo.status})`, { linux: true }); return; }
  assert.deepEqual(view(await take(local(dir), { include: ['lib/pipe.ts'], prefixes: ['lib/'] })), { 'lib/pipe.ts': { problem: 'not-a-file' }, 'lib/util.ts': SOURCE_FILES['lib/util.ts'] });
});
