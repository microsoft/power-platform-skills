'use strict';
// Conformance cases for a `sources` port (engine/ports/sources.js), for any host. Register them with a fixture factory:
//
//   registerSourcesConformance('memory host (files)', async () => fixture)
//
// A fixture is made fresh for every case, over a source folder holding exactly SOURCE_FILES:
//   port                  the sources port under test;
//   change(path, text)    change the live source (text null removes the file) — before a snapshot, to set up a case, or after
//                         one, to prove it is immutable;
//   plant(path, kind)     make one live entry unreadable with a problem kind ('denied', 'not-a-file', …);
//   failListing(prefix, kind)  make the host unable to enumerate the folder a prefix names;
//   visits()              optional: how many entries the host has visited while enumerating so far (a work-bound case skips
//                         without it);
//   limits                the host's bounds on one capture, { maxFiles, maxBytes, maxTotalBytes }, small enough to reach in a
//                         case, or null when the fixture states none (those cases skip); a root capture of four of the files
//                         (82 bytes) must fit them;
//   namesOnlyByListing    optional: true when the host can show that a named path is the only spelling of its entry only from
//                         its folder's listing (a disk that may fold names: a second spelling cannot be ruled out otherwise); a
//                         named path in or under a folder it cannot list then answers that folder's kind instead of its bytes;
//   stagesAliases         optional: false when the live source cannot hold two spellings of one name (a folder on a volume
//                         that folds letter case); the two cases that stage such a pair skip;
//   finish({ misuse })    the host's own end-of-case checks; `misuse` is how many calls the case made that the contract
//                         refuses on purpose.
// The cases read either form through one view (`contents`), so the same expectations hold for 'files' and 'handle': a
// listing that failed is `{ [prefix]: { problem } }` in both — the files form reports it as a { prefix, kind } problem, the
// handle form answers list(prefix) with { problem } — and never the rest of the folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { checkSources, checkSourceSnapshot, checkSourceRead, checkSourceListing } = require('../../../../../../plugins/model-apps/engine/ports/sources.js');

const SOURCE_FILES = Object.freeze({
  'app.json': '{"name":"app"}\n',
  'pages/home.tsx': 'export const home = 1;\n',
  'pages/about.tsx': 'export const about = 2;\n',
  'pages-old/legacy.tsx': 'export const legacy = 0;\n',
  'lib/util.ts': 'export const util = 3;\n',
});
const text = (bytes) => Buffer.from(bytes).toString('utf8');

function registerSourcesConformance(label, makeFixture) {
  const run = (name, body, { when, misuse = 0 } = {}) => test(`${label}: sources: ${name}`, async (t) => {
    const fixture = await makeFixture();
    const why = when ? when(fixture) : null;
    if (why) { t.skip(why); await fixture.finish({ misuse: 0 }); return; }
    await body(fixture);
    await fixture.finish({ misuse });
  });
  const take = async (port, request) => {
    const snapshot = await port.snapshot(request);
    assert.deepEqual(checkSourceSnapshot(snapshot, { form: port.form }), []);
    return snapshot;
  };
  // Every path the snapshot answers for, as { path: text | { problem } }, whichever form it came in. A handle's listing is
  // its complete answer for a prefix, so the view is built from it plus the included paths.
  async function contents(snapshot, request) {
    const out = {};
    if (snapshot.kind === 'files') {
      for (const file of snapshot.files) {
        assert.equal(file.sha256, createHash('sha256').update(file.bytes).digest('hex'), `the hash of ${file.path} is not of its bytes`);
        out[file.path] = text(file.bytes);
      }
      for (const { path, prefix, kind } of snapshot.problems) out[path === undefined ? prefix : path] = { problem: kind };
      return out;
    }
    const paths = new Set(request.spec === undefined ? request.include : [request.spec, ...request.include]);
    for (const prefix of request.prefixes) {
      const listed = await snapshot.list(prefix);
      assert.deepEqual(checkSourceListing(listed), []);
      if (listed.problem) { out[prefix] = { problem: listed.problem }; continue; }
      for (const path of listed.paths) paths.add(path);
    }
    for (const path of paths) {
      const read = await snapshot.read(path);
      assert.deepEqual(checkSourceRead(read), []);
      out[path] = read.bytes ? text(read.bytes) : { problem: read.problem };
    }
    return out;
  }
  const done = async (snapshot) => { if (snapshot.kind === 'handle') await snapshot.release(); };
  const forms = (form) => (f) => (f.port.form === form ? null : `the port declares the ${f.port.form} form`);
  const bounded = (f) => (f.limits ? null : 'the fixture states no capture bounds');
  // What a named path in (or under) a folder that could not be listed answers: its bytes, or that folder's kind.
  const unlisted = (f, kind, bytes) => (f.namesOnlyByListing ? { problem: kind } : bytes);
  const aliases = (f) => (f.stagesAliases === false ? 'the fixture\'s folder folds letter case, so it cannot hold two spellings of one name' : null);

  run('the port has the contract\'s shape, and answers in the form it declares', async ({ port }) => {
    assert.deepEqual(checkSources(port), []);
    const snapshot = await take(port, { include: ['lib/util.ts'], prefixes: [] });
    assert.equal(snapshot.kind, port.form);
    await done(snapshot);
  });

  run('a snapshot holds the included paths and everything under the prefixes — and nothing else', async ({ port }) => {
    const request = { include: ['lib/util.ts'], prefixes: ['pages/'] };
    const snapshot = await take(port, request);
    assert.deepEqual(await contents(snapshot, request), {
      'lib/util.ts': SOURCE_FILES['lib/util.ts'],
      'pages/about.tsx': SOURCE_FILES['pages/about.tsx'],
      'pages/home.tsx': SOURCE_FILES['pages/home.tsx'],
    });
    await done(snapshot);
  });

  run('an included path that does not exist is reported missing, never skipped', async ({ port }) => {
    const request = { include: ['pages/gone.tsx', 'lib/util.ts'], prefixes: [] };
    const snapshot = await take(port, request);
    assert.deepEqual(await contents(snapshot, request), { 'pages/gone.tsx': { problem: 'missing' }, 'lib/util.ts': SOURCE_FILES['lib/util.ts'] });
    await done(snapshot);
  });

  run('a snapshot is immutable: a change to the live source after it was taken is not seen through it', async ({ port, change }) => {
    const request = { include: ['lib/util.ts'], prefixes: ['pages/'] };
    const snapshot = await take(port, request);
    change('lib/util.ts', 'export const util = "changed";\n');
    change('pages/new.tsx', 'export const late = 4;\n');
    change('pages/home.tsx', null);
    assert.deepEqual(Object.keys(await contents(snapshot, request)).sort(), ['lib/util.ts', 'pages/about.tsx', 'pages/home.tsx']);
    assert.equal((await contents(snapshot, request))['lib/util.ts'], SOURCE_FILES['lib/util.ts']);
    await done(snapshot);
  });

  run('the spec is part of the capture in both forms, missing when it is absent, and immutable like the rest', async ({ port, change }) => {
    const request = { spec: 'app.json', include: [], prefixes: ['pages/'] };
    const snapshot = await take(port, request);
    change('app.json', '{"name":"changed"}\n');
    assert.deepEqual(await contents(snapshot, request), {
      'app.json': SOURCE_FILES['app.json'],
      'pages/about.tsx': SOURCE_FILES['pages/about.tsx'],
      'pages/home.tsx': SOURCE_FILES['pages/home.tsx'],
    });
    await done(snapshot);
    const absent = { spec: 'gone.json', include: [], prefixes: [] };
    const without = await take(port, absent);
    assert.deepEqual(await contents(without, absent), { 'gone.json': { problem: 'missing' } });
    await done(without);
  });

  run('a prefix holds only the folder it names: \'pages/\' never reaches \'pages-old/\'', async ({ port }) => {
    const request = { include: [], prefixes: ['pages/'] };
    const snapshot = await take(port, request);
    assert.ok(!Object.keys(await contents(snapshot, request)).some((path) => path.startsWith('pages-old/')));
    await done(snapshot);
  });

  run('an unreadable entry under a prefix is reported with its problem in both forms, never dropped from the listing', async ({ port, plant }) => {
    plant('pages/secret.tsx', 'denied');
    const request = { include: [], prefixes: ['pages/'] };
    const snapshot = await take(port, request);
    assert.deepEqual(await contents(snapshot, request), {
      'pages/about.tsx': SOURCE_FILES['pages/about.tsx'],
      'pages/home.tsx': SOURCE_FILES['pages/home.tsx'],
      'pages/secret.tsx': { problem: 'denied' },
    });
    await done(snapshot);
  });

  run('a folder that cannot be listed fails its prefix in both forms — never the rest of the folder — and an include still reads', async (fixture) => {
    const { port, failListing } = fixture;
    failListing('pages/', 'denied');
    const request = { include: ['lib/util.ts', 'pages/home.tsx'], prefixes: ['pages/'] };
    const snapshot = await take(port, request);
    assert.deepEqual(await contents(snapshot, request), {
      'pages/': { problem: 'denied' },
      'lib/util.ts': SOURCE_FILES['lib/util.ts'],
      'pages/home.tsx': unlisted(fixture, 'denied', SOURCE_FILES['pages/home.tsx']),
    });
    await done(snapshot);
  });

  // A host cannot enumerate a subtree whose folder it cannot list, so a listing that covers that folder is not complete: the
  // covering requested prefix fails (here the root), while the spec and an include named on their own keep their own evidence.
  run('a folder that cannot be listed fails every requested prefix that covers it — the root included — never a partial capture', async (fixture) => {
    const { port, change, failListing } = fixture;
    change('nested/demo.ts', 'export const demo = 6;\n');
    change('pages-old/legacy.tsx', null);
    failListing('nested/', 'denied');
    const root = { spec: 'app.json', include: ['nested/demo.ts'], prefixes: [''] };
    const snapshot = await take(port, root);
    assert.deepEqual(await contents(snapshot, root), {
      'app.json': SOURCE_FILES['app.json'],
      'nested/demo.ts': unlisted(fixture, 'denied', 'export const demo = 6;\n'),
      '': { problem: 'denied' },
    });
    await done(snapshot);
    change('pages/sub/deep.tsx', 'export const deep = 7;\n');
    failListing('pages/sub/', 'not-a-file');
    const folder = { include: ['lib/util.ts'], prefixes: ['pages/'] };
    const covering = await take(port, folder);
    assert.deepEqual(await contents(covering, folder), { 'lib/util.ts': SOURCE_FILES['lib/util.ts'], 'pages/': { problem: 'not-a-file' } });
    await done(covering);
  });

  // The count bound limits the host's WORK, not only what it hands back: a host stops visiting entries once it is over the
  // bound instead of reading (or sorting) the whole folder first. A fixture that can count its visits states `visits()`.
  run('a capture over its count bound stops visiting entries once it is over, instead of enumerating the whole folder first', async ({ port, change, limits, visits }) => {
    for (let i = 0; i < limits.maxFiles * 3; i += 1) change(`bulk/${String(i).padStart(3, '0')}.ts`, 'z');
    const before = visits();
    await assert.rejects(async () => port.snapshot({ include: [], prefixes: ['bulk/'] }));
    assert.ok(visits() - before <= limits.maxFiles + 1, `visited ${visits() - before} entries for a bound of ${limits.maxFiles}`);
  }, { when: (f) => bounded(f) || (typeof f.visits === 'function' ? null : 'the fixture cannot count the entries it visits') });

  run('one canonical path set: an include spelled another way is unsafe, and a folder that holds two spellings fails its listing', async ({ port, change }) => {
    change('PAGES/shadow.tsx', 'export const shadow = 5;\n');
    const request = { include: ['LIB/util.ts'], prefixes: ['pages/'] };
    const snapshot = await take(port, request);
    assert.deepEqual(await contents(snapshot, request), { 'LIB/util.ts': { problem: 'unsafe' }, 'pages/': { problem: 'unsafe' } });
    await done(snapshot);
  }, { when: aliases });

  run('a request that is not canonical is refused before anything is read', async ({ port }) => {
    await assert.rejects(async () => port.snapshot({ include: ['../secret'], prefixes: [] }), TypeError);
    await assert.rejects(async () => port.snapshot({ include: [], prefixes: ['pages'] }), TypeError, 'a prefix names a folder, with its trailing /');
    await assert.rejects(async () => port.snapshot({ spec: 'a//b.json', include: [], prefixes: [] }), TypeError);
    await assert.rejects(async () => port.snapshot({ include: ['lib/a.ts', 'LIB/a.ts'], prefixes: [] }), TypeError, 'two spellings of one name');
  }, { misuse: 4 });

  run('an entry over the per-file bound is too-large, never truncated', async ({ port, change, limits }) => {
    change('lib/big.ts', 'x'.repeat(limits.maxBytes + 1));
    change('lib/edge.ts', 'y'.repeat(limits.maxBytes));
    const request = { include: ['lib/big.ts', 'lib/edge.ts'], prefixes: [] };
    const snapshot = await take(port, request);
    assert.deepEqual(await contents(snapshot, request), { 'lib/big.ts': { problem: 'too-large' }, 'lib/edge.ts': 'y'.repeat(limits.maxBytes) });
    await done(snapshot);
  }, { when: bounded });

  run('a capture over its count or total-byte bound is refused whole: nothing is handed over and nothing is left open', async ({ port, change, limits }) => {
    for (let i = 0; i <= limits.maxFiles; i += 1) change(`bulk/${String(i).padStart(3, '0')}.ts`, 'z');
    await assert.rejects(async () => port.snapshot({ include: [], prefixes: ['bulk/'] }));
    const each = Math.floor(limits.maxTotalBytes / 2) + 1;
    assert.ok(each <= limits.maxBytes, 'the fixture\'s bounds let two files each fit while their sum does not');
    change('heavy/a.ts', 'a'.repeat(each));
    change('heavy/b.ts', 'b'.repeat(each));
    await assert.rejects(async () => port.snapshot({ include: [], prefixes: ['heavy/'] }));
    const fits = await take(port, { include: ['heavy/a.ts'], prefixes: [] });
    await done(fits);
  }, { when: bounded });

  run('a capture counts what it answers for — problems and failed folders as well as files — and is refused whole over its bound', async ({ port, plant, limits }) => {
    for (let i = 0; i < limits.maxFiles; i += 1) plant(`locked/${String(i).padStart(3, '0')}.ts`, 'denied');
    await assert.rejects(async () => port.snapshot({ spec: 'app.json', include: [], prefixes: ['locked/'] }));
    const fits = await take(port, { include: [], prefixes: ['locked/'] });
    await done(fits);
  }, { when: bounded });

  run('a named path with a live alias is unsafe — the exact spelling is not chosen over the other', async ({ port, change }) => {
    change('APP.JSON', '{"name":"shadow"}\n');
    const request = { spec: 'app.json', include: [], prefixes: [] };
    const snapshot = await take(port, request);
    assert.deepEqual(await contents(snapshot, request), { 'app.json': { problem: 'unsafe' } });
    await done(snapshot);
  }, { when: aliases });

  // The root keeps the capture small enough for any fixture's bounds: two files are removed first.
  run('the root prefix captures the whole granted folder: a sibling of the spec the spec has only now referenced is in it', async ({ port, change }) => {
    change('pages-old/legacy.tsx', null);
    change('pages/about.tsx', null);
    change('Home.tsx', 'export const h = 1;\n');
    const request = { spec: 'app.json', include: [], prefixes: [''] };
    const snapshot = await take(port, request);
    assert.deepEqual(await contents(snapshot, request), {
      'app.json': SOURCE_FILES['app.json'],
      'Home.tsx': 'export const h = 1;\n',
      'lib/util.ts': SOURCE_FILES['lib/util.ts'],
      'pages/home.tsx': SOURCE_FILES['pages/home.tsx'],
    });
    if (snapshot.kind === 'handle') {
      assert.equal(text((await snapshot.read('Home.tsx')).bytes), 'export const h = 1;\n');
      assert.deepEqual(await snapshot.read('nope.tsx'), { problem: 'missing' }, 'under the listed root an absent path is missing');
      assert.deepEqual(await snapshot.list('pages/'), { paths: ['pages/home.tsx'] });
    }
    await done(snapshot);
  });

  run('the host\'s own workspace folder is outside every namespace: absent from a root capture, denied through a handle', async ({ port, change }) => {
    change('.maker-workspace/apply-snapshot.json', '{}');
    change('pages-old/legacy.tsx', null);
    change('pages/about.tsx', null);
    const request = { include: [], prefixes: [''] };
    const snapshot = await take(port, request);
    assert.ok(!Object.keys(await contents(snapshot, request)).some((path) => path.toLowerCase().startsWith('.maker-workspace/')));
    if (snapshot.kind === 'handle') assert.deepEqual(await snapshot.read('.maker-workspace/apply-snapshot.json'), { problem: 'denied' });
    await done(snapshot);
  });

  run('a request whose folders overlap, or that names the host\'s own folder, is refused before anything is read', async ({ port }) => {
    await assert.rejects(async () => port.snapshot({ include: [], prefixes: ['pages/', 'pages/sub/'] }), TypeError, 'a folder inside another');
    await assert.rejects(async () => port.snapshot({ include: [], prefixes: ['', 'pages/'] }), TypeError, 'the root holds every folder');
    await assert.rejects(async () => port.snapshot({ include: [], prefixes: ['pages/', 'PAGES/'] }), TypeError, 'one folder spelled twice');
    await assert.rejects(async () => port.snapshot({ include: ['.maker-workspace/apply-snapshot.json'], prefixes: [] }), TypeError);
  }, { misuse: 4 });

  run('handle: outside the captured namespace a read and a listing are denied — never missing, never a partial listing', async ({ port }) => {
    const snapshot = await take(port, { include: ['lib/util.ts'], prefixes: ['pages/'] });
    assert.deepEqual(await snapshot.read('pages-old/legacy.tsx'), { problem: 'denied' });
    assert.deepEqual(await snapshot.list('lib/'), { problem: 'denied' });
    assert.deepEqual(await snapshot.read('pages/nope.tsx'), { problem: 'missing' }, 'inside a listed folder an absent path is missing');
    assert.deepEqual(await snapshot.list('pages/'), { paths: ['pages/about.tsx', 'pages/home.tsx'] });
    await snapshot.release();
  }, { when: forms('handle') });

  run('files: the bytes handed over are the caller\'s own copy', async ({ port }) => {
    const first = await take(port, { include: ['lib/util.ts'], prefixes: [] });
    first.files[0].bytes.fill(0);
    const second = await take(port, { include: ['lib/util.ts'], prefixes: [] });
    assert.equal(text(second.files[0].bytes), SOURCE_FILES['lib/util.ts']);
  }, { when: forms('files') });

  run('handle: a path that is not a canonical logical path is unsafe, and a released handle reads nothing', async ({ port }) => {
    const snapshot = await take(port, { include: [], prefixes: ['pages/'] });
    for (const path of ['../secret', 'pages//home.tsx', 'pages\\home.tsx', '/pages/home.tsx']) {
      const read = await snapshot.read(path);
      assert.deepEqual(read, { problem: 'unsafe' }, path);
    }
    const bytes = (await snapshot.read('pages/home.tsx')).bytes;
    bytes.fill(0);
    assert.equal(text((await snapshot.read('pages/home.tsx')).bytes), SOURCE_FILES['pages/home.tsx'], 'the handle handed out its own bytes');
    await snapshot.release();
    await snapshot.release();
    await assert.rejects(async () => snapshot.read('pages/home.tsx'));
  }, { when: forms('handle'), misuse: 1 });
}

module.exports = { registerSourcesConformance, SOURCE_FILES };
