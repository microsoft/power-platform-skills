'use strict';
// The vendored SDK's hosted core (vendor/cds-maker-sdk.core.cjs), loaded under Node.
//
// pcf ships the core alone, not model-apps' Node adapters file: pcf opens no workspace (so it needs no file-system store) and
// compiles no page (so it needs no compiler loader), and the core requires no module at all. The core is built with the SDK's
// own hosting steps, so it loads with nothing installed and writes no globals; optional probes find absent values (at load it
// looks up names such as `define`, `window` and `process` and finds them absent). It reads `window`, `navigator` and the
// XML parser through the SDK's stand-in, live and only when a call needs them. Nothing is installed on the process here, and a
// host object some other code installed is left exactly as it is (tests/pcf-sdk-entry.test.js).
//
// It is required lazily (pcf-dataverse.js, from makePcfSdk), so a pcf command that never reaches Dataverse never loads it.
module.exports = require('../vendor/cds-maker-sdk.core.cjs');
