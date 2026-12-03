'use strict';
// The ports of the `app.plan` operation (engine/operations/app-plan.js), by port and method: data only, so the descriptor reads them
// without loading the run (engine/build/plan-run.js, which takes the same lists). Every method is on `files`, the one capability
// every plan has (an offline plan has no environment): the host's own machine, as the command line holds it.
//   files —
//     report(text) — writes `text` as it is to the command's progress stream (stderr: stdout carries the JSON result), and answers
//       what the writer answered;
//     appSourceFileErrors(spec, appDir) — the page and web resource source files the spec names that are missing from the app folder;
//     acknowledgeQuarantines(workspaceDir, raw) — the --acknowledge-quarantined-configuration value checked against the workspace's
//       quarantines, answered as the acknowledgment the build takes (it throws, with a code, when the value does not match);
//     assertConfigurationCreatesClear(workspaceDir, { spec, env, languageCode, phases, quarantineAcknowledgment }) — reads the
//       configuration create receipt and throws, with a `configuration-create-*` code, when an apply of this spec would stop on it;
//     assertLegacyConfigurationCopiesClean(workspaceDir) — throws when an earlier plugin version left a configuration copy an apply refuses
//       (may answer a promise);
//     lastApplied(workspaceDir) — the reader of the baseline an earlier apply left: where it is, resolved when this is called (it throws
//       there for a workspace it cannot name), answered as a function that reads it, parsed, or undefined when there is none (that
//       function throws on a file that cannot be read or parsed);
//     contentReaderFor(appDir) — the reader of the files under the app folder (`.` when none is given), confined to it;
//     annotateContentHashes(spec, reader) — the spec with the hash of each page and web resource source it names, read through `reader`;
//     runId() — a fresh random id: the id a build draws for its run at its start (an apply binds its approval record to it); a plan
//       draws it at the same point and discards it, so the ids drawn after it (a new chart's, a new form's) are a build's;
//     creates() — a fresh create port that sends each create as it is (engine/managed/creates-passthrough.js), handed to the build's
//       phases as a build with no root of its own makes one (the plan host refuses every create it is asked for);
//     connections(env) — the reader of the connection inventory of `env`, a function answering a promise of the connections; made
//       here, read only when a phase asks;
//     publicationBarrier() — a fresh publication barrier for the run (engine/build/writer/publication.js reads it on a halt);
//     openPlanHost(env, options?) — the start of the plan host (scripts/host/build-plan-host.js) for `env`: the host chosen, its engine
//       entry and its socket made now, answered as { make(request) }; make({ spec, workspaceDir, throttle, previewPush, getToken? })
//       makes its construction and answers { built, transport, provisionedLanguages }: the construction, the socket its pages send on
//       and the reader of the organization's provisioned languages. `options.tokens`, when the engine has a token source, signs its
//       reads with the run's own tokens; else `getToken`, when given, does.
const PLAN_PORTS = Object.freeze({
  files: Object.freeze([
    'report', 'appSourceFileErrors', 'acknowledgeQuarantines', 'assertConfigurationCreatesClear', 'assertLegacyConfigurationCopiesClean',
    'lastApplied', 'contentReaderFor', 'annotateContentHashes', 'runId', 'creates', 'connections', 'publicationBarrier', 'openPlanHost',
  ]),
});

module.exports = { PLAN_PORTS };
