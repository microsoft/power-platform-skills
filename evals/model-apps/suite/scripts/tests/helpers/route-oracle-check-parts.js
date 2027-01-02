'use strict';
// The replay of every build, data and verify recording (record-route-oracle.js --check), dealt into parts by scenario family so
// that no one test file replays them all: the whole replay took minutes in one file, past what CI gives a single file. Each
// route-oracle-check-<part>.test.js runs one part; route-oracle-build.test.js proves every recording is in exactly one part of
// each set, so a new recording whose family no part names fails there rather than going unreplayed.
// A family matches a recording named the family itself or starting with it and a dash ('interrupted' matches 'interrupted' and
// 'interrupted-visible', not 'interruptedx').
// The six verify scenarios that retry a read each wait out the service's back-off in real time (~26 s each), so they sit in
// parts of their own, three at most, which the recorder replays side by side.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const kit = require('./route-oracle-kit.js');
const { recordingsSkip } = require('./recordings-dir.js');

const VERIFY_READ_RETRIES = ['read-429', 'read-500', 'read-reset'];
const VERIFY_DISPATCH_RETRIES = ['dispatch-read-429', 'dispatch-read-500', 'dispatch-read-reset'];
const VERIFY_REST = [
  'build', 'built-app', 'captions-exported', 'dispatch-built-app', 'dispatch-inspect-components', 'dispatch-malformed-spec', 'dispatch-missing-view',
  'dispatch-read-401', 'dispatch-read-404', 'dispatch-refused-spec', 'dispatch-themed-app', 'inspect-components', 'malformed-spec', 'missing-view',
  'no-solution', 'read-401', 'read-404', 'refused-spec', 'themed-app', 'unbuilt-app', 'unverified-language',
];

// `set`: 'plain' replays as recorded; 'slow-disk' replays verify with each async write held back (kit.SLOW_DISK). Every
// recording of the plain set's operations is in exactly one plain part; every verify recording in exactly one slow-disk part.
const PARTS = Object.freeze({
  'build-1': { set: 'plain', op: 'build', families: ['bpf', 'changed-only', 'cold-representative', 'command-state', 'configuration', 'form-declared', 'full-reapply-unchanged'] },
  'build-2': { set: 'plain', op: 'build', families: ['custom-api', 'dashboard-declared'] },
  'build-3': { set: 'plain', op: 'build', families: ['duplicate-rule', 'interrupted', 'managed-create', 'managed-publish-throttled', 'managed-value-retry', 'page', 'publish-throttled', 'refused-write'] },
  'build-4': { set: 'plain', op: 'build', families: ['column-create-lost', 'relationship-create-lost', 'table-create-cut', 'table-create-lost', 'theme', 'view-create-lost-adopted', 'web-resource', 'whole-build-retry', 'workflow-rule'] },
  data: { set: 'plain', op: 'data', families: ['build-embedded', 'samples', 'stage'] },
  verify: { set: 'plain', op: 'verify', families: VERIFY_REST },
  'verify-read-retries': { set: 'plain', op: 'verify', families: VERIFY_READ_RETRIES },
  'verify-dispatch-retries': { set: 'plain', op: 'verify', families: VERIFY_DISPATCH_RETRIES },
  'verify-slow-disk': { set: 'slow-disk', op: 'verify', families: VERIFY_REST },
  'verify-slow-disk-read-retries': { set: 'slow-disk', op: 'verify', families: VERIFY_READ_RETRIES },
  'verify-slow-disk-dispatch-retries': { set: 'slow-disk', op: 'verify', families: VERIFY_DISPATCH_RETRIES },
});

const inFamily = (name, family) => name === family || name.startsWith(`${family}-`);
const namesOf = (part) => kit.fixtureNames(path.join(kit.ORACLE, PARTS[part].op)).filter((name) => PARTS[part].families.some((f) => inFamily(name, f)));

// The parts of `set` each recording of `op` falls in: one each when the parts are whole.
function partsByRecording(set, op) {
  const found = {};
  for (const name of kit.fixtureNames(path.join(kit.ORACLE, op))) {
    found[name] = Object.keys(PARTS).filter((part) => PARTS[part].set === set && PARTS[part].op === op && PARTS[part].families.some((f) => inFamily(name, f)));
  }
  return found;
}

// The one test of a part file: --check over the part's recordings, each identical.
function checkPart(part) {
  const { set, op } = PARTS[part];
  const skip = recordingsSkip('route-oracle');
  const title = set === 'slow-disk'
    ? `a slow disk does not move an answer: the ${part} part of verify replays identically when each async write is held back`
    : `--check replays the ${part} part of the ${op} recordings identically`;
  test(title, { skip }, (t) => {
    const names = namesOf(part);
    assert.ok(names.length > 0, `the ${part} part names no recording`);
    const work = kit.tempDir(t, `check-${part}`);
    const args = ['--check', '--operation', op, ...names.flatMap((name) => ['--only', name])];
    if (set === 'slow-disk') {
      // The answers are released at joins of the run's own fs requests and Immediates, not after a count of turns, so a write
      // that takes long beside a read still completes before that read's answer; a turn budget let the answer overtake it.
      const preload = path.join(work, 'slow-disk.js');
      fs.writeFileSync(preload, kit.SLOW_DISK);
      args.push('--preload', preload);
    }
    const { status, out } = kit.runner(args, { work });
    assert.equal(status, 0, out);
    for (const name of names) assert.match(out, new RegExp(`ok {3}${op}/${name}: identical`));
    assert.match(out, new RegExp(`route oracle check: ${names.length} ok, 0 failed`));
  });
}

// One recording of a refused read, on a slow machine: the retry leaves after the answers it was recorded after, however long the turns between them take.
function checkSlowTurns(op, name) {
  test(`a slow machine does not move an answer: ${op}/${name} replays identically when each turn of the event loop is slow`, { skip: recordingsSkip('route-oracle') }, (t) => {
    const work = kit.tempDir(t, 'check-slow-turns');
    const preload = path.join(work, 'slow-turns.js');
    fs.writeFileSync(preload, kit.SLOW_TURNS);
    const { status, out } = kit.runner(['--check', '--operation', op, '--only', name, '--preload', preload], { work });
    assert.equal(status, 0, out);
    assert.match(out, new RegExp(`ok {3}${op}/${name}: identical`));
  });
}

module.exports = { PARTS, namesOf, partsByRecording, checkPart, checkSlowTurns };
