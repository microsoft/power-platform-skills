'use strict';
// The SDK bundle the plugin runs on: the vendored SDK - the hosted core (vendor/cds-maker-sdk.core.cjs, which requires
// nothing) and its Node adapters (vendor/cds-maker-sdk.node.cjs: the file-system workspace store and the compiler loader) -
// with the retired SDK's call shape the plugin's callers still use, `createMakerSdk(options)`, rebuilt over it by the compatibility entry
// (engine/transport/sdk-facade.js).
//
// Load order: the adapters are required first, as they always were. The core no longer needs it - it is built with the SDK's own
// hosting steps, so it loads with nothing installed and writes no globals (optional probes find absent values) - but keeping the
// order keeps the moment each file is evaluated (and so any environment read at load) where it was.
//
// Every other export is the core's or the adapters' own - the error classes above all - so an `instanceof SdkError` in the plugin
// and the errors the SDK throws come from the same file (the adapters re-use the core's errors). The retired v1 bundle is no longer
// vendored, and nothing may load an SDK bundle of that name; scripts/tests/sdk-retired-bundle-not-loaded.test.js fails if a module does.
//
// The compatibility entry is engine code and gets no Node API of its own, so the host's WHATWG URL parser (the same-origin check
// on a server-supplied next-page link) is passed in here. No timer: the host's HTTP client is the one layer that re-sends a
// deadlock victim (host/sdk-http-client.js), so the entry and the SDK below it send each request once.
//
// No SDK host functions (engine/transport/sdk-host.js) are handed over here, on purpose: an embedding host's native run, which may have
// no URL, crypto or timer global, is handed all four (engine/index.js passes their maker to the factory, engine/native-views.js hands
// them to each connection), but on Node each one would change what the command line does - nor does the command line's own native run
// get them (scripts/host/engine-node-core.js makes its engine with no maker; tests/cli-sdk-defaults.test.js holds it). An injected
// `randomUUID` becomes the source of EVERY id the SDK mints, the form model's internal ids too (it otherwise draws those from
// Math.random), so a build draws more ids from crypto; the clock port's `sleep` ends at a wall-clock deadline where the SDK's own timer
// ends when the timer fires; a `now` makes the SDK read the clock where it otherwise reads `new Date`; and a `parseUrl` that is not the
// SDK's own turns off its check that an IPv6 instance host is written canonically. The command line keeps the SDK's own four until
// that change is made on purpose.
const nodeAdapters = require('../vendor/cds-maker-sdk.node.cjs');
const core = require('../vendor/cds-maker-sdk.core.cjs');
const { createMakerSdkFactory } = require('../../engine/transport/sdk-facade.js');

const createMakerSdk = createMakerSdkFactory(core, { parseUrl: (text) => new URL(text) });

module.exports = { ...core, ...nodeAdapters, createMakerSdk };
