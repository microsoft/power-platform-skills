'use strict';
// The Custom API change set fixtures of host/managed-create-batch.js: the request as the SDK frames it, the answer as the
// service sends it, a store that binds the API with an edit of it begun, and a synthetic driver classifier. Shared by
// managed-create-batch.test.js and the create set pairs (gate-pairs-create.test.js). The shapes are live captures with
// every id and host replaced by a placeholder.
const assert = require('node:assert/strict');
const { apiPath } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const { createDeferredManagedCreateGate, sentProjection } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const { createManagedCreateContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js');
const { carriedBy } = require('./sdk-views.js');
const { ENV, SOL, H, API, REQ, API_KEY, REQ_KEY, URL_API, URL_MEMBER, open, apiBody, apiClassifier } = require('./managed-rows.js');

const API9 = `${ENV}/api/data/v9.0`;
const BATCH_URL = `${API9}/$batch`;
const NEW_REQ = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NEW_RESP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER = '77777777-7777-4777-8777-777777777777';
const NEW_REQ_KEY = JSON.stringify([API_KEY, 'request:Extra']);
const NEW_RESP_KEY = JSON.stringify([API_KEY, 'response:Out']);
const BATCH_ID = 'batch_0a0a0a0a-0000-4000-8000-000000000001';
const CS_ID = 'changeset_0a0a0a0a-0000-4000-8000-000000000002';
const RB_ID = 'batchresponse_0a0a0a0a-0000-4000-8000-000000000003';
const RC_ID = 'changesetresponse_0a0a0a0a-0000-4000-8000-000000000004';
const HELD = 'W/"14860046"';
const SAVED = 'W/"14863812"';
const NOT_FOUND = 'configuration-row-not-found';
const CHILD_HELD = 'W/"14860050"';

// --- the request, as cds-maker-sdk renderChangeSet writes it ------------------------------------------------------------

const rootBody = (over = {}) => ({ isprivate: true, ...over });
const reqBody = (over = {}) => ({
  customapirequestparameterid: NEW_REQ, uniquename: 'Extra', name: 'contoso_api.Extra', displayname: 'Extra', description: 'Extra', type: 10,
  logicalentityname: null, isoptional: false, 'CustomAPIId@odata.bind': `/customapis(${API})`, ...over,
});
const respBody = (over = {}) => ({
  customapiresponsepropertyid: NEW_RESP, uniquename: 'Out', name: 'contoso_api.Out', displayname: 'Out', description: 'Out', type: 10,
  logicalentityname: null, 'CustomAPIId@odata.bind': `/customapis(${API})`, ...over,
});
const rootOp = (body = rootBody(), over = {}) => ({ method: 'PATCH', path: `customapis(${API})?$select=customapiid`, body, etag: HELD, ...over });
const reqOp = (body = reqBody(), over = {}) => ({ method: 'POST', path: 'customapirequestparameters?$select=customapirequestparameterid', body, ...over });
const respOp = (body = respBody(), over = {}) => ({ method: 'POST', path: 'customapiresponseproperties?$select=customapiresponsepropertyid', body, ...over });

/** A change set of `ops` in the SDK's framing; each op may replace its MIME or HTTP header lines and its body text. */
function changeset(ops, { eol = '\r\n', boundary = `Content-Type: multipart/mixed;boundary=${CS_ID}` } = {}) {
  const parts = ops.map((op, i) => [
    `--${CS_ID}`, ...(op.mime || ['Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${op.contentId || i + 1}`]), '',
    `${op.method} ${op.base || API9}/${op.path} HTTP/1.1`,
    ...(op.headers || ['Content-Type: application/json;type=entry', `MSCRM.SolutionUniqueName: ${SOL}`, ...(op.etag ? [`If-Match: ${op.etag}`] : []), 'Prefer: return=representation']),
    '', op.text !== undefined ? op.text : JSON.stringify(op.body),
  ].join(eol));
  return [`--${BATCH_ID}`, boundary, '', ...parts, `--${CS_ID}--`, `--${BATCH_ID}--`, ''].join(eol);
}

// A label edit on an environment with several languages (cds-maker-sdk labelWrites): each edited label column leaves its
// row's PATCH — which stays, possibly empty, so the row's held version still guards the edit — for a SetLocLabels call
// after every other write of the same change set. The call carries no Prefer and no If-Match.
const editOp = (body = {}, over = {}) => ({ method: 'PATCH', path: `customapirequestparameters(${REQ})?$select=customapirequestparameterid`, body, etag: CHILD_HELD, ...over });
const labelBody = (over = {}, { set = 'customapirequestparameters', id = REQ } = {}) => ({
  EntityMoniker: { '@odata.id': `${set}(${id})` }, AttributeName: 'displayname', Labels: [{ Label: 'Alpha', LanguageCode: 1033 }], ...over,
});
const labelOp = (body = labelBody(), over = {}) => ({ method: 'POST', path: 'SetLocLabels', body, headers: ['Content-Type: application/json;type=entry', `MSCRM.SolutionUniqueName: ${SOL}`], ...over });

// --- the answer, as the service sends it --------------------------------------------------------------------------------

const PART_HEADERS = ['Preference-Applied: return=representation', 'Cache-Control: no-store', 'Content-Type: application/json; odata.metadata=minimal', 'OData-Version: 4.0'];
const rootPart = (id = 1, over = {}, headers = [`ETag: ${SAVED}`, ...PART_HEADERS]) => ({
  id, status: 'HTTP/1.1 200 OK', headers,
  body: { '@odata.context': `${API9}/$metadata#customapis(customapiid)/$entity`, '@odata.etag': SAVED, customapiid: API, ...over },
});
const reqPart = (id = 2, over = {}, headers = PART_HEADERS) => ({
  id, status: 'HTTP/1.1 201 Created', headers,
  body: { '@odata.context': `${API9}/$metadata#customapirequestparameters(customapirequestparameterid)/$entity`, '@odata.etag': 'W/"14863815"', customapirequestparameterid: NEW_REQ, _customapiid_value: API, ...over },
});
const respPart = (id = 3, over = {}, headers = PART_HEADERS) => ({
  id, status: 'HTTP/1.1 201 Created', headers,
  body: { '@odata.context': `${API9}/$metadata#customapiresponseproperties(customapiresponsepropertyid)/$entity`, '@odata.etag': 'W/"14863816"', customapiresponsepropertyid: NEW_RESP, _customapiid_value: API, ...over },
});
const editPart = (id = 1, over = {}) => ({
  id, status: 'HTTP/1.1 200 OK', headers: ['ETag: W/"14863820"', ...PART_HEADERS],
  body: { '@odata.context': `${API9}/$metadata#customapirequestparameters(customapirequestparameterid)/$entity`, '@odata.etag': 'W/"14863820"', customapirequestparameterid: REQ, ...over },
});
// A label call answers 204 with nothing to echo.
const labelPart = (id = 2, status = 'HTTP/1.1 204 No Content') => ({ id, status, headers: ['OData-Version: 4.0'], text: '' });
// The captured atomic failure: the outer status, and only the failed part, with its OData error envelope.
const failedPart = (id = 2) => ({
  id, status: 'HTTP/1.1 412 Precondition Failed', headers: ['Content-Type: application/json; odata.metadata=minimal', 'OData-Version: 4.0'],
  body: { error: { code: '0x80040333', message: 'A record was not created or updated because a duplicate of the current record already exists.' } },
});
function answerText(parts, { eol = '\r\n', boundary = `Content-Type: multipart/mixed; boundary=${RC_ID}` } = {}) {
  return [`--${RB_ID}`, boundary, '', ...parts.map((p) => [
    `--${RC_ID}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${p.id}`, '',
    p.status, ...p.headers, '', p.text !== undefined ? p.text : JSON.stringify(p.body),
  ].join(eol)), `--${RC_ID}--`, `--${RB_ID}--`, ''].join(eol);
}
const answer = (statusCode, parts, opts) => ({ statusCode, headers: { 'content-type': `multipart/mixed; boundary=${RB_ID}` }, body: answerText(parts, opts) });

// --- a store binding the API, and an edit of it that adds two new children ----------------------------------------------

const rowsOf = (mode, extra = []) => [
  { kind: 'customApi', key: API_KEY, id: API, parentId: null, mode, expectedSha256: H('7') },
  { kind: 'customApiRequestParameter', key: REQ_KEY, id: REQ, parentId: API, mode, expectedSha256: H('8') },
  ...extra,
];
const planOf = (rows, baseGeneration = null) => ({
  family: 'customApi', key: API_KEY, baseGeneration, declarationSha256: H('e'), rows,
  ...(baseGeneration !== null ? { baseObservation: { rowVersion: '14860046', savedSha256: H('1') } } : {}),
  members: rows.map((r) => ({ kind: r.kind, id: r.id, componentType: r.kind === 'customApi' ? 10134 : r.kind === 'customApiRequestParameter' ? 10135 : 10136 })),
  effects: rows.filter((r) => r.mode === 'create').map((r) => ({ kind: 'membership', id: r.id })),
});
const readOf = (rows) => ({
  rows: rows.map((r) => ({ kind: r.kind, key: r.key, id: r.id, state: 'present', parentId: r.parentId, projectionSha256: r.expectedSha256 })),
  members: rows.map((r) => ({ id: r.id, state: 'present' })),
  ruleState: null,
});
const NEW_ROWS = [
  { kind: 'customApiRequestParameter', key: NEW_REQ_KEY, id: NEW_REQ, parentId: API, mode: 'create', expectedSha256: H('a') },
  { kind: 'customApiResponseProperty', key: NEW_RESP_KEY, id: NEW_RESP, parentId: API, mode: 'create', expectedSha256: H('b') },
];

// Create and commit the API and its parameter (one deep insert), then begin the edit: the API and its parameter bound
// (updates), the two new children to create.
async function boundEdit(dir) {
  const firstStore = open(dir);
  const first = createManagedCreateContext({ store: firstStore, approvals: [], notFoundCode: NOT_FOUND });
  const created = first.begin([planOf(rowsOf('create'))]);
  const gate = createDeferredManagedCreateGate();
  gate.bind(firstStore);
  await first.run({ attempts: created, classify: apiClassifier(created[0].token), acceptResult: () => true }, async (view) => {
    for (const req of [{ url: URL_API, body: apiBody() }, { url: URL_MEMBER, body: { ComponentId: API } }, { url: URL_MEMBER, body: { ComponentId: REQ } }]) {
      const h = gate.screen({ method: 'POST', url: req.url, body: JSON.stringify(req.body), scope: carriedBy(view) });
      h.dispatching();
      h.answered({ statusCode: 204, headers: {} });
    }
  });
  const [done] = first.settle([{ token: created[0].token, observation: readOf(rowsOf('create')) }]);
  assert.equal(done.verdict.action, 'commit');
  const generation = open(dir).snapshot().envelope.groups.find((g) => g.family === 'customApi').generation;
  const store = open(dir);
  const ctx = createManagedCreateContext({ store, approvals: [], notFoundCode: NOT_FOUND });
  const attempts = ctx.begin([planOf(rowsOf('update', NEW_ROWS), generation)]);
  return { store, ctx, attempts, token: attempts[0].token };
}

/**
 * The synthetic driver: it prepared `root` (a PATCH of the API under `ifMatch`, or none), `children` (the new rows'
 * exact bodies) and `edit` (the bound request parameter's label PATCH, or none), and classifies a constituent as its
 * prepared row — returning what it prepared, which the gate compares with what the request carries.
 */
function driver(token, { root = rootBody(), ifMatch = HELD, children = [reqBody(), respBody()], edit = null } = {}) {
  const KINDS = {
    customapirequestparameters: { kind: 'customApiRequestParameter', pk: 'customapirequestparameterid', keyOf: (b) => JSON.stringify([API_KEY, `request:${b.uniquename}`]) },
    customapiresponseproperties: { kind: 'customApiResponseProperty', pk: 'customapiresponsepropertyid', keyOf: (b) => JSON.stringify([API_KEY, `response:${b.uniquename}`]) },
  };
  return ({ method, url, body }) => {
    const p = apiPath(url);
    let json;
    try { json = JSON.parse(body); } catch { return null; }
    if (method === 'PATCH' && p === `customapis(${API})` && root) {
      return { type: 'rows', token, expectTable: 'customapis', expectKey: 'customapiid', rows: [{ kind: 'customApi', key: API_KEY, id: API, parentId: null, ...sentProjection(root) }], prepared: root, ifMatch };
    }
    if (method === 'PATCH' && p === `customapirequestparameters(${REQ})` && edit) {
      const rows = [{ kind: 'customApiRequestParameter', key: REQ_KEY, id: REQ, parentId: API, ...sentProjection(edit) }];
      return { type: 'rows', token, expectTable: 'customapirequestparameters', expectKey: 'customapirequestparameterid', rows, prepared: edit, ifMatch: CHILD_HELD };
    }
    const k = method === 'POST' ? KINDS[p] : null;
    const prepared = k && children.find((c) => c[k.pk] === json[k.pk]);
    if (!prepared) return null;
    const { 'CustomAPIId@odata.bind': bind, ...fields } = prepared;
    return { type: 'rows', token, expectTable: p, expectKey: k.pk, rows: [{ kind: k.kind, key: k.keyOf(prepared), id: prepared[k.pk], parentId: API, ...sentProjection(fields) }], prepared };
  };
}

module.exports = {
  API9,
  BATCH_URL,
  NEW_REQ,
  NEW_RESP,
  OTHER,
  NEW_REQ_KEY,
  NEW_RESP_KEY,
  BATCH_ID,
  CS_ID,
  RB_ID,
  RC_ID,
  HELD,
  SAVED,
  NOT_FOUND,
  CHILD_HELD,
  rootBody,
  reqBody,
  respBody,
  rootOp,
  reqOp,
  respOp,
  editOp,
  labelBody,
  labelOp,
  changeset,
  PART_HEADERS,
  rootPart,
  reqPart,
  respPart,
  editPart,
  labelPart,
  failedPart,
  answerText,
  answer,
  rowsOf,
  planOf,
  readOf,
  NEW_ROWS,
  boundEdit,
  driver,
};
