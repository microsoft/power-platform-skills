'use strict'; // @test area=download layer=unit kind=golden
// The earlier app-spec.json in the output folder, on the download command line's engine route (download-model-app.js main →
// host/app-read-download.js). The route reads it ONCE, before sign-in, through the Node sources port, and the run reads that one
// capture. These hold that the capture reads what the older route read (a folder of any size: it opens the spec by name), that a
// spec that is there but cannot be read refuses the download before anything is sent — never taken for no spec — and that the
// warnings are worded from what the capture saw, never from a second read of the path. A spec over the sources port's own size
// bound is download-prior-spec-large.test.js. Where the route differs from the older read it replaced, the older read's outcome is
// pinned by golden/older-read/download-prior-spec.json, recorded on that read before it was removed.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, appUniqueName } = require('../helpers/lifecycle-harness.js');
const { main } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
const { capturePrior } = require('../../../../../../plugins/model-apps/scripts/host/app-read-download.js');
const { createNodeStaging } = require('../../../../../../plugins/model-apps/scripts/host/node/staging.js');
const { createNodeSources } = require('../../../../../../plugins/model-apps/scripts/host/node/sources.js');
const OLDER = require('../golden/older-read/download-prior-spec.json');

const roots = [];
test.after(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); roots.push(d); return d; };

let built = null;
async function builtApp() {
  if (built) return built;
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, tmp('dl-prior-'));
  const spec = kitchenSinkSpec();
  const step = await harness.build(spec);
  assert.equal(step.result.ok, true, JSON.stringify(step.result.steps || step.result));
  built = { org, harness, spec };
  return built;
}

/**
 * main, its lines to stderr — main's and any written to process.stderr itself — its results, what it threw, and how many times it
 * signed in. `duringAuth` runs inside the sign-in probe.
 */
async function onRoute(argv, { transport, duringAuth = () => {} } = {}) {
  const said = [];
  const results = [];
  let preflights = 0;
  let thrown = null;
  const write = process.stderr.write;
  process.stderr.write = (text) => { said.push(String(text)); return true; };
  try {
    await main({
      argv,
      stderr: { write: (t) => { said.push(String(t)); return true; } },
      exit: () => {},
      emitResult: (ok, payload) => results.push({ ok, payload }),
      preflightAuth: async () => { preflights += 1; await duringAuth(); return { ok: true }; },
      ...(transport ? { transport } : {}),
    });
  } catch (error) {
    thrown = error;
  } finally {
    process.stderr.write = write;
  }
  return { said: said.join(''), results, thrown, preflights };
}

// The older read's outcome for one case, as recorded; the header says which route recorded it.
const older = (name) => {
  assert.equal(OLDER.source.route, 'older');
  assert.ok(OLDER.cases[name], name);
  return OLDER.cases[name];
};

// A transport that only counts: a run that reaches it has sent something.
const counting = () => {
  const sent = [];
  return { sent, transport: { request: async (req) => { sent.push(req); return { error: 'not reachable in this test' }; }, getToken: () => 'token-0123456789' } };
};

test('an output folder of more than 10,000 entries: the earlier spec is read by its name, and its language pin holds', async () => {
  const out = tmp('dl-prior-many-');
  for (let i = 0; i <= 10000; i += 1) fs.writeFileSync(path.join(out, `n${i}.txt`), '');
  const prior = `${JSON.stringify({ languageCode: 1033 })}\n`;
  fs.writeFileSync(path.join(out, 'app-spec.json'), prior);
  const { sent, transport } = counting();
  const ran = await onRoute(['--env', 'https://contoso.crm.dynamics.com', '--app', 'contoso_app', '--out', out, '--language-code', '3082'], { transport });
  assert.equal(ran.results.length, 1, ran.said);
  assert.equal(ran.results[0].ok, false);
  assert.equal(ran.results[0].payload.code, 'navigation-language-conflict', JSON.stringify(ran.results[0].payload));
  assert.equal(ran.preflights, 0);
  assert.equal(sent.length, 0);
  assert.equal(fs.readFileSync(path.join(out, 'app-spec.json'), 'utf8'), prior);
});

// A folder where the spec should be is a spec that is there and cannot be read. The older read took it for no spec at all, signed in
// and read the app (its publication then refused to replace the folder); the engine's route refuses before it signs in.
test('a folder named app-spec.json refuses the engine route before sign-in, naming the file; the older read went on to read the app', async () => {
  const { org, harness, spec } = await builtApp();
  const seen = {};
  {
    const out = tmp('dl-prior-folder-');
    fs.mkdirSync(path.join(out, 'app-spec.json'));
    const mark = org.requests.length;
    const ran = await onRoute(['--env', org.origin, '--app', appUniqueName(spec), '--out', out], { transport: harness.commandLineTransport() });
    seen.engine = { ...ran, sent: org.requests.length - mark, out };
    assert.ok(fs.statSync(path.join(out, 'app-spec.json')).isDirectory());
  }
  assert.deepEqual(older('a folder named app-spec.json'), { signedIn: 1, sentRequests: true, thrownCode: 'UNSAFE_OUTPUT', results: [] }, 'the older read\'s publication refused to replace the folder');
  assert.equal(seen.engine.preflights, 0);
  assert.equal(seen.engine.sent, 0);
  assert.equal(seen.engine.thrown, null);
  assert.equal(seen.engine.results.length, 1);
  const { ok, payload } = seen.engine.results[0];
  assert.equal(ok, false);
  assert.equal(payload.code, 'prior-spec-unreadable');
  assert.match(payload.error, /could not be read whole \(not-a-file\)/);
  assert.ok(payload.error.includes(path.join(seen.engine.out, 'app-spec.json')), payload.error);
  assert.match(payload.error, /Nothing was asked of the environment and nothing was written/);
  assert.deepEqual(fs.readdirSync(seen.engine.out), ['app-spec.json']);
});

// Listing denied on the output folder, the spec in it still readable by name. The engine's sources port lists the folder holding a
// name (to hold the name to one entry), so it cannot read the spec and refuses before sign-in, naming the FOLDER as the thing to fix;
// the older read opened the name alone, signed in and downloaded the app. Both outcomes are pinned; the difference is declared.
const denyListing = (dir) => {
  if (process.platform === 'win32') execFileSync('icacls', [dir, '/deny', `${os.userInfo().username}:(RD)`], { stdio: 'ignore' });
  else fs.chmodSync(dir, 0o333);
};
const allowListing = (dir) => {
  if (process.platform === 'win32') execFileSync('icacls', [dir, '/remove:d', os.userInfo().username], { stdio: 'ignore' });
  else fs.chmodSync(dir, 0o755);
};
test('an output folder that cannot be listed, its spec readable: the engine route refuses before sign-in naming the folder; the older read downloaded the app', async (t) => {
  const { org, harness, spec } = await builtApp();
  const prior = `${JSON.stringify({ languageCode: 1033 })}\n`;
  const seen = {};
  {
    const route = 'engine';
    const out = tmp('dl-prior-unlisted-');
    fs.writeFileSync(path.join(out, 'app-spec.json'), prior);
    denyListing(out);
    try {
      let listed = true;
      try { fs.readdirSync(out); } catch { listed = false; }
      if (listed) { t.skip('this account lists a folder whatever its permissions'); return; }
      assert.equal(fs.readFileSync(path.join(out, 'app-spec.json'), 'utf8'), prior, 'the spec itself stays readable by name');
      const mark = org.requests.length;
      const ran = await onRoute(['--env', org.origin, '--app', appUniqueName(spec), '--out', out], { transport: harness.commandLineTransport() });
      seen[route] = { ...ran, sent: org.requests.length - mark, out };
    } finally {
      allowListing(out);
    }
  }
  assert.deepEqual(older('an output folder that cannot be listed'), { signedIn: 1, sentRequests: true, thrownCode: null, results: [true] }, 'the older read opened the spec by name, signed in and downloaded the app');
  assert.equal(seen.engine.preflights, 0);
  assert.equal(seen.engine.sent, 0);
  assert.equal(seen.engine.thrown, null);
  assert.equal(seen.engine.results.length, 1);
  const { ok, payload } = seen.engine.results[0];
  assert.equal(ok, false);
  assert.equal(payload.code, 'prior-spec-unreadable');
  assert.ok(payload.error.startsWith(`The folder ${seen.engine.out} could not be listed (`), payload.error);
  assert.match(payload.error, /Allow the folder to be listed/);
  assert.match(payload.error, /Nothing was asked of the environment and nothing was written/);
  assert.equal(fs.readFileSync(path.join(seen.engine.out, 'app-spec.json'), 'utf8'), prior);
  assert.deepEqual(fs.readdirSync(seen.engine.out), ['app-spec.json']);
});

// The capture met a hard link, which the run declines to read through; while the run signs in, the name is swapped for a symbolic
// link to another file. The warning names the link the capture met, and nothing of the other file reaches the output.
test('a hard-linked spec swapped for a link after it was captured: the warning names the hard link, and the link\'s target is never read', async () => {
  const { harness, spec, org } = await builtApp();
  const out = tmp('dl-prior-swap-');
  const elsewhere = tmp('dl-prior-secret-');
  const target = path.join(elsewhere, 'secret.json');
  fs.writeFileSync(target, JSON.stringify({ languageCode: 1031, minimumPluginVersion: '9.9.9', note: 'SECRET-CONTENT' }));
  const original = path.join(elsewhere, 'original.json');
  fs.writeFileSync(original, JSON.stringify({ languageCode: 1033, pages: [] }));
  const specPath = path.join(out, 'app-spec.json');
  fs.linkSync(original, specPath);
  const ran = await onRoute(['--env', org.origin, '--app', appUniqueName(spec), '--out', out], {
    transport: harness.commandLineTransport(),
    duringAuth: () => { fs.rmSync(specPath); fs.symlinkSync(target, specPath, 'file'); },
  });
  assert.match(ran.said, /could not be read \(it is not a regular file with one name \(hard-link\)\)/, ran.said);
  assert.doesNotMatch(ran.said, /\(link\)/);
  assert.match(ran.said, /was not read \(it is not a regular file with one name\), so its languageCode and minimumPluginVersion were not preserved/);
  assert.equal(ran.thrown, null);
  assert.equal(ran.results.length, 1);
  assert.equal(ran.results[0].ok, false);
  assert.equal(ran.results[0].payload.code, 'prior-spec-changed', JSON.stringify(ran.results[0].payload));
  const everything = ran.said + JSON.stringify(ran.results) + String(ran.thrown && ran.thrown.message) + fs.readdirSync(out, { recursive: true }).join('\n');
  assert.doesNotMatch(everything, /SECRET-CONTENT|9\.9\.9|1031/);
  assert.equal(fs.readlinkSync(specPath), target, 'the link is not replaced');
});

// The run goes on without the spec's pins only for a link or a hard link the capture MET as one. An ordinary spec that becomes one
// while the capture looks at it — a second name added after its listing, or a symbolic link put in its place between the folder's
// listing and the look at the name, or the other way round — is a spec that changed: the download refuses before it signs in, as for
// any spec that cannot be read whole, never drops its pins nor reads a file it did not list.
const transitions = {
  'gains a second name after it was listed': { stage: 'listed', act: (file, elsewhere) => fs.linkSync(file, path.join(elsewhere, 'twin.json')) },
  // Moved away rather than removed: on Windows a removed file the read still holds open keeps its name until that handle closes
  // where Node removes without POSIX semantics (Node 20), so the link could not be made in its place; a moved one frees the name at once.
  'is replaced by a symbolic link after it was listed': { stage: 'looked', act: (file, elsewhere) => { fs.renameSync(file, path.join(elsewhere, 'moved.json')); fs.symlinkSync(path.join(elsewhere, 'other.json'), file, 'file'); } },
  'is a symbolic link replaced by a regular file after it was listed': { link: true, stage: 'looked', act: (file) => { fs.rmSync(file); fs.writeFileSync(file, `${JSON.stringify({ languageCode: 1031 })}\n`); } },
};
// The capture of an ordinary earlier spec in `out` with `act` run at `stage` of its read; null when this platform cannot make a link.
async function captureChanging(t, how) {
  const out = tmp('dl-prior-turned-');
  const elsewhere = tmp('dl-prior-turned-elsewhere-');
  fs.writeFileSync(path.join(elsewhere, 'other.json'), `${JSON.stringify({ languageCode: 1033 })}\n`);
  const file = path.join(out, 'app-spec.json');
  let acted = false;
  const between = (stage, logical) => {
    if (acted || stage !== how.stage || logical !== 'app-spec.json') return;
    acted = true;
    how.act(file, elsewhere);
  };
  try {
    if (how.link) fs.symlinkSync(path.join(elsewhere, 'other.json'), file, 'file');
    else fs.writeFileSync(file, `${JSON.stringify({ languageCode: 1033 })}\n`);
    const prior = await capturePrior(out, { deps: { between } });
    assert.ok(acted, 'the change was made during the capture');
    return { out, prior };
  } catch (error) {
    if (error && error.code === 'EPERM') { t.skip('this platform does not let an unelevated process create a symbolic link'); return null; }
    throw error;
  }
}
for (const [name, how] of Object.entries(transitions)) {
  test(`an earlier spec that ${name} is a changed spec: the download refuses before sign-in, never goes on without its pins`, async (t) => {
    const ran = await captureChanging(t, how);
    if (!ran) return;
    assert.ok(ran.prior.refusal, `the capture met: ${JSON.stringify(ran.prior.capture && ran.prior.capture.state)} ${ran.prior.seen && ran.prior.seen.kind} (${ran.prior.seen && ran.prior.seen.cause})`);
    assert.equal(ran.prior.refusal.code, 'prior-spec-unreadable');
    assert.match(ran.prior.refusal.error, /could not be read whole \(changed\)/, ran.prior.refusal.error);
  });
}

// After the read, what is seen depends on how this platform opens a file beneath the root (host/node/sources.js, confinement): one
// that reads through a descriptor it holds ('descriptors') took the file whole before the swap, and keeps its bytes and pins — the
// publication's last check then refuses the link (below); one that checks the entry again after the read ('checked') sees the swap
// and refuses before sign-in. A descriptor's read still refuses as changed when the move marked the file itself: its fstat after the
// read compares the status-change time, and Linux's file systems (ext4, tmpfs) mark it on a rename, where others need not.
test('an ordinary earlier spec replaced by a symbolic link after it was read: refused before sign-in where the entry is checked after the read, read whole where the read held its descriptor', async (t) => {
  const swap = transitions['is replaced by a symbolic link after it was listed'].act;
  let marked = null;
  const act = (file, elsewhere) => {
    const before = fs.statSync(file, { bigint: true }).ctimeNs;
    swap(file, elsewhere);
    marked = fs.statSync(path.join(elsewhere, 'moved.json'), { bigint: true }).ctimeNs !== before;
  };
  const ran = await captureChanging(t, { stage: 'read', act });
  if (!ran) return;
  const { confinement } = createNodeSources({ root: ran.out }).description;
  if (confinement === 'checked' || marked) {
    assert.equal(ran.prior.refusal && ran.prior.refusal.code, 'prior-spec-unreadable', JSON.stringify(ran.prior.refusal || ran.prior.capture));
    assert.match(ran.prior.refusal.error, /could not be read whole \(changed\)/, ran.prior.refusal.error);
  } else {
    assert.equal(confinement, 'descriptors');
    assert.equal(ran.prior.refusal, undefined, JSON.stringify(ran.prior.refusal));
    assert.equal(ran.prior.capture.state, 'present');
    assert.equal(ran.prior.pinned, 1033);
  }
});

// The publication's last check never takes a regular file's entry for the link the run declined to read: a spec held as declined
// whose name now holds a regular file with one name is not the link the run met, and nothing is replaced.
test('the publication holds a declined spec to a link: a regular file with one name in its place refuses, and nothing is replaced', async () => {
  const out = tmp('dl-prior-held-');
  const file = path.join(out, 'app-spec.json');
  const earlier = `${JSON.stringify({ languageCode: 1033 })}\n`;
  fs.writeFileSync(file, earlier);
  const st = fs.lstatSync(file, { bigint: true });
  const identity = { dev: st.dev, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, link: false };
  const staging = createNodeStaging({ outDir: out, environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_app', warn: () => {}, priorSpec: { identity, linked: true } });
  const session = await staging.port.open({ purpose: 'download' });
  await session.write('app-spec.json', new TextEncoder().encode('{"app":{"uniqueName":"contoso_app"}}'));
  assert.deepEqual(await session.commit(), { kind: 'refused' });
  assert.equal(staging.failure() && staging.failure().subject, 'prior-spec');
  assert.equal(fs.readFileSync(file, 'utf8'), earlier);
});

// The publication holds an ordinary earlier spec to the entry and the bytes the run read — not to its modification time, which a
// backup, a sync client or an editor that saves unchanged bytes moves without changing anything the run pinned. And the check is
// the last look before the write: a save that lands after it is overwritten by the download, as the older read's own write
// overwrote one landing after its re-read. Both are pinned here, the second as the window this check leaves.
function heldSpec(out, text) {
  const file = path.join(out, 'app-spec.json');
  fs.writeFileSync(file, text);
  const st = fs.lstatSync(file, { bigint: true });
  const identity = { dev: st.dev, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, link: false };
  return { file, priorSpec: { identity, sha256: createHash('sha256').update(text).digest('hex') } };
}
const downloaded = new TextEncoder().encode('{"app":{"uniqueName":"contoso_app"}}');

test('the publication goes on when only the earlier spec\'s timestamps changed since it was read', async () => {
  const out = tmp('dl-prior-touched-');
  const { file, priorSpec } = heldSpec(out, `${JSON.stringify({ languageCode: 1033 })}\n`);
  const later = new Date(Date.now() + 3600 * 1000);
  fs.utimesSync(file, later, later);
  const staging = createNodeStaging({ outDir: out, environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_app', warn: () => {}, priorSpec });
  const session = await staging.port.open({ purpose: 'download' });
  await session.write('app-spec.json', downloaded);
  const done = await session.commit();
  assert.equal(done.kind, 'published', JSON.stringify(staging.failure()));
  assert.equal(fs.readFileSync(file, 'utf8'), '{"app":{"uniqueName":"contoso_app"}}');
});

test('a save of the earlier spec that lands after the publication\'s last check is overwritten (the window the check leaves)', async () => {
  const out = tmp('dl-prior-late-');
  const { file, priorSpec } = heldSpec(out, `${JSON.stringify({ languageCode: 1033 })}\n`);
  // The check reads the spec through one descriptor opened on its name; the save lands as that descriptor closes.
  const checked = new Set();
  let saved = false;
  const late = Object.assign(Object.create(fs), {
    openSync(p, ...rest) { const fd = fs.openSync(p, ...rest); if (path.resolve(String(p)) === file) checked.add(fd); return fd; },
    closeSync(fd) {
      fs.closeSync(fd);
      if (checked.delete(fd) && !saved) { saved = true; fs.writeFileSync(file, `${JSON.stringify({ languageCode: 3082 })}\n`); }
    },
  });
  const staging = createNodeStaging({ outDir: out, environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_app', warn: () => {}, priorSpec, fs: late });
  const session = await staging.port.open({ purpose: 'download' });
  await session.write('app-spec.json', downloaded);
  const done = await session.commit();
  assert.equal(saved, true, 'the save landed after the check');
  assert.equal(done.kind, 'published', JSON.stringify(staging.failure()));
  assert.equal(fs.readFileSync(file, 'utf8'), '{"app":{"uniqueName":"contoso_app"}}');
});

// The earlier spec changes between the engine route's one read of it (before sign-in) and the publication. The older read read it
// again when it published, so it kept the newer file's pins; the engine's run read it once, so publishing would replace a file it
// never read. It refuses instead: nothing is replaced, and the maker is told to run the download again.
const changes = {
  'edited': {
    before: (spec) => `${JSON.stringify({ ...spec, minimumPluginVersion: '2.27.0' }, null, 2)}\n`,
    during: (file) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('2.27.0', '2.28.0')),
    older: (seen) => assert.equal(seen.publishedMinimumPluginVersion, '2.28.0', 'the older read kept the newer file\'s pin'),
  },
  'put there': {
    before: null,
    during: (file) => fs.writeFileSync(file, `${JSON.stringify({ minimumPluginVersion: '2.28.0' })}\n`),
    older: (seen) => assert.equal(seen.publishedMinimumPluginVersion, '2.28.0', 'the older read kept the newer file\'s pin'),
  },
  'removed': {
    before: () => `${JSON.stringify({ minimumPluginVersion: '2.27.0' })}\n`,
    during: (file) => fs.rmSync(file),
    older: (seen) => assert.notEqual(seen.publishedMinimumPluginVersion, '2.27.0', 'the older read published without the removed file\'s pin'),
  },
};
for (const [change, how] of Object.entries(changes)) {
  test(`an earlier spec ${change} while the download signs in: the older read published from the newer file; the engine route replaces nothing`, async () => {
    const { org, harness, spec } = await builtApp();
    const out = tmp('dl-prior-change-');
    const file = path.join(out, 'app-spec.json');
    if (how.before) fs.writeFileSync(file, how.before(spec));
    let during = null;
    const ran = await onRoute(['--env', org.origin, '--app', appUniqueName(spec), '--out', out], {
      transport: harness.commandLineTransport(),
      duringAuth: () => { how.during(file); during = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null; },
    });
    const engine = { ...ran, out, file, during };
    const was = older(`an earlier spec ${change} while the download signs in`);
    assert.equal(was.thrownCode, null);
    assert.deepEqual(was.results, [true]);
    how.older(was);
    assert.equal(engine.thrown, null, engine.thrown && engine.thrown.stack);
    assert.equal(engine.results.length, 1, engine.said);
    assert.equal(engine.results[0].ok, false);
    assert.equal(engine.results[0].payload.code, 'prior-spec-changed', JSON.stringify(engine.results[0].payload));
    assert.match(engine.results[0].payload.error, /changed while the download ran/);
    assert.match(engine.results[0].payload.error, /run the download again/);
    assert.ok(engine.results[0].payload.error.includes(engine.file), engine.results[0].payload.error);
    assert.equal(fs.existsSync(engine.file) ? fs.readFileSync(engine.file, 'utf8') : null, engine.during, 'the spec is as the change left it');
    assert.equal(fs.existsSync(path.join(engine.out, 'pages')), false, 'no page tree was published');
  });
}

// The warnings and the refusal are worded from what the capture saw. A read of the path afterwards would read whatever the name
// holds by then — another file, or a link's target — so the shim reads nothing from the file system but its own vendored parts.
test('the engine route\'s shim reads nothing from the file system but its vendored SDK and parser provenance', () => {
  const source = fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-read-download.js'), 'utf8');
  const calls = [...source.matchAll(/\bfs\.(\w+)\(([^)]*)\)/g)].map((m) => `${m[1]}(${m[2]})`);
  assert.deepEqual(calls.sort(), ["readFileSync(PROVENANCE, 'utf8')"]);
  assert.doesNotMatch(source, /require\('[^']*safe-fs\.js'\)/);
  // The SDK port it is handed is every command's (node-command-run.js), which reads the core's bytes alone.
  const shared = fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'host', 'node-command-run.js'), 'utf8');
  assert.deepEqual([...shared.matchAll(/\bfs\.(\w+)\(([^)]*)\)/g)].map((m) => `${m[1]}(${m[2]})`), ['readFileSync(SDK_CORE)']);
  assert.doesNotMatch(shared, /require\('[^']*safe-fs\.js'\)/);
});

// A spec that is there and readable but not JSON is no spec to preserve from, and the command line says so as the older read did:
// the page keys once, and the options once for each point that preserves them (the read, then the publication). The spec written
// is the one written with no earlier spec at all, as the older read's was (both recorded in the golden).
test('an earlier spec that is not JSON: the older read\'s warnings, in the same order, and the spec written with no earlier spec', async () => {
  const { harness, spec, org } = await builtApp();
  const seen = {};
  for (const earlier of ['not-json', 'none']) {
    const out = tmp(`dl-prior-json-${earlier}-`);
    if (earlier === 'not-json') fs.writeFileSync(path.join(out, 'app-spec.json'), '{not json');
    const ran = await onRoute(['--env', org.origin, '--app', appUniqueName(spec), '--out', out], { transport: harness.commandLineTransport() });
    assert.equal(ran.thrown, null, earlier);
    assert.deepEqual(ran.results.map((r) => r.ok), [true], `${earlier}: ${ran.said}`);
    seen[earlier] = {
      lines: ran.said.split('\n').filter((l) => /could not be read/.test(l)).map((l) => l.split(out).join('<out>')),
      spec: fs.readFileSync(path.join(out, 'app-spec.json'), 'utf8'),
    };
  }
  const was = older('an earlier spec that is not JSON');
  assert.deepEqual(was.results, [true]);
  assert.equal(was.specAsWithNoEarlierSpec, true);
  assert.equal(seen['not-json'].lines.filter((l) => /options could not be read/.test(l)).length, 2, seen['not-json'].lines.join('\n'));
  // The reason in the options warning is JSON.parse's own message, which is the runtime's (V8's) wording, not the read's: the golden
  // holds Node 22's, and Node 20 words the same refusal without "(line 1 column 2)". So that part of the expectation is what this
  // runtime's JSON.parse says of the same text; every other word stays as recorded.
  const RECORDED_PARSE_WORDS = "Expected property name or '}' in JSON at position 1 (line 1 column 2)";
  let parseWords = null;
  try { JSON.parse('{not json'); } catch (error) { parseWords = error.message; }
  assert.equal(was.warnings.filter((l) => l.includes(`(${RECORDED_PARSE_WORDS})`)).length, 2, was.warnings.join('\n'));
  assert.deepEqual(seen['not-json'].lines, was.warnings.map((l) => l.split(`(${RECORDED_PARSE_WORDS})`).join(`(${parseWords})`)));
  assert.deepEqual(seen.none.lines, []);
  assert.equal(seen['not-json'].spec, seen.none.spec);
});