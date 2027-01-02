'use strict'; // @test area=build layer=entry kind=behaviour
// A workspace that says a build created a live app and did not finish it, handed to the build command as a maker runs it, in a process of its own: the app is finished unasked only when
// this user's private folder knows it (scripts/host/made-here-account.js). The check is made deep in the preflight (engine/build/apply-discovery.js), and this holds the way to it:
// a command that lost the environment on that way took the workspace's word again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { measure } = require('../helpers/memory-budget.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const ENV = 'https://contoso.crm.dynamics.com';
const SPEC = {
  schemaVersion: 2, solution: { uniqueName: 'ContosoOrders', displayName: 'Contoso Orders', publisherPrefix: 'contoso' }, app: { name: 'Orders', uniqueName: 'contoso_orders' },
  entities: [{ schemaName: 'contoso_order', displayName: 'Order', pluralName: 'Orders', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' } }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Orders', subAreas: [{ entity: 'contoso_order', title: 'Orders' }] }] }] },
};
const ACCOUNT = ['.power-platform-skills', 'model-apps', 'first-build'];

/** A build whose app publish loses its answer, and the same command again, unattended; `between(home)` runs before the second. */
async function takenUp(between, more = []) {
  const args = (run) => {
    fs.writeFileSync(path.join(run, 'app', 'app-spec.json'), JSON.stringify(SPEC));
    return ['--env', ENV, '--spec', `@${path.join(run, 'app', 'app-spec.json')}`, '--workspace', path.join(run, 'workspace'), '--apply', '--publish', '--non-interactive'];
  };
  let lost = false;
  let second = false;
  const writes = [];
  const result = await measure({
    command: { name: 'taken-over', script: 'build-model-app.js', setup: { script: 'build-model-app.js', args, stops: true }, args: (run) => [...args(run), ...more] },
    input: 'small', root: makeTempDir('taken-over-'), traceGc: false, closeStdin: true, timeoutMs: 120000,
    prepare: (run) => {
      const home = path.join(run, 'home');
      assert.ok(fs.readdirSync(path.join(home, ...ACCOUNT)).length > 0, 'the first build noted the app before it sent it');
      between(home);
      second = true;
    },
    answer: async (request, org) => {
      if (second && request.method !== 'GET') writes.push(`${request.method} ${new URL(request.url, ENV).pathname}`);
      const answer = await org.request(request);
      if (!lost && /PublishXml$/.test(new URL(request.url, ENV).pathname) && /<appmodule>/.test(String(request.body))) { lost = true; return { reset: true }; }
      return answer;
    },
  });
  assert.equal(lost, true);
  return { status: result.status, said: `${result.stderr}\n${result.stdout}`, writes };
}

test('the command finishes an app this user\'s own build left, unasked', async () => {
  const own = await takenUp(() => {});
  assert.equal(own.status, 0, own.said.slice(-1800));
});

test('the command asks before it updates an app only the workspace calls this user\'s: nothing is sent, and the approval it names goes on', async () => {
  const forget = (home) => fs.rmSync(path.join(home, ...ACCOUNT), { recursive: true });
  const asked = await takenUp(forget);
  assert.notEqual(asked.status, 0, 'the app was taken over on the word of the workspace');
  assert.match(asked.said, /\(begun by a build this user has no record of on this machine, and not finished\).*--allow-destructive/s);
  assert.deepEqual(asked.writes, []);
  const approved = await takenUp(forget, ['--allow-destructive']);
  assert.equal(approved.status, 0, approved.said.slice(-1800));
});
