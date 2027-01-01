'use strict'; // @test area=build layer=entry kind=behaviour
// The warnings of engine/verify/setting-checks.js as a maker gets them: from the verify command (verify-model-app.js main) and from the build command with
// `--verify`, over the vendored SDK and the fake environment. Each difference is made by itself, and what its words say a build does about it is held to what
// the next build does. features/setting-checks-verify.test.js has the rules.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadCli } = require('../helpers/cli-harness.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec } = require('../helpers/lifecycle-harness.js');
const { mainRun, ENVIRONMENT } = require('../helpers/engine-entry-route.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');
const host = (file) => require(path.join(SCRIPTS, 'host', file));

// The kitchen sink without its page, with a required level and a permission stated for two columns.
function appSpec() {
  const { pages, ...spec } = kitchenSinkSpec();
  for (const area of spec.appShell.areas) for (const group of area.groups) group.subAreas = group.subAreas.filter((entry) => !entry.page);
  const column = (name) => spec.entities[0].columns.find((c) => c.schemaName === name);
  column('contoso_headcount').required = 'recommended';
  column('contoso_rate').isValidForUpdate = false;
  return spec;
}

const rows = (org, set) => [...org.rowsOf(set).values()];
const inBoth = (row, change) => { for (const layer of ['data', 'published']) if (row[layer]) change(row[layer]); };
const view = (org) => rows(org, 'savedqueries').find((r) => r.data.name === 'Open Projects');
const form = (org) => rows(org, 'systemforms').find((r) => r.data.name === 'Project' && r.data.type === 2);
const escalate = (org) => rows(org, 'appactions').find((r) => r.data.onclickeventjavascriptfunctionname && !r.data._parentappactionid_value);
const attribute = (org, name) => org.metadata.tables.get('contoso_project').Attributes.get(name);
// `stays`: a build leaves it. `asks`: the next build needs the maker's word for it.
const CHANGES = {
  'a button was taken away': { change: (org) => org.rowsOf('appactions').delete(escalate(org).id), says: /^command-button:contoso_project\.\w+ \(no button calls /, stays: true },
  'a view was switched off': { change: (org) => inBoth(view(org), (d) => Object.assign(d, { statecode: 1, statuscode: 2 })), says: /^view-active:contoso_project\.Open Projects \(the view is switched off/, stays: true },
  'a form was switched off': { change: (org) => inBoth(form(org), (d) => { d.formactivationstate = 0; }), says: /^form-active:contoso_project\.Project \(the form is switched off/, stays: true },
  'a form was given to everyone': { change: (org) => inBoth(form(org), (d) => { d.formxml = d.formxml.replace(/<DisplayConditions[\s\S]*?<\/DisplayConditions>/i, ''); }), says: /^form-roles:contoso_project\.Project \(the form is offered to everyone, and the App Spec offers it to 'Kitchen Planner'/ },
  'a role was taken off a form': { change: (org) => inBoth(form(org), (d) => { d.formxml = d.formxml.replace(/<Role Id="[^"]*"/i, '<Role Id="{99999999-9999-4999-8999-999999999999}"'); }), says: /^form-roles:contoso_project\.Project \(users with the role 'Kitchen Planner' are not offered the form/ },
  'a link was changed': { change: (org) => inBoth(rows(org, 'sitemaps')[0], (d) => { d.sitemapxml = d.sitemapxml.replace('contoso.example/help', 'contoso.example/other'); }), says: /^subarea-link:\w+ \(no entry of the navigation leads to https:\/\/contoso\.example\/help/, asks: true },
  'quick create was switched off': { change: (org) => { org.metadata.tables.get('contoso_task').IsQuickCreateEnabled = false; }, says: /^quick-create:contoso_task \(quick create is off for this table/ },
  'a required level was changed': { change: (org) => { attribute(org, 'contoso_headcount').RequiredLevel.Value = 'None'; }, says: /^column-required:contoso_project\.contoso_headcount \(it is not required, and the App Spec has recommended/ },
  'an update was allowed': { change: (org) => { attribute(org, 'contoso_rate').IsValidForUpdate = true; }, says: /^column-allowed:contoso_project\.contoso_rate \(update is allowed, and the App Spec does not allow it/ },
};
const READS = 67; // what verify asked of this app before it said any of this
const WARNINGS = /^(command-button|view-active|form-active|form-roles|subarea-link|quick-create|column-required|column-allowed):/;

// verify-model-app.js main(), its token and its socket replaced by the fake's client.
async function verifyCommand(harness, org, spec) {
  const file = path.join(makeTempDir('setting-checks-spec-'), 'app-spec.json');
  fs.writeFileSync(file, JSON.stringify(spec));
  let printed;
  const cli = loadCli(path.join(SCRIPTS, 'verify-model-app.js'), {
    argv: ['--env', org.origin, '--spec', `@${file}`],
    requires: {
      './host/dataverse-auth.js': { ...host('dataverse-auth.js'), emitResult: (ok, payload) => { printed = { ok, payload }; } },
      './host/sdk-http-client.js': { ...host('sdk-http-client.js'), createAzHttpClient: () => harness.client },
    },
  });
  const mark = org.mark();
  await cli.main();
  const { payload } = printed;
  return { ok: printed.ok, payload, said: (payload.warnings || []).filter((line) => WARNINGS.test(line)), open: payload.unverified || [], reads: org.requests.slice(mark).length, text: cli.stderr.join('') };
}
const builtApp = async (spec) => {
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, path.join(makeTempDir('setting-checks-'), 'a'));
  const { result } = await harness.build(spec);
  assert.equal(result.ok, true, result.error);
  return { org, harness, first: result };
};

test('the verify command says nothing of an app that is as it was built, and asks as often as before', { timeout: 120000 }, async () => {
  const spec = appSpec();
  const { org, harness, first } = await builtApp(spec);
  assert.deepEqual((first.verify.warnings || []).filter((line) => WARNINGS.test(line)), []);
  const report = await verifyCommand(harness, org, spec);
  assert.deepEqual([report.ok, report.said, report.open, report.reads], [true, [], [], READS]);
});

for (const [what, { change, says, stays, asks }] of Object.entries(CHANGES)) {
  test(`the verify command: ${what}, by itself: a warning and no failure, and the next build ${stays ? 'leaves it' : asks ? 'asks before it sets it back' : 'sets it back'}`, { timeout: 120000 }, async () => {
    const spec = appSpec();
    const { org, harness } = await builtApp(spec);
    change(org);
    const report = await verifyCommand(harness, org, spec);
    assert.equal(report.ok, true, report.text);
    assert.deepEqual([report.said.length, report.open], [1, []], report.said.join('\n'));
    assert.match(report.said[0], says);
    assert.match(report.said[0], stays ? /in Power Apps\)$/ : asks ? /asks first where it takes another entry out\)$/ : /the next build (sets it back|switches it on)\)$/);
    assert.match(report.text, / {2}⚠ [\w-]+: .* — [^\n]*\n/);
    assert.equal(report.reads, READS, 'it costs no request');

    const unattended = await harness.build(spec);
    if (asks) {
      assert.match((unattended.result.errors || []).join(), /without --allow-destructive:\n.*drops navigation target\(s\): url:https:\/\/contoso\.example\/other/);
      const allowed = await harness.build(spec, { allowDestructive: true });
      assert.equal(allowed.result.ok, true, allowed.result.error);
    } else assert.equal(unattended.result.ok, true, unattended.result.error);
    assert.equal((await verifyCommand(harness, org, spec)).said.length, stays ? 1 : 0);
  });
}

test('the build command says of these only what it leaves as it is: what it has just set can still be read from before', { timeout: 300000 }, async (t) => {
  const spec = appSpec();
  for (const [what, { change, says, stays }] of Object.entries(CHANGES)) {
    const org = createLifecycleOrg({ origin: ENVIRONMENT });
    let done = false;
    // At the first publish after the roles of the form are written: the last thing of these the build sets.
    const answer = async (req) => {
      if (!done && /PublishXml/.test(req.url) && form(org) && /<Role /i.test(form(org).data.formxml)) { done = true; await org.request({ url: req.url, method: req.method, headers: req.headers, body: req.body && String(req.body) }); change(org); return { statusCode: 204, headers: {}, body: '' }; }
      return null;
    };
    const { settled, run } = await mainRun(t, spec, { argv: ['--publish', '--non-interactive', '--verify'], orgOf: org, answer, modules: { './host/verify-spec.js': host('verify-spec.js') } });
    assert.equal(done, true, what);
    assert.equal(settled.exitCode, 0, `${what}: ${run.cli.stderrText()}`);
    const said = (run.printed.payload.verify.warnings || []).filter((line) => WARNINGS.test(line));
    assert.equal(said.length, stays ? 1 : 0, `${what}: ${said.join()}`);
    if (stays) assert.match(said[0], says);
  }
});
