'use strict';
// The Node binding of workspace-binding: its logic is state/workspace-binding.js (bound for engine/state/), which takes the folder's
// reads and the URL parse as ports; this file hands it Node's (scripts/host/node/ports.js), so every caller keeps the API it had.
// What the binding is, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createWorkspaceBinding } = require('./state/workspace-binding.js');

const {
  WORKSPACE_ORG_MISMATCH, WORKSPACE_MANIFEST_INVALID, WORKSPACE_PROBE_READ_ONLY, isWorkspaceOrgMismatch, workspaceBindingError, workspaceBindingNote,
  readOnlyWorkspaceStorage, probeWorkspaceBindingNote, probeWorkspaceBindingError,
} = createWorkspaceBinding(nodePorts());

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = {
  WORKSPACE_ORG_MISMATCH, WORKSPACE_MANIFEST_INVALID, WORKSPACE_PROBE_READ_ONLY, isWorkspaceOrgMismatch, workspaceBindingError, workspaceBindingNote,
  readOnlyWorkspaceStorage, probeWorkspaceBindingNote, probeWorkspaceBindingError,
};
