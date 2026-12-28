'use strict';
// The rules of the plan host (scripts/host/build-plan-host.js): what a dry run or a `--preview-push` may send, and how a construction that
// has no root settles. Pure: the host keeps the socket, the clock, the token read and the SDKs, and takes these from here.

const PLAN_READ_ONLY = 'plan-read-only';
const makeError = (code, message) => Object.assign(new Error(message), { code });

// The 'engine' credential shape needs a tokens port; this one answers no token, because the run's client signs each send with the
// Dataverse credential (the host's getToken) and never asks the port's (as host/build-write-parts.js).
const UNSIGNED = Object.freeze({ identity: () => null, read: () => ({ token: null }) });

// The session's send policy (engine/transport/run-transport.js `admitSend`): a GET without a body, and nothing else. Thrown before the
// observers and the port, so a refused request is never sent.
function admitPlanSend(_scope, { method, body }) {
  if (String(method).toUpperCase() === 'GET' && (body === undefined || body === null)) return;
  throw makeError(PLAN_READ_ONLY, `A plan or a preview sends reads only; the ${String(method)} was not sent.`);
}

// The one plan host has no root to end and binds nothing: it settles at once, and the outer net hands back the outcome as it is.
const SETTLED_OK = Object.freeze({ status: 'ok', error: null, cleanup: Object.freeze([]) });
function outcomeAsItIs(outcome) { if (outcome.thrown) throw outcome.thrown.error; return outcome.r; }
// The create port of a plan's lease: a plan creates nothing.
const REFUSING_CREATES = Object.freeze({ run: async () => { throw makeError(PLAN_READ_ONLY, 'A plan or a preview creates nothing.'); } });

// What is told on stderr of a clean-up step of the session that failed (a cancel listener that threw).
const stepFailed = (e) => `\u26a0 ${e.step} failed: ${e.because}\n`;

module.exports = { PLAN_READ_ONLY, stepFailed, makeError, UNSIGNED, admitPlanSend, SETTLED_OK, outcomeAsItIs, REFUSING_CREATES };
