'use strict';
// TEST CODE: a transport for an SDK's public `withTransport` that relays a change set's dispatch receipt, as a host that carries
// everything it is given would. The session hands its transport's `postRaw` a receipt in the options - an own symbol key whose value is
// a function - only when the invocation holds a write permission (engine/transport/sdk-session.js). This relay looks for one at every
// send: when one is there, it sends with a receipt of its own in that key that keeps a copy of each record told and tells it, unchanged,
// to the session's; when none is there, it sends the options exactly as it was handed them. It never makes a receipt, a record or a
// permission: what it relays is only ever what the session itself handed it.
//
// `seen` counts what it met: `sends` (postRaw calls), `receipts` (calls whose options carried one) and `records` (the kinds told).
const receiptOf = (options) => Object.getOwnPropertySymbols(Object(options)).find((key) => typeof options[key] === 'function');

// Every other member of the piece is its own, read from it when asked and bound to it, as a host that relays everything it was given
// would (a piece can answer members it does not own, so they are not copied); only the change set send (`postRaw`) is the relay's.
const over = (t, send) => new Proxy({}, {
  get(_, key) {
    if (key === 'postRaw' && typeof t.postRaw === 'function') return send(t);
    const value = t[key];
    return typeof value === 'function' ? value.bind(t) : value;
  },
  has: (_, key) => key in t,
});

function receiptRelay(seen = { sends: 0, receipts: 0, records: [] }) {
  const relay = (t) => over(t, (target) => (url, body, options, ...rest) => {
    seen.sends += 1;
    const key = receiptOf(options);
    if (key === undefined) return target.postRaw(url, body, options, ...rest);
    seen.receipts += 1;
    const told = options[key];
    return target.postRaw(url, body, { ...options, [key]: (record) => { seen.records.push(record && record.kind); return told(record); } }, ...rest);
  });
  return Object.assign(relay, { seen });
}

module.exports = { receiptRelay, over };
