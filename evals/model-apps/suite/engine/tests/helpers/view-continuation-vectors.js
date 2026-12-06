'use strict';
// Scenarios for an ordinary view's lost create and its resend at the kept id (ordinary-view-continuation forBuild), and for the proof by
// reads alone that the row at that id is the view that run sent (ordinary-view-proof proveViewCreate). Each scenario drives a build's
// continuation the way the writer does — resolve() where it looks the view up by name, kept()/drafted() where it drafts, push()/lost()
// where it pushes — over a scripted SDK, and answers a trace as plain data: every SDK call and request in order (with its body), each
// step's answer or the stop it threw, and the record files the workspace holds after each step.
// Plain JavaScript that requires only engine modules, so the same scenarios run on Node over the disk and in a bare V8 context over the
// memory store. What the scenarios need of a host is handed in as `fx`, one per scenario, over a fresh workspace:
//   fx.dir                         the workspace folder the build names
//   fx.plant(file, text)           leave `text` at the workspace's `file`, making the workspace (a record another build wrote)
//   fx.putDraft(id)                leave the SDK's views/<id>.json in the workspace
//   fx.holdLease(file)             take `file`'s record lease as another build would, and keep it (fx.releaseLease() gives it back)
//   fx.records()                   [{ file, text }] of every record file in the workspace, by name; [] when there is no workspace
// Paths in a message are the host's: they are written here with the workspace as `<ws>` and every separator as '/', and each record
// revision (a random UUID on the Node route) as `rev-<n>` in the order the scenario met them.

const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/canonical.js');
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'Contoso_App';
const SOLUTION = 'ContosoSolution';
const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const VIEW_POST = `${ENV}/api/data/v9.2/savedqueries?$select=savedqueryid`;
const fp = (value) => sha256(canonicalJson(value));

const defOf = (columns = ['contoso_name', 'createdon']) => ({ entityLogicalName: 'Contoso_Project', name: ' Open Projects ', columns, layout: { width: 100 } });
const MADE = Object.freeze({ id: ID, entityLogicalName: 'contoso_project', name: 'Open Projects', layoutXml: '<grid name="resultset"><row/></grid>' });
const WHAT = Object.freeze({ type: 'view', id: ID, name: 'Open Projects' });

// The record of DEF's scope, as the module writes it, by its file name (the hash of the scope tuple, ordinary-view-continuation fileOf).
const SCOPE = Object.freeze({ environmentFingerprint: sha256(ENV), appUniqueName: 'contoso_app', solutionUniqueName: 'contososolution', table: 'contoso_project', queryType: 0, nameKey: 'open projects' });
const fileOf = (s) => `ordinary-view-create.${sha256(JSON.stringify([s.environmentFingerprint, s.appUniqueName, s.solutionUniqueName, s.table, s.queryType, s.nameKey]))}.json`;
const FILE = fileOf(SCOPE);
const recordOf = (over = {}) => ({ schemaVersion: 1, ...SCOPE, viewId: ID, definitionSha256: fp(defOf()), draftSha256: fp(MADE), phase: 'sent', revision: 'planted-revision', ...over });
const textOf = (record) => `${JSON.stringify(record)}\n`;

// A create whose answer was lost: the gateway answered 502 to the view POST (a ConnectionError of the provision client).
const lostError = () => Object.assign(new Error('Request failed with status 502 (Bad Gateway)'), { name: 'ConnectionError', code: 'CONNECTION_ERROR', statusCode: 502, url: VIEW_POST });
// A create the service refused: an answer that says the create did not run.
const refusedError = () => Object.assign(new Error('The view name is already in use'), { code: 'HTTP_400', statusCode: 400 });

const notFound = (id) => ({ status: 404, headers: {}, body: JSON.stringify({ error: { code: '0x80040217', message: `savedquery With Id = ${id} Does Not Exist` } }) });
const found = (id) => ({ status: 200, headers: {}, body: { savedqueryid: id } });
const SAVED = `/savedqueries(${ID})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=savedqueryid`;
const PUBLISHED = `/savedqueries(${ID})?$select=savedqueryid`;

// The workspace at the id, as the SDK's local reads answer it (engine/managed/creates-local.js readLocalCreateState).
const PENDING = Object.freeze({ listed: [{ id: ID }], diff: { changes: [{ pointer: '', type: 'added', newValue: MADE }] } });
const SYNCED = Object.freeze({ listed: [{ id: ID, isDirty: false }], diff: { changes: [] } });
const PREP = Object.freeze({ kind: 'create', type: 'view', id: ID, body: MADE, version: null });

function tracer(fx) {
  const steps = [];
  const revisions = new Map();
  const dirs = [fx.dir, String(fx.dir).replace(/\\/g, '/')];
  const path = (text) => {
    let out = String(text);
    for (const d of dirs) out = out.split(d).join('<ws>');
    return out.replace(/\\/g, '/');
  };
  const revision = (value) => {
    if (!revisions.has(value)) revisions.set(value, value === 'planted-revision' || value === 'other-revision' ? value : `rev-${revisions.size + 1}`);
    return revisions.get(value);
  };
  const stop = (e) => {
    if (!e || typeof e !== 'object') return { thrown: String(e) };
    const out = { name: e.name, message: path(e.message) };
    for (const k of ['code', 'phase', 'recoverable', 'retry', 'retryText', 'statusCode']) if (e[k] !== undefined) out[k] = e[k];
    if (e.cause) out.cause = e.cause && e.cause.message !== undefined ? path(e.cause.message) : String(e.cause);
    return out;
  };
  const records = () => fx.records().map(({ file, text }) => {
    let record;
    try { record = JSON.parse(text); } catch { return { file, text: path(text) }; }
    if (record && typeof record.revision === 'string') record.revision = revision(record.revision);
    return { file, record };
  });
  const note = (entry) => { steps.push(JSON.parse(JSON.stringify(entry))); };
  // One step: its answer (`same` when it is the very value `own` named, a promise handed on unwrapped) or the stop it threw.
  async function step(label, fn, own) {
    let entry;
    try {
      const answer = fn();
      const same = own !== undefined && answer === own;
      const value = await answer;
      // An error answered, not thrown (lost() answers the stop the writer throws): its words, as a thrown one's.
      const error = value && typeof value === 'object' && typeof value.message === 'string' && 'stack' in value;
      entry = { step: label, ...(own !== undefined ? { same } : {}), ...(error ? { error: stop(value) } : { value: value === undefined ? '<undefined>' : value }) };
    } catch (e) {
      entry = { step: label, stop: stop(e) };
    }
    entry.records = records();
    note(entry);
    return entry;
  }
  return { steps, step, note, stop, path };
}

// The SDK of one build, scripted: its local reads, its prepared push, its client's GETs. Every call is noted, in order.
function sdkOf(script, t) {
  // An answer, or the next of a scripted sequence of them (the last one repeats).
  const at = (value, seq) => (seq && seq.length > 1 ? seq.shift() : seq ? seq[0] : value);
  const client = {
    async get(url) {
      t.note(['GET', url]);
      const hit = (script.gets || []).find(([suffix]) => url.endsWith(suffix));
      if (!hit) throw new Error('no scripted answer');
      if (hit[1] instanceof Error) throw hit[1];
      return hit[1];
    },
  };
  return {
    dataverse: script.noClient ? {} : { httpClient: client },
    async listArtifacts(type) { t.note(['listArtifacts', type]); return at(script.listed, script.listedSeq); },
    async diffArtifact(type, id) { t.note(['diffArtifact', type, id]); return at(script.diff, script.diffSeq); },
    async preparePush(type, id) {
      t.note(['preparePush', type, id]);
      if (script.prepThrows) throw script.prepThrows;
      return script.prep;
    },
    async pushPrepared(prep) {
      t.note(['pushPrepared', prep]);
      if (script.onPushPrepared) script.onPushPrepared();
      if (script.pushThrows) throw script.pushThrows;
      return script.pushed || { type: 'view', id: prep.id, saved: true };
    },
  };
}

// The build's continuation of one scenario. `api.forBuild` is the module's (or its binding's) own; `script` the SDK's answers and the
// proof's verdict.
function buildOf(api, fx, t, script, over = {}) {
  const sdk = sdkOf(script, t);
  const prove = async (args) => {
    t.note(['prove', { client: !!(args.client && typeof args.client.get === 'function'), env: args.env, def: args.def, id: args.id, draftSha256: args.draftSha256, keys: Object.keys(args).sort() }]);
    return script.proof === undefined ? null : script.proof;
  };
  return api.forBuild({ dir: fx.dir, env: ENV, app: APP, solution: SOLUTION, sdk, prove, ...over });
}

const lookupOf = (t, answer, before) => () => { t.note(['lookup']); if (before) before(); return Promise.resolve(answer); };

// A healthy first build that drafts and pushes: no record before, none after; every answer is the writer's own value.
async function freshBuild(b, t, def, sendAnswer) {
  const lookupPromise = Promise.resolve(null);
  await t.step('resolve', () => b.resolve(def, () => { t.note(['lookup']); return lookupPromise; }), lookupPromise);
  await t.step('kept', () => b.kept(def));
  const made = { ...MADE };
  await t.step('drafted', () => b.drafted(def, made), made);
  const sent = sendAnswer || Promise.resolve({ type: 'view', id: ID, saved: true });
  return t.step('push', () => b.push(def, () => { t.note(['send']); return sent; }, WHAT), sent);
}

// A build whose kept create is reached: resolve with the name lookup's answer, then kept().
async function keptBuild(b, t, def, lookup) {
  await t.step('resolve', () => b.resolve(def, lookup));
  await t.step('kept', () => b.kept(def));
}

const push = (b, t, def) => t.step('push', () => b.push(def, () => { t.note(['send']); return Promise.resolve({ type: 'view', id: ID }); }, WHAT));

const SCENARIOS = {
  // No workspace: no record is read or kept; the lookup's own promise is answered, the lost create's stop is push-outcome's own.
  'no workspace keeps nothing and answers the lookup as it came': async (api, fx, t) => {
    const b = buildOf(api, { ...fx, dir: null }, t, {});
    const def = defOf();
    const p = Promise.resolve(null);
    await t.step('resolve', () => b.resolve(def, () => { t.note(['lookup']); return p; }), p);
    await t.step('kept', () => b.kept(def));
    const made = { ...MADE };
    await t.step('drafted', () => b.drafted(def, made), made);
    const err = lostError();
    await t.step('lost', () => b.lost(def, err, WHAT));
  },
  'no record: the lookup, the draft and the send are each the writer\'s own value': async (api, fx, t) => {
    const b = buildOf(api, fx, t, {});
    await freshBuild(b, t, defOf());
  },
  'a lost view create is recorded before the stop promises a rerun at the same id': async (api, fx, t) => {
    const b = buildOf(api, fx, t, {});
    const def = defOf();
    await freshBuild(b, t, def);
    const err = lostError();
    await t.step('lost', () => b.lost(def, err, WHAT));
  },
  'the lost create resent at the kept id: same id, same body, then the record proved and retired': async (api, fx, t) => {
    const def = defOf();
    const first = buildOf(api, fx, t, {});
    await freshBuild(first, t, def);
    await t.step('lost', () => first.lost(def, lostError(), WHAT));
    // The rerun: the name does not see the unpublished row, the kept draft is sent at its id through the prepared push.
    const rerunDef = defOf();
    const rerun = buildOf(api, fx, t, { ...PENDING, prep: PREP });
    await keptBuild(rerun, t, rerunDef, lookupOf(t, null));
    await push(rerun, t, rerunDef);
    // The next build finds the view by its name at that id: the proved record is retired.
    const next = buildOf(api, fx, t, {});
    await keptBuild(next, t, defOf(), lookupOf(t, ID));
  },
  'a failure that is not a lost answer is handed back as it came, and recorded nowhere': async (api, fx, t) => {
    const b = buildOf(api, fx, t, {});
    const def = defOf();
    await freshBuild(b, t, def);
    const err = refusedError();
    await t.step('lost', () => b.lost(def, err, WHAT), err);
  },
  'a lost form create keeps push-outcome\'s rule and no view record': async (api, fx, t) => {
    const b = buildOf(api, fx, t, {});
    const def = defOf();
    const what = { type: 'form', id: ID, name: 'Main' };
    const err = Object.assign(lostError(), { url: `${ENV}/api/data/v9.2/systemforms?$select=formid` });
    await t.step('lost', () => b.lost(def, err, what));
    const plain = refusedError();
    await t.step('lost-refused', () => b.lost(def, plain, what), plain);
  },
  'a lost view create never drafted in this build cannot be recorded': async (api, fx, t) => {
    const b = buildOf(api, fx, t, {});
    const def = defOf();
    await t.step('resolve', () => b.resolve(def, lookupOf(t, null)));
    await t.step('lost', () => b.lost(def, lostError(), WHAT));
  },
  'a lost create whose id another create holds the record of is not recorded over it': async (api, fx, t) => {
    const def = defOf();
    const b = buildOf(api, fx, t, {});
    await freshBuild(b, t, def);
    fx.plant(FILE, textOf(recordOf({ viewId: OTHER, revision: 'other-revision' })));
    await t.step('lost', () => b.lost(def, lostError(), WHAT));
  },
  'the same create already recorded is found, not written again': async (api, fx, t) => {
    const def = defOf();
    const b = buildOf(api, fx, t, {});
    await freshBuild(b, t, def);
    fx.plant(FILE, textOf(recordOf()));
    await t.step('lost', () => b.lost(def, lostError(), WHAT));
  },
  'a record whose lease another build holds is not written, and the stop promises nothing': async (api, fx, t) => {
    const def = defOf();
    const b = buildOf(api, fx, t, {});
    await freshBuild(b, t, def);
    fx.holdLease(FILE);
    try {
      await t.step('lost', () => b.lost(def, lostError(), WHAT));
    } finally {
      fx.releaseLease();
    }
  },
  'a kept create whose name finds another view is refused': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const b = buildOf(api, fx, t, {});
    await keptBuild(b, t, def, lookupOf(t, OTHER));
  },
  'a kept create whose definition changed is refused': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf(['contoso_name']);
    // The changed definition hashes to the same file (same name and table), so its record is the one read.
    const b = buildOf(api, fx, t, {});
    await keptBuild(b, t, def, lookupOf(t, null));
  },
  'a kept create whose name finds it at its id is still sent, and the SDK judges the 412': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const b = buildOf(api, fx, t, { ...PENDING, prep: PREP, pushed: { type: 'view', id: ID, saved: false, adoptedExisting: true } });
    await keptBuild(b, t, def, lookupOf(t, ID));
    await push(b, t, def);
  },
  'a clean synced copy at the kept id is proved by reads alone, then recorded proved': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    fx.putDraft(ID);
    const def = defOf();
    const b = buildOf(api, fx, t, { ...SYNCED });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a clean synced copy the reads do not prove stops unconfirmed': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    fx.putDraft(ID);
    const def = defOf();
    const b = buildOf(api, fx, t, { ...SYNCED, proof: 'the reads of that ID did not prove it is the view that run sent (verdict none)' });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a clean synced copy edited while the build checked it stops unconfirmed': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    fx.putDraft(ID);
    const def = defOf();
    const b = buildOf(api, fx, t, { listed: [{ id: ID }], diffSeq: [{ changes: [] }, { changes: [{ pointer: '/name', type: 'changed', oldValue: 'A', newValue: 'B' }] }] });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a synced copy with edits the environment has not seen stops unconfirmed': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    fx.putDraft(ID);
    const def = defOf();
    const changes = ['/name', '/columns/0', '', '/layout', '/filter', '/sort'].map((pointer) => ({ pointer, type: 'changed', oldValue: 1, newValue: 2 }));
    const b = buildOf(api, fx, t, { listed: [{ id: ID }], diff: { changes: changes.filter((c) => c.pointer) } });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a synced listing whose file is gone is not the kept draft': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const b = buildOf(api, fx, t, { ...SYNCED });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'an orphaned baseline at the kept id stops unconfirmed': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const b = buildOf(api, fx, t, { listed: [], diff: { changes: [{ pointer: '', type: 'removed', oldValue: MADE }] } });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a fresh workspace at the kept id is refused': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const b = buildOf(api, fx, t, { listed: [], diff: { changes: [] } });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a local copy that cannot be read stops unconfirmed': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const b = buildOf(api, fx, t, { listed: 'not a list', diff: { changes: [] } });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a pending draft that is not the kept one is refused before anything is sent': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const edited = { ...MADE, name: 'Open Projects (edited)' };
    const b = buildOf(api, fx, t, { listed: [{ id: ID }], diff: { changes: [{ pointer: '', type: 'added', newValue: edited }] }, prep: PREP });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a prepared push that is not a create at the id is refused': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const b = buildOf(api, fx, t, { ...PENDING, prep: { ...PREP, kind: 'update' } });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a prepared push that fails is refused': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const b = buildOf(api, fx, t, { ...PENDING, prepThrows: Object.assign(new Error('the local copy changed after it was prepared'), { code: 'PUSH_PREPARATION_STALE' }) });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a resend whose answer is lost again stops for another rerun, the record kept': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const b = buildOf(api, fx, t, { ...PENDING, prep: PREP, pushThrows: lostError() });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a resend that fails otherwise is handed back as it came': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const err = refusedError();
    const b = buildOf(api, fx, t, { ...PENDING, prep: PREP, pushThrows: err });
    await keptBuild(b, t, def, lookupOf(t, null));
    await t.step('push', () => b.push(def, () => Promise.resolve(null), WHAT));
    let thrown;
    try { await b.push(def, () => Promise.resolve(null), WHAT); } catch (e) { thrown = e; }
    t.note(['the same error', thrown === err]);
  },
  'a resend the SDK answers as failed is refused and nothing is bound': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const b = buildOf(api, fx, t, { ...PENDING, prep: PREP, pushed: { type: 'view', id: ID, saved: false, error: { code: 'PRECONDITION_FAILED', message: 'the row at that ID differs from the view sent' } } });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a record that a second process rewrote meanwhile is not marked proved': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf()));
    const def = defOf();
    const b = buildOf(api, fx, t, { ...PENDING, prep: PREP, onPushPrepared: () => fx.plant(FILE, textOf(recordOf({ revision: 'other-revision' }))) });
    await keptBuild(b, t, def, lookupOf(t, null));
    await push(b, t, def);
  },
  'a proved record whose name finds it at its id is retired': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf({ phase: 'proved' })));
    const b = buildOf(api, fx, t, {});
    await keptBuild(b, t, defOf(), lookupOf(t, ID));
  },
  'a proved record whose name finds another view is refused': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf({ phase: 'proved' })));
    const b = buildOf(api, fx, t, {});
    await keptBuild(b, t, defOf(), lookupOf(t, OTHER));
  },
  'a proved record saved but not published is reconciled at its id and kept': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf({ phase: 'proved' })));
    const b = buildOf(api, fx, t, { gets: [[SAVED, found(ID)]] });
    await keptBuild(b, t, defOf(), lookupOf(t, null));
  },
  'a proved record gone from both layers is retired and the view created afresh': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf({ phase: 'proved' })));
    const b = buildOf(api, fx, t, { gets: [[SAVED, notFound(ID)], [PUBLISHED, { status: 404, body: { Error: { code: '0x80040217', message: 'gone' } } }]] });
    await keptBuild(b, t, defOf(), lookupOf(t, null));
  },
  'a proved record still in the published layer stops unconfirmed': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf({ phase: 'proved' })));
    const b = buildOf(api, fx, t, { gets: [[SAVED, notFound(ID)], [PUBLISHED, found(ID)]] });
    await keptBuild(b, t, defOf(), lookupOf(t, null));
  },
  'a proved record whose layers answer something else stops unconfirmed': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf({ phase: 'proved' })));
    const answers = [
      [[SAVED, { status: 500, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } } }]],
      [[SAVED, { status: 200, body: 'not json' }]],
      [[SAVED, new Error('socket hang up')]],
      [[SAVED, notFound(ID)], [PUBLISHED, { status: 403, body: { error: { code: '0x80040220' } } }]],
    ];
    for (const gets of answers) await keptBuild(buildOf(api, fx, t, { gets }), t, defOf(), lookupOf(t, null));
    await keptBuild(buildOf(api, fx, t, { noClient: true }), t, defOf(), lookupOf(t, null));
  },
  'a proved record another build changed meanwhile could not be retired': async (api, fx, t) => {
    fx.plant(FILE, textOf(recordOf({ phase: 'proved' })));
    const b = buildOf(api, fx, t, {});
    await keptBuild(b, t, defOf(), lookupOf(t, ID, () => fx.plant(FILE, textOf(recordOf({ phase: 'proved', revision: 'other-revision' })))));
  },
  'a record that cannot be read, a foreign one, an older one and one under another scope\'s name are each refused': async (api, fx, t) => {
    const other = { ...SCOPE, nameKey: 'closed projects' };
    const texts = [
      'not json',
      textOf({ ...recordOf(), extra: true }),
      textOf({ ...recordOf(), schemaVersion: 0 }),
      textOf(recordOf({ phase: 'done' })),
      textOf(recordOf({ viewId: `{${ID}}` })),
      textOf(recordOf({ draftSha256: 'abc' })),
      textOf({ ...recordOf(), ...other }),
      textOf([recordOf()]),
    ];
    for (const text of texts) {
      fx.plant(FILE, text);
      await keptBuild(buildOf(api, fx, t, {}), t, defOf(), lookupOf(t, null));
    }
    t.note(['other scope file', fileOf(other)]);
  },
};

async function continuationTraces(api, fixtureFor) {
  const out = {};
  for (const [name, run] of Object.entries(SCENARIOS)) {
    const fx = fixtureFor(name);
    const t = tracer(fx);
    await run(api, fx, t);
    out[name] = t.steps;
  }
  return out;
}

// proveViewCreate: `call(args, maker)` runs the module with `maker` as the SDK module it loads, the `makerSdk` port's load(). The fake
// SDK notes what it was made with and every call; the client below it notes every request that reached it.
const PROOF_DRAFT = () => fp({ ...defOf(), id: ID });
const PROVED = Object.freeze({ type: 'view', id: ID.toUpperCase(), action: 'create', concurrency: { verdict: 'exists', observations: [] }, warnings: [{ code: 'PREVIEW_CREATE_ADOPTION_ELIGIBLE' }], notEvaluated: ['createAnswer'], refusals: [] });

function makerOf(script, log) {
  return {
    createMakerSdk(options) {
      log.push(['createMakerSdk', { keys: Object.keys(options).sort(), storage: typeof options.workspaceStorage, instanceUrl: options.instanceUrl, createRecovery: options.createRecovery, languageCode: options.languageCode, client: Object.keys(options.httpClient).sort() }]);
      if (script.makeThrows) throw new Error(script.makeThrows);
      const client = options.httpClient;
      return {
        async initWorkspace() { log.push(['initWorkspace']); if (script.initThrows) throw new Error(script.initThrows); },
        async createArtifact(type, def) { log.push(['createArtifact', type, def]); return script.made ? script.made(def) : { ...def }; },
        async previewPush(type, id) {
          log.push(['previewPush', type, id]);
          await client.get(`${ENV}/api/data/v9.2/savedqueries?$select=savedqueryid&$filter=savedqueryid%20eq%20${id}`);
          await client.get(`${ENV}/api/data/v9.2/savedqueries(${id})?$select=name`);
          if (script.write) {
            try { await client.post(`${ENV}/api/data/v9.2/savedqueries`, {}); } catch (e) { log.push(['write refused', e.code, e.message]); }
          }
          if (script.previewThrows) throw Object.assign(new Error(script.previewThrows), { code: 'PREVIEW_FAILED' });
          return script.preview === undefined ? PROVED : script.preview;
        },
        dispose() { log.push(['dispose']); if (script.disposeThrows) throw new Error('dispose failed'); },
      };
    },
  };
}

const PROOF_CASES = {
  'no client': { client: null },
  'a client without get': { client: {} },
  'proved: the probe goes to the saved layer, every other read passes as it came': {},
  'proved in the authoring language': { language: 1036 },
  'the definition no longer drafts the view sent': { made: (def) => ({ ...def, columns: ['contoso_name'] }) },
  'the draft at another id': { made: (def) => ({ ...def, id: OTHER }) },
  'no draft': { made: () => null },
  'the saved view differs': { preview: { ...PROVED, refusals: [{ message: 'name differs' }, { message: 'layout differs' }] } },
  'reads failed and more was not evaluated': { preview: { type: 'view', id: ID, action: 'create', concurrency: { verdict: 'unknown', observations: [{ status: 'readFailed', guard: 'row', detail: 'HTTP 503' }, { status: 'ok', guard: 'token' }, null] }, notEvaluated: ['createAnswer', 'solution'] } },
  'no adoption warning': { preview: { ...PROVED, warnings: [] } },
  'an update, not a create': { preview: { ...PROVED, action: 'update' } },
  'a preview that is not an object': { preview: 'nothing' },
  'proved, but a check attempted a write': { write: true },
  'a write attempted and the reads not proving': { write: true, preview: { ...PROVED, notEvaluated: [] } },
  'the preview failed': { previewThrows: 'the read of savedqueries timed out' },
  'the workspace could not be laid out': { initThrows: 'storage full' },
  'the SDK could not be made': { makeThrows: 'bad options' },
  'dispose throws': { disposeThrows: true },
};

async function proofTraces(call) {
  const out = {};
  for (const [name, script] of Object.entries(PROOF_CASES)) {
    const log = [];
    const client = script.client !== undefined ? script.client : {
      async get(url, options) { log.push(['client GET', url, options === undefined ? '<none>' : options]); return { status: 200, headers: {}, body: { value: [] } }; },
      async post() { log.push(['client POST']); return { status: 204 }; },
    };
    let answer;
    try {
      answer = await call({ client, env: ENV, ...(script.language ? { language: script.language } : {}), def: defOf(), id: ID, draftSha256: PROOF_DRAFT() }, makerOf(script, log));
    } catch (e) {
      answer = { threw: { name: e && e.name, code: e && e.code, message: e && e.message } };
    }
    out[name] = JSON.parse(JSON.stringify({ answer: answer === null ? '<null>' : answer, log }));
  }
  return out;
}

module.exports = { continuationTraces, proofTraces, SCENARIOS, PROOF_CASES, ENV, ID, OTHER, FILE, fileOf, recordOf, textOf, lostError, PREP, MADE, defOf, WHAT };
