'use strict';
// Scenarios over the configuration create receipt (host/configuration-create-state.js) whose every answer, error and resulting
// `configuration-create-state.*` file is recorded, so the receipt can be held byte for byte to what the released module wrote while
// its logic moves. A state file written by a released plugin must be continued identically, so the files are part of the answer.
//
// The scenarios touch the module only through its exports (`S`) and the workspace only through `host`:
//   host.workspace(name, { create })  a workspace path (created when asked), the same each time for one name
//   host.files(dir)                   [[name, text]] of every configuration-create-state.* entry but the lease's, sorted
//   host.write(dir, name, text)       plants a file, as a crash or another tool would leave it
//   host.failNextWrite(fn)            runs fn while the next atomic write fails at its rename
// Every id comes from `entropy` (entropySequence below), which the host hands to the module (a port, or a stub of node:crypto), so
// two runs from the same sequence write the same bytes. Paths are reported as `<ws>/<name>`, whatever the host's separator.

const KIND_TABLE = {
  'env-definition': { root: true, parentKinds: [], publicFields: { schemaname: 'string', displayname: 'string', type: 'integer', description: 'nullable-string' }, privateFields: ['defaultValue', 'valueSchema'] },
  'env-value': { root: false, parentKinds: ['env-definition'], publicFields: { schemaname: 'string' }, privateFields: ['value'] },
  'connection-reference': { root: true, parentKinds: [], publicFields: { connectionreferencelogicalname: 'string', connectorid: 'string', displayname: 'nullable-string' }, privateFields: ['connectionId'] },
  'custom-api': { root: true, parentKinds: [], publicFields: { uniquename: 'string', bindingtype: 'integer', isfunction: 'boolean', plugintypeid: 'nullable-guid' }, privateFields: [] },
  'api-request': { root: false, parentKinds: ['custom-api'], publicFields: { uniquename: 'string', type: 'integer', isoptional: 'boolean' }, privateFields: [] },
  'api-response': { root: false, parentKinds: ['custom-api'], publicFields: { uniquename: 'string', type: 'integer' }, privateFields: [] },
  'duplicate-rule': { root: true, parentKinds: [], publicFields: { name: 'string', baseentityname: 'string', matchingentityname: 'string', iscasesensitive: 'boolean' }, privateFields: [] },
  'rule-condition': { root: false, parentKinds: ['duplicate-rule'], publicFields: { baseattributename: 'string', matchingattributename: 'string', operatorcode: 'integer' }, privateFields: [] },
};
const SHA = (c) => c.repeat(64);

// A counter the host turns into ids and bytes: the same calls in the same order give the same values on every host.
function entropySequence() {
  let n = 0;
  return {
    uuid: () => { n += 1; return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`; },
    bytes: (count) => Uint8Array.from({ length: count }, () => { n += 1; return n & 0xff; }),
  };
}

function createStateVectors({ S, host, entropy }) {
  const out = [];
  const G = () => entropy.uuid();
  const kt = { kindTable: KIND_TABLE };
  const CONTEXT = S.createStateContext({ environmentUrl: 'https://contoso.crm.dynamics.com', solutionUniqueName: 'ContosoSolution', appUniqueName: 'contoso_app', authoringLanguageCode: 1033 });
  const OTHER = S.createStateContext({ environmentUrl: 'https://fabrikam.crm.dynamics.com', solutionUniqueName: 'ContosoSolution', appUniqueName: 'contoso_app', authoringLanguageCode: 1033 });
  let dir = null;
  const label = (text) => (dir ? String(text).split(dir).join('<ws>').replace(/<ws>\\/g, '<ws>/') : String(text));
  const plain = (v) => JSON.parse(JSON.stringify(v === undefined ? '<undefined>' : v, (k, x) => (typeof x === 'function' ? '<function>' : typeof x === 'string' ? label(x) : x)));
  const errorOf = (e) => {
    if (!e || typeof e !== 'object') return { thrown: String(e) };
    const fields = {};
    for (const k of Object.getOwnPropertyNames(e)) if (k !== 'stack' && k !== 'message') fields[k] = e[k];
    return { name: e.name, message: label(e.message), fields: plain(fields) };
  };
  const step = (name, fn) => {
    const rec = { step: name };
    try { rec.answer = plain(fn()); } catch (e) { rec.error = errorOf(e); }
    if (dir) rec.files = host.files(dir);
    out.push(rec);
    return rec;
  };
  const use = (name, create = true) => { dir = host.workspace(name, { create }); return dir; };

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
  const apiUnit = (key) => {
    const apiId = G();
    return {
      root: { kind: 'custom-api', key, id: apiId }, publicIntentSha256: SHA('e'), publicPlanSha256: SHA('f'), publicationRequired: false,
      rows: [{ kind: 'custom-api', key, id: apiId, parentId: null, role: 'create', public: { uniquename: key, bindingtype: 0, isfunction: false, plugintypeid: null }, privateFields: [] }],
    };
  };
  const prepare = (unit, context = CONTEXT) => S.prepareCreateUnit(dir, { kindTable: KIND_TABLE, context, unit });
  const state = () => S.readConfigurationCreateState(dir, kt);

  // The context and the kind table, before any workspace.
  step('context', () => CONTEXT);
  step('context refused: not https', () => S.createStateContext({ environmentUrl: 'http://contoso.crm.dynamics.com', solutionUniqueName: 'S', appUniqueName: 'a' }));
  step('context refused: no solution', () => S.createStateContext({ environmentUrl: 'https://contoso.crm.dynamics.com', appUniqueName: 'a' }));
  step('same context', () => [S.sameCreateStateContext(CONTEXT, CONTEXT), S.sameCreateStateContext(CONTEXT, OTHER), S.sameCreateStateContext(null, CONTEXT)]);
  step('kind table refused', () => S.validateKindTable({ 'env-definition': { root: true } }));
  step('halt unknown code', () => S.configurationCreateHalt('no-such-code'));
  step('halt with details', () => { const e = S.configurationCreateHalt('configuration-create-pending', { unitId: SHA('0').slice(0, 36), reason: '  x  ', dispatched: true }); return errorOf(e); });
  step('parse refused: not json', () => S.parseCreateState('{', kt));
  step('parse refused: byte order mark', () => S.parseCreateState(`\ufeff${S.serializeCreateState({ schema: 1, ...CONTEXT, epoch: G(), revision: 1, units: [] })}`, kt));
  step('parse refused: not the written form', () => S.parseCreateState(JSON.stringify({ schema: 1, ...CONTEXT, epoch: G(), revision: 1, units: [] }), kt));
  step('parse refused: too deep', () => S.parseCreateState(`${'['.repeat(80)}${']'.repeat(80)}`, kt));
  step('parse refused: not finite', () => S.parseCreateState('{"schema":1e400}', kt));
  step('offer token: no offer', () => S.offerTokenMatches(null, 1, `1.${SHA('0')}`));

  // A workspace that does not exist holds no evidence and is clearable.
  use('absent', false);
  step('read absent', () => state());
  step('discover absent', () => S.discoverConfigurationCreateState(dir, kt));
  step('quarantines absent', () => S.discoverConfigurationQuarantines(dir));
  step('clearable absent', () => S.assertConfigurationCreateWorkspaceClearable(dir, kt));
  step('quarantine absent', () => S.quarantineUnreadableReceipt(dir, { kindTable: KIND_TABLE, acknowledgeUnknownDispatch: true, invalidate: () => ({ ok: true }) }));

  // A create to completion: prepare, seal and verify each row, complete. Every refusal kills its handle, so each has a unit of its own.
  use('create');
  const rowsOf = (hd) => state().units.find((u) => u.unitId === hd.unitId).rows.filter((r) => r.role === 'create');
  let handle;
  step('prepare', () => { handle = prepare(envUnit('contoso_Setting')); return handle; });
  step('live', () => S.isLiveCreateHandle(handle));
  const [defRow, valueRow] = rowsOf(handle);
  step('seal', () => S.sealCreateRow(handle, defRow.id));
  step('verify', () => S.markCreateRowVerified(handle, defRow.id));
  step('seal value', () => S.sealCreateRow(handle, valueRow.id));
  step('verify value', () => S.markCreateRowVerified(handle, valueRow.id));
  step('complete', () => S.completeCreateUnit(handle));
  step('live after complete', () => S.isLiveCreateHandle(handle));
  step('stale handle', () => S.sealCreateRow(handle, defRow.id));
  step('not a handle', () => S.sealCreateRow({ unitId: G(), attemptId: G() }, defRow.id));
  const refused = (key, name, fn) => {
    let hd;
    step(`prepare ${key}`, () => { hd = prepare(key === 'contoso_rule2' ? ruleUnit(key) : envUnit(key)); return hd; });
    step(name, () => fn(hd, rowsOf(hd)));
    step(`${name}: handle after`, () => S.isLiveCreateHandle(hd));
  };
  refused('contoso_B', 'verify before seal', (hd, rows) => S.markCreateRowVerified(hd, rows[0].id));
  refused('contoso_C', 'seal unknown row', (hd) => S.sealCreateRow(hd, SHA('9').slice(0, 36)));
  refused('contoso_D', 'seal again', (hd, rows) => { S.sealCreateRow(hd, rows[0].id); return S.sealCreateRow(hd, rows[0].id); });
  refused('contoso_E', 'complete too early', (hd) => S.completeCreateUnit(hd));
  refused('contoso_F', 'publication on a unit without one', (hd) => S.sealNewRulePublication(hd));
  refused('contoso_rule2', 'acknowledge before seal', (hd) => S.markNewRulePublicationAcknowledged(hd));
  step('same root again', () => prepare(envUnit('contoso_B')));
  step('other context', () => prepare(apiUnit('contoso_Api'), OTHER));
  step('discover', () => S.discoverConfigurationCreateState(dir, kt));
  step('clearable with a unit', () => S.assertConfigurationCreateWorkspaceClearable(dir, kt));

  // A rule unit with its publication.
  use('rule');
  let rule;
  step('prepare rule', () => { rule = prepare(ruleUnit('contoso_rule')); return rule; });
  for (const r of rowsOf(rule)) {
    step(`seal ${r.key}`, () => S.sealCreateRow(rule, r.id));
    step(`verify ${r.key}`, () => S.markCreateRowVerified(rule, r.id));
  }
  step('seal publication', () => S.sealNewRulePublication(rule));
  step('acknowledge publication', () => S.markNewRulePublicationAcknowledged(rule));
  step('complete rule', () => S.completeCreateUnit(rule));
  step('clearable empty', () => S.assertConfigurationCreateWorkspaceClearable(dir, kt));

  // Transactions: nothing changed, an asynchronous change, an illegal one, and a write that fails at its rename (the partial failure).
  use('transaction');
  step('prepare api', () => prepare(apiUnit('contoso_Api')));
  step('transaction unchanged', () => S.withCreateStateTransaction(dir, kt, () => undefined));
  step('transaction async', () => S.withCreateStateTransaction(dir, kt, () => Promise.resolve(null)));
  step('transaction illegal', () => S.withCreateStateTransaction(dir, kt, (d) => ({ ...d, schema: 2 })));
  step('transaction write fails', () => host.failNextWrite(() => S.withCreateStateTransaction(dir, { ...kt, dispatched: true }, (d) => d)));
  step('transaction after the failure', () => S.withCreateStateTransaction(dir, kt, (d) => d));

  // Offers: defer, accept-current with and without the private acknowledgment, cancel-unsent, stale and wrong tokens.
  use('offers');
  step('prepare env', () => prepare(envUnit('contoso_Secret')));
  step('prepare api', () => prepare(apiUnit('contoso_Api')));
  const [secret, api] = state().units;
  const rev = () => state().revision;
  step('offer refused mode', () => S.prepareResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: secret.unitId, mode: 'drop', expectedRevision: rev() }));
  step('offer refused hash', () => S.prepareResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: secret.unitId, mode: 'accept-current', expectedRevision: rev() }));
  step('offer stale revision', () => S.prepareResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: secret.unitId, mode: 'defer', expectedRevision: 0 }));
  step('offer other context', () => S.prepareResolutionOffer(dir, { kindTable: KIND_TABLE, context: OTHER, unitId: secret.unitId, mode: 'defer', expectedRevision: rev() }));
  let accept;
  step('offer accept-current', () => { accept = S.prepareResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: secret.unitId, mode: 'accept-current', observedPublicSha256: SHA('1'), expectedRevision: rev() }); return accept; });
  const savedOffer = () => state().units.find((u) => u.unitId === secret.unitId).offer;
  step('token matches', () => [S.offerTokenMatches(savedOffer(), rev(), accept.token), S.offerTokenMatches(savedOffer(), rev() + 1, accept.token), S.offerTokenMatches(savedOffer(), rev(), `${rev()}.${SHA('0')}`), S.offerTokenMatches(savedOffer(), rev(), 'x')]);
  step('resolve wrong mode', () => S.resolveResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: secret.unitId, mode: 'defer', token: accept.token }));
  step('offer again', () => { accept = S.prepareResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: secret.unitId, mode: 'accept-current', observedPublicSha256: SHA('1'), expectedRevision: rev() }); return accept; });
  step('resolve other observation', () => S.resolveResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: secret.unitId, mode: 'accept-current', token: accept.token, observedPublicSha256: SHA('2') }));
  step('offer third', () => { accept = S.prepareResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: secret.unitId, mode: 'accept-current', observedPublicSha256: SHA('1'), expectedRevision: rev() }); return accept; });
  step('resolve without private review', () => S.resolveResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: secret.unitId, mode: 'accept-current', token: accept.token, observedPublicSha256: SHA('1') }));
  step('resolve with private review', () => S.resolveResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: secret.unitId, mode: 'accept-current', token: accept.token, observedPublicSha256: SHA('1'), acceptCurrentPrivateState: true }));
  step('resolve used token', () => S.resolveResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: secret.unitId, mode: 'accept-current', token: accept.token, observedPublicSha256: SHA('1'), acceptCurrentPrivateState: true }));
  let defer;
  step('offer defer', () => { defer = S.prepareResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: api.unitId, mode: 'defer', expectedRevision: rev() }); return defer; });
  step('resolve defer', () => S.resolveResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: api.unitId, mode: 'defer', token: defer.token }));
  step('offer defer deferred', () => S.prepareResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: api.unitId, mode: 'defer', expectedRevision: rev() }));
  let cancel;
  step('offer cancel', () => { cancel = S.prepareResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: api.unitId, mode: 'cancel-unsent', expectedRevision: rev() }); return cancel; });
  step('resolve cancel', () => S.resolveResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: api.unitId, mode: 'cancel-unsent', token: cancel.token }));
  step('prepare and seal', () => { const hh = prepare(apiUnit('contoso_Sent')); S.sealCreateRow(hh, state().units[0].rows[0].id); return hh; });
  step('offer cancel dispatched', () => S.prepareResolutionOffer(dir, { kindTable: KIND_TABLE, context: CONTEXT, unitId: state().units[0].unitId, mode: 'cancel-unsent', expectedRevision: rev() }));

  // An unreadable receipt: discovery, the guards, and its quarantine with the default snapshot invalidation.
  use('unreadable');
  host.write(dir, 'configuration-create-state.v1.json', '{"schema":1');
  host.write(dir, 'configuration-create-state.stray', 'x');
  step('discover unreadable', () => S.discoverConfigurationCreateState(dir, kt));
  step('read unreadable', () => state());
  step('prepare over unreadable', () => prepare(apiUnit('contoso_Api')));
  step('clearable unreadable', () => S.assertConfigurationCreateWorkspaceClearable(dir, kt));
  step('quarantine without acknowledgment', () => S.quarantineUnreadableReceipt(dir, { kindTable: KIND_TABLE }));
  step('quarantine bad id', () => S.quarantineUnreadableReceipt(dir, { kindTable: KIND_TABLE, acknowledgeUnknownDispatch: true, quarantineId: 'nope' }));
  step('quarantine', () => S.quarantineUnreadableReceipt(dir, { kindTable: KIND_TABLE, acknowledgeUnknownDispatch: true }));
  step('quarantines', () => S.discoverConfigurationQuarantines(dir));
  const qid = S.discoverConfigurationQuarantines(dir).quarantines[0].quarantineId;
  step('quarantine continued', () => S.quarantineUnreadableReceipt(dir, { kindTable: KIND_TABLE, acknowledgeUnknownDispatch: true, quarantineId: qid.toUpperCase(), invalidate: () => ({ ok: true }) }));
  step('quarantine unknown id', () => S.quarantineUnreadableReceipt(dir, { kindTable: KIND_TABLE, acknowledgeUnknownDispatch: true, quarantineId: G() }));
  step('clearable quarantined', () => S.assertConfigurationCreateWorkspaceClearable(dir, kt));

  // The resume of an interrupted quarantine (the marker says archiving, the original is still there), a failed invalidation, a
  // readable receipt, and an orphan archive whose marker is restored.
  use('interrupted');
  const iid = G();
  host.write(dir, 'configuration-create-state.v1.json', 'not json');
  host.write(dir, `configuration-create-state.quarantine.${iid}.json`, `${JSON.stringify({ schema: 1, quarantineId: iid, state: 'archiving', dispatch: 'unknown', scope: 'workspace-configuration', archive: `configuration-create-state.unreadable.${iid}.bin` }, null, 2)}\n`);
  step('discover interrupted', () => S.discoverConfigurationCreateState(dir, kt));
  step('quarantine while archiving', () => S.quarantineUnreadableReceipt(dir, { kindTable: KIND_TABLE, acknowledgeUnknownDispatch: true, invalidate: () => ({ ok: true }) }));
  step('invalidation fails', () => S.quarantineUnreadableReceipt(dir, { kindTable: KIND_TABLE, acknowledgeUnknownDispatch: true, quarantineId: iid, invalidate: () => ({ ok: false }) }));
  step('resume', () => S.quarantineUnreadableReceipt(dir, { kindTable: KIND_TABLE, acknowledgeUnknownDispatch: true, quarantineId: iid, invalidate: () => ({ ok: true }) }));
  const oid = G();
  host.write(dir, `configuration-create-state.unreadable.${oid}.bin`, 'old bytes');
  step('orphan archive', () => S.discoverConfigurationCreateState(dir, kt));
  step('restore marker', () => S.quarantineUnreadableReceipt(dir, { kindTable: KIND_TABLE, acknowledgeUnknownDispatch: true, quarantineId: oid, invalidate: () => ({ ok: true }) }));
  step('prepare beside quarantines', () => prepare(apiUnit('contoso_Api')));
  step('quarantine readable', () => S.quarantineUnreadableReceipt(dir, { kindTable: KIND_TABLE, acknowledgeUnknownDispatch: true, invalidate: () => ({ ok: true }) }));
  step('discover with all', () => S.discoverConfigurationCreateState(dir, kt));

  return out;
}

module.exports = { KIND_TABLE, entropySequence, createStateVectors };
