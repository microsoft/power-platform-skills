'use strict';
// The run record's budget: what an admitted run may write, and the largest the record can become while it runs.
// Admission computes the peak from the run's plan and the record it inherits (never from a number the caller hands
// in), refuses a run whose peak does not fit the column, and the record then refuses any write beyond that peak: a
// write over it means this estimate is wrong, which is a bug, not a full column. Finish and release are counted at
// their worst here, so they always fit.
//
// No clock, no randomness, no Node (engine rules): pure functions over the record and the plan.

const {
  CREATE_ONE_PREFIX, JSON_CODEC_VERSION, MAX_BY_CHARS, classifyEntry, compactValue, worstCreateOneValue, asciiJson,
} = require('./entry-state.js');

const clone = (value) => JSON.parse(JSON.stringify(value));

// Bounds on what a run writes beside its journal, so the worst finish and release are known at admission. Each is a
// bound on the characters the text takes in the record (entry-state.js, encodedChars), so an ASCII text of that length
// is its longest form.
const MAX_FENCE_CHARS = 128;
const MAX_OUTCOME_CHARS = 32;
// A number as long as any counter or time this record will hold (seq, gen, a revision, a store time in ms).
const BIG = 9007199254740991;
// The id a planned create is assumed to carry when the plan does not give it: a GUID.
const GUID_CHARS = 36;

/** The size in characters one journal entry adds to the record (its key, colon, value and a comma). */
function entryChars(scope, schemaVersion, value, revision = BIG) {
  return asciiJson(scope).length + 1 + asciiJson({ r: revision, s: schemaVersion, v: value }).length + 1;
}

/** The class of a stored entry (engine/journal/entry-state.js): settled | open | obligation | unknown. */
const classOf = (scope, entry, register) => classifyEntry(scope, entry.s, entry.v, register).state;

/**
 * What an admitted run may write to the journal: { creates: [{ key, kind, entity, id? }], entries?: [{ scope, maxChars }] }.
 * `creates` are create-one entries (scope `create-one:<key>`), bounded by entry-state.js; `entries` are entries of
 * other operations, which this engine does not classify: each is bounded by the size (of its JSON value) its plan
 * declares, and is held, never settled, at finish, like every entry this engine does not understand.
 */
function assertPlan(plan) {
  if (!plan || !Array.isArray(plan.creates)) throw new TypeError('admit needs the run\'s plan: { creates: [{ key, kind, entity, id? }] }');
  for (const c of plan.creates) {
    if (!c || typeof c.key !== 'string' || typeof c.kind !== 'string' || typeof c.entity !== 'string' || (c.id !== undefined && typeof c.id !== 'string')) {
      throw new TypeError(`a planned create needs key, kind and entity: ${JSON.stringify(c)}`);
    }
  }
  for (const e of plan.entries || []) {
    if (!e || typeof e.scope !== 'string' || e.scope.startsWith(CREATE_ONE_PREFIX) || !(Number.isInteger(e.maxChars) && e.maxChars > 2)) {
      throw new TypeError(`a planned entry of another operation needs its scope and maxChars: ${JSON.stringify(e)}`);
    }
  }
  return plan;
}

/** What the plan allows at each scope: { kind, entity, idChars } for a create, { maxChars } for another entry. */
function allowedOf(plan) {
  const allowed = new Map();
  for (const c of plan.creates) allowed.set(`${CREATE_ONE_PREFIX}${c.key}`, { kind: c.kind, entity: c.entity, idChars: c.id ? c.id.length : GUID_CHARS });
  for (const e of plan.entries || []) allowed.set(e.scope, { maxChars: e.maxChars });
  return allowed;
}

/**
 * The largest the record can become during this run, and its parts. Every planned create is counted at the largest
 * value its entry can reach (engine/journal/entry-state.js bounds the dispatches and the attester's name), every kept
 * entry that is not settled likewise, every counter at the longest number, and the finish and the release at their
 * worst: every entry an obligation, every inherited obligation carried, the longest outcome, fence and attester.
 */
function peakOf(record, plan, register) {
  const worst = clone(record);
  // Every text a later write may set is reserved at its longest encoded form; a fence a host does not give is
  // `<runId>:<gen>`, which may be longer still.
  const fences = ['x'.repeat(MAX_FENCE_CHARS), `${record.runId}:${BIG}`];
  const fence = fences.reduce((a, b) => (asciiJson(b).length > asciiJson(a).length ? b : a));
  Object.assign(worst, { state: 'running', outcome: 'x'.repeat(MAX_OUTCOME_CHARS), fence, gen: BIG, seq: BIG, reservedChars: BIG });
  const planned = new Set();
  let plannedChars = 0;
  let keptChars = 0;
  for (const c of plan.creates) {
    const scope = `${CREATE_ONE_PREFIX}${c.key}`;
    planned.add(scope);
    worst.journal[scope] = { r: BIG, s: JSON_CODEC_VERSION, v: worstCreateOneValue({ kind: c.kind, id: c.id || 'x'.repeat(GUID_CHARS), entity: c.entity }) };
  }
  for (const e of plan.entries || []) {
    planned.add(e.scope);
    worst.journal[e.scope] = { r: BIG, s: BIG, v: 'x'.repeat(e.maxChars - 2) };
  }
  for (const [scope, entry] of Object.entries(worst.journal)) {
    if (!planned.has(scope) && classOf(scope, entry, register) !== 'unknown' && classOf(scope, entry, register) !== 'settled') {
      worst.journal[scope] = { r: BIG, s: entry.s, v: worstCreateOneValue(entry.v) };
    } else if (!planned.has(scope)) worst.journal[scope] = { ...entry, r: BIG };
    const chars = entryChars(scope, worst.journal[scope].s, worst.journal[scope].v);
    if (planned.has(scope)) plannedChars += chars; else keptChars += chars;
  }
  const all = Object.keys(worst.journal);
  worst.obligations = all;
  worst.carry = all;
  worst.release = { by: 'x'.repeat(MAX_BY_CHARS), at: BIG, settled: all, obligations: all };
  const peak = asciiJson(worst).length;
  const inherited = asciiJson({ ...worst, journal: {}, obligations: [], carry: [], release: undefined }).length;
  const parts = [
    { what: 'the content the record keeps from earlier runs (the service\'s members and the run\'s own)', chars: inherited },
    { what: `the ${planned.size} planned create(s) at their largest`, chars: plannedChars },
    { what: `the ${all.length - planned.size} journal entries kept from earlier runs`, chars: keptChars },
    { what: 'the worst finish and release (obligations, carried scopes, attester)', chars: peak - inherited - plannedChars - keptChars },
  ];
  return { peak, largest: parts.reduce((a, b) => (b.chars > a.chars ? b : a)) };
}

/**
 * What a new run keeps of the journal it inherits. A settled published entry every request of which the server answered
 * keeps only its binding (entry-state.js, compactValue): the intent create-one recognises its own row by when a later
 * plan names the key again, planned now or not, and none of the request detail, which nothing may still send. A begun
 * entry (nothing was sent) is dropped. Everything else is kept whole: an entry with a request that may still arrive
 * (outstanding, row-bounded, attested), because a teardown asks it whether the row may be deleted; an obligation; an
 * abandoned entry (already only a count); and every entry this engine does not understand.
 */
function compact(journal, register) {
  const kept = {};
  for (const [scope, entry] of Object.entries(journal)) {
    const settled = classOf(scope, entry, register) === 'settled';
    if (settled && entry.v.phase === 'begun') continue;
    const binding = settled ? compactValue(entry.v) : null;
    kept[scope] = binding ? { ...entry, v: binding } : entry;
  }
  return kept;
}

module.exports = { MAX_FENCE_CHARS, MAX_OUTCOME_CHARS, asciiJson, entryChars, classOf, assertPlan, allowedOf, peakOf, compact };
