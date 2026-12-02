'use strict';
// The ports of the `solution.settings` operation (engine/operations/solution-settings.js), by port and method: data only, so the
// descriptor reads them without loading the run (engine/features/solution/settings-run.js, which takes the same lists).
//   environment — the platform and pac, as the host holds them:
//     sdkFirst(env, plan) — the SDK first and pac on its refusal (the host's lib/sdk-first.js, with the run's own seams);
//     httpClient(env, observe?) — the run's client for `env`: the three solution actions sent once (settings-transport.js longActionHandlers);
//     readJobLogFailure(env, importJobId) — the reason a failed import's job log gives, or null (read once, never a failure of its own);
//     readCleanupWarnings(error) — the SDK's warnings of what it could not clean up, carried on its error;
//     templateThroughPac({ packagePath } | { packageBase64 }, refusal) and importThroughPac(request, sanitize, refusal) — pac's answer;
//     newImportJobId() — the id the import job is created with; tokens() — the live set of the access tokens the run has sent;
//     pathname(url) — a URL's path, as the URL parser reads it (it throws for what is not a URL).
//   files — the local files:
//     checkOutTarget(outPath, force) — refuses an out file that is there (without force) or not a plain file;
//     inspectPackage(path, { withBytes }) → { base64? } — the package checked (a zip, of a size the platform takes) and read;
//     readSettingsBytes(path) — the settings file checked (a plain file, of a size the run reads) and read, as bytes;
//     writeOut(path, text, { encoding, exclusive, onWarning }) — the template written in one step (exclusive: only where nothing is).
const SETTINGS_PORTS = Object.freeze({
  environment: Object.freeze(['sdkFirst', 'httpClient', 'readJobLogFailure', 'readCleanupWarnings', 'templateThroughPac', 'importThroughPac', 'newImportJobId', 'tokens', 'pathname']),
  files: Object.freeze(['checkOutTarget', 'inspectPackage', 'readSettingsBytes', 'writeOut']),
});

module.exports = { SETTINGS_PORTS };