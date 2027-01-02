'use strict'; // @test area=architecture layer=root kind=guard

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { evalsDir, recordingsDir } = require('../helpers/recordings-dir.js');

const skip = fs.statSync(evalsDir(), { throwIfNoEntry: false }) ? false : 'evals/model-apps is not installed with the plugin (requires the repository checkout)';

test('the repository checkout has every engine recording set', { skip }, () => {
  const missing = [];
  for (const [name, suffix] of [['route-oracle', '.jsonl'], ['download-oracle', '.json'], ['schedule-replay', '.txt']]) {
    const dir = recordingsDir(name);
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ||
        !fs.readdirSync(dir, { recursive: true, withFileTypes: true }).some((entry) => entry.isFile() && entry.name.endsWith(suffix))) {
      missing.push(dir);
    }
  }
  assert.equal(missing.length, 0, `Missing or empty recording folders:\n${missing.join('\n')}`);
});
