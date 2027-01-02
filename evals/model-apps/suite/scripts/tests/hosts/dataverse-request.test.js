'use strict'; // @test area=hosts layer=entry kind=behaviour
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { STORAGE_SIGNATURE } = require('../helpers/synthetic-token.js');

const scriptPath = path.join(PLUGIN_ROOT, 'scripts', 'dataverse-request.js');
const authPath = path.join(PLUGIN_ROOT, 'scripts', 'host', 'dataverse-auth.js');
const tempDirs = [];

test.after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function mkdirTemp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataverse-request-test-'));
  tempDirs.push(dir);
  return dir;
}

function runCli(args, { errorMessage = null, guarded = false, response = null } = {}) {
  const code = `
    const Module = require('node:module');
    const scriptPath = ${JSON.stringify(scriptPath)};
    const authPath = ${JSON.stringify(authPath)};
    if (${guarded}) require(${JSON.stringify(path.join(PLUGIN_ROOT, 'scripts', 'host', 'output-redaction.js'))}).installStreamGuard();
    const realAuth = require(authPath);
    const originalLoad = Module._load;
    Module._load = function(request, parent, isMain) {
      const resolved = Module._resolveFilename(request, parent, isMain);
      if (resolved === authPath) {
        return {
          parseArgs: realAuth.parseArgs,
          validateFlags: realAuth.validateFlags,
          readJsonArg: realAuth.readJsonArg,
          socketForBody: realAuth.socketForBody,
          dataverseRequest: async (envUrl, method, apiPath, body, opts) => {
            if (${JSON.stringify(errorMessage)} !== null) throw new Error(${JSON.stringify(errorMessage)});
            const request = { envUrl, method, apiPath, body, opts };
            const response = ${JSON.stringify(response)};
            return { status: 207, data: response === null ? request : { ...response, request } };
          },
        };
      }
      return originalLoad.apply(this, arguments);
    };
    process.argv = [process.execPath, scriptPath, ...${JSON.stringify(args)}];
    require(scriptPath);
  `;
  return spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
}

test('missing required positional arguments exits 1 with usage before any request', () => {
  const res = spawnSync(process.execPath, [scriptPath], { encoding: 'utf8' });

  assert.equal(res.status, 1);
  assert.match(res.stderr, /Usage: node dataverse-request\.js <envUrl> <method> <apiPath>/);
  assert.equal(res.stdout, '');
});

test('successful request uppercases the method, parses JSON body, and forwards headers plus timeout options', () => {
  const res = runCli([
    'https://org.crm.dynamics.com/',
    'post',
    'accounts',
    '--body',
    '{"name":"Contoso"}',
    '--include-headers',
    '--timeout',
    '1234',
  ]);

  assert.equal(res.status, 0, res.stderr);
  // CLI stdout is the machine contract consumed by shell callers:
  //   { "status": 207, "data": { "envUrl": "...", "method": "POST", "apiPath": "...", "body": {...}, "opts": {...} } }
  const out = JSON.parse(res.stdout);
  assert.equal(out.status, 207);
  assert.deepEqual(out.data, {
    envUrl: 'https://org.crm.dynamics.com/',
    method: 'POST',
    apiPath: 'accounts',
    body: { name: 'Contoso' },
    opts: { includeHeaders: true, timeout: 1234 },
  });
});

test('body can be read from an @file path and omitted include-headers stays false', () => {
  const dir = mkdirTemp();
  const bodyPath = path.join(dir, 'body.json');
  fs.writeFileSync(bodyPath, JSON.stringify({ subject: 'From file' }), 'utf8');

  const res = runCli(['https://org.crm.dynamics.com', 'PATCH', 'tasks(1)', '--body', '@' + bodyPath]);

  assert.equal(res.status, 0, res.stderr);
  // Same stdout envelope as above; this case proves @file input is parsed before the request call.
  const out = JSON.parse(res.stdout);
  assert.equal(out.data.method, 'PATCH');
  assert.deepEqual(out.data.body, { subject: 'From file' });
  assert.equal(out.data.opts.includeHeaders, false);
  assert.equal(Object.hasOwn(out.data.opts, 'timeout'), false);
});

test('--timeout without a value is rejected before the Dataverse request is invoked', () => {
  const res = runCli(['https://org.crm.dynamics.com', 'GET', 'accounts', '--timeout']);

  assert.equal(res.status, 1);
  assert.match(res.stderr, /--timeout requires a value — a positive millisecond value/);
  assert.equal(res.stdout, '');
});

test('--timeout rejects zero and non-numeric values with the provided raw value', () => {
  const zero = runCli(['https://org.crm.dynamics.com', 'GET', 'accounts', '--timeout', '0']);
  const text = runCli(['https://org.crm.dynamics.com', 'GET', 'accounts', '--timeout', 'soon']);

  assert.equal(zero.status, 1);
  assert.match(zero.stderr, /--timeout must be a positive number \(got "0"\)/);
  assert.equal(text.status, 1);
  assert.match(text.stderr, /--timeout must be a positive number \(got "soon"\)/);
});

test('Dataverse request failures are written to stderr and exit 1', () => {
  const res = runCli(['https://org.crm.dynamics.com', 'GET', 'accounts'], { errorMessage: 'token unavailable' });

  assert.equal(res.status, 1);
  assert.equal(res.stdout, '');
  assert.match(res.stderr, /^token unavailable\r?\n$/);
});

test('the rows a request answers are the caller\'s data: a column aliased with a credential\'s name keeps its value on stdout with the stream guards on', () => {
  const rows = { value: [{ sig: 'approved', password: 'kept', access_token: 7 }] };
  const res = runCli(['https://org.crm.dynamics.com', 'post', 'accounts', '--body', JSON.stringify(rows)], { guarded: true });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout).data.body, rows);
});

function assertStorageResponse(note, expectedNote) {
  const envUrl = 'https://contoso.crm.dynamics.com';
  const response = { value: [{ note, sig: 'approved', after: true }] };
  const res = runCli([envUrl, 'GET', 'accounts'], { guarded: true, response });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.equal(res.stdout, `${JSON.stringify({
    status: 207,
    data: {
      value: [{ note: expectedNote, sig: 'approved', after: true }],
      request: { envUrl, method: 'GET', apiPath: 'accounts', body: null, opts: { includeHeaders: false } },
    },
  })}\n`);
}

test('raw request output masks a SharedKeyLite value and keeps an existing marker beside data members', () => {
  const note = `(Authorization: SharedKeyLite samplestore:${STORAGE_SIGNATURE}) and Authorization: SharedKey <token>`;
  assertStorageResponse(note, '(Authorization: SharedKeyLite <token>) and Authorization: SharedKey <token>');
});

test('raw request output masks the complete storage Authorization value beside data members', () => {
  assertStorageResponse(`(Authorization: SharedKey samplestore:${STORAGE_SIGNATURE})`, '(Authorization: SharedKey <token>)');
});

test('the real script refuses a path that leaves the Web API root, with no Azure CLI on PATH', () => {
  // No stub: the shipped library runs. An empty PATH means a token read would fail with a different
  // message, so the assertion also proves the path was refused before any token was asked for.
  const res = spawnSync(process.execPath, [scriptPath, 'https://contoso.crm.dynamics.com', 'GET', '../../../XRMServices/2011/Organization.svc/web'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: mkdirTemp(), Path: undefined },
  });

  assert.equal(res.status, 1);
  assert.equal(res.stdout, '');
  assert.match(res.stderr, /leaves the Dataverse Web API root \/api\/data\/v9\.2\/ \(it resolves to '\/XRMServices\/2011\/Organization\.svc\/web'\)/);
});
