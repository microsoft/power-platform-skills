'use strict';
// app.teardown.plan on a hosted engine: the complete list of what removing one app would remove NOW, what it keeps and why, and a digest a person's
// approval can be bound to. The command line's preview (app-teardown-plan.js) lists the steps of a spec and lets the platform refuse what is
// still in use when they run; a hosted engine runs this file under the same id instead (catalog/app.teardown.plan.json `hostedModule`), so the
// command line's operation, its description and what it loads stay as they were.
//
// A NATIVE operation, handed one view, a read session: no page-ownership record, delete, publish or write. Everything is read once
// (teardown/inventory-discover.js), decided once (teardown/inventory.js), and both the answer and the digest are made from that one decision.
// Generative pages, row summaries and process flows are not removed by it yet; an app that has one is 'undecided'. A table with a command button is kept.
//
// Statuses: 'ready', with the digest; 'nothing', none of it is there; 'undecided', something was not read whole (`unread` says which reads), is
// ambiguous, or is of a kind this preview does not remove yet - then there is no digest, so nothing to approve; 'not-ours', the app or its solution
// is not the one the host named, so all of it stays. There is no digest either for an answer with more entries than its one budget (withinBudget). What the digest covers is in `digestOf`: a host binds its own receipt to it, and previews again before it removes anything.

const { R, MAX_LIST } = require('../contract/result-schema.js');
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
const coverage = lazyFunctions(() => ({ proven: () => { const { TABLE_ANSWER_COVERS, provesOrigin } = require('../teardown/inventory-coverage.js'); return { covers: TABLE_ANSWER_COVERS, provesOrigin }; } }));

const DIGEST_VERSION = 1;
const KINDS = Object.freeze(['app', 'pages', 'dashboard', 'buttons', 'business-rule', 'process-flow', 'form', 'role', 'chart', 'view', 'default-views', 'relationship', 'row-summary', 'visualization', 'table', 'web-resource', 'global-choice', 'solution']);
const OUTCOMES = Object.freeze({ remove: 'removed', goes: 'removed-with-table', absent: 'absent', keep: 'kept', undecided: 'undecided' });
const REASONS = Object.freeze([
  // kept
  'other-solution', 'other-app', 'solution-missing', 'built-in-solution', 'managed', 'existing', 'not-custom', 'other-publisher', 'not-in-solution', 'part-of-table',
  'used-by-app', 'needed-by', 'in-other-solution', 'has-own-process', 'holds-kept', 'holds-button', 'table-stays', 'default-view', 'last-main-form', 'no-other-form', 'still-holds', 'no-marker', 'created-by-other', 'modified-by-other',
  // undecided: a read, then what the reads say, then what this preview does not remove yet
  'forbidden', 'failed', 'partial', 'limit', 'app-use-unread', 'dependents-unread', 'version-unread', 'ownership-unread',
  'ambiguous', 'other-item', 'pin-missing', 'two-sitemaps', 'navigation-unclear', 'navigation-unreadable', 'needed-by-undecided', 'table-undecided', 'holds-undecided',
  'contents-unproven', 'pages', 'row-summary', 'origin-unproven', 'rule-copy-unclear',
]);
const CONTENTS = Object.freeze(['rows', 'columns', 'keys', 'relationships', 'forms', 'views', 'charts']);
// What may use an N:N that goes, and no read tells of (teardown/inventory-coverage.js): another person's own views, charts and dashboards, and flows.
const UNTOLD = Object.freeze(['personal-view', 'personal-chart', 'personal-dashboard', 'flow']);
// The reads that may be missing, as transport/teardown-inventory-reads.js names them, and the answer itself.
const READS = Object.freeze([
  'solution', 'appSaved', 'appPublished', 'components', 'links', 'sitemapSaved', 'sitemapPublished', 'sitemapNamedSaved', 'sitemapNamedPublished', 'tables', 'inside', 'columns', 'workflows', 'holders', 'solutionNames', 'forms', 'views',
  'charts', 'buttons', 'summaries', 'models', 'relationships', 'linkTables', 'lookup', 'webResources', 'dashboards', 'pinned', 'choice', 'caller', 'rootUnit', 'roles', 'roleUse', 'usage', 'dependents', 'answer',
]);

// The answer for one item. What goes with a table and the spec does not name is listed by name (`beside`): a column, view or rule of another maker's is
// removed too, and a host shows it as a warning, with `includes`, which says that every row is. `releases`: the pending changes that a publish among the effects puts in force. The
// table that would go with a process flow is named (`backing`), and the other solutions that hold the flow (`alsoIn`). `untold`: what may use an N:N that
// goes, and would break, without a way to know. `releasesMore`, with every publish of a table: each other saved change of it goes live too, also other
// people's, and one of the table itself or a column cannot be listed. A host shows both on the card.
function describe(item, { facts, named }) {
  const apps = [...item.usedBy].sort().map((layer) => facts.layerNames.get(layer));
  const byId = new Map(apps.filter(Boolean).map((app) => [app.id, app]));
  const beside = item.things.filter((thing) => thing.child && !named.has(thing.id)).map(({ id, child }) => ({ kind: child.kind, id, name: child.name })).concat(item.columns || []);
  const removed = item.state === 'remove';
  return {
    kind: item.kind,
    name: item.name,
    ...(item.table ? { table: item.table } : {}),
    ...(item.id ? { id: item.id } : {}),
    outcome: OUTCOMES[item.state],
    ...(item.reason ? { reason: item.reason } : {}),
    ...(removed ? { effects: item.effects.map(({ action, kind, id }) => ({ action, kind, id })) } : {}),
    ...(item.backing ? { backing: { ...item.backing } } : {}),
    ...(item.alsoIn ? { alsoIn: [...item.alsoIn] } : {}),
    ...(removed && item.tables.length ? { includes: [...CONTENTS], beside } : {}),
    ...(removed && item.releases ? { releases: item.releases.map(({ kind, id, name }) => ({ kind, id, name })), releasesMore: true } : {}),
    ...(removed && item.untold ? { untold: [...UNTOLD] } : {}),
    ...(removed && item.changes ? { changes: [...item.changes] } : {}),
    ...(byId.size ? { usedBy: [...byId.values()] } : {}),
    ...(apps.includes(undefined) ? { usedByUnnamed: apps.filter((app) => app === undefined).length } : {}),
    ...(item.neededBy.size ? { neededBy: [...item.neededBy.values()].sort((a, b) => (a.id < b.id ? -1 : 1)) } : {}),
  };
}

// The reads that were not whole: each failure of a read once, with how many of its requests met it.
function unreadOf(gaps) {
  const said = new Map();
  for (const { read, why, limit } of gaps) {
    const key = [read, why, limit ? limit.kind : ''].join('|');
    const one = said.get(key) || { read, why, count: 0, ...(limit ? { limit: { ...limit } } : {}) };
    one.count += 1;
    if (limit) one.limit.observed = Math.max(one.limit.observed, limit.observed);
    said.set(key, one);
  }
  return [...said.values()];
}
// The answer within its one budget: all its lists together hold at most MAX_LIST entries, of whatever kind, so a caller is never handed a list cut in
// secret (result-schema.js assemble) nor an answer out of all proportion. Beyond it there is no approval, the lists end where the budget does, and
// every item is still there, since the items come first.
function withinBudget(answer) {
  const count = (value) => (value === null || typeof value !== 'object' ? 0 : Object.values(value).reduce((sum, one) => sum + count(one), Array.isArray(value) ? value.length : 0));
  const observed = count(answer);
  if (observed <= MAX_LIST) return { answer, gaps: [] };
  let left = MAX_LIST - answer.items.length;
  const cut = (value) => {
    if (value === null || typeof value !== 'object') return value;
    if (!Array.isArray(value)) return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, cut(one)]));
    const kept = value.slice(0, Math.max(0, left));
    left -= kept.length;
    return kept.map(cut);
  };
  return { answer: { items: answer.items.slice(0, MAX_LIST).map(cut), other: cut(answer.other) }, gaps: [{ read: 'answer', why: 'limit', limit: { kind: 'entries', maximum: MAX_LIST, observed } }] };
}

// What the digest covers. Sets are sorted, so that the order the service answers in changes nothing; effects keep theirs.
function digestOf({ op, spec, facts, decided, environment, version, solutionId, appId }) {
  const item = (one) => ({
    kind: one.kind, name: one.name, table: one.table, id: one.id, outcome: OUTCOMES[one.state], reason: one.reason || undefined, version: one.version || undefined,
    also: [...one.also].sort(), backing: one.backing, alsoIn: one.alsoIn, changes: one.changes, untold: one.untold && one.state === 'remove' ? [...UNTOLD] : undefined, columns: one.columns && one.columns.map((column) => column.id).sort(), versions: one.versions, releases: one.releases, releasesMore: one.releases && one.state === 'remove' ? true : undefined, evidence: decided.evidenceOf(one),
  });
  return sha256Hex(canonicalJson({
    digest: DIGEST_VERSION,
    operation: op,
    engine: version,
    environment,
    spec: sha256Hex(canonicalJson(spec)),
    app: { uniqueName: appUniqueName(spec), id: appId, layers: decided.layers },
    solution: solutionId,
    navigation: [facts.sitemaps.saved, facts.sitemaps.published].map((read) => read.rows.map((row) => [row.sitemapid.toLowerCase(), sha256Hex(row.sitemapxml)].join('|')).sort()),
    effects: decided.items.filter((one) => one.state === 'remove').flatMap((one) => one.effects),
    items: decided.items.map(item).map(canonicalJson).sort(),
    other: decided.other,
  }));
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
    required: ['spec', 'solutionId', 'appId'],
    properties: {
      spec: { type: 'object', description: 'the App Spec of the app' },
      solutionId: { type: 'string', description: 'the id of the solution the app was built in, from the host\'s own record of it' },
      appId: { type: 'string', description: 'the id of the app, from the same record' },
    },
  },
  async run({ input, ports, facts, warn, failure, CODES, copy }) {
    const spec = migrateAppSpec(input.spec);
    const validation = validateAppSpec(spec, { profile: 'structural' }, facts);
    if (!validation.ok) return failure(CODES.SPEC_INVALID, 'the App Spec is not valid for a teardown', { details: { errors: validation.errors } });
    const wrong = (field, message) => failure(CODES.INVALID_INPUT, message, { details: { field }, safe: { findings: [{ code: 'invalid', path: [field] }] } });
    if (!spec.app || !spec.solution) return wrong('spec', 'the App Spec names no app or no solution, so there is nothing to preview');
    const [solutionId, appId] = [normalizeGuid(input.solutionId), normalizeGuid(input.appId)];
    if (solutionId === '') return wrong('solutionId', 'solutionId is not an id');
    if (appId === '') return wrong('appId', 'appId is not an id');
    for (const note of [...configurationTeardownNotes(spec), ...fieldSecurityTeardownNotes(spec)]) warn(note);

    const app = appUniqueName(spec);
    const plan = planTeardown(spec);
    const nothing = (message) => failure(CODES.OPERATION_FAILED, message, { outcome: 'nothing' });
    const outcome = await ports.session.read(async (sessions, themes, bindApp, origin) => {
      // Both of the app's identities: the reads then hold the environment's app to the same two (teardown/inventory.js appRefusal).
      if (!bindApp({ uniqueName: app, appId })) return { other: nothing(`app '${app}' is not the app the host opened this preview for, so nothing was read`) };
      return { origin, ...(await discoverInventory(plan, spec, sessions.app.dataverse, { solutionId, appId, ...coverage.proven() })) };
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
      const items = plan.map((step) => ({ kind: kindOf(step), name: nameOf(step), ...(tableOf(step) ? { table: tableOf(step) } : {}), outcome: state, reason: refusal.why }));
      return copy.owned({ status: refusal.status, items, other: [], ...(refusal.gaps.length ? { unread: unreadOf(refusal.gaps) } : {}) });
    }
    const named = new Set(decided.items.map((item) => item.id).filter(Boolean));
    const { answer: told, gaps: over } = withinBudget({ items: decided.items.map((item) => describe(item, { facts: read, named })), other: decided.other });
    const gaps = [...decided.gaps, ...over];
    const states = new Set(decided.items.map((item) => item.state));
    const status = gaps.length || states.has('undecided') ? 'undecided' : states.has('remove') ? 'ready' : 'nothing';
    const digest = status === 'ready' ? digestOf({ op: 'app.teardown.plan', spec, facts: read, decided, environment: origin, version: facts.pluginVersion, solutionId, appId }) : null;
    return copy.owned({
      status,
      ...told,
      ...(gaps.length ? { unread: unreadOf(gaps) } : {}),
      ...(digest ? { approval: { digest, environment: origin, app, appId, solution: spec.solution.uniqueName, solutionId } } : {}),
    });
  },
  // The answer (result-schema.js). The names are the spec's own, except those of `beside`, `backing`, `alsoIn` and `usedBy`, which are the environment's, as the
  // ids are: the caller asked what is there. A failed read is a reason of the closed list, never its text.
  result: R.object({
    status: R.engine(['ready', 'nothing', 'undecided', 'not-ours']),
    items: R.list(R.object({
      kind: R.engine(KINDS),
      name: R.authored,
      table: R.authored,
      id: R.requested,
      outcome: R.engine(Object.values(OUTCOMES)),
      reason: R.engine(REASONS),
      effects: R.list(R.object({ action: R.engine(['deactivate', 'activate', 'publish', 'make-default', 'delete']), kind: R.engine(['app', 'sitemap', 'dashboard', 'workflow', 'form', 'role', 'chart', 'view', 'relationship', 'table', 'web-resource', 'global-choice', 'solution']), id: R.requested }, { always: ['action', 'kind', 'id'] })),
      backing: R.object({ name: R.requested }),
      alsoIn: R.list(R.requested),
      includes: R.list(R.engine(CONTENTS)),
      beside: R.list(R.object({ kind: R.engine(['form', 'view', 'chart', 'business-rule', 'column']), id: R.requested, name: R.requested }, { always: ['kind', 'id'] })),
      releases: R.list(R.object({ kind: R.engine(['form', 'view', 'chart']), id: R.requested, name: R.requested }, { always: ['kind', 'id'] })),
      releasesMore: R.boolean,
      untold: R.list(R.engine(UNTOLD)),
      changes: R.list(R.authored),
      usedBy: R.list(R.object({ id: R.requested, name: R.requested }, { always: ['id'] })),
      usedByUnnamed: R.count,
      neededBy: R.list(R.object({ type: R.count, id: R.requested }, { always: ['type', 'id'] })),
    }, { always: ['kind', 'name', 'outcome'], only: { by: 'outcome', of: { removed: ['effects'], kept: ['reason'], undecided: ['reason'] } } })),
    other: R.list(R.object({ type: R.count, id: R.requested }, { always: ['type', 'id'] })),
    unread: R.list(R.object({
      read: R.engine(READS),
      why: R.engine(['forbidden', 'failed', 'partial', 'limit', 'ambiguous']),
      count: R.count,
      limit: R.object({ kind: R.engine(['requests', 'pages', 'entries']), maximum: R.count, observed: R.count }, { always: ['kind', 'maximum', 'observed'] }),
    }, { always: ['read', 'why', 'count'] })),
    approval: R.object({ digest: R.requested, environment: R.requested, app: R.authored, appId: R.requested, solution: R.authored, solutionId: R.requested }, { always: ['digest', 'environment', 'app', 'appId', 'solution', 'solutionId'] }),
  }, { always: ['status', 'items', 'other'], only: { by: 'status', of: { ready: ['approval'] } } }),
};
