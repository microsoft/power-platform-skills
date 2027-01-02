'use strict'; // @test area=cli layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The request recorder the write-script pins run under (helpers/page-write-pin-preload.js) records each request ONCE, at the lowest
// layer that saw it — whatever the layers above await before they hand it down. A client whose request function awaits (a token
// read, a backoff) before it calls the socket, and an http verb whose client request is sent after the client's own awaits, are the
// cases a synchronous "am I inside a client call" counter misses: the counter is back to zero by the time the inner call runs, so
// the one request was recorded two or three times, and a pin of it then said the script sent requests it never sent.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const RECORDER = path.join(SORTED_TESTS_DIR, 'helpers', 'page-write-pin-preload.js');
const LIB = path.resolve(PLUGIN_ROOT, 'scripts', 'lib');

test('one request handed through the http verbs, an awaiting client and the socket is recorded once, as the client sent it', () => {
  const dir = makeTempDir('pin-recorder-');
  const fake = path.join(dir, 'fake-socket.js');
  // The socket answers at once: nothing leaves the process.
  fs.writeFileSync(fake, `require(${JSON.stringify(path.join(LIB, '..', 'host', 'dataverse-auth.js'))}).makeRequest = async () => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"UserId":"u"}' });\n`);
  const script = path.join(dir, 'send.js');
  fs.writeFileSync(script, [
    `const auth = require(${JSON.stringify(path.join(LIB, '..', 'host', 'dataverse-auth.js'))});`,
    `const { createAzHttpClient } = require(${JSON.stringify(path.join(LIB, '..', 'host', 'sdk-http-client.js'))});`,
    "const tick = () => new Promise((r) => setTimeout(r, 1));",
    "const c = createAzHttpClient('https://contoso.crm.dynamics.com', { getToken: () => 't'.repeat(40), sleep: tick,",
    '  request: async (req) => { await tick(); return auth.makeRequest(req); } });',
    "c.get('https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI').then((r) => process.stdout.write(JSON.stringify(r && r.status)));",
  ].join('\n'));
  const log = path.join(dir, 'log.json');
  const run = spawnSync(process.execPath, ['--require', RECORDER, script], {
    cwd: dir, encoding: 'utf8',
    env: { ...process.env, PAGE_PIN_INNER_PRELOADS: fake, PAGE_PIN_REQUEST_LOG: log, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  assert.equal(run.status, 0, run.stderr);
  const requests = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.deepEqual(requests.map((r) => [r.via, r.method, r.url]), [['client', 'GET', 'https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI']]);
  assert.equal(requests[0].headers.authorization, `Bearer ${'t'.repeat(40)}`, 'the entry is the request as the client sent it, wire headers and all');
});
