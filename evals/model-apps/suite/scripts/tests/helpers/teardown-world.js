'use strict';
// A stand-in environment for teardown runs: the widget spec (one table, a view on it, a global choice its column binds, a solution, and
// with APP an app with its page manifest) and widgetWorld, which replaces each of the plan's handlers with a stand-in over named rows,
// for the stop-rule tests (scripts/tests/teardown/teardown-delete-outcomes.test.js, scripts/tests/teardown/teardown-run-guard.test.js).
const { planTeardown, runTeardown: productRunTeardown, KIND_HANDLERS } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
const { answeringPreflight } = require('./teardown-preflight-answers.js');
const runTeardown = answeringPreflight(productRunTeardown);

const PRISTINE_HANDLERS = new Map(Object.entries(KIND_HANDLERS));
const ENV = 'https://contoso.crm.dynamics.com';

const widgetSpec = (over = {}) => ({
  solution: { uniqueName: 'S', publisherPrefix: 'new' },
  entities: [{ schemaName: 'new_widget', primaryAttribute: { schemaName: 'new_name' }, columns: [{ schemaName: 'new_size', type: 'Choice', globalChoice: 'new_size' }] }],
  views: [{ entity: 'new_widget', name: 'Open widgets' }],
  globalChoices: [{ name: 'new_size', displayName: 'Size', options: ['S', 'L'] }],
  ...over,
});
const APP = { app: { name: 'Widgets' } };

// An environment of named rows and stand-in handlers for each step of the plan. The view step's rows are `views`; its delete answers
// what `viewDelete` says, once per call (an error is thrown, a function is called, nothing is a delete with its receipt). The table's
// delete removes the table AND its views, as Dataverse's cascade does. A handler the plan has and the case does not name finds nothing.
// Restored after the test.
function widgetWorld(t, { guarded = true, views = ['view'], viewDelete = [], confirmAbsent, trustWords = false, resolveView, extra = {} } = {}) {
  const rows = new Set([...views, 'table', 'choice', 'solution']);
  const writes = [];
  const replies = [...viewDelete];
  const handler = (key, more = {}) => ({
    resolve: async () => (rows.has(key) ? [{ id: key, name: key }] : []),
    del: async () => { writes.push(key); rows.delete(key); },
    ...more,
  });
  for (const kind of new Set(planTeardown(widgetSpec(extra.spec)).map((s) => s.kind))) KIND_HANDLERS[kind] = { resolve: async () => [], del: async () => {} };
  Object.assign(KIND_HANDLERS, {
    view: {
      ...(guarded ? { guarded: true, receipt: (answer) => (answer && answer.receipt) || null } : {}),
      ...(trustWords ? { trustWords: true } : {}),
      ...(confirmAbsent ? { confirmAbsent: async (sdk, item) => confirmAbsent(rows, item) } : {}),
      resolve: async () => (resolveView ? resolveView(rows) : views.filter((v) => rows.has(v)).map((id) => ({ id, name: id }))),
      del: async (sdk, item) => {
        writes.push(item.id);
        const reply = replies.shift();
        if (typeof reply === 'function') return reply(rows, item);
        if (reply) throw reply;
        rows.delete(item.id);
        return { receipt: 'deleted' };
      },
    },
    table: handler('table', { tolerateNotFound: true, del: async () => { writes.push('table'); rows.delete('table'); for (const v of views) rows.delete(v); } }),
    globalChoice: handler('choice'),
    solution: handler('solution'),
    ...(extra.handlers ? extra.handlers(rows, writes) : {}),
  });
  // Restore the handlers as loaded, not as found: a test may build several worlds, and the later one's snapshot is the earlier one's stubs.
  t.after(() => {
    for (const k of Object.keys(KIND_HANDLERS)) if (!PRISTINE_HANDLERS.has(k)) delete KIND_HANDLERS[k];
    for (const [k, v] of PRISTINE_HANDLERS) KIND_HANDLERS[k] = v;
  });
  const run = async ({ workspaceDir, sdk = {} } = {}) => {
    const events = [];
    const result = await runTeardown(widgetSpec(extra.spec), { apply: true, env: ENV, workspaceDir }, { sdk: { resolveArtifact: async () => [], ...sdk }, emit: (e) => { if (e.status !== 'start') events.push(e); } });
    return { result, events, line: (re) => events.find((e) => re.test(e.label)) };
  };
  return { rows, writes, run };
}

module.exports = { widgetSpec, APP, widgetWorld, ENV, PRISTINE_HANDLERS };
