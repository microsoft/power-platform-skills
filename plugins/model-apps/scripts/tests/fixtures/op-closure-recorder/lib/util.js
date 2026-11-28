'use strict';
// The fixture's library (op-closure.test.js, the recorder's own checks): one function per caller, so which operation a call is counted
// for is visible.
function used(a, b) { return a + b; }
used.tag = 'own property';
function innerOnly() { return 'inner'; }
function madeOnly() { return 'made'; }
function externalOnly() { return 'external'; }
class Box { constructor(v) { this.v = v; } }

module.exports = { used, innerOnly, madeOnly, externalOnly, Box };
// A frozen member: a Proxy must hand it back unchanged, so its calls cannot be seen (the recorder reports it as blind).
Object.defineProperty(module.exports, 'frozen', { value: function frozen() { return 'frozen'; }, enumerable: true, writable: false, configurable: false });
