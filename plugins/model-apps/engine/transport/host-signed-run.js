'use strict';
// HOST-SIGNED READS, the run transport's part of them (run-transport.js loads this file only for a run its host signs, and asks
// nothing of it for any other run: a run over an engine-signing port is exactly what it was, and never loads it).
//
// A hosting service may sign a READ run's requests itself, so that no credential ever reaches JavaScript: its `http` port is in
// the 'host' shape and carries the ISSUANCE its trusted admission made (ports/credentials.js: who the run reads as, naming the
// credential without holding it). Such a run is given no `getToken` (one given is refused); its client's token getter is the host
// credentials' `read`, which refuses whatever it is asked (`hostTokenGetter`). Its issuance is bound to it - its `organisation`
// and `audience` must both be the origin the run is pinned to, or nothing opens (SESSION_SIGNER_BINDING_MISMATCH) - and every
// session it opens is a gated one whose read policy was made for the same issuance (read-policy.js `signing`), handed in as the
// gated settings' own `admitImage` (`admitImageOf`). Its client (http-client.js `hostSigned`) asks for no token and attaches no
// Authorization; the fence requires none (a request carrying one, in any letter case, is SESSION_SIGNATURE_FOREIGN); the gate
// holds each attempt's Authorization absent; and the session's final word on each attempt (`asks`, its last callback) judges
// the frozen image the port will be handed - the BOUND READ (ports/http-signed.js) made from the prepared call (legacy-request.js
// `imageOf`) - by the read policy (`judge`); an image the policy refuses differs from what it admitted, so it ENDS the run. It is asked in `asks` and not in `holds`, whose reads must be the
// session's own pure code (hand-off-path.test.js), and it judges there exactly what leaves: the image and every header pair in it
// are frozen, it is made from the prepared call the gate compares in its block of checks, and the port is handed that object, so
// no callback after it can change what it judged.
//
// The host signs each attempt outside JavaScript, after comparing the credential it acquired with the issuance; the answer's
// attestation is compared again before any byte of it is read. A send the host refused for its binding, or an answer attested
// for another credential, ends the run SESSION_SIGNER_BINDING_MISMATCH; a 401 ends it SESSION_REAUTH_REQUIRED after its one
// send (`refusal`, legacy-request.js `signing`). Either ENDS the run: the credential it was admitted with no longer signs for it,
// so no later read of any of its sessions is handed to the host (the session's `request` and `holds` refuse first, `ended`).
// Each such refusal - and the read policy's refusal of an image - is kept, so the session's send (`leave`) tells the sink of it as
// the engine's own refusal it is, while every other rejection is the service's answer, passed on untold. The transport exposes
// `signing` ({ mode: 'host', issuanceId }) and nothing else of the issuance. A write transport is never host-signed.

const { composeHostCredentials } = require('../ports/credentials.js');

// The session's words for a run its host signs: a request refused after the run ended, and one that carried an authorization.
const ENDED_MESSAGE = 'This run was ended by a read its host could not sign with the credential it was admitted with; nothing was sent.';
const FOREIGN_MESSAGE = 'The request carried an authorization, which a read its host signs never does; nothing was sent.';

// No token exists in the engine of a run its host signs: a getToken handed in is refused rather than left unused, and the
// client's token getter is the host credentials' `read`, which refuses (HostCredentialRefusal) if it is ever asked.
function hostTokenGetter(issuance, getToken) {
  if (getToken !== undefined) throw new TypeError('createRunTransport: a run its host signs is given no getToken');
  return composeHostCredentials(issuance).read;
}

// The read policy's check of a session's image, as OWN DATA of its gated settings, no getter run: a session of a run its host
// signs is a gated one, and is given it.
function admitImageOf(settings, gate) {
  if (gate === undefined) throw new TypeError('openSession: a session of a run its host signs is a gated one; give the gate too');
  const own = settings !== undefined ? Object.getOwnPropertyDescriptor(settings, 'admitImage') : undefined;
  if (!(own !== undefined && 'value' in own && typeof own.value === 'function')) throw new TypeError('openSession: a session of a run its host signs is given its read policy\'s admitImage, as own data');
  return own.value;
}

// The run's binding to its issuance, made once the run's origin is known; `codes` are the run transport's own (SIGNATURE_FOREIGN,
// SIGNER_BINDING_MISMATCH, REAUTH_REQUIRED). Sealed: `ended` is the one member that changes, and only `refusal` and `judge` set it.
function bindHostSigning(issuance, origin, makeError, { foreign, mismatch, reauth }) {
  // The issuance names the environment its credential was acquired for: a run pinned to another opens nothing.
  if (issuance.organisation !== origin || issuance.audience !== origin) {
    throw makeError(mismatch, 'The credential this run was admitted with was issued for another environment than the one the run is pinned to; nothing was sent.');
  }
  const refusals = new WeakSet();
  const keep = (error) => { if (error !== null && typeof error === 'object') refusals.add(error); return error; };
  const run = {
    signing: Object.freeze({ mode: 'host', issuanceId: issuance.issuanceId }),
    ended: false,
    // A host-signed read's typed refusal (legacy-request.js `signing`): any kind but 'reauth' is the binding's, so an unknown one
    // is refused, not answered. The run is failed by the first.
    refusal: (kind, why) => {
      run.ended = true;
      return keep(kind === 'reauth'
        ? makeError(reauth, 'The service refused the credential this run was admitted with (HTTP 401). The read was sent once and is not signed again; sign in again and rerun.')
        : makeError(mismatch, `This read was not signed with the credential this run was admitted with: ${typeof why === 'string' ? why : 'the host refused its binding'}. Nothing of its answer was read.`));
    },
    // What the session's gated send answers for a host-signed read: its kept refusals told (`told`, the sink) as they reject. Nothing
    // else of a host-signed read rejects but the port's send itself - its reading answers every outcome it does not refuse
    // (legacy-request.js answerOf) - and a send that REJECTS hands back no outcome, so nothing attests what was signed or sent: like
    // an answer with no attestation it ends the run, told, and its error - the host's own words - is never read.
    leave: (left, told) => Promise.resolve(left).catch((error) => told(refusals.has(error) ? error : run.refusal('binding-mismatch', 'its send failed with no outcome to attest'))),
    // The read policy's judgement (`admit`) of the image a host-signed view stands for; a view with no image was not prepared for a
    // read its host signs. Its refusal is kept as the engine's own, and ends the run: what would leave is not what was admitted.
    judge: (image, admit) => {
      if (image === null) throw keep(makeError(foreign, 'The request was not prepared as a read its host signs; nothing was sent.'));
      try { admit(image); } catch (error) { run.ended = true; throw keep(error); }
    },
  };
  return Object.seal(run);
}

module.exports = { ENDED_MESSAGE, FOREIGN_MESSAGE, hostTokenGetter, admitImageOf, bindHostSigning };
