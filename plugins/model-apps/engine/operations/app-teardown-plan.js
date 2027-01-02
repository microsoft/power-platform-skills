'use strict';
// app.teardown.plan - what a teardown of an App Spec WOULD remove, read from the environment and never changed: the command line's
// teardown without --apply (scripts/teardown-model-app.js, scripts/host/sdk-teardown.js runTeardown), as an engine operation.
//
// A NATIVE operation (`native: true`): its work runs here, over the host's invocation ports (native-views.js), and all it is handed
// is its declared views - a read session bound to the host's app selection, and a READ-ONLY view of the page-ownership records the
// workspace keeps (live only while that session runs). It is handed no delete, publish, staging, lease or record write, and its
// scratch is a private in-memory store: it changes nothing anywhere. The order is the command line's:
//   1. the spec, migrated, is validated at the structural profile; an invalid one is SPEC_INVALID, nothing read;
//   2. the configuration kinds and field security profiles a teardown never deletes are named, as warnings;
//   3. in the read session: the app the spec names is bound to the host's selection (another app is refused, nothing read), then
//      the preview (engine/teardown/preview.js) is read: each step's label, the pages a step would remove resolved from the
//      environment and the page-ownership records - incomplete ownership evidence is a FAILED step, never an empty one - and the
//      forms that still embed them;
//   4. a session that did not close clean answers nothing; a preview with a failed step is a failed preview (`ok: false`, its errors
//      named), which under safe diagnostics is the refusal OPERATION_FAILED and under full the command line's own answer.
// Each line of the plan goes through the answer's `lines` as { phase, n, total, label }, in order, for a caller to print.

const { R } = require('../contract/result-schema.js');
const { TEARDOWN_PHASES } = require('../contract/result-registries.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { migrateAppSpec, validateAppSpec } = lazyFunctions(() => require('../contract/app-spec.js'));
const { appUniqueName } = require('../contract/app-unique-name.js');
const { configurationTeardownNotes } = lazyFunctions(() => require('../contract/configuration-artifacts.js'));
const { fieldSecurityTeardownNotes } = lazyFunctions(() => require('../contract/field-security-notes.js'));
const { pageNamesOf, createPageReaders } = lazyFunctions(() => require('../teardown/page-readers.js'));
const { previewTeardown } = lazyFunctions(() => require('../teardown/preview.js'));
const { guardedFlags } = lazyFunctions(() => require('../teardown/run-guard.js'));

module.exports = {
  id: 'app.teardown.plan',
  summary: 'Preview a teardown: list what removing an App Spec\'s app would delete, reading the environment and changing nothing.',
  mutates: false,
  native: true,
  // The views its run uses (contract/native-views.js), and all it is handed: its reads, and the page-ownership records, read-only.
  views: ['session.read', 'records.list', 'records.read'],
  capabilities: [],
  conditionalCapabilities: [],
  // The App Spec contract's URL rules need the host's parser, and validation the running plugin's version (services.js).
  services: ['url', 'facts'],
  conditionalServices: [],
  uses: ['warn', 'failure'],
  features: 'spec',
  input: {
    type: 'object',
    required: ['spec'],
    properties: {
      spec: { type: 'any', description: 'the App Spec as read from app-spec.json (a legacy spec is migrated first)' },
    },
  },
  // `input` is the engine's frozen snapshot, read as it is: the migration, the validator, the notes and the preview only read a spec,
  // so a second copy of a large spec would only double what the run holds.
  async run({ input, ports, facts, warn, failure, CODES, copy }) {
    const spec = migrateAppSpec(input.spec);
    const validation = validateAppSpec(spec, { profile: 'structural' }, facts);
    if (!validation.ok) return failure(CODES.SPEC_INVALID, 'the App Spec is not valid for a teardown', { details: { errors: validation.errors } });
    for (const note of configurationTeardownNotes(spec)) warn(note);
    for (const note of fieldSecurityTeardownNotes(spec)) warn(note);
    const uniqueName = appUniqueName(spec);
    const nothing = (message) => failure(CODES.OPERATION_FAILED, message, { outcome: 'nothing' });
    const records = { list: (prefix) => ports.records.list(prefix), read: (name) => ports.records.read(name) };
    const pageNames = pageNamesOf(spec);
    // `sdkFacts.guardedDeletes`: whether the SDK this session reads with deletes guarded (native-views.js). The command line's dry run
    // judges its plan by its guarded handlers (host/sdk-teardown.js teardownHandlers); this preview, handed no handlers, by the same
    // kinds' flags (run-guard.js guardedFlags), so both plan one order - on such an SDK the page manifest moves after the last step.
    const use = async (sessions, themes, bindApp, origin, sdkFacts) => {
      if (!bindApp({ uniqueName })) return { refusal: nothing(`app '${uniqueName}' is not the app the host opened this preview for, so nothing was read`) };
      const lines = [];
      const preview = await previewTeardown(spec, {
        sdk: sessions.app,
        readers: createPageReaders(records, { origin, appUniqueName: uniqueName, pageNames, solution: spec.solution && spec.solution.uniqueName }),
        handlers: guardedFlags(Boolean(sdkFacts && sdkFacts.guardedDeletes === true)),
        emit: (line) => lines.push({ phase: line.phase, n: line.n, total: line.total, label: line.label }),
        wait: sdkFacts && sdkFacts.wait,
      });
      return { preview, lines };
    };
    const outcome = await ports.session.read(use);
    for (const owner of outcome.retained) owner.release();
    if (outcome.status !== 'ok' || outcome.leaks.length || outcome.retained.length || outcome.quarantined.length) {
      if (outcome.status === 'failed' && outcome.error) throw outcome.error;
      if (outcome.status !== 'ok') return nothing(`the read session ended ${outcome.status}${outcome.error && outcome.error.message ? `: ${outcome.error.message}` : ''}`);
      return nothing('the read session did not close clean, so the preview is not answered');
    }
    if (outcome.value.refusal) return outcome.value.refusal;
    const { preview, lines } = outcome.value;
    // The caller owns all of the answer: a piece of the snapshot in it is put back as a copy of its own (snapshot.js `copy.owned`).
    return copy.owned({ ...preview, lines });
  },
  // A preview with a failed step (incomplete page-ownership evidence among them) is no plan: under safe diagnostics it is refused
  // with nothing changed, its errors counted in the details; under full the command line prints the answer, as it does today. The
  // answer is read in one `look` (an embedding run's reading marks a throw there: redaction.js A FAILURE).
  refusal(answer, { engineError, CODES, look = (read) => read() }) {
    const errors = look(() => (!answer || answer.ok !== false ? null : Array.isArray(answer.errors) ? answer.errors.length : 0));
    if (errors === null) return null;
    return engineError(CODES.OPERATION_FAILED, `the teardown preview failed at ${errors} step(s), so what a teardown would remove is not known`, { outcome: 'nothing', details: { errors } });
  },
  // The answer (result-schema.js): the verdict, the plan's lines (each phase an engine value, each label the spec's names - a code),
  // the failed steps counted, and the survivors a refused plan names, counted.
  result: R.object({
    ok: R.boolean,
    dryRun: R.boolean,
    plan: R.counted,
    errors: R.counted,
    survivors: R.counted,
    offer: R.presence,
    lines: R.list(R.object({
      phase: R.engine(TEARDOWN_PHASES),
      n: R.count,
      total: R.count,
      label: R.code('TEARDOWN_PLAN_LINE'),
    })),
  }),
};
