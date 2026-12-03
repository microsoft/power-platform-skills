'use strict';
// The ports of the `app.plan` operation (engine/operations/app-plan.js), by port and method: data only, so the descriptor reads them
// without loading the run (engine/build/plan-run.js, which takes the same lists). Every method is on `files`, the one capability
// every plan has (an offline plan has no environment): the host's own machine, as the command line holds it.
//   files —
//     report(text) — writes `text` as it is to the command's progress stream (stderr: stdout carries the JSON result);
//     appSourceFileErrors(spec, appDir) — the page and web resource source files the spec names that are missing from the app folder;
//     acknowledgeQuarantines(workspaceDir, raw) — the --acknowledge-quarantined-configuration value checked against the workspace's
//       quarantines, answered as the acknowledgment the build takes (it throws, with a code, when the value does not match);
//     assertConfigurationCreatesClear(workspaceDir, { spec, env, languageCode, phases, quarantineAcknowledgment }) — reads the
//       configuration create receipt and throws, with a `configuration-create-*` code, when an apply of this spec would stop on it;
//     assertLegacyConfigurationCopiesClean(workspaceDir) — throws when an earlier plugin version left a configuration copy an apply refuses
//       (may answer a promise);
//     contentReaderFor(appDir) — the reader of the files under the app folder (`.` when none is given), confined to it;
//     readLastApplied(workspaceDir) — the baseline an earlier apply left, parsed, or undefined when there is none (it throws on a file
//       that cannot be read or parsed);
//     annotateContentHashes(spec, reader) — the spec with the hash of each page and web resource source it names, read through `reader`;
//     publicationBarrier() — a fresh publication barrier for the run (engine/build/writer/publication.js reads it on a halt);
//     makePlanHost(request, options?) — the plan host's construction (scripts/host/build-plan-host.js) for `request`
//       ({ env, spec, workspaceDir, throttle, previewPush }), answered with { built, transport, provisionedLanguages }: the construction,
//       the socket its pages send on and the reader of the organization's provisioned languages. `options.tokens`, when the engine has a
//       token source, signs its reads with the run's own tokens. Once the host is made it draws one fresh id, as a build draws its run's
//       id at its start (an apply binds its approval record to it): a plan discards it, so the ids drawn after it are a build's.
const PLAN_PORTS = Object.freeze({
  files: Object.freeze([
    'report', 'appSourceFileErrors', 'acknowledgeQuarantines', 'assertConfigurationCreatesClear', 'assertLegacyConfigurationCopiesClean',
    'contentReaderFor', 'readLastApplied', 'annotateContentHashes', 'publicationBarrier', 'makePlanHost',
  ]),
});

module.exports = { PLAN_PORTS };
