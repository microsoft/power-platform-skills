'use strict';
// The `sdk` service: the SDK core object, and the loader's attestation of it. The host hashes the exact locked bytes BEFORE it
// evaluates them and binds that hash to the object it hands over, so the identity an approval names is the code that runs.
//
// { core, attestation: { sha256, byteLength } } — `core` is the evaluated module (an object, or a function with properties);
// `sha256` is the hash of the bytes evaluated and `byteLength` their length. What `core` must offer is the SDK's own contract
// (scripts/vendor/cds-maker-sdk.v2.d.ts), checked where it is used, not here.
//
// THE REALM RULE. What this port hands the engine is one of two things: (a) an SDK that runs in the engine's own realm (the host
// evaluates the SDK bundle in the same realm as the engine bundle), or (b) results that the HOST's sdk adapter has marshalled into
// plain data of the engine's realm at the port (a JSON-equivalent copy made by host code, before the engine sees it). A live object
// graph of another realm is never admitted: the read-only facade (transport/read-only-session.js) copies every answer with the
// clone's `ownRealm` option (support/clone.js), which refuses any prototype but this realm's own, by identity, and an object with
// no prototype (`nullPrototype: false`: it names no realm, so it cannot be proven local), and admits each
// member's arguments by shape. engine/tests/helpers/sdk-marshalling-adapter.js is a case (b) adapter.

const { PORT_PROBLEMS, problem, portObject, readMember, ownData, isObjectLike, isSha256Hex, taking, takingPort } = require('./shape.js');

/**
 * @typedef {{ sha256: string, byteLength: number }} Attestation
 * @typedef {{ core: object, attestation: Attestation }} SdkService
 */

function readAttestation(value, at, problems) {
  const fields = ownData(value, at, problems, { allowed: ['sha256', 'byteLength'], required: ['sha256', 'byteLength'] });
  if (!fields) return null;
  if ('sha256' in fields && !isSha256Hex(fields.sha256)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.sha256`));
  if ('byteLength' in fields && !(Number.isSafeInteger(fields.byteLength) && fields.byteLength > 0)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.byteLength`));
  return Object.freeze({ sha256: fields.sha256, byteLength: fields.byteLength });
}

/**
 * Take an attestation: { sha256, byteLength }, copied.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<Attestation> | null }>}
 */
function takeAttestation(value, at = 'attestation') {
  return taking(at, (problems) => readAttestation(value, at, problems));
}

/** Check an attestation. */
const checkAttestation = (value, at = 'attestation') => takeAttestation(value, at).problems;

/**
 * Take the `sdk` service: `core` read once and kept as the very object read (the SDK's own contract, checked where it is used,
 * not here), and the attestation copied. Calls nothing, and does not look inside `core`.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<SdkService> | null }>}
 */
function takeSdk(service) {
  return takingPort('sdk', (problems) => {
    if (!portObject(service, 'sdk', problems)) return null;
    const core = readMember(service, 'core', 'sdk', problems);
    if (!core.unreadable) {
      if (!core.present) problems.push(problem(PORT_PROBLEMS.MISSING, 'sdk.core'));
      else if (!isObjectLike(core.value)) problems.push(problem(PORT_PROBLEMS.NOT_AN_OBJECT, 'sdk.core'));
    }
    const attestation = readMember(service, 'attestation', 'sdk', problems);
    if (attestation.unreadable) return null;
    if (!attestation.present) {
      problems.push(problem(PORT_PROBLEMS.MISSING, 'sdk.attestation'));
      return null;
    }
    return Object.freeze({ core: core.value, attestation: readAttestation(attestation.value, 'sdk.attestation', problems) });
  });
}

/** Check the `sdk` service's shape. */
const checkSdk = (service) => takeSdk(service).problems;

module.exports = { checkSdk, takeSdk, checkAttestation, takeAttestation };
