'use strict';
// One maker command, a build or a teardown, run in an OS process of its own over an organisation another process holds
// (helpers/ordinary-view-processes.js forks it). What a stopped view create leaves for the next run must reach it through the disk
// alone: a record or a draft that only lived in a process's memory dies with that process here, as it does for a maker.
//   job (the first IPC message): { kind: 'build' | 'teardown', route: 'engine' | 'today', origin, spec, folder, argv?, languages? }
//   `languages`: the organization's, the base language first, which an `engine` build writes (English alone without it).
// Every request the command sends goes back over IPC — first to the parent's `answer` (a fault it plants: a cut, a late commit),
// then, when that answers nothing, to the organisation — and the run's { exit, stderr, wire } is the last message.
// A job with `clock: 'virtual'` runs on helpers/virtual-clock.js: the waits the command takes while it waits for nothing else are
// skipped, not slept, and the result's `waits` lists each (its delay as armed). The clock holds while a request of this process is
// unanswered, so nothing the organisation still answers can be overtaken by a timer.
const fs = require('node:fs');

let next = 0;
const waiting = new Map();
process.on('message', (message) => {
  if (message && message.reply !== undefined && waiting.has(message.reply)) {
    const settle = waiting.get(message.reply);
    waiting.delete(message.reply);
    settle(message);
  }
});
const ask = (t, payload) => new Promise((resolve) => { const n = next++; waiting.set(n, resolve); process.send({ t, n, ...payload }); });
// A response body crosses the channel as text, or as base64 when it was bytes.
const decoded = (res) => (res && res.b64 !== undefined ? { ...res, body: Buffer.from(res.b64, 'base64'), b64: undefined } : res);
const plain = (req, body) => ({ url: req.url, method: req.method, headers: req.headers || {}, body: body === undefined || body === null ? undefined : String(body) });

// The parts of node:test's context the run helpers use: cleanups, and a method replaced until they run.
function context() {
  const afters = [];
  return { afters, after: (fn) => afters.push(fn), mock: { method(target, name, impl) { const was = target[name]; target[name] = impl; afters.push(() => { target[name] = was; }); } } };
}

async function build(job, orgOf, t) {
  const answer = (from) => async (req, text) => decoded((await ask('answer', { req: plain(req, text), from })).res);
  // A `today` job runs on the engine host like an `engine` one; its generative-page client is still given the command's own token
  // and the organisation (patched before host/sdk-build.js first loads, as it binds the factory), so that a page client the job makes
  // outside a lease, as the files that start these processes once did, can never reach for `az`.
  if (job.route !== 'engine') {
    const genpage = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
    const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
    const { TOKEN } = require('./reach-cli.js');
    const make = genpage.makeGenpageSdk;
    const send = async (req) => (await answer('today')(req, req.body)) ?? orgOf.request(req);
    genpage.makeGenpageSdk = (env, deps = {}) => make(env, { ...deps, createHttpClient: (e, o) => createAzHttpClient(e, { ...o, getToken: () => TOKEN, request: o.request || send }) });
  }
  const entry = require('./engine-entry-route.js');
  fs.writeFileSync(job.folder.specPath, JSON.stringify(job.spec));
  if (job.route === 'engine') {
    const r = await entry.mainRun(t, job.spec, { folder: job.folder, orgOf, argv: job.argv || entry.RESUME_ARGV, answer: answer('engine'), ...(job.languages ? { languages: job.languages, modules: { './host/entity-provision.js': { ...require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js'), resolveAuthoringLanguage: async () => job.languages[0] } } } : {}) });
    let exit = r.settled.exitCode;
    let failure;
    if (Object.hasOwn(r.settled, 'thrown')) {
      const error = r.settled.thrown;
      failure = { code: error?.code, message: error?.message || String(error) };
      // mainRun captures main() without its require.main guard. Run that guard's
      // reporter so a rejected lease or I/O failure has the real CLI diagnostic.
      const emit = r.run.authCli.exports.emitResult;
      try { await r.run.cli.exports.reportMainFailure(error, { emit }); }
      catch (ended) { if (ended?.exitCode === undefined) throw ended; exit = ended.exitCode; }
    }
    const stderr = r.run.cli.stderrText() + r.run.authCli.stderrText();
    return { exit: exit ?? (r.settled.returned ? 0 : 1), stderr, ...(failure ? { failure } : {}), wire: r.route.wire.map((w) => plain(w, w.body)), roots: r.fixture.log.roots.length };
  }
  const r = await entry.todayRun(job.spec, { t, folder: job.folder, orgOf, argv: job.argv || entry.RESUME_ARGV, answer: answer('today') });
  return { exit: r.exit, stderr: r.stderr, ...(r.failure ? { failure: r.failure } : {}), wire: r.wire.map((w) => plain(w, w.body)) };
}

// The teardown command line on its engine route (main()), over the organisation: it deletes what the app's solution holds.
async function teardown(job, orgOf) {
  const { engineRoute, removeAz } = require('./teardown-engine-route.js');
  const { runEntry } = require('./reach-cli.js');
  const socket = engineRoute(async (req) => {
    const own = (await ask('answer', { req: plain(req, req.body), from: 'teardown' })).res;
    return decoded(own) || orgOf.request(req);
  });
  try {
    const result = await runEntry('teardown-model-app.js', {
      argv: ['--env', job.origin, '--spec', `@${job.folder.specPath}`, '--apply', '--allow-destructive', ...(job.argv || [])],
      request: () => { throw new Error('every request of the teardown goes through its socket'); },
      requires: socket.requires, enter: socket.enter,
    });
    return { exit: result.exitCode, stderr: `${result.stderr || ''}${result.processStderr || ''}`, wire: socket.wire.map((w) => plain(w, w.body)) };
  } finally {
    socket.close();
    removeAz();
  }
}

process.once('message', async (job) => {
  // Installed before any of the command's modules loads, so each reads the virtual Date and timers.
  const clock = job.clock === 'virtual' ? require('./virtual-clock.js').installVirtualClock({ busy: () => waiting.size > 0 }) : null;
  const t = context();
  const orgOf = { origin: job.origin, unexpected: [], request: async (req) => decoded((await ask('request', { req: plain(req, req.body) })).res) };
  let out;
  try {
    out = job.kind === 'teardown' ? await teardown(job, orgOf) : await build(job, orgOf, t);
  } catch (error) {
    out = { thrown: String(error && error.stack || error) };
  } finally {
    for (const fn of t.afters.reverse()) await fn();
  }
  out.pid = process.pid;
  out.loaded = Object.keys(require.cache).map((k) => k.split(/[\\/]/).pop());
  out.unexpected = orgOf.unexpected;
  if (clock) out.waits = clock.waits().map((w) => w.ms);
  process.send({ t: 'done', out }, () => process.exit(0));
});
