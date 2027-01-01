'use strict';
// The report of `spec.lint` (and of scripts/lint-app-spec.js, which runs it): the gates a build runs on load, plus the authoring
// guardrails, on an App Spec, without touching an environment.
//   1. migrateAppSpec  - upgrade a legacy spec to schemaVersion 2 (mints page keys, rewrites name-refs). Skipping it lints a
//                        shape the build never sees.
//   2. validateAppSpec - the schema gate, without assuming the build will load sample rows.
//   3. lintAppSpec     - advisory guardrails: errors AND warnings. The builder does NOT run this; it migrates and validates
//                        only. The `lint:` findings are therefore ADDITIONAL to what the builder reports, which is the point -
//                        the skill's plan gate is where they are meant to be caught.
//
// PURE: no I/O. What it cannot know by itself arrives as arguments: `facts`, the App Spec contract's facts (the plugin version
// and the URL parser), and `appSourceFileErrors`, the host's check that the files the spec names exist in the app folder -
// called only when `opts.appDir` names one.

const { migrateAppSpec, validateAppSpec, VALIDATION_PROFILES } = require('../../contract/app-spec.js');
const { lintAppSpec } = require('../../contract/spec-lint.js');
const { joinedFindings } = require('../../contract/spec-shape.js');

// `profile` selects how strict `validateAppSpec` is. It matters more than it looks: the DEPLOY profile requires every generative
// page to be implemented (`source.kind: 'tsx'` with a codeFile), which is deliberately not true while pages are still intents.
// Defaulting to deploy rejected a perfectly normal work-in-progress spec at the two gates the authoring flow actually runs it at,
// so the default is `plan`, the same profile the builder's own dry run uses. `plan` relaxes ONLY that rule - a persona job still
// requires `privileges[]` under every profile. A caller checking a FINAL, deployable spec (a CI gate before `--apply`) passes
// `profile: 'deploy'` explicitly.
function lintReport(rawSpec, opts, { facts, appSourceFileErrors } = {}) {
  // `undefined` means "not supplied" and takes the default. Anything else - including the EMPTY STRING - is a supplied value and
  // must face the allow-list. `|| 'plan'` folded `''` into the default, so a CI wrapper whose `--profile=$PROFILE` expanded to
  // empty silently ran the weaker plan gate while believing it had requested `deploy`.
  const profile = opts && opts.profile !== undefined ? opts.profile : 'plan';
  if (!VALIDATION_PROFILES.includes(profile)) {
    const named = typeof profile === 'string' && profile.trim() ? `unknown profile '${profile}'` : `empty profile value`;
    // Tagged `schema:` like every other error from this function. authoring-flow.md tells the agent to triage on that prefix
    // ("fix the `schema:` ones first"), so an untagged error has no bucket. A bad profile IS a rejection of the validate gate's
    // own argument, so `schema:` is its home.
    return { ok: false, profile, errors: [`schema: ${named} (valid: ${VALIDATION_PROFILES.join(', ')})`], warnings: [] };
  }
  const spec = migrateAppSpec(rawSpec);

  // Schema findings are reported FIRST and tagged as such: an author who fixes
  // lint advice while a schema error stands has fixed nothing.
  const validation = validateAppSpec(spec, { profile, sampleDataNotLoaded: true }, facts);
  const validationErrors = (validation && validation.errors) || [];
  // validateAppSpec also emits non-blocking advisories the build narrates (e.g. a Customer-column description Dataverse will not
  // store). Dropping them here would make this report quieter than the build it stands in for, and would let `--strict` pass on
  // a spec the build warns about.
  const validationWarnings = (validation && validation.warnings) || [];

  // A spec that fails the schema gate can put lintAppSpec in front of shapes it never expects (a null entity, a string where a
  // list belongs). The lint already guards its own collections, but it is downstream advice either way - keep a crash from
  // masking the real, already-known schema errors. The crash is REPORTED, not swallowed, so a genuine lint defect still surfaces.
  let lint = { ok: true, errors: [], warnings: [] };
  try {
    lint = lintAppSpec(spec, facts) || lint;
  } catch (err) {
    lint = { ok: false, errors: [`lint could not run on this spec: ${err.message}`], warnings: [] };
  }

  const fileErrors = opts && opts.appDir ? appSourceFileErrors(spec, opts.appDir) : [];
  const [schemaLine, lintLine] = ['schema', 'lint'].map((gate) => (text) => `${gate}: ${text}`);
  const errors = joinedFindings(facts, [[validationErrors, schemaLine], [fileErrors, schemaLine], [lint.errors || [], lintLine]]);
  const warnings = joinedFindings(facts, [[validationWarnings, schemaLine], [lint.warnings || [], lintLine]]);

  return { ok: errors.length === 0, profile, errors, warnings, schemaVersion: spec && spec.schemaVersion };
}

module.exports = { lintReport };
