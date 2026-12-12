'use strict';
// Which continuation link a read-only session may follow: only the exact `@odata.nextLink` the immediately preceding complete,
// successful page of the SAME chain answered, once, and only when it names the same collection on the same API root of the pinned
// environment. A link is response-controlled and the engine signs every request it sends, so a link the session did not mint this
// way - stale, repeated, cyclic, another collection's, another caller's, or one a caller made up - is refused before anything is sent.
//
// Who may follow is the LOGICAL CALL a page was read in, never the request that read it. Each request carries a fresh admission ticket
// (context/scope-lineage.js bindView), so a ticket cannot name a chain; what can is the call the pager runs in. The session root
// (gates/session-root.js) opens one child scope of the gate run per logical call - one facade member call (the SDK's own pager runs
// inside it: queryRecords with `paginate`, collectPages) or one chain a raw pager declared (`dataverse.chain()`, which
// managed/app-components.js collectionRows asks for) - and the scope's `readCall` facet is a token made for that call alone. Every
// request of the call carries that token in its ticket's facets, so it is the CALLER's identity, the same on every page and on the
// client's retries beneath a page, and different for any other call - two calls never share issues, even of one identical link.
//
// Within a call, a chain is a first read and the pages that follow it: a GET that is not a follow starts one; the answer to each of
// its pages, when it is a complete page (HTTP 2xx, an object with a `value` list) carrying a link, ISSUES that link to the chain; the
// next GET of exactly that URL in the same call CLAIMS the issue and continues the chain. A claim is one logical send: the HTTP
// client's retries (a throttle, the 401 refresh) happen beneath it and claim nothing more. Two chains of ONE call that are issued
// the same link each hold an issue of it (one caller reading one collection twice), so each may follow it once. The guarantee is
// COUNT-BASED within a call: a link is followed at most as many times as pages of the call issued it, by any pager of the call that
// holds it - safe, as identical links denote identical pages. Which of the SDK's pagers inside one call sends a follow is not visible
// here (they share the call's token); telling them apart needs the SDK to name its pager.
//
// What a GET is, by its call and its URL alone, after the read policy admitted its shape:
//   a claim       the URL is held by an issue of this call                                    -> continues that chain
//   refused       the URL is a link an answer of THIS call gave (followed already, or never issued: a cycle, an incomplete page),
//                 or it carries a `$skiptoken` (only a service-built continuation does) and no issue of this call holds it
//   a first read  anything else - a URL another call was given included, unless it is a `$skiptoken` continuation -> a new chain
// A request in no call (the run's reads before the SDK, the SDK's workspace start) can start no chain: what it is answered issues
// nothing, and a `$skiptoken` it carries is refused.
//
// The pager decides its own stop, limit and error, as before (the SDK's collectPages, collectionRows); this only refuses a follow it
// did not issue, and never fetches anything. What a call left behind is judged when it ends (`end(call, verdict)`):
//   'complete'  the call answered with no claim of more rows: an issue it still holds is a page it was handed and never read, kept
//               as READ_CONTINUATION_UNFINISHED, which the session root raises as the invocation's session fault when the use ends
//   'release'   the call failed, or answered that it stopped early and said so (queryRecords' `hasMore`), or was one request whose
//               caller reads the link itself: what it holds is dropped, nothing is kept
//   'open'      a declared chain's page answered a link: the chain goes on (the session root judges what is left when the use ends)
// A refused follow is kept as the session's fault too (`fault()`), whatever the caller does with the rejection: a page chain that was
// refused or never finished can never end as a successful read.
//
// The forms of a link, as the pagers follow them:
//   absolute  `https://contoso.crm.dynamics.com/api/data/v9.0/appmodules?$select=appmoduleid&$skiptoken=%3Ccookie...%3E` - the
//             service's own form; the SDK's pager and collectionRows follow it with getAbsolute, which sends it as it is.
//   relative  `appmodules?$select=appmoduleid&$skiptoken=...` - collectionRows follows it with the API-relative `get`, which puts the
//             client's API root in front of it (`<origin>/api/data/v9.N/` + the link, one leading '/' dropped), so it is issued as that
//             URL, resolved on the API root of the page that answered it. The SDK's pager follows only absolute links (its
//             getAbsolute refuses another origin and a link it cannot parse), which this does not change.
//
// The collection a link names is compared lexically, before anything is decoded (support/continuation-link.js), an admitted entity
// set's name in any case, as the read policy compares it.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api#page-results

const { collectionOf, sameCollection: sameLink } = require('../support/continuation-link.js');

const CONTINUATION_UNISSUED = 'READ_CONTINUATION_UNISSUED';
const CONTINUATION_UNFINISHED = 'READ_CONTINUATION_UNFINISHED';
const READ_CALL = 'readCall';
const NEXT_LINK = '@odata.nextLink';
const VERDICTS = Object.freeze(['complete', 'release', 'open']);


// Whether a query carries the continuation option, by its exact name (the read policy refuses an encoded one).
const carriesSkipToken = (query) => query.split('&').some((part) => part === '$skiptoken' || part.startsWith('$skiptoken='));

// The URL a pager sends for `link`, answered by a page read at `from`: an absolute link as it is, a relative one on that page's API
// root (one leading '/' dropped), as the API-relative `get` builds it.
function followUrl(from, link, origin) {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(link)) return link;
  const at = collectionOf(from, origin);
  return at ? `${origin}${at.root}/${link.startsWith('/') ? link.slice(1) : link}` : null;
}

// An own data property's value, never a getter's answer: the answer is the engine's client's, but nothing here runs its code.
function ownData(owner, key) {
  if (owner === null || typeof owner !== 'object') return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}

/** The logical call a request scope names (its `readCall` facet: a frozen object made for that call), or null. */
function callOf(scope) {
  const token = ownData(scope, READ_CALL);
  return token !== null && typeof token === 'object' && Object.isFrozen(token) ? token : null;
}

/**
 * The continuation chains of one read-only session, pinned to `origin`.
 * @param {{ origin: string, entitySets: ReadonlyArray<string>, makeError: (code: string, message: string) => Error }} options `entitySets`:
 *   the session policy's listed entity sets (read-policy.js), the only names compared in any case
 * @returns {{ claim(scope: unknown, url: string): ({ chain: object|null, call: object|null } | { error: Error }),
 *   settle(claimed: object, url: string, answer: unknown): void, end(call: object, verdict: string): void,
 *   failed(claimed: object): void, outstanding(call?: object): number, following(): number, fault(): (Error|null) }}
 */
function createContinuationChains({ origin, entitySets, makeError } = {}) {
  if (typeof origin !== 'string' || !/^https:\/\/[^/]+$/.test(origin)) throw new TypeError('createContinuationChains: origin is a pinned https origin');
  if (!Array.isArray(entitySets)) throw new TypeError('createContinuationChains: entitySets is the read policy\'s list');
  const sameCollection = (from, link, at) => sameLink(from, link, at, (name) => entitySets.includes(name));
  if (typeof makeError !== 'function') throw new TypeError('createContinuationChains: makeError is required');
  // call -> { issued: url -> [chain, ...] (the issues not yet claimed, in the order they were issued), given: Set<url> (every link an
  // answer of the call gave, issued or not) }. A Map, not a WeakMap: `end` deletes a call, and a session lives only as long as its run.
  const calls = new Map();
  let firstFault = null;
  const keep = (error) => { if (firstFault === null) firstFault = error; return error; };
  const refused = (why) => ({ error: keep(makeError(CONTINUATION_UNISSUED, `This operation only reads: a continuation link was refused before it was sent (${why}).`)) });
  const callState = (call) => {
    if (!calls.has(call)) calls.set(call, { issued: new Map(), given: new Set() });
    return calls.get(call);
  };
  // The follows of an issued link that were claimed and have not been answered yet. A claim is COMPLETED once its request was
  // ANSWERED - whatever the answer says: a page with no `value`, a page linking to itself, a status the service answered or a
  // transport failure (`failed`) are the feature code's to judge, as on the command line. One still here when the operation answers
  // is a page it followed and never had answered (gates/read-calls.js `chainFaultOf`), which faults the session.
  const following = new Set();
  const countOf = (state) => [...state.issued.values()].reduce((n, queue) => n + queue.length, 0);

  function claim(scope, url) {
    const call = callOf(scope);
    const at = collectionOf(url, origin);
    const continuation = Boolean(at && carriesSkipToken(at.query));
    if (call === null) {
      if (continuation) return refused('a request in no logical call starts no chain, and no page issued it');
      return { chain: null, call: null };
    }
    const state = callState(call);
    const queue = state.issued.get(url);
    if (queue && queue.length) {
      const chain = queue.shift();
      if (!queue.length) state.issued.delete(url);
      const claimed = { chain, call };
      following.add(claimed);
      return claimed;
    }
    if (state.given.has(url)) return refused('it is not the next page of a read of this call: it was followed already, or never issued');
    if (continuation) return refused('no page of this call answered it');
    return { chain: { seen: new Set([url]) }, call };
  }

  function settle(claimed, url, answer) {
    following.delete(claimed);
    if (!claimed.chain) return;
    const status = ownData(answer, 'status');
    const body = ownData(answer, 'body');
    const link = ownData(body, NEXT_LINK);
    if (typeof link !== 'string' || !link) return;
    const next = followUrl(url, link, origin);
    if (next === null) return;
    // A call that ended meanwhile (its caller gave up on it) is issued nothing: no follow of it can come.
    if (!calls.has(claimed.call)) return;
    const state = calls.get(claimed.call);
    state.given.add(next);
    // Only a complete, successful page issues its link; a page that cannot be placed leaves it given and unissued, so following it
    // is refused - the pager's own check (a malformed page, a repeated link) is still the one that speaks first.
    if (!(typeof status === 'number' && status >= 200 && status < 300) || !Array.isArray(ownData(body, 'value'))) return;
    if (!sameCollection(url, next, origin) || claimed.chain.seen.has(next)) return;
    claimed.chain.seen.add(next);
    if (!state.issued.has(next)) state.issued.set(next, []);
    state.issued.get(next).push(claimed.chain);
  }

  function end(call, verdict) {
    if (!VERDICTS.includes(verdict)) throw new TypeError(`continuation chains: '${verdict}' is not how a call ends`);
    if (verdict === 'open' || !calls.has(call)) return;
    const left = countOf(calls.get(call));
    calls.delete(call);
    if (verdict === 'complete' && left > 0) {
      keep(makeError(CONTINUATION_UNFINISHED, `This read ended with ${left} page(s) of a collection it was handed a link to and never read; it is not complete.`));
    }
  }

  return Object.freeze({
    claim,
    settle,
    failed: (claimed) => { following.delete(claimed); },
    end,
    following: () => following.size,
    outstanding: (call) => (call === undefined ? [...calls.values()].reduce((n, state) => n + countOf(state), 0) : (calls.has(call) ? countOf(calls.get(call)) : 0)),
    fault: () => firstFault,
  });
}

module.exports = { createContinuationChains, CONTINUATION_UNISSUED, CONTINUATION_UNFINISHED, READ_CALL, callOf };
