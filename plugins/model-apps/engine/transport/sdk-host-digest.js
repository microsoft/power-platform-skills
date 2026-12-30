'use strict';
// The SDK host's digest, made from the engine's `hash` port: the one place the plugin hands the SDK a SHA-256 of its own
// (scripts/vendor/cds-maker-sdk.d.ts `DataverseHost.sha256`, optional, added by SDK commit c46595334094). On the command line a session
// is handed it only when it opts in (transport/sdk-facade.js `hostHash`: an apply's two build bases, scripts/host/build-root-bases.js
// makeApplyBases, and its page backend), as a frozen null-prototype record of this member alone. The embedding host's maker (engine/transport/sdk-host.js
// sdkHostFunctions) adds it to its four functions when the ports it is handed carry a hash; a native run hands it none today (its
// composed views have no hash capability, engine/native-views.js), so a native run keeps the SDK's own digest.
//
// What the SDK does with it: the two digests of every workspace baseline it stores, reads back and compares - the raw digest of the
// stored text (the line "cds-workspace-baseline-text-v1", then the text) and the canonical digest of its value (the line
// "cds-workspace-baseline-value-v1", then its canonical JSON) - and nothing else. It encodes each message as UTF-8 itself and hands the
// host only those bytes, a Uint8Array, so the host never decides an encoding. Without a host digest it runs its own plain-JavaScript
// SHA-256, which a warm 200-page rebuild feels (about a quarter of its time); Node's native digest answers the same 64 hex digits far
// faster.
//
// What the SDK checks, and what it does not. The member must be a function. When the connection is bound it is asked four known answers
// (the empty message, "abc", the 448-bit FIPS 180-4 example and "abc" as a sub-view at offset 1 of a larger buffer) and must answer
// each, synchronously, as 64 lower-case hex digits; otherwise the binding is refused (INVALID_ARGUMENT) and nothing is sent. After that
// the SDK checks only the FORM of each answer - a string of 64 lower-case hex digits, returned synchronously - never that it is the right
// digest: a digest that answers those four and is wrong elsewhere is taken, and the SDK stores what it answered (reopened with the SDK's
// own digest, such a baseline reads as corrupt). So a host must implement SHA-256 correctly; the plugin binds only the Node hash port's.
// An answer of the wrong form, a promise or a throw fails the SDK call that asked (INVALID_ARGUMENT) as a digest that could not be
// computed. That is the whole guarantee: no malformed baseline digest is committed. By then the call has already written other
// workspace files: a first fetch its working view and the manifest (no baseline and no metadata, so the view reopens as a local
// change); an overwrite the server's view, the manifest and the artifact's refresh fields (the previous baseline and its true digests
// are kept, so the server's view reopens as a local change against them). The Node hash port does not fail on any message the SDK can
// hand it. scripts/tests/sdk-host-digest.test.js reopens the workspace after each failure and shows what is left.
//
// The port taken: `hash` must be an own data property of the ports and an object that is not a list, and its `sha256Hex` an own data
// property that is a callable function; each is read once, here, and the function is always called on its port. An inherited member,
// an accessor (never run), a revoked proxy, or - where the host hands `isProxy`, as the command line hands Node's util.types.isProxy
// (scripts/host/sdk-bundle.js) - a live proxy of the ports, the port or its function is not taken: no member is made, and the SDK keeps
// its own digest (the facade refuses an opt-in it cannot take, PORT_MISSING). The engine has no API of its own to tell a live proxy
// apart; where no `isProxy` is handed, one is read through its traps once, here, and its function is held and called as any function.
//
// Why the answer is the same bytes as the SDK's own: the `hash` port (scripts/host/node/ports/hash.js, over support/hash.js
// sha256With) hashes a Uint8Array as exactly the bytes of the view - its offset and length, never the rest of its buffer - and its
// answer is checked as lower-case hex. That is what the SDK's own digest reads of every message the SDK hands it: a fresh UTF-8 encoding
// of the message, or a sub-view of a buffer of its own (the known answer at offset 1). The port also answers a view whose buffer was
// transferred away, as the empty message; that is the port's own convention - the SDK's own digest throws on such a view - and the SDK
// never hands one, so the two never meet. Anything that is not bytes is refused here (SUPPORT_NOT_BYTES) rather than coerced: the SDK
// hands only bytes, and the port would hash text as its UTF-8 where the SDK's own digest would not, so a value of another kind must
// fail, never answer a digest the SDK would not have answered. scripts/tests/sdk-host-digest.test.js compares every stored file of a
// fetch, read and dirty check with and without this digest, byte for byte.
//
// Engine rules: no Node API and no module state; the port is the caller's.

const { callable, boundTo } = require('../support/required-ports.js');
const { isBytes } = require('../support/bytes.js');
const { SUPPORT_CODES, supportError } = require('../support/errors.js');

const isArray = Array.isArray;
const ownDescriptor = Object.getOwnPropertyDescriptor;

// The value of `key` when it is an own data property of `target`, else undefined: an inherited member is not own, an accessor is
// refused without running its getter, and a revoked proxy (which throws from every trap) is refused as absent.
function ownData(target, key) {
  try {
    const slot = ownDescriptor(target, key);
    return slot !== undefined && 'value' in slot ? slot.value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The SDK host record's `sha256` member over the `hash` port, as a frozen record on no prototype, or undefined where there is no port
 * of the shape above (none given, or one that is not taken): the SDK then keeps its own digest. The port and its method are read once.
 * @param {{ hash?: { sha256Hex: (data: unknown) => string } }} ports
 * @param {{ isProxy?: (value: unknown) => boolean }} [host] a host's test for a live proxy (Node's util.types.isProxy)
 * @returns {Readonly<{ sha256: (bytes: Uint8Array) => string }> | undefined}
 */
function sdkHostDigest(ports, { isProxy } = {}) {
  const proxy = typeof isProxy === 'function' ? (value) => isProxy(value) === true : () => false;
  if (ports === null || typeof ports !== 'object' || proxy(ports)) return undefined;
  const hash = ownData(ports, 'hash');
  if (hash === null || typeof hash !== 'object' || proxy(hash)) return undefined;
  try {
    if (isArray(hash)) return undefined;
  } catch {
    return undefined;
  }
  const fn = ownData(hash, 'sha256Hex');
  if (!callable(fn) || proxy(fn)) return undefined;
  const sha256Hex = boundTo(fn, hash);
  const record = Object.create(null);
  record.sha256 = (bytes) => {
    if (!isBytes(bytes)) throw supportError(SUPPORT_CODES.NOT_BYTES, 'the SDK host digest is handed bytes only');
    return sha256Hex(bytes);
  };
  return Object.freeze(record);
}

module.exports = { sdkHostDigest };