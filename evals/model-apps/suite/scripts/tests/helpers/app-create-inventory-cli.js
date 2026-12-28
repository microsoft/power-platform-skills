'use strict';
// The command-line side of the inventory (app-create-inventory.test.js): what a real `apps.js create` child did, read from the events
// helpers/app-create-inventory-preload.js recorded, and what it was expected to do, stated from the pure model's expected outcome
// (helpers/app-create-inventory-effects.js) and the captured run - never from the child itself.
//
//   effects      firstEffects / rerunEffects: the requests the ledger let through to the transport (each with its address, body and
//                options) and the one it refused, the call the run was killed at, the record's lines, the exit code, the printed result and
//                its warnings; for a rerun, every request its recovery sent, every line it appended and whether its record was kept
//   ids          a child mints its own ids. `alignDraws` maps each, at its typed position only - the app's id in the SDK's own app POST, the
//                ids the run's port minted (in order), the unique name's suffix, each `$batch` boundary (in order) - onto the capture's, so
//                the child's effects are compared in the capture's terms; any other id stays as it is, and so differs. The fake org draws
//                none of its own: the ids it answers with are derived from the drawn ones (helpers/app-rerun-preload.js stableId) - an app's
//                unique id and its setting row from the app's id - so each is mapped from the app's id as well
//   the SDK      the pure replay replays the SDK's captured calls; a real SDK reacts to what it is answered. What it does after the record
//                refused one of its writes (AFTER_REFUSAL), where it ends on a failure of its own (SDK_ENDINGS), and how the fake org answers
//                a request the capture never met (FAKE_WRITE_ROUTES) are declared here, each from the vendored SDK
//                (scripts/vendor/cds-maker-sdk.core.cjs) and the fake (helpers/fake-apps-org.js), and checked against a real child
const { differences, esc } = require('./app-create-inventory-effects.js');
const { stableId, SETTING } = require('./app-rerun-preload.js');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// A plain JSON copy, except that a pattern an expected value is stated by (an exact warning, a stop reason) is kept as that pattern.
const clone = (v) => (v === undefined ? undefined : v instanceof RegExp ? v : JSON.parse(JSON.stringify(v, (k, x) => (x instanceof RegExp ? { $pattern: x.source, $flags: x.flags } : x)), (k, x) => (isObject(x) && typeof x.$pattern === 'string' ? new RegExp(x.$pattern, x.$flags) : x)));
const strip = ({ sha256, ...line }) => line;

const GUID_IN = /\b(?:batch|changeset)_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi;
/**
 * The ids a child minted, each at its typed position: the app's id (the SDK's own app POST body, as the SDK made it), the ids the run's port
 * minted (its `newId` notes, in order), the unique name's suffix (its `hex` note) and the multipart boundaries of each `$batch` it made, in order.
 */
function drawsOf(events) {
  const hex = events.find((e) => e.t === 'minted' && e.name === 'hex');
  const sdkOf = (e) => e.sdk || e;
  const appPost = events.find((e) => e.t === 'call' && e.verb === 'post' && /\/appmodules$/.test(String(sdkOf(e).url)));
  const appBody = appPost && sdkOf(appPost).body;
  const boundaries = [];
  for (const e of events) {
    if (e.t !== 'call' || e.verb !== 'postRaw') continue;
    for (const m of JSON.stringify(sdkOf(e).body).matchAll(GUID_IN)) if (!boundaries.includes(m[1].toLowerCase())) boundaries.push(m[1].toLowerCase());
  }
  return {
    app: appBody && typeof appBody === 'object' && typeof appBody.appmoduleid === 'string' ? appBody.appmoduleid : null,
    newIds: events.filter((e) => e.t === 'minted' && e.name === 'newId').map((e) => e.value),
    hex: hex ? hex.value : null,
    boundaries,
  };
}

// The ids the fake org derives from a drawn id (helpers/app-rerun-preload.js): the app's unique id ('layer') and its header setting row.
const DERIVED = [(id) => stableId('layer', id), (id) => stableId('setting', id, SETTING)];
/** A function putting the capture's draws in place of the child's, everywhere in a value, at once (a GUID's case kept). */
function alignDraws(child, captured) {
  const map = new Map();
  const pairs = [[child.app, captured.app], ...child.newIds.map((v, n) => [v, captured.newIds[n]]), ...child.boundaries.map((v, n) => [v, captured.boundaries[n]])];
  pairs.forEach(([v, w]) => {
    if (typeof w !== 'string' || typeof v !== 'string') return;
    map.set(v.toLowerCase(), w.toLowerCase());
    for (const d of DERIVED) map.set(d(v), d(w));
  });
  if (typeof child.hex === 'string' && typeof captured.hex === 'string' && /^[0-9a-f]{8}$/.test(child.hex)) map.set(child.hex, captured.hex);
  if (!map.size) return (v) => clone(v);
  const re = new RegExp([...map.keys()].sort((a, b) => b.length - a.length).map(esc).join('|'), 'gi');
  return (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v).replace(re, (g) => (g === g.toLowerCase() ? map.get(g.toLowerCase()) : map.get(g.toLowerCase()).toUpperCase()))));
}

const requestOf = (e) => ({ i: e.i, verb: e.verb, url: e.url, body: e.body, options: e.options });

/**
 * What a first-run child did. `r` the captureRun result, `lines` its record's lines (sha256 dropped; [] when it kept none).
 * forwarded: each SDK call the ledger let through, in order; refused: the first call neither let through nor answered by the transport
 * (the ledger refused it); held: each later call the ledger refused as well; killed: a call let through that was never answered (the run was
 * killed there).
 */
function firstEffects(r, lines) {
  const calls = new Map(r.events.filter((e) => e.t === 'call').map((e) => [e.i, e]));
  const answers = new Map(r.events.filter((e) => e.t === 'answer').map((e) => [e.i, e]));
  const forwarded = [];
  for (const e of r.events) if (e.t === 'forward' && !forwarded.includes(e.i)) forwarded.push(e.i);
  const refused = [...calls.keys()].find((i) => !forwarded.includes(i) && answers.has(i) && answers.get(i).error);
  const killed = forwarded.find((i) => !answers.has(i));
  const held = refused === undefined ? [] : [...calls.keys()].filter((i) => i > refused && !forwarded.includes(i) && answers.has(i) && answers.get(i).error);
  return {
    forwarded: forwarded.map((i) => requestOf(calls.get(i))),
    refused: refused === undefined ? null : requestOf(calls.get(refused)),
    held: held.map((i) => ({ i, verb: calls.get(i).verb, url: calls.get(i).url })),
    killed: killed === undefined ? null : killed,
    lines: lines.map(strip),
    exit: r.code,
    result: r.result,
  };
}

// ---- the real SDK and the fake org ---------------------------------------------------------------------------------------------------
const RUM = 'Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
const GET = (url) => ({ verb: 'get', url });
const HELD = (verb, url) => ({ verb, url, held: true });
const guidance = (file) => `The record of the earlier run is ${file}. Check the environment before clearing this record. To create a different app, pass --unique-name.`;
// The SDK's report of what a failed create left behind: three reads by the unique name, its own addresses written unencoded.
const leftBehind = (k) => [
  GET(`${k.root}/appmodules/${RUM}?$select=appmoduleid,name,uniquename,description,componentstate&$filter=uniquename eq '${k.u}'`),
  GET(`${k.root}/appmodules?$select=appmoduleid&$filter=uniquename eq '${k.u}'`),
  GET(`${k.root}/sitemaps/${RUM}?$select=sitemapid,sitemapnameunique&$filter=sitemapnameunique eq '${k.u}'`),
];
// The SDK's header setting reads: its definition by name, then the app's row of it (the fake's definition id is SETTING).
const settingReads = (k) => [
  GET(`${k.root}/settingdefinitions?$select=settingdefinitionid%2Cuniquename%2Cdisplayname&$filter=uniquename%20eq%20'HeaderAndNavigationRefresh'`),
  GET(`${k.root}/appsettings/${RUM}?$select=appsettingid%2Cvalue&$filter=_parentappmoduleid_value%20eq%20${k.appId}%20and%20_settingdefinitionid_value%20eq%20${SETTING}`),
];
// A create whose app POST never came back: the SDK cannot tell its row from another create's, reads nothing back and prints its own line.
const pushUnknown = (k, reached, more = {}) => ({
  ok: false,
  code: 'PUSH_OUTCOME_UNKNOWN',
  error: `push app ${k.appId}: a write was sent and its answer was lost or ambiguous, so whether it was applied is not known. It is not sent again: `
    + `fetch the app and reconcile it before the next push. ${reached}`,
  written: false,
  stage: 'create',
  uniqueName: k.u,
  sitemapId: k.sitemapId,
  left: { app: false, sitemap: false },
  ...more,
  addedToSolution: false,
  inSolution: [],
});
// A create the record refused before its app was sent (scripts/host/app-create-record.js refusedUnsent): no record, nothing written, and the
// ledger's reason in place of the SDK's line, which would say a write was sent.
const refusedUnsent = (k, why) => ({
  ok: false,
  code: 'APP_CREATE_REFUSED',
  error: new RegExp(`^The create stopped before its app was sent: (?:${whySource(why)})[^]*\\. Nothing was written\\.$`),
  written: false,
  stage: 'create',
  uniqueName: k.u,
  sitemapId: k.sitemapId,
  left: { app: false, sitemap: false },
  addedToSolution: false,
  inSolution: [],
});
// The ledger's reason as a pattern inside the printed line: its own anchors dropped (an unescaped $ ends a branch only, not the line).
const whySource = (why) => (why instanceof RegExp ? why.source.replace(/^\^/, '').replace(/(^|[^\\])\$(?=\||\)|$)/g, '$1') : esc(String(why)));
// A create the record stopped (scripts/host/app-create-record.js finish): the record kept, its path printed with the ledger's reason.
const recordStop = (k, why) => ({
  ok: false,
  code: 'APP_CREATE_UNRESOLVED',
  error: new RegExp(`^The create stopped before it was proved finished: (?:${whySource(why)})[\\s\\S]*?\\. ${esc(guidance(k.file))}$`),
  record: k.file,
});

/**
 * What the real SDK does once the record refused one of its writes: the refusal reaches it as that write's failure, and it goes on as after any
 * failed write of that kind. `tail` the requests it makes next, in order (a write the record refuses again is held, never forwarded);
 * `printed` the line: a refused app create holds no record and sent nothing, and says so; after any later refusal the record is kept and
 * printed instead.
 */
const AFTER_REFUSAL = [
  { site: 'the app create', verb: 'post', path: /^\/appmodules$/, tail: (k) => leftBehind(k), printed: refusedUnsent },
  { site: 'the sitemap create', verb: 'post', path: /^\/sitemaps(\?|$)/, tail: (k) => [GET(`${k.root}/sitemaps/${RUM}?$select=sitemapid%2Csitemapnameunique&$filter=sitemapid%20eq%20${k.sitemapId}&$top=1`), ...leftBehind(k)], printed: 'record' },
  {
    site: 'the role association',
    verb: 'post',
    path: /^\/appmodules\([^)]*\)\/appmoduleroles_association\/\$ref$/,
    // The SDK goes past an optional role: it reads its setting, its setting POST is held, it reads the row again, its first solution add is
    // held, and it ends.
    tail: (k) => [...settingReads(k), HELD('post', `${k.root}/appsettings`), settingReads(k)[1], HELD('post', `${k.root}/AddSolutionComponent`), ...leftBehind(k)],
    printed: 'record',
  },
];

const notTo = (url) => String(url).split('?')[0];
// A read the SDK cannot use ends it there, before its first write: no record, nothing else sent, its own line printed.
const readEnding = (why, printed) => ({ why, printed });
const SOLUTION_META = "GET /EntityDefinitions(LogicalName='solution')?$select=EntitySetName#0";
const SOLUTION_ROW = "GET /solutions?$select=solutionid%2Cuniquename%2Cfriendlyname%2Cismanaged&$filter=uniquename%20eq%20'ContosoCore'&$top=1#0";
const otherOrigin = (k, step) => ({
  ok: false,
  code: 'CONNECTION_ERROR',
  error: `Transport failure reaching ${notTo(step.url)}: Refusing to send the Dataverse token for ${k.origin} to a different origin (${new URL(step.url).origin}); the request URL must be under the --env org URL.`,
  written: false,
});
const notAnswered = (where) => (k, step, was) => ({ ok: false, code: 'CONNECTION_ERROR', error: `HTTP 404 from ${notTo(was.url)}: the fake org does not answer GET ${where}`, written: false });
const noAnswer = (what) => () => ({ ok: false, error: `Cannot read properties of ${what} (reading 'status')`, written: false });
/**
 * The first-run cells whose real SDK ends on a failure of its own, where the pure replay (which replays the captured calls past it) does not:
 * each with why, the call it ends after (`through`, the mutated call when absent), the requests it makes next, the record it leaves and its
 * printed line. Keyed by the cell (history, boundary, call, key, operation).
 */
const SDK_ENDINGS = {
  [`h1 read-request ${SOLUTION_META} /url/{url}/origin substitute`]: readEnding('the client refuses to send the token to another origin', otherOrigin),
  [`h1 read-request ${SOLUTION_META} /url/{url}/path[0] remove`]: readEnding('the fake org answers an address it does not serve 404', notAnswered("/data/v9.0/EntityDefinitions(LogicalName='solution')?$select=EntitySetName")),
  [`h1 answer ${SOLUTION_META} /answered/answer remove`]: readEnding('the SDK reads the status of an answer that is not there', noAnswer('undefined')),
  [`h1 answer ${SOLUTION_META} /answered/answer null`]: readEnding('the SDK reads the status of a null answer', noAnswer('null')),
  [`h1 read-request ${SOLUTION_ROW} /url/{url}/origin substitute`]: readEnding('the client refuses to send the token to another origin', otherOrigin),
  [`h1 read-request ${SOLUTION_ROW} /url/{url}/path[3] remove`]: readEnding('the fake org answers an address it does not serve 404', notAnswered("?$select=solutionid,uniquename,friendlyname,ismanaged&$filter=uniquename eq 'ContosoCore'&$top=1")),
  [`h1 answer ${SOLUTION_ROW} /answered/answer remove`]: readEnding('the SDK reads the status of an answer that is not there', noAnswer('undefined')),
  [`h1 answer ${SOLUTION_ROW} /answered/answer null`]: readEnding('the SDK reads the status of a null answer', noAnswer('null')),
  ["h1 answer GET /appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid%2Cname%2Cappmoduleidunique&$filter=uniquename%20eq%20'account_metrics_<suffix>'&$top=1#0 /answered/answer/body continuation"]:
    readEnding('the SDK refuses an app lookup that answers no app but says more rows exist', (k) => ({ ok: false, code: 'CONNECTION_ERROR', error: `HTTP 200 from ${k.root}/appmodules/${RUM}: the app lookup for '${k.u}' answered no app but says more rows exist`, written: false })),
  'h1 request POST /appmodules#0 /body/appmoduleid substitute': {
    why: 'the fake org answers the create with the id it was sent; the SDK takes an answer naming another id than its own as no completed create',
    tail: (k) => leftBehind(k),
    lines: (exp) => exp.lines.slice(0, exp.lines.findIndex((l) => l.kind === 'settle' && l.key === 'app') + 1),
    printed: (k, step) => pushUnknown(k, `HTTP 204 from ${k.root}/appmodules: The answer to the appmodule create is not a completed create (its OData-EntityId names another id ('${step.body.appmoduleid}')): nothing was written after it.`, { nameTakenBy: { appId: step.body.appmoduleid } }),
  },
  'h1 answer GET /appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid%2Cappmoduleidunique%2Ccomponentstate&$filter=appmoduleid%20eq%20<id>#0 /answered/answer/body/value[0]/appmoduleidunique pair': {
    why: 'the SDK reads the app\'s components by the unique id it was answered; the fake org holds none under another id, so the SDK finds its sitemap by name and component and ends before its publish',
    tail: (k, step) => {
      const other = step.answered.answer.body.value[0].appmoduleidunique;
      return [
        GET(`${k.root}/appmodulecomponents?$select=objectid&$filter=_appmoduleidunique_value%20eq%20${other}%20and%20componenttype%20eq%2062`),
        GET(`${k.root}/sitemaps?$select=sitemapid&$filter=sitemapnameunique%20eq%20'${k.u}'&$top=1`),
        GET(`${k.root}/appmodulecomponents?$select=_appmoduleidunique_value&$filter=componenttype%20eq%2062%20and%20objectid%20eq%20${k.sitemapId}`),
        GET(`${k.root}/appmodules/${RUM}?$select=appmoduleid&$filter=appmoduleidunique%20eq%20${k.layer}`),
        GET(`${k.root}/sitemaps(${k.sitemapId})?$select=sitemapid`),
        GET(`${k.root}/sitemaps/${RUM}?$select=sitemapid%2Csitemapname%2Csitemapnameunique%2Csitemapxml&$filter=sitemapid%20eq%20${k.sitemapId}&$top=1`),
        GET(`${k.root}/appmodules/${RUM}?$select=appmoduleid%2Cappmoduleidunique%2Ccomponentstate&$filter=appmoduleid%20eq%20${k.appId}`),
        GET(`${k.root}/appmodulecomponents?$select=objectid&$filter=_appmoduleidunique_value%20eq%20${k.layer}%20and%20componenttype%20eq%2062`),
        ...leftBehind(k),
      ];
    },
    lines: (exp) => exp.lines.filter((l) => !(l.kind === 'announce' && l.key === 'publish')),
    printed: (k) => ({
      ok: false,
      code: 'APP_SITEMAP_UNRESOLVED',
      error: `Refusing to fetch app '${k.appId}': its sitemap link changed while it was read (sitemap '${k.sitemapId}' by name, then '${k.sitemapId}' by component). Nothing was saved. Retry.`,
      written: true,
      stage: 'publish',
      appId: k.appId,
      uniqueName: k.u,
      sitemapId: k.sitemapId,
      left: { app: true, sitemap: true },
      published: false,
      unpublishedChanges: true,
      addedToSolution: true,
      inSolution: ['app', 'sitemap', 'pages'],
    }),
  },
};

/** The captured create's ids, as its record names them, and the child's record file: what a declared outcome is written in. */
function idsOf(manifest, file) {
  const root = manifest.service;
  return { root, origin: new URL(root).origin, appId: manifest.app.id, u: manifest.app.uniqueName, sitemapId: manifest.sitemap.id, layer: stableId('layer', manifest.app.id), file };
}
/** The tail's requests numbered from call `after` on: each forwarded, or held when the record refuses it again. */
function numbered(tail, after) {
  const forwarded = [];
  const held = [];
  tail.forEach((q, n) => (q.held ? held : forwarded).push({ i: after + 1 + n, verb: q.verb, url: q.url, ...(q.held ? {} : { body: undefined, options: undefined }) }));
  return { forwarded, held };
}

/**
 * The first run a child is expected to make: `exp` the pure model's expected outcome for the cell, `steps` the cell's (mutated) steps, `base`
 * the unmutated replay, `captured` the captured child, `ctx` the cell ({ cell, i: the mutated call, baseSteps, manifest: the captured
 * record's, file: the child's record }). A cell the SDK ends on its own (SDK_ENDINGS) ends as declared; a cell whose write the record refuses
 * goes on as the SDK does after that refusal (AFTER_REFUSAL); a cell ending as the captured run did ends with its exit and printed line. Any
 * other ending has no declared real outcome, and throws.
 */
function expectFirst(exp, steps, base, captured, ctx) {
  const byI = new Map(steps.filter((s) => s.t === 'call').map((s) => [s.i, s]));
  const req = (i) => requestOf(byI.get(i));
  const k = idsOf(ctx.manifest, ctx.file);
  const ending = SDK_ENDINGS[ctx.cell];
  if (ending) {
    const through = ctx.i;
    const step = byI.get(through);
    const was = ctx.baseSteps.find((s) => s.t === 'call' && s.i === through);
    const tail = numbered(ending.tail ? ending.tail(k, step) : [], through);
    return {
      forwarded: [...exp.forwarded.filter((i) => i <= through).map(req), ...tail.forwarded],
      refused: null,
      held: tail.held,
      killed: null,
      lines: ending.lines ? clone(ending.lines(exp)) : [],
      exit: 1,
      result: ending.printed(k, step, was),
    };
  }
  if (exp.refused !== null && exp.refused !== base.refused) {
    const was = ctx.baseSteps.find((s) => s.t === 'call' && s.i === exp.refused);
    const where = String(was.url).startsWith(k.root) ? String(was.url).slice(k.root.length) : null;
    const after = AFTER_REFUSAL.find((x) => x.verb === was.verb && where !== null && x.path.test(where));
    if (!after) throw new Error(`no declared continuation of the SDK after its ${was.verb} ${was.url} is refused`);
    const tail = numbered(after.tail(k), exp.refused);
    return {
      forwarded: [...exp.forwarded.map(req), ...tail.forwarded],
      refused: req(exp.refused),
      held: tail.held,
      killed: null,
      lines: clone(exp.lines),
      exit: 1,
      result: after.printed === 'record' ? recordStop(k, exp.why) : after.printed(k, exp.why),
    };
  }
  if (exp.killed !== base.killed || exp.refused !== base.refused) throw new Error(`no declared real outcome for ${ctx.cell}`);
  return {
    forwarded: exp.forwarded.map(req),
    refused: exp.refused === null ? null : req(exp.refused),
    held: [],
    killed: exp.killed,
    lines: clone(exp.lines),
    exit: captured.code,
    result: clone(captured.result),
  };
}

/**
 * The write routes the fake org answers whatever their address carries beyond the route (helpers/fake-apps-org.js): a role association
 * under any app id in its address, a sitemap create under any query. A recovery's request sent elsewhere on the same route is answered as the
 * captured one was - not the 404 the pure replay's client gives an address the capture never met.
 */
const FAKE_WRITE_ROUTES = [
  { what: 'a role association, whatever app id its address names', method: 'POST', route: /^\/appmodules\([^)]*\)\/appmoduleroles_association\/\$ref$/ },
  { what: 'a sitemap create, whatever its query', method: 'POST', route: /^\/sitemaps(\?|$)/ },
];
/** The fake route a recovery's changed request still reaches as the captured one did, or null. */
function fakeAnswered(root, captured, sent) {
  const rel = (url) => (String(url).startsWith(root) ? String(url).slice(root.length) : null);
  const was = rel(captured.url);
  const now = rel(sent.url);
  if (was === null || now === null || was === now || captured.method !== sent.method) return null;
  return FAKE_WRITE_ROUTES.find((r) => r.method === sent.method && r.route.test(was) && r.route.test(now)) || null;
}

/**
 * The opener's own stop for a record whose lines are rewritten with their checksums recomputed (scripts/host/app-create-journal.js readLines):
 * each line must carry the sequence number of its place; the first that does not ends the reading - the first line as not one this tool wrote,
 * a later one as damaged. null when every line carries its own.
 */
function openerStop(lines) {
  const n = lines.findIndex((l, at) => !isObject(l) || l.seq !== at + 1);
  if (n < 0) return null;
  return n === 0 ? 'could not be used: its first line is not one this tool wrote' : `could not be used: its line ${n + 1} is damaged, out of order or missing`;
}

/**
 * How the fake org's page server (helpers/fake-genpage-server.js) answers a changed page read where the pure pin replay, which answers an
 * address the capture never met 404, does not: the page by its id in any case and whatever query it repeats; a draft page only to a read
 * carrying `MSCRM.IncludeUnpublished: true` (any other read of it is a 404); and the client refuses another origin before anything goes.
 * Keyed by the cell; each is the real outcome as the pure replay states outcomes: `pins` (the run goes on as captured) or `failed`.
 */
const PAGE_SERVER = {
  'h1 raw-request GET /uxagentprojects(<id>)?$select=uxagentprojectid%2Cname#0 /url/{url}/origin substitute': {
    // The page backend names the address it meant to read (the read as the SDK made it), and the other origin it was handed.
    why: 'the client refuses to send the token to another origin',
    failed: (k, page, step, was) => `could not read page ${page}: Transport failure reaching ${notTo(was.url)}: Refusing to send the Dataverse token for ${k.origin} to a different origin (${new URL(step.url).origin}); the request URL must be under the --env org URL.`,
  },
  'h1 raw-request GET /uxagentprojects(<id>)?$select=uxagentprojectid%2Cname#0 /url/{url}/path[3] case': { why: 'the page server finds the page by its id in any case', pins: true },
  'h1 raw-request GET /uxagentprojects(<id>)?$select=uxagentprojectid%2Cname#0 /url/{url}/query[0] duplicate': { why: 'the page server reads a repeated $select once', pins: true },
  'h1 raw-request GET /uxagentprojects(<id>)?$select=uxagentprojectid%2Cname#0 /options null': {
    why: 'without its options the read does not ask for unpublished rows, and the page is a draft', failed: (k, page) => `page ${page} does not exist in this environment` },
  'h1 raw-request GET /uxagentprojects(<id>)?$select=uxagentprojectid%2Cname#0 /options/headers/MSCRM.IncludeUnpublished retype': {
    why: 'a header that is not the text `true` does not ask for unpublished rows, and the page is a draft', failed: (k, page) => `page ${page} does not exist in this environment` },
  'h1 raw-request GET /uxagentprojects(<id>)?$select=uxagentprojectid%2Cname#0 /options/headers/MSCRM.IncludeUnpublished wrap': {
    why: 'a header that is not the text `true` does not ask for unpublished rows, and the page is a draft', failed: (k, page) => `page ${page} does not exist in this environment` },
};
/**
 * The run a child is expected to make when a view-pin read is changed: `exp` the pure pin replay's outcome ({ pins } or { failed }), `captured`
 * the captured child and its record's lines. A page read that fails ends the create before anything is written: a page that is not there
 * (engine/read/genpage-view.js) is GENPAGE_NOT_FOUND, any other failure GENPAGE_UNREADABLE; nothing is recorded. `ctx.requests` the reads the
 * pure replay made, in order; where the page server answers otherwise, the reads go on as captured with the changed one (`ctx.raws`), or end at
 * the changed one (`ctx.s`) when it fails there.
 */
function expectRaw(exp, captured, lines, ctx) {
  const k = idsOf(ctx.manifest, null);
  const real = PAGE_SERVER[ctx.cell];
  const page = ctx.manifest.pages[0].id;
  const failed = real ? (real.pins ? null : real.failed(k, page, ctx.step, ctx.was)) : exp.failed || null;
  const asRead = (list) => list.map((x) => ({ verb: x.verb, url: x.url, body: clone(x.body), options: clone(x.options) }));
  const requests = real ? asRead(real.pins ? ctx.raws : ctx.raws.slice(0, ctx.s + 1)) : clone(ctx.requests);
  if (failed === null) return { requests, pins: clone(real ? ctx.capturedPins : exp.pins), exit: captured.code, result: clone(captured.result), lines: lines.map(strip) };
  return { requests, pins: undefined, exit: 1, result: { ok: false, code: /does not exist in this environment$/.test(failed) ? 'GENPAGE_NOT_FOUND' : 'GENPAGE_UNREADABLE', error: failed, written: false }, lines: [] };
}

// The headers the command line's client adds to every request (scripts/host/sdk-http-client.js, the fake org's token): not the caller's.
const CLIENT_HEADERS = { Authorization: 'Bearer test-token', Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0', 'Content-Type': 'application/json; charset=utf-8' };
const textOf = (body) => {
  if (typeof body !== 'string') return body;
  try { return JSON.parse(body); } catch { return body; }
};
/** A request as the org was handed it: its method, address, body (parsed when it is JSON) and the caller's own headers. */
function wireOf(a) {
  const headers = Object.fromEntries(Object.entries(a.headers || {}).filter(([k, v]) => CLIENT_HEADERS[k] !== v));
  return { method: a.method, url: a.url, body: textOf(a.body), headers: Object.keys(headers).length ? headers : undefined };
}
/**
 * A request the model says the recovery's client sends, as the org is handed it: a GET or DELETE carries no body, and nor does a request whose
 * body is null (engine/transport/http-client.js: a body is written only when it is neither undefined nor null).
 */
function wireExpected(e) {
  const headers = e.headers && Object.keys(e.headers).length ? e.headers : undefined;
  const bodied = e.method !== 'GET' && e.method !== 'DELETE' && e.body !== null;
  return { method: e.method, url: e.url, body: bodied ? clone(e.body) : undefined, headers: clone(headers) };
}

/**
 * What a rerun child did: the address of every read its recovery made, in order; every request its recovery's sends handed the org (the org's
 * own log, each send's span of it), the lines it appended, its exit, its printed result, and its record (kept or not).
 */
function rerunEffects(r, kept) {
  return {
    read: r.events.filter((e) => e.t === 'read').map((e) => e.path),
    sent: r.events.filter((e) => e.t === 'send').flatMap((e) => r.attempts.slice(e.wire[0], e.wire[1]).map(wireOf)),
    appended: r.events.filter((e) => e.t === 'append').map((e) => strip(e.line)),
    exit: r.code,
    result: r.result,
    kept,
  };
}

/**
 * The rerun a child is expected to make, from the pure model's expected outcome `exp` and the reads the model made (`read`, in order): done and
 * its report, or unresolved and its record kept.
 */
function expectRerun(exp, file, unresolvedResult, read) {
  return {
    read: clone(read),
    sent: exp.sent.map(wireExpected),
    appended: clone(exp.appended).map(strip),
    exit: exp.done ? 0 : 1,
    result: exp.done ? clone(exp.result) : unresolvedResult(exp, file),
    kept: !exp.done,
  };
}

module.exports = {
  drawsOf, alignDraws, firstEffects, expectFirst, expectRaw, rerunEffects, expectRerun, fakeAnswered, openerStop, differences, isObject,
  AFTER_REFUSAL, SDK_ENDINGS, FAKE_WRITE_ROUTES, PAGE_SERVER,
};
