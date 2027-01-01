'use strict'; // @test area=build layer=unit kind=behaviour
// A stable create's draft pins (host/creates-stable-build.js `materialised`): one pin per draft of a create. A draft
// materialised again with the same body keeps the pin it has, and one materialised again with another body is refused —
// so no pin is ever replaced and left set, and a later push of the row after the create ended is never answered by a pin
// nobody releases. Every scenario of helpers/draft-pin-scenarios.js is pinned to its whole outcome and trace: the two
// repeated-draft cases to the corrected behaviour, every other one to exactly what the stable creates did before.
const test = require('node:test');
const assert = require('node:assert/strict');
// The helper replaces the create body's serialisation before creates-stable-build.js is loaded.
const { SCENARIOS, V1 } = require('../helpers/draft-pin-scenarios.js');
const { createStableCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-stable-build.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');

const M = { createStableCreates, createPublicationBarrier };
const send = (name, id = V1) => `send POST savedqueries {"name":"${name}","savedqueryid":"${id}"}`;
const PINNED = `409 create-local-draft-changed: a create whose content is not the draft this build made at ${V1} was not sent: the create of that row is pinned to the draft this build made`;

const EXPECTED = {
  'a draft materialised once, pushed with its body': {
    out: ['ok', '204'], after: '204', trace: [send('Declared'), send('Other')],
  },
  'a draft materialised once, pushed with another body': {
    out: ['ok', PINNED], after: '204', trace: [send('Other')],
  },
  'two drafts in one create, each pushed with its body': {
    out: ['ok', 'ok', '204', '204'], after: ['204', '204'],
    trace: [send('One'), send('Two', 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2'), send('Other'), send('Other', 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2')],
  },
  // Before: the second materialisation pinned the row again and dropped the first pin unreleased, so the push after the
  // create ended was answered that pin's 409, unsent.
  'a draft materialised twice with the same body, pushed with it': {
    out: ['ok', 'ok', '204'], after: '204', trace: [send('Declared'), send('Other')],
  },
  // Before: the second materialisation was pinned too, its pin and the dropped first one each refusing the other's body,
  // so neither push left and the push after the create ended was answered the first pin's 409.
  'a draft materialised again with another body, pushed with each': {
    out: [
      'ok',
      `failed create-local-draft-changed: view ${V1}: the create request cannot be tied to the draft this build made (it was materialised again in its create with another body than the one already pinned), so it was not sent; the local copy was kept as it is`,
      '204',
      PINNED,
    ],
    after: '204',
    trace: [send('Declared'), send('Other')],
  },
};

test('every draft pin scenario has its expected outcome and trace', () => {
  assert.deepEqual(Object.keys(EXPECTED).sort(), Object.keys(SCENARIOS).sort());
});

for (const [name, scenario] of Object.entries(SCENARIOS)) {
  test(`draft pins: ${name}`, async () => {
    assert.deepEqual(await scenario(M), EXPECTED[name]);
  });
}

test('a draft materialised twice with the same body reuses its pin, and the create\'s end releases it: a later push of the row is sent', async () => {
  const { out, after, trace } = await SCENARIOS['a draft materialised twice with the same body, pushed with it'](M);
  assert.equal(out[2], '204', 'the push of its body leaves');
  assert.equal(after, '204', 'no leaked 409');
  assert.deepEqual(trace, [send('Declared'), send('Other')]);
});

test('a draft materialised again with another body is refused, the first pin kept and released at the create\'s end', async () => {
  const { out, after } = await SCENARIOS['a draft materialised again with another body, pushed with each'](M);
  assert.match(out[1], /^failed create-local-draft-changed: .*materialised again in its create with another body/);
  assert.equal(out[2], '204', 'the first pin still holds: its body leaves');
  assert.equal(out[3], PINNED, 'and the refused body does not');
  assert.equal(after, '204', 'no leaked 409');
});
