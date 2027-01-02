'use strict'; // @test area=engine-core layer=unit kind=guard
// What a descriptor may declare of an input property's type, and what the engine does with it, are the same list. The registry's
// check of a descriptor (engine/operations/registry.js checkDescriptor) accepts a declaration exactly when the engine's check of a
// request (engine/input-shape.js inputIssues) implements what the declaration says — so a descriptor never declares a shape that
// requests are then held to differently (a list of types naming 'any', which the engine compares as a name no value has; an `enum`
// beside type 'any', which the engine never applies).
//
// Every form — each type, alone and in lists, with and without each kind of enum — goes through both: the checker's verdict, and
// whether the engine's verdict on every kind of value a request can carry is the one the declaration means.
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkDescriptor } = require('../../../../../plugins/model-apps/engine/operations/registry.js');
const { inputIssues } = require('../../../../../plugins/model-apps/engine/input-shape.js');
const appList = require('../../../../../plugins/model-apps/engine/operations/app-list.js');

// The kinds of value a request's snapshot can hold, by the name the engine's check gives each.
const PROBES = ['a', 'b', '', 1, 0, true, false, {}, [], null];
const nameOf = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);
const NAMES = ['string', 'boolean', 'number', 'object', 'array', 'null'];

// What a declaration SAYS, as a predicate over a value; undefined for a form that says nothing (a type that is no name of a kind
// of value, an empty list, an enum that is not a list).
function meaning(property) {
  if (!property || typeof property !== 'object' || Array.isArray(property)) return undefined;
  const listed = property.enum !== undefined;
  // An enum is a list, every slot of it a value the engine both compares and prints: a string, a finite number or a Boolean.
  if (listed && !(Array.isArray(property.enum) && Array.from(property.enum).every((member) => ['string', 'boolean'].includes(typeof member) || Number.isFinite(member)))) return undefined;
  // A list of types names a type in every slot (Array.from reads a hole as undefined, which is no name).
  const types = Array.isArray(property.type) ? Array.from(property.type) : [property.type];
  if (!types.length || !types.every((type) => type === 'any' || NAMES.includes(type))) return undefined;
  return (value) => (types.includes('any') || types.includes(nameOf(value))) && (!listed || property.enum.includes(value));
}
// Whether the engine does what the declaration says, for every kind of value: what its type says, and what its enum says on top of
// that (judged apart, so an enum that happens to let through only values the type also lets through does not hide a type the engine
// reads differently).
function does(property) {
  const says = meaning(property);
  if (!says) return false;
  return PROBES.every((value) => {
    let issues;
    try { issues = inputIssues({ required: [], properties: { probe: property } }, { probe: value }); } catch { return false; }
    return (issues.length === 0) === says(value);
  });
}
const implemented = (property) => does(property) && does({ type: property.type });
// Whether the registry's check of a descriptor accepts the declaration (any other defect of the planted descriptor is this test's own).
function accepted(property) {
  try {
    checkDescriptor({ ...appList, input: { type: 'object', required: [], properties: { probe: property } } });
    return true;
  } catch (error) {
    if (!/input\.properties\.probe/.test(String(error && error.message))) throw error;
    return false;
  }
}

// eslint-disable-next-line no-sparse-arrays
const HOLED = ['string', , 'number'];
const TYPES = ['any', ...NAMES, 'text', 'integer', undefined, 5, [], ['string'], ['boolean', 'string'], ['string', 'number', 'null'], ['any'], ['string', 'any'], ['text'], [5], new Array(1), HOLED];
const ENUMS = [undefined, ['a'], ['a', 1], [true], [], 'one', null, true, [{ toString: null }], [null], [undefined], new Array(1), [['a']], [NaN], [Symbol.iterator]];
const FORMS = [null, 'string', ['string'], ...TYPES.flatMap((type) => ENUMS.map((list) => ({ type, ...(list === undefined ? {} : { enum: list }) })))];

test('the descriptor check accepts a property\'s type and enum exactly when the engine\'s input check implements them, form by form', () => {
  const disagreements = FORMS.filter((form) => accepted(form) !== implemented(form)).map((form) => `${JSON.stringify(form)}: the check ${accepted(form) ? 'accepts' : 'refuses'} it, the engine ${implemented(form) ? 'implements' : 'does not implement'} it`);
  assert.deepEqual(disagreements, []);
  // Controls: forms of both kinds are walked, the two that were accepted and not implemented are refused, and what descriptors use is accepted.
  assert.ok(FORMS.filter(accepted).length >= 20 && FORMS.filter((form) => !accepted(form)).length >= 20, `${FORMS.filter(accepted).length} of ${FORMS.length} forms accepted`);
  for (const refused of [{ type: ['any'] }, { type: 'any', enum: ['a'] }, { type: 'string', enum: [{ toString: null }] }, { type: new Array(1) }]) assert.equal(accepted(refused), false, JSON.stringify(refused));
  for (const used of [{ type: 'any' }, { type: 'string' }, { type: 'string', enum: ['a'] }, { type: 'boolean', enum: [true] }, { type: ['boolean', 'string'] }, { type: 'array' }, { type: 'object' }, { type: 'number' }]) {
    assert.equal(accepted(used), true, JSON.stringify(used));
  }
});

// The check reads a declaration as the properties it HOLDS — its own, enumerable or not, each as data — so nothing a request is
// held to at a run is left unchecked for being hidden from a listing, and nothing is read through an accessor that could answer
// differently the next time. A list is read slot by slot, by index.
const hidden = (property) => Object.defineProperty({}, 'probe', { value: property, enumerable: false });
const holding = (properties, more = {}) => ({ ...appList, input: { type: 'object', required: [], properties, ...more } });
test('a declaration is checked as the own properties it holds: a hidden one is checked too, and an accessor is refused', () => {
  const lazy = (name, value) => Object.defineProperty({ type: 'string' }, name, { get: () => value, enumerable: true });
  const slot = Object.defineProperty(['string'], 0, { get: () => 'string', enumerable: true });
  const inherited = (proto, own = {}) => Object.assign(Object.create(proto), own);
  for (const [what, descriptor, said] of [
    ['a hidden property with an enum the engine could not print', holding(hidden({ type: 'string', enum: [{ toString: null }] })), /input\.properties\.probe/],
    ['a hidden property with no type', holding(hidden({})), /input\.properties\.probe/],
    ['a hidden property that is well formed', holding(hidden({ type: 'string' })), /input\.properties\.probe/],
    ['a property held under a symbol', holding({ [Symbol('probe')]: { type: 'string' } }), /input\.properties/],
    ['a property answered by an accessor', holding(Object.defineProperty({}, 'probe', { get: () => ({ type: 'string' }), enumerable: true })), /input\.properties\.probe/],
    ['a type answered by an accessor', holding({ probe: lazy('type', 'string') }), /input\.properties\.probe/],
    ['an enum answered by an accessor', holding({ probe: lazy('enum', ['a']) }), /input\.properties\.probe/],
    ['a type list with a slot answered by an accessor', holding({ probe: { type: slot } }), /input\.properties\.probe/],
    ['an enum list with a slot answered by an accessor', holding({ probe: { type: 'string', enum: Object.defineProperty(['a'], 0, { get: () => 'a', enumerable: true }) } }), /input\.properties\.probe/],
    ['a type the declaration inherits', holding({ probe: inherited({ type: 'string' }) }), /input\.properties\.probe/],
    ['an enum the declaration inherits', holding({ probe: inherited({ enum: [{ toString: null }] }, { type: 'string' }) }), /input\.properties\.probe/],
    ['properties the input inherits', { ...appList, input: inherited({ properties: { probe: { type: 'string' } } }, { type: 'object', required: [] }) }, /input must be an object schema/],
    ['properties answered by an accessor', { ...appList, input: Object.defineProperty({ type: 'object', required: [] }, 'properties', { get: () => ({}), enumerable: true }) }, /input must be an object schema/],
    ['a required list with a slot answered by an accessor', holding({ probe: { type: 'string' } }, { required: Object.defineProperty(['probe'], 0, { get: () => 'probe', enumerable: true }) }), /input\.required/],
  ]) assert.throws(() => checkDescriptor(descriptor), said, what);
  // Controls: the same shapes, held plainly, pass — and a null-prototype declaration is plain too.
  assert.doesNotThrow(() => checkDescriptor(holding({ probe: { type: 'string', enum: ['a'] } }, { required: ['probe'] })));
  assert.doesNotThrow(() => checkDescriptor(holding(Object.assign(Object.create(null), { probe: Object.assign(Object.create(null), { type: ['string', 'null'] }) }))));
  assert.doesNotThrow(() => checkDescriptor(holding(Object.freeze({ probe: Object.freeze({ type: Object.freeze(['string']) }) }))));
});

// The rest of what the engine reads off a descriptor before it has checked a request: the input is an object's shape, what it
// requires is a list of names with a name in every slot, and what the engine will call is a function.
test('a descriptor whose input is not an object\'s shape, whose required list has a slot that is no name, or whose run is not a function is refused', () => {
  const shape = (input) => ({ ...appList, input: { type: 'object', required: [], properties: { probe: { type: 'string' } }, ...input } });
  assert.doesNotThrow(() => checkDescriptor(shape({})));
  assert.doesNotThrow(() => checkDescriptor(shape({ required: ['probe'] })));
  for (const [what, descriptor, said] of [
    ['an input that says it is a list', shape({ type: 'array' }), /input must be an object/],
    ['an input that says no type', shape({ type: undefined }), /input must be an object/],
    ['a required list with a hole', shape({ required: new Array(1) }), /input\.required/],
    ['a required list with a number', shape({ required: [5] }), /input\.required/],
    ['a run that is null', { ...shape({}), run: null }, /run must be a function/],
    ['a run that is a class, which a call cannot run', { ...shape({}), run: class Run {} }, /run must be a function/],
    ['a run that is a class with a static method', { ...shape({}), run: class { static call() {} } }, /run must be a function/],
    ['a run that is a built-in constructor', { ...shape({}), run: Map }, /run must be a function/],
    ['a run that is a plain function whose prototype cannot be written: the rule is the property, not whether a call would run', { ...shape({}), run: Object.freeze(function run() {}) }, /run must be a function/],
    ['a run that is answered by an accessor', Object.defineProperty({ ...shape({}), run: undefined }, 'run', { get: () => async () => ({}), enumerable: true }), /run must be a function/],
    ['a run the descriptor inherits', Object.assign(Object.create({ run: async () => ({}) }), { ...shape({}), run: undefined }, {}), /run must be a function/],
    ['an input the descriptor inherits', (() => { const { input, ...rest } = shape({}); return Object.assign(Object.create({ input }), rest); })(), /input must be an object/],
    ['an input answered by an accessor', (() => { const { input, ...rest } = shape({}); return Object.defineProperty({ ...rest }, 'input', { get: () => input, enumerable: true }); })(), /input must be an object/],
    ['no run', { ...shape({}), run: undefined }, /run must be a function/],
  ]) assert.throws(() => checkDescriptor(descriptor), said, what);
  // What is a function the engine can call is decided by what the function IS, not by what its source text begins with: a class
  // constructor (and a built-in one) holds a `prototype` that cannot be written; a method, an arrow, an async function hold none,
  // and a plain function's can be written. A bound function holds none and is taken as callable: what it is bound to is not looked at.
  for (const [what, run] of [
    ['a method named class', ({ class() {} }).class],
    ['a method', ({ async run() {} }).run],
    ['an arrow', async () => ({})],
    ['a plain function', function plain() {}],
    ['a generator function', function* each() {}],
    ['a bound function, whatever it is bound to', (class Run {}).bind(null)],
  ]) assert.doesNotThrow(() => checkDescriptor({ ...shape({}), run }), what);
});

// What a hosted engine describes of an input property in place of its own description (describe() under a hosting profile): text,
// for a property the input declares, held as data - so a description never names a property a request cannot give.
test('a descriptor\'s hosted input descriptions are text for properties its input declares, held as data', () => {
  const described = (hostedInputDescriptions) => ({ ...appList, input: { type: 'object', required: [], properties: { probe: { type: 'string', description: 'local words' } } }, hostedInputDescriptions });
  assert.doesNotThrow(() => checkDescriptor(described({ probe: 'hosted words' })));
  assert.doesNotThrow(() => checkDescriptor(described(undefined)));
  assert.doesNotThrow(() => checkDescriptor(described(Object.assign(Object.create(null), { probe: 'hosted words' }))));
  for (const [what, value] of [
    ['a property the input does not declare', { other: 'hosted words' }],
    ['words that are not text', { probe: 5 }],
    ['a list', ['hosted words']],
    ['text in place of the object', 'hosted words'],
    ['words answered by an accessor', Object.defineProperty({}, 'probe', { get: () => 'hosted words', enumerable: true })],
    ['words under a symbol', { [Symbol('probe')]: 'hosted words' }],
    ['words for a property the object inherits', Object.create({ probe: 'hosted words' })],
  ]) assert.throws(() => checkDescriptor(described(value)), /hostedInputDescriptions/, what);
});

// An input property only a hosted engine takes (bindings.js inputOf) is one the input declares and does not require: a required one
// would leave the command line's engine without a property its operation counts on.
test('a descriptor\'s hosted inputs name properties its input declares and does not require', () => {
  const input = { type: 'object', required: ['needed'], properties: { needed: { type: 'string' }, probe: { type: 'string' } } };
  const taking = (hostedInputs) => ({ ...appList, input, hostedInputs });
  assert.doesNotThrow(() => checkDescriptor(taking(['probe'])));
  assert.doesNotThrow(() => checkDescriptor(taking(undefined)));
  for (const value of [['needed'], ['other'], 'probe', [5]]) assert.throws(() => checkDescriptor(taking(value)), /hostedInputs/, JSON.stringify(value));
});
