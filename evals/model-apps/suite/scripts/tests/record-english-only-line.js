#!/usr/bin/env node
'use strict';
// Record what a release does with one English app in an organization of English alone (helpers/english-only-line.js), as features/english-only-line.test.js holds
// this checkout to it. Run over a checkout of that release, or an archive of its plugins/model-apps and evals/model-apps/suite/scripts:
//   node scripts/tests/record-english-only-line.js --checkout <dir> --out scripts/tests/fixtures/english-only-line.json.gz
// No test writes the fixture.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { runLine } = require('./helpers/english-only-line.js');

async function main() {
  const valueOf = (name) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined; };
  const [checkout, out] = [valueOf('--checkout'), valueOf('--out')];
  if (!checkout || !out) throw new Error('usage: record-english-only-line.js --checkout <dir> --out <file>');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'english-line-'));
  const recorded = await runLine({ checkout: path.resolve(checkout), root });
  fs.writeFileSync(path.resolve(out), zlib.gzipSync(JSON.stringify(recorded), { level: 9 }));
  for (const [name, steps] of Object.entries(recorded)) for (const s of steps) console.log(`${name}: ${s.step}, ${s.requests.length} requests, ${s.stop ? s.stop.slice(0, 90) : 'done'}`);
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
