'use strict'; // @test area=features layer=root kind=behaviour

// A declared business rule's or process flow's create that no answer settled (a server error, a lost answer), followed by the
// next run over the same workspace, on both routes. The next run reads the reserved id: absent, it sends the same create once
// more; there, it sends nothing and asks. The service answers a second create of an id it holds 412 and makes no second row
// (live-verified), so a first create that arrives late costs the new one a refusal, never a duplicate.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorkflowWire } = require('../helpers/workflow-wire.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { AS, RULE, FLOW, chain, engineBuild, todayBuild } = require('../helpers/workflow-reclaim-cut.js');

const isCreate = (e) => e.method === 'POST' && (/CreateProcessWithWfomJson$/.test(e.path) || e.path === 'workflows');
const stopOf = (r) => chain(r.err || (r.out && r.out.error));
const BAD_GATEWAY = { statusCode: 502, body: { error: { code: '0x80040216', message: 'Bad Gateway' } } };
const LOST = { error: 'socket hang up', code: 'ECONNRESET' };
const DUPLICATE = { statusCode: 412, body: { error: { code: '0x80040237', message: 'Cannot insert duplicate key.' } } };
const KINDS = {
  rule: { as: { ...AS.rule, phases: [AS.rule.phase] }, changed: { businessRules: [{ ...RULE, actions: [{ ...RULE.actions[0], visible: true }] }] } },
  bpf: { as: { ...AS.bpf, phases: [AS.bpf.phase] }, changed: { businessProcessFlows: [{ ...FLOW, stages: [{ ...FLOW.stages[0], name: 'First look' }] }] } },
};
const ROUTES = { today: todayBuild, engine: engineBuild };

// The first create is answered by `first`; then one run for each of `later` ({ as, answer }: what it declares, how its create is answered).
async function runs(route, as, first, later) {
  const wire = createWorkflowWire();
  const dir = makeTempDir('wf-doubtful-');
  const out = [];
  for (const step of [{ answer: first }, ...later]) {
    if (step.answer) wire.script(isCreate, step.answer);
    const from = wire.log.length;
    const r = await ROUTES[route](step.as || as, { wire, dir });
    out.push({ stop: stopOf(r), writes: wire.log.slice(from).filter((e) => e.method !== 'GET' && e.path.startsWith('workflows')), lines: wire.lines(from) });
  }
  return { out, wire };
}
const methods = (r) => r.writes.map((e) => e.method);

for (const [kind, { as, changed }] of Object.entries(KINDS)) {
  for (const [what, answer] of [['answered 502', BAD_GATEWAY], ['whose answer was lost', LOST]]) {
    test(`a ${kind} create ${what} and not carried out is sent once more by the next run, under its id, and the run after writes nothing`, async () => {
      const lines = {};
      for (const route of Object.keys(ROUTES)) {
        const { out: [first, second, third], wire } = await runs(route, as, { ...answer, unapplied: true }, [{}, {}]);
        assert.match(first.stop, /^managed-settlement-pending/, route);
        assert.deepEqual(methods(first), ['POST'], `${route}: never a second send in the run that got the answer`);
        assert.equal(second.stop, '', route);
        assert.deepEqual(methods(second), ['POST', 'PATCH'], `${route}: the create again, then its activation`);
        assert.deepEqual(second.writes[0].body, first.writes[0].body, `${route}: the same create`);
        assert.deepEqual([...wire.rows.values()].map((r) => r.statecode), [1], `${route}: one row, on`);
        assert.deepEqual([third.stop, methods(third)], ['', []], route);
        lines[route] = [first, second, third].map((r) => r.lines);
      }
      assert.deepEqual(lines.engine, lines.today, 'both routes ask the same');
    });
  }

  test(`a ${kind} create answered 502 that was carried out is not sent again: the next run asks`, async () => {
    for (const route of Object.keys(ROUTES)) {
      const { out: [, second], wire } = await runs(route, as, BAD_GATEWAY, [{}]);
      assert.match(second.stop, /managed-adoption-required/, route);
      assert.deepEqual(methods(second), [], route);
      assert.equal(wire.rows.size, 1, route);
    }
  });

  test(`a ${kind} create that arrives just before the next run sends it again leaves one row, and the run asks`, async () => {
    for (const route of Object.keys(ROUTES)) {
      // The double carries the first create out as the second one reaches it, then answers the second as the service does.
      const { out: [, second, third], wire } = await runs(route, as, { ...BAD_GATEWAY, unapplied: true }, [{ answer: DUPLICATE }, {}]);
      assert.match(second.stop, /managed-adoption-required/, route);
      assert.deepEqual(methods(second), ['POST'], `${route}: nothing is switched on`);
      assert.match(third.stop, /managed-adoption-required/, route);
      assert.deepEqual(methods(third), [], route);
      assert.deepEqual([...wire.rows.values()].map((r) => r.statecode), [0], route);
    }
  });

  test(`a ${kind} whose entry changed after a create in doubt is not created from the new entry; with the old entry back it is`, async () => {
    for (const route of Object.keys(ROUTES)) {
      const { out: [, second, third] } = await runs(route, as, { ...BAD_GATEWAY, unapplied: true }, [{ as: { ...as, extra: changed } }, {}]);
      assert.match(second.stop, /restore that declaration to finish it/, route);
      assert.deepEqual(methods(second), [], route);
      assert.deepEqual([third.stop, methods(third)], ['', ['POST', 'PATCH']], route);
    }
  });
}

test('a rule create still in doubt after the next run\'s own attempt is taken up again by the run after that', async () => {
  for (const route of Object.keys(ROUTES)) {
    const no = { ...BAD_GATEWAY, unapplied: true };
    const { out: [, second, third], wire } = await runs(route, KINDS.rule.as, no, [{ answer: no }, {}]);
    assert.match(second.stop, /^managed-settlement-pending/, route);
    assert.deepEqual(methods(second), ['POST'], route);
    assert.deepEqual([third.stop, methods(third), wire.rows.size], ['', ['POST', 'PATCH'], 1], route);
  }
});

test('a rule create the service refused is tried once more by each later run, and is made once the cause is gone', async () => {
  for (const route of Object.keys(ROUTES)) {
    const no = { statusCode: 400, body: { error: { code: '0x80040203', message: 'invalid' } }, unapplied: true };
    const { out: [first, second, third], wire } = await runs(route, KINDS.rule.as, no, [{ answer: no }, {}]);
    for (const r of [first, second]) assert.deepEqual([/the create was refused/.test(r.stop), methods(r)], [true, ['POST']], route);
    assert.deepEqual([third.stop, methods(third), wire.rows.size], ['', ['POST', 'PATCH'], 1], route);
  }
});
