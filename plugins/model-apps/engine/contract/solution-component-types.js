'use strict';
// The solutioncomponent `componenttype` codes the build, verify and teardown add or look up.
// Kept out of sdk-build.js so verify, teardown and the settlement modules can read it without loading the build engine.

// Solution component types. `workflow` is 29 — a business rule is a workflow row (category 2), so it
// is added to the solution under that type, not under a bespoke one.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/solutioncomponent
const COMPONENT_TYPE = { view: 26, chart: 59, form: 60, dashboard: 60, webResource: 61, sitemap: 62, app: 80, role: 20, workflow: 29 };

module.exports = { COMPONENT_TYPE };
