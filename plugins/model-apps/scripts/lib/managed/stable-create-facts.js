'use strict';
// The pure facts of the build's stable creates (lib/creates-stable-build.js): the kinds this release routes through the composite
// create port, the proof schema a view or chart group is committed under, the planner family of each kind, the catalog intents of a
// spec's declared views and charts, and the upper bound on the bytes one view or chart change may add to the binding store. Every
// one is a function of its arguments alone (no host API: the bound counts UTF-8 bytes as engine/support/utf8.js does, a lone
// surrogate as the three bytes of U+FFFD, as Buffer.byteLength counts it), so the build's creates on every host read one definition.

const { utf8ByteLength } = require('../../../engine/support/utf8.js');
const viewReconcile = require('../../../engine/managed/view-reconcile.js');
const chartReconcile = require('../../../engine/managed/chart-reconcile.js');

const SHIPPED_KINDS = Object.freeze(['view', 'chart']);
// The proof schema a view or chart group is committed under: the read-back projection (reconcile-common.js projectionBaseline).
const PROOF_SCHEMA = Object.freeze({ view: 'view-v1', chart: 'chart-v1' });

// How many bytes the commit of one view or chart change may add to the binding store (prepareAttempt `completionBytes`), as an
// upper bound the store reserves before the send. The store's default reservation is a fixed size, but the committed group
// repeats strings the spec controls — the key (a view's explicit `key`, or `<table>/<name>`) is written in the group, its
// root and its record — so a long key could outgrow it and take bytes other attempts hold. The bound is the group serialised
// the way the store writes it (indented JSON, every string escaped as JSON escapes it), with the real key, table and app name
// and every hash and id at full length, its lines indented to a depth deeper than the store nests a group, then doubled for
// the attempt bookkeeping written beside it, plus the store's own base reservation.
const COMPLETION_NESTING = 8;
function completionBytesFor(kind, key, table, appUniqueName, parts) {
  const { COMPLETION_BASE_BYTES } = require('../../../engine/managed/binding-facts.js');
  const hex = '0'.repeat(64);
  const guid = '00000000-0000-0000-0000-000000000000';
  const group = {
    family: kind, key, generation: guid, previousGeneration: guid, root: { kind, key, id: guid }, proofSchema: PROOF_SCHEMA[kind],
    records: [{ formatVersion: 1, appUniqueName: String(appUniqueName || ''), environmentFingerprint: hex, kind, key, id: guid, origin: 'adopted', intentSha256: hex, partsSha256: Object.fromEntries(parts.map((p) => [p, hex])) }],
    proof: { savedSha256: hex, semanticSha256: hex, preservationSha256: hex, expectedChildrenSha256: hex },
    consumerState: { baseline: { intentSha256: hex } },
    publication: { scope: { type: 'table', table: String(table || '') }, state: 'not-needed', desiredSha256: hex, dispatchToken: guid, carriedFrom: guid },
  };
  const text = JSON.stringify(group, null, 2);
  return COMPLETION_BASE_BYTES + 2 * (utf8ByteLength(text) + text.split('\n').length * 2 * COMPLETION_NESTING);
}
// Per family: the planner module, the plan's id field, the Web API collection and id column of the row, and the live projection
// of a row that does not exist yet (what a create's expectation is laid over: no columns, links or sort, an empty description).
const FAMILY = Object.freeze({
  view: { mod: viewReconcile, idOf: (p) => p.viewId, collection: 'savedqueries', idField: 'savedqueryid', emptyLive: () => viewReconcile.liveFull({}) },
  chart: { mod: chartReconcile, idOf: (p) => p.chartId, collection: 'savedqueryvisualizations', idField: 'savedqueryvisualizationid', emptyLive: () => ({ description: '', title: '' }) },
});

const lc = (s) => String(s == null ? '' : s).toLowerCase();
const nonempty = (s) => typeof s === 'string' && s.trim().length > 0;

/**
 * The catalog intents of a spec's declared views and charts (creates-catalog.js shape). An entry without a table or a name is left
 * out: it does not compile, and the planner refuses it before any create.
 */
function stableIntents(spec) {
  const solution = spec && spec.solution && spec.solution.uniqueName;
  const intents = [];
  for (const v of (spec && spec.views) || []) {
    const intent = viewIntentOf(spec, v);
    if (intent) intents.push(intent);
  }
  for (const c of (spec && spec.charts) || []) {
    if (!chartReconcile.isDeclaredChart(c) || !nonempty(c.entity) || !nonempty(c.name)) continue;
    intents.push({ catalogKind: 'chart', key: chartReconcile.declaredChartKey(c), scope: { kind: 'table', solution, table: lc(c.entity) }, declaration: { name: c.name.trim() } });
  }
  return intents;
}

// The catalog intent of one declared view, or null for a view that is not declared or does not compile. The one construction the
// build's catalog (stableIntents) and verification's per-view identity (stableViewIdentityFor) share.
function viewIntentOf(spec, v) {
  if (!viewReconcile.isDeclaredView(v) || !nonempty(v.entity) || !nonempty(v.name)) return null;
  const solution = spec && spec.solution && spec.solution.uniqueName;
  const key = viewReconcile.declaredViewKey(v);
  const declaration = typeof v.key === 'string' && v.key ? { queryType: 0, key: v.key } : { queryType: 0, name: v.name };
  return { catalogKind: 'view', key, scope: { kind: 'table', solution, table: lc(v.entity) }, declaration };
}

const isNotFound = (err) => !!err && (err.statusCode === 404 || err.status === 404);
// The Dataverse "object does not exist" code in an OData error body (an object, or its JSON text); some surfaces capitalize
// the envelope as "Error".
const notFoundCode = (body) => {
  let b = body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { return false; } }
  const e = b && (b.error || b.Error);
  return !!e && typeof e.code === 'string' && e.code.toLowerCase() === '0x80040217';
};
const committedRecord = (committed, kind, key) => (committed ? committed.records.find((r) => r.kind === kind && r.key === key) || null : null);

function tableOf(intents, kind, key) {
  const i = intents.find((x) => x.catalogKind === kind && x.key === key);
  return i ? i.scope.table : '';
}

module.exports = {
  SHIPPED_KINDS, PROOF_SCHEMA, FAMILY, completionBytesFor, stableIntents, viewIntentOf, isNotFound, notFoundCode, committedRecord, tableOf,
};
