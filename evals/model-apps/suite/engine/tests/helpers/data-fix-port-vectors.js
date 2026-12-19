'use strict';
// Vectors of the data fix (engine/data/fix-runner.js) made over ports and a stand-in SDK that are plain ECMAScript, so the SAME
// vectors run in Node and inside a hosted realm (helpers/hosted-realm.js), where nothing the module reaches for can come from Node:
// a folder kept in a Map, a clock that counts, leases that record and can be held, and an SDK that answers a fixed plan and fixed
// results. The scripts/tests data fix golden pins the real decisions over the real SDK; these show the module takes nothing else.

const APP = '/work/app';
const ORIGIN = 'https://contoso.crm.dynamics.com';
const USER = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const PLAN = 'aaaaaaaa-0000-4000-8000-000000000001';
const REVERT = 'aaaaaaaa-0000-4000-8000-000000000002';
const ROWS = ['bbbbbbbb-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002'];

function memoryPorts(log, state) {
  const texts = new Map();
  const dirs = new Set(['/']);
  const made = new Set();
  const join = (...parts) => parts.join('/').replace(/\/+/g, '/');
  const dirname = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
  const basename = (p) => p.slice(p.lastIndexOf('/') + 1);
  const mkdirp = (dir) => {
    for (let d = dir; d !== '/' && !dirs.has(d); d = dirname(d)) dirs.add(d);
  };
  const files = {
    join,
    resolve: (p) => p,
    basename,
    dirname,
    readText: (file) => {
      if (!texts.has(file)) throw new Error(`ENOENT: ${file}`);
      return texts.get(file);
    },
    readdir: (dir) => [...texts.keys()].filter((f) => dirname(f) === dir).map(basename).sort(),
    mkdirp,
  };
  let tick = 0;
  const clock = { now: () => Date.UTC(2024, 0, 1) + (tick += 1000) };
  const operations = {
    exists: (file) => texts.has(file) || dirs.has(file),
    mkdirNew: (dir) => {
      if (dirs.has(dir)) throw new Error(`EEXIST: ${dir}`);
      if (!dirs.has(dirname(dir))) throw new Error(`ENOENT: ${dirname(dir)}`);
      dirs.add(dir);
    },
    // A text, or the text in parts (a data fix's result): the folder keeps the text either way.
    createPrivate: (dir, name, text) => {
      const file = join(dir, name);
      texts.set(file, typeof text === 'string' ? text : [...text].join(''));
      log.push(`private ${file}`);
      return file;
    },
    // A record added to the end of a private file. The first record for a file makes it, and a file that is there already is refused
    // (EEXIST), as the host's exclusive create refuses it; each later record is added to a file this port made.
    appendPrivate: (file, text) => {
      if (!made.has(file)) {
        if (texts.has(file)) throw Object.assign(new Error(`EEXIST: ${file}`), { code: 'EEXIST' });
        made.add(file);
        texts.set(file, '');
      }
      if (!texts.has(file)) throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
      texts.set(file, texts.get(file) + text);
      log.push(`append ${file}`);
    },
    // Each whole line of a file, in order, until the caller answers false; a last line with no line end is not given. True when the
    // file ended with a whole line, false when it did not, nothing when the caller stopped the read.
    readLines: (file, onLine) => {
      if (!texts.has(file)) throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
      const lines = texts.get(file).split('\n');
      const tail = lines.pop();
      for (const line of lines) if (onLine(line) === false) return undefined;
      return tail === '';
    },
    acquireLease: (root, options) => {
      log.push(`lease ${root} ${options.file}`);
      return state.leaseHeld ? { ok: false, reason: 'held by a test' } : { ok: true, file: options.file };
    },
    releaseLease: (lease) => { log.push(`release ${lease.file}`); },
    withAppBuildLease: (args, operation) => {
      log.push(`build lease ${args.appUniqueName} ${args.workspaceDir}`);
      if (state.buildHeld) {
        const err = new Error('held');
        err.code = 'build-locked';
        throw err;
      }
      return operation();
    },
    applyWorkspaceOf: ({ appDir, workspaceDir }) => workspaceDir || join(appDir, '.maker-workspace'),
    platform: () => 'win32',
  };
  return { ports: { files, clock, operations }, texts };
}

const plan = () => ({
  kind: 'dataFixPlan',
  planId: PLAN,
  table: { logicalName: 'contoso_ticket' },
  selection: { by: 'filter', filter: "contoso_status eq 'open'", maxRows: 10, matched: 2 },
  columns: [{ logicalName: 'contoso_note' }],
  rows: ROWS.map((id, i) => ({ id, name: `Ticket ${i}`, etag: `W/"${101 + i}"`, before: { contoso_note: `old ${i}` }, after: { contoso_note: 'fixed' } })),
  unchanged: [],
  excluded: [],
  missing: [],
  staleSinceRead: [],
});

const applied = (rows) => ({
  complete: true,
  counts: { applied: rows.length },
  verification: { asPlanned: rows.length, notAsPlanned: 0, unverified: 0 },
  outcomes: rows.map((r) => ({ id: r.id, status: 'applied', verification: 'asPlanned' })),
  throttle: { waits: 0, waitedMs: 0 },
});

function standInSdk(log) {
  return {
    planDataFix: async () => plan(),
    applyDataFix: async (sent) => {
      log.push(`sdk apply ${sent.planId} ${sent.rows.length}`);
      if (sent.planId === PLAN) return { ...applied(sent.rows), revert: { kind: 'dataFixPlan', planId: REVERT, table: sent.table, selection: { by: 'rows' }, columns: sent.columns, rows: sent.rows.map((r) => ({ id: r.id, name: r.name, before: r.after, after: r.before })), unchanged: [], excluded: [], missing: [], staleSinceRead: [] } };
      return applied(sent.rows);
    },
  };
}

// `wrap` (optional) hands the ports through a caller's wrapper first: a test that counts each port read passes one.
function dataFixPortVectors(engine, wrap) {
  return dataFixSteps((ports, session) => {
    const runner = engine.createDataFixRunner(wrap ? wrap(ports) : ports);
    const verb = (name) => (args) => runner[name]({ ...session, ...args });
    return { planDataFix: verb('planDataFix'), applyApprovedPlan: verb('applyApprovedPlan'), resumeRemaining: verb('resumeRemaining'), revertApplied: verb('revertApplied') };
  });
}

// The steps, over a runner `makeRunner(ports, session)` makes from the in-memory ports and the session (origin, HttpClient, SDK
// factory): the runner's own methods (above), or the engine's data.fix operation over the same ports (data-fix-op-vectors.js).
async function dataFixSteps(makeRunner) {
  const log = [];
  const state = { leaseHeld: false, buildHeld: false };
  const { ports, texts } = memoryPorts(log, state);
  const httpClient = { get: async (url) => { log.push(`GET ${url}`); return { status: 200, body: { UserId: USER, OrganizationId: ORG } }; } };
  const runner = makeRunner(ports, { origin: ORIGIN, httpClient, makeSdk: () => standInSdk(log) });
  const base = { appDir: APP };
  const steps = [];
  const at = async (name, fn) => {
    try {
      steps.push({ step: name, ok: await fn() });
    } catch (err) {
      steps.push({ step: name, error: { name: err.name, code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } });
    }
  };
  let digest = null;
  let revertDigest = null;
  await at('plan', async () => { const r = await runner.planDataFix({ ...base, request: { table: 'contoso_ticket', filter: "contoso_status eq 'open'", set: { contoso_note: 'fixed' }, maxRows: 10 } }); digest = r.planDigest; return r; });
  await at('plan the same plan again', () => runner.planDataFix({ ...base, request: { table: 'contoso_ticket', filter: "contoso_status eq 'open'", set: { contoso_note: 'fixed' }, maxRows: 10 } }));
  state.leaseHeld = true;
  await at('apply while the lease is held', () => runner.applyApprovedPlan({ ...base, planId: PLAN, approve: digest }));
  state.leaseHeld = false;
  state.buildHeld = true;
  await at('apply while a build holds the app', () => runner.applyApprovedPlan({ ...base, appUniqueName: 'Contoso_App', planId: PLAN, approve: digest }));
  state.buildHeld = false;
  await at('apply bound to the app', () => runner.applyApprovedPlan({ ...base, appUniqueName: 'Contoso_App', planId: PLAN, approve: digest }));
  await at('apply again', () => runner.applyApprovedPlan({ ...base, appUniqueName: 'Contoso_App', planId: PLAN, approve: digest }));
  await at('resume without the app', () => runner.resumeRemaining({ ...base, planId: PLAN, approve: digest }));
  await at('resume', () => runner.resumeRemaining({ ...base, appUniqueName: 'CONTOSO_APP', planId: PLAN, approve: digest }));
  await at('revert review', async () => { const r = await runner.revertApplied({ ...base, appUniqueName: 'Contoso_App', planId: PLAN }); revertDigest = r.revertDigest; return r; });
  await at('revert', () => runner.revertApplied({ ...base, appUniqueName: 'Contoso_App', planId: PLAN, approve: revertDigest }));
  await at('revert again', () => runner.revertApplied({ ...base, appUniqueName: 'Contoso_App', planId: PLAN, approve: revertDigest }));
  const files = [...texts.keys()].sort().map((file) => ({ file, text: texts.get(file) }));
  // A second, fresh folder: the SDK throws after its first write may have gone out (not a refusal before writing), so
  // the plan's lease must still be released and the send left without a result.
  const cutLog = [];
  const cut = memoryPorts(cutLog, { leaseHeld: false, buildHeld: false });
  const cutSdk = () => ({ ...standInSdk(cutLog), applyDataFix: async () => { cutLog.push('sdk apply throws'); const err = new Error('socket hang up'); err.code = 'ECONNRESET'; throw err; } });
  const cutHttp = { get: async (url) => { cutLog.push(`GET ${url}`); return { status: 200, body: { UserId: USER, OrganizationId: ORG } }; } };
  const cutRunner = makeRunner(cut.ports, { origin: ORIGIN, httpClient: cutHttp, makeSdk: cutSdk });
  const cutBase = base;
  let cutDigest = null;
  await at('cut: plan', async () => { const r = await cutRunner.planDataFix({ ...cutBase, request: { table: 'contoso_ticket', filter: "contoso_status eq 'open'", set: { contoso_note: 'fixed' }, maxRows: 10 } }); cutDigest = r.planDigest; return r; });
  await at('cut: apply, the SDK throwing mid-send', () => cutRunner.applyApprovedPlan({ ...cutBase, appUniqueName: 'Contoso_App', planId: PLAN, approve: cutDigest }));
  await at('cut: apply again', () => cutRunner.applyApprovedPlan({ ...cutBase, appUniqueName: 'Contoso_App', planId: PLAN, approve: cutDigest }));
  const cutFiles = [...cut.texts.keys()].sort().map((file) => ({ file, text: cut.texts.get(file) }));
  return JSON.parse(JSON.stringify({ steps, log, files, cut: { log: cutLog, files: cutFiles } }));
}

module.exports = { dataFixPortVectors, dataFixSteps, memoryPorts, standInSdk, plan, APP, ORIGIN, USER, ORG, PLAN };
