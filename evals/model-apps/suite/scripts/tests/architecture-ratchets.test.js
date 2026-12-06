'use strict'; // @test area=architecture layer=entry kind=guard
// The architecture ratchets on the real plugin tree: each measurement must equal its committed baseline in
// scripts/tests/architecture-baselines/. A failure says what grew (fix the code) or what shrank (run the
// --lower command it prints and commit the baseline). docs/architecture/guardrails.md explains each one;
// architecture-checker.test.js proves on fixtures that each rule bites.
const test = require('node:test');
const assert = require('node:assert/strict');
const arch = require('./helpers/architecture');

for (const name of Object.keys(arch.measures)) {
  test(`architecture ratchet: ${name} matches its baseline`, () => {
    const failure = arch.ratchetFailure(name);
    assert.equal(failure, null, failure || undefined);
  });
}

test('architecture ratchet: every require in production code is a literal path the graph can follow', () => {
  // A computed require hides an edge from every graph rule. The two known ones load a file chosen at run
  // time on purpose (a telemetry resolver beside its config, an icon module named on the command line); a
  // new one must be justified here, so a reviewer sees it. scripts/tests/helpers/az-guard.js is in the graph only while the
  // runner (scripts/run-tests.js) is in the plugin folder; it reaches the plugin's process runner through helpers/plugin-root.js,
  // because pcf carries the same file and its copy must reach pcf's own runner. It leaves the graph with the suite.
  const allowed = new Set(['scripts/lib/telemetry/lib/resolver-loader.js', 'scripts/regenerate-verified-icons.js', 'scripts/tests/helpers/az-guard.js']);
  const nodes = arch.buildGraph();
  const dynamic = [...nodes.values()]
    .filter((n) => n.kind === 'source' && n.dynamicRequires.length && !allowed.has(n.key))
    .map((n) => `${n.key}:${n.dynamicRequires.join(',')}`);
  assert.deepEqual(dynamic, [], `require with a computed argument: ${dynamic.join('; ')}. Require a literal path.`);
  const missing = [...nodes.values()].flatMap((n) => n.missing.map((m) => `${n.key}:${m.line} '${m.spec}'`));
  assert.deepEqual(missing, [], `relative require that resolves to no file: ${missing.join('; ')}`);
});
