#!/usr/bin/env node
'use strict';
// Records the route oracle's read trail (fixtures/sdk-read-trail.recorded.json): the read slice of helpers/sdk-read-slice.js run on the
// retired call shape - the facade's own members, `sdk.member(...)` - which is what every reader called before readers left it.
// sdk-routes.test.js holds every home a reader reads from to this recording. It is history once readers have moved: re-recording it
// from a tree where they have would compare the move with itself, so it is recorded from the revision before the move and never again.
//
//   node scripts/tests/record-sdk-read-trail.js [--out <file>]
//
// --out <file> writes elsewhere (default: the fixture). The description names the SDK bundle by its SHA-256, and no revision of this
// repository: the recording's provenance is what it was recorded through (the facade) and the bundle that answered.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const { runReadSlice } = require('./helpers/sdk-read-slice.js');

function parseArgs(argv) {
  const opts = { out: path.join(__dirname, 'fixtures', 'sdk-read-trail.recorded.json') };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out' && argv[i + 1]) opts.out = path.resolve(argv[(i += 1)]);
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const vendor = path.join(PLUGIN_ROOT, 'scripts', 'vendor');
  // Node adapters first: they install the headless `window` the hosted core needs at load, then require the core.
  require(path.join(vendor, 'cds-maker-sdk.node.cjs'));
  const core = require(path.join(vendor, 'cds-maker-sdk.v2.core.cjs'));
  const { withVendoredCompiler } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'maker-sdk.js'));
  const { createMakerSdkFactory } = require(path.join(PLUGIN_ROOT, 'engine', 'transport', 'sdk-facade.js'));
  const bundleSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(vendor, 'cds-maker-sdk.v2.core.cjs'))).digest('hex');
  const { reads, unexpected } = await runReadSlice({
    open: () => withVendoredCompiler(createMakerSdkFactory(core, { parseUrl: (text) => new URL(text) })),
    write: (sdk, member, args) => sdk[member](...args),
    read: (sdk, family, member, args) => sdk[member](...args),
  });
  const recording = {
    description: `The read slice of helpers/sdk-read-slice.js as the facade's own members answered it. Recorded through the fa\u00e7ade before callers moved; SDK bundle SHA-256 ${bundleSha} (cds-maker-sdk.v2.core.cjs). Recorded with record-sdk-read-trail.js. History: never re-recorded.`,
    reads,
    unexpected,
  };
  fs.writeFileSync(opts.out, `${JSON.stringify(recording, null, 2)}\n`);
  process.stdout.write(`${reads.length} reads recorded to ${opts.out}\n`);
}

main().catch((error) => { process.stderr.write(`${error && error.stack ? error.stack : error}\n`); process.exit(1); });
