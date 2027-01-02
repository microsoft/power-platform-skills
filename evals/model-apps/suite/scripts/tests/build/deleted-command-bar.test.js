'use strict'; // @test area=build layer=root kind=behaviour
// Every button of a table was deleted outside the plugin after a build had made its command bar. The workspace still holds that bar as it was, so the next
// build's push was one that deletes rows which are gone, and it was refused: "Refusing to push command ...: it would delete app action ... deleted since the
// fetch". The bar is made again as the App Spec has it, and said; nothing is ever deleted from a command bar, whoever made it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec } = require('../helpers/lifecycle-harness.js');
const { mainRun, PUBLISH, ENVIRONMENT } = require('../helpers/engine-entry-route.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');

const filesOf = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name)).sort();
const TABLE = 'contoso_project';
const FUNCTION = 'Project.escalate';
function appSpec() {
  const { pages, ...spec } = kitchenSinkSpec();
  for (const area of spec.appShell.areas) for (const group of area.groups) group.subAreas = group.subAreas.filter((entry) => !entry.page);
  spec.commands.length = 1;
  return spec;
}
const bar = (org) => [...org.rowsOf('appactions').values()];
const calls = (org) => bar(org).map((row) => row.data.onclickeventjavascriptfunctionname).sort();
const SAID = new RegExp(`the command bar that an earlier build made for ${TABLE} is gone: its buttons were deleted outside the build\\. It is made again as the App Spec has it\\. If you do not want it: 1\\. take its entries out of commands\\[\\]; 2\\. then delete its buttons in Power Apps, because a build removes none\\.`);

async function builtApp(spec) {
  const org = createLifecycleOrg();
  const sent = [];
  const tap = { real: org.request, meet: async () => null };
  org.request = async (req) => {
    const own = await tap.meet(req);
    if (own) return own;
    sent.push(`${req.method} ${decodeURIComponent(req.url)}\n${req.body || ''}`);
    return tap.real(req);
  };
  const harness = createLifecycleHarness(org, path.join(makeTempDir('deleted-bar-'), 'a'));
  const build = async (of = spec) => {
    sent.length = 0;
    const { result, warnings } = await harness.build(of);
    return { ok: result.ok, error: result.error || (result.errors || []).join(), said: warnings.filter((line) => /command bar/.test(line)), writes: sent.filter((line) => !/^GET /.test(line) && /appactions/.test(line)), deletes: sent.filter((line) => /DELETE [^\n]*appactions/.test(line)) };
  };
  const first = await build();
  assert.equal(first.ok, true, first.error);
  assert.deepEqual([first.said, calls(org)], [[], [FUNCTION]]);
  return { org, harness, tap, build, clear: () => { for (const row of bar(org)) org.rowsOf('appactions').delete(row.id); } };
}
const theirs = (org, like) => {
  const id = '99999999-9999-4999-8999-999999999999';
  org.rowsOf('appactions').set(id, { ...structuredClone(like), id, data: { ...structuredClone(like.data), appactionid: id, buttonlabeltext: 'Theirs', onclickeventjavascriptfunctionname: 'Their.start' } });
};

test('the only button was deleted: the next build makes it again and says so, and the build after it has nothing to do', { timeout: 120000 }, async () => {
  const { org, build, clear } = await builtApp(appSpec());
  clear();
  const next = await build();
  assert.equal(next.ok, true, next.error);
  assert.deepEqual([calls(org), next.deletes, next.said.length], [[FUNCTION], [], 1]);
  assert.match(next.said[0], SAID);
  const after = await build();
  assert.deepEqual([after.ok, after.writes, after.said, calls(org)], [true, [], [], [FUNCTION]]);
});

// What the message says to do, step by step. The bar is there again when it is read, so the App Spec alone is not enough; and deleted first, it would be made again.
test('the maker does not want the bar: its entries out of the App Spec, then its buttons deleted, and it stays away', { timeout: 120000 }, async () => {
  const spec = appSpec();
  const { org, build, clear } = await builtApp(spec);
  clear();
  assert.match((await build()).said[0], SAID);
  const { commands, ...without } = spec;
  const first = await build(without);
  assert.deepEqual([first.ok, first.said, first.writes, calls(org)], [true, [], [], [FUNCTION]], 'step 1 alone: a build removes none');
  clear();
  for (const time of [1, 2]) {
    const then = await build(without);
    assert.deepEqual([then.ok, then.said, then.writes, calls(org)], [true, [], [], []], `after step 2, build ${time}`);
  }
});

test('what a released build left when it failed on this, the new bar over the rows that are gone, is no trap either', { timeout: 120000 }, async () => {
  const { org, harness, build, clear } = await builtApp(appSpec());
  clear();
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(harness.workspaceDir), instanceUrl: org.origin, httpClient: harness.client });
  await sdk.createArtifact('command', { entityLogicalName: TABLE, commandBars: [] });
  await assert.rejects(sdk.pushArtifact('command', TABLE), { code: 'COMMAND_ROW_NOT_IN_BAR' }, 'control: where that build stopped');
  const next = await build();
  assert.deepEqual([next.ok, calls(org), next.deletes, next.said.length], [true, [FUNCTION], [], 1], next.error);
});

// The copy goes only when Dataverse says that the table has no button: one whole, empty answer. Any other answer stops the build as before, with the copy as it was.
test('a read of the bar that fails, is refused or leaves it open drops nothing: the copy stays byte for byte, and with a plain answer the build goes on', { timeout: 240000 }, async () => {
  const { org, harness, tap, build, clear } = await builtApp(appSpec());
  const copy = () => filesOf(harness.workspaceDir).filter((file) => /[\\/]commands[\\/]/.test(file)).map((file) => [file, fs.readFileSync(file, 'utf8')]);
  const held = copy();
  assert.ok(held.length >= 2, 'the copy and what the server answered for it');
  clear();
  const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const refused = { error: { code: '0x80040220', message: 'No access.' } };
  const answers = {
    'no right to read': () => json(403, refused),
    'a fault of the service': () => json(500, { error: { code: '0x80040216', message: 'An unexpected error occurred.' } }),
    'not found': () => json(404, { error: { code: '0x80060888', message: 'Resource not found.' } }),
    'no answer': () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); },
    'an empty page that says there is more': () => json(200, { value: [], '@Microsoft.Dynamics.CRM.morerecords': true }),
    'an empty page with a link to a next one': () => json(200, { value: [], '@odata.nextLink': `${org.origin}/api/data/v9.0/appactions?$skiptoken=p1` }),
    'an error beside an empty page': () => json(200, { value: [], ...refused }),
    'no list': () => json(200, { value: 'none' }),
    'a sign-in page': () => json(200, '<html>Sign in</html>'),
  };
  for (const [what, answer] of Object.entries(answers)) {
    let asked = 0;
    tap.meet = async (req) => (req.method === 'GET' && /\/appactions\?/.test(req.url) ? (asked += 1, answer()) : null);
    const stopped = await build().catch((error) => ({ ok: false, error: error.message, said: [], writes: [] }));
    assert.ok(asked > 0, what);
    assert.deepEqual([stopped.ok, stopped.said, stopped.writes, calls(org)], [false, [], [], []], `${what}: ${stopped.error}`);
    assert.deepEqual(copy(), held, what);
  }
  tap.meet = async () => null;
  const next = await build();
  assert.deepEqual([next.ok, calls(org), next.said.length], [true, [FUNCTION], 1], next.error);
});

test('a first create that did not get through is no bar that is gone: the next build makes it, and says nothing of a deletion', { timeout: 120000 }, async () => {
  const { org, harness, build, clear } = await builtApp(appSpec());
  clear();
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(harness.workspaceDir), instanceUrl: org.origin, httpClient: harness.client });
  await sdk.deleteArtifact('command', TABLE);
  await sdk.createArtifact('command', { entityLogicalName: TABLE, commandBars: [] });
  const next = await build();
  assert.deepEqual([next.ok, calls(org), next.said], [true, [FUNCTION], []], next.error);
});

test('the button is out of the App Spec as well: nothing is made, and nothing is said', { timeout: 120000 }, async () => {
  const spec = appSpec();
  const { org, build, clear } = await builtApp(spec);
  clear();
  const { commands, ...without } = spec;
  const next = await build(without);
  assert.deepEqual([next.ok, calls(org), next.said, next.writes], [true, [], [], []], next.error);
});

test('somebody else\'s button is on the table: the bar stays as it is, and nothing is deleted', { timeout: 120000 }, async () => {
  const { org, build, clear } = await builtApp(appSpec());
  const [ours] = bar(org);
  clear();
  theirs(org, ours);
  const next = await build();
  assert.deepEqual([next.ok, calls(org), next.writes], [true, ['Their.start'], []], next.error);
});

test('somebody adds a button while the build looks: it stays, beside the one that is made again or alone', { timeout: 120000 }, async () => {
  const spec = appSpec();
  for (const when of ['after the build found no bar', 'just before the bar is written']) {
    const { org, tap, build, clear } = await builtApp(spec);
    const [ours] = bar(org);
    clear();
    let added = false;
    tap.meet = async (req) => {
      const now = when.startsWith('after') ? req.method === 'GET' && /appactions/.test(req.url) : req.method === 'POST' && /\$batch|\/appactions/.test(req.url) && /onclickevent/i.test(String(req.body));
      if (!now || added) return null;
      added = true;
      const answer = when.startsWith('after') ? await tap.real(req) : null;
      theirs(org, ours);
      return answer;
    };
    const next = await build();
    assert.equal(added, true, when);
    assert.equal(next.ok, true, `${when}: ${next.error}`);
    assert.ok(calls(org).includes('Their.start'), `${when}: ${calls(org)}`);
    assert.deepEqual(next.deletes, [], when);
  }
});

test('through the build command: the bar is made again, the maker is told, and the run ends well', { timeout: 120000 }, async (t) => {
  const spec = appSpec();
  const org = createLifecycleOrg({ origin: ENVIRONMENT });
  const first = await mainRun(t, spec, { orgOf: org });
  assert.equal(first.settled.exitCode, 0, first.run.cli.stderrText());
  for (const row of bar(org)) org.rowsOf('appactions').delete(row.id);
  const next = await mainRun(t, spec, { orgOf: org, folder: first.folder, argv: [...PUBLISH, '--allow-destructive'] });
  assert.equal(next.settled.exitCode, 0, next.run.cli.stderrText());
  assert.match(next.run.cli.stderrText(), SAID);
  assert.deepEqual(calls(org), [FUNCTION]);
  assert.deepEqual(next.route.wire.filter((sent) => sent.method === 'DELETE'), []);
});
