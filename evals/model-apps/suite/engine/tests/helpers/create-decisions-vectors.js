'use strict';
// The inputs of the create-decision goldens (scripts/tests/fixtures/create-decisions-golden.json): the stable create ids, what a
// create through the pass-through port answers, and how a create's ConnectionError is read for a resend. Plain data and plain
// functions with no require, so the same inputs are built on Node and inside a hosted realm (helpers/hosted-realm.js).

const URL_NAMESPACE = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';
const DNS_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
const PARENT = '0F8FAD5B-D9CB-469F-A165-70867728950E';

// Lengths around the SHA-1 block edges once the 16 namespace bytes are prepended (55/56 and 63/64 bytes of message in a block).
const LENGTHS = [0, 1, 2, 38, 39, 40, 41, 47, 48, 49, 55, 56, 63, 64, 102, 103, 104, 105, 111, 112, 113, 200];

function uuidInputs() {
  const names = LENGTHS.map((n) => 'a'.repeat(n));
  names.push('www.example.com', 'é', 'Ünïcødé name', '日本語のビュー', '😀 dashboard', '\uD800', 'x\uDC00y', '\uFFFD', 'tab\there', '{"a":1}');
  const out = [];
  for (const ns of [URL_NAMESPACE, DNS_NAMESPACE, PARENT, PARENT.toLowerCase()]) for (const name of names) out.push([ns, name]);
  out.push(['not-a-guid', 'x'], ['', 'x'], [URL_NAMESPACE.replace(/-/g, ''), 'x']);
  return out;
}

function rootSpecs() {
  const table = { kind: 'table', solution: 'contoso_core', table: 'account' };
  const tableUpper = { kind: 'table', solution: 'Contoso_Core', table: 'Account' };
  const app = { kind: 'app', solution: 'contoso_core', app: 'contoso_sales' };
  const solution = { kind: 'solution', solution: 'contoso_core' };
  return [
    { scope: table, kind: 'view', keyParts: [0, 'active accounts'] },
    { scope: tableUpper, kind: 'view', keyParts: [0, 'active accounts'] },
    { scope: table, kind: 'form', keyParts: [2, 'main'] },
    { scope: table, kind: 'chart', keyParts: ['by owner'] },
    { scope: solution, kind: 'dashboard', keyParts: ['org', '', 'sales overview'] },
    { scope: solution, kind: 'dashboard', keyParts: ['entity', 'account', 'sales overview'] },
    { scope: table, kind: 'businessRule', keyParts: ['require phone'] },
    { scope: table, kind: 'bpf', keyParts: ['lead to opportunity'] },
    { scope: app, kind: 'app', keyParts: [] },
    { scope: table, kind: 'appaction', keyParts: ['form', 'commandbar', 'approve'] },
    { scope: app, kind: 'appaction', keyParts: ['grid', 'commandbar', 'group', 'sub', 'approve'] },
    { scope: app, kind: 'genPage', keyParts: ['home'] },
    { scope: solution, kind: 'fieldSecurityProfile', keyParts: ['contoso_secure'] },
    { scope: solution, kind: 'environmentVariable', keyParts: ['contoso_apiurl'] },
    { scope: solution, kind: 'connectionReference', keyParts: ['contoso_sql'] },
    { scope: solution, kind: 'customApi', keyParts: ['contoso_dothing'] },
    { scope: solution, kind: 'duplicateRule', keyParts: ['same email'] },
    { scope: table, kind: 'view', keyParts: [0, '日本語のビュー'] },
    { scope: table, kind: 'view', keyParts: [0, 'x'.repeat(150)] },
    // Refusals: an unknown kind, a wrong scope, a bad arity, a part that is not a string or an integer, a name with spaces.
    { scope: table, kind: 'wizard', keyParts: ['x'] },
    { scope: app, kind: 'view', keyParts: [0, 'x'] },
    { scope: table, kind: 'view', keyParts: ['x'] },
    { scope: table, kind: 'chart', keyParts: [-1] },
    { scope: { kind: 'table', solution: 'contoso core', table: 'account' }, kind: 'chart', keyParts: ['x'] },
  ];
}

function childInputs() {
  const kinds = [
    ['sitemap', []], ['fieldPermission', ['account', 'telephone1']], ['environmentVariableValue', ['value']],
    ['customApiRequestParameter', ['contoso_input']], ['customApiResponseProperty', ['contoso_output']],
    ['duplicateRuleCondition', ['emailaddress1']], ['bpfStage', ['qualify']], ['bpfStep', ['qualify', 'budget']],
    ['formTab', ['general']], ['formSection', ['general', 'details']], ['formCell', ['main', 'name']],
    ['formControl', ['main', 'name']], ['formHostSection', ['subgrid', 'contacts']], ['formHostCell', ['subgrid', 'contacts']],
    ['formHostControl', ['subgrid', 'contacts']], ['formSpacer', [3]], ['dashboardSeedTab', ['seed-tab']],
    ['dashboardSeedSection', ['seed-section']], ['dashboardCell', ['tile1', 'cell']], ['dashboardControl', ['tile1', 'control']],
  ];
  const out = [];
  for (const parent of [PARENT, PARENT.toLowerCase()]) for (const [kind, parts] of kinds) out.push([parent, kind, parts]);
  out.push([PARENT, 'wizardStep', ['x']], [PARENT, 'formTab', []], ['nope', 'formTab', ['x']], [PARENT, 'formTab', [{}]]);
  return out;
}

function nameKeyInputs() {
  return ['Active Accounts', 'ACTIVE accounts  ', 'Ｆｕｌｌ ｗｉｄｔｈ', 'Crème brûlée', '日本語', '   ', '', 'a\u0301', 'straße'];
}

// A pass-through create's answer, over the facts its execute answers: on the row itself, under `sdkResult` (a checked push) or
// under `failure`, with each outcome, an id or none, and with or without the never-resend mark or committed effects.
function passthroughInputs() {
  const out = [];
  const outcomes = ['saved', 'adopted', 'unchanged', 'refused', 'failed', 'notAttempted', 'partial', 'unknown', 'other'];
  for (const where of ['row', 'sdkResult', 'failure']) {
    for (const outcome of outcomes) {
      for (const id of ['row-at-facts', '', null]) {
        for (const resend of [null, 'never']) {
          for (const effects of [null, 'one']) {
            const facts = { outcome };
            if (id !== null) facts.id = id;
            if (resend) facts.resend = resend;
            if (effects) facts.effects = [{ kind: 'create' }];
            out.push({ request: { kind: 'view', key: 'k', childKeys: [] }, result: { where, facts } });
          }
        }
      }
    }
  }
  out.push({ request: { kind: 'view', key: 'k', childKeys: ['a', 'b'] }, result: null });
  out.push({ request: { kind: 'view', key: 'k' }, result: { where: 'none' } });
  out.push({ request: { kind: 'view', key: 'k' }, result: { where: 'row', facts: { outcome: 7 } } });
  // A sdkResult row that may have written, beside a refusal on the failure.
  out.push({ request: { kind: 'view', key: 'k' }, result: { where: 'both', facts: { outcome: 'refused', id: 'r' }, sdkFacts: { outcome: 'partial', id: 's' } } });
  out.push({ request: { kind: '', key: 'k' }, result: null });
  out.push({ request: { kind: 'view', key: 'k', childKeys: ['a', 'a'] }, result: null });
  out.push({ request: { kind: 'view', key: 'k', childKeys: [''] }, result: null });
  return out;
}

function resultOf(input) {
  if (input === null) return undefined;
  const facts = input.facts ? JSON.parse(JSON.stringify(input.facts)) : undefined;
  if (input.where === 'row') return { saved: true, pushFacts: facts };
  if (input.where === 'sdkResult') return { ok: true, sdkResult: { pushFacts: facts } };
  if (input.where === 'failure') return { ok: false, failure: { message: 'x', pushFacts: facts } };
  if (input.where === 'both') return { ok: false, sdkResult: { pushFacts: JSON.parse(JSON.stringify(input.sdkFacts)) }, failure: { pushFacts: facts } };
  return { saved: true };
}

// A create's ConnectionError as the SDK raises it: a status (0 for the transport's own failure), the transport's error beneath it.
function connectionInputs() {
  const out = [];
  const statuses = [0, 200, 400, 408, 425, 429, 500, 502, 503, 504];
  const causes = [null, 'ECONNRESET', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'EPIPE', 'CERT_HAS_EXPIRED'];
  const messages = [
    'Request failed: socket hang up',
    'Request failed: getaddrinfo EAI_AGAIN contoso.crm.dynamics.com',
    'Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com',
    'Request failed: connect ECONNRESET 203.0.113.10:443',
    'Request failed: Client network socket disconnected before secure TLS connection was established',
    'Request failed: The operation timed out',
    'The request failed',
  ];
  for (const statusCode of statuses) for (const cause of causes) for (const message of messages) out.push({ code: 'CONNECTION_ERROR', statusCode, cause, message });
  out.push({ code: 'OTHER', statusCode: 0, cause: 'ECONNRESET', message: 'Request failed: socket hang up' });
  out.push({ code: 'CONNECTION_ERROR', statusCode: 0, cause: 'CONNECTION_ERROR', message: 'Request failed: socket hang up' });
  return out;
}

function connectionErrorOf(input) {
  const error = { name: 'ConnectionError', code: input.code, statusCode: input.statusCode, message: input.message };
  if (input.cause) error.cause = { name: 'Error', code: input.cause, message: input.message };
  return error;
}

module.exports = { uuidInputs, rootSpecs, childInputs, nameKeyInputs, passthroughInputs, resultOf, connectionInputs, connectionErrorOf };
