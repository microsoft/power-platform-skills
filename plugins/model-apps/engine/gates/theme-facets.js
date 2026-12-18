'use strict';
// The theme read facet of a gate run (engine/gates/gate-run.js): `themeRead(descriptor)`, the strict theme read policy
// (engine/gates/theme-read.js) for a theme operation, without AsyncLocalStorage, with the state it keeps per theme scope.
// It is wired into the run here, not in gate-run.js, so the run's own module keeps the admission, the fence and the
// scopes, and this one what the facet adds to them: what a theme scope is opened with, what its writes count, how its
// answers and failures are judged, what its view reads and what its seal records of it.
//
// Its scope is decided at the send, by the ticket: a client whose connection judges theme reads (`decisions({ themeReads
// })`) counts each write in the scope its ticket was issued in — once, when the fence first hands it to the socket, so a
// write refused before it left counts nowhere — judges each GET's answer for that scope (the pages after the first are
// read through a view of it, each admitted, fenced and refused once the scope closed or its attempt is over), and notes
// the first logical read that failed as the scope's failed read (`judgeFailure`, noteFailedRead), never cleared. A theme
// scope opened beneath another one is that one (its state), as a nested scope of the ambient guard is. Read as `child.themeRead`.

const L = require('../context/scope-lineage.js');
const { createThemeReadState, judgeNotedThemeAnswer, partsOfFacts, themeReadOf, noteFailedRead, failedReadOf } = require('./theme-read.js');

const defaultError = (code, message) => Object.assign(new Error(message), { code });

// What a theme scope's function reads of its state: the counters, the app and the definitions its reads placed — never
// the state itself, which only the run's admission and judgement change.
function themeReader(state) {
  const definitions = Object.freeze({ get: (name) => state.definitions.get(name), has: (name) => state.definitions.has(name) });
  return Object.freeze({
    get appId() { return state.appId; },
    get writes() { return state.writes; },
    get reads() { return state.reads; },
    get incomplete() { return state.incomplete ? { ...state.incomplete } : null; },
    get failedRead() { return failedReadOf(state); },
    definitions,
  });
}

/**
 * The theme facet of one run. From the run: `owner` (its tickets' owner), `admissions` (ticket -> admission), `connections` (role -> connection),
 * `track(scope, lineage)` (counts a call of a view, for `pending` and `drain`), `currentAttempt()` and
 * `handoffRefused(why)` (its refusal of a handoff).
 */
function createThemeFacets({ owner, admissions, connections, track, currentAttempt, handoffRefused }) {
  // A theme scope's key (the frozen descriptor its tickets carry as their `themeRead` facet) -> its state.
  const themeStates = new WeakMap();
  const stateOf = (lineage) => {
    const theme = L.lineageFacets(lineage).themeRead;
    return theme ? themeStates.get(theme) : undefined;
  };

  // The answer of a GET of `conn`'s client, judged for the theme scope its ticket was admitted in (none: as it came).
  function judgeAnswer(conn, scope, request, response, port) {
    const admission = admissions.get(scope);
    if (!admission || admission.conn !== conn) throw handoffRefused('its answer is of a request this client did not admit');
    const state = stateOf(admission.lineage);
    if (!state) return response;
    // A later page is a request of the same scope, sent through a view of it: it carries a fresh ticket, so it is admitted,
    // screened and fenced as any request of the scope, and refused once the scope closed or its attempt is over.
    const pages = L.bindView({ get: port.nextPage }, admission.lineage, conn.role, { track, attempt: currentAttempt });
    // Noted before the caller is given the answer, so before its call settles and a seal can look; its later pages end with it.
    return judgeNotedThemeAnswer(state, request.url, response, {
      partsOf: (url) => partsOfFacts(port.factsOf(url)),
      // The first request's options without its ticket (a spread keeps no stamp): the page view stamps a fresh one, as a
      // view refuses a ticket it is handed that is not a new request's.
      nextPage: (link) => pages.get(link, { ...request.options }),
      makeError: conn.themeReads.makeError,
    });
  }

  // A GET of `conn`'s client that got no answer (a transport failure, a refusal at its admission or at the fence, after the
  // client's own re-sends): a failed logical read of its theme scope. A call refused while it was being admitted (its headers,
  // read after its ticket was spent) has no admission: its scope is the one its ticket was issued in, when that is this run's.
  // Only the read is noted, never the error: what a refusal propagates with is the caller's, judged nowhere here.
  function judgeFailure(conn, scope, request, error, port) {
    const admission = admissions.get(scope);
    let lineage = admission && admission.conn === conn ? admission.lineage : null;
    if (!admission) try { lineage = L.ticketLineage(scope, owner); } catch { lineage = null; }
    const state = lineage ? stateOf(lineage) : undefined;
    if (state) noteFailedRead(state, themeReadOf(request.url, (url) => partsOfFacts(port.factsOf(url))));
  }

  // A GET a view of `lineage` refused itself (its scope closed, its attempt over, another scope's ticket on its options): it never
  // reached the client, so judgeFailure never hears of it, yet it was a logical read that failed — with nothing sent. It is placed
  // with the URL reader of the run's Dataverse client (judgeUrls), as the client would read it; a URL that reader cannot read is
  // no placed read here, as it would be none at the client.
  function refusedAtView(lineage, method, url) {
    if (method !== 'get') return;
    const state = stateOf(lineage);
    const dv = connections.get('dataverse');
    const factsOf = dv && urlReaders.get(dv);
    if (!state || !factsOf) return;
    let read;
    try { read = themeReadOf(url, (u) => partsOfFacts(factsOf(u))); } catch { read = null; }
    noteFailedRead(state, read);
  }
  // conn -> the URL reader its client judges with (send-hooks.js `judgeUrls`), told once, when the client is made.
  const urlReaders = new WeakMap();

  return {
    /** The key of a theme operation's scope; `descriptor.appId` is the one app its reads may name (none when it is not a GUID). */
    key: (descriptor) => Object.freeze({ appId: createThemeReadState(descriptor).appId }),
    /**
     * What a connection of `role` judges theme reads with, from its `decisions({ themeReads })`: null for none, or
     * `{ makeError }` (true, or `{ makeError(code, message) }` for the failure a read that cannot be placed throws).
     * Checked before the connection is spent, so a refused call leaves it able to make its one client.
     */
    judging(role, themeReads) {
      const makeError = themeReads && themeReads.makeError !== undefined ? themeReads.makeError : defaultError;
      if (typeof makeError !== 'function') throw new TypeError('decisions: themeReads.makeError must be a function');
      if (themeReads && role !== 'dataverse') throw new TypeError('decisions: only the run\'s dataverse client judges theme reads');
      return themeReads ? Object.freeze({ makeError }) : null;
    },
    /** The deps a client of `conn` judges its GETs with (none when the connection judges no theme reads). */
    hooks(conn) {
      if (!conn.themeReads) return {};
      return {
        judgeAnswer: (scope, request, response, port) => judgeAnswer(conn, scope, request, response, port),
        judgeFailure: (scope, request, error, port) => judgeFailure(conn, scope, request, error, port),
        judgeUrls: (factsOf) => { if (!urlReaders.has(conn) && typeof factsOf === 'function') urlReaders.set(conn, factsOf); },
      };
    },
    refusedAtView,
    /** Whether `lineage` is in a theme read scope: its latch keeps every failed read of it (gates/session-fault.js). */
    owns: (lineage) => stateOf(lineage) !== undefined,
    /**
     * A write under a theme scope is counted there at its first handoff — the first moment it may have left — and once (its
     * re-sends are the same write), whichever of the run's clients sent it: the scope's views carry every client of the run,
     * so a write by one that does not judge theme reads (a write root's command-state client, say) is still a write the
     * scope made, and a count of 0 must mean nothing was written. A write refused before this point (the token, a screen,
     * the fence's checks) never left, so it is counted nowhere.
     */
    wrote(conn, admission, lineage) {
      const state = admission.sends === 1 ? stateOf(lineage) : undefined;
      if (state) state.writes += 1;
    },
    /** What a view made in `lineage` carries for this facet: a theme scope's reader, as `view.themeRead`. */
    decorate(view, lineage) {
      const state = stateOf(lineage);
      if (state) view.themeRead = themeReader(state);
    },
    /**
     * A theme scope opened from `lineage` on a view of `clients`, its key `value`: `{ value }`, the key its child lineage
     * carries, or `{ why }`, the refusal it is not opened with.
     */
    open(lineage, value, clients) {
      // Its one owner is the run's Dataverse client, which must judge theme reads: on any other run the scope's reads and
      // writes would pass unjudged and uncounted while its function believes they are, so it is refused unopened.
      const dv = connections.get('dataverse');
      if (!dv || !dv.themeReads) return { why: 'a themeRead scope was not opened: the run\'s dataverse client does not judge theme reads' };
      // And the view it is opened on must declare that client: on a view of other clients only (a command-state view), the
      // scope's function could send nothing the guard sees, and its reader would answer zero counters as if it had judged.
      if (!clients.dataverse) return { why: 'a themeRead scope was not opened: its view declares no dataverse client, the one the guard covers' };
      // A theme scope opened beneath another one is that one (its state, its app), as the ambient guard reuses an open
      // scope of its own: the operation's nested step counts its writes once and reads with the definitions placed.
      const open = L.lineageFacets(lineage).themeRead;
      if (open) return { value: open };
      themeStates.set(value, createThemeReadState(value));
      return { value };
    },
  };
}

module.exports = { createThemeFacets };
