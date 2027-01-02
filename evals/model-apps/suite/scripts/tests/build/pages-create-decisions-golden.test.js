'use strict'; // @test area=build layer=recorded kind=golden
// The pages phase's create part (setupPageCreation), pinned as recorded from the code before it read its page readers from the writer's
// `pageViews` port and before it moved into the engine: every halt of the source scan word for word, what the scan keeps (hash, text,
// warnings), and the order a create writes its pending record, sends, and records its verdict or its receipt. A create makes a page in a
// user's environment, so the record is never regenerated to make this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('../fixtures/pages-create-decisions.golden.json');
const { pagesCreateTranscript } = require('../../../engine/tests/helpers/pages-create-cases.js');
const { setupPageCreation } = require('../../../../../../plugins/model-apps/engine/build/writer/pages-create.js');
const { nodeWriterPorts } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');

test('pages create: the scan halts, what it keeps, and the record → send → verdict order answer exactly as recorded', async () => {
  const ports = nodeWriterPorts();
  const transcript = await pagesCreateTranscript({ setupPageCreation, sha256Hex: ports.hash.sha256Hex, pageViews: ports.pageViews });
  for (const part of Object.keys(GOLDEN)) {
    for (const name of Object.keys(GOLDEN[part])) assert.deepStrictEqual(transcript[part][name], GOLDEN[part][name], `${part}: ${name}`);
  }
  assert.deepStrictEqual(Object.keys(transcript), Object.keys(GOLDEN));
});
