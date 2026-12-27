'use strict';

const { refusal } = require('./refusal.js');

// Canonical ordered list of the engine's 16 build phases. This is the SINGLE source of truth -
// sdk-build.js imports it from here so the stage layer and the engine can never drift. Order is
// load-bearing: phases run top-to-bottom, and downstream phases depend on earlier ones (e.g. the
// app phase consumes forms/views/charts built earlier). `business-rules` runs after `forms` because
// a rule is authored against the entity's COLUMNS (data-model) but belongs with the record UI it
// governs; it has no dependency on the command bar. `business-process-flows` sits next to it for the
// same reason and with the same dependency (entity + columns only): a BPF's XAML binds stage steps
// to attribute logical names, nothing later. Note it deliberately does NOT need to run after
// `security` - a BPF's role grants are privileges on the backing table that activation creates, so
// if/when they are authored they belong in the `security` phase (which runs later and already owns
// role creation), not here. The `security` phase runs AFTER app-shell because a persona role grants
// read on (and is associated to) the app module created there, so the generated app opens for that
// persona. See docs/app-builder-design.md section 6.
const PHASES = ['solution', 'data-model', 'sample-data', 'web-resources', 'views', 'charts', 'forms', 'business-rules', 'business-process-flows', 'commands', 'dashboards', 'app-shell', 'pages', 'ai-features', 'security', 'publish'];

// User-facing stages, each a contiguous range of engine phases. Stages are the vocabulary the
// orchestrator narrates, gates consent on, and evals assert against - they do NOT rename or merge
// phases. `data`, `ui`, `app`, `publish` tile PHASES exactly (no gaps/overlaps); the design-only
// `author`, the code-gen `generate-pages`, and `verify` are orchestrator stages with no phase range
// and are intentionally absent from this map. `security` joins the `app` stage - authoring the
// persona access model is part of standing the app up for its users. See the design doc section 5-section 6.
const STAGES = {
  data: ['solution', 'data-model', 'sample-data'],
  ui: ['web-resources', 'views', 'charts', 'forms', 'business-rules', 'business-process-flows', 'commands', 'dashboards'],
  app: ['app-shell', 'pages', 'ai-features', 'security'],
  publish: ['publish'],
};

// Resolve a stage name to its engine-phase range. Throws (rather than silently returning nothing)
// so a typo'd `--stage` fails loudly instead of running an empty/surprising build.
function phasesForStage(stage) {
  if (!Object.prototype.hasOwnProperty.call(STAGES, stage)) {
    throw new Error(`unknown stage '${stage}' (valid: ${Object.keys(STAGES).join(', ')})`);
  }
  return STAGES[stage].slice();
}

// Single entry point for the CLI: `--stage` selects a whole stage range and is mutually exclusive
// with the fine-grained `--only/--skip/--from/--to` selectors (mixing them is ambiguous, so reject
// it). Without `--stage`, resolvePhases below (which rejects unknown phases).
function stagePhasesOrResolve({ stage, only, skip, from, to } = {}) {
  if (stage) {
    if (only || skip || from || to) {
      throw new Error('--stage cannot be combined with --only/--skip/--from/--to');
    }
    return phasesForStage(stage);
  }
  return resolvePhases({ only, skip, from, to });
}

/** Resolve --only/--skip/--from/--to into the ordered set of phases to run. Rejects unknown
 *  phase names (a typo previously ran a surprising/empty subset - from/to indexOf(-1) was a no-op). */
function resolvePhases({ only, skip, from, to } = {}) {
  const known = new Set(PHASES);
  const named = [from, to, ...[].concat(only || []), ...[].concat(skip || [])].filter(Boolean);
  const bad = [...new Set(named.filter((p) => !known.has(p)))];
  if (bad.length) throw refusal(`unknown phase(s): ${bad.join(', ')} (valid: ${PHASES.join(', ')})`);
  let active = PHASES.slice();
  if (from) { const i = active.indexOf(from); active = active.slice(i); }
  if (to) { const i = active.indexOf(to); active = active.slice(0, i + 1); }
  const onlySet = only && new Set([].concat(only));
  const skipSet = skip && new Set([].concat(skip));
  return active.filter((p) => (!onlySet || onlySet.has(p)) && (!skipSet || !skipSet.has(p)));
}

// Whether a build handed `phases` grants security privileges: the spec declares a persona or a role grant, and the phases run the security
// phase (no list runs every phase). It is the writer's backstops' predicate (engine/build/grant-admission.js requireAdmission and the step
// driver); which applies are admitted is admittedBuild below. It lives here, among the phases, so a build that grants nothing never loads
// the admission modules at all.
// The phases are asked first, so a build whose phases leave security out reads nothing of its spec here.
const grantsInBuild = (spec, phases) => (phases === undefined || phases === null || (Array.isArray(phases) && phases.includes('security')))
  && declaresGrants(spec);

// Whether the spec declares a grant at all: a persona or a role grant. Every admission step (the classification before the workspace opens,
// the admission reads, the backstops) runs only for such a spec, so one that declares neither runs exactly the code it always ran.
const declaresGrants = (spec) => !!spec && ((Array.isArray(spec.personas) && spec.personas.length > 0) || (Array.isArray(spec.roleGrants) && spec.roleGrants.length > 0));

// Whether an apply whose writer is handed `phases` is admitted (engine/build/apply-run.js): the spec declares a grant and the writer runs
// EVERY phase. On apply the build accepts only the full list or exactly the data stage (apply-body.js refuses any other range before the
// writer), so a partial list makes no admission read even when it names security: it is refused before anything is written either way.
const admittedBuild = (spec, phases) => (phases === undefined || phases === null
  || (Array.isArray(phases) && phases.length === PHASES.length && phases.every((p, i) => p === PHASES[i])))
  && declaresGrants(spec);

// The build's reading of --language-code, over the caller's `take` (engine/support/required-ports.js portsOnUse) of its host's
// `normalizeLanguageCode`: the member is taken first, so a host that lacks it is refused by name whether or not the flag was given.
function languageReaderOver(take) {
  function parseLanguageCode(value) {
    const { normalizeLanguageCode } = take('normalizeLanguageCode');
    if (value === undefined) return undefined;
    // Shares app-spec's normalizer so the CLI flag, the App Spec field and the resolver can never
    // disagree about which LCIDs are valid.
    const lc = normalizeLanguageCode(value);
    if (lc === null) {
      throw new Error(`--language-code / --languageCode must be digits only, a positive integer LCID up to 65535 (got '${value}')`);
    }
    return lc;
  }
  return parseLanguageCode;
}

module.exports = { PHASES, STAGES, phasesForStage, stagePhasesOrResolve, resolvePhases, grantsInBuild, declaresGrants, admittedBuild, languageReaderOver };
