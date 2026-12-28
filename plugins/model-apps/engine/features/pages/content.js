'use strict';
// A page's content as a page write takes it - the source as text, the table list, the bindings - normalized as the write normalizes it, and hashed as ONE value
// (contentFingerprint); and the error every page write raises (genpageError). Moved out of host/genpage-sdk.js unchanged, so that a caller that prepares a page
// without deploying it (engine/features/pages/prepare-genpage.js) hashes it exactly as create and update do, and without the file system genpage-sdk.js needs for its workspace:
// this module requires nothing but the engine's UTF-8 decoder, its byte views and SHA-256, and the SHA-256 only when no hash is handed in.
//
// No Node API is needed on the path a host with none takes (engine/pages: a bare V8 isolate): the bytes of a source are decoded by the engine's UTF-8 decoder, the
// same function TextDecoder's fatal mode is, and the SHA-256 is the engine's (engine/support/sha256.js, byte for byte the function engine/support/hash.js was with Node's crypto),
// required only where a caller hands none to contentFingerprint (`hash`).
const { decodeUtf8Fatal } = require('../../pages/utf8.js');
const { bytesView } = require('../../support/bytes.js');

const defaultSha256 = (text) => require('../../support/sha256.js').sha256Hex(text);

// An error that must never be answered by trying again. The build re-runs a whole phase when a failure looks transient (isTransientHalt in build-model-app.js, by the rule of host/retry-policy.js), and an error that says
// `transient: false` - on itself or anywhere along its causes - is never run again, whatever its text quotes (the page's name is the maker's: "SQL Timeouts", "Concurrent Deletes"). So every error a page write raises says
// so. A write that failed for a known reason would only fail again, and one whose outcome is not
// known must not be sent by a re-run that does not know it: a create would mint a second page beside the first one if it landed,
// and an update could record its turn twice. The one write that is NOT final is a throttle that outlasted every wait (throttledError): nothing was written, and the service's load is not the maker's to fix.
function genpageError(message, props = {}) {
  const { cause, ...rest } = props;
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { transient: false }, rest);
}

// The page's source as TEXT - the one place bytes become text, and it runs ONCE. The caller that reads a file calls this on the bytes it
// read, and then every check (the Griffel gate, the PAGEREF resolution), every hash and the write itself use that text unchanged:
// text is never normalized again, so what was checked and hashed is what the SDK stores, whatever the file started with.
//   - bytes (a Uint8Array): one leading UTF-8 byte order mark is dropped (the maker stores none; pac's download wrote one, so a file
//     saved from a download has it), and bytes that are not valid UTF-8 are refused - the SDK writes a page's rows in one atomic
//     change set, whose body is UTF-8 text, and a decode that replaced a bad byte would send a page nobody checked. Anything else is
//     kept as it is, line endings included (pac appended a CRLF; the SDK adds nothing).
//   - text (a string): already canonical - returned exactly as given. A second BOM at its start is page content, not an encoding
//     marker, and the BOM-strip that ran on its bytes must not run again on it: a file that starts with two of them would lose both.
// create() and update() take either, through this function, so a caller that hands them the bytes is normalized once there instead.
// `decodeFatal`, optional, is a host's fatal UTF-8 decoder (the writer's optional `utf8` port, engine/ports/writer.js: on Node
// TextDecoder's fatal mode, one native call where the engine's decoder builds the text in JavaScript). It stands in only where it
// answers what the engine's answers (hash-engine-parity.test.js, "the encoding share"): it is handed the bytes as bytes.js reads them,
// after the same refusal of a view that is not bytes or is detached (decodeUtf8Fatal makes that read first, with the same words); a
// text it answers is the text; anything else - null, a throw, a value that is not a string - is settled by the engine's decoder, so
// every refusal and its error is the engine's own, as before.
// (A default, so the function's length stays 1: scripts/host/genpage-sdk.js exports it, and its shape is pinned - old-path-esm-exports.test.js.)
function sourceText(source, decodeFatal = undefined) {
  if (typeof source === 'string') {
    // A string with a lone surrogate cannot be encoded as UTF-8 without replacing it.
    if (typeof source.isWellFormed === 'function' && !source.isWellFormed()) {
      throw genpageError('the page source is not valid text (it holds an unpaired surrogate), so it cannot be stored as UTF-8', { code: 'GENPAGE_SOURCE_NOT_UTF8' });
    }
    return source;
  }
  if (source instanceof Uint8Array) {
    // A refused sequence is not replaced with U+FFFD; one leading BOM is dropped - TextDecoder('utf-8', { fatal: true })'s behaviour, without needing the global
    // (engine/pages/utf8.js).
    const text = typeof decodeFatal === 'function' ? decodedBy(decodeFatal, source) : decodeUtf8Fatal(source);
    if (text === null) {
      throw genpageError('the page source is not valid UTF-8 \u2014 a page is stored as UTF-8 text, and sending it with bytes replaced would deploy something other than what was checked. Save the file as UTF-8 and run it again.', { code: 'GENPAGE_SOURCE_NOT_UTF8' });
    }
    return text;
  }
  throw genpageError('the page source must be text or the bytes of a file', { code: 'GENPAGE_SOURCE_INVALID' });
}

function decodedBy(decodeFatal, source) {
  const { view } = bytesView(source, 'the bytes to decode');
  let text;
  try {
    text = decodeFatal(view);
  } catch {
    text = undefined;
  }
  return typeof text === 'string' ? text : decodeUtf8Fatal(view);
}

// A provenance value the caller SUPPLIED but left blank. `undefined`/`null` mean "not supplied", and a default then applies
// legitimately. A present-but-blank value is different: the caller asked for THAT text, so substituting generated provenance
// deploys words nobody wrote. Whitespace-, newline- and BOM-only files are the realistic ways an empty value arrives.
function suppliedButBlank(value) {
  return value !== undefined && value !== null && !String(value).trim();
}

// A table list as the SDK wants it: an array of logical names. A caller may hand the CSV it was typed as (`account,contact`); names
// are trimmed and lower-cased - a logical name is always lower case, and the SDK looks the table up by it.
function dataSourcesOf(value) {
  if (value === undefined || value === null) return undefined;
  // A blank CSV is "not given", the way a flag the caller did not pass is; an explicit empty ARRAY is the instruction to clear.
  if (typeof value === 'string' && !value.trim()) return undefined;
  const list = Array.isArray(value) ? value : String(value).split(',');
  return list.map((item) => String(item).trim().toLowerCase()).filter(Boolean);
}

// `config.json` carries a binding as a bare JSON array (what the maker portal and pac both write); anything else would be merged into
// the existing value by an element update rather than replace it, so it is refused.
function bindingOf(value, label) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw genpageError(`${label} must be a JSON array`, { code: 'GENPAGE_BINDING_INVALID' });
  return value;
}

// The content a caller asks a page to hold, as ONE hash: the fields planEdits compares - the source, and the name, data sources, model and bindings the caller gave - after the same
// normalization the write uses, so the same content hashes the same whether `create` or `update` was given it. A field left `undefined` is the page's own and is not part of it. The
// caller that keeps this hash with a publish it saw take effect (the build does, in its workspace: host/page-publish-records.js) hands it back as `publishedFingerprint`, and an update
// that finds the page already holding this content publishes it only if that hash is not the content's. The prefix is the definition's version: a later definition makes every earlier
// hash unequal, and an unequal hash costs one publish, nothing worse. `hash`: the SHA-256 (text -> lower-case hex) to name it with - a host's own where it has no Node
// crypto (engine/support/sha256.js, loaded in that host's realm); the engine's otherwise, the same function.
function contentFingerprint(fields, hash = defaultSha256) {
  const content = {};
  for (const key of ['source', 'name', 'dataSources', 'model', 'connectorBindings', 'actionBindings']) if (fields[key] !== undefined) content[key] = fields[key];
  return hash(`genpage-content/1\n${JSON.stringify(content)}`);
}

// The content fields of a page as `update` takes them from its arguments, normalized as the write normalizes them, so what is compared, hashed and checked afterwards is what is written. A field the caller leaves
// out (`undefined`) is the page's own. `publishedDiffers` takes its arguments through this too, so the `fingerprint` it answers is the one `update` answers for the same arguments.
function contentFieldsOf(args) {
  return {
    source: sourceText(args.source),
    name: args.name === undefined || args.name === null || !String(args.name).trim() ? undefined : String(args.name),
    dataSources: dataSourcesOf(args.dataSources),
    model: args.model ? String(args.model) : undefined,
    connectorBindings: bindingOf(args.connectorBindings, 'connectorBindings'),
    actionBindings: bindingOf(args.actionBindings, 'actionBindings'),
  };
}

// The content of the page a `create` given `args` makes, with what it fills in: the default name, and no table.
function createdFieldsOf(args) {
  return {
    source: sourceText(args.source),
    name: args.name === undefined || args.name === null || !String(args.name).trim() ? 'Generative page' : String(args.name),
    dataSources: dataSourcesOf(args.dataSources) || [],
    model: args.model ? String(args.model) : undefined,
    connectorBindings: args.connectorBindings,
    actionBindings: args.actionBindings,
  };
}
const { isPlainJson } = require('../../contract/page-content.js');

module.exports = { genpageError, sourceText, suppliedButBlank, dataSourcesOf, bindingOf, contentFingerprint, contentFieldsOf, createdFieldsOf, isPlainJson };
