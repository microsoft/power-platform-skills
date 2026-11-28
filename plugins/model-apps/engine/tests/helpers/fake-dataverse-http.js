'use strict';
// A fake of the service's Web API as the fenced journal sees it: an HTTP client (`get`, `post`, `patch`, `delete`,
// `put`, `postRaw`) over the row store fake (fake-row-store.js), with change sets parsed from and answered in the real
// `$batch` wire format (engine/journal/batch-wire.js), and controls that hold, drop and release requests.
//
// What it adds to the row store, and on what evidence:
//   Change sets on the wire   a failed set answers the failing part's status outside and that ONE part inside
//                             (measured by the probe).
//   Row lock                  a change set that passed its first request — a conditional update of a row — holds that
//                             row until the set commits or rolls back, and an update of the row waits (the SQL row
//                             lock under the service's transaction; measured live by this proof, see the report).
//                             Whether a READ waits is `readsWaitOnLock` (measured live: see the report).
//   Lost answers              `drop` — before the server read the request (nothing happens), or after it committed
//                             (all of it happened). `hold` — the request waits in the network or inside the server
//                             (guard passed, row locked) until the test releases it; with `lose: true` the client is
//                             answered a lost connection at once and the request goes on without it.
//   Components                rows of `systemforms` have a draft and a published layer: a read answers the published
//                             one, `RetrieveUnpublished` the draft, `PublishXml` copies the drafts of the named tables
//                             to the published layer. A publish inside a set that fails AFTER it ran tears the
//                             published layer, as measured live: every value the publish was changing is left empty
//                             (a changed label published as an empty string); a later publish repairs it.
//                             `publishTears: false` makes such a publish roll back cleanly instead.
//   Injected answers          `failNext` answers a set with one failing part of the test's choosing (a deadlock);
//                             `failPartNext` runs a set and fails the part of the given Content-ID when it is reached
//                             (what ran before it rolls back with the set, a publish tears);
//                             `blankNext` answers an empty or cut answer, or a gateway error, whether or not the set ran.
//   Answer order              `reorderParts` answers the parts of a successful set in reverse order.
//   Quoted boundaries         `quoteBoundary` names every answer boundary quoted (`boundary="…"`).
//   Paging                    `pageSize` answers collections a page at a time with `@odata.nextLink`.
//   Stale reads               `staleNext` answers the next matching collection read from rows the test supplies (a
//                             replica that lags: a well-formed, complete answer about an older state).
//   Ground truth              `events` records what the server did, whatever the client was told: each write outside
//                             the journal's own tables that committed (`effect`), and each publish set with what it
//                             left (`published`, `not-started`: refused before its publish part, `maybe-torn`: refused
//                             at or after it), each committed write with all its parts (`set`), and the end of every
//                             write (`end`: `ran` false when it was dropped before the server read it). Each event
//                             carries the `actor` its request was tagged with (`as(actor)`). `onEvent` is called
//                             with each, synchronously, at the moment it happened.
//                             `PublishAllXml` publishes every layered row.

const { createFakeRowStore } = require('./fake-row-store.js');
const { parseBatch, boundaryOf, renderChangeSetAnswer, header } = require('../../journal/batch-wire.js');

const API = 'https://contoso.crm.dynamics.com/api/data/v9.2';
const PUBLISHED = (set) => `${set}~published`;

function createFakeDataverseHttp({ apiUrl = API, publishTears = true, readsWaitOnLock = false, reorderParts = false, pageSize = 0, quoteBoundary = false } = {}) {
  const store = createFakeRowStore();
  const sets = new Map();
  const controls = [];
  const locks = new Map(); // row key -> { owner, released: Promise }
  const log = [];
  const events = [];
  let onEvent = null;
  // The journal's own tables (`<prefix>_runs`, `_coords`, `_entries`, `_receipts`, `_permits`): writes to them are
  // the protocol's, not effects.
  const JOURNAL_SET = /_(runs|coords|entries|receipts|permits)$/i;
  // The actor whose request the server is running now (set around the synchronous `process`): every ground-truth
  // event carries it, so a checker knows who sent an effect without inferring it from the payload.
  let acting = null;
  const note = (ev) => { const e = { seq: events.length + 1, actor: acting, ...ev }; events.push(e); if (onEvent) onEvent(e); };
  // A committed write, inside a set or alone: every part as the server ran it (journal rows included), so a checker can
  // see an effect, its completion and its receipt land together.
  const noteSet = (ps, answers) => note({
    kind: 'set',
    parts: ps.map((p, i) => {
      const r = route(p.url);
      return { method: p.method, url: p.url, name: r.name, id: r.id, body: p.raw ? undefined : parsed(p.body), raw: Boolean(p.raw), ifMatch: header(p.headers, 'If-Match') || null, status: answers[i].status };
    }),
  });
  const isPublishUrl = (url) => /\/(PublishXml|PublishAllXml)$/i.test(String(url).split('?')[0]);
  const publishNames = (url, body) => (/PublishAllXml$/i.test(String(url).split('?')[0]) ? ['*'] : [...String((body || {}).ParameterXml).matchAll(/<entity>([^<]+)<\/entity>/g)].map((x) => x[1].toLowerCase()));
  const parsed = (b) => (typeof b === 'string' ? (b ? JSON.parse(b) : undefined) : b);
  const effectOf = (p, res) => {
    const name = route(p.url).name;
    if (isPublishUrl(p.url) || JOURNAL_SET.test(name) || res.status >= 300) return;
    note({ kind: 'effect', method: p.method, url: p.url, body: parsed(p.body), status: res.status });
  };
  let answerCounter = 0;

  const err = (status, code, message) => ({ status, headers: { 'content-type': 'application/json' }, body: { error: { code, message } } });
  const fromStore = (res) => err(res.status, res.code, res.message);
  // `uncertain: false` only for a drop before the server read the request (a refused connection says so); every
  // other lost answer may have committed.
  const lostError = (uncertain = true) => Object.assign(new Error('socket hang up (the fake lost the answer)'), { code: 'ECONNRESET', uncertain });

  function defineSet(set, { idField, columns = {}, keys = {}, layered = false } = {}) {
    sets.set(set.toLowerCase(), { set, idField, layered });
    store.defineTable(set, columns);
    for (const [name, cols] of Object.entries(keys)) store.addKey(set, name, cols, { activationMs: 0 });
    if (layered) store.defineTable(PUBLISHED(set), columns);
  }
  const setOf = (name) => {
    const s = sets.get(String(name).toLowerCase());
    if (!s) throw new Error(`the fake has no entity set ${name}`);
    return s;
  };

  // `/<set>`, `/<set>(<id>)`, `/<set>(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()`, `/<Action>`; query kept apart.
  function route(url, refs) {
    let rel = String(url);
    if (rel.startsWith(apiUrl)) rel = rel.slice(apiUrl.length);
    else {
      // Like the service, answer every Web API version of this origin.
      const root = apiUrl.replace(/\/v\d+\.\d+$/, '');
      const v = rel.startsWith(root) ? /^\/v\d+\.\d+(?=[/?]|$)/.exec(rel.slice(root.length)) : null;
      if (v) rel = rel.slice(root.length + v[0].length);
    }
    rel = rel.replace(/^\/?\$(\w+)/, (m, cid) => (refs && refs[cid] ? refs[cid] : m));
    // A URL's fragment never reaches the service: an unencoded `#` in a filter literal cuts the query there.
    rel = rel.split('#')[0];
    const [path, query = ''] = rel.split('?');
    const m = /^\/?([A-Za-z_][\w.]*)(?:\(([^)]*)\))?(\/.*)?$/.exec(path);
    if (!m) throw new Error(`the fake cannot route ${url}`);
    return { name: m[1], id: m[2] ? m[2].replace(/^\{|\}$/g, '').toLowerCase() : null, rest: m[3] || '', query: decodeURIComponent(query) };
  }
  const lockKeyOf = (method, url) => {
    if (method === 'GET' || method === 'POST') return null;
    const r = route(url);
    return r.id ? `${r.name.toLowerCase()}(${r.id})` : null;
  };
  const asRep = (s, rep) => {
    if (!rep) return rep;
    const { id, ...rest } = rep;
    return { [s.idField]: id, ...rest };
  };

  /** One request, inside or outside a set, through the row store's `api`. Answers `{ status, headers, body }`. */
  function handle(req, api, refs) {
    const { method } = req;
    const r = route(req.url, refs);
    const body = typeof req.body === 'string' ? (req.body ? JSON.parse(req.body) : undefined) : req.body;
    const rep = /return=representation/i.test(String(header(req.headers, 'Prefer') || ''));
    const ifMatch = header(req.headers, 'If-Match');
    const ifNoneMatch = header(req.headers, 'If-None-Match');
    if (method === 'POST' && (r.name === 'PublishXml' || r.name === 'PublishAllXml')) {
      const names = publishNames(req.url, body);
      for (const s of [...sets.values()].filter((x) => x.layered)) {
        for (const row of api.rows(s.set)) {
          if (!names.includes('*') && !names.includes(String(row.objecttypecode).toLowerCase())) continue;
          const { id, versionnumber, createdon, modifiedon, '@odata.etag': e, ...values } = row;
          api.update(PUBLISHED(s.set), id, values);
        }
      }
      return { status: 204, headers: {}, body: '' };
    }
    const s = setOf(r.name);
    const location = (id) => `${apiUrl}/${s.set}(${id})`;
    if (method === 'POST' && !r.id) {
      const { [s.idField]: given, ...values } = body || {};
      const res = given ? api.update(s.set, String(given).toLowerCase(), values, { ifNoneMatch: '*', representation: rep }) : api.create(s.set, values, { representation: rep });
      if (res.status >= 300) return fromStore(res);
      if (refs && req.contentId) refs[req.contentId] = `/${s.set}(${res.id})`;
      return rep ? { status: 201, headers: { 'odata-entityid': location(res.id), etag: res.etag }, body: asRep(s, res.body) } : { status: 204, headers: { 'odata-entityid': location(res.id) }, body: '' };
    }
    if (method === 'PATCH' && r.id) {
      const res = api.update(s.set, r.id, body || {}, { ifMatch, ifNoneMatch, representation: rep });
      if (res.status >= 300) return fromStore(res);
      return rep ? { status: 200, headers: { etag: res.etag }, body: asRep(s, res.body) } : { status: 204, headers: { 'odata-entityid': location(r.id) }, body: '' };
    }
    if (method === 'DELETE' && r.id) {
      const res = api.remove(s.set, r.id, { ifMatch });
      return res.status >= 300 ? fromStore(res) : { status: 204, headers: {}, body: '' };
    }
    throw new Error(`the fake has no route for ${method} ${req.url}`);
  }

  function read(url, snapshot) {
    const r = route(url);
    const s = setOf(r.name);
    if (r.id) {
      const layer = s.layered && !/RetrieveUnpublished/i.test(r.rest) ? PUBLISHED(s.set) : s.set;
      const row = store.custom((api) => {
        const found = api.read(layer, r.id);
        return found ? { status: 200, body: found } : { status: 404 };
      });
      return row.status === 200 ? { status: 200, headers: {}, body: asRep(s, row.body) } : err(404, '0x80040217', 'Does Not Exist');
    }
    const filter = /\$filter=(\w+) eq '((?:[^']|'')*)'/.exec(r.query);
    const where = filter ? { [filter[1]]: filter[2].replace(/''/g, "'") } : {};
    const all = snapshot
      ? snapshot(s.set).filter((x) => Object.entries(where).every(([k, v]) => String(x[k]) === v)).map((x) => asRep(s, x))
      : store.query(s.set, { where }).value.map((x) => asRep(s, x));
    if (!pageSize) return { status: 200, headers: {}, body: { value: all } };
    // `pageSize`: the service's server-driven paging — a page, and an `@odata.nextLink` while more rows remain.
    const skip = Number((/\$skiptoken=(\d+)/.exec(r.query) || [])[1] || 0);
    const body = { value: all.slice(skip, skip + pageSize) };
    if (skip + pageSize < all.length) body['@odata.nextLink'] = `${String(url).replace(/&\$skiptoken=\d+$/, '')}&$skiptoken=${skip + pageSize}`;
    return { status: 200, headers: {}, body };
  }

  /** A `$batch` of one change set, run all-or-nothing in the row store, answered on the wire. */
  /** A publish that ran in a set that then failed: each value it was changing is left empty in the published layer. */
  function tear(names) {
    store.custom((api) => {
      for (const s of [...sets.values()].filter((x) => x.layered)) {
        for (const row of api.rows(s.set).filter((r) => names.includes('*') || names.includes(String(r.objecttypecode).toLowerCase()))) {
          const pub = api.read(PUBLISHED(s.set), row.id);
          if (!pub) continue;
          const torn = {};
          for (const [k, v] of Object.entries(row)) if (typeof v === 'string' && !k.startsWith('@') && k !== 'id' && pub[k] !== v) torn[k] = '';
          if (Object.keys(torn).length) api.update(PUBLISHED(s.set), row.id, torn);
        }
      }
      return { status: 200 };
    });
  }

  function runBatch(text, contentType, injected, failPart) {
    const parts = parseBatch(text, boundaryOf(contentType));
    answerCounter += 1;
    const id = `fake${answerCounter}`;
    if (parts.length && parts.every((p) => p.method === 'GET' && !p.changeSet)) {
      // A batch of reads: each answered as a plain GET (rendered in the one answer shape this fake writes).
      const r = renderChangeSetAnswer({ quote: quoteBoundary, batchId: id, changeSetId: id, parts: parts.map((p, i) => ({ contentId: String(i + 1), ...read(p.url) })) });
      return { status: 200, headers: { 'content-type': r.contentType }, body: r.body };
    }
    const pubAt = parts.findIndex((p) => isPublishUrl(p.url));
    const pubNames = pubAt === -1 ? null : publishNames(parts[pubAt].url, parsed(parts[pubAt].body));
    const notePublish = (failedId) => {
      if (pubAt === -1) return;
      const failedAt = failedId === null ? -1 : parts.findIndex((p, i) => String(p.contentId || i + 1) === String(failedId));
      note({ kind: 'publish', names: pubNames, outcome: failedId === null ? 'published' : failedAt !== -1 && failedAt < pubAt ? 'not-started' : 'maybe-torn' });
    };
    if (injected) {
      notePublish(injected.contentId);
      const r = renderChangeSetAnswer({ quote: quoteBoundary, batchId: id, changeSetId: id, parts: [{ contentId: injected.contentId, status: injected.status, headers: {}, body: injected.body }] });
      return { status: injected.status, headers: { 'content-type': r.contentType }, body: r.body };
    }
    const refs = {};
    let publishRan = null;
    const ops = parts.map((p) => ({
      op: 'custom',
      contentId: p.contentId,
      run: (api) => {
        if (failPart && String(p.contentId) === failPart.contentId) return { status: failPart.status, headers: {}, body: failPart.body };
        const out = handle(p, api, refs);
        if (out.status < 300 && isPublishUrl(p.url)) publishRan = pubNames;
        return out;
      },
    }));
    const res = store.changeSet(ops);
    if (res.status >= 300 && publishRan && publishTears) tear(publishRan);
    if (res.status < 300) noteSet(parts, res.parts);
    if (res.status < 300) parts.forEach((p, i) => effectOf(p, res.parts[i]));
    const failedPart = res.status >= 300 ? res.parts.find((p) => p.status >= 300) : null;
    notePublish(res.status < 300 ? null : failedPart ? failedPart.contentId : '');
    // `reorderParts`: the parts in reverse order (the wire ties a part to its request by Content-ID, not by position).
    const answered = res.parts.map((p) => ({ contentId: p.contentId, status: p.status, headers: p.headers, body: p.body }));
    const r = renderChangeSetAnswer({ quote: quoteBoundary, batchId: id, changeSetId: id, parts: reorderParts ? answered.reverse() : answered });
    return { status: res.status, headers: { 'content-type': r.contentType }, body: r.body };
  }

  function lockKeysOf(req) {
    if (req.batch) return parseBatch(req.body, boundaryOf(header(req.headers, 'Content-Type'))).map((p) => lockKeyOf(p.method, p.url)).filter(Boolean);
    const k = lockKeyOf(req.method, req.url);
    return k ? [k] : [];
  }
  async function waitUnlocked(keys, owner) {
    for (;;) {
      const held = keys.map((k) => locks.get(k)).find((l) => l && l.owner !== owner);
      if (!held) return;
      await held.released;
    }
  }

  function process(req, injected, failPart, snapshot) {
    acting = req.actor === undefined ? null : req.actor;
    try {
      const out = processAs(req, injected, failPart, snapshot);
      if (req.method !== 'GET') note({ kind: 'end', ran: true, status: out.status });
      return out;
    } finally { acting = null; }
  }
  /** A write the server will never run (dropped before it read it): ground truth that it cannot land later. */
  function neverRuns(req) {
    if (req.method === 'GET') return;
    acting = req.actor === undefined ? null : req.actor;
    try { note({ kind: 'end', ran: false }); } finally { acting = null; }
  }
  function processAs(req, injected, failPart, snapshot) {
    if (req.method === 'GET') return read(req.url, snapshot);
    if (req.batch) return runBatch(req.body, header(req.headers, 'Content-Type'), injected, failPart);
    if (req.raw) {
      // A file upload: recorded as an effect, answered 204, not stored (no test reads a file column back).
      const out = { status: 204, headers: {}, body: '' };
      noteSet([req], [out]);
      note({ kind: 'effect', method: 'PATCH', url: req.url, raw: true, bytes: Array.from(req.body), status: 204 });
      return out;
    }
    const res = store.custom((api) => {
      const out = handle(req, api);
      return { status: out.status, out };
    });
    const out = res.out || fromStore(res);
    if (req.method !== 'GET' && out.status < 300) noteSet([req], [out]);
    effectOf(req, out);
    if (isPublishUrl(req.url)) note({ kind: 'publish', names: publishNames(req.url, parsed(req.body)), outcome: out.status < 300 ? 'published' : 'maybe-torn' });
    return out;
  }

  /** The guard of a held set: the first part's If-Match against the row now (`*`: the row exists — a lane). */
  function guardPasses(req) {
    const first = parseBatch(req.body, boundaryOf(header(req.headers, 'Content-Type')))[0];
    const ifMatch = first && header(first.headers, 'If-Match');
    if (!first || first.method !== 'PATCH' || !ifMatch) return { passes: true, key: null };
    const r = route(first.url);
    const s = setOf(r.name);
    const etag = store.custom((api) => ({ status: 200, etag: api.etagOf(s.set, r.id) })).etag;
    return { passes: ifMatch === '*' ? Boolean(etag) : etag === ifMatch, key: lockKeyOf('PATCH', first.url) };
  }

  async function dispatch(req) {
    const entry = { method: req.method, url: req.url, batch: Boolean(req.batch) };
    if (req.raw) Object.assign(entry, { raw: true, bytes: Array.from(req.body) });
    if (req.batch) entry.text = req.body;
    if (req.batch) entry.parts = parseBatch(req.body, boundaryOf(header(req.headers, 'Content-Type'))).map((p) => `${p.method} ${route(p.url).name}`);
    log.push(entry);
    const at = controls.findIndex((c) => !c.match || c.match(req));
    const ctl = at === -1 ? null : controls.splice(at, 1)[0];
    const owner = {};
    const run = async (injected, failPart) => {
      if (req.method !== 'GET' || readsWaitOnLock) await waitUnlocked(lockKeysOf(req), owner);
      return process(req, injected, failPart);
    };
    if (!ctl) return run();
    if (ctl.kind === 'fail') return run(ctl.answer);
    if (ctl.kind === 'stale') return process(req, null, null, ctl.snapshot);
    if (ctl.kind === 'failPart') return run(null, ctl.part);
    if (ctl.kind === 'blank') {
      const real = ctl.applied ? await run() : null;
      if (!ctl.applied) neverRuns(req);
      if (real && ctl.keepParts) {
        const kept = parseBatch(real.body, boundaryOf(real.headers['content-type'])).filter((p) => ctl.keepParts.includes(p.contentId));
        const r = renderChangeSetAnswer({ quote: quoteBoundary, batchId: 'cut', changeSetId: 'cut', parts: kept });
        return { status: 200, headers: { 'content-type': r.contentType }, body: r.body };
      }
      return { status: ctl.status, headers: ctl.headers || {}, body: ctl.body };
    }
    if (ctl.kind === 'drop') {
      if (ctl.applied) await run();
      else neverRuns(req);
      throw lostError(Boolean(ctl.applied));
    }
    // hold
    let releaseFn;
    const released = new Promise((resolve) => { releaseFn = resolve; });
    const work = (async () => {
      if (ctl.at === 'answer') {
        // The server ran it (committed or refused); its answer waits on the way back until released.
        const answer = await run();
        ctl.signalArrived();
        await released;
        return answer;
      }
      if (ctl.at === 'server') {
        await waitUnlocked(lockKeysOf(req).slice(0, 1), owner);
        const g = req.batch ? guardPasses(req) : { passes: true, key: null };
        if (g.passes && g.key) {
          let unlock;
          locks.set(g.key, { owner, released: new Promise((resolve) => { unlock = resolve; }) });
          ctl.signalArrived();
          await released;
          try { return await run(); } finally { locks.delete(g.key); unlock(); }
        }
        ctl.signalArrived();
        await released;
        return run();
      }
      ctl.signalArrived();
      await released;
      return run();
    })();
    ctl.bind(releaseFn, work);
    if (ctl.lose) {
      work.catch(() => {});
      throw lostError();
    }
    return work;
  }

  /**
   * Hold the next request that `match` accepts: `at: 'network'` (it has not reached the server), `'server'` (its
   * guard passed and it holds the guard row's lock) or `'answer'` (the server ran it; the answer waits on the way
   * back). `lose: true` answers the client a lost connection at once.
   * Answers `{ arrived, release() }`; `release()` lets it run and resolves with its answer.
   */
  function hold({ at = 'network', lose = false, match } = {}) {
    let signalArrived;
    const arrived = new Promise((resolve) => { signalArrived = resolve; });
    let releaseFn = null;
    let work = null;
    const ctl = { kind: 'hold', at, lose, match, signalArrived, bind: (r, w) => { releaseFn = r; work = w; } };
    controls.push(ctl);
    return {
      arrived,
      release: async () => { await arrived; releaseFn(); return work; },
    };
  }

  const isBatch = (req) => Boolean(req.batch);
  const httpOf = (actor) => ({
    get: (url) => dispatch({ method: 'GET', url, actor }),
    post: (url, body, o = {}) => dispatch({ method: 'POST', url, body, headers: o.headers || {}, actor }),
    patch: (url, body, o = {}) => dispatch({ method: 'PATCH', url, body, headers: o.headers || {}, actor }),
    put: (url, body, o = {}) => dispatch({ method: 'PUT', url, body, headers: o.headers || {}, actor }),
    delete: (url, o = {}) => dispatch({ method: 'DELETE', url, headers: o.headers || {}, actor }),
    postRaw: (url, body, o = {}) => dispatch({ method: 'POST', url, body, headers: o.headers || {}, batch: /\$batch/.test(url), actor }),
    // A file upload: an effect like any write (faults and holds apply to it), answered 204, not stored.
    patchRaw: (url, bytes, o = {}) => dispatch({ method: 'PATCH', url, body: bytes, raw: true, headers: o.headers || {}, actor }),
  });
  return {
    store,
    log,
    events,
    /** `fn(event)`: called with each ground-truth event as it happens (see `events`). */
    onEvent: (fn) => { onEvent = fn; },
    /** Remove every control not yet used. */
    clearControls: () => { controls.length = 0; },
    /** Answer the next matching collection read from `snapshot(set)` (rows as `rows()` gives them), not the store. */
    staleNext: ({ snapshot, match }) => { controls.push({ kind: 'stale', snapshot, match }); },
    apiUrl,
    defineSet,
    hold,
    /** Lose the next answer: `applied` false — the server never read it; true — it committed, then the answer was lost. */
    dropNext: ({ applied, match = isBatch }) => { controls.push({ kind: 'drop', applied, match }); },
    /** Answer the next set with one failing part (nothing applied), e.g. a deadlock. */
    failNext: ({ contentId, status, body, match = isBatch }) => { controls.push({ kind: 'fail', answer: { contentId: String(contentId), status, body }, match }); },
    /** Run the next set and fail its part of `contentId` when it is reached (default: a duplicate key, 412). */
    failPartNext: ({ contentId, status = 412, body = { error: { code: '0x80060892', message: 'A record with matching key values already exists.' } }, match = isBatch }) => { controls.push({ kind: 'failPart', part: { contentId: String(contentId), status, body }, match }); },
    /** Answer the next set with something that is not a complete answer: status (default 200) and `body` (default
     * empty), or, with keepParts, a 200 holding only those parts of the real answer. `applied`: whether the set ran;
     * `headers`: the answer's headers (a 429's Retry-After). */
    blankNext: ({ applied, status = 200, body = '', headers = {}, keepParts = null, match = isBatch }) => { controls.push({ kind: 'blank', applied, status, body, headers, keepParts, match }); },
    /** The same `http`, every request tagged with `actor` (carried on every ground-truth event it causes). */
    as: (actor) => httpOf(actor),
    http: httpOf(undefined),
    /** Rows of a set as the store has them (published layer: `published: true`). */
    rows: (set, { published = false } = {}) => store.custom((api) => ({ status: 200, rows: api.rows(published ? PUBLISHED(set) : set) })).rows,
  };
}

/** The journal tables of a fenced run, defined on a fake, and the `tables` config rows need. `unkeyed`: kinds whose
 * table is defined without its alternate key, so a test can store two rows of one key (a key not yet active, or
 * dropped) and show that every read quarantines them. */
function defineJournalTables(fake, prefix = 'cr0f', { unkeyed = [] } = {}) {
  const tables = {};
  for (const [kind, set] of [['run', 'runs'], ['coord', 'coords'], ['entry', 'entries'], ['receipt', 'receipts'], ['permit', 'permits']]) {
    const s = `${prefix}_${set}`;
    const cols = { key: `${prefix}_key`, tuple: `${prefix}_tuple`, group: `${prefix}_state`, body: `${prefix}_body` };
    fake.defineSet(s, { idField: `${prefix}_${kind}id`, keys: unkeyed.includes(kind) ? {} : { [`${prefix}_k_${kind}`]: [cols.key] }, columns: { [cols.key]: { maxLength: 100 }, [cols.group]: { maxLength: 100 } } });
    tables[kind] = { set: s, id: `${prefix}_${kind}id`, cols };
  }
  return tables;
}

module.exports = { createFakeDataverseHttp, defineJournalTables, FAKE_API: API };
