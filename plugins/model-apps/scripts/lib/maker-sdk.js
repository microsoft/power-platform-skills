'use strict';
// The bundled SDK as every script makes it: the vendored bundle (vendor/cds-maker-sdk.v2.core.cjs and its Node adapters, in the v1 call shape, host/sdk-bundle.js) with the vendored TypeScript compiler
// (host/typescript-compiler.js) as its generative-page compiler, and every decoration of engine/transport/sdk-session.js — which says what each one is
// and why, in the order it is applied. This module is that decorator's Node host: it hands it what only Node has, and nothing else.
//
// The SDK compiles a page's source itself whenever a push changes it, and without a compiler it refuses that push before
// writing anything (GENPAGE_COMPILER_UNAVAILABLE). Its bundle holds no TypeScript (the host passes one in through
// `MakerSdkOptions.typescript`), so every instance a script makes is given the vendored one here — lazily: it is unpacked and
// evaluated only when a page is compiled, so an instance that never compiles one pays nothing. Scripts require this module, never
// the bundle itself, so no instance can be made without it (tests/maker-sdk.test.js scans for a direct require). A caller can
// still pass its own `typescript` (a test's fake): an explicit option wins.
//
// `connectivity: true` is the one option this factory adds. The SDK's connection and connector reads (`listConnections`,
// `listConnectorOperations`, `getConnectorOperationSchema`) need an HttpClient that signs in to the Power Apps service
// (`powerAppsServiceClient`); a caller that asks for connectivity is given this plugin's (host/power-apps-service-client.js), built
// here so that no script wires a credential-carrying client by hand. It is opt-in because the client's token comes from an extra Azure
// CLI call and only those reads use it: an instance made without it is exactly what it was, and the SDK then refuses those three
// reads before any request (`CONNECTIVITY_NOT_CONFIGURED`). A `powerAppsServiceClient` the caller names wins, as `typescript` does. This is the only
// client the factory gives: the SDK's reads through the Power Platform API (a Test org's, and a connector's tables) need a `powerPlatformApiClient`, and the
// tables a `connectorRuntimeClient` too, which an Azure CLI token cannot back (host/sdk-first.js, "No Power Platform API client").
//
// What the Node host hands the decorator:
//   - the error: the bundle's SdkError, which the bundle rethrows as it is;
//   - the url port: lib/contract-host.js parseUrlFacts (WHATWG `URL`, read once into plain facts);
//   - the token redaction: lib/output-redaction.js redactOutput — the access tokens this process obtained, taken out of every text the
//     workspace storage is asked to write;
//   - the leftover lister: host/workspace-configuration-memory.js legacyCopyFolders — the sensitive folders of a workspace still holding
//     files an earlier plugin version wrote (names only, never content); the warning goes to stderr as every script's warnings do;
//   - the client theme read policy (host/app-theme-reads.js, scoped by each request's view), required only for a caller that asks for
//     `themeReads` (the build and verify; the download takes the explicit route, engine/gates/session-root.js);
//   - the Power Apps service client, required only for a caller that asks for `connectivity`: it pulls in the Azure CLI token code,
//     which an instance that never reads connections does not need.
// The decorator is made once per process, so the legacy-copy warning is given once per workspace folder per process: a build makes
// several SDKs over one folder, and the maker needs the warning once, not once per instance.
const bundle = require('../host/sdk-bundle.js');
const { loadVendoredTypeScript } = require('../host/typescript-compiler.js');
const { parseUrlFacts } = require('./contract-host.js');
const { createSessionDecorator } = require('../../engine/transport/sdk-session.js');
const { redactOutput } = require('./output-redaction.js');
const { legacyCopyFolders } = require('../host/workspace-configuration-memory.js');

const session = createSessionDecorator({
  makeError: (code, message) => new bundle.SdkError(code, message),
  loadCompiler: loadVendoredTypeScript,
  parseUrl: parseUrlFacts,
  redact: (text) => redactOutput(text),
  listLegacyCopies: legacyCopyFolders,
  warn: (text) => process.stderr.write(`WARNING: ${text}\n`),
  loadThemeReads: () => require('../host/app-theme-reads.js'),
  createServiceClient: () => require('../host/power-apps-service-client.js').createPowerAppsServiceClient(),
});

// `create` with every decoration (a seam for the test: the bundle's own exports are read-only). The `connectivity` and `themeReads`
// requests themselves are the factory's, never the SDK's.
const withVendoredCompiler = (create) => session.decorate(create);

module.exports = { ...bundle, createMakerSdk: withVendoredCompiler(bundle.createMakerSdk), withVendoredCompiler };