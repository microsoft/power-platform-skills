'use strict';
// The build route's parity: a run of a committed route-oracle scenario on the engine build route, the product's own selection
// (helpers/engine-route-preload.js witnesses it), is held to the recording today's route made. These tests hold the controls exact and
// prove the route witness tells an apply on the root's port from one off it, from a root that loaded and sent nothing, and from a run
// whose selection was handed a host (today's route pinned by name, leaked into an engine run).
require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const recorder = require('./helpers/route-oracle-recorder.js');
const { ORACLE, tempDir } = require('./helpers/route-oracle-kit.js');
const { readFixture } = require('./record-route-oracle.js');
const { recordingsSkip } = require('./helpers/recordings-dir.js');
// Loaded here, not in a test: its folders' removal (helpers/temp-dirs.js) is a hook on whichever test is running when it loads, so a later
// test's certificate folder would outlive the file.
const { makeTestCertificate } = require('./helpers/test-certificate.js');
const { witnessOf, witnessProblems, portEvidenceProblems, withoutWitness, withoutSleeps, pairProbe, projectTarget, sameTarget, factsOnEngine, projectRun, aliasNonces, compareRoutes, checkedEntries, classifyRoutes, deadEntries, aliasMinted, CHANNELS } = require('./helpers/route-parity.js');

const PRELOAD = path.join(__dirname, 'helpers', 'engine-route-preload.js');
const skip = recordingsSkip('route-oracle');

// One replay of a committed recording on the engine route: the entry is given the recording's inputs and answered from its
// completions, exactly as record-route-oracle.js --check replays it. A build takes the product's own selection unless `buildRoute`
// says otherwise ('ambient': the ambient host named, route-oracle-recorder.js buildRoutePreloads); a verify chooses no build route.
async function replayOnEngine(t, operation, scenario, buildRoute = operation === 'verify' ? undefined : null) {
  const expected = readFixture(path.join(ORACLE, operation, `${scenario}.jsonl`));
  const header = JSON.parse(expected.slice(0, expected.indexOf('\n')));
  const work = tempDir(t, `parity-${scenario}-${buildRoute}`);
  const run = await recorder.runEntry({ header, mode: 'replay', workDir: work, preloads: [PRELOAD], buildRoute });
  return { expected, actual: recorder.oracleLines(header, run), witness: witnessOf(run.dirs.work), run };
}

// The standalone verify command never selects a build host, so it stays on today's route, every line of it.
const VERIFY_CONTROLS = ['built-app', 'captions-exported', 'captions-exported-stale', 'missing-view', 'themed-app'];

test('every standalone verify run is today\'s, line for line, selects no build host and makes no root port', { skip }, async (t) => {
  for (const scenario of VERIFY_CONTROLS) {
    const { expected, actual, witness } = await replayOnEngine(t, 'verify', scenario);
    assert.deepEqual(witnessProblems(witness, { apply: false, selects: false }), [], `${scenario}: the witness of a control`);
    const diff = recorder.diffLines(expected, withoutWitness(actual));
    assert.deepEqual(diff, [], `${scenario}: the control's recording`);
  }
});

test('on the product\'s own selection an apply sends through the root\'s own port: the witness counts its attempts there', { skip }, async (t) => {
  const { witness } = await replayOnEngine(t, 'build', 'cold-representative');
  assert.deepEqual(witnessProblems(witness, { apply: true, selects: true }), []);
  assert.deepEqual(witness.selections.map((s) => [s.named, s.route]), [[false, 'engine']]);
  assert.deepEqual(witness.edges.map((e) => e.target), ['host', 'parts', 'root'], 'the engine host, then its make\'s parts and root, each once');
  assert.ok(witness.ports.length >= 1 && witness.ports[0].attempts >= 1, JSON.stringify(witness));
});

test('today\'s route pinned by name into an engine run is caught by the witness: the selection was handed the ambient host', { skip }, async (t) => {
  const { witness } = await replayOnEngine(t, 'build', 'cold-representative', 'ambient');
  assert.deepEqual(witness.selections.map((s) => [s.named, s.route]), [[true, 'ambient']]);
  assert.deepEqual(witness.ports, [], 'the ambient host made no root port');
  assert.match(witnessProblems(witness, { apply: null, selects: true }).join(), /handed a host/);
  assert.match(witnessProblems(witness, { apply: true, selects: true }).join(), /handed a host.*selected onto "ambient"/);
});

test('the route witness is no proof unless the selection was handed no host, the root\'s port carried an apply\'s sends, a control made none, and the engine host, its parts and the root came in through their edges', () => {
  const picked = (route, named = false) => ({ named, route });
  const ports = [{ attempts: 2, requests: ['GET /api/data/v9.0/EntityDefinitions', null] }];
  // Who loaded each target, innermost frame first, as helpers/engine-edges.js recordEdges notes it.
  const make = [{ fn: 'make', file: 'scripts/host/engine-build-host.js' }];
  const edges = [
    { target: 'host', frames: [{ fn: 'engine', file: 'scripts/build-model-app.js' }, { fn: 'selectBuildHost', file: 'scripts/host/build-host-select.js' }] },
    { target: 'parts', frames: make },
    { target: 'root', frames: make },
  ];
  const carried = { selections: [picked('engine')], ports, edges };
  const none = (w) => ({ ...w, edges: [] });
  const selects = true;
  assert.deepEqual(witnessProblems(carried, { apply: true, selects }), []);
  assert.deepEqual(witnessProblems(none({ selections: [picked('ambient')], ports: [] }), { apply: false, selects }), []);
  assert.deepEqual(witnessProblems(none({ selections: [], ports: [] }), { apply: false, selects: false }), []);
  // A root that loaded and made its port, but sent nothing through it, did not run the apply.
  assert.match(witnessProblems({ ...carried, ports: [{ attempts: 0, requests: [] }] }, { apply: true, selects }).join(), /nothing was sent/);
  assert.match(witnessProblems({ ...carried, ports: [] }, { apply: true, selects }).join(), /off the root/);
  assert.match(witnessProblems(none({ selections: [picked('ambient')], ports }), { apply: true, selects }).join(), /selected onto "ambient"/);
  assert.match(witnessProblems(none({ selections: [picked('ambient')], ports }), { apply: null, selects }).join(), /made 1 root port/);
  assert.match(witnessProblems(carried, { apply: false, selects }).join(), /a control was selected onto the engine route.*a control made 1 root port/);
  // A selection handed a host is no product selection, whichever host it was handed and whatever it chose; a witness that noted none is no proof either.
  assert.match(witnessProblems({ ...carried, selections: [picked('engine', true)] }, { apply: true, selects }).join(), /handed a host/);
  assert.match(witnessProblems(none({ selections: [picked('ambient', true)], ports: [] }), { apply: false, selects }).join(), /handed a host/);
  assert.match(witnessProblems({ ...carried, selections: [{ route: 'engine' }] }, { apply: true, selects }).join(), /handed a host/);
  assert.match(witnessProblems({ ...carried, selections: [picked('engine'), picked('engine')] }, { apply: true, selects }).join(), /selected 2 times/);
  assert.match(witnessProblems(none({ selections: [picked('engine')], ports: [] }), { apply: false, selects: false }).join(), /chooses no build route selected/);
  for (const missing of [null, undefined, {}, { route: 'engine', ports }, { selections: [] }]) assert.match(witnessProblems(missing, { apply: true, selects }).join(), /no route witness/);
  // The loads: recorded at all, each through its edge and once, all three behind a root port, none off the engine route.
  assert.match(witnessProblems({ selections: [picked('engine')], ports }, { apply: true, selects }).join(), /recorded no loads/);
  assert.match(witnessProblems({ ...carried, edges: [{ ...edges[0], frames: [{ fn: 'load', file: 'scripts/plant.js' }] }, ...edges.slice(1)] }, { apply: true, selects }).join(), /loaded by load in scripts\/plant\.js/);
  assert.match(witnessProblems({ ...carried, edges: [...edges, edges[2]] }, { apply: true, selects }).join(), /build-root\.js was loaded 2 times/);
  assert.match(witnessProblems({ ...carried, edges: edges.slice(0, 1) }, { apply: true, selects }).join(), /without the engine host's make loading the parts and the root/);
  assert.match(witnessProblems({ selections: [picked('ambient')], ports: [], edges: edges.slice(0, 1) }, { apply: null, selects }).join(), /onto "ambient" loaded host/);
  // A plan or a preview on the plan host: its one session's port, no engine host, parts or root, and none of today's client.
  const planned = { selections: [picked('plan')], ports, edges: [], ambient: { clients: 0, builds: 0 } };
  assert.deepEqual(witnessProblems(planned, { apply: false, selects }), []);
  assert.deepEqual(witnessProblems(planned, { apply: null, selects }), []);
  assert.match(witnessProblems(planned, { apply: true, selects }).join(), /selected onto "plan", not the engine route/);
  assert.match(witnessProblems({ ...planned, ambient: { clients: 1, builds: 0 } }, { apply: false, selects }).join(), /made today's client 1 time\(s\) and today's build 0 time\(s\)/);
  assert.match(witnessProblems({ ...planned, ambient: { clients: 0, builds: 1 } }, { apply: false, selects }).join(), /today's build 1 time\(s\)/);
  assert.match(witnessProblems({ ...planned, ambient: undefined }, { apply: false, selects }).join(), /counted no construction of today's client/);
  assert.match(witnessProblems({ ...planned, ports: [...ports, ...ports] }, { apply: false, selects }).join(), /the plan host made 2 port\(s\)/);
  assert.match(witnessProblems({ ...planned, edges: edges.slice(0, 1) }, { apply: false, selects }).join(), /onto "plan" loaded host/);
});

test('the matrix removes a run\'s folder with retries, and a folder Windows still holds is reported, not thrown over the run\'s result', (t) => {
  const { removeWork } = require('./record-route-parity.js');
  const real = fs.rmSync;
  const calls = [];
  t.after(() => { fs.rmSync = real; });
  fs.rmSync = (dir, options) => { calls.push(options); throw Object.assign(new Error(`EPERM: operation not permitted, rmdir '${dir}'`), { code: 'EPERM' }); };
  const written = [];
  const write = process.stderr.write;
  process.stderr.write = (text) => { written.push(String(text)); return true; };
  let removed;
  try { removed = removeWork('C:\\work\\route-parity-x'); } finally { process.stderr.write = write; }
  assert.equal(removed, false);
  assert.deepEqual(calls, [{ recursive: true, force: true, maxRetries: 10, retryDelay: 100 }]);
  assert.match(written.join(''), /route parity: could not remove .*route-parity-x: EPERM/);
});

test('the parity preloads\' own lines are taken out only when each is there exactly once', () => {
  const head = JSON.stringify({ scenario: 'x' });
  const line = JSON.stringify({ ev: 'mark', op: 'writeFileSync', path: '<work>/route-witness.json', data: { text: '{}' } });
  const sleeps = JSON.stringify({ ev: 'mark', op: 'writeFileSync', path: '<work>/route-sleeps.json', data: { text: '{}' } });
  const end = JSON.stringify({ ev: 'end', status: 0 });
  assert.equal(withoutWitness([head, end, sleeps, line, ''].join('\n')), [head, end, ''].join('\n'));
  assert.equal(withoutSleeps([head, end, sleeps, ''].join('\n')), [head, end, ''].join('\n'));
  assert.throws(() => withoutWitness([head, end, line, ''].join('\n')), /exactly one sleep trace/);
  assert.throws(() => withoutSleeps([head, end, line, ''].join('\n')), /found 0/);
  assert.throws(() => withoutWitness([head, end, sleeps, ''].join('\n')), /exactly one route witness/);
  assert.throws(() => withoutWitness([head, line, end, line, sleeps, ''].join('\n')), /found 2/);
  // A run's own write elsewhere is the run's, never the witness's.
  const own = JSON.stringify({ ev: 'mark', op: 'writeFileSync', path: '<run>/route-witness.json' });
  assert.throws(() => withoutWitness([head, own, sleeps, end, ''].join('\n')), /found 0/);
});

// The Node peer the engine route's requests meet: driven here the way scripts/host/node/http.js dispatch drives Node's request.
// A port snapshot and an engine run around it, for the pairing of the ports' own record with the run's Node sends.
const PID = 4242;
const nodeSend = (call, method, where, extra = {}) => ({ ev: 'send', op: `${method} https://contoso.crm.dynamics.com${where}`, call, attempt: 1, method, url: `https://contoso.crm.dynamics.com${where}`, node: true, ...extra });
const answerTo = (s) => ({ ev: 'answer', op: s.op, call: s.call, attempt: s.attempt, status: 204 });
const attempt = (n, request, extra = {}) => ({ attempt: n, offer: n, request, accepted: true, delivery: 'flushed', ...extra });
const snapshotAt = (at, ...ports) => ({ ev: 'port-snapshot', at, pid: PID, ports: ports.map((attempts) => ({ attempts })) });
// The witness file a run with these ports' record at exit leaves, and the mark its write leaves in the run's recording.
const witnessOfSnap = (snap) => ({ selections: [{ named: false, route: 'engine' }], ports: snap.ports.map((p) => ({ attempts: p.attempts.length, requests: p.attempts.map((a) => a.request) })) });
const witnessLineOf = (snap) => {
  const text = JSON.stringify(witnessOfSnap(snap));
  return { ev: 'mark', op: 'writeFileSync', path: '<work>/route-witness.json', data: { bytes: Buffer.byteLength(text), sha256: require('node:crypto').createHash('sha256').update(text).digest('hex') } };
};
const runText = (...events) => `${[{ schema: 'synthetic' }, ...events].map((e) => JSON.stringify(e)).join('\n')}\n`;
// The witness file is the last exit snapshot's (a killed run's is never written, and none is given).
const witnessFor = (evidence) => { const exit = evidence.filter((e) => e.at === 'exit').pop(); return exit ? witnessOfSnap(exit) : null; };
const portProblems = (events, evidence, witness = witnessFor(evidence)) => portEvidenceProblems(runText(...events), evidence, { pid: PID, witness }).problems;
test('the ports\' own record pairs one to one with a run\'s Node sends, at exit and at a cut that kills the run', () => {
  const read = nodeSend(1, 'GET', '/api/data/v9.0/x');
  const create = nodeSend(1, 'POST', '/api/data/v9.0/y');
  const retry = { ...create, attempt: 2 };
  const bootstrap = { ...nodeSend(1, 'GET', '/api/data/v9.2/WhoAmI'), node: undefined };
  const exit = snapshotAt('exit', [attempt(1, 'GET /api/data/v9.0/x'), attempt(2, 'POST /api/data/v9.0/y'), attempt(3, 'POST /api/data/v9.0/y'), attempt(4, null, { accepted: false, delivery: 'unsent' })]);
  const normal = [bootstrap, answerTo(bootstrap), read, answerTo(read), create, answerTo(create), retry, answerTo(retry), witnessLineOf(exit)];
  // Positive: an exited run, a retry its own attempt, an attempt never handed over no send, a bootstrap read counted apart.
  assert.deepEqual(portEvidenceProblems(runText(...normal), [exit], { pid: PID, witness: witnessOfSnap(exit) }), { problems: [], paired: 3, other: 1 });
  // Positive: a run killed at its last POST (unanswered, delivery unknown), and a cut after an acknowledged answer.
  const cut = { ev: 'cancel', signal: 'SIGINT', handled: false };
  const atSend = snapshotAt('cut', [attempt(1, 'GET /api/data/v9.0/x'), attempt(2, 'POST /api/data/v9.0/y', { delivery: 'unknown' })]);
  assert.deepEqual(portProblems([read, answerTo(read), create, cut], [atSend]), []);
  const after = snapshotAt('cut', [attempt(1, 'GET /api/data/v9.0/x'), attempt(2, 'POST /api/data/v9.0/y')]);
  assert.deepEqual(portProblems([read, answerTo(read), create, answerTo(create), { ...cut, after: 'acknowledge' }], [after]), []);
  // Positive: a cut the process survived; its record at exit begins with the one at the cut.
  const survived = snapshotAt('exit', [attempt(1, 'GET /api/data/v9.0/x'), attempt(2, 'POST /api/data/v9.0/y', { delivery: 'flushed' })]);
  assert.deepEqual(portProblems([read, answerTo(read), create, { ...cut, handled: true }, witnessLineOf(survived)], [atSend, survived]), []);
  // Near misses, each red.
  const red = (events, evidence, pattern, why) => assert.match(portProblems(events, evidence).join('; '), pattern, why);
  red([read, answerTo(read), create, cut], [], /0 port snapshot\(s\) at the cut/, 'a killed run with no snapshot (skipped)');
  red(normal, [], /0 port snapshot\(s\) at exit/, 'the final snapshot missing');
  red(normal, [exit, exit], /2 port snapshot\(s\) at exit/, 'a duplicated snapshot');
  red(normal, [{ ...exit, pid: PID + 4 }], /from pid 4246/, 'a stale or foreign sidecar');
  red(normal.filter((e) => e.ev !== 'mark'), [exit], /exit witness is not/, 'the exit witness missing');
  red([...normal.slice(0, 8), witnessLineOf(snapshotAt('exit', exit.ports[0].attempts.slice(0, 3)))], [exit], /exit witness is not/, 'a witness of another record');
  assert.match(portProblems(normal, [exit], witnessOfSnap(snapshotAt('exit', exit.ports[0].attempts.slice(0, 3)))).join('; '), /exit witness is not/, 'a witness file of another record');
  assert.match(portProblems(normal, [exit], { ...witnessOfSnap(exit), selections: [] }).join('; '), /exit witness is not/, 'a witness file the recorded write is not');
  assert.match(portProblems(normal, [exit], null).join('; '), /exit witness is not/, 'no witness file');
  red([nodeSend(2, 'GET', '/api/data/v9.0/z'), ...normal], [exit], /a Node send no port attempt owns: GET \/api\/data\/v9.0\/z/, 'an orphan same-origin socket');
  red(normal, [snapshotAt('exit', [...exit.ports[0].attempts, attempt(5, 'POST /api/data/v9.0/y')])], /a port attempt no Node send carried: port 1 attempt 5/, 'a duplicated evidence entry');
  red(normal, [snapshotAt('exit', exit.ports[0].attempts.map((a) => (a.attempt === 3 ? { ...a, request: null, delivery: 'unknown' } : a)))], /a Node send no port attempt owns: POST/, 'a socket counted from the attempts alone');
  red(normal, [snapshotAt('exit', exit.ports[0].attempts.map((a) => (a.attempt === 2 ? { ...a, request: 'POST /api/data/v9.0/w' } : a)))], /no port attempt owns/, 'a foreign evidence entry');
  red([read, answerTo(read), create, cut, answerTo(create)], [atSend], /after the cut/, 'an answer made up after the cut');
  red([read, answerTo(read), create, answerTo(create), cut], [after], /unanswered, not its last/, 'a cut at a send whose send was answered');
  red([read, answerTo(read), create, cut, witnessLineOf(atSend)], [atSend], /a killed run wrote its exit witness/, 'a killed run made a normal one');
  red([read, answerTo(read), create, { ...cut, handled: true }, witnessLineOf(survived)], [snapshotAt('cut', [attempt(1, 'GET /api/data/v9.0/q')]), survived], /does not begin with/, 'a cut record the exit one does not continue');
});
// The five builds the recorder cuts with its SIGINT, on the engine route: each killed at once, its ports' record written before the
// cut and paired one to one with the run's Node sends (record-route-parity.js recordScenario holds every engine run to that).
const KILLED = ['dashboard-declared-acknowledged-interrupted', 'dashboard-declared-interrupted', 'interrupted', 'interrupted-visible', 'managed-create-interrupted'];
test('on the default route each of the five killed builds leaves its ports\' record at the cut, every Node send owned by one attempt', { skip }, async (t) => {
  const { recordScenario } = require('./record-route-parity.js');
  const work = tempDir(t, 'parity-killed');
  for (const scenario of KILLED) {
    const run = await recordScenario({ operation: 'build', scenario, route: 'engine', work: path.join(work, scenario), evidence: true });
    assert.deepEqual(run.problems, [], scenario);
    const cut = run.evidence.filter((e) => e.ev === 'port-snapshot');
    assert.deepEqual(cut.map((s) => s.at), ['cut'], `${scenario}: the snapshots`);
    const { paired } = portEvidenceProblems(run.text, run.evidence, { pid: cut[0].pid, witness: run.witness });
    assert.ok(paired > 0 && paired === cut[0].ports.flatMap((p) => p.attempts).filter((a) => a.request !== null).length, `${scenario}: ${paired} paired`);
  }
});

const { createNodeRequest } = require('./helpers/route-parity-node-request.js');
const ORIGIN = 'https://contoso.crm.dynamics.com';
const turn = () => new Promise((resolve) => setImmediate(resolve));

function bridge(answer = () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{}' })) {
  const served = [];
  const cuts = [];
  const request = createNodeRequest({
    origin: ORIGIN,
    serve: async (req) => { served.push(req); return answer(req); },
    refuse: () => { throw new Error('route parity: refused'); },
    interrupted: (what) => cuts.push(what),
  });
  return { request, served, cuts };
}

// Sends one request as the adapter does — wait for the socket, hand over the pieces, end — and gathers what came back.
async function exchange(request, pieces, { href = `${ORIGIN}/api/data/v9.0/WhoAmI`, method = 'POST' } = {}) {
  const req = request(href, { method, headers: { Accept: 'application/json' }, timeout: 1000 });
  const seen = { events: [], body: '' };
  req.on('error', (err) => seen.events.push(`error:${err.code}`));
  req.on('response', (res) => {
    seen.events.push(`response:${res.statusCode}`);
    res.on('data', (b) => { seen.body += b; });
    res.on('aborted', () => seen.events.push('aborted'));
    res.on('end', () => seen.events.push(`end:${res.complete}`));
  });
  await new Promise((resolve) => req.once('socket', resolve));
  if (pieces === null) req.end();
  else { for (const p of pieces.slice(0, -1)) req.write(p); req.end(pieces[pieces.length - 1]); }
  for (let i = 0; i < 4; i += 1) await turn();
  return seen;
}

test('the Node peer serves each request once, its pieces joined in order, and tells an absent body from an empty one', async () => {
  const { request, served } = bridge();
  const seen = await exchange(request, ['{"a":', '1', '}']);
  assert.equal(served.length, 1);
  assert.equal(served[0].body.toString('utf8'), '{"a":1}');
  assert.deepEqual(seen.events, ['response:200', 'end:true']);
  await exchange(request, null, { method: 'GET' });
  await exchange(request, ['']);
  assert.equal(served.length, 3);
  assert.equal(served[1].body, undefined);
  assert.equal(served[2].body.length, 0);
});

test('the Node peer tells a reset before the headers from an answer cut after them', async () => {
  const lost = bridge(() => ({ lost: 'ECONNRESET', message: 'socket hang up' }));
  assert.deepEqual((await exchange(lost.request, ['x'])).events, ['error:ECONNRESET']);
  const cut = bridge(() => ({ status: 200, headers: {}, chunks: ['{"v":', '1}'], cutAfter: 1 }));
  const seen = await exchange(cut.request, ['x']);
  assert.deepEqual(seen.events, ['response:200', 'aborted']);
  assert.equal(seen.body, '{"v":');
});

test('the Node peer refuses another origin, a retargeted request and a callback, and reports a request cut in its own body', async () => {
  const { request, served, cuts } = bridge();
  for (const href of ['https://contoso.crm.dynamics.com.example/x', 'https://contoso.crm.dynamics.com:8443/x', 'http://contoso.crm.dynamics.com/x', 'https://u:p@contoso.crm.dynamics.com/x']) {
    assert.throws(() => request(href, { method: 'GET' }), /refused/, href);
  }
  assert.throws(() => request(`${ORIGIN}/x`, { method: 'GET', hostname: 'elsewhere.example' }), /refused/);
  assert.throws(() => request(`${ORIGIN}/x`, { method: 'GET' }, () => {}), /refused/);
  const req = request(`${ORIGIN}/x`, { method: 'POST', headers: {} });
  await new Promise((resolve) => req.once('socket', resolve));
  req.write('par');
  req.destroy();
  assert.equal(served.length, 0);
  assert.equal(cuts.length, 1);
  assert.match(cuts[0], /3 body byte/);
});

// The two real transports over the Node peer: today's (lib/sdk-http-client.js over host/node-transport.js nodeTransport) and the
// engine route's (engine/transport/run-transport.js over the write root's evidenced port, evidencedEngineHttp). Each sends one GET
// of `url`; the peer, installed as Node's https.request for the call only, gives back the href each handed Node.
async function hrefsOf(url) {
  const { createAzHttpClient } = require('../lib/sdk-http-client.js');
  const { nodeTransport, evidencedEngineHttp, NODE_SOCKET_READING, LOCAL_MAX_BYTES } = require('../host/node-transport.js');
  const { createNodeUrl } = require('../host/node/url.js');
  const { createRunTransport } = require('../../engine/transport/run-transport.js');
  const { createCancelController } = require('../../engine/ports/cancel.js');
  const { dataverseOrigin } = require('../../engine/contract/dataverse-origin.js');
  const { createGateRun } = require('../../engine/gates/gate-run.js');
  const { READ_SESSION_SETTINGS } = require('../../engine/transport/read-policy.js');
  const https = require('node:https');
  const original = https.request;
  const seen = [];
  https.request = createNodeRequest({
    origin: ORIGIN,
    serve: async (req) => { seen.push(`${req.method} ${req.url}`); return { status: 200, headers: { 'content-type': 'application/json' }, body: '{"value":[]}' }; },
    refuse: () => { throw new Error('route parity: refused'); },
    interrupted: () => {},
  });
  try {
    const now = () => Date.UTC(2031, 4, 6);
    const today = createAzHttpClient(ORIGIN, { getToken: () => 'token', request: nodeTransport(ORIGIN).request, now, random: () => 0.5, sleep: async () => {} });
    await today.get(url);
    const { port } = evidencedEngineHttp(ORIGIN, { identity: () => null, read: () => ({ token: null }) });
    const transport = createRunTransport({
      http: port, clock: { now, sleep: async () => {} }, entropy: { bytes: (n) => new Uint8Array(n) }, url: createNodeUrl(),
      cancel: createCancelController().signal, getToken: () => 'token', dataverseOrigin, target: ORIGIN,
      makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: now() + 600_000,
      maxResponseBytes: LOCAL_MAX_BYTES, reading: NODE_SOCKET_READING, warn: () => {},
    });
    const gateRun = createGateRun({ issue: transport.claimGateIssuer() });
    const session = transport.openSession({ admitSend: () => {}, report: () => {}, gate: gateRun.connection('dataverse') }, READ_SESSION_SETTINGS['app.read'].local);
    try { await gateRun.views({ clients: { dataverse: session.client } }).dataverse.get(url); } finally { await session.close(); }
  } finally { https.request = original; }
  return seen;
}

const TARGETS = {
  'an apostrophe and spaces': "$filter=connectionreferencelogicalname eq 'contoso_sp'",
  'a plus': "$filter=name eq 'a+b'",
  'a lone percent': "$filter=name eq '50% off'",
  'an encoded apostrophe already': '$filter=name eq %27a%27',
  'an encoded percent': "$filter=name eq '100%25'",
  'a non-ASCII letter': "$filter=name eq 'Z\u00fcrich'",
  'a double quote': '$filter=name eq "a"',
  'an apostrophe outside $filter': "$select=name&$orderby=name asc&$expand=x($filter=name eq 'a')",
};

test('the two real transports hand Node one href for the same URL, and only a $filter value\'s spaces and apostrophes project today\'s onto it', async () => {
  const projected = [];
  for (const [name, query] of Object.entries(TARGETS)) {
    const url = `${ORIGIN}/api/data/v9.0/connectionreferences?$select=x&${query}`;
    const [today, engine, ...more] = await hrefsOf(url);
    assert.equal(more.length, 0, name);
    assert.equal(today, engine, `${name}: the two transports differ`);
    assert.equal(today, `GET ${new URL(url).href}`, name);
    if (sameTarget(`GET ${url}`, engine)) projected.push(name);
  }
  // Every other change the parse makes stays a difference: nothing is decoded, re-encoded or folded.
  assert.deepEqual(projected, ['an apostrophe and spaces', 'a plus', 'a lone percent', 'an encoded apostrophe already', 'an encoded percent']);
});

test('the request-target projection rewrites only today\'s $filter spaces and apostrophes, and nothing near them', () => {
  const today = "GET https://contoso.crm.dynamics.com/api/data/v9.0/connectionreferences?$select=x&$filter=name eq 'contoso_sp'";
  const engine = 'GET https://contoso.crm.dynamics.com/api/data/v9.0/connectionreferences?$select=x&$filter=name%20eq%20%27contoso_sp%27';
  assert.equal(projectTarget(today), engine);
  assert.equal(sameTarget(today, engine), true);
  assert.equal(projectTarget(engine), engine);
  const near = {
    'a doubly encoded apostrophe': engine.replace(/%27/g, '%2527'),
    'a plus for a space': engine.replace(/%20/g, '+'),
    'an escaped delimiter': engine.replace('&$filter', '%26$filter'),
    'another order': 'GET https://contoso.crm.dynamics.com/api/data/v9.0/connectionreferences?$filter=name%20eq%20%27contoso_sp%27&$select=x',
    'another API version': engine.replace('v9.0', 'v9.2'),
    'another method': engine.replace('GET', 'POST'),
  };
  for (const [name, op] of Object.entries(near)) assert.equal(sameTarget(today, op), false, name);
  // Only the engine's side is taken verbatim: the projection never runs on it, so an engine op with a raw space is no match.
  assert.equal(sameTarget(today, today), false);
  // Hex case is not folded.
  assert.equal(sameTarget("GET https://x/y?$filter=a eq 'b%2Bc'", 'GET https://x/y?$filter=a%20eq%20%27b%2bc%27'), false);
  assert.equal(sameTarget("GET https://x/y?$filter=a eq 'b%2Bc'", 'GET https://x/y?$filter=a%20eq%20%27b%2Bc%27'), true);
  // A $select or a path is not a $filter value.
  assert.equal(projectTarget("GET https://contoso.crm.dynamics.com/api/data/v9.0/x(name='a b')?$select=a b"), "GET https://contoso.crm.dynamics.com/api/data/v9.0/x(name='a b')?$select=a b");
});

test('a scenario\'s facts are held to an engine-route run through the same projection, and no further', () => {
  const { brokenFacts } = require('./record-route-oracle.js');
  const today = "GET https://contoso.crm.dynamics.com/api/data/v9.0/connectionreferences?$select=x&$filter=name eq 'contoso_sp'";
  const engine = projectTarget(today);
  const run = (op) => [JSON.stringify({ scenario: 'x' }), JSON.stringify({ ev: 'send', op, attempt: 1 }), JSON.stringify({ ev: 'send', op, attempt: 2 }), JSON.stringify({ ev: 'end', status: 0 }), ''].join('\n');
  const facts = [{ kind: 'retried', op: today }, { kind: 'sends', op: today, count: 2 }, { kind: 'end', status: 0 }];
  assert.equal(brokenFacts(facts, run(engine)).length, 2);
  assert.deepEqual(brokenFacts(factsOnEngine(facts), run(engine)), []);
  assert.deepEqual(factsOnEngine(facts)[2], facts[2]);
  assert.equal(brokenFacts(factsOnEngine(facts), run(engine.replace(/%27/g, '%2527'))).length, 2);
});

// The recorder's boundary observers over one barrier module, given as `exported`: each load hands out a fresh copy, so the
// observers wrap that copy and never the module every other test shares.
function observedBarrier(exported) {
  const emitted = [];
  const file = path.join(recorder.PLUGIN_DIR, ...recorder.BOUNDARY_MODULES.barrier.split('/'));
  const fold = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
  const Module = { _load: () => ({ ...exported }), _resolveFilename: () => file };
  recorder.installBoundary({ emit: (e) => emitted.push(e), pluginFile: (rel) => path.join(recorder.PLUGIN_DIR, ...rel.split('/')), fold, Module });
  return { barrier: Module._load(file, null, false).createPublicationBarrier(), emitted };
}

const PINNED = '11111111-2222-4333-8444-555555555555';
const pinnedCreate = { method: 'POST', url: `${ORIGIN}/api/data/v9.0/systemforms`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ formid: PINNED, name: 'Dashboard' }) };

test('the recorded pin screen is the screen itself: called once, with its receiver and every argument by identity, its members carried over', () => {
  const calls = [];
  const answerTo = () => null;
  const verdict = { statusCode: 409, headers: {}, body: '{"error":{"code":"create-local-draft-changed"}}' };
  const { barrier, emitted } = observedBarrier({
    createPublicationBarrier: () => ({ pinScreen: () => Object.assign(function screen(...args) { calls.push({ self: this, args }); return args.length > 1 ? verdict : null; }, { answerTo }) }),
  });
  const screen = barrier.pinScreen();
  assert.equal(screen.answerTo, answerTo);
  const self = {};
  const issuance = {};
  assert.equal(screen.call(self, pinnedCreate, issuance), verdict);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].self, self);
  assert.equal(calls[0].args.length, 2);
  assert.equal(calls[0].args[0], pinnedCreate);
  assert.equal(calls[0].args[1], issuance);
  // A caller that shows the request alone meets the screen with the request alone, and is recorded as it always was.
  assert.equal(screen(pinnedCreate), null);
  assert.deepEqual(calls[1].args, [pinnedCreate]);
  assert.deepEqual(emitted, [
    { ev: 'gate', gate: 'pin', op: `POST ${pinnedCreate.url}`, verdict: 'answered', status: 409, code: 'create-local-draft-changed' },
    { ev: 'gate', gate: 'pin', op: `POST ${pinnedCreate.url}`, verdict: 'pass' },
  ]);
});

test('through the recorded pin screen both screens of one issuance pass its create, a fresh issuance is still refused, and the answer is told once', () => {
  const { barrier } = observedBarrier(require(path.join(recorder.PLUGIN_DIR, ...recorder.BOUNDARY_MODULES.barrier.split('/'))));
  const told = [];
  barrier.pinCreate({ collection: 'systemforms', idField: 'formid', id: PINNED, matches: () => true, onAnswer: (a) => told.push(a), perAttempt: true });
  const screen = barrier.pinScreen();
  const issuance = {};
  assert.equal(screen(pinnedCreate, issuance), null, 'the dispatch check');
  assert.equal(screen(pinnedCreate, issuance), null, 'the handoff');
  assert.equal(screen(pinnedCreate, {}).statusCode, 409, 'another issuance of the same create');
  const tell = screen.answerTo(issuance);
  assert.equal(typeof tell, 'function');
  tell({ status: 204 });
  assert.deepEqual(told, [{ status: 204 }]);
  assert.equal(screen.answerTo(issuance), null);
});

// An interrupt "after a create's acknowledge" (the recorder's cancel `after`) is delivered, on the engine route, once the store has
// recorded the create's answer for the very send the cancel names: its token, epoch, dispatch token and body. The rerun then starts
// over what the interrupted run left on that route, and must not create the dashboard again.
const { recordScenario, leftBy } = require('./record-route-parity.js');
const lines = (text) => text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
const dashboardCreates = (text) => lines(text).filter((e) => e.ev === 'send' && e.method === 'POST' && /\/systemforms\b/.test(e.url));
const storeOf = (run) => {
  const dir = path.join(run.dirs.run, 'app', '.maker-workspace');
  const name = fs.readdirSync(dir).find((n) => /^managed-bindings\.[0-9a-f]{64}\.json$/.test(n));
  return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
};

// Both interrupted dashboard creates pair with today's at the same boundary: each first run is recorded with its evidence on
// both routes (today's with the ambient observer, so its draft note is told by the store's own return) and classified with nothing
// left; the cut is the same physical one (the same create send cancelled, or the same answered sends before an acknowledge); and
// each route reopens over what the OTHER route's interrupted run left exactly as over its own: the same sends, the same exit.
async function interruptedThenRerun(t, first, rerun) {
  const { classifyRun, AMBIENT: OBSERVER } = require('./record-route-parity.js');
  const work = tempDir(t, `parity-${first}`);
  const today = await recordScenario({ operation: 'build', scenario: first, route: 'today', work: path.join(work, 'today'), extraPreloads: [OBSERVER], evidence: true });
  const engine = await recordScenario({ operation: 'build', scenario: first, route: 'engine', work: path.join(work, 'engine'), evidence: true, supply: today.evidence.filter((e) => e.ev === 'draw') });
  assert.deepEqual([engine.problems, today.problems], [[], []], 'today\'s first run is its committed recording');
  const paired = classifyRun('build', first, today, engine, require('./fixtures/route-parity/allow-list.js'));
  assert.deepEqual(paired.left, {}, `${first} pairs with today's at the same boundary`);
  assert.equal(today.evidence.filter((e) => e.ev === 'draft-note').length, 1, 'today\'s draft is told by its store, once');
  const cut = (run) => { const left = leftBy(run).sends; return { sends: left.length, cancelled: left.filter((s) => s.cancelled).map((s) => `${s.method} ${s.url}`), last: left[left.length - 1].got || 'cut' }; };
  assert.deepEqual(cut(engine), cut(today), 'the same physical cut');
  const again = await recordScenario({ operation: 'build', scenario: rerun, route: 'engine', work: path.join(work, 'rerun'), chainedOver: { today, engine } });
  const overToday = await recordScenario({ operation: 'build', scenario: rerun, route: 'engine', work: path.join(work, 'rerun-over-today'), chainedOver: { today, engine: today } });
  const overEngine = await recordScenario({ operation: 'build', scenario: rerun, route: 'today', work: path.join(work, 'today-over-engine'), chainedOver: { today, engine } });
  assert.deepEqual([again.problems, overToday.problems], [[], []]);
  // Today's reopen over the engine's leftovers is a new recording of today's route; only the rule a recording keeps is asked of it.
  assert.deepEqual(overEngine.problems.filter((p) => !/record the scenario again|changed today's recording/.test(p)), []);
  const reopened = (run) => ({ sends: leftBy(run).sends.map((s) => ({ ...s, headers: undefined })), exit: run.run.exit.status });
  const committedRerun = lines(readFixture(path.join(ORACLE, 'build', `${rerun}.jsonl`)));
  const todaySends = committedRerun.filter((e) => e.ev === 'send').map((e) => `${e.method} ${e.url}`);
  assert.deepEqual(reopened(overToday), reopened(again), 'the engine reopens over today\'s leftovers as over its own');
  assert.deepEqual(leftBy(overEngine).sends.map((s) => `${s.method} ${s.url}`), todaySends, 'today reopens over the engine\'s leftovers as over its own');
  assert.equal(overEngine.run.exit.status, committedRerun.find((e) => e.ev === 'exit').code);
  return { engine, again };
}

test('on the default route an interrupt after the dashboard create is acknowledged stops the engine there, and its rerun creates nothing', { skip }, async (t) => {
  const { engine, again } = await interruptedThenRerun(t, 'dashboard-declared-acknowledged-interrupted', 'dashboard-declared-acknowledged-rerun');
  const events = lines(engine.text);
  const at = events.findIndex((e) => e.ev === 'cancel');
  assert.deepEqual(events[at], { ev: 'cancel', signal: 'SIGINT', handled: false, after: 'acknowledge' });
  assert.deepEqual(events[at + 1], { ev: 'end', cancelled: 'SIGINT' });
  assert.equal(dashboardCreates(engine.text).length, 1);
  const notes = events.filter((e) => e.ev === 'store-note' && ['armed', 'noteDashboardCreateAnswer'].includes(e.note));
  assert.deepEqual(notes.map((e) => [e.note, e.matched]), [['armed', 1], ['noteDashboardCreateAnswer', undefined]]);
  assert.equal(events[at - 1], notes[1], 'the cancel follows the acknowledge');
  const [attempt] = storeOf(engine.run).attempts;
  assert.equal(attempt.dashboardCreate.acknowledged, true);
  assert.equal(notes[1].token, attempt.token);
  assert.equal(dashboardCreates(again.text).length, 0, 'the rerun creates the dashboard again');
  assert.equal(again.run.exit.status, 0);
});

test('on the default route an interrupt at the dashboard create cuts it before any answer is noted, and its rerun is told the create apart', { skip }, async (t) => {
  const { engine, again } = await interruptedThenRerun(t, 'dashboard-declared-interrupted', 'dashboard-declared-unacknowledged-rerun');
  const events = lines(engine.text);
  const at = events.findIndex((e) => e.ev === 'cancel');
  assert.equal(events[at - 1].ev, 'send', 'the cancel cuts the create itself');
  assert.equal(events[at].after, undefined);
  assert.equal(events.some((e) => e.ev === 'store-note' && e.note === 'noteDashboardCreateAnswer'), false);
  assert.notEqual(storeOf(engine.run).attempts[0].dashboardCreate.acknowledged, true);
  assert.deepEqual(leftBy(engine).sends.filter((s) => s.cancelled).length, 1);
  // A create that may or may not have landed is not created again blind: the rerun stops on it, as today's does.
  assert.equal(dashboardCreates(again.text).length, 0);
  assert.equal(again.run.exit.status, 1);
  assert.match(lines(again.text).filter((e) => e.ev === 'stderr').map((e) => e.text).join(''), /create-completion-required/);
  // The oracle's saved-layer probe holds no ticket of the run: refused unsent on the engine route, sent and read today.
  const committedRerun = readFixture(path.join(ORACLE, 'build', 'dashboard-declared-unacknowledged-rerun.jsonl'));
  const paired = pairProbe('dashboard-declared-unacknowledged-rerun', committedRerun, again.text);
  for (const text of [paired.today, paired.engine]) assert.equal(lines(text).some((e) => e.ev === 'probe' || /RetrieveUnpublished\(\)/.test(e.op || '')), false);
  assert.equal(lines(again.text).filter((e) => e.ev === 'no-send').length, 1, 'only the probe is refused unsent');
});

const PROBE_OP = 'GET https://contoso.crm.dynamics.com/api/data/v9.0/systemforms(f0)/Microsoft.Dynamics.CRM.RetrieveUnpublished()';
// The header carries a completion per answered send (the probe's only where today's run sent it), as a recording's does.
const probeRun = (...middle) => [{ schema: 'synthetic', completions: [...(middle.some((l) => l.ev === 'send' && l.op === PROBE_OP) ? [{ op: PROBE_OP, call: 1, attempt: 1 }] : []), { op: 'GET b' }] }, { ev: 'send', op: 'GET a', call: 1 }, { ev: 'probe', name: 'interrupted-dashboard-saved-layer' },
  { ev: 'offer', o: 1, op: PROBE_OP }, ...middle, { ev: 'answer', op: 'GET b', status: 200 }].map((l) => JSON.stringify(l)).join('\n') + '\n';
const PROBE_TODAY = probeRun({ ev: 'send', op: PROBE_OP, call: 1, attempt: 1 }, { ev: 'answer', op: PROBE_OP, status: 200 }, { ev: 'settle', o: 1, value: { status: 200 } });
const PROBE_ENGINE = probeRun({ ev: 'no-send', o: 1 }, { ev: 'settle', o: 1, error: { code: 'gate-scope-refused' } });

test('the tagged probe is taken out only as sent and read today and refused unsent on the engine route, in its one scenario', () => {
  const scenario = 'dashboard-declared-unacknowledged-rerun';
  const paired = pairProbe(scenario, PROBE_TODAY, PROBE_ENGINE);
  assert.equal(paired.today, paired.engine);
  assert.deepEqual(lines(paired.today).map((e) => e.op), [undefined, 'GET a', 'GET b']);
  assert.deepEqual(pairProbe('dashboard-declared-interrupted', PROBE_TODAY, PROBE_ENGINE), { today: PROBE_TODAY, engine: PROBE_ENGINE });
  const near = {
    'the engine sent it': probeRun({ ev: 'send', op: PROBE_OP, call: 1, attempt: 1 }, { ev: 'answer', op: PROBE_OP, status: 200 }, { ev: 'settle', o: 1, value: { status: 200 } }),
    'refused for another reason': probeRun({ ev: 'no-send', o: 1 }, { ev: 'settle', o: 1, error: { code: 'gate-closed' } }),
    'a send beside the refusal': probeRun({ ev: 'no-send', o: 1 }, { ev: 'send', op: 'GET c', call: 1 }, { ev: 'settle', o: 1, error: { code: 'gate-scope-refused' } }),
    'never settled': probeRun({ ev: 'no-send', o: 1 }),
    'another offer': PROBE_ENGINE.replace(PROBE_OP, `${PROBE_OP}?$select=name`),
    'another probe': PROBE_ENGINE.replace('interrupted-dashboard-saved-layer', 'interrupted-dashboard'),
  };
  for (const [name, engine] of Object.entries(near)) assert.throws(() => pairProbe(scenario, PROBE_TODAY, engine), Error, name);
  const todayRetried = probeRun({ ev: 'send', op: PROBE_OP, call: 1, attempt: 1 }, { ev: 'send', op: PROBE_OP, call: 1, attempt: 2 }, { ev: 'answer', op: PROBE_OP, status: 200 }, { ev: 'settle', o: 1, value: {} });
  const todayFailed = probeRun({ ev: 'send', op: PROBE_OP, call: 1, attempt: 1 }, { ev: 'answer', op: PROBE_OP, status: 404 }, { ev: 'settle', o: 1, value: {} });
  for (const today of [todayRetried, todayFailed]) assert.throws(() => pairProbe(scenario, today, PROBE_ENGINE));
});

// The store notes of one store handle, as installStoreNotes observes them: a fake loader hands out `store` from openManagedBindings.
function observedStore(store) {
  const file = path.join(recorder.PLUGIN_DIR, 'scripts', 'lib', 'managed-bindings.js');
  const events = [];
  let fires = 0;
  const Module = { _load: () => ({ openManagedBindings: () => store }), _resolveFilename: () => file };
  const notes = recorder.installStoreNotes({ emit: (e) => events.push(e), pluginFile: (rel) => path.join(recorder.PLUGIN_DIR, ...rel.split('/')), fold: (p) => p, Module, acknowledged: () => { fires += 1; } });
  const opened = Module._load('managed-bindings').openManagedBindings();
  return { opened, notes, events, fires: () => fires };
}

test('a store note is told only once it returned, and the armed send\'s own acknowledge interrupts once and only it', () => {
  const { canonicalJson } = require(path.join(recorder.PLUGIN_DIR, 'engine', 'contract', 'canonical.js'));
  const root = 'F0574737-90B1-5AB1-B02E-CFE5FCD2E663';
  const body = { formid: root, name: 'Status board' };
  const bodySha256 = recorder.sha256(canonicalJson(body));
  const calls = [];
  const store = {};
  for (const name of recorder.STORE_NOTES) {
    store[name] = function note(...args) {
      calls.push([name, this, args]);
      if (args[1] && args[1].fail) throw new Error('refused');
      return name === 'noteDashboardCreateDispatch' ? { dispatchToken: 'D1' } : { noted: name };
    };
  }
  const { opened, notes, events, fires } = observedStore(store);
  assert.equal(opened, store, 'the handle is observed in place');
  opened.noteDashboardCreateDraft('T1', { rootId: root, sendEpoch: 1, bodySha256 });
  opened.noteDashboardCreateDraft('T2', { rootId: root, sendEpoch: 1, bodySha256: 'other' });
  assert.deepEqual(opened.noteDashboardCreateDispatch('T1', { sendEpoch: 1, bodySha256 }), { dispatchToken: 'D1' });
  assert.throws(() => opened.noteDashboardCreateAnswer('T1', { sendEpoch: 1, bodySha256, dispatchToken: 'D1', fail: true }), /refused/);
  assert.equal(calls.every(([, self]) => self === store), true, 'every note keeps its receiver');
  notes.arm(Buffer.from(JSON.stringify(body)));
  assert.equal(fires(), 0, 'arming is not the acknowledge');
  for (const [token, o] of [['T2', { sendEpoch: 1, bodySha256, dispatchToken: 'D1' }], ['T1', { sendEpoch: 2, bodySha256, dispatchToken: 'D1' }], ['T1', { sendEpoch: 1, bodySha256, dispatchToken: 'D0' }], ['T1', { sendEpoch: 1, bodySha256: 'other', dispatchToken: 'D1' }]]) {
    opened.noteDashboardCreateAnswer(token, o);
  }
  assert.equal(fires(), 0, 'another receipt\'s answer is not this send\'s acknowledge');
  assert.deepEqual(opened.noteDashboardCreateAnswer('T1', { sendEpoch: 1, bodySha256, dispatchToken: 'D1' }), { noted: 'noteDashboardCreateAnswer' });
  opened.noteDashboardCreateAnswer('T1', { sendEpoch: 1, bodySha256, dispatchToken: 'D1' });
  assert.equal(fires(), 1, 'the acknowledge interrupts once');
  assert.deepEqual(events.map((e) => [e.note, e.token || e.matched]), [
    ['noteDashboardCreateDraft', 'T1'], ['noteDashboardCreateDraft', 'T2'], ['noteDashboardCreateDispatch', 'T1'], ['armed', 1],
    ['noteDashboardCreateAnswer', 'T2'], ['noteDashboardCreateAnswer', 'T1'], ['noteDashboardCreateAnswer', 'T1'], ['noteDashboardCreateAnswer', 'T1'],
    ['noteDashboardCreateAnswer', 'T1'], ['noteDashboardCreateAnswer', 'T1'],
  ]);
});

test('a send no single dispatched receipt names arms nothing', () => {
  const { opened, notes, events, fires } = observedStore(Object.fromEntries(recorder.STORE_NOTES.map((n) => [n, () => ({ dispatchToken: 'D1' })])));
  const body = { formid: 'f0574737-90b1-5ab1-b02e-cfe5fcd2e663' };
  const { canonicalJson } = require(path.join(recorder.PLUGIN_DIR, 'engine', 'contract', 'canonical.js'));
  const bodySha256 = recorder.sha256(canonicalJson(body));
  opened.noteDashboardCreateDraft('T1', { rootId: body.formid, sendEpoch: 1, bodySha256 });
  notes.arm(Buffer.from(JSON.stringify(body)));
  for (const token of ['T2', 'T3']) {
    opened.noteDashboardCreateDraft(token, { rootId: body.formid, sendEpoch: 1, bodySha256 });
    opened.noteDashboardCreateDispatch(token, { sendEpoch: 1, bodySha256 });
  }
  notes.arm(Buffer.from(JSON.stringify(body)));
  notes.arm(Buffer.from('not json'));
  opened.noteDashboardCreateAnswer('T2', { sendEpoch: 1, bodySha256, dispatchToken: 'D1' });
  assert.deepEqual(events.filter((e) => e.note === 'armed').map((e) => e.matched), [0, 2, 0]);
  assert.equal(fires(), 0);
});

// The route clock over a fake loader: an HTTP client whose host is handed back as made, and the real node clock.
function routeClock({ logical }) {
  const { installRouteClock } = require('./helpers/route-parity-clock.js');
  const files = { http: path.join(recorder.PLUGIN_DIR, 'engine', 'transport', 'http-client.js'), clock: path.join(recorder.PLUGIN_DIR, 'scripts', 'host', 'node', 'clock.js') };
  const modules = { http: { createHttpClient: (url, host) => host }, clock: { createNodeClock: require(files.clock).createNodeClock } };
  const Module = { _load: (name) => modules[name], _resolveFilename: (name) => files[name] };
  const installed = installRouteClock({ Module, pluginDir: recorder.PLUGIN_DIR, workDir: null, logical, epoch: 1000 });
  const clock = Module._load('clock').createNodeClock();
  const cancel = (() => {
    let cancelled = false;
    const subs = new Set();
    return { isCancelled: () => cancelled, subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); }, fire: () => { cancelled = true; for (const fn of [...subs]) fn(); } };
  })();
  const host = Module._load('http').createHttpClient('https://contoso.crm.dynamics.com', { request: async () => ({ status: 503 }), sleep: (ms) => clock.sleep(ms, { cancel }) });
  return { ...installed, clock, cancel, host };
}

test('on the engine route a backoff wait elapses on the logical clock: overlapping waits share its timeline, each request recorded first', async () => {
  const { host, clock, cancel, sleeps, elapsed } = routeClock({ logical: true });
  await host.request({ method: 'GET', url: 'https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries?$top=1' });
  const order = [];
  const long = host.sleep(300).then((v) => order.push(['long', v.kind, elapsed()]));
  const short = host.sleep(100).then((v) => order.push(['short', v.kind, elapsed()]));
  assert.deepEqual(sleeps, [{ owner: 'http', op: 'GET /api/data/v9.0/savedqueries', call: 1, attempt: 1, ms: 300 }, { owner: 'http', op: 'GET /api/data/v9.0/savedqueries', call: 1, attempt: 1, ms: 100 }]);
  await Promise.all([long, short]);
  assert.deepEqual(order, [['short', 'elapsed', 100], ['long', 'elapsed', 300]]);
  // A wait the client did not ask for (a deadline) is the node clock's own, in real time.
  const started = Date.now();
  assert.equal((await clock.sleep(40, { cancel })).kind, 'elapsed');
  assert.ok(Date.now() - started >= 35 && elapsed() === 300);
  // A cancel ends a logical wait at once, and the clock does not move for it.
  const cut = host.sleep(5000);
  cancel.fire();
  assert.deepEqual(await cut, { kind: 'cancelled' });
  assert.deepEqual(await host.sleep(10), { kind: 'cancelled' });
  assert.equal(elapsed(), 300);
});

test('on today\'s route the observer records each backoff request and delegates the wait unchanged', async () => {
  const { host, sleeps, elapsed } = routeClock({ logical: false });
  const started = Date.now();
  assert.equal((await host.sleep(40)).kind, 'elapsed');
  assert.ok(Date.now() - started >= 35);
  assert.deepEqual([sleeps, elapsed()], [[{ owner: 'http', op: null, call: null, attempt: 0, ms: 40 }], null]);
});

// The jitter observer over a fake loader: a client whose `get` sends, draws, waits and sends again, as http-client.js `call` does,
// over the real node entropy (a run's engine reads its jitter from entropy.bytes(4)), and the whole build's draw and wait from a
// function compiled AS build-model-app.js, so its frames name that file and function as the real one's do.
function jitterRig({ supply = null } = {}) {
  const vm = require('node:vm');
  const { installRouteClock } = require('./helpers/route-parity-clock.js');
  const files = { http: path.join(recorder.PLUGIN_DIR, 'engine', 'transport', 'http-client.js'), entropy: path.join(recorder.PLUGIN_DIR, 'scripts', 'host', 'node', 'entropy.js'), build: path.join(recorder.PLUGIN_DIR, 'scripts', 'build-model-app.js') };
  const ownDraws = [];
  const entropyModule = { createNodeEntropy: () => ({ bytes: (n) => { ownDraws.push(n); return new Uint8Array(n).fill(0x80); } }) };
  const httpModule = {
    createHttpClient: (url, host) => ({
      async get(u, gap) {
        await host.request({ method: 'GET', url: u });
        await new Promise((resolve) => setTimeout(resolve, gap));
        const r = host.random();
        await host.sleep(1000 + Math.floor(r * 250));
        await host.request({ method: 'GET', url: u });
        return r;
      },
    }),
  };
  const Module = { _load: (name) => ({ http: httpModule, entropy: entropyModule })[name], _resolveFilename: (name) => files[name] };
  const evidence = [];
  const globals = { Math: { random: () => 0.75 }, setTimeout: (fn, ms) => { fn(); return ms; } };
  const installed = installRouteClock({ Module, pluginDir: recorder.PLUGIN_DIR, workDir: null, globals, evidence: (l) => evidence.push(l), supply });
  const entropy = Module._load('entropy').createNodeEntropy();
  const random = () => { const b = entropy.bytes(4); return (((b[0] << 24) >>> 0) + (b[1] << 16) + (b[2] << 8) + b[3]) / 0x100000000; };
  const client = Module._load('http').createHttpClient(ORIGIN, { request: async () => ({ status: 503 }), sleep: async () => ({ kind: 'elapsed' }), random });
  const build = vm.runInThisContext('(function backoffMs(G) { const ms = 3000 + Math.floor(G.Math.random() * 1000); return new Promise((resolve) => G.setTimeout(resolve, ms)); })', { filename: files.build });
  return { ...installed, client, evidence, ownDraws, wholeBuild: () => build(globals) };
}

test('each jitter draw and wait is keyed by the request it retries, even with a sibling in flight, and a supplied draw is drawn again at its source', async () => {
  const today = jitterRig();
  const [a, b] = await Promise.all([today.client.get(`${ORIGIN}/api/data/v9.0/accounts`, 20), today.client.get(`${ORIGIN}/api/data/v9.0/contacts`, 0)]);
  await today.wholeBuild();
  assert.deepEqual([a, b], [0x80808080 / 0x100000000, 0x80808080 / 0x100000000]);
  const keys = (rig) => rig.evidence.map(({ ev, op, call, attempt, k, fn, n, ms }) => [ev, op || fn, call || n, attempt, k, ms].filter((x) => x !== undefined).join(' '));
  assert.deepEqual(keys(today), [
    'draw GET /api/data/v9.0/contacts 1 1 1', 'sleep GET /api/data/v9.0/contacts 1 1 1125', 'slept GET /api/data/v9.0/contacts 1 1',
    'draw GET /api/data/v9.0/accounts 1 1 1', 'sleep GET /api/data/v9.0/accounts 1 1 1125', 'slept GET /api/data/v9.0/accounts 1 1',
    'draw backoffMs 1', 'sleep 3750',
  ]);
  // The engine run is given today's draws (other numbers here, so a supplied one is told from its own): each is the supplied one,
  // its own draw still taken, and the client and the whole build wait what the supplied numbers ask.
  const supply = today.evidence.filter((e) => e.ev === 'draw').map((d) => (d.owner === 'http' ? { ...d, u32: d.op.endsWith('accounts') ? 0x40000000 : 0xc0000000 } : { ...d, value: 0.25 }));
  const engine = jitterRig({ supply });
  const [c, d] = await Promise.all([engine.client.get(`${ORIGIN}/api/data/v9.0/accounts`, 20), engine.client.get(`${ORIGIN}/api/data/v9.0/contacts`, 0)]);
  await engine.wholeBuild();
  assert.deepEqual([c, d, engine.ownDraws], [0.25, 0.75, [4, 4]]);
  assert.deepEqual(engine.evidence.filter((e) => e.ev === 'sleep').map((e) => e.ms), [1187, 1062, 3250]);
  assert.ok(engine.evidence.every((e) => !e.unsupplied && !e.notAtSource));
  // A draw no supplied one has the key of is told: the supply is the whole of what the run may draw.
  const short = jitterRig({ supply: supply.slice(1) });
  await Promise.all([short.client.get(`${ORIGIN}/api/data/v9.0/accounts`, 20), short.client.get(`${ORIGIN}/api/data/v9.0/contacts`, 0)]);
  assert.deepEqual(short.evidence.filter((e) => e.unsupplied).map((e) => e.op), ['GET /api/data/v9.0/contacts']);
});
// A synthetic recording for the cross-route comparison: a header line (never compared, but for the completions that prove each
// answer's bytes), then one event a line. An answer's `_text` is its bytes: the line carries their digest, the completion the bytes.
const digestOfText = (text) => ({ bytes: Buffer.byteLength(text), sha256: require('node:crypto').createHash('sha256').update(text).digest('hex') });
const recording = (events, { completions } = {}) => {
  const made = events.filter((e) => e.ev === 'answer' && e.lost === undefined).map((e) => ({ op: e.op, call: e.call, attempt: e.attempt, status: e.status, headers: Object.fromEntries((e.headers || []).map(([k, , v]) => [k, v])), body: e._text || '' }));
  const lines = events.map((e) => { if (e.ev !== 'answer' || e.lost !== undefined) return e; const { _text, ...rest } = e; return { ...rest, body: rest.body || digestOfText(_text || '') }; });
  return `${[{ schema: 'synthetic', inputs: { files: [] }, completions: completions || made }, ...lines].map((e) => JSON.stringify(e)).join('\n')}\n`;
};
const textOf = (text) => ({ text, ...digestOfText(text) });
const THINGS = 'https://contoso.crm.dynamics.com/api/data/v9.0/things';
const sent = (call, id, extra = {}) => [
  { ev: 'send', op: `POST ${THINGS}`, call, attempt: 1, method: 'POST', url: THINGS, headers: [['Accept', 'string', 'application/json']], body: textOf(`{"id":"${id}"}`), ...extra },
  { ev: 'answer', op: `POST ${THINGS}`, call, attempt: 1, status: 204, headers: [] },
];
const differing = (today, engine) => Object.keys(compareRoutes('synthetic', recording(today), recording(engine)).differences);

test('the cross-route comparison omits only its named rules: a source frame, a bridge tag and a gate screen go; a header, a byte, an order, a reused id and a barrier record stay', () => {
  const minted = (n) => `dec0de00-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const hold = { ev: 'barrier', act: 'hold', token: 't', scopes: [], ids: [] };
  const today = [...sent(1, minted(1)), ...sent(2, minted(2)), hold];
  // Positive: the engine draws its ids at other counters, tags its sends, names another frame and passes a screen and a bind.
  const engine = [{ ev: 'gate', gate: 'pin', op: `POST ${THINGS}`, verdict: 'pass' }, { ev: 'gate-bind', gate: 'pin' },
    ...sent(1, minted(5), { node: true, from: 'engine', reach: 3 }), ...sent(2, minted(7), { node: true }), hold];
  assert.deepEqual(differing(today, engine), []);
  const header = sent(1, minted(5), { node: true }); header[0].headers = [['Accept', 'string', 'application/xml']];
  assert.deepEqual(differing(today, [...header, ...sent(2, minted(7)), hold]), ['wire'], 'a changed header');
  assert.deepEqual(differing(today, [...sent(1, minted(5)), ...sent(2, `${minted(7).slice(0, -1)}8`.replace('dec0de00', 'dec0de01')), hold]), ['wire'], 'an id that is not minted');
  assert.deepEqual(differing(today, [...sent(1, minted(5)), ...sent(2, minted(5)), hold]), ['wire'], 'one minted id sent twice');
  assert.deepEqual(differing(today, [...sent(1, minted(5)), ...sent(2, minted(7))]), ['barrier'], 'a barrier record is never dropped by kind');
  const fixed = [...sent(1, 'a'), ...sent(2, 'b')];
  assert.deepEqual(differing(fixed, [...sent(1, 'b'), ...sent(2, 'a')]), ['wire', 'order'], 'a reordered pair of sends');
  assert.deepEqual(differing(fixed, [...sent(1, 'a'), ...sent(2, 'bb')]), ['wire'], 'a body byte');
});

test('the routes are compared in their one ordered stream, and only the recorder\'s overlapping async marks of one block commute', () => {
  const file = (n) => ({ ev: 'mark', op: 'writeFile', path: `<work>/f${n}`, data: textOf(String(n)) });
  const order = (...ordinals) => [{ ev: 'mark-order', ordinals }];
  const compare = (today, engine, todayEvidence, engineEvidence) => compareRoutes('synthetic', recording(today), recording(engine), { todayEvidence, engineEvidence });
  // Positive: two independent completions that overlapped (neither issued after the other completed), one block on each route,
  // listed one way today and the other way on the engine route.
  const overlapped = compare([file(1), file(2)], [file(2), file(1)], order([1, 2], [2, 2]), order([1, 2], [2, 2]));
  assert.deepEqual(overlapped.differences, {});
  assert.equal(overlapped.commuted, 1);
  // Near misses: the same two marks with no causal numbers, issued one after the other completed on the engine route, or split
  // into two blocks by another event.
  assert.deepEqual(Object.keys(compare([file(1), file(2)], [file(2), file(1)]).differences), ['marks', 'order'], 'no causal numbers');
  assert.deepEqual(Object.keys(compare([file(1), file(2)], [file(2), file(1)], order([1, 2], [2, 2]), order([1, 1], [2, 2])).differences), ['marks', 'order'], 'causal on the engine route');
  assert.deepEqual(Object.keys(compare([file(1), file(2)], [file(2), file(1)], order([1, 1], [2, 2]), order([1, 2], [2, 2])).differences), ['marks', 'order'], 'causal on today\'s route');
  // An event only the engine route records (a screen it passed, compared by no channel) still ends the block.
  const pass = { ev: 'gate', gate: 'pin', op: `POST ${THINGS}`, verdict: 'pass' };
  assert.deepEqual(Object.keys(compare([file(1), file(2)], [file(2), pass, file(1)], order([1, 2], [2, 2]), order([2, 2], [1, 2])).differences), ['marks', 'order'], 'two blocks');
  // Red even where each file's own list and the final tree are the same: a receipt moved across its answer or its send, an
  // install before its temp write, a close before the last record.
  const [send, answer] = sent(1, 'a');
  const ack = { ev: 'receipt', act: 'acknowledge', token: 't' };
  const noted = { ev: 'store-note', note: 'noteDashboardCreateAnswer', token: 't' };
  const acknowledged = compare([send, answer, ack], [send, noted, answer]);
  assert.deepEqual(Object.keys(acknowledged.differences), ['order'], 'an acknowledge before its answer');
  const { first } = acknowledged.differences.order[0];
  assert.deepEqual([first.earlier.today.kind, first.later.today.channel, first.earlier.today.line, first.later.engine.line], ['answer', 'transitions', 2, 2]);
  assert.deepEqual(Object.keys(compare([{ ev: 'receipt', act: 'dispatch', token: 't' }, send, answer], [send, { ev: 'store-note', note: 'noteDashboardCreateDispatch', token: 't' }, answer]).differences), ['transitions'], 'a dispatch moved after its send (its count of sends before it differs)');
  const temp = { ev: 'mark', op: 'writeFileSync', path: '<work>/a.json.tmp', data: textOf('{}') };
  const install = { ev: 'mark', op: 'renameSync', path: '<work>/a.json', from: '<work>/a.json.tmp' };
  assert.deepEqual(Object.keys(compare([temp, install], [install, temp]).differences), ['marks', 'order'], 'an install before its temp write');
  const open = { ev: 'mark', op: 'openSync', path: '<work>/log', flags: 'a' };
  const record = { ev: 'mark', op: 'writeSync', path: '<work>/log', data: textOf('r') };
  const close = { ev: 'mark', op: 'closeSync', path: '<work>/log' };
  assert.deepEqual(Object.keys(compare([open, record, close], [open, close, record]).differences), ['marks', 'order'], 'a close before the last record');
  assert.throws(() => projectRun(recording([file(1), file(2)]), 'today', order([1, 2])), /mark ordinals that are not one pair per async mark/);
});

// A dashboard draft is the store's own durable note on both routes, proved by its install, its pin and its create:
// today's is told by the sidecar where the note returned, the engine's by its store note; today's later receipt open is the
// observer's scope around the push and is only checked against that draft. Red on a pin before the durable draft, a missing
// draft, a stale or different receipt or body, an install that already held it, and a changed send or acknowledge cut.
test('a dashboard draft is told where its durable install ended, tied to its pin, its create and its receipt', () => {
  const { canonicalJson } = require('../../engine/contract/canonical.js');
  const ROOT = 'f0574737-90b1-5ab1-b02e-cfe5fcd2e663';
  const FORMS = 'https://contoso.crm.dynamics.com/api/data/v9.0/systemforms';
  const STORE = `<run>/app/.maker-workspace/managed-bindings.${'a'.repeat(64)}.json`;
  const BODY = `{"name":"Board","formid":"${ROOT}"}`;
  const B = require('node:crypto').createHash('sha256').update(canonicalJson(JSON.parse(BODY))).digest('hex');
  const held = (bodySha256 = B) => ({ formatVersion: 1, rootId: ROOT, sendEpoch: 1, draftSha256: 'd', bodySha256, dispatchToken: null, acknowledged: false });
  const install = (n, draft) => [
    { ev: 'mark', op: 'writeFileSync', path: `${STORE}.lock`, data: textOf('{}') },
    { ev: 'mark', op: 'writeFileSync', path: `${STORE}.<pid>.${n}.tmp`, data: textOf(JSON.stringify({ attempts: [{ token: 'T', ...(draft ? { dashboardCreate: draft } : {}) }] })) },
    { ev: 'mark', op: 'renameSync', path: STORE, from: `${STORE}.<pid>.${n}.tmp` },
    { ev: 'mark', op: 'rmSync', path: `${STORE}.lock`, recursive: false },
  ];
  const pin = { ev: 'barrier', act: 'pin', collection: 'systemforms', id: ROOT };
  const open = { ev: 'receipt', act: 'open', token: 'T', sendEpoch: 1, root: ROOT };
  const create = (body = BODY) => [
    { ev: 'send', op: `POST ${FORMS}`, call: 1, attempt: 1, method: 'POST', url: FORMS, headers: [], body: textOf(body) },
    { ev: 'answer', op: `POST ${FORMS}`, call: 1, attempt: 1, status: 204, headers: [] },
  ];
  const note = { ev: 'draft-note', token: 'T', epoch: 1, root: ROOT, draftSha256: 'd', bodySha256: B };
  const engineNote = { ev: 'store-note', note: 'noteDashboardCreateDraft', token: 'T', epoch: 1, root: ROOT, bodySha256: B };
  const before = [...install(1, null), ...install(2, held())];
  // `at` counts the lines written by then, the header first: the note returned after the eight install marks.
  const today = { events: [...before, pin, open, ...create()], evidence: [{ ...note, at: 9 }] };
  const engine = [...before, engineNote, pin, ...create()];
  const compare = (t, e) => compareRoutes('synthetic', recording(t.events), recording(e), { todayEvidence: t.evidence, engineEvidence: [] });
  assert.deepEqual(compare(today, engine).differences, {});
  const red = (t, e, why, message) => assert.throws(() => compare(t, e), why, message);
  red(today, [...before, pin, engineNote, ...create()], /does not follow its store's unlock/, 'the engine pinned before its durable draft');
  red({ ...today, evidence: [{ ...note, at: 10 }] }, engine, /does not follow its store's unlock/, 'today pinned before its durable draft');
  red({ ...today, evidence: [{ ...note, at: 8 }] }, engine, /does not follow its store's unlock/, 'a draft told before its install ended');
  red({ ...today, evidence: [] }, engine, /a receipt opened on no draft of its own/, 'no draft today');
  assert.deepEqual(Object.keys(compare(today, [...before, pin, ...create()]).differences), ['transitions'], 'no draft on the engine');
  red({ ...today, events: [...before, pin, { ...open, token: 'U' }, ...create()] }, engine, /a receipt opened on no draft of its own/, 'a stale receipt');
  red({ ...today, events: [...before, pin, { ...open, root: 'f0574737-90b1-5ab1-b02e-cfe5fcd2e664' }, ...create()] }, engine, /a receipt opened on no draft of its own/, 'a receipt of another root');
  red({ ...today, evidence: [{ ...note, at: 9, bodySha256: 'e'.repeat(64) }] }, engine, /the install does not hold this draft/, 'another body noted');
  red(today, [...before, { ...engineNote, epoch: 2 }, pin, ...create()], /the install does not hold this draft/, 'another epoch noted');
  const other = `{"name":"Board 2","formid":"${ROOT}"}`;
  red({ ...today, events: [...before, pin, open, ...create(other)] }, [...before, engineNote, pin, ...create(other)], /a draft whose create sent another body/, 'a create of another body');
  const again = [...install(1, held()), ...install(2, held())];
  red({ events: [...again, pin, open, ...create()], evidence: [{ ...note, at: 9 }] }, [...again, engineNote, pin, ...create()], /already held this draft/, 'an install that already held it');
  red(today, [...before, engineNote, { ...pin, id: 'f0574737-90b1-5ab1-b02e-cfe5fcd2e664' }, ...create()], /did not pin first/, 'another root pinned');
  // The cut: an acknowledge today and none on the engine, or the create cut on one route and answered on the other.
  const ack = { events: [...today.events, { ev: 'receipt', act: 'acknowledge', token: 'T' }], evidence: today.evidence };
  assert.deepEqual(compare(ack, [...engine, { ev: 'store-note', note: 'noteDashboardCreateAnswer', token: 'T' }]).differences, {});
  assert.deepEqual(Object.keys(compare(ack, engine).differences), ['transitions'], 'an acknowledge cut on one route only');
  const cutAt = { ev: 'cancel', signal: 'SIGINT', handled: false };
  assert.deepEqual(Object.keys(compare({ ...today, events: [...before, pin, open, create()[0], cutAt] }, engine).differences), ['wire', 'output'], 'the create cut on one route only');
});
test('the cross-route comparison fails closed on what no rule vouches for', () => {
  const ok = sent(1, 'a');
  const throwsOn = (route, events, why) => assert.throws(() => projectRun(recording(events), route), why);
  throwsOn('today', [...ok, { ev: 'novel' }], /an event kind no projection rule knows/);
  throwsOn('today', [{ ...ok[0], extra: 1 }, ok[1]], /a send field no projection rule knows \(extra\)/);
  throwsOn('today', [{ ...ok[0], body: { ...ok[0].body, text: '{"id":"b"}' } }, ok[1]], /a body whose digest is not its text's/);
  throwsOn('today', [{ ...ok[0], node: true }, ok[1]], /a bridge tag on a send of the wrong route/);
  throwsOn('engine', [{ ...ok[0], policy: { binary: true } }, ok[1]], /a send policy field no rule knows \(binary\)/);
  throwsOn('engine', [{ ...ok[0], cancelled: true }, ok[1]], /a send whose cancel port had fired/);
  throwsOn('today', [...ok, ...ok.slice(1)], /two answers to one send/);
  assert.doesNotThrow(() => projectRun(recording([{ ...ok[0], policy: { binary: true, includeHeaders: true, timeout: 5 } }, ok[1]]), 'today'));
  // A send the recorder tied to an offer that had already settled, or to an offer of another method, is no send of that call.
  throwsOn('engine', [{ ...ok[0], offer: 1, afterSettle: true }, ok[1]], /a send owned by an offer that had already settled/);
  throwsOn('today', [{ ...ok[0], offer: 1, methodDiffers: true }, ok[1]], /a send whose method is not its offer's/);
  // A run a probe cut itself ends by its signal off Windows (route-oracle-recorder.js endOf): read, and compared as any end is.
  throwsOn('today', [...ok, { ev: 'end', signal: 'SIGINT', code: 1 }], /a end field no projection rule knows \(code\)/);
  const bySignal = (signal) => [...ok, { ev: 'end', signal }];
  assert.deepEqual(differing(bySignal('SIGINT'), bySignal('SIGINT')), []);
  assert.deepEqual(differing(bySignal('SIGINT'), bySignal('SIGTERM')), ['output']);
  assert.deepEqual(differing(bySignal('SIGINT'), [...ok, { ev: 'end', status: 1 }]), ['output']);
});

test('the engine route\'s role calls, nested offers and managed-create window are compared as today\'s offers and reach', () => {
  const body = '{"id":"a"}';
  const value = '{"status":204}';
  const [send, answer] = sent(1, 'a');
  const settledValue = { sha256: digestOfText(value).sha256, status: 204 };
  const offer = (o, extra = {}) => ({ ev: 'offer', o, call: 'post', url: THINGS, headers: [], body: digestOfText(body), ...extra });
  const today = [offer(1), { ...send, offer: 1 }, answer, { ev: 'settle', o: 1, value: settledValue }];
  const todayEvidence = [{ ev: 'settle-preimage', o: 1, text: value }];
  // A role call's begin and end count the lines the child had written, its header the first.
  const role = (r, extra = {}) => ({ ev: 'role-call', r, role: 'dataverse', view: 1, call: 'post', url: THINGS, headers: [], body: { json: body }, begin: 1, in: null, end: 3, value: settledValue, text: value, ...extra });
  const roleSend = (r) => ({ ev: 'role-send', r, op: send.op, call: send.call, attempt: send.attempt });
  const engine = [{ ...send, offer: null }, answer];
  const compare = (t, e, tEv, eEv) => Object.keys(compareRoutes('synthetic', recording(t), recording(e), { todayEvidence: tEv, engineEvidence: eEv }).differences);
  // Positive: today's offer and the engine's role call carry one request, one send and one settled value.
  assert.deepEqual(compare(today, engine, todayEvidence, [role(1), roleSend(1)]), []);
  assert.deepEqual(compare(today, engine, todayEvidence, [role(1, { role: 'translation-export' }), roleSend(1)]), ['offers'], 'the same bytes through another role');
  assert.deepEqual(compare(today, engine, todayEvidence, [role(1, { text: '{"status":200}', value: { sha256: digestOfText('{"status":200}').sha256, status: 204 } }), roleSend(1)]), ['offers'], 'another settled value');
  assert.throws(() => compare(today, engine, todayEvidence, [role(1), role(2), roleSend(1), roleSend(2)]), /a send two role calls claim/, 'crossed concurrent calls');
  assert.throws(() => compare(today, [{ ...send, offer: 7 }, answer], todayEvidence, [role(1), roleSend(1)]), /a role call whose sends another offer owns/);
  // A call that sent nothing (a local refusal) has no trace but its offer: kept on both routes, and lost on neither.
  const other = sent(2, 'z');
  const refusal = { name: 'Error', code: 'refused' };
  const refused = [offer(1), { ev: 'no-send', o: 1 }, { ev: 'settle', o: 1, error: refusal }, ...other];
  const unsentRole = role(1, { begin: 1, end: 1, value: undefined, text: undefined, error: refusal });
  assert.deepEqual(compare(refused, other, [], [unsentRole]), []);
  assert.deepEqual(compare(refused, other, [], []), ['offers'], 'a local refusal the engine route lost');
  assert.deepEqual(compare(other, other, [], [unsentRole]), ['offers'], 'a local refusal only the engine route made');
  // Two observers of one call (an SDK made over another's client): one offer where the sidecar says the inner was handed on.
  const nested = [offer(1), offer(2), { ...send, offer: 2 }, answer, { ev: 'settle', o: 2, value: settledValue }, { ev: 'no-send', o: 1 }, { ev: 'settle', o: 1, value: settledValue }];
  const single = [offer(1), { ...send, offer: 1 }, answer, { ev: 'settle', o: 1, value: settledValue }];
  assert.deepEqual(compare(single, nested, [], [{ ev: 'offer-in', o: 2, in: 1 }]), []);
  assert.deepEqual(compare(single, nested, [], []), ['offers'], 'a duplicate wrapper with no hand-on');
  assert.throws(() => compare(single, nested.filter((e) => e.ev !== 'no-send'), [], [{ ev: 'offer-in', o: 2, in: 1 }]), /a nested offer that is not its outer offer's one call/, 'an outer that sent itself');
  // The managed-create window: today's reach of the context's `run`, the engine's checked run, each owning the reach opened in it.
  const CONTEXT_RUN = 'scripts/lib/managed-create-context.js#createManagedCreateContext.run';
  const inner = (n, within) => [{ ev: 'reach', n, at: 'sdk.pushArtifact', within, by: [] }, { ev: 'reach-end', n, outcome: 'returned' }];
  const windowed = [{ ev: 'reach', n: 1, at: CONTEXT_RUN, within: null, by: [] }, ...inner(2, 1), { ev: 'reach-end', n: 1, outcome: 'returned' }];
  const bare = [...inner(1, null), ...other];
  const run = { ev: 'checked-run', k: 1, begin: 1, end: 3, outcome: 'returned' };
  assert.deepEqual(compare([...windowed, ...other], bare, [], [run, { ev: 'reach-in', n: 1, k: 1 }]), []);
  assert.deepEqual(compare([...windowed, ...other], bare, [], [run]), ['reach'], 'a window that owns nothing');
  assert.deepEqual(compare([...windowed, ...other], bare, [], []), ['reach'], 'no window on the engine route');
  assert.throws(() => compare([...windowed, ...other], bare, [], [{ ...run, begin: 3, end: 4 }, { ev: 'reach-in', n: 1, k: 1 }]), /a reach opened outside its checked run/);
  assert.throws(() => projectRun(recording(bare), 'today', [run]), /a checked run on today's route/);
});

test('an ordinary dashboard\'s counted hold token is today\'s bare one only within its own live hold lifetime', () => {
  const ID = 'f0574737-90b1-5ab1-b02e-cfe5fcd2e663';
  const bareToken = `dashboard-plain-publication:${ID}`;
  const scope = { type: 'dashboard', id: ID };
  const b = (act, token, extra = {}) => ({ ev: 'barrier', act, token, ...extra });
  const life = (token, ...between) => [b('hold', token, { scopes: [scope], ids: [ID], label: 'd' }), b('permit', token, { scope }), ...between.map((a) => b(a, token)), b('release', token, { released: true })];
  const today = life(bareToken, 'permit-dispatch');
  // Positive: one issuance, then the same dashboard held again by a new invocation (its count starts again) and by the same one.
  assert.deepEqual(differing(today, life(`${bareToken}#1`, 'permit-dispatch')), []);
  assert.deepEqual(differing([...today, ...today], [...life(`${bareToken}#1`, 'permit-dispatch'), ...life(`${bareToken}#1`, 'permit-dispatch')]), []);
  assert.deepEqual(differing([...today, ...today], [...life(`${bareToken}#1`, 'permit-dispatch'), ...life(`${bareToken}#2`, 'permit-dispatch')]), []);
  assert.deepEqual(differing(life(bareToken, 'permit-withheld'), life(`${bareToken}#1`, 'permit-withheld')), [], 'withheld on both: no dispatch mark');
  assert.deepEqual(differing(life(bareToken, 'permit-refused'), life(`${bareToken}#1`, 'permit-refused')), [], 'refused on both: no dispatch mark');
  const withSend = [...today.slice(0, 3), ...sent(1, ID), today[3]];
  assert.deepEqual(differing(withSend, [...life(`${bareToken}#1`, 'permit-dispatch').slice(0, 3), ...sent(1, ID), today[3]]), [], 'the dispatch mark before its one socket send');
  // Near misses: withheld where today dispatched, a spend told twice, a hold omitted, a permit after an early release, another
  // dashboard holding the same scope.
  assert.deepEqual(differing(today, life(`${bareToken}#1`, 'permit-withheld')), ['barrier'], 'withheld where today dispatched');
  assert.deepEqual(differing(today, life(`${bareToken}#1`, 'permit-dispatch', 'permit-dispatch')), ['barrier'], 'a duplicate spend');
  assert.deepEqual(differing(today, life(`${bareToken}#1`, 'permit-dispatch').slice(1)), ['barrier'], 'an omitted hold');
  const early = life(`${bareToken}#1`, 'permit-dispatch');
  assert.deepEqual(differing(today, [early[0], early[3], early[1], early[2]]), ['barrier'], 'a permit after its hold was released');
  const sibling = `dashboard-plain-publication:${ID.replace('f0', 'e0')}`;
  assert.deepEqual(differing(today, life(`${sibling}#1`, 'permit-dispatch').map((e) => (e.act === 'hold' ? { ...e, scopes: [scope], ids: [ID] } : e))), ['barrier'], 'a sibling holding the same scope');
  assert.deepEqual(differing(today, life(`${bareToken}#1`, 'permit-dispatch').map((e) => (e.act === 'permit' ? { ...e, scope: { type: 'dashboard', id: ID.replace('f0', 'e0') } } : e))), ['barrier'], 'a permit for another target');
  const local = life(`${bareToken}#1`, 'permit-dispatch');
  assert.ok(differing(withSend, [...local.slice(0, 3), sent(1, ID)[1], local[3]]).includes('wire'), 'a local 204 standing in for the socket send');
  // Fail closed: a count out of order, a token held again while held, a counted token on today's route.
  assert.throws(() => differing([...today, ...today], [...life(`${bareToken}#1`, 'permit-dispatch'), ...life(`${bareToken}#3`, 'permit-dispatch')]), /an ordinary hold token out of its count/);
  assert.throws(() => differing(today, [life(`${bareToken}#1`)[0], ...life(`${bareToken}#1`, 'permit-dispatch')]), /placed again while it is held/);
  assert.throws(() => differing(life(`${bareToken}#1`), today), /a counted ordinary hold token on today's route/);
});

test('an answer is compared by the bytes its own side\'s completion proves, a minted id in them renamed only once a request of the run named it', () => {
  const minted = (n) => `dec0de00-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const echo = (call, id, extra = {}) => { const [s, a] = sent(call, id, extra); return [s, { ...a, status: 200, _text: `{"id":"${id}","name":"x"}` }]; };
  const today = [...echo(1, minted(1)), ...echo(2, minted(2))];
  // Positive: each route's answers echo the ids it minted, at other counters.
  assert.deepEqual(differing(today, [...echo(1, minted(5)), ...echo(2, minted(7))]), []);
  const withText = (events, i, t) => events.map((e, j) => (j === i ? { ...e, _text: t } : e));
  assert.deepEqual(differing(today, withText([...echo(1, minted(5)), ...echo(2, minted(7))], 3, `{"id":"${minted(7)}","name":"y"}`)), ['wire'], 'a same-length non-id byte');
  assert.throws(() => differing(today, withText(withText([...echo(1, minted(5)), ...echo(2, minted(7))], 1, `{"id":"${minted(7)}","name":"x"}`), 3, `{"id":"${minted(5)}","name":"x"}`)), /an answer names a minted id no request/, 'sibling answers swapped');
  assert.deepEqual(differing(today, withText([...echo(1, minted(5)), ...echo(2, minted(7))], 3, `{"id":"${minted(5)}","name":"x"}`)), ['wire'], 'an answer naming its sibling\'s id');
  const roled = (call, id) => [{ ...sent(call, id)[0], body: textOf(`{"ownerid":"${id}"}`) }, { ...sent(call, id)[1], status: 200, _text: `{"id":"${id}","name":"x"}` }];
  assert.deepEqual(differing(today, [...roled(1, minted(5)), ...echo(2, minted(7))]), ['wire'], 'an id minted for another role');
  const fixed = [...sent(1, 'a').slice(0, 1), { ...sent(1, 'a')[1], status: 200, _text: '{"owner":"5eed0000-0000-4000-8000-000000000001"}' }];
  assert.throws(() => differing(fixed, withText(fixed, 1, `{"owner":"${minted(9)}"}`)), /an answer names a minted id no request or input of the run named/, 'a fixed id altered to the counter pattern');
  // Fail closed: a digest that is not the completion's bytes, a missing or an extra completion.
  const lines = recording(today).split('\n');
  const header = JSON.parse(lines[0]);
  const forged = { ...header, completions: header.completions.map((c, i) => (i === 0 ? { ...c, body: c.body.replace('x', 'z') } : c)) };
  assert.throws(() => projectRun([JSON.stringify(forged), ...lines.slice(1)].join('\n'), 'today'), /an answer whose digest is not its completion's bytes/);
  assert.throws(() => projectRun(recording(today, { completions: header.completions.slice(1) }), 'today'), /an answer no completion proves/);
  assert.throws(() => projectRun(recording(today, { completions: [...header.completions, { ...header.completions[0], call: 9 }] }), 'today'), /a completion no answer line takes/);
  assert.throws(() => projectRun(recording(today, { completions: header.completions.map((c) => ({ ...c, status: 201 })) }), 'today'), /does not prove \(status, headers\)/);
  // A settled value read through its proved preimage; a preimage that is not the settle's digest throws.
  const offered = (id, text) => [{ ev: 'offer', o: 1, call: 'get', url: THINGS, headers: [], body: null }, ...echo(1, id, { offer: 1 }), { ev: 'settle', o: 1, value: { sha256: digestOfText(text).sha256, status: 200 } }];
  const valueOf = (id) => `{"status":200,"body":{"id":"${id}"}}`;
  const evidence = (id) => [{ ev: 'settle-preimage', o: 1, text: valueOf(id) }];
  assert.deepEqual(Object.keys(compareRoutes('synthetic', recording(offered(minted(1), valueOf(minted(1)))), recording(offered(minted(4), valueOf(minted(4)))), { todayEvidence: evidence(minted(1)), engineEvidence: evidence(minted(4)) }).differences), []);
  assert.deepEqual(Object.keys(compareRoutes('synthetic', recording(offered(minted(1), valueOf(minted(1)))), recording(offered(minted(4), valueOf(minted(4))))).differences), ['offers'], 'a settle digest with no preimage stays a difference');
  assert.throws(() => projectRun(recording(offered(minted(1), valueOf(minted(1)))), 'today', evidence(minted(2))), /a settle whose preimage is not its digest's/);
  assert.throws(() => projectRun(recording(offered(minted(1), valueOf(minted(1)))), 'today', [...evidence(minted(1)), { ev: 'settle-preimage', o: 2, text: '1' }]), /a settle preimage of no settled offer/);
});

// THE ALLOW-LIST (fixtures/route-parity/allow-list.js) through classifyRoutes: one channel's two lists as compareRoutes hands them
// over (each item its JSON line), every other channel empty.
const ALLOW = require('./fixtures/route-parity/allow-list.js');
const classed = (scenario, channel, today, engine, { entries = ALLOW, differences = {}, also = {} } = {}) => {
  const lists = Object.fromEntries(CHANNELS.map((c) => [c, [[], []]]));
  for (const [c, [t, e]] of Object.entries(also)) lists[c] = [t.map((x) => JSON.stringify(x)), e.map((x) => JSON.stringify(x))];
  lists[channel] = [today.map((x) => JSON.stringify(x)), engine.map((x) => JSON.stringify(x))];
  return classifyRoutes(scenario, { lists, differences }, entries);
};
const ORG = 'https://contoso.crm.dynamics.com';
const wire = (method, url, { body = null, headers = [['Accept', 'string', 'application/json']], status = method === 'GET' ? 200 : 204 } = {}) => ({
  method, target: `${method} ${url}`, attempt: 1, headers, body: body === null ? null : { text: body, bytes: Buffer.byteLength(body) }, answer: { status, headers: [], body: null },
});
const WHOAMI = wire('GET', `${ORG}/api/data/v9.2/WhoAmI`);
const LANGS = wire('GET', `${ORG}/api/data/v9.0/RetrieveAvailableLanguages()`);
const ROW_ID = '5eed0000-0000-4000-8000-0000000000e1';
const ROW = `${ORG}/api/data/v9.0/environmentvariabledefinitions(${ROW_ID})`;
const EDIT = wire('PATCH', ROW, { body: '{"defaultvalue":"2"}' });
const PROOF = wire('GET', `${ROW}?$select=schemaname`);
const clean = (r) => Object.keys(r.left).length === 0 && r.over.length === 0;

test('the allow-list is only its bounded, reasoned entries: a catch-all, an unreasoned or unbounded entry, or a loose list throws', () => {
  assert.doesNotThrow(() => checkedEntries(ALLOW));
  const base = ALLOW.find((e) => e.id === 'identity-read');
  const list = (...es) => Object.freeze(es.map((e) => Object.freeze(e)));
  assert.throws(() => checkedEntries(list({ ...base, match: { is: 'anything' } })), /no such match/, 'a catch-all match');
  assert.throws(() => checkedEntries(list({ ...base, reason: '' })), /reason/, 'no reason');
  assert.throws(() => checkedEntries(list({ ...base, bound: Infinity })), /finite bound/, 'an unbounded bound');
  assert.throws(() => checkedEntries(list({ ...base, bound: {} })), /finite bound/, 'no bound at all');
  assert.throws(() => checkedEntries(list({ ...base, kind: 'engine-rewrite' })), /is not a engine-rewrite/, 'a kind its match does not do');
  assert.throws(() => checkedEntries(list(base, base)), /repeated/, 'one id twice');
  assert.throws(() => checkedEntries([base]), /frozen/, 'a list that could still grow');
  assert.throws(() => checkedEntries(list({ ...base, exact: 'yes' })), /frozen exact/, 'an exact flag that is not true');
  assert.throws(() => checkedEntries(list({ ...base, exact: true, bound: 40 })), /frozen exact/, 'one bound for every scenario frozen exact');
  // A frozen count is exact: fewer absorbed in a scenario the entry names is a difference, a scenario it does not name is not its own.
  const { exactShortfalls } = require('./helpers/route-parity.js');
  assert.equal(exactShortfalls('changed-only-cold', { [base.id]: 2 }, list(base)), null);
  assert.match(exactShortfalls('changed-only-cold', { [base.id]: 1 }, list(base)).why, /absorbed 1, not its frozen 2/);
  assert.match(exactShortfalls('changed-only-cold', {}, list(base)).why, /absorbed 0, not its frozen 2/);
  assert.equal(exactShortfalls('stage-cold', {}, list(base)), null);
  assert.equal(exactShortfalls('changed-only-cold', {}, list({ ...base, exact: undefined })), null);
  // Dead entries: the run's results name every entry that absorbed nothing.
  assert.deepEqual(deadEntries(ALLOW, {}), ALLOW.map((e) => e.id));
  assert.deepEqual(deadEntries(ALLOW, { a: { absorbed: Object.fromEntries(ALLOW.slice(1).map((e) => [e.id, 1])) } }), [ALLOW[0].id]);
});

test('each allow-list entry absorbs its own shape within its bound, and its near miss stays a difference', () => {
  const p = (r, id, n = 1) => { assert.ok(clean(r), JSON.stringify(r.left)); assert.deepEqual(r.absorbed, { [id]: n }); };
  const miss = (r, what) => assert.ok(!clean(r), what);
  // Today's surplus identity read: one taken off, the engine keeping its one.
  p(classed('changed-only-unchanged', 'wire', [WHOAMI, LANGS, WHOAMI], [WHOAMI, LANGS]), 'identity-read');
  miss(classed('changed-only-unchanged', 'wire', [WHOAMI, WHOAMI, LANGS, WHOAMI], [WHOAMI, LANGS]), 'a second extra WhoAmI, over its bound');
  miss(classed('changed-only-unchanged', 'wire', [WHOAMI, LANGS], [LANGS]), 'the engine keeping none');
  miss(classed('configuration-version-update', 'wire', [WHOAMI, LANGS, WHOAMI], [WHOAMI, LANGS]), 'a scenario the entry does not name');
  miss(classed('changed-only-unchanged', 'wire', [WHOAMI, LANGS, wire('GET', `${ORG}/api/data/v9.2/WhoAmI?$select=UserId`)], [WHOAMI, LANGS]), 'another read of the path');
  // The engine's proof of the row immediately before it edits it, on the wire and among the offers.
  p(classed('configuration-version-update', 'wire', [LANGS, EDIT], [LANGS, PROOF, EDIT]), 'pre-edit-row-proof');
  miss(classed('configuration-version-update', 'wire', [LANGS, EDIT], [LANGS, PROOF, PROOF, EDIT]), 'two GETs by id for one row');
  miss(classed('configuration-version-update', 'wire', [LANGS, EDIT], [LANGS, wire('GET', `${ORG}/api/data/v9.0/environmentvariabledefinitions(${ROW_ID.replace('e1', 'e2')})?$select=schemaname`), EDIT]), 'a read of another row');
  miss(classed('configuration-version-update', 'wire', [LANGS, EDIT], [LANGS, wire('GET', `${ROW}?$select=schemaname&$expand=x`), EDIT]), 'a read that is more than the row');
  miss(classed('configuration-version-update', 'wire', [LANGS, EDIT], [PROOF, LANGS, EDIT]), 'a read of the row not right before its edit');
  miss(classed('configuration-version-update', 'wire', [EDIT], [LANGS, EDIT]), 'an added language read');
  const offer = (call, url, extra = {}) => ({ call, url, headers: [], body: call === 'get' ? null : { text: '{}' }, sent: true, settled: { value: { text: '{}' } }, ...extra });
  p(classed('configuration-version-update', 'offers', [offer('patch', ROW)], [offer('get', `${ROW}?$select=schemaname`), offer('patch', ROW)]), 'pre-edit-row-proof-call');
  miss(classed('configuration-version-update', 'offers', [offer('patch', ROW)], [offer('get', `${ROW}?$select=schemaname`, { sent: false }), offer('patch', ROW)]), 'a proof that never sent');
  // The engine's stated body length.
  const post = (body, length) => wire('POST', `${ORG}/api/data/v9.0/things`, { body, headers: [['Accept', 'string', 'application/json'], ...(length === undefined ? [] : [['Content-Length', 'string', String(length)]])] });
  p(classed('bpf-new', 'wire', [post('{"a":1}')], [post('{"a":1}', 7)]), 'content-length');
  miss(classed('bpf-new', 'wire', [post('{"a":1}')], [post('{"a":2}', 7)]), 'a body byte');
  miss(classed('bpf-new', 'wire', [post('{"a":1}')], [post('{"a":1}', 8)]), 'a length that is not the body\'s');
  miss(classed('bpf-new', 'wire', [post('{"a":1}')], [post('{"a":1}', 7), post('{"a":1}', 7)]), 'a third create');
  miss(classed('bpf-new', 'wire', [post('{"a":1}'), post('{"a":1}')], [post('{"a":1}', 7)]), 'an omitted re-send');
  // The apostrophe in a named call's parameter alias.
  const org = (v) => wire('GET', `${ORG}/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=${v}`);
  p(classed('configuration-create-401', 'wire', [org('Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'')], [org('Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27')]), 'alias-apostrophe-encoding');
  miss(classed('configuration-create-401', 'wire', [org('Microsoft.Dynamics.CRM.EndpointAccessType\'De%20fault\'')], [org('Microsoft.Dynamics.CRM.EndpointAccessType%27De%20fault%27')]), 'another escape in the alias');
  miss(classed('configuration-create-401', 'wire', [wire('GET', `${ORG}/api/data/v9.0/things?$filter=name eq 'a'`)], [wire('GET', `${ORG}/api/data/v9.0/things?$filter=name eq %27a%27`)]), 'an apostrophe outside the named calls');
  // The az token read compares exactly: both routes launch it through the asynchronous helper, so another launcher or a second
  // child is a difference.
  const az = (via) => ({ ev: 'spawn', via, name: 'az', args: ['account', 'get-access-token', '--resource', 'https://service.powerapps.com/', '--query', 'accessToken', '-o', 'tsv'] });
  miss(classed('configuration-create-500', 'process', [az('execFileAsync')], [az('runSync')]), 'the synchronous launcher');
  miss(classed('configuration-create-500', 'process', [az('execFileAsync')], [az('execFileAsync'), az('execFileAsync')]), 'a second child');
  // A dry capture directory's prefix: the directory and everything beneath it count once.
  const dry = (prefix, n = 1, text = '{}') => [
    { op: 'mkdirSync', path: `<private-temp>/${prefix}<pid>-<tempdir-${n}>` },
    { op: 'writeFileSync', path: `<private-temp>/${prefix}<pid>-<tempdir-${n}>/body.json`, data: { text, bytes: text.length } },
    { op: 'rmSync', path: `<private-temp>/${prefix}<pid>-<tempdir-${n}>`, recursive: true },
  ];
  p(classed('managed-create-interrupted', 'marks', dry('create-body-'), dry('dry-create-')), 'dry-body-directory');
  miss(classed('managed-create-interrupted', 'marks', dry('create-body-'), dry('dry-create-', 1, '{"x":1}')), 'other contents');
  miss(classed('managed-create-interrupted', 'marks', [...dry('create-body-'), ...dry('create-body-', 2)], [...dry('dry-create-'), ...dry('dry-create-', 2)]), 'a second directory, over its bound');
  miss(classed('managed-create-interrupted', 'marks', dry('create-body-'), dry('dry-create-').map((o) => ({ ...o, path: o.path.replace('<private-temp>', '<work>') }))), 'a directory outside the private temp');
  // The engine's uncontended record-lock cycle before a marked send.
  const LOCK = `<run>/app/.maker-workspace/managed-bindings.${'a'.repeat(64)}.json.lock`;
  const cycle = (rm = LOCK, created = false) => [
    { op: 'mkdirSync', path: '<run>/app/.maker-workspace', created },
    { op: 'writeFileSync', path: LOCK, data: { text: '{}', bytes: 2 } },
    { op: 'rmSync', path: rm, recursive: false },
  ];
  const store = { op: 'writeFileSync', path: '<run>/app/.maker-workspace/managed-bindings.json', data: { text: '{"v":1}', bytes: 7 } };
  p(classed('custom-api-lost', 'marks', [store], [...cycle(), store]), 'epoch-hold-lock-cycle');
  miss(classed('custom-api-lost', 'marks', [store], [...cycle(), ...cycle(), store]), 'a second cycle, over its bound');
  miss(classed('custom-api-lost', 'marks', [store], [...cycle(LOCK.replace('a.json', 'b.json')), store]), 'a lock written and another removed');
  miss(classed('custom-api-lost', 'marks', [store], [...cycle(LOCK, true), store]), 'a folder the cycle made');
  // No entry touches a reorder, a changed message or a removed or skipped read.
  miss(classed('changed-only-unchanged', 'wire', [LANGS, WHOAMI], [WHOAMI, LANGS], { differences: { order: [{ inversions: 1 }] } }), 'equal-count reordered GETs');
  miss(classed('changed-only-unchanged', 'output', ['Done.'], ['Done!']), 'a changed message');
  miss(classed('changed-only-unchanged', 'wire', [WHOAMI, LANGS], [WHOAMI]), 'a removed language read');
});

// THE RECLAIM (the two refused activations the engine reclaims). A synthetic store whose ledger is the ruled one for the refused-
// again scenario: today writes 13 and 14, the engine 13 to 17, its 14 and 17 today's 13 and 14 but for the send window.
const RECLAIM = 'workflow-rule-unsent-refused-again';
const STORE_PATH = `<run>/app/.maker-workspace/managed-bindings.${'5'.repeat(64)}.json`;
const RECLAIM_TOKEN = '5eed0000-0000-4000-8000-000000000005';
const storeDoc = (revision, { used = 1, state = 's1', token = 't1', epoch = 2, possible = 0, notStarted = 1, phase = 'state-pending' } = {}) => ({
  schemaVersion: 1, revision, groups: [],
  attempts: [{ token: RECLAIM_TOKEN, phase, completionReserve: { used }, sendWindow: { epoch, possible, notStarted } }],
  workflowEffects: [{ state: 'done', dispatchToken: 'a' }, { state, dispatchToken: token }],
});
const storeWrite = (doc) => {
  const text = JSON.stringify(doc, null, 2);
  const tmp = `${STORE_PATH}.<pid>.1735689600000.<nonce:atomic>.tmp`;
  return [
    { op: 'mkdirSync', path: '<run>/app/.maker-workspace', created: false },
    { op: 'writeFileSync', path: `${STORE_PATH}.lock`, data: { text: '{}', bytes: 2 } },
    { op: 'openSync', path: tmp, flags: 'w' },
    { op: 'writeFileSync', path: tmp, data: { text, bytes: Buffer.byteLength(text) } },
    { op: 'fsyncSync', path: tmp },
    { op: 'closeSync', path: tmp },
    { op: 'renameSync', path: STORE_PATH, from: tmp },
    { op: 'rmSync', path: `${STORE_PATH}.lock`, recursive: false },
  ];
};
const TODAY_WINDOW = { epoch: 1, possible: 1, notStarted: 1 };
const reclaimStores = (change = {}) => {
  const today = [storeDoc(13, TODAY_WINDOW), storeDoc(14, { ...TODAY_WINDOW, state: 's2', token: 't2' })];
  const engine = [
    storeDoc(13, { used: 0, state: 's0', token: 't0' }),
    storeDoc(14),
    storeDoc(15, { possible: 1 }),
    storeDoc(16, { possible: 2, notStarted: 2 }),
    storeDoc(17, { possible: 2, notStarted: 2, state: 's2', token: 't2' }),
    ...(change.extra ? [change.extra] : []),
  ].map((d) => (change.engine && change.engine[d.revision] ? { ...d, ...change.engine[d.revision](d) } : d));
  return { today: today.flatMap(storeWrite), engine: engine.flatMap(storeWrite), todayDocs: today, engineDocs: engine };
};

// The build retry's printed and written delay: put in today's form only inside backoffMs's jitter range for the same attempt
// (min(30 s, 3 s · 2^(attempt−1)) plus a draw below 1000 ms), in the one scenario that retries the whole build, at its four places.
test('retry-delay-draw-shift: a build retry\'s delay is today\'s only inside its jitter range for the same attempt, in its one scenario, and every near miss stays a difference', () => {
  const ID = 'retry-delay-draw-shift';
  const { exactShortfalls } = require('./helpers/route-parity.js');
  const sha = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex');
  const say = (ms, attempt = 1, why = 'transient error in views') => ({ ev: 'stderr', text: `\n⟳ ${why} — retrying (attempt ${attempt}/3) after ${ms}ms…\n` });
  const step = (ms, attempt = 1, why = 'transient error', phase = 'views') => `{"ts":"2025-01-01T00:00:00.000Z","event":"step","phase":"${phase}","status":"retry","label":"${why} (attempt ${attempt}/3) — retrying in ${ms}ms"}\n`;
  const append = (text, digest = sha(text)) => ({ op: 'appendFileSync', path: '<run>/app/.maker-workspace/build-log.jsonl', data: { text, bytes: Buffer.byteLength(text), sha256: digest } });
  // A durable file's count is of its raw bytes, before its placeholders went in, so it is not the text's own.
  const file = (text) => ({ ev: 'file', path: '<run>/app/.maker-workspace/build-log.jsonl', text, bytes: Buffer.byteLength(text) + 14 });
  const at = (today, engine, { scenario = 'whole-build-retry', attempt = 1 } = {}) => classed(scenario, 'output', [say(today, attempt)], [say(engine, attempt)], {
    also: { marks: [[append(step(today, attempt))], [append(step(engine, attempt))]], durable: [[file(step(today, attempt))], [file(step(engine, attempt))]] },
  });
  const ok = (r, n) => { assert.ok(clean(r), JSON.stringify(r.left).slice(0, 600)); assert.deepEqual(r.absorbed, { [ID]: n }); };
  const miss = (r, what) => assert.ok(!clean(r), what);
  ok(at(3568, 3714), 3);
  ok(at(3000, 3999), 3);
  ok(at(6100, 6999, { attempt: 2 }), 3);
  ok(at(30000, 30999, { attempt: 5 }), 3);
  assert.equal(exactShortfalls('whole-build-retry', at(3568, 3714).absorbed, ALLOW).why, `${ID} absorbed 3, not its frozen 4`, 'one place fewer than the frozen four');
  // A delay outside the range for its attempt, on either side.
  miss(at(3568, 4123), 'an engine delay past the jitter');
  miss(at(3568, 2999), 'an engine delay below the backoff');
  miss(at(4123, 3714), 'today\'s delay outside the range');
  miss(at(6100, 3714, { attempt: 2 }), 'the first attempt\'s range for the second attempt');
  // The same difference in a scenario the class does not name.
  const elsewhere = at(3568, 3714, { scenario: 'publish-throttled' });
  miss(elsewhere, 'another scenario');
  assert.ok(elsewhere.over.includes(ID), 'another scenario is over the class\'s bound');
  // Nothing else moves with it, and only this shape is the build's delay.
  miss(classed('whole-build-retry', 'output', [say(3568)], [say(3714, 2)]), 'an attempt today did not make');
  miss(classed('whole-build-retry', 'output', [say(3568), say(3601)], [say(3714)]), 'today with two delays for the attempt');
  miss(classed('whole-build-retry', 'output', [say(3568)], [say(3714, 1, 'transient error in forms')]), 'another phase in the same line');
  const LOCK = 'a publish was refused because another customization is running';
  miss(classed('whole-build-retry', 'marks', [append(step(3568, 1, LOCK))], [append(step(3714, 1, LOCK))]), 'a lock\'s wait');
  miss(classed('whole-build-retry', 'marks', [append(step(3568))], [append(step(3714, 1, 'transient error', 'forms'))]), 'another byte of the written step');
  miss(classed('whole-build-retry', 'marks', [append(step(3568))], [append(step(3714), sha('another text'))]), 'a digest that is not its text\'s');
  assert.equal(classed('whole-build-retry', 'output', [say(3568)], [say(3568)]).absorbed[ID], undefined, 'the same delay is not a rewrite');
});

test('the reclaim\'s extra proof, window counts, store writes and store file are allowed only as the ruled ledger has them', () => {
  const ok = (r, absorbed) => { assert.ok(clean(r), JSON.stringify(r.left).slice(0, 600)); assert.deepEqual(r.absorbed, absorbed); };
  const miss = (r, what) => assert.ok(!clean(r), what);
  // The store's writes: two of the engine's put in today's form, its three others whole extra writes under the lock.
  const s = reclaimStores();
  ok(classed(RECLAIM, 'marks', s.today, s.engine), { 'reclaim-store-text': 2, 'reclaim-ledger-write': 3 });
  const m = (change) => { const x = reclaimStores(change); return classed(RECLAIM, 'marks', x.today, x.engine); };
  miss(m({ engine: { 15: () => ({ attempts: storeDoc(15).attempts }) } }), 'a write that only bumps the revision');
  miss(m({ engine: { 14: () => ({ attempts: storeDoc(14, { used: 2 }).attempts }) } }), 'a paired write differing outside the send window');
  miss(m({ engine: { 17: (d) => ({ attempts: [{ ...d.attempts[0], phase: 'claimed' }] }) } }), 'a paired write with another field changed');
  miss(m({ extra: storeDoc(18, { possible: 3, notStarted: 2, state: 's2', token: 't2' }) }), 'a fourth extra write');
  miss(classed('workflow-rule-new', 'marks', s.today, s.engine), 'a scenario with no ruled ledger');
  const cut = s.engine.filter((o, k) => k !== 8 * 2 + 4);
  miss(classed(RECLAIM, 'marks', s.today, cut), 'an extra write that was never synced');
  // The store file left: the last paired write.
  const file = (doc) => ({ ev: 'file', path: STORE_PATH, text: JSON.stringify(doc, null, 2) });
  const stores = { marks: [s.today, s.engine] };
  ok(classed(RECLAIM, 'durable', [file(s.todayDocs[1])], [file(s.engineDocs[4])], { also: stores }), { 'reclaim-store-text': 2, 'reclaim-ledger-write': 3, 'reclaim-store-file': 1 });
  miss(classed(RECLAIM, 'durable', [file(s.todayDocs[1])], [file({ ...s.engineDocs[4], groups: [1] })], { also: stores }), 'a store file with another field');
  miss(classed(RECLAIM, 'durable', [file(s.todayDocs[1])], [file(s.engineDocs[3])], { also: stores }), 'a store file at an unpaired revision');
  // The window counts at epoch 2, of the stored attempt's token.
  const count = (act, epoch = 2, token = RECLAIM_TOKEN) => ({ act, token, epoch, afterSends: 29 });
  ok(classed(RECLAIM, 'transitions', [], [count('attempt-dispatch'), count('attempt-not-started')], { also: stores }), { 'reclaim-store-text': 2, 'reclaim-ledger-write': 3, 'reclaim-window-count': 2 });
  miss(classed(RECLAIM, 'transitions', [], [count('attempt-dispatch'), count('attempt-dispatch'), count('attempt-not-started')], { also: stores }), 'a third count');
  miss(classed(RECLAIM, 'transitions', [], [count('attempt-dispatch', 1)], { also: stores }), 'a count at the old epoch');
  miss(classed(RECLAIM, 'transitions', [], [count('attempt-dispatch', 2, RECLAIM_TOKEN.replace('05', '06'))], { also: stores }), 'a token no stored attempt holds');
  miss(classed(RECLAIM, 'transitions', [], [count('attempt-claim')], { also: stores }), 'another act');
  // The proof: the Attributes read and the three proof reads again, right before the PATCH of the same row. The workflows' entity-set
  // name is read once, in the first proof; read again in the second, it is not the item.
  const WF = '93353558-8c29-5b40-8d93-4ef9ed410c68';
  const V = `${ORG}/api/data/v9.0`;
  const four = (id = WF) => [
    wire('GET', `${V}/EntityDefinitions(LogicalName='workflow')?$select=EntitySetName`),
    wire('GET', `${V}/workflows?$select=workflowid%2Cstatecode%2Cstatuscode&$filter=workflowid%20eq%20${id}`),
    wire('GET', `${V}/workflows(${id})?$select=workflowid`),
    wire('GET', `${V}/workflows(${id})/Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson`),
  ];
  const three = (id = WF) => four(id).slice(1);
  const ATTRS = wire('GET', `${V}/EntityDefinitions(LogicalName='contoso_project')/Attributes?$select=LogicalName`);
  const PATCH = wire('PATCH', `${V.replace('v9.0', 'v9.2')}/workflows(${WF})`, { body: '{"statecode":1}' });
  ok(classed(RECLAIM, 'wire', [...four(), PATCH], [...four(), ATTRS, ...three(), PATCH]), { 'reclaim-proof-reads': 1 });
  miss(classed(RECLAIM, 'wire', [...four(), PATCH], [...four(), ATTRS, ...four(), PATCH]), 'the entity-set name read again');
  miss(classed(RECLAIM, 'wire', [...four(), PATCH], [...four(), ATTRS, ...three(), ATTRS, ...three(), PATCH]), 'a second proof, over its bound');
  miss(classed(RECLAIM, 'wire', [...four(), PATCH], [...four(), ...three(), PATCH]), 'a proof without the replan\'s read');
  miss(classed(RECLAIM, 'wire', [...four(), PATCH], [...four(), ATTRS, ...three(), PATCH, PATCH]), 'another PATCH after it');
  miss(classed(RECLAIM, 'wire', [...four(), PATCH], [ATTRS, ...three(), PATCH]), 'reads that repeat none before them');
  const other = '93353558-8c29-5b40-8d93-4ef9ed410c69';
  miss(classed(RECLAIM, 'wire', [...four(), PATCH], [...four(), ATTRS, ...three(other), PATCH]), 'a proof of another row');
  miss(classed('workflow-rule-new', 'wire', [...four(), PATCH], [...four(), ATTRS, ...three(), PATCH]), 'a scenario that reclaims nothing');
  const offer = (w) => ({ call: w.method.toLowerCase(), url: w.target.slice(w.method.length + 1), headers: [], body: w.body ? { text: w.body.text } : null, sent: true, settled: { value: { text: '{}' } } });
  ok(classed(RECLAIM, 'offers', [...four(), PATCH].map(offer), [...four(), ATTRS, ...three(), PATCH].map(offer)), { 'reclaim-proof-reads-call': 1 });
  miss(classed(RECLAIM, 'offers', [...four(), PATCH].map(offer), [...four(), ATTRS, ...three(), PATCH].map(offer).map((o, k) => (k === 6 ? { ...o, sent: false } : o))), 'a proof read never sent');
  // The checked read: one more plain lock cycle, and only in the two scenarios.
  const LOCK = `${STORE_PATH}.lock`;
  const cycle = [{ op: 'mkdirSync', path: '<run>/app/.maker-workspace', created: false }, { op: 'writeFileSync', path: LOCK, data: { text: '{}', bytes: 2 } }, { op: 'rmSync', path: LOCK, recursive: false }];
  const store = { op: 'writeFileSync', path: STORE_PATH, data: { text: '{"v":1}', bytes: 7 } };
  ok(classed(RECLAIM, 'marks', [store], [...cycle, ...cycle, store]), { 'reclaim-checked-read': 1, 'epoch-hold-lock-cycle': 1 });
  miss(classed(RECLAIM, 'marks', [store], [...cycle, ...cycle, ...cycle, store]), 'a cycle beyond the checked read and the hold');
  miss(classed('custom-api-lost', 'marks', [store], [...cycle, ...cycle, store]), 'a checked read where nothing is reclaimed');
});
test('the engine\'s dispatch token is aliased like a minted id only as the value its own mint was witnessed drawing, in its own role, and a token its inputs carried stays', () => {
  const channels = (durable, extra = {}) => ({ ...Object.fromEntries(CHANNELS.map((c) => [c, []])), durable, ...extra });
  const minted = 'c98362b1-e283-40ce-b708-77e41bacc268';
  const hex = 'c98362b1e283a0cef70877e41bacc268';
  const uuid = 'dec0de00-0000-4000-8000-000000000003';
  const store = (token, key = 'dispatchToken') => ({ path: '<run>/store.json', text: `{\\"${key}\\": \\"${token}\\"}` });
  const today = aliasMinted(channels([store(uuid)])).channels.durable;
  const engine = (token, extra = {}) => aliasMinted(channels([store(token)], { mintedTokens: [minted], ...extra })).channels.durable;
  assert.deepEqual(engine(minted), today);
  assert.notDeepEqual(aliasMinted(channels([store(minted)])).channels.durable, today, 'a token no mint was witnessed drawing');
  assert.notDeepEqual(engine('a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'), today, 'another token than the one witnessed');
  assert.notDeepEqual(engine(hex), today, 'a fresh 32-hex token, which the engine no longer mints');
  assert.notDeepEqual(aliasMinted(channels([store(minted, 'digest')], { mintedTokens: [minted] })).channels.durable, aliasMinted(channels([store(uuid, 'digest')])).channels.durable, 'the witnessed value in another role');
  assert.notDeepEqual(engine(minted, { inputTokens: [minted] }), today, 'a token the inputs carried');
  assert.deepEqual(engine(hex, { inputTokens: [hex] }), [store(hex)].map((v) => JSON.stringify(v)), 'a seeded 32-hex token stays byte for byte');
  assert.throws(() => aliasMinted(channels([store(minted)], { mintedTokens: [minted, minted] })), /twice/, 'one value witnessed twice');
});

// A store write over the recorder's 2048 kept bytes is a digest in the recording; its text comes from the run's own sidecar
// (`mark-preimage`), proved to be that digest's, and is then compared like a kept text: the witnessed dispatch token renamed.
test('a written text the recording keeps only as its digest is compared through its own proved preimage, and nothing else stands in for it', () => {
  const minted = 'c98362b1-e283-40ce-b708-77e41bacc268';
  const uuid = 'dec0de00-0000-4000-8000-000000000003';
  const big = (token, pad = 'x') => `{"pad":"${pad.repeat(2100)}","used":1875,"dispatchToken":"${token}"}`;
  const written = (text) => [{ ev: 'mark', op: 'writeFileSync', path: '<run>/app/.maker-workspace/store.json', data: { bytes: Buffer.byteLength(text), sha256: digestOfText(text).sha256 } }];
  const pre = (text) => [{ ev: 'mark-preimage', sha256: digestOfText(text).sha256, text }];
  const mint = [{ ev: 'mint', role: 'dispatchToken', value: minted }];
  const differing2 = (t, e, te, ee) => Object.keys(compareRoutes('synthetic', recording(written(t)), recording(written(e)), { todayEvidence: te, engineEvidence: ee }).differences);
  assert.deepEqual(differing2(big(uuid), big(minted), pre(big(uuid)), [...mint, ...pre(big(minted))]), []);
  assert.deepEqual(differing2(big(uuid), big(minted), [], mint), ['marks'], 'a digest with no preimage stays a digest');
  assert.deepEqual(differing2(big(uuid), big(minted), pre(big(uuid)), pre(big(minted))), ['marks'], 'a token no mint was witnessed drawing');
  assert.deepEqual(differing2(big(uuid), big(minted, 'y'), pre(big(uuid)), [...mint, ...pre(big(minted, 'y'))]), ['marks'], 'a same-length byte beside the token');
  assert.deepEqual(differing2(big(uuid), big(minted).replace('1875', '1876'), pre(big(uuid)), [...mint, ...pre(big(minted).replace('1875', '1876'))]), ['marks'], 'the reservation one byte off');
  assert.throws(() => projectRun(recording(written(big(uuid))), 'today', [{ ev: 'mark-preimage', sha256: digestOfText(big(uuid)).sha256, text: big(minted) }]), /a mark preimage that is not its digest's/);
});

// THE LIKE BOUNDARY. Today's send line is its port's synchronous entry; the engine's is its socket hand-over, a later turn. Two
// overlapping reads, each opened, entered and handed over in turn: placed at their port entries (the sidecar's `port-entry`),
// the engine's sends stand where today's do, and nothing else may move.
test('the comparison may place the engine\'s Node sends at their port entries, paired by owning offer and attempt, and nothing else moves', () => {
  // Each read its own answer, so a send handed to the other offer settles that offer otherwise.
  const textOfRead = (o) => `{"value":[{"n":${o}}]}`;
  const read = (o, url) => ({
    offer: { ev: 'offer', o, call: 'get', url, headers: [] },
    send: (extra = {}) => ({ ev: 'send', op: `GET ${url}`, call: o === 1 || url !== THINGS ? 1 : 2, attempt: 1, offer: o, method: 'GET', url, headers: [], ...extra }),
    answer: () => ({ ev: 'answer', status: 200, headers: [], _text: textOfRead(o), op: `GET ${url}`, call: o === 1 || url !== THINGS ? 1 : 2, attempt: 1 }),
    settle: { ev: 'settle', o, value: { sha256: digestOfText(textOfRead(o)).sha256 } },
  });
  const lock = { ev: 'mark', op: 'rmSync', path: '<run>/app/.lock' };
  const snapshot = (...requests) => ({ ev: 'port-snapshot', at: 'exit', pid: 1, ports: [{ attempts: requests.map((request, i) => ({ attempt: i + 1, offer: i + 1, request, accepted: true, delivery: request ? 'flushed' : 'unsent' })) }] });
  // `at` counts the lines written by the entry, the header first: an entry at `at` stands just before event `at - 1`.
  const entry = (o, at, attempt = o) => ({ ev: 'port-entry', port: 1, attempt, o, at });
  for (const [name, second] of [['two targets', `${THINGS}?$select=b`], ['identical targets', THINGS]]) {
    const a = read(1, THINGS);
    const b = read(2, second);
    const requestOf = (u) => `GET ${new URL(u).pathname}${new URL(u).search}`;
    const today = [a.offer, a.send(), b.offer, b.send(), a.answer(), a.settle, lock, b.answer(), b.settle];
    // The engine: both offers open, then both hand over; each entered its port right after its own offer.
    const engine = [a.offer, b.offer, a.send({ node: true }), b.send({ node: true }), a.answer(), a.settle, lock, b.answer(), b.settle];
    const evidence = [entry(1, 2), entry(2, 3), snapshot(requestOf(THINGS), requestOf(second))];
    const compare = (e, ev, boundary) => compareRoutes('synthetic', recording(today), recording(e), { engineEvidence: ev, boundary }).differences;
    assert.deepEqual(Object.keys(compare(engine, evidence, 'raw')), ['order'], `${name}: raw, the sibling's offer stands between`);
    assert.deepEqual(compare(engine, evidence, 'entry'), {}, `${name}: at like boundaries`);
    // Red: an owner swapped (each send carried by the other offer), a hand-over the snapshot holds with no send, an entry of no
    // attempt, a send the entries do not carry, a durable mark shifted, a hold released before the port entry, an offer settled
    // before its send, a cancel before the hand-over.
    // Swapped: the first hand-over is the second offer's, so each offer settles with the other's answer.
    const swapped = [a.offer, b.offer, { ...a.send({ node: true }), offer: 2 }, { ...b.send({ node: true }), offer: 1 }, a.answer(), { ...b.settle, o: 1 }, lock, b.answer(), { ...a.settle, o: 2 }];
    if (second !== THINGS) assert.throws(() => compare(swapped, evidence, 'entry'), /a Node send no port entry of its offer's pairs with/, `${name}: swapped owners`);
    else assert.notDeepEqual(compare(swapped, evidence, 'entry'), {}, `${name}: swapped owners`);
    assert.throws(() => compare(engine.filter((l) => l !== engine[3]), evidence, 'entry'), /no Node send of its offer's carried|no port entry/, `${name}: a hand-over with no send`);
    assert.throws(() => compare(engine, [entry(1, 2), entry(2, 3), entry(3, 4, 3), evidence[2]], 'entry'), /a port entry of no attempt/, `${name}: an entry of no attempt`);
    assert.throws(() => compare(engine, [entry(1, 2), evidence[2]], 'entry'), /a handed attempt with no port entry/, `${name}: an attempt entered unobserved`);
    const shifted = [a.offer, lock, b.offer, a.send({ node: true }), b.send({ node: true }), a.answer(), a.settle, b.answer(), b.settle];
    assert.ok(compare(shifted, [entry(1, 2), entry(2, 4), evidence[2]], 'entry').order, `${name}: a durable mark shifted`);
    const released = [a.offer, lock, b.offer, a.send({ node: true }), b.send({ node: true }), a.answer(), a.settle, b.answer(), b.settle];
    assert.ok(compare(released, [entry(1, 3), entry(2, 4), evidence[2]], 'entry').order, `${name}: a hold released before its port entry`);
    const early = [a.offer, a.settle, b.offer, a.send({ node: true }), b.send({ node: true }), a.answer(), lock, b.answer(), b.settle];
    assert.ok(compare(early, [entry(1, 3), entry(2, 4), evidence[2]], 'entry').order, `${name}: an offer settled before its send`);
    const cancelled = [a.offer, b.offer, a.send({ node: true }), a.answer(), a.settle, lock, { ev: 'no-send', o: 2 }, { ev: 'settle', o: 2, error: { name: 'Error', code: 'cancelled', message: 'cancelled' } }];
    assert.ok(compare(cancelled, [entry(1, 2), entry(2, 3), snapshot(requestOf(THINGS), null)], 'entry').wire, `${name}: a cancel before the hand-over`);
  }
  // A view's own offer is numbered when its synchronous call returns, so an entry inside it saw offer 0 and the line next written
  // is that offer's, then the lines it held. Any other next line is refused, not guessed.
  const a = read(1, THINGS);
  const gate = { ev: 'gate', gate: 'pin', op: `GET ${THINGS}`, verdict: 'pass' };
  const viewed = [a.offer, gate, a.send({ node: true }), a.answer(), a.settle];
  const one = (at) => [{ ev: 'port-entry', port: 1, attempt: 1, o: 0, at, held: 1 }, snapshot('GET /api/data/v9.0/things')];
  const run = (e, ev) => compareRoutes('synthetic', recording([a.offer, gate, a.send(), a.answer(), a.settle]), recording(e), { engineEvidence: ev, boundary: 'entry' }).differences;
  assert.deepEqual(run(viewed, one(1)), {});
  assert.throws(() => run([gate, a.offer, a.send({ node: true }), a.answer(), a.settle], one(1)), /a port entry inside a held view call of no offer/);
});
// THE LIKE BOUNDARY on both real adapters. Today's client (lib/sdk-http-client.js over host/node-transport.js nodeTransport) and
// the engine's (engine/transport/run-transport.js over the write root's evidenced port), each over a controlled peer whose
// sockets stay pending until the test releases them: two overlapping reads, each with its own answer, the second socket released
// first. Each route's synchronous port entry and return, Node's request, the first write or end on the socket, the peer's answer
// and the caller's settle are logged by synchronous wrappers only (no turn is added), and the two routes' orders must be one.
async function likeBoundaryOrder(route, urls) {
  const { createAzHttpClient } = require('../lib/sdk-http-client.js');
  const { nodeTransport, evidencedEngineHttp, NODE_SOCKET_READING, LOCAL_MAX_BYTES } = require('../host/node-transport.js');
  const { createNodeUrl } = require('../host/node/url.js');
  const { createRunTransport } = require('../../engine/transport/run-transport.js');
  const { createCancelController } = require('../../engine/ports/cancel.js');
  const { dataverseOrigin } = require('../../engine/contract/dataverse-origin.js');
  const { createGateRun } = require('../../engine/gates/gate-run.js');
  const { READ_SESSION_SETTINGS } = require('../../engine/transport/read-policy.js');
  const https = require('node:https');
  const original = https.request;
  const log = [];
  const release = [];
  let entries = 0;
  let requests = 0;
  const inner = createNodeRequest({
    origin: ORIGIN,
    serve: async (req) => { log.push(`answer:${req.k}`); return { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: [{ k: req.k }] }) }; },
    refuse: () => { throw new Error('route parity: refused'); },
    interrupted: () => {},
  });
  https.request = (target, options, callback) => {
    const k = ++requests;
    log.push(`request:${k}`);
    const req = inner(target, { ...options, k }, callback);
    const emit = req.emit.bind(req);
    const held = [];
    let pending = true;
    req.emit = (event, ...args) => {
      if (event === 'socket' && pending) { held.push(args); return true; }
      return emit(event, ...args);
    };
    release[k] = () => { pending = false; for (const args of held.splice(0)) emit('socket', ...args); };
    let first = true;
    for (const name of ['write', 'end']) {
      const fn = req[name];
      req[name] = (...args) => { if (first) { first = false; log.push(`${name}:${k}`); } return fn(...args); };
    }
    return req;
  };
  const entered = (fn) => (...args) => {
    const n = ++entries;
    log.push(`entry:${n}`);
    try { return fn(...args); } finally { log.push(`return:${n}`); }
  };
  const settled = (label, p) => p.then((v) => { log.push(`settle:${label}:${JSON.stringify(v && (v.value || v.body || v))}`); });
  const run = async (get, close = async () => {}) => {
    try {
      const calls = [settled('a', get(urls[0])), settled('b', get(urls[1]))];
      for (let i = 0; i < 8; i += 1) await turn();
      log.push('release:2');
      release[2]();
      for (let i = 0; i < 8; i += 1) await turn();
      log.push('release:1');
      release[1]();
      await Promise.all(calls);
    } finally { await close(); }
  };
  try {
    const now = () => Date.UTC(2031, 4, 6);
    if (route === 'today') {
      const client = createAzHttpClient(ORIGIN, { getToken: () => 'token', request: entered(nodeTransport(ORIGIN).request), now, random: () => 0.5, sleep: async () => {} });
      await run((u) => client.get(u));
    } else {
      const { port } = evidencedEngineHttp(ORIGIN, { identity: () => null, read: () => ({ token: null }) });
      const transport = createRunTransport({
        http: Object.freeze({ ...port, send: entered(port.send) }), clock: { now, sleep: async () => {} }, entropy: { bytes: (n) => new Uint8Array(n) }, url: createNodeUrl(),
        cancel: createCancelController().signal, getToken: () => 'token', dataverseOrigin, target: ORIGIN,
        makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: now() + 600_000,
        maxResponseBytes: LOCAL_MAX_BYTES, reading: NODE_SOCKET_READING, warn: () => {},
      });
      const gateRun = createGateRun({ issue: transport.claimGateIssuer() });
      const session = transport.openSession({ admitSend: () => {}, report: () => {}, gate: gateRun.connection('dataverse') }, READ_SESSION_SETTINGS['app.read'].local);
      const views = gateRun.views({ clients: { dataverse: session.client } });
      await run((u) => views.dataverse.get(u), () => session.close());
    }
  } finally { https.request = original; }
  return log;
}

test('at like boundaries both real adapters enter, hand over, answer and settle two overlapping reads in one order', async () => {
  for (const [name, urls] of [['two targets', [`${THINGS}?$select=a`, `${THINGS}?$select=b`]], ['identical targets', [THINGS, THINGS]]]) {
    const today = await likeBoundaryOrder('today', urls);
    const engine = await likeBoundaryOrder('engine', urls);
    // Each entry makes Node's request in its own synchronous call; nothing is written before its socket; each answer is its own.
    assert.deepEqual(today, ['entry:1', 'request:1', 'return:1', 'entry:2', 'request:2', 'return:2', 'release:2', 'end:2', 'answer:2', 'settle:b:{"value":[{"k":2}]}', 'release:1', 'end:1', 'answer:1', 'settle:a:{"value":[{"k":1}]}'], name);
    assert.deepEqual(engine, today, name);
  }
});
// THE TRANSPORT CONSTRUCTIONS of the six inventory fixtures (allow-list `inventory-sdk-transport`, `compat-origin-transport`): today
// one throwaway Dataverse client at the inventory SDK, the engine one client per compat origin at that origin's first GET.
const BAP = 'https://api.bap.microsoft.com';
const RUNTIME = 'https://unitedstates.api.powerapps.com';
const SOCKET = { agents: { type: 'Object' }, cancel: { type: 'Object' } };
const made = (environment, overrides = {}) => ({ ev: 'transport', environment, overrides });
const read = (url, call) => [
  { ev: 'send', op: `GET ${url}`, call, attempt: 1, method: 'GET', url, headers: [['Accept', 'string', 'application/json']], body: null },
  { ev: 'answer', op: `GET ${url}`, call, attempt: 1, status: 200, headers: [], _text: '{}' },
];
const ENV_ROW = `${BAP}/providers/Microsoft.BusinessAppPlatform/environments/11111111-1111-4111-8111-111111111111?api-version=2021-04-01`;
const CONNECTIONS = `${RUNTIME}/providers/Microsoft.PowerApps/connections?api-version=2016-11-01`;
const ORG_READ = `${ORG}/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType'Default'`;

test('each route\'s transport constructions are allowed only as the one throwaway today and one client per compat origin at its first GET', () => {
  const parity = (today, engine, scenario = 'configuration-create-401') => classifyRoutes(scenario, compareRoutes(scenario, recording(today), recording(engine)), ALLOW);
  const today = (extra = []) => [made(ORG), ...read(THINGS, 1), made(ORG), ...read(ORG_READ, 2), ...read(ENV_ROW, 3), ...read(CONNECTIONS, 4), ...extra];
  const engine = (extra = []) => [made(ORG), ...read(THINGS, 1), ...read(ORG_READ, 2), made(BAP, SOCKET), ...read(ENV_ROW, 3), made(RUNTIME, SOCKET), ...read(CONNECTIONS, 4), ...extra];
  const allowed = (r) => { assert.ok(clean(r), JSON.stringify(r.left)); assert.deepEqual(r.absorbed, { 'inventory-sdk-transport': 1, 'compat-origin-transport': 2 }); };
  const kept = (r, what) => assert.ok(r.left.process || r.over.length, `${what}: ${JSON.stringify(r.absorbed)}`);
  allowed(parity(today(), engine()));
  // A repeated GET of a verified origin reuses its client: still one construction, the GET itself compared.
  allowed(parity(today(read(ENV_ROW, 5)), engine(read(ENV_ROW, 5))));
  kept(parity(today(read(ENV_ROW, 5)), engine([made(BAP, SOCKET), ...read(ENV_ROW, 5)])), 'a second, per-retry client');
  kept(parity(today(), [made(ORG), ...read(THINGS, 1), made(BAP, SOCKET), ...read(ORG_READ, 2), ...read(ENV_ROW, 3), made(RUNTIME, SOCKET), ...read(CONNECTIONS, 4)]), 'an eager client');
  kept(parity(today(), [made(ORG), ...read(THINGS, 1), ...read(ORG_READ, 2), made(RUNTIME, SOCKET), ...read(ENV_ROW, 3), made(BAP, SOCKET), ...read(CONNECTIONS, 4)]), 'clients for the wrong origins');
  kept(parity(today(), [made(ORG), ...read(THINGS, 1), made(ORG, SOCKET), ...read(ORG_READ, 2), made(BAP, SOCKET), ...read(ENV_ROW, 3), made(RUNTIME, SOCKET), ...read(CONNECTIONS, 4)]), 'a client for a non-compat origin');
  kept(parity(today(), [made(ORG), ...read(THINGS, 1), ...read(ORG_READ, 2), made(BAP), ...read(ENV_ROW, 3), made(RUNTIME, SOCKET), ...read(CONNECTIONS, 4)]), 'a client on another socket');
  kept(parity(today(), engine([made(RUNTIME, SOCKET)])), 'a client no GET uses');
  kept(parity([made(ORG), ...read(THINGS, 1), made(ORG), ...read(ORG_READ, 2), ...read(ENV_ROW, 3), ...read(ENV_ROW, 4)],
    [made(ORG), ...read(THINGS, 1), ...read(ORG_READ, 2), ...read(ENV_ROW, 3), made(BAP, SOCKET), ...read(ENV_ROW, 4)]), 'a client made after a send to its origin');
  kept(parity([made(ORG), ...read(THINGS, 1), made(ORG), ...read(ORG_READ, 2), ...read(ENV_ROW, 3)],
    [made(ORG), ...read(THINGS, 1), ...read(ORG_READ, 2), made(BAP, SOCKET), made(BAP, SOCKET), ...read(ENV_ROW, 3)]), 'two clients for one origin, within the bound');
  kept(parity(today(), engine().slice(1)), 'today\'s own first client');
  kept(parity([made(ORG), ...read(THINGS, 1), ...read(ENV_ROW, 3), made(ORG), ...read(ORG_READ, 2), ...read(CONNECTIONS, 4)],
    [made(ORG), ...read(THINGS, 1), made(BAP, SOCKET), ...read(ENV_ROW, 3), ...read(ORG_READ, 2), made(RUNTIME, SOCKET), ...read(CONNECTIONS, 4)]), 'a throwaway after a compat send');
  kept(parity([made(ORG), ...read(THINGS, 1), made(ORG), made(ORG), ...read(ORG_READ, 2), ...read(ENV_ROW, 3), ...read(CONNECTIONS, 4)], engine()), 'a second throwaway, over its bound');
  kept(parity(today(), engine(), 'configuration-version-update'), 'a scenario the entries do not name');
  assert.ok(!clean(parity(today(), [made(ORG), ...read(THINGS, 1), ...read(ORG_READ, 2), made(BAP, SOCKET), ...read(ENV_ROW, 3), made(RUNTIME, SOCKET)])), 'a missing GET');
});

// A real-adapter control: the engine's compat parts (host/build-write-parts.js) over a loopback TLS peer reached only through an
// injected agent, Node's default agent made to fail, and every nodeTransport construction counted where the parts module takes it
// (it binds the export when it loads, so it is loaded afresh with the counter in place and the cached module put back).
test('the engine makes one compat client per origin, on the invocation\'s own agent and cancel, at that origin\'s first GET', async (t) => {
  const https = require('node:https');
  const auth = require('../lib/dataverse-auth.js');
  const nt = require('../host/node-transport.js');
  const { loopbackAgent } = require('./helpers/write-root-probe.js');
  const { createBuildWriteRoot } = require('../../engine/gates/write-root.js');
  const { makeThrottleBudget } = require('../../engine/transport/throttle-budget.js');
  const { createNodeCancel } = require('../host/node/cancel.js');
  const PARTS = require.resolve('../host/build-write-parts.js');
  const built = [];
  const real = nt.nodeTransport;
  const cached = require.cache[PARTS];
  nt.nodeTransport = (origin, overrides) => { built.push({ origin, overrides }); return real(origin, overrides); };
  delete require.cache[PARTS];
  let writeRootOver;
  try { ({ writeRootOver } = require(PARTS)); } finally {
    nt.nodeTransport = real;
    if (cached) require.cache[PARTS] = cached; else delete require.cache[PARTS];
  }
  const certificate = makeTestCertificate();
  const seen = [];
  const held = [];
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    req.resume();
    req.on('end', () => {
      seen.push({ url: `https://${req.headers.host}${req.url}`, authorization: req.headers.authorization });
      if (req.url.includes('hold')) { held.push(res); return; }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '2' });
      res.end('{}');
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const injected = loopbackAgent(server.address().port, certificate);
  const failing = new https.Agent();
  let defaulted = 0;
  failing.createConnection = () => { defaulted += 1; throw new Error('the default agent was used'); };
  const globalAgent = https.globalAgent;
  https.globalAgent = failing;
  const agents = [];
  const request = https.request;
  https.request = function counted(...args) {
    const options = args.find((a) => a !== null && typeof a === 'object' && !(a instanceof URL)) || {};
    agents.push(options.agent === injected ? 'injected' : options.agent === undefined ? 'default' : 'other');
    return Reflect.apply(request, this, args);
  };
  const tokens = { getPowerAppsToken: auth.getPowerAppsToken, getPowerAppsTokenAsync: auth.getPowerAppsTokenAsync, getAuthToken: auth.getAuthToken };
  const reads = [];
  // The compat client reads its credential with the asynchronous helper; a synchronous read would be recorded as its own kind.
  auth.getPowerAppsTokenAsync = async () => { reads.push('powerapps'); return 'compat-token'; };
  auth.getPowerAppsToken = () => { reads.push('powerapps-sync'); return 'compat-token'; };
  auth.getAuthToken = () => { reads.push('dataverse'); return null; };
  const control = createNodeCancel();
  const b = createBuildWriteRoot(writeRootOver({ agents: { https: injected }, cancel: control.signal })({
    env: ORG, throttle: makeThrottleBudget(), roles: { commandState: false, translationExport: false, connectivity: true }, workspaceDir: tempDir(t, 'compat-clients'),
  }));
  const outcome = (p) => Promise.resolve(p).then(() => 'sent', (e) => (e && e.code) || (e && e.message) || String(e));
  try {
    // The failing default is distinguishable: a client on it reaches for that agent, fails there and never reaches the peer.
    assert.ok((await real(BAP, {}).request({ method: 'GET', url: ENV_ROW, headers: {} })).error, 'a GET on the default agent fails');
    assert.deepEqual([defaulted, seen.length], [1, 0]);
    agents.length = 0;
    b.workflow.mode('off');
    const compat = b.root.connect('compat');
    assert.deepEqual(built, [], 'nothing is constructed before a GET');
    assert.equal(await outcome(compat.get(ENV_ROW)), 'sent');
    assert.deepEqual(built.map((x) => x.origin), [BAP], 'the first GET of an origin constructs its client');
    assert.equal(await outcome(compat.get(ENV_ROW)), 'sent');
    assert.deepEqual(built.map((x) => x.origin), [BAP], 'a repeated GET of the origin reuses its client');
    assert.equal(await outcome(compat.get(CONNECTIONS)), 'sent');
    assert.deepEqual(built.map((x) => x.origin), [BAP, RUNTIME], 'one client for each origin read');
    for (const x of built) {
      assert.equal(x.overrides.agents.https, injected, `${x.origin}: the invocation's own agent`);
      assert.equal(x.overrides.cancel, control.signal, `${x.origin}: the invocation's own cancel`);
    }
    assert.deepEqual(seen.map((s) => s.url), [ENV_ROW, ENV_ROW, CONNECTIONS], 'every GET reaches the peer, counted');
    assert.ok(seen.every((s) => s.authorization === 'Bearer compat-token'), 'each signed with the Power Apps credential');
    assert.deepEqual(reads, ['powerapps', 'powerapps', 'powerapps'], 'never the Dataverse credential');
    assert.deepEqual(agents, ['injected', 'injected', 'injected'], 'every GET on the injected agent');
    assert.equal(defaulted, 1, 'none on the default one');
    // A held GET ends when the invocation is cancelled; no client is made for it.
    const answered = outcome(compat.get(`${CONNECTIONS}&hold=1`));
    for (let waited = 0; held.length === 0 && waited < 5000; waited += 10) await new Promise((r) => setTimeout(r, 10));
    assert.equal(held.length, 1);
    control.cancel();
    const settled = await Promise.race([answered, new Promise((r) => setTimeout(r, 3000, 'still waiting').unref())]);
    assert.ok(!['sent', 'still waiting'].includes(settled), `the cancel reaches the held GET: ${settled}`);
    assert.deepEqual(built.map((x) => x.origin), [BAP, RUNTIME]);
  } finally {
    https.request = request;
    https.globalAgent = globalAgent;
    Object.assign(auth, tokens);
    injected.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
    await b.root.end();
  }
});
// THE CLEAN END (compareRoutes `endRelease`): the engine's private release before the terminal close block, today's after it.
test('the clean-end rule moves only the run\'s own release across the terminal close block, and nothing else', () => {
  const WS = '<run>/app/.maker-workspace';
  const mk = (op, p, extra = {}) => ({ ev: 'mark', op, path: p, ...extra });
  const TMP = `${WS}/.build-status.json.<pid>.f70877e4.tmp`;
  const runEnd = (status = 'complete') => mk('appendFileSync', `${WS}/build-log.jsonl`, { data: textOf(`{"ts":"2025-01-01T00:00:00.000Z","event":"run-end","status":"${status}"}\n`) });
  const statusWrite = [mk('openSync', TMP, { flags: 'wx' }), mk('writeFileSync', TMP, { data: textOf('{"state":"done"}') }), mk('closeSync', TMP), mk('renameSync', `${WS}/build-status.json`, { from: TMP })];
  const close = (status) => [runEnd(status), ...statusWrite];
  const snapshot = [mk('mkdirSync', WS, { created: false }), mk('writeFileSync', `${WS}/apply-snapshot.lock`, { data: textOf('{"pid":<pid>}') }), mk('rmSync', `${WS}/apply-snapshot.lock`, { recursive: false })];
  const release = (dir = 'model-app-') => mk('rmSync', `<private-temp>/${dir}<pid>-<tempdir-1>`, { recursive: true });
  const done = { ev: 'stderr', text: '\n✓ build complete\n' };
  const tail = mk('renameSync', `${WS}/last-applied.json`, { from: `${WS}/last-applied.json.tmp` });
  const today = [done, ...close(), ...snapshot, release(), tail];
  const engine = [done, release(), ...close(), ...snapshot, tail];
  const cmp = (t, e, endRelease = true) => compareRoutes('synthetic', recording(t), recording(e), { endRelease });
  const held = (t, e, what) => { const c = cmp(t, e); assert.ok(c.inversions.count > 0 || Object.keys(c.differences).length > 0, what); return c; };
  // Positive: the release alone changes sides of the block and of the snapshot bookkeeping today's route did before it.
  const ok = cmp(today, engine);
  assert.deepEqual([ok.inversions.count, Object.keys(ok.differences)], [0, []]);
  assert.equal(ok.inversions.endRelease.release.crossed.length, 8, 'the five lines of the close and the three of the snapshot lock');
  assert.equal(cmp(today, engine, false).inversions.count, 8, 'not without the rule');
  // With no snapshot bookkeeping between them, only the close is crossed; with the release where today has it, nothing moves.
  assert.equal(cmp([done, ...close(), release(), tail], [done, release(), ...close(), tail]).inversions.count, 0);
  assert.equal(cmp(today, today).inversions.count, 0);
  // Near misses: each stays an inversion or a difference.
  held(today, [release(), done, ...close(), ...snapshot, tail], 'a release that also overtakes the line before the close');
  held(today, [done, ...close().slice(0, 1), release(), ...close().slice(1), ...snapshot, tail], 'a release between the run-end and the status write');
  held(today, [done, release(), ...statusWrite, runEnd(), ...snapshot, tail], 'a status write before the run-end');
  held(today, [done, release(), ...snapshot, ...close(), tail], 'snapshot bookkeeping overtaking the close');
  held(today, [done, ...close(), ...snapshot, tail], 'an omitted release');
  held(today, [done, release(), release(), ...close(), ...snapshot, tail], 'a second release');
  held([done, ...close(), release(), tail, release()], [done, release(), ...close(), tail, release()], 'a second release on both routes');
  held([done, runEnd(), ...snapshot, release(), tail], [done, release(), runEnd(), ...snapshot, tail], 'a run-end with no status write after it');
  held([done, ...close(), ...snapshot, release('genpage-'), tail], [done, release('genpage-'), ...close(), ...snapshot, tail], 'another directory\'s release');
  held([...close(), done, release(), tail], [release(), ...close(), done, tail], 'a release across a line of output');
  held([done, ...close(), ...read(THINGS, 1), release(), tail], [done, release(), ...close(), ...read(THINGS, 1), tail], 'a release across a send');
  held([done, ...close(), release(), tail], [done, release(), ...close('halt'), tail], 'another terminal payload');
  held([done, release(), tail], [done, release(), ...close(), tail], 'a close today\'s route did not make');
  held([done, ...close(), release(), tail], [done, release(), tail], 'no close where today\'s route made one');
  held([done, ...close(), ...close(), release(), tail], [done, release(), ...close(), ...close(), tail], 'a second close');
  // The membership: the rule is on only for a scenario the frozen list names, and there it must hold with the frozen count.
  const { endReleaseOn, endReleaseHeld, MATRIX: SIZES, scenarioNames: namesOf } = require('./record-route-parity.js');
  const MEMBERS = require('./fixtures/route-parity/end-release.js');
  assert.ok(Object.isFrozen(MEMBERS));
  const all = ['build', 'data', 'verify', 'plan'].flatMap((op) => namesOf(op));
  assert.equal(all.length, Object.values(SIZES).reduce((a, b) => a + b, 0));
  assert.deepEqual(Object.keys(MEMBERS).filter((n) => !all.includes(n)), [], 'a member that is no scenario');
  assert.ok(Object.values(MEMBERS).every((n) => n === 5 || n === 8), 'a frozen count other than the close alone or the close and the snapshot lock');
  const through = (scenario, t, e, membership) => {
    const c = compareRoutes(scenario, recording(t), recording(e), { endRelease: endReleaseOn(scenario, membership) });
    return { inversions: c.inversions.count, held: endReleaseHeld(scenario, c, membership) };
  };
  const frozen = Object.freeze({ member: 8, 'member-five': 5 });
  assert.deepEqual(through('member', today, engine, frozen), { inversions: 0, held: null }, 'a member whose release crosses its frozen eight');
  assert.equal(through('outsider', today, engine, frozen).inversions, 8, 'a scenario the list does not name keeps its inversions');
  assert.match(through('member-five', today, engine, frozen).held.why, /crossed 8 lines, not the frozen 5/, 'a member crossing more than frozen');
  assert.match(through('member', today, today, frozen).held.why, /release does not stand/, 'a member whose release did not move');
  assert.equal(through('outsider', today, today, frozen).held, null, 'an outsider is held to nothing');
});
// THE CERTIFICATION READ (compareRoutes `certification`): in a cold changed-only build the engine reads the new app's id in
// the root's end, before its private release and the terminal close; today's route reads it after the close and the snapshot lock.
test('the certification read moves only its bodyless read and the release across the close, the lock cycle and the baseline write, and nothing else', () => {
  const WS = '<run>/app/.maker-workspace';
  const mk = (op, p, extra = {}) => ({ ev: 'mark', op, path: p, ...extra });
  const TMP = `${WS}/.build-status.json.<pid>.f70877e4.tmp`;
  const close = (status = 'complete') => [mk('appendFileSync', `${WS}/build-log.jsonl`, { data: textOf(`{"ts":"2025-01-01T00:00:00.000Z","event":"run-end","status":"${status}"}\n`) }),
    mk('openSync', TMP, { flags: 'wx' }), mk('writeFileSync', TMP, { data: textOf('{"state":"done"}') }), mk('closeSync', TMP), mk('renameSync', `${WS}/build-status.json`, { from: TMP })];
  const LOCK = `${WS}/apply-snapshot.lock`;
  const lock = [mk('mkdirSync', WS, { created: false }), mk('writeFileSync', LOCK, { data: textOf('{"pid":<pid>}') }), mk('rmSync', LOCK, { recursive: false })];
  const STAGE = `${WS}/apply-snapshot.json.<pid>.staged.tmp`;
  const cas = (eligible = 'ELIGIBLE', extra = []) => [mk('mkdirSync', WS, { created: false }), mk('writeFileSync', LOCK, { data: textOf('{"pid":<pid>}') }), mk('mkdirSync', WS, { created: false }),
    mk('openSync', STAGE, { flags: 'wx' }), mk('writeFileSync', STAGE, { data: textOf('{"eligible":true}') }), mk('fsyncSync', STAGE), mk('closeSync', STAGE),
    mk('renameSync', `${WS}/apply-snapshot.json`, { from: STAGE }), ...extra, mk('rmSync', LOCK, { recursive: false }), { ev: 'stderr', text: `✓ changed-only: baseline snapshot ${eligible}\n` }];
  const release = mk('rmSync', '<private-temp>/model-app-<pid>-<tempdir-1>', { recursive: true });
  const tail = mk('renameSync', `${WS}/last-applied.json`, { from: `${WS}/last-applied.json.tmp` });
  const done = { ev: 'stderr', text: '\n✓ build complete\n' };
  const ENTITY = `${ORG}/api/data/v9.0/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName`;
  const APPS = `${ORG}/api/data/v9.0/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20'contoso_oraclebuild'&$top=1`;
  // One lookup: its offer, its own bodyless GET (the wire percent-encodes the quotes), the answer and the settle.
  const lookup = (o, url, text = '{"value":[{"appmoduleid":"a1"}]}', { body = null } = {}) => {
    const sent = url.replace(/'/g, '%27');
    const op = `GET ${sent}`;
    return [{ ev: 'offer', o, call: 'get', url, headers: [], body },
      { ev: 'send', op, call: o, attempt: 1, method: 'GET', url: sent, headers: [['Accept', 'string', 'application/json']], body: null, offer: o },
      { ev: 'answer', op, call: o, attempt: 1, status: 200, headers: [], _text: text },
      { ev: 'settle', o, value: { status: 200, sha256: digestOfText(text).sha256 } }];
  };
  // The certification read: the app by its unique name. The set's name it is sent to was asked once, by the flow's first identity read.
  const identity = (o = 3, extra = {}) => lookup(o, APPS, extra.text, extra);
  // The flow's first identity read, before the build, is the same on both routes: the app module's set name, then the app.
  const start = [...lookup(1, ENTITY, '{"EntitySetName":"appmodules"}'), ...lookup(2, APPS, '{"value":[]}')];
  const today = [...start, done, ...close(), ...lock, ...identity(), ...cas(), release, tail];
  const engine = [...start, done, ...identity(), release, ...close(), ...lock, ...cas(), tail];
  const cmp = (t, e, certification = true) => compareRoutes('synthetic', recording(t), recording(e), { certification });
  const held = (t, e, what, why) => {
    const c = cmp(t, e);
    const cert = c.inversions.certification;
    assert.ok(c.inversions.count > 0 || Object.keys(c.differences).length > 0 || (cert && cert.why), what);
    if (why) assert.match((cert && cert.why) || '', why, what);
    return c;
  };
  // Positive: the identity block and the release change sides of the close, the lock cycle and the baseline write; nothing else.
  const ok = cmp(today, engine);
  assert.deepEqual([ok.inversions.count, Object.keys(ok.differences)], [0, []]);
  const cert = ok.inversions.certification;
  assert.equal(cert.moved.length, 5, 'the read\'s offer, send, answer and settle, then the release');
  assert.deepEqual([cert.crossedByIdentity.length, cert.crossedByRelease.length, cert.pairs], [8, 18, 50]);
  assert.ok(cmp(today, engine, false).inversions.count > 0, 'not without the rule');
  assert.equal(cmp(today, today).inversions.certification.why, 'the engine\'s identity read, release and close are not one run', 'today\'s order is not the engine\'s');
  // Today's redundant WhoAmI (the identity-read entry) may stand between the lock cycle and the identity read; the rule does not answer for it.
  const whoAmI = read(`${ORG}/api/data/v9.2/WhoAmI`, 9);
  assert.equal(cmp([...start, done, ...close(), ...lock, ...whoAmI, ...identity(), ...cas(), release, tail], engine).inversions.certification.why, undefined);
  // Near misses: each stays an inversion, a difference or a refused permutation.
  held(today, [...start, done, ...identity(), ...read(APPS.replace(/'/g, '%27'), 9), release, ...close(), ...lock, ...cas(), tail], 'an extra lookup');
  held(today, [...start, done, ...identity(), release, ...cas(), ...close(), ...lock, tail], 'the CAS before the close', /not one run/);
  held(today, [...start, done, ...identity(), release, ...close(), ...cas().slice(-1), ...lock, ...cas().slice(0, -1), tail], 'an early baseline line', /baseline line stands before its lock cycle ended|close not followed/);
  held(today, [...start, done, ...identity(), ...close(), release, ...lock, ...cas(), tail], 'a release elsewhere', /close not followed by the snapshot lock/);
  held([...start, done, ...close(), ...lock, ...identity(), ...cas('ELIGIBLE', read(THINGS, 9)), release, tail], [...start, done, ...identity(), release, ...close(), ...lock, ...cas('ELIGIBLE', read(THINGS, 9)), tail], 'a send in the baseline\'s write', /a send, an answer or a line of output/);
  const [appsOffer, ...appsRest] = identity();
  held(today, [...start, done, appsOffer, mk('writeFileSync', `${WS}/x.json`, { data: textOf('{}') }), ...appsRest, release, ...close(), ...lock, ...cas(), tail], 'a workspace write inside the identity read', /not sent as its own bodyless GET/);
  held(today, [...start, done, ...lookup(3, ENTITY, '{"EntitySetName":"appmodules"}'), ...identity(4), release, ...close(), ...lock, ...cas(), tail], 'the set name asked again before the read');
  held([...start, done, ...close(), ...lock, ...identity(3, { body: textOf('{}') }), ...cas(), release, tail], [...start, done, ...identity(3, { body: textOf('{}') }), release, ...close(), ...lock, ...cas(), tail], 'a body on a certification read', /with a body/);
  held(today, [...start, done, release, ...close(), ...lock, ...cas(), tail], 'no certification read on the engine');
  held(today, [...start, done, ...identity(3, { text: '{"value":[{"appmoduleid":"a0"}]}' }), release, ...close(), ...lock, ...cas(), tail], 'a stale id');
  held(today, [...engine, ...read(THINGS, 9)], 'a send after the end');
  assert.throws(() => compareRoutes('synthetic', recording(today), recording(engine), { certification: true, endRelease: true }), /two rules/);
  // The membership: only the scenario the frozen record names, and there only with its frozen steps.
  const { certificationOn, certificationHeld } = require('./record-route-parity.js');
  const FROZEN = require('./fixtures/route-parity/certification.js');
  assert.deepEqual(Object.keys(FROZEN), ['changed-only-cold']);
  assert.ok(Object.isFrozen(FROZEN) && Object.values(FROZEN['changed-only-cold']).every((v) => typeof v === 'number' || Object.isFrozen(v)));
  assert.equal(FROZEN['changed-only-cold'].pairs, 50);
  assert.equal(Object.hasOwn(require('./fixtures/route-parity/end-release.js'), 'changed-only-cold'), false, 'not counted again under the clean end');
  const membership = Object.freeze({ member: { moved: cert.moved, crossedByIdentity: cert.crossedByIdentity, crossedByRelease: cert.crossedByRelease, pairs: cert.pairs }, stale: { ...cert, pairs: 49 } });
  const through = (scenario, t, e) => {
    const c = compareRoutes(scenario, recording(t), recording(e), { certification: certificationOn(scenario, membership) });
    return { inversions: c.inversions.count, held: certificationHeld(scenario, c, membership) };
  };
  assert.deepEqual(through('member', today, engine), { inversions: 0, held: null });
  assert.ok(through('outsider', today, engine).inversions > 0, 'a scenario the record does not name keeps its inversions');
  assert.match(through('stale', today, engine).held.why, /pairs is not the frozen one/);
  assert.match(through('member', today, today).held.why, /not one run/);
});
// The flow's side of the certification read (lib/changed-only-flow.js, the engine route's Before): one read, inside the build's end, only
// for an app with no id on the generation this run still holds; nothing blessed before it answers, and never once the generation moved.
test('the engine reads the new app\'s id once inside the build\'s end, blesses nothing before that read answers or after the generation moved, and a cut there reopens as today\'s', { timeout: 120000 }, async (t) => {
  const os = require('node:os');
  const { spawn } = require('node:child_process');
  const FLOW = path.join(__dirname, '..', 'lib', 'changed-only-flow.js');
  const flow = require(FLOW);
  const store = require('../lib/apply-snapshot-store.js');
  const root = tempDir(t, 'parity-certify');
  const spec = () => ({
    solution: { uniqueName: 'S', publisherPrefix: 'new' }, app: { name: 'App', icon: 'i1' },
    appShell: { areas: [{ label: 'M', groups: [{ subAreas: [{ page: 'overview' }] }] }] },
    entities: [{ schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    views: [], charts: [], forms: [], commands: [], dashboards: [], webResources: [],
    pages: [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'overview.tsx' } }], ai: {}, sampleData: {},
  });
  const COLD = Object.freeze({ orgId: 'org-1', envUrl: 'https://e', appUniqueName: 'new_app', appId: null });
  const MADE = Object.freeze({ ...COLD, appId: 'app-9' });
  const LEASE = Object.freeze({ lease: 'end' });
  let n = 0;
  const fresh = () => { const dir = path.join(root, `ws-${n += 1}`); fs.mkdirSync(dir); return dir; };
  // A build that ends as the real one does on each route: the engine's runs its Before in the end's lease when its verify passed
  // (build-model-app.js, the root's complete), today's has none. `during` runs inside the end, `after` once the Before returned.
  const build = ({ verify = true, during = () => {}, after = () => {} } = {}) => async (s, o, buildDeps) => {
    during(o.workspaceDir);
    if (verify && buildDeps.before) await buildDeps.before(LEASE);
    after(o.workspaceDir);
    return { ok: true, dryRun: false, created: { app: 'app-9', pages: { overview: 'page-1' } }, verify: { ok: verify } };
  };
  const run = (dir, engineRoute, reads, buildModelApp = build()) => {
    const calls = [];
    const deps = { log: () => {}, buildDeps: {}, buildModelApp, readContent: () => 'v1', resolveLiveIdentity: async (lease) => { calls.push(lease === LEASE ? 'end' : lease === undefined ? 'flow' : 'other'); return reads.shift()(); } };
    return { calls, done: flow.runChangedOnlyApply({ spec: spec(), opts: { workspaceDir: dir, apply: true }, deps, engineRoute }) };
  };
  const kept = (dir) => { const s = store.readSnapshot(dir); if (!s) return null; const { generation, ...rest } = s; return rest; };
  // Positive: the engine's read paused inside the end — nothing certified yet — then released; today's after its build. Same baseline.
  let release;
  const paused = fresh();
  const engine = run(paused, true, [() => COLD, () => new Promise((resolve) => { release = resolve; })]);
  let settled = false;
  engine.done.then(() => { settled = true; }, () => { settled = true; });
  while (!release) await turn();
  for (let k = 0; k < 5; k += 1) await turn();
  assert.equal(settled, false, 'no result before the read answers');
  assert.deepEqual([engine.calls, kept(paused).eligible, kept(paused).appId || null], [['flow', 'end'], false, null], 'only the claim\'s placeholder while the read is out');
  release(MADE);
  assert.equal((await engine.done).ok, true);
  const plain = fresh();
  const todayRun = run(plain, false, [() => COLD, () => MADE]);
  assert.equal((await todayRun.done).ok, true);
  assert.deepEqual(todayRun.calls, ['flow', 'flow']);
  assert.deepEqual([kept(paused).eligible, kept(paused).appId], [true, 'app-9']);
  assert.deepEqual(kept(paused), kept(plain), 'the persisted identity and bytes, but for the generation');
  // A known id, a generation moved before the end, or a failed verify: no certification read, and no read after the build either.
  const known = run(fresh(), true, [() => ({ ...COLD, appId: 'app-1' })]);
  assert.equal((await known.done).ok, true);
  assert.deepEqual(known.calls, ['flow']);
  const movedFirst = fresh();
  const moving = run(movedFirst, true, [() => COLD], build({ during: (d) => store.invalidateSnapshot(d, { expectedGeneration: store.readSnapshot(d).generation }) }));
  assert.equal((await moving.done).ok, false, 'the run that was overlapped fails');
  assert.deepEqual([moving.calls, kept(movedFirst).eligible], [['flow'], false]);
  for (const route of [true, false]) {
    const failed = fresh();
    const r = run(failed, route, [() => COLD, () => MADE], build({ verify: false }));
    await r.done;
    assert.deepEqual([r.calls, kept(failed).eligible], [['flow'], false], 'a failed verify reads and blesses nothing');
  }
  // A generation moved after the read: the CAS fence still refuses, so the id read is never blessed on a stale generation.
  const movedLate = fresh();
  const late = run(movedLate, true, [() => COLD, () => MADE], build({ after: (d) => store.invalidateSnapshot(d, { expectedGeneration: store.readSnapshot(d).generation }) }));
  assert.equal((await late.done).ok, false);
  assert.deepEqual([late.calls, kept(movedLate).eligible], [['flow', 'end'], false]);
  // A read that throws escapes on both routes alike, blessing nothing; one the reader answers with no identity records the same baseline.
  const boom = Object.assign(new Error('read failed'), { code: 'E_READ' });
  const escapes = [];
  for (const route of [true, false]) {
    const dir = fresh();
    await assert.rejects(run(dir, route, [() => COLD, () => { throw boom; }]).done, /read failed/);
    escapes.push(kept(dir));
  }
  assert.deepEqual(escapes[0], escapes[1]);
  assert.notEqual(escapes[0] && escapes[0].eligible, true);
  const handled = [true, false].map((route) => { const dir = fresh(); return run(dir, route, [() => COLD, () => null]).done.then((r) => [r.ok, kept(dir)]); });
  const [e, d] = await Promise.all(handled);
  assert.deepEqual(e, d, 'a handled read the same on both routes');
  // A cut while the read is out (inside the end on the engine, after the build today): each route's child is killed there, its
  // workspace inspected as it was left, then reopened by a whole run that certifies; the two routes leave the same state both times.
  const cutAt = async (route) => {
    const dir = fresh();
    const own = fs.mkdtempSync(path.join(root, `tmp-${route}-`));
    const marker = path.join(own, 'reading');
    const source = `const flow = require(${JSON.stringify(FLOW)}); const fs = require('fs'); let k = 0;
      setInterval(() => {}, 1000);
      flow.runChangedOnlyApply({ spec: ${JSON.stringify(spec())}, opts: { workspaceDir: ${JSON.stringify(dir)}, apply: true }, engineRoute: ${route === 'engine'},
        deps: { log: () => {}, buildDeps: {}, readContent: () => 'v1',
          buildModelApp: async (s, o, b) => { if (b.before) await b.before({ lease: 'end' }); return { ok: true, dryRun: false, created: { app: 'app-9', pages: { overview: 'page-1' } }, verify: { ok: true } }; },
          resolveLiveIdentity: async () => { if ((k += 1) === 1) return ${JSON.stringify(COLD)}; fs.writeFileSync(${JSON.stringify(marker)}, 'x'); return new Promise(() => {}); } } });`;
    const child = spawn(process.execPath, ['-e', source], { env: { ...process.env, TEMP: own, TMP: own, TMPDIR: own }, stdio: 'ignore' });
    const gone = new Promise((resolve) => { child.on('exit', resolve); });
    for (let waited = 0; !fs.existsSync(marker); waited += 1) {
      assert.ok(waited < 600, 'the child reached the read');
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    }
    child.kill('SIGKILL');
    await gone;
    const cut = kept(dir);
    const reopened = run(dir, route === 'engine', [() => COLD, () => MADE]);
    const r = await reopened.done;
    return { cut, ok: r.ok, calls: reopened.calls, after: kept(dir) };
  };
  const [cutEngine, cutToday] = [await cutAt('engine'), await cutAt('today')];
  assert.deepEqual([cutEngine.cut.eligible, cutEngine.cut.appId || null], [false, null], 'the cut leaves only the placeholder');
  assert.deepEqual(cutEngine.cut, cutToday.cut, 'the same state at the cut');
  assert.deepEqual([cutEngine.ok, cutToday.ok], [true, true]);
  assert.deepEqual([cutEngine.calls, cutToday.calls], [['flow', 'end'], ['flow', 'flow']]);
  assert.deepEqual([cutEngine.after.eligible, cutEngine.after.appId], [true, 'app-9']);
  assert.deepEqual(cutEngine.after, cutToday.after, 'the same state once reopened');
});
// An opaque base-36 nonce is compared by the lifetime that owns it, each route's on its own: an atomic write's
// staging name (lib/apply-snapshot-store.js writeFileAtomic, lib/temp-workspace.js writeWhole) from its creation to its rename
// onto its own destination, and a lock's `rnd` (lib/apply-snapshot-store.js acquireLease) from its write to the removal of that
// same lock. Anything else about the nonce, or any other draw, stays exact.
test('a base-36 nonce is renamed only within its own atomic write or lock acquisition, and a wrong target, a crossed or reused nonce, a changed stamp, shape or order or a leaked staging file stays a difference', () => {
  const WS = '<run>/app/.maker-workspace';
  const MS = '1735689600000';
  const mk = (op, p, extra = {}) => ({ ev: 'mark', op, path: p, ...extra });
  const atomic = (dest, nonce, { to = dest, tmp = `${dest}.<pid>.${MS}.${nonce}.tmp` } = {}) => [
    mk('openSync', tmp, { flags: 'w' }), mk('writeFileSync', tmp, { data: textOf('{"a":1}') }), mk('fsyncSync', tmp), mk('closeSync', tmp), mk('renameSync', to, { from: tmp }),
  ];
  const whole = (file, nonce) => [mk('writeFileSync', `${file}.<pid>.${nonce}.tmp`, { data: textOf('{"v":1}') }), mk('renameSync', file, { from: `${file}.<pid>.${nonce}.tmp` })];
  const LOCK = `${WS}/apply-snapshot.lock`;
  const take = (nonce, { path = LOCK, stamp = `{"pid":<pid>,"at":${MS},` } = {}) => mk('writeFileSync', path, { data: textOf(`${stamp}"rnd":"${nonce}"}`) });
  const free = (path = LOCK) => mk('rmSync', path, { recursive: false });
  const STORE = `${WS}/managed-bindings.json`;
  const OWNER = '<private-temp>/model-app-<pid>-<tempdir-1>/.owner.json';
  const run = (n) => [take(n[0]), ...atomic(STORE, n[1]), free(), ...whole(OWNER, n[2])];
  const today = run(['5k3xholhbxm', 'pqdi4co4wr', '0dgiw189wpv']);
  const shifted = run(['347k4xgascx', 'bn8bve1ktf', 'v7ji4s59j49']);
  const cmp = (t, e) => compareRoutes('synthetic', recording(t), recording(e));
  const same = (t, e, what) => { const c = cmp(t, e); assert.deepEqual([c.inversions.count, Object.keys(c.differences)], [0, []], what); };
  const held = (t, e, what) => { const c = cmp(t, e); assert.ok(c.inversions.count > 0 || Object.keys(c.differences).length > 0, what); };
  // Positive: every suffix and `rnd` shifted; one extra lock cycle before them on the engine route is itself the only difference.
  same(today, shifted, 'shifted suffixes and rnd');
  const extra = cmp(today, [take('k2j3h4g5f6'), free(), ...shifted]);
  assert.deepEqual(extra.differences.marks.map((h) => [h.removed.length, h.added.length]), [[0, 2]], 'only the extra hold');
  // A lock left held at the end is the run's residue: its file, still its own nonce, compares the same.
  const residue = (n) => [take(n), { ev: 'file', path: LOCK, ...textOf(`{"pid":<pid>,"at":${MS},"rnd":"${n}"}`) }];
  same(residue('5k3xholhbxm'), residue('347k4xgascx'), 'a held lock and its residue');
  // Near misses.
  held(today, run(['347k4xgascx', 'bn8bve1ktf', 'v7ji4s59j49']).map((m) => (m.op === 'renameSync' && m.path === STORE ? { ...m, path: `${WS}/other.json` } : m)), 'a staging name renamed onto another target');
  held([...atomic(STORE, 'aaaaaaaaaa'), ...atomic(`${WS}/b.json`, 'bbbbbbbbbb')], [...atomic(STORE, 'cccccccccc', { tmp: `${WS}/b.json.<pid>.${MS}.dddddddddd.tmp` }), ...atomic(`${WS}/b.json`, 'eeeeeeeeee')], 'a crossed nonce');
  held([...atomic(STORE, 'aaaaaaaaaa'), ...atomic(STORE, 'bbbbbbbbbb')], [...atomic(STORE, 'cccccccccc'), ...atomic(STORE, 'cccccccccc')], 'a reused nonce');
  held(today, [take('347k4xgascx', { stamp: `{"pid":<pid>,"at":1735689600001,` }), ...shifted.slice(1)], 'a changed stamp');
  held([take('workspace-take'), free()], [take('347k4xgascx'), free()], 'a fixed rnd');
  held(today, [take('347K4XGASCX'), ...shifted.slice(1)], 'a nonce of another shape');
  held([take('5k3xholhbxm'), free()], [take('347k4xgascx'), take('bn8bve1ktf'), free()], 'a lock written again while held');
  held([take('5k3xholhbxm'), free(), ...atomic(STORE, 'pqdi4co4wr')], [take('347k4xgascx'), free(`${WS}/other.lock`), ...atomic(STORE, 'bn8bve1ktf')], 'a foreign lock released');
  held(today, [...atomic(STORE, 'bn8bve1ktf'), take('347k4xgascx'), free(), ...whole(OWNER, 'v7ji4s59j49')], 'a changed order');
  held([...atomic(STORE, 'aaaaaaaaaa')], [...atomic(STORE, 'cccccccccc').slice(0, 4)], 'a leaked staging file');
  held([...atomic(STORE, 'aaaaaaaaaa'), ...atomic(STORE, 'bbbbbbbbbb')], [...atomic(STORE, 'cccccccccc'), mk('openSync', `${WS}/x.<pid>.cccccccccc.tmp`, { flags: 'w' }), ...atomic(STORE, 'dddddddddd')], 'a nonce reused after its lifetime');
  held([...residue('5k3xholhbxm')], [take('347k4xgascx'), { ev: 'file', path: LOCK, ...textOf(`{"pid":<pid>,"at":${MS},"rnd":"zzzzzzzzzz"}`) }], 'a residue that is not the held nonce');
});
// Retry jitter is never a staging name or a tolerance. Each route's sidecar holds every draw by the retry that
// took it (op, call, attempt, k; the whole build's fn and n), the value drawn, and the wait it led to; the engine is given today's
// draw at its own source (route-parity-clock.js supply), and a draw no supplied one had the key of, or one not taken at the source,
// is flagged on its line. So equal waits prove the right draw was taken once by the right retry, and anything else differs.
test('a retry\'s jitter compares by the draw its own retry took and the exact wait and print it led to, and one ms, an omitted, swapped, duplicated, unsupplied or misplaced draw or a changed label stays a difference', () => {
  const PUBLISH = 'POST /api/data/v9.0/PublishXml';
  const READ = 'GET /api/data/v9.0/accounts';
  const draw = (op, call, u32, extra = {}) => ({ ev: 'draw', owner: 'http', op, call, attempt: 1, k: 1, u32, ...extra });
  const sleep = (op, call, ms) => ({ ev: 'sleep', owner: 'http', op, call, attempt: 1, ms });
  const slept = (op, call) => ({ ev: 'slept', owner: 'http', op, call, attempt: 1 });
  const http = (op, call, u32, ms) => [draw(op, call, u32), sleep(op, call, ms), slept(op, call)];
  const build = (value, ms) => [{ ev: 'draw', owner: 'build', fn: 'backoffMs', n: 1, value }, { ev: 'sleep', owner: 'build', ms }];
  const evidence = [...http(PUBLISH, 5, 1231318264, 1071), ...http(READ, 7, 0x80808080, 1125), ...build(0.25, 3750)];
  const said = (ms) => [{ ev: 'stderr', text: `Build failed; retrying in ${ms}ms\n` }];
  const cmp = (e, { t = said(3750), en = said(3750) } = {}) => compareRoutes('synthetic', recording(t), recording(en), { todayEvidence: evidence, engineEvidence: e });
  const same = (e, what, o) => { const c = cmp(e, o); assert.deepEqual(Object.keys(c.differences), [], what); };
  const held = (e, what, o, channel = 'waits') => assert.ok(Object.keys(cmp(e, o).differences).includes(channel), what);
  same(evidence.map((x) => ({ ...x })), 'the same draws, waits and print');
  const at = (i, change) => evidence.map((x, j) => (j === i ? change(x) : x));
  held(at(1, (x) => ({ ...x, ms: x.ms + 1 })), 'one ms more');
  held(at(1, (x) => ({ ...x, ms: x.ms - 1 })), 'one ms less');
  held(at(7, (x) => ({ ...x, ms: 3751 })), 'one ms more on the whole build');
  held(evidence.filter((_, j) => j !== 0), 'an omitted draw');
  held([...http(READ, 7, 0x80808080, 1125), ...http(PUBLISH, 5, 1231318264, 1071), ...build(0.25, 3750)], 'two retries\' draws swapped');
  held([...http(PUBLISH, 5, 0x80808080, 1071), ...http(READ, 7, 1231318264, 1125), ...build(0.25, 3750)], 'two draws given to each other\'s retry');
  held([evidence[0], draw(PUBLISH, 5, 1231318264, { k: 2 }), ...evidence.slice(1)], 'a draw taken twice by one retry');
  held(at(0, (x) => ({ ...x, unsupplied: true })), 'a draw no supplied one had the key of');
  held(at(0, (x) => ({ ...x, notAtSource: true })), 'a supplied draw not taken at its source');
  held(at(0, (x) => ({ ...x, attempt: 2 })), 'the draw taken by another attempt');
  held(at(6, (x) => ({ ...x, value: 0.2500001 })), 'another whole-build draw');
  held(evidence, 'only the printed delay changed', { en: said(3751) }, 'output');
});
// Two more staging writers are compared by the one replace that owns each suffix, keyed by the final path it installs and
// its place among that path's replaces: the build status (lib/safe-fs.js writeFileSafe, four crypto bytes in hex) and the SDK
// workspace storage (scripts/vendor/cds-maker-sdk.v2.node.cjs writeTextAtomic, a Math.random suffix after the time). Everything
// else about a replace, its file and its order stays exact.
test('a status or SDK storage suffix is renamed only within its own replace of its own file, the k-th with the k-th, and a swapped install, a reused suffix, another name, time or byte, a skipped cleanup, a foreign directory or a final name stays a difference', () => {
  const WS = '<run>/app/.maker-workspace';
  const MS = '1735689600000';
  const mk = (op, p, extra = {}) => ({ ev: 'mark', op, path: p, ...extra });
  const STATUS = `${WS}/build-status.json`;
  const statusTmp = (hex, dir = WS) => `${dir}/.build-status.json.<pid>.${hex}.tmp`;
  const status = (hex, text, { tmp = statusTmp(hex), to = STATUS, chmod = false, retry = false } = {}) => [
    mk('openSync', tmp, { flags: 'wx' }), mk('writeFileSync', tmp, { data: textOf(text) }), mk('closeSync', tmp), ...(chmod ? [mk('chmodSync', tmp)] : []),
    ...(retry ? [mk('renameSync', to, { from: tmp })] : []), mk('renameSync', to, { from: tmp }),
  ];
  const sdkTmp = (file, nonce, ms = MS) => `${path.posix.dirname(file)}/.${path.posix.basename(file)}.${ms}.${nonce}.tmp`;
  const stage = (file, nonce, text, ms) => mk('promises.writeFile', sdkTmp(file, nonce, ms), { data: textOf(text) });
  const install = (file, nonce, ms, to = file) => mk('promises.rename', to, { from: sdkTmp(file, nonce, ms) });
  const MANIFEST = `${WS}/manifest.json`;
  const META = `${WS}/.metadata/views/f0e00000-0000-4000-8000-0000000008c6.meta.json`;
  const PRIVATE = '<private-temp>/model-app-<pid>-<tempdir-1>/manifest.json';
  const LOCK = `${WS}/apply-snapshot.lock`;
  const take = (nonce) => mk('writeFileSync', LOCK, { data: textOf(`{"pid":<pid>,"at":${MS},"rnd":"${nonce}"}`) });
  const free = () => mk('rmSync', LOCK, { recursive: false });
  // One run: a status replace, two overlapping SDK replaces (the second retried), a replace given up and removed by its own writer,
  // a second status replace over the first (its mode copied), the manifest replaced again, and a private build directory's manifest.
  const run = (h, n) => [
    ...status(h[0], '{"phase":"start"}'),
    stage(MANIFEST, n[0], 'm1'), stage(META, n[1], 'meta'), install(MANIFEST, n[0]), install(META, n[1]), install(META, n[1]),
    stage(MANIFEST, n[2], 'lost'), mk('promises.unlink', sdkTmp(MANIFEST, n[2])),
    ...status(h[1], '{"phase":"done"}', { chmod: true, retry: true }),
    stage(MANIFEST, n[3], 'm2'), install(MANIFEST, n[3]), stage(PRIVATE, n[4], 'p'), install(PRIVATE, n[4]),
  ];
  const H = ['d4986507', '3cf6f5a7'];
  const N = ['bn8bve1ktf', '3klikjfy5xo', 'j0iq80d8ijq', '93ulxf85ag', 'y6m92dq8b8c'];
  const today = run(H, N);
  const shifted = run(['0945a1df', '8806ea47'], ['ez4dr0wo0y8', 'uzsefg70pf', 'fytk0jfbzu', 'wro5vz3xb4', 'b6jk7yo9c7s']);
  const cmp = (t, e) => compareRoutes('synthetic', recording(t), recording(e));
  const same = (t, e, what) => { const c = cmp(t, e); assert.deepEqual([c.inversions.count, Object.keys(c.differences)], [0, []], what); };
  const held = (t, e, what) => { const c = cmp(t, e); assert.ok(c.inversions.count > 0 || Object.keys(c.differences).length > 0, what); };
  // Positive: every suffix shifted, after a witnessed extra draw (the engine's epoch-hold lock cycle), which alone stays a difference.
  same(today, shifted, 'shifted status and storage suffixes');
  const extra = cmp(today, [take('k2j3h4g5f6'), free(), ...shifted]);
  assert.deepEqual(extra.differences.marks.map((hunk) => [hunk.removed.length, hunk.added.length]), [[0, 2]], 'only the extra lock cycle');
  const named = aliasNonces(projectRun(recording(shifted), 'engine')).marks.map((m) => m.from || m.path).filter((p) => p.includes('<nonce:'));
  assert.deepEqual([...new Set(named.map((p) => /<nonce:[^>]+>/.exec(p)[0]))], ['<nonce:status#1>', '<nonce:sdk#1>', '<nonce:sdk#2>', '<nonce:status#2>', '<nonce:sdk#3>']);
  // Near misses.
  const swap = (seq) => { const out = [...seq]; const a = out.findIndex((m) => m.op === 'promises.rename' && m.path === MANIFEST); const b = out.findIndex((m) => m.op === 'promises.rename' && m.path === META); [out[a], out[b]] = [out[b], out[a]]; return out; };
  held([stage(MANIFEST, N[0], 'm1'), stage(MANIFEST, N[1], 'm2'), install(MANIFEST, N[0]), install(MANIFEST, N[1])],
    [stage(MANIFEST, N[2], 'm1'), stage(MANIFEST, N[3], 'm2'), install(MANIFEST, N[3]), install(MANIFEST, N[2])], 'two replaces of one file installed the other way round');
  held(today, swap(shifted), 'two files\' installs swapped');
  held(today, run(['0945a1df', '0945a1df'], ['ez4dr0wo0y8', 'uzsefg70pf', 'fytk0jfbzu', 'wro5vz3xb4', 'b6jk7yo9c7s']), 'a status suffix reused');
  held(today, run(['0945a1df', '8806ea47'], ['ez4dr0wo0y8', 'uzsefg70pf', 'fytk0jfbzu', 'ez4dr0wo0y8', 'b6jk7yo9c7s']), 'a storage suffix reused');
  held([stage(MANIFEST, N[0], 'm1'), install(MANIFEST, N[0])], [stage(MANIFEST, N[1], 'm1'), stage(MANIFEST, N[1], 'm1'), install(MANIFEST, N[1])], 'a suffix staged again while outstanding');
  held([stage(MANIFEST, N[0], 'm1'), install(MANIFEST, N[0])], [mk('promises.writeFile', `${WS}/.manifest.jsn.${MS}.${N[1]}.tmp`, { data: textOf('m1') }), mk('promises.rename', MANIFEST, { from: `${WS}/.manifest.jsn.${MS}.${N[1]}.tmp` })], 'another basename');
  held([stage(MANIFEST, N[0], 'm1'), install(MANIFEST, N[0])], [stage(MANIFEST, N[1], 'm1', '1735689600001'), install(MANIFEST, N[1], '1735689600001')], 'another time');
  held([stage(MANIFEST, N[0], 'm1'), install(MANIFEST, N[0])], [stage(MANIFEST, N[1], 'm2'), install(MANIFEST, N[1])], 'other bytes');
  held(status(H[0], '{"a":1}'), status(H[1], '{"a":2}'), 'other status bytes');
  held([stage(MANIFEST, N[0], 'm1'), install(MANIFEST, N[0])], [stage(MANIFEST, N[1], 'm1')], 'a storage replace with no install or cleanup');
  held(status(H[0], '{"a":1}'), status(H[1], '{"a":1}').slice(0, 3), 'a status replace with no install or cleanup');
  held([stage(MANIFEST, N[0], 'm1'), install(MANIFEST, N[0])], [stage(MANIFEST, N[1], 'm1'), install(MANIFEST, N[1], MS, `${WS}/other.json`)], 'installed onto another file');
  const FOREIGN = '<work>/notes/manifest.json';
  held([stage(FOREIGN, N[0], 'm1'), install(FOREIGN, N[0])], [stage(FOREIGN, N[1], 'm1'), install(FOREIGN, N[1])], 'a storage replace outside an SDK workspace');
  held(status(H[0], '{"a":1}', { tmp: statusTmp(H[0], '<run>/other') }), status(H[1], '{"a":1}', { tmp: statusTmp(H[1], '<run>/other') }), 'a status replace in another directory');
  held(status(H[0], '{"a":1}', { tmp: `${WS}/.build-status.json.<pid>.${H[0]}.tmp`, to: `${WS}/other.json` }), status(H[1], '{"a":1}', { tmp: `${WS}/.build-status.json.<pid>.${H[1]}.tmp`, to: `${WS}/other.json` }), 'a status suffix installed as another file');
  const left = (nonce) => [stage(MANIFEST, nonce, 'm1'), install(MANIFEST, nonce), { ev: 'file', path: sdkTmp(MANIFEST, nonce), ...textOf('m1') }];
  held(left(N[0]), left(N[1]), 'a suffix that also names a final file');
  held([...status(H[0], 'x'), stage(MANIFEST, N[0], 'm1'), install(MANIFEST, N[0])], [stage(MANIFEST, N[1], 'm1'), install(MANIFEST, N[1]), ...status(H[1], 'x')], 'a changed order');
  // The frozen count (record-route-parity.js stagedWritersHeld): the run above makes two status replaces and five storage replaces (the
  // manifest three times, the metadata and the private manifest once) on each route; a member is held to exactly its own count, under
  // its own operation, and a scenario the list does not name to none.
  const { keyedReplaces, stagedWritersHeld, MATRIX: SIZES, scenarioNames: namesOf } = require('./record-route-parity.js');
  const both = cmp(today, shifted);
  assert.deepEqual([keyedReplaces(both.today), keyedReplaces(both.engine)], [{ status: 2, sdk: 5 }, { status: 2, sdk: 5 }]);
  const frozen = Object.freeze({ 'build/member': Object.freeze({ status: 2, sdk: 5 }) });
  assert.equal(stagedWritersHeld('build', 'member', both, frozen), null, 'a member making its frozen replaces');
  assert.match(stagedWritersHeld('data', 'member', both, frozen).why, /not the frozen \{"status":0,"sdk":0\}/, 'the same name under another operation');
  assert.match(stagedWritersHeld('build', 'outsider', both, frozen).why, /today's keyed staging replaces are \{"status":2,"sdk":5\}/, 'an outsider that stages');
  const once = (hex, nonce) => [...status(hex, '{"phase":"late"}'), stage(MANIFEST, nonce, 'm3'), install(MANIFEST, nonce)];
  const more = cmp([...today, ...once('aaaaaaaa', 'q1w2e3r4t5')], [...shifted, ...once('bbbbbbbb', 'z9x8c7v6b5')]);
  assert.deepEqual(Object.keys(more.differences), [], 'one more replace of each on both routes compares alike');
  assert.match(stagedWritersHeld('build', 'member', more, frozen).why, /\{"status":3,"sdk":6\}, not the frozen/, 'one more replace of each, made alike on both routes');
  assert.match(stagedWritersHeld('build', 'member', cmp(today, shifted.slice(0, -1)), frozen).why, /engine's keyed staging replaces are \{"status":2,"sdk":4\}/, 'a storage replace whose lifetime the engine did not finish');
  const STAGED_WRITERS = require('./fixtures/route-parity/staged-writers.js');
  assert.ok(Object.isFrozen(STAGED_WRITERS) && Object.values(STAGED_WRITERS).every(Object.isFrozen));
  const all = ['build', 'data', 'verify', 'plan'].flatMap((op) => namesOf(op).map((n) => `${op}/${n}`));
  assert.equal(all.length, Object.values(SIZES).reduce((a, b) => a + b, 0));
  assert.deepEqual(Object.keys(STAGED_WRITERS).filter((k) => !all.includes(k)), [], 'a member that is no scenario');
  assert.ok(Object.values(STAGED_WRITERS).every((v) => Object.keys(v).join() === 'status,sdk' && Object.values(v).every((n) => Number.isInteger(n) && n >= 0) && v.status + v.sdk > 0), 'a member with no keyed replace');
});
// Refused again, today's route proves the rule once more and quarantines its root before the halt; the engine fails at the
// send and does not (lib/managed-feature-contract.js:449–454,482). That one quarantine names no scope and only the root both holds of
// the run registered: the real barrier is left exactly as it was, and only that record in only that fixture is allowed.
test('the refused-again run\'s one quarantine is allowed only as the inert record the real barrier ignores, and any scope, id, label, hold, halt, place or fixture otherwise stays a difference', () => {
  const { createPublicationBarrier } = require('../lib/publication-barrier.js');
  const WF = '93353558-8c29-5b40-8d93-4ef9ed410c68';
  const OTHER = '93353558-8c29-5b40-8d93-4ef9ed410c69';
  const TOKEN = '5eed0000-0000-4000-8000-000000000005';
  const LABEL = 'declared business rule "Hide notes when closed" on contoso_project (managed-settlement-pending)';
  const FIRST = 'managed rule "contoso_project/Hide notes when closed" (an earlier change is not yet proved)';
  const SECOND = 'declared business rule "Hide notes when closed" on contoso_project (an earlier change is not yet proved)';
  // The real barrier through the run's own barrier calls (the recording's), with and without the quarantine: who holds what, what its
  // watchers are told, what it withholds and screens, what an app write is told, and what stays once the hold is released.
  const replay = (q) => {
    const b = createPublicationBarrier();
    const screen = b.publishScreen();
    const told = [];
    screen.watch((w) => told.push(w));
    b.hold(TOKEN, [], [WF], FIRST);
    b.allowTables([], 'lookup label repair');
    b.allowTables([], 'definition change');
    b.allow('contoso_project', 'default views of contoso_project');
    b.hold(TOKEN, [], [WF], SECOND);
    const before = told.length;
    if (q) b.quarantine(q.scopes, q.ids, q.label || LABEL);
    const publish = (table) => ({ method: 'POST', url: `${ORG}/api/data/v9.0/PublishXml`, body: JSON.stringify({ ParameterXml: `<importexportxml><entities><entity>${table}</entity></entities></importexportxml>` }) });
    const look = () => ({
      active: b.active, withheld: b.withheld(), blocked: b.blockedTables(),
      screened: [publish('contoso_project'), publish('account'), { method: 'POST', url: `${ORG}/api/data/v9.0/PublishAllXml` }].map((r) => JSON.stringify(screen.screen(r))),
      app: b.checkAppWrite({ added: ['contoso_project'], held: ['contoso_project'], existingApp: true, addedDashboards: [WF, OTHER], heldDashboards: [] }),
      ordinary: screen.ordinaryHold(TOKEN, WF) !== null,
    });
    const during = look();
    return { told: told.slice(before), during, released: b.release(TOKEN), after: look() };
  };
  assert.deepEqual(replay({ scopes: [], ids: [WF] }), replay(null), 'the inert quarantine changes nothing the barrier holds, tells or answers');
  assert.notDeepEqual(replay({ scopes: [{ type: 'table', table: 'contoso_project' }], ids: [WF] }), replay(null), 'a scoped quarantine blocks');
  assert.deepEqual(replay({ scopes: [], ids: [OTHER] }).told, ['changing', 'changed'], 'a new id is a change its watchers hear');
  // The recordings: the two holds, the one refused PATCH, the quarantine, the halt.
  const RUN = 'workflow-rule-unsent-refused-again';
  const PATCH = `${ORG}/api/data/v9.2/workflows(${WF})`;
  const refusal = (id = WF, call = 1) => [
    { ev: 'send', op: `PATCH ${PATCH.replace(WF, id)}`, call, attempt: 1, method: 'PATCH', url: PATCH.replace(WF, id), headers: [['If-Match', 'string', 'W/"1"']], body: textOf('{"statecode":1}') },
    { ev: 'answer', op: `PATCH ${PATCH.replace(WF, id)}`, call, attempt: 1, status: 412, headers: [], _text: '{"error":{"code":"0x80060882"}}' },
  ];
  const hold = (label, extra = {}) => ({ ev: 'barrier', act: 'hold', token: TOKEN, scopes: [], ids: [WF], label, ...extra });
  const quarantine = (extra = {}) => ({ ev: 'barrier', act: 'quarantine', scopes: [], ids: [WF], label: LABEL, ...extra });
  const halt = (code = 'managed-settlement-pending') => ({ ev: 'mark', op: 'appendFileSync', path: '<run>/app/.maker-workspace/build-log.jsonl', data: textOf(`{"ts":"2025-01-01T00:00:00.000Z","event":"run-end","status":"halt","code":"${code}"}\n`) });
  const today = [hold(FIRST), hold(SECOND), ...refusal(), quarantine(), halt()];
  const engine = [hold(FIRST), hold(SECOND), ...refusal(), halt()];
  const classify = (t, e, scenario = RUN) => classifyRoutes(scenario, compareRoutes(scenario, recording(t), recording(e)), ALLOW);
  const ok = classify(today, engine);
  assert.ok(clean(ok), JSON.stringify(ok.left));
  assert.deepEqual(ok.absorbed, { 'inert-quarantine': 1 });
  const miss = (t, e, what, scenario) => assert.ok(!clean(classify(t, e, scenario)), what);
  const swap = (at, x) => today.map((v, i) => (i === at ? x : v));
  miss(swap(4, quarantine({ scopes: [{ type: 'table', table: 'contoso_project' }] })), engine, 'a quarantine with a scope');
  miss(swap(4, quarantine({ ids: [OTHER] })), engine, 'another id');
  miss(swap(4, quarantine({ ids: [WF, OTHER] })), engine, 'a new id with the root');
  miss(swap(4, quarantine({ ids: [] })), engine, 'no id');
  miss(swap(4, quarantine({ label: LABEL.replace('managed-settlement-pending', 'managed-proof-failed') })), engine, 'a quarantine of a failed proof');
  miss(swap(4, quarantine({ label: LABEL.replace('declared business rule', 'declared form') })), engine, 'another stage');
  miss(today, engine, 'another fixture', 'workflow-rule-unsent-resumed');
  miss([hold(FIRST), ...refusal(), quarantine(), halt()], [hold(FIRST), ...refusal(), halt()], 'one hold only');
  miss([hold(FIRST), hold(SECOND), hold(SECOND), ...refusal(), quarantine(), halt()], [hold(FIRST), hold(SECOND), hold(SECOND), ...refusal(), halt()], 'a third hold');
  miss(today, [hold(FIRST), ...refusal(), halt()], 'a hold the engine dropped');
  miss([hold(FIRST), hold(SECOND, { ids: [OTHER] }), ...refusal(), quarantine(), halt()], [hold(FIRST), hold(SECOND, { ids: [OTHER] }), ...refusal(), halt()], 'a hold of another root');
  miss([hold(FIRST), hold(SECOND, { scopes: [{ type: 'table', table: 'contoso_project' }] }), ...refusal(), quarantine(), halt()], [hold(FIRST), hold(SECOND, { scopes: [{ type: 'table', table: 'contoso_project' }] }), ...refusal(), halt()], 'a hold with a scope');
  miss(swap(5, halt('managed-proof-failed')), [...engine.slice(0, -1), halt('managed-proof-failed')], 'another halt');
  miss(today, engine.slice(0, -1), 'no halt on the engine route');
  miss([hold(FIRST), hold(SECOND), ...refusal(), halt(), quarantine()], engine, 'a quarantine after the halt');
  miss([hold(FIRST), hold(SECOND), quarantine(), ...refusal(), halt()], engine, 'a quarantine before the refusal');
  miss([hold(FIRST), hold(SECOND), quarantine(), ...refusal(), quarantine(), halt()], [hold(FIRST), hold(SECOND), quarantine(), ...refusal(), halt()], 'a quarantine the engine also made earlier');
  miss([hold(FIRST), hold(SECOND), ...refusal(OTHER), quarantine(), halt()], [hold(FIRST), hold(SECOND), ...refusal(OTHER), halt()], 'a refusal of another row');
  const answered = (status) => refusal().map((x) => x.ev === 'answer' ? { ...x, status } : x);
  miss([hold(FIRST), hold(SECOND), ...refusal(), quarantine(), halt()], [hold(FIRST), hold(SECOND), ...answered(409), halt()], 'the engine\'s send answered otherwise');
  const sentOtherwise = refusal().map((x) => x.ev === 'send' ? { ...x, body: textOf('{"statecode":0}') } : x);
  miss([hold(FIRST), hold(SECOND), ...refusal(), quarantine(), halt()], [hold(FIRST), hold(SECOND), ...sentOtherwise, halt()], 'the engine sent another body');
  miss([hold(FIRST), hold(SECOND), ...refusal(), ...refusal(WF, 2), quarantine(), halt()], [hold(FIRST), hold(SECOND), ...refusal(), ...refusal(WF, 2), halt()], 'a second refusal in the run');
});
// The cold Power Apps helper launch. Today's route starts it in the inventory's preflight (lib/sdk-first.js), before the
// inventory's sdk-first- workspace; the engine's at the first validated compat GET (host/build-write-parts.js), after that workspace and
// the authenticated org lookup. The synthetic run is the recorded shape of configuration-create-401 around it; each near miss moves one line.
test('the cold helper launch moves only across its inventory\'s private setup and org lookup, after the same reference lookup and before the BAP send, and nothing else', () => {
  const { helperLaunchOn, helperLaunchHeld } = require('./record-route-parity.js');
  const ARGV = ['account', 'get-access-token', '--resource', 'https://service.powerapps.com/', '--query', 'accessToken', '-o', 'tsv'];
  const launch = (extra = {}) => ({ ev: 'spawn', via: 'execFileAsync', name: 'az', args: ARGV, ...extra });
  const mk = (op, p, extra = {}) => ({ ev: 'mark', op, path: p, ...extra });
  const SDK = '<private-temp>/sdk-first-<pid>-<tempdir-2>';
  const STAGED = `${SDK}/.owner.json.<pid>.3qd4hi1w9kl.tmp`;
  const setup = [mk('mkdirSync', '<private-temp>', { failed: 'EEXIST' }), mk('mkdtempSync', SDK), mk('writeFileSync', STAGED, { data: textOf('{"v":1}') }), mk('renameSync', `${SDK}/.owner.json`, { from: STAGED })];
  // One offered read: its offer, its own GET, the answer and the settle.
  const offered = (o, url, { body = null, text = '{}' } = {}) => [{ ev: 'offer', o, call: 'get', url, headers: [], body },
    { ev: 'send', op: `GET ${url}`, call: 1, attempt: 1, offer: o, method: 'GET', url, headers: [['Accept', 'string', 'application/json']], body: null },
    { ev: 'answer', op: `GET ${url}`, call: 1, attempt: 1, status: 200, headers: [], _text: text },
    { ev: 'settle', o, value: { status: 200, sha256: digestOfText(text).sha256 } }];
  const REFS = `${ORG}/api/data/v9.0/connectionreferences?$top=2`;
  const ref = offered(15, REFS);
  const lookup = offered(16, ORG_READ);
  const bap = read(ENV_ROW, 1);
  const today = [...ref, launch(), ...setup, made(ORG), ...lookup, ...bap];
  const engine = [...ref, ...setup, ...lookup, launch(), made(BAP, SOCKET), ...bap];
  const cmp = (t, e, helperLaunch = true, scenario = 'synthetic') => compareRoutes(scenario, recording(t), recording(e), { helperLaunch });
  const red = (t, e, what, why) => {
    const c = cmp(t, e);
    const h = c.inversions.helperLaunch;
    assert.ok(h && h.why, `${what}: ${JSON.stringify(h)}`);
    if (why) assert.match(h.why, why, what);
  };
  // Positive: the launch takes today's place; its eight crossed steps are the setup and the lookup; nothing else moves.
  const ok = cmp(today, engine);
  assert.equal(ok.inversions.count, 0);
  assert.deepEqual(ok.inversions.helperLaunch.moved, [`spawn az ${ARGV.join(' ')}`]);
  assert.equal(ok.inversions.helperLaunch.pairs, 8);
  assert.deepEqual(ok.inversions.helperLaunch.crossed.slice(0, 4), ['mkdirSync <private-temp>', `mkdtempSync ${SDK}`, 'writeFileSync ' + STAGED.replace('3qd4hi1w9kl', '<nonce:whole>'), `renameSync ${SDK}/.owner.json`]);
  assert.deepEqual(Object.keys(ok.differences), ['process'], 'only the transport constructions differ (the transport entries prove them)');
  assert.ok(cmp(today, engine, false).inversions.count > 0, 'not without the rule');
  // Near misses.
  const wrongAudience = launch({ args: ARGV.map((a) => a.replace('service.powerapps.com', 'management.azure.com')) });
  red(today, [...ref, ...setup, ...lookup, wrongAudience, made(BAP, SOCKET), ...bap], 'another audience', /not one Power Apps helper launch/);
  red(today, [...ref, ...setup, ...lookup, launch({ name: 'pac' }), made(BAP, SOCKET), ...bap], 'another helper', /not one Power Apps helper launch/);
  red(today, [...ref, ...setup, ...lookup, launch({ via: 'execFileSync' }), made(BAP, SOCKET), ...bap], 'a blocking launch', /not one Power Apps helper launch/);
  red(today, [...ref, ...setup, ...lookup.slice(0, 2), launch(), ...lookup.slice(2), made(BAP, SOCKET), ...bap], 'a launch before the lookup is validated', /engine:/);
  red(today, [...ref, ...setup, launch(), ...lookup, made(BAP, SOCKET), ...bap], 'a launch before the lookup', /engine:/);
  red(today, [...ref, ...setup, ...lookup, launch(), made(BAP, SOCKET), ...bap, launch()], 'a second launch', /engine 2/);
  red([...today, launch()], [...engine, launch()], 'a retried launch on both', /today 2, engine 2/);
  red(today, [...ref, ...setup, ...lookup, mk('writeFileSync', '<run>/app/.maker-workspace/build-status.json', { data: textOf('{}') }), launch(), made(BAP, SOCKET), ...bap], 'a protected write crossed', /engine:/);
  red(today, [...ref, ...setup, ...lookup, made(BAP, SOCKET), ...bap, launch()], 'the BAP hand-off crossed', /engine:/);
  red(today, [...ref, ...setup, ...lookup, ...read(ORG_READ, 2), launch(), made(BAP, SOCKET), ...bap], 'another send crossed', /engine:/);
  red(today, [...offered(15, `${ORG}/api/data/v9.0/environmentvariabledefinitions?$top=2`), ...setup, ...lookup, launch(), made(BAP, SOCKET), ...bap], 'after another reference lookup', /same reference lookup/);
  const bodied = offered(16, ORG_READ, { body: textOf('{}') });
  red([...ref, launch(), ...setup, made(ORG), ...bodied, ...bap], [...ref, ...setup, ...bodied, launch(), made(BAP, SOCKET), ...bap], 'a body on the org lookup', /org lookup/);
  red([...ref, launch(), ...setup.slice(1), made(ORG), ...lookup, ...bap], [...ref, ...setup.slice(1), ...lookup, launch(), made(BAP, SOCKET), ...bap], 'no parent mkdir', /no inventory workspace/);
  red([...ref, launch(), ...setup, made(ORG), ...bap, ...lookup], [...ref, ...setup, ...lookup, launch(), made(BAP, SOCKET), ...bap], 'today\'s lookup after its BAP send', /today:/);
  red([...ref, launch(), ...setup, made(ORG), ...lookup], [...ref, ...setup, ...lookup, launch(), made(BAP, SOCKET)], 'no BAP send', /before the first BAP send/);
  // The membership: only the scenarios the frozen record names, and there only with their frozen steps.
  const FROZEN = require('./fixtures/route-parity/helper-launch.js');
  // configuration-reads-retried is the sixth and last; its retries are on earlier configuration reads, so its tuple is the others'.
  assert.deepEqual(Object.keys(FROZEN), ['configuration-create-401', 'configuration-create-429', 'configuration-create-500', 'configuration-create-503', 'configuration-adopt-membership', 'configuration-reads-retried']);
  for (const [name, m] of Object.entries(FROZEN)) {
    assert.ok(Object.isFrozen(m) && Object.isFrozen(m.moved) && Object.isFrozen(m.crossed), name);
    assert.deepEqual([m.moved.length, m.crossed.length, m.pairs], [1, 8, 8], name);
  }
  assert.deepEqual(FROZEN['configuration-reads-retried'], FROZEN['configuration-create-401'], 'one launch, the same eight crossings, eight pairs');
  // Named, never matched: a real scenario of the same family that is not named, and names a prefix or a near spelling would admit.
  for (const name of ['configuration-version-update', 'configuration-reads', 'configuration-reads-retried-again', 'configuration-create', 'Configuration-reads-retried']) {
    assert.equal(helperLaunchOn(name), false, name);
  }
  const h = ok.inversions.helperLaunch;
  const membership = Object.freeze({ member: { moved: h.moved, crossed: h.crossed, pairs: h.pairs }, stale: { ...h, pairs: 7 } });
  const through = (scenario, t, e) => {
    const c = compareRoutes(scenario, recording(t), recording(e), { helperLaunch: helperLaunchOn(scenario, membership) });
    return { inversions: c.inversions.count, held: helperLaunchHeld(scenario, c, membership) };
  };
  assert.deepEqual(through('member', today, engine), { inversions: 0, held: null });
  assert.ok(through('outsider', today, engine).inversions > 0, 'a scenario the record does not name keeps its inversions');
  assert.match(through('stale', today, engine).held.why, /pairs is not the frozen one/);
  assert.match(through('member', today, today).held.why, /engine:/);
});
// A fake `az` in `dir`, for PATH: it writes one line per start and end of the process doing the work (FAKE_AZ_LOG), so a launcher (cmd.exe
// on Windows) and the program it starts count as one child, waits FAKE_AZ_DELAY_MS, then fails (FAKE_AZ_MODE=fail) or prints FAKE_AZ_TOKEN.
function writeFakeAz(dir) {
  fs.writeFileSync(path.join(dir, 'fake-az.js'), [
    "'use strict';",
    "const fs = require('node:fs');",
    "const note = (o) => fs.appendFileSync(process.env.FAKE_AZ_LOG, JSON.stringify({ ...o, pid: process.pid }) + '\\n');",
    "note({ ev: 'start', argv: process.argv.slice(2) });",
    "setTimeout(() => {",
    "  note({ ev: 'end' });",
    "  if (process.env.FAKE_AZ_MODE === 'fail') { process.stderr.write('ERROR: Please run az login to set up an account.\\n'); process.exit(1); }",
    "  process.stdout.write(process.env.FAKE_AZ_TOKEN + '\\n');",
    "}, Number(process.env.FAKE_AZ_DELAY_MS));",
  ].join('\n'));
  if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'az.cmd'), `@"${process.execPath}" "%~dp0fake-az.js" %*\r\n`);
  else fs.writeFileSync(path.join(dir, 'az'), `#!/bin/sh\n"${process.execPath}" "$(dirname "$0")/fake-az.js" "$@"\n`, { mode: 0o755 });
}
// The Power Apps token read starts ONE actual child on each route, with the same launcher, command line and budget,
// and settles it the same way — no allowance between them. Each route's real read runs in a child process of its own (today:
// lib/sdk-first.js powerAppsPreflight → getPowerAppsTokenAsync; the engine: host/build-write-parts.js compat GET → powerAppsTokenOver
// → getPowerAppsTokenAsync), against a fake `az` on PATH that writes one line per start and
// end of the process doing the work, so a launcher (cmd.exe on Windows) and the program it starts count as one child. The
// credential never leaves the child: only whether it matched and whether redaction knew it.
test('the Power Apps token read starts one az child on each route, and a delay, a failure, a timeout and a cancellation settle alike', { timeout: 120000 }, async (t) => {
  const { spawn } = require('node:child_process');
  const crypto = require('node:crypto');
  const dir = tempDir(t, 'token-launcher');
  const lib = (name) => JSON.stringify(path.join(__dirname, '..', 'lib', name));
  writeFakeAz(dir);
  const child = path.join(dir, 'token-child.js');
  fs.writeFileSync(child, [
    "'use strict';",
    `const auth = require(${lib('dataverse-auth.js')});`,
    `const runner = require(${lib('process-runner.js')});`,
    `const redaction = require(${lib('output-redaction.js')});`,
    // A build holds an exit cleanup for its whole run (lib/temp-workspace.js), so a signal finds a listener, as it does there.
    `require(${lib('exit-cleanup.js')}).onProcessEnd(() => {});`,
    'const seen = [];',
    'const tap = (fn) => (name, args, options, ...rest) => { seen.push({ name, args, timeout: options.timeout }); return fn(name, args, options, ...rest); };',
    // Both routes call the helper through the module at each call, so this wrapper sees the product's own call — its options (the
    // engine's abort signal) kept — and only adds the launcher tap and keeps what the read answered.
    'const helper = auth.getPowerAppsTokenAsync;',
    'let token;',
    'auth.getPowerAppsTokenAsync = (opts = {}) => helper({ ...opts, execFile: tap(runner.execFileAsync) }).then((t) => { token = t; return t; });',
    'const done = () => process.stdout.write(JSON.stringify({ ok: token === process.env.FAKE_AZ_TOKEN, has: token !== null && token !== undefined, failure: auth.powerAppsTokenFailureKind(),',
    "  known: token === null || token === undefined ? null : !redaction.redactOutput('<' + token + '>').includes(token), seen }) + '\\n');",
    // today: the connectivity preflight (its Dataverse token answered here, so the one az child is the Power Apps read); the engine:
    // the write root's compat GET (host/build-write-parts.js powerAppsTokenOver), whose lookup refuses, so nothing leaves the machine.
    "if (process.argv[2] === 'today') require(" + lib('sdk-first.js') + ").powerAppsPreflight('https://contoso.crm.dynamics.com', { getAuthTokenAsync: async () => 'dataverse' }).then(done, done);",
    'else {',
    "  const https = require('node:https');",
    "  const lookup = (host, options, callback) => (callback || options)(Object.assign(new Error('no network in this test'), { code: 'ENOTFOUND' }));",
    "  const root = require(" + JSON.stringify(path.join(__dirname, '..', 'host', 'build-write-parts.js')) + ").writeRootOver({ agents: { https: new https.Agent() }, lookup });",
    "  root({ env: 'https://contoso.crm.dynamics.com', roles: { connectivity: true } }).sources.powerapps.get('https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/x?api-version=2021-04-01').then(done, done);",
    '}',
  ].join('\n'));
  const pids = new Set();
  t.after(() => { for (const pid of pids) { try { process.kill(pid); } catch { /* already gone */ } } });
  const read = async (route, { mode = 'token', delay, timeoutMs, cancel = false }) => {
    const log = path.join(dir, `${route}-${mode}-${delay}-${cancel}.jsonl`);
    // A child this test may signal gets a temp root of its own, so nothing it leaves behind lands in the shared one.
    const own = fs.mkdtempSync(path.join(dir, `tmp-${route}-`));
    const env = { ...process.env, TEMP: own, TMP: own, TMPDIR: own, PATH: `${dir}${path.delimiter}${process.env.PATH}`, FAKE_AZ_LOG: log, FAKE_AZ_MODE: mode, FAKE_AZ_DELAY_MS: String(delay), FAKE_AZ_TOKEN: `fake-${crypto.randomBytes(12).toString('hex')}` };
    if (timeoutMs) env.POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS = String(timeoutMs);
    else delete env.POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS;
    const proc = spawn(process.execPath, [child, route], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    proc.stdout.on('data', (b) => { out += b; });
    proc.stderr.on('data', () => {});
    const started = Date.now();
    let signalled = null;
    const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
    if (cancel) {
      while (!lines().some((l) => l.ev === 'start')) await new Promise((r) => setTimeout(r, 20));
      signalled = Date.now();
      proc.kill('SIGINT');
    }
    const [code, signal] = await new Promise((r) => proc.on('close', (c, s) => r([c, s])));
    const ended = Date.now();
    for (const l of lines()) if (l.ev === 'start') pids.add(l.pid);
    const result = out.trim() ? JSON.parse(out.trim()) : null;
    assert.ok(!out.includes(env.FAKE_AZ_TOKEN), `${route}: the credential reached the child's output`);
    return { result, code, signal, ms: ended - started, afterSignal: signalled === null ? null : ended - signalled, starts: lines().filter((l) => l.ev === 'start') };
  };
  const ARGV = ['account', 'get-access-token', '--resource', 'https://service.powerapps.com/', '--query', 'accessToken', '-o', 'tsv'];
  const both = async (opts) => ({ today: await read('today', opts), engine: await read('engine', opts) });

  const delayed = await both({ delay: 1200 });
  for (const [route, r] of Object.entries(delayed)) {
    assert.deepEqual(r.result, { ok: true, has: true, failure: null, known: true, seen: [{ name: 'az', args: ARGV, timeout: 60000 }] }, route);
    assert.deepEqual(r.starts.map((s) => s.argv), [ARGV], `${route}: one actual child with the command line`);
    assert.ok(r.ms >= 1200, `${route}: the read waited for the delayed helper`);
  }

  const failed = await both({ mode: 'fail', delay: 200 });
  for (const [route, r] of Object.entries(failed)) {
    assert.deepEqual(r.result, { ok: false, has: false, failure: 'failed', known: null, seen: [{ name: 'az', args: ARGV, timeout: 60000 }] }, route);
    assert.equal(r.starts.length, 1, route);
  }

  const timedOut = await both({ delay: 8000, timeoutMs: 1000 });
  for (const [route, r] of Object.entries(timedOut)) {
    assert.deepEqual(r.result, { ok: false, has: false, failure: 'timeout', known: null, seen: [{ name: 'az', args: ARGV, timeout: 1000 }] }, route);
    assert.equal(r.starts.length, 1, route);
  }
  t.diagnostic(`timeout settled after today ${timedOut.today.ms} ms, engine ${timedOut.engine.ms} ms`);
  assert.ok(Math.abs(timedOut.today.ms - timedOut.engine.ms) < 2500, 'both routes settle a timed-out read at the same point');
  // Both budgets end only the process each runner started (execFile and execFileSync alike), so whether the helper outlives it must not differ.
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  assert.equal(alive(timedOut.today.starts[0].pid), alive(timedOut.engine.starts[0].pid), 'a timed-out helper outlives its read on one route only');

  // The cancellation a build supports is a signal to its process. On Windows `kill` is TerminateProcess, which runs no JavaScript on
  // either route; on POSIX the signal reaches the build's handler (lib/exit-cleanup.js) — at once while an asynchronous read waits,
  // but only once a synchronous one returns, which a delayed helper holds up to its whole budget.
  const cancelled = await both({ delay: 8000, cancel: true });
  t.diagnostic(`cancel took effect after today ${cancelled.today.afterSignal} ms, engine ${cancelled.engine.afterSignal} ms`);
  for (const [route, r] of Object.entries(cancelled)) {
    assert.equal(r.result, null, `${route}: a cancelled read reports nothing`);
    assert.equal(r.starts.length, 1, route);
  }
  for (const route of ['today', 'engine']) assert.ok(cancelled[route].afterSignal < 3000, `${route}: the cancellation ends the run while the token is awaited`);
});
// The cold helper launch's positive on the real launchers: each route reads the Power Apps token once, cold, at its own boundary — today the
// inventory's preflight (lib/sdk-first.js), the engine the first compat GET that passes the client's URL gate
// (lib/power-apps-service-client.js allowedTarget, then host/build-write-parts.js powerAppsTokenOver) — and every later GET of the run
// reads it warm, with no child. The fake az and the child's own request hook write into one log, so its order is the order things
// happened: a refused URL starts nothing, and the helper has ended before the first request leaves.
test('each route starts the Power Apps helper once, cold, at its own boundary, never for a refused URL, and it has settled before the first request', { timeout: 120000 }, async (t) => {
  const { spawn } = require('node:child_process');
  const dir = tempDir(t, 'helper-launch');
  writeFakeAz(dir);
  const mod = (...p) => JSON.stringify(path.join(__dirname, '..', ...p));
  const child = path.join(dir, 'launch-child.js');
  fs.writeFileSync(child, [
    "'use strict';",
    "const fs = require('node:fs');",
    "const note = (o) => fs.appendFileSync(process.env.FAKE_AZ_LOG, JSON.stringify(o) + '\\n');",
    `require(${mod('lib', 'exit-cleanup.js')}).onProcessEnd(() => {});`,
    "const ORG = 'https://contoso.crm.dynamics.com';",
    "const URLS = [ORG + '/api/data/v9.0/organizations', 'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/x?api-version=2021-04-01',",
    "  'https://unitedstates.api.powerapps.com/providers/Microsoft.PowerApps/connections?api-version=2016-11-01', 'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/x?api-version=2021-04-01'];",
    "const fail = () => Object.assign(new Error('no network in this test'), { code: 'ENOTFOUND' });",
    "(async () => {",
    "  let get;",
    "  if (process.argv[2] === 'today') {",
    // Today's preflight, its Dataverse token answered here; then the SDK's client as the inventory makes it (its default token read).
    `    await require(${mod('lib', 'sdk-first.js')}).powerAppsPreflight(ORG, { getAuthTokenAsync: async () => 'dataverse' });`,
    `    get = require(${mod('lib', 'power-apps-service-client.js')}).createPowerAppsServiceClient({ request: async (o) => { note({ ev: 'request', host: new URL(o.url).hostname }); return { error: fail().message }; } }).get;`,
    "  } else {",
    "    const https = require('node:https');",
    "    const lookup = (host, options, callback) => { note({ ev: 'request', host }); (callback || options)(fail()); };",
    `    get = require(${mod('host', 'build-write-parts.js')}).writeRootOver({ agents: { https: new https.Agent() }, lookup })({ env: ORG, roles: { connectivity: true } }).sources.powerapps.get;`,
    "  }",
    "  const out = [];",
    "  for (const url of URLS) { note({ ev: 'get', host: new URL(url).hostname }); out.push(await get(url).then(() => 'answered', (e) => (e && e.code) || 'failed')); }",
    "  process.stdout.write(JSON.stringify(out) + '\\n');",
    "})();",
  ].join('\n'));
  const run = async (route) => {
    const log = path.join(dir, `${route}.jsonl`);
    // A child of this test gets a temp root of its own, so nothing it leaves lands in the shared one.
    const own = fs.mkdtempSync(path.join(dir, `tmp-${route}-`));
    const env = { ...process.env, TEMP: own, TMP: own, TMPDIR: own, PATH: `${dir}${path.delimiter}${process.env.PATH}`, FAKE_AZ_LOG: log, FAKE_AZ_MODE: 'token', FAKE_AZ_DELAY_MS: '300', FAKE_AZ_TOKEN: 'fake-helper-token' };
    delete env.POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS;
    const proc = spawn(process.execPath, [child, route], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    proc.stdout.on('data', (b) => { out += b; });
    proc.stderr.on('data', () => {});
    const code = await new Promise((r) => proc.on('close', r));
    const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    return { code, results: JSON.parse(out.trim()), events: lines.map((l) => (l.ev === 'start' ? `start ${l.argv[3]}` : l.host ? `${l.ev} ${l.host}` : l.ev)) };
  };
  const PA = 'start https://service.powerapps.com/';
  const today = await run('today');
  assert.equal(today.code, 0);
  assert.deepEqual(today.events, [PA, 'end', 'get contoso.crm.dynamics.com', 'get api.bap.microsoft.com', 'request api.bap.microsoft.com',
    'get unitedstates.api.powerapps.com', 'request unitedstates.api.powerapps.com', 'get api.bap.microsoft.com', 'request api.bap.microsoft.com']);
  const engine = await run('engine');
  assert.equal(engine.code, 0);
  assert.deepEqual(engine.events, ['get contoso.crm.dynamics.com', 'get api.bap.microsoft.com', PA, 'end', 'request api.bap.microsoft.com',
    'get unitedstates.api.powerapps.com', 'request unitedstates.api.powerapps.com', 'get api.bap.microsoft.com', 'request api.bap.microsoft.com']);
  assert.deepEqual(engine.results, today.results, 'the refused URL and each failed request settle alike');
  assert.equal(today.results[0], engine.results[0]);
  assert.notEqual(today.results[0], 'answered');
});
// The epoch-hold lock cycle is allowed only where it encloses the exact offer's attempt at its synchronous port entry
// and is let go before that attempt reaches the socket. The synthetic run is one managed POST; each near miss moves one line.
test('an epoch hold is one lock cycle around exactly one port entry, released before that attempt is sent, and nothing near it', () => {
  const { epochHolds } = require('./helpers/route-parity.js');
  const LOCK = '<run>/app/.maker-workspace/managed-bindings.' + 'a'.repeat(64) + '.json.lock';
  const lock = '^<run>/app/\\.maker-workspace/managed-bindings\\.[0-9a-f]{64}\\.json\\.lock$';
  const write = { ev: 'mark', op: 'writeFileSync', path: LOCK, data: { text: '{}' } };
  const release = { ev: 'mark', op: 'rmSync', path: LOCK, recursive: false };
  const offer = { ev: 'offer', o: 1, call: 'post', url: THINGS };
  const send = { ev: 'send', op: `POST ${THINGS}`, call: 1, attempt: 1, offer: 1, method: 'POST', url: THINGS, node: true };
  const answer = { ev: 'answer', op: `POST ${THINGS}`, call: 1, attempt: 1, status: 204 };
  const store = { ev: 'mark', op: 'renameSync', path: LOCK.replace(/\.lock$/, ''), from: 'x.tmp' };
  const snapshot = (request = 'POST /api/data/v9.0/things') => ({ ev: 'port-snapshot', at: 'exit', pid: 1, ports: [{ attempts: [{ attempt: 1, offer: 1, request }] }] });
  // `at` is the count of lines written when the port was entered, the header being line 0.
  const run = (lines, at, extra = {}) => epochHolds([{ schema: 'synthetic' }, ...lines].map((l) => JSON.stringify(l)).join('\n'), [{ ev: 'port-entry', port: 1, attempt: 1, o: 1, at, ...extra }, extra.snapshot || snapshot()], { lock });
  const held = run([offer, write, release, send, answer], 3);
  assert.deepEqual(held, { holds: [{ acquire: 2, release: 3, port: 1, attempt: 1, offer: 1, request: 'POST /api/data/v9.0/things', send: 4 }], plain: 0, problems: [] });
  // Inside a view call the entry stands after the lines it holds.
  assert.deepEqual(run([offer, write, release, send, answer], 1, { held: 2 }).holds.length, 1);
  // A refusal hands nothing over: a hold with no send.
  assert.deepEqual(run([offer, write, release], 3, { snapshot: snapshot(null) }).holds.map((h) => h.send), [null]);
  // No lock, or a lock let go before the entry: no hold (the second is an ordinary cycle).
  assert.deepEqual(run([offer, send, answer], 1), { holds: [], plain: 0, problems: [] });
  assert.deepEqual(run([offer, write, release, send, answer], 4), { holds: [], plain: 1, problems: [] });
  // A second cycle beside the hold is one ordinary cycle more.
  assert.deepEqual(run([offer, write, release, write, release, send, answer], 5).plain, 1);
  // Held over the send and its answer, over a store write, or never released; two entries in one hold; the attempt sent
  // before its hold; another offer's send next; a request other than the attempt's.
  assert.match(run([offer, write, send, answer, release], 3).problems.join(), /spans 1 port entry and 2 other/);
  assert.match(run([offer, write, store, release, send, answer], 4).problems.join(), /spans 1 port entry and 1 other/);
  assert.match(run([offer, write, send, answer], 3).problems.join(), /never released/);
  const two = epochHolds([{ schema: 'synthetic' }, offer, write, release, send, answer].map((l) => JSON.stringify(l)).join('\n'),
    [{ ev: 'port-entry', port: 1, attempt: 1, o: 1, at: 3 }, { ev: 'port-entry', port: 1, attempt: 2, o: 1, at: 3 }, { ...snapshot(), ports: [{ attempts: [{ attempt: 1, offer: 1, request: 'POST /api/data/v9.0/things' }, { attempt: 2, offer: 1, request: null }] }] }], { lock });
  assert.match(two.problems.join(), /spans 2 port entries/);
  assert.match(run([offer, send, write, release, { ...send, offer: 1 }, answer], 4).problems.join(), /sent before its hold/);
  assert.match(run([offer, write, release, { ...send, offer: 2 }, answer], 3).problems.join(), /not the next Node send of its offer/);
  assert.match(run([offer, write, release, send, answer], 3, { snapshot: snapshot('POST /api/data/v9.0/others') }).problems.join(), /not the next Node send/);
  assert.match(run([offer, write, release, send, answer], 3, { snapshot: { ev: 'port-snapshot', at: 'exit', pid: 1, ports: [{ attempts: [] }] } }).problems.join(), /no attempt the ports recorded/);
});

// The classifier's own count of the allowed lock cycles (lockCyclesHeld): in a scenario an entry names, exactly the allowed holds and
// today's plain cycles plus the allowed plain ones; a scenario no entry names is not its business, and a run it was not given fails.
test('the allowed lock cycles are counted where they stand: the holds exactly, the plain cycles exactly, and never unchecked', () => {
  const { lockCyclesHeld } = require('./helpers/route-parity.js');
  const LOCK = '<run>/app/.maker-workspace/managed-bindings.' + 'a'.repeat(64) + '.json.lock';
  const lock = '^<run>/app/\\.maker-workspace/managed-bindings\\.[0-9a-f]{64}\\.json\\.lock$';
  const entry = (id, hold) => Object.freeze({ id, reason: 'a synthetic lock cycle the engine adds in one scenario', channel: 'marks', kind: 'engine-only', match: Object.freeze({ is: 'store-lock-cycle', folder: '<run>/app/.maker-workspace', lock, ...(hold ? { hold } : {}) }), bound: Object.freeze({ one: 1 }) });
  const entries = Object.freeze([entry('hold', true), entry('plain', false)]);
  const write = { ev: 'mark', op: 'writeFileSync', path: LOCK, data: { text: '{}' } };
  const release = { ev: 'mark', op: 'rmSync', path: LOCK, recursive: false };
  const send = { ev: 'send', op: `POST ${THINGS}`, call: 1, attempt: 1, offer: 1, method: 'POST', url: THINGS, node: true };
  const text = (lines) => [{ schema: 'synthetic' }, ...lines].map((l) => JSON.stringify(l)).join('\n');
  const evidence = [{ ev: 'port-entry', port: 1, attempt: 1, o: 1, at: 3 }, { ev: 'port-snapshot', at: 'exit', pid: 1, ports: [{ attempts: [{ attempt: 1, offer: 1, request: 'POST /api/data/v9.0/things' }] }] }];
  const offer = { ev: 'offer', o: 1, call: 'post', url: THINGS };
  const runs = (engine, today = []) => ({ todayText: text(today), engineText: text(engine), engineEvidence: evidence });
  assert.equal(lockCyclesHeld('one', runs([offer, write, release, send, write, release]), entries), null);
  assert.equal(lockCyclesHeld('one', runs([offer, write, release, send, write, release, write, release], [write, release]), entries), null);
  assert.equal(lockCyclesHeld('other', runs([offer, write, release, send]), entries), null);
  assert.match(lockCyclesHeld('one', runs([offer, write, release, send, write, release, write, release]), entries).why, /2 plain lock cycles, not today's 0 and the allowed 1/);
  assert.match(lockCyclesHeld('one', runs([offer, send, write, release, write, release]), entries).why, /around 0 port entries, not the allowed 1/);
  assert.match(lockCyclesHeld('one', runs([offer, write, send, release, write, release]), entries).why, /spans 1 port entry and 1 other/);
  assert.match(lockCyclesHeld('one', undefined, entries).why, /not checked/);
});

// THE ALIAS APOSTROPHE ON THE WIRE: the alias apostrophe the comparison allows is no difference in the bytes either route writes. Both real
// adapters — today's az client over nodeTransport, the engine's run transport over the write root's evidenced port — send each
// recorded target (today's form, raw apostrophes and all, as its port is handed it) to a loopback TLS peer that keeps each
// connection's raw head; the two request lines and Host headers must be byte for byte one. Each near miss feeds the engine side
// one change the entry must not cover; its bytes then differ from today's, and the entry, given those bytes, does not absorb them.
test('both real adapters write one request line and host for each allowed alias case, and every near miss differs on the wire and in the entry', async (t) => {
  const tls = require('node:tls');
  const { createAzHttpClient } = require('../lib/sdk-http-client.js');
  const { nodeTransport, evidencedEngineHttp, NODE_SOCKET_READING, LOCAL_MAX_BYTES } = require('../host/node-transport.js');
  const { createNodeUrl } = require('../host/node/url.js');
  const { createRunTransport } = require('../../engine/transport/run-transport.js');
  const { createCancelController } = require('../../engine/ports/cancel.js');
  const { dataverseOrigin } = require('../../engine/contract/dataverse-origin.js');
  const { createGateRun } = require('../../engine/gates/gate-run.js');
  const { READ_SESSION_SETTINGS } = require('../../engine/transport/read-policy.js');
  const { loopbackAgent } = require('./helpers/write-root-probe.js');
  const certificate = makeTestCertificate();
  const heads = [];
  const server = tls.createServer({ key: certificate.key, cert: certificate.cert }, (socket) => {
    let seen = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      if (seen === null) return;
      seen = Buffer.concat([seen, chunk]);
      const end = seen.indexOf('\r\n\r\n');
      if (end === -1) return;
      heads.push(seen.subarray(0, end).toString('latin1'));
      seen = null;
      socket.end('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 12\r\nConnection: close\r\n\r\n{"value":[]}');
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise((resolve) => { server.close(resolve); }));
  const now = () => Date.UTC(2031, 4, 6);
  const head = async (send) => {
    const before = heads.length;
    await send();
    assert.equal(heads.length, before + 1, 'one request reached the peer');
    const [line, ...fields] = heads[before].split('\r\n');
    return { line, host: fields.find((f) => /^host:/i.test(f)) };
  };
  const today = (url) => head(async () => {
    const agent = loopbackAgent(server.address().port, certificate);
    try {
      const client = createAzHttpClient(ORG, { getToken: () => 'token', request: nodeTransport(ORG, { agents: { https: agent } }).request, now, random: () => 0.5, sleep: async () => {} });
      await client.get(url);
    } finally { agent.destroy(); }
  });
  const engine = (url) => head(async () => {
    const agent = loopbackAgent(server.address().port, certificate);
    const { port } = evidencedEngineHttp(ORG, { identity: () => null, read: () => ({ token: null }) }, { agents: { https: agent } });
    const transport = createRunTransport({
      http: port, clock: { now, sleep: async () => {} }, entropy: { bytes: (n) => new Uint8Array(n) }, url: createNodeUrl(),
      cancel: createCancelController().signal, getToken: () => 'token', dataverseOrigin, target: ORG,
      makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: now() + 600_000,
      maxResponseBytes: LOCAL_MAX_BYTES, reading: NODE_SOCKET_READING, warn: () => {},
    });
    const gateRun = createGateRun({ issue: transport.claimGateIssuer() });
    const session = transport.openSession({ admitSend: () => {}, report: () => {}, gate: gateRun.connection('dataverse') }, READ_SESSION_SETTINGS['app.read'].local);
    try { await gateRun.views({ clients: { dataverse: session.client } }).dataverse.get(url); } finally { await session.close(); agent.destroy(); }
  });
  const ORG_CALL = `${ORG}/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=`;
  const FORMS = `${ORG}/api/data/v9.0/systemforms/Microsoft.Dynamics.CRM.RetrieveFilteredForms(EntityLogicalName=@e,FormType=@t,User=@u)?`;
  const USER = "{'@odata.id':'systemusers(11111111-0000-4000-8000-000000000003)'}";
  const cases = {
    'configuration-create-401': [`${ORG_CALL}Microsoft.Dynamics.CRM.EndpointAccessType'Default'`,
      'GET /api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType%27Default%27 HTTP/1.1'],
    'build-captions-inline': [`${FORMS}@e='contoso_project'&@t=2&@u=${USER}`,
      'GET /api/data/v9.0/systemforms/Microsoft.Dynamics.CRM.RetrieveFilteredForms(EntityLogicalName=@e,FormType=@t,User=@u)?@e=%27contoso_project%27&@t=2&@u={%27@odata.id%27:%27systemusers(11111111-0000-4000-8000-000000000003)%27} HTTP/1.1'],
  };
  const sentAs = (line) => `${ORG}${line.split(' ')[1]}`;
  const host = 'Host: contoso.crm.dynamics.com';
  for (const [scenario, [recorded, expected]] of Object.entries(cases)) {
    const a = await today(recorded);
    const b = await engine(recorded);
    assert.deepEqual([a, b], [{ line: expected, host }, { line: expected, host }], scenario);
    // The engine's bytes are what its side records; the entry takes exactly that pair, once.
    const r = classed(scenario, 'wire', [wire('GET', recorded)], [wire('GET', sentAs(b.line))]);
    assert.ok(clean(r), JSON.stringify(r.left));
    assert.deepEqual(r.absorbed, { 'alias-apostrophe-encoding': 1 }, scenario);
  }
  const near = {
    'another enum value': ['configuration-create-401', `${ORG_CALL}Microsoft.Dynamics.CRM.EndpointAccessType'Default'`, `${ORG_CALL}Microsoft.Dynamics.CRM.EndpointAccessType'Internal'`],
    'the alias name quoted': ['configuration-create-401', `${ORG_CALL}Microsoft.Dynamics.CRM.EndpointAccessType'Default'`, `${ORG_CALL.replace('?@p1=', '?%40p1=')}Microsoft.Dynamics.CRM.EndpointAccessType'Default'`],
    'a doubly encoded apostrophe': ['configuration-create-401', `${ORG_CALL}Microsoft.Dynamics.CRM.EndpointAccessType'Default'`, `${ORG_CALL}Microsoft.Dynamics.CRM.EndpointAccessType%2527Default%2527`],
    'another user': ['build-captions-inline', `${FORMS}@e='contoso_project'&@t=2&@u=${USER}`, `${FORMS}@e='contoso_project'&@t=2&@u=${USER.replace('0003', '0004')}`],
    'a plus for a space': ['build-captions-inline', `${FORMS}@e='contoso project'&@t=2&@u=${USER}`, `${FORMS}@e='contoso+project'&@t=2&@u=${USER}`],
    'the aliases reordered': ['build-captions-inline', `${FORMS}@e='contoso_project'&@t=2&@u=${USER}`, `${FORMS}@t=2&@e='contoso_project'&@u=${USER}`],
    'an escaped delimiter decoded': ['build-captions-inline', `${FORMS}@e='contoso%26project'&@t=2&@u=${USER}`, `${FORMS}@e='contoso&project'&@t=2&@u=${USER}`],
    'the literal form type quoted': ['build-captions-inline', `${FORMS}@e='contoso_project'&@t=2&@u=${USER}`, `${FORMS}@e='contoso_project'&@t='2'&@u=${USER}`],
  };
  for (const [name, [scenario, recorded, changed]] of Object.entries(near)) {
    const a = await today(recorded);
    const b = await engine(changed);
    assert.equal(a.host, b.host, name);
    assert.notEqual(a.line, b.line, `${name}: the bytes differ`);
    assert.ok(!clean(classed(scenario, 'wire', [wire('GET', recorded)], [wire('GET', sentAs(b.line))])), `${name}: the entry does not take it`);
  }
});
// THE PLAN AND PREVIEW CONTROLS, beside the parity matrix's 18 plan recordings and adding none: the representative scenario's own spec,
// seed and answers, run through the real entry in fresh children once per route, varying only the parity preload. A plan (no `--apply`)
// and a live `--preview-push` go to the plan host on the product's own selection (host/build-plan-host.js): each succeeds with today's
// output, sends nothing but reads, every one through the plan host's one port, and never constructs today's ambient build or az client.
const PLAN_PREVIEW = { plan: [], preview: ['--preview-push'] };
async function planPreviewPair(t, mode) {
  const { SCENARIOS } = require('./record-route-oracle.js');
  const expected = readFixture(path.join(ORACLE, 'build', 'cold-representative.jsonl'));
  const base = JSON.parse(expected.slice(0, expected.indexOf('\n')));
  const argv = ['--env', base.inputs.environment, '--spec', '@app-spec.json', '--non-interactive', ...PLAN_PREVIEW[mode]];
  const runs = {};
  for (const route of ['today', 'engine']) {
    const header = JSON.parse(JSON.stringify(base));
    header.inputs.argv = argv;
    const run = await recorder.runEntry({ header, mode: 'record', workDir: tempDir(t, `parity-${mode}-${route}`), scenarioModule: path.join(SCENARIOS, 'build', 'scenarios.js'), preloads: route === 'engine' ? [PRELOAD] : [], buildRoute: route === 'engine' ? null : 'ambient' });
    runs[route] = { text: recorder.oracleLines(header, run), witness: witnessOf(run.dirs.work) };
  }
  return runs;
}

test('on the product\'s own selection a plan and a live preview through the real entry run on the plan host: today\'s output, every read through its one port, and none of today\'s client', { skip, timeout: 300000 }, async (t) => {
  const outputs = {};
  const eventsOf = (text) => text.split('\n').filter(Boolean).slice(1).map((l) => JSON.parse(l));
  const sendsOf = (events) => events.filter((e) => e.ev === 'send').map((e) => { const u = new URL(e.url); return `${e.method} ${u.pathname}${u.search}`; });
  for (const mode of Object.keys(PLAN_PREVIEW)) {
    const { today, engine } = await planPreviewPair(t, mode);
    assert.deepEqual(witnessProblems(engine.witness, { apply: false, selects: true }), [], `${mode}: the witness of a control`);
    assert.deepEqual(engine.witness.selections.map((x) => [x.named, x.route]), [[false, 'plan']], `${mode}: selected onto the plan host, handed none`);
    assert.deepEqual(engine.witness.ambient, { clients: 0, builds: 0 }, `${mode}: today's ambient build and az client are never made`);
    const [todayEvents, engineEvents] = [eventsOf(today.text), eventsOf(withoutWitness(engine.text))];
    // The same reads, in the same order, and on the plan route every one went through the plan host's port.
    assert.deepEqual(sendsOf(engineEvents), sendsOf(todayEvents), `${mode}: the reads`);
    assert.deepEqual(engine.witness.ports.map((p) => p.requests), [sendsOf(todayEvents)], `${mode}: every read through the one port`);
    for (const ev of ['stdout', 'stderr', 'end']) {
      assert.deepEqual(engineEvents.filter((e) => e.ev === ev), todayEvents.filter((e) => e.ev === ev), `${mode}: ${ev}`);
    }
    assert.deepEqual(todayEvents.filter((e) => e.ev === 'end'), [{ ev: 'end', status: 0 }], `${mode}: success`);
    const sends = todayEvents.filter((e) => e.ev === 'send');
    assert.ok(sends.length > 0 && sends.every((e) => e.method === 'GET'), `${mode}: live reads only`);
    assert.equal(engineEvents.filter((e) => e.ev === 'unexpected').length, 0, `${mode}: every read answered`);
    const out = JSON.parse(todayEvents.filter((e) => e.ev === 'stdout').map((e) => e.text).join(''));
    assert.deepEqual([out.ok, out.dryRun, out.livePlan], [true, true, true], mode);
    outputs[mode] = out;
  }
  // Each is its own command: the preview prints the push preview the plan does not, over the same plan.
  assert.deepEqual([Object.keys(outputs.plan), Object.keys(outputs.preview)], [['ok', 'dryRun', 'livePlan', 'plan', 'planItems'], ['ok', 'dryRun', 'livePlan', 'plan', 'planItems', 'pushPreview']]);
  assert.deepEqual(outputs.preview.plan, outputs.plan.plan);
  assert.equal(outputs.preview.pushPreview.ok, true);
});
// THE RUNNER (record-route-parity.js runParity) over stand-in runs: every scenario is a row, a refused run is a row of its own
// and stops the run, two engine runs that differ are told, and a matrix that lost a scenario is refused before anything runs.
test('the parity runner gives every scenario a row, stops on a refused or unsteady run, and refuses a matrix that lost a scenario', async (t) => {
  const { runParity, MATRIX } = require('./record-route-parity.js');
  const work = tempDir(t, 'parity-runner');
  const matrix = (op) => Array.from({ length: MATRIX[op] }, (_, i) => `${op}-${i + 1}`);
  const ok = { text: '', evidence: [], problems: [] };
  const recorded = [];
  const record = async (o) => { recorded.push(`${o.route}:${o.scenario}`); return o.scenario === 'data-2' && o.route === 'engine' ? { ...ok, problems: ['requests no rule answered: GET x'] } : o.scenario === 'data-3' && o.route === 'today' ? { ...ok, problems: ['the evidence sidecar changed today\'s recording'] } : ok; };
  const seen = {};
  const classify = (op, scenario) => {
    seen[scenario] = (seen[scenario] || 0) + 1;
    const base = { left: {}, absorbed: {}, over: [], channels: { wire: ['a'] } };
    if (scenario === 'build-2') return { ...base, absorbed: { 'content-length': 3 } };
    if (scenario === 'build-3') return { ...base, left: { wire: [['+', 'GET y']] } };
    if (scenario === 'verify-1') return { ...base, channels: { wire: [seen[scenario] % 2 ? 'a' : 'b'] } };
    return base;
  };
  const run = await runParity({ work, record, classify, names: matrix, concurrency: 3 });
  assert.equal(run.rows.length, Object.values(MATRIX).reduce((n, k) => n + k, 0));
  const by = Object.fromEntries(run.rows.map((r) => [r.scenario, r]));
  assert.deepEqual([by['build-1'].class, by['build-2'].class, by['build-2'].entries, by['build-3'].class], ['identical', 'allowed', ['content-length'], 'difference']);
  assert.match(by['build-3'].first, /^wire: /);
  assert.deepEqual([by['data-2'].class, by['data-3'].class, by['verify-1'].class], ['refused', 'refused', 'nondeterministic']);
  assert.match(by['data-2'].first, /engine run 1: requests no rule answered/);
  assert.match(by['data-3'].first, /today: the evidence sidecar/);
  assert.deepEqual(run.stopped.map((r) => r.scenario).sort(), ['build-3', 'data-2', 'data-3', 'verify-1']);
  // Each scenario once on today's route and twice on the engine's, unless a run refused.
  assert.equal(recorded.filter((r) => r === 'engine:build-1').length, 2);
  assert.deepEqual(recorded.filter((r) => r.endsWith(':data-3')), ['today:data-3']);
  // A failed run is a refused row, not a skipped one; a scenario module that lost one is refused before any run.
  const thrown = await runParity({ work, record: async (o) => { if (o.scenario === 'build-4') throw new Error('the child died'); return ok; }, classify, names: matrix, only: ['build-4', 'build-1'], times: 1 });
  assert.deepEqual(thrown.rows.map((r) => [r.scenario, r.class]), [['build-1', 'identical'], ['build-4', 'refused']]);
  await assert.rejects(runParity({ work, record, classify, names: (op) => matrix(op).slice(op === 'build' ? 1 : 0) }), /build has 75 scenarios, not 76/);
  await assert.rejects(runParity({ work, record, classify, names: matrix, only: ['build-99'] }), /no such scenario: build-99/);
  // The named-ambient check: every run is today's, held to its recording with no class (a changed recording is a difference, any
  // other problem refused); the default run records today's route once and the engine's `times` times.
  const routes = [];
  const routeRecord = async (o) => { routes.push(o.route); return o.scenario === 'build-2' && o.route === 'today' ? { ...ok, problems: ['the evidence sidecar changed today\'s recording'] } : o.scenario === 'build-3' ? { ...ok, problems: ['the run failed'] } : ok; };
  await runParity({ work, record: routeRecord, classify, names: matrix, only: ['build-1'], times: 2 });
  assert.deepEqual(routes, ['today', 'engine', 'engine']);
  routes.length = 0;
  let classified = 0;
  const r = await runParity({ work, record: routeRecord, classify: (...args) => { classified += 1; return classify(...args); }, names: matrix, only: ['build-1', 'build-2', 'build-3'], times: 2, namedAmbient: true });
  assert.deepEqual(r.rows.map((x) => x.class), ['identical', 'difference', 'refused']);
  assert.equal(classified, 0, 'no class is applied');
  assert.deepEqual([routes.length, new Set(routes)], [4, new Set(['today'])]);
  // Over the whole matrix as well: a check that applies no class has no entry to call dead.
  const whole = await runParity({ work, record: async () => ok, classify, names: matrix, times: 1, namedAmbient: true, concurrency: 8 });
  assert.deepEqual([whole.rows.filter((x) => x.class !== 'identical'), whole.dead], [[], []], 'no class is applied, so none is dead');
  const wholeDefault = await runParity({ work, record: async () => ok, classify, names: matrix, times: 1, concurrency: 8 });
  assert.ok(wholeDefault.dead.length && !wholeDefault.dead.includes('content-length'), 'the default run still tells each entry that absorbed nothing');
  const oneOperation = await runParity({ work, record: async () => ok, classify, names: matrix, operations: ['plan'], times: 1, concurrency: 8 });
  assert.deepEqual([oneOperation.rows.length, oneOperation.dead], [MATRIX.plan, []], 'a run of some operations is a slice: no entry is dead for it');
  const { recordScenario } = require('./record-route-parity.js');
  await assert.rejects(recordScenario({ operation: 'build', scenario: 'cold-representative', route: 'ambient', work }), /a route is 'engine' or 'today'/);
  assert.ok(!fs.readdirSync(work).length, 'each scenario\'s work folder is removed after it');
});

// An apply on the product's own selection must have been selected onto the engine: a selection that moved back to the ambient route
// leaves it there, and the run is refused for that, not only for what the move changed in its recording. A killed apply leaves
// no witness to read, and an entry that chooses no build route selects nothing; neither is refused for it.
test('on the engine route an apply selected onto another route is refused; a killed apply and an entry that selects no host are not', async (t) => {
  const { runParity, MATRIX } = require('./record-route-parity.js');
  const work = tempDir(t, 'parity-selected');
  const matrix = (op) => Array.from({ length: MATRIX[op] }, (_, i) => `${op}-${i + 1}`);
  const header = (entry, argv) => ({ source: { entry }, inputs: { argv } });
  const apply = header('scripts/build-model-app.js', ['--apply']);
  const witness = (route) => ({ ports: [], selections: route ? [{ route }] : [] });
  const runs = { 'build-1': [apply, witness('engine')], 'build-2': [apply, witness('ambient')], 'build-3': [apply, null], 'verify-1': [header('scripts/verify-model-app.js', []), witness(null)] };
  const record = async (o) => ({ text: '', evidence: [], problems: [], header: runs[o.scenario][0], witness: o.route === 'engine' ? runs[o.scenario][1] : null });
  const classify = () => ({ left: {}, absorbed: {}, over: [], channels: {} });
  const { rows } = await runParity({ work, record, classify, names: matrix, only: Object.keys(runs), times: 1 });
  assert.deepEqual(rows.map((r) => [r.scenario, r.class, r.selected || null]), [['build-1', 'identical', 'engine'], ['build-2', 'refused', null], ['build-3', 'identical', 'none'], ['verify-1', 'identical', 'none']]);
  assert.equal(rows[1].first, 'engine run 1: the apply was selected onto the ambient route, not the engine route');
});

// The fixed live slice the CI job runs: the representative build, one `--stage data` apply, one build with `--verify`, and a fault. Each
// must record on both routes and be identical or allowed; the plan control is the one beside them (planPreviewPair above).
const LIVE_SLICE = ['cold-representative', 'stage-cold', 'build-captions-inline', 'configuration-create-503'];
test('on the product\'s own selection the fixed live slice records on both routes, the same twice on the engine\'s', { skip, timeout: 600000 }, async (t) => {
  const { runParity } = require('./record-route-parity.js');
  const { rows, stopped } = await runParity({ only: LIVE_SLICE, times: 2, work: tempDir(t, 'parity-slice') });
  assert.equal(rows.length, LIVE_SLICE.length);
  assert.deepEqual(rows.filter((r) => ['refused', 'nondeterministic'].includes(r.class)), [], 'every run records, the same twice');
  assert.deepEqual(stopped.map((r) => `${r.operation}/${r.scenario} ${r.class}: ${r.first}`), [], 'each is identical or allowed');
  assert.deepEqual(rows.map((r) => r.selected), LIVE_SLICE.map(() => 'engine'), 'each apply was selected onto the engine');
});

// The engine route mints each workflow-effect dispatch token as a version-4 UUID from one sixteen-byte draw
// (engine/transport/run-transport.js newToken); the parity sidecar witnesses each such mint, so the comparator renames exactly those
// values. On the refused activation the reservation then compares byte for byte: `used` 1875 on both routes, nothing allowed for it.
test('the refused activation\'s dispatch tokens are each a witnessed mint, and its store compares exactly with 1875 bytes used', { timeout: 120000 }, async (t) => {
  const { runParity, classifyRun } = require('./record-route-parity.js');
  const work = tempDir(t, 'parity-mint');
  const seen = [];
  const { rows } = await runParity({ only: ['workflow-rule-activation-refused'], times: 1, work, classify: (...args) => { const r = classifyRun(...args); seen.push({ engine: args[3], r }); return r; } });
  assert.equal(rows.length, 1);
  assert.equal(seen.length, 1);
  const [{ engine, r }] = seen;
  const mints = engine.evidence.filter((e) => e.ev === 'mint');
  assert.ok(mints.length >= 1, 'a dispatch was minted');
  for (const m of mints) assert.match(m.value, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const slots = engine.text.match(/dispatchToken\\*"\s*:\s*\\*"[^"\\]+/g) || [];
  assert.ok(slots.length >= 1);
  for (const slot of slots) assert.ok(mints.some((m) => slot.endsWith(m.value)), `a dispatch token no mint drew: ${slot}`);
  assert.equal('durable' in r.left, false, 'the store compares exactly');
  assert.ok(r.channels.durable.some((d) => /\\*"used\\*": 1875\b/.test(d)), 'the reservation ends at 1875 bytes used');
});

// A recorded engine run rebuilt from its lines in a new order (each given by its original index), each port entry moved to stand
// before the first line it stood before that is still there.
const rebuilt = (engine, order) => {
  const lines = engine.text.split('\n').filter(Boolean);
  const at = (old) => { const k = order.findIndex((o) => o >= old); return k === -1 ? order.length : k; };
  return { ...engine, text: order.map((o) => lines[o]).join('\n') + '\n', evidence: engine.evidence.map((e) => (e.ev === 'port-entry' && Number.isInteger(e.at) ? { ...e, at: at(e.at) } : e)) };
};

// The classifier itself holds every scenario an allowed lock cycle names to its epoch holds: a recorded engine run with one hold
// removed, with a hold's lock released only after its attempt was sent, or only after that send's answer, is a difference, not an
// allowance, though each still has a lock cycle the entry's bound would absorb. The recorded run itself is allowed. The managed
// run is a rebuild that sends a view create again after it was proved absent (four holds); the run whose view create loses its
// answer no longer re-sends it and stops after one hold, so its recording is not the one held here.
test('a recorded run with a hold removed, or a lock released after its send or its answer, is a difference', { skip, timeout: 300000 }, async (t) => {
  const { runParity, classifyRun } = require('./record-route-parity.js');
  const { epochHolds } = require('./helpers/route-parity.js');
  const ALLOWED = require('./fixtures/route-parity/allow-list.js');
  const { lock } = ALLOWED.find((e) => e.id === 'epoch-hold-lock-cycle').match;
  const work = tempDir(t, 'parity-hold-corrupt');
  const seen = [];
  await runParity({ only: ['workflow-rule-new', 'managed-create-resumed'], times: 1, work, classify: (...args) => { const r = classifyRun(...args); seen.push({ args, r }); return r; } });
  assert.equal(seen.length, 2);
  const corruptions = {
    'one hold removed': [/holds its lock around \d+ port entries, not the allowed/, (lines, h) => lines.map((_, i) => i).filter((i) => ![h.acquire - 1, h.acquire, h.release].includes(i))],
    'released after its send': [/engine: the lock held from line \d+ to line \d+ spans 1 port entry and 1 other/, (lines, h) => { const o = lines.map((_, i) => i).filter((i) => i !== h.release); o.splice(o.indexOf(h.send) + 1, 0, h.release); return o; }],
    'released after its answer': [/engine: the lock held from line \d+ to line \d+ spans 1 port entry and [2-9] other/, (lines, h) => {
      const sent = JSON.parse(lines[h.send]);
      const answer = lines.findIndex((l, i) => i > h.send && (() => { const x = JSON.parse(l); return x.ev === 'answer' && x.op === sent.op && x.call === sent.call && x.attempt === sent.attempt; })());
      assert.ok(answer > h.send);
      const o = lines.map((_, i) => i).filter((i) => i !== h.release); o.splice(o.indexOf(answer) + 1, 0, h.release); return o;
    }],
  };
  for (const { args: [operation, scenario, today, engine, entries], r } of seen) {
    assert.deepEqual(r.left, {}, `${scenario} as recorded is allowed`);
    const lines = engine.text.split('\n').filter(Boolean);
    const { holds } = epochHolds(engine.text, engine.evidence, { lock });
    const h = holds[holds.length - 1];
    assert.equal(JSON.parse(lines[h.acquire - 1]).op, 'mkdirSync');
    for (const [name, [why, corrupt]] of Object.entries(corruptions)) {
      const got = classifyRun(operation, scenario, today, rebuilt(engine, corrupt(lines, h)), entries);
      assert.match((got.left.lockCycles || {}).why || '', why, `${scenario}, ${name}: ${JSON.stringify(got.left).slice(0, 300)}`);
    }
  }
});

// A count the allow-list froze is exact, not a ceiling: a recorded inventory run whose engine builds one compat client instead of its
// two, or none, is a difference, though each client it does build is one the entry would absorb. The recorded run is allowed.
test('a recorded run with a compat client fewer than the frozen count is a difference', { skip, timeout: 300000 }, async (t) => {
  const { runParity, classifyRun } = require('./record-route-parity.js');
  const work = tempDir(t, 'parity-exact');
  const seen = [];
  await runParity({ only: ['configuration-create-401'], times: 1, work, classify: (...args) => { const r = classifyRun(...args); seen.push({ args, r }); return r; } });
  const [{ args: [operation, scenario, today, engine, entries], r }] = seen;
  assert.deepEqual([r.left, r.absorbed['compat-origin-transport']], [{}, 2]);
  const lines = engine.text.split('\n').filter(Boolean);
  const compat = lines.map((l, i) => [JSON.parse(l), i]).filter(([x]) => x.ev === 'transport' && /^https:\/\/(api\.bap|unitedstates\.api\.powerapps)/.test(x.environment)).map(([, i]) => i);
  assert.equal(compat.length, 2);
  for (const drop of [[compat[1]], compat]) {
    const got = classifyRun(operation, scenario, today, rebuilt(engine, lines.map((_, i) => i).filter((i) => !drop.includes(i))), entries);
    assert.match((got.left.exact || {}).why || '', new RegExp(`compat-origin-transport absorbed ${2 - drop.length}, not its frozen 2`), JSON.stringify(got.left).slice(0, 300));
  }
});

// The live runner exists only to run route-parity.live.js, whose tests all skip when the route oracle's recordings are missing, and
// node:test passes a run whose tests all skipped. So the runner fails then, starting nothing; with the recordings it runs the file once.
test('the live parity runner fails, starting nothing, when its recordings are missing, and otherwise runs its one file', () => {
  const { main } = require('./run-route-parity-live.js');
  const calls = [];
  const run = (files) => { calls.push(files); return { status: 0, left: [], made: [], kept: [], azCalls: [] }; };
  let said = '';
  assert.equal(main({ skipReason: 'route-oracle recordings are not installed', run, write: (text) => { said += text; } }), 1);
  assert.deepEqual(calls, []);
  assert.match(said, /FAIL {2}every live test would be skipped: route-oracle recordings are not installed/);
  said = '';
  assert.equal(main({ skipReason: false, run, write: (text) => { said += text; } }), 0);
  assert.deepEqual(calls, [[path.join('scripts', 'tests', 'route-parity.live.js')]]);
  assert.match(said, /PASS {2}route parity, live/);
});

test('settled-header-name-case: a settled value re-recorded below the bridge differs from the above-socket one in header-name case only', () => {
  const { settledHeaderNameCase, RERECORD_CLASSES } = require('./helpers/route-parity.js');
  assert.equal(RERECORD_CLASSES['settled-header-name-case'], settledHeaderNameCase);
  const value = (headers, body = { value: [] }, status = 200) => JSON.stringify({ status, headers, body });
  const before = value({ 'Content-Type': 'application/json; odata.metadata=minimal', 'OData-Version': '4.0', ETag: 'W/"7"' });
  // The positive witness: the names lower-cased as Node's parser gives them, and nothing else moved. A value with no headers or
  // already lower-case is its own witness.
  assert.equal(settledHeaderNameCase(before, value({ 'content-type': 'application/json; odata.metadata=minimal', 'odata-version': '4.0', etag: 'W/"7"' })), true);
  assert.equal(settledHeaderNameCase(value({}), value({})), true);
  // Near misses: a value, a name beyond its case, the order, a header gained or lost, two names one fold, the body or status.
  const misses = {
    'a header value': value({ 'content-type': 'application/json; odata.metadata=minimal', 'odata-version': '4.01', etag: 'W/"7"' }),
    'a value whose case moved': value({ 'content-type': 'Application/json; odata.metadata=minimal', 'odata-version': '4.0', etag: 'W/"7"' }),
    'a name beyond its case': value({ 'content_type': 'application/json; odata.metadata=minimal', 'odata-version': '4.0', etag: 'W/"7"' }),
    'the order': value({ 'odata-version': '4.0', 'content-type': 'application/json; odata.metadata=minimal', etag: 'W/"7"' }),
    'a header lost': value({ 'content-type': 'application/json; odata.metadata=minimal', 'odata-version': '4.0' }),
    'a header gained': value({ 'content-type': 'application/json; odata.metadata=minimal', 'odata-version': '4.0', etag: 'W/"7"', 'content-length': '12' }),
    'the body': value({ 'content-type': 'application/json; odata.metadata=minimal', 'odata-version': '4.0', etag: 'W/"7"' }, { value: [1] }),
    'the status': value({ 'content-type': 'application/json; odata.metadata=minimal', 'odata-version': '4.0', etag: 'W/"7"' }, { value: [] }, 204),
    'not a value': 'undefined',
  };
  for (const [what, after] of Object.entries(misses)) assert.equal(settledHeaderNameCase(before, after), false, what);
  assert.equal(settledHeaderNameCase(value({ ETag: 'W/"7"', etag: 'W/"7"' }), value({ etag: 'W/"7"' })), false, 'two names one fold');
});
