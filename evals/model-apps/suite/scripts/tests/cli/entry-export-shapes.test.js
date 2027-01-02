'use strict'; // @test area=cli layer=entry kind=guard
// What a caller that requires an entry script gets must not change when the entry loads its libraries later: every export keeps its
// type and, for a function, its name, arity, constructibility and identity (a library function the entry passes on is THE library
// function, not a forwarder standing in for it). The golden was recorded from the entries as they were before they loaded lazily
// (helpers/entry-export-shapes.js --write, run against that code); it is not re-recorded to make a change pass.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { GOLDEN, shapes } = require('../helpers/entry-export-shapes.js');

test('every entry script exports what it exported before it loaded lazily', async () => {
  const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const now = await shapes();
  assert.deepEqual(Object.keys(now).sort(), Object.keys(want).sort(), 'the entries with a require.main guard');
  assert.ok(Object.values(want).every((s) => s.exports), 'each entry was inspected, not refused');
  for (const entry of Object.keys(want)) assert.deepEqual(now[entry], want[entry], entry);
});

// The golden's `envAtLoad` lists the plugin's variables each entry reads when it is required. Reading the key is half of it: the
// value must be the one of that moment, so a caller that requires the entry and then changes the variable still gets the value
// from when the entry loaded (MODEL_APPS_LEXER_ALONE, which the page readers used to read as the entry loaded them).
test('an entry keeps the page-reader switch its process had when the entry loaded', () => {
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const scripts = path.resolve(PLUGIN_ROOT, 'scripts');
  for (const entry of ['build-model-app.js', 'verify-model-app.js', 'download-model-app.js']) {
    const script = `delete process.env.MODEL_APPS_LEXER_ALONE;
      require(${JSON.stringify(path.join(scripts, entry))});
      process.env.MODEL_APPS_LEXER_ALONE = '1';
      process.stdout.write(String(require(${JSON.stringify(path.join(scripts, 'host', 'typescript-views.js'))}).parserCheckEnabled()));`;
    const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'true', `${entry}: the parser check follows a value set after the entry loaded`);
  }
});