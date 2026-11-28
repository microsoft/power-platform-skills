'use strict';
// The records and the plan of a run journal (run-rows.js): the record versions, codes and states; the decoders that
// hold on anything they do not know; and the plan — each entry checked against its kind and turned into the frozen
// intent that is admitted, with its conflict scopes derived by the engine, never named by the caller.

const { canonicalJson } = require('../contract/canonical.js');
const { sha256Hex } = require('../support/sha256.js');
const { kindOf, classOf, fits, TAKEOVER_MARGIN } = require('./request-kinds.js');
const I = require('./intent.js');

const RUN_VERSION = 2;
const OPS = Object.freeze(['create', 'update', 'delete', 'publish', 'action']);
const CLASSES = Object.freeze(['transactional', 'publish', 'permit']);
const PHASES = Object.freeze(['begun', 'publishing', 'done']);
const RUN_STATES = Object.freeze(['admitting', 'running', 'finished', 'abandoned']);
const OUTCOMES = Object.freeze(['completed', 'cancelled', 'incomplete']);
const PERMIT_STATES = Object.freeze(['outstanding', 'terminal-success', 'proven-no-effect', 'accepted-risk']);
const SLOT_TYPES = Object.freeze(['int', 'guid', 'string']);
// The documented limits a run is admitted against: a change set holds at most 1,000 requests, and a journal row's
// body column holds what the host provisioned (default: the 1,048,576 characters of a multiline text column).
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api
const MAX_SET = 1000;
const MAX_BODY_CHARS = 1048576;
// A value that stands for an unresolved slot while an entry's request is checked against its kind's pattern.
const PROBE_ID = '00000000-0000-4000-8000-000000000000';

const CODES = Object.freeze({
  RUN_SCOPE_HELD: 'RUN_SCOPE_HELD',
  RUN_SCOPE_LOST: 'RUN_SCOPE_LOST',
  RUN_SCOPES_DERIVED: 'RUN_SCOPES_DERIVED',
  RUN_EXISTS: 'RUN_EXISTS',
  RUN_NOT_FOUND: 'RUN_NOT_FOUND',
  RUN_PLAN_CHANGED: 'RUN_PLAN_CHANGED',
  RUN_NOT_RUNNING: 'RUN_NOT_RUNNING',
  RUN_REPAIR_ONLY: 'RUN_REPAIR_ONLY',
  RUN_NOT_SEALED: 'RUN_NOT_SEALED',
  RUN_RECORD_UNKNOWN: 'RUN_RECORD_UNKNOWN',
  RUN_MANIFEST_MISMATCH: 'RUN_MANIFEST_MISMATCH',
  RUN_BARRIER_FAILED: 'RUN_BARRIER_FAILED',
  RUN_BARRIER_UNKNOWN: 'RUN_BARRIER_UNKNOWN',
  RUN_ADMIT_FAILED: 'RUN_ADMIT_FAILED',
  RUN_ADMIT_UNKNOWN: 'RUN_ADMIT_UNKNOWN',
  RUN_WRITE_REFUSED: 'RUN_WRITE_REFUSED',
  RUN_CAPACITY: 'RUN_CAPACITY',
  FENCE_LOST_AUTHORITY: 'FENCE_LOST_AUTHORITY',
  RUN_ACCEPTANCE_INCOMPLETE: 'RUN_ACCEPTANCE_INCOMPLETE',
  RUN_ENTRY_INCOMPLETE: 'RUN_ENTRY_INCOMPLETE',
  RUN_ENTRY_AMBIGUOUS: 'RUN_ENTRY_AMBIGUOUS',
  RUN_ENTRY_CLASS_MISMATCH: 'RUN_ENTRY_CLASS_MISMATCH',
  RUN_ENTRY_KIND_MISMATCH: 'RUN_ENTRY_KIND_MISMATCH',
  RUN_KIND_TOO_SLOW: 'RUN_KIND_TOO_SLOW',
  RUN_STAGE_INVALID: 'RUN_STAGE_INVALID',
  RUN_ENTRY_OWNER: 'RUN_ENTRY_OWNER',
  RUN_STAGE_WAITING: 'RUN_STAGE_WAITING',
  RUN_SLOT_UNREADABLE: 'RUN_SLOT_UNREADABLE',
  RUN_SLOT_CHANGED: 'RUN_SLOT_CHANGED',
  RUN_SLOT_SCOPE: 'RUN_SLOT_SCOPE',
  RUN_NO_PROOF_SOURCE: 'RUN_NO_PROOF_SOURCE',
  RUN_NOT_PROVEN: 'RUN_NOT_PROVEN',
  RUN_OBLIGATION_SETTLED: 'RUN_OBLIGATION_SETTLED',
  FENCE_ENTRY_DONE: 'FENCE_ENTRY_DONE',
  FENCE_PUBLISH_WAITING: 'FENCE_PUBLISH_WAITING',
  FENCE_PUBLISH_IN_FLIGHT: 'FENCE_PUBLISH_IN_FLIGHT',
  FENCE_PERMIT_OUTSTANDING: 'FENCE_PERMIT_OUTSTANDING',
  FENCE_STAGE_UNRESOLVED: 'FENCE_STAGE_UNRESOLVED',
  PUBLISH_READBACK_CONFLICT: 'PUBLISH_READBACK_CONFLICT',
});
const runError = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra);
const unknown = (what, field, value) => runError(CODES.RUN_RECORD_UNKNOWN, `a ${what} record has a ${field} this engine does not know (${JSON.stringify(value)}); the run holds and nothing is written`, { field, value });
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isInt = (n) => Number.isInteger(n) && n >= 0;
const isStr = (s) => typeof s === 'string' && s.length > 0;
const strings = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string');

/** A record's body, refused (it holds) when its version or schema is not this engine's. */
function decodeBody(schema, body) {
  if (!body || typeof body !== 'object' || body.v !== RUN_VERSION) throw unknown(schema, 'version', body && body.v);
  if (body.schema !== schema) throw unknown(schema, 'schema', body.schema);
  return body;
}

/** Every field of a record that the engine acts on is required: a missing field is unknown, never a default. */
function decodeRun(body) {
  const b = decodeBody('run', body);
  if (!RUN_STATES.includes(b.state)) throw unknown('run', 'state', b.state);
  for (const f of ['runId', 'digest', 'solution', 'manifest']) if (!isStr(b[f])) throw unknown('run', f, b[f]);
  if (!isInt(b.count) || !isInt(b.chunks)) throw unknown('run', 'count', b.count);
  if (!strings(b.scopes) || !Array.isArray(b.stages) || !Array.isArray(b.slots) || !b.resolved || typeof b.resolved !== 'object') throw unknown('run', 'plan shape', null);
  if (b.outcome !== undefined && !OUTCOMES.includes(b.outcome)) throw unknown('run', 'outcome', b.outcome);
  // The obligation ledger: every open permit and every publish attempt that may have torn a published layer.
  if (!Array.isArray(b.open) || b.open.some((o) => !o || !isStr(o.id) || !['permit', 'suspect'].includes(o.kind) || !isStr(o.entry) || !isInt(o.attempt))) throw unknown('run', 'open', b.open);
  return b;
}
function checkIntent(x) {
  if (!x || !isStr(x.key)) throw unknown('entry', 'key', x && x.key);
  if (!OPS.includes(x.op)) throw unknown('entry', 'op', x.op);
  if (!kindOf(x.kind)) throw unknown('entry', 'kind', x.kind);
  if (!CLASSES.includes(x.class) || x.class !== classOf(x.kind)) throw unknown('entry', 'class', x.class);
  if (!x.request || !isStr(x.request.method) || !isStr(x.request.path) || !strings(x.scopes) || !strings(x.deps) || !isInt(x.at)) throw unknown('entry', 'intent', x.key);
  return x;
}
function decodeEntry(runId, row) {
  const b = decodeBody('entry', row.body);
  checkIntent(b.intent);
  if (!PHASES.includes(b.phase)) throw unknown('entry', 'phase', b.phase);
  if (b.phase === 'done' && !(b.done && isStr(b.done.requestDigest) && isInt(b.done.attempt))) throw unknown('entry', 'completion', b.done);
  if (b.phase === 'publishing' && !(b.publishing && isInt(b.publishing.attempt))) throw unknown('entry', 'publishing', b.publishing);
  // The row's key is the hash of its tuple (checked by the read); the tuple must name this entry of this run.
  if (String(row.tuple).toLowerCase() !== canonicalJson(['entry', runId, b.intent.key]).toLowerCase()) throw unknown('entry', 'tuple', row.tuple);
  return b;
}
function decodeReceipt(runId, row) {
  const b = decodeBody('receipt', row.body);
  if (!isStr(b.entry) || !isInt(b.attempt)) throw unknown('receipt', 'entry', b.entry);
  if (String(row.tuple).toLowerCase() !== canonicalJson(['receipt', runId, b.entry, b.attempt]).toLowerCase()) throw unknown('receipt', 'tuple', row.tuple);
  return b;
}
function decodePermit(runId, row) {
  const b = decodeBody('permit', row.body);
  if (!isStr(b.entry) || !isInt(b.attempt) || !isInt(b.generation) || !strings(b.scopes) || !PERMIT_STATES.includes(b.state) || !Array.isArray(b.observations)) throw unknown('permit', 'state', b.state);
  if (String(row.tuple).toLowerCase() !== canonicalJson(['permit', runId, b.entry, b.attempt]).toLowerCase()) throw unknown('permit', 'tuple', row.tuple);
  return b;
}

/**
 * An entry of a plan, checked and turned into the intent that is admitted. Its class is the register's on evidence;
 * its request must fit its kind; its conflict scopes are DERIVED here from its operation and payload (a plan that
 * names its own is refused); an update or delete states the version of its target it was approved against
 * (`request.ifMatch`: an ETag, or null for none), and that precondition and every other effect-bearing header are
 * part of what is approved. A request or body may refer to slots (`{{slot:name}}`) a later stage fills.
 */
function intentOf(e, { solution, stage, at }) {
  if (!e || !isStr(e.key)) throw unknown('entry', 'key', e && e.key);
  if (e.conflicts !== undefined || e.scopes !== undefined) throw runError(CODES.RUN_SCOPES_DERIVED, `entry ${e.key} names its own conflict scopes; scopes are derived by the engine from each entry's operation and payload, so the plan is not admitted`, { entryKey: e.key });
  if (!OPS.includes(e.op)) throw unknown('entry', 'op', e.op);
  const k = kindOf(e.kind);
  if (!k) throw unknown('entry', 'kind', e.kind);
  if (!CLASSES.includes(e.class)) throw unknown('entry', 'class', e.class);
  const cls = classOf(e.kind);
  if (e.class !== cls) throw runError(CODES.RUN_ENTRY_CLASS_MISMATCH, `entry ${e.key} is a ${e.kind}, which is ${cls} on its evidence, not ${e.class}; the plan is not admitted`, { entryKey: e.key, kind: e.kind, class: cls });
  const r = e.request;
  if (!r || !isStr(r.method) || !isStr(r.path)) throw unknown('entry', 'request', r);
  const slots = [...I.slotsIn({ request: r, body: e.body })].sort();
  const probe = slots.length ? I.fillSlots(r, Object.fromEntries(slots.map((s) => [s, PROBE_ID]))) : r;
  if ((k.op !== '*' && k.op !== e.op) || !fits(e.kind, probe.method, probe.path, probe)) {
    throw runError(CODES.RUN_ENTRY_KIND_MISMATCH, `entry ${e.key} (${e.op} ${r.method} ${r.path}) is not a ${e.kind}; the plan is not admitted`, { entryKey: e.key, kind: e.kind });
  }
  // A fenced create must say how its answer is given after the answer is lost and its completion proved it committed:
  // by the id the caller chose (where the platform takes one), else by the unique name it is found by.
  if (e.op === 'create' && e.class !== 'permit') {
    const byId = k.clientId && probe.id !== undefined && probe.id !== '' && (k.clientId === '*' ? Boolean(probe.idField) : probe.idField === k.clientId);
    const byName = k.naturalKey && probe.nameField === k.naturalKey && probe.name !== undefined && probe.name !== '' && Boolean(probe.idField);
    if (!byId && !byName) {
      const want = k.clientId ? `the id it chose (${k.clientId === '*' ? 'the id column' : k.clientId})` : k.naturalKey ? `its unique ${k.naturalKey} and the id column to read` : 'a client-chosen id or a unique name';
      throw runError(CODES.RUN_ENTRY_INCOMPLETE, `entry ${e.key} creates a ${e.kind} but does not carry ${want}; a lost answer could not be answered, so the plan is not admitted`, { entryKey: e.key, kind: e.kind });
    }
  }
  if ((e.op === 'update' || e.op === 'delete') && !has(r, 'ifMatch')) {
    throw runError(CODES.RUN_ENTRY_INCOMPLETE, `entry ${e.key} does not say which version of its target it was approved against (request.ifMatch: the ETag, or null for none); the plan is not admitted`, { entryKey: e.key });
  }
  if (r.ifMatch !== undefined && r.ifMatch !== null && !isStr(r.ifMatch)) throw unknown('entry', 'ifMatch', r.ifMatch);
  const headers = I.effectHeadersOf(r.headers);
  if (headers['if-match'] !== undefined) throw runError(CODES.RUN_ENTRY_INCOMPLETE, `entry ${e.key} names If-Match among its headers; the target's precondition is request.ifMatch`, { entryKey: e.key });
  let { bodyDigest } = r;
  if (e.body !== undefined && !slots.length) {
    const d = I.payloadDigest(e.body);
    if (bodyDigest !== undefined && bodyDigest !== d) throw runError(CODES.RUN_ENTRY_INCOMPLETE, `entry ${e.key} carries content whose digest is not the one it names; the plan is not admitted`, { entryKey: e.key });
    bodyDigest = d;
  }
  if (!slots.length && r.method.toUpperCase() !== 'DELETE' && !/^[0-9a-f]{64}$/.test(String(bodyDigest || ''))) {
    throw runError(CODES.RUN_ENTRY_INCOMPLETE, `entry ${e.key} carries content but not the digest of it; the plan is not admitted`, { entryKey: e.key });
  }
  let scopes;
  try {
    scopes = I.scopesOf({ request: probe }, k, solution, slots.length ? I.fillSlots(e.body, Object.fromEntries(slots.map((s) => [s, PROBE_ID]))) : e.body);
  } catch (x) {
    throw runError(CODES.RUN_ENTRY_INCOMPLETE, `entry ${e.key} ${x.message}; its conflict scopes cannot be derived, so the plan is not admitted`, { entryKey: e.key, why: x.why });
  }
  if (e.group !== undefined && (!isStr(e.group) || e.class !== 'transactional')) throw runError(CODES.RUN_ENTRY_INCOMPLETE, `entry ${e.key}: only a transactional entry belongs to a change-set group, named by a string`, { entryKey: e.key });
  const request = { method: r.method.toUpperCase(), path: r.path };
  for (const f of ['id', 'idField', 'name', 'nameField', 'table', 'relatedTable', 'set']) if (r[f] !== undefined) request[f] = r[f];
  if (has(r, 'ifMatch')) request.ifMatch = r.ifMatch;
  if (Object.keys(headers).length) request.headers = headers;
  if (!slots.length && bodyDigest !== undefined) request.bodyDigest = bodyDigest;
  return {
    key: e.key, kind: e.kind, op: e.op, class: e.class, stage, at, scopes, deps: [], group: e.group || null, request,
    ...(slots.length ? { slots, template: { body: e.body === undefined ? null : e.body } } : {}),
  };
}

/**
 * The selectors a slot may read from its predecessor: the predecessor's own target, by the id it was created with or
 * by the unique name it is found by (both stated on its entry). Only a create has a target that did not exist before
 * the run; a slot read anywhere else would carry a value whose relation to the predecessor nobody established.
 */
function selectorsOf(from) {
  const k = kindOf(from.kind);
  const r = from.request;
  if (from.op !== 'create' || !k) return [];
  const out = [];
  if (k.clientId && isStr(r.id)) out.push(`${r.path}(${r.id})`);
  if (k.naturalKey && isStr(r.name) && isStr(r.nameField)) out.push(`${r.path}?$filter=${r.nameField} eq '${r.name}'`);
  return out;
}
// Paths and names of the Web API compare without regard to case (`/GlobalOptionSetDefinitions` is `/globaloptionsetdefinitions`).
const norm = (path) => String(path).replace(/\s+/g, ' ').trim().toLowerCase();

/** Two scope lists conflict when they share a scope beyond the solution, or when either holds only the solution. */
function scopesConflict(a, b) {
  const own = (s) => s.filter((x) => !x.startsWith('solution:'));
  const oa = own(a);
  const ob = own(b);
  if (!oa.length || !ob.length) return a.some((x) => b.includes(x));
  return oa.some((x) => ob.includes(x));
}

/**
 * The plan of a run: its intents (in stages), slots, the union of their scopes held from admission to finish, and the
 * manifest (the hash of every intent) the run row records instead of the entries. Plan order between a publish and
 * the drafts of its scope is enforced in both directions: a publish depends on every draft before it in the plan that
 * shares a scope with it beyond the solution (a publish of everything: on every draft before it), and every such draft
 * AFTER it depends on the publish — sent early, a later save would be what the publish carries. `deps` holds both kinds
 * of edge: an entry is not sent until each entry it names is done.
 */
function planOf({ solution, entries, stages, slots = [] }) {
  if (!isStr(solution)) throw new TypeError('a run names the solution it works in');
  const list = stages || [{ name: 'main', entries }];
  if (!Array.isArray(list) || !list.length || list.some((s) => !s || !isStr(s.name) || !Array.isArray(s.entries))) throw new TypeError('a plan is entries, or stages of { name, entries }');
  const stageInfo = list.map((s, i) => ({ name: s.name, after: i ? list[i - 1].name : null }));
  if (new Set(stageInfo.map((s) => s.name)).size !== stageInfo.length) throw new TypeError('two stages share a name');
  const intents = [];
  list.forEach((s) => s.entries.forEach((e) => intents.push(intentOf(e, { solution, stage: s.name, at: intents.length }))));
  if (new Set(intents.map((x) => x.key)).size !== intents.length) throw new TypeError('two entries share a key');
  const stageAt = (name) => stageInfo.findIndex((s) => s.name === name);
  const slotDecls = slots.map((s) => {
    const from = intents.find((x) => x.key === s.from);
    if (!s || !isStr(s.name) || !from || !s.select || !isStr(s.select.path) || !isStr(s.select.field) || !SLOT_TYPES.includes(s.type)) {
      throw runError(CODES.RUN_STAGE_INVALID, `slot ${s && s.name} must name its predecessor entry, a selector { path, field } and a type (${SLOT_TYPES.join(', ')})`, { slot: s && s.name });
    }
    const allowed = selectorsOf(from);
    const asked = norm(s.select.path);
    if (!allowed.some((x) => norm(x) === asked) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(s.select.field)) {
      throw runError(CODES.RUN_STAGE_INVALID, `slot ${s.name} reads ${s.select.path}, which is not its predecessor ${s.from}; ${allowed.length ? `a ${from.kind} is read at ${allowed.join(' or ')}` : `a ${from.kind} supports no selector`}`, { slot: s.name });
    }
    return { name: s.name, from: s.from, select: { path: s.select.path, field: s.select.field }, type: s.type };
  });
  for (const x of intents.filter((i) => i.slots)) {
    for (const name of x.slots) {
      const d = slotDecls.find((s) => s.name === name);
      if (!d) throw runError(CODES.RUN_STAGE_INVALID, `entry ${x.key} refers to slot ${name}, which the plan does not declare`, { entryKey: x.key, slot: name });
      const fromStage = intents.find((i) => i.key === d.from).stage;
      if (stageAt(fromStage) >= stageAt(x.stage)) throw runError(CODES.RUN_STAGE_INVALID, `entry ${x.key} uses slot ${name} filled by ${d.from}, which is not in an earlier stage`, { entryKey: x.key, slot: name });
    }
  }
  for (const p of intents.filter((x) => x.class === 'publish')) {
    const all = p.scopes.includes(I.ENVIRONMENT_SCOPE);
    const ordered = (d) => d.class !== 'publish' && (all || scopesConflict(d.scopes, p.scopes) && d.scopes.some((s) => !s.startsWith('solution:') && p.scopes.includes(s)));
    p.deps = intents.filter((d) => d.at < p.at && ordered(d)).map((d) => d.key);
    for (const d of intents.filter((x) => x.at > p.at && ordered(x))) d.deps.push(p.key);
  }
  intents.forEach((x) => Object.freeze(x));
  const scopes = [...new Set(intents.flatMap((x) => x.scopes))].sort();
  const manifest = sha256Hex(canonicalJson([...intents].sort((a, b) => (a.key < b.key ? -1 : 1))));
  return { solution, intents, stages: stageInfo, slots: slotDecls, scopes, manifest };
}

const parseStamp = (s) => {
  const m = /^g(\d+)\.s(\d+)$/.exec(String(s || ''));
  if (!m) throw unknown('run', 'lease stamp', s);
  return { gen: Number(m[1]), seq: Number(m[2]) };
};
const etagOfPart = (part) => (part && part.body && part.body['@odata.etag']) || (part && part.headers && part.headers.etag);

/** Refuse, before the first write, a plan that the store or the protocol cannot hold, with a typed capacity error. */
function checkBudget(p, runBody, { maxBodyChars, takeoverTimeoutMs }) {
  const over = (what, size, limit) => runError(CODES.RUN_CAPACITY, `${what} is ${size}, over the limit of ${limit}; the plan is not admitted and nothing was written`, { what, size, limit });
  const runChars = JSON.stringify(runBody).length;
  if (runChars > maxBodyChars) throw over('the run record', runChars, maxBodyChars);
  for (const x of p.intents) {
    const chars = JSON.stringify({ v: RUN_VERSION, schema: 'entry', intent: x, phase: 'publishing', publishing: { attempt: 99, generation: 99 }, done: { requestDigest: 'x'.repeat(64), attempt: 99, group: x.group, generation: 99 } }).length;
    if (chars > maxBodyChars) throw over(`entry ${x.key}`, chars, maxBodyChars);
  }
  const coordParts = p.scopes.length + 1;
  if (1 + coordParts > MAX_SET) throw over('the admission set', 1 + coordParts, MAX_SET);
  if (1 + coordParts > MAX_SET) throw over('the closing set', 1 + coordParts, MAX_SET);
  const groups = new Map();
  p.intents.filter((x) => x.group).forEach((x) => groups.set(x.group, (groups.get(x.group) || 0) + 1));
  for (const [g, n] of groups) if (1 + 3 * n > MAX_SET) throw over(`change-set group ${g} with its guard, completions and receipts`, 1 + 3 * n, MAX_SET);
  for (const x of p.intents.filter((i) => i.class !== 'permit')) {
    const ms = kindOf(x.kind).evidence.longestMs || 0;
    if (ms * TAKEOVER_MARGIN >= takeoverTimeoutMs) throw runError(CODES.RUN_KIND_TOO_SLOW, `entry ${x.key}: a ${x.kind} set has run for ${ms} ms; with the margin it could outlast a takeover's ${takeoverTimeoutMs} ms wait, so it is not admitted to a fenced class`, { entryKey: x.key, kind: x.kind, longestMs: ms, takeoverTimeoutMs });
  }
}
/** Two entries that one request could be are refused: no completion could say which one committed. */
function checkAmbiguous(list) {
  const prints = new Map();
  for (const x of list.filter((i) => !i.slots)) {
    const r = x.request;
    const fp = canonicalJson([r.method, String(r.path).toLowerCase().replace(/[{}]/g, ''), r.id === undefined ? null : String(r.id).toLowerCase().replace(/[{}]/g, ''), r.name === undefined ? null : String(r.name).toLowerCase(), r.bodyDigest || null, I.approvedHeadersOf(r)]);
    if (prints.has(fp)) throw runError(CODES.RUN_ENTRY_AMBIGUOUS, `entries ${prints.get(fp)} and ${x.key} send the same request with the same content; nothing could tell which one committed, so the plan is not admitted`, { entryKeys: [prints.get(fp), x.key] });
    prints.set(fp, x.key);
  }
}

module.exports = {
  checkBudget, checkAmbiguous,
  RUN_VERSION, OPS, CLASSES, PHASES, RUN_STATES, OUTCOMES, PERMIT_STATES, SLOT_TYPES, MAX_SET, MAX_BODY_CHARS, CODES, runError, unknown, has, isInt, isStr, strings, decodeBody, decodeRun, checkIntent, decodeEntry, decodeReceipt, decodePermit, intentOf, scopesConflict, planOf, parseStamp, etagOfPart,
};
