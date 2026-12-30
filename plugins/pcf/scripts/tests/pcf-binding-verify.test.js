'use strict'; // @test area=features layer=unit kind=behaviour

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  CUSTOM_CONTROL_CLASSID,
  FORMXML_CLIENT_FACTORS,
  parseFormXml,
  findCells,
  describeCell,
  verifyBinding,
} = require('../lib/pcf-binding-verify.js');

const fixtureDir = path.join(__dirname, 'fixtures', 'pcf-formxml');

function xml(name) {
  return fs.readFileSync(path.join(fixtureDir, name), 'utf8');
}

function issueCodes(result) {
  return result.issues.map((issue) => issue.code);
}

function assertIssue(result, code, level) {
  const issue = result.issues.find((item) => item.code === code);
  assert.ok(issue, `${code} missing from ${issueCodes(result).join(', ')}`);
  assert.equal(issue.level, level);
  return issue;
}

test('exports the single custom-control class id and semantic FormXML client factors', () => {
  assert.equal(CUSTOM_CONTROL_CLASSID, '{F9A8A302-114E-466A-B582-6771B2AE0D92}');
  assert.deepEqual(FORMXML_CLIENT_FACTORS, Object.freeze({ phone: '0', tablet: '1', web: '2' }));
});

test('findCells locates candidate cells by column or control id', () => {
  const form = parseFormXml(xml('bound-all-clients.xml'));

  assert.equal(findCells(form, { column: 'new_rating' }).length, 1);
  assert.equal(findCells(form, { controlId: 'new_rating' }).length, 1);
  assert.equal(findCells(form, { column: 'new_missing' }).length, 0);
});

test('describeCell parses fallback, form-factor entries, flat parameters, and exact forControl evidence', () => {
  const form = parseFormXml(xml('field-bound-roundtrip.xml'));
  const [cell] = findCells(form, { column: 'new_contosoprobetext' });

  const described = describeCell(form, cell);

  assert.equal(described.uniqueid, '{36F1D7E1-F372-421F-A11F-0EC7117E3EDE}');
  assert.equal(described.classid, CUSTOM_CONTROL_CLASSID);
  assert.equal(described.isCustomControlCell, true);
  assert.equal(described.forControlExact, true);
  assert.ok(described.entries.some((entry) => entry.id === '{4273EDBD-AC1D-40d3-9FB2-095C621B552D}' && !entry.name));
  assert.deepEqual(
    described.entries.filter((entry) => entry.name === 'new_ContosoProbe.ContosoProbeA').map((entry) => entry.formFactor).sort(),
    ['0', '1', '2'],
  );
  assert.deepEqual(described.entries.find((entry) => entry.formFactor === '2').parameters.sampleProperty, {
    static: false,
    type: undefined,
    value: 'new_contosoprobetext',
  });
});

test('verifyBinding reports a real round-tripped field binding as bound only for proved clients', () => {
  const result = verifyBinding(xml('field-bound-roundtrip.xml'), {
    controlName: 'new_ContosoProbe.ContosoProbeA',
    column: 'new_contosoprobetext',
    clients: ['web', 'phone', 'tablet'],
    parameters: { sampleProperty: { column: 'new_contosoprobetext' } },
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'bound');
  assert.deepEqual(result.issues, []);
});

test('verifyBinding treats undeclared FormXML client factors as errors even when web is bound', () => {
  const result = verifyBinding(xml('bound-web-only.xml'), {
    controlName: 'new_Contoso.Controls.StarRating',
    column: 'new_rating',
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 'error');
  assertIssue(result, 'PCF_BIND_FACTOR_UNDECLARED', 'error');
});

test('verifyBinding checks factor completeness across all declared controls, then requested-client identity', () => {
  const formxml = `<form><tabs><tab><columns><column><sections><section><rows><row>
    <cell><control id="new_rating" classid="{F9A8A302-114E-466A-B582-6771B2AE0D92}" datafieldname="new_rating" uniqueid="{11111111-1111-4111-8111-111111111111}" /></cell>
  </row></rows></section></sections></column></columns></tab></tabs>
  <controlDescriptions>
    <controlDescription forControl="{11111111-1111-4111-8111-111111111111}">
      <customControl id="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}" />
      <customControl formFactor="0" name="MscrmControls.Field.TextBox" />
      <customControl formFactor="1" name="MscrmControls.Field.TextBox" />
      <customControl formFactor="2" name="new_Contoso.Controls.StarRating"><parameters><value>new_rating</value></parameters></customControl>
    </controlDescription>
  </controlDescriptions></form>`;

  const webOnly = verifyBinding(formxml, {
    controlName: 'new_Contoso.Controls.StarRating',
    column: 'new_rating',
    clients: ['web'],
    parameters: { value: { column: 'new_rating' } },
  });
  assert.equal(webOnly.ok, true);
  assert.equal(webOnly.status, 'bound');
  assert.deepEqual(webOnly.issues, []);

  const phoneRequested = verifyBinding(formxml, {
    controlName: 'new_Contoso.Controls.StarRating',
    column: 'new_rating',
    clients: ['phone'],
  });
  assert.equal(phoneRequested.status, 'error');
  assertIssue(phoneRequested, 'PCF_BIND_CLIENT_MISSING', 'error');
  assert.equal(issueCodes(phoneRequested).includes('PCF_BIND_FACTOR_UNDECLARED'), false);
});

test('verifyBinding verifies all requested clients and static parameter shape', () => {
  const result = verifyBinding(xml('bound-all-clients.xml'), {
    controlName: 'new_Contoso.Controls.StarRating',
    column: 'new_rating',
    clients: ['web', 'phone', 'tablet'],
    parameters: {
      value: { column: 'new_rating' },
      max: { static: '5', type: 'Whole.None' },
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'bound');
  assert.deepEqual(result.issues, []);
});

test('a static parameter that names a credential is reported by name and presence; the check still compares its value', () => {
  // A key a maker typed into the form designer, as the base64 of a sentence that says what it is.
  const key = Buffer.from('a key planted in a static parameter, not a real one').toString('base64');
  const parameters = `<value>new_rating</value><apiKey static="true" type="SingleLine.Text">${key}</apiKey><emptySecret static="true" type="SingleLine.Text"></emptySecret>`
    + '<max static="true" type="Whole.None">5</max><keyboardShortcut static="true" type="SingleLine.Text">Ctrl+K</keyboardShortcut><tokenColumn>new_token</tokenColumn>';
  const formxml = `<form><tabs><tab><columns><column><sections><section><rows><row>
    <cell><control id="new_rating" classid="{F9A8A302-114E-466A-B582-6771B2AE0D92}" datafieldname="new_rating" uniqueid="{44444444-4444-4444-8444-444444444444}" /></cell>
  </row></rows></section></sections></column></columns></tab></tabs><controlDescriptions><controlDescription forControl="{44444444-4444-4444-8444-444444444444}">
    <customControl id="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}"><parameters><datafieldname>new_rating</datafieldname></parameters></customControl>
    ${[0, 1, 2].map((factor) => `<customControl formFactor="${factor}" name="new_Contoso.Controls.StarRating"><parameters>${parameters}</parameters></customControl>`).join('')}
  </controlDescription></controlDescriptions></form>`;
  const expected = { controlName: 'new_Contoso.Controls.StarRating', column: 'new_rating', clients: ['web', 'phone', 'tablet'] };

  const result = verifyBinding(formxml, { ...expected, parameters: { apiKey: { static: key, type: 'SingleLine.Text' }, max: { static: '5' } } });
  assert.equal(result.status, 'bound', JSON.stringify(result.issues));
  assert.equal(JSON.stringify(result).includes(key), false, 'the result does not hold the key');
  for (const entry of result.cells[0].description.entries.filter((item) => item.name)) {
    assert.deepEqual(entry.parameters, {
      value: { static: false, type: undefined, value: 'new_rating' },
      apiKey: { static: true, type: 'SingleLine.Text', value: '<redacted>' },
      emptySecret: { static: true, type: 'SingleLine.Text', value: '' },
      max: { static: true, type: 'Whole.None', value: '5' },
      keyboardShortcut: { static: true, type: 'SingleLine.Text', value: 'Ctrl+K' },
      tokenColumn: { static: false, type: undefined, value: 'new_token' },
    }, `formFactor ${entry.formFactor}`);
  }

  // The comparison reads the value itself: another key is a mismatch, reported by the parameter's name alone.
  const mismatch = verifyBinding(formxml, { ...expected, parameters: { apiKey: { static: 'another-key' } } });
  assert.equal(mismatch.status, 'error');
  assertIssue(mismatch, 'PCF_BIND_PARAM_MISMATCH', 'error');
  assert.equal(JSON.stringify(mismatch).includes(key), false);

  // describeCell is what the check reads, and keeps the value.
  const form = parseFormXml(formxml);
  const [cell] = findCells(form, { column: 'new_rating' });
  assert.equal(describeCell(form, cell).entries.at(-1).parameters.apiKey.value, key);

  // Which names say "credential": the one vocabulary (lib/pcf-credentials.js), on both sides.
  const { CREDENTIAL_NAMES, ORDINARY_NAMES } = require('./helpers/planted-credentials.js');
  const others = '<max static="true" type="Whole.None">5</max><keyboardShortcut static="true" type="SingleLine.Text">Ctrl+K</keyboardShortcut>';
  const asElement = (name) => /^[A-Za-z_][\w.-]*$/.test(name);
  for (const [names, credential] of [[CREDENTIAL_NAMES, true], [ORDINARY_NAMES, false]]) {
    for (const name of names.filter(asElement)) {
      const one = verifyBinding(formxml.replaceAll(others, '').replaceAll('apiKey', name), expected);
      const reported = one.cells[0].description.entries.at(-1).parameters[name];
      assert.equal(reported.value, credential ? '<redacted>' : key, name);
    }
  }
});

test('a value held under a credential\'s name is reported by name and presence in every form the result returns it in', () => {
  const key = (n) => Buffer.from(`key ${n} planted in a form, not a real one`).toString('base64');
  // The control's own parameters inside the cell, an attribute, and a data-set with a property-set.
  const formxml = `<form><tabs><tab><columns><column><sections><section><rows><row>
    <cell><control id="new_rating" classid="{F9A8A302-114E-466A-B582-6771B2AE0D92}" datafieldname="new_rating" uniqueid="{44444444-4444-4444-8444-444444444444}" sasToken="${key(1)}" display-name-key="Rating_Title"><parameters><apiKey>${key(2)}</apiKey><signingKeys><part>${key(5)}</part><part>${key(6)}</part></signingKeys><credentials kind="list"><item>${key(7)}</item></credentials><password value="${key(8)}" /><ViewId>{00000000-0000-0000-00AA-000010001004}</ViewId><emptySecret></emptySecret><description-key>Rating_Desc</description-key></parameters></control></cell>
  </row></rows></section></sections></column></columns></tab></tabs><controlDescriptions><controlDescription forControl="{44444444-4444-4444-8444-444444444444}">
    <customControl id="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}"><parameters><datafieldname>new_rating</datafieldname></parameters></customControl>
    ${[0, 1, 2].map((factor) => `<customControl formFactor="${factor}" name="new_Contoso.Controls.StarRating"><parameters><value>new_rating</value><data-set name="records"><apiKey>${key(3)}</apiKey><ViewId>new_view</ViewId><property-set name="email"><column>emailaddress1</column><clientSecret>${key(4)}</clientSecret></property-set></data-set></parameters></customControl>`).join('')}
  </controlDescription></controlDescriptions></form>`;
  const result = verifyBinding(formxml, { controlName: 'new_Contoso.Controls.StarRating', column: 'new_rating', clients: ['web'] });
  assert.equal(result.status, 'bound', JSON.stringify(result.issues));
  const printed = JSON.stringify(result);
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) assert.equal(printed.includes(key(n)), false, `key ${n} is not in the result`);
  const [cell] = result.cells;
  for (const control of [cell.control, cell.cell.children.find((child) => child.name === 'control')]) {
    assert.equal(control.attrs.sasToken, '<redacted>');
    assert.equal(control.attrs.datafieldname, 'new_rating');
    assert.equal(control.attrs['display-name-key'], 'Rating_Title', 'the manifest\'s own attribute is not a credential');
    // An element named as a credential is reported by its name and whether it holds anything: its text, its children and its
    // attributes are one value. [attributes, children] of each:
    const reported = Object.fromEntries(control.children[0].children.map((child) => [child.name, [child.attrs, child.children]]));
    assert.deepEqual(reported, {
      apiKey: [{}, [{ type: 'text', value: '<redacted>' }]],
      signingKeys: [{}, [{ type: 'text', value: '<redacted>' }]],
      credentials: [{ kind: '<redacted>' }, [{ type: 'text', value: '<redacted>' }]],
      password: [{ value: '<redacted>' }, []],
      ViewId: [{}, [{ type: 'text', value: '{00000000-0000-0000-00AA-000010001004}' }]],
      emptySecret: [{}, []],
      'description-key': [{}, [{ type: 'text', value: 'Rating_Desc' }]],
    });
  }
  assert.deepEqual(cell.description.entries.at(-1).parameters['data-set'], [{ name: 'records', apiKey: '<redacted>', ViewId: 'new_view', 'property-set': [{ name: 'email', column: 'emailaddress1', clientSecret: '<redacted>' }] }]);
  // The check reads the form itself: describeCell keeps every value.
  const form = parseFormXml(formxml);
  const [found] = findCells(form, { column: 'new_rating' });
  assert.equal(describeCell(form, found).entries.at(-1).parameters['data-set'][0].apiKey, key(3));
  assert.equal(found.control.attrs.sasToken, key(1));
});

test('a control entry\'s parameters are reported from the form\'s nodes as they are reported: a credential held deeper down is not spelled out under an ordinary parameter\'s name', () => {
  const key = (n) => Buffer.from(`key ${n} planted in a parameter, not a real one`).toString('base64');
  // A parameter's reported `value` is the text of everything under it. What stands under it:
  const parameters = '<value>new_rating</value>'
    // an element named as a credential, under a parameter with an ordinary name
    + `<options static="true" type="Multiple">intro <apiKey>${key(1)}</apiKey></options>`
    // a parameter named as a credential that holds elements, static or not
    + `<apiKeys><part>${key(2)}</part><part>${key(3)}</part></apiKeys>`
    + `<sharedKey static="true" type="SingleLine.Text">${key(4)}</sharedKey>`
    // a parameter named as a credential that is BOUND: its text is the name of a column
    + '<sasToken>new_sastokencolumn</sasToken><refreshToken static="false">new_refreshtokencolumn</refreshToken>'
    // … and ones that are not static and hold what no column's logical name can be: other characters than a logical name has, a
    // capital, and a key's shape in lower case
    + `<secondaryKey>local/SignIn+9==</secondaryKey><primaryKey>New_Rating</primaryKey><hostKey>${'ab12'.repeat(8)}</hostKey>`
    // … and one whose `static` is spelled another way than the check reads: reported as the literal it may be
    + `<clientSecret static="TRUE" type="SingleLine.Text">${key(7)}</clientSecret>`
    // an ordinary parameter that holds elements and no credential
    + '<label static="true" type="SingleLine.Text">plain <b>text</b></label>'
    // a data-set whose member holds one deeper down, and one in a property-set
    + `<data-set name="records"><filter>where <clientSecret>${key(5)}</clientSecret></filter><ViewId>new_view</ViewId><property-set name="email"><column>emailaddress1</column><alias><password>${key(6)}</password></alias></property-set></data-set>`;
  const formxml = `<form><tabs><tab><columns><column><sections><section><rows><row>
    <cell><control id="new_rating" classid="{F9A8A302-114E-466A-B582-6771B2AE0D92}" datafieldname="new_rating" uniqueid="{44444444-4444-4444-8444-444444444444}" /></cell>
  </row></rows></section></sections></column></columns></tab></tabs><controlDescriptions><controlDescription forControl="{44444444-4444-4444-8444-444444444444}">
    <customControl id="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}"><parameters><datafieldname>new_rating</datafieldname></parameters></customControl>
    ${[0, 1, 2].map((factor) => `<customControl formFactor="${factor}" name="new_Contoso.Controls.StarRating"><parameters>${parameters}</parameters></customControl>`).join('')}
  </controlDescription></controlDescriptions></form>`;
  const expected = { controlName: 'new_Contoso.Controls.StarRating', column: 'new_rating', clients: ['web', 'phone', 'tablet'] };
  // The check reads the form's own values: the ones expected here are the ones it holds, deeper elements and all.
  const result = verifyBinding(formxml, { ...expected, parameters: { options: { static: `intro ${key(1)}` }, sharedKey: { static: key(4), type: 'SingleLine.Text' }, sasToken: { column: 'new_sastokencolumn' }, secondaryKey: { column: 'local/SignIn+9==' } } });
  assert.equal(result.status, 'bound', JSON.stringify(result.issues));
  const printed = JSON.stringify(result);
  for (const n of [1, 2, 3, 4, 5, 6, 7]) assert.equal(printed.includes(key(n)), false, `key ${n} is not in the result`);
  for (const value of ['local/SignIn+9==', 'New_Rating', 'ab12'.repeat(8)]) assert.equal(printed.includes(value), false, `${value} is not the name of a column, and is not in the result`);
  for (const entry of result.cells[0].description.entries.filter((item) => item.name)) {
    assert.deepEqual(entry.parameters, {
      value: { static: false, type: undefined, value: 'new_rating' },
      options: { static: true, type: 'Multiple', value: 'intro <redacted>' },
      apiKeys: { static: false, type: undefined, value: '<redacted>' },
      sharedKey: { static: true, type: 'SingleLine.Text', value: '<redacted>' },
      sasToken: { static: false, type: undefined, value: 'new_sastokencolumn' },
      refreshToken: { static: false, type: undefined, value: 'new_refreshtokencolumn' },
      secondaryKey: { static: false, type: undefined, value: '<redacted>' },
      primaryKey: { static: false, type: undefined, value: '<redacted>' },
      hostKey: { static: false, type: undefined, value: '<redacted>' },
      clientSecret: { static: false, type: 'SingleLine.Text', value: '<redacted>' },
      label: { static: true, type: 'SingleLine.Text', value: 'plain text' },
      'data-set': [{ name: 'records', filter: 'where <redacted>', ViewId: 'new_view', 'property-set': [{ name: 'email', column: 'emailaddress1', alias: '<redacted>' }] }],
    }, `formFactor ${entry.formFactor}`);
  }
  // Another value is still a mismatch, named by the parameter alone.
  const mismatch = verifyBinding(formxml, { ...expected, parameters: { options: { static: 'intro another' } } });
  assertIssue(mismatch, 'PCF_BIND_PARAM_MISMATCH', 'error');
  assert.equal(JSON.stringify(mismatch).includes(key(1)), false);
  // describeCell, as the check calls it, keeps every value.
  const form = parseFormXml(formxml);
  const [found] = findCells(form, { column: 'new_rating' });
  const read = describeCell(form, found).entries.at(-1).parameters;
  assert.deepEqual([read.options.value, read.apiKeys.value, read['data-set'][0].filter], [`intro ${key(1)}`, `${key(2)}${key(3)}`, `where ${key(5)}`]);
});

test('verifyBinding treats an empty normalized client list as unverifiable binding evidence', () => {
  const formxml = `<form><tabs><tab><columns><column><sections><section><rows><row>
    <cell><control id="new_rating" classid="{F9A8A302-114E-466A-B582-6771B2AE0D92}" datafieldname="new_rating" uniqueid="{11111111-1111-4111-8111-111111111111}" /></cell>
  </row></rows></section></sections></column></columns></tab></tabs>
  <controlDescriptions>
    <controlDescription forControl="{11111111-1111-4111-8111-111111111111}">
      <customControl id="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}" />
      <customControl formFactor="0" name="MscrmControls.Field.TextBox" />
      <customControl formFactor="1" name="MscrmControls.Field.TextBox" />
      <customControl formFactor="2" name="new_Contoso.Controls.Other"><parameters><value>new_other</value></parameters></customControl>
    </controlDescription>
  </controlDescriptions></form>`;

  const result = verifyBinding(formxml, {
    controlName: 'new_Contoso.Controls.StarRating',
    column: 'new_rating',
    clients: [' '],
    parameters: { value: { column: 'new_rating' } },
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 'error');
  assertIssue(result, 'PCF_BIND_CLIENTS_EMPTY', 'error');
  assertIssue(result, 'PCF_BIND_CLIENT_MISSING', 'error');
});

test('verifyBinding reports case-only forControl joins as info while still binding', () => {
  const result = verifyBinding(xml('forcontrol-case-mismatch.xml'), {
    controlName: 'new_Contoso.Controls.StarRating',
    column: 'new_rating',
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'bound');
  assertIssue(result, 'PCF_BIND_FORCONTROL_CASE', 'info');
});

test('verifyBinding distinguishes missing descriptions, non-custom cells, and duplicate target cells', () => {
  const missingDescription = verifyBinding(xml('missing-description.xml'), {
    controlName: 'new_Contoso.Controls.StarRating',
    column: 'new_rating',
  });
  assert.equal(missingDescription.status, 'not-bound');
  assertIssue(missingDescription, 'PCF_BIND_NO_DESCRIPTION', 'error');

  const defaultControl = verifyBinding(xml('default-control-only.xml'), {
    controlName: 'new_Contoso.Controls.StarRating',
    column: 'new_rating',
  });
  assert.equal(defaultControl.status, 'not-bound');
  assertIssue(defaultControl, 'PCF_BIND_NOT_CUSTOM', 'error');
  assertIssue(defaultControl, 'PCF_BIND_NO_UNIQUEID', 'error');
  assertIssue(defaultControl, 'PCF_BIND_NO_DESCRIPTION', 'error');

  const duplicate = verifyBinding(xml('duplicate-column-cells.xml'), {
    controlName: 'new_Contoso.Controls.StarRating',
    column: 'new_rating',
  });
  assert.equal(duplicate.status, 'ambiguous');
  assertIssue(duplicate, 'PCF_BIND_MULTIPLE_CELLS', 'error');
});

test('verifyBinding reports no-cell evidence from a roundtrip-derived fixture when the column is absent', () => {
  const result = verifyBinding(xml('no-requested-column-roundtrip-derived.xml'), {
    controlName: 'new_ContosoProbe.ContosoProbeA',
    column: 'new_missingrating',
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 'not-bound');
  assertIssue(result, 'PCF_BIND_NO_CELL', 'error');
});

test('verifyBinding reports requested client missing when phone uses a different control', () => {
  const result = verifyBinding(xml('phone-other-control-roundtrip-derived.xml'), {
    controlName: 'new_ContosoProbe.ContosoProbeA',
    column: 'new_contosoprobetext',
    clients: ['web', 'phone'],
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 'error');
  assertIssue(result, 'PCF_BIND_CLIENT_MISSING', 'error');
});

test('verifyBinding reports missing fallback from a roundtrip-derived fixture', () => {
  const result = verifyBinding(xml('no-fallback-roundtrip-derived.xml'), {
    controlName: 'new_ContosoProbe.ContosoProbeA',
    column: 'new_contosoprobetext',
    clients: ['web', 'phone', 'tablet'],
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'bound');
  assertIssue(result, 'PCF_BIND_NO_FALLBACK', 'warning');
});

test('verifyBinding reports parameter mismatches and static parameters without type as errors', () => {
  const mismatch = verifyBinding(xml('bound-all-clients.xml'), {
    controlName: 'new_Contoso.Controls.StarRating',
    column: 'new_rating',
    parameters: { value: { column: 'new_other' }, missing: { column: 'new_missing' } },
  });
  assert.equal(mismatch.status, 'error');
  assertIssue(mismatch, 'PCF_BIND_PARAM_MISSING', 'error');
  assertIssue(mismatch, 'PCF_BIND_PARAM_MISMATCH', 'error');

  const staticNoType = verifyBinding(xml('static-without-type.xml'), {
    controlName: 'new_Contoso.Controls.StarRating',
    column: 'new_rating',
    parameters: { max: { static: '5' } },
  });
  assert.equal(staticNoType.status, 'error');
  assertIssue(staticNoType, 'PCF_BIND_STATIC_NO_TYPE', 'error');
});

test('verifyBinding preserves data-set nesting but returns configuration-not-verified without a real dataset fixture', () => {
  const form = parseFormXml(xml('subgrid-dataset-bound.xml'));
  const [cell] = findCells(form, { controlId: 'Contacts' });
  const described = describeCell(form, cell);
  assert.deepEqual(described.entries.find((entry) => entry.formFactor === '2').parameters['data-set'], [{
    name: 'records',
    'property-set': [{ name: 'email', column: 'emailaddress1' }],
  }]);

  const result = verifyBinding(xml('subgrid-dataset-bound.xml'), {
    kind: 'dataset-subgrid',
    controlName: 'new_Contoso.Controls.ContactDataset',
    controlId: 'Contacts',
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 'configuration-not-verified');
  assertIssue(result, 'PCF_BIND_KIND_NOT_VERIFIED', 'info');
});

test('verifyBinding returns configuration-not-verified for grid customizer bindings until a real fixture exists', () => {
  const result = verifyBinding(xml('bound-all-clients.xml'), {
    kind: 'grid-customizer',
    controlName: 'new_Contoso.Controls.StarRating',
    column: 'new_rating',
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 'configuration-not-verified');
  assertIssue(result, 'PCF_BIND_KIND_NOT_VERIFIED', 'info');
});
