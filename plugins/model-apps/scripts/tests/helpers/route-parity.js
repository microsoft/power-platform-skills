'use strict';
// Holding a run on the engine build route to its committed route-oracle recording (helpers/route-oracle-recorder.js). A run under
// helpers/engine-route-preload.js carries one line the preload wrote (its witness) and leaves the witness file itself beside the
// recorder's own files; this module reads the witness, judges it, and takes exactly that one line out of the run's recording.
const fs = require('node:fs');
const path = require('node:path');

// The file the preload's witness is written to in the run's work folder.
const WITNESS = 'route-witness.json';
const { SLEEPS } = require('./route-parity-clock.js');
const { canonicalJson } = require('../../../engine/contract/canonical.js');
const { edgeProblems } = require('./engine-edges.js');

// The preload's own write, as the recorder's stream has it (normalized path, `<work>` being the run's work folder), e.g.
//   {"ev":"mark","op":"writeFileSync","path":"<work>/route-witness.json","data":{"text":"{\"route\":\"engine\",…}","bytes":…}}
const WITNESS_PATH = `<work>/${WITNESS}`;
const isWitnessLine = (line) => line.ev === 'mark' && line.op === 'writeFileSync' && line.path === WITNESS_PATH;

/** The witness a run left in its work folder, or null when it left none (a run that never reached its exit). */
function witnessOf(workDir) {
  const file = path.join(workDir, WITNESS);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/**
 * What is wrong with a run's witness. `selects` says whether the run's entry chooses a build route at all (the build command line does;
 * a standalone verify does not). The engine route is the product's own selection, so a selection that was handed a host (a test's
 * pin of today's route that leaked into an engine run) is caught, not trusted. `apply` is true for an
 * apply (whose sends must go through the root's port), false for a control (a plan, a preview, a standalone verify: no root port is
 * made, nothing selects the engine route, and a plan or a preview reads through the plan host's one port, constructing nothing of
 * today's route), or null to hold only that the selection and the ports agree. A missing witness is
 * a problem, never a pass: a run that left none proved nothing. A port made with no attempt through it is a root that loaded and sent
 * nothing, not an apply on the root. The witness's `edges` (who loaded the engine host, its parts and the build root) must show each
 * loaded once through its own edge; a run that made a root port loaded all three, and a run not selected onto the engine loaded none.
 */
function witnessProblems(witness, { apply, selects }) {
  if (!witness || typeof witness !== 'object' || !Array.isArray(witness.ports) || !Array.isArray(witness.selections)) return ['the run left no route witness'];
  const problems = [];
  const [selection, ...more] = witness.selections;
  if (more.length) problems.push(`the build host was selected ${witness.selections.length} times in one run`);
  if (!selects) {
    if (selection) problems.push('a run that chooses no build route selected a build host');
  } else if (selection && selection.named !== false) problems.push('the selection was handed a host: the run did not take the product\'s own selection');
  const route = selection ? selection.route : null;
  const attempts = witness.ports.reduce((n, p) => n + (Number.isInteger(p.attempts) ? p.attempts : 0), 0);
  if (apply === true && route !== 'engine') problems.push(`the apply was selected onto ${JSON.stringify(route)}, not the engine route`);
  if (apply === true && !attempts) problems.push(witness.ports.length ? 'the root\'s port was made but nothing was sent through it' : 'no root port was made: the apply ran off the root');
  if (apply === false && route === 'engine') problems.push('a control was selected onto the engine route');
  if (apply === false && witness.ports.length && route !== 'plan') problems.push(`a control made ${witness.ports.length} root port(s), with ${attempts} attempt(s)`);
  if (apply === null && witness.ports.length && route !== 'engine' && route !== 'plan') problems.push(`a run selected onto ${JSON.stringify(route)} made ${witness.ports.length} root port(s)`);
  // A plan or a preview on the plan host (host/build-plan-host.js): its one session's port carries every read, and today's ambient
  // build and az client are never made (helpers/engine-route-preload.js counts both as they are called).
  if (route === 'plan') {
    if (witness.ports.length !== 1) problems.push(`the plan host made ${witness.ports.length} port(s), not its one session's`);
    const made = witness.ambient;
    if (!made || typeof made !== 'object') problems.push('the witness counted no construction of today\'s client');
    else if (made.clients || made.builds) problems.push(`a run on the plan host made today's client ${made.clients} time(s) and today's build ${made.builds} time(s)`);
  }
  if (!Array.isArray(witness.edges)) return [...problems, 'the witness recorded no loads of the engine host, its parts or the root'];
  problems.push(...edgeProblems(witness.edges));
  const loaded = new Set(witness.edges.map((e) => e.target));
  if (route !== 'engine' && loaded.size) problems.push(`a run selected onto ${JSON.stringify(route)} loaded ${[...loaded].join(', ')}`);
  if (witness.ports.length && route !== 'plan' && !(loaded.has('parts') && loaded.has('root'))) problems.push('a root port was made without the engine host\'s make loading the parts and the root');
  return problems;
}

// THE PORT SNAPSHOT. The parity preload writes each root port's real record of its attempts to the evidence sidecar, once at the
// recorder's cut (before its SIGINT, which may end the process at once) and once at exit (engine-route-preload.js), e.g.
//   {"ev":"port-snapshot","at":"exit","pid":4242,"ports":[{"attempts":[{"attempt":1,"offer":1,"request":"GET /api/data/v9.0/x",
//     "accepted":true,"delivery":"flushed"}]}]}
// The run's Node sends (send lines with node:true, the recorder's bridge below the port) and the attempts the ports handed to Node
// (`request` not null) must pair one to one in order: each send its own attempt with the same method and target, each handed
// attempt its own send. An attempt never handed over is no send; a delivery of 'unknown' is no proof of none. The run's other sends
// (the recorder's own port: bootstrap and compatibility reads before and beside the root) are counted apart, never paired.
// Answers { problems, paired, other }. `witness` is the witness file the run left (witnessOf): the exit witness line must be its
// bytes, and its ports must be the ports' record at exit.
function portEvidenceProblems(text, evidence, { pid, witness: written = null }) {
  const lines = text.split('\n').slice(1).filter(Boolean).map((l) => JSON.parse(l));
  const problems = [];
  const snaps = (evidence || []).filter((e) => e.ev === 'port-snapshot');
  const cancel = lines.find((l) => l.ev === 'cancel');
  const killed = Boolean(cancel) && cancel.handled === false;
  const cuts = snaps.filter((s) => s.at === 'cut');
  const exits = snaps.filter((s) => s.at === 'exit');
  if (cuts.length !== (cancel ? 1 : 0)) problems.push(`${cuts.length} port snapshot(s) at the cut, for ${cancel ? 'a' : 'no'} cut`);
  if (exits.length !== (killed ? 0 : 1)) problems.push(`${exits.length} port snapshot(s) at exit, for a run that ${killed ? 'was killed' : 'exited'}`);
  if (snaps.some((s) => s.at !== 'cut' && s.at !== 'exit')) problems.push('a port snapshot taken elsewhere');
  for (const s of snaps) if (s.pid !== pid) problems.push(`a port snapshot from pid ${s.pid}, not the run's ${pid}`);
  const witness = lines.find(isWitnessLine);
  if (killed && witness) problems.push('a killed run wrote its exit witness');
  const final = exits[0] || cuts[0];
  if (!final || problems.length) return { problems, paired: 0, other: 0 };
  if (exits[0] && cuts[0]) {
    // A cut the process survived: what the ports held at the cut is where their record at exit begins.
    const same = (a, b) => a.attempt === b.attempt && a.offer === b.offer && a.request === b.request && a.accepted === b.accepted;
    const begins = cuts[0].ports.length <= exits[0].ports.length && cuts[0].ports.every((p, i) => p.attempts.every((a, j) => exits[0].ports[i].attempts[j] && same(a, exits[0].ports[i].attempts[j])));
    if (!begins) problems.push('the ports\' record at exit does not begin with their record at the cut');
  }
  if (exits[0]) {
    const counted = JSON.stringify(exits[0].ports.map((p) => ({ attempts: p.attempts.length, requests: p.attempts.map((a) => a.request) })));
    const digest = written ? require('node:crypto').createHash('sha256').update(JSON.stringify(written)).digest('hex') : null;
    if (!written || JSON.stringify(written.ports) !== counted || !witness || !witness.data || witness.data.sha256 !== digest) problems.push('the exit witness is not the ports\' record at exit');
  }
  const queues = final.ports.map((p) => p.attempts.filter((a) => a.request !== null));
  const next = queues.map(() => 0);
  let paired = 0;
  let other = 0;
  for (const l of lines) {
    if (l.ev !== 'send') continue;
    if (l.node !== true) { other += 1; continue; }
    const u = new URL(l.url);
    const request = `${l.method} ${u.pathname}${u.search}`;
    const port = queues.findIndex((q, i) => q[next[i]] && q[next[i]].request === request);
    if (port < 0) { problems.push(`a Node send no port attempt owns: ${request} (call ${l.call}, attempt ${l.attempt})`); continue; }
    next[port] += 1;
    paired += 1;
  }
  queues.forEach((q, i) => { for (const a of q.slice(next[i])) problems.push(`a port attempt no Node send carried: port ${i + 1} attempt ${a.attempt} ${a.request}`); });
  if (cancel) {
    // The cut: nothing sent or answered after it; a cut at a send leaves exactly that last send unanswered, a cut after an
    // acknowledgement leaves every send answered (its answer and the acknowledgement came before the cut).
    const at = lines.indexOf(cancel);
    if (lines.slice(at + 1).some((l) => l.ev === 'send' || l.ev === 'answer')) problems.push('a send or an answer after the cut');
    const key = (l) => `${l.op}#${l.call}#${l.attempt}`;
    const answered = new Set(lines.slice(0, at).filter((l) => l.ev === 'answer').map(key));
    const unanswered = lines.slice(0, at).filter((l) => l.ev === 'send' && !answered.has(key(l)));
    const sends = lines.slice(0, at).filter((l) => l.ev === 'send');
    const want = cancel.after ? [] : [sends[sends.length - 1]];
    if (JSON.stringify(unanswered) !== JSON.stringify(want)) problems.push(`the cut left ${unanswered.length} send(s) unanswered, not ${cancel.after ? 'none' : 'its last'}`);
  }
  return { problems, paired, other };
}

// THE LIKE BOUNDARY. Today's recorder writes a send where the SDK enters its port, synchronously; the engine's send line is the
// bridge's, written where the adapter hands the request to its connected socket (route-parity-node-request.js), a later turn — so
// a sibling read's offer can stand between an engine port's entry and its send with nothing having changed order. The parity
// preload observes each engine port's entry too (engine-route-preload.js `port-entry`: port, the port's own attempt number, the
// recorder offer whose context it ran in, and the stream lines written by then), and the comparison may place each engine Node
// send at its port's entry instead of its hand-over. Each entry is paired with its send by owning offer and physical attempt:
// the port's attempts the run handed to Node (the final port snapshot's `request`), taken per offer in attempt order, and the
// Node sends that offer owns, in stream order, one to one, each with the method and target its attempt was handed. An entry of
// no attempt, an attempt handed over with no entry, an unplaceable entry inside a held view call, or a pair whose request
// differs, throws.
// Answers op#call#attempt → the event position the send stands at (just before the first line written after its entry; entries
// at one position keep their entry order).
function entryPlaces(events, evidence, fail) {
  const entries = (evidence || []).filter((e) => e.ev === 'port-entry');
  const snaps = (evidence || []).filter((e) => e.ev === 'port-snapshot');
  const final = snaps.find((s) => s.at === 'exit') || snaps.find((s) => s.at === 'cut');
  if (!final) fail('port entries with no port snapshot to read them by', entries.length);
  const seen = new Set();
  const handed = new Map();
  entries.forEach((entry, seq) => {
    let e = entry;
    const key = `${e.port}#${e.attempt}`;
    if (seen.has(key)) fail('two entries of one port attempt', e);
    seen.add(key);
    // Inside a derived view's synchronous call the lines written so far are held and written in order once the call returns
    // (route-oracle-recorder.js `offer`), so the entry stands after them. A view call that reaches no inner offer is its own
    // offer, numbered only when the call returns (o 0 at the entry): its offer line is then written first, at exactly the line
    // the entry saw next, and the held lines after it. That line must be an offer, or the entry is refused rather than guessed:
    //   at 192, held 2, o 0  →  line 192 {"ev":"offer","o":18,…}  193 {"ev":"gate",…}  194 {"ev":"gate",…}  195 {"ev":"send","offer":18,…}
    if (e.held !== undefined && !Number.isInteger(e.held)) fail('a port entry inside a held view call of no offer', e);
    if (e.held !== undefined && !e.o) {
      const own = events[e.at - 1];
      if (!own || own.ev !== 'offer') fail('a port entry inside a held view call of no offer', e);
      e = { ...e, o: own.o, held: e.held + 1 };
    } else if (!e.o && e.o !== null) fail('a port entry of offer 0 outside a view call', e);
    const port = final.ports[e.port - 1];
    const a = port && port.attempts[e.attempt - 1];
    if (!a) fail('a port entry of no attempt the ports recorded', e);
    if (a.request === null) return;
    if (!handed.has(e.o)) handed.set(e.o, []);
    handed.get(e.o).push({ request: a.request, at: (e.at + (e.held || 0) - 1) - 0.5 + seq / 1e6 });
  });
  final.ports.forEach((p, i) => p.attempts.forEach((a) => { if (a.request !== null && a.offer !== null && !seen.has(`${i + 1}#${a.attempt}`)) fail('a handed attempt with no port entry', { port: i + 1, attempt: a.attempt }); }));
  const places = new Map();
  const next = new Map();
  for (const l of events) {
    if (l.ev !== 'send' || l.node !== true) continue;
    const queue = handed.get(l.offer) || [];
    const k = next.get(l.offer) || 0;
    const u = new URL(l.url);
    if (!queue[k] || queue[k].request !== `${l.method} ${u.pathname}${u.search}`) fail('a Node send no port entry of its offer\'s pairs with', { op: l.op, call: l.call, attempt: l.attempt, offer: l.offer, entry: queue[k] || null });
    next.set(l.offer, k + 1);
    places.set(`${l.op}#${l.call}#${l.attempt}`, queue[k].at);
  }
  for (const [o, queue] of handed) if ((next.get(o) || 0) !== queue.length) fail('a port entry no Node send of its offer\'s carried', { o, entries: queue.length, sends: next.get(o) || 0 });
  return places;
}

// The sleep trace a parity preload writes at exit (helpers/route-parity-clock.js), as the stream has it.
const SLEEPS_PATH = `<work>/${SLEEPS}`;
const isMarkOf = (where) => (line) => line.ev === 'mark' && line.op === 'writeFileSync' && line.path === where;

/** A recording's text with one parity preload's own line taken out; anything but exactly one such line throws. */
function withoutLine(text, where, what) {
  const lines = text.split('\n');
  const is = isMarkOf(where);
  const at = lines.map((l, i) => (l && i > 0 && is(JSON.parse(l)) ? i : -1)).filter((i) => i >= 0);
  if (at.length !== 1) throw new Error(`expected exactly one ${what} line, found ${at.length}`);
  lines.splice(at[0], 1);
  return lines.join('\n');
}

/** An engine-route run's recording without the engine preload's two lines: its witness and its sleep trace. */
const withoutWitness = (text) => withoutLine(withoutLine(text, WITNESS_PATH, 'route witness'), SLEEPS_PATH, 'sleep trace');
/** A today's-route run's recording without the observer preload's one line, its sleep trace. */
const withoutSleeps = (text) => withoutLine(text, SLEEPS_PATH, 'sleep trace');

// THE TAGGED PROBE. A probe (route-oracle-recorder.js inputs.probes) is the oracle's own request, offered through the client the
// entry built before that client's first call: not a production operation. Today's client sends it; the engine's client sends
// only what the run's lease admits, and a probe holds no ticket of the run, so it is refused unsent — and no lease is granted to
// the recorder for it. Only the probes named here are paired, each in its one scenario; every other probe stays in the stream.
// A block runs from the `probe` line through the settle of the offer made right after it, e.g. today
//   {"ev":"probe","name":"…"} {"ev":"offer","o":1,…} {"ev":"send",…} {"ev":"answer",…,"status":200,…} {"ev":"settle","o":1,"value":{…}}
// and on the engine route
//   {"ev":"probe","name":"…"} {"ev":"offer","o":1,…} {"ev":"no-send","o":1} {"ev":"settle","o":1,"error":{"code":"gate-scope-refused",…}}
const PAIRED_PROBES = Object.freeze({ 'interrupted-dashboard-saved-layer': 'dashboard-declared-unacknowledged-rerun' });

function probeBlock(lines, name) {
  const at = lines.map((l, i) => (l && l.ev === 'probe' ? i : -1)).filter((i) => i >= 0);
  if (at.length !== 1 || lines[at[0]].name !== name) throw new Error(`expected exactly the one probe ${name}, found ${JSON.stringify(at.map((i) => lines[i].name))}`);
  const offer = lines[at[0] + 1];
  if (!offer || offer.ev !== 'offer') throw new Error(`the probe ${name} made no offer`);
  const end = lines.findIndex((l, i) => i > at[0] && l && l.ev === 'settle' && l.o === offer.o);
  if (end < 0) throw new Error(`the probe ${name} never settled`);
  return { start: at[0], end, offer, inner: lines.slice(at[0] + 2, end), settle: lines[end] };
}

/**
 * The two routes' recordings of a scenario with its paired probe taken out of each, once the probe is proved: the same offer, sent
 * once today and answered, refused unsent (gate-scope-refused) on the engine route with nothing in between. Throws otherwise; a
 * scenario with no paired probe is handed back unchanged, and must then have no probe that differs.
 */
function pairProbe(scenario, todayText, engineText) {
  const name = Object.keys(PAIRED_PROBES).find((n) => PAIRED_PROBES[n] === scenario);
  if (!name) return { today: todayText, engine: engineText };
  const parse = (text) => text.split('\n').map((l) => (l ? JSON.parse(l) : null));
  const [today, engine] = [parse(todayText), parse(engineText)];
  const [t, e] = [probeBlock(today, name), probeBlock(engine, name)];
  if (JSON.stringify(t.offer) !== JSON.stringify(e.offer)) throw new Error(`the probe ${name} offered differently: ${JSON.stringify(e.offer)}`);
  const sends = t.inner.filter((l) => l.ev === 'send');
  if (sends.length !== 1 || t.inner.length !== 2 || t.inner[1].ev !== 'answer' || t.inner[1].status !== 200 || !t.settle.value) throw new Error(`today's route did not send the probe ${name} once and read its answer`);
  if (e.inner.length !== 1 || e.inner[0].ev !== 'no-send' || e.inner[0].o !== e.offer.o) throw new Error(`the engine route did more than refuse the probe ${name}: ${JSON.stringify(e.inner)}`);
  if (!e.settle.error || e.settle.error.code !== 'gate-scope-refused') throw new Error(`the engine route's probe ${name} settled ${JSON.stringify(e.settle)}, not refused unsent`);
  const cut = (lines, b) => lines.filter((l, i) => i < b.start || i > b.end).map((l) => (l ? JSON.stringify(l) : '')).join('\n');
  // Today's probe answer leaves with its send: its one completion goes from the header too, so every answer still left is proved.
  const key = (c) => `${c.op}#${c.call}#${c.attempt}`;
  const probeKey = key(sends[0]);
  const kept = today[0].completions.filter((c) => key(c) !== probeKey);
  if (kept.length !== today[0].completions.length - 1) throw new Error(`the probe ${name}'s answer has no single completion`);
  today[0] = { ...today[0], completions: kept };
  return { today: cut(today, t), engine: cut(engine, e), offers: { today: t.offer.o, engine: e.offer.o }, engineCut: { start: e.start, end: e.end } };
}

// THE REQUEST TARGET, for the cross-route comparison of physical sends only. Today's recorder keys a send by the URL the client
// handed the request port (host/node-transport.js nodeTransport), above the port's WHATWG parse; the engine route's bridge keys it
// by the href that parse handed Node (host/node/http.js dispatch `transport.request(facts.href, …)`). Both routes leave through
// that one port, so the same producer URL reaches Node as the same href on both (route-parity.test.js proves it on the two real
// transports). The parse percent-encodes a space and, in a special URL's query, an apostrophe; a raw `$filter` value carries both:
//   today   GET https://contoso.crm.dynamics.com/api/data/v9.0/connectionreferences?$select=x&$filter=name eq 'contoso_sp'
//   engine  GET https://contoso.crm.dynamics.com/api/data/v9.0/connectionreferences?$select=x&$filter=name%20eq%20%27contoso_sp%27
// Only those two characters, only inside the value of a query parameter named exactly `$filter`, and only on today's side are
// projected; nothing is decoded, re-encoded, reordered or case-folded, so any other change (a `+`, a doubly encoded `%2527`, an
// escaped delimiter, another order, another API version, a non-ASCII letter the parse would encode) still differs.
function projectTarget(op) {
  const text = String(op);
  const q = text.indexOf('?');
  if (q < 0) return text;
  const query = text.slice(q + 1).split('&').map((pair) => {
    if (!pair.startsWith('$filter=')) return pair;
    return `$filter=${pair.slice('$filter='.length).replace(/ /g, '%20').replace(/'/g, '%27')}`;
  });
  return `${text.slice(0, q + 1)}${query.join('&')}`;
}

/** Today's op and the engine route's op name the same request target: the engine's verbatim, today's as projected. */
function sameTarget(todayOp, engineOp) {
  return projectTarget(todayOp) === String(engineOp);
}

// A scenario's facts name ops as today's recorder keys them (record-route-oracle.js brokenFacts compares `op` verbatim); held to an
// engine-route run, each op is first projected the same way, or a `$filter` read the engine sent and retried reads as never sent.
const factsOnEngine = (facts) => (facts || []).map((fact) => (typeof fact.op === 'string' ? { ...fact, op: projectTarget(fact.op) } : fact));

// THE CROSS-ROUTE PROJECTION. Each route's recording stays raw (its own replay locks it); for the comparison only, both are read
// into named channels, each an ordered list compared whole. Line 0 is the recording's header (source commit, sha, preloads): it
// says how the run was made, not what it did, and is never compared. Every field of every event is either compared or omitted
// by a rule named below; an event kind or a field no rule knows throws, so a recorder change can never be compared by silence.
const KNOWN_FIELDS = Object.freeze({
  send: ['ev', 'op', 'call', 'attempt', 'offer', 'afterSettle', 'methodDiffers', 'method', 'url', 'headers', 'policy', 'body', 'parts', 'forbiddenAbsent', 'forbiddenPresent', 'from', 'reach', 'node', 'cancelled'],
  answer: ['ev', 'op', 'call', 'attempt', 'status', 'headers', 'body', 'parts', 'lost', 'message', 'delayMs'],
  offer: ['ev', 'o', 'call', 'url', 'headers', 'body', 'options'],
  settle: ['ev', 'o', 'value', 'error'],
  'no-send': ['ev', 'o'],
  probe: ['ev', 'name'],
  gate: ['ev', 'gate', 'op', 'verdict', 'handle', 'status', 'code'],
  'gate-bind': ['ev', 'gate'],
  barrier: ['ev', 'act', 'args', 'answer', 'token', 'scopes', 'ids', 'label', 'released', 'collection', 'id', 'checked', 'refused', 'scope'],
  window: ['ev', 'act', 'token', 'epoch'],
  receipt: ['ev', 'act', 'token', 'sendEpoch', 'root', 'op', 'status', 'code', 'outcome'],
  'store-note': ['ev', 'note', 'token', 'epoch', 'root', 'bodySha256', 'matched'],
  reach: ['ev', 'n', 'at', 'within', 'by', 'createdBy'],
  'reach-end': ['ev', 'n', 'outcome', 'code'],
  mark: ['ev', 'op', 'path', 'from', 'data', 'created', 'failed', 'recursive', 'flags'],
  transport: ['ev', 'environment', 'overrides'],
  spawn: ['ev', 'via', 'name', 'args'],
  'spawn-raw': ['ev', 'via', 'name'],
  'kill-tree': ['ev', 'via', 'name', 'args', 'pid'],
  external: ['ev', 'command', 'args'],
  stdout: ['ev', 'text'],
  stderr: ['ev', 'text'],
  cancel: ['ev', 'signal', 'handled', 'after'],
  exit: ['ev', 'code'],
  // How the process ended (route-oracle-recorder.js endOf), compared whole: a cancel the recorder delivered is `cancelled`; any other
  // end is its exit status, or off Windows the signal that ended it — `{"ev":"end","signal":"SIGINT"}` for a run a probe cut itself
  // (route-parity.live.js), which Windows records as a status.
  end: ['ev', 'status', 'signal', 'cancelled'],
  file: ['ev', 'path', 'text', 'bytes', 'sha256'],
  dir: ['ev', 'path'],
  'temp-left': ['ev', 'entries'],
  'home-left': ['ev', 'entries'],
});

// Every rule that omits something, by name; a test pins each one's positive witness and a near miss.
//   header          line 0: how the run was made (source, sha, preloads), not what it did
//   adapter-policy  a send's policy minus its timeout: includeHeaders (the SDK client's request port) and agent (Node's agent the
//                   bridge hands Node) say how the bytes were handed over; the timeout is effective behaviour and stays compared
//   bridge-node     the engine bridge's `node: true` tag on a send it saw at Node's request
//   cancel-port     a send's `cancelled: false` (its request port was made with a cancel port that had not fired); a true stays
//   source-frame    a send's from/reach labels and a reach's at/within/by/createdBy: which code frame made it, not what was sent
//   offer-ref       a send's offer number, call ordinal and the afterSettle/methodDiffers tags: the order of the send list and
//                   the offers channel carry them
//   gate-screen     a gate's pass (a screen the request went through unchanged); gate-bind (a deferred gate bound to its run)
//   handle-protocol today's send-once gate handle → dispatching → answered triple, once its answered status/code equals the
//                   physical answer of that op's send right before it
//   local-answer    today's gate answered (no handle) with a local status, once the offer it answered settled unsent with that
//                   same status: the offers channel compares that effect on both routes
//   wrapper-close   window open/close/end, receipt open/close and deliver: the wrapper's own lifetime; the store transitions stay
//   parity-armed    the engine observer's `armed` note (helpers/route-oracle-recorder.js, the interrupt hook of one scenario)
const OMITTED = Object.freeze(['header', 'adapter-policy', 'bridge-node', 'cancel-port', 'source-frame', 'offer-ref', 'gate-screen', 'handle-protocol', 'local-answer', 'wrapper-close', 'parity-armed']);

// The classes a recording re-recorded on the product route may differ from its above-socket original by, beyond the rules above. Each
// is a check on one pair of texts, not an omission: the projection above stays as it is, and a re-record names the class per difference.
//   settled-header-name-case  a settled value's response-header NAMES in another case, nothing else. The above-socket fake handed the
//                   scenario's own spelling (`OData-Version`) back to the product; a product-route recording answers from below the
//                   request bridge, where Node's HTTP parser gives every header name lower-cased (helpers/route-parity-node-request.js,
//                   as https.request does: https://nodejs.org/api/http.html#messageheaders). HTTP header names are case-insensitive
//                   (RFC 9110 §5.1), and the product reads each response header it uses by its folded name.
//                   Same status, same body, same names once folded, in the same order, with the same values — byte for byte.
function settledHeaderNameCase(beforeText, afterText) {
  let before;
  let after;
  try {
    before = JSON.parse(beforeText);
    after = JSON.parse(afterText);
  } catch {
    return false;
  }
  const headersOf = (value) => (value && typeof value === 'object' && value.headers && typeof value.headers === 'object' ? value.headers : null);
  const [b, a] = [headersOf(before), headersOf(after)];
  if (!b || !a) return false;
  const fold = (headers) => Object.entries(headers).map(([name, v]) => [name.toLowerCase(), v]);
  const [fb, fa] = [fold(b), fold(a)];
  // Two names one fold would merge on Node's side: that is a header lost, not a spelling.
  if (new Set(fb.map(([n]) => n)).size !== fb.length || new Set(fa.map(([n]) => n)).size !== fa.length) return false;
  if (JSON.stringify(fb) !== JSON.stringify(fa)) return false;
  return JSON.stringify({ ...before, headers: Object.fromEntries(fb) }) === JSON.stringify({ ...after, headers: Object.fromEntries(fa) });
}
const RERECORD_CLASSES = Object.freeze({ 'settled-header-name-case': settledHeaderNameCase });

function readEvents(text) {
  const lines = String(text).split('\n').slice(1).filter(Boolean).map((l) => JSON.parse(l));
  for (const l of lines) {
    const known = KNOWN_FIELDS[l.ev];
    if (!known) throw new Error(`an event kind no projection rule knows: ${JSON.stringify(l).slice(0, 200)}`);
    const unknown = Object.keys(l).filter((k) => !known.includes(k));
    if (unknown.length) throw new Error(`a ${l.ev} field no projection rule knows (${unknown.join(', ')}): ${JSON.stringify(l).slice(0, 200)}`);
  }
  return lines;
}

// The transitions a route's store made around a managed send, in one vocabulary. Today's recorder sees them through the observer
// wrapper (window count / not-started; receipt dispatch / acknowledge), the engine's through its store's own notes; both name the
// same durable act with the same token and epoch:
//   today   {"ev":"window","act":"count","token":T,"epoch":1}      engine {"ev":"store-note","note":"noteAttemptDispatch","token":T,"epoch":1}
//   today   sidecar {"ev":"draft-note","at":264,"token":T,"epoch":1,"root":R,"bodySha256":…}
//                                                                  engine {"ev":"store-note","note":"noteDashboardCreateDraft","token":T,"epoch":1,"root":R,"bodySha256":…}
//   today   {"ev":"receipt","act":"dispatch","token":T}            engine {"ev":"store-note","note":"noteDashboardCreateDispatch","token":T,"epoch":1}
//   today   {"ev":"receipt","act":"acknowledge","token":T}         engine {"ev":"store-note","note":"noteDashboardCreateAnswer","token":T,"epoch":1}
// The dashboard draft is the store's own durable note on both routes (lib/dashboard-reconcile.js createReceipted, before the pin):
// today's create calls the store directly, so the recorder tells that note's return to the sidecar only (installDraftEvidence),
// and the engine's receipt prepare calls it through the latched store (host/build-managed-lifecycle.js). Today's later
// `receipt.open` is the observer's receipt scope opening around the push, not the draft: it is checked against the draft it
// follows and compared no further (draftProof).
const TRANSITION_OF = Object.freeze({
  window: { count: (l) => ({ act: 'attempt-dispatch', token: l.token, epoch: l.epoch }), 'not-started': (l) => ({ act: 'attempt-not-started', token: l.token, epoch: l.epoch }) },
  receipt: { dispatch: (l) => ({ act: 'dashboard-dispatch', token: l.token }), acknowledge: (l) => ({ act: 'dashboard-acknowledge', token: l.token }) },
  'store-note': {
    noteAttemptDispatch: (l) => ({ act: 'attempt-dispatch', token: l.token, epoch: l.epoch }),
    noteAttemptNotStarted: (l) => ({ act: 'attempt-not-started', token: l.token, epoch: l.epoch }),
    noteDashboardCreateDraft: (l) => ({ act: 'dashboard-draft', token: l.token, epoch: l.epoch, root: l.root, bodySha256: l.bodySha256 }),
    noteDashboardCreateDispatch: (l) => ({ act: 'dashboard-dispatch', token: l.token }),
    noteDashboardCreateAnswer: (l) => ({ act: 'dashboard-acknowledge', token: l.token }),
  },
});
const WRAPPER_ONLY = Object.freeze({ window: ['open', 'close', 'end'], receipt: ['close', 'deliver'], 'store-note': ['armed'] });

// A dashboard draft is told only where its own durable install has just ended: the store's atomic replace of its bindings file
// (lib/managed-bindings.js: lock, temp write, rename, unlock), whose installed text holds exactly this draft on the noting attempt,
//   {"ev":"mark","op":"renameSync","path":"<run>/app/.maker-workspace/managed-bindings.<64 hex>.json","from":"….<pid>.<time>.<n>.tmp"}
//   {"ev":"mark","op":"rmSync","path":"<run>/app/.maker-workspace/managed-bindings.<64 hex>.json.lock","recursive":false}
//   …the draft…
//   attempts[k] = { token: T, dashboardCreate: { rootId: R, sendEpoch: 1, bodySha256: B, dispatchToken: null, acknowledged: false } }
// and the install before it on that file did not already hold it. Answers why not, or null. `textOf` reads a write's text (its
// preimage where the recording kept a digest).
const BINDINGS_FILE = /^<run>\/app\/\.maker-workspace\/managed-bindings\.[0-9a-f]{64}\.json$/;
function draftProof(events, i, d, textOf) {
  const unlock = events[i - 1];
  const install = events[i - 2];
  if (!unlock || unlock.ev !== 'mark' || unlock.op !== 'rmSync' || !install || unlock.path !== `${install.path}.lock`) return 'the draft does not follow its store\'s unlock';
  if (install.ev !== 'mark' || install.op !== 'renameSync' || !BINDINGS_FILE.test(install.path)) return 'the draft does not follow its store\'s install';
  const draftOf = (rename) => {
    const write = events.slice(0, events.indexOf(rename)).reverse().find((e) => e.ev === 'mark' && e.op === 'writeFileSync' && e.path === rename.from);
    const text = write ? textOf(write.data) : null;
    if (typeof text !== 'string') return undefined;
    const attempt = (JSON.parse(text).attempts || []).find((a) => a.token === d.token);
    return attempt ? attempt.dashboardCreate || null : null;
  };
  const now = draftOf(install);
  if (now === undefined) return 'the draft\'s install has no text to prove it by';
  if (!now || now.rootId !== d.root || now.sendEpoch !== d.epoch || now.bodySha256 !== d.bodySha256 || now.dispatchToken !== null || now.acknowledged !== false) return 'the install does not hold this draft';
  const earlier = events.slice(0, i - 2).reverse().find((e) => e.ev === 'mark' && e.op === 'renameSync' && e.path === install.path);
  const was = earlier ? draftOf(earlier) : null;
  if (was && was.rootId === d.root && was.sendEpoch === d.epoch && was.bodySha256 === d.bodySha256) return 'the install before it already held this draft';
  return null;
}

const POLICY_KEYS = Object.freeze({ today: ['includeHeaders', 'timeout', 'binary'], engine: ['includeHeaders', 'agent', 'timeout'] });

// A body the recorder kept as text carries its digest and byte count beside it, computed from that same text, e.g.
//   {"text":"{\"name\":\"x\"}","bytes":14,"sha256":"…"}
// Once the digest is proved to be the text's, the text and its byte count are compared: a minted id inside it is renamed (aliasMinted), and a
// digest of the unrenamed bytes would differ for no reason but that. A body with no text (bytes the recorder only digested) stays
// as it is; a text whose digest is not its own throws.
const crypto = require('node:crypto');
function textBody(body, fail) {
  if (!body || typeof body !== 'object' || typeof body.text !== 'string') return body;
  const sha = crypto.createHash('sha256').update(body.text).digest('hex');
  if (body.sha256 !== sha || body.bytes !== Buffer.byteLength(body.text)) fail('a body whose digest is not its text\'s', body);
  const { sha256, ...rest } = body;
  return rest;
}

/**
 * One route's recording as named channels of plain values, every omission by a rule of OMITTED; a field or event the projection
 * cannot vouch for throws. `route` is 'today' or 'engine': only today's send target is projected (projectTarget), only the
 * engine's sends may carry the bridge's tag, and only the engine's store notes are read as transitions.
 */
function projectRun(text, route, evidence = null, { boundary = 'raw' } = {}) {
  if (route !== 'today' && route !== 'engine') throw new Error(`unknown route ${route}`);
  const events = readEvents(text);
  const ch = { wire: [], offers: [], transitions: [], gates: [], barrier: [], reach: [], marks: [], process: [], output: [], durable: [], waits: [] };
  const fail = (why, l) => { throw new Error(`${route}: ${why}: ${JSON.stringify(l).slice(0, 300)}`); };
  if (boundary !== 'raw' && boundary !== 'entry') fail('an unknown boundary', boundary);
  const entryAt = boundary === 'entry' && route === 'engine' ? entryPlaces(events, evidence, fail) : null;
  const answers = new Map();
  const keyOf = (l) => `${l.op}#${l.call}#${l.attempt}`;
  const answerAt = new Map();
  for (const [i, l] of events.entries()) if (l.ev === 'answer') { if (answers.has(keyOf(l))) fail('two answers to one send', l); answers.set(keyOf(l), l); answerAt.set(keyOf(l), i); }
  // Each answer's bytes, recovered from THIS side's own header.completions by the answer's original op#call#attempt and proved
  // against the answer line before they stand in for its digest: byte count and SHA-256, status, headers, delay, loss. A
  // completion no answer line takes, an answer no completion proves, or one that disagrees, throws.
  //   line        {"ev":"answer","op":"POST …/appmodules","call":1,"attempt":1,"status":204,"headers":[["OData-EntityId","odata-entityid","…"]],"body":{"bytes":0,"sha256":"e3b0…"}}
  //   completion  {"op":"POST …/appmodules","call":1,"attempt":1,"status":204,"headers":{"OData-EntityId":"…"},"body":""}
  const header = JSON.parse(String(text).slice(0, String(text).indexOf('\n')));
  if (!Array.isArray(header.completions)) fail('a recording with no completions to prove its answers by', Object.keys(header));
  const completions = new Map();
  for (const c of header.completions) { if (completions.has(keyOf(c))) fail('two completions of one send', c); completions.set(keyOf(c), c); }
  const preimages = new Map();
  for (const [k, l] of answers) {
    const c = completions.get(k);
    if (!c) fail('an answer no completion proves', l);
    completions.delete(k);
    const same = (x, y) => JSON.stringify(x === undefined ? null : x) === JSON.stringify(y === undefined ? null : y);
    if (!same(l.delayMs, c.delayMs) || !same(l.lost, c.lost) || !same(l.message, c.message)) fail('an answer its completion does not prove (delay, loss)', l);
    if (l.lost !== undefined) continue;
    const bytes = Buffer.from(String(c.body), 'utf8');
    if (l.status !== c.status || !same(Object.fromEntries((l.headers || []).map(([n, , v]) => [n, v])), c.headers)) fail('an answer its completion does not prove (status, headers)', l);
    if (!l.body || l.body.bytes !== bytes.length || l.body.sha256 !== crypto.createHash('sha256').update(bytes).digest('hex')) fail('an answer whose digest is not its completion\'s bytes', l);
    preimages.set(k, String(c.body));
  }
  if (completions.size) fail('a completion no answer line takes', [...completions.keys()]);
  // The caller-visible settled values, where the run kept their preimages (the evidence sidecar, `settle-preimage`), each proved
  // against its settle line's digest before it stands in for it.
  const settleTexts = new Map();
  for (const e of evidence || []) if (e.ev === 'settle-preimage') { if (settleTexts.has(e.o)) fail('two settle preimages of one offer', e); settleTexts.set(e.o, e.text); }
  // A written text the recording keeps only as a digest (a mark's data over the recorder's 2048 bytes), where the run kept its
  // preimage (the sidecar's `mark-preimage`, one per digest): it stands in for the digest once proved to be its text, so a minted
  // token inside a store write, e.g. `"dispatchToken": "c98362b1-…"` in a 2718-byte managed-bindings text, is compared like any
  // other text. A preimage whose text is not its digest's throws; a digest with no preimage stays a digest.
  const markTexts = new Map();
  for (const e of evidence || []) {
    if (e.ev !== 'mark-preimage') continue;
    if (typeof e.text !== 'string' || e.sha256 !== crypto.createHash('sha256').update(e.text).digest('hex')) fail('a mark preimage that is not its digest\'s', e);
    markTexts.set(e.sha256, e.text);
  }
  const markData = (d) => (d && typeof d === 'object' && d.text === undefined && d.json === undefined && d.base64 === undefined && markTexts.has(d.sha256) ? { text: markTexts.get(d.sha256), bytes: d.bytes, sha256: d.sha256 } : d);
  // An offer another offer handed its call on to synchronously (the sidecar's `offer-in`, either route): a throwaway SDK made over
  // another SDK's client offers the call, and the client beneath offers it again, e.g. today's dry create read
  //   {"ev":"offer","o":19,"call":"get","url":"…EntityDefinitions(LogicalName='contoso_item')?$select=ObjectTypeCode",…}
  //   {"ev":"offer","o":20, …the same request…} {"ev":"send",…,"offer":20} … {"ev":"settle","o":20,…}
  //   {"ev":"no-send","o":19} {"ev":"settle","o":19, …the same value…}
  // That is ONE logical call counted by two observers: it is read as the outer offer, sent as the inner one was. Folded only when
  // the outer sent nothing itself and both carry the same request and settled the same; any other nesting throws.
  const foldInto = new Map();
  for (const e of evidence || []) if (e.ev === 'offer-in') { if (foldInto.has(e.o)) fail('an offer handed on twice', e); foldInto.set(e.o, e.in); }
  const folded = new Map();
  // The engine's calls through a gate run's role client (the sidecar's `role-call`, route-oracle-recorder.js observedRole): today's
  // route has no offer client in their place, so each is read here, where it began, as the call it is (request, sends, settled
  // value), and compareRoutes keeps one only where it stands for one of today's offers. Its sends must be the stream's own sends
  // made between its begin and end, owned by the offer it was handed on by (`in`), or by none; one handed on by an offer is that
  // offer's call and is not read again.
  const roleCalls = (evidence || []).filter((e) => e.ev === 'role-call');
  if (roleCalls.length && route !== 'engine') fail('a role call on today\'s route', roleCalls[0]);
  const roleSends = new Map();
  const roleSent = new Map();
  for (const e of evidence || []) {
    if (e.ev !== 'role-send') continue;
    if (roleSent.has(keyOf(e))) fail('a send two role calls claim', { k: keyOf(e), r: [roleSent.get(keyOf(e)), e.r] });
    roleSent.set(keyOf(e), e.r);
    if (!roleSends.has(e.r)) roleSends.set(e.r, []);
    roleSends.get(e.r).push(keyOf(e));
  }
  const sendLines = new Map();
  const offerLines = new Set();
  for (const [i, l] of events.entries()) { if (l.ev === 'send') sendLines.set(keyOf(l), { i, offer: l.offer }); if (l.ev === 'offer') offerLines.add(l.o); }
  const rolesAt = new Map();
  // egin/nd count the lines the child had written, its header the first: line n of the stream is event n - 1 here.
  for (const r of roleCalls.map((x) => ({ ...x, begin: x.begin - 1, end: x.end - 1 }))) {
    const keys = roleSends.get(r.r) || [];
    for (const k of keys) {
      const s = sendLines.get(k);
      if (!s) fail('a role send the stream has no send of', { r: r.r, k });
      if (s.i < r.begin || s.i >= r.end) fail('a role send outside its call', { r: r.r, k, begin: r.begin, end: r.end, at: s.i });
      if (s.offer !== (r.in === null ? null : r.in)) fail('a role call whose sends another offer owns', { r: r.r, k, offer: s.offer, in: r.in });
    }
    if (r.in !== null) { if (!offerLines.has(r.in)) fail('a role call handed on by no offer', r); continue; }
    let settled;
    if (r.value !== undefined) {
      if (typeof r.text !== 'string' || r.value.sha256 !== crypto.createHash('sha256').update(r.text).digest('hex')) fail('a role call whose preimage is not its digest\'s', r);
      settled = { value: { text: r.text, ...(r.value.status !== undefined ? { status: r.value.status } : {}) } };
    } else settled = { error: r.error || r.thrown };
    // A role client is handed the request body as the object it serializes with JSON.stringify (host/node/http.js); an SDK offer
    // client is handed that same text already serialized. The text is what is compared, and its bytes on the wire; like an offer's,
    // it is held as its digest and read as text below only where a send of the run carried those bytes.
    const json = r.body && typeof r.body.json === 'string' ? r.body.json : null;
    const body = json === null ? r.body : { bytes: Buffer.byteLength(json), sha256: crypto.createHash('sha256').update(json).digest('hex') };
    if (!rolesAt.has(r.begin)) rolesAt.set(r.begin, []);
    rolesAt.get(r.begin).push({ r, offer: { call: r.call, url: r.url, headers: r.headers, body, sent: keys.length > 0, settled } });
  }
  const roleOffers = new Map();
  // The managed-create window. Today's route opens it as a reach of the context's `run` member (the reach witness's
  // `createManagedCreateContext.run`); the engine runs the same body through the context's sealed checked run, which opens no
  // reach and is told by the sidecar instead (route-oracle-recorder.js observedCheckedRun):
  //   {"ev":"checked-run","k":1,"begin":288,"end":307,"outcome":"returned"}   {"ev":"reach-in","n":1,"k":1}
  // Each such run is read here as the window's reach, where it began and ended, and on both routes a window carries the reaches
  // opened inside it (today by `within`, the engine by `reach-in`), so a window that owns other work, or none, differs.
  const checkedRuns = (evidence || []).filter((e) => e.ev === 'checked-run');
  if (checkedRuns.length && route !== 'engine') fail('a checked run on today\'s route', checkedRuns[0]);
  const windowsAt = new Map();
  const windowEndsAt = new Map();
  for (const w of checkedRuns) {
    if (w.outcome !== 'returned' && w.outcome !== 'threw') fail('a checked run that never settled', w);
    const at = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
    at(windowsAt, w.begin - 1, w);
    at(windowEndsAt, w.end - 1, w);
  }
  // Today's dashboard drafts (the sidecar's `draft-note`, today's route only): each stands where its note returned, before the
  // stream line written next (`at` counts the lines written by then, the header first, so it stands before event `at - 1`).
  const draftNotes = (evidence || []).filter((e) => e.ev === 'draft-note');
  if (draftNotes.length && route !== 'today') fail('a draft note in the engine\'s sidecar', draftNotes[0]);
  const draftsAt = new Map();
  for (const d of draftNotes) { if (!draftsAt.has(d.at - 1)) draftsAt.set(d.at - 1, []); draftsAt.get(d.at - 1).push(d); }
  for (const [at] of draftsAt) if (at < 0 || at > events.length) fail('a draft note outside the stream', draftsAt.get(at)[0]);
  const textOfMark = (data) => { const m = markData(data); return m && typeof m.text === 'string' ? m.text : null; };
  const drafts = [];
  // A draft is proved where it is told (draftProof), then by its pin: the first barrier record after it pins exactly its root, and
  // no send goes before that pin; a cut before either leaves neither.
  const proveDraft = (d, i) => {
    const why = draftProof(events, i, d, textOfMark);
    if (why) fail(why, d);
    const rest = events.slice(i).filter((e) => e.ev === 'barrier' || e.ev === 'send');
    if (rest.length && (rest[0].ev !== 'barrier' || rest[0].act !== 'pin' || rest[0].collection !== 'systemforms' || String(rest[0].id).toLowerCase() !== d.root)) fail('a draft its create did not pin first', d);
    // And by its send: the create the pin lets through carries the very body the draft names (its canonical JSON's SHA-256, as
    // lib/dashboard-reconcile.js createReceipted digests it).
    const create = rest.find((e) => e.ev === 'send' && e.method === 'POST' && /\/systemforms$/.test(new URL(e.url).pathname));
    if (create && (!create.body || typeof create.body.text !== 'string' || crypto.createHash('sha256').update(canonicalJson(JSON.parse(create.body.text))).digest('hex') !== d.bodySha256)) fail('a draft whose create sent another body', d);
    drafts.push(d);
  };
  const noteDraft = (d, i) => {
    proveDraft(d, i);
    ch.transitions.push({ act: 'dashboard-draft', token: d.token, epoch: d.epoch, root: d.root, bodySha256: d.bodySha256, afterSends: ch.wire.length });
  };
  const reachIn = new Map();
  for (const e of evidence || []) if (e.ev === 'reach-in') { if (reachIn.has(e.n)) fail('a reach opened in two checked runs', e); if (!checkedRuns.some((w) => w.k === e.k)) fail('a reach in no checked run', e); reachIn.set(e.n, e.k); }
  const reachWithin = new Map();
  const reachAt = new Map();
  const windowOpen = new Map();
  const openWindow = (key, i) => { const item = { n: key, open: true, window: true, owns: [] }; windowOpen.set(key, item); ch.reach.push(item); placed.push({ channel: 'reach', idx: ch.reach.length - 1, kind: 'item', at: i - 0.5 }); };
  const closeWindow = (w, i) => { const e = w.thrown || w.error; ch.reach.push({ n: `w${w.k}`, outcome: w.outcome, code: e ? (typeof e.code === 'string' ? e.code : e.name) || 'error' : undefined }); placed.push({ channel: 'reach', idx: ch.reach.length - 1, kind: 'item', at: i - 0.5 }); };
  const offers = new Map();
  const sentTexts = new Map();
  let lastAnswerByOp = new Map();
  const pendingHandle = new Map();
  const ordinaryLive = new Set();
  let ordinaryCount = 0;
  // Where each channel item stands in the run's one ordered stream (orderOf): the line that made it, and for a send also its
  // answer's line, for an offer its settle's or no-send's.
  const placed = [];
  const roleEnds = [];
  // Where each transport construction stands among the sends (the allow-list's constructor rule reads it): whether a send to its
  // origin went before it (the origins sent to by then), and the first send after it. And every send per origin, each attempt counted.
  //   {"ev":"transport","environment":"https://api.bap.microsoft.com","overrides":{…}}  {"ev":"send","op":"GET https://api.bap.…",…}
  const transportFacts = [];
  const sendsTo = new Map();
  const awaitingSend = [];
  const originOf = (u) => { try { return new URL(String(u)).origin; } catch { return null; } };
  for (const [i, l] of events.entries()) {
    if (l.ev === 'transport') {
      const fact = { environment: String(l.environment), origin: originOf(l.environment), overrides: JSON.stringify(l.overrides), before: new Set(sendsTo.keys()), next: null };
      transportFacts.push(fact);
      awaitingSend.push(fact);
    } else if (l.ev === 'send') {
      for (const fact of awaitingSend.splice(0)) fact.next = { method: l.method, origin: originOf(l.url) };
      const o = originOf(l.url);
      sendsTo.set(o, [...(sendsTo.get(o) || []), l.method]);
    }
    for (const w of windowEndsAt.get(i) || []) closeWindow(w, i);
    for (const w of windowsAt.get(i) || []) openWindow(`w${w.k}`, i);
    for (const d of draftsAt.get(i) || []) { noteDraft(d, i); placed.push({ channel: 'transitions', idx: ch.transitions.length - 1, kind: 'item', at: i - 0.5 }); }
    for (const { r, offer } of rolesAt.get(i) || []) {
      roleOffers.set(ch.offers.length, { role: r.role, url: r.url, sent: offer.sent });
      placed.push({ channel: 'offers', idx: ch.offers.length, kind: 'item', at: i - 0.5 });
      roleEnds.push({ channel: 'offers', idx: ch.offers.length, kind: offer.sent ? 'settle' : 'no-send', at: r.end - 0.5 });
      if (!offer.sent) roleEnds.push({ channel: 'offers', idx: ch.offers.length, kind: 'settle', at: r.end - 0.5 });
      ch.offers.push(offer);
    }
    const before = ORDERED.map((c) => ch[c].length);
    switch (l.ev) {
      case 'send': {
        if (l.node !== undefined && (route !== 'engine' || l.node !== true)) fail('a bridge tag on a send of the wrong route', l);
        if (l.cancelled !== undefined && l.cancelled !== false) fail('a send whose cancel port had fired', l);
        // The recorder's ownership tags (route-oracle-recorder.js port): a send made in the async context of an offer that had
        // already settled, or by another method than its offer's, is no send of that offer's call; neither route has one.
        if (l.afterSettle !== undefined) fail('a send owned by an offer that had already settled', l);
        if (l.methodDiffers !== undefined) fail('a send whose method is not its offer\'s', l);
        const policy = l.policy || {};
        const extra = Object.keys(policy).filter((k) => !POLICY_KEYS[route].includes(k));
        if (extra.length) fail(`a send policy field no rule knows (${extra.join(', ')})`, l);
        // A send the run was interrupted at has no answer; that absence is compared like any answer.
        const answer = answers.get(keyOf(l));
        const a = answer ? { status: answer.status, headers: answer.headers, body: answer.lost !== undefined ? answer.body : { text: preimages.get(keyOf(l)) }, parts: answer.parts, lost: answer.lost, message: answer.message } : null;
        // binary (today's request port reading the answer as bytes) is adapter policy like includeHeaders: the engine's bridge hands
        // Node no such option, and the answer's bytes (its proved preimage) are compared here and by their written effect in marks/durable.
        if (l.body && typeof l.body.text === 'string') sentTexts.set(l.body.sha256, l.body.text);
        ch.wire.push({ method: l.method, target: l.node ? l.op : projectTarget(l.op), attempt: l.attempt, headers: l.headers, body: textBody(l.body, fail), parts: l.parts, forbiddenAbsent: l.forbiddenAbsent, forbiddenPresent: l.forbiddenPresent, timeout: policy.timeout, answer: a });
        lastAnswerByOp.set(l.op, a);
        break;
      }
      case 'answer': break;
      case 'offer': {
        const o = { call: l.call, url: l.url, headers: l.headers, body: l.body, options: l.options, sent: true };
        offers.set(l.o, o);
        if (foldInto.has(l.o)) {
          if (!offers.has(foldInto.get(l.o)) || folded.has(foldInto.get(l.o))) fail('an offer handed on by no offer, or a second into one', l);
          folded.set(foldInto.get(l.o), l.o);
        } else ch.offers.push(o);
        break;
      }
      case 'no-send': { const o = offers.get(l.o); if (!o) fail('a no-send of no offer', l); o.sent = false; if (folded.has(l.o)) o.ownNoSend = true; break; }
      case 'settle': {
        const o = offers.get(l.o); if (!o) fail('a settle of no offer', l); if ('settled' in o) fail('an offer settled twice', l);
        if (l.value !== undefined && settleTexts.has(l.o)) {
          const t = settleTexts.get(l.o);
          if (typeof t !== 'string' || l.value.sha256 !== crypto.createHash('sha256').update(t).digest('hex')) fail('a settle whose preimage is not its digest\'s', l);
          settleTexts.delete(l.o);
          o.settled = { value: { text: t, ...(l.value.status !== undefined ? { status: l.value.status } : {}) } };
        } else o.settled = l.value !== undefined ? { value: l.value } : { error: l.error };
        break;
      }
      case 'probe': ch.output.push({ ev: 'probe', name: l.name }); break;
      case 'gate': {
        if (l.verdict === 'pass' && l.handle === undefined) break;
        // A send-once handle, as today's recorder has it:
        //   {"gate":"workflow-effect","op":"PATCH …","verdict":"handle"}
        //   {"gate":"workflow-effect","op":"PATCH …","handle":"dispatching"}
        //   {"gate":"workflow-effect","op":"PATCH …","handle":"answered","status":412,"code":"0x80060882"}   (no status: lost)
        // The answered status (and code, when it has one) must be the physical answer of that op's send right before it.
        if (l.verdict === 'handle' || l.handle !== undefined) {
          if (l.verdict === 'handle') { if (pendingHandle.has(l.op)) fail('two open handles for one op', l); pendingHandle.set(l.op, 'handle'); break; }
          if (l.handle === 'dispatching') { if (pendingHandle.get(l.op) !== 'handle') fail('dispatching with no handle', l); pendingHandle.set(l.op, 'dispatching'); lastAnswerByOp.delete(l.op); break; }
          if (l.handle !== 'answered') fail('a handle step no rule knows', l);
          if (pendingHandle.get(l.op) !== 'dispatching') fail('answered before dispatching', l);
          const got = lastAnswerByOp.get(l.op);
          if (!got) fail('a handle answered with no physical answer of its op', l);
          // The answer's body is recorded by its digest only, so a code is not readable there; the status is, and the body itself
          // is compared on the wire.
          if (got.lost !== undefined ? l.status != null : got.status !== l.status) fail(`a handle answered ${l.status} where its send was answered ${got.status === undefined ? `lost (${got.lost})` : got.status}`, l);
          pendingHandle.delete(l.op);
          break;
        }
        if (l.verdict === 'answered') {
          // A local answer the gate handed its client in place of the service's, e.g. a throttled publish withheld:
          //   {"ev":"send","op":"POST …/PublishXml","offer":33,…} {"ev":"answer",…,"status":429,…}
          //   {"ev":"gate","gate":"publication","op":"POST …/PublishXml","verdict":"answered","status":409,"code":"publication-withheld"}
          //   {"ev":"settle","o":33,"value":{"sha256":"…","status":409}}
          // The next settle must be the offer of the send before it (or of an unsent offer), settled with this status; the offers
          // channel then compares that settle, and the wire the physical answer, on both routes.
          const settled = events.slice(i + 1).find((x) => x.ev === 'settle');
          if (!settled || !settled.value || settled.value.status !== l.status) fail('a local answer its offer did not settle with', l);
          break;
        }
        ch.gates.push({ gate: l.gate, op: projectTarget(l.op), verdict: l.verdict, status: l.status, code: l.code });
        break;
      }
      case 'gate-bind': break;
      case 'window': case 'receipt': case 'store-note': {
        const act = l.ev === 'store-note' ? l.note : l.act;
        if (l.ev === 'store-note' && route !== 'engine') fail('a store note on today\'s route', l);
        if (l.ev !== 'store-note' && route !== 'today') fail(`a ${l.ev} record on the engine route`, l);
        if ((WRAPPER_ONLY[l.ev] || []).includes(act)) break;
        if (l.ev === 'receipt' && act === 'open') {
          // Today's receipt scope opening around the push: it must follow the draft its create noted, with the same token, epoch and
          // root, and that draft's pin; it carries no transition of its own.
          const d = drafts[drafts.length - 1];
          if (!d || d.token !== l.token || d.epoch !== l.sendEpoch || d.root !== String(l.root).toLowerCase()) fail('a receipt opened on no draft of its own', l);
          const pin = events.slice(0, i).reverse().find((e) => e.ev === 'barrier');
          if (!pin || pin.act !== 'pin' || String(pin.id).toLowerCase() !== d.root) fail('a receipt opened before its draft\'s pin', l);
          break;
        }
        const map = TRANSITION_OF[l.ev][act];
        if (!map) fail(`a ${l.ev} act no transition rule knows`, l);
        if (act === 'noteDashboardCreateDraft') proveDraft(map(l), i);
        ch.transitions.push({ ...map(l), afterSends: ch.wire.length });
        break;
      }
      case 'barrier': {
        const b = { ...l, ev: undefined };
        const counted = typeof l.token === 'string' ? ORDINARY_HOLD.exec(l.token) : null;
        if (counted && route !== 'engine') fail('a counted ordinary hold token on today\'s route', l);
        if (counted) {
          // An ordinary dashboard publish on the engine route holds its dashboard under a token that counts its issuance within the
          // publish invocation (lib/dashboard-plain-publication.js publish: `dashboard-plain-publication:<id>#<n>`), today's under
          // the bare name. Read as the bare name only inside the one live hold lifetime that token opened: its hold, then every
          // permit record and its release; the count in order (one more than the last ordinary hold, or 1 for a new invocation).
          // A record of the token outside that lifetime, a hold placed again while live, or a count out of order keeps or throws.
          const n = Number(counted[2]);
          if (l.act === 'hold') {
            if (ordinaryLive.has(l.token)) fail('an ordinary hold token placed again while it is held', l);
            if (n !== 1 && n !== ordinaryCount + 1) fail('an ordinary hold token out of its count', l);
            ordinaryCount = n;
            ordinaryLive.add(l.token);
            b.token = counted[1];
          } else if (ordinaryLive.has(l.token)) {
            b.token = counted[1];
            if (l.act === 'release') ordinaryLive.delete(l.token);
          }
        }
        ch.barrier.push(b);
        break;
      }
      case 'reach': {
        if (reachAt.has(l.n)) fail('a reach opened twice', l);
        reachAt.set(l.n, i);
        reachWithin.set(l.n, l.within);
        if (l.at === CONTEXT_RUN) {
          windowOpen.set(l.n, { n: l.n, open: true, window: true, owns: [] });
          ch.reach.push(windowOpen.get(l.n));
        } else ch.reach.push({ n: l.n, open: true });
        break;
      }
      case 'reach-end': ch.reach.push({ n: l.n, outcome: l.outcome, code: l.code }); break;
      case 'mark': ch.marks.push({ ...l, ev: undefined, data: textBody(markData(l.data), fail) }); break;
      case 'transport': case 'spawn': case 'spawn-raw': case 'kill-tree': case 'external': ch.process.push(l); break;
      case 'stdout': case 'stderr': case 'cancel': case 'exit': case 'end': ch.output.push(l); break;
      case 'file': ch.durable.push({ ev: 'file', path: l.path, ...(typeof l.text === 'string' ? textBody({ text: l.text, bytes: l.bytes, sha256: l.sha256 }, fail) : { bytes: l.bytes, sha256: l.sha256 }) }); break;
      case 'dir': case 'temp-left': case 'home-left': ch.durable.push(l); break;
      default: fail('an event kind no projection rule knows', l);
    }
    ORDERED.forEach((c, n) => { for (let idx = before[n]; idx < ch[c].length; idx += 1) placed.push({ channel: c, idx, kind: 'item', at: c === 'wire' && entryAt && entryAt.has(keyOf(l)) ? entryAt.get(keyOf(l)) : i, ...(c === 'wire' && entryAt ? { line: l } : {}) }); });
    if (l.ev === 'send' && answerAt.has(keyOf(l))) placed.push({ channel: 'wire', idx: ch.wire.length - 1, kind: 'answer', at: answerAt.get(keyOf(l)) });
    // A folded inner offer has no place of its own, and the outer's own no-send is not one when the inner sent.
    const own = (l.ev === 'settle' || l.ev === 'no-send') ? ch.offers.indexOf(offers.get(l.o)) : -1;
    if (own >= 0 && !(l.ev === 'no-send' && folded.has(l.o) && offers.get(folded.get(l.o)).sent)) placed.push({ channel: 'offers', idx: own, kind: l.ev, at: i });
  }
  for (const [at] of rolesAt) if (at >= events.length) fail('a role call begun after the stream\'s last line', rolesAt.get(at)[0].r);
  for (const [at] of windowsAt) if (at >= events.length) fail('a checked run begun after the stream\'s last line', windowsAt.get(at)[0]);
  for (const [at, ws] of windowEndsAt) if (at >= events.length) for (const w of ws) closeWindow(w, events.length);
  for (const d of draftsAt.get(events.length) || []) { noteDraft(d, events.length); placed.push({ channel: 'transitions', idx: ch.transitions.length - 1, kind: 'item', at: events.length - 0.5 }); }
  // What each window owned: today every reach whose `within` chain passes through it; on the engine every reach its checked run's
  // async context opened, which must have opened between the run's begin and end. Then every reach is numbered by where it opened.
  for (const [n, k] of reachIn) {
    const w = checkedRuns.find((x) => x.k === k);
    if (!reachAt.has(n)) fail('a reach-in of no reach', { n, k });
    if (reachAt.get(n) < w.begin - 1 || reachAt.get(n) >= w.end - 1) fail('a reach opened outside its checked run', { n, k });
    windowOpen.get(`w${k}`).owns.push(n);
  }
  for (const [n] of reachAt) {
    for (let up = reachWithin.get(n); up !== null && up !== undefined; up = reachWithin.get(up)) if (windowOpen.has(up)) windowOpen.get(up).owns.push(n);
  }
  const ordinal = new Map();
  for (const item of ch.reach) if (item.open) ordinal.set(item.n, ordinal.size + 1);
  for (const item of ch.reach) {
    if (!ordinal.has(item.n)) fail('a reach ended that never opened', item);
    item.n = ordinal.get(item.n);
    if (item.owns) item.owns = item.owns.map((n) => ordinal.get(n)).sort((x, y) => x - y);
  }
  placed.push(...roleEnds);
  for (const [outerO, innerO] of folded) {
    const outer = offers.get(outerO);
    const inner = offers.get(innerO);
    const request = (o) => JSON.stringify([o.call, o.url, o.headers, o.body, o.options]);
    if (!outer.ownNoSend || request(outer) !== request(inner) || JSON.stringify(outer.settled) !== JSON.stringify(inner.settled)) fail('a nested offer that is not its outer offer\'s one call', { outer: outerO, inner: innerO });
    delete outer.ownNoSend;
    outer.sent = inner.sent;
  }
  ch.roleOffers = roleOffers;
  ch.transportFacts = transportFacts;
  ch.sendsTo = sendsTo;
  // An offer's body is recorded by digest only; where a send of this run carried those same bytes as text, the offer is read with
  // that text (so a minted id in it is renamed like the send's). A digest no send carried stays a digest.
  for (const o of ch.offers) {
    if (!('settled' in o)) o.settled = null;
    if (o.body && o.body.text === undefined && sentTexts.has(o.body.sha256)) o.body = { text: sentTexts.get(o.body.sha256) };
  }
  if (pendingHandle.size) fail('a handle never answered', [...pendingHandle.keys()]);
  if (settleTexts.size) fail('a settle preimage of no settled offer', [...settleTexts.keys()]);
  // Every jitter draw and backoff wait the run's sidecar holds (helpers/route-parity-clock.js), in the order they happened: compared
  // whole, so a draw of another key, a wait of another length and a wait that ended otherwise each differ.
  for (const e of evidence || []) if (WAIT_EVENTS.includes(e.ev)) ch.waits.push(e);
  ch.inputIds = JSON.stringify((header.inputs && header.inputs.files) || []).match(MINTED) || [];
  ch.inputTokens = JSON.stringify((header.inputs && header.inputs.files) || []).match(DISPATCH_TOKEN) || [];
  ch.mintedTokens = (evidence || []).filter((e) => e.ev === 'mint' && e.role === 'dispatchToken').map((e) => e.value);
  ch.order = orderOf(events, placed, evidence, fail);
  return ch;
}

// THE ORDERED STREAM. Each channel is an ordered list, but the order ACROSS channels is a fact of the run too: a receipt after
// its answer, an install after its temp write, a close after the last record, a store mark before its handoff. Every channel
// item keeps its place in the one stream (its line), and the two routes' items are compared in that order (inversionsOf).
// The one freedom is the recorder's own (route-oracle-recorder.js canonicalOrder, SCOPE.normalized): in a run of consecutive
// async marks with no other event between them, which of OVERLAPPING calls completed first is the thread pool's choice. Whether
// two marks overlapped is read from the causal numbers the recorder hands a parity run (record-route-parity.js `mark-order`:
// [issued, seen] per async mark, in the order listed); a run without them commutes nothing.
const asyncMark = (l) => l.ev === 'mark' && !/Sync$/.test(l.op) && l.op !== 'createWriteStream';
function orderOf(events, placed, evidence, fail) {
  const block = [];
  let b = -1;
  for (const [i, l] of events.entries()) if (asyncMark(l)) { if (i === 0 || !asyncMark(events[i - 1])) b += 1; block[i] = b; }
  const given = (evidence || []).filter((e) => e.ev === 'mark-order');
  if (given.length > 1) fail('two mark-order lines', given.length);
  const ordinals = [];
  if (given.length) {
    const list = given[0].ordinals;
    let k = 0;
    for (const [i, l] of events.entries()) if (asyncMark(l)) { ordinals[i] = list[k]; k += 1; }
    if (!Array.isArray(list) || k !== list.length || list.some((o) => !Array.isArray(o) || o.length !== 2)) fail('mark ordinals that are not one pair per async mark', { marks: k, ordinals: Array.isArray(list) ? list.length : list });
  }
  return placed.map((p) => ({ ...p, line: p.line || events[p.at], block: block[p.at], ordinal: ordinals[p.at] })).sort((x, y) => x.at - y.at || (x.kind === 'item' ? -1 : 1));
}

// Run-minted ids: crypto.randomUUID is a counter in a recording (dec0de00-0000-4000-8000-<n>), so the n-th draw of one route is
// not the n-th of the other when one draws once more or less (a token of another shape, an id drawn in another order). Each is
// renamed by its first appearance, reading the channels in one fixed order and each channel front to back; every other id (the
// fixture's 5eed0000-…, the fake service's own, a fixed one) stays as it is. One-to-one by construction: one id, one name.
// The name carries the id's ROLE where it first appears — the word right before it, e.g. `"appmoduleid":"<id>"` → appmoduleid,
// `appmodules(<id>)` → appmodules — so an id minted for one role never pairs with the other route's id minted for another.
// An id must be ESTABLISHED before an answer or a settled value may carry it: minted by a request of this run (its target or
// body, read before its own answer) or carried in by the run's inputs (a chained rerun's seeded files). An answer that names a
// minted id no request or input named is an invented alias, and throws.
const MINTED = /dec0de00-0000-4000-8000-[0-9a-f]{12}/g;
const ONE_MINTED = new RegExp(`^${MINTED.source}$`);
// The engine route draws a workflow effect's dispatch token as a version-4 UUID from sixteen entropy bytes (run-transport.js
// `newToken`), today's from crypto.randomUUID (the recording's counter, renamed above). Each engine mint is witnessed by the parity
// sidecar (route-parity-clock.js, `{ ev: 'mint', role: 'dispatchToken', value }`), and only a witnessed value, where it stands as a
// `dispatchToken`, is aliased like a minted id at its first appearance, e.g. in a store text
// `\"dispatchToken\": \"c98362b1-e283-40ce-b708-77e41bacc268\"`. The value in any other role, a token no mint drew (a 32-hex token
// included: the engine no longer mints one) and a token the run's inputs carried (a chained rerun's seeded store, a pre-UUID 32-hex
// token among them) stay byte for byte, so the store's reservation (`used`, which counts the token's bytes) compares exactly.
const DISPATCH_TOKEN = /(?<=dispatchToken\\*"\s*:\s*\\*")[^"\\]+(?=\\*")/g;
const CHANNELS = Object.freeze(['wire', 'offers', 'transitions', 'gates', 'barrier', 'reach', 'process', 'output', 'durable', 'marks', 'waits']);
// The channels whose items stand in the recording's stream (the waits are the sidecar's, in their own order).
const ORDERED = Object.freeze(CHANNELS.filter((c) => c !== 'waits'));
const WAIT_EVENTS = Object.freeze(['draw', 'sleep', 'slept']);
// The reach witness's label for today's managed-create window (scenarios.js: createManagedCreateContext returns ['run']).
const CONTEXT_RUN = 'scripts/lib/managed-create-context.js#createManagedCreateContext.run';
// An ordinary dashboard publish's hold token on the engine route (lib/dashboard-plain-publication.js publish), e.g.
//   dashboard-plain-publication:dec0de00-0000-4000-8000-000000000016#1
const ORDINARY_HOLD = /^(dashboard-plain-publication:[^#]+)#([1-9]\d*)$/;

function roleBefore(text, at) {
  const m = /([A-Za-z0-9_]+)[^A-Za-z0-9_]{0,8}$/.exec(text.slice(Math.max(0, at - 64), at));
  return m ? m[1] : '';
}

// THE NONCE DRAW SHIFT. Three writers name a thing with Math.random().toString(36).slice(2), an opaque base-36 nonce, e.g.
//   lib/apply-snapshot-store.js:72 writeFileAtomic   <run>/app/.maker-workspace/managed-bindings.<hash>.json.<pid>.1735689600000.347k4xgascx.tmp
//   lib/temp-workspace.js:371 writeWhole             <private-temp>/model-app-<pid>-<tempdir-1>/.owner.json.<pid>.0dgiw189wpv.tmp
//   lib/apply-snapshot-store.js:155 acquireLease     {"pid":<pid>,"at":1735689600000,"rnd":"bn8bve1ktf"} written to <…>.lock
// The recorder seeds Math.random, so a draw one route takes and the other does not (a proved extra lock acquisition, a jitter read
// from another source) moves every later nonce. Each route's own nonces are renamed for the role they hold, `<nonce:atomic>`,
// `<nonce:whole>` or `<nonce:lock>`, only where the run itself proves the lifetime that owns the nonce:
// - a staging name: made by its writer's first step (openSync 'w' / writeFileSync), touched only by that write, and ended by a rename
//   onto the very destination its name is made from (or removed, never renamed); never seen before or after, nor in another name;
// - a lock's `rnd`: in a text that is exactly a lock stamp ({pid, at} or the stamp of lib/process-owner.js with `v`, `host`,
//   `platform`) plus `rnd`, written to a `.lock` file, removed as that same file, with no other write to it in between; or, held
//   at the end, that file's residue with the same text. Never seen anywhere else.
// Anything else stays as it is: a fixed `rnd` (`workspace-take`), a token the inputs carried, another shape, a nonce used twice or
// out of its lifetime, a staging name left behind or renamed onto another target. The text's byte count is kept less the nonce's
// own bytes, so every other byte still compares. A proved extra lock cycle stays a difference here; the allow-list's epoch-hold
// entry is what may take it out (epochHolds).
// Two more writers stage under a drawn suffix, and each of their names is renamed for the one replace that owns it, keyed by the
// final path it installs and its place among that path's replaces in the run, `<nonce:status#k>` or `<nonce:sdk#k>` (k from 1, by
// the replace's first step), so the k-th replace of a file on one route pairs with the k-th on the other and with nothing else:
// - the build status (lib/build-journal.js over lib/safe-fs.js writeFileSafe): four crypto bytes in lower-case hex,
//     <run>/app/.maker-workspace/.build-status.json.<pid>.d4986507.tmp
//   opened 'wx', written, closed (its mode copied when it replaces a file), then renamed onto build-status.json, the rename retried
//   while the file system refuses it, or removed by its own writer;
// - the SDK workspace storage (scripts/vendor/cds-maker-sdk.v2.node.cjs writeTextAtomic): a Math.random suffix after the time,
//     <run>/app/.maker-workspace/.metadata/views/.<id>.meta.json.1735689600000.3klikjfy5xo.tmp
//   written (promises.writeFile), then renamed onto <dir>/<basename> (promises.rename, retried alike) or unlinked, only inside a real
//   SDK workspace: the app's `.maker-workspace`, a private `model-app-` / `genpage-` build directory, or the throwaway directory a
//   dry create body is captured in (`create-body-` today, `dry-create-` on the engine route; the allow-list's dry-body entry).
// The draws under them shift between the routes for two witnessed causes: the backoff jitter is one Math.random today
// (lib/sdk-http-client.js `random`) and four crypto bytes on the engine route (engine/transport/run-transport.js `random`), each the
// same supplied value (route-parity-clock.js); and the engine's extra lock cycle (the epoch hold, proved below) takes one Math.random more.
const NONCE = '[0-9a-z]{6,13}';
const SDK_WORKSPACE = '<run>/app/\\.maker-workspace|<private-temp>/(?:model-app|genpage|create-body|dry-create)-<pid>-<tempdir-\\d+>';
const STAGED = Object.freeze([
  { role: 'status', keyed: true, re: /^(<run>\/app\/\.maker-workspace\/)\.(build-status\.json)\.<pid>\.([0-9a-f]{8})\.tmp$/, dest: (x) => x[1] + x[2], rename: 'renameSync', removes: ['unlinkSync'], first: (m) => m.op === 'openSync' && m.flags === 'wx', steps: ['writeFileSync', 'closeSync', 'chmodSync'] },
  { role: 'sdk', keyed: true, re: new RegExp(`^((?:${SDK_WORKSPACE})/(?:[^/]+/)*)\\.([^/]+)\\.\\d{13}\\.(${NONCE})\\.tmp$`), dest: (x) => x[1] + x[2], rename: 'promises.rename', removes: ['promises.unlink'], first: (m) => m.op === 'promises.writeFile', steps: [] },
  { role: 'atomic', re: new RegExp(`^(.+)\\.<pid>\\.\\d{13}\\.(${NONCE})\\.tmp$`), dest: (x) => x[1], rename: 'renameSync', first: (m) => m.op === 'openSync' && m.flags === 'w', steps: ['writeFileSync', 'fsyncSync', 'closeSync'] },
  { role: 'whole', re: new RegExp(`^(.+)\\.<pid>\\.(${NONCE})\\.tmp$`), dest: (x) => x[1], rename: 'renameSync', first: (m) => m.op === 'writeFileSync', steps: [] },
]);
const LOCK_RND = new RegExp(`^${NONCE}$`);
const LOCK_STAMPS = Object.freeze([['pid', 'at', 'rnd'], ['v', 'pid', 'at', 'host', 'platform', 'rnd']]);
function lockNonceOf(m) {
  if (!m || m.op !== 'writeFileSync' || typeof m.path !== 'string' || !/\.lock$/.test(m.path) || !m.data || typeof m.data.text !== 'string') return null;
  let v;
  try { v = JSON.parse(m.data.text.replace(/<pid>/g, '0')); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.rnd !== 'string' || !LOCK_RND.test(v.rnd)) return null;
  const keys = Object.keys(v).join(',');
  return LOCK_STAMPS.some((k) => k.join(',') === keys) ? v.rnd : null;
}
function aliasNonces(channels) {
  const marks = channels.marks;
  const durable = channels.durable;
  // Every item the run recorded, as text, to see where a nonce stands.
  const everywhere = [];
  for (const c of CHANNELS) channels[c].forEach((v, i) => everywhere.push({ c, i, s: JSON.stringify(v) }));
  const standsOnlyIn = (nonce, allowed) => everywhere.every((x) => !x.s.includes(nonce) || allowed.has(`${x.c}#${x.i}`));
  const renames = []; // { c, i, role, nonce }
  const seen = new Map();
  // Staging names.
  const staged = new Map();
  marks.forEach((m, i) => {
    for (const p of [m.path, m.from]) {
      if (typeof p !== 'string') continue;
      const kind = STAGED.find((k) => k.re.test(p));
      if (!kind) continue;
      if (!staged.has(p)) staged.set(p, { kind, at: [] });
      staged.get(p).at.push(i);
    }
  });
  // A keyed writer's replaces of one final path, in the order their first steps stand: the k-th is `#k`.
  const ordinal = new Map();
  const replaces = new Map();
  for (const [tmp, { kind, at }] of [...staged].filter(([, x]) => x.kind.keyed).sort((x, y) => x[1].at[0] - y[1].at[0])) {
    const key = `${kind.role} ${kind.dest(kind.re.exec(tmp))}`;
    replaces.set(key, (replaces.get(key) || 0) + 1);
    ordinal.set(tmp, replaces.get(key));
  }
  for (const [tmp, { kind, at }] of staged) {
    const parts = kind.re.exec(tmp);
    const dest = kind.dest(parts);
    const nonce = parts[parts.length - 1];
    seen.set(nonce, (seen.get(nonce) || 0) + 1);
    const ms = at.map((i) => marks[i]);
    const last = ms[ms.length - 1];
    const ends = (last.op === kind.rename && last.path === dest && last.from === tmp) || ((kind.removes || ['rmSync', 'unlinkSync']).includes(last.op) && last.path === tmp);
    // A keyed writer's rename the file system refused is tried again onto the same destination (safe-fs renameWithRetry, the SDK's
    // retry of EPERM / EACCES / EBUSY); nothing else may touch the name in between.
    const step = (m) => (kind.steps.includes(m.op) && m.path === tmp && m.from === undefined) || (kind.keyed && m.op === kind.rename && m.path === dest && m.from === tmp);
    if (!kind.first(ms[0]) || ms[0].path !== tmp || ms.length < 2 || !ends || !ms.slice(1, -1).every(step)) continue;
    if (!standsOnlyIn(nonce, new Set(at.map((i) => `marks#${i}`)))) continue;
    for (const i of at) renames.push({ c: 'marks', i, role: kind.keyed ? `${kind.role}#${ordinal.get(tmp)}` : kind.role, nonce });
  }
  // Lock acquisitions.
  marks.forEach((m, i) => {
    const nonce = lockNonceOf(m);
    if (!nonce) return;
    seen.set(nonce, (seen.get(nonce) || 0) + 1);
    let end = -1;
    for (let j = i + 1; j < marks.length; j += 1) {
      const n = marks[j];
      if (n.path !== m.path) continue;
      if ((n.op === 'rmSync' || n.op === 'unlinkSync') && n.recursive !== true) { end = j; break; }
      return; // a write over the lock while it is held, or another use of its file: not a lock this run acquired alone
    }
    const allowed = new Set([`marks#${i}`, ...(end >= 0 ? [`marks#${end}`] : [])]);
    if (end < 0) durable.forEach((d, k) => { if (d && d.ev === 'file' && d.path === m.path && d.text === m.data.text) allowed.add(`durable#${k}`); });
    if (!standsOnlyIn(nonce, allowed)) return;
    for (const a of allowed) { const [c, k] = a.split('#'); renames.push({ c, i: Number(k), role: 'lock', nonce }); }
  });
  // A nonce two lifetimes claim is no lifetime's.
  const own = renames.filter((r) => seen.get(r.nonce) === 1);
  if (!own.length) return channels;
  const out = { ...channels, marks: [...marks], durable: [...durable] };
  for (const { c, i, role, nonce } of own) {
    const v = out[c][i];
    const swap = (s) => (typeof s === 'string' ? s.split(nonce).join(`<nonce:${role}>`) : s);
    const next = { ...v, path: swap(v.path), ...(v.from !== undefined ? { from: swap(v.from) } : {}) };
    const body = c === 'durable' ? v : v.data;
    if (body && typeof body.text === 'string' && body.text.includes(nonce)) {
      const text = swap(body.text);
      const bytes = body.bytes - (body.text.split(nonce).length - 1) * Buffer.byteLength(nonce);
      if (c === 'durable') Object.assign(next, { text, bytes }); else next.data = { ...body, text, bytes };
    }
    out[c][i] = next;
  }
  return out;
}

function aliasMinted(channels) {
  const names = new Map();
  const established = new Set(channels.inputIds || []);
  const kept = new Set(channels.inputTokens || []);
  const witnessed = new Set();
  for (const value of channels.mintedTokens || []) {
    if (witnessed.has(value)) throw new Error(`a dispatch token witnessed minted twice: ${value}`);
    witnessed.add(value);
  }
  const name = (id, at, whole) => {
    if (!names.has(id)) names.set(id, `<minted-${names.size + 1}:${roleBefore(whole, at)}>`);
    return names.get(id);
  };
  const either = new RegExp(`${MINTED.source}|${DISPATCH_TOKEN.source}`, 'g');
  const rename = (text) => (witnessed.size
    ? text.replace(either, (id, at, whole) => (ONE_MINTED.test(id) || (witnessed.has(id) && !kept.has(id)) ? name(id, at, whole) : id))
    : text.replace(MINTED, name));
  const establish = (text) => { for (const id of text.match(MINTED) || []) established.add(id); };
  const mustBeEstablished = (text, what) => {
    for (const id of text.match(MINTED) || []) if (!established.has(id)) throw new Error(`${what} names a minted id no request or input of the run named: ${id}`);
  };
  const out = {};
  for (const c of CHANNELS) {
    out[c] = channels[c].map((v) => {
      if (c === 'wire') {
        const { answer, ...request } = v;
        establish(JSON.stringify(request));
        mustBeEstablished(JSON.stringify(answer === undefined ? null : answer), 'an answer');
      } else if (c === 'offers' && v.settled && v.settled.value && typeof v.settled.value.text === 'string') {
        mustBeEstablished(v.settled.value.text, 'a settled value');
      }
      return rename(JSON.stringify(v));
    });
  }
  out.order = channels.order || [];
  out.roleOffers = channels.roleOffers || new Map();
  out.transportFacts = channels.transportFacts || [];
  out.sendsTo = channels.sendsTo || new Map();
  return { channels: out, names };
}

// The shortest edit script between two lists of strings (Myers), as hunks of removed (today) and added (engine) lines with the
// index each starts at on both sides. Two equal lists give no hunk; nothing is sorted or matched out of order.
function diffLists(a, b) {
  const hunks = [];
  let cur = null;
  for (const [op, i, j] of editScript(a, b)) {
    if (op === '=') { cur = null; continue; }
    if (!cur) { cur = { at: [i, j], removed: [], added: [] }; hunks.push(cur); }
    if (op === '-') cur.removed.push(a[i]); else cur.added.push(b[j]);
  }
  return hunks;
}

// The Myers edit script itself: ['=', i, j] keeps a[i] as b[j], ['-', i, j] removes a[i], ['+', i, j] adds b[j].
function editScript(a, b) {
  const n = a.length; const m = b.length; const max = n + m;
  const v = new Map([[1, 0]]); const trace = [];
  let found = false;
  for (let d = 0; d <= max && !found; d += 1) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1))) ? (v.get(k + 1) ?? 0) : (v.get(k - 1) ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x += 1; y += 1; }
      v.set(k, x);
      if (x >= n && y >= m) { found = true; break; }
    }
  }
  const ops = [];
  let x = n; let y = m;
  for (let d = trace.length - 1; d > 0; d -= 1) {
    const pv = trace[d]; const k = x - y;
    const prevK = (k === -d || (k !== d && (pv.get(k - 1) ?? -1) < (pv.get(k + 1) ?? -1))) ? k + 1 : k - 1;
    const px = pv.get(prevK) ?? 0; const py = px - prevK;
    while (x > px && y > py) { x -= 1; y -= 1; ops.push(['=', x, y]); }
    if (x === px) { y -= 1; ops.push(['+', x, y]); } else { x -= 1; ops.push(['-', x, y]); }
  }
  while (x > 0 && y > 0) { x -= 1; y -= 1; ops.push(['=', x, y]); }
  ops.reverse();
  return ops;
}

// The two routes' stream items paired one to one: first the longest common subsequence of the whole stream (each item read as its
// channel, kind and aliased value), then an item left over on both sides with the same reading, k-th to k-th (an item that moved).
// Two paired items that stand in one order today and the other on the engine route are an inversion; it is the recorder's
// commuting pair only when on BOTH routes the two are async marks of one uninterrupted block and neither was issued after the
// other completed (issued > the other's seen). Any other inversion is reported, the first one in today's order with what stands
// between the two on each route. A block whose every inversion commutes is listed again in today's order of its paired marks,
// so the marks channel is compared once more with only the recorder's own freedom taken out.
// THE CLEAN END. Today's build closes its journal before it disposes of its private directory (build-model-app.js: the close, then
// the bases' release); the engine route holds the close until the root's one settle has released them (build-host-select.js,
// build-root-leases.js), so a failed release can never be reported as a success. The one rule: the run's own release, e.g.
//   {"ev":"mark","op":"rmSync","path":"<private-temp>/model-app-<pid>-<tempdir-1>","recursive":true}
// may stand on the engine route right before the terminal close block, which is the run-end line and then the status write
// (lib/build-journal.js close), e.g.
//   {"ev":"mark","op":"appendFileSync","path":"<run>/app/.maker-workspace/build-log.jsonl","data":{"text":"{…\"event\":\"run-end\"…"}}
//   {"ev":"mark","op":"openSync","path":"<run>/app/.maker-workspace/.build-status.json.<pid>.f70877e4.tmp","flags":"wx"}
//   … writeFileSync and closeSync of that file …
//   {"ev":"mark","op":"renameSync","path":"<run>/app/.maker-workspace/build-status.json","from":"…tmp"}
// where today's stands after that block and after only file marks (the snapshot lock's bookkeeping) past it. It is compared as if it
// stood where today's does; it alone changes sides. Each of the block's lines and the marks it crossed keep their own order, and
// a send, an answer, a line of output or a second release crossed is no part of the rule.
const RELEASE = /^<private-temp>\/model-app-<pid>-<tempdir-\d+>$/;
const STATUS_TMP = /^<run>\/app\/\.maker-workspace\/\.build-status\.json\.<pid>\.[0-9a-f]+\.tmp$/;
const JOURNAL = '<run>/app/.maker-workspace/build-log.jsonl';
const isMark = (p) => p.kind === 'item' && p.channel === 'marks' && p.line && p.line.ev === 'mark';
const isRelease = (p) => isMark(p) && p.line.op === 'rmSync' && p.line.recursive === true && RELEASE.test(p.line.path);
const isRunEnd = (p) => isMark(p) && p.line.op === 'appendFileSync' && p.line.path === JOURNAL && /"event":"run-end"/.test(String(p.line.data && p.line.data.text));
function closeBlockAt(order, c) {
  const want = [['openSync', STATUS_TMP], ['writeFileSync', STATUS_TMP], ['closeSync', STATUS_TMP]];
  for (const [k, [op, path]] of want.entries()) {
    const p = order[c + 1 + k];
    if (!p || !isMark(p) || p.line.op !== op || !path.test(p.line.path)) return -1;
  }
  const rename = order[c + 4];
  return rename && isMark(rename) && rename.line.op === 'renameSync' && rename.line.path === '<run>/app/.maker-workspace/build-status.json' && STATUS_TMP.test(rename.line.from) ? c + 4 : -1;
}
// The engine order's rank per paired item: its own index, but for the release under the clean-end rule, the place after the last
// engine item that stood between the close and the release today. Null when the rule does not hold, with why.
function endReleaseRank(today, engine, pairs) {
  const one = (side, test) => { const at = side.order.flatMap((p, i) => (test(p) ? [i] : [])); return at.length === 1 ? at[0] : null; };
  const tr = one(today, isRelease); const er = one(engine, isRelease);
  const tc = one(today, isRunEnd); const ec = one(engine, isRunEnd);
  if ([tr, er, tc, ec].includes(null)) return { why: 'not exactly one release and one run-end on each route' };
  const tEnd = closeBlockAt(today.order, tc); const eEnd = closeBlockAt(engine.order, ec);
  if (tEnd < 0 || eEnd < 0) return { why: 'a run-end not followed by its status write' };
  if (!(tr > tEnd) || er + 1 !== ec) return { why: 'the release does not stand after the close today and right before it on the engine route' };
  // The two releases need no pairing check of their own: a release is one value, so an unpaired one differs in the marks channel.
  const partner = new Map(pairs.map(([i, j]) => [i, j]));
  const crossed = [];
  for (let i = tc; i < tr; i += 1) {
    const p = today.order[i];
    if (!isMark(p) || !partner.has(i) || !(partner.get(i) > er)) return { why: `today's line ${p.at + 1} past the close is not a paired mark after the engine's release` };
    crossed.push(i);
  }
  const rank = Math.max(...crossed.map((i) => partner.get(i))) + 0.5;
  return { rank, er, crossedEngine: crossed.map((i) => partner.get(i)), release: { today: today.order[tr].at + 1, engine: engine.order[er].at + 1, crossed: crossed.map((i) => `${today.order[i].at + 1} ${today.order[i].line.op} ${today.order[i].line.path}`) } };
}

// THE CERTIFICATION READ. A changed-only build of an app that had no id when it started reads that id once more before
// its baseline records it (lib/changed-only-flow.js, the full build): one bodyless GET of the app by its unique name, e.g.
//   {"ev":"offer","o":95,"call":"get","url":"https://contoso.crm.dynamics.com/api/data/v9.0/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20'<name>'&$top=1","headers":[],"body":null}
//   {"ev":"send","op":"GET …appmodules?$select=appmoduleid&$filter=uniquename%20eq%20%27<name>%27&$top=1",…}  {"ev":"answer",…}  {"ev":"settle","o":95,…}
// The app module's entity-set name it is sent to is not read again here: the SDK reads each set's name once per run, and the
// flow's first identity read, before the build, already asked it.
// Today's route reads it after its journal closed, once the build returned; the engine route reads it in a post lease of the
// root's end, before the root lets its private directory go and before the journal closes (host/build-root-settle.js), since an
// end that cannot certify the build must not report it a success. So the one permutation, and nothing else:
//   today:  close (run-end + status write) · snapshot lock cycle · [the redundant WhoAmI] · identity · CAS + baseline line · release · rest
//   engine: identity · release · close · snapshot lock cycle · CAS + baseline line · rest
// The engine's order is compared as if its identity block stood after the lock cycle and its release after the baseline line;
// every block keeps its own inner order, and the moved and crossed steps are answered so the frozen list can hold them.
const IDENTITY = /^https:\/\/[^/]+\/api\/data\/v9\.0\/appmodules\?\$select=appmoduleid&\$filter=uniquename%20eq%20'[a-z0-9_]+'&\$top=1$/;
const SNAPSHOT_LOCK = '<run>/app/.maker-workspace/apply-snapshot.lock';
const BASELINE = /^✓ changed-only: baseline snapshot (ELIGIBLE|recorded INELIGIBLE)/;
function stepOf(side, p) {
  const r = JSON.parse(side[p.channel][p.idx]);
  if (p.channel === 'marks') return `${r.op} ${r.path}`;
  if (p.channel === 'offers') return `${p.kind === 'settle' ? 'settle' : 'offer'} ${r.call} ${r.url}`;
  if (p.channel === 'wire') return `${p.kind === 'answer' ? 'answer' : 'send'} ${r.target}`;
  if (p.channel === 'output') return `${p.line.ev} ${String(p.line.text).trim()}`;
  if (p.channel === 'process') return [r.ev, r.name || r.environment, ...(r.args || [])].join(' ');
  return `${p.channel}/${p.kind}`;
}
// The identity block on one route: the last offer of the read (the flow's first identity read, before the build, is common to both
// routes and compared as any other), followed by its own send, answer and settle, bodyless.
function identityAt(order) {
  const offers = order.flatMap((p, i) => (p.channel === 'offers' && p.kind === 'item' && p.line.call === 'get' && IDENTITY.test(p.line.url) ? [i] : []));
  if (offers.length === 0) return { why: 'no certification read' };
  const o = offers[offers.length - 1];
  const [offer, send, answer, settle] = order.slice(o, o + 4);
  const own = (p, ch, kind) => p && p.channel === ch && p.kind === kind;
  if (offer.line.body !== null) return { why: 'a certification read with a body' };
  if (!own(send, 'wire', 'item') || send.line.method !== 'GET' || send.line.offer !== offer.line.o || send.line.body) return { why: 'a certification read not sent as its own bodyless GET' };
  if (!own(answer, 'wire', 'answer') || answer.line.op !== send.line.op) return { why: 'a certification read not answered right after its send' };
  if (!own(settle, 'offers', 'settle') || settle.line.o !== offer.line.o) return { why: 'a certification read not settled right after its answer' };
  return { from: o, to: o + 3 };
}
const isSnapshotLock = (order, at) => {
  const want = [['mkdirSync', '<run>/app/.maker-workspace'], ['writeFileSync', SNAPSHOT_LOCK], ['rmSync', SNAPSHOT_LOCK]];
  return want.every(([op, path], k) => { const p = order[at + k]; return p && isMark(p) && p.line.op === op && p.line.path === path; });
};
const isBaseline = (p) => p && p.channel === 'output' && p.line.ev === 'stderr' && BASELINE.test(String(p.line.text));
const isWhoAmI = (p) => p.channel === 'wire' && /^GET https:\/\/[^/]+\/api\/data\/v9\.2\/WhoAmI$/.test(String(p.line.op));
// The engine order put in today's arrangement, with the steps it moved and those they crossed; or why the permutation is not this one.
function certificationOrder(today, engine) {
  const one = (side, test) => { const at = side.order.flatMap((p, i) => (test(p) ? [i] : [])); return at.length === 1 ? at[0] : null; };
  const [ti, ei] = [identityAt(today.order), identityAt(engine.order)];
  if (ti.why || ei.why) return { why: ti.why || ei.why };
  const [tr, er, tc, ec] = [one(today, isRelease), one(engine, isRelease), one(today, isRunEnd), one(engine, isRunEnd)];
  if ([tr, er, tc, ec].includes(null)) return { why: 'not exactly one release and one run-end on each route' };
  const [tEnd, eEnd] = [closeBlockAt(today.order, tc), closeBlockAt(engine.order, ec)];
  if (tEnd < 0 || eEnd < 0) return { why: 'a run-end not followed by its status write' };
  if (!isSnapshotLock(today.order, tEnd + 1) || !isSnapshotLock(engine.order, eEnd + 1)) return { why: 'the close not followed by the snapshot lock cycle' };
  // Today: close, lock cycle, only the redundant WhoAmI, identity, the CAS and its baseline line, the release.
  if (!today.order.slice(tEnd + 4, ti.from).every(isWhoAmI)) return { why: 'today\'s identity read is not the next thing after the lock cycle' };
  const tb = one(today, isBaseline); const eb = one(engine, isBaseline);
  if (tb === null || eb === null) return { why: 'not exactly one baseline line on each route' };
  if (!(tb > ti.to) || tr !== tb + 1) return { why: 'today\'s release does not follow its baseline line, or that line its identity read' };
  // Engine: identity, the release, the close, the same lock cycle, then its CAS and baseline line with nothing of the other blocks.
  if (er !== ei.to + 1 || ec !== er + 1) return { why: 'the engine\'s identity read, release and close are not one run' };
  if (!(eb > eEnd + 3)) return { why: 'the engine\'s baseline line stands before its lock cycle ended' };
  const tCas = today.order.slice(ti.to + 1, tb); const eCas = engine.order.slice(eEnd + 4, eb);
  if (![...tCas, ...eCas].every(isMark)) return { why: 'a send, an answer or a line of output in the baseline\'s write' };
  const identity = engine.order.slice(ei.from, ei.to + 1);
  const close = engine.order.slice(ec, eEnd + 4);
  const cas = engine.order.slice(eEnd + 4, eb + 1);
  const order = [...engine.order.slice(0, ei.from), ...close, ...identity, ...cas, engine.order[er], ...engine.order.slice(eb + 1)];
  return {
    order,
    moved: [...identity.map((p) => stepOf(engine, p)), stepOf(engine, engine.order[er])],
    crossedByIdentity: close.map((p) => stepOf(engine, p)),
    crossedByRelease: [...close, ...cas].map((p) => stepOf(engine, p)),
    pairs: identity.length * close.length + close.length + cas.length,
  };
}

// THE COLD HELPER LAUNCH. A build that sets up the configuration inventory starts the Power Apps token helper once, cold
// (az account get-access-token for the Power Apps audience, asynchronously on both routes). Today's route starts it in the inventory's
// preflight (lib/sdk-first.js), before the inventory's private workspace is made; the engine's acquires it at the first validated
// compat GET (host/build-write-parts.js), after that workspace and the authenticated org lookup. Both start it after the same
// reference lookup and before the first BAP send. Raw lines (configuration-create-401):
//   today   187 settle o15 (connectionreferences)  188 spawn az …service.powerapps.com…  189 mkdirSync <private-temp>
//           190 mkdtempSync …/sdk-first-…  191 writeFileSync …/.owner.json.<pid>.<nonce>.tmp  192 renameSync …/.owner.json
//           193 transport <org> (the inventory's client)  194–197 RetrieveCurrentOrganization offer, send, answer, settle
//   engine  187 settle o15  188–191 the same four marks  192–195 the same lookup  196 spawn az …  197 transport BAP  198 send BAP
// The engine's order is compared as if its launch stood where today's does; every other step keeps its place.
const POWERAPPS_TOKEN = JSON.stringify(['account', 'get-access-token', '--resource', 'https://service.powerapps.com/', '--query', 'accessToken', '-o', 'tsv']);
const isHelperLaunch = (side, p) => {
  if (p.channel !== 'process') return false;
  const r = JSON.parse(side.process[p.idx]);
  return r.ev === 'spawn' && r.via === 'execFileAsync' && r.name === 'az' && JSON.stringify(r.args) === POWERAPPS_TOKEN;
};
const ORG_LOOKUP = /^https:\/\/[^/]+\/api\/data\/v9\.0\/RetrieveCurrentOrganization\(AccessType=@p1\)\?@p1=Microsoft\.Dynamics\.CRM\.EndpointAccessType'Default'$/;
// The inventory setup the launch may cross, in order: its parent mkdir, the `sdk-first-` workspace, the owner file's write and install,
// then the one org lookup's offer, bodyless GET, answer and settle. Today's route alone makes the inventory's client between the two
// (a transport construction, compared by the transport entries; it is no launch). Returns the block's length on this side, or why it is not this block.
function inventorySetupAt(side, order, at, { client }) {
  const mark = (k, op, test) => { const p = order[at + k]; return p && isMark(p) && p.line.op === op && test(p.line.path); };
  const SDK = /^<private-temp>\/sdk-first-<pid>-<tempdir-\d+>$/;
  if (!mark(0, 'mkdirSync', (x) => x === '<private-temp>') || !mark(1, 'mkdtempSync', (x) => SDK.test(x))) return { why: 'no inventory workspace made there' };
  const dir = order[at + 1].line.path;
  if (!mark(2, 'writeFileSync', (x) => x.startsWith(`${dir}/.owner.json.`)) || !mark(3, 'renameSync', (x) => x === `${dir}/.owner.json`)) return { why: 'no owner file installed in the inventory workspace' };
  let k = 4;
  if (client) {
    const p = order[at + k];
    const r = p && p.channel === 'process' ? JSON.parse(side.process[p.idx]) : null;
    if (r && r.ev === 'transport' && JSON.stringify(r.overrides) === '{}') k += 1;
  }
  const [offer, send, answer, settle] = order.slice(at + k, at + k + 4);
  if (!offer || offer.channel !== 'offers' || offer.kind !== 'item' || offer.line.call !== 'get' || !ORG_LOOKUP.test(offer.line.url) || offer.line.body !== null) return { why: 'the inventory setup not followed by its org lookup' };
  if (!send || send.channel !== 'wire' || send.kind !== 'item' || send.line.method !== 'GET' || send.line.offer !== offer.line.o || send.line.body) return { why: 'the org lookup not sent as its own bodyless GET' };
  if (!answer || answer.channel !== 'wire' || answer.kind !== 'answer' || answer.line.op !== send.line.op) return { why: 'the org lookup not answered right after its send' };
  if (!settle || settle.channel !== 'offers' || settle.kind !== 'settle' || settle.line.o !== offer.line.o) return { why: 'the org lookup not settled right after its answer' };
  return { length: k + 4 };
}
const isBapSend = (p) => p.channel === 'wire' && p.kind === 'item' && /^https:\/\/api\.bap\.microsoft\.com\//.test(String(p.line.url));
function helperLaunchOrder(today, engine) {
  const launches = (side) => side.order.flatMap((p, i) => (isHelperLaunch(side, p) ? [i] : []));
  const [tl, el] = [launches(today), launches(engine)];
  if (tl.length !== 1 || el.length !== 1) return { why: `not one Power Apps helper launch on each route (today ${tl.length}, engine ${el.length})` };
  const [ts, es] = [tl[0], el[0]];
  const t = inventorySetupAt(today, today.order, ts + 1, { client: true });
  if (t.why) return { why: `today: ${t.why}` };
  const e = { length: 8 };
  const eFrom = es - e.length;
  const eSetup = eFrom >= 0 ? inventorySetupAt(engine, engine.order, eFrom, { client: false }) : { why: 'no inventory setup before the engine\'s launch' };
  if (eSetup.why || eSetup.length !== e.length) return { why: `engine: ${eSetup.why || 'not the inventory setup right before its launch'}` };
  const before = (side, at) => (at > 0 && side.order[at - 1].channel === 'offers' && side.order[at - 1].kind === 'settle' ? stepOf(side, side.order[at - 1]) : null);
  if (!before(today, ts) || before(today, ts) !== before(engine, eFrom)) return { why: 'the launch and the inventory setup not after the same reference lookup' };
  const firstBap = (side) => side.order.findIndex(isBapSend);
  if (!(firstBap(today) > ts + t.length) || !(firstBap(engine) > es)) return { why: 'the launch not before the first BAP send' };
  const block = engine.order.slice(eFrom, es);
  const order = [...engine.order.slice(0, eFrom), engine.order[es], ...block, ...engine.order.slice(es + 1)];
  return { order, moved: [stepOf(engine, engine.order[es])], crossed: block.map((p) => stepOf(engine, p)), pairs: block.length };
}
// An engine order put in another arrangement, its marks renumbered in that order.
function reordered(engine, order) {
  const marks = [];
  const placed = order.map((p) => (p.channel === 'marks' ? { ...p, idx: marks.push(engine.marks[p.idx]) - 1 } : p));
  if (marks.length !== engine.marks.length) throw new Error('route parity: a mark outside the engine order');
  return { ...engine, order: placed, marks };
}

function inversionsOf(today, engine, { endRelease = false, certification = false, helperLaunch = false } = {}) {
  if (endRelease && certification) throw new Error('the clean end and the certification read are two rules: a scenario is under one of them');
  // Under the helper launch, then under the certification read, the engine's order is the permuted one; else as recorded.
  const launch = helperLaunch ? helperLaunchOrder(today, engine) : null;
  if (launch && launch.order) engine = reordered(engine, launch.order);
  const launched = launch && (launch.order ? { moved: launch.moved, crossed: launch.crossed, pairs: launch.pairs } : { why: launch.why });
  const cert = certification ? certificationOrder(today, engine) : null;
  if (cert && cert.order) engine = reordered(engine, cert.order);
  const certified = cert && (cert.order ? { moved: cert.moved, crossedByIdentity: cert.crossedByIdentity, crossedByRelease: cert.crossedByRelease, pairs: cert.pairs } : { why: cert.why });
  const readOf = (side) => side.order.map((p) => `${p.channel}|${p.kind}|${side[p.channel][p.idx]}`);
  const t = readOf(today);
  const e = readOf(engine);
  const pairs = [];
  const leftT = new Map();
  const leftE = [];
  for (const [op, i, j] of editScript(t, e)) {
    if (op === '=') pairs.push([i, j]);
    else if (op === '-') { if (!leftT.has(t[i])) leftT.set(t[i], []); leftT.get(t[i]).push(i); } else leftE.push(j);
  }
  for (const j of leftE) { const q = leftT.get(e[j]); if (q && q.length) pairs.push([q.shift(), j]); }
  pairs.sort((x, y) => x[0] - y[0]);
  const end = endRelease ? endReleaseRank(today, engine, pairs) : null;
  const rankOf = (j) => (end && end.rank !== undefined && j === end.er ? end.rank : j);
  const free = (side, x, y) => x.block !== undefined && x.block === y.block && Array.isArray(x.ordinal) && Array.isArray(y.ordinal) && !(x.ordinal[0] > y.ordinal[1]) && !(y.ordinal[0] > x.ordinal[1]);
  let first = null;
  let count = 0;
  const kinds = {};
  const blocked = new Set();
  const commuted = new Set();
  for (let b = 0; b < pairs.length; b += 1) {
    for (let a = 0; a < b; a += 1) {
      if (rankOf(pairs[a][1]) < rankOf(pairs[b][1])) continue;
      const [ta, ea] = [today.order[pairs[a][0]], engine.order[pairs[a][1]]];
      const [tb, eb] = [today.order[pairs[b][0]], engine.order[pairs[b][1]]];
      if (free('today', ta, tb) && free('engine', ea, eb)) { commuted.add(ea.block); continue; }
      count += 1;
      const kind = `${ta.channel}/${ta.kind} ~ ${tb.channel}/${tb.kind}`;
      kinds[kind] = (kinds[kind] || 0) + 1;
      blocked.add(ea.block).add(eb.block);
      if (!first) {
        const at = (side, p, q) => ({ line: p.at + 1, channel: p.channel, kind: p.kind, value: side[p.channel][p.idx].slice(0, 400), raw: JSON.stringify(p.line).slice(0, 400), ...(p.ordinal ? { issuedSeen: p.ordinal } : {}), block: p.block });
        const between = (side, lo, hi) => side.order.filter((p) => p.at > lo && p.at < hi).map((p) => `${p.at + 1} ${p.channel}/${p.kind} ${String(JSON.stringify(p.line)).slice(0, 160)}`).slice(0, 12);
        first = {
          earlier: { today: at(today, ta), engine: at(engine, ea) },
          later: { today: at(today, tb), engine: at(engine, eb) },
          betweenToday: between(today, ta.at, tb.at),
          betweenEngine: between(engine, eb.at, ea.at),
        };
      }
    }
  }
  // The engine's marks channel again, each commuting block's paired marks put in the slots they hold, in today's order.
  const marks = [...engine.marks];
  for (const block of commuted) {
    if (blocked.has(block)) continue;
    const inBlock = pairs.filter(([, j]) => engine.order[j].block === block && engine.order[j].channel === 'marks');
    const slots = inBlock.map(([, j]) => engine.order[j].idx).sort((x, y) => x - y);
    inBlock.sort((x, y) => x[0] - y[0]).forEach(([, j], k) => { marks[slots[k]] = engine.marks[engine.order[j].idx]; });
  }
  // And the release under the clean-end rule put in the marks channel where it is ranked: after the last mark it crossed.
  if (end && end.rank !== undefined) {
    const from = engine.order[end.er].idx;
    const to = Math.max(...end.crossedEngine.map((j) => engine.order[j].idx));
    marks.splice(to, 0, ...marks.splice(from, 1));
  }
  // The fewest items that moved: those outside a longest run of pairs in the same order on both routes (patience sorting over
  // the engine's positions, pairs read in today's order). It names what moved; the inversion count says how far.
  const tails = [];
  const back = new Array(pairs.length).fill(-1);
  for (let k = 0; k < pairs.length; k += 1) {
    let lo = 0; let hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (rankOf(pairs[tails[mid]][1]) < rankOf(pairs[k][1])) lo = mid + 1; else hi = mid; }
    if (lo > 0) back[k] = tails[lo - 1];
    tails[lo] = k;
  }
  const kept = new Set();
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = back[k]) kept.add(k);
  const moved = pairs.filter((_, k) => !kept.has(k)).map(([i, j]) => `${today.order[i].at + 1}→${engine.order[j].at + 1} ${today.order[i].channel}/${today.order[i].kind} ${JSON.stringify(today.order[i].line).slice(0, 200)}`);
  return { count, first, moved, commuted: commuted.size, marks, kinds, endRelease: end, certification: certified, helperLaunch: launched };
}

// The role a role call is the build's for on the engine route: the one ExportTranslation through the run's reserved
// `translation-export` connection (host/build-root-leases.js `translationExport`), every other one through its `dataverse` one.
const roleOfCall = (url) => (/\/Microsoft\.Dynamics\.CRM\.ExportTranslation$/.test(String(url)) ? 'translation-export' : 'dataverse');

/**
 * Today's and the engine route's recordings of one scenario compared channel by channel after the projection and the alias of
 * minted ids, the paired probe taken out first. Returns the hunks of every channel that differs (empty when the runs are equal)
 * and both projected sides, so a classifier can read each hunk in its place.
 */
function compareRoutes(scenario, todayText, engineText, { todayEvidence = null, engineEvidence = null, boundary = 'raw', endRelease = false, certification = false, helperLaunch = false } = {}) {
  const paired = pairProbe(scenario, todayText, engineText);
  const notProbe = (evidence, o) => (evidence && paired.offers ? evidence.filter((x) => x.o !== o) : evidence);
  todayEvidence = notProbe(todayEvidence, paired.offers && paired.offers.today);
  engineEvidence = notProbe(engineEvidence, paired.offers && paired.offers.engine);
  // A port entry's `at` counts the lines the recorder had written, the probe's among them; with the probe block cut out, an entry
  // after it stands that many lines earlier. None may stand inside it: the engine refuses the probe before any port.
  if (paired.engineCut && engineEvidence) {
    const { start, end } = paired.engineCut;
    engineEvidence = engineEvidence.map((x) => {
      if (x.ev !== 'port-entry') return x;
      const next = x.at + (x.held || 0);
      if (next <= start) return x;
      if (next <= end) throw new Error(`a port entry inside the paired probe's block: ${JSON.stringify(x)}`);
      return { ...x, at: x.at - (end - start + 1) };
    });
  }
  const today = aliasMinted(aliasNonces(projectRun(paired.today, 'today', todayEvidence)));
  const engine = aliasMinted(aliasNonces(projectRun(paired.engine, 'engine', engineEvidence, { boundary })));
  const order = inversionsOf(today.channels, engine.channels, { endRelease, certification, helperLaunch });
  const differences = {};
  // The engine's role calls (projectRun) kept only where one stands for one of today's offers, and then only through the role
  // its call is the build's for; one with no counterpart is a call today's route made with no offer either (its send is compared
  // on the wire). A kept one through another role is a difference, whatever its bytes.
  const roles = engine.channels.roleOffers;
  const kept = new Set();
  for (const [op, , j] of editScript(today.channels.offers, engine.channels.offers)) {
    if (op !== '=' || !roles.has(j)) continue;
    kept.add(j);
    const { role, url } = roles.get(j);
    const want = roleOfCall(url);
    if (role !== want) (differences.offers = differences.offers || []).push({ at: [null, j], removed: [], added: [`${JSON.stringify(engine.channels.offers[j])} through role ${role}, not ${want}`] });
  }
  // An unmatched role call is left out only where it sent: its sends are today's sends of no offer, compared on the wire. One that
  // sent nothing (a local refusal, a dry answer) has no other trace, so it stays and differs.
  const engineOffers = engine.channels.offers.filter((_, j) => !roles.has(j) || kept.has(j) || !roles.get(j).sent);
  const lists = {};
  for (const c of CHANNELS) {
    lists[c] = [today.channels[c], c === 'marks' ? order.marks : c === 'offers' ? engineOffers : engine.channels[c]];
    const hunks = diffLists(...lists[c]);
    if (hunks.length) differences[c] = [...(differences[c] || []), ...hunks];
  }
  if (order.count) differences.order = [{ inversions: order.count, first: order.first, moved: order.moved }];
  return { differences, today: today.channels, engine: engine.channels, commuted: order.commuted, lists, inversions: { count: order.count, kinds: order.kinds, first: order.first, endRelease: order.endRelease, certification: order.certification, helperLaunch: order.helperLaunch } };
}

// THE ALLOW-LIST (fixtures/route-parity/allow-list.js). Each entry names one channel, one kind and one narrow match, and a finite
// bound per scenario; nothing else absorbs a difference. The kinds:
//   engine-rewrite  an engine item the match recognises is put in today's form (the match says exactly how), then compared;
//   today-only      an item today's route has and the engine's does not, recognised by the match, is taken off today's side;
//   engine-only     an item (or an exact run of items) the engine's route adds, recognised by the match, is taken off its side.
// Only items the diff leaves unmatched are taken off, and only up to the bound; the rest must then compare equal, order included.
// An entry of another kind, channel or match shape, or with no reason or an unbounded bound, throws: there is no catch-all.
const ENTRY_KINDS = new Set(['engine-rewrite', 'today-only', 'engine-only']);
const dryDirectory = (m) => new RegExp(`^${m.parent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/${m.engine}(<pid>-<tempdir-\\d+>)((?:/.*)?)$`, 's');
// A wire send ({ method, target: 'GET https://…', body, answer }) or an offer ({ call: 'get', url, body, sent, settled }) read alike.
const asRequest = (o) => {
  if (!o) return null;
  if (typeof o.method === 'string' && typeof o.target === 'string') {
    return { method: o.method, target: o.target, body: Boolean(o.body && o.body.bytes), ok: Boolean(o.answer) && o.answer.status >= 200 && o.answer.status < 300 };
  }
  if (typeof o.call === 'string' && typeof o.url === 'string') {
    const method = o.call.toUpperCase();
    return { method, target: `${method} ${o.url}`, body: o.body !== null && o.body !== undefined, ok: o.sent === true && Boolean(o.settled && 'value' in o.settled) };
  }
  return null;
};
// THE RECLAIM'S STORE LEDGER (a refused activation reclaimed on the engine route). The managed-bindings store is written through an
// atomic temp file under its record lock; the recorder keeps each write's text (its preimage when only the digest stood in the
// line), e.g.
//   {"op":"writeFileSync","path":"<run>/app/.maker-workspace/managed-bindings.<64 hex>.json.<pid>.1735689600000.dfkfb5h18t7.tmp",
//    "data":{"text":"{\n  \"schemaVersion\": 1,\n  …\n  \"revision\": 14,\n  …}","bytes":3386}}
// The ledger is each write's revision and, from the second write on, the dotted paths of the fields it changed against the write
// before it (`attempts.0.sendWindow.possible`); the revision itself is not listed. A route whose store writes cannot all be read
// as documents has no ledger.
const STORE_FILE = /^<run>\/app\/\.maker-workspace\/managed-bindings\.[0-9a-f]{64}\.json$/;
const STORE_TEMP = /^<run>\/app\/\.maker-workspace\/managed-bindings\.[0-9a-f]{64}\.json\..+\.tmp$/;
const STORE_LOCK = /^<run>\/app\/\.maker-workspace\/managed-bindings\.[0-9a-f]{64}\.json\.lock$/;
const parsedJson = (s) => { try { return JSON.parse(s); } catch { return null; } };
function fieldChanges(a, b, at = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => fieldChanges(a[k], b[k], at ? `${at}.${k}` : k));
  }
  return [at];
}
function storeLedger(marks) {
  const docs = [];
  for (const s of marks) {
    const o = typeof s === 'string' ? parsedJson(s) : s;
    if (!o || o.op !== 'writeFileSync' || typeof o.path !== 'string' || !STORE_TEMP.test(o.path)) continue;
    const doc = o.data && typeof o.data.text === 'string' ? parsedJson(o.data.text) : null;
    if (!doc || !Number.isInteger(doc.revision)) return null;
    docs.push(doc);
  }
  return docs.map((doc, k) => ({ revision: doc.revision, changed: k ? fieldChanges(docs[k - 1], doc).filter((p) => p !== 'revision') : null, doc }));
}
// The ruled ledger holds when each route's writes run on by one revision from the common seed `from`, every write after the first
// changes a field (no revision-only write), and the fields each one changes are exactly the ruled ones, in order. Answers both
// ledgers, or null. Only then may an entry built on it read the engine's extra writes as the ruled transitions.
function ruledLedger(compared, m) {
  const t = storeLedger(compared.lists.marks[0]);
  const e = storeLedger(compared.lists.marks[1]);
  const fits = (l, want) => Boolean(l) && l.length === want.length
    && l.every((w, k) => w.revision === m.from + 1 + k && (k === 0 || (w.changed.length > 0 && JSON.stringify(w.changed) === JSON.stringify(want[k]))));
  return fits(t, m.today) && fits(e, m.engine) ? { today: t, engine: e } : null;
}
// One request of the reclaim's proof: a successful bodyless GET; `n` is its place in the run (0 the replan's Attributes read).
const RECLAIM_READS = [
  (t) => /^GET [^ ]+\/api\/data\/v9\.0\/EntityDefinitions\(LogicalName='[a-z_]+'\)\/Attributes\?\$select=/.test(t),
  (t) => /^GET [^ ]+\/api\/data\/v9\.0\/workflows\?\$select=workflowid%2Cstatecode%2Cstatuscode&\$filter=workflowid%20eq%20[0-9a-f-]{36}$/.test(t),
  (t) => /^GET [^ ]+\/api\/data\/v9\.0\/workflows\([0-9a-f-]{36}\)\?\$select=workflowid$/.test(t),
  (t) => /^GET [^ ]+\/api\/data\/v9\.0\/workflows\([0-9a-f-]{36}\)\/Microsoft\.Dynamics\.CRM\.RetrieveProcessWithWfomJson$/.test(t),
];
const workflowOf = (t) => (/workflowid%20eq%20([0-9a-f-]{36})$|workflows\(([0-9a-f-]{36})\)/.exec(t) || []).slice(1).find(Boolean);
const MATCHERS = {
  // A Content-Length header equal to the byte count of the body sent with it, and only that header.
  'content-length-of-body': {
    rewrite: (o) => {
      if (!o || !Array.isArray(o.headers) || !o.body || !Number.isInteger(o.body.bytes)) return null;
      const at = o.headers.filter((h) => h[0] === 'Content-Length');
      if (at.length !== 1 || at[0][2] !== String(o.body.bytes)) return null;
      return { ...o, headers: o.headers.filter((h) => h[0] !== 'Content-Length') };
    },
  },
  // In the named function calls' parameter aliases only, the engine's %27 is today's raw apostrophe: the alias value is otherwise
  // byte for byte the same (no other escape, no other parameter, no reordering).
  'alias-apostrophe': {
    rewrite: (o, m) => {
      if (!o || typeof o.target !== 'string') return null;
      const q = o.target.indexOf('?');
      if (q < 0 || !m.calls.some((c) => o.target.slice(0, q).endsWith(c.call))) return null;
      const call = m.calls.find((c) => o.target.slice(0, q).endsWith(c.call));
      let changed = false;
      const params = o.target.slice(q + 1).split('&').map((p) => {
        const eq = p.indexOf('=');
        const name = p.slice(0, eq);
        if (eq < 0 || !call.aliases.includes(name) || !p.includes('%27')) return p;
        const value = p.slice(eq + 1);
        if (/%(?!27)[0-9A-Fa-f]{2}/.test(value)) return p;
        changed = true;
        return `${name}=${value.replace(/%27/g, '\'')}`;
      });
      return changed ? { ...o, target: `${o.target.slice(0, q)}?${params.join('&')}` } : null;
    },
  },
  // A private dry-body capture directory: the engine's basename prefix is today's; the rest of the path is kept.
  // Both fields that name a path (`path`, and a rename's `from`) are mapped, and only when both lie in such a directory; the
  // directory's own suffix (`<pid>-<tempdir-n>`, the recorder's volatile part) is kept, so the mapping is one to one.
  'dry-body-directory': {
    rewrite: (o, m) => {
      const at = (p) => (typeof p === 'string' ? dryDirectory(m).exec(p) : null);
      if (!o || !at(o.path) || (o.from !== undefined && !at(o.from))) return null;
      const map = (p) => p.replace(dryDirectory(m), (_, suffix, rest) => `${m.parent}/${m.today}${suffix}${rest}`);
      return { ...o, path: map(o.path), ...(o.from !== undefined ? { from: map(o.from) } : {}) };
    },
    unit: (o, m) => dryDirectory(m).exec(o.path)[1],
  },
  // Today's surplus identity reads: a GET of exactly this path, the engine keeping exactly `keep` of them.
  'surplus-read': {
    item: (o, m) => o && o.method === 'GET' && typeof o.target === 'string' && new URL(o.target.slice(4)).pathname === m.path && !new URL(o.target.slice(4)).search,
    holds: (today, engine, m, is) => engine.filter(is).length === m.keep,
  },
  // One successful bodyless GET of a row by its literal id, with a plain select, that the engine sends immediately before its
  // PATCH of that same row (a proof the row is still there before it is edited). An earlier read of the row does not matter.
  // The same read stands on the wire (a send and its answer) and among the offers (a sent call and its settled value).
  'row-read-before-edit': {
    item: (o, m) => {
      const r = asRequest(o);
      return Boolean(r) && r.method === 'GET' && new RegExp(`^GET [^ ]+/api/data/v9\\.0/${m.set}\\(([0-9a-f-]{36})\\)\\?\\$select=[^&]+$`).test(r.target) && !r.body && r.ok;
    },
    guard: (o, today, engine, m) => {
      const id = /\(([0-9a-f-]{36})\)/.exec(asRequest(o).target)[1];
      const next = asRequest(engine[engine.indexOf(o) + 1]);
      return Boolean(next) && next.method === 'PATCH' && new URL(next.target.slice(6)).pathname.endsWith(`/${m.set}(${id})`);
    },
  },
  // A Node request client's construction (the recorder's `transport` line), in the named fixtures only. Today's route builds a
  // throwaway one for the Dataverse origin at the inventory SDK (lib/sdk-first.js: its organization read), and its compat GETs then
  // leave on Node's global agent: the item is a second construction for the run's own Dataverse origin, with no overrides, whose
  // next send is a GET of that origin, made before any compat send of a run that makes one. The engine builds one per compat
  // origin on the invocation's own socket (host/build-write-parts.js compatRequest): the item is the only construction for its
  // origin, with exactly the socket's overrides, made right at that origin's first send, which is a GET, as every send to that
  // origin is. A construction after a send to its origin, a second one, one for another origin, on another socket, or one no
  // send uses is not the item.
  'transport-constructor': {
    item: (o, m) => Boolean(o) && o.ev === 'transport' && typeof o.environment === 'string',
    guard: (o, today, engine, m, at) => {
      const side = at.side === 'today' ? at.compared.today : at.compared.engine;
      const list = at.side === 'today' ? today : engine;
      const n = list.slice(0, at.k).filter((x) => x && x.ev === 'transport' && JSON.stringify(x) === JSON.stringify(o)).length;
      const facts = side.transportFacts.filter((x) => x.environment === o.environment && x.overrides === JSON.stringify(o.overrides));
      const fact = facts[n];
      if (!fact || !fact.next || fact.next.method !== 'GET') return false;
      if (at.side === 'today') {
        const own = side.transportFacts[0];
        return Boolean(own) && fact !== own && o.environment === own.environment && fact.overrides === '{}' && fact.next.origin === own.origin && !m.compat.some((c) => fact.before.has(c)) && m.compat.some((c) => side.sendsTo.has(c));
      }
      const gets = side.sendsTo.get(fact.origin) || [];
      return m.compat.includes(fact.origin) && fact.overrides === m.overrides && fact.next.origin === fact.origin && !fact.before.has(fact.origin)
        && side.transportFacts.filter((x) => x.origin === fact.origin).length === 1 && gets.length > 0 && gets.every((x) => x === 'GET');
    },
  },
  // One quarantine today's route makes and the engine's does not, inert by its shape (lib/managed-feature-contract.js:449–454,482:
  // after the activation is refused again today's route re-enters `prove`, which quarantines; the engine's reclaim fails in `apply`
  // at `send`, which does not). It names no scope (`scopes: []`) and only the root `id` both earlier holds of the run registered, so
  // the real barrier (lib/publication-barrier.js quarantine → registerKnown, blockScope) blocks nothing and tells no watcher. The item
  // is that exact record, e.g.
  //   {"act":"quarantine","scopes":[],"ids":["<root id>"],"label":"declared business rule \"…\" on <table> (managed-settlement-pending)"}
  // and only on today's side, where: both routes hold the root exactly twice before it, under one token, with no scope and that id
  // alone; it is the run's last barrier record and neither route has another quarantine; in the stream it stands after the one
  // refused (412) PATCH of that workflow row and before the run-end halt with the `halt` code, and both routes carry that refusal
  // and that halt alike.
  'inert-quarantine': {
    item: (o, m) => Boolean(o) && Object.keys(o).join() === 'act,scopes,ids,label' && o.act === 'quarantine' && Array.isArray(o.scopes) && o.scopes.length === 0
      && Array.isArray(o.ids) && o.ids.length === 1 && o.ids[0] === m.id && o.label === m.label,
    guard: (o, today, engine, m, at) => {
      if (at.side !== 'today' || !at.compared.today || !at.compared.engine) return false;
      const rootHold = (x) => Boolean(x) && x.act === 'hold' && Array.isArray(x.scopes) && x.scopes.length === 0 && Array.isArray(x.ids) && x.ids.length === 1 && x.ids[0] === m.id;
      const holds = (list) => list.filter((x) => x && x.act === 'hold');
      const [th, eh] = [holds(today), holds(engine)];
      if (th.length !== 2 || !th.every(rootHold) || th[0].token !== th[1].token || JSON.stringify(th) !== JSON.stringify(eh) || holds(today.slice(0, at.k)).length !== 2) return false;
      if (at.k !== today.length - 1 || today.some((x, i) => i !== at.k && x && x.act === 'quarantine') || engine.some((x) => x && x.act === 'quarantine')) return false;
      const parse = (s) => (typeof s === 'string' ? parsedJson(s) : s);
      const refusals = (side) => side.wire.map((s, i) => [parse(s), i]).filter(([w]) => w && w.method === 'PATCH' && typeof w.target === 'string'
        && new URL(w.target.slice(6)).pathname.endsWith(`/workflows(${m.id})`) && w.answer && w.answer.status === 412).map(([, i]) => i);
      const halts = (side) => side.marks.map((s, i) => [parse(s), i]).filter(([x]) => x && x.op === 'appendFileSync' && /\/build-log\.jsonl$/.test(x.path) && x.data && typeof x.data.text === 'string'
        && (() => { const v = parsedJson(x.data.text); return Boolean(v) && v.event === 'run-end' && v.status === 'halt' && v.code === m.halt; })()).map(([, i]) => i);
      const [t, e] = [at.compared.today, at.compared.engine];
      // The refusal as sent and answered; its headers may differ only as the wire's own entries allow (the stated body length), and are compared there.
      const refused = (x) => { const w = parse(x); return JSON.stringify([w.method, w.target, w.body, w.answer]); };
      const [tr, er, tq, eq] = [refusals(t), refusals(e), halts(t), halts(e)];
      if (tr.length !== 1 || er.length !== 1 || tq.length !== 1 || eq.length !== 1 || refused(t.wire[tr[0]]) !== refused(e.wire[er[0]]) || t.marks[tq[0]] !== e.marks[eq[0]]) return false;
      const where = (side, channel, idx, kind = 'item') => { const p = (side.order || []).find((x) => x.channel === channel && x.idx === idx && x.kind === kind); return p ? p.at : null; };
      const [answered, quarantined, halted] = [where(t, 'wire', tr[0], 'answer'), where(t, 'barrier', at.k), where(t, 'marks', tq[0])];
      return [answered, quarantined, halted].every((x) => x !== null) && answered < quarantined && quarantined < halted;
    },
  },
  // An uncontended lock cycle on one store file: its folder made sure of, the lock written, the same lock removed.
  'store-lock-cycle': {
    run: true,
    item: (o, m, k) => o && [
      () => o.op === 'mkdirSync' && o.path === m.folder && o.created === false,
      () => o.op === 'writeFileSync' && new RegExp(m.lock).test(o.path),
      () => o.op === 'rmSync' && new RegExp(m.lock).test(o.path) && o.recursive === false,
    ][k](),
    guard: (items) => items[1].path === items[2].path,
    length: 3,
    excess: true,
  },
  // The reclaim's one extra proof before its claim: the replan's Attributes read of the table, then the three reads that prove the
  // workflow row (its state, the row by id, its definition), all of one workflow. The three repeat, read for read, the three the
  // engine sent right before them, and the next request is the conditional PATCH of that same workflow row: an extra read anywhere
  // else, a fourth or a missing one, another row, or another PATCH after it is not the item. The workflows' entity-set name is
  // metadata, not proof: the SDK reads it once per run, before the first proof, and asking it again here is not the item either.
  'reclaim-proof-reads': {
    run: true,
    length: 4,
    item: (o, m, k) => { const r = asRequest(o); return Boolean(r) && r.method === 'GET' && !r.body && r.ok && RECLAIM_READS[k](r.target); },
    guard: (items, at) => {
      const ids = items.slice(1).map((o) => workflowOf(asRequest(o).target));
      if (!ids.every((id) => id && id === ids[0])) return false;
      const before = at.list.slice(at.k - 3, at.k).map((o) => asRequest(o));
      if (before.length !== 3 || !before.every((r, x) => r && r.target === asRequest(items[x + 1]).target)) return false;
      const next = asRequest(at.list[at.k + 4]);
      return Boolean(next) && next.method === 'PATCH' && new URL(next.target.slice(6)).pathname.endsWith(`/workflows(${ids[0]})`);
    },
  },
  // The reclaimed attempt's send-window counts at its new epoch: a dispatch counted, or a dispatch counted as not started, at
  // `epoch`, of a token that is an attempt's own in today's store writes and whose attempt the engine's store writes carry at that
  // epoch. Another act, another epoch, or a token no stored attempt holds is not the item.
  'reclaim-window-count': {
    item: (o, m) => Boolean(o) && ['attempt-dispatch', 'attempt-not-started'].includes(o.act) && o.epoch === m.epoch && typeof o.token === 'string',
    guard: (o, today, engine, m, at) => {
      const holds = (side, epoch) => (storeLedger(at.compared.lists.marks[side]) || []).some((w) => (w.doc.attempts || []).some((a) => a && a.token === o.token
        && (epoch === undefined || (a.sendWindow && a.sendWindow.epoch === epoch))));
      return holds(0) && holds(1, m.epoch);
    },
  },
  // One whole extra store write under the record lock: the folder, the lock written, the temp file opened, written, synced, closed
  // and renamed onto the store, the same lock removed. It is the item only while the ruled ledger holds and the revision it
  // writes is one the ledger has the engine add (not one of `pairs`). `ledgers` holds the ruled ledger per scenario:
//   { from: <the common seed's revision>, today: [null, [<fields>], …], engine: [null, …], pairs: { <engine revision>: <today's> } }
  'reclaim-ledger-write': {
    run: true,
    exact: true,
    length: 8,
    item: (o, m, k) => Boolean(o) && [
      () => o.op === 'mkdirSync' && o.path === '<run>/app/.maker-workspace' && o.created === false,
      () => o.op === 'writeFileSync' && STORE_LOCK.test(o.path),
      () => o.op === 'openSync' && STORE_TEMP.test(o.path),
      () => o.op === 'writeFileSync' && STORE_TEMP.test(o.path),
      () => o.op === 'fsyncSync' && STORE_TEMP.test(o.path),
      () => o.op === 'closeSync' && STORE_TEMP.test(o.path),
      () => o.op === 'renameSync' && STORE_FILE.test(o.path) && STORE_TEMP.test(o.from),
      () => o.op === 'rmSync' && STORE_LOCK.test(o.path) && o.recursive === false,
    ][k](),
    guard: (items, at, m) => {
      if (items[1].path !== items[7].path || ![3, 4, 5].every((x) => items[x].path === items[2].path) || items[6].from !== items[2].path) return false;
      if (items[6].path !== items[1].path.replace(/\.lock$/, '')) return false;
      const doc = items[3].data && typeof items[3].data.text === 'string' ? parsedJson(items[3].data.text) : null;
      const L = m.ledgers[at.scenario];
      const ledger = doc && L && !(String(doc.revision) in L.pairs) ? ruledLedger(at.compared, L) : null;
      // The write as the engine made it, not a paired write the rewrite already put at one of today's revisions.
      return Boolean(ledger) && ledger.engine.some((w) => w.revision === doc.revision && JSON.stringify(w.doc) === JSON.stringify(doc));
    },
  },
  // A store text (a write of the store's temp file among the marks, or the store file among the durable files) at an engine
  // revision `pairs` maps to one of today's: put in today's form by taking that write's revision and, of the named `fields`, the
  // values today's write holds. Everything else must already be today's, and only while the ruled ledger holds. The text keeps
  // its own layout (two-space JSON); its byte count follows the text.
  'reclaim-store-text': {
    rewrite: (o, m, at) => {
      if (!o || !at) return null;
      const inMarks = o.op === 'writeFileSync' && typeof o.path === 'string' && STORE_TEMP.test(o.path) && o.data && typeof o.data.text === 'string';
      const inFiles = o.ev === 'file' && typeof o.path === 'string' && STORE_FILE.test(o.path) && typeof o.text === 'string';
      if (!inMarks && !inFiles) return null;
      const text = inMarks ? o.data.text : o.text;
      const doc = parsedJson(text);
      const tail = text.endsWith('\n') ? '\n' : '';
      const L = m.ledgers[at.scenario];
      if (!L || !doc || JSON.stringify(doc, null, 2) + tail !== text || !(String(doc.revision) in L.pairs)) return null;
      const ledger = ruledLedger(at.compared, L);
      const today = ledger && ledger.today.find((w) => w.revision === L.pairs[doc.revision]);
      if (!today) return null;
      const changed = fieldChanges(today.doc, doc);
      if (!changed.includes('revision') || !changed.every((p) => p === 'revision' || m.fields.includes(p))) return null;
      const out = JSON.parse(text);
      for (const p of changed) {
        const keys = p.split('.');
        const read = keys.reduce((x, k) => x[k], today.doc);
        keys.slice(0, -1).reduce((x, k) => x[k], out)[keys[keys.length - 1]] = read;
      }
      const next = JSON.stringify(out, null, 2) + tail;
      return inMarks ? { ...o, data: { ...o.data, text: next, ...(Number.isInteger(o.data.bytes) ? { bytes: o.data.bytes + Buffer.byteLength(next) - Buffer.byteLength(text) } : {}) } } : { ...o, text: next };
    },
  },
  // The whole build's own retry delay, where it is printed and written (build-model-app.js: the stderr line, the build log's retry
  // step, the status file's last label), e.g.
  //   ⟳ transient error in views — retrying (attempt 1/3) after 3714ms…
  //   {"event":"step","phase":"views","status":"retry","label":"transient error (attempt 1/3) — retrying in 3714ms",…}
  // Its delay is backoffMs: min(cap, base · 2^(attempt−1)) plus a draw below `jitter` ms from the seeded Math.random. Each route draws
  // that sequence in another order before it (today's HTTP backoff jitter draws from Math.random, the engine's from crypto bytes), so
  // the same retry lands on another value of the same range. The engine's value is put in today's form only where both lie in that
  // range for the same attempt, today's run has one value for that attempt, and the printed or written text otherwise is today's; a
  // lock's wait (another label, another range) and a throttled ask (a wait the service set) are not this. A text whose digest or byte
  // count is kept beside it has both taken again from the rewritten text (a digest only if it was that text's own).
  'retry-delay-draw': {
    rewrite: (o, m, at) => {
      if (!o || !at || !at.compared) return null;
      const SHAPES = [/(transient error in [\w-]+ — retrying \(attempt (\d+)\/\d+\) after )(\d+)(ms…)/g, /(transient error \(attempt (\d+)\/\d+\) — retrying in )(\d+)(ms)/g];
      const inRange = (attempt, ms) => { const low = Math.min(m.cap, m.base * 2 ** (attempt - 1)); return ms >= low && ms < low + m.jitter; };
      const todays = new Map();
      for (const c of CHANNELS) {
        for (const s of at.compared.lists[c][0]) for (const re of SHAPES) for (const x of s.matchAll(re)) {
          const values = todays.get(Number(x[2])) || new Set();
          todays.set(Number(x[2]), values.add(Number(x[3])));
        }
      }
      let changed = false;
      let refused = false;
      const swap = (text) => SHAPES.reduce((t, re) => t.replace(re, (all, lead, attempt, ms, tail) => {
        const values = todays.get(Number(attempt));
        const today = values && values.size === 1 ? [...values][0] : null;
        if (today === null || !inRange(Number(attempt), Number(ms)) || !inRange(Number(attempt), today)) { refused = true; return all; }
        if (today !== Number(ms)) changed = true;
        return `${lead}${today}${tail}`;
      }), text);
      const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
      const walk = (v) => {
        if (typeof v === 'string') return swap(v);
        if (Array.isArray(v)) return v.map(walk);
        if (!v || typeof v !== 'object') return v;
        const out = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
        if (typeof v.text === 'string' && out.text !== v.text) {
          if (v.sha256 !== undefined && v.sha256 !== sha(v.text)) refused = true;
          if (v.sha256 !== undefined) out.sha256 = sha(out.text);
          // A durable file's count is of its raw bytes, before the recorder put its placeholders in the text: it moves by the text's own change.
          if (Number.isInteger(v.bytes)) out.bytes = v.bytes + Buffer.byteLength(out.text) - Buffer.byteLength(v.text);
        }
        return out;
      };
      const r = walk(o);
      return changed && !refused ? r : null;
    },
  },
};

/** The allow-list's entries checked for shape; anything outside it throws. */
function checkedEntries(entries) {
  if (!Array.isArray(entries) || !Object.isFrozen(entries)) throw new Error('the allow-list is a frozen array');
  const ids = new Set();
  for (const e of entries) {
    if (!e || typeof e.id !== 'string' || !e.id || ids.has(e.id)) throw new Error(`an allow-list entry with no id or a repeated one: ${JSON.stringify(e && e.id)}`);
    ids.add(e.id);
    if (typeof e.reason !== 'string' || e.reason.trim().length < 20) throw new Error(`${e.id}: an allow-list entry needs its reason in plain words`);
    if (!ENTRY_KINDS.has(e.kind)) throw new Error(`${e.id}: no such kind ${JSON.stringify(e.kind)}`);
    // One channel, or a frozen list of them for a class whose one value is printed and written in several (its bound counts them all).
    const channels = Array.isArray(e.channel) ? e.channel : [e.channel];
    if (!channels.length || (Array.isArray(e.channel) && !Object.isFrozen(e.channel)) || !channels.every((c) => CHANNELS.includes(c))) throw new Error(`${e.id}: no such channel ${JSON.stringify(e.channel)}`);
    if (!e.match || !MATCHERS[e.match.is]) throw new Error(`${e.id}: no such match ${JSON.stringify(e.match && e.match.is)}`);
    const m = MATCHERS[e.match.is];
    if ((e.kind === 'engine-rewrite') !== Boolean(m.rewrite)) throw new Error(`${e.id}: the match ${e.match.is} is not a ${e.kind}`);
    const bounds = typeof e.bound === 'number' ? [e.bound] : (e.bound && typeof e.bound === 'object' ? Object.values(e.bound) : []);
    if (!bounds.length || !bounds.every((b) => Number.isInteger(b) && b > 0 && b < 1000)) throw new Error(`${e.id}: an allow-list entry needs a finite bound`);
    if (e.exact !== undefined && (e.exact !== true || typeof e.bound !== 'object')) throw new Error(`${e.id}: only a per-scenario bound is frozen exact (exact: true)`);
  }
  return entries;
}
const boundOf = (e, scenario) => (typeof e.bound === 'number' ? e.bound : (e.bound[scenario] || 0));

/**
 * A comparison (compareRoutes) through the allow-list: per channel the entries' rewrites, then their today-only and engine-only
 * removals of unmatched items, up to each bound; what is left is compared again. Answers { left (channel → hunks, plus the order
 * entry when there is one), absorbed (id → count), over (ids whose bound was reached with items still left) }.
 */
function classifyRoutes(scenario, compared, entries) {
  checkedEntries(entries);
  const absorbed = {};
  const over = new Set();
  const left = {};
  const take = (e, n = 1) => {
    const now = absorbed[e.id] || 0;
    if (now + n > boundOf(e, scenario)) { over.add(e.id); return false; }
    absorbed[e.id] = now + n;
    return true;
  };
  for (const c of CHANNELS) {
    const [rawToday, rawEngine] = compared.lists[c];
    const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
    let today = rawToday.map(parse);
    let engine = rawEngine.map(parse);
    let tText = [...rawToday];
    let eText = [...rawEngine];
    const own = entries.filter((e) => (Array.isArray(e.channel) ? e.channel.includes(c) : e.channel === c));
    // Rewrites: each engine item at most once, by the first entry whose match recognises it; a unit (a capture directory) is
    // counted once however many of its items are rewritten.
    for (const e of own.filter((x) => x.kind === 'engine-rewrite')) {
      const m = MATCHERS[e.match.is];
      const units = new Set();
      eText = eText.map((s, j) => {
        if (tText.includes(s)) return s;
        const r = m.rewrite(engine[j], e.match, { compared, scenario });
        if (!r) return s;
        const unit = m.unit ? m.unit(engine[j], e.match) : j;
        if (!units.has(unit) && !take(e)) return s;
        units.add(unit);
        engine[j] = r;
        return JSON.stringify(r);
      });
    }
    // Removals of unmatched items only.
    for (const e of own.filter((x) => x.kind !== 'engine-rewrite')) {
      const m = MATCHERS[e.match.is];
      const onToday = e.kind === 'today-only';
      const unmatched = new Set();
      for (const [op, i, j] of editScript(tText, eText)) if (op === (onToday ? '-' : '+')) unmatched.add(onToday ? i : j);
      const side = onToday ? today : engine;
      const drop = new Set();
      const len = m.run ? (m.length || e.match.targets.length) : 1;
      const runs = (list) => {
        const found = [];
        for (let k = 0; k + len <= list.length; k += 1) {
          const items = list.slice(k, k + len);
          if (!items.every((o, x) => m.item(o, e.match, x))) continue;
          if (m.guard && !(m.run ? m.guard(items, { list, k, compared, scenario }, e.match) : m.guard(items[0], today, engine, e.match, { side: onToday ? 'today' : 'engine', k, compared }))) continue;
          found.push(k);
          k += len - 1;
        }
        return found;
      };
      if (m.excess) {
        // Only the cycles the engine has beyond today's own are taken, those the diff left unmatched first. Entries of one shape
        // share the surplus, each up to its own bound for the scenario; what none of them takes stays a difference.
        const mine = runs(engine);
        let surplus = mine.length - runs(today).length;
        const span = (k) => Array.from({ length: len }, (_, x) => k + x);
        const ranked = [...mine.filter((k) => span(k).every((x) => unmatched.has(x))), ...mine.filter((k) => !span(k).every((x) => unmatched.has(x)))];
        for (const k of ranked) {
          if (surplus <= 0 || (absorbed[e.id] || 0) >= boundOf(e, scenario) || !take(e)) break;
          span(k).forEach((x) => drop.add(x));
          surplus -= 1;
        }
      } else {
        // An item its guard pins to its own content (`exact`) is taken where it stands, however the diff aligned the repeated
        // lines around it; any other item only where the diff left it unmatched.
        for (const k of runs(side)) {
          const idx = Array.from({ length: len }, (_, x) => k + x);
          if (!m.exact && !idx.every((x) => unmatched.has(x))) continue;
          if (!take(e)) break;
          idx.forEach((x) => drop.add(x));
        }
      }
      if (m.holds && drop.size) {
        const is = (o) => m.item(o, e.match);
        if (!m.holds(today, engine, e.match, is)) { absorbed[e.id] = (absorbed[e.id] || 0) - drop.size; drop.clear(); over.add(e.id); }
      }
      if (onToday) { today = today.filter((_, x) => !drop.has(x)); tText = tText.filter((_, x) => !drop.has(x)); } else { engine = engine.filter((_, x) => !drop.has(x)); eText = eText.filter((_, x) => !drop.has(x)); }
    }
    const hunks = diffLists(tText, eText);
    if (hunks.length) left[c] = hunks;
  }
  if (compared.differences.order) left.order = compared.differences.order;
  for (const id of Object.keys(absorbed)) if (!absorbed[id]) delete absorbed[id];
  return { left, absorbed, over: [...over] };
}

/**
 * The entries frozen `exact` that absorbed fewer than their bound in a scenario they name (classifyRoutes' `absorbed`): a frozen
 * count is the count, so one item fewer is a difference just as one more is (`over`). Answers null, or { why }.
 */
function exactShortfalls(scenario, absorbed, entries) {
  const short = checkedEntries(entries).filter((e) => e.exact && (absorbed[e.id] || 0) < boundOf(e, scenario));
  return short.length ? { why: short.map((e) => `${e.id} absorbed ${absorbed[e.id] || 0}, not its frozen ${boundOf(e, scenario)}`).join('; ') } : null;
}

/** The entries that absorbed nothing over a whole classification run (a map of scenario → classifyRoutes' answer): dead ones. */
function deadEntries(entries, results) {
  const used = new Set();
  for (const r of Object.values(results)) for (const id of Object.keys(r.absorbed)) used.add(id);
  return checkedEntries(entries).map((e) => e.id).filter((id) => !used.has(id));
}

// THE EPOCH HOLD AT THE PORT ENTRY. On the engine route a managed attempt's hand-off re-reads its store under the store's
// record lock and keeps that lock through the last checks, the books and the call to the port, letting it go as soon as that
// call returns (engine/gates/final-leave.js heldLeave → lib/managed-epoch-hold.js holdAttemptEpoch). In a recording that is one
// lock written and removed with nothing between them but the port's synchronous entry (engine-route-preload.js `port-entry`),
// and the attempt that entry handed over is sent on the socket only after the release:
//   370 mkdirSync <run>/app/.maker-workspace        371 writeFileSync …managed-bindings.<64 hex>.json.lock
//       (port-entry {port 1, attempt 31, o 31, at 348, held 24}: the first line written after it is 372)
//   372 rmSync …json.lock                           373 send {offer 31, POST …CreateProcessWithWfomJson, node}
// Every write of the lock is matched to its own removal. A cycle with exactly one entry between write and removal and nothing
// else is a hold; one with no entry and nothing else is an ordinary uncontended cycle (today's route has those too); one that
// spans an entry and anything else — a store write, the send, its answer — or two entries, or a removal never made, is a problem.
// `lock` is the lock path's pattern. Lines are counted with the header as line 0, as an entry's `at` counts them.
// Answers { holds: [{ acquire, release, port, attempt, offer, request, send }], plain, problems }.
function epochHolds(text, evidence, { lock }) {
  const lines = String(text).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const pattern = new RegExp(lock);
  const entries = (evidence || []).filter((e) => e.ev === 'port-entry');
  const snaps = (evidence || []).filter((e) => e.ev === 'port-snapshot');
  const final = snaps.find((x) => x.at === 'exit') || snaps.find((x) => x.at === 'cut') || null;
  // Inside a derived view's call the lines written so far are held and written once it returns, so the entry stands after
  // them; a view call of no inner offer writes its own offer line first (entryPlaces above).
  const after = (e) => e.at + (e.held || 0) + (e.held !== undefined && !e.o ? 1 : 0);
  const problems = [];
  const holds = [];
  let plain = 0;
  lines.forEach((l, i) => {
    if (!(l.ev === 'mark' && l.op === 'writeFileSync' && pattern.test(l.path))) return;
    let j = i + 1;
    while (j < lines.length && !(lines[j].ev === 'mark' && lines[j].op === 'rmSync' && lines[j].path === l.path)) j += 1;
    const inside = entries.filter((e) => after(e) > i && after(e) <= j);
    if (j === lines.length) {
      if (inside.length) problems.push(`a lock written at line ${i} around a port entry is never released`);
      return;
    }
    if (inside.length === 0) {
      if (j === i + 1) plain += 1;
      return;
    }
    if (inside.length > 1 || j !== i + 1 || lines[j].recursive !== false) {
      problems.push(`the lock held from line ${i} to line ${j} spans ${inside.length} port entr${inside.length === 1 ? 'y' : 'ies'} and ${j - i - 1} other line(s)`);
      return;
    }
    const e = inside[0];
    const port = final && final.ports[e.port - 1];
    const a = port && port.attempts[e.attempt - 1];
    if (!a) { problems.push(`the port entry held at line ${i} is no attempt the ports recorded`); return; }
    const hold = { acquire: i, release: j, port: e.port, attempt: e.attempt, offer: e.o, request: a.request, send: null };
    holds.push(hold);
    // A refused attempt hands nothing over: it has no send to come after the release.
    if (a.request === null) return;
    const k = lines.findIndex((x, n) => n > j && x.ev === 'send' && x.node === true && x.offer === e.o);
    const u = k === -1 ? null : new URL(lines[k].url);
    if (k === -1 || `${lines[k].method} ${u.pathname}${u.search}` !== a.request) problems.push(`the attempt held at line ${i} (offer ${e.o}) is not the next Node send of its offer after the release`);
    else hold.send = k;
    const before = lines.findIndex((x, n) => n < i && x.ev === 'send' && x.node === true && x.offer === e.o && x.attempt === (k === -1 ? NaN : lines[k].attempt) && x.call === (k === -1 ? NaN : lines[k].call));
    if (before !== -1) problems.push(`the attempt held at line ${i} was sent before its hold`);
  });
  return { holds, plain, problems };
}

/**
 * The lock cycles an allowed store-lock-cycle entry absorbs, held to what they stand for. In a scenario any such entry names, the
 * engine run's cycles on that lock (epochHolds) must be exactly: as many epoch holds as the entries marked `hold` allow for the
 * scenario, each released before its own attempt is sent, and today's plain cycles plus as many as the other entries allow; and
 * neither run may have a cycle epochHolds calls a problem. The bounds count the cycles the diff leaves over; this counts them where
 * they stand, so a hold lost, one more plain cycle in its place, or a lock kept past its send or its answer is a difference.
 * runs is { todayText, engineText, engineEvidence }, the engine text as recorded (witness and all, its lines as the evidence counts
 * them). Answers null, or { why }.
 */
function lockCyclesHeld(scenario, runs, entries) {
  const named = checkedEntries(entries).filter((e) => e.match.is === 'store-lock-cycle' && boundOf(e, scenario) > 0);
  if (!named.length) return null;
  if (!runs || typeof runs.engineText !== 'string' || typeof runs.todayText !== 'string') return { why: 'the lock cycles were not checked against the recorded runs' };
  const locks = [...new Set(named.map((e) => e.match.lock))];
  if (locks.length !== 1) return { why: `the allowed lock cycles name ${locks.length} locks` };
  const want = (hold) => named.filter((e) => Boolean(e.match.hold) === hold).reduce((n, e) => n + boundOf(e, scenario), 0);
  const engine = epochHolds(runs.engineText, runs.engineEvidence, { lock: locks[0] });
  const today = epochHolds(runs.todayText, [], { lock: locks[0] });
  const problems = [...today.problems.map((p) => `today: ${p}`), ...engine.problems.map((p) => `engine: ${p}`)];
  if (problems.length) return { why: problems.join('; ') };
  if (today.holds.length) return { why: `today's run holds its lock around ${today.holds.length} port entr${today.holds.length === 1 ? 'y' : 'ies'}` };
  if (engine.holds.length !== want(true)) return { why: `the engine holds its lock around ${engine.holds.length} port entries, not the allowed ${want(true)}` };
  const late = engine.holds.find((h) => h.send === null || !(h.release < h.send));
  if (late) return { why: `the hold from line ${late.acquire} is not released before its attempt is sent` };
  if (engine.plain !== today.plain + want(false)) return { why: `the engine has ${engine.plain} plain lock cycles, not today's ${today.plain} and the allowed ${want(false)}` };
  return null;
}

module.exports = { lockCyclesHeld, exactShortfalls, PAIRED_PROBES, pairProbe, projectTarget, sameTarget, factsOnEngine, WITNESS, WITNESS_PATH, SLEEPS_PATH, witnessOf, witnessProblems, portEvidenceProblems, withoutWitness, withoutSleeps, KNOWN_FIELDS, OMITTED, RERECORD_CLASSES, settledHeaderNameCase, CHANNELS, readEvents, projectRun, aliasNonces, aliasMinted, diffLists, inversionsOf, compareRoutes, checkedEntries, classifyRoutes, deadEntries, epochHolds, storeLedger, fieldChanges };
