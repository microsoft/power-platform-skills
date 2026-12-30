'use strict';
// Where pcf-inventory.js, verify-pcf.js and pcf-push.js apply the rules of lib/pcf-credentials.js to what they write. Two places, in
// this order, and nothing in between:
//
//   1. WHEN A RESULT IS COMPOSED (pcf-inventory.js and verify-pcf.js): resultJson and withoutCredentials. A member held under a
//      credential's name is withheld whole (rule A), and each text is read by the shared shape grammar (rule B1) AFTER the output
//      guard has taken out the tokens this process obtained — the grammar would otherwise read the end of a token for a shape and
//      leave its beginning. pcf-push.js composes its result as it always did (host/dataverse-auth.js emitResult) and has no step here.
//
//   2. LAST, ON WHAT IS WRITTEN (all three commands): the last step — installLastStep on the two streams, finishedRecord on the
//      receipt a push writes. It runs after everything else a command does to its output: after the result was composed and
//      serialised, after the output guard read it, after the guards on the streams. On a stream it is a wrapper of `write` that
//      the command puts on when it starts, so every guard the command puts on later wraps around it and reads a write first. (A
//      command that finds the guard's module loaded before it started cannot know that, and leaves its streams as they are:
//      lib/pcf-entry.js.) It reads each finished string value for the three values known by their shape (rule B2) and, for a
//      push, withholds a member held under a credential's name (rule A). It can only put a marker where characters stood, so what
//      a command writes is what it wrote before with further characters withheld, never with more of them shown: a query string
//      that was taken out, a text that was cut to a length and a token that was replaced stay so. A result or a receipt it cannot
//      read as the structure it is, is withheld whole.
//
// WHY LAST, and not earlier. A marker put into a text before the command's own processing changes what that processing reads: the
// query of `…?sig=<redacted>&extra=…` is no longer taken out whole, and a token that holds `AccountKey=…` is split before the guard
// can know it. After it, nothing reads the text again.
const { redactOutput } = require('../host/output-redaction.js');
const { reportCopy, withoutShapes, withoutKeyValues } = require('./pcf-credentials.js');
const { shapeSpans } = require('../../engine/contract/token-shapes.js');

// ---- 1. When a result is composed -------------------------------------------------------------------------------------------------------

// What the output guard writes in place of a write it cannot check (host/output-redaction.js WITHHELD, without its line break).
const UNCHECKED = '[output withheld: it could not be checked for an access token]';

/**
 * `text` as pcf-inventory.js and verify-pcf.js print a service's, a proxy's or a caller's words: the tokens this process obtained
 * taken out by the output guard, then the shapes of the shared grammar (lib/pcf-credentials.js withoutShapes) and the value the text
 * assigns to the name of an OAuth credential (`client_secret=hunter2`), whatever it looks like: the grammar's form `named`.
 *
 * A text the guard REFUSES — one it cannot check for a token — is not read further and not returned: the guard's own notice is,
 * the fixed sentence the process's streams write in place of such a text (every caller writes what is returned here to stderr,
 * where the text itself used to be handed to that guard). The grammar is never given a text that was not checked first: what
 * it would leave of it is printed as checked text.
 * @param {unknown} text
 * @param {{ form?: 'named' | 'data' | 'text' }} [options]
 * @returns {string}
 */
function withoutCredentials(text, { form = 'named' } = {}) {
  let guarded;
  try {
    guarded = redactOutput(String(text));
  } catch {
    return UNCHECKED;
  }
  return withoutShapes(guarded, form);
}

// Where a result of the two commands holds a service's words: why it failed, and why the uses of a control could not be read. By PATH, because everything else in it is what Dataverse holds for a
// maker, under names the maker chose: a parameter called `reason` or `detail` in a form's cell is the maker's text.
//   { "ok": false, "error": "...", "controls": [{ "name": "...", "whereUsed": { "ok": false, "reason": "..." } }] }
const SAID = new Set(['error', 'controls.whereUsed.reason']);

/**
 * A result as pcf-inventory.js and verify-pcf.js print it: the JSON of a copy in which a member whose NAME is a credential's is
 * replaced whole and every other string is read as text (reportCopy) — made BEFORE the result is serialised, since in serialised
 * text a quote inside a value is `\"` and a line break `\n`, which no reading of text expects — and then read once by the output
 * guard, so that the text holds no token this process obtained whoever prints it. A result that holds no credential is the JSON it
 * always was. What says why something failed (SAID) is a service's words, and is read as withoutCredentials reads them.
 *
 * Throws, as the guard does, for a text it cannot check: what is returned here is printed, so it is the checked text or nothing —
 * never the serialisation as it was. The command then ends with the guard's own fixed sentence, as it does for any other failure.
 * @param {unknown} payload
 * @returns {string}
 */
function resultJson(payload) {
  const copy = reportCopy(payload, (text, path) => {
    const form = SAID.has(path) ? 'named' : 'data';
    // A string the grammar reads nothing in is passed on as the very string — a listing is thousands of names — and the guard
    // reads the serialised result below. One it does read is given to the guard first, on its own, and read again after it.
    if (shapeSpans(text, form).length === 0) return text;
    return withoutShapes(redactOutput(text), form);
  });
  return redactOutput(JSON.stringify(copy));
}

// ---- 2. Last, on what is written ---------------------------------------------------------------------------------------------------------

// A text that holds none of the three names holds no value of rule B2: a megabyte listing is then passed on without being parsed.
const MAY_HOLD_KEY_VALUE = /(?:AccountKey|SharedAccessKey|sig)=/i;

// What stands in place of a result or a receipt the last step cannot read as the structure it is — a fixed answer, in the shape of
// a failed result, and never the text. The command's exit status is what it was: only what is written changes.
const WITHHELD_WHOLE = { ok: false, error: 'pcf: a result could not be read for credentials as the structure it is, so it was withheld whole' };

// `body` — one JSON document, serialised with `indent` — with each string value read by rule B2 and, with `names`, each member held
// under a credential's name withheld. The very text when nothing in it changes; null when `body` is no JSON of an object or a list.
//
// A document that does not serialise back to itself is NOT read as a text instead: it is withheld whole. JSON.parse keeps the last
// of two members of one name, so a reading of the parsed value would miss the first — and a reading of the text knows no names at
// all. The case that was seen: a service answers a member NAMED as the token this process obtained beside one named `<token>`;
// the output guard writes `<token>` in the name's place, and the result holds that name twice:
//   {"<token>":0,"<token>":1,"apiKey":"…"}      (parses to two members; serialises to another text)
// The same for JSON written another way than the commands write it (other spacing, another order of escapes).
function finishedJson(body, { names, indent }) {
  let value;
  try {
    value = JSON.parse(body);
  } catch (error) {
    // No JSON. (Anything else — a document nested too deep to be read — is passed up: the text is then not written.)
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (value === null || typeof value !== 'object') return null;
  if (JSON.stringify(value, null, indent) !== body) return JSON.stringify(WITHHELD_WHOLE, null, indent);
  const read = JSON.stringify(reportCopy(value, withoutKeyValues, { names }), null, indent);
  return read === body ? body : read;
}

/**
 * One write to stdout or stderr, as the last step leaves it. The very chunk when nothing is replaced.
 *
 * On stdout a result is one line of JSON (`{…}\n`, as host/dataverse-auth.js emitResult and the commands' own printers write it):
 * its values are read one by one, as values — in the serialised text the character before a name can be the `n` of `\n`.
 *   {"ok":false,"error":"… BlobEndpoint=https://contoso.example/;AccountKey=c2Vj…== …"}   → …AccountKey=<redacted> …
 * A result is read as structure or not written: one that does not serialise back to itself, and a text that begins as an object
 * and is no JSON, is withheld whole (finishedJson). Any other write to stdout is a text — the output guard's own notice, which
 * begins with `[`, is one — and so is every write to stderr (`result: false`): an error line is a text even when the text is JSON.
 *
 * `names` (pcf-push.js): a member of the result that is held under a credential's name is withheld whole as well. The other two
 * commands withheld those when they composed the result, where they know which parts of a form's evidence are names; their result
 * is parsed here only when it holds one of the three names of rule B2.
 * @param {string} chunk
 * @param {{ names?: boolean, result?: boolean }} [options]
 * @returns {string}
 */
function finishedOutput(chunk, { names = false, result = true } = {}) {
  if (typeof chunk !== 'string' || chunk === '') return chunk;
  if (!(names && result) && !MAY_HOLD_KEY_VALUE.test(chunk)) return chunk;
  const body = chunk.endsWith('\n') ? chunk.slice(0, -1) : chunk;
  if (result && (body.startsWith('{') || body.startsWith('['))) {
    const read = finishedJson(body, { names, indent: 0 });
    if (read !== null) return read === body ? chunk : read + chunk.slice(body.length);
    if (body.startsWith('{')) return JSON.stringify(WITHHELD_WHOLE) + chunk.slice(body.length);
  }
  return withoutKeyValues(chunk);
}

/**
 * The receipt pcf-push.js records (JSON with an indent of two and a line break at its end), as the last step leaves it: each string
 * value read by rule B2, and a member held under a credential's name withheld whole. The very text when nothing is replaced. A
 * receipt is structure and nothing else: a text that is not the JSON a push writes is withheld whole, never read as a text.
 * @param {string} text
 * @returns {string}
 */
function finishedRecord(text) {
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  const read = finishedJson(body, { names: true, indent: 2 }) ?? JSON.stringify(WITHHELD_WHOLE, null, 2);
  return read === body ? text : read + text.slice(body.length);
}

// What is written in place of a write the last step could not read: a fixed sentence, never the text.
const UNREAD = 'pcf: a text could not be read for credentials before it was written, so it was not written\n';
const STEPPED = Symbol('pcf last step');
// Only the Unicode encodings write the string's characters as given. Other encodings can decode it or change its
// characters before writing (e.g. latin1 writes `š` as `a`). With no encoding, a write-only sink receives the string.
const writesCharacters = (encoding = 'utf8') => /^(?:utf-?8|utf-?16le|ucs-?2)$/i.test(encoding);

// `bytes` as the last step leaves them: read as the text they are, and the very Buffer when nothing is replaced. UTF-8 when they
// are that — every text a command writes. Bytes that are no UTF-8 are read one byte a character (latin1): the three names of rule
// B2 and the characters of their values are ASCII, so each byte that is kept is written back as the byte it was.
function finishedBytes(bytes, options) {
  const utf8 = bytes.toString('utf8');
  const encoding = Buffer.from(utf8, 'utf8').equals(bytes) ? 'utf8' : 'latin1';
  const text = encoding === 'utf8' ? utf8 : bytes.toString('latin1');
  const read = finishedOutput(text, options);
  return read === text ? bytes : Buffer.from(read, encoding);
}

// One chunk as a caller hands it to `write`, read by the last step: the very chunk when nothing is replaced. A text is read as
// text; bytes — a Buffer, a byte array or any other view of an ArrayBuffer, read through a Buffer over the same memory — as the
// text they are. A string in any other encoding is read as the bytes the encoding produces, and handed back as a Buffer
// when the step replaced something in them.
function finishedChunk(chunk, encoding, options) {
  if (typeof chunk === 'string') {
    if (writesCharacters(encoding)) return finishedOutput(chunk, options);
    const bytes = Buffer.from(chunk, encoding);
    const read = finishedBytes(bytes, options);
    return read === bytes ? chunk : read;
  }
  if (!ArrayBuffer.isView(chunk)) return chunk;
  const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  const read = finishedBytes(bytes, options);
  return read === bytes ? chunk : read;
}

// The encoding a stream gives a string that comes with none: `writable.setDefaultEncoding()`
// (https://nodejs.org/api/stream.html#writablesetdefaultencodingencoding). Node keeps it in the stream's writable state and
// offers no other way to read it; an object that is no stream.Writable has none, and a string is then the text it is.
function defaultEncodingOf(stream) {
  try {
    const state = stream && stream._writableState;
    return state && typeof state.defaultEncoding === 'string' ? state.defaultEncoding : undefined;
  } catch {
    return undefined;
  }
}

// Puts `stepped` where `stream.write` is, and answers whether it is there.
//   - a value that can be assigned (Node's own `write`, on the stream's prototype; a host's capture): assigned, as a guard does;
//   - anything else — a read-only value, a getter with or without a setter, on the stream or on its prototype: an own value in
//     its place, through the property (Object.defineProperty), when the property can be redefined. A setter is not called: what
//     it does with a function is the host's own, and could hand the step to itself.
// Either way `write` is afterwards a value that can be assigned, so the guards the command puts on later — by plain assignment —
// wrap around the step. Where neither is possible (a property that is not configurable, an object that takes no new property)
// the stream is left as it is and nothing is thrown.
function putOnWrite(stream, stepped) {
  try {
    // Where `write` is held: on the stream itself, or on one of its prototypes.
    let descriptor;
    let own = true;
    for (let holder = stream; holder && !descriptor; holder = Object.getPrototypeOf(holder)) {
      descriptor = Object.getOwnPropertyDescriptor(holder, 'write');
      own = holder === stream;
    }
    if (descriptor && 'value' in descriptor && descriptor.writable) stream.write = stepped;
    else Object.defineProperty(stream, 'write', { value: stepped, writable: true, configurable: true, enumerable: descriptor && own ? descriptor.enumerable : true });
    return stream.write === stepped;
  } catch {
    return false;
  }
}

/**
 * Puts the last step on this process's stdout and stderr: every write to them is given to finishedOutput first — a write to
 * stdout as a result when it is one, a write to stderr as text. Called by a command when it starts, before `main()`.
 *
 * WHERE. The step is a wrapper of each stream's `write`, around whatever function is there when the command starts: Node's
 * own, a host's capture of the terminal (which may never call the stream beneath it), an object that has `write` and nothing
 * else. Being put on first is what makes it last: every guard the command puts on afterwards (host/output-redaction.js
 * installStreamGuard — when the first token is noted, and before host/process-runner.js starts a program even when no token
 * was) wraps AROUND it (`const write = stream.write; stream.write = …`), reads a write before the step does and hands it what
 * it made of the write. Nothing reads the text after the step.
 *
 * `guardLoadedBeforeEntry` (lib/pcf-entry.js, asked by the command before it loaded anything of its own): the guard's module
 * was loaded before the command started, so a guard may be on a stream ALREADY — beneath the step, where it would read after
 * it. Both streams are then left exactly as they are. (The receipt a push records is read all the same: finishedRecord.)
 *
 * The wrapper is the caller's `write` in every other respect: the same receiver, the same callback — `write(chunk, callback)`
 * and `write(chunk, encoding, callback)` — and the writer's own answer. A string is read with the encoding that WILL apply to
 * it: the one given with the write, else the stream's own default (defaultEncodingOf). A chunk the step did not change is
 * passed on as it was given, with its arguments. One it rewrote as bytes is passed on without the consumed encoding, but
 * with the callback. What the step could not read is replaced by a fixed sentence, with the caller's callback and nothing else.
 *
 * THE EDGE of what this promises: stdout and stderr as Node made them, or with `write` replaced before the command started by
 * a function on a property that can be assigned or redefined (putOnWrite), read with the stream's effective default encoding.
 * Anything else done to the two streams before the command started — a non-configurable `write` that is not a writable data
 * property, a writer that splits or re-encodes what it is given, a stream object that is no Writable, an edited module cache —
 * is outside the step: what is written there is what the guards and that stream make of it. A stream with no `write`, or with one the
 * step cannot be put on, is left alone and nothing is thrown: a command must still say what it has to say.
 * @param {{ names?: boolean, guardLoadedBeforeEntry?: boolean }} [options]
 * @param {{ out?: { write: Function }, err?: { write: Function } }} [streams]
 */
function installLastStep({ names = false, guardLoadedBeforeEntry = false } = {}, { out = process.stdout, err = process.stderr } = {}) {
  if (guardLoadedBeforeEntry) return;
  for (const [stream, options] of [[out, { names, result: true }], [err, { names, result: false }]]) {
    let write;
    try {
      write = stream && stream.write;
    } catch {
      // A getter that throws: there is no writer to wrap.
      continue;
    }
    if (typeof write !== 'function' || write[STEPPED]) continue;
    const stepped = function writeFinished(chunk, ...rest) {
      // The encoding that will apply to a string: the one given with it, else the stream's own.
      const given = typeof rest[0] === 'string';
      const inherited = defaultEncodingOf(this) || defaultEncodingOf(stream);
      let read;
      try {
        // Node treats an empty encoding string like an omitted encoding.
        read = finishedChunk(chunk, given && rest[0] ? rest[0] : inherited, options);
      } catch {
        // Fail closed, as the guards do. Pass bytes if the default encoding could change the fixed sentence.
        const sentence = writesCharacters(inherited) ? UNREAD : Buffer.from(UNREAD);
        return write.call(this, sentence, ...rest.filter((arg) => typeof arg === 'function'));
      }
      // Rewritten bytes have already used the string's encoding. Drop only that argument, never the callback.
      const decoded = read !== chunk && typeof chunk === 'string' && typeof read !== 'string';
      return write.call(this, read, ...(decoded && given ? rest.slice(1) : rest));
    };
    stepped[STEPPED] = true;
    putOnWrite(stream, stepped);
  }
}

module.exports = { withoutCredentials, resultJson, finishedOutput, finishedRecord, installLastStep };
