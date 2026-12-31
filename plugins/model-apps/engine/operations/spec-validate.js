'use strict';
// spec.validate - the hard App Spec gate (`validateAppSpec`), on the migrated spec, at one strictness profile.
// Judging a spec is this operation's purpose, so an invalid spec is an ANSWER (`result.ok: false`), not an engine error.

const { R } = require('../contract/result-schema.js');
// The strictness profiles are the contract's own frozen list, offered here as it is: one source, never a copy kept equal.
const { VALIDATION_PROFILES } = require('../contract/app-spec-data.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { migrateAppSpec, validateAppSpec } = lazyFunctions(() => require('../contract/app-spec.js'));

module.exports = {
  id: 'spec.validate',
  summary: 'Check an App Spec against the schema and deploy rules, without touching an environment.',
  mutates: false,
  capabilities: [],
  conditionalCapabilities: [],
  // Its URL rules need the host's parser, and a spec's minimum plugin version the running one (services.js).
  services: ['url', 'facts'],
  conditionalServices: [],
  // The early check, where the profile refuses part of a spec (bindings.js).
  uses: ['unsupported'],
  features: 'none',
  input: {
    type: 'object',
    required: ['spec'],
    properties: {
      spec: { type: 'any', description: 'the App Spec as read from app-spec.json (a legacy spec is migrated first)' },
      profile: { type: 'string', enum: VALIDATION_PROFILES, description: 'strictness; default plan (deploy also requires every page to be implemented)' },
    },
  },
  // `input` is the engine's frozen snapshot, read as it is: the migration and the validator only read a spec (a legacy spec is
  // migrated into a new object), so a second copy of a large spec would only double what the run holds. `facts` are the engine
  // services' (services.js): the plugin version a spec's minimum is judged against, and the URL parser its URL rules use.
  async run({ input, facts, copy, unsupported }) {
    const profile = input.profile === undefined ? 'plan' : input.profile;
    const spec = migrateAppSpec(input.spec);
    const validation = validateAppSpec(spec, { profile, sampleDataNotLoaded: true }, facts) || {};
    const errors = validation.errors || [];
    // The caller owns all of the answer: a piece of the snapshot in it is put back as a copy of its own (snapshot.js `copy.owned`).
    return copy.owned({ ok: errors.length === 0, profile, errors, warnings: validation.warnings || [], ...(unsupported ? { unsupported: unsupported() } : {}) });
  },
  // The answer (result-schema.js): the verdict and the strictness it was judged at; the validator's errors and warnings are its own
  // text, so they are findings (SPEC_ERROR / SPEC_WARNING at the section they name). `unsupported` is the early check, which the engine adds to this schema (bindings.js answerSchema), only where the
  // profile refuses part of a spec ([] when it would refuse none of this one); it is no part of the verdict, which is the spec's own.
  result: R.object({
    ok: R.boolean,
    profile: R.engine(VALIDATION_PROFILES),
    errors: R.findings('SPEC', 'ERROR'),
    warnings: R.findings('SPEC', 'WARNING'),
  }, { always: ['ok', 'profile', 'errors', 'warnings'] }),
  VALIDATION_PROFILES,
};
