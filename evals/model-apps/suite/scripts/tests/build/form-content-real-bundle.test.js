'use strict'; // @test area=build layer=root kind=behaviour
// REAL BUNDLE: what verify says of what is on a form (engine/verify/form-content-checks.js) after real builds, over the vendored SDK and the fake
// environment: the verify a build ends with, and the command by itself. Each difference is made alone. features/form-content-verify.test.js has the rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { mainRun, ENVIRONMENT } = require('../helpers/engine-entry-route.js');
const verifySpecModule = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { BUILD_STEPS } = require('../../../../../../plugins/model-apps/engine/build/writer/steps.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { requestClientOf } = require('../../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');
const { readFormParts } = require('../../../../../../plugins/model-apps/engine/features/forms/form-parts.js');
const formWrites = require('../../../../../../plugins/model-apps/engine/features/forms/form-writes.js');
const { createFormWrites } = formWrites;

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
    let mark = org.mark();
    const asked = () => { const n = org.requests.length - mark; mark = org.mark(); return n; };
    await harness.verify(spec);
    const healthy = asked();
    for (const [what, form, pattern, warns] of [
      ['a sub-grid', 'Project', GRID, /^not on the form: the sub-grid of contoso_task \u2014 a full build adds it$/], ['a quick view', 'Task', QUICK_VIEW, /^not on the form: the quick view on contoso_projectid \u2014 a full build adds it$/],
      ['one of two onchange handlers', 'Project', ONCHANGE('contoso_budget'), /not on the form, so it does not run: the onchange handler Project\.sum \(contoso_project\.js\) for contoso_budget \u2014 a full build adds it/],
      ...(mode === 'automatic' ? [['a field', 'Project', cellWith('datafieldname="contoso_budget"'), /not on the form: the field contoso_budget/]] : []),
    ]) {
      const row = formRow(org, form);
      const kept = { data: row.data.formxml, published: row.published.formxml };
      const restore = () => { for (const layer of ['data', 'published']) row[layer].formxml = kept[layer]; };

      takeOut(row, pattern);
      mark = org.mark();
      let report = await harness.verify(spec);
      assert.equal(asked() - healthy, pattern === GRID ? 3 : 2, `${mode}, ${what}: both layers once more, and the view a build would give a sub-grid`);
      assert.deepEqual([report.ok, report.missing], [true, []], `${mode}, ${what}`);
      assert.match(said(report).warned.join('|'), warns);
      assert.deepEqual({ ...said(report), warned: [] }, NOTHING);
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

test('a sub-grid left out for want of a view: the build ends well; verify by itself warns and passes, and once there is a view the next build adds it', { timeout: 120000 }, async () => {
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
  assert.deepEqual([alone.ok, alone.missing], [true, []]);
  assert.match(said(alone).warned.join('|'), /^not on the form: the sub-grid of contoso_tag \u2014 a full build adds it$/);
  assert.equal((await harness.build(spec)).result.verify.ok, true);
  assert.deepEqual(said(await harness.verify(spec)), NOTHING);
  assert.match(formRow(org, 'Task').published.formxml, /<TargetEntityType>contoso_tag</);
});

test('what 2.32.0 failed for keeps failing: a sub-grid with a stated place that is not on the form', { timeout: 120000 }, async () => {
  const { org, harness } = world();
  const spec = appSpec();
  const project = spec.forms.find((form) => form.name === 'Project');
  project.tabs = [{ name: 'general', label: 'General', sections: [{ name: 'main', label: 'Main', columns: 1, fields: ['contoso_name', 'contoso_budget'] }] }];
  project.subgrids = project.subgrids.map((grid) => ({ ...grid, after: 'main' }));
  await harness.build(spec, { verify: false });
  assert.equal((await harness.verify(spec)).ok, true);
  takeOut(formRow(org, 'Project'), GRID);
  const report = await harness.verify(spec);
  assert.deepEqual([report.ok, report.missing.map(({ kind, name, detail }) => [kind, name, detail])], [false, [['form-subgrid', 'contoso_project.Project: sub-grid contoso_task', 'the grid for relationship contoso_project_contoso_task is not on the deployed form']]]);
  assert.match(said(report).warned.join('|'), /^not on the form: the sub-grid of contoso_task \u2014 a full build adds it$/, 'and what cures it');
  await harness.build(spec, { verify: false });
  assert.deepEqual([(await harness.verify(spec)).ok, said(await harness.verify(spec))], [true, NOTHING]);
});

test('a second onchange handler an older release never added: verify by itself warns and passes, and the next build adds it', { timeout: 120000 }, async () => {
  const { org, harness } = world();
  const spec = appSpec();
  await harness.build(spec, { verify: false });
  let mark = org.mark();
  const asked = () => { const n = org.requests.length - mark; mark = org.mark(); return n; };
  assert.deepEqual(said(await harness.verify(spec)), NOTHING);
  const healthy = asked();
  const row = formRow(org, 'Project');
  const kept = row.published.formxml;
  row.published.formxml = kept.replace(ONCHANGE('contoso_hours_total'), (found) => found.replace('enabled="true"', 'enabled="false"'));
  const off = await harness.verify(spec);
  assert.deepEqual([off.ok, asked() - healthy], [true, 0]);
  assert.match(said(off).warned.join('|'), /^on the form and switched off, so it does not run: the onchange handler Project\.sum \(contoso_project\.js\) for contoso_hours_total \u2014 a build does not switch it on[^|]*$/);
  row.published.formxml = kept;

  takeOut(row, ONCHANGE('contoso_hours_total'));
  const before = await harness.verify(spec);
  assert.deepEqual([before.ok, before.missing, asked() - healthy], [true, [], 2], 'both layers of that one form are read again');
  assert.match(said(before).warned.join('|'), /^not on the form, so it does not run: the onchange handler Project\.sum \(contoso_project\.js\) for contoso_hours_total \u2014 a full build adds it$/);
  assert.equal(content(before)[0].name, 'contoso_project.Project');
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

// The build command from its own entry, over an in-memory socket (helpers/engine-entry-route.js): it opens the sessions of each attempt in that attempt's lease,
// so this is what shows that the check is there for a maker. Every other build of this file is handed its sessions (helpers/lifecycle-harness.js).
const HANDLERS = /<events>[\s\S]*?<\/events>/i;
async function commandBuild(t, { argv = ['--verify'], when = () => false, serve = async () => null, spec = appSpec(), of = 'Project', part = HANDLERS } = {}) {
  const orgOf = createLifecycleOrg({ origin: ENVIRONMENT });
  let taken = 0;
  const answer = async (req, text) => {
    const row = formRow(orgOf, of);
    if (/PublishXml/.test(req.url) && row && row.published && [row.data, row.published].every((layer) => part.test(layer.formxml)) && when(row)) { takeOut(row, part); taken += 1; }
    return serve(orgOf, req, text);
  };
  const { settled, run } = await mainRun(t, spec, { argv: ['--publish', '--non-interactive', ...argv], orgOf, answer, modules: { './host/verify-spec.js': verifySpecModule } });
  return { exit: settled.exitCode, verify: run.printed.payload.verify, text: run.cli.stderrText(), taken };
}
test('the build command: a handler it saved and that is gone from both layers fails the build; one gone before its last write of the form is a warning', { timeout: 180000 }, async (t) => {
  const healthy = await commandBuild(t);
  assert.deepEqual([healthy.exit, healthy.verify.ok, healthy.verify.warnings, healthy.verify.unverified], [0, true, undefined, undefined], healthy.text);

  // The roles are the last thing the build writes on that form.
  const last = (row) => /<Role /i.test(row.data.formxml);
  const gone = await commandBuild(t, { when: last });
  assert.ok(gone.taken > 0);
  assert.deepEqual([gone.exit, gone.verify.ok, gone.verify.missing.length], [1, false, 1], gone.text);
  assert.match(gone.verify.missing[0], /^form-content:contoso_project\.Project \(missing although this build sent it: the onload handler Project\.onLoad/);
  assert.match(gone.text, /✗ form-content: contoso_project\.Project/);

  const earlier = await commandBuild(t, { when: (row) => !last(row) });
  assert.ok(earlier.taken > 0);
  assert.deepEqual([earlier.exit, earlier.verify.ok, earlier.verify.warnings.length], [0, true, 3], earlier.text); // one for each of the three handlers
  assert.match(earlier.verify.warnings[0], /the onload handler Project\.onLoad .* was sent and is not on the form: when this build wrote the form again later/);
});

// The layers answered from before the build's write, for the first reads of each after its last publish: { saved, published } of them.
function servedOld(layers) {
  const reads = { saved: 0, published: 0 };
  const serve = async (orgOf, req, text) => {
    const row = formRow(orgOf, 'Project');
    const url = decodeURIComponent(req.url);
    if (req.method !== 'GET' || !row || !row.published || !/<Role /i.test(row.published.formxml) || !url.includes(row.id) || !/\$select=[^&]*formxml/.test(url)) return null;
    const layer = /RetrieveUnpublished/.test(url) ? 'saved' : 'published';
    reads[layer] += 1;
    if (reads[layer] > layers[layer]) return null;
    const res = await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
    const body = String(res.body).replace(/<events>.*?<\/events>/gi, '');
    return { statusCode: res.statusCode, headers: res.headers || {}, body };
  };
  return { reads, serve };
}
test('the build command: a handler that is in both layers never fails the build, however late a layer shows it', { timeout: 180000 }, async (t) => {
  const late = servedOld({ saved: 2, published: 3 });
  const shown = await commandBuild(t, { serve: late.serve });
  assert.deepEqual([shown.exit, shown.verify.ok, shown.verify.warnings, shown.verify.unverified], [0, true, undefined, undefined], shown.text);
  assert.deepEqual(late.reads, { saved: 3, published: 4 });

  const never = servedOld({ saved: Infinity, published: 1 });
  const open = await commandBuild(t, { serve: never.serve });
  assert.deepEqual([open.exit, open.verify.ok, open.verify.warnings, open.verify.unverified.length], [0, true, undefined, 1], open.text);
  assert.match(open.verify.unverified[0], /not compared: the onload handler Project\.onLoad .*the form was not the same each time it was read/);
});

test('the build command: a last write of the order that is throttled by something else than the service protection limits may have run, so a part gone after it warns', { timeout: 180000 }, async (t) => {
  for (const [code, exit] of [['0x80040216', 0], ['0x80072322', 1]]) {
    let refusals = 0;
    const serve = async (orgOf, req, text) => {
      const row = formRow(orgOf, 'Task');
      if (!row || req.method !== 'PATCH' || !req.url.includes(row.id) || Object.keys(JSON.parse(text)).join() !== 'formxml') return null;
      refusals += 1;
      return { statusCode: 429, headers: {}, body: JSON.stringify({ error: { code, message: 'Too many requests.' } }) };
    };
    const spec = appSpec();
    Object.assign(spec.forms.find((form) => form.name === 'Task' && (form.formType || 'Main') === 'Main'), { subgrids: [{ childEntity: 'contoso_tag' }], quickViews: undefined, events: undefined });
    const out = await commandBuild(t, { spec, serve, when: () => refusals > 0, of: 'Task', part: GRID });
    assert.ok(refusals > 0 && out.taken > 0, 'the order was refused, and the sub-grid taken out');
    const said = [...out.verify.missing, ...(out.verify.warnings || [])].filter((line) => line.startsWith('form-content:')).join();
    assert.match(said, exit ? /contoso_task\.Task \(missing although this build sent it: the sub-grid of contoso_tag/ : /the sub-grid of contoso_tag was sent .* got no clear answer and may have replaced it/, code);
    assert.equal(out.verify.missing.some((line) => line.startsWith('form-content:')), Boolean(exit), code);
  }
});

test('the build command keeps a list for an attempt that a verify follows, and none without it', { timeout: 120000 }, async (t) => {
  assert.deepEqual(await keptBy(() => commandBuild(t, { argv: [] })), []);
  const kept = await keptBy(() => commandBuild(t));
  assert.equal(kept.length, 1);
  assert.deepEqual(appSpec().forms.map((form, i) => Boolean(kept[0].of(i))), appSpec().forms.map(() => true), 'each form it made');
});

test('an attempt that ends takes its own list off the sessions, not the one of another attempt', () => {
  const SLOT = Symbol.for('power-platform-skills.model-apps.refused-writes');
  const step = BUILD_STEPS.find(({ run }) => run.name === 'freshTableReadsStep');
  const session = { [SLOT]: { retry: null, formWrites: null } };
  const start = (formWrites) => { const attempt = {}; step.run({ apply: true, opts: { formWrites }, sdk: session, provision: session, ports: {} }, attempt); return attempt; };
  const [one, two] = [createFormWrites(), createFormWrites()];
  const first = start(one);
  assert.equal(session[SLOT].formWrites, one);
  const second = start(two);
  first.endRefusals();
  assert.equal(session[SLOT].formWrites, two);
  second.endRefusals();
  assert.equal(session[SLOT].formWrites, null);
});

test('a write the service refuses after an earlier send of it was left in doubt may have replaced the form; one it only refused did not', { timeout: 120000 }, async () => {
  for (const [first, code, uncertain] of [[503, '0x80072322', true], [429, '0x80072322', false], [429, '0x80040216', true]]) {
    let row = null;
    let sends = 0;
    const observer = { transport: (request) => async (...args) => {
      const { url, path: at, method } = args[0] || {};
      if (!row || method !== 'PATCH' || !String(url || at).includes(row.id)) return request(...args);
      sends += 1;
      if (sends === 1 && first === 503) await request(...args);
      return { statusCode: sends === 1 ? first : 429, headers: {}, body: JSON.stringify({ error: { code, message: 'Number of requests exceeded the limit.' } }) };
    } };
    const { org, harness, root } = world(observer);
    await harness.build(appSpec(), { verify: false });
    row = formRow(org, 'Project');
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(path.join(root, 'b')), instanceUrl: org.origin, httpClient: harness.client });
    const kept = createFormWrites();
    kept.bind(0, {}, row.id);
    kept.heard('patch', [`/systemforms(${row.id})`, { formxml: row.data.formxml }])({ status: 204 });
    sdk[Symbol.for('power-platform-skills.model-apps.refused-writes')].formWrites = kept;
    const { status } = await requestClientOf(sdk).patch(`/systemforms(${row.id})`, { formxml: row.data.formxml });
    assert.equal(status, 429);
    assert.ok(sends > 1, 'the client sent it again');
    assert.equal(kept.of(0).uncertain, uncertain, `first answered ${first}, then 429 ${code}`);
  }
});

// What `run` keeps of its form writes: a build makes one list for each of its attempts that a verify follows.
async function keptBy(run) {
  const kept = [];
  formWrites.createFormWrites = () => { kept.push(createFormWrites()); return kept[kept.length - 1]; };
  try { await run(); } finally { formWrites.createFormWrites = createFormWrites; }
  return kept;
}
// The form writes that left, each as { method, id, formxml }, from the fake's own record of what it was sent.
function formXmlSent(org, mark) {
  const out = [];
  for (const { method, path: at, url, body } of org.requests.slice(mark)) {
    const where = /\/systemforms(?:\(([0-9a-f-]{36})\))?(?:\?|$)/i.exec(decodeURIComponent(at || url));
    if (method === 'GET' || !where || !body) continue;
    const { formid, formxml } = typeof body === 'string' ? JSON.parse(body) : body;
    if (formxml) out.push({ method, id: String(where[1] || formid).toLowerCase(), formxml });
  }
  return out;
}
test('what a build notes of a form is what the last request that carried its FormXML held: created, pushed again, its order and its roles', { timeout: 120000 }, async () => {
  const { org, harness } = world();
  const spec = appSpec();
  for (const [build, written] of [['the first', ['Project', 'Task Quick Create', 'Project Card', 'Task']], ['the same again', ['Project']]]) {
    const mark = org.mark();
    const [kept] = await keptBy(() => harness.build(spec));
    const sent = formXmlSent(org, mark);
    const noted = spec.forms.map((form, i) => [form.name, kept.of(i)]).filter(([, writes]) => writes);
    assert.deepEqual(noted.map(([name]) => name).sort(), [...written].sort(), build);
    for (const [name, writes] of noted) {
      const own = sent.filter(({ id }) => id === writes.id);
      assert.deepEqual([...writes.keys].sort(), [...readFormParts(own[own.length - 1].formxml).keys].sort(), `${build}: ${name}`);
      assert.deepEqual([writes.uncertain, writes.unreadable], [false, undefined], name);
    }
    if (build === 'the first') assert.deepEqual([...new Set(sent.map(({ method }) => method))].sort(), ['PATCH', 'POST'], 'forms were made and written again');
  }
});

test('noting a write changes neither what is sent nor how it is answered, whether it can be read, is refused or is lost', { timeout: 120000 }, async () => {
  const { org, harness, root } = world();
  await harness.build(appSpec(), { verify: false });
  const row = formRow(org, 'Project');
  let lose = false;
  const httpClient = Object.create(harness.client, { patch: { value: (...args) => (lose ? Promise.reject(new Error('reset')) : harness.client.patch(...args)) } });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(path.join(root, 'b')), instanceUrl: org.origin, httpClient });
  const slot = sdk[Symbol.for('power-platform-skills.model-apps.refused-writes')];
  const formxml = row.data.formxml.replace('</form>', '<!-- again --></form>');
  const outcomes = [];
  for (const kept of [null, createFormWrites()]) {
    slot.formWrites = kept;
    if (kept) kept.bind(0, {}, row.id);
    for (const body of [{ formxml }, { formxml: '<form' }, { isdefault: true }]) for (lose of [false, true]) {
      const mark = org.mark();
      const answer = await requestClientOf(sdk).patch(`/systemforms(${row.id})`, body).then(({ status }) => status, ({ code, message }) => `${code}: ${message}`);
      outcomes.push([Boolean(kept), JSON.stringify(org.requests.slice(mark).map(({ method, body: sent }) => [method, sent])), answer]);
      if (kept && body.formxml === formxml) assert.deepEqual([kept.of(0).uncertain, kept.of(0).keys.size > 0], [lose, true]);
    }
  }
  const of = (noted) => outcomes.filter(([kept]) => kept === noted).map(([, ...rest]) => rest);
  assert.equal(of(true).length, 6);
  assert.deepEqual(of(true), of(false));
});

test('with no verify to follow, a build notes nothing of what it sends', { timeout: 120000 }, async () => {
  const { org, harness } = world();
  const spec = appSpec();
  assert.deepEqual(await keptBy(() => harness.build(spec, { verify: false })), []);
  assert.ok(formXmlSent(org, 0).length);
});

test('the order of the forms, saved with its answer lost: a part that is gone after that warns, and the build ends well', { timeout: 120000 }, async () => {
  let org;
  let lost = 0;
  const observer = { transport: (request) => async (...args) => {
    const answer = await request(...args);
    const { url, path: at, method, body } = args[0] || {};
    const row = org && formRow(org, 'Task');
    if (/PublishXml/.test(String(url || at)) && row && row.published && [row.data, row.published].every((layer) => GRID.test(layer.formxml))) takeOut(row, GRID);
    if (!row || method !== 'PATCH' || !String(url || at).includes(row.id) || Object.keys(JSON.parse(body)).join() !== 'formxml') return answer;
    lost += 1;
    return { ...answer, status: 500, statusCode: 500, body: JSON.stringify({ error: { code: '0x80040216', message: 'An unexpected error occurred.' } }) };
  } };
  const made = world(observer);
  org = made.org;
  const spec = appSpec();
  const task = spec.forms.find((form) => form.name === 'Task' && (form.formType || 'Main') === 'Main');
  Object.assign(task, { subgrids: [{ childEntity: 'contoso_tag' }], quickViews: undefined, events: undefined });
  const { result } = await made.harness.build(spec);
  assert.ok(lost > 0, 'the order was written');
  assert.match((result.verify.warnings || []).join(), /form-content:contoso_task\.Task \(the sub-grid of contoso_tag was sent .* got no clear answer and may have replaced it/);
  assert.deepEqual(result.verify.missing.filter((line) => line.startsWith('form-content')), []);
});

test('a library the App Spec writes in another case is the one on the form: a rebuild adds no second handler, and verify says nothing', { timeout: 120000 }, async () => {
  const { org, harness } = world();
  const spec = appSpec();
  await harness.build(spec, { verify: false });
  const row = formRow(org, 'Project');
  const count = () => row.data.formxml.match(/<Handler /g).length;
  const before = count();
  for (const layer of ['data', 'published']) row[layer].formxml = row[layer].formxml.replace(/libraryName="contoso_project\.js"/g, 'libraryName="Contoso_Project.js"');
  assert.deepEqual(said(await harness.verify(spec)), NOTHING);
  const { result } = await harness.build(spec);
  assert.equal(result.verify.warnings, undefined);
  assert.equal(count(), before);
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

test('a list answer that is another form\'s row is not compared, and no layer is read for it', { timeout: 120000 }, async () => {
  let row = null;
  const observer = { transport: (request) => async (...args) => {
    const answer = await request(...args);
    const url = decodeURIComponent(String((args[0] && (args[0].url || args[0].path)) || args[0]));
    if (!row || !url.includes(`formid eq ${row.id}`) || !/formxml/.test(url)) return answer;
    const body = JSON.parse(answer.body);
    assert.equal(body.value.length, 1);
    Object.assign(body.value[0], { formid: '99999999-9999-4999-8999-999999999999', formxml: body.value[0].formxml.replace(GRID, '') });
    return { ...answer, body: JSON.stringify(body) };
  } };
  const { org, harness } = world(observer);
  const spec = appSpec();
  await harness.build(spec, { verify: false });
  row = formRow(org, 'Project');
  const mark = org.mark();
  const report = await harness.verify(spec);
  assert.deepEqual(said(report), { ...NOTHING, unverified: ['form-content:contoso_project.Project (what is on it was not compared: the answer is not this form)'] });
  assert.equal(layerReads(org, mark), 0);
});

test('a declared form has a check of its own: this one says nothing of it', { timeout: 120000 }, async () => {
  const { org, harness } = world();
  const spec = appSpec();
  await harness.build(spec, { verify: false });
  takeOut(formRow(org, 'Project'), GRID);
  assert.equal(said(await harness.verify(spec)).warned.length, 1);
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
  assert.equal(said(report).warned.length, 1);
  assert.equal(layerReads(org, 0) , 2, 'both layers of the one form');
  assert.ok(org.requests.some((r) => decodeURIComponent(r.path || r.url).includes(`systemforms(${two.id})`)));
});
