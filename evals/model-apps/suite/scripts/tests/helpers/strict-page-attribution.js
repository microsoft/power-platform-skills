'use strict';
// The closed attribution of the strict page comparison. One ledger per kept run, built from its receipt bytes and never cached on the run:
// every observed event gets exactly one disposition - compared with the other run, authorised one by one as an operation of the page-create
// record, rejected, or the observer's own - and then the parent is compared with the candidate in order, field by field.
//
// The ordered trace marks an event `record` when any stack frame merely ENDS like a record module's path (create-ordered-comparison.js
// RECORD_MODULES), so a module of that name loaded from anywhere would be believed. Nothing here trusts that mark. An event is the record's
// only when its stack (strict-page-boot.js frames, innermost first) holds a frame of the plugin tree's own page-create-record.js or
// create-intent-store.js AND its innermost plugin frame is one of the record's modules. Everything else - even under a record frame, such
// as the page create the record wraps - is ordinary work and is compared as it is.
//
// Each sequence entry is one of (strict-page-boot.js, strict-page-boundaries.js):
//   ["t", "<trace line>", [[file, fn, line, async], ...], runtimeFrame|null]   a line of the preload's trace: [seq, thread, kind, ...facts, "record"?]
//   ["c", ordinal, class, op, target, fd, extra, outcome]                       a file-system call captured beneath the preload
//   ["o", kind, ...facts]                                                        the observer's own
// A boundary entry is ["o", "b", site, what, member, ...]: for a call [receiver, arity, [args]], for a get [receiver], for a return [value],
// for a resolve [promise, value], for a callback [function, arity, [args]]; each value is a shape such as ["o", <id>, "Object", [[key, "v",
// shape, 1]]]. Launch facts carry a call id ("<thread>:<n>") that binds the observer's launch to what the preload passed on and what came back:
//   ["o","launch","0:4","spawnSync","C:/Windows/System32/whoami.exe",["/user",...],[[option, shape]...],[frames]]
//   ["o","beneath","spawnSync","0:4"]   ["o","launched","0:4","spawnSync","returned",0,null,null,"S-1-..."]
//
// Every protection is a rule of helpers/strict-page-rules.js: `P.on(id)` is asked before its predicate runs, so an omitted rule is never
// evaluated at all.
const fs = require('node:fs');
const path = require('node:path');
const platform = require('./strict-page-platform.js');
const fsl = require('./strict-page-fs-lifecycle.js');
const helper = require('./strict-page-helper.js');
const rules = require('./strict-page-rules.js');

const HOST = (n) => `<PLUGIN>/scripts/host/${n}.js`;
const GENUINE = new Set([HOST('page-create-record'), HOST('create-intent-store')]);
const RECORD_SET = new Set([...GENUINE, HOST('private-folder'), HOST('private-file-parts'), HOST('process-runner'), HOST('windows-access-helper')]);
// The modules only the record asks for: on a route that keeps no record, any request of one, or by one, is the record's.
const RECORD_ONLY = GENUINE;
// Shapes that carry an identity at index 1 (an object, function, array, promise, exotic value or buffer); a string's ["S", length, hash]
// carries none.
const SHAPE_TAGS = new Set(['o', 'f', 'a', 'p', 'x', 'B']);
// The observer's own notes: what it installed and what it was handed, never the product's work.
const OBSERVER_ONLY = new Set(['boot', 'install', 'installed', 'env-keys', 'perturbed']);
// Where a launch note carries its call id.
const CALL_AT = { launch: 0, launched: 0, thread: 0, ended: 0, pipe: 0, beneath: 1, inject: 2 };
const LAUNCH_KINDS = new Set(['launch', 'launched', 'beneath', 'inject', 'thread', 'ended', 'pipe', 'port']);

const genuineFrame = (frames) => Array.isArray(frames) && frames.some((f) => GENUINE.has(f[0]));
const innermostPlugin = (frames) => { const f = (frames || []).find((x) => String(x[0]).startsWith('<PLUGIN>/')); return f ? f[0] : null; };
const isRecordOp = (frames) => genuineFrame(frames) && RECORD_SET.has(innermostPlugin(frames));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function parse(entry, i) {
  if (entry[0] === 't') {
    const line = JSON.parse(entry[1]);
    const marked = line[line.length - 1] === 'record';
    const facts = line.slice(3, marked ? -1 : undefined);
    return { src: 't', i, seq: line[0], thread: line[1], kind: line[2], ev: [line[2], ...facts], marked, frames: entry[2], rt: entry[3] || null, key: ['t', line[1], line[2], ...facts] };
  }
  if (entry[0] === 'c') {
    const [, ord, cls, op, target, fd, extra, outcome] = entry;
    return { src: 'c', i, kind: 'capture', c: { ord, cls, op, target, fd, extra, outcome }, key: ['c', cls, op] };
  }
  const kind = entry[1];
  let facts = entry.slice(2);
  let frames = null;
  if (kind === 'launch') { frames = facts[facts.length - 1]; facts = facts.slice(0, -1); }
  const call = CALL_AT[kind] === undefined ? null : facts[CALL_AT[kind]];
  return { src: 'o', i, kind, ev: [kind, ...facts], facts, frames, call, key: ['o', kind, ...facts] };
}

const isShape = (v) => Array.isArray(v) && SHAPE_TAGS.has(v[0]) && typeof v[1] === 'number';
function mapIds(value, fn) {
  if (!Array.isArray(value)) return value;
  const out = value.map((v) => mapIds(v, fn));
  if (isShape(value)) out[1] = fn(value[1]);
  return out;
}
const stripIds = (value) => mapIds(value, () => 0);
const boundary = (x) => x && x.src === 'o' && x.kind === 'b';
const members = (shape) => (shape && shape[0] === 'o' && Array.isArray(shape[3]) ? shape[3] : null);
const member = (shape, name) => (members(shape) || []).find((k) => k[0] === name);
const withFacts = (e, facts) => ({ ...e, facts, ev: [e.kind, ...facts], key: ['o', e.kind, ...facts] });

// The flags the eligible upload hands the backend port, as the observer shapes them. The script entry hands every flag of its command
// line in order (`--add-to-sitemap` is a switch: true); the dispatcher hands the five it parsed, e.g.
//   { env: 'https://contoso.crm.dynamics.com', 'app-id': '2222…', 'add-to-sitemap': true, 'page-id': undefined, 'turn-id': undefined }
function expectedFlags(sc) {
  const argv = sc.argv;
  const value = (name) => { const v = platform.flag(argv, name); return v === undefined ? ['u'] : v === true ? ['b', true] : ['s', v]; };
  if (!sc.key.startsWith('script:')) return ['env', 'app-id', 'add-to-sitemap', 'page-id', 'turn-id'].map((n) => [n, value(n)]);
  return argv.filter((a) => a.startsWith('--')).map((a) => [a.slice(2), value(a.slice(2))]);
}

/** What scenario `sc`'s record must be, from its command line and the code file the run was given (in the run's kept work folder). */
function recordOf(sc, run) {
  const given = platform.flag(sc.argv, 'code-file');
  const code = typeof given === 'string' && run && run.dir ? path.join(run.dir, 'snapshot', 'work', given) : null;
  return platform.expectedRecord(sc, code && fs.existsSync(code) ? fs.readFileSync(code) : null);
}

const proofOf = (run, name, thread) => new Map(((run.proof && run.proof[name] && run.proof[name][thread]) || []).map((p) => [p[0], p]));

// The record's watched view of the backend (page-create-record.js watchedBackend) must hand each lookup, call and answer to the backend
// unchanged: a lookup is followed by the backend's own, a call by the backend's with the same receiver and arguments, and its answer is the
// backend's (a promise of the view's own resolves with exactly the backend's value). The view's own identities become the backend's only
// after this has held.
function forwarding(P, parsed, i, e, subst, views) {
  const [, what, key] = e.facts;
  const nextB = parsed.slice(i + 1).find(boundary);
  const prevB = [...parsed.slice(0, i)].reverse().find(boundary);
  const isB = (x, w) => boundary(x) && x.facts[0] === 'backend' && x.facts[1] === w && x.facts[2] === key;
  if (key === 'watchedBackend') {
    if (what === 'call') return !P.on('fwd.answer') || (e.facts[4] === 1 && members(e.facts[5][0])) ? null : 'fwd.answer';
    const call = prevB && prevB.facts[0] === 'record' && prevB.facts[1] === 'call' && prevB.facts[2] === 'watchedBackend' ? prevB : null;
    const given = call && call.facts[5][0];
    const view = e.facts[3];
    if (what !== 'return' || !given || !view || view[0] !== 'o') return P.on('fwd.answer') ? 'fwd.answer' : null;
    // The view is the backend's own object under another identity (Object.create of it): it stands for the backend wherever it goes.
    if (view[1] !== given[1]) { subst.set(view[1], given[1]); views.set(given[1], given); }
    return null;
  }
  if (what === 'get') return !P.on('fwd.lookup') || (isB(nextB, 'get') && same(nextB.facts[3], e.facts[3])) ? null : 'fwd.lookup';
  if (what === 'call') return !P.on('fwd.call') || (isB(nextB, 'call') && same(nextB.facts.slice(3), e.facts.slice(3))) ? null : 'fwd.call';
  if (!P.on('fwd.answer')) {
    if (what === 'return' && isB(prevB, 'return') && e.facts[3][0] === 'p' && prevB.facts[3][0] === 'p') subst.set(e.facts[3][1], prevB.facts[3][1]);
    return null;
  }
  if (what === 'return') {
    if (!isB(prevB, 'return')) return 'fwd.answer';
    if (e.facts[3][0] === 'p' && prevB.facts[3][0] === 'p') { subst.set(e.facts[3][1], prevB.facts[3][1]); return null; }
    return same(e.facts[3], prevB.facts[3]) ? null : 'fwd.answer';
  }
  if (what === 'resolve' || what === 'reject') {
    const own = e.facts[3][1];
    const theirs = subst.has(own) ? subst.get(own) : own;
    const backend = [...parsed.slice(0, i)].reverse().find((x) => isB(x, what) && x.facts[3][1] === theirs);
    return backend && same(backend.facts[4], e.facts[4]) ? null : 'fwd.answer';
  }
  return 'fwd.answer';
}

// The eligible create's argument as the record hands it to the backend: the port's own enumerable keys, in their order, each the same
// value, with the record's beforeSend appended once - or, where the port's argument already had one, in its place. Answers the record's
// beforeSend member, or null when the order rule refuses the argument.
function createArgument(P, portArg, backendArg) {
  const given = members(portArg);
  const mine = members(backendArg);
  if (!given || !mine) return null;
  const isOwn = (m) => m && m[0] === 'beforeSend' && m[1] === 'v' && m[2][0] === 'f' && m[2][2] === 'beforeSend' && m[2][3] === 2;
  if (!P.on('fwd.order')) return mine.find(isOwn) || null;
  const at = given.findIndex((m) => m[0] === 'beforeSend');
  if (at < 0) return mine.length === given.length + 1 && given.every((m, k) => same(m, mine[k])) && isOwn(mine[given.length]) ? mine[given.length] : null;
  return mine.length === given.length && given.every((m, k) => (k === at ? isOwn(mine[k]) : same(m, mine[k]))) ? mine[at] : null;
}

// Which events are the record's: its own frames; a launch note by the call id of a record launch; a port note while a record helper lives.
function markRecord(parsed) {
  const launches = new Map();
  let helpers = 0;
  for (const e of parsed) {
    if (e.src === 't') e.rec = isRecordOp(e.frames);
    else if (e.src === 'o' && e.kind === 'launch') { e.rec = isRecordOp(e.frames); launches.set(e.call, e); if (e.rec && e.facts[1] === 'Worker') helpers += 1; }
    else if (e.src === 'o' && e.call !== null) {
      const l = launches.get(e.call);
      e.rec = Boolean(l && l.rec);
      if (e.rec && e.kind === 'ended' && l.facts[1] === 'Worker') helpers -= 1;
    } else if (e.src === 'o' && e.kind === 'port') e.rec = helpers > 0;
  }
  return parsed;
}

/**
 * The ledger of one kept run: { seqs: { "<process>/<thread>": [compared event] }, rejections, callbacks: [[pageId, sent]], removed: { loads,
 * edges } (to pin the parent's moved first loads one for one), pins, recordThreads, counts: { record, compared } }.
 * `opts`: { P (strict-page-rules.js plan), side, eligible }. The record's named Windows fallback is expected only of a run its runner named
 * so, under a root outside ASCII (strict-page-runner.js runKept `fallback`); it is never inferred from what the run did.
 */
function ledger(sc, run, { P, side, eligible }) {
  const fallback = Boolean(run.result && run.result.fallback === true && /[^\x00-\x7f]/.test(String(run.result.root || '')));
  const out = { seqs: {}, rejections: [], callbacks: [], removed: { loads: new Map(), edges: new Map() }, pins: [], recordThreads: new Set(), counts: { record: 0, compared: 0 } };
  const R = (id, where, e, why) => out.rejections.push(P.reject(id, { event: e ? JSON.stringify(e.key) : null, side, why, where }));
  const bump = (map, k) => map.set(k, (map.get(k) || 0) + 1);
  const record = recordOf(sc, run);
  const names = Object.keys(run.observe || {}).sort();
  // A process or thread the record started (its PowerShell helper's Worker; a process injected from a record launch) is the record's whole.
  const recordLaunches = new Set();
  for (const name of names) {
    for (const [thread, seq] of Object.entries(run.observe[name])) {
      for (const entry of seq || []) {
        if (entry[0] !== 'o') continue;
        const e = parse(entry, 0);
        if (e.kind === 'launch' && isRecordOp(e.frames)) recordLaunches.add(`${name}|${e.call}`);
        if (e.kind === 'thread' && recordLaunches.has(`${name}|${e.call}`)) out.recordThreads.add(`${name}/${e.facts[1]}`);
        if (e.kind === 'inject' && recordLaunches.has(`${name}|${e.call}`)) out.recordThreads.add(`${e.facts[1]}/*`);
      }
      void thread;
    }
  }
  const parsedAll = {};
  const sids = {};
  const envKeysOf = {};
  const recordWhere = (name, thread) => out.recordThreads.has(`${name}/${thread}`) || out.recordThreads.has(`${name}/*`);

  for (const name of names) {
    for (const [thread, seq] of Object.entries(run.observe[name])) {
      const where = `${name}/${thread}`;
      const parsed = (seq || []).map(parse);
      (parsedAll[name] = parsedAll[name] || {})[thread] = parsed;
      if (recordWhere(name, thread)) {
        if (!eligible && P.on('op.route')) R('op.route', where, parsed[0] || null, 'a thread or process of the record on a route that keeps no record');
        out.counts.record += parsed.length;
        continue;
      }
      const boot = parsed.find((e) => e.src === 'o' && e.kind === 'boot');
      const major = boot ? Number((/^v(\d+)/.exec(boot.facts[0]) || [])[1]) : null;
      const envKeys = parsed.find((e) => e.src === 'o' && e.kind === 'env-keys');
      for (const p of fsl.bind(parsed, proofOf(run, name, thread))) if (P.on('run.capture')) R('run.capture', where, p.e, p.why);

      markRecord(parsed);

      const kept = [];
      const fds = new Map();
      let opens = 0;
      const subst = new Map();
      const swap = (id) => (subst.has(id) ? subst.get(id) : id);
      const views = new Map();
      const unview = (v) => (Array.isArray(v) ? (v[0] === 'o' && v[2] === '?' && v.length === 3 && views.has(v[1]) ? views.get(v[1]) : v.map(unview)) : v);
      const acl = { sid: null, record, fallback };
      let warnId = null;
      let portCreateArg = null;
      let beforeSendId = null;
      const lastBackendReturn = {};
      // Launch call ids count every launch of the thread, the record's too: compared launches are numbered again among themselves.
      const calls = new Map();
      const renumber = (x) => {
        if (x.src !== 'o' || x.call === null || x.call === undefined) return x;
        if (x.kind === 'launch' && !calls.has(x.call)) calls.set(x.call, `n${calls.size + 1}`);
        const facts = [...x.facts];
        facts[CALL_AT[x.kind]] = calls.get(x.call) || 'unbound';
        return withFacts(x, facts);
      };
      for (let i = 0; i < parsed.length; i += 1) {
        let e = parsed[i];
        if (e.src === 'o' && OBSERVER_ONLY.has(e.kind)) continue;
        if (e.src === 'c') continue;
        if (subst.size && e.src === 'o') e = withFacts(e, unview(mapIds(e.facts, swap)));
        // On a route that keeps no record nothing may be the record's: an event marked as its, or made from one of its modules, is
        // refused for the route before the question of where it came from is asked, and is still compared.
        if (!eligible && (e.marked || e.rec || genuineFrame(e.frames)) && !(e.src === 't' && e.kind === 'load')) {
          if (P.on('op.route')) R('op.route', where, e, 'an event of the record on a route that keeps no record');
          kept.push(e);
          continue;
        }
        // Loads and module requests: the record's own edges only, each counted so the parent's first loads it moved are pinned one for one.
        if (e.src === 't' && e.kind === 'load') {
          const [file, parent] = e.ev.slice(1);
          if (platform.edgeAllowed(parent, file)) {
            if (!eligible) { if (P.on('op.route')) R('op.route', where, e, 'a record module loaded on a route that keeps no record'); kept.push(e); continue; }
            bump(out.removed.loads, `${where}|${file}`); out.pins.push(['load', where, file, parent]); out.counts.record += 1; continue;
          }
          if (e.marked && P.on('op.origin')) R('op.origin', where, e, 'a load marked as the record\'s that is not an edge of this tree\'s record modules');
          kept.push(e); continue;
        }
        if (e.src === 'o' && e.kind === 'edge') {
          const [parent, file] = e.facts;
          if (!eligible && (RECORD_ONLY.has(parent) || RECORD_ONLY.has(file))) { if (P.on('op.route')) R('op.route', where, e, 'a record module requested on a route that keeps no record'); kept.push(e); continue; }
          if (eligible && platform.edgeAllowed(parent, file)) { bump(out.removed.edges, `${where}|${parent}>${file}`); out.pins.push(['edge', where, parent, file]); out.counts.record += 1; continue; }
          kept.push(e); continue;
        }
        if (e.src === 't' && e.marked && !genuineFrame(e.frames)) {
          if (P.on('op.origin')) R('op.origin', where, e, 'an event marked as the record\'s with no frame of this tree\'s record modules');
          kept.push(e); continue;
        }
        // The record's own operations: authorised one by one by the closed platform list (descriptors and environment as sequences below),
        // never compared.
        if (e.rec) {
          out.counts.record += 1;
          let why = null;
          if (e.src === 't' && (e.kind === 'env' || e.kind === 'process')) why = null;
          // The helper's own waits read the clock (windows-access-helper.js start / next / end), on the named fallback only.
          else if (e.src === 't' && e.kind === 'clock' && fallback && e.ev[1] === 'Date.now' && helper.fromAsker(e.frames, ['start', 'next', 'end'])) why = null;
          else if (e.src === 't' && e.kind === 'fs') why = platform.pathRule(e, { P, record });
          else if (e.src === 't' && e.kind === 'spawn') why = platform.spawnRule(e, acl, P);
          else if (e.src === 't' && e.kind === 'worker') why = null;
          else if (e.src === 'o' && e.kind === 'launch') {
            const k = parsed.findIndex((x, j) => j > i && x.src === 'o' && x.kind === 'launched' && x.call === e.call);
            why = platform.launchRule(e, k > 0 ? parsed[k].ev : null, acl, P);
          } else if (e.src === 'o' && (LAUNCH_KINDS.has(e.kind))) why = null;
          else if (P.on('op.forbidden')) why = 'op.forbidden';
          if (why) R(why, where, e, `a record operation no rule allows (${e.kind})`);
          continue;
        }
        if (e.src === 't' && e.kind === 'fs' && e.call && e.call.fd !== null) {
          // An ordinary descriptor use: which of this thread's ordinary opens it is (the record's opens are not counted), compared as such.
          kept.push(e);
          const c = e.call;
          kept.push({ src: 'c', kind: 'identity', i: e.i, key: ['c', thread, c.op, fds.has(c.fd) ? fds.get(c.fd) : null] });
          if (c.op === 'closeSync' && c.outcome === 'ok') fds.delete(c.fd);
          continue;
        }
        if (e.src === 't' && e.kind === 'fs' && e.call && e.call.op === 'openSync' && e.call.outcome === 'ok') fds.set(e.call.extra[2], (opens += 1));
        if (boundary(e)) {
          const [site, what, key] = e.facts;
          if (site === 'sdk' && what === 'call' && key === 'makeGenpageSdk') {
            const w = member(e.facts[5][1], 'warn');
            warnId = w && w[1] === 'v' && w[2][0] === 'f' ? w[2][1] : null;
          }
          if (site === 'record') {
            if (!eligible) { if (P.on('op.route')) R('op.route', where, e, 'the record\'s view of the backend on a route that keeps no record'); kept.push(e); continue; }
            const why = forwarding(P, parsed, i, e, subst, views);
            if (why) { R(why, where, e, 'the record\'s view of the backend does not hand on what it was asked'); kept.push(e); continue; }
            out.counts.record += 1;
            continue;
          }
          if (eligible && site === 'upload' && what === 'call' && key === 'backendPort' && e.facts[4] === 4) {
            // The eligible upload hands the port its flags, the record's loader and its own warning callback - the one it gave the sdk.
            const [, flags, loader, warn] = e.facts[5];
            const fm = members(flags) || [];
            const want = expectedFlags(sc);
            const named = fm.length === want.length && want.every(([n, v], k) => fm[k][0] === n && fm[k][1] === 'v' && fm[k][2][0] === v[0]);
            const shaped = loader && loader[0] === 'f' && loader[3] === 0 && warn && warn[0] === 'f' && warn[2] === 'warn' && warnId !== null;
            let why = null;
            if (P.on('fwd.flags') && !(named && shaped)) why = ['fwd.flags', 'the eligible port is not handed exactly its flags, the record\'s loader and the upload\'s own warning callback'];
            else if (P.on('fwd.identity') && named && !want.every(([, v], k) => same(fm[k][2], v))) why = ['fwd.identity', 'the port is handed other values than the command line gave'];
            else if (P.on('fwd.alias') && warn && warn[1] !== warnId) why = ['fwd.alias', 'the port is handed another warning callback than the one the sdk was given'];
            if (why) { R(why[0], where, e, why[1]); kept.push(e); continue; }
            kept.push(withFacts(e, [site, what, key, e.facts[3], 1, [e.facts[5][0]]]));
            continue;
          }
          if (site === 'port' && what === 'call' && key === 'create') portCreateArg = e.facts[5][0];
          if (eligible && site === 'backend' && what === 'call' && key === 'create' && portCreateArg) {
            const bs = createArgument(P, portCreateArg, e.facts[5][0]);
            if (!bs) { R('fwd.order', where, e, 'the backend\'s create is not handed the port\'s argument, in its order, with the record\'s beforeSend'); kept.push(e); continue; }
            beforeSendId = bs[2][1];
            kept.push(withFacts(e, [site, what, key, e.facts[3], e.facts[4], [portCreateArg, ...e.facts[5].slice(1)]]));
            continue;
          }
          if (eligible && site === 'backend' && (what === 'callback' || what === 'callback-throw') && key === 'beforeSend' && beforeSendId !== null) {
            if (P.on('fwd.callback')) {
              const mine = e.facts[3] && e.facts[3][1] === beforeSendId;
              const args = what !== 'callback' || (e.facts[4] === 2 && e.facts[5].length === 2 && e.facts[5][0][0] === 's' && e.facts[5][1][0] === 'o');
              // The create calls the record's beforeSend with exactly the page's id and what it sends; anything more is not the record's call.
              if (!(mine && args)) { R('fwd.callback', where, e, 'the record\'s beforeSend is not called with exactly the page id and what is sent'); kept.push(e); continue; }
            }
            if (what === 'callback') out.callbacks.push([e.facts[5][0], e.facts[5][1]]);
            out.counts.record += 1;
            continue;
          }
          if (eligible && beforeSendId !== null && site === 'backend' && key === 'callback:beforeSend') { out.counts.record += 1; continue; }
          if (site === 'backend' && what === 'return') lastBackendReturn[key] = e.facts[3];
          if (eligible && beforeSendId !== null && site === 'port' && what === 'return' && key === 'create') {
            const b = lastBackendReturn.create;
            const own = e.facts[3];
            if (b && own[0] === 'p' && b[0] === 'p' && b[1] !== own[1]) {
              // The record's create answers with its own promise around the backend's: the same answer, held when the backend's resolves.
              subst.set(own[1], b[1]);
              e = withFacts(e, mapIds(e.facts, swap));
            }
          }
        }
        kept.push(renumber(e));
      }
      if (acl.sid) sids[name] = acl.sid;
      if (envKeys) envKeysOf[name] = envKeys.facts[0];
      if (eligible) {
        if (fallback) for (const r of helper.envCopy(parsed, { P, side, where, keys: envKeys ? envKeys.facts[0] : [] })) out.rejections.push(r);
        for (const r of platform.envAuthorize(parsed, { P, side, where, major, keys: envKeys ? envKeys.facts[0] : [] })) out.rejections.push(r);
        const pageId = out.callbacks.length && out.callbacks[0][0][0] === 's' ? out.callbacks[0][0][1] : null;
        const expected = pageId ? Buffer.from(record.text(pageId.toLowerCase()), 'utf8') : null;
        const ctx = { P, side, where, record, expected, platform: process.platform === 'win32' ? 'win32' : 'posix', folder: platform.DIRS.folder, uid: process.getuid ? process.getuid() : null, isAcl: (x) => platform.aclOf(x, record) || (fallback ? helper.aclOfPost(x, helper.literals(run, record)) : null) };
        for (const r of fsl.lifecycle(parsed, ctx)) out.rejections.push(r);
      }
      out.counts.compared += kept.length;
      out.seqs[where] = kept;
    }
  }
  if (fallback && eligible) {
    for (const [name, threads] of Object.entries(parsedAll)) {
      for (const r of helper.judge({ [name]: threads }, { P, side, record, run, sid: sids[name] || null, envKeys: envKeysOf })) out.rejections.push(r);
    }
  }
  return out;
}

// Takes out of the parent's sequences, one for one and per process/thread, the first loads and module requests the candidate's record
// made first: each is then the same module's first load in both runs, only earlier in one.
function pinMoved(seqs, removed) {
  const loads = new Map(removed.loads);
  const edges = new Map(removed.edges);
  const take = (map, k) => { const n = map.get(k) || 0; if (!n) return false; map.set(k, n - 1); return true; };
  const outSeqs = {};
  for (const [where, seq] of Object.entries(seqs)) {
    outSeqs[where] = seq.filter((e) => {
      if (e.src === 't' && e.kind === 'load') return !take(loads, `${where}|${e.ev[1]}`);
      if (e.src === 'o' && e.kind === 'edge') return !take(edges, `${where}|${e.facts[0]}>${e.facts[1]}`);
      return true;
    });
  }
  return outSeqs;
}

const TRACE_RULES = {
  load: 'cmp.load', env: 'cmp.env', process: 'cmp.env', spawn: 'cmp.launch', worker: 'cmp.launch', dispatch: 'cmp.dispatch', answer: 'cmp.dispatch',
  lost: 'cmp.terminal', kill: 'cmp.terminal', sigint: 'cmp.terminal', end: 'cmp.terminal', exit: 'cmp.terminal', draw: 'cmp.draw', clock: 'cmp.draw',
  timer: 'cmp.timer', fs: 'cmp.file', stdin: 'cmp.stream',
};
/** The comparator of an event's kind (a boundary event is compared field by field instead). */
function kindRule(e) {
  if (e.src === 't') return TRACE_RULES[e.kind] || 'cmp.other';
  if (e.src === 'c') return 'cmp.identity';
  if (e.kind === 'edge') return 'cmp.load';
  if (LAUNCH_KINDS.has(e.kind)) return 'cmp.launch';
  if (e.kind === 'probe') return 'cmp.stage';
  if (e.kind === 'svc') return e.facts[0] === 'state' ? 'cmp.effects' : 'cmp.service';
  return 'cmp.other';
}

// Identities renumbered by first appearance, so two runs that made the same objects in the same order agree whatever else either made.
function relabel(entries) {
  const seen = new Map();
  const id = (n) => { if (!seen.has(n)) seen.set(n, seen.size + 1); return seen.get(n); };
  return entries.map((e) => (e.src === 'o' ? { ...e, key: mapIds(e.key, id), facts: mapIds(e.facts, id) } : e));
}

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// A boundary event's fields, each with its own comparator, in the order they are compared.
function boundaryFields(e) {
  const [site, what, key] = e.facts;
  const hasReceiver = what === 'call' || what === 'get';
  const rest = e.facts.slice(hasReceiver ? 4 : 3);
  if (what === 'callback' || what === 'callback-throw') return [['cmp.callback', [site, what, key, ...stripIds(rest)]], ['cmp.alias', e.facts]];
  return [
    [what === 'get' || what === 'keys' ? 'cmp.lookup' : 'cmp.shape', [site, what, key]],
    ['cmp.receiver', hasReceiver ? stripIds(e.facts[3]) : null],
    ['cmp.shape', stripIds(rest)],
    ['cmp.alias', e.facts],
  ];
}

/** The first difference of two aligned events, as a rule id, or null when every compared field agrees (an omitted field is not looked at). */
function differ(P, b, h) {
  if (b && h && boundary(b) && boundary(h)) {
    const fb = boundaryFields(b);
    const fh = boundaryFields(h);
    if (fb.length !== fh.length) return P.on('cmp.shape') ? 'cmp.shape' : null;
    // Two calls that differ only in a GUID they carry (an id on the command line, handed on) differ in identity, not in shape.
    if (!same(b.facts, h.facts) && JSON.stringify(b.facts).replace(GUID, 'G') === JSON.stringify(h.facts).replace(GUID, 'G') && P.on('cmp.identity')) return 'cmp.identity';
    for (let k = 0; k < fb.length; k += 1) if (!same(fb[k][1], fh[k][1]) && P.on(fh[k][0])) return fh[k][0];
    return null;
  }
  if (b && h && same(b.key, h.key)) return null;
  if (b && h && b.src === h.src && P.on('cmp.identity') && JSON.stringify(b.key).replace(GUID, 'G') === JSON.stringify(h.key).replace(GUID, 'G')) return 'cmp.identity';
  return kindRule(h || b);
}

const firstByte = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i += 1; return i; };

/**
 * The parent `base` against the candidate `head`, or, for a control (`sameTree`), the unchanged run against the changed one of one tree.
 * Answers null when they agree, otherwise the first difference as a rejection of its comparator.
 */
function compare(sc, base, head, { P, eligible, sameTree = false }) {
  const lb = ledger(sc, base, { P, side: sameTree ? 'plain' : 'parent', eligible: sameTree ? eligible : false });
  const lh = ledger(sc, head, { P, side: sameTree ? 'changed' : 'candidate', eligible });
  const bs = sameTree ? lb.seqs : pinMoved(lb.seqs, lh.removed);
  const wheres = [...new Set([...Object.keys(bs), ...Object.keys(lh.seqs)])].sort();
  // An omitted comparator drops its kind from BOTH sides before anything is compared, so nothing of that kind is looked at.
  const on = new Map();
  const kept = (seq) => seq.filter((e) => {
    if (boundary(e)) return true;
    const rule = kindRule(e);
    if (!on.has(rule)) on.set(rule, P.on(rule));
    return on.get(rule);
  });
  for (const where of wheres) {
    const b = bs[where];
    const h = lh.seqs[where];
    if (!b || !h) {
      if (P.on('cmp.threads')) return P.reject('cmp.threads', { event: where, side: b ? 'candidate' : 'parent', why: `${b ? 'the candidate' : 'the parent'} has no sequence for ${where}`, where });
      continue;
    }
    const rb = relabel(kept(b));
    const rh = relabel(kept(h));
    for (let i = 0; i < Math.max(rb.length, rh.length); i += 1) {
      const rule = differ(P, rb[i], rh[i]);
      if (!rule) continue;
      return P.reject(rule, {
        event: rh[i] ? JSON.stringify(rh[i].key) : '(nothing)', side: sameTree ? 'changed' : 'candidate', where, index: i,
        why: `parent ${rb[i] ? JSON.stringify(rb[i].key).slice(0, 600) : '(nothing)'}`, headFrames: rh[i] && rh[i].frames ? rh[i].frames.slice(0, 6) : null,
      });
    }
  }
  // The rest of what a run did, as the comparison writes it (every machine path as its token).
  const rb = base.result;
  const rh = head.result;
  const side = sameTree ? 'changed' : 'candidate';
  for (const stream of ['stdout', 'stderr']) {
    if (rb[stream] !== rh[stream] && P.on('cmp.stream')) return P.reject('cmp.stream', { event: stream, side, why: `first different byte at ${firstByte(rb[stream], rh[stream])}` });
  }
  if (!same(rb.exit, rh.exit) && P.on('cmp.exit')) return P.reject('cmp.exit', { event: JSON.stringify(rh.exit), side, why: `parent ${JSON.stringify(rb.exit)}` });
  if (!same(rb.service, rh.service) && P.on('cmp.service')) return P.reject('cmp.service', { event: 'service', side, why: 'the service ended in another state' });
  const key = recordOf(sc, head).key;
  const allowed = (f) => eligible && !sameTree && (f === 'config/model-apps/' || f === 'config/model-apps/page-create/' || f.startsWith(`config/model-apps/page-create/${key}.json `));
  const hf = rh.files.filter((f) => !allowed(f));
  if (!same(rb.files, hf) && P.on('cmp.snapshot')) {
    const extra = hf.filter((f) => !rb.files.includes(f));
    const missing = rb.files.filter((f) => !hf.includes(f));
    return P.reject('cmp.snapshot', { event: JSON.stringify(extra.length ? extra : missing), side, why: `${extra.length} more, ${missing.length} fewer` });
  }
  return null;
}

/**
 * What the descriptor and environment rules of one thread are given, from a kept run, for a focused check of one rule with otherwise valid
 * inputs: the thread's events parsed, bound to their proof and marked as the record's or not, and the context the ledger hands those rules.
 */
function recordInputs(sc, run, { name = 'main', thread = '0', P } = {}) {
  const parsed = markRecord((run.observe[name][thread] || []).map(parse));
  const problems = fsl.bind(parsed, proofOf(run, name, thread));
  const l = ledger(sc, run, { P: rules.plan(), side: 'changed', eligible: true });
  const record = recordOf(sc, run);
  const pageId = l.callbacks.length && l.callbacks[0][0][0] === 's' ? l.callbacks[0][0][1] : null;
  const boot = parsed.find((e) => e.src === 'o' && e.kind === 'boot');
  const envKeys = parsed.find((e) => e.src === 'o' && e.kind === 'env-keys');
  return {
    parsed, problems, keys: envKeys ? envKeys.facts[0] : [], major: boot ? Number((/^v(\d+)/.exec(boot.facts[0]) || [])[1]) : null,
    ctx: { P, side: 'changed', where: `${name}/${thread}`, record, expected: pageId ? Buffer.from(record.text(pageId.toLowerCase()), 'utf8') : null, platform: process.platform === 'win32' ? 'win32' : 'posix', folder: platform.DIRS.folder, uid: process.getuid ? process.getuid() : null, isAcl: (x) => platform.aclOf(x, record) },
  };
}

/** The record's operations of one run, each against its rule; on a route that keeps no record, any one of them is refused. */
function validate(sc, run, { P, eligible, side }) {
  return ledger(sc, run, { P, side, eligible }).rejections;
}

module.exports = {
  ledger, validate, compare, recordInputs, markRecord, parse, relabel, recordOf, isRecordOp, genuineFrame, kindRule, createArgument, expectedFlags, GENUINE, RECORD_SET, OBSERVER_ONLY,
};
