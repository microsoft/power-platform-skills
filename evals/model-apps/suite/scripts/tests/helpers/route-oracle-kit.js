'use strict';
// What the route-oracle tests share: route-oracle.test.js (teardown) and route-oracle-build*.test.js (build, data and verify)
// run the same runner the same way, read recordings the same way and hold every recording to the same well-formedness, so a
// rule added for one operation is a rule for all of them.

const { PLUGIN_ROOT, TESTS_ROOT, REPO_ROOT } = require('./plugin-root.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const recorder = require('./route-oracle-recorder.js');
const { readFixture, MAX_BYTES, SCENARIOS } = require('../record-route-oracle.js');
const { recordingsDir } = require('./recordings-dir.js');
const { removeTreeSync } = require('./remove-tree.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const RUNNER = path.join(__dirname, '..', 'record-route-oracle.js');
const ORACLE = recordingsDir('route-oracle');

function tempDir(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `route-oracle-${name}-`));
  // On a hosted Windows runner, the folder a run just used can still be held for a moment after the run's process exited (helpers/remove-tree.js).
  t.after(() => removeTreeSync(dir));
  return dir;
}

// Runs the runner as a maker would, with nothing on PATH but node's own folder (so no git), and its runs inside `work`.
function runner(args, { work, runnerPath = RUNNER } = {}) {
  const env = {};
  for (const key of ['SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'ComSpec', 'COMSPEC', 'PATHEXT']) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, {
    PATH: path.dirname(process.execPath), TEMP: work, TMP: work, TMPDIR: work,
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
  });
  const result = spawnSync(process.execPath, [runnerPath, ...args, '--work-dir', path.join(work, 'runs')], { env, encoding: 'utf8', timeout: 600000, windowsHide: true });
  return { status: result.status, out: `${result.stdout || ''}${result.stderr || ''}` };
}

const fixtureNames = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -'.jsonl'.length)).sort();
const linesOf = (dir, name) => readFixture(path.join(dir, `${name}.jsonl`)).split('\n').filter(Boolean).map((l) => JSON.parse(l));

// Every scenario of the operation has a recording, each one well-formed, within its size and stating its scope.
// `offerless`: for each entry (plugin-relative), the ops (RegExps over a send's op) a command-line recording of it may send
// outside the SDK's HTTP client, so with no offer — the build's identity and language reads and its configuration create bridge
// go to the port directly.
function assertRecordingsWellFormed(operation, { offerless = {} } = {}) {
  const dir = path.join(ORACLE, operation);
  // The scenario modules are needed to record, never to check: they are loaded here only.
  const mod = require(path.join(SCENARIOS, operation, 'scenarios.js'));
  assert.deepEqual(fixtureNames(dir), Object.keys(mod.scenarios).sort());
  const scope = JSON.parse(JSON.stringify(recorder.SCOPE));
  const maxBytes = Number.isInteger(mod.maxBytes) && mod.maxBytes > 0 ? mod.maxBytes : MAX_BYTES;
  for (const name of fixtureNames(dir)) {
    const text = readFixture(path.join(dir, `${name}.jsonl`));
    assert.ok(Buffer.byteLength(text) <= maxBytes, `${name} is ${Buffer.byteLength(text)} bytes`);
    const [head, ...rest] = linesOf(dir, name);
    const scenario = mod.scenarios[name];
    assert.equal(head.schema, recorder.SCHEMA);
    assert.equal(head.recorderVersion, recorder.RECORDER_VERSION);
    assert.equal(head.operation, mod.operation);
    assert.equal(head.scenario, name);
    assert.ok(!Object.hasOwn(head.source, 'sha'), `${name}: the header carries no source revision`);
    assert.equal(head.source.entry, scenario.entry || mod.entry);
    assert.equal(head.source.level, scenario.level || 'command-line');
    if (head.source.level !== 'command-line') assert.ok(head.source.note, `${name} says why it is recorded below the command line`);
    // The rest of what the recorder copies into the header from the scenario's definition (record-route-oracle.js record) is still
    // that definition: a summary, note, argument or fact edited in the recording alone is not the scenario any more.
    const plain = (v) => JSON.parse(JSON.stringify(v));
    const pick = (from, keys) => Object.fromEntries(keys.map((k) => [k, from[k]]));
    const INPUTS = ['argv', 'cwd', 'cancel', 'probes', 'reach', 'idsFrom'];
    assert.deepEqual(
      plain({ summary: head.summary, note: head.source.note, facts: head.facts, ...pick(head.inputs, INPUTS), answerTurn: head.inputs.answerTurn }),
      plain({ summary: scenario.summary, note: scenario.note, facts: scenario.facts || [], ...pick(scenario, INPUTS), answerTurn: scenario.answerTurn || mod.answerTurn }),
      `${name}'s header is its scenario's definition`);
    assert.deepEqual(head.scope, scope, `${name} carries the recorder's scope`);
    assert.equal(typeof head.replaySeed, 'number');
    assert.equal(head.inputs.environment, 'https://contoso.crm.dynamics.com');
    assert.ok(head.facts.length > 0, `${name} states what its author expects`);
    for (const c of head.completions) {
      assert.match(c.op, /^(GET|POST|PATCH|DELETE|PUT) https:\/\/contoso\.crm\.dynamics\.com\/|^GET https:\/\/(api\.bap\.microsoft\.com|unitedstates\.api\.powerapps\.com)\//);
      assert.ok(Number.isInteger(c.call) && c.call >= 1 && Number.isInteger(c.attempt) && c.attempt >= 1, `${c.op} is keyed by call and attempt`);
    }
    // Every send has its answer, every SDK send names its offer, and nothing was refused, denied, or left unanswered.
    const sends = rest.filter((l) => l.ev === 'send');
    // A cancel delivered after a create's acknowledge (`after`) cut off no send: only one at a send leaves one unanswered.
    assert.equal(sends.length, head.completions.length + rest.filter((l) => l.ev === 'cancel' && !l.after).length);
    if (head.source.level !== 'below-entry') {
      const allowed = offerless[head.source.entry] || [];
      const strays = sends.filter((s) => !Number.isInteger(s.offer) && !allowed.some((re) => re.test(s.op)));
      assert.deepEqual(strays.map((s) => s.op), [], `${name}: a send with no offer`);
    }
    assert.ok(sends.every((s) => !s.afterSettle && !s.methodDiffers), `${name}: every send is made in its own offer's call`);
    assert.equal(rest.filter((l) => ['unexpected', 'network-refused', 'denied-module'].includes(l.ev)).length, 0);
    assert.equal(rest[rest.length - 1].ev, 'home-left');
  }
}

// An archive-like tree with no git above it, laid out as the repository is: the plugin, the suite's test folder where it sits in
// the repository (helpers/plugin-root.js TESTS_ROOT, so the tests' relative requires out of the suite land on the copied product)
// and the eval recordings beside (not inside) the plugin.
// The recorder, runner and the one driver referenced by a recording come along, but not the tests or scenario modules.
function copyPlugin(t, root = tempDir(t, 'copy')) {
  const copy = path.join(root, 'plugins', 'model-apps');
  const tests = path.join(TESTS_ROOT, 'scripts', 'tests');
  const testsCopy = path.join(root, path.relative(REPO_ROOT, tests));
  // Node 20 hands the filter each path namespaced on Windows (`\\?\D:\a\…\scripts\tests\x.test.js`), which path.relative
  // does not take to be under `tests`, so the whole test folder came along; the path is compared without that prefix.
  const filter = (given) => {
    const src = process.platform === 'win32' ? given.replace(/^\\\\\?\\/, '') : given;
    if (['.git', '.maker-workspace', 'node_modules', 'scenarios.js'].includes(path.basename(src))) return false;
    const rel = path.relative(tests, src);
    if (rel.startsWith('..') || path.isAbsolute(rel) || rel === '') return true;
    const top = rel.split(path.sep);
    return top[0] === 'helpers' || top[0] === 'record-route-oracle.js' || (top[0] === 'fixtures' && (top.length === 1 || top[1] === 'route-oracle'));
  };
  fs.cpSync(PLUGIN, copy, { recursive: true, filter });
  if (!fs.existsSync(testsCopy)) fs.cpSync(tests, testsCopy, { recursive: true, filter });
  fs.cpSync(ORACLE, recordingsDir('route-oracle', copy), { recursive: true });
  return { root, copy, tests: testsCopy, runnerPath: path.join(testsCopy, 'record-route-oracle.js') };
}

// Planted faults are files `--require`d after the recorder; these wrap the socket every request of a run goes out on.
const lib = (...p) => JSON.stringify(path.join(PLUGIN_ROOT, 'scripts', ...p));
const wrapTransport = (body) => `'use strict';
const transport = require(${lib('host', 'node-transport.js')});
const make = transport.nodeTransport;
transport.nodeTransport = (...args) => {
  const inner = make(...args);
  return { ...inner, request: (req) => { ${body} } };
};
`;
// Two sends trade places: a request to one URL ending goes to the other, and the other way round.
const swapUrls = (a, b) => wrapTransport(`
    const a = ${JSON.stringify(a)};
    const b = ${JSON.stringify(b)};
    const url = String(req.url);
    const swapped = url.endsWith(a) ? url.slice(0, -a.length) + b : url.endsWith(b) ? url.slice(0, -b.length) + a : url;
    return inner.request({ ...req, url: swapped });`);
// The same plants for a recording of the product route (its scenario module says `route: 'product'`): the engine's sends are Node
// requests (scripts/host/node/http.js dispatch), `require('node:https').request(href, { method, headers, agent, timeout })`, which
// the recorder answers below the engine (route-parity-node-request.js). A preload loads after the recorder, so this wraps the
// recorder's own answer; the engine looks `request` up at each send. `send(target, options)` hands one on; the body is not in the
// options but written to the request the call gives back (`req.end(chunk)`).
const wrapProductRequest = (body) => `'use strict';
const https = require('node:https');
const request = https.request;
https.request = function productRequest(target, options, ...rest) {
  const send = (t, o) => request.call(this, t, o, ...rest);
  ${body}
};
`;
// Two sends trade places, on the product route.
const swapProductUrls = (a, b) => wrapProductRequest(`
  const a = ${JSON.stringify(a)};
  const b = ${JSON.stringify(b)};
  const url = String(target);
  return send(url.endsWith(a) ? url.slice(0, -a.length) + b : url.endsWith(b) ? url.slice(0, -b.length) + a : url, options);`);
// A conditional write sent bare, on the product route: the If-Match header dropped from every send whose URL matches.
const dropProductIfMatch = (urlPattern) => wrapProductRequest(`
  if (!${urlPattern}.test(String(target))) return send(target, options);
  const headers = { ...options.headers };
  for (const name of Object.keys(headers)) if (name.toLowerCase() === 'if-match') delete headers[name];
  return send(target, { ...options, headers });`);
// A part's header dropped inside a $batch body, on the product route. The body is not in the options: the engine hands it over
// through req.write(piece)… and req.end(chunk), so the pieces are held and joined at the end, the match removed, and the
// request's Content-Length set to the new length (the socket's end holds the very headers object it was given, so setting it
// before the end is what the engine would have counted). `pattern` is a regular expression's source, with its flags `g`.
const dropProductBatchHeader = (pattern) => wrapProductRequest(`
  if (!/\\/\\$batch$/.test(String(target))) return send(target, options);
  const headers = { ...options.headers };
  const req = send(target, { ...options, headers });
  const end = req.end;
  const pieces = [];
  req.write = (piece) => { pieces.push(Buffer.from(piece)); return true; };
  req.end = (piece) => {
    if (piece !== undefined && piece !== null) pieces.push(Buffer.from(piece));
    const body = Buffer.from(Buffer.concat(pieces).toString('utf8').replace(new RegExp(${JSON.stringify(pattern)}, 'g'), ''), 'utf8');
    for (const name of Object.keys(headers)) if (name.toLowerCase() === 'content-length') headers[name] = String(body.length);
    return end.call(req, body);
  };
  return req;`);
// The OData-MaxVersion header of every send of the product route changes its casing.
const LOWERCASE_PRODUCT_MAXVERSION = wrapProductRequest(`
  const headers = { ...options.headers };
  if (headers['OData-MaxVersion'] !== undefined) { headers['odata-maxversion'] = headers['OData-MaxVersion']; delete headers['OData-MaxVersion']; }
  return send(target, { ...options, headers });`);
// The OData-MaxVersion header of every send changes its casing.
const LOWERCASE_MAXVERSION = wrapTransport(`
    const headers = { ...(req.headers || {}) };
    if (headers['OData-MaxVersion'] !== undefined) { headers['odata-maxversion'] = headers['OData-MaxVersion']; delete headers['OData-MaxVersion']; }
    return inner.request({ ...req, headers });`);
// A conditional write sent bare: the If-Match header dropped from every send whose URL matches, as a route that lost the etag
// it read would send it.
const dropIfMatch = (urlPattern) => wrapTransport(`
    const headers = { ...(req.headers || {}) };
    if (${urlPattern}.test(String(req.url))) delete headers['If-Match'];
    return inner.request({ ...req, headers });`);
// A durable mark missing: the first fsync is skipped, as a route that lost the join between writing a record and making it
// durable would.
const DROP_FIRST_FSYNC = `'use strict';
const fs = require('node:fs');
const fsync = fs.fsyncSync;
let dropped = false;
fs.fsyncSync = function droppingFsync(...args) {
  if (!dropped) { dropped = true; return undefined; }
  return fsync.apply(this, args);
};
`;

// A dropped join: each promise writeFile resolves before its write starts, as a route that stopped awaiting the write before
// going on would; the write still lands, later, so only where it lands in the run's order shows the fault.
const UNJOINED_WRITE = `'use strict';
const fs = require('node:fs');
const write = fs.promises.writeFile;
fs.promises.writeFile = function unjoinedWrite(...args) {
  write.apply(this, args).catch(() => {});
  return Promise.resolve();
};
`;

// A receipt never cleared: the unlink of an ordinary web resource's unconfirmed-write receipt is skipped, as a route that lost
// the step after the published read-back would; the receipt stays and the next build rewrites the row again.
const KEEP_RECEIPT = `'use strict';
const fs = require('node:fs');
const unlink = fs.unlinkSync;
fs.unlinkSync = function keepReceipt(p, ...rest) {
  if (/web-resource-unconfirmed\\.[0-9a-f]{64}\\.json$/.test(String(p))) return undefined;
  return unlink.call(this, p, ...rest);
};
`;

// A predecessor whose cut-off create was NOT carried out: the chained first run's saved requests (org-chain.json, read by the
// organisation as it prepares) are read with `commit` false, so the request the interrupt cut off is not replayed. This is a
// fault of the recording's setup, not of the replay: only RECORDING the scenario again shows it (--check answers from the file).
const UNCOMMITTED_CHAIN = `'use strict';
const fs = require('node:fs');
const read = fs.readFileSync;
fs.readFileSync = function uncommittedChain(p, ...rest) {
  const out = read.call(this, p, ...rest);
  if (!/org-chain\\.json$/.test(String(p))) return out;
  const text = JSON.stringify({ ...JSON.parse(String(out)), commit: false });
  return typeof out === 'string' ? text : Buffer.from(text);
};
`;

// A slow disk: each promise writeFile is held back by a chain of fs reads for ~300 ms of wall time before it starts — the time
// a busy machine or a scanning antivirus can take. The run's own order does not change, so a check must not see it.
const SLOW_DISK = `'use strict';
const fs = require('node:fs');
const os = require('node:os');
const write = fs.promises.writeFile;
fs.promises.writeFile = async function slowWrite(...args) {
  // The recorder freezes Date, so the wall clock is read from hrtime.
  const until = process.hrtime.bigint() + 300000000n;
  while (process.hrtime.bigint() < until) await fs.promises.stat(os.tmpdir());
  return write.apply(this, args);
};
`;

// The modules a later change deletes with the old route, one plugin-relative path a line, in fixtures/route-oracle/
// ROUTE_SWITCHED — the file that change adds. Until then there is no marker and nothing to deny; once the marker is there
// the list must name what was deleted, so a marker with no module in it is refused rather than read as "deny nothing".
// Every operation's no-git check denies them, so a recording that still needs a deleted module fails there.
const SWITCH_MARKER = 'ROUTE_SWITCHED';
function deniedAfterSwitch(dir = SCENARIOS) {
  const marker = path.join(dir, SWITCH_MARKER);
  if (!fs.existsSync(marker)) return [];
  const modules = fs.readFileSync(marker, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (!modules.length) throw new Error(`${marker} says the route was switched but names no module the switch deleted`);
  return modules;
}

// Whether a send or an offer is one of the solution's creation record (engine/build/writer/creation-record.js): by the record's id, the only one of these recordings made as
// a version 8 UUID, or where it is created (whose body a recording holds as a digest) as the one web resource made through the solution's client. That record is no part of what a scenario here is about, and has tests of its own.
const RECORD_ID = /\b[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}\b/;
const ofCreationRecord = ({ url = '', body, headers = [] }) => /\/(webresourceset|PublishXml)\b/.test(url)
  && (RECORD_ID.test(url) || RECORD_ID.test(JSON.stringify(body)) || (/\/webresourceset$/.test(url) && headers.some(([name]) => name === 'MSCRM.SolutionUniqueName')));

module.exports = {
  PLUGIN, RUNNER, ORACLE, tempDir, runner, fixtureNames, linesOf, ofCreationRecord, assertRecordingsWellFormed, copyPlugin,
  lib, wrapTransport, swapUrls, dropIfMatch, LOWERCASE_MAXVERSION, wrapProductRequest, swapProductUrls, dropProductIfMatch, dropProductBatchHeader, LOWERCASE_PRODUCT_MAXVERSION, DROP_FIRST_FSYNC, UNJOINED_WRITE, KEEP_RECEIPT, UNCOMMITTED_CHAIN, SLOW_DISK, SWITCH_MARKER, deniedAfterSwitch,
};
