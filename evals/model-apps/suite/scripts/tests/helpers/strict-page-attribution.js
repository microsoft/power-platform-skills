'use strict';
// The closed attribution of the strict page comparison: which observed events belong to the page-create record, whether each is one the
// record may cause, and then the parent against the candidate, event by event in order, once the record's events are taken out.
//
// The ordered trace marks an event `record` when any stack frame merely ENDS like a record module's path (create-ordered-comparison.js
// RECORD_MODULES), so a module of that name loaded from anywhere would be believed. Nothing here trusts that mark. An event is the record's
// only when its stack (strict-page-boot.js frames, innermost first) holds a frame of the plugin tree's own page-create-record.js or
// create-intent-store.js AND its innermost plugin frame is one of the record's modules. Everything else - even under a record frame, such
// as the page create the record wraps - is an ordinary event and is compared as it is.
//
// Each sequence entry is one of (strict-page-boot.js):
//   ["t", "<trace line>", [[file, fn, line, async], ...]]    a line of the preload's trace: [seq, thread, kind, ...facts, "record"?]
//   ["o", kind, ...facts]                                     the observer's own (strict-page-boundaries.js lists the kinds)
// and an entry's comparison key drops the sequence number, the ordered trace's mark and the frames: ["t", thread, kind, ...facts], ["o", ...].
// A boundary entry is ["o", "b", site, what, member, ...]: for a call [receiver, arity, [args]], for a return [value], for a resolve
// [promise, value], for a callback [function, arity, [args]]; each value is a shape such as ["o", <id>, "Object", [[key, "v", shape, 1]]].
const fs = require('node:fs');
const path = require('node:path');
const platform = require('./strict-page-platform.js');

const HOST = (n) => `<PLUGIN>/scripts/host/${n}.js`;
const GENUINE = new Set([HOST('page-create-record'), HOST('create-intent-store')]);
const RECORD_SET = new Set([...GENUINE, HOST('private-folder'), HOST('private-file-parts'), HOST('process-runner'), HOST('windows-access-helper')]);
// The modules only the record asks for: on a route that keeps no record, any request of one, or by one, is the record's.
const RECORD_ONLY = GENUINE;
// Shapes that carry an identity at index 1 (an object, function, array, promise, exotic value or buffer); a string's ["S", length, hash]
// carries none.
const SHAPE_TAGS = new Set(['o', 'f', 'a', 'p', 'x', 'B']);
const NOT_COMPARED = new Set(['boot', 'install', 'installed']);

const genuineFrame = (frames) => Array.isArray(frames) && frames.some((f) => GENUINE.has(f[0]));
const innermostPlugin = (frames) => { const f = (frames || []).find((x) => String(x[0]).startsWith('<PLUGIN>/')); return f ? f[0] : null; };
const isRecordOp = (frames) => genuineFrame(frames) && RECORD_SET.has(innermostPlugin(frames));

// The flags the eligible upload hands the backend port, as the observer shapes them. The script entry hands every flag of its command
// line in order (`--add-to-sitemap` is a switch: true); the dispatcher hands the five it parsed, e.g.
//   { env: 'https://contoso.crm.dynamics.com', 'app-id': '2222…', 'add-to-sitemap': true, 'page-id': undefined, 'turn-id': undefined }
function expectedFlags(sc) {
  const argv = sc.argv;
  const value = (name) => { const v = platform.flag(argv, name); return v === undefined ? ['u'] : v === true ? ['b', true] : ['s', v]; };
  if (!sc.key.startsWith('script:')) return ['env', 'app-id', 'add-to-sitemap', 'page-id', 'turn-id'].map((n) => [n, value(n)]);
  return argv.filter((a) => a.startsWith('--')).map((a) => [a.slice(2), value(a.slice(2))]);
}

function parse(entry) {
  if (entry[0] === 't') {
    const line = JSON.parse(entry[1]);
    const marked = line[line.length - 1] === 'record';
    const facts = line.slice(3, marked ? -1 : undefined);
    return { src: 't', seq: line[0], thread: line[1], kind: line[2], ev: [line[2], ...facts], marked, frames: entry[2], key: ['t', line[1], line[2], ...facts] };
  }
  const kind = entry[1];
  let facts = entry.slice(2);
  let frames = null;
  if (kind === 'launch') { frames = facts[facts.length - 1]; facts = facts.slice(0, -1); }
  return { src: 'o', kind, ev: [kind, ...facts], facts, frames, key: ['o', kind, ...facts] };
}

const isShape = (v) => Array.isArray(v) && SHAPE_TAGS.has(v[0]) && typeof v[1] === 'number';
function mapIds(value, fn) {
  if (!Array.isArray(value)) return value;
  const out = value.map((v) => mapIds(v, fn));
  if (isShape(value)) out[1] = fn(value[1]);
  return out;
}
const stripIds = (value) => mapIds(value, () => 0);
// Identities renumbered by first appearance, so two runs that made the same objects in the same order agree whatever else either made.
function relabel(entries) {
  const seen = new Map();
  const id = (n) => { if (!seen.has(n)) seen.set(n, seen.size + 1); return seen.get(n); };
  return entries.map((e) => (e.src === 'o' ? { ...e, key: mapIds(e.key, id) } : e));
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const boundary = (x) => x && x.src === 'o' && x.kind === 'b';
const members = (shape) => (shape && shape[0] === 'o' && Array.isArray(shape[3]) ? shape[3] : null);
const member = (shape, name) => (members(shape) || []).find((k) => k[0] === name);

// The record's watched view of the backend (page-create-record.js watchedBackend) must hand each lookup, call and answer to the backend
// unchanged: a lookup is followed by the backend's own, a call by the backend's with the same receiver and arguments, and its answer is the
// backend's (a promise of the view's own resolves with exactly the backend's value). The view's own identities become the backend's.
function forwarding(parsed, i, e, subst, views) {
  const [, what, key] = e.facts;
  const nextB = parsed.slice(i + 1).find(boundary);
  const prevB = [...parsed.slice(0, i)].reverse().find(boundary);
  const isB = (x, w) => boundary(x) && x.facts[0] === 'backend' && x.facts[1] === w && x.facts[2] === key;
  if (key === 'watchedBackend') {
    if (what === 'call') return e.facts[4] === 1 && members(e.facts[5][0]) ? null : 'argument shape';
    if (what !== 'return') return 'argument shape';
    const call = prevB && prevB.facts[0] === 'record' && prevB.facts[1] === 'call' && prevB.facts[2] === 'watchedBackend' ? prevB : null;
    const given = call && call.facts[5][0];
    const view = e.facts[3];
    if (!given || !view || view[0] !== 'o') return 'argument shape';
    // The view is the backend's own object under another identity (Object.create of it): it stands for the backend wherever it goes.
    if (view[1] !== given[1]) { subst.set(view[1], given[1]); views.set(given[1], given); }
    return null;
  }
  if (what === 'get') return isB(nextB, 'get') && same(nextB.facts[3], e.facts[3]) ? null : 'port lookup';
  if (what === 'call') return isB(nextB, 'call') && same(nextB.facts.slice(3), e.facts.slice(3)) ? null : 'receiver';
  if (what === 'return') {
    if (!isB(prevB, 'return')) return 'argument shape';
    if (e.facts[3][0] === 'p' && prevB.facts[3][0] === 'p') { subst.set(e.facts[3][1], prevB.facts[3][1]); return null; }
    return same(e.facts[3], prevB.facts[3]) ? null : 'argument shape';
  }
  if (what === 'resolve' || what === 'reject') {
    const own = e.facts[3][1];
    const theirs = subst.has(own) ? subst.get(own) : own;
    const backend = [...parsed.slice(0, i)].reverse().find((x) => isB(x, what) && x.facts[3][1] === theirs);
    return backend && same(backend.facts[4], e.facts[4]) ? null : 'argument shape';
  }
  return 'argument shape';
}

/**
 * Splits each of a run's sequences into what is compared and what is the record's. Returns { seqs: { "<process>/<thread>": [entry] },
 * removed: { loads, edges } (counts, to pin the parent's moved first loads), rejections: [{ check, where, entry, why }], callbacks: [args],
 * pins: [...] }. `ctx`: { eligible, record (strict-page-platform.js expectedRecord) }.
 */
function project(run, ctx) {
  const out = { seqs: {}, removed: { loads: new Map(), edges: new Map() }, rejections: [], callbacks: [], pins: [] };
  const reject = (check, where, entry, why) => { out.rejections.push({ check, where, entry: entry ? JSON.stringify(entry.key).slice(0, 600) : null, why }); };
  const bump = (map, k) => map.set(k, (map.get(k) || 0) + 1);
  for (const [name, threads] of Object.entries(run.observe || {})) {
    for (const [thread, seq] of Object.entries(threads)) {
      const where = `${name}/${thread}`;
      const kept = [];
      const handles = { open: 0 };
      const acl = { sid: null, record: ctx.record };
      const subst = new Map();
      const swap = (id) => (subst.has(id) ? subst.get(id) : id);
      const views = new Map();
      const unview = (v) => (Array.isArray(v) ? (v[0] === 'o' && v[2] === '?' && v.length === 3 && views.has(v[1]) ? views.get(v[1]) : v.map(unview)) : v);
      let warnId = null;
      let portCreateArg = null;
      let beforeSendId = null;
      const lastBackendReturn = {};
      const parsed = (seq || []).map(parse);
      const consumed = new Set();
      for (let i = 0; i < parsed.length; i += 1) {
        if (consumed.has(i)) continue;
        let e = parsed[i];
        if (e.src === 'o' && NOT_COMPARED.has(e.kind)) continue;
        if (subst.size && e.src === 'o') e = { ...e, key: unview(mapIds(e.key, swap)), facts: unview(mapIds(e.facts, swap)) };
        // On a route that keeps no record nothing may be the record's: an event marked as its, or made from one of its modules, is
        // rejected for the route before the question of where it came from is asked.
        if (!ctx.eligible && (e.marked || genuineFrame(e.frames))) { reject('route forbidden', where, e, 'an event of the record on a route that keeps no record'); kept.push(e); continue; }
        // Loads and module requests: the record's own edges only, each counted so the parent's first loads it moved are pinned one for one.
        if (e.src === 't' && e.kind === 'load') {
          const [file, parent] = e.ev.slice(1);
          if (platform.edgeAllowed(parent, file)) {
            if (!ctx.eligible) { reject('route forbidden', where, e, 'a record module loaded on a route that keeps no record'); continue; }
            bump(out.removed.loads, file); out.pins.push(['load', file, parent]); continue;
          }
          if (e.marked) reject('resolved origin', where, e, 'a load marked as the record\'s that is not an edge of this tree\'s record modules');
          kept.push(e); continue;
        }
        if (e.src === 'o' && e.kind === 'edge') {
          const [parent, file] = e.facts;
          if (!ctx.eligible && (RECORD_ONLY.has(parent) || RECORD_ONLY.has(file))) { reject('route forbidden', where, e, 'a record module requested on a route that keeps no record'); continue; }
          if (ctx.eligible && platform.edgeAllowed(parent, file)) { bump(out.removed.edges, `${parent}>${file}`); out.pins.push(['edge', parent, file]); continue; }
          kept.push(e); continue;
        }
        if (e.src === 't' && e.marked && !genuineFrame(e.frames)) { reject('resolved origin', where, e, 'an event marked as the record\'s with no frame of this tree\'s record modules'); kept.push(e); continue; }
        // The record's own operations: authorised one by one by the closed platform list, never compared.
        if ((e.src === 't' || (e.src === 'o' && e.kind === 'launch')) && isRecordOp(e.frames)) {
          if (!ctx.eligible) { reject('route forbidden', where, e, 'a record operation on a route that keeps no record'); continue; }
          let why;
          if (e.src === 'o') {
            const k = parsed.findIndex((x, j) => j > i && x.src === 'o' && (x.kind === 'launched' || x.kind === 'launch'));
            const next = k > 0 && parsed[k].kind === 'launched' ? parsed[k] : null;
            why = platform.launchRule(e.ev, next ? next.ev : null, acl);
            if (next) consumed.add(k);
          } else if (e.kind === 'env') why = platform.envRule(e.ev, e.frames);
          else if (e.kind === 'fs') why = platform.fsRule(e.ev, { record: ctx.record, handles });
          else if (e.kind === 'spawn') why = platform.spawnRule(e.ev, acl);
          else why = 'forbidden effect';
          if (why) reject(why, where, e, `a record operation no rule allows (${e.kind})`);
          continue;
        }
        if (boundary(e)) {
          const [site, what, key] = e.facts;
          if (site === 'sdk' && what === 'call' && key === 'makeGenpageSdk') {
            const w = member(e.facts[5][1], 'warn');
            warnId = w && w[1] === 'v' && w[2][0] === 'f' ? w[2][1] : null;
          }
          if (site === 'record') {
            if (!ctx.eligible) { reject('route forbidden', where, e, 'the record\'s view of the backend on a route that keeps no record'); continue; }
            const why = forwarding(parsed, i, e, subst, views);
            if (why) { reject(why, where, e, 'the record\'s view of the backend does not hand on what it was asked'); kept.push(e); }
            continue;
          }
          if (ctx.eligible && site === 'upload' && what === 'call' && key === 'backendPort' && e.facts[4] === 4) {
            // The eligible upload hands the port its flags, the record's loader and its own warning callback - the one it gave the sdk.
            const [, flags, loader, warn] = e.facts[5];
            // The flags are exactly what the upload parsed, in its order (expectedFlags); an eligible run names no page and no turn.
            const fm = members(flags) || [];
            const want = expectedFlags(ctx.sc);
            const flagsExact = fm.length === want.length && want.every(([n, v], k) => fm[k][0] === n && fm[k][1] === 'v' && fm[k][2][0] === v[0]);
            // The right flags with another value (an app id one character off): the run is not of the scenario's fixed inputs.
            if (flagsExact && !want.every(([, v], k) => same(fm[k][2], v))) { reject('fixed identity', where, e, 'the port is handed other values than the command line gave'); kept.push(e); continue; }
            const shaped = flagsExact && loader && loader[0] === 'f' && loader[3] === 0
              && warn && warn[0] === 'f' && warn[2] === 'warn' && warnId !== null;
            // A function of the same name and length that is not the one the sdk was given: the same shape, another object.
            if (shaped && warn[1] !== warnId) { reject('alias', where, e, 'the port is handed another warning callback than the one the sdk was given'); kept.push(e); continue; }
            const ok = shaped;
            if (!ok) { reject('argument shape', where, e, 'the eligible port is not handed exactly its flags, the record\'s loader and the upload\'s own warning callback'); kept.push(e); continue; }
            kept.push({ ...e, key: ['o', 'b', site, what, key, e.facts[3], 1, [e.facts[5][0]]] });
            continue;
          }
          if (site === 'port' && what === 'call' && key === 'create') portCreateArg = e.facts[5][0];
          if (ctx.eligible && site === 'backend' && what === 'call' && key === 'create' && portCreateArg) {
            // The record's create hands the backend the port's own arguments with one member more: its beforeSend.
            const arg = e.facts[5][0];
            const given = members(portCreateArg) || [];
            const mine = members(arg);
            const extra = mine ? mine.filter((k) => !given.some((p) => same(p, k))) : null;
            const bs = mine && mine.length === given.length + 1 && extra.length === 1 ? extra[0] : null;
            if (!(bs && bs[0] === 'beforeSend' && bs[1] === 'v' && bs[2][0] === 'f' && bs[2][2] === 'beforeSend' && bs[2][3] === 2 && !member(portCreateArg, 'beforeSend'))) {
              if (arg && portCreateArg && arg[1] !== portCreateArg[1]) reject('alias', where, e, 'the backend\'s create is not handed the port\'s arguments plus the record\'s beforeSend');
              kept.push(e); continue;
            }
            beforeSendId = bs[2][1];
            kept.push({ ...e, key: ['o', 'b', site, what, key, e.facts[3], e.facts[4], [portCreateArg, ...e.facts[5].slice(1)]] });
            continue;
          }
          if (ctx.eligible && site === 'backend' && (what === 'callback' || what === 'callback-throw') && key === 'beforeSend') {
            if (!(e.facts[3] && e.facts[3][1] === beforeSendId)) { reject('callback', where, e, 'a beforeSend called back that is not the record\'s'); kept.push(e); continue; }
            if (what === 'callback' && !(e.facts[4] === 2 && e.facts[5].length === 2 && e.facts[5][0][0] === 's' && e.facts[5][1][0] === 'o')) {
              // The create calls the record's beforeSend with exactly the page's id and what it sends; anything more is not the record's call.
              reject('callback', where, e, 'the record\'s beforeSend is not called with exactly the page id and what is sent'); kept.push(e); continue;
            }
            if (what === 'callback') out.callbacks.push(e.facts[5]);
            continue;
          }
          if (ctx.eligible && beforeSendId !== null && site === 'backend' && key === 'callback:beforeSend') continue;
          if (site === 'backend' && what === 'return') lastBackendReturn[key] = e.facts[3];
          if (ctx.eligible && beforeSendId !== null && site === 'port' && what === 'return' && key === 'create') {
            const b = lastBackendReturn.create;
            const own = e.facts[3];
            if (b && own[0] === 'p' && b[0] === 'p' && b[1] !== own[1]) {
              // The record's create answers with its own promise around the backend's: the same answer, checked when the backend's resolves.
              subst.set(own[1], b[1]);
              e = { ...e, key: mapIds(e.key, swap), facts: mapIds(e.facts, swap) };
            }
          }
        }
        kept.push(e);
      }
      if (ctx.eligible && handles.open !== 0) reject('handle lifetime', where, null, `${handles.open} record descriptor(s) left open`);
      out.seqs[where] = kept;
    }
  }
  return out;
}

// Takes out of the parent's sequences, one for one, the first loads and module requests the candidate's record made first: each is then
// the same module's first load in both runs, only earlier in one.
function pinMoved(projected, removed) {
  const loads = new Map(removed.loads);
  const edges = new Map(removed.edges);
  const take = (map, k) => { const n = map.get(k) || 0; if (!n) return false; map.set(k, n - 1); return true; };
  const seqs = {};
  for (const [where, seq] of Object.entries(projected.seqs)) {
    seqs[where] = seq.filter((e) => {
      if (e.src === 't' && e.kind === 'load') return !take(loads, e.ev[1]);
      if (e.src === 'o' && e.kind === 'edge') return !take(edges, `${e.facts[0]}>${e.facts[1]}`);
      return true;
    });
  }
  return { seqs };
}

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TRACE_NAMES = {
  load: 'first product load', env: 'environment event', process: 'environment event', spawn: 'launch input exact', worker: 'launch input exact',
  dispatch: 'dispatch bytes', answer: 'dispatch bytes', lost: 'terminal match', kill: 'terminal match', sigint: 'terminal match', end: 'terminal match',
  exit: 'terminal match', draw: 'draw ordinal', clock: 'draw ordinal', timer: 'wait before resend', fs: 'file event', stdin: 'stream byte',
};
// The name of the first difference, by what the differing event is.
function nameOf(b, h) {
  const e = h || b;
  if (h && h.src === 't' && h.marked && !genuineFrame(h.frames)) return 'resolved origin';
  if (h && genuineFrame(h.frames)) return 'forbidden effect';
  if (b && h && b.src === h.src && JSON.stringify(b.key).replace(GUID, 'G') === JSON.stringify(h.key).replace(GUID, 'G')) return 'fixed identity';
  if (e.src === 't') return TRACE_NAMES[e.kind] || 'trace event';
  if (e.kind === 'edge') return 'first product load';
  if (e.kind === 'launch' || e.kind === 'launched' || e.kind === 'inject' || e.kind === 'injected') return 'launch input exact';
  if (e.kind === 'probe') return 'reached boundary witnessed';
  if (e.kind === 'b') {
    const what = e.facts[1];
    if (what === 'get' || what === 'keys') return 'port lookup';
    if (what === 'callback' || what === 'callback-throw') return 'callback';
    if (!b || !h || b.kind !== 'b' || h.kind !== 'b' || b.facts[0] !== h.facts[0] || b.facts[1] !== h.facts[1] || b.facts[2] !== h.facts[2]) return 'argument shape';
    if (what === 'call' && !same(stripIds(b.key[5]), stripIds(h.key[5]))) return 'receiver';
    if (same(stripIds(b.key), stripIds(h.key))) return 'alias';
    return 'argument shape';
  }
  return 'observation';
}

function firstDifference(base, head) {
  const names = [...new Set([...Object.keys(base.seqs), ...Object.keys(head.seqs)])].sort();
  for (const where of names) {
    const b = base.seqs[where];
    const h = head.seqs[where];
    if (!b || !h) return { check: 'launch reconciled', where, why: `${b ? 'the candidate' : 'the parent'} has no sequence for this process or thread` };
    const rb = relabel(b);
    const rh = relabel(h);
    for (let i = 0; i < Math.max(rb.length, rh.length); i += 1) {
      if (rb[i] && rh[i] && same(rb[i].key, rh[i].key)) continue;
      return {
        check: nameOf(rb[i], rh[i]), where, index: i,
        base: rb[i] ? JSON.stringify(rb[i].key).slice(0, 800) : '(nothing)', head: rh[i] ? JSON.stringify(rh[i].key).slice(0, 800) : '(nothing)',
        headFrames: rh[i] && rh[i].frames ? rh[i].frames.slice(0, 6) : null,
      };
    }
  }
  return null;
}

/** What scenario `sc`'s record must be, from its command line and the code file the run was given (in the run's kept work folder). */
function recordOf(sc, run) {
  const given = platform.flag(sc.argv, 'code-file');
  const code = typeof given === 'string' && run && run.dir ? path.join(run.dir, 'snapshot', 'work', given) : null;
  return platform.expectedRecord(sc, code && fs.existsSync(code) ? fs.readFileSync(code) : null);
}

/** The record's operations of one run, each against its rule; on a route that keeps no record, any one of them is refused. */
function validate(sc, run, { eligible, off = new Set() } = {}) {
  const p = project(run, { sc, eligible, record: recordOf(sc, run) });
  run.projected = p;
  return p.rejections.filter((r) => !off.has(r.check));
}

const firstByte = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i += 1; return i; };

/**
 * The parent `base` against the candidate `head`, or, for a control (`sameTree`), the unchanged run against the changed one of one tree.
 * Answers null when they agree, otherwise the first difference by its name. `off` names checks a switch-off row has turned off.
 */
function compare(sc, base, head, { eligible, sameTree = false, off = new Set() } = {}) {
  const pb = sameTree ? project(base, { sc, eligible, record: recordOf(sc, base) }) : project(base, { sc, eligible: false, record: recordOf(sc, base) });
  const ph = head.projected || project(head, { sc, eligible, record: recordOf(sc, head) });
  const b = off.has('first product load') ? { seqs: pb.seqs } : pinMoved(pb, ph.removed);
  const d = firstDifference(b, ph);
  if (d && !off.has(d.check)) return { ...d, pins: ph.pins.length };
  if (d) return null;
  // The rest of what a run did, as the comparison writes it (every machine path as its token).
  const rb = base.result;
  const rh = head.result;
  if (rb.stdout !== rh.stdout) return off.has('stream byte') ? null : { check: 'stream byte', stream: 'stdout', at: firstByte(rb.stdout, rh.stdout) };
  if (rb.stderr !== rh.stderr) return off.has('stream byte') ? null : { check: 'stream byte', stream: 'stderr', at: firstByte(rb.stderr, rh.stderr) };
  if (!same(rb.exit, rh.exit)) return off.has('terminal match') ? null : { check: 'terminal match', base: rb.exit, head: rh.exit };
  if (!same(rb.service, rh.service)) return off.has('dispatch bytes') ? null : { check: 'dispatch bytes', why: 'the service ended in another state' };
  const key = recordOf(sc, head).key;
  const allowed = (f) => eligible && !sameTree && (f === 'config/model-apps/' || f === 'config/model-apps/page-create/' || f.startsWith(`config/model-apps/page-create/${key}.json `));
  const hf = rh.files.filter((f) => !allowed(f));
  if (!same(rb.files, hf)) return off.has('snapshot') ? null : { check: 'snapshot', base: rb.files.filter((f) => !hf.includes(f)), head: hf.filter((f) => !rb.files.includes(f)) };
  return null;
}

module.exports = { validate, compare, project, parse, relabel, recordOf, isRecordOp, genuineFrame, GENUINE, RECORD_SET };
