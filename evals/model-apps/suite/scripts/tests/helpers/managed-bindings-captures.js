'use strict';
// What the managed binding store reaches of the Node host and when it takes it (helpers/managed-bindings-captures-child.js), read from
// the plugin at `root`: for each library function and global, the moment the store takes it — when its module loads (`load`), when a
// handle opens (`open`), or at each call (`call`) — and the receiver it is called with; plus the three embedder probes' answers.
//
//   node helpers/managed-bindings-captures.js --write <plugin root>   records fixtures/managed-bindings-captures.json from that plugin
//                                                                     (it was recorded from the code before the store was cut in two)
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('./temp-dirs.js');

const CHILD = path.join(__dirname, 'managed-bindings-captures-child.js');
const FIXTURE = path.join(__dirname, '..', 'fixtures', 'managed-bindings-captures.json');

function childAnswer(root, mode) {
  const ws = makeTempDir(`mb-captures-${mode}-`);
  const run = spawnSync(process.execPath, [CHILD, root, ws, mode], {
    encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' }, maxBuffer: 16 * 1024 * 1024,
  });
  if (run.status !== 0) throw new Error(`the capture child (${mode}) failed: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

function captureTable(root) {
  const runs = Object.fromEntries(['load', 'open', 'call'].map((mode) => [mode, childAnswer(root, mode)]));
  const names = [...new Set(Object.values(runs).flatMap((r) => Object.keys(r)))].sort();
  const table = Object.fromEntries(names.map((name) => {
    const taken = runs.call[name] ? 'call' : runs.open[name] ? 'open' : 'load';
    return [name, { taken, receiver: (runs.load[name] || runs.open[name] || runs.call[name]).receiver }];
  }));
  return { table, probe: childAnswer(root, 'probe') };
}

if (require.main === module) {
  const [flag, root] = process.argv.slice(2);
  if (flag !== '--write' || !root) {
    process.stderr.write('usage: node managed-bindings-captures.js --write <plugin root>\n');
    process.exit(2);
  }
  fs.writeFileSync(FIXTURE, `${JSON.stringify(captureTable(path.resolve(root)), null, 2)}\n`);
}

module.exports = { captureTable, FIXTURE };
