'use strict';
// Child of managed-bindings-store-pin.test.js. It drives the binding store of the plugin at argv[2] through the scenarios named in
// argv[4] inside the workspace argv[3]. It prints, for each scenario, every file effect made under the workspace, in order, plus the
// bytes left there. The clock, the random UUIDs and the temporary-file names are made deterministic, so two runs (the base and a
// later split) can be compared byte for byte. Paths are made relative to the workspace and use '/', so the output does not depend
// on where the run happened.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const [plugin, workspace, names] = process.argv.slice(2);
const ws = fs.realpathSync(workspace);
const rel = (p) => {
  if (typeof p !== 'string') return p;
  const full = path.resolve(p);
  if (!full.toLowerCase().startsWith(ws.toLowerCase())) return null;
  // A temporary file is `<target>.<pid>.<ms>.<random>.tmp` (apply-snapshot-store.js writeFileAtomic) and a lease is named by
  // its holder: keep the target and the role, drop the parts that differ per run.
  return full.slice(ws.length).split(path.sep).join('/').replace(/\.\d+\.\d+\.[a-z0-9]+\.tmp$/, '.<tmp>');
};
let log = [];
const ops = ['openSync', 'writeFileSync', 'writeSync', 'fsyncSync', 'closeSync', 'renameSync', 'unlinkSync', 'lstatSync', 'statSync', 'readFileSync',
  'mkdirSync', 'rmSync', 'readdirSync', 'linkSync', 'existsSync', 'rmdirSync', 'copyFileSync', 'realpathSync'];
const fds = new Map();
// The pin records what the store asks of `fs` — the outermost call only — not how one Node version's `fs` carries it out: on
// Node 20 and 22 `fs.rmSync` is written in JavaScript and calls `fs.lstatSync` and `fs.unlinkSync` through the patched module
// object, while later Node versions do the same work natively. A call made while another recorded call is on the stack is
// therefore passed through unrecorded (every patched function is synchronous, so a counter is exact).
let depth = 0;
for (const op of ops) {
  const real = fs[op];
  if (typeof real !== 'function') continue;
  fs[op] = function logged(...args) {
    if (depth > 0) return Reflect.apply(real, this, args);
    const at = typeof args[0] === 'number' ? fds.get(args[0]) : rel(args[0]);
    const second = op === 'renameSync' || op === 'linkSync' || op === 'copyFileSync' ? rel(args[1]) : undefined;
    let out;
    depth += 1;
    try { out = Reflect.apply(real, this, args); } catch (e) {
      if (at) log.push(`${op} ${at}${second ? ` ${second}` : ''} !${e.code || 'error'}`);
      throw e;
    } finally { depth -= 1; }
    if (op === 'openSync' && at) fds.set(out, at);
    if (op === 'closeSync') fds.delete(args[0]);
    if (at) log.push(`${op} ${at}${second ? ` ${second}` : ''}`);
    return out;
  };
}
let clock = Date.UTC(2025, 0, 2, 3, 4, 5);
Date.now = () => (clock += 1000);
let ids = 0;
crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
let seed = 1;
Math.random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

// A module since moved from scripts/lib to scripts/host is found there.
const lib = (name) => require(require('./lib-or-host.js').libOrHost(name, path.join(plugin, 'scripts')));
const mb = lib('managed-bindings.js');
const { withRecordLease } = lib('record-lease.js');
const { environmentFingerprint } = lib('page-ownership-records.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const SOL = 'contoso_solution';
const FP = environmentFingerprint(ENV);
const H = (c) => c.repeat(64);
const FORM = '11111111-1111-4111-8111-111111111111';
const CTRL_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const CTRL_B = 'aaaaaaaa-0000-4000-8000-00000000000b';
const FORM_KEY = 'account/main';
const TABLE = { type: 'table', table: 'account' };
const args = (dir) => ({ workspaceDir: dir, environment: ENV, appUniqueName: APP, solutionUniqueName: SOL });
const rec = (kind, key, id, over = {}) => ({ formatVersion: 1, appUniqueName: APP, environmentFingerprint: FP, kind, key, id, intentSha256: H('a'), origin: 'created', ...over });
const child = (key, id) => ({ kind: 'control', key, namespaceParentId: FORM, id, associationSha256: H('d') });
const expected = (children) => ({ proofVersion: 1, proofSchema: 'form-v1', rootId: FORM, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children });
const PROOF = { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: H('4') };
const prepare = (store) => {
  const { committed } = store.readGroup('form', FORM_KEY);
  const base = committed ? committed.generation : null;
  const token = store.prepareAttempt({ family: 'form', key: FORM_KEY, baseGeneration: base, root: { kind: 'form', key: FORM_KEY, id: FORM }, knownScopes: [TABLE], declarationSha256: H('e'), publication: { scope: TABLE, state: 'owed' } });
  return { token, base };
};
const settle = (store, kids, origin = 'created') => {
  const { token, base } = prepare(store);
  store.markSending(token, expected(kids.map(([k, id]) => child(k, id))));
  store.noteSaved(token, { proof: { savedSha256: H('1') }, acknowledgedRoot: true });
  return store.commitGroup({
    token, baseGeneration: base, records: [rec('form', FORM_KEY, FORM, { origin }), ...kids.map(([k, id]) => rec('control', k, id, { parentKey: FORM_KEY, origin }))],
    proof: PROOF, consumerState: { declaration: { name: 'Main' }, children: Object.fromEntries(kids), proofSchema: 'form-v1' }, publication: { scope: TABLE, state: 'owed', desiredSha256: H('5'), dispatchToken: null },
  });
};
// A refusal names the workspace's own path and the lease holder's pid: keep the words, drop what differs per run.
const words = (text) => String(text).split(ws).join('<ws>').replace(/\\/g, '/').replace(/pid \d+/g, 'pid <pid>')
  // The JSON parser's own words differ between Node versions.
  .replace(/not valid JSON \([^)]*\)+/g, 'not valid JSON (<parser>)');
const codeOf = (fn) => { try { fn(); return 'ok'; } catch (e) { return words(`${e.code}: ${e.message}`); } };
const summary = (s) => ({ revision: s.revision, units: s.units().map((u) => [u.family, u.key, u.group && u.group.generation, u.attempt && u.attempt.token, u.invalid]) });

const SCENARIOS = {
  create(dir) { const store = mb.openManagedBindings(args(dir)); settle(store, [['name', CTRL_A]]); },
  rerun(dir) {
    settle(mb.openManagedBindings(args(dir)), [['name', CTRL_A]]);
    log.push('--- rerun');
    const ctx = mb.openManagedContext(args(dir));
    log.push(`debt ${JSON.stringify(ctx.debt)} absent ${ctx.absent}`);
    settle(ctx.store, [['name', CTRL_A]]);
  },
  adopt(dir) { settle(mb.openManagedBindings(args(dir)), [['name', CTRL_A], ['other', CTRL_B]], 'adopted'); },
  refuse(dir) {
    const store = mb.openManagedBindings(args(dir));
    settle(store, [['name', CTRL_A]]);
    log.push('--- refuse');
    log.push(codeOf(() => store.prepareAttempt({ family: 'form', key: FORM_KEY, baseGeneration: 'another', root: { kind: 'form', key: FORM_KEY, id: FORM }, knownScopes: [TABLE], declarationSha256: H('e'), publication: { scope: TABLE, state: 'owed' } })));
  },
  retire(dir) {
    const store = mb.openManagedBindings(args(dir));
    settle(store, [['name', CTRL_A]]);
    const { token, base } = prepare(store);
    log.push('--- retire');
    log.push(codeOf(() => store.retireUnsentAttempt({ token, baseGeneration: base })));
  },
  torn(dir) {
    const store = mb.openManagedBindings(args(dir));
    settle(store, [['name', CTRL_A]]);
    const text = fs.readFileSync(store.file, 'utf8');
    fs.writeFileSync(store.file, text.slice(0, Math.floor(text.length / 2)));
    log.push('--- torn');
    log.push(codeOf(() => mb.discoverManagedStore(args(dir))));
    log.push(codeOf(() => mb.openManagedBindings(args(dir))));
    log.push(words(JSON.stringify(mb.readManagedManifest(args(dir)))));
  },
  twoBuilds(dir) {
    const first = mb.openManagedBindings(args(dir));
    settle(first, [['name', CTRL_A]]);
    const second = mb.openManagedBindings(args(dir));
    log.push('--- two builds');
    const held = withRecordLease(path.dirname(first.file), path.basename(first.file), () => codeOf(() => prepare(second)));
    log.push(`${held.ok} ${held.value}`);
    log.push(JSON.stringify(summary(second.snapshot())));
    settle(second, [['name', CTRL_A], ['other', CTRL_B]]);
    log.push(codeOf(() => prepare(first)));
    first.refresh();
    log.push(JSON.stringify(summary(first.snapshot())));
  },
  olderFormat(dir) {
    const store = mb.openManagedBindings(args(dir));
    settle(store, [['name', CTRL_A]]);
    const data = JSON.parse(fs.readFileSync(store.file, 'utf8'));
    log.push(`schemaVersion ${data.schemaVersion}`);
    log.push('--- older format reopened');
    const again = mb.openManagedContext(args(dir));
    log.push(JSON.stringify(summary(again.store.snapshot())));
    log.push(JSON.stringify(mb.managedManifestView(again.store.snapshot())));
  },
};

const listing = (dir, at = '') => fs.readdirSync(path.join(dir, at), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? listing(dir, path.join(at, d.name)) : [path.join(at, d.name)]));
const out = {};
for (const name of names.split(',')) {
  const dir = path.join(ws, name);
  fs.mkdirSync(dir);
  log = [];
  SCENARIOS[name](dir);
  const effects = log;
  log = [];
  const files = {};
  for (const f of listing(dir).sort()) files[f.split(path.sep).join('/')] = fs.readFileSync(path.join(dir, f), 'utf8');
  out[name] = { log: effects, files };
}
process.stdout.write(JSON.stringify(out, null, 1));
