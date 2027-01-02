'use strict'; // @test area=genpage layer=root kind=behaviour
// REAL BUNDLE: a page's file list that holds a null member, or names one file twice, is no evidence about the page's files.
//
// `preparePush(…, { checkRemote: true })` compares the files a page was read with against the list the service answers now. A list with a hole or with two rows
// for one file — equal or conflicting tags, in either order, in another case, or on two pages — must come out `unknown`: never `unchanged`, never a change
// somebody made. The push of such a check sends nothing, and a caller that accepts `unknown` is stopped by the write's own read of the same list, before its write.
// The answers are given over the real `uxagentprojectfiles` GET; the valid lists at the end prove the refusals are about the malformed ones.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test, describe } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { FakeGenPageServer, INSTANCE } = require('../helpers/fake-genpage-server.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));
const { loadVendoredTypeScript } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'typescript-compiler.js'));

const PAGE = 'aaaa1111-2222-4333-8444-555566667777';
const MOVED_TAG = 'W/"999999"';

// A page fetched by the SDK and renamed in the workspace. `answer(pages)` makes the file list answer `pages(<its real rows>)` from then on, one body per page,
// each but the last linking to the next: { value: [row, …], '@odata.nextLink': '<first url>&$skiptoken=1' }.
async function renamedPage() {
  const server = new FakeGenPageServer();
  server.seedPage(PAGE, { name: 'Page' });
  const real = server.http();
  let pages = null;
  const http = Object.assign(Object.create(real), {
    get: async (url, options) => {
      if (!pages || !/\/uxagentprojectfiles\?/.test(url)) return real.get(url, options);
      const link = /[?&]\$skiptoken=(\d+)$/.exec(url);
      const first = link ? url.slice(0, link.index) : url;
      const index = link ? Number(link[1]) : 0;
      const response = await real.get(first, options);
      const bodies = pages(response.body.value.map((row) => ({ ...row })));
      return { ...response, body: { value: bodies[index], ...(index + 1 < bodies.length ? { '@odata.nextLink': `${first}&$skiptoken=${index + 1}` } : {}) } };
    },
  });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('page-remote-check-')), instanceUrl: INSTANCE, httpClient: http, typescript: loadVendoredTypeScript });
  await sdk.initWorkspace();
  await sdk.fetchArtifact('genPage', PAGE);
  await sdk.updateElement('genPage', PAGE, '/name', 'Page, renamed');
  return { server, sdk, answer: (next) => { pages = next; }, savedName: () => server.state.projects.get(PAGE).name };
}
const membership = (check) => check.observations.filter((o) => o.guard === 'membership').map((o) => o.status);
const twice = (rows, change) => ({ ...rows[0], ...change });

const MALFORMED = {
  'one null member and nothing else': () => [[null]],
  'the real rows and a null member': (rows) => [[...rows, null]],
  'a null member on the second page': (rows) => [rows, [null]],
  'a file twice with equal tags': (rows) => [[...rows, twice(rows)]],
  'a file twice, the tag it was read with first': (rows) => [[...rows, twice(rows, { '@odata.etag': MOVED_TAG })]],
  'a file twice, the tag it was read with last': (rows) => [[twice(rows, { '@odata.etag': MOVED_TAG }), ...rows]],
  'a file twice, its id in another case': (rows) => [[...rows, twice(rows, { uxagentprojectfileid: rows[0].uxagentprojectfileid.toUpperCase() })]],
  'a file on two pages': (rows) => [rows, [twice(rows)]],
};
const VALID = {
  'the real rows': (rows) => [rows],
  'the real rows in reverse': (rows) => [[...rows].reverse()],
  'the real rows, one per page': (rows) => rows.map((row) => [row]),
};

describe('a page file list that is no evidence is unknown, and no write follows it', () => {
  for (const [name, pages] of Object.entries(MALFORMED)) test(name, async () => {
    const { server, sdk, answer, savedName } = await renamedPage();
    answer(pages);
    const writes = server.writes().length;
    const prepared = await sdk.preparePush('genPage', PAGE, { checkRemote: true });
    const check = prepared.concurrency;
    assert.deepStrictEqual({ verdict: check.verdict, reason: check.reason, membership: membership(check), changes: check.remoteChanges }, { verdict: 'unknown', reason: 'unreadable', membership: ['readFailed'], changes: undefined });

    const requests = server.requests.length;
    await assert.rejects(sdk.pushPrepared(prepared), { code: 'PUSH_PREPARATION_REMOTE_UNKNOWN' });
    assert.strictEqual(server.requests.length, requests, 'refused on the check alone, with no request');

    // A version conflict is one of the refusals the plugin's session hands back by value (engine/transport/push-result.js) instead of throwing.
    const accepted = await sdk.pushPrepared(prepared, { acceptRemote: ['unknown'] });
    assert.deepStrictEqual([accepted.saved, accepted.shipped, accepted.error.code], [false, false, 'VERSION_CONFLICT']);
    assert.match(accepted.error.message, /the server's file list is no evidence/);
    assert.ok(server.requests.length > requests, 'the accepted push read the list again');
    assert.deepStrictEqual([server.writes().length, savedName()], [writes, 'Page'], 'nothing was written');
  });
});

describe('a page file list that is evidence still compares', () => {
  for (const [name, pages] of Object.entries(VALID)) test(`${name}: unchanged, and the push saves`, async () => {
    const { sdk, answer, savedName } = await renamedPage();
    answer(pages);
    const prepared = await sdk.preparePush('genPage', PAGE, { checkRemote: true });
    assert.deepStrictEqual([prepared.concurrency.verdict, membership(prepared.concurrency)], ['unchanged', ['equal']]);
    assert.strictEqual((await sdk.pushPrepared(prepared)).saved, true);
    assert.strictEqual(savedName(), 'Page, renamed');
  });
  test('one file with a moved tag, listed once: changed', async () => {
    const { sdk, answer } = await renamedPage();
    answer((rows) => [[twice(rows, { '@odata.etag': MOVED_TAG }), ...rows.slice(1)]]);
    assert.strictEqual((await sdk.preparePush('genPage', PAGE, { checkRemote: true })).concurrency.verdict, 'changed');
  });
});
