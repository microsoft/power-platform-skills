'use strict';
// Result schemas: what an operation's successful answer is, field by field, and how a safe answer is assembled from it.
//
// Every registered operation declares `result`, a schema of the answer its run gives. Each field states its type and one of three
// text classes:
//   authored    comes verbatim from the admitted snapshot - a label, a name, the parts of a rendered document the person wrote, and
//               the fixed words a renderer puts round them. Kept whole.
//   engine      a value from a closed, engine-owned list (contract/result-registries.js): a code, a kind, a state, a phase. A string
//               that is not a member is a broken contract: assembly throws, and the run answers the fixed failure envelope - an
//               unknown member is never handed on, nor quietly called 'other'. Booleans and counts are engine values too.
//   diagnostic  anything a service, the SDK, a reader, a port or an exception produced. Never handed out under safe diagnostics: it is
//               replaced by what its `project` says - a fixed engine-owned `code`, a `count` read from an array's own length, a
//               `presence` flag, or structured `findings` (the first MAX_FINDINGS, with the real total).
//   requested   what the caller asked the environment for, and the reason the operation exists: the data of a general request tool's
//               answer (dataverse.request). Handed out under safe diagnostics too, as a new copy of plain JSON read the same way -
//               own data descriptors only, at most MAX_REQUESTED_DEPTH deep and MAX_REQUESTED_NODES values in all, a value past either
//               bound a broken contract - and then scrubbed of every token the run obtained, as every safe answer is. Taking any other
//               secret-shaped text out of it is the operation's (it is the operation that knows what its answer may carry).
// Under `diagnostics: 'safe'` the answer is assembled from the schema alone: a field the schema does not declare is not emitted, and
// every value is read from its own data descriptor (no getter or trap runs), at a declared position only. An array is read by its
// own `length` and then only as many entries as the schema shows, so a diagnostic list of any length is counted and cut before
// anything walks it. A declared position that holds something that is not plain data (an accessor, a Map, a class instance) is
// NOT_PLAIN_DATA, as it was before schemas. Under `diagnostics: 'full'` none of this runs: the answer is the operation's, as it was.
//
// Descriptors:
//   { type: 'boolean' | 'count', text: 'engine' }
//   { type: 'string', text: 'engine', registry: [...] }
//   { type: 'string' | 'scalar', text: 'authored' }                     scalar: a string or a finite number
//   { type: 'any', text: 'diagnostic', project: 'code', code }          the code in place of a value that is there
//   { type: 'any', text: 'diagnostic', project: 'presence' }            true in place of a value that is there
//   { type: 'list', text: 'diagnostic', project: 'count' }              the array's length in place of the array
//   { type: 'list', text: 'diagnostic', project: 'findings', source }   { findings, count, truncated }; source 'SPEC' or 'VERIFY' (safe-envelope.js worded: what each says)
//   { type: 'json', text: 'requested' }                                  a copy of the plain JSON value, bounded
//   { type: 'guid' | 'text' | 'record', text: 'requested' }              the same where the value's form is known: an id without braces; a text that
//                                                                       is not empty; an object of texts, numbers, booleans and nulls
//   { type: 'list', items: <descriptor>, max? }                         each entry by `items`. A list is WHOLE: over `max` (default MAX_LIST), or with
//                                                                       an entry that can not be stated, there is no answer. Somebody may decide by it,
//                                                                       and a shorter list looks like a whole one
//   { type: 'object', fields: { name: <descriptor> }, always?, only? }
//     always: [names]                   fields that every such object has
//     only: { by, of: { value: [names] } }   fields it has exactly when its engine field `by` is one of those values
//   A field left out is NOT KNOWN to whoever reads the answer. Where the operation always knows it, `always` or `only` says so, and an answer
//   without it, or with one its `by` does not go with, is a broken contract, as an unknown engine value is.
// A leaf may also carry `withheld: { when: <sibling field>, in: [...], code }`: authored unless the sibling's value is in the list,
// then the code (a verify check's name, when its kind is one whose name the environment supplied).

const TEXT_CLASSES = Object.freeze(['authored', 'engine', 'diagnostic', 'requested']);
const PROJECTIONS = Object.freeze(['code', 'presence', 'count', 'findings']);
const MAX_LIST = 10000;
// How many things of one kind a list names one by one. More are one entry with their number, so a list a person acts on is whole and can still be read
// (unsupported-items.js; the refusals and notices of safe-envelope.js).
const MAX_PLACES = 100;
// The bounds of a requested value's copy: deeper than any Web API answer nests (an expanded record of expanded records is a handful of
// levels), and more values than a page of records holds (5000 rows of a few fields each), so no real answer meets them, while a value
// built to exhaust the copy's stack or the host's memory stops at them.
const MAX_REQUESTED_DEPTH = 64;
const MAX_REQUESTED_NODES = 200000;
const CODE_RE = /^[A-Z][A-Z0-9_]{2,63}$/;
const REQUESTED = Object.freeze(['json', 'guid', 'text', 'record']);
const GUID_RE = /^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/;

// A schema that breaks its own rules is the engine's defect: said where the registry checks its operation's descriptor (at the first
// ask for the operation, and for every operation by the catalogue's check), rather than discovered by a run.
function checkSchema(schema, where = 'result') {
  const fail = (why) => { throw new TypeError(`result schema ${where}: ${why}`); };
  if (!schema || typeof schema !== 'object') fail('is not a descriptor');
  if (schema.type === 'object') {
    if (!schema.fields || typeof schema.fields !== 'object') fail('an object declares its fields');
    for (const [name, field] of Object.entries(schema.fields)) checkSchema(field, `${where}.${name}`);
    const declared = (names) => Array.isArray(names) && names.every((name) => Object.hasOwn(schema.fields, name));
    if (schema.always !== undefined && !declared(schema.always)) fail('`always` names fields it declares');
    if (schema.only !== undefined) {
      const by = Object.hasOwn(schema.fields, schema.only.by) ? schema.fields[schema.only.by] : {};
      if (!by.registry || !(schema.always || []).includes(schema.only.by)) fail('`only` goes by an engine field with a registry that is always there');
      if (!Object.entries(schema.only.of).every(([value, names]) => by.registry.includes(value) && declared(names))) fail('`only` names values of that field, and fields it declares');
    }
    return;
  }
  if (schema.type === 'list' && schema.items) {
    checkSchema(schema.items, `${where}[]`);
    return;
  }
  if (!TEXT_CLASSES.includes(schema.text)) fail(`text must be one of ${TEXT_CLASSES.join(', ')}`);
  if (schema.text === 'requested') {
    if (!REQUESTED.includes(schema.type)) fail(`a requested field is ${REQUESTED.join(', ')}`);
    return;
  }
  if (schema.text === 'diagnostic') {
    if (!PROJECTIONS.includes(schema.project)) fail(`a diagnostic field says how it is projected (${PROJECTIONS.join(', ')})`);
    if (schema.project === 'code' && !CODE_RE.test(schema.code || '')) fail('a diagnostic field projected to a code names it');
    if (schema.project === 'findings' && !['SPEC', 'VERIFY'].includes(schema.source)) fail('findings name their source');
    if ((schema.project === 'count' || schema.project === 'findings') && schema.type !== 'list') fail('only a list is counted');
    return;
  }
  if (schema.text === 'engine') {
    if (schema.type === 'string' && !(Array.isArray(schema.registry) && schema.registry.length)) fail('an engine string draws from a registry');
    if (!['boolean', 'count', 'string'].includes(schema.type)) fail(`an engine field is a boolean, a count or a string, not ${schema.type}`);
  }
  if (schema.text === 'authored' && !['string', 'scalar'].includes(schema.type)) fail(`an authored field is a string or a scalar, not ${schema.type}`);
  if (schema.withheld && !(typeof schema.withheld.when === 'string' && Array.isArray(schema.withheld.in) && CODE_RE.test(schema.withheld.code || ''))) {
    fail('withheld names the sibling field, its values and the code');
  }
}

// The contract layer requires nothing above it, so these are plain errors with an own `code`; the boundary (create-with-profile.js)
// reads only that code and answers with an envelope of its own making - the message is never handed out.
const notPlain = (where) => Object.assign(new Error(`the operation's answer holds a value that is not plain data at result${where}`), { code: 'NOT_PLAIN_DATA' });
// A broken result contract - an engine field outside its registry - is not an answer; the run answers the fixed failure envelope.
const violation = (where) => Object.assign(new Error(`the operation's answer breaks its result schema at result${where}`), { code: 'RESULT_CONTRACT' });
// An observation of the raw value that threw (a descriptor trap, a revoked Proxy) is not plain data here; for an embedding run it is
// first its reading's failure, known by where it happened (`unread`, the run's: redaction.js A FAILURE). An accessor is not such a
// throw: it is refused without being run.
const unreadable = (where, unread) => {
  if (typeof unread === 'function') unread();
  return notPlain(where);
};

// What a raw value is, read without running anything: 'primitive', 'array', 'object' (a plain object of any realm), or not plain.
function shapeOf(value, where, unread) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return 'primitive';
  if (typeof value === 'function') throw notPlain(where);
  let proto;
  try {
    if (Array.isArray(value)) return 'array';
    proto = Object.getPrototypeOf(value);
  } catch {
    throw unreadable(where, unread);
  }
  if (proto === null) return 'object';
  let grand;
  try {
    grand = Object.getPrototypeOf(proto);
  } catch {
    throw unreadable(where, unread);
  }
  if (grand === null) return 'object';
  throw notPlain(where);
}

// An own property of a raw object: { present, value } from its data descriptor. An accessor at a declared position is not plain data.
function field(holder, key, where, unread) {
  let descriptor;
  try {
    descriptor = Object.getOwnPropertyDescriptor(holder, key);
  } catch {
    throw unreadable(where, unread);
  }
  if (!descriptor) return { present: false, value: undefined };
  if (!('value' in descriptor)) throw notPlain(where);
  return { present: descriptor.value !== undefined, value: descriptor.value };
}

// An array's own length, from its descriptor.
function lengthOf(array, where, unread) {
  const { value } = field(array, 'length', where, unread);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

// A requested value as a new copy of plain JSON: strings, finite numbers, booleans and null kept, arrays and plain objects copied
// from their own data descriptors (an own '__proto__' key defined, not assigned), anything else not plain data. Past either bound the
// value is a broken contract, never cut short: a part of an answer would look whole.
function requestedCopy(value, where, unread) {
  let nodes = 0;
  const walk = (v, at, depth) => {
    nodes += 1;
    if (nodes > MAX_REQUESTED_NODES || depth > MAX_REQUESTED_DEPTH) throw violation(at);
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw notPlain(at);
      return v;
    }
    const shape = shapeOf(v, at, unread);
    if (shape === 'primitive') throw notPlain(at);
    if (shape === 'array') {
      const out = [];
      const length = lengthOf(v, at, unread);
      for (let i = 0; i < length; i += 1) {
        const read = field(v, i, `[]`, unread);
        out.push(read.present ? walk(read.value, `[]`, depth + 1) : null);
      }
      return out;
    }
    let keys;
    try {
      keys = Object.keys(v);
    } catch {
      throw unreadable(at, unread);
    }
    const out = {};
    for (const key of keys) {
      const read = field(v, key, `.`, unread);
      if (read.present) Object.defineProperty(out, key, { value: walk(read.value, `.`, depth + 1), enumerable: true, writable: true, configurable: true });
    }
    return out;
  };
  return walk(value, where, 0);
}

// A requested value whose form is known, held to it: another one is a broken contract, since a person approves by these.
function requestedAs(type, value, where) {
  const plainRow = () => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((v) => v === null || typeof v !== 'object');
  if (type === 'json' || (type === 'record' ? plainRow() : typeof value === 'string' && (type === 'guid' ? GUID_RE.test(value) : value !== ''))) return value;
  throw violation(where);
}

// `always` and `only` of an object (the header), over what was assembled of it.
function checkPresence(schema, out, where) {
  const missing = (schema.always || []).find((name) => !Object.hasOwn(out, name));
  if (missing !== undefined) throw violation(`${where}.${missing}`);
  if (schema.only === undefined) return;
  const { by, of } = schema.only;
  const own = Object.hasOwn(of, out[by]) ? of[out[by]] : [];
  const wrong = [...new Set(Object.values(of).flat())].find((name) => Object.hasOwn(out, name) !== own.includes(name));
  if (wrong !== undefined) throw violation(`${where}.${wrong}`);
}

/**
 * The safe answer for `value` under `schema`: a new value of only the declared fields, or undefined when there is none.
 * `findings(raw, source, severity)` builds a bounded findings record (safe-envelope.js); `unread`, an embedding run's mark of an
 * observation that threw (above). Throws NOT_PLAIN_DATA or RESULT_CONTRACT.
 */
function assemble(schema, value, ctx, where = '', parent) {
  const { findings, unread } = ctx;
  if (schema.type === 'object') {
    if (value === undefined) return undefined;
    if (shapeOf(value, where, unread) !== 'object') return undefined;
    const out = {};
    for (const [name, descriptor] of Object.entries(schema.fields)) {
      const at = `${where}.${name}`;
      const read = field(value, name, at, unread);
      if (!read.present) continue;
      const projected = assemble(descriptor, read.value, ctx, at, value);
      if (projected !== undefined) out[name] = projected;
    }
    checkPresence(schema, out, where);
    return out;
  }
  if (schema.type === 'list' && schema.items) {
    if (value === undefined || shapeOf(value, where, unread) !== 'array') return undefined;
    const length = lengthOf(value, where, unread);
    if (length > (schema.max || MAX_LIST)) throw violation(where);
    const out = [];
    for (let i = 0; i < length; i += 1) {
      const at = `${where}[${i}]`;
      const read = field(value, i, at, unread);
      const projected = read.present ? assemble(schema.items, read.value, ctx, at, value) : undefined;
      if (projected === undefined) throw violation(at);
      out.push(projected);
    }
    return out;
  }
  if (value === undefined) return undefined;
  if (schema.text === 'requested') return requestedAs(schema.type, requestedCopy(value, where, unread), where);
  if (schema.text === 'diagnostic') {
    if (schema.project === 'count' || schema.project === 'findings') {
      if (shapeOf(value, where, unread) !== 'array') return undefined;
      if (schema.project === 'count') return lengthOf(value, where, unread);
      return findings(value, schema.source, schema.severity || 'ERROR');
    }
    if (value === null || value === false || value === '') return undefined;
    return schema.project === 'presence' ? true : schema.code;
  }
  shapeOf(value, where, unread);
  if (schema.withheld && parent !== undefined) {
    const sibling = field(parent, schema.withheld.when, `${where}~${schema.withheld.when}`, unread).value;
    if (schema.withheld.in.includes(sibling)) return schema.withheld.code;
  }
  switch (schema.type) {
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined;
    case 'count':
      return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    case 'scalar':
      return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) ? value : undefined;
    case 'string':
      if (typeof value !== 'string') return undefined;
      if (schema.text === 'engine' && !schema.registry.includes(value)) throw violation(where);
      return value;
    default:
      return undefined;
  }
}

/**
 * The paths in `value` that `schema` does not declare - what a safe answer would leave out. A completeness check for tests and for
 * the producers' fixtures: an operation whose real answer has a field its schema does not name has a schema that is out of date.
 */
function undeclared(schema, value, where = 'result') {
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    return Object.keys(value).flatMap((name) => (Object.prototype.hasOwnProperty.call(schema.fields, name)
      ? undeclared(schema.fields[name], value[name], `${where}.${name}`) : [`${where}.${name}`]));
  }
  if (schema.type === 'list' && schema.items) return Array.isArray(value) ? value.flatMap((v, i) => undeclared(schema.items, v, `${where}[${i}]`)) : [];
  return [];
}

// The table of a schema's leaves, as the report and describe-like tooling show it: path, type, text class and what it becomes.
function leaves(schema, where = '') {
  if (schema.type === 'object') return Object.entries(schema.fields).flatMap(([name, f]) => leaves(f, `${where}${where ? '.' : ''}${name}`));
  if (schema.type === 'list' && schema.items) return leaves(schema.items, `${where}[]`);
  return [{ path: where, type: schema.type, text: schema.text, project: schema.project, code: schema.code, registry: schema.registry, withheld: schema.withheld }];
}

// Descriptor builders, so that an operation's schema reads as its table does.
const R = Object.freeze({
  boolean: Object.freeze({ type: 'boolean', text: 'engine' }),
  count: Object.freeze({ type: 'count', text: 'engine' }),
  engine: (registry) => ({ type: 'string', text: 'engine', registry }),
  authored: Object.freeze({ type: 'string', text: 'authored' }),
  scalar: Object.freeze({ type: 'scalar', text: 'authored' }),
  code: (code) => ({ type: 'any', text: 'diagnostic', project: 'code', code }),
  presence: Object.freeze({ type: 'any', text: 'diagnostic', project: 'presence' }),
  counted: Object.freeze({ type: 'list', text: 'diagnostic', project: 'count' }),
  findings: (source, severity = 'ERROR') => ({ type: 'list', text: 'diagnostic', project: 'findings', source, severity }),
  requested: Object.freeze({ type: 'json', text: 'requested' }),
  guid: Object.freeze({ type: 'guid', text: 'requested' }),
  text: Object.freeze({ type: 'text', text: 'requested' }),
  record: Object.freeze({ type: 'record', text: 'requested' }),
  list: (items, max) => ({ type: 'list', items, ...(max ? { max } : {}) }),
  object: (fields, { always, only } = {}) => ({ type: 'object', fields, ...(always ? { always } : {}), ...(only ? { only } : {}) }),
});

module.exports = { checkSchema, assemble, undeclared, leaves, R, TEXT_CLASSES, MAX_LIST, MAX_PLACES, MAX_REQUESTED_DEPTH, MAX_REQUESTED_NODES };
