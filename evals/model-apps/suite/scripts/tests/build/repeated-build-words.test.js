'use strict'; // @test area=build layer=root kind=behaviour
// What a build says must be true of what it did itself. A build whose app publish Dataverse ended as a deadlock victim runs again from the start, and then finds
// the view it has just made: that is no view that was there before, whose filters it leaves as they are. And what the check of the App Spec has said of sample
// rows without a key is not said a second time when they are added.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const NOT_REAPPLIED = /view 'Open Projects' already exists .* filters\/sort are NOT reapplied/;
// As the service answers a deadlock victim (engine/transport/answer-evidence.js): the statement was rolled back.
const DEADLOCK = { statusCode: 500, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } }) };

function appSpec() {
  const { pages, ...spec } = kitchenSinkSpec();
  for (const area of spec.appShell.areas) for (const group of area.groups) group.subAreas = group.subAreas.filter((entry) => !entry.page);
  return spec;
}
// `ends(req)`: a request the service ends as a deadlock victim, every time it is sent, until the build runs again from the start.
function scenario({ ends = () => false } = {}) {
  const org = createLifecycleOrg();
  const real = org.request;
  const state = { repeats: 0, ended: 0 };
  org.request = async (req) => {
    if (state.repeats || !ends(req)) return real(req);
    state.ended += 1;
    return DEADLOCK;
  };
  const lines = [];
  const harness = createLifecycleHarness(org, path.join(makeTempDir('repeat-words-'), 'a'), { observer: { attempt: () => { state.repeats += 1; }, line: (kind, text) => lines.push(String(text)) } });
  const build = async (spec) => {
    lines.length = 0;
    // The sample rows' own warning goes to the process's stderr, not to the build's warn.
    const write = process.stderr.write;
    process.stderr.write = (text) => { lines.push(String(text)); return true; };
    let run;
    try { run = await harness.build(spec); } finally { process.stderr.write = write; }
    const { result, warnings } = run;
    assert.equal(result.ok, true, result.error || (result.errors || []).join());
    return { said: [...new Set([...warnings, ...lines])], lines: [...lines] };
  };
  return { org, state, build };
}
const publishesApp = (req) => req.method === 'POST' && /PublishXml/.test(req.url) && /appmodule/i.test(String(req.body));

test('a first build that ran again after a deadlock does not say of a view it made itself that it was there and keeps its filters', { timeout: 180000 }, async () => {
  const { state, build } = scenario({ ends: publishesApp });
  const spec = appSpec();
  const first = await build(spec);
  assert.ok(state.ended > 0 && state.repeats > 0, 'control: the app publish was ended and the build ran again');
  assert.deepEqual(first.said.filter((line) => NOT_REAPPLIED.test(line)), []);
  // The next build finds a view that was there before it, and says so as ever.
  const next = await build(spec);
  assert.equal(next.said.filter((line) => NOT_REAPPLIED.test(line)).length, 1);
});

test('a later build that ran again after a deadlock still says it of a view that was there before it', { timeout: 180000 }, async () => {
  const { state, build } = scenario({ ends: (req) => state.on && req.method === 'POST' && /PublishXml/.test(req.url) });
  const spec = appSpec();
  await build(spec);
  state.on = true;
  const again = await build(spec);
  assert.ok(state.repeats > 0, 'control');
  assert.equal(again.said.filter((line) => NOT_REAPPLIED.test(line)).length, 1);
});

test('sample rows without a key: what the check of the App Spec says is not said again when they are added, and a build that leaves them out says that', { timeout: 180000 }, async () => {
  const { build } = scenario();
  const spec = appSpec();
  spec.entities.push({ schemaName: 'contoso_log', displayName: 'Log', pluralName: 'Logs', primaryAttribute: { schemaName: 'contoso_logname', displayName: 'Name' }, columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text' }] });
  spec.sampleData.contoso_log = [{ contoso_note: 'One' }, { contoso_note: 'Two' }];
  const ofRows = (run) => run.lines.filter((line) => /contoso_log/.test(line) && /later build/.test(line));
  const first = await build(spec);
  assert.equal(ofRows(first).length, 1, ofRows(first).join('\n'));
  assert.match(ofRows(first)[0], /sampleData\['contoso_log'\]\[0\]: this row has no contoso_logname value/);
  const next = await build(spec);
  assert.ok(next.lines.some((line) => /the 2 sample row\(s\) for contoso_log were left out/.test(line)), next.lines.filter((line) => /contoso_log/.test(line)).join('\n'));
});
