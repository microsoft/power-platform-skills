'use strict'; // @test area=build layer=root kind=guard
// The containment scan the main Dataverse role's Web API root rule is gated on (engine/gates/roles.js): over every committed
// command-line recording — the route oracle's physical sends, and the download and teardown-plan oracles' requests — each request
// is classified as
//   dataverse    on the run's own environment origin, under a Web API root the engine speaks (`/api/data/v9.0/`, `/api/data/v9.2/`);
//   compat       one of the compat role's reads on a Power Apps host (roles.js `compatRead`): never the Dataverse role's;
//   outside      on the environment origin but outside the Web API root: a send the main role refuses;
//   unclassified anything else.
// Holding the main role to the Web API root is safe only while this scan finds no `outside` and no `unclassified` request, so
// the scan stays on: each new recording is held to it as it lands, and a recording that needs an outside send fails here, where
// it is seen, instead of being refused at run time.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { compatRead } = require('../../../../../../plugins/model-apps/engine/gates/roles.js');
const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
const { recordingsDir, recordingsSkip } = require('../helpers/recordings-dir.js');
// The registries the recorders themselves `--check` against: the route oracle's scenario modules (record-route-oracle.js
// SCENARIOS/<operation>/scenarios.js), and the download and teardown-plan oracles' CASES and APPROVED.
const { SCENARIOS: ROUTE_SCENARIOS } = require('../record-route-oracle.js');
const DOWNLOAD = require('../helpers/download-oracle.js');
const TEARDOWN_PLAN = require('../helpers/teardown-plan-oracle.js');

const skip = recordingsSkip('route-oracle') || recordingsSkip('download-oracle');
// roles.js API_ROOT, then the '/' a resource starts with.
const WEB_API = /^\/api\/data\/v9\.[02]\//;
// The environment every recording is made against (its `transport` event names it; download-oracle.js's `--env` argument).
const PLACEHOLDER_ENV = 'https://contoso.crm.dynamics.com';

// The compat role only reads, so a compat URL counts as one of its reads only when the request is a GET. The recordings name
// neither the role nor the audience of a send, so the method and the URL are all the scan can hold a request to.
function classify(url, environment, method) {
  const facts = typeof url === 'string' ? nodeUrlFacts(url) : null;
  if (!facts) return 'unclassified';
  if (facts.origin === environment) return WEB_API.test(facts.pathname) ? 'dataverse' : 'outside';
  return method === 'GET' && compatRead(facts) ? 'compat' : 'unclassified';
}

// The tracked corpus, derived from the registries rather than counted: each registered scenario or case names exactly one
// recording file, `recording` or `approved` (a pinned approved difference, which carries no requests by design). A route or
// download recording must carry at least one request. A teardown-plan recording must carry its `requests` list, which may be
// empty: four of its cases (invalid-spec, linked-workspace, malformed-receipt, misnamed-receipt) are refused before any
// request, by design. A recording removed, emptied, unreadable or left behind without its scenario is a miss, so a shrunk or
// stray corpus cannot pass as a clean one, and a change that registers a scenario needs no edit here.
const MAY_BE_EMPTY = new Set(['teardownPlan']);
// The route and download recordings that send nothing by design, by path under the recordings folder, each with why. A listed
// recording that sends is a miss too, so the list cannot outlive the reason.
const SENDS_NOTHING = new Map([
  ['route-oracle/plan/plan-offline.jsonl', 'a --no-live-plan dry run plans from the spec alone and never reaches the environment'],
  ['route-oracle/plan/plan-large-offline.jsonl', 'a --no-live-plan dry run plans from the spec alone and never reaches the environment'],
  ['route-oracle/plan/plan-pageless-offline.jsonl', 'a --no-live-plan dry run plans from the spec alone and never reaches the environment'],
  ['route-oracle/plan/plan-changed-only-offline.jsonl', 'a --no-live-plan dry run plans from the spec alone and never reaches the environment'],
  ['route-oracle/plan/plan-spec-crlf.jsonl', 'a --no-live-plan dry run plans from the spec alone and never reaches the environment'],
  ['route-oracle/plan/plan-spec-bom.jsonl', 'a spec file that starts with a byte order mark is refused as it is read: the plan never starts'],
  ['route-oracle/plan/plan-refused-spec.jsonl', 'a spec the build refuses is refused by its checks, before the plan reads anything'],
  ['route-oracle/verify/malformed-spec.jsonl', 'an app-spec.json that is not JSON is refused as it is read: the verification never starts'],
  ['route-oracle/verify/dispatch-malformed-spec.jsonl', 'an app-spec.json that is not JSON is refused as it is read: the verification never starts'],
  ['route-oracle/verify/refused-spec.jsonl', 'a spec with no app is refused by the verification\'s validation before anything is read'],
  ['route-oracle/verify/dispatch-refused-spec.jsonl', 'a spec with no app is refused by the verification\'s validation before anything is read'],
  ['route-oracle/verify/no-solution.jsonl', 'a spec that names no solution is refused by the verification\'s validation before anything is read'],
  ['download-oracle/managed-flag-alone.json', '--include-managed without --managed-manifest is a usage error, refused before sign-in'],
]);
const sendsNothing = (file) => SENDS_NOTHING.has(path.relative(path.dirname(recordingsDir('route-oracle')), path.resolve(file)).split(path.sep).join('/'));
function registered() {
  const entries = [];
  for (const operation of fs.readdirSync(ROUTE_SCENARIOS, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    const module = path.join(ROUTE_SCENARIOS, operation, 'scenarios.js');
    if (!fs.existsSync(module)) continue;
    for (const name of Object.keys(require(module).scenarios)) entries.push({ family: 'route', file: path.join(recordingsDir('route-oracle'), operation, `${name}.jsonl`), kind: 'recording' });
  }
  for (const [family, oracle] of [['download', DOWNLOAD], ['teardownPlan', TEARDOWN_PLAN]]) {
    for (const name of Object.keys(oracle.CASES)) entries.push({ family, file: oracle.goldenFile(name), kind: 'recording' });
    for (const name of Object.keys(oracle.APPROVED)) entries.push({ family, file: oracle.approvedFile(name), kind: 'approved' });
  }
  return new Map(entries.map((e) => [path.resolve(e.file), e]));
}
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

// Route recordings are JSON lines; a physical request is `{"ev":"send", "method", "url", ...}` and the run's environment is the
// `{"ev":"transport","environment":"https://contoso.crm.dynamics.com"}` line, e.g.:
//   {"ev":"send","op":"GET https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI","call":1,"attempt":1,"method":"GET","url":"…"}
const routeFiles = () => walk(recordingsDir('route-oracle')).filter((f) => f.endsWith('.jsonl')).sort();
function routeRequests(files = routeFiles()) {
  const out = [];
  for (const file of files) {
    let events;
    try {
      events = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    } catch {
      out.push({ file, method: null, url: null, environment: PLACEHOLDER_ENV, empty: true });
      continue;
    }
    const transport = events.find((e) => e.ev === 'transport');
    const environment = transport ? transport.environment : PLACEHOLDER_ENV;
    const sends = events.filter((e) => e.ev === 'send');
    if (sends.length === 0 && !sendsNothing(file)) out.push({ file, method: null, url: null, environment, empty: true });
    for (const e of sends) out.push({ file, method: e.method, url: e.url, environment });
  }
  return out;
}

// Download and teardown-plan recordings are JSON documents whose `requests` are `"<METHOD> <url> [h<n>]"`, e.g.
//   "GET https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI [h1]"
// (the header-set label last); the approved files beside them carry no requests.
const downloadFiles = () => walk(recordingsDir('download-oracle')).filter((f) => f.endsWith('.json')).sort();
const teardownPlanFiles = () => walk(TEARDOWN_PLAN.GOLDEN_DIR).filter((f) => f.endsWith('.json')).sort();
function documentRequests(files, approvedOf, mayBeEmpty) {
  const out = [];
  for (const file of files) {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      doc = null;
    }
    const approved = approvedOf(file);
    if (!doc || approved !== !Array.isArray(doc.requests) || (!approved && !mayBeEmpty && !sendsNothing(file) && doc.requests.length === 0)) {
      out.push({ file, method: null, url: null, environment: PLACEHOLDER_ENV, empty: true });
      continue;
    }
    for (const line of doc.requests || []) {
      const m = /^(\S+) (\S+)(?: \[h\d+\])?$/.exec(line);
      out.push(m ? { file, method: m[1], url: m[2], environment: PLACEHOLDER_ENV } : { file, method: null, url: line, environment: PLACEHOLDER_ENV });
    }
  }
  return out;
}

const tally = (requests) => requests.reduce((t, r) => { const c = r.empty ? 'empty' : classify(r.url, r.environment, r.method); t[c] = (t[c] || 0) + 1; return t; }, {});

test('containment scan: the classifier tells a Web API send, a compat read, an outside send and an unclassified one apart', () => {
  const env = PLACEHOLDER_ENV;
  assert.deepEqual([
    classify(`${env}/api/data/v9.2/WhoAmI`, env),
    classify(`${env}/api/data/v9.0/$batch`, env),
    classify(`${env}/api/data/v9.1/WhoAmI`, env),
    classify(`${env}/WebResources/contoso_x.js`, env),
    classify('https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/00000000-0000-0000-0000-000000000000', env, 'GET'),
    classify('https://unitedstates.api.powerapps.com/providers/Microsoft.PowerApps/connections', env, 'GET'),
    classify('https://unitedstates.api.powerapps.com/providers/Microsoft.PowerApps/apps', env, 'GET'),
    classify('https://fabrikam.crm.dynamics.com/api/data/v9.2/WhoAmI', env),
    classify('not a url', env),
  ], ['dataverse', 'dataverse', 'outside', 'outside', 'compat', 'compat', 'unclassified', 'unclassified', 'unclassified']);
});

// The scan over a set of recording files (by default every one under the scanned folders): every file no scenario or case
// registers, every registered file missing from the set, every recording that carries no request (or approved file that
// carries some), and every request that is not a Web API send or a compat read, as one line each. A file nobody registers is
// reported and not read.
function scanCorpus({ route = routeFiles(), download = downloadFiles(), teardownPlan = teardownPlanFiles() } = {}) {
  const registry = registered();
  const given = { route, download, teardownPlan };
  const misses = [];
  const known = {};
  for (const [family, files] of Object.entries(given)) {
    known[family] = files.filter((f) => {
      const entry = registry.get(path.resolve(f));
      if (entry && entry.family === family) return true;
      misses.push(`${family} ${f}: no registered scenario or case records it`);
      return false;
    });
    const present = new Set(files.map((f) => path.resolve(f)));
    for (const [file, entry] of registry) if (entry.family === family && !present.has(file)) misses.push(`${family} ${file}: registered, not recorded`);
  }
  const approvedOf = (file) => registry.get(path.resolve(file)).kind === 'approved';
  const routeReqs = routeRequests(known.route);
  const downloadReqs = documentRequests(known.download, approvedOf, MAY_BE_EMPTY.has('download'));
  const teardownPlanReqs = documentRequests(known.teardownPlan, approvedOf, MAY_BE_EMPTY.has('teardownPlan'));
  for (const r of [...routeReqs, ...downloadReqs]) if (!r.empty && sendsNothing(r.file)) misses.push(`${r.file}: listed as sending nothing, and sends ${r.method} ${r.url}`);
  for (const r of [...routeReqs, ...downloadReqs, ...teardownPlanReqs]) {
    const c = r.empty ? null : classify(r.url, r.environment, r.method);
    if (r.empty || !['dataverse', 'compat'].includes(c)) misses.push(`${r.file}: ${r.empty ? 'no requests, unreadable, or requests on an approved file' : `${c} ${r.method} ${r.url}`}`);
  }
  return { misses, route: routeReqs, download: downloadReqs, teardownPlan: teardownPlanReqs, registry };
}
test('containment scan: a compat URL is a compat read only when it is read — a write to it is unclassified', () => {
  const env = PLACEHOLDER_ENV;
  const compatUrl = 'https://unitedstates.api.powerapps.com/providers/Microsoft.PowerApps/connections';
  assert.deepEqual(['GET', 'POST', 'PATCH', 'DELETE', undefined].map((m) => classify(compatUrl, env, m)), ['compat', 'unclassified', 'unclassified', 'unclassified', 'unclassified']);
});

test('containment scan: a corpus that lost a recording, or holds one no scenario registers, does not pass', { skip }, () => {
  const lost = (given) => scanCorpus(given).misses;
  assert.match(lost({ route: routeFiles().slice(1) }).join('\n'), /registered, not recorded/, 'the first route recording removed');
  assert.match(lost({ download: downloadFiles().filter((f) => !f.endsWith('.approved.json')).slice(1) }).join('\n'), /registered, not recorded/, 'a download recording removed');
  assert.match(lost({ teardownPlan: teardownPlanFiles().slice(1) }).join('\n'), /registered, not recorded/, 'a teardown-plan recording removed');
  const stray = path.join(recordingsDir('route-oracle'), 'build', 'no-such-scenario.jsonl');
  assert.match(lost({ route: [...routeFiles(), stray] }).join('\n'), /no-such-scenario\.jsonl: no registered scenario or case records it/, 'a stray route file');
  // A download recording handed in as the route's is not the route's.
  assert.match(lost({ route: [...routeFiles(), downloadFiles()[0]] }).join('\n'), /no registered scenario or case records it/, 'another family\'s file');
});

test('containment scan: every recorded command-line request is under its environment’s v9.0 or v9.2 Web API root or is an allowlisted compat GET', { skip }, (t) => {
  const { misses, route, download, teardownPlan, registry } = scanCorpus();
  assert.ok(route.length > 0 && download.length > 0 && teardownPlan.length > 0, 'the scan read no recorded request');
  const files = {};
  for (const e of registry.values()) files[`${e.family} ${e.kind}`] = (files[`${e.family} ${e.kind}`] || 0) + 1;
  t.diagnostic(`registered ${JSON.stringify(files)}; route ${JSON.stringify(tally(route))}; download ${JSON.stringify(tally(download))}; teardown plan ${JSON.stringify(tally(teardownPlan))}`);
  assert.deepEqual(misses, []);
});