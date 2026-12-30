'use strict';
// The ports of the `solution.settings` operation (engine/operations/solution-settings.js), by port and method: data only, so the
// descriptor reads them without loading the run (engine/features/solution/settings-run.js, which takes the same lists).
//   environment - the platform and pac, as the host holds them:
//     sdkFirst(env, plan) - the SDK first and pac on its refusal (the host's host/sdk-first.js, with the run's own seams);
//     httpClient(env, observe?) - the run's client for `env`: the three solution actions sent once (settings-transport.js longActionHandlers);
//     readJobLogFailure(env, importJobId) - the reason a failed import's job log gives, or null (read once, never a failure of its own);
//     readCleanupWarnings(error) - the SDK's warnings of what it could not clean up, carried on its error;
//     templateThroughPac({ packagePath } | { packageBase64 }, refusal) and importThroughPac(request, sanitize, refusal) - pac's answer;
//     newImportJobId() - the id the import job is created with; tokens() - the live Set of the access tokens the run has sent (the
//       same Set object the host adds to as it gives its clients tokens; asked once per command, after the file preflights; anything
//       but a Set is refused before the environment is asked anything: the error carries PORT_REFUSED);
//     pathname(url) - a URL's path, as the URL parser reads it (it throws for what is not a URL).
//   files - the local files; each may answer a promise, which the run awaits (a rejection is that step's failure - a refused
//   preflight before anything is sent or written, a refused write before success is reported):
//     checkOutTarget(outPath, force) - refuses an out file that is there (without force) or not a plain file;
//     inspectPackage(path, { withBytes }) -> { base64? } - the package checked (a zip, of a size the platform takes) and read;
//     readSettingsBytes(path) - the settings file checked (a plain file, of a size the run reads) and read, as bytes - or as
//       { bytes, text }, where the host decoded the bytes itself as Buffer#toString('utf8') does (the engine's own decoder is used otherwise);
//     writeOut(path, text, { encoding, exclusive, onWarning }) - the template written in one step (exclusive: only where nothing is).
const SETTINGS_PORTS = Object.freeze({
  environment: Object.freeze(['sdkFirst', 'httpClient', 'readJobLogFailure', 'readCleanupWarnings', 'templateThroughPac', 'importThroughPac', 'newImportJobId', 'tokens', 'pathname']),
  files: Object.freeze(['checkOutTarget', 'inspectPackage', 'readSettingsBytes', 'writeOut']),
});

// Marks the run's refusal of a port that answered what the contract does not allow (today: tokens() not a Set), so the descriptor
// answers it as CAPABILITY_UNAVAILABLE rather than as the run's own failure. A registered symbol, so a copy of this module in another
// realm marks the same way.
const PORT_REFUSED = Symbol.for('model-apps.solution-settings.port-refused');

module.exports = { SETTINGS_PORTS, PORT_REFUSED };