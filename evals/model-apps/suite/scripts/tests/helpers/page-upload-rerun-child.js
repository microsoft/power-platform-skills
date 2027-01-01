'use strict';
// One page command line run as its own process over the fake page tables and one app's navigation (helpers/fake-genpage-server.js
// fakeWorld), by either way in: the scripts (scripts/genpage-upload.js, scripts/genpage.js) or the one-process dispatcher
// (scripts/modelapps.js page.upload, page.command). genpage-upload-rerun-cli.test.js runs a placed create with this, kills it after a write,
// and runs the same command again in a fresh process over the world the first one left.
//
//   node page-upload-rerun-child.js <case.json> <log.json>
//   case.json: {
//     route: 'script' | 'dispatch', entry?: 'upload' (default) | 'command', argv: [...] (the command's own arguments),
//     world: { pages, app } (fakeWorld), pluginRoot?: the plugin tree to run (this checkout's by default),
//     killAfterWrite?: n, loseAnswerAtWrite?: n, sigintAtWrite?: true, throttleBatches?: n, refuseFirstBatch?: true, readAs?: { id, as } }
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
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

// This fixture's parent can reserve fd 3 as a lifetime pipe. Pass it to the
// detached dispatcher too, so the parent's close event follows its last write.
if (process.env.PAGE_RERUN_JOIN_DISPATCHER === '1') {
  const cp = require('node:child_process');
  const spawn = cp.spawn;
  cp.spawn = function (command, args, options) {
    if (options?.detached && args?.some((arg) => path.basename(arg) === 'emit-dispatcher.js')) {
      options = { ...options, stdio: [...options.stdio, 3] };
    }
    return spawn.call(this, command, args, options);
  };
}

const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const LOG = process.argv[3];
const ATTEMPTS = `${LOG}.attempts`;
const ROOT = spec.pluginRoot || PLUGIN_ROOT;
const SCRIPTS = path.resolve(ROOT, 'scripts');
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
const readRecords = () => {
  try {
    return fs.readdirSync(RECORDS).sort().map((name) => ({ name, text: fs.readFileSync(path.join(RECORDS, name), 'utf8') }));
  } catch (e) {
    return e && e.code === 'ENOENT' ? [] : [{ error: e && e.code }];
  }
};
const requests = [];
let writes = 0;
let recordsAtFirstBatch = null;
let warningAtFirstBatch = null;
function writeLog() {
  fs.writeFileSync(LOG, JSON.stringify({
    requests,
    pages: [...world.server.state.projects.values()].map((p) => ({ id: p.id, name: p.name })),
    app: world.app ? { xml: world.app.state.xml, publishedXml: world.app.state.publishedXml, publishAttempts: world.app.state.publishAttempts } : null,
    recordsAtFirstBatch,
    warningAtFirstBatch,
  }));
}
process.on('exit', writeLog);

const wrapped = {};
for (const [name, fn] of Object.entries(world.http)) {
  if (typeof fn !== 'function') { wrapped[name] = fn; continue; }
  const method = { get: 'GET', post: 'POST', patch: 'PATCH', delete: 'DELETE', postRaw: 'POST', patchRaw: 'PATCH' }[name] || name;
  wrapped[name] = async (url, ...rest) => {
    const bodyAt = name === 'get' || name === 'delete' ? -1 : 0;
    const optionsAt = name === 'get' || name === 'delete' ? 0 : 1;
    const write = method !== 'GET' ? writes + 1 : 0;
    const body = bodyAt < 0 ? undefined : rest[bodyAt];
    // The caller's own headers, as handed over (a conditional If-Match, a Prefer, a boundary-bearing Content-Type).
    const options = rest[optionsAt];
    const headers = options && typeof options === 'object' && options.headers && typeof options.headers === 'object' ? { ...options.headers } : {};
    if (recordsAtFirstBatch === null && method === 'POST' && /\/\$batch$/.test(new URL(url).pathname)) {
      recordsAtFirstBatch = readRecords();
      if (fs.existsSync(`${LOG}.warning-flushed`)) warningAtFirstBatch = fs.readFileSync(`${LOG}.warning-flushed`, 'utf8');
    }
    fs.appendFileSync(ATTEMPTS, `${JSON.stringify({ method, url: String(url), headers, body: Buffer.isBuffer(body) ? { base64: body.toString('base64') } : body === undefined ? null : body })}\n`);
    requests.push(`${method} ${new URL(url).pathname.replace(/^\/api\/data\/v[0-9.]+/, '')}`);
    if (write) writes = write;
    if (write && spec.sigintAtWrite && write === 1) {
      const listeners = process.listenerCount('SIGINT');
      // The log is written now: an interrupt with no listener ends the process at once, with no exit handler run.
      writeLog();
      if (listeners > 0) process.emit('SIGINT', 'SIGINT');
      else process.kill(process.pid, 'SIGINT');
      return new Promise(() => {});
    }
    let answer = await fn(url, ...rest);
    if (spec.readAs && method === 'GET' && answer && answer.body && new URL(url).pathname.toLowerCase().endsWith(`/uxagentprojects(${spec.readAs.id})`)) {
      answer = { ...answer, body: { ...answer.body, uxagentprojectid: spec.readAs.as } };
    }
    if (write && write === spec.killAfterWrite) {
      writeLog();
      process.kill(process.pid, 'SIGKILL');
      return new Promise(() => {});
    }
    if (write && write === spec.loseAnswerAtWrite) {
      throw Object.assign(new Error('Request failed: socket hang up'), { code: 'ECONNRESET' });
    }
    return answer;
  };
}
client.createAzHttpClient = () => wrapped;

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
