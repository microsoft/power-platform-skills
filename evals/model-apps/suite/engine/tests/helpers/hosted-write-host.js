'use strict';
// A bare-V8 WRITE host for proofs that a write runs with no Node: one call assembles the engine's write root
// (gates/write-root.js) in a hosted realm (helpers/hosted-realm.js: helpers/strict-realm.js in mode 'throw', offering exactly the
// hosting worker's globals, made of the realm's own objects), over in-memory ports built INSIDE that realm
// (helpers/hosted-ports.js: clock, entropy, records with holds and dispatch views; helpers/hosted-write-shim.js: the http port the
// engine calls, its tokens, url parse and error maker) and the strict Web API fake in port mode (helpers/strict-web-api.js) as
// the server, with write verbs that answer as the recordings did (helpers/write-verbs.js). A proof then declares its writes,
// sends them through the root's views, and calls `end()`, which judges the run.
//
//   const host = createHostedWriteHost({ operation: 'app.build' });
//   const id = host.verbs.create('accounts');
//   const res = await host.views.dataverse.post(host.url('accounts'), { name: 'A' });
//   const { attempts, dispatch } = await host.end();     // throws on any unmet expectation, unexpected I/O, held lease or trespass
//
// WHERE NODE STILL IS: outside the realm only. The engine, its ports and its http port run in the realm; the strict fake
// (the server) and the url parser (Node's WHATWG URL reduced to url-facts, as every host has one) answer from this realm, and
// what crosses is TEXT (helpers/hosted-write-shim.js). What the test holds (`views`, `clock`, `records`, …) are copies made by
// helpers/realm-copy.js: a value the test hands in is rebuilt by realm code, so nothing of Node's — an error, a prototype, a
// closure — is reachable from code under test (engine/tests/hosted-write-host.test.js tries the known routes out).
// `end()` fails on any event the realm recorded other than a read of an offered global (a clock, randomness, code-from-text or
// missing-global trap) and on any global a run created.
//
// THE PROFILE. The host is the `hosting` profile's (engine/profiles/hosting.json): the operation a proof names must be 'on'
// there, or the host refuses to be made — a proof never shows an operation working that the profile does not offer. A unit
// that is turning an operation on passes `profileOverride` to say so, and the report it writes must say so too.
//
// DISPATCH EVIDENCE: see helpers/hosted-write-shim.js — a hand-off the fake server took is accepted, flushed and written to the
// `dispatch/` view; a not-sent attempt is unsent and leaves no dispatch record.

const fs = require('node:fs');
const path = require('node:path');
const { createHostedRealm, ENGINE_ROOT } = require('./hosted-realm.js');
const { createRealmCopy } = require('./realm-copy.js');
const { createStrictWebApi } = require('./strict-web-api.js');
const { nodeUrlFacts } = require('./node-url-facts.js');
const { createWriteVerbs } = require('./write-verbs.js');
const { createCancelController } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');

const ORG = 'https://contoso.crm.dynamics.com';
const TOKEN = 'hosted-write-token-0123456789abcdef';
const CREATE_ANSWER_LOST = Symbol.for('cds-maker-sdk.createAnswerLost');

const ENTRIES = Object.freeze({
  root: 'gates/write-root.js', cancel: 'ports/cancel.js', entropy: 'ports/entropy.js', compiler: 'ports/compiler.js',
  shape: 'ports/shape.js', records: 'ports/records.js', storage: 'transport/memory-storage-port.js', http: 'ports/http.js',
});
const HELPERS = Object.freeze({ ports: 'hosted-ports.js', binding: 'offer-binding.js', shim: 'hosted-write-shim.js' });

function hostingProfile() {
  return JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'profiles', 'hosting.json'), 'utf8'));
}

// The fake's outcome as JSON text for the realm: its headers as they are (name → list of values), its body as byte values.
function outcomeText(outcome) {
  return JSON.stringify(outcome, (key, value) => (key === 'body' && value instanceof Uint8Array ? Array.from(value) : value));
}

/**
 * @param {{ operation: string, origin?: string, version?: string, seed?: number, start?: number, deadlineMs?: number,
 *   profileOverride?: string, roles?: string[] }} options
 */
function createHostedWriteHost({ operation, origin = ORG, version = 'v9.0', seed, start, deadlineMs = 600_000, profileOverride, roles = ['dataverse'] } = {}) {
  const profile = hostingProfile();
  const state = Object.prototype.hasOwnProperty.call(profile.operations, operation) ? profile.operations[operation] : undefined;
  if (state !== 'on' && profileOverride !== operation) {
    throw new TypeError(`hosted write host: ${operation} is '${state}' in the hosting profile; a proof of it needs profileOverride: '${operation}'`);
  }

  // ONE realm for the whole host: the write root and the ports share the realm's module copies, so a mark one module stamps
  // (request-scope's, answer-evidence's) is the mark another reads.
  const hosted = createHostedRealm({ entries: ENTRIES, helpers: HELPERS });
  const copy = createRealmCopy({ realm: hosted.realm });

  // The server side, in this realm. Its clock is the realm's, read through copies.
  let api = null;
  const inFlight = new Map(); // attempt id → this realm's cancel controller for the fake's call
  const outer = {
    sendOut(text, done) {
      const plain = JSON.parse(text);
      const cancelled = createCancelController();
      if (plain.cancelled) cancelled.cancel();
      inFlight.set(plain.id, cancelled);
      const before = api.sent.length;
      const call = {
        method: plain.method, url: plain.url, headers: plain.headers, audience: plain.audience, deadlineMs: plain.deadlineMs,
        maxResponseBytes: plain.maxResponseBytes, cancel: cancelled.signal,
        ...(plain.body === null ? {} : { body: Uint8Array.from(plain.body) }),
        ...(plain.idleMs === undefined ? {} : { idleMs: plain.idleMs }),
        ...(plain.freshCredential === undefined ? {} : { freshCredential: plain.freshCredential }),
      };
      const settle = (text) => { inFlight.delete(plain.id); done(text); };
      api.send(call).then((outcome) => settle(outcomeText(outcome)), (error) => settle(JSON.stringify({ rejected: String(error && error.message), code: error && error.code })));
      // `handedOff` is set when the fake server took the request (strict-web-api.js viaPort): a not-sent answer — refused,
      // cancelled or past its deadline before dispatch, or an expectation that answers notSent — never sets it.
      const sent = api.sent;
      return sent.length > before && sent[sent.length - 1].handedOff === true ? 'handed' : 'unsent';
    },
    cancelOut(id) { if (inFlight.has(id)) inFlight.get(id).cancel(); },
    urlFields(text) {
      const [url, base] = JSON.parse(text);
      const facts = base === null ? nodeUrlFacts(url) : nodeUrlFacts(url, base);
      return facts === null ? '' : JSON.stringify(facts);
    },
  };

  // The shim is called through a copy, so its options are rebuilt in the realm (`outer`'s functions become realm functions)
  // and what it answers is handed back as copies; `copy.toBare` of a copy is the realm original again.
  const made = copy.toHost(hosted.helpers.shim.createHostedWriteShim)({
    ports: hosted.helpers.ports, cancelPorts: hosted.engine.cancel, writeRoot: hosted.engine.root,
    outer, origin, token: TOKEN, deadlineMs, maxResponseBytes: 4 * 1024 * 1024, seed, start, roles,
  });
  const inRealm = copy.toBare(made);
  hosted.attach(inRealm.clock, inRealm.entropy.port);
  api = createStrictWebApi({
    origin, setTimeout: made.clock.setTimeout, clearTimeout: made.clock.clearTimeout,
    port: { now: made.clock.port.now, allow: { dataverse: [origin] }, credentials: 'engine' },
  });
  const verbs = createWriteVerbs(api, { origin, version });

  let ended = false;
  return Object.freeze({
    profile: Object.freeze({ name: profile.name, operation, state }),
    // The realm originals (the shim's answer: root, views, ports, transport), for a probe that runs IN the realm.
    hosted, copy, inRealm, root: made.root, views: made.views, verbs, api,
    clock: made.clock, entropy: made.entropy, records: made.records, holds: made.holds, dispatch: made.dispatch, cancel: made.cancel,
    marks: Object.freeze({ CREATE_ANSWER_LOST }),
    url: (rest) => `${origin}/api/data/${version}/${rest}`,
    attempts: () => made.attempts(),
    /**
     * End the run and judge it: the root ends (its drains settle), every declared answer was asked for and delivered, every
     * dispatch record was written, no lease or planted holder is still held, no port was misused, and the realm recorded
     * nothing but reads of the globals it offers. Answers what a proof asserts on.
     */
    async end() {
      if (ended) throw new Error('hosted write host: end() was called already');
      ended = true;
      const outcome = await made.root.end();
      const refused = (await made.stored()).filter((kind) => kind !== 'done');
      if (refused.length) throw new Error(`hosted write host: ${refused.length} dispatch record(s) not written: ${refused.join(', ')}`);
      api.assertDone();
      made.records.assertDone();
      const trespass = hosted.trespass();
      if (trespass.length) throw new Error(`hosted write host: the run reached past the hosting worker:\n${trespass.join('\n')}`);
      return {
        status: outcome.status,
        outcome,
        attempts: made.attempts(),
        dispatch: await made.dispatched(),
        held: verbs.held(),
        globalsRead: hosted.globalsRead(),
      };
    },
  });
}
module.exports = { createHostedWriteHost, ORG, CREATE_ANSWER_LOST };
