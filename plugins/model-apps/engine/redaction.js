'use strict';
// The secrets ONE operation obtained, and the scrubbing of what that operation hands back. A scope lives for one engine.run call: a
// secret one caller's operation registered is not in another caller's scope, so it neither scrubs nor is remembered for the next
// call — unlike the process-wide registry of host/output-redaction.js, which the one-process CLIs keep (a process there IS one call).
//
// `redact(text, secrets)` is the host's (the Node host passes output-redaction.js redactTokens, which also takes out a token's parts
// and the ways a service may spell it); the fallback below only replaces whole occurrences, for a host that supplies none.

const { CODES } = require('./errors.js');

// output-redaction.js ignores a value shorter than this as no access token; the scope keeps the same floor so it never takes a short,
// common string out of a result.
const MIN_SECRET_LENGTH = 16;
const MARKER = '[REDACTED]';

const plainReplace = (text, secrets) => secrets.reduce((out, secret) => out.split(secret).join(MARKER), text);

// Plain data in any realm: a host may hand the engine values made in another one (a `vm` context, a worker's structured clone), and
// there `Object.prototype` is a different object. So the test is the shape, not the identity: an object whose prototype is null or is
// a root prototype (one with no prototype of its own), and whose built-in tag is `Object` — which a Map, a Date or a boxed String is not.
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Object.prototype.toString.call(value) !== '[object Object]') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

// The built-in tag holds in every realm (an Error made in a `vm` context fails `instanceof Error` here), and covers each subclass.
const isError = (value) => Object.prototype.toString.call(value) === '[object Error]';

// What a refused value is, for the message: its type or built-in tag, never its contents or a name its code chose.
function kindOf(value) {
  if (typeof value !== 'object') return `a ${typeof value}`;
  const tag = Object.prototype.toString.call(value).slice(8, -1);
  return tag === 'Object' ? 'an instance of a class' : `a ${tag}`;
}

// An Error's fields that are kept apart from its own enumerable ones: `stack` is dropped (it names the host's files and repeats the
// message — a diagnostic of the host, not data of the answer), and the others are written in this order.
const ERROR_FIELDS = new Set(['name', 'message', 'stack', 'cause', 'errors']);
/** @param {(text: string, secrets: string[]) => string} [redact] */
function createRedactionScope(redact) {
  const replace = typeof redact === 'function' ? redact : plainReplace;
  const secrets = [];

  function note(secret) {
    if (typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH && !secrets.includes(secret)) secrets.push(secret);
  }

  // An operation answers JSON-serializable data, so the value is held to that whether or not a secret was noted: a defect then fails
  // in a run with no token (every test) just as it would in a live one. With no secret noted the check is all — the value itself is
  // returned, so such a run hands back the very values it was given. Otherwise the answer is a copy with every secret taken out:
  //   - strings (and object keys) are scrubbed; numbers, booleans, null and undefined are kept; arrays and plain objects are copied;
  //   - an Error becomes a plain object: { name, message, ...its own enumerable fields, cause?, errors? }, each scrubbed in turn (an
  //     HTTP failure often carries the request it failed on, headers and all, in such a field or in its cause);
  //   - anything else — a Map, a Set, a Buffer or another typed array, a Date, a class instance, a function, a symbol, a bigint, a cycle —
  //     is refused: a copy could not see into it, and handing it back as it is would hand back whatever secret it holds. The throw
  //     carries `code: NOT_PLAIN_DATA` and says where the value sat (`where` names the root), never what it held.
  // `{ copy: true }` asks for the copy even with no secret noted: a safe answer (safe-envelope.js) hands back only values the engine
  // built, never one an operation or a port made (which could still be changed, or read through, by whoever holds it).
  function scrub(value, where = 'the value', { copy: always = false } = {}) {
    const list = [...secrets];
    // The host's redactor must answer a string: anything else (an Error, an object) would be handed back as the scrubbed value or used
    // as a key, carrying whatever it holds. That is a broken contract, not an answer — it throws, and a safe run answers its fixed
    // failure (create-with-profile.js run) without the value.
    const clean = (text) => {
      if (!list.length) return text;
      const out = replace(text, list);
      if (typeof out !== 'string') throw Object.assign(new Error('the host redactor answered something that is not a string'), { code: 'REDACTOR_CONTRACT' });
      return out;
    };
    const refuse = (at, kind) => {
      throw Object.assign(new Error(`${at} is ${kind}, not plain data: an operation answers JSON-serializable data only, so it is not handed back`), { code: CODES.NOT_PLAIN_DATA });
    };
    // `ancestors` is the path from the root: a value met again on it is a cycle. The same object twice side by side is not one.
    const walk = (v, at, ancestors) => {
      if (typeof v === 'string') return clean(v);
      if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean') return v;
      if (typeof v !== 'object') return refuse(at, kindOf(v));
      if (ancestors.includes(v)) return refuse(at, 'a cycle');
      const inner = [...ancestors, v];
      if (Array.isArray(v)) {
        const out = [];
        for (let i = 0; i < v.length; i += 1) out.push(walk(v[i], `${at}[${i}]`, inner));
        return out;
      }
      const fields = (entries) => {
        const out = {};
        for (const [k, item] of entries) {
          const key = clean(k);
          // Defined, not assigned: an own '__proto__' key assigned would set the copy's prototype instead.
          Object.defineProperty(out, key, { value: walk(item, `${at}.${key}`, inner), enumerable: true, writable: true, configurable: true });
        }
        return out;
      };
      if (isPlainObject(v)) return fields(Object.entries(v));
      if (!isError(v)) return refuse(at, kindOf(v));
      const own = (key) => Object.prototype.hasOwnProperty.call(v, key);
      return fields([
        ['name', String(v.name)],
        ['message', String(v.message)],
        ...Object.entries(v).filter(([key]) => !ERROR_FIELDS.has(key)),
        ...(own('cause') ? [['cause', v.cause]] : []),
        ...(own('errors') ? [['errors', v.errors]] : []),
      ]);
    };
    const copy = walk(value, where, []);
    return list.length || always ? copy : value;
  }

  return Object.freeze({ note, scrub, secrets: () => [...secrets] });
}

module.exports = { createRedactionScope, MIN_SECRET_LENGTH };
