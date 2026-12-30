'use strict';
// The run-wide table publication barrier for declared views, charts and Quick Find lists.
//
// A Dataverse table publish (PublishXml naming the table, or the SDK's publish of any one view, form
// or chart of it) ships EVERYTHING saved on that table, whoever saved it. So when a declared artifact
// on table T ends refused or unknown after something was saved - a created chart whose title was not
// stored, a created view that could not be read back, a write whose outcome was not reported - no
// publish of T may run for the rest of the build: not the artifact's own, and not one that other work
// owes T (a sibling view's reconcile, the default-view enrichment, the tables published before the app,
// the publish phase, the settle of a halt). The saved rows stay saved and unpublished, with their
// solution and undo bookkeeping; nothing is deleted or rolled back. The build reports each withheld
// table and what blocked it, and the run stays incomplete (nonzero) through the artifact's own
// refusal or unknown.
//
// The barrier is created once per run and handed to every attempt, so a retry after a transient halt
// cannot publish a table an earlier attempt withheld. It is inert until `noteResult` blocks a table:
// every `allow*` call then answers exactly what it was given, so a run that never meets one of these
// failures sends the same requests as before.
//
// Which results block: a result with a refusal or an unknown that still carries `pendingPublish`
// entries (marked `withheld` by commitPublication, reconcile-common.js). The helpers record such an
// entry at every point where a write was sent and may have been stored (saved, created, or a write
// whose outcome was not reported), and never for a refusal or unknown that is reached before anything
// is sent, so a plan-level refusal does not block its table. That rule is for the table results noted
// here. A declared dashboard settles through runManagedFeature (host/managed-feature-contract.js)
// instead: a preflight stop of a dashboard an id already names (bound, pinned, found by name, or
// retained by its creation record) quarantines that id for the run, before anything is sent, so its
// earlier owed publish and an app publish that holds it are withheld. Only a new dashboard that no id
// names yet stays unscoped: there is no row to withhold.

//
// Two checks sit at the edges of a run, past every per-path guard:
//   gateRequest   the HTTP transport. A publish request is checked when it is DISPATCHED, synchronously, after
//                 every asynchronous step of its preparation (the SDK reads its workspace and takes its locks
//                 first; the HTTP client may wait out a throttle and send it again). A sibling that blocks the
//                 table while a publish of it is being prepared therefore still stops it.
//   checkAppWrite a write or publish of the app. An app publish puts live the saved forms the app holds, so an
//                 app that holds, or whose write adds, a form of a blocked table is not written in this run.
//
// Declared forms, dashboards, business rules and process flows (host/managed-bindings.js, host/managed-feature-contract.js) add
// the following, all unused by a build that has no managed store, so such a build sends the same requests as before:
//   dashboard scopes  a dashboard publishes by its own id (`<dashboard>` in the ParameterXml), never as a table: `blockScope`,
//                     `allowScope`, `allowTarget` and `checkAppWrite` (`addedDashboards`, `heldDashboards`) withhold it apart.
//   holds             `hold(token, ...)` withholds a managed attempt's scopes until `release(token)`, after that attempt is proved
//                     and committed. Only that token is released: a sibling's success never frees a scope another attempt holds.
//   quarantine        a block for the rest of the run, set by a required failure; nothing releases it.
//   registerKnown     maps a managed artifact's ids to the scopes they publish. It is not a block.
//   routes            `route(table)` sends every PLAIN publish of a table a committed managed group publishes in to the
//                     managed coverage protocol: the plain path is refused and remembered as wanted (routedWanted), and
//                     host/managed-scope-publisher.js publishes the table once its covered groups are shown safe. Not a
//                     withhold: nothing is reported, and the app write is not stopped by it.
//   send permits      `withSendPermit({ token, scope, onDispatch, onWithheld, onRefused }, fn)` lets the one publish request of
//                     a managed publication through `token`'s own hold, and through nothing else: inside `fn`, a publish
//                     request is screened as if that hold were absent (every block and every other hold still applies).
//                     A request whose complete publish target set is not exactly `scope` (a publish of everything, of
//                     another or one more scope, a change set, an unreadable body) is refused unsent and `onRefused()`
//                     is told once (the refusal is sticky first, so a throw from it never reopens the permit). If the
//                     permit's own scope is withheld, nothing is sent and `onWithheld()` is told; otherwise the permit is
//                     spent and `onDispatch()` runs synchronously at the send, so the dispatch is recorded where it happens
//                     (a throw there sends nothing and still spends the permit), and a second publish request under the
//                     same permit is not sent. A publish
//                     outside the permit stays withheld by the hold, so a sibling cannot overlap the managed send.
//   create pins       `pinCreate({ collection, idField, id, matches })` ties the one create request of a row to the content the
//                     caller expects it to carry (host/creates-stable-build.js: the body the SDK serialises from the draft the
//                     build made). While the pin is held, the row's whole write boundary is closed but for that one request:
//                     a POST to the collection naming the row is sent only when `matches(body)`; every other write that
//                     could create, change or remove the row - a PATCH, PUT or DELETE of it (the SDK pushes as a PATCH a
//                     draft another process has saved meanwhile), any write addressed to it or below it, a write whose body
//                     names it, a `$batch` with any part that touches it (its parts read the way the service reads them,
//                     engine/codec/batch.js) or that cannot be read - is answered 409 `create-local-draft-changed` before
//                     the transport. So a local draft edited after the build made it is never sent, as a create or as an
//                     update. Reads (GET, HEAD) and writes that do not touch the row go as they came. Checked at the
//                     dispatch, after every asynchronous step of the push, which is what a check of the workspace before the
//                     push cannot be. Each pin is its own: its release ends that pin only. `gatesTransport()` says whether a
//                     transport is gated at all: a pin holds only then.
//   withhold all      `createWithholdAllBarrier(label)` makes a barrier that withholds EVERY table and dashboard for
//                     the whole run, under `label`: a teardown whose record of managed changes that may still be pending could
//                     not be read cannot show that any table's saved layer is safe to put live (teardown-model-app.js, the
//                     engine route). Every table and dashboard is withheld as a block would withhold it, with the verdicts a
//                     block already has, each publish read by ONE bounded reading (host/withhold-all-batch.js): a PublishXml
//                     that names tables or dashboards is not sent (the evidenced whole cut of publishScreen); one that
//                     names none (`<importexportxml><nodes/></importexportxml>`) goes as it came; a publish of everything,
//                     a `$batch` with a publish part that names a table or a dashboard, and a publish this does not read
//                     whole - a body that cannot be read, or XML outside the subset the plugin's writers send (another
//                     spelling of a target tag, a CDATA name, a container that holds anything, past the gate's budget
//                     or three elements deep) - are not sent. A request that publishes nothing (a delete, a
//                     delete-only `$batch`, a read) goes as it came. Nothing is named in a withheld reply's slot when the
//                     barrier knows no table it could list.

//
// The host's part (makePublicationBarriers): the barrier reads no Node built-in and nothing ambient. What it needs of its host it
// takes as ports, each read once, when the factory is made (engine/support/required-ports.js takePorts):
//   url.parse(text, base?)   the parser an address is read with (engine/ports/url.js), by the create pin and the publish screen;
//   batchUrl.parse(text, base?)  the parser the withhold-all screen reads each part of a `$batch` with. A host may hand the same
//                            parser as `url`; the Node binding hands the one its withhold-all binding made, as it did before
//                            the barrier moved here (scripts/host/withhold-all-batch-ports.js);
//   hostBytes.text(body)     the reading of a body the host holds as bytes (engine/ports/host-bytes.js), as text or undefined;
//   defaultTransport()       the transport gateRequest wraps when it is handed none, asked at each such call and never before.
// Each barrier makes its own create-pin screen and withhold-all screen over those ports (engine/gates/publication-pin-screen.js,
// engine/gates/withhold-all-batch.js), so a pin's per-attempt record belongs to the barrier whose pin it is.
// A `$batch` body is read by its slots whatever realm made it, nothing of it called (support/bytes.js anyBytesView). While anything is
// withheld or routed, withhold-all included, one whose bytes cannot be reached or are shared memory, or (but under withhold-all, whose
// own reading refuses it) that holds no bytes the host reads, is answered 409 `publication-withheld`, unsent, scheduling nothing.
//
// A port that faults does not classify the request: a parser that throws or answers no url-facts, or a byte reader that throws or
// answers neither text nor undefined, halts the request unsent with the gate's refusal code (gate-scope-refused), the port's error
// its cause, on every path that reads an address or a body. One reading is the host's to choose (`readerFault`): a byte reader
// that throws on a lone PublishXml under a hold, or on a permitted publish. 'halt' (the default) halts it as above; 'unread' reads
// it as a body that could not be read, as the Node route always did there - the hold's 409 "could not be read", and a refused
// permit. Node's reader throws only for a value that is no plain body (a revoked Proxy, a Buffer whose own toString throws).
// Under 'unread' a request whose own `body` property throws when read is such a body too, as `JSON.parse(bodyText(req.body))`
// inside one try read it; under 'halt' that throw is the caller's own and goes to the caller as it came.
// Under a send permit, once the request's address has shown it is a publish the permit is asked about (permitFor), any later
// halt of that request by a port - reading its targets or the final screen past the permit's own hold - refuses the permit for
// good, told once, before the halt is thrown: a permit whose request could not be read is never sent later. A halt before that
// point (the address read to learn whether it is a publish at all; the body of a `$batch`, read for the same reason) leaves the
// permit as it was: it never saw the request.

const { readXmlElements } = require('../codec/strict-xml.js');
const { transferRequestScope } = require('../context/request-scope.js');
const { NO_AMBIENT_SLOT } = require('../context/run-scope-gates.js');
const { permitRecord, permitFor, permitFacets } = require('./publication-permits.js');
const { tableKey, dashboardKey, withheldAnswer, refusedAnswer, permitOwn, permitSentOnceAnswer, permitRefusedAnswer, permitWithheldAnswer, withoutEmptyElements } = require('./publication-answers.js');
const { createChangeTally, addLabelled, addScopes, createCutRecord } = require('./barrier-changes.js');
const { makePublicationPinScreen } = require('./publication-pin-screen.js');
const { makeWithholdAllBatch } = require('./withhold-all-batch.js');
const { describeWithheld, describeWithheldApp } = require('../support/publication-withheld-text.js');
const { takePorts } = require('../support/required-ports.js');
const { utf8ByteLength, decodeUtf8, UTF8_MODES } = require('../support/utf8.js');
const { anyBytesView } = require('../support/bytes.js');
// The code a request halted unsent carries (engine/gates/publication-pin-screen.js SCOPE_REFUSED, engine/errors.js).
const SCOPE_REFUSED = 'gate-scope-refused';
// Why a $batch the publish screen cannot screen is refused, in its refusal's words ("a batch whose body <why> was not sent: ...").
const BATCH_UNREAD = 'could not be read';
const BATCH_SHARED = 'is in shared memory, which can change after it is read,';
// The two readings of a byte reader's throw (see the header, "The host's part").
const READER_FAULTS = Object.freeze({ HALT: 'halt', UNREAD: 'unread' });
// Named by its registered key (withPendingOwner sets it) so a build takes no data from the words module, only its functions.
const PENDING_OWNER = Symbol.for('model-apps.publication.pending-owner');

// The permit a managed publication runs under rides on the requests its run's view sends (sendPermitFacets,
// engine/gates/publication-permits.js permitFacets); each permit names its barrier, and a gate honours only its own. Nothing holds a permit
// beside the requests (engine/context/run-scope-gates.js NO_AMBIENT_SLOT): a request that carries no scope is judged with no
// permit, as every request of the command line always was, and withSendPermit refuses before its publish runs.
const permits = NO_AMBIENT_SLOT;

/** A row id as a pinned create names it: lowercased, without braces, or '' (dashboardKey's rule). */
const guidKey = dashboardKey;

// The publish actions, as host/sdk-http-client.js (isPublishRequest) recognises them:
//   POST https://contoso.crm.dynamics.com/api/data/v9.2/PublishXml                            { "ParameterXml": "<importexportxml>...</importexportxml>" }
//   POST https://contoso.crm.dynamics.com/api/data/v9.2/Microsoft.Dynamics.CRM.PublishAllXml  {}
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/publishxml
const PUBLISH_XML = /\/(?:Microsoft\.Dynamics\.CRM\.)?PublishXml$/i;
const PUBLISH_ALL_XML = /\/(?:Microsoft\.Dynamics\.CRM\.)?PublishAllXml$/i;
const BATCH = /\/\$batch$/i;
// The paths gateRequest and checkAppWrite record a withheld table as skipped by.
const AT_SEND = 'publish request (checked when sent)';
const APP_WRITE = 'app write or publish (the app holds or adds a form of the table)';
// A table in a ParameterXml is one `entity` element of the `entities` list, its logical name as text; a dashboard is one
// `dashboard` element of the `dashboards` list, its form id as text (the SDK's publish of one dashboard, measured with the real bundle):
//   <importexportxml><entities><entity>contoso_task</entity><entity>account</entity></entities><nodes/>...</importexportxml>
//   <importexportxml><dashboards><dashboard>55555555-5555-4555-8555-555555555555</dashboard></dashboards></importexportxml>
// Logical names are [a-z0-9_] and ids hex, so neither carries markup or references to decode; the two lists are screened apart.
// The text is taken with the white space around it, which tableKey and dashboardKey cut: one quantifier keeps the match linear.
const ENTITY_ELEMENT = /<entity>([^<]*)<\/entity>/gi;
const DASHBOARD_ELEMENT = /<dashboard>([^<]*)<\/dashboard>/gi;

// The two target lists of a ParameterXml and the one kind of leaf each holds (names compared lowercased).
const TARGET_LISTS = Object.freeze({ entities: 'entity', dashboards: 'dashboard' });

/**
 * The complete publish target set of one ParameterXml, read as ONE strict XML document (engine/codec/strict-xml.js), or null when it
 * is not one this reads whole. A permit's request is sent only when this is exactly the permit's one scope, so every doubt
 * is a null, never a smaller set: a part this does not understand could publish something the scope check never saw.
 *
 * THE SUPPORTED SUBSET - what the plugin's own writers send (engine/managed/table-publish.js, the SDK's dashboard publish):
 *   <importexportxml><entities><entity>account</entity><entity>contoso_task</entity></entities><nodes/></importexportxml>  -> ['account', 'contoso_task']
 *   <importexportxml><dashboards><dashboard>{5555...}</dashboard></dashboards></importexportxml>                            -> ['dashboard 5555...']
 *   - the document is the `importexportxml` root alone: no declaration, comment or text around it;
 *   - each child of the root is an `entities` or `dashboards` list, or an EMPTY container (`<nodes/>`, `<nodes />`,
 *     `<nodes></nodes>`), which publishes nothing; a list with no leaf is such a container too;
 *   - a list holds only its own leaf - `entity` in `entities`, `dashboard` in `dashboards` - and a leaf is written exactly
 *     `<entity>name</entity>`, its text a table name or a dashboard id with white space around it at most;
 *   - names are matched case-insensitively (an uppercase `<ENTITY>ACCOUNT</ENTITY>` reads), each tag closes as it opened.
 * Refused (null): a document that is not well-formed or mismatched; an empty leaf in any spelling (`<entity/>`, `<entity />`,
 * `<entity> </entity>`); a leaf outside its own list; a container holding anything (`<appmodules><appmodule>...`, text);
 * any attribute (so any namespace declaration) or prefixed name; a comment, CDATA section, processing instruction or
 * reference in the document; and other spellings of a target tag (`<entity >`), which are well-formed but not what any
 * writer here sends - a conservative refusal of a request that is then not sent, never a guess.
 */
function parameterTargets(xml) {
  // A ParameterXml nests three deep at most (importexportxml / entities / entity): anything deeper is not read.
  const read = readXmlElements(xml, () => true, { spans: true, maxDepth: 3 });
  if (!read.ok) return null;
  const els = read.elements.slice().sort((a, b) => a.start - b.start);
  const root = els[0];
  if (!root || root.path !== '' || xml.slice(0, root.start).trim() || xml.slice(root.end).trim()) return null;
  const childPath = (e) => (e.path ? `${e.path}/${e.name}` : e.name);
  const selfClosing = (e) => xml.charCodeAt(e.end - 2) === 0x2F && xml.charCodeAt(e.end - 1) === 0x3E;
  // A paired element's content, between `<name>` and `</name>` written exactly so; null for any other spelling.
  const inner = (e) => {
    const open = `<${e.name}>`;
    const close = `</${e.name}>`;
    if (!xml.startsWith(open, e.start) || xml.slice(e.end - close.length, e.end) !== close) return null;
    return { from: e.start + open.length, to: e.end - close.length };
  };
  // The text directly in `e` (its children cut out) is white space only: no text, comment, CDATA or reference.
  const onlySpaceAround = (e, kids) => {
    const box = inner(e);
    if (!box) return false;
    let at = box.from;
    for (const k of kids) {
      if (xml.slice(at, k.start).trim()) return false;
      at = k.end;
    }
    return !xml.slice(at, box.to).trim();
  };
  // Only elements from `e` (in start order) to its end can pass this test, so only they are read: reading all for each list was quadratic.
  const index = new Map(els.map((k, i) => [k, i]));
  const within = (e) => { let to = index.get(e) + 1; while (to < els.length && els[to].start < e.end) to += 1; return els.slice(index.get(e) + 1, to); };
  const childrenOf = (e) => within(e).filter((k) => k.path === childPath(e) && k.start > e.start && k.end <= e.end);
  for (const e of els) {
    if (e.name.includes(':') || Object.keys(e.attrs).length) return null;
  }
  if (root.name.toLowerCase() !== 'importexportxml') return null;
  const targets = new Set();
  if (selfClosing(root)) return els.length === 1 ? [...targets] : null;
  const top = childrenOf(root);
  if (!onlySpaceAround(root, top)) return null;
  for (const list of top) {
    const leafName = TARGET_LISTS[list.name.toLowerCase()];
    // A target leaf straight under the root, outside its list, is not read - in any spelling, empty or not.
    if (Object.values(TARGET_LISTS).includes(list.name.toLowerCase())) return null;
    const leaves = childrenOf(list);
    if (selfClosing(list)) continue;
    if (!onlySpaceAround(list, leaves)) return null;
    if (!leaves.length) continue;
    // A leaf in a container that is not its list (`<appmodules><appmodule>...`), or in the other list.
    if (!leafName) return null;
    for (const leaf of leaves) {
      if (leaf.name.toLowerCase() !== leafName || selfClosing(leaf)) return null;
      const box = inner(leaf);
      if (!box) return null;
      const text = xml.slice(box.from, box.to);
      // A leaf's text is a name or an id and nothing else: a comment, CDATA section or reference inside it is not read.
      if (/[<&]/.test(text)) return null;
      if (leafName === 'entity') {
        const t = tableKey(text);
        if (!t) return null;
        targets.add(t);
      } else {
        const d = dashboardKey(text);
        if (!d) return null;
        targets.add(`dashboard ${d}`);
      }
    }
  }
  return [...targets];
}

// An ordinary barrier reads no argument, so nothing a caller hands it makes it withhold everything: only createWithholdAllBarrier, or a
// later withholdAll(label) that only widens, does (see the header, "withhold all"). `everything`: the label it all is withheld under, or null.
const allLabel = (label, who) => { if (typeof label !== 'string' || !label.trim()) throw new TypeError(`${who}: the reason every publication is withheld is a non-empty string`); return label; };

/**
 * The barrier's two constructors over a host's ports (see the header, "The host's part"). The ports are taken here, once: a
 * missing or uncallable one is a TypeError coded PORT_MISSING before anything is read or made.
 * @param {{ url: { parse(text: string, base?: string): object | null }, batchUrl: { parse(text: string, base?: string): object | null }, hostBytes: { text(body: unknown): string | undefined },
 *   defaultTransport: () => Function }} ports
 * @param {{ readerFault?: 'halt' | 'unread' }} [options]
 * @returns {Readonly<{ createPublicationBarrier: () => object, createWithholdAllBarrier: (label: string) => object }>}
 */
function makePublicationBarriers(ports, options = undefined) {
  const taken = takePorts('makePublicationBarriers', ports, { url: ['parse'], batchUrl: ['parse'], hostBytes: ['text'], defaultTransport: null });
  // Read once, as each port is: a getter answers what it answers at that one read.
  const asked = options ? options.readerFault : undefined;
  const readerFault = asked !== undefined ? asked : READER_FAULTS.HALT;
  if (readerFault !== READER_FAULTS.HALT && readerFault !== READER_FAULTS.UNREAD) throw new TypeError('makePublicationBarriers: readerFault is \'halt\' or \'unread\'');
  // The screens read a body through this: the host's answer is text, or undefined for a value it does not hold as bytes. Any
  // other answer has not read the body, so it throws, and the screen halts the request with this error as the cause: a broken
  // port is a fault (gate-scope-refused), never a caller's body that could not be read (refused 409 publication-withheld).
  const hostBytes = Object.freeze({
    text(body) {
      const text = taken.hostBytes.text(body);
      if (text === undefined || typeof text === 'string') return text;
      throw Object.assign(new TypeError(`the host's byte reader answered ${text === null ? 'null' : typeof text}, not text`), { code: SCOPE_REFUSED });
    },
  });
  const host = Object.freeze({ url: taken.url, batchUrl: taken.batchUrl, hostBytes, defaultTransport: taken.defaultTransport, readerFault });
  const createPublicationBarrier = () => barrierOver(null, host);
  const createWithholdAllBarrier = (label) => barrierOver(allLabel(label, 'createWithholdAllBarrier'), host);
  return Object.freeze({ createPublicationBarrier, createWithholdAllBarrier });
}

function barrierOver(everything, host) {
  // This barrier's own screens: a pin's per-attempt record (answerTo) is kept by the screen that passed it.
  const { isReadMethod, isBatchPath, pinPathOf, headerValue, screenPinnedWrite, screenPinnedBatch, answerTo, pathnameOf, bodyText } =
    makePublicationPinScreen({ url: host.url, hostBytes: host.hostBytes });
  const { screenWithheldAll } = makeWithholdAllBatch({ url: host.batchUrl });
  // A request's body read as JSON, or null when it is not JSON. The text is read apart from its parse, so a reader's fault is
  // told apart from a body that is not JSON: under 'halt' the fault halts the request (bodyText's typed error); under 'unread'
  // it is a body that could not be read, null, as `JSON.parse(bodyText(req.body))` inside one try read it - the read of the
  // request's own `body` property included.
  const jsonBodyOf = (req) => {
    let text;
    try {
      text = bodyText(req.body);
    } catch (err) {
      if (host.readerFault === READER_FAULTS.HALT) throw err;
      return null;
    }
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };
  // A $batch's body as the publish screen reads it while something is withheld or routed: { text }, or { unread: why it is refused }.
  // `bytes` (support/bytes.js anyBytesView, read once by screenPublish for every kind of hold) are decoded from the slots alone, nothing
  // of the body called, so the text screened is the bytes sent; unreachable bytes are unread, not empty; shared memory may change
  // before the send. Only a body that holds no bytes is asked of the host's reader, whose fault halts typed (see the header).
  const batchBody = (body, bytes) => {
    if (bytes !== null) return bytes.invalid || bytes.shared ? { unread: bytes.shared ? BATCH_SHARED : BATCH_UNREAD } : { text: decodeUtf8(bytes.view, UTF8_MODES.REPLACE) };
    const text = bodyText(body);
    return text === null ? { unread: BATCH_UNREAD } : { text };
  };
  // `table:<name>` / `dashboard:<id>` -> the entry a withhold-all barrier reports and records skips on, made on first use.
  const everyEntries = new Map();
  const everyEntry = (kind, name) => {
    const k = `${kind}:${name}`;
    if (!everyEntries.has(k)) everyEntries.set(k, kind === 'table' ? { table: name, blockedBy: [everything], skipped: [] } : { dashboard: name, blockedBy: [everything], skipped: [] });
    return everyEntries.get(k);
  };
  // table -> { table, blockedBy: [label], skipped: [path] }: blocked for the rest of the run.
  const blocked = new Map();
  // dashboard id -> { dashboard, blockedBy: [label], skipped: [path] }: blocked for the rest of the run.
  const dashboardsBlocked = new Map();
  // token -> { tables: Set, dashboards: Set, label }: withheld while a managed attempt is unproved; `release(token)`
  // ends only that token's hold, so one artifact's success never frees what a sibling holds.
  const holds = new Map();
  // `table:<name>` / `dashboard:<id>` -> the entry a held scope reports and records skips on.
  const heldEntries = new Map();
  // held entry -> [{ family, key, label }]: which of its labels a pending store attempt's hold (hold's `pending`) put there, for the words only.
  const pendingBy = new Map();
  // id -> { tables: Set, dashboards: Set }: the scopes a managed artifact's ids publish (registerKnown; not a block).
  const knownIds = new Map();
  // `type:id` -> table, for owed publish targets ([type, id, names?]) that carry no table of their own.
  const targetTables = new Map();
  // table -> { table, blockedBy: [label], skipped: [path], route: true, wanted }: a ROUTED table (route), one a committed
  // managed group of the store publishes in. Not a withhold: a plain publish of it is refused here and remembered as
  // `wanted`, and the managed publisher (host/managed-scope-publisher.js) sends it through the coverage protocol instead.
  const routes = new Map();
  const skip = (entry, path) => {
    if (path && !entry.skipped.includes(path)) entry.skipped.push(path);
    if (entry.route === true) entry.wanted = true;
  };
  // Pinned creates (pinCreate): each { collection, idField, id, matches, checked, refused, released }. Empty unless a
  // store-backed declared create is being pushed, so every other request skips the pin check entirely.
  const pins = new Set();
  // Whether gateRequest has wrapped a transport (gatesTransport): a pin can only hold where the gate sees the request.
  let gated = false;
  // Each change to what the screens answer is told to a bound explicit gate (publishScreen().watch; engine/gates/barrier-changes.js).
  const { changing, changed, watch } = createChangeTally();
  // The hold a permitted publish is screened past, set only while gatedRequest screens that one request; null otherwise.
  // `exceptRoute` the same way: the permit's own table, which its one request publishes although the table is routed.
  let exceptToken = null;
  let exceptRoute = null;
  const liveHolds = () => [...holds].filter(([t]) => t !== exceptToken).map(([, h]) => h);
  const isHeld = (kind, name) => {
    for (const h of liveHolds()) if ((kind === 'table' ? h.tables : h.dashboards).has(name)) return true;
    return false;
  };
  const heldEntry = (kind, name) => {
    const k = `${kind}:${name}`;
    if (!heldEntries.has(k)) heldEntries.set(k, kind === 'table' ? { table: name, blockedBy: [], skipped: [] } : { dashboard: name, blockedBy: [], skipped: [] });
    const entry = heldEntries.get(k);
    for (const h of liveHolds()) if ((kind === 'table' ? h.tables : h.dashboards).has(name) && h.label && !entry.blockedBy.includes(h.label)) { entry.blockedBy.push(h.label); if (h.pending) pendingBy.set(entry, [...(pendingBy.get(entry) || []), { ...h.pending, label: h.label }]); }
    return entry;
  };
  // The entry that withholds a table or dashboard now - a run-long block, else a live hold - or undefined.
  const withholdEntry = (table) => {
    const t = tableKey(table);
    if (everything !== null && t) return everyEntry('table', t);
    return blocked.get(t) || (t && isHeld('table', t) ? heldEntry('table', t) : undefined);
  };
  const routedNow = () => [...routes.keys()].filter((t) => t !== exceptRoute);
  // The entry that stops a PLAIN publish of a table now: a withhold, else a route - or undefined.
  const tableEntry = (table) => {
    const t = tableKey(table);
    return withholdEntry(t) || (t && t !== exceptRoute ? routes.get(t) : undefined);
  };
  const dashboardEntry = (id) => {
    const d = dashboardKey(id);
    if (everything !== null && d) return everyEntry('dashboard', d);
    return dashboardsBlocked.get(d) || (d && isHeld('dashboard', d) ? heldEntry('dashboard', d) : undefined);
  };
  const activeTables = () => {
    const list = [...blocked.keys()];
    for (const h of liveHolds()) for (const t of h.tables) if (!list.includes(t)) list.push(t);
    return list;
  };
  const activeDashboards = () => {
    const list = [...dashboardsBlocked.keys()];
    for (const h of liveHolds()) for (const d of h.dashboards) if (!list.includes(d)) list.push(d);
    return list;
  };
  // The pending store attempts (each hold's display-only pending, publication-withheld-text.js) that alone withhold every one of `tables`,
  // or null when a run-long block, a hold with no such attempt, or a withhold-all barrier withholds any of them: only the words follow it.
  const pendingOwners = (tables) => {
    const out = [];
    for (const t of tables) {
      const hs = liveHolds().filter((h) => h.tables.has(t));
      if (everything !== null || blocked.has(t) || !hs.length || hs.some((h) => !h.pending)) return null;
      for (const h of hs) if (!out.includes(h.pending)) out.push(h.pending);
    }
    return out;
  };
  // Whether anything is withheld. While nothing is, the app check answers ok.
  const anyActive = () => everything !== null || blocked.size > 0 || dashboardsBlocked.size > 0 || liveHolds().some((h) => h.tables.size || h.dashboards.size);
  // Whether a plain publish can be stopped at all: a withhold or a route. While neither is, every publish check below
  // answers exactly what it was given - a build with no managed store and no failure sends the same requests as before.
  const anyGated = () => anyActive() || routedNow().length > 0;
  const scopesOf = (scopes) => {
    const out = { tables: new Set(), dashboards: new Set() };
    for (const s of Array.isArray(scopes) ? scopes : [scopes]) {
      if (!s || typeof s !== 'object') continue;
      if (s.type === 'table' && tableKey(s.table)) out.tables.add(tableKey(s.table));
      if (s.type === 'dashboard' && dashboardKey(s.id)) out.dashboards.add(dashboardKey(s.id));
    }
    return out;
  };

  const barrier = {
    /** True once any table or dashboard is blocked or held. */
    get active() {
      return anyActive();
    },
    /** Block `table` because `label` ended refused or unknown with saved or possibly-saved state. */
    block(table, label) {
      return changing(() => {
        const t = tableKey(table);
        if (!t) return false;
        if (addLabelled(blocked, t, () => ({ table: t, blockedBy: [], skipped: [] }), label)) changed();
        return true;
      });
    },
    /**
     * Note one declared artifact's settled FeatureResult. A clean result, or one whose refusal/unknown
     * came before anything was sent (no `pendingPublish` entry), blocks nothing. Returns the tables
     * this result blocked. Declared dashboards are not noted here: runManagedFeature quarantines a
     * known dashboard's id when it stops, a preflight stop included (see the header).
     */
    noteResult(result, label) {
      if (!result) return [];
      if (!(result.refused || []).length && !(result.unknown || []).length) return [];
      const codes = [...(result.refused || []), ...(result.unknown || [])].map((x) => x && x.code).filter(Boolean);
      const what = codes.length ? `${label} (${[...new Set(codes)].join(', ')})` : String(label || 'a declared artifact');
      const tables = [];
      for (const p of result.pendingPublish || []) {
        const t = tableKey(p && p.scope && p.scope.table);
        if (t && barrier.block(t, what) && !tables.includes(t)) tables.push(t);
      }
      return tables;
    },
    /** Whether `table` is blocked or held; a routed one is not (route). Only an ordinary barrier notes live holds' labels here. */
    blocks(table) {
      if (everything !== null) return !!tableKey(table);
      return !!withholdEntry(table);
    },
    /** The blocked and held tables, in the order they were blocked. */
    blockedTables() {
      return activeTables();
    },
    /** May `table` be published by `path`? A refusal is recorded against the table as skipped by `path`. */
    allow(table, path) {
      const entry = tableEntry(table);
      if (!entry) return true;
      skip(entry, path);
      return false;
    },
    /** The tables of `tables` that may be published by `path`, in their order; the list itself when nothing is blocked. */
    allowTables(tables, path) {
      const list = Array.isArray(tables) ? tables : [...(tables || [])];
      if (!anyGated()) return list;
      return list.filter((t) => barrier.allow(t, path));
    },
    /** Remember that the owed publish `target` ([type, id, names?]) publishes `table`. */
    noteTarget(table, target) {
      changing(() => {
        const t = tableKey(table);
        if (!t || !Array.isArray(target) || !target[0] || !target[1]) return;
        const key = `${target[0]}:${String(target[1]).toLowerCase()}`;
        if (targetTables.get(key) !== t) { targetTables.set(key, t); changed(); }
      });
    },
    /**
     * May the owed publish `target` run? False when the table it was noted for is blocked, when it is a dashboard whose
     * id is blocked or held, or when its id was registered (registerKnown) for a scope that is.
     */
    allowTarget(target, path) {
      if (!anyGated() || !Array.isArray(target)) return true;
      const id = String(target[1]).toLowerCase();
      if (target[0] === 'dashboard') {
        const entry = dashboardEntry(id);
        if (entry) { skip(entry, path); return false; }
      }
      const t = targetTables.get(`${target[0]}:${id}`);
      if (t && !barrier.allow(t, path)) return false;
      const known = knownIds.get(dashboardKey(id));
      if (known) {
        let ok = true;
        for (const k of known.tables) if (!barrier.allow(k, path)) ok = false;
        for (const d of known.dashboards) {
          const entry = dashboardEntry(d);
          if (entry) { skip(entry, path); ok = false; }
        }
        return ok;
      }
      return true;
    },
    /**
     * May the MANAGED publish of `scope` ({ type: 'table', table } or { type: 'dashboard', id }) run? Records a refusal as
     * allow does. Its caller is the managed coverage protocol (publishManagedScope), so a route - which hands a plain
     * publish to that protocol - does not stop it; every block and hold does.
     */
    allowScope(scope, path) {
      if (scope && scope.type === 'dashboard') {
        const entry = dashboardEntry(scope.id);
        if (!entry) return true;
        skip(entry, path);
        return false;
      }
      const entry = withholdEntry(scope && scope.table);
      if (!entry) return true;
      skip(entry, path);
      return false;
    },
    /**
     * Route `table`: a committed managed group of the store publishes in it, so only the managed coverage protocol may
     * put its saved layer live (host/managed-scope-publisher.js). From now on a plain publish of the table - allow,
     * allowTables, allowTarget, a publish request at send - is refused and remembered as wanted (routedWanted), and the
     * managed publisher sends it. A route is not a withhold: it is not reported (withheld), is no block (blocks,
     * blockedTables) and does not stop an app write (checkAppWrite).
     */
    route(table, label) {
      return changing(() => {
        const t = tableKey(table);
        if (!t) return false;
        if (addLabelled(routes, t, () => ({ table: t, blockedBy: [], skipped: [], route: true, wanted: false }), label)) changed();
        return true;
      });
    },
    /** The routed tables, in the order they were routed. */
    routedTables() {
      return [...routes.keys()];
    },
    /** The routed tables a plain publish asked for since they were last paid (routePaid), in route order. */
    routedWanted() {
      return [...routes.values()].filter((e) => e.wanted).map((e) => e.table);
    },
    /** The managed publisher settled `table`: what plain publishes wanted of it is paid. */
    routePaid(table) {
      const entry = routes.get(tableKey(table));
      if (entry) entry.wanted = false;
    },
    /** Withhold EVERY table and dashboard under `label` from now on, for a caller whose bound transport cannot swap barriers (host/teardown-apply.js); it only widens. */
    withholdAll(label) { allLabel(label, 'withholdAll'); changing(() => { if (everything === null) { everything = label; changed(); } }); },
    /** Block one scope for the rest of the run, because `label` may have left it saved and unproved. */
    blockScope(scope, label) {
      return changing(() => {
        if (scope && scope.type === 'dashboard') {
          const d = dashboardKey(scope.id);
          if (!d) return false;
          if (addLabelled(dashboardsBlocked, d, () => ({ dashboard: d, blockedBy: [], skipped: [] }), label)) changed();
          return true;
        }
        return barrier.block(scope && scope.table, label);
      });
    },
    /**
     * Remember which scopes the ids of a managed artifact publish (a form id -> its table, a dashboard id -> itself).
     * Not a block: a registered scope stays publishable until something holds or blocks it.
     */
    registerKnown(scopes, ids) {
      changing(() => {
        const { tables, dashboards } = scopesOf(scopes || []);
        for (const raw of ids || []) {
          const id = dashboardKey(String(raw));
          if (!id) continue;
          const entry = knownIds.get(id) || { tables: new Set(), dashboards: new Set() };
          if (addScopes(entry, tables, dashboards) || !knownIds.has(id)) changed();
          knownIds.set(id, entry);
        }
      });
    },
    /** Withhold `scopes` under `token` until `release(token)`: a managed attempt that is not yet proved and committed. */
    hold(token, scopes, ids, label) {
      if (!token) throw new TypeError('hold: a token is required');
      changing(() => {
        barrier.registerKnown(scopes, ids);
        const { tables, dashboards } = scopesOf(scopes || []);
        const h = holds.get(token) || { tables: new Set(), dashboards: new Set(), label: label || 'a managed artifact that is not yet proved', id: Object.freeze({}), pending: (scopes && scopes[PENDING_OWNER]) || null };
        if (addScopes(h, tables, dashboards) || !holds.has(token)) changed();
        holds.set(token, h);
      });
    },
    /** End the hold of `token` only. Run-long blocks and other tokens' holds stay. */
    release(token) {
      return changing(() => (holds.delete(token) ? (changed(), true) : false));
    },
    /** Block `scopes` for the rest of the run: a required failure (preflight, proof, membership, creation record). */
    quarantine(scopes, ids, label) {
      changing(() => {
        barrier.registerKnown(scopes, ids);
        for (const s of Array.isArray(scopes) ? scopes : [scopes]) barrier.blockScope(s, label);
      });
    },
    /** What was withheld: [{ table, blockedBy: [label], skipped: [path] }] and [{ dashboard, ... }], copies; a table's non-enumerable `pending` names the pending attempts among its labels, each `live` while its hold is, for its words only. */
    withheld() {
      // A withhold-all barrier withholds each table and dashboard under its one label: what it reports is each it met.
      if (everything !== null) return [...everyEntries.values()].map((e) => (e.table ? { table: e.table, blockedBy: e.blockedBy.slice(), skipped: e.skipped.slice() } : { dashboard: e.dashboard, blockedBy: e.blockedBy.slice(), skipped: e.skipped.slice() }));
      const out = [];
      for (const t of activeTables()) {
        const e = withholdEntry(t);
        out.push(Object.defineProperty({ table: e.table, blockedBy: e.blockedBy.slice(), skipped: e.skipped.slice() }, 'pending', { value: pendingBy.has(e) ? pendingBy.get(e).map((p) => ({ ...p, live: liveHolds().some((h) => h.label === p.label && h.tables.has(t)) })) : null }));
      }
      for (const d of activeDashboards()) {
        const e = dashboardEntry(d);
        out.push({ dashboard: e.dashboard, blockedBy: e.blockedBy.slice(), skipped: e.skipped.slice() });
      }
      return out;
    },
    /**
     * Wrap the HTTP transport (`request` of createAzHttpClient, host/sdk-http-client.js; makeRequest by
     * default) so that a publish naming a blocked table is checked at the moment it is dispatched. A
     * PublishXml is sent without the blocked tables' `entity` elements, or not at all when nothing else is
     * left in it; a publish of everything, a `$batch` that holds a publish of a blocked table, or a `$batch` whose
     * body cannot be read, is not sent. Every other request, and every request while nothing is blocked,
     * goes to the transport as it came. With nothing blocked an unscoped request's body is not read; a scoped
     * `$batch` POST's may be, once, by the host's reader, to learn whether it is a publish a permit is asked about.
     */
    gateRequest(request = host.defaultTransport()) {
      if (typeof request !== 'function') throw new TypeError('gateRequest: the transport to wrap must be a function');
      gated = true;
      const onward = (req) => {
        // The raw request carries the scope its client call was sent under (engine/transport/http-client.js withRequestScope).
        const { permit, answer } = permitFor(req, barrier, permits.read(), isPublish);
        if (answer) return Promise.resolve(answer);
        if (permit) return permitted(permit, req, request);
        if (!anyGated()) return request(req);
        const screened = screenPublish(req);
        return screened.answer ? Promise.resolve(screened.answer) : request(screened.req);
      };
      return function gatedRequest(req) {
        if (!pins.size) return onward(req);
        const before = new Map([...pins].map((p) => [p, p.checked]));
        const pinned = screenPins(req);
        if (pinned) return Promise.resolve(pinned);
        // The create a pin let through: its owner is told the TRANSPORT's answer of that one physical send (`onAnswer`), never a client's or SDK's.
        const passed = [...pins].find((p) => p.checked && !before.get(p) && typeof p.onAnswer === 'function');
        if (!passed) return onward(req);
        return new Promise((resolve) => resolve(onward(req))).then((res) => { passed.onAnswer(res || {}); return res; }, (err) => { passed.onAnswer({ error: err }); throw err; });
      };
    },
    /** Whether a transport is gated by this barrier (gateRequest was called): a pinCreate holds only then. */
    gatesTransport() {
      return gated;
    },
    /**
     * The create-pin screen of gateRequest on its own, for a transport the explicit write gates compose
     * (engine/gates/create-run.js): `(req) =>` the 409 answer of a request a pin stops, or null to send it. It is the same
     * check gateRequest makes first, without the publish permit (which gateRequest reads from the request's scope; the explicit
     * route's dispatch facets hold their own). Asking for it gates the transport (gatesTransport), as gateRequest does. `answerTo`: publication-pin-screen.js's.
     */
    pinScreen() {
      gated = true;
      return Object.assign((req, attempt = undefined) => (pins.size ? screenPins(req, attempt) : null), { answerTo });
    },
    /**
     * The publication screen of gateRequest on its own, for the explicit write gates' dispatch facets
     * (engine/gates/dispatch-facets.js), which hold the send permit themselves instead of in this module's permit carrier
     * and decide a permitted publish in permitted's order. Asking for it gates the transport, as gateRequest does. Answers a
     * frozen port: `isPublish(req)`; `targets(req)` (permitTargets); `own(scope)` the permit's scope as withSendPermit names
     * it; `screen(req, except)` the ordinary screen ({ req }, { answer }, or { answer, cut, of } for a publish of nothing) or,
     * with `except` ({ token, own }), permitted's screen past a permit's own hold ({ req, hit } or { answer }); the answers
     * `sentOnce(own)`, `refused(own, targets)`, `withheld(own)`; `cutFor(req)`, the cut it recorded for `req` (createCutRecord);
     * `watch(tell)`, told 'changing'/'changed' around each change of its state, answers the read-only cell `open` (createChangeTally);
     * `ordinaryHold(token, id)` an opaque identity of the hold under `token` iff it holds that one dashboard and nothing else, else null
     * (a hold released and placed again under the same strings is another identity; it reads the hold, never hands its sets out).
     */
    publishScreen() {
      gated = true;
      const cuts = createCutRecord();
      return Object.freeze({
        isPublish,
        targets: permitTargets,
        own: permitOwn,
        screen(req, except) {
          if (!except) return anyGated() ? cuts.evidenced(screenPublish(req), req) : { req };
          exceptToken = except.token;
          exceptRoute = except.own;
          try {
            return anyGated() ? cuts.evidenced(screenPublish(req), req) : { req, hit: [] };
          } finally {
            exceptToken = null;
            exceptRoute = null;
          }
        },
        sentOnce: permitSentOnceAnswer, refused: permitRefusedAnswer, withheld: permitWithheldAnswer,
        cutFor: cuts.cutFor, watch,
        ordinaryHold: (token, id) => { const h = holds.get(token); return h && !h.tables.size && h.dashboards.size === 1 && h.dashboards.has(dashboardKey(id)) ? h.id : null; },
      });
    },
    /**
     * Pin the one create request of a row (see the header, "create pins"): until `release()`, a POST to `/<collection>`
     * whose JSON body names `id` in `idField` is sent only when `matches(body)` answers true; every other write that
     * touches the row - a different create body, a body that does not parse, a POST to that collection that names no id,
     * a PATCH, PUT or DELETE of the row or of anything below it, a write whose body names the id, a `$batch` with a part
     * that touches it or that cannot be read - is answered 409 `create-local-draft-changed` here, unsent, and the pin is
     * marked `refused`. A request that passed is marked `checked`. Answers the pin: { checked, refused, release() }; each
     * pin is its own, and its release ends that pin only.
     */
    pinCreate({ collection, idField, id, matches, onAnswer, perAttempt } = {}) {
      const key = guidKey(id);
      if (typeof collection !== 'string' || !/^[a-z_][a-z0-9_]*$/i.test(collection) || typeof idField !== 'string' || !idField || !key || typeof matches !== 'function') {
        throw new TypeError('pinCreate: a collection, an id field, an id and a body check are required');
      }
      const pin = { collection: collection.toLowerCase(), idField, id: key, compact: key.replace(/-/g, ''), matches, onAnswer, checked: false, refused: false, perAttempt: perAttempt === true };
      changing(() => { pins.add(pin); changed(); });
      pin.release = () => { changing(() => { if (pins.delete(pin)) changed(); }); };
      return pin;
    },
    /**
     * Run `fn` with a send permit for one managed publication (see the header): `token` is the hold the publication
     * placed on `scope` ({ type: 'table', table } / { type: 'dashboard', id }); `onDispatch()` is called synchronously
     * just before the one publish request is sent, and may throw to stop it (the permit stays spent: nothing more is
     * sent under it); `onWithheld()` when the request is not
     * sent because the scope is withheld by something else; `onRefused()` once, when a request is refused unsent because its
     * publish targets are not exactly `scope` (the permit is refused for good before it is told). Answers what `fn` answers.
     * Nothing carries a permit to `fn` but a view (sendPermitFacets): its arguments are checked as before, then it throws
     * RUN_SCOPE_MISSING before `fn` runs, nothing sent.
     */
    withSendPermit(args = {}, fn) {
      return permits.run(permitRecord(barrier, args, 'withSendPermit', ', onDispatch and the publish to run are', typeof fn === 'function'), fn);
    },
    /** The explicit form of withSendPermit, same arguments without `fn`: `{ facets, end }` (engine/gates/publication-permits.js permitFacets). */
    sendPermitFacets(args = {}) {
      return permitFacets(barrier, args);
    },
    /**
     * May the build write or publish the app? `added`: the tables whose Main forms this write adds;
     * `held`: the tables whose forms or charts the app holds on the server (a Set or array), or
     * undefined when that could not be read; `existingApp`: whether the app exists on the server. An
     * app publish puts live what the app holds, so an app that holds or adds a form of a blocked table -
     * or an existing app whose holdings could not be read while a table is blocked - is not written:
     * { ok: false, tables, unknownHoldings, blockedBy }, recorded against each table as skipped by the
     * app write. { ok: true } otherwise, and always while nothing is blocked.
     *
     * Dashboards the same way: `addedDashboards`, the dashboard ids this write adds; `heldDashboards`, the ids the app
     * holds (undefined when unread). An app that holds or adds a blocked or held dashboard, or an existing app whose
     * dashboards could not be read while any dashboard is withheld, is not written; the verdict then also lists
     * `dashboards`.
     */
    checkAppWrite({ added = [], held, existingApp = false, addedDashboards = [], heldDashboards } = {}) {
      if (!anyActive()) return { ok: true };
      const heldList = held instanceof Set || Array.isArray(held) ? [...held] : null;
      const tables = [];
      for (const name of [...(added || []), ...(heldList || [])]) {
        const entry = withholdEntry(name);
        if (entry && !tables.includes(entry.table)) tables.push(entry.table);
      }
      const heldDashList = heldDashboards instanceof Set || Array.isArray(heldDashboards) ? [...heldDashboards] : null;
      const dashboards = [];
      for (const id of [...(addedDashboards || []), ...(heldDashList || [])]) {
        const entry = dashboardEntry(id);
        if (entry && !dashboards.includes(entry.dashboard)) dashboards.push(entry.dashboard);
      }
      const withheldTables = activeTables();
      const withheldDashboards = activeDashboards();
      const unknownTables = !tables.length && !!existingApp && !heldList && withheldTables.length > 0;
      const unknownDashboards = !dashboards.length && !!existingApp && !heldDashList && withheldDashboards.length > 0;
      if (!tables.length && !dashboards.length && !unknownTables && !unknownDashboards) return { ok: true };
      const hit = tables.length ? tables : unknownTables ? withheldTables : [];
      const hitDashboards = dashboards.length ? dashboards : unknownDashboards ? withheldDashboards : [];
      const blockedBy = [];
      const note = (entry) => {
        skip(entry, APP_WRITE);
        for (const label of entry.blockedBy) if (!blockedBy.includes(label)) blockedBy.push(label);
      };
      for (const t of hit) note(withholdEntry(t));
      for (const d of hitDashboards) note(dashboardEntry(d));
      const verdict = { ok: false, tables: hit, unknownHoldings: unknownTables || unknownDashboards, blockedBy };
      if (hitDashboards.length) verdict.dashboards = hitDashboards;
      // Not enumerable: what the verdict decides and how it compares stay as they were; only describeWithheldApp reads it.
      const owners = hitDashboards.length ? null : pendingOwners(hit);
      if (owners) Object.defineProperty(verdict, 'pending', { value: owners });
      return verdict;
    },
  };

  // A request a pinned create stops (pinCreate), or null to go on. A request is read as the transport carries it, text
  // (makeRequest's { method, url, headers, body }). The one request a pin lets through is the row's create, e.g.
  //   POST https://contoso.crm.dynamics.com/api/data/v9.2/savedqueries?$select=savedqueryid
  //   {"name":"Declared Items","fetchxml":"<fetch ...>","layoutxml":"<grid ...>","returnedtypecode":"contoso_item","querytype":0,"savedqueryid":"a1d1e2a3-..."}
  // and every other write that touches the row is refused, among them the PATCH the SDK pushes instead once another process
  // has saved the draft:
  //   PATCH https://contoso.crm.dynamics.com/api/data/v9.2/savedqueries(a1d1e2a3-...)?$select=savedqueryid
  // Reads (GET, HEAD) are never stopped: they change nothing, and the push and the proof read the row.
  function screenPins(req, attempt) {
    const method = String((req && req.method) || 'GET').toUpperCase();
    if (isReadMethod(method)) return null;
    const path = pinPathOf(req && req.url);
    const text = bodyText(req && req.body);
    for (const pin of pins) {
      const why = path !== undefined && isBatchPath(path)
        ? screenPinnedBatch(pin, text, headerValue(req && req.headers, 'content-type'))
        : screenPinnedWrite(pin, method, path, text, false, attempt);
      if (why) return refusePin(pin, why);
    }
    return null;
  }

  // The 409 a pinned create is refused with, before the transport: a final status (host/retry-policy.js), so the client
  // does not send it again, and the attempt send observer inside the gate never counts it as dispatched.
  function refusePin(pin, what) {
    pin.refused = true;
    return {
      statusCode: 409,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ error: { code: 'create-local-draft-changed', message: `${what} at ${pin.id} was not sent: the create of that row is pinned to the draft this build made` } }),
    };
  }

  function isPublish(req) {
    if (String((req && req.method) || 'GET').toUpperCase() !== 'POST') return false;
    const path = pathnameOf(req.url);
    if (PUBLISH_XML.test(path) || PUBLISH_ALL_XML.test(path)) return true;
    if (!BATCH.test(path)) return false;
    const text = bodyText(req.body);
    return text === null || /Publish(?:All)?Xml/i.test(text);
  }

  // A request under a permit that a port halted after the permit saw it (see the header, "The host's part"): the permit is refused
  // for good before the caller is told, once, so a throwing onRefused cannot leave it live.
  function refuseHalted(permit) {
    const first = !permit.refused;
    permit.refused = true;
    if (first && typeof permit.onRefused === 'function') permit.onRefused();
  }

  // A publish request inside a send permit: screened past the permit's own hold only, sent at most once, with the
  // dispatch recorded by `onDispatch` at the moment it is sent. Before anything else, its complete publish target set
  // must be exactly the permit's one scope (permitTargets): a publish of everything, of another scope, of the scope plus
  // anything more, or a request whose targets cannot be read is refused unsent - `onRefused()` is told, `onDispatch`
  // never runs, and every later publish request under the permit is refused too. A request that would not publish the
  // permit's own scope (something else withholds it) is not sent at all - not even the rest of it - so the publication
  // is either sent whole or recorded withheld, never half of each.
  // Each callback is the caller's code and may throw (its journal or report write failed), and the caller may swallow
  // that and publish again. So the permit's state is decided BEFORE the callback runs, and a throw never undoes it: the
  // refusal is sticky before `onRefused()` is told (told once), and the permit is spent before `onDispatch()` runs. A
  // throwing `onDispatch` is ambiguous - its journal write may have landed before it failed - so the permit is never
  // refunded: nothing is sent for it, and any later publish under it is answered "sent once".
  function permitted(permit, req, request) {
    if (permit.dispatched) return Promise.resolve(permitSentOnceAnswer(permit.own));
    let targets;
    try {
      targets = permit.refused ? null : permitTargets(req);
    } catch (halt) {
      // A host port could not read the request (its address or its body: a typed gate-scope-refused halt). Its targets are
      // unknown, so the permit is refused for good as for a request it cannot read, and the request halts with the port's
      // error rather than the refusal's 409, so the caller sees why. (permitTargets runs only on a permit not yet refused.)
      refuseHalted(permit);
      throw halt;
    }
    if (!targets || targets.length !== 1 || targets[0] !== permit.own) {
      const first = !permit.refused;
      permit.refused = true;
      if (first && typeof permit.onRefused === 'function') permit.onRefused();
      return Promise.resolve(permitRefusedAnswer(permit.own, targets));
    }
    let screened;
    try {
      exceptToken = permit.token;
      exceptRoute = permit.own;
      try {
        screened = anyGated() ? screenPublish(req) : { req, hit: [] };
      } finally {
        exceptToken = null;
        exceptRoute = null;
      }
    } catch (halt) {
      // The same request, read again past the permit's own hold, could not be read this time: refused as above. Only the
      // screen's own reading is caught; the transport the request may go to below is called outside it.
      refuseHalted(permit);
      throw halt;
    }
    if (screened.answer || (screened.hit || []).includes(permit.own)) {
      if (typeof permit.onWithheld === 'function') permit.onWithheld();
      return Promise.resolve(screened.answer || permitWithheldAnswer(permit.own));
    }
    permit.dispatched = true;
    try {
      permit.onDispatch();
    } catch (e) {
      return Promise.reject(e);
    }
    return request(screened.req);
  }

  // The complete publish target set of one request, in the names a permit's own scope is written in (`account`,
  // `dashboard <id>`), or null when it cannot be read whole. Only a PublishXml is read; a PublishAllXml publishes
  // everything and a $batch is a change set of parts, so both are null. See parameterTargets for the subset read.
  function permitTargets(req) {
    if (!PUBLISH_XML.test(pathnameOf(req && req.url))) return null;
    const payload = jsonBodyOf(req);
    if (!payload || typeof payload.ParameterXml !== 'string') return null;
    return parameterTargets(payload.ParameterXml);
  }

  // The synchronous check of one request at dispatch (gateRequest). Returns { req } to send (the same
  // object when it names no blocked table or dashboard; `hit` lists what was cut from a PublishXml) or
  // { answer } for a request that is not sent.
  function screenPublish(req) {
    if (String((req && req.method) || 'GET').toUpperCase() !== 'POST') return { req };
    const path = pathnameOf(req.url);
    // Each withheld scope's name (tables, then `dashboard <id>`), read only; `all` also records each as skipped at send (a route wanted).
    const withheldNames = () => [...new Set([...activeTables(), ...routedNow()])].concat(activeDashboards().map((d) => `dashboard ${d}`));
    const all = () => {
      for (const t of [...new Set([...activeTables(), ...routedNow()])]) skip(tableEntry(t), AT_SEND);
      for (const d of activeDashboards()) skip(dashboardEntry(d), AT_SEND);
      return withheldNames();
    };
    if (PUBLISH_ALL_XML.test(path)) {
      const tables = all();
      return { answer: withheldAnswer(false, `a publish of every table was not sent: the publish of ${tables.join(', ')} is withheld in this run`) };
    }
    // Under withhold-all, a PublishXml and a `$batch` are read by one bounded reading (host/withhold-all-batch.js); a `$batch` first
    // passes the slot check every kind of hold makes, so unreachable or shared bytes are refused before it.
    const isBatch = BATCH.test(path), bytes = isBatch ? anyBytesView(req.body) : null;
    const batchUnread = (why) => ({ answer: withheldAnswer(false, `a batch whose body ${why} was not sent: the publish of ${withheldNames().join(', ')} is withheld in this run`) });
    if (everything !== null && isBatch && bytes !== null && (bytes.invalid || bytes.shared)) return batchUnread(batchBody(req.body, bytes).unread);
    if (everything !== null && (isBatch || PUBLISH_XML.test(path))) return screenWithheldAll(req, isBatch, all, withheldAllKinds);
    if (isBatch) {
      const body = batchBody(req.body, bytes);
      // Unread, so not shown not to publish a withheld table, and sent whole or not at all: not sent. No publish is shown in it, so
      // nothing is recorded skipped and no routed table is made wanted (routedWanted).
      if (body.unread) return batchUnread(body.unread);
      const { text } = body;
      if (!/Publish(?:All)?Xml/i.test(text)) return { req };
      // A change set is sent whole or not at all, so one that publishes a blocked table is not sent.
      const tables = /PublishAllXml/i.test(text) ? all() : namedBlocked(text);
      if (!tables.length) return { req };
      return { answer: withheldAnswer(false, `a batch that publishes ${tables.join(', ')} was not sent: the publish of those tables is withheld in this run`) };
    }
    if (!PUBLISH_XML.test(path)) return { req };

    const payload = jsonBodyOf(req);
    // Unreadable, so it cannot be shown not to name a blocked table: fail closed.
    if (!payload || typeof payload.ParameterXml !== 'string') {
      const tables = all();
      return { answer: withheldAnswer(false, `a publish request that could not be read was not sent: the publish of ${tables.join(', ')} is withheld in this run`) };
    }
    // Kept in a set: in an array each name was looked up among all those before it (11,000 held names took a second).
    const named = new Set();
    const cutTables = payload.ParameterXml.replace(ENTITY_ELEMENT, (whole, name) => {
      const entry = tableEntry(name);
      if (!entry) return whole;
      skip(entry, AT_SEND);
      named.add(entry.table);
      return '';
    });
    const cut = cutTables.replace(DASHBOARD_ELEMENT, (whole, id) => {
      const entry = dashboardEntry(id);
      if (!entry) return whole;
      skip(entry, AT_SEND);
      named.add(`dashboard ${entry.dashboard}`);
      return '';
    });
    const hit = [...named];
    if (!hit.length) return { req, hit };
    const xml = cut.replace(/<entities>\s*<\/entities>/gi, '').replace(/<dashboards>\s*<\/dashboards>/gi, '');
    if (!withoutEmptyElements(xml).trim()) return { answer: withheldAnswer(true), hit };
    const body = JSON.stringify({ ...payload, ParameterXml: xml });
    const headers = { ...((req && req.headers) || {}) };
    for (const name of Object.keys(headers)) if (name.toLowerCase() === 'content-length') headers[name] = String(utf8ByteLength(body));
    // The trimmed publish is a new request object: it is sent in the scope of the one it trims, which a copy alone would lose.
    return { req: transferRequestScope(req, { ...req, headers, body }), hit };
  }

  // Each target of a publish read whole ('account', 'dashboard <id>', no repeats) recorded as skipped at send: the names withheld.
  function withholdTargets(targets) {
    const hit = [];
    for (const target of targets) {
      const d = /^dashboard (.+)$/.exec(target);
      const entry = d ? dashboardEntry(d[1]) : tableEntry(target);
      if (entry) { skip(entry, AT_SEND); hit.push(entry.dashboard ? `dashboard ${entry.dashboard}` : entry.table); }
    }
    return hit;
  }

  const withheldAllKinds = Object.freeze({ isPublishAll: (path) => PUBLISH_ALL_XML.test(path), isPublishXml: (path) => PUBLISH_XML.test(path), withhold: (targets) => withholdTargets(targets) });

  function namedBlocked(text) {
    const tables = new Set();
    for (const m of String(text).matchAll(ENTITY_ELEMENT)) {
      const entry = tableEntry(m[1]);
      if (entry && !tables.has(entry.table)) {
        skip(entry, AT_SEND);
        tables.add(entry.table);
      }
    }
    for (const m of String(text).matchAll(DASHBOARD_ELEMENT)) {
      const entry = dashboardEntry(m[1]);
      if (entry && !tables.has(`dashboard ${entry.dashboard}`)) {
        skip(entry, AT_SEND);
        tables.add(`dashboard ${entry.dashboard}`);
      }
    }
    return [...tables];
  }

  return barrier;
}

// The words for what was withheld (publication-withheld-text.js) are still exported from here, where their callers take them.
module.exports = { makePublicationBarriers, describeWithheld, describeWithheldApp, READER_FAULTS };
