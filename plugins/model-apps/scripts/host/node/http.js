'use strict';
// The `http` port for a Node host (engine/ports/http.js defines it): one attempt per send, over Node's own http/https client.
//
// How it holds the attempt, and where the host must look elsewhere:
//   - It owns the attempt through connection acquisition: the request and its body are handed to Node only once a CONNECTED
//     socket is assigned to it (a pooled one, or a new one after its connect and, for TLS, its handshake), and the live
//     cancellation and deadline are checked at that moment. A request that waits in Node's agent queue, or for a lookup or a
//     connect, holds no body bytes inside Node, and one that is cancelled or out of time meanwhile is never written.
//   - Body-size limits are applied to the message content: a HEAD, a 1xx, a 204 or a 304 that declares a length has no body.
//     The budget counts what this adapter holds; the outcome check's own copy of a reply is not counted (a peak of two copies).
//   - The runtime's own configuration can route requests through a proxy (Node's NODE_USE_ENV_PROXY with the default agents),
//     and its default agents trust the runtime's CA store (NODE_EXTRA_CA_CERTS included); this adapter changes neither.
// The Node host as a whole has more gates before it serves the hosting mode: storage lifecycle, accounting and clean-up (see the
// top of storage.js), physical records and authority — real leases on the volume and the service's own scoped, single-use claim
// with a fenced sender, not the in-memory fakes the contracts are tested against — and closing an adapter to new sends at the
// invocation boundary.
//
// The command line uses it in the 'engine' credential shape, through scripts/host/node-transport.js: the plugin's HTTP policy
// (engine/transport/http-client.js) signs, and engine/transport/legacy-request.js gives the policy the answer shape it reads.
// For that use the adapter keeps, outside every outcome, the words Node's own request client gave a failure (failureWords
// in node/http-failures.js), so the command line can print the failure as it always has: an outcome itself never carries free text.
// One adapter is made per invocation: for that invocation's pinned credential binding (in the 'host' shape) and with that
// invocation's byte budget. What it adds to the bare client is what only a host can do inside the attempt:
//   - the call is checked and taken in one read (takeSendCall) before the first suspension: method, URL, audience, deadline,
//     limit, header lists and body bytes are copied then, and only that copy is used — so a change the caller makes while the
//     signer is awaited reaches nothing. A call that breaks the contract is not-sent 'other', never a throw;
//   - the origin must be allow-listed for the audience (allowedTarget), with the url port's WHATWG parser;
//   - in the 'host' credential shape the host's signer supplies the Authorization header for the binding this adapter was made
//     for (taken once at construction by takeCredentialBinding, and that frozen copy is what the signer is handed — never a
//     second read of the host's object), so JavaScript in the engine never holds the signing credential. The allow-list and
//     the agents are read once at construction too;
//     in the 'engine' shape the engine's one bearer header is passed through;
//   - the WHOLE attempt races cancellation and the absolute deadline, the signer's wait included: once either has decided the
//     outcome a signer that answers late is ignored, and nothing is sent. When the signer answers — a header, nothing, a
//     rejection or a throw — cancellation and the deadline are judged first, and only then the answer;
//   - once a send settles it holds none of its bytes: the listeners handed to code the adapter does not control (the signer's
//     promise, the cancel port) close over a small ticket that settling empties (see signerContinuation), so a signer that
//     answers late, or never, keeps neither the body nor the headers alive;
//   - the reply is cut off as soon as it passes maxResponseBytes (at once, when its Content-Length already does);
//   - one byte budget, `maxInFlightBytes`, covers the bytes THIS ADAPTER holds for every send in flight on it: a request's bytes
//     are reserved before they are copied (a body the budget cannot hold is not-sent 'too-large'), and released if the copy
//     fails or the send settles. It does not count what Node buffers by itself — socket buffers once the request is written —
//     nor the outcome check's own copy of a reply (see above). A reply is
//     assembled in ONE buffer, reserved before it is filled, that grows with the bytes received: from FIRST_REPLY_CAPACITY,
//     doubling within the limits and never past a declared Content-Length — which caps it but never sizes it, so nothing is
//     allocated for bytes that have not arrived — each Node chunk copied in at once and dropped. While that buffer grows the
//     new one is reserved before the old is released (the peak is both), and a grown buffer is trimmed to the reply by one
//     reserved copy; a growth the budget cannot hold is no-answer 'too-large' during the body;
//   - the port's limits on an outcome (the answer limits it was made with — the hosted ones unless told otherwise: header names,
//     values of one name, Node's own headers counted, and the status range) are enforced inside the attempt, and every outcome is checked before it is answered, so the adapter
//     never answers what its own checker refuses;
//   - Content-Length is set from the copied body and Host from the checked URL; a caller's value for either, or for any other
//     framing header, is refused by the check. The caller's header names go out spelled as the caller spelled them, in its
//     order, then Content-Length; Node adds Host and Connection after them, as it does for any request;
//   - an advisory `idleMs` is honoured (the port declares `idleTimeout: true`) as the port defines it: Node's own socket
//     inactivity timeout, armed when the request is assigned its socket and reset by bytes arriving and by each write handed to
//     the socket (a large body goes in pieces, UPLOAD_PIECE_BYTES, so its upload is progress); it reports `timeout` and never
//     extends the absolute deadline. Without idleMs the request's timer is off (`timeout: 0`), the agent's own included;
//   - repeated response headers are kept as separate values, read from rawHeaders (Node's merged `res.headers` joins them);
//   - no redirect is followed and nothing is sent twice: Node's client does neither by itself, and no retry is added here.
//
// Not-sent or no-answer is judged by the SOCKET, never by a flag on the request. Until this request has been handed a socket,
// or while the socket it was handed is one created for it that has not finished connecting (TCP 'connect' and, for TLS, the
// handshake: 'secureConnect'), no byte of the request can have been written, so a failure is not-sent. Once the request holds
// a socket that is or was connected — fresh, a pooled keep-alive socket, or one handed over from Node's agent queue after an
// earlier request finished with it (which Node does NOT mark `reusedSocket`, and which never emits a 'connect' or
// 'secureConnect' of its own) — the request may have been read, and every failure is no-answer with its phase.
// See https://nodejs.org/api/http.html#event-socket, https://nodejs.org/api/net.html#socketconnecting and
// https://nodejs.org/api/tls.html#tlssocketgetprotocol (null before the socket connects, 'unknown' until the handshake is done).
//
// The deadline is in the clock port's domain and is re-read from it, never from a timer's own count: it is checked before
// dispatch, after the signer, immediately before the request is handed to Node on a connected socket (see the 'socket'
// listener), when the answer's headers arrive (a deadline passed by then still reports the status and headers seen), at each
// body chunk and at the end — the first outcome established wins. The check before the hand-over is the last one before bytes
// can go out, on a pooled socket, one handed over from Node's agent queue, and a new one alike: for a NEW connection Node emits
// 'socket' before the name lookup and the connect, and the request is handed over only after they finish (and, for TLS, the
// handshake), so a lookup or connect that finishes after the deadline sends nothing. While nothing arrives a timer re-reads the
// clock at least every DEADLINE_POLL_MS, so a clock that jumps forward past the deadline is noticed within that long; a clock
// that jumps back makes the wait longer, which is what an absolute deadline means. A deadline no clock reaches
// (UNREACHABLE_DEADLINE_MS or later) arms no timer at all.
//
// Deliberately not reproduced from the plugin's older request helper (host/dataverse-auth.js makeRequest): merged headers (an
// outcome keeps repeated values apart; engine/transport/legacy-request.js merges them for the policy as Node does), scrubbing a
// token out of error text (nothing here formats one), and retries (the engine's retry policy decides those). Its idle socket
// timeout is the advisory `idleMs`. This adapter adds no proxy handling of its own, and owns no agent
// or queue: requests go out on Node's default global agents (whose routing the runtime's own configuration can change, e.g.
// NODE_USE_ENV_PROXY) unless the host hands its own (`agents`), as a test does to pin the socket pool or trust a test
// certificate; waiting for a socket happens in that agent's queue, which Node owns.
//
// As Node's request client (`asNodeRequestClient: true`, set by the command line's composition, host/node-transport.js, and by
// nothing that hosts): the command line's scripts have always run on Node's request client as host/dataverse-auth.js makeRequest
// drove it, and their results — what a script prints, which request a retry loop sends again — are kept exactly. So, in that
// mode only, the adapter does what that client did where this port's hosted rules would decide otherwise:
//   - a body goes to Node in ONE write, never in pieces: the socket's inactivity timer is reset once for it, so an upload that
//     takes longer than the idle limit, however steadily the peer reads it, is a timeout (it was), and a final answer that
//     arrives before the body is out leaves Node to finish writing it and pool the connection (it did);
//   - the idle limit is handed to Node as given (Node shortens one past its longest timer, with its own warning);
//   - a protocol switch (101 with Upgrade, a CONNECT's answer), and an end Node reports by 'close' alone, settle here as in every
//     mode — the socket destroyed, the byte reservation given back, the cancel subscription ended — and the outcome is marked
//     (http-failures.js leftUnsettledByNode) as one that client never settled. The command line's composition keeps its caller
//     waiting on a marked outcome, as that client's caller waited, outside the port; nothing it holds stays held, so the next send
//     on the same adapter is not refused for bytes a pending one still reserved. A waiting caller holds no timer and no socket,
//     so the process ends when it runs out of work. The hazard is the older one, unchanged: a script awaiting such a send ends
//     without finishing (no service the command line calls switches protocols);
//   - Node's parser reads every header line (no maxHeadersCount bound and no refusal for filling one), and the reply's lines are
//     kept outside the outcome so the older 1000-line view can be read from them (http-headers.js answerHeaderView). The outcome
//     still carries every line the parser read, judged by the answer limits the adapter was made with.
// It therefore does not meet the hosted rules on inactivity progress and an early answer during an upload (engine/ports/http.js);
// a hosting host never sets it.

const nodeHttp = require('node:http');
const nodeHttps = require('node:https');
const { performance } = require('node:perf_hooks');
const { takeSendCall, allowedTarget, checkHttpOutcome, answerLimits, requestLimits } = require('../../../engine/ports/http.js');
const { CREDENTIAL_SHAPES, takeCredentialBinding } = require('../../../engine/ports/credentials.js');
const { MAX_TIMER_MS } = require('../../../engine/ports/cancel.js');
const { createNodeClock } = require('./clock.js');
const { createNodeUrl } = require('./url.js');
const { causeOfNodeError, notSent, failureWords, keepFailureWords, leftUnsettledByNode, keepLeftUnsettledByNode } = require('./http-failures.js');
const { answerHeaders, answerHeaderView, keepReplyLines, mergedAsNodeMessage, declaredLength, MAX_ANSWER_HEADER_LINES } = require('./http-headers.js');

// A reply's headers (the port's shape) merged as Node's request client merged them (http-headers.js mergedAsNodeMessage).
const nodeMergedHeaders = (headers) => mergedAsNodeMessage(new nodeHttp.IncomingMessage(null), headers);

// AN OVERDUE POOLED SOCKET. A keep-alive agent arms each socket it pools with its own idle timer (Node's global agents: 5 s) and
// destroys the socket when it runs. A timer is a macrotask, so when the event loop is blocked past that limit the socket can be
// handed to the next request BEFORE its due timer runs: the request is written, then the timer (or the server, which closed the
// connection at its own limit) ends the socket, and the send is a reset after dispatch — an answer lost for a write that may not
// even have reached the server. So each agent's 'free' is watched (once per agent) and the moment a socket went back to the pool
// is kept with the idle limit it went back with; at hand-over a pooled socket idle for at least that limit is destroyed before
// anything of the request is written, and the send settles not-sent 'reset' — proved never to have left, so a retry policy
// sends it again on a fresh connection. A socket the agent's timer would not end (no limit) is never judged.
// Node arms the timer in its own 'free' listener (agent.keepSocketAlive), which the Agent constructor registers before this one,
// so `socket.timeout` read here is the limit just armed. See https://nodejs.org/api/http.html#agentkeepsocketalivesocket
// Held in weak collections keyed by Node's own objects: an agent or socket that is gone takes its entry with it.
const pooledAt = new WeakMap();
const watchedPools = new WeakSet();
function watchPool(agent) {
  if (!agent || watchedPools.has(agent) || typeof agent.on !== 'function') return;
  watchedPools.add(agent);
  agent.on('free', (socket) => {
    const limit = socket && socket.timeout;
    if (Number.isFinite(limit) && limit > 0) pooledAt.set(socket, { at: performance.now(), limit });
    else if (socket) pooledAt.delete(socket);
  });
}
// True for a pooled socket whose own idle limit was due when it was handed over (its entry is spent either way).
function overduePooledSocket(socket) {
  const pooled = pooledAt.get(socket);
  if (pooled === undefined) return false;
  pooledAt.delete(socket);
  return performance.now() - pooled.at >= pooled.limit;
}

// How often, at the longest, a wait re-reads the clock for the deadline (see the header).
const DEADLINE_POLL_MS = 1000;
// A deadline no clock reaches: the largest time value a JavaScript Date holds is 8.64e15 ms, below this. A send with it arms no
// deadline timer at all, so a send that waits on nothing else holds nothing of the process alive, nor does a caller the command
// line's composition keeps waiting after a protocol switch. See https://tc39.es/ecma262/#sec-time-values-and-time-range
const UNREACHABLE_DEADLINE_MS = Number.MAX_SAFE_INTEGER;

// What a signer's answer must be to go on the wire as one header value (no CR, LF or NUL to split the header block).
const HEADER_VALUE = /^[^\r\n\0]+$/;

// The allow-list, copied once at construction (audience → frozen list of origin strings), so a host that later edits the
// object it passed changes nothing an adapter already made allows. Each list is read ONCE, by one slice, and only that slice is
// judged and kept: a list that answered one thing to a check and another to a later copy could otherwise place an origin no
// check saw.
function copyAllow(allow) {
  if (!allow || typeof allow !== 'object') throw new TypeError('createNodeHttp: allow maps each audience to its origins');
  const copy = Object.create(null);
  for (const audience of Object.keys(allow)) {
    const origins = allow[audience];
    if (!Array.isArray(origins)) throw new TypeError('createNodeHttp: each audience allows a list of origins');
    const list = Array.prototype.slice.call(origins);
    if (!list.every((origin) => typeof origin === 'string')) throw new TypeError('createNodeHttp: each audience allows a list of origins');
    copy[audience] = Object.freeze(list);
  }
  return Object.freeze(copy);
}

// The listeners a send hands to code it does not control — the signer's promise and the cancel port — are made here, outside
// the send, and close over a small ticket alone. When the send settles it empties the ticket, so a signer that answers late, or
// never, and a cancel port that keeps a listener after it was unsubscribed, keep nothing of the send alive: not its body, not its
// headers, not the call. (A closure made inside the send would share the send's scope, and with it every byte the send holds.)
function signerContinuation(ticket) {
  const deliver = (answer) => {
    const next = ticket.onSigned;
    ticket.onSigned = null;
    if (next) next(answer);
  };
  return [(value) => deliver({ ok: true, value }), () => deliver({ ok: false })];
}
function cancelListener(ticket) {
  return () => {
    const next = ticket.onCancel;
    if (next) next();
  };
}

// The first capacity a reply without a declared length is assembled in (it then doubles, within the limits; see the header).
const FIRST_REPLY_CAPACITY = 64 * 1024;
// A body larger than this is handed to Node in pieces of this size, the next once the socket has taken the last ('drain'):
// Node resets a socket's inactivity timer when a write is handed to it and when bytes arrive, not as the kernel sends what it
// was handed, so one large write would count as one moment of progress however long it took to go out. In pieces, an upload
// the peer keeps reading is progress, and one it stops reading is inactivity. A smaller body goes in the one write it always did.
// See https://nodejs.org/api/net.html#socketsettimeouttimeout-callback and https://nodejs.org/api/stream.html#event-drain
const UPLOAD_PIECE_BYTES = 64 * 1024;

/**
 * @param {object} options
 * @param {{ now(): number }} [options.clock] whose now() the call's deadlineMs is in
 * @param {Record<string, readonly string[]>} options.allow per audience, the exact origins a send may go to (copied)
 * @param {'host' | 'engine'} options.credentials who signs
 * @param {{ tenant: string, subject: string, generation: string }} [options.binding] 'host' shape: the invocation's pinned
 *   credential binding; the adapter signs for this one only (copied)
 * @param {(request: { binding: object, audience: string, origin: string, freshCredential: boolean }) => string | null | Promise<string | null>} [options.sign]
 *   'host' shape: the Authorization header value for one send, or null when there is no credential
 * @param {object} [options.tokens] 'engine' shape: the tokens port, handed to the engine as `http.tokens`
 * @param {{ parse: Function }} [options.url] the url port the target is parsed with
 * @param {Function} [options.lookup] Node's `lookup` request option (a test injects name-lookup failures through it)
 * @param {{ http?: import('node:http').Agent, https?: import('node:https').Agent }} [options.agents] the socket pools to use
 * @param {number} options.maxInFlightBytes the byte budget of every send in flight on this adapter together (see the header)
 * @param {object} [options.answerLimits] the limits its answers are judged by (engine/ports/http.js answerLimits; the hosted ones
 *   when absent). The code that takes this adapter's outcomes must judge them by the same limits.
 * @param {object} [options.requestLimits] the limits its calls are checked by (engine/ports/http.js requestLimits; the hosted ones
 *   when absent)
 * @param {boolean} [options.asNodeRequestClient] the command line's compatibility mode (see "As Node's request client" in the
 *   header); never set for a hosting host
 */
function createNodeHttp(options = undefined) { return nodeHttpPort(options, undefined); } // hoisted, and length 0, as it was
// A write root's adapter (host/node-transport.js `evidencedEngineHttp`), on its own constructor so the plain one reads its options
// exactly as it always did: `evidence()` is called once per send, and its answer is told the Node request at its hand-over.
function createEvidencedNodeHttp(options, evidence) {
  if (typeof evidence !== 'function') throw new TypeError('createEvidencedNodeHttp: evidence is a function');
  return nodeHttpPort(options, evidence);
}
function nodeHttpPort({ clock = createNodeClock(), allow, credentials, binding, sign, tokens, url = createNodeUrl(), lookup, agents = {}, maxInFlightBytes, answerLimits: limits, requestLimits: callLimits, asNodeRequestClient = false } = {}, evidence) {
  if (typeof asNodeRequestClient !== 'boolean') throw new TypeError('createNodeHttp: asNodeRequestClient is a boolean');
  const asNode = asNodeRequestClient;
  const bounds = answerLimits(limits);
  const callBounds = requestLimits(callLimits);
  if (!CREDENTIAL_SHAPES.includes(credentials)) throw new TypeError(`createNodeHttp: credentials is one of ${CREDENTIAL_SHAPES.join(', ')}`);
  const allowed = copyAllow(allow);
  if (credentials === 'host' && (typeof sign !== 'function' || tokens !== undefined)) throw new TypeError('createNodeHttp: the host shape has a sign function and no tokens');
  if (credentials === 'engine' && (tokens === undefined || sign !== undefined || binding !== undefined)) throw new TypeError('createNodeHttp: the engine shape has tokens, and no sign function or binding (the engine\'s token adapter pins it)');
  // The binding is read once, by its taker; the signer is handed the frozen copy that read made, never a second read of inding.
  const takenBinding = credentials === 'host' ? takeCredentialBinding(binding) : null;
  if (takenBinding && takenBinding.problems.length > 0) throw new TypeError('createNodeHttp: the host shape is made for one pinned binding { tenant, subject, generation }');
  if (!(Number.isSafeInteger(maxInFlightBytes) && maxInFlightBytes > 0)) throw new TypeError('createNodeHttp: maxInFlightBytes is a positive integer');
  if (!agents || typeof agents !== 'object') throw new TypeError('createNodeHttp: agents is { http?, https? }');
  // Each agent is read once: the one checked is the one used.
  const agentHttp = agents.http;
  const agentHttps = agents.https;
  if (agentHttp !== undefined && !(agentHttp instanceof nodeHttp.Agent)) throw new TypeError('createNodeHttp: agents.http is an http.Agent');
  if (agentHttps !== undefined && !(agentHttps instanceof nodeHttps.Agent)) throw new TypeError('createNodeHttp: agents.https is an https.Agent');
  const pinned = takenBinding ? takenBinding.value : null;
  const pools = Object.freeze({ http: agentHttp, https: agentHttps });
  // The clock's and the url port's methods are captured once, here, like the signer.
  const clockNow = clock.now;
  const now = () => Reflect.apply(clockNow, clock, []);
  const urlParse = url.parse;
  const parse = (...args) => Reflect.apply(urlParse, url, args);

  const budget = { used: 0 };
  const reserve = (bytes) => {
    if (bytes > maxInFlightBytes - budget.used) return false;
    budget.used += bytes;
    return true;
  };
  const refund = (held) => {
    budget.used -= held.bytes;
    held.bytes = 0;
  };

  function send(call) {
    // Not an async function's implicit await: everything up to the signer runs now, synchronously, before send returns.
    const held = evidence === undefined ? { bytes: 0 } : { bytes: 0, handedOver: evidence() };
    try {
      return attemptOnce(call, held);
    } catch {
      // The port never throws: anything unforeseen before the attempt began is a call that could not be taken, and whatever it
      // had reserved is given back.
      refund(held);
      return Promise.resolve(notSent('other'));
    }
  }

  function attemptOnce(call, held) {
    const taken = takeSendCall(call, {
      credentials,
      requestLimits: callBounds,
      reserve: (length) => { if (!reserve(length)) return false; held.bytes += length; return true; },
      release: (length) => { budget.used -= length; held.bytes -= length; },
    });
    if (!taken.ok) {
      refund(held);
      return Promise.resolve(notSent(taken.tooLarge ? 'too-large' : 'other'));
    }
    return new Promise((resolve) => {
      try {
        exchange(taken.call, held, resolve);
      } catch {
        // exchange settles its own failures; this is the backstop for one it could not, so the promise never rejects.
        refund(held);
        resolve(notSent('other'));
      }
    });
  }

  function exchange(taken, held, resolve) {
    const ticket = { onSigned: null, onCancel: null };
    // The body is held by `state` alone, and settling drops it: a request Node keeps in its agent's queue until a socket frees
    // (a destroyed request is skipped only then) holds listeners that reach this attempt, so nothing else they reach may hold
    // the body. `c` is the call without it.
    const state = { settled: false, dispatched: false, timer: null, unsubscribe: null, req: null, status: undefined, answerHeaders: undefined, lines: null, words: null, payload: taken.body, upload: null, leftByNode: false };
    const c = { ...taken, body: undefined };
    const settle = (candidate) => {
      if (state.settled) return;
      state.settled = true;
      // Never answer what the port's own checker refuses: an outcome this code built wrongly is the closest honest one instead.
      const outcome = checkHttpOutcome(candidate, bounds).length === 0 ? candidate
        : state.dispatched ? { kind: 'no-answer', cause: 'other', phase: 'before-headers' } : notSent('other');
      if (outcome === candidate && outcome.kind !== 'reply' && state.words) keepFailureWords(outcome, state.words);
      if (outcome === candidate && outcome.kind === 'reply' && state.lines) keepReplyLines(outcome, state.lines);
      if (state.leftByNode) keepLeftUnsettledByNode(outcome);
      state.lines = null;
      ticket.onSigned = null;
      ticket.onCancel = null;
      clearTimeout(state.timer);
      state.payload = undefined;
      state.upload = null;
      refund(held);
      if (state.req) state.req.destroy();
      state.req = null;
      const unsubscribe = state.unsubscribe;
      state.unsubscribe = null;
      resolve(outcome);
      if (unsubscribe) try { unsubscribe(); } catch { /* the outcome is already decided; a failing unsubscribe cannot change it */ }
    };
    // A failure, a timeout or a cancellation, said the one way the moment allows; `words` are Node's for it (http-failures.js).
    const fail = (cause, words) => {
      if (state.settled) return;
      if (words) state.words = words;
      if (!state.dispatched) { settle(notSent(cause)); return; }
      if (state.status === undefined) { settle({ kind: 'no-answer', cause, phase: 'before-headers' }); return; }
      settle({ kind: 'no-answer', cause, phase: 'during-body', status: state.status, headers: state.answerHeaders });
    };
    const pastDeadline = () => now() >= c.deadlineMs;
    // Cancelled, or out of time: the outcome that decides, checked in that order wherever the attempt may go on.
    const stopped = () => {
      if (c.cancel.isCancelled()) { fail('cancelled'); return true; }
      if (pastDeadline()) { fail('timeout'); return true; }
      return false;
    };
    try {
      if (stopped()) return;
      const target = allowedTarget({ parse, url: c.url, audience: c.audience, allow: allowed });
      if (!target.ok) { settle(notSent('refused-url')); return; }

      const armDeadline = () => {
        if (state.settled) return;
        // A deadline no clock reaches arms nothing: there is nothing to wait for, and a timer would hold the process alive.
        if (c.deadlineMs >= UNREACHABLE_DEADLINE_MS) return;
        const left = c.deadlineMs - now();
        if (left <= 0) { fail('timeout'); return; }
        state.timer = setTimeout(() => { try { armDeadline(); } catch { fail('other'); } }, Math.min(left, DEADLINE_POLL_MS, MAX_TIMER_MS));
      };
      armDeadline();
      if (state.settled) return;
      ticket.onCancel = () => fail('cancelled');
      const unsubscribe = c.cancel.subscribe(cancelListener(ticket));
      if (typeof unsubscribe !== 'function') { fail('other'); return; }
      if (state.settled) { try { unsubscribe(); } catch { /* decided already */ } return; }
      state.unsubscribe = unsubscribe;

      if (credentials === 'engine') { dispatch(c, target.facts, null, state, fail, settle, stopped, held); return; }
      // The signer's answer, however it comes: cancellation and the deadline are judged FIRST, so a signer that took the attempt
      // past its deadline (or was cancelled meanwhile) gives that outcome whatever it answered, and only then is the answer read.
      ticket.onSigned = (answer) => {
        if (state.settled) return;
        try {
          if (stopped()) return;
          if (!answer.ok || typeof answer.value !== 'string' || !HEADER_VALUE.test(answer.value)) { settle(notSent('no-credential')); return; }
          dispatch(c, target.facts, answer.value, state, fail, settle, stopped, held);
        } catch {
          fail('other');
        }
      };
      const [onValue, onError] = signerContinuation(ticket);
      let signing;
      try {
        signing = sign({ binding: { ...pinned }, audience: c.audience, origin: target.facts.origin, freshCredential: c.freshCredential });
      } catch {
        onError();
        return;
      }
      Promise.resolve(signing).then(onValue, onError);
    } catch {
      fail('other');
    }
  }

  function dispatch(c, facts, authorization, state, fail, settle, stopped, held) {
    const transport = facts.protocol === 'https:' ? nodeHttps : nodeHttp;
    const pastDeadline = () => now() >= c.deadlineMs;
    // Built as own data properties of a null-prototype object, so a header named like an Object.prototype member is a header.
    // The names are the caller's own spelling (headerNames), in its order: Node writes a header name as it was set, so the wire
    // carries what the caller asked for. Content-Length follows them; Node adds Host, then Connection, after these.
    const headers = Object.create(null);
    c.headers.forEach(([, values], i) => { headers[c.headerNames[i]] = values.length === 1 ? values[0] : [...values]; });
    if (authorization !== null) headers.authorization = authorization;
    if (state.payload !== undefined) headers['Content-Length'] = String(c.bodyLength);
    const agent = transport === nodeHttps ? pools.https : pools.http;
    watchPool(agent || transport.globalAgent);
    let req;
    try {
      // `timeout` is Node's socket inactivity timeout, armed once a socket is assigned (connect and handshake included); it only
      // emits 'timeout', handled below. See https://nodejs.org/api/http.html#httprequesturl-options-callback
      req = transport.request(facts.href, {
        method: c.method,
        headers,
        ...(agent ? { agent } : {}),
        ...(lookup ? { lookup } : {}),
        // Always given: without idleMs it is 0, which turns the socket's timer off for this request, so an agent's own timeout
        // (Node's global agent has one) cannot end a request the call set no inactivity bound for — as the older socket's
        // `timeout: 0` did. Clamped to the longest timer Node arms: Node shortens a longer one to that itself, but warns
        // (TimeoutOverflowWarning) as it does. As Node's request client, the value goes to Node as it was given, warning included.
        timeout: c.idleMs === undefined ? 0 : asNode ? c.idleMs : Math.min(c.idleMs, MAX_TIMER_MS),
      });
    } catch {
      // Node refuses a request it cannot write (ERR_INVALID_CHAR and the like) synchronously, before any socket exists.
      settle(notSent('other'));
      return;
    }
    // Node's client keeps only the first 1000 header lines of an answer and drops the rest WITHOUT an error (its parser's
    // default maxHeaderPairs is 2000 entries). Raised here, so the limits below are judged on every line Node read; an answer
    // that still fills the raised bound may have lost lines, and is refused rather than reported incomplete (answerHeaders).
    // As Node's request client there is no bound at all (0: "no limit" to Node's parser), so every line is in the outcome and
    // the lines Node's default would have kept can be read from it (answerHeaderView).
    // See https://nodejs.org/api/http.html#requestmaxheaderscount
    req.maxHeadersCount = asNode ? 0 : MAX_ANSWER_HEADER_LINES;
    state.req = req;
    // The hand-over: the request and its body go to Node only here, on a connected socket, after the live cancellation and
    // deadline check. Until then Node holds nothing of the request but its options — no head is built and no body byte is
    // queued — so a request that waits in the agent's queue, or for a lookup, a connect or a handshake, can be cancelled or
    // time out with nothing of it inside Node.
    const handOver = () => {
      if (state.settled) return;
      try {
        if (stopped()) return;
        state.dispatched = true;
        const payload = state.payload;
        state.payload = undefined;
        // A write root's record is told the request here, the one moment anything of it is handed to Node (see above). Looked
        // up only on that adapter's own record: a plain send's has no such key, and one inherited must not stop it being sent.
        if (evidence !== undefined && typeof held.handedOver === 'function') held.handedOver(req);
        if (payload === undefined || asNode || c.bodyLength <= UPLOAD_PIECE_BYTES) {
          req.end(payload === undefined ? undefined : Buffer.from(payload.buffer, payload.byteOffset, c.bodyLength));
          return;
        }
        // Held by `state` alone, like the body before it, so settling drops it whatever listener is still on the request.
        state.upload = { bytes: Buffer.from(payload.buffer, payload.byteOffset, c.bodyLength), at: 0 };
        pump();
      } catch {
        fail('other');
      }
    };
    // The next pieces of a large body, until the socket holds more than it has sent ('drain' resumes) or the body is all out.
    // Cancellation and the deadline are judged before every piece and before the end, so nothing is handed over after either —
    // a resume after 'drain' included, which may come long after the last check.
    const pump = () => {
      try {
        while (state.upload) {
          if (stopped()) return;
          const { bytes, at } = state.upload;
          if (at >= bytes.length) { state.upload = null; req.end(); return; }
          const next = Math.min(at + UPLOAD_PIECE_BYTES, bytes.length);
          state.upload.at = next;
          if (!req.write(bytes.subarray(at, next))) { req.once('drain', pump); return; }
        }
      } catch {
        fail('other');
      }
    };
    req.on('socket', (socket) => {
      if (state.settled) return;
      // A socket that is already destroyed (an injected lookup can fail synchronously) never carried a byte of this request.
      if (socket.destroyed) return;
      // Node emits 'socket' when it assigns the request a socket — new, pooled, or handed over from the agent's queue after the
      // request waited there — and then flushes whatever the request has buffered, which here is nothing yet.
      // See https://github.com/nodejs/node/blob/main/lib/_http_client.js (onSocketNT, tickOnSocket).
      const tls = transport === nodeHttps;
      // A socket made for this request that is still connecting, or (TLS) connected but not yet through the handshake.
      const handshaking = tls && typeof socket.getProtocol === 'function' && [null, 'unknown'].includes(socket.getProtocol());
      if (socket.connecting || handshaking) {
        socket.once(tls ? 'secureConnect' : 'connect', handOver);
        return;
      }
      // Connected already: a pooled socket, or one handed over from the agent's queue.
      // One whose own idle limit is already due is ended here, before a byte of this request is written (see watchPool).
      if (overduePooledSocket(socket)) {
        socket.destroy();
        settle(notSent('reset'));
        return;
      }
      handOver();
    });
    req.on('error', (error) => fail(causeOfNodeError(error), { message: error && error.message, code: error && error.code }));
    req.on('timeout', () => {
      fail('timeout', { message: state.status === undefined ? 'Request timed out' : 'Request timed out before the response completed' });
    });
    // A protocol switch (101 with Upgrade, or a CONNECT's 2xx) hands the connection to whoever listens for 'upgrade' or 'connect';
    // with nobody listening Node destroys the socket and the request emits neither 'response' nor 'error' — the send would wait
    // for its deadline. This port carries no tunnel, so the socket is destroyed here and the send settles at once: a status line
    // was read, so it is no-answer during the body, keeping the status and the headers when they are representable.
    // See https://nodejs.org/api/http.html#event-upgrade and https://nodejs.org/api/http.html#event-connect
    const switched = (res, socket) => {
      state.dispatched = true;
      if (socket && typeof socket.destroy === 'function') socket.destroy();
      if (state.settled) return;
      state.leftByNode = asNode;
      const status = res && res.statusCode;
      if (!(Number.isInteger(status) && status >= bounds.minStatus && status <= bounds.maxStatus)) {
        settle({ kind: 'no-answer', cause: 'other', phase: 'during-body' });
        return;
      }
      const answered = answerHeaders(res.rawHeaders, bounds, MAX_ANSWER_HEADER_LINES);
      settle({ kind: 'no-answer', cause: 'other', phase: 'during-body', status, ...(answered === null ? {} : { headers: answered }) });
    };
    // In every mode; as Node's request client, an outcome that client would have left unsettled is marked so (see "As Node's
    // request client" in the header), after it has given back everything it held.
    req.on('upgrade', switched);
    req.on('connect', switched);
    // The backstop for an end Node reports with 'close' alone (a socket it destroyed itself, before any 'response' or 'error'):
    // the connection is gone, so it is a reset, said the one way the moment allows. Judged a turn later, so an answer's own
    // events that Node queues behind it ('error' on a cut-off body, with the words makeRequest gave) still decide first. With
    // an answer begun, its own 'close' has decided already (below).
    req.on('close', () => {
      setImmediate(() => {
        if (!state.settled && state.status === undefined) state.leftByNode = asNode;
        fail('reset');
      });
    });
    req.on('response', (res) => {
      state.dispatched = true;
      if (state.settled) return;
      const status = res.statusCode;
      // A status line WAS read, so this is during the body; a status outside the limits cannot be reported, so none is.
      if (!(Number.isInteger(status) && status >= bounds.minStatus && status <= bounds.maxStatus)) {
        settle({ kind: 'no-answer', cause: 'other', phase: 'during-body' });
        return;
      }
      const answered = answerHeaders(res.rawHeaders, bounds, asNode ? Infinity : MAX_ANSWER_HEADER_LINES);
      // More header names, or values of one name, than an outcome may carry: the status WAS read, so this is during the body
      // and reports it, and no header at all is reported — a partial set would be made up (see the port's rule on this).
      if (answered === null) { settle({ kind: 'no-answer', cause: 'too-large', phase: 'during-body', status }); return; }
      // The status and headers were seen: a deadline that passed by now is a timeout DURING the body that still reports them.
      state.status = status;
      state.answerHeaders = answered;
      if (asNode) state.lines = res.rawHeaders;
      if (stopped()) return;
      // A HEAD answer and a 1xx, 204 or 304 have no body whatever length they declare (it describes the representation, not
      // this message), so the limits are judged on what the message carries. See https://www.rfc-editor.org/rfc/rfc9110#section-8.6
      const bodiless = c.method === 'HEAD' || status < 200 || status === 204 || status === 304;
      const declared = bodiless ? null : declaredLength(res.headers['content-length']);
      if (declared !== null && declared > c.maxResponseBytes) { fail('too-large'); return; }
      const reply = { buf: new Uint8Array(0), length: 0 };
      // Grow the one buffer the reply is assembled in to hold `needed` bytes. The new buffer is reserved before the old one is
      // released, so while it grows a reply holds up to both (see the header); a growth the budget cannot hold, or the runtime
      // cannot allocate, is too-large.
      // The declared length only CAPS a growth (the buffer is never larger than the reply says it is); it never sizes one, so
      // a peer that declares a huge length and sends little makes this hold what it sent, not what it claimed.
      const grow = (needed) => {
        const available = maxInFlightBytes - budget.used;
        const capacity = Math.min(Math.max(needed, 2 * reply.buf.length, FIRST_REPLY_CAPACITY), c.maxResponseBytes, available, declared === null ? Infinity : Math.max(declared, needed));
        if (capacity < needed || !reserve(capacity)) return false;
        let next;
        try {
          next = new Uint8Array(capacity);
        } catch {
          budget.used -= capacity;
          return false;
        }
        held.bytes += capacity;
        next.set(reply.buf.subarray(0, reply.length));
        budget.used -= reply.buf.length;
        held.bytes -= reply.buf.length;
        reply.buf = next;
        return true;
      };

      res.on('data', (chunk) => {
        if (state.settled) return;
        if (pastDeadline()) { fail('timeout'); return; }
        const needed = reply.length + chunk.length;
        if (needed > c.maxResponseBytes) { fail('too-large'); return; }
        if (needed > reply.buf.length && !grow(needed)) { fail('too-large'); return; }
        // Copied in at once: Node's chunk (often a view into its shared pool) is not kept.
        reply.buf.set(chunk, reply.length);
        reply.length = needed;
      });
      // The three ways an answer is cut off after its headers, with the words makeRequest gives each (http-failures.js); Node emits
      // them in this order, and the first decides.
      res.on('aborted', () => fail('reset', { message: 'Response aborted before it completed' }));
      res.on('error', (error) => fail(causeOfNodeError(error), { message: `Response failed before it completed: ${error && error.message}` }));
      res.on('end', () => {
        if (state.settled) return;
        if (!res.complete) { fail('reset', { message: 'Connection closed before the response completed' }); return; }
        if (pastDeadline()) { fail('timeout'); return; }
        // The engine gets a plain Uint8Array that owns exactly its bytes. A buffer grown past the reply is trimmed by one copy,
        // reserved first; when the budget cannot hold that copy, the reply is handed back as a view of its own buffer instead.
        let bytes = reply.buf;
        if (reply.length < reply.buf.length) {
          if (reserve(reply.length)) { held.bytes += reply.length; bytes = reply.buf.slice(0, reply.length); } else bytes = reply.buf.subarray(0, reply.length);
        }
        reply.buf = null;
        // The answer is complete: the socket goes back to its pool rather than being destroyed by settle — unless a body is
        // still being handed over in pieces (a final answer that came early, a 413 to an upload). That upload is retired by
        // settling, so the request would never finish and Node would never free its socket; settle destroys the request
        // instead, closing a connection whose peer has read a part of a body and could not read a next request on it.
        if (!state.upload) state.req = null;
        settle({ kind: 'reply', status, headers: state.answerHeaders, body: bytes });
      });
      // A connection that closes mid-body without an 'error' (an older Node emits 'aborted' then 'close') is a reset.
      res.on('close', () => { if (!res.complete) fail('reset', { message: 'Connection closed before the response completed' }); });
    });
  }

  // The audiences served are exactly those the allow-list names, so admission can match a need to this adapter.
  const port = { credentials, audiences: Object.freeze(Object.keys(allowed)), idleTimeout: true, send };
  if (credentials === 'engine') port.tokens = tokens;
  return Object.freeze(port);
}

module.exports = { createNodeHttp, createEvidencedNodeHttp, causeOfNodeError, failureWords, leftUnsettledByNode, answerHeaderView, nodeMergedHeaders, UNREACHABLE_DEADLINE_MS, MAX_ANSWER_HEADER_LINES };
