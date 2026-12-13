'use strict';
// The capabilities a host's ports actually offer, judged from their declarations and method shapes alone - no method is called and
// no I/O is done - as qualified offers in the form engine/ports/requirements.js matches needs against. A port that fails its
// checker offers nothing: a half-shaped port is refused at admission, never used "where it happens to work".
//
// composeHost reads each port ONCE from `ports`, takes it ONCE through its taker, and derives both the offers and the views the
// engine then uses from that one capture - so what admission judged is what the operation uses: a getter that answers
// differently on a later read cannot add an audience, a purpose or a family, nor swap the port behind an offer.
// capabilitiesOf is the offers of one composition.
//   http         one offer per declared audience. A port that declares none serves no target operation. Whether it honours the
//                advisory `idleMs` (`idleTimeout`) is carried on its view, not on the offer: no operation requires it.
//   credentials  one offer per declared audience, when the declared signing shape is whole (in the engine-held shape, a `tokens`
//                port that passes its checker). The send can stand without it: the engine-held shape with a broken tokens port
//                still offers `http`, and admission then names the missing credential rather than the send.
//   storage      one offer per declared purpose.
//   records      one offer carrying the declared persistence, coordination domain and each family's write capability; a READ-ONLY
//                port (records-reader.js) offers `readOnly: true` with no family at all.
//   staging      one offer per declared purpose, carrying the declared bounds.
//   the rest     one unqualified offer each.

const { attempt } = require('./shape.js');
const { takeSources } = require('./sources.js');
const { takeSdk } = require('./sdk.js');
const { takeHttp } = require('./http.js');
const { takeClock } = require('./clock.js');
const { takeEntropy } = require('./entropy.js');
const { takeStorage } = require('./storage.js');
const { takeAnyRecords } = require('./records-reader.js');
const { takeCompiler } = require('./compiler.js');
const { takeAuthority } = require('./authority.js');
const { takeStaging } = require('./staging.js');
const { takeCancel } = require('./cancel.js');
const { takeUrl } = require('./url.js');
const { takeGrant } = require('./grant.js');
const { takeSink } = require('./sinks.js');

const offer = (capability, qualifiers = {}) => Object.freeze({ capability, ...qualifiers });

// The ports a composition takes, each with its taker. `http` is taken apart below.
const TAKERS = Object.freeze({
  sources: takeSources, sdk: takeSdk, clock: takeClock, entropy: takeEntropy, storage: takeStorage, records: takeAnyRecords,
  compiler: takeCompiler, authority: takeAuthority, staging: takeStaging, cancel: (port) => takeCancel(port, 'cancel'), url: takeUrl,
  grant: takeGrant, warn: (port) => takeSink(port, 'warn'), progress: (port) => takeSink(port, 'progress'),
});
const KEYS = Object.freeze(['sources', 'sdk', 'http', ...Object.keys(TAKERS).filter((key) => key !== 'sources' && key !== 'sdk')]);

// The http port in one capture: its members read once into a plain copy, the send and the audiences taken once (credentials
// 'host', so the credential shape cannot hide the send), and the signed shape then judged over THAT send and THOSE audiences -
// never a second read of the host's. A send whose credential shape is broken still offers `http` (so admission names the missing
// credential), but has no view: nothing may use it.
const HOST_TOKENS = Object.freeze({});
function takeHttpOnce(http) {
  if (http === undefined) return { sendOnly: null, signed: null };
  // A host-signing port's `tokens` is never READ - only whether it has one, own or inherited, asked with `in`, so no getter runs and
  // no credential reaches JavaScript - and its presence is carried to the taker as HOST_TOKENS, which it refuses (http.js takeHttp).
  // Its issuance (http.js HOST-SIGNED READS) is read as its own property DESCRIPTOR, never as a value: an accessor is carried to the
  // taker unrun, which refuses it, and an inherited one is none. The engine shape reads exactly what it always read, in that order.
  const members = attempt(() => {
    const [send, credentials, audiences] = [http.send, http.credentials, http.audiences];
    const tokens = credentials === 'host' ? ('tokens' in http ? HOST_TOKENS : undefined) : http.tokens;
    return { send, credentials, audiences, tokens, idleTimeout: http.idleTimeout, issuance: Object.getOwnPropertyDescriptor(http, 'issuance') };
  });
  if (!members.ok) return { sendOnly: null, signed: null };
  const { send, credentials, audiences, tokens, idleTimeout, issuance } = members.value;
  // The send read once is called on the port it was read from - a class-backed host's send reads its own state through
  // `this` - never on the plain copy handed to the taker. Reflect.apply, so a later change to `send.call` cannot redirect it.
  const ownSend = typeof send === 'function' ? (...args) => Reflect.apply(send, http, args) : send;
  const idle = idleTimeout === undefined ? {} : { idleTimeout };
  const sendOnly = takeHttp(audiences === undefined ? { send: ownSend, credentials: 'host', ...idle } : { send: ownSend, credentials: 'host', audiences, ...idle }).port;
  if (!sendOnly) return { sendOnly: null, signed: null };
  const copy = { send: sendOnly.send, credentials, audiences: sendOnly.audiences, idleTimeout: sendOnly.idleTimeout, ...(tokens === undefined ? {} : { tokens }) };
  if (issuance !== undefined) Object.defineProperty(copy, 'issuance', issuance);
  const signed = takeHttp(copy).port;
  return { sendOnly, signed };
}

/**
 * Compose a host once: read each port from `ports` once (a getter that throws counts as absent), take it once, and derive the
 * offers (in a fixed order: sources, sdk, http, credentials, clock, entropy, storage, records, compiler, authority, staging) and
 * the views (each taken port, or null) from that same capture.
 * @param {unknown} ports
 * @returns {Readonly<{ offers: ReadonlyArray<Readonly<{ capability: string }>>, views: Readonly<Record<string, object | null>> }>}
 */
function composeHost(ports) {
  const read = (key) => {
    const got = attempt(() => (ports === null || typeof ports !== 'object' ? undefined : ports[key]));
    return got.ok ? got.value : undefined;
  };
  const views = {};
  let http = { sendOnly: null, signed: null };
  for (const key of KEYS) {
    const port = read(key);
    if (key === 'http') { http = takeHttpOnce(port); views.http = http.signed; continue; }
    views[key] = port === undefined ? null : TAKERS[key](port).port;
  }
  const out = [];
  if (views.sources) out.push(offer('sources'));
  if (views.sdk) out.push(offer('sdk'));
  if (http.sendOnly) {
    for (const audience of http.sendOnly.audiences) out.push(offer('http', { audience }));
    if (http.signed) for (const audience of http.signed.audiences) out.push(offer('credentials', { audience }));
  }
  if (views.clock) out.push(offer('clock'));
  if (views.entropy) out.push(offer('entropy'));
  if (views.storage) for (const purpose of views.storage.purposes) out.push(offer('storage', { purpose }));
  if (views.records && views.records.readOnly === true) {
    // A reader offers reads only: no family, so no lock, family use, unguarded action or owner need is met by it.
    out.push(offer('records', { persistent: views.records.persistent, coordination: views.records.coordination, families: Object.freeze({}), readOnly: true }));
  } else if (views.records) {
    const { persistent, coordination, families, unguarded, owner } = views.records;
    // `unguarded` and `owner` are named only when the port has them, so a port without either offers exactly what it did.
    out.push(offer('records', {
      persistent, coordination, families: Object.freeze({ ...families }),
      ...(unguarded === undefined ? {} : { unguarded: Object.freeze(Object.fromEntries(Object.entries(unguarded).map(([kind, actions]) => [kind, Object.freeze([...actions])]))) }),
      ...(owner === undefined ? {} : { owner: true }),
    }));
  }
  if (views.compiler) out.push(offer('compiler'));
  if (views.authority) out.push(offer('authority'));
  if (views.staging) for (const purpose of views.staging.purposes) out.push(offer('staging', { purpose, limits: views.staging.limits }));
  return Object.freeze({ offers: Object.freeze(out), views: Object.freeze(views) });
}

/**
 * The offers of one composition of `ports` (see composeHost).
 * @param {unknown} ports
 * @returns {ReadonlyArray<Readonly<{ capability: string }>>}
 */
const capabilitiesOf = (ports) => composeHost(ports).offers;

module.exports = { composeHost, capabilitiesOf };