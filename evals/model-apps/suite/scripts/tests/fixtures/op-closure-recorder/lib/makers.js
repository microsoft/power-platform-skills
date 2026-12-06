'use strict';
// The fixture's port makers (run.js lists them as `portMakers`). Making a port is the host's work, so the maker's own call and the
// adapter constructor it is listed as wrapping are excused; each other maker here puts work somewhere a measurement must still see it.
const util = require('./util.js');
const { createAdapter, createChattyAdapter } = require('./adapter.js');

// Clean: the maker and the one adapter it wraps; nothing is charged for the make.
function cleanPort() { return createAdapter(); }
// Work placed inside a maker; it also calls an adapter that another maker is listed as wrapping, not this one.
function busyPort() { util.inMaker(); return createAdapter(); }
// The adapter it wraps is excused, but what that adapter calls in turn is not.
function chattyPort() { return createChattyAdapter(); }
// A lazy require of another module, and a call into it, while the maker runs.
function lazyPort() { require('./lazy.js').lazyWork(); return Object.freeze({}); }
// A made port whose method crosses an export: frozen, so it cannot be wrapped in place.
function frozenPort() { return Object.freeze({ read: () => util.inFrozenMethod() }); }
// The same with methods that could be wrapped in place: an own configurable one, an inherited one, one on a nested object.
function openPort() {
  const port = Object.create({ inherited() { return util.inInheritedMethod(); } });
  Object.defineProperty(port, 'read', { configurable: true, enumerable: true, writable: true, value: () => util.inOpenMethod() });
  port.nested = { read: () => util.inNestedMethod() };
  return port;
}
// Runs what its caller supplied while it makes the port: an accessor and a callback.
function takesPort(options) {
  const { now, onMake } = options;
  onMake();
  return Object.freeze({ now });
}

// Reads an option its caller handed it, as filesPort reads `fs`, and makes the adapter it wraps. A caller's accessor that calls the same
// constructor — at once, or queued and run after the maker returned — is the caller's call, not the maker's.
function readsPort(options) { const { fs } = options; return createAdapter(fs); }
// Calls the adapter it wraps only after it has returned (queued): the make window is over by then.
function deferPort() { queueMicrotask(() => createAdapter()); return Object.freeze({}); }

module.exports = { cleanPort, busyPort, chattyPort, lazyPort, frozenPort, openPort, takesPort, readsPort, deferPort };
