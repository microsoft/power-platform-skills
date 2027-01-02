'use strict'; // @test area=features layer=root kind=behaviour
// What an earlier version left of a declared rule whose values it typed wrong, beside a healthy rule in the same build. An attempt that sends something and
// is not committed keeps its send window open, and on the command line's route every later send of that run is refused before it leaves: the next
// rule's create was then recorded as unconfirmed, and no later build got past it. So a rule that has to stay off, or is left out, must not claim its
// attempt first. Both routes, over one workspace and one in-memory environment; the values are typed by the declaration alone, as 2.21 to 2.32 did.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createWorkflowWire } = require('../helpers/workflow-wire.js');
const { engineBuild, AS } = require('../helpers/workflow-reclaim-cut.js');
const { COLUMNS, specWith, when, ruleOf, declared, build, textOf, columnsOf, comparisons, setTo } = require('../helpers/rule-values.js');

const ROUTES = {
  'the command line\'s route': async (spec, { wire, dir, deployed }) => {
    wire.columns = { ...columnsOf(spec), ...deployed };
    const mark = wire.log.length;
    const r = await engineBuild({ ...AS.rule }, { spec, wire, dir });
    const log = wire.log.slice(mark);
    return { err: r.err || (r.out && r.out.error), out: r.out, log, creates: log.filter((c) => /CreateProcess/.test(c.path)), dir };
  },
  'the plain route': (spec, more) => build(spec, more),
};
const CANNOT_HOST = { statusCode: 400, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } }, unapplied: true };
const MOVED_ON = { statusCode: 412, body: { error: { code: '0x80060882', message: 'The version of the existing record does not match.' } }, unapplied: true };
const creating = (e) => /CreateProcess/.test(e.path);
const activating = (e) => e.method === 'PATCH' && e.body && e.body.statecode === 1;
const wrong = declared(ruleOf(when('new_Count', 42), { name: 'Typed wrong' }));
const healthy = declared(ruleOf({ field: 'new_owner', operator: 'ContainsData' }, { name: 'Healthy' }));
const asText = COLUMNS.map((c) => (/Count|rate/.test(c.schemaName) ? { ...c, type: 'Text' } : c));
const storeOf = (dir) => { const name = fs.readdirSync(dir).find((f) => /^managed-bindings\..*\.json$/.test(f)); const file = path.join(dir, name); return { file, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; };
const states = (wire) => Object.fromEntries([...wire.rows.values()].map((r) => [r.name, r.statecode]));
// The build of an earlier version: over columns the spec and the environment call text, this one sends exactly what that one sent for any.
const before = async (rules, answer) => {
  const wire = createWorkflowWire();
  wire.script(...answer);
  const first = await build(specWith(rules, { columns: asText }), { wire, deployed: { new_count: 'String', new_rate: 'String' } });
  return { wire, dir: first.dir, first };
};
const green = (b) => { assert.equal(b.err, undefined, textOf(b.err)); return b; };

for (const [route, run] of Object.entries(ROUTES)) {
  test(`${route}: a create refused where rules were not available is planned anew with the right types, and the healthy rule is built`, async () => {
    for (const order of [[wrong, healthy], [healthy, wrong]]) {
      const { wire, dir } = await before(order, [creating, CANNOT_HOST]);
      const old = storeOf(dir).attempts.map((a) => a.root.id);
      const b = green(await run(specWith(order), { wire, dir }));
      assert.deepEqual([states(wire), b.out.skipped.rulesLeftOut], [{ 'Typed wrong': 1, Healthy: 1 }, undefined]);
      assert.deepEqual(b.creates.map(comparisons).flat().filter(([column]) => column === 'new_count'), [['new_count', '5', '42']]);
      const store = storeOf(dir);
      assert.deepEqual([store.attempts, store.workflowEffects, store.groups.length], [[], [], 2], 'both are settled, nothing is left waiting');
      if (order[0] === wrong) assert.ok(!wire.rows.has(old[0]), 'under an id of its own');
      const again = green(await run(specWith(order), { wire, dir }));
      assert.deepEqual(again.log.filter((c) => c.method !== 'GET' && /^workflows/.test(c.path)), []);
    }
  });
  test(`${route}: a rule with an action no version writes right, refused then, is left out now and holds nothing up`, async () => {
    const rules = [declared({ ...setTo('new_rate', '12.5'), name: 'Typed wrong' }), healthy];
    const { wire, dir } = await before(rules, [creating, CANNOT_HOST]);
    for (const time of [1, 2]) {
      const b = green(await run(specWith(rules), { wire, dir }));
      assert.deepEqual([states(wire), b.out.skipped.rulesLeftOut.map((r) => [r.rule, r.off])], [{ Healthy: 1 }, [['new_ticket|Typed wrong', undefined]]], `build ${time}`);
    }
  });
  test(`${route}: a Draft whose activation was refused stays off when its values are wrong, before its attempt is claimed, and the healthy rule is built`, async () => {
    for (const rules of [[wrong, healthy], [declared({ ...setTo('new_rate', '12.5'), name: 'Typed wrong' }), healthy]]) {
      const { wire, dir, first } = await before(rules, [activating, MOVED_ON]);
      assert.ok(first.err, 'control: that build stopped');
      for (const time of [1, 2]) {
        const b = green(await run(specWith(rules), { wire, dir }));
        assert.deepEqual([states(wire), b.out.skipped.rulesLeftOut.map((r) => [r.rule, r.off])], [{ 'Typed wrong': 0, Healthy: 1 }, [['new_ticket|Typed wrong', true]]], `build ${time}`);
        assert.ok(storeOf(dir).workflowEffects.every((e) => e.state === 'confirmed' || e.state === 'definitely-unsent'), 'nothing is recorded as sent that was not');
      }
    }
  });
  test(`${route}: a refused activation of a rule typed right is sent again, and not while its types cannot be read`, async () => {
    const wire = createWorkflowWire();
    wire.script(activating, MOVED_ON);
    const first = await run(specWith([wrong, healthy]), { wire, dir: (await build(specWith([]), { wire })).dir });
    assert.ok(first.err);
    wire.script((e) => /\/Attributes$/.test(e.path) && !/DisplayName/.test(e.query), { statusCode: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } });
    green(await run(specWith([wrong, healthy]), { wire, dir: first.dir }));
    assert.deepEqual(states(wire), { 'Typed wrong': 0, Healthy: 1 });
    green(await run(specWith([wrong, healthy]), { wire, dir: first.dir }));
    assert.deepEqual(states(wire), { 'Typed wrong': 1, Healthy: 1 });
  });
  test(`${route}: a recorded create the store cannot let go of is not sent: the rule is left out with the way on, which works`, async () => {
    const { wire, dir } = await before([wrong, healthy], [creating, CANNOT_HOST]);
    const { file, ...envelope } = storeOf(dir);
    // One more send counted than was answered: its record no longer shows that nothing may have been carried out.
    envelope.attempts[0].sendWindow.possible = 1;
    fs.writeFileSync(file, JSON.stringify(envelope));
    const b = green(await run(specWith([wrong, healthy]), { wire, dir }));
    assert.deepEqual(states(wire), { Healthy: 1 });
    assert.match(b.out.skipped.rulesLeftOut[0].why, /an earlier build prepared it with values of another type than its columns hold, and that could not be taken back \(.*\)\. Run the build again\. If it says the same then, give the rule another "key" in the spec$/);
    assert.equal(storeOf(dir).attempts[0].token, envelope.attempts[0].token, 'kept as it was');
    const other = await run(specWith([{ ...wrong, key: 'typed-right' }, healthy]), { wire, dir });
    green(other);
    assert.deepEqual(states(wire), { 'Typed wrong': 1, Healthy: 1 });
  });
}
