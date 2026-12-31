'use strict';
// The operation registry: the one list of what the engine can do. Each entry declares
//   id                       - stable name ('area.verb'); hosts, profiles and generated tool definitions key on it;
//   summary                  - one sentence, written for the person or agent choosing an operation;
//   input                    - the JSON-schema-like shape of its input (input-shape.js checks it);
//   mutates                  - whether it can change an environment;
//   publishes                - true when it writes files into a folder the caller owns (an App Spec, a page tree), replacing what
//                              is there, through the publication the engine opens for it (native views 'staging.*'). Apart from
//                              `mutates` so a host can tell "asks before it writes your files" from "changes the environment"; a
//                              failed run's outcome is read from that publication's evidence, so it is not blind as a mutation is;
//   capabilities             - the optional ports it always needs; conditionalCapabilities - those a given input adds
//                              ({ capability, when, applies(input) }: `when` is the condition in words, for the catalogue);
//   calls                    - the methods run() calls on a capability's port ({ capability: [method, ...] }); a capability with
//                              none listed is presence only. The engine reads each needed port and each listed method once, checks
//                              them, and hands run() those pinned bindings - so what was checked is what is called;
//   conditionalCalls         - optional: the methods a given input adds to `calls` ({ capability, methods, when, applies(input) }), so that
//                              a host without one is refused only for the runs that call it. `capability` is one the operation needs;
//   legacy                   - the members of the legacy port run() still delegates to while its logic lives in scripts/ (a
//                              migration seam, not a capability); an operation that lists none is never handed the port;
//   native                   - true when its work runs in the engine over the host's per-call invocation ports (native-views.js)
//                              rather than a legacy port: it is admitted on what that invocation offers and handed views over it;
//   views                    - a native operation's views ('<group>.<member>', contract/native-views.js): the members of the views it
//                              is handed, and the only ones - a view it does not list is not there to call. Checked with the descriptor (below);
//   services                 - the engine services (services.js: 'url', 'facts') it always needs; conditionalServices - those a
//                              given input adds ({ services, when, applies(input) }). A run that needs one the host did not give
//                              is refused at admission (SERVICE_UNAVAILABLE), and describe() offers no operation whose own are absent;
//   uses                     - the views beyond its input, ports and services that run() is handed: 'warn', 'failure' (with
//                              CODES), 'safe', 'wrote', 'hosted', 'unsupported' (bindings.js operationContext);
//   tokens                   - the capability whose port its run's tokens go to; only a run whose input needs that port reads the
//                              token source, the identity or the redactor (bindings.js usesTokens);
//   features                 - 'spec' when every App Spec feature the input spec uses must be allowed, 'none' when it only reads;
//   run(ctx)                 - the work, handed a frozen context of exactly what it declares - never the mode name;
//   result                   - the schema of its successful answer (result-schema.js): each field's type and text class, from which a
//                              safe answer is assembled. Checked here, when the descriptor is first asked for: an operation without
//                              one, or with a broken one, is the engine's defect and throws there rather than inside a run;
//   hostedResult             - optional: the schema of its successful answer on a hosted engine, where that answer differs from
//                              the command line's (create-with-profile.js admit). Checked as `result` is;
//   hostedInputDescriptions  - optional: by input property name, the words a hosted engine's describe() gives that property in
//                              place of its own description, where what it answers differs there (bindings.js describedInput).
//                              A plain object of text, each name one the input declares;
//   hostedInputs             - optional: the names of the input properties only a hosted engine takes: the command line's is neither
//                              described with them nor given them, and refuses one as the unknown property it is there
//                              (bindings.js inputOf). Each one the input declares and does not require.
//   inputRules               - optional, for an operation whose `admit` refuses inputs that do not go together: those rules as data,
//                              rows of { input, by, is, without? } - `input` is taken only where the input `by` is `is`, and not beside
//                              `without`. A host builds its own check from them (.github/hosting-package/engine-schema.js).
// Order is the catalogue order. The list itself is generated (./index.js) from one declaration file per operation,
// engine/operations/catalog/<id>.json, so registering an operation edits only that operation's own files.
//
// WHEN A DESCRIPTOR LOADS. The generated index names each operation's file inside a function, so loading the registry loads none of
// them: OPERATION_IDS answers what is registered, and findOperation(id) loads the one file asked for (Node keeps it, so a later ask is
// a lookup) and checks it. Before this, loading the registry loaded every operation's file and whatever each requires at its top, in
// every process that created an engine, to run one of them. What a descriptor's defect costs has moved with it: it throws when that
// operation is first asked for, not when the engine loads, so the catalogue's check (scripts/tests/helpers/operations-catalog.js
// --check, and the test of it) loads and checks every one - a defective descriptor never reaches a release unseen. What a descriptor
// declares of the engine's services and of a run's views is checked here too, against their names (index.js DECLARABLE, generated):
// this folder requires nothing above it, and the engine's checkedOperation (create-with-profile.js) is this lookup.
//
// WHAT THAT KEEPS EQUAL to an engine that loaded every descriptor as it was made (the base). On an unmodified, complete
// installation of the reviewed release, with ordinary plain-data requests and options, application outputs, exits, requests,
// refusals and file effects match the base. Module-loader reads, module counts and startup timing are intentionally different.
// On a DAMAGED installation - an operation's file, or one it requires, missing, unloadable or defective - they are not the same
// and are not meant to be: the old engine failed as it was made, whatever was asked; this one fails the operation that needs the
// file, when it is asked for, and runs the others. What is kept there: a failure loading or checking the named descriptor precedes
// input inspection and, under safe diagnostics, names the operation and reports `nothing`. This does not cover dependencies first
// loaded during admission or execution. Nor are outputs kept equal for an object built to answer differently each time it is
// looked at (a proxy, a state-changing accessor, a custom iterator) or an export replaced while the engine runs.
// plugins/model-apps/AGENTS.md, "The lazy operation index", has the whole of it.

const { checkSchema } = require('../contract/result-schema.js');
const { viewsProblem } = require('../contract/native-views.js');
const { REQUEST_OPERATIONS, POLICY_ONLY_OPERATIONS, OPERATION_VARIANTS, AUTHORING_ONLY, NO_SPEC } = require('../contract/request-policy.js');

const { DESCRIPTORS, IMPLEMENTATIONS, PATH_TOKENS, DECLARABLE } = require('./index.js');

// What is registered, in catalogue order: the ids alone, read off the generated table's keys, so listing them loads no descriptor.
const OPERATION_IDS = Object.freeze(Object.keys(DESCRIPTORS));

// The declarations of a property's type that the engine's input check implements (engine/input-shape.js inputIssues), and no other:
//   type: 'any'                      any value; nothing else is looked at, so an `enum` beside it would never be applied - refused here
//   type: T  or  [T, ...] (not empty)  a value typeOf answers one of them for: 'string', 'boolean', 'number', 'object', 'array', 'null'
//                                    ('any' in a list is compared as a name no value has - refused here)
//   enum: [ ... ]                      with a type other than 'any': the value is one of the list. Every slot holds a value the
//                                    check both compares and prints: a string, a finite number or a Boolean
// engine/tests/input-declarations.test.js walks every form through this check and through inputIssues and holds them to agree.
//
// HOW a declaration is read: as what the object HOLDS. A declaration is a plain object (its prototype Object's, or none), and each
// member the engine goes by is its OWN DATA property, read as a descriptor: an accessor could answer one thing here and another at
// a run, and a member the object merely inherits is not its declaration, so both are refused. A list is read slot by slot, by
// index, each slot an own data property too: a hole is refused, and what a list's iterator would answer is never asked. (A list
// whose iterator disagrees with its slots is outside what this check holds: the engine reads `required` by iterating it.)
const INPUT_TYPES = Object.freeze(['string', 'boolean', 'number', 'object', 'array', 'null']);
const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
// An object's own data property of that name: { value } (undefined when it holds none), or { accessor: true }.
function held(holder, name) {
  const property = Object.getOwnPropertyDescriptor(holder, name);
  if (!property) return { value: undefined };
  return 'value' in property ? { value: property.value, enumerable: property.enumerable } : { accessor: true };
}
// A list's slots, each as it is held, or null when one is a hole or an accessor.
function slots(list) {
  const values = [];
  for (let at = 0; at < list.length; at += 1) {
    const slot = Object.getOwnPropertyDescriptor(list, at);
    if (!slot || !('value' in slot)) return null;
    values.push(slot.value);
  }
  return values;
}
function inputPropertyProblem(property) {
  if (!isPlain(property)) return 'must be a plain object that declares a type';
  const type = held(property, 'type');
  const listed = held(property, 'enum');
  if (type.accessor || listed.accessor) return 'must hold its type and enum as data, not through an accessor';
  if (type.value === 'any') return listed.value === undefined ? null : 'declares an enum beside type \'any\', which is checked against nothing';
  const types = Array.isArray(type.value) ? slots(type.value) : [type.value];
  if (!types || !types.length || !types.every((name) => INPUT_TYPES.includes(name))) return `must declare a type the engine checks ('any', or one or a list of ${INPUT_TYPES.join(', ')})`;
  if (listed.value === undefined) return null;
  if (!Array.isArray(listed.value)) return 'declares an enum that is not a list';
  const members = slots(listed.value);
  if (!members || !members.every((member) => typeof member === 'string' || typeof member === 'boolean' || Number.isFinite(member))) {
    return 'declares an enum with a member that is not a string, a finite number or a Boolean';
  }
  return null;
}

// THE SINGLE READ. The engine goes by a record of the descriptor, not by the descriptor: each member it uses read ONCE into a local, in
// this order - `id` (the lookup key, never a read: findChecked compared `op.id` with it, once), `input` and `run` as the descriptor
// HOLDS them (own data, never an accessor's answer or an inherited member), `result`, `hostedResult`, `hostedInputDescriptions`, `inputRules`, `admit`, `capabilities`,
// `conditionalCapabilities`, `services`, `conditionalServices`, `uses`, `tokens`, `calls`, `conditionalCalls`, `legacy`, `admitTokens`, `native`,
// `views`, `publishes`, `variants`, `features`, `summary` - and frozen. The check below, describe() and every run read only the
// record, so what was checked is what is described and run. `mutates` and `refusal` are not in it: admission reads them once, at its
// end, in the order it documents (create-with-profile.js admit), and describe() reads `mutates` once.
// THE RECORD OWNS WHAT IT HOLDS: nothing in it is, or shares structure with, an object reachable from the descriptor (a function -
// `run`, `admit`, a row's `applies` - is code the engine calls, not data it reads, and is held as given).
// - A member, and a member of a row, is the holder's OWN property, read once: a data property's value, or what its accessor answers
//   at that one read. A member it merely inherits is not declared.
// - A list is a genuine array (Array.isArray): anything else declared in its place is refused (left out, it is undeclared, which only
//   an optional member may be). Each slot is the list's own, read once: a slot it lacks (a hole, or one its prototype supplies) is
//   refused. A list of rows holds a fresh frozen copy of each row: a plain object, its members read as above.
// - `calls` is a plain object whose every own member is a list of method names, copied as one.
// - The input and result schemas are copied whole, as the descriptor holds them (schemaCopy): what the checks below then refuse
//   (an accessor, a hole, an object of its own kind) is what they refused on the descriptor, and what is left is plain data.
// - An object met twice within one descriptor (a row in two slots, a schema shared by two fields) is read once: the second meeting is
//   the copy the first made. Result schemas share their frozen field shapes (result-schema.js R), so reuse, not refusal, keeps
//   every shipped descriptor passing.
function readDescriptor(op, id) {
  const refuse = (what) => { throw new TypeError(`operation '${id}': ${what}`); };
  // source -> { kind, copy }: an object met again as what it was first read as is that copy; met as something else, it would be read
  // a second time, so it is refused.
  const made = new Map();
  const once = (kind, source, copy) => {
    if (!made.has(source)) made.set(source, { kind, copy: copy((done) => made.set(source, { kind, copy: done })) });
    if (made.get(source).kind !== kind) refuse(`one object is declared both as ${made.get(source).kind} and as ${kind}`);
    return made.get(source).copy;
  };
  const valueOf = (holder, property) => (!property ? undefined : 'value' in property ? property.value : property.get && property.get.call(holder));
  const member = (holder, key) => valueOf(holder, Object.getOwnPropertyDescriptor(holder, key));
  const name = (slot, at) => (typeof slot === 'string' ? slot : refuse(`${at} must be a name (a string)`));
  const list = (value, at, entry = name, optional = true, kind = 'a list of names') => {
    if (value === undefined && optional) return undefined;
    if (!Array.isArray(value)) refuse(`${at} must be a list (an array)`);
    return once(kind, value, () => Object.freeze(Array.from({ length: value.length }, (_, slot) => {
      const property = Object.getOwnPropertyDescriptor(value, slot);
      if (!property) refuse(`${at} has no slot ${slot} of its own (a hole, or one its prototype supplies)`);
      return entry(valueOf(value, property), `${at}[${slot}]`);
    })));
  };
  const rows = (value, at, members, optional = false) => list(value, at, (entry, where) => once(`a ${at} row`, entry, () => {
    if (!isPlain(entry)) refuse(`${where} must be a plain object`);
    return Object.freeze(Object.fromEntries(Object.entries(members).map(([key, read]) => [key, read(member(entry, key), `${where}.${key}`)])));
  }), optional, `a list of ${at} rows`);
  const code = (value, at) => (typeof value === 'function' ? value : refuse(`${at} must be a function`));
  // A member that holds one value (a name, a flag, a sentence) holds no object; what kind of value it is, is checked where it is used.
  const scalar = (value, at) => (value !== null && (typeof value === 'object' || typeof value === 'function') ? refuse(`${at} must hold a value, not an object or a function`) : value);
  const schemaCopy = (value) => {
    if (value === null || typeof value !== 'object') return value;
    const proto = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return value; // not plain data: the check refuses it
    return once('schema', value, (early) => {
      const copy = Array.isArray(value) ? new Array(value.length) : Object.create(proto);
      early(copy); // before its members, so a schema that holds itself is copied once
      // Own names, then own symbols: the order Reflect.ownKeys gives, which the engine-crossings ratchet does not allow here.
      for (const key of Array.isArray(value) ? Array.from({ length: copy.length }, (_, at) => String(at)) : [...Object.getOwnPropertyNames(value), ...Object.getOwnPropertySymbols(value)]) {
        const property = Object.getOwnPropertyDescriptor(value, key);
        if (property) Object.defineProperty(copy, key, 'value' in property ? { value: schemaCopy(property.value), enumerable: property.enumerable } : property);
      }
      return Object.freeze(copy);
    });
  };
  const input = schemaCopy(held(op, 'input').value);
  const method = Object.getOwnPropertyDescriptor(op, 'run');
  const work = method && 'value' in method ? method.value : undefined;
  const result = schemaCopy(member(op, 'result'));
  const hostedResult = schemaCopy(member(op, 'hostedResult'));
  const hostedInputDescriptions = schemaCopy(member(op, 'hostedInputDescriptions'));
  const hostedInputs = list(member(op, 'hostedInputs'), 'hostedInputs', name);
  const optional = (value, at) => (value === undefined ? undefined : name(value, at));
  const inputRules = rows(member(op, 'inputRules'), 'inputRules', { input: name, by: name, is: name, without: optional }, true);
  const admit = member(op, 'admit');
  if (admit !== undefined) code(admit, 'admit');
  const capabilities = list(member(op, 'capabilities'), 'capabilities', name, false);
  const conditionalCapabilities = rows(member(op, 'conditionalCapabilities'), 'conditionalCapabilities', { capability: name, when: name, applies: code });
  const services = list(member(op, 'services'), 'services', name, false);
  const conditionalServices = rows(member(op, 'conditionalServices'), 'conditionalServices', { services: (names, at) => list(names, at, name, false), when: name, applies: code });
  const uses = list(member(op, 'uses'), 'uses');
  const tokens = scalar(member(op, 'tokens'), 'tokens');
  const declaredCalls = member(op, 'calls');
  const calls = declaredCalls === undefined || declaredCalls === null ? declaredCalls : once('calls', declaredCalls, () => {
    if (!isPlain(declaredCalls) || Object.getOwnPropertySymbols(declaredCalls).length) refuse('calls must be a plain object that lists, by capability, the methods run() calls');
    return Object.freeze(Object.fromEntries(Object.getOwnPropertyNames(declaredCalls).map((key) => [key, list(member(declaredCalls, key), `calls.${key}`, name, false)])));
  });
  const conditionalCalls = rows(member(op, 'conditionalCalls'), 'conditionalCalls', { capability: name, methods: (names, at) => list(names, at, name, false), when: name, applies: code }, true);
  const legacy = list(member(op, 'legacy'), 'legacy');
  const admitTokens = list(member(op, 'admitTokens'), 'admitTokens');
  const native = scalar(member(op, 'native'), 'native');
  const views = list(member(op, 'views'), 'views');
  const publishes = scalar(member(op, 'publishes'), 'publishes');
  const variants = rows(member(op, 'variants'), 'variants', { id: name, when: name, applies: code }, true);
  const features = scalar(member(op, 'features'), 'features');
  const summary = scalar(member(op, 'summary'), 'summary');
  // `'run'` is quoted, as in the property read above: the engine-crossings ratchet allows the name `run` in engine/operations/ only
  // as an operation's own method, so the registry names it as a string (architecture.js scanOperationModule, form 3).
  return Object.freeze({
    id, input, 'run': work, result, hostedResult, hostedInputDescriptions, hostedInputs, inputRules, admit, capabilities, conditionalCapabilities, services, conditionalServices, uses, tokens, calls, conditionalCalls, legacy,
    admitTokens, native, views, publishes, variants, features, summary,
  });
}

// What a schema copy holds once the checks have read it: plain data all the way down - every object plain or a genuine array, every
// member its own data under a name, every slot of a list its own. Answers where it is not, or null. Walks the copy, not the descriptor.
function plainDataProblem(value, at, walked = new Set()) {
  if (typeof value === 'function') return `${at} is a function, not data`;
  if (value === null || typeof value !== 'object' || walked.has(value)) return null;
  walked.add(value);
  const array = Array.isArray(value);
  if (!array && !isPlain(value)) return `${at} is an object of its own kind, not plain data`;
  if (Object.getOwnPropertySymbols(value).length) return `${at} holds a member under a symbol`;
  for (let slot = 0; array && slot < value.length; slot += 1) if (!Object.prototype.hasOwnProperty.call(value, slot)) return `${at}[${slot}] is a hole`;
  for (const key of Object.getOwnPropertyNames(value)) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!('value' in property)) return `${at}.${key} is held through an accessor`;
    const problem = plainDataProblem(property.value, array ? `${at}[${key}]` : `${at}.${key}`, walked);
    if (problem) return problem;
  }
  return null;
}

/**
 * A descriptor's defects, thrown: the engine's own, found when the descriptor is first asked for rather than inside its run.
 * @param {object} descriptor
 * @param {string} [id] the key it is registered under (by default, its own `id`)
 * @returns {object} the record the check read (readDescriptor): what a description is built from and a run is admitted with
 */
function checkDescriptor(descriptor, id = descriptor.id) {
  const op = readDescriptor(descriptor, id);
  // The input is an object schema that names what it takes: a request is checked against those names, and a refusal may quote them
  // (index.js PATH_TOKENS is generated from them). With every descriptor loaded as the engine was made, one without them stopped the
  // engine there; it is refused here, where every ask for the operation passes. Every member the engine reads off an input at a run
  // is checked: `properties` (input-shape.js inputIssues, safe-envelope.js: the names), `required` (inputIssues iterates it), and each
  // property's `type` and `enum` (inputIssues) - so a request never makes the engine read a member that is not there.
  // Each is read as the input HOLDS it (see inputPropertyProblem): its own data, never an accessor's answer or an inherited member -
  // and so is the input itself, off the descriptor (readDescriptor): an `input` the descriptor inherits, or answers through an accessor, is refused.
  const { input } = op;
  const shape = isPlain(input) ? { type: held(input, 'type'), properties: held(input, 'properties'), required: held(input, 'required') } : null;
  const properties = shape && shape.type.value === 'object' ? shape.properties.value : undefined;
  if (!isPlain(properties)) throw new TypeError(`operation '${op.id}': input must be an object schema that declares its properties`);
  const required = Array.isArray(shape.required.value) ? slots(shape.required.value) : null;
  if (required === null || !required.every((name) => typeof name === 'string')) throw new TypeError(`operation '${op.id}': input.required must list the names a request must give (an empty list when none)`);
  const undeclared = required.filter((name) => !Object.prototype.hasOwnProperty.call(properties, name));
  if (undeclared.length) throw new TypeError(`operation '${op.id}': input.required names what input.properties does not declare: ${undeclared.join(', ')}`);
  // EVERY property the input holds, by its own key - one hidden from a listing is still one a request is checked against (the
  // engine finds a property by name), so it is not skipped: a property is a name, listed, holding its declaration as data.
  if (Object.getOwnPropertySymbols(properties).length) throw new TypeError(`operation '${op.id}': input.properties holds a property under a symbol, which no request can name`);
  for (const name of Object.getOwnPropertyNames(properties)) {
    const property = held(properties, name);
    const problem = property.accessor ? 'must be held as data, not through an accessor'
      : property.enumerable !== true ? 'must be a listed (enumerable) property: a request is checked against it, and a refusal lists the names'
        : inputPropertyProblem(property.value);
    if (problem) throw new TypeError(`operation '${op.id}': input.properties.${name} ${problem}`);
  }
  // What else the input holds is read too - describe() hands it out whole - so it is plain data like what was checked above.
  const looseInput = plainDataProblem(input, 'input');
  if (looseInput) throw new TypeError(`operation '${op.id}': ${looseInput}`);
  // A hosted engine's words for an input property stand in that property's description (bindings.js describedInput): text, held as
  // the input's own declarations are held, for a property the input declares - so no description names one a request cannot give.
  const described = op.hostedInputDescriptions;
  if (described !== undefined) {
    const fault = !isPlain(described) ? ' must be a plain object of text, by input property name'
      : Object.getOwnPropertySymbols(described).length ? ' holds a member under a symbol, which names no input property'
        : Object.getOwnPropertyNames(described).map((name) => {
          const words = held(described, name);
          if (words.accessor) return `.${name} must be held as data, not through an accessor`;
          if (words.enumerable !== true || typeof words.value !== 'string') return `.${name} must be listed text`;
          return Object.prototype.hasOwnProperty.call(properties, name) ? null : `.${name} names a property the input does not declare`;
        }).find((problem) => problem !== null);
    if (fault) throw new TypeError(`operation '${op.id}': hostedInputDescriptions${fault}`);
  }
  if (op.hostedInputs !== undefined && !(Array.isArray(op.hostedInputs) && op.hostedInputs.every((name) => Object.prototype.hasOwnProperty.call(properties, name) && !input.required.includes(name)))) {
    throw new TypeError(`operation '${op.id}': hostedInputs must list input properties it declares and does not require`);
  }
  if (op.inputRules !== undefined && !op.inputRules.every((rule) => [rule.input, rule.by, ...(rule.without === undefined ? [] : [rule.without])].every((name) => Object.prototype.hasOwnProperty.call(properties, name)))) {
    throw new TypeError(`operation '${op.id}': inputRules must name input properties it declares`);
  }
  if (op.admitTokens !== undefined && !(Array.isArray(op.admitTokens) && op.admitTokens.every((t) => typeof t === 'string'))) {
    throw new TypeError(`operation '${op.id}': admitTokens must list the names its own admission may quote`);
  }
  // What the engine calls once the request is admitted is a function the descriptor itself holds: found here, not after the
  // operation's ports have been read for it. Looked at as the property it is, by name: nothing in this folder reads an operation's
  // method (the engine alone calls it, with the context it made), and an accessor in its place, or a member the descriptor merely
  // inherits, is no method.
  // `run` must be an own data property holding a function with no own `prototype` or a writable own `prototype`.
  // A bound function's target is not examined.
  // Why that rule: a class constructor - and a built-in one - holds its own `prototype` as a property that cannot be written
  // (https://tc39.es/ecma262/#sec-runtime-semantics-classdefinitionevaluation), and a call of one throws; a plain function holds
  // one that can be written, and a method, an arrow and an async function hold none. It is read off the function itself, never off
  // its source text, so a method that is NAMED `class` is accepted. The rule is about that property and nothing more: a plain
  // function whose `prototype` was made unwritable (a frozen one) is refused, though a call of it would run.
  const { value: method } = Object.getOwnPropertyDescriptor(op, 'run'); // the descriptor's own data property, or undefined (readDescriptor)
  const constructs = typeof method === 'function' ? Object.getOwnPropertyDescriptor(method, 'prototype') : undefined;
  if (typeof method !== 'function' || (constructs !== undefined && constructs.writable !== true)) {
    throw new TypeError(`operation '${op.id}': run must be a function the engine can call (a method or a function, not a class)`);
  }
  // The reference checked here is the record's, read once: the one answered, and the one a run's answer is assembled from. The check
  // reads it member by member, so it is first held to plain data (an accessor there would answer each of those reads afresh).
  const looseResult = plainDataProblem(op.result, 'result');
  if (looseResult) throw new TypeError(`operation '${op.id}': ${looseResult}`);
  checkSchema(op.result, op.id);
  if (op.hostedResult !== undefined) {
    const looseHosted = plainDataProblem(op.hostedResult, 'hostedResult');
    if (looseHosted) throw new TypeError(`operation '${op.id}': ${looseHosted}`);
    checkSchema(op.hostedResult, op.id);
  }
  // A method listed for a capability the operation never needs could not be checked before the call it names, so it is a defect here.
  const needed = [...op.capabilities, ...op.conditionalCapabilities.map((c) => c.capability)];
  // What it declares of the engine itself: a service it names is one the engine has, a view it asks for in `uses` is one a run can be
  // handed, and the capability its tokens are for is one it needs. The names are the engine's (engine/services.js SERVICES,
  // engine/bindings.js USES), read here from their generated copy (index.js DECLARABLE): this folder requires nothing above it.
  const unknownServices = [...op.services, ...op.conditionalServices.flatMap((c) => c.services)].filter((name) => !DECLARABLE.services.includes(name));
  if (unknownServices.length) throw new TypeError(`operation '${op.id}': unknown engine service(s) ${unknownServices.join(', ')} (known: ${DECLARABLE.services.join(', ')})`);
  if (op.uses !== undefined && !(Array.isArray(op.uses) && op.uses.every((u) => DECLARABLE.uses.includes(u)))) {
    throw new TypeError(`operation '${op.id}': uses must list views among ${DECLARABLE.uses.join(', ')}`);
  }
  if (op.tokens !== undefined && !needed.includes(op.tokens)) throw new TypeError(`operation '${op.id}': tokens must name a capability it needs`);
  for (const [capability, methods] of Object.entries(op.calls || {})) {
    if (!needed.includes(capability) || !Array.isArray(methods) || !methods.every((m) => typeof m === 'string')) {
      throw new TypeError(`operation '${op.id}': calls.${capability} must list method names of a capability it needs`);
    }
  }
  for (const { capability } of op.conditionalCalls || []) if (!needed.includes(capability)) throw new TypeError(`operation '${op.id}': conditionalCalls must name a capability it needs, not ${capability}`);
  if (op.legacy !== undefined && !(Array.isArray(op.legacy) && op.legacy.length && op.legacy.every((m) => typeof m === 'string'))) {
    throw new TypeError(`operation '${op.id}': legacy must list the legacy members it calls`);
  }
  if (op.publishes !== undefined && !(op.publishes === true && op.native === true && (op.views || []).includes('staging.open'))) {
    throw new TypeError(`operation '${op.id}': publishes is true only for a native operation handed the staging views it publishes through`);
  }
  const views = viewsProblem(op);
  if (views) throw new TypeError(`operation '${op.id}': ${views}`);
  // Every variant an operation declares is one the policy decides (so a profile that decides the policy's lists decides every path
  // the engine can run), and says when it applies, for describe().
  const variants = op.variants || [];
  const unlistedVariants = variants.map((v) => v.id).filter((id) => !OPERATION_VARIANTS.includes(id));
  if (unlistedVariants.length) throw new TypeError(`engine: operation variants missing from OPERATION_VARIANTS in contract/request-policy.js: ${unlistedVariants.join(', ')}`);
  const unexplained = variants.filter((v) => typeof v.when !== 'string' || !v.when).map((v) => v.id);
  if (unexplained.length) throw new TypeError(`engine: operation variants with no \`when\` text for describe(): ${unexplained.join(', ')}`);
  // The policy reads the features of every spec except an author's (AUTHORING_ONLY) or a request that carries none (NO_SPEC): an
  // operation that reads no features ('none') must be one of those, and a NO_SPEC one may not take a spec, which no policy would judge.
  if (op.features === 'none' && !AUTHORING_ONLY.includes(op.id) && !NO_SPEC.includes(op.id)) {
    throw new TypeError(`engine: operations with features 'none' missing from AUTHORING_ONLY and NO_SPEC in contract/request-policy.js: ${op.id}`);
  }
  if (NO_SPEC.includes(op.id) && Object.prototype.hasOwnProperty.call(properties, 'spec')) {
    throw new TypeError(`engine: operations in NO_SPEC (contract/request-policy.js) that take a spec: ${op.id}`);
  }
  return op;
}

// Callable (registered here) and policy only are the two halves of the policy's request names: a name in both, or in neither, would
// make describe() and the OPERATION_NOT_CALLABLE refusal say something the engine does not do. Decided on the ids, so it is still
// checked as the registry loads.
const misfiled = REQUEST_OPERATIONS.filter((id) => OPERATION_IDS.includes(id) === POLICY_ONLY_OPERATIONS.includes(id));
if (misfiled.length) throw new TypeError(`engine: request operations neither registered nor policy only, or both, in contract/request-policy.js: ${misfiled.join(', ')}`);

// The generated index lists each registered operation's implementation (and only theirs): a missing or stray entry is the generator
// out of date, which would run an operation without first loading what it needs.
const implementationIds = Object.keys(IMPLEMENTATIONS);
if (implementationIds.length !== OPERATION_IDS.length || OPERATION_IDS.some((id) => !Object.prototype.hasOwnProperty.call(IMPLEMENTATIONS, id))) {
  throw new TypeError('engine: engine/operations/index.js IMPLEMENTATIONS does not list exactly the registered operations; regenerate it');
}

// An operation's entry in the list of hosted files an engine was made with (engine/hosted-operations.js), or null.
const hostedEntry = (hosted, id) => (hosted !== null && Object.prototype.hasOwnProperty.call(hosted, id) ? hosted[id] : null);

/**
 * The registered operation of that id with its result schema, or undefined: its descriptor, loaded now if this is the first ask, and
 * checked in full (checkDescriptor). The id is looked up as the table's OWN key, so a name every object
 * answers to ('constructor', '__proto__') is not an operation. The file must declare the id it is listed under: the list of what is
 * registered is the table's keys, and an answer, a profile cell and an implementation are all found by that key, so a file that
 * called itself something else would run under another operation's policy. `record` is what this ask read of the descriptor, once
 * (readDescriptor), and checked: a description is built from it, a run admitted with it and its answer assembled from its result
 * schema. `op` is the descriptor itself, for the two members the record leaves to its reader (`mutates`, `refusal`).
 * `hosted`: the operations that run from a file of their own on a hosted engine (engine/hosted-operations.js), whose descriptor is then that file's, checked
 * the same way. Only the public entry names that list (engine/index.js EMBEDDING), so the command line can neither load nor describe one.
 * @param {string} id
 * @param {object | null} [hosted]
 * @returns {{ op: object, record: object } | undefined}
 */
function findChecked(id, hosted = null) {
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(DESCRIPTORS, id)) return undefined;
  const op = (hostedEntry(hosted, id)?.descriptor || DESCRIPTORS[id])();
  const declared = op && op.id; // read once: the message quotes what was compared
  if (declared !== id) throw new TypeError(`engine: engine/operations/index.js lists '${id}' for a file that declares ${JSON.stringify(declared)}; regenerate it`);
  return { op, record: checkDescriptor(op, id) };
}

/** The registered descriptor of that id, checked as findChecked checks it, or undefined (the engine goes by findChecked's record). @param {string} id */
function findOperation(id) {
  const found = findChecked(id);
  return found && found.op;
}

/**
 * Every registered operation's descriptor, in catalogue order: loads (and checks) them all, so it is for a catalogue, a check or a
 * test - engine code that runs with a command asks for OPERATION_IDS and findOperation.
 */
function allOperations() {
  return Object.freeze(OPERATION_IDS.map(findOperation));
}

/**
 * The names a refusal under that profile may quote in a finding's path: every operation the profile can call, its input names and
 * the names its own admission quotes (index.js PATH_TOKENS, generated from the descriptors and held to them by the catalogue's check),
 * or undefined for a profile the list was not generated for.
 * @param {string} profileName
 */
function pathTokensOf(profileName) {
  return Object.prototype.hasOwnProperty.call(PATH_TOKENS, profileName) ? PATH_TOKENS[profileName] : undefined;
}

/**
 * Loads what a registered operation needs only to run (index.js IMPLEMENTATIONS), before its run. Before this, every operation's
 * implementation was loaded with the registry, so any process that created an engine loaded and held all of them. A module that
 * fails to load throws here what it threw at engine creation before: the same error (message and code), now at the operation's
 * runs rather than at creation. Node keeps no module whose evaluation threw, so each later run tries it again and fails alike, and
 * the other operations keep running. Once loaded, a module is in the require cache and this is a lookup.
 * @param {object} op a registered operation
 * @param {object | null} [hosted] the operations with a hosted file (findChecked)
 */
function loadImplementation(op, hosted = null) {
  (hostedEntry(hosted, op.id)?.implementation || IMPLEMENTATIONS[op.id])();
}

module.exports = { OPERATION_IDS, findOperation, findChecked, allOperations, checkDescriptor, inputPropertyProblem, loadImplementation, pathTokensOf };
