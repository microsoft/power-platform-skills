'use strict'; // @test area=build layer=unit kind=behaviour
// The old-format workspace fixtures (fixtures/old-workspaces, helpers/old-workspaces.js): the folders today's route leaves behind,
// kept so a later version can be shown to reopen them. They are static: nothing here rewrites them, and a change to one is a
// change to the evidence, so each file's bytes are held by digest.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const ws = require('./helpers/old-workspaces.js');

test('the fixture folder holds one fixture per listed recording, and nothing else', () => {
  const dir = path.dirname(ws.fixturePath(ws.FIXTURES[0]));
  assert.deepEqual(fs.readdirSync(dir).sort(), ws.FIXTURES.map((id) => path.basename(ws.fixturePath(id))).sort());
});

test('each fixture file is the text it was taken with: its digest still matches', () => {
  for (const id of ws.FIXTURES) {
    const fixture = ws.readFixture(id);
    assert.equal(fixture.source.takenAt, ws.TAKEN_AT, id);
    assert.ok(fixture.files.some((f) => f.path.includes('/.maker-workspace/')), `${id} holds a workspace`);
    for (const f of fixture.files) {
      if (typeof f.text === 'string') assert.equal(ws.sha256(f.text), f.sha256, `${id} ${f.path}`);
      else assert.ok(f.goneHolder && Number.isFinite(f.goneHolder.at), `${id} ${f.path}: a file entry is text or a lock left by a gone holder`);
    }
  }
});

// While a recording is still the one a fixture was taken from (the same source commit), the fixture is exactly its header's
// folder. Once the recording is made again, from another commit or on another route, the fixture stays as it was: that is its use.
test('a fixture is its recording\'s starting folder, for as long as that recording is unchanged', () => {
  let tied = 0;
  for (const id of ws.FIXTURES) {
    const fixture = ws.readFixture(id);
    if (ws.recordingHeader(id).source.sha !== fixture.source.sha) continue;
    assert.deepEqual(ws.fixtureOf(id), fixture, id);
    tied += 1;
  }
  process.stdout.write(`# ${tied} of ${ws.FIXTURES.length} fixtures still tied to their recording\n`);
});

test('a fixture lays out as the folder its command starts in: each text file byte for byte, a lock as a lock file', () => {
  for (const id of ws.FIXTURES) {
    const run = makeTempDir('old-ws-');
    const cwd = ws.materialize(id, run);
    assert.ok(fs.statSync(cwd).isDirectory(), id);
    for (const f of ws.readFixture(id).files) {
      const file = path.join(run, ...f.path.replace(/^<run>\//, '').split('/'));
      if (typeof f.text === 'string') assert.equal(ws.sha256(fs.readFileSync(file, 'utf8')), f.sha256, `${id} ${f.path}`);
      else assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).at, f.goneHolder.at, `${id} ${f.path}`);
    }
  }
});
