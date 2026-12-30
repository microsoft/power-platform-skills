'use strict';
// The recorded downloads, as readModelApp (engine/read/model-app.js, app.read) saw them, for the strict-realm drive of the read
// (strict-read-model-app.test.js). Each download a schedule replay records — the lifecycle's own download, and the theme family's five
// (helpers/replay-lifecycle.js) — is replayed from its stored in-order schedule through the command line, as the replay tests run it,
// with readModelApp's exports wrapped so that every call is seen: what it was handed (its options), every call it made of the host
// objects it was handed (the SDK, the page client, the earlier spec's readers, the theme read port and, inside the port's scope, the
// scope and the SDK view the capture reads through) with the answer each gave, every warning and progress line, the page tree the
// command line's sink received, and what it answered.
//
// The engine read can then be driven from those answers alone (DRIVER below): a fake of each host object answers a call only with
// the answer recorded for that member and those arguments, and refuses any other call, so a read that asks for something the
// recorded download did not is a named failure, not a fresh answer. The answers are all plain data (checked when they are encoded:
// anything else is refused) or a host object answered at once — a read-only session's `dataverse.chain()` reader — recorded by name
// with its own calls, so the same answers can be given in a strict realm, where only text crosses.
//
// WHY readModelApp's exports are wrapped, not its callers: the command line reads `readModelApp` off the module when its own export
// is first taken (`lazyExport(module.exports, 'readModelApp', () => modelApp.readModelApp)`), so the wrapper is put in place before
// anything loads the script; the replay controls are loaded before it (replay-determinism.js refuses otherwise). This file is required first.
require('./replay-determinism.js');
const path = require('node:path');
const vm = require('node:vm');
const readModule = require('../../../../../../plugins/model-apps/engine/read/model-app.js');

// The codec, as source text, so the realm and Node each compile their own copy and each side tests `instanceof` against its own
// built-ins. Every value is tagged (`{ $: kind, v }`), so a key named `$` in an answer is never mistaken for a tag:
//   u undefined · n a number JSON cannot hold (NaN, ±Infinity, -0) · a array · o object (`p: 1` when its prototype is null) ·
//   b bytes (a Uint8Array, a Buffer included, as numbers) · m a Map and s a Set (the earlier spec's page keys are one), in insertion
//   order · r a host object the read was handed (by its name) · e an error.
// Anything else — a function, a Date, a class instance — is refused with its place, since it could not cross as text.
const CODEC = String.raw`(function () {
  'use strict';
  function encode(value, refOf, where) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (value === undefined) return { $: 'u' };
    if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) ? value : { $: 'n', v: String(Object.is(value, -0) ? '-0' : value) };
    const ref = refOf && refOf(value);
    if (ref) return { $: 'r', v: ref };
    if (value instanceof Uint8Array) return { $: 'b', v: Array.from(value) };
    if (value instanceof Map) return { $: 'm', v: Array.from(value, ([k, x], i) => [encode(k, refOf, where + '<key ' + i + '>'), encode(x, refOf, where + '<' + i + '>')]) };
    if (value instanceof Set) return { $: 's', v: Array.from(value, (x, i) => encode(x, refOf, where + '<' + i + '>')) };
    if (Array.isArray(value)) return { $: 'a', v: value.map((x, i) => encode(x, refOf, where + '[' + i + ']')) };
    const proto = typeof value === 'object' ? Object.getPrototypeOf(value) : undefined;
    if (proto !== Object.prototype && proto !== null) throw new TypeError('not plain data at ' + where + ' (' + typeof value + ')');
    return { $: 'o', p: proto === null ? 1 : 0, v: Object.keys(value).map((k) => [k, encode(value[k], refOf, where + '.' + k)]) };
  }
  function decode(enc, refs) {
    if (enc === null || typeof enc !== 'object') return enc;
    switch (enc.$) {
      case 'u': return undefined;
      case 'n': return enc.v === '-0' ? -0 : Number(enc.v);
      case 'r': return refs[enc.v];
      case 'b': return Uint8Array.from(enc.v);
      case 'm': return new Map(enc.v.map(([k, x]) => [decode(k, refs), decode(x, refs)]));
      case 's': return new Set(enc.v.map((x) => decode(x, refs)));
      case 'a': return enc.v.map((x) => decode(x, refs));
      case 'o': {
        const out = enc.p ? Object.create(null) : {};
        for (const [k, v] of enc.v) out[k] = decode(v, refs);
        return out;
      }
      default: throw new TypeError('no such tag: ' + enc.$);
    }
  }
  // An error keeps its name, its message and its own enumerable primitive fields (code, status, …): what a caller can read of it.
  function encodeError(error) {
    const props = [];
    if (error !== null && typeof error === 'object') {
      for (const k of Object.keys(error)) {
        const v = error[k];
        if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) props.push([k, encode(v)]);
      }
    }
    return { $: 'e', name: String(error && error.name), message: String(error && error.message), props };
  }
  function decodeError(enc) {
    const error = new Error(enc.message);
    if (enc.name !== 'Error') Object.defineProperty(error, 'name', { value: enc.name, writable: true, configurable: true });
    for (const [k, v] of enc.props) error[k] = decode(v, {});
    return error;
  }
  return { encode, decode, encodeError, decodeError };
})`;
const codec = vm.runInThisContext(CODEC, { filename: 'read-recording-codec.js' })();

const isPromise = (value) => value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
const isHostObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Map) && !(value instanceof Set) && !(value instanceof Uint8Array)
  && Object.values(value).some((member) => typeof member === 'function');
const keyOf = (entry) => (entry.call ? `${entry.call} ${JSON.stringify(entry.args)}` : `get ${entry.get}`);

// One recording: `log` holds every call and every primitive member read, in the order they were made. A call is logged when it is
// made, and its answer filled in when it settles, so the log's order is the order the read asked in.
// WHY the answer is observed on the side and the read is handed the very promise the host object answered: the replay is eager, and
// the order an eager replay asks in follows the read's promise turns (replay-lifecycle.js SETS); a recorder that chained its own
// `then` would add a turn to every answer and the replay would no longer be the recorded download.
function makeRecorder() {
  const log = [];
  const targets = new WeakMap();
  const refOf = (value) => (targets.has(value) ? targets.get(value).name : undefined);
  const unwrap = (value) => (targets.has(value) ? targets.get(value).target : value);
  function settle(entry, run) {
    let answer;
    try {
      answer = run();
    } catch (error) {
      entry.sync = true;
      entry.rejected = codec.encodeError(error);
      throw error;
    }
    if (!isPromise(answer)) {
      entry.sync = true;
      // A host object answered at once (a read-only session's `dataverse.chain()`, the reader of one collection) is no data: it is
      // recorded as a host object of its own, named for the call that made it (`sdk.dataverse.chain()`), and its calls are recorded
      // under that name, as the SDK's are under `sdk`.
      if (isHostObject(answer)) {
        const name = `${entry.call}()`;
        entry.answer = { $: 'r', v: name };
        return wrap(answer, name);
      }
      entry.answer = codec.encode(answer, null, entry.call);
      return answer;
    }
    answer.then(
      (value) => { entry.answer = encodeOrNote(() => codec.encode(value, null, entry.call)); },
      (error) => { entry.rejected = codec.encodeError(error); },
    );
    return answer;
  }
  // Seen on the side, a refusal to encode cannot fail the read; it is kept, and recordedDownloads names it.
  function encodeOrNote(encode) {
    try {
      return encode();
    } catch (error) {
      thrown.push(error);
      return undefined;
    }
  }
  // `special` names members called with something other than plain data (the port's `open`, whose third argument is the work).
  // The proxy's own target is a blank object, and every read goes to the real one: the theme port is frozen, and a proxy over a
  // frozen object must answer each of its members with the member itself, not with the recording wrapper.
  function wrap(target, name, special = {}) {
    const t = target;
    const proxy = new Proxy({}, {
      has: (_, key) => key in t,
      get(_, key) {
        const value = Reflect.get(t, key, t);
        if (typeof key !== 'string') return value;
        const member = `${name}.${key}`;
        if (special[key]) return special[key](t, member);
        if (typeof value === 'function') {
          return (...args) => {
            const entry = { call: member, args: codec.encode(args, refOf, member) };
            log.push(entry);
            return settle(entry, () => value.apply(t, args.map(unwrap)));
          };
        }
        if (value !== null && typeof value === 'object') return wrap(value, member);
        log.push({ get: member, value: codec.encode(value, null, member) });
        return value;
      },
    });
    targets.set(proxy, { target, name });
    return proxy;
  }
  // The theme read port. `open(sdk, descriptor, work)` runs `work(scope, sdk)` inside the port's scope; the scope and the view of
  // the SDK it hands the work are recorded as `scope` and `theme`. The fake answers `open` with what the work answers, so the real
  // port must too: that is checked here, on every open, rather than assumed.
  function wrapPort(port) {
    return wrap(port, 'port', {
      open: (t, member) => (sdk, descriptor, work) => {
        const entry = { call: member, args: codec.encode([sdk, descriptor], refOf, member) };
        log.push(entry);
        let worked;
        const opened = settle(entry, () => t.open(unwrap(sdk), descriptor, (scope, view) => (worked = work(wrap(scope, 'scope'), wrap(view, 'theme')))));
        Promise.all([opened, worked]).then(([value, fromWork]) => {
          if (JSON.stringify(codec.encode(fromWork, null, member)) !== JSON.stringify(codec.encode(value, null, member))) thrown.push(new Error('read-recording: the theme read port answered open with something other than what its work answered'));
        }, () => {});
        return opened;
      },
    });
  }
  return { log, wrap, wrapPort };
}

// The page tree the command line's sink ends with: what it received, with each source the read replaced. `codeFile` is relative to
// <out> ('pages/<pageId>/<file>'), as the sink is handed it.
function tappedSink(sink, tree) {
  return {
    ...sink,
    receive(read, nameById) {
      for (const { pageId, files } of read.pages) tree.push({ pageId, files: { ...files } });
      return sink.receive(read, nameById);
    },
    replaceSource(codeFile, text) {
      const [, pageId, ...rest] = String(codeFile).split(/[\\/]/);
      const name = rest.join('/');
      const page = tree.find((p) => p.pageId === pageId);
      if (!page || !(name in page.files)) throw new Error(`read-recording: a source replaced that the sink was not given: ${codeFile}`);
      page.files[name] = text;
      return sink.replaceSource(codeFile, text);
    },
  };
}

const reads = [];
// What the read (or the recorder around it) threw, and what the recorder could not record on the side (an answer it could not
// encode, a port whose open answered other than its work). The command line reports a throw as a failed download, so the replay then
// fails on the requests never made; this keeps the cause, which recordedDownloads names instead — and a recording with a gap in it
// is refused even when the replay itself went through.
const thrown = [];
const realRead = readModule.readModelApp;
readModule.readModelApp = async function recordedRead(sdk, options, deps) {
  try {
    return await recordRead(sdk, options, deps);
  } catch (error) {
    thrown.push(error);
    throw error;
  }
};
async function recordRead(sdk, options = {}, deps = {}) {
  const recorder = makeRecorder();
  const lines = { warn: [], progress: [] };
  const tree = [];
  const { genpage, ...plain } = options;
  const record = { options: codec.encode(plain, null, 'options'), genpage: Boolean(genpage), themeReads: Boolean(deps.themeReads), prior: Boolean(deps.prior), log: recorder.log, lines, tree, parserCalls: 0 };
  reads.push(record);
  const tapped = {
    ...deps,
    prior: deps.prior && recorder.wrap(deps.prior, 'prior'),
    parser: deps.parser && ((...args) => { record.parserCalls += 1; return deps.parser(...args); }),
    warn: (text) => { lines.warn.push(String(text)); if (deps.warn) deps.warn(text); },
    progress: (text) => { lines.progress.push(String(text)); if (deps.progress) deps.progress(text); },
    themeReads: deps.themeReads && recorder.wrapPort(deps.themeReads),
    pageSink: deps.pageSink && tappedSink(deps.pageSink, tree),
  };
  const result = await realRead(recorder.wrap(sdk, 'sdk'), { ...options, genpage: genpage && recorder.wrap(genpage, 'genpage') }, tapped);
  record.result = codec.encode(result, null, 'result');
  return result;
}

// Loaded only now: the command line (through the harness) takes readModelApp out of the module when it loads.
const { openLifecycle, runSet, storedFor, THEME_PHASES } = require('./replay-lifecycle.js');
const { parseSchedule } = require('./schedule-replay.js');

/**
 * Replay the recorded downloads and answer, for each, `{ phase, record, text, trace }`: what readModelApp saw (`record`), the merged
 * trace the replay gave (`text`) and the stored one (`trace`), which the caller compares. `root` is a folder of the caller's.
 */
async function recordedDownloads(root) {
  let out;
  try {
    out = await replayDownloads(root);
  } catch (error) {
    if (thrown.length) throw Object.assign(new Error(`read-recording: the read threw: ${thrown[0] && thrown[0].stack}`), { cause: error });
    throw error;
  }
  if (thrown.length) throw new Error(`read-recording: the recording is incomplete: ${thrown[0] && thrown[0].stack}`);
  return out;
}

async function replayDownloads(root) {
  const out = [];
  const take = (phase, result) => {
    const mine = reads.splice(0);
    if (mine.length !== 1) throw new Error(`read-recording: the ${phase} phase read ${mine.length} times`);
    out.push({ phase, record: mine[0], text: result.text, trace: storedFor(phase, 'in-order').trace });
  };
  const stored = (phase) => parseSchedule(storedFor(phase, 'in-order').schedule);
  // The recorded downloads are the command line's own: app.read calls readModelApp, and its calls are what is recorded.
  const lc = await openLifecycle({ root: path.join(root, 'lifecycle') });
  try {
    for (const phase of ['build', 'rebuild', 'edit']) await lc.phase(phase, { schedule: stored(phase), eager: true });
    reads.length = 0;
    take('download', await lc.phase('download', { schedule: stored('download'), eager: true }));
  } finally {
    lc.dispose();
  }
  reads.length = 0;
  await runSet('in-order', {
    family: 'theme',
    root: path.join(root, 'theme'),
    schedules: Object.fromEntries(THEME_PHASES.map((phase) => [phase, stored(phase)])),
    onPhase: (phase, result) => take(phase, result),
  });
  return out;
}

// The one driver, compiled once in the strict realm and once in Node (so both sides make the same calls): given a recording as JSON
// text, it makes the fakes, runs readModelApp over them with the in-memory page sink, and answers JSON text — the result, the warning
// and progress lines, every call no recorded answer was left for (`unexpected`) and every recorded answer never asked for (`unused`).
const DRIVER = `(function (codec, readModelApp, services) {
  'use strict';
  return function drive(text) {
    const rec = JSON.parse(text);
    const queues = new Map();
    const keyOf = ${keyOf.toString()};
    for (const entry of rec.log) {
      const key = keyOf(entry);
      if (!queues.has(key)) queues.set(key, []);
      queues.get(key).push(entry);
    }
    const unexpected = [];
    const names = new Map();
    const refs = {};
    const refOf = (value) => names.get(value);
    const next = (key) => {
      const queue = queues.get(key);
      if (!queue || !queue.length) { unexpected.push(key); throw new Error('no recorded answer for ' + key); }
      return queue.shift();
    };
    const answer = (entry) => {
      if (entry.sync) { if (entry.rejected) throw codec.decodeError(entry.rejected); return codec.decode(entry.answer, refs); }
      return entry.rejected ? Promise.reject(codec.decodeError(entry.rejected)) : Promise.resolve(codec.decode(entry.answer, refs));
    };
    // Every member the recording names, under its root: a function for a call, a getter for a read. Members it never named are absent.
    const roots = {};
    const place = (dotted, define) => {
      const parts = dotted.split('.');
      let at = roots;
      for (const part of parts.slice(0, -1)) at = Object.prototype.hasOwnProperty.call(at, part) ? at[part] : (at[part] = {});
      define(at, parts[parts.length - 1]);
    };
    for (const entry of rec.log) {
      if (entry.get) place(entry.get, (at, name) => Object.defineProperty(at, name, { get: () => codec.decode(next('get ' + entry.get).value, refs), enumerable: true, configurable: true }));
      else if (entry.call === 'port.open') {
        place(entry.call, (at, name) => { at[name] = (sdk, descriptor, work) => { next('port.open ' + JSON.stringify(codec.encode([sdk, descriptor], refOf, 'port.open'))); return Promise.resolve().then(() => work(roots.scope, roots.theme)); }; });
      } else {
        const member = entry.call;
        place(member, (at, name) => { at[name] = (...args) => answer(next(member + ' ' + JSON.stringify(codec.encode(args, refOf, member)))); });
      }
    }
    for (const name of ['sdk', 'genpage', 'prior', 'port', 'scope', 'theme']) {
      if (!roots[name]) roots[name] = {};
      names.set(roots[name], name);
      refs[name] = roots[name];
    }
    // A host object a call answered at once (recorded as a host object named for its call, '<call>()') is the object at that name under its root.
    for (const entry of rec.log) {
      const name = entry.answer && entry.answer.$ === 'r' ? entry.answer.v : null;
      if (!name || Object.prototype.hasOwnProperty.call(refs, name)) continue;
      let at = roots;
      for (const part of name.split('.')) at = Object.prototype.hasOwnProperty.call(at, part) ? at[part] : (at[part] = {});
      names.set(at, name);
      refs[name] = at;
    }
    const options = codec.decode(rec.options, refs);
    if (rec.genpage) options.genpage = roots.genpage;
    const warn = [];
    const progress = [];
    const deps = {
      prior: rec.prior ? roots.prior : undefined,
      parser: () => { unexpected.push('parser'); throw new Error('the page parser was not asked for in the recorded download'); },
      warn: (line) => { warn.push(String(line)); },
      progress: (line) => { progress.push(String(line)); },
      services,
      themeReads: rec.themeReads ? roots.port : undefined,
    };
    const unused = () => [...queues].flatMap(([key, queue]) => queue.map(() => key));
    const done = (outcome) => JSON.stringify({ ...outcome, lines: { warn, progress }, unexpected, unused: unused() });
    return Promise.resolve()
      .then(() => readModelApp(roots.sdk, options, deps))
      .then((result) => done({ result: codec.encode(result, null, 'result') }), (error) => done({ threw: codec.encodeError(error) }));
  };
})`;

module.exports = { CODEC, DRIVER, codec, recordedDownloads, nodeRead: realRead };
