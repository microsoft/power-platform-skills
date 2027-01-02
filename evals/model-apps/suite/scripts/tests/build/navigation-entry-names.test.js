'use strict'; // @test area=build layer=root kind=behaviour
// A navigation entry without a title: Power Apps shows "New Subarea" for it (live-verified), the text of the resource the SDK and the designer write on every new
// entry. A build calls it after what it opens, an app that has such an entry already gets the name once, and a title somebody gave it stays.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { baselineForBuild } = require('../../../../../../plugins/model-apps/engine/state/deployed-baseline.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { validateAppSpec, labelText, derivedPluralName } = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
const { navigationName } = require('../../../../../../plugins/model-apps/engine/contract/app-navigation.js');

const entriesOf = (spec) => spec.appShell.areas.flatMap((a) => a.groups).flatMap((g) => g.subAreas);
// The spec with no title on any entry but the link's, which has no other name.
function untitled(change = () => {}) {
  const spec = kitchenSinkSpec();
  for (const entry of entriesOf(spec)) if (!entry.url) delete entry.title;
  change(spec);
  return spec;
}
// The entries of the app's stored navigation: what each opens, and its title in each language.
//   <SubArea Id="..." Entity="contoso_task" ResourceId="SitemapDesigner.NewSubArea" ...><Titles><Title LCID="1033" Title="Task Items" /></Titles></SubArea>
const TARGET = /\b(?:Entity|DefaultDashboard|GenPageId|Url)="([^"]*)"/g;
function environment() {
  const org = createLifecycleOrg();
  const real = org.request.bind(org);
  let sent = [];
  org.request = async (req) => { sent.push(`${req.method} ${decodeURIComponent(req.url).replace(/^.*\/api\/data\/v9\.\d/, '').replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '<id>')}`); return real(req); };
  const harness = createLifecycleHarness(org, path.join(makeTempDir('nav-names-'), 'a'));
  const row = () => [...org.rowsOf('sitemaps').values()][0];
  const layers = () => [row().data, row().published].filter(Boolean);
  const nav = () => [...row().data.sitemapxml.matchAll(/<SubArea\b([^>]*?)(?:\/>|>([\s\S]*?)<\/SubArea>)/g)].map(([, attrs, inner = '']) => ({
    opens: [...attrs.matchAll(TARGET)].map((m) => m[1]).pop(), title: (/<Title LCID="1033" Title="([^"]*)"/.exec(inner) || /Title="([^"]*)" LCID="1033"/.exec(inner) || [])[1] || '',
  }));
  const edit = (change) => { for (const layer of layers()) layer.sitemapxml = change(layer.sitemapxml); };
  // The command hands a build the spec that was applied last (its baseline), from the second build on.
  let applied;
  const build = async (spec) => {
    sent = [];
    const { result, warnings } = await harness.build(spec, { verify: true, baselineSpec: applied && baselineForBuild(applied) });
    assert.equal(result.ok, true, result.error || JSON.stringify(result.errors));
    applied = structuredClone(spec);
    return { said: warnings.filter((w) => /nav entry|subArea|New Subarea/i.test(w)), sent };
  };
  return { build, nav, edit };
}
const titles = (nav) => nav.map((n) => n.title).sort();
const NAMES = (spec) => entriesOf(spec).map((entry) => entry.title || navigationName(spec, entry, { labelText, derivedPluralName })).sort();
const withoutTitles = (xml) => xml.replace(/<SubArea\b[^>]*>[\s\S]*?<\/SubArea>/g, (one) => (/contoso\.example/.test(one) ? one : one.replace(/<Titles>[\s\S]*?<\/Titles>/, '')));

test('an entry without a title is called after what it opens, a later build leaves it and says nothing, and sends no request more than one with titles', { timeout: 240000 }, async () => {
  const spec = untitled();
  const env = environment();
  const first = await env.build(spec);
  assert.deepEqual(first.said, []);
  assert.deepEqual(titles(env.nav()), NAMES(spec));
  assert.ok(NAMES(spec).includes('Projects') && NAMES(spec).every(Boolean), NAMES(spec).join());
  const again = await env.build(spec);
  assert.deepEqual([again.said, titles(env.nav())], [[], NAMES(spec)]);
  const titled = kitchenSinkSpec();
  const other = environment();
  await other.build(titled);
  const healthy = await other.build(titled);
  assert.deepEqual(again.sent.sort(), healthy.sent.sort(), 'some leave side by side, so their order is not compared');
});

test('an app whose entries read "New Subarea" gets their names once, with a line for each, and what somebody called one of them stays', { timeout: 240000 }, async () => {
  const spec = untitled();
  const env = environment();
  await env.build(spec);
  env.edit(withoutTitles);
  assert.ok(titles(env.nav()).every((t) => t === '' || t === 'Help'), 'as 2.32.0 left it');
  env.edit((xml) => xml.replace(/(<SubArea\b[^>]*Entity="contoso_project"[^>]*?)(?:\/>|>)(?:\s*<\/SubArea>)?/, '$1><Titles><Title LCID="1033" Title="Our work" /></Titles></SubArea>'));
  const next = await env.build(spec);
  const want = NAMES(spec).filter((n) => n !== 'Projects'); // the link has a title of its own
  assert.deepEqual(titles(env.nav()), [...want, 'Our work'].sort());
  assert.equal(next.said.filter((w) => /had no title, so the app showed it as "New Subarea"\. It is now called '/.test(w)).length, want.length - 1, next.said.join('\n'));
  assert.ok(next.said.some((w) => /nav entry "Our work": kept the environment's title 'Our work'/.test(w)), next.said.join('\n'));
  const later = await env.build(spec);
  assert.deepEqual(later.said.filter((w) => /New Subarea/.test(w)), []);
  assert.deepEqual(titles(env.nav()), [...want, 'Our work'].sort());
});

test('a name the build gave follows the spec: the table gets another plural, and the entry with it', { timeout: 240000 }, async () => {
  const env = environment();
  await env.build(untitled());
  const spec = untitled((s) => { s.entities.find((e) => e.schemaName === 'contoso_project').pluralName = 'Initiatives'; });
  const next = await env.build(spec);
  assert.deepEqual(next.said, []);
  assert.deepEqual(titles(env.nav()), NAMES(spec));
});

test('an entry whose title the spec took out is called after what it opens; one without titles that has another resource, or a title in another language, is left', { timeout: 240000 }, async () => {
  const env = environment();
  await env.build(kitchenSinkSpec());
  env.edit((xml) => xml.replace(/<SubArea\b[^>]*Entity="contoso_task"[^>]*>[\s\S]*?<\/SubArea>/, (one) => one.replace('SitemapDesigner.NewSubArea', 'Area_Tasks').replace(/<Titles>[\s\S]*?<\/Titles>/, ''))
    .replace(/<SubArea\b[^>]*Entity="contoso_project"[^>]*>[\s\S]*?<\/SubArea>/, (one) => one.replace(/LCID="1033"/, 'LCID="1036"')));
  const before = env.nav().filter((n) => /contoso_(task|project)/.test(n.opens));
  assert.deepEqual(before.map((n) => n.title), ['', '']);
  const spec = untitled();
  const next = await env.build(spec);
  const now = new Map(env.nav().map((n) => [n.opens, n.title]));
  assert.deepEqual([now.get('contoso_project'), now.get('contoso_task')], ['', '']);
  assert.deepEqual([...now].filter(([opens]) => !/contoso_(task|project)/.test(opens)).map(([, title]) => title).sort(), ['Help', 'Kitchen Overview', 'Kitchen Page', 'Tag Catalog'], 'not Overview and Tags, which the spec used to state');
  assert.doesNotMatch(next.said.join('\n'), /New Subarea/);
});

test('what an entry is called, and where the check of the spec asks for a title', () => {
  const entities = [
    { schemaName: 'contoso_Box', displayName: 'Box', pluralName: 'Boxes' }, { schemaName: 'contoso_Crate', displayName: 'Crate' },
    { schemaName: 'contoso_Axe', displayName: { 1033: 'Axe', 1036: 'Hache' }, pluralName: { 1033: 'Axes', 1036: 'Haches' } },
    { schemaName: 'opportunity', existing: true, displayName: 'Opportunity' }, { schemaName: 'contact', existing: true },
  ];
  const spec = { languageCode: 1036, entities, pages: [{ key: 'overview', name: 'Overview' }], dashboards: [{ name: 'Operations' }] };
  const name = (entry) => navigationName(spec, entry, { labelText, derivedPluralName });
  assert.deepEqual([{ entity: 'contoso_box' }, { entity: 'contoso_crate' }, { entity: 'contoso_axe' }, { entity: 'opportunity' }, { entity: 'contact' }, { page: 'overview' }, { dashboard: 'Operations' }, { url: 'https://contoso.example' }].map(name),
    ['Boxes', 'Crates', 'Haches', 'Opportunity', undefined, 'Overview', 'Operations', undefined]);
  const asked = (subAreas, opts = {}) => validateAppSpec({ ...kitchenSinkSpec(), pages: [], appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas }] }] } }, opts).warnings.filter((w) => /New Subarea/.test(w));
  assert.deepEqual(asked([{ entity: 'contoso_project' }, { url: 'https://contoso.example', title: 'Help' }]), []);
  // A table the spec does not list is an error of its own, and an app that is read or removed is not built from this.
  assert.deepEqual(asked([{ entity: 'contoso_unknown' }]), []);
  for (const opts of [{ profile: 'structural' }, { profile: 'plan', reconstructed: true }]) assert.deepEqual(asked([{ url: 'https://contoso.example' }], opts), []);
  assert.deepEqual(asked([{ url: 'https://contoso.example' }, { entity: 'contoso_project' }]), ['sitemap subArea to \'https://contoso.example\' has no title, and the spec has no name for what it opens, so a new app shows it as "New Subarea" \u2014 give it a title']);
});
