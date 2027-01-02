'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The verify pass (engine/verify/verify-spec.js and its family modules) runs in a bare V8 realm with no Node (helpers/bare-vm.js): every
// pass recorded from the code before it moved into the engine (scripts/tests/golden/verify-spec-goldens.json.gz; the same records
// scripts/tests/build/verify-spec-goldens.test.js replays on Node through the old path) is replayed in the realm over its recorded reads and
// the host's ports in memory — each answering what the recorded pass's port answered, call by call — and reports what it reported, or
// throws what it threw, taking the same reads in the same order and every recorded port answer. The app-scope AI proof is the engine's
// own (engine/features/app/ai-app-settings.js) over a wait that settles at once: its reads are recorded reads too. A module that
// reaches a Node global fails the proof: a planted mutant shows it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const vm = require('node:vm');
const { loadBare } = require('./helpers/bare-vm.js');

const FIXTURE = path.join(__dirname, '..', '..', 'scripts', 'tests', 'golden', 'verify-spec-goldens.json.gz');
const TEXT = zlib.gunzipSync(fs.readFileSync(FIXTURE)).toString('utf8');

// Evaluated in the realm, so every value it makes is the realm's own: the records are parsed by the realm's JSON, and the report is
// compared as the realm's JSON text. Answers, per record that differs, its source and what differed.
function realmProof(api, text) {
  const { createVerifySpec } = api.verify;
  const { replay, memoryPorts } = api.replay;
  const wait = () => Promise.resolve();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  return (async () => {
    const { records } = JSON.parse(text);
    const failures = [];
    for (const rec of records) {
      const memory = memoryPorts(rec);
      const { verifySpec } = createVerifySpec({
        ...memory.ports,
        aiSettings: { proveAppOverride: (read, id, setting, opts) => api.ai.proveAppOverride(read, id, setting, opts, wait) },
      });
      const got = await replay(rec, verifySpec);
      const problems = [];
      const want = rec.report !== undefined ? { report: rec.report } : { error: rec.error };
      if (!same(got.report !== undefined ? { report: got.report } : { error: got.error }, want)) {
        problems.push(`answer ${JSON.stringify(got.report !== undefined ? got.report : got.error).slice(0, 300)}`);
      }
      if (got.log.mismatches.length) problems.push(`unrecorded reads ${JSON.stringify(got.log.mismatches).slice(0, 300)}`);
      if (got.log.unused().length) problems.push('recorded reads not taken');
      if (!same(got.log.order, rec.order)) problems.push('read order');
      if (memory.left().length) problems.push(`port answers not taken: ${memory.left().join(', ')}`);
      if (problems.length) failures.push(`${rec.source}: ${problems.join('; ')}`);
    }
    return JSON.stringify({ count: records.length, failures });
  })();
}

async function proveInRealm(transform) {
  const { exports, context } = loadBare({
    verify: 'verify/verify-spec.js',
    replay: 'tests/helpers/verify-goldens-replay.js',
    ai: 'features/app/ai-app-settings.js',
  }, transform ? { transform } : {});
  const proof = vm.runInContext(`(${realmProof.toString()})`, context);
  return JSON.parse(await proof(exports, TEXT));
}

test('every recorded verify pass reports the same in a bare V8 realm, over its recorded reads and the host ports in memory', async () => {
  const { count, failures } = await proveInRealm();
  assert.ok(count > 150, `the goldens hold ${count} passes`);
  assert.deepEqual(failures, []);
});

test('a verify module that reaches a Node global fails the bare-realm proof', async () => {
  const MUTATED = path.join('verify', 'verify-spec.js');
  const head = 'async function verifySpec(spec, read, opts = {}) {';
  const transform = (abs, source) => {
    if (!abs.endsWith(MUTATED)) return source;
    assert.ok(source.includes(head), 'the mutant has its place');
    return source.replace(head, `${head} if (process.env.MODEL_APPS_VERIFY_MUTANT) return null;`);
  };
  const { count, failures } = await proveInRealm(transform);
  assert.equal(failures.length, count);
  assert.match(failures[0], /process is not defined/);
});
