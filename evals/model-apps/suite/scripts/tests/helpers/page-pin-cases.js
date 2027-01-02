'use strict';
// The scripted request pins of add-page-to-solution.js and dataverse-request.js, as data: each case's command line and the answers
// its scripted Dataverse gives (helpers/page-pin-org-preload.js reads them as PAGE_PIN_ORG). Two tests run the same table:
//   - scripts/tests/cli/page-write-scripts-pinned.test.js runs each command line under Node and pins what it printed and sent;
//   - engine/tests/page-write-ops-bare-v8.test.js runs the same input through the operation in a bare V8 realm, over the in-memory
//     environment port serving the same answers, and compares the requests with the ones the Node run pinned.
// So the answers are written once, here: a case whose answers changed in one test and not the other would compare two different runs.
// Plain data and nothing else: no Node module is required, so the bare-V8 test can read it.

const ENV = 'https://contoso.crm.dynamics.com';
const APP = '11111111-1111-4111-8111-111111111111';
const PAGE = '22222222-2222-4222-8222-222222222222';
const PAGE2 = '33333333-3333-4333-8333-333333333333';
const REF = '44444444-4444-4444-8444-444444444444';

const typeOf = (logicalName, code) => ({ method: 'GET', pathIncludes: `EntityDefinitions(LogicalName='${logicalName}')`, status: 200, body: { ObjectTypeCode: code } });
const refRow = { method: 'GET', pathIncludes: "connectionreferencelogicalname eq 'contoso_ref'", status: 200, body: { value: [{ connectionreferenceid: REF, connectionreferencelogicalname: 'contoso_ref' }] } };
const added = { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 200, body: { id: '55555555-5555-4555-8555-555555555555' } };
const PACKAGED = [typeOf('uxagentproject', 10200), typeOf('connectionreference', 10300), refRow, added];

// { id, argv, answers, noToken? }
function addPageCases() {
  return [
    { id: 'pin/app-pages-refs', argv: [ENV, 'ContosoCore', APP, '--page-ids', `${PAGE},${PAGE2.toUpperCase()},${PAGE}`, '--connection-refs', 'contoso_ref'], answers: PACKAGED },
    { id: 'pin/pages-only', argv: [ENV, 'ContosoCore', '--page-ids', PAGE], answers: PACKAGED },
    { id: 'pin/app-only', argv: [ENV, 'ContosoCore', APP], answers: PACKAGED },
    { id: 'pin/refs-only-not-found', argv: [ENV, 'ContosoCore', '--connection-refs', 'contoso_missing'], answers: PACKAGED },
    { id: 'pin/ref-id-not-guid', argv: [ENV, 'ContosoCore', '--connection-refs', 'contoso_ref'], answers: [typeOf('connectionreference', 10300), { ...refRow, body: { value: [{ connectionreferenceid: 42, connectionreferencelogicalname: 'contoso_ref' }] } }] },
    { id: 'pin/type-unresolved', argv: [ENV, 'ContosoCore', '--page-ids', PAGE], answers: [{ ...typeOf('uxagentproject', 0), body: { ObjectTypeCode: 'x' } }] },
    { id: 'pin/add-refused-403', argv: [ENV, 'ContosoCore', APP, '--page-ids', PAGE], answers: [typeOf('uxagentproject', 10200), { ...added, status: 403, body: { error: { code: '0x80040220', message: 'Principal user is missing prvWriteSolution privilege.' } } }] },
    { id: 'pin/add-no-answer', argv: [ENV, 'ContosoCore', APP], answers: [{ method: 'POST', pathIncludes: 'AddSolutionComponent', error: 'socket hang up' }] },
    // `contract/nothing-to-add` (no app, no flag) gets the usage text; an empty id list is what reaches "Nothing to add".
    { id: 'pin/nothing-to-add', argv: [ENV, 'ContosoCore', '--page-ids', ','], answers: PACKAGED },
    { id: 'pin/no-token', argv: [ENV, 'ContosoCore', APP], answers: PACKAGED, noToken: true },
    // `contract/bad-env` passes two positionals, so it stops at the usage text; with the app id too it reaches the origin check.
    { id: 'pin/bad-env', argv: ['contoso', 'ContosoCore', APP], answers: PACKAGED },
  ];
}

function requestCases() {
  const created = { method: 'POST', pathIncludes: 'accounts', status: 204, body: null, headers: { 'odata-entityid': `${ENV}/api/data/v9.2/accounts(${PAGE})` } };
  return [
    { id: 'pin/post-inline-headers', argv: [ENV, 'post', 'accounts', '--body', '{"name":"A"}', '--include-headers', '--timeout', '5000'], answers: [created] },
    { id: 'pin/patch-refused-412', argv: [ENV, 'PATCH', `accounts(${PAGE})`, '--body', '{"name":"B"}'], answers: [{ method: 'PATCH', status: 412, body: { error: { code: '0x80060882', message: 'The version of the existing record does not match the RowVersion property provided.' } } }] },
    { id: 'pin/delete', argv: [ENV, 'DELETE', `accounts(${PAGE})`], answers: [{ method: 'DELETE', status: 204, body: null }] },
    { id: 'pin/path-escapes-root', argv: [ENV, 'GET', '..%2Fv9.0%2FWhoAmI'], answers: [] },
    { id: 'pin/path-escapes-plain', argv: [ENV, 'GET', '../../XRMServices/2011/Organization.svc'], answers: [] },
    { id: 'pin/post-no-answer', argv: [ENV, 'POST', 'accounts', '--body', '{"name":"A"}'], answers: [{ method: 'POST', error: 'socket hang up' }] },
    // The answer's status arrived and its body was then cut off: a POST may have been applied, so it is sent once and never again.
    { id: 'pin/post-cut-off', argv: [ENV, 'POST', 'accounts', '--body', '{"name":"A"}'], answers: [{ method: 'POST', error: 'Connection closed before the response completed', incompleteResponse: true, statusCode: 201 }] },
    { id: 'pin/get-no-answer', argv: [ENV, 'GET', 'WhoAmI'], answers: [{ method: 'GET', error: 'socket hang up' }] },
    { id: 'pin/no-token', argv: [ENV, 'GET', 'WhoAmI'], answers: [], noToken: true },
    // The contract case with a bad method runs with no token and stops there; with one it reaches what the method does.
    { id: 'pin/bad-method', argv: [ENV, 'FETCH', 'WhoAmI'], answers: [{ status: 200, body: { UserId: PAGE } }] },
    { id: 'pin/bad-env-with-path', argv: ['https://contoso.crm.dynamics.com/api', 'GET', 'WhoAmI'], answers: [] },
  ];
}

// The fixed token the scripted Dataverse's Azure CLI gives (page-pin-org-preload.js TOKEN).
const PIN_TOKEN = 'page-pin-token';

module.exports = { ENV, APP, PAGE, PAGE2, REF, PIN_TOKEN, addPageCases, requestCases };
