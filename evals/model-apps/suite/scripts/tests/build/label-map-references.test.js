'use strict'; // @test area=build layer=root kind=behaviour
// A label written once per language ({ "1033": "Waiting", "1031": "Wartet" }) where the build names something by it, or cannot take it:
//   - a table's status reason: a sample row may name it by its text in any language, and every place that looks a reason up means the same one
//     (validation, lint, the loader, the comparison of whole keys, the live data plan);
//   - a form's tab or section: one text only. A map was handed on and stopped the build with an internal message, after the tables were made.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { validateAppSpec } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-spec.js'));
const { sampleGroupDigests } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'sample-row-ids.js'));
const { lintAppSpec } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'spec-lint.js'));

const WAITING = { 1031: 'Wartet', 1033: 'Waiting' };
const spec = ({ statusReasons = [{ label: WAITING, state: 'Active' }], rows = [], table = {}, ...more } = {}) => ({
  schemaVersion: 2, languageCode: 1033,
  solution: { uniqueName: 'ContosoDesk', displayName: 'Contoso Desk', publisherPrefix: 'contoso' },
  app: { name: 'Desk' },
  entities: [{
    schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
    columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text' }], statusReasons, ...table,
  }],
  sampleData: { contoso_ticket: rows },
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Desk', subAreas: [{ entity: 'contoso_ticket' }] }] }] },
  ...more,
});
const row = (name, statusReason, more = {}) => ({ contoso_name: name, statusReason, ...more });
const accepted = (s, opts) => { const r = validateAppSpec(s, opts); assert.deepEqual(r.errors, []); return r; };

test('rows name a status reason by its text in any language: every row gets the one reason, on the first build and on a rebuild', async () => {
  const org = createLifecycleOrg({ baseLanguage: 1033, provisionedLanguages: [1033, 1031] });
  const harness = createLifecycleHarness(org, makeTempDir('label-map-'));
  const s = spec({ rows: [row('A', 'Waiting'), row('B', 'Wartet')] });
  accepted(s);
  assert.deepEqual(lintAppSpec(s).errors, []);
  for (const step of ['the build', 'the rebuild']) {
    const { result } = await harness.build(s);
    assert.equal(result.ok, true, `${step}: ${JSON.stringify(result.errors || result.verify)}`);
    assert.deepEqual(org.find('contoso_tickets', () => true).map((r) => [r.contoso_name, r.statuscode, r.statecode]).sort(), [['A', 100000000, 0], ['B', 100000000, 0]], step);
  }
});

test('two rows whose whole key differs only in the language their reason is named in are one key', () => {
  const s = (second) => spec({
    statusReasons: [{ label: WAITING }, { label: { 1031: 'Ruht', 1033: 'On hold' } }],
    table: { alternateKeys: [{ schemaName: 'contoso_codekey', columns: ['contoso_code', 'statuscode'] }] },
    rows: [row('A', 'Waiting', { contoso_code: 'X' }), row('B', second, { contoso_code: 'X' })],
  });
  assert.match(validateAppSpec(s('Wartet')).errors.join('\n'), /contoso_codekey/);
  accepted(s('Ruht'));
});

// The digest of a table with no key says whether its rows were created already (sample-row-ids.js): another one creates them again.
test('rows without a key are the same rows whichever language they name a reason in, and as before where the reason has one label', () => {
  const digest = (statusReasons, ...named) => sampleGroupDigests(spec({ statusReasons, rows: named.map((text, i) => row('AB'[i], text)) }), (e) => named.map(() => []))('contoso_ticket');
  const plain = digest([{ label: 'Waiting', state: 'Active' }, { label: 'Done', state: 'Inactive' }], 'Waiting', 'Done');
  assert.equal(plain, '0054bba8e0924014d3829da84c8f1d956b52fcbf0f48f989cb3eb3934bd9dee3', 'taken from the code before a reason could be named in several languages');
  const translated = [{ label: WAITING, state: 'Active' }, { label: { 1031: 'Fertig', 1033: 'Done' }, state: 'Inactive' }];
  for (const named of [['Waiting', 'Done'], ['Wartet', 'Done'], ['Wartet', 'Fertig']]) assert.equal(digest(translated, ...named), plain, named.join());
  assert.notEqual(digest(translated, 'Done', 'Done'), plain);
});

const AMBIGUOUS = [{ label: { 1031: 'Offen', 1033: 'Pending' } }, { label: { 1031: 'Wartet', 1033: 'Offen' } }];
test('a text that is two reasons in two languages is refused where a row uses it, and only there', () => {
  const used = spec({ statusReasons: AMBIGUOUS, rows: [row('A', 'Pending'), row('B', 'Offen')] });
  assert.deepEqual(validateAppSpec(used).errors.filter((e) => /Offen/.test(e)).map((e) => /^sampleData\['contoso_ticket'\]\[1\]: statusReason 'Offen'/.test(e)), [true]);
  // A spec that is only read, for an app that may be there, is read.
  const read = accepted(used, { profile: 'structural' });
  assert.ok(read.warnings.some((w) => w.includes("statusReason 'Offen'")));
  accepted(spec({ statusReasons: AMBIGUOUS, rows: [row('A', 'Pending'), row('B', 'Wartet')] }));
});

test('a plain label is the reason it names, whatever another one is called in another language', async () => {
  const org = createLifecycleOrg({ baseLanguage: 1033, provisionedLanguages: [1033, 1031] });
  const harness = createLifecycleHarness(org, makeTempDir('label-map-'));
  const s = spec({ statusReasons: [{ label: 'Offen' }, { label: { 1031: 'Offen', 1033: 'Open again' } }], rows: [row('A', 'Offen'), row('B', 'Open again')] });
  accepted(s);
  const { result } = await harness.build(s);
  assert.equal(result.ok, true, JSON.stringify(result.errors || result.verify));
  assert.deepEqual(org.find('contoso_tickets', () => true).map((r) => [r.contoso_name, r.statuscode]).sort(), [['A', 100000000], ['B', 100000001]]);
});

test('a label per language on a tab or a section is refused, naming the field; a spec that is only read is read', () => {
  const form = (tabs) => spec({ statusReasons: [], forms: [{ entity: 'contoso_ticket', type: 'Main', name: 'Ticket', layout: 'explicit', tabs }] });
  const fields = [{ name: 'contoso_name' }];
  for (const [field, tabs] of [
    ['tabs[1].label', [{ label: 'General', sections: [{ label: 'Details', fields }] }, { label: { 1033: 'More', 1031: 'Mehr' }, sections: [{ label: 'Rest', fields: [{ name: 'contoso_code' }] }] }]],
    ['tabs[0].sections[1].label', [{ label: 'General', sections: [{ label: 'Details', fields }, { label: { 1033: 'More' }, fields: [{ name: 'contoso_code' }] }] }]],
    ['tabs[0].columns[1].sections[0].label', [{ label: 'General', columns: [{ sections: [{ label: 'Details', fields }] }, { sections: [{ label: { 1033: 'More' }, fields: [{ name: 'contoso_code' }] }] }] }]],
  ]) {
    const { errors } = validateAppSpec(form(tabs));
    assert.deepEqual(errors.map((e) => e.includes(`${field} `)), [true], `${field}: ${errors.join('\n')}`);
    assert.ok(accepted(form(tabs), { profile: 'structural' }).warnings.some((w) => w.includes(`${field} `)), field);
  }
});
