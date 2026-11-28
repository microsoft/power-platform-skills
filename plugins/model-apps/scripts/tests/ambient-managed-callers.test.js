'use strict';
// The ambient route's managed settlements, as each family hands them to managed-feature-contract.js runManagedFeature: every call
// carries the attempt's own send observer (the one the ambient host made for the build) and never a dispatch owner, so the
// ambient window is the observer's, exactly as before the engine route existed. The engine route will hand its families a bound
// runner of its own; whatever those families add for it, the ambient calls below must stay as they are.
//
// Driven over committed route recordings (a replay through the real ambient entry, checked against its recording), with a preload
// that notes each call's caller file, its own keys and which observer it carries. The preload wraps the two exports in place
// when the contract module first loads, before any family destructures them, and adds no promise and no await of its own.

require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, runner } = require('./helpers/route-oracle-kit.js');
const { recordingsSkip } = require('./helpers/recordings-dir.js');

const skip = recordingsSkip('route-oracle');
const PLUGIN = path.resolve(__dirname, '..', '..');

// One scenario per family that settles through runManagedFeature on the ambient route.
const SCENARIOS = Object.freeze({
  'dashboard-declared-published': 'scripts/lib/dashboard-reconcile.js',
  'managed-create-retry': 'scripts/lib/creates-stable-build.js',
  'workflow-rule-new': 'scripts/lib/rule-settlement.js',
  'bpf-new': 'scripts/lib/bpf-settlement.js',
  'form-declared-published': 'scripts/lib/form-layout-reconcile.js',
});

const preloadSource = (out, contract) => `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const OUT = ${JSON.stringify(out)};
const CONTRACT = ${JSON.stringify(contract)};
const PLUGIN = ${JSON.stringify(PLUGIN)};
const fold = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
// The recorder marks every fs write the run makes unless a node: frame made it, so the rows go through an event emitter whose
// listener IS fs.appendFileSync: its caller is node:events, and the replay's stream stays the recording's.
const bus = new (require('node:events'))();
bus.on('row', fs.appendFileSync);
const note = (row) => bus.emit('row', OUT, JSON.stringify(row) + '\\n');
const observers = [];
let wrapped = false;
const load = Module._load;
Module._load = function loadLockingManagedCallers(request, parent, isMain) {
  const exported = load.apply(this, arguments);
  if (wrapped || !exported || typeof exported !== 'object') return exported;
  let file;
  try { file = fold(Module._resolveFilename(request, parent, isMain)); } catch { return exported; }
  if (file !== fold(CONTRACT)) return exported;
  wrapped = true;
  const make = exported.createAttemptSendObserver;
  exported.createAttemptSendObserver = function lockedObserver(...args) { const o = make.apply(this, args); observers.push(o); note({ ev: 'observer', n: observers.length }); return o; };
  const run = exported.runManagedFeature;
  exported.runManagedFeature = function lockedRunManagedFeature(args) {
    const frame = String(new Error().stack).split('\\n')[2] || '';
    const m = /^at (?:async )?(\\S+) \\(([A-Za-z]:\\\\[^:]+|\\/[^:]+):(\\d+):\\d+\\)$/.exec(frame.trim());
    const caller = m ? path.relative(PLUGIN, m[2]).split(path.sep).join('/') : frame;
    const own = Reflect.ownKeys(args);
    note({ ev: 'call', caller, fn: m ? m[1] : null, line: m ? Number(m[3]) : null, dispatchOwner: own.includes('dispatchOwner'), sendObserver: own.includes('sendObserver') ? observers.indexOf(args.sendObserver) : 'absent' });
    return run.call(this, args);
  };
  return exported;
};
`;

test('every ambient runManagedFeature call carries the attempt\'s own send observer and no dispatch owner, unchanged by the preload', { skip }, (t) => {
  const work = tempDir(t, 'managed-callers');
  const out = path.join(work, 'calls.jsonl');
  const preload = path.join(work, 'lock.js');
  fs.writeFileSync(preload, preloadSource(out, path.join(PLUGIN, 'scripts', 'lib', 'managed-feature-contract.js')));
  const only = Object.keys(SCENARIOS).flatMap((name) => ['--only', name]);
  const { status, out: printed } = runner(['--check', '--operation', 'build', ...only, '--preload', preload], { work });
  assert.equal(status, 0, printed);
  assert.match(printed, new RegExp(`route oracle check: ${Object.keys(SCENARIOS).length} ok, 0 failed`), 'the replays are unchanged by the preload');
  const rows = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const calls = rows.filter((r) => r.ev === 'call');
  assert.ok(rows.some((r) => r.ev === 'observer'), 'the ambient host made its send observer');
  for (const caller of Object.values(SCENARIOS)) assert.ok(calls.some((c) => c.caller === caller), `${caller} settled through runManagedFeature`);
  for (const c of calls) {
    assert.ok(c.fn, `the caller's frame was read: ${c.caller}`);
    assert.equal(c.dispatchOwner, false, `${c.caller}:${c.line} hands no dispatch owner`);
    // The stable creates' recovery of an attempt the spec no longer declares runs without an observer by design: it proves and
    // never sends (creates-stable-build.js recoverUndeclared). Every other call carries the ambient host's own.
    if (c.fn === 'recoverUndeclared') assert.equal(c.sendObserver, 'absent', `${c.caller}:${c.line}`);
    else assert.ok(Number.isInteger(c.sendObserver) && c.sendObserver >= 0, `${c.caller}:${c.line} carries an observer the ambient host made (${c.sendObserver})`);
  }
});
