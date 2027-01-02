'use strict'; // @test area=architecture layer=unit kind=guard
// The callers of the AMBIENT theme read route (host/app-theme-reads.js, scoped by AsyncLocalStorage), a shrink-only ratchet. The
// download captures an app's theme through the explicit route (engine/gates/session-root.js, the gate run's `themeRead` facet); the
// build and verify still open their theme scopes the ambient way, around work that is not only reads. AsyncLocalStorage is a Node
// API, so no caller may be added: a new theme operation takes the explicit route, and a caller that moves off the ambient one
// lowers its count here (an entry at 0 is deleted). A use is a line of code (not a comment) outside the ambient module that names
// its port (`ambientThemeReads`), asks an SDK for the ambient guard (`themeReads: true`), or loads the module.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(PLUGIN_ROOT);
const SOURCES = ['scripts', 'engine'];
// The module is its command-line binding and the policy that binding makes its guard from; neither is a caller of the route.
const AMBIENT_MODULES = new Set(['scripts/host/app-theme-reads.js', 'engine/features/app/app-theme-reads.js']);
const USE = /\bambientThemeReads\b|\bthemeReads: true\b|require\(['"][^'"]*app-theme-reads(?:\.js)?['"]\)/;
// Generated or vendored: never a caller of the plugin's own modules.
const SKIP = new Set(['scripts/host/sdk-bundle.js']);

const BASELINE = Object.freeze({
  // The engine build root's one theme registry (engine/build/apply-lease-ports.js createLeaseThemes): it binds the theme runs once per root,
  // opened only by base name and only for the lease being worked, so a family never looks a run up ambiently. It loads the module
  // for that binding and the base names alone; the count is of lines, so this entry cannot narrow the use further than that.
  'engine/build/apply-lease-ports.js': 1,
  'scripts/host/maker-sdk.js': 1, // the loader behind the SDK option `themeReads` (engine/transport/sdk-session.js)
  // The ambient route's theme run, handed the build by its composition (nodeWriterDefaults themeRun): the writer's own part
  // (engine/build/writer/run-notes.js themeRunOf) asks the default and names no ambient route of its own.
  'scripts/host/sdk-build.js': 1,
  // verify's theme reader, split from its command (scripts/verify-model-app.js, 3): the request for its SDK, in the engine's reader rules;
  // the SDK made with the guard, in the command's Node environment; the theme run's module, loaded through the command's own require at
  // the read, as the command always loaded it.
  'engine/verify/verify-reader.js': 1,
  'scripts/host/verify-node.js': 1,
  'scripts/verify-model-app.js': 1,
});

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'tests' && entry.name !== 'node_modules') walk(abs, out); } else if (entry.name.endsWith('.js')) out.push(abs);
  }
  return out;
}
const isComment = (line) => /^\s*(\/\/|\*|\/\*)/.test(line);

function ambientUses() {
  const uses = {};
  for (const abs of SOURCES.flatMap((dir) => walk(path.join(ROOT, dir), []))) {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/');
    if (AMBIENT_MODULES.has(rel) || SKIP.has(rel)) continue;
    const count = fs.readFileSync(abs, 'utf8').split(/\r?\n/).filter((line) => !isComment(line) && USE.test(line)).length;
    if (count) uses[rel] = count;
  }
  return uses;
}

test('the ambient theme read route has no caller beyond its baseline, and the download is not one', () => {
  const uses = ambientUses();
  assert.equal(uses['scripts/download-model-app.js'], undefined, 'the download captures the theme through the explicit route');
  for (const [file, count] of Object.entries(uses)) {
    assert.ok(file in BASELINE, `${file} uses the ambient theme read route (${count} line(s)): take the explicit route (engine/gates/session-root.js theme families) instead`);
    assert.ok(count <= BASELINE[file], `${file} has ${count} ambient theme read uses, more than its baseline ${BASELINE[file]}`);
  }
  // Shrink-only: a count that fell is lowered here, so the ratchet holds at the new level.
  assert.deepEqual(uses, BASELINE, 'an ambient theme read use was removed: lower BASELINE to match (delete an entry at 0)');
});
