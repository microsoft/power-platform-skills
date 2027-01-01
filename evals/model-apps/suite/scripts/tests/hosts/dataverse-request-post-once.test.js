'use strict'; // @test area=hosts layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The request tool (scripts/dataverse-request.js) end to end: the real command line, its real socket (host/node-transport.js) and its
// Azure CLI token read (a fake `az` on a PATH of its own), against a loopback TLS environment that answers each request as the case
// says - the socket spy (helpers/socket-spy-preload.js) forwards every Dataverse request there, so nothing reaches a network.
//
// A POST it sends may have reached the service once the body is on the wire; after a lost or cut answer, or a server error other than the service's deadlock victim, it is not sent
// again, and the command stops with one line naming the read that settles it. What reached the service is counted at the service.
// The root AddSolutionComponent action, every other method, and every complete answer that is neither a server error nor a 429 keep what they did.
// The older socket (host/dataverse-auth.js makeRequest, whose failures carry no dispatch evidence) is held to the same rule.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTestCertificate } = require('../helpers/test-certificate.js');
const { installFakePac, envWithOnlyOnPath } = require('../helpers/fake-pac.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const ORG = 'https://contoso.crm.dynamics.com';
const SPY = path.join(SORTED_TESTS_DIR, 'helpers', 'socket-spy-preload.js');
const REQUEST = path.join(PLUGIN_ROOT, 'scripts', 'dataverse-request.js');
const ADD_PAGE = path.join(PLUGIN_ROOT, 'scripts', 'add-page-to-solution.js');
const AUTH = path.join(PLUGIN_ROOT, 'scripts', 'host', 'dataverse-auth.js');
// A planted credential: long enough to be scrubbed, and repeated by the environment in every answer that is not a success.
const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.post-once-planted-credential.c2lnbmF0dXJl';
const BODY = '{"name":"A"}';

const certificate = makeTestCertificate();
const CA = path.join(certificate.dir, 'cert.pem');

// How the environment answers one request; `answers` are taken in order, one per request.
const PLAY = {
  // The request body is read in full, then the connection is dropped: no status, no header.
  dropAfterBody: (_req, res) => res.socket.destroy(),
  // A status and headers promising more body than ever comes, then the connection is dropped.
  cutAfterHeaders: (_req, res) => {
    res.writeHead(201, { 'Content-Type': 'application/json', 'Content-Length': 200 });
    res.write('{"accountid":"', () => setTimeout(() => res.socket.destroy(), 20));
  },
  // Nothing at all, until the client gives up.
  silent: () => {},
  status: (statusCode, body = null, headers = {}) => (_req, res) => {
    const bytes = Buffer.from(body === null ? '' : JSON.stringify(body), 'utf8');
    res.writeHead(statusCode, { 'Content-Type': 'application/json', ...headers, 'Content-Length': bytes.length });
    res.end(bytes);
  },
};
const failing = (statusCode) => PLAY.status(statusCode, { error: { code: '0x80040216', message: `The gateway saw Bearer ${TOKEN}` } }, { 'x-echo': TOKEN });

async function serve(answers) {
  const received = [];
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      received.push({ method: req.method, path: req.url, body: Buffer.concat(chunks).toString('utf8') });
      (answers.shift() || PLAY.status(599, { error: { message: 'post-once test: no answer scripted' } }))(req, res);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, received, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

// One run of a command line under the spy, with the fake `az` alone on PATH, a temp folder of its own, and telemetry off; `args` after
// the node executable. Answers { exit, stdout, stderr, received, before, after } - `before`/`after`: the working folder's files.
async function run(args, answers) {
  const work = makeTempDir('post-once-');
  const bin = path.join(work, 'bin');
  const cwd = path.join(work, 'cwd');
  const temp = path.join(work, 'tmp');
  for (const dir of [bin, cwd, temp]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(cwd, 'kept.txt'), 'the maker\'s own file\n');
  const az = installFakePac(bin, { name: 'az', responses: [{ match: ['account', 'get-access-token', '--resource', ORG], stdout: `${TOKEN}\n` }] });
  const server = await serve(answers);
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !['TEMP', 'TMP', 'TMPDIR'].includes(key.toUpperCase())));
  const env = envWithOnlyOnPath(inherited, bin, {
    TEMP: temp, TMP: temp, TMPDIR: temp, FAKE_PAC_CONFIG: az.configPath, SOCKET_SPY_PORT: String(server.port), SOCKET_SPY_CA: CA,
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
  });
  // The command line is not a test: a test runner's context, inherited, would make Node treat it as one of the runner's own.
  delete env.NODE_TEST_CONTEXT;
  const before = fs.readdirSync(cwd).sort();
  try {
    const ran = await new Promise((resolve) => {
      execFile(process.execPath, ['--require', SPY, ...args], { cwd, env, timeout: 60000 }, (error, stdout, stderr) => {
        resolve({ exit: error ? (typeof error.code === 'number' ? error.code : String(error.code || error.signal)) : 0, stdout, stderr });
      });
    });
    return { ...ran, received: server.received, before, after: fs.readdirSync(cwd).sort(), tokenReads: az.calls().length };
  } finally {
    await server.close();
  }
}

const requestTool = (method, apiPath, answers, more = []) => run([REQUEST, ORG, method, apiPath, ...(method === 'POST' ? ['--body', BODY] : []), ...more], answers);
const unknownLine = (what, guidance) => `POST outcome unknown (${what}); this attempt was not retried. ${guidance}\n`;
const ACCOUNTS = 'Settle it with GET accounts(<primary-key>) before resending.';

function assertStoppedOnce(ran, line, apiPath = 'accounts') {
  assert.equal(ran.exit, 1);
  assert.equal(ran.stdout, '');
  assert.equal(ran.stderr, line);
  assert.equal(ran.received.length, 1, 'one hand-over');
  assert.deepEqual(ran.received[0], { method: 'POST', path: `/api/data/v9.2/${apiPath}`, body: BODY });
  assert.equal(ran.tokenReads, 1);
  assert.ok(!ran.stderr.includes('post-once-planted-credential'), 'no credential in what is printed');
  assert.deepEqual(ran.after, ran.before, 'no file written');
}

test('a POST whose body was taken and whose connection then dropped is handed over once, and stops naming its settling read', async () => {
  assertStoppedOnce(await requestTool('POST', 'accounts', [PLAY.dropAfterBody, PLAY.status(204)]), unknownLine('transport failure', ACCOUNTS));
});

test('a POST whose answer was cut off after its headers is handed over once, and stops naming its settling read', async () => {
  assertStoppedOnce(await requestTool('POST', 'accounts', [PLAY.cutAfterHeaders, PLAY.status(204)]), unknownLine('incomplete response', ACCOUNTS));
});

test('a POST still unanswered at its timeout is handed over once, and stops naming its settling read', async () => {
  assertStoppedOnce(await requestTool('POST', 'accounts', [PLAY.silent, PLAY.status(204)], ['--timeout', '1500']), unknownLine('transport failure', ACCOUNTS));
});

test('a POST answered with a server error is handed over once, and each kind of target names its own settling read, or none', async () => {
  const NONE = 'No single settling read can be determined; verify the action\'s effect before resending.';
  const cases = [
    ['EntityDefinitions', 503, 'Settle it with GET EntityDefinitions(LogicalName=\'<table>\') before resending.'],
    ['EntityDefinitions(LogicalName=\'contoso_secretproject\')/Attributes', 504, 'Settle it with GET EntityDefinitions(LogicalName=\'<table>\')/Attributes(LogicalName=\'<column>\') before resending.'],
    ['RelationshipDefinitions', 502, 'Settle it with GET RelationshipDefinitions(SchemaName=\'<schema>\') before resending.'],
    ['accounts', 500, ACCOUNTS],
    ['$batch', 503, 'No single settling read can be determined; verify each batch operation before resending.'],
    ['WhoAmI', 504, NONE],
    ['contoso_projects', 503, NONE],
    ['doit', 502, NONE],
  ];
  const runs = await Promise.all(cases.map(([apiPath, status]) => requestTool('POST', apiPath, [failing(status), PLAY.status(204)])));
  cases.forEach(([apiPath, status, guidance], i) => {
    assertStoppedOnce(runs[i], unknownLine(`HTTP ${status}`, guidance), apiPath);
    assert.ok(!runs[i].stderr.includes('secretproject'), `${apiPath}: no name from the target is repeated`);
  });
});

// The service protection limits' 429, its Retry-After past the first 1000 header lines - the lines Node's request client reads by
// default, and so the headers the command prints. The wait it asks for is read from every line the socket read, and what is printed
// is still the older view.
const PROTECTION = { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } };
const throttledLate = (_req, res) => {
  const bytes = Buffer.from(JSON.stringify(PROTECTION), 'utf8');
  res.writeHead(429, { 'Content-Type': 'application/json', 'X-Pad': Array(1100).fill('p'), 'Retry-After': '7', 'Content-Length': bytes.length });
  res.end(bytes);
};

test('a POST refused by the service protection limits is sent again on a Retry-After past the header lines the command prints', async () => {
  const ran = await requestTool('POST', 'accounts', [throttledLate, PLAY.status(204)]);
  assert.deepEqual([ran.exit, ran.stderr, JSON.parse(ran.stdout)], [0, '', { status: 204, data: null }]);
  assert.deepEqual(ran.received.map((r) => `${r.method} ${r.path}`), Array(2).fill('POST /api/data/v9.2/accounts'));
});

test('a POST refused by the service protection limits on every attempt prints its 429 with the headers it always printed', async () => {
  const ran = await requestTool('POST', 'accounts', [throttledLate, throttledLate, throttledLate], ['--include-headers']);
  assert.equal(ran.exit, 0);
  assert.equal(ran.stderr, '');
  const printed = JSON.parse(ran.stdout);
  assert.equal(printed.status, 429);
  assert.equal(Object.prototype.hasOwnProperty.call(printed.headers, 'retry-after'), false, 'no header line past the first 1000 is printed');
  assert.equal(ran.received.length, 3);
});

test('the AddSolutionComponent action reached through a dot segment keeps its older loop; the service receives the action', async () => {
  const ran = await requestTool('POST', 'x/../AddSolutionComponent', [PLAY.status(503), PLAY.status(204)]);
  assert.deepEqual([ran.exit, ran.stderr, ran.stdout && JSON.parse(ran.stdout)], [0, '', { status: 204, data: null }]);
  assert.deepEqual(ran.received.map((r) => `${r.method} ${r.path}`), Array(2).fill('POST /api/data/v9.2/AddSolutionComponent'));
});

// The exemption is decided on the path the socket sends, as the service receives it: a dot segment, plain or encoded, is resolved
// before the send, and reaches the action; any other spelling is sent as written and is not the root action.
test('a POST is exempt only when the path the service receives is the root AddSolutionComponent action', async () => {
  const NONE = 'No single settling read can be determined; verify the action\'s effect before resending.';
  const exempt = ['x/../AddSolutionComponent', 'x/%2e%2e/AddSolutionComponent'];
  const governed = ['/AddSolutionComponent', 'x%2F..%2FAddSolutionComponent', '%41ddSolutionComponent', 'accounts(1)/AddSolutionComponent',
    'AddSolutionComponent%2F', 'Microsoft.Dynamics.CRM.AddSolutionComponent'];
  const runs = await Promise.all([...exempt, ...governed].map((target) => requestTool('POST', target, [PLAY.status(503), PLAY.status(204)])));
  exempt.forEach((target, i) => {
    assert.deepEqual([runs[i].exit, runs[i].stderr], [0, ''], target);
    assert.deepEqual(runs[i].received.map((r) => r.path), Array(2).fill('/api/data/v9.2/AddSolutionComponent'), target);
  });
  governed.forEach((target, i) => {
    const ran = runs[exempt.length + i];
    assert.deepEqual([ran.exit, ran.stderr], [1, unknownLine('HTTP 503', NONE)], target);
    assert.deepEqual(ran.received.map((r) => r.path), [`/api/data/v9.2/${target}`], target);
  });
});

// The service protection limits' 429 with its Retry-After on header line `line`: Content-Type is line 1, the pads follow, and
// Connection (no Date) closes the head, so what Node's request client keeps by default does not depend on the client's own request.
const throttledAt = (line) => (_req, res) => {
  res.sendDate = false;
  const bytes = Buffer.from(JSON.stringify(PROTECTION), 'utf8');
  res.writeHead(429, { 'Content-Type': 'application/json', 'X-Pad': Array(line - 2).fill('p'), 'Retry-After': '7', 'Content-Length': bytes.length, Connection: 'close' });
  res.end(bytes);
};
// The headers Node's own request client hands back for that answer, as a caller saw them before this change.
async function nodeView(play) {
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, play);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await new Promise((resolve, reject) => {
      https.get({ host: '127.0.0.1', port: server.address().port, path: '/', ca: fs.readFileSync(CA), servername: 'localhost', agent: false }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.headers));
      }).on('error', reject);
    });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
const olderSocket = (opts) => ['-e', `require(${JSON.stringify(AUTH)}).dataverseRequest(${JSON.stringify(ORG)}, 'POST', 'accounts', ${JSON.stringify(BODY)}, { getToken: () => ${JSON.stringify(TOKEN)}, ...${JSON.stringify(opts)} })
    .then((res) => { process.stdout.write(JSON.stringify(res)); }, (error) => { process.stderr.write(error.message + '\\n'); process.exitCode = 1; });`];

test('a POST refused by the service protection limits is sent again on a Retry-After on header line 1000 or 1001, on either socket', async () => {
  const runs = await Promise.all([1000, 1001].flatMap((line) => [
    requestTool('POST', 'accounts', [throttledAt(line), PLAY.status(204)]),
    run(olderSocket({}), [throttledAt(line), PLAY.status(204)]),
  ]));
  runs.forEach((ran, i) => {
    const what = `line ${i < 2 ? 1000 : 1001}, ${i % 2 === 0 ? 'request tool' : 'older socket'}`;
    assert.deepEqual([ran.exit, ran.stderr, ran.stdout && JSON.parse(ran.stdout)], [0, '', { status: 204, data: null }], what);
    assert.equal(ran.received.length, 2, what);
  });
});

test('a POST refused by the service protection limits on every attempt hands back the headers Node always handed back, on either socket', async () => {
  const lines = [1000, 1001];
  const views = await Promise.all(lines.map((line) => nodeView(throttledAt(line))));
  const runs = await Promise.all(lines.flatMap((line) => [
    requestTool('POST', 'accounts', Array(3).fill(throttledAt(line)), ['--include-headers']),
    run(olderSocket({ includeHeaders: true }), Array(3).fill(throttledAt(line))),
  ]));
  runs.forEach((ran, i) => {
    const what = `line ${lines[i >> 1]}, ${i % 2 === 0 ? 'request tool' : 'older socket'}`;
    assert.deepEqual([ran.exit, ran.stderr], [0, ''], what);
    const printed = JSON.parse(ran.stdout);
    assert.equal(printed.status, 429, what);
    assert.deepEqual(printed.headers, views[i >> 1], what);
    assert.equal(ran.received.length, 3, what);
  });
  // The older socket also hands back its headers off: no field was added to its answer.
  const off = await run(olderSocket({}), Array(3).fill(throttledAt(1001)));
  assert.deepEqual(Object.keys(JSON.parse(off.stdout)), ['status', 'data']);
});

test('a POST answered 408, 425 or a success is printed as it came, after one request', async () => {
  const [timedOut, tooEarly, created] = await Promise.all([
    requestTool('POST', 'accounts', [PLAY.status(408, { error: { message: 'timeout' } })]),
    requestTool('POST', 'accounts', [PLAY.status(425, null)]),
    requestTool('POST', 'accounts', [PLAY.status(204, null, { 'OData-EntityId': `${ORG}/api/data/v9.2/accounts(1)` })], ['--include-headers']),
  ]);
  assert.deepEqual([timedOut.exit, timedOut.stderr, JSON.parse(timedOut.stdout)], [0, '', { status: 408, data: { error: { message: 'timeout' } } }]);
  assert.deepEqual([tooEarly.exit, tooEarly.stderr, JSON.parse(tooEarly.stdout)], [0, '', { status: 425, data: null }]);
  assert.equal(created.exit, 0);
  assert.equal(created.stderr, '');
  assert.equal(JSON.parse(created.stdout).headers['odata-entityid'], `${ORG}/api/data/v9.2/accounts(1)`);
  for (const ran of [timedOut, tooEarly, created]) {
    assert.equal(ran.received.length, 1);
    assert.deepEqual(ran.after, ran.before);
  }
});

test('the AddSolutionComponent action keeps its older loop through the request tool and through the solution add', async () => {
  const appId = '0b7ec0c4-0a1c-4f43-9a41-6b2b5b7c3d10';
  const [raw, added] = await Promise.all([
    requestTool('POST', 'AddSolutionComponent', [PLAY.dropAfterBody, PLAY.status(503), PLAY.status(204)]),
    run([ADD_PAGE, ORG, 'ContosoSolution', appId], [PLAY.status(502), PLAY.status(204)]),
  ]);
  assert.deepEqual([raw.exit, raw.stderr, JSON.parse(raw.stdout)], [0, '', { status: 204, data: null }]);
  assert.deepEqual(raw.received.map((r) => `${r.method} ${r.path}`), Array(3).fill('POST /api/data/v9.2/AddSolutionComponent'));
  assert.equal(added.exit, 0, added.stderr);
  assert.deepEqual(added.received.map((r) => `${r.method} ${r.path}`), Array(2).fill('POST /api/data/v9.2/AddSolutionComponent'));
});

test('a method that is not POST keeps its older loop: a lost answer and a 503 are sent again', async () => {
  const ran = await requestTool('PATCH', 'accounts(1)', [PLAY.dropAfterBody, PLAY.status(503), PLAY.status(204)], ['--body', BODY]);
  assert.deepEqual([ran.exit, ran.stderr, JSON.parse(ran.stdout)], [0, '', { status: 204, data: null }]);
  assert.equal(ran.received.length, 3);
});

// The older socket: what a host that sends without the port's evidence hands back is a failure in Node's words alone.
test('a POST on the older socket whose connection dropped after its body is handed over once; a GET there is sent again as before', async () => {
  const script = (method) => `require(${JSON.stringify(AUTH)}).dataverseRequest(${JSON.stringify(ORG)}, ${JSON.stringify(method)}, 'accounts', ${method === 'POST' ? JSON.stringify(BODY) : 'null'}, { getToken: () => ${JSON.stringify(TOKEN)} })
    .then((res) => { process.stdout.write(JSON.stringify(res)); }, (error) => { process.stderr.write(error.message + '\\n'); process.exitCode = 1; });`;
  const [post, get] = await Promise.all([
    run(['-e', script('POST')], [PLAY.dropAfterBody, PLAY.status(204)]),
    run(['-e', script('GET')], [PLAY.dropAfterBody, PLAY.status(200, { value: [] })]),
  ]);
  assert.deepEqual([post.exit, post.stdout, post.stderr], [1, '', unknownLine('transport failure', ACCOUNTS)]);
  assert.equal(post.received.length, 1);
  assert.deepEqual([get.exit, JSON.parse(get.stdout)], [0, { status: 200, data: { value: [] } }]);
  assert.equal(get.received.length, 2);
});

// What each socket's answer is read for, field by field (helpers/request-observation.js, its fields recorded as they are read; its
// private marks carried over): the older socket (makeRequest) and the request tool's (host/node-transport.js), over the loopback
// environment. A request the raw POST rule does not govern reads them as the base commit did: SOCKET_BASE is that commit's run, by the
// same harness over its own modules. In each case a raw POST reads each part once, in the fixed order, and none a socket's own evidence settles.
const OBSERVE = path.join(SORTED_TESTS_DIR, 'helpers', 'request-observation.js');
const observedOn = (auth, socket, spec) => ['-e', `const auth = require(${JSON.stringify(auth)});
const socket = ${socket === 'node' ? `require(${JSON.stringify(path.join(path.dirname(auth), 'node-transport.js'))}).nodeTransport(${JSON.stringify(ORG)}).request` : 'auth.makeRequest'};
require(${JSON.stringify(OBSERVE)}).observeRequest(${JSON.stringify(auth)}, ${JSON.stringify(spec)}, socket).then((r) => { process.stdout.write(JSON.stringify(r)); });`];
const SOCKET_UNGOVERNED = {
  'a GET whose connection dropped': [{ method: 'GET', path: 'accounts' }, () => [PLAY.dropAfterBody, PLAY.status(200, { value: [] })]],
  'the AddSolutionComponent action answered 503': [{ method: 'POST', path: 'AddSolutionComponent', body: { name: 'A' } }, () => [PLAY.status(503), PLAY.status(204)]],
};
/* eslint-disable quotes */
const SOCKET_BASE = {
  'a GET whose connection dropped, older socket': {"exit":0,"observed":{"trace":["answer0.error","answer0.incompleteResponse","answer1.error","answer1.statusCode","answer1.statusCode","answer1.body","answer1.body","answer1.statusCode","answer1.statusCode","answer1.statusCode"],"ended":{"status":200,"data":{"value":[]},"headers":"none"},"sent":2,"waits":[],"tokenReads":[false]}},
  'a GET whose connection dropped, node socket': {"exit":0,"observed":{"trace":["answer0.error","answer0.incompleteResponse","answer1.error","answer1.statusCode","answer1.statusCode","answer1.body","answer1.body","answer1.statusCode","answer1.statusCode","answer1.statusCode"],"ended":{"status":200,"data":{"value":[]},"headers":"none"},"sent":2,"waits":[],"tokenReads":[false]}},
  'the AddSolutionComponent action answered 503, older socket': {"exit":0,"observed":{"trace":["answer0.error","answer0.statusCode","answer0.statusCode","answer1.error","answer1.statusCode","answer1.statusCode","answer1.body","answer1.statusCode","answer1.statusCode","answer1.statusCode"],"ended":{"status":204,"data":null,"headers":"none"},"sent":2,"waits":[2000],"tokenReads":[false]}},
  'the AddSolutionComponent action answered 503, node socket': {"exit":0,"observed":{"trace":["answer0.error","answer0.statusCode","answer0.statusCode","answer1.error","answer1.statusCode","answer1.statusCode","answer1.body","answer1.statusCode","answer1.statusCode","answer1.statusCode"],"ended":{"status":204,"data":null,"headers":"none"},"sent":2,"waits":[2000],"tokenReads":[false]}},
};
/* eslint-enable quotes */
const HEAD = (n) => [`answer${n}.error`, `answer${n}.incompleteResponse`, `answer${n}.statusCode`];
const SOCKET_GOVERNED = {
  'a 204 asked for its headers': [{ method: 'POST', path: 'accounts', body: { name: 'A' }, opts: { includeHeaders: true } }, () => [PLAY.status(204, null, { 'OData-EntityId': 'x' })],
    { older: [...HEAD(0), 'answer0.body', 'answer0.headers'], node: [...HEAD(0), 'answer0.body', 'answer0.headers'] }, { status: 204, data: null, headers: 'given' }, []],
  'an answer cut off after its headers': [{ method: 'POST', path: 'accounts', body: { name: 'A' } }, () => [PLAY.cutAfterHeaders, PLAY.status(204)],
    { older: ['answer0.error', 'answer0.incompleteResponse'], node: [] }, { error: unknownLine('incomplete response', ACCOUNTS).trim() }, []],
  'a 503': [{ method: 'POST', path: 'accounts', body: { name: 'A' } }, () => [failing(503), PLAY.status(204)],
    { older: HEAD(0), node: HEAD(0) }, { error: unknownLine('HTTP 503', ACCOUNTS).trim() }, []],
  'a protection 429 whose Retry-After is on header line 1001': [{ method: 'POST', path: 'accounts', body: { name: 'A' } }, () => [throttledAt(1001), PLAY.status(204)],
    { older: [...HEAD(0), 'answer0.body', ...HEAD(1), 'answer1.body'], node: [...HEAD(0), 'answer0.body', ...HEAD(1), 'answer1.body'] }, { status: 204, data: null, headers: 'none' }, [2000]],
};

test('on either socket, a request the raw POST rule does not govern reads its answers as the base commit did', async () => {
  const names = Object.keys(SOCKET_UNGOVERNED);
  const runs = await Promise.all(names.flatMap((name) => ['older', 'node'].map((socket) => run(observedOn(AUTH, socket, SOCKET_UNGOVERNED[name][0]), SOCKET_UNGOVERNED[name][1]()))));
  const ran = {};
  names.forEach((name, i) => ['older', 'node'].forEach((socket, j) => { ran[`${name}, ${socket} socket`] = { exit: runs[i * 2 + j].exit, observed: runs[i * 2 + j].stdout && JSON.parse(runs[i * 2 + j].stdout) }; }));
  assert.deepEqual(ran, SOCKET_BASE);
});

test('on either socket, a raw POST reads each part of its answer once, in the fixed order, and no part its socket\'s evidence settles', async () => {
  const names = Object.keys(SOCKET_GOVERNED);
  const runs = await Promise.all(names.flatMap((name) => ['older', 'node'].map((socket) => run(observedOn(AUTH, socket, SOCKET_GOVERNED[name][0]), SOCKET_GOVERNED[name][1]()))));
  const ran = {};
  const expected = {};
  names.forEach((name, i) => ['older', 'node'].forEach((socket, j) => {
    const [, , traces, ended, waits] = SOCKET_GOVERNED[name];
    const got = runs[i * 2 + j];
    ran[`${name}, ${socket} socket`] = { exit: got.exit, observed: got.stdout && JSON.parse(got.stdout), received: got.received.length };
    expected[`${name}, ${socket} socket`] = { exit: 0, observed: { trace: traces[socket], ended, sent: waits.length + 1, waits, tokenReads: [false] }, received: waits.length + 1 };
  }));
  assert.deepEqual(ran, expected);
});

// What a request hands its socket, and what its process has loaded, seen by a seam in front of the older socket (makeRequest) in a
// fresh process that sends: whether the raw POST's module is loaded before the socket runs and after the answer, the options' own keys,
// and every field the socket reads of them. A request the raw POST rule does not govern - a GET, the root AddSolutionComponent action -
// loads nothing more and is handed exactly the base commit's options, read exactly as the base commit's socket read them; a raw POST
// loads its module, and its options are those very keys and reads too (its capture is no field of them).
const BASE_KEYS = ['url', 'method', 'headers', 'body', 'includeHeaders', 'timeout'];
const BASE_GETS = ['url', 'method', 'headers', 'body', 'includeHeaders', 'timeout', 'binary'];
const seamScript = (method, apiPath) => ['-e', `const auth = require(${JSON.stringify(AUTH)});
const loaded = () => Object.keys(require.cache).some((file) => /raw-post-send\\.js$/.test(file));
const seen = { before: loaded(), sends: [] };
auth.dataverseRequest(${JSON.stringify(ORG)}, ${JSON.stringify(method)}, ${JSON.stringify(apiPath)}, ${method === 'POST' ? JSON.stringify(BODY) : 'null'}, { getToken: () => ${JSON.stringify(TOKEN)}, request: (options) => {
  const send = { loaded: loaded(), keys: Reflect.ownKeys(options).map(String), gets: [] };
  seen.sends.push(send);
  return auth.makeRequest(new Proxy(options, { get(target, key, receiver) { send.gets.push(String(key)); return Reflect.get(target, key, receiver); } }));
} }).then((res) => { seen.after = loaded(); seen.status = res.status; process.stdout.write(JSON.stringify(seen)); }, (error) => { process.stderr.write(error.message + '\\n'); process.exitCode = 1; });`];

test('a request the raw POST rule does not govern loads nothing more and hands its socket the base options; a raw POST adds no field to them', async () => {
  const [get, exempt, governed] = await Promise.all([
    run(seamScript('GET', 'accounts'), [PLAY.status(200, { value: [] })]),
    run(seamScript('POST', 'AddSolutionComponent'), [PLAY.status(204)]),
    run(seamScript('POST', 'accounts'), [PLAY.status(204)]),
  ]);
  const send = (loaded) => ({ loaded, keys: BASE_KEYS, gets: BASE_GETS });
  const seen = (ran) => [ran.stderr, ran.stdout && JSON.parse(ran.stdout)];
  assert.deepEqual({ get: seen(get), exempt: seen(exempt), governed: seen(governed) }, {
    get: ['', { before: false, sends: [send(false)], after: false, status: 200 }],
    exempt: ['', { before: false, sends: [send(false)], after: false, status: 204 }],
    governed: ['', { before: false, sends: [send(true)], after: true, status: 204 }],
  });
  assert.deepEqual([get, exempt, governed].map((ran) => ran.received.length), [1, 1, 1]);
});

// A seam that hands the older socket a copy of the options it was given ({ ...options }) still sends a raw POST's capture with them:
// the 429's Retry-After on header line 1001 is read, and the POST is sent again.
test('a POST refused by the service protection limits is sent again on a Retry-After on header line 1001 through a seam that copies its options', async () => {
  const script = ['-e', `const auth = require(${JSON.stringify(AUTH)});
const realSetTimeout = setTimeout;
global.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, ms === 2000 || ms === 4000 ? 0 : ms, ...rest);
auth.dataverseRequest(${JSON.stringify(ORG)}, 'POST', 'accounts', ${JSON.stringify(BODY)}, { getToken: () => ${JSON.stringify(TOKEN)}, request: (options) => auth.makeRequest({ ...options }) })
  .then((res) => { process.stdout.write(JSON.stringify(res)); }, (error) => { process.stderr.write(error.message + '\\n'); process.exitCode = 1; });`];
  const ran = await run(script, [throttledAt(1001), PLAY.status(204)]);
  assert.deepEqual([ran.exit, ran.stderr, ran.stdout && JSON.parse(ran.stdout)], [0, '', { status: 204, data: null }]);
  assert.equal(ran.received.length, 2);
});

// Tracked, not yet built: binding a raw POST's capture to its owning attempt, so that it reaches that attempt's own dispatch through a
// seam that copies the options and headers or pauses before it dispatches. The options, the headers and the wire may not carry it, the
// URL does not tell two attempts apart, and the send's asynchronous context needs a module the raw POST's route does not load
// (node:async_hooks), so the two tests below record the behaviour asked for and run as TODO until it is built.
const TRACKED_OWNERSHIP = 'tracked: a raw POST\'s capture bound to its owning attempt';

// A raw POST's capture belongs to its attempt, not to the options or the headers it was handed: through a seam that copies the options
// AND the headers, on either socket, the 429's Retry-After on header line 1001 is still read and the POST sent again, its public headers
// and what goes on the wire unchanged. A request that is not that attempt - the AddSolutionComponent action sent beside it with its very
// headers, a GET sent after it settled with them - has no Retry-After kept: its 429 is the base commit's answer.
const ticketEnvironment = (wire) => {
  const seen = {};
  return (req, res) => {
    const at = `${req.method} ${req.url}`;
    seen[at] = (seen[at] || 0) + 1;
    wire.push({ at, names: req.rawHeaders.filter((_, i) => i % 2 === 0).map((name) => name.toLowerCase()) });
    if (at === 'POST /api/data/v9.2/accounts') return (seen[at] === 1 ? throttledAt(1001) : PLAY.status(204))(req, res);
    return throttledAt(3)(req, res);
  };
};
const ticketScript = (socket) => ['-e', `const auth = require(${JSON.stringify(AUTH)});
const { answerRetryAfter } = require(${JSON.stringify(path.join(PLUGIN_ROOT, 'engine', 'transport', 'answer-evidence.js'))});
const socket = ${socket === 'node' ? `require(${JSON.stringify(path.join(path.dirname(AUTH), 'node-transport.js'))}).nodeTransport(${JSON.stringify(ORG)}).request` : 'auth.makeRequest'};
const realSetTimeout = setTimeout;
global.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, ms === 2000 || ms === 4000 ? 0 : ms, ...rest);
const seen = { headers: [], beside: [] };
let first = null;
auth.dataverseRequest(${JSON.stringify(ORG)}, 'POST', 'accounts', ${JSON.stringify(BODY)}, { getToken: () => ${JSON.stringify(TOKEN)}, request: async (options) => {
  if (first === null) first = options;
  seen.headers.push(Reflect.ownKeys(options.headers).map(String));
  const [answer, beside] = await Promise.all([
    socket({ ...options, headers: { ...options.headers } }),
    socket({ ...options, url: options.url.replace(/accounts$/, 'AddSolutionComponent') }),
  ]);
  seen.beside.push([beside.statusCode, answerRetryAfter(beside)]);
  return answer;
} }).then(async (res) => {
  const later = await socket({ ...first, method: 'GET', body: null });
  Object.assign(seen, { status: res.status, later: [later.statusCode, answerRetryAfter(later)] });
  process.stdout.write(JSON.stringify(seen));
}, (error) => { process.stderr.write(error.message + '\\n'); process.exitCode = 1; });`];

test('on either socket, a raw POST\'s capture is its attempt\'s: a seam that copies its options and headers keeps it, and no other request takes it', { todo: TRACKED_OWNERSHIP }, async () => {
  const wires = { older: [], node: [] };
  const runs = await Promise.all(['older', 'node'].map((socket) => run(ticketScript(socket), Array(6).fill(ticketEnvironment(wires[socket])))));
  const PUBLIC = ['Authorization', 'Accept', 'OData-MaxVersion', 'OData-Version', 'Content-Type'];
  ['older', 'node'].forEach((socket, i) => {
    const ran = runs[i];
    assert.deepEqual([ran.exit, ran.stderr, ran.stdout && JSON.parse(ran.stdout)], [0, '', {
      headers: [PUBLIC, PUBLIC], beside: [[429, null], [429, null]], status: 204, later: [429, null],
    }], `${socket} socket`);
    const posts = wires[socket].filter((w) => w.at === 'POST /api/data/v9.2/accounts');
    const action = wires[socket].find((w) => w.at === 'POST /api/data/v9.2/AddSolutionComponent');
    assert.equal(posts.length, 2, `${socket} socket: the POST is sent again`);
    posts.forEach((post) => assert.deepEqual(post.names, action.names, `${socket} socket: nothing more on the wire than the action beside it`));
  });
});

// Two raw POSTs to one URL in one process, dispatched in the reverse of the order they were started: A's seam starts B and waits for it
// to settle before it dispatches A. B's POST is answered 204; A's is a protection 429 whose Retry-After is on header line 1001, so A is
// sent again only when its own capture reached its own dispatch - B's dispatch must not take it.
const reverseEnvironment = () => {
  let posts = 0;
  return (req, res) => {
    if (`${req.method} ${req.url}` !== 'POST /api/data/v9.2/accounts') return throttledAt(3)(req, res);
    posts += 1;
    return (posts === 2 ? throttledAt(1001) : PLAY.status(204))(req, res);
  };
};
const reverseScript = (socket) => ['-e', `const auth = require(${JSON.stringify(AUTH)});
const socket = ${socket === 'node' ? `require(${JSON.stringify(path.join(path.dirname(AUTH), 'node-transport.js'))}).nodeTransport(${JSON.stringify(ORG)}).request` : 'auth.makeRequest'};
const realSetTimeout = setTimeout;
global.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, ms === 2000 || ms === 4000 ? 0 : ms, ...rest);
const getToken = () => ${JSON.stringify(TOKEN)};
const settle = (p) => p.then((res) => res.status, (error) => error.message);
let b = null;
const a = auth.dataverseRequest(${JSON.stringify(ORG)}, 'POST', 'accounts', ${JSON.stringify(BODY)}, { getToken, request: async (options) => {
  if (b === null) {
    b = settle(auth.dataverseRequest(${JSON.stringify(ORG)}, 'POST', 'accounts', ${JSON.stringify(BODY)}, { getToken, request: socket }));
    await b;
  }
  return socket(options);
} });
settle(a).then(async (aStatus) => process.stdout.write(JSON.stringify({ a: aStatus, b: await b })));`];

test('on either socket, a raw POST\'s capture reaches its own dispatch when another POST to its URL is dispatched before it', { todo: TRACKED_OWNERSHIP }, async () => {
  const runs = await Promise.all(['older', 'node'].map((socket) => run(reverseScript(socket), Array(4).fill(reverseEnvironment()))));
  const seen = (ran) => [ran.stderr, ran.stdout && JSON.parse(ran.stdout), ran.received.filter((r) => r.method === 'POST' && r.path === '/api/data/v9.2/accounts').length];
  const expected = ['', { a: 204, b: 204 }, 3];
  assert.deepEqual({ older: seen(runs[0]), node: seen(runs[1]) }, { older: expected, node: expected });
});

// What each physical socket keeps privately of a 429's Retry-After lines: only a raw POST's attempt has them kept; a GET's 429 and the
// AddSolutionComponent action's carry nothing beside the answer the base commit's socket gave.
const keptScript = (socket, method, apiPath) => ['-e', `const auth = require(${JSON.stringify(AUTH)});
const { answerRetryAfter } = require(${JSON.stringify(path.join(PLUGIN_ROOT, 'engine', 'transport', 'answer-evidence.js'))});
const socket = ${socket === 'node' ? `require(${JSON.stringify(path.join(path.dirname(AUTH), 'node-transport.js'))}).nodeTransport(${JSON.stringify(ORG)}).request` : 'auth.makeRequest'};
const realSetTimeout = setTimeout;
global.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, ms === 2000 || ms === 4000 ? 0 : ms, ...rest);
const kept = [];
auth.dataverseRequest(${JSON.stringify(ORG)}, ${JSON.stringify(method)}, ${JSON.stringify(apiPath)}, ${method === 'POST' ? JSON.stringify(BODY) : 'null'}, { getToken: () => ${JSON.stringify(TOKEN)}, request: async (options) => {
  const answer = await socket(options);
  kept.push(answerRetryAfter(answer));
  return answer;
} }).then((res) => { process.stdout.write(JSON.stringify({ status: res.status, kept })); }, (error) => { process.stderr.write(error.message + '\\n'); process.exitCode = 1; });`];

test('on either socket, a 429\'s Retry-After lines are kept privately for a raw POST\'s attempt alone', async () => {
  const cases = [
    ['GET', 'accounts', Array(3).fill(throttledAt(3)), { status: 429, kept: [null, null, null] }],
    ['POST', 'AddSolutionComponent', Array(3).fill(throttledAt(3)), { status: 429, kept: [null, null, null] }],
    ['POST', 'accounts', [throttledAt(3), PLAY.status(204)], { status: 204, kept: [['7'], null] }],
  ];
  const runs = await Promise.all(cases.flatMap(([method, apiPath, answers]) => ['older', 'node'].map((socket) => run(keptScript(socket, method, apiPath), answers.slice()))));
  const ran = {};
  const expected = {};
  cases.forEach(([method, apiPath, , outcome], i) => ['older', 'node'].forEach((socket, j) => {
    const got = runs[i * 2 + j];
    ran[`${method} ${apiPath}, ${socket} socket`] = [got.stderr, got.stdout && JSON.parse(got.stdout)];
    expected[`${method} ${apiPath}, ${socket} socket`] = ['', outcome];
  }));
  assert.deepEqual(ran, expected);
});

// The Retry-After grammar (engine/transport/answer-evidence.js asksWait) as each physical socket reads it off the wire: a service
// protection 429 whose Retry-After asks for a wait is sent again and its retry answered 204; any other is handed back after one send.
// The clock of the process is fixed at NOW, so a date is ahead of it or not by its text alone.
const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const GRAMMAR = [
  ['7', true], ['0', false], ['000', false], ['0001', true], ['1.5', false], ['-1', false], ['+5', false],
  ['Thu, 01 Jan 2026 00:00:30 GMT', true], ['Wed, 31 Dec 2025 23:59:59 GMT', false], ['Fri, 01 Jan 2026 00:00:30 GMT', false],
  ['Thu, 01 Jan 2026 00:00:30 UTC', false], ['Thu, 31 Dec 2026 23:59:60 GMT', true], ['Thu, 01 Jan 2026 12:00:60 GMT', false],
  ['Thursday, 01-Jan-26 00:00:30 GMT', true], ['Thursday, 01-Jan-26 00:00:00 GMT', false], ['Tuesday, 31-Feb-15 12:00:00 GMT', false],
  ['Thu Jan  1 00:00:30 2026', true], ['Thu Jan 01 00:00:30 2026', true], ['soon', false], ['2026-01-01T00:00:30Z', false],
];
// One environment for every case: a request's `case` query names it; its first request is refused, its second answered 204.
function grammarEnvironment() {
  const seen = {};
  return (req, res) => {
    const at = Number(new URL(req.url, 'https://x').searchParams.get('case'));
    seen[at] = (seen[at] || 0) + 1;
    if (seen[at] > 1) return PLAY.status(204)(req, res);
    const bytes = Buffer.from(JSON.stringify(PROTECTION), 'utf8');
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': GRAMMAR[at][0], 'Content-Length': bytes.length });
    return res.end(bytes);
  };
}
const grammarScript = (socket) => ['-e', `const auth = require(${JSON.stringify(AUTH)});
const socket = ${socket === 'node' ? `require(${JSON.stringify(path.join(path.dirname(AUTH), 'node-transport.js'))}).nodeTransport(${JSON.stringify(ORG)}).request` : 'auth.makeRequest'};
Date.now = () => ${NOW};
const realSetTimeout = setTimeout;
global.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, ms === 2000 || ms === 4000 ? 0 : ms, ...rest);
(async () => {
  const out = [];
  for (let at = 0; at < ${GRAMMAR.length}; at++) {
    out.push(await auth.dataverseRequest(${JSON.stringify(ORG)}, 'POST', 'accounts?case=' + at, ${JSON.stringify(BODY)}, { getToken: () => ${JSON.stringify(TOKEN)}, request: socket })
      .then((res) => res.status, (error) => error.message));
  }
  process.stdout.write(JSON.stringify(out));
})();`];

test('on either socket, the Retry-After of a service protection 429 asks for a wait exactly as its grammar says', async () => {
  const runs = await Promise.all(['older', 'node'].map((socket) => run(grammarScript(socket), Array(GRAMMAR.length * 2).fill(grammarEnvironment()))));
  ['older', 'node'].forEach((socket, i) => {
    const ran = runs[i];
    assert.equal(ran.stderr, '', socket);
    const statuses = JSON.parse(ran.stdout);
    const sends = {};
    for (const r of ran.received) sends[r.path] = (sends[r.path] || 0) + 1;
    GRAMMAR.forEach(([value, waits], at) => {
      assert.deepEqual([statuses[at], sends[`/api/data/v9.2/accounts?case=${at}`]], waits ? [204, 2] : [429, 1], `${socket} socket: Retry-After: ${value}`);
    });
  });
});

// A delay as long as a header can carry, and values that ask for no wait, through either physical socket, with the decision's clock
// (the raw POST's own reads of Date.now, by where they are made) counted: a positive delay of any length is sent again; an all-zero
// delay, a malformed value and a date that is no real one are handed back after one send. None of them reads the clock.
const DELTAS = [
  [`1${'0'.repeat(309)}`, true], ['9'.repeat(310), true], ['0', false], ['000', false], ['0'.repeat(310), false],
  ['1.5', false], ['-1', false], ['+5', false], ['1e3', false], ['0x10', false], ['7s', false], ['soon', false],
  ['Fri, 01 Jan 2026 00:00:30 GMT', false], ['Thu, 30 Feb 2026 00:00:00 GMT', false],
];
function deltaEnvironment() {
  const seen = {};
  return (req, res) => {
    const at = Number(new URL(req.url, 'https://x').searchParams.get('case'));
    seen[at] = (seen[at] || 0) + 1;
    if (seen[at] > 1) return PLAY.status(204)(req, res);
    const bytes = Buffer.from(JSON.stringify(PROTECTION), 'utf8');
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': DELTAS[at][0], 'Content-Length': bytes.length });
    return res.end(bytes);
  };
}
const deltaScript = (socket) => ['-e', `const auth = require(${JSON.stringify(AUTH)});
const socket = ${socket === 'node' ? `require(${JSON.stringify(path.join(path.dirname(AUTH), 'node-transport.js'))}).nodeTransport(${JSON.stringify(ORG)}).request` : 'auth.makeRequest'};
const realNow = Date.now;
let decisionReads = 0;
Date.now = () => { if (/raw-post-send|answer-evidence/.test(new Error().stack)) decisionReads += 1; return realNow(); };
const realSetTimeout = setTimeout;
global.setTimeout = (fn, ms, ...rest) => realSetTimeout(fn, ms === 2000 || ms === 4000 ? 0 : ms, ...rest);
(async () => {
  const statuses = [];
  for (let at = 0; at < ${DELTAS.length}; at++) {
    statuses.push(await auth.dataverseRequest(${JSON.stringify(ORG)}, 'POST', 'accounts?case=' + at, ${JSON.stringify(BODY)}, { getToken: () => ${JSON.stringify(TOKEN)}, request: socket })
      .then((res) => res.status, (error) => error.message));
  }
  process.stdout.write(JSON.stringify({ statuses, decisionReads }));
})();`];

test('on either socket, a protection 429\'s 310-digit delay is sent again, and an all-zero or malformed one handed back, with no clock read', async () => {
  const runs = await Promise.all(['older', 'node'].map((socket) => run(deltaScript(socket), Array(DELTAS.length * 2).fill(deltaEnvironment()))));
  ['older', 'node'].forEach((socket, i) => {
    const ran = runs[i];
    assert.equal(ran.stderr, '', socket);
    const { statuses, decisionReads } = JSON.parse(ran.stdout);
    const sends = {};
    for (const r of ran.received) sends[r.path] = (sends[r.path] || 0) + 1;
    DELTAS.forEach(([value, waits], at) => {
      assert.deepEqual([statuses[at], sends[`/api/data/v9.2/accounts?case=${at}`]], waits ? [204, 2] : [429, 1], `${socket} socket: Retry-After: ${value.slice(0, 40)}`);
    });
    assert.equal(decisionReads, 0, `${socket} socket: the decision read no clock`);
  });
});

// A GOVERNED publish (send-hooks.js GOVERNED_ANSWER, the classifier of engine/transport/governed-answer.js) over each real Node socket, the
// reply read at the loopback environment's own TLS ingress: the service protection 429 observed on a real publish, its Retry-After lines
// VARIED in number and place. The view a caller is handed keeps the first of two Retry-After lines, and only the first 1000 header lines,
// so the classifier reads what each socket stamped of the reply's own lines: exactly one valid line is sent again after its wait, two -
// equal, conflicting, or the second past line 1000 - prove no single delay and are sent once, with no wait. One line past line 1000 is
// the delay the client waits by, though the view it hands back does not show it.
const SDK_HTTP = path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js');
const NODE_TRANSPORT = path.join(PLUGIN_ROOT, 'scripts', 'host', 'node-transport.js');
const SEND_HOOKS = path.join(PLUGIN_ROOT, 'engine', 'transport', 'send-hooks.js');
const GOVERNED = path.join(PLUGIN_ROOT, 'engine', 'transport', 'governed-answer.js');
const { OBSERVED_PROTECTION_BODY } = require('../helpers/observed-publish-answers.js');
// `at`: the Retry-After value on each header line that has one, `{ 3: '5', 1500: '7' }`; Content-Type is line 1, `X-Pad` lines fill the rest.
const protectedAt = (at) => (_req, res) => {
  res.sendDate = false;
  const bytes = Buffer.from(OBSERVED_PROTECTION_BODY, 'utf8');
  const raw = ['Content-Type', 'application/json; odata.metadata=minimal'];
  for (let line = 2; line <= Math.max(...Object.keys(at).map(Number)); line += 1) raw.push(...(at[line] === undefined ? ['X-Pad', 'p'] : ['Retry-After', at[line]]));
  res.writeHead(429, [...raw, 'Content-Length', String(bytes.length), 'Connection', 'close']);
  res.end(bytes);
};
const governedPublish = (socket) => ['-e', `const { createAzHttpClient } = require(${JSON.stringify(SDK_HTTP)});
const { GOVERNED_ANSWER } = require(${JSON.stringify(SEND_HOOKS)});
const request = ${socket === 'node' ? `require(${JSON.stringify(NODE_TRANSPORT)}).nodeTransport(${JSON.stringify(ORG)}).request` : `require(${JSON.stringify(AUTH)}).makeRequest`};
const waits = [];
const http = createAzHttpClient(${JSON.stringify(ORG)}, { getToken: () => ${JSON.stringify(TOKEN)}, request, random: () => 0, sleep: async (ms) => { waits.push(ms); } });
const governed = { [GOVERNED_ANSWER]: (...args) => require(${JSON.stringify(GOVERNED)}).rule(...args) };
http.post(${JSON.stringify(`${ORG}/api/data/v9.2/PublishXml`)}, { ParameterXml: '<importexportxml><entities><entity>contoso_task</entity></entities></importexportxml>' }, governed)
  .then((res) => res.status, (error) => error.status || error.message)
  .then((status) => process.stdout.write(JSON.stringify({ status, waits })));`];
const GOVERNED_LINES = [
  ['one Retry-After line', { 3: '5' }, true],
  ['one Retry-After line past line 1000', { 1500: '5' }, true],
  ['two equal Retry-After lines', { 3: '5', 4: '5' }, false],
  ['two conflicting Retry-After lines', { 3: '5', 4: '7' }, false],
  ['a second, conflicting, Retry-After line past line 1000', { 3: '5', 1500: '7' }, false],
  ['two conflicting Retry-After lines, both past line 1000', { 1200: '5', 1500: '7' }, false],
];
test('a governed publish refused by service protection over either Node socket is sent again only for ONE valid Retry-After line, wherever it stands', async () => {
  const cases = GOVERNED_LINES.flatMap(([label, at, valid]) => ['older', 'node'].map((socket) => ({ label, at, valid, socket })));
  const runs = await Promise.all(cases.map(({ at, socket }) => run(governedPublish(socket), [protectedAt(at), PLAY.status(204)])));
  cases.forEach((c, i) => assert.ok(runs[i].received.every((r) => r.method === 'POST' && r.path === '/api/data/v9.2/PublishXml'), `${c.label}, ${c.socket} socket`));
  // The wire first: how many times the publish reached the environment, then what the client waited and handed back - every case in one
  // table, so a failure shows each one's outcome.
  const seen = (sends, ended) => ({ sends, ...ended });
  assert.deepEqual(
    Object.fromEntries(cases.map((c, i) => [`${c.label}, ${c.socket} socket`, seen(runs[i].received.length, runs[i].stdout ? JSON.parse(runs[i].stdout) : runs[i].stderr.slice(0, 200))])),
    Object.fromEntries(cases.map((c) => [`${c.label}, ${c.socket} socket`, seen(c.valid ? 2 : 1, { status: c.valid ? 204 : 429, waits: c.valid ? [5000] : [] })])),
  );
});
