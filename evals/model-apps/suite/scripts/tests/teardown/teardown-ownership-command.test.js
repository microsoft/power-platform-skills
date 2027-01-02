'use strict'; // @test area=teardown layer=root kind=behaviour
// How a maker sees and approves the parts that are not known to be their app's (engine/teardown/ownership.js) on the command line: both routes through the real entry
// (helpers/reach-cli.js runEntry), the dry run as `app.teardown.plan` in its own realm and the run on the engine route, over the fake lifecycle organization and an
// in-memory socket. And what a build that stopped half way leaves behind: its workspace alone says what it made.

// First, before a module can take the real timers: the back-offs before a failed read is sent again are skipped, not waited out.
require('../helpers/virtual-clock.js').installVirtualClock({ maxSkippedMs: 45000 });
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { runEntry } = require('../helpers/reach-cli.js');
const { engineRoute, removeAz } = require('../helpers/teardown-engine-route.js');
const realPlan = require('../../../../../../plugins/model-apps/scripts/host/app-teardown-plan.js');
const nodeCommandRun = require('../../../../../../plugins/model-apps/scripts/host/node-command-run.js');
const { nodeEngineHttp } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { readTeardownArguments } = require('../../../../../../plugins/model-apps/engine/teardown/arguments.js');
after(() => removeAz());

const SPEC = {
  schemaVersion: 2, minimumPluginVersion: '2.21.0',
  solution: { uniqueName: 'ContosoDesk', displayName: 'Desk', publisherPrefix: 'contoso' },
  app: { name: 'Desk' },
  entities: ['ticket', 'note'].map((name) => ({ schemaName: `contoso_${name}`, displayName: name, pluralName: `${name}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' } })),
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_ticket', title: 'Tickets' }] }] }] },
};
const json = (body, statusCode) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// A build of SPEC in an organization of its own. `refuse`: a request the service refuses, so the build stops there.
async function built({ refuse = null } = {}) {
  const org = createLifecycleOrg();
  const ask = org.request.bind(org);
  let refusing = refuse;
  org.request = async (req) => (refusing && refusing(req) ? json({ error: { code: '0x80040216', message: 'refused' } }, 400) : ask(req));
  const harness = createLifecycleHarness(org, makeTempDir('ownership-command-'));
  const stopped = await harness.build(SPEC, { verify: false }).then(({ result }) => (result.ok ? null : result), (error) => error);
  assert.equal(stopped !== null, refuse !== null, stopped && (stopped.message || JSON.stringify(stopped.errors)));
  refusing = null;
  const specPath = path.join(harness.appDir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(SPEC));
  return { org, specPath, workspaceDir: harness.workspaceDir };
}

// The teardown command with these flags: what it printed, its one result line, its exit code and the writes it sent.
async function command({ org, specPath }, ...flags) {
  const socket = engineRoute((req) => org.request(req));
  const planForTeardown = (options) => {
    const tokens = nodeCommandRun.commandTokens();
    if (typeof tokens.openRun === 'function') tokens.openRun();
    return realPlan.planForTeardown({ ...options, socket: { http: nodeEngineHttp(options.env, tokens, { agents: socket.agents }), reading: nodeCommandRun.SOCKET_READING } });
  };
  let run;
  try {
    run = await runEntry('teardown-model-app.js', {
      argv: ['--env', org.origin, '--spec', `@${specPath}`, ...flags],
      request: () => { throw new Error('every request goes through the socket'); },
      requires: { ...socket.requires, './host/app-teardown-plan.js': { ...realPlan, planForTeardown } },
      enter: socket.enter,
    });
  } finally {
    socket.close();
  }
  assert.deepEqual(socket.denied, []);
  assert.deepEqual(org.unexpected, [], 'the service knew every request');
  const line = run.stdout.split('\n').find((text) => text.startsWith('{'));
  return { ...run, result: line ? JSON.parse(line) : null, writes: socket.wire.filter((req) => req.method !== 'GET' && !/\/\$batch$/.test(req.url)) };
}
const APPLY = ['--apply', '--allow-destructive'];
const tables = ({ org }) => ['contoso_ticket', 'contoso_note'].filter((name) => org.metadata.tables.has(name));
const apps = ({ org }) => org.find('appmodules', (one) => one.uniquename === 'contoso_desk').length;
const changeRecord = ({ org }, each) => {
  const [row] = org.creationRecords();
  const held = JSON.parse(Buffer.from(row.content, 'base64').toString('utf8'));
  row.content = Buffer.from(JSON.stringify({ ...held, entries: held.entries.map(each) })).toString('base64');
};
const withoutRecord = ({ org }) => { const [row] = org.creationRecords(); org.rowsOf('webresourceset').delete(row.webresourceid); };

test('an app its build recorded: the dry run asks nothing, and the run removes it', async () => {
  const env = await built();
  const dry = await command(env);
  assert.equal(dry.exitCode, 0, dry.stderr);
  assert.equal(dry.result.offer, undefined);
  assert.doesNotMatch(dry.stderr, /It is not known whether/);
  assert.equal(dry.stderr.split('Personal views and charts of other people can not be seen from here').length, 2, 'said once');
  assert.deepEqual(dry.writes, []);
  const run = await command(env, ...APPLY);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.deepEqual([tables(env), apps(env)], [[], 0]);
});

test('an app without a record: the dry run shows the list, the run alone deletes nothing, and the command the list gives deletes what it names', async () => {
  const env = await built();
  withoutRecord(env);
  const dry = await command(env);
  assert.equal(dry.exitCode, 0, dry.stderr);
  const { ids, digest } = dry.result.offer;
  assert.equal(ids.length, 2, 'its two tables');
  for (const id of ids) assert.ok(dry.stderr.includes(id), `the list names ${id}`);
  assert.ok(dry.stderr.includes(`--apply --allow-destructive --delete-unproved <id>,<id> --approve ${digest}`), dry.stderr);
  assert.match(dry.stderr, /table contoso_ticket.*kept with its rows unless it is approved/);
  assert.deepEqual(dry.writes, []);

  const plain = await command(env, ...APPLY);
  assert.equal(plain.exitCode, 1);
  assert.equal(plain.result.offer.digest, digest, 'the dry run and the run show one list');
  assert.ok(plain.stderr.includes(`--approve ${digest}`), plain.stderr);
  assert.deepEqual(plain.writes, []);

  const wrong = await command(env, ...APPLY, '--delete-unproved', ids.join(','), '--approve', 'a'.repeat(digest.length));
  assert.equal(wrong.exitCode, 1);
  assert.deepEqual(wrong.writes, []);

  const run = await command(env, ...APPLY, '--delete-unproved', ids.join(','), '--approve', digest);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.deepEqual([tables(env), apps(env)], [[], 0]);
});

test('--approve without an id keeps every part of the list, the app goes, and the run ends well', async () => {
  const env = await built();
  // Of the tables alone it is not known who made them.
  changeRecord(env, (entry) => (entry.kind === 'table' ? { ...entry, answeredAt: null } : entry));
  const dry = await command(env);
  assert.equal(dry.result.offer.ids.length, 2, dry.stderr);
  const { digest } = dry.result.offer;
  assert.ok(dry.stderr.includes(`To keep all of them: --apply --allow-destructive --approve ${digest}`), dry.stderr);
  const run = await command(env, ...APPLY, '--approve', digest);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.deepEqual([tables(env), apps(env)], [['contoso_ticket', 'contoso_note'], 0]);
});

test('a build that stopped before its app was there: its workspace says what it made, and the teardown removes it without a question', async () => {
  const env = await built({ refuse: (req) => req.method === 'POST' && /\/appmodules(\?|$)/.test(req.url) });
  assert.deepEqual(env.org.creationRecords(), [], 'the build did not reach the record');
  assert.equal(fs.readdirSync(env.workspaceDir).filter((name) => name.startsWith('creation-record.')).length, 1);
  assert.equal(tables(env).length, 2);
  const dry = await command(env);
  assert.equal(dry.exitCode, 0, dry.stderr);
  assert.equal(dry.result.offer, undefined, dry.stderr);
  const run = await command(env, ...APPLY);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.deepEqual(tables(env), []);
});

test('the same half-built app from a folder without its workspace: nothing says what the build made, so the maker is asked', async () => {
  const env = await built({ refuse: (req) => req.method === 'POST' && /\/appmodules(\?|$)/.test(req.url) });
  for (const name of fs.readdirSync(env.workspaceDir)) if (name.startsWith('creation-record.')) fs.rmSync(path.join(env.workspaceDir, name));
  const dry = await command(env);
  assert.equal(dry.exitCode, 0, dry.stderr);
  assert.equal(dry.result.offer.ids.length, 2, dry.stderr);
  assert.deepEqual(dry.writes, []);
});

test('the flags of an approval: refused without --apply, without the digest, and for what is no id, before anything is read', async () => {
  const id = '0000000a-0000-4000-8000-000000000001';
  const read = (flags) => readTeardownArguments({ positional: [], flags: { env: 'https://contoso.crm.dynamics.com', spec: '@app-spec.json', ...flags } }, null);
  for (const [flags, words] of [
    [{ 'delete-unproved': id }, /needs --approve with the digest/],
    [{ 'delete-unproved': id, apply: true }, /needs --approve with the digest/],
    [{ 'delete-unproved': id, approve: 'abc' }, /go with --apply/],
    [{ approve: 'abc' }, /go with --apply/],
    [{ 'delete-unproved': `${id},all`, approve: 'abc', apply: true }, /'all' is none/],
    [{ 'delete-unproved': '*', approve: 'abc', apply: true }, /'\*' is none/],
  ]) {
    const answer = read(flags);
    assert.equal(answer.code, 'FLAG_INVALID', JSON.stringify(flags));
    assert.match(answer.text, words);
  }
  assert.deepEqual(read({ apply: true, approve: 'abc', 'delete-unproved': `${id.toUpperCase()}, ${id},` }).choice, { ids: [id], digest: 'abc' });
  assert.deepEqual(read({ apply: true, approve: 'abc' }).choice, { ids: [], digest: 'abc' });
  assert.equal(read({ apply: true }).choice, null);
});
