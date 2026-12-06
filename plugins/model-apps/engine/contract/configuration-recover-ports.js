'use strict';
// The ports of the `configuration.recover` operation (engine/operations/configuration-recover.js), by port and method: data only, so the
// descriptor reads them without loading the run (engine/features/configuration/configuration-recovery-run.js, whose host has exactly these
// members; the Node host is scripts/host/configuration-recovery-node.js).
//   environment — the platform, as the host holds it (the one port: the Node host binds an operation's methods on its environment):
//     artifacts, bindings, plan, state, recovery — () => the configuration modules the command reads rows, plans, receipts and recovery
//       decisions with (configuration-artifacts, -create-bindings, -create-plan, -create-state, -create-recovery), each member read off
//       the module at its use;
//     kindTable, receiptKindTable — () => the create plan's two kind tables;
//     halt, readJsonArg, dataverseOrigin, migrateAppSpec, appUniqueName, withAppBuildLease, buildLockName, readOnlyHttpClient,
//       isRestrictedSolution, guardDeclarationsOf, legacyConfigurationArtifacts, checkLegacyConfigurationPair, isLegacyCopyRefusal,
//       hasUnsyncedEdits, disposeSdk — the host's functions of those names (the build's own: the App Spec read and migration, the app's
//       build lease, the GET-only client wrapper, the legacy workspace copies' check, the SDK's unsynced-edit compare and its disposal),
//       save guardDeclarationsOf, which is configuration-create-guard's createDeclarationsOf: renamed as a port, because a port method
//       named create<Something> is read as a create by the create register's scan (engine/contract/create-kinds.json), and this one
//       only lists what the App Spec declares;
//     resolvePath, joinPath, dirname, basename — the platform's path work, each handed one producer of its arguments (`() => [...args]`),
//       which it calls only once it has taken its platform's function;
//     draftKinds — () => the SDK artifact type of the two receipt root kinds whose workspace copy a build fetches over (Custom API,
//       duplicate rule), read from the kind table by the host once;
//     exists(path), readText(file), readdirRecursive(dir) — the local disk, read only (readText throws as a file read does, its `code`
//       kept; readdirRecursive answers every entry name below dir and throws as a listing does);
//     workspaceStorage(dir), readOnlySdk(storage, origin) — the build's workspace storage, and an SDK over it that can only compare a
//       copy with its snapshot (every write, delete and request refused);
//     httpClient(origin) — the default Dataverse client (its token is the host's), which the operation hands the rules as the client of a
//       caller that hands none.
// The command sends GETs only (every client is wrapped by readOnlyHttpClient before use); what it writes is local: the receipt, a
// quarantine pair and the build lease's lock, all through the configuration modules and withAppBuildLease. Its warnings are the
// operation's own `warn`, not a port.
const CONFIGURATION_RECOVER_PORTS = Object.freeze({
  environment: Object.freeze([
    'artifacts', 'bindings', 'plan', 'state', 'recovery', 'kindTable', 'receiptKindTable',
    'halt', 'readJsonArg', 'dataverseOrigin', 'migrateAppSpec', 'appUniqueName', 'withAppBuildLease', 'buildLockName', 'readOnlyHttpClient',
    'isRestrictedSolution', 'guardDeclarationsOf', 'legacyConfigurationArtifacts', 'checkLegacyConfigurationPair', 'isLegacyCopyRefusal',
    'hasUnsyncedEdits', 'disposeSdk',
    'resolvePath', 'joinPath', 'dirname', 'basename', 'draftKinds', 'exists', 'readText', 'readdirRecursive',
    'workspaceStorage', 'readOnlySdk', 'httpClient',
  ]),
});

// The command's flags, every one it knows (engine/features/configuration/configuration-recovery-arguments.js FLAG_RULES), and the input
// each is to the operation: its name in camelCase (--app-dir is appDir) save --spec, which is specFile, because the command reads the App
// Spec from the file it names and an operation's `spec` is an admitted App Spec, which this one does not take.
const CONFIGURATION_RECOVER_FLAGS = Object.freeze(['app-dir', 'spec', 'workspace', 'env', 'unit', 'resolution', 'approval-token',
  'accept-current-private-state', 'acknowledge-unknown-dispatch', 'quarantine-id', 'deployment-settings', 'language-code']);
// The flags that carry a value (a string); the other two are switches, which the command only ever reads given bare (true).
const CONFIGURATION_RECOVER_VALUE_FLAGS = Object.freeze(['app-dir', 'spec', 'workspace', 'env', 'unit', 'resolution', 'approval-token',
  'quarantine-id', 'deployment-settings', 'language-code']);
const recoverInputName = (flag) => (flag === 'spec' ? 'specFile' : flag.replace(/-([a-z])/g, (_, c) => c.toUpperCase()));

module.exports = { CONFIGURATION_RECOVER_PORTS, CONFIGURATION_RECOVER_FLAGS, CONFIGURATION_RECOVER_VALUE_FLAGS, recoverInputName };
