'use strict';
// The Node binding of the read-only side of declared dashboards.
// Its logic is engine/features/dashboards/declared-dashboard-io.js, which takes the store file's reader as a port; this file hands it the one the
// module read before it moved, so every caller keeps the API it had. What it restores, and why, is said there.
const { readManagedFormFile } = require('../lib/declared-form-io.js');
const { readLiveDashboard, dashboardProofIssues, verifyDeclaredDashboard, createDeclaredDashboardIo } = require('../../engine/features/dashboards/declared-dashboard-io.js');

// declared-form-io.js's readManagedFormFile export, taken when this module loads, as the module took it before it moved (a later
// replacement of that export is not seen), and called bare with the arguments the restore gives it.
const { restoreManagedDashboards } = createDeclaredDashboardIo({ store: { readManagedFormFile: (...args) => readManagedFormFile(...args) } });

// One object literal of names, in the order the module had before it moved: Node finds a CommonJS module's named exports for an
// ESM `import { name }` only in that shape.
module.exports = {
  readLiveDashboard,
  dashboardProofIssues,
  verifyDeclaredDashboard,
  restoreManagedDashboards,
};
