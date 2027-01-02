'use strict';
// The ledger of an unnamed `apps.js create`'s FIRST run: a transport wrapper (the SDK's `withTransport`) between the SDK and the host's client,
// which records the create in its journal (host/app-create-journal.js) as the SDK makes it, and stops it - nothing more is sent - the moment
// its record could not say what the platform holds.
//
//   idle       before the first write: it notes what the create read - the target solution, the page table's component type, the pages'
//              saved-layer rows, the base language - and, through the run's ports (host/app-create-record.js), the unique name's hex, the
//              navigation's id and the pinned views
//   recording  the first write is the app's POST: the manifest is made from those facts (never from what the SDK is about to send), the SDK's
//              POST is checked against it, and the journal is made with it as its first line before the POST is sent. From then on each
//              write is checked against the manifest (create-contract.js authorizeOutgoing), announced, sent once and settled, and the SDK's
//              optional lookups are recorded as it decides on them (create-resume.js lookupLine)
//   unrecorded the journal could not be set up: the create goes on as it ran before records existed
//   halted     a write could not be proved, or a line could not be written: every later write is refused unsent; reads go on. The one
//              exception is the SDK's own rollback around the write whose answer alone halted it (the app's DELETE around an unproved
//              navigation, the change set around an unproved attachment): the SDK enters that branch as it did before records existed, the
//              unproved write is frozen inside the rollback, and the rollback is checked, announced and settled like any other
//              (create-contract.js authorizeRollback). Never after a refusal, a line the record could not take, a conflict or a rollback.
//
// A refusal before the journal exists (a fact not seen, a manifest the SDK's POST does not match) halts with no record: nothing was written.
// No Node built-in: the journal is the caller's.
const K = require('../../engine/features/app/create-contract.js');
const C = require('../../engine/features/app/create-canonical.js');
const { fold, checkManifest } = require('../../engine/features/app/create-reconcile.js');
const { PROFILE, sitemapXml } = require('../../engine/features/app/create-sitemap-xml.js');
const { appDefinition, uniqueNameOf } = require('../../engine/features/app/app-create.js');
const R = require('../../engine/features/app/create-resume.js');
const { isRestrictedSolution } = require('../../engine/managed/system-solutions.js');
const { unescapePacName } = require('../../engine/features/pages/page-folder.js');
const { markWriteOnce } = require('../../engine/transport/push-result.js');

const WRITES = new Set(['post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw']);
// What the SDK sends for every app it creates (create-contract.js header): a Unified Interface app (clienttype 4) for the browser (formfactor 1),
// with a single-page navigation (navigationtype 0).
const APP_SHAPE = { clientType: 4, formFactor: 1, navigationType: 0 };

// The create's reads, as the SDK and the engine's readers spell them (only the address matters; the host's client adds the rest):
//   GET <service>/solutions?$select=solutionid%2Cuniquename%2Cfriendlyname%2Cismanaged&$filter=uniquename%20eq%20'ContosoCore'&$top=1
//   GET <service>/EntityDefinitions(LogicalName='uxagentproject')?$select=ObjectTypeCode
//   GET <service>/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=uxagentprojectid,name,componentstate&$filter=...
//   GET <service>/organizations?$select=languagecode&$top=1
// The SDK's own check of the pages before its push asks for `$select=uxagentprojectid` alone, and is not the create's read of them.
const READS = {
  solution: /\/solutions\?\$select=solutionid(%2C|,)uniquename/i,
  pageType: /\/EntityDefinitions\(LogicalName='uxagentproject'\)\?\$select=ObjectTypeCode$/,
  pageRows: /\/uxagentprojects\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=uxagentprojectid(%2C|,)name(%2C|,)componentstate&/,
  language: /\/organizations\?\$select=languagecode&/,
};

const bodyOf = (answer) => {
  if (!answer || answer.status !== 200) return undefined;
  if (typeof answer.body !== 'string') return answer.body;
  try { return JSON.parse(answer.body); } catch { return undefined; }
};

/**
 * @param {object} input - the create's request: { env, name, solution, pageIds, description?, publish? }
 * @param {string} file - the journal's path
 * @param {Function} createJournal - host/app-create-journal.js createJournal
 * @param {string|null} origin - the canonical origin of the environment this invocation was given (engine/contract/dataverse-origin.js): the app's
 *   POST is admitted, and its record made, only under that origin's Web API root
 * @returns {{ wrap, note, state }} `wrap(transport)` a fresh wrapper over one transport (all share this ledger); `note(name, value)` a fact the
 *   run's ports made; `state()` { mode, journal, lines, why, stopped, recordFailed }
 */
function createLedger({ input, file, createJournal, origin }) {
  let mode = 'idle';
  let why = null;
  // A write the ledger itself refused: the SDK was stopped here, rather than ending on a failure of its own.
  let stopped = false;
  // A line the record could not take (tryAdd). That halts the create without a later refusal when the SDK sends nothing more - its own failure
  // ended it at the same write - so it is kept apart from `stopped`: the run must still say its record is not what the platform holds.
  let recordFailed = false;
  // The operation whose unproved answer (U: no line) alone halted the create, while it still may be rolled back by the SDK (see `halted` above).
  let heldOn = null;
  let journal = null;
  const lines = [];
  // The pages may be answered in parts, each part naming the address of the next: `pageLinks` are the parts named and not yet read.
  const seen = { pageRows: [] };
  const pageLinks = new Set();
  let queue = Promise.resolve();

  const halt = (reason) => { if (mode !== 'halted') { mode = 'halted'; why = why || reason; } };
  const refused = () => { stopped = true; return new Error(`The create stopped and sent nothing more: ${why}`); };
  // Every line is folded with the journal before it is written: one no legal run could write is never written.
  const add = (payload) => {
    fold([...lines, { seq: lines.length + 1, ...payload }]);
    journal.append(payload);
    lines.push({ seq: lines.length + 1, ...payload });
  };
  const tryAdd = (payload) => {
    try { add(payload); return true; } catch (e) { recordFailed = true; halt(`its record could not take the next line (${(e && e.message) || e})`); return false; }
  };

  function noteRead(url, answer) {
    const body = bodyOf(answer);
    if (body === undefined) return;
    const text = String(url);
    try {
      if (READS.solution.test(text) && seen.solution === undefined) seen.solution = C.collectionOf(body, 'the solution');
      else if (READS.pageType.test(text) && seen.pageType === undefined) seen.pageType = body.ObjectTypeCode;
      else if (READS.pageRows.test(text) || pageLinks.has(text)) {
        // { "value": [ ... ], "@odata.nextLink": "https://contoso.crm.dynamics.com/api/data/v9.0/uxagentprojects/...&$skiptoken=..." }
        const { '@odata.nextLink': next, ...part } = body;
        seen.pageRows.push(...C.collectionOf(part, 'the pages'));
        pageLinks.delete(text);
        if (next !== undefined) pageLinks.add(String(next));
      }
      else if (READS.language.test(text) && seen.language === undefined) seen.language = C.collectionOf(body, 'the language');
    } catch { /* an answer that is not the read's is a fact not seen, which the manifest refuses */ }
  }

  // The manifest of the create from what it read and chose, checked whole; the SDK's app POST `req` gives the app's id and the service root.
  function manifestOf(req) {
    const where = 'the create';
    for (const k of ['hex', 'newId', 'pins', 'solution', 'language']) if (seen[k] === undefined) throw new C.Stop(`what it read for its ${k} was not seen`, where);
    if (pageLinks.size) throw new C.Stop('the pages were not read to their end', where);
    if (!/\/appmodules$/.test(String(req.url))) throw new C.Stop(`its first write ${req.method} ${req.url} is not the app's`, where);
    const service = String(req.url).slice(0, -'/appmodules'.length);
    // The SDK names the address its POST goes to, but the address is not the SDK's to choose: the record's service root - every later write and
    // every rerun's read and send - must be the invocation environment's own, so a POST anywhere else is refused before the record is made.
    if (!serviceIn(service, origin)) throw new C.Stop(`its app would be sent to ${service}, which is not in the environment ${input.env}`, where);
    const body = C.objectOf(req.body, 'the app request');
    if (seen.solution.length !== 1) throw new C.Stop('the solution was not read as one row', where);
    const sol = seen.solution[0];
    if (C.textOf(sol.uniquename, 'the solution').toLowerCase() !== String(input.solution).toLowerCase() || sol.ismanaged !== false) throw new C.Stop('the solution read is not the one asked for', where);
    const system = isRestrictedSolution(sol.uniquename);
    // The base language is the organization's, and an environment has one organization: any other count is not that read.
    if (seen.language.length !== 1) throw new C.Stop(`the language was read as ${seen.language.length} rows, not the organization's one`, where);
    const lcid = C.intOf(C.objectOf(seen.language[0], 'the language').languagecode, 'the base language');
    // The producers' own shapes, held before anything is coerced: the unique name's suffix is `randomBytes(4).toString('hex')` (eight lowercase
    // hex digits, host/app-create-node.js) and the pins' views, tables and warnings are arrays, empty when there are none
    // (host/app-create-node.js readViewPins). A value of another shape, a missing one included, is not one this create drew or read, and the
    // manifest is not made from it: read as an empty list, it would make an app without the views its pages need, and record that as asked.
    if (typeof seen.hex !== 'string' || !/^[0-9a-f]{8}$/.test(seen.hex)) throw new C.Stop('the unique name\'s suffix drawn is not eight hex digits', where);
    if (!seen.pins || typeof seen.pins !== 'object') throw new C.Stop('the pinned views were not read', where);
    for (const [field, what] of [['warnings', 'the pinned views\' warnings'], ['viewIds', 'the pinned views'], ['dataSources', 'the tables the pages read']]) {
      if (!Array.isArray(seen.pins[field])) throw new C.Stop(`${what} were not read as a list`, where);
    }
    if (!system && !Number.isSafeInteger(seen.pageType)) throw new C.Stop('the page table\'s component type was not read', where);
    // Every page row read is placed before any is chosen: a row that is not a record, names no page, or names a page this create was not asked
    // for is an answer that is not the read's, and is never dropped on the way to a title (C.pageOf then chooses among each page's own rows).
    const wanted = input.pageIds.map((id) => C.guidOf(id, 'page id'));
    const pageRows = seen.pageRows.map((raw, i) => {
      const row = C.objectOf(raw, `the pages row ${i}`);
      if (!wanted.includes(C.guidOf(row.uxagentprojectid, `the pages row ${i} id`))) throw new C.Stop(`the pages read answered page ${row.uxagentprojectid}, which this create was not asked for`, where);
      return row;
    });
    const pages = wanted.map((want) => C.pageOf(want, pageRows.filter((r) => C.guidOf(r.uxagentprojectid, 'page id') === want), unescapePacName));
    const uniqueName = uniqueNameOf(input.name, seen.hex);
    const sitemapId = C.guidOf(seen.newId, 'the navigation id');
    const pins = seen.pins;
    const viewIds = pins.viewIds.map((v) => C.guidOf(v, 'a pinned view'));
    const def = appDefinition({ name: input.name, description: input.description, uniqueName, pages: pages.map((p) => ({ id: p.id, title: p.title })), sitemapId, viewIds });
    return checkManifest({
      service,
      app: { id: C.guidOf(body.appmoduleid, 'the app id'), name: input.name, uniqueName, description: input.description || '', ...APP_SHAPE, icon: C.guidOf(def.iconWebResourceId, 'the icon') },
      // The SDK names the navigation after the app's display name (its definition's `name`), and gives it the app's unique name.
      sitemap: { id: sitemapId, uniqueName, name: input.name, profile: PROFILE, xml: sitemapXml(def.siteMap, lcid, PROFILE) },
      views: viewIds,
      pages: pages.map((p) => ({ id: p.id, type: system ? null : seen.pageType })),
      solution: { id: C.guidOf(sol.solutionid, 'the solution id'), uniqueName: sol.uniquename, system },
      publish: Boolean(input.publish),
      report: { languageCode: lcid, titles: pages.map((p) => p.title), dataSources: [...pins.dataSources], pinWarnings: [...pins.warnings] },
    });
  }

  const send = (target, fn, verb, url, body, options) => {
    const marked = markWriteOnce(options);
    return verb === 'delete' ? fn.call(target, url, marked) : fn.call(target, url, body, marked);
  };
  const outcome = async (sending) => {
    try { return { answer: await sending() }; } catch (error) { return { error }; }
  };
  const deliver = ({ answer, error }) => { if (error !== undefined) throw error; return answer; };

  async function first(target, fn, verb, req) {
    let m;
    try {
      m = manifestOf(req);
      K.authorizeOutgoing(m, 'app', {}, req);
    } catch (e) {
      halt(`the app it was about to send is not the app it read and chose (${(e && e.message) || e})`);
      throw refused();
    }
    const made = await createJournal(file, { kind: 'open', manifest: m });
    if (made.unrecorded !== undefined) { mode = 'unrecorded'; return fn.call(target, req.url, req.body, req.options); }
    if (made.stop !== undefined) { halt(made.stop); throw refused(); }
    journal = made.journal;
    lines.push({ seq: 1, kind: 'open', manifest: m });
    mode = 'recording';
    return forward(target, fn, verb, req, m, 'app');
  }

  async function forward(target, fn, verb, req, m, key) {
    const b = fold(lines).bindings[key] || {};
    let marked;
    try { marked = markWriteOnce(req.options); } catch (e) { halt(e.message); throw refused(); }
    if (key !== 'app' && !tryAdd({ kind: 'announce', key })) throw refused();
    const got = await outcome(() => (verb === 'delete' ? fn.call(target, req.url, marked) : fn.call(target, req.url, req.body, marked)));
    const settled = R.settleLine(m, key, b, R.accountOf(got.answer, got.error));
    if (settled.line) tryAdd(settled.line);
    if (settled.halt) {
      if (!settled.line && mode === 'recording') heldOn = key;
      halt(settled.halt);
    }
    return deliver(got);
  }

  async function rollback(target, fn, verb, req, s) {
    let rb;
    try { rb = K.authorizeRollback(s.manifest, req, { etag: (s.bindings.sitemap || {}).etag }); } catch (e) { halt(`the SDK's rollback is not this create's (${e.message})`); throw refused(); }
    if (!tryAdd({ kind: 'rollback-announce', rollback: rb.kind })) throw refused();
    const got = await outcome(() => send(target, fn, verb, req.url, req.body, req.options));
    const r = K.settleRollback(s.manifest, rb, R.accountOf(got.answer, got.error));
    if (r.disposition === 'U') halt(`the SDK's rollback was sent and ${r.reason}`);
    else tryAdd({ kind: 'rollback-settle', disposition: r.disposition });
    return deliver(got);
  }

  async function write(target, fn, verb, args) {
    const [url, body, options] = verb === 'delete' ? [args[0], undefined, args[1]] : args;
    const method = verb === 'delete' ? 'DELETE' : verb.startsWith('post') ? 'POST' : verb.startsWith('patch') ? 'PATCH' : 'PUT';
    const req = { method, url, body, options };
    if (mode === 'unrecorded') return fn.apply(target, args);
    const isRollback = method === 'DELETE' || (verb === 'postRaw' && /\/\$batch$/.test(String(url)));
    if (mode === 'halted') {
      // The SDK's rollback around the write whose unproved answer alone halted the create - the DELETE around the navigation, the change set
      // around the attachment - once, with that write still the pending one. Anything else a halted create is asked to send is refused.
      const around = method === 'DELETE' ? 'sitemap' : 'attach';
      if (!isRollback || heldOn !== around || stopped || recordFailed) throw refused();
      heldOn = null;
      let held;
      try { held = fold(lines); } catch { throw refused(); }
      if (held.rollback || held.conflict || held.pending !== around) throw refused();
      return rollback(target, fn, verb, req, held);
    }
    if (mode === 'idle') return first(target, fn, verb, req);
    let s;
    try { s = fold(lines); } catch (e) { halt(e.message); throw refused(); }
    if (isRollback) return rollback(target, fn, verb, req, s);
    const key = s.pending || s.next;
    if (!key || s.pending || (s.rollback && s.rollback.disposition !== 'N')) { halt(`the SDK sent ${method} ${url}, which this create does not send next`); throw refused(); }
    try {
      K.authorizeOutgoing(s.manifest, key, s.bindings[key] || {}, req);
    } catch (e) {
      // The SDK was about to send a navigation this create did not record: that is recorded, so a rerun never sends or rolls back after it.
      if (e && e.navigation) tryAdd({ kind: 'conflict', key, why: e.message });
      halt(`the SDK's ${key} write is not the one this create recorded (${(e && e.message) || e})`);
      throw refused();
    }
    return forward(target, fn, verb, req, s.manifest, key);
  }

  // A GET is sent as the SDK asked; its answer is noted (idle) or, when it is the lookup the next operation needs, recorded as the SDK decides on
  // it - before the answer is handed back, so the line is durable before anything the SDK does with it.
  async function read(target, fn, args) {
    const got = await outcome(() => fn.apply(target, args));
    if (mode === 'idle') { if (got.error === undefined) noteRead(args[0], got.answer); return deliver(got); }
    if (mode !== 'recording') return deliver(got);
    let s;
    try { s = fold(lines); } catch { return deliver(got); }
    const kind = R.lookupNeeded(s);
    if (!kind || !R.isLookup(s, kind, args[0])) return deliver(got);
    const r0 = R.lookupRead(got.answer, got.error);
    const r = r0.stop ? r0 : R.lookupLine(s, kind, r0);
    if (r.stop) halt(`the SDK's ${kind} lookup cannot be read as the SDK reads it (${r.stop})`);
    else tryAdd(r.line);
    return deliver(got);
  }

  // Writes are taken one at a time, in the order the SDK makes them: each settles before the next is checked.
  const serial = (fn) => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };
  // The proxy's own target is an empty object, not the transport: a frozen client's methods could not be answered with wrappers otherwise (a
  // proxy may not report another value for a target's non-writable, non-configurable property).
  const wrap = (transport) => new Proxy({}, {
    get(_, prop) {
      const target = transport;
      const fn = Reflect.get(target, prop, target);
      if (typeof fn !== 'function') return fn;
      if (prop === 'get') return (...args) => read(target, fn, args);
      if (WRITES.has(prop)) return (...args) => serial(() => write(target, fn, prop, args));
      return (...args) => fn.apply(target, args);
    },
    has: (_, prop) => prop in transport,
  });
  return {
    wrap,
    note(name, value) { if (mode === 'idle' && seen[name] === undefined) seen[name] = value; },
    state: () => ({ mode, journal, lines: [...lines], why, stopped, recordFailed }),
  };
}

// An earlier release cut the derived name at 100 characters. Dataverse takes 40, so such a create made nothing, but a run that lost its answer left a record
// with the longer name: it is still this command's, and has to be settled before a new name can be drawn.
const EARLIER_UNIQUE_NAME_MAX = 100;

// A rerun's record against the command that reran it. The record's file is named by the request (host/app-create-record.js recordFileOf), but
// its lines are checked only against their own checksums, so a record whose request-borne leaf was changed - and summed again - would otherwise
// make or finish another app than this command asks for. Each leaf the request gives is held to it as the first run made it (manifestOf above):
// name and description exactly (an omitted description is ''), publish as a boolean, the pages as the lowercase ids in the request's order, the
// solution by the first run's case-insensitive lookup and its system flag by isRestrictedSolution (its exact spelling and id are the platform's,
// corroborated by the rerun's reads). What the record derived from the request is made again with the first run's own constructors, from the
// request and the record's OWN first-run facts - the suffix it drew, the navigation id, the pinned views, the titles and language it read, the
// profile it wrote - and must be byte-for-byte what it holds. Those facts are the record's: they are never drawn again or re-read here.
// Returns null, or { path, why } naming the first leaf that is not this command's. Pure: no I/O.
const REQUEST_BINDING = [
  ['/manifest/app/name', 'the app\'s name', (m, q) => m.app.name === q.name],
  ['/manifest/app/description', 'the app\'s description', (m, q) => m.app.description === (q.description || '')],
  ['/manifest/publish', 'whether it publishes', (m, q) => m.publish === Boolean(q.publish)],
  ['/manifest/pages', 'its pages', (m, q) => m.pages.length === q.pageIds.length && m.pages.every((p, i) => p.id === String(q.pageIds[i]).toLowerCase())],
  ['/manifest/solution/uniqueName', 'its solution', (m, q) => String(m.solution.uniqueName).toLowerCase() === String(q.solution).toLowerCase()],
  ['/manifest/solution/system', 'whether its solution is a system solution', (m) => m.solution.system === isRestrictedSolution(m.solution.uniqueName)],
  ['/manifest/app/uniqueName', 'the app\'s unique name', (m, q) => /^[0-9a-f]{8}$/.test(m.app.uniqueName.slice(-8))
    && [undefined, EARLIER_UNIQUE_NAME_MAX].some((max) => uniqueNameOf(q.name, m.app.uniqueName.slice(-8), max) === m.app.uniqueName)],
  ['/manifest/app', 'the app\'s authored defaults', (m, q) => Object.entries(APP_SHAPE).every(([k, v]) => m.app[k] === v) && m.app.icon === authored(m, q).iconWebResourceId],
  ['/manifest/sitemap/name', 'the navigation\'s name', (m, q) => m.sitemap.name === q.name],
  ['/manifest/sitemap/uniqueName', 'the navigation\'s unique name', (m) => m.sitemap.uniqueName === m.app.uniqueName],
  ['/manifest/sitemap/xml', 'the navigation', (m, q) => m.sitemap.xml === sitemapXml(authored(m, q).siteMap, m.report.languageCode, m.sitemap.profile)],
];
// The definition the first run handed the SDK, made again: the request's name, description and ordered pages, with the record's unique name,
// navigation id, pinned views and the page titles it read.
const authored = (m, q) => appDefinition({
  name: q.name, description: q.description, uniqueName: m.app.uniqueName, sitemapId: m.sitemap.id, viewIds: m.views,
  pages: q.pageIds.map((id, i) => ({ id: String(id).toLowerCase(), title: m.report.titles[i] })),
});
function requestConflict(m, input) {
  for (const [path, what, holds] of REQUEST_BINDING) {
    let ok = false;
    // A leaf that cannot be made again (a profile not known, a title the navigation cannot carry, a missing title) is not this command's.
    try { ok = holds(m, input) === true; } catch { ok = false; }
    if (!ok) return { path, why: `${what} (${path}) is not what this command asks for` };
  }
  return null;
}

// Whether `service` is the Web API root under the canonical `origin` (engine/contract/dataverse-origin.js) exactly: `${origin}/api/data/v9.0`
// under `https://contoso.crm.dynamics.com`, so a host in other letter case, with a port, credentials or another path is not. No origin is in no
// environment. The first run checks the address of its app's POST with it, a rerun the record's root (host/app-create-record.js).
function serviceIn(service, origin) {
  return typeof origin === 'string' && origin !== '' && typeof service === 'string' && service.startsWith(`${origin}/`)
    && /^\/api\/data\/v\d+\.\d+$/.test(service.slice(origin.length));
}

module.exports = { createLedger, requestConflict, serviceIn };
