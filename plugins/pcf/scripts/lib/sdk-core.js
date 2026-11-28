'use strict';
// The vendored SDK's hosted core (vendor/cds-maker-sdk.v2.core.cjs), loaded under Node.
//
// pcf ships the core alone, not model-apps' Node adapters file: pcf opens no workspace (so it needs no file-system store) and
// compiles no page (so it needs no compiler loader), and the core requires no module at all. What the core does need is the
// host bootstrap its HOSTING.md lists, installed BEFORE it loads: it reads `window` while it loads. Node already has `process`,
// timers, Web Crypto (`globalThis.crypto`), `URL` and `URLSearchParams`; it has no `window`, so a
// headless one is installed here — the same members the SDK's own bare-host test installs (listeners, `location`, animation
// frames, `navigator`) and nothing else. A `window` some other code installed first is left exactly as it is.
//
// The install is a global write, made once per process and only when this module is first required (pcf-dataverse.js requires
// it lazily, from makePcfSdk), so a pcf command that never reaches Dataverse never installs it.
if (typeof globalThis.window === 'undefined') {
  const noop = () => undefined;
  globalThis.window = {
    addEventListener: noop,
    removeEventListener: noop,
    location: { href: 'https://localhost/', origin: 'https://localhost', protocol: 'https:', host: 'localhost', hostname: 'localhost', pathname: '/', search: '', hash: '' },
    requestAnimationFrame: (callback) => setTimeout(callback, 0),
    cancelAnimationFrame: (handle) => clearTimeout(handle),
    navigator: globalThis.navigator || { userAgent: 'node', language: 'en-US', languages: ['en-US'] },
  };
}

module.exports = require('../vendor/cds-maker-sdk.v2.core.cjs');
