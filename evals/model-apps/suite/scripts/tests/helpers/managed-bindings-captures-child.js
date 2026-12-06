'use strict';
// Child of managed-bindings-captures.test.js. It drives the managed binding store of the plugin at argv[2] (scripts/host/managed-bindings.js,
// the old path) in the workspace argv[3], and answers, as JSON on stdout, what argv[4] asks:
//
//   load | open | call   Wrap every library function and global the store reaches (TARGETS) at that moment — before the store module
//                        loads, after it loaded and before a handle is opened, or after the handle is opened — then run one scenario
//                        (open, the URL check, a declaration check, a group committed, observed and retired, a discovery). Answers, for
//                        each target, whether a wrapper installed at that moment was called by the store, and the receiver of its first
//                        such call. A target called only when wrapped before the load was taken at load; one called when wrapped after
//                        the load and not after the open was taken at open; one called when wrapped after the open is looked up at each
//                        call (helpers/managed-bindings-captures.js classifies the three runs).
//   probe                The three embedder probes, in one process: the record lease's export wrapped before the store loads, refusing
//                        at the retirement (the retirement must not be written); the environment fingerprint and the workspace folder
//                        wrapped by strict functions (their receivers); the clock replaced after the handle opened and before the
//                        retirement (the retirement's time is the clock the handle took when it opened); and the lease's release helper
//                        replaced after the lease module loaded and before the store did (the release the lease module took is called).
//
// Only a call made BY the store is counted: the first stack frame outside this file and the port-taking helper must be the store's own
// (the old module, or since the cut its rules and its Node file store), so the same function called by the lease, the atomic write or
// the folder helper is not.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const [plugin, workspace, mode] = process.argv.slice(2);
// A module since moved from scripts/lib to scripts/host is found there.
const lib = (name) => require(require('./lib-or-host.js').libOrHost(name, path.join(plugin, 'scripts')));
const STORE_FILES = ['scripts/host/managed-bindings.js', 'scripts/host/node/managed-bindings-store.js', 'engine/managed/managed-bindings.js',
  'engine/managed/binding-facts.js'];
const PASS_THROUGH = [__filename.split(path.sep).join('/'), 'engine/support/required-ports.js'];

// The first frame that is neither this file nor the port-taking helper's bound call.
function caller() {
  const frames = String(new Error().stack).split('\n').slice(1).map((line) => {
    const m = /\(?((?:[A-Za-z]:)?[^():]+):\d+:\d+\)?\s*$/.exec(line);
    return m ? m[1].split(path.sep).join('/') : '';
  });
  return frames.find((file) => file && !PASS_THROUGH.some((p) => file.endsWith(p))) || '';
}
const byStore = () => STORE_FILES.some((p) => caller().endsWith(p));

const seen = {};
const note = (target, receiver) => {
  if (!byStore()) return;
  if (!seen[target]) seen[target] = { calls: 0, receiver };
  seen[target].calls += 1;
};

// Each target: its name and how to wrap it. A module export is replaced on the module's exports; a built-in's member on the built-in.
const exportOf = (file, name) => ({ name: `${file.replace(/\.js$/, '')}.${name}`, holder: () => lib(file), key: name });
const TARGETS = [
  exportOf('page-ownership-records.js', 'environmentFingerprint'),
  exportOf('page-ownership-records.js', 'workspaceRoot'),
  exportOf('apply-snapshot-store.js', 'writeFileAtomic'),
  exportOf('record-lease.js', 'withRecordLease'),
  exportOf('output-redaction.js', 'redactOutput'),
  { name: 'fs.lstatSync', holder: () => fs, key: 'lstatSync' },
  { name: 'fs.readFileSync', holder: () => fs, key: 'readFileSync' },
  { name: 'crypto.createHash', holder: () => crypto, key: 'createHash' },
  { name: 'crypto.randomUUID', holder: () => crypto, key: 'randomUUID' },
  { name: 'path.join', holder: () => path, key: 'join' },
  { name: 'Date.now', holder: () => Date, key: 'now' },
];

const receiverOf = (value, holder) => (value === undefined ? 'undefined' : value === holder ? 'its module' : value === globalThis ? 'the global object' : 'another object');

function wrapAll() {
  for (const t of TARGETS) {
    const holder = t.holder();
    const real = holder[t.key];
    holder[t.key] = function wrapped(...args) {
      note(t.name, receiverOf(this, holder));
      return Reflect.apply(real, this, args);
    };
  }
  const RealURL = globalThis.URL;
  globalThis.URL = new Proxy(RealURL, {
    construct(target, args, newTarget) {
      note('URL', 'constructed');
      return Reflect.construct(target, args, newTarget === globalThis.URL ? target : newTarget);
    },
  });
}

const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const SOL = 'contoso_solution';
const H = (c) => c.repeat(64);
const FORM = '11111111-1111-4111-8111-111111111111';
const CTRL = 'aaaaaaaa-0000-4000-8000-00000000000a';
const KEY = 'account/main';
const TABLE = { type: 'table', table: 'account' };
const scope = { workspaceDir: workspace, environment: ENV, appUniqueName: APP, solutionUniqueName: SOL };

function settle(store, fingerprint) {
  const rec = (kind, key, id, over = {}) => ({ formatVersion: 1, appUniqueName: APP, environmentFingerprint: fingerprint, kind, key, id, intentSha256: H('a'), origin: 'created', ...over });
  const { committed } = store.readGroup('form', KEY);
  const base = committed ? committed.generation : null;
  const token = store.prepareAttempt({ family: 'form', key: KEY, baseGeneration: base, root: { kind: 'form', key: KEY, id: FORM }, knownScopes: [TABLE], declarationSha256: H('e'), publication: { scope: TABLE, state: 'owed' } });
  store.markSending(token, { proofVersion: 1, proofSchema: 'form-v1', rootId: FORM, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [{ kind: 'control', key: 'name', namespaceParentId: FORM, id: CTRL, associationSha256: H('d') }] });
  store.noteSaved(token, { proof: { savedSha256: H('1') }, acknowledgedRoot: true });
  return store.commitGroup({
    token, baseGeneration: base, records: [rec('form', KEY, FORM), rec('control', 'name', CTRL, { parentKey: KEY })],
    proof: { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: H('4') },
    consumerState: { declaration: { name: 'Main' }, children: { name: CTRL }, proofSchema: 'form-v1' }, publication: { scope: TABLE, state: 'owed', desiredSha256: H('5'), dispatchToken: null },
  });
}

const retire = (store) => {
  const { observation } = store.observeRetirement({ family: 'form', key: KEY });
  const { committed } = store.readGroup('form', KEY);
  return store.retireAbsentGroup({ family: 'form', key: KEY, generation: committed.generation, rootId: FORM, observation,
    evidence: { kind: 'root-absent', rootId: FORM, saved: 'not-found', published: 'not-found' } });
};
const retirements = (file) => (JSON.parse(fs.readFileSync(file, 'utf8')).retiredGroups || []);

if (mode === 'probe') {
  const answer = {};
  // The lease module first, then its release helper replaced: the lease must keep the release it took when it loaded.
  lib('record-lease.js');
  const snapshots = lib('apply-snapshot-store.js');
  const release = snapshots.releaseLease;
  let replacedRelease = 0;
  snapshots.releaseLease = (...args) => { replacedRelease += 1; return release(...args); };
  // The lease's export wrapped before the store loads: it refuses once asked to.
  const leases = lib('record-lease.js');
  const lease = leases.withRecordLease;
  let withhold = false;
  leases.withRecordLease = (...args) => {
    if (withhold) throw new Error('test lease withheld');
    return lease(...args);
  };
  // The folder and fingerprint helpers wrapped by strict functions, before the store loads.
  const records = lib('page-ownership-records.js');
  const fingerprint = records.environmentFingerprint(ENV);
  const receivers = { environmentFingerprint: [], workspaceRoot: [] };
  for (const name of Object.keys(receivers)) {
    const real = records[name];
    records[name] = function strict(...args) {
      receivers[name].push(this === undefined ? 'undefined' : this === records ? 'its module' : 'another object');
      return Reflect.apply(real, this, args);
    };
  }
  const realNow = Date.now;
  Date.now = () => Date.UTC(2020, 0, 1);
  const mb = lib('managed-bindings.js');
  const store = mb.openManagedBindings(scope);
  settle(store, fingerprint);
  Date.now = () => Date.UTC(2021, 0, 1);
  withhold = true;
  try {
    retire(store);
    answer.withheldRetirement = 'written';
  } catch (e) {
    answer.withheldRetirement = String(e.message).includes('test lease withheld') ? 'refused by the wrapper' : `refused: ${e.code}`;
  }
  answer.retirementsAfterWithheld = retirements(store.file).length;
  withhold = false;
  if (answer.retirementsAfterWithheld === 0) retire(store);
  answer.retiredAt = retirements(store.file).map((r) => r.at);
  Date.now = realNow;
  answer.receivers = Object.fromEntries(Object.entries(receivers).map(([k, v]) => [k, [...new Set(v)]]));
  answer.replacedReleaseCalls = replacedRelease;
  process.stdout.write(JSON.stringify(answer));
} else {
  if (mode === 'load') wrapAll();
  const mb = lib('managed-bindings.js');
  if (mode === 'open') wrapAll();
  const store = mb.openManagedBindings(scope);
  if (mode === 'call') wrapAll();
  mb.isStoreEnvironment(ENV);
  mb.checkDeclaration('form', KEY, { name: 'Main' });
  settle(store, lib('page-ownership-records.js').environmentFingerprint(ENV));
  retire(store);
  mb.discoverManagedStore(scope);
  process.stdout.write(JSON.stringify(seen));
}
