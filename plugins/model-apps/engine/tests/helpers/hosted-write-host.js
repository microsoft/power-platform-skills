'use strict';
// A bare-V8 WRITE host for proofs that a write runs with no Node: one call assembles the engine's write root
// (gates/write-root.js) in a bare V8 context (helpers/bare-vm.js: `vm.createContext({})`, no require, no Buffer, no URL, no
// timers), over in-memory ports built INSIDE that context (helpers/hosted-ports.js: clock, entropy, records with holds and
// dispatch views) and the strict Web API fake in port mode (helpers/strict-web-api.js) as its http port, with write verbs that
// answer as the recordings did (helpers/write-verbs.js). A proof then declares its writes, sends them through the root's views,
// and calls `end()`, which judges the run.
//
//   const host = createHostedWriteHost({ operation: 'app.build' });
//   const id = host.verbs.create('accounts');
//   const res = await host.views.dataverse.post(host.url('accounts'), { name: 'A' });
//   const { attempts, dispatch } = await host.end();     // throws on any unmet expectation, unexpected I/O or held lease
//
// WHERE NODE STILL IS. The engine code and the ports a host would supply from its own store (clock, entropy, records) run in
// the bare context. What crosses in from this (Node) realm is what a real host supplies from outside the engine anyway: the
// http port (the strict fake), its token source, the url parser (Node's WHATWG URL reduced to url-facts, as every host does)
// and the error maker. None of them is a module the engine requires, so a write that needed Node would fail here, not pass.
//
// THE PROFILE. The host is the `hosting` profile's (engine/profiles/hosting.json): the operation a proof names must be 'on'
// there, or the host refuses to be made — a proof never shows an operation working that the profile does not offer. A unit
// that is turning an operation on passes `profileOverride` to say so, and the report it writes must say so too.
//
// DISPATCH EVIDENCE. Every hand-off to the http port is recorded as accepted and flushed (as the Node adapter records a
// request whose last byte it handed to the OS) AND written to the records' `dispatch/` view, exclusive-create, one record per
// attempt — so a proof can show from the records alone that a write left even when its answer never came.

const fs = require('node:fs');
const path = require('node:path');
const { loadBare, ENGINE_ROOT } = require('./bare-vm.js');
const { createStrictWebApi } = require('./strict-web-api.js');
const { nodeUrlFacts } = require('./node-url-facts.js');
const { offerBinding } = require('./offer-binding.js');
const { createWriteVerbs } = require('./write-verbs.js');

const ORG = 'https://contoso.crm.dynamics.com';
const TOKEN = 'hosted-write-token-0123456789abcdef';
const CREATE_ANSWER_LOST = Symbol.for('cds-maker-sdk.createAnswerLost');

function hostingProfile() {
  return JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'profiles', 'hosting.json'), 'utf8'));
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

  // ONE bare context for the whole host: the write root and the ports share the bare realm's module copies, so a mark one
  // module stamps (request-scope's, answer-evidence's) is the mark another reads.
  const { exports: bare } = loadBare({ root: 'gates/write-root.js', ports: 'tests/helpers/hosted-ports.js', cancel: 'ports/cancel.js' });
  const clock = bare.ports.createHostedClock(start === undefined ? {} : { start });
  const entropy = bare.ports.createHostedEntropy(seed === undefined ? {} : { seed });
  const records = bare.ports.createHostedRecords({ clock });
  const holds = records.view('holds');
  const dispatch = records.view('dispatch');
  const cancel = bare.cancel.createCancelController();

  const api = createStrictWebApi({
    origin, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    port: { now: clock.port.now, allow: { dataverse: [origin] }, credentials: 'engine' },
  });
  const verbs = createWriteVerbs(api, { origin, version });

  const attempts = [];
  const written = [];
  const binding = offerBinding();
  const encoder = new TextEncoder();
  const tokens = Object.freeze({
    identity: () => 'hosted-profile',
    read: () => ({ token: TOKEN, expiresOn: clock.now() + 3_600_000, identity: 'hosted-profile' }),
  });
  const http = Object.freeze({
    credentials: 'engine', audiences: Object.freeze(['dataverse']), idleTimeout: false, tokens,
    send(call) {
      const offer = binding.offerOf(call);
      const answer = api.send(call);
      const attempt = Object.freeze({ n: attempts.length + 1, method: call.method, url: call.url, offer, accepted: true, delivery: 'flushed' });
      attempts.push(attempt);
      const body = encoder.encode(JSON.stringify({ method: attempt.method, url: attempt.url, at: clock.now() }));
      written.push(dispatch.write(`attempt-${String(attempt.n).padStart(4, '0')}`, body, { ifVersion: null }));
      return answer;
    },
  });
  const evidence = { covers: (port) => port === http, attempts: () => attempts.slice(), offers: binding.offers };

  const transport = {
    http, clock: clock.port, entropy: entropy.port, url: { parse: nodeUrlFacts }, cancel: cancel.signal,
    dataverseOrigin: (text) => (String(text).replace(/\/+$/, '') === origin ? origin : null),
    target: origin,
    makeError: (code, message) => Object.assign(new Error(message), { code }),
    deadlineMs: clock.now() + deadlineMs,
    maxResponseBytes: 4 * 1024 * 1024,
  };
  const effects = { snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) };
  const root = bare.root.createWriteRoot({ transport, evidence, effects, sources: { dataverse: { audience: 'dataverse', getToken: () => TOKEN } } });
  for (const role of roles) root.connect(role);
  const views = root.views();

  let ended = false;
  return Object.freeze({
    profile: Object.freeze({ name: profile.name, operation, state }),
    bare, root, views, verbs, api, clock, entropy, records, holds, dispatch, cancel,
    marks: Object.freeze({ CREATE_ANSWER_LOST }),
    url: (rest) => `${origin}/api/data/${version}/${rest}`,
    attempts: () => attempts.slice(),
    /**
     * End the run and judge it: the root ends (its drains settle), every declared answer was asked for and delivered, no
     * lease is still held and no port was misused. Answers what a proof asserts on.
     */
    async end() {
      if (ended) throw new Error('hosted write host: end() was called already');
      ended = true;
      const outcome = await root.end();
      const stored = await Promise.all(written);
      const refused = stored.filter((answer) => answer.kind !== 'done');
      if (refused.length) throw new Error(`hosted write host: ${refused.length} dispatch record(s) not written: ${refused.map((a) => a.kind).join(', ')}`);
      api.assertDone();
      records.assertDone();
      const listed = await dispatch.list('');
      return {
        status: outcome.status,
        outcome,
        attempts: attempts.slice(),
        // Array.from makes a host-realm array (a bare array's map stays bare), so a proof's deepStrictEqual compares it.
        dispatch: Array.from(listed.entries, (entry) => entry.name),
        held: verbs.held(),
      };
    },
  });
}

module.exports = { createHostedWriteHost, ORG, CREATE_ANSWER_LOST };
