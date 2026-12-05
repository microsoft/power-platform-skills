'use strict';
// The write root's reader of each attempt's logical send, as a test's evidence double binds it: once, to a function, answering
// with the reader it kept, as the Node adapter's evidence does (scripts/host/node-transport.js `evidencedEngineHttp` `offers`), so
// a root made over a double is held to the same binding a root over the real adapter is. `offerOf(call)` asks the bound reader at
// a port call's entry, as the adapter does first in its send: the logical send's token, or null when the root named none for it.
function offerBinding() {
  let take = null;
  return {
    offers(fn) {
      if (typeof fn !== 'function' || take !== null) throw new TypeError('the reader of each attempt\'s logical send is registered once');
      take = fn;
      return fn;
    },
    offerOf: (call) => (take === null ? null : take(call)),
  };
}

module.exports = { offerBinding };
