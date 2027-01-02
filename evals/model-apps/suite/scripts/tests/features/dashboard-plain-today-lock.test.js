'use strict'; // @test area=features layer=root kind=pin
// Today's route for a plain dashboard (one the spec does not declare under `reconcile: "declared"`): the command line's build entry over
// the real vendored SDK, its own HTTP client and the publication barrier it always runs with, against the strict lifecycle fake. What it
// reads and writes of its inputs, the promises it makes (its turns), the modules it loads, what it sends and in what order, and how its
// create pin is prepared and answered are locked, so a change made for the engine route cannot move any of them here.
//
// The create pin (host/dashboard-plain-publication.js) writes and reads back its `prepared` record entry exactly once before the one
// physical create leaves, and is told the transport's own answer once, before the SDK's push settles.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const asyncHooks = require('node:async_hooks');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createMakerSdk } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { buildModelApp } = require('../helpers/build-host-for-test.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const TOKEN = 'dashboard-plain-today-token-0123456789';
const BOARD = 'Status board';
const spec = () => ({
  schemaVersion: 2,
  solution: { uniqueName: 'ContosoBoards', displayName: 'Contoso Boards', publisherPrefix: 'contoso' },
  app: { name: 'Boards', uniqueName: 'contoso_boards' },
  entities: [{ schemaName: 'contact', displayName: 'Contact', existing: true, primaryAttribute: { schemaName: 'fullname', displayName: 'Full Name' }, columns: [] }],
  dashboards: [{ name: BOARD, tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }],
});

const digest = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
const recording = (target, name, trace) => new Proxy(target, {
  get(t, k, r) { if (typeof k === 'string') trace.push(`get ${name}.${k}`); return Reflect.get(t, k, r); },
  set(t, k, v, r) { trace.push(`set ${name}.${String(k)}`); return Reflect.set(t, k, v, r); },
  defineProperty(t, k, d) { trace.push(`define ${name}.${String(k)}`); return Reflect.defineProperty(t, k, d); },
  deleteProperty(t, k) { trace.push(`delete ${name}.${String(k)}`); return Reflect.deleteProperty(t, k); },
});
// The SDK's workspace storage in memory, so the SDK's own saves add no thread-pool timing to the run.
const memoryStorage = (root) => {
  const files = new Map();
  const at = (parts) => parts.join('/');
  const under = (parts) => [...files.keys()].filter((f) => f === at(parts) || f.startsWith(`${at(parts)}/`));
  return {
    getRoot: () => root,
    readText: async (parts) => (files.has(at(parts)) ? files.get(at(parts)) : null),
    writeTextAtomic: async (parts, text) => { files.set(at(parts), String(text)); },
    deleteFile: async (parts) => { files.delete(at(parts)); },
    deleteByPrefix: async (parts) => { for (const f of under(parts)) files.delete(f); },
    ensureContainer: async () => {},
    exists: async (parts) => under(parts).length > 0,
  };
};
const ROW_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// The build's dashboard record: `dashboard-publication.<sha256>.json` in its workspace (host/dashboard-create-journal.js).
const RECORD = /[\\/]dashboard-publication\.[0-9a-f]{64}\.json(\.[^\\/]*)?$/;
const isCreate = (method, where, text) => method === 'POST' && /\/systemforms(\?|$)/.test(where) && /"type":"?0"?/.test(String(text || ''));

// One build of the plain dashboard on today's route, narrowed to the solution and dashboards phases.
async function todays() {
  const org = createLifecycleOrg();
  const dir = makeTempDir('dash-plain-today-');
  const events = [];
  const wire = [];
  const record = [];
  const transport = async (req) => {
    const where = decodeURIComponent(new URL(req.url).pathname + new URL(req.url).search).replace(/^\/api\/data\/v9\.\d/, '');
    wire.push(`${req.method} ${where}`.replace(ROW_ID, '<row>'));
    if (isCreate(req.method, where, req.body)) events.push(`create leaves after the record: ${record.join(' ')}`);
    return org.request(req);
  };
  const barrier = createPublicationBarrier();
  // The pin the plain record asks the barrier for, watched: each answer it is told, and when its push settled (its release).
  const watched = Object.freeze({
    ...barrier,
    pinCreate: (args) => {
      const pin = barrier.pinCreate({ ...args, onAnswer: (res) => { events.push(`answer ${res && res.statusCode}`); return args.onAnswer(res); } });
      return { ...pin, release: () => { events.push('push settled'); return pin.release(); } };
    },
  });
  const client = createAzHttpClient(org.origin, { getToken: () => TOKEN, request: barrier.gateRequest(transport), sleep: async () => {} });
  const sdk = createMakerSdk({ workspaceStorage: memoryStorage(path.join(dir, 'sdk')), instanceUrl: org.origin, httpClient: client, solutionUniqueName: 'ContosoBoards', languageCode: 1033 });
  const provisionSdk = createMakerSdk({ workspaceStorage: memoryStorage(dir), instanceUrl: org.origin, httpClient: client, languageCode: 1033, createRecovery: 'adoptExact' });
  await provisionSdk.initWorkspace();
  const trace = [];
  let turns = 0;
  let counting = false;
  const hook = asyncHooks.createHook({ init(id, type) { if (counting && type === 'PROMISE') turns += 1; } });
  const { readFileSync, renameSync } = fs;
  fs.readFileSync = function read(file, ...rest) { if (RECORD.test(String(file))) record.push('read'); return readFileSync.call(this, file, ...rest); };
  fs.renameSync = function rename(from, to, ...rest) { if (RECORD.test(String(to))) record.push('write'); return renameSync.call(this, from, to, ...rest); };
  let out;
  try {
    out = await buildModelApp(spec(), { apply: true, publish: true, env: org.origin, workspaceDir: dir, appDir: dir, retryDelayMs: 0, preResolvedLanguageCode: 1033 }, {
      sdk, provisionSdk, publicationBarrier: watched, publicationSettle: { sleep: async () => {} }, warn: () => {}, log: () => {},
      runBuild: async (s, o) => {
        const opts = { ...o, phases: ['solution', 'dashboards'] };
        hook.enable();
        counting = true;
        try { return await runSdkBuild(recording(s, 'spec', trace), recording(opts, 'opts', trace)); } finally { counting = false; hook.disable(); }
      },
    });
  } finally {
    fs.readFileSync = readFileSync;
    fs.renameSync = renameSync;
  }
  const modules = Object.keys(require.cache).filter((f) => f.startsWith(PLUGIN) && !f.includes(`${path.sep}tests${path.sep}`)).map((f) => path.relative(PLUGIN, f).replace(/\\/g, '/')).sort();
  return { ok: out.ok, errors: out.errors, trace, turns, wire, events, modules, record };
}

// Measured on the code before the engine route's plain dashboards were made to publish. A warm process: the first build also loads
// modules the build requires lazily, which make promises of their own. The SDK then remembered each EntitySetName it was told: the
// solution table's second lookup is no longer sent (wire 6f633dc06616e860, 19 requests → 18) and turns fell from 647. Modules
// 0b0c0d2da93d8584 (was 91b7246c2b14c87d) since the standalone verify moved to the neutral client: host/ambient-ports.js left the
// loaded set and host/standalone-read.js joined it; reads, turns and requests are unchanged. Modules c69faeedb5c36203 since the build
// has one route: host/ambient-build-host.js left the loaded set (it became a test seam, since removed); the rest is unchanged. Modules
// 4e6ac13256d4935d since the default views' enrichment moved to engine/features/views/default-view-enrich-step.js, which joined the loaded set; reads, turns and requests are unchanged. Modules
// dda4089c15049f11 since a page turn binds the SDK core that compiles it: host/genpage-compiler-identity.js joined the loaded set; the rest is unchanged.
// Modules d2aa9f961bab290a since the sample rows' bulk insert is judged by engine/transport/insert-outcome.js (sent once, an unknown
// outcome a stop), which joined the loaded set; reads, turns and requests are unchanged.
// Reads a9076b0a34852fcf, turns 755 (from 639) and modules 089bdc7796dec696 on the newer SDK, whose pushes answer a typed outcome: the
// build then vetoes a final push of unknown outcome and holds the default views a lost write left (engine/managed/final-outcome-veto.js and
// host/default-view-holds.js join the loaded set and read opts.env and opts.workspaceDir); the requests are unchanged.
// Modules a505c03ceaebcc37 once both of those met: the newer SDK's set with host/genpage-compiler-identity.js and
// engine/transport/insert-outcome.js, and engine/transport/unanswered-create.js, which the readers of a create sent once moved to from host/retry-policy.js;
// reads, turns and requests are unchanged.
// Modules 01e1a019433115f5 since the shared Node ports (host/node/ports.js) hand out the workspace file and lock ports:
// host/node/state-files.js and host/node/state-locks.js joined the loaded set; reads, turns and requests are unchanged.
// Turns 822 (from 755) on the bundle from SDK commit 4e3a1001250e, whose own create and push make more promises; reads, wire and
// modules are unchanged.
// Turns 851 (from 822) and modules 107a461a22331097 since the engine sends its Dataverse requests through the SDK's own request call:
// each request answers its caller a few promise turns later, and engine/transport/dataverse-requests.js and engine/transport/request-port.js
// joined the loaded set; reads, wire and the order of the writes are unchanged.
// Modules be645bbf9b000653 since the writer's modules moved into engine/: the same code loads from its paths there and from the
// parts the larger modules were cut into; reads, turns and requests are unchanged.
// Modules 3a0d0aadeff4d78b since the app's role associations are read to their last page: engine/managed/later-pages.js, the pager the
// role read shares with the download's column reads, joined the loaded set; reads, turns and requests are unchanged.
// Modules aed9df9838893d60 since engine/contract/token-shapes.js, the rule output redaction reads a token by its shape with, joined the
// loaded set; reads, turns and requests are unchanged.
// Modules 50c124b976588b7e since engine/support/url-query.js, the part of that rule a URL's query is read with, joined it; reads, turns
// and requests are unchanged.
// Modules 20ad33d763a8f40c since the rule for a sample row's key (engine/contract/sample-row-key.js) and the sample-data step's reading of
// its lookup of existing rows under the key's fold (engine/features/tables/sample-key-answers.js) joined the loaded set; reads, turns
// and requests are unchanged.
// Modules 975f9dcb8b57aac8 since the SDK session's raw `dataverse` client and worded transport (engine/transport/dataverse-shim.js),
// cut out of the session when it took the facade's behaviours, joined the loaded set; reads, turns and requests are unchanged.
// Modules b24f17a9ccca635d since readers reach the SDK's members where the SDK places them (engine/support/sdk-families.js, which joined
// the loaded set); reads, turns and requests are unchanged.
// The build entry and writer now check whether an apply declares grants. Even without any grants, these checks read inputs.
// Renaming the SDK core changed only the loaded-module digest; the requests and turn count are unchanged.
// Modules 3b70334109fd9045 since change-set responses are read by engine/transport/change-set-answer.js, which
// engine/transport/dataverse-requests.js loads and which joined the loaded set; reads, turns and requests are unchanged.
// Turns 853 (from 851) since the build decides its sample rows without a key before its first write (two promises and no request for a spec
// without any). engine/features/tables/unkeyed-sample-rows.js loads only when a build has such rows, so it is not in this set; reads and requests are unchanged.
// Known platform collection names remove metadata lookups without changing the module set.
// Modules 814d25dc6b178317 since a build loads the verify command only when it verifies: that command and what only it loads (20 modules) left the set, none
// joined it; reads, turns and requests are unchanged.
// Modules fecc20ccd1c143a6 since engine/build/writer/run-save-conflicts.js, the saves that can meet a change made meanwhile, joined the loaded set; and reads
// abc6e1a045c538b5 since it asks three options as the run is set up (apply, workspaceDir, env). Turns and requests are unchanged.
// Reads c619f382b96e44ba since the build, once its steps are over, asks whether the workspace owes the solution's creation record anything; turns, modules and requests are unchanged.
const TODAY = Object.freeze({ reads: '2f358fabf4cbb8ad', turns: 831, wire: '25bac3543b234242', modules: 'd197600b19d3a767' }); // the changes of the set above, and those of the reads, together

test("today's route, a plain iframe dashboard: the same reads and writes of its inputs, turns, modules and requests", async () => {
  await todays();
  const r = await todays();
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const seen = { reads: digest(r.trace), turns: r.turns, wire: digest(r.wire), modules: digest(r.modules) };
  assert.deepEqual(seen, TODAY);
});

test("today's route, a plain iframe dashboard: created once, published once, then added; its record prepared once before the create leaves and told the answer once before the push settles", async () => {
  const r = await todays();
  const posts = r.wire.filter((w) => w.startsWith('POST'));
  assert.deepEqual(posts.filter((w) => /systemforms|PublishXml|AddSolutionComponent/.test(w)), ['POST /systemforms?$select=formid', 'POST /PublishXml', 'POST /AddSolutionComponent']);
  assert.deepEqual(r.events, ['create leaves after the record: write read read', 'answer 201', 'push settled']);
});
