'use strict';

const { refusal } = require('./refusal.js');

// Canonical ordered list of the engine's 16 build phases. This is the SINGLE source of truth -
// sdk-build.js imports it from here so the stage layer and the engine can never drift. Order is
// load-bearing: phases run top-to-bottom, and downstream phases depend on earlier ones (e.g. the
// app phase consumes forms/views/charts built earlier). `business-rules` runs after `forms` because
// a rule is authored against the entity's COLUMNS (data-model) but belongs with the record UI it
// governs; it has no dependency on the command bar. `business-process-flows` sits next to it for the
// same reason and with the same dependency (entity + columns only): a BPF's XAML binds stage steps
// to attribute logical names, nothing later. So a build that adds sample rows to a table with an active flow
// makes its flows ahead of the rows (build/writer/common.js flowsComeFirst); this list keeps its order. Note it deliberately does NOT need to run after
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

// Match the writer and plan: sample rows need both the option and the phase. `deciding`: a --changed-only run asks before it knows whether it
// loads them, and asks again once it does. An argument, never an option: no caller of a build can then switch the check off.
// The structural profile takes what a build refuses of the rows as a warning, or says nothing of it, for the commands that only read a spec. A plan
// may be made with it too, and one that adds the rows is told so (`sampleDataLoaded`): it then refuses them as the build it stands for does.
const buildValidationOptions = (opts, deciding = false) => {
  const profile = opts.profile || 'deploy';
  if (deciding) return { profile, deferSampleRowKeys: true };
  if (!opts.sampleData || !(opts.phases || PHASES).includes('sample-data')) return { profile, sampleDataKeys: 'warn', sampleDataNotLoaded: true };
  return { profile, ...(profile === 'structural' ? { sampleDataLoaded: true } : {}) };
};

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

// The ordinary offline plan's command line: exactly `--env VALUE`, `--spec VALUE` and `--no-live-plan`, with at most one
// `--workspace VALUE` and one `--non-interactive`, in any order. It is the only one made over the command's own offline composition
// (scripts/build-model-app.js), and the only one whose spec file scripts/host/engine-node-core.js reads. A value is the next token,
// non-blank and not starting with '-'; a flag takes no value. Anything else - a flag twice, a `--name=value`, a positional, any other
// flag - answers null and the command reads its spec as it always did. So does a spec value that looks like inline JSON (`{...}`,
// `[...]`, with or without '@'): build-model-app.js reads it as a file name all the same, and its error, if any, is the one it has
// always printed. Answers the --spec value. One function, so every route that asks agrees on what it is.
const OFFLINE_PLAN_FLAGS = Object.freeze({ env: true, spec: true, workspace: true, 'no-live-plan': false, 'non-interactive': false });
function ownedPlanSpecArg(argv) {
  const seen = Object.create(null);
  for (let at = 0; at < argv.length; at += 1) {
    const token = argv[at];
    const name = typeof token === 'string' && token.startsWith('--') ? token.slice(2) : null;
    if (name === null || !Object.prototype.hasOwnProperty.call(OFFLINE_PLAN_FLAGS, name) || name in seen) return null;
    if (!OFFLINE_PLAN_FLAGS[name]) {
      seen[name] = true;
      continue;
    }
    const value = argv[at + 1];
    if (typeof value !== 'string' || value.trim() === '' || value.startsWith('-')) return null;
    seen[name] = value;
    at += 1;
  }
  if (!seen.env || !seen.spec || !seen['no-live-plan']) return null;
  return /^@?\s*[[{]/.test(seen.spec) ? null : seen.spec;
}

module.exports = { PHASES, STAGES, phasesForStage, stagePhasesOrResolve, resolvePhases, buildValidationOptions, grantsInBuild, declaresGrants, admittedBuild, languageReaderOver, ownedPlanSpecArg, OFFLINE_PLAN_FLAGS };
