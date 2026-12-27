'use strict';
// One page command line run as its own process over the fake page tables and one app's navigation (helpers/fake-genpage-server.js
// fakeWorld), by either way in: the scripts (scripts/genpage-upload.js, scripts/genpage.js) or the one-process dispatcher
// (scripts/modelapps.js page.upload, page.command). genpage-upload-rerun-cli.test.js runs a placed create with this, kills it after a write,
// and runs the same command again in a fresh process over the world the first one left; helpers/create-ordered-comparison.js runs every
// page command line with it, under helpers/create-ordered-trace-preload.js, on two plugin trees.
//
//   node page-upload-rerun-child.js <case.json> <log.json>
//   case.json: {
//     route: 'script' | 'dispatch', entry?: 'upload' (default) | 'command', argv: [...] (the command's own arguments),
//     world: { pages, app } (fakeWorld), pluginRoot?: the plugin tree to run (this checkout's by default),
//     killAfterWrite?: n, loseAnswerAtWrite?: n, sigintAtWrite?: true, throttleBatches?: n, refuseFirstBatch?: true, worldAfter?: the log's world as an earlier run left it,
//     perturb?: { kind, ... } (helpers/create-ordered-comparison.js PERTURBATIONS: a deliberate difference the comparison must find) }
//   log.json, written as the process ends (and before a kill or an interrupt): { requests: [ 'METHOD /route' ], pages: [ { id, name } ],
//     app: { xml, publishedXml, publishAttempts }, recordsAtFirstBatch: [ { name, text } ] | null } - ids as they are, the query dropped.
// killAfterWrite: the nth request that is not a GET is carried out and answered, and the process is then killed (SIGKILL: no handler runs) -
// a run that ended with its write committed and its answer never read.
// loseAnswerAtWrite: the nth request that is not a GET is carried out and its answer is lost: the caller sees a reset connection.
// sigintAtWrite: the first request that is not a GET is not sent; the process is interrupted as a terminal would.
// throttleBatches: the first n `$batch` requests are answered 429 with a one-second Retry-After, and nothing is written.
// refuseFirstBatch: the first `$batch` request is answered 400 before any of it is carried out - a create that wrote nothing.
// readAs: { id, as } - the read of page `id`'s own row is answered with the id `as` in its place: another page under the same title.
// recordsAtFirstBatch: the page-create records on this machine (<POWER_PLATFORM_SKILLS_CONFIG_DIR>/model-apps/page-create), read
// synchronously as the first `$batch` is handed to the transport and BEFORE it is carried out - what a run killed at that moment leaves.
// `<log.json>.attempts` is each request as it was handed to the transport, appended synchronously BEFORE it is answered - one JSON line of
// { method, url, headers, body } with the URL whole, the caller's headers and the body as given - so it lists what was attempted even when the
// process is killed mid-request.
// Under the ordered trace each request is also written there, before it is carried out (`dispatch`: method, URL, the caller's headers in their
// order, the body as text when it is text and as base64 otherwise) and as it comes back (`answer`: status, headers, body digest, or the error).
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const TRACE = globalThis[Symbol.for('create-ordered-trace')];
// The harness's own reads and writes are not the run's: under the ordered trace they are made out of its sight.
const quietly = TRACE ? TRACE.quietly : (fn) => fn();

const spec = quietly(() => JSON.parse(fs.readFileSync(process.argv[2], 'utf8')));
const LOG = process.argv[3];
const ATTEMPTS = `${LOG}.attempts`;
const ROOT = spec.pluginRoot || PLUGIN_ROOT;
const SCRIPTS = path.resolve(ROOT, 'scripts');
const perturb = spec.perturb || {};
const client = require(path.join(SCRIPTS, 'host', 'sdk-http-client.js'));
const { fakeWorld } = require('./fake-genpage-server.js');

const world = fakeWorld(spec.world || { pages: [] });
if (spec.throttleBatches) {
  world.server.failBatch = (n) => (n <= spec.throttleBatches ? { status: 429, headers: { 'Retry-After': '1' }, body: { error: { code: '0x80072322', message: 'Number of requests exceeded the limit.' } } } : undefined);
}
if (spec.refuseFirstBatch) {
  world.server.failBatch = (n) => (n === 1 ? { status: 400, headers: {}, body: { error: { message: 'injected' } } } : undefined);
}
const RECORDS = path.join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR || path.join(require('node:os').homedir(), '.power-platform-skills'), 'model-apps', 'page-create');
const readRecords = () => quietly(() => {
  try {
    return fs.readdirSync(RECORDS).sort().map((name) => ({ name, text: fs.readFileSync(path.join(RECORDS, name), 'utf8') }));
  } catch (e) {
    return e && e.code === 'ENOENT' ? [] : [{ error: e && e.code }];
  }
});
const requests = [];
let writes = 0;
let recordsAtFirstBatch = null;
function writeLog() {
  quietly(() => fs.writeFileSync(LOG, JSON.stringify({
    requests,
    pages: [...world.server.state.projects.values()].map((p) => ({ id: p.id, name: p.name })),
    app: world.app ? { xml: world.app.state.xml, publishedXml: world.app.state.publishedXml, publishAttempts: world.app.state.publishAttempts } : null,
    recordsAtFirstBatch,
  })));
}
process.on('exit', (code) => {
  if (TRACE) TRACE.event('end', [code]);
  writeLog();
});

// One character of a request's body or a header changed, for the comparison's own controls.
const flipped = (text) => (text.length ? `${text.slice(0, -1)}${text.endsWith('x') ? 'y' : 'x'}` : 'x');
const asText = (body) => {
  if (body === undefined || body === null) return { none: true };
  if (Buffer.isBuffer(body)) {
    const text = body.toString('utf8');
    return Buffer.from(text, 'utf8').equals(body) ? { text } : { base64: body.toString('base64') };
  }
  return typeof body === 'string' ? { text: body } : { json: JSON.stringify(body) };
};
const digestOf = (value) => {
  const text = value === undefined ? '' : Buffer.isBuffer(value) ? value.toString('latin1') : typeof value === 'string' ? value : JSON.stringify(value);
  return `${crypto.createHash('sha256').update(TRACE ? TRACE.tokenise(text) : text).digest('hex').slice(0, 16)}:${Buffer.byteLength(text)}`;
};

const wrapped = {};
for (const [name, fn] of Object.entries(world.http)) {
  if (typeof fn !== 'function') { wrapped[name] = fn; continue; }
  const method = { get: 'GET', post: 'POST', patch: 'PATCH', delete: 'DELETE', postRaw: 'POST', patchRaw: 'PATCH' }[name] || name;
  wrapped[name] = async (url, ...rest) => {
    const bodyAt = name === 'get' || name === 'delete' ? -1 : 0;
    const optionsAt = name === 'get' || name === 'delete' ? 0 : 1;
    const write = method !== 'GET' ? writes + 1 : 0;
    if (write && perturb.kind === 'request-before-lost' && write === spec.loseAnswerAtWrite) {
      rest[bodyAt] = Buffer.isBuffer(rest[bodyAt]) ? Buffer.from(flipped(rest[bodyAt].toString('latin1')), 'latin1') : typeof rest[bodyAt] === 'string' ? flipped(rest[bodyAt]) : rest[bodyAt];
    }
    if (perturb.kind === 'body-byte' && write === 1 && typeof rest[bodyAt] === 'string') rest[bodyAt] = flipped(rest[bodyAt]);
    if (perturb.kind === 'header-byte' && requests.length === 0) {
      const options = rest[optionsAt] && typeof rest[optionsAt] === 'object' ? rest[optionsAt] : {};
      rest[optionsAt] = { ...options, headers: { ...(options.headers || {}), Accept: flipped(String((options.headers && options.headers.Accept) || 'application/json')) } };
    }
    const body = bodyAt < 0 ? undefined : rest[bodyAt];
    // The caller's own headers, as handed over (a conditional If-Match, a Prefer, a boundary-bearing Content-Type), so two revisions are compared on them too.
    const options = rest[optionsAt];
    const headers = options && typeof options === 'object' && options.headers && typeof options.headers === 'object' ? { ...options.headers } : {};
    if (TRACE) TRACE.event('dispatch', [method, String(url), JSON.stringify(headers), JSON.stringify(asText(body))]);
    if (recordsAtFirstBatch === null && method === 'POST' && /\/\$batch$/.test(new URL(url).pathname)) recordsAtFirstBatch = readRecords();
    quietly(() => fs.appendFileSync(ATTEMPTS, `${JSON.stringify({ method, url: String(url), headers, body: Buffer.isBuffer(body) ? { base64: body.toString('base64') } : body === undefined ? null : body })}\n`));
    requests.push(`${method} ${new URL(url).pathname.replace(/^\/api\/data\/v[0-9.]+/, '')}`);
    if (write) writes = write;
    if (write && spec.sigintAtWrite && write === 1) {
      const listeners = process.listenerCount('SIGINT');
      if (TRACE) TRACE.event('sigint', [listeners > 0 ? 'handled' : 'default']);
      // The log is written now: an interrupt with no listener ends the process at once, with no exit handler run.
      writeLog();
      if (listeners > 0) process.emit('SIGINT', 'SIGINT');
      else process.kill(TRACE ? TRACE.realPid : process.pid, 'SIGINT');
      return new Promise(() => {});
    }
    let answer;
    try {
      answer = await fn(url, ...rest);
      if (spec.readAs && method === 'GET' && answer && answer.body && new URL(url).pathname.toLowerCase().endsWith(`/uxagentprojects(${spec.readAs.id})`)) {
        answer = { ...answer, body: { ...answer.body, uxagentprojectid: spec.readAs.as } };
      }
    } catch (e) {
      if (TRACE) TRACE.event('answer', ['error', String(e && e.message)]);
      throw e;
    }
    if (TRACE) TRACE.event('answer', [answer && answer.status, JSON.stringify((answer && answer.headers) || {}), digestOf(answer && answer.body)]);
    if (write && write === spec.killAfterWrite) {
      if (TRACE) TRACE.event('kill', [write]);
      writeLog();
      process.kill(TRACE ? TRACE.realPid : process.pid, 'SIGKILL');
      return new Promise(() => {});
    }
    if (write && write === spec.loseAnswerAtWrite) {
      if (TRACE) TRACE.event('lost', [write]);
      throw Object.assign(new Error('Request failed: socket hang up'), { code: 'ECONNRESET' });
    }
    return answer;
  };
}
client.createAzHttpClient = () => wrapped;

// ---- the comparison's own controls: each adds one thing to the run, at a known place -----------------------------------------------------
if (perturb.kind === 'load') require(path.join(SCRIPTS, 'host', perturb.module));
if (perturb.kind === 'getter') void process.env[perturb.name || 'ORDERED_TRACE_EXTRA'];
if (perturb.kind === 'draw') crypto.randomUUID();
if (perturb.kind === 'wait') setTimeout(() => {}, 0);
if (perturb.kind === 'telemetry') {
  const consent = quietly(() => path.join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR || '', 'config.json'));
  fs.existsSync(consent);
}
if (perturb.kind === 'record-operation') {
  // A module that answers to a record file's name, touching the record folder: what a record kept on a route that must not keep one looks like.
  const fake = path.join(path.dirname(LOG), 'perturb', 'scripts', 'host', 'create-intent-store.js');
  quietly(() => {
    fs.mkdirSync(path.dirname(fake), { recursive: true });
    fs.writeFileSync(fake, "'use strict';\nrequire('node:fs').existsSync(require('node:path').join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR, 'model-apps', 'page-create'));\n");
  });
  require(fake);
}
if (perturb.kind === 'stderr-byte') process.on('exit', () => process.stderr.write('x'));
if (perturb.kind === 'leave-file') process.on('exit', () => quietly(() => fs.writeFileSync(path.join(process.cwd(), perturb.name || 'left-behind.txt'), 'left\n')));
if (perturb.kind === 'guid-character') {
  // The last character of the fixed id `perturb.id` (the first id of the command line by default) changed wherever the command line names it.
  const isId = (a) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(a);
  const id = perturb.id || spec.argv.find(isId);
  const changed = `${id.slice(0, -1)}${id.endsWith('0') ? '1' : '0'}`;
  spec.argv = spec.argv.map((a) => (a === id ? changed : a));
}

// Each route's own command-line block, as it is when the script is run directly.
const { makeWritesBlocking } = require(path.join(SCRIPTS, 'host', 'output-redaction.js'));
const upload = (spec.entry || 'upload') === 'upload';
if (spec.route === 'script') {
  const entry = upload ? 'genpage-upload.js' : 'genpage.js';
  const { main } = require(path.join(SCRIPTS, entry));
  process.argv = [process.argv[0], path.join(SCRIPTS, entry), ...spec.argv];
  main().catch((e) => {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(upload ? `${e && e.message ? e.message : e}\n` : `Error: ${e && e.message ? e.message : e}\n`);
    process.exit(1);
  });
} else {
  const { main } = require(path.join(SCRIPTS, 'modelapps.js'));
  process.argv = [process.argv[0], path.join(SCRIPTS, 'modelapps.js'), upload ? 'page.upload' : 'page.command', ...spec.argv];
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`✗ ${err && err.message}\n`);
    process.exitCode = 1;
  });
}
