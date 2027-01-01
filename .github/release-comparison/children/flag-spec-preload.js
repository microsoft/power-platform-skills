'use strict';
// Loaded (--require) into one command line to read which flags it accepts, with their hints, without running it: every script that refuses
// unknown flags hands its list to `validateFlags` before it does anything. The suite has the same probe for its own checkout
// (helpers/flag-probe-preload.js); this one works in ANY version's checkout, wherever that version keeps the function, and keeps the whole
// contract, so a value flag that became a switch, or a changed hint, is a difference too.
const fs = require('node:fs');
const Module = require('node:module');

const load = Module._load;
const seen = new WeakSet();
Module._load = function probeLoad(...args) {
  const exported = load.apply(this, args);
  if (exported && typeof exported === 'object' && !seen.has(exported) && Object.prototype.hasOwnProperty.call(exported, 'validateFlags') && typeof exported.validateFlags === 'function') {
    seen.add(exported);
    const probe = (_argv, spec = {}) => {
      fs.writeFileSync(process.env.FLAG_SPEC_OUT, JSON.stringify({ known: [...(spec.known || [])], needValue: [...(spec.needValue || [])], hints: { ...(spec.hints || {}) } }));
      process.exit(0);
    };
    Object.defineProperty(exported, 'validateFlags', { configurable: true, enumerable: true, writable: true, value: probe });
  }
  return exported;
};
