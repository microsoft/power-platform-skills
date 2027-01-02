'use strict'; // @test area=build layer=entry kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Through each stock apply root, a column change set the service refuses keeps the build's fallback: the columns are created one at a
// time, as before. The fallback needs the write permission only a stock apply composition mints (engine/transport/write-outcome.js), so
// these runs are the positive controls of that rule, each through the REAL root with nothing of its write path supplied:
//   1. the build command line's apply          (build-model-app.js main, in a child process the route oracle records)
//   2. provision-entities.js --apply           (a child process over the lifecycle organisation)
//   3. runBuildCommand(input) with opts.apply  (in this process, over the in-memory socket of helpers/engine-entry-route.js)
//   4. the Node engine host's app.build        (createNodeEngine({ env, defaults: true }), in a child process the oracle records)
// and, beside them, the other outcomes the stock routes keep: a change set its transport proved was never sent, a 401 whose fresh
// credential cannot be had, a SQL deadlock, the new table's lag, the service's own captured refusal, and the build's fence - before the
// change set left and after its refusal. What each run replaces is below the composition: the organisation that answers (the oracle's
// scenario, the lifecycle organisation behind the plugin's own HTTP client, the in-memory socket), never a client, session or port.
//
// Last, a public view of the run's own SDK: the data model of root 2 is handed views made through the SDK's public `withTransport`
// (helpers/stock-root-view-preload.js), and none of them falls back - however innocently it passes the transport through - while the
// unviewed parent does. A relaying view is handed no receipt to relay, and the parent a view was derived from keeps its fallback. And
// unauthorized controls of root 4: the same app.build of a host handed one port of the caller's own, which adds nothing, is no longer a
// stock composition and reads the refused change set by key - also when a host's own postRaw is put in place on its session's gated front
// (helpers/stock-root-front-preload.js).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { runBuild, ENV } = require('../helpers/engine-app-build-runs.js');
const answers = require('../helpers/stock-root-answers-preload.js');
const fence = require('../helpers/stock-root-fence-preload.js');
const front = require('../helpers/stock-root-front-preload.js');
const { engineEntryOver } = require('../helpers/engine-entry-route.js');
const { spec: orgSpec } = require('../helpers/route-oracle-org.js');
const { answer: managedAnswer, failedPart } = require('../helpers/managed-batch.js');

const root = makeTempDir('stock-apply-roots-');
const HELPERS = path.join(SORTED_TESTS_DIR, 'helpers');
const SCRIPT = path.resolve(PLUGIN_ROOT, 'scripts', 'provision-entities.js');

// --- the answers -------------------------------------------------------------------------------------------------------------------------------------------
// A change set refused outright, as the service answers one whose operation it will not run (one JSON error, no multipart).
const REFUSAL = { code: '0x80040203', message: 'Invalid argument.' };
const REFUSED = { status: 400, headers: { 'Content-Type': 'application/json; odata.metadata=minimal', 'OData-Version': '4.0' }, body: JSON.stringify({ error: REFUSAL }) };
const DEADLOCK = ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205';
// A change set's multipart answer of one failed operation:
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api#handling-errors
const multipart = (status, line, error) => ({
  status,
  headers: { 'content-type': 'multipart/mixed; boundary=batchresponse_m' },
  body: ['--batchresponse_m', 'Content-Type: multipart/mixed; boundary=changesetresponse_m', '',
    '--changesetresponse_m', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 1', '',
    `HTTP/1.1 ${line}`, 'Content-Type: application/json; odata.metadata=minimal', '', JSON.stringify({ error }),
    '--changesetresponse_m--', '--batchresponse_m--', ''].join('\r\n'),
});
const captured = managedAnswer(400, [failedPart(1)]);

// --- roots 1 and 4: the oracle's cold build (table contoso_project, columns contoso_status and contoso_due) ------------------------------------------------
const APPLY = ['--env', ENV, '--spec', '@app-spec.json', '--apply', '--non-interactive'];
// A token of the caller's own source (as engine-node-app-build-direct.test.js hands one): the exception createNodeEngine({ tokens }) keeps.
const SUPPLIED = [
  Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
  Buffer.from(JSON.stringify({ aud: 'synthetic', exp: Math.floor(Date.UTC(2100, 0, 1) / 1000), test: 'caller' })).toString('base64url'),
  'synthetic-signature-caller-not-a-credential',
].join('.');
const oracleRun = (name, how, ...preloadsOf) => {
  const work = path.join(root, name);
  fs.mkdirSync(work, { recursive: true });
  return runBuild(path.join(work, 'run'), { ...how, preloads: preloadsOf.map((made) => made(work)) });
};
const refuseBatch = (work) => answers.preloadFile(work, [{ op: '^POST /\\$batch$', answer: REFUSED }]);
// The column sends of a recorded run: `POST $batch` and `POST Attributes`, in order (a send is "METHOD url").
const columnSends = (run) => run.sends.map((s) => s.split(' ')).filter(([m, u]) => m === 'POST' && /\/(\$batch|Attributes)$/.test(new URL(u).pathname))
  .map(([m, u]) => `${m} ${new URL(u).pathname.split('/').pop()}`);
const PROJECT_REFUSED = '⚠ could not create the 2 ordinary column(s) of table contoso_project in one request (HTTP 400: Invalid argument.) — creating them one by one';
const LEASE_FINISHED = '⚠ could not create the 2 ordinary column(s) of table contoso_project in one request (a call was not sent: its lease has finished) — creating them one by one';
const FENCED_COLUMN = '✗ column contoso_project.contoso_status (Choice) — a call was not sent: its lease has finished';

const FRONT_LOGS = Object.fromEntries(['receipt on the second send', 'receipt told by the host'].map((variant, i) => {
  const name = `front-${i + 1}`;
  return [variant, { name, file: path.join(root, name, 'front.json') }];
}));
const FAILED_500 = { status: 500, headers: { 'Content-Type': 'application/json; odata.metadata=minimal', 'OData-Version': '4.0' }, body: JSON.stringify({ error: { code: '0x80040216', message: 'An unexpected error occurred.' } }) };
// Every child starts at once: each is its own process.
const oracle = {
  // The app's own first publish - after its table's, its dashboard's and its icon's - answered with a plain 500.
  appPublish: oracleRun('app-publish', { argv: APPLY }, (work) => answers.preloadFile(work, [{ op: '^POST /PublishXml$', call: 4, answer: FAILED_500 }])),
  command: oracleRun('command', { argv: APPLY }, refuseBatch),
  direct: oracleRun('direct', { direct: {} }, refuseBatch),
  supplied: oracleRun('supplied', { direct: { supplied: SUPPLIED } }, refuseBatch),
  // The same app.build, of a host handed one port of the caller's own that adds nothing: no longer the stock composition, so unauthorized.
  ported: oracleRun('ported', { direct: { ports: ['journal'] } }, refuseBatch),
  // The same unauthorized app.build, its session's gated front given a host's own postRaw in place (helpers/stock-root-front-preload.js).
  ...Object.fromEntries(Object.entries(FRONT_LOGS).map(([variant, log]) => [variant, oracleRun(log.name, { direct: { ports: ['journal'] } }, (work) => front.preloadFile(work, variant, log.file))])),
  // The build's attempt lease cancelled when the new table is read back: the change set meets the finished lease before it is sent.
  fencedBefore: oracleRun('fenced-before', { argv: APPLY }, (work) => fence.preloadFile(work, { op: '^GET /EntityDefinitions\\([0-9a-f-]+\\)\\?\\$select=LogicalName,EntitySetName,PrimaryIdAttribute' })),
  // ... and when the change set's refusal arrives: the fallback is taken, and its first column meets the finished lease.
  fencedAfter: oracleRun('fenced-after', { argv: APPLY }, refuseBatch, (work) => fence.preloadFile(work, { op: '^POST /\\$batch$' })),
};

function assertFellBack(run, label) {
  assert.equal(run.exit, 0, `${label}: ${run.stderr.slice(-1500)}`);
  assert.deepEqual(columnSends(run), ['POST $batch', 'POST Attributes', 'POST Attributes'], `${label}: the change set, then each column on its own`);
  assert.ok(run.stderr.includes(PROJECT_REFUSED), `${label}: the fallback is said`);
  assert.match(run.stderr, /\[3\/12\] ✓ column contoso_project\.contoso_status \(Choice\)/, label);
  assert.match(run.stderr, /\[4\/12\] ✓ column contoso_project\.contoso_due \(DateTime\)/, label);
}

test('root 1, the build command line: a refused change set falls back to one column at a time', async () => {
  const run = await oracle.command;
  assertFellBack(run, 'the command');
  assert.match(run.stderr, /build complete — 11 created, 1 skipped, 0 failed/);
});

// Whether the SDK keeps that app or removes it, the workspace must say its create is not finished: by that the next run knows the app (unfinished-app-build.test.js).
// Off (the kept app's copy left as synced, or its session refusing to put it back): the metadata is there, and the next run sends a second create.
test('root 1, the build command line: a new app whose own first publish is answered with a 500 stops owed, its workspace copy marked as not sent', async () => {
  const run = await oracle.appPublish;
  assert.match(run.publishes[3], /<appmodule>/, 'the app\'s publish was the one answered so');
  assert.equal(run.publishes.length, 4, 'and nothing was published after it');
  assert.equal(run.exit, 1);
  assert.equal(JSON.parse(run.stdout).code, 'publish-owed', run.stdout);
  const files = Object.keys(run.files).filter((file) => /\/apps\/.+\.json$/.test(file)).sort();
  assert.equal(files.length, 2, files.join(' | '));
  const id = /^app\/\.maker-workspace\/apps\/([0-9a-f-]{36})\.json$/.exec(files[1])?.[1];
  assert.ok(id, 'the unfinished app keeps its workspace copy');
  assert.equal(files[0], `app/.maker-workspace/.metadata/apps/${id}.sent.json`, 'the only other app file is its send receipt, not a confirmed baseline');
  assert.doesNotMatch(run.stderr, /could not record/);
});

test('root 4, the Node engine host\'s app.build with its defaults: a refused change set falls back to one column at a time', async () => {
  assertFellBack(await oracle.direct, 'app.build');
});

test('the one named exception: app.build of a host given the caller\'s own token source keeps the fallback it has today', async () => {
  const run = await oracle.supplied;
  assertFellBack(run, 'app.build with tokens');
  assert.ok(run.sends.length > 0);
});

test('app.build of a host handed a port of the caller\'s own is not a stock composition: the same refusal is read by key, and no column is created on its own', async () => {
  const run = await oracle.ported;
  assert.equal(run.exit, 1, run.stderr.slice(-1500));
  assert.deepEqual(columnSends(run), ['POST $batch'], 'the change set, and no column on its own');
  assert.ok(!run.stderr.includes(PROJECT_REFUSED), 'no fallback is said');
  assert.match(run.stdout + run.stderr, /the answer to the request that creates the 2 ordinary column\(s\) of table contoso_project was uncertain \(HTTP 400 \(0x80040203\)\)/);
});

// A host's own postRaw, put in place on the gated front of that unauthorized build's session client (the same object, its change set now
// sent through the host's code), for both ways a refusal record could reach the session: the receipt handed on with a second send only,
// after the first committed - the front admits one send per call, so the second is refused before it leaves, and the session hears that
// it was never sent - and a refusal the host forges after its one send committed, told to the receipt if the options carry one. The
// session holds no write permission, so they carry none, and neither answer is taken as a clean refusal: the change set's columns are
// read by key and adopted, and none is created on its own.
const ADOPTED = '⚠ the answer to the request that creates the 2 ordinary column(s) of table contoso_project was lost or could not be read';
for (const [variant, why] of [['receipt on the second send', /\(Transport failure reaching [^)]*\$batch: a request was not sent: it carries a ticket its own call did not hand on\), but the table has every one of them/],
  ['receipt told by the host', /\(HTTP 400\), but the table has every one of them/]]) {
  test(`a host's postRaw put in place on the gated front of an unauthorized app.build, ${variant}: the change set is read by key and adopted, and no column is created on its own`, async () => {
    const run = await oracle[variant];
    const seen = JSON.parse(fs.readFileSync(FRONT_LOGS[variant].file, 'utf8'));
    assert.equal(seen.fronts, 1, 'the host replaced the front\'s postRaw in place');
    assert.equal(seen.calls, 1, 'the change set went through the host\'s method');
    assert.equal(seen.receipts, 0, 'an unauthorized session hands no receipt');
    assert.deepEqual(columnSends(run), ['POST $batch'], 'one change set left, and no column on its own');
    assert.ok(run.sends.some((s) => /^GET \S*\/EntityDefinitions\(LogicalName='contoso_project'\)\/Attributes\(LogicalName='contoso_status'\)/.test(s)), 'its columns are read by key');
    assert.ok(!run.stderr.includes('creating them one by one'), 'no fallback is said');
    assert.ok(run.stderr.includes(ADOPTED), run.stderr.slice(-1500));
    assert.match(run.stderr, why);
    assert.equal(run.exit, 0, run.stderr.slice(-1500));
  });
}

test('root 3, runBuildCommand with an apply: a refused change set falls back to one column at a time', async (t) => {
  const batch = (req) => req.method === 'POST' && new URL(req.url).pathname.endsWith('/$batch');
  const route = engineEntryOver(t, { answer: (req) => (batch(req) ? { statusCode: 400, headers: { ...REFUSED.headers }, body: REFUSED.body } : null) });
  const spec = orgSpec({ entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
    columns: [{ schemaName: 'contoso_status', displayName: 'Status', type: 'Choice', options: [{ label: 'Open', value: 1 }, { label: 'Closed', value: 2 }] }, { schemaName: 'contoso_due', displayName: 'Due', type: 'DateTime' }] }] });
  const out = await route.apply(spec).result;
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 400));
  const sends = route.wire.filter((w) => w.method === 'POST' && /\/(\$batch|Attributes)$/.test(new URL(w.url).pathname)).map((w) => `POST ${new URL(w.url).pathname.split('/').pop()}`);
  assert.deepEqual(sends, ['POST $batch', 'POST Attributes', 'POST Attributes']);
});

test('the build\'s fence, before the change set left: nothing of it is sent, the fallback is said, and the first column stops at the finished lease', async () => {
  const run = await oracle.fencedBefore;
  assert.equal(run.exit, 1);
  assert.deepEqual(columnSends(run), []);
  assert.ok(run.stderr.includes(LEASE_FINISHED), run.stderr.slice(-1500));
  assert.ok(run.stderr.includes(FENCED_COLUMN));
  assert.match(run.stderr, /data-model failed: a call was not sent: its lease has finished/);
});

test('the build\'s fence, after the change set\'s refusal: the fallback is taken, and its first column is not sent past the finished lease', async () => {
  const run = await oracle.fencedAfter;
  assert.equal(run.exit, 1);
  assert.deepEqual(columnSends(run), ['POST $batch']);
  assert.ok(run.stderr.includes(PROJECT_REFUSED), run.stderr.slice(-1500));
  assert.ok(run.stderr.includes(FENCED_COLUMN));
});

// --- root 2: provision-entities.js --apply over the lifecycle organisation (table contoso_ticket, columns contoso_title and contoso_size) ------------------
// The plugin's own HTTP client sends to the organisation through the request port it is handed (helpers/write-pin-lifecycle-org-preload.js),
// faulted where a rule says (helpers/write-pin-faults-preload.js), and every request is recorded (helpers/write-request-recorder-preload.js).
const ORDINARY = [{ schemaName: 'contoso_title', displayName: 'Title', type: 'Text' }, { schemaName: 'contoso_size', displayName: 'Size', type: 'Integer' }];
function standalone(name, batch, { env = {}, view = null } = {}) {
  const dir = path.join(root, `standalone-${name}`);
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app', 'app-spec.json'), JSON.stringify({ schemaVersion: 2, solution: { uniqueName: 'ContosoRoots', displayName: 'Roots', publisherPrefix: 'contoso' }, app: { name: 'Roots' }, relationships: [],
    entities: [{ schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: ORDINARY }] }));
  const inherited = { ...process.env };
  for (const key of Object.keys(inherited)) if (/^(GENPAGE_ENABLE_|FAKE_|WRITE_PIN_|STOCK_ROOT_|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/i.test(key)) delete inherited[key];
  const log = path.join(dir, 'requests.json');
  const args = ['--require', path.join(HELPERS, 'write-request-recorder-preload.js'), ...(view ? ['--require', path.join(HELPERS, 'stock-root-view-preload.js')] : []),
    SCRIPT, '--env', 'https://contoso.crm.dynamics.com', '--input', '@app/app-spec.json', '--apply'];
  const child = spawn(process.execPath, args, {
    cwd: dir,
    env: { ...inherited, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: path.join(dir, 'config'), TMP: path.join(dir, 'tmp'), TEMP: path.join(dir, 'tmp'), TMPDIR: path.join(dir, 'tmp'),
      WRITE_PIN_INNER_PRELOAD: path.join(HELPERS, 'write-pin-faults-preload.js'), WRITE_PIN_FAULTS_INNER: path.join(HELPERS, 'write-pin-lifecycle-org-preload.js'),
      WRITE_PIN_FAULTS: JSON.stringify([{ method: 'POST', path: '^/\\$batch$', nth: batch.nth || 1, answer: batch.answer }]), WRITE_PIN_REQUEST_LOG: log, ...(view ? { STOCK_ROOT_VIEW: view } : {}), ...env },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => { stdout += c; });
  child.stderr.on('data', (c) => { stderr += c; });
  return new Promise((resolve) => child.on('close', (status) => {
    const requests = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : [];
    resolve({ status, stdout, stderr, requests });
  }));
}
// The data model's column traffic of a run, one letter a request:
//   B  POST /$batch                                                    the change set
//   L  GET /EntityDefinitions(<id>)/Attributes?$select=MetadataId,LogicalName      one read of the table's columns
//   C  POST /EntityDefinitions(LogicalName='contoso_ticket')/Attributes          a column on its own
//   K  GET /EntityDefinitions(LogicalName='contoso_ticket')/Attributes(LogicalName='<column>')?...   a column read by its key
function shapeOf(run) {
  return run.requests.map((r) => {
    const u = new URL(r.url);
    const where = decodeURIComponent(u.pathname.replace(/^\/api\/data\/v9\.\d/, '') + u.search);
    if (r.method === 'POST' && where === '/$batch') return 'B';
    if (r.method === 'GET' && /^\/EntityDefinitions\([^)]*\)\/Attributes\?\$select=MetadataId,LogicalName$/.test(where)) return 'L';
    if (r.method === 'POST' && where === "/EntityDefinitions(LogicalName='contoso_ticket')/Attributes") return 'C';
    if (r.method === 'GET' && /^\/EntityDefinitions\(LogicalName='contoso_ticket'\)\/Attributes\(LogicalName='[^']+'\)\?/.test(where)) return 'K';
    return null;
  }).filter(Boolean).join(' ');
}
const TICKET = (why) => `⚠ could not create the 2 ordinary column(s) of table contoso_ticket in one request (${why}) — creating them one by one`;
const UNAUTHORIZED = 'Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/$batch: Failed to refresh Azure CLI token for https://contoso.crm.dynamics.com. Run \'az login\' first.';
const STANDALONE = [
  ['a refused change set', { answer: { status: 400, code: REFUSAL.code, message: REFUSAL.message } }, {}, 'B C C', TICKET('HTTP 400: Invalid argument.')],
  ['a change set its transport proved was never sent', { answer: 'unsent' }, {}, 'B C C', TICKET('Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/$batch: Request failed: getaddrinfo EAI_AGAIN contoso.crm.dynamics.com')],
  ['a change set refused with a 401 whose fresh credential cannot be had', { answer: { status: 401, headers: { 'www-authenticate': 'Bearer authorization_uri=https://login.microsoftonline.com/common' }, body: '' } }, { WRITE_PIN_NO_FRESH_TOKEN: '1' }, 'B L C C', TICKET(UNAUTHORIZED)],
  ['a change set that lost a SQL deadlock', { answer: multipart(500, '500 Internal Server Error', { code: '0x80044150', message: DEADLOCK }) }, {}, 'B L C C', TICKET(`HTTP 500:${DEADLOCK}`)],
  ['a change set refused with the new table\'s lag', { answer: multipart(400, '400 Bad Request', { code: '0x80040216', message: 'An unexpected error occurred.' }) }, {}, 'B L B L',
    '⚠ creating the 2 ordinary column(s) of table contoso_ticket in one request was refused just after the table was created (HTTP 400 0x80040216) — checking whether it exists before a bounded retry'],
  ['the service\'s captured atomic failure of one operation', { answer: { status: captured.statusCode, headers: captured.headers, body: captured.body } }, {}, 'B C C',
    TICKET('HTTP 400: A record was not created or updated because a duplicate of the current record already exists.')],
].map(([label, batch, env, shape, warning]) => ({ label, shape, warning, run: standalone(label.replace(/\W+/g, '-').slice(0, 40), batch, { env }) }));

test('root 2, provision-entities.js --apply: each outcome the stock route keeps, with the requests and the warning it always gave', async () => {
  for (const { label, shape, warning, run } of STANDALONE) {
    const got = await run;
    assert.equal(got.status, 0, `${label}: ${got.stderr.slice(-1500)}`);
    assert.equal(shapeOf(got), shape, `${label}: the requests`);
    assert.ok(got.stderr.includes(warning), `${label}: ${got.stderr.slice(-800)}`);
    assert.equal(JSON.parse(got.stdout).ok, true, label);
  }
});

// --- root 2, the change set's answer as octets through the command line's own socket -------------------------------------------------------------------
// The same route, with the stock Node socket in front of the organisation (helpers/batch-answer-socket-preload.js): the first change set is
// answered by a loopback peer with the octets below, after the organisation applied it or not. An outer 200 whose two operations were each
// refused (403) falls back one column at a time; the same answer with an octet that is not UTF-8 inside an error message, an operation header
// whose name is no token, or blank bytes past an operation's declared Content-Length proves no refusal: the columns are read by key, in order.
const REFUSED_403 = JSON.stringify({ error: REFUSAL });
const operation = (id, extra = []) => ['--changesetresponse_m', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${id}`, '',
  'HTTP/1.1 403 Forbidden', 'Content-Type: application/json; odata.metadata=minimal', ...extra, '', REFUSED_403];
// The one part a refused change set is answered with, its body as it is or in chunks (RFC 9112 section 7.1).
const oneRefused = (chunked) => ['--batchresponse_m', 'Content-Type: multipart/mixed; boundary=changesetresponse_m', '',
  ...(chunked ? [...operation(1, ['Transfer-Encoding: chunked']).slice(0, -1), Buffer.byteLength(REFUSED_403).toString(16), REFUSED_403, '0', '', ''] : operation(1)),
  '--changesetresponse_m--', '--batchresponse_m--', ''].join('\r\n');
const twoRefused = (first = []) => ['--batchresponse_m', 'Content-Type: multipart/mixed; boundary=changesetresponse_m', '',
  ...operation(1, first), ...operation(2), '--changesetresponse_m--', '--batchresponse_m--', ''].join('\r\n');
const BYTES = {
  'well formed': Buffer.from(twoRefused()),
  'an octet that is not UTF-8': (() => {
    const text = twoRefused();
    const at = text.indexOf('Invalid argument.') + 'Invalid '.length;
    return Buffer.concat([Buffer.from(text.slice(0, at)), Buffer.from([0xff]), Buffer.from(text.slice(at))]);
  })(),
  'a header name that is no token': Buffer.from(twoRefused(['Bad@Name: 1'])),
  'blank bytes past a declared length': Buffer.from(twoRefused([`Content-Length: ${Buffer.byteLength(REFUSED_403)}`]).replace(`${REFUSED_403}\r\n--changesetresponse_m\r\n`, `${REFUSED_403}\r\n\r\n\r\n--changesetresponse_m\r\n`)),
};
const SOCKET_PRELOAD = path.join(HELPERS, 'batch-answer-socket-preload.js');
const throughSocket = (name, bytes, apply) => {
  const dir = path.join(root, `standalone-${name}`);
  return standalone(name, {}, { env: { WRITE_PIN_INNER_PRELOAD: SOCKET_PRELOAD, WRITE_PIN_SOCKET_INNER: path.join(HELPERS, 'write-pin-lifecycle-org-preload.js'),
    WRITE_PIN_SOCKET_ANSWER: JSON.stringify({ nth: 1, apply, status: 200, headers: { 'content-type': 'multipart/mixed; boundary=batchresponse_m' }, body64: bytes.toString('base64') }),
    WRITE_PIN_SOCKET_LOG: path.join(dir, 'socket.json') } }).then((run) => ({ ...run, socket: JSON.parse(fs.readFileSync(path.join(dir, 'socket.json'), 'utf8')) }));
};
const KEYED = ["GET /EntityDefinitions(LogicalName='contoso_ticket')/Attributes(LogicalName='contoso_title')", "GET /EntityDefinitions(LogicalName='contoso_ticket')/Attributes(LogicalName='contoso_title')/Microsoft.Dynamics.CRM.StringAttributeMetadata",
  "GET /EntityDefinitions(LogicalName='contoso_ticket')/Attributes(LogicalName='contoso_size')", "GET /EntityDefinitions(LogicalName='contoso_ticket')/Attributes(LogicalName='contoso_size')/Microsoft.Dynamics.CRM.IntegerAttributeMetadata"];
const keyedOf = (served) => served.filter((s) => s.startsWith("GET /EntityDefinitions(LogicalName='contoso_ticket')/Attributes(LogicalName='")).map((s) => s.replace(/\?.*$/, ''));
const SOCKET_RUNS = Object.fromEntries(Object.entries(BYTES).flatMap(([label, bytes], i) => [
  [`${label}, applied`, throughSocket(`socket-${i}-applied`, bytes, true)],
  [`${label}, not applied`, throughSocket(`socket-${i}-unapplied`, bytes, false)],
]));
// The warning quotes the SDK's own reading of the answer, "unknown" for each: one whose text is not UTF-8 reaches it as bytes (grouped-answer.js groupedBody).
const READ_BACK = /⚠ the answer to the request that creates the 2 ordinary column\(s\) of table contoso_ticket was lost or could not be read \((HTTP \d{3} from .*)\), but the table has every one of them/;
const UNREAD = "HTTP 200 from https://contoso.crm.dynamics.com/api/data/v9.0/$batch: atomic write of 2 column(s) on 'contoso_ticket' cannot be confirmed: the $batch response could not be parsed as a change set, so the outcome is unknown";
const ONE_REFUSED = Object.entries({ 'as it is': oneRefused(false), 'in chunks': oneRefused(true) })
  .map(([label, text], i) => [label, throughSocket(`socket-one-${i}`, Buffer.from(text), false)]);
const FF_IN_MESSAGE = Buffer.concat([Buffer.from('"Invalid '), Buffer.from([0xff]), Buffer.from('argument."')]);

test('root 2 through the command line\'s own socket: two refused operations, well formed, fall back one column at a time as before', async () => {
  const run = await SOCKET_RUNS['well formed, not applied'];
  assert.equal(run.status, 0, run.stderr.slice(-1500));
  assert.equal(shapeOf(run), 'B C C');
  // The SDK's own words are quoted: one that holds an atomic set to one refusal reads none in two, and the plugin's own reading decides either way.
  assert.ok(['HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.0/$batch: atomic write of 2 column(s) on \'contoso_ticket\' was rolled back: the change set reported HTTP 403', UNREAD].some((said) => run.stderr.includes(TICKET(said))), run.stderr.slice(-800));
  assert.equal(JSON.parse(run.stdout).ok, true);
});

test('root 2 through the command line\'s own socket: a change set refused with one part, its body as it is or in chunks, falls back one column at a time', async () => {
  for (const [label, pending] of ONE_REFUSED) {
    const run = await pending;
    assert.equal(run.status, 0, `${label}: ${run.stderr.slice(-1500)}`);
    assert.equal(shapeOf(run), 'B C C', label);
    assert.ok(run.stderr.includes('could not create the 2 ordinary column(s) of table contoso_ticket in one request'), `${label}: ${run.stderr.slice(-800)}`);
    assert.equal(JSON.parse(run.stdout).ok, true, label);
  }
});

for (const label of Object.keys(BYTES).filter((l) => l !== 'well formed')) {
  test(`root 2 through the command line's own socket: an applied change set answered with ${label} is read by key and adopted, no column created on its own`, async () => {
    const run = await SOCKET_RUNS[`${label}, applied`];
    if (label.includes('UTF-8')) assert.ok(Buffer.from(run.socket.tape, 'base64').includes(FF_IN_MESSAGE), 'the peer emitted the octet FF inside the first message');
    assert.match(shapeOf(run), /^B( K)+$/, `the change set, then its columns read by key (${shapeOf(run)})`);
    assert.equal(run.status, 0, run.stderr.slice(-1500));
    assert.deepEqual(keyedOf(run.socket.served), KEYED, 'each column read by its key, in declaration order, with its own cast');
    const said = READ_BACK.exec(run.stderr);
    assert.ok(said, run.stderr.slice(-800));
    assert.equal(said[1], label.includes('UTF-8') ? UNREAD.replace('could not be parsed as a change set, so the outcome', "had no readable body, so the change set's outcome") : UNREAD);
    assert.ok(!run.stderr.includes('creating them one by one'), 'no fallback');
    assert.equal(JSON.parse(run.stdout).ok, true);
  });
  test(`root 2 through the command line's own socket: a change set not applied and answered with ${label} stops after its columns are read by key`, async () => {
    const run = await SOCKET_RUNS[`${label}, not applied`];
    assert.match(shapeOf(run), /^B( K)+$/, `one change set, then its columns read by key, and nothing created on its own (${shapeOf(run)})`);
    assert.equal(run.status, 1, run.stderr.slice(-1500));
    assert.deepEqual(keyedOf(run.socket.served).filter((s) => s.endsWith("(LogicalName='contoso_title')")).length, 3, 'three keyed rounds');
    assert.match(run.stderr, /data-model failed: /, run.stderr.slice(-800));
    assert.ok(!run.stderr.includes('creating them one by one'), 'no fallback');
  });
}

// An octet that is not UTF-8 in an operation's header field value (legal opaque field content, RFC 9110 section 5.5) is no malformation: the
// same two refused operations fall back one column at a time, with the requests, the warning and the exit the well-formed answer gives.
// The table's id the organisation draws afresh each run, put as `<id>`: every other byte of a served request is compared as it is.
const servedOf = (run) => run.socket.served.map((s) => s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>'));
const OBS_TEXT = (() => { const bytes = Buffer.from(twoRefused(['X-Reason: caf\u0000'])); bytes[bytes.indexOf(0)] = 0xe9; return throughSocket('socket-obs-text', bytes, false); })();
test('root 2 through the command line\'s own socket: two refused operations, one with an E9 octet in a header value, fall back one column at a time as before', async () => {
  const [run, plain] = [await OBS_TEXT, await SOCKET_RUNS['well formed, not applied']];
  assert.ok(Buffer.from(run.socket.tape, 'base64').includes(Buffer.concat([Buffer.from('X-Reason: caf'), Buffer.from([0xe9])])), 'the peer emitted the octet E9 in the header value');
  assert.equal(run.status, 0, run.stderr.slice(-1500));
  assert.equal(shapeOf(run), 'B C C');
  assert.deepEqual(servedOf(run), servedOf(plain), 'the requests the well-formed answer gives');
  const warnings = (r) => r.stderr.split('\n').filter((line) => line.includes('⚠'));
  assert.deepEqual(warnings(run), warnings(plain), 'the warning the well-formed answer gives');
  assert.equal(JSON.parse(run.stdout).ok, true);
});
// An applied change set whose one answered operation succeeded carries no refusal: its columns are read by key and adopted with no warning, as
// before, with an operation header whose name is no token or blank bytes past an operation's declared length as well.
const oneSucceeded = (extra = [], body = '{}') => ['--batchresponse_m', 'Content-Type: multipart/mixed; boundary=changesetresponse_m', '', '--changesetresponse_m', 'Content-Type: application/http',
  'Content-Transfer-Encoding: binary', 'Content-ID: 1', '', 'HTTP/1.1 200 OK', 'Content-Type: application/json; odata.metadata=minimal', ...extra, '', body, '--changesetresponse_m--', '--batchresponse_m--', ''].join('\r\n');
const SUCCEEDED_RUNS = Object.fromEntries(Object.entries({
  'well formed': Buffer.from(oneSucceeded()),
  'a header name that is no token': Buffer.from(oneSucceeded(['Bad@Name: 1'])),
  'blank bytes past a declared length': Buffer.from(oneSucceeded(['Content-Length: 2'], '{}\r\n\r\n')),
}).map(([label, bytes], i) => [label, throughSocket(`socket-ok-${i}`, bytes, true)]));
for (const label of Object.keys(SUCCEEDED_RUNS)) {
  test(`root 2 through the command line's own socket: an applied change set whose one answered operation succeeded, ${label}, is adopted quietly`, async () => {
    const [run, plain] = [await SUCCEEDED_RUNS[label], await SUCCEEDED_RUNS['well formed']];
    assert.equal(run.status, 0, run.stderr.slice(-1500));
    assert.deepEqual(keyedOf(run.socket.served), KEYED, 'each column read by its key, in declaration order, with its own cast');
    assert.ok(!run.stderr.includes('was lost or could not be read'), `no lost-answer warning: ${run.stderr.slice(-800)}`);
    assert.ok(!run.stderr.includes('⚠'), `no warning at all: ${run.stderr.slice(-800)}`);
    assert.deepEqual([shapeOf(run), servedOf(run)], [shapeOf(plain), servedOf(plain)], 'the requests the well-formed answer gives');
    assert.equal(JSON.parse(run.stdout).ok, true);
  });
}

// --- a public view of the run's own SDK ------------------------------------------------------------------------------------------------------------------
const CLEAN = { answer: { status: 400, code: REFUSAL.code, message: REFUSAL.message } };
const VIEWS = {
  parent: standalone('view-parent', CLEAN, { view: 'parent' }),
  view: standalone('view-same', CLEAN, { view: 'view' }),
  relay: standalone('view-relay', CLEAN, { view: 'relay', env: { STOCK_ROOT_VIEW_LOG: path.join(root, 'relay-seen.json') } }),
  nested: standalone('view-nested', CLEAN, { view: 'nested' }),
  // The first send is applied by the organisation; the second, the view's own, is refused.
  twice: standalone('view-twice', { nth: 2, answer: CLEAN.answer }, { view: 'twice' }),
  // The run's own SDKs, each handed on after a relaying view was derived from it and exercised.
  derived: standalone('view-derived', CLEAN, { view: 'derived', env: { STOCK_ROOT_VIEW_LOG: path.join(root, 'derived-seen.json') } }),
};

test('the run\'s own SDK, handed to the data model unviewed, keeps the fallback', async () => {
  const run = await VIEWS.parent;
  assert.equal(run.status, 0, run.stderr.slice(-1500));
  assert.equal(shapeOf(run), 'B C C');
});

for (const [mode, label] of [['view', 'passing the session\'s transport through'], ['relay', 'relaying the session\'s receipt when it is handed one'], ['nested', 'of a view']]) {
  test(`a public view of the run's own SDK ${label} does not fall back: one genuine refusal is read by key, and no column is created on its own`, async () => {
    const run = await VIEWS[mode];
    assert.equal(run.status, 1, run.stderr.slice(-1500));
    assert.match(shapeOf(run), /^B( K)+$/, 'the change set, then its columns read by key');
    assert.match(run.stderr, /data-model failed: the answer to the request that creates the 2 ordinary column\(s\) of table contoso_ticket was uncertain \(HTTP 400 \(0x80040203\)\)/);
  });
}

test('a public view of the run\'s own SDK that sends the change set twice, answered the second time with a refusal, adopts what the first made: no column on its own', async () => {
  const run = await VIEWS.twice;
  assert.equal(run.status, 0, run.stderr.slice(-1500));
  assert.match(shapeOf(run), /^B B( K)+$/);
  assert.ok(run.stderr.includes('⚠ the answer to the request that creates the 2 ordinary column(s) of table contoso_ticket was lost or could not be read (HTTP 400 (0x80040203)), but the table has every one of them'));
});

// The relay is a real one: it would carry the session's receipt, and every record told to it, to the session unchanged. A view is never
// handed one, so it has nothing to relay - and deriving such a view from the run's own SDK takes nothing from the SDK it was derived from:
// the same SDK, handed on afterwards, still sends its change set with a receipt and keeps the fallback.
test('a relaying view of the run\'s own SDK is handed no receipt to relay', async () => {
  await VIEWS.relay;
  const seen = JSON.parse(fs.readFileSync(path.join(root, 'relay-seen.json'), 'utf8'));
  assert.ok(seen.sends >= 1, 'the change set went through the relay');
  assert.deepEqual([seen.receipts, seen.records], [0, []], 'no receipt reached the view');
});

test('the run\'s own SDK, handed to the data model after a relaying view was derived from it, keeps the fallback', async () => {
  const run = await VIEWS.derived;
  const seen = JSON.parse(fs.readFileSync(path.join(root, 'derived-seen.json'), 'utf8'));
  assert.equal(seen.sends, 0, 'the view was derived, and the SDK itself sent the change set');
  assert.equal(run.status, 0, run.stderr.slice(-1500));
  assert.equal(shapeOf(run), 'B C C');
  assert.ok(run.stderr.includes(TICKET('HTTP 400: Invalid argument.')), run.stderr.slice(-800));
});
