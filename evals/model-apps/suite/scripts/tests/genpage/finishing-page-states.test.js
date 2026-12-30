'use strict'; // @test area=genpage layer=root kind=behaviour
// Which states of a page a run that finishes an earlier one takes for its own (engine/features/app/finishing-page.js ownStates): each whole, as one send left it.
// Every mix of two sends is tried here over the rule itself; page-republish-rule.test.js runs the single-field ones through the upload, the SDK and the page tables.
const { test } = require('node:test');
const assert = require('node:assert');
const { heldBy, changedSinceSent, beforeSend } = require('../../../../../../plugins/model-apps/engine/features/app/finishing-page.js');
const { contentMarks } = require('../../../../../../plugins/model-apps/engine/state/page-content-marks.js');
const { pageHash } = require('../../../../../../plugins/model-apps/engine/state/genpage-base.js');
const { sha256Hex: hash } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');

const ID = '11111111-1111-4111-8111-111111111111';
const FIELDS = ['source', 'name', 'dataSources', 'model', 'connectorBindings', 'actionBindings', 'runtime'];
const base64 = (text) => Buffer.from(text).toString('base64');
// A page with every field its own; `runtime` is what the page's compiled output is.
const pageOf = (n) => ({ source: `source ${n}`, name: `name ${n}`, dataSources: [`table${n}`], model: `model ${n}`, connectorBindings: [{ name: `c${n}` }], actionBindings: [{ name: `a${n}` }], runtime: `compiled ${n}` });
const asRead = ({ runtime, ...page }) => ({ ...page, bag: { output: { status: 'available', data: base64(runtime) } } });
const fieldsOf = ({ runtime, ...page }) => page;
const marksOf = (page) => contentMarks(asRead(page), hash);
const editsOf = (command, page) => Object.keys(command).filter((key) => JSON.stringify(command[key]) !== JSON.stringify(page[key])).map((key) => ({ key, value: command[key] }));

// One run of `command` over `page` as the backend makes it: what it would leave the page as, and what it records of the send. A stop throws. `compiled`: what it compiles to.
async function run(marker, page, command, compiled) {
  let recorded = null;
  const held = heldBy({ owed: true, sourceSha256: pageHash(marker.source), sent: marker.sent, later: marker.later, onSend: (marks) => { recorded = marks; } }, command, false, hash);
  const edits = editsOf(command, page);
  if (!edits.length) { changedSinceSent(held, asRead(page), ID, hash); return { page, recorded }; }
  const compiles = edits.some(({ key }) => key === 'source' || key === 'dataSources');
  const sdk = { preparePush: async () => ({ payload: { files: [{ name: 'src/pages/page.compiled', content: compiles ? { status: 'available', data: base64(compiled) } : { status: 'retain' } }] } }) };
  await beforeSend(sdk, held, asRead(page), ID, hash, edits, (error) => error);
  return { page: { ...page, ...command, ...(compiles ? { runtime: compiled } : {}) }, recorded };
}
const markerOf = (page) => ({ source: page.source, sent: marksOf(page) });
const goesOn = (marker, page, command, what) => assert.doesNotReject(run(marker, page, command, 'compiled by the next run'), what);
const stops = (marker, page, command, what) => assert.rejects(run(marker, page, command, 'compiled by the next run'), (e) => e.code === 'deployed-changed' && e.outcome === 'nothing' && e.differing.length > 0, what);
// Every page that takes some of its fields from `one` and the others from `two`: 126 of them.
const mixes = (one, two) => Array.from({ length: 2 ** FIELDS.length }, (_, bits) => Object.fromEntries(FIELDS.map((key, at) => [key, (bits & (1 << at) ? two : one)[key]])))
  .slice(1, -1);

const [ONE, TWO, THREE] = [pageOf(1), pageOf(2), pageOf(3)];

test('two sends in a row, whatever came of the second: each state they leave goes on, and every mix of them stops', async () => {
  const lost = (await run(markerOf(ONE), ONE, fieldsOf(TWO), TWO.runtime)).recorded;
  assert.deepStrictEqual(lost, { ...marksOf(TWO), source: pageHash(TWO.source) }, 'the page as the send leaves it, whole');
  for (const [outcome, marker, own] of [
    ['its answer was lost', { ...markerOf(ONE), later: [lost] }, [ONE, TWO]],
    ['it was committed, and its publish failed', markerOf(TWO), [TWO]],
  ]) {
    for (const command of [TWO, THREE].map(fieldsOf)) {
      for (const page of own) await goesOn(marker, page, command, outcome);
      for (const page of mixes(ONE, TWO)) await stops(marker, page, command, `${outcome}: ${JSON.stringify(page)}`);
    }
  }
});

// Nothing of a refused send was ever on the page. A value of it that is there is someone else's, and the same as this command gives: nobody loses anything by the rest being written.
test('a second send that was refused left nothing: only the first is a state of ours, and nothing but what the page holds already is left alone', async () => {
  const marker = markerOf(ONE);
  await goesOn(marker, ONE, fieldsOf(TWO));
  for (const page of mixes(ONE, TWO)) {
    await stops(marker, page, fieldsOf(THREE));
    const wrote = await run(marker, page, fieldsOf(TWO), TWO.runtime).catch((e) => { assert.strictEqual(e.code, 'deployed-changed'); return null; });
    if (wrote) assert.ok(FIELDS.every((key) => page[key] === ONE[key] || wrote.page[key] === page[key]), 'a value that is not ours is not written over');
  }
});

test('a send that changes some of the fields leaves the state it found with those changed, and a third send builds on either', async () => {
  const second = { ...ONE, source: TWO.source, runtime: TWO.runtime };
  const first = (await run(markerOf(ONE), ONE, { source: TWO.source }, TWO.runtime)).recorded;
  const marker = { ...markerOf(ONE), later: [first] };
  // The third over the second: the model alone.
  const landed = (await run(marker, second, { source: TWO.source, model: TWO.model })).recorded;
  const after = { ...marker, later: [first, landed] };
  for (const page of [ONE, second, { ...second, model: TWO.model }]) for (const command of [{ source: 'next', model: 'next' }, { source: TWO.source, model: TWO.model }]) await goesOn(after, page, command);
  await stops(after, { ...ONE, model: TWO.model }, { source: 'next', model: 'next' });
  await stops(after, { ...ONE, model: TWO.model }, { source: 'next' });
  // The third over the first, the second not having arrived: the model of the third beside the source of the second is no state of either.
  const other = (await run(marker, ONE, { model: TWO.model })).recorded;
  await stops({ ...marker, later: [first, other] }, { ...second, model: TWO.model }, { source: 'next', model: 'next' });
});

test('a value that was someone else\u2019s when a lost write left it alone is not taken for ours, nor is ours put back in its place', async () => {
  const theirs = { ...ONE, model: 'theirs' };
  const { page, recorded } = await run(markerOf(ONE), theirs, { source: TWO.source }, TWO.runtime);
  const marker = { ...markerOf(ONE), later: [recorded] };
  await stops(marker, page, { source: 'next', model: 'next' });
  await goesOn(marker, page, { source: 'next' });
  await stops(marker, { ...page, model: ONE.model }, { source: 'next', model: 'next' });
});

test('entries of an earlier build, which name only what a write changed, are read over the state they were sent over where that is certain', async () => {
  const changed = (...keys) => Object.fromEntries(keys.map((key) => [key, key === 'source' ? pageHash(TWO.source) : marksOf(TWO)[key]]));
  const whole = { ...markerOf(ONE), later: [changed(...FIELDS)] };
  for (const page of [ONE, TWO]) await goesOn(whole, page, fieldsOf(THREE));
  await stops(whole, { ...TWO, model: ONE.model }, fieldsOf(TWO));
  const some = { ...markerOf(ONE), later: [changed('source', 'runtime')] };
  await goesOn(some, { ...ONE, source: TWO.source, runtime: TWO.runtime }, fieldsOf(THREE));
  // The second may have been sent over the first or not: the page it left is not known, so neither is taken for ours.
  const unsure = { ...markerOf(ONE), later: [changed('source', 'runtime'), changed('model')] };
  await goesOn(unsure, { ...ONE, source: TWO.source, runtime: TWO.runtime }, fieldsOf(THREE));
  for (const page of [{ ...ONE, model: TWO.model }, { ...ONE, source: TWO.source, runtime: TWO.runtime, model: TWO.model }]) await stops(unsure, page, fieldsOf(THREE));
});

test('a compiled output that is on no record is not compared, in any state', async () => {
  const marker = markerOf(ONE);
  marker.sent.runtime = null;
  const { recorded } = await run(marker, ONE, { model: TWO.model });
  assert.strictEqual(recorded.runtime, null);
  for (const page of [{ ...ONE, runtime: 'other' }, { ...ONE, runtime: 'other', model: TWO.model }]) await goesOn({ ...marker, later: [recorded] }, page, { model: TWO.model });
});
