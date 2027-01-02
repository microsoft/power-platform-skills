'use strict';
// Command lines whose requests the engine's request seam (engine/transport/dataverse-requests.js) must send as the raw Dataverse
// client sent them before the seam existed, run over the organisation the route oracle records against (route-oracle-org.js
// answerWith), and summed up as what reached the wire: how many requests, how many writes, each request line, and how the run ended.
//
// WHY its own runner and not route-oracle scenarios. These runs answer a lookup with a next-page link in spellings the service may
// write (a default port written out, a fragment, a trailing space, a path outside the Web API root) or name a web resource with a
// character a URL cannot carry ('#', a line break); `apps.js create` is not an operation the oracle records. Their summaries were
// recorded once from the code before the seam (fixtures/request-seam-commands.json, MODEL_APPS_RECORD_SEAM_COMMANDS=1), so the
// tests compare today's wire with that one, without git at run time.
//
// What reaches the wire is what Node's ClientRequest sends: it parses the URL it is given as a WHATWG URL, which drops a fragment,
// a default port and the spaces at either end, and removes every tab and line break, e.g.
//   https://contoso.crm.dynamics.com:443/api/data/v9.0/webresourceset?rv2=2#bookmark  ->  .../api/data/v9.0/webresourceset?rv2=2
// so a request line is recorded as that URL (an id the run minted written `<id>`).
// See: https://url.spec.whatwg.org/#concept-basic-url-parser and https://nodejs.org/api/http.html#httprequesturl-options-callback
const fs = require('node:fs');
const path = require('node:path');
const org = require('./route-oracle-org.js');
const { runFolderNormaliser } = require('./run-folder.js');
const { withoutCreationRecord } = require('./creation-record-requests.js');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'request-seam-commands.json');
const RECORD = process.env.MODEL_APPS_RECORD_SEAM_COMMANDS === '1';
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const wireOf = (url) => {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href;
  } catch {
    return url;
  }
};

// A transport over `answer` (an answerWith answer: one organisation per `shared`) that notes what reached the wire. `call` is the
// n-th send of the same request line, as the recorder counts it; a request is never re-sent by the in-memory transport, so
// `attempt` is 1.
function wire(answer, shared) {
  const sent = [];
  const calls = new Map();
  const request = async (r) => {
    const url = wireOf(r.url);
    const op = `${r.method} ${url}`;
    const call = (calls.get(op) || 0) + 1;
    calls.set(op, call);
    const text = r.body === undefined || r.body === null ? '' : Buffer.isBuffer(r.body) ? r.body.toString('utf8') : String(r.body);
    sent.push({ op, url, body: text });
    const at = url.indexOf('/api/data/');
    const rest = at < 0 ? url : url.slice(url.indexOf('/', at + '/api/data/'.length));
    let decoded;
    try { decoded = decodeURIComponent(rest); } catch { decoded = rest; }
    const got = await answer({ method: r.method, url, path: decoded, headers: r.headers || {}, text, call, attempt: 1, op }, shared);
    // A send the organisation does not model is not answered as if the service had: it fails the run, and the summary says so.
    if (!got) return { statusCode: 599, headers: {}, body: '' };
    if (got.lost) return { error: got.message, code: got.lost };
    return { statusCode: got.status, headers: got.headers, body: got.body };
  };
  // The seam's recordings are older than the solution's creation record, which has tests of its own.
  return { request, sent: () => withoutCreationRecord(sent).map((r) => r.op) };
}

function summary(sent, ending, dir) {
  const toRun = runFolderNormaliser(dir);
  const lines = sent.map((line) => toRun(line).replace(GUID, '<id>'));
  const writes = lines.filter((line) => !line.startsWith('GET '));
  // Reads may be sent concurrently, so their order is not the command's: they are compared as a sorted list; the writes in order.
  return { requests: lines.length, writes: writes.length, ...ending, reads: lines.filter((line) => line.startsWith('GET ')).sort(), writeLines: writes };
}

// The build command line (`build-model-app.js --apply`) of `spec` in a new app folder under `dir`, in process (reach-cli.js), with
// the organisation's answers and `inject`, after `before` (a build run first over the same organisation, its summary discarded).
async function buildRun(dir, spec, { inject = [], files = {}, shared = {} } = {}) {
  const { runEntry } = require('./reach-cli.js');
  const app = path.join(dir, 'app');
  fs.mkdirSync(app, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(app, name), text);
  fs.writeFileSync(path.join(app, 'app-spec.json'), `${JSON.stringify(spec, null, 2)}\n`);
  const { request, sent } = wire(org.answerWith({ inject }), shared);
  const cwd = process.cwd();
  process.chdir(app);
  let result;
  try {
    result = await runEntry('build-model-app.js', {
      argv: ['--env', org.ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--non-interactive'],
      request,
      auth: { preflightAuth: async () => ({ ok: true }) },
      requires: org.priorStubs(),
    });
  } finally {
    process.chdir(cwd);
  }
  return { sent: sent(), exit: result.exitCode === null && !result.thrown ? 0 : result.exitCode, result };
}

// The create `apps.js create` runs (its exported createApp, the command line's own call), over the real HTTP client of the plugin.
async function createRun(args, { inject = [], shared = {} } = {}) {
  const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const { createApp } = require('../../../../../../plugins/model-apps/scripts/apps.js');
  const { request, sent } = wire(org.answerWith({ inject }), shared);
  const client = createAzHttpClient(org.ENVIRONMENT, { getToken: () => 'test-token', request, sleep: async () => {} });
  let n = 0;
  const result = await createApp(args, client, { randomHex: () => '1a2b3c4d', newId: () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, '0')}` });
  return { sent: sent(), exit: result.ok ? 0 : 1, result };
}

// The recorded summary of `name`, or (recording) `got` written in its place, the fixture's other cases kept. Record one test file at a
// time (`node --test --test-concurrency=1 ...`): two processes writing the one fixture at once could each drop the other's cases.
function expected(name, got) {
  const all = fs.existsSync(FIXTURE) ? JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) : {};
  if (RECORD) {
    all[name] = got;
    fs.writeFileSync(FIXTURE, `${JSON.stringify(Object.fromEntries(Object.entries(all).sort(([a], [b]) => a.localeCompare(b))), null, 1)}\n`);
  }
  return all[name];
}

// An empty page of a collection with the service's next-page link.
const pageWith = (link) => org.jsonAnswer(200, { value: [], ...(link === undefined ? {} : { '@odata.nextLink': link }) });

// The rows the organisation of `shared` answers to a read of `relative` (under the Web API root), outside any run's summary.
async function rowsOf(shared, relative) {
  const got = await org.answerWith({})({ method: 'GET', url: `${org.ENVIRONMENT}/api/data/v9.0${relative}`, path: relative, headers: {}, text: '', call: 1, attempt: 1 }, shared);
  return JSON.parse(got.body).value;
}

module.exports = { buildRun, createRun, summary, expected, pageWith, rowsOf, wireOf };
