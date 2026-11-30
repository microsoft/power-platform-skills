'use strict';
// The build route's parity on the product's own selection, recorded live: the whole matrix (every route-oracle scenario on today's route and twice on the
// engine's), the backoff scenarios given today's jitter draws, the cold helper launch's paired probes and every allowed epoch hold. The
// comparator, the allow-list and their near misses are unit-tested in route-parity.test.js; this file only records and holds the runs to them.
//
// WHY A FILE OF ITS OWN. These tests start a few hundred recorded entry processes and take about six minutes on a developer machine, most of
// it CPU-bound, so in the plugin suite — every *.test.js at once, in six CI cells — they made the whole run slower and the job closer to its
// limit. The name has no `.test.js`, so scripts/run-tests.js does not pick the file up; scripts/tests/run-route-parity-live.js runs it, with the
// same private temp folder and leftover checks as the suite, and the workflow's route-parity job runs that.
require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const recorder = require('./helpers/route-oracle-recorder.js');
const { ORACLE } = require('./helpers/route-oracle-kit.js');
const { readFixture } = require('./record-route-oracle.js');
const { recordingsSkip } = require('./helpers/recordings-dir.js');
const { withoutWitness, withoutSleeps, compareRoutes, classifyRoutes } = require('./helpers/route-parity.js');
const { recordScenario } = require('./record-route-parity.js');
const ALLOW = require('./fixtures/route-parity/allow-list.js');
// A classified pair with nothing left over and nothing over a bound.
const clean = (r) => Object.keys(r.left).length === 0 && r.over.length === 0;

const skip = recordingsSkip('route-oracle');

// A live test's work folder, removed when the test ends (its `after` hook) and again when this file's process ends. The second covers a test
// cancelled at its timeout: node:test abandons the test's body there rather than stopping it, so a run still in flight can write into the
// folder after the hook removed it. An interrupt ends the process through `exit` too (below). A process the system kills outright runs
// neither; the runner then removes its whole private temp folder.
const made = new Set();
const removeAll = () => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); };
process.on('exit', removeAll);
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.once(signal, () => process.exit(code));
function liveDir(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `route-oracle-${name}-`));
  made.add(dir);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

// The whole matrix on the default route: every scenario recorded once on today's route, which must still be the committed recording, and
// twice on the engine route's, each run answered through the recorder's fake port alone (a socket the root's port opens, or a request
// nothing answered, refuses the run). Each must be identical or differ only as a named allowance or frozen rule permits, the two engine
// runs alike, and every allowance must absorb something.
test('on the default route every build and data apply is today\'s recording, or differs only as a named allowance permits: the recorder answers sends through its fake port only, and refuses the sockets the root\'s port opens', { skip, timeout: 1200000 }, async (t) => {
  const { runParity, committedHeader, MATRIX: SIZES } = require('./record-route-parity.js');
  const { rows, dead, stopped } = await runParity({ times: 2, work: liveDir(t, 'parity-all') });
  assert.equal(rows.length, Object.values(SIZES).reduce((a, b) => a + b, 0));
  assert.deepEqual(stopped.map((r) => `${r.operation}/${r.scenario} ${r.class}: ${r.first}`), [], 'every scenario identical or allowed');
  assert.deepEqual(dead, [], 'no allowance absorbs nothing');
  // Every apply the recorder did not kill was selected onto the engine, and every dry run and push preview onto the plan host — a host of
  // its own (host/build-plan-host.js), not the engine's (the runner refuses either elsewhere); a killed run leaves no witness and the
  // standalone verify entry selects no build host. The expected count of each is read from the committed headers (expectedRouteOf).
  const { expectedRouteOf } = require('./record-route-parity.js');
  const count = (list) => list.reduce((n, k) => ({ ...n, [k]: (n[k] || 0) + 1 }), {});
  const tally = count(rows.map((r) => r.selected));
  assert.deepEqual(tally, count(rows.map((r) => expectedRouteOf(committedHeader(r.operation, r.scenario)))), 'which route each scenario was selected onto');
  assert.ok(tally.plan > 0 && tally.engine > 0, 'the matrix holds plans and applies both');
});

// The scenarios whose HTTP client backs off. Today's route is run first, with the observer: its recording must stay as committed,
// and its sidecar holds every jitter draw and wait it made. The engine route is then run twice, each given those draws at its own
// jitter source (route-parity-clock.js `supply`): each must finish alike, its logical clock moved by exactly the HTTP waits it asked
// for, and draw, wait and print exactly what today's route did — the same keys, milliseconds, outcomes and order, and the same
// stderr (the whole build prints its delay). managed-create-retry and view-create-lost-adopted are not among them: a view create whose
// answer is lost is never sent again, so neither run backs off (each draws and waits nothing on either route).
const BACKOFF = ['configuration-reads-retried', 'managed-publish-throttled', 'publish-throttled', 'whole-build-retry'];
const AMBIENT = path.join(__dirname, 'helpers', 'ambient-parity-preload.js');
test('on the default route every backoff scenario, given today\'s jitter draws at its source, waits and prints exactly what today\'s route does', { skip, timeout: 600000 }, async (t) => {
  const { sleepsOf } = require('./helpers/route-parity-clock.js');
  const work = liveDir(t, 'parity-backoff');
  const only = process.env.ROUTE_PARITY_BACKOFF ? process.env.ROUTE_PARITY_BACKOFF.split(',') : BACKOFF;
  for (const scenario of BACKOFF.filter((s) => only.includes(s))) {
    if (t.signal.aborted) return;
    const at = (route, n) => path.join(work, `${scenario}-${route}-${n}`);
    const today = await recordScenario({ operation: 'build', scenario, route: 'today', work: at('today', 1), extraPreloads: [AMBIENT], evidence: true });
    assert.deepEqual(today.problems, [], `${scenario}: the observer changed today's recording`);
    const supply = today.evidence.filter((e) => e.ev === 'draw');
    assert.ok(supply.length > 0 && today.evidence.some((e) => e.ev === 'sleep'), `${scenario}: today's route drew and waited nothing`);
    const runs = [];
    for (const n of [1, 2]) {
      const run = await recordScenario({ operation: 'build', scenario, route: 'engine', work: at('engine', n), evidence: true, supply });
      runs.push({ ...run, trace: sleepsOf(run.run.dirs.work) });
    }
    const [one, two] = runs;
    assert.equal(one.run.exit.status, two.run.exit.status, scenario);
    assert.deepEqual(two.trace, one.trace, `${scenario}: the two engine runs asked for the same waits`);
    const http = one.trace.sleeps.filter((s) => s.owner === 'http');
    assert.equal(one.trace.elapsed, http.reduce((n, s) => n + s.ms, 0), `${scenario}: the logical clock moved by the HTTP waits`);
    const compared = compareRoutes(scenario, withoutSleeps(today.text), withoutWitness(one.text), { todayEvidence: today.evidence, engineEvidence: one.evidence });
    assert.deepEqual(compared.engine.waits, compared.today.waits, `${scenario}: the routes drew or waited otherwise`);
    assert.deepEqual(compared.engine.output, compared.today.output, `${scenario}: the routes printed otherwise`);
  }
});

// The cold helper launch's paired probes through the real entry, each on both routes from configuration-create-401's committed inputs: the Power Apps
// helper answering no token (missing-token), the org lookup failing (org-lookup-failed: every attempt answered 500), both at once with a
// working pac (token-and-org), and an interrupt once the helper has started (cancel: what Ctrl+C does there — the program's handler when one
// listens, else the platform's default, which on Windows ends the process with STATUS_CONTROL_C_EXIT and runs no JavaScript; cancel-diagnostic:
// the same interrupt in the combined set-up, where the engine's helper is its check for a credential after the failed lookups). None of them
// has an entry in the 90-case allow-list:
// each pair is pinned here by its named facts (below, one block a probe), and what is left after the allow-list must be exactly those
// facts, channel by channel and in order, with no inversion and nothing over a bound.
test('the paired missing-token, failed-org-lookup and cancel probes differ by their named facts alone, with no pac after a cut and no secret on disk', { skip, timeout: 600000 }, async (t) => {
  const P = require('./record-route-parity.js');
  const NAME = 'configuration-create-401';
  const dir = liveDir(t, 'helper-probes');
  const scenarios = path.join(dir, 'probe-scenarios.js');
  // The combined probe's connection: one of the reference's own connector, which pac lists and the Power Apps runtime answers.
  const CONNECTOR = '/providers/Microsoft.PowerApps/apis/shared_sharepointonline';
  const CONNECTION = '7'.padStart(32, '0');
  fs.writeFileSync(scenarios, [
    "'use strict';",
    `const base = require(${JSON.stringify(P.scenarioModule('build'))});`,
    `const org = require(${JSON.stringify(path.join(__dirname, 'helpers', 'route-oracle-org.js'))});`,
    `const s = base.scenarios[${JSON.stringify(NAME)}];`,
    "const failed = (req, shared) => (/^GET \\/RetrieveCurrentOrganization/.test(req.method + ' ' + req.path) ? Promise.resolve(org.odataError(500, '0x80040216', 'An unexpected error occurred.')) : s.answer(req, shared));",
    // The combined probe's org: the same apply with no failing write (the variable's create answered, not 401), the lookup failing
    // throughout; and the next run's, where it answers.
    `const { connectionRow } = require(${JSON.stringify(path.join(__dirname, 'helpers', 'fake-power-platform.js'))});`,
    `const healthy = org.answerWith({ org: { configuration: true }, platform: { connections: [connectionRow({ id: ${JSON.stringify(CONNECTION)}, apiId: ${JSON.stringify(CONNECTOR)}, displayName: 'sharepoint' })] } });`,
    "const healthyFailed = (req, shared) => (/^GET \\/RetrieveCurrentOrganization/.test(req.method + ' ' + req.path) ? Promise.resolve(org.odataError(500, '0x80040216', 'An unexpected error occurred.')) : healthy(req, shared));",
    `module.exports = { ...base, scenarios: { ${JSON.stringify(NAME)}: s, 'missing-token': s, cancel: s, 'cancel-foreign': s, 'org-lookup-failed': { ...s, answer: failed }, 'token-and-org': { ...s, answer: healthyFailed }, 'cancel-diagnostic': { ...s, answer: healthyFailed }, 'token-and-org-next': { ...s, answer: healthy } } };`,
  ].join('\n'));
  const PA = 'service.powerapps.com';
  const PA_ARGS = ['account', 'get-access-token', '--resource', `https://${PA}/`, '--query', 'accessToken', '-o', 'tsv'];
  const ORG = 'https://contoso.crm.dynamics.com';
  // The org lookup's one alias, as each route spells it on the wire (the raw quote and its %27 are the same request: the alias-apostrophe-encoding entry).
  const LOOKUP = `${ORG}/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType`;
  const RAW = `GET ${LOOKUP}'Default'`;
  const ENCODED = `GET ${LOOKUP}%27Default%27`;
  const TOKEN = P.committedHeader('build', NAME).inputs.credentials.token;
  const PROGRAM = path.join(__dirname, 'helpers', 'fake-pac-program.js');
  const HOLD_MS = 15000;
  // What `pac connection list` prints (as connectivity-real-bundle.test.js captured it), with that one row.
  const PAC_ROW = { match: ['connection', 'list'], status: 0, stdout: ['Connected as [maker001]', 'Id                               Name     API Id                                                Status', `${CONNECTION} sharepoint  ${CONNECTOR}  Connected`, ''].join('\r\n') };
  const helpers = new Set();
  t.after(() => { for (const pid of helpers) { try { process.kill(pid); } catch { /* already gone */ } } });
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const draws = (run) => run.evidence.filter((e) => e.ev === 'draw');
  // One recorded run and its projection; the run's own folders are where a credential must never be. The engine run takes the
  // product's own selection, today's is handed the ambient host by name (route-oracle-recorder.js buildRoutePreloads).
  const record = async (route, header, workDir, preloads, supply) => {
    const started = Date.now();
    const run = await recorder.runEntry({ header, mode: 'record', workDir, scenarioModule: scenarios, preloads, evidence: true, supply, buildRoute: route === 'engine' ? null : 'ambient' });
    const ms = Date.now() - started;
    const ordinals = [];
    const markPreimages = [];
    const text = recorder.oracleLines(header, run, { ordinals, markPreimages });
    // The observer's trace is written at the exit a run that is not cut reaches; a cut run may have none.
    const traced = text.includes(route === 'today' ? require('./helpers/route-parity.js').SLEEPS_PATH : 'route-witness');
    const projected = !traced ? text : route === 'today' ? withoutSleeps(text) : withoutWitness(text);
    const onDisk = recorder.listTree(run.dirs.work).filter((e) => !e.dir && /^(run|tmp|home)[\\/]/.test(e.rel) && fs.readFileSync(e.abs, 'utf8').includes(TOKEN)).map((e) => e.rel);
    const pacLog = path.join(run.dirs.work, 'pac', 'pac-calls.jsonl');
    const pac = fs.existsSync(pacLog) ? fs.readFileSync(pacLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).args) : [];
    return { text: projected, traced, exit: run.exit, ms, onDisk, pac, work: run.dirs.work, evidence: [...(run.evidence || []), { ev: 'mark-order', ordinals }, ...[...new Map(markPreimages.map((p) => [p.sha256, p])).values()]] };
  };
  const compare = (today, engine) => {
    const c = compareRoutes(NAME, today.text, engine.text, { todayEvidence: today.evidence, engineEvidence: engine.evidence, boundary: 'entry', helperLaunch: true, endRelease: P.endReleaseOn(NAME) });
    return { c, r: classifyRoutes(NAME, c, ALLOW) };
  };
  // `supply`: the retry draws the engine run is given in place of today's, when today's run makes no retry to supply them from.
  const probe = async (name, { restart = false, supply = null } = {}) => {
    const runs = {};
    const restarts = {};
    const pids = {};
    const foreign = {};
    const cut = name.startsWith('cancel');
    const combined = name === 'token-and-org' || name === 'cancel-diagnostic';
    for (const route of ['today', 'engine']) {
      const header = JSON.parse(JSON.stringify(P.committedHeader('build', NAME)));
      header.scenario = name;
      const workDir = fs.mkdtempSync(path.join(dir, `${name}-${route}-`));
      // The probe's own parameters are written here, by the test, so the child only reads: a write of its own would be a mark.
      const preload = path.join(workDir, 'probe-preload.js');
      const lines = ["'use strict';"];
      const azLog = path.join(fs.realpathSync.native(workDir), 'bin', 'az-calls.jsonl');
      if (name === 'missing-token' || combined) {
        const azConfig = path.join(workDir, 'az-probe.json');
        fs.writeFileSync(azConfig, JSON.stringify({ log: azLog, responses: [
          { match: ['account', 'get-access-token', '--resource', `https://${PA}/`], status: 0, stdout: '\n' },
          { match: ['account', 'get-access-token'], status: 0, stdout: `${TOKEN}\n` }] }));
        lines.push(`process.env.FAKE_PAC_CONFIG = ${JSON.stringify(azConfig)};`);
      }
      if (combined) {
        // A working pac on PATH (with a configuration of its own, so its calls are not the fake az's), answering the inventory with
        // the row of the reference's own connection; the next run has the same pac and the recorder's az, which answers every token.
        const pacDir = path.join(fs.realpathSync.native(workDir), 'pac');
        fs.mkdirSync(pacDir);
        const pacConfig = path.join(pacDir, 'pac-config.json');
        fs.writeFileSync(pacConfig, JSON.stringify({ log: path.join(pacDir, 'pac-calls.jsonl'), responses: [PAC_ROW] }));
        if (process.platform === 'win32') fs.writeFileSync(path.join(pacDir, 'pac.cmd'), `@set "FAKE_PAC_CONFIG=${pacConfig}"\r\n@"${process.execPath}" "${PROGRAM}" %*\r\n`);
        else fs.writeFileSync(path.join(pacDir, 'pac'), `#!/bin/sh\nFAKE_PAC_CONFIG='${pacConfig}' exec "${process.execPath}" "${PROGRAM}" "$@"\n`, { mode: 0o755 });
        lines.push(`process.env.PATH = ${JSON.stringify(pacDir)} + require('node:path').delimiter + process.env.PATH;`);
        fs.writeFileSync(path.join(workDir, 'next-preload.js'), ["'use strict';", lines[lines.length - 1]].join('\n'));
        // The reference bound to that connection the way a maker binds one, in the deployment settings, so the inventory decides
        // whether the binding is verified.
        header.inputs.argv = [...header.inputs.argv, '--deployment-settings', 'deployment-settings.json'];
        header.inputs.files = [...header.inputs.files, { path: '<run>/app/deployment-settings.json', text: `${JSON.stringify({ EnvironmentVariables: [], ConnectionReferences: [{ LogicalName: 'contoso_sp', ConnectionId: CONNECTION, ConnectorId: CONNECTOR }] }, null, 2)}\n` }];
      }
      if (cut) {
        // The fake az behind a shim that notes the pid and parent pid of each start (the program and the launcher that started it), and
        // holds the Power Apps read open for HOLD_MS after it has answered: the cut finds the helper alive, and only a kill ends it sooner.
        const shim = path.join(workDir, 'shim');
        fs.mkdirSync(shim);
        const pidLog = path.join(shim, 'pids.jsonl');
        const note = path.join(shim, 'pid-note.js');
        fs.writeFileSync(note, [
          "'use strict';",
          'const args = process.argv.slice(2);',
          `require('node:fs').appendFileSync(${JSON.stringify(pidLog)}, JSON.stringify({ pid: process.pid, ppid: process.ppid, args }) + '\\n');`,
          `if (args.includes('https://${PA}/')) { const exit = process.exit; process.exit = (code) => { setTimeout(() => exit.call(process, code), ${HOLD_MS}); }; }`,
        ].join('\n'));
        if (process.platform === 'win32') fs.writeFileSync(path.join(shim, 'az.cmd'), `@"${process.execPath}" --require "${note}" "${PROGRAM}" %*\r\n`);
        else fs.writeFileSync(path.join(shim, 'az'), `#!/bin/sh\nexec "${process.execPath}" --require "${note}" "${PROGRAM}" "$@"\n`, { mode: 0o755 });
        pids[route] = pidLog;
        lines.push(
          "const cp = require('node:child_process');",
          "const fs = require('node:fs');",
          `process.env.PATH = ${JSON.stringify(shim)} + require('node:path').delimiter + process.env.PATH;`,
          "const calls = JSON.parse(fs.readFileSync(process.env.FAKE_PAC_CONFIG, 'utf8')).log;",
          'let watched = false;',
          // The token read is started with spawn (a call whose whole tree can be ended) or execFile, so the cut watches both. Node's execFile
          // calls its own spawn, not this export, so one read is seen once.
          "for (const name of ['execFile', 'spawn']) {",
          '  const real = cp[name];',
          '  cp[name] = function (file, args, ...rest) {',
          '    const child = real.call(this, file, args, ...rest);',
          // On Windows the az shim is launched through cmd.exe, so the resource is inside one joined argument. The cut comes once that
          // helper has started and logged its call, so both routes cut the same live helper.
          `    if (!watched && [file, ...(Array.isArray(args) ? args : [])].join(' ').includes('${PA}')) { watched = true; watch(); }`,
          '    return child;',
          '  };',
          '}',
          'function watch() {',
          '    const timer = setInterval(() => {',
          `      if (!fs.existsSync(calls) || !fs.readFileSync(calls, 'utf8').includes('${PA}')) return;`,
          '      clearInterval(timer);',
          "      if (process.listenerCount('SIGINT') > 0 && process.platform === 'win32') { process.emit('SIGINT', 'SIGINT'); return; }",
          // Every other cut ends the process with no exit handler running (off Windows the handler raises the signal again), so the
          // engine preload's port snapshot is written now, as the recorder's own cut writes it (route-oracle-recorder.js cancel).
          "      if (typeof global.__modelAppsRouteParityCut === 'function') global.__modelAppsRouteParityCut();",
          "      if (process.platform === 'win32') process.reallyExit(0xC000013A);",
          "      else process.kill(process.pid, 'SIGINT');",
          '    }, 10);',
          '}');
      }
      if (name === 'cancel-foreign') {
        // A workspace of another, live run (the test process, on the real host name) in the same private parent, with a maker's file in it.
        const tmpRoot = path.join(fs.realpathSync.native(workDir), 'tmp');
        fs.mkdirSync(tmpRoot, { recursive: true });
        const { makeTempWorkspace } = require('../lib/temp-workspace.js');
        const at = makeTempWorkspace('foreign-', { os: { tmpdir: () => tmpRoot }, mkdtempSync: (start) => { fs.mkdirSync(`${start}seeded`); return `${start}seeded`; } });
        fs.writeFileSync(path.join(at, 'maker.txt'), 'a maker\'s notes\n');
        foreign[route] = { at, files: recorder.listTree(at).map((e) => [e.rel, e.dir ? null : fs.readFileSync(e.abs, 'utf8')]) };
      }
      fs.writeFileSync(preload, lines.join('\n'));
      runs[route] = await record(route, header, workDir, [route === 'engine' ? P.PRELOAD : P.AMBIENT, preload], route === 'engine' ? supply || draws(runs.today) : null);
      if (!cut) assert.ok(runs[route].traced, `${name} ${route}: no trace`);
      if (cut) {
        const started = fs.readFileSync(pids[route], 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.args.includes(`https://${PA}/`));
        for (const s of started) { helpers.add(s.pid); helpers.add(s.ppid); }
        pids[route] = { started, alive: started.flatMap((s) => [s.pid, s.ppid]).filter(alive) };
        // A helper the cut left running is ended here, once it has been counted, so the restart and the folder's removal do not meet it.
        for (const pid of pids[route].alive) { try { process.kill(pid); } catch { /* gone meanwhile */ } }
        for (const until = Date.now() + 5000; pids[route].alive.some(alive) && Date.now() < until;) await new Promise((r) => setTimeout(r, 50));
      }
      if (foreign[route]) foreign[route].after = fs.existsSync(foreign[route].at) ? recorder.listTree(foreign[route].at).map((e) => [e.rel, e.dir ? null : fs.readFileSync(e.abs, 'utf8')]) : null;
      if (restart) {
        // The next run on the same folders, with nothing cut: the recorder's own files go, what the cut run left stays.
        for (const file of ['events.jsonl', 'evidence.jsonl', path.join('bin', 'az-calls.jsonl'), path.join('pac', 'pac-calls.jsonl')]) fs.rmSync(path.join(runs[route].work, file), { force: true });
        const next = combined ? { ...header, scenario: 'token-and-org-next' } : header;
        restarts[route] = await record(route, next, workDir, [route === 'engine' ? P.PRELOAD : P.AMBIENT, ...(combined ? [path.join(workDir, 'next-preload.js')] : [])], route === 'engine' ? draws(restarts.today) : null);
      }
    }
    const { c, r } = compare(runs.today, runs.engine);
    const parsed = (route) => runs[route].text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    for (const route of ['today', 'engine']) {
      assert.deepEqual(runs[route].onDisk, [], `${name} ${route}: the credential on disk`);
      if (restart) assert.deepEqual(restarts[route].onDisk, [], `${name} ${route}: the credential on disk after the restart`);
    }
    return { name, c, r, runs, restarts, pids, foreign, parsed };
  };
  const control = await probe(NAME);
  assert.ok(clean(control.r), JSON.stringify(control.r.left).slice(0, 2000));
  // What is left after the allow-list, channel by channel and parsed. No probe may leave an ordered inversion.
  const residual = (r) => {
    assert.equal(r.left.order, undefined, `an ordered inversion: ${JSON.stringify(r.left.order)}`);
    return Object.fromEntries(Object.entries(r.left).map(([ch, hs]) => [ch, hs.map((h) => ({ at: h.at, removed: h.removed.map((x) => JSON.parse(x)), added: h.added.map((x) => JSON.parse(x)) }))]));
  };
  // A channel's single hunk where only one route has anything, at the same place on both routes' lists.
  const onlyOn = (res, ch, route, at) => {
    assert.equal(res[ch]?.length, 1, `${ch}: ${JSON.stringify(res[ch])}`);
    const [h] = res[ch];
    assert.deepEqual(h.at, at, `${ch}: the hunk moved`);
    assert.deepEqual(route === 'engine' ? h.removed : h.added, [], `${ch}: the other route has some of it`);
    return route === 'engine' ? h.added : h.removed;
  };
  const events = (run) => run.text.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.ev);
  const paSpawn = (e) => e.ev === 'spawn' && JSON.stringify(e.args) === JSON.stringify(PA_ARGS);
  const PAC_ARGS = ['connection', 'list', '--environment', ORG];
  const pacSpawns = (run) => events(run).filter((e) => e.ev === 'spawn' && e.name === 'pac').map((e) => e.args);
  const isLookup = (w, attempt, status, target) => {
    assert.equal(w.target, target);
    assert.equal(w.attempt, attempt);
    assert.equal(w.body, null);
    assert.deepEqual(w.headers.map(([k, , v]) => (k === 'Authorization' ? [k, v] : k)), [['Authorization', `Bearer ${TOKEN}`], 'Accept', 'OData-MaxVersion', 'OData-Version']);
    assert.equal(w.answer.status, status);
  };
  const shape = (m) => ({ op: m.op, path: m.path, ...(m.from ? { from: m.from } : {}), ...('recursive' in m ? { recursive: m.recursive } : {}), ...(m.failed ? { failed: m.failed } : {}) });
  const SDK = '<private-temp>/sdk-first-<pid>-<tempdir-2>';
  const SDK_SETUP = [
    { op: 'mkdirSync', path: '<private-temp>', failed: 'EEXIST' },
    { op: 'mkdtempSync', path: SDK },
    { op: 'writeFileSync', path: `${SDK}/.owner.json.<pid>.<nonce:whole>.tmp` },
    { op: 'renameSync', path: `${SDK}/.owner.json`, from: `${SDK}/.owner.json.<pid>.<nonce:whole>.tmp` },
  ];
  // A workspace's removal under its owner file (lib/temp-workspace.js): its children, then the owner file renamed aside, the folder, the
  // renamed owner file, and the folder once more (already gone). The renamed name ends in six random characters the recorder keeps raw.
  const removal = (marks, at, children) => {
    const out = marks.slice(at, at + children.length + 4).map(shape);
    assert.deepEqual(out.slice(0, children.length), children.map((c) => ({ op: 'rmSync', path: `${c.base}/${c.name}`, recursive: true })));
    const [renamed, dir, aside, again] = out.slice(children.length);
    const base = children.base;
    assert.match(renamed.path, /\.removing$/);
    assert.deepEqual(renamed, { op: 'renameSync', path: renamed.path, from: `${base}/.owner.json` });
    assert.equal(renamed.path.replace(/-\w{6}\.removing$/, '-<tempdir>.removing'), base.replace(/-<tempdir-\d+>$/, '-<tempdir>.removing'));
    assert.deepEqual([dir, aside, again], [{ op: 'rmdirSync', path: base }, { op: 'rmSync', path: renamed.path, recursive: false }, { op: 'rmdirSync', path: base, failed: 'ENOENT' }]);
    return at + children.length + 4;
  };
  const childrenOf = (base, names) => Object.assign(names.map((name) => ({ base, name })), { base });

  // Missing token: the engine reads the org once, authenticated, inside its own `sdk-first-` workspace (which it removes), before
  // the same refusal; then both routes make the same single pac call and end alike. Nothing else differs, and nothing in between.
  {
    const p = await probe('missing-token');
    const res = residual(p.r);
    assert.deepEqual(p.r.over, []);
    assert.deepEqual(Object.keys(res).sort(), ['marks', 'offers', 'wire']);
    const wire = onlyOn(res, 'wire', 'engine', [16, 16]);
    assert.equal(wire.length, 1);
    isLookup(wire[0], 1, 200, RAW);
    const offers = onlyOn(res, 'offers', 'engine', [14, 14]);
    assert.equal(offers.length, 1);
    assert.deepEqual({ ...offers[0], settled: JSON.parse(offers[0].settled.value.text).status }, { call: 'get', url: RAW.slice('GET '.length), headers: [], body: null, sent: true, settled: 200 });
    const marks = onlyOn(res, 'marks', 'engine', [107, 107]);
    assert.deepEqual(marks.map(shape), [...SDK_SETUP, { op: 'rmSync', path: SDK, recursive: true }]);
    for (const route of ['today', 'engine']) {
      assert.deepEqual(p.runs[route].exit, { status: 1, signal: null }, route);
      assert.deepEqual(pacSpawns(p.runs[route]), [PAC_ARGS], `${route}: the same single pac call`);
      assert.equal(events(p.runs[route]).filter(paSpawn).length, 1, `${route}: one helper, and no second check`);
      assert.ok(!events(p.runs[route]).some((e) => e.ev === 'send' && /api\.bap\.|api\.powerapps\./.test(e.op)), `${route}: a BAP or Power Apps runtime send`);
    }
    // The order: the engine's workspace, its org read, the Power Apps helper, the workspace's removal, then pac; today the helper, then pac.
    const L = events(p.runs.engine);
    const index = (pred, what) => { const i = L.findIndex(pred); assert.ok(i >= 0, what); return i; };
    const order = [
      index((e) => e.ev === 'mark' && e.op === 'mkdtempSync' && e.path === SDK, 'mkdtemp'),
      index((e) => e.ev === 'send' && /RetrieveCurrentOrganization/.test(e.op), 'lookup'),
      index(paSpawn, 'helper'),
      index((e) => e.ev === 'mark' && e.op === 'rmSync' && e.path === SDK, 'removal'),
      index((e) => e.ev === 'spawn' && e.name === 'pac', 'pac'),
    ];
    assert.deepEqual([...order].sort((x, y) => x - y), order, JSON.stringify(order));
    const T = events(p.runs.today);
    assert.ok(T.findIndex(paSpawn) >= 0 && T.findIndex(paSpawn) < T.findIndex((e) => e.ev === 'spawn' && e.name === 'pac'));
  }

  // Org lookup failing, with a credential: one logical lookup on each route, six physical attempts attempt by attempt the same request
  // and answer, the alias spelled raw today and percent-encoded on the engine (alias-apostrophe-encoding, the only allowed spelling
  // difference), and the same five waits. Each route launches the Power Apps helper once: today before anything is set up (its preflight),
  // the engine only after the lookup's terminal failure (the check that asks whether a credential exists). That launch is the one ordered
  // movement; today's second transport constructor (its own Power Apps client's) is the one item the engine does not make. No pac, no
  // compat send; the same error, binding verdict, writes and exit.
  const HELPER_MOVED = `process/item ${JSON.stringify({ ev: 'spawn', via: 'execFileAsync', name: 'az', args: PA_ARGS })}`;
  const SETUP_OR_LOOKUP = (x) => /^[\d.]+ marks\/item \{"ev":"mark","op":"(mkdtempSync|writeFileSync|renameSync)","path":"<private-temp>\/sdk-first-/.test(x)
    || /^[\d.]+ (offers\/item|wire\/item|wire\/answer) \{"ev":"(offer|send|answer)",[^}]*RetrieveCurrentOrganization/.test(x);
  // The order report without the helper's movement, once that movement is shown to be exactly it: the helper alone moved, past nothing
  // of today's, and past only the engine's own workspace set-up and org lookups.
  const withoutHelperMove = (r, inversions) => {
    assert.equal(r.left.order?.length, 1, JSON.stringify(r.left.order) ?? 'no ordered movement');
    const [o] = r.left.order;
    assert.equal(o.inversions, inversions);
    assert.deepEqual(o.moved.map((m) => m.replace(/^[\d.]+→[\d.]+ /, '')), [HELPER_MOVED]);
    assert.deepEqual(o.first.betweenToday, []);
    assert.ok(o.first.betweenEngine.length > 0 && o.first.betweenEngine.every(SETUP_OR_LOOKUP), JSON.stringify(o.first.betweenEngine));
    const { order, ...left } = r.left;
    return { ...r, left };
  };
  const at = (L, pred) => L.findIndex(pred);
  const lastAt = (L, pred) => L.map((e, i) => (pred(e) ? i : -1)).filter((i) => i >= 0).pop();
  const isLookupSend = (e) => e.ev === 'send' && /RetrieveCurrentOrganization/.test(e.op);
  const compatSend = (e) => e.ev === 'send' && /api\.bap\.|api\.powerapps\./.test(e.op);
  const sleeps = (list) => list.map((x) => JSON.parse(x)).filter((e) => e.ev === 'sleep');
  const failed = await probe('org-lookup-failed');
  {
    const p = failed;
    const res = residual(withoutHelperMove(p.r, 6));
    assert.deepEqual(p.r.over, ['alias-apostrophe-encoding']);
    assert.deepEqual(Object.keys(res).sort(), ['process', 'wire']);
    const [today, engine] = p.c.lists.wire.map((list) => list.map((x) => JSON.parse(x)).filter((w) => /RetrieveCurrentOrganization/.test(w.target)));
    assert.equal(today.length, 6);
    assert.equal(engine.length, 6);
    today.forEach((w, i) => {
      isLookup(w, i + 1, 500, RAW);
      isLookup(engine[i], i + 1, 500, ENCODED);
      assert.deepEqual({ ...engine[i], target: RAW }, w, `attempt ${i + 1}`);
    });
    for (const h of res.wire) {
      assert.equal(h.removed.length, h.added.length);
      h.removed.forEach((w, i) => assert.deepEqual({ ...h.added[i], target: RAW }, { ...w, target: RAW }));
    }
    assert.deepEqual(p.c.lists.waits[0], p.c.lists.waits[1]);
    assert.equal(sleeps(p.c.lists.waits[0]).length, 5);
    assert.deepEqual(onlyOn(res, 'process', 'today', [3, 3]), [{ ev: 'transport', environment: ORG, overrides: {} }]);
    for (const route of ['today', 'engine']) {
      const L = events(p.runs[route]);
      assert.deepEqual(p.runs[route].exit, { status: 1, signal: null }, route);
      assert.deepEqual([pacSpawns(p.runs[route]), p.runs[route].pac], [[], []], route);
      assert.equal(L.filter(paSpawn).length, 1, route);
      assert.equal(L.filter(isLookupSend).length, 6, route);
      assert.ok(!L.some(compatSend), `${route}: a BAP or Power Apps runtime send`);
    }
    const T = events(p.runs.today);
    const E = events(p.runs.engine);
    assert.ok(at(T, paSpawn) < at(T, (e) => e.ev === 'mark' && e.op === 'mkdtempSync' && e.path === SDK), 'today: the helper before the set-up');
    assert.ok(at(E, paSpawn) > lastAt(E, isLookupSend), 'engine: the helper after the last lookup');
  }

  // The cut: both routes end as a cancellation; the engine, whose handler runs, ends the helper's tree and (on Windows) removes both its
  // workspaces (leaving a seeded foreign one and its maker's file alone), while today, which runs no JavaScript there, leaves its own base
  // and nothing else. After the cut nothing is sent, pac never starts, nothing is printed. Today's next run sweeps that base.
  // Off Windows the handler ends the process by raising the signal again: it ends BY the signal, and no `exit` event runs (lib/exit-cleanup.js).
  const RAISED = process.platform !== 'win32';
  const CUT = RAISED ? { status: null, signal: 'SIGINT' } : { status: 3221225786, signal: null };
  const BASE = '<private-temp>/model-app-<pid>-<tempdir-1>';
  for (const name of ['cancel', 'cancel-foreign']) {
    const p = await probe(name, { restart: name === 'cancel' });
    const res = residual(p.r);
    assert.deepEqual(p.r.over, []);
    // Windows records the handler's own exit with STATUS_CONTROL_C_EXIT; elsewhere the handler raises the signal again, which records none.
    assert.deepEqual(Object.keys(res).sort(), ['durable', 'marks', 'offers', ...(!RAISED ? ['output'] : []), 'process', 'wire']);
    isLookup(onlyOn(res, 'wire', 'engine', [16, 16])[0], 1, 200, RAW);
    assert.equal(onlyOn(res, 'offers', 'engine', [14, 14]).length, 1);
    assert.deepEqual(onlyOn(res, 'process', 'engine', [4, 4]), [{ ev: 'kill-tree' }]);
    if (!RAISED) assert.deepEqual(onlyOn(res, 'output', 'engine', [5, 5]), [{ ev: 'exit', code: -1073741510 }]);
    for (const route of ['today', 'engine']) {
      assert.deepEqual(p.runs[route].exit, CUT, route);
      const L = events(p.runs[route]);
      const at = L.findIndex(paSpawn);
      assert.ok(at >= 0, `${route}: the helper`);
      assert.deepEqual(L.slice(at + 1).filter((e) => ['send', 'stdout', 'spawn'].includes(e.ev)), [], `${route}: after the cut`);
      assert.deepEqual(pacSpawns(p.runs[route]), [], route);
      if (name === 'cancel-foreign') assert.deepEqual(p.foreign[route].after, p.foreign[route].files, `${route}: the foreign workspace`);
    }
    assert.deepEqual(p.pids.engine.alive, [], 'the engine left a helper running');
    // Today's helper outlives the cut (no handler ends it); the harness ends it once counted. A baseline leak the engine does not have.
    t.diagnostic(`${name}: today's helper alive after the cut: ${p.pids.today.alive.length}`);
    assert.equal(res.durable.length, 1);
    const [[left], [right]] = [res.durable[0].removed, res.durable[0].added];
    assert.equal(left.ev, 'temp-left');
    assert.equal(right.ev, 'temp-left');
    const foreignEntries = name === 'cancel-foreign' ? right.entries.filter((e) => e === '<private-temp>' || e.startsWith('<private-temp>/foreign-')) : [];
    if (name === 'cancel-foreign') {
      assert.equal(foreignEntries.length, 4, JSON.stringify(foreignEntries));
      assert.deepEqual(foreignEntries.map((e) => e.replace(/foreign-\d+-seeded/, 'F')), ['<private-temp>', '<private-temp>/F', '<private-temp>/F/.owner.json', '<private-temp>/F/maker.txt']);
    }
    // Where the signal is raised again no `exit` event runs, so the workspaces are not removed at the cut (lib/temp-workspace.js, THE END OF A
    // RUN: a POSIX signal is not covered), as today's are not. The engine then leaves what today leaves, and its own
    // `sdk-first-` workspace, which holds its owner record and nothing else; the next run sweeps both.
    if (!RAISED) assert.deepEqual(right.entries, foreignEntries);
    else assert.deepEqual([...right.entries].sort(), [...left.entries, SDK, `${SDK}/.owner.json`].sort(), 'the engine left more than today and its own owner record');
    const own = left.entries.filter((e) => !foreignEntries.includes(e));
    assert.deepEqual(own.filter((e) => e !== '<private-temp>' && e !== BASE && !e.startsWith(`${BASE}/`)), [], 'today left more than its own base');
    assert.ok(own.includes(BASE));
    const names = own.filter((e) => e.startsWith(`${BASE}/`) && !e.slice(BASE.length + 1).includes('/')).map((e) => e.slice(BASE.length + 1)).filter((n) => n !== '.owner.json');
    const marks = onlyOn(res, 'marks', 'engine', [107, 107]);
    assert.deepEqual(marks.slice(0, 4).map(shape), SDK_SETUP);
    if (!RAISED) {
      let at = removal(marks, 4, childrenOf(BASE, names));
      at = removal(marks, at, childrenOf(SDK, []));
      assert.deepEqual(marks.slice(at).map(shape), [{ op: 'rmdirSync', path: '<private-temp>', ...(name === 'cancel-foreign' ? { failed: 'ENOTEMPTY' } : {}) }]);
    } else assert.equal(marks.length, SDK_SETUP.length, 'the engine removed something at the cut');
    if (name !== 'cancel') continue;
    // The next run on the same folders, nothing cut: each releases the dead run's lock; today also sweeps its base, the very children the
    // engine removed at the cut (on Windows; elsewhere the engine's next run sweeps its base and its `sdk-first-` workspace, see above).
    // Today's next run also leaves an empty `<home>/AppData/Roaming` that no file call of the child makes (Windows).
    const next = compare(p.restarts.today, p.restarts.engine);
    const after = residual(next.r);
    assert.deepEqual(next.r.over, []);
    for (const route of ['today', 'engine']) assert.deepEqual(p.restarts[route].exit, { status: 1, signal: null }, route);
    assert.deepEqual(Object.keys(after).filter((ch) => ch !== 'durable').sort(), ['marks', 'output']);
    assert.equal(after.output.length, 1);
    const { removed: said, added: says } = after.output[0];
    const pidless = (e) => e.text.replace(/pid \d+/g, 'pid <n>');
    assert.equal(says.length, RAISED ? 2 : 1);
    assert.equal(said.length, 2);
    assert.match(says[0].text, /released the build lock/);
    assert.equal(pidless(said[0]), pidless(says[0]));
    assert.match(said[1].text, /^⚠ removed 1 temporary workspace left in <private-temp> by a run that is no longer running — it held page source and the environment's address: model-app-(\d+)-\w{6} \(pid \1\)\n$/);
    if (RAISED) assert.match(says[1].text, /^⚠ removed 2 temporary workspaces left in <private-temp> by runs that are no longer running — they held page source and the environment's address: model-app-(\d+)-\w{6} \(pid \1\), sdk-first-\1-\w{6} \(pid \1\)\n$/);
    // A dead run's workspace swept: its children, its owner file renamed aside, the folder, and the renamed file. Returns what follows it.
    const sweep = (marks, children, folder) => {
      const first = marks[0];
      const dead = (first.op === 'renameSync' ? first.from : first.path).replace(/\/[^/]*$/, '');
      assert.match(dead, folder);
      assert.deepEqual(marks.slice(0, children.length).map(shape), children.map((n) => ({ op: 'rmSync', path: `${dead}/${n}`, recursive: true })));
      const [renamed, ...rest] = marks.slice(children.length, children.length + 3).map(shape);
      assert.deepEqual(renamed, { op: 'renameSync', path: renamed.path, from: `${dead}/.owner.json` });
      assert.deepEqual(rest, [{ op: 'rmdirSync', path: dead }, { op: 'rmSync', path: renamed.path, recursive: false }]);
      return marks.slice(children.length + 3);
    };
    const MODEL_APP = /^<private-temp>\/model-app-\d+-\w{6}$/;
    assert.equal(after.marks.length, 1);
    const { removed: swept, added: engineSwept } = after.marks[0];
    if (!RAISED) {
      assert.deepEqual(engineSwept.map(shape), [{ op: 'mkdirSync', path: '<private-temp>' }]);
      assert.deepEqual(engineSwept[0].created, false);
      assert.deepEqual(shape(swept[0]), { op: 'mkdirSync', path: '<private-temp>', failed: 'EEXIST' });
      assert.deepEqual(sweep(swept.slice(1), names, MODEL_APP), []);
    } else {
      assert.deepEqual(sweep(swept, names, MODEL_APP), []);
      assert.deepEqual(sweep(sweep(engineSwept, names, MODEL_APP), [], /^<private-temp>\/sdk-first-\d+-\w{6}$/), []);
    }
    if (after.durable) {
      assert.equal(after.durable.length, 1);
      const [[was], [is]] = [after.durable[0].removed, after.durable[0].added];
      assert.ok(is.entries.every((e) => was.entries.includes(e)));
      assert.deepEqual(was.entries.filter((e) => !is.entries.includes(e)), ['<home>/AppData', '<home>/AppData/Roaming']);
    }
  }

  // The combined probe: no Power Apps credential AND the org lookup failing through the whole retry window, with a pac that lists the
  // reference's connection and no failing write. Both routes take pac's fallback and complete alike. Today's preflight finds no credential
  // before the org is read, so it never looks the org up; the engine looks it up (six failed attempts, five waits — the failed-org probe's
  // own draws, so each wait is that probe's to the millisecond), then asks once whether a credential exists, and the absence becomes
  // today's token refusal. From there the routes are the same: one helper and one pac call each, no compat send, the binding verified
  // (the connection's id and connector), exit 0 with the same summary, the same writes in the same order and the same files.   Of today's 64
    // sends none is lost; the engine's only other sends are the six failed lookups (70). The engine's private workspace for the lookup is
  // set up and removed. A healthy next run on the same folders is the same on both routes, and writes only what a first build writes.
  {
    const p = await probe('token-and-org', { restart: true, supply: draws(failed.runs.today) });
    const stderr = (run) => events(run).filter((e) => e.ev === 'stderr').map((e) => e.text).join('');
    const res = residual(p.r);
    assert.deepEqual(p.r.over, ['alias-apostrophe-encoding']);
    assert.deepEqual(Object.keys(res).sort(), ['marks', 'offers', 'waits', 'wire']);
    const wire = onlyOn(res, 'wire', 'engine', [16, 16]);
    const failedWire = failed.c.lists.wire[1].map((x) => JSON.parse(x)).filter((w) => /RetrieveCurrentOrganization/.test(w.target));
    assert.equal(wire.length, 6);
    wire.forEach((w, i) => {
      isLookup(w, i + 1, 500, i === 0 ? RAW : ENCODED);
      assert.deepEqual({ ...w, target: RAW }, { ...failedWire[i], target: RAW }, `attempt ${i + 1}`);
    });
    const offers = onlyOn(res, 'offers', 'engine', [14, 14]);
    assert.equal(offers.length, 1);
    assert.deepEqual({ ...offers[0], settled: JSON.parse(offers[0].settled.value.text).status }, { call: 'get', url: RAW.slice('GET '.length), headers: [], body: null, sent: true, settled: 500 });
    assert.deepEqual(onlyOn(res, 'marks', 'engine', [107, 107]).map(shape), [...SDK_SETUP, { op: 'rmSync', path: SDK, recursive: true }]);
    assert.deepEqual(onlyOn(res, 'waits', 'engine', [0, 0]), failed.c.lists.waits[1].map((x) => JSON.parse(x)));
    assert.equal(sleeps(failed.c.lists.waits[1]).length, 5);
    // Compared with the Content-Length header set aside (the content-length entry: the engine states it, today's transport may not); the
    // residual above already holds every other byte of each send to today's.
    const noLength = (w) => ({ ...w, headers: w.headers.filter(([k]) => k !== 'Content-Length') });
    const [todayWire, engineWire] = p.c.lists.wire.map((list) => list.map((x) => noLength(JSON.parse(x))));
    assert.deepEqual([todayWire.length, engineWire.length], [64, 70]);
    assert.deepEqual(engineWire.filter((w) => !/RetrieveCurrentOrganization/.test(w.target)), todayWire, 'today\'s sends, every one, in order');
    for (const route of ['today', 'engine']) {
      const L = events(p.runs[route]);
      assert.deepEqual(p.runs[route].exit, { status: 0, signal: null }, route);
      assert.deepEqual([pacSpawns(p.runs[route]), p.runs[route].pac], [[PAC_ARGS], [PAC_ARGS]], `${route}: one pac call`);
      assert.equal(L.filter(paSpawn).length, 1, `${route}: one helper`);
      assert.equal(L.filter(isLookupSend).length, route === 'today' ? 0 : 6, route);
      assert.ok(!L.some(compatSend), `${route}: a BAP or Power Apps runtime send`);
      assert.match(stderr(p.runs[route]), /\[3\/6\] ✓ configuration\n[\s\S]*✓ build complete — 5 created, 1 skipped, 0 failed \(6 steps\)\n$/, route);
      // The binding verified: the reference is created with the listed connection's id, on its connector.
      const bound = p.c.lists.wire[route === 'today' ? 0 : 1].map((x) => JSON.parse(x)).filter((w) => JSON.stringify(w.body ?? '').includes(CONNECTION));
      assert.equal(bound.length, 1, route);
      assert.match(bound[0].target, /^POST .*\/connectionreferences$/);
      assert.ok(JSON.stringify(bound[0].body).includes(CONNECTOR.split('/').pop()), `${route}: the connector`);
    }
    const E = events(p.runs.engine);
    const engineOrder = [
      lastAt(E, isLookupSend),
      at(E, paSpawn),
      at(E, (e) => e.ev === 'mark' && e.op === 'rmSync' && e.path === SDK),
      at(E, (e) => e.ev === 'spawn' && e.name === 'pac'),
    ];
    assert.deepEqual([...engineOrder].sort((x, y) => x - y), engineOrder, `engine: the lookups, the check, the workspace's removal, pac ${JSON.stringify(engineOrder)}`);
    const T = events(p.runs.today);
    assert.ok(at(T, paSpawn) < at(T, (e) => e.ev === 'spawn' && e.name === 'pac'));
    // The next run: nothing left over on either route, and its writes are the first run's writes (the fake org starts empty again).
    const next = compare(p.restarts.today, p.restarts.engine);
    assert.deepEqual(next.r.over, []);
    assert.deepEqual(residual(next.r), {});
    const writes = (list) => list.map((x) => JSON.parse(x)).filter((w) => w.method !== 'GET').map((w) => [w.target, w.body]);
    for (const route of ['today', 'engine']) {
      const i = route === 'today' ? 0 : 1;
      assert.deepEqual(p.restarts[route].exit, { status: 0, signal: null }, `${route}: the next run`);
      assert.deepEqual(p.restarts[route].pac, [], route);
      assert.match(stderr(p.restarts[route]), /✓ build complete — 5 created, 1 skipped, 0 failed \(6 steps\)\n$/, route);
      assert.deepEqual(writes(next.c.lists.wire[i]), writes(p.c.lists.wire[i]), `${route}: the next run's writes`);
    }
  }

  // An interrupt while the engine asks whether a credential exists (the combined probe's set-up, cut once the Power Apps helper has
  // started): on the engine that is after its six failed lookups; today it is its preflight's helper, before any lookup. Both end as a
  // cancellation; the absence the helper would have answered never becomes a refusal, so pac never starts, and nothing is sent, printed or
  // started after the helper. The engine ends the helper's tree.
  {
    const p = await probe('cancel-diagnostic', { supply: draws(failed.runs.today) });
    const stderr = (run) => events(run).filter((e) => e.ev === 'stderr').map((e) => e.text).join('');
    assert.equal(stderr(p.runs.today), stderr(p.runs.engine));
    for (const route of ['today', 'engine']) {
      const L = events(p.runs[route]);
      assert.deepEqual(p.runs[route].exit, CUT, route);
      const helper = at(L, paSpawn);
      assert.ok(helper >= 0, `${route}: the helper`);
      assert.equal(L.filter(paSpawn).length, 1, route);
      assert.equal(L.filter(isLookupSend).length, route === 'today' ? 0 : 6, route);
      if (route === 'engine') assert.ok(helper > lastAt(L, isLookupSend), 'engine: the cut is in the check, after the last lookup');
      assert.deepEqual(L.slice(helper + 1).filter((e) => ['send', 'stdout', 'spawn'].includes(e.ev)), [], `${route}: after the cut`);
      assert.deepEqual([pacSpawns(p.runs[route]), p.runs[route].pac], [[], []], `${route}: pac`);
      assert.ok(!L.some(compatSend), route);
      assert.doesNotMatch(stderr(p.runs[route]), /\bconfiguration\b|TOKEN|\bpac\b/i, route);
    }
    assert.deepEqual(p.pids.engine.alive, [], 'the engine left a helper running');
  }
});

// Every epoch hold the allow-list names, recorded on the engine route: one lock cycle around its own attempt's synchronous port entry, let go
// before that attempt is sent, as many as the entry's bound; and today's plain lock cycles, plus the reclaimed activation's checked read.
test('on the default route every epoch hold encloses its own attempt\'s port entry, once per allowed hand-off, and today\'s plain lock cycles stay as they are', { skip, timeout: 900000 }, async (t) => {
  const { epochHolds } = require('./helpers/route-parity.js');
  const ALLOWED = require('./fixtures/route-parity/allow-list.js');
  const entry = ALLOWED.find((e) => e.id === 'epoch-hold-lock-cycle');
  // A reclaimed activation's checked read is the one plain cycle the engine adds, and only where that entry names it.
  const checked = ALLOWED.find((e) => e.id === 'reclaim-checked-read');
  const work = liveDir(t, 'parity-epoch');
  for (const [scenario, bound] of Object.entries(entry.bound)) {
    if (t.signal.aborted) return;
    const operation = ['build', 'data', 'verify'].find((op) => fs.existsSync(path.join(ORACLE, op, `${scenario}.jsonl`)));
    const run = await recordScenario({ operation, scenario, route: 'engine', work: path.join(work, scenario), evidence: true });
    const engine = epochHolds(run.text, run.evidence, { lock: entry.match.lock });
    const today = epochHolds(readFixture(path.join(ORACLE, operation, `${scenario}.jsonl`)), [], { lock: entry.match.lock });
    assert.deepEqual([engine.problems, today.problems], [[], []], scenario);
    assert.equal(engine.holds.length, bound, `${scenario}: the holds`);
    assert.ok(engine.holds.every((h) => h.send !== null && h.release < h.send), `${scenario}: a hold whose attempt was not sent after its release`);
    assert.deepEqual([engine.plain, today.holds.length], [today.plain + (checked.bound[scenario] || 0), 0], `${scenario}: the plain lock cycles`);
  }
});
