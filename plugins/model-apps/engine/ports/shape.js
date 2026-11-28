'use strict';
// The shared half of every port checker in this folder: how a value a host handed the engine is read, and what a problem is.
//
// A checker runs before the engine trusts a host, so it must survive any JavaScript value: a getter that throws, a Proxy whose
// traps throw or lie, a revoked Proxy (on which even Array.isArray throws), a frozen or a null-prototype object, a value from
// another realm. Every read below is inside a try, and each checker reads each property ONCE, so a getter that answers
// differently on a second read cannot make the checker pass one value and the engine use another.
//
// Two kinds of value are read differently, on purpose:
//   - a PORT (an object with methods, made once by the host) is read through the prototype chain with an ordinary property
//     read, because a host may be a class instance whose methods live on its prototype. No method is ever called;
//   - a RESULT (what a method answers) is plain data, and is read by its own property descriptors only, so no host code runs
//     at all except a Proxy's traps: an accessor property in a result is a problem, not something to invoke, and a key the
//     contract does not define is a problem too, so a host cannot smuggle free text (an error message, a path) through it.
//
// What a result may be, for EVERY result type in this folder:
//   - an object result is plain data: its prototype is null or a realm's Object.prototype (an object whose own prototype is
//     null), so a Date, a typed array, a Map or a class instance is NOT_AN_OBJECT where a record or a map is expected. (A port, a
//     source handle and a storage object are objects with methods, and are read as ports.) A result with far more keys than its
//     contract names is refused as TOO_MANY before any key is judged, so a hostile result cannot make a checker allocate a
//     problem per key; an open-key map (headers, sink fields) is bounded the same way.
//   - a list is a real array (of any realm) whose `length` is a non-negative safe integer no larger than the contract's bound,
//     with every index an own data property and NO other own property — an extra string key or a symbol key on a list is
//     UNKNOWN_PROPERTY, reported once for the list, never ignored.
//
// A problem is plain data: `{ code, at }`. `code` is one of PORT_PROBLEMS; `at` names where, built only from the contract's own
// field names and from indexes (`files[2].path`, `headers#3` for the third own key of a headers object) — never from a key or a
// value the host chose, so nothing a host wrote reaches a message through a problem. In an open-key map every problem about a
// key is named by its ordinal, an unreadable or accessor key included.
//
// Two forms of every checker. `check<Thing>(value)` answers the problems only: the diagnostic form. `take<Thing>(value)` reads the
// value the same single time and, when there is no problem, also hands out an OWNED snapshot — plain data copied into frozen
// objects and arrays of this realm, bytes copied, and each method of a port captured once and bound to the port it was read
// from — so that what was checked is exactly what the engine goes on to use: a getter that answers differently later, a list the
// host mutates, or a byte it changes after the answer, changes nothing taken. A port taker answers `{ problems, port }`, a result
// taker `{ problems, value }`; with any problem the second member is null (and a null `value` with no problem is the result
// null itself, where a contract allows it). Some checkers take a second, TRUSTED argument — an option the engine or the host
// sets, never the value under judgment (a bound, a declared form, a rule table): it is validated on its own, and a wrong one
// throws TypeError, outside the total reading of the first argument.

const { isBytes, bytesView } = require('../support/bytes.js');

const PORT_PROBLEMS = Object.freeze({
  // The value is not an object (or, where a function is allowed, a function).
  NOT_AN_OBJECT: 'PORT_NOT_AN_OBJECT',
  // Reading it threw: a getter, a Proxy trap, a revoked Proxy.
  UNREADABLE: 'PORT_UNREADABLE',
  // A property the contract requires is absent.
  MISSING: 'PORT_MISSING',
  // A method is present but is not a function.
  NOT_A_FUNCTION: 'PORT_NOT_A_FUNCTION',
  // A property is present but is not one of the values or types the contract allows.
  BAD_VALUE: 'PORT_BAD_VALUE',
  // A result carries a property the contract does not define (or a symbol key).
  UNKNOWN_PROPERTY: 'PORT_UNKNOWN_PROPERTY',
  // A result has an accessor where the contract defines data.
  ACCESSOR: 'PORT_ACCESSOR',
  // A list holds the same name twice, or two names that differ only in letter case.
  DUPLICATE: 'PORT_DUPLICATE',
  // A list is longer than the contract allows.
  TOO_MANY: 'PORT_TOO_MANY',
  // A port offers a write method for a capability it does not advertise.
  UNADVERTISED: 'PORT_UNADVERTISED_METHOD',
  // A request header the host must refuse: a credential or an impersonation header set by the caller.
  FORBIDDEN_HEADER: 'PORT_FORBIDDEN_HEADER',
});

// The longest list a result may hold before it is refused unread: a bound on what a checker walks, so a result whose `length`
// claims four billion entries costs nothing. Callers with a tighter contract pass their own.
const DEFAULT_MAX_ITEMS = 100000;
// The most own keys an open-key map may have, and how many keys past its contract's own a closed result may carry before it is
// refused whole (each of those few is still named, by ordinal, as UNKNOWN_PROPERTY).
const DEFAULT_MAX_KEYS = 1024;
const EXTRA_KEYS = 16;

const problem = (code, at) => Object.freeze({ code, at });

function attempt(read) {
  try {
    return { ok: true, value: read() };
  } catch {
    return { ok: false };
  }
}

const isObjectLike = (value) => (typeof value === 'object' && value !== null) || typeof value === 'function';

/**
 * Whether `value` is an object a port can be (a function is one too: a host may hand a callable object). Adds the problem when not.
 * @returns {boolean}
 */
function portObject(value, at, problems) {
  if (isObjectLike(value)) return true;
  problems.push(problem(PORT_PROBLEMS.NOT_AN_OBJECT, at));
  return false;
}

/**
 * One property of a port, read once through the prototype chain.
 * @returns {{ present: boolean, value?: unknown, unreadable?: true }}
 */
function readMember(port, key, at, problems) {
  const read = attempt(() => port[key]);
  if (!read.ok) {
    problems.push(problem(PORT_PROBLEMS.UNREADABLE, `${at}.${key}`));
    return { present: false, unreadable: true };
  }
  return read.value === undefined ? { present: false } : { present: true, value: read.value };
}

/**
 * A method of a port: read once, never called. A required method that is absent is MISSING; one that is not a function is
 * NOT_A_FUNCTION. Answers whether the method is there and callable.
 * @returns {boolean}
 */
function method(port, key, at, problems, options) {
  return takeMethod(port, key, at, problems, options) !== undefined;
}

/**
 * A method of a port, read once and never called here, answered as a function that calls the function READ (not whatever the
 * property holds later) on the port it was read from. Undefined when it is absent (a problem unless optional) or not a function.
 * @returns {((...args: unknown[]) => unknown) | undefined}
 */
function takeMethod(port, key, at, problems, { optional = false } = {}) {
  const read = readMember(port, key, at, problems);
  if (read.unreadable) return undefined;
  if (!read.present) {
    if (!optional) problems.push(problem(PORT_PROBLEMS.MISSING, `${at}.${key}`));
    return undefined;
  }
  const fn = read.value;
  if (typeof fn !== 'function') {
    problems.push(problem(PORT_PROBLEMS.NOT_A_FUNCTION, `${at}.${key}`));
    return undefined;
  }
  return bindMethod(fn, port);
}

// `fn` called on `receiver`, through Reflect.apply, so a later change to `fn.call` or `fn.apply` cannot redirect it.
const bindMethod = (fn, receiver) => (...args) => Reflect.apply(fn, receiver, args);

/**
 * A declared property of a port whose value must be one of `allowed`.
 * @returns {unknown} the value read, when it is allowed; undefined otherwise
 */
function declared(port, key, at, problems, allowed) {
  const read = readMember(port, key, at, problems);
  if (read.unreadable) return undefined;
  if (!read.present) {
    problems.push(problem(PORT_PROBLEMS.MISSING, `${at}.${key}`));
    return undefined;
  }
  if (!allowed.includes(read.value)) {
    problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.${key}`));
    return undefined;
  }
  return read.value;
}

/**
 * Whether `value`'s prototype is a plain-data one: null, or an object whose own prototype is null (Object.prototype of any realm).
 * Answers null when the prototype cannot be read.
 * @returns {boolean | null}
 */
function plainPrototype(value) {
  const proto = attempt(() => Reflect.getPrototypeOf(value));
  if (!proto.ok) return null;
  if (proto.value === null) return true;
  const above = attempt(() => Reflect.getPrototypeOf(proto.value));
  if (!above.ok) return null;
  return above.value === null;
}

/**
 * The own data properties of a result, copied into a null-prototype object, or null when `value` is not a plain object (see the
 * header). `allowed` lists the keys the contract defines (null: any string key, for a map such as headers, at most `maxKeys`);
 * `required` those that must be present; `instance: true` admits any prototype, for an object with methods read like a port
 * (a source handle); `seen`, when given, is a Set that receives every own string key met, rejected or not, so a caller never
 * falls back to reading through the prototype a key that is the object's own. Arrays are not results here (see ownArray).
 * @returns {Record<string, unknown> | null}
 */
function ownData(value, at, problems, { allowed, required = [], instance = false, maxKeys = DEFAULT_MAX_KEYS, seen }) {
  if (!isObjectLike(value) || typeof value === 'function') {
    problems.push(problem(PORT_PROBLEMS.NOT_AN_OBJECT, at));
    return null;
  }
  const array = attempt(() => Array.isArray(value));
  if (!array.ok) {
    problems.push(problem(PORT_PROBLEMS.UNREADABLE, at));
    return null;
  }
  if (array.value) {
    problems.push(problem(PORT_PROBLEMS.NOT_AN_OBJECT, at));
    return null;
  }
  if (!instance) {
    const plain = plainPrototype(value);
    if (plain !== true) {
      problems.push(problem(plain === null ? PORT_PROBLEMS.UNREADABLE : PORT_PROBLEMS.NOT_AN_OBJECT, at));
      return null;
    }
  }
  const keys = attempt(() => Reflect.ownKeys(value));
  if (!keys.ok) {
    problems.push(problem(PORT_PROBLEMS.UNREADABLE, at));
    return null;
  }
  const copy = Object.create(null);
  const list = keys.value;
  if (list.length > (allowed === null ? maxKeys : allowed.length + EXTRA_KEYS)) {
    problems.push(problem(PORT_PROBLEMS.TOO_MANY, at));
    return null;
  }
  for (let i = 0; i < list.length; i += 1) {
    const key = list[i];
    if (typeof key === 'string' && seen) seen.add(key);
    if (typeof key !== 'string' || (allowed !== null && !allowed.includes(key))) {
      problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, `${at}#${i}`));
      continue;
    }
    // In an open-key map the key is the host's, so it is named by its ordinal; in a closed one by the contract's own name.
    const where = allowed === null ? `${at}#${i}` : `${at}.${key}`;
    const descriptor = attempt(() => Object.getOwnPropertyDescriptor(value, key));
    if (!descriptor.ok) {
      problems.push(problem(PORT_PROBLEMS.UNREADABLE, where));
      continue;
    }
    // A Proxy's ownKeys may name a key its getOwnPropertyDescriptor then denies: that key is absent, as the language reads it.
    if (descriptor.value === undefined) continue;
    if (!('value' in descriptor.value)) {
      problems.push(problem(PORT_PROBLEMS.ACCESSOR, where));
      continue;
    }
    copy[key] = descriptor.value.value;
  }
  for (const key of required) {
    if (!(key in copy) && !problems.some((p) => p.at === `${at}.${key}`)) problems.push(problem(PORT_PROBLEMS.MISSING, `${at}.${key}`));
  }
  return copy;
}

/**
 * The items of an array result, read by own descriptors into a plain array of this realm, or null when `value` is not an array
 * (a length that is not a non-negative safe integer, a length past `max`, a hole, an accessor item, or any own property besides
 * the indexes and `length` is a problem; the walk stops there).
 * @returns {unknown[] | null}
 */
function ownArray(value, at, problems, { max = DEFAULT_MAX_ITEMS } = {}) {
  const array = attempt(() => Array.isArray(value));
  if (!array.ok) {
    problems.push(problem(PORT_PROBLEMS.UNREADABLE, at));
    return null;
  }
  if (!array.value) {
    problems.push(problem(PORT_PROBLEMS.BAD_VALUE, at));
    return null;
  }
  const length = attempt(() => Object.getOwnPropertyDescriptor(value, 'length'));
  if (!length.ok || length.value === undefined || typeof length.value.value !== 'number') {
    problems.push(problem(PORT_PROBLEMS.UNREADABLE, at));
    return null;
  }
  const count = length.value.value;
  if (!Number.isSafeInteger(count) || count < 0) {
    problems.push(problem(PORT_PROBLEMS.BAD_VALUE, at));
    return null;
  }
  if (count > max) {
    problems.push(problem(PORT_PROBLEMS.TOO_MANY, at));
    return null;
  }
  const items = [];
  for (let i = 0; i < count; i += 1) {
    const descriptor = attempt(() => Object.getOwnPropertyDescriptor(value, String(i)));
    if (!descriptor.ok) {
      problems.push(problem(PORT_PROBLEMS.UNREADABLE, `${at}[${i}]`));
      return null;
    }
    if (descriptor.value === undefined) {
      problems.push(problem(PORT_PROBLEMS.MISSING, `${at}[${i}]`));
      return null;
    }
    if (!('value' in descriptor.value)) {
      problems.push(problem(PORT_PROBLEMS.ACCESSOR, `${at}[${i}]`));
      return null;
    }
    items.push(descriptor.value.value);
  }
  // Every index is an own data property by now, so a real list has exactly `count` + 1 own keys (the indexes and `length`).
  const keys = attempt(() => Reflect.ownKeys(value));
  if (!keys.ok) {
    problems.push(problem(PORT_PROBLEMS.UNREADABLE, at));
    return null;
  }
  if (keys.value.length !== count + 1) {
    problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, at));
    return null;
  }
  return items;
}

/**
 * A deep, frozen copy of a JSON-like plain value — null, a boolean, a string, a finite number, a plain object or a list of them —
 * no deeper than `depth` and with at most DEFAULT_MAX_ITEMS values in all, or undefined when it is anything else (a function, a
 * symbol, an accessor, a class instance, a cycle). Used for the engine's own descriptions handed to a host (a claim's target and
 * principal), so what was checked is exactly what is sent. Adds no problem itself: the caller names the field.
 * @returns {unknown}
 */
function plainDataCopy(value, depth = 8) {
  let budget = DEFAULT_MAX_ITEMS;
  const scratch = [];
  const walk = (item, left) => {
    budget -= 1;
    if (budget < 0 || left < 0) return undefined;
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return item;
    if (typeof item === 'number') return Number.isFinite(item) ? item : undefined;
    if (typeof item !== 'object') return undefined;
    const isList = attempt(() => Array.isArray(item));
    if (!isList.ok) return undefined;
    if (isList.value) {
      const items = ownArray(item, '', scratch, {});
      if (!items) return undefined;
      const out = [];
      for (const entry of items) {
        const copy = walk(entry, left - 1);
        if (copy === undefined) return undefined;
        out.push(copy);
      }
      return Object.freeze(out);
    }
    const fields = ownData(item, '', scratch, { allowed: null });
    if (!fields || scratch.length) return undefined;
    const out = Object.create(null);
    for (const key of Object.keys(fields)) {
      const copy = walk(fields[key], left - 1);
      if (copy === undefined) return undefined;
      out[key] = copy;
    }
    return Object.freeze(out);
  };
  const copy = walk(value, depth);
  return scratch.length ? undefined : copy;
}

/**
 * Whether `value` is a byte array that can be read (a Uint8Array of any realm, not a view of a detached buffer).
 * @returns {boolean}
 */
function readableBytes(value) {
  if (!isBytes(value)) return false;
  return attempt(() => bytesView(value)).ok;
}

const isText = (value) => typeof value === 'string';
const nonEmptyText = (value) => typeof value === 'string' && value.length > 0;
// 64 lower-case hexadecimal digits: how every SHA-256 in the engine's contracts is spelled.
const SHA256_HEX = /^[0-9a-f]{64}$/;
const isSha256Hex = (value) => typeof value === 'string' && SHA256_HEX.test(value);

/**
 * Check a list of names for repeats, exact and by letter case. `toLowerCase` folds only by the Unicode default case mapping, the
 * same on every host (it reads no locale); a name that differs from another only by case is a collision on a case-insensitive
 * file system, so it is reported too.
 */
function checkUnique(names, at, problems) {
  const seen = new Set();
  for (let i = 0; i < names.length; i += 1) {
    const key = names[i].toLowerCase();
    if (seen.has(key)) problems.push(problem(PORT_PROBLEMS.DUPLICATE, `${at}[${i}]`));
    seen.add(key);
  }
}

/**
 * Run a checker so that it can never throw: a defect of the checker itself, met on some value nobody foresaw, is answered as
 * the value being unreadable rather than escaping into the engine.
 * @param {(problems: object[]) => void} body
 * @returns {ReadonlyArray<{ code: string, at: string }>}
 */
function total(at, body) {
  const problems = [];
  try {
    body(problems);
  } catch {
    problems.push(problem(PORT_PROBLEMS.UNREADABLE, at));
  }
  return Object.freeze(problems);
}

/**
 * A result taker (see the header): `body` pushes problems and answers the owned snapshot, handed out only with no problem.
 * @param {string} at
 * @param {(problems: object[]) => unknown} body
 * @returns {Readonly<{ problems: ReadonlyArray<{ code: string, at: string }>, value: unknown }>}
 */
function taking(at, body) {
  let value = null;
  const problems = total(at, (list) => { value = body(list); });
  return Object.freeze({ problems, value: problems.length === 0 && value !== undefined ? value : null });
}

/**
 * A port taker: as `taking`, answering `{ problems, port }`.
 * @returns {Readonly<{ problems: ReadonlyArray<{ code: string, at: string }>, port: object | null }>}
 */
function takingPort(at, body) {
  const { problems, value } = taking(at, body);
  return Object.freeze({ problems, port: value });
}

/** A frozen null-prototype record of `source`'s own enumerable entries (already-owned values), for an owned snapshot. */
function frozenRecord(source) {
  const out = Object.create(null);
  for (const key of Object.keys(source)) out[key] = source[key];
  return Object.freeze(out);
}

// A checker's trusted option was wrong: the caller's programming error, thrown, never a problem.
function trusted(ok, message) {
  if (!ok) throw new TypeError(message);
}

module.exports = {
  PORT_PROBLEMS, DEFAULT_MAX_ITEMS, DEFAULT_MAX_KEYS, problem, attempt, isObjectLike, portObject, readMember, method, takeMethod,
  bindMethod, declared, ownData, ownArray, readableBytes, isText, nonEmptyText, isSha256Hex, checkUnique, total, taking, takingPort,
  frozenRecord, trusted, plainDataCopy, plainPrototype,
};
