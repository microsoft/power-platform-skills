'use strict';

// Keep branch names on the producer boundary, not inferred from a URL shared by several producers.
function markReach(trace, seam) {
  trace.push({ ev: 'reach', seam });
}

// The sentinels are queued before calling the producer. Comparing their turns detects a promise inserted between
// entering the scope and starting its send without using time or adding a promise to the observed call.
function callClock(trace) {
  let turn = 0;
  const tick = () => { if (++turn < 12) queueMicrotask(tick); };
  queueMicrotask(tick);
  return (event) => trace.push([event, turn]);
}

// The writer (host/sdk-build.js and the modules it was cut into) binds its dependencies at load in every part, so a fresh writer is the whole
// writer loaded again (helpers/fresh-writer.js): a fresh facade alone would hand back the parts as first loaded.
function fresh(file, during = (exports) => exports) {
  const writer = require('./fresh-writer.js');
  if (writer.writerFiles().includes(file)) return writer.loadWriterFresh(file, { during });
  const previous = require.cache[file];
  delete require.cache[file];
  try { return during(require(file)); } finally {
    if (previous) require.cache[file] = previous;
    else delete require.cache[file];
  }
}

// Install one candidate before the consumer loads and different one afterward. A getter also sees the
// difference between loading an export now and calling a reference to it captured earlier.
function binding(t, owner, name, hooks) {
  const descriptor = Object.getOwnPropertyDescriptor(owner, name);
  const trace = [];
  let latest = false;
  function candidate(version) {
    return function (...args) {
      trace.push([`call ${version}`, this]);
      return hooks.invoke(descriptor.value, this, args);
    };
  }
  const before = candidate('before');
  const after = candidate('after');
  Object.defineProperty(owner, name, {
    configurable: true, enumerable: true,
    get() {
      trace.push([`lookup ${latest ? 'after' : 'before'}`]);
      if (hooks.lookup) hooks.lookup(latest);
      return latest ? after : before;
    },
  });
  t.after(() => Object.defineProperty(owner, name, descriptor));
  return { trace, replace() { latest = true; } };
}

function measureCall(mark, real, receiver, args) {
  mark('scope');
  try {
    const value = Reflect.apply(real, receiver, args);
    mark('scope returned');
    return value;
  } catch (error) {
    mark('scope threw');
    throw error;
  }
}

// One id scheme for every unit that pins a producer seam: `<family>.<operation>[.<branch>]`, lower-case words joined by
// hyphens, e.g. `configuration.writer.rule-publication` or `dashboard.settle.unsent-copy-refused`.
const REACH_ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){1,2}$/;
function reachId(id) {
  if (typeof id !== 'string' || !REACH_ID.test(id)) throw new Error(`reach id "${id}" is not <family>.<operation>[.<branch>]`);
  return id;
}

// A recorded send's route below the API root, e.g. `POST /duplicaterules` from
// `https://contoso.crm.dynamics.com/api/data/v9.0/duplicaterules`.
const routeOf = (s) => `${s.method} ${String(s.url).replace(/^https?:\/\/[^/]+\/api\/data\/v9\.\d+/, '')}`;
const frameOf = ([file, fn]) => `${file}#${fn}`;
const fileOf = (frame) => frame.split('#')[0];
// A recorded file is the one a marker names, or — only while the fold is relaxed (helpers/fold-switch.js) — the file a FOLD_SPLITS part was
// cut out of: a recording made before host/sdk-build.js was cut into lib/build-writer/ names the facade for a frame a marker now names by its
// part. Read through the fold (record-route-oracle.js readFixture), that facade path arrives as '<split:scripts/host/sdk-build.js>' (the
// split recorded in fold-moves/U03.json), so both spellings of the origin are the same file. The function must still be the same. The
// integrator's strict run (MODEL_APPS_FOLD_STRICT=1) compares exactly, against recordings made after the cut.
// A marker names a module where it lives now; the recording, read through the fold, names it as foldProvenance does (a recorded move
// renamed, a recorded split's source or product as '<split:source>', e.g. scripts/host/genpage-sdk.js, whose pure half went to
// engine/features/app/genpage-sdk.js). So the marker's path is folded the same way before it is compared; the function after '#'
// is still compared exactly, and the producer's own source line still pins the file the marker names (exchangeOf).
const path = require('node:path');
const fold = require('./fold-switch.js');
// The same holds for a split recorded in scripts/tests/fold-moves/*.json: a binding left at its path and the port-taking part moved
// into engine/ (e.g. host/translation-labels.js and engine/verify/translation-labels.js, U09b2.json) both read as
// '<split:scripts/host/translation-labels.js>', so a marker that names the part matches the folded frame.
const foldedSplitOf = (file) => {
  const now = fold.readMoves().get(file) || file;
  const splits = fold.readSplits();
  return splits.has(now) ? `<split:${splits.get(now)}>` : null;
};
// A witness is wrapped where the producer is an export: for an engine module that exports only a factory, that is its Node binding
// (scripts/host/dashboard-reconcile.js composes engine/features/dashboards/dashboard-reconcile.js with the Node ports, and the
// recorder's reach witness wraps the binding's settleDeclaredDashboard). So a recorded binding file names the engine module it
// requires, e.g. `require('../../engine/features/dashboards/dashboard-reconcile.js')`; the function after '#' is still compared
// exactly. Only with the marker's `source` reader, which reads the binding to prove it.
const bindsTo = (recorded, wanted, source) => {
  if (!source || !recorded.startsWith('scripts/host/') || !wanted.startsWith('engine/')) return false;
  const spec = path.posix.relative(path.posix.dirname(recorded), wanted).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`require\\(['"]${spec}['"]\\)`).test(source(recorded));
};
const sameFile = (recorded, wanted, source) => {
  if (recorded === wanted || bindsTo(recorded, wanted, source)) return true;
  if (!fold.relaxed()) return false;
  if (recorded === fold.foldPath(wanted)) return true;
  const origin = fold.foldSplitOrigin(wanted, true);
  if (origin !== null && (recorded === origin || recorded === `<split:${origin}>`)) return true;
  return recorded.startsWith('<split:') && recorded === foldedSplitOf(wanted);
};
// A scope's `at` naming a file ('scripts/lib/x.js#fn'), with that file folded as the recording's is; an `at` naming no file
// ('sdk.createWebResource') as it is.
// A scope's `at` naming a file matches a recorded one of the same function in that file or in its Node binding (bindsTo).
const sameAt = (recorded, wanted, source) => wanted.includes('/') && wanted.includes('#') && recorded.includes('#')
  && recorded.slice(recorded.indexOf('#')) === wanted.slice(wanted.indexOf('#')) && sameFile(fileOf(recorded), fileOf(wanted), source);
const foldedAt = (at) => (at.includes('/') && at.includes('#') ? at.replace(/^[^#]+/, (file) => fold.foldPath(file)) : at);
// A frame matched only through the fold names a file other than the recorded one, so the function name alone would let the wrong part
// pass (any writer part that happens to hold a function of that name). With the marker's `source` reader, the file the marker names must
// itself declare the function, as `function fn(` / `async function fn(` or `const|let|var fn =`, or make it a member as `obj.fn =`
// or `fn: async (` / `fn: (` (V8 names such a frame after the member: engine/verify/verify-reader.js builds the reader's
// `base.existenceIds` and `findColumns: async (logical) =>` that way). An
// anonymous frame ('file#', e.g. the callback engine/features/web-resources/web-resource-reconcile.js hands runManagedCreate)
// declares no name; the producer's own file:line, which must be that witness's file and match its code (exchangeOf), is what pins it.
const declares = (source, file, fn) => {
  if (fn === '') return true;
  const name = fn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:\\bfunction\\s+${name}\\s*\\(|\\b(?:const|let|var)\\s+${name}\\s*=|\\.${name}\\s*=(?!=)|\\b${name}\\s*:\\s*(?:async\\b|function\\b|\\())`).test(source(file));
};
const sameFrame = (recorded, wanted, source) => recorded === wanted
  || (recorded.slice(recorded.indexOf('#')) === wanted.slice(wanted.indexOf('#')) && sameFile(fileOf(recorded), fileOf(wanted), source)
    && (!source || declares(source, fileOf(wanted), wanted.slice(wanted.indexOf('#') + 1))));
// `want` (frame strings, innermost first) appears in `frames` in that order, not necessarily adjacent: e.g.
// ['scripts/host/configuration-create-writer.js#sendCompiledRow', 'scripts/host/configuration-create-writer.js#publishNewRuleOnce'].
function framesInclude(frames, want, source) {
  let i = 0;
  for (const f of (frames || []).map(frameOf)) if (i < want.length && sameFrame(f, want[i], source)) i += 1;
  return i === want.length;
}

/**
 * The one causal exchange a route-oracle recording shows for a reach marker, or a thrown Error naming what is missing.
 * The recorder writes, for a producer scope the scenario opts in to, `{ev:'reach', n, at, within, by}` when it is entered and
 * `{ev:'reach-end', n, outcome, code?}` when it settles; each send carries `reach` (the open scope ids) and `from` (its own
 * nearest frames). A marker names its producer (`file:line`, whose source line must match `code`) and ONE typed witness:
 *   scope   { at, by?, threw? }  the send happened inside a scope entered at `at` from frames `by` (in order, innermost
 *                        first, gaps allowed; the first named frame is the producer's), and that scope then threw `threw`;
 *                        `within` on the marker names the direct factory caller that made the enclosing scope's receiver;
 *   frames  [ ... ]      the send's own stack holds these frames, in order, innermost first;
 *   halt    code         the scope threw `code` and the barrier quarantined it before it settled, with no write inside it.
 *   printed { words, text, cause?, causeOutcome? }  the producer's own words on stderr: the one trace of a producer that sends
 *                        nothing itself (a stop before any request, or the whole-build retry, which prints and waits). `words` is
 *                        a fixed piece of the producer's source line, so the line printed is that producer's and no other's;
 *                        exactly one stderr write holds it, and it matches `text`. `cause`: the last send answered before the
 *                        line matches it and answered `causeOutcome`, and every send before the line has its answer before
 *                        it (nothing is in flight when it prints). With `send`, the exchange is the first such send after it.
 * The producer's file must be the witness's own file (the scope's caller or the innermost witnessed frame), so a marker that
 * names a compiler, classifier, constant or wrapper fails. Exactly `count` (default 1) sends match, each with its answer.
 *   wire    true         the marker names no producer: its exchange is the one send on the wire that matches `send` (and
 *                        `body`), with its answer. For a write whose sender the recording cannot attribute (an SDK push the
 *                        engine route dispatches through its own run transport, whose frames name no producer file): what
 *                        stands in for the producer is the engine's own rule that a write with no ticket of the run is refused
 *                        unsent (build-root-shared-workspace.test.js) and its layer and import ratchets.
 */
function exchangeOf(lines, marker, { source } = {}) {
  const name = marker.id;
  const fail = (why) => { throw new Error(`${name}: ${why}`); };
  reachId(name);
  const w = marker.witness || {};
  if (w.wire && marker.producer !== undefined) fail('a wire witness names no producer');
  const [producerFile, producerLine] = String(marker.producer).split(':');
  if (source && !w.wire) {
    const text = source(producerFile);
    const line = text.split(/\r?\n/)[Number(producerLine) - 1];
    if (line === undefined || !marker.code.test(line)) fail(`${marker.producer} is not ${marker.code}: ${line}`);
  }
  const reaches = new Map(lines.filter((l) => l.ev === 'reach').map((l) => [l.n, l]));
  const ends = new Map(lines.filter((l) => l.ev === 'reach-end').map((l) => [l.n, l]));
  const scopeMatches = (r, w) => {
    if (!(r.at.endsWith(w.at) || r.at.endsWith(foldedAt(w.at)) || sameAt(r.at, w.at, source)) || (w.by && !framesInclude(r.by, w.by, source))) return false;
    const caller = reaches.get(r.within)?.createdBy?.[0];
    return !marker.within || (caller && sameFrame(frameOf(caller), marker.within, source));
  };
  if (w.halt) {
    const scopes = [...reaches.values()].filter((r) => scopeMatches(r, w.scope));
    if (scopes.length !== 1) fail(`${scopes.length} scopes at ${w.scope.at}`);
    const [scope] = scopes;
    if (!scope.at.startsWith(producerFile) && !scope.at.startsWith(`${fold.foldPath(producerFile)}#`) && !sameFile(fileOf(scope.at), producerFile, source) && !sameFile(fileOf(frameOf(scope.by[0])), producerFile)) fail(`the halting scope ${scope.at} is not ${producerFile}`);
    const end = ends.get(scope.n);
    if (!end || end.outcome !== 'threw' || end.code !== w.halt) fail(`scope ${scope.at} did not throw ${w.halt}`);
    const from = lines.indexOf(scope);
    const to = lines.indexOf(end);
    const held = lines.slice(from, to).filter((l) => l.ev === 'barrier' && l.act === 'quarantine' && String(l.label).includes(`(${w.halt})`));
    if (!held.length) fail(`no quarantine of ${w.halt} before the scope settled`);
    const inside = lines.slice(from, to).filter((l) => l.ev === 'send' && !['GET', 'HEAD'].includes(l.method));
    if (inside.length) fail(`${inside.length} writes inside the halting scope`);
    return { scope, end, at: to, quarantine: held[0] };
  }
  if (w.printed) {
    const { words, text, cause, causeOutcome } = w.printed;
    if (source && !source(producerFile).split(/\r?\n/)[Number(producerLine) - 1].includes(words)) fail(`${marker.producer} does not print "${words}"`);
    const printed = lines.filter((l) => l.ev === 'stderr' && String(l.text).includes(words));
    if (printed.length !== 1) fail(`${printed.length} stderr writes hold "${words}"`);
    const [line] = printed;
    if (!text.test(line.text)) fail(`the printed line is not ${text}: ${JSON.stringify(line.text)}`);
    const at = lines.indexOf(line);
    if (cause) {
      const before = lines.slice(0, at);
      const unanswered = before.filter((l) => l.ev === 'send' && !before.some((a) => a.ev === 'answer' && a.op === l.op && a.call === l.call && a.attempt === l.attempt));
      if (unanswered.length) fail(`${unanswered.length} sends in flight when it printed (${routeOf(unanswered[0])})`);
      const lastAnswer = before.filter((l) => l.ev === 'answer').pop();
      const lastSend = lastAnswer && before.find((l) => l.ev === 'send' && l.op === lastAnswer.op && l.call === lastAnswer.call && l.attempt === lastAnswer.attempt);
      if (!lastSend || !cause.test(routeOf(lastSend))) fail(`the last answer before it is not of ${cause}`);
      const outcome = lastAnswer.lost ? 'lost' : lastAnswer.status;
      if (outcome !== causeOutcome) fail(`${routeOf(lastSend)} answered ${outcome}, not ${causeOutcome}`);
    }
    if (!marker.send) return [{ printed: line, at }];
    const send = lines.slice(at).find((l) => l.ev === 'send' && marker.send.test(routeOf(l)));
    if (!send) fail(`no send of ${marker.send} after it`);
    const sendAt = lines.indexOf(send);
    const answer = lines.slice(sendAt).find((l) => l.ev === 'answer' && l.op === send.op && l.call === send.call && l.attempt === send.attempt);
    const outcome = !answer ? 'none' : answer.lost ? 'lost' : answer.status;
    if (marker.outcome !== undefined && outcome !== marker.outcome) fail(`${routeOf(send)} answered ${outcome}, not ${marker.outcome}`);
    return [{ printed: line, send, answer, at: sendAt, outcome }];
  }
  const candidates = lines.filter((l) => l.ev === 'send' && marker.send.test(routeOf(l)) && (!marker.body || marker.body.test(l.body ? l.body.text || '' : '')));
  let witnessed;
  let witnessFile;
  if (w.wire) {
    witnessed = candidates;
    witnessFile = producerFile;
  } else if (w.scope) {
    const scopes = [...reaches.values()].filter((r) => scopeMatches(r, w.scope));
    const ids = new Set(scopes.map((r) => r.n));
    witnessed = candidates.filter((s) => (s.reach || []).some((n) => ids.has(n)));
    // `threw`: the scope the send went out in then failed with that code (a send answered, then classified as a stop).
    if (w.scope.threw) {
      for (const send of witnessed) {
        const n = send.reach.find((id) => ids.has(id));
        const end = ends.get(n);
        if (!end || end.outcome !== 'threw' || end.code !== w.scope.threw) fail(`scope ${w.scope.at} did not throw ${w.scope.threw}`);
      }
    }
    witnessFile = w.scope.at.includes('#') ? fileOf(w.scope.at) : w.scope.by && fileOf(w.scope.by[0]);
  } else if (w.frames) {
    witnessed = candidates.filter((s) => framesInclude(s.from, w.frames, source));
    witnessFile = fileOf(w.frames[0]);
  } else fail('names no witness');
  if (!sameFile(witnessFile, producerFile, source)) fail(`the witness is in ${witnessFile}, not the producer ${producerFile}`);
  const count = marker.count || 1;
  if (witnessed.length !== count) fail(`${witnessed.length} witnessed sends of ${marker.send} (want ${count}; ${candidates.length} on the wire)`);
  return witnessed.map((send) => {
    const at = lines.indexOf(send);
    const answer = lines.slice(at).find((l) => l.ev === 'answer' && l.op === send.op && l.call === send.call && l.attempt === send.attempt);
    const outcome = !answer ? 'none' : answer.lost ? 'lost' : answer.status;
    if (marker.outcome !== undefined && outcome !== marker.outcome) fail(`${routeOf(send)} answered ${outcome}, not ${marker.outcome}`);
    return { send, answer, at, outcome };
  });
}

module.exports = { markReach, callClock, fresh, binding, measureCall, REACH_ID, reachId, routeOf, exchangeOf };
