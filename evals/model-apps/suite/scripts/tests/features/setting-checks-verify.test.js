'use strict'; // @test area=features layer=unit kind=behaviour
// What verify says of a button, a view, a form, a link, a table and a column that is there and is otherwise than the App Spec states it
// (engine/verify/setting-checks.js): always a warning, only for what the spec states, and never from an answer that leaves it open.
// build/setting-checks-command.test.js has the same over the build and the verify command.
const test = require('node:test');
const assert = require('node:assert/strict');
const ENGINE = '../../../../../../plugins/model-apps/engine';
const { createSeen, settingChecks } = require(`${ENGINE}/verify/setting-checks.js`);
const { VERIFY_CHECK_KINDS } = require(`${ENGINE}/contract/result-registries.js`);

const ROLE = '11111111-1111-4111-8111-111111111111';
const [VIEW, FORM] = ['22222222-2222-4222-8222-2222222222a1', '22222222-2222-4222-8222-2222222222b2'];
const LIB = 'new_lib.js';
const button = (label, fn, more) => ({ entity: 'new_Ticket', label, library: LIB, function: fn, ...more });
const spec = () => ({
  entities: [{
    schemaName: 'new_Ticket', quickCreate: true, primaryAttribute: { schemaName: 'new_name' },
    columns: [{ schemaName: 'new_price', type: 'Money', required: true }, { schemaName: 'new_note', type: 'Text', required: 'recommended' }, { schemaName: 'new_rate', type: 'Integer', required: false, isValidForUpdate: false, isValidForCreate: true }, { schemaName: 'new_free', type: 'Text' }],
  }],
  commands: [button('Escalate', 'App.escalate'), { entity: 'new_Ticket', label: 'More', type: 'FlyoutAnchor', children: [{ label: 'Close', library: LIB, function: 'App.close' }] }],
  appShell: { areas: [{ groups: [{ subAreas: [{ entity: 'new_ticket' }, { title: 'Help', url: 'https://contoso.example/help' }] }] }] },
});
const column = (logicalName, level, more) => ({ logicalName, requiredLevel: { Value: level, CanBeChanged: true }, isValidForCreate: true, isValidForRead: true, isValidForUpdate: true, customizable: true, ...more });
const row = (type, label, fn, file = LIB) => ({ appactionid: label, type, buttonlabeltext: label, onclickeventjavascriptfunctionname: fn, OnClickEventJavaScriptWebResourceId: fn && { name: file } });
const bar = (...rows) => ({ rows });
const formXml = (conditions = `<DisplayConditions Order="0" FallbackForm="true"><Role Id="{${ROLE.toUpperCase()}}" /></DisplayConditions>`) => `<form><tabs />${conditions}</form>`;
const ROLES = { personas: ['Agent'], fallbackForm: true };
const SITEMAP = '<SiteMap><Area><Group><SubArea Id="a" Entity="new_ticket" /><SubArea Id="b" Url="https://contoso.example/help" /></Group></Area></SiteMap>';
// What a pass has read of an app that is as the spec states it.
function healthy() {
  const seen = createSeen();
  seen.columns.set('new_ticket', { rows: [column('new_price', 'ApplicationRequired'), column('new_note', 'Recommended'), column('new_rate', 'None', { isValidForUpdate: false }), column('new_free', 'ApplicationRequired', { isValidForCreate: false })] });
  seen.bars.set('new_ticket', bar(row(0, 'Escalate', 'App.escalate'), row(1, 'More', null), row(0, 'Close', 'App.close')));
  seen.quickCreate.set('new_ticket', { on: true });
  seen.views.push({ entity: 'new_ticket', name: 'Open', id: VIEW });
  seen.viewStates.set(VIEW, { active: 0 });
  seen.formStates.set(FORM, { active: 1 });
  seen.forms.push({ entity: 'new_ticket', name: 'Ticket', id: `{${FORM.toUpperCase()}}`, xml: formXml(), form: { securityRoles: ROLES } });
  seen.roles.set('agent', { roleid: ROLE });
  seen.sitemap = SITEMAP;
  return seen;
}
const judge = (change = () => {}, { of = spec() } = {}) => {
  const seen = healthy();
  change(seen, of);
  const { checks, unverified } = settingChecks(of, seen);
  for (const check of checks) assert.deepEqual([check.present, check.detail, VERIFY_CHECK_KINDS.includes(check.kind)], [true, '', true]);
  return { said: checks.map(({ kind, name, warning }) => [`${kind}:${name}`, warning]), open: unverified };
};
const NOTHING = { said: [], open: [] };
const only = (out, name, words) => {
  assert.deepEqual(out.open, []);
  assert.deepEqual(out.said.map(([at]) => at), [name]);
  assert.match(out.said[0][1], words);
};

test('an app that is as the spec states it gets no word', () => {
  assert.deepEqual(judge(), NOTHING);
});

// Each difference by itself: [what, the change, the check, its words, whether a build leaves it].
const columnOf = (seen, name) => seen.columns.get('new_ticket').rows.find((c) => c.logicalName === name);
const LEFT = /a build does not (change a command bar that is there|switch it on): .*in Power Apps$/;
const BACK = /the next build (sets it back|switches it on|puts it in\. Where that takes another entry out, the build stops first and writes nothing until it is run with --allow-destructive, and what else it would set back waits with it)$/;
const DIFFERENCES = [
  ['a button is gone', (s) => s.bars.get('new_ticket').rows.shift(), 'command-button:new_ticket.Escalate', /^no button calls App\.escalate; /, true],
  ['a button of a flyout is gone', (s) => s.bars.get('new_ticket').rows.pop(), 'command-button:new_ticket.Close', /^no button calls App\.close; /, true],
  ['a button calls another function', (s) => { s.bars.get('new_ticket').rows[0].onclickeventjavascriptfunctionname = 'App.other'; }, 'command-button:new_ticket.Escalate', /^it calls App\.other, and the App Spec has App\.escalate; /, true],
  ['a button takes its function from another script file', (s) => { s.bars.get('new_ticket').rows[0] = row(0, 'Escalate', 'App.escalate', 'new_old.js'); }, 'command-button:new_ticket.Escalate', /^the button that calls App\.escalate takes it from new_old\.js, and the App Spec from new_lib\.js; /, true],
  ['a view is switched off', (s) => { s.viewStates.get(VIEW).active = 1; }, 'view-active:new_ticket.Open', /^the view is switched off, so users are not offered it; /, true],
  ['a form is switched off', (s) => { s.formStates.get(FORM).active = 0; }, 'form-active:new_ticket.Ticket', /^the form is switched off, so users are not offered it; /, true],
  ['a form for some roles is for everyone', (s) => { s.forms[0].xml = formXml('<DisplayConditions FallbackForm="true"><Everyone /></DisplayConditions>'); }, 'form-roles:new_ticket.Ticket', /^the form is offered to everyone, and the App Spec offers it to 'Agent'; /],
  ['a form has no conditions at all', (s) => { s.forms[0].xml = formXml(''); }, 'form-roles:new_ticket.Ticket', /^the form is offered to everyone/],
  ['a role is missing on a form', (s) => { s.forms[0].xml = formXml().replace(ROLE, ROLE.replace(/1$/, '2')); }, 'form-roles:new_ticket.Ticket', /^the form does not list the role 'Agent'; /],
  ['a role is missing on a form that became the fallback', (s) => { s.forms[0].form = { securityRoles: { ...ROLES, fallbackForm: false } }; s.forms[0].xml = formXml().replace(ROLE, ROLE.replace(/1$/, '2')); }, 'form-roles:new_ticket.Ticket', /^the form does not list the role 'Agent'; the form is the fallback form, which users get when none of their roles has a form of its own; /],
  ['a form is not the fallback any more', (s) => { s.forms[0].xml = formXml().replace('FallbackForm="true"', 'FallbackForm="false"'); }, 'form-roles:new_ticket.Ticket', /^the form is not the fallback/],
  ['a link leads elsewhere', (s) => { s.sitemap = SITEMAP.replace('/help', '/other'); }, 'subarea-link:Help', /^no entry of the navigation leads to https:\/\/contoso\.example\/help; /],
  ['quick create is off', (s) => s.quickCreate.set('new_ticket', { on: false }), 'quick-create:new_Ticket', /^quick create is off for this table, and the App Spec has it on; the next build switches it on$/],
  ['a required column is not', (s) => { columnOf(s, 'new_price').requiredLevel.Value = 'None'; }, 'column-required:new_Ticket.new_price', /^it is not required, and the App Spec has required; /],
  ['a recommended column is required', (s) => { columnOf(s, 'new_note').requiredLevel.Value = 'ApplicationRequired'; }, 'column-required:new_Ticket.new_note', /^it is required, and the App Spec has recommended; /],
  ['a column that is not to be updated can be', (s) => { columnOf(s, 'new_rate').isValidForUpdate = true; }, 'column-allowed:new_Ticket.new_rate', /^update is allowed, and the App Spec does not allow it; /],
  ['a column that is to be created cannot', (s) => { columnOf(s, 'new_rate').isValidForCreate = false; }, 'column-allowed:new_Ticket.new_rate', /^create is not allowed, and the App Spec allows it; /],
];
for (const [what, change, name, words, stays] of DIFFERENCES) {
  test(`${what}: one warning, with what a build does about it`, () => {
    const out = judge(change);
    only(out, name, words);
    assert.match(out.said[0][1], stays ? LEFT : BACK);
  });
}

test('what the spec does not state is not mentioned, and neither is what is there beside it', () => {
  for (const change of [
    (s) => s.bars.get('new_ticket').rows.push(row(0, 'Theirs', 'Their.start')),
    (s) => { s.bars.get('new_ticket').rows[0].buttonlabeltext = 'Eskalieren'; }, // renamed or translated: known by what it calls
    (s) => { s.forms[0].xml = formXml().replace('<Role', '<Role Id="{22222222-2222-4222-8222-222222222222}" /><Role'); },
    (s) => { s.sitemap = SITEMAP.replace('</Group>', '<SubArea Id="c" Url="https://contoso.example/more" /></Group>'); },
    (s, of) => { delete of.entities[0].quickCreate; s.quickCreate.set('new_ticket', { on: false }); },
    (s, of) => { of.entities[0].columns.forEach((c) => { delete c.required; delete c.isValidForUpdate; delete c.isValidForCreate; }); s.columns.get('new_ticket').rows.forEach((c) => { Object.assign(c, { isValidForUpdate: false, isValidForCreate: false }); c.requiredLevel.Value = 'None'; }); },
    (s, of) => { of.commands = []; s.bars.clear(); },
    (s) => { delete s.forms[0].form.securityRoles; s.forms[0].xml = formXml(''); },
  ]) assert.deepEqual(judge(change), NOTHING, String(change));
  const everyone = (xml) => judge((s) => { s.forms[0].form = { securityRoles: { everyone: true } }; s.forms[0].xml = xml; });
  assert.deepEqual(everyone(formXml('')), NOTHING);
  only(everyone(formXml()), 'form-roles:new_ticket.Ticket', /offered to some roles only, and the App Spec offers it to everyone/);
});

test('what no build writes or can change is not mentioned: a lookup, a locked or a Customer column, a level the platform holds, a value an older spec may state', () => {
  for (const change of [
    // A lookup comes from its relationship: a build writes neither setting for one that `columns` names as well.
    (s, of) => { Object.assign(of.entities[0].columns[2], { type: 'Lookup', required: true }); Object.assign(columnOf(s, 'new_rate'), { isValidForUpdate: true }); },
    (s) => { Object.assign(columnOf(s, 'new_rate'), { isValidForUpdate: true, customizable: false }); },
    (s) => { const c = columnOf(s, 'new_price'); c.customizable = false; c.requiredLevel.Value = 'None'; },
    (s, of) => { of.commands[1].type = 'Button'; s.bars.get('new_ticket').rows.splice(1, 2); }, // children of a plain button make nothing
    (s, of) => { delete of.commands[1].type; s.bars.get('new_ticket').rows.splice(1, 2); },
    (s) => { columnOf(s, 'new_price').requiredLevel.Value = 'SystemRequired'; },
    (s) => { Object.assign(columnOf(s, 'new_price').requiredLevel, { Value: 'None', CanBeChanged: false }); },
    (s, of) => { of.entities[0].columns[0].type = 'Customer'; columnOf(s, 'new_price').requiredLevel.Value = 'None'; },
    (s, of) => { of.entities[0].columns[0].required = 'ApplicationRequired'; columnOf(s, 'new_price').requiredLevel.Value = 'None'; },
  ]) assert.deepEqual(judge(change), NOTHING, String(change));
});

test('a thing that is not there and a role that was not found: their own checks say that, not this one', () => {
  for (const change of [
    (s) => s.columns.set('new_ticket', { rows: [] }), (s) => s.columns.clear(), (s) => s.bars.clear(), (s) => s.bars.set('new_ticket', { rows: [] }), (s) => s.quickCreate.clear(),
    (s) => { s.views.length = 0; s.forms.length = 0; }, (s) => { s.forms[0].xml = undefined; }, (s) => { s.sitemap = ''; },
    (s) => { s.roles.clear(); s.forms[0].xml = formXml().replace(ROLE, ROLE.replace(/1$/, '2')); },
  ]) assert.deepEqual(judge(change), NOTHING, String(change));
});

test('an answer that leaves it open is said as not compared, and warns of nothing', () => {
  const WHY = 'the read of its settings: it was answered HTTP 403';
  for (const [change, line] of [
    [(s) => { delete s.bars.get('new_ticket').rows[0].type; }, 'command-button:new_ticket (not compared: its buttons could not be read in full)'],
    [(s) => s.bars.set('new_ticket', { why: WHY }), `command-button:new_ticket (not compared: ${WHY})`],
    [(s) => s.columns.set('new_ticket', { why: WHY }), `column-settings:new_Ticket (not compared: ${WHY})`],
    [(s) => s.quickCreate.set('new_ticket', { why: WHY }), `quick-create:new_Ticket (not compared: ${WHY})`],
    [(s) => s.viewStates.set(VIEW, { why: WHY }), `view-active:new_ticket.Open (not compared: ${WHY})`],
    [(s) => s.formStates.set(FORM, { why: WHY }), `form-active:new_ticket.Ticket (not compared: ${WHY})`],
    [(s) => { s.forms[0].xml = formXml().replace('FallbackForm="true"', 'FallbackForm="yes"'); }, 'form-roles:new_ticket.Ticket (not compared: whether it is the fallback form could not be read)'],
    [(s) => { Object.assign(columnOf(s, 'new_rate'), { isValidForUpdate: true, customizable: undefined }); }, 'column-allowed:new_Ticket.new_rate (not compared: whether a build may change the column could not be read)'],
    [(s) => { s.viewStates.get(VIEW).active = null; }, 'view-active:new_ticket.Open (not compared: whether it is active could not be read)'],
    [(s) => { s.formStates.get(FORM).active = 'yes'; }, 'form-active:new_ticket.Ticket (not compared: whether it is active could not be read)'],
    [(s) => { s.forms[0].xml = '<form><a></form>'; }, 'form-roles:new_ticket.Ticket (not compared: its form XML could not be read as one document)'],
    [(s) => { s.sitemap = '<SiteMap><Area></SiteMap>'; }, 'subarea-link:the navigation (not compared: it could not be read as one document)'],
    [(s) => s.quickCreate.set('new_ticket', {}), 'quick-create:new_Ticket (not compared: whether it is on could not be read)'],
    [(s) => { columnOf(s, 'new_price').requiredLevel = null; }, 'column-required:new_Ticket.new_price (not compared: its required level could not be read)'],
    [(s) => { columnOf(s, 'new_rate').isValidForUpdate = undefined; }, 'column-allowed:new_Ticket.new_rate (not compared: whether update is allowed could not be read)'],
  ]) assert.deepEqual(judge(change), { said: [], open: [line] });
});

test('the level of the primary column is the spec\'s like any other\'s', () => {
  const named = (s, of) => { of.entities[0].primaryAttribute.required = true; s.columns.get('new_ticket').rows.push(column('new_name', 'None')); };
  only(judge(named), 'column-required:new_Ticket.new_name', /^it is not required, and the App Spec has required; the next build sets it back$/);
  assert.deepEqual(judge((s, of) => { named(s, of); columnOf(s, 'new_name').requiredLevel.Value = 'ApplicationRequired'; }), NOTHING);
});

test('the fallback form is read as the XML boolean it is', () => {
  const with_ = (value) => (s) => { s.forms[0].xml = formXml().replace('FallbackForm="true"', `FallbackForm="${value}"`); };
  for (const value of ['1', 'true', 'True']) assert.deepEqual(judge(with_(value)), NOTHING, value);
  for (const value of ['0', 'false']) only(judge(with_(value)), 'form-roles:new_ticket.Ticket', /^the form is not the fallback/);
});

test('two buttons of one function are counted and none is named, and a keyed bar says what a build does about it', () => {
  const twice = { ...spec(), commands: [button('Escalate', 'App.escalate'), button('Escalate now', 'App.escalate')] };
  const one = (s) => s.bars.set('new_ticket', bar(row(0, 'Escalate', 'App.escalate')));
  only(judge(one, { of: twice }), 'command-button:new_ticket.App.escalate', /^1 button of the command bar calls it, and the App Spec has 2 buttons; a build does not change/);
  only(judge((s) => s.bars.set('new_ticket', bar(row(0, 'Theirs', 'Their.start'))), { of: twice }), 'command-button:new_ticket.App.escalate', /^no button of the command bar calls it, and the App Spec has 2 buttons; /);
  assert.deepEqual(judge((s) => { one(s); s.bars.get('new_ticket').rows.push(row(0, 'Escalate now', 'App.escalate')); }, { of: twice }), NOTHING);
  const keyed = { ...spec(), commands: [button('Escalate', 'App.escalate', { key: 'esc' })] };
  only(judge((s) => s.bars.set('new_ticket', bar(row(0, 'Theirs', 'Their.start'))), { of: keyed }), 'command-button:new_ticket.Escalate', /a build adds a button with a key that it has not made yet, and stops on one that was taken away$/);
  // Two buttons with one caption: the one that is left is not taken for the other.
  const alike = { ...spec(), commands: [button('Open', 'App.open'), button('Open', 'App.view')] };
  only(judge((s) => s.bars.set('new_ticket', bar(row(0, 'Open', 'App.view'))), { of: alike }), 'command-button:new_ticket.Open', /^no button calls App\.open; /);
  // One function of two script files: the button that is gone is not said to be called by none.
  const files = { ...spec(), commands: [button('One', 'App.go'), { ...button('Two', 'App.go'), library: 'new_second.js' }] };
  only(judge((s) => s.bars.set('new_ticket', bar(row(0, 'One', 'App.go'))), { of: files }), 'command-button:new_ticket.Two', /^no button calls App\.go from new_second\.js; /);
  files.commands.push({ ...button('Three', 'App.go'), library: 'new_second.js' });
  only(judge((s) => s.bars.set('new_ticket', bar(row(0, 'One', 'App.go'))), { of: files }), 'command-button:new_ticket.App.go', /^no button of the command bar calls it from new_second\.js, and the App Spec has 2 buttons; /);
});
