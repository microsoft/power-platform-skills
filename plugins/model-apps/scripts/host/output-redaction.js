'use strict';
// Keeps every access token a process obtained out of everything the plugin WRITES.
//
// THE THREAT. A service that rejects or fails a request may repeat the bearer token it was sent in the diagnostic it answers with - whole, or by a part of it (https://www.rfc-editor.org/rfc/rfc7519#section-3) - and
// spelled however the text was made on its way: PLAIN; FOLDED (a gateway wraps a long value onto several lines, a column is wrapped at any width, a console prints a long string in pieces joined by `' +`, a console
// that prints in colours puts its codes between the pieces); or ESCAPED (a JSON body escapes a character as `\u0073` or a line break as `\r\n`, a body that was JSON inside JSON doubles every backslash, util.inspect
// escapes a control character as `\x0b`, and a literal backslash can stand right before a part of the token). A token the process obtained must not reach anything the plugin writes in any of those spellings. The
// service is NOT assumed to be an adversary that has the token and crafts text to defeat the reader (it would not need to: it has the token); a text that tries is refused, not guessed at (see COST).
//
// THE EXPOSURE. A token reaches a script's output when something the process reads quotes it. The SDK quotes a failed part of a `$batch` answer into the error it raises, returns a refused read as a warning, and hands a
// successful answer's data on; and the scripts print that text, journal it and write it into files. The Dataverse HttpClient (host/sdk-http-client.js) takes the token out of an answer that is not a success - where the text
// holds it literally - but a success is returned byte for byte: a change set the service refuses as a whole is answered HTTP 200 with the one part that failed, and the strict readers that prove from a `$batch` answer what
// a change set did count the bytes each part declares, so the answer cannot be rewritten (what they prove, and the page backend's retry that follows from it, would change). The answer is the caller's.
//
// WHY AT THE OUTPUT. The text has more roads out of the SDK than anyone can list - the message and stack of an error, an object it keeps beneath it (frozen, or with accessors that must not be run to look), a warning in a
// result, a reason, the data of an answer - and every one of them ends in the same few places: the two streams a script prints on and the files it writes. There the text is a string, nothing is walked and no getter is run;
// the SDK's errors, its warnings and the service's answers stay exactly what they were; and a path nobody thought of cannot miss the token. Every token the process OBTAINED is known (a token is noted where it is read from the Azure
// CLI, host/dataverse-auth.js, and where a client sends it), and none of them is written. The text is read AFTER a formatter made it (an error printed by `console.error` is formatted inside the console, from objects that
// must not be walked), so the reader reads what every formatter in the plugin adds between two characters of a string - white space, the joins and colour codes of util.inspect, escapes - as a fold (see below).
//
// EVERY OUTPUT PATH (sink), and what covers it:
//   - stdout and stderr: `process.stdout.write` and `process.stderr.write` are wrapped (guardStream) the moment the first token is obtained - for a shape already as a command reads its arguments (guardCommand); a host that has no token is untouched. Every `console.*` call
//     (in colours too), every script's result printer and warning printer, the build's progress lines, a library's own `console.warn` and the SDK bundle's end there. A text is cleaned as a STRING. BYTES (a Buffer, a
//     Uint8Array, or a string given with an encoding the stream decodes into bytes: `write(text, 'base64')`) are read byte for byte for every needle and spelling below, and a hit is masked in a COPY with as many `*` as
//     it has bytes - never decoded into text and encoded back, never shorter or longer: a test runner's own frames are bytes, and the length a frame declares must stay true - while bytes that hold none are the very object
//     given. Each write is read on its own, and nothing is held back to wait for the next one, so a token written in two pieces is two texts: the end of a write that BEGINS a needle and the start of one that ENDS a
//     needle are taken out too (EDGES, below) - never part of an escape cut between the two writes. `emitResult` (host/dataverse-auth.js) also cleans its own text, so a result is clean where a caller has replaced the stream's `write`. The writes a `process.exit` follows at
//     once are made blocking first (makeWritesBlocking), so that what is written there is whole when the process ends - not only clean.
//   - what Node itself prints when an error ends the process (an uncaught exception, an unhandled rejection): it never passes through `process.stderr.write`, so a handler prints it, cleaned, when nothing else handles the error
//     (guardFatalErrors).
//   - the files the plugin writes: `writeFileSafe` and `appendFileSafe` (host/safe-fs.js: the build's journal and status file, a download's spec and pages, a page's file and its deployed copy, the plan, the settings template),
//     `writeFileAtomic` (host/apply-snapshot-store.js: the apply snapshot, the baseline `last-applied.json`, the page ownership and publish records) and the SDK's workspace storage - every file the bundle writes goes through its
//     `writeTextAtomic` (host/maker-sdk.js has engine/transport/sdk-session.js wrap it with engine/transport/stored-text-scrub.js and redactOutput, which is guardWorkspaceStorage). The three writers clean what they are given as the file gets it (redactFileData): a text as a text; BYTES - every view of an ArrayBuffer: a
//     Buffer, any typed array, a DataView - and a string given with a `hex`, `base64` or `base64url` encoding as the bytes written, a hit masked with as many `*` in a copy. Each call is read on its own: an append is
//     not read together with the file it extends. tests/output-token-writers.test.js lists every other write in the plugin and says why none of them can carry a token.
//   - in the pcf plugin (which carries a copy of this module): its streams and its fatal errors as above (its scripts note their tokens through the same host/dataverse-auth.js), the receipt `pcf-push.js` writes
//     (`pcf-receipt.json`) - its SDK reads open no workspace (`makePcfSdk`); pcf's tests/pcf-push-token.test.js lists every other write of pcf and says why none of them can carry a token.
//   - not covered, by design: a token another process obtained (`pac` has its own) - beyond its SHAPE, below; a piece of a token SHORTER than MIN_TOKEN_PART_LENGTH at the edge of a write or before a cut (it would be taken out of ordinary words - a
//     token written in two pieces leaves the shorter piece when it is under 24 characters; the first one is written before the second exists); a piece from the MIDDLE of a token that neither begins nor ends a needle (a
//     token written in three pieces or more, or cut at both ends); the start of a write read through an escape's letters (it is read on the first reading only: a literal backslash before its first letter leaves that
//     letter); the piece of a token that an escape cut between two writes leaves on its far side when that piece is shorter than 24 characters (the escape stays whole, so its characters count for neither piece); a
//     spelling other than those below (a partial percent-encoding, a numeric entity for every character, base64 of a substring that is not a whole part - or of a part shorter than 24 characters, or of a base64 spelling
//     -, hex, a token spelled backwards - a reader that guessed at them would blank ordinary data); a cut other than util.inspect's, an ellipsis or the end of a text the process writes; inside BYTES only whole needles
//     and the edges of a write are read (no cut, no fold, no escape); a token split between two appends to a file, and the part of a chunk an append that failed part way left in the file (it is of the cleaned chunk, and
//     is not taken back); what a child process writes, a write of the file system the plugin does not list (tests/output-token-writers.test.js), the files listed there as data handed on as it is (the settings a person
//     gave, the package pac is given), and a file the SDK writes other than through `writeTextAtomic`; the cuts and edges of a token searched for literally (one with white space, a backslash or an ESC of its own - no
//     token a service issues); a raw control character other than white space and ESC between two of its characters.
//
// A TOKEN KNOWN BY ITS SHAPE. A token this process never obtained - the one `pac` or the Azure CLI keeps, printed in a diagnostic the plugin passes on - cannot be searched
// for, so what has a token's SHAPE is taken out too (engine/contract/token-shapes.js: a JWT, an Authorization header's credentials, a connection string's secret field,
// a form's secret parameter, a credential in its issuer's own format, a long opaque run after an OAuth name, and in a service's words any value assigned to one - each read by its own grammar), and only from TEXT THE TOOL COMPOSES - never from a maker's artifact:
//   - (A) composed text: stdout and stderr, each write read on its own and passed on at once (guardShapes, below - on from before the first program the plugin starts,
//     host/process-runner.js, and from the first token it notes; JSON stays the same JSON), a result `emitResult` prints (host/dataverse-auth.js composedJson: every string VALUE read before it is serialised; in the
//     tool's own members and diagnostics a member NAMED as a credential masked whatever its value, in the DATA a caller asked for no name read: resultReplacer), the error that ends a process that noted a token, and the
//     diagnostics the tool writes about its own work (composedText, read WHOLE before it is split or cut: pac's and the connection listing's; the build journal, named members and all).
//   - (B) a maker's artifact - a page's source, a solution's or web resource's content, a download, bytes whose hash is reported: written by writeFileSafe,
//     appendFileSafe, writeFileAtomic and the SDK's workspace storage, which take out only the tokens this process OBTAINED, as they always have
//     (redactFileData). A shape rule would rewrite code that merely looks like one (`const password = getSetting();` is a page's source, not a credential), and the
//     maker's bytes must be the bytes the maker wrote. This is a deliberate exception to "every sink": a credential the maker put in their own artifact is theirs.
// The text of a DIAGNOSTIC also carries no query string on a URL it quotes: where the tool composes one from a URL it holds, the query is taken out of the URL first (urlWithoutQuery), and every declared diagnostic field
// of a result - `error`, each entry of `errors` and `warnings`, a fallback's `message` - is read as a backstop for text the tool did not compose (diagnosticsWithoutQueryStrings, withoutQueryStrings); a URL in a RESULT
// is data, and keeps its query. Not covered: a credential the tool itself writes in two separate writes (each write is read on its own, and nothing is held: guardShapes says why); a child process that writes straight to
// the terminal (`stdio: 'inherit'`: the Playwright MCP launcher); the error that ends a process that noted no token, which Node prints itself, unmasked, as it always has; in a write the tool did not compose (a child it
// does not collect, a raw write), a `"..."`-quoted connection-string secret and a JSON member known only by its name (in JSON they are a string's quote and a caller's column: guardShapes); and the developer scripts that are not part of a skill.
//
// A TOKEN AS A TEXT SPELLS IT. A token is looked for as the text spells it, one character at a time: a character is itself, or an escape of it (`\u0073` for `s`, in either case of hex; `\x73`; `\/` for `/`), and between
// two characters of the token there may be a fold - any white space, a line break and its indentation (the obsolete line folding of https://www.rfc-editor.org/rfc/rfc9112#section-5.2, a column a gateway wrapped), spelled as
// it is or as its escape (`\r\n`, `\t`, `\b`), the quote, plus sign and line break `util.inspect` prints between the pieces of a long string (`'abc\r\n' +` newline `' def'`), a terminal colour code (`\u001b[32m`, also
// among the quote, plus sign and line break), or a STRAY backslash. A run of backslashes before an escape is one escape: a body that was JSON inside JSON holds `\\u0073` and `\\r\\n`. Nothing in a text says whether a
// backslash before a letter is an escape or a literal backslash (`\n` is a line break, or a backslash and the first `n` of a signature), so an escape that can be both is read BOTH ways, and a token found either way is
// the token. The span from the token's first character to its last - the folds and escapes inside it included, an escape always whole - becomes `<token>`, and the white space before and after it stays. In JSON text the
// span is always inside one string and never leaves half of an escape, so what was JSON is still JSON (the baseline and the journal are read back by the next run).
//
// OTHER SPELLINGS of a token the process obtained are needles of their own, read the same way (spellingsOf): its base64 and that of each of its parts of 24 characters or more, standard and URL-safe, at each of the three
// byte alignments it can have inside a longer value (a whole `Authorization` header, a body encoded once more, the one part a diagnostic complains about) - the characters made of its own bits, not the ones beside them that
// also hold bits of their neighbours, nor the padding - and its percent-encoded and HTML spellings where they differ from it. Exact spellings of a KNOWN token - nothing in a text is decoded to look inside it.
//
// A TOKEN CUT SHORT. A formatter that cuts a long text keeps its beginning, and the end of what it kept can be the beginning of a token: util.inspect prints at most 10,000 characters of a string and then says how many it
// left out (`'Rejected bearer syntheticHeaderPartNotA'... 9876 more characters`), and a text cut to a length by hand ends with an ellipsis (three ASCII periods, or U+2026). Where a text says it was cut, the run before it that BEGINS a needle - 24
// characters or more of it, read with every rule above - is taken out too, from its first character to its last (cutsHere, takePrefixes).
//
// EDGES. A write is read on its own and nothing is held back for the next one, so a token written in two pieces is two texts, each with a piece of it at one end. A text the process writes (redactOutput: a stream's write,
// a file, a result) loses a run of 24 characters or more at its END that begins a needle, and one at its START that ends a needle (takeLeadingSuffix: on the first reading - an escape there is the character it stands
// for). An escape is never cut by this: a text that ends inside one (`\`, `\u00`, `\x7`) is read up to where it begins, and a guarded stream remembers it - a few characters, not output - so that its next write, which
// begins by finishing it, is read from after it (contract/token-spellings.js readOver) - and
// from its first character too, because the units that finish an escape can be text of their own (`\\` and a token that begins with `n`): what either reading finds is taken out. The escape stays whole where it was written, and the pieces of the token on either side of it go each on its own: JSON written in two
// pieces is JSON together. A text a caller only asks about (redactTokens) is read this way when it asks for `edges` (and `from`).
//
// COST. Every needle (the token, each of its parts of 24 characters or more: needlesOf, and each spelling: spellingsOf) is searched in ONE pass over the characters the text spells, as Knuth-Morris-Pratt does, in lockstep, so
// a text of any size takes time that grows with its size and a near miss of a long needle over and over costs no more than any other text; an escape read the other way starts a reading that is followed next to the pass,
// and at most MAX_READINGS of them per needle are alive at once - a real token keeps one or two - so no text makes the search backtrack or grow faster than the text. A cut is looked at where the pass already is (a quote,
// a dot, an ellipsis, while a needle is being read), and its pieces are the alignments the pass already follows; the start of a text is read for at most the longest needle's length; bytes are read in one pass of the
// same kind, needle by needle in lockstep. A text that would need more is not guessed at: the search fails, and every caller fails closed (tests/output-redaction.test.js and tests/output-token-forms.test.js measure
// all of it). A text that holds no token comes back as the very string, and bytes as the very bytes.
const { inspect, types: { isUint8Array, isArrayBufferView } } = require('node:util');
// What takes the place of a token (TOKEN_MARKER), and the texts of one token that are taken out: the token and each of its parts of MIN_TOKEN_PART_LENGTH characters or more (needlesOf). One list, shared with the scrubber of a service's answers.
const { TOKEN_MARKER, MIN_TOKEN_PART_LENGTH, needlesOf } = require('../../engine/support/token-scrub.js');
const { scrubStoredText } = require('../../engine/transport/stored-text-scrub.js');
// The pure rule - how a text is read for a token (engine/contract/output-redaction.js), what a token is spelled as (engine/contract/token-spellings.js, re-exported by the rule) and how bytes are masked (engine/contract/token-bytes.js).
const { MIN_TOKEN_LENGTH, spellingsOf, prepare, readOver, redactWith, redactTokens, namesCredential, shapeSpans, redactShapes, mayHoldShape, mayHoldInResult, shapeReplacer, resultReading, withoutQueryStrings, requestErrorText } = require('../../engine/contract/output-redaction.js');
const bytesRule = require('../../engine/contract/token-bytes.js');
// Whether this process is the plugin's own command line, `node build-model-app.js` (this plugin's, the process's main module, still loading as this module is first evaluated: read ONCE, as host/command-line-build.js reads
// it). Only there, for a write made AS its own stdout or stderr (shapeLayer: not `write.call(other, chunk)`) and a result serialised by the JSON.stringify found here (ownResult), is a write or a data string that holds no
// word a shape rule needs (mayHoldShape) passed on unread - the same bytes; nothing here is an option. The replacer that does so is made for ONE result, handed to STRINGIFY alone and never to a caller's serialiser, and
// closed when the serialisation returns: one kept past it (a JSON.stringify that hands it on) reads every member as resultReplacer does. With `own` false, ownResult's replacer IS resultReplacer's.
const OWN_BUILD = ((main) => !!main && main.loaded === false && main.filename === __dirname.slice(0, -'host'.length) + 'build-model-app.js')(require.main);
const STRINGIFY = JSON.stringify; const readWhole = new WeakSet(); function readWholeOnce(payload) { if (OWN_BUILD && payload !== null && typeof payload === 'object') readWhole.add(payload); } // for plain data the build command made itself, once: composedJson
function ownResult(diagnostics, own) {
  const { replacer, readsAsData } = resultReading(diagnostics);
  let open = own;
  return { replacer: own ? function readOwnMember(key, value) { return open && typeof value === 'string' && readsAsData(this) && !mayHoldShape(value, 'data') && !namesCredential(key, value) ? value : replacer.call(this, key, value); } : replacer, close() { open = false; } };
}

// The bytes a view covers - a Buffer, a typed array of any element, a DataView - as a Uint8Array over the same memory, or null for anything that is no view: what a stream and a file writer take, and write as its raw bytes
// (redactFileData). Throws for a view other than a Uint8Array whose memory is gone (detached).
function viewBytes(data) {
  if (isUint8Array(data)) return data;
  return isArrayBufferView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
}

// The rule's maskWith answers a masked copy as a plain Uint8Array; every caller here has always been handed a Buffer (a stream's write
// and a file writer take either, but a caller may ask Buffer.isBuffer), so the copy is handed back as a Buffer over the same memory - no second copy. The very bytes, when nothing was masked, are handed back as they came.
function maskWith(prepared, data, edges, from = 0, again = null) {
  const bytes = viewBytes(data);
  if (bytes === null || bytes.length === 0) return data;
  const masked = bytesRule.maskWith(prepared, bytes, edges, from, again);
  return masked === bytes ? data : Buffer.from(masked.buffer, masked.byteOffset, masked.byteLength);
}

// ---- Bytes, for a caller that is not this process's guard --------------------------------------------------------------------------------------------------------------------------

/**
 * `bytes` (any view: viewBytes) with every token in `tokens` masked - each needle and spelling of it, byte for byte, with as many `*` - in a copy; with `edges`, also a needle's beginning of 24 bytes or more at their
 * end and a needle's end at their start (from `from`, as for redactTokens). The very bytes when they hold none, and anything that is not bytes as it is.
 * @template T
 * @param {T} bytes
 * @param {string[]} tokens
 * @param {{ edges?: boolean, from?: number, again?: { at: number, keep: number } | null }} [options]
 * @returns {T | Buffer}
 */
function maskTokenBytes(bytes, tokens, { edges = false, from = 0, again = null } = {}) {
  const prepared = prepare(Array.isArray(tokens) ? tokens : []);
  return prepared === null ? bytes : maskWith(prepared, bytes, edges === true, edges === true ? from : 0, edges === true ? again : null);
}

// ---- The tokens this process obtained -------------------------------------------------------------------------------------------------------------------------------------------------------------

const obtained = new Set();
// Bumped when a token joins, so that what is prepared from the set is made again only then.
let version = 0;
let preparedFor = { version: -1, prepared: null };

/**
 * Notes an access token this process obtained or sent, once, and - the first time - puts the guards on what the process writes (installOutputGuard). Called where a token is read from the Azure CLI and where a client sends
 * one, so a token is known from the moment it exists, and before any text that could repeat it can be written. A value shorter than 16 characters is no access token and is ignored.
 * @param {unknown} token
 */
function noteToken(token) {
  if (typeof token !== 'string' || token.length < MIN_TOKEN_LENGTH || obtained.has(token)) return;
  obtained.add(token);
  version += 1;
  installOutputGuard();
}

/** Every access token this process has obtained, once each, the first obtained first. */
function obtainedTokens() {
  return [...obtained];
}

// What is prepared from the tokens obtained so far, made again only when one has joined.
function preparedNow() {
  if (preparedFor.version !== version) preparedFor = { version, prepared: prepare([...obtained]) };
  return preparedFor.prepared;
}

/**
 * `text` with every token this process has obtained taken out of it, as a whole text the process writes is read (`edges`: a needle's beginning at its end and a needle's end at its start go too - a write, a file, a result).
 * Anything that is not a string - bytes, a number - is returned as it is, and so is a text when no token has been obtained yet. Throws as `redactTokens` does for a text that cannot be checked; every caller then fails
 * closed (the guard on a stream writes a notice instead of the text, a file writer writes nothing and reports the failure).
 * @template T
 * @param {T} text
 * @returns {T}
 */
function redactOutput(text) {
  if (typeof text !== 'string' || obtained.size === 0 || text === '') return text;
  return redactWith(preparedNow(), text, true);
}

// What a file writer is told when the data it was given could not be checked: a fixed sentence, never the data, which may hold the token.
const UNCHECKED_FILE_DATA = 'output-redaction: the data given to a file writer could not be checked for an access token, so it was not written';

/**
 * `data` as a file writer of the plugin writes it (host/safe-fs.js `writeFileSafe` and `appendFileSafe`, host/apply-snapshot-store.js `writeFileAtomic`), with every token this process has obtained taken out - whatever
 * `fs.writeFileSync` and `fs.appendFileSync` take, read as what they write:
 *   - a text, as redactOutput reads it (a whole text: a needle's start at its end and its end at its start go too);
 *   - BYTES - any view of an ArrayBuffer: a Buffer, a Uint8Array, a Uint16Array or any typed array, a DataView, from this realm or another (`util.types.isArrayBufferView`) - read byte for byte, only the bytes the view
 *     covers (`[byteOffset, byteOffset + byteLength)`), and a hit masked with as many `*` in a COPY: the file keeps its length and the caller's memory is not written into. Node writes every such view as its raw bytes
 *     (measured on Node 20 and 22: `writeFileSync` writes a Uint16Array and a DataView byte for byte), so a view is read as those bytes and never through `Buffer.from(view)`, which turns a Uint16Array into one byte an element;
 *   - a string given with `encoding` `hex`, `base64` or `base64url`, which the writer decodes into the bytes it writes: those bytes are read and, on a hit, masked and returned as a Buffer - the writer must then
 *     write it WITHOUT that encoding (it would decode it again).
 * The very `data` when it holds no token, and - before anything is looked at - when no token has been obtained: a process that has none writes what it always wrote, and gets the same errors (a detached view, which
 * Node writes as nothing, included). A view whose bytes cannot be read (detached) or a string that cannot be decoded, when a token has been obtained, is not written: this throws, with a message that does not
 * hold the data, before the writer writes anything - never the data unchecked, and never another text in its place. A raw ArrayBuffer is no view: it is passed on, and Node refuses it (ERR_INVALID_ARG_TYPE).
 * Nothing is carried from one call to the next - two appends of a token's two halves are two writes, read each alone - and nothing is read from the file.
 * @template T
 * @param {T} data
 * @param {{ encoding?: string } | string | null} [opts]
 * @returns {T | Buffer}
 */
function redactFileData(data, opts) {
  if (obtained.size === 0) return data;
  const encoding = opts && typeof opts.encoding === 'string' ? opts.encoding : '';
  if (typeof data === 'string' && BINARY_ENCODINGS.test(encoding)) {
    let decoded;
    try {
      decoded = Buffer.from(data, encoding);
    } catch {
      throw new TypeError(UNCHECKED_FILE_DATA);
    }
    if (decoded.length === 0) return data;
    const masked = maskWith(preparedNow(), decoded, true, 0);
    return masked === decoded ? data : masked;
  }
  if (isArrayBufferView(data)) {
    let raw;
    try {
      raw = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } catch {
      throw new TypeError(UNCHECKED_FILE_DATA);
    }
    if (raw.length === 0) return data;
    const masked = maskWith(preparedNow(), raw, true, 0);
    return masked === raw ? data : masked;
  }
  return redactOutput(data);
}

/**
 * What a guarded stream writes in place of `chunk`: a text as `redactOutput` makes it, and bytes with every token this process has obtained masked (maskTokenBytes, with the edges of the write) - the very bytes when they
 * hold none. `from` and `again`: how an escape the stream's last write ended inside is read (readOver). Anything else is returned as it is.
 * @template T
 * @param {T} chunk
 * @param {{ from?: number, again?: { at: number, keep: number } | null }} [options]
 * @returns {T | Buffer}
 */
function redactWritten(chunk, { from = 0, again = null } = {}) {
  if (obtained.size === 0) return chunk;
  if (typeof chunk === 'string') return chunk === '' ? chunk : redactWith(preparedNow(), chunk, true, from, again);
  return maskWith(preparedNow(), chunk, true, from, again);
}

// ---- The streams, an error that ends the process, and the SDK's workspace --------------------------------------------------------------------------------------------------------------------------

// Put on the function that wraps a stream's `write`, so that a stream is wrapped once however many times it is asked.
const GUARDED = Symbol.for('power-platform-skills.output-redaction.guarded');
// What is written where a text could not be cleaned (the cleaning itself failed): not the text, which may hold the token - a failure here is rare enough to be loud.
const WITHHELD = '[output withheld: it could not be checked for an access token]\n';
// A string given with one of these encodings is not text (`write('6162', 'hex')`): the stream decodes it into the bytes it writes, so those bytes are what is read.
const BINARY_ENCODINGS = /^(?:hex|base64|base64url)$/i;
// Put on the function that wraps a stream's `write` for the shape layer (guardShapes), apart from the token guard's mark.
const SHAPED = Symbol.for('power-platform-skills.output-redaction.shaped');

/**
 * `write`, a stream's own, as a function called `name` that gives it what `read` makes of each chunk: `read(chunk, encoding, over)`, where `over(unitAt, length)` says how the start of the chunk is read (readOver). The escape
 * the last write ended inside is all that is remembered of what was written - a few characters, no output. Without it each write is read on its own, and a JSON `\/` written as `...\` and `/...` lost its `/` to the piece of
 * the token after it: `\<token>`, which is no JSON. A chunk that could not be read writes WITHHELD instead, as text. The callback and what `write` returns are the stream's own.
 */
function writeReading(write, name, read) {
  let open = null;
  // Bumped by every write, so that a write the stream refuses can tell whether a write made inside it (a callback the stream called at once) has moved the memory on since.
  let writes = 0;
  const guarded = function (chunk, ...rest) {
    const before = open;
    let next = null;
    let given;
    let args = rest;
    try {
      given = read.call(this, chunk, rest[0], (unitAt, length) => {
        const over = readOver(open, unitAt, length);
        next = over.open;
        return over;
      });
      open = next;
    } catch {
      open = null;
      given = WITHHELD;
      args = rest.filter((arg) => typeof arg === 'function');
    }
    // The memory is this write's before the stream takes it, so that a callback the stream calls at once, and writes from, reads on from it. A write the stream REFUSES - it throws (an encoding it does not know, a
    // chunk that is no text and no bytes, a stream already ended) - wrote nothing, so the memory goes back to what the last written one left, unless a write made inside it has moved it on; the error is the
    // stream's own. A write that returns false was taken (the stream asks the writer to wait): its memory stands. A refused write also takes back its own count: a write made inside another one that the
    // stream refuses as well wrote nothing either, and its count left behind would read, to the outer write, as a write the stream took - the outer one would then keep a memory nothing was written with.
    writes += 1;
    const mine = writes;
    try {
      return write.call(this, given, ...args);
    } catch (error) {
      if (writes === mine) {
        open = before;
        writes = mine - 1;
      }
      throw error;
    }
  };
  return Object.defineProperty(guarded, 'name', { value: name });
}

// The bytes a chunk given to a stream stands for - a view, or a string in a binary encoding (decoded as the stream would decode it) - or null for any other chunk.
function chunkBytes(chunk, encoding) {
  if (typeof chunk === 'string') return typeof encoding === 'string' && BINARY_ENCODINGS.test(encoding) ? Buffer.from(chunk, encoding) : null;
  return viewBytes(chunk);
}

// Where a shape is in BYTES: in the UTF-8 text they spell, read as that text is (a no-break space ends a value in both). Bytes that are not whole UTF-8 (a write
// that ends inside a character) are read as latin1 (every shape is ASCII), and a value that ends inside a character takes the rest of it (`\u00e0` is 0xC3 0xA0; 0xA0 is a
// no-break space to latin1), so the masked bytes stay UTF-8. `whole` false (shapeLayer) skips a text that holds no word a `stream` rule needs (mayHoldShape).
function byteSpans(given, whole, from, form) {
  const spansOf = (text) => (whole || mayHoldShape(text, 'stream') ? shapeSpans(text, form, from) : []);
  const bytes = Buffer.from(given.buffer, given.byteOffset, given.byteLength);
  const text = bytes.toString('utf8');
  if (Buffer.from(text).equals(bytes)) return spansOf(text).map((span) => span.map((at) => Buffer.byteLength(text.slice(0, at))));
  return spansOf(bytes.toString('latin1')).map(([from, to]) => {
    while (to < bytes.length && (bytes[to] & 0xc0) === 0x80) to += 1;
    return [from, to];
  });
}

/**
 * Makes `stream.write` take a token's SHAPE out of each write, READ ON ITS OWN. Nothing is held: every write is handed to the stream's own `write` before this returns, at the same moment and in the same order as without
 * this layer, with the stream's own callback and answer - a prompt with no line break (`Password: `) is on the terminal at once, and stderr never overtakes stdout. A write that holds no shape is passed on as the very
 * chunk. A text is read as text (`<token>` takes a shape's place); bytes - any view, a string in a binary encoding (chunkBytes) - as byteSpans reads them, a shape's bytes masked with as many `*` in a copy, so the
 * length stays. A write that could not be read writes WITHHELD instead. Each write is read by the grammar's `stream` form (engine/contract/token-shapes.js): it may be serialised JSON, and that form reads no member by
 * its NAME (a column a query aliased `sig` is the caller's) and never reaches across a string's quote or into an escape, so JSON stays the same JSON, with the same members (`{"message":"Server=S;Password=","ok":true}`
 * holds no quoted password). What the tool composes was read whole, value by value, before it was serialised. NOT COVERED, by design: a shape split between two writes (`write('Authorization: Bearer ')`, then
 * `write(value)`) is two texts, neither of which is a shape. Holding the end of a write would close that gap, but it delays what a person must see (a prompt), lets one stream overtake the other on a terminal they share,
 * and cannot be bounded - a regression that outweighs the gap. Text the tool composes is cleaned whole BEFORE it is written (composedText, composedJson), and a child's output the process runner collects before it is
 * passed on; what remains is a credential the tool itself writes in two writes, and a child that writes straight to the terminal (`stdio: 'inherit'`). Returns false for a stream that already has the layer or has no
 * `write`.
 * @param {{ write: Function }} stream
 * @returns {boolean}
 */
function guardShapes(stream) { return shapeLayer(stream, false); }
// `form`: `log` for stderr, where every write is a diagnostic - the tool's, a service's or a child's words - so a value one assigns to a credential's name goes too, also where a script prints an error's message itself.
function shapeLayer(stream, own, form = 'stream') {
  if (!stream || typeof stream.write !== 'function' || stream.write[SHAPED]) return false;
  const guarded = writeReading(stream.write, 'writeWithoutShapes', function withoutShapes(chunk, encoding, over) {
    const whole = !own || this !== stream;
    const bytes = chunkBytes(chunk, encoding);
    if (bytes !== null) {
      const spans = byteSpans(bytes, whole, over((i) => bytes[i], bytes.length).from, form);
      if (spans.length === 0) return chunk;
      const masked = Buffer.from(bytes);
      for (const [from, to] of spans) masked.fill(0x2a, from, to);
      return masked;
    }
    if (typeof chunk !== 'string') return chunk;
    const { from } = over((i) => chunk.charCodeAt(i), chunk.length);
    return !whole && !mayHoldShape(chunk, 'stream') ? chunk : redactShapes(chunk, form, from);
  });
  guarded[SHAPED] = true;
  stream.write = guarded;
  return true;
}

/**
 * Makes `stream.write` take the tokens out of everything it is given. The wrapper is the stream's own `write` property, put where the original was: whatever replaces it later replaces it whole, and a caller that wraps it
 * (`const write = stream.write; stream.write = ...`) wraps it with the guard inside. A text is given to `redact`; so are bytes - those any view covers, and the bytes a string in a binary encoding stands for (decoded as
 * the stream would decode it) - and where `redact` hands back other bytes, those are written in their place, with the same encoding argument (a stream ignores it for bytes): never a text made of bytes and turned back.
 * The callback and what `write` returns are the stream's own. A write that ends inside an escape is remembered (a few characters), and the next write is read from after the units that finish it and from its
 * start (readOver), with `{ from, again }` given to `redact`. Returns false for a stream that is already guarded or has no `write`.
 * @param {{ write: Function }} stream
 * @param {(chunk: string | Uint8Array, options: { from: number, again: { at: number, keep: number } | null }) => (string | Uint8Array)} [redact]
 * @returns {boolean}
 */
function guardStream(stream, redact = redactWritten) {
  if (!stream || typeof stream.write !== 'function' || stream.write[GUARDED]) return false;
  const guarded = writeReading(stream.write, 'writeWithoutTokens', (chunk, encoding, over) => {
    const bytes = chunkBytes(chunk, encoding);
    if (bytes === null && typeof chunk !== 'string') return chunk;
    const units = bytes === null ? chunk : bytes;
    const { from, again } = over(bytes === null ? (i) => chunk.charCodeAt(i) : (i) => bytes[i], units.length);
    const given = redact(units, { from, again });
    return given === units ? chunk : given;
  });
  guarded[GUARDED] = true;
  stream.write = guarded;
  return true;
}

/**
 * Makes the writes to each of `streams` blocking from here on: a `write` returns when the stream has taken the whole text. For the last writes of a process - the ones a `process.exit` follows at once (`emitResult` in
 * host/dataverse-auth.js, the printer of an error that ends the process below, a script's own result printer). Nothing else about the stream changes: the text still goes through its `write`, the guard above included.
 * Each plugin's tests keep a tripwire on this (tests/exit-writes-inventory.test.js in model-apps, tests/pcf-exit-writes-inventory.test.js in pcf): a syntactic scan of the source that fails on a new exit that has
 * no such call before it and is not listed with the bound that makes it safe, and on a call that comes after a write in its own block or leaves out a stream written before the exit. It reads the source, not what
 * runs: the tests that record the order of a process's own calls (tests/printers-whole-before-exit.test.js with helpers/write-order-preload.js) are what show that a printer makes its stream blocking before it writes.
 *
 * WHY. Node writes to a pipe asynchronously on Linux and macOS, and synchronously on Windows (https://nodejs.org/api/process.html#a-note-on-process-io). What the pipe does not take at once - more than its buffer holds,
 * 64 KiB on Linux - is queued, and `process.exit` ends the process without waiting for the queue (https://nodejs.org/api/process.html#processexitcode). An agent reads a script's result through a pipe, so a large
 * result reached it cut short: on the Linux and macOS CI jobs the 3.5 MB result of tests/output-token-boundary.test.js ended mid-string (for example "Unterminated string in JSON at position 146176").
 * A blocking handle is what Node itself gives a terminal (`tty.WriteStream` calls `setBlocking(true)`) and, on Windows, a pipe on stdout or stderr (`net.Socket`: "Make stdout and stderr blocking on Windows"); libuv then
 * completes every write synchronously (uv_stream_set_blocking: https://docs.libuv.org/en/v1.x/stream.html). tests/result-whole-before-exit.test.js gives a script the kind of pipe Linux and macOS give it, on every
 * platform: without this, a 3.5 MB result arrived in part on Windows too; with it, whole.
 *
 * SAFE because it is done at the end: the process exits right after, so no other work waits behind a blocking write. A reader that is reading takes the text; one that has stopped reading now holds the script at its last
 * write - as a pipe on Windows always has - instead of receiving a result cut short. A hook is no exception: a host that read a hook's output only after the hook had exited would now wait until its own time limit
 * for the hook ends it, where it used to read a message cut short; a reader that closes its end does not hold it: the write fails at once (EPIPE).
 * On POSIX the flag belongs to the pipe's open file description, which every process holding that end shares, and Node puts it back as
 * it found it when the process exits (ResetStdio, src/node.cc). A write queued BEFORE this call (only when the reader has left more than a pipe's buffer unread, with no turn of the event loop since) stays queued, and the
 * writes after it wait behind it in the stream's own buffer: Node has no synchronous flush of a queued write. That is why this is called before the last writes, not just before `process.exit`.
 *
 * A stream with no such handle - a file (written synchronously already), a worker's stdout, a test's stand-in - is left as it is, and so is a handle that answers with an error code (a terminal on Windows answers EINVAL:
 * libuv blocks only a pipe there). Never throws: the text is written either way.
 * @param {...?{ _handle?: ?{ setBlocking?: Function } }} streams
 */
function makeWritesBlocking(...streams) {
  for (const stream of streams) {
    try {
      const handle = stream && stream._handle;
      if (handle && typeof handle.setBlocking === 'function') handle.setBlocking(true);
    } catch {
      // A handle that throws (a closed or foreign one): the text goes out as it always did.
    }
  }
}

// Node prints an error that ends the process (an exception nothing caught, a promise rejected and never handled) from its own code, and not through `process.stderr.write`, so the wrapper on the stream does not see it
// (measured on Node 20 and 22: a replaced `write` is never called). With a listener the default - print, exit with status 1 - is replaced by this one, which prints the same error, cleaned, and exits with the same status.
// Only when nothing else handles the error: a test runner has its own listener, and a host that added one after this one has taken the decision over. `breakLength: Infinity` keeps `inspect` from cutting a long string
// into pieces joined with `+`, which is the one thing that could make a cleaned text differ from the text a person reads. The write is made blocking first (makeWritesBlocking): this handler exits right after it, so a
// long error (an answer the SDK quoted into it) would otherwise reach a pipe on Linux and macOS cut short.
function guardFatalErrors() {
  if (process.listenerCount('uncaughtException') > 0) return false;
  process.on('uncaughtException', function fatalWithoutTokens(error, origin) {
    if (process.listenerCount('uncaughtException') > 1) return;
    let text;
    try {
      text = inspect(error, { breakLength: Infinity, depth: 10 });
    } catch {
      text = 'an error that could not be printed';
    }
    try {
      // Inside the try, with the write: reading `process.stderr` can itself throw (a host that replaced it with an accessor that does), and the
      // process must still end with status 1, as an error nothing caught always does - a throw out of this handler would end it with 7 instead ("Internal Exception Handler Run-Time Failure": https://nodejs.org/api/process.html#exit-codes).
      makeWritesBlocking(process.stderr);
      process.stderr.write(`${composedText(`${origin === 'unhandledRejection' ? 'Uncaught (in promise) ' : 'Uncaught '}${text}`)}\n`);
    } catch {
      // The stream is gone: there is nobody to tell.
    }
    process.exit(1);
  });
  return true;
}

let streamsGuarded = false;
/**
 * Puts the stream guards on this process: on stdout and on stderr the shape layer (guardShapes) and the token guard around it (guardStream), so a write is read for the tokens obtained, then for shapes - each write on
 * its own, passed on at once. Called as a command reads its arguments (guardCommand), by host/process-runner.js before the first program the plugin starts (pac and the Azure CLI keep tokens of their own, and print what they may be in), and by installOutputGuard. NOT
 * the error that ends the process: Node prints that itself, with the line of source it quotes, and a process that noted no token prints it as it always has. Harmless to call again; never throws.
 */
function installStreamGuard() {
  if (streamsGuarded) return;
  streamsGuarded = true;
  for (const attempt of [() => shapeLayer(process.stdout, OWN_BUILD), () => shapeLayer(process.stderr, OWN_BUILD, 'log'), () => guardStream(process.stdout), () => guardStream(process.stderr)]) {
    try {
      attempt();
    } catch {
      // A host with no usable stream: the rest is still guarded.
    }
  }
}
function guardCommand(scripts = __dirname.slice(0, -'host'.length), main = require.main && require.main.filename) { if (!guardCommand.declined && typeof main === 'string' && main.startsWith(scripts) && !/[\\/]/.test(main.slice(scripts.length))) installStreamGuard(); } // as a command reads its arguments (host/dataverse-auth.js parseArgs): a usage error, an unreadable file and a preview are printed with no program started and no token obtained; a host or a test that calls parseArgs keeps its streams as they are, and so does a command that reads its own output (`declined`: pcf-push.js)
let installed = false;
/**
 * Puts the guards on this process: stdout, stderr (installStreamGuard) and the error that ends the process (guardFatalErrors). Called by `noteToken` the first time
 * a token is noted - not at load, so that a process that never has a token is untouched - and harmless to call again. It never throws: a token has already been obtained, and failing here would fail the read that obtained it.
 */
function installOutputGuard() {
  if (installed) return;
  installed = true;
  for (const attempt of [installStreamGuard, guardFatalErrors]) {
    try {
      attempt();
    } catch {
      // A host with no usable stream: the rest is still guarded.
    }
  }
}

// ---- A token known by its shape: the text the tool composes ----------------------------------------------------------------------------------------------------------------------------------------

// A JSON.stringify replacer for a record that is all the tool's own account of its work (pcf's push receipt): each string VALUE read for shapes, and a member named
// as a credential masked whatever its value (shapeReplacer), before it is serialised. A RESULT, which also holds data a caller asked for, is read by composedJson.
const composedValue = shapeReplacer;

// The fields of a result that are DIAGNOSTICS - a sentence about what failed or was skipped - as every script and the engine print them:
//   { "ok": false, "error": "HTTP 404 from https://.../appmodules?$select=name: not found" } error: a string { "ok": false, "error": { "code": "OPERATION_FAILED", "message": "..." } } error: an object with a message {
//   "errors": [{ "step": "pages", "message": "..." }, "..."], "warnings": ["...", { "message": "..." }] } each entry: a string or an object with a message { "fallback": { "code": "...", "message": "..." },
//   "connectionsFallback": { "code": "...", "message": "..." } }
// Everything else in a result is data (a URL there keeps its query: `main.aspx?appid=...` is what the maker opens).
const DIAGNOSTIC_LISTS = ['errors', 'warnings'];
const DIAGNOSTIC_NOTES = ['error', 'fallback', 'connectionsFallback'];
const isPlainObject = (value) => value !== null && typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

// A diagnostic without the query of a URL it quotes: a string, or a plain object's `message` (an Error is left as it is: JSON prints none of its message).
function diagnosticWithoutQuery(entry) {
  if (typeof entry === 'string') return withoutQueryStrings(entry);
  if (!isPlainObject(entry) || typeof entry.message !== 'string') return entry;
  const message = withoutQueryStrings(entry.message);
  return message === entry.message ? entry : { ...entry, message };
}

/**
 * `payload` with every declared diagnostic field (above) read for the query string of a URL it quotes (withoutQueryStrings) - the backstop for a diagnostic the tool
 * did not compose (the SDK's `HTTP 404 from <url>: ...`); the rest of the payload as it is. The very payload when nothing changed; anything that is not a plain object as it is.
 * @template T
 * @param {T} payload
 * @returns {T}
 */
function diagnosticsWithoutQueryStrings(payload) {
  if (!isPlainObject(payload)) return payload;
  let out = payload;
  const put = (key, value) => {
    if (value === payload[key]) return;
    if (out === payload) out = { ...payload };
    out[key] = value;
  };
  for (const key of DIAGNOSTIC_NOTES) if (key in payload) put(key, diagnosticWithoutQuery(payload[key]));
  for (const key of DIAGNOSTIC_LISTS) {
    const list = payload[key];
    if (!Array.isArray(list)) continue;
    const read = list.map(diagnosticWithoutQuery);
    if (read.some((entry, i) => entry !== list[i])) put(key, read);
  }
  return out;
}

/**
 * A result as the tool prints it: its diagnostics without the query of a URL they quote (diagnosticsWithoutQueryStrings), each string VALUE read for a token's shape BEFORE it is serialised (in the serialised text a line
 * break before `Bearer` is `\n`), a credential's NAME read only in the tool's own members and diagnostics (resultReplacer), and the tokens this process obtained taken out of the serialised text (redactOutput). A payload
 * given to readWholeOnce is serialised first, and that text read whole (mayHoldInResult): the text that was read is printed, or, where anything in it could need masking, dropped and the payload read string by string.
 * @param {*} payload
 * @param {(value: *, replacer: Function) => string} [serialise] JSON.stringify's signature
 * @returns {string}
 */
function composedJson(payload, serialise = JSON.stringify) {
  const value = diagnosticsWithoutQueryStrings(payload), json = readWhole.delete(payload) && serialise === STRINGIFY ? STRINGIFY(value) : null; if (json !== null && !mayHoldInResult(json)) return redactOutput(json);
  const reading = ownResult([...DIAGNOSTIC_NOTES, ...DIAGNOSTIC_LISTS], OWN_BUILD && serialise === STRINGIFY);
  try { return redactOutput(serialise(value, reading.replacer)); } finally { reading.close(); }
}

/**
 * A diagnostic the tool composes from another program's or a service's words (pac's, az's, an error's message), cleaned in this order: the tokens this process obtained, read in the ORIGINAL text (a known value is found
 * only where it is whole - taking a URL's query out first would leave a token that was in it as a piece the search no longer sees); then the query of every URL it quotes; then every token shape, and a value it assigns to a credential's name (`client_secret=hunter2`: the form `words`). Applied to the WHOLE
 * text, before it is split into lines or cut: a shape cut in half is no longer a shape. A caller that knows secret values of its own (a redaction it was given) applies it before this.
 * @param {*} text
 * @returns {string}
 */
function composedText(text) {
  return redactShapes(withoutQueryStrings(redactOutput(String(text))), 'words');
}

function writeWarning(message, { flush = false } = {}) {
  const text = `WARNING: ${composedText(message)}\n`;
  // A create can be killed as soon as it sends. Wait for this pipe write (and earlier queued writes), not merely for write() to accept it.
  if (flush) return new Promise((resolve) => process.stderr.write(text, () => resolve()));
  return process.stderr.write(text);
}

/**
 * `storage` (an SDK WorkspaceStorage) with the tokens taken out of every text it is asked to write: engine/transport/stored-text-scrub.js,
 * with this process's `redactOutput` as the default scrub. See that module for why the wrapper is a Proxy over an empty child of the storage.
 * @template T
 * @param {T} storage
 * @param {(text: string) => string} [redact]
 * @returns {T}
 */
function guardWorkspaceStorage(storage, redact = redactOutput) {
  return scrubStoredText(storage, redact);
}

module.exports = {
  TOKEN_MARKER,
  needlesOf,
  spellingsOf,
  noteToken,
  obtainedTokens,
  redactTokens,
  maskTokenBytes,
  redactOutput,
  composedValue,
  redactShapes,
  withoutQueryStrings,
  requestErrorText,
  diagnosticsWithoutQueryStrings,
  readWholeOnce, composedJson,
  composedText,
  writeWarning,
  guardShapes,
  installStreamGuard, guardCommand,
  redactFileData,
  guardStream,
  makeWritesBlocking,
  guardFatalErrors,
  installOutputGuard,
  guardWorkspaceStorage,
};
