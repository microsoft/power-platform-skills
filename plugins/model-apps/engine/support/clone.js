'use strict';
// An owned deep copy of plain data, with no structuredClone and no JSON round trip, for values that cross from a host into the engine
// (or between two runs) and must not be changed afterwards by whoever handed them over.
//
// Plain data is: null, booleans, strings, numbers, arrays, objects, and Uint8Array. For those the copy is what structuredClone gives,
// with this realm's prototypes whatever realm the value came from. The edges, decided:
//   kept      -0, NaN and +/-Infinity (JSON would write 0 and null); '__proto__' as an own key, defined, never assigned (an assignment
//             would set the copy's prototype); an object with no prototype stays one (structuredClone gives it Object.prototype, and a
//             null-prototype object is usually a lookup table that must not inherit 'constructor' or 'toString').
//   copied    a value reached by two paths becomes two copies, as JSON would make it (structuredClone keeps one), so no part of a
//             copy is an alias of another; a Uint8Array, a Buffer included, becomes a plain Uint8Array of its own bytes (bytes.js).
//   refused   (SUPPORT_NOT_PLAIN_DATA) undefined, anywhere - JSON would drop it from an object and write null in an array, and either
//             silently changes what a caller meant; functions, symbols, BigInt; any object that is not an ordinary object or array (a
//             class instance, Map, Set, Date, RegExp, Error, a boxed primitive, an Array subclass, any other typed array, ArrayBuffer,
//             DataView, WeakMap, WeakRef ...); an accessor property (reading it would run code); a non-enumerable property or a symbol
//             key (a copy would drop it); an array hole, or an array property that is not an index.
//   refused   (SUPPORT_CYCLE) a value that contains itself; (SUPPORT_TOO_DEEP) objects and arrays nested more than maxDepth deep;
//             (SUPPORT_TOO_LARGE) more than maxNodes values in all; (SUPPORT_DETACHED_BYTES) a Uint8Array whose bytes cannot be
//             read; (SUPPORT_NOT_PLAIN_DATA) a Uint8Array when the caller passed bytes: false, before any byte is copied;
//             (SUPPORT_BAD_OPTION) a maxDepth that is not a whole number from 1 to MAX_DEPTH_LIMIT, a maxNodes that is not a whole
//             number of at least 1, or a bytes, freeze, ownRealm or nullPrototype that is not a Boolean.
//
// ownRealm: true narrows plain data to THIS realm's: an object's prototype must be null or this realm's Object.prototype, an array's
// this realm's Array.prototype, and bytes must inherit from this realm's Uint8Array.prototype - anything of another realm is refused
// (SUPPORT_NOT_PLAIN_DATA), checked by identity before any member of the value is read. For a boundary whose contract is that the
// other side hands over data already made in this realm (the sdk port's realm rule, ports/sdk.js), where copying a live graph of
// another realm would accept what the contract excludes. Without it, another realm's plain data is copied as described here.
// nullPrototype: false refuses an object with no prototype (SUPPORT_NOT_PLAIN_DATA). Nothing about such an object names its realm,
// so ownRealm alone cannot tell a local lookup table from a live one of another realm; a boundary that must prove the realm of
// what it admits (the sdk port's results, transport/read-only-session.js) passes it. Everywhere else the default keeps it.
// The bound, by option: maxDepth alone (the default, DEFAULT_MAX_DEPTH) bounds nesting. maxNodes bounds the number of values -
// every object, array and leaf counts one - and given without maxDepth it is the only bound: the walk is iterative, so any depth
// within the budget is copied without exhausting the call stack, and the budget bounds the work and the copy's size whatever the
// shape. Both together bound both. freeze: true freezes each object and array of the copy as soon as it is filled, so a caller
// that wants a frozen copy does not walk it a second time (a byte copy is not frozen: a typed array's elements cannot be).
//
// What an object IS is read from its internal slots, never from its prototype alone, because a prototype can be changed after the
// object is made: Object.setPrototypeOf(new Date(0), null) is still a Date, and copying it as an empty object loses the date. Each
// brand is asked of the intrinsic that reads that slot (Map's size getter, RegExp's source getter, ArrayBuffer's byteLength ...),
// captured when this module loads; each throws for anything without the slot and runs no code of the value's. A Date, an Error and
// the arguments object are told by Object.prototype.toString's built-in tag instead (https://tc39.es/ecma262/#sec-object.prototype.tostring
// reads it from the [[DateValue]], [[ErrorData]] and [[ParameterMap]] slots): Error and arguments have no method that reads their slot,
// and engine code names no member of Date but UTC and parse, because an alias of Date reaches the clock. The tag is read only once the
// value is known to have no symbol key (so no Symbol.toStringTag of its own) and a null or Object.prototype prototype.
// The prototype is then checked too, by what it is: an object's must be null or some realm's Object.prototype, an array's some realm's
// Array.prototype. A realm's Object.prototype is recognised as an object with no prototype whose own `constructor` is a native function
// named Object whose own non-writable `prototype` is it; a look-alike - a null-prototype `p` with `p.constructor = F` and
// `F.prototype = p` - passed the old shape test and copied Object.create(p) as {}.
//
// The brand probes are a stated list, not an exhaustive one: the built-ins named above, and nothing else. Another exotic object whose
// prototype was replaced - an Intl.Locale set to Object.prototype, say - has none of the slots probed and no own properties, so it is
// copied as {}. So is a SharedArrayBuffer, a WeakRef or a FinalizationRegistry whose prototype was replaced: a host need not have
// those constructors, so the engine does not name them to probe. The helper therefore requires ordinary data from the same runtime
// (what JSON.parse or an object literal builds, and Uint8Array); with its own prototype every such object is refused, as above.
// Not decidable in plain JavaScript, so not claimed: a Proxy cannot be told from its target, so one is read through its traps like any
// object (a caller that may be handed one already runs code when it reads it); and a Promise, a generator or a built-in iterator whose
// prototype was replaced has no side-effect-free brand check (Promise.prototype.then would read and call into the value), so one with
// no own properties is copied as an empty object. With their own prototypes, all three are refused as above.
//
// The walk is iterative, with its own stack, so any depth up to maxDepth is copied without exhausting the call stack (15,000 nested
// arrays used to throw an uncoded RangeError under maxDepth 15,001). maxDepth is capped at MAX_DEPTH_LIMIT so a caller cannot ask
// for an unbounded walk.
//
// ADOPTED (adopt: true, with freeze: true and bytes: false): the value is its own copy, checked by the same walk and frozen in
// place, object by object, instead of copied - the same refusals at the same paths, the same bounds, and a result that is the value
// itself. It is for a value whose maker hands it over and keeps no reference to it, and that it made entirely of fresh objects
// and lists of this realm, filled index by index and key by key with data properties (the Node host's encoding of a command
// line's request, scripts/host/engine-node-core.js): the brand probes, which tell an exotic object whose prototype was replaced,
// are skipped (such an object has no slot to find), and a list's keys are not listed (it has no key but its indices and length;
// a hole is still refused index by index). A value it would copy is never adopted, so nothing a maker could change afterwards is
// frozen or kept: the engine adopts only what its host has said it made (engine/create-with-profile.js, `ownedInputs`).
//
// MADE HERE (made: a WeakSet the caller keeps for one run): a frozen copy this module made (freeze: true, copied or adopted) holds
// only objects and lists it made or adopted, and none can be changed, so none has a slot to find. Its top value and that value's
// own members are put in `made` (a few entries per copy, held no longer than the copy), and a later copy, given the same set, OF
// one of them - an operation's mutable copy of its frozen input, engine/snapshot.js - skips the brand probes for everything under
// it: the same walk, the same checks, the same result, without throwing and catching up to thirteen TypeErrors per object (seconds
// for a spec of a hundred thousand rows). The set is the caller's, never this module's, so one run's copies say nothing to another.
//
// PARSED HERE (parsed: a WeakSet the caller keeps for one session, given as an OWN property of the options): `markParsed(parsed,
// value)` puts in it the objects of a value the language's own JSON.parse has just made (a list is never probed, so never marked;
// the walk stops where a read session's copy stops), before anything else has seen it (the HTTP client's answer bodies,
// transport/http-client.js `noteParsed`). JSON.parse makes only ordinary objects and lists of this realm, so none of them
// has a slot to find, whatever is done to it afterwards: a later copy given the same set skips the thirteen slot probes for each
// object that is IN the set, one by one - never for what is under it, so a member put in place of a parsed one after the parse is
// probed as any other. Its prototype, keys, descriptors, realm, tag and the bounds are checked as before; only the slot probes are
// skipped. An object JSON.parse did not make is never in the set (the set is the caller's, and no value can name itself into it),
// so nothing a value carries can skip them.

const { SUPPORT_CODES, supportError } = require('./errors.js');
const { isBytes, ownedCopy } = require('./bytes.js');

const DEFAULT_MAX_DEPTH = 64;
const MAX_DEPTH_LIMIT = 100000;

const apply = Reflect.apply;
// A descriptor is an ordinary object, so `'value' in` would also find a `value` planted on Object.prototype and take an accessor for data;
// only an OWN `value` says data (ownParsed). Captured here, so a later replacement of Object.hasOwn changes no answer.
const hasOwn = Object.hasOwn;
const getter = (proto, key) => Object.getOwnPropertyDescriptor(proto, key).get;
// WeakSet's own methods, called on `made` by brand (see MADE HERE above), so a set whose methods were replaced runs no code.
const WEAK_SET_HAS = WeakSet.prototype.has;
const WEAK_SET_ADD = WeakSet.prototype.add;
const objectToString = Object.prototype.toString;
// The empty argument list the tag decision is asked with, one for every object: Reflect.apply only reads its length.
const NO_ARGUMENTS = Object.freeze([]);
const isPrototypeOf = Object.prototype.isPrototypeOf;
// Function.prototype.toString, reached as the prototype of Object (a function). The `Function` global is kept out of engine code,
// statically and in the strict realm, because calling it makes code from text; this method only prints, and for a built-in function
// ECMA-262 fixes what it prints (https://tc39.es/ecma262/#sec-function.prototype.tostring: `function Object() { [native code] }`).
// No other check tells a realm's own Object or Array constructor from a class made to look like one without calling it.
const functionToString = Object.getPrototypeOf(Object).toString;
const NATIVE_OBJECT = /^function Object\(\) \{\s*\[native code\]\s*\}$/;
const NATIVE_ARRAY = /^function Array\(\) \{\s*\[native code\]\s*\}$/;

// [what the value is, the intrinsic that reads that slot, its arguments]; a call that does not throw means the value has the slot.
// Only constructors every ECMAScript host has are named: SharedArrayBuffer, WeakRef and FinalizationRegistry are optional in a
// host, and engine code does not name a global a host may lack, so those three are not probed (see the limits above).
const BRANDS = Object.freeze([
  ['a RegExp', getter(RegExp.prototype, 'source'), []],
  ['a Map', getter(Map.prototype, 'size'), []],
  ['a Set', getter(Set.prototype, 'size'), []],
  ['a WeakMap', WeakMap.prototype.has, [{}]],
  ['a WeakSet', WeakSet.prototype.has, [{}]],
  ['a boxed number', Number.prototype.valueOf, []],
  ['a boxed string', String.prototype.valueOf, []],
  ['a boxed boolean', Boolean.prototype.valueOf, []],
  ['a boxed symbol', Symbol.prototype.valueOf, []],
  ['a boxed bigint', BigInt.prototype.valueOf, []],
  ['an ArrayBuffer', getter(ArrayBuffer.prototype, 'byteLength'), []],
  ['a DataView', getter(DataView.prototype, 'buffer'), []],
  ['a typed array', getter(Object.getPrototypeOf(Uint8Array.prototype), 'buffer'), []],
].map(Object.freeze));
// Object.prototype.toString's built-in tags for slots read by no method above ('Array' and 'Function' are told apart before this).
const TAGGED = Object.freeze({ '[object Date]': 'a Date', '[object Error]': 'an Error', '[object Arguments]': 'an arguments object' });

// What the tag decision makes of `value` (TAGGED above), or undefined. Kept apart from the slot probes: it is no probe, it throws
// nothing for an ordinary object, and it also answers what an object's prototype chain says of it (a `Symbol.toStringTag` of
// 'Date'), which a parsed object can be made to say after the parse - so a parsed object is still asked (PARSED HERE above).
function taggedAs(value) {
  return TAGGED[apply(objectToString, value, NO_ARGUMENTS)];
}

function exoticBrand(value) {
  for (const [what, read, args] of BRANDS) {
    try {
      apply(read, value, args);
      return what;
    } catch {
      // Not this brand.
    }
  }
  return taggedAs(value);
}

// Whether `fn` is a realm's own Object or Array constructor and `proto` is its `prototype`: a native function (a user function, a
// bound function and a Proxy all print otherwise) with that name, whose `prototype` is non-writable as the built-in's is.
function isNativeConstructorOf(fn, nativePattern, proto) {
  if (typeof fn !== 'function' || !nativePattern.test(apply(functionToString, fn, []))) return false;
  const link = Object.getOwnPropertyDescriptor(fn, 'prototype');
  return Boolean(link && 'value' in link && link.value === proto && !link.writable);
}

function ownConstructor(proto) {
  const ctor = Object.getOwnPropertyDescriptor(proto, 'constructor');
  return ctor && 'value' in ctor ? ctor.value : undefined;
}

function isObjectPrototype(proto) {
  if (proto === Object.prototype) return true;
  if (proto === null || Object.getPrototypeOf(proto) !== null) return false;
  return isNativeConstructorOf(ownConstructor(proto), NATIVE_OBJECT, proto);
}

function isArrayPrototype(proto) {
  if (proto === Array.prototype) return true;
  if (proto === null || !Array.isArray(proto) || !isObjectPrototype(Object.getPrototypeOf(proto))) return false;
  return isNativeConstructorOf(ownConstructor(proto), NATIVE_ARRAY, proto);
}

function refuse(code, message, path) {
  return supportError(code, `${message} at ${path.length ? path.join('/') : 'the top'}`, { path: [...path] });
}

// One observation of the value (its prototype, keys, a descriptor, a brand's tag: what a Proxy's trap can answer): `read(a, b)`,
// and a throw there is first told to `unread` (an embedding run's reading, engine/redaction.js A FAILURE), then thrown as it was.
// The readers below are named functions, not a closure made per observation: a copy makes several observations of every value it
// holds, and those closures were most of what a paged read's copy allocated - hundreds of MiB for one large download. With the
// runtime's own intrinsics the walk observes what it observed with those closures, in the same order. Code that mutates the
// intrinsics can tell the difference, and no data can install such a mutation. A setter planted on Array.prototype[0] sees, and
// can replace, the frame pushed (below). A replaced Object.defineProperty or Array.prototype.some is handed one reused
// descriptor or callback. A wrapped Object.freeze sees NO_ARGUMENTS frozen at load.
function look(unread, read, a, b) {
  if (unread === undefined) return read(a, b);
  try {
    return read(a, b);
  } catch (thrown) {
    unread();
    throw thrown;
  }
}
const prototypeOf = (value) => Object.getPrototypeOf(value);
const isArrayValueOf = (value) => Array.isArray(value);
const ownKeysOf = (value) => Reflect.ownKeys(value);
const lengthOf = (value) => value.length;
const descriptorOf = (source, key) => Object.getOwnPropertyDescriptor(source, key);
const hasIndex = (source, at) => Object.hasOwn(source, at);
const brandOf = (value, parsedHere) => (parsedHere ? taggedAs(value) : exoticBrand(value));
const isSymbolKey = (key) => typeof key === 'symbol';

function dataDescriptor(source, key, path, unread) {
  const descriptor = look(unread, descriptorOf, source, key);
  if (!('value' in descriptor)) throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, 'an accessor property is not plain data', path);
  if (!descriptor.enumerable) throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, 'a non-enumerable property is not plain data', path);
  return descriptor.value;
}

// The frame the walk fills - `value`, its empty copy, the keys to fill it with (an array's length) and the next one to fill - once
// `value` is known to be plain at this level; the walk pushes it as it is, so no second object is made per object or array copied.
// Adopted (see `adopt` below), `value` is its own copy: the same checks of its prototype and keys, then `value` itself, unfilled.
function shellOf(value, path, ownRealm, nullPrototype, adopt, madeHere, parsedHere, unread) {
  const proto = look(unread, prototypeOf, value);
  if (proto === null && !nullPrototype) {
    throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, 'an object with no prototype cannot be proven to be of this realm, so it is not plain data here', path);
  }
  if (ownRealm && proto !== null && proto !== Object.prototype && proto !== Array.prototype) {
    throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, 'a value of another realm (or no plain object of this one) is not plain data here', path);
  }
  // An adopted array was filled index by index, 0 to its length, by its maker and has no other key: its keys are not listed, so a
  // list of n entries makes no n key strings beside it, and a hole is still refused, index by index, as it is filled.
  const isArray = look(unread, isArrayValueOf, value);
  const keys = adopt && isArray ? null : look(unread, ownKeysOf, value);
  if (isArray) {
    if (proto !== Array.prototype && (ownRealm || !look(unread, isArrayPrototype, proto))) throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, 'an Array subclass is not plain data', path);
    const length = look(unread, lengthOf, value);
    // An array's own keys are its indices then 'length'; anything more is a property a copy would drop, anything less a hole.
    if (!adopt && keys.length !== length + 1) throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, 'an array with a hole or an extra property is not plain data', path);
    return { source: value, copy: adopt ? value : new Array(length), keys: length, isArray: true, next: 0 };
  }
  if (keys.some(isSymbolKey)) throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, 'a symbol key is not plain data', path);
  if (proto !== null && !look(unread, isObjectPrototype, proto)) throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, 'an object that is not a plain object is not plain data', path);
  // An adopted object was made by its maker as {} or Object.create(null), and one under a frozen copy made here was made here (MADE
  // HERE above): neither has an internal slot to probe for. A parsed one (PARSED HERE above) was made by JSON.parse, so it has none
  // either; only the thirteen slot probes are skipped for it, and the tag decision is still made, as one `look` (a tag a getter
  // answers can throw). A brand found is a refusal, not a failed observation, so it is thrown outside the `look`.
  const brand = adopt || madeHere ? undefined : look(unread, brandOf, value, parsedHere);
  if (brand !== undefined) throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, `${brand} is not plain data, whatever its prototype`, path);
  return { source: value, copy: adopt ? value : proto === null ? Object.create(null) : {}, keys, isArray: false, next: 0 };
}

// The caller's `parsed` record (PARSED HERE above), read ONLY as an own data property of `options`: a record an options object
// inherits (a member planted on Object.prototype reaches every frozen bound, a read session's included) names nothing here, and a
// getter is never run - an own accessor is refused as no WeakSet. Undefined when there is none.
function ownParsed(options) {
  if (options === null || (typeof options !== 'object' && typeof options !== 'function')) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(options, 'parsed');
  if (descriptor === undefined) return undefined;
  if (!hasOwn(descriptor, 'value')) throw supportError(SUPPORT_CODES.BAD_OPTION, 'parsed must be a WeakSet');
  return descriptor.value;
}

// A read session's record (transport/read-only-session.js): `options`' own `parsed` as ownParsed reads it, null as none. An own
// accessor, never run, is answered `false`, no WeakSet, so the copy refuses every raw read, as it refuses that accessor itself.
function recordOf(options) {
  try {
    return ownParsed(options) ?? undefined;
  } catch {
    return false;
  }
}

/**
 * An owned deep copy of `value`, which must be plain data (see above).
 * @template T
 * @param {T} value
 * @param {{ maxDepth?: number, maxNodes?: number, bytes?: boolean, freeze?: boolean, adopt?: boolean, made?: WeakSet<object>,
 *   parsed?: WeakSet<object>, unread?: () => void }} [options] maxDepth: how deep
 *   objects and arrays may nest (at most MAX_DEPTH_LIMIT; default DEFAULT_MAX_DEPTH, or no depth bound when maxNodes is given);
 *   maxNodes: how many values the copy may hold in all; bytes: false refuses a Uint8Array; freeze: true freezes each object and array
 *   of the copy; adopt: true makes `value` its own copy (see ADOPTED below), and needs freeze: true and bytes: false;
 *   made: the caller's record of the frozen copies made with it (see MADE HERE above); parsed: the caller's record of what JSON.parse
 *   made (see PARSED HERE above), read only as an own data property; unread: told when observing the value threw
 * @returns {T}
 */
function clonePlain(value, options) {
  const given = (key) => (options && options[key] !== undefined ? options[key] : undefined);
  const maxNodes = given('maxNodes') === undefined ? Infinity : given('maxNodes');
  if (maxNodes !== Infinity && (!Number.isSafeInteger(maxNodes) || maxNodes < 1)) {
    throw supportError(SUPPORT_CODES.BAD_OPTION, 'maxNodes must be a whole number of at least 1');
  }
  const maxDepth = given('maxDepth') !== undefined ? given('maxDepth') : maxNodes === Infinity ? DEFAULT_MAX_DEPTH : Infinity;
  if (given('maxDepth') !== undefined && (!Number.isSafeInteger(maxDepth) || maxDepth < 1 || maxDepth > MAX_DEPTH_LIMIT)) {
    throw supportError(SUPPORT_CODES.BAD_OPTION, `maxDepth must be a whole number from 1 to ${MAX_DEPTH_LIMIT}`);
  }
  for (const key of ['bytes', 'freeze', 'ownRealm', 'nullPrototype', 'adopt']) {
    if (given(key) !== undefined && typeof given(key) !== 'boolean') throw supportError(SUPPORT_CODES.BAD_OPTION, `${key} must be a Boolean`);
  }
  const bytes = given('bytes') !== false;
  const freeze = given('freeze') === true;
  const adopt = given('adopt') === true;
  if (adopt && (!freeze || bytes)) throw supportError(SUPPORT_CODES.BAD_OPTION, 'adopt needs freeze: true and bytes: false');
  const ownRealm = given('ownRealm') === true;
  const nullPrototype = given('nullPrototype') !== false;
  const unread = given('unread');
  if (unread !== undefined && typeof unread !== 'function') throw supportError(SUPPORT_CODES.BAD_OPTION, 'unread must be a function');
  // Each observation of the value is one `look` (above), told `unread`.
  const made = given('made');
  const parsed = ownParsed(options);
  for (const [key, set] of [['made', made], ['parsed', parsed]]) {
    if (set === undefined) continue;
    try {
      apply(WEAK_SET_HAS, set, [set]);
    } catch {
      throw supportError(SUPPORT_CODES.BAD_OPTION, `${key} must be a WeakSet`);
    }
  }
  let nodes = 0;
  // `path` names the value being looked at; `stack` holds one frame per object or array being filled, outermost first, and
  // `ancestors` the same objects, so a value met again inside itself is a cycle and a value met twice elsewhere is two copies.
  const path = [];
  const stack = [];
  const ancestors = new Set();
  // One descriptor for every key the walk defines, its `value` set before each definition, instead of a new one per key. It has
  // the own fields and the prototype the literal it replaces had, so the intrinsic Object.defineProperty reads it as it read that
  // literal; and it is made per walk, never shared between two, so a getter that Object.prototype carries - which makes that
  // definition throw, ending this walk - can keep nothing a later walk uses.
  const define = { value: undefined, enumerable: true, writable: true, configurable: true };
  const member = [undefined];
  // The copy of a leaf, or the empty copy of an object or array, whose frame is then pushed to be filled.
  const enter = (item) => {
    nodes += 1;
    if (nodes > maxNodes) throw refuse(SUPPORT_CODES.TOO_LARGE, `the value holds more than ${maxNodes} values`, path);
    if (item === null || typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') return item;
    if (typeof item !== 'object') throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, `${typeof item} is not plain data`, path);
    if (isBytes(item)) {
      if (!bytes) throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, 'bytes are not accepted here', path);
      if (ownRealm && !apply(isPrototypeOf, Uint8Array.prototype, [item])) throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, 'bytes of another realm are not plain data here', path);
      return ownedCopy(item);
    }
    if (ancestors.has(item)) throw refuse(SUPPORT_CODES.CYCLE, 'the value contains itself', path);
    if (stack.length >= maxDepth) throw refuse(SUPPORT_CODES.TOO_DEEP, `objects and arrays nest more than ${maxDepth} deep`, path);
    // Whether THIS item is in the parse record, asked through the captured intrinsic; a parent's mark is never passed to its children.
    // Its one argument goes in one list kept for the walk, not a new list per object: WeakSet's own `has` reads it and nothing else.
    let parsedHere = false;
    if (parsed !== undefined) {
      member[0] = item;
      parsedHere = apply(WEAK_SET_HAS, parsed, member);
      member[0] = undefined;
    }
    const frame = shellOf(item, path, ownRealm, nullPrototype, adopt, madeHere, parsedHere, unread);
    stack.push(frame);
    ancestors.add(item);
    return frame.copy;
  };
  const madeHere = made !== undefined && value !== null && typeof value === 'object' && apply(WEAK_SET_HAS, made, [value]);
  const root = enter(value);
  while (stack.length) {
    const frame = stack[stack.length - 1];
    const count = frame.isArray ? frame.keys : frame.keys.length;
    if (frame.next === count) {
      stack.pop();
      ancestors.delete(frame.source);
      if (freeze) Object.freeze(frame.copy);
      // Every frame but the root's was entered under a key of its parent, which its last value leaves on `path`.
      if (stack.length) path.pop();
      continue;
    }
    const at = frame.next;
    frame.next += 1;
    const depth = stack.length;
    let item;
    if (frame.isArray) {
      path.push(at);
      if (!look(unread, hasIndex, frame.source, at)) throw refuse(SUPPORT_CODES.NOT_PLAIN_DATA, 'an array hole is not plain data', path);
      item = enter(dataDescriptor(frame.source, String(at), path, unread));
      if (!adopt) frame.copy[at] = item;
    } else {
      const key = frame.keys[at];
      path.push(key);
      item = enter(dataDescriptor(frame.source, key, path, unread));
      if (!adopt) {
        define.value = item;
        Object.defineProperty(frame.copy, key, define);
      }
    }
    // A leaf is done at once; an object or array keeps its key on `path` until its own frame is filled.
    if (stack.length === depth) path.pop();
  }
  if (made !== undefined && freeze && root !== null && typeof root === 'object' && !isBytes(root)) {
    apply(WEAK_SET_ADD, made, [root]);
    // An object's own members, not a list's entries: an input is an object of a few members, and a list of many would cost an
    // entry each.
    if (!Array.isArray(root)) {
      for (const key of Object.keys(root)) {
        const member = root[key];
        if (member !== null && typeof member === 'object' && !isBytes(member)) apply(WEAK_SET_ADD, made, [member]);
      }
    }
  }
  return root;
}

// The bounds a read-only session copies a read's answer within (transport/read-only-session.js RESULT_BOUND), kept here so that
// the marking walk below stops where that copy stops: an object the copy would never reach is never marked.
const READ_RESULT_LIMITS = Object.freeze({ maxDepth: 1000, maxNodes: 5_000_000 });
// The traversal primitives the marking walk uses, taken when this module loads, as JSON.parse is (transport/http-client.js).
const objectKeys = Object.keys;
const isArrayValue = Array.isArray;

/**
 * Puts objects of `value` in `parsed` (see PARSED HERE above), and answers `value`. Only for a value JSON.parse has just made
 * and nobody else has seen: an object's members are visited by Object.keys, own keys only (an own '__proto__' JSON.parse defined
 * is read as its own value, never the prototype), so what Object.prototype carries is never put in the set; a list's by index, as
 * JSON.parse makes a list with no hole and no other key. A list is walked, never marked: shellOf does not probe one, and an entry
 * of the set costs time on each of the hundreds of thousands of rows a paged read can parse.
 *
 * Bounded as the read session's copy is (READ_RESULT_LIMITS), in the copy's own order (depth first, keys in order): it stops
 * altogether at the first object or array that copy may not nest, and after as many values as that copy may hold. What it does not
 * reach stays unmarked, later siblings included, so the copy judges it with every probe; it never refuses anything itself, as the
 * SDK may hand on only a small part of a large body. It holds one frame per level it is in, never one entry per sibling.
 * @template T
 * @param {WeakSet<object>} parsed
 * @param {T} value
 * @returns {T}
 */
function markParsed(parsed, value) {
  if (value === null || typeof value !== 'object') return value;
  const { maxDepth, maxNodes } = READ_RESULT_LIMITS;
  // One entry per open level, in three parallel stacks (no object made per level): the object or list, its keys (null for a list),
  // and the next member to visit. Kept by index in objects with no prototype: no method is called on them, and no accessor a
  // prototype carries is reached, so nothing a caller can replace after this module loaded runs while it marks.
  const items = { __proto__: null };
  const keyLists = { __proto__: null };
  const nexts = { __proto__: null };
  let depth = 0;
  const open = (item) => {
    const list = isArrayValue(item);
    if (!list) apply(WEAK_SET_ADD, parsed, [item]);
    items[depth] = item;
    keyLists[depth] = list ? null : objectKeys(item);
    nexts[depth] = 0;
    depth += 1;
  };
  // Counted as the copy counts: the value itself is the first, then every member it visits, a leaf included.
  let nodes = 1;
  open(value);
  while (depth > 0) {
    const top = depth - 1;
    const item = items[top];
    const keys = keyLists[top];
    const count = keys === null ? item.length : keys.length;
    // The copy refuses an object or array entered with `maxDepth` levels open (clonePlain `enter`), and stops there: so does this.
    const deeper = depth < maxDepth;
    let at = nexts[top];
    let child = null;
    while (at < count && child === null) {
      const member = keys === null ? item[at] : item[keys[at]];
      at += 1;
      nodes += 1;
      if (nodes > maxNodes) return value;
      if (member !== null && typeof member === 'object') {
        if (!deeper) return value;
        child = member;
      }
    }
    if (child === null) {
      depth -= 1;
    } else {
      nexts[top] = at;
      open(child);
    }
  }
  return value;
}

module.exports = { clonePlain, markParsed, recordOf, isObjectPrototype, isArrayPrototype, DEFAULT_MAX_DEPTH, MAX_DEPTH_LIMIT, READ_RESULT_LIMITS };
