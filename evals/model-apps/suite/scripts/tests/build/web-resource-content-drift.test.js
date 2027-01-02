'use strict'; // @test area=build layer=root kind=behaviour
// A rebuild compares the deployed (published) content of a spec web resource that exists, byte for byte, with what the spec would write. Where they
// differ, one that a build of this app made, from this workspace (engine/state/written-web-resources.js), and that nobody changed or saved since, is
// given the spec's content by its id. Any other is left as it is, with a warning that says why and how to go on: until 2.32.0 every one was, and the
// advice was to delete it, which Dataverse refuses while a form uses it. Verify (the build's --verify and verify-model-app.js) checks that each
// declared web resource exists and, unless it is `external` (a shared resource the build reuses as it finds it), holds the spec's content.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { readerFor } = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { createFakeBuildOrg } = require('../helpers/fake-app-build-org.js');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const tempDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wr-content-')); dirs.push(d); return d; };
const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');

const SCRIPT = 'contoso_/scripts/form.js';
const ICON = 'contoso_/icons/item.svg';
const OLD_CODE = 'var Form = { onLoad: function () {} };';
const NEW_CODE = 'var Form = { onLoad: function () { console.log("v2"); } };';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M1 1h14v14H1z"/></svg>';
const spec = (webResources) => ({
  solution: { uniqueName: 'ContosoReview', displayName: 'Contoso Review', publisherPrefix: 'contoso' },
  app: { name: 'Publish Review', uniqueName: 'contoso_publishreview' },
  entities: [{ schemaName: 'contoso_item', displayName: 'Item', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  webResources,
});

// The real bundle over the stateful fake of helpers/fake-app-build-org.js: a web resource has a saved and a published layer, and a plain read
// of it answers the published one. Only the web-resources phase runs.
function scenario(entities = {}) {
  const org = createFakeBuildOrg({ entities, emptyContentAsNull: true, savedContentRead: true });
  // What uses a web resource: a form, whose library it is. An approval to take it over names this.
  org.intercept((c) => c.path.startsWith('/RetrieveDependentComponents('), () => ({ status: 200, headers: {}, body: { value: [{ dependentcomponenttype: 60, dependentcomponentobjectid: '33333333-0000-4000-8000-000000000001' }] } }));
  const dir = tempDir();
  async function build(built, more = {}) {
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: org.origin, httpClient: org.httpClient });
    await sdk.initWorkspace();
    const mark = org.calls.length;
    const warnings = [];
    const events = [];
    const outcome = await runSdkBuild(built, { sdk, apply: true, publish: true, phases: ['web-resources'], workspaceDir: dir, appDir: dir, env: org.origin, warn: (w) => { warnings.push(String(w)); org.calls.push({ method: 'WARN', path: String(w) }); }, emit: (e) => events.push(e), ...more });
    const calls = org.calls.slice(mark);
    return { outcome, warnings, calls, writes: calls.filter((c) => !['GET', 'WARN'].includes(c.method)), skips: events.filter((e) => e.status === 'skip').map((e) => e.label) };
  }
  const row = (name) => [...org.resources.values()].find((r) => r.name === name);
  // What somebody does to the web resource in Power Apps: saves another content, and publishes it unless `saved` alone.
  const edit = (name, content, { saved = false } = {}) => {
    const at = row(name);
    at.content = base64(content);
    at.version = org.resources.version = (org.resources.version || 9000) + 1;
    if (!saved) Object.assign(at, { publishedContent: at.content, publishedVersion: at.version });
  };
  const verify = async (built) => verifySpec({ webResources: built.webResources }, { ...reader({}), webResource: async (name) => { const at = row(name); return at ? { id: at.webresourceid, content: at.publishedContent === '' ? null : at.publishedContent } : null; } }, { appDir: dir });
  return { org, dir, build, row, edit, verify };
}

const KEPT = (name) => `web resource ${name} (exists — reuse; its deployed content differs from the App Spec's and is left as it is)`;
const REPLACE = (name) => `To replace it with the App Spec's, add "reconcile": "declared" to this web resource in the App Spec (with "minimumPluginVersion": "2.21.0" or later), build again with --authorize adopt:webresource:${name}, and take "reconcile" out again afterwards`;
const LEFT = (name, why, how) => `web resource ${name}: its deployed content differs from the App Spec's and is left as it is: ${why}. ${how}.`;
const script = (content, more = {}) => spec([{ name: SCRIPT, type: 'js', content, ...more }]);
const asked = (calls) => calls.filter((c) => c.method !== 'WARN').map((c) => `${c.method} ${c.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>').split('?')[0]}`);
const inSpec = (built) => ({ ...built, minimumPluginVersion: '2.21.0', webResources: built.webResources.map((w) => ({ ...w, reconcile: 'declared' })) });
const approved = { authorizedWebResourceAdoption: new Set([SCRIPT]) };

// --- the build ------------------------------------------------------------------------------------------------------------------------------------------

test('a rebuild after an edit of the App Spec updates the web resource this app\'s build made, in the same row, and verify passes', async () => {
  const s = scenario();
  await s.build(script(OLD_CODE));
  const id = s.row(SCRIPT).webresourceid;
  const unchanged = asked((await s.build(script(OLD_CODE))).calls);
  for (const code of [NEW_CODE, `${NEW_CODE} // v3`]) {
    const edited = await s.build(script(code));
    assert.ok(edited.outcome.ok);
    assert.deepEqual([edited.warnings, edited.skips], [[], []]);
    assert.equal(s.row(SCRIPT).publishedContent, base64(code), 'it is live');
    assert.equal(edited.outcome.created.webResources[SCRIPT], id, 'the same row');
    assert.equal((await s.verify(script(code))).ok, true);
    // What an edit costs over an unchanged rebuild: three reads before the write, the write, its publish and the read of what was published.
    assert.deepEqual(asked(edited.calls), [...unchanged, 'GET /webresourceset(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()', 'GET /webresourceset(<id>)', 'GET /webresourceset(<id>)',
      'PATCH /webresourceset(<id>)', 'POST /PublishXml', 'GET /webresourceset(<id>)']);
    const again = await s.build(script(code));
    assert.deepEqual([asked(again.calls), again.writes, again.warnings], [unchanged, [], []], 'an unchanged rebuild sends what it always sent');
  }
});

test('one that somebody else changed is left as it is and named; both ways on end with a verify that passes, and a later edit is applied', async () => {
  const s = scenario();
  await s.build(script(OLD_CODE));
  s.edit(SCRIPT, 'theirs();');
  const kept = await s.build(script(NEW_CODE));
  assert.ok(kept.outcome.ok);
  assert.deepEqual([kept.writes, kept.skips], [[], [KEPT(SCRIPT)]]);
  assert.deepEqual(kept.warnings, [LEFT(SCRIPT, 'somebody changed it since a build of this app last wrote it', `To keep what is there, put it into the App Spec. ${REPLACE(SCRIPT)}`)]);
  assert.equal(s.row(SCRIPT).publishedContent, base64('theirs();'));
  assert.equal((await s.verify(script(NEW_CODE))).ok, false);
  // Their change goes into the App Spec, and then an edit of it is the maker's own again.
  await s.build(script('theirs();'));
  assert.equal((await s.verify(script('theirs();'))).ok, true);
  await s.build(script('theirs(); mine();'));
  assert.equal((await s.verify(script('theirs(); mine();'))).ok, true);
  // Or the App Spec's replaces it, with the approval the warning names; afterwards the web resource need not stay declared.
  s.edit(SCRIPT, 'theirs again();');
  await s.build(inSpec(script(NEW_CODE)), approved);
  assert.equal((await s.verify(script(NEW_CODE))).ok, true);
  const later = await s.build(script(OLD_CODE));
  assert.deepEqual([later.warnings, (await s.verify(script(OLD_CODE))).ok], [[], true]);
});

test('a change somebody saved and did not publish is not written over', async () => {
  const s = scenario();
  await s.build(script(OLD_CODE));
  s.edit(SCRIPT, 'draft();', { saved: true });
  const kept = await s.build(script(NEW_CODE));
  assert.deepEqual(kept.writes, []);
  assert.deepEqual(kept.warnings, [LEFT(SCRIPT, 'it holds a saved change that is not published', 'Publish that change in Power Apps and build again')]);
  assert.equal(s.row(SCRIPT).content, base64('draft();'));
  assert.equal(s.row(SCRIPT).publishedContent, base64(OLD_CODE), 'and it is not published');
});

// A script a form of the build loads: publishing the form's table publishes what somebody saved in the script, whoever did, as it did before this. The build says so
// before it does, and does not say that the script stays as it is.
test('a change somebody saved in a script a form loads is not written over, and the build says before it publishes the table that it goes live with it', async () => {
  const s = scenario({ contoso_item: { schemaName: 'contoso_item', primaryIdAttribute: 'contoso_itemid', primaryNameAttribute: 'contoso_name', attributes: ['contoso_name'] } });
  const withForm = (content) => ({ ...script(content), forms: [{ entity: 'contoso_item', type: 'main', name: 'Item', fields: ['contoso_name'], events: [{ event: 'onload', library: SCRIPT, function: 'Form.onLoad' }] }] });
  const full = (content, more) => s.build(withForm(content), { phases: ['web-resources', 'forms', 'publish'], ...more });
  const LIVE = 'goes live when the build publishes table contoso_item, whose form loads it';
  const KEEP = `To keep it, put it into the App Spec. ${REPLACE(SCRIPT)}`;
  await full(OLD_CODE);
  for (const [more, warning] of [
    [{}, `web resource ${SCRIPT}: its deployed content differs from the App Spec's and this build does not replace it: somebody saved a change in it and did not publish it. That change ${LIVE}. ${KEEP}.`],
    [{ publish: false }, `web resource ${SCRIPT}: its deployed content differs from the App Spec's and this build does not replace it: a build without --publish does not write it. A change that somebody saved in it and did not publish ${LIVE}. Build again with --publish. If such a change went live, that build leaves it there too, and says how to keep or replace it.`],
  ]) {
    s.edit(SCRIPT, 'draft();', { saved: true });
    const kept = await full(NEW_CODE, more);
    assert.deepEqual(kept.warnings, [warning]);
    assert.ok(kept.skips.includes(`web resource ${SCRIPT} (exists — reuse; its deployed content differs from the App Spec's and this build does not replace it)`));
    const published = kept.calls.findIndex((c) => c.path === '/PublishXml' && /<entity>contoso_item</.test(c.body.ParameterXml));
    const said = kept.calls.findIndex((c) => c.method === 'WARN');
    assert.ok(said >= 0 && said < published, `said at ${said}, published at ${published}`);
    assert.equal(s.row(SCRIPT).publishedContent, base64('draft();'), 'it is live now, as it was said');
    s.edit(SCRIPT, OLD_CODE);
  }
  // Followed as it is said: the build with --publish leaves what went live, and says how to keep or replace it.
  s.edit(SCRIPT, 'draft();', { saved: true });
  await full(NEW_CODE, { publish: false });
  const followed = await full(NEW_CODE);
  assert.deepEqual([followed.writes.filter((w) => !/PublishXml/.test(w.path)), followed.warnings.length], [[], 1]);
  assert.match(followed.warnings[0], /somebody changed it since a build of this app last wrote it\. .*To keep what is there, put it into the App Spec\. To replace it/);
  // That change is live now, so a build without --publish says it at once, and still names a saved change, which it does not look for.
  const again = await full(NEW_CODE, { publish: false });
  assert.deepEqual(again.warnings, [`web resource ${SCRIPT}: its deployed content differs from the App Spec's and this build does not replace it: somebody changed it since a build of this app last wrote it. A change that somebody saved in it and did not publish ${LIVE}. To keep what is there, put it into the App Spec. ${REPLACE(SCRIPT).replace(', and take', ' --publish, and take')}.`]);
  s.edit(SCRIPT, OLD_CODE);
  // The way on the warning names ends with a verify that passes, and "reconcile" is taken out again.
  s.edit(SCRIPT, 'draft();');
  await full(NEW_CODE);
  await s.build(inSpec(script(NEW_CODE)), approved);
  const later = await full(OLD_CODE);
  assert.deepEqual([later.warnings, (await s.verify(script(OLD_CODE))).ok], [[], true]);
});

test('an update of an emptied web resource that was interrupted is finished: no content is null in one answer and left out of the other', async () => {
  const s = scenario();
  await s.build(script(OLD_CODE));
  await s.build(inSpec(script('')), { ...approved, allowDestructive: true });
  let refuse = true;
  s.org.intercept((c) => refuse && c.path === '/PublishXml', () => { refuse = false; return { status: 403, headers: {}, body: { error: { code: '0x80040220', message: 'missing prvPublishCustomization privilege' } } }; });
  await assert.rejects(s.build(script(NEW_CODE)));
  const next = await s.build(script(NEW_CODE));
  assert.deepEqual([next.warnings, (await s.verify(script(NEW_CODE))).ok], [[], true]);
});

test('one this workspace has no record of is never written and costs no request; the ways on are an approval, or to call it shared', async () => {
  // Somebody else's of that name; one a build from another workspace made; and one made again, under another id, where a build's had been.
  const theirs = scenario();
  await theirs.org.httpClient.post(`${theirs.org.origin}/api/data/v9.2/webresourceset`, { name: SCRIPT, webresourcetype: 3, content: base64(OLD_CODE) }, {});
  theirs.edit(SCRIPT, OLD_CODE);
  const elsewhere = scenario();
  await elsewhere.build(script(OLD_CODE), { workspaceDir: tempDir() });
  const replaced = scenario();
  await replaced.build(script(OLD_CODE));
  const row = replaced.row(SCRIPT);
  replaced.org.resources.delete(row.webresourceid);
  const other = '22222222-0000-4000-8000-000000000001';
  replaced.org.resources.set(other, { ...row, webresourceid: other });
  for (const s of [theirs, elsewhere, replaced]) {
    const unchanged = asked((await s.build(script(OLD_CODE))).calls);
    const kept = await s.build(script(NEW_CODE));
    assert.ok(kept.outcome.ok);
    assert.deepEqual([asked(kept.calls), kept.writes], [unchanged, []]);
    assert.deepEqual(kept.warnings, [LEFT(SCRIPT, 'this workspace has no record that a build of this app made it', `${REPLACE(SCRIPT)}. If it is shared with other apps, add "external": true instead: then it is used as it is`)]);
    assert.equal((await s.verify(script(NEW_CODE, { external: true }))).ok, true);
    await s.build(inSpec(script(NEW_CODE)), approved);
    assert.equal((await s.verify(script(NEW_CODE))).ok, true);
  }
});

test('a refused write leaves it as it is and the build goes on; one whose publish is refused stops, and the next build finishes it', async () => {
  const s = scenario();
  await s.build(script(OLD_CODE));
  let refuse = (c) => c.method === 'PATCH';
  let answer = { status: 403, headers: {}, body: { error: { code: '0x80040220', message: 'missing prvWriteWebResource privilege' } } };
  s.org.intercept((c) => refuse(c), () => answer);
  const kept = await s.build(script(NEW_CODE));
  assert.ok(kept.outcome.ok);
  assert.equal(kept.warnings.length, 1);
  assert.match(kept.warnings[0], /is left as it is: Dataverse refused the new content \(.*403/);
  refuse = (c) => c.path === '/PublishXml';
  answer = { status: 403, headers: {}, body: { error: { code: '0x80040220', message: 'missing prvPublishCustomization privilege' } } };
  await assert.rejects(s.build(script(NEW_CODE)), (e) => e.code === 'WEB_RESOURCE_UNVERIFIED');
  refuse = () => false;
  await s.build(script(NEW_CODE));
  assert.equal((await s.verify(script(NEW_CODE))).ok, true);
  const later = await s.build(script(OLD_CODE));
  assert.deepEqual([later.warnings, (await s.verify(script(OLD_CODE))).ok], [[], true]);
});

// An update that was interrupted, then the next build: it finishes what the interrupted one left, with --publish, and keeps whatever somebody did in between.
const INTERRUPTED = {
  'answered 502, not applied': (s, c) => (c.method === 'PATCH' ? { status: 502, headers: {}, body: null } : undefined),
  'answered 502, applied': (s, c) => { if (c.method !== 'PATCH') return undefined; s.edit(SCRIPT, NEW_CODE, { saved: true }); return { status: 502, headers: {}, body: null }; },
  'saved, its publish refused': (s, c) => (c.path === '/PublishXml' ? { status: 403, headers: {}, body: { error: { code: '0x80040220', message: 'missing prvPublishCustomization privilege' } } } : undefined),
};
for (const [how, answer] of Object.entries(INTERRUPTED)) {
  for (const [who, then, left] of [
    ['nobody changed it since', () => undefined, null],
    ['a colleague published a change since', (s) => s.edit(SCRIPT, 'theirs();'), /somebody changed it since/],
    ['a colleague saved a change since', (s) => s.edit(SCRIPT, 'draft();', { saved: true }), /it holds a saved change that is not published/],
    ['a colleague gave it another name since, saved', (s) => { s.edit(SCRIPT, Buffer.from(s.row(SCRIPT).content, 'base64').toString(), { saved: true }); s.row(SCRIPT).displayname = 'Theirs'; }, /it holds a saved change that is not published/],
  ]) {
    test(`an update ${how}; ${who}: the next build ${left ? 'keeps that and names it' : 'finishes it'}, and writes nothing without --publish`, async () => {
      const s = scenario();
      await s.build(script(OLD_CODE));
      let once = true;
      let response;
      s.org.intercept((c) => once && (response = answer(s, c)) !== undefined, () => { once = false; return response; });
      await assert.rejects(s.build(script(NEW_CODE)));
      then(s);
      const before = { ...s.row(SCRIPT) };
      // A later edit of the App Spec changes nothing of this, nor does an emptied file.
      const quiet = await s.build(script(NEW_CODE), { publish: false });
      const empty = await s.build(script(''));
      assert.deepEqual([quiet.writes, empty.writes, s.row(SCRIPT)], [[], [], before]);
      assert.equal(quiet.warnings.length + empty.warnings.length, 2);
      const next = await s.build(script(`${NEW_CODE} // v3`));
      if (left) {
        assert.deepEqual([next.writes, s.row(SCRIPT)], [[], before]);
        assert.equal(next.warnings.length, 1);
        assert.match(next.warnings[0], left);
        return;
      }
      assert.deepEqual([next.warnings, (await s.verify(script(`${NEW_CODE} // v3`))).ok], [[], true]);
      await s.build(script(OLD_CODE));
      assert.equal((await s.verify(script(OLD_CODE))).ok, true, 'and a later edit is applied as ever');
    });
  }
}

test('an update that was published although its answer was lost is that build\'s own content', async () => {
  const s = scenario();
  await s.build(script(OLD_CODE));
  let once = true;
  s.org.intercept((c) => once && c.method === 'PATCH', () => { once = false; s.edit(SCRIPT, NEW_CODE); return { status: 502, headers: {}, body: null }; });
  await assert.rejects(s.build(script(NEW_CODE)));
  const next = await s.build(script(`${NEW_CODE} // v3`));
  assert.deepEqual([next.warnings, (await s.verify(script(`${NEW_CODE} // v3`))).ok], [[], true]);
});

test('the approval a warning names is the one the next build asks for, also where the workspace has a binding of the web resource', async () => {
  for (const bound of [false, true]) {
    const s = scenario();
    const managed = { recordApplied: () => undefined, lookup: (kind, key) => (bound && kind === 'web-resource' && key === SCRIPT ? { id: s.row(SCRIPT).webresourceid, intentSha256: 'what a declared build last gave it', origin: 'adopted' } : null) };
    await s.build(script(OLD_CODE));
    s.edit(SCRIPT, 'theirs();');
    const kept = await s.build(script(NEW_CODE), { managedArtifacts: managed });
    const [, approval] = /--authorize (\w+):webresource:/.exec(kept.warnings[0]);
    assert.equal(approval, bound ? 'overwrite' : 'adopt');
    const named = { [approval === 'adopt' ? 'authorizedWebResourceAdoption' : 'authorizedWebResourceOverwrite']: new Set([SCRIPT]) };
    await s.build(inSpec(script(NEW_CODE)), { ...named, managedArtifacts: managed });
    assert.equal((await s.verify(script(NEW_CODE))).ok, true);
  }
});

test('an emptied web resource, whose content Dataverse answers as null, is compared: verify passes, and a later edit is applied', async () => {
  const s = scenario();
  await s.build(script(OLD_CODE));
  await s.build(inSpec(script('')), { ...approved, allowDestructive: true });
  assert.equal(s.row(SCRIPT).publishedContent, '');
  assert.equal((await s.verify(script(''))).ok, true);
  const again = await s.build(script(''));
  assert.deepEqual([again.writes, again.warnings, again.skips], [[], [], [`web resource ${SCRIPT} (exists — reuse)`]]);
  const later = await s.build(script(NEW_CODE));
  assert.deepEqual([later.warnings, (await s.verify(script(NEW_CODE))).ok], [[], true]);
  const unread = await verifySpec({ webResources: script(NEW_CODE).webResources }, { ...reader({}), webResource: async () => ({ id: 'wr-1' }) });
  assert.match(unread.unverified[0], /the environment answered no content/, 'an answer without the property says nothing');
});

test('a write whose answer was lost is written again by the next build, not taken for somebody\'s change', async () => {
  const s = scenario();
  await s.build(script(OLD_CODE));
  let lost = true;
  s.org.intercept((c) => lost && c.method === 'PATCH', () => { lost = false; s.edit(SCRIPT, NEW_CODE, { saved: true }); return { status: 502, headers: {}, body: null }; });
  await assert.rejects(s.build(script(NEW_CODE)));
  const next = await s.build(script(NEW_CODE));
  assert.deepEqual([next.warnings, (await s.verify(script(NEW_CODE))).ok], [[], true]);
});

test('an emptied content, a build that does not publish, and a record that is not whole leave it as it is', async () => {
  const s = scenario();
  await s.build(script(OLD_CODE));
  const empty = await s.build(script(''));
  assert.deepEqual([empty.writes, empty.warnings], [[], [LEFT(SCRIPT, 'the App Spec empties it', REPLACE(SCRIPT).replace(', and take', ' --allow-destructive, and take'))]]);
  const quiet = await s.build(script(NEW_CODE), { publish: false });
  assert.deepEqual([quiet.writes, quiet.warnings], [[], [LEFT(SCRIPT, 'a build without --publish changes nothing that is live', 'Build again with --publish')]]);
  // Somebody's change is live already: a build with --publish would not write either, so it is not what is advised.
  s.edit(SCRIPT, 'theirs();');
  const theirs = await s.build(script(NEW_CODE), { publish: false });
  assert.deepEqual([theirs.writes, theirs.warnings], [[], [LEFT(SCRIPT, 'somebody changed it since a build of this app last wrote it', `To keep what is there, put it into the App Spec. ${REPLACE(SCRIPT).replace(', and take', ' --publish, and take')}`)]]);
  assert.deepEqual(theirs.calls.filter((c) => c.method === 'GET').length, quiet.calls.filter((c) => c.method === 'GET').length, 'no request more');
  s.edit(SCRIPT, OLD_CODE);
  const folder = path.join(s.dir, 'written-web-resources');
  const [file] = fs.readdirSync(folder);
  for (const text of ['{', 'null', '{"version":1}', fs.readFileSync(path.join(folder, file), 'utf8').replace('"version":1', '"version":2')]) {
    fs.writeFileSync(path.join(folder, file), text);
    const kept = await s.build(script(NEW_CODE));
    assert.deepEqual(kept.writes, [], text);
    assert.match(kept.warnings[0], /this workspace has no record/);
  }
});

test('an unchanged rebuild says what it always said, warns nothing and writes nothing', async () => {
  const s = scenario();
  await s.build(spec([{ name: SCRIPT, type: 'js', content: OLD_CODE }]));
  const again = await s.build(spec([{ name: SCRIPT, type: 'js', content: OLD_CODE }]));
  assert.deepEqual(again.skips, [`web resource ${SCRIPT} (exists — reuse)`]);
  assert.deepEqual(again.warnings, []);
  assert.deepEqual(again.writes, []);
});

test('the comparison is of the bytes the spec writes, whichever source gives them: contentPath, and contentBase64 for a binary type', async () => {
  const s = scenario();
  fs.writeFileSync(path.join(s.dir, 'form.js'), OLD_CODE);
  await s.build(spec([{ name: SCRIPT, type: 'js', contentPath: 'form.js' }, { name: ICON, type: 'svg', contentBase64: base64(SVG) }]));
  const same = await s.build(spec([{ name: SCRIPT, type: 'js', contentPath: 'form.js' }, { name: ICON, type: 'svg', content: SVG }]));
  assert.deepEqual(same.skips, [`web resource ${SCRIPT} (exists — reuse)`, `web resource ${ICON} (exists — reuse)`], 'the same bytes, written as text this time');
  assert.deepEqual(same.warnings, []);
  fs.writeFileSync(path.join(s.dir, 'form.js'), NEW_CODE);
  const edited = await s.build(spec([{ name: SCRIPT, type: 'js', contentPath: 'form.js' }, { name: ICON, type: 'svg', contentBase64: base64(SVG.replace('14v14', '12v12')) }]));
  assert.deepEqual([edited.skips, edited.warnings], [[], []]);
  assert.equal(s.row(SCRIPT).publishedContent, base64(NEW_CODE));
  assert.equal(s.row(ICON).publishedContent, base64(SVG.replace('14v14', '12v12')));
});

test('an external web resource — shared, reused as the build finds it — is not compared', async () => {
  const s = scenario();
  await s.build(spec([{ name: ICON, type: 'svg', content: SVG }]));
  const again = await s.build(spec([{ name: ICON, type: 'svg', content: SVG.replace('14v14', '12v12'), external: true }]));
  assert.deepEqual(again.skips, [`web resource ${ICON} (exists — reuse)`]);
  assert.deepEqual(again.warnings, []);
  assert.deepEqual(again.writes, []);
});

test('a web resource whose content cannot be compared is reused as before, and the skip line says it was not compared', async () => {
  const s = scenario();
  await s.build(spec([{ name: SCRIPT, type: 'js', content: OLD_CODE }]));
  // The spec's file is not there to read (the build's own source check is a step this phase-only run does not take).
  const unread = await s.build(spec([{ name: SCRIPT, type: 'js', contentPath: 'missing.js' }]));
  assert.equal(unread.skips.length, 1);
  assert.match(unread.skips[0], new RegExp(`^web resource ${SCRIPT.replace(/[/.]/g, '\\$&')} \\(exists — reuse; its content was not compared: the spec's content could not be read \\(.*missing\\.js.*\\)\\)$`));
  assert.deepEqual(unread.warnings, []);
  assert.deepEqual(unread.writes, []);
});

// --- verify ---------------------------------------------------------------------------------------------------------------------------------------------

// A verify reader that answers one thing: the web resources, by name, as the published layer holds them — and an empty navigation, which every
// pass reads.
const reader = (rows) => ({
  webResource: async (name) => (Object.hasOwn(rows, name) ? rows[name] : null),
  sitemapXml: async () => '', findTable: async () => null, findColumns: async () => [], queryRecords: async () => [],
});
const webResourceChecks = (r) => r.checks.filter((c) => c.kind === 'web-resource');

test('verify reports a declared web resource whose deployed content differs from the spec\'s, and one that is missing', async () => {
  const r = await verifySpec({ webResources: [{ name: SCRIPT, type: 'js', content: NEW_CODE }, { name: ICON, type: 'svg', content: SVG }] },
    reader({ [SCRIPT]: { id: 'wr-1', content: base64(OLD_CODE) } }));
  assert.equal(r.ok, false);
  assert.deepEqual(webResourceChecks(r), [
    { kind: 'web-resource', name: SCRIPT, present: false, detail: "its deployed content differs from the spec's — run the build again: it updates a web resource it made that nobody changed since, and says of any other why it is left as it is and how to go on" },
    { kind: 'web-resource', name: ICON, present: false, detail: 'not found' },
  ]);
});

test('verify passes a web resource that holds the spec\'s content, and checks only that an external one exists', async () => {
  const r = await verifySpec({ webResources: [{ name: SCRIPT, type: 'js', content: OLD_CODE }, { name: ICON, type: 'svg', content: SVG, external: true }] },
    reader({ [SCRIPT]: { id: 'wr-1', content: base64(OLD_CODE) }, [ICON]: { id: 'wr-2', content: base64('<svg/>') } }));
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  assert.deepEqual(webResourceChecks(r).map((c) => [c.name, c.present]), [[SCRIPT, true], [ICON, true]]);
});

test('verify resolves contentPath from the app folder it is given, and leaves a content it cannot read unverified, not failed', async () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'form.js'), OLD_CODE);
  const declared = { webResources: [{ name: SCRIPT, type: 'js', contentPath: 'form.js' }] };
  const same = await verifySpec(declared, reader({ [SCRIPT]: { id: 'wr-1', content: base64(OLD_CODE) } }), { appDir: dir });
  assert.equal(same.ok, true, JSON.stringify(same.missing));
  const unread = await verifySpec({ webResources: [{ name: SCRIPT, type: 'js', contentPath: 'missing.js' }] }, reader({ [SCRIPT]: { id: 'wr-1', content: base64(OLD_CODE) } }), { appDir: dir });
  assert.deepEqual(webResourceChecks(unread), []);
  assert.equal(unread.unverified.length, 1);
  assert.match(unread.unverified[0], new RegExp(`^web-resource:${SCRIPT.replace(/[/.]/g, '\\$&')} \\(its content was not compared: the spec's content could not be read`));
});

test('verify says nothing of web resources when its reader cannot read them, or when the build did not run their phase', async () => {
  const declared = { webResources: [{ name: SCRIPT, type: 'js', content: NEW_CODE }] };
  const blind = await verifySpec(declared, { sitemapXml: async () => '', findTable: async () => null, findColumns: async () => [], queryRecords: async () => [] });
  assert.deepEqual(webResourceChecks(blind), []);
  const skipped = await verifySpec(declared, reader({}), { phases: ['data-model'] });
  assert.deepEqual(webResourceChecks(skipped), []);
  assert.deepEqual(skipped.phaseSkipped, [`web-resource:${SCRIPT}`]);
  assert.equal(skipped.ok, true);
});

test('the verify reader reads a web resource by name, with its content, as the published layer holds it', async () => {
  const asked = [];
  const sdk = { queryRecords: async (set, o) => { asked.push([set, o]); return o.filter === `name eq '${SCRIPT}'` ? [{ webresourceid: 'wr-1', content: base64(OLD_CODE) }] : []; } };
  const read = readerFor(sdk, 'contoso_publishreview', {});
  assert.deepEqual(await read.webResource(SCRIPT), { id: 'wr-1', content: base64(OLD_CODE) });
  assert.equal(await read.webResource('contoso_/other.js'), null);
  assert.deepEqual(asked[0], ['webresource', { select: ['webresourceid', 'content'], filter: `name eq '${SCRIPT}'`, top: 1 }]);
});
