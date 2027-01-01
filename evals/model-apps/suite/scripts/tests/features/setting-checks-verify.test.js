'use strict'; // @test area=features layer=unit kind=behaviour
// What verify says of a button, a view, a form, a link, a table and a column that is there and is otherwise than the App Spec states it
// (engine/verify/setting-checks.js): always a warning, only for what the spec states, and never from an answer that leaves it open.
// build/setting-checks-command.test.js has the same over the build and the verify command.
const test = require('node:test');
const assert = require('node:assert/strict');
const ENGINE = '../../../../../../plugins/model-apps/engine';
const { createSeen, settingChecks } = require(`${ENGINE}/verify/setting-checks.js`);
const { readVerifyColumns, readCommandRows } = require(`${ENGINE}/verify/setting-reads.js`);
const { VERIFY_CHECK_KINDS } = require(`${ENGINE}/contract/result-registries.js`);

const ROLE = '11111111-1111-4111-8111-111111111111';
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
const bar = (...rows) => ({ rows, whole: true });
const formXml = (conditions = `<DisplayConditions Order="0" FallbackForm="true"><Role Id="{${ROLE.toUpperCase()}}" /></DisplayConditions>`) => `<form><tabs />${conditions}</form>`;
const ROLES = { personas: ['Agent'], fallbackForm: true };
const SITEMAP = '<SiteMap><Area><Group><SubArea Id="a" Entity="new_ticket" /><SubArea Id="b" Url="https://contoso.example/help" /></Group></Area></SiteMap>';
// What a pass has read of an app that is as the spec states it.
function healthy() {
  const seen = createSeen();
  seen.columns.set('new_ticket', [column('new_price', 'ApplicationRequired'), column('new_note', 'Recommended'), column('new_rate', 'None', { isValidForUpdate: false }), column('new_free', 'ApplicationRequired', { isValidForCreate: false })]);
  seen.bars.set('new_ticket', bar(row(0, 'Escalate', 'App.escalate'), row(1, 'More', null), row(0, 'Close', 'App.close')));
  seen.quickCreate.set('new_ticket', true);
  seen.views.push({ entity: 'new_ticket', name: 'Open', active: 0 });
  seen.forms.push({ entity: 'new_ticket', name: 'Ticket', active: 1, xml: formXml(), form: { securityRoles: ROLES } });
  seen.roles.set('agent', { roleid: ROLE });
  seen.sitemap = SITEMAP;
  return seen;
}
const judge = (change = () => {}, { of = spec(), ...opts } = {}) => {
  const seen = healthy();
  change(seen, of);
  const { checks, unverified } = settingChecks(of, seen, opts);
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
  assert.deepEqual(judge(undefined, { insideBuild: true }), NOTHING);
});

// Each difference by itself: [what, the change, the check, its words, whether a build says it of itself].
const columnOf = (seen, name) => seen.columns.get('new_ticket').find((c) => c.logicalName === name);
const LEFT = /a build does not (change a command bar that is there|switch it on): .*in Power Apps$/;
const BACK = /the next build (sets it back|switches it on|puts it in, and asks first where it takes another entry out)$/;
const DIFFERENCES = [
  ['a button is gone', (s) => s.bars.get('new_ticket').rows.shift(), 'command-button:new_ticket.Escalate', /^no button calls App\.escalate; /],
  ['a button of a flyout is gone', (s) => s.bars.get('new_ticket').rows.pop(), 'command-button:new_ticket.Close', /^no button calls App\.close; /],
  ['a button calls another function', (s) => { s.bars.get('new_ticket').rows[0].onclickeventjavascriptfunctionname = 'App.other'; }, 'command-button:new_ticket.Escalate', /^it calls App\.other, and the App Spec has App\.escalate; /],
  ['a button takes its function from another script file', (s) => { s.bars.get('new_ticket').rows[0] = row(0, 'Escalate', 'App.escalate', 'new_old.js'); }, 'command-button:new_ticket.Escalate', /^the button that calls App\.escalate takes it from new_old\.js, and the App Spec from new_lib\.js; /],
  ['a view is switched off', (s) => { s.views[0].active = 1; }, 'view-active:new_ticket.Open', /^the view is switched off, so users are not offered it; /, true],
  ['a form is switched off', (s) => { s.forms[0].active = 0; }, 'form-active:new_ticket.Ticket', /^the form is switched off, so users are not offered it; /, true],
  ['a form for some roles is for everyone', (s) => { s.forms[0].xml = formXml('<DisplayConditions FallbackForm="true"><Everyone /></DisplayConditions>'); }, 'form-roles:new_ticket.Ticket', /^the form is offered to everyone, and the App Spec offers it to 'Agent'; /],
  ['a form has no conditions at all', (s) => { s.forms[0].xml = formXml(''); }, 'form-roles:new_ticket.Ticket', /^the form is offered to everyone/],
  ['a role is missing on a form', (s) => { s.forms[0].xml = formXml().replace(ROLE, ROLE.replace(/1$/, '2')); }, 'form-roles:new_ticket.Ticket', /^users with the role 'Agent' are not offered the form; /],
  ['a form is not the fallback any more', (s) => { s.forms[0].xml = formXml().replace('FallbackForm="true"', 'FallbackForm="false"'); }, 'form-roles:new_ticket.Ticket', /^the form is not the fallback/],
  ['a link leads elsewhere', (s) => { s.sitemap = SITEMAP.replace('/help', '/other'); }, 'subarea-link:Help', /^no entry of the navigation leads to https:\/\/contoso\.example\/help; /],
  ['quick create is off', (s) => s.quickCreate.set('new_ticket', false), 'quick-create:new_Ticket', /^quick create is off for this table, and the App Spec has it on; the next build switches it on$/],
  ['a required column is not', (s) => { columnOf(s, 'new_price').requiredLevel.Value = 'None'; }, 'column-required:new_Ticket.new_price', /^it is not required, and the App Spec has required; /],
  ['a recommended column is required', (s) => { columnOf(s, 'new_note').requiredLevel.Value = 'ApplicationRequired'; }, 'column-required:new_Ticket.new_note', /^it is required, and the App Spec has recommended; /],
  ['a column that is not to be updated can be', (s) => { columnOf(s, 'new_rate').isValidForUpdate = true; }, 'column-allowed:new_Ticket.new_rate', /^update is allowed, and the App Spec does not allow it; /],
  ['a column that is to be created cannot', (s) => { columnOf(s, 'new_rate').isValidForCreate = false; }, 'column-allowed:new_Ticket.new_rate', /^create is not allowed, and the App Spec allows it; /],
];
for (const [what, change, name, words, inBuild] of DIFFERENCES) {
  test(`${what}: one warning, with what a build does about it${inBuild ? '' : '; the build that has just set it says nothing'}`, () => {
    const out = judge(change);
    only(out, name, words);
    assert.match(out.said[0][1], inBuild || name.startsWith('command-button') ? LEFT : BACK);
    assert.deepEqual(judge(change, { insideBuild: true }), inBuild ? out : NOTHING);
  });
}

test('what the spec does not state is not mentioned, and neither is what is there beside it', () => {
  for (const change of [
    (s) => s.bars.get('new_ticket').rows.push(row(0, 'Theirs', 'Their.start')),
    (s) => { s.bars.get('new_ticket').rows[0].buttonlabeltext = 'Eskalieren'; }, // renamed or translated: known by what it calls
    (s) => { s.forms[0].xml = formXml().replace('<Role', '<Role Id="{22222222-2222-4222-8222-222222222222}" /><Role'); },
    (s) => { s.sitemap = SITEMAP.replace('</Group>', '<SubArea Id="c" Url="https://contoso.example/more" /></Group>'); },
    (s, of) => { delete of.entities[0].quickCreate; s.quickCreate.set('new_ticket', false); },
    (s, of) => { of.entities[0].columns.forEach((c) => { delete c.required; delete c.isValidForUpdate; delete c.isValidForCreate; }); s.columns.get('new_ticket').forEach((c) => { Object.assign(c, { isValidForUpdate: false, isValidForCreate: false }); c.requiredLevel.Value = 'None'; }); },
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

test('a thing that is not there, a role that was not found and a reader that was not asked: their own checks say that, not this one', () => {
  for (const change of [
    (s) => s.columns.set('new_ticket', []), (s) => s.columns.clear(), (s) => s.columns.set('new_ticket', ['new_price', 'new_note']), (s) => s.columns.set('new_ticket', [{ logicalName: 'new_price' }]),
    (s) => s.bars.clear(), (s) => s.bars.set('new_ticket', true), (s) => s.quickCreate.clear(), (s) => { s.views.length = 0; s.forms.length = 0; },
    (s) => { s.views[0].active = undefined; s.forms[0].active = undefined; s.forms[0].xml = undefined; }, (s) => { s.sitemap = ''; },
    (s) => { s.roles.clear(); s.forms[0].xml = formXml().replace(ROLE, ROLE.replace(/1$/, '2')); },
  ]) assert.deepEqual(judge(change), NOTHING, String(change));
});

test('an answer that leaves it open is said as not compared, and warns of nothing', () => {
  for (const [change, line] of [
    [(s) => { delete s.bars.get('new_ticket').rows[0].type; }, 'command-button:new_ticket (not compared: its buttons could not be read in full)'],
    [(s) => { s.bars.set('new_ticket', { rows: [row(0, 'Escalate', 'App.escalate')], whole: false }); }, 'command-button:new_ticket (not compared: its buttons could not be read in full)'],
    [(s) => { s.forms[0].xml = formXml().replace('FallbackForm="true"', 'FallbackForm="yes"'); }, 'form-roles:new_ticket.Ticket (not compared: whether it is the fallback form could not be read)'],
    [(s) => { Object.assign(columnOf(s, 'new_rate'), { isValidForUpdate: true, customizable: null }); }, 'column-allowed:new_Ticket.new_rate (not compared: whether a build may change the column could not be read)'],
    [(s) => { s.views[0].active = null; }, 'view-active:new_ticket.Open (not compared: whether it is active could not be read)'],
    [(s) => { s.forms[0].active = 'yes'; }, 'form-active:new_ticket.Ticket (not compared: whether it is active could not be read)'],
    [(s) => { s.forms[0].xml = '<form><a></form>'; }, 'form-roles:new_ticket.Ticket (not compared: its form XML could not be read as one document)'],
    [(s) => { s.sitemap = '<SiteMap><Area></SiteMap>'; }, 'subarea-link:the navigation (not compared: it could not be read as one document)'],
    [(s) => s.quickCreate.set('new_ticket', undefined), 'quick-create:new_Ticket (not compared: whether it is on could not be read)'],
    [(s) => { columnOf(s, 'new_price').requiredLevel = null; }, 'column-required:new_Ticket.new_price (not compared: its required level could not be read)'],
    [(s) => { columnOf(s, 'new_rate').isValidForUpdate = null; }, 'column-allowed:new_Ticket.new_rate (not compared: whether update is allowed could not be read)'],
  ]) assert.deepEqual(judge(change), { said: [], open: [line] });
});

test('the level of the primary column is the spec\'s like any other\'s', () => {
  const named = (s, of) => { of.entities[0].primaryAttribute.required = true; s.columns.get('new_ticket').push(column('new_name', 'None')); };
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
});

test('the two reads answer in one request what the checks need, and a refusal in the words it always had', async () => {
  const asked = [];
  let answer;
  const client = { get: async (path) => { asked.push(path); return typeof answer === 'function' ? answer(path) : answer; }, getAbsolute: async (path) => { asked.push(path); return answer(path); }, apiUrl: (path) => `https://contoso.crm.dynamics.com/api/data/v9.0${path}` };
  answer = { status: 200, body: { value: [{ LogicalName: 'new_price', SchemaName: 'new_Price', DisplayName: { UserLocalizedLabel: { Label: 'Price' } }, AttributeType: 'Money', IsCustomAttribute: true, RequiredLevel: { Value: 'None' }, IsValidForCreate: true, IsValidForRead: true, IsValidForUpdate: false, IsCustomizable: { Value: true, CanBeChanged: true } }, { LogicalName: 'new_bare' }] } };
  assert.deepEqual(await readVerifyColumns(client, 'new_ticket'), [
    { logicalName: 'new_price', schemaName: 'new_Price', displayName: 'Price', attributeType: 'Money', isCustom: true, requiredLevel: { Value: 'None' }, isValidForCreate: true, isValidForRead: true, isValidForUpdate: false, customizable: true },
    { logicalName: 'new_bare', schemaName: 'new_bare', displayName: '', attributeType: 'Unknown', isCustom: false, requiredLevel: null, isValidForCreate: null, isValidForRead: null, isValidForUpdate: null, customizable: null },
  ]);
  assert.equal(asked.length, 1);
  answer = { status: 403, body: { error: { code: '0x80040220', message: 'No access.' } } };
  await assert.rejects(readVerifyColumns(client, 'new_ticket'), (error) => error.code === 'CONNECTION_ERROR' && error.statusCode === 403
    && error.message === "HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='new_ticket')/Attributes: No access.");
  // More rows than one page holds are all read.
  const next = 'https://contoso.crm.dynamics.com/api/data/v9.0/appactions?$skiptoken=1';
  answer = (path) => ({ status: 200, body: /skiptoken/.test(path) ? { value: [row(0, 'Close', 'App.close')] } : { value: [row(0, 'Escalate', 'App.escalate')], '@odata.nextLink': next } });
  assert.equal((await readCommandRows(client, 'New_Ticket')).rows.length, 2);
  answer = { status: 200, body: { value: [] } };
  assert.equal(await readCommandRows(client, 'new_ticket'), false);
});
