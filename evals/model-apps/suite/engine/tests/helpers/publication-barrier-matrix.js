'use strict';
// The publication barrier's decision matrix: one request sent through a gated transport of a fresh barrier in one state, and what
// came of it — sent (the request the transport was handed: the same object, or the trimmed copy's body and content-length), answered
// locally (status and body), or refused by a throw (code, words, the cause's words) — with the barrier's withheld() record, the
// permit's and the pin's callbacks, and what the same request does once every hold and pin the state placed is released. Plain data
// out (each answer, record and refusal kept once, rows naming them by index), so the barrier's decisions can be pinned as a golden
// from the module before it moved into the engine, and run on the engine's modules in a bare-V8 realm (no Buffer, no URL).
//
// Axes: methods × address forms × publish actions (matrix A); body forms × payloads (matrix B); change-set shapes (matrix C); writes a
// create pin screens (matrix D); each under every barrier state (STATES). `bytes` turns a Uint8Array (the engine's own UTF-8 encoding
// of a body text) into a body form of the host: `host` (its byte type: a Buffer on Node), `plain` (a plain Uint8Array), `foreign`
// (a Uint8Array made in another realm).

const { encodeUtf8 } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
const { withRequestScope } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const ROOT = '/api/data/v9.2/';
const HELD = 'contoso_project';
const OTHER = 'contoso_task';
const DASH = '55555555-5555-4555-8555-555555555555';
const PIN_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

const xmlOf = (...tables) => `<importexportxml><entities>${tables.map((t) => `<entity>${t}</entity>`).join('')}</entities><nodes/></importexportxml>`;
const publishBody = (...tables) => JSON.stringify({ ParameterXml: xmlOf(...tables) });

const METHODS = ['POST', 'post', 'PATCH', 'GET', 'DELETE'];
// An action's address in each form a caller may write it: `a` is the action's last segment.
const ADDRESS_FORMS = [
  ['absolute', (a) => `${ORIGIN}${ROOT}${a}`],
  ['root-relative', (a) => `${ROOT}${a}`],
  ['relative', (a) => a],
  ['query', (a) => `${ORIGIN}${ROOT}${a}?x=1`],
  ['fragment', (a) => `${ORIGIN}${ROOT}${a}#f`],
  ['upper', (a) => `${ORIGIN}${ROOT}${a.toUpperCase()}`],
  ['lower', (a) => `${ORIGIN}${ROOT}${a.toLowerCase()}`],
  ['encoded', (a) => `${ORIGIN}${ROOT}${a.slice(0, -1)}%${a.charCodeAt(a.length - 1).toString(16)}`],
  ['namespaced', (a) => `${ORIGIN}${ROOT}${a.startsWith('$') ? a : `Microsoft.Dynamics.CRM.${a}`}`],
  ['trailing-slash', (a) => `${ORIGIN}${ROOT}${a}/`],
  ['dot-segment', (a) => `${ORIGIN}${ROOT}x/../${a}`],
];

// One change set of `parts` ([method, target, body?]) in a batch, as the SDK writes it; `eol` the line end.
function batchOf(parts, { eol = '\r\n', boundary = 'batch_1', changeset = 'changeset_1', close = true } = {}) {
  const lines = [`--${boundary}`, `Content-Type: multipart/mixed; boundary=${changeset}`, ''];
  parts.forEach(([method, target, body], i) => {
    lines.push(`--${changeset}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${i + 1}`, '', `${method} ${target} HTTP/1.1`, 'Content-Type: application/json', '', body || '');
  });
  lines.push(`--${changeset}--`);
  if (close) lines.push(`--${boundary}--`);
  return lines.join(eol) + eol;
}
const batchType = (boundary = 'batch_1') => `multipart/mixed; boundary=${boundary}`;
const PUBLISH_PART = (tables) => ['POST', `${ROOT}PublishXml`, publishBody(...tables)];

// The payloads: [name, method, action (the address's last segment), text, content type].
const PUBLISH_ACTIONS = [
  ['PublishXml-held', 'PublishXml', publishBody(HELD), 'application/json'],
  ['PublishAllXml', 'PublishAllXml', '{}', 'application/json'],
  ['$batch-held', '$batch', batchOf([PUBLISH_PART([HELD])]), batchType()],
];
const PAYLOADS = [
  ['PublishXml-held', 'POST', 'PublishXml', publishBody(HELD), 'application/json'],
  ['PublishXml-mixed', 'POST', 'PublishXml', JSON.stringify({ ParameterXml: xmlOf(HELD, OTHER), Note: 'é ✓ 😀' }), 'application/json'],
  ['PublishXml-other', 'POST', 'PublishXml', publishBody(OTHER), 'application/json'],
  ['PublishXml-dashboard', 'POST', 'PublishXml', JSON.stringify({ ParameterXml: `<importexportxml><dashboards><dashboard>${DASH}</dashboard></dashboards></importexportxml>` }), 'application/json'],
  ['$batch-held', 'POST', '$batch', batchOf([PUBLISH_PART([HELD])]), batchType()],
  ['create-pinned', 'POST', 'savedqueries', JSON.stringify({ name: 'Draft', savedqueryid: PIN_ID }), 'application/json'],
];
const BATCHES = [
  ['crlf-held', batchOf([PUBLISH_PART([HELD])]), batchType()],
  ['lf-held', batchOf([PUBLISH_PART([HELD])], { eol: '\n' }), batchType()],
  ['beside-writes', batchOf([['PATCH', `${ROOT}accounts(1)`, '{"name":"x"}'], PUBLISH_PART([HELD]), ['DELETE', `${ROOT}contacts(2)`]]), batchType()],
  ['other-only', batchOf([PUBLISH_PART([OTHER])]), batchType()],
  ['writes-only', batchOf([['PATCH', `${ROOT}accounts(1)`, '{"name":"x"}']]), batchType()],
  ['publish-all', batchOf([['POST', `${ROOT}PublishAllXml`, '{}']]), batchType()],
  ['nested', batchOf([['POST', `${ROOT}$batch`, batchOf([PUBLISH_PART([HELD])], { boundary: 'inner', changeset: 'inner_cs' })]]), batchType()],
  ['boundary-mismatch', batchOf([PUBLISH_PART([HELD])]), batchType('other_boundary')],
  ['unclosed', batchOf([PUBLISH_PART([HELD])], { close: false }), batchType()],
  ['no-content-type', batchOf([PUBLISH_PART([HELD])]), undefined],
  ['quoted-boundary', batchOf([PUBLISH_PART([HELD])]), 'multipart/mixed; boundary="batch_1"'],
  ['pinned-create-part', batchOf([['POST', `${ROOT}savedqueries`, JSON.stringify({ name: 'Draft', savedqueryid: PIN_ID })]]), batchType()],
];
const PIN_WRITES = [
  ['create-match', 'POST', `${ORIGIN}${ROOT}savedqueries`, JSON.stringify({ name: 'Draft', savedqueryid: PIN_ID })],
  ['create-changed', 'POST', `${ORIGIN}${ROOT}savedqueries`, JSON.stringify({ name: 'Edited', savedqueryid: PIN_ID })],
  ['create-no-id', 'POST', `${ORIGIN}${ROOT}savedqueries`, JSON.stringify({ name: 'Draft' })],
  ['patch-row', 'PATCH', `${ORIGIN}${ROOT}savedqueries(${PIN_ID})`, '{"name":"x"}'],
  ['delete-row', 'DELETE', `${ORIGIN}${ROOT}savedqueries(${PIN_ID.toUpperCase()})`, undefined],
  ['names-row', 'POST', `${ORIGIN}${ROOT}accounts`, JSON.stringify({ ref: PIN_ID.replace(/-/g, '') })],
  ['other-write', 'PATCH', `${ORIGIN}${ROOT}accounts(1)`, '{"name":"x"}'],
];

// Each state makes a fresh barrier, gates a recording transport and places what it names. `wrap(req)` sends a request under the
// state's permit, when it has one; `release()` ends every hold and pin it placed (blocks, routes and withhold-all stay).
const STATES = {
  inert: () => ({}),
  'held-table': (b) => { b.hold('T', [{ type: 'table', table: HELD }], [], 'a declared form'); return { release: () => b.release('T') }; },
  'blocked-table': (b) => { b.block(HELD, 'a refused form'); return {}; },
  'routed-table': (b) => { b.route(HELD, 'a managed group'); return {}; },
  'held-dashboard': (b) => { b.hold('D', [{ type: 'dashboard', id: DASH }], [], 'a declared dashboard'); return { release: () => b.release('D') }; },
  pin: (b, rec) => { const pin = b.pinCreate({ collection: 'savedqueries', idField: 'savedqueryid', id: PIN_ID, matches: (body) => body.name === 'Draft', onAnswer: (a) => rec.push(`answer:${a && a.statusCode}`) }); return { pin, release: () => pin.release() }; },
  'pin-and-held': (b, rec) => { const s = STATES.pin(b, rec); b.hold('T', [{ type: 'table', table: HELD }], [], 'a declared form'); return { pin: s.pin, release: () => { s.release(); b.release('T'); } }; },
  'withhold-all': () => ({}),
  'own-permit': (b, rec) => permitState(b, b, rec),
  'foreign-permit': (b, rec, barriers) => permitState(b, barriers.createPublicationBarrier(), rec),
  'spent-permit': (b, rec) => ({ ...permitState(b, b, rec), spend: true }),
  'ended-permit': (b, rec) => { const s = permitState(b, b, rec); s.end(); return s; },
};
function permitState(barrier, issuer, rec) {
  barrier.hold('T', [{ type: 'table', table: HELD }], [], 'a managed publication');
  if (issuer !== barrier) issuer.hold('T', [{ type: 'table', table: HELD }], [], 'a managed publication');
  const { facets, end } = issuer.sendPermitFacets({
    token: 'T',
    scope: { type: 'table', table: HELD },
    onDispatch: () => rec.push('dispatch'),
    onWithheld: () => rec.push('withheld'),
    onRefused: () => rec.push('refused'),
  });
  return { wrap: (req) => withRequestScope(req, facets), end, release: () => barrier.release('T') };
}

function makeTable() {
  const list = [];
  const at = new Map();
  return { list, of(value) { const key = JSON.stringify(value); if (!at.has(key)) { at.set(key, list.length); list.push(value); } return at.get(key); } };
}

/**
 * @param {{ createPublicationBarrier: Function, createWithholdAllBarrier: Function }} barriers
 * @param {{ host(u8: Uint8Array): *, plain(u8: Uint8Array): *, foreign(u8: Uint8Array): * }} bytes
 */
async function barrierMatrix(barriers, bytes) {
  const outcomes = makeTable();
  const records = makeTable();
  const rows = {};

  async function sendOnce(gated, req) {
    try {
      const answer = await gated(req);
      return { answer };
    } catch (err) {
      return { err };
    }
  }
  function outcomeOf(result, req, sent, before) {
    if (sent.length > before) {
      const handed = sent[sent.length - 1];
      if (handed === req) return outcomes.of(['sent', 'same']);
      const cl = handed.headers ? Object.entries(handed.headers).filter(([k]) => k.toLowerCase() === 'content-length').map(([, v]) => v) : [];
      return outcomes.of(['sent', typeof handed.body === 'string' ? handed.body : `<${typeof handed.body}>`, cl]);
    }
    if (result.err) {
      const e = result.err;
      return outcomes.of(['threw', e && e.code, e && e.message, e && e.cause ? String(e.cause.message || e.cause) : null]);
    }
    const a = result.answer || {};
    return outcomes.of(['answered', a.statusCode, a.body]);
  }

  async function run(stateName, method, url, body, contentType) {
    const barrier = stateName === 'withhold-all' ? barriers.createWithholdAllBarrier('a declared app') : barriers.createPublicationBarrier();
    const sent = [];
    const gated = barrier.gateRequest((req) => { sent.push(req); return Promise.resolve({ statusCode: 200, headers: {}, body: '{}' }); });
    const rec = [];
    const state = STATES[stateName](barrier, rec, barriers);
    const headers = { 'Content-Length': '999' };
    if (contentType !== undefined) headers['content-type'] = contentType;
    const make = () => {
      const req = { method, url, headers: { ...headers }, body };
      return state.wrap ? state.wrap(req) : req;
    };
    if (state.spend) {
      await sendOnce(gated, state.wrap({ method: 'POST', url: `${ORIGIN}${ROOT}PublishXml`, headers: {}, body: publishBody(HELD) }));
      rec.push('|');
    }
    const req = make();
    const first = outcomeOf(await sendOnce(gated, req), req, sent, state.spend ? 1 : 0);
    const withheld = records.of(barrier.withheld());
    const pin = state.pin ? `${state.pin.checked ? 'C' : ''}${state.pin.refused ? 'R' : ''}` : '';
    if (state.release) state.release();
    const again = make();
    const count = sent.length;
    const second = outcomeOf(await sendOnce(gated, again), again, sent, count);
    return [first, withheld, rec.join(','), pin, second];
  }

  const textForms = [
    ['text', (t) => t],
    ['host-bytes', (t) => bytes.host(encodeUtf8(t))],
    ['plain-bytes', (t) => bytes.plain(encodeUtf8(t))],
    ['foreign-bytes', (t) => bytes.foreign(encodeUtf8(t))],
    ['object', (t) => { try { return JSON.parse(t); } catch { return { text: t }; } }],
    ['null', () => null],
    ['undefined', () => undefined],
    ['empty-text', () => ''],
    ['empty-bytes', () => bytes.host(new Uint8Array(0))],
    ['invalid-utf8', (t) => bytes.host(withInvalidByte(encodeUtf8(t)))],
    ['bom-text', (t) => `\uFEFF${t}`],
    ['bom-bytes', (t) => bytes.host(encodeUtf8(`\uFEFF${t}`))],
  ];

  for (const stateName of Object.keys(STATES)) {
    for (const method of METHODS) {
      for (const [form, at] of ADDRESS_FORMS) {
        for (const [name, action, text, type] of PUBLISH_ACTIONS) {
          rows[`A|${stateName}|${method}|${form}|${name}`] = await run(stateName, method, at(action), text, type);
        }
      }
    }
    for (const [bodyForm, of] of textForms) {
      for (const [name, method, action, text, type] of PAYLOADS) {
        rows[`B|${stateName}|${bodyForm}|${name}`] = await run(stateName, method, `${ORIGIN}${ROOT}${action}`, of(text), type);
      }
    }
    for (const [name, text, type] of BATCHES) {
      for (const [bodyForm, of] of textForms.slice(0, 2)) {
        rows[`C|${stateName}|${bodyForm}|${name}`] = await run(stateName, 'POST', `${ORIGIN}${ROOT}$batch`, of(text), type);
      }
    }
    for (const [name, method, url, text] of PIN_WRITES) {
      for (const [bodyForm, of] of textForms.slice(0, 2)) {
        rows[`D|${stateName}|${bodyForm}|${name}`] = await run(stateName, method, url, text === undefined ? undefined : of(text), 'application/json');
      }
    }
  }
  return { outcomes: outcomes.list, records: records.list, rows };
}

// The bytes with one 0xFF (never valid in UTF-8) put in just before the last `<`, inside the ParameterXml text where there is one.
function withInvalidByte(u8) {
  let at = u8.length;
  for (let i = u8.length - 1; i >= 0; i -= 1) if (u8[i] === 0x3c) { at = i; break; }
  const out = new Uint8Array(u8.length + 1);
  for (let i = 0; i < at; i += 1) out[i] = u8[i];
  out[at] = 0xff;
  for (let i = at; i < u8.length; i += 1) out[i + 1] = u8[i];
  return out;
}

module.exports = { barrierMatrix, STATES, METHODS, ADDRESS_FORMS, PUBLISH_ACTIONS, PAYLOADS, BATCHES, PIN_WRITES, HELD, PIN_ID };
