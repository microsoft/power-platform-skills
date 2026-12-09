'use strict';
// The decisions of the dispatch facets (engine/gates/dispatch-facets.js) at the last step before the socket, as values the
// gate makes and reads itself. The publication barrier's screen and its create-pin screen are code outside the gate, and
// what they answer is read here once, CLOSED and BOUNDED, into one of four tagged decisions the run made:
//   pass                        { tag: 'pass', hit }: leave as it is (`hit`: the names the screen says are held, a list)
//   trim                        { tag: 'trim', cut }: leave the gate's own trim of the request (publish-trim.js), cut of
//                               exactly the names `cut` lists - read back from the screen's request, never taken from it
//   withhold(reason, kind)      { tag: 'withhold', kind: 'allCut' | 'indivisible', reason }: answered locally, unsent -
//                               `allCut` everything it publishes is held (the 204 of a publish of nothing), `indivisible`
//                               it cannot be cut down (a publish of everything, a change set, an unreadable one: a 409)
//   refuse(reason)              { tag: 'refuse', reason }: a wiring fault - the gate throws, nothing sent
// Every local answer the client is given (the 204 of an all-cut publish, the 409s of a withheld publish, a pinned create
// and a refused receipt) is generated HERE from the decision, in the shapes host/publication-barrier.js and
// host/managed-feature-contract.js answer with, byte for byte: no envelope a screen or a caller supplied is ever delivered,
// so a screen cannot make a 201 nobody sent into a success, and a real conditional 412 is only ever the service's answer.
// Each decision is THIS request's (`of`, checked by its reader), and an answer is taken only where the barrier gives it:
// the 204 of a publish of nothing only for a PublishXml whose whole target set the gate read (never a PATCH, a create or
// another publish), and only on the barrier's evidence, minted for that very copy, that it withheld exactly that set; a
// 409 only with a reason of the closed list the barrier answers that kind of request with (WITHHELD, PIN_WRITE,
// CHANGE_SET: every slot of a fixed shape, a change set's problem the gate's own reading, the text then the gate's own
// rendering of the template), and an answer object the run has read before (another call's, saved and handed back) is refused.
//
// Read closed: an answer is an object whose prototype is null or a plain object's (another realm's included: the barrier
// may be a host's, behind a bridge), with only the expected own keys, each a data property; a symbol key, an accessor, a
// `then` anywhere on it, an extra field or a reflection that throws refuses it. Lists are arrays with only their indices
// and length. Bounded: at most MAX_KEYS keys, MAX_HIT names in a hit list (each at most MAX_NAME characters), a message of
// at most MAX_MESSAGE characters. A Proxy cannot be told apart from the object it stands for: its traps run here (host
// code), and what they answer is read once and checked as any other answer - detection is not promised.
//
// The loop: prepare -> join -> revalidate. A pass is prepared synchronously (the pins, the screens, the gate's trim); the
// marks it starts are joined (they may suspend); then the request goes through the fence again. Within a pass, the gate
// revalidates on the count of the barrier's changes it keeps itself (publishScreen().watch tells each; read before the pins
// and again at each exit) -
// never by asking a screen again - and a pass whose count moved, a pass or a stop alike, is recomputed before anything
// sticky is set or a caller told (a pin placed meanwhile beats onRefused; a released hold tells no onWithheld). A request
// that has not settled in MAX_ROUNDS passes is refused (NON_CONVERGENT), nothing handed off.

const A = require('./publication-answers.js');
const T = require('./publish-trim.js');
const P = require('./publish-request.js');
const { joinMarks } = require('../context/mark-join.js');
const { readBatchRequest } = require('../codec/batch.js');

const MAX_KEYS = 64;
const MAX_HIT = 1024;
const MAX_NAME = 512;
const MAX_MESSAGE = 8192;
const MAX_BODY = 16384;
const JSON_TYPE = 'application/json; charset=utf-8';
const NEITHER = 'the publication barrier answered neither a request nor a reply';
const NOT_PERMIT = 'the publication barrier answered a request that does not publish exactly its permit\'s scope';
const NOT_TRIM = 'the publication barrier answered a request that is not a trim of the one it screened';
const NOT_THIS = 'the publication barrier answered a reply it does not give to this request';
const MAX_ROUNDS = 3;
const NON_CONVERGENT = `the publication barrier did not settle: its holds or pins changed in each of ${MAX_ROUNDS} passes, and nothing was sent`;
// A pass is never decided while the barrier is half changed: told 'changing', not yet 'changed' (barrier-changes.js).
const UNSETTLED = 'the publication barrier was changing its holds or pins while it was decided, and nothing was sent';
// Whether the run's barrier is half changed (`changes`, gate-run.js): told so, or its own cell says so. The cell is read
// too because a tell can come too late - a run bound during a change hears only its end, and an earlier watcher's callback
// runs before this run is told. Fail closed: a cell that answers anything but `false`, or throws, is a change under way.
function unsettled(changes) {
  if (changes.open) return true;
  if (changes.cell === null) return false;
  try {
    return changes.cell.open !== false;
  } catch {
    return true;
  }
}

const isValue = (v) => v === null || (typeof v !== 'object' && typeof v !== 'function');
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const plainProto = (v) => {
  const proto = Reflect.getPrototypeOf(v);
  return proto === null || Reflect.getPrototypeOf(proto) === null;
};

// `v`'s own data properties, read once into a null-prototype record - every key a string of `keys` (any string, when
// null) - or null. Never throws: a reflection that throws (a revoked Proxy, a trap) refuses.
function closedRecord(v, keys = null) {
  if (v === null || typeof v !== 'object') return null;
  try {
    if (Array.isArray(v) || !plainProto(v) || Reflect.has(v, 'then')) return null;
    const names = Reflect.ownKeys(v);
    if (names.length > MAX_KEYS) return null;
    const out = Object.create(null);
    for (const k of names) {
      if (typeof k !== 'string' || (keys && !keys.includes(k))) return null;
      const d = Reflect.getOwnPropertyDescriptor(v, k);
      if (!d || !Object.prototype.hasOwnProperty.call(d, 'value')) return null;
      out[k] = d.value;
    }
    return out;
  } catch {
    return null;
  }
}

// `v` read once into a fresh frozen array of this realm, each item passing `ok`, at most `max` of them; or null.
function closedList(v, max, ok) {
  try {
    if (!Array.isArray(v) || Reflect.has(v, 'then')) return null;
    const names = Reflect.ownKeys(v);
    const d = Reflect.getOwnPropertyDescriptor(v, 'length');
    const n = d && Object.prototype.hasOwnProperty.call(d, 'value') ? d.value : -1;
    if (!Number.isSafeInteger(n) || n > max || names.length !== n + 1) return null;
    const out = [];
    for (let i = 0; i < n; i += 1) {
      const item = Reflect.getOwnPropertyDescriptor(v, String(i));
      if (!item || !Object.prototype.hasOwnProperty.call(item, 'value') || !ok(item.value)) return null;
      out.push(item.value);
    }
    return Object.freeze(out);
  } catch {
    return null;
  }
}

// A request the screen answered in place of `shown` (the gate's frozen copy it was handed), read closed for the trim check
// (publish-trim.js trimCut compares it with the gate's own trim): only the shown request's own keys; its body text bounded
// BEFORE anything parses it - at most the shown body's length plus MAX_BODY (a trim re-serialises the payload, which can
// lengthen a number such as 1e5; a body of bytes is at least as long as its text), and never past the fixed limit
// publish-trim.js TRIM_BODY_LIMIT, which the shown body must be within too; its headers values or lists of values,
// copied into a null-prototype record of the shown request's header names only - an own `__proto__` (or any other name)
// is refused, never dropped by a plain object's setter.
function closedRequest(v, shown) {
  const shownLength = typeof shown.body === 'string' ? shown.body.length : ArrayBuffer.isView(shown.body) ? shown.body.byteLength : -1;
  const r = closedRecord(v, Object.keys(shown));
  // A fixed limit as well as the relative one (publish-trim.js TRIM_BODY_LIMIT): a shown body past it is never trimmed.
  const most = Math.min(shownLength + MAX_BODY, T.TRIM_BODY_LIMIT);
  if (!r || !hasOwn(r, 'headers') || typeof r.body !== 'string' || shownLength < 0 || shownLength > T.TRIM_BODY_LIMIT || r.body.length > most) return null;
  const h = closedRecord(r.headers, Object.keys(shown.headers).filter((k) => k !== '__proto__'));
  if (!h) return null;
  const headers = Object.create(null);
  for (const k of Object.keys(h)) {
    const list = Array.isArray(h[k]) ? closedList(h[k], MAX_KEYS, isValue) : null;
    if (!list && !isValue(h[k])) return null;
    headers[k] = list || h[k];
  }
  const out = Object.create(null);
  for (const k of Object.keys(r)) out[k] = r[k];
  out.headers = Object.freeze(headers);
  return out;
}

// The reasons the barrier withholds a publish with (host/publication-barrier.js screenPublish), a closed list: each is the
// reason for one kind of request (publish-request.js kindOf; 'unread' a PublishXml whose targets the gate cannot read),
// its one slot a list of names - a table key, or `dashboard <id>` - joined by ', ', e.g.
//   a publish of every table was not sent: the publish of account, dashboard 0f1e2d3c-... is withheld in this run
const WITHHELD = Object.freeze([
  ['all', (names) => `a publish of every table was not sent: the publish of ${names} is withheld in this run`],
  ['batch', (names) => `a batch that publishes ${names} was not sent: the publish of those tables is withheld in this run`],
  ['unread', (names) => `a publish request that could not be read was not sent: the publish of ${names} is withheld in this run`],
]);
// A name of the slot, in the shapes the barrier keys a scope by (publication-answers.js tableKey, dashboardKey): a table's
// logical name (lowercase letters, digits, underscores) or a dashboard's lowercase id - not any text a screen writes.
const NAME = /^(?:dashboard [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z0-9_]{1,128})$/;

// `message` as the gate's own instance of the WITHHELD reason for `kind`, or null: the text around the slot exactly the
// template's, the slot at most MAX_HIT names each a NAME.
function withheldReason(message, kind) {
  for (const [k, make] of WITHHELD) {
    if (k !== kind) continue;
    const [pre, post] = make('\u0000').split('\u0000');
    if (message.length < pre.length + post.length || !message.startsWith(pre) || !message.endsWith(post)) return null;
    const slot = message.slice(pre.length, message.length - post.length);
    const names = slot === '' ? [] : slot.split(', ');
    if (names.length > MAX_HIT || !names.every((n) => NAME.test(n))) return null;
    return make(names.join(', '));
  }
  return null;
}

// The reasons a create pin refuses a write with (host/publication-barrier.js screenPinnedWrite, screenPinnedBatch,
// refusePin), a closed list of templates, each slot of one fixed shape:
//   <what> at <pin id> was not sent: the create of that row is pinned to the draft this build made
// `what` a PIN_WRITE template - {m} the request's own method, {c} a collection's logical name - or, only for a $batch POST,
// a CHANGE_SET template or a PIN_WRITE one followed by ', in a change set' ({m} then a part's method, one of WRITE_METHODS).
// {p}, a change set's reading problem, is never taken from the screen: it must be the gate's own reading of its own copy
// of the request (engine/codec/batch.js readBatchRequest), and that reading is what is rendered. The caller is answered
// the gate's rendering of the template it matched, from those checked slots - no other text a screen wrote reaches it.
const PIN_TAIL = ' was not sent: the create of that row is pinned to the draft this build made';
const PIN_ID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
const IN_SET = ', in a change set';
const WRITE_METHODS = Object.freeze(['POST', 'PATCH', 'PUT', 'DELETE', 'MERGE']);
const SLOT = Object.freeze({ '{m}': '([A-Z]{1,16})', '{c}': '([A-Za-z0-9_]{1,128})', '{p}': '([^\\u0000-\\u001f\\u007f]{1,512})' });
const SLOTS = /\{[mcp]\}/g;
// Each template with its anchored pattern: the template's text exactly, each slot a capture of its shape.
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const templates = (list) => Object.freeze(list.map((t) => Object.freeze([t, new RegExp(`^${t.split(/(\{[mcp]\})/).map((part) => SLOT[part] || escaped(part)).join('')}$`)])));
const PIN_WRITE = templates([
  'a {m} whose address could not be read',
  'a {m} whose body could not be read',
  'a {m} of the {c} collection',
  'a create whose body could not be read',
  'a create that names no id',
  'a create of another row that names this one',
  'a create of the row inside a change set',
  'a create whose content is not the draft this build made',
  'a {m} of a {c} row named by a key that is not a plain id',
  'a {m} of the row',
  'a {m} addressed to the row',
  'a {m} whose body names the row',
]);
const CHANGE_SET = templates([
  'a change set whose body could not be read',
  'a change set that could not be read ({p}), which may carry it',
  'a change set that holds another batch',
]);

// `what` read against `list`: { template, slots } of the first template it matches, or null.
function matchOf(what, list) {
  for (const [template, re] of list) {
    const m = re.exec(what);
    if (!m) continue;
    const slots = Object.create(null);
    (template.match(SLOTS) || []).forEach((name, i) => { slots[name] = m[i + 1]; });
    return { template, slots };
  }
  return null;
}
const render = (template, slots) => template.replace(SLOTS, (name) => slots[name]);

// The gate's own reading problem of the change set `out` (its copy of the request), or null when it reads none.
function batchProblemOf(out) {
  const text = P.textOf(out.body);
  if (text === null) return null;
  let type;
  for (const k of Object.keys(out.headers || {})) if (k.toLowerCase() === 'content-type') type = out.headers[k];
  const read = readBatchRequest(text, typeof type === 'string' ? type : undefined);
  return typeof read.problem === 'string' ? read.problem : null;
}

// The gate's rendering of a pin's reason `message` for `out` (its copy of the request), or null when it is not one.
function pinMessage(message, out) {
  if (!message.endsWith(PIN_TAIL)) return null;
  const head = message.slice(0, -PIN_TAIL.length);
  const at = head.lastIndexOf(' at ');
  const id = at < 0 ? '' : head.slice(at + 4);
  if (!PIN_ID.test(id)) return null;
  const tail = ` at ${id.toLowerCase()}${PIN_TAIL}`;
  const method = String(out.method).toUpperCase();
  const batch = P.kindOf(method, out.url) === 'batch';
  const what = head.slice(0, at);
  const set = batch ? matchOf(what, CHANGE_SET) : null;
  if (set) {
    if (!('{p}' in set.slots)) return render(set.template, set.slots) + tail;
    const problem = batchProblemOf(out);
    return problem !== null && problem === set.slots['{p}'] ? render(set.template, { '{p}': problem }) + tail : null;
  }
  const inSet = what.endsWith(IN_SET);
  if (inSet && !batch) return null;
  const write = matchOf(inSet ? what.slice(0, -IN_SET.length) : what, PIN_WRITE);
  if (!write) return null;
  const slots = { '{c}': write.slots['{c}'] };
  if ('{m}' in write.slots) {
    slots['{m}'] = inSet ? WRITE_METHODS.find((w) => w === write.slots['{m}']) : method;
    if (slots['{m}'] !== write.slots['{m}']) return null;
  }
  return render(write.template, slots) + (inSet ? IN_SET : '') + tail;
}

// The `{ error: { code, message } }` 409 a screen answers (host/publication-barrier.js refusePin, publication-answers.js
// withheldAnswer), read closed: exactly its status, its one JSON content type and a body of exactly that error with
// `code`; answers its message, or null.
//   { statusCode: 409, headers: { 'content-type': 'application/json; charset=utf-8' },
//     body: '{"error":{"code":"publication-withheld","message":"a publish of every table was not sent: ..."}}' }
function errorMessageOf(v, code) {
  const r = closedRecord(v, ['statusCode', 'headers', 'body']);
  if (!r || r.statusCode !== 409 || typeof r.body !== 'string' || r.body.length > MAX_BODY) return null;
  const h = closedRecord(r.headers, ['content-type']);
  if (!h || h['content-type'] !== JSON_TYPE) return null;
  let parsed;
  try {
    parsed = JSON.parse(r.body);
  } catch {
    return null;
  }
  const body = closedRecord(parsed, ['error']);
  const error = body && closedRecord(body.error, ['code', 'message']);
  if (!error || Object.keys(error).length !== 2 || error.code !== code) return null;
  return typeof error.message === 'string' && error.message.length <= MAX_MESSAGE ? error.message : null;
}

// The 204 of a publish of nothing (publication-answers.js withheldAnswer(true)), read closed: exactly that.
function isAllCut(v) {
  const r = closedRecord(v, ['statusCode', 'headers', 'body']);
  const h = r && closedRecord(r.headers);
  return !!h && r.statusCode === 204 && r.body === '' && Object.keys(h).length === 0;
}

// The 409s the gate answers itself, in the shapes of the barrier's refusePin and the receipt's refusal
// (host/managed-feature-contract.js receiptRefused): the same bytes, so both routes answer a caller alike.
const errorAnswer = (code, message) => ({ statusCode: 409, headers: { 'content-type': JSON_TYPE }, body: JSON.stringify({ error: { code, message } }) });
const pinRefusedAnswer = (message) => errorAnswer('create-local-draft-changed', message);
const receiptRefusedAnswer = (message) => errorAnswer('dashboard-create-receipt-refused', `the dashboard create was not sent: ${message}`);

/**
 * The decisions of one run, branded: only a value this maker made is a decision (`isDecision`), so nothing a screen or a
 * caller hands over can stand in for one. Kept per run, not in the module, so no state is shared between runs.
 */
function createDecisions() {
  const made = new WeakSet();
  const make = (d) => {
    const v = Object.freeze(d);
    made.add(v);
    return v;
  };
  // Every answer object the run has read: one handed over again (an earlier call's, saved) is not this request's answer.
  const read = new WeakSet();
  const fresh = (v) => {
    if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return true;
    if (read.has(v)) return false;
    read.add(v);
    return true;
  };
  const pass = (hit, of) => make({ tag: 'pass', hit, of });
  const trim = (cut, of) => make({ tag: 'trim', cut, of });
  const withhold = (reason, kind, of, cut = null) => make({ tag: 'withhold', kind, reason, of, cut });
  const refuse = (reason) => make({ tag: 'refuse', reason });

  // The 204 of a publish of nothing, decided by the gate only on the barrier's evidence for THIS request (barrier-changes.js
  // createCutRecord): exactly { answer, cut, of }, `of` the very copy it was shown, and `cut` - the names the barrier withheld,
  // read closed and keyed as the barrier keys them - exactly the whole target set the gate reads from that copy (`targets`),
  // no more and no fewer. That envelope is ordinary data a screen wrapping the barrier's can write whole, so it is not enough:
  // the barrier's own record of the cut it decided for that copy (`issued()`, the port member the gate kept at the binding)
  // must say the same. A bare 204, evidence minted for another request or never recorded, a subset or a superset is no
  // decision of this request's: an unheld or a partly held publish answered "nothing left" would be a success nobody sent.
  const keyOf = (n) => (n.startsWith('dashboard ') ? `dashboard ${A.dashboardKey(n.slice(10))}` : A.tableKey(n));
  const nameList = (v) => closedList(v, MAX_HIT, (x) => typeof x === 'string' && x.length <= MAX_NAME);
  const isWhole = (names, targets) => {
    const said = new Set(names.map(keyOf));
    return said.size === targets.length && targets.every((t) => said.has(t));
  };
  function allCutOf(r, shown, targets, issued) {
    if (Object.keys(r).length !== 3 || !hasOwn(r, 'cut') || !hasOwn(r, 'of') || r.of !== shown || !targets || !targets.length) return refuse(NOT_THIS);
    const cut = nameList(r.cut);
    if (!cut) return refuse(NEITHER);
    if (!isWhole(cut, targets)) return refuse(NOT_THIS);
    let recorded = null;
    try {
      recorded = typeof issued === 'function' ? nameList(issued()) : null;
    } catch {
      recorded = null;
    }
    if (!recorded || !isWhole(recorded, targets)) return refuse(NOT_THIS);
    return withhold(null, 'allCut', shown, targets);
  }

  /**
   * The screen's answer `s` for `shown` (the frozen copy it was handed) as a decision of `shown`. `may.method`: the
   * request's method as admitted; `may.permit`: under a permit, which leaves as shown or not at all; `may.trim`: a trim
   * may be accepted (a POST to PublishXml outside a permit and a receipt); `may.issued`: reads the barrier's own record of
   * the cut it decided for `shown` (allCutOf).
   */
  function screenDecision(s, shown, may) {
    if (!fresh(s)) return refuse(NOT_THIS);
    const r = closedRecord(s, ['req', 'hit', 'answer', 'cut', 'of']);
    if (!r) return refuse(NEITHER);
    if (hasOwn(r, 'answer')) {
      if (!fresh(r.answer)) return refuse(NOT_THIS);
      const kind = P.kindOf(may.method, shown.url);
      const targets = kind === 'xml' ? P.classify(may.method, shown.url, shown.body).targets : null;
      if (isAllCut(r.answer)) return allCutOf(r, shown, targets, may.issued);
      if (Object.keys(r).length !== 1) return refuse(NEITHER);
      const message = errorMessageOf(r.answer, 'publication-withheld');
      if (message === null) return refuse(NEITHER);
      const reason = withheldReason(message, kind === 'xml' ? (targets ? null : 'unread') : kind);
      return reason === null ? refuse(NOT_THIS) : withhold(reason, 'indivisible', shown);
    }
    if (!hasOwn(r, 'req') || hasOwn(r, 'cut') || hasOwn(r, 'of')) return refuse(NEITHER);
    const hit = hasOwn(r, 'hit') ? closedList(r.hit, MAX_HIT, (x) => typeof x === 'string' && x.length <= MAX_NAME) : Object.freeze([]);
    if (!hit) return refuse(NEITHER);
    if (r.req === shown) return pass(hit, shown);
    if (may.permit) return refuse(NOT_PERMIT);
    const now = may.trim ? closedRequest(r.req, shown) : null;
    const cut = now ? T.trimCut(shown, now) : null;
    return cut ? trim(cut, shown) : refuse(NOT_TRIM);
  }

  /**
   * A create-pin screen's answer `v` for `out` read closed: the gate's own 409 for the pin's refusal, or null when it is
   * not one - not the pin's 409 shape, a reason not of the pin's closed list for this request, or an answer read before.
   */
  function pinAnswerOf(v, out) {
    if (!fresh(v)) return null;
    const message = errorMessageOf(v, 'create-local-draft-changed');
    const rendered = message === null || out === null || typeof out !== 'object' ? null : pinMessage(message, out);
    return rendered === null ? null : pinRefusedAnswer(rendered);
  }

  /** The local answer of a withhold decision, generated here. */
  const answerOf = (d) => (d.kind === 'allCut' ? A.withheldAnswer(true) : A.withheldAnswer(false, d.reason));

  return { pass, trim, withhold, refuse, screenDecision, pinAnswerOf, answerOf, isDecision: (d) => made.has(d) };
}

/**
 * Join the marks one pass prepared (mark-join.js), up to the first that awaits: that one is joined, and the marks after it
 * are not started - they were prepared on the gate's state before the wait, and the next pass prepares them again on the
 * state as it is then (a hold placed meanwhile withholds the request, a window ended meanwhile is owed nothing). Answers
 * undefined when every mark answered at once, otherwise a promise that settles with the one that awaited. Whether one
 * awaited is the join's own single read of its answer (mark-join.js untilSuspended), never a second read here.
 */
function joinPass(marks) {
  return joinMarks(marks, { untilSuspended: true });
}

module.exports = { joinPass, createDecisions, closedRecord, closedList, pinRefusedAnswer, receiptRefusedAnswer, unsettled, MAX_ROUNDS, NON_CONVERGENT, UNSETTLED };
