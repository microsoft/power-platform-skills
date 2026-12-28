'use strict'; // @test area=architecture layer=unit kind=guard
// EVERY REFUSAL SITE OF A READ SESSION REACHES THE SESSION'S FAULT SINK — derived from the source, so a refusal added later without
// the sink fails here. A read session (gates/session-root.js) faults at the point of refusal (gates/session-fault.js), in any scope, a
// theme read scope's too; a caller that catches the rejection cannot turn it into a success.
//
// The inventory: the regions of the engine where a read session refuses a call, a request or a scope. In each, every `throw` and
// `Promise.reject(` is a SITE, and a site either hands back an error made by a SINK WRAPPER of its file (a wrapper whose definition,
// pinned below, tells the sink first) or is listed in EXEMPT with its kind:
//   funnelled   thrown inside a hook or a callee whose caller tells the sink — the funnel's text is pinned and must be present;
//   passed-on   a failure the client, the service or the SDK answered, handed on unchanged: the engine refused nothing (a server
//               failure is the feature code's to judge, as on the command line);
//   contract    a TypeError for a call no engine caller makes (a wrong argument type at construction): it fails the code that made it.
// The wiring that hands the sink to each component is pinned too (session-root.js), and the list is kept current: an EXEMPT entry or
// a pinned text that no longer matches the source fails, and so does a refusal added without a sink (the negative control).
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ENGINE = path.join(PLUGIN_ROOT, 'engine');
const read = (file) => fs.readFileSync(path.join(ENGINE, file), 'utf8').replace(/\r\n/g, '\n');

// Each region: [from, to) of the file's text, `to` the first occurrence after `from` (null: the end of the file).
const REGIONS = Object.freeze([
  { file: 'gates/session-root.js', from: 'async function prepareWith(root) {', to: '\n    }\n', sinks: ['fault.raise('] },
  { file: 'gates/session-root.js', from: '    function themeReadsOf(record, root, made) {', to: 'return root.withScope(', sinks: ['fault.raise('] },
  { file: 'transport/read-only-session.js', from: 'function createCheckedTransport(', to: '\n  return Object.freeze({\n    client: checked,', sinks: ['tell(', 'closed(', 'refuse(', 'refuseRead('] },
  { file: 'transport/read-only-session.js', from: 'function readOnlyFacade(', to: '\nmodule.exports', sinks: ['closed(', 'no('] },
  { file: 'transport/run-transport.js', from: '  function takeGate(gate, admitCall, sink, send, writing) {', to: '\n  }\n', sinks: [] },
  // The fence answers its refusals (`return refused(…)`), so each of its `return`s is a site too: the send and a create pin's reply
  // excepted. The region holds the gated send and the session's final word too.
  { file: 'transport/run-transport.js', from: '    function request(req) {', to: '\n    let client;', sinks: ['tell(', 'refused('], returns: true },
  { file: 'context/scope-lineage.js', from: 'function bindView(', to: '\n}\n', sinks: ['refuse('] },
  { file: 'context/scope-lineage.js', from: 'function admitTicket(', to: '\nmodule.exports', sinks: [] },
  { file: 'context/scope-lineage.js', from: '  static take(handle, owner, attempt) {', to: '\n  }\n', sinks: [] },
  { file: 'gates/gate-run.js', from: '  function viewOf(lineage, clients, derive) {', to: '      const child = L.childLineage(', sinks: ['told('] },
  { file: 'gates/gate-run.js', from: '  function admit(conn, scope, facts, carrier) {', to: '\n  }\n', sinks: [] },
  { file: 'gates/gate-run.js', from: '  function handoff(conn, req, carry, sender) {', to: '\n  }\n', sinks: [] },
  { file: 'gates/final-leave.js', from: '  function commit(conn, d, expected, req, prepared, word, send, facets = null) {', to: '\n  }\n', sinks: [] },
  { file: 'gates/final-leave.js', from: '  function sealed(conn, d, expected, req, prepared, word, send, o, marked) {', to: '\n  }\n', sinks: [] },
  { file: 'gates/gate-run.js', from: '  function checkHandoff(conn, req) {', to: '\n  }\n', sinks: [] },
  { file: 'gates/read-calls.js', from: 'function readCallsOf(', to: '\n}\n', sinks: [] },
  // A run its host signs: its typed refusals, its send's answer and its image check (host-signed-run.js `bindHostSigning`).
  { file: 'transport/host-signed-run.js', from: '  const run = {', to: '\n  };\n', sinks: [] },
]);

// The texts a sink wrapper or a funnel is made of: each must be in its file as written.
const PINNED = Object.freeze([
  // The wiring: one fault per invocation, handed to every component that refuses.
  { file: 'gates/session-root.js', text: 'createGateRun({ issue: issueGate, onRefused: fault.raise })' },
  { file: 'gates/session-root.js', text: 'const sink = (scope, error) => fault.raise(error);' },
  { file: 'gates/session-root.js', text: 'gate: record.gateRun.connection(\'dataverse\'),\n        refused: sink,' },
  { file: 'gates/session-root.js', text: 'refusedRead: record.gateRun.refusedRead, refused: sink, entry: record.gateRun.entryRefusal })' },
  // The checked transport: every refusal is told, with its caller's scope, before it rejects.
  { file: 'transport/read-only-session.js', text: 'const tell = (options, error) => { if (sink) sink(scopeOf(options), error); return Promise.reject(error); };' },
  { file: 'transport/read-only-session.js', text: 'const closed = (options) => tell(options, ' },
  { file: 'transport/read-only-session.js', text: 'return tell(options, error || makeError(WRITE_REFUSED' },
  { file: 'transport/read-only-session.js', text: 'return refuse(\'GET\', url, why, error, options);' },
  { file: 'transport/read-only-session.js', text: 'if (claimed.error) return refuseRead(url, snapshot.value, claimed.error.message, claimed.error);' },
  // The run's entry check answers its refusal untold; the checked transport tells it, as every refusal of its own.
  { file: 'transport/read-only-session.js', text: 'if (barred) return refuseRead(url, options, barred.message, barred);' },
  // The facade: `no` tells the sink and answers the error; a result it does not approve is refused through it (ownedCall's `refused`) -
  // but for an optional read's (`chain({ optional: true })`), whose caller is refused it untold and reads the data another way.
  { file: 'transport/read-only-session.js', text: 'const no = (error) => { if (refused) refused(error); return error; };' },
  { file: 'transport/read-only-session.js', text: 'const closed = () => no(makeError(SESSION_CLOSED' },
  { file: 'transport/read-only-session.js', text: 'const run = (target, args, onSettle, how, refusal = no) => tracker.run(() => ownedCall(() => Reflect.apply(target[0], target[1], args), makeError, onSettle, refusal, how));' },
  { file: 'transport/read-only-session.js', text: '}, rawRead, optional ? (error) => error : no);' },
  { file: 'transport/read-only-session.js', text: 'const unapproved = refused(makeError(RESULT_UNAPPROVED' },
  // The run transport: its fence tells each refusal; the gate's admission and its handoff check are funnelled to the same sink.
  { file: 'transport/run-transport.js', text: 'const tell = (req, error) => { if (sink) sink(scopeOf(req), error); return Promise.reject(error); };' },
  { file: 'transport/run-transport.js', text: 'const refused = (req, code, message) => tell(req, makeError(code, message));' },
  { file: 'transport/run-transport.js', text: 'try { return admit(scope, ...rest); } catch (error) { sink(scope, error); throw error; }' },
  { file: 'transport/run-transport.js', text: 'decided = gated.check(snap);\n      } catch (error) {\n        return tell(req, error);' },
  { file: 'transport/run-transport.js', text: 'const left = decided.leave(prepared, finalWord(req, prepared));\n        return hostSigns ? host.leave(left, (error) => tell(req, error)) : left;\n      } catch (error) {\n        return tell(req, error);' },
  { file: 'transport/run-transport.js', text: 'admitSend(scopeOf(req), { method: snap.method, url: snap.url, headers: snap.headers, body: snap.body });\n      } catch (error) {\n        return tell(req, error);' },
  // A view's refusal is told to `onRefusal`; the gate run tells it to the sink in ANY scope (no theme exemption), as it does a scope it
  // refuses to open and a handle it refuses to take.
  { file: 'context/scope-lineage.js', text: 'if (onRefusal) onRefusal(m, url, error);' },
  { file: 'gates/gate-run.js', text: 'const told = (error) => { if (onRefused) onRefused(error); return error; };' },
  // It first marks the refusal with the count of mutations its scope handed on (gates/refusal-count.js), which never throws.
  { file: 'gates/gate-run.js', text: 'const onRefusal = (method, url, error) => { counts.mark(error, lineage); themes.refusedAtView(lineage, method, url); told(error); };\n    const bindOpts = { track, attempt: currentAttempt, holds: holdsTicket, onRefusal, typed: typedRefusals };' },
  { file: 'gates/gate-run.js', text: 'try { return L.takeHandle(handle, owner, attempt); } catch (error) { throw told(error); }' },
  // A front (a gated session's client, a theme session's client) tells each refusal of its entry check to the run's sink; the
  // checked GET's refusing entry tells a missing verb to the session's.
  { file: 'gates/gate-run.js', text: 'const front = (client) => L.frontClient(client, owner, holdsTicket, told);' },
  { file: 'transport/read-only-session.js', text: 'refusingEntry(checked, (error) => { if (sink) sink(undefined, error); return error; })' },
  // A logical call the facade cannot open is refused through `no` (read-calls.js throws inside `calls.open()`).
  { file: 'transport/read-only-session.js', text: '      if (opened) opened.end(\'release\');\n      return Promise.reject(no(ownedFailure(error, makeError)));' },
]);

const EXEMPT = Object.freeze([
  { file: 'transport/read-only-session.js', line: 'throw new TypeError(\'createCheckedTransport:', kind: 'contract' },
  { file: 'transport/read-only-session.js', line: 'throw new TypeError(`createCheckedTransport:', kind: 'contract' },
  { file: 'transport/read-only-session.js', line: 'chains.failed(claimed);\n        throw failure;', kind: 'passed-on', why: 'the client answered a failure (a status, a reset): the engine refused nothing' },
  { file: 'transport/read-only-session.js', line: 'throw new TypeError(\'readOnlyFacade:', kind: 'contract' },
  { file: 'transport/read-only-session.js', line: 'throw makeError(SURFACE_UNAPPROVED', kind: 'contract', why: 'the facade is not made: the run fails to open, nothing is read' },
  { file: 'transport/read-only-session.js', line: 'throw missing(label);', kind: 'funnelled', why: 'at construction the run fails to open; in a call, `pick` runs inside the try whose catch is `no(...)`' },  { file: 'transport/read-only-session.js', line: 'if (found === undefined) throw missing(name);', kind: 'funnelled', why: 'a member where the SDK declares it (memberOf): at construction the run fails to open; in a call, `pick` runs inside the try whose catch is `no(...)`' },
  { file: 'transport/read-only-session.js', line: 'throw ownedFailure(error, makeError);', kind: 'passed-on', why: 'the SDK\'s own apiUrl threw' },
  { file: 'transport/read-only-session.js', line: 'if (sink) sink(scopeOf(options), error); return Promise.reject(error);', kind: 'funnelled', why: 'the wrapper itself: the sink is told first' },
  { file: 'transport/run-transport.js', line: 'throw new TypeError(', kind: 'contract' },
  { file: 'transport/run-transport.js', line: 'throw makeError(SESSION_CLOSED', kind: 'funnelled', why: 'the session\'s final word, asked inside the gate\'s physical hand-off, whose caller (the gated send) tells the sink' },
  { file: 'transport/run-transport.js', line: 'return Object.freeze({ asks, decides, holds });', kind: 'funnelled', why: 'the session\'s final word itself, handed to the gate\'s physical hand-off: what it throws is told by the gated send' },
  { file: 'transport/run-transport.js', line: 'throw makeError(DISPATCH_UNOBSERVED', kind: 'funnelled', why: 'as above' },
  { file: 'transport/run-transport.js', line: 'throw makeError(SIGNATURE_FOREIGN', kind: 'funnelled', why: 'as above' },
  { file: 'transport/run-transport.js', line: 'if (gated) return gatedSend(req, snap);', kind: 'funnelled', why: 'the gated send tells each refusal of its own (`tell`)' },
  { file: 'transport/run-transport.js', line: 'return hostSigns ? host.leave(left, (error) => tell(req, error)) : left;', kind: 'passed-on', why: 'the physical hand-off ends in the send: what it answers is the service\'s; a host-signed read\'s goes through host-signed-run.js `leave`, which first tells the sink each refusal of the signing (the binding, a 401, the image check)' },
  { file: 'transport/host-signed-run.js', line: 'throw keep(makeError(foreign', kind: 'funnelled', why: 'the image check, inside the session\'s final word (`asks`): kept, so the gated send tells it, or `leave` should it reject later' },
  { file: 'transport/host-signed-run.js', line: 'try { admit(image); } catch (error) { run.ended = true; throw keep(error); }', kind: 'funnelled', why: 'the read policy\'s check of a host-signed read\'s image: as above, and it ends the run (an image not the one admitted)' },
  { file: 'transport/run-transport.js', line: 'Nothing was booked.\n        return Promise.reject(error);', kind: 'passed-on', why: 'a body the transport cannot frame (neither text nor bytes), failed as the command line fails it: the engine refused nothing' },
  { file: 'transport/run-transport.js', line: 'catch (error) { sink(scope, error); throw error; }', kind: 'funnelled', why: 'told to the sink on the same line' },
  { file: 'transport/run-transport.js', line: 'return legacy(', kind: 'passed-on', why: 'the send itself: what it answers is the service\'s' },
  { file: 'context/scope-lineage.js', line: 'throw new TypeError(', kind: 'contract' },
  { file: 'context/scope-lineage.js', line: 'throw refused(\'a request was not', kind: 'funnelled', why: 'admitTicket/ticketLineage run inside the gate\'s admission and handoff check: run-transport.js tells the sink' },
  { file: 'context/scope-lineage.js', line: 'throw refused(`a request was not', kind: 'funnelled', why: 'as above' },
  { file: 'context/scope-lineage.js', line: 'throw refused(\'a scope was not opened', kind: 'funnelled', why: 'taking a handle: the gate run\'s withScope tells the sink (`told`)' },
  { file: 'context/scope-lineage.js', line: 'throw refused(`a ${handle.#facet} scope was not opened', kind: 'funnelled', why: 'as above' },
  { file: 'context/scope-lineage.js', line: 'return Promise.reject(error);', kind: 'funnelled', why: 'the view\'s `refuse`, after `onRefusal`' },
  { file: 'context/scope-lineage.js', line: 'throw e;', kind: 'passed-on', why: 'the client beneath the view threw: what it refused, it told' },
  { file: 'context/scope-lineage.js', line: 'Promise.reject(told(refused(', kind: 'funnelled', why: 'a front\'s refusal, or its refusing entry\'s: told on the same line (the run\'s `told`, gate-run.js; the checked GET\'s sink)' },
  { file: 'gates/gate-run.js', line: 'throw new TypeError(', kind: 'contract' },
  { file: 'gates/gate-run.js', line: 'throw refused(\'a request was not sent: its client sends through no fence', kind: 'funnelled', why: 'the admission runs inside the run transport\'s admitScope, which tells the sink' },
  { file: 'gates/gate-run.js', line: 'throw refused(\'a request was not sent: its call holds no claim', kind: 'funnelled', why: 'the admission runs inside the run transport\'s admitScope, which tells the sink' },
  { file: 'gates/gate-run.js', line: 'throw refused(\'a request was not sent: its call no longer holds its claim', kind: 'funnelled', why: 'as above' },
  { file: 'gates/gate-run.js', line: 'throw refused(\'a request was not sent: its body is bytes, and it was not admitted in the bytes mode', kind: 'funnelled', why: 'as above' },
  { file: 'gates/gate-run.js', line: 'if (unchecked) throw sendRefused(`it is not the request its front checked', kind: 'funnelled', why: 'as above' },
  { file: 'gates/gate-run.js', line: 'dispatches.release(admission);\n      throw e;', kind: 'funnelled', why: 'the admission\'s own facts refused (a header, a body): it runs inside the run transport\'s admitScope, which tells the sink' },
  { file: 'gates/gate-run.js', line: 'throw handoffRefused(', kind: 'funnelled', why: 'the handoff check runs inside the run transport\'s fence, whose catch tells the sink' },
  { file: 'gates/gate-run.js', line: 'throw counts.mark(handoffRefused(', kind: 'funnelled', why: 'as above: the handoff check, its refusal marked with its scope\'s count first (which never throws)' },
  { file: 'gates/gate-run.js', line: 'throw told(error);', kind: 'funnelled', why: 'told on the same line' },
  { file: 'gates/final-leave.js', line: 'throw new TypeError(', kind: 'contract' },
  { file: 'gates/final-leave.js', line: 'throw handoffRefused(', kind: 'funnelled', why: 'the physical hand-off runs inside the gated send\'s `decided.leave`, whose catch tells the sink' },
  { file: 'gates/read-calls.js', line: 'throw makeError(SESSION_CLOSED', kind: 'funnelled', why: '`calls.open()` runs inside the facade\'s try, whose catch is `no(...)`' },
]);

const isComment = (line) => /^\s*(\/\/|\*|\/\*)/.test(line);

// The sites of `text` (a file's source) in the regions of `file`: `{ line, at, expr }`, `expr` the text after `throw `/`Promise.reject(`.
function sitesOf(file, text) {
  const out = [];
  for (const region of REGIONS.filter((r) => r.file === file)) {
    const start = text.indexOf(region.from);
    assert.ok(start >= 0, `${file}: the region '${region.from}' is gone; the inventory is stale`);
    const end = region.to === null ? text.length : text.indexOf(region.to, start + region.from.length);
    assert.ok(end > start, `${file}: the region '${region.from}' has no end '${JSON.stringify(region.to)}'`);
    const body = text.slice(start, end);
    let offset = start;
    for (const line of body.split('\n')) {
      if (!isComment(line)) {
        for (const match of line.matchAll(region.returns ? /\bthrow\s+|\bPromise\.reject\(|\breturn\s+/g : /\bthrow\s+|\bPromise\.reject\(/g)) {
          out.push({ region, line, at: offset, expr: line.slice(match.index + match[0].length) });
        }
      }
      offset += line.length + 1;
    }
  }
  return out;
}

// What is NOT covered: each site whose expression is no sink wrapper's of its region and that no EXEMPT entry names.
function uncovered(file, text) {
  return sitesOf(file, text).filter((site) => {
    if (site.region.sinks.some((sink) => site.expr.startsWith(sink))) return false;
    // An entry may name more than its line (the line before it too), so it is matched in the text around the site.
    const around = text.slice(Math.max(0, site.at - 200), site.at + site.line.length);
    return !EXEMPT.some((entry) => entry.file === file && around.includes(entry.line) && site.line.includes(entry.line.split('\n').pop()));
  }).map((site) => `${file}: ${site.line.trim()}`);
}

const FILES = [...new Set(REGIONS.map((r) => r.file))];

test('every refusal site of a read session reaches the session fault sink (or is exempt, with its kind)', () => {
  const missing = FILES.flatMap((file) => uncovered(file, read(file)));
  assert.deepEqual(missing, [], 'a refusal that does not reach the sink');
});

test('the sink wrappers and funnels are as pinned, and every exemption still names a site', () => {
  for (const { file, text } of PINNED) assert.ok(read(file).includes(text), `${file}: '${text}' is gone`);
  for (const region of REGIONS) {
    assert.ok(sitesOf(region.file, read(region.file)).some((site) => site.region === region), `${region.file}: no site in '${region.from}'`);
  }
  for (const entry of EXEMPT) {
    assert.ok(['funnelled', 'passed-on', 'contract'].includes(entry.kind), entry.line);
    const text = read(entry.file);
    assert.ok(sitesOf(entry.file, text).some((site) => text.slice(Math.max(0, site.at - 200), site.at + site.line.length).includes(entry.line)), `${entry.file}: no site is '${entry.line}' any more`);
  }
  // No scope is exempt: the gate run tells every refusal of a view, a theme read scope's included.
  assert.doesNotMatch(read('gates/gate-run.js'), /themeScoped|if \(!themes\.[a-zA-Z]+\(lineage\)\) told/);
  assert.doesNotMatch(read('gates/session-root.js'), /const sink = \(scope, error\) => \{?\s*if/);
});

test('an optional read\'s unapproved result is the one refusal of the facade that is not told: every other call takes `no`', () => {
  const text = read('transport/read-only-session.js');
  const facade = text.slice(text.indexOf('function readOnlyFacade('));
  const handed = [...facade.matchAll(/\brun\((?:bound|target), args, /g)];
  assert.equal(handed.length, 4, 'the calls the facade makes');
  assert.equal((facade.match(/\(error\) => error\b/g) || []).length, 1, 'one of them can go untold');
  assert.match(facade, /const optional = options\.optional === true; if \(optional && \(calls === null \|\| calls\.optional !== true\)\) return null;/);
});

test('the negative control: a refusal added without the sink is found', () => {
  const file = 'transport/read-only-session.js';
  const text = read(file);
  const anchor = '      if (revoked) return closed(options);\n';
  assert.ok(text.includes(anchor));
  const edited = text.replace(anchor, `${anchor}      if (url === '') return Promise.reject(makeError(SESSION_CLOSED, 'refused, untold'));\n`);
  assert.deepEqual(uncovered(file, edited), [`${file}: if (url === '') return Promise.reject(makeError(SESSION_CLOSED, 'refused, untold'));`]);
  const facade = 'if (revoked) return Promise.reject(closed());';
  assert.deepEqual(uncovered(file, text.replace(facade, 'if (revoked) return Promise.reject(makeError(SESSION_CLOSED, \'x\'));')).length, 1);
});

// The safe answer names a faulted run's code from a closed list (errors.js SESSION_FAULT_CODES): every code a refusal site of the
// inventory's files makes is on it, so a refusal never reaches the safe answer as an unnamed SESSION_FAULTED by accident. The
// teardown's own codes (a cancel listener or an unsubscribe that failed) report a release, not a refused read: they are not faults.
test('every code a refusal site makes is on the closed list the safe answer names a fault by', () => {
  const { SESSION_FAULT_CODES } = require('../../../../../plugins/model-apps/engine/errors.js');
  const { SCOPE_REFUSED } = require('../../../../../plugins/model-apps/engine/context/scope-lineage.js');
  const { SESSION_ROOT_CODES } = require('../../../../../plugins/model-apps/engine/gates/session-admission.js');
  const TEARDOWN = ['SESSION_CANCEL_LISTENER_FAILED', 'SESSION_UNSUBSCRIBE_FAILED'];
  const files = ['transport/continuation-chain.js', 'transport/read-only-session.js', 'transport/read-policy.js', 'transport/run-transport.js', 'transport/host-signed-run.js'];
  const made = new Set([SCOPE_REFUSED, SESSION_ROOT_CODES.THEME_SCOPE_FOREIGN, 'SESSION_CLOSED']);
  for (const file of files) for (const [, code] of read(file).matchAll(/'((?:SESSION|READ)_[A-Z_]+)'/g)) if (!TEARDOWN.includes(code)) made.add(code);
  assert.ok(made.size >= 15, `found ${made.size} codes`);
  assert.deepEqual([...made].filter((code) => !SESSION_FAULT_CODES.includes(code)), []);
});
