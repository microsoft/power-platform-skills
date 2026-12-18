'use strict';
// READING A PUSH RESULT AS PLAIN DATA — the half of engine/transport/push-result.js that decides whether an SDK answer is one the
// adapter can vouch for, before that file decides what it means. Kept apart so the mapping reads as the table it applies.
//
// Engine rules: no Node API and no module state.

const isObject = (value) => value !== null && typeof value === 'object';
const isText = (value) => typeof value === 'string' && value.length > 0;
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

// READING A RESULT WITHOUT RUNNING IT. Everything an SDK answer holds is read through own data-property descriptors, once, into a
// plain copy this file owns: a getter is never run (it could answer differently on each read, or throw and take the other items'
// receipts with it), nothing inherited is read, and a value with a `then` — which `await` would run — is never held as data. The
// copy is checked against a CLOSED schema per outcome (the newer SDK's declarations, SDK commit ac96a6ebc8eb): a field it does
// not declare, a field of the wrong kind or an absent required one makes the result malformed. Errors are the exception: they are
// kept by reference (a caller needs the SDK's own object), after a check that they are errors, are no thenables, and carry their
// `code`, if any, as plain data. A Proxy whose trap throws is malformed the same way: every read is inside the one try below.
class Malformed {
  constructor(problem) { this.problem = problem; }
}
const malformed = (problem) => { throw new Malformed(problem); };

// The descriptor of `key`, own or inherited — the first on the prototype chain — found without running anything.
function lookup(value, key) {
  for (let current = value, depth = 0; current !== null && depth < 32; current = Object.getPrototypeOf(current), depth += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor) return descriptor;
  }
  return undefined;
}
// `key`'s value when it is plain data; undefined for an accessor, an absent member, or a value that cannot be read. Never throws.
function dataOf(value, key) {
  try {
    const descriptor = isObject(value) || typeof value === 'function' ? lookup(value, key) : undefined;
    return descriptor && hasOwn(descriptor, 'value') ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}
const codeOf = (error) => { const code = dataOf(error, 'code'); return typeof code === 'string' ? code : undefined; };
const messageOf = (error) => { const message = dataOf(error, 'message'); return typeof message === 'string' ? message : ''; };
const problemOf = (thrown) => (thrown instanceof Malformed ? thrown.problem : `it could not be read (${messageOf(thrown) || 'a read threw'})`);
function canDefine(target, key) {
  try {
    const own = Object.getOwnPropertyDescriptor(target, key);
    return own ? own.configurable === true : Object.isExtensible(target);
  } catch {
    return false;
  }
}

// The own string-keyed members of a plain object (prototype Object.prototype or null) or of a plain list, as [key, value] pairs.
// A symbol-keyed member is not part of the data and is not read.
function ownData(value, path, list) {
  if (!isObject(value) || Array.isArray(value) !== list) malformed(`${path} is not ${list ? 'a list' : 'an object'}`);
  const proto = Object.getPrototypeOf(value);
  if (list ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) malformed(`${path} is not plain data`);
  const entries = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) malformed(`${path}.${key} vanished while it was read`);
    if (!hasOwn(descriptor, 'value')) malformed(`${path}.${key} is an accessor`);
    entries.push([key, descriptor.value]);
  }
  return entries;
}
const MAX_ITEMS = 1 << 20;
const listLength = (entries, path) => {
  const found = entries.find(([key]) => key === 'length');
  const length = found ? found[1] : undefined;
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_ITEMS) malformed(`${path} has no usable length`);
  return length;
};

// The readers the schema is made of: each takes (value, path) and returns the owned copy, or throws Malformed.
const text = (value, path) => (isText(value) ? value : malformed(`${path} is not a non-empty string`));
const string = (value, path) => (typeof value === 'string' ? value : malformed(`${path} is not a string`));
const oneOf = (...allowed) => {
  const set = new Set(allowed);
  return (value, path) => (set.has(value) ? value : malformed(`${path} is not one of ${allowed.join(', ')}`));
};
function list(read, { nonEmpty = false } = {}) {
  return (value, path) => {
    const entries = ownData(value, path, true);
    const length = listLength(entries, path);
    if (entries.length !== length + 1) malformed(`${path} has holes or members that are not items`);
    if (nonEmpty && length === 0) malformed(`${path} is empty`);
    return entries.slice(0, length).map(([key, item], index) => (key === String(index) ? read(item, `${path}[${index}]`) : malformed(`${path} has a member that is not an item`)));
  };
}
const req = (read) => ({ read, optional: false });
const opt = (read) => ({ read, optional: true });
function shape(fields) {
  return (value, path) => {
    const copy = {};
    for (const [key, item] of ownData(value, path, false)) {
      const field = hasOwn(fields, key) ? fields[key] : undefined;
      if (!field) malformed(`${path}.${key} is not one of its fields`);
      if (item === undefined && field.optional) continue;
      copy[key] = field.read(item, `${path}.${key}`);
    }
    for (const key of Object.keys(fields)) if (!fields[key].optional && !hasOwn(copy, key)) malformed(`${path}.${key} is missing`);
    return copy;
  };
}
// A discriminated union by `tag`: the tag read as plain data, then the closed shape of that variant (the tag included).
function variant(tag, variants) {
  const shapes = {};
  for (const [name, fields] of Object.entries(variants)) shapes[name] = shape({ ...fields, [tag]: req(oneOf(name)) });
  return (value, path) => {
    const descriptor = isObject(value) && !Array.isArray(value) ? Object.getOwnPropertyDescriptor(value, tag) : undefined;
    const name = descriptor && hasOwn(descriptor, 'value') ? descriptor.value : undefined;
    if (typeof name !== 'string' || !hasOwn(shapes, name)) malformed(`${path}.${tag} is not one of ${Object.keys(shapes).join(', ')}`);
    return shapes[name](value, path);
  };
}
const pick = (from, names) => Object.fromEntries(names.map((name) => [name, from[name]]));
// An error, kept by reference: an Error (its prototype chain says so, read without running anything), no thenable, and a `code`
// that, if it has one, is plain data — `coded` asks for one.
const anError = (coded) => (value, path) => {
  if (!isObject(value) || Array.isArray(value)) malformed(`${path} is not an error`);
  let proto = Object.getPrototypeOf(value);
  for (let depth = 0; proto !== null && proto !== Error.prototype && depth < 32; depth += 1) proto = Object.getPrototypeOf(proto);
  if (proto !== Error.prototype) malformed(`${path} is not an error`);
  if (lookup(value, 'then')) malformed(`${path} is a thenable`);
  const code = lookup(value, 'code');
  if (code && !hasOwn(code, 'value')) malformed(`${path}.code is an accessor`);
  if (coded && !(code && isText(code.value))) malformed(`${path} has no code`);
  return value;
};

// The newer SDK's PushResult union (its declarations, SDK commit ac96a6ebc8eb), field by field.
const ARTIFACT_TYPE = oneOf('form', 'view', 'businessRule', 'app', 'command', 'chart', 'dashboard', 'genPage', 'bpf',
  'environmentVariable', 'connectionReference', 'fieldSecurityProfile', 'customApi', 'duplicateRule');
const MUTATION = shape({
  phase: req(oneOf('content', 'state', 'membership', 'security', 'history', 'rollback')),
  operation: req(oneOf('create', 'update', 'delete', 'action')),
  targetId: opt(string),
});
const PUBLISH_SCOPE = shape({
  envelope: req(oneOf('entity', 'appmodule', 'dashboard', 'webresource', 'uxagentproject')),
  entityLogicalName: opt(string),
  targetIds: opt(list(string)),
  blastRadiusWarning: opt(oneOf('ENTITY_ENVELOPE_ALSO_SHIPS_UNRELATED_UNPUBLISHED_CHANGES')),
});
const APP_MAIN_FORMS = shape({
  mode: req(oneOf('create', 'addOnly', 'exact')),
  tables: req(list(shape({
    table: req(string),
    membership: req(oneOf('exact', 'notExact', 'inconclusive')),
    removed: req(list(string)),
    retained: req(list(string)),
    missing: req(list(string)),
    reason: opt(string),
  }))),
  published: req(oneOf('matches', 'differs', 'unreadable', 'notRead')),
});
const PUBLISH_STATES = {
  notRequested: {},
  notApplicable: {},
  submitted: {},
  verified: {},
  failed: { error: req(anError(false)) },
  unverifiable: { reason: req(string) },
  unknown: { error: req(anError(false)) },
  notAttempted: { reason: req(oneOf('pushFailed')) },
};
const publish = (...kinds) => req(variant('kind', pick(PUBLISH_STATES, kinds)));
const PUBLISH_ANY = publish(...Object.keys(PUBLISH_STATES));
const PUBLISH_FACT = publish('notRequested', 'notApplicable', 'submitted', 'verified', 'failed', 'unverifiable', 'unknown');
const local = (coded, ...kinds) => req(variant('kind', pick({ recorded: {}, notRecorded: { error: req(anError(coded)) }, notAttempted: {} }, kinds)));
const FOLLOW_UP = variant('kind', {
  complete: {},
  partial: { error: req(anError(false)), effects: req(list(MUTATION)) },
  unknown: { error: req(anError(false)), knownEffects: req(list(MUTATION)) },
});
const IDENTITY = { type: req(ARTIFACT_TYPE), id: req(text) };
const FACTS = { publishScope: opt(PUBLISH_SCOPE), warnings: opt(list(string)), refreshed: opt(oneOf(true)), appMainForms: opt(APP_MAIN_FORMS) };
const PUSH_RESULT = variant('outcome', {
  saved: { ...IDENTITY, ...FACTS, publish: PUBLISH_FACT, local: local(true, 'recorded', 'notRecorded'), followUp: req(FOLLOW_UP) },
  adopted: { ...IDENTITY, warnings: FACTS.warnings, refreshed: FACTS.refreshed, appMainForms: FACTS.appMainForms, publish: publish('notRequested'), local: local(false, 'recorded', 'notRecorded') },
  unchanged: { ...IDENTITY, ...FACTS, publish: PUBLISH_FACT, local: local(false, 'recorded', 'notRecorded') },
  refused: { ...IDENTITY, error: req(anError(true)) },
  failed: { ...IDENTITY, error: req(anError(false)) },
  partial: {
    ...IDENTITY, ...FACTS, publish: PUBLISH_ANY, error: req(anError(false)), effects: req(list(MUTATION, { nonEmpty: true })),
    primary: req(oneOf('notCommitted', 'committed', 'compensated')), local: local(true, 'recorded', 'notRecorded', 'notAttempted'),
  },
  unknown: {
    ...IDENTITY, ...FACTS, publish: PUBLISH_ANY, error: req(anError(false)), knownEffects: req(list(MUTATION)),
    primary: req(oneOf('notCommitted', 'committed', 'compensated', 'unknown')), local: local(false, 'recorded', 'notRecorded', 'notAttempted'),
  },
  notAttempted: { ...IDENTITY, reason: req(oneOf('batchPreparationFailed')), error: req(anError(true)) },
});
const PENDING_PUBLISH = shape({
  scope: req(PUBLISH_SCOPE),
  artifacts: req(list(shape({ type: req(ARTIFACT_TYPE), id: req(text), workspace: req(oneOf('recorded', 'reconciliationRequired')) }))),
});
const EAGER_ENRICHMENT = shape({ updated: req(list(text)) });

// A result's owned copy, or why it is not one. `where` is 'single' (a single or prepared push) or 'item' (a pushAll item or a
// deferred enrichment result — the only places a notAttempted result can stand).
function readResult(value, where) {
  try {
    const result = PUSH_RESULT(value, 'result');
    return where === 'single' && result.outcome === 'notAttempted' ? { problem: 'notAttempted is a batch item\u2019s outcome' } : { result };
  } catch (thrown) {
    return { problem: problemOf(thrown) };
  }
}

// A list of results read slot by slot: a slot that cannot be read is that slot's problem, never the list's, so the items beside it
// keep their receipts. Throws Malformed only for a value that is not a readable list at all.
function slots(value, path) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) malformed(`${path} is not a list`);
  const descriptor = Object.getOwnPropertyDescriptor(value, 'length');
  const length = descriptor && descriptor.value;
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_ITEMS) malformed(`${path} has no usable length`);
  const read = [];
  for (let index = 0; index < length; index += 1) {
    try {
      const slot = Object.getOwnPropertyDescriptor(value, String(index));
      if (!slot) read.push({ problem: `${path}[${index}] is a hole` });
      else if (!hasOwn(slot, 'value')) read.push({ problem: `${path}[${index}] is an accessor` });
      else read.push({ value: slot.value });
    } catch (thrown) {
      read.push({ problem: `${path}[${index}] ${problemOf(thrown)}` });
    }
  }
  return read;
}

module.exports = {
  isObject, isText, hasOwn, malformed, lookup, dataOf, codeOf, messageOf, problemOf, canDefine, ownData, text, list,
  PENDING_PUBLISH, EAGER_ENRICHMENT, readResult, slots,
};
