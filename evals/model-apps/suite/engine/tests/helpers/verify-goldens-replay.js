'use strict';
// Replays a verify pass recorded from the deployed-app reads it made (the committed goldens, scripts/tests/golden/
// verify-spec-goldens.json.gz). Written to run unchanged on Node and inside a bare V8 realm (engine/tests/helpers/bare-vm.js):
// no Node global, no require.
//
// A record is { source, scenarios, spec, opts, argc, readKind, access, calls, ports, report | error }, every value in the tagged
// encoding below:
//   access  [{ get: name, t: typeof, v? } | { has: name, v }] — every member of `read` the pass looked at, in order;
//   calls   [{ k: method, a: encoded args, r: answer, p: 'ok' | 'err' | 'pending' | undefined, throw? }] — every read the pass
//           made, with what it answered (`p` says how a promise settled; a pending one never settles);
//   ports   [{ p: 'pageRefs.extractNavTargets' | …, r }] — what each host port the pass called answered, in call order.
//
// The tagged encoding keeps what plain JSON loses: `undefined`, the non-finite numbers and -0, an array's own named members,
// enumerable or not (the SDK's non-enumerable `hasMore`), Map, Set, Date, an Error's name, message and own members, and a function
// (as a marker only). A key that starts with `$` is escaped as `$$` so data cannot forge a tag:
//   encode(undefined) -> { "$u": 1 }      encode(new Error('x')) -> { "$e": { "name": "Error", "message": "x" } }
//   encode(Object.assign([1], { note: 'x' })) -> { "$a": [1], "$p": { "note": "x" } }
//   encode(Object.defineProperty([1], 'hasMore', { value: true })) -> { "$a": [1], "$h": { "hasMore": true } }   (decoded non-enumerable)
const isIndex = (k) => /^(0|[1-9]\d*)$/.test(k);

function encode(value, seen = new Set()) {
  if (value === undefined) return { $u: 1 };
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return { $n: 'NaN' };
    if (value === Infinity) return { $n: 'Inf' };
    if (value === -Infinity) return { $n: '-Inf' };
    if (Object.is(value, -0)) return { $n: '-0' };
    return value;
  }
  if (typeof value === 'bigint') return { $big: String(value) };
  if (typeof value === 'symbol') return { $sym: String(value.description) };
  if (typeof value === 'function') return { $f: 1 };
  if (seen.has(value)) return { $cyc: 1 };
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const items = Array.from(value, (v) => encode(v, seen));
      // Own named members, enumerable ones in `$p` and hidden ones in `$h`: the SDK's page of rows carries `hasMore` NON-enumerable
      // (engine/support/query-completeness.js), so Object.keys alone would drop it. `length` is every array's own and is not data.
      const named = Object.getOwnPropertyNames(value).filter((k) => !isIndex(k) && k !== 'length');
      if (!named.length) return items;
      const out = { $a: items };
      for (const k of named) {
        const bag = Object.prototype.propertyIsEnumerable.call(value, k) ? 'p' : 'h';
        (out[`$${bag}`] || (out[`$${bag}`] = {}))[k] = encode(value[k], seen);
      }
      return out;
    }
    if (value instanceof Map) return { $m: Array.from(value, ([k, v]) => [encode(k, seen), encode(v, seen)]) };
    if (value instanceof Set) return { $s: Array.from(value, (v) => encode(v, seen)) };
    if (value instanceof Date) return { $d: Number.isNaN(value.getTime()) ? 'NaN' : value.toISOString() };
    if (ArrayBuffer.isView(value)) throw new TypeError('verify goldens: bytes are not part of a recorded pass');
    if (value instanceof Error) {
      const e = { name: value.name, message: value.message };
      for (const k of Object.keys(value)) e[k === 'name' || k === 'message' ? `$${k}` : k] = encode(value[k], seen);
      return { $e: e };
    }
    const o = {};
    for (const k of Object.keys(value)) o[k.startsWith('$') ? `$${k}` : k] = encode(value[k], seen);
    return o;
  } finally {
    seen.delete(value);
  }
}

// A recorded function decodes to a stub that refuses to run: no recorded pass hands one back to be called.
const refuse = () => () => { throw new Error('a recorded function was called'); };

function decode(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(decode);
  if ('$u' in value) return undefined;
  if ('$n' in value) return { NaN: NaN, Inf: Infinity, '-Inf': -Infinity, '-0': -0 }[value.$n];
  if ('$big' in value) return BigInt(value.$big);
  if ('$sym' in value) return Symbol(value.$sym);
  if ('$f' in value) return refuse();
  if ('$cyc' in value) return null;
  if ('$a' in value) {
    const a = value.$a.map(decode);
    for (const [k, v] of Object.entries(value.$p || {})) a[k] = decode(v);
    for (const [k, v] of Object.entries(value.$h || {})) Object.defineProperty(a, k, { value: decode(v), writable: true, configurable: true, enumerable: false });
    return a;
  }
  if ('$m' in value) return new Map(value.$m.map(([k, v]) => [decode(k), decode(v)]));
  if ('$s' in value) return new Set(value.$s.map(decode));
  if ('$d' in value) return new Date(value.$d === 'NaN' ? NaN : value.$d);
  if ('$e' in value) {
    const { name, message, ...rest } = value.$e;
    const error = new Error(message);
    if (name !== 'Error') Object.defineProperty(error, 'name', { value: name, writable: true, configurable: true, enumerable: false });
    for (const [k, v] of Object.entries(rest)) error[k.startsWith('$') ? k.slice(1) : k] = decode(v);
    return error;
  }
  const o = {};
  for (const [k, v] of Object.entries(value)) o[k.startsWith('$$') ? k.slice(1) : k] = decode(v);
  return o;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The recorded `read`: a member the pass did not look at when it was recorded is a mismatch (and reads as undefined), so a pass
// that reaches for any other member — a write among them — cannot pass. Each call is answered by the first unused recorded call of
// the same method with the same arguments; `log.order` is the index of the recorded call each call took, in the order made.
function replayRead(rec) {
  const types = new Map();
  const values = new Map();
  const has = new Map();
  for (const a of rec.access) {
    if ('get' in a) {
      types.set(a.get, a.t);
      if (a.t !== 'function') values.set(a.get, a.v);
    } else if (!has.has(a.has)) has.set(a.has, a.v);
  }
  const used = rec.calls.map(() => false);
  const log = { order: [], mismatches: [], members: new Set() };
  const answer = (call) => {
    if (call.throw) throw decode(call.throw);
    if (call.p === 'ok') return Promise.resolve(decode(call.r));
    if (call.p === 'err') return Promise.reject(decode(call.r));
    if (call.p === 'pending') return new Promise(() => {});
    return decode(call.r);
  };
  const fnFor = (k) => function (...args) {
    const a = encode(args);
    log.members.add(k);
    let i = rec.calls.findIndex((c, n) => !used[n] && c.k === k && same(c.a, a));
    if (i < 0) {
      i = rec.calls.findIndex((c, n) => !used[n] && c.k === k);
      log.mismatches.push(i < 0 ? `extra call ${k}` : `arguments differ for ${k}`);
      if (i < 0) return undefined;
    }
    used[i] = true;
    log.order.push(i);
    return answer(rec.calls[i]);
  };
  const fns = new Map();
  const read = new Proxy({}, {
    get(_t, k) {
      if (typeof k !== 'string') return undefined;
      if (!types.has(k)) {
        log.mismatches.push(`unrecorded member ${k}`);
        return undefined;
      }
      if (types.get(k) === 'function') {
        if (!fns.has(k)) fns.set(k, fnFor(k));
        return fns.get(k);
      }
      return decode(values.get(k));
    },
    has(_t, k) {
      if (has.has(k)) return has.get(k);
      return types.has(k) && types.get(k) !== 'undefined';
    },
  });
  log.unused = () => rec.calls.filter((_, n) => !used[n]).map((c) => c.k);
  return { read, log };
}

// The host ports of a recorded pass, in memory: each answers what the recorded pass's port answered, call by call, in order — or
// throws what it threw (`t` in place of `r`).
// `proveAppOverride` is not among them — the realm hands the engine's own (engine/features/app/ai-app-settings.js), whose reads
// go through the recorded `read`.
function memoryPorts(rec) {
  const queues = new Map();
  for (const answer of rec.ports || []) {
    if (!queues.has(answer.p)) queues.set(answer.p, []);
    queues.get(answer.p).push(answer);
  }
  const port = (p) => () => {
    const q = queues.get(p);
    if (!q || !q.length) throw new Error(`verify goldens: an unrecorded call of ${p}`);
    const answer = q.shift();
    if ('t' in answer) throw decode(answer.t);
    return decode(answer.r);
  };
  return {
    ports: {
      pageRefs: { extractNavTargets: port('pageRefs.extractNavTargets'), strayPageRefs: port('pageRefs.strayPageRefs') },
      webResources: { contentState: port('webResources.contentState') },
      loadStableViewIdentity: () => port('stableViewIdentityFor'),
    },
    left: () => [...queues].filter(([, q]) => q.length).map(([p]) => p),
  };
}

// Runs `verifySpec` over the record: the spec, the opts (`fixOpts` rewrites them, e.g. the app folder made afresh) and the
// recorded read, handed as the recorded call handed them. Answers the encoded report or error, and the read's log.
async function replay(rec, verifySpec, fixOpts = (o) => o) {
  const spec = decode(rec.spec);
  const opts = fixOpts(decode(rec.opts));
  const { read, log } = replayRead(rec);
  const handed = rec.readKind === 'object' ? read : rec.readKind === 'null' ? null : undefined;
  let out;
  try {
    out = { report: encode(await (rec.argc < 3 ? verifySpec(spec, handed) : verifySpec(spec, handed, opts))) };
  } catch (error) {
    out = { error: encode(error) };
  }
  return { ...out, log };
}

module.exports = { encode, decode, replayRead, memoryPorts, replay };
