'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
  BINDING_MAP_VERSION,
  listOobNames,
  detectExportStyle,
  buildImportLine,
  resolveComposite,
  invertUsedBy,
  buildOobBindingMap,
} = require('../lib/oob-resolver');

// Small catalog shaped like a fetched one (see lib/oob-catalog.js).
const OPTS = { catalogRoot: path.join(__dirname, 'fixtures', 'oob-catalog') };

test('detectExportStyle returns "default" for Form (default-exported composite)', () => {
  // Form's registry item ships `export default function OOBForm(...)`.
  assert.equal(detectExportStyle('Form', OPTS), 'default');
});

test('detectExportStyle throws for unknown composite name', () => {
  assert.throws(() => detectExportStyle('NotARealComposite', OPTS), /not found/);
});

test('detectExportStyle returns "named" for a named-exported composite', () => {
  assert.equal(detectExportStyle('DataTable', OPTS), 'named');
});

test('detectExportStyle reads unpublished composites from their source file', () => {
  assert.equal(detectExportStyle('NLSearchBar', OPTS), 'default');
});

test('listOobNames lists registry composites plus unpublished ones', () => {
  assert.deepEqual(listOobNames(OPTS), [
    'DataTable', 'DetailView', 'FeatureCard', 'Form', 'NLSearchBar', 'SideNav', 'SummaryControl',
  ]);
});

test('catalog-reading functions fail clearly without a catalog', () => {
  assert.throws(() => listOobNames({ env: {} }), /--catalog/);
});

test('buildImportLine emits a default-import for default exports', () => {
  assert.equal(buildImportLine('Form', 'default'), 'import Form from "@/components/oob/Form";');
});

test('buildImportLine emits a named-import for named exports', () => {
  assert.equal(
    buildImportLine('DataTable', 'named'),
    'import { DataTable } from "@/components/oob/DataTable";'
  );
});

test('resolveComposite returns composite closure + shadcn primitives', () => {
  const r = resolveComposite('Form', OPTS);
  assert.equal(r.composite, 'Form');
  assert.equal(r.exportStyle, 'default');
  assert.match(r.importLine, /^import Form from "@\/components\/oob\/Form";$/);
  assert.ok(r.transitiveComposites.includes('Form'), 'closure must include the pick itself');
  assert.ok(r.shadcnPrimitives.length > 0, 'Form pulls in at least one shadcn primitive');
  // Sorted, deduped output.
  const sortedTransitive = [...r.transitiveComposites].sort();
  assert.deepEqual(r.transitiveComposites, sortedTransitive);
});

test('resolveComposite follows composite-to-composite registry dependencies', () => {
  const r = resolveComposite('DetailView', OPTS);
  assert.deepEqual(r.transitiveComposites, ['DetailView', 'FeatureCard']);
  assert.deepEqual(r.shadcnPrimitives, ['button', 'card']);
});

test('resolveComposite lists only registry:ui items as shadcn primitives (no hooks or runtime)', () => {
  assert.deepEqual(resolveComposite('SideNav', OPTS).shadcnPrimitives, ['button', 'sidebar']);
});

test('resolveComposite resolves an unpublished composite to itself with no primitives', () => {
  const r = resolveComposite('NLSearchBar', OPTS);
  assert.deepEqual(r.transitiveComposites, ['NLSearchBar']);
  assert.deepEqual(r.shadcnPrimitives, []);
});

test('invertUsedBy flips PAGES_DATA into componentName -> [pageNames]', () => {
  const pages = [
    { name: 'Home', components: ['Hero', 'FeatureStrip'] },
    { name: 'Contact', components: ['ContactForm', 'Navbar'] },
    { name: 'Feedback', components: ['ContactForm'] },
  ];
  const map = invertUsedBy(pages);
  assert.deepEqual(map.get('Hero'), ['Home']);
  assert.deepEqual(map.get('ContactForm'), ['Contact', 'Feedback']);
  assert.deepEqual(map.get('Navbar'), ['Contact']);
  assert.deepEqual(map.get('FeatureStrip'), ['Home']);
});

test('invertUsedBy accepts {name} object entries too', () => {
  const pages = [{ name: 'Home', components: [{ name: 'Hero' }, 'FeatureStrip'] }];
  const map = invertUsedBy(pages);
  assert.deepEqual(map.get('Hero'), ['Home']);
  assert.deepEqual(map.get('FeatureStrip'), ['Home']);
});

test('buildOobBindingMap produces the expected shape with OOB + generative entries', () => {
  const plan = {
    FRAMEWORK: 'React',
    COMPONENTS_DATA: [
      { name: 'ContactForm', purpose: 'contact', oob: { name: 'Form' }, oobReason: 'Multi-step coverage' },
      { name: 'Hero', purpose: 'hero', generativeReason: 'No catalog match' },
    ],
    PAGES_DATA: [
      { name: 'Home', route: '/', components: ['Hero'] },
      { name: 'Contact', route: '/contact', components: ['ContactForm'] },
    ],
  };
  const map = buildOobBindingMap(plan, OPTS);

  assert.equal(map.version, BINDING_MAP_VERSION);
  assert.equal(map.framework, 'React');
  assert.deepEqual(map.catalog, { sha: null, framework: 'react' });
  assert.match(map.generatedAt, /^\d{4}-\d{2}-\d{2}T/);

  // OOB-bound component
  const cf = map.components.ContactForm;
  assert.equal(cf.oob, 'Form');
  assert.equal(cf.exportStyle, 'default');
  assert.equal(cf.import, 'import Form from "@/components/oob/Form";');
  assert.ok(Array.isArray(cf.shadcnPrimitives) && cf.shadcnPrimitives.length > 0);
  assert.deepEqual(cf.usedBy, ['Contact']);
  assert.equal(cf.oobReason, 'Multi-step coverage');

  // Generative component
  const hero = map.components.Hero;
  assert.equal(hero.oob, null);
  assert.equal(hero.generativeReason, 'No catalog match');
  assert.deepEqual(hero.usedBy, ['Home']);

  // Pages map
  assert.deepEqual(map.pages.Home, { route: '/', components: ['Hero'], directOob: [] });
  assert.deepEqual(map.pages.Contact, { route: '/contact', components: ['ContactForm'], directOob: [] });
});

test('buildOobBindingMap marks an unknown OOB pick as generative with reason', () => {
  const plan = {
    FRAMEWORK: 'React',
    COMPONENTS_DATA: [
      { name: 'Weird', oob: { name: 'TotallyMadeUp' } },
    ],
    PAGES_DATA: [{ name: 'Home', route: '/', components: ['Weird'] }],
  };
  const map = buildOobBindingMap(plan, OPTS);
  assert.equal(map.components.Weird.oob, null);
  assert.match(map.components.Weird.generativeReason, /not in catalog/);
});

test('buildOobBindingMap skips composite resolution for non-React frameworks', () => {
  const plan = {
    FRAMEWORK: 'Vue',
    COMPONENTS_DATA: [{ name: 'ContactForm', oob: { name: 'Form' } }],
    PAGES_DATA: [{ name: 'Home', route: '/', components: ['ContactForm'] }],
  };
  // Non-React plans need no catalog at all.
  const map = buildOobBindingMap(plan, { env: {} });
  assert.equal(map.framework, 'Vue');
  assert.equal(map.catalog, null);
  // Non-React: even with an "oob" hint we don't resolve from the React catalog.
  assert.equal(map.components.ContactForm.oob, null);
});

test('buildOobBindingMap rejects non-object input', () => {
  assert.throws(() => buildOobBindingMap(null), /non-null object/);
  assert.throws(() => buildOobBindingMap('x'), /non-null object/);
});

test('buildOobBindingMap recognises wrapsOob (preferred) identically to legacy oob', () => {
  const plan = {
    FRAMEWORK: 'React',
    COMPONENTS_DATA: [
      {
        name: 'KpiStrip',
        wrapsOob: { name: 'FeatureCard', additionalFunctionality: 'stacks 3 FeatureCards with a shared filter' },
      },
    ],
    PAGES_DATA: [{ name: 'Dashboard', route: '/', components: ['KpiStrip'] }],
  };
  const map = buildOobBindingMap(plan, OPTS);
  const entry = map.components.KpiStrip;
  assert.equal(entry.oob, 'FeatureCard');
  assert.equal(entry.wraps, 'FeatureCard');
  assert.match(entry.additionalFunctionality, /stacks 3 FeatureCards/);
  assert.match(entry.import, /^import FeatureCard from "@\/components\/oob\/FeatureCard";$/);
});

test('buildOobBindingMap emits a directOob block from PAGES_DATA[].directOob', () => {
  const plan = {
    FRAMEWORK: 'React',
    COMPONENTS_DATA: [
      { name: 'Hero', generativeReason: 'storytelling' },
    ],
    PAGES_DATA: [
      { name: 'Home', route: '/', components: ['Hero'], directOob: ['Form'] },
      { name: 'Contact', route: '/contact', components: [], directOob: ['Form', 'DataTable'] },
    ],
  };
  const map = buildOobBindingMap(plan, OPTS);

  // Form is used directly by two pages, DataTable by one.
  assert.deepEqual(Object.keys(map.directOob).sort(), ['DataTable', 'Form']);
  assert.deepEqual(map.directOob.Form.usedByPages, ['Contact', 'Home']);
  assert.deepEqual(map.directOob.DataTable.usedByPages, ['Contact']);
  assert.match(map.directOob.Form.import, /^import Form from "@\/components\/oob\/Form";$/);
  assert.ok(map.directOob.Form.shadcnPrimitives.length > 0);

  // Per-page block surfaces directOob too, so verifier can iterate page-by-page.
  assert.deepEqual(map.pages.Home.directOob, ['Form']);
  assert.deepEqual(map.pages.Contact.directOob, ['Form', 'DataTable']);
});

test('buildOobBindingMap marks an unknown direct-OOB pick with unknown:true', () => {
  const plan = {
    FRAMEWORK: 'React',
    COMPONENTS_DATA: [],
    PAGES_DATA: [
      { name: 'Home', route: '/', directOob: ['TotallyMadeUp'] },
    ],
  };
  const map = buildOobBindingMap(plan, OPTS);
  assert.equal(map.directOob.TotallyMadeUp.unknown, true);
  assert.equal(map.directOob.TotallyMadeUp.import, null);
  assert.deepEqual(map.directOob.TotallyMadeUp.usedByPages, ['Home']);
});

test('buildOobBindingMap leaves directOob empty when no page declares one', () => {
  const plan = {
    FRAMEWORK: 'React',
    COMPONENTS_DATA: [{ name: 'Hero', generativeReason: 'x' }],
    PAGES_DATA: [{ name: 'Home', route: '/', components: ['Hero'] }],
  };
  const map = buildOobBindingMap(plan, OPTS);
  assert.deepEqual(map.directOob, {});
  // Per-page directOob defaults to [] for plans that don't use the new field.
  assert.deepEqual(map.pages.Home.directOob, []);
});
