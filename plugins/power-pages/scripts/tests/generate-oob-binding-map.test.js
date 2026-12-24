'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scriptPath = path.join(__dirname, '..', 'generate-oob-binding-map.js');
// Small catalog shaped like a fetched one (see lib/oob-catalog.js).
const CATALOG = path.join(__dirname, 'fixtures', 'oob-catalog');

function mkProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oob-genmap-'));
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  return root;
}

const SAMPLE_PLAN = {
  FRAMEWORK: 'React',
  COMPONENTS_DATA: [
    { name: 'ContactForm', oob: { name: 'Form' }, oobReason: 'Multi-step + validation' },
    { name: 'Hero', generativeReason: 'No catalog match' },
    { name: 'Catalog', oob: { name: 'DetailView' }, oobReason: 'Record detail' },
  ],
  PAGES_DATA: [
    { name: 'Home', route: '/', components: ['Hero', 'Catalog'] },
    { name: 'Contact', route: '/contact', components: ['ContactForm'] },
  ],
};

function run(args, { catalog = CATALOG } = {}) {
  const env = { ...process.env };
  delete env.POWERPAGES_OOB_CATALOG;
  const fullArgs = catalog && args.length ? [...args, '--catalog', catalog] : args;
  return spawnSync(process.execPath, [scriptPath, ...fullArgs], { encoding: 'utf8', env });
}

test('writes docs/oob-binding-map.json next to docs/plan-data.json', () => {
  const root = mkProject();
  fs.writeFileSync(path.join(root, 'docs', 'plan-data.json'), JSON.stringify(SAMPLE_PLAN));

  const r = run(['--project', root]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const mapPath = path.join(root, 'docs', 'oob-binding-map.json');
  assert.ok(fs.existsSync(mapPath));

  const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  assert.equal(map.framework, 'React');
  assert.equal(map.components.ContactForm.oob, 'Form');
  assert.equal(map.components.ContactForm.import, 'import Form from "@/components/oob/Form";');
  assert.deepEqual(map.components.ContactForm.usedBy, ['Contact']);
  assert.equal(map.components.Hero.oob, null);
  assert.equal(map.components.Catalog.oob, 'DetailView');
  assert.deepEqual(map.components.Catalog.transitiveComposites, ['DetailView', 'FeatureCard']);
  assert.deepEqual(map.pages.Home.components, ['Hero', 'Catalog']);
});

test('exits with code 2 when plan-data.json is missing', () => {
  const root = mkProject();
  const r = run(['--project', root]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /plan-data\.json not found/);
});

test('does not overwrite an existing map without --force', () => {
  const root = mkProject();
  fs.writeFileSync(path.join(root, 'docs', 'plan-data.json'), JSON.stringify(SAMPLE_PLAN));
  const mapPath = path.join(root, 'docs', 'oob-binding-map.json');
  fs.writeFileSync(mapPath, JSON.stringify({ sentinel: true }));

  const r = run(['--project', root]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /already exists/);
  const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  assert.equal(map.sentinel, true);
});

test('--force regenerates the map', () => {
  const root = mkProject();
  fs.writeFileSync(path.join(root, 'docs', 'plan-data.json'), JSON.stringify(SAMPLE_PLAN));
  const mapPath = path.join(root, 'docs', 'oob-binding-map.json');
  fs.writeFileSync(mapPath, '"stale"');

  const r = run(['--project', root, '--force']);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  assert.equal(map.components.ContactForm.oob, 'Form');
});

test('--plan and --output paths take precedence over defaults', () => {
  const root = mkProject();
  const customPlan = path.join(root, 'custom-plan.json');
  const customOut = path.join(root, 'sub', 'out.json');
  fs.writeFileSync(customPlan, JSON.stringify(SAMPLE_PLAN));

  const r = run(['--project', root, '--plan', customPlan, '--output', customOut]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.ok(fs.existsSync(customOut));
  const map = JSON.parse(fs.readFileSync(customOut, 'utf8'));
  assert.equal(map.components.ContactForm.oob, 'Form');
});

test('fails without --project', () => {
  const r = run([]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Usage:/);
});

test('fails with a fetch hint when a React plan has no --catalog', () => {
  const root = mkProject();
  fs.writeFileSync(path.join(root, 'docs', 'plan-data.json'), JSON.stringify(SAMPLE_PLAN));
  const r = run(['--project', root], { catalog: null });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--catalog <OOB_CATALOG_ROOT>/);
  assert.equal(fs.existsSync(path.join(root, 'docs', 'oob-binding-map.json')), false);
});
