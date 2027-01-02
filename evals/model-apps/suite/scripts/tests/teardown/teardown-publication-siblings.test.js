'use strict'; // @test area=teardown layer=root kind=guard

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { publishAcrossSibling, publishOf } = require('../helpers/gate-pairs-dispatch.js');

test('a publication trimmed before its dispatch note stays trimmed across a sibling send', async () => {
  const { suspended, wire, outcomes } = await publishAcrossSibling();
  assert.deepEqual(outcomes, ['204', '204', '204']);
  assert.deepEqual(suspended, [publishOf(['contoso_milestone'])], 'only the sibling sent while the first publication was suspended');
  assert.deepEqual(wire.slice(1), [
    publishOf(['contoso_project']),
    publishOf(['contoso_task']),
  ], 'the resumed publication keeps its trim; a fresh call can publish the released table');
});
