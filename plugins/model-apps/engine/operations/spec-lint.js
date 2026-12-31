'use strict';
// spec.lint - the gates a build runs on load plus the authoring guardrails (features/app/lint-report.js). The report is the
// result whatever it finds: a bad `profile` value is also reported in it, as the CLI always has, so the shape does not enum it.

const { VALIDATION_PROFILES } = require('../contract/app-spec-data.js');
const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { lintReport } = lazyFunctions(() => require('../features/app/lint-report.js'));
const { portReadsOnly } = require('../support/local-inputs.js');

module.exports = {
  id: 'spec.lint',
  summary: 'Validate and lint an App Spec (schema errors first, then authoring advice), without touching an environment.',
  mutates: false,
  capabilities: [],
  // Checking that each page's source file exists reads the app folder.
  conditionalCapabilities: [{ capability: 'files', when: 'appDir is given', applies: (input) => input.appDir !== undefined }],
  // The same input is also a profile cell (contract/request-policy.js OPERATION_VARIANTS): a caller-named folder is a local seam,
  // which a profile can refuse whatever its host supplies.
  variants: [{ id: 'spec.lint.appDir', when: 'appDir is given', applies: (input) => input.appDir !== undefined }],
  calls: { files: ['appSourceFileErrors'] },
  // The validator runs first, so the same services as spec.validate (services.js).
  services: ['url', 'facts'],
  conditionalServices: [],
  // The early check, where the profile refuses part of a spec (bindings.js).
  uses: ['unsupported'],
  features: 'none',
  input: {
    type: 'object',
    required: ['spec'],
    properties: {
      spec: { type: 'any', description: 'the App Spec as read from app-spec.json' },
      profile: { type: 'string', description: 'validation strictness: design, plan (default), deploy or structural' },
      appDir: { type: 'string', description: 'the app folder; when given, page source files are checked to exist' },
    },
  },
  // `input` is the engine's frozen snapshot. The report, the migration, the validator and the lint only read a spec, so they read it
  // as it is: a second copy of a large spec would only double what the run holds. `ports.files` is pinned only when an appDir is
  // given (the conditional capability), and only then does the report ask it which page source files are missing - handing it the
  // spec. A port the host names as its own read-only one (support/local-inputs.js) is handed the snapshot too; any other is handed, as it
  // always was, a mutable copy the whole report reads, so what it writes into it is its own and the report reads it as before. The
  // report owns its answer either way (snapshot.js `copy.owned`): nothing in it is a frozen piece of the snapshot.
  async run({ input, ports, facts, copy, unsupported }) {
    const shared = input.appDir === undefined || portReadsOnly(facts, 'files.appSourceFileErrors');
    const appSourceFileErrors = input.appDir !== undefined ? (spec, appDir) => ports.files.appSourceFileErrors(spec, appDir) : undefined;
    const report = lintReport(shared ? input.spec : copy(input.spec), { profile: input.profile, appDir: input.appDir }, { facts, appSourceFileErrors });
    return copy.owned(unsupported ? { ...report, unsupported: unsupported() } : report);
  },
  // The answer (result-schema.js): the verdict, and each line of the report as a finding of the gate that found it (SPEC_ for the
  // validator's 'schema:' lines, LINT_ for the guardrails' 'lint:' ones), never its text. The profile and the schema version are the
  // caller's own values echoed back (lint reports a bad profile rather than refusing it), so they are authored. `unsupported`, which the engine adds, is
  // spec.validate's: what a build would be refused for, only where the profile refuses part of a spec, and no part of the verdict.
  result: R.object({
    ok: R.boolean,
    profile: R.authored,
    schemaVersion: R.scalar,
    errors: R.findings('SPEC', 'ERROR'),
    warnings: R.findings('SPEC', 'WARNING'),
  }, { always: ['ok', 'errors', 'warnings'] }), // a profile or version the caller gave in another form than text or a number is not echoed
};
