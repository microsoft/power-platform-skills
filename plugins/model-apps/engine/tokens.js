'use strict';
// Access tokens, held by ONE engine instance for the callers it serves - never by the module, so two engines (two callers of a hosted
// service, two environments) cannot see each other's tokens, and a batch of operations on one engine reads each token once.
//
// The host supplies the token source as the `tokens` port:
//   identity()          -> an opaque string naming who the host would sign in as right now, or null when it cannot tell. It is read once
//                         per operation (a snapshot), so a change of signed-in account is seen by the NEXT operation - the rule a CLI that
//                         is a process per step has always had - and never half-way through one.
//   read({ resource, identity, fresh? })
//                       -> { token, expiresOn, identity? } (expiresOn: epoch milliseconds, or null when the host cannot tell), or
//                         { token: null, failure } (failure: a short kind the host's wording knows, e.g. 'timeout' | 'missing' | 'failed').
//                         `identity` in the question is the operation's snapshot (null when the host named no one). A host that can
//                         acquire for a given identity (a service holding each caller's credential) does so, and may leave `identity`
//                         out of its answer. A host that can only ask an ambient sign-in (the Azure CLI) MUST say in its answer whom the
//                         token was issued to, so a change of account in the middle of an operation is caught here (see get below).
//                         Synchronous: the legacy HTTP client asks for its token synchronously (engine/transport/http-client.js ensureToken).
//   now()               -> epoch milliseconds. The engine reads no clock of its own.
//
// What is cached, and for how long:
//   - a token, under identity + resource, until `refreshBeforeMs` before its expiry (or for the engine's life when the host cannot
//     tell the expiry: the service's 401 then asks for a fresh one, as the per-process memo has always relied on);
//   - never a failure as an answer: a failed read is read again on the next ask, as host/dataverse-auth.js readAzToken does. The kind
//     of the last failure is kept only to word the error, and is cleared by the next success.
//   - an identity the host cannot name gets no reuse at all beyond the operation that asked (a cache of its own per call), because
//     nothing would then tell the next operation that the account had changed;
//   - never a token the host says was issued to someone other than the operation's snapshot. The account changed while the operation
//     ran (a refresh after a 401, or a first token for another resource): the token is dropped unsent, and the operation stops with
//     IDENTITY_CHANGED rather than carrying on half as one account and half as another. Running it again snapshots the new account.

// The Azure CLI hands back its cached token until about five minutes before it expires, and then a new one; reusing ours up to the
// same margin means a batch never sends a token the CLI itself would already have replaced.
const DEFAULT_REFRESH_BEFORE_MS = 5 * 60 * 1000;

const SEP = '\u0000';

// What cache.get answers for a token issued to another identity than the one asked for. Frozen, and only ever compared by reference.
const IDENTITY_CHANGED = Object.freeze({ identityChanged: true });

const IDENTITY_CHANGED_MESSAGE = 'The signed-in account changed while this operation was running, so it stopped: nothing was sent with '
  + 'the new account\'s token. Run the operation again; it will run as the account that is signed in now.';

/**
 * @param {{ read: (q: { resource: string, identity: string | null, fresh?: boolean }) => { token: string | null, expiresOn?: number | null, identity?: string | null, failure?: string },
 *           now: () => number, refreshBeforeMs?: number }} source
 */
function createTokenCache({ read, now, refreshBeforeMs = DEFAULT_REFRESH_BEFORE_MS }) {
  if (typeof read !== 'function' || typeof now !== 'function') throw new TypeError('createTokenCache: read and now must be functions');
  const entries = new Map();
  const failures = new Map();
  const reads = { count: 0 };

  function usable(entry) {
    if (!entry) return false;
    if (typeof entry.expiresOn !== 'number') return true;
    return now() < entry.expiresOn - refreshBeforeMs;
  }

  /**
   * `identity` is '' in the cache of one call whose identity the host could not name: there is nothing to compare an answer with.
   * @returns {{ token: string, expiresOn: number | null } | typeof IDENTITY_CHANGED | null}
   */
  function get(identity, resource, { fresh = false } = {}) {
    const key = `${identity}${SEP}${resource}`;
    const held = entries.get(key);
    if (!fresh && usable(held)) return held;
    // Dropped before the read, so a read that fails can never leave the token it was meant to replace behind to be sent again.
    entries.delete(key);
    reads.count += 1;
    let answer;
    try {
      answer = read(fresh ? { resource, identity: identity === '' ? null : identity, fresh: true } : { resource, identity: identity === '' ? null : identity });
    } catch {
      answer = { token: null, failure: 'failed' };
    }
    const token = answer && typeof answer.token === 'string' && answer.token !== '' ? answer.token : null;
    if (!token) {
      failures.set(key, (answer && typeof answer.failure === 'string' && answer.failure) || 'failed');
      return null;
    }
    // Checked before anything is kept: a token that is not the snapshot's is neither cached under its key nor a success that clears
    // its failure record. An answer that names no identity is the host vouching that it acquired for the identity it was asked for.
    if (identity !== '' && answer.identity !== undefined && answer.identity !== identity) return IDENTITY_CHANGED;
    failures.delete(key);
    const entry = Object.freeze({ token, expiresOn: typeof answer.expiresOn === 'number' ? answer.expiresOn : null });
    entries.set(key, entry);
    return entry;
  }

  function failure(identity, resource) {
    return failures.get(`${identity}${SEP}${resource}`) || null;
  }

  return Object.freeze({ get, failure, reads: () => reads.count });
}

/**
 * The tokens one operation sees: the engine's cache under the identity the host named when the operation started, with every token it
 * hands out noted in the operation's redaction scope. `cache` is the engine instance's; `makeCache` makes a cache of its own for an
 * operation whose identity the host could not name.
 */
function tokensForCall({ source, cache, makeCache, scope }) {
  const named = source.identity();
  const identity = typeof named === 'string' && named !== '' ? named : null;
  const own = identity === null ? makeCache() : cache;
  const key = identity === null ? '' : identity;
  let changed = false;
  return Object.freeze({
    /**
     * The token for `resource`, or null (then `failure(resource)` says why). Throws once the account has changed under this operation,
     * and on every ask after that, so nothing the operation still tries is sent with any token. The throw is what stops the legacy
     * code; the engine answers IDENTITY_CHANGED from `identityChanged()` whatever that code makes of the throw.
     */
    get(resource, { fresh = false } = {}) {
      if (changed) throw new Error(IDENTITY_CHANGED_MESSAGE);
      const entry = own.get(key, resource, { fresh });
      if (entry === IDENTITY_CHANGED) {
        changed = true;
        throw new Error(IDENTITY_CHANGED_MESSAGE);
      }
      if (!entry) return null;
      scope.note(entry.token);
      return entry.token;
    },
    failure(resource) {
      return own.failure(key, resource);
    },
    identityChanged: () => changed,
  });
}

module.exports = { createTokenCache, tokensForCall, DEFAULT_REFRESH_BEFORE_MS, IDENTITY_CHANGED_MESSAGE };
