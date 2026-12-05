'use strict';
// The SDK bundle the plugin runs on: the vendored SDK — the hosted core (vendor/cds-maker-sdk.v2.core.cjs, which requires
// nothing) and its Node adapters (vendor/cds-maker-sdk.node.cjs: the file-system workspace store and the compiler loader) —
// with the v1 call shape the plugin's callers still use, `createMakerSdk(options)`, rebuilt over it by the compatibility entry
// (engine/transport/sdk-facade.js).
//
// Load order matters under Node: the core reads `window` while it loads (the core expects its host to put a headless `window` on the
// host), and the adapters file installs that `window` before it requires the core. So the adapters are required FIRST.
//
// Every other export is the core's or the adapters' own — the error classes above all — so an `instanceof SdkError` in the plugin
// and the errors the SDK throws come from the same file (the adapters re-use the core's errors). The retired v1 bundle is no longer
// vendored, and nothing may load an SDK bundle of that name; scripts/tests/sdk-retired-bundle-not-loaded.test.js fails if a module does.
//
// The compatibility entry is engine code and gets no Node API of its own, so the host's WHATWG URL parser (the same-origin check
// on a server-supplied next-page link) is passed in here. No timer: the host's HTTP client is the one layer that re-sends a
// deadlock victim (host/sdk-http-client.js), so the entry and the SDK below it send each request once.
const nodeAdapters = require('../vendor/cds-maker-sdk.node.cjs');
const core = require('../vendor/cds-maker-sdk.v2.core.cjs');
const { createCompatMakerSdkFactory } = require('../../engine/transport/sdk-facade.js');

const createMakerSdk = createCompatMakerSdkFactory(core, { parseUrl: (text) => new URL(text) });

module.exports = { ...core, ...nodeAdapters, createMakerSdk };
