'use strict'; // @test area=build layer=unit kind=behaviour
// The pages phase the engine now holds (engine/build/writer/pages.js) in a bare V8 context (engine/tests/helpers/bare-vm.js: no Node
// built-in, no require outside engine/), over the in-memory writer ports (helpers/memory-writer-ports.js) and a page backend double made
// by the composition's maker (`callInputs.defaults.genpageSdk`), does what it does under Node over the same ports: when it makes the
// backend and with what, the workspace and pages lease calls, the backend's requests, its disposal, the left-on-disk warning, the lease's
// release and the halt — each case of scripts/tests/build/pages-backend-lifetime.test.js, the pin of that order — and, past a listing that
// answered, the provision SDK's reads of the app's sitemap and page manifest up to the halts they raise; a composition that handed no
// maker is refused before the workspace or the lease is touched. Creating a page is the create part's (pages-create-bare.test.js).
// Traces cross realms, so they are compared as JSON text.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');
const node = require('../../../../../../plugins/model-apps/engine/build/writer/pages.js');
const { takeWriterDefaults } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');

const ENV = 'https://contoso.crm.dynamics.com';
const LISTING_FAILED = { ok: false, error: 'the page listing answered 503', cause: { status: 503 } };
const text = (value) => JSON.stringify(value, null, 1);

const CASES = {
  'the requires-app halt': { noApp: true },
  'a pages lease another build holds': { locked: true },
  'made, leased, asked, disposed': {},
  'a workspace the backend could not remove': { left: ['/memory/genpage-x1'] },
  'a lent backend': { lent: true },
  'a lent backend on the engine route': { lent: true, bound: true },
  'a composition that handed no page backend maker': { noMaker: true },
  // Past a listing that answered: the app's sitemap and the page manifest are read through the provision SDK.
  'a sitemap that cannot be read': { listed: true, provision: { appmodule: 'fails' }, halt: 'pages-sitemap-read-failed' },
  'a page manifest that cannot be parsed': { listed: true, provision: {}, halt: 'pages-manifest-corrupt' },
};

async function trace(pagesPhase, c) {
  const events = [];
  const { ports, lines } = createMemoryWriterPorts();
  const { leases } = ports;
  if (c.locked) leases.acquirePages('/memory/ws', 'contoso_tickets');
  const backend = (made) => ({
    async enumerateEnv() { events.push([`${made}.enumerateEnv`]); return c.listed ? { ok: true, pages: [], names: [] } : LISTING_FAILED; },
    async dispose() { events.push([`${made}.dispose`]); return { left: c.left || [] }; },
  });
  const recorded = Object.freeze({
    ...leases,
    workspaceOf: (opts) => { events.push(['leases.workspaceOf']); return leases.workspaceOf(opts); },
    acquirePages: (dir, appUnique, options) => {
      events.push(['leases.acquirePages', dir, appUnique]);
      const lease = leases.acquirePages(dir, appUnique, options);
      return { release: () => { events.push(['lease.release']); return lease.release(); } };
    },
  });
  // The provision SDK's reads (lib queryRecords shape), answered by table: an app, its sitemap component and sitemap, and a manifest whose
  // content is base64 of text that is not a manifest.
  const ANSWERS = {
    appmodule: [{ appmoduleid: '00000000-0000-0000-0000-0000000000a1', appmoduleidunique: '00000000-0000-0000-0000-0000000000a2' }],
    appmodulecomponent: [{ objectid: '00000000-0000-0000-0000-0000000000a3', componenttype: 62 }],
    sitemap: [{ sitemapxml: '<SiteMap><Area Id="main"><Group Id="g"><SubArea Id="s" Entity="account" /></Group></Area></SiteMap>' }],
    webresource: [{ webresourceid: '00000000-0000-0000-0000-0000000000a4', content: 'bm90IGEgbWFuaWZlc3Q=' }],
  };
  const provision = c.provision ? {
    async queryRecords(table, query) {
      events.push(['provision.queryRecords', table, query.filter]);
      if (c.provision[table] === 'fails') throw Object.assign(new Error(`the ${table} read answered 500`), { statusCode: 500 });
      return ANSWERS[table] || [];
    },
  } : {};
  const callInputs = {
    spec: { schemaVersion: 2, solution: { publisherPrefix: 'contoso' }, app: { name: 'Tickets' }, pages: [] },
    opts: {
      env: ENV, workspaceDir: '/memory/ws', warn: (line) => events.push(['warn', line]), throttle: {}, publicationBarrier: {}, transport: { retries: 1 },
      ...(c.lent ? { genpage: backend('lent') } : {}),
    },
    provision,
    phases: ['pages'],
    has: () => true,
    ...(c.bound ? { bound: true } : {}),
    ports: { ...ports, leases: recorded },
    // A composition that handed none is refused where the phase would make the backend (engine/ports/writer.js WRITER_DEFAULTS_WHEN_USED).
    defaults: c.noMaker ? takeWriterDefaults('runSdkBuild', { publicationBarrier: () => ({}), commandStateObserver: () => ({}) }) : Object.freeze({ genpageSdk: (env, options) => { events.push(['genpageSdk', env, Object.keys(options).sort()]); return backend('made'); } }),
  };
  const attemptState = { result: { created: c.noApp ? {} : { app: 'app-1' } }, unconfirmedWebResources: { idOf: (name) => { events.push(['unconfirmedWebResources.idOf', name]); return undefined; } } };
  let halt = null;
  try {
    await pagesPhase(callInputs, attemptState);
  } catch (error) {
    halt = { code: error.code, phase: error.phase, message: error.message };
  }
  return text({ events, halt, lines: lines() });
}

test('in bare V8 over the memory writer ports, the pages phase makes, leases, asks, disposes and warns as it does under Node', async () => {
  const bare = loadBare({ pages: 'build/writer/pages.js' }).exports.pages;
  for (const [name, c] of Object.entries(CASES)) {
    const underNode = await trace(node.pagesPhase, c);
    assert.equal(await trace(bare.pagesPhase, c), underNode, name);
    const { events, halt } = JSON.parse(underNode);
    // The case itself, so a trace that went the same wrong way in both still fails.
    assert.equal(events.some(([e]) => e === 'genpageSdk'), !c.lent && !c.noMaker, `${name}: the composition's maker makes the backend unless one is lent`);
    assert.equal(halt.code, c.halt || (c.noMaker ? 'PORT_MISSING' : c.noApp ? 'pages-requires-app' : c.locked ? 'pages-locked' : 'pages-existence-failed'), name);
    if (c.listed) assert.ok(events.some(([e]) => e === 'provision.queryRecords') && events.some(([e]) => e === 'lease.release') && events.some(([e]) => e === 'made.dispose'), `${name}: read past the listing, then the lease let go and the backend disposed`);
    if (c.noMaker) assert.deepEqual([events, halt.message], [[], 'runSdkBuild: the host must supply genpageSdk'], `${name}: refused before the workspace, the lease or a request`);
    if (c.left) assert.ok(events.some(([e, line]) => e === 'warn' && line.includes(c.left[0])), `${name}: the folder left is said`);
  }
});
