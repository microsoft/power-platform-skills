'use strict';
const SHIPPED_PLUGIN_COMMIT = '91e5124e714a784608f0589fa61571df224e3bcb';
// The key of the identity's runtime label, written once for the suite (the engine's one stored-identity key list holds it too).
const LABEL_KEY = 'sdkRuntime';

// The compiler identity recorded by the released plugin used for this fixture (plugin commit SHIPPED_PLUGIN_COMMIT),
// field for field, as its page turns store it inside their request hash: engine/features/pages/compiler-identity.js bundledCompilerIdentity
// at that commit, over its committed scripts/vendor provenance. Its runtime label (LABEL_KEY) is a field this plugin no longer gives a
// new turn; it stays here, and in the provenance's `identityAliases`, because a turn paused under that build hashed it. Written down once,
// from that build, so a test can hold the vendored provenance's alias to it rather than to itself.
const SHIPPED_IDENTITY = Object.freeze({
  kind: 'bundled',
  [LABEL_KEY]: 'v2',
  sdkCoreSha256: 'ffb551beb36d153c137d141fad90e2043f1f220c961adedd3a54c9f9f941e413',
  sdkNodeSha256: '77b953eb3f5f2f87cebcc827db6bc63fcdbbe813535cbc4b6fea5922adc08bf0',
  typescriptVersion: '5.8.3',
  typescriptSha256: '6f644c10d4e37e1a09df6e0ac2db430b22e55808750207aae6ae60f448e918f1',
});

module.exports = { LABEL_KEY, SHIPPED_IDENTITY, SHIPPED_PLUGIN_COMMIT };
