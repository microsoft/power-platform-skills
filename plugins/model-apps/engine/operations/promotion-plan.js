'use strict';
// promotion.plan — plans promoting an app from one environment to another, PLAN ONLY: the target environment's SDK reads both
// environments (GET only, through readOnlyHttpClient, which counts them and refuses a write before it is sent) and says whether the
// package could be promoted: ready, refused (with every refusal) or unknown. There is no apply and no fallback to a plain solution
// import; engine/read/promotion-plan.js explains why.
// Its ports:
//   files        readBytes(path) the solution package; readText(path) the deployment settings and the requirements, each JSON (a
//                leading byte-order mark is dropped). Read in that order, before either environment is touched.
//   environment  sdkHttpClient(side) the SDK HttpClient of the 'source' or the 'target' environment; makeSdk(client, side) a Maker SDK
//                over the client handed to it (the read-only wrapper); promotionCodec() the host's codec for the package
//                (engine/ports/promotion-codec.js: inflateRaw, sha256, encodeBase64).
// The command line (scripts/plan-app-promotion.js) binds Node's files, its two az-token clients, a throwaway SDK per side and Node's
// codec; a hosted host binds its own. A host without a port or one of these methods is refused CAPABILITY_UNAVAILABLE naming it before
// any read. A file it cannot read, and an input the planner refuses, is INVALID_INPUT in the plugin's own words (the thrown error is
// the cause, kept under 'full' only, so the command line prints what it always printed).
const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { planAppPromotion } = lazyFunctions(() => require('../read/promotion-plan.js'));
const { publicError } = lazyFunctions(() => require('../support/readonly-operations.js'));

const INPUT_INVALID = 'PROMOTION_PLAN_INPUT_INVALID';

module.exports = {
  id: 'promotion.plan',
  summary: 'Plan promoting an app\'s solution package from a source environment to a target one, read-only: ready, refused (with every refusal) or unknown. Never applies it.',
  mutates: false,
  capabilities: ['environment', 'files'],
  conditionalCapabilities: [],
  calls: { environment: ['makeSdk', 'promotionCodec', 'sdkHttpClient'], files: ['readBytes', 'readText'] },
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: [],
    properties: {
      package: { type: 'string', description: 'the solution package (.zip) to promote, as the files port names it' },
      app: { type: 'string', description: 'the unique name of the app the package carries' },
      mode: { type: 'string', description: 'managed or unmanaged' },
      settings: { type: 'string', description: 'a deployment settings JSON file (the solution\'s settings template, its values filled in)' },
      requirements: { type: 'string', description: 'a JSON file holding the requirements list' },
      acknowledgeNonAtomicImport: { type: 'boolean', description: 'the maker accepts that the native import is not atomic' },
      overwriteUnmanagedCustomizations: { type: 'boolean', description: 'plan the import to overwrite unmanaged customizations' },
      publishWorkflows: { type: 'boolean', description: 'plan the import to publish workflows' },
      publishApp: { type: 'boolean', description: 'plan publishing the app' },
    },
  },
  async run({ input, ports, failure, CODES }) {
    try {
      const readJson = (file, what) => {
        try {
          return JSON.parse(ports.files.readText(file).replace(/^\uFEFF/, ''));
        } catch {
          throw publicError(INPUT_INVALID, `${what} must name a readable JSON file.`);
        }
      };
      let packageBytes;
      try {
        if (typeof input.package !== 'string') throw new Error('no package');
        packageBytes = ports.files.readBytes(input.package);
      } catch {
        throw publicError(INPUT_INVALID, '--package must name a readable file.');
      }
      const planInput = {
        packageBytes,
        appUniqueName: input.app,
        mode: input.mode,
        settings: input.settings !== undefined ? readJson(input.settings, '--settings') : undefined,
        requirements: input.requirements !== undefined ? readJson(input.requirements, '--requirements') : undefined,
        acknowledgeNonAtomicImport: input.acknowledgeNonAtomicImport === true,
        overwriteUnmanagedCustomizations: input.overwriteUnmanagedCustomizations === true,
        publishWorkflows: input.publishWorkflows === true,
        publishApp: input.publishApp === true,
      };
      return await planAppPromotion({
        sourceHttpClient: ports.environment.sdkHttpClient('source'),
        targetHttpClient: ports.environment.sdkHttpClient('target'),
        makeSdk: (client, side) => ports.environment.makeSdk(client, side),
        input: { ...planInput, codec: ports.environment.promotionCodec() },
      });
    } catch (err) {
      // The input's own refusals are the plugin's words about the maker's input (publicMessage), so they are the answer's message.
      if (err && err.code === INPUT_INVALID && typeof err.publicMessage === 'string') {
        return failure(CODES.INVALID_INPUT, err.publicMessage, { details: { code: INPUT_INVALID }, cause: err });
      }
      throw err;
    }
  },
  // The plan names the package's solution, publisher, app, values and coverage subjects — the package's and the environments' words —
  // so a safe answer says whether it is ready, that each part is there, and counts the refusals, warnings, requirements and steps. The
  // flags that say nothing was applied, and the request counts, are the engine's.
  result: R.object({
    ok: R.boolean,
    applied: R.boolean,
    applyAvailable: R.boolean,
    fallbackImport: R.boolean,
    plan: R.object({
      outcome: R.presence,
      ready: R.boolean,
      importKind: R.presence,
      planDigest: R.presence,
      package: R.presence,
      intent: R.presence,
      refusals: R.counted,
      warnings: R.counted,
      requirements: R.counted,
      coverage: R.presence,
      steps: R.counted,
      reads: R.presence,
    }),
    error: R.presence,
    gets: R.count,
    writeAttempts: R.count,
  }),
};
