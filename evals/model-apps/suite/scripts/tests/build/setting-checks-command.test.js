'use strict'; // @test area=build layer=entry kind=behaviour
// The warnings of engine/verify/setting-checks.js as a maker gets them from the verify command (verify-model-app.js main), and that a build with `--verify`
// sends nothing for them and says none, over the vendored SDK and the fake environment. Each difference is made by itself, and what its words say a build does about it is held to what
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
  // Two buttons of this app call the one function: the numbers are said, and no button is named.
  'a button was taken away': { change: (org) => org.rowsOf('appactions').delete(escalate(org).id), says: /^command-button:contoso_project\.Project\.escalate \(1 button of the command bar calls it, and the App Spec has 2 buttons; /, stays: true },
  'a view was switched off': { change: (org) => inBoth(view(org), (d) => Object.assign(d, { statecode: 1, statuscode: 2 })), says: /^view-active:contoso_project\.Open Projects \(the view is switched off/, stays: true },
  'a form was switched off': { change: (org) => inBoth(form(org), (d) => { d.formactivationstate = 0; }), says: /^form-active:contoso_project\.Project \(the form is switched off/, stays: true },
  'a form was given to everyone': { change: (org) => inBoth(form(org), (d) => { d.formxml = d.formxml.replace(/<DisplayConditions[\s\S]*?<\/DisplayConditions>/i, ''); }), says: /^form-roles:contoso_project\.Project \(the form is offered to everyone, and the App Spec offers it to 'Kitchen Planner'/ },
  'a role was taken off a form': { change: (org) => inBoth(form(org), (d) => { d.formxml = d.formxml.replace(/<Role Id="[^"]*"/i, '<Role Id="{99999999-9999-4999-8999-999999999999}"'); }), says: /^form-roles:contoso_project\.Project \(the form does not list the role 'Kitchen Planner'/ },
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
  // `meet` answers a request before the environment does, where a test sets it.
  const tap = { real: org.request, meet: async () => null };
  org.request = async (req) => (await tap.meet(req)) || tap.real(req);
  const harness = createLifecycleHarness(org, path.join(makeTempDir('setting-checks-'), 'a'));
  const { result } = await harness.build(spec);
  assert.equal(result.ok, true, result.error);
  return { org, harness, first: result, tap };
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
    const { org, harness, first } = await builtApp(spec);
    change(org);
    const report = await verifyCommand(harness, org, spec);
    assert.equal(report.ok, true, report.text);
    assert.deepEqual([report.said.length, report.open], [1, []], report.said.join('\n'));
    assert.match(report.said[0], says);
    assert.match(report.said[0], stays ? /in Power Apps\)$/ : asks ? /Where that takes another entry out, the build stops first and writes nothing until it is run with --allow-destructive, and what else it would set back waits with it\)$/ : /the next build (sets it back|switches it on)\)$/);
    assert.match(report.text, / {2}⚠ [\w-]+: .* — [^\n]*\n/);
    assert.equal(report.reads, READS, 'it costs no request');
    const { present, total } = first.verify;
    assert.deepEqual([report.payload.present, report.payload.total], [present, total], 'a warning is no check more');
    assert.ok(report.text.includes(`\n✓ verify PASS (${present}/${total} present, 1 warning)\n`), report.text.slice(-300));

    const unattended = await harness.build(spec);
    if (asks) {
      assert.match((unattended.result.errors || []).join(), /without --allow-destructive:\n.*drops navigation target\(s\): url:https:\/\/contoso\.example\/other/);
      const allowed = await harness.build(spec, { allowDestructive: true });
      assert.equal(allowed.result.ok, true, allowed.result.error);
    } else assert.equal(unattended.result.ok, true, unattended.result.error);
    assert.equal((await verifyCommand(harness, org, spec)).said.length, stays ? 1 : 0);
  });
}

// What a build never writes, and what an answer leaves open: two builds change nothing of it, and verify promises nothing about it.
//   change(org)   made after the build; meet(req)  an answer given before the environment's own, which is not among the requests counted
const ofBar = (req) => /\/appactions\?/.test(req.url) && /contextvalue/.test(decodeURIComponent(req.url));
const json = (body, statusCode = 200) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const NO_ACCESS = json({ error: { code: '0x80040220', message: 'No access.' } }, 403);
const more = (org) => `${org.origin}/api/data/v9.0/appactions?$skiptoken=p1`;
const inner = async (org, real, req, edit) => { const answer = await real(req); const body = JSON.parse(String(answer.body)); edit(body); return json(body); };
const LEFT_ALONE = {
  'settings stated for a lookup, which comes from its relationship': {
    spec: (s) => s.entities.find((e) => e.schemaName === 'contoso_task').columns.push({ schemaName: 'contoso_ProjectId', type: 'Lookup', required: true, isValidForUpdate: false }),
  },
  'a permission of a column that a solution has locked': {
    change: (org) => Object.assign(attribute(org, 'contoso_rate'), { IsValidForUpdate: true, IsCustomizable: { Value: false, CanBeChanged: false } }),
  },
  'children of a plain button, which make no button': {
    spec: (s) => Object.assign(s.commands[0], { children: [{ label: 'Ghost', library: 'contoso_project.js', function: 'Project.ghost' }] }),
  },
  'a fallback form written as 1': { change: (org) => inBoth(form(org), (d) => { d.formxml = d.formxml.replace(/FallbackForm="true"/i, 'FallbackForm="1"'); }) },
  'a command bar of more than one page': {
    meet: (org, real, req) => (ofBar(req) && !/top=1/.test(req.url) ? inner(org, real, req, (body) => { body.value.length = 1; body['@odata.nextLink'] = more(org); }) : null),
    open: ['command-button:contoso_project (not compared: the read of its settings: its answer was not one complete list)'], more: 1,
  },
  'a caller who may not read what a button calls': {
    meet: (org, real, req) => (ofBar(req) && /expand/.test(req.url) ? NO_ACCESS : null),
    open: ['command-button:contoso_project (not compared: the read of its settings: it was answered HTTP 403)'],
  },
  'a caller who may not read the settings of columns': {
    meet: (org, real, req) => (/IsCustomizable/.test(req.url) ? NO_ACCESS : null),
    open: ['column-settings:contoso_project (not compared: the read of its settings: it was answered HTTP 403)'],
  },
};
for (const [what, { spec: add = () => {}, change = () => {}, meet, open = [], more: pages = 0 }] of Object.entries(LEFT_ALONE)) {
  test(`the verify command: ${what}: no warning and no failure, after a second build too`, { timeout: 120000 }, async () => {
    const spec = appSpec();
    add(spec);
    const { org, harness, tap } = await builtApp(spec);
    const again = await harness.build(spec);
    assert.equal(again.result.ok, true, again.result.error);
    change(org);
    if (meet) tap.meet = async (req) => meet(org, tap.real, req);
    const report = await verifyCommand(harness, org, spec);
    assert.deepEqual([report.ok, report.said, report.open], [true, [], open], report.text);
    assert.equal(report.reads, READS + pages);
  });
}

// A wider answer that lacks something fails nothing by itself: the old read is sent, and that one decides.
//   wide(req)   the wider read;  empty(body)  what its answer leaves out;  gone(org)  the same thing really gone;  more  the requests the command then sends beside the old ones
const LACKS = {
  columns: { wide: (req) => /IsCustomizable/.test(req.url) && /contoso_project/.test(req.url), empty: (body) => { body.value = body.value.filter((c) => c.LogicalName !== 'contoso_rate'); }, gone: (org) => org.metadata.tables.get('contoso_project').Attributes.delete('contoso_rate'), open: /^column-settings:contoso_project /, more: 1 },
  'the command bar': { wide: (req) => ofBar(req) && /expand/.test(req.url), empty: (body) => { body.value = []; }, gone: (org) => { for (const r of rows(org, 'appactions')) org.rowsOf('appactions').delete(r.id); }, open: /^command-button:contoso_project /, more: 1 },
  'the row of a view': { wide: (req) => /savedqueries\?/.test(req.url) && /statecode/.test(req.url) && /Open(%20|\+| )Projects/.test(req.url), empty: (body) => { body.value = []; }, gone: (org) => org.rowsOf('savedqueries').delete(view(org).id), open: /^view-active:contoso_project\.Open Projects /, more: 1 },
  'the row of a form': { wide: (req) => /systemforms\?/.test(req.url) && /formactivationstate/.test(req.url) && req.url.includes(form.id), empty: (body) => { body.value = []; }, gone: (org) => org.rowsOf('systemforms').delete(form(org).id), open: /^form-active:contoso_project\.Project /, more: 0 },
  'the table with its quick create': { wide: (req) => /contoso_task'\)\?/.test(req.url) && /IsQuickCreateEnabled/.test(req.url), empty: (body) => { for (const k of Object.keys(body)) delete body[k]; }, gone: (org) => org.metadata.tables.delete('contoso_task'), open: /^quick-create:contoso_task /, more: 1 },
};
for (const [what, { wide, empty, gone, open, more: added }] of Object.entries(LACKS)) {
  test(`the verify command: ${what}: a wider answer that lacks it has the old read decide`, { timeout: 120000 }, async (t) => {
    const spec = appSpec();
    const { org, harness, tap } = await builtApp(spec);
    form.id = form(org).id;
    let met = 0;
    tap.meet = async (req) => { if (!wide(req)) return null; met += 1; return inner(org, tap.real, req, empty); };
    const report = await verifyCommand(harness, org, spec);
    assert.deepEqual([met, report.ok, report.said, report.reads], [1, true, [], READS + 1], report.text);
    assert.equal(report.open.length, 1, report.open.join('\n'));
    assert.match(report.open[0], open);
    assert.match(report.open[0], what.startsWith('the table') ? /\(not compared: the read of its settings: its answer was not the table\)$/ : /\(not compared: the read of its settings: its answer left out what is there\)$/);

    // Really gone: the old failure, in its words, its code and its exit.
    tap.meet = async () => null;
    gone(org);
    const now = await verifyCommand(harness, org, spec).catch((error) => error);
    const plain = t.mock.method(require(path.join(PLUGIN_ROOT, 'engine', 'verify', 'setting-reads.js')), 'withSettings', (reader) => ({ reader, seen: null }));
    const before = await verifyCommand(harness, org, spec).catch((error) => error);
    plain.mock.restore();
    assert.equal(before.ok, false, 'it fails');
    const failed = ({ ok, payload: { warnings, unverified, ...rest } }) => ({ ok, ...rest });
    assert.deepEqual(failed(now), failed(before));
    assert.equal(now.reads - before.reads, added, 'the old read is the one request more');
    if (added && !what.startsWith('the table')) assert.deepEqual(now.open, before.open, 'both say it is gone, so the settings of the rest are known');
  });
}

test('the verify command: a list of columns that is not whole, or has an error beside it, ends the run in the words it always had', { timeout: 120000 }, async (t) => {
  const spec = appSpec();
  const { org, harness, tap } = await builtApp(spec);
  for (const [part, words] of [[{ '@Microsoft.Dynamics.CRM.morerecords': true }, /a page that says more rows exist .* refusing to return partial results/], [{ error: { code: '0x80040216', message: 'An unexpected error occurred.' } }, /a page with an error beside its rows; refusing to return partial results/]]) {
    tap.meet = async (req) => (/Attributes\?\$select=[^&]*IsCustomAttribute/.test(decodeURIComponent(req.url)) && /contoso_project/.test(req.url) ? inner(org, tap.real, req, (body) => Object.assign(body, part)) : null);
    const now = await verifyCommand(harness, org, spec).catch((error) => error);
    // The same command with the reader it had before: the wider reads left out.
    const plain = t.mock.method(require(path.join(PLUGIN_ROOT, 'engine', 'verify', 'setting-reads.js')), 'withSettings', (reader) => ({ reader, seen: null }));
    const before = await verifyCommand(harness, org, spec).catch((error) => error);
    plain.mock.restore();
    assert.match(before.message, words);
    assert.deepEqual([now.message, now.code, now.statusCode], [before.message, before.code, before.statusCode]);
  }
});

test('the verify command: quick create stated for a table without such a form is said of the table\'s switch', { timeout: 120000 }, async () => {
  const spec = appSpec();
  spec.entities.find((e) => e.schemaName === 'contoso_tag').quickCreate = true;
  const { org, harness } = await builtApp(spec);
  org.metadata.tables.get('contoso_tag').IsQuickCreateEnabled = false;
  const { said } = await verifyCommand(harness, org, spec);
  assert.deepEqual(said, ['quick-create:contoso_tag (quick create is off for this table, and the App Spec has it on; the next build switches it on)']);
});

test('the verify command: the level of the primary column, and a button of another script file', { timeout: 120000 }, async () => {
  const spec = appSpec();
  spec.entities[0].primaryAttribute.required = true;
  spec.commands.length = 1;
  const { org, harness } = await builtApp(spec);
  assert.deepEqual((await verifyCommand(harness, org, spec)).said, []);
  attribute(org, spec.entities[0].primaryAttribute.schemaName.toLowerCase()).RequiredLevel.Value = 'None';
  escalate(org).data._onclickeventjavascriptwebresourceid_value = rows(org, 'webresourceset').find((r) => r.data.name === 'contoso_projecticon.svg').id;
  const { said } = await verifyCommand(harness, org, spec);
  assert.equal(said.length, 2, said.join('\n'));
  assert.match(said.join('\n'), /column-required:contoso_project\.\w+ \(it is not required, and the App Spec has required; the next build sets it back\)/);
  assert.match(said.join('\n'), /\(the button that calls Project\.escalate takes it from contoso_projecticon\.svg, and the App Spec from contoso_project\.js; a build does not change/);
});

// A build may have just written any of it, and a read right after its publish can still be the old one.
test('a build with --verify sends no wider read and says nothing of these', { timeout: 300000 }, async (t) => {
  const spec = appSpec();
  for (const [what, { change }] of Object.entries(CHANGES)) {
    const org = createLifecycleOrg({ origin: ENVIRONMENT });
    let done = false;
    // At the first publish after the roles of the form are written: the last thing of these the build sets.
    const answer = async (req) => {
      if (!done && /PublishXml/.test(req.url) && form(org) && /<Role /i.test(form(org).data.formxml)) { done = true; await org.request({ url: req.url, method: req.method, headers: req.headers, body: req.body && String(req.body) }); change(org); return { statusCode: 204, headers: {}, body: '' }; }
      return null;
    };
    const { settled, run, route } = await mainRun(t, spec, { argv: ['--publish', '--non-interactive', '--verify'], orgOf: org, answer, modules: { './host/verify-spec.js': host('verify-spec.js') } });
    assert.equal(done, true, what);
    assert.equal(settled.exitCode, 0, `${what}: ${run.cli.stderrText()}`);
    assert.deepEqual((run.printed.payload.verify.warnings || []).filter((line) => WARNINGS.test(line)), [], what);
    assert.deepEqual(route.wire.filter((sent) => sent.method === 'GET' && /IsCustomizable|OnClickEventJavaScriptWebResourceId\(|IsQuickCreateEnabled/.test(sent.url)).map((sent) => sent.url), [], what);
  }
});
