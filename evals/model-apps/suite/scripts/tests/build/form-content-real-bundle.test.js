'use strict'; // @test area=build layer=root kind=behaviour
// REAL BUNDLE: what verify says of what is on a form (engine/verify/form-content-checks.js) after real builds, over the vendored SDK and the fake
// environment: the verify a build ends with, and the command by itself. Each difference is made alone. features/form-content-verify.test.js has the rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createFormWrites } = require('../../../../../../plugins/model-apps/engine/features/forms/form-parts.js');

// The kitchen sink without its page, which takes the longest and has nothing on a form, and with one function on two columns of the project form.
function appSpec() {
  const { pages, ...spec } = kitchenSinkSpec();
  for (const area of spec.appShell.areas) for (const group of area.groups) group.subAreas = group.subAreas.filter((entry) => !entry.page);
  const project = spec.forms.find((form) => form.name === 'Project');
  project.events = [...project.events, ...['contoso_budget', 'contoso_hours_total'].map((attribute) => ({ event: 'onchange', attribute, library: 'contoso_project.js', function: 'Project.sum' }))];
  return spec;
}
const TYPE = { Main: 2, QuickView: 6, QuickCreate: 7 };
const formRow = (org, name, type = 'Main') => [...org.rowsOf('systemforms').values()].find((row) => row.data.name === name && row.data.type === TYPE[type]);
// Takes what `pattern` finds out of a form, in the layers given.
function takeOut(row, pattern, layers = ['data', 'published']) {
  for (const layer of layers) {
    const before = row[layer].formxml;
    row[layer].formxml = before.replace(pattern, '');
    assert.notEqual(row[layer].formxml, before, `something was taken out of ${layer}`);
  }
}
const cellWith = (text) => new RegExp(`<cell(?:(?!</cell>)[\\s\\S])*${text}[\\s\\S]*?</cell>`, 'i');
const GRID = cellWith('<TargetEntityType>');
const QUICK_VIEW = cellWith('<QuickForms>');
const ONCHANGE = (attribute) => new RegExp(`<event [^>]*attribute="${attribute}"[\\s\\S]*?</event>`, 'i');

const content = (report) => report.checks.filter((check) => check.kind === 'form-content');
const said = (report) => ({ failed: content(report).filter((c) => !c.present).map((c) => c.detail), warned: content(report).filter((c) => c.present).map((c) => c.warning), unverified: (report.unverified || []).filter((line) => line.startsWith('form-content:')) });
const NOTHING = { failed: [], warned: [], unverified: [] };
// The reads this check alone makes: one layer of one form, by its id.
const layerReads = (org, mark) => org.requests.slice(mark).filter((r) => r.method === 'GET' && /\/systemforms\([^)]*\)[^?]*\?\$select=formid,formxml$/.test(decodeURIComponent(r.path || r.url))).length;

function world(observer) {
  const org = createLifecycleOrg();
  const root = makeTempDir('form-content-');
  return { org, harness: createLifecycleHarness(org, path.join(root, 'a'), { observer }), root };
}

test('a build, the same build again, and verify by itself say nothing of a healthy app, and ask nothing for it', { timeout: 120000 }, async () => {
  const { org, harness } = world();
  const spec = appSpec();
  const mark = org.mark();
  for (let i = 0; i < 2; i += 1) {
    const { result } = await harness.build(spec);
    assert.equal(result.verify.ok, true, JSON.stringify(result.verify.missing));
    assert.equal(result.verify.warnings, undefined);
    assert.equal(result.verify.unverified, undefined);
    assert.equal(JSON.stringify(result).includes('form-writes'), false);
  }
  const report = await harness.verify(spec);
  assert.equal(report.ok, true);
  assert.deepEqual(content(report), []);
  assert.equal(layerReads(org, mark), 0);
});

test('verify by itself: each part alone, in each layer, with an automatic layout and a declared one', { timeout: 240000 }, async () => {
  const automatic = appSpec();
  const declared = appSpec();
  for (const name of ['Project', 'Task']) {
    const form = declared.forms.find((f) => f.name === name && (f.formType || 'Main') === 'Main');
    const table = declared.entities.find((e) => e.schemaName.toLowerCase() === form.entity.toLowerCase());
    form.tabs = [{ name: 'general', label: 'General', sections: [{ name: 'main', label: 'Main', columns: 1, fields: [table.primaryAttribute.schemaName, ...table.columns.slice(0, 3).map((c) => c.schemaName), ...(name === 'Task' ? ['contoso_projectid'] : ['contoso_budget'])].filter((f, i, all) => all.indexOf(f) === i) }] }];
  }
  for (const [mode, spec] of Object.entries({ automatic, declared })) {
    const { org, harness } = world();
    const { result } = await harness.build(spec);
    assert.equal(result.verify.ok, true, `${mode}: ${JSON.stringify(result.verify.missing)}`);
    for (const [what, form, pattern, names] of [
      ['a sub-grid', 'Project', GRID, /missing: the sub-grid of contoso_task/], ['a quick view', 'Task', QUICK_VIEW, /missing: the quick view on contoso_projectid/],
      ['one of two onchange handlers', 'Project', ONCHANGE('contoso_budget'), /missing: the onchange handler Project\.sum \(contoso_project\.js\) for contoso_budget/],
      ...(mode === 'automatic' ? [['a field', 'Project', cellWith('datafieldname="contoso_budget"'), null]] : []),
    ]) {
      const row = formRow(org, form);
      const kept = { data: row.data.formxml, published: row.published.formxml };
      const restore = () => { for (const layer of ['data', 'published']) row[layer].formxml = kept[layer]; };

      takeOut(row, pattern);
      let report = await harness.verify(spec);
      if (names) {
        assert.equal(report.ok, false, `${mode}, ${what}`);
        assert.equal(said(report).failed.length, 1);
        assert.match(said(report).failed[0], names);
        assert.deepEqual({ ...said(report), failed: [] }, NOTHING);
        assert.deepEqual([...new Set(report.missing.map((c) => c.kind))].filter((kind) => kind !== 'job-surface'), ['form-content'], 'one verdict');
      } else {
        assert.equal(report.ok, true);
        assert.match(said(report).warned.join(), /not on the form: the field contoso_budget/);
      }
      restore();

      takeOut(row, pattern, ['published']);
      report = await harness.verify(spec);
      assert.equal(report.ok, true, `${mode}, ${what}, only saved`);
      assert.match(said(report).warned.join(), /saved, not published yet/);
      restore();

      takeOut(row, pattern, ['data']);
      assert.deepEqual(said(await harness.verify(spec)), NOTHING, `${mode}, ${what}, only published`);
      restore();
    }
  }
});

test('a sub-grid left out for want of a view: the build ends well; verify by itself fails once there is a view, and the next build adds it', { timeout: 120000 }, async () => {
  let hidden = true;
  // The child's public views are not there yet: what a build asks for a sub-grid whose table has no view in the spec.
  const observer = { transport: (request) => async (...args) => {
    const answer = await request(...args);
    const url = decodeURIComponent(String((args[0] && args[0].url) || args[0] && args[0].path || args[0]));
    if (!hidden || !/savedqueries\?/.test(url) || !/contoso_tag/.test(url) || !/querytype eq 0/.test(url)) return answer;
    const body = JSON.stringify({ value: [] });
    return { ...answer, body: typeof answer.body === 'string' ? body : JSON.parse(body) };
  } };
  const { org, harness } = world(observer);
  const spec = appSpec();
  spec.forms.find((form) => form.name === 'Task' && (form.formType || 'Main') === 'Main').subgrids = [{ childEntity: 'contoso_tag' }];
  const first = await harness.build(spec);
  assert.ok(first.log.some((line) => /sub-grid contoso_tag on contoso_task \(no resolvable view/.test(line)), first.log.filter((l) => /sub-grid/.test(l)).join('\n'));
  assert.equal(first.result.verify.ok, true, JSON.stringify(first.result.verify.missing));
  assert.equal(first.result.verify.warnings, undefined, 'the build has said it');
  assert.match(said(await harness.verify(spec)).warned.join(), /a build would leave it out: its table has no view to show/);

  hidden = false;
  const alone = await harness.verify(spec);
  assert.equal(alone.ok, false);
  assert.match(said(alone).failed.join(), /missing: the sub-grid of contoso_tag .*an earlier build may have left it out/);
  assert.equal((await harness.build(spec)).result.verify.ok, true);
  assert.deepEqual(said(await harness.verify(spec)), NOTHING);
  assert.match(formRow(org, 'Task').published.formxml, /<TargetEntityType>contoso_tag</);
});

test('a second onchange handler an older release never added: verify by itself fails, and the next build adds it', { timeout: 120000 }, async () => {
  const { org, harness } = world();
  const spec = appSpec();
  await harness.build(spec, { verify: false });
  takeOut(formRow(org, 'Project'), ONCHANGE('contoso_hours_total'));
  const before = await harness.verify(spec);
  assert.equal(before.ok, false);
  assert.match(said(before).failed.join(), /Project\.sum \(contoso_project\.js\) for contoso_hours_total/);
  const { result } = await harness.build(spec);
  assert.equal(result.verify.ok, true, JSON.stringify(result.verify.missing));
  assert.deepEqual(said(await harness.verify(spec)), NOTHING);
});

// Changes the environment when the tables are published: after the last write of a form and before the build's own verify.
function atPublish(change) {
  let org;
  const observer = { transport: (request) => async (...args) => {
    const answer = await request(...args);
    if (/PublishXml/.test(JSON.stringify(args[0] && (args[0].url || args[0].path) || args[0]))) change(org);
    return answer;
  } };
  const made = world(observer);
  org = made.org;
  return made;
}

test('a part this build sent, and the service said was saved, that neither layer has: the build ends red', { timeout: 120000 }, async () => {
  const { harness } = atPublish((org) => { const row = formRow(org, 'Task'); if (row && row.published && [row.data, row.published].every((layer) => QUICK_VIEW.test(layer.formxml))) takeOut(row, QUICK_VIEW); });
  const { result } = await harness.build(appSpec());
  assert.equal(result.verify.ok, false);
  assert.deepEqual(result.verify.missing.map((line) => line.split(' (')[0]), ['form-content:contoso_task.Task']);
  assert.match(result.verify.missing[0], /although this build sent it: the quick view on contoso_projectid/);
});

test('a published form that stays old, or comes late: the build ends well', { timeout: 120000 }, async () => {
  for (const [answersOld, warns] of [[2, false], [Infinity, true]]) {
    let old = 0;
    let row;
    let serve = false;
    const observer = { transport: (request) => async (...args) => {
      const answer = await request(...args);
      const url = decodeURIComponent(String((args[0] && (args[0].url || args[0].path)) || args[0]));
      if (/PublishXml/.test(url)) serve = true;
      if (!serve || /RetrieveUnpublished/.test(url) || !/formxml/.test(url) || !row() || !url.includes(row().id) || old >= answersOld) return answer;
      old += 1;
      const text = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body);
      const body = JSON.parse(text);
      for (const one of body.value || [body]) if (one.formxml) one.formxml = one.formxml.replace(QUICK_VIEW, '');
      return { ...answer, body: typeof answer.body === 'string' ? JSON.stringify(body) : body };
    } };
    const { org, harness } = world(observer);
    row = () => formRow(org, 'Task');
    const { result } = await harness.build(appSpec());
    assert.ok(old > 0, 'an old answer was given');
    assert.equal(result.verify.ok, true, JSON.stringify(result.verify.missing));
    assert.equal(Boolean(result.verify.warnings), warns, JSON.stringify(result.verify.warnings));
    if (warns) assert.match(result.verify.warnings.join(), /form-content:contoso_task\.Task \(saved, not published yet: the quick view/);
  }
});

test('a build that did not send the form judges nothing on it: pages alone, or a form that was only made the default', { timeout: 120000 }, async () => {
  const { org, harness } = world();
  const spec = appSpec();
  await harness.build(spec, { verify: false });
  takeOut(formRow(org, 'Project'), GRID);
  const report = await harness.verify(spec, { options: { insideBuild: true, phases: ['pages'], formWrites: createFormWrites() } });
  assert.equal(report.ok, true, JSON.stringify(report.missing));
  assert.deepEqual(said(report), NOTHING);
});

test('a declared form has a check of its own: this one says nothing of it', { timeout: 120000 }, async () => {
  const { org, harness } = world();
  const spec = appSpec();
  await harness.build(spec, { verify: false });
  takeOut(formRow(org, 'Project'), GRID);
  assert.equal(said(await harness.verify(spec)).failed.length, 1);
  Object.assign(spec.forms.find((form) => form.name === 'Project'), { reconcile: 'declared' });
  assert.deepEqual(said(await harness.verify(spec)), NOTHING);
});

test('two pinned main forms of one name, and one the spec does not list: each is judged by its own row', { timeout: 120000 }, async () => {
  const { org, harness } = world();
  const spec = appSpec();
  const project = spec.forms.find((form) => form.name === 'Project');
  spec.forms.push({ ...project, name: 'Second', isDefault: false, securityRoles: undefined });
  await harness.build(spec, { verify: false });
  const [one, two] = [formRow(org, 'Project'), formRow(org, 'Second')];
  for (const layer of ['data', 'published']) two[layer].name = 'Project';
  project.formId = one.id;
  Object.assign(spec.forms[spec.forms.length - 1], { name: 'Project', formId: two.id });
  const sibling = structuredClone(two);
  sibling.id = sibling.data.formid = sibling.published.formid = '99999999-9999-4999-8999-999999999999';
  org.rowsOf('systemforms').set(sibling.id, sibling);
  const healthy = await harness.verify(spec);
  assert.deepEqual(said(healthy), NOTHING);
  takeOut(two, GRID);
  const report = await harness.verify(spec);
  assert.equal(said(report).failed.length, 1);
  assert.equal(layerReads(org, 0) , 2, 'both layers of the one form');
  assert.ok(org.requests.some((r) => decodeURIComponent(r.path || r.url).includes(`systemforms(${two.id})`)));
});
