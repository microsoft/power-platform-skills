'use strict';
// A strict, stateful in-memory host for engine tests: every port of engine/ports, held to its contract, with the failures a
// real host can have made injectable. It is a TEST HELPER (Node is allowed here), not a host anyone deploys.
//
//   const host = createMemoryHost({ sources: { form: 'files', files: { 'pages/home.tsx': '…' } } });
//   host.http.expect({ method: 'GET', path: '/api/data/v9.2/…', reply: { status: 200, body: {} } });
//   …hand host.ports to the code under test…
//   await host.time.advance(5000);   // time moves only when the test moves it
//   host.assertDone();               // throws on misuse, unmet or unexpected I/O, an unreleased lease, storage or snapshot,
//                                    // a sleep or a lease request still waiting, or an injected failure never used
//
// The ports (host.ports):
//   clock     manual: now() is the test's time; sleep(ms, { cancel }) resolves only when the test advances past it, or at once
//             for a cancellation (the timer is cleared).
//   entropy   seeded (`seed`): the same seed gives the same uuids and bytes.
//   cancel    the signal of one controller; host.cancel() cancels it.
//   http      the strict fake Web API in port mode (strict-web-api.js), on this host's clock: host.http is that fake, to
//             declare expectations on. `credentials: 'engine'` adds a `tokens` port answering `token`. `idleTimeout: true`
//             declares that it honours a call's advisory idleMs, and simulates the inactivity (see strict-web-api.js).
//   url       Node's WHATWG URL, reduced to the facts engine/support/url-facts.js defines.
//   records   'cas' by default (linearizable: one process, each operation complete before its promise settles; versions never
//             repeat), or `writes: 'under-lease'`. persistent: false and coordination 'process', because that is all a
//             Map in one process honestly excludes. The leases are LEASE_TABLE's, the disk protocol of each family: its lock
//             files (lockNames: the app's in any case, both pages locks in order, ONE snapshot lock), the live / dead /
//             unknown / no-pid holder and unreadable-token rules, and a write authorized by family, name, handle and action
//             as RECORD_NAMESPACE says (leaseCovers) — record names stay exact; only lock names follow the volume's case rule.
//             `records.foldsCase` makes the in-memory volume take two lock names that differ only in case for one lock, as
//             NTFS does (by default it keeps case). `records.families` overrides what each family writes (by default the
//             table's own, 'cas' for a writing family of a cas store); `records.waitMs` bounds the wait of the 'record' family
//             on this host's clock; `records.listMax` is the most entries a listing gives before overflow.
//             `records.enforceOrder: { workspaceApp }` checks the parent of a nested lease: a pages lease taken while no app
//             lease on that same app is held, or a snapshot lease or the configuration state's record lease taken while no app
//             lease on `workspaceApp` (the app the workspace is for) is held, is a misuse. It sees which leases are held in the
//             store, not which caller holds them: an operation's own nesting is still proved by that operation's tests.
//             `records.unguarded` grants unguarded actions per record kind ({ 'distrust-marker': ['create', 'retire'] }), with
//             publish and retire exactly as granted (a frozen copy, taken when the host is made); a kind whose row names an outer
//             scope (page-ownership, page-published) is written only `under` a live lease of that family this host lent, and
//             a row without one refuses `under`; `records.owner: true` adds the
//             owner service. Each host is its own owner authority: its own stamp is alive, one its host.ownerStamp({ dead: true })
//             minted is dead, and every other stamp — another host's, one with a field it never writes, one that throws — is
//             unknown; expiry is the contract's own rule.
//             A cas store refuses a write or remove of a record whose family it advertises 'none' (or does not give).
//             host.noteSecret(text) makes the host mask that text in every record it writes from then on (records.js,
//             "Canonical bytes"), as the Node host masks a token it obtained: an input masking would change is misuse for a
//             create-if-absent or an exclusive create; the quarantine archive is written as given.
//   sources   in the declared `form` ('files' or 'handle'), captured from host.setSource()'s table at snapshot time, so a
//             later change to the table is not seen through an earlier snapshot. The capture is the spec, the includes and the
//             listed folders; host.setSourceProblem(path, kind) makes one entry unreadable and host.failSourceListing(prefix,
//             kind) makes a folder unlistable — and with it every requested prefix that covers it — both reported, never
//             dropped. `sources.maxFiles`, `maxBytes` (one entry) and `maxTotalBytes` bound one capture; it is refused whole
//             over the first or the last, and a listing stops visiting at the first entry over them (host.sourceVisits()).
//   storage   engine/transport/memory-storage-port.js, watched: open({ role, purpose }) → { storage, release }: 'apply' is ONE workspace kept for the host's life; every other
//             purpose is a fresh bounded createMemoryStorage. host.storageState() counts what is open. The storage handed out
//             is a tracked view: each call is logged, and after release every call is refused (misuse). The owner / child
//             release order of a real SDK session is not modelled here.
//   staging   only when `options.staging` is given ({ limits? }): the local download sink. host.stagingState() is what the
//             maker's folder shows (fragments, tree, spec, baseline) and how many staged entries are unpublished. A commit
//             walks today's steps — checks, fragments, tree, spec, best-effort baseline — and answers at the one it reached;
//             abort discards only what was never published. A session neither published nor aborted fails assertDone.
//   authority approvals given as `authority.approvals` ({ id, op, target, principal, intentDigest, grantVersion, expired? });
//             host.ports.authority is bound to the record `authority.approval` names (the first by default) and
//             host.authorityFor(id) hands out another port on the same state. Records are deep-copied at registration and
//             each target names its `solution`. Each record is spent once; ONE HOLD PER SOLUTION (the resource the host
//             serializes on) from a claim until its owner and generation settle it with an established outcome; a lost or
//             rejected claim or settle, or a settle of 'unknown', is terminal for that token and keeps the resource held until
//             host.reconcile(target); a claim settles once; an unsettled claim fails assertDone.
//   grant     `grant: { [app]: { rights, version } }`; an app not listed has no grant (null).
//   warn, progress  sinks that log what they are handed.
//
// INJECTIONS — host.inject(target, spec), queued per target and used by the next call to it, in order:
//   'records.write'   { kind: 'conflict' | 'busy' | 'unreadable' } nothing changes; { kind: 'uncertain', committed } the
//                     write is applied (committed: true) or not, and the answer is lost either way; { kind: 'wait', until } the
//                     next publish or retire waits for the promise `until` at its pre-commit boundary, then checks its outer
//                     scope again and commits (or is refused, nothing written) — the other writes leave it queued;
//   'records.read' / 'records.probe'  { unreadable: kind };
//   'records.list'    { overflow: true } | { unreadable: kind };
//   'records.lease'   { kind: 'busy' | 'unreadable' } the lease is not taken;
//   'records.lock'    { kind: 'transient' } the next lock create fails for a moment (a lock file being deleted on Windows): the
//                     locks already taken are given back, the record family tries again within its bound, others answer busy;
//   'storage.open'    { fail: true } the open allocates, fails, cleans its allocation up and rejects;
//   'authority.claim' { lost: true, applied } the claim is spent (applied: true) or not, and answers 'unknown';
//                     { reject: true, applied? } it rejects — read as unknown, so a claim that matched holds the resource;
//   'authority.settle' { lost: true, applied } likewise, answering 'unknown'; { reject: true, applied } it rejects. Either way
//                     the token's settlement is terminal (unknown) and the resource stays held until reconciled;
//   'grant.rightsFor' { reject: true };
//   'staging.commit'  { at: 'checks' } refused; { at: 'fragments' | 'tree' | 'spec', took } that step fails, its effect applied
//                     (took: true — a rename that took effect and reported an error) or not; { at: 'baseline' } not written.
// host.plantLease(name, family, holder, lock?) plants a lock another holder has, judged by LEASE_TABLE: 'live' (held until
// host.releasePlanted), 'dead' (proven dead: reclaimed in every family), 'unknown' (its death cannot be proven, another
// machine's token whose pid runs nowhere here: held by the record, app and pages families, reclaimed by the snapshot family's
// pid rule, as today's snapshot lock does), 'no-pid' (a readable token with a time and no process: the snapshot family reclaims it, as today's snapshot
// lock does; every other family holds it) or 'unreadable' (a token that cannot be read, planted at the clock's now: the
// snapshot family holds it while fresh and reclaims it once aged; every other family answers unreadable). `lock: 'legacy'`
// plants only the pages family's legacy lock, as an old writer holds it.
//
// EVENTS. host.events is a copy of one ordered log of every port call: { seq, invocation, port, op, ...detail }. `seq` is the
// occurrence (1, 2, …), `invocation` the logical invocation id (option `invocation`, 'invocation-1' by default); an http send
// and its outcome share an `attempt` ordinal. The labels are written last and a detail may not carry one, and a sink entry is
// logged whole under `entry`, so no payload can relabel an event. Content never enters the log: a record written (whatever the
// write's answer), a request body and a workspace write appear as their size and a SHA-256 fingerprint, and a workspace key as
// the fingerprint of its canonical JSON text. An http send logs its effect headers (EFFECT_HEADERS) by value and every header
// but the authorization in one digest; the moment the fake server has the request is its own 'handoff' event, apart from the
// 'outcome', which keeps a lost answer's phase. Logged too: every clock.now() read with its value,
// each entropy draw (its kind and size, not what was drawn), the cancellation, every workspace call with its role and purpose,
// and each refusal — a misuse as { disposition: 'refused' } under the port and operation it names, an http outcome as
// 'refused' (not-sent) or 'handed-off'. Clean-up is logged where it happens (lease, storage and snapshot release).
// WHAT THIS LOG IS NOT: it is the host's side of the calls only. It does not show the engine's scopes, which properties the
// engine read off a result, the debts it still owes (a lease to release, a claim to settle) as it saw them, or how its
// concurrent work joined — a replay harness that compares two runs must add those from the engine's side.
// MISUSE (a call the contract refuses: a bad argument, a purpose not declared, a lease handle used after release) is
// recorded and rejected with a TypeError, and fails assertDone even when the caller catches it — unless the test takes it
// with host.takeMisuse(), for a call it makes refused on purpose.

const { createHash } = require('node:crypto');
const { createStrictWebApi } = require('./strict-web-api.js');
const { nodeUrlFacts } = require('./node-url-facts.js');
const { seeded } = require('./support-corpus.js');
const { createCancelController, takeCancel } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');
const { uuidV4FromBytes } = require('../../../../../../plugins/model-apps/engine/ports/entropy.js');
const {
  takeLeaseOptions, lockNames, leaseCovers, leaseNameProblem, LEASE_FAMILIES, LEASE_HOLDERS, LEASE_TABLE, RECORD_UNREADABLE_KINDS,
  CONFIGURATION_STATE_RECORD, recordRule, takeRecords, unguardedAllows, identityProblem, PUBLISH_ACTIONS, RECORD_NAMESPACE, ownerExpired,
  exclusiveCreateProblem,
} = require('../../../../../../plugins/model-apps/engine/ports/records.js');
const { readableBytes, plainDataCopy } = require('../../../../../../plugins/model-apps/engine/ports/shape.js');
const { takeClaimRequest, takeSettleOutcome } = require('../../../../../../plugins/model-apps/engine/ports/authority.js');
const { takeSinkEntry, ANY_SINK_CODE } = require('../../../../../../plugins/model-apps/engine/ports/sinks.js');
const { stagingKeyOf, stagingOverLimit } = require('../../../../../../plugins/model-apps/engine/ports/staging.js');
const { confinePortableName } = require('../../../../../../plugins/model-apps/engine/support/logical-path.js');
const { isLogicalPath, isLogicalPrefix, isSourcePath, isSourcePrefix, takeSourceRequest, checkSourceListing, MAX_SOURCE_FILES, MAX_SOURCE_BYTES } = require('../../../../../../plugins/model-apps/engine/ports/sources.js');
const { createMemoryStoragePort } = require('../../../../../../plugins/model-apps/engine/transport/memory-storage-port.js');

const START = Date.UTC(2025, 0, 1);
const ORIGIN = 'https://contoso.crm.dynamics.com';
const AUDIENCE = 'dataverse';
// Let the promise continuations a fired timer started run (and arm their own timers) before the next one fires.
const flush = () => new Promise((resolve) => { setImmediate(resolve); });
const copyBytes = (bytes) => new Uint8Array(bytes);
const toBytes = (content) => (typeof content === 'string' ? new Uint8Array(Buffer.from(content, 'utf8')) : copyBytes(content));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const EVENT_LABELS = Object.freeze(['seq', 'invocation', 'port', 'op']);
// The request headers whose value decides what a Dataverse write does: a conditional write, a representation preference, the
// solution a component is created in. Logged by value; every other header only through the send's digest.
const EFFECT_HEADERS = Object.freeze(['if-match', 'if-none-match', 'prefer', 'mscrm.solutionuniquename', 'mscrm.mergelabels', 'content-type']);
// Each host is a separate owner authority, as two processes are: a stamp names the host that minted it.
let lastOwnerAuthority = 0;
// The injected early faults (records.write) each kind of write can report, before it judges the record: a write under a lease
// any of them; an unguarded publication takes no lock, so never busy, and answers conflict only from the record actually there
// (other bytes under a name it must not replace), never from an injection: a 'replace' never conflicts, and the same bytes
// reconcile (done, kept); a retirement removes whatever is there, so never a conflict either.
const EARLY_FAULTS = Object.freeze({
  guarded: new Set(['conflict', 'busy', 'unreadable']), publish: new Set(['unreadable']), retire: new Set(['unreadable']),
});
const deepFreeze = (value) => {
  if (value !== null && typeof value === 'object') { for (const item of Object.values(value)) deepFreeze(item); Object.freeze(value); }
  return value;
};
// An unguarded grant ({ kind: [action, …] }) as a frozen copy; anything else as it is, for the records checker to refuse.
const frozenGrant = (grant) => {
  if (grant === null || typeof grant !== 'object' || Array.isArray(grant) || !Object.values(grant).every(Array.isArray)) return grant;
  return Object.freeze(Object.fromEntries(Object.entries(grant).map(([kind, actions]) => [kind, Object.freeze([...actions])])));
};
// A canonical JSON text (keys sorted), so two descriptions of one target compare equal whatever order they were built in.
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

/**
 * A clock and a timer queue moved only by the test. Timers fire in time order; each sees now() at its own due time.
 * @param {number} [start] epoch milliseconds
 */
function createManualTime(start = START) {
  const state = { now: start, next: 1 };
  const timers = new Map();
  return Object.freeze({
    now: () => state.now,
    setTimeout(fn, ms) {
      const id = state.next;
      state.next += 1;
      timers.set(id, { at: state.now + Math.max(0, Number(ms) || 0), fn });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    pending: () => timers.size,
    async advance(ms) {
      const target = state.now + ms;
      await flush();
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        timers.delete(due[0]);
        state.now = due[1].at;
        due[1].fn();
        await flush();
      }
      state.now = target;
      await flush();
    },
  });
}

const INJECTIONS = Object.freeze({
  'records.write': (s) => ['conflict', 'busy', 'unreadable'].includes(s.kind) || (s.kind === 'uncertain' && typeof s.committed === 'boolean')
    || (s.kind === 'wait' && s.until !== null && typeof s.until === 'object' && typeof s.until.then === 'function'),
  'records.read': (s) => RECORD_UNREADABLE_KINDS.includes(s.unreadable),
  'records.probe': (s) => RECORD_UNREADABLE_KINDS.includes(s.unreadable),
  'records.list': (s) => s.overflow === true || RECORD_UNREADABLE_KINDS.includes(s.unreadable),
  'records.lease': (s) => s.kind === 'busy' || s.kind === 'unreadable',
  'records.lock': (s) => s.kind === 'transient',
  'storage.open': (s) => s.fail === true,
  'authority.claim': (s) => (s.reject === true && (s.applied === undefined || typeof s.applied === 'boolean')) || (s.lost === true && typeof s.applied === 'boolean'),
  'authority.settle': (s) => (s.lost === true || s.reject === true) && typeof s.applied === 'boolean',
  'grant.rightsFor': (s) => s.reject === true,
  // The commit step that fails: 'checks' refuses; 'fragments' | 'tree' | 'spec' fail with (took: true) or without the step's
  // effect; 'baseline' is the best-effort baseline not written.
  'staging.commit': (s) => s.at === 'checks' || s.at === 'baseline' || (['fragments', 'tree', 'spec'].includes(s.at) && typeof s.took === 'boolean'),
});

/**
 * @param {{
 *   seed?: number, start?: number, origin?: string, allow?: Record<string, string[]>, credentials?: 'host' | 'engine', token?: string,
 *   idleTimeout?: boolean,
 *   invocation?: string,
 *   sources?: { form?: 'files' | 'handle', files?: Record<string, string | Uint8Array>, problems?: { path: string, kind: string }[],
 *     maxFiles?: number, maxBytes?: number, maxTotalBytes?: number },
 *   records?: { writes?: 'cas' | 'under-lease', families?: Record<string, string>, waitMs?: number, listMax?: number,
 *     foldsCase?: boolean, enforceOrder?: { workspaceApp: string } },
 *   storage?: { purposes?: string[], maxBytes?: number, maxEntries?: number },
 *   staging?: { limits?: { maxEntries?: number, maxTotalBytes?: number } },
 *   authority?: { approvals?: { op: string, target: object, principal: object, intentDigest: string, grantVersion: string | null, expired?: boolean }[] },
 *   grant?: Record<string, { rights: string[], version: string }>,
 * }} [options]
 */
function createMemoryHost(options = {}) {
  const {
    seed = 1, start = START, origin = ORIGIN, credentials = 'host', token = 'memory-host-token', invocation = 'invocation-1',
  } = options;
  const allow = options.allow || { [AUDIENCE]: [new URL(origin).origin] };
  const time = createManualTime(start);
  const log = [];
  const problems = [];
  const queues = new Map(Object.keys(INJECTIONS).map((target) => [target, []]));
  // The labels are written last and a detail may not carry one, so nothing a port call hands over can relabel or renumber its
  // own event; a payload the host does not own (a sink entry) is logged whole under `entry`.
  const event = (port, op, detail = {}) => {
    for (const key of EVENT_LABELS) if (Object.prototype.hasOwnProperty.call(detail, key)) throw new TypeError(`memory host: an event detail may not carry ${key}`);
    log.push(Object.freeze({ ...detail, seq: log.length + 1, invocation, port, op }));
  };
  // A refused call is logged as the refusal it is — the port and operation its message names, e.g. 'records.read: …' — so the
  // log tells a call the host handed on from one it turned away.
  const misuse = (message) => {
    problems.push(`misuse: ${message}`);
    const named = /^([a-z][\w.]*)\.(\w+):/i.exec(message);
    event(named ? named[1] : 'host', named ? named[2] : 'misuse', { disposition: 'refused' });
    return Promise.reject(new TypeError(`memory host: ${message}`));
  };
  // The same refusal, thrown, for a method the contract answers synchronously.
  const misuseNow = (message) => {
    misuse(message).catch(() => {});
    throw new TypeError(`memory host: ${message}`);
  };
  const injected = (target) => queues.get(target).shift();

  // ---- clock, entropy, cancel, url --------------------------------------------------------------------------------------
  const sleeps = new Set();
  const clock = Object.freeze({
    // Every read through the port is logged with the value it gave: a decision made on the clock is visible in the log.
    now: () => { const value = time.now(); event('clock', 'now', { value }); return value; },
    sleep(ms, sleepOptions) {
      if (!(typeof ms === 'number' && Number.isFinite(ms) && ms >= 0)) return misuse('clock.sleep: ms is a finite number, 0 or more');
      // Every consumer below uses the value its taker returned — what was checked is what is used.
      const takenCancel = takeCancel(sleepOptions && sleepOptions.cancel, 'cancel');
      if (takenCancel.problems.length) return misuse('clock.sleep: { cancel } is a cancel port');
      const cancel = takenCancel.port;
      event('clock', 'sleep', { ms });
      if (cancel.isCancelled()) return Promise.resolve({ kind: 'cancelled' });
      return new Promise((resolve) => {
        const entry = { done: false };
        sleeps.add(entry);
        const finish = (kind) => {
          if (entry.done) return;
          entry.done = true;
          sleeps.delete(entry);
          time.clearTimeout(entry.timer);
          if (entry.unsubscribe) entry.unsubscribe();
          resolve({ kind });
        };
        entry.timer = time.setTimeout(() => finish('elapsed'), ms);
        entry.unsubscribe = cancel.subscribe(() => finish('cancelled'));
      });
    },
  });

  const random = seeded(seed);
  const draw = (n) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) out[i] = Math.floor(random() * 256);
    return out;
  };
  // Each draw is logged — which kind and how many bytes, never what was drawn.
  const entropy = Object.freeze({
    uuid: () => { event('entropy', 'uuid'); return uuidV4FromBytes(draw(16)); },
    bytes(n) {
      if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('entropy.bytes: n is a whole number, 0 or more');
      event('entropy', 'bytes', { n });
      return draw(n);
    },
  });

  const controller = createCancelController();
  const url = Object.freeze({ parse: nodeUrlFacts });

  // ---- http ---------------------------------------------------------------------------------------------------------------
  const idleTimeout = options.idleTimeout === true;
  const api = createStrictWebApi({ origin, setTimeout: time.setTimeout, clearTimeout: time.clearTimeout, port: { now: time.now, allow, credentials, idleTimeout } });
  const attempts = { last: 0 };
  function send(call) {
    const outcome = api.send(call);
    // The fake records the attempt synchronously, before reading anything of it, so its last record is this call's — the
    // owned snapshot it checked, so the fingerprint is of the bytes it matched, not of the caller's buffer now.
    const sent = api.sent.at(-1);
    attempts.last += 1;
    const attempt = attempts.last;
    // The headers that change what a write does are logged by name and value (none of them carries a secret); every header is
    // in one canonical digest, the authorization one left out, so two sends that differ in any other header differ here too.
    const names = Object.keys(sent.headers).filter((name) => name !== 'authorization').sort();
    const effect = names.filter((name) => EFFECT_HEADERS.includes(name));
    event('http', 'send', {
      attempt, ...(sent.audience === undefined ? {} : { audience: sent.audience }), method: sent.method, url: sent.url,
      ...(effect.length ? { effectHeaders: Object.fromEntries(effect.map((name) => [name, [...sent.headers[name]]])) } : {}),
      ...(names.length ? { headersSha256: sha256(Buffer.from(canonical(names.map((name) => [name, sent.headers[name]])), 'utf8')) } : {}),
      ...(sent.body ? { bodyBytes: sent.body.length, bodySha256: sha256(sent.body) } : {}),
    });
    if (sent.handedOff) event('http', 'handoff', { attempt });
    return outcome.then((answer) => {
      // 'refused': the host answered that nothing left it; 'handed-off': the request reached the fake server.
      event('http', 'outcome', {
        attempt, disposition: answer.kind === 'not-sent' ? 'refused' : 'handed-off', kind: answer.kind,
        ...(answer.cause ? { cause: answer.cause } : {}), ...(answer.phase ? { phase: answer.phase } : {}), ...(answer.status ? { status: answer.status } : {}),
      });
      return answer;
    });
  }
  const tokens = Object.freeze({
    identity: () => 'memory-host-profile',
    read: ({ resource } = {}) => {
      event('http.tokens', 'read', { resource });
      return { token, expiresOn: time.now() + 3_600_000, identity: 'memory-host-profile' };
    },
  });
  // It serves exactly the audiences it has an origin allow-list for.
  const audiences = Object.freeze(Object.keys(allow));
  const http = Object.freeze(credentials === 'engine' ? { credentials, audiences, idleTimeout, send, tokens } : { credentials, audiences, idleTimeout, send });

  // ---- records ------------------------------------------------------------------------------------------------------------
  // The leases follow LEASE_TABLE, the disk protocol of each family (engine/ports/records.js): the lock files a lease takes, the
  // holder and unreadable-token rules and the write its family gives; RECORD_NAMESPACE says which record a lease covers.
  const recordOptions = options.records || {};
  const writes = recordOptions.writes || 'cas';
  const families = Object.freeze({
    ...(recordOptions.families || Object.fromEntries(LEASE_FAMILIES.map((family) => {
      const onDisk = LEASE_TABLE[family].writes;
      return [family, writes === 'cas' && onDisk !== 'none' ? 'cas' : onDisk];
    }))),
  });
  const waitMs = recordOptions.waitMs === undefined ? 1000 : recordOptions.waitMs;
  // A transient create failure is tried again on this host's clock, a tenth of the bound later.
  const retryMs = Math.max(1, Math.floor(waitMs / 10));
  // The volume's case rule, for lock names only: a record's name is its own, exactly.
  const lockKey = (lockName) => (recordOptions.foldsCase === true ? lockName.toLowerCase() : lockName);
  // An order check names the app the workspace is for: { workspaceApp }. Anything else is a fixture mistake, refused loudly.
  const enforceOrder = recordOptions.enforceOrder === undefined ? null : recordOptions.enforceOrder;
  if (enforceOrder !== null && !(typeof enforceOrder === 'object' && typeof enforceOrder.workspaceApp === 'string' && enforceOrder.workspaceApp.length > 0)) {
    throw new TypeError('memory host: records.enforceOrder is { workspaceApp: <the app the workspace is for> }');
  }
  const workspaceApp = enforceOrder === null ? null : enforceOrder.workspaceApp;
  const listMax = recordOptions.listMax === undefined ? 1000 : recordOptions.listMax;
  const store = new Map(); // name → { bytes, version } | { damaged: kind }
  const versions = { last: 0 };
  const nextVersion = () => { versions.last += 1; return `v${versions.last}`; };
  // lock key (lockKey of lockNames) → { lease } for an engine lease, or { planted: { holder, at } } for another holder's.
  const locks = new Map();
  const waiting = new Map(); // lock key → retries of 'record' family takers waiting for it, in order
  const waits = new Set(); // every bounded wait not yet settled: one still open at the end of a test is a problem
  const handles = new WeakMap(); // handle → the engine lease it is
  const liveLeases = new Set();
  const validName = (name) => typeof name === 'string' && name.length > 0;

  // The canonical bytes of a write (records.js, "Canonical bytes"): a host on disk masks the secrets it noted, so this one masks
  // the strings host.noteSecret gave it — in UTF-8 text, and in bytes that are not UTF-8 wherever they spell one, as the Node
  // host masks both — and writes the quarantine archive as given, as the Node host does.
  const noted = [];
  const UTF8 = new TextDecoder('utf-8', { fatal: true });
  function maskedBinary(bytes) {
    let out = Buffer.from(bytes);
    for (const secret of noted) {
      const spelled = Buffer.from(secret, 'utf8');
      for (let at = out.indexOf(spelled); at >= 0; at = out.indexOf(spelled, at + 8)) out = Buffer.concat([out.subarray(0, at), Buffer.from('[masked]'), out.subarray(at + spelled.length)]);
    }
    return new Uint8Array(out);
  }
  function maskedOf(name, bytes) {
    if (!noted.length || recordRule(name).kind === 'quarantine-archive') return copyBytes(bytes);
    let text;
    try { text = UTF8.decode(bytes); } catch { return maskedBinary(bytes); }
    const masked = noted.reduce((sofar, secret) => sofar.split(secret).join('[masked]'), text);
    return masked === text ? copyBytes(bytes) : toBytes(masked);
  }
  const sameBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);
  function apply(name, change) {
    if (change.remove) store.delete(name);
    else store.set(name, { bytes: copyBytes(change.bytes), version: change.version });
  }
  const EXISTING = Symbol('existing');
  // One write, judged against the current record: `expect` is the version the caller holds, null for an exclusive create,
  // EXISTING for a write that changes only a record that is there, or undefined for an upsert. An injected 'uncertain' fault
  // is a fault AFTER a possible commit, so it stays queued until a write gets that far: a conflict before it does not use it.
  // `answers` are the injected early faults (EARLY_FAULTS) the write can report; any other stays queued for the next write that can.
  function judgedWrite(op, name, { bytes, remove = false, expect, answers = EARLY_FAULTS.guarded }) {
    // Every event of a write carries the size and fingerprint of the bytes it tried to write, whatever the answer: two writes of
    // different bytes are two different events even when both were refused or both lost their answer.
    const content = remove ? {} : { size: bytes.length, sha256: sha256(bytes) };
    const queue = queues.get('records.write');
    const early = queue.length && answers.has(queue[0].kind) ? queue.shift() : null;
    if (early) {
      event('records', op, { name, kind: early.kind, injected: true, ...content });
      return early.kind === 'unreadable' ? { kind: 'unreadable', unreadable: 'damaged' } : { kind: early.kind };
    }
    const current = store.get(name);
    if (current && 'damaged' in current) { event('records', op, { name, kind: 'unreadable', ...content }); return { kind: 'unreadable', unreadable: current.damaged }; }
    const matches = expect === undefined ? true
      : expect === EXISTING ? current !== undefined
        : expect === null ? current === undefined
          : current !== undefined && current.version === expect;
    if (!matches) { event('records', op, { name, kind: 'conflict', ...content }); return { kind: 'conflict' }; }
    const change = remove ? { remove: true } : { bytes, version: nextVersion() };
    const late = queue.length && queue[0].kind === 'uncertain' ? queue.shift() : null;
    if (late) {
      if (late.committed) apply(name, change);
      event('records', op, { name, kind: 'uncertain', committed: late.committed, injected: true, ...content });
      return { kind: 'uncertain' };
    }
    apply(name, change);
    event('records', op, { name, kind: 'done', ...(remove ? {} : { version: change.version }), ...content });
    return remove ? { kind: 'done' } : { kind: 'done', version: change.version };
  }
  // A write under a lease is authorized by the lease's family, its name, its handle and the action: an active handle this store
  // gave, of a family this store lets write, whose lease the namespace says covers that action on that very record.
  function unauthorized(lease, name, action) {
    const held = lease !== null && typeof lease === 'object' ? handles.get(lease) : undefined;
    if (held === undefined || !held.active) return 'the lease is not an active lease this store gave';
    if (families[held.family] === 'none') return `a ${held.family} lease authorizes no write here`;
    if (!leaseCovers(held.family, held.name, name, action)) return `a ${held.family} lease on ${held.name} does not cover ${action} of ${name}`;
    return null;
  }

  // The outer scope an unguarded write of `name` needs (records.js, "Outer scope"): why `under` does not give it, or null. A
  // handle is found by identity among the ones this store lent; the check and the write are one synchronous step here.
  function outerProblem(name, under) {
    const { outer } = recordRule(name);
    if (!outer.length) return under === undefined ? null : `${name} is written under no lease`;
    const held = under !== null && typeof under === 'object' ? handles.get(under) : undefined;
    if (held === undefined || !held.active) return `${name} is written only under a live ${outer.join(' or ')} lease this store lent`;
    return outer.includes(held.family) ? null : `a ${held.family} lease does not cover ${name}`;
  }
  // What another holder's lock means to a taker of `family`, by the table: 'free', 'reclaim' or the answer ('busy' | 'unreadable').
  function judge(lockName, family) {
    const lock = locks.get(lockName);
    if (lock === undefined) return 'free';
    if (lock.lease) return 'busy';
    const { holder, at } = lock.planted;
    if (holder === 'unreadable') {
      const rule = LEASE_TABLE[family].unreadable;
      return rule.agedAfterMs !== null && time.now() - at > rule.agedAfterMs ? rule.aged : rule.fresh;
    }
    return LEASE_TABLE[family].holders[holder];
  }
  function freeLock(lockName) {
    locks.delete(lockName);
    const queue = waiting.get(lockName);
    if (queue && queue.length) queue.shift()();
  }
  // Take every lock of the lease in order; on the first that is not free, give back the ones taken (in reverse) and answer why.
  // An injected transient failure refuses the create itself: nothing is taken at that lock, and it is not another holder's.
  function acquire(lease) {
    const taken = [];
    for (const lockName of lease.locks) {
      const verdict = judge(lockName, lease.family);
      if ((verdict === 'free' || verdict === 'reclaim') && queues.get('records.lock').length) {
        injected('records.lock');
        event('records', 'lock-create', { name: lease.name, family: lease.family, kind: 'transient', injected: true });
        for (const back of taken.reverse()) freeLock(back);
        return { verdict: 'busy', lockName, transient: true };
      }
      if (verdict === 'free' || verdict === 'reclaim') {
        if (verdict === 'reclaim') event('records', 'lease-reclaimed', { name: lease.name, family: lease.family, holder: locks.get(lockName).planted.holder });
        locks.set(lockName, { lease });
        taken.push(lockName);
        continue;
      }
      for (const back of taken.reverse()) freeLock(back);
      return { verdict, lockName };
    }
    return null;
  }

  async function runLease(lease, fn) {
    liveLeases.add(lease);
    event('records', 'lease-taken', { name: lease.name, family: lease.family });
    try {
      const value = await fn(lease.handle);
      return { kind: 'held', value };
    } finally {
      // Joined, not revoked: every borrower the handle was lent to settles before the release, a detached one included, so its
      // `held` is true; no borrow begins once the holder's callback settled.
      lease.closing = true;
      while (lease.borrows.size) await Promise.allSettled([...lease.borrows]);
      lease.active = false;
      liveLeases.delete(lease);
      event('records', 'lease-released', { name: lease.name, family: lease.family });
      for (const lockName of [...lease.locks].reverse()) freeLock(lockName);
    }
  }

  function withLease(name, leaseOptions, fn) {
    if (!validName(name)) return misuse('records.withLease: name is non-empty text');
    const takenOptions = takeLeaseOptions(leaseOptions);
    if (takenOptions.problems.length) return misuse('records.withLease: options are { family, borrow? }');
    if (typeof fn !== 'function') return misuse('records.withLease: the callback is a function');
    const { family, borrow } = takenOptions.value;
    if (!Object.prototype.hasOwnProperty.call(families, family)) return misuse(`records.withLease: the family ${family} is not one this store gives`);
    const misplaced = leaseNameProblem(family, name);
    if (misplaced) return misuse(`records.withLease: ${misplaced}`);
    const names = lockNames(family, name).map(lockKey);
    if (borrow !== undefined) {
      // A nested caller lends the handle it holds: no new lease, and no release — the holder releases, after this settles.
      const lent = handles.get(borrow);
      // The whole ordered lock vector, not its first lock: a pages lease on 'App' holds 'pages-App.lock', and 'APP' names
      // 'pages-APP.lock' — the same file only where the volume folds case (lockKey). Same store (a handle of this WeakMap),
      // same family, an active handle whose holder has not settled.
      const sameLocks = lent !== undefined && lent.locks.length === names.length && lent.locks.every((lock, index) => lock === names[index]);
      if (!lent || !lent.active || lent.closing || lent.family !== family || !sameLocks) {
        return misuse('records.withLease: only an active handle on the same resource may be borrowed, before its holder\'s callback settles');
      }
      event('records', 'lease-borrowed', { name, family });
      const running = Promise.resolve().then(() => fn(borrow));
      const settled = running.then(() => {}, () => {});
      lent.borrows.add(settled);
      settled.then(() => { lent.borrows.delete(settled); });
      return running.then((value) => ({ kind: 'held', value }));
    }
    // The caller's obligation, checked on request: an active app lease on the PARENT app is held before the pages lease (the
    // pages' own app), the configuration state's record lease and the snapshot lease (the app the workspace is for) — LEASE_TABLE's
    // `before`. The app's name is case-insensitive, so the parent is matched by its app lock, as the volume names it.
    const parentApp = family === 'pages' ? name
      : (family === 'snapshot' || (family === 'record' && name === CONFIGURATION_STATE_RECORD)) ? workspaceApp : null;
    if (workspaceApp !== null && parentApp !== null) {
      const parentLock = lockKey(lockNames('app', parentApp)[0]);
      if (![...liveLeases].some((held) => held.family === 'app' && held.active && held.locks[0] === parentLock)) {
        return misuse(`records.withLease: the app lease on ${parentApp} is taken before a ${family} lease on ${name}`);
      }
    }
    const injection = injected('records.lease');
    if (injection) { event('records', 'lease', { name, family, kind: injection.kind, injected: true }); return Promise.resolve({ kind: injection.kind }); }
    const lease = { name, family, locks: names, handle: Object.freeze({}), active: true, closing: false, borrows: new Set() };
    handles.set(lease.handle, lease);
    const refused = acquire(lease);
    if (refused === null) return runLease(lease, fn);
    const answer = (kind) => { event('records', 'lease', { name, family, kind }); return { kind }; };
    if (LEASE_TABLE[family].wait !== 'bounded') return Promise.resolve(answer(refused.verdict));
    // The 'record' family waits, boundedly, on this host's clock — never by blocking: the holder must be able to release.
    // A lock another holder has is retried when it is freed; a create that failed for a moment is retried a little later.
    return new Promise((resolve, reject) => {
      const wait = { done: false, last: refused, poll: null };
      waits.add(wait);
      const queueFor = (lockName) => {
        if (!waiting.has(lockName)) waiting.set(lockName, []);
        return waiting.get(lockName);
      };
      const stopPolling = () => { if (wait.poll !== null) { time.clearTimeout(wait.poll); wait.poll = null; } };
      const retry = () => {
        if (wait.done) return;
        stopPolling();
        const again = acquire(lease);
        if (again !== null) { wait.last = again; follow(again); return; }
        wait.done = true;
        waits.delete(wait);
        time.clearTimeout(wait.timer);
        runLease(lease, fn).then(resolve, reject);
      };
      const follow = (why) => {
        if (why.transient) wait.poll = time.setTimeout(retry, retryMs);
        else queueFor(why.lockName).push(retry);
      };
      wait.timer = time.setTimeout(() => {
        if (wait.done) return;
        wait.done = true;
        waits.delete(wait);
        stopPolling();
        const queue = queueFor(wait.last.lockName);
        if (queue.includes(retry)) queue.splice(queue.indexOf(retry), 1);
        resolve(answer(wait.last.verdict));
      }, waitMs);
      follow(refused);
    });
  }

  const recordsBase = {
    persistent: false,
    coordination: 'process',
    writes,
    families,
    read(name) {
      if (!validName(name)) return misuse('records.read: name is non-empty text');
      const injection = injected('records.read');
      const current = store.get(name);
      event('records', 'read', { name });
      if (injection) return Promise.resolve({ unreadable: injection.unreadable });
      if (current === undefined) return Promise.resolve(null);
      if ('damaged' in current) return Promise.resolve({ unreadable: current.damaged });
      return Promise.resolve({ bytes: copyBytes(current.bytes), version: current.version });
    },
    probe(name) {
      if (!validName(name)) return misuse('records.probe: name is non-empty text');
      const injection = injected('records.probe');
      const current = store.get(name);
      event('records', 'probe', { name });
      if (injection) return Promise.resolve({ unreadable: injection.unreadable });
      if (current !== undefined && 'damaged' in current) return Promise.resolve({ unreadable: current.damaged });
      return Promise.resolve({ present: current !== undefined });
    },
    list(prefix) {
      if (typeof prefix !== 'string') return misuse('records.list: prefix is text');
      const injection = injected('records.list');
      event('records', 'list', { prefix });
      if (injection) return Promise.resolve(injection.overflow ? { overflow: true } : { unreadable: injection.unreadable });
      // One synchronous pass over the one Map: the listing is a single state of the store, between two operations.
      const names = [...store.keys()].filter((name) => name.startsWith(prefix)).sort();
      if (names.length > listMax) return Promise.resolve({ overflow: true });
      const entries = names.map((name) => {
        const current = store.get(name);
        return 'damaged' in current ? { name, problem: current.damaged } : { name, version: current.version };
      });
      return Promise.resolve({ entries, complete: true });
    },
    withLease,
  };
  // Bytes of any realm are bytes, as the records checker reads them; a copy is taken before the write is judged.
  const isBytes = (value) => readableBytes(value);
  // A cas store writes a family's records by compare-and-swap only where it advertises 'cas' for that family: a family it
  // advertises 'none', or does not give, writes nothing — what it says is what it does.
  const casRefused = (name) => {
    const { family } = recordRule(name);
    return families[family] === 'cas' ? null : `the ${family} family writes no record here`;
  };
  const casWrites = {
    write(name, bytes, writeOptions) {
      if (!validName(name) || !isBytes(bytes)) return misuse('records.write: (name, bytes, { ifVersion })');
      const ifVersion = writeOptions ? writeOptions.ifVersion : undefined;
      if (!(ifVersion === null || (typeof ifVersion === 'string' && ifVersion.length > 0))) return misuse('records.write: ifVersion is a version, or null for an exclusive create');
      const refused = casRefused(name);
      if (refused) return misuse(`records.write: ${refused}`);
      const body = maskedOf(name, bytes);
      // An exclusive create (ifVersion null) answers by byte equality: an input masking would change is refused, as createExclusive's.
      if (ifVersion === null && !sameBytes(body, bytes)) return misuse(`records.write: masking changes the bytes of ${name} (records.js, "Canonical bytes")`);
      return Promise.resolve(judgedWrite('write', name, { bytes: body, expect: ifVersion }));
    },
    remove(name, removeOptions) {
      const ifVersion = removeOptions ? removeOptions.ifVersion : undefined;
      if (!validName(name) || !(typeof ifVersion === 'string' && ifVersion.length > 0)) return misuse('records.remove: (name, { ifVersion })');
      const refused = casRefused(name);
      if (refused) return misuse(`records.remove: ${refused}`);
      return Promise.resolve(judgedWrite('remove', name, { remove: true, expect: ifVersion }));
    },
  };
  // An exclusive create is the volume's own exclusion, not a right a lease family gives: it needs no lease and is not governed
  // by `families`, which says what a HOLDER of each family may write under its lease. Which records it may make is the
  // namespace's own rule (`exclusive`): never the snapshot record (its lease creates it) nor a kind publish makes.
  const leaseWrites = {
    createExclusive(name, bytes) {
      if (!validName(name) || !isBytes(bytes)) return misuse('records.createExclusive: (name, bytes)');
      const ineligible = exclusiveCreateProblem(name);
      if (ineligible) return misuse(`records.createExclusive: ${ineligible}`);
      const body = maskedOf(name, bytes);
      if (!sameBytes(body, bytes)) return misuse(`records.createExclusive: masking changes the bytes of ${name} (records.js, "Canonical bytes")`);
      return Promise.resolve(judgedWrite('createExclusive', name, { bytes: body, expect: null }));
    },
    replaceUnderLease(lease, name, bytes) {
      if (!validName(name) || !isBytes(bytes)) return misuse('records.replaceUnderLease: (lease, name, bytes)');
      const refused = unauthorized(lease, name, 'replace');
      if (refused) return misuse(`records.replaceUnderLease: ${refused}`);
      // A replace changes a record that is there. It also creates an absent one only where the family gives 'upsert' AND the
      // namespace says that lease's writer creates the record (the configuration state, a first snapshot tombstone).
      const held = handles.get(lease);
      const creates = families[held.family] === 'upsert' && leaseCovers(held.family, held.name, name, 'create');
      const expect = creates ? undefined : EXISTING;
      return Promise.resolve(judgedWrite('replaceUnderLease', name, { bytes: maskedOf(name, bytes), expect }));
    },
    removeUnderLease(lease, name) {
      if (!validName(name)) return misuse('records.removeUnderLease: (lease, name)');
      const refused = unauthorized(lease, name, 'remove');
      if (refused) return misuse(`records.removeUnderLease: ${refused}`);
      return Promise.resolve(judgedWrite('removeUnderLease', name, { remove: true, expect: EXISTING }));
    },
  };
  // Unguarded writes, granted per record kind (`records.unguarded`), and the owner service (`records.owner: true`). An
  // incarnation of this "process" is a counter: the host's own is alive, one host.ownerStamp({ dead: true }) minted is dead, and
  // any stamp it did not mint as dead — another host's, an older { pid, at } one, a live sibling's — is unknown, never dead.
  // The grant is copied and frozen as the host is made, and only the copy is read: a caller that changes the object it passed
  // grants nothing more. A grant of the wrong shape is passed on as it is, for the checker below to refuse.
  const unguardedGrant = frozenGrant(recordOptions.unguarded);
  lastOwnerAuthority += 1;
  const incarnations = { authority: lastOwnerAuthority, own: 1, last: 1, dead: new Set() };
  const stampOf = (id) => Object.freeze({ v: 1, host: 'memory', authority: incarnations.authority, id });
  const minted = { last: 0 };
  const unguardedWrites = {};
  // An injected wait (records.write { kind: 'wait' }) at the head of the queue, taken by the next publish or retire.
  const heldWait = () => {
    const queued = queues.get('records.write');
    return queued.length && queued[0].kind === 'wait' ? queued.shift() : null;
  };
  if (unguardedGrant !== undefined && Object.values(unguardedGrant).some((actions) => actions.some((action) => PUBLISH_ACTIONS.includes(action)))) {
    unguardedWrites.publish = (name, bytes, publishOptions) => {
      const action = publishOptions !== null && typeof publishOptions === 'object' ? publishOptions.action : undefined;
      if (!validName(name) || !isBytes(bytes) || !PUBLISH_ACTIONS.includes(action)) return misuse('records.publish: (name, bytes, { action, under? })');
      if (!unguardedAllows(unguardedGrant, name, action)) return misuse(`records.publish: ${action} of ${name} is not granted unguarded`);
      // The handle is taken once, here: a wait re-checks THIS handle, never what the caller's options name by then.
      const { under } = publishOptions;
      const outside = outerProblem(name, under);
      if (outside) return misuse(`records.publish: ${outside}`);
      const unbound = identityProblem(name, bytes);
      if (unbound) return misuse(`records.publish: ${unbound}`);
      const body = maskedOf(name, bytes);
      if (action === 'create-if-absent' && !sameBytes(body, bytes)) return misuse(`records.publish: masking changes the bytes of ${name} (records.js, "Canonical bytes")`);
      const held = heldWait();
      if (held) {
        return held.until.then(() => {
          const again = outerProblem(name, under);
          return again ? misuse(`records.publish: ${again}`) : published(name, body, action);
        });
      }
      return published(name, body, action);
    };
    const published = (name, body, action) => {
      const current = store.get(name);
      // A 'create' under a minted name, or a 'create-if-absent': the same bytes already there are this very publication, its
      // reply lost (done for a minted name, kept for a derived one). Nothing is written, so a queued lost acknowledgement (a fault
      // after a commit) is not reached; a fault before the read is.
      const queued = queues.get('records.write');
      const before = queued.length && EARLY_FAULTS.publish.has(queued[0].kind);
      if ((action === 'create' || action === 'create-if-absent') && current && !('damaged' in current) && sameBytes(current.bytes, body) && !before) {
        const kind = action === 'create' ? 'done' : 'kept';
        event('records', 'publish', { name, kind, version: current.version, reconciled: true, size: body.length, sha256: sha256(body) });
        return Promise.resolve({ kind, version: current.version });
      }
      // A 'replace' creates on the first write: an upsert.
      return Promise.resolve(judgedWrite('publish', name, { bytes: body, expect: action === 'replace' ? undefined : null, answers: EARLY_FAULTS.publish }));
    };
  }
  if (unguardedGrant !== undefined && Object.values(unguardedGrant).some((actions) => actions.includes('retire'))) {
    unguardedWrites.retire = (name, retireOptions) => {
      if (!validName(name) || !(retireOptions === undefined || (retireOptions !== null && typeof retireOptions === 'object'))) return misuse('records.retire: (name, { under? }?)');
      if (!unguardedAllows(unguardedGrant, name, 'retire')) return misuse(`records.retire: retire of ${name} is not granted unguarded`);
      const under = retireOptions && retireOptions.under;
      const outside = outerProblem(name, under);
      if (outside) return misuse(`records.retire: ${outside}`);
      const retired = () => judgedWrite('retire', name, { remove: true, expect: undefined, answers: EARLY_FAULTS.retire });
      const held = heldWait();
      if (held) {
        return held.until.then(() => {
          const again = outerProblem(name, under);
          return again ? misuse(`records.retire: ${again}`) : retired();
        });
      }
      return Promise.resolve(retired());
    };
  }
  const owner = recordOptions.owner !== true ? undefined : Object.freeze({
    stamp: () => stampOf(incarnations.own),
    // Only a stamp of exactly this host's shape and authority is judged; a plain-data copy is read, so one that throws is unknown.
    judge(stamp) {
      const copy = plainDataCopy(stamp);
      if (copy === undefined || copy === null || typeof copy !== 'object' || Array.isArray(copy)) return 'unknown';
      if (Object.keys(copy).sort().join() !== 'authority,host,id,v' || copy.v !== 1 || copy.host !== 'memory') return 'unknown';
      if (copy.authority !== incarnations.authority || !Number.isSafeInteger(copy.id)) return 'unknown';
      if (copy.id === incarnations.own) return 'alive';
      return incarnations.dead.has(copy.id) ? 'dead' : 'unknown';
    },
    expired: (at, now) => ownerExpired(at, now),
    uniqueName(kind) {
      const row = RECORD_NAMESPACE.find((r) => r.kind === kind);
      if (!row || !unguardedGrant || !Object.prototype.hasOwnProperty.call(unguardedGrant, kind) || !unguardedGrant[kind].includes('create')) {
        return misuseNow(`records.owner.uniqueName: ${kind} is not a kind granted 'create'`);
      }
      minted.last += 1;
      const id = `m${minted.last}`;
      return Object.freeze({ name: row.names.replace('<id>', id), id });
    },
  });
  const records = Object.freeze({
    ...recordsBase, ...(writes === 'cas' ? casWrites : leaseWrites), ...unguardedWrites,
    ...(unguardedGrant === undefined ? {} : { unguarded: unguardedGrant }), ...(owner === undefined ? {} : { owner }),
  });
  // The host holds itself to the contract it serves: a grant the checker refuses is a fixture mistake, thrown at once.
  const recordsProblems = takeRecords(records).problems;
  if (recordsProblems.length) throw new TypeError(`memory host: records options: ${recordsProblems.map((p) => `${p.code} ${p.at}`).join(', ')}`);

  // ---- sources ------------------------------------------------------------------------------------------------------------
  // The live source is a table of logical paths (setSource / setSourceProblem); a snapshot captures the request's namespace from
  // it at once and answers only from that capture. The table may hold two spellings of one name, as a case-insensitive disk
  // would show them: a folder is matched by its folded spelling, and an alias is reported, never resolved.
  const sourceOptions = options.sources || {};
  const form = sourceOptions.form || 'files';
  const sourceBounds = {
    maxFiles: sourceOptions.maxFiles ?? MAX_SOURCE_FILES,
    maxBytes: sourceOptions.maxBytes ?? MAX_SOURCE_BYTES,
    maxTotalBytes: sourceOptions.maxTotalBytes ?? MAX_SOURCE_BYTES,
  };
  const table = new Map(Object.entries(sourceOptions.files || {}).map(([path, content]) => [path, { bytes: toBytes(content) }]));
  for (const { path, kind } of sourceOptions.problems || []) table.set(path, { problem: kind });
  const failedListings = new Map();
  const openHandles = new Set();
  const folds = (path) => { const composed = path.normalize('NFC'); return [composed.toLowerCase(), composed.toUpperCase()]; };
  const sameFold = (a, b) => { const [al, au] = folds(a); const [bl, bu] = folds(b); return al === bl || au === bu; };
  // Whether the canonical path-set check (the one a listing must pass) finds two spellings of one name among `paths`.
  const aliased = (paths) => checkSourceListing({ paths }, { maxPaths: Number.MAX_SAFE_INTEGER }).length > 0;
  const inFolder = (path, prefix) => {
    const depth = prefix.split('/').length - 1;
    const segments = path.split('/');
    return segments.length > depth && sameFold(segments.slice(0, depth).join('/'), prefix.slice(0, -1));
  };
  // The host's own folder is never part of a namespace: the live table may hold it, but no listing or alias check sees it.
  const visible = () => [...table.keys()].filter((path) => isSourcePath(path));
  // Entries a listing has visited, over the host's life (host.sourceVisits()): a listing walks the table one entry at a time, as
  // a disk enumeration walks a folder, and stops the moment its capture is over the bound — it never collects or sorts first.
  let sourceVisitCount = 0;
  // The failure of the folder `prefix` names, or of any folder beneath it: a folder that cannot be listed leaves every listing
  // that covers it incomplete (matched by folded spelling, as on a case-insensitive disk).
  const failureUnder = (prefix) => {
    for (const [failed, kind] of failedListings) if (failed === prefix || inFolder(failed, prefix)) return kind;
    return null;
  };
  // One folder's listing: every live entry in it — an unreadable one with its problem — or the folder's own failure (or a
  // failure beneath it). An entry spelled with another case of the folder, or two spellings inside it, fail the folder
  // `unsafe`: listing either would pick one. The root '' lists every visible entry. `charge(path, entry)` is told of each entry
  // as it is visited and throws OVER_BOUND to stop the walk.
  function listFolder(prefix, charge) {
    const failed = failureUnder(prefix);
    if (failed) return { problem: failed };
    const entries = [];
    for (const path of table.keys()) {
      if (!isSourcePath(path) || !inFolder(path, prefix)) continue;
      sourceVisitCount += 1;
      charge(path, table.get(path));
      entries.push(path);
    }
    if (entries.some((path) => !path.startsWith(prefix)) || aliased(entries)) return { problem: 'unsafe' };
    return { paths: entries.sort() };
  }
  const tooLarge = (entry) => entry.bytes && entry.bytes.length > sourceBounds.maxBytes;
  // A named path is read only when it is the one live spelling: an exact entry beside another that collides with it in the path
  // set (another case, another composition, a folder spelled another way) is `unsafe`, as an absent one with an alias is.
  function namedEntry(path) {
    const alias = visible().some((live) => live !== path && aliased([path, live]));
    if (alias) return { problem: 'unsafe' };
    return table.has(path) ? table.get(path) : { problem: 'missing' };
  }
  const OVER_BOUND = Symbol('over the capture bound');
  function snapshot(request) {
    const taken = takeSourceRequest(request);
    if (taken.problems.length) {
      return misuse('sources.snapshot: { spec?, include: [logical path], prefixes: [folder/ or the root \'\'] }, one spelling per name, folders disjoint, none reserved');
    }
    const { spec, include, prefixes } = taken.value;
    const named = spec === undefined ? include : [spec, ...include];
    event('sources', 'snapshot', { include: include.length, prefixes: prefixes.length, spec: spec !== undefined });
    const captured = new Map();
    const listings = new Map();
    // Counted while enumerating, as a host on a disk must: every entry answered for (file or problem) and every failed folder
    // against the count bound, every held byte against the total. The capture stops at the first entry over either bound.
    const count = { entries: 0, bytes: 0 };
    const admit = (path, entry) => {
      if (path !== null && captured.has(path)) return;
      count.entries += 1;
      if (entry.bytes && !tooLarge(entry)) count.bytes += entry.bytes.length;
      if (count.entries > sourceBounds.maxFiles || count.bytes > sourceBounds.maxTotalBytes) throw OVER_BOUND;
      if (path !== null) captured.set(path, entry);
    };
    try {
      for (const path of named) admit(path, namedEntry(path));
      for (const prefix of prefixes) {
        // Charged as visited, against what the capture already holds: the walk stops at the first entry over a bound.
        const tentative = { entries: count.entries, bytes: count.bytes };
        const listing = listFolder(prefix, (path, entry) => {
          if (captured.has(path)) return;
          tentative.entries += 1;
          if (entry.bytes && !tooLarge(entry)) tentative.bytes += entry.bytes.length;
          if (tentative.entries > sourceBounds.maxFiles || tentative.bytes > sourceBounds.maxTotalBytes) throw OVER_BOUND;
        });
        listings.set(prefix, listing);
        if (listing.problem) admit(null, listing);
        for (const path of listing.paths || []) admit(path, table.get(path));
      }
    } catch (error) {
      if (error !== OVER_BOUND) throw error;
      event('sources', 'refused', { entries: count.entries, bytes: count.bytes });
      return Promise.reject(Object.assign(new Error('memory host: the capture is over the host bound'), { code: 'too-large' }));
    }    const answer = (entry) => {
      if (tooLarge(entry)) return { problem: 'too-large' };
      return entry.bytes ? { bytes: copyBytes(entry.bytes) } : { problem: entry.problem };
    };
    for (const [path, entry] of captured) captured.set(path, answer(entry));
    if (form === 'files') {
      const files = [];
      const found = [];
      for (const [path, entry] of [...captured].sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (entry.bytes) files.push({ path, bytes: copyBytes(entry.bytes), sha256: sha256(entry.bytes) });
        else found.push({ path, kind: entry.problem });
      }
      for (const [prefix, listing] of listings) if (listing.problem) found.push({ prefix, kind: listing.problem });
      return Promise.resolve({ kind: 'files', files, problems: found });
    }
    const state = { released: false };
    openHandles.add(state);
    const live = (op) => (state.released ? misuse(`sources.${op}: the snapshot was released`) : null);
    // The listed folder a path or a sub-folder lies in, when that folder's listing succeeded.
    const listedFolder = (name) => [...listings].find(([prefix, listing]) => listing.paths && name.startsWith(prefix));
    return Promise.resolve(Object.freeze({
      kind: 'handle',
      read(path) {
        const refused = live('read');
        if (refused) return refused;
        event('sources', 'read', { path });
        if (!isLogicalPath(path)) return Promise.resolve({ problem: 'unsafe' });
        if (!isSourcePath(path)) return Promise.resolve({ problem: 'denied' });
        const entry = captured.get(path);
        if (entry) return Promise.resolve(entry.bytes ? { bytes: copyBytes(entry.bytes) } : { problem: entry.problem });
        return Promise.resolve({ problem: listedFolder(path) ? 'missing' : 'denied' });
      },
      list(prefix) {
        const refused = live('list');
        if (refused) return refused;
        event('sources', 'list', { prefix });
        if (prefix !== '' && !isLogicalPrefix(prefix)) return Promise.resolve({ problem: 'unsafe' });
        if (!isSourcePrefix(prefix)) return Promise.resolve({ problem: 'denied' });
        if (listings.has(prefix)) {
          const listing = listings.get(prefix);
          return Promise.resolve(listing.paths ? { paths: [...listing.paths] } : { problem: listing.problem });
        }
        const parent = listedFolder(prefix);
        if (!parent) return Promise.resolve({ problem: 'denied' });
        return Promise.resolve({ paths: parent[1].paths.filter((path) => path.startsWith(prefix)) });
      },
      release() {
        if (!state.released) { state.released = true; openHandles.delete(state); event('sources', 'release'); }
        return Promise.resolve();
      },
    }));
  }
  const sources = Object.freeze({ form, snapshot });
  // ---- storage ------------------------------------------------------------------------------------------------------------
  const storageOptions = options.storage || {};
  // The port itself is engine/transport/memory-storage-port.js; this host only watches it: each open, release and call is logged,
  // a refused call is a misuse, and an injected 'storage.open' failure fails the next open after it allocated.
  const memoryStorage = createMemoryStoragePort({
    purposes: storageOptions.purposes,
    maxBytes: storageOptions.maxBytes,
    maxEntries: storageOptions.maxEntries,
    hooks: {
      refuse: misuse,
      failOpen: () => (injected('storage.open') ? new Error('memory host: storage.open failed (injected); its allocation was cleaned up') : null),
      onOpen: ({ role, purpose, failed }) => event('storage', 'open', failed ? { role, purpose, failed: true, injected: true } : { role, purpose }),
      onCall: ({ role, purpose, method, args }) => {
        // The content a call hands over (the second argument: the text or bytes written under a key) is fingerprinted, never kept.
        const content = args[1];
        const fingerprint = typeof content === 'string' ? sha256(Buffer.from(content, 'utf8')) : readableBytes(content) ? sha256(Buffer.from(content.buffer, content.byteOffset, content.byteLength)) : undefined;
        // The key (the first argument: a list of segments) is fingerprinted too, as its canonical JSON text: the same text under
        // two keys is two events, and a key that names a maker's app never enters the log.
        const key = args[0];
        const keyed = typeof key === 'string' || (Array.isArray(key) && key.every((segment) => typeof segment === 'string'));
        const keySha256 = keyed ? sha256(Buffer.from(canonical(key), 'utf8')) : undefined;
        event('storage', 'call', { role, purpose, method, ...(keySha256 ? { keySha256 } : {}), ...(fingerprint ? { contentSha256: fingerprint } : {}) });
      },
      onRelease: ({ role, purpose }) => event('storage', 'release', { role, purpose }),
    },
  });
  const storage = memoryStorage.port;

  // ---- staging ------------------------------------------------------------------------------------------------------------
  // The local download sink (engine/ports/staging.js), given only when `options.staging` is: what the maker's folder shows is
  // `shown`, and a commit walks today's steps in order, each changing `shown` only when it takes effect. The keys are the port's
  // (stagingKeyOf): 'managed-fragments.json' the fragments file, 'app-spec.json' the spec, 'pages/<id>/<file>' a file of the source
  // tree, which is published whole (the old tree replaced) — and only when a page file was staged: with none, the tree shown stays.
  // A commit with no spec staged is refused. The baseline is the spec it was written from. A write is checked against the bounds
  // before it is kept (a replacement counts its difference); a key the port does not define, another spelling of a staged one,
  // or a write past the bounds is misuse.
  const stagingOptions = options.staging === undefined ? null : options.staging;
  const shown = { fragments: null, tree: new Map(), spec: null, baseline: null };
  const stagingSessions = new Set(); // sessions neither published nor aborted
  const stagingLimits = Object.freeze({ maxEntries: 1000, maxTotalBytes: 64 * 1024 * 1024, ...((stagingOptions && stagingOptions.limits) || {}) });
  function stagingOpen(request) {
    if (!request || request.purpose !== 'download') return misuse('staging.open: { purpose: \'download\' }');
    const staged = new Map();
    const session = { staged, closed: false, committed: false, bytes: 0 };
    stagingSessions.add(session);
    event('staging', 'open', { purpose: 'download' });
    // After a commit, whatever it answered, the session takes only abort(): a commit is not tried twice.
    const live = (op) => (session.closed || session.committed ? misuse(`staging.${op}: the session was committed or aborted`) : null);
    return Promise.resolve(Object.freeze({
      write(key, bytes) {
        const refused = live('write');
        if (refused) return refused;
        if (typeof key !== 'string' || key.length === 0 || !readableBytes(bytes)) return misuse('staging.write: (key, bytes)');
        if (stagingKeyOf(key) === null) return misuse('staging.write: a key names the spec, a page file or the fragments file');
        try {
          confinePortableName(key, [...staged.keys()].filter((other) => other !== key));
        } catch {
          return misuse('staging.write: the key is another spelling of one already staged');
        }
        const copy = copyBytes(bytes);
        const before = staged.has(key) ? staged.get(key).length : 0;
        const counts = { entries: staged.size + (staged.has(key) ? 0 : 1), bytes: session.bytes - before + copy.length };
        if (stagingOverLimit(stagingLimits, counts) !== null) return misuse('staging.write: past the declared bounds');
        session.bytes = counts.bytes;
        staged.set(key, copy);
        event('staging', 'write', { keySha256: sha256(Buffer.from(key, 'utf8')), size: copy.length, sha256: sha256(copy) });
        return Promise.resolve();
      },
      read(key) {
        const refused = live('read');
        if (refused) return refused;
        return Promise.resolve(staged.has(key) ? copyBytes(staged.get(key)) : null);
      },
      commit() {
        const refused = live('commit');
        if (refused) return refused;
        session.committed = true;
        const injection = injected('staging.commit');
        const failAt = injection ? injection.at : null;
        const text = (key) => Buffer.from(staged.get(key)).toString('utf8');
        const answer = (value) => { event('staging', 'commit', { ...value, ...(injection ? { injected: true } : {}) }); return Promise.resolve(Object.freeze(value)); };
        // Each step: whether it has anything to do, and its effect on what is shown — applied when it takes effect, which an
        // injected failure says (`took`): a rename can take effect and still report an error.
        const pageKeys = [...staged.keys()].filter((key) => stagingKeyOf(key).kind === 'page');
        const steps = [
          ['fragments', staged.has('managed-fragments.json'), () => { shown.fragments = text('managed-fragments.json'); staged.delete('managed-fragments.json'); }],
          ['tree', pageKeys.length > 0, () => {
            shown.tree = new Map(pageKeys.map((key) => [key, text(key)]));
            for (const key of pageKeys) staged.delete(key);
          }],
          ['spec', true, () => { shown.spec = text('app-spec.json'); staged.delete('app-spec.json'); }],
        ];
        if (failAt === 'checks' || !staged.has('app-spec.json')) return answer({ kind: 'refused' });
        let confirmed = 'checks';
        for (const [step, due, effect] of steps) {
          if (!due) continue;
          if (failAt === step) {
            if (injection.took) effect();
            return answer({ kind: 'uncertain', confirmed, unknown: step });
          }
          effect();
          confirmed = step;
        }
        session.closed = true;
        stagingSessions.delete(session);
        if (failAt === 'baseline') return answer({ kind: 'published', baseline: 'not-written' });
        shown.baseline = shown.spec;
        return answer({ kind: 'published', baseline: 'written' });
      },
      abort() {
        // What was never published is discarded; what a step made visible stays — there is no undo of the maker's folder.
        if (!session.closed) {
          session.closed = true;
          stagingSessions.delete(session);
          event('staging', 'abort', { discarded: staged.size });
          staged.clear();
        }
        return Promise.resolve();
      },
    }));
  }
  const staging = stagingOptions === null ? null : Object.freeze({ purposes: Object.freeze(['download']), limits: stagingLimits, open: stagingOpen });
  const stagingState = () => ({
    fragments: shown.fragments, tree: Object.fromEntries(shown.tree), spec: shown.spec, baseline: shown.baseline,
    unpublished: [...stagingSessions].reduce((n, session) => n + session.staged.size, 0),
  });

  // ---- authority, grant, sinks --------------------------------------------------------------------------------------------
  // The authority's state, shared by every port handed out for it (one per invocation or worker): the approval records, the
  // claims given, and ONE HOLD PER TARGET. A port is bound to the record its invocation names, at construction.
  // Each record is copied deeply at registration (JSON-like plain data, like the claim it is matched against), so editing the
  // fixture's objects afterwards cannot change what was approved.
  const approvals = new Map(((options.authority && options.authority.approvals) || []).map((a, i) => {
    const id = a.id === undefined ? String(i) : a.id;
    const copy = JSON.parse(JSON.stringify(a));
    if (!copy.target || typeof copy.target.solution !== 'string' || copy.target.solution.length === 0) {
      throw new TypeError('memory host: an approval target names the solution its mutations write to');
    }
    return [id, { record: deepFreeze({ ...copy, id }), spent: false }];
  }));
  const claims = new Map(); // claim token → { approval, key, generation, settled }
  // resource → { resource, target, state: 'claimed' | 'unknown', generation, token? }. THE HOLD IS ON THE RESOURCE THE HOST
  // SERIALIZES WRITES ON — for this plugin's targets the solution, by unique name compared without case (Dataverse unique names
  // are case-insensitive) — not on the target's descriptive fields: two apps in one solution share one hold.
  // A resource is held from a claim until that claim settles with an established outcome ('done', 'nothing-sent' or
  // 'partial'), and only by the claim that is its current owner and generation. A lost or rejected claim (applied or not), a
  // lost or rejected settle (applied or not) and a settle of 'unknown' leave it held as 'unknown' and make that token's
  // settlement terminal — the engine cannot know whether a request is still in flight — and only host.reconcile(target), the
  // host's own out-of-band reconciliation, frees it. While held, no claim on it succeeds, by this record or another, from this
  // worker or another.
  const holds = new Map();
  let generations = 0;
  const resourceOf = (target) => (target && typeof target.solution === 'string' ? target.solution.toLowerCase() : null);
  function authorityFor(boundId) {
    function claim(raw) {
      const taken = takeClaimRequest(raw);
      if (taken.problems.length) return misuse('authority.claim: { op, target, principal, intentDigest, grantVersion }');
      const { op, target, principal, intentDigest, grantVersion } = taken.value;
      const injection = injected('authority.claim');
      const entry = approvals.get(boundId);
      const approval = entry && entry.record;
      const answer = (kind, extra = {}) => { event('authority', 'claim', { approval: boundId, operation: op, kind, ...extra }); return Promise.resolve({ kind, ...extra }); };
      const matches = approval && !approval.expired && !entry.spent && canonical(approval.principal) === canonical(principal)
        && approval.op === op && canonical(approval.target) === canonical(target) && approval.intentDigest === intentDigest && approval.grantVersion === grantVersion;
      const key = approval && resourceOf(approval.target);
      // A rejection is read as unknown: if the record could have been spent here, the resource is held until reconciled.
      if (injection && injection.reject) {
        if (matches && !holds.has(key)) {
          if (injection.applied) entry.spent = true;
          holds.set(key, { resource: key, target: approval.target, state: 'unknown', generation: ++generations });
        }
        event('authority', 'claim', { approval: boundId, operation: op, rejected: true, ...(injection.applied === undefined ? {} : { applied: injection.applied }), injected: true });
        return Promise.reject(new Error('memory host: authority.claim rejected (injected)'));
      }
      if (!approval) return answer('refused', { reason: 'not-found' });
      if (approval.expired) return answer('refused', { reason: 'expired' });
      if (entry.spent) return answer('refused', { reason: 'spent' });
      if (canonical(approval.principal) !== canonical(principal)) return answer('refused', { reason: 'not-authorized' });
      // A mismatch with THIS record — its operation, target, digest or grant version — is a changed plan: not consumed.
      if (!matches) return answer('plan-changed');
      if (holds.has(key)) return answer('refused', { reason: 'held' });
      const generation = ++generations;
      if (injection && injection.lost) {
        if (injection.applied) entry.spent = true;
        holds.set(key, { resource: key, target: approval.target, state: 'unknown', generation });
        event('authority', 'claim', { approval: boundId, operation: op, kind: 'unknown', applied: injection.applied, injected: true });
        return Promise.resolve({ kind: 'unknown' });
      }
      entry.spent = true;
      const token = Object.freeze({});
      claims.set(token, { approval, key, generation, settled: null });
      holds.set(key, { resource: key, target: approval.target, state: 'claimed', generation, token });
      event('authority', 'claim', { approval: boundId, operation: op, kind: 'claimed' });
      return Promise.resolve({ kind: 'claimed', claim: token });
    }
    function settle(token, outcome) {
      const held = claims.get(token);
      if (!held) return misuse('authority.settle: the claim is not one this authority gave');
      if (held.approval.id !== boundId) return misuse('authority.settle: the claim belongs to another approval');
      if (held.settled !== null) return misuse('authority.settle: a claim settles once');
      const takenOutcome = takeSettleOutcome(outcome);
      if (takenOutcome.problems.length) return misuse('authority.settle: the outcome is done, nothing-sent, partial or unknown');
      outcome = takenOutcome.value;
      const hold = holds.get(held.key);
      // Only the hold's current owner and generation may settle it; a token from before a reconciliation owns nothing now.
      if (!hold || hold.token !== token || hold.generation !== held.generation) return misuse('authority.settle: the claim no longer owns its resource');
      const injection = injected('authority.settle');
      const toUnknown = () => { hold.state = 'unknown'; delete hold.token; };
      if (injection) {
        // Lost or rejected: the settlement is unknown for this token whatever was applied on the far side — terminal, and the
        // resource stays held until reconciled. `applied` is kept only for the log.
        held.settled = 'unknown';
        toUnknown();
        event('authority', 'settle', { approval: boundId, outcome, kind: 'unknown', applied: injection.applied, injected: true, ...(injection.reject ? { rejected: true } : {}) });
        return injection.reject ? Promise.reject(new Error('memory host: authority.settle rejected (injected)')) : Promise.resolve({ kind: 'unknown' });
      }
      held.settled = outcome;
      if (outcome === 'unknown') toUnknown(); else holds.delete(held.key);
      event('authority', 'settle', { approval: boundId, outcome, kind: 'settled' });
      return Promise.resolve({ kind: 'settled' });
    }
    return Object.freeze({ claim, settle });
  }
  function reconcile(target) {
    const key = resourceOf(target);
    if (!holds.has(key)) throw new TypeError('memory host: reconcile(target): that target is not held');
    holds.delete(key);
    for (const held of claims.values()) if (held.key === key && held.settled === null) held.settled = 'reconciled';
    event('authority', 'reconciled', {});
  }
  const boundApproval = options.authority && options.authority.approval !== undefined ? options.authority.approval : (approvals.size ? [...approvals.keys()][0] : '0');
  const authority = authorityFor(boundApproval);

  const grants = options.grant || {};
  const grant = Object.freeze({
    rightsFor(request) {
      const app = request && request.app;
      if (typeof app !== 'string' || app.length === 0) return misuse('grant.rightsFor: { app }');
      const injection = injected('grant.rightsFor');
      event('grant', 'rightsFor', { app, ...(injection ? { rejected: true, injected: true } : {}) });
      if (injection) return Promise.reject(new Error('memory host: grant.rightsFor rejected (injected)'));
      const given = Object.prototype.hasOwnProperty.call(grants, app) ? grants[app] : null;
      return Promise.resolve(given && { rights: [...given.rights], version: given.version });
    },
  });

  const sink = (name) => (entry) => {
    // The engine's code table, when the test gives one; otherwise the shape alone (an upper-case code and scalar fields).
    const taken = takeSinkEntry(entry, options.sinkRules || ANY_SINK_CODE);
    if (taken.problems.length) { problems.push(`${name}: the entry is not one its code's rule allows`); return; }
    event(name, 'entry', { entry: Object.freeze({ ...taken.value }) });
  };

  const ports = Object.freeze({
    clock, entropy, cancel: controller.signal, http, url, records, sources, storage, authority, grant, warn: sink('warn'), progress: sink('progress'),
    ...(staging === null ? {} : { staging }),
  });

  function inject(target, spec) {
    if (!INJECTIONS[target]) throw new TypeError(`memory host: nothing to inject at ${target}`);
    if (spec === null || typeof spec !== 'object' || !INJECTIONS[target](spec)) throw new TypeError(`memory host: ${target}: not an injection it takes`);
    queues.get(target).push(Object.freeze({ ...spec }));
    return host;
  }

  // Another holder's lock, on every lock name the lease would take (or only the legacy pages lock, as an old writer holds it).
  // An unreadable token is planted at the clock's now, so the snapshot family can age it.
  const plantedNames = (name, family, lock) => {
    if (!Object.prototype.hasOwnProperty.call(families, family) || !validName(name)) throw new TypeError('memory host: plantLease(name, family, holder, lock?)');
    if (leaseNameProblem(family, name)) throw new TypeError(`memory host: plantLease: ${leaseNameProblem(family, name)}`);
    const names = lockNames(family, name).map(lockKey);
    if (lock === undefined) return names;
    if (lock !== 'legacy' || family !== 'pages') throw new TypeError('memory host: only the pages family has a legacy lock');
    return [names[1]];
  };
  function plantLease(name, family, holder, lock) {
    if (![...LEASE_HOLDERS, 'unreadable'].includes(holder)) throw new TypeError(`memory host: plantLease holder is ${[...LEASE_HOLDERS, 'unreadable'].join(' | ')}`);
    const names = plantedNames(name, family, lock);
    if (names.some((lockName) => locks.has(lockName))) throw new TypeError('memory host: that lock is already held');
    for (const lockName of names) locks.set(lockName, { planted: { holder, at: time.now() } });
  }
  function releasePlanted(name, family, lock) {
    const names = plantedNames(name, family, lock);
    if (!names.every((lockName) => locks.has(lockName) && locks.get(lockName).planted)) throw new TypeError('memory host: no planted lease there');
    for (const lockName of [...names].reverse()) freeLock(lockName);
  }

  function report() {
    const out = [...problems];
    for (const [target, queue] of queues) if (queue.length) out.push(`an injection at ${target} was never used (${queue.length})`);
    for (const held of claims.values()) if (held.settled === null) out.push(`a claim never settled: ${held.approval.op}`);
    for (const lease of liveLeases) {
      out.push(`a lease still held: ${lease.family} ${lease.name}`);
      if (lease.borrows.size) out.push(`a borrower still running: ${lease.family} ${lease.name} (${lease.borrows.size})`);
    }
    if (memoryStorage.state().live) out.push(`storage still open: ${memoryStorage.livePurposes().join(', ')}`);
    if (stagingSessions.size) out.push(`a staging session neither published nor aborted (${stagingSessions.size})`);
    if (openHandles.size) out.push(`a sources snapshot was not released (${openHandles.size})`);
    if (sleeps.size) out.push(`a sleep still waiting (${sleeps.size})`);
    if (waits.size) out.push(`a lease request still waiting (${waits.size})`);
    // The fake Web API's own report: its problems, expectations never met and answers not yet delivered.
    try { api.assertDone(); } catch (error) { out.push(error.message); }
    return out;
  }

  const host = {
    ports,
    http: api,
    time,
    cancel: () => {
      if (!controller.signal.isCancelled()) event('cancel', 'cancelled');
      controller.cancel();
    },
    inject,
    plantLease,
    releasePlanted,
    // An owner stamp of a new incarnation that has ended ({ dead: true }), or of one whose fate this host cannot know.
    ownerStamp({ dead = false } = {}) {
      incarnations.last += 1;
      if (dead) incarnations.dead.add(incarnations.last);
      return stampOf(incarnations.last);
    },
    setSource(path, content) { if (content === null) table.delete(path); else table.set(path, { bytes: toBytes(content) }); },
    setSourceProblem(path, kind) { table.set(path, { problem: kind }); },
    failSourceListing(prefix, kind) { failedListings.set(prefix, kind); },
    sourceVisits: () => sourceVisitCount,
    // A secret this host masks from now on in what it writes (records.js, "Canonical bytes"), as the Node host masks a token it noted.
    noteSecret(secret) {
      if (typeof secret !== 'string' || secret.length < 8) throw new TypeError('memory host: noteSecret(text of 8 characters or more)');
      noted.push(secret);
    },
    damageRecord(name, kind) {
      if (!RECORD_UNREADABLE_KINDS.includes(kind)) throw new TypeError('memory host: damageRecord(name, kind)');
      store.set(name, { damaged: kind });
    },
    get events() { return log.map((entry) => ({ ...entry })); },
    storageState: () => memoryStorage.state(),
    stagingState,
    applyWorkspace: memoryStorage.applyWorkspace,
    claims: () => [...claims.values()].map(({ approval, settled }) => ({ op: approval.op, settled })),
    // Another authority port on this host's state, bound to the record `id` names: a second invocation or worker.
    authorityFor,
    authorityState: () => ({ held: [...holds.values()].map(({ resource, target, state, generation }) => ({ resource, target, state, generation })) }),
    reconcile,
    // For a test that makes refused calls ON PURPOSE: the misuse recorded so far, removed so assertDone judges the rest.
    takeMisuse() {
      const taken = problems.filter((line) => line.startsWith('misuse: '));
      const rest = problems.filter((line) => !line.startsWith('misuse: '));
      problems.splice(0, problems.length, ...rest);
      return taken;
    },
    problems: () => report(),
    assertDone() {
      const all = report();
      if (all.length) throw new Error(`memory host:\n  ${all.join('\n  ')}`);
    },
  };
  return host;
}

module.exports = { createMemoryHost, createManualTime };
