'use strict';
// Send-once scope for the configuration writes (lib/configuration-artifacts.js): environment variables,
// connection references, Custom APIs, duplicate-detection rules, their solution membership and the solution's
// version number.
//
// Why a scope and not a URL filter: the maker SDK writes these kinds through more than one path. A Custom API with
// its parameters, or a duplicate rule with its conditions, can go out as one `POST /$batch` (postRaw), a definition
// change as a PATCH, a cleared value as a DELETE, and the solution membership as an action POST. The HTTP client
// (lib/sdk-http-client.js) sends a request again on a transport failure, a transient status (429, 5xx) or a token
// refresh. For a create, a second send can make a second row; for a PATCH or a DELETE it can answer for the second
// send and hide that the first one's outcome was never seen. Only the code that starts the write knows the request
// belongs to this feature, so it opens the scope (`withConfigurationWrite`) around exactly that SDK call, and the
// client asks `configurationSendOnce(method, url, scope)` for every request it sends:
//   - inside the scope, every mutating request (POST, PATCH, PUT, DELETE; a POST to `/$batch` included) is sent once,
//     and the first answer is handed to the SDK as it came, so a lost answer stays an unknown outcome;
//   - inside the scope a GET keeps its ordinary retry: a read changes nothing;
//   - outside the scope the answer is always false, so every other request of the build keeps exactly the retry
//     behaviour it had. An App Spec without configuration fields never enters the scope.
// A run that sends through its own view carries the scope on every request: it builds the view with
// `maker.withTransport((t) => scopedClient(t, configurationWriteFacets()))` (engine/context/request-scope.js), and the client
// hands each request's scope to `configurationSendOnce` as its third argument. The command line still opens the scope
// around an SDK call of the shared SDK (`withConfigurationWrite`); that scope follows the awaited work of the call it wraps
// and nothing else (scripts/host/ambient-context.js, the compatibility path): two writes running side by side do not share
// it, and it closes when the wrapped promise settles, by value or by throw. It goes once every caller sends through a view.
//
// The build composes this predicate with any it already has (the translation export's), e.g.
//   createAzHttpClient(env, { sendOnce: (m, u, s) => isTranslationExport(m, u) || configurationSendOnce(m, u, s) })
// so an earlier predicate is never replaced.

// The rule itself is engine/context/configuration-scope.js, where the scope is a facet a caller puts on its client
// explicitly (engine/context/request-scope.js). The client passes the request's explicit scope as the third argument.
// Precedence is strict (engine/context/run-scope-gates.js): a request that carries a scope is judged by that scope alone, never by the
// ambient one; a scoped WRITE that does not name the configuration facet while an ambient write is open around it is
// refused unsent (it has no send-once scope of its own, and its operation's must not be borrowed). The ambient scope below
// decides only a request that carries no scope.

const engine = require('../../engine/context/configuration-scope.js');
const { ambient } = require('../host/ambient-context.js');
const { Lifetime, gateFacet, missingScope, scopedView } = require('../../engine/context/run-scope-gates.js');

const scope = new ambient.Store();

// Run `fn` inside the send-once scope and return (or throw) exactly what it does.
function withConfigurationWrite(fn) {
  if (typeof fn !== 'function') throw new TypeError('withConfigurationWrite: fn must be a function');
  return scope.run(engine.CONFIGURATION_WRITE, fn);
}

// The HTTP client's question: must this request be sent exactly once? `url` is not inspected: inside the scope the
// method alone decides, so a write the SDK sends on a path this module never heard of is still covered. A scoped write that
// names no send-once scope while it runs inside the ambient one is refused unsent (engine/context/run-scope-gates.js `missing`): sent as
// an ordinary write it could be sent again, which its operation forbids.
function configurationSendOnce(method, url, explicitScope) {
  const { scoped, value, missing } = gateFacet(explicitScope, 'configurationWrite', scope.getStore());
  const m = String(method || 'GET').toUpperCase();
  if (missing && m !== 'GET' && m !== 'HEAD') throw missingScope(`a configuration ${m}`, 'send-once write scope');
  return engine.configurationSendOnce(method, url, scoped ? (value !== undefined ? { configurationWrite: value } : null) : value);
}

const inConfigurationWrite = () => engine.inConfigurationScope(scope.getStore());

// The facets a run's view is built with, so every request sent through it is in the send-once scope, and the operation's
// `end`. The send-once facet itself grants nothing (it only stops a re-send); beside it the view carries the operation's
// lifetime (`configurationWriteRun`, fenced: engine/context/request-scope.js), so once `end` has run nothing of a view kept
// past its operation leaves — not a write, which would otherwise go out as an ordinary request of no operation, and not a
// read's retry.
const RUN_FACET = 'configurationWriteRun';
function configurationWriteFacets() {
  const run = Lifetime.open({}, { fenced: true });
  return Object.freeze({ facets: Object.freeze({ ...engine.CONFIGURATION_WRITE, [RUN_FACET]: run }), end: () => Lifetime.end(run) });
}

// withConfigurationWrite over a view: `fn(view)` runs once and its answer or throw is forwarded, a sync one as it is;
// `view(target)` (engine/context/run-scope-gates.js scopedView: a client, or an SDK whose every derived SDK keeps it) sends each write
// once. A view of another run's view (a protected create set's) carries both scopes, as the nested ambient scopes did.
// The view lives as long as `fn`: a sync answer or throw ends it at once; a promise ends it when it settles. The caller is
// handed the promise that settles as `fn`'s does, one reaction later, after the view has ended — so no continuation the caller
// awaits on it can see the view live. It is that reaction's own promise (a `then` on `fn`'s), not a second reaction beside
// the caller's await: V8 then still follows the awaits from `fn`'s work up to the caller's, so an error's async stack keeps
// every frame it had.
// Any other thenable is read as `await` reads it, so the view lives exactly until it settles: its `then` is read once (a
// getter that throws ends the view and rejects the caller's promise with that error, as `await` would), and called in a
// later job with one-shot resolve functions (a `then` that throws before settling rejects; one that returns nothing settles
// the caller's promise only when it calls back). A native promise of this realm keeps the direct `then` above.
const NATIVE_THEN = Promise.prototype.then;
function withConfigurationWriteView(fn) {
  if (typeof fn !== 'function') throw new TypeError('withConfigurationWriteView: fn must be a function');
  const { facets, end } = configurationWriteFacets();
  let answer;
  try {
    answer = fn((target) => scopedView(target, facets));
  } catch (error) {
    end();
    throw error;
  }
  let then;
  try {
    then = answer !== null && (typeof answer === 'object' || typeof answer === 'function') ? answer.then : undefined;
  } catch (error) {
    end();
    return Promise.reject(error);
  }
  if (typeof then !== 'function') {
    end();
    return answer;
  }
  const ended = (value) => { end(); return value; };
  const failed = (error) => { end(); throw error; };
  // A native promise's own `then` cannot throw once it accepts its receiver; one borrowed by an object that is not a promise
  // throws here, and ends the view like any other `then` that throws.
  if (then === NATIVE_THEN) {
    try { return Reflect.apply(then, answer, [ended, failed]); } catch (error) { end(); return Promise.reject(error); }
  }
  // Called on a later turn as a promise would call it; what `then` returns is not its result (promise semantics never read it), so it
  // is dropped rather than handed down the chain, where a thenable it returned would be adopted. A `then` that throws rejects.
  return new Promise((resolve, reject) => {
    Promise.resolve().then(() => { Reflect.apply(then, answer, [resolve, reject]); }).catch(reject);
  }).then(ended, failed);
}

module.exports = { withConfigurationWrite, withConfigurationWriteView, configurationSendOnce, inConfigurationWrite, configurationWriteFacets };