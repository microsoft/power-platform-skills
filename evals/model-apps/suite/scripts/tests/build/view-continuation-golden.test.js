'use strict'; // @test area=build layer=recorded kind=golden
// An ordinary view's lost create, kept and sent again at the SAME id by the maker's rerun, and the proof by reads alone that the row at a
// kept id is the view that run sent — pinned as recorded from the code before either moved into the engine: every decision of the
// continuation (send the kept create, adopt the row at the id, refuse, or stop), the record written before a stop promises a rerun and
// each of its states, the exact requests of the resend (the same id, the same body), a record that cannot be read, is foreign, is of
// another version or lies under another scope's name, one a second build rewrote meanwhile, and the record retired once the view is
// found; and every answer of the proof, with what it made its SDK with and every request that reached the build's client. A changed
// answer can mint a second view, send a create twice or drop one still owed, so the record is never regenerated to make this pass: a
// difference is a behaviour change to explain. The scenarios are engine/tests/helpers/view-continuation-vectors.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const GOLDEN = require('../fixtures/view-continuation-golden.json');
const V = require('../../../engine/tests/helpers/view-continuation-vectors.js');
const { diskFixtures } = require('../helpers/view-continuation-disk.js');

test('every decision of a kept view create, its record and its requests, on the Node route, are exactly as recorded', async (t) => {
  const disk = diskFixtures();
  t.after(disk.cleanup);
  const answers = await V.continuationTraces(require('../../../../../../plugins/model-apps/scripts/host/ordinary-view-continuation.js'), disk.fixtureFor);
  assert.deepStrictEqual(Object.keys(answers), Object.keys(GOLDEN.continuation));
  for (const [name, steps] of Object.entries(answers)) assert.deepStrictEqual(steps, GOLDEN.continuation[name], name);
});

test('every answer of the proof by reads alone, and what reached its SDK and client, are exactly as recorded', async () => {
  const { proveViewCreate } = require('../../../../../../plugins/model-apps/engine/features/views/ordinary-view-proof.js');
  const answers = await V.proofTraces((args, maker) => proveViewCreate({ ...args, makerSdk: Object.freeze({ load: () => maker }) }));
  assert.deepStrictEqual(answers, GOLDEN.proof);
});

// --clear-workspace's check: a proved record is disposable; a create still owed, a record it cannot read and any other file of that name
// (a lock, a write in flight) keep the workspace.
test('what --clear-workspace keeps a workspace for is exactly as recorded', async (t) => {
  const { assertClear } = require('../../../../../../plugins/model-apps/scripts/host/ordinary-view-continuation.js');
  const disk = diskFixtures();
  t.after(disk.cleanup);
  const other = V.fileOf({ environmentFingerprint: V.recordOf().environmentFingerprint, appUniqueName: 'contoso_app', solutionUniqueName: 'contososolution', table: 'contoso_project', queryType: 0, nameKey: 'closed projects' });
  const cases = {
    'no workspace': [],
    'an empty workspace': [['readme.txt', 'not a record']],
    'a proved record': [[V.FILE, V.textOf(V.recordOf({ phase: 'proved' }))]],
    'two creates still owed': [[V.FILE, V.textOf(V.recordOf())], [other, V.textOf({ ...V.recordOf({ viewId: V.OTHER }), nameKey: 'closed projects' })]],
    'a record it cannot read': [[V.FILE, 'not json']],
    'a lock beside a record': [[V.FILE, V.textOf(V.recordOf({ phase: 'proved' }))], [`${V.FILE}.lock`, 'held']],
  };
  const answers = {};
  for (const [name, files] of Object.entries(cases)) {
    const fx = disk.fixtureFor();
    if (files.length) fs.mkdirSync(fx.dir, { recursive: true });
    for (const [file, text] of files) fs.writeFileSync(path.join(fx.dir, file), text);
    try {
      assertClear(fx.dir);
      answers[name] = 'clear';
    } catch (e) {
      answers[name] = e.message.split(fx.dir).join('<ws>').replace(/\\/g, '/');
    }
  }
  assert.deepStrictEqual(answers, GOLDEN.assertClear);
});
