'use strict'; // @test area=build layer=entry kind=behaviour
// Names Dataverse refuses for their length are refused by the spec check, before a build writes anything: an app's was refused only after its
// tables were made. What only reads a spec says it as a warning. And the lint says what a new app shows for a navigation node without a name.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir, childConfigDir } = require('../helpers/temp-dirs.js');
const { ENV } = require('../helpers/build-command-harness.js');
const { validateAppSpec } = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
const { lintReport } = require('../../../../../../plugins/model-apps/engine/features/app/lint-report.js');

const specOf = (over = {}) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'ContosoTasks', displayName: 'Tasks', publisherPrefix: 'contoso' },
  app: { name: 'Tasks' },
  entities: [{ schemaName: 'contoso_Task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_Name', displayName: 'Name' } }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_Task', title: 'Tasks' }] }] }] },
  ...over,
});
const FACTS = { parseUrl: (text) => new URL(text) };
// 'contoso_' is 8 of the characters; what the unique name does not take from the display name does not count.
const named = (length) => ({ name: `My (App) ${'x'.repeat(length - 13)}` });
const list = (length) => [{ name: `contoso_${'t'.repeat(length - 8)}`, displayName: 'List', options: ['One', 'Two'] }];
const solution = (length) => ({ ...specOf().solution, uniqueName: 'S'.repeat(length) });
const BUILDS = ['design', 'plan', 'deploy'];

const LIMITS = {
  'an app name': [40, (n) => ({ app: named(n) }), /^the app's unique name 'contoso_myappx+' is 41 characters long, and Dataverse takes at most 40\. .*State a shorter app\.uniqueName; .*renamed it, state the unique name it has\.$/],
  'a stated unique name': [40, (n) => ({ app: { name: 'Tasks', uniqueName: 'u'.repeat(n) } }), /^app\.uniqueName 'u+' is 41 characters long, and Dataverse takes at most 40\. State a shorter one; /],
  'a solution name': [50, (n) => ({ solution: solution(n) }), /^solution\.uniqueName 'S+' is 51 characters long, and Dataverse takes at most 50\. State a shorter one; /],
  'the name of a choice list': [225, (n) => ({ globalChoices: list(n) }), /^globalChoices\[\]: name 'contoso_t+' is 226 characters long, and Dataverse takes at most 225 /],
};
for (const [what, [max, over, says]] of Object.entries(LIMITS)) {
  test(`${what} of ${max} characters is built, one more is an error for every build and a warning where a spec is only read`, () => {
    for (const profile of BUILDS) {
      assert.deepEqual(validateAppSpec(specOf(over(max)), { profile }), { ok: true, errors: [], warnings: [] }, profile);
      const { ok, errors } = validateAppSpec(specOf(over(max + 1)), { profile });
      assert.deepEqual([ok, errors.length], [false, 1], profile);
      assert.match(errors[0], says, profile);
    }
    for (const opts of [{ profile: 'structural' }, { profile: 'deploy', nameLengths: 'warn' }, { profile: 'plan', reconstructed: true }]) {
      const { ok, warnings } = validateAppSpec(specOf(over(max + 1)), opts);
      assert.deepEqual([ok, warnings.length], [true, 1], JSON.stringify(opts));
      assert.match(warnings[0], says);
    }
  });
}

test('an app with a long display name and a short unique name of its own is built, as a renamed app is', () => {
  assert.deepEqual(validateAppSpec(specOf({ app: { ...named(90), uniqueName: 'contoso_tasks' } })), { ok: true, errors: [], warnings: [] });
});

const run = (script, args, cwd) => {
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: childConfigDir() };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') delete env[name];
  return spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', script), '--env', ENV, '--spec', '@app-spec.json', ...args], { cwd, encoding: 'utf8', env: { ...env, PATH: path.dirname(process.execPath) } });
};
test('a dry run stops at the name, whatever its stage, and leaves the folder as it was', () => {
  const dir = makeTempDir('build-names-');
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify(specOf({ app: named(41) })));
  for (const args of [['--no-live-plan'], ['--no-live-plan', '--stage', 'data']]) {
    const r = run('build-model-app.js', args, dir);
    const { ok, errors } = JSON.parse(r.stdout);
    assert.deepEqual([r.status, ok, errors.length], [1, false, 1], args.join(' '));
    assert.match(errors[0], LIMITS['an app name'][2]);
    assert.deepEqual(fs.readdirSync(dir), ['app-spec.json'], args.join(' '));
  }
});

test('the lint says of a navigation without names what a new app shows, in one line for each kind of node, and the spec check says nothing', () => {
  const entry = (n) => ({ url: `https://contoso.com/${n}` });
  const spec = specOf({ appShell: { areas: [
    { label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_Task' }, { ...entry(0), title: 'Help' }] }, { label: '', subAreas: [{ ...entry(1), title: '' }] }] },
    { groups: [{ subAreas: [entry(2), entry(3), entry(4), entry(5)] }] },
  ] } });
  const keeps = 'an app that already exists keeps the name it has.';
  const expected = [
    `appShell: a navigation area has no label (#2). A new app shows "Unknown" and a number there; ${keeps} Add a label to choose the name.`,
    `appShell: 2 navigation groups have no label (#2 in area "Work", #1 in area #2). A new app shows "New Group" there; ${keeps} Add a label to choose the name.`,
    `appShell: 6 navigation entries have no title (contoso_Task, https://contoso.com/1, https://contoso.com/2, https://contoso.com/3, https://contoso.com/4, ...). A new app shows "New Subarea" there; ${keeps} Add a title to choose the name.`,
  ];
  const said = (given) => { const { ok, errors, warnings } = lintReport(given, {}, { facts: FACTS }); return { ok, errors, appShell: warnings.filter((line) => line.includes('appShell:')) }; };
  assert.deepEqual(said(spec), { ok: true, errors: [], appShell: expected.map((line) => `lint: ${line}`) });
  assert.deepEqual(said(specOf()).appShell, [], 'nothing of one whose nodes all have a name');
  for (const profile of [...BUILDS, 'structural']) assert.deepEqual(validateAppSpec(spec, { profile }, FACTS), { ok: true, errors: [], warnings: [] }, profile);
});
