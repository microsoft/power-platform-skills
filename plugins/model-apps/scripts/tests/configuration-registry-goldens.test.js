'use strict'; // @test area=build layer=unit kind=golden
// The two configuration registries a build keeps by object identity — the protected body's creation adapter and the create writer's
// bridge — answer as they did before their logic moved into the engine. The vectors (helpers/configuration-registry-vectors.js) were run
// on the library modules as they were before, and fixtures/configuration-registry-goldens.json is what they answered. Here they run
// again over the library modules every importer still requires, and each answer must be that fixture byte for byte.
//
// `node scripts/tests/configuration-registry-goldens.test.js --write` rewrites the fixture from the Node answers. It was run ONCE,
// before the change; running it again after a behaviour change would bless the change, which is the one thing this file exists to catch.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const V = require('./helpers/configuration-registry-vectors.js');

const FIXTURE = path.join(__dirname, 'fixtures', 'configuration-registry-goldens.json');

async function nodeAnswers() {
  return {
    bodyCreates: await V.bodyCreatesVectors(require('../lib/configuration-body-creates.js')),
    bridge: V.bridgeVectors(require('../lib/configuration-create-bridge.js')),
  };
}

if (process.argv.includes('--write')) {
  nodeAnswers().then((answers) => {
    fs.writeFileSync(FIXTURE, `${JSON.stringify(Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, JSON.parse(v)])), null, 1)}\n`);
    process.stdout.write(`wrote ${path.basename(FIXTURE)}\n`);
  });
} else {
  const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const same = (group, answer) => assert.deepStrictEqual(JSON.parse(answer), golden[group], group);

  test('Node: the library registries answer as they did before their logic moved', async () => {
    const answers = await nodeAnswers();
    assert.deepStrictEqual(Object.keys(answers).sort(), Object.keys(golden).sort());
    for (const [group, answer] of Object.entries(answers)) same(group, answer);
  });
}
