'use strict';
// The `cancel` port for a Node host (engine/ports/cancel.js defines it). Two sources:
//   createNodeCancel()             the engine's own plain-JavaScript controller, { signal, cancel() } — re-exported so a host
//                                  has one implementation, not a second one with its own ordering rules;
//   cancelFromAbortSignal(signal)  a Node/WHATWG AbortSignal seen as the port, for a host that already cancels with one (a
//                                  process signal handler, a request that went away). See
//                                  https://nodejs.org/api/globals.html#class-abortsignal

const { addAbortListener } = require('node:events');
const { createCancelController } = require('../../../engine/ports/cancel.js');

const createNodeCancel = () => createCancelController();

/**
 * @param {AbortSignal} abortSignal
 * @returns {{ isCancelled(): boolean, subscribe(fn: () => void): () => void }}
 */
function cancelFromAbortSignal(abortSignal) {
  if (!abortSignal || typeof abortSignal.addEventListener !== 'function' || typeof abortSignal.aborted !== 'boolean') {
    throw new TypeError('cancelFromAbortSignal: an AbortSignal is needed');
  }
  return Object.freeze({
    isCancelled: () => abortSignal.aborted,
    subscribe(fn) {
      if (typeof fn !== 'function') throw new TypeError('cancel.subscribe: the listener is a function');
      // The port tells a late subscriber at once, synchronously, so a check-then-subscribe gap cannot miss a cancellation;
      // an AbortSignal that has already fired never fires 'abort' again, so that case is answered here.
      if (abortSignal.aborted) {
        fn();
        return () => {};
      }
      const state = { told: false };
      const listener = () => {
        if (state.told) return;
        state.told = true;
        fn();
      };
      // events.addAbortListener, not addEventListener: an 'abort' listener registered earlier by anyone holding the signal can
      // call event.stopImmediatePropagation() and keep every later listener from running, which would leave a send or a sleep
      // waiting on a cancellation that already happened. addAbortListener is told even then, and answers a Disposable that
      // removes exactly this listener. See https://nodejs.org/api/events.html#eventsaddabortlistenersignal-listener
      const disposable = addAbortListener(abortSignal, listener);
      return () => { state.told = true; disposable[Symbol.dispose](); };
    },
  });
}

module.exports = { createNodeCancel, cancelFromAbortSignal };
