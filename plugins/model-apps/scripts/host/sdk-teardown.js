'use strict';
// The Node host module of the teardown apply: its logic is engine/teardown/apply.js, which takes its waits and this workspace's page-ownership
// records as ports, and engine/teardown/run.js, which takes the apply, the managed standalone fence, the held default views and the
// compat SDK's guarded-deletes mark as ports; this file hands them the Node ones (scripts/host/node/ports.js, and the `wait` key's own module), so every caller keeps the API
// it had. What a teardown deletes, in which order, and why, is said there.
//
// One apply is made here, at load, and kept: KIND_HANDLERS is that apply's own table, which tests stand a handler in for, so the run
// reads the table this module exports. The held default views are read through host/default-view-holds.js, loaded on the first apply
// that asks (an SDK whose deletes are guarded), as before.

const { nodePorts } = require('./node/ports.js');
const { waitPort } = require('./node/ports/wait.js');
const { guardedDeletesOf } = require('../../engine/transport/push-result.js');
const { openStandaloneManagedFence } = require('./managed-standalone-fence.js');
const { planTeardown, odataStr, deleteStep, createTeardownApply } = require('../../engine/teardown/apply.js');
const { createTeardownRun } = require('../../engine/teardown/run.js');

require('./page-ownership-records.js').useAccount(() => require('./made-here-account.js'));
const { KIND_HANDLERS, handlersFor, runTeardownSteps } = createTeardownApply({ wait: waitPort(), state: Object.create(nodePorts(), { account: { get: () => require('./made-here-account.js') } }) });
const { runTeardown, teardownHandlers } = createTeardownRun({
  apply: { handlersFor, runTeardownSteps },
  fence: { open: openStandaloneManagedFence },
  views: { stopHeld: (...args) => require('./default-view-holds.js').stopHeldTeardown(...args) },
  marks: { guardedDeletes: guardedDeletesOf },
});

module.exports = { planTeardown, runTeardown, deleteStep, odataStr, KIND_HANDLERS, teardownHandlers };
