'use strict'; // @test area=build layer=unit kind=pin
// When the pages phase makes its own page backend (no `opts.genpage`: the command-line route), and when it disposes it, relative to the
// pages lease and the first request. Pinned from the code that makes it with lib/genpage-sdk.js makeGenpageSdk, before the backend's maker
// is handed to the phase through the composition instead: the backend holds a throwaway workspace with every page's source in it, so a
// change in when it is made, which arguments make it, or who disposes it and when — before the lease is released, after the last request —
// is a behaviour change to explain, not a test to update. Whoever changes where the maker comes from changes only `withMaker` below.
//
// What is pinned, per case, in one sequence: the maker's call (its environment and the option names it is handed), the workspace and
// lease calls, the backend's requests, its disposal, every warning (where it falls among those), the lease's release, and the halt (its code
// and text). The page readers are a reader that is never asked: none of these cases has a page to read.
const test = require('node:test');
const assert = require('node:assert/strict');

const GENPAGE_SDK = require.resolve('../lib/genpage-sdk.js');
const PAGES = require.resolve('../lib/build-writer/pages.js');

// Loads the pages phase over a stand-in for the backend's maker. The phase binds the maker when it is loaded, so it is loaded again here.
function withMaker(maker) {
  const real = require(GENPAGE_SDK);
  const saved = require.cache[GENPAGE_SDK];
  require.cache[GENPAGE_SDK] = { ...saved, exports: { ...real, makeGenpageSdk: maker } };
  delete require.cache[PAGES];
  try { return require(PAGES).pagesPhase; } finally { require.cache[GENPAGE_SDK] = saved; delete require.cache[PAGES]; }
}

const ENV = 'https://contoso.crm.dynamics.com';
const LISTING_FAILED = { ok: false, error: 'the page listing answered 503', cause: { status: 503 } };

function run(c) {
  const events = [];
  const backend = (made) => ({
    async enumerateEnv() { events.push([`${made}.enumerateEnv`]); return c.listing || LISTING_FAILED; },
    async dispose() { events.push([`${made}.dispose`]); return { left: c.left || [] }; },
  });
  const pagesPhase = withMaker((env, options) => { events.push(['makeGenpageSdk', env, Object.keys(options).sort()]); return backend('made'); });
  const leases = {
    workspaceOf: (opts) => { events.push(['leases.workspaceOf']); return opts.workspaceDir; },
    acquirePages: (dir, appUnique) => {
      events.push(['leases.acquirePages', dir, appUnique]);
      if (c.locked) throw Object.assign(new Error('another build holds the pages lock'), { code: 'pages-locked' });
      return { release: () => events.push(['lease.release']) };
    },
  };
  const callInputs = {
    spec: { schemaVersion: 2, solution: { publisherPrefix: 'contoso' }, app: { name: 'Tickets' }, pages: [] },
    opts: {
      env: ENV, workspaceDir: '/ws', warn: (line) => events.push(['warn', line]), throttle: {}, publicationBarrier: {}, transport: { retries: 1 },
      ...(c.lent ? { genpage: backend('lent') } : {}),
    },
    provision: {},
    phases: ['pages'],
    has: () => true,
    ...(c.bound ? { bound: true } : {}),
    ports: { leases, stores: { pageOwnership: {} }, diagnostics: { line: () => {} }, files: {}, hash: {}, pageViews: { guessedPageViews: () => events.push(['pageViews.guessedPageViews']) } },
  };
  const attemptState = { result: { created: c.noApp ? {} : { app: 'app-1' } } };
  return pagesPhase(callInputs, attemptState).then(
    () => ({ events }),
    (error) => ({ events, halt: { code: error.code, message: error.message } }),
  );
}

const CASES = {
  'made before the requires-app halt, which leaves it undisposed and takes no lease': { noApp: true },
  'made before the lease; a lease another build holds leaves it undisposed': { locked: true },
  'made, leased, asked, then disposed before the lease is released': {},
  'a workspace it could not remove is warned about, before the lease is released': { left: ['/tmp/genpage-x1'] },
  'a lent backend is not made, and not disposed by the phase': { lent: true },
  'on the engine route the lent backend is disposed, before the lease is released': { lent: true, bound: true },
};

const EXPECTED = {
  'made before the requires-app halt, which leaves it undisposed and takes no lease': {
    events: [['makeGenpageSdk', ENV, ['publicationBarrier', 'retries', 'throttle']]],
    halt: { code: 'pages-requires-app', message: 'pages phase requires the app (app-shell) in the same run — the app id is not carried across invocations. Re-run a FULL build (do not use --from pages).' },
  },
  'made before the lease; a lease another build holds leaves it undisposed': {
    events: [['makeGenpageSdk', ENV, ['publicationBarrier', 'retries', 'throttle']], ['leases.workspaceOf'], ['leases.acquirePages', '/ws', 'contoso_tickets']],
    halt: { code: 'pages-locked', message: 'another build holds the pages lock' },
  },
  'made, leased, asked, then disposed before the lease is released': {
    events: [['makeGenpageSdk', ENV, ['publicationBarrier', 'retries', 'throttle']], ['leases.workspaceOf'], ['leases.acquirePages', '/ws', 'contoso_tickets'], ['made.enumerateEnv'], ['made.dispose'], ['lease.release']],
    halt: { code: 'pages-existence-failed', message: 'generative-page existence enumeration failed — refusing to (re)create pages against an unknown page set: the page listing answered 503' },
  },
  'a workspace it could not remove is warned about, before the lease is released': {
    events: [['makeGenpageSdk', ENV, ['publicationBarrier', 'retries', 'throttle']], ['leases.workspaceOf'], ['leases.acquirePages', '/ws', 'contoso_tickets'], ['made.enumerateEnv'], ['made.dispose'], ['warn', 'the page workspace could not be removed, so page source may be left on disk: /tmp/genpage-x1 — delete the folder by hand'], ['lease.release']],
    halt: { code: 'pages-existence-failed', message: 'generative-page existence enumeration failed — refusing to (re)create pages against an unknown page set: the page listing answered 503' },
  },
  'a lent backend is not made, and not disposed by the phase': {
    events: [['leases.workspaceOf'], ['leases.acquirePages', '/ws', 'contoso_tickets'], ['lent.enumerateEnv'], ['lease.release']],
    halt: { code: 'pages-existence-failed', message: 'generative-page existence enumeration failed — refusing to (re)create pages against an unknown page set: the page listing answered 503' },
  },
  'on the engine route the lent backend is disposed, before the lease is released': {
    events: [['leases.workspaceOf'], ['leases.acquirePages', '/ws', 'contoso_tickets'], ['lent.enumerateEnv'], ['lent.dispose'], ['lease.release']],
    halt: { code: 'pages-existence-failed', message: 'generative-page existence enumeration failed — refusing to (re)create pages against an unknown page set: the page listing answered 503' },
  },
};

for (const [name, c] of Object.entries(CASES)) {
  test(`the pages phase's page backend: ${name}`, async () => {
    assert.deepStrictEqual(await run(c), EXPECTED[name]);
  });
}
