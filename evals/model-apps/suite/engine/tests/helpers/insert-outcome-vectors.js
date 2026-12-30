'use strict';
// The decisions of the sample rows' bulk insert (the insert-outcome module): which failures prove the insert did not run, which may have
// written rows and stop the build, and the maker's words for each stop. Written to run in Node AND in a hosted realm
// (helpers/hosted-realm.js), so it requires nothing: the module under test and the answer-evidence module that marks a transport Error
// are handed in. Every answer is plain data (strings, numbers, booleans, arrays, objects), so the two realms' answers compare as JSON.

const ORG = 'https://contoso.crm.dynamics.com';
const URLS = Object.freeze({
  namespaced: `${ORG}/api/data/v9.0/contoso_things/Microsoft.Dynamics.CRM.CreateMultiple`,
  bare: `${ORG}/api/data/v9.0/contoso_things/CreateMultiple`,
  query: `${ORG}/api/data/v9.0/contoso_things/Microsoft.Dynamics.CRM.createmultiple?x=1`,
  slash: `${ORG}/api/data/v9.0/contoso_things/CreateMultiple/`,
  entitySet: `${ORG}/api/data/v9.0/EntityDefinitions(LogicalName='contoso_thing')?$select=EntitySetName`,
  lookalike: `${ORG}/api/data/v9.0/contoso_things/CreateMultipleThings`,
  none: undefined,
});
const SERVICE_PROTECTION = { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } };
const LOCK = { error: { code: '0x80071151', message: 'Cannot start another [Import] because there is a previous [Import] running at this moment.' } };
const HISTORY = Symbol.for('power-platform-skills.http-send-history');

// The transport failures behind a status-0 ConnectionError: [label, cause code, the words after the url, how the cause is marked].
const CAUSES = Object.freeze([
  ['hangup', 'ECONNRESET', 'Request failed: socket hang up', null],
  ['timeout', 'ETIMEDOUT', 'Request failed: connect ETIMEDOUT 203.0.113.10:443', null],
  ['timedOutWords', null, 'The request timed out', null],
  ['dnsAgain', 'EAI_AGAIN', 'Request failed: getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', null],
  ['dnsNotFound', 'ENOTFOUND', 'Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com', null],
  ['refused', 'ECONNREFUSED', 'Request failed: connect ECONNREFUSED 203.0.113.10:443', null],
  ['tls', null, 'Request failed: Client network socket disconnected before secure TLS connection was established', null],
  ['unnamed', null, 'The request failed', null],
  ['cutOff', null, 'Request failed: response body exceeded the limit', null],
  ['begunDns', 'EAI_AGAIN', 'Request failed: getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', 'begun'],
  ['notSent', 'ECONNRESET', 'Request failed: socket hang up', 'notSent'],
  ['notSentUnnamed', null, 'The request failed', 'notSent'],
]);

const plain = (value) => (value === undefined ? '<undefined>' : JSON.parse(JSON.stringify(value)));
function thrown(error, sent) {
  if (error === null || typeof error !== 'object') return { threw: String(error) };
  return {
    name: error.name, message: error.message, code: error.code === undefined ? '<none>' : error.code,
    keys: Object.keys(error), causeIsSent: error.cause === sent, hasCause: 'cause' in error,
  };
}

// An SDK ConnectionError as the vendored client raises it (code CONNECTION_ERROR, `HTTP <status> from <url>: …` or
// `Transport failure reaching <url>: …`), its cause the transport's Error or the answer's body.
function connectionError(evidence, { url, status, words, causeCode, mark, body, history }) {
  const message = status > 0 ? `HTTP ${status} from ${url}: ${words}` : `Transport failure reaching ${url}: ${words}`;
  const error = new Error(message);
  error.name = 'ConnectionError';
  error.code = 'CONNECTION_ERROR';
  error.statusCode = status;
  if (url !== undefined) error.url = url;
  let cause;
  if (body !== undefined) cause = JSON.parse(JSON.stringify(body));
  else if (status === 0) {
    cause = new Error(words);
    if (causeCode) cause.code = causeCode;
    if (mark === 'begun') evidence.markBulkCreateFailure(cause, { incompleteResponse: true, statusCode: 200 });
    if (mark === 'notSent') evidence.markBulkCreateFailure(cause, evidence.stampAnswerEvidence({}, { kind: 'not-sent', cause: 'connect-refused' }));
  }
  if (cause !== null && typeof cause === 'object' && history !== undefined) cause[HISTORY] = { earlierAmbiguous: history };
  if (cause !== undefined) error.cause = cause;
  return error;
}

function outcomeVectors(outcome, evidence) {
  const out = [];
  const record = (label, error, options) => {
    let result;
    try { result = plain(outcome.bulkInsertOutcomeUnknown(error, options)); } catch (e) { result = { threw: thrown(e) }; }
    out.push([label, result]);
  };
  for (const [u, url] of Object.entries(URLS)) {
    for (const sent of [false, true]) {
      const opt = sent ? { sent: true } : undefined;
      for (const [c, causeCode, words, mark] of CAUSES) record(`${u} 0 ${c} sent=${sent}`, connectionError(evidence, { url, status: 0, words, causeCode, mark }), opt);
      for (const status of [400, 401, 403, 404, 408, 409, 412, 425, 500, 502, 503, 504]) {
        record(`${u} ${status} sent=${sent}`, connectionError(evidence, { url, status, words: 'Refused.' }), opt);
      }
      for (const [b, body] of [['protection', SERVICE_PROTECTION], ['lock', LOCK], ['text', 'Too Many Requests']]) {
        for (const history of [false, true, undefined]) {
          record(`${u} 429 ${b} history=${history} sent=${sent}`, connectionError(evidence, { url, status: 429, words: 'Too Many Requests', body, history }), opt);
        }
      }
    }
  }
  const idsMissing = new Error("CreateMultiple on 'contoso_thing' returned 0 id(s) for 2 row(s)");
  idsMissing.code = 'INVALID_ARGUMENT';
  record('ids missing', idsMissing);
  record('ids missing sent', idsMissing, { sent: true });
  const typed = new Error('The table is not there.');
  typed.code = 'NOT_FOUND';
  typed.url = URLS.namespaced;
  typed.statusCode = 404;
  record('typed not found at the insert', typed);
  const noStatus = new Error('Something broke.');
  noStatus.url = URLS.namespaced;
  record('no status at the insert', noStatus);
  record('no status sent', new Error('Something broke.'), { sent: true });
  record('null', null);
  record('null sent', null, { sent: true });
  record('string sent', 'boom', { sent: true });
  record('status as text', Object.assign(new Error('x'), { url: URLS.namespaced, statusCode: '500' }));
  record('empty options', connectionError(evidence, { url: URLS.entitySet, status: 503, words: 'Busy.' }), {});
  for (const [u, url] of Object.entries(URLS)) out.push([`isBulkInsertUrl ${u}`, outcome.isBulkInsertUrl(url)]);
  out.push(['isBulkInsertUrl number', outcome.isBulkInsertUrl(42)]);
  out.push(['SAMPLE_DATA_OUTCOME_UNKNOWN', outcome.SAMPLE_DATA_OUTCOME_UNKNOWN]);
  return out;
}

// A seeder whose seedRecordGraph answers each call from `script` in turn: `{ throw: error }`, `{ ids: [...] }`, `{ out: value }`; and
// a counting view of the inserts that left (`sends`), which a call advances when `leaves` is true.
function scriptedSeeder(script) {
  const calls = [];
  let sends = 0;
  return {
    calls,
    bulkSends: () => sends,
    seeder: {
      async seedRecordGraph(groups, options) {
        const step = script[calls.length];
        calls.push({ groups: plain(groups), options: plain(options) });
        if (step.leaves) sends += 1;
        if (step.throw) throw step.throw;
        if ('out' in step) return step.out;
        return { createdIds: { contoso_thing: step.ids } };
      },
    },
  };
}

const ID = (n) => `0000000${n}-aaaa-4bbb-8ccc-${String(n).padStart(12, 'd')}`;
const EMPTY = '00000000-0000-0000-0000-000000000000';

// One scenario of SCENARIOS (or of the edges below) through sampleInsertStep, wave by wave, with the rows named `names`.
async function runScenario(outcome, s, names) {
  const run = scriptedSeeder(s.waves.map(([, step]) => step));
  const seeded = s.seeded ? seededWith(s.seeded) : null;
  // Each row's key value (a keyed group's rows have one each unless the scenario says), and what the seeder's view heard of the wave being made.
  let wave = null;
  const step = outcome.sampleInsertStep(run.seeder, {
    table: 'contoso_thing', matchOn: s.matchOn, rowNames: names,
    keyOf: (i) => (s.keys ? s.keys[i] : `k${i}`),
    heard: () => (wave.heard ? { ids: wave.heard.ids, found: new Map(wave.heard.found || []) } : null),
    ...(s.counting ? { bulkSends: run.bulkSends } : {}),
    seeded, ids: s.ids ? () => ['id-reader'] : null,
  });
  const waves = [];
  for (const [indexes, scripted] of s.waves) {
    wave = scripted;
    try {
      const got = await step.insert({ table: 'contoso_thing', rows: indexes.length }, { wave: waves.length }, indexes);
      waves.push({ ok: plain(got) });
    } catch (e) {
      waves.push({ threw: thrown(e, scripted.throw) });
      break;
    }
  }
  return { waves, calls: run.calls, seeded: seeded ? [...seeded.done.keys()] : null };
}
const seededWith = (entries) => ({ environment: ORG, done: new Map(entries.map(([t, ids]) => [JSON.stringify([ORG, t]), () => ids])) });

async function stepVectors(outcome, evidence) {
  const out = [];
  const reset = connectionError(evidence, { url: URLS.namespaced, status: 0, words: 'Request failed: socket hang up', causeCode: 'ECONNRESET' });
  const dns = connectionError(evidence, { url: URLS.namespaced, status: 0, words: 'Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com', causeCode: 'ENOTFOUND' });
  const refused400 = connectionError(evidence, { url: URLS.namespaced, status: 400, words: 'Bad row.' });
  const read503 = connectionError(evidence, { url: URLS.entitySet, status: 503, words: 'Busy.' });
  const names = ['Alpha', 'Beta', '', 'Delta'];
  // [label, { matchOn, script (per wave: { indexes, step }), counting, seeded, ids }]
  const SCENARIOS = [
    ['keyless ok', { waves: [[[0, 1, 2, 3], { ids: [ID(1), ID(2), ID(3), ID(4)], leaves: true }]], counting: true }],
    ['keyless ok upper-case ids', { waves: [[[0, 1], { ids: [ID(1).toUpperCase(), ID(2)], leaves: true }]], counting: true }],
    ['keyless empty guid', { waves: [[[0, 1], { ids: [ID(1), EMPTY], leaves: true }]], counting: true }],
    ['keyless repeated id', { waves: [[[0, 1], { ids: [ID(1), ID(1)], leaves: true }]], counting: true }],
    ['keyless short', { waves: [[[0, 1], { ids: [ID(1)], leaves: true }]], counting: true }],
    ['keyless nulls', { waves: [[[0, 1], { ids: [null, null], leaves: true }]], counting: true }],
    ['keyless no createdIds', { waves: [[[0, 1], { out: {}, leaves: true }]], counting: true }],
    ['keyless null answer', { waves: [[[0, 1], { out: null, leaves: true }]], counting: true }],
    ['keyless reset', { waves: [[[0, 1, 2, 3], { throw: reset, leaves: true }]], counting: true }],
    ['keyless reset no view', { waves: [[[0, 1, 2, 3], { throw: reset }]], counting: false }],
    ['keyless dns not sent', { waves: [[[0, 1], { throw: dns }]], counting: true }],
    ['keyless 400', { waves: [[[0, 1], { throw: refused400, leaves: true }]], counting: true }],
    ['keyless read 503 before send', { waves: [[[0, 1], { throw: read503 }]], counting: true }],
    ['keyless read 503 after send', { waves: [[[0, 1], { throw: read503, leaves: true }]], counting: true }],
    ['keyless waves second dns', { waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true }], [[2, 3], { throw: dns }]], counting: true }],
    ['keyless waves second reset', { waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true }], [[2, 3], { throw: reset, leaves: true }]], counting: true }],
    ['keyless waves repeat across', { waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true }], [[2, 3], { ids: [ID(2), ID(3)], leaves: true }]], counting: true }],
    ['keyless seeded others', { waves: [[[0, 1], { throw: reset, leaves: true }]], counting: true, seeded: [['contoso_other', [ID(9)]], ['contoso_more', [ID(8)]], ['contoso_thing', [ID(7)]]] }],
    ['keyless seeded one other', { waves: [[[0, 1], { throw: reset, leaves: true }]], counting: true, seeded: [['contoso_other', [ID(9)]]] }],
    ['keyless records seeded', { waves: [[[0, 1, 2, 3], { ids: [ID(1), ID(2), ID(3), ID(4)], leaves: true }]], counting: true, seeded: [], ids: true }],
    ['keyed found nothing sent', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), ID(2)] }]], counting: true }],
    // Two rows with one key value may share an id, or each have one; two with different ones cannot share.
    ['keyed sent equal keys', { matchOn: 'contoso_code', keys: ['a', 'a'], waves: [[[0, 1], { ids: [ID(1), ID(1)], leaves: true }]], counting: true }],
    ['keyed sent one id for two keys', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), ID(1)], leaves: true }]], counting: true }],
    ['keyed found one id for two keys', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), ID(1)] }]], counting: true }],
    ['keyed waves one id for two keys', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true }], [[2, 3], { ids: [ID(2), ID(3)], leaves: true }]], counting: true }],
    ['keyed waves one key under two ids', { matchOn: 'contoso_code', keys: ['a', 'b', 'a', 'c'], waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true }], [[2, 3], { ids: [ID(3), ID(4)], leaves: true }]], counting: true }],
    // What the service itself answered, heard by the seeder's view: the found row by its key, the inserted one by its place.
    ['keyed heard found and inserted', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true, heard: { ids: [ID(2).toUpperCase()], found: [['k0', [ID(1)]]] } }]], counting: true }],
    ['keyed heard equal keys inserted once', { matchOn: 'contoso_code', keys: ['a', 'a'], waves: [[[0, 1], { ids: [ID(1), ID(1)], leaves: true, heard: { ids: [ID(1)] } }]], counting: true }],
    ['keyed heard equal keys inserted twice', { matchOn: 'contoso_code', keys: ['a', 'a'], waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true, heard: { ids: [ID(1), ID(2)] } }]], counting: true }],
    ['keyed heard another id inserted', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true, heard: { ids: [ID(3)], found: [['k0', [ID(1)]]] } }]], counting: true }],
    ['keyed heard another id found', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true, heard: { ids: [ID(2)], found: [['k0', [ID(3)]]] } }]], counting: true }],
    ['keyed heard an id too many', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true, heard: { ids: [ID(2), ID(3)], found: [['k0', [ID(1)]]] } }]], counting: true }],
    ['keyed heard nothing sent and a row not found', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), ID(2)], heard: { ids: null, found: [['k0', [ID(1)]]] } }]], counting: true }],
    ['keyless heard', { waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true, heard: { ids: [ID(1), ID(2)] } }]], counting: true }],
    ['keyless heard no list', { waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true, heard: { ids: null } }]], counting: true }],
    ['keyed sent empty', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), EMPTY], leaves: true }]], counting: true }],
    ['keyed no view', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), ID(2)] }]], counting: false }],
    ['keyed no view not ids', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: ['row-1', 'row-2'] }]], counting: false }],
    ['keyed no view empty', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: ['row-1', ''] }]], counting: false }],
    ['keyed reset', { matchOn: 'contoso_code', waves: [[[0, 1], { throw: reset, leaves: true }]], counting: true }],
    ['keyed waves found then reset', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), ID(2)] }], [[2, 3], { throw: reset, leaves: true }]], counting: true }],
    ['keyed waves sent then dns', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true }], [[2, 3], { throw: dns }]], counting: true }],
  ];
  for (const [label, s] of SCENARIOS) out.push([label, await runScenario(outcome, s, names)]);
  // reuseSeededThisRun: a keyless table this invocation proved it inserted is skipped, its ids reused.
  for (const [label, seeded, table] of [
    ['reuse hit', seededWith([['contoso_thing', [ID(1)]]]), 'Contoso_Thing'],
    ['reuse other environment', { environment: 'https://other.crm.dynamics.com', done: seededWith([['contoso_thing', [ID(1)]]]).done }, 'contoso_thing'],
    ['reuse miss', seededWith([]), 'contoso_thing'],
    ['reuse none', null, 'contoso_thing'],
  ]) {
    const skips = [];
    const createdIds = {};
    const records = {};
    const reused = outcome.reuseSeededThisRun(seeded, { table, label: 'Sample rows for Thing', runner: { skip: (...a) => skips.push(a) }, createdIds, records });
    out.push([label, { reused, skips, createdIds: plain(createdIds), records: plain(records) }]);
  }
  return out;
}

// Edges recorded after the first golden, from the same unchanged module: the undici timeouts behind a status-0 failure, the maker's
// words when more than ten rows (or only unnamed rows) may have been written, a keyed wave the SDK found without sending whose ids are
// short or blank (refused since every row's id is checked, sent or not), and a keyless insert whose second wave is refused outright after the first was written.
async function edgeVectors(outcome, evidence) {
  const out = [];
  for (const [label, causeCode, words] of [
    ['headersTimeout', 'UND_ERR_HEADERS_TIMEOUT', 'Request failed: Headers Timeout Error'],
    ['bodyTimeout', 'UND_ERR_BODY_TIMEOUT', 'Request failed: Body Timeout Error'],
    ['socketUndici', 'UND_ERR_SOCKET', 'Request failed: other side closed'],
  ]) {
    for (const sent of [false, true]) {
      let result;
      try { result = plain(outcome.bulkInsertOutcomeUnknown(connectionError(evidence, { url: URLS.namespaced, status: 0, words, causeCode, mark: null }), sent ? { sent: true } : undefined)); } catch (e) { result = { threw: thrown(e) }; }
      out.push([`namespaced 0 ${label} sent=${sent}`, result]);
    }
  }
  const reset = connectionError(evidence, { url: URLS.namespaced, status: 0, words: 'Request failed: socket hang up', causeCode: 'ECONNRESET' });
  const refused400 = connectionError(evidence, { url: URLS.namespaced, status: 400, words: 'Bad row.' });
  const many = Array.from({ length: 12 }, (_, i) => `Row ${i + 1}`);
  const all = Array.from({ length: 12 }, (_, i) => i);
  for (const [label, s, names] of [
    ['keyless reset twelve names', { waves: [[all, { throw: reset, leaves: true }]], counting: true }, many],
    ['keyless reset eleven of twelve named', { waves: [[all, { throw: reset, leaves: true }]], counting: true }, [...many.slice(0, 11), '']],
    ['keyless reset all blank names', { waves: [[[0, 1, 2], { throw: reset, leaves: true }]], counting: true }, ['', '  ', '']],
    ['keyless reset no names', { waves: [[[0, 1], { throw: reset, leaves: true }]], counting: true }, []],
    ['keyed found nothing sent short', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: [ID(1)] }]], counting: true }, ['Alpha', 'Beta']],
    ['keyed found nothing sent blank', { matchOn: 'contoso_code', waves: [[[0, 1], { ids: ['', null] }]], counting: true }, ['Alpha', 'Beta']],
    ['keyed found nothing sent no createdIds', { matchOn: 'contoso_code', waves: [[[0, 1], { out: {} }]], counting: true }, ['Alpha', 'Beta']],
    ['keyless waves second 400', { waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true }], [[2, 3], { throw: refused400, leaves: true }]], counting: true }, ['Alpha', 'Beta', 'Gamma', 'Delta']],
    ['keyless waves second 400 not counted', { waves: [[[0, 1], { ids: [ID(1), ID(2)], leaves: true }], [[2, 3], { throw: refused400 }]], counting: false }, ['Alpha', 'Beta', 'Gamma', 'Delta']],
  ]) out.push([label, await runScenario(outcome, s, names)]);
  return out;
}

async function insertOutcomeVectors(outcome, evidence) {
  return { outcome: outcomeVectors(outcome, evidence), steps: await stepVectors(outcome, evidence), edges: await edgeVectors(outcome, evidence) };
}

module.exports = { insertOutcomeVectors };
