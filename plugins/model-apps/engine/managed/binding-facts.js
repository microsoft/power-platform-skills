'use strict';
// The facts a managed build reads off its binding store's records, with no host API: the classification of a persisted group
// (classifyPersisted), the proofs an attempt's own record gives (attemptProvenUnsent, resumableCreate, rootCreateAcknowledged,
// dashboardCreateAcknowledged, dashboardCreateResumable), the typed approval and remedy of a publication that is withheld
// (publicationRiskApproval, publicationRemedy, blockedPublication), the declaration rule (declarationChecker, validateDeclaration)
// and the completion estimate (checkCompletionBytes), with the codes and closed vocabularies they share with the store.
//
// The store's rules are engine/managed/managed-bindings.js, which takes these from here and hands every one of them on unchanged (as
// does its library binding, scripts/host/managed-bindings.js), so a caller of any path gets the same object; the file, its lease and its
// atomic writes are the host's file store (the writer's `stores.managedBindings`, scripts/host/node/managed-bindings-store.js). Every function here reads only what it is handed and writes nothing.
//
// The one thing a check here needs from the host is its output redaction, which knows the tokens the process obtained: it is
// handed in as a function (declarationChecker). A declaration's size is counted in UTF-8 bytes by engine/support/utf8.js, the same
// count as Buffer.byteLength(text, 'utf8') (a lone surrogate counts the three bytes of U+FFFD); the text counted is canonical JSON,
// which escapes a lone surrogate, so none reaches the count.
const { canonicalJson } = require('../contract/declared-reconcile.js');
const { utf8ByteLength } = require('../support/utf8.js');

// What each pending attempt keeps reserved, from its prepareAttempt until its commit or retirement removes it, for the
// writes from its send on (the expected proof, the counted dispatches, noteSaved, its workflow effects, and the commit
// that adds the feature's consumer state). The store's shared reserve (PREPARE_RESERVE_BYTES, engine/managed/managed-bindings.js)
// is free space at the moment of a check, so several attempts
// admitted against an almost full file could all rely on the same bytes and, once sent, not all complete. A
// reservation is per attempt instead: it is stored on the attempt (`completionReserve: { bytes, used }`), every
// admission (prepareAttempt, markPublishDispatch) must leave the shared reserve free beyond EVERY pending attempt's
// unused reservation, the attempt's own writes from markSending on spend its own reservation first,
// and no growing write may take the file into the bytes other attempts still hold. Commit and retirement release only
// the attempt they remove. An attempt with no reservation (prepared by an older build) or one smaller than its plan now
// asks for acquires or enlarges it at markSending, the write before any new send, as an admission like the ones above;
// one recovered read-only (never sent again) needs none. Its size: the feature's `completionBytes`, never less than COMPLETION_BASE_BYTES plus one
// copy of its declaration as a feature's consumer state keeps it (a process flow's `declaration.flow`, a rule's
// `declaration.rule`).
const COMPLETION_BASE_BYTES = 256 * (1 << 10);

// The largest reservation one attempt may hold, a quarter of the file. The compact cap on a declaration
// (DECLARATION_MAX_BYTES) does NOT bound its indented copy: the file is written with two spaces per level, so a deeply
// nested declaration within the cap can take many times its compact size (800 KB of nested arrays indents to about
// 16 MB). Each family's largest supported declaration needs well under this (the declaration budget tests); an attempt
// whose own minimum exceeds it is refused before it is prepared or sent (completionReserveFor), never reserved short.
const COMPLETION_MAX_BYTES = 8 * (1 << 20);

// A feature's estimate of what its completion adds to the store (`completionBytes`): absent, or a whole number up to
// COMPLETION_MAX_BYTES. A malformed one is refused, never skipped: an estimate the store ignored would leave the
// attempt the default reservation the feature said was too small. Shared by prepareAttempt, markSending and the wrapper
// (runManagedFeature checks every plan with it before anything is prepared, replaced or sent).
function checkCompletionBytes(completionBytes, where = 'completionBytes') {
  if (completionBytes === undefined) return undefined;
  if (!Number.isSafeInteger(completionBytes) || completionBytes < 0 || completionBytes > COMPLETION_MAX_BYTES) {
    throw storeError(CODES.notSettled, `${where} is the bytes the attempt's completion may add, a whole number up to ${COMPLETION_MAX_BYTES}`);
  }
  return completionBytes;
}

const CODES = Object.freeze({
  unreadable: 'managed-binding-store-unreadable',
  groupInvalid: 'managed-binding-group-invalid',
  busy: 'managed-binding-store-busy',
  conflict: 'managed-binding-generation-conflict',
  pending: 'managed-settlement-pending',
  writeFailed: 'managed-binding-write-failed',
  notSettled: 'managed-not-settled',
  completion: 'create-completion-required',
  // A root whose create no answer acknowledged, offered for a group not yet committed, without the feature's typed
  // adoption approval: a fresh read that proves the content shows what the row is, not that the maker agreed to
  // manage it.
  adoptionRequired: 'managed-adoption-required',
  // A new generation offered over a group whose publish may have been sent and is not proved live: committing it would
  // let a later read of the OLD dispatch's layer settle the NEW generation's debt. Confirm that dispatch first.
  publicationUncertain: 'managed-publication-unconfirmed',
  // A declaration offered with an attempt that the store will not keep (see validateDeclaration): refused before
  // anything is written, so before anything is sent.
  declarationRefused: 'managed-declaration-refused',
  // A write that would take the file past MAX_BYTES, a new obligation (prepareAttempt, markPublishDispatch, or a
  // markSending that acquires or enlarges a reservation) that would not leave PREPARE_RESERVE_BYTES free beyond every
  // pending attempt's reservation, a declaration whose own minimum reservation exceeds COMPLETION_MAX_BYTES, or a
  // growing write that would take bytes another attempt still holds: nothing is written. A refused new obligation was
  // never sent. After a send, an attempt whose writes stay within its
  // own reservation is never refused this way; one whose completion grows past it (a consumer state larger than its
  // `completionBytes`) may be, once the unreserved bytes are gone. Remedy: keep fewer or smaller declared groups in one
  // app and solution, or settle the pending ones first.
  storeFull: 'managed-binding-store-full',
  // A configuration request that its attempt's row protocol does not allow (a row it did not prepare under that id, a
  // second send of a row or effect): refused before the request leaves.
  requestMismatch: 'managed-create-request-mismatch',
  // An effect outcome the explicit write gates asked to note only for one dispatch (noteEffectOutcome `expect`), when the
  // record is no longer that dispatch: nothing is written. The same code as engine/context/workflow-effect-gate.js
  // OUTCOME_STALE, which the gates read it by.
  outcomeStale: 'managed-effect-outcome-stale',
});

// The configuration families (host/configuration-create-bindings.js): one group per declared environment variable,
// connection reference, Custom API or duplicate-detection rule, holding its root and its own child rows. They exist only
// in a version-2 store and keep the row protocol (validateRowProtocol) on their attempts.
const ROW_FAMILIES = Object.freeze(['environmentVariable', 'connectionReference', 'customApi', 'duplicateRule']);

const ROW_PROOF_SCHEMA = 'configuration-rows-v1';

// The binding kind of each family's root record. It is the kind the create catalog (contract/creates-catalog.js) hands a
// feature, so a feature records its root under the same spelling it was given: a business rule's group family is the
// short `rule`, but its root is a `business-rule` binding, never a `rule` one.
const ROOT_KIND = Object.freeze({
  form: 'form', dashboard: 'dashboard', rule: 'business-rule', bpf: 'bpf', view: 'view', chart: 'chart',
  environmentVariable: 'environmentVariable', connectionReference: 'connectionReference', customApi: 'customApi', duplicateRule: 'duplicateRule',
});

const UNCERTAIN = new Set(['dispatching', 'unconfirmed']);

// What each family may keep as consumer state. Anything else (raw formxml, raw WFOM or XAML, tokens, service errors,
// environment URLs) is refused, so a careless consumer cannot turn the store into a copy of the service.
const CONSUMER_KEYS = {
  form: ['declaration', 'children', 'proofSchema'],
  dashboard: ['declaration', 'tiles', 'seedIds'],
  rule: ['declaration', 'slots'],
  bpf: ['declaration', 'stages'],
  view: ['baseline'],
  chart: ['baseline'],
  ...Object.fromEntries(ROW_FAMILIES.map((f) => [f, ['version', 'rows']])),
};

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function storeError(code, message, extra) {
  return Object.assign(new Error(message), { code }, extra || {});
}

// A schema check that names the first thing wrong. `where` is a path such as `groups[2].records[0]`.
function invalid(where, why) {
  return storeError(CODES.unreadable, `${where}: ${why}`);
}

const JWT = /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/;

// The ORIGINAL declaration an attempt was planned from: the maker's authored input, which no hash can restore, so the
// store keeps it - with the attempt before anything is sent, then as the committed group's `originalDeclaration`. It is
// kept apart from `consumerState`, which holds what the feature derived and proved (a flow's applied state and backing
// identity, a rule's node history): the two are never merged or substituted for each other.
// Unlike consumer state it is authored text - names, descriptions, labels, a web resource or iframe URL, which may well
// name the environment's own dynamics.com host - so it is kept exactly as written (nothing is ever rewritten), and only
// what can carry a credential or a copy of service content is refused:
//   - a JWT anywhere in a string or a key;
//   - a URL whose authority holds userinfo, by the URL syntax (urlWithUserinfo): an `@` that can start a host anywhere
//     between the scheme and the first `/`, `?` or `#`, whitespace and a no-break space included, under any scheme.
//     Tabs and newlines are ignored first, as a URL parser ignores them, and http(s)/ws(s)/ftp/file need no `//` (a URL
//     parser accepts `https:user@host` too). In free text a bare link followed later by an address with no `/`, `?` or
//     `#` between them (`Visit https://contoso.com or write to sales@contoso.com`) is ambiguous and refused as well:
//     end the link with `/`, or quote or bracket it;
//   - a query or fragment parameter whose name, percent-decoded (`+` read as a space), is `access_token`, `id_token`,
//     `refresh_token`, `client_secret`, `password`, `passwd`, `pwd`, `sig` (an Azure SAS signature), `api_key` or
//     `apikey`. A name that does not decode cleanly, or still holds a `%` once decoded (`%2561ccess_token`), is
//     ambiguous and refused too;
//   - a connection-string secret (`AccountKey=`, `SharedAccessKey=`, `SharedAccessSignature=`, `ClientSecret=`, a
//     password or pwd key) at the start or after a `;`;
//   - a PEM private key;
//   - a string that is a service document (formxml, fetchxml, layoutxml, a chart's XML, WFOM or XAML): it opens with
//     `<?xml` or one of those roots. Authored markup such as `<b>Sales</b>` is free text and is kept;
//   - anything that is not plain JSON data: undefined, a function, a symbol key, a Date or other object that is not a
//     plain object or array, an accessor, a non-enumerable property (a hidden `toJSON` among them), extra properties
//     on an array, a non-finite number, a sparse array; a top level that is not a plain object; nesting deeper than
//     32; and more than DECLARATION_MAX_BYTES (1 MiB) of canonical JSON - a safety bound, so one declaration cannot take
//     a large share of the store (MAX_BYTES).
// The bound is sized from each family's largest declaration, with every name, label and description at its longest and
// written in three-byte UTF-8 text (sizes in canonical JSON; the margin is DECLARATION_MAX_BYTES over the size):
//   - bpf: the documented ceiling (references/app-spec-schema-advanced.md) of 30 stages of 30 steps, 64-character keys
//     and field names, 100-character names and a 2,000-character description: 445,901 bytes, a margin of 2.35;
//   - dashboard: 30 tiles (more components than a model-driven dashboard takes), every tile field set and a
//     2,000-character URL each: 110,353 bytes, a margin of 9.5;
//   - form and rule have no published ceiling, so the bound is a stated sizing model: a form of 1,000 fields in 25
//     tabs, 500 field options, 50 sub-grids, 50 quick views and 100 events is 442,654 bytes (a margin of 2.37); a rule
//     of 100 conditions and 100 actions, ten of them recommendations with ten apply-actions each, every literal 250
//     characters, is 333,738 bytes (a margin of 3.14);
//   - view and chart keep no declaration (only their consumer baseline), so only MAX_BYTES bounds them.
// Past the bound a declaration is `managed-declaration-refused` before anything is written or sent; the tests pin each
// family's largest declaration above.
// Validation reads every value exactly once and builds a plain-data snapshot from what it read; the snapshot, never
// the caller's object, is what is measured, compared and stored, so nothing can change between the check and the write.
// A token the host obtained is refused as well, whatever its shape, through the redaction the host hands in (declarationChecker).
const DECLARATION_MAX_BYTES = 1 << 20;
const DECLARATION_MAX_DEPTH = 32;
const SERVICE_DOCUMENT = /^\s*<(?:\?xml|form|fetch|grid|savedquery|columnset|visualization|datadefinition|presentationdescription|workflow|Activity)\b/i;
// Where a URL's authority starts: after `scheme://` for any scheme, and also after `scheme:` (slashes and backslashes in
// any number) for the special schemes, which a URL parser reads the same way.
const URL_START = /\b(?:(?:https?|wss?|ftp|file):[\\/]*|[a-z][a-z0-9+.-]*:[\\/]{2})/gi;
// A URL quoted or bracketed in authored text ends at the matching closer: `href="https://contoso.com"`, `<https://...>`,
// `[help](https://...)`.
const URL_CLOSERS = { '"': '"', "'": "'", '<': '>', '(': ')', '[': ']', '`': '`' };
// A parameter: `name=` right after `?`, `&`, `#` or `;`, wherever it stands (a URL, a hash route, plain text).
const PARAMETER = /[?&#;]([^=&#;?\s]*)=/g;
const SECRET_PARAMETERS = new Set(['access_token', 'id_token', 'refresh_token', 'client_secret', 'password', 'passwd', 'pwd', 'sig', 'api_key', 'apikey']);
const CONNECTION_SECRET = /(?:^|;)\s*(?:AccountKey|SharedAccessKey|SharedAccessSignature|ClientSecret|Password|Pwd)\s*=/i;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const isPlain = (v) => isObj(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
// Whether a URL in `text` has userinfo, by the URL syntax rather than its spelling. A parser's authority runs from the
// scheme to the first `/`, `?` or `#` (a backslash too, for a special scheme; it is not a stop here, which refuses more,
// never less), and the LAST `@` in it ends the userinfo. Whitespace is no stop: a parser percent-encodes a space or a
// no-break space in userinfo and keeps it (`new URL('https://fixture secret@contoso.com/').username` is
// `fixture%20secret`), so `scheme:// ... @host` is userinfo however the part before the `@` is spelled.
// See: https://url.spec.whatwg.org/#authority-state
// In free text that also makes the end of a bare link ambiguous: `Visit https://contoso.com or write to
// sales@contoso.com` IS a URL with a user name to a parser handed the whole string. Rather than guess where the author
// meant it to end, any `@` followed by a host character inside that span is refused; the remedy is to end the link with
// `/`, or to quote or bracket it. An `@` followed by a space or by nothing cannot start a host, so it is not userinfo.
// A link opened by a quote or bracket ends at the matching closer (URL_CLOSERS), as markup and Markdown links do.
// One right-to-left pass records, for every position, the next stop and the next `@` that can start a host, so a long
// text with many scheme-like words is scanned in linear time.
function urlWithUserinfo(text) {
  if (!text.includes('@')) return false;
  const n = text.length;
  const nextStop = new Int32Array(n + 1);
  const nextAt = new Int32Array(n + 1);
  nextStop[n] = n;
  nextAt[n] = n;
  for (let i = n - 1; i >= 0; i -= 1) {
    const c = text[i];
    nextStop[i] = c === '/' || c === '?' || c === '#' ? i : nextStop[i + 1];
    nextAt[i] = c === '@' && i + 1 < n && text[i + 1] !== ' ' ? i : nextAt[i + 1];
  }
  const nextCloser = {};
  const nextOf = (ch) => {
    if (!nextCloser[ch]) {
      const a = new Int32Array(n + 1);
      a[n] = n;
      for (let i = n - 1; i >= 0; i -= 1) a[i] = text[i] === ch ? i : a[i + 1];
      nextCloser[ch] = a;
    }
    return nextCloser[ch];
  };
  for (const m of text.matchAll(URL_START)) {
    const start = m.index + m[0].length;
    let end = nextStop[start];
    const closer = m.index > 0 ? URL_CLOSERS[text[m.index - 1]] : undefined;
    if (closer) end = Math.min(end, nextOf(closer)[start]);
    if (nextAt[start] < end) return true;
  }
  return false;
}
function declarationText(s, where) {
  if (JWT.test(s)) throw invalid(where, 'holds a token');
  // WHATWG URL parsing removes every ASCII tab and newline before it reads a URL, so they cannot hide userinfo here.
  // See: https://url.spec.whatwg.org/#concept-basic-url-parser
  const flat = s.replace(/[\t\n\r]/g, '');
  if (urlWithUserinfo(flat)) throw invalid(where, 'holds a URL with credentials, or a URL whose end is ambiguous');
  for (const m of flat.matchAll(PARAMETER)) {
    let name;
    try {
      name = decodeURIComponent(m[1].replace(/\+/g, ' '));
    } catch {
      throw invalid(where, 'holds a parameter whose name does not decode');
    }
    if (name.includes('%')) throw invalid(where, 'holds a parameter whose name is encoded more than once');
    if (SECRET_PARAMETERS.has(name.trim().toLowerCase())) throw invalid(where, 'holds a secret');
  }
  if (CONNECTION_SECRET.test(s)) throw invalid(where, 'holds a secret');
  if (PRIVATE_KEY.test(s)) throw invalid(where, 'holds a private key');
  if (SERVICE_DOCUMENT.test(s)) throw invalid(where, 'holds a service document');
}
// One own data property, read once through its descriptor: an accessor (a getter could answer differently each time),
// a non-enumerable property (JSON.stringify would run a hidden `toJSON`, or drop the property) or a symbol key is not
// plain data.
function dataValue(v, key, where) {
  if (typeof key !== 'string') throw invalid(where, 'has a symbol key');
  const d = Object.getOwnPropertyDescriptor(v, key);
  if (!d || !d.enumerable || !Object.prototype.hasOwnProperty.call(d, 'value')) throw invalid(where, `has "${key}", which is not plain data`);
  return d.value;
}
function declarationSnapshot(v, where, depth) {
  if (depth > DECLARATION_MAX_DEPTH) throw invalid(where, `is nested deeper than ${DECLARATION_MAX_DEPTH}`);
  if (typeof v === 'string') { declarationText(v, where); return v; }
  if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return v;
  if (Array.isArray(v)) {
    if (Object.getPrototypeOf(v) !== Array.prototype) throw invalid(where, 'holds a value JSON cannot keep');
    const length = v.length;
    // Only its indexes and `length`: a hole has no descriptor (JSON would write null and read back something else),
    // and any other own property would be dropped.
    for (const k of Reflect.ownKeys(v)) {
      if (k !== 'length' && !(typeof k === 'string' && /^(?:0|[1-9]\d*)$/.test(k) && Number(k) < length)) throw invalid(where, 'has a property that is not an item');
    }
    const out = [];
    for (let i = 0; i < length; i += 1) out.push(declarationSnapshot(dataValue(v, String(i), where), `${where}[${i}]`, depth + 1));
    return out;
  }
  if (isPlain(v)) {
    const out = {};
    for (const k of Reflect.ownKeys(v)) {
      const value = dataValue(v, k, where);
      declarationText(k, `${where} (a key)`);
      // defineProperty, not assignment: a key named `__proto__` is data here, never the snapshot's prototype.
      Object.defineProperty(out, k, { value: declarationSnapshot(value, `${where}.${k}`, depth + 1), enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  throw invalid(where, 'holds a value JSON cannot keep');
}
// The one declaration rule, for a declaration offered (checkDeclaration) and for one read back from disk: answers the
// plain-data snapshot.
function validateDeclaration(value, where) {
  if (!isPlain(value)) throw invalid(where, 'is not a plain object');
  const snapshot = declarationSnapshot(value, where, 0);
  const bytes = utf8ByteLength(canonicalJson(snapshot));
  if (bytes > DECLARATION_MAX_BYTES) throw invalid(where, `is ${bytes} bytes, more than ${DECLARATION_MAX_BYTES}`);
  return snapshot;
}
/**
 * Check a declaration offered for an attempt of `family` (prepareAttempt `declaration`) and answer the plain-data
 * snapshot that is kept: the family must keep one (form, dashboard, rule, bpf), the value must pass the declaration
 * rule above, and it must hold no access token this process obtained (the atomic writer takes those out of every
 * write, so the declaration would be written changed and fail its read-back). Anything else is
 * `managed-declaration-refused`. Pure: it reads and writes nothing, so a caller may check before it changes anything.
 *
 * Which tokens the process obtained is the host's to know, so the host hands in its output redaction (`redact`: text in, the
 * text the host would write out) as one function rather than a port; it is read once, here, and the host binds the check once
 * (engine/managed/managed-bindings.js binds it to its file store's `redact`, the Node one's redactOutput).
 * @param {(text: string) => string} redact
 * @returns {(family: string, key: string, declaration: object) => object} checkDeclaration
 */
function declarationChecker(redact) {
  if (typeof redact !== 'function') throw new TypeError('declarationChecker: the host must hand in its output redaction, a function');
  return function checkDeclaration(family, key, declaration) {
    try {
      if (!CONSUMER_KEYS[family] || !CONSUMER_KEYS[family].includes('declaration')) throw invalid('the declaration', `has no place in a ${family} group`);
      const snapshot = validateDeclaration(declaration, 'the declaration');
      const text = JSON.stringify(snapshot);
      if (redact(text) !== text) throw invalid('the declaration', 'holds an access token this process obtained');
      return snapshot;
    } catch (e) {
      throw storeError(CODES.declarationRefused, `the declaration of the managed ${family} "${key}" is refused: ${e.message}`, { cause: e });
    }
  };
}

// The workflow effects the attempt `a` owns.
const ownedEffects = (a, effects) => (effects || []).filter((x) => x.attemptToken === a.token);

/**
 * Does the attempt's own record prove that nothing it sent was carried out (host/managed-feature-contract.js
 * recoverManagedAttempt, route 1)? Only with a send window, which markSending arms in the same write that marks it
 * sending and only for an observed send: no counted mutation is still possibly applied, no answer acknowledged a root or
 * a save, and every workflow effect it owns is still unsent with no dispatch token, or fulfilled by a read (it was never
 * sent either, and is never sent again). A `sending` phase alone is no such
 * proof, and neither is a later read that finds nothing: either may sit in front of a write still on its way. Pure: the
 * store applies it again to the record it rereads under the lease when a run claims the attempt (markSending `claim`).
 */
function attemptProvenUnsent(a, effects) {
  if (!a || a.phase !== 'sending' || !a.expected) return false;
  if (a.acknowledgedRoot || a.savedObservation !== null) return false;
  // An acknowledged dashboard create landed: it never continues, whatever the counts say. A dispatched one that was not
  // acknowledged is judged by the counts like any mutation (its dispatch was counted; only a not-started answer lowers it).
  if (a.dashboardCreate && a.dashboardCreate.acknowledged) return false;
  const w = a.sendWindow;
  if (!w || w.possible !== 0) return false;
  // A row or completion effect marked dispatched may have reached the service even when no generic counter moved.
  if (a.rowProtocol && (a.rowProtocol.rows.some((r) => r.dispatched) || a.rowProtocol.effects.some((e) => e.dispatched))) return false;
  return ownedEffects(a, effects).every((x) => (x.state === 'definitely-unsent' || x.state === 'fulfilled') && x.dispatchToken === null);
}

/**
 * May the attempt be resumed as a create (runManagedFeature's `resumeCreate`)? Only when its record says it was a create
 * of a new root and that no answer ever acknowledged it: no committed group and no base generation, an expected proof
 * with no base, phase `sending` with no acknowledgement or saved observation, and every workflow effect it owns a create
 * still definitely-unsent. A body or state effect, or one that may have been dispatched, is never resumed.
 */
function resumableCreate(group, a, effects) {
  if (group || !a || a.baseGeneration !== null) return false;
  const e = a.expected;
  if (!e || e.baseProofSha256 !== null || e.baseObservation !== null) return false;
  if (a.phase !== 'sending' || a.acknowledgedRoot || a.savedObservation !== null) return false;
  return ownedEffects(a, effects).every((x) => x.effect === 'create' && x.state === 'definitely-unsent' && x.dispatchToken === null);
}

/**
 * Did the service answer the create of a new root with its own refusal, every time it was sent? The send window says so (notStarted, noteAttemptNotStarted):
 * a lost answer, a 5xx and a proxy's answer never lower its count of possibly applied requests. A refusal is no proof that no row is there (a create can be
 * saved and then not finished): a caller lets go of the attempt only after a fresh read (build/writer/refused-creates.js).
 * A rule or flow an older version left can have `possible` above 0, e.g. { possible: 5, notStarted: 1 }: it counted what its run sent after it stopped as well
 * (the publishes of its tables), so its record says which of them was refused only where the create's own effect does (`definitely-unsent`). `exact` is that,
 * or a count that leaves nothing open. A create made under the same id can not double a late first one; a caller that would let its name have another id
 * keeps one that is not exact (refused-creates.js). A dashboard an older version left is the same, e.g. { possible: 1, notStarted: 1 }: its receipt says that the
 * create left and was not acknowledged, and not which request was refused. Answers null, or { exact }.
 */
function createRefused(a, effects) {
  if (!a || a.phase !== 'sending' || a.baseGeneration !== null || !a.expected || a.expected.baseObservation !== null) return null;
  if (a.acknowledgedRoot || a.savedObservation !== null || !a.sendWindow || a.sendWindow.notStarted < 1) return null;
  if (attemptProvenUnsent(a, effects)) return { exact: true };
  const owned = ownedEffects(a, effects);
  if (a.family === 'dashboard') return a.dashboardCreate && a.dashboardCreate.dispatchToken && !a.dashboardCreate.acknowledged && !owned.length ? { exact: false } : null;
  const [create] = owned;
  if (owned.length !== 1 || create.effect !== 'create' || (create.state !== 'definitely-unsent' && !UNCERTAIN.has(create.state))) return null;
  return { exact: a.sendWindow.possible === 0 || create.state === 'definitely-unsent' };
}
/** The attempts of a store's envelope whose create the service refused: [{ attempt, exact }]. */
const refusedCreatesOf = ({ attempts, workflowEffects }) => attempts.map((attempt) => ({ attempt, ...createRefused(attempt, workflowEffects) })).filter((x) => x.exact !== undefined);

/**
 * Did an answer acknowledge that this attempt CREATED its root (noteSaved `acknowledgedRoot`, kept on the attempt and on
 * its saved observation)? Only a create can. An attempt whose expected proof, persisted before the send, records a base
 * observation (the live row it read before it changed it) edited an existing row, and no answer to that edit makes the
 * row its creation: it was adopted, and binding it needs the adoption approval. noteSaved refuses the flag on such an
 * attempt; this is the same rule for a record an older build wrote. A base PROOF alone is not the sign: a create that
 * re-makes a committed group's vanished root under its stable id carries the committed proof as its base.
 */
function rootCreateAcknowledged(a) {
  if (!a || !a.expected || a.expected.baseObservation !== null) return false;
  if (a.acknowledgedRoot || (a.savedObservation && a.savedObservation.acknowledgedRoot)) return true;
  return dashboardCreateAcknowledged(a);
}

/**
 * Did the observed transport durably receipt a successful answer to this attempt's own dashboard create
 * (noteDashboardCreateAnswer), under the attempt's current send epoch? A receipt is about the exact POST of the root it
 * names, on an attempt that creates a new root; it says the row was created, never what it holds now.
 */
function dashboardCreateAcknowledged(a) {
  const d = a && a.dashboardCreate;
  if (!isObj(d) || a.family !== 'dashboard' || d.acknowledged !== true || d.dispatchToken === null) return false;
  if (a.baseGeneration !== null || !a.expected || a.expected.baseObservation !== null || a.expected.baseProofSha256 !== null) return false;
  return d.rootId === a.root.id && !!a.sendWindow && a.sendWindow.epoch === d.sendEpoch;
}

/**
 * May the attempt take the early-receipt absence branch (runManagedFeature: a dashboard create whose answer was receipted,
 * read absent by its id in both layers, then sent again under the same root)? Only a receipted create of a new root that
 * nothing has committed or saved yet, with no owned workflow effect still open. Unlike resumableCreate it admits the
 * create's own counted send: the receipt says it landed, and the absence read says the row is gone since.
 */
function dashboardCreateResumable(group, a, effects) {
  if (group || !a || a.phase !== 'sending' || a.savedObservation !== null || a.acknowledgedRoot) return false;
  if (!dashboardCreateAcknowledged(a)) return false;
  return ownedEffects(a, effects).every((x) => x.state === 'confirmed' || x.state === 'fulfilled');
}

// The typed approval names the scope AND the one dispatch it was printed for, e.g.
//   publication-risk:table:new_ticket/0f8fad5b-d9cb-469f-a165-70867728950e
//   publication-risk:dashboard:00000000-0000-0000-0000-000000000000/0f8fad5b-d9cb-469f-a165-70867728950e
// A scope alone cannot tell a decision about one lost publish from a decision about the next one of the same scope, so a key
// copied from an earlier stop must never release a later dispatch: the dispatch is part of what the maker approves.
// '/' splits them: a table name and a dashboard id never hold one, and a dispatch token is a UUID.
const publicationRiskApproval = (scope, dispatchToken) => `publication-risk:${scopeKey(scope)}/${dispatchToken}`;
// The way out of an unconfirmed publish, named wherever one blocks a change: a fresh read that shows a layer the publish
// changed settles it on its own (confirmUncertainPublication); when none can (the publish carried only layers that
// were already live), the maker checks what is live and accepts the risk with that dispatch's typed approval.
const publicationRemedy = (scope, dispatchToken) => `it settles when a fresh read shows a layer that publish changed; if none can, check what is live on ${scopeKey(scope)} and accept the risk of dispatch ${dispatchToken} with the approval "${publicationRiskApproval(scope, dispatchToken)}" (acceptUncertainPublication)`;
// The fields every refusal over an unconfirmed publish carries, so a caller offers the maker that dispatch's decision
// from data, never by parsing a token out of the message: the blocked dispatch, its own typed approval
// (acceptUncertainPublication takes both) and the remedy text.
const blockedPublication = (scope, dispatchToken) => ({ dispatchToken, approval: publicationRiskApproval(scope, dispatchToken), remedy: publicationRemedy(scope, dispatchToken) });

function scopeKey(s) { return s.type === 'table' ? `table:${s.table}` : `dashboard:${s.id}`; }
function addScope(list, s) { if (s && !list.some((x) => scopeKey(x) === scopeKey(s))) list.push({ ...s }); }

/**
 * The one classification of a persisted group, used by the build's initializer and by the settlement wrapper alike.
 * Input: one unit of the store - { family, key, group, attempt, effects, invalid } (see `units` of a snapshot).
 * Result: { kind, targets: { scopes, ids }, token? } where `kind` is
 *   'corrupt'   the group failed validation: its overlap is withheld for this invocation;
 *   'uncertain' a publication or workflow effect may have been sent (dispatching/unconfirmed): withheld until a fresh
 *               proof confirms it without sending; `token` is the dispatch token;
 *   'hold'      an attempt is pending: withheld under the attempt's token until that attempt is proved and committed;
 *   'eligible'  a committed group owes a publication that was definitely not sent: no hold, one scoped publish allowed;
 *   'settled'   a committed group with nothing owed: no hold, no publish.
 * Healthy records install nothing, and eligible debt never gets a synthetic hold that nothing could release.
 */
function classifyPersisted(unit) {
  const scopes = [];
  const ids = [];
  const pushId = (id) => { if (typeof id === 'string' && !ids.includes(id.toLowerCase())) ids.push(id.toLowerCase()); };
  const { group, attempt, effects = [] } = unit || {};
  if (isObj(group)) {
    if (isObj(group.publication) && isObj(group.publication.scope)) addScope(scopes, group.publication.scope);
    if (isObj(group.root)) pushId(group.root.id);
  }
  if (isObj(attempt)) {
    for (const s of Array.isArray(attempt.knownScopes) ? attempt.knownScopes : []) if (isObj(s)) addScope(scopes, s);
    if (isObj(attempt.publication) && isObj(attempt.publication.scope)) addScope(scopes, attempt.publication.scope);
    if (isObj(attempt.root)) pushId(attempt.root.id);
  }
  for (const e of effects) if (isObj(e)) pushId(e.rowId);
  if (unit && unit.family === 'dashboard') for (const id of ids) addScope(scopes, { type: 'dashboard', id });
  const targets = { scopes, ids };
  if (unit && unit.invalid) return { kind: 'corrupt', targets };
  const uncertainEffect = effects.find((e) => UNCERTAIN.has(e.state));
  if (uncertainEffect) return { kind: 'uncertain', targets, token: uncertainEffect.dispatchToken };
  if (group && group.publication && UNCERTAIN.has(group.publication.state)) return { kind: 'uncertain', targets, token: group.publication.dispatchToken };
  if (attempt) return { kind: 'hold', targets, token: attempt.token };
  if (group && group.publication && group.publication.state === 'owed') return { kind: 'eligible', targets };
  return { kind: 'settled', targets };
}

// The hold of a publish that may have been sent and is not confirmed, while the store was opened over it: one for each artifact it covers, so that what a fresh read
// at the start of the run proves live (view-publication-recovery.js) is let go, and nothing else with it.
const publishHoldOf = (dispatchToken, family, key) => `publish:${dispatchToken}:${family}:${key}`;

module.exports = {
  publishHoldOf,
  COMPLETION_BASE_BYTES,
  COMPLETION_MAX_BYTES,
  DECLARATION_MAX_BYTES,
  CODES,
  ROW_FAMILIES,
  ROW_PROOF_SCHEMA,
  ROOT_KIND,
  UNCERTAIN,
  CONSUMER_KEYS,
  JWT,
  isObj,
  storeError,
  invalid,
  scopeKey,
  addScope,
  ownedEffects,
  validateDeclaration,
  declarationChecker,
  checkCompletionBytes,
  classifyPersisted,
  attemptProvenUnsent,
  createRefused,
  refusedCreatesOf,
  resumableCreate,
  rootCreateAcknowledged,
  dashboardCreateAcknowledged,
  dashboardCreateResumable,
  publicationRiskApproval,
  publicationRemedy,
  blockedPublication,
};
