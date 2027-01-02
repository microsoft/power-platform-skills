'use strict'; // @test area=build layer=root kind=behaviour

// A save of a view or a form of the spec that was refused because the row had moved (HTTP 412), and the same command again
// (engine/features/app/save-conflict.js, engine/build/writer/run-save-conflicts.js): with the vendored SDK, the build as the command runs it and the stateful
// stand-in for Dataverse. A form is saved several times in one run: its layout, its events, its quick views.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { world, keyOf, refused } = require('../helpers/save-conflict-world.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'maker-sdk.js'));
const { createAzHttpClient } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const { baseOf } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'app', 'save-conflict-facts.js'));
const { waitingNote } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'workspace-binding.js'));

const VIEW = /^PATCH .*\/savedqueries\(/;
const FORM = /^PATCH .*\/systemforms\(/;
const ONLOAD = { event: 'onload', library: 'cnf_/desk.js', function: 'open' };
const ONSAVE = { event: 'onsave', library: 'cnf_/desk.js', function: 'keep' };
const QUICK = { lookup: 'cnf_branchid', targetEntity: 'cnf_branch', form: 'Branch card' };

const text = (name) => ({ schemaName: `cnf_${name}`, displayName: name, type: 'Text' });
const spec = ({ fields = ['cnf_name', 'cnf_note'], more = {}, view = {}, app = {}, label = 'Main', defaults = false } = {}) => ({
  schemaVersion: 1, solution: { uniqueName: 'FormDesk', displayName: 'Form Desk', publisherPrefix: 'cnf' },
  app: { name: 'Form Desk', ...app },
  webResources: [{ name: 'cnf_/desk.js', displayName: 'Desk', type: 'js', content: 'function open() {} function keep() {}' }],
  entities: [
    { schemaName: 'cnf_branch', displayName: 'Branch', pluralName: 'Branches', enrichDefaultViews: false, primaryAttribute: { schemaName: 'cnf_name', displayName: 'Name' }, columns: [text('city')] },
    { schemaName: 'cnf_loan', displayName: 'Loan', pluralName: 'Loans', enrichDefaultViews: defaults, primaryAttribute: { schemaName: 'cnf_name', displayName: 'Name' }, columns: [text('note'), text('budget'), text('phone')] },
  ],
  relationships: [{ type: 'OneToMany', referenced: 'cnf_branch', referencing: 'cnf_loan', lookup: { schemaName: 'cnf_BranchId', displayName: 'Branch' } }],
  views: [{ entity: 'cnf_loan', name: 'Open loans', columns: ['cnf_name', 'cnf_note'], ...view }],
  forms: [
    { entity: 'cnf_branch', name: 'Branch card', formType: 'QuickView', fields: ['cnf_name', 'cnf_city'] },
    { entity: 'cnf_loan', name: 'Loan desk', tabs: [{ name: 'general', label: 'General', sections: [{ name: 'main', label, columns: 1, fields }] }], ...more },
  ],
  appShell: { areas: [{ label: 'Desk', groups: [{ label: 'Work', subAreas: [{ entity: 'cnf_loan' }] }] }] },
});

/** The world of these tests, built once: the form and the view as they are there, and somebody's edit of one right before this build saves it. */
async function desk(first = spec(), shown = 'Open loans') {
  const at = world();
  assert.equal(await at.build(first), null);
  const rowOf = (set, name) => [...at.org.rowsOf(set).values()].find((row) => row.data.name === name);
  // A form's save is checked against its published version, so somebody else's counts once it is published (helpers/fake-lifecycle-org.js has the measurement).
  const theirs = { form: (change, { published = true } = {}) => async () => { await at.other(`/systemforms(${rowOf('systemforms', 'Loan desk').id})`, change(rowOf('systemforms', 'Loan desk').data)); if (published) await at.publish('cnf_loan'); }, view: (change) => () => at.other(`/savedqueries(${rowOf('savedqueries', shown).id})`, change(rowOf('savedqueries', shown).data)) };
  return { ...at, theirs, form: () => rowOf('systemforms', 'Loan desk').data, view: () => rowOf('savedqueries', shown).data, xml: () => rowOf('systemforms', 'Loan desk').data.formxml, id: (set, name) => rowOf(set, name).id };
}
const turned = ({ formxml }) => ({ formxml: formxml.replace('celllabelposition="Top"', 'celllabelposition="Left"') });
const without = (name) => ({ formxml }) => { const next = formxml.replace(new RegExp(`<cell(?:(?!</cell>).)*datafieldname="${name}"(?:(?!</cell>).)*</cell>`), ''); assert.notEqual(next, formxml); return { formxml: next }; };
const unwired = ({ formxml }) => { const next = formxml.replace(/<Handler functionName="open"[^>]*\/>/, ''); assert.notEqual(next, formxml); return { formxml: next }; };
const has = (xml, ...words) => words.map((word) => xml.includes(word));

const WIDER = { fields: ['cnf_name', 'cnf_note', 'cnf_budget'] };
const SAVES = [
  [FORM, WIDER, 'datafieldname="cnf_budget"'],
  [FORM, { more: { description: 'Ours.' } }, null],
  [FORM, { more: { events: [ONLOAD] } }, 'functionName="open"'],
  [FORM, { more: { quickViews: [QUICK] } }, 'QuickFormId'],
];
const COLUMNS = [VIEW, { view: { columns: ['cnf_name', 'cnf_note', 'cnf_phone'] } }, null];
/** The stop of a form that waits for an approval: it says that the build publishes, lists something, and nothing was saved or published. */
function asks(at, stop, ...lines) {
  assert.equal(stop && stop.code, 'save-conflict', stop && stop.stack);
  assert.match(stop.message, /To go on from the form as it is there now, run the same command with (--allow-destructive )?--authorize "overwrite:spec-form:cnf_loan\/[0-9a-f-]{36}@[0-9a-f]{12}": this build then saves the spec into it and PUBLISHES it/);
  assert.match(stop.message, /\n {2}- /);
  for (const line of lines) assert.match(stop.message, line);
  return keyOf(stop);
}
// The SDK's own look at the saved form right before it sends a save: an unpublished change is met there.
const BEFORE_SAVE = /^GET .*\/systemforms\([^)]+\)\/.*RetrieveUnpublished\(\)\?.*=formid(?:,|%2C)type(?:&|$)/;
const isForm = (one) => /systemform/.test(JSON.stringify(one));

test('a view: refused once, and the same command again saves it beside the other change', async () => {
  const at = await desk();
  assert.ok(!fs.existsSync(path.join(at.folder, 'save-conflicts')), 'a build that meets no conflict writes nothing for one');
  at.meet(VIEW, at.theirs.view(() => ({ description: 'Theirs.' })));
  refused(await at.build(spec(COLUMNS[1])));
  assert.match(waitingNote(at.folder), /has an edit of the view "Open loans" of cnf_loan that/);
  assert.equal(await at.build(spec(COLUMNS[1])), null);
  assert.deepEqual([at.view().description, /cnf_phone/.test(at.view().layoutxml), at.records(), waitingNote(at.folder), at.dropped()], ['Theirs.', true, [], null, []]);
});

test('a view that was not saved is not said to be updated, and that its filters and sort are not applied again is said all the same', async () => {
  const at = await desk();
  const next = spec({ view: { columns: ['cnf_name', 'cnf_note', 'cnf_phone'], sort: [{ attr: 'cnf_name', dir: 'asc' }] } });
  const SAID = 'authored filters/sort are NOT reapplied to an existing view. Rename the view to author a separate one, or adjust its filters in Maker.';
  const said = () => at.warned().filter((line) => line.startsWith("view 'Open loans' already exists"));
  at.meet(VIEW, at.theirs.view(() => ({ description: 'Theirs.' })));
  refused(await at.build(next));
  assert.deepEqual(said(), [`view 'Open loans' already exists \u2014 ${SAID}`]);
  assert.equal(await at.build(next), null);
  assert.deepEqual(said(), [`view 'Open loans' already exists \u2014 its columns and description were updated, but ${SAID}`]);
  // The same where the answer to the save was lost, and where the run stops at the question before it.
  next.views[0].columns = ['cnf_name', 'cnf_note'];
  next.views[0].description = 'Ours.';
  at.lose(VIEW, at.theirs.view(() => ({ description: 'Theirs, again.' })));
  for (const stops of [/socket hang up|lost|not answered/i, /was not saved/]) {
    const stop = await at.build(next);
    assert.match(String(stop && stop.message), stops);
    assert.deepEqual(said(), [`view 'Open loans' already exists \u2014 ${SAID}`]);
  }
});

test('each save of a form: refused once, asked about once although nothing would be undone, and saved beside the other change', async () => {
  for (const [which, more, mine] of SAVES) {
    const at = await desk();
    at.meet(which, at.theirs.form(turned));
    refused(await at.build(spec(more)));
    assert.match(waitingNote(at.folder), /has an edit of the form "Loan desk" of cnf_loan that/);
    const key = asks(at, await at.build(spec(more)), /\n {2}- the form: its header\.celllabelposition: changed there from "Top" to "Left", this build keeps it so/);
    if (mine) assert.ok(!at.xml().includes(mine), 'nothing was saved');
    assert.equal(asks(at, await at.build(spec(more))), key, 'the same again, for a run that stopped leaves nothing behind');
    assert.equal(await at.build(spec(more), { authorizedOverwrite: [key] }), null);
    assert.match(at.xml(), /celllabelposition="Left"/);
    if (mine) assert.ok(at.xml().includes(mine), mine);
    if (more.more && more.more.description) assert.equal(at.form().description, 'Ours.');
    assert.deepEqual([at.records(), waitingNote(at.folder), at.org.unpublished(), at.dropped()], [[], null, [], []]);
    // And nothing of it is left: the next build has nothing to save.
    at.meet(which, () => { throw new Error('an unchanged build saves nothing'); });
    assert.equal(await at.build(spec(more)), null);
  }
});

test('an edit somebody saved without publishing it is not published unasked', async () => {
  const at = await desk();
  at.meet(BEFORE_SAVE, at.theirs.form(turned, { published: false }));
  refused(await at.build(spec(WIDER)));
  const key = asks(at, await at.build(spec(WIDER)), /its header\.celllabelposition: changed there/);
  assert.deepEqual([at.org.unpublished().filter(isForm).length, ...has(at.xml(), 'cnf_budget', 'celllabelposition="Left"')], [1, false, true]);
  // Also by a build that has nothing to save there.
  asks(at, await at.build(spec()));
  assert.equal(at.org.unpublished().filter(isForm).length, 1);
  assert.equal(await at.build(spec(WIDER), { authorizedOverwrite: [key] }), null);
  assert.deepEqual([has(at.xml(), 'cnf_budget', 'celllabelposition="Left"'), at.records(), at.org.unpublished()], [[true, true], [], []]);
});

test('a build that is run again after a failure, and then meets the conflict, publishes the table for neither of its attempts', async () => {
  const at = await desk();
  let [failures, saved] = [1, false];
  at.watch(async (request) => {
    if (VIEW.test(request)) saved = true;
    if (!saved || !/^GET .*\/systemforms\?.*name eq 'Loan desk'/.test(request)) return;
    if (failures > 0) { failures -= 1; throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); }
    at.watch(null);
    at.meet(BEFORE_SAVE, at.theirs.form(turned, { published: false }));
  });
  const from = at.org.requests.length;
  const stop = await at.build(spec({ ...WIDER, view: { description: 'Ours.' } }));
  refused(stop);
  assert.deepEqual([saved, failures], [true, 0], 'the first attempt had saved the view, and failed at the form');
  assert.deepEqual([at.view().description, at.org.unpublished().filter(isForm).length], ['Ours.', 1]);
  assert.deepEqual(at.org.requests.slice(from).filter((one) => /PublishXml/.test(one.path) && /cnf_loan/.test(JSON.stringify(one.body))), []);
});

test('without the publish phase a view does not publish its table before the build has come to the form that waits', async () => {
  const at = await desk();
  at.meet(BEFORE_SAVE, at.theirs.form(turned, { published: false }));
  refused(await at.build(spec(WIDER), { publish: false }));
  assert.equal(at.org.unpublished().filter(isForm).length, 1);
  const next = spec({ ...WIDER, view: { description: 'Ours.' } });
  const key = asks(at, await at.build(next, { publish: false }));
  assert.deepEqual([at.org.unpublished().filter(isForm).length, at.view().description], [1, 'Ours.']);
  assert.equal(await at.build(next, { publish: false, authorizedOverwrite: [key] }), null);
  assert.deepEqual([at.org.unpublished(), at.records()], [[], []]);
});

test('without the publish phase nobody publishes the table of a form that waits before the question, the default views neither', async () => {
  const at = await desk(spec({ defaults: true }));
  at.meet(BEFORE_SAVE, at.theirs.form(turned, { published: false }));
  refused(await at.build(spec({ ...WIDER, defaults: true }), { publish: false }));
  // Also where the spec is the one that was built last.
  for (const next of [spec({ defaults: true }), spec({ ...WIDER, defaults: true, view: { description: 'Ours.' } })]) {
    const from = at.org.requests.length;
    const key = asks(at, await at.build(next, { publish: false }));
    assert.deepEqual(at.org.requests.slice(from).filter((one) => /PublishXml/.test(one.path) && /cnf_loan/.test(JSON.stringify(one.body))), []);
    assert.equal(at.org.unpublished().filter(isForm).length, 1);
    if (next.views[0].description) assert.equal(await at.build(next, { publish: false, authorizedOverwrite: [key] }), null);
  }
  assert.deepEqual([at.view().description, at.org.unpublished(), at.records()], ['Ours.', [], []]);
});

test('the same where the spec spells the form and the view in other letters, which the service does not tell apart', async () => {
  const at = await desk();
  at.meet(BEFORE_SAVE, at.theirs.form(turned, { published: false }));
  refused(await at.build(spec(WIDER), { publish: false }));
  const next = spec({ ...WIDER, more: { name: 'LOAN DESK' }, view: { description: 'Ours.' } });
  const from = at.org.requests.length;
  const key = asks(at, await at.build(next, { publish: false }));
  assert.deepEqual(at.org.requests.slice(from).filter((one) => /PublishXml/.test(one.path) && /cnf_loan/.test(JSON.stringify(one.body))), []);
  assert.deepEqual([at.org.unpublished().filter(isForm).length, at.view().description], [1, 'Ours.']);
  // A form that goes the other way is not built over it either.
  assert.match((await at.build(spec({ ...WIDER, more: { name: 'LOAN DESK', reconcile: 'declared' } }), { publish: false })).message, /Take "reconcile": "declared" out of the/);
  assert.equal(at.org.unpublished().filter(isForm).length, 1);
  assert.equal(await at.build(next, { publish: false, authorizedOverwrite: [key] }), null);
  assert.deepEqual([at.org.unpublished(), at.records()], [[], []]);
});

test('the same where a build was ended and the folder says nothing of it: the copy it had edited is enough', async () => {
  const at = await desk(spec({ defaults: true }));
  at.lose(FORM, at.theirs.form(turned, { published: false }));
  assert.ok(await at.build(spec({ ...WIDER, defaults: true }), { publish: false }));
  for (const name of at.records()) fs.unlinkSync(path.join(at.folder, 'save-conflicts', name));
  const next = spec({ ...WIDER, defaults: true, view: { description: 'Ours.' } });
  const key = asks(at, await at.build(next, { publish: false }), /its header\.celllabelposition: changed there/);
  assert.deepEqual([at.org.unpublished().filter(isForm).length, at.view().description], [1, 'Ours.']);
  assert.equal(await at.build(next, { publish: false, authorizedOverwrite: [key] }), null);
  assert.deepEqual([at.org.unpublished(), at.records()], [[], []]);
});

test('a table that is held for a form that waits is said once, and nothing tells the maker to publish it', async () => {
  const at = await desk();
  at.meet(FORM, at.theirs.form(turned));
  refused(await at.build(spec(WIDER)));
  asks(at, await at.build(spec({ ...WIDER, view: { description: 'Ours.' } })));
  const told = at.warned().filter((line) => /cnf_loan/.test(line) && /publish/.test(line));
  assert.equal(told.length, 1, told.join('\n'));
  assert.match(told[0], /^table cnf_loan was not published: a form of cnf_loan waits to be settled \(see the stop\), and a publish of the table, by hand too, would also put live what somebody else may have saved there\./);
});

test('every sentence of the stop is what the approved build then does, with another maker\'s label, field, section and setting', async () => {
  // The spec has the tabs and sections, and takes off the fields it does not name: with the approval of that, as any build asks for it.
  const destructive = { allowDestructive: true };
  const extra = '<section name="theirs" id="{11111111-1111-4111-8111-111111111111}" showlabel="true" columns="1"><labels><label description="Extra" languagecode="1033" /></labels><rows><row>CELL</row><row><cell id="{33333333-3333-4333-8333-333333333333}" showlabel="false"><labels><label description="Note to all" languagecode="1033" /></labels></cell></row></rows></section>';
  const change = (data) => {
    const cell = /<cell(?:(?!<\/cell>).)*datafieldname="cnf_note"(?:(?!<\/cell>).)*<\/cell>/.exec(data.formxml)[0];
    const copyOf = (name, n) => cell.replaceAll('cnf_note', name).replace(/\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?/i, `{2222222${n}-2222-4222-8222-222222222222}`);
    return { formxml: turned(data).formxml.replace('description="General"', 'description="Theirs"').replace(cell, `${cell}</row><row>${copyOf('cnf_phone', 1)}`).replace('</sections>', `${extra.replace('CELL', () => copyOf('cnf_branchid', 2))}</sections>`) };
  };
  for (const killed of [false, true]) {
    const at = await desk();
    if (killed) {
      // The build was ended before it learned that its save had arrived; then somebody else changed the form.
      at.lose(FORM, at.theirs.form(change, { published: false }));
      assert.ok(await at.build(spec(WIDER)));
      for (const name of at.records()) fs.unlinkSync(path.join(at.folder, 'save-conflicts', name));
      at.publish('cnf_loan');
    } else {
      at.meet(FORM, at.theirs.form(change));
      refused(await at.build(spec(WIDER)));
    }
    // Without the flag it does not get as far as the list, and says all the same whose the fields are.
    const refusal = await at.build(spec(WIDER));
    assert.match(refusal.message, /removes field\(s\): cnf_phone, cnf_branchid\. Of these someone else, or another build, added cnf_phone, cnf_branchid to the form after this folder had read it/);
    const before = at.xml();
    const stop = await at.build(spec(WIDER), destructive);
    const key = asks(at, stop, /with what someone else saved there and may not have published yet, but for what the list says it changes\. To keep something this build would change, put it into the spec first/);
    assert.equal(at.xml(), before);
    const lines = stop.message.split('\n  - ').slice(1);
    const line = (what) => { const found = lines.filter((one) => one.startsWith(what)); assert.equal(found.length, 1, `${what}: ${stop.message}`); return found[0]; };
    assert.match(line('the tab "General": its label: changed there from "General" to "Theirs"'), /, this build would save "General"$/);
    assert.match(line('the field cnf_phone in the section "Main": added there'), /, this build would take it out$/);
    assert.match(line('the form: its header.celllabelposition'), /, this build keeps it so$/);
    assert.match(line('the section "Extra" in the tab "General": added there'), /, this build keeps it, but would change in it the field cnf_branchid in the section "Extra" \(taken out\)$/);
    if (killed) assert.match(line('the field cnf_budget in the section "Main": added there'), /, as the earlier edit that was not confirmed has it, this build keeps it so$/);
    assert.equal(lines.length, killed ? 5 : 4, stop.message);
    const from = at.org.requests.length;
    assert.equal(await at.build(spec(WIDER), { ...destructive, authorizedOverwrite: [key] }), null);
    // The body that was sent, and what is live.
    const body = at.org.requests.slice(from).filter((one) => one.method === 'PATCH' && /systemforms/.test(one.path) && one.body && one.body.formxml).at(-1).body.formxml;
    for (const xml of [body, at.xml()]) assert.deepEqual(has(xml, 'description="Theirs"', 'description="General"', 'cnf_phone', 'celllabelposition="Left"', 'description="Extra"', 'description="Note to all"', 'cnf_branchid', 'cnf_budget'), [false, true, false, true, true, true, false, true]);
    assert.deepEqual([at.records(), at.org.unpublished()], [[], []]);
  }
});

test('a field another maker put into another section is said as moved, and the approved build does what the stop says', async () => {
  const at = await desk();
  const moved = ({ formxml }) => {
    const row = /<row>(?:(?!<\/row>).)*datafieldname="cnf_note"(?:(?!<\/row>).)*<\/row>/.exec(formxml)[0];
    const theirs = row.replace(/(<labels><label description=")[^"]*/, '$1Their note');
    assert.notEqual(theirs, row);
    return { formxml: formxml.replace(row, '').replace('</sections>', () => `<section name="theirs" id="{11111111-1111-4111-8111-111111111111}" showlabel="true" columns="1"><labels><label description="Extra" languagecode="1033" /></labels><rows>${theirs}</rows></section></sections>`) };
  };
  at.meet(FORM, at.theirs.form(moved));
  refused(await at.build(spec(WIDER)));
  const stop = await at.build(spec(WIDER));
  const key = asks(at, stop, /\n {2}- the field cnf_note: moved there from the section "Main" to the section "Extra" and changed \((?:[^\n]*, )?its label from "note" to "Their note"[^\n]*\), this build would move it back/);
  const said = stop.message.split('\n  - ').find((one) => one.startsWith('the field cnf_note'));
  assert.doesNotMatch(stop.message, /cnf_note in the section|control\.label|label 1033/);
  const removed = () => at.warned().filter((line) => /removed the now-empty section 'theirs'/.test(line)).length;
  assert.equal(removed(), 0, 'nothing was saved, so nothing is said as done');
  assert.equal(await at.build(spec(WIDER), { authorizedOverwrite: [key] }), null);
  const main = /<section(?:(?!<\/section>).)*description="Main"(?:(?!<\/section>).)*<\/section>/.exec(at.xml())[0];
  assert.deepEqual(has(main, 'datafieldname="cnf_note"', 'datafieldname="cnf_budget"'), [true, true]);
  // Their caption is kept unless the list says that it is replaced.
  assert.deepEqual([at.xml().includes('description="Their note"'), removed()], [/ and keep [^\n]*its label "Their note"/.test(said), 1], said);
  // The section is theirs, and as the list says: gone with what was in it, or there.
  const line = stop.message.split('\n  - ').find((one) => one.startsWith('the section "Extra"'));
  assert.ok(line, stop.message);
  assert.equal(at.xml().includes('description="Extra"'), !/this build would take it out$/.test(line), line);
});

test('where the organization has several languages, the stop that lists a label does not promise that the app will show it', async () => {
  const SAID = /there Dataverse can go on showing the label a part had before, although this build saves and publishes the one that is listed\. Look at it in the app afterwards\.\n {2}- /;
  const renamed = ({ formxml }) => ({ formxml: formxml.replace('description="General"', 'description="Theirs"') });
  for (const [languages, change, told] of [[[1033, 1036], renamed, true], [[1033], renamed, false], [[1033, 1036], turned, false]]) {
    const at = await desk();
    at.org.pageServer.languages.provisioned.splice(0, Infinity, ...languages);
    at.meet(FORM, at.theirs.form(change));
    refused(await at.build(spec(WIDER)));
    const stop = await at.build(spec(WIDER));
    asks(at, stop);
    assert.equal(SAID.test(stop.message), told, stop.message);
  }
});

test('fields this build takes off a form nobody has touched are not laid to anybody', async () => {
  const at = await desk(spec(WIDER));
  const stop = await at.build(spec());
  assert.match(stop.message, /removes field\(s\): cnf_budget$/);
  // Nor is one that was there already, where another was added meanwhile.
  at.meet(FORM, at.theirs.form(turned));
  refused(await at.build(spec({ fields: ['cnf_name', 'cnf_note', 'cnf_budget', 'cnf_phone'] })));
  assert.match((await at.build(spec())).message, /removes field\(s\): cnf_budget$/);
});

test('a table held for a form that is not there any more is published once the forms are done', async () => {
  const at = await desk();
  at.meet(FORM, at.theirs.form(turned));
  refused(await at.build(spec(WIDER)));
  at.org.rowsOf('systemforms').delete(at.id('systemforms', 'Loan desk'));
  assert.equal(await at.build(spec({ ...WIDER, view: { description: 'Ours.' } }), { publish: false }), null);
  assert.deepEqual([at.view().description, at.org.unpublished().filter((one) => /savedquer/.test(JSON.stringify(one)))], ['Ours.', []]);
});

test('a table that waits is sent by no way of publishing, and by the next one that is asked once it waits no more', async () => {
  const { createTablePublication } = require(path.join(PLUGIN_ROOT, 'engine', 'build', 'writer', 'publication.js'));
  const [sent, waiting] = [[], new Set(['a_loan'])];
  const publication = createTablePublication({ provision: { publishArtifact: async (type, id) => { sent.push(`${type} ${id}`); return { type, id, shipped: true, publish: { kind: 'submitted' } }; } }, runner: {}, warn: () => {},
    managedTables: { flush: async (tables) => { sent.push(...tables); return { published: [...tables], withheld: [] }; } }, waits: (table) => waiting.has(table) });
  assert.equal((await publication.one('view', '1', 'A_Loan', 'view One', {})).publish.error.code, 'publication-withheld');
  assert.deepEqual(await publication.managed(['A_Loan'], {}), { published: [], withheld: ['a_loan'] });
  assert.deepEqual(await publication.managed(['a_loan', 'a_branch'], {}), { published: ['a_branch'], withheld: ['a_loan'] });
  assert.deepEqual(sent, ['a_branch']);
  waiting.clear();
  await publication.sendHeldBack();
  assert.deepEqual(sent, ['a_branch', 'a_loan']);
  await publication.sendHeldBack();
  assert.deepEqual(sent.length, 2, 'and not once more');
});

test('a label somebody changed that the spec writes again is said so, not as kept', async () => {
  const at = await desk();
  const renamed = ({ formxml }) => { const next = formxml.replace('description="General"', 'description="Theirs"'); assert.notEqual(next, formxml); return { formxml: next }; };
  at.meet(FORM, at.theirs.form(renamed));
  refused(await at.build(spec(WIDER)));
  const stop = await at.build(spec(WIDER));
  const key = asks(at, stop, /\n {2}- the tab "General": its label: changed there from "General" to "Theirs", this build would save "General"/);
  assert.doesNotMatch(stop.message, /"Theirs", this build keeps it so/);
  assert.equal(await at.build(spec(WIDER), { authorizedOverwrite: [key] }), null);
  assert.deepEqual(has(at.xml(), 'description="Theirs"', 'description="General"'), [false, true]);
});

test('a form nobody has changed after all is built without a question, and what the spec no longer has of the edit is said', async () => {
  const at = await desk();
  const before = at.xml();
  at.meet(FORM, at.theirs.form(turned));
  refused(await at.build(spec({ ...WIDER, more: { events: [ONLOAD] } })));
  await at.theirs.form(() => ({ formxml: before }))();
  assert.equal(await at.build(spec({ ...WIDER, more: { events: [ONLOAD] } })), null);
  assert.deepEqual([has(at.xml(), 'cnf_budget', 'functionName="open"'), at.records(), at.org.unpublished(), at.dropped()], [[true, true], [], [], []]);

  const other = await desk();
  const was = other.xml();
  other.meet(FORM, other.theirs.form(turned));
  refused(await other.build(spec({ more: { description: 'Ours.' } })));
  await other.theirs.form(() => ({ formxml: was }))();
  assert.equal(await other.build(spec({ more: { events: [ONLOAD] } })), null);
  assert.deepEqual([has(other.xml(), 'functionName="open"'), other.records()], [[true], []]);
  assert.match(other.dropped().join(), /^The form "Loan desk": .*\n {2}- the form: its description: "Ours\." in the edit that was not saved \(before: nothing\)$/);
});

test('a save that was made and whose answer was lost: the same command again takes it as made, and publishes it', async () => {
  for (const [which, more] of [...SAVES, COLUMNS]) {
    const at = await desk();
    at.lose(which);
    const stop = await at.build(spec(more));
    assert.ok(stop, 'the build cannot know that the save was made');
    assert.ok(at.org.unpublished().length > 0);
    const saved = which === FORM ? at.xml() : at.view().layoutxml;
    at.meet(which, () => { throw new Error('it is there already'); });
    assert.equal(await at.build(spec(more)), null, JSON.stringify(more));
    assert.equal(which === FORM ? at.xml() : at.view().layoutxml, saved);
    assert.deepEqual([at.records(), at.org.unpublished(), at.dropped()], [[], [], []]);
  }
});

test('a save whose XML the service stores in another spelling is known as this build\'s own all the same', async () => {
  const at = await desk();
  at.lose(FORM);
  assert.ok(await at.build(spec({ ...WIDER, label: "Kim's <own> & \"all\"" })));
  assert.match(at.xml(), /description="Kim's &lt;own/);
  // The lost answer is said of the form and the wait of the table, each in its own words.
  const [told, ...more] = at.warned().filter((line) => /^table cnf_loan was not published/.test(line));
  assert.deepEqual(more, []);
  assert.match(told, /^table cnf_loan was not published: a form of cnf_loan waits to be settled \(see the stop\), .*the build that settles it publishes the table\. Also refused or of unknown outcome there: form [0-9a-f-]{36} \(PUSH_OUTCOME_UNKNOWN/);
  assert.equal(await at.build(spec({ ...WIDER, label: "Kim's <own> & \"all\"" })), null);
  assert.deepEqual([at.records(), at.org.unpublished(), at.dropped()], [[], [], []]);
});

test('a folder that does not say what was sent: a save that only changed the description is known by the form itself, any other is asked about', async () => {
  for (const [more, asked] of [[{ more: { description: 'Ours.' } }, false], [WIDER, true]]) {
    const at = await desk();
    at.lose(FORM);
    assert.ok(await at.build(spec(more)));
    for (const name of at.records()) fs.unlinkSync(path.join(at.folder, 'save-conflicts', name));
    const stop = await at.build(spec(more));
    // Nobody else was there, and the stop does not say so: the field is the one the ended build had put in.
    if (asked) { asks(at, stop, /\n {2}- the field cnf_budget in the section "Main": added there, as the earlier edit that was not confirmed has it, this build keeps it so/, /PUBLISHES it\. No change of anybody else is seen there, but it is not known for certain what the earlier save sent\./); assert.doesNotMatch(stop.message, /someone else/); } else assert.deepEqual([stop, at.form().description, at.records(), at.org.unpublished()], [null, 'Ours.', [], []]);
  }
});

test('a save of a form that never arrived is made by the next run, without a question', async () => {
  const at = await desk();
  at.meet(FORM, () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); });
  assert.ok(await at.build(spec(WIDER)));
  assert.deepEqual(has(at.xml(), 'cnf_budget'), [false]);
  assert.equal(await at.build(spec(WIDER)), null);
  assert.deepEqual([has(at.xml(), 'cnf_budget'), at.records(), at.org.unpublished(), at.dropped()], [[true], [], [], []]);
});

test('somebody changed a form after a save whose answer was lost: asked about, whatever they changed', async () => {
  const closed = ({ formxml }) => ({ formxml: formxml.replace('expanded="true"', 'expanded="false"') });
  for (const [change, line] of [[turned, /its header\.celllabelposition: changed there from "Top" to "Left", this build keeps it so/], [closed, /the tab "General": its expanded: changed there from true to false, this build would save true/]]) {
    const at = await desk();
    at.lose(FORM, at.theirs.form(change));
    assert.ok(await at.build(spec(WIDER)));
    const key = asks(at, await at.build(spec(WIDER)), line, /\n {2}- the field cnf_budget .*added there/);
    assert.equal(await at.build(spec(WIDER), { authorizedOverwrite: [key] }), null);
    assert.deepEqual([has(at.xml(), 'cnf_budget'), at.records(), at.org.unpublished()], [[true], [], []]);
  }
});

test('an approval is good for the spec it was given for, and for nothing else', async () => {
  const silent = { ...ONLOAD, enabled: false };
  const loud = { ...ONLOAD, enabled: true, parameters: '"fast"' };
  const at = await desk(spec({ more: { events: [silent] } }));
  at.meet(FORM, at.theirs.form(unwired));
  refused(await at.build(spec({ ...WIDER, more: { events: [silent] } })));
  const key = asks(at, await at.build(spec({ ...WIDER, more: { events: [silent] } })), /- the handler open \(cnf_\/desk\.js\) in the event onload: taken out there, this build puts it back if the spec has it/);
  const other = asks(at, await at.build(spec({ ...WIDER, more: { events: [loud] } }), { authorizedOverwrite: [key] }));
  assert.notEqual(other, key);
  assert.deepEqual(has(at.xml(), 'cnf_budget', 'functionName="open"'), [false, false]);
  assert.equal(await at.build(spec({ ...WIDER, more: { events: [loud] } }), { authorizedOverwrite: [other] }), null);
  assert.deepEqual([has(at.xml(), 'cnf_budget', 'functionName="open"', 'enabled="false"'), at.records()], [[true, true, false], []]);

  // A view in the same way.
  const view = await desk();
  const gone = ({ layoutxml }) => ({ layoutxml: layoutxml.replace(/<cell name="cnf_note"[^>]*\/>/, '') });
  view.meet(VIEW, view.theirs.view(gone));
  refused(await view.build(spec(COLUMNS[1])));
  const given = keyOf(await view.build(spec(COLUMNS[1])));
  const again = await view.build(spec({ view: { columns: ['cnf_name', 'cnf_note', 'cnf_phone', 'cnf_budget'] } }), { authorizedOverwrite: [given] });
  assert.equal(again && again.code, 'save-conflict', again && again.stack);
  assert.notEqual(keyOf(again), given);
});

test('a hand edit of the folder that no name tells apart is never dropped without a word', async () => {
  const sectionOf = (copy) => copy.tabs[0].columns[0].sections[0];
  for (const edit of [
    // Another id for a control that was there.
    (copy) => { sectionOf(copy).rows[0].cells[0].control.id = 'renamed_by_hand'; },
    // Two cells of one field without an id, in rows of their own, put beside each other.
    (copy) => { const { rows } = sectionOf(copy); const cells = rows.slice(0, 2).map((row) => row.cells[0]); rows.splice(0, 2, { ...rows[0], cells }); },
  ]) {
    const at = await desk();
    if (!/renamed/.test(String(edit))) {
      await at.theirs.form(({ formxml }) => ({ formxml: formxml.replace(/<cell [^>]*id="[^"]*"/g, (cell) => cell.replace(/ id="[^"]*"/, '')).replaceAll('datafieldname="cnf_note"', 'datafieldname="cnf_name"') }))();
    }
    const file = path.join(at.folder, 'forms', `${at.id('systemforms', 'Loan desk')}.json`);
    const plain = spec(/renamed/.test(String(edit)) ? {} : { fields: ['cnf_name'], more: { prune: false } });
    if (!/renamed/.test(String(edit))) assert.equal(await at.build(plain), null);
    const copy = JSON.parse(fs.readFileSync(file, 'utf8'));
    edit(copy);
    fs.writeFileSync(file, JSON.stringify(copy, null, 2));
    await at.theirs.form(turned)();
    asks(at, await at.build(plain), /celllabelposition/, /in the edit that was not saved/);
    assert.equal(at.records().length, 1);
  }
});
test('a run that ended after it had moved the edited copy away and before it read the server\'s: the next one reads it, and finishes', async () => {
  for (const [which, folder, more] of [[FORM, 'forms', { fields: ['cnf_name', 'cnf_note', 'cnf_budget'] }], [FORM, 'forms', { more: { description: 'Ours.', prune: false } }], [VIEW, 'views', { view: { columns: ['cnf_name', 'cnf_note', 'cnf_phone'] } }]]) {
    const at = await desk();
    at.meet(which, which === FORM ? at.theirs.form(turned) : at.theirs.view(() => ({ description: 'Theirs.' })));
    refused(await at.build(spec(more)));
    fs.unlinkSync(path.join(at.folder, folder, `${which === FORM ? at.id('systemforms', 'Loan desk') : at.id('savedqueries', 'Open loans')}.json`));
    const stop = await at.build(spec(more));
    if (which === FORM) assert.equal(await at.build(spec(more), { authorizedOverwrite: [asks(at, stop)] }), null); else assert.equal(stop, null, stop && stop.stack);
    assert.deepEqual(at.records(), []);
  }
});

test('what somebody took off a form or a view stays off until this very change is approved', async () => {
  for (const [which, what, more, gone, back] of [
    [FORM, /- the field cnf_note in the section "Main": taken out there, this build would save it again/, WIDER, without('cnf_note'), (at) => has(at.xml(), 'datafieldname="cnf_note"', 'datafieldname="cnf_budget"')],
    [VIEW, /- the column cnf_note: taken out there \(it was in the view\), this build would save it again, in the view/, COLUMNS[1], ({ layoutxml }) => ({ layoutxml: layoutxml.replace(/<cell name="cnf_note"[^>]*\/>/, '') }), (at) => has(at.view().layoutxml, 'cnf_note', 'cnf_phone')],
  ]) {
    const at = await desk();
    at.meet(which, which === FORM ? at.theirs.form(gone) : at.theirs.view(gone));
    refused(await at.build(spec(more)));
    const stop = await at.build(spec(more));
    assert.equal(stop.code, 'save-conflict', stop.stack);
    assert.match(stop.message, what);
    assert.deepEqual(back(at), [false, false], 'nothing was saved');
    // The same command again: the same stop, and no edit of the stopped run is held against it.
    const again = await at.build(spec(more));
    assert.deepEqual([again.code, keyOf(again), at.records().length], ['save-conflict', keyOf(stop), 1]);
    assert.equal(await at.build(spec(more), { authorizedOverwrite: [keyOf(stop)] }), null);
    assert.deepEqual([back(at), at.records(), at.org.unpublished()], [[true, true], [], []]);
  }
});

test('a handler somebody took out stops the build before the layout is saved, and one approval is good for every save of the run', async () => {
  const at = await desk(spec({ more: { events: [ONLOAD] } }));
  const wired = spec({ ...WIDER, more: { events: [ONLOAD, ONSAVE], description: 'Ours.' } });
  at.meet(FORM, at.theirs.form(unwired));
  refused(await at.build(wired));
  let stop;
  for (const publish of [true, false]) {
    stop = await at.build(wired, { publish });
    asks(at, stop, /- the handler open \(cnf_\/desk\.js\) in the event onload: taken out there, this build puts it back if the spec has it/);
    assert.deepEqual([...has(at.xml(), 'cnf_budget', 'functionName="open"', 'functionName="keep"'), at.org.unpublished().filter(isForm)], [false, false, false, []]);
  }
  assert.equal(await at.build(wired, { authorizedOverwrite: [keyOf(stop)] }), null);
  assert.deepEqual([...has(at.xml(), 'cnf_budget', 'functionName="open"', 'functionName="keep"'), at.form().description, at.records()], [true, true, true, 'Ours.', []]);
});
/** What a folder of 2.31.1 or 2.32.0 holds: the edited copy, as it stood when the save was refused, and no record. */
const left = (at) => { const copy = makeTempDir('save-conflict-left-'); return { take: () => fs.cpSync(at.folder, copy, { recursive: true, filter: (file) => !file.endsWith('.lock') }), put: () => { fs.rmSync(at.folder, { recursive: true, force: true }); fs.cpSync(copy, at.folder, { recursive: true }); } }; };

test('a folder an older version left behind is taken in the same way, whichever save it stopped at', async () => {
  for (const [which, more] of [[FORM, { fields: ['cnf_name', 'cnf_note', 'cnf_budget'] }], [FORM, { more: { description: 'Ours.' } }], [FORM, { more: { events: [ONLOAD] } }], [VIEW, { view: { columns: ['cnf_name', 'cnf_note', 'cnf_phone'] } }]]) {
    const at = await desk();
    const old = left(at);
    at.meet(which, which === FORM ? at.theirs.form(turned) : at.theirs.view(() => ({ description: 'Theirs.' })), old.take);
    refused(await at.build(spec(more)));
    old.put();
    assert.deepEqual(at.records(), []);
    const stop = await at.build(spec(more));
    if (which === FORM) assert.equal(await at.build(spec(more), { authorizedOverwrite: [asks(at, stop)] }), null); else assert.equal(stop, null, JSON.stringify(more));
    assert.deepEqual(at.records(), []);
    if (which === FORM) assert.match(at.xml(), /celllabelposition="Left"/);  }
});

test('what an unsaved edit had that the spec does not have is listed too, in every run', async () => {
  // `prune: false`: nothing before the build reads such a form.
  for (const more of [{}, { prune: false }]) {
    const at = await desk(spec({ more }));
    const file = path.join(at.folder, 'forms', `${at.id('systemforms', 'Loan desk')}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), description: 'By hand.' }, null, 2));
    await at.theirs.form(turned)();
    for (let run = 0; run < 2; run++) {
      const key = asks(at, await at.build(spec({ ...WIDER, more })), /\n {2}- the form: its description: "By hand\." in the edit that was not saved \(before: nothing\)$/);
      assert.deepEqual([has(at.xml(), 'cnf_budget'), at.records().length], [[false], 1]);
      if (run) assert.equal(await at.build(spec({ ...WIDER, more }), { authorizedOverwrite: [key] }), null);
    }
    assert.deepEqual([has(at.xml(), 'cnf_budget', 'celllabelposition="Left"'), at.form().description || null, at.records()], [[true, true], null, []]);
  }
});
test('a view or a form with "reconcile": "declared" is not built over a change that waits for it', async () => {
  for (const [which, more, declared, said] of [
    [VIEW, { view: { columns: ['cnf_name', 'cnf_note', 'cnf_phone'] } }, { view: { columns: ['cnf_name', 'cnf_note', 'cnf_phone'], reconcile: 'declared' } }, /out of the view "cnf_loan\/Open loans"/],
    [FORM, { fields: ['cnf_name', 'cnf_note', 'cnf_budget'] }, { fields: ['cnf_name', 'cnf_note', 'cnf_budget'], more: { reconcile: 'declared' } }, /out of the form "Loan desk"/],
  ]) {
    const at = await desk();
    at.meet(which, which === FORM ? at.theirs.form(turned) : at.theirs.view(() => ({ description: 'Theirs.' })));
    refused(await at.build(spec(more)));
    const stop = await at.build(spec(declared));
    assert.match(String(stop && stop.message), /Take "reconcile": "declared" out of the/, stop && stop.stack);
    assert.match(stop.message, said);
    assert.equal(at.records().length, 1);
    const next = await at.build(spec(more));
    if (which === FORM) assert.equal(await at.build(spec(more), { authorizedOverwrite: [asks(at, next)] }), null); else assert.equal(next, null);
    assert.deepEqual(at.records(), []);
  }
});

test('a view two apps of the folder show is settled by whichever of them is built next, and one that leaves the spec is left alone', async () => {
  // The table's own default view: the one whose columns are written where no spec has the view.
  const at = await desk(spec({ view: { name: 'Active Loans' } }), 'Active Loans');
  const wider = { view: { name: 'Active Loans', columns: ['cnf_name', 'cnf_note', 'cnf_phone'] } };
  at.meet(VIEW, at.theirs.view(({ layoutxml }) => ({ layoutxml: layoutxml.replace(/(name="cnf_note" width=)"\d+"/, '$1"333"') })));
  refused(await at.build(spec(wider)));
  // The spec has the view no more, and the columns of the default views are written for this table now.
  const gone = spec();
  delete gone.views;
  delete gone.entities[1].enrichDefaultViews;
  assert.equal(await at.build(gone), null);
  assert.deepEqual([at.records().length, /width="333"/.test(at.view().layoutxml), /cnf_phone/.test(at.view().layoutxml)], [1, true, false]);
  const second = spec({ ...wider, app: { name: 'Second desk', uniqueName: 'cnf_second' } });
  assert.equal(await at.build(second), null);
  assert.deepEqual([at.records(), /width="333"/.test(at.view().layoutxml), /cnf_phone/.test(at.view().layoutxml)], [[], true, true]);
});

test('the base of a form is the state the server gave, whatever a run put in, took out or moved', async () => {
  const at = await desk(spec({ fields: ['cnf_name', 'cnf_note', 'cnf_budget', 'cnf_phone'], more: { events: [ONLOAD, ONSAVE] } }));
  const httpClient = createAzHttpClient(at.org.origin, { getToken: () => 'token', request: (sent) => at.org.request(sent), sleep: async () => {} });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(at.folder), instanceUrl: at.org.origin, httpClient, languageCode: 1033 });
  const id = at.id('systemforms', 'Loan desk');
  const file = path.join(at.folder, 'forms', `${id}.json`);
  await sdk.fetchArtifact('form', id, { overwrite: true });
  const base = JSON.parse(fs.readFileSync(file, 'utf8'));
  let seed = 3;
  const draw = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const lists = (value, found = []) => { if (Array.isArray(value)) found.push(value); if (value && typeof value === 'object') for (const part of Object.values(value)) lists(part, found); return found; };
  for (let i = 0; i < 200; i++) {
    const copy = structuredClone(base);
    for (let n = 1 + draw(4); n > 0; n--) {
      const all = lists(copy);
      const list = all[draw(all.length)];
      const what = draw(4);
      if (what === 0) list.splice(draw(list.length + 1), 0, ...Array.from({ length: 1 + draw(3) }, () => structuredClone(list[0] === undefined ? { cells: [] } : list[draw(list.length)])));
      else if (what === 1) list.splice(draw(list.length + 1), 1 + draw(3));
      else if (what === 2) list.reverse();
      else copy.description = `d${draw(9)}`;
    }
    fs.writeFileSync(file, JSON.stringify(copy, null, 2));
    const { changes } = await sdk.diffArtifact('form', id);
    assert.deepEqual(baseOf(copy, changes), base, `case ${i}`);
  }
});
