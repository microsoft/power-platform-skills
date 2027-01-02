'use strict';
// The push preview golden's runner (scripts/tests/build/push-preview-golden.test.js): plain-data cases run through a module's
// `runPushPreview`, `preparePushPreview` + `previewPreparedArtifacts`, `validatePreviewItems`, `previewItemsFromPlan` and
// `summarizePreview`, over a scripted SDK (handed in through the `deps.makerSdk` seam) whose every call is traced. Each case's trace
// also holds where the throwaway folder is made and removed, so what is read, prepared, previewed and cleaned up — and in which order
// — is one line of plain data that Node and a hosted realm (the hosting worker's globals only) can compare with one golden. Plain
// ECMAScript: it requires nothing.
//
// `observe.trace` is the case's trace while the case runs, so a host-side hook (the Node test's wrapped folder maker and remover) can
// add to it; `observe.made` is the folder the case made, so the SDK's workspace storage and the removal read as '<ws>'.
// `pushPreviewPortVectors` runs the engine module (engine/build/push-preview.js) over a scratch port of its own that does exactly that.

function plain(value) {
  if (Array.isArray(value)) return value.map(plain);
  if (value === undefined) return '<undefined>';
  if (typeof value === 'function') return '<function>';
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  return value;
}

function errorOf(spec) {
  const err = new Error(spec.message || 'scripted failure');
  if (spec.code !== undefined) err.code = spec.code;
  if (spec.statusCode !== undefined) err.statusCode = spec.statusCode;
  return err;
}

const GUID_A = '11111111-1111-1111-1111-111111111111';
const GUID_B = '22222222-2222-2222-2222-222222222222';
const GUID_C = '33333333-3333-3333-3333-333333333333';

const fullPreview = (type, id, extra = {}) => ({
  type, id, action: 'update', outcome: 'ready',
  refusals: [{ code: 'R1', message: 'a value: secret', issues: [1, 2] }, { code: 'R2' }],
  warnings: [{ code: 'W1', message: 'quoted value' }],
  notEvaluated: ['publish'],
  localChanges: [{ pointer: '/a', type: 'update', value: 'secret' }],
  concurrency: { verdict: 'unchanged', observations: [{ guard: 'rowVersion', componentName: 'form1', status: 'same', token: 'x' }], remoteChanges: [{ pointer: '/b', type: 'add', value: 'v' }] },
  components: [
    { componentName: 'c1', componentId: GUID_C, operation: 'update', layers: { status: 'read', hasManagedLayers: 1, layers: [{ solutionName: 'Top' }, { solutionName: 'Active' }] }, joinsSolution: true },
    { componentName: 'c2', operation: 'create', layers: { status: 'empty' } },
    { componentName: 'c3', operation: 'update', layers: { status: 'notRead', reason: 'forbidden' }, joinsSolution: 'no' },
    { componentName: 'c4', operation: 'update' },
  ],
  solution: { uniqueName: 'Contoso', status: 'member', appliesToPush: true, extra: 1 },
  publish: { byPush: 1, scope: 'entity' },
  requests: 3,
  ...extra,
});

/** The cases: plain data, the same for every module and realm. */
function pushPreviewCases() {
  const form = (key, id, extra = {}) => ({ key, type: 'form', id, ...extra });
  const run = [
    { name: 'nothing to preview', options: { items: [] } },
    { name: 'items not an array: refused before a folder is made', options: { items: { key: 'x' } } },
    { name: 'invalid items: refused before a folder is made', options: { items: [{ key: '' }, { key: 'k', type: 'form', id: 'not-a-guid', extra: 1 }] } },
    { name: 'one form, each mode, full projection', options: { items: [form('f', GUID_A, { edits: [{ op: 'update', pointer: '/x', value: 1 }, { op: 'add', pointer: '/y', element: {}, options: { at: 0 } }, { op: 'remove', pointer: '/z' }, { op: 'move', from: '/a', to: '/b' }] })], solutionUniqueName: 'Contoso', languageCode: 1036 },
      sdk: { previewPush: { [GUID_A]: { value: fullPreview('form', GUID_A) } } } },
    { name: 'noChange note, layers off, no solution', options: { items: [form('f', GUID_A)], layers: false },
      sdk: { previewPush: { [GUID_A]: { value: { type: 'form', id: GUID_A, action: 'noChange', outcome: 'ready' } } } } },
    { name: 'a genPage noChange carries no note', options: { items: [form('f', GUID_A)] },
      sdk: { previewPush: { [GUID_A]: { value: { type: 'genPage', id: GUID_A, action: 'noChange', outcome: 'ready', concurrency: { verdict: 'x' } } } } } },
    { name: 'a create: local create, then edits, preview action create', options: { items: [{ key: 'v', type: 'view', create: { name: 'V' }, edits: [{ op: 'update', pointer: '/n', value: 2 }] }] },
      sdk: { createArtifact: { value: { id: GUID_B } }, previewPush: { [GUID_B]: { value: { type: 'view', id: GUID_B, action: 'create', outcome: 'refused', refusals: [{ code: 'NOPE' }] } } } } },
    { name: 'a create that returns no id is not prepared', options: { items: [{ key: 'v', type: 'view', create: { name: 'V' } }] }, sdk: { createArtifact: { value: {} } } },
    { name: 'a create that returns nothing is not prepared', options: { items: [{ key: 'v', type: 'view', create: { name: 'V' } }] }, sdk: { createArtifact: { value: null } } },
    { name: 'a fetch that fails (404) is not prepared, the others still previewed', options: { items: [form('gone', GUID_A), form('ok', GUID_B)] },
      sdk: { fetchArtifact: { [GUID_A]: { throws: { code: 'NOT_FOUND', statusCode: 404, message: 'row secret not found' } } }, previewPush: { [GUID_B]: { value: { type: 'form', id: GUID_B, action: 'update', outcome: 'ready' } } } } },
    { name: 'a fetch that fails with free text as its code', options: { items: [form('f', GUID_A)] }, sdk: { fetchArtifact: { [GUID_A]: { throws: { code: 'has a value in it', message: 'x' } } } } },
    { name: 'an edit the SDK refuses', options: { items: [form('f', GUID_A, { edits: [{ op: 'remove', pointer: '/x' }] })] }, sdk: { removeElement: { throws: { code: 'POINTER_NOT_FOUND' } } } },
    { name: 'liveEdits computed over the fetched copy', options: { items: [form('f', GUID_A, { liveEdits: { returns: [{ op: 'update', pointer: '/l', value: 'v' }] } })] },
      sdk: { getArtifact: { value: { name: 'copy' } }, previewPush: { [GUID_A]: { value: { type: 'form', id: GUID_A, action: 'update', outcome: 'ready' } } } } },
    { name: 'liveEdits that return no array', options: { items: [form('f', GUID_A, { liveEdits: { returns: 'nope' } })] } },
    { name: 'liveEdits that return an invalid edit', options: { items: [form('f', GUID_A, { liveEdits: { returns: [{ op: 'update', pointer: 'x' }, { op: 'zap' }] } })] } },
    { name: 'liveEdits that throw', options: { items: [form('f', GUID_A, { liveEdits: { throws: { code: 'LIVE_FAILED' } } })] } },
    { name: 'a preview that throws is unknown (update) and unknown (create)', options: { items: [form('f', GUID_A), { key: 'v', type: 'view', create: {} }] },
      sdk: { createArtifact: { value: { id: GUID_B } }, previewPush: { [GUID_A]: { throws: { code: 'PREVIEW_PLAN_INCOMPLETE' } }, [GUID_B]: { throws: { statusCode: 503 } } } } },
    { name: 'notEvaluated and requiresSchema items are carried, not read', options: { items: [{ key: 'n1', notEvaluated: 'noTypedTarget' }, { key: 'n2', notEvaluated: 'livePlanUnknown' }, { key: 's', requiresSchema: true }, form('f', GUID_A)] },
      sdk: { previewPush: { [GUID_A]: { value: { type: 'form', id: GUID_A, action: 'update', outcome: 'ready' } } } } },
    { name: 'a command bar by its table name', options: { items: [{ key: 'c', type: 'command', id: 'account' }] },
      sdk: { previewPush: { account: { value: { type: 'command', id: 'account', action: 'update', outcome: 'ready' } } } } },
    { name: 'batch: answered, not in batch, shared requests', options: { items: [form('a', GUID_A), form('b', GUID_B)], mode: 'batch' },
      sdk: { getDirtyArtifacts: { value: [{ type: 'form', id: GUID_A.toUpperCase() }] }, previewPushAll: { value: { previews: [{ type: 'form', id: GUID_A, action: 'update', outcome: 'ready' }], sharedRequests: 4 } } } },
    { name: 'batch with no shared requests and an unknown preview key', options: { items: [form('a', GUID_A)], mode: 'batch' },
      sdk: { getDirtyArtifacts: { value: [] }, previewPushAll: { value: { previews: [{ type: 'form', id: GUID_C, action: 'update', outcome: 'refused' }] } } } },
    { name: 'batch: a foreign dirty artifact is refused, the folder still removed', options: { items: [form('a', GUID_A)], mode: 'batch' },
      sdk: { getDirtyArtifacts: { value: [{ type: 'form', id: GUID_A }, { type: 'view', id: GUID_B }] } } },
    { name: 'batch: the batch preview throws mid-batch: the folder still removed, the error thrown', options: { items: [form('a', GUID_A), form('b', GUID_B)], mode: 'batch' },
      sdk: { getDirtyArtifacts: { value: [{ type: 'form', id: GUID_A }, { type: 'form', id: GUID_B }] }, previewPushAll: { throws: { code: 'BATCH_CUT', message: 'socket hang up' } } } },
    { name: 'a write the SDK attempts is refused and makes the result not ok', options: { items: [form('f', GUID_A)] },
      sdk: { writeOnFetch: true, previewPush: { [GUID_A]: { value: { type: 'form', id: GUID_A, action: 'update', outcome: 'ready' } } } } },
    { name: 'a write attempted with postRaw offered', options: { items: [form('f', GUID_A)] }, client: { postRaw: true },
      sdk: { writeOnFetch: 'postRaw', previewPush: { [GUID_A]: { value: { type: 'form', id: GUID_A, action: 'update', outcome: 'ready' } } } } },
    { name: 'the workspace cannot be initialised: the folder is removed and the error thrown', options: { items: [form('f', GUID_A)] }, sdk: { initWorkspace: { throws: { code: 'INIT_FAILED' } } } },
    { name: 'the SDK cannot be made: the folder is removed and the error thrown', options: { items: [form('f', GUID_A)] }, sdk: { createMakerSdk: { throws: { code: 'NO_SDK' } } } },
    { name: 'the SDK has no dispose', options: { items: [form('f', GUID_A)] }, sdk: { noDispose: true, previewPush: { [GUID_A]: { value: { type: 'form', id: GUID_A, action: 'update', outcome: 'ready' } } } } },
    { name: 'removing the folder fails: swallowed', options: { items: [] }, removeFails: true },
    { name: 'the GETs the SDK made are counted', options: { items: [form('f', GUID_A)] },
      sdk: { getsOnFetch: 3, previewPush: { [GUID_A]: { value: { type: 'form', id: GUID_A, action: 'update', outcome: 'ready' } } } } },
  ];
  const staged = [
    { name: 'prepare, preview twice, dispose twice, preview after dispose', options: { items: [form('f', GUID_A)] }, previews: [{}, { layers: false, mode: 'each' }],
      sdk: { previewPush: { [GUID_A]: { value: { type: 'form', id: GUID_A, action: 'update', outcome: 'ready' } } } } },
    { name: 'preview of no handle', options: null },
  ];
  const validate = [
    null, 'x', [], [null], [[]], [{ key: 'a', type: 'form', id: GUID_A, nope: 1 }],
    [{ key: 'a', notEvaluated: 'other', type: 'form', id: GUID_A, create: {}, edits: [], liveEdits: 1, requiresSchema: true }],
    [{ key: 'a', requiresSchema: true, id: GUID_A, create: {}, edits: [], liveEdits: 1 }],
    [{ key: 'a', requiresSchema: 'yes', type: 'genPage', id: GUID_A, create: {} }],
    [{ key: 'a', type: 'form' }], [{ key: 'a', type: 'form', id: GUID_A.toUpperCase() }], [{ key: 'a', type: 'form', id: `{${GUID_A}}` }],
    [{ key: 'a', type: 'command', id: 'Account' }], [{ key: 'a', type: 'command', id: GUID_A }], [{ key: 'a', type: 'form', create: [] }], [{ key: 'a', type: 'form', create: null }],
    [{ key: 'a', type: 'form', id: GUID_A, edits: {} }],
    [{ key: 'a', type: 'form', id: GUID_A, edits: [null, { op: 'update', pointer: '' }, { op: 'add', pointer: '/x' }, { op: 'move', from: 'a', to: '/b', x: 1 }, { op: 'remove', pointer: 3 }] }],
    [{ key: 'a', type: 'view', create: {}, edits: [{ op: 'remove', pointer: '/x' }] }],
    [{ key: 'a', type: 'view', create: {}, liveEdits: () => [], edits: [] }], [{ key: 'a', type: 'form', id: GUID_A, liveEdits: 'x' }],
    [{ key: 'a', notEvaluated: 'noTypedTarget' }, { key: 'a', notEvaluated: 'noTypedTarget' }, { key: 7 }],
  ];
  const plans = [
    { plan: null, resolve: null },
    { plan: [null, {}, { key: {} }, { key: { kind: 'table', name: 't' }, state: 'create' }, { key: { kind: 'column', entity: 'e', name: 'c' }, state: 'reuse' },
      { key: { kind: 'relationship', name: 'r' }, state: 'unknown' }, { key: { kind: 'form', entity: 'account', name: 'Main' }, state: 'reuse' },
      { key: { kind: 'view', entity: 'account' }, state: 'create' }, { key: { kind: 'command', entity: 'account', name: 'bar' }, state: 'reuse' }, { key: { kind: 'chart', name: 'c' } }],
    resolve: { form: { type: 'form', id: GUID_A, edits: [] }, view: { type: 'view', create: {}, key: 'own-key' } } },
    { plan: [{ key: { kind: 'form', name: 'f' }, state: 'reuse' }], resolve: 'not-a-function' },
  ];
  const summaries = [
    { previews: [], notPrepared: [], requiresSchema: [] },
    { previews: [{ outcome: 'ready' }, { outcome: 'ready' }, { outcome: 'refused' }, { outcome: 'unknown' }, { outcome: 'odd' }], notPrepared: [{}], requiresSchema: [{}, {}], notEvaluated: [{}] },
  ];
  return { run, staged, validate, plans, summaries };
}

// The scripted SDK of one case: every call is traced (the workspace folder as '<ws>'), and each answer is the case's.
function makerSdkOf(spec = {}, observe) {
  const t = (line) => observe.trace.push(line);
  const ws = (dir) => (dir === observe.made ? '<ws>' : 'other');
  const answer = (entry) => {
    if (!entry) return undefined;
    if (entry.throws) throw errorOf(entry.throws);
    return entry.value;
  };
  const byId = (table, id) => (table && Object.prototype.hasOwnProperty.call(table, id) ? table[id] : undefined);
  return {
    createNodeWorkspaceStorage: (dir) => { t(`storage ${ws(dir)}`); return { storage: true }; },
    createMakerSdk: (options) => {
      t(`createMakerSdk ${JSON.stringify(plain({ ...options, workspaceStorage: options.workspaceStorage && options.workspaceStorage.storage, httpClient: options.httpClient && Object.keys(options.httpClient).sort() }))}`);
      if (spec.createMakerSdk) answer(spec.createMakerSdk);
      const client = options.httpClient;
      const sdk = {
        async initWorkspace() { t('initWorkspace'); return answer(spec.initWorkspace); },
        async fetchArtifact(type, id) {
          t(`fetchArtifact ${type} ${id}`);
          for (let i = 0; i < (spec.getsOnFetch || 0); i += 1) await client.get(`/api/data/v9.2/x(${i})?$select=secret`);
          if (spec.writeOnFetch) {
            const method = spec.writeOnFetch === true ? 'post' : spec.writeOnFetch;
            try { await client[method]('https://contoso.crm.dynamics.com/api/data/v9.2/systemforms(1)?$x=1', {}); } catch (err) { t(`write refused ${err.code}`); }
          }
          return answer(byId(spec.fetchArtifact, id));
        },
        async createArtifact(type, def) { t(`createArtifact ${type} ${JSON.stringify(def)}`); return answer(spec.createArtifact); },
        async getArtifact(type, id) { t(`getArtifact ${type} ${id}`); return answer(spec.getArtifact); },
        async updateElement(type, id, pointer, value) { t(`updateElement ${type} ${id} ${pointer} ${JSON.stringify(value)}`); return answer(spec.updateElement); },
        async addElement(type, id, pointer, element, options2) { t(`addElement ${type} ${id} ${pointer} ${JSON.stringify(element)} ${JSON.stringify(plain(options2))}`); return answer(spec.addElement); },
        async removeElement(type, id, pointer) { t(`removeElement ${type} ${id} ${pointer}`); return answer(spec.removeElement); },
        async moveElement(type, id, from, to, options2) { t(`moveElement ${type} ${id} ${from} ${to} ${JSON.stringify(plain(options2))}`); return answer(spec.moveElement); },
        async previewPush(type, id, options2) { t(`previewPush ${type} ${id} ${JSON.stringify(options2)}`); return answer(byId(spec.previewPush, id)); },
        async getDirtyArtifacts() { t('getDirtyArtifacts'); return answer(spec.getDirtyArtifacts); },
        async previewPushAll(options2) { t(`previewPushAll ${JSON.stringify(options2)}`); return answer(spec.previewPushAll); },
      };
      if (!spec.noDispose) sdk.dispose = () => { t('sdk.dispose'); };
      return sdk;
    },
  };
}

function itemsOf(items) {
  if (!Array.isArray(items)) return items;
  return items.map((item) => {
    if (!item || !item.liveEdits || typeof item.liveEdits !== 'object') return item;
    const spec = item.liveEdits;
    return { ...item, liveEdits: async (copy) => { if (spec.throws) throw errorOf(spec.throws); return spec.returns; } };
  });
}

function clientOf(spec = {}, observe) {
  const client = { get: async (url) => { observe.trace.push(`client.get ${url}`); return {}; } };
  if (spec.postRaw) client.postRaw = async () => { observe.trace.push('client.postRaw sent'); };
  return client;
}

const failure = (err) => ({ threw: { code: err && err.code, message: err && err.message, ...(err && err.errors ? { errors: err.errors } : {}) } });
const handleOf = (h) => plain({ prepared: h.prepared, notPrepared: h.notPrepared, requiresSchema: h.requiresSchema, notEvaluated: h.notEvaluated, stats: h.stats, disposed: h.disposed, sdk: h.sdk ? '<sdk>' : h.sdk });

/**
 * @param {object} subject - { runPushPreview, preparePushPreview, previewPreparedArtifacts, validatePreviewItems, previewItemsFromPlan, summarizePreview, PREVIEW_TYPES, DISCLAIMER }
 * @param {object} cases - pushPreviewCases()
 * @param {object} observe - { trace, made, removeFails }: the case's trace, the folder it made, whether its removal fails
 */
async function pushPreviewVectors(subject, cases, observe) {
  const out = { constants: { PREVIEW_TYPES: [...subject.PREVIEW_TYPES], DISCLAIMER: subject.DISCLAIMER }, run: [], staged: [], validate: [], plans: [], summaries: [] };
  const begin = (c) => { observe.trace = []; observe.made = undefined; observe.removeFails = !!c.removeFails; };
  for (const c of cases.run) {
    begin(c);
    const deps = { makerSdk: makerSdkOf(c.sdk, observe) };
    let result;
    try {
      result = plain(await subject.runPushPreview({ env: 'https://contoso.crm.dynamics.com', httpClient: clientOf(c.client, observe), ...c.options, items: itemsOf(c.options.items), deps }));
    } catch (err) { result = failure(err); }
    out.run.push({ name: c.name, result, trace: observe.trace });
  }
  for (const c of cases.staged) {
    begin(c);
    const steps = [];
    if (c.options === null) {
      for (const h of [undefined, null, {}, { sdk: {}, disposed: true }]) {
        try { await subject.previewPreparedArtifacts(h); steps.push('no throw'); } catch (err) { steps.push(failure(err)); }
      }
    } else {
      const handle = await subject.preparePushPreview({ env: 'https://contoso.crm.dynamics.com', httpClient: clientOf(c.client, observe), ...c.options, items: itemsOf(c.options.items), deps: { makerSdk: makerSdkOf(c.sdk, observe) } });
      steps.push({ prepared: handleOf(handle) });
      for (const opts of c.previews) steps.push({ preview: plain(await subject.previewPreparedArtifacts(handle, opts)) });
      handle.dispose();
      handle.dispose();
      steps.push({ disposed: handleOf(handle) });
      try { await subject.previewPreparedArtifacts(handle); steps.push('no throw'); } catch (err) { steps.push(failure(err)); }
    }
    out.staged.push({ name: c.name, steps, trace: observe.trace });
  }
  for (const items of cases.validate) out.validate.push(plain(subject.validatePreviewItems(items)));
  for (const p of cases.plans) {
    const resolve = p.resolve && typeof p.resolve === 'object' ? (item) => p.resolve[item.key.kind] || null : p.resolve;
    out.plans.push(plain(subject.previewItemsFromPlan(p.plan, resolve)));
  }
  for (const s of cases.summaries) out.summaries.push(plain(subject.summarizePreview(s)));
  return out;
}

/** The engine module over a scratch port that traces as the Node hooks do, and a loader that is never reached (every case hands its SDK in). */
async function pushPreviewPortVectors(engine, cases, wrap) {
  const observe = { trace: [] };
  let n = 0;
  const scratch = {
    make: (prefix) => { n += 1; observe.made = `/scratch/${prefix}${n}`; observe.trace.push(`make ${prefix}`); return observe.made; },
    remove: (dir) => { observe.trace.push(`remove ${dir === observe.made ? '<ws>' : 'other'}`); if (observe.removeFails) throw new Error('EBUSY'); },
  };
  const ports = { scratch, loadMakerSdk: () => { throw new Error('the loader is not reached when deps.makerSdk is given'); } };
  // `wrap` (optional) hands the ports through a caller's wrapper first: a test that counts each port read passes one.
  const bound = engine.createPushPreview(wrap ? wrap(ports) : ports);
  return pushPreviewVectors({ ...engine, ...bound }, cases, observe);
}

module.exports = { pushPreviewCases, pushPreviewVectors, pushPreviewPortVectors };
