'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scriptPath = path.join(__dirname, '..', 'get-oob-binding.js');

function mkProject(map) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oob-getbind-'));
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'oob-binding-map.json'), JSON.stringify(map, null, 2));
  return root;
}

const SAMPLE_MAP = {
  version: 1,
  framework: 'React',
  components: {
    ContactForm: {
      oob: 'Form',
      exportStyle: 'default',
      import: 'import Form from "@/components/oob/Form";',
      shadcnPrimitives: ['button', 'input', 'label'],
      transitiveComposites: ['Form'],
      oobReason: 'Multi-step + validation',
      usedBy: ['Contact'],
    },
    Hero: { oob: null, generativeReason: 'No catalog match', usedBy: ['Home'] },
  },
  pages: {
    Home: { route: '/', components: ['Hero'] },
    Contact: { route: '/contact', components: ['ContactForm'] },
  },
};

function run(args) {
  return spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' });
}

test('prints OOB contract for an OOB-bound component', () => {
  const root = mkProject(SAMPLE_MAP);
  const r = run(['ContactForm', '--project', root]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /OOB COMPOSITE: Form/);
  assert.match(r.stdout, /IMPORT:\s+import Form from "@\/components\/oob\/Form";/);
  assert.match(r.stdout, /SHADCN PRIMITIVES \(installed\): button, input, label/);
  assert.match(r.stdout, /USED BY PAGES: Contact/);
  assert.match(r.stdout, /MUST contain the IMPORT line/);
});

test('prints generative-component contract', () => {
  const root = mkProject(SAMPLE_MAP);
  const r = run(['Hero', '--project', root]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /OOB COMPOSITE: \(none — generative component\)/);
  assert.match(r.stdout, /Do NOT import from @\/components\/oob\//);
});

test('prints per-page binding rollup for a page name', () => {
  const root = mkProject(SAMPLE_MAP);
  const r = run(['Contact', '--project', root]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /ROUTE: \/contact/);
  assert.match(r.stdout, /ContactForm -> wraps Form/);
});

test('exits 2 when the name is not in the map', () => {
  const root = mkProject(SAMPLE_MAP);
  const r = run(['NotInMap', '--project', root]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not found in map/);
});

test('exits 3 when the map file is missing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oob-getbind-'));
  const r = run(['Anything', '--project', root]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /Map not found/);
  assert.match(r.stderr, /generate-oob-binding-map\.js --project /);
});

test('exits 1 on missing args', () => {
  const r = run([]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Usage:/);
});

test('warns when PROP SURFACE .tsx is not yet installed', () => {
  const root = mkProject(SAMPLE_MAP);
  const r = run(['ContactForm', '--project', root]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /PROP SURFACE: WARNING/);
});

test('includes PROP SURFACE pointer when the .tsx exists', () => {
  const root = mkProject(SAMPLE_MAP);
  const oobDir = path.join(root, 'src', 'components', 'oob');
  fs.mkdirSync(oobDir, { recursive: true });
  fs.writeFileSync(path.join(oobDir, 'Form.tsx'), '// Form composite\nexport default function Form(){}\n');
  const r = run(['ContactForm', '--project', root]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /PROP SURFACE: open .*Form\.tsx and read lines 1-\d+/);
});

// --- New tests for the wrapsOob / directOob / --require-map surface ---

const SAMPLE_MAP_V2 = {
  version: 1,
  framework: 'React',
  components: {
    KpiStrip: {
      oob: 'FeatureCard',
      wraps: 'FeatureCard',
      additionalFunctionality: 'stacks 3 FeatureCards with a shared filter',
      exportStyle: 'default',
      import: 'import FeatureCard from "@/components/oob/FeatureCard";',
      shadcnPrimitives: ['button', 'card'],
      transitiveComposites: ['FeatureCard'],
      usedBy: ['Dashboard'],
    },
    Hero: { oob: null, generativeReason: 'storytelling', usedBy: ['Home'] },
  },
  directOob: {
    Form: {
      exportStyle: 'default',
      import: 'import Form from "@/components/oob/Form";',
      shadcnPrimitives: ['button', 'input', 'label'],
      transitiveComposites: ['Form'],
      usedByPages: ['Contact', 'Signup'],
    },
  },
  pages: {
    Home: { route: '/', components: ['Hero'], directOob: [] },
    Dashboard: { route: '/dashboard', components: ['KpiStrip'], directOob: [] },
    Contact: { route: '/contact', components: [], directOob: ['Form'] },
  },
};

test('wrapper component contract shows ADDITIONAL FUNCTIONALITY line', () => {
  const root = mkProject(SAMPLE_MAP_V2);
  const r = run(['KpiStrip', '--project', root]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /SHARED COMPONENT TYPE: wrapper around OOB composite/);
  assert.match(r.stdout, /ADDITIONAL FUNCTIONALITY: stacks 3 FeatureCards/);
  assert.match(r.stdout, /This wrapper file MUST contain the IMPORT line/);
});

test('direct-OOB lookup prints the direct-import contract', () => {
  const root = mkProject(SAMPLE_MAP_V2);
  const r = run(['Form', '--project', root]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /SHARED COMPONENT TYPE: direct OOB import \(no wrapper file\)/);
  assert.match(r.stdout, /IMPORT:\s+import Form from "@\/components\/oob\/Form";/);
  assert.match(r.stdout, /USED DIRECTLY BY PAGES: Contact, Signup/);
  assert.match(r.stdout, /Do NOT create a wrapper file/);
});

test('page rollup surfaces OOB COMPOSITES USED DIRECTLY', () => {
  const root = mkProject(SAMPLE_MAP_V2);
  const r = run(['Contact', '--project', root]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /OOB COMPOSITES USED DIRECTLY: Form/);
  assert.match(r.stdout, /import Form from "@\/components\/oob\/Form";/);
});

test('--require-map exits 0 when the map exists', () => {
  const root = mkProject(SAMPLE_MAP_V2);
  const r = run(['--require-map', '--project', root]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /OK — binding map present/);
});

test('--require-map exits 3 when the map is missing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oob-getbind-req-'));
  const r = run(['--require-map', '--project', root]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /Map not found/);
});

test('not-found error message lists known direct-OOB composites', () => {
  const root = mkProject(SAMPLE_MAP_V2);
  const r = run(['NotInMap', '--project', root]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Known direct-OOB composites: Form/);
});
