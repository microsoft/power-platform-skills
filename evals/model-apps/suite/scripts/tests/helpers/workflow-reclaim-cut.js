'use strict';

// The two routes' builds of one declared business rule or process flow over the workflow wire (`engineBuild`, `todayBuild`), and
// the hard cut of an engine reclaim: a refused activation's rerun run in a child process that is killed outright (SIGKILL — no
// `finally`, no cleanup, no remedy) at one point of its reclaim, then reopened over the very files and environment it left.
//
// `cutThenReopen(as, cut)` runs the first build in this process with its activation refused 412 (the Draft left unsent), then the
// rerun in a child over the same binding store, maker workspace and environment, killed at `cut`:
//   fetch         while the reclaim's extra deciding body fetch is on the wire (its private reader's first request, unanswered)
//   staged        as soon as the reclaim's replan has staged its create plan (`createArtifact` returned), before anything else
//   claim-before  just before the reclaim's claim (`markSending`), and claim-after just after it
//   proved        after the claim's proof, before the activation's effect is marked and handed off
//   sent          after the activation reached the service and was carried out, before its answer is read
// The environment is the wire's rows, written to disk after every request the child serves (and every request is logged before
// it is served), so a kill leaves the organization as the service would hold it. `reopen(route)` then runs a build on either
// route over a copy of what the kill left. This file is also the child: `node workflow-reclaim-cut.js <job.json>`.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { witness, TERMINAL } = require('./build-root-witness.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { makers: { workflow } } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { createWorkflowWire, ORIGIN } = require('./workflow-wire.js');
const { wireAnswer, writes, end } = require('./workflow-port-settle.js');
const { sdkOver } = require('./managed-wire.js');
const { D_KIT } = require('./gate-pairs-dispatch.js');
const { makeTempDir } = require('./temp-dirs.js');
const { untilPidGone } = require('./pid-gone.js');
const { configuration, leaseCreates } = require('./plain-configuration-lease.js');
const { DECLARED_FEATURES } = require('../../../../../../plugins/model-apps/engine/contract/declared-features.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAttemptSendObserver, runManagedFeature } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createDeferredWorkflowGate } = require('../../../../../../plugins/model-apps/scripts/host/deferred-workflow-gate.js');
const { runSdkBuild, openBuildBindingGroups, createEngineEntry } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const rules = require('../../../../../../plugins/model-apps/scripts/host/rule-settlement.js');
const flows = require('../../../../../../plugins/model-apps/scripts/host/bpf-settlement.js');
const RULE = {
  entity: 'new_ticket', name: 'Hide notes when closed', reconcile: 'declared',
  conditions: [{ key: 'closed', field: 'new_status', operator: 'Equals', value: '100000001', dataType: 'Picklist' }],
  actions: [{ key: 'hide-notes', type: 'SetVisibility', field: 'new_notes', visible: false }],
};
const FLOW = {
  name: 'Ticket process', entity: 'new_ticket', reconcile: 'declared',
  stages: [{ key: 'triage', name: 'Triage', steps: [{ key: 'owner', name: 'Owner', field: 'new_owner', required: true }] }],
};
const AS = {
  rule: { feature: 'rules', phase: 'business-rules', family: 'rule', key: rules.ruleKey(RULE), extra: { businessRules: [RULE] }, create: /^POST \/workflows\(0{8}-0{4}-0{4}-0{4}-0{12}\)\/Microsoft\.Dynamics\.CRM\.CreateProcessWithWfomJson$/ },
  bpf: { feature: 'bpf', phase: 'business-process-flows', family: 'bpf', key: flows.bpfKey(FLOW), extra: { businessProcessFlows: [FLOW] }, create: /^POST \/workflows$/ },
};
const SPEC = {
  solution: { uniqueName: 'BR', displayName: 'BR', publisherPrefix: 'new' },
  app: { name: 'BR App', uniqueName: 'new_brapp', description: '' },
  minimumPluginVersion: '2.21.0',
  entities: [{
    schemaName: 'new_ticket', displayName: 'Ticket', pluralName: 'Tickets',
    primaryAttribute: { schemaName: 'new_subject', displayName: 'Subject' },
    columns: [
      { schemaName: 'new_status', displayName: 'Status', type: 'Choice', options: ['New', 'Closed'] },
      { schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' },
      { schemaName: 'new_owner', displayName: 'Owner', type: 'Text' },
    ],
  }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
};
const NO_PAGES = Object.freeze({ dispose: async () => ({}) });

async function declared(as, fn) {
  const features = as.features || [as.feature];
  const was = features.map((f) => DECLARED_FEATURES[f]);
  for (const f of features) DECLARED_FEATURES[f] = true;
  try { return await fn(); } finally { features.forEach((f, i) => { DECLARED_FEATURES[f] = was[i]; }); }
}

// The root's terminal part running the real runManagedFeature, as the lease's bound runners call it, with what the attempt does on
// the latched store (its mark and its durable commit), on the owner half the runner hands it (window, close, commit, end) and in the
// feature's `apply` pushed to `trace`.
const tracedTerminal = (trace, at) => Object.freeze({
  ...TERMINAL,
  // The lifecycle's private reclaim of a refused activation (its second argument) is passed on as it was given.
  runManagedFeature: (args, ...lifecycle) => {
    const owner = args.dispatchOwner;
    const real = new WeakMap();
    const dispatchOwner = Object.freeze({
      window(...a) {
        trace.push('window');
        const handle = owner.window(...a);
        const mine = Object.freeze({ close() { trace.push('close'); handle.close(); } });
        real.set(mine, handle);
        return mine;
      },
      commit(h, fn) { trace.push('commit'); return owner.commit(real.get(h), fn); },
      endCommitted(h) { trace.push('end'); return owner.endCommitted(real.get(h)); },
    });
    // The latched store is frozen, so the trace reads through an empty object that inherits from it.
    const latched = args.store;
    const store = new Proxy(Object.create(latched), { get: (_t, key) => {
      const v = Reflect.get(latched, key);
      if (typeof v !== 'function') return v;
      if (key === 'markSending') return (...a) => { trace.push(key); at('markSending'); const out = v.apply(latched, a); at('marked'); return out; };
      return key === 'commitGroup' ? (...a) => { trace.push(key); return v.apply(latched, a); } : v.bind(latched);
    } });
    const apply = async (...a) => { trace.push(`apply ${args.family}`); return args.apply(...a); };
    return runManagedFeature({ ...args, store, dispatchOwner, apply }, ...lifecycle);
  },
});

// Every message of a stop and its causes, with their codes.
const chain = (err) => { const out = []; for (let e = err, n = 0; e && n < 10; e = e.cause, n += 1) out.push(`${e.code || ''} ${e.message || ''}`); return out.join(' | '); };

// The witness's bases over a maker workspace kept across runs: each engine run's loopback Dataverse listens on a port of its own, so
// the environment the workspace's manifest names is re-pointed at this run's origin (the same environment), and nothing else.
const rebound = (input, client) => {
  repoint(input.workspaceDir, input.env);
  return makeBuildBases(input, client);
};
// The environment a maker workspace's manifest names, re-pointed at `env`: from an engine run's loopback origin or today's route's.
function repoint(dir, env) {
  const manifest = path.join(dir, 'manifest.json');
  if (fs.existsSync(manifest)) fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8').replace(/http:\/\/127\.0\.0\.1:\d+|https:\/\/contoso\.crm\.dynamics\.com/g, env));
}
// The engine entry over a build lease, the root's own workflow port behind `portOf` (which answers the ops' members), the
// options' extra members (`caller`) beside them. `at(point)` is called at the points a hard cut can kill the run at (see `CUTS`). Every member called on the lease's SDK is noted, and so is each child member sent through.
// `spec` is what the build declares (the kind's declaration by default), `seed` writes the store before the run, `latch: false`
// leaves the owner's store unlatched, and `bound` answers what the seal carries from the root's own carrier (its runners). `kind` is
// the lease's, `rootOf` is handed the build's root (its `cancel`), and `after` runs in the lease once the build has returned. `entry`
// makes the engine entry pair (the Node composition's by default; a test hands one over another composition's defaults).
async function engineBuild(as, { portOf = (port) => ({ workflow: port }), caller = () => ({}), spec = { ...SPEC, ...as.extra }, seed = () => {}, latch = true, bound = (real) => real, wire = createWorkflowWire(), dir: kept = null, readers = engineBuildParts(ORIGIN).readers, sdkDir = null, at = () => {}, kind = 'attempt', rootOf = () => {}, after = async () => {}, entry = createEngineEntry } = {}) {
  const trace = [];
  const barrier = createPublicationBarrier();
  const w = await witness({ makers: { workflow }, workflow: 'deferred', terminal: tracedTerminal(trace, at), serverAnswer: wireAnswer(wire), writeRootExtra: { barrier, dispatch: D_KIT }, ...(readers ? { readers } : {}), ...(sdkDir ? { workspaceDir: sdkDir, bases: rebound } : {}) });
  try {
    rootOf(w.built);
    return await w.built.withAttempt(kind, async (lease) => {
      const dir = kept || makeTempDir('wf-engine-build-');
      const groups = openBuildBindingGroups(SPEC, { apply: true, env: ORIGIN, workspaceDir: dir, appDir: dir, barrier });
      seed(groups.store);
      if (latch) w.built.latchBindingGroups(groups);
      const root = w.counts.sealed.at(-1).ops.workflow;
      const carried = w.counts.sealed.at(-1).ref.bound;
      const used = { sent: [], binds: [], effects: [], keyed: [] };
      const noted = (name, send) => (...a) => { used.sent.push(name); return send(...a); };
      const childOf = (child) => Object.freeze({
        provision: Object.freeze({ pushPrepared: noted('provision.pushPrepared', child.provision.pushPrepared) }),
        raw: Object.freeze({ patchIfMatch: noted('raw.patchIfMatch', child.raw.patchIfMatch) }),
      });
      const port = Object.freeze({
        effect: (record, work) => { used.effects.push('port'); return root.effect(record, (child) => work(childOf(child))); },
        bindStore: (...given) => { used.binds.push(given.length); return root.bindStore(...given); },
      });
      const read = [];
      const noting = (sdk) => new Proxy(sdk, { get: (t, key) => {
        const v = Reflect.get(t, key);
        if (typeof v !== 'function') return v;
        // Noted when it is CALLED, not when it is looked up: on a typed bundle the build's final-outcome veto (engine/managed/final-outcome-veto.js)
        // looks up each push member to wrap it, which sends nothing.
        if (key === 'createArtifact') return async (...a) => { read.push(String(key)); const made = await v.apply(t, a); at('createArtifact'); return made; };
        return (...a) => { read.push(String(key)); return v.apply(t, a); };
      } });
      const pair = entry();
      // On the lease's runner an apply sends through the keyed facet it is handed (its effect is the lease's workflow entrance), so the
      // child is observed there too; every member of its keyed store an apply calls is noted in `used.keyed`, and which entrance
      // each effect went through (the facet's or the port the settlement was made with) in `used.effects`.
      const viaKeyed = (keyed) => keyed && Object.freeze({
        store: Object.freeze(Object.fromEntries(Object.keys(keyed.store).map((m) => [m, (...a) => { used.keyed.push(m); return keyed.store[m](...a); }]))),
        effect: (record, work) => { used.effects.push('keyed'); at('effect'); return keyed.effect(record, (child) => work(childOf(child))); },
      });
      const observed = carried && Object.freeze({ ...carried, runners: (base) => {
        const run = carried.runners(base);
        return typeof run === 'function' ? (feature) => run({ ...feature, apply: (arg, keyed) => feature.apply(arg, viaKeyed(keyed)) }) : run;
      } });
      const given = bound(observed);
      const sealed = pair.seal(Object.freeze({ configuration, ...portOf(port) }), { state: () => 'ready', sdk: noting(lease.sdk), provisionSdk: noting(lease.provisionSdk), creates: leaseCreates, ...(given ? { bound: given } : {}) });
      const from = w.server.seen.length;
      let out;
      let err;
      try {
        out = await declared(as, () => pair.run(spec, {
          apply: true, publish: false, workspaceDir: dir, appDir: dir, env: w.server.origin, bindingGroups: groups, phases: as.phases || [as.phase],
          genpage: NO_PAGES, warn: () => {}, ...caller(port),
        }, sealed));
      } catch (e) { err = e; }
      await after();
      const sent = writes({ seen: w.server.seen.slice(from) });
      return { out, err, used, read, port, store: groups.store, sent, made: sent.filter((m) => / \/workflows/.test(m)), trace, carried };
    });
  } finally { await end(w); }
}

// Today's route over the same declarations, the same wire and the same workspace: what the engine route must send too. `sdkDir` is
// its SDK's workspace (a fresh folder unless given), as the engine route's is the witness's; `sdkOf` may wrap its SDK.
async function todayBuild(as, { wire, dir, sdkDir = null, sdkOf = (sdk) => sdk }) {
  const barrier = createPublicationBarrier();
  const sendObserver = createAttemptSendObserver();
  const workflowEffectGate = createDeferredWorkflowGate();
  if (sdkDir) repoint(sdkDir, ORIGIN);
  const sdk = sdkOf((await sdkOver(wire, { barrier, observer: sendObserver, workflowEffectGate, ...(sdkDir ? { workspaceDir: sdkDir } : {}) })).sdk);
  const opts = { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {}, phases: as.phases, publicationBarrier: barrier, sendObserver, workflowEffectGate };
  try { return { out: await declared(as, () => runSdkBuild({ ...SPEC, ...as.extra }, opts)) }; } catch (err) { return { err }; }
}
// ----- The hard cut.
const CUTS = Object.freeze(['fetch', 'staged', 'claim-before', 'claim-after', 'proved', 'sent']);
const REFUSED_412 = { statusCode: 412, unapplied: true, body: { error: { code: '0x80060882', message: 'The version of the existing record doesn\'t match the RowVersion property provided.' } } };
const isActivation = (e) => e.method === 'PATCH' && e.body && e.body.statecode === 1;
const ROWS = 'org.json';
const saveRows = (wire, root) => fs.writeFileSync(path.join(root, ROWS), JSON.stringify([...wire.rows.entries()]));
function wireOver(root) {
  const wire = createWorkflowWire();
  for (const [id, row] of JSON.parse(fs.readFileSync(path.join(root, ROWS), 'utf8'))) wire.rows.set(id, row);
  return wire;
}
// Every file of the maker's workspace by its path and bytes; its manifest names the environment at the run's own origin, so it is left out.
function treeOf(dir) {
  const out = {};
  const walk = (at) => {
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const abs = path.join(at, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.name !== 'manifest.json') out[path.relative(dir, abs).replace(/\\/g, '/')] = fs.readFileSync(abs, 'utf8');
    }
  };
  walk(dir);
  return out;
}
const asOf = (kind) => ({ ...AS[kind], phases: [AS[kind].phase] });
const counted = (lines) => ({ patches: lines.filter((l) => l.startsWith('PATCH ')).length, creates: lines.filter((l) => /^POST .*(CreateProcessWithWfomJson|\/workflows$)/.test(l)).length });

// `spawnSync` has reaped the child. After we see its pid free, a later successful signal-zero probe
// can only name another process. Watch the probe while the build checks the identical lock, not an
// earlier probe or a later one that could miss a short-lived process.
async function withReuseWitness(owner, file, run, { probe = process.kill, read = fs.readFileSync } = {}) {
  if (!owner) return { result: await run(), reused: false };
  const { pid, raw } = owner;
  const kill = process.kill;
  const readFile = fs.readFileSync;
  let checkedLock = false;
  let reused = false;
  fs.readFileSync = function (target, ...args) {
    const text = Reflect.apply(read, this, [target, ...args]);
    if (target === file) checkedLock = text === raw;
    return text;
  };
  process.kill = function (target, signal) {
    const checking = checkedLock && target === pid && signal === 0;
    if (checking) checkedLock = false;
    try {
      const result = Reflect.apply(probe, this, [target, signal]);
      if (checking) reused = true;
      return result;
    } catch (e) {
      if (checking && e.code === 'EPERM') reused = true;
      throw e;
    }
  };
  try { return { result: await run(), reused }; }
  finally { process.kill = kill; fs.readFileSync = readFile; }
}

const blockedByReuse = (error, lines, reused, lock, raw) => reused && error?.code === 'build-locked' &&
  lines.length === 0 && error.message.includes(lock) && fs.readFileSync(lock, 'utf8') === raw;

// `edit(sdkDir)` changes the maker's copy before the rerun (an unsent edit of theirs).
async function cutThenReopen(kind, cut, { edit = null } = {}) {
  if (!CUTS.includes(cut)) throw new Error(`no cut ${cut}`);
  const root = makeTempDir('wf-cut-');
  const dirs = (at) => ({ dir: path.join(at, 'store'), sdkDir: path.join(at, 'maker') });
  for (const d of Object.values(dirs(root))) fs.mkdirSync(d);
  const wire = createWorkflowWire();
  wire.script(isActivation, REFUSED_412);
  const first = await engineBuild(asOf(kind), { wire, ...dirs(root) });
  saveRows(wire, root);
  if (edit) edit(dirs(root).sdkDir);
  const before = treeOf(dirs(root).sdkDir);
  fs.writeFileSync(path.join(root, 'job.json'), JSON.stringify({ kind, cut, root }));
  // The killed child dies holding the build's private temporary workspace (host/temp-workspace.js), which any later run sweeps from
  // the plugin's folder of its temp folder and reports on stderr. Its temp folder is the cut's own, so no other test (one running a
  // command at that moment, whose output is its golden) can see what it leaves; the reopens need only the store, copy and rows.
  const temp = path.join(root, 'temp');
  fs.mkdirSync(temp);
  const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp };
  const child = spawnSync(process.execPath, [__filename, path.join(root, 'job.json')], { encoding: 'utf8', timeout: 120000, env });
  assert.ifError(child.error);
  const read = (f) => (fs.existsSync(path.join(root, f)) ? JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')) : null);
  const sent = fs.existsSync(path.join(root, 'sent.log')) ? fs.readFileSync(path.join(root, 'sent.log'), 'utf8').split('\n').filter(Boolean) : [];
  const cutRun = { status: child.status, signal: child.signal, stderr: child.stderr, reached: read('cut.json'), outcome: read('outcome.json'), sent, ...counted(sent) };
  const store = dirs(root).dir;
  const lockName = fs.readdirSync(store).find((f) => /^app-build\.[0-9a-f]{64}\.lock$/.test(f));
  let owner = null;
  if (cutRun.reached) {
    assert.equal(process.platform === 'win32' ? child.status : child.signal, process.platform === 'win32' ? 1 : 'SIGKILL', 'the child exited by the hard cut');
    assert.ok(lockName, 'the killed build left its build lock');
    const raw = fs.readFileSync(path.join(store, lockName), 'utf8');
    const held = JSON.parse(raw);
    assert.equal(held.pid, child.pid, 'the lock names the killed child');
    if (process.platform === 'win32') {
      await untilPidGone(held.pid);
      owner = { pid: held.pid, raw };
    }
  }
  let n = 0;
  // Each reopen runs over its own copy of the files and the environment the kill left; `between(row)` changes the row first, and
  // `again` answers the reopen's activation.
  const reopenOnce = async (route, { between = null, again = null }) => {
    const at = path.join(root, `reopen-${n += 1}`);
    for (const d of ['store', 'maker']) fs.cpSync(path.join(root, d), path.join(at, d), { recursive: true });
    fs.copyFileSync(path.join(root, ROWS), path.join(at, ROWS));
    const w = wireOver(at);
    if (between) between([...w.rows.values()][0]);
    if (again) w.script(isActivation, again);
    const lock = lockName && path.join(dirs(at).dir, lockName);
    const { result: r, reused } = await withReuseWitness(owner, lock, () => (
      route === 'engine' ? engineBuild : todayBuild)(asOf(kind), { wire: w, ...dirs(at) }));
    const lines = w.log.map((e) => `${e.method} ${e.path}`);
    const error = r.err || (r.out && r.out.error);
    return { result: { ...r, stop: chain(error), lines, ...counted(lines), tree: treeOf(dirs(at).sdkDir), row: [...w.rows.values()][0] },
      obstructed: blockedByReuse(error, lines, reused, lock, owner?.raw) };
  };
  const reopen = async (route, opts = {}) => {
    // Replay only a refused, unsent reopen with a proven foreign process at the killed owner's pid.
    // Return every other refusal on the first attempt so a real regression still fails the test.
    for (let attempt = 1; ; attempt += 1) {
      const { result, obstructed } = await reopenOnce(route, opts);
      if (!obstructed || attempt === 3) return result;
      await untilPidGone(owner.pid);
    }
  };
  return { first, cut: cutRun, before, after: treeOf(dirs(root).sdkDir), reopen };
}

// The child: the rerun, killed at its job's cut.
async function cutChild(jobFile) {
  const { kind, cut, root } = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
  const kill = (point) => {
    if (point !== cut) return;
    fs.writeFileSync(path.join(root, 'cut.json'), JSON.stringify({ cut: point }));
    process.kill(process.pid, 'SIGKILL');
  };
  let claimed = false;
  const at = (point) => {
    if (point === 'createArtifact' && !claimed) kill('staged');
    if (point === 'markSending') kill('claim-before');
    if (point === 'marked') { claimed = true; kill('claim-after'); }
    if (point === 'effect') kill('proved');
  };
  // The reclaim's private SDK is made through this module's factory when it is asked for (engine-build-parts), so its create plan's
  // `createArtifact` is observed here; the lease's own SDKs are observed by `engineBuild` itself.
  const makerSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const make = makerSdk.createMakerSdk;
  makerSdk.createMakerSdk = (options) => new Proxy(make(options), { get: (t, key) => {
    const v = Reflect.get(t, key);
    if (typeof v !== 'function') return v;
    return key === 'createArtifact' ? async (...a) => { const made = await v.apply(t, a); at('createArtifact'); return made; } : v.bind(t);
  } });
  let reading = false;
  const real = engineBuildParts(ORIGIN).readers;
  const readers = Object.freeze({ ...real, workflowReclaim: (...given) => {
    const reader = real.workflowReclaim(...given);
    return Object.freeze({ ...reader, readBody: async (...a) => { reading = true; try { return await reader.readBody(...a); } finally { reading = false; } } });
  } });
  const wire = wireOver(root);
  const request = wire.request;
  wire.request = async (req) => {
    fs.appendFileSync(path.join(root, 'sent.log'), `${String(req.method).toUpperCase()} ${decodeURIComponent(new URL(req.url).pathname.replace(/^\/api\/data\/v[\d.]+\//, ''))}\n`);
    if (reading) kill('fetch');
    const answer = await request(req);
    saveRows(wire, root);
    if (isActivation(wire.log.at(-1)) && answer.statusCode < 300) kill('sent');
    return answer;
  };
  const r = await engineBuild(asOf(kind), { wire, dir: path.join(root, 'store'), sdkDir: path.join(root, 'maker'), readers, at });
  fs.writeFileSync(path.join(root, 'outcome.json'), JSON.stringify({ stop: chain(r.err || (r.out && r.out.error)), trace: r.trace }));
}

module.exports = { RULE, FLOW, AS, SPEC, declared, chain, engineBuild, todayBuild, CUTS, cutThenReopen, treeOf, REFUSED_412, isActivation, asOf, withReuseWitness, blockedByReuse };

if (require.main === module) {
  cutChild(process.argv[2]).then(() => process.exit(0), (e) => { process.stderr.write(String(e && e.stack)); process.exit(1); });
}