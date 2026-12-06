'use strict';
// Scenarios of the GET-only recovery of interrupted configuration create units (host/configuration-create-recovery.js), run by
// configuration-create-recovery-goldens.test.js over each implementation. Every answer, every refusal (its fields included), every
// read sent to the service and the receipt's files after each step is recorded, so a change to what recovery decides, reads or
// leaves on disk shows up as a difference from fixtures/configuration-create-recovery-goldens.json.
//
// `host` is the one of helpers/configuration-create-state-vectors.js (workspace, files, write); `S` the receipt's API and `R` the
// recovery's, over the same files; `entropy` the shared sequence the host's ids and nonces come from.
const { KIND_TABLE } = require('./configuration-create-state-vectors.js');

const SHA = (c) => c.repeat(64);

// A fake service: rows by id, and a transport that records every request and refuses every method but GET.
function fakeService() {
  const rows = new Map();
  const calls = [];
  const fail = new Set();
  const get = (url) => {
    calls.push(url);
    if (fail.has(url)) throw new Error('503');
  };
  const ports = {
    readRow: async (kind, id) => {
      get(`${kind}(${id})`);
      const r = rows.get(id);
      return r ? { ok: true, row: JSON.parse(JSON.stringify(r)) } : { ok: false, missing: true };
    },
    readChildren: async (kind, id) => {
      get(`${kind}(${id})/children`);
      return { ok: true, children: [...rows.values()].filter((r) => r.parentId === id).map((r) => ({ kind: r.kind, row: JSON.parse(JSON.stringify(r)) })) };
    },
    readMembership: async (kind, id) => {
      get(`membership(${id})`);
      return { ok: true, member: true };
    },
    projectObserved: (kind, row) => ({ id: row.id, parentId: row.parentId, public: row.public }),
  };
  const seed = (unit, { change } = {}) => {
    for (const r of unit.rows) {
      const pub = { ...r.public, ...(change && r.id === unit.root.id ? change : {}) };
      rows.set(r.id, { kind: r.kind, id: r.id, parentId: r.parentId, public: pub, ...(r.kind === 'duplicate-rule' ? { statuscode: 2 } : {}) });
    }
  };
  return { rows, calls, fail, ports, seed };
}

async function createRecoveryVectors({ S, R, host, entropy }) {
  const out = [];
  const G = () => entropy.uuid();
  const kt = { kindTable: KIND_TABLE };
  const CONTEXT = S.createStateContext({ environmentUrl: 'https://contoso.crm.dynamics.com', solutionUniqueName: 'ContosoSolution', appUniqueName: 'contoso_app', authoringLanguageCode: 1033 });
  const OTHER = S.createStateContext({ environmentUrl: 'https://fabrikam.crm.dynamics.com', solutionUniqueName: 'ContosoSolution', appUniqueName: 'contoso_app', authoringLanguageCode: 1033 });
  let dir = null;
  let svc = fakeService();
  const label = (text) => (dir ? String(text).split(dir).join('<ws>').replace(/<ws>\\/g, '<ws>/') : String(text));
  // An Error (the returned `configuration-create-reconciled` halt) is recorded with its fields, as a thrown one is.
  const plain = (v) => JSON.parse(JSON.stringify(v === undefined ? '<undefined>' : v, (k, x) => {
    if (typeof x === 'function') return '<function>';
    if (typeof x === 'string') return label(x);
    return x instanceof Error ? errorOf(x) : x;
  }));
  const errorOf = (e) => {
    if (!e || typeof e !== 'object') return { thrown: String(e) };
    const fields = {};
    for (const k of Object.getOwnPropertyNames(e)) if (k !== 'stack' && k !== 'message') fields[k] = e[k];
    return { name: e.name, message: label(e.message), fields: plain(fields) };
  };
  const step = async (name, fn) => {
    const rec = { step: name };
    const before = svc.calls.length;
    try { rec.answer = plain(await fn()); } catch (e) { rec.error = errorOf(e); }
    rec.reads = svc.calls.slice(before);
    if (dir) rec.files = host.files(dir);
    out.push(rec);
    return rec;
  };
  const use = (name) => { dir = host.workspace(name, { create: true }); svc = fakeService(); return dir; };
  const ctx = () => R.createReadOnlyRecoveryContext(svc.ports);

  const envUnit = (key) => {
    const defId = G();
    return {
      root: { kind: 'env-definition', key, id: defId }, publicIntentSha256: SHA('a'), publicPlanSha256: SHA('b'), publicationRequired: false,
      rows: [
        { kind: 'env-definition', key, id: defId, parentId: null, role: 'create', public: { schemaname: key, displayname: 'Setting', type: 100000000, description: null }, privateFields: ['defaultValue', 'valueSchema'] },
        { kind: 'env-value', key: `${key}.value`, id: G(), parentId: defId, role: 'create', public: { schemaname: key }, privateFields: ['value'] },
      ],
    };
  };
  const ruleUnit = (key) => {
    const ruleId = G();
    return {
      root: { kind: 'duplicate-rule', key, id: ruleId }, publicIntentSha256: SHA('c'), publicPlanSha256: SHA('d'), publicationRequired: true,
      rows: [
        { kind: 'duplicate-rule', key, id: ruleId, parentId: null, role: 'create', public: { name: key, baseentityname: 'account', matchingentityname: 'account', iscasesensitive: false }, privateFields: [] },
        { kind: 'rule-condition', key: `${key}.name`, id: G(), parentId: ruleId, role: 'create', public: { baseattributename: 'name', matchingattributename: 'name', operatorcode: 0 }, privateFields: [] },
      ],
    };
  };
  const unitOf = (unitId) => S.readConfigurationCreateState(dir, kt).units.find((u) => u.unitId === unitId);
  // A unit saved as a build leaves it: interrupted after its rows were sent (every create row sealed) or before anything was sent.
  // Recorded as a step, so a refusal to save it is part of the golden too; null when refused.
  const saveUnit = async (name, unit, { sent = true } = {}) => {
    let saved = null;
    await step(`save ${name}`, () => {
      const h = S.prepareCreateUnit(dir, { kindTable: KIND_TABLE, context: CONTEXT, unit });
      if (sent) for (const r of unit.rows.filter((x) => x.role === 'create')) S.sealCreateRow(h, r.id);
      saved = unitOf(h.unitId);
      return saved.unitId;
    });
    return saved;
  };
  const options = (unit, extra = {}) => ({ workspaceDir: dir, kindTable: KIND_TABLE, context: CONTEXT, unitId: unit.unitId, currentPublicIntentSha256: unit.publicIntentSha256, invalidate: () => ({ ok: true }), ...extra });
  const preflight = (extra = {}) => R.preflightConfigurationCreates({ workspaceDir: dir, context: CONTEXT, kindTable: KIND_TABLE, declarations: [], ...extra });

  // The read-only context.
  await step('context: four reads', () => { const c = ctx(); return [Object.isFrozen(c), R.isReadOnlyRecoveryContext(c), R.isReadOnlyRecoveryContext({ ...svc.ports })]; });
  await step('context refused: a write rides along', () => R.createReadOnlyRecoveryContext({ ...svc.ports, post: () => {} }));
  await step('context refused: not an object', () => R.createReadOnlyRecoveryContext(null));
  await step('context refused: a read is not a function', () => R.createReadOnlyRecoveryContext({ ...svc.ports, readRow: 'GET' }));

  // Observation and inspection of an interrupted unit, against what the service holds.
  use('observe');
  const env = await saveUnit('a setting', envUnit('contoso_Setting'));
  await step('observe refused: not a recovery context', () => R.observeRecordedUnit({ ...svc.ports }, env, kt));
  await step('observe: nothing created', () => R.observeRecordedUnit(ctx(), env, kt));
  await step('inspect: nothing created', () => R.inspectCreateUnit(ctx(), env, kt));
  svc.seed(env);
  await step('observe: all created', () => R.observeRecordedUnit(ctx(), env, kt));
  await step('inspect: all created', () => R.inspectCreateUnit(ctx(), env, kt));
  svc = fakeService();
  svc.seed(env, { change: { displayname: 'Changed' } });
  await step('observe: the root differs', () => R.observeRecordedUnit(ctx(), env, kt));
  svc.fail.add(`env-definition(${env.root.id})`);
  await step('observe: a read fails', () => R.observeRecordedUnit(ctx(), env, kt));
  const rule = await saveUnit('a rule', ruleUnit('contoso_rule'));
  if (rule) {
    svc.seed(rule);
    await step('inspect: a rule created and published', () => R.inspectCreateUnit(ctx(), rule, kt));
  }

  // The build guard over the open units, and a context of another environment.
  await step('preflight: open units', () => preflight());
  await step('preflight: another environment', () => preflight({ context: OTHER }));

  // accept-current: prepare, a stale token, the token used (with the snapshot invalidated through the default), the unit gone.
  use('accept');
  const a = await saveUnit('to accept', envUnit('contoso_Accept'));
  svc.seed(a);
  await step('accept refused: intent changed', () => R.prepareConfigurationResolution(ctx(), options(a, { mode: 'accept-current', currentPublicIntentSha256: SHA('9') })));
  await step('accept refused: unknown mode', () => R.prepareConfigurationResolution(ctx(), options(a, { mode: 'replace' })));
  await step('accept refused: another environment', () => R.prepareConfigurationResolution(ctx(), options(a, { mode: 'accept-current', context: OTHER })));
  const offer = await step('accept: prepare', () => R.prepareConfigurationResolution(ctx(), options(a, { mode: 'accept-current' })));
  const token = offer.answer && offer.answer.token;
  await step('accept refused: a stale token', () => R.resolveConfigurationResolution(ctx(), options(a, { mode: 'accept-current', token: `${token}`.replace(/.$/, (c) => (c === '0' ? '1' : '0')) })));
  await step('accept refused: the private values not reviewed', () => R.resolveConfigurationResolution(ctx(), options(a, { mode: 'accept-current', token })));
  await step('accept refused: the snapshot is not invalidated', () => R.resolveConfigurationResolution(ctx(), options(a, { mode: 'accept-current', token, acceptCurrentPrivateState: true, invalidate: () => ({ ok: false }) })));
  await step('accept: resolve', () => R.resolveConfigurationResolution(ctx(), options(a, { mode: 'accept-current', token, acceptCurrentPrivateState: true, invalidate: undefined })));
  await step('preflight: nothing left', () => preflight());

  // defer: the declaration must leave the unit out; then the guard refuses a build that brings its root back.
  use('defer');
  const d = await saveUnit('to defer', envUnit('contoso_Defer'));
  await step('defer refused: still declared', () => R.prepareConfigurationResolution(null, options(d, { mode: 'defer', declarations: [{ kind: 'env-definition', key: 'contoso_Defer' }] })));
  const deferOffer = await step('defer: prepare', () => R.prepareConfigurationResolution(null, options(d, { mode: 'defer', declarations: [] })));
  await step('defer: resolve', () => R.resolveConfigurationResolution(null, options(d, { mode: 'defer', declarations: [], token: deferOffer.answer && deferOffer.answer.token })));
  await step('preflight: a deferred unit', () => preflight());
  await step('preflight refused: the deferred root declared by name', () => preflight({ declarations: [{ name: 'CONTOSO_DEFER' }] }));
  await step('preflight refused: a dependency on it', () => preflight({ declarations: [{ key: 'other', dependsOn: [{ id: d.root.id.toUpperCase() }] }] }));
  await step('deferred units excluded', () => [R.assertDeferredUnitsExcluded(null, []), R.assertDeferredUnitsExcluded(S.readConfigurationCreateState(dir, kt), [{ key: 'unrelated' }])]);

  // cancel-unsent on a unit nothing of which was sent; refused while a quarantine is held.
  use('cancel');
  const c = await saveUnit('to cancel', envUnit('contoso_Cancel'), { sent: false });
  const cancelOffer = await step('cancel: prepare', () => R.prepareConfigurationResolution(null, options(c, { mode: 'cancel-unsent' })));
  await step('cancel: resolve', () => R.resolveConfigurationResolution(null, options(c, { mode: 'cancel-unsent', token: cancelOffer.answer && cancelOffer.answer.token })));

  // Quarantines and their acknowledgment.
  use('quarantine');
  host.write(dir, 'configuration-create-state.v1.json', 'not json');
  await step('preflight refused: an unreadable receipt', () => preflight());
  const q = await step('quarantine the receipt', () => S.quarantineUnreadableReceipt(dir, { kindTable: KIND_TABLE, acknowledgeUnknownDispatch: true, invalidate: () => ({ ok: true }) }));
  const qid = q.answer && q.answer.quarantineId;
  await step('preflight: unrelated work goes on', () => preflight());
  await step('preflight refused: configuration work, not acknowledged', () => preflight({ configurationWork: true }));
  await step('preflight refused: a look-alike acknowledgment', () => preflight({ configurationWork: true, quarantineAcknowledgment: { quarantineIds: [qid] } }));
  await step('acknowledgment refused: none named', () => R.validateQuarantineAcknowledgment(dir, []));
  await step('acknowledgment refused: one not held', () => R.validateQuarantineAcknowledgment(dir, [qid, G()]));
  let ack = null;
  await step('acknowledgment', () => { ack = R.validateQuarantineAcknowledgment(dir, [String(qid).toUpperCase()]); return [ack, R.isQuarantineAcknowledgment(ack), R.isQuarantineAcknowledgment({ ...ack })]; });
  await step('preflight: acknowledged', () => preflight({ configurationWork: true, quarantineAcknowledgment: ack }));
  const held = await saveUnit('beside the quarantine', envUnit('contoso_Held'), { sent: false });
  if (held) await step('cancel refused: a quarantine is held', () => R.prepareConfigurationResolution(null, options(held, { mode: 'cancel-unsent' })));
  return out;
}

module.exports = { createRecoveryVectors };
