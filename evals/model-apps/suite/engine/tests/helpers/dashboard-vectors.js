'use strict';
// Scenarios for the dashboard modules a declared or plain dashboard's build runs through (the recovery workspace, the create
// reopen, the plain publication's recovery and answer rules, and the declared reconcile's pure members and publish), written
// against the modules handed in so the same scenario runs on the library's Node modules and on the engine's own instances in
// the bare-V8 realm (helpers/hosted-realm.js), and the two can be compared request for request.
//
// The world (dashboardWorld) is what a host hands those modules, in memory and recorded in one `log`, in order:
//   scratch   make(prefix) answers `scratch-<n>`; remove(dir) is logged, and throws when `failRemove` is set (a folder that
//             could not be removed);
//   maker     the maker SDK module: createNodeWorkspaceStorage(dir) and createMakerSdk(options) are logged with what decides
//             them; the SDK it makes logs initWorkspace (which throws when `failInit` is set) and dispose.
// Nothing here reads a clock, a file or the network.
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');
const { createMemoryManagedStore } = require('./memory-managed-store.js');
const { systemFormRootLayerSha256 } = require('../../../../../../plugins/model-apps/engine/managed/systemform-published.js');

const DASH = '0d0d0d0d-1111-4111-8111-111111111111';
const OTHER = '0d0d0d0d-2222-4222-8222-222222222222';
const DRAFT = { id: DASH, name: 'Status board', components: [{ id: 'tile-1', type: 'iframe' }], bag: { formxml: '<form/>' } };
const DRAFT_SHA = sha256Hex(canonicalJson(DRAFT));

function dashboardWorld() {
  const log = [];
  let made = 0;
  const world = {
    log,
    failRemove: false,
    failInit: false,
    make(prefix) { made += 1; log.push(`scratch.make ${prefix}`); return `scratch-${made}`; },
    remove(dir) {
      log.push(`scratch.remove ${dir}`);
      if (world.failRemove) throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${dir}'`), { code: 'EBUSY' });
    },
    maker: {
      createNodeWorkspaceStorage(dir) { log.push(`maker.storage ${dir}`); return { storageOf: dir }; },
      createMakerSdk(options) {
        const shown = { ...options, httpClient: options.httpClient && options.httpClient.tag };
        log.push(`maker.create ${JSON.stringify(shown)}`);
        return {
          tag: `isolated:${options.workspaceStorage.storageOf}`,
          async initWorkspace() {
            log.push('isolated.initWorkspace');
            if (world.failInit) throw Object.assign(new Error('the workspace could not be initialised'), { code: 'EACCES' });
          },
          dispose() { log.push('isolated.dispose'); },
        };
      },
    },
  };
  return world;
}

const failure = (e) => (e && typeof e === 'object'
  ? { threw: e.code || e.name, message: e.message, category: e.category, id: e.id, closeError: e.closeError ? e.closeError.message : undefined, status: e.status, words: e.words, cause: e.cause ? (e.cause.code || e.cause.message) : undefined }
  : { threw: String(e) });
async function outcome(fn) {
  try {
    return { value: await fn() };
  } catch (e) {
    return failure(e);
  }
}

// The maker's workspace at DASH as the SDK lists it: a still-pending create of `draft` (creates-local.js readLocalCreateState).
function sourceSdk(world, { draft = DRAFT, conn = true, languageCode = 1033, solution = 'contoso_app' } = {}) {
  const state = { draft };
  return {
    tag: 'source',
    languageCode,
    state,
    dataverse: conn ? { instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: { tag: 'gated-client' }, ...(solution ? { solutionUniqueName: solution } : {}) } : null,
    async listArtifacts(type) { world.log.push(`source.listArtifacts ${type}`); return state.draft ? [{ id: DASH, isDirty: false }] : []; },
    async diffArtifact(type, id) {
      world.log.push(`source.diffArtifact ${type} ${id}`);
      return { changes: state.draft ? [{ pointer: '', type: 'added', newValue: state.draft }] : [] };
    },
    async getArtifact(type, id) { world.log.push(`source.getArtifact ${type} ${id}`); return state.draft; },
  };
}

function coordinatorDouble(world, { closeThrows = false } = {}) {
  return {
    register(selection, sdk) { world.log.push(`coordinator.register ${sdk.tag}`); },
    close() { world.log.push('coordinator.close'); if (closeThrows) throw new Error('the lease could not revoke the selections'); },
    runFeature: async () => 'ran',
  };
}

// When the isolated workspace is made and removed, on every path: none, a finished settle, a failed one, an initialisation that
// fails, a second activation (the same copy, another copy), a removal that fails, a coordinator whose close throws, a source
// with no connection, a copy changed under the isolate, and the maker SDK handed by the caller rather than the host.
async function recoveryAnswers(R, world) {
  const out = {};
  const run = async (name, opts, fn, setup = () => {}) => {
    world.log.length = 0;
    world.failRemove = false;
    world.failInit = false;
    setup(world);
    const res = await outcome(() => R.withDashboardWorkspaceScope(opts, fn));
    out[name] = { res, log: [...world.log] };
  };
  await run('neverIsolated', { sourceSdk: sourceSdk(world) }, async (scope) => ({ current: scope.currentSdk.tag, isolated: scope.isolated }));
  await run('isolatedFinished', { sourceSdk: sourceSdk(world) }, async (scope) => {
    const sdk = await scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA });
    await scope.assertSourceUnchanged();
    return { made: sdk.tag, current: scope.currentSdk.tag, isolated: scope.isolated, same: scope.currentSdk === sdk };
  });
  await run('isolatedFailed', { sourceSdk: sourceSdk(world) }, async (scope) => {
    await scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA });
    throw Object.assign(new Error('the settle stopped'), { code: 'dashboard-write-unknown' });
  });
  await run('initFails', { sourceSdk: sourceSdk(world) }, async (scope) => {
    const first = await outcome(() => scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA }));
    return { first, isolated: scope.isolated, current: scope.currentSdk.tag };
  }, (w) => { w.failInit = true; });
  await run('secondActivation', { sourceSdk: sourceSdk(world) }, async (scope) => {
    const a = await scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA });
    const b = await scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA });
    const other = await outcome(() => scope.activateIsolated({ id: OTHER, draftSha256: DRAFT_SHA }));
    const bad = await outcome(() => scope.activateIsolated({ id: DASH, draftSha256: 'not-a-hash' }));
    return { same: a === b, other, bad };
  });
  await run('removalFails', { sourceSdk: sourceSdk(world) }, async (scope) => {
    await scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA });
    return 'settled';
  }, (w) => { w.failRemove = true; });
  await run('removalFailsAfterFailure', { sourceSdk: sourceSdk(world) }, async (scope) => {
    await scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA });
    throw new Error('the settle stopped');
  }, (w) => { w.failRemove = true; });
  await run('coordinatorFinished', { sourceSdk: sourceSdk(world), coordinator: coordinatorDouble(world) }, async (scope) => {
    await scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA });
    return { runner: typeof R.runnerOf(scope), selectionChanged: true };
  });
  await run('closeThrowsFinished', { sourceSdk: sourceSdk(world), coordinator: coordinatorDouble(world, { closeThrows: true }) }, async (scope) => {
    await scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA });
    return 'settled';
  });
  await run('closeThrowsFailed', { sourceSdk: sourceSdk(world), coordinator: coordinatorDouble(world, { closeThrows: true }) }, async (scope) => {
    await scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA });
    throw new Error('the settle stopped');
  });
  await run('noConnection', { sourceSdk: sourceSdk(world, { conn: false }) }, async (scope) => outcome(() => scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA })));
  await run('noHeader', { sourceSdk: sourceSdk(world, { solution: null, languageCode: null }) }, async (scope) => (await scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA })).tag);
  await run('sourceChanged', { sourceSdk: sourceSdk(world) }, async (scope) => {
    await scope.assertSourceUnchanged();
    await scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA });
    scope.sourceSdk.state.draft = { ...DRAFT, name: 'Status boarD' };
    return outcome(() => scope.assertSourceUnchanged());
  });
  await run('callerMakerSdk', { sourceSdk: sourceSdk(world), deps: { makerSdk: { createNodeWorkspaceStorage: (dir) => { world.log.push(`caller.storage ${dir}`); return { storageOf: dir }; }, createMakerSdk: (o) => { world.log.push('caller.create'); return { tag: `caller:${o.workspaceStorage.storageOf}`, initWorkspace: async () => {}, dispose() { world.log.push('caller.dispose'); } }; } } } },
  async (scope) => (await scope.activateIsolated({ id: DASH, draftSha256: DRAFT_SHA })).tag);
  await run('badArguments', {}, async () => 'never');
  return out;
}

// The scope's other members: the runner, the coordinator a carrier answers, the facet, the declared scope's target, the
// publisher's four members and the create wiring, each where it answers and where it refuses; and the unknown-write words.
async function scopeMemberAnswers(R, world) {
  const out = {};
  const pub = (sel) => ({ dry: () => 'dry', ready: () => 'ready', receiptReady: () => 'rr', receipt: () => 'r', permit: () => 'p', sel: typeof sel });
  const plain = await outcome(() => R.withDashboardWorkspaceScope({ sourceSdk: sourceSdk(world) }, async (scope) => ({ runner: R.runnerOf(scope) === undefined, wiring: R.createWiring(scope, {}, {}) })));
  const coordinator = R.boundCoordinator({ workspaces: () => coordinatorDouble(world) }, { purpose: 'dashboard', operation: 'build', base: 'b' }, pub);
  const wired = await outcome(() => R.withDashboardWorkspaceScope({ sourceSdk: sourceSdk(world), coordinator }, async (scope) => {
    const w = R.createWiring(scope, { prepareDashboardReceipt: () => 'prepared' }, { pinCreate: () => {} });
    const noReceipt = await outcome(async () => R.createWiring(scope, {}, { pinCreate: () => {} }));
    const noBarrier = await outcome(async () => R.createWiring(scope, { prepareDashboardReceipt: () => {} }, null));
    return { members: Object.keys(w), dry: w.dry.dry(), prepared: w.prepare(), frozen: Object.isFrozen(w), noReceipt, noBarrier, runner: typeof R.runnerOf(scope) };
  }));
  const refusing = [
    R.boundCoordinator({}, { purpose: 'dashboard' }),
    R.boundCoordinator({ workspaces: () => { throw new Error('no lease'); } }, { purpose: 'dashboard' }),
    R.boundCoordinator({ workspaces: () => ({ register() {}, close() { world.log.push('partial.close'); } }) }, { purpose: 'dashboard' }),
  ];
  const refused = [];
  for (const c of refusing) refused.push(await outcome(() => c.runFeature({ phase: 'dashboards', family: 'dashboard', key: 'k' })));
  const facet = { fetchArtifact() {}, publishArtifact() {} };
  const catalog = { identityFor: (kind, key) => ({ derivedId: key === 'status board' ? `{${DASH.toUpperCase()}}` : (() => { throw new Error('not in the catalog'); })() }) };
  const base = { purpose: 'dashboard', operation: 'build', base: 'b' };
  out.members = {
    plain,
    wired,
    refused,
    facet: R.permitFacet(facet) === facet,
    noFacet: await outcome(async () => R.permitFacet({ fetchArtifact() {} })),
    declared: [
      R.declaredScope(base, { group: null, pinned: null, found: null, catalog, key: 'status board' }),
      R.declaredScope(base, { group: { committed: {} }, pinned: null, found: null, catalog, key: 'status board' }),
      R.declaredScope(base, { group: null, pinned: DASH, found: null, catalog, key: 'status board' }),
      R.declaredScope(base, { group: { pending: { expected: { rootId: OTHER } } }, pinned: null, found: null, catalog, key: 'status board' }),
      R.declaredScope(base, { group: { pending: { expected: { rootId: DASH } } }, pinned: null, found: null, catalog, key: 'status board' }),
      R.declaredScope(base, { group: null, pinned: null, found: null, catalog, key: 'other' }),
    ],
    publisher: Object.keys(R.publisherOf(pub())),
    publisherFrozen: Object.isFrozen(R.publisherOf(pub())),
  };
  const store = (pending) => ({ readGroup: () => ({ pending, effects: [] }) });
  const acknowledged = { family: 'dashboard', key: 'status board', baseGeneration: null, root: { id: DASH }, expected: { baseObservation: null, baseProofSha256: null }, sendWindow: { epoch: 1 }, dashboardCreate: { acknowledged: true, dispatchToken: 'd-1', sendEpoch: 1, rootId: DASH } };
  out.unknownWrite = {
    edit: R.unknownWrite({ key: 'status board', store: store(null) }, { id: DASH, create: false }, null),
    unreadable: R.unknownWrite({ key: 'status board', store: { readGroup() { throw new Error('unreadable'); } } }, { id: DASH, create: true }, null),
    acknowledged: R.unknownWrite({ key: 'status board', store: store(acknowledged) }, { id: DASH, create: true }, null),
    rateLimited: R.unknownWrite({ key: 'status board', store: store(null) }, { id: DASH, create: true }, { statusCode: 429, url: 'https://contoso.crm.dynamics.com/api/data/v9.2/systemforms?$select=formid', cause: {} }),
    message: R.unknownWriteMessage({ key: 'status board', store: store(null) }, { id: DASH, create: true }, null),
  };
  return out;
}

// The create reopen's rules: which pending attempt the store proves never started, the draft hash a copy is isolated under, and
// the words of a 429 by what the store proves.
async function reopenAnswers(P, world) {
  const proven = () => ({
    family: 'dashboard', key: 'status board', baseGeneration: null, phase: 'sending', acknowledgedRoot: null, savedObservation: null,
    root: { id: DASH }, expected: { baseObservation: null, baseProofSha256: null },
    sendWindow: { epoch: 2, possible: 0, notStarted: 1 },
    dashboardCreate: { acknowledged: false, dispatchToken: 'd-1', sendEpoch: 2, rootId: DASH, draftSha256: DRAFT_SHA },
  });
  const variants = {
    proven: proven(),
    acknowledged: { ...proven(), dashboardCreate: { ...proven().dashboardCreate, acknowledged: true } },
    noNote: { ...proven(), sendWindow: { epoch: 2, possible: 0, notStarted: 0 } },
    staleEpoch: { ...proven(), sendWindow: { epoch: 3, possible: 0, notStarted: 1 } },
    possible: { ...proven(), sendWindow: { epoch: 2, possible: 1, notStarted: 1 } },
    otherRoot: { ...proven(), root: { id: OTHER } },
    braced: { ...proven(), root: { id: `{${DASH.toUpperCase()}}` } },
    based: { ...proven(), baseGeneration: 3 },
  };
  const out = { proven: {}, reopened: {}, words: {} };
  for (const [name, a] of Object.entries(variants)) out.proven[name] = P.provenRefusedCreate(a, [], 'status board', DASH);
  const scope = (draft) => ({ sourceSdk: sourceSdk(world, { draft }), activateIsolated() {} });
  out.reopened = {
    proven: await P.reopenedDraft({ key: 'status board', workspaceScope: scope(DRAFT) }, DASH, { committed: null, pending: proven(), effects: [] }),
    changed: await P.reopenedDraft({ key: 'status board', workspaceScope: scope({ ...DRAFT, name: 'x' }) }, DASH, { committed: null, pending: proven(), effects: [] }),
    committed: await P.reopenedDraft({ key: 'status board', workspaceScope: scope(DRAFT) }, DASH, { committed: {}, pending: proven(), effects: [] }),
    noScope: await P.reopenedDraft({ key: 'status board', workspaceScope: null }, DASH, { committed: null, pending: proven(), effects: [] }),
    unreadable: await P.reopenedDraft({ key: 'status board', workspaceScope: { sourceSdk: { listArtifacts: async () => { throw new Error('locked'); } }, activateIsolated() {} } }, DASH, { committed: null, pending: proven(), effects: [] }),
  };
  const limited = (history) => {
    const cause = { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } };
    if (history) cause[Symbol.for('power-platform-skills.http-send-history')] = history;
    return { statusCode: 429, url: 'https://contoso.crm.dynamics.com/api/data/v9.2/systemforms?$select=formid', cause };
  };
  out.words = {
    provenRefusal: P.rateLimitedWords(limited({ earlierAmbiguous: false }), 'status board', DASH, proven(), []),
    unprovenRefusal: P.rateLimitedWords(limited({ earlierAmbiguous: false }), 'status board', DASH, variants.possible, []),
    ambiguous: P.rateLimitedWords(limited({ earlierAmbiguous: true }), 'status board', DASH, proven(), []),
    notRateLimited: P.rateLimitedWords({ statusCode: 500, url: 'https://contoso.crm.dynamics.com/api/data/v9.2/systemforms?$select=formid' }, 'status board', DASH, proven(), []),
    wrapped: P.rateLimitedWords({ pushFacts: { outcome: 'unknown', error: limited({ earlierAmbiguous: false }) } }, 'status board', DASH, proven(), []),
  };
  return out;
}

// The plain publication's pure members: the saved-layer read, the create answer's classification (a 201 naming another form
// included) and the recovery of a dashboard an interrupted build recorded, each step's request and decision in order.
async function plainAnswers(P) {
  const json = (status, body) => ({ status, body });
  const answer = (id, a) => async (url) => {
    if (typeof a === 'function') return a(url);
    return a;
  };
  const savedReads = {};
  const reads = {
    present: json(200, { formid: `{${DASH.toUpperCase()}}`, name: 'Status board', type: 0 }),
    absent: json(404, { error: { code: '0x80040217', message: 'systemform With Id = x Does Not Exist' } }),
    otherNotFound: json(404, { error: { code: '0x80060888', message: 'Resource not found' } }),
    otherRow: json(200, { formid: OTHER, name: 'Status board', type: 0 }),
    throttled: json(429, { error: { code: '0x80072322', message: 'Too many requests' } }),
  };
  for (const [name, a] of Object.entries(reads)) {
    const urls = [];
    savedReads[name] = { read: await P.readSavedSystemForm({ dataverse: { get: async (url) => { urls.push(url); return answer(DASH, a)(url); } } }, DASH), urls };
  }
  savedReads.thrown = { read: failure((await P.readSavedSystemForm({ dataverse: { get: async () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); } } }, DASH)).error), state: (await P.readSavedSystemForm({ dataverse: { get: async () => { throw new Error('x'); } } }, DASH)).state };
  savedReads.noReader = await P.readSavedSystemForm({}, DASH);

  const h = (o) => ({ get: (n) => o[n.toLowerCase()] });
  const answers = {
    createdHeader: { statusCode: 204, headers: { 'odata-entityid': `https://contoso.crm.dynamics.com/api/data/v9.2/systemforms(${DASH})` } },
    createdHeaderGet: { statusCode: 204, headers: h({ 'odata-entityid': `https://contoso.crm.dynamics.com/api/data/v9.2/systemforms(${DASH.toUpperCase()})` }) },
    createdBody: { statusCode: 201, headers: {}, body: JSON.stringify({ formid: DASH }) },
    rekeyBody: { statusCode: 201, headers: {}, body: { formid: OTHER } },
    rekeyHeader: { statusCode: 201, headers: { 'OData-EntityId': `https://contoso.crm.dynamics.com/api/data/v9.2/systemforms({${OTHER}})` } },
    noId: { statusCode: 201, headers: {}, body: 'not json' },
    duplicate: { statusCode: 412, body: { error: { code: '0x80040237', message: 'duplicate' } } },
    otherPrecondition: { statusCode: 412, body: '{"error":{"code":"0x80060882"}}' },
    conflict: { status: 409 },
    throttled: { statusCode: 429 },
    server: { statusCode: 503 },
    unauthorized: { statusCode: 401 },
    badRequest: { statusCode: 400 },
    lost: { error: 'socket hang up' },
    none: null,
    noStatus: { statusCode: 'x' },
  };
  const classified = {};
  for (const [name, a] of Object.entries(answers)) classified[name] = P.classifyCreateAnswer(a, DASH);

  const recovered = {};
  const scenario = async (name, rows, { reported = null, add, guard = () => null } = {}) => {
    const log = [];
    const provision = {
      dataverse: { get: async (url) => { const id = /systemforms\(([^)]+)\)/.exec(url)[1]; log.push(`get ${id}`); const r = rows[id]; if (r instanceof Error) throw r; return r || reads.absent; } },
      async addSolutionComponent(c) { log.push(`add ${JSON.stringify(c)}`); if (add) throw add; },
    };
    const runner = { async run(phase, label, fn) { log.push(`run ${phase} ${label}`); try { return await fn(); } catch (e) { log.push(`stopped ${JSON.stringify(failure(e))}`); return 'stopped'; } } };
    const creations = { path: () => 'model-apps/dashboard-creations.json', clear(name) { log.push(`clear ${name}`); } };
    const guards = (proved) => { log.push(`guard ${proved}`); return guard(proved); };
    const res = await outcome(() => P.recoverRecordedDashboard(provision, { dash: { name: 'Status board' }, ids: reported ? [DASH, reported] : [DASH], sol: { uniqueName: 'contoso_app' }, runner, creations, guard: guards }));
    recovered[name] = { res, log };
  };
  const row = (id, extra = {}) => json(200, { formid: id, name: 'Status board', type: 0, ...extra });
  await scenario('adopted', { [DASH]: row(DASH) });
  await scenario('adoptedRekey', { [OTHER]: row(OTHER) }, { reported: OTHER });
  await scenario('absent', {}, { guard: (p) => (p ? null : Object.assign(new Error('held: the name is held'), { code: 'dashboard-create-held' })) });
  await scenario('absentLicensed', {});
  await scenario('unreadable', { [DASH]: json(503, { error: { code: '0x80040216', message: 'busy' } }) });
  await scenario('unreadableThrown', { [DASH]: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
  await scenario('bothPresent', { [DASH]: row(DASH), [OTHER]: row(OTHER) }, { reported: OTHER });
  await scenario('sentOnlyAfterRekey', { [DASH]: row(DASH) }, { reported: OTHER });
  await scenario('wrongType', { [DASH]: row(DASH, { type: 2 }) });
  await scenario('unreadableType', { [DASH]: row(DASH, { type: '0x' }) });
  await scenario('textType', { [DASH]: row(DASH, { type: ' 0 ' }) });
  await scenario('renamed', { [DASH]: row(DASH, { name: 'Ops board' }) });
  await scenario('renamedCase', { [DASH]: row(DASH, { name: '  status BOARD ' }) });
  await scenario('guardRefuses', { [DASH]: row(DASH) }, { guard: (p) => (p ? Object.assign(new Error('another build changed the entry'), { code: 'dashboard-create-held' }) : null) });
  await scenario('addFails', { [DASH]: row(DASH) }, { add: Object.assign(new Error('Principal user is missing prvAppendsolution'), { statusCode: 403 }) });

  return { savedReads, classified, recovered, claim: [P.consumeOrdinaryClaim({}, {}), P.consumeOrdinaryClaim(null)] };
}

// The declared reconcile's pure members (its projection hashes included) and its publish over the contract handed in, on an
// in-memory binding store: a declaration missing, nothing owed, an attempt pending, and a publish whose layer read fails (held).
async function reconcileAnswers(D) {
  const dashboard = { name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status', colspan: 2, secret: 'dropped' }] };
  const art = {
    name: 'Status board', description: 'd', dashboardType: 'Standard', isGlobal: true,
    components: [{ id: '{AAAAAAAA-0000-4000-8000-000000000001}', type: 'iframe', url: 'https://contoso.example/status', label: 'Status \ud800 é' }],
    bag: { formxml: '<form><tabs><tab id="{t1}"><columns><column><sections><section id="{s1}"><rows><row><cell id="{AAAAAAAA-0000-4000-8000-000000000001}" colspan="2"/></row></rows></section></sections></column></columns></tab></tabs></form>' },
  };
  const pure = {
    isDeclared: [D.isDeclaredDashboard(dashboard), D.isDeclaredDashboard({ name: 'x' })],
    key: D.dashboardKey(dashboard),
    validate: await outcome(async () => D.validateDeclaredDashboard(dashboard)),
    canonical: D.canonicalDeclaration(dashboard),
    committed: [D.committedDeclaration({ originalDeclaration: { name: 'x' } }), D.committedDeclaration(null)],
    projectionInput: D.committedProjectionInput({ consumerState: { tiles: { status: { id: '{AAAAAAAA-0000-4000-8000-000000000001}' } }, seedIds: ['t1', 's1'] } }),
    projection: await outcome(async () => D.projectDashboard(art, { managed: [{ key: 'status', id: 'AAAAAAAA-0000-4000-8000-000000000001' }], seedIds: [] })),
    constants: { KIND: D.KIND, TILE_KIND: D.TILE_KIND, PROOF_SCHEMA: D.PROOF_SCHEMA, OWNED_PARAMS: D.OWNED_PARAMS },
  };
  const publish = {};
  const world = (committed, pending) => {
    const store = createMemoryManagedStore();
    if (committed) store.seed('dashboard', 'status board', committed);
    if (pending) store.prepareAttempt(pending);
    const reads = [];
    const client = { get: async (url) => { reads.push(`client.get ${url}`); return { statusCode: 599, headers: {}, body: '' }; } };
    // A run's view of this fake is the fake itself (the stand-in barrier's permit carries no facets: memory-managed-store.js).
    const sdk = { dataverse: client, withTransport() { return this; }, async fetchArtifact(t, id) { reads.push(`fetch ${t} ${id}`); }, async publishArtifact(t, id) { reads.push(`publish ${t} ${id}`); return { publish: { kind: 'submitted' } }; } };
    return { store, reads, sdk };
  };
  const group = (publication, declaration = { name: 'Status board' }) => ({ generation: 1, root: { kind: 'dashboard', key: 'status board', id: DASH }, records: [], ...(declaration ? { originalDeclaration: declaration } : {}), publication });
  const owed = { scope: { type: 'dashboard', id: DASH }, state: 'owed', desiredSha256: 'd'.repeat(64), dispatchToken: null };
  const cases = {
    declarationMissing: group(owed, null),
    nothingOwed: group({ scope: { type: 'dashboard', id: DASH }, state: 'confirmed', desiredSha256: 'd'.repeat(64), dispatchToken: null }),
    layersUnread: group(owed),
  };
  for (const [name, committed] of Object.entries(cases)) {
    const w = world(committed);
    const res = await outcome(() => D.publishDeclaredDashboard({ store: w.store, sdk: w.sdk, key: 'status board', id: DASH, newToken: () => 'publish-1', settle: { delaysMs: [1], sleep: async () => { w.reads.push('sleep'); } } }));
    publish[name] = { res, reads: w.reads, store: w.store.trace };
  }

  // Publishes that SEND, over an organisation holding the dashboard's two layers: the saved layer (RetrieveUnpublished) is the declared
  // one, the published layer an older one until the SDK's publish copies the saved layer over it. Each request, sleep and store write in
  // order: a publish read back as confirmed; one whose read-back never changes (unconfirmed); one the SDK answers as failed by value;
  // one whose publish throws; a publication an earlier run left sent and unconfirmed, confirmed by the read first and not resent; and
  // one whose saved layer no longer hashes to the desired one (refused before the send).
  const savedRow = { formid: DASH, name: 'Status board', description: null, formxml: '<form><tabs/></form>', type: 0, objecttypecode: null };
  const desired = systemFormRootLayerSha256(savedRow);
  const sending = (name, { publication = { ...owed, desiredSha256: desired }, copies = true, answer = { publish: { kind: 'submitted' } }, throws = null, saved = savedRow } = {}) => ({ name, publication, copies, answer, throws, saved });
  const sends = [
    sending('confirmed'),
    sending('unconfirmed', { copies: false }),
    sending('failedByValue', { answer: { publish: { kind: 'failed', error: { message: 'PublishXml answered 500' } } } }),
    sending('publishThrows', { throws: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) }),
    sending('earlierSentConfirmedByRead', { publication: { ...owed, desiredSha256: desired, state: 'sent', dispatchToken: 'publish-0' }, copies: true }),
    sending('savedDrifted', { saved: { ...savedRow, formxml: '<form><tabs><tab/></tabs></form>' } }),
  ];
  for (const c of sends) {
    const store = createMemoryManagedStore();
    store.seed('dashboard', 'status board', group(c.publication));
    const reads = [];
    let published = c.publication.state === 'sent' ? { ...c.saved } : { ...savedRow, formxml: '<form/>' };
    const client = {
      get: async (url) => {
        reads.push(`client.get ${url}`);
        const row = /RetrieveUnpublished/.test(url) ? c.saved : published;
        return { status: 200, headers: {}, body: JSON.stringify(row) };
      },
    };
    const sdk = {
      dataverse: client,
      withTransport() { return this; },
      async fetchArtifact(t, id) { reads.push(`fetch ${t} ${id}`); },
      async publishArtifact(t, id) {
        reads.push(`publish ${t} ${id}`);
        if (c.throws) throw c.throws;
        if (c.copies) published = { ...c.saved };
        return c.answer;
      },
    };
    const res = await outcome(() => D.publishDeclaredDashboard({ store, sdk, key: 'status board', id: DASH, newToken: () => 'publish-1', settle: { delaysMs: [1, 2], sleep: async (ms) => { reads.push(`sleep ${ms}`); } } }));
    publish[c.name] = { res, reads, store: store.trace };
  }
  return { pure, publish };
}

async function dashboardAnswers({ recovery, reopen, plain, reconcile }, world = dashboardWorld()) {
  return {
    recovery: await recoveryAnswers(recovery, world),
    members: await scopeMemberAnswers(recovery, world),
    reopen: await reopenAnswers(reopen, world),
    plain: await plainAnswers(plain),
    reconcile: await reconcileAnswers(reconcile),
  };
}

module.exports = { DASH, OTHER, DRAFT, DRAFT_SHA, dashboardWorld, dashboardAnswers };
