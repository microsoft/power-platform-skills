'use strict';
// What the standalone managed fence (host/managed-standalone-fence.js) does, read from it as it stands, over a real workspace with real
// managed debt (helpers/managed-debt.js): for each export and each route its callers take — the page add / remove (genpage.js,
// genpage-upload.js: the early read, the read under the leases, the barrier their transport is gated by), the teardown apply's entry
// read (teardown-model-app.js) with its barrier (host/teardown-apply.js teardownBarrier) and the read under the build lease
// (rereadManagedFence) — the decisions, the local answers the barrier gives a publish, the workspace asked of the lease module, the
// file-system calls in order, and which barrier each call is handed. And what the module captures from the Node host: which of the
// library exports it takes when it loads (a replacement made before it loads is used, one made after is not), which it reads at each
// call (the `fs` / `path` members), and the receiver each is called with. The teardown's plan route takes no fence.
//
// Each part runs in its own child process, so the recorders stand before anything loads. The golden
// (fixtures/managed-standalone-fence-pin.json) was written by `node <this file> --write` against the fence before it moved into
// engine/managed; it is never re-recorded to make a change pass.
//
// Paths are written against the scenario root, read both as made and as `fs.realpathSync.native` answers it (a temp folder can be
// reached through a link: /var → /private/var, an 8.3 short name), with `/` separators; GUIDs, long hex digests and the POSIX
// `-<uid>` of the plugin's temp folder are normalised, so the golden is the same on every platform.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const LIB = path.join(PLUGIN, 'scripts', 'lib');
const GOLDEN = path.resolve(__dirname, '..', 'fixtures', 'managed-standalone-fence-pin.json');
const PARTS = ['routes', 'before', 'after'];

const ENV = 'https://contoso.crm.dynamics.com';
const SPEC = { app: { uniqueName: 'contoso_fenceapp', name: 'Fence App' }, solution: { uniqueName: 'contosofence', publisherPrefix: 'contoso' } };
const LEASED = 'contoso_leased';
const APP_ID = '0f0e0d0c-0000-4000-8000-00000000a99e';

// ---- normalising -----------------------------------------------------------------------------------------------------------------
function normaliser(root) {
  const roots = [...new Set([root, fs.realpathSync.native(root)])].sort((a, b) => b.length - a.length);
  const text = (s) => {
    let out = String(s);
    for (const r of roots) out = out.split(r).join('<root>');
    return out.replace(/\\/g, '/')
      .replace(/power-platform-skills-model-apps-\d+/g, 'power-platform-skills-model-apps')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (g) => (g === APP_ID ? g : '<guid>'))
      .replace(/[0-9a-f]{32,}/gi, '<hex>')
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, '<time>');
  };
  const walk = (v) => {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), walk(x)]));
    return v;
  };
  const value = (v) => walk(JSON.parse(JSON.stringify(v === undefined ? null : v)));
  return { text, value };
}

// ---- the child: recorders stand before the fence loads -------------------------------------------------------------------------
function child(part) {
  const os = require('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fence-pin-'));
  const n = normaliser(root);
  const log = [];
  let recording = false;
  let listingFault = null;
  let depth = 0;
  const pathModule = require('node:path');
  const libModules = {};
  const receiver = (self) => {
    if (self === undefined) return 'undefined';
    if (self === fs) return 'fs';
    if (self === pathModule) return 'path';
    for (const [name, m] of Object.entries(libModules)) if (self === m) return name;
    return typeof self;
  };
  const touchesRoot = (args) => args.some((a) => typeof a === 'string' && n.text(a) !== a.replace(/\\/g, '/') && n.text(a).includes('<root>'));
  // fs and path members are read at each call; a wrapper made before or after the fence loads records the calls it reaches.
  function wrapMember(obj, owner, key, tag) {
    const orig = obj[key];
    obj[key] = function recorded(...args) {
      const outer = depth === 0;
      if (recording && outer && touchesRoot(args)) log.push({ call: `${tag}${owner}.${key}`, args: args.filter((a) => typeof a === 'string').map(n.text), receiver: receiver(this) });
      // A listing that fails for a reason other than a missing folder (a permission refused), at the workspace a scenario names.
      if (outer && key === 'readdirSync' && listingFault && typeof args[0] === 'string' && n.text(args[0]) === listingFault) {
        throw Object.assign(new Error(`EACCES: permission denied, scandir '${args[0]}'`), { code: 'EACCES' });
      }
      depth++;
      try {
        return orig.apply(this, args);
      } finally {
        depth--;
      }
    };
  }
  const FS_MEMBERS = Object.keys(fs).filter((k) => k.endsWith('Sync') && typeof fs[k] === 'function');
  const PATH_MEMBERS = ['join', 'resolve', 'dirname'];
  const wrapFiles = (tag) => {
    for (const k of FS_MEMBERS) wrapMember(fs, 'fs', k, tag);
    for (const k of PATH_MEMBERS) wrapMember(pathModule, 'path', k, tag);
  };

  // Barriers are named by the order they are first met in one route.
  let ids = new WeakMap();
  let nextId = 0;
  const name = (b) => {
    if (!b || typeof b !== 'object') return b === undefined ? 'undefined' : String(b);
    if (!ids.has(b)) ids.set(b, `B${nextId++}`);
    return ids.get(b);
  };

  // A library module that moved, unchanged, to scripts/host/ is read there.
  const lib = (m) => require(fs.existsSync(path.join(LIB, `${m}.js`)) ? path.join(LIB, `${m}.js`) : path.join(PLUGIN, 'scripts', 'host', `${m}.js`));
  libModules['managed-bindings'] = lib('managed-bindings');
  libModules['publication-barrier'] = lib('publication-barrier');
  libModules['app-operation-lease'] = lib('app-operation-lease');
  const original = {
    'managed-bindings': { ...libModules['managed-bindings'] },
    'publication-barrier': { ...libModules['publication-barrier'] },
    'app-operation-lease': { ...libModules['app-operation-lease'] },
  };
  const HANDED = {
    'managed-bindings': ['openManagedContext', 'isStoreEnvironment'],
    'publication-barrier': ['createPublicationBarrier', 'createWithholdAllBarrier'],
    'app-operation-lease': ['applyWorkspaceOf'],
  };
  const summarise = (key, args, result) => {
    if (key === 'openManagedContext') {
      const [{ barrier, ...rest }] = args;
      return { args: [{ ...n.value(rest), barrier: name(barrier) }], keys: Object.keys(args[0]), result: result && { absent: result.absent, debt: n.value(result.debt) } };
    }
    if (key === 'createPublicationBarrier' || key === 'createWithholdAllBarrier') return { args: n.value(args), result: name(result) };
    // An options object's own keys too: one handed as undefined is not in its JSON.
    const keys = args[0] && typeof args[0] === 'object' ? { keys: Object.keys(args[0]) } : {};
    return { args: n.value(args), ...keys, result: n.value(result) };
  };
  function wrapHanded(tag) {
    for (const [m, keys] of Object.entries(HANDED)) {
      for (const key of keys) {
        const orig = original[m][key];
        libModules[m][key] = function handed(...args) {
          let result;
          let threw;
          depth++;
          try {
            result = orig.apply(this, args);
          } catch (e) {
            threw = e;
          } finally {
            depth--;
          }
          if (recording) {
            const s = summarise(key, args, result);
            log.push({ call: `${tag}${m}.${key}`, receiver: receiver(this), args: s.args, ...(s.keys ? { keys: s.keys } : {}), ...(threw ? { threw: n.value({ code: threw.code, message: threw.message }) } : { result: s.result }) });
          }
          if (threw) throw threw;
          return result;
        };
        // Nothing of a handed function but the function is read: Function.prototype.bind would read its name and length.
        for (const prop of ['name', 'length']) {
          const v = libModules[m][key][prop];
          Object.defineProperty(libModules[m][key], prop, { configurable: true, get() { propertyReads.push(`${m}.${key}.${prop}`); return v; } });
        }
      }
    }
  }
  const propertyReads = [];

  // ---- scenario workspaces -------------------------------------------------------------------------------------------------------
  const { seedManagedDebt } = require('./managed-debt.js');
  let count = 0;
  const make = (setup) => {
    const appDir = path.join(root, `case${count++}`, 'app');
    const workspaceDir = path.join(appDir, '.maker-workspace');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'app-spec.json'), JSON.stringify(SPEC));
    const at = { appDir, workspaceDir };
    if (setup) setup(at);
    return at;
  };
  const seed = (at, debt = {}, appUniqueName = 'contoso_fenceapp') => {
    seedManagedDebt({ workspaceDir: at.workspaceDir, environment: ENV, appUniqueName, solutionUniqueName: 'contosofence' }, { table: 'account', ...debt });
  };
  const storeFile = (at) => path.join(at.workspaceDir, fs.readdirSync(at.workspaceDir).find((f) => /^managed-bindings\.[0-9a-f]{64}\.json$/.test(f)));
  const CASES = {
    'no-environment': { environment: undefined, setup: (at) => seed(at) },
    'not-https': { environment: 'http://contoso.crm.dynamics.com', setup: (at) => seed(at) },
    'no-workspace': {},
    'workspace-is-a-file': { setup: (at) => fs.writeFileSync(at.workspaceDir, 'x') },
    'workspace-under-a-file': { setup: (at) => { fs.writeFileSync(path.join(at.appDir, 'plain'), 'x'); at.workspaceDir = path.join(at.appDir, 'plain', 'ws'); } },
    'no-store-file': { setup: (at) => { fs.mkdirSync(at.workspaceDir); fs.writeFileSync(path.join(at.workspaceDir, 'managed-bindings.short.json'), '{}'); fs.writeFileSync(path.join(at.workspaceDir, 'notes.json'), '{}'); } },
    'listing-fails': { setup: (at) => fs.mkdirSync(at.workspaceDir), fault: 'readdir' },
    pending: { setup: (at) => seed(at) },
    acknowledged: { setup: (at) => seed(at, { acknowledged: true }) },
    uncertain: { setup: (at) => seed(at, { uncertain: true }) },
    'other-app-store': { setup: (at) => seed(at, {}, 'contoso_elsewhere') },
    'leased-name-differs': { leased: LEASED, setup: (at) => seed(at, {}, LEASED) },
    'unreadable-store': { setup: (at) => { seed(at); fs.writeFileSync(storeFile(at), 'not a store'); } },
    'no-spec-file': { setup: (at) => { seed(at); fs.rmSync(path.join(at.appDir, 'app-spec.json')); } },
    'spec-without-solution': { setup: (at) => { seed(at); fs.writeFileSync(path.join(at.appDir, 'app-spec.json'), JSON.stringify({ app: SPEC.app })); } },
    'spec-unparseable': { setup: (at) => { seed(at); fs.writeFileSync(path.join(at.appDir, 'app-spec.json'), '{ not json'); } },
    'spec-names-app-by-prefix': { setup: (at) => { seed(at, {}, 'contoso_fenceapp'); fs.writeFileSync(path.join(at.appDir, 'app-spec.json'), JSON.stringify({ app: { name: 'Fence App' }, solution: SPEC.solution })); } },
  };

  const settle = (fn) => {
    try {
      return { value: fn() };
    } catch (e) {
      return { threw: n.value({ name: e && e.name, code: e && e.code, message: e && e.message, outcome: e && e.outcome, appId: e && e.appId }) };
    }
  };
  const barrierState = (b) => (b && typeof b === 'object' ? n.value({ id: name(b), withheld: b.withheld(), appWrite: b.checkAppWrite({ existingApp: true }) }) : name(b));
  const fenceState = (f) => (f && typeof f === 'object' ? { absent: f.absent, debt: n.value(f.debt), barrier: barrierState(f.barrier) } : f);
  const publishOf = (xml) => ({ url: `${ENV}/api/data/v9.0/PublishXml`, method: 'POST', headers: {}, body: JSON.stringify({ ParameterXml: `<importexportxml>${xml}</importexportxml>` }) });
  const REQUESTS = {
    table: publishOf('<entities><entity>account</entity></entities>'),
    otherTable: publishOf('<entities><entity>contact</entity></entities>'),
    app: publishOf(`<appmodules><appmodule>${APP_ID}</appmodule></appmodules>`),
    all: { url: `${ENV}/api/data/v9.0/PublishAllXml`, method: 'POST', headers: {}, body: '{}' },
  };
  async function answers(barrier) {
    if (!barrier || typeof barrier !== 'object') return null;
    const out = {};
    for (const [label, req] of Object.entries(REQUESTS)) {
      const sent = [];
      const res = await barrier.gateRequest((r) => { sent.push(n.value({ url: r.url, body: r.body })); return Promise.resolve({ statusCode: 204, headers: {}, body: '' }); })({ ...req });
      out[label] = n.value({ sent, answer: { statusCode: res && res.statusCode, body: res && typeof res.body === 'string' ? res.body : res && res.body && JSON.stringify(res.body) } });
    }
    return out;
  }

  async function routes(fence, teardownBarrier) {
    const out = {};
    out.shape = shapeOf(fence);
    for (const [label, c] of Object.entries(CASES)) {
      const environment = Object.hasOwn(c, 'environment') ? c.environment : ENV;
      const run = async (route, body) => {
        const at = make(c.setup);
        listingFault = c.fault === 'readdir' ? n.text(at.workspaceDir) : null;
        log.length = 0;
        ids = new WeakMap();
        nextId = 0;
        recording = true;
        let result;
        try {
          result = await body(at);
        } finally {
          recording = false;
          listingFault = null;
        }
        out[`${label} / ${route}`] = { result, calls: log.splice(0) };
      };
      // The direct read, as a page edit makes it (no spec: the app folder's app-spec.json), with the leased name when it differs.
      await run('open', async (at) => {
        const r = settle(() => fence.openStandaloneManagedFence({ environment, appDir: at.appDir, ...(c.leased ? { appUniqueName: c.leased } : {}) }));
        return r.value ? { value: fenceState(r.value), answers: await answers(r.value.barrier) } : r;
      });
      // The page add / remove route: the early read, then the read under the leases into the barrier the transport is gated by.
      await run('page-write', async (at) => {
        const opened = settle(() => fence.openStandaloneAppWriteFence({ environment, appDir: at.appDir, appId: APP_ID }));
        if (!opened.value) return { opened };
        const f = opened.value;
        const leased = settle(() => f.underLease({ appUniqueName: c.leased || 'contoso_fenceapp' }));
        return { opened: { barrier: barrierState(f.barrier), keys: Object.keys(f) }, underLease: leased.threw ? leased : { value: leased.value === undefined ? 'undefined' : leased.value }, after: barrierState(f.barrier), answers: await answers(f.barrier) };
      });
      // The teardown apply: the entry read with the spec handed, the engine route's barrier, then the read under the build lease.
      await run('teardown-apply', async (at) => {
        let managed;
        try {
          managed = { publicationBarrier: fence.openStandaloneManagedFence({ environment, workspaceDir: at.workspaceDir, spec: SPEC }).barrier };
        } catch (error) {
          managed = { managedFenceError: error };
        }
        const gate = settle(() => teardownBarrier(managed));
        const opts = { apply: true, env: environment, workspaceDir: at.workspaceDir, ...managed };
        const reread = settle(() => fence.rereadManagedFence(opts, SPEC, fence.openStandaloneManagedFence));
        const again = reread.value || {};
        return {
          entry: managed.managedFenceError ? { threw: n.value({ code: managed.managedFenceError.code, message: managed.managedFenceError.message }) } : { barrier: name(managed.publicationBarrier) },
          gate: gate.value ? barrierState(gate.value) : gate,
          reread: reread.threw ? reread : { same: again === opts, managedFenceError: again.managedFenceError ? n.value({ code: again.managedFenceError.code, message: again.managedFenceError.message }) : null },
          answers: await answers(gate.value),
        };
      });
    }
    // The read under the build lease when the store becomes unreadable after the entry read: the barrier withholds everything.
    {
      const at = make((x) => seed(x));
      const entry = fence.openStandaloneManagedFence({ environment: ENV, workspaceDir: at.workspaceDir, spec: SPEC });
      fs.writeFileSync(storeFile(at), 'not a store');
      const opts = { env: ENV, workspaceDir: at.workspaceDir, publicationBarrier: entry.barrier };
      log.length = 0;
      recording = true;
      const reread = settle(() => fence.rereadManagedFence(opts, SPEC));
      recording = false;
      out['turns unreadable / reread (default open)'] = { result: { reread: { same: reread.value === opts, managedFenceError: reread.value && n.value({ code: reread.value.managedFenceError.code, message: reread.value.managedFenceError.message }), keys: Object.keys(reread.value) }, barrier: barrierState(entry.barrier), answers: await answers(entry.barrier) }, calls: log.splice(0) };
    }
    // The early returns of the re-read: no barrier, a failure already read, no workspace.
    out.rereadEarly = [
      { env: ENV, workspaceDir: root },
      { env: ENV, workspaceDir: root, publicationBarrier: original['publication-barrier'].createPublicationBarrier(), managedFenceError: new Error('x') },
      { env: ENV, publicationBarrier: original['publication-barrier'].createPublicationBarrier() },
    ].map((opts) => {
      let called = 0;
      const r = fence.rereadManagedFence(opts, SPEC, () => { called++; });
      return { same: r === opts, called };
    });
    // assertStandaloneAppWrite over the fences a caller can hold.
    const clean = original['publication-barrier'].createPublicationBarrier();
    const all = original['publication-barrier'].createWithholdAllBarrier('every table');
    const blocked = original['publication-barrier'].createPublicationBarrier();
    blocked.block('account', 'a pending attempt');
    out.assertStandaloneAppWrite = [undefined, null, {}, { barrier: null }, { barrier: clean }, { barrier: all }, { barrier: blocked }].flatMap((f) => [
      settle(() => fence.assertStandaloneAppWrite(f)), settle(() => fence.assertStandaloneAppWrite(f, { appId: APP_ID, outcome: 'replaced', extra: 1 })),
    ]).map((r) => (r.threw ? r : { value: r.value === undefined ? 'undefined' : r.value }));
    // The barrier a teardown sends behind when its store could not be read.
    log.length = 0;
    recording = true;
    const unreadable = fence.createUnreadableStoreBarrier();
    recording = false;
    out.createUnreadableStoreBarrier = { calls: log.splice(0), barrier: barrierState(unreadable), answers: await answers(unreadable), fresh: fence.createUnreadableStoreBarrier() !== unreadable };
    return out;
  }

  const AsyncFunction = (async () => {}).constructor;
  function shapeOf(m) {
    const constructible = (fn) => { try { Reflect.construct(String, [], fn); return true; } catch { return false; } };
    return {
      keys: Object.keys(m),
      frozen: Object.isFrozen(m),
      exports: Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === 'function'
        ? { type: 'function', name: v.name, length: v.length, constructible: constructible(v), async: v instanceof AsyncFunction, arrow: !Object.hasOwn(v, 'prototype') }
        : { type: typeof v, json: JSON.stringify(v) }])),
    };
  }

  const fencePath = path.join(LIB, '..', 'host', 'managed-standalone-fence.js');
  return (async () => {
    if (part === 'routes') {
      // Replacements made before the fence loads: every handed export and every fs / path member is recorded.
      wrapHanded('');
      wrapFiles('');
      const fence = require(fencePath);
      const { teardownBarrier } = require(path.join(PLUGIN, 'scripts', 'host', 'teardown-apply.js'));
      const out = await routes(fence, teardownBarrier);
      return { ...out, handedPropertyReads: propertyReads };
    }
    if (part === 'before') {
      // The two values the fence takes when it loads: a PREFIX or CODES replaced before is what it uses.
      libModules['managed-bindings'].PREFIX = 'other-prefix.';
      libModules['managed-bindings'].CODES = { ...original['managed-bindings'].CODES, unreadable: 'replaced-unreadable' };
      const fence = require(fencePath);
      const seeded = make((x) => seed(x));
      const prefixed = make((x) => { seed(x); fs.renameSync(storeFile(x), path.join(x.workspaceDir, `other-prefix.${'c'.repeat(64)}.json`)); fs.rmSync(path.join(x.appDir, 'app-spec.json')); });
      return {
        storeWithOriginalPrefix: settle(() => fenceState(fence.openStandaloneManagedFence({ environment: ENV, appDir: seeded.appDir }))),
        storeWithReplacedPrefix: settle(() => fenceState(fence.openStandaloneManagedFence({ environment: ENV, appDir: prefixed.appDir }))),
      };
    }
    // after: the fence loads with the host as it is, then each handed export and each fs / path member is replaced.
    const planLoadsFence = (() => {
      require(path.join(PLUGIN, 'scripts', 'host', 'app-teardown-plan.js'));
      return Object.hasOwn(require.cache, fencePath);
    })();
    const fence = require(fencePath);
    const replaced = [];
    for (const [m, keys] of Object.entries(HANDED)) {
      for (const key of keys) {
        const orig = original[m][key];
        libModules[m][key] = function late(...args) { replaced.push(`${m}.${key}`); return orig.apply(this, args); };
      }
    }
    libModules['managed-bindings'].PREFIX = 'other-prefix.';
    libModules['managed-bindings'].CODES = { ...original['managed-bindings'].CODES, unreadable: 'replaced-unreadable' };
    wrapFiles('late ');
    const at = make((x) => { seed(x); fs.rmSync(path.join(x.appDir, 'app-spec.json')); });
    const fresh = make();
    log.length = 0;
    recording = true;
    const read = settle(() => fence.openStandaloneManagedFence({ environment: ENV, appDir: at.appDir }));
    const write = settle(() => fence.openStandaloneAppWriteFence({ environment: ENV, appDir: fresh.appDir }));
    fence.createUnreadableStoreBarrier();
    recording = false;
    return { planLoadsFence, read, write: write.threw ? write : 'opened', replacedSeen: replaced, calls: log.splice(0) };
  })().finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

// ---- the parent ----------------------------------------------------------------------------------------------------------------------
function read() {
  const out = {};
  for (const part of PARTS) {
    const r = spawnSync(process.execPath, [__filename, '--part', part], {
      encoding: 'utf8', cwd: PLUGIN, maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    });
    if (r.status !== 0) throw new Error(`fence pin part ${part} failed (${r.status}):\n${r.stderr}`);
    out[part] = JSON.parse(r.stdout);
  }
  return out;
}

if (require.main === module) {
  const at = process.argv.indexOf('--part');
  if (at !== -1) {
    child(process.argv[at + 1]).then((v) => process.stdout.write(JSON.stringify(v)), (e) => { process.stderr.write(`${e && e.stack}\n`); process.exitCode = 1; });
  } else if (process.argv.includes('--write')) {
    fs.writeFileSync(GOLDEN, `${JSON.stringify(read(), null, 1)}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(read(), null, 1)}\n`);
  }
}

module.exports = { GOLDEN, read };
