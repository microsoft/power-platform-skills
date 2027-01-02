'use strict'; // @test area=hosts layer=root kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A solution package is megabytes, and planning its promotion encodes all of it as base64 before the first request. The encoding is
// the host codec's (engine/ports/promotion-codec.js encodeBase64): Node's is native (scripts/host/node/promotion-codec.js), as the
// planner's own Buffer encoding was before it moved, so it costs the output string alone. A pure encoder that built a string per
// three bytes held ~17 times the package on the JS heap: with a 96 MiB old-generation budget an 8 MiB package ended the worker
// (ERR_WORKER_OUT_OF_MEMORY) before either environment was read, and the maker got no refusal at all. Here the real entry and SDK
// must reach the same two reads and the same refusal under that budget, and the engine's pure encoder (the bare-V8 host's) must
// encode the same package under it too, byte for byte what Buffer writes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { zipOf } = require('../helpers/translation-export.js');
const { NODE_CODEC } = require('../../../../../../plugins/model-apps/scripts/host/node/promotion-codec.js');

const BUDGET_MB = 96;
const pattern = (n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i += 1) b[i] = (i * 2654435761) >>> 24; return b; };
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

function inWorker(data) {
  return new Promise((resolve) => {
    const worker = new Worker(path.join(SORTED_TESTS_DIR, 'helpers', 'promotion-memory-worker.js'), { workerData: data, resourceLimits: { maxOldGenerationSizeMb: BUDGET_MB } });
    let answer;
    worker.on('message', (m) => { answer = m; });
    worker.on('error', (error) => { answer = { died: error.code || String(error) }; });
    worker.on('exit', () => resolve(answer));
  });
}

// An SDK-readable solution: the three manifests and an 8 MiB web resource stored uncompressed, 8,389,823 bytes in all.
function bigSolution() {
  const solution = '<?xml version="1.0" encoding="utf-8"?><ImportExportXml version="9.2" SolutionPackageVersion="9.2" languagecode="1033"><SolutionManifest>'
    + '<UniqueName>ContosoTickets</UniqueName><Version>1.0.0.0</Version><Managed>1</Managed><Publisher><UniqueName>contoso</UniqueName>'
    + '<CustomizationPrefix>contoso</CustomizationPrefix></Publisher><RootComponents/></SolutionManifest></ImportExportXml>';
  const file = path.join(makeTempDir('promotion-memory-'), 'solution.zip');
  fs.writeFileSync(file, zipOf([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/octet-stream"/></Types>' },
    { name: 'solution.xml', data: solution },
    { name: 'customizations.xml', data: '<?xml version="1.0"?><ImportExportXml><Entities/></ImportExportXml>' },
    { name: 'WebResources/big.bin', data: pattern(8 * 1024 * 1024) },
  ], { method: 0 }));
  return file;
}

test(`an 8 MiB package is planned to the same two reads and refusal within a ${BUDGET_MB} MiB heap (the real entry and SDK)`, { timeout: 300000 }, async () => {
  const answer = await inWorker({ kind: 'plan', file: bigSolution() });
  assert.deepEqual(answer, { seen: {
    requests: [
      'GET https://contoso-dev.crm.dynamics.com/api/data/v9.0/WhoAmI',
      "GET https://contoso-dev.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType'Default'",
    ],
    ok: false, code: 'PROMOTION_VERIFICATION_UNAVAILABLE', applied: false,
  } });
});

test(`the engine's pure encoder encodes an 8 MiB package within a ${BUDGET_MB} MiB heap, as Buffer does`, { timeout: 300000 }, async () => {
  const size = 8 * 1024 * 1024 + 1;
  const want = pattern(size).toString('base64');
  assert.deepEqual(await inWorker({ kind: 'encode', size }), { seen: { length: want.length, sha256: sha(want) } });
});

// The Node codec's base64 is the bytes the planner wrote before it took a codec (Buffer#toString('base64')): every length 1 to
// 4,099 (each padding residue, many times), the reviewed sizes up to 64 KiB + 1, and the 8,389,537-byte package, on a Buffer, a
// plain Uint8Array and a view at an offset into a larger buffer.
test('the Node codec encodes every package as the planner did before it moved', () => {
  const sizes = [...Array.from({ length: 4099 }, (_, i) => i + 1), 8191, 8192, 8193, 65535, 65536, 65537, 8389537];
  const largest = pattern(8389537 + 7);
  for (const n of sizes) {
    const old = largest.subarray(0, n);
    const want = sha(old.toString('base64'));
    assert.equal(sha(NODE_CODEC.encodeBase64(old)), want, `${n} bytes`);
    if (n < 70000 || n === 8389537) {
      assert.equal(sha(NODE_CODEC.encodeBase64(new Uint8Array(old))), want, `${n} bytes, a plain Uint8Array`);
      assert.equal(sha(NODE_CODEC.encodeBase64(largest.subarray(7, 7 + n))), sha(largest.subarray(7, 7 + n).toString('base64')), `${n} bytes at an offset`);
    }
  }
});
