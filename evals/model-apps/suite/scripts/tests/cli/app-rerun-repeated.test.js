'use strict'; // @test area=cli layer=entry kind=behaviour
// A create rerun that is itself interrupted, and then run again: real processes over one shared fake environment per history
// (helpers/app-rerun-harness.js), as app-rerun-histories.test.js runs the single interruptions. Each history interrupts a create, interrupts
// the rerun that recovers it at a second point, and runs the same command once more. The second points are those a recovery passes through:
// just after it proved and recorded what an earlier run left; after a lookup result is recorded and before the write that uses it; after the
// SDK's rollback is recorded and before the next attempt; inside the next attempt, at each of its later writes; just after a later run proved
// a write of that attempt; and as a finished rerun removes its record. The next attempt's own app and navigation interruptions, and a second
// refusal inside it, are app-rerun-histories.test.js's.
//
// What each history ends in is written here from the create's order of writes, not taken from a run: the environment holds each write once
// (the rolled-back writes, then the next attempt, in order), the last run sends only what no earlier run applied, and there is one app,
// under the identity the first run minted, finished as asked, with no record left. Two histories end unresolved instead, with the record kept
// and nothing more sent: a role write of an app still a draft, whose association cannot be read; and a setting PATCH whose announcement was
// recorded while the row still holds its earlier value, which a rerun cannot tell from a PATCH that was never applied.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const H = require('../helpers/app-rerun-harness.js');
const M = require('../helpers/app-rerun-history-model.js');

// Two pages, no views, published, in a custom solution: every write a create makes, each once.
const FIXTURE = M.FIXTURES.find((f) => f.id === 'p2-v0-publish');
const ARGS = H.createArgs({ pages: 2, publish: true });
const LABEL = {
  app: 'POST /appmodules', sitemap: 'POST /sitemaps', attach: 'POST /AddAppComponents', role: 'POST /appmodules(#)/appmoduleroles_association/$ref',
  setting: 'POST /appsettings', 'member/app': 'POST /AddSolutionComponent', 'member/sitemap': 'POST /AddSolutionComponent',
  'member/page/0': 'POST /AddSolutionComponent', 'member/page/1': 'POST /AddSolutionComponent', publish: 'POST /PublishXml',
};
const KEYS = Object.keys(LABEL);
const DELETE = 'DELETE /appmodules(#)';
const BATCH = 'POST /$batch';
// The writes of one attempt up to and including `key`, and those after it.
const upTo = (key) => KEYS.slice(0, KEYS.indexOf(key) + 1).map((k) => LABEL[k]);
const after = (key) => KEYS.slice(KEYS.indexOf(key) + 1).map((k) => LABEL[k]);
const ALL = upTo('publish');
// What the first run of a refused attach leaves: the app and its navigation, made and then removed in one change set. The refused attach
// itself was sent but never applied.
const ROLLED_BACK = [LABEL.app, LABEL.sitemap, BATCH];

const op = (key) => M.operationsOf(FIXTURE).find((o) => o.op === key);
const fault = (o, answer) => ({ method: o.method, path: o.path, ...(o.nth ? { nth: o.nth } : {}), answer });
const killAfter = (key) => fault(op(key), 'kill-after');
const refused = (key) => fault(op(key), { status: 400 });
// A rerun reads all its record leaves open before it records anything, so its first read, armed this way, kills it just after the first
// line it records.
const FIRST_LINE = { method: 'GET', path: '.', nth: 1, answer: 'a-point' };
const ROLES = { method: 'GET', path: '^/roles\\?', answer: 'a-point' };
// A rerun that has not settled the setting reads its row twice: once with all its record leaves open, then where the SDK chooses POST or
// PATCH. The second read's result is what is recorded before the write.
const SETTING_ROW = { method: 'GET', path: '^/appsettings/Microsoft\\.Dynamics\\.CRM\\.RetrieveUnpublishedMultiple\\(\\)\\?', nth: 2, answer: 'a-point' };
// The first run's own read of that row, on an org whose platform made the row with the app.
const EXISTING_ROW = { ...SETTING_ROW, nth: 1 };
const DELETE_RECORDED = { method: 'DELETE', path: '^/appmodules\\(', answer: 'a-point' };
const BATCH_RECORDED = { method: 'POST', path: '^/\\$batch$', answer: 'a-point' };

// One earlier run: killed or not, exactly the writes it sent, and (`last`) the line it left last in its record.
const killed = (faults, sent, last = null) => ({ faults, sent, killed: true, last });
const ended = (faults, sent) => ({ faults, sent, killed: false, last: null });

const POINTS = [
  'just after a rerun proved what the first run left',
  'after a lookup result is recorded, before its write',
  'after the rollback is recorded, before the next attempt',
  'inside the next attempt, at a later write',
  'just after a later run proved a write of the next attempt',
  'as a finished rerun removes its record, then another rerun',
];

const NEXT = ['attach', 'role', 'setting', 'member/app', 'member/sitemap', 'member/page/0', 'member/page/1', 'publish'];
const PROVED = ['app', 'sitemap', 'attach', 'setting', 'member/app', 'member/sitemap', 'member/page/0', 'member/page/1', 'publish'];

const HISTORIES = [
  { id: 'app applied unread, then the rerun killed just after it proved the app', point: POINTS[0], runs: [
    killed([killAfter('app')], [LABEL.app]),
    killed([FIRST_LINE], [], { kind: 'corroborate', key: 'app' }),
  ], expect: 'finished', applied: ALL, finalSent: after('app') },

  { id: 'app applied unread, then the rerun killed with the role it found recorded and not yet written', point: POINTS[1], runs: [
    killed([killAfter('app')], [LABEL.app]),
    killed([ROLES], [LABEL.sitemap, LABEL.attach], { kind: 'bind', key: 'role' }),
  ], expect: 'finished', applied: ALL, finalSent: after('attach') },
  { id: 'app applied unread, then the rerun killed with the setting POST recorded and not yet sent', point: POINTS[1], runs: [
    killed([killAfter('app')], [LABEL.app]),
    killed([SETTING_ROW], upTo('role').slice(1), { kind: 'bind', key: 'setting', method: 'POST' }),
  ], expect: 'finished', applied: ALL, finalSent: after('role') },
  { id: 'setting PATCH recorded by the first run, then the rerun killed after announcing it and before sending it', point: POINTS[1], org: { autoSetting: '0' }, runs: [
    killed([EXISTING_ROW], upTo('role'), { kind: 'bind', key: 'setting', method: 'PATCH' }),
    killed([FIRST_LINE], [], { kind: 'announce', key: 'setting' }),
  ], expect: 'unresolved', applied: upTo('role'), finalSent: [] },

  { id: 'navigation refused, killed after its rollback by DELETE was recorded, then the next attempt\'s app applied unread', point: POINTS[2], runs: [
    killed([refused('sitemap'), DELETE_RECORDED], [LABEL.app, LABEL.sitemap, DELETE], { kind: 'rollback-settle' }),
    killed([killAfter('app')], [LABEL.app], { kind: 'next-attempt' }),
  ], expect: 'finished', applied: [LABEL.app, DELETE, ...ALL], finalSent: after('app') },
  { id: 'attach refused, killed after its rollback by change set was recorded, then the next attempt\'s app applied unread', point: POINTS[2], runs: [
    killed([refused('attach'), BATCH_RECORDED], [...upTo('attach'), BATCH], { kind: 'rollback-settle' }),
    killed([killAfter('app')], [LABEL.app], { kind: 'next-attempt' }),
  ], expect: 'finished', applied: [...ROLLED_BACK, ...ALL], finalSent: after('app') },

  ...NEXT.map((key) => ({
    id: `attach refused and rolled back, then the next attempt's ${key} applied unread`, point: POINTS[3], runs: [
      ended([refused('attach')], [...upTo('attach'), BATCH]),
      killed([killAfter(key)], upTo(key)),
    ],
    // The role of an app still a draft cannot be read, so the role write stays unproved.
    ...(key === 'role'
      ? { expect: 'unresolved', applied: [...ROLLED_BACK, ...upTo('role')], finalSent: [] }
      : { expect: 'finished', applied: [...ROLLED_BACK, ...ALL], finalSent: after(key) }),
  })),

  ...PROVED.map((key) => ({
    id: `attach refused and rolled back, the next attempt's ${key} applied unread, then a rerun killed just after it proved it`, point: POINTS[4], runs: [
      ended([refused('attach')], [...upTo('attach'), BATCH]),
      killed([killAfter(key)], upTo(key)),
      killed([FIRST_LINE], [], { kind: 'corroborate', key }),
    ],
    expect: 'finished', applied: [...ROLLED_BACK, ...ALL], finalSent: after(key),
  })),

  { id: 'app applied unread, then the rerun finished and was killed removing its record', point: POINTS[5], runs: [
    { faults: [killAfter('app')], sent: [LABEL.app], killed: true, last: null },
    { faults: [], sent: after('app'), killed: true, last: null, killAtRetire: true },
  ], expect: 'finished', applied: ALL, finalSent: [] },
];

const recordLines = (m) => fs.readFileSync(H.recordFile(m), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

async function runHistory(h) {
  const m = H.machine(h.org || {});
  for (const [i, spec] of h.runs.entries()) {
    const r = await H.run(m, ARGS, { faults: spec.faults, killAtRetire: spec.killAtRetire === true });
    const what = `${h.id}, run ${i + 1}`;
    assert.equal(r.killed, spec.killed, `${what} is ${spec.killed ? '' : 'not '}killed: ${r.code} ${r.stdout}${r.stderr}`);
    assert.deepEqual(r.writes, spec.sent, `${what} sends exactly these`);
    assert.equal(H.records(m).length, 1, `${what} leaves its record`);
    if (spec.last) {
      const last = recordLines(m).pop();
      assert.equal(last.kind, spec.last.kind, `${what} stops just after it recorded a ${spec.last.kind} line: ${JSON.stringify(last)}`);
      if (spec.last.key) assert.equal(last.key, spec.last.key, `${what}: that line is of ${spec.last.key}`);
      if (spec.last.method) assert.equal(last.facts && last.facts.method, spec.last.method, `${what}: the setting is recorded as a ${spec.last.method}`);
    }
  }
  const final = await H.run(m, ARGS);
  assert.deepEqual(final.writes, h.finalSent, `${h.id}: the last run sends only what no earlier run applied`);
  assert.deepEqual(H.applied(m), h.applied, `${h.id}: the environment holds each write once`);
  if (h.expect === 'unresolved') {
    H.assertUnresolved(m, final, h.id);
    return;
  }
  assert.equal(final.code, 0, `${h.id}: the last run finishes: ${final.stdout}${final.stderr}`);
  assert.equal(final.result && final.result.ok, true, `${h.id}: ${final.stdout}`);
  const identities = [...new Set(H.appPosts(m).map((p) => `${p.appmoduleid.toLowerCase()} ${p.uniquename}`))];
  assert.equal(identities.length, 1, `${h.id}: every app write is the first run's app: ${JSON.stringify(identities)}`);
  assert.equal(`${final.result.appId.toLowerCase()} ${final.result.uniqueName}`, identities[0], `${h.id}: the last run reports that app`);
  H.assertOneFinishedApp(final.state, { publish: true, solution: true, pages: 2, views: [] });
  assert.deepEqual(H.records(m), [], `${h.id}: the record is removed once the app is finished`);
}

const executed = [];

test('the histories are distinct and name only the listed points', () => {
  assert.equal(new Set(HISTORIES.map((h) => h.id)).size, HISTORIES.length, 'no history listed twice');
  assert.deepEqual(HISTORIES.filter((h) => !POINTS.includes(h.point)).map((h) => h.id), []);
});

test('each rerun interrupted again, then run once more', { concurrency: 4 }, async (t) => {
  await Promise.all(HISTORIES.map((h) => t.test(h.id, async () => {
    await runHistory(h);
    executed.push(h);
  })));
});

test('the histories that passed reach every point', () => {
  const reached = new Set(executed.map((h) => h.point));
  process.stdout.write(`# points: listed=${POINTS.length} reached=${reached.size} histories=${executed.length}/${HISTORIES.length}\n`);
  assert.deepEqual(POINTS.filter((p) => !reached.has(p)), []);
});
