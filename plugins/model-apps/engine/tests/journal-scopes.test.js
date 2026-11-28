'use strict';
// The conflict scopes the engine derives for an entry cover every effect of its request, and the table an update or
// delete is said to be on is the table that owns its target. Each case is two runs from different solutions in the
// offline fake: the second must be refused when the first's request changes what the second's would.

const test = require('node:test');
const assert = require('node:assert/strict');
const { FAKE_API } = require('./helpers/fake-dataverse-http.js');
const { ITEM_SET, FORM, id, world, E, admitted } = require('./helpers/fenced-world.js');

const APP = id(700);
const WEB = id(701);
const held = (holder) => (e) => e.code === 'RUN_SCOPE_HELD' && e.holder === holder;
const appDelete = { key: 'app:delete', kind: 'app.delete', op: 'delete', class: 'transactional', request: { method: 'DELETE', path: `/appmodules(${APP})`, ifMatch: null } };
const webCreate = { key: 'web:create', kind: 'webresource.create', op: 'create', class: 'transactional', request: { method: 'POST', path: '/webresourceset', idField: 'webresourceid', id: WEB }, body: { webresourceid: WEB, name: 'cr0f_/x.js' } };
const otherRow = { key: 'other:1', kind: 'row.create', op: 'create', class: 'transactional', request: { method: 'POST', path: '/cr0f_others', set: 'cr0f_others', table: 'cr0f_other', idField: 'cr0f_otherid', id: id(9) }, body: { cr0f_otherid: id(9) } };

test.describe('the scopes of an entry', () => {
  test('an action that adds components to an app holds that app', async () => {
    const w = await world();
    const add = { key: 'app:components', kind: 'app.components.add', op: 'action', class: 'transactional', request: { method: 'POST', path: '/AddAppComponents' }, body: { AppId: APP, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid: FORM }] } };
    await admitted(w, 'run-a', [add]);
    await assert.rejects(admitted(w, 'run-b', [appDelete], { solution: 's2' }), held('run-a'));
  });
  test('a publish holds every component its XML names; an element this engine cannot name is refused', async () => {
    const w = await world();
    const both = { key: 'publish:both', kind: 'publish', op: 'publish', class: 'publish', request: { method: 'POST', path: '/PublishXml' }, body: { ParameterXml: `<importexportxml><entities><entity>cr0f_item</entity></entities><webresources><webresource>{${WEB}}</webresource></webresources></importexportxml>` } };
    await admitted(w, 'run-a', [both]);
    await assert.rejects(admitted(w, 'run-b', [webCreate], { solution: 's2' }), held('run-a'));
    const ribbon = { ...both, key: 'publish:ribbon', body: { ParameterXml: '<importexportxml><entities><entity>cr0f_item</entity></entities><ribbons><ribbon>x</ribbon></ribbons></importexportxml>' } };
    await assert.rejects(admitted(w, 'run-c', [ribbon], { solution: 's3' }), { code: 'RUN_ENTRY_INCOMPLETE' });
  });
  test('an association holds the tables at both of its ends', async () => {
    const w = await world();
    const link = { key: 'link:1', kind: 'association', op: 'action', class: 'transactional', request: { method: 'POST', path: `/${ITEM_SET}(${id(1)})/cr0f_others/$ref`, set: ITEM_SET, table: 'cr0f_item', relatedTable: 'cr0f_other' }, body: { '@odata.id': `${FAKE_API}/cr0f_others(${id(9)})` } };
    await admitted(w, 'run-a', [link]);
    await assert.rejects(admitted(w, 'run-b', [otherRow], { solution: 's2' }), held('run-a'));
  });
  test('an update by id is admitted only on the table that owns its target', async () => {
    const w = await world();
    const elsewhere = { ...E.save(1), request: { ...E.save(1).request, table: 'cr0f_other' } };
    await assert.rejects(admitted(w, 'run-a', [elsewhere]), (e) => e.code === 'RUN_ENTRY_OWNER' && e.entryKey === elsewhere.key);
    const mislabeled = { key: 'upd:1', kind: 'row.update', op: 'update', class: 'transactional', request: { method: 'PATCH', path: `/${ITEM_SET}(${id(1)})`, set: ITEM_SET, table: 'cr0f_other', ifMatch: null }, body: { cr0f_name: 'x' } };
    await assert.rejects(admitted(w, 'run-b', [mislabeled]), (e) => e.code === 'RUN_ENTRY_OWNER' && e.entryKey === 'upd:1');
    // The owner of a target the plan itself creates first is the table of that create; nothing is read for it.
    const made = { key: 'form:made', kind: 'form.create', op: 'create', class: 'transactional', request: { method: 'POST', path: '/systemforms', idField: 'formid', id: id(40) }, body: { formid: id(40), objecttypecode: 'cr0f_item', formxml: '<form/>' } };
    const later = { key: 'form:made:v2', kind: 'form.update', op: 'update', class: 'transactional', request: { method: 'PATCH', path: `/systemforms(${id(40)})`, table: 'cr0f_item', ifMatch: null }, body: { formxml: '<form v="2"/>' } };
    await admitted(w, 'run-c', [made, later], { solution: 's3' });
  });
});
