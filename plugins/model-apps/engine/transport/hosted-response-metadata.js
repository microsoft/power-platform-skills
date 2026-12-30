'use strict';
// What a hosted Web API answer says of its response headers: never the header map, only the facts the engine reads and checks from it
// itself - the entity's version (a Dataverse weak ETag) and how long the service asked the caller to wait (a Retry-After). A host's
// worker reads these two before it makes a maker's result, and nothing else in a header map has a hosted reader: the rest (the
// service's rate-limit counters, the address of a created record, a redirect's Location, a cookie) stays below the engine. The local
// command line is not here: it answers the map it always printed (web-api-request.js).
//
// The map is the environment port's answer, which this module does not trust: it is read only through property descriptors, once
// each, so no getter of the port's runs, and nothing of it is copied or echoed. A map that is not plain data of text (an accessor, a
// symbol or hidden key, another prototype, a value that is not text or a genuine list of text) is refused. A map or list made in
// another realm (a port in a vm context) is plain data there, and is read as such (support/clone.js isObjectPrototype /
// isArrayPrototype). Then each fact is read in three steps, each over both facts before the next:
//   1. agreement: two texts of one fact that differ, once optional white space is off them, are refused - neither is chosen, and
//      none is yet looked at for a credential, so a refusal is the same whether or not one of them holds one;
//   2. omission: a fact any text of which holds a credential the run obtained is left out, before it is read as an ETag or a number -
//      the engine answers no text or number made from one;
//   3. typing: a surviving value that is not one of the forms below is left out, not guessed at; only a surviving HTTP-date asks
//      the host's clock.
// Neither fact asks the engine to resend anything: they are answered, and what to do with them is the caller's decision.
//
// Loaded only by a hosted answer (web-api-request.js), so a local run neither loads it nor reads the clock for it.

const { parseHttpDate } = require('../support/time.js');
const { isObjectPrototype, isArrayPrototype } = require('../support/clone.js');

// A Dataverse row version as its weak ETag (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api):
// W/"<the version number>". Twenty digits hold any 64-bit row version; it is kept as text, never read as a number.
const DATAVERSE_ETAG = /^W\/"[0-9]{1,20}"$/;
// Retry-After as delay-seconds (RFC 9110 section 10.2.3, https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3): 1*DIGIT.
const DELAY_SECONDS = /^[0-9]+$/;
// Optional white space around a field value is not part of it (RFC 9110 section 5.5): spaces and horizontal tabs only.
const OWS = /^[ \t]+|[ \t]+$/g;
// HTTP-date (RFC 9110 section 5.6.7, https://www.rfc-editor.org/rfc/rfc9110#section-5.6.7), exactly as written there - case, spaces
// and zone included: IMF-fixdate `Sun, 06 Nov 1994 08:49:37 GMT`, and the obsolete rfc850-date `Sunday, 06-Nov-94 08:49:37 GMT`
// and asctime-date `Sun Nov  6 08:49:37 1994` (a one-digit day after a space). support/time.js parseHttpDate, which the command
// line's client reads with, also tolerates a UTC or +0000 zone, a missing space, any case and an ISO instant: a hosted answer
// tolerates none of them, and holds a value to this grammar before the host's clock is asked.
const DAY_NAME = '(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)';
const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';
const TIME_OF_DAY = '[0-9]{2}:[0-9]{2}:[0-9]{2}';
const HTTP_DATE = new RegExp(`^(?:${DAY_NAME}, [0-9]{2} ${MONTH} [0-9]{4} ${TIME_OF_DAY} GMT`
  + `|(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [0-9]{2}-${MONTH}-[0-9]{2} ${TIME_OF_DAY} GMT`
  + `|${DAY_NAME} ${MONTH} (?:[0-9]{2}| [0-9]) ${TIME_OF_DAY} [0-9]{4})$`);
const FACTS = Object.freeze(['etag', 'retry-after']);

// Thrown for a map that is not plain data of text, or that holds two different values of one fact. Its words name no header and
// quote nothing of the map; the operation's answer is the engine's fixed failure (create-with-profile.js projectFailure) in any case.
const refused = () => new Error('the response headers are not plain text values');

// A header name in ASCII lower case: HTTP field names are case-insensitive ASCII tokens (RFC 9110 section 5.1), and only A-Z fold
// (String.prototype.toLowerCase would also fold letters outside ASCII, and so make another name into one of these).
const asciiLower = (name) => name.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));

// The texts a header value holds, added to `texts`: a string, or a genuine array of strings - an array prototype of some realm, and
// nothing of its own besides its listed slots and length (the form Node's http module gives a repeated header,
// https://nodejs.org/api/http.html#messageheaders). Added one by one: a list may be longer than one call can take as arguments.
function addTexts(value, texts) {
  if (typeof value === 'string') {
    texts.push(value);
    return;
  }
  if (!Array.isArray(value) || !isArrayPrototype(Object.getPrototypeOf(value))) throw refused();
  const keys = Reflect.ownKeys(value);
  const held = Object.getOwnPropertyDescriptor(value, 'length');
  if (!held || !Object.hasOwn(held, 'value') || keys.length !== held.value + 1) throw refused();
  for (let slot = 0; slot < held.value; slot += 1) {
    const item = Object.getOwnPropertyDescriptor(value, String(slot));
    if (!item || !Object.hasOwn(item, 'value') || item.enumerable !== true || typeof item.value !== 'string') throw refused();
    texts.push(item.value);
  }
}

// The one value a fact has in the map, OWS taken off, or undefined when none: a name may be written in several cases, or repeated
// in a list, only to say the same thing.
function onlyValue(texts) {
  const values = [...new Set(texts.map((text) => text.replace(OWS, '')))];
  if (values.length > 1) throw refused();
  return values[0];
}

// The seconds a Retry-After asks for, or undefined. A delay in seconds is read as it is; a date is the time left until it on the
// host's clock, rounded up to whole seconds and never below 0. The clock (`now`) is the host's synchronous code, called here once and
// only for a value the HTTP-date grammar holds. A finite number it answers is the time; a throw, or any other answer, is none, and
// the fact is left out. That other answer is not looked at - not coerced, awaited, or asked for a member, and no handler is attached
// to it: a host that answers a promise owns its settlement. A value no safe integer holds is left out too.
function retryAfterSeconds(text, now) {
  if (DELAY_SECONDS.test(text)) {
    const seconds = Number(text);
    return Number.isSafeInteger(seconds) ? seconds : undefined;
  }
  if (!HTTP_DATE.test(text) || typeof now !== 'function') return undefined;
  let clock;
  try {
    clock = now();
  } catch {
    return undefined;
  }
  if (typeof clock !== 'number' || !Number.isFinite(clock)) return undefined;
  let at;
  try {
    // parseHttpDate throws for a clock outside the time range: that too leaves the fact out.
    const date = parseHttpDate(text, { now: clock });
    // The grammar above already holds out parseHttpDate's tolerances; a date with one is still not read, should the two drift.
    if (date.kind !== 'time' || date.form === 'iso-instant' || date.tolerances.length !== 0) return undefined;
    at = Math.max(0, Math.ceil((date.ms - clock) / 1000));
  } catch {
    return undefined;
  }
  return Number.isSafeInteger(at) ? at : undefined;
}

// Whether a value the port answered is a record a hosted run reads: an ordinary object of any realm, or one with no prototype.
// Looked at by its type and prototype alone (one prototype read), so nothing else of a callable, a list, null, a primitive or a
// class instance is looked at before it is refused. Both the answer (web-api-request.js hostedAnswer) and its header map are held
// to it.
function isRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || isObjectPrototype(proto);
}

/**
 * The facts a hosted answer gives of its response headers.
 * @param {unknown} headers the port's header map, or undefined when it answered none
 * @param {{ now: (() => number) | null, holdsCredential: (text: string) => boolean }} reading the host's synchronous clock, called
 *   only for a surviving Retry-After date; and whether a text holds a credential the run obtained (web-api-request.js holdsSecret),
 *   asked only of a fact whose texts agree, and only until one does
 * @returns {{ etag?: string, retryAfterSeconds?: number }} a new plain object
 * @throws {Error} for a map that is not plain data of text, or that holds two different values of one fact
 */
function hostedResponseMetadata(headers, { now, holdsCredential }) {
  const metadata = {};
  if (headers === undefined) return metadata;
  if (!isRecord(headers)) throw refused();
  const found = { etag: [], 'retry-after': [] };
  for (const key of Reflect.ownKeys(headers)) {
    if (typeof key !== 'string') throw refused();
    const held = Object.getOwnPropertyDescriptor(headers, key);
    if (!held || !Object.hasOwn(held, 'value') || held.enumerable !== true) throw refused();
    const name = asciiLower(key);
    // Every value is checked, a fact's or not: the map is plain data of text, or none of it is read.
    addTexts(held.value, FACTS.includes(name) ? found[name] : []);
  }
  // Agreement, for both facts, before any text is looked at for a credential.
  let etag = onlyValue(found.etag);
  let retryAfter = onlyValue(found['retry-after']);
  // Omission, before either survivor is typed: `some` stops at the first text that holds a credential.
  if (etag !== undefined && found.etag.some((text) => holdsCredential(text))) etag = undefined;
  if (retryAfter !== undefined && found['retry-after'].some((text) => holdsCredential(text))) retryAfter = undefined;
  // Typing, ETag then Retry-After.
  if (etag !== undefined && DATAVERSE_ETAG.test(etag)) metadata.etag = etag;
  const seconds = retryAfter === undefined ? undefined : retryAfterSeconds(retryAfter, now);
  if (seconds !== undefined) metadata.retryAfterSeconds = seconds;
  return metadata;
}

module.exports = { hostedResponseMetadata, isRecord };
