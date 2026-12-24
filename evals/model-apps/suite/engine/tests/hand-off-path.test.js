'use strict'; // @test area=architecture layer=unit kind=guard
// THE PATH TO THE PORT, derived from source: from a gated session's request, through the gate's decision of a gated session's request to the port's `send`, every
// call and await on the way (helpers/hand-off-points.js `pointsIn`), so an edit that puts outside code, an await or a second
// sender between the last check and the port fails here — whatever the behaviour tests happen to drive. The path:
//   engine/transport/run-transport.js `gatedSend`: the gate's decision (`gated.check`; gate-run.js `handoff` makes the port
//     call it expects, `portCallOf`, there and runs none of its rechecks), the port call prepared (`legacy.prepare`), then at
//     once the gate's one-use `leave` — both forms of the call made before any callback of the hand-off;
//   engine/gates/final-leave.js `commit` (what `leave` runs): the callbacks — the session's (`word.asks`, run-transport.js
//     `finalWord`: policy, observers), then the gate's (`rechecked`; with the run's dispatch facets engaged, `passed`: the
//     rechecks, the run's last checks, then the facets' marks) — then at once ONE block of checks (`sealed`): the session's pure
//     reads (`word.holds`), the run's last checks (`still`), then only the gate's pure code, comparing owned data (nothing
//     after the last check prepares: no encoding, no header form, no normalisation), then the held leave (`heldLeave`) over
//     the captured send — the last thing it does;
//   engine/gates/final-leave.js `heldLeave`: the stores' holds of the epochs the request was marked under (epoch-hold.js:
//     each store's `holdEpoch` under its lease, the only code not the gate's it runs), and inside them, in this order and
//     nothing else, the run's last checks again (a store's hold is its code), the books (`handedOff`) and the send — on a
//     decided request of a run given the write root's slot, the send with the admission's identity in the slot, put back after;
//   engine/transport/legacy-request.js `sendPrepared` -> `sendCall`: the port's `send`, entered before anything awaits;
//   the port's `send` is the taken port's (engine/ports/http.js `takeHttp`: `takeMethod(port, 'send', …)`, kept as read), and
//   that is engine/ports/shape.js `bindMethod` over the host's method read once: one `Reflect.apply` of it, nothing else — the
//   captured method's invocation is the end of the path. On the write root's route (engine/gates/write-root.js) that host is
//   the root's port, whose send is in turn one `Reflect.apply` of the host's method the root read once as it was made, inside
//   the frame (`framed`) that moves the slot's identity to that one call and puts the frame back after it.
// The fence's own path (a consumer that hands its socket to the run, gate-run.js `fence`) ends the same way: its `leave` books
// then calls the socket, nothing else.
// A call between the last check and the port is allowed only when it is the gate's own pure code: a function of an engine
// module whose every call resolves, transitively, to engine functions with no outside call and no await (`reaches`).
// Each planted edit below (an await, a callback, a second sender) must be caught: the negative controls of this derivation.

const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pointsIn, functionsOf, sourceOf } = require('./helpers/hand-off-points.js');

const RUN = '../transport/run-transport.js';
const LEGACY = '../transport/legacy-request.js';
const HTTP_PORT = '../ports/http.js';
const SHAPE = '../ports/shape.js';
const SNAPSHOT = 'request-snapshot.js';
// The forwarding helper every taken port method is, as written: the captured method called once on the port it was read from.
const BIND_METHOD = 'const bindMethod = (fn, receiver) => (...args) => Reflect.apply(fn, receiver, args);';
const GATE = 'gate-run.js';
const FINAL = 'final-leave.js';
const HOLD = 'epoch-hold.js';
const ROOT = 'write-root.js';
// One construction of the write root's transport, the ordinary, the teardown or the build one, over the root's port.
const ROOT_TRANSPORT = '  const transport = (build !== null ? (p) => createBuildWriteTransport(p, build) : teardown ? createTeardownWriteTransport : createWriteTransport)({ ...transportParts, http: port });';
// The write root's port, as written: the host's method read once (`hostSend`), invoked once on the host's port inside the
// frame of the call's logical send (`framed`), then counted.
const ROOT_SEND = '  const port = Object.freeze({ ...own, send: (call) => tracked(framed(call, () => Reflect.apply(hostSend, http, [call])), call) });';
// The frame, as written: the slot's identity taken and the slot emptied at the port's entry, the frame for this call alone,
// the send once (`go`, the host's method on its port), the frame before it put back whatever the send did; and the evidence's
// reader, which answers a frame's identity only for the frame's own call, once, and touches nothing else.
const FRAMED = '  const framed = (call, go) => {\n    const offer = pending.offer;\n    pending.offer = null;\n    const prior = frame;\n    frame = offer === null ? null : { call, offer };\n    try {\n      return go();\n    } finally {\n      frame = prior;\n    }\n  };\n';
const TAKE = '  const take = (call) => {\n    if (frame === null || frame.call !== call) return null;\n    const { offer } = frame;\n    frame = null;\n    return offer;\n  };\n';

// The values a module calls the functions of another through that are not a `require` binding: instances the module makes of
// another module's factory (gate-run.js and final-leave.js `creates`, `themes`, final-leave.js `counts`), a send handle (create-facets.js
// `admission.inSet.m`), and a module's own namespace object (scope-lineage.js `Lineage`). The functions a module takes by
// name from the object a required factory answers (gate-run.js `const { still, commit } = createFinalLeave(...)`) are read
// from the source, as the factory's module's (`bindingsOf`).
const INSTANCES = {
  [GATE]: { creates: 'create-facets.js', themes: 'theme-facets.js' },
  [FINAL]: { creates: 'create-facets.js', themes: 'theme-facets.js', counts: 'refusal-count.js' },
  'create-facets.js': { 'admission.inSet.m': 'managed-create-set.js' },
  '../context/scope-lineage.js': { Lineage: '../context/scope-lineage.js' },
};
// The functions a module is handed by the module that makes it, by the name its maker passes them under: final-leave.js is
// made by gate-run.js (`createFinalLeave({ ..., handoffRefused })`), so its `handoffRefused` is gate-run.js's.
const MAKERS = { [FINAL]: [GATE, 'createFinalLeave'] };
// Methods of the language's own values called on the gate's data (a string's code units, a byte view test).
const LANGUAGE = new Set(['charCodeAt', 'isView']);
// The steps that PREPARE a call (its bytes, its header form, its normalised headers): made before the hand-off's callbacks,
// never reached after its last check.
const PREPARING = /#(portCallOf|encodeUtf8|requestHeaders|requestTarget|normalizedHeaders|canonicalHeaders|readOnce|headerCopy)$/;

// The `require` bindings of a module: `const X = require('./y.js')` (X.f is y.js's f) and `const { a, b } = require('../y.js')`
// (a is y.js's), each resolved to a path relative to engine/gates as the helpers read it.
function bindingsOf(file, read) {
  const src = read(file);
  const where = (spec) => path.relative(path.join(PLUGIN_ROOT, 'engine', 'gates'), path.join(PLUGIN_ROOT, 'engine', 'gates', path.dirname(file), spec)).split(path.sep).join('/');
  const named = new Map();
  const spaces = new Map(Object.entries(INSTANCES[file] || {}));
  for (const m of src.matchAll(/const (\w+) = require\('([^']+)'\)/g)) spaces.set(m[1], where(m[2]));
  for (const m of src.matchAll(/const \{([^}]+)\} = require\('([^']+)'\)/g)) {
    for (const n of m[1].split(',')) { const name = n.trim().split(':').pop().trim(); if (name) named.set(name, where(m[2])); }
  }
  if (MAKERS[file]) {
    const [maker, factory] = MAKERS[file];
    const made = read(maker).match(new RegExp(`${factory}\\(\\{([^}]+)\\}\\)`));
    for (const n of made ? made[1].split(',') : []) { const name = n.trim(); if (/^\w+$/.test(name)) named.set(name, maker); }
  }
  for (const m of src.matchAll(/const \{([^}]+)\} = (\w+)\(/g)) {
    if (!named.has(m[2])) continue;
    for (const n of m[1].split(',')) { const name = n.trim(); if (name) named.set(name, named.get(m[2])); }
  }
  return { named, spaces };
}
// The outside points a call written in `file` reaches (`<file>: <fn> > <callee>`), transitively through engine functions:
// an await, or a call that resolves to no engine function. [] when what it calls is the gate's own pure code.
function reaches(file, callee, read = sourceOf, seen = new Set(), from = '(path)') {
  if (callee.startsWith('await ')) return [`${file}: ${from} > ${callee}`];
  const parts = callee.split('.');
  const name = parts.pop();
  const on = parts.join('.');
  const { named, spaces } = bindingsOf(file, read);
  let next = null;
  if (!on && functionsOf(file, read).has(name)) next = [file, name];
  else if (!on && named.has(name)) next = [named.get(name), name];
  else if (on && spaces.has(on)) next = [spaces.get(on), name];
  else if (on && LANGUAGE.has(name)) return [];
  if (!next || !functionsOf(next[0], read).has(next[1])) return [`${file}: ${from} > ${callee}`];
  const id = next.join('#');
  if (seen.has(id)) return [];
  seen.add(id);
  return pointsIn(next[0], next[1], read).flatMap((c) => reaches(next[0], c, read, seen, next[1]));
}

// Every way the path can be broken, as words; [] when it holds. `read` reads a module's source (a planted edit reads a copy).
function pathFaults(read = sourceOf) {
  const faults = [];
  const awaits = (points) => points.filter((p) => p.startsWith('await '));
  // The decision itself (the session's request, the gate's handoff and its checks): nothing awaited between the request
  // reaching the session and the gate's `leave`, so what was decided is what is prepared in the same turn.
  for (const [file, fn] of [[RUN, 'request'], [GATE, 'handoff'], [GATE, 'checkHandoff'], [FINAL, 'rechecked']]) {
    const waited = awaits(pointsIn(file, fn, read));
    if (waited.length) faults.push(`${fn} awaits: ${waited}`);
  }
  // run-transport.js gatedSend: decide, prepare, leave — nothing between preparing and leaving, nothing awaited.
  const sent = pointsIn(RUN, 'gatedSend', read);
  if (awaits(sent).length) faults.push(`gatedSend awaits: ${awaits(sent)}`);
  const prep = sent.indexOf('legacy.prepare');
  if (prep < 0 || sent[prep + 1] !== 'decided.leave') faults.push(`gatedSend: after preparing, ${sent[prep + 1]} before the gate's leave`);
  if (sent.filter((p) => p === 'decided.leave').length !== 1) faults.push('gatedSend: the decision is left more than once');
  if (!/takeGate\([^;]*legacy\.sendPrepared(?:, \w+)?\)/.test(read(RUN))) faults.push('openSession: the gate does not capture the session\'s prepared send');
  // gate-run.js handoff, for a decided consumer: the expected port call made at the decision, none of the gate's rechecks.
  const hand = pointsIn(GATE, 'handoff', read);
  const decidedAt = hand.indexOf('sender.decided');
  if (decidedAt < 0 || hand.indexOf('portCallOf') < 0 || hand.indexOf('portCallOf') > decidedAt) faults.push('handoff: the expected port call is not made at the decision');
  if (hand.slice(0, decidedAt).includes('rechecked')) faults.push('handoff: the gate\'s rechecks run at the decision, before the call is prepared');
  // run-transport.js finalWord: `asks` (its callbacks: the policy, the observers), `decides` (a write's final decision: the
  // policy alone, again) and `holds` (only pure reads, its refusals).
  if (!read(RUN).includes('      return Object.freeze({ asks, decides, holds });')) faults.push('finalWord: it is not its callbacks, its final decision and its pure reads');
  const asks = pointsIn(RUN, 'asks', read);
  if (!asks.includes('admitSend') || !asks.includes('observe') || awaits(asks).length) faults.push(`asks: ${asks.join(', ')}`);
  const decides = pointsIn(RUN, 'decides', read);
  if (decides.join() !== 'admitSend,scopeOf') faults.push(`decides: ${decides.join(', ')}`);
  const holds = pointsIn(RUN, 'holds', read);
  for (const p of holds) {
    if (p === 'makeError' || p === 'life.signal.isCancelled') continue; // its refusal; the run's cancel signal, a read
    const reached = reaches(RUN, p, read, new Set(), 'holds');
    if (reached.length) faults.push(`holds: ${p} reaches ${reached}`);
  }
  // final-leave.js commit: the consumer's callbacks, then the gate's, then at once the block — the consumer's pure reads, the
  // run's last checks, only the gate's pure code (comparing, never preparing) — and the send LAST.
  // commit runs the callbacks and then enters the block (`sealed`) at once: directly after the gate's rechecks, or as the leave
  // the dispatch facets' pass (`passed`) calls — whose callbacks are the gate's rechecks and the run's last checks, then the
  // facets' own (their marks; a mark that awaits hands back for another pass, rechecked anew).
  const commit = pointsIn(FINAL, 'commit', read);
  if (awaits(commit).length) faults.push(`commit awaits: ${awaits(commit)}`);
  const asked = commit.indexOf('word.asks');
  if (asked < 0 || commit.indexOf('rechecked') < asked) faults.push('commit: the consumer\'s callbacks are not asked before the gate\'s');
  // A write's final decision: after the consumer's observers, before the gate's pins — so both decide on what an observer did.
  const decided = commit.indexOf('word.decides');
  if (decided < asked || commit.lastIndexOf('word.decides') !== decided || commit.indexOf('rechecked') < decided) faults.push('commit: a write is not decided after its observers and before the pins');
  const lastCallback = Math.max(commit.lastIndexOf('word.asks'), commit.lastIndexOf('word.decides'));
  if (commit.slice(lastCallback + 1).filter((p) => !['shown', 'd.copy'].includes(p)).join() !== 'passed,sealed,rechecked,sealed') {
    faults.push(`commit: the block of checks does not follow the last callback (${commit.slice(lastCallback + 1)})`);
  }
  const pass = pointsIn(FINAL, 'passed', read);
  if (pass.join() !== 'word.decides,shown,d.copy,rechecked,still,facets.send,attemptReply,leave') faults.push(`passed: ${pass.join(', ')}`);
  const sealed = pointsIn(FINAL, 'sealed', read);
  if (awaits(sealed).length) faults.push(`commit awaits: ${awaits(sealed)}`);
  if (sealed[0] !== 'word.holds' || sealed[1] !== 'still') faults.push(`commit: the block of checks does not follow the last callback (${sealed.slice(0, 2)})`);
  if (sealed[sealed.length - 1] !== 'send' || sealed.filter((p) => p === 'send').length !== 1) faults.push(`commit: the captured send is not its one last call (${sealed.join(', ')})`);
  // The books after every check: a check after them would refuse a request the run already counted as left.
  if (sealed[sealed.length - 2] !== 'heldLeave' || sealed.filter((p) => p === 'heldLeave').length !== 1) faults.push(`commit: the held books are not the last step before the send (${sealed.slice(-3).join(', ')})`);
  const visited = new Set();
  for (const p of sealed.slice(2, -2)) {
    if (PREPARING.test(`#${p}`)) faults.push(`commit: prepares after the last check (${p})`);
    const reached = reaches(FINAL, p, read, visited, 'sealed');
    if (reached.length) faults.push(`commit: ${p} between the last check and the send reaches ${reached}`);
  }
  const prepares = [...visited].filter((id) => PREPARING.test(id));
  if (prepares.length) faults.push(`commit: prepares after the last check (${prepares.join(', ')})`);
  // final-leave.js heldLeave: the stores' holds, and inside them the run's last checks, the books and the send — nothing else.
  // On a decided request of a run given the root's slot, the send leaves with the admission's identity in the slot, put back
  // after it whatever it did; still one send, no callback and no await, and the port's acceptance counted after the hold.
  const held = pointsIn(FINAL, 'heldLeave', read);
  if (held.join() !== 'holdThrough,creates.fences,word.holds,still,handedOff') faults.push(`heldLeave: ${held.join(', ')}`);
  if (!read(FINAL).replace(/\r\n/g, '\n').includes('() => {\n      if (word !== null) word.holds(prepared);\n      still(d.admission);\n      handedOff(conn, d, req, o);\n      if (pending === null || prepared === null) return send();\n      const prior = pending.offer;\n      pending.offer = d.admission.offer;\n      try {\n        return send();\n      } finally {\n        pending.offer = prior;\n      }\n    });\n    d.admission.accepted += 1;\n    return sent;\n  }')) faults.push('heldLeave: its hold is not the last checks, the books and the send, in that order, then the port\'s acceptance counted');
  // epoch-hold.js: one hold per store, its callback the hand-off; no other code that is not the gate's, nothing awaited.
  const holding = pointsIn(HOLD, 'step', read).filter((p) => !['fn', 'refuse', 'step'].includes(p));
  if (holding.join() !== 'store.holdEpoch' || pointsIn(HOLD, 'holdThrough', read).join() !== 'step') faults.push(`holdThrough: ${holding.join(', ')}`);
  // gate-run.js the fence's leave: the held books, then the socket, once.
  const leave = pointsIn(GATE, 'leave', read);
  if (leave.join() !== 'heldLeave,go') faults.push(`the fence's leave: ${leave.join(', ')}`);
  for (const r of reaches(FINAL, 'handedOff', read)) faults.push(`handedOff reaches ${r}`);
  // legacy-request.js sendPrepared -> sendCall: the port's send, entered before any await; one sender.
  const handed = pointsIn(LEGACY, 'sendPrepared', read);
  if (handed.join() !== 'sendCall') faults.push(`sendPrepared: ${handed.join(', ')}`);
  const call = pointsIn(LEGACY, 'sendCall', read);
  // `answerOf(await port.send(call), flags, call)`: answerOf is read first but called only with the port's outcome.
  if (call.join() !== 'answerOf,await port.send,port.send') faults.push(`sendCall: ${call.join(', ')}`);
  // legacy-request.js: `port` is the http port taken once (takeHttp), never another object.
  const legacy = read(LEGACY);
  if (!legacy.includes('const taken = takeHttp(host && host.http);') || !legacy.includes('const port = taken.port;') || (legacy.match(/\bport\s*=[^=>]/g) || []).length !== 1) {
    faults.push('createLegacyRequest: its port is not the http port it took');
  }
  // http.js takeHttp: the taken port's `send` is the method read once (takeMethod), kept as read in either shape.
  const taking = read(HTTP_PORT);
  if (!taking.includes("const send = takeMethod(port, 'send', 'http', problems);") || (taking.match(/\bsend\s*=[^=>]/g) || []).length !== 1
    || (taking.match(/tokens: taken\.port, send \}\);|idleTimeout, send \}\);/g) || []).length !== 2) {
    faults.push('takeHttp: the port\'s send is not the method it read');
  }
  // shape.js takeMethod -> bindMethod: the method read, bound to the port it was read from; and bindMethod calls it once, with
  // nothing before or after it (no await, no callback, no second invocation).
  if (!/return bindMethod\(fn, port\);\n\}/.test(read(SHAPE).replace(/\r\n/g, '\n'))) faults.push('takeMethod: it does not answer the method it read, bound');
  const binding = pointsIn(SHAPE, 'bindMethod', read);
  if (binding.length) faults.push(`bindMethod: ${binding.join(', ')} beside the captured method`);
  const bound = read(SHAPE).split(/\r?\n/).filter((line) => /\bbindMethod\s*=/.test(line));
  if (bound.length !== 1 || bound[0] !== BIND_METHOD) faults.push(`bindMethod: not one invocation of the captured method (${bound.join(' | ')})`);
  // write-root.js: on the write root's route, the port the session takes is the root's — made once over the host's port,
  // its `send` the host's method read ONCE as the root was made, invoked once on the host's port with nothing before it
  // (no await, no callback, no getter read again, no check that would follow the books), and only then counted in flight.
  const root = read(ROOT).replace(/\r\n/g, '\n');
  if (!root.includes('  const own = { ...http };\n  const hostSend = own.send;\n') || (root.match(/\bhostSend\s*=[^=>]/g) || []).length !== 1) faults.push('the write root: its send is not the host\'s method read once');
  const applied = root.split(/\r?\n/).filter((line) => line.includes('Reflect.apply('));
  if (applied.length !== 1 || applied[0] !== ROOT_SEND) faults.push(`the write root: its port's send is not one invocation of the host's method (${applied.join(' | ')})`);
  const rootSend = pointsIn(ROOT, 'send', read);
  if (rootSend.join() !== 'tracked,framed') faults.push(`the write root's send: ${rootSend.join(', ')}`);
  // The frame around the host's method: its one call is `go`, the send, called once in the whole module; the reader calls nothing.
  if (!root.includes(FRAMED) || (root.match(/\bgo\(\)/g) || []).length !== 1) faults.push('the write root: its frame is not the slot taken at entry, the one send and the frame put back');
  const framing = pointsIn(ROOT, 'framed', read);
  if (framing.join() !== 'go') faults.push(`the write root's frame: ${framing.join(', ')}`);
  if (!root.includes(TAKE)) faults.push('the write root: its reader does not answer the frame\'s identity for its own call alone, once');
  const reader = pointsIn(ROOT, 'take', read);
  if (reader.length) faults.push(`the write root's reader: ${reader.join(', ')}`);
  // One construction, the ordinary, the teardown or the build transport (run-transport.js), and each is made over the root's port.
  if ((root.match(/WriteTransport\)?\(\{/g) || []).length !== 1 || !root.includes(ROOT_TRANSPORT)) faults.push('the write root: its transport does not take the root\'s port');
  return faults;
}

test('the path to the port: from the gate\'s decision to the port\'s send, only the gate\'s own pure code after the last check, the send last and once, nothing awaited', () => {
  assert.deepEqual(pathFaults(), []);
});

// Each plant edits one module's source and must be caught (by name, so a plant that no longer applies fails too). Sources are
// read with LF line ends, whatever the checkout wrote.
const lf = (file) => sourceOf(file).replace(/\r\n/g, '\n');
const PLANTS = {
  'an await in the decision': [GATE, '    const d = checkHandoff(conn, req);', '    await 0;\n    const d = checkHandoff(conn, req);', /handoff awaits/],
  'an await before the books': [FINAL, '    return heldLeave(conn, d, req, o, marked, () => send(prepared), word, prepared);', '    await 0;\n    return heldLeave(conn, d, req, o, marked, () => send(prepared), word, prepared);', /commit awaits/],
  'a callback between the facets\' pass and the block': [FINAL, ' => attemptReply(d.admission, () => leave(o, marked))', ' => attemptReply(d.admission, () => { d.admission.onLeave(o); return leave(o, marked); })', /passed: word\.decides, shown, d\.copy, rechecked, still, facets\.send, attemptReply, d\.admission\.onLeave, leave/],
  'the facets run before the run\'s last checks': [FINAL, '    still(d.admission);\n    const again', '    const again', /passed: word\.decides, shown, d\.copy, rechecked, facets\.send/],
  'the block skipped on the facets\' route': [FINAL, '(o, marked = []) => sealed(conn, d, expected, req, prepared, word, send, o, marked), word);', '(o, marked = []) => heldLeave(conn, d, req, o, marked, () => send(prepared)), word);', /commit: the block of checks does not follow the last callback \(.*passed,heldLeave/],
  'a callback after the last check': [FINAL, '    still(d.admission);\n    if (!sameBody', '    still(d.admission);\n    d.admission.onLeave(prepared);\n    if (!sameBody', /commit: d\.admission\.onLeave between the last check/],
  'a check moved after the bookkeeping': [FINAL, '      still(d.admission);\n      handedOff(conn, d, req, o);\n', '      handedOff(conn, d, req, o);\n      still(d.admission);\n', /heldLeave: holdThrough, creates\.fences, word\.holds, handedOff, still/],
  'a store call between the hold and the books': [FINAL, '      still(d.admission);\n      handedOff(conn, d, req, o);\n', '      d.admission.store.refresh();\n      still(d.admission);\n      handedOff(conn, d, req, o);\n', /heldLeave: holdThrough, creates\.fences, word\.holds, d\.admission\.store\.refresh/],
  'the session\'s reads dropped from the stores\' hold': [FINAL, '      if (word !== null) word.holds(prepared);\n', '', /heldLeave: holdThrough, creates\.fences, still, handedOff/],
  'a write\'s policy not asked again when a pass is handed back': [FINAL, '    if (carry !== null && word !== null && !READS.has(d.admission.method)) word.decides(shown(d.copy()));\n', '', /passed: rechecked, still, facets\.send/],
  'an outside call in the epoch hold': [HOLD, '    let ran = false;', '    store.refresh();\n    let ran = false;', /holdThrough: store\.refresh, store\.holdEpoch/],
  'a second sender in the hand-off': [FINAL, '        return send();\n      } finally', '        send();\n        return send();\n      } finally', /heldLeave: its hold is not the last checks, the books and the send/],
  'the port\'s acceptance counted under the hold': [FINAL, '        return send();\n      } finally {\n        pending.offer = prior;\n      }\n    });\n    d.admission.accepted += 1;\n', '        d.admission.accepted += 1;\n        return send();\n      } finally {\n        pending.offer = prior;\n      }\n    });\n', /heldLeave: its hold is not the last checks, the books and the send/],
  'the send\'s identity put in the slot before the books': [FINAL, '      handedOff(conn, d, req, o);\n      if (pending === null || prepared === null) return send();\n      const prior = pending.offer;\n      pending.offer = d.admission.offer;\n', '      const prior = pending === null ? null : pending.offer;\n      if (pending !== null) pending.offer = d.admission.offer;\n      handedOff(conn, d, req, o);\n      if (pending === null || prepared === null) return send();\n', /heldLeave: its hold is not the last checks, the books and the send/],
  'the slot not put back after the send': [FINAL, '      try {\n        return send();\n      } finally {\n        pending.offer = prior;\n      }\n', '      return send();\n', /heldLeave: its hold is not the last checks, the books and the send/],
  'a callback as the slot is put back': [FINAL, '        pending.offer = prior;\n', '        pending.offer = prior;\n        d.admission.onLeave(o);\n', /heldLeave: holdThrough, creates\.fences, word\.holds, still, handedOff, d\.admission\.onLeave/],
  'an outside call in the books': [FINAL, '    admission.sends += 1;', '    admission.sends += 1;\n    admission.notify(o);', /handedOff reaches final-leave\.js: handedOff > admission\.notify/],
  'a second sender at the fence': [GATE, '      return go(o);', '      go(o);\n      return go(o);', /the fence's leave: heldLeave, go, go/],
  'an observer between preparing and leaving': [RUN, '        const left = decided.leave(prepared, finalWord(req, prepared));', '        observe(prepared);\n        const left = decided.leave(prepared, finalWord(req, prepared));', /after preparing, observe before/],
  'a callback in the final word\'s reads': [RUN, '        if (unsigned(authorizationOf(prepared.headers), bearer))', '        report(prepared);\n        if (unsigned(authorizationOf(prepared.headers), bearer))', /holds: report reaches/],
  'the policy asked in the final word\'s reads': [RUN, '      const holds = (prepared) => {', '      const holds = (prepared) => {\n        admitSend(scopeOf(prepared), prepared);', /holds: admitSend reaches/],
  'a write decided before its observers': [FINAL, '    if (word !== null) word.asks(shown(d.copy()));\n    if (word !== null && !READS.has(d.admission.method)) word.decides(shown(d.copy()));\n', '    if (word !== null && !READS.has(d.admission.method)) word.decides(shown(d.copy()));\n    if (word !== null) word.asks(shown(d.copy()));\n', /commit: a write is not decided after its observers/],
  'an observer in the final decision': [RUN, '      const decides = (facts) => { admitSend(scopeOf(req), facts); };', '      const decides = (facts) => { admitSend(scopeOf(req), facts); for (const observe of observers) observe(facts); };', /decides: admitSend, scopeOf, observe/],
  'a callback in the block of checks': [FINAL, '    if (word !== null) word.holds(prepared);', '    if (word !== null) word.holds(prepared);\n    rechecked(conn, d);', /commit: the block of checks does not follow the last callback/],
  'the gate\'s rechecks at the decision': [GATE, '      const expected = portCallOf(d.master);', '      rechecked(conn, d);\n      const expected = portCallOf(d.master);', /handoff: the gate's rechecks run at the decision/],
  'the expected call made at the hand-off': [FINAL, '    const changed = portCallChange(expected, prepared);', '    const changed = portCallChange(portCallOf(d.master), prepared);', /commit: prepares after the last check \(portCallOf/],
  'a normalisation after the last check': [FINAL, 'd.master.headers, d.normal);', 'd.master.headers, normalizedHeaders(d.master.headers, handoffRefused));', /commit: prepares after the last check/],
  'an encoding inside the comparison': [SNAPSHOT, '  const bytes = expected.body;', '  const bytes = encodeUtf8(String(expected.body), UTF8_MODES.REPLACE);', /commit: prepares after the last check \(.*encodeUtf8/],
  'an await before the port': [LEGACY, '    return answerOf(await port.send(call), flags, call);', '    await Promise.resolve();\n    return answerOf(await port.send(call), flags, call);', /sendCall: await Promise\.resolve/],
  'a second sender of a prepared call': [LEGACY, '    prepared.delete(view);\n', '    prepared.delete(view);\n    port.send(held.call);\n', /sendPrepared: port\.send, sendCall/],
  'a send the gate did not capture': [RUN, 'legacy.sendPrepared, write)', 'legacy, write)', /does not capture the session's prepared send/],
  'an await in the port\'s forwarding helper': [SHAPE, BIND_METHOD, 'const bindMethod = (fn, receiver) => async (...args) => { await 0; return Reflect.apply(fn, receiver, args); };', /bindMethod: await 0/],
  'a callback in the port\'s forwarding helper': [SHAPE, BIND_METHOD, 'const bindMethod = (fn, receiver) => (...args) => { receiver.onSend(args); return Reflect.apply(fn, receiver, args); };', /bindMethod: receiver\.onSend/],
  'a second invocation in the port\'s forwarding helper': [SHAPE, BIND_METHOD, 'const bindMethod = (fn, receiver) => (...args) => (Reflect.apply(fn, receiver, args), Reflect.apply(fn, receiver, args));', /bindMethod: not one invocation/],
  'another port in the legacy request': [LEGACY, '  const port = taken.port;', '  const port = { send: (c) => taken.port.send(c) };', /its port is not the http port it took/],
  'a wrapped send in the taken port': [HTTP_PORT, "const send = takeMethod(port, 'send', 'http', problems);", "const send = ((m) => (c) => m(c))(takeMethod(port, 'send', 'http', problems));", /the port's send is not the method it read/],
  'an await in the write root\'s send': [ROOT, ROOT_SEND, ROOT_SEND.replace('send: (call) => tracked(framed(', 'send: async (call) => tracked(await framed('), /the write root: its port's send is not one invocation/],
  'the host\'s send read again in the write root\'s send': [ROOT, ROOT_SEND, ROOT_SEND.replace('Reflect.apply(hostSend, http', 'Reflect.apply(http.send, http'), /the write root: its port's send is not one invocation/],
  'a callback in the write root\'s send': [ROOT, ROOT_SEND, ROOT_SEND.replace('send: (call) => tracked(', 'send: (call) => { parts.onSend(call); return tracked(').replace(', call) });', ', call); } });'), /the write root's send: parts\.onSend, tracked/],
  'a check after the books in the write root\'s send': [ROOT, ROOT_SEND, ROOT_SEND.replace('send: (call) => tracked(', 'send: (call) => (ended ? Promise.reject(closedError()) : tracked(').replace(', call) });', ', call)) });'), /the write root's send: closedError, tracked/],
  'a second send in the write root\'s port': [ROOT, ROOT_SEND, ROOT_SEND.replace('send: (call) => tracked(', 'send: (call) => (Reflect.apply(hostSend, http, [call]), tracked(').replace(', call) });', ', call)) });'), /the write root: its port's send is not one invocation/],
  'the write root\'s port bypassed': [ROOT, ROOT_TRANSPORT, ROOT_TRANSPORT.replace('http: port', 'http'), /its transport does not take the root's port/],
  'the teardown transport made apart over the host\'s port': [ROOT, ROOT_TRANSPORT, `${ROOT_TRANSPORT}\n  if (teardown) createTeardownWriteTransport({ ...transportParts, http });`, /its transport does not take the root's port/],
  'a second send in the write root\'s frame': [ROOT, '      return go();\n', '      go();\n      return go();\n', /the write root's frame: go, go/],
  'an await in the write root\'s frame': [ROOT, '      return go();\n', '      return (async () => await go())();\n', /the write root: its frame is not/],
  'a callback in the write root\'s frame': [ROOT, '    pending.offer = null;\n', '    pending.offer = null;\n    parts.onSend(call);\n', /the write root's frame: parts\.onSend, go/],
  'the slot not emptied at the port\'s entry': [ROOT, '    pending.offer = null;\n    const prior = frame;\n', '    const prior = frame;\n', /the write root: its frame is not/],
  'the frame not put back after the send': [ROOT, '    } finally {\n      frame = prior;\n    }\n', '    } finally {\n    }\n', /the write root: its frame is not/],
  'the frame read for another call': [ROOT, '    if (frame === null || frame.call !== call) return null;\n', '    if (frame === null) return null;\n', /the write root: its reader does not answer/],
  'the frame read twice': [ROOT, '    const { offer } = frame;\n    frame = null;\n', '    const { offer } = frame;\n', /the write root: its reader does not answer/],
  'a callback in the evidence\'s reader': [ROOT, '    const { offer } = frame;\n', '    const { offer } = frame;\n    parts.onTake(call);\n', /the write root's reader: parts\.onTake/],
};
for (const [name, [file, from, to, caught]] of Object.entries(PLANTS)) {
  test(`the path to the port, negative control: ${name} is caught`, () => {
    const src = lf(file);
    assert.ok(src.includes(from), `the plant still applies to ${file}`);
    const faults = pathFaults((f) => (f === file ? src.replace(from, to) : lf(f)));
    assert.ok(faults.some((f) => caught.test(f)), `caught: ${JSON.stringify(faults)}`);
  });
}
