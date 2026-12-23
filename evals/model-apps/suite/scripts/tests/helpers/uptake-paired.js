'use strict';
// The paired harness of sdk-uptake-observable-changes.test.js: one fixture is run over the parent's SDK (helpers/uptake-parent-bundle.js)
// and over the vendored one, and each run is recorded as one observation. It holds what the harness observes, in the form it
// observes it - not every byte that crossed a boundary:
//   requests  each call the plugin's HTTP client makes to its `request` seam, in order: the method, the request target exactly as
//             the client was handed it (the URL with only the org's origin taken off, so its API version, its escapes and its query
//             are kept as written), each header value as a string, the body as text (a buffer read as UTF-8, an object as its JSON)
//             and the status it was answered with. They are recorded at that seam, BEFORE
//             any fault a case puts there, so a request a fault answers in place of the org is still recorded; a request a case's
//             `client` answers itself, without that seam, is not.
//   outcome   the runner's answer (or what it threw: its code and message).
//   files     every file left in the app folder, by its path, with its content read as UTF-8 (a JSON file parsed, so a difference has a
//             place in it).
//   rows      every field of every row the org holds at the end, in the seed's order.
//   log       what a case's callbacks and getters appended, in order.
// Each is compared after `normalise` below.
// Only what differs between two runs of one side is normalised out (`normalise`). A case names the places it admits (`diffPaths`);
// the observations must be equal everywhere else, element by element: two lists are compared at each index both have, and each index
// only one side has is a place of its own, so a request, file or row that changed, appeared or went away is a difference no case
// admitted. What the harness does not see - the org's own state other than its rows, and what happens after the runner answers - it
// does not compare.
//
// Two ways to make the SDK a run uses:
//   bare     the core loaded in a strict realm with no host globals (engine/tests/helpers/strict-realm.js), its connection bound with a
//            host record the case writes (the SDK's `host` option). The plugin never binds a data fix this way: the command line's
//            SDK is scripts/host/sdk-bundle.js's, which hands a data fix's session no host record (only an apply's two build bases and
//            its page backend opt in to a record of the digest alone, engine/transport/sdk-facade.js `hostHash`), so every case on this path is SDK-only,
//            and that binding is its exclusion witness.
//   bundle   the whole bundle (adapters, core) behind the plugin's own facade (engine/transport/sdk-facade.js createMakerSdkFactory),
//            as scripts/host/sdk-bundle.js makes it, over the plugin's HTTP client (host/sdk-http-client.js createAzHttpClient):
//            the binding a data fix runs on. A fault there is put where a reply enters the plugin: the client's `request`.
const fs = require('node:fs');
const path = require('node:path');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const runner = require('../../../../../../plugins/model-apps/scripts/host/data-fix-runner.js');
const { ORIGIN, createDataFixOrg } = require('./data-fix-org.js');
const { createStrictRealm } = require('../../../engine/tests/helpers/strict-realm.js');
const { loadBare } = require('./bare-context.js');
const { CORE, readVerifiedCore } = require('./sdk-host-bootstrap.js');
const { requireParentFiles, requireParent } = require('./uptake-parent-bundle.js');
const { today } = require('./push-result-bundles.js');
const { makeTempDir } = require('./temp-dirs.js');

const SIDES = Object.freeze(['old', 'new']);
const REQUEST = Object.freeze({ table: 'contoso_ticket', filter: "contoso_status eq 'open'", set: { contoso_note: 'fixed' }, maxRows: 10 });
// The fixed clock of a host record: its ISO form is kept in an observation; any other time (the runner's own clock) is not.
const FIXED_NOW = 1700000000000;
const FIXED_ISO = new Date(FIXED_NOW).toISOString();

function loadCore(file, text) {
  const realm = createStrictRealm({ mode: 'record', keep: ['Function', 'globalThis'], codeFromStrings: true });
  realm.register(file, 'sdk');
  return loadBare({ files: [file], context: realm.context, readFile: () => text }).exports;
}
let bare;
/** Each side's core, loaded bare: `{ old, new }`. */
function bareCores() {
  if (!bare) {
    const parent = requireParentFiles();
    bare = { old: loadCore(parent.coreFile, parent.coreText), new: loadCore(CORE, readVerifiedCore()) };
  }
  return bare;
}
/** Each side's whole bundle behind the plugin's facade: `{ old, new }`. */
const bundles = () => ({ old: requireParent(), new: today() });

const parseUrl = (text) => {
  const u = new URL(text);
  return { protocol: u.protocol, host: u.host, origin: u.origin };
};
// A host record of fixed answers: the same ids and time on both sides.
function fixedHost() {
  let n = 0;
  return { parseUrl, now: () => FIXED_NOW, sleep: async () => undefined, randomUUID: () => `33333333-3333-4333-8333-${String(++n).padStart(12, '0')}` };
}

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
// An observation with what differs between any two runs of one side taken out: each GUID the seed fixes becomes its name (a row's id
// its place in the seed, row0, row1, ...; the identity's ids user, organization, businessUnit), every other GUID `<guid:N>` and every
// SHA-256 digest (64 hex digits, which a plan's digest over its fresh ids is) `<sha256:N>`, N counting distinct values in order of
// first appearance (so a value that recurs is still seen to recur), the app folder `<app>`, and a time that is not the host record's
// `<time>`. Values first seen in the requests are numbered over the requests alone (`<sent:N>`, `<sent-sha256:N>`) and every other one
// over the rest (`<guid:N>`, `<sha256:N>`), so a value only one side's answer holds renumbers no request, and a request only one side
// sent (with its own batch boundary) renumbers no value outside the requests.
// `platform` is the path module the app folder was named with (path.win32 or path.posix; by default this system's): only a path
// below the app folder has its separators made `/` (`appPaths`), so one run gives one observation on every system and a backslash
// anywhere else is kept as written.
function normalise(value, { named, appDir, platform = path }) {
  // Each string (and key) on its own, before any JSON is written, so a path is seen in the form the run wrote it.
  const app = (v) => (typeof v === 'string' ? appPaths(v, appDir, platform)
    : Array.isArray(v) ? v.map(app)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [appPaths(k, appDir, platform), app(x)])) : v);
  const numbered = (prefix) => {
    const seen = new Map();
    return (v) => {
      const k = v.toLowerCase();
      if (!seen.has(k)) seen.set(k, seen.size);
      return `<${prefix}:${seen.get(k)}>`;
    };
  };
  const sent = { guid: numbered('sent'), digest: numbered('sent-sha256') };
  const rest = { guid: numbered('guid'), digest: numbered('sha256') };
  const inRequests = new Set();
  const pass = (text, n) => text
    .replace(GUID, (g) => named.get(g.toLowerCase()) || (inRequests.has(g.toLowerCase()) ? sent.guid(g) : n.guid(g)))
    .replace(/\b[0-9a-f]{64}\b/gi, (d) => (inRequests.has(d.toLowerCase()) ? sent.digest(d) : n.digest(d)))
    .replace(ISO, (t) => (t === FIXED_ISO ? t : '<time>'));
  const requestsText = JSON.stringify(app([value.plan && value.plan.requests, value.requests]));
  for (const m of requestsText.matchAll(new RegExp(`${GUID.source}|\\b[0-9a-f]{64}\\b`, 'gi'))) inRequests.add(m[0].toLowerCase());
  pass(requestsText, sent);
  return JSON.parse(pass(JSON.stringify(app(value === undefined ? null : value)), rest));
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Every path below the app folder in `text`, as `<app>` and its segments joined by `/`. The grammar is the app folder as written
// (and as written inside a JSON string, where each backslash is doubled) followed by any number of separator + segment, a segment
// being [A-Za-z0-9._-]+ - every name the runner gives a file or folder under it (`.data-fix`, a plan id, `result-002-apply.json`).
// The separator is the platform's own: `\` or `/` on Windows (path.win32 accepts both), `/` alone on POSIX, where a backslash is
// an ordinary character of a name. Nothing outside such a path is touched, e.g. on Windows:
//   C:\Users\maker\AppData\Local\Temp\uptake-paired-app-x\.data-fix\<plan>\result-002-apply.json   -> <app>/.data-fix/<plan>/result-002-apply.json
//   {"file":"C:\\Users\\...\\uptake-paired-app-x\\.data-fix"}  (JSON text held in a string)         -> {"file":"<app>/.data-fix"}
// and on POSIX /tmp/uptake-paired-app-x/.data-fix/<plan>/result-002-apply.json gives the same.
function appPaths(text, appDir, platform) {
  const windows = platform.sep === '\\';
  const forms = [[appDir, windows ? '[\\\\/]' : '/']];
  const inJson = JSON.stringify(appDir).slice(1, -1);
  if (inJson !== appDir) forms.push([inJson, windows ? '(?:\\\\\\\\|/)' : '/']);
  for (const [dir, sep] of forms) {
    text = text.replace(new RegExp(`${escapeRe(dir)}((?:${sep}[A-Za-z0-9._-]+)*)`, 'g'), (_, rest) => `<app>${rest.replace(new RegExp(sep, 'g'), '/')}`);
  }
  return text;
}

function filesUnder(dir, at = '') {
  const out = [];
  for (const entry of fs.readdirSync(path.join(dir, at), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = at ? `${at}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...filesUnder(dir, rel));
    else out.push(rel);
  }
  return out;
}
// Each file by its path, with its content: a JSON file parsed (so a difference is at its own place in it), any other as its text. Keyed
// by path, so a file one side alone left is a key the other lacks and every file both left is compared by its content.
function fileContents(dir) {
  const out = {};
  for (const rel of filesUnder(dir)) {
    const text = fs.readFileSync(path.join(dir, rel), 'utf8');
    let json;
    if (rel.endsWith('.json')) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    out[rel] = json === undefined ? { text } : { json };
  }
  return out;
}
// A header list in sent order, each name as sent; an absent list is [].
const headerList = (headers) => Object.entries(headers || {}).map(([name, value]) => [name, String(value)]);
// A body as the client was asked to send it: text as text, any other value as its JSON, none as null.
const bodyOf = (body) => (body === undefined || body === null ? null : typeof body === 'string' ? body : Buffer.isBuffer(body) ? body.toString('utf8') : JSON.stringify(body));

// The request target as the client was handed it: the URL with the org's origin taken off as text, nothing decoded or re-encoded, e.g.
//   https://contoso.crm.dynamics.com/api/data/v9.2/contoso_tickets?$filter=contoso_status%20eq%20'open'&$select=contoso_ticketid
//   -> /api/data/v9.2/contoso_tickets?$filter=contoso_status%20eq%20'open'&$select=contoso_ticketid
// A URL of another origin is kept whole.
const targetOf = (url) => (String(url).startsWith(`${ORIGIN}/`) ? String(url).slice(ORIGIN.length) : String(url));
/** One request as the harness records it (no status yet): `{ method, target, headers, body }`. */
const requestEntry = (req) => ({ method: req.method, target: targetOf(req.url), headers: headerList(req.headers), body: bodyOf(req.body) });

const thrownOf = (error) => ({ threw: { code: error && error.code, message: error && error.message } });

/**
 * One planned and applied repair on one side. `spec`:
 *   seed        the org's rows (createDataFixOrg().snapshot()), the same for both sides
 *   via         'bare' (default) or 'bundle'
 *   host        (core, state) => members over the fixed host record (bare only)
 *   client      (httpClient, core, state) => the HttpClient the SDK is given for the apply (the plan's is the plugin's own)
 *   request     (send, state) => the plugin client's `request` for the apply, given the org's own as `send`; the recorder wraps it
 *   onPatch     (state) => the org's PATCH seam for the apply; `state.written` counts the parts the org applied
 *   options     the apply's options, or (state) => them
 * `state.log` is a list a case may append to (callback order, getter reads); it is part of the observation.
 */
async function repair(side, spec) {
  const org = createDataFixOrg({ seed: spec.seed });
  const rowIds = new Map([...org.tickets.keys()].map((id, i) => [id.toLowerCase(), i]));
  const named = new Map([
    ...[...rowIds].map(([id, i]) => [id, `row${i}`]),
    ...Object.entries({ UserId: 'user', OrganizationId: 'organization', BusinessUnitId: 'businessUnit' }).map(([k, name]) => [String(org.identity[k]).toLowerCase(), name]),
  ]);
  const state = { side, written: 0, log: [], applying: false };
  const sent = [];
  // The recorder sits where the plugin's client hands a request on, outside any fault a case puts there (`spec.request` wraps the
  // org, and the recorder wraps that), so a request a fault answers is recorded as one the client sent. `spec.rewrite` (a control
  // only) changes a request before the recorder sees it, as a changed SDK would have sent it.
  const record = (send) => async (handed) => {
    const req = spec.rewrite ? spec.rewrite(handed, state) : handed;
    const entry = { phase: state.applying ? 'apply' : 'plan', ...requestEntry(req) };
    sent.push(entry);
    const answer = await send(req);
    entry.status = answer && typeof answer === 'object' ? (answer.statusCode === undefined ? null : Number(answer.statusCode)) : null;
    return answer;
  };
  const request = record(org.request);
  const appDir = makeTempDir('uptake-paired-app-');
  const transport = (deps) => createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(48), sleep: async () => {}, ...deps });
  const planClient = transport({ request });
  const applyClient = transport({ request: spec.request ? record(spec.request(org.request, state)) : request });
  let makeSdk;
  if ((spec.via || 'bare') === 'bare') {
    const core = bareCores()[side];
    const host = { ...fixedHost(), ...(spec.host ? spec.host(core, state) : {}) };
    makeSdk = (client) => core.createRecordsApi(core.createDataverseConnection({
      instanceUrl: ORIGIN,
      httpClient: state.applying && spec.client ? spec.client(client, core, state) : client,
      host: state.applying ? host : fixedHost(),
    }));
  } else {
    const bundle = bundles()[side];
    const sdkDir = makeTempDir('uptake-paired-sdk-');
    makeSdk = (client) => bundle.createMakerSdk({
      workspaceStorage: bundle.node.createNodeWorkspaceStorage(sdkDir),
      instanceUrl: ORIGIN,
      httpClient: state.applying && spec.client ? spec.client(client, bundle.core, state) : client,
    });
  }
  const base = { origin: ORIGIN, makeSdk, appDir };
  const plan = await runner.planDataFix({ ...base, httpClient: planClient, request: REQUEST });
  // The plan's id is fresh each run and may be carried in what is sent (a revert names its plan), so it is named, not numbered.
  named.set(String(plan.planId).toLowerCase(), 'plan');
  state.applying = true;
  if (spec.onPatch) {
    const seam = spec.onPatch(state);
    org.onPatch = (part) => {
      const answer = seam(part);
      if (!answer) state.written += 1;
      return answer;
    };
  } else {
    org.onPatch = () => {
      state.written += 1;
      return undefined;
    };
  }
  let outcome;
  try {
    const applied = await runner.applyApprovedPlan({ ...base, httpClient: applyClient, planId: plan.planId, approve: plan.planDigest, options: typeof spec.options === 'function' ? spec.options(state) : spec.options });
    const file = applied.resultFile && fs.existsSync(applied.resultFile) ? JSON.parse(fs.readFileSync(applied.resultFile, 'utf8')) : null;
    outcome = { answer: applied, result: file };
  } catch (error) {
    outcome = thrownOf(error);
  }
  const ids = new Map([...rowIds.keys()].map((id) => [id, id]));
  const planFile = path.join(appDir, '.data-fix', plan.planId, 'plan.json');
  // Before normalising, for a case that checks an id or a time itself (a fallback stamp). Not enumerable, so never compared.
  const raw = { planId: plan.planId, plan: fs.existsSync(planFile) ? JSON.parse(fs.readFileSync(planFile, 'utf8')) : null, outcome };
  const observed = normalise({
    plan: { requests: sent.filter((s) => s.phase === 'plan').map(({ phase, ...s }) => s), answer: plan },
    requests: sent.filter((s) => s.phase === 'apply').map(({ phase, ...s }) => s),
    outcome,
    files: fileContents(appDir),
    rows: [...ids.keys()].map((id) => ({ ...org.tickets.get(id) })),
    log: state.log,
  }, { named, appDir });
  Object.defineProperty(observed, 'raw', { value: raw, enumerable: false });
  return observed;
}

/** The fixture on both sides: `{ old, new }`. Each side gets its own org from one seed. */
async function pairedRepair(spec) {
  // Each side's own copy of the rows: a run changes the rows it was given.
  const seed = createDataFixOrg({ rows: spec.rows || 1 }).snapshot();
  const out = {};
  for (const side of SIDES) out[side] = await repair(side, { ...spec, seed: JSON.parse(JSON.stringify(seed)) });
  return out;
}

// Every place two observations differ, as JSON pointers to the first node that differs: a value of another kind or value, a key one
// side lacks, or an index of a list only one side has. Two lists are compared element by element at every index both have, so a
// surviving element that changed is found wherever the lists' lengths differ.
function diffPaths(a, b, at = '') {
  if (Object.is(a, b)) return [];
  const kind = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  if (kind(a) !== kind(b) || (kind(a) !== 'object' && kind(a) !== 'array')) return [at || '/'];
  const out = [];
  if (kind(a) === 'array') {
    for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
      if (i < a.length && i < b.length) out.push(...diffPaths(a[i], b[i], `${at}/${i}`));
      else out.push(`${at}/${i}`);
    }
    return out;
  }
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  for (const key of keys) {
    const here = `${at}/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`;
    if (!(key in a) || !(key in b)) out.push(here);
    else out.push(...diffPaths(a[key], b[key], here));
  }
  return out;
}
function valueAt(value, pointer) {
  if (pointer === '/') return value;
  let v = value;
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (v === null || typeof v !== 'object' || !Object.prototype.hasOwnProperty.call(v, key)) return undefined;
    v = v[key];
  }
  return v;
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/**
 * The paired assertion: the observations differ at exactly the places `admitted` names, each with the old and the new value it gives
 * (`{ pointer: [old, new] }`, as `toPin` writes them); everywhere else they are equal. A mismatch prints both observations.
 */
function assertPaired(assert, pair, admitted) {
  const found = diffPaths(pair.old, pair.new).sort();
  const wanted = Object.keys(admitted).sort();
  const shown = () => `\nold: ${JSON.stringify(pair.old, null, 1)}\nnew: ${JSON.stringify(pair.new, null, 1)}`;
  if (!sameJson(found, wanted)) assert.deepEqual(found, wanted, `the differences found are not the ones admitted${shown()}`);
  for (const [pointer, [oldValue, newValue]] of Object.entries(admitted)) {
    if (!sameJson(toPin(valueAt(pair.old, pointer)), oldValue)) assert.deepEqual(toPin(valueAt(pair.old, pointer)), oldValue, `old ${pointer}${shown()}`);
    if (!sameJson(toPin(valueAt(pair.new, pointer)), newValue)) assert.deepEqual(toPin(valueAt(pair.new, pointer)), newValue, `new ${pointer}${shown()}`);
  }
}
// A pinned value: JSON has no `undefined`, so a place one side lacks is pinned as this marker.
const ABSENT = '<absent>';
const toPin = (value) => (value === undefined ? ABSENT : value);

// Generated mutations of one observation, each a fresh copy with one change: every leaf replaced by another value of its kind and by a
// value of another kind, every list given one more element and (when not empty) one fewer, every record given one more key and
// (when not empty) one fewer. `[pointer, kind, copy]`.
function* mutations(observation) {
  const base = JSON.stringify(observation);
  const fresh = () => JSON.parse(base);
  const set = (root, pointer, fn) => {
    const keys = pointer.slice(1).split('/').map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'));
    const last = keys.pop();
    let v = root;
    for (const k of keys) v = v[k];
    fn(v, last);
    return root;
  };
  const other = (v) => (typeof v === 'number' ? v + 1 : typeof v === 'string' ? `${v}~` : typeof v === 'boolean' ? !v : 0);
  function* walk(v, at) {
    if (v !== null && typeof v === 'object') {
      if (Array.isArray(v)) {
        yield [at || '/', 'list +1', (root) => { (at ? valueAt(root, at) : root).push('<added>'); }];
        if (v.length) yield [at || '/', 'list -1', (root) => { (at ? valueAt(root, at) : root).pop(); }];
        for (let i = 0; i < v.length; i += 1) yield* walk(v[i], `${at}/${i}`);
      } else {
        yield [at || '/', 'key +1', (root) => { (at ? valueAt(root, at) : root)['<added>'] = 1; }];
        const keys = Object.keys(v);
        if (keys.length) yield [at || '/', 'key -1', (root) => { delete (at ? valueAt(root, at) : root)[keys[keys.length - 1]]; }];
        for (const k of keys) yield* walk(v[k], `${at}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`);
      }
      return;
    }
    yield [at, 'value', (root) => set(root, at, (o, k) => { o[k] = other(o[k]); })];
    yield [at, 'kind', (root) => set(root, at, (o, k) => { o[k] = v === null ? 'null' : null; })];
  }
  for (const [pointer, kind, apply] of walk(observation, '')) {
    const copy = fresh();
    apply(copy);
    yield [pointer, kind, copy];
  }
}

/** Every generated mutation of either side's observation must fail `assertPaired`: the count of mutations tried, or a failure. */
function assertEveryMutationFails(assert, pair, admitted) {
  let tried = 0;
  for (const side of SIDES) {
    for (const [pointer, kind, copy] of mutations(pair[side])) {
      tried += 1;
      let failed = false;
      try {
        assertPaired(assert, { ...pair, [side]: copy }, admitted);
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        failed = true;
      }
      if (!failed) assert.fail(`a mutation of ${side} ${pointer} (${kind}) still passed the paired assertion`);
    }
  }
  return tried;
}

module.exports = { SIDES, REQUEST, FIXED_ISO, ORIGIN, parseUrl, fixedHost, bareCores, bundles, pairedRepair, normalise, requestEntry, diffPaths, valueAt, assertPaired, toPin, thrownOf, mutations, assertEveryMutationFails };
