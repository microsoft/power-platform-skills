'use strict';
// The environment port of app.verify (engine/verify/verify-run.js): the members a host hands the verify run, by name. Data only.
//
// A verify reads the environment and, beside it, the workspace's baseline and binding store and the spec's folder - the same
// machine's - so every member is on the one port. Each is called with no receiver the run relies on, and answers as said:
//   checkWorkspace(workspaceDir)            refuses a workspace that is a link (throws); a folder that cannot be inspected throws an error
//                                           whose `reason` is 'uninspectable', which the run reads as a folder with no baseline
//   workspaceRefusal(error)                 the error the run throws for a refused workspace, as the host will recognise it
//   clientAuth(auth)                        the auth the run's HTTP client takes, made from the run's: { getToken }, { tokens } or {}; called
//                                           once, before the workspace check, so a host makes its token getter where it always made it
//   openClient(env, auth)                   the run's HTTP client for the environment; `auth` is what clientAuth answered
//   openSession(env, httpClient, prefix)    a maker SDK on a throwaway workspace named with `prefix`: { sdk, dispose() }
//   openPageBackend(env, { httpClient })    the page backend the reader reads pages through; it may answer dispose({ waitMs })
//   environmentOrigin(env)                  the environment's origin, the key of the workspace's records
//   readBaseline(workspaceDir, { environment, appUniqueName })  the build's baseline spec for that key, or a falsy answer
//   readVerifyManifest({ workspaceDir, environment, appUniqueName, solutionUniqueName })  the managed bindings recorded for that key, and
//                                           `unavailableRules`, when a build recorded business rules the environment cannot host, each as unavailable-rules.js ruleIdentity names it
//   specFolder(specPath)                    the folder a spec's relative content paths resolve against
//   isolatedReader(env, { httpClient })     the reader factory for one throwaway read (a dashboard, the theme)
//   readerHost()                            the reader's own hand-ins (READER_HOST_MEMBERS): raw functions the reader calls bare
//   verifySpec(spec, reader, options)       the comparison pass (engine/verify/verify-spec.js over the host's bindings): the report
const VERIFY_RUN_PORTS = Object.freeze([
  'checkWorkspace', 'workspaceRefusal', 'clientAuth', 'openClient', 'openSession', 'openPageBackend', 'environmentOrigin', 'readBaseline',
  'readVerifyManifest', 'specFolder', 'isolatedReader', 'readerHost', 'verifySpec',
]);

// What readerHost() answers (engine/verify/verify-reader.js `host`):
//   readTranslationLabels(sdk, solutionUniqueName, ...)  the solution's translation export, keyed by element id
//   readLiveForm / readLiveDashboard / readLiveRule / readLiveBpf  a declared artifact's live read
//   configurationCheck(sdk)                 the configuration kinds' check over that SDK: (spec, bindings, managedManifest) => findings
//   parseUrlFacts()                         the URL parser a command-state read takes
//   ambientThemeRunFor(sdk)                 the theme read's run when the caller gave none
//   setTimer(fn, delayOf) / clearTimer(timer)  a one-shot timer, for the bound on the page reads' end: the host takes its timer, then calls
//                                           delayOf() for the delay in milliseconds
const READER_HOST_MEMBERS = Object.freeze([
  'readTranslationLabels', 'readLiveForm', 'readLiveDashboard', 'readLiveRule', 'readLiveBpf', 'configurationCheck', 'parseUrlFacts',
  'ambientThemeRunFor', 'setTimer', 'clearTimer',
]);

module.exports = { VERIFY_RUN_PORTS, READER_HOST_MEMBERS };
