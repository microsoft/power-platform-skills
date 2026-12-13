'use strict'; // @test area=hosts layer=entry kind=guard
// The command line's Dataverse requests go out on the Node http adapter (scripts/host/node-transport.js), which each entry
// script hands to the clients it makes. This holds that for every entry script a recorded run exercises — the script-output
// recordings (golden/cli-*.json) and the lifecycle trails (helpers/lifecycle-harness.js) — so such a run does not send
// some requests on one socket and the rest on the other. What still uses the built-in socket (host/dataverse-auth.js
// makeRequest) is the shrink-only list in architecture-baselines/builtin-socket.json, every entry of it in scripts/lib.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const arch = require('./helpers/architecture');

const ROOT = arch.PLUGIN_ROOT;
const SCRIPTS = path.join(ROOT, 'scripts');
const SUITE_TESTS = path.join(require('./helpers/plugin-root.js').TESTS_ROOT, 'scripts', 'tests');
// How long one entry-script child may run before it is ended (see runRecordedCase): a hang guard sized for a loaded host.
const CASE_HANG_GUARD_MS = 120000;

// A name that makes, or asks a library to make, a client that sends to Dataverse.
// Entry scripts byte-copied into the PCF plugin (scripts/validate-plugin-copies.js): PCF does not compose the Node socket, so
// the script stays whole on the built-in socket — one process, one socket — and is listed in builtin-socket.json with its reason.
const PCF_COPIES = new Set(['scripts/check-auth.js']);

const SENDERS = new Set([
  'createAzHttpClient', 'dataverseRequest', 'makeGenpageSdk', 'withThrowawaySdk', 'throwawaySdk', 'sdkFirst',
  'preflightAuth', 'readConnections', 'readProvisionedLanguages', 'readOrgLanguageCode', 'createMakerSdk',
]);

function recordedEntries() {
  const fromGoldens = fs.readdirSync(path.join(SUITE_TESTS, 'golden'))
    .filter((f) => /^cli-.+\.json$/.test(f))
    .map((f) => f.slice('cli-'.length, -'.json'.length));
  // The harness requires the entries it drives in-process: require('../../../../../../plugins/model-apps/scripts/verify-model-app.js').
  // The build it takes through one test helper beside it (require('./build-host-for-test.js'), which hands buildModelApp a default
  // runner and requires '../../../../../../plugins/model-apps/scripts/build-model-app.js' itself), so a helper the harness requires is
  // read one hop deep for the entries it requires in turn. Both sit in helpers/, so each relative require is resolved from there and
  // counts when it lands on a file directly under the plugin's scripts/.
  const HELPERS = path.join(SUITE_TESTS, 'helpers');
  const harnessRequires = arch.scanSource(fs.readFileSync(path.join(HELPERS, 'lifecycle-harness.js'), 'utf8')).requires.map((r) => r.spec);
  const viaHelpers = harnessRequires
    .map((spec) => /^\.\/([^/]+\.js)$/.exec(spec))
    .filter(Boolean)
    .flatMap((m) => arch.scanSource(fs.readFileSync(path.join(HELPERS, m[1]), 'utf8')).requires.map((r) => r.spec));
  const fromTrails = [...new Set([...harnessRequires, ...viaHelpers]
    .filter((spec) => spec.startsWith('.'))
    .map((spec) => /^([^/\\]+)\.js$/.exec(path.relative(SCRIPTS, path.resolve(HELPERS, spec))))
    .filter(Boolean)
    .map((m) => m[1]))];
  return { fromGoldens, fromTrails, all: [...new Set([...fromGoldens, ...fromTrails])].filter((n) => fs.existsSync(path.join(SCRIPTS, `${n}.js`))).sort() };
}

test('the lifecycle trails drive entry scripts this test reads', () => {
  const { fromTrails } = recordedEntries();
  for (const name of ['build-model-app', 'verify-model-app', 'download-model-app', 'teardown-model-app']) assert.ok(fromTrails.includes(name), name);
});

test('no entry script sends on the built-in socket: every remaining site is in scripts/lib', () => {
  const sites = Object.keys(arch.measures['builtin-socket']().groups.sites);
  assert.ok(sites.length > 0, 'the measure reads the tree');
  const inEntries = sites.filter((key) => /^scripts\/[^/]+\.js -> /.test(key) && !PCF_COPIES.has(key.split(' -> ')[0]));
  assert.deepEqual(inEntries, []);
});

test('an entry kept on the built-in socket is one PCF still ships byte for byte, and it composes neither socket choice by halves', () => {
  for (const rel of PCF_COPIES) {
    const ours = fs.readFileSync(path.join(ROOT, rel));
    const pcf = path.join(ROOT, '..', 'pcf', rel);
    assert.ok(fs.existsSync(pcf) && ours.equals(fs.readFileSync(pcf)), ` is no longer a PCF copy: move it to the Node socket`);
    const src = ours.toString('utf8');
    assert.equal(arch.scanSource(src).requires.some((r) => /host\/node-transport/.test(r.spec)), false, ` sends on one socket only`);
  }
});

// The Node socket's composers (host/node-transport.js): nodeTransport(env), handed to the clients an entry script makes, or
// processSocket(), the process socket handed to the engine's root, which makes the run's one client over it (teardown-model-app.js
// --apply, the engine route only).
const COMPOSERS = new Set(['nodeTransport', 'processSocket']);

test('every recorded entry script that makes a Dataverse client composes the Node socket itself', () => {
  const missing = [];
  for (const name of recordedEntries().all) {
    const src = fs.readFileSync(path.join(SCRIPTS, `${name}.js`), 'utf8');
    const sends = arch.tokenize(src).some((t) => t.type === 'name' && SENDERS.has(t.value));
    if (!sends || PCF_COPIES.has(`scripts/${name}.js`)) continue;
    // Required AND used: called (configuration-recovery.js calls it on the inline require) or, past its import, handed on as the
    // composer (connector.js) — a dead import composes nothing. Whether what it makes reaches every client is the dispatch spy's to
    // show, below.
    const tokens = arch.tokenize(src);
    const at = tokens.flatMap((t, i) => (t.type === 'name' && COMPOSERS.has(t.value) ? [i] : []));
    const used = at.length > 1 || at.some((i) => tokens[i + 1] && tokens[i + 1].value === '(');
    const composes = used && arch.scanSource(src).requires.some((r) => /^\.\/host\/node-transport(\.js)?$/.test(r.spec));
    if (!composes) missing.push(`scripts/${name}.js`);
  }
  assert.deepEqual(missing, [], 'require ./host/node-transport.js and hand nodeTransport(env) to the clients the script makes (or processSocket() to the engine root)');
});

// The test runner was a recorded entry script while it sat in the plugin's scripts/ (golden/cli-run-tests.json); it is the suite's
// now (evals/model-apps/suite/scripts/run-tests.js), and it is still held to what that check proved of it: it makes no Dataverse
// client, so it has no socket to choose.
test('the suite\'s test runner makes no Dataverse client and composes no socket', () => {
  const runner = fs.readFileSync(path.join(SUITE_TESTS, '..', 'run-tests.js'), 'utf8');
  assert.ok(runner.includes('runPluginSuite'), 'the runner is read');
  assert.equal(arch.tokenize(runner).some((t) => t.type === 'name' && (SENDERS.has(t.value) || COMPOSERS.has(t.value))), false, 'it names no sender or composer');
  assert.equal(arch.scanSource(runner).requires.some((r) => /node-transport|dataverse-auth|sdk-http-client|maker-sdk/.test(r.spec)), false, 'it requires no transport');
});

// ---- What an entry script actually sends on: real child processes, a dispatch spy (helpers/socket-spy-preload.js) --------------

const https = require('node:https');
const { execFile, spawn } = require('node:child_process');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { makeTestCertificate } = require('./helpers/test-certificate.js');
const { installFakePac, envWithOnlyOnPath } = require('./helpers/fake-pac.js');

const SPY = path.join(SUITE_TESTS, 'helpers', 'socket-spy-preload.js');
const CONTOSO = 'https://contoso.crm.dynamics.com';
// A JWT-shaped synthetic token (not a credential): what the fake `az` prints.
const SYNTHETIC_TOKEN = [
  Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
  Buffer.from('{"aud":"synthetic","exp":4102444800}').toString('base64url'),
  'synthetic-signature-not-a-credential',
].join('.');

// A fake environment on loopback over TLS, with a certificate made for the test (every request answered 200 with a small JSON body), a fake `az` alone on PATH, and a runner
// that starts an entry script with the spy and answers what it sent and on which socket.
// `hangGuardMs`: how long one child may run (CASE_HANG_GUARD_MS; the guard's own test shortens it). A child the guard ends is a failure, reported
// after it is reaped, with the script and its case: what it sent before it hung is never read as a result.
async function spiedMachine({ hangGuardMs = CASE_HANG_GUARD_MS } = {}) {
  const dir = makeTempDir('ma-entry-socket-');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const az = installFakePac(bin, { name: 'az', responses: [{ match: ['account', 'get-access-token', '--resource', CONTOSO], stdout: `${SYNTHETIC_TOKEN}\n` }] });
  const received = [];
  const certificate = makeTestCertificate();
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      // A request for `odd_headers` is answered with header names Node's own merged object handles its own way as well.
      const odd = req.url.includes('odd_headers') ? ['__proto__', '{"polluted":1}', 'Constructor', 'c', 'X-Twice', '1', 'x-twice', '2'] : [];
      res.writeHead(200, ['Content-Type', 'application/json', ...odd]);
      res.end('{"UserId":"00000000-0000-0000-0000-000000000001"}');
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const env = envWithOnlyOnPath(process.env, bin, {
    FAKE_PAC_CONFIG: az.configPath,
    SOCKET_SPY_PORT: String(server.address().port),
    SOCKET_SPY_CA: path.join(certificate.dir, 'cert.pem'),
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
  });
  let runs = 0;
  const run = (script, args) => new Promise((resolve, reject) => {
    const log = path.join(dir, `spy-${++runs}.json`);
    execFile(process.execPath, ['--require', SPY, script, ...args], { cwd: dir, timeout: hangGuardMs, env: { ...env, SOCKET_SPY_LOG: log } }, (error, stdout, stderr) => {
      // execFile reports a child its timeout ended as an error with `killed` set, once the child has closed.
      if (error && error.killed) {
        reject(new Error(`${path.basename(script)} ${args.join(' ')}: still running after ${hangGuardMs} ms, ended by the hang guard (${error.signal}): ${stderr}`));
        return;
      }
      resolve({ code: error ? error.code : 0, stdout, stderr, sent: fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : null });
    });
  });
  return { dir, received, run, hangGuardMs, port: String(server.address().port), ca: path.join(certificate.dir, 'cert.pem'), close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

const sockets = (sent) => [...new Set(sent.map((s) => s.socket))];

test('dataverse-request.js sends on the Node http adapter, and only on it', async () => {
  const m = await spiedMachine();
  try {
    for (const [method, extra] of [['GET', []], ['POST', ['--body', '{"name":"x"}']], ['PATCH', ['--body', '{"name":"x"}']], ['DELETE', []]]) {
      const r = await m.run(path.join(SCRIPTS, 'dataverse-request.js'), [CONTOSO, method, 'accounts(1)', ...extra]);
      assert.equal(r.code, 0, r.stderr + r.stdout);
      assert.equal(JSON.parse(r.stdout).status, 200);
      assert.deepEqual(sockets(r.sent), ['adapter'], `${method}: ${JSON.stringify(r.sent)}`);
    }
  } finally {
    await m.close();
  }
});

// What dataverse-request.js prints of a reply's headers (--include-headers) is the object Node's own request client made of them:
// a `__proto__` line is dropped there (Node assigns it to a plain object), so it is not printed; a name like an Object.prototype
// member is printed as any other.
test('dataverse-request.js --include-headers prints the headers Node itself would have: no __proto__, the rest merged as Node merges', async () => {
  const m = await spiedMachine();
  try {
    const r = await m.run(path.join(SCRIPTS, 'dataverse-request.js'), [CONTOSO, 'GET', 'odd_headers(1)', '--include-headers']);
    assert.equal(r.code, 0, r.stderr + r.stdout);
    assert.deepEqual(sockets(r.sent), ['adapter']);
    assert.equal(r.stdout.includes('__proto__'), false, r.stdout);
    const headers = JSON.parse(r.stdout).headers;
    assert.deepEqual([headers.constructor, headers['x-twice'], Object.getPrototypeOf(headers)], ['c', '1, 2', Object.prototype]);
  } finally {
    await m.close();
  }
});

// A GET or DELETE with a body: Node's own client writes such a body with no framing at all (neither Content-Length nor
// Transfer-Encoding: https://nodejs.org/api/http.html#httprequesturl-options-callback, `useChunkedEncodingByDefault`), where the
// adapter always frames a body by its length. To keep what the command line sends, dataverse-request.js sends such a request on
// the built-in socket — the whole process, which sends only this one request: one process, one socket.
test('dataverse-request.js sends a GET or DELETE with a body on the built-in socket, unframed as before, and nothing else on the adapter', async () => {
  const m = await spiedMachine();
  try {
    for (const method of ['GET', 'DELETE']) {
      const first = m.received.length;
      const r = await m.run(path.join(SCRIPTS, 'dataverse-request.js'), [CONTOSO, method, 'accounts(1)', '--body', '{}']);
      assert.equal(r.code, 0, r.stderr);
      assert.deepEqual(sockets(r.sent), ['builtin'], `${method}: ${JSON.stringify(r.sent)}`);
      const got = m.received.slice(first);
      assert.equal(got.length, 1);
      assert.equal(got[0].headers['content-length'], undefined, method);
      assert.equal(got[0].headers['transfer-encoding'], undefined, method);
    }
  } finally {
    await m.close();
  }
});
// The method is the user's (dataverse-request.js upper-cases it, nothing more). Node's request client sends any HTTP token, and
// throws for anything else before it sends; the port takes upper-case letters only (engine/ports/http.js). So a method of other
// token characters, or none, or one Node refuses, keeps the built-in socket: sent, or refused, as it always was.
test('dataverse-request.js sends a method the port does not take (M-SEARCH, an invalid token) as makeRequest sent or refused it', async () => {
  const m = await spiedMachine();
  try {
    const first = m.received.length;
    const r = await m.run(path.join(SCRIPTS, 'dataverse-request.js'), [CONTOSO, 'm-search', 'accounts(1)']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(sockets(r.sent), ['builtin'], JSON.stringify(r.sent));
    assert.deepEqual(m.received.slice(first).map((q) => q.method), ['M-SEARCH']);
    // Handed to Node's request client (the spy sees the call), which throws before it connects: nothing reaches the server.
    const bad = await m.run(path.join(SCRIPTS, 'dataverse-request.js'), [CONTOSO, 'g et', 'accounts(1)']);
    assert.deepEqual(sockets(bad.sent), ['builtin'], JSON.stringify(bad.sent));
    assert.equal(m.received.length, first + 1);
    assert.notEqual(bad.code, 0);
    assert.match(bad.stderr, /Method must be a valid HTTP token \["G ET"\]/);
  } finally {
    await m.close();
  }
});

test('socketForBody keeps the built-in socket for exactly the methods the port refuses', () => {
  const { socketForBody } = require('../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
  const { checkSendCall } = require('../../../../../plugins/model-apps/engine/ports/http.js');
  const chosen = { request: () => {} };
  const call = (method) => ({ method, url: `${CONTOSO}/api/data/v9.2/x`, headers: {}, audience: 'dataverse', deadlineMs: 1, maxResponseBytes: 1,
    cancel: { isCancelled: () => false, onCancel: () => () => {} } });
  for (const method of ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'MERGE', 'MKCOL', 'M-SEARCH', 'GET2', 'A.B', 'G ET', '', 'É', 'get']) {
    const refused = checkSendCall(call(method), { credentials: 'engine', requestLimits: undefined }).some((q) => q.at === 'call.method');
    assert.equal(socketForBody(method, null, chosen) !== chosen, refused, JSON.stringify(method));
  }
});
// The headers the port refuses in a request (engine/ports/http.js FORBIDDEN_REQUEST_HEADERS — Cookie, Proxy-Authorization and the
// impersonation ones —, FRAMING_REQUEST_HEADERS but Content-Length, and an Authorization other than one bearer value) the old
// socket sent. No caller sends one: no user input reaches a request's headers (dataverse-request.js takes none), and no source
// writes one of those names as an object key but these — the policies' bearer value, and keys of objects that are not request
// headers to the adapter. A new site fails here until it is shown to be one of those.
const HEADER_NAMED_KEYS = Object.freeze({
  'engine/transport/http-client.js': ['Authorization'], // the policy: `Bearer ${token}`
  'scripts/host/dataverse-auth.js': ['Authorization'], // dataverseRequest: `Bearer ${token}`
  'engine/transport/power-apps-service-client.js': ['Authorization'], // the Power Apps API, its own host, on the built-in socket (listed; its Node binding, host/power-apps-service-client.js, sends it)
  'scripts/lib/telemetry/lib/emit-dispatcher.js': ['Content-Length'], // the telemetry collector's own request
  'engine/contract/form-timeline.js': ['host'], // the rest: keys of objects that are not request headers
  'engine/features/commands/reconcile.js': ['expect'],
  'engine/features/forms/form-layout-reconcile.js': ['host', 'host', 'host', 'host'],
  'scripts/host/node/url.js': ['host'],
  'scripts/host/contract-host.js': ['host'],
  'engine/managed/managed-bindings.js': ['expect'],
  'scripts/host/process-owner.js': ['host'],
  'engine/support/url-parse.js': ['host', 'host', 'host', 'host'], // a parsed URL's own `host` field, never a request header
  'engine/transport/sdk-host.js': ['host'], // the `{ protocol, host, origin }` URL facts the SDK's parseUrl answers
  'engine/native-views.js': ['host'], // the SDK's host functions handed to the facade (`host: sdkHostFunctions(…)`)
  'engine/gates/final-leave.js': ['host'], // a host-signed admission's credential record (`{ host: true }`, issuanceOf), never a request header
  'engine/transport/read-policy.js': ['host'], // the signing mode in a conditional (`hostSigned ? 'host' : true`), never a request header
  'engine/transport/sdk-facade.js': ['host'], // a session's host record handed to its checked session (`host: sessionHost(options)`), never a request header
});

test('no source writes a request header the port refuses but the pinned sites, and each Authorization it writes is one bearer value', () => {
  const { FORBIDDEN_REQUEST_HEADERS, FRAMING_REQUEST_HEADERS } = require('../../../../../plugins/model-apps/engine/ports/http.js');
  const refused = new Set([...FORBIDDEN_REQUEST_HEADERS, ...FRAMING_REQUEST_HEADERS.filter((n) => n !== 'content-length'), 'authorization', 'content-length']);
  const found = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!['tests', 'node_modules', 'vendor'].includes(entry.name)) walk(at); continue; }
      if (!entry.name.endsWith('.js')) continue;
      const src = fs.readFileSync(at, 'utf8');
      const tokens = arch.tokenize(src);
      const rel = path.relative(ROOT, at).split(path.sep).join('/');
      tokens.forEach((t, i) => {
        if ((t.type === 'string' || t.type === 'name') && refused.has(String(t.value).toLowerCase()) && tokens[i + 1] && tokens[i + 1].value === ':') {
          (found[rel] = found[rel] || []).push(t.value);
        }
      });
      if ((found[rel] || []).includes('Authorization')) {
        for (const line of src.split('\n').filter((l) => /\bAuthorization\s*:/.test(l) && !/^\s*(\/\/|\*)/.test(l))) {
          assert.match(line, /Authorization:\s*`Bearer \$\{[^}]+\}`/, `${rel}: ${line.trim()}`);
        }
      }
    }
  };
  walk(path.join(ROOT, 'scripts'));
  walk(path.join(ROOT, 'engine'));
  assert.deepEqual(found, { ...HEADER_NAMED_KEYS });
});
// The checks above read the source; these hold what it does. A regression they cannot see — the script still composes the Node
// socket but leaves a client on its default — is planted in a copy of an entry script, and the dispatch spy names the socket.
test('a planted regression the source checks miss (composing the socket but not handing it on) is caught by the dispatch spy', async () => {
  const m = await spiedMachine();
  try {
    const source = fs.readFileSync(path.join(SCRIPTS, 'dataverse-request.js'), 'utf8');
    const planted = source
      .replace('socketForBody(method, body, nodeTransport(envUrl))', 'socketForBody(method, body, { ...nodeTransport(envUrl), request: undefined })')
      .replace(/require\('\.\/(lib|host)\//g, (_, dir) => `require(${JSON.stringify(path.join(SCRIPTS, dir))} + '/`);
    assert.notEqual(planted, source);
    assert.ok(arch.scanSource(planted).requires.some((r) => /host\/node-transport/.test(r.spec)) || /node-transport\.js/.test(planted),
      'the copy still composes the Node socket, so a source check passes it');
    const copy = path.join(m.dir, 'planted-dataverse-request.js');
    fs.writeFileSync(copy, planted);
    const r = await m.run(copy, [CONTOSO, 'GET', 'WhoAmI']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(sockets(r.sent), ['builtin'], 'the spy sees the request leave on the built-in socket');
  } finally {
    await m.close();
  }
});

// Every recorded entry script that sends, run under the spy with its own recorded cases (helpers/cli-cases-*.js: their inputs,
// arguments, environment and fake tools; not their in-process fakes — the spy's loopback environment, which answers every request
// 200 with a small JSON body, is the only fake). A script stops wherever that answer is not what it needs; what it sent until then
// is enough: every request it addressed to the Dataverse environment went out on the adapter, but for the listed sites (the
// completion identity read, and dataverse-request.js's body-carrying GET or DELETE), and the Power Apps API client's requests,
// to their own host, are the only other ones on the built-in socket. A floor on how many entry scripts got as far as sending keeps
// the sweep from proving nothing; the lifecycle trails' four drivers must be among them. 23 of the 28 got there when this was
// written (the rest need a pac CLI or send nothing to Dataverse in their recorded cases). A case its hang guard ends, or that ends
// with a status its case is not listed to end with (FINISHES), fails the test (runRecordedCase), so the floor is never met by such a case.
const SWEEP_FLOOR = 20;
const LISTED_VIA = new Set(['/scripts/lib/telemetry/skill-completed.js', '/scripts/host/power-apps-service-client.js']);

function recordedCases() {
  const h = (name) => require(`./helpers/${name}`);
  return [...h('cli-cases-env-reads.js').all(), ...h('cli-cases-env-writes.js').all(), ...h('cli-cases-host-tools.js').all(), ...h('cli-cases-page-files.js')()];
}

// How each recorded case may end under the spy. A script halts wherever the spy's 200 answer is not what it needs, and every entry
// script reports such a halt, like any refused input, with exit 1; the cases listed here finish instead and exit 0. Both were observed
// for every case the sweep runs, and were the same on every run. Any other end — another status, or 0 where 1 is listed or the reverse —
// fails the case with its script, case id and status: a child that sent and then died with an unexpected status is not a script that got
// as far as sending. A new recorded case that finishes is added here.
const HALT_EXIT = 1;
const FINISHES = new Set([
  'build-model-app contract/publish-without-apply',
  'configuration-recovery contract/inspect-env-no-receipt',
  'configuration-recovery contract/inspect-no-receipt',
  'configuration-recovery contract/inspect-spec-no-receipt',
  'dataverse-request contract/bad-method',
  'genpage-base contract/record-bad-page-id',
  'provision-entities contract/apply-with-value',
  'provision-entities contract/no-az',
  'write-app-spec-doc contract/bad-env',
  'write-app-spec-doc contract/env-with-path',
  'write-app-spec-doc contract/not-an-object',
  'write-app-spec-doc contract/out-into-missing-folder',
  'write-app-spec-doc contract/spec-without-at',
]);
const expectedExit = (def) => (FINISHES.has(`${path.basename(def.script, '.js')} ${def.id}`) ? 0 : HALT_EXIT);

// `anyStatus`: the reader check below runs every case of a script, not only those this sweep runs and FINISHES pins, so it reads what
// a case sent however it ended; a hang still fails it.
function runRecordedCase(m, def, index, { anyStatus = false } = {}) {
  const run = path.join(m.dir, `case-${index}`);
  const ctx = {
    run, tmp: path.join(run, 'tmp'), out: path.join(run, 'out'), repo: path.join(ROOT, '..', '..'), plugin: ROOT, scripts: SCRIPTS,
    samples: path.join(ROOT, 'samples'), genpageFixtures: path.join(ROOT, '..', '..', 'evals', 'model-apps', 'genpage', 'fixtures'),
    appFixtures: path.join(ROOT, '..', '..', 'evals', 'model-apps', 'app-builder', 'fixtures'), envUrl: CONTOSO,
  };
  for (const dir of [ctx.tmp, ctx.out, path.join(run, 'bin')]) fs.mkdirSync(dir, { recursive: true });
  const responses = [{ match: ['account', 'get-access-token', '--resource', CONTOSO], stdout: `${SYNTHETIC_TOKEN}\n` }, ...Object.values(def.tools || {}).flat()];
  let config;
  for (const name of new Set(['az', ...Object.keys(def.tools || {})])) config = installFakePac(path.join(run, 'bin'), { name, responses }).configPath;
  if (def.setup) def.setup(ctx);
  const caseEnv = typeof def.env === 'function' ? def.env(ctx) : (def.env || {});
  const argv = typeof def.argv === 'function' ? def.argv(ctx) : (def.argv || []);
  const log = path.join(run, 'spy.json');
  const env = envWithOnlyOnPath(process.env, path.join(run, 'bin'), {
    ...caseEnv, FAKE_PAC_CONFIG: config, SOCKET_SPY_PORT: m.port, SOCKET_SPY_CA: m.ca, SOCKET_SPY_LOG: log,
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', TMP: ctx.tmp, TEMP: ctx.tmp, TMPDIR: ctx.tmp,
  });
  return new Promise((resolve, reject) => {
    // path.resolve: a recorded case names its script relative to scripts/; the guard's own test hands an absolute one.
    const child = spawn(process.execPath, ['--require', SPY, path.resolve(SCRIPTS, def.script), ...argv], { cwd: def.cwd ? def.cwd(ctx) : run, env, stdio: 'ignore' });
    // A hang guard, not a time limit: a case answers in about a second on an idle machine, but six run at once beside the rest of
    // the suite, and on a loaded host one took over 14 s. A case the guard ends fails the test, with its script and case, once the
    // child is reaped: what it sent before it hung is not a result, so it never counts the script as one that got as far as sending.
    let hung = false;
    const timer = setTimeout(() => { hung = true; child.kill(); }, m.hangGuardMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (hung || signal !== null) {
        reject(new Error(`${def.script} ${def.id}: ${hung ? `still running after ${m.hangGuardMs} ms, ended by the hang guard` : 'ended by a signal'} (exit ${code}, signal ${signal})`));
        return;
      }
      if (!anyStatus && code !== expectedExit(def)) {
        reject(new Error(`${def.script} ${def.id}: exit ${code}, not the ${expectedExit(def)} this case is listed to end with`));
        return;
      }
      resolve({ argv, code, sent: fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : [] });
    });
  });
}

test('every recorded entry script sends its Dataverse requests on the adapter: its recorded cases, run under the dispatch spy', { timeout: 900000 }, async () => {
  const m = await spiedMachine();
  const reached = new Set();
  const offending = [];
  try {
    const entries = new Set(recordedEntries().all.filter((name) => {
      const src = fs.readFileSync(path.join(SCRIPTS, `${name}.js`), 'utf8');
      return !PCF_COPIES.has(`scripts/${name}.js`) && arch.tokenize(src).some((t) => t.type === 'name' && SENDERS.has(t.value));
    }));
    const byScript = new Map();
    for (const def of recordedCases()) {
      const name = def.script.replace(/\.js$/, '');
      if (entries.has(name)) byScript.set(name, [...(byScript.get(name) || []), def]);
    }
    let index = 0;
    const work = [...byScript].map(([name, defs]) => async () => {
      for (const def of defs) {
        const { argv, sent } = await runRecordedCase(m, def, ++index);
        const bodyless = name === 'dataverse-request' && argv.includes('--body') && /^(GET|DELETE)$/i.test(String(argv[1]));
        for (const s of sent) {
          const listed = s.via !== null && LISTED_VIA.has(s.via);
          if (s.host === 'contoso.crm.dynamics.com' ? !(s.socket === 'adapter' || listed || bodyless) : !listed) {
            offending.push(`${name} ${def.id}: ${JSON.stringify(s)}`);
          }
        }
        if (sent.some((s) => s.host === 'contoso.crm.dynamics.com' && s.socket === 'adapter')) { reached.add(name); break; }
      }
    });
    await Promise.all(Array.from({ length: 6 }, async () => { while (work.length) await work.shift()(); }));
    assert.deepEqual(offending, []);
    process.stdout.write(`# sweep reached ${reached.size} of ${entries.size}: ${[...reached].sort().join(', ')}; not: ${[...entries].filter((n) => !reached.has(n)).sort().join(', ')}\n`);
    // The lifecycle trails' four drivers, and the connection reference, whose client is the standalone read session (host/standalone-read.js)
    // verify's is: each must have reached the environment on the adapter.
    for (const name of ['build-model-app', 'verify-model-app', 'download-model-app', 'teardown-model-app', 'create-connection-reference']) assert.ok(reached.has(name), `${name} got as far as sending`);
    assert.ok(reached.size >= SWEEP_FLOOR, `only ${reached.size} entry scripts got as far as sending`);
  } finally {
    await m.close();
  }
});

// The read / write table of the transport-only entry scripts (architecture-baselines/one-route.json) says which of them only read.
// The source scan behind it cannot see a write made through a generic request helper, so a reader is also run here, every one of its
// recorded cases, under the same spy: none of them may address anything but a GET to the Dataverse environment. A case halts where
// the spy's 200 answer is not what it needs, so this proves the reads made before then, not every path; READS_SEEN keeps the count
// of readers that got as far as sending from falling unnoticed. 9 of the 13 did when this was written; connector.js and
// list-connections.js read another host, plan-app-promotion.js halts before it sends, and write-app-spec-doc.js only renders a file.
const READS_SEEN = 9;
test('a transport-only script the read / write table lists as a reader sends nothing but GETs to the environment in its recorded cases', { timeout: 600000 }, async () => {
  const { transportOnly } = require('./helpers/one-route.js').readOneRoute();
  const readers = new Set(Object.keys(transportOnly).filter((rel) => transportOnly[rel].mode === 'R').map((rel) => path.basename(rel, '.js')));
  const m = await spiedMachine();
  const writes = [];
  const sent = new Set();
  try {
    const work = recordedCases().filter((def) => readers.has(path.basename(def.script, '.js'))).map((def, i) => async () => {
      const name = path.basename(def.script, '.js');
      const run = await runRecordedCase(m, def, `reader-${i}`, { anyStatus: true });
      for (const s of run.sent.filter((x) => x.host === 'contoso.crm.dynamics.com')) {
        sent.add(name);
        if (s.method !== 'GET') writes.push(`${name} ${def.id}: ${s.method} ${s.path}`);
      }
    });
    await Promise.all(Array.from({ length: 4 }, async () => { while (work.length) await work.shift()(); }));
    process.stdout.write(`# readers that sent: ${[...sent].sort().join(', ')}; not: ${[...readers].filter((n) => !sent.has(n)).sort().join(', ')}\n`);
    assert.deepEqual(writes, []);
    assert.ok(sent.size >= READS_SEEN, `only ${sent.size} readers got as far as sending`);
  } finally {
    await m.close();
  }
});

// The guard itself: a child that sends once on the adapter and then hangs fails its case — through runRecordedCase and through
// spiedMachine.run — with its script and case named, once the guard has ended it; it is never read as a case that got as far as sending.
test('a child that sends once on the adapter and then hangs fails its case after the hang guard ends it', { timeout: 60000 }, async () => {
  const m = await spiedMachine({ hangGuardMs: 2000 });
  try {
    const script = path.join(m.dir, 'sends-once-then-hangs.js');
    const once = [{ socket: 'adapter', method: 'GET', host: 'contoso.crm.dynamics.com', path: '/api/data/v9.2/WhoAmI', via: null }];
    fs.writeFileSync(script, `require('node:fs').writeFileSync(process.env.SOCKET_SPY_LOG, ${JSON.stringify(JSON.stringify(once))});\nsetInterval(() => {}, 1000);\n`);
    await assert.rejects(runRecordedCase(m, { script, id: 'sends-then-hangs' }, 'guard'), /sends-once-then-hangs\.js sends-then-hangs: still running after 2000 ms, ended by the hang guard/);
    await assert.rejects(m.run(script, []), /sends-once-then-hangs\.js .*still running after 2000 ms, ended by the hang guard/);
  } finally {
    await m.close();
  }
});

// The outcome check: a child that sends once on the adapter and then exits with a status its case is not listed to end with fails the
// case with its script, case id and status; the same child ending with the listed halt status is a case that sent.
test('a child that sends once on the adapter and then exits with an unlisted status fails its case', { timeout: 60000 }, async () => {
  const m = await spiedMachine();
  try {
    const once = [{ socket: 'adapter', method: 'GET', host: 'contoso.crm.dynamics.com', path: '/api/data/v9.2/WhoAmI', via: null }];
    const sendsThenExits = (status) => {
      const script = path.join(m.dir, `sends-once-then-exits-${status}.js`);
      // The spy's preload writes its log at exit; this listener, added after it, writes the one send last.
      fs.writeFileSync(script, `process.on('exit', () => require('node:fs').writeFileSync(process.env.SOCKET_SPY_LOG, ${JSON.stringify(JSON.stringify(once))}));\nprocess.exitCode = ${status};\n`);
      return script;
    };
    await assert.rejects(runRecordedCase(m, { script: sendsThenExits(77), id: 'sends-then-exits' }, 'exit-77'), /sends-once-then-exits-77\.js sends-then-exits: exit 77, not the 1 this case is listed to end with/);
    const halted = await runRecordedCase(m, { script: sendsThenExits(HALT_EXIT), id: 'sends-then-exits' }, 'exit-1');
    assert.deepEqual(halted.sent, once);
  } finally {
    await m.close();
  }
});
