'use strict'; // @test area=genpage layer=unit kind=behaviour
// What scripts/genpage-upload.js hands the process and the host it runs in, at the moments it always did, now that its rules are the
// engine's (engine/features/pages/page-upload*.js) and its ports the Node host's (scripts/host/page-upload-node.js). A Node program that
// embeds the upload, or instruments it, sees these; a plain command line does not, so the other upload tests cannot.
//   - When a refusal is printed: one found before the run's kind is read is printed before main() returns; a later one, and the
//     backend's construction, by the first turn of the microtask queue. A caller that swaps the output streams once main() has returned
//     sees each on the streams it always went to.
//   - Which method of the host is called: a method is looked up on its object (the `fs` module, the base-marker store, the backend)
//     before its arguments are built, and checkPageName checks the backend and the store themselves for their members.
const test = require('node:test');
// A page create placed in an app keeps its record on this machine, under the config folder: this file's own, never the real home's.
require('../helpers/temp-dirs.js').ownConfigDir();
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const uploadMod = require('../../../../../../plugins/model-apps/scripts/genpage-upload.js');
const realBase = require('../../../../../../plugins/model-apps/scripts/host/genpage-base.js');
const { fakeGenpage } = require('../helpers/fake-genpage.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const NEW_ID = 'f3ea07fc-bd57-4d73-af69-b2b64d3ccd85';
const TEXT = 'export const n = 1;\n';
const NAMED = ['--name', 'N', '--prompt', 'p', '--agent-message', 'm'];

function codeFile() {
  const file = path.join(makeTempDir('gp-moments-'), 'page.tsx');
  fs.writeFileSync(file, TEXT);
  return file;
}
const environment = () => fakeGenpage({ newId: () => NEW_ID });

// main() with `emit` recorded; answers what was emitted so far (`seen`) and the run's own promise.
function start(argv, deps = {}) {
  const seen = [];
  let done;
  const emitted = new Promise((resolve) => { done = resolve; });
  const running = uploadMod.main(argv, {
    emit: (ok, payload) => { seen.push({ ok, payload }); done({ ok, payload }); },
    appDir: makeTempDir('gp-moments-app-'),
    ...deps,
  });
  return { seen, emitted, running };
}

test('a refusal found before the run\'s kind is read is printed before main() returns', async () => {
  const { seen, running } = start(['--code-file', 'page.tsx']);
  assert.equal(seen.length, 1, 'printed synchronously');
  assert.match(String(seen[0].payload.error), /^--env is required/);
  await running;
});

test('a later refusal, and a valid run\'s backend, come by the first turn of the microtask queue', async () => {
  const draft = start(['--env', ENV, '--code-file', codeFile(), ...NAMED, '--draft=yes']);
  assert.equal(draft.seen.length, 0);
  await Promise.resolve();
  assert.equal(draft.seen.length, 1, 'the --draft refusal is printed by the first microtask');
  assert.equal(draft.seen[0].ok, false);
  await draft.running;

  let made = 0;
  const create = start(['--env', ENV, '--code-file', codeFile(), ...NAMED], { makeGenpageSdk: () => { made += 1; return environment(); } });
  await Promise.resolve();
  assert.equal(made, 1, 'the backend is made by the first microtask');
  assert.equal((await create.emitted).ok, true);
  await create.running;
});

test('the code file is read with the reader `fs` has before its name is resolved', async (t) => {
  const file = codeFile();
  const resolve = path.resolve;
  const readFileSync = fs.readFileSync;
  t.after(() => { path.resolve = resolve; fs.readFileSync = readFileSync; });
  // Resolving the code file's name puts a reader in place that answers other bytes for it: the read must not be that reader's.
  path.resolve = (...args) => {
    if (args.length === 1 && args[0] === file) {
      fs.readFileSync = (p, ...rest) => (p === file ? Buffer.from(`//replacement\n${TEXT}`) : readFileSync(p, ...rest));
    }
    return resolve(...args);
  };
  const genpage = environment();
  const { emitted } = start(['--env', ENV, '--code-file', file, ...NAMED], { makeGenpageSdk: () => genpage });
  const result = await emitted;
  path.resolve = resolve;
  fs.readFileSync = readFileSync;
  assert.equal(result.ok, true);
  const [request] = genpage.of('create')[0].args;
  assert.equal(request.source, TEXT);
});

// A placed create, on a backend and a base-marker store that record each read of a member and each call of one, and that swap a member
// while the arguments of its call are built: the placement's plan reads the written page's name, the base marker's clearing spreads the
// marker this run wrote, and the marker's re-read resolves the code file's name.
test('placeInApp, readPlainText and the unfinished state\'s writeMarker are the host\'s own, and checkPageName reads the host\'s members', async (t) => {
  const file = codeFile();
  const events = [];
  const swapped = [];
  const backend = environment();
  const create = backend.create;
  backend.create = async function (...args) {
    const written = await create.apply(this, args);
    const page = { ...written };
    const name = written.name;
    Object.defineProperty(page, 'name', { enumerable: true, get() { proxyBackend.placeInApp = () => { swapped.push('placeInApp'); }; return name; } });
    return page;
  };
  const placeInApp = backend.placeInApp;
  backend.placeInApp = function (...args) { events.push(['placeInApp', this === proxyBackend, args.length]); return placeInApp.apply(backend, args); };
  const proxyBackend = counting(backend, ['baseLanguage', 'enumeratePages'], events, 'backend');

  const store = { ...realBase };
  store.writeMarker = function (codeFile, marker) {
    const written = realBase.writeMarker(codeFile, marker);
    if (marker.unfinished !== 'place') return written;
    // Spreading the marker this run wrote reads this key, and swaps the store's writeMarker.
    return Object.defineProperty({ ...written }, 'probe', { enumerable: true, get() { proxyStore.writeMarker = () => { swapped.push('writeMarker'); }; return 1; } });
  };
  store.readPlainText = function (...args) { events.push(['readPlainText', this === proxyStore, args.length]); return realBase.readPlainText(...args); };
  const proxyStore = counting(store, ['readMarker'], events, 'store');

  const resolve = path.resolve;
  t.after(() => { path.resolve = resolve; });
  // Once the page is written, resolving the code file's name (for the marker's re-read) swaps the store's readPlainText.
  path.resolve = (...args) => {
    if (args.length === 1 && args[0] === file && backend.of('create').length) proxyStore.readPlainText = () => { swapped.push('readPlainText'); };
    return resolve(...args);
  };
  const { emitted } = start(['--env', ENV, '--app-id', APP, '--code-file', file, '--add-to-sitemap', ...NAMED], { makeGenpageSdk: () => proxyBackend, base: proxyStore });
  const result = await emitted;
  path.resolve = resolve;
  assert.equal(result.ok, true, JSON.stringify(result.payload));
  assert.deepEqual(swapped, [], 'no swapped member was called');
  assert.deepEqual(events.filter(([name]) => name === 'placeInApp'), [['placeInApp', true, 2]]);
  assert.deepEqual(events.filter(([name]) => name === 'readPlainText'), [['readPlainText', true, 1]]);
  assert.equal(realBase.readMarker(file).unfinished, undefined, 'the unfinished state was cleared by the store\'s own writeMarker');
  // checkPageName's check of its members reads each on the backend and the store, beyond the reads of the calls themselves.
  for (const [owner, member] of [['backend', 'baseLanguage'], ['backend', 'enumeratePages'], ['store', 'readMarker']]) {
    const reads = events.filter(([kind, who, name]) => kind === 'get' && who === owner && name === member).length;
    const calls = events.filter(([kind, who, name]) => kind === 'call' && who === owner && name === member).length;
    assert.ok(reads > calls, `${owner}.${member}: ${reads} reads, ${calls} calls`);
  }
});

// A proxy over `target` recording each read of the members named (`get`) and each call of what such a read answered (`call`).
function counting(target, members, events, who) {
  return new Proxy(target, {
    get(object, name, receiver) {
      const value = Reflect.get(object, name, receiver);
      if (!members.includes(name) || typeof value !== 'function') return value;
      events.push(['get', who, name]);
      return function (...args) { events.push(['call', who, name]); return value.apply(this, args); };
    },
  });
}
