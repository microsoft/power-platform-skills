'use strict'; // @test area=build layer=root kind=pin
// The command line's build makes ONE workflow effect kit (engine/context/workflow-effect-gate.js createWorkflowEffectKit): the Node
// library's (scripts/host/workflow-effect-context.js), which its run transport is handed (scripts/host/build-write-parts.js
// `effectGates`) instead of making a second of its own (engine/transport/run-transport.js). Driven over the committed route
// recordings of a new business rule and a new process flow (a replay through the build entry, checked against its recording, so the
// wire is unchanged), with a preload that counts each kit made and notes the kind of every body and address the kits are asked to
// read. Rows go through an event emitter so a node: frame does the fs write.
//
// The kits read bytes and paths each its own way, so the second half pins what each answered before the transport was handed the
// library's: fixtures/effect-kit-answers.json, recorded from that build by helpers/record-effect-kit-answers.js, is what this checkout
// answers too — and every body and address the replays hand the kit is one the library's kit and the transport's own read alike.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, runner } = require('../helpers/route-oracle-kit.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');
const { answersAt, FIXTURE } = require('../helpers/record-effect-kit-answers.js');

const skip = recordingsSkip('route-oracle');
const PLUGIN = path.resolve(PLUGIN_ROOT);

const preloadSource = (out) => `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const OUT = ${JSON.stringify(out)};
const GATE = ${JSON.stringify(path.join(PLUGIN, 'engine', 'context', 'workflow-effect-gate.js'))};
const fold = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
// Rows go through an event emitter so a node: frame does the fs write, which the replay's recorder does not count as the build's.
const bus = new (require('node:events'))();
bus.on('row', fs.appendFileSync);
const note = (row) => bus.emit('row', OUT, JSON.stringify(row) + '\\n');
const kindOf = (v) => (v === null ? 'null' : Buffer.isBuffer(v) ? 'buffer' : ArrayBuffer.isView(v) ? 'view' : typeof v);
const addressOf = (v) => (typeof v !== 'string' ? kindOf(v) : /^https?:/i.test(v) ? 'absolute' : 'relative');
let wrapped = false;
const load = Module._load;
Module._load = function countingKits(request, parent, isMain) {
  const exported = load.apply(this, arguments);
  if (wrapped) return exported;
  let file;
  try { file = fold(Module._resolveFilename(request, parent, isMain)); } catch { return exported; }
  if (file !== fold(GATE)) return exported;
  wrapped = true;
  const make = exported.createWorkflowEffectKit;
  exported.createWorkflowEffectKit = function countedKit(host) {
    const kit = ++countedKit.made;
    note({ ev: 'kit', kit });
    return make.call(this, Object.assign(Object.create(host), {
      decodeText: (raw) => { note({ ev: 'body', kit, kind: kindOf(raw) }); return host.decodeText(raw); },
      pathnameOf: (url) => { note({ ev: 'address', kit, kind: addressOf(url) }); return host.pathnameOf(url); },
      newToken: () => { note({ ev: 'token', kit }); return host.newToken(); },
    }));
  };
  exported.createWorkflowEffectKit.made = 0;
  return exported;
};
`;

function replay(t, scenario) {
  const work = tempDir(t, 'effect-kit-once');
  const out = path.join(work, 'rows.jsonl');
  const preload = path.join(work, 'count.js');
  fs.writeFileSync(preload, preloadSource(out));
  // These two full build replays have hit the recorder's 120 s cap under load.
  // Leave the exact recording comparison on and bound just these cases separately.
  const { status, out: printed } = runner(['--check', '--operation', 'build', '--only', scenario, '--preload', preload, '--timeout-ms', '300000'], { work });
  assert.equal(status, 0, printed);
  assert.match(printed, /route oracle check: 1 ok, 0 failed/, 'the replay is unchanged by the preload');
  return fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const seen = { body: new Set(), address: new Set() };
for (const scenario of ['workflow-rule-new', 'bpf-new']) {
  test(`the build of ${scenario} makes one workflow effect kit, and its transport asks that one`, { skip }, (t) => {
    const rows = replay(t, scenario);
    assert.deepEqual(rows.filter((r) => r.ev === 'kit').map((r) => r.kit), [1], 'one kit made');
    // Before the transport was handed the library's kit, these replays drew their two dispatch tokens from the transport's own kit
    // (its entropy port) and none from the library's (crypto.randomUUID, which a download's replay seeds and counts). The transport
    // asks the handed kit's gate to mint with its entropy port, so the library's token source is still asked for none.
    assert.deepEqual(rows.filter((r) => r.ev === 'token'), [], 'no dispatch token from the library kit\'s own source');
    const asked = rows.filter((r) => r.ev === 'body' || r.ev === 'address');
    assert.ok(asked.length > 0, 'the kit is asked to read the run\'s requests');
    for (const r of asked) seen[r.ev].add(r.kind);
  });
}

test('each kit answers as it did before the transport was handed the library\'s, and the library\'s reads what the replays hand alike', { skip }, () => {
  const before = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const now = answersAt(PLUGIN);
  assert.deepEqual(now.transport, before.transport, 'a transport that is handed no kit makes one that answers as before');
  assert.deepEqual(now.library, before.library, 'the library\'s kit answers as before');
  // The run settlements' kit now reads as the transport's own did, so a transport handed it answers as one that made its own
  // (engine/build/run-settlements.js); it answered otherwise only for an ArrayBuffer or a number, which no port hands as a body.
  assert.deepEqual(now.settlements, before.transport, 'the run settlements\' kit reads as a transport\'s own');
  // Every body and address the replays handed the kit (recorded by the cases above): the library's kit and the transport's own
  // answer alike for each such kind, so handing the library's changes no answer the command line's transport gets.
  const bodies = { string: ['text', 'empty'], buffer: ['buffer'], null: ['null'], undefined: ['undefined'] };
  for (const kind of seen.body) {
    assert.ok(bodies[kind], `a body of kind ${kind} is one the fixture covers`);
    for (const row of Object.keys(before.library.classify).filter((r) => bodies[kind].includes(r.split(' ')[1]))) {
      assert.deepEqual(before.library.classify[row], before.transport.classify[row], row);
    }
  }
  for (const kind of seen.address) {
    assert.ok(['absolute', 'relative'].includes(kind), `an address of kind ${kind} is one the fixture covers`);
    for (const row of Object.keys(before.library.apiPath)) assert.deepEqual(before.library.apiPath[row], before.transport.apiPath[row], row);
  }
});
