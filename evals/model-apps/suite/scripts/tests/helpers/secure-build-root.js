'use strict';
// A build root as the production composition makes it (engine/tests/helpers/build-host-for-test.js), pinned to a Dataverse-shaped
// https origin whose every connection goes to a loopback TLS server (as build-root-connections.test.js composes it), for the tests
// that drive the root's own view and chart creates end to end: the real SDK makes the draft, the readers part's real draft check and
// dry create work out the body, the write root's one publication barrier pins it, and the real push sends it. The dry create keeps a
// create only when it goes to the SDK's own API root on the pinned https origin, which a loopback http origin is not. Nothing leaves
// the machine. Every request is counted at the socket, its body and headers kept.

const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { makers: PRODUCTION } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { writeRootOver } = require('../../../../../../plugins/model-apps/scripts/host/build-write-parts.js');
const { createBuildHostForTest } = require('../../../engine/tests/helpers/build-host-for-test.js');
const { makeTestCertificate } = require('./test-certificate.js');
const { evidencedBuildRoot, loopbackAgent } = require('./write-root-probe.js');
const { makeTempDir } = require('./temp-dirs.js');
const { endIfStill } = require('./detached-children.js');
const { DEFAULTS, SPEC, TERMINAL, answer: emptyAnswer } = require('./build-root-witness.js');

const ORG = 'https://contoso.crm.dynamics.com';
const METADATA = /EntityDefinitions\(LogicalName='contoso_item'\)/;
const CREATED = /\/(savedqueries|savedqueryvisualizations)(\?|$)/;
const ended = { r: { ok: true }, thrown: null };
const SETS = Object.freeze({ view: 'savedqueries', chart: 'savedqueryvisualizations' });
// A view and a chart draft as the build's own createArtifact makes them, at the rows their creates reserved.
const DEFS = Object.freeze({
  view: { id: 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1', name: 'Declared Items', entityLogicalName: 'contoso_item', columns: [{ name: 'contoso_name', width: 150 }] },
  chart: { id: 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3', name: 'By Kind', entityLogicalName: 'contoso_item', chartType: 'Pie', series: [{ attribute: 'contoso_name', aggregate: 'count' }], categories: [{ attribute: 'contoso_kind' }] },
});
// A POST of `body` to the kind's collection, sent as an ordinary request of the lease: the barrier screens it as it screens every
// send. Answers the status, or the refusal's.
const control = (lease, kind, body) => lease.task('control', (task) => task.client.post(`${ORG}/api/data/v9.2/${SETS[kind]}`, body)).then((r) => r.status, (e) => e.status || e.code);

// A table's metadata for a view's layout, a create answered as Dataverse answers one (204 and the row's address), else an empty page.
function dataverse(request) {
  if (METADATA.test(request.path)) return { status: 200, body: { ObjectTypeCode: 10042, LogicalName: 'contoso_item', PrimaryIdAttribute: 'contoso_itemid', EntitySetName: 'contoso_items' } };
  const created = request.method === 'POST' && CREATED.exec(request.path);
  if (created) {
    const id = /"(?:savedqueryid|savedqueryvisualizationid)":"([0-9a-f-]{36})"/i.exec(request.body);
    return { status: 204, headers: { 'OData-EntityId': `${ORG}/api/data/v9.2/${created[1]}(${id ? id[1] : '00000000-0000-0000-0000-000000000000'})` } };
  }
  return emptyAnswer(request);
}

/**
 * The root and its socket. `managed` is the build's eligibility; `barrier` the write root's publication barrier; `readers` the
 * readers part (the production one by default); `bases` the bases part; `makers` overrides any family maker (each called `(input)`); `answer(request)` may answer a
 * request before the Dataverse above does (null to let it; `{ drop: true }` to lose the answer: the socket is destroyed). The
 * managed maker is the production one unless `makers` overrides it: `inputs` keeps its inputs and `ports` its ports, in lease order.
 * `seal` is the input's sealer (an engine entry pair's, to run the build body on a lease), `terminal` the terminal part, `extra`
 * more members of the write root beside its barrier (a managed attempt's send window needs a dispatch kit) and `configuration` the
 * input's protected configuration carrier (absent unless given). `spec` is the input's App Spec (the witness's unless given): a
 * protected-eligible lease selects its protected configuration port over it. `connections` is the root's connections part (none
 * unless given) and `compat` reserves the connectivity role, with the production Power Apps source over the same socket (its token is
 * whatever `auth.getPowerAppsToken` answers). Each request also keeps `url`, its host and raw path; an answer may give its body as
 * `text`, sent as it is. With the role, the parts also carry the availability check the same write parts made over that source's own
 * credential read (host/build-write-parts.js): one invocation's, never a second source. `cancel` is that invocation's cancel port.
 * `reshape(parts)` answers the write parts the root is handed in place of those made (to shape a member as a host could).
 */
async function secureBuildRoot({ managed = true, barrier = createPublicationBarrier(), readers = engineBuildParts(ORG).readers, bases = makeBuildBases, makers = {}, answer = () => null, seal = () => Object.freeze({}), terminal = TERMINAL, extra = {}, configuration, spec = SPEC, connections, compat = false, cancel, reshape = (parts) => parts } = {}) {
  const certificate = makeTestCertificate();
  const seen = [];
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const request = { method: req.method, url: `https://${req.headers.host}${req.url}`, path: decodeURIComponent(req.url), headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      seen.push(request);
      const a = (await answer(request)) || dataverse(request);
      if (a.drop) { req.socket.destroy(); return; }
      const body = typeof a.text === 'string' ? Buffer.from(a.text) : a.body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(a.body));
      res.writeHead(a.status, { ...(typeof a.text === 'string' ? {} : { 'Content-Type': 'application/json' }), ...(a.headers || {}), 'Content-Length': String(body.length) });
      res.end(body);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const agent = loopbackAgent(server.address().port, certificate);
  const close = () => new Promise((resolve) => { agent.destroy(); server.closeAllConnections(); server.close(resolve); });
  const inputs = [];
  const ports = [];
  let evidence = null;
  // One write parts call per make, as production makes them: the Power Apps source and the availability check it carries share that
  // call's credential read.
  const compatOf = (input) => {
    if (!compat) return { sources: {}, parts: {} };
    const made = writeRootOver({ agents: { https: agent }, ...(cancel ? { cancel } : {}) })(input);
    return { sources: { powerapps: made.sources.powerapps }, parts: 'powerAppsAvailability' in made ? { powerAppsAvailability: made.powerAppsAvailability } : {} };
  };
  try {
    const host = createBuildHostForTest({
      makers: { ...DEFAULTS, managed: (input) => { inputs.push(input); const port = PRODUCTION.managed(input); ports.push(port); return port; }, ...makers },
      writeRoot: (input) => {
        const own = compatOf(input);
        const sources = { dataverse: { audience: 'dataverse', getToken: () => 'token' }, ...own.sources };
        const made = evidencedBuildRoot(ORG, sources, { overrides: { agents: { https: agent } }, extra: { barrier, ...own.parts, ...extra } });
        evidence = made.evidence;
        return reshape(made.parts);
      },
      bases,
      terminal,
      readers,
      ...(connections ? { connections } : {}),
    });
    const built = await host.make({
      route: 'engine', env: ORG, spec, workspaceDir: makeTempDir('secure-build-root-'), authoringLanguageCode: 1033, throttle: Object.freeze({}),
      persistent: true, apply: true, previewPush: false, roles: { commandState: false, translationExport: false, connectivity: compat }, workflow: 'off', managed, ...(configuration ? { configuration } : {}),
      seal,
      bootstrap: Object.freeze({ whoAmI: async () => ({ status: 200, data: {} }), provisionedLanguages: async () => null }),
    });
    return {
      built, inputs, ports, seen, evidence,
      posts: () => seen.filter((s) => s.method === 'POST'),
      close: async () => { try { await built.settle(ended); } finally { await close(); } },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

// A seal over `seal` that keeps, per lease it seals, the target of each create the build body runs on that lease's creation port
// (`creates[lease]`). It counts at the port the seal carries to the body and forwards to the lease's own: the managed port the root
// projects is never replaced, as the root refuses any but its own projection (build-root-leases.js). Every create asked is counted
// before it is forwarded, so one asked after its lease is counted on that lease and then refused by the lease's own port.
function countingSeal(seal) {
  const creates = [];
  const counted = (ops, ref) => {
    const lease = creates.push([]) - 1;
    let port = null;
    const creationPort = () => {
      const own = ref.bound.creationPort();
      return port || (port = Object.freeze({ run: (target, work) => { creates[lease].push(target); return own.run(target, work); } }));
    };
    return seal(ops, Object.freeze({ ...ref, bound: Object.freeze({ ...ref.bound, creationPort }) }));
  };
  return { seal: counted, creates };
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}
async function until(check, ms = 15000) {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) return false;
    await delay(10);
  }
  return true;
}

const LIVE_TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJmaXh0dXJlIn0.compat-live-token';

// The stand-in Azure CLI and pac on PATH for one test, with nothing else on it but the system folder (taskkill, cmd.exe; ps on POSIX).
// Each program runs with a temp folder of its own (TEMP, TMP, TMPDIR), so one a test stops leaves nothing in the shared one.
//   az   records each launch, starts a child that holds its output pipe (as the Azure CLI's Python does under az.cmd), waits `hold` ms —
//        its own bounded watchdog — then prints the token (`mode: 'token'`), prints nothing (`'empty'`) or fails (`'fail'`).
//   pac  records each launch's argv, waits its `hold` ms, then prints `rows` as JSON and exits 0, or exits 1 with nothing printed
//        (`rows: null`, the default).
function fakeCli(t) {
  const dir = makeTempDir('ma-compat-cli-');
  const bin = path.join(dir, 'bin');
  const own = path.join(dir, 'tmp');
  fs.mkdirSync(bin);
  fs.mkdirSync(own);
  const config = path.join(dir, 'az.json');
  const pacConfig = path.join(dir, 'pac.json');
  const log = path.join(dir, 'az.log');
  const pacLog = path.join(dir, 'pac.log');
  // Each launch, e.g. {"pid":4242,"child":4250,"start":1700000000000,"hold":8000,"argv":["account","get-access-token",…]}
  fs.writeFileSync(path.join(bin, 'az.js'), [
    "const fs = require('fs');",
    `const conf = JSON.parse(fs.readFileSync(${JSON.stringify(config)}, 'utf8'));`,
    "const child = require('child_process').spawn(process.execPath, ['-e', `setTimeout(() => {}, ${conf.hold})`, __dirname], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });",
    `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, child: child.pid, start: Date.now(), hold: conf.hold, argv: process.argv.slice(2) }) + '\\n');`,
    'setTimeout(() => {',
    "  if (conf.mode === 'fail') { process.stderr.write('ERROR: Please run az login to setup account.\\n'); process.exitCode = 1; return; }",
    "  if (conf.mode === 'token') process.stdout.write(conf.token + '\\n');",
    '}, conf.hold);',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(bin, 'pac.js'), [
    "const fs = require('fs');",
    `const conf = JSON.parse(fs.readFileSync(${JSON.stringify(pacConfig)}, 'utf8'));`,
    `fs.appendFileSync(${JSON.stringify(pacLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
    'setTimeout(() => {',
    '  if (Array.isArray(conf.rows)) process.stdout.write(JSON.stringify(conf.rows) + \'\\n\'); else process.exitCode = 1;',
    '}, conf.hold);',
    '',
  ].join('\n'));
  for (const name of ['az', 'pac']) {
    const program = path.join(bin, `${name}.js`);
    if (process.platform === 'win32') {
      fs.writeFileSync(path.join(bin, `${name}.cmd`), `@echo off\r\nset "TEMP=${own}"\r\nset "TMP=${own}"\r\nset "TMPDIR=${own}"\r\n"${process.execPath}" "${program}" %*\r\n`);
    } else {
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nTEMP='${own}' TMP='${own}' TMPDIR='${own}' exec "${process.execPath}" "${program}" "$@"\n`, { mode: 0o755 });
    }
  }
  const system = process.platform === 'win32' ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')] : ['/usr/bin', '/bin'];
  // A machine with no Azure CLI and no pac, but the system's own tools. On Linux /usr/bin may hold a real `az` (GitHub's Ubuntu images
  // install one there), so PATH cannot simply be the system folders: it is a folder of links to the one system tool the stopping of a
  // process tree runs by name (host/process-runner.js: `ps`). Windows' System32 has neither CLI.
  const withoutCliPath = () => {
    if (process.platform === 'win32') return system.join(path.delimiter);
    const tools = path.join(dir, 'system');
    if (!fs.existsSync(tools)) {
      fs.mkdirSync(tools);
      const ps = system.map((d) => path.join(d, 'ps')).find((p) => fs.existsSync(p));
      if (ps) fs.symlinkSync(ps, path.join(tools, 'ps'));
    }
    return tools;
  };
  const saved = { path: process.env.PATH, timeout: process.env.POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS };
  const restore = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  process.env.PATH = [bin, ...system].join(path.delimiter);
  delete process.env.POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS;
  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
  const launches = () => lines(log).map((line) => JSON.parse(line));
  const fake = {
    path: process.env.PATH,
    launches,
    pac: () => lines(pacLog),
    set: (conf) => fs.writeFileSync(config, JSON.stringify({ hold: 0, mode: 'token', token: LIVE_TOKEN, ...conf })),
    setPac: (conf) => fs.writeFileSync(pacConfig, JSON.stringify({ hold: 0, rows: null, ...conf })),
    withoutCli: () => { process.env.PATH = withoutCliPath(); },
    started: async (count) => {
      assert.ok(await until(() => launches().length >= count), `${count} launch(es) of the Azure CLI`);
      return launches();
    },
    gone: async (launch) => { await until(() => !alive(launch.pid) && !alive(launch.child)); return Date.now(); },
  };
  fake.set({});
  fake.setPac({});
  t.after(async () => {
    restore('PATH', saved.path);
    restore('POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS', saved.timeout);
    // Only what the stand-in recorded, and only while it is still that program: a run that failed must not leave its programs behind, and a launch of some seconds ago has given its pid on.
    for (const launch of launches()) for (const pid of [launch.pid, launch.child]) endIfStill(pid, dir);
    await until(() => launches().every((launch) => !alive(launch.pid) && !alive(launch.child)), 5000);
  });
  return fake;
}

module.exports = { secureBuildRoot, ORG, DEFS, SETS, control, countingSeal, fakeCli, alive, until, LIVE_TOKEN };
