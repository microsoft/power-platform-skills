'use strict';
// The SDK's four host functions, and its digest where there is a hash port, made from engine ports, for the connection binding's `host`
// (scripts/vendor/cds-maker-sdk.d.ts `DataverseHost`): the SDK otherwise reads its host's globals for each - `URL` for an instance URL
// or a next-page link, `crypto.randomUUID` for an id it mints, `Date.now` for a time it stamps, `setTimeout` for a wait - and a bare
// V8 host has none of them. An embedding host's native run hands these (engine/index.js passes this module's maker to the internal
// factory, which loads it only once a native run opens; engine/native-views.js hands them to each connection), so the SDK reads no
// global for them there; the command line's engine is made without the maker (scripts/host/engine-node-core.js), never loads this
// module, and keeps the SDK's own (scripts/host/sdk-bundle.js says why):
//   parseUrl(text)       the url port's parse (engine/ports/url.js), its answer held to the facts contract (support/url-facts.js),
//                        reduced to what the SDK reads: `{ protocol, host, origin }`, or undefined where the text is no URL. A parse
//                        that throws (the engine's own parser refusing a URL outside its grammar, support/url-parse.js) throws
//                        through: the SDK reads a throwing parseUrl as no URL, so it refuses the text (fails closed).
//   randomUUID()         the entropy port's uuid();
//   now()                the clock port's now(), refused (SUPPORT_BAD_TIME) beyond +/-8.64e15 ms, the range of a Date, which the
//                        SDK requires (a finite number within it) and the clock port does not (any finite number). Refused rather
//                        than clamped: a clamped time is one the clock never answered, and the SDK would stamp it as true; a refusal
//                        fails the call that asked, as the SDK's own check would, but with the engine's code and before the SDK reads it;
//   sleep(ms, signal)    the clock port's sleep, ended by the SDK's stop signal through a cancel port made of it (below), and resolved
//                        with nothing either way, as the SDK's own sleep resolves when its signal aborts.
//   sha256(bytes)        only where the ports carry a whole `hash` port: its sha256Hex, through the one maker of the member
//                        (sdk-host-digest.js, which says why its answer is the SDK's own). Without one the SDK keeps its own digest.
// The SDK checks what each answers (a finite time, a lower-case version-4 id, the three URL strings) and refuses the rest itself.
// A missing port, or one without the method used, is refused here, when the functions are made (PORT_MISSING), before the SDK is
// handed anything: never at the first wait or id, inside a send.

const { takePorts } = require('../support/required-ports.js');
const { readUrlFacts } = require('../support/url-facts.js');
const { SUPPORT_CODES, supportError } = require('../support/errors.js');
const { MAX_TIME } = require('../support/time.js');

const NEVER_CANCELLED = Object.freeze({ isCancelled: () => false, subscribe: () => () => {} });

// The SDK's stop signal (an AbortSignal's shape: `aborted`, and `addEventListener('abort', fn, { once })`) as the cancel port the clock
// takes (engine/ports/cancel.js): subscribing to a signal that has ALREADY aborted calls the subscriber at once, which a signal's own
// listener never does, so a stop that came before the wait ends it too; and the subscriber is called once at most.
function cancelOf(signal) {
  if (signal === undefined || signal === null) return NEVER_CANCELLED;
  return Object.freeze({
    isCancelled: () => signal.aborted === true,
    subscribe(fn) {
      let told = false;
      const tell = () => {
        if (told) return;
        told = true;
        fn();
      };
      if (signal.aborted === true) {
        tell();
        return () => {};
      }
      signal.addEventListener('abort', tell, { once: true });
      return () => signal.removeEventListener('abort', tell);
    },
  });
}

/**
 * The connection binding's host functions over the `url`, `clock` and `entropy` ports, and its digest over the optional `hash` port.
 * @param {{ url: { parse: Function }, clock: { now: Function, sleep: Function }, entropy: { uuid: Function }, hash?: { sha256Hex: Function } }} ports
 * @returns {Readonly<{ parseUrl: Function, randomUUID: Function, now: Function, sleep: Function, sha256?: Function }>}
 */
function sdkHostFunctions(ports) {
  const { url, clock, entropy } = takePorts('sdkHostFunctions', ports, { url: ['parse'], clock: ['now', 'sleep'], entropy: ['uuid'] });
  return Object.freeze({
    parseUrl: (text) => {
      const facts = readUrlFacts(url.parse, text);
      return facts === null ? undefined : { protocol: facts.protocol, host: facts.host, origin: facts.origin };
    },
    randomUUID: () => entropy.uuid(),
    now: () => {
      const t = clock.now();
      if (typeof t !== 'number' || !(Math.abs(t) <= MAX_TIME)) {
        throw supportError(SUPPORT_CODES.BAD_TIME, 'the clock answered a time outside \u00b18.64e15 milliseconds, the range of a Date');
      }
      return t;
    },
    // The SDK's own sleep is a timer, which runs a delay that is negative, not a number or not finite at once; the clock port refuses
    // such a delay, so it is handed 0, which the port runs at once too.
    sleep: (ms, signal) => clock.sleep(Number.isFinite(ms) && ms > 0 ? ms : 0, { cancel: cancelOf(signal) }).then(() => undefined),
    // The digest's maker is required only for ports that carry a hash, so a native run handed none (all of them today) never loads it.
    ...(ports !== null && typeof ports === 'object' && Object.hasOwn(ports, 'hash') ? require('./sdk-host-digest.js').sdkHostDigest(ports) : {}),
  });
}

module.exports = { sdkHostFunctions };
