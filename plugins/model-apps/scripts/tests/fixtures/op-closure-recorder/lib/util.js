'use strict';
// The fixture's library (op-closure.test.js, the recorder's own checks): one function per caller, so which operation a call is counted
// for is visible.
function used(a, b) { return a + b; }
used.tag = 'own property';
function innerOnly() { return 'inner'; }
function madeOnly() { return 'made'; }
function externalOnly() { return 'external'; }
class Box { constructor(v) { this.v = v; } }
// One per place a port maker's control (makers.js) puts work, so which place a measurement charges is visible.
const marker = (name) => () => name;
const inMaker = marker('inMaker');
const inAdapter = marker('inAdapter');
const adapterRead = marker('adapterRead');
const inFrozenMethod = marker('inFrozenMethod');
const inOpenMethod = marker('inOpenMethod');
const inInheritedMethod = marker('inInheritedMethod');
const inNestedMethod = marker('inNestedMethod');
const inCallerGetter = marker('inCallerGetter');
const inCallerCallback = marker('inCallerCallback');
const atCompositionLoad = marker('atCompositionLoad');
const clientOnly = marker('clientOnly');

module.exports = {
  used, innerOnly, madeOnly, externalOnly, Box, inMaker, inAdapter, adapterRead, inFrozenMethod, inOpenMethod, inInheritedMethod, inNestedMethod,
  inCallerGetter, inCallerCallback, atCompositionLoad, clientOnly,
};
// A frozen member: a Proxy must hand it back unchanged, so its calls cannot be seen (the recorder reports it as blind).
Object.defineProperty(module.exports, 'frozen', { value: function frozen() { return 'frozen'; }, enumerable: true, writable: false, configurable: false });
