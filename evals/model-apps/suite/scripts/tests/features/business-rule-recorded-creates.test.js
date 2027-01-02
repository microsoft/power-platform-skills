'use strict'; // @test area=features layer=root kind=behaviour
// What an earlier version left of a declared rule whose values it typed wrong, beside a healthy rule in the same build. An attempt that sends something and
// is not committed keeps its send window open, and on the command line's route every later send of that run is refused before it leaves: the next
// rule's create was then recorded as unconfirmed, and no later build got past it. So a rule that has to stay off, or is left out, must not claim its
// attempt first. Both routes, over one workspace and one in-memory environment; the values are typed by the declaration alone, as 2.21 to 2.32 did.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createWorkflowWire, ORIGIN } = require('../helpers/workflow-wire.js');
const { engineBuild, AS } = require('../helpers/workflow-reclaim-cut.js');
const { openBuildBindingGroups } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { COLUMNS, specWith, when, ruleOf, declared, build, textOf, columnsOf, dateKindsOf, comparisons, setTo, verifyOver } = require('../helpers/rule-values.js');

const ROUTES = {
  'the command line\'s route': async (spec, { wire, dir, deployed, dateKinds }) => {
    Object.assign(wire, { columns: { ...columnsOf(spec), ...deployed }, dateKinds: { ...dateKindsOf(spec), ...dateKinds } });
    const mark = wire.log.length;
    const r = await engineBuild({ ...AS.rule }, { spec, wire, dir });
    const log = wire.log.slice(mark);
    return { err: r.err || (r.out && r.out.error), out: r.out, log, creates: log.filter((c) => /CreateProcess/.test(c.path)), dir };
  },
  'the plain route': (spec, more) => build(spec, more),
};
const CANNOT_HOST = { statusCode: 400, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } }, unapplied: true };
const MOVED_ON = { statusCode: 412, body: { error: { code: '0x80060882', message: 'The version of the existing record does not match.' } }, unapplied: true };
const strong = (e) => e.method === 'GET' && Object.entries(e.headers).some(([name, value]) => name.toLowerCase() === 'consistency' && value === 'Strong');
const creating = (e) => /CreateProcess/.test(e.path);
const activating = (e) => e.method === 'PATCH' && e.body && e.body.statecode === 1;
const wrong = declared(ruleOf(when('new_Count', 42), { name: 'Typed wrong' }));
const healthy = declared(ruleOf({ field: 'new_owner', operator: 'ContainsData' }, { name: 'Healthy' }));
const asText = COLUMNS.map((c) => (/Count|rate/.test(c.schemaName) ? { ...c, type: 'Text' } : c));
const storeOf = (dir) => { const name = fs.readdirSync(dir).find((f) => /^managed-bindings\..*\.json$/.test(f)); const file = path.join(dir, name); return { file, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; };
const states = (wire) => Object.fromEntries([...wire.rows.values()].map((r) => [r.name, r.statecode]));
// The build of an earlier version: over columns the spec and the environment call text, this one sends exactly what that one sent for any. That one left the
// window of a refused create open, and it counted every later send of the run (the real store below has 5), so the record alone does not say what was refused.
const before = async (rules, answer) => {
  const wire = createWorkflowWire();
  wire.script(...answer);
  const first = await build(specWith(rules, { columns: asText }), { wire, deployed: { new_count: 'String', new_rate: 'String' } });
  const { file, ...envelope } = storeOf(first.dir);
  for (const a of envelope.attempts) if (a.sendWindow && !a.acknowledgedRoot) Object.assign(a.sendWindow, { possible: 5, notStarted: 1 });
  fs.writeFileSync(file, JSON.stringify(envelope));
  return { wire, dir: first.dir, first };
};
// The refused create of an earlier version, held back: `sent()` lets it arrive, whenever that is.
const lateCreate = async () => {
  let body;
  const { wire, dir } = await before([wrong, healthy], [(e) => creating(e) && Boolean(body = body || e.body), CANNOT_HOST]);
  const post = { method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.2/workflows(00000000-0000-0000-0000-000000000000)/Microsoft.Dynamics.CRM.CreateProcessWithWfomJson', headers: {} };
  let gone = false;
  return { wire, dir, sent: () => { if (!gone) { gone = true; wire.request({ ...post, body: JSON.stringify(body) }); } } };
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
      assert.ok(old.length === 1 && wire.rows.has(old[0]), 'under the same id, so a create still on its way makes no second rule');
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
      // On its own verify says so as well, by one more read of the row that is off, and does not fail what the build leaves as it is.
      const alone = await verifyOver(wire, specWith(rules), { dir });
      assert.deepEqual(alone.checks.filter((c) => !c.present), []);
      assert.deepEqual(alone.checks.filter((c) => c.warning).map((c) => [c.name, /^switched off, so it does not run\. Switched on: /.test(c.warning)]), [['new_ticket.Typed wrong', true]]);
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
  test(`${route}: the store released 2.32.0 really left is settled, the refused rule before or after the healthy ones`, async () => {
    const real = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'refused-rule-store-2.32.0.json'), 'utf8'));
    const [refused, second] = real.spec.businessRules;
    const third = { ...second, key: 'third', name: 'zrw d third' };
    for (const businessRules of [[refused, second, third], [second, third, refused]]) {
      const wire = createWorkflowWire();
      const spec = { ...real.spec, businessRules };
      const dir = (await build({ ...spec, businessRules: [] }, { wire })).dir;
      const store = openBuildBindingGroups(spec, { apply: true, env: ORIGIN, workspaceDir: dir, appDir: dir, barrier: createPublicationBarrier() }).store;
      fs.writeFileSync(store.file, JSON.stringify({ ...real.store, environmentFingerprint: store.snapshot().envelope.environmentFingerprint }));
      const b = green(await run(spec, { wire, dir }));
      assert.deepEqual([states(wire), b.out.skipped.rulesLeftOut], [{ 'zrw d int': 1, 'zrw d text': 1, 'zrw d third': 1 }, undefined]);
      assert.ok(wire.rows.has(real.store.attempts[0].root.id));
      assert.deepEqual([storeOf(dir).attempts, storeOf(dir).groups.length], [[], 3]);
    }
  });
  test(`${route}: a recorded create is let go only when neither its id nor its name is there, and is never sent as it was`, async () => {
    for (const [what, match, answer] of [
      ['its id cannot be read', (e) => strong(e) && /^workflows\([^)]+\)$/.test(e.path), { statusCode: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } }],
      ['its name cannot be looked up', (e) => strong(e) && /^workflows$/.test(e.path), { statusCode: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } }],
      ['only a part of the names is answered', (e) => strong(e) && /^workflows$/.test(e.path), { statusCode: 200, body: { value: [], '@odata.nextLink': 'https://contoso.crm.dynamics.com/next' } }],
    ]) {
      // A build looks twice: before it writes anything (refused-creates.js), and at the rule itself. Once is not enough to leave it out.
      const healed = await before([wrong, healthy], [creating, CANNOT_HOST]);
      healed.wire.script(match, answer);
      green(await run(specWith([wrong, healthy]), healed));
      assert.deepEqual(states(healed.wire), { 'Typed wrong': 1, Healthy: 1 }, `${what}, once`);
      const { wire, dir } = await before([wrong, healthy], [creating, CANNOT_HOST]);
      const [attempt] = storeOf(dir).attempts;
      wire.script(match, answer);
      wire.script(match, answer);
      const b = green(await run(specWith([wrong, healthy]), { wire, dir }));
      assert.deepEqual(states(wire), { Healthy: 1 }, what);
      assert.match(b.out.skipped.rulesLeftOut[0].why, /an earlier build prepared it with values of another type than its columns hold, and that could not be taken back now \(.*\)\. Run the build again$/);
      assert.equal(storeOf(dir).attempts[0].token, attempt.token, 'kept as it was');
      green(await run(specWith([wrong, healthy]), { wire, dir }));
      assert.deepEqual(states(wire), { 'Typed wrong': 1, Healthy: 1 }, 'the way it names');
    }
  });
  test(`${route}: an earlier create that arrives after all meets the same id: it stays off and is named, and no second rule is made`, async () => {
    for (const when of ['before the build', 'just before its create']) {
      const { wire, dir, sent } = await lateCreate();
      if (when === 'before the build') sent();
      else {
        wire.script((e) => { if (creating(e) && e.body.Entity.name === 'Typed wrong') sent(); return false; }, {});
        assert.match(textOf((await run(specWith([wrong, healthy]), { wire, dir })).err), /has arrived just now, under the same id .* Run the build again: it reads the rule that is there and goes on/);
      }
      for (const time of [1, 2]) {
        const b = green(await run(specWith([wrong, healthy]), { wire, dir }));
        assert.deepEqual([states(wire), b.out.skipped.rulesLeftOut.map((r) => [r.rule, r.off])], [{ 'Typed wrong': 0, Healthy: 1 }, [['new_ticket|Typed wrong', true]]], `${when}, build ${time}`);
      }
    }
  });
  test(`${route}: a Draft someone changed to midnight is not taken for the one that was sent while nobody can say which kind of date the column holds`, async () => {
    // The spec calls the column date-only, and in the environment it holds the time.
    const spec = specWith([declared(ruleOf({ field: 'new_due', operator: 'Equals', value: '2026-03-15T10:30:00Z' }, { name: 'At a time' })), healthy], { columns: COLUMNS.map((c) => (c.schemaName === 'new_due' ? { ...c, dateTimeBehavior: 'DateOnly' } : c)) });
    const asItIs = { dateKinds: { new_due: 'UserLocal' } };
    const wire = createWorkflowWire();
    wire.script(activating, MOVED_ON);
    const first = await run(spec, { wire, dir: (await build(specWith([]), { wire })).dir, ...asItIs });
    assert.ok(first.err && states(wire)['At a time'] === 0, 'control: made, and not switched on');
    const [row] = wire.rows.values();
    assert.match(row.wfom, /2026-03-15T10:30:00/);
    Object.assign(row, { wfom: row.wfom.replaceAll('2026-03-15T10:30:00', '2026-03-15T00:00:00'), version: 7 });
    wire.script((e) => /DateTimeAttributeMetadata$/.test(e.path), { statusCode: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } });
    const b = await run(spec, { wire, dir: first.dir, ...asItIs });
    assert.match(textOf(b.err), /is not the rule this build sent/);
    assert.deepEqual([states(wire), b.log.filter((c) => c.method !== 'GET')], [{ 'At a time': 0 }, []]);
  });
  test(`${route}: On with a time, on a date-only column, is sent as the day, which is what such a column keeps; a rule an earlier build sent with the time is taken for its own`, async () => {
    const due = declared(ruleOf({ field: 'new_due', operator: 'On', value: '2026-03-15T10:30:00Z' }, { name: 'On a day' }));
    const cut = (wfom) => wfom.replace(/2026-03-15(T[\d:.]+Z?)?/g, '2026-03-15T00:00:00');
    const dates = (b) => b.creates.flatMap(comparisons).filter(([column]) => column === 'new_due').map(([, , text]) => text);
    const DATE_ONLY = COLUMNS.map((c) => (c.schemaName === 'new_due' ? { ...c, dateTimeBehavior: 'DateOnly' } : c));
    for (const [what, more, opts] of [['the spec says so', { columns: DATE_ONLY }, {}], ['only the environment knows', {}, { dateKinds: { new_due: 'DateOnly' } }]]) {
      const wire = createWorkflowWire({ rewrite: cut });
      const spec = specWith([due, healthy], more);
      const first = green(await run(spec, { wire, dir: (await build(specWith([]), { wire })).dir, ...opts }));
      assert.deepEqual([dates(first), states(wire)], [['2026-03-15'], { 'On a day': 1, Healthy: 1 }], what);
      green(await run(spec, { wire, dir: first.dir, ...opts }));
      // Sent with the time while the column was not known to hold the day alone: that build could not prove it, and every one after it stopped as well.
      const earlier = createWorkflowWire({ rewrite: cut });
      const stopped = await run(specWith([due, healthy]), { wire: earlier, dir: (await build(specWith([]), { wire: earlier })).dir });
      assert.deepEqual([dates(stopped), states(earlier)], [['2026-03-15T10:30:00'], { 'On a day': 0 }]);
      // On the command line's route no later run switches on what an earlier one created: it names that step, and the rule is then proved by reading.
      const next = await run(spec, { wire: earlier, dir: stopped.dir, ...opts });
      if (next.err) {
        assert.match(textOf(next.err), /Activate the rule yourself if it is as declared, then rerun: the run proves it by reading/);
        Object.assign([...earlier.rows.values()][0], { statecode: 1, statuscode: 2, version: 9 });
        green(await run(spec, { wire: earlier, dir: stopped.dir, ...opts }));
      }
      assert.equal(Boolean(next.err), route === 'the command line\'s route');
      assert.deepEqual(states(earlier), { 'On a day': 1, Healthy: 1 }, what);
    }
    // A column that holds the time keeps it, and a rule that lost its time there is not the one that was sent.
    const wire = createWorkflowWire();
    assert.deepEqual(dates(green(await run(specWith([due]), { wire, dir: (await build(specWith([]), { wire })).dir }))), ['2026-03-15T10:30:00']);
  });
}
