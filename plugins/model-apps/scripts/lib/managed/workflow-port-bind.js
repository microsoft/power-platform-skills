'use strict';

// The bind of the lease's workflow port, as a declared rule's or flow's build opens with it and as each phase asks it again
// (scripts/lib/workflow-drive.js keeps the workflow writes). It reads nothing but the port it is handed.

const { BuildHalt } = require('../../../engine/transport/halt.js');
const { RETRY } = require('../../../engine/support/retry.js');

// On the engine route the lease's workflow port binds the store its owner latched (`bindStore` takes no store) and answers
// whether it did: `false` is the family switched off, an answer the build goes on from unbound, as it does with no gate. A
// port that cannot bind (nothing latched, a lease no longer running, no mode chosen) throws. The build opens with this bind,
// before its first request, so that throw becomes the stop a declared rule or flow gives when its state path is unavailable:
// typed, a run again cannot clear it, and nothing was sent.
function bindWorkflowPort(port) {
  try {
    return port.bindStore();
  } catch (cause) {
    throw new BuildHalt(`the build's workflow port cannot bind the managed binding store its owner latched (${cause && cause.message}), so a workflow write that store holds or `
      + 'a declared rule or flow would make cannot be screened; nothing was sent', { phase: 'preflight', code: 'workflow-state-path-unavailable', recoverable: false, retry: RETRY.NEVER, cause });
  }
}

// A phase's check that its writes are screened asks the port the same bind again: it is idempotent, so a port bound as the
// build opened answers true and binds nothing new. `false` (the family off) or a throw (a lease that ended meanwhile) is
// `false` here, which the phase turns into its typed stop before any request — whichever of the two asks comes first.
function workflowPortBound(port) {
  try {
    return port.bindStore() === true;
  } catch {
    return false;
  }
}

module.exports = { bindWorkflowPort, workflowPortBound };
