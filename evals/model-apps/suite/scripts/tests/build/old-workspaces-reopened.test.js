'use strict'; // @test area=build layer=recorded kind=transition
// The app folders an earlier version left (fixtures/old-workspaces, helpers/old-workspaces.js), reopened by the command each was left for.
// old-workspaces.test.js holds the fixtures' bytes; this runs this version over them.
//
// Each fixture is the starting folder of a route-oracle scenario as an earlier version wrote it: the SDK's copies in format 1, beside the
// build's own receipts, bindings and locks. The scenario's recording starts from the folder THIS version leaves after the same earlier run,
// and holds every request the command then sends with the environment's answer to it. So the command is run on the old folder against the
// recording's answers and must send the same requests in the same order, print the same result and end the same: whatever it could no longer
// read of the older folder - a receipt, a binding, a copy it now takes for changed or for missing - shows as another request, and one the
// recording has no answer to fails the run. What differs is the notice that the folder is being upgraded, from the commands that write it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');
const recorder = require('../helpers/route-oracle-recorder.js');
const kit = require('../helpers/route-oracle-kit.js');
const ws = require('../helpers/old-workspaces.js');

const NOTICE = /^\u26a0 the app folder\u2019s workspace is in an older format[^\n]*\n {2}\S+\n[^\n]*\n/m;
// The commands that write the folder upgrade it; a plan, a verify and this teardown (whose folder holds bindings alone) do not.
const UPGRADES = /^(?:build|data)\//;

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
// The fixture's files. Ids the build mints are the n-th draws of a seeded run, and the environment counts its own, so another draw or row before one (the creation
// record's, for one) gives it another number in this version: each is written as the recording has it. The n-th file of a kind is the n-th there, and what it
// names is told by the ids in its path and, where both name as many, in its text; an id the recording has in another place too is moved with all the others at once.
function filesOf(id, header) {
  const { files } = ws.workspaceOf(ws.readFixture(id));
  const byKind = (list) => {
    const kinds = new Map();
    for (const f of [...list].sort((a, b) => (a.path < b.path ? -1 : 1))) { const kind = f.path.replace(GUID, '<id>'); kinds.set(kind, [...(kinds.get(kind) || []), f]); }
    return kinds;
  };
  const now = byKind(header.inputs.files);
  const moved = new Map();
  const pair = (was, is) => {
    if (was.length !== is.length) return;
    was.forEach((one, i) => { assert.ok(!moved.has(one) || moved.get(one) === is[i], `${id}: ${one} is two things of the recording`); moved.set(one, is[i]); });
  };
  for (const [kind, list] of byKind(files)) {
    const there = now.get(kind) || [];
    if (there.length !== list.length) continue;
    list.forEach((f, i) => { pair(f.path.match(GUID) || [], there[i].path.match(GUID) || []); pair(JSON.stringify(f).match(GUID) || [], JSON.stringify(there[i]).match(GUID) || []); });
  }
  return JSON.parse(JSON.stringify(files).replace(GUID, (one) => moved.get(one) || one));
}
const linesOf = (text) => text.split('\n').slice(1).filter(Boolean).map((line) => JSON.parse(line));
const printed = (lines, stream) => lines.filter((l) => l.ev === stream).map((l) => l.text).join('');
function seen(text) {
  const lines = linesOf(text);
  return {
    sends: lines.filter((l) => l.ev === 'send').map((l) => `${l.op} ${JSON.stringify(l.body ?? null)}`),
    end: lines.find((l) => l.ev === 'end'),
    stdout: printed(lines, 'stdout'),
    stderr: printed(lines, 'stderr'),
  };
}

test('each folder an earlier version left is reopened by its command, which sends, prints and ends as over a folder of this version', { skip: recordingsSkip('route-oracle'), concurrency: 3 }, async (t) => {
  await Promise.all(ws.FIXTURES.map((id) => t.test(id, async () => {
    const recording = fs.readFileSync(path.join(kit.ORACLE, `${id}.jsonl`), 'utf8').replace(/\r\n/g, '\n');
    const header = JSON.parse(recording.slice(0, recording.indexOf('\n')));
    const old = { ...header, inputs: { ...header.inputs, files: filesOf(id, header) } };
    const { entry, route } = header.source;
    assert.equal(route, 'product');
    const run = await recorder.runEntry({ header: old, mode: 'replay', workDir: makeTempDir('old-workspace-'), buildRoute: entry === 'scripts/build-model-app.js' ? null : undefined });
    const actual = seen(recorder.oracleLines(old, run));
    const expected = seen(recording);
    assert.deepEqual(actual.sends, expected.sends);
    assert.equal(NOTICE.test(actual.stderr), UPGRADES.test(id), actual.stderr.slice(0, 400));
    assert.deepEqual({ ...actual, stderr: actual.stderr.replace(NOTICE, '') }, expected);
  })));
});
