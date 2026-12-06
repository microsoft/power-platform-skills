#!/usr/bin/env node
'use strict';
// What each workflow effect kit a build can make answers (engine/context/workflow-effect-gate.js createWorkflowEffectKit), over the
// same request bodies and addresses: the kit a run transport makes of its own (engine/transport/run-transport.js, when its host hands
// none), the run host's settlements kit (engine/build/run-settlements.js) and the Node library's process-wide kit
// (scripts/host/workflow-effect-context.js, the one the command line's transport is handed). The three differ only in how they read
// bytes and paths (decodeText, pathnameOf), so each is asked through what a gate asks of it: classify(method, url, body),
// apiPath(url) and batchParts(body), for a body that is absent, empty, text, a Buffer, a plain Uint8Array, bytes made in another
// realm, an ArrayBuffer and a number, at an absolute, a relative and a query address.
//
//   node scripts/tests/helpers/record-effect-kit-answers.js --root <plugin root>          print the answers of that checkout
//   node scripts/tests/helpers/record-effect-kit-answers.js --root <plugin root> --write  record them as the fixture
//
// The fixture (fixtures/effect-kit-answers.json) was recorded from the build before its transport was handed the run host's kit,
// with `--root` naming a checkout of that commit; effect-kit-answers.test.js asks this checkout the same and compares. Each kit is
// caught as it is made, by wrapping createWorkflowEffectKit before anything that makes one loads, so the root is read in a process
// of its own.

const { PLUGIN_ROOT, TESTS_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'effect-kit-answers.json');

// A checkout from before the tests left the plugin holds its own memory host in engine/tests/helpers/; a later one holds none,
// and its host is the suite's (evals/model-apps/suite).
function memoryHostAt(root) {
  const own = path.join(root, 'engine', 'tests', 'helpers', 'memory-host.js');
  return fs.existsSync(own) ? own : path.join(TESTS_ROOT, 'engine', 'tests', 'helpers', 'memory-host.js');
}
const ORIGIN = 'https://contoso.crm.dynamics.com';
const ROW = '11111111-2222-3333-4444-555555555555';
const ADDRESSES = Object.freeze({
  absolute: `${ORIGIN}/api/data/v9.2/workflows(00000000-0000-0000-0000-000000000000)/Microsoft.Dynamics.CRM.UpdateProcessWithWfomJson`,
  relative: '/api/data/v9.2/workflows(00000000-0000-0000-0000-000000000000)/Microsoft.Dynamics.CRM.UpdateProcessWithWfomJson',
  query: `${ORIGIN}/api/data/v9.2/workflows?$select=workflowid&$filter=name%20eq%20'a%20b'`,
});
const TEXT = JSON.stringify({ Entity: { workflowid: ROW, name: 'é' } });
const BATCH = ['--batch_1', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', `PATCH ${ORIGIN}/api/data/v9.2/workflows(${ROW}) HTTP/1.1`, 'Content-Type: application/json', '', '{"statecode":1}', '--batch_1--', ''].join('\r\n');

function bodiesOf(text) {
  return {
    null: null,
    undefined,
    empty: '',
    text,
    buffer: Buffer.from(text, 'utf8'),
    bytes: new Uint8Array(Buffer.from(text, 'utf8')),
    foreignBytes: vm.runInNewContext('new Uint8Array(source)', { source: [...Buffer.from(text, 'utf8')] }),
    arrayBuffer: new Uint8Array(Buffer.from(text, 'utf8')).buffer,
    number: 42,
  };
}

const settle = (fn) => {
  try {
    return { answer: fn() === undefined ? '<undefined>' : JSON.parse(JSON.stringify(fn())) };
  } catch (error) {
    return { threw: `${error && error.name}: ${error && error.message}` };
  }
};

function answersOf(kit) {
  const out = { apiPath: {}, classify: {}, batchParts: {} };
  for (const [where, url] of Object.entries(ADDRESSES)) {
    out.apiPath[where] = settle(() => kit.apiPath(url));
    for (const [kind, body] of Object.entries(bodiesOf(TEXT))) out.classify[`${where} ${kind}`] = settle(() => kit.classify('POST', url, body));
  }
  for (const [kind, body] of Object.entries(bodiesOf(BATCH))) out.batchParts[kind] = settle(() => kit.batchParts(body));
  return out;
}

// In a process of its own: the three kits of the checkout at `root`, each caught as it is made.
function kitsAt(root) {
  const gate = require(path.join(root, 'engine', 'context', 'workflow-effect-gate.js'));
  const made = [];
  const make = gate.createWorkflowEffectKit;
  gate.createWorkflowEffectKit = function caught(host) {
    const kit = make.call(this, host);
    made.push(kit);
    return kit;
  };
  const kits = {};
  const { createMemoryHost } = require(memoryHostAt(root));
  const { createRunTransport } = require(path.join(root, 'engine', 'transport', 'run-transport.js'));
  const host = createMemoryHost({ credentials: 'engine' });
  createRunTransport({
    http: host.ports.http, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    getToken: () => 'token-0123456789-0123456789', dataverseOrigin: (text) => (String(text).replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN, makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: Date.now() + 600000, maxResponseBytes: 1 << 20,
  });
  if (made.length !== 1) throw new Error(`the transport made ${made.length} kits`);
  kits.transport = made.pop();
  const { createRunSettlements } = require(path.join(root, 'engine', 'build', 'run-settlements.js'));
  const settlements = createRunSettlements({ clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, hash: { sha256Hex: (data) => require('node:crypto').createHash('sha256').update(data).digest('hex') }, redact: (text) => text });
  // The settlement refuses a call with no rule, but makes the run's instances (its kit among them) first.
  try { Promise.resolve(settlements.workflowSettlement.settleDeclaredRule()).catch(() => {}); } catch { /* refused, as above */ }
  if (made.length !== 1) throw new Error(`the settlements made ${made.length} kits`);
  kits.settlements = made.pop();
  require(require('./lib-or-host.js').libOrHost('workflow-effect-context', path.join(root, 'scripts')));
  if (made.length !== 1) throw new Error(`the library made ${made.length} kits`);
  kits.library = made.pop();
  return Object.fromEntries(Object.entries(kits).map(([name, kit]) => [name, answersOf(kit)]));
}

// The answers of the checkout at `root`, read in a child process.
function answersAt(root) {
  const r = spawnSync(process.execPath, [__filename, '--root', root, '--child'], { encoding: 'utf8', maxBuffer: 1 << 26, env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  if (r.status !== 0) throw new Error(`record-effect-kit-answers: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

if (require.main === module) {
  const at = process.argv.indexOf('--root');
  const root = path.resolve(at > 0 ? process.argv[at + 1] : path.join(PLUGIN_ROOT));
  if (process.argv.includes('--child')) {
    process.stdout.write(JSON.stringify(kitsAt(root)));
  } else {
    const table = `${JSON.stringify(answersAt(root), null, 2)}\n`;
    if (process.argv.includes('--write')) fs.writeFileSync(FIXTURE, table);
    else process.stdout.write(table);
  }
}

module.exports = { answersAt, FIXTURE };
