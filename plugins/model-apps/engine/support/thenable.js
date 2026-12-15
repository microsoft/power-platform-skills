'use strict';
// A value that `await` would treat as a promise: an object or function with a callable `then`.
//
// A host's seam (a page sink, a prior-data reader) may answer at once — the command line's, which reads and writes the disk
// synchronously — or later, as a host whose staging or snapshot is asynchronous does. Code that must keep the command line's
// schedule waits only for an answer that is a thenable: an `await` of a plain answer still adds a promise turn, which moves every
// microtask the seam scheduled (a replayed read, a write's completion) before the code that follows it, where the command line
// ran that code first.

function isThenable(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
}

module.exports = { isThenable };
