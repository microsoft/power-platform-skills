'use strict';
// app.teardown.plan on a hosted engine: the complete list of what removing one app would remove NOW, what it keeps and why, and a digest a person's
// approval can be bound to. The command line's preview (app-teardown-plan.js) lists the steps of a spec and lets the platform refuse what is
// still in use when they run; a hosted engine runs this file under the same id instead (catalog/app.teardown.plan.json `hostedModule`), so the
// command line's operation, its description and what it loads stay as they were.
//
// A NATIVE operation, handed one view, a read session: no page-ownership record, delete, publish or write. Everything is read once
// (teardown/inventory-discover.js), decided once (teardown/inventory.js), and both the answer and the digest are made from that one decision.
// Generative pages, command buttons and row summaries are not removed by it yet; an app that has one is 'undecided'.
//
// Statuses: 'ready', with the digest; 'nothing', none of it is there; 'undecided', something was not read whole, is ambiguous or is of a kind this
// preview does not remove yet - then there is no digest, so nothing to approve; 'not-ours', the spec's solution is not the one the host named, so
// all of it stays. What the digest covers is in `approvalOf`: a host binds its own receipt to it, and previews again before it removes anything.

const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { canonicalJson, normalizeGuid } = lazyFunctions(() => require('../contract/canonical.js'));
const { sha256Hex } = lazyFunctions(() => require('../support/sha256.js'));
const { migrateAppSpec, validateAppSpec } = lazyFunctions(() => require('../contract/app-spec.js'));
const { configurationTeardownNotes } = lazyFunctions(() => require('../contract/configuration-artifacts.js'));
const { fieldSecurityTeardownNotes } = lazyFunctions(() => require('../contract/field-security-notes.js'));
const { planTeardown } = lazyFunctions(() => require('../teardown/plan.js'));
const { discoverInventory } = lazyFunctions(() => require('../teardown/inventory-discover.js'));
const { kindOf, nameOf, tableOf } = lazyFunctions(() => require('../teardown/inventory.js'));
const coverage = lazyFunctions(() => ({ covers: () => require('../teardown/inventory-coverage.js').TABLE_ANSWER_COVERS }));

const DIGEST_VERSION = 1;
const KINDS = Object.freeze(['app', 'pages', 'dashboard', 'buttons', 'business-rule', 'process-flow', 'form', 'role', 'chart', 'view', 'default-views', 'relationship', 'row-summary', 'visualization', 'table', 'web-resource', 'global-choice', 'solution']);
const OUTCOMES = Object.freeze({ remove: 'removed', goes: 'removed-with-table', absent: 'absent', keep: 'kept', undecided: 'undecided' });
const REASONS = Object.freeze([
  // kept
  'other-solution', 'solution-missing', 'built-in-solution', 'managed', 'existing', 'not-custom', 'other-publisher', 'not-in-solution', 'part-of-table',
  'used-by-app', 'needed-by', 'has-own-process', 'holds-kept', 'table-stays', 'last-main-form', 'still-holds', 'no-marker', 'created-by-other', 'modified-by-other',
  // undecided: a read, then what the reads say, then what this preview does not remove yet
  'forbidden', 'failed', 'partial', 'limit', 'app-use-unread', 'dependents-unread', 'version-unread', 'ownership-unread', 'backing-table-unread',
  'ambiguous', 'other-item', 'two-sitemaps', 'navigation-unreadable', 'needed-by-undecided', 'table-undecided', 'holds-undecided',
  'contents-unproven', 'pages', 'buttons', 'row-summary',
]);
const CONTENTS = Object.freeze(['rows', 'columns', 'keys', 'relationships', 'forms', 'views', 'charts']);

// The answer for one item. What goes with a table and the spec does not name is listed by name: a view of another maker's is removed too.
function describe(item, { facts, named }) {
  const apps = [...item.usedBy].map((layer) => facts.layerNames.get(layer));
  const byId = new Map(apps.filter(Boolean).map((app) => [app.id, app]));
  const beside = item.things.filter((thing) => thing.child && !named.has(thing.id)).map(({ id, child }) => ({ kind: child.kind, id, ...(typeof child.name === 'string' ? { name: child.name } : {}) }));
  const removed = item.state === 'remove';
  return {
    kind: item.kind,
    name: item.name,
    ...(item.table ? { table: item.table } : {}),
    ...(item.id ? { id: item.id } : {}),
    outcome: OUTCOMES[item.state],
    ...(item.reason ? { reason: item.reason } : {}),
    ...(removed ? { effects: item.effects.map(({ action, kind, id }) => ({ action, kind, id })) } : {}),
    ...(removed && item.kind === 'table' ? { includes: [...CONTENTS], beside } : {}),
    ...(byId.size ? { usedBy: [...byId.values()].map(({ id, name }) => ({ id, ...(name === undefined ? {} : { name }) })) } : {}),
    ...(apps.includes(undefined) ? { usedByUnnamed: apps.filter((app) => app === undefined).length } : {}),
    ...(item.neededBy.size ? { neededBy: [...item.neededBy.values()] } : {}),
  };
}

// What the digest covers. Sets are sorted, so that the order the service answers in changes nothing; effects keep theirs.
function approvalOf({ op, spec, facts, decided, environment, version, solutionId }) {
  const item = (one) => ({ kind: one.kind, name: one.name, table: one.table, id: one.id, outcome: OUTCOMES[one.state], reason: one.reason || undefined, version: one.version || undefined, also: [...one.also].sort(), ends: one.ends, evidence: decided.evidenceOf(one) });
  const manifest = {
    digest: DIGEST_VERSION,
    operation: op,
    engine: version,
    environment,
    spec: sha256Hex(canonicalJson(spec)),
    app: { uniqueName: appUniqueName(spec), layers: decided.layers },
    solution: solutionId,
    navigation: [facts.sitemaps.saved, facts.sitemaps.published].map((read) => read.rows.map((row) => [row.sitemapid.toLowerCase(), sha256Hex(String(row.sitemapxml))]).sort()),
    effects: decided.items.filter((one) => one.state === 'remove').flatMap((one) => one.effects),
    items: decided.items.map(item).map(canonicalJson).sort(),
    other: decided.other,
  };
  return sha256Hex(canonicalJson(manifest));
}

module.exports = {
  id: 'app.teardown.plan',
  summary: 'Preview a teardown: list what removing an App Spec\'s app would remove and what it keeps, with reasons, and a digest to approve. Reads only.',
  mutates: false,
  native: true,
  views: ['session.read'],
  capabilities: [],
  conditionalCapabilities: [],
  // The App Spec contract's URL rules need the host's parser, and validation the running plugin's version (services.js).
  services: ['url', 'facts'],
  conditionalServices: [],
  uses: ['warn', 'failure'],
  features: 'spec',
  input: {
    type: 'object',
    required: ['spec', 'solutionId'],
    properties: {
      spec: { type: 'object', description: 'the App Spec of the app' },
      solutionId: { type: 'string', description: 'the id of the solution the app was built in, from the host\'s own record of it' },
    },
  },
  async run({ input, ports, facts, warn, failure, CODES, copy }) {
    const spec = migrateAppSpec(input.spec);
    const validation = validateAppSpec(spec, { profile: 'structural' }, facts);
    if (!validation.ok) return failure(CODES.SPEC_INVALID, 'the App Spec is not valid for a teardown', { details: { errors: validation.errors } });
    const wrong = (field, message) => failure(CODES.INVALID_INPUT, message, { details: { field }, safe: { findings: [{ code: 'invalid', path: [field] }] } });
    if (!spec.app || !spec.solution) return wrong('spec', 'the App Spec names no app or no solution, so there is nothing to preview');
    const solutionId = normalizeGuid(input.solutionId);
    if (solutionId === '') return wrong('solutionId', 'solutionId is not an id');
    for (const note of [...configurationTeardownNotes(spec), ...fieldSecurityTeardownNotes(spec)]) warn(note);

    const app = appUniqueName(spec);
    const plan = planTeardown(spec);
    const nothing = (message) => failure(CODES.OPERATION_FAILED, message, { outcome: 'nothing' });
    const outcome = await ports.session.read(async (sessions, themes, bindApp, origin) => {
      if (!bindApp({ uniqueName: app })) return { other: nothing(`app '${app}' is not the app the host opened this preview for, so nothing was read`) };
      return { origin, ...(await discoverInventory(plan, spec, sessions.app.dataverse, { solutionId, covers: coverage.covers() })) };
    });
    for (const owner of outcome.retained) owner.release();
    if (outcome.status !== 'ok' || outcome.leaks.length || outcome.retained.length || outcome.quarantined.length) {
      if (outcome.status === 'failed' && outcome.error) throw outcome.error;
      return nothing(outcome.status !== 'ok' ? `the read session ended ${outcome.status}` : 'the read session did not close clean, so the preview is not answered');
    }
    const { other, refusal, facts: read, decided, origin } = outcome.value;
    if (other) return other;
    if (refusal) {
      const state = refusal.status === 'undecided' ? OUTCOMES.undecided : OUTCOMES.keep;
      return copy.owned({ status: refusal.status, items: plan.map((step) => ({ kind: kindOf(step), name: nameOf(step), ...(tableOf(step) ? { table: tableOf(step) } : {}), outcome: state, reason: refusal.why })), other: [] });
    }
    const named = new Set(decided.items.map((item) => item.id).filter(Boolean));
    const states = new Set(decided.items.map((item) => item.state));
    const status = states.has('undecided') ? 'undecided' : states.has('remove') ? 'ready' : 'nothing';
    const digest = status === 'ready' ? approvalOf({ op: 'app.teardown.plan', spec, facts: read, decided, environment: origin, version: facts.pluginVersion, solutionId }) : null;
    return copy.owned({
      status,
      items: decided.items.map((item) => describe(item, { facts: read, named })),
      other: decided.other,
      ...(digest ? { approval: { digest, environment: origin, app, solution: spec.solution.uniqueName, solutionId } } : {}),
    });
  },
  // The answer (result-schema.js). The names are the spec's own, except those of `beside` and `usedBy`, which are the environment's, as the ids are: the
  // caller asked what is there. A failed read is a reason of the closed list, never its text.
  result: R.object({
    status: R.engine(['ready', 'nothing', 'undecided', 'not-ours']),
    items: R.list(R.object({
      kind: R.engine(KINDS),
      name: R.authored,
      table: R.authored,
      id: R.requested,
      outcome: R.engine(Object.values(OUTCOMES)),
      reason: R.engine(REASONS),
      effects: R.list(R.object({ action: R.engine(['deactivate', 'activate', 'make-default', 'delete']), kind: R.engine(['app', 'sitemap', 'dashboard', 'workflow', 'form', 'role', 'chart', 'view', 'relationship', 'table', 'web-resource', 'global-choice', 'solution']), id: R.requested })),
      includes: R.list(R.engine(CONTENTS)),
      beside: R.list(R.object({ kind: R.engine(['form', 'view', 'chart']), id: R.requested, name: R.requested })),
      usedBy: R.list(R.object({ id: R.requested, name: R.requested })),
      usedByUnnamed: R.count,
      neededBy: R.list(R.object({ type: R.count, id: R.requested })),
    })),
    other: R.list(R.object({ type: R.count, id: R.requested })),
    approval: R.object({ digest: R.requested, environment: R.requested, app: R.authored, solution: R.authored, solutionId: R.requested }),
  }),
};
