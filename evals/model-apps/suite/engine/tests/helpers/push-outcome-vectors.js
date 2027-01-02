'use strict';
// The inputs of the push-outcome golden (scripts/tests/build/push-outcome-golden.test.js): what a push answered, and what came back for a
// create whose answer was lost, built by plain functions with no require, so the same inputs are built on Node and inside a hosted
// realm (helpers/hosted-realm.js). Every URL the readers parse is here, including the spellings a WHATWG parse rewrites (backslashes,
// dot segments, tabs, surrounding spaces), because whether a failed request was the create's own POST decides whether it is sent again.

const BASE = 'https://contoso.crm.dynamics.com';
const ID = '00000000-0000-0000-0000-0000000000aa';
const WHAT = (type) => ({ type, id: ID, name: 'All Projects' });

function createUrls() {
  const api = `${BASE}/api/data/v9.2`;
  return [
    `${api}/savedqueries?$select=savedqueryid`, `${api}/systemforms?$select=formid`, `${api}/savedqueries?$select=savedqueryid#frag`,
    `${api}/savedqueries/?$select=savedqueryid`, `${api}/SavedQueries?$select=savedqueryid`, `${api}/%73avedqueries?$select=savedqueryid`,
    `${api}/x/../savedqueries?$select=savedqueryid`, `${api}/./systemforms?$select=formid`, `${BASE}\\api\\data\\v9.2\\savedqueries?$select=savedqueryid`,
    `${api}/savedqueries?$select=savedqueryid&$top=1`, `${api}/savedqueries?%24select=savedqueryid`, `${api}/systemforms?$select=formid `,
    `  ${api}/savedqueries?$select=savedqueryid`, `${api}/saved\tqueries?$select=savedqueryid`, `http://contoso.crm.dynamics.com/api/data/v9.2/savedqueries?$select=savedqueryid`,
    '/api/data/v9.2/savedqueries?$select=savedqueryid', 'not a url', '', `${BASE}/api/data/v9/savedqueries?$select=savedqueryid`,
    `${api}/savedqueries?$select=formid`, `${api}/systemforms?$select=savedqueryid`, `${api}/savedqueries(${ID})?$select=savedqueryid`,
    `${BASE}:443/api/data/v9.2/systemforms?$select=formid`, `${BASE}/API/data/v9.2/savedqueries?$select=savedqueryid`, `${api}/savedqueries?$select=savedqueryid?`,
    `${api}/saved queries?$select=savedqueryid`, `HTTPS://CONTOSO.crm.dynamics.com/api/data/v9.2/systemforms?$select=formid`,
  ];
}

const connectionError = (url, statusCode, cause) => {
  const error = { name: 'ConnectionError', code: 'CONNECTION_ERROR', statusCode, url, message: 'Request failed: socket hang up' };
  if (cause) error.cause = { name: 'Error', code: cause, message: 'socket hang up' };
  return error;
};
// A 429 whose body is Dataverse's service protection refusal, with the HTTP client's send history beneath it.
const throttled = (url, earlierAmbiguous) => {
  const cause = { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } };
  cause[Symbol.for('power-platform-skills.http-send-history')] = { earlierAmbiguous };
  return { name: 'ConnectionError', code: 'CONNECTION_ERROR', statusCode: 429, url, message: 'Request failed with status 429', cause };
};
const MESSAGES = [
  `The form create returned no usable answer. The form may exist at ${ID}; no second create was sent. Keep the draft. Check that ID before rerunning. If it is your form, set \`forms[].formId\` to this ID and run the build again.`,
  `The view create returned no usable answer. The view may exist at ${ID}; no second create was sent. A read of that ID did not prove it is the view this create sent: its fetchxml differs. Keep the draft and compare that ID before trying again.`,
  'The create returned no usable answer.',
  '',
];
const lostCreate = (url, statusCode, message) => ({ name: 'SdkError', code: 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', message, cause: { name: 'ConnectionError', code: 'CONNECTION_ERROR', statusCode, url, message: 'x' } });
const adapter = (type, inner) => ({ name: 'Error', code: 'PUSH_OUTCOME_UNKNOWN', message: `push ${type} ${ID}: a write was sent and its answer was lost or ambiguous`, pushFacts: { type, id: ID, outcome: 'unknown', resend: 'never', error: inner } });

// [error, type] pairs for the readers of a lost create: unansweredCreateHalt, lostViewAnswer, the no-record port's `lost`, sdkWordsOf.
function lostCreateInputs() {
  const out = [];
  const urls = createUrls();
  for (const type of ['view', 'form', 'dashboard']) {
    for (const url of urls) {
      for (const statusCode of [0, 400, 429, 503]) for (const cause of [null, 'ECONNRESET', 'ETIMEDOUT']) out.push([connectionError(url, statusCode, cause), type]);
      for (const statusCode of [0, 503]) for (const message of MESSAGES) out.push([lostCreate(url, statusCode, message), type]);
    }
    for (const url of urls.slice(0, 3)) {
      out.push([throttled(url, false), type], [throttled(url, true), type], [throttled(url, undefined), type]);
      for (const inner of [connectionError(url, 503, null), lostCreate(url, 0, MESSAGES[0]), lostCreate(url, 0, MESSAGES[1]), throttled(url, false)]) {
        for (const named of ['view', 'form', 'chart']) out.push([adapter(named, inner), type]);
      }
    }
    out.push([{ code: 'OTHER', message: 'x' }, type], [{ code: 'PUSH_OUTCOME_UNKNOWN', message: 'x' }, type], [{ code: 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', message: 'y' }, type]);
  }
  return out;
}

// What a push RESOLVED with, for pushFailed, requireSuccessfulPush and reportPartialPush.
function pushResults() {
  const out = [null, undefined, {}, { saved: true }, { success: true }, { saved: false }, { success: false }, { error: { message: 'e' } }];
  for (const code of [undefined, 'ARTIFACT_ALREADY_EXISTS', 'VERSION_CONFLICT', 'VALIDATION_ERROR', 'CONNECTION_ERROR', 'PUSH_SAVED_NOT_RECORDED']) {
    for (const statusCode of [undefined, 400, 503]) {
      const error = { message: `failed ${code || ''}`.trim() };
      if (code) error.code = code;
      if (statusCode) error.statusCode = statusCode;
      out.push({ type: 'view', saved: false, error }, { type: 'form', success: false, error });
    }
  }
  out.push({ saved: false, error: { code: 'X', message: 'never' }, pushFacts: { type: 'view', id: ID, outcome: 'unknown', resend: 'never' } });
  out.push({ saved: false, error: { code: 'PUSH_SAVED_NOT_RECORDED', message: 'n', pushFacts: { type: 'form', id: ID, outcome: 'saved', resend: 'never', local: { kind: 'notRecorded' } } } });
  out.push({ saved: false, error: { code: 'VALIDATION_ERROR', message: 'p' }, pushFacts: { type: 'app', id: ID, outcome: 'partial', effects: [{ kind: 'stateAction', id: 'a1', committed: true }] } });
  out.push({ saved: false, adoptedExisting: true }, { saved: false, adoptedExisting: true, error: { message: 'x' } });
  out.push({ saved: true, adoptedExisting: true, pushFacts: { outcome: 'adopted', id: ID } }, { saved: true, adoptedExisting: true });
  // A publish that failed: refused by the service, as the SDK says it - its error for the answer, with the service's words and with none.
  const refused = (message) => ({ ...connectionError(`${BASE}/api/data/v9.2/PublishXml`, 400), message, cause: { error: { code: '0x80040203', message } } });
  out.push({ saved: true, publish: { kind: 'failed', error: refused('locked') } }, { saved: true, publish: { kind: 'failed', error: refused('') } });
  out.push({ saved: true, publish: { kind: 'unverifiable', reason: 'no read' } }, { saved: true, warnings: ['one', 'two'] }, { type: 'chart', saved: true, warnings: ['w'] });
  return out;
}

// The scopes viewCreatesIn reads: an HTTPS origin without credentials, and a workspace.
function scopeInputs() {
  const envs = [BASE, `${BASE}/`, 'http://contoso.crm.dynamics.com', 'https://u:p@contoso.crm.dynamics.com', 'https://u@contoso.crm.dynamics.com',
    'https://:p@contoso.crm.dynamics.com', 'HTTPS://CONTOSO.crm.dynamics.com', ` ${BASE} `, `${BASE}/main.aspx?appid=1`, 'contoso.crm.dynamics.com', '', undefined, null, 42, 'https://', 'https:contoso'];
  const out = [];
  for (const env of envs) for (const dir of ['ws', '', undefined]) out.push({ env, dir });
  return out;
}

// What the module answers for every input above, as plain data, in arrays to keep the record small: a halt as [name, code, retry,
// phase, recoverable, message, whether its cause is the input]; a call as ['v', value] or ['t', what it threw]; a lost create as
// [unansweredCreateHalt, lostViewAnswer as [words, reason, answered], the no-record port's lost, sdkWordsOf]. `po` is the module (its Node binding, or the engine module with its readers made over a url port).
const retryOf = (r) => (typeof r === 'symbol' ? String(r) : r === undefined ? null : r);
const haltOf = (h, input) => (h === null || h === undefined ? null : h === input ? 'the input itself'
  : [h.name, h.code === undefined ? null : h.code, retryOf(h.retry), h.phase === undefined ? null : h.phase, h.recoverable === undefined ? null : h.recoverable, h.message, h.cause === input]);
const caught = (fn, input) => {
  try {
    return ['v', fn()];
  } catch (e) {
    return ['t', haltOf(e, input)];
  }
};
function pushOutcomeAnswers(po) {
  const lost = lostCreateInputs().map(([error, type]) => {
    const what = WHAT(type);
    const view = po.lostViewAnswer(error);
    const record = po.viewCreatesIn({ dir: '', env: '' }, () => 'loaded');
    return [
      caught(() => haltOf(po.unansweredCreateHalt(error, what), error), error),
      view ? [view.words, view.reason === undefined ? null : view.reason, view.answered === undefined ? null : view.answered === error ? 'self' : 'inner'] : null,
      caught(() => haltOf(record.lost({}, error, what), error), error),
      po.sdkWordsOf(error, type),
    ];
  });
  const pushes = pushResults().map((result) => {
    const warned = [];
    const required = caught(() => { const r = po.requireSuccessfulPush(result, undefined, (w) => warned.push(w)); return r === result ? 'the result' : r; }, result && result.error);
    const named = caught(() => { po.requireSuccessfulPush(result, 'view All Projects', () => {}, { ownCreate: true }); return 'returned'; }, result && result.error);
    const partial = [];
    po.reportPartialPush(result, 'app Contoso', (w) => partial.push(w), true);
    return [po.pushFailed(result), required, warned, named, partial];
  });
  const scopes = scopeInputs().map((scope) => {
    let loaded = 0;
    const port = po.viewCreatesIn(scope, () => { loaded += 1; return 'record'; });
    return port === 'record' ? [loaded] : [loaded, Object.keys(port).join(',')];
  });
  const cause = { message: 'cause' };
  const stops = [
    haltOf(po.viewRerunHalt('All Projects', ID, { words: 'returned HTTP 503' }, cause), cause),
    haltOf(po.viewRerunHalt('All Projects', ID, { words: 'w', reason: 'r' }, cause), cause),
    haltOf(po.viewUnrecordedHalt(ID, cause), cause),
    haltOf(po.viewContinuationRefused('All Projects', ID, 'its draft changed', cause), cause),
    haltOf(po.viewContinuationRefused('All Projects', '', 'its draft changed', cause), cause),
    haltOf(po.viewProofUnsaved('All Projects', ID, cause), cause),
    haltOf(po.viewUnconfirmed('All Projects', ID, 'a column differs', cause), cause),
  ];
  return { lost, pushes, scopes, stops, reset: po.RESET_WORKSPACE };
}

// The record keeps each string longer than 24 characters once: in the answers it is '#<index>' into `strings`. (No answer string
// starts with '#', which pack checks.)
function packAnswers(answers) {
  const table = new Map();
  const pack = (v) => {
    if (typeof v === 'string') {
      if (v.startsWith('#')) throw new Error('an answer string starts with #');
      if (v.length <= 24) return v;
      if (!table.has(v)) table.set(v, table.size);
      return '#' + table.get(v);
    }
    if (Array.isArray(v)) return v.map(pack);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pack(x)]));
    return v;
  };
  const packed = pack(answers);
  return { strings: [...table.keys()], answers: packed };
}
function unpackAnswers({ strings, answers }) {
  const unpack = (v) => (typeof v === 'string' && v.startsWith('#') ? strings[Number(v.slice(1))] : Array.isArray(v) ? v.map(unpack)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unpack(x)])) : v);
  return unpack(answers);
}

module.exports = { ID, WHAT, createUrls, lostCreateInputs, pushResults, scopeInputs, pushOutcomeAnswers, packAnswers, unpackAnswers };
