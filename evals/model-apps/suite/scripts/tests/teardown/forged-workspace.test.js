'use strict'; // @test area=teardown layer=root kind=behaviour
// A workspace somebody else wrote names a page of another app as this app's (engine/state/page-ownership-records.js, THE SECOND PROOF). A record in it makes a
// teardown delete a page only when this user's own account, outside the workspace, knows the page, or the app's page manifest in the environment lists it under the
// same key. Each kind of record is forged here as anybody can write one: well formed, under its right name. The same records made by this user's build delete as before.
const { ownConfigDir, makeTempDir } = require('../helpers/temp-dirs.js');
ownConfigDir();
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { runTeardown, KIND_HANDLERS } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
const { previewTeardown } = require('../../../../../../plugins/model-apps/engine/teardown/preview.js');
const { recordName, environmentFingerprint } = require('../../../../../../plugins/model-apps/engine/features/pages/ownership-records.js');
const { teardownPageReaders } = require('../../../../../../plugins/model-apps/scripts/host/teardown-records.js');
const { recordPageCreation, recordPagePending, recordPageTeardown } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { ENV, APP_UNIQUE, pageSpec, pageWorld } = require('../helpers/page-teardown-world.js');

const PAGE = '77777777-7777-4777-8777-777777777777';
const OTHER_PAGE = '88888888-8888-4888-8888-888888888888';
const SOURCE = 'c'.repeat(64);
const KINDS = {
  created: (dir, id) => recordPageCreation(dir, APP_UNIQUE, 'overview', id, 'Overview', ENV),
  teardown: (dir, id) => recordPageTeardown(dir, APP_UNIQUE, [{ id, key: 'overview', name: 'Overview' }], ENV),
  pending: (dir, id) => recordPagePending(dir, APP_UNIQUE, 'overview', id, 'Overview', ENV, SOURCE),
};
const forged = (kind) => (dir, id) => {
  const record = { schemaVersion: 2, kind, appUniqueName: APP_UNIQUE, key: 'overview', pageId: id, name: 'Overview', environmentFingerprint: environmentFingerprint(ENV), ...(kind === 'pending' ? { sourceSha256: SOURCE } : {}) };
  fs.writeFileSync(path.join(dir, recordName(record)), JSON.stringify(record));
};
// The command line's apply (with the engine's readers), a caller's with the workspace read directly, and the preview.
const ROUTES = {
  'the apply': (dir, world, spec) => runTeardown(spec, { apply: true, workspaceDir: dir, env: ENV, pageReaders: teardownPageReaders({ env: ENV, spec, workspaceDir: dir }) }, { sdk: world.sdk, warn: () => {} }),
  'the apply with no readers handed': (dir, world, spec) => runTeardown(spec, { apply: true, workspaceDir: dir, env: ENV }, { sdk: world.sdk, warn: () => {} }),
  'the preview': (dir, world, spec) => previewTeardown(spec, { sdk: world.sdk, readers: teardownPageReaders({ env: ENV, spec, workspaceDir: dir }), handlers: KIND_HANDLERS }),
};
async function teardown(route, write, id, world = {}) {
  const dir = path.join(makeTempDir('forged-workspace-'), 'workspace');
  fs.mkdirSync(dir);
  write(dir, id);
  const env = pageWorld({ pages: [{ id, name: 'Overview' }], ...world });
  const result = await ROUTES[route](dir, env, pageSpec());
  const lines = route === 'the preview' ? result.plan : [...(result.deleted.genpage || []).map((page) => `${page} (would delete)`), ...result.skipped];
  return { gone: lines.some((line) => line.includes(id) && line.endsWith('(would delete)')), kept: lines.find((line) => line.includes(id) && /kept/.test(line)), result };
}

for (const route of Object.keys(ROUTES)) {
  for (const kind of Object.keys(KINDS)) {
    test(`${route}: a "${kind}" record this user's builds did not write deletes no page, and says what to do`, async () => {
      const seen = await teardown(route, forged(kind), PAGE);
      assert.equal(seen.gone, false, JSON.stringify(seen.result));
      assert.match(seen.kept, /neither this user's own record on this machine nor the app's page manifest confirms that .*delete it there if it is this app's, and run the teardown again/);
    });
    test(`${route}: the "${kind}" record of this user's own build deletes its page as before`, async () => {
      assert.equal((await teardown(route, KINDS[kind], OTHER_PAGE)).gone, true);
    });
  }
  test(`${route}: a receipt from another machine or an older version counts when the app's manifest lists the page under its key, and only then`, async () => {
    // The first is deleted on that proof, and is then in the account: each case has a page of its own.
    const [listed, other] = [randomUUID(), randomUUID()];
    const manifest = (key, pageId) => ({ manifest: [{ key, name: 'Overview', pageId }] });
    assert.equal((await teardown(route, forged('created'), listed, manifest('overview', listed))).gone, true);
    assert.equal((await teardown(route, forged('created'), other, manifest('detail', other))).gone, false);
  });
}

// A page of another app that this app's navigation shows, or that somebody put there: without the record it is no page of the teardown at all.
for (const route of Object.keys(ROUTES)) {
  test(`${route}: a page in the app's navigation that only a record of somebody else's workspace names is kept; the record of this user's own build, or the manifest, deletes it`, async () => {
    for (const kind of Object.keys(KINDS)) {
      const id = randomUUID();
      const seen = await teardown(route, forged(kind), id, { navigation: [id] });
      assert.equal(seen.gone, false, `${kind}: ${JSON.stringify(seen.result)}`);
      assert.match(seen.kept, /neither this user's own record on this machine nor the app's page manifest confirms that/);
      const own = randomUUID();
      assert.equal((await teardown(route, KINDS[kind], own, { navigation: [own] })).gone, true, kind);
    }
    const [listed, otherKey] = [randomUUID(), randomUUID()];
    assert.equal((await teardown(route, forged('created'), listed, { navigation: [listed], manifest: [{ key: 'overview', name: 'Overview', pageId: listed }] })).gone, true);
    assert.equal((await teardown(route, forged('created'), otherKey, { navigation: [otherKey], manifest: [{ key: 'detail', name: 'Detail', pageId: otherKey }] })).gone, true, 'the manifest names it itself, whatever the record says');
    assert.equal((await teardown(route, () => {}, randomUUID(), { navigation: [PAGE] })).gone, false);
  });
}

test('a page adopted on the word of a record this account does not know stays unknown to it', async () => {
  const id = '99999999-9999-4999-8999-999999999991';
  const seen = await teardown('the apply', (dir) => recordPageCreation(dir, APP_UNIQUE, 'overview', id, 'Overview', ENV, { ownWork: false }), id);
  assert.equal(seen.gone, false);
});
