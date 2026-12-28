'use strict';
// A `node --require` preload, loaded AFTER helpers/app-rerun-preload.js, for the raw-leaf inventory of the unnamed `apps.js create`
// (app-create-inventory.test.js). It records, at the client boundary the product judges, what the real SDK and the real recovery actually
// exchanged, so the inventory walks real leaves rather than a schema:
//
//   APP_INVENTORY_CAPTURE  JSONL file, one event a line, appended synchronously (a run killed part-way keeps what it saw):
//     { t: 'note', name, value }                                 a fact the run's ports made (hex, newId, pins) - host/app-create-record.js
//     { t: 'call', i, verb, url, body, options, sdk? }           a call the SDK made on its transport, BEFORE the ledger judged it (`sdk`: the
//                                                                request as the SDK made it, when a mutation changed it)
//     { t: 'answer', i, answer | error }                         what that call handed back to the SDK
//     { t: 'raw', i, verb, url, body, options }                  a call the page backend made on its own client (the pages and their default views,
//     { t: 'raw-answer', i, answer | error }                     read for the pins): the raw reads the pins are derived from, which no ledger judges
//     { t: 'recover-lines', lines }                              the record's lines a rerun folded
//     { t: 'read', path, answer | error } / { t: 'send', req, wire, answer | error }   a rerun's reads and sends (create-resume.js ports); a
//                                                                send's `wire` is [from, to): the requests the org was handed while it ran, as
//                                                                lines of the harness's APP_RERUN_ATTEMPTS log (written as each is sent)
//     { t: 'mutated', at, n }                                    the mutation asked for was applied (a run that never reached it has none)
//     { t: 'minted', name, value }                               a note's value as the port made it, before any mutation of it
//     { t: 'forward', i }                                        SDK call i reached the transport under the ledger (the ledger let it through)
//     { t: 'append', line }                                      a line a rerun's recovery appended to the record
//   The draws are recorded, never replaced: a command-line replay names its own draws by their order and maps them onto the capture's.
//   An answer keeps its enumerable fields and the client's two non-enumerable marks (create-resume.js SEND_HISTORY / RETRY_AFTER) as
//   `sendHistory` / `retryAfter`, so a replay can put them back.
//
//   APP_INVENTORY_MUTATE   JSON { i, path: [...], op, value? } (or a list of them, applied together): before the ledger sees SDK call `i`, the leaf at `path` of { url, body, options }
//                          is changed (op: substitute | retype | remove | null | wrap | duplicate | add) - an SDK that sent something else,
//                          through the real ledger and the real transport. `at` names the boundary: request (SDK call i) | answer (what the
//                          transport handed back for call i) | note (name) | raw | raw-answer (page backend call i) | read | send (a rerun's
//                          k-th read or send answer) | send-request (the k-th request a rerun hands its client, { method, url, body, options }).
//                          With `error: true` it is the error of a call the transport failed that is changed (`path` below `error`).
//   A body the client answered as bytes (a file's `$value`) is captured as { $bytes: <its UTF-8 text> } and handed back as a Buffer again.
//
// The product modules are wrapped through their exports before apps.js loads them (it destructures them as it loads), never edited.
const fs = require('node:fs');
const { AsyncLocalStorage } = require('node:async_hooks');
const path = require('node:path');
const { PLUGIN_ROOT: HERE } = require('./plugin-root.js');
const { mutate, rebuild } = require('./app-create-inventory.js');

const ROOT = process.env.APP_RERUN_PLUGIN_ROOT || HERE;
const OUT = process.env.APP_INVENTORY_CAPTURE;
const ASKED = process.env.APP_INVENTORY_MUTATE ? JSON.parse(process.env.APP_INVENTORY_MUTATE) : null;
// One mutation, or a list changed together (a pair: one fact changed in each answer that carries it).
const MUTATIONS = Array.isArray(ASKED) ? ASKED : ASKED ? [ASKED] : [];
const ERRORS = MUTATIONS.some((x) => x.error);
const SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history');
const RETRY_AFTER = Symbol.for('power-platform-skills.http-retry-after');

const emit = (event) => { if (OUT) fs.appendFileSync(OUT, `${JSON.stringify(event)}\n`); };
const mark = (a, symbol) => {
  for (const h of [a && a.body, a]) if (h && typeof h === 'object' && h[symbol] && typeof h[symbol] === 'object') return { ...h[symbol] };
  return undefined;
};
const plain = (a) => JSON.parse(JSON.stringify(a, (k, v) => (v && v.type === 'Buffer' && Array.isArray(v.data) ? { $bytes: Buffer.from(v.data).toString('utf8') } : v)));
const answerOf = (a) => (a && typeof a === 'object'
  ? { ...plain(a), ...(mark(a, SEND_HISTORY) ? { sendHistory: mark(a, SEND_HISTORY) } : {}), ...(mark(a, RETRY_AFTER) ? { retryAfter: mark(a, RETRY_AFTER) } : {}) }
  : { value: a === undefined ? '<undefined>' : a });
const errorOf = (e) => ({ message: String((e && e.message) || e), code: e && e.code });
const at = (where, n) => {
  const hit = MUTATIONS.find((x) => x.at === where && (x.i === n || x.k === n || x.name === n)) || null;
  if (hit) emit({ t: 'mutated', at: where, n });
  return hit;
};
// A whole answer changed is the value under a holder key, so `mutate` can remove, null or extend it like any member.
const changed = (x, value) => mutate({ v: value }, ['v', ...x.path], x.op).v;
const changedAnswer = (x, a) => rebuild(changed(x, answerOf(a)));
// A failed call's error changed: its message and code as `path` names them (below `error`), the error's other fields kept. The message is
// given to the Error constructor as the pure replay gives it (helpers/app-create-inventory.js), so a removed message is an error with none.
const changedError = (x, e) => {
  const m = mutate({ error: errorOf(e) }, ['error', ...x.path.slice(1)], x.op).error;
  const out = Object.assign(new Error(m.message), e);
  delete out.code;
  if ('code' in m) out.code = m.code;
  return out;
};
const failed = (where, n, e) => { const x = ERRORS ? at(where, n) : null; return x ? changedError(x, e) : e; };
// The answer a call was handed, changed when a mutation names it.
const answered = (where, n, a) => { const x = ERRORS ? null : at(where, n); return x ? changedAnswer(x, a) : a; };
const asked = (where, n, value) => { const x = at(where, n); return x ? mutate(value, x.path, x.op) : value; };

const ledgerModule = require(path.join(ROOT, 'scripts', 'host', 'app-create-ledger.js'));
const realLedger = ledgerModule.createLedger;
const VERBS = ['get', 'post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw'];
let calls = 0;
let sent = 0;
// The transport under the ledger: every call the ledger let through, in order - so, while nothing earlier was refused, the n-th is SDK call n.
const answering = (transport) => new Proxy(transport, {
  get(target, prop) {
    const fn = Reflect.get(target, prop, target);
    if (typeof fn !== 'function' || !VERBS.includes(prop)) return fn;
    return async (...args) => {
      const n = sent++;
      let a;
      try { a = await fn.apply(target, args); } catch (e) { throw failed('answer', n, e); }
      return answered('answer', n, a);
    };
  },
});
const currentCall = new AsyncLocalStorage();
// The SDK call the ledger let through to the transport, named by its index.
const forwarding = (transport) => new Proxy(transport, {
  get(target, prop) {
    const fn = Reflect.get(target, prop, target);
    if (typeof fn !== 'function' || !VERBS.includes(prop)) return fn;
    return (...args) => { emit({ t: 'forward', i: currentCall.getStore() }); return fn.apply(target, args); };
  },
});
ledgerModule.createLedger = (opts) => {
  const ledger = realLedger(opts);
  const wrap = (transport) => {
    const inner = ledger.wrap(forwarding(MUTATIONS.some((x) => x.at === 'answer') ? answering(transport) : transport));
    return new Proxy({}, {
      get(_, prop) {
        const fn = inner[prop];
        if (typeof fn !== 'function' || !VERBS.includes(prop)) return fn;
        return async (...args) => {
          const i = calls++;
          let [url, body, options] = prop === 'delete' ? [args[0], undefined, args[1]] : args;
          const sdk = { url, body, options };
          ({ url, body, options } = asked('request', i, { url, body, options }));
          const changedHere = JSON.stringify(sdk) !== JSON.stringify({ url, body, options });
          emit({ t: 'call', i, verb: prop, url, body, options, ...(changedHere ? { sdk } : {}) });
          try {
            const a = await currentCall.run(i, () => (prop === 'get' ? fn(url, ...(args.length > 1 ? [body] : []), ...args.slice(2)) : prop === 'delete' ? fn(url, options, ...args.slice(2)) : fn(url, body, options, ...args.slice(3))));
            emit({ t: 'answer', i, answer: answerOf(a) });
            return a;
          } catch (e) { emit({ t: 'answer', i, error: errorOf(e) }); throw e; }
        };
      },
      has: (_, prop) => prop in inner,
    });
  };
  return { ...ledger, wrap, note(name, value) {
    emit({ t: 'minted', name, value });
    const x = at('note', name);
    const v = x ? changed(x, value) : value;
    emit({ t: 'note', name, value: v });
    return ledger.note(name, v);
  } };
};

// The page backend's own client (host/genpage-sdk.js makeGenpageSdk, read by the entry when the views are read): wrapped where it is made, so
// the raw page and view reads the pins come from are captured - and one changed - with the backend and the transport left as they are.
const genpage = require(path.join(ROOT, 'scripts', 'host', 'genpage-sdk.js'));
const realMake = genpage.makeGenpageSdk;
const sdkClient = require(path.join(ROOT, 'scripts', 'host', 'sdk-http-client.js'));
let raws = 0;
const recording = (client) => new Proxy(client, {
  get(target, prop) {
    const fn = Reflect.get(target, prop, target);
    if (typeof fn !== 'function' || !VERBS.includes(prop)) return fn;
    return async (...args) => {
      const i = raws++;
      let [url, body, options] = prop === 'get' || prop === 'delete' ? [args[0], undefined, args[1]] : args;
      ({ url, body, options } = asked('raw', i, { url, body, options }));
      emit({ t: 'raw', i, verb: prop, url, body, options });
      try {
        let a = await (prop === 'get' || prop === 'delete' ? fn.call(target, url, options, ...args.slice(2)) : fn.call(target, url, body, options, ...args.slice(3)));
        a = answered('raw-answer', i, a);
        emit({ t: 'raw-answer', i, answer: answerOf(a) });
        return a;
      } catch (e) { const x = failed('raw-answer', i, e); emit({ t: 'raw-answer', i, error: errorOf(x) }); throw x; }
    };
  },
});
genpage.makeGenpageSdk = (env, deps = {}) => realMake(env, deps.httpClient ? { ...deps, httpClient: recording(deps.httpClient) }
  : { ...deps, createHttpClient: (e, o) => recording((deps.createHttpClient || sdkClient.createAzHttpClient)(e, o)) });

const resumeModule = require(path.join(ROOT, 'engine', 'features', 'app', 'create-resume.js'));
const realResume = resumeModule.resumeCreate;
// How many requests the org has been handed so far: the harness appends each to its attempts log synchronously, before answering it.
const handed = () => { try { return fs.readFileSync(process.env.APP_RERUN_ATTEMPTS, 'utf8').split('\n').length - 1; } catch { return 0; } };
resumeModule.resumeCreate = ({ lines, append, read, send }) => {
  emit({ t: 'recover-lines', lines });
  let reads = 0;
  let sends = 0;
  return realResume({
    lines,
    append: (line) => { emit({ t: 'append', line }); return append(line); },
    read: async (p) => {
      const k = reads++;
      try {
        let a = await read(p);
        a = answered('read', k, a);
        emit({ t: 'read', path: p, answer: answerOf(a) });
        return a;
      } catch (e) { const x = failed('read', k, e); emit({ t: 'read', path: p, error: errorOf(x) }); throw x; }
    },
    send: async (given) => {
      const k = sends++;
      const req = asked('send-request', k, given);
      const from = handed();
      try {
        let a = await send(req);
        a = answered('send', k, a);
        emit({ t: 'send', req, wire: [from, handed()], answer: answerOf(a) });
        return a;
      } catch (e) { const x = failed('send', k, e); emit({ t: 'send', req, wire: [from, handed()], error: errorOf(x) }); throw x; }
    },
  });
};
