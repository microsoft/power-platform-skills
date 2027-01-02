'use strict'; // @test area=teardown layer=root kind=behaviour
// A proxy between the command line and Dataverse can answer a delete with a page of its own. Dataverse says each refusal with a code, and such a page has none: it does
// not say that the thing is gone, so a clean-up that meets one is not done.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { answer } = require('../helpers/publish-once-env.js');
const { deleteRuleRow } = require('../../../../../../plugins/model-apps/engine/teardown/rule-delete.js');

const PAGE = (statusCode, text) => () => ({ statusCode, headers: { 'content-type': 'text/html' }, body: `<html><body>${text}</body></html>` });
const PAGES = [PAGE(404, 'Not Found'), PAGE(400, 'Bad Request - the host was not found'), PAGE(403, 'The page does not exist')];
const GONE = () => answer(404, '0x80040217', 'contoso_tag With Id = 1 Does Not Exist');
const SPEC = {
  schemaVersion: 1, languageCode: 1033, solution: { uniqueName: 'ContosoDesk', displayName: 'Contoso Desk', publisherPrefix: 'contoso' }, app: { name: 'Desk' },
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_project', title: 'Projects' }] }] }] },
  entities: [{ schemaName: 'contoso_Project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_Name', displayName: 'Name' }, columns: [] }],
};

// A teardown of a built app whose delete of the table is answered by `how`, before or after the environment carried it out.
async function tornDown(how, { done = false } = {}) {
  const org = createLifecycleOrg({});
  const request = org.request.bind(org);
  let met = null;
  org.request = async (sent) => {
    if (met === null || sent.method !== 'DELETE' || !/\/EntityDefinitions\(/.test(sent.url)) return request(sent);
    met += 1;
    if (done) await request(sent);
    return how();
  };
  const harness = createLifecycleHarness(org, makeTempDir('in-between-'));
  assert.equal((await harness.build(SPEC, { verify: false, sampleData: false })).result.ok, true);
  met = 0;
  const { result, log } = await harness.teardown(SPEC);
  return { ok: result.ok, met, isThere: org.metadata.tables.has('contoso_project'), log: log.join('\n') };
}

test('a proxy answers the delete of a table: the teardown does not say that the table is gone', async () => {
  for (const how of PAGES) {
    const { ok, met, isThere } = await tornDown(how);
    assert.deepEqual([ok, met > 0, isThere], [false, true, true]);
  }
});

test('Dataverse itself says that it is gone: that is done, as before', async () => {
  const { ok, isThere } = await tornDown(GONE, { done: true });
  assert.deepEqual([ok, isThere], [true, false]);
});

const failed = (statusCode, cause) => Object.assign(new Error(`HTTP ${statusCode} from https://contoso.crm.dynamics.com/api/data/v9.0/x: ${typeof cause === 'string' ? cause : cause.error.message}`), { code: 'CONNECTION_ERROR', statusCode, cause });
test('a rule whose delete is sent again: gone by Dataverse\'s own 404 alone', async () => {
  const id = '11111111-2222-4333-8444-555555555555';
  const lost = failed(500, { error: { code: '0x80040251', message: 'There is no active transaction.' } });
  const run = (body) => deleteRuleRow({
    deleteRecord: async () => { throw lost; },
    dataverse: { apiUrl: (path) => path, get: async () => ({ status: 200, body: { value: [{ workflowid: id, statecode: 0, '@odata.etag': 'W/"7"' }] } }), delete: async () => ({ status: 404, body }) },
  }, { id, version: 'W/"7"' }, { wait: { wait: async () => {} }, isLost: (error) => error === lost, resends: 1 });
  await run({ error: { code: '0x80040217', message: 'workflow Does Not Exist' } });
  await assert.rejects(run('<html><body>Not Found</body></html>'), /HTTP 404/);
});
