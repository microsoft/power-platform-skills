'use strict'; // @test area=hosts layer=unit kind=behaviour
// The standalone commands' read session (host/standalone-read.js): verify-model-app.js and create-connection-reference.js make their
// one HTTP client through it, from the client factory and transport the entry itself required. The module requires nothing, so a
// factory or transport stubbed at the entry (standalone-command-setup.test.js) is the one used, and the entries name no old route.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { scanSource } = require('../helpers/architecture.js');

const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');
const ENTRIES = ['verify-model-app.js', 'create-connection-reference.js'];
// verify-model-app.js requires the read session and hands it, with the factory and transport it required, to the Node verify
// environment (host/verify-node.js), which is where the one client is made.
const MADE_IN = { 'verify-model-app.js': path.join('host', 'verify-node.js') };

test('the standalone read session requires nothing and builds with the factory, transport and token source it is handed', () => {
  const src = fs.readFileSync(path.join(SCRIPTS, 'host', 'standalone-read.js'), 'utf8');
  assert.deepEqual(scanSource(src).requires, []);
  assert.ok(!/\brequire\b/.test(src.replace(/\/\/.*$/gm, '')), 'no require of any kind outside comments');
  const { standaloneClient } = require('../../../../../../plugins/model-apps/scripts/host/standalone-read.js');
  const made = [];
  const createAzHttpClient = (env, options) => { made.push({ env, options }); return { client: made.length }; };
  const nodeTransport = (env) => ({ transport: env.name });
  const sendOnce = () => true;
  const getToken = async () => 'token';
  const env = { name: 'env' };
  assert.deepEqual(standaloneClient({ createAzHttpClient, nodeTransport }, env, { sendOnce }), { client: 1 });
  assert.deepEqual(standaloneClient({ createAzHttpClient, nodeTransport }, env, { sendOnce, getToken }), { client: 2 });
  assert.deepEqual(made[0].options, { transport: 'env', sendOnce });
  assert.ok(!('getToken' in made[0].options), 'the command\'s own token source unless a caller hands one');
  assert.deepEqual(made[1].options, { transport: 'env', sendOnce, getToken });
  assert.equal(made[0].env, env);
});

test('each standalone entry makes its client through the read session from its own factories, and names no old route', () => {
  for (const entry of ENTRIES) {
    const text = fs.readFileSync(path.join(SCRIPTS, entry), 'utf8');
    const maker = MADE_IN[entry] ? fs.readFileSync(path.join(SCRIPTS, MADE_IN[entry]), 'utf8') : text;
    assert.match(maker, /standaloneClient\(\{ createAzHttpClient, nodeTransport \}, env, /, entry);
    assert.ok(scanSource(text).requires.some((r) => r.spec === './host/standalone-read.js'), `${entry} requires the read session`);
    for (const source of new Set([text, maker])) {
      assert.doesNotMatch(source, /ambient-ports|ambientPorts/, `${entry} names no old route`);
      assert.doesNotMatch(source, /createAzHttpClient\(env, \{ \.\.\.nodeTransport/, `${entry} makes no client of its own beside the session`);
    }
  }
});
