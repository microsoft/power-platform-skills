'use strict'; // @test area=build layer=root kind=behaviour
// The build root's SDK bases and attempt leases. The two bases (the solution one and the header-less provision one) are made once,
// when the first lease is asked for (the engine command's root makes them as it is made, before any lease), over the root's one
// Dataverse session, and released once, when the root ends. Each lease
// derives its own SDKs from them through the owner's `derive`, which hands the SDK's own transport to the run's `bind` unchanged
// (the form of that derive is pinned over the source by build-bind-reach.test.js). Each lease asks each of the six family makers once
// for its port, checks them, and seals them with the command's sealer; a port that cannot be checked is refused before anything is
// sealed or sent, so no family of writes is reachable through a part nobody composed.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { composeBuildHost, COMMAND_CONSTRUCTION } = require('../../../../../../plugins/model-apps/scripts/host/build-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { workspaceParent } = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
const { witness, RESULTS, FAMILIES, failure, reads, reachable } = require('../helpers/build-root-witness.js');

test('each lease\'s SDKs are derived from the bases over that lease\'s own view: each base hands one transport wrap per lease, and each read goes out once, through the run', async () => {
  const wraps = { sdk: 0, provisionSdk: 0 };
  const spied = (base, name) => ({ withTransport: (wrap) => { wraps[name] += 1; return base.withTransport(wrap); } });
  const bases = async (input, client) => {
    const made = await makeBuildBases(input, client);
    return Object.freeze({ sdk: spied(made.sdk, 'sdk'), provisionSdk: spied(made.provisionSdk, 'provisionSdk'), release: made.release });
  };
  const w = await witness({ bases });
  try {
    const seen = [];
    for (const kind of ['pre', 'attempt']) {
      await w.built.withAttempt(kind, async (lease) => {
        seen.push(lease);
        await lease.provisionSdk.queryRecords('solution', { select: ['solutionid'], top: 1 });
      });
    }
    assert.deepEqual(wraps, { sdk: 2, provisionSdk: 2 }, 'one derive of each base per lease view, none for the root\'s own view');
    assert.notEqual(seen[0].provisionSdk, seen[1].provisionSdk);
    assert.equal(reads(w.server), 2, 'each read was sent once, through the view it was derived over');
  } finally { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); }
});

test('each lease asks each family maker once, over a frozen input of its own (the configuration maker\'s holds its write scope and four lazy entrances to the lease\'s terminal port), and seals the six ports once; the lease carries the sealed token as it is', async () => {
  const w = await witness();
  try {
    const leases = [];
    for (const kind of ['pre', 'attempt']) {
      await w.built.withAttempt(kind, async (lease) => {
        leases.push(lease);
        const { ref } = w.counts.sealed[w.counts.sealed.length - 1];
        assert.equal(ref.state(), 'ready', 'the sealed lease reads ready while its work runs');
        assert.equal(lease.ops, w.counts.sealed[w.counts.sealed.length - 1].sealed, 'the sealed token, unwrapped');
        await lease.provisionSdk.queryRecords('solution', { select: ['solutionid'], top: 1 });
      });
    }
    for (const f of FAMILIES) assert.equal(w.counts.makers[f], 2, `the ${f} maker once per lease`);
    assert.equal(w.counts.seal, 2, 'sealed once per lease');
    w.counts.inputs.configuration.forEach((view, i) => {
      assert.ok(Object.isFrozen(view));
      assert.deepEqual(Reflect.ownKeys(view), ['runC', 'claimValue', 'valueWrite', 'creates', 'edits']);
      const holds = { managed: ['runSet', 'runCreate'], workflow: ['runEffect', 'bindLatchedWorkflow'], publication: ['producer'], theme: ['openNamed'], plain: ['facet'] };
      for (const f of FAMILIES.filter((n) => n !== 'configuration')) assert.deepEqual(Reflect.ownKeys(w.counts.inputs[f][i]), holds[f], `the ${f} maker's input holds what the root built for it`);
      for (const name of ['creates', 'edits']) assert.ok(Object.isFrozen(view[name]) && Reflect.ownKeys(view[name]).join() === 'run', `its ${name} entrance is frozen and holds run only`);
      const { ref } = w.counts.sealed[i];
      assert.equal(ref.kind, ['pre', 'attempt'][i]);
      assert.equal(ref.sdk, leases[i].sdk, 'the sealed SDK is the lease\'s');
      assert.equal(ref.provisionSdk, leases[i].provisionSdk);
      for (const f of FAMILIES) assert.equal(w.counts.sealed[i].ops[f], w.counts.answered[f][i], `the ${f} port its maker answered is the one sealed`);
    });
    assert.notEqual(leases[0].sdk, leases[1].sdk, 'each lease derives its own SDK');
    assert.notEqual(w.counts.inputs.configuration[0].claimValue, w.counts.inputs.configuration[1].claimValue, 'and gets its own entrances');
    assert.notEqual(w.counts.sealed[0].ref.state(), 'ready', 'a finished lease no longer reads ready');
    assert.equal((await failure(leases[0].provisionSdk.queryRecords('solution', { top: 1 }))).code, 'lease-finished', 'a retained SDK of a finished lease is refused');
    assert.equal(reads(w.server), 2, 'one read per lease');
  } finally { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); }
});

test('a throwing maker or sealer refuses that lease: its work is not run, and the root still ends once', async () => {
  const cases = [['a maker', { makers: { configuration: () => { throw new Error('not composed here'); } } }, 'not composed here'], ['the sealer', { sealThrows: true }, 'not sealed']];
  for (const [what, options, message] of cases) {
    const w = await witness(options);
    try {
      let ran = 0;
      const error = await failure(w.built.withAttempt('attempt', async () => { ran += 1; }));
      assert.equal(error && (what === 'a maker' ? error.cause.message : error.message), message, what);
      assert.equal(ran, 0, `${what}: the work was not run`);
      assert.equal(w.server.seen.length, 0, what);
      const first = w.built.settle({ r: { ok: true }, thrown: null });
      assert.equal(w.built.settle({ r: { ok: true }, thrown: null }), first, `${what}: one end`);
      assert.equal((await first).status, 'ok', what);
    } finally { await w.server.close(); }
  }
});

test('ports that are not exactly their family\'s frozen members are refused not-composed before anything is sealed or sent', async () => {
  let reads = 0;
  const accessor = () => {
    const port = { ...RESULTS.configuration() };
    delete port.run;
    Object.defineProperty(port, 'run', { enumerable: true, get() { reads += 1; return () => {}; } });
    return Object.freeze(port);
  };
  const spellings = [
    ['the theme port without its member', { theme: () => Object.freeze({}) }],
    ['the theme port undefined', { theme: () => undefined }],
    ['an extra raw member', { configuration: () => Object.freeze({ ...RESULTS.configuration(), raw: Object.freeze({}) }) }],
    ['a configuration member given by a getter', { configuration: accessor }],
    ['not frozen', { workflow: () => ({ ...RESULTS.workflow() }) }],
    ['publication not a function', { publication: () => Object.freeze({}) }],
  ];
  for (const [what, makers] of spellings) {
    const w = await witness({ makers });
    try {
      let ran = 0;
      const error = await failure(w.built.withAttempt('attempt', async () => { ran += 1; }));
      assert.equal(error && error.code, 'not-composed', what);
      assert.equal(ran, 0, what);
      assert.equal(w.counts.seal, 0, `${what}: nothing sealed`);
      assert.equal(w.server.seen.length, 0, `${what}: nothing sent`);
    } finally { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); }
  }
  assert.equal(reads, 0, 'the getter was never run');

  const same = RESULTS.theme();
  const w = await witness({ makers: { theme: () => same } });
  try {
    await w.built.withAttempt('pre', async () => {});
    let ran = 0;
    const error = await failure(w.built.withAttempt('attempt', async () => { ran += 1; }));
    assert.equal(error && error.code, 'not-composed', 'the same port for a second lease');
    assert.equal(ran, 0);
    assert.equal(w.counts.seal, 1, 'only the first lease was sealed');
    assert.equal(w.server.seen.length, 0);
  } finally { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); }
});

test('the bases are made when the first lease is asked for and released once, when the root ends, with the identity unknown as well', async () => {
  const parent = workspaceParent();
  // Only this process's throwaways (`model-app-<pid>-<random>`, host/temp-workspace.js): the folder is shared with other test files' processes.
  const listed = () => (fs.existsSync(parent) ? fs.readdirSync(parent).filter((n) => n.startsWith(`model-app-${process.pid}-`)) : []);
  const before = listed();
  const w = await witness({ whoAmI: { status: 403, data: {} } });
  try {
    assert.equal(w.built.bootstrap.identity, 'unknown');
    assert.deepEqual(listed(), before, 'nothing is made before the first lease');
    await w.built.withAttempt('pre', async (lease) => { await lease.provisionSdk.queryRecords('solution', { top: 1 }); });
    const made = listed().filter((n) => !before.includes(n));
    assert.equal(made.length, 1, 'one throwaway workspace for the solution base');
    assert.ok(fs.readdirSync(w.workspaceDir).length > 0, 'the provision base\'s workspace was prepared in the app folder');
    await w.built.withAttempt('attempt', async (lease) => { await lease.sdk.queryRecords('solution', { top: 1 }); });
    assert.deepEqual(listed().filter((n) => !before.includes(n)), made, 'the second lease reuses the bases');
    assert.equal((await w.built.settle({ r: { ok: true }, thrown: null })).status, 'ok');
    assert.deepEqual(listed().filter((n) => !before.includes(n)), [], 'released when the root ended');
    assert.ok(fs.existsSync(w.workspaceDir), 'the app folder is the maker\'s and is kept');
  } finally { await w.server.close(); }
});

test('a lease asked for once the root has begun to end is refused before any base is made, so no base outlives the root', async () => {
  let made = 0;
  const w = await witness({ bases: (input, client) => { made += 1; return makeBuildBases(input, client); } });
  try {
    const ending = w.built.settle({ r: { ok: true }, thrown: null });
    const error = await failure(w.built.withAttempt('post', async () => {}));
    assert.equal(error && error.code, 'WRITE_ROOT_CLOSED');
    assert.equal(made, 0, 'no base was made');
    assert.equal((await ending).status, 'ok');
    assert.equal(w.server.seen.length, 0);
  } finally { await w.server.close(); }
});

// The witness's composition made in the construction the engine command's host hands the root (host/engine-build-host.js).
const commandFactory = (parts) => composeBuildHost(parts, ['readers', 'connections'], COMMAND_CONSTRUCTION);
// The Node bases over the root's session, each made pair and its session noted.
function heardBases() {
  const heard = { made: [], clients: [], failed: [] };
  const bases = async (input, client) => {
    heard.clients.push(client);
    try {
      const pair = await makeBuildBases(input, client);
      heard.made.push(pair);
      return pair;
    } catch (error) { heard.failed.push(error); throw error; }
  };
  return { heard, bases };
}
// This process's own throwaways in the plugin's shared temp folder (`model-app-<pid>-<random>`), never another test process's. The folder is
// host/temp-workspace.js workspaceParent's: on Linux and macOS its name ends in the user id.
const throwawaysIn = () => { const parent = workspaceParent(); return fs.existsSync(parent) ? fs.readdirSync(parent).filter((n) => n.startsWith(`model-app-${process.pid}-`)) : []; };

test('a root the engine command constructs prepares its two bases once, at make, over its own session and before any lease, hands the command neither, and every lease reuses that pair until the root ends', async () => {
  const before = throwawaysIn();
  const { heard, bases } = heardBases();
  const w = await witness({ factory: commandFactory, bases });
  try {
    assert.equal(w.error, null);
    assert.equal(heard.made.length, 1, 'the bases are prepared when the root is made');
    const made = throwawaysIn().filter((n) => !before.includes(n));
    assert.equal(made.length, 1, 'the solution base\'s throwaway is made with them');
    assert.ok(fs.readdirSync(w.workspaceDir).length > 0, 'the provision base\'s workspace is initialized in the app folder');
    assert.deepEqual(w.counts.order, [], 'no family maker is asked');
    assert.equal(w.counts.seal, 0, 'nothing is sealed');
    assert.equal(w.server.seen.length, 0, 'nothing is sent to prepare them');
    const handed = reachable(w.built);
    for (const own of [heard.made[0], heard.made[0].sdk, heard.made[0].provisionSdk, heard.clients[0]]) assert.ok(!handed.has(own), 'neither base nor the session is handed to the command');
    for (const kind of ['pre', 'attempt', 'attempt']) await w.built.withAttempt(kind, async (lease) => { await lease.provisionSdk.queryRecords('solution', { top: 1 }); });
    assert.equal(heard.made.length, 1, 'every lease reuses the pair');
    assert.deepEqual(throwawaysIn().filter((n) => !before.includes(n)), made);
    assert.equal((await w.built.settle({ r: { ok: true }, thrown: null })).status, 'ok');
    assert.deepEqual(throwawaysIn().filter((n) => !before.includes(n)), [], 'released when the root ended');
    assert.ok(fs.existsSync(w.workspaceDir), 'the app folder is the maker\'s and is kept');
  } finally { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); }
});

test('a command-constructed root whose bases cannot be made is refused at make with their own error, its root ended and nothing kept; a refused sign-in makes no base at all', async () => {
  const before = throwawaysIn();
  const workspaceDir = makeTempDir('ma-build-root-bound-');
  fs.writeFileSync(path.join(workspaceDir, 'manifest.json'), 'not json');
  const { heard, bases } = heardBases();
  // The write root's storage, retired by the root's end and by nothing else (engine/gates/write-root.js `end`).
  const ended = [];
  const w = await witness({ factory: commandFactory, bases, workspaceDir, writeRootExtra: { storage: { release: () => { ended.push('retired'); } } } });
  try {
    assert.ok(w.error, 'the make is refused');
    assert.equal(w.error, heard.failed[0], 'with the bases\' own error');
    assert.equal(w.built, undefined);
    assert.equal(heard.clients.length, 1, 'the bases were asked for once');
    assert.equal(heard.made.length, 0);
    assert.equal(fs.readFileSync(path.join(workspaceDir, 'manifest.json'), 'utf8'), 'not json', 'the maker\'s workspace is as it was');
    assert.deepEqual(throwawaysIn().filter((n) => !before.includes(n)), [], 'the throwaway made for them is removed');
    assert.deepEqual(ended, ['retired'], 'the root was ended once');
    assert.equal(w.server.seen.length, 0, 'nothing was sent');
  } finally { if (w.built) await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); }
  const refused = heardBases();
  const r = await witness({ factory: commandFactory, bases: refused.bases, whoAmI: { status: 401, data: {} } });
  try {
    assert.equal(r.error && r.error.code, 'bootstrap-failed');
    assert.deepEqual(refused.heard.clients, [], 'no base is asked for');
    assert.deepEqual(fs.readdirSync(r.workspaceDir), [], 'the app folder\'s workspace is untouched');
    assert.deepEqual(throwawaysIn().filter((n) => !before.includes(n)), []);
  } finally { if (r.built) await r.built.settle({ r: { ok: true }, thrown: null }); await r.server.close(); }
});

test('the root is constructed for the engine command only by the host\'s own mode: any other value beside the parts is refused as not composed', async () => {
  for (const mode of [Symbol('command construction'), 'command', true]) {
    const made = await witness({ factory: (parts) => composeBuildHost(parts, ['readers', 'connections'], mode) }).then((w) => w, (e) => e);
    if (made && made.server) { if (made.built) await made.built.settle({ r: { ok: true }, thrown: null }); await made.server.close(); }
    assert.equal(made && made.code, 'not-composed', String(mode));
  }
});
