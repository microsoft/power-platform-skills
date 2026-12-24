'use strict';
// A `node --require` preload for END-TO-END runs of scripts/genpage.js. It gives the plugin's REAL az-token HttpClient factory a stateful fake of the page tables
// (helpers/fake-genpage-server.js) and, when asked, of one app's navigation laid over it (`appTransport`) — no token is read and no network is used — so a real child
// process runs the real script, the real page backend, the real bundle and the real `emitResult`, and the test sees what the process printed, wrote and sent.
//
// The fake comes from the environment variable FAKE_GENPAGE, a JSON object:
//   pages      [{ id, name, source, config, prompt, agentMessage }]   seeded with FakeGenPageServer.seedPage (the four rows the maker lays out, and a turn)
//   tables     [<metadata>]                                         more tables to serve, in the SDK's EntityMetadata shape (`account` is always served)
//   languages  { base, provisioned, available }                     what the org's language reads answer (default 1033 only)
//   app        true | { publishFailures, published: [id], savedOnly: [id], views: [id] }
//                                                                    one app (APP_ID) with its navigation: it names the page APP_EXISTING_PAGE_ID, `published` more pages in
//                                                                    both layers and `savedOnly` more in the saved one alone; `views` are view ids its components already hold
//   refuse     { status, writes }                                   every request is answered that; with `writes: true` only the ones that are not a GET
//                                                                    (a refused write that comes after the reads it needs, as a maker without write privilege sees)
// When FAKE_GENPAGE_LOG names a file, what the run did is written there, as JSON, as the process exits:
//   { requests: [{ method, path }], writes: [...], published: [page id], pages: [{ id, name }], messages: <n>, app: { xml, publishedXml, views, publishAttempts } | null,
//     workspaces: [{ dir, exists }] }
// `workspaces` are the throwaway folders the process made (`fs.mkdtempSync`) and whether each still existed AT EXIT: the script must have removed what it made before it
// reports, because reporting ends the process.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
// FAKE_GENPAGE_PLUGIN_ROOT: the plugin whose script runs, when it is another checkout's (an earlier build's run recorded at the socket with this fake:
// helpers/prior-build-turns.js --record-socket). The fake must patch the modules that script loads, not this checkout's.
const TARGET_ROOT = process.env.FAKE_GENPAGE_PLUGIN_ROOT || PLUGIN_ROOT;
const client = require(path.resolve(TARGET_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const { FakeGenPageServer, ACCOUNT_TABLE, appTransport } = require('./fake-genpage-server.js');

const made = [];
const mkdtempSync = fs.mkdtempSync;
fs.mkdtempSync = (...args) => { const dir = mkdtempSync(...args); made.push(dir); return dir; };

const options = JSON.parse(process.env.FAKE_GENPAGE || '{}');
const server = new FakeGenPageServer();
server.serveTable(ACCOUNT_TABLE);
for (const table of options.tables || []) server.serveTable(table);
if (options.languages) Object.assign(server.languages, options.languages);
for (const { id, ...page } of options.pages || []) server.seedPage(id, page);
if (options.refuse) server.failOn = (method) => (options.refuse.writes && String(method).toUpperCase() === 'GET' ? undefined : options.refuse.status);

const app = options.app ? appTransport(server, options.app === true ? {} : { publishFailures: options.app.publishFailures || 0 }) : null;
if (app && options.app !== true) {
  const entry = (id) => `<SubArea Id="s_${id}" GenPageId="${id}"><Titles><Title LCID="1033" Title="Page ${id.slice(0, 4)}"/></Titles></SubArea>`;
  const into = (xml, ids) => xml.replace('</Group>', `${ids.map(entry).join('')}</Group>`);
  app.state.publishedXml = into(app.state.publishedXml, options.app.published || []);
  app.state.xml = into(into(app.state.xml, options.app.published || []), options.app.savedOnly || []);
  for (const view of options.app.views || []) app.state.views.add(view);
}

const http = app ? app.http : server.http();
if (process.env.FAKE_GENPAGE_SOCKET) {
  // FAKE_GENPAGE_SOCKET: the fake is reached through the SOCKET instead of in place of the client. The script's own az-token HttpClient (only its token is a
  // fixed one: no `az` runs) sends through the script's own Node transport (host/node-transport.js nodeTransport: its allow-list, its framing, its body
  // limits), whose https agent is an in-memory socket to an http.Server in this process (helpers/in-memory-https.js); that server hands each request
  // to the fake. So every request the process sends to the service crosses a socket here, as a real run's would, and FAKE_GENPAGE_SOCKET_LOG (a file)
  // gets each one at exit as `METHOD path` (below the API root), in the order the server read them. A send that takes any other way out is not
  // answered here (helpers/whole-process-send-preload.js refuses and records every other connect and fetch).
  // The raw request is handed to the fake's own client methods by its method and body: a `$batch` as the multipart text it is, a file's content
  // (application/octet-stream) as its bytes, any other body as the JSON it is. The fake's answer `{ status, headers, body }` goes back as bytes on the
  // socket: a body of bytes as they are, a string as it is, anything else as JSON; a rejection (a transport failure the fake models) resets the connection.
  const { inMemoryHttps } = require('./in-memory-https.js');
  const transport = require(path.resolve(TARGET_ROOT, 'scripts', 'host', 'node-transport.js'));
  const socketLog = [];
  const API_ROOT = /^https:\/\/[^/]+\/api\/data\/v[0-9.]+/;
  const headerOf = (headers, name) => Object.entries(headers || {}).find(([k]) => k.toLowerCase() === name)?.[1];
  const socket = inMemoryHttps(async (req) => {
    socketLog.push(`${req.method} ${req.url.replace(API_ROOT, '')}`);
    const options = { headers: req.headers };
    const text = req.body === undefined ? undefined : req.body.toString('utf8');
    let answer;
    try {
      if (req.method === 'GET') answer = await http.get(req.url, options);
      else if (req.method === 'DELETE') answer = await http.delete(req.url, options);
      else if (req.method === 'POST' && /\/\$batch$/.test(req.url.split('?')[0])) answer = await http.postRaw(req.url, text);
      else if (req.method === 'PATCH' && /octet-stream/i.test(String(headerOf(req.headers, 'content-type') || ''))) answer = await http.patchRaw(req.url, req.body, options);
      else answer = await http[req.method.toLowerCase()](req.url, text ? JSON.parse(text) : undefined, options);
    } catch {
      return { reset: true };
    }
    const headers = Object.fromEntries(Object.entries(answer.headers || {}).map(([k, v]) => [k, String(v)]));
    const { body } = answer;
    if (ArrayBuffer.isView(body)) return { statusCode: answer.status, headers: { 'content-type': 'application/octet-stream', ...headers }, body: Buffer.from(body.buffer, body.byteOffset, body.byteLength) };
    if (typeof body === 'string' || body === undefined || body === null) return { statusCode: answer.status, headers, body: body || '' };
    return { statusCode: answer.status, headers: { 'content-type': 'application/json; odata.metadata=minimal', ...headers }, body: JSON.stringify(body) };
  });
  const nodeTransport = transport.nodeTransport;
  // The script takes `nodeTransport` from that module when it loads, which is after this preload, so the export replaced here is what it composes.
  transport.nodeTransport = (envUrl, overrides = {}) => nodeTransport(envUrl, { ...overrides, agents: { https: socket.agent } });
  const real = client.createAzHttpClient;
  client.createAzHttpClient = (origin, deps = {}) => real(origin, { ...deps, getToken: () => 'fake-genpage-token' });
  if (process.env.FAKE_GENPAGE_SOCKET_LOG) process.on('exit', () => fs.writeFileSync(process.env.FAKE_GENPAGE_SOCKET_LOG, JSON.stringify(socketLog)));
} else {
  // The script and the backend take `createAzHttpClient` from this module when they first need a client, which is after this preload, so replacing the export here is what they receive.
  client.createAzHttpClient = () => http;
}

if (process.env.FAKE_GENPAGE_LOG) {
  process.on('exit', () => {
    fs.writeFileSync(process.env.FAKE_GENPAGE_LOG, JSON.stringify({
      requests: server.requests.map(({ method, path: p }) => ({ method, path: p })),
      writes: server.writes(),
      published: server.published,
      pages: [...server.state.projects.values()].map((p) => ({ id: p.id, name: p.name })),
      messages: server.state.messages.size,
      app: app ? { xml: app.state.xml, publishedXml: app.state.publishedXml, views: [...app.state.views], publishAttempts: app.state.publishAttempts } : null,
      workspaces: made.map((dir) => ({ dir, exists: fs.existsSync(dir) })),
    }));
  });
}
