'use strict';
// Which Node adapters the publication barrier's old path makes, when, and which of them each of its reads goes through. The Node
// port makers (scripts/host/node/ports/url.js urlPort, scripts/host/node/ports/hostBytes.js hostBytesPort) are replaced, before any
// binding loads, by makers that tag each adapter they make (url#1, url#2, bytes#1 ...) and log the module load that made it and
// every call made through it. Each scenario runs in its own Node process, so each starts with an empty module cache: the order the
// bindings are first required in is the scenario. The same probe runs on any checkout of the plugin (`root`), so the table recorded
// from the barrier before it moved into the engine (scripts/tests/record-publication-barrier-adapters.js) pins its binding now.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const BINDINGS = {
  barrier: './scripts/host/publication-barrier.js',
  pin: './scripts/host/publication-pin-screen.js',
  all: './scripts/host/withhold-all-batch.js',
};

// Load orders: the barrier alone, and after (or before) the two screen bindings it reads through.
const SCENARIOS = {
  'barrier alone': ['barrier'],
  'pin screen, then barrier': ['pin', 'barrier'],
  'withhold-all, then barrier': ['all', 'barrier'],
  'pin screen and withhold-all, then barrier': ['pin', 'all', 'barrier'],
  'withhold-all and pin screen, then barrier': ['all', 'pin', 'barrier'],
  'barrier, then pin screen and withhold-all': ['barrier', 'pin', 'all'],
};

const ORIGIN = 'https://contoso.crm.dynamics.com/api/data/v9.2/';

// Runs in the child. `order` names the bindings to require; then two barriers are made and requests screened, each step logging the
// adapter calls it made. A call is logged as `<tag>.<method>`; consecutive steps are told apart by the step's name.
const CHILD = String.raw`
const [order, bindings, ORIGIN] = JSON.parse(process.argv[1]);
const urls = require('./scripts/host/node/ports/url.js');
const bytes = require('./scripts/host/node/ports/hostBytes.js');
const makes = [];
const steps = [];
let moment = 'start';
let calls = [];
// A call is logged with its receiver: the adapter itself, or 'another receiver'.
const counted = (tag, method, fn, self) => function (...args) { calls.push(tag + '.' + method + (this === self() ? '' : ' on another receiver')); return fn.apply(this, args); };
const realUrl = urls.urlPort;
const realBytes = bytes.hostBytesPort;
let nu = 0;
let nb = 0;
urls.urlPort = function urlPort() {
  const tag = 'url#' + (++nu);
  makes.push([tag, moment]);
  const inner = realUrl();
  const adapter = Object.freeze({ parse: counted(tag, 'parse', (...a) => inner.parse(...a), () => adapter) });
  return adapter;
};
bytes.hostBytesPort = function hostBytesPort() {
  const tag = 'bytes#' + (++nb);
  makes.push([tag, moment]);
  const inner = realBytes();
  const adapter = Object.freeze({ text: counted(tag, 'text', (...a) => inner.text(...a), () => adapter) });
  return adapter;
};
const mods = {};
for (const name of order) { moment = 'require ' + name; mods[name] = require(bindings[name]); }
moment = 'after load';
const step = async (name, fn) => {
  calls = [];
  const before = sent.length;
  let out;
  try { out = await fn(); } catch (err) { out = 'threw ' + (err && err.code || err && err.name); }
  const reads = {};
  for (const c of calls) reads[c] = (reads[c] || 0) + 1;
  steps.push({ step: name, answer: out, sent: sent.length - before, reads });
};
const sent = [];
(async () => {
  const { createPublicationBarrier, createWithholdAllBarrier } = mods.barrier;
  const transport = (req) => { sent.push(req.method + ' ' + req.url); return Promise.resolve({ statusCode: 204 }); };
  const answer = (res) => (res && res.statusCode !== undefined ? res.statusCode : String(res));
  const publish = (table) => JSON.stringify({ ParameterXml: '<importexportxml><entities><entity>' + table + '</entity></entities></importexportxml>' });
  let held, all, gated, gatedAll;
  await step('make two barriers', () => {
    moment = 'make';
    held = createPublicationBarrier();
    all = createWithholdAllBarrier('a whole build');
    gated = held.gateRequest(transport);
    gatedAll = all.gateRequest(transport);
    return 'made';
  });
  moment = 'screen';
  held.hold('T', [{ type: 'table', table: 'contoso_project' }], [], 'a declared form');
  await step('publish of the held table (text body)', async () => answer(await gated({ method: 'POST', url: ORIGIN + 'PublishXml', headers: {}, body: publish('contoso_project') })));
  await step('publish of another table (Buffer body)', async () => answer(await gated({ method: 'POST', url: ORIGIN + 'PublishXml', headers: {}, body: Buffer.from(publish('contoso_task')) })));
  await step('write beside the hold', async () => answer(await gated({ method: 'PATCH', url: ORIGIN + 'contoso_tasks(00000000-0000-0000-0000-000000000001)', headers: {}, body: '{}' })));
  const pin = held.pinCreate({ collection: 'contoso_projects', idField: 'contoso_projectid', id: '00000000-0000-0000-0000-0000000000aa', matches: () => true });
  await step('create under a pin', async () => answer(await gated({ method: 'POST', url: ORIGIN + 'contoso_projects', headers: {}, body: JSON.stringify({ contoso_projectid: '00000000-0000-0000-0000-0000000000aa' }) })));
  pin.release();
  held.release('T');
  const batch = ['--batch_b', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', 'POST ' + ORIGIN + 'PublishAllXml HTTP/1.1', '', '{}', '--batch_b--', ''].join('\r\n');
  await step('batch under withhold-all', async () => answer(await gatedAll({ method: 'POST', url: ORIGIN + '$batch', headers: { 'Content-Type': 'multipart/mixed; boundary=batch_b' }, body: batch })));
  await step('publish under withhold-all', async () => answer(await gatedAll({ method: 'POST', url: ORIGIN + 'PublishAllXml', headers: {}, body: '{}' })));
  process.stdout.write(JSON.stringify({ makes, steps, sent }));
})().catch((err) => { process.stderr.write(String(err && err.stack || err)); process.exit(1); });
`;

/** The table for the plugin checkout at `root`: { [scenario]: { makes: [[tag, moment]], steps: [{ step, answer, reads }], sent } }. */
function adapterTable(root = path.resolve(PLUGIN_ROOT)) {
  const table = {};
  for (const [name, order] of Object.entries(SCENARIOS)) {
    const out = execFileSync(process.execPath, ['-e', CHILD, JSON.stringify([order, BINDINGS, ORIGIN])], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    });
    table[name] = JSON.parse(out);
  }
  return table;
}

module.exports = { adapterTable, SCENARIOS };
