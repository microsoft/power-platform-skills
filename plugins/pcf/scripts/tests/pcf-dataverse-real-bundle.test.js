'use strict'; // @test area=hosts layer=root kind=behaviour
// REAL BUNDLE: PCF Dataverse reads must traverse the shipped maker SDK, not only a hand-written
// mock. PCF builds the SDK's native families on one connection (makePcfSdk): Records resolves a
// logical name to its entity-set name through metadata before queryRecords hits the wire, and
// Discovery readResource is the governed read of the bound functions PCF needs (a form's draft
// FormXML, a control's registered dependents).

const test = require('node:test');
const assert = require('node:assert/strict');

const { makePcfSdk, findCustomControl, readFormXml, dependentsOf } = require('../lib/pcf-dataverse.js');

function capture(answer = () => undefined) {
  const reads = [];
  const httpClient = {
    get: async (url, options) => {
      const text = String(url);
      reads.push({ url: text, headers: (options && options.headers) || {} });
      const own = answer(text);
      if (own) return own;
      if (/EntityDefinitions\(LogicalName='customcontrol'\)/i.test(text)) {
        return { status: 200, headers: {}, body: { EntitySetName: 'customcontrols', LogicalName: 'customcontrol' } };
      }
      if (/\/customcontrols\?/i.test(text)) {
        return {
          status: 200,
          headers: {},
          body: {
            value: [{
              customcontrolid: '11111111-1111-1111-1111-111111111111',
              name: "Contoso's Star",
              version: '1.0.0',
              componentstate: 0,
              ismanaged: false,
            }],
          },
        };
      }
      if (/RetrieveUnpublished/i.test(text)) {
        return { status: 200, headers: {}, body: { formxml: '<draft />' } };
      }
      if (/RetrieveDependentComponents/i.test(text)) {
        return { status: 200, headers: {}, body: { value: [{ dependentcomponenttype: 60, dependentcomponentobjectid: '22222222-2222-2222-2222-222222222222', dependencytype: 2 }] } };
      }
      return { status: 200, headers: {}, body: {} };
    },
    post: async () => { throw new Error('PCF reads only: no POST is sent'); },
    patch: async () => { throw new Error('PCF reads only: no PATCH is sent'); },
    put: async () => { throw new Error('PCF reads only: no PUT is sent'); },
    delete: async () => { throw new Error('PCF reads only: no DELETE is sent'); },
  };
  return { httpClient, reads };
}

test('REAL BUNDLE: PCF reads record customcontrol query and governed bound-function URLs', async () => {
  const { httpClient, reads } = capture();
  const sdk = await makePcfSdk('https://contoso.crm.dynamics.com', 'unused-workspace', httpClient);

  assert.equal((await findCustomControl(sdk, "Contoso's Star")).id, '11111111-1111-1111-1111-111111111111');
  assert.equal(await readFormXml(sdk, '22222222-2222-2222-2222-222222222222', { layer: 'draft' }), '<draft />');
  assert.deepEqual(await dependentsOf(sdk, '11111111-1111-1111-1111-111111111111'), {
    ok: true,
    rows: [{ type: 60, objectId: '22222222-2222-2222-2222-222222222222' }],
  });

  assert.deepEqual(reads.map((r) => r.url), [
    "https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')?$select=EntitySetName",
    "https://contoso.crm.dynamics.com/api/data/v9.0/customcontrols?$select=customcontrolid%2Cname%2Cversion%2Ccomponentstate%2Cismanaged&$filter=name%20eq%20'Contoso''s%20Star'&$top=2",
    'https://contoso.crm.dynamics.com/api/data/v9.0/systemforms(22222222-2222-2222-2222-222222222222)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formxml',
    'https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveDependentComponents(ObjectId=@o,ComponentType=@t)?@o=11111111-1111-1111-1111-111111111111&@t=66',
  ], 'the same URLs the raw reads sent, one request each');
});

test('REAL BUNDLE: a refused governed read is reported with its status and the server\'s message, not the URL', async () => {
  const { httpClient } = capture((url) => (/RetrieveDependentComponents/.test(url)
    ? { status: 500, headers: {}, body: { error: { code: '0x80040216', message: 'boom' } } }
    : /systemforms\(33333333/.test(url) ? { status: 404, headers: {}, body: {} } : undefined));
  const sdk = await makePcfSdk('https://contoso.crm.dynamics.com', 'unused-workspace', httpClient);

  assert.deepEqual(await dependentsOf(sdk, '11111111-1111-1111-1111-111111111111'), { ok: false, reason: 'HTTP 500: boom' });
  await assert.rejects(readFormXml(sdk, '33333333-3333-3333-3333-333333333333'), (err) => {
    assert.equal(err.message, 'FormXML for 33333333-3333-3333-3333-333333333333 (published) could not be read (HTTP 404)');
    assert.equal(err.cause && err.cause.statusCode, 404);
    return true;
  });
});
