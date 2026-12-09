'use strict';
// The build's SDK over the configuration-write child a lease's write scope hands its function (engine/gates/gate-run.js
// `withScope`), for the configuration writes the runtime sends through the SDK itself: a solution's version, a found item's
// membership add, a create no default writer makes (host/configuration-artifacts.js `viaChild`).
//
// Why not the lease's SDK inside the scope: that SDK is bound to the lease's own view, so the run's client decides send-once
// from THAT view's scope and retries a lost mutation (gate-run.js `sendOnce`). Every configuration write must be sent once,
// so the write leaves through the child's raw client instead, whose scope is the configuration write's. The host's view cannot
// hand the child's own SDK (it is private to the host), so this re-bases the build's SDK on the child's client with
// `sdk.withTransport(wrap)` (engine/transport/sdk-session.js `transportView`).
//
// `wrap` is called once per piece — the Dataverse client, each connectivity client, the session and every family — and each is
// answered with the child's Dataverse client, as the host binds every piece of a lease's SDK to its view's `dataverse` role
// (engine/build/apply-root-leases.js `derive`). The view is made for one write, the call is the only thing sent through it.
//
// Fail-closed: with no child client (a scope that hands its function nothing) or an SDK that cannot be re-based, the write is
// refused before anything is sent, typed as a gate's unsent refusal (engine/gates/refusal-count.js, count 0) so the runtime
// reports it refused, never unknown, and never falls back to the lease's or the ambient client.

const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
// A transport's methods, as a scope's view binds them (engine/context/scope-lineage.js METHODS).
const TRANSPORT_METHODS = Object.freeze(['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw']);

function refusedUnsent(message) {
  const error = Object.assign(new Error(message), { code: 'GATE_SCOPE_REFUSED' });
  return Object.defineProperty(error, GATE_REFUSAL, { value: Object.freeze({ sentBefore: 0 }) });
}

/**
 * @param {{ withTransport?: Function }} sdk the build's SDK (`ctx.sdk`)
 * @param {{ dataverse?: object }} child the configuration-write child its write scope handed
 * @returns {object} the SDK whose every request leaves through `child.dataverse`
 */
function childSdk(sdk, child) {
  const client = child !== null && typeof child === 'object' ? child.dataverse : undefined;
  if (!client || typeof client.post !== 'function') throw refusedUnsent('a configuration write was refused unsent: the write scope handed no configuration-write child');
  if (!sdk || typeof sdk.withTransport !== 'function') throw refusedUnsent('a configuration write was refused unsent: the build\'s SDK cannot send through the configuration-write child');
  // A plain copy of the child client, never the frozen client itself: the SDK puts its lifetime guard (a Proxy) around what
  // `wrap` returns, and a Proxy may not answer its own function for a frozen property. A view's client is spread as the gate
  // spreads it (gate-run.js `bind`), its own symbol-keyed call entry kept; a client that carries its methods otherwise (a raw
  // client behind its lifetime guard enumerates nothing) has each transport method called on it, by name.
  const pieces = () => {
    const copy = { ...client };
    for (const m of TRANSPORT_METHODS) if (typeof copy[m] !== 'function' && typeof client[m] === 'function') copy[m] = (...args) => client[m](...args);
    return copy;
  };
  return sdk.withTransport(pieces);
}

module.exports = { childSdk };
