'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { before, describe, test } = require('node:test');
const { copyPlugin } = require('./helpers/route-oracle-kit.js');
const { recordingsDir, recordingsSkip } = require('./helpers/recordings-dir.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const skip = recordingsSkip('route-oracle');

describe('engine teardown replays recorded command lines without repository history', {
  concurrency: 4, skip,
}, () => {
  let archive;
  before(() => {
    archive = copyPlugin(null, makeTempDir('teardown-recording-replay-'));
    assert.ok(!fs.existsSync(path.join(archive.root, '.git')));
    assert.ok(!fs.existsSync(path.join(archive.copy, '.git')));
    assert.ok(!fs.existsSync(path.join(archive.copy, 'scripts', 'tests', 'fixtures', 'route-oracle', 'teardown', 'scenarios.js')));
  });
  const dir = path.join(recordingsDir('route-oracle'), 'teardown');
  if (skip) return;
  const files = fs.readdirSync(dir).filter((file) => file.endsWith('.jsonl') && file !== 'gate-below-entry.jsonl');
  assert.ok(files.includes('no-debt.jsonl'), 'the teardown recordings are installed');
  for (const file of files) {
    const name = path.basename(file, '.jsonl');
    test(name, async () => {
      const helpers = path.join(archive.copy, 'scripts', 'tests', 'helpers');
      const { runOn } = require(path.join(helpers, 'teardown-both-routes.js'));
      const replay = path.join(helpers, 'teardown-recording-replay.js');
      const scenario = require(replay).scenarios[name];
      const start = fs.mkdtempSync(path.join(archive.root, 'start-'));
      assert.deepEqual(fs.readdirSync(start), [], 'only the recording may seed the workspace');
      scenario.setup(start);
      const seen = await runOn('engine', replay, name, start, { root: archive.root });
      const diff = scenario.compare(seen);
      assert.deepEqual(diff, [], `${name}:\n${diff.slice(0, 15).join('\n')}`);
    });
  }
});
