'use strict';
// The library's Node sources over each input kind their engine replacements must keep apart (managed-feature-contract-golden.test.js):
// the workflow gate's body hash, request classification, batch parsing and API path, and the dashboard receipt rules' error code,
// JSON body and operation path.
const FLOWS = 'https://contoso.crm.dynamics.com/api/data/v9.2/workflows';
const URL_W = 'https://contoso.crm.dynamics.com/api/data/v9.2/workflows(11111111-1111-4111-8111-111111111111)';
const BAD_UTF8 = [...Buffer.from('{"workflowid":"11111111-1111-4111-8111-111111111111","name":"'), 0xff, 0xfe, 0x22, 0x7d]; // the name is <ff fe>
const outcome = (fn) => { try { const v = fn(); return { value: v === undefined ? null : JSON.parse(JSON.stringify(v)) }; } catch (e) { return { threw: e.code || e.name }; } };

function nodeSources() {
  const W = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
  const A = require('../../../../../../plugins/model-apps/scripts/host/dashboard-create-answers.js');
  const bodies = {
    text: '{"workflowid":"11111111-1111-4111-8111-111111111111","name":"x"}',
    buffer: Buffer.from('{"workflowid":"11111111-1111-4111-8111-111111111111","name":"x"}'),
    bytes: new Uint8Array(Buffer.from('{"workflowid":"11111111-1111-4111-8111-111111111111","name":"x"}')),
    badUtf8: Buffer.from(BAD_UTF8),
    badUtf8Bytes: new Uint8Array(BAD_UTF8),
    dvError: Buffer.from('{"error":{"code":"0x80040203"}}'),
    dvErrorBytes: new Uint8Array(Buffer.from('{"error":{"code":"0x80040203"}}')),
  };
  const out = { hash: [], classify: {}, apiPath: [], errorCode: {}, jsonObject: {}, operationPath: [] };
  for (const value of [{ b: 2, a: 1 }, { a: '\ud800' }, { a: 'é😀' }, 'text', null, []]) out.hash.push(outcome(() => W.requestBodySha256(value)));
  for (const [name, body] of Object.entries(bodies)) {
    out.classify[name] = outcome(() => W.classifyWorkflowRequest('POST', FLOWS, body));
    out.errorCode[name] = A.dataverseErrorCode(body);
    out.jsonObject[name] = outcome(() => A.jsonObjectOf(body));
  }
  for (const url of [URL_W, '/api/data/v9.2/workflows', '::not a url', 'https://contoso.crm.dynamics.com/api/data/v9.2/%24batch', 'http://[bad']) {
    out.apiPath.push(outcome(() => W.apiPath(url)));
    out.operationPath.push(outcome(() => A.canonicalOperationPath(url)));
  }
  out.batch = outcome(() => W.parseBatch(Buffer.from('--b\r\nContent-Type: application/http\r\n\r\nGET /api/data/v9.2/workflows HTTP/1.1\r\n\r\n--b--'), 'b'));
  return out;
}

module.exports = { nodeSources };
