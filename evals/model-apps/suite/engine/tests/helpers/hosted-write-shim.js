'use strict';
// The realm side of helpers/hosted-write-host.js: runs INSIDE the hosted realm (helpers/hosted-realm.js), so the write root, its
// ports and the http port the engine calls are all made of the realm's own objects. What reaches the test's (Node) realm goes out
// as TEXT only, through `outer` — three functions the host wraps for the realm (helpers/realm-copy.js):
//   sendOut(callJson, done) → 'handed' | 'unsent'   hands one attempt to the strict fake (helpers/strict-web-api.js, port mode)
//                                                   and says, at once, whether the fake server took it; `done(outcomeJson)` comes
//                                                   later with the outcome, or `{ "rejected": message, "code": code }`;
//   cancelOut(id)                                   the attempt's cancel fired;
//   urlFields(argsJson) → factsJson | ''             the url-facts parse (helpers/node-url-facts.js) a real host gives too.
// The call crosses as JSON (its body as a list of byte values); the outcome comes back the same way and is rebuilt here, its
// body a realm Uint8Array — so no object, prototype or closure of Node's is ever in the engine's reach.
//
// DISPATCH EVIDENCE, as the Node adapter keeps it (scripts/host/node-transport.js `evidencedEngineHttp`): an attempt the fake
// server took is recorded `accepted: true, delivery: 'flushed'` AND written to the records' `dispatch/` view, exclusive-create,
// one record per attempt; an attempt refused before it left (a not-sent outcome) is `accepted: false, delivery: 'unsent'` and
// leaves no dispatch record, because nothing was sent.

const { offerBinding } = require('./offer-binding.js');

// UTF-8 by hand: the worker has no TextEncoder.
function utf8(text) {
  const out = [];
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

function outcomeOf(fields) {
  const outcome = {};
  for (const key of Object.keys(fields)) outcome[key] = key === 'body' ? Uint8Array.from(fields.body) : fields[key];
  return Object.freeze(outcome);
}

function createHostedWriteShim({ ports, cancelPorts, writeRoot, outer, origin, token, deadlineMs, maxResponseBytes, seed, start, roles }) {
  const clock = ports.createHostedClock(start === undefined ? {} : { start });
  const entropy = ports.createHostedEntropy(seed === undefined ? {} : { seed });
  const records = ports.createHostedRecords({ clock });
  const holds = records.view('holds');
  const dispatch = records.view('dispatch');
  const cancel = cancelPorts.createCancelController();
  const binding = offerBinding();
  const attempts = [];
  const written = [];

  const tokens = Object.freeze({
    identity: () => 'hosted-profile',
    read: () => ({ token, expiresOn: clock.now() + 3_600_000, identity: 'hosted-profile' }),
  });
  const http = Object.freeze({
    credentials: 'engine', audiences: Object.freeze(['dataverse']), idleTimeout: false, tokens,
    send(call) {
      const offer = binding.offerOf(call);
      const n = attempts.length + 1;
      const plain = {
        id: n, method: call.method, url: call.url, headers: call.headers,
        body: call.body === undefined ? null : Array.from(call.body),
        audience: call.audience, deadlineMs: call.deadlineMs, idleMs: call.idleMs, maxResponseBytes: call.maxResponseBytes,
        freshCredential: call.freshCredential, cancelled: call.cancel.isCancelled(),
      };
      let unsubscribe = null;
      let settle = null;
      const answered = new Promise((resolve, reject) => { settle = { resolve, reject }; });
      const done = (text) => {
        if (unsubscribe) unsubscribe();
        const fields = JSON.parse(text);
        if (fields.rejected !== undefined) settle.reject(Object.assign(new Error(fields.rejected), { code: fields.code }));
        else settle.resolve(outcomeOf(fields));
      };
      const handed = outer.sendOut(JSON.stringify(plain), done) === 'handed';
      attempts.push(Object.freeze({ n, method: plain.method, url: plain.url, offer, accepted: handed, delivery: handed ? 'flushed' : 'unsent' }));
      if (handed) {
        written.push(dispatch.write(`attempt-${String(n).padStart(4, '0')}`, utf8(JSON.stringify({ method: plain.method, url: plain.url, at: clock.now() })), { ifVersion: null }));
        unsubscribe = call.cancel.subscribe(() => outer.cancelOut(n));
      }
      return answered;
    },
  });
  const evidence = { covers: (port) => port === http, attempts: () => attempts.slice(), offers: binding.offers };
  const parse = (text, base) => {
    const facts = outer.urlFields(JSON.stringify([String(text), base === undefined ? null : String(base)]));
    return facts === '' ? null : JSON.parse(facts);
  };
  const transport = {
    http, clock: clock.port, entropy: entropy.port, url: { parse }, cancel: cancel.signal,
    dataverseOrigin: (text) => (String(text).replace(/\/+$/, '') === origin ? origin : null),
    target: origin,
    makeError: (code, message) => Object.assign(new Error(message), { code }),
    deadlineMs: clock.now() + deadlineMs,
    maxResponseBytes,
  };
  const effects = { snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) };
  const root = writeRoot.createWriteRoot({ transport, evidence, effects, sources: { dataverse: { audience: 'dataverse', getToken: () => token } } });
  for (const role of roles) root.connect(role);
  const views = root.views();

  return Object.freeze({
    root, views, clock, entropy, records, holds, dispatch, cancel, transport,
    attempts: () => attempts.slice(),
    // Every dispatch record written, as one promise of the kinds the store answered ('done' each, or the run broke the rule).
    stored: () => Promise.all(written).then((answers) => answers.map((answer) => answer.kind)),
    dispatched: () => dispatch.list('').then((listed) => listed.entries.map((entry) => entry.name)),
  });
}

module.exports = { createHostedWriteShim };
