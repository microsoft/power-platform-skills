'use strict';
// Decision vectors of the guarded teardown handlers (guardedHandlers: engine/teardown/guarded.js, formerly lib/sdk-teardown-guarded.js),
// as plain data: for each kind and each answer a scripted SDK gives — the fetch that holds the row's version, the delete, the reads
// that prove absence — the SDK calls made, in order, and how the handler settled (its value, or what it threw and whether that is the
// SDK's own error passed on). Pure, so a hosted realm (helpers/hosted-realm.js) runs it on the module's own bundled copy.
// Teardown deletes in a user's environment: each verdict and word here is the released behaviour.
//
//   await guardedVectors(guardedHandlers)

const GUID = '11111111-2222-3333-4444-555555555555';

// A scripted SDK: `answers[name]` is a list of answers taken in order, each `{ value }` or `{ error }`; every call is logged.
function scriptedSdk(answers, { dataverse } = {}) {
  const calls = [];
  const take = async (name, args) => {
    calls.push([name, ...args]);
    const queue = answers[name] || [];
    const next = queue.length ? queue.shift() : { value: undefined };
    if (next.error) throw next.error;
    return next.value;
  };
  const sdk = {
    fetchArtifact: (...a) => take('fetchArtifact', a),
    deleteRemoteArtifact: (...a) => take('deleteRemoteArtifact', a),
    deleteSecurityRole: (...a) => take('deleteSecurityRole', a),
    resolveArtifact: (...a) => take('resolveArtifact', a),
    queryRecords: (...a) => take('queryRecords', a),
    updateRecord: (...a) => take('updateRecord', a),
  };
  if (dataverse) sdk.dataverse = { get: (path) => take('dataverse.get', [path]) };
  return { sdk, calls };
}

const notFound = () => Object.assign(new Error('Artifact not found'), { code: 'ARTIFACT_NOT_FOUND', statusCode: 404 });
// A table's main forms, as saved and as published: ours is on, the stock one off.
const STOCK = '00000000-0000-4000-8000-0000000000b2';
const mainForms = (states = [[GUID, 1], [STOCK, 0]]) => [0, 1].map(() => ({ value: { status: 200, headers: {}, body: { value: states.map(([formid, formactivationstate]) => ({ formid, name: 'F', isdefault: false, formactivationstate })) } } }));
const lastMainForm = () => Object.assign(new Error('The last active Main form cannot be deleted'), { statusCode: 400, code: '0x8004F661' });
const conflict = () => Object.assign(new Error('version conflict'), { code: 'VERSION_CONFLICT', statusCode: 412 });
const helpers = {
  isNotFound: (err) => !!err && err.code === 'ARTIFACT_NOT_FOUND',
  isLastMainFormRefusal: (err) => !!err && err.code === '0x8004F661',
};

// How a settled call reads: a value as JSON-safe data, a throw as its words and flags, and whether it is one of the SDK's own errors.
function settled(outcome, thrownBySdk) {
  if (!outcome.threw) return { value: outcome.value === undefined ? '<undefined>' : outcome.value };
  const e = outcome.error;
  const out = { threw: e !== null && typeof e === 'object' ? e.message : String(e), passedOn: thrownBySdk.includes(e) };
  if (e && typeof e === 'object' && e.failClosed) out.failClosed = true;
  if (e && e.lastMainFormRefusal) out.lastMainFormRefusal = e.lastMainFormRefusal;
  if (e && e.cause) out.causeIsSdkError = thrownBySdk.includes(e.cause);
  if (e && e.code && !thrownBySdk.includes(e)) out.code = e.code;
  return out;
}

async function run(body) {
  try {
    return { threw: false, value: await body() };
  } catch (error) {
    return { threw: true, error };
  }
}

async function guardedVectors(guardedHandlers) {
  const handlers = guardedHandlers(helpers);
  const vectors = { kinds: Object.keys(handlers).sort(), del: [], receipt: [], confirmAbsent: [], resolve: [] };
  const fetchCases = {
    'fetch ok, delete ok': () => ({ fetchArtifact: [{ value: {} }], deleteRemoteArtifact: [{ value: { kind: 'deleted' } }] }),
    'fetch not found': () => ({ fetchArtifact: [{ error: notFound() }] }),
    'fetch fails': () => ({ fetchArtifact: [{ error: new Error('HTTP 503 Service Unavailable') }] }),
    'fetch fails with a non-error': () => ({ fetchArtifact: [{ error: 'socket hang up' }] }),
    'delete conflict': () => ({ fetchArtifact: [{ value: {} }], deleteRemoteArtifact: [{ error: conflict() }] }),
    'delete last main form': () => ({ fetchArtifact: [{ value: {} }], deleteRemoteArtifact: [{ error: lastMainForm() }] }),
    'delete history not deleted': () => ({ fetchArtifact: [{ value: {} }], deleteRemoteArtifact: [{ error: Object.assign(new Error('history left'), { code: 'GENPAGE_HISTORY_NOT_DELETED' }) }] }),
  };
  const items = {
    view: [{ id: GUID }], chart: [{ id: GUID }], dashboard: [{ id: GUID }],
    form: [{ id: GUID, entity: 'contoso_project', isMain: false }, { id: GUID, entity: 'contoso_project', isMain: true, switchesBackOn: [] }],
    genpage: [{ id: GUID }], commands: [{ id: 'bar', entity: 'contoso_project', kind: 'bar' }], role: [{ id: GUID }],
  };
  for (const kind of vectors.kinds) {
    for (const made of items[kind]) {
      const cases = kind === 'role'
        ? { 'role delete ok': () => ({ deleteSecurityRole: [{ value: undefined }] }), 'role delete refused': () => ({ deleteSecurityRole: [{ error: new Error('role is in use') }] }) }
        : fetchCases;
      for (const [name, make] of Object.entries(cases)) {
        const item = made.switchesBackOn ? { ...made, switchesBackOn: [] } : made;
        const answers = make();
        if (kind === 'form' && item.isMain) answers['dataverse.get'] = mainForms();
        const thrown = [];
        for (const list of Object.values(answers)) for (const a of list) if (a.error) thrown.push(a.error);
        const { sdk, calls } = scriptedSdk(answers, { dataverse: Boolean(item.switchesBackOn) });
        const ctx = { warnings: [], warned: [] };
        ctx.warn = (m) => ctx.warned.push(m);
        const outcome = await run(() => handlers[kind].del(sdk, item, ctx));
        vectors.del.push({ kind, item, case: name, calls, ...settled(outcome, thrown), warnings: ctx.warnings, warned: ctx.warned });
      }
      if (typeof handlers[kind].confirmAbsent === 'function') {
        const reads = kind === 'role'
          ? {
            'empty, complete': [{ value: Object.defineProperty([], 'hasMore', { value: false }) }],
            'empty, cut short': [{ value: Object.defineProperty([], 'hasMore', { value: true }) }],
            'empty, unmarked': [{ value: [] }],
            'a row': [{ value: [{ roleid: GUID }] }],
            'not a list': [{ value: null }],
          }
          : {
            'empty page': [{ value: { status: 200, body: { value: [] } } }],
            'a row': [{ value: { status: 200, body: { value: [{ id: GUID }] } } }],
            'refused': [{ value: { status: 403, body: { error: { message: 'no privilege' } } } }],
            'no result set': [{ value: { status: 200, body: {} } }],
            'next page empty': [{ value: { status: 200, body: { value: [], '@odata.nextLink': 'page2' } } }, { value: { status: 200, body: { value: [] } } }],
          };
        for (const [name, answer] of Object.entries(reads)) {
          for (const id of [GUID, 'not-a-guid']) {
            const answers = kind === 'role' ? { queryRecords: answer.slice() } : { 'dataverse.get': answer.slice() };
            const { sdk, calls } = scriptedSdk(answers, { dataverse: kind !== 'role' });
            const outcome = await run(() => handlers[kind].confirmAbsent(sdk, { id }));
            vectors.confirmAbsent.push({ kind, case: name, id, calls, ...settled(outcome, []) });
          }
        }
        if (kind !== 'role') {
          const outcome = await run(() => handlers[kind].confirmAbsent({}, { id: GUID }));
          vectors.confirmAbsent.push({ kind, case: 'no dataverse client', ...settled(outcome, []) });
        }
      }
      if (handlers[kind].receipt) {
        const answers = [undefined, null, {}, { kind: 'commandRowsDeleted', table: 'CONTOSO_project' }, { kind: 'commandRowsDeleted', table: 'other' },
          { kind: 'commandRowsDeleted', table: 7 }, { kind: 'deleted' }];
        for (const answer of answers) vectors.receipt.push({ kind, answer: answer === undefined ? '<undefined>' : answer, receipt: handlers[kind].receipt(answer, items[kind][0]) });
      }
      vectors.del.push({ kind, trustWords: handlers[kind].trustWords === true });
    }
    if (typeof handlers[kind].resolve === 'function') {
      for (const [name, target, answer] of [
        ['foreign bar', { ownsTable: false, entity: 'contoso_project' }, null],
        ['owned bar', { ownsTable: true, entity: 'contoso_project' }, [{ id: 'a', entity: 'contoso_project' }, { id: 'b' }]],
        ['owned, nothing', { ownsTable: true, entity: 'contoso_project' }, null],
      ]) {
        const { sdk, calls } = scriptedSdk({ resolveArtifact: [{ value: answer }] });
        const outcome = await run(() => handlers[kind].resolve(sdk, target));
        vectors.resolve.push({ kind, case: name, calls, ...settled(outcome, []) });
      }
    }
  }
  vectors.edges = await edgeVectors(handlers);
  return vectors;
}

// Edges recorded after the first golden, from the same unchanged module: the stock main form's restore failing after (or instead of)
// the delete, a history the page delete left behind with no ctx (or no warn) to tell, a delete that answers not-found, a command bar
// resolved without its table or over a resolve that throws, and an absence read that fails or finds the row on the second page.
async function edgeVectors(handlers) {
  const out = [];
  const main = () => ({ id: GUID, entity: 'contoso_project', isMain: true, switchesBackOn: [] });
  const forms = { dataverse: true };
  const record = async (label, kind, answers, call, options) => {
    const thrown = [];
    for (const list of Object.values(answers)) for (const a of list) if (a.error) thrown.push(a.error);
    const { sdk, calls } = scriptedSdk(answers, options);
    const outcome = await run(() => call(sdk));
    out.push({ case: label, kind, calls, ...settled(outcome, thrown) });
  };
  const ctxOf = () => { const ctx = { warnings: [], warned: [] }; ctx.warn = (m) => ctx.warned.push(m); return ctx; };
  const del = (kind, item, ctx) => (sdk) => handlers[kind].del(sdk, item, ctx).then((value) => ({ value: value === undefined ? '<undefined>' : value, ctx }));
  if (handlers.form) {
    const lastMain = () => ({ fetchArtifact: [{ value: {} }], deleteRemoteArtifact: [{ error: lastMainForm() }] });
    await record('main form: stock form read fails', 'form', { ...lastMain(), 'dataverse.get': [{ error: new Error('HTTP 503 Service Unavailable') }] }, del('form', main(), ctxOf()), forms);
    await record('main form: stock form restore fails', 'form', { ...lastMain(), 'dataverse.get': mainForms(), updateRecord: [{ error: new Error('HTTP 500 restore refused') }] }, del('form', main(), ctxOf()), forms);
    await record('main form: delete ok, restore fails', 'form', { fetchArtifact: [{ value: {} }], deleteRemoteArtifact: [{ value: { kind: 'deleted' } }], 'dataverse.get': mainForms(), updateRecord: [{ error: new Error('HTTP 500 restore refused') }] }, del('form', main(), ctxOf()), forms);
    await record('main form: no stock form to restore', 'form', { ...lastMain(), 'dataverse.get': mainForms([]) }, del('form', main(), ctxOf()), forms);
  }
  if (handlers.genpage) {
    const history = () => ({ fetchArtifact: [{ value: {} }], deleteRemoteArtifact: [{ error: Object.assign(new Error('history left'), { code: 'GENPAGE_HISTORY_NOT_DELETED' }) }] });
    await record('page history left, no ctx', 'genpage', history(), del('genpage', { id: GUID }, undefined));
    await record('page history left, ctx without warn', 'genpage', history(), del('genpage', { id: GUID }, { warnings: [] }));
  }
  for (const kind of ['view', 'chart', 'dashboard', 'form', 'genpage', 'commands']) {
    if (!handlers[kind]) continue;
    const item = kind === 'commands' ? { id: 'bar', entity: 'contoso_project', kind: 'bar' } : kind === 'form' ? { id: GUID, entity: 'contoso_project', isMain: false } : { id: GUID };
    await record('delete answers not found', kind, { fetchArtifact: [{ value: {} }], deleteRemoteArtifact: [{ error: notFound() }] }, del(kind, item, ctxOf()));
  }
  if (handlers.commands && typeof handlers.commands.resolve === 'function') {
    await record('owned bar, no table named', 'commands', { resolveArtifact: [{ value: [{ id: 'a', entity: 'contoso_project' }] }] }, (sdk) => handlers.commands.resolve(sdk, { ownsTable: true }));
    await record('owned bar, resolve throws', 'commands', { resolveArtifact: [{ error: new Error('HTTP 503 Service Unavailable') }] }, (sdk) => handlers.commands.resolve(sdk, { ownsTable: true, entity: 'contoso_project' }));
    await record('owned bar, items without a table', 'commands', { resolveArtifact: [{ value: [{ id: 'a' }, { id: 'b', entity: 'other' }] }] }, (sdk) => handlers.commands.resolve(sdk, { ownsTable: true, entity: 'contoso_project' }));
  }
  for (const kind of ['view', 'chart', 'dashboard', 'form', 'genpage']) {
    if (!handlers[kind] || typeof handlers[kind].confirmAbsent !== 'function') continue;
    await record('absence read rejects', kind, { 'dataverse.get': [{ error: new Error('HTTP 503 Service Unavailable') }] }, (sdk) => handlers[kind].confirmAbsent(sdk, { id: GUID }), { dataverse: true });
    await record('a row on the next page', kind, { 'dataverse.get': [{ value: { status: 200, body: { value: [], '@odata.nextLink': 'page2' } } }, { value: { status: 200, body: { value: [{ id: GUID }] } } }] }, (sdk) => handlers[kind].confirmAbsent(sdk, { id: GUID }), { dataverse: true });
  }
  return out.map((v) => {
    if (v.value && typeof v.value === 'object' && 'ctx' in v.value) return { ...v, value: v.value.value, ctx: v.value.ctx || '<none>' };
    return v;
  });
}

module.exports = { guardedVectors };
