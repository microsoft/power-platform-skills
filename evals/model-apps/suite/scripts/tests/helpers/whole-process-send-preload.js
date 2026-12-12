'use strict';
// A `node --require` preload that puts a page upload's WHOLE child process under record: what it asks the service for, and anything else that leaves it.
// It loads the fake of the page tables that its checkout ships (FAKE_PRELOAD names it; default helpers/fake-genpage-preload.js beside this file), so the
// same preload runs this checkout's command line and an earlier build's, and their runs can be compared request by request
// (tests/genpage-upload-prior-build-process.test.js, helpers/record-prior-build-turns.js).
//
// What it adds to that fake, each from the environment:
//   - page ids and other ids minted by node:crypto randomUUID are a counter (`00000000-0000-4000-8000-<n, 12 hex>`), so two runs of one command mint the
//     same ids and their turn records can be compared byte for byte;
//   - every TCP or TLS connect (net.Socket.prototype.connect, which http, https and fetch all reach) and every global fetch is refused and written to
//     WHOLE_PROCESS_SEND_LOG (JSON, at exit): `{ physical: [{ via, target }] }`. The fake answers the service without a socket, so anything here is
//     a send that went around it;
//   - PLANT_RACE_RECORD (a file): the text another run's turn record would have; the first exclusive link into a `.maker-workspace/turns` folder
//     finds it already there, as a run that lost a bind race does;
//   - PLANT_IDENTITY_ALIASES (JSON): the `identityAliases` the vendored SDK provenance is read with, for this process only (the committed file is
//     not touched), as a later build would record them.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');

let minted = 0;
crypto.randomUUID = function randomUUID() {
  minted += 1;
  return `00000000-0000-4000-8000-${minted.toString(16).padStart(12, '0')}`;
};

const physical = [];
net.Socket.prototype.connect = function recordedConnect(...args) {
  const first = args[0];
  const target = first && typeof first === 'object' ? `${first.host || first.path || ''}:${first.port || ''}` : String(first);
  physical.push({ via: 'socket', target });
  const socket = this;
  process.nextTick(() => socket.destroy(new Error(`whole-process-send-preload: a connect to ${target} was refused`)));
  return socket;
};
if (typeof globalThis.fetch === 'function') {
  globalThis.fetch = async (input) => {
    const target = typeof input === 'string' ? input : String(input && input.url);
    physical.push({ via: 'fetch', target });
    throw new TypeError(`whole-process-send-preload: a fetch of ${target} was refused`);
  };
}

const TURNS = `${path.sep}.maker-workspace${path.sep}turns${path.sep}`;
if (process.env.PLANT_RACE_RECORD) {
  const text = fs.readFileSync(process.env.PLANT_RACE_RECORD, 'utf8');
  const linkSync = fs.linkSync;
  let planted = false;
  fs.linkSync = function plantedLink(existing, target, ...rest) {
    if (!planted && typeof target === 'string' && path.resolve(target).includes(TURNS)) {
      planted = true;
      fs.writeFileSync(target, text, { flag: 'wx' });
    }
    return linkSync.call(fs, existing, target, ...rest);
  };
}

if (process.env.PLANT_IDENTITY_ALIASES) {
  const aliases = JSON.parse(process.env.PLANT_IDENTITY_ALIASES);
  const readFileSync = fs.readFileSync;
  const provenance = `${path.sep}scripts${path.sep}vendor${path.sep}cds-maker-sdk.provenance.json`;
  fs.readFileSync = function plantedRead(file, ...rest) {
    const text = readFileSync.call(fs, file, ...rest);
    if (typeof file !== 'string' || !path.resolve(file).endsWith(provenance)) return text;
    const parsed = JSON.parse(Buffer.isBuffer(text) ? text.toString('utf8') : text);
    const out = JSON.stringify({ ...parsed, identityAliases: aliases });
    return Buffer.isBuffer(text) ? Buffer.from(out, 'utf8') : out;
  };
}

require(process.env.FAKE_PRELOAD || path.join(__dirname, 'fake-genpage-preload.js'));

// Every request the process hands the service, in the order it hands them: the fake's own log leaves out what its app layer answers (appTransport), so the client
// the fake installed is wrapped once more and each call recorded here, `{ method, path, body }` (path below the API root; the body as JSON text or its bytes'
// sha256). FAKE_SOLUTIONS ([{ uniquename, ismanaged? }]) answers the solution reads a `--solution` run makes, which the fake does not serve: the solution query, the
// page table's component type (10372) and AddSolutionComponent.
const API_ROOT = /^https:\/\/[^/]+\/api\/data\/v[0-9.]+/;
const sent = [];
// The operations inside a `$batch` body, one per part's request line, so a page create sent inside a change set is seen as one (its body is kept only as a hash):
//   --changeset_<boundary>
//   Content-Type: application/http
//   ...
//   POST https://contoso.crm.dynamics.com/api/data/v9.2/uxagentprojects HTTP/1.1
// Each is `METHOD path` with the API root dropped; a body that is not text (bytes are hashed) has none.
const partsOf = (body) => (typeof body === 'string'
  ? [...body.matchAll(/^(GET|POST|PATCH|PUT|DELETE) (\S+) HTTP\/1\.1\r?$/gm)].map((m) => `${m[1]} ${m[2].replace(API_ROOT, '')}`)
  : []);
const bodyOf = (body) => {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body) || ArrayBuffer.isView(body)) return `sha256:${crypto.createHash('sha256').update(Buffer.from(body.buffer, body.byteOffset, body.byteLength)).digest('hex')}`;
  return JSON.stringify(body);
};
const solutions = process.env.FAKE_SOLUTIONS ? JSON.parse(process.env.FAKE_SOLUTIONS) : null;
const answerSolution = (method, route) => {
  if (!solutions) return undefined;
  const json = (status, body) => ({ status, headers: { 'content-type': 'application/json' }, body });
  if (method === 'GET' && /^\/solutions\?/.test(route)) {
    const asked = /uniquename eq '([^']*)'/.exec(decodeURIComponent(route));
    const name = asked ? asked[1].replace(/''/g, "'").toLowerCase() : null;
    return json(200, { value: solutions.filter((s) => s.uniquename.toLowerCase() === name).slice(0, 1).map((s) => ({ solutionid: '77777777-7777-4777-8777-777777777777', friendlyname: s.uniquename, ismanaged: false, ...s })) });
  }
  if (method === 'GET' && /^\/EntityDefinitions\(LogicalName='solution'\)\?\$select=EntitySetName$/.test(decodeURIComponent(route))) return json(200, { EntitySetName: 'solutions' });
  if (method === 'GET' && /^\/EntityDefinitions\(LogicalName='uxagentproject'\)\?\$select=ObjectTypeCode/.test(decodeURIComponent(route))) return json(200, { ObjectTypeCode: 10372 });
  if (method === 'POST' && /^\/AddSolutionComponent$/.test(route)) return json(200, { id: '88888888-8888-4888-8888-888888888888' });
  return undefined;
};
const { PLUGIN_ROOT: CHECKOUT } = require(path.join(path.dirname(process.env.FAKE_PRELOAD || path.join(__dirname, 'fake-genpage-preload.js')), 'plugin-root.js'));
const client = require(path.resolve(CHECKOUT, 'scripts', 'host', 'sdk-http-client.js'));
const installed = client.createAzHttpClient;
client.createAzHttpClient = (...args) => {
  const inner = installed(...args);
  const wrapped = { ...inner };
  for (const [name, method] of Object.entries({ get: 'GET', post: 'POST', patch: 'PATCH', delete: 'DELETE', postRaw: 'POST', patchRaw: 'PATCH' })) {
    if (typeof inner[name] !== 'function') continue;
    wrapped[name] = (url, ...rest) => {
      const route = String(url).replace(API_ROOT, '');
      const body = ['post', 'patch', 'postRaw', 'patchRaw'].includes(name) ? rest[0] : undefined;
      sent.push({ method, path: route, body: bodyOf(body), parts: partsOf(body) });
      const answered = answerSolution(method, route);
      return answered ? Promise.resolve(answered) : inner[name](url, ...rest);
    };
  }
  return wrapped;
};

if (process.env.WHOLE_PROCESS_SEND_LOG) {
  process.on('exit', () => fs.writeFileSync(process.env.WHOLE_PROCESS_SEND_LOG, JSON.stringify({ physical, sent })));
}
