'use strict';
// The platform stamps a view's own id into its stored fetchxml (engine/contract/platform-stamps.js). create-one
// proves a create and a publish by comparing the row it reads with the body it sent, so an environment port that
// hands it the raw row never proves a view; one that maps the row back through `withoutPlatformStamps` does, and a
// stamp of ANOTHER id still fails the proof.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createOneOperation } = require('../operations/create-one.js');
const { withoutPlatformStamps } = require('../contract/platform-stamps.js');
const { createNodeFilesJournal, jsonFamily } = require('../../scripts/lib/journal-node-files.js');
const { makeTempDir } = require('../../scripts/tests/helpers/temp-dirs.js');
const { createFakeDataverse } = require('../../scripts/tests/helpers/fake-dataverse.js');
const { ENTITY, KEY, BODY, ID, sha256Hex, idOf, environmentOver } = require('./helpers/create-one-fixture.js');

// The fake echoes the body; this makes its reads answer as the platform does, with `savedqueryid="<stampId>"` added
// to the root <fetch>.
function stampingEnvironment(env, stampId) {
  const stamp = (row) => row && { ...row, fetchxml: row.fetchxml.replace(/^<fetch\b/, `<fetch savedqueryid="${stampId}"`) };
  return { ...env, async readSaved(id) { return stamp(await env.readSaved(id)); }, async readPublished(id) { return stamp(await env.readPublished(id)); } };
}
const unstamped = (env) => ({
  ...env,
  async readSaved(id) { return withoutPlatformStamps('savedquery', await env.readSaved(id), id); },
  async readPublished(id) { return withoutPlatformStamps('savedquery', await env.readPublished(id), id); },
});
const run = (environment) => createOneOperation({
  journal: createNodeFilesJournal({ workspaceDir: makeTempDir('create-one-stamp-'), family: jsonFamily({ prefix: 'create-one.' }) }),
  environment, idOf, sha256Hex, now: () => 0, kind: 'view',
})({ key: KEY, entity: ENTITY, body: BODY });

test('a raw stamped read never proves the view: the publish is sent once and the record holds', async () => {
  const dv = createFakeDataverse();
  const out = await run(stampingEnvironment(environmentOver(dv), ID));
  assert.equal(out.status, 'held');
  assert.match(out.reason, /published layer does not show the intended content/);
});

test('the own-id stamp mapped out proves the view and the record settles published', async () => {
  const dv = createFakeDataverse();
  const out = await run(unstamped(stampingEnvironment(environmentOver(dv), ID.toUpperCase())));
  assert.deepEqual(out, { status: 'published', id: ID });
});

test('a stamp naming another id is content, and still fails the proof', async () => {
  const dv = createFakeDataverse();
  const out = await run(unstamped(stampingEnvironment(environmentOver(dv), '00000000-0000-4000-8000-000000000001')));
  assert.equal(out.status, 'held');
});

test('withoutPlatformStamps leaves other kinds, other elements and absent rows alone', () => {
  const fetchxml = `<fetch savedqueryid="${ID}"><entity name="a"/></fetch>`;
  assert.deepEqual(withoutPlatformStamps('systemform', { fetchxml }, ID), { fetchxml });
  const inner = `<fetch><entity name="a" savedqueryid="${ID}"/></fetch>`;
  assert.equal(withoutPlatformStamps('savedquery', { fetchxml: inner }, ID).fetchxml, inner);
  assert.equal(withoutPlatformStamps('savedquery', null, ID), null);
  assert.equal(withoutPlatformStamps('savedquery', { fetchxml: `<fetch version="1.0" savedqueryid="{${ID.toUpperCase()}}">x</fetch>` }, ID).fetchxml, '<fetch version="1.0">x</fetch>');
});
