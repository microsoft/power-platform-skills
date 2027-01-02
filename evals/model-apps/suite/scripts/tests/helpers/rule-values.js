'use strict';
// A spec with a column of every kind, and a build of its business rules through the real engine, the real vendored SDK and an in-memory
// workflow table (workflow-wire.js). Shared by the files that test the values of business rules.
const assert = require('node:assert/strict');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { validateAppSpec } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createDeferredWorkflowGate } = require('../../../../../../plugins/model-apps/scripts/host/deferred-workflow-gate.js');
const { createWorkflowWire, ORIGIN } = require('./workflow-wire.js');
const { sdkOver, clientOver } = require('./managed-wire.js');
const { BUNDLED_SDK } = require('../../../../../../plugins/model-apps/engine/contract/rule-settlement.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { readVerifyManifest } = require('../../../../../../plugins/model-apps/scripts/host/declared-form-io.js');
const { readerFor, isolatedReaderFor } = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { makeTempDir } = require('./temp-dirs.js');

const COLUMNS = [
  { schemaName: 'new_Count', displayName: 'Count', type: 'Integer' },
  { schemaName: 'new_rate', displayName: 'Rate', type: 'Decimal' },
  { schemaName: 'new_ratio', displayName: 'Ratio', type: 'Double' },
  { schemaName: 'new_price', displayName: 'Price', type: 'Money' },
  { schemaName: 'new_done', displayName: 'Done', type: 'Boolean' },
  { schemaName: 'new_status', displayName: 'Status', type: 'Choice', options: ['New', 'Closed'] },
  { schemaName: 'new_due', displayName: 'Due', type: 'DateTime' },
  { schemaName: 'new_owner', displayName: 'Owner', type: 'Text' },
  { schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' },
];
function specWith(rules, { columns = COLUMNS, entity = {}, ...rest } = {}) {
  return {
    solution: { uniqueName: 'BR', displayName: 'BR', publisherPrefix: 'new' },
    app: { name: 'BR App', uniqueName: 'new_brapp', description: '' },
    minimumPluginVersion: '2.21.0',
    entities: [{
      schemaName: 'new_ticket', displayName: 'Ticket', pluralName: 'Tickets',
      primaryAttribute: { schemaName: 'new_subject', displayName: 'Subject' }, columns, ...entity,
    }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
    businessRules: rules,
    ...rest,
  };
}
const when = (field, value, more = {}) => ({ field, operator: 'Equals', value, ...more });
const ruleOf = (condition, more = {}) => ({ entity: 'new_ticket', name: 'A rule', conditions: [condition], actions: [{ type: 'SetVisibility', field: 'new_notes', visible: false }], ...more });
// The same rule as a declared one: a key on every node, and the switch.
const declared = (rule) => ({
  ...rule, reconcile: 'declared',
  conditions: rule.conditions.map((c, i) => ({ key: `c${i}`, ...c })), actions: rule.actions.map((a, i) => ({ key: `a${i}`, ...a })),
});
const PATHS = [['an undeclared rule', (r) => r], ['a declared rule', declared]];

// The build's own read of column types. The SDK's push makes one of its own (it asks for the display names too), as it always did.
const ownRead = (e) => /\/Attributes$/.test(e.path) && !/DisplayName/.test(e.query || '');
// The environment has the columns the spec says, unless the test gives it others.
const PLATFORM = { Text: 'String', Memo: 'Memo', Choice: 'Picklist' };
const columnsOf = (spec) => Object.fromEntries(spec.entities.flatMap((e) => [[e.primaryAttribute.schemaName, 'String'], ...e.columns.map((c) => [c.schemaName, PLATFORM[c.type] || c.type])]).concat((spec.relationships || []).map((r) => [r.lookup.schemaName, 'Lookup'])).filter(([, type]) => type).map(([name, type]) => [name.toLowerCase(), type]));
const dateKindsOf = (spec) => Object.fromEntries(spec.entities.flatMap((e) => e.columns || []).filter((c) => c.dateTimeBehavior).map((c) => [c.schemaName.toLowerCase(), c.dateTimeBehavior]));
async function build(spec, { wire = createWorkflowWire(), dir = makeTempDir('rule-values-'), sdkDir, deployed, dateKinds, ...opts } = {}) {
  Object.assign(wire, { columns: { ...columnsOf(spec), ...deployed }, dateKinds: { ...dateKindsOf(spec), ...dateKinds } });
  const barrier = createPublicationBarrier();
  const sendObserver = createAttemptSendObserver();
  const workflowEffectGate = createDeferredWorkflowGate();
  const { sdk } = await sdkOver(wire, { barrier, observer: sendObserver, workflowEffectGate, workspaceDir: sdkDir });
  const mark = wire.log.length;
  const warnings = [];
  let err;
  let out;
  try {
    out = await runSdkBuild(spec, { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: (w) => warnings.push(String(w)), phases: ['business-rules'], publicationBarrier: barrier, sendObserver, workflowEffectGate, ...opts });
  } catch (e) { err = e; }
  const log = wire.log.slice(mark);
  const creates = log.filter((c) => /CreateProcessWithWfomJson/.test(c.path));
  return { err, out, warnings, log, creates, reads: log.filter((c) => c.method === 'GET' && ownRead(c)), wire, dir };
}
const textOf = (err) => { const all = []; for (let e = err; e && all.length < 8; e = e.cause) all.push(e.message); return all.join('\n'); };
// Every comparison a create's content makes, in order: the column, and the value as [type, text].
//   { "__class": "BinaryExpression:#…", "left": { "attributeName": "new_count", … }, "right": [{ "primitiveValue": "5", "type": "5" }] }
function comparisons(create) {
  const found = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.left && n.left.attributeName && Array.isArray(n.right) && n.right[0]) found.push([n.left.attributeName, n.right[0].type, String(n.right[0].primitiveValue)]);
    Object.values(n).forEach(walk);
  };
  walk(JSON.parse(create.body.WfomJson));
  return found;
}
// Every value its actions write, in order: the column, and the value as [type, text].
//   { "specification": { "propertyName": "new_rate", "propertyValueExpr": { "primitiveValue": "12.5", "type": "14" } } }
function writtenValues(wfom) {
  const found = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.propertyName && n.propertyValueExpr) found.push([n.propertyName, n.propertyValueExpr.type, String(n.propertyValueExpr.primitiveValue)]);
    Object.values(n).forEach(walk);
  };
  walk(JSON.parse(wfom));
  return found;
}
const sentBy = async (spec, opts) => {
  const b = await build(spec, opts);
  assert.equal(b.err, undefined, textOf(b.err));
  assert.equal(b.creates.length, 1);
  return { ...b, sent: comparisons(b.creates[0]) };
};
const notesOf = (rule, more) => {
  const v = validateAppSpec(specWith([rule], more), { profile: 'plan' });
  assert.deepEqual(v.errors, []);
  return v.warnings.filter((w) => w.startsWith("business rule 'A rule'"));
};

const WRITES = (b) => b.log.filter((c) => c.method !== 'GET' && /^workflows/i.test(c.path)).map((c) => [c.method, c.body]);
const green = async (spec, opts) => { const b = await build(spec, opts); assert.equal(b.err, undefined, textOf(b.err)); return b; };
const ruleWarnings = (b) => b.warnings.filter((w) => /business rule/.test(w));
// As with a bundle that keeps the type of an action's value: what an earlier version of this plugin did too, since it created such rules.
const SHIPPED = BUNDLED_SDK.typesActionValues;
const asIfTyped = async (fn) => { BUNDLED_SDK.typesActionValues = true; try { return await fn(); } finally { BUNDLED_SDK.typesActionValues = SHIPPED; } };
const setTo = (field, value, type = 'SetFieldValue') => ruleOf(when('new_owner', 'x'), { actions: [{ type, field, value }] });
// The rule as an earlier version made it, running: every value written as text. This version writes exactly that over columns of text.
const madeBefore = (rule, opts) => green(specWith([rule], { columns: COLUMNS.map((c) => (/Count|rate|price/.test(c.schemaName) ? { ...c, type: 'Text' } : c)) }), opts);

// verify of the rules alone, through the command line's own reader: what it says, and the requests it makes for a rule.
// `rowsOf` changes what the column reader answers; its rows are the SDK's (findColumns), which says 'Unknown' of a column the server gave no type.
async function verifyOver(wire, spec, { dir, insideBuild, environmentSkipped, deployed, rowsOf = (rows) => rows } = {}) {
  const { sdk } = await sdkOver(wire);
  const cli = readerFor(sdk, 'new_brapp', { isolatedReader: isolatedReaderFor(ORIGIN, { httpClient: clientOver(wire) }) });
  const read = { findTable: async () => ({ logicalName: 'new_ticket' }), findColumns: async () => rowsOf(Object.entries({ ...columnsOf(spec), ...deployed }).map(([logicalName, attributeType]) => ({ logicalName, attributeType }))), queryRecords: cli.queryRecords, sitemapXml: async () => '', declaredRule: cli.declaredRule, ruleValues: cli.ruleValues, choiceAttributes: cli.choiceAttributes };
  const mark = wire.log.length;
  const managedManifest = dir && readVerifyManifest({ workspaceDir: dir, environment: ORIGIN, appUniqueName: 'new_brapp', solutionUniqueName: 'BR' });
  const v = await verifySpec(spec, read, { managedManifest, insideBuild, environmentSkipped });
  const of = (c) => c.kind === 'business-rule' || c.kind === 'managed-rule';
  return { checks: v.checks.filter(of), unverified: (v.unverified || []).filter((u) => /rule/.test(u)), log: wire.log.slice(mark), reads: wire.log.slice(mark).filter((c) => /RetrieveProcessWithWfomJson/.test(c.path)).length, rule: wire.log.slice(mark).filter((c) => /^workflows/i.test(c.path)).length };
}

module.exports = { green, WRITES, ruleWarnings, SHIPPED, asIfTyped, setTo, madeBefore, verifyOver, columnsOf, dateKindsOf, COLUMNS, specWith, when, ruleOf, declared, PATHS, ownRead, build, textOf, comparisons, writtenValues, sentBy, notesOf };
