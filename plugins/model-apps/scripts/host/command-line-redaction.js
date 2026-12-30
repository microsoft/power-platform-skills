'use strict';
// How the COMMAND LINE's engines read what a run hands back: this repository's own hosts only (engine-node-core.js composes every
// one of them, and is the one module that hands this to the engine: scripts/tests/architecture-engine-layers.test.js lists it).
//
// An engine reads everything it hands a host that embeds it with its own rule (engine/redaction.js): every token the run obtained in
// every spelling it knows, every credential's shape, a copy in place of the value. The command line is not such a host. Each of its
// processes guards what it WRITES (output-redaction.js: stdout, stderr, the files, by token and by shape, in the order each sink
// reads), and its commands also USE what a run answers before anything is written - the download opens its read again for the app
// name a refusal names, a shim throws the run's own Error again, a printer cuts a text to length. Reading those values a second
// time in the engine changes requests, exit codes and bytes (a stand-in in a name; a plain object where an Error was; a shape taken
// out before the sink strips a URL's query). So the command line keeps, to the letter, the composition it has always run:
//   - a run that does credential work is read with the redactor the host handed (the dispatcher hands output-redaction.js
//     redactTokens), and only once the run has obtained a token;
//   - a run with no redactor - a command of one process, and the download's and the teardown plan's native reads, whose tokens
//     come through their invocation - has each token it obtained replaced where it stands WHOLE, by `[REDACTED]`;
//   - a run that obtained no token is handed back the very values it gave: the result, and the Error as the cause.
// Nothing here is reachable from the engine's public entry (engine/index.js) or its hosted bundle: the engine is handed this
// reading through the internal factory alone (engine/create-with-profile.js, its fourth argument).

const { CODES } = require('../../engine/errors.js');
const { ownData } = require('../../engine/safe-envelope.js');

// output-redaction.js ignores a value shorter than this as no access token; the scope keeps the same floor so it never takes a short,
// common string out of a result.
const MIN_SECRET_LENGTH = 16;
const MARKER = '[REDACTED]';

const plainReplace = (text, secrets) => secrets.reduce((out, secret) => out.split(secret).join(MARKER), text);

// Plain data in any realm: a host may hand the engine values made in another one (a `vm` context, a worker's structured clone), and
// there `Object.prototype` is a different object. So the test is the shape, not the identity: an object whose prototype is null or is
// a root prototype (one with no prototype of its own), and whose built-in tag is `Object` - which a Map, a Date or a boxed String is not.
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
// message - a diagnostic of the host, not data of the answer), and the others are written in this order.
const ERROR_FIELDS = new Set(['name', 'message', 'stack', 'cause', 'errors']);
function errorFields(v) {
  const own = (key) => Object.prototype.hasOwnProperty.call(v, key);
  return [
    ['name', String(v.name)],
    ['message', String(v.message)],
    ...Object.entries(v).filter(([key]) => !ERROR_FIELDS.has(key)),
    ...(own('cause') ? [['cause', v.cause]] : []),
    ...(own('errors') ? [['errors', v.errors]] : []),
  ];
}

const notPlain = (at, kind) => Object.assign(new Error(`${at} is ${kind}, not plain data: an operation answers JSON-serializable data only, so it is not handed back`), { code: CODES.NOT_PLAIN_DATA });

// The scope's walk of a value it will hand back as it is (scrub, below, with nothing to take out): it reads what the copying walk reads, in the same order, and
// refuses what that one refuses, in the same words, and makes nothing - a large app's plan holds tens of thousands of objects, each of which was copied to be
// dropped. The path to a value is kept as its keys, and spelled only for a refusal.
function assertPlain(value, where) {
  const keys = [];
  const ancestors = [];
  const refuse = (kind) => { throw notPlain(keys.reduce((at, key) => (typeof key === 'number' ? `${at}[${key}]` : `${at}.${key}`), where), kind); };
  const member = (key, item) => {
    keys.push(key);
    walk(item);
    keys.pop();
  };
  const fields = (entries) => { for (const [key, item] of entries) member(key, item); };
  function walk(v) {
    if (v === null || v === undefined || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return;
    if (typeof v !== 'object') refuse(kindOf(v));
    if (ancestors.includes(v)) refuse('a cycle');
    ancestors.push(v);
    if (Array.isArray(v)) for (let i = 0; i < v.length; i += 1) member(i, v[i]);
    else if (isPlainObject(v)) fields(Object.entries(v));
    else if (isError(v)) fields(errorFields(v));
    else refuse(kindOf(v));
    ancestors.pop();
  }
  walk(value);
}

/** @param {(text: string, secrets: string[]) => string} [redact] */
function createRedactionScope(redact) {
  const replace = typeof redact === 'function' ? redact : plainReplace;
  const secrets = [];

  function note(secret) {
    if (typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH && !secrets.includes(secret)) secrets.push(secret);
  }

  // An operation answers JSON-serializable data, so the value is held to that whether or not a secret was noted: a defect then fails
  // in a run with no token (every test) just as it would in a live one. With no secret noted the check is all - the value itself is
  // returned, so such a run hands back the very values it was given. Otherwise the answer is a copy with every secret taken out:
  //   - strings (and object keys) are scrubbed; numbers, booleans, null and undefined are kept; arrays and plain objects are copied;
  //   - an Error becomes a plain object: { name, message, ...its own enumerable fields, cause?, errors? }, each scrubbed in turn (an
  //     HTTP failure often carries the request it failed on, headers and all, in such a field or in its cause);
  //   - anything else - a Map, a Set, a Buffer or another typed array, a Date, a class instance, a function, a symbol, a bigint, a cycle -
  //     is refused: a copy could not see into it, and handing it back as it is would hand back whatever secret it holds. The throw
  //     carries `code: NOT_PLAIN_DATA` and says where the value sat (`where` names the root), never what it held.
  // `{ copy: true }` asks for the copy even with no secret noted: a safe answer (safe-envelope.js) hands back only values the engine
  // built, never one an operation or a port made (which could still be changed, or read through, by whoever holds it).
  function scrub(value, where = 'the value', { copy: always = false } = {}) {
    const list = [...secrets];
    if (!list.length && !always) {
      assertPlain(value, where);
      return value;
    }
    // The host's redactor must answer a string: anything else (an Error, an object) would be handed back as the scrubbed value or used
    // as a key, carrying whatever it holds. That is a broken contract, not an answer - it throws, and a safe run answers its fixed
    // failure (create-with-profile.js run) without the value.
    const clean = (text) => {
      if (!list.length) return text;
      const out = replace(text, list);
      if (typeof out !== 'string') throw Object.assign(new Error('the host redactor answered something that is not a string'), { code: 'REDACTOR_CONTRACT' });
      return out;
    };
    const refuse = (at, kind) => { throw notPlain(at, kind); };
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
      return fields(errorFields(v));
    };
    return walk(value, where, []);
  }

  return Object.freeze({ note, scrub, secrets: () => [...secrets] });
}


// A refusal of a value that is not plain data, as the engine has always known one on this path: by its code.
const isNotPlain = (thrown) => !!thrown && ownData(thrown, 'code') === CODES.NOT_PLAIN_DATA;

/**
 * One run's reading (the shape engine/redaction.js openReading answers): the tokens it notes, its warnings, and its settlements.
 * @param {{ redactor: () => unknown, credentialed: boolean, full: boolean, onWarning: Function | null }} run
 */
function openCommandLineReading({ redactor, credentialed, full, onWarning }) {
  // Only a run that does credential work reads the host's redactor: a run that can obtain no token through the engine's token
  // source has its scope's plain-data check, and the whole-token replacement for a token its own invocation obtains.
  const scope = createRedactionScope(credentialed ? redactor() : undefined);
  const warnings = [];
  // A warning that is not plain data is not kept or passed on; the run's answer then says so, rather than look whole.
  let refusedWarning = null;
  function warn(message) {
    let clean;
    try {
      clean = scope.scrub(message, 'a warning');
    } catch (thrown) {
      if (!isNotPlain(thrown)) throw thrown;
      refusedWarning = refusedWarning || thrown;
      return;
    }
    warnings.push(clean);
    // Under 'full' a warning reaches the host as it is given, as it always has; under 'safe' only once the run is known to succeed.
    if (full && onWarning) onWarning(clean);
  }
  // The envelope, held to plain data and scrubbed of every token this run obtained - including one obtained after a warning was
  // already kept. A run that obtained no token is handed back as it is, the cause the very Error a CLI shim throws again. Otherwise
  // the non-enumerable cause is scrubbed too: the implementation's own Error becomes a plain object of its scrubbed fields.
  function settleFull(envelope, refuseNotPlain) {
    let kept;
    try {
      kept = scope.scrub(envelope.warnings, 'warnings');
    } catch (thrown) {
      if (!isNotPlain(thrown)) throw thrown;
      return refuseNotPlain(thrown, []);
    }
    if (envelope.ok && refusedWarning) return refuseNotPlain(refusedWarning, kept);
    try {
      const result = scope.scrub(envelope.result, 'result');
      const error = envelope.error && scope.scrub({ ...envelope.error }, 'error');
      if (scope.secrets().length === 0) return envelope;
      const scrubbed = { ...envelope, result, warnings: kept };
      if (envelope.error) {
        scrubbed.error = error;
        if ('cause' in envelope.error) {
          // A cause that cannot be made plain is left out rather than failing the answer: it is a diagnostic beside the error the
          // operation reported, and that error is still handed back.
          let cause;
          try {
            cause = scope.scrub(envelope.error.cause, 'error.cause');
          } catch (thrown) {
            if (!isNotPlain(thrown)) throw thrown;
          }
          if (cause !== undefined) Object.defineProperty(scrubbed.error, 'cause', { value: cause, enumerable: false });
        }
      }
      return scrubbed;
    } catch (thrown) {
      if (!isNotPlain(thrown)) throw thrown;
      return refuseNotPlain(thrown, kept);
    }
  }
  return Object.freeze({
    note: scope.note,
    secrets: scope.secrets,
    warn,
    warnings,
    refusedWarning: () => refusedWarning,
    settleFull,
    safeResult: (value) => scope.scrub(value, 'result', { copy: true }),
    isRefusal: isNotPlain,
    // What an operation tells this host through a port as it goes is the host's own to read, where it writes it.
    ports: (pinned) => pinned,
  });
}

module.exports = { openCommandLineReading, createRedactionScope };
