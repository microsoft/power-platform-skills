'use strict';
// A schedule replay: the code under test runs against the fake environment, and every answer the environment gives is HELD until the
// replay releases it. Requiring this module installs the process-wide controls of replay-determinism.js, so a test file that replays
// must require it (or that module) before it requires any product code.
//
// Words used here:
//   completion   one request handed to the transport (below the publication barrier's gate, where the real HTTP client hands a request
//                to the network) and the answer it waits for. Its IDENTITY is what was asked and when, never "the next answer":
//                  a<attempt> <METHOD> <target> #<body digest> o<occurrence>
//                e.g. `a1 GET /EntityDefinitions(LogicalName='contoso_task')?$select=MetadataId #- o1`. The target is the path and query
//                below the Web API root, every GUID written <id> and every time <time>; the digest is of the body masked the same way
//                (`-` for none); the attempt counts the build's whole-run retries (the harness's between-attempt wait); the occurrence
//                counts the requests of the same attempt that would otherwise have the same identity, in the order they were asked.
//                The identity is deliberately coarse — it names WHICH KIND of request a release answers, so a stored schedule survives
//                ids the seeded streams hand out in another order. It is not the evidence that two runs did the same thing: the merged
//                trace is (replay-trace.js), and it keeps which row each request names (every distinct GUID gets its own name there),
//                the concrete row-version conditions, and a digest of every answer the environment gave.
//                An answer the code finds in a cache, a request a gate answers itself without sending it, and a call that throws
//                before it reaches the transport are not completions: nothing is held for them.
//                A MARK the code asks the replay to record (mark(name)) is a completion too: `a<attempt> MARK <name> o<occurrence>`.
//   schedule     the order completions are released in: a list of { id, askedAfter }, where askedAfter is how many completions had been
//                released when it was asked. Replaying a schedule fails, naming the completion, when the code asks for one it does not
//                name, asks for one earlier than askedAfter allows, or never asks for the one it names next.
//   drain point  after each release the replay waits until the code under test can do nothing more without another answer: see drain().
//   in request order  the EAGER replay, which holds nothing: each request is answered as soon as it is asked (on the next microtask,
//                as the fake answers when no replay holds it), in the order asked. It is what the lifecycle trail test runs, and its
//                requests are compared with that test's recorded trail the way that test compares them (lifecycle-trail-format.js:
//                the requests between two publishes, counted, with their body shapes — not an ordered sequence).
//                An eager replay is a DIAGNOSTIC, not evidence that two revisions behave alike: the order it asks in follows real
//                promise turns, so a change that only adds a turn (an extra `await`) can change the history it delivers, and
//                re-recording it after such a change shows nothing about order neutrality. The evidence is a HELD replay of a stored
//                schedule, which answers nothing until the code has drained, replayed unchanged on the changed code.
//
// One answer can wake several continuations (two workers awaiting one shared read): the answer is one completion, released once.
//
// Process-wide hooks: the determinism controls (replay-determinism.js) stay installed for the life of the process and answer as the
// originals outside a replay; the file spies and the controls' replay state are installed when a replay begins and removed when it
// ends, on every path, including a replay that fails while it starts. One replay runs at a time in a process (a second one refuses to
// begin), and a replay refuses to begin while real asynchronous work it does not own is still outstanding (see drain()).
const determinism = require('./replay-determinism.js');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const asyncHooks = require('node:async_hooks');

// Real asynchronous work started DURING a run, tracked by identity. process.getActiveResourcesInfo() lists only what keeps the event
// loop alive, so a timer the code made through a real setTimeout it captured and then unref()'d is invisible to it — and would fire
// after the replay returned green. An async hook sees every timer, immediate and native request when it is created and when it is done
// (`destroy`), whether or not it is referenced. The replay's own turns are made with `owned` set and are not counted. Promises are not
// tracked (trackPromises: false): their continuations run within one turn of the drain anyway, and tracking them would slow every run.
// https://nodejs.org/api/async_hooks.html#async_hookscreatehookoptions
const TRACKED = /^(Timeout|Immediate|FSREQCALLBACK|FSREQPROMISE|FILEHANDLE|FILEHANDLECLOSEREQ|ZLIB|GETADDRINFOREQWRAP|GETNAMEINFOREQWRAP|TCPCONNECTWRAP|PROCESSWRAP|SIGNALWRAP|STATWATCHER|FSEVENTWRAP)$/;
const realWork = { live: new Map(), owned: 0 };
// A HANG guard, not a time limit on the code: the real time one drain (or one answer from the fake, or the wait for foreign work before
// a replay begins) may take before the replay gives up and names what is still running. A whole build phase drains in one turn of the
// replay and takes 5-7 s on an idle machine, more under a loaded one, so the guard sits far above that: it only ends a run that would
// otherwise never end. The tests that prove a hang IS caught pass a short drainLimitMs of their own.
const HANG_GUARD_MS = 60000;
const workHook = asyncHooks.createHook({
  init(id, type) { if (!realWork.owned && TRACKED.test(type)) realWork.live.set(id, type); },
  destroy(id) { realWork.live.delete(id); },
  trackPromises: false,
});
const ownTurn = (fn) => { realWork.owned += 1; try { return fn(); } finally { realWork.owned -= 1; } };

const GUID = /\{?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}?/g;
const TIMESTAMP = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z?/g;
// The Web API root the fake answers under (fake-lifecycle-org.js API): `/api/data/v9.0`.
const API_ROOT = /^\/api\/data\/v\d+\.\d+/;
// 12 hex digits (48 bits): two different bodies printing alike within one recording is not a realistic risk at this size.
const digest = (data) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 12);
const maskIds = (text) => String(text).replace(GUID, '<id>').replace(TIMESTAMP, '<time>');

class ReplayError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ReplayError';
    Object.assign(this, details);
  }
}

const headerOf = (headers, name) => {
  const hit = Object.entries(headers || {}).find(([k]) => k.toLowerCase() === name);
  return hit ? String(hit[1]) : undefined;
};
// The request's target below the API root, as the fake reads it (`decodeURIComponent(pathname + search)`).
function targetOf(url) {
  const u = new URL(url);
  return decodeURIComponent(u.pathname + u.search).replace(API_ROOT, '');
}
function bodyDigest(body) {
  if (body === undefined || body === null || body === '') return '-';
  if (Buffer.isBuffer(body)) return digest(body);
  return digest(maskIds(typeof body === 'string' ? body : JSON.stringify(body)));
}

// The headers that carry meaning for the trace: the solution a write lands in, a condition on the row's version (its concrete value:
// a write conditioned on another version is another write), what the request asks the service to answer with (Prefer), a body that is
// not JSON (Content-Type), and the two that would make the request act as another user — which no request of this plugin may carry, so
// their presence is printed and checked. The values are printed as sent; the trace masks ids and times in them.
const IMPERSONATION = ['callerobjectid', 'mscrmcallerid'];
function headerNotes(headers) {
  const notes = [];
  const solution = headerOf(headers, 'mscrm.solutionuniquename');
  if (solution) notes.push(`solution=${solution}`);
  const ifMatch = headerOf(headers, 'if-match');
  if (ifMatch) notes.push(`if-match=${ifMatch}`);
  const ifNone = headerOf(headers, 'if-none-match');
  if (ifNone) notes.push(`if-none-match=${ifNone}`);
  const prefer = headerOf(headers, 'prefer');
  if (prefer) notes.push(`prefer=${prefer.replace(/\s+/g, '')}`);
  const type = headerOf(headers, 'content-type');
  if (type && !/^application\/json\b/i.test(type)) notes.push(`content-type=${type.replace(/\s+/g, '')}`);
  for (const h of IMPERSONATION) if (headerOf(headers, h) !== undefined) notes.push(`IMPERSONATES(${h})`);
  return notes;
}
// The answer's headers that carry meaning: the row version it reports and the row it names (a create answers the new row's address).
const ANSWER_HEADERS = ['etag', 'odata-entityid', 'location', 'retry-after'];
const answerHeaders = (headers) => ANSWER_HEADERS.map((h) => [h, headerOf(headers, h)]).filter(([, v]) => v !== undefined).map(([h, v]) => `${h}=${v}`);

// What answering a completion means. `reply` dispatches the request to the fake when it is released and hands back what the fake answers.
// `lost` dispatches it too (the environment acted) and hands back a reset connection instead of the answer, as a socket that closed after
// the request was written; `dispatch: false` loses it before the environment saw it. `status` answers it with that status and an OData
// error, without dispatching it. The request goes to the handler of the transport it was asked through (entry.request), never to
// another transport's.
function makeAnswer(answer, entry) {
  const realRequest = entry.request;
  const kind = (answer && answer.kind) || 'reply';
  if (kind === 'reply') return realRequest(entry.req).then((res) => ({ res, note: String(res && res.statusCode) }));
  if (kind === 'lost') {
    const lost = { error: 'socket hang up', code: 'ECONNRESET', ...(answer.incompleteResponse ? { incompleteResponse: true } : {}) };
    return (answer.dispatch === false ? Promise.resolve() : realRequest(entry.req)).then(() => ({ res: lost, note: `lost${answer.dispatch === false ? ' unsent' : ''}` }));
  }
  if (kind === 'status') {
    const status = answer.status;
    const body = JSON.stringify({ error: { code: answer.code || '0x80040216', message: answer.message || `an answer the replay chose: ${status}` } });
    const headers = { 'content-type': 'application/json; odata.metadata=minimal', ...(answer.headers || {}) };
    return Promise.resolve({ res: { statusCode: status, headers, body }, note: `${status} (chosen)` });
  }
  throw new ReplayError(`schedule-replay: an answer of an unknown kind: ${kind}`);
}

/**
 * Make a replay. Options:
 *   root       the folder whose files are the run's durable records (the harness's temporary root); paths are printed relative to it.
 *   scratch    a predicate on a root-relative path: files the trace leaves out (the SDK's throwaway workspaces), see records below.
 *   schedule   a stored schedule to replay. Without one the replay RECORDS: `choose(outstanding, state)` picks what to release next
 *              (default: the completion asked first — "answers in request order").
 *   answerFor  (entry) => an answer (see makeAnswer) or undefined for the fake's own reply. An entry is { id, base, method, target,
 *              attempt, occurrence, req, askedAfter }.
 *   seed       the seed of the random streams (replay-determinism.js).
 *   eager      answer in request order (above) instead of holding; with a schedule, each request asked must be the next it names.
 *   drainLimitMs  how long (real time) a drain, an answer from the fake, or the wait for foreign work before the replay begins may
 *              take before the replay fails, naming what is still running (default HANG_GUARD_MS, 60 s).
 */
function createReplay({ root, scratch = () => false, schedule = null, choose = null, answerFor = () => undefined, seed = 1, label = 'replay', eager = false, drainLimitMs = HANG_GUARD_MS } = {}) {
  const events = [];
  const outstanding = [];
  const recorded = [];
  const occurrences = new Map();
  let attempt = 1;
  let releases = 0;
  let activity = 0;
  let failure = null;
  let sends = 0;
  // The last answer to each request that did not succeed (a status of 400 and above, or a lost answer), by the request's identity
  // without its occurrence: asking the same request again after it, under the same row-version condition, is a re-send.
  const failedAnswers = new Map();
  let offer = null;
  const wanted = schedule ? new Map(schedule.map((s, i) => [s.id, { ...s, index: i }])) : null;
  let cursor = 0;

  const fail = (message, details) => {
    if (!failure) failure = new ReplayError(`${label}: ${message}`, details);
    return new Promise(() => {});
  };
  // Returns the recorded event itself: an exclusive create is printed at its open but gets its content at close.
  const event = (e) => { activity += 1; const recorded = { at: releases, ...e }; events.push(recorded); return recorded; };

  // The transport the clients send through. A request becomes an outstanding completion; nothing reaches the fake until it is released.
  function transport(request) {
    return function heldRequest(req) {
      if (offer) offer.passed = true;
      handedOn(req);
      const method = String(req.method || 'GET').toUpperCase();
      const rawTarget = targetOf(req.url);
      const target = maskIds(rawTarget);
      const base = `a${attempt} ${method} ${target} #${bodyDigest(req.body)}`;
      const occurrence = (occurrences.get(base) || 0) + 1;
      occurrences.set(base, occurrence);
      const id = `${base} o${occurrence}`;
      sends += 1;
      // A re-send: the same request asked again after an answer to it that did not succeed. Which answer it followed is recorded, and
      // checked (replay-trace.js): only some answers allow one. A write sent again under a different row version is a new write, not a
      // re-send (an edit that re-read the row after a 412). A request asked again after a success is a new request, not a re-send.
      const condition = headerOf(req.headers, 'if-match') || '';
      const failed = failedAnswers.get(base);
      const resendOf = failed && failed.condition === condition ? failed : null;
      if (failed) failedAnswers.delete(base);
      const entry = { id, base, method, target, attempt, occurrence, req, request, askedAfter: releases, send: sends, condition };
      event({
        type: 'send', send: sends, id, method, target, rawTarget, digest: bodyDigest(req.body), headers: headerNotes(req.headers),
        impersonates: IMPERSONATION.some((h) => headerOf(req.headers, h) !== undefined),
        body: req.body, ...(resendOf ? { resendAfter: resendOf.note } : {}),
      });
      if (eager) {
        if (wanted) {
          const want = schedule[cursor];
          if (!want) return fail(`the code asked for ${id}, which the schedule does not name (it ends after ${schedule.length} answer(s))`, { completion: id });
          if (want.id !== id) return fail(`the code asked for ${id}; the schedule names ${want.id} next (answer ${cursor + 1})`, { completion: id });
          cursor += 1;
        }
        // In request order the schedule is the order of asking (answers may come back in another order, as the fake's do).
        recorded.push({ id: entry.id, askedAfter: entry.askedAfter });
        releases += 1;
        if (active) active.ctl.advance(1);
        return answerOf(entry);
      }
      if (wanted) {
        const slot = wanted.get(id);
        if (!slot || slot.index < cursor) return fail(`the code asked for ${id}, which the schedule does not name${slot ? ' again' : ''}`, { completion: id });
        if (slot.askedAfter > releases) {
          return fail(`the code asked for ${id} after ${releases} release(s); the schedule allows it only after ${slot.askedAfter}`, { completion: id, early: true });
        }
      }
      return new Promise((resolve) => { entry.resolve = resolve; outstanding.push(entry); });
    };
  }

  // Above the publication barrier's gate (only a gated build has one): a request the gate answers itself is recorded as refused, unsent.
  // The gate hands a request it lets through to the transport synchronously (publication-barrier.js gatedRequest), so a flag set around
  // the call tells the two apart exactly. A wrapper that waits before it hands the request on (a mark that answers a promise, held by
  // the replay or not yet recorded) has not refused it: the offer is recorded as refused when it is made, and turned into `held` — in
  // place, where it was offered — if that same request reaches the transport later. A request that is never handed on stays refused.
  // The same request means the same object: a wrapper that rewrites it after its wait would leave the offer refused, so one that does
  // must not sit under aboveGate.
  const offers = new WeakMap();
  function aboveGate(gated) {
    return function offered(req) {
      const mine = { passed: false };
      const outer = offer;
      offer = mine;
      let answer;
      try { answer = gated(req); } finally { offer = outer; }
      if (!mine.passed) {
        const refused = event({ type: 'refused', method: String(req.method || 'GET').toUpperCase(), target: maskIds(targetOf(req.url)), rawTarget: targetOf(req.url), digest: bodyDigest(req.body), headers: headerNotes(req.headers), body: req.body });
        if (req && typeof req === 'object') offers.set(req, refused);
      }
      return answer;
    };
  }
  const handedOn = (req) => {
    const refused = req && typeof req === 'object' ? offers.get(req) : undefined;
    if (refused) { offers.delete(req); refused.type = 'held'; }
  };

  // A mark the code records before it acts (a workflow effect's dispatch, an answer noted): a completion like a request, held until the
  // replay releases it, so a schedule can put a scope's close, a cancel or another request's answer between the mark being asked for and
  // it being recorded, in either order. Its identity is `a<attempt> MARK <name> o<occurrence>`; it answers a promise of undefined (what
  // a store's mark answers once its change is recorded), or rejects with what `answerFor(entry)` answers if that is an Error (a mark that
  // failed). An eager replay records it at once, in the order asked.
  function mark(name) {
    const label = String(name).replace(/\s+/g, '_');
    const base = `a${attempt} MARK ${label}`;
    const occurrence = (occurrences.get(base) || 0) + 1;
    occurrences.set(base, occurrence);
    const id = `${base} o${occurrence}`;
    const entry = { id, base, kind: 'mark', name: label, method: 'MARK', target: label, attempt, occurrence, askedAfter: releases };
    event({ type: 'mark', id, name: label });
    if (eager) {
      if (wanted) {
        const want = schedule[cursor];
        if (!want || want.id !== id) return fail(`the code asked for ${id}; the schedule names ${want ? want.id : 'nothing'} next (answer ${cursor + 1})`, { completion: id });
        cursor += 1;
      }
      recorded.push({ id, askedAfter: entry.askedAfter });
      releases += 1;
      if (active) active.ctl.advance(1);
      return Promise.resolve().then(() => markAnswer(entry));
    }
    if (wanted) {
      const slot = wanted.get(id);
      if (!slot || slot.index < cursor) return fail(`the code asked for ${id}, which the schedule does not name${slot ? ' again' : ''}`, { completion: id });
      if (slot.askedAfter > releases) return fail(`the code asked for ${id} after ${releases} release(s); the schedule allows it only after ${slot.askedAfter}`, { completion: id, early: true });
    }
    return new Promise((resolve, reject) => { entry.resolve = resolve; entry.reject = reject; outstanding.push(entry); });
  }
  function markAnswer(entry) {
    const answer = answerFor(entry);
    const failed = answer instanceof Error ? answer : null;
    event({ type: 'marked', id: entry.id, name: entry.name, ...(failed ? { failed: failed.message } : {}) });
    if (failed) throw failed;
    return undefined;
  }

  // The build's whole-run retry: the harness's `sleep` between attempts (build-model-app.js waits through it before every attempt but
  // the first). The wait itself is virtual time.
  function nextAttempt(ms) {
    attempt += 1;
    event({ type: 'attempt', attempt, ms });
    const clock = active && active.ctl;
    if (clock) clock.advance(Number(ms) || 0);
  }

  // ---- durable records ------------------------------------------------------------------------------------------------------------
  // The workspace's records and locks are written through node:fs's synchronous calls (apply-snapshot-store.js,
  // record-lease.js, page-ownership-records.js and the rest), and the SDK's workspace storage writes through `fs.promises`, which the
  // determinism controls carry out through the same synchronous calls. Both run on the main thread, so a spy on those calls sees every
  // record operation in program order with every request handed to the transport: the order printed is the exact order of the calls,
  // not an approximation. What is printed, and when:
  //   - a temporary file that is renamed (or linked) into place is folded into one `write` of the final name, with the content that was
  //     renamed, at the rename (the moment the record appears whole);
  //   - a file opened with a descriptor is printed when it is CLOSED, with everything written through it: its content is whole only then,
  //     and content written after a request was handed over must not appear before that request. The exception is an exclusive create
  //     (`wx`, how a lock is taken), printed when it is opened — the open is the acquisition — with the content written through it;
  //   - a rename, link or copy of a file that is not temporary prints the content its destination has after it;
  //   - a call that fails prints the operation it attempted and `FAILED <code>` (a lock refused with EEXIST is part of the history).
  const TMP = /\.tmp(?:$|\.)|\.tmp-|~$/;
  const fdFiles = new Map();
  const tmpContent = new Map();
  const relOf = (p) => {
    if (typeof p !== 'string' && !Buffer.isBuffer(p) && !(p instanceof URL)) return null;
    const abs = path.resolve(String(p instanceof URL ? p.pathname : p));
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    const slash = rel.split(path.sep).join('/');
    return scratch(slash) ? null : slash;
  };
  const contentOf = (data) => (Buffer.isBuffer(data) ? data : typeof data === 'string' ? Buffer.from(data) : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(String(data)));
  const fileEvent = (op, rel, content, extra = {}) => event({ type: 'file', op, rel, ...(content !== undefined ? { content } : {}), ...extra });
  const failedOp = (op, rel, error, extra = {}) => fileEvent(op, rel, undefined, { ...extra, failed: (error && error.code) || 'error' });
  let spies = null;
  function installFileSpies() {
    const orig = {};
    // Reads the spies make for themselves (does the file exist; what a destination holds after a rename), through the functions as they
    // were when the replay began. These two are not replaced, so they are not restored either.
    const plain = { lstatSync: fs.lstatSync, readFileSync: fs.readFileSync };
    // Node's own synchronous calls go through the module object too (writeFileSync opens, writes and closes through fs.openSync,
    // fs.writeSync and fs.closeSync), so a call made while another spied call is running is not recorded again.
    // A spy also outlives its replay: Node 20 and 22 remove a file in fs.rmSync through their JavaScript rimraf, which keeps the
    // fs.unlinkSync it found when it was first loaded — this replay's spy, if that happened during it — and calls it for every later
    // rmSync in the process. Once removeFileSpies has put the originals back (spies is no longer this replay's), it records nothing.
    let inside = false;
    const wrap = (name, fn) => {
      orig[name] = fs[name];
      const spy = fn(orig[name]);
      fs[name] = function spied(...args) {
        if (inside || spies !== orig) return orig[name].apply(fs, args);
        inside = true;
        try { return spy.apply(this, args); } finally { inside = false; }
      };
    };
    const exists = (p) => { try { plain.lstatSync(p); return true; } catch { return false; } };
    const read = (p) => { try { return plain.readFileSync(p); } catch { return undefined; } };
    const isTmp = (rel) => TMP.test(path.basename(rel));
    wrap('writeFileSync', (o) => function writeFileSync(file, data, opts) {
      if (typeof file === 'number') {
        const f = fdFiles.get(file);
        if (f) f.chunks.push(contentOf(data));
        return o.apply(fs, arguments);
      }
      const rel = relOf(file);
      const flag = opts && typeof opts === 'object' ? opts.flag : undefined;
      const op = flag && String(flag).includes('x') ? 'create' : rel && exists(file) ? 'replace' : 'write';
      let out;
      try { out = o.apply(fs, arguments); } catch (e) { if (rel && !isTmp(rel)) failedOp(op, rel, e); throw e; }
      if (rel) {
        if (isTmp(rel)) tmpContent.set(path.resolve(String(file)), contentOf(data));
        else fileEvent(op, rel, contentOf(data));
      }
      return out;
    });
    wrap('appendFileSync', (o) => function appendFileSync(file, data) {
      const rel = typeof file === 'number' ? null : relOf(file);
      let out;
      try { out = o.apply(fs, arguments); } catch (e) { if (rel && !isTmp(rel)) failedOp('append', rel, e); throw e; }
      if (rel) fileEvent('append', rel, contentOf(data));
      return out;
    });
    wrap('openSync', (o) => function openSync(file, flags) {
      const rel = relOf(file);
      const f = String(flags === undefined ? 'r' : flags);
      const writing = !!rel && /[wa+]/.test(f);
      const op = f.includes('x') ? 'create' : f.includes('a') ? 'append' : writing && exists(file) ? 'replace' : 'write';
      const tmp = writing && isTmp(rel);
      let fd;
      try { fd = o.apply(fs, arguments); } catch (e) { if (writing && !tmp) failedOp(op, rel, e); throw e; }
      // The journal of this user's private folder is made, empty, by a thread on Windows and here elsewhere (host/private-account-folder.js): what is written into it is recorded, its making is not.
      if (writing && op === 'create' && /(?:^|\/)model-apps\/first-build\/made-here\.\d+\.jsonl$/.test(rel)) return fd;
      if (writing) {
        const acquired = !tmp && op === 'create' ? fileEvent('create', rel, Buffer.alloc(0)) : null;
        fdFiles.set(fd, { abs: path.resolve(String(file)), rel, tmp, op, chunks: [], event: acquired });
      }
      return fd;
    });
    wrap('writeSync', (o) => function writeSync(fd, data, offset, length) {
      const f = fdFiles.get(fd);
      if (f) {
        // writeSync(fd, buffer, offset, length, position) writes only that slice; writeSync(fd, string, position, encoding) the string.
        const whole = typeof data === 'string' ? Buffer.from(data) : contentOf(data);
        const sliced = typeof data !== 'string' && typeof offset === 'number' ? whole.subarray(offset, typeof length === 'number' ? offset + length : undefined) : whole;
        f.chunks.push(sliced);
      }
      return o.apply(fs, arguments);
    });
    wrap('closeSync', (o) => function closeSync(fd) {
      const f = fdFiles.get(fd);
      if (f) {
        fdFiles.delete(fd);
        const content = Buffer.concat(f.chunks);
        if (f.tmp) tmpContent.set(f.abs, content);
        else if (f.event) f.event.content = content;
        else fileEvent(f.op, f.rel, content);
      }
      return o.apply(fs, arguments);
    });
    const moved = (op) => (o) => function moveSync(from, to) {
      const relTo = relOf(to);
      const relFrom = relOf(from);
      const existed = relTo && exists(to);
      const absFrom = path.resolve(String(from));
      let out;
      try { out = o.apply(fs, arguments); } catch (e) {
        if ((relTo && !isTmp(relTo)) || (relFrom && !tmpContent.has(absFrom))) failedOp(op, relTo || '(outside)', e, { from: relFrom || '(outside)' });
        throw e;
      }
      if (tmpContent.has(absFrom)) {
        const content = tmpContent.get(absFrom);
        if (op === 'rename') tmpContent.delete(absFrom);
        if (relTo) fileEvent(op === 'link' ? 'create' : existed ? 'replace' : 'write', relTo, content);
      } else if (relTo || relFrom) {
        fileEvent(op, relTo || '(outside)', relTo ? read(to) : undefined, { from: relFrom || '(outside)' });
      }
      return out;
    };
    wrap('renameSync', moved('rename'));
    wrap('linkSync', moved('link'));
    wrap('copyFileSync', moved('copy'));
    const removed = (o) => function removeSync(file) {
      const rel = relOf(file);
      const abs = rel ? path.resolve(String(file)) : null;
      let out;
      try { out = o.apply(fs, arguments); } catch (e) { if (rel && !isTmp(rel) && !tmpContent.has(abs)) failedOp('remove', rel, e); throw e; }
      if (rel) {
        if (tmpContent.has(abs)) tmpContent.delete(abs);
        else if (!isTmp(rel)) fileEvent('remove', rel);
      }
      return out;
    };
    wrap('unlinkSync', removed);
    wrap('rmSync', removed);
    wrap('rmdirSync', (o) => function rmdirSync(file) {
      const rel = relOf(file);
      let out;
      try { out = o.apply(fs, arguments); } catch (e) { if (rel) failedOp('remove', `${rel}/`, e); throw e; }
      if (rel) fileEvent('remove', `${rel}/`);
      return out;
    });
    spies = orig;
  }
  function removeFileSpies() {
    if (!spies) return;
    for (const [name, fn] of Object.entries(spies)) fs[name] = fn;
    spies = null;
  }

  // ---- the drain point --------------------------------------------------------------------------------------------------------------
  // The code under test can do nothing more without another answer when, after one turn of the event loop's check phase (a real
  // setImmediate), (1) nothing new happened — no request asked, no record written, no timer set, no line printed — and (2) no real
  // asynchronous operation started during the replay is still outstanding. (1) covers every promise continuation and process.nextTick
  // callback: Node runs the whole microtask queue, including what those callbacks queue, before it reaches the check phase, so a chain of
  // any number of `await`s finishes inside one turn. (2) covers work Node does on its own threads — an `fs` call with a callback, a
  // zlib stream — and a timer made through a function captured before the controls were installed: `process.getActiveResourcesInfo()`
  // lists them, and the drain waits for the count of each kind to fall back to what it was when the replay began. That list misses the
  // first step of fs.readFile, so the drain also waits for every node:fs callback the controls counted (replay-determinism.js). The build's own
  // `fs.promises` work and its timers are not among them: the controls make the first synchronous and the second virtual, and a virtual
  // timer fires only when the replay fires it (below), never during a drain. getActiveResourcesInfo() also misses a timer that was
  // unref()'d, so the drain waits as well for every timer, immediate or native request the run itself started, tracked by identity by
  // the async hook at the top of this file; one still live at the deadline fails the replay instead of firing after it returned green.
  // The counts are a heuristic for ownership, not identities: so that every such resource outstanding during the replay is the code's,
  // the replay begins only once NONE is outstanding (waitForForeignWork). Real work a test started earlier and left running would
  // otherwise raise the baseline and let the same kind of work started by the code escape the drain.
  // The drain has a deadline in real time (drainLimitMs), checked on every turn: code that keeps itself busy without ever waiting on an
  // answer (a loop that logs on every turn) fails the replay, naming what it kept doing, instead of hanging it.
  const WATCHED = /^(FSReq|FileHandle|Timeout|Immediate|Zlib|GetAddrInfo|TCPConnectWrap|ProcessWrap|Signal)/;
  const resources = () => {
    const counts = new Map();
    for (const kind of process.getActiveResourcesInfo()) if (WATCHED.test(kind)) counts.set(kind, (counts.get(kind) || 0) + 1);
    return counts;
  };
  const describe = (counts) => [...counts].map(([k, n]) => `${k} x${n}`);
  const liveWork = () => {
    const counts = new Map();
    for (const type of realWork.live.values()) counts.set(type, (counts.get(type) || 0) + 1);
    return [...counts].map(([k, n]) => `started by the run: ${k} x${n}`);
  };
  const extraResources = () => {
    const extra = [...describe(resources()), ...liveWork()];
    const callbacks = active ? active.ctl.inFlight() : 0;
    if (callbacks) extra.push(`node:fs callback x${callbacks}`);
    return extra;
  };
  const turn = () => new Promise((resolve) => ownTurn(() => determinism.real.setImmediate(resolve)));
  const lastEvent = () => {
    const e = events[events.length - 1];
    return e ? `${e.type}${e.op ? ` ${e.op} ${e.rel}` : ''}${e.target ? ` ${e.method} ${e.target}` : ''}${e.type === 'line' ? ` ${JSON.stringify(e.text.slice(0, 80))}` : ''}` : 'nothing';
  };
  async function drain({ limitMs = drainLimitMs } = {}) {
    const started = determinism.real.Date.now();
    for (;;) {
      const before = activity;
      await turn();
      const quiet = activity === before;
      const extra = quiet ? extraResources() : [];
      if (quiet && !extra.length) return;
      if (determinism.real.Date.now() - started > limitMs) {
        throw new ReplayError(quiet
          ? `${label}: real asynchronous work the replay does not control is still outstanding after ${limitMs} ms: ${extra.join(', ')}`
          : `${label}: the code kept doing something on every turn for ${limitMs} ms without waiting on an answer (the last thing it did: ${lastEvent()})`, { drain: true });
      }
    }
  }
  async function waitForForeignWork() {
    const started = determinism.real.Date.now();
    for (;;) {
      const left = describe(resources());
      if (!left.length) return;
      if (determinism.real.Date.now() - started > drainLimitMs) {
        throw new ReplayError(`${label}: work the replay does not own is still outstanding after ${drainLimitMs} ms, so the replay cannot tell the code's work from it: ${left.join(', ')}. Let it finish (or stop it) before the replay begins.`, { foreign: left });
      }
      await turn();
    }
  }
  // An answer from the fake is real asynchronous work too (the fake answers on a microtask, a stuck one never): wait for it under the
  // same deadline as a drain.
  async function within(promise, what) {
    let done = false;
    let threw = false;
    let value;
    promise.then((v) => { done = true; value = v; }, (e) => { done = true; threw = true; value = e; });
    const started = determinism.real.Date.now();
    while (!done) {
      await turn();
      if (!done && determinism.real.Date.now() - started > drainLimitMs) throw new ReplayError(`${label}: the environment never answered ${what} (waited ${drainLimitMs} ms)`, { completion: what, stuck: true });
    }
    if (threw) throw value;
    return value;
  }

  // ---- the loop -----------------------------------------------------------------------------------------------------------------------
  const inRequestOrder = (list) => list[0];
  const pick = choose || inRequestOrder;
  let active = null;

  async function answerOf(entry, wait = (p) => p) {
    const { res, note } = await wait(makeAnswer(answerFor(entry), entry), entry.id);
    if (!eager) recorded.push({ id: entry.id, askedAfter: entry.askedAfter });
    const status = res && res.statusCode;
    const lost = !!(res && res.error);
    // What the environment answered goes into the trace (as a digest, replay-trace.js): the external history a held replay delivers,
    // so a change in what the fake answers is visible even when the code's own output does not show it.
    event({ type: 'answer', send: entry.send, id: entry.id, note, status, lost, body: lost ? undefined : res && res.body, answerHeaders: lost ? [] : answerHeaders(res && res.headers) });
    // A read answered 404 and read again later is the code asking again, not the client re-sending: only the answers the client
    // retries on (401, 429, 5xx, a lost answer) are remembered for a read; for a write, every answer that did not succeed.
    const retried = lost || status === 401 || status === 429 || status >= 500;
    if (lost || (!(status < 400) && (entry.method !== 'GET' || retried))) failedAnswers.set(entry.base, { note, status, lost, condition: entry.condition });
    else failedAnswers.delete(entry.base);
    return res;
  }

  async function releaseOne(entry, ctl) {
    outstanding.splice(outstanding.indexOf(entry), 1);
    releases += 1;
    ctl.advance(1);
    if (entry.kind === 'mark') {
      recorded.push({ id: entry.id, askedAfter: entry.askedAfter });
      let failed = null;
      try { markAnswer(entry); } catch (e) { failed = e; }
      if (failed) entry.reject(failed); else entry.resolve(undefined);
      return;
    }
    entry.resolve(await answerOf(entry, within));
  }

  function nextFromSchedule() {
    if (cursor >= schedule.length) {
      fail(`the code asked for ${outstanding.map((e) => e.id).join(', ')}, which the schedule does not name (it ends after ${schedule.length} release(s))`, { completion: outstanding[0].id });
      return null;
    }
    const want = schedule[cursor];
    const entry = outstanding.find((e) => e.id === want.id);
    if (!entry) {
      fail(`the schedule names ${want.id} next (release ${cursor + 1}), but the code never asked for it; waiting: ${outstanding.map((e) => e.id).join(', ') || 'nothing'}`, { completion: want.id, never: true });
      return null;
    }
    cursor += 1;
    return entry;
  }

  /**
   * Run `fn` (the code under test) under the replay. Answers { value } or { error } (what fn answered or threw), with `events`
   * (the merged trace, replay-trace.js renders it), `schedule` (what was released, in order), `clock` ({ start, end }: the logical
   * clock's readings when the replay began and ended, so the trace can print the run's own times relative to its start), `releases`
   * and `sends`. A replay that fails throws its ReplayError, with the file spies removed and the determinism controls inactive.
   *
   * Work the run leaves behind fails it: a virtual timer still set when the run has answered and nothing else is outstanding would
   * fire after the caller has the outcome (a late write nobody sees the result of), and the replay cannot say what it would do.
   */
  async function run(fn) {
    let ctl = null;
    let settled = false;
    let outcome;
    const clock = { start: null, end: null };
    let minted = [];
    try {
      await waitForForeignWork();
      ctl = determinism.begin({ seed, onActivity: () => { activity += 1; } });
      active = { ctl };
      realWork.live.clear();
      workHook.enable();
      clock.start = ctl.clock;
      installFileSpies();
      Promise.resolve().then(fn).then((value) => { settled = true; outcome = { value }; event({ type: 'settled', how: 'returned' }); }, (error) => { settled = true; outcome = { error }; event({ type: 'settled', how: 'threw' }); });
      for (let guard = 0; ; guard += 1) {
        if (guard > 200000) throw new ReplayError(`${label}: more than 200000 steps; the run does not end`);
        await drain();
        if (failure) break;
        if (outstanding.length) {
          const entry = wanted ? nextFromSchedule() : pick(outstanding.slice(), { releases, events });
          if (!entry) break;
          await releaseOne(entry, ctl);
          continue;
        }
        if (settled) {
          const left = ctl.pendingTimers();
          if (left.length) {
            fail(`the run answered with ${left.length} virtual timer(s) still set (${left.map((t) => `${t.ms}ms${t.repeat ? ' repeating' : ''}${t.referenced ? '' : ' unref'}`).join(', ')}): work that would run after the caller has the outcome`, { timersLeft: left.map((t) => ({ ms: t.ms, repeat: t.repeat, referenced: t.referenced })) });
          }
          break;
        }
        // Nothing is waiting for an answer: the code is waiting on time. Fire the earliest timer, which moves the clock to it.
        const fired = ctl.fireEarliest();
        if (fired) { event({ type: 'timer', ms: fired.ms, repeat: fired.repeat }); continue; }
        fail('the code is waiting, and no answer, timer or file operation is left that could wake it (a deadlock)', { deadlock: true });
        break;
      }
    } finally {
      workHook.disable();
      realWork.live.clear();
      removeFileSpies();
      if (ctl) { clock.end = ctl.clock; minted = ctl.minted(); ctl.end(); }
      active = null;
    }
    if (!failure && wanted && cursor < schedule.length) {
      fail(`the run ended, and the schedule still names ${schedule.length - cursor} completion(s) the code never asked for, from ${schedule[cursor].id}`, { completion: schedule[cursor].id, never: true });
    }
    if (failure) throw failure;
    return { ...outcome, events, schedule: recorded, timersLeft: [], clock, minted, releases, sends };
  }

  // A printed line (progress, a warning, stderr): recorded where it happens.
  const line = (kind, text) => event({ type: 'line', kind, text: String(text) });

  return { transport, aboveGate, mark, nextAttempt, line, run, drain, events, outstanding, get attempt() { return attempt; } };
}

// A seeded chooser for generated schedules: among the completions outstanding at this moment, any may be released next. Only
// completions that were outstanding at the same time are ever reordered, by construction.
function seededChooser(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return (list) => list[Math.floor(next() * list.length)];
}

// A schedule as text, one completion per line: `<askedAfter> <id>`, so a stored schedule diffs by eye.
const scheduleText = (schedule) => schedule.map((s) => `${s.askedAfter} ${s.id}`).join('\n') + '\n';
function parseSchedule(text) {
  return String(text).split(/\r?\n/).filter(Boolean).map((line) => {
    const m = /^(\d+) (.+)$/.exec(line);
    if (!m) throw new Error(`schedule-replay: not a schedule line: ${line}`);
    return { askedAfter: Number(m[1]), id: m[2] };
  });
}

module.exports = { createReplay, seededChooser, scheduleText, parseSchedule, ReplayError, maskIds, bodyDigest, targetOf, digest };
