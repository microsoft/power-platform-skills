'use strict'; // @test area=build layer=unit kind=golden
// What table provisioning sends, says and answers over the scenarios a build meets (engine/tests/helpers/entity-provision-vectors.js
// makes them): a create, a column added, a label changed, a table adopted, a refused create, a run that fails part-way and the run
// again, a create refused with the lag of a table just made, the length a halted run owes, the sample rows, the solution, the
// runner's halts and the authoring language. Pinned as a golden of plain data captured from the module before it was made to take its
// waits, clock, jitter and stderr from its caller, so a change that alters one request, its order, one word or one exit code fails.
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { entityProvisionVectors, seamsFor } = require('../../engine/tests/helpers/entity-provision-vectors.js');

const GOLDEN = path.join(__dirname, 'golden', 'entity-provision-vectors.json');
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;

// A line written to the process's stderr while the vectors run is taken into the lines of the run that wrote it, as a line handed to
// the run's own stderr writer is; `direct` counts the lines that took the process's stream.
async function capturingStderr(run) {
  const capture = { current: null, direct: 0 };
  const seams = (io) => { const s = seamsFor(io); capture.current = s; return s; };
  const write = process.stderr.write;
  process.stderr.write = (chunk) => { capture.direct += 1; capture.current.writeStderr(String(chunk)); return true; };
  try {
    return { vectors: await run(seams), direct: capture.direct };
  } finally {
    process.stderr.write = write;
  }
}

test('table provisioning sends, says and answers what the golden holds (Node, library module)', async () => {
  const ep = require('../lib/entity-provision.js');
  const { vectors } = await capturingStderr((seams) => entityProvisionVectors(ep, { seams }));
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(vectors));
  assert.equal(text(vectors), fs.readFileSync(GOLDEN, 'utf8'));
});
