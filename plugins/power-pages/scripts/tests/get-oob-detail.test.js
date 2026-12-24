'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  parseIndex,
  extractParts,
  formatDefault,
  formatPart,
  listComposites,
} = require('../get-oob-detail');

const SCRIPT_PATH = path.join(__dirname, '..', 'get-oob-detail.js');
// Small catalog shaped like a fetched one (see lib/oob-catalog.js).
const CATALOG = path.join(__dirname, 'fixtures', 'oob-catalog');
const INDEX_PATH = path.join(CATALOG, 'react', 'OOB_INDEX.md');

// ---------------------------------------------------------------------------
// Pure-function tests (parser + formatter)
// ---------------------------------------------------------------------------

test('parseIndex returns a Map keyed by composite name', () => {
  const md = fs.readFileSync(INDEX_PATH, 'utf8');
  const composites = parseIndex(md);
  assert.ok(composites instanceof Map);
  assert.equal(composites.size, 9);
  for (const name of ['Form', 'LoginForm', 'HeroSection', 'Header', 'FeatureCard', 'DataTable']) {
    assert.ok(composites.has(name), `missing composite: ${name}`);
  }
});

test('extractParts captures a **Variants:** vocabulary block terminated by blank line', () => {
  const section = [
    '### Demo',
    '',
    '```ts',
    'interface X {}',
    '```',
    '',
    '```tsx',
    '<Demo />',
    '```',
    '',
    '**Variants:** mix freely.',
    '- `variant`: a (one) · b (two)',
    '- `tone`: x · y',
    '**Visual axes:** composition = `variant`.',
    '',
    '**A11y:** demo a11y.',
    '',
    '---',
  ];
  const parts = extractParts(section);
  assert.match(parts.variants, /^\*\*Variants:\*\* mix freely\./);
  assert.match(parts.variants, /- `variant`: a \(one\)/);
  assert.match(parts.variants, /\*\*Visual axes:\*\* composition = `variant`\.$/);
  // Variants block must not bleed into the a11y paragraph.
  assert.ok(!parts.variants.includes('A11y'), 'variants must stop before a11y');
  assert.equal(parts.a11y, '**A11y:** demo a11y.');
});

test('extractParts leaves variants null when no **Variants:** block present', () => {
  const section = ['### Bare', '', '```ts', 'interface X {}', '```'];
  const parts = extractParts(section);
  assert.equal(parts.variants, null);
});

test('formatDefault emits variants between usage and a11y when present', () => {
  const parts = {
    default_export: 'Default export: `import X from "@/components/oob/X";`',
    props: '```ts\ninterface X {}\n```',
    usage: '```tsx\n<X />\n```',
    variants: '**Variants:** a · b',
    a11y: '**A11y:** x',
    note: null,
    raw: 'irrelevant',
  };
  const out = formatDefault(parts);
  const usageIdx = out.indexOf('<X />');
  const variantsIdx = out.indexOf('**Variants:**');
  const a11yIdx = out.indexOf('**A11y:**');
  assert.ok(usageIdx < variantsIdx, 'variants come after usage');
  assert.ok(variantsIdx < a11yIdx, 'variants come before a11y');
});

test('formatPart --variants returns only the variants block', () => {
  const parts = { props: '```ts\ni\n```', usage: '```tsx\n<X/>\n```', variants: '**Variants:** a · b', a11y: '**A11y:** x', note: null, default_export: 'd', raw: 'r' };
  assert.equal(formatPart(parts, '--variants'), '**Variants:** a · b');
  assert.equal(formatPart(parts, '--variants').includes('A11y'), false);
});

test('extractParts picks first ```ts block as props and first ```tsx block as usage', () => {
  const section = [
    '### Demo',
    '',
    'Default export: `import Demo from "@/components/oob/Demo";`',
    '',
    '```ts',
    'interface DemoProps { title: string; }',
    '```',
    '',
    '```tsx',
    '<Demo title="hello" />',
    '```',
    '',
    '**A11y:** demo a11y note.',
    '',
    '---',
  ];
  const parts = extractParts(section);
  assert.equal(parts.default_export, 'Default export: `import Demo from "@/components/oob/Demo";`');
  assert.match(parts.props, /^```ts\ninterface DemoProps/);
  assert.match(parts.props, /\n```$/);
  assert.match(parts.usage, /^```tsx\n<Demo title="hello" \/>/);
  assert.equal(parts.a11y, '**A11y:** demo a11y note.');
  assert.equal(parts.note, null);
});

test('extractParts captures a multi-line **A11y:** paragraph terminated by blank line', () => {
  const section = [
    '### Demo',
    '',
    '```ts',
    'interface X {}',
    '```',
    '',
    '**A11y:** first line of a11y.',
    'second line still part of the same paragraph.',
    '',
    'something else after blank line.',
  ];
  const parts = extractParts(section);
  assert.equal(
    parts.a11y,
    '**A11y:** first line of a11y.\nsecond line still part of the same paragraph.'
  );
});

test('extractParts captures a `> **Note:**` blockquote separately from a11y', () => {
  const section = [
    '### Demo',
    '',
    '```ts',
    'interface X {}',
    '```',
    '',
    '**A11y:** demo a11y.',
    '',
    '> **Note:** this composite is special — do not use it on mobile.',
    '',
    '---',
  ];
  const parts = extractParts(section);
  assert.equal(parts.a11y, '**A11y:** demo a11y.');
  assert.match(parts.note, /^> \*\*Note:\*\* this composite is special/);
});

test('extractParts handles missing pieces gracefully (no crash, null fields)', () => {
  const section = ['### Bare', '', 'Just a heading and a description, no props block.'];
  const parts = extractParts(section);
  assert.equal(parts.props, null);
  assert.equal(parts.usage, null);
  assert.equal(parts.a11y, null);
  assert.equal(parts.note, null);
  assert.equal(parts.default_export, null);
});

test('formatDefault emits import + props + usage + a11y in order, without --- separator', () => {
  const parts = {
    default_export: 'Default export: `import X from "@/components/oob/X";`',
    props: '```ts\ninterface X {}\n```',
    usage: '```tsx\n<X />\n```',
    a11y: '**A11y:** x',
    note: null,
    raw: 'irrelevant',
  };
  const out = formatDefault(parts);
  assert.match(out, /^Default export:/);
  assert.match(out, /```ts\ninterface X \{\}\n```/);
  assert.match(out, /```tsx\n<X \/>\n```/);
  assert.match(out, /\*\*A11y:\*\* x$/);
  assert.ok(!out.includes('---'), 'default output must not include separator');
});

test('formatPart --props returns only the ts block', () => {
  const parts = { props: '```ts\ninterface X {}\n```', usage: '```tsx\n<X />\n```', a11y: '**A11y:** x', note: null, default_export: 'd', raw: 'r' };
  assert.equal(formatPart(parts, '---ignored---'), formatDefault(parts), 'unknown flag falls back to default');
  assert.equal(formatPart(parts, '--props'), '```ts\ninterface X {}\n```');
  assert.equal(formatPart(parts, '--usage'), '```tsx\n<X />\n```');
  assert.match(formatPart(parts, '--a11y'), /^\*\*A11y:\*\* x$/);
  assert.equal(formatPart(parts, '--full'), 'r');
});

test('formatPart --a11y includes the note when present', () => {
  const parts = { a11y: '**A11y:** x', note: '> **Note:** n', props: null, usage: null, default_export: null, raw: null };
  const out = formatPart(parts, '--a11y');
  assert.match(out, /\*\*A11y:\*\* x/);
  assert.match(out, /> \*\*Note:\*\* n/);
});

test('listComposites returns names sorted alphabetically', () => {
  const md = fs.readFileSync(INDEX_PATH, 'utf8');
  const names = listComposites(parseIndex(md));
  const sorted = [...names].sort();
  assert.deepEqual(names, sorted);
});

// ---------------------------------------------------------------------------
// CLI integration tests (spawn node)
// ---------------------------------------------------------------------------

function runCli(args, { catalog = CATALOG, env = {} } = {}) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.POWERPAGES_OOB_CATALOG;
  Object.assign(childEnv, env);
  const fullArgs = catalog ? [...args, '--catalog', catalog] : args;
  const result = spawnSync(process.execPath, [SCRIPT_PATH, ...fullArgs], { encoding: 'utf8', env: childEnv });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('CLI: --list prints every composite name, one per line, exit 0', () => {
  const { code, stdout } = runCli(['--list']);
  assert.equal(code, 0);
  const lines = stdout.trim().split(/\r?\n/);
  assert.ok(lines.includes('Form'));
  assert.ok(lines.includes('Header'));
  assert.ok(lines.includes('DataTable'));
  assert.equal(lines.length, 9);
});

test('CLI: --catalog may come first', () => {
  const { code, stdout } = runCli(['--catalog', CATALOG, 'Form', '--props'], { catalog: null });
  assert.equal(code, 0);
  assert.match(stdout.trim(), /^```ts/);
});

test('CLI: falls back to POWERPAGES_OOB_CATALOG when --catalog is omitted', () => {
  const { code, stdout } = runCli(['--list'], { catalog: null, env: { POWERPAGES_OOB_CATALOG: CATALOG } });
  assert.equal(code, 0);
  assert.ok(stdout.includes('Form'));
});

test('CLI: exits 2 with a fetch hint when no catalog is given', () => {
  const { code, stderr } = runCli(['Form'], { catalog: null });
  assert.equal(code, 2);
  assert.match(stderr, /--catalog <OOB_CATALOG_ROOT>/);
});

test('CLI: exits 2 when the catalog has no frameworks.json', () => {
  const { code, stderr } = runCli(['Form'], { catalog: os.tmpdir() });
  assert.equal(code, 2);
  assert.match(stderr, /frameworks\.json not found/);
});

test('CLI: default invocation for a known composite emits props + usage + a11y, exit 0', () => {
  const { code, stdout, stderr } = runCli(['Form']);
  assert.equal(code, 0, `stderr: ${stderr}`);
  assert.match(stdout, /^Default export: `import Form/);
  assert.match(stdout, /```ts/);
  assert.match(stdout, /```tsx/);
  assert.match(stdout, /\*\*A11y:\*\*/);
});

test('CLI: --props returns just the TS prop block, exit 0', () => {
  const { code, stdout } = runCli(['LoginForm', '--props']);
  assert.equal(code, 0);
  assert.match(stdout.trim(), /^```ts/);
  assert.match(stdout.trim(), /```$/);
  assert.ok(!stdout.includes('```tsx'), 'props slice must not include the usage snippet');
  assert.ok(!stdout.includes('**A11y:**'), 'props slice must not include a11y');
});

test('CLI: --variants returns the variant vocabulary for a composite that has one, exit 0', () => {
  const { code, stdout } = runCli(['HeroSection', '--variants']);
  assert.equal(code, 0);
  assert.match(stdout, /^\*\*Variants:\*\*/);
  assert.match(stdout, /`variant`:/);
  assert.ok(!stdout.includes('```ts'), 'variants slice must not include the props block');
  assert.ok(!stdout.includes('**A11y:**'), 'variants slice must not include a11y');
});

test('CLI: unknown composite exits 1 and lists valid names on stderr', () => {
  const { code, stdout, stderr } = runCli(['NoSuchThing']);
  assert.equal(code, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /Unknown composite: NoSuchThing/);
  assert.match(stderr, /Valid composites:/);
  assert.match(stderr, /Form/);
});

test('CLI: no args prints usage on stderr and exits 2', () => {
  const { code, stderr } = runCli([]);
  assert.equal(code, 2);
  assert.match(stderr, /Usage: node get-oob-detail.js/);
});

test('CLI: --help prints usage on stdout and exits 0', () => {
  const { code, stdout } = runCli(['--help']);
  assert.equal(code, 0);
  assert.match(stdout, /Usage: node get-oob-detail.js/);
});

test('CLI: unknown flag exits 2 with usage', () => {
  const { code, stderr } = runCli(['Form', '--bogus']);
  assert.equal(code, 2);
  assert.match(stderr, /Unknown flag: --bogus/);
});

test('CLI: default output for a real composite is significantly smaller than the raw section', () => {
  // The whole point of the script: default slice is leaner than what the
  // agent would have fetched with view_range. Pick Form (the biggest section).
  const md = fs.readFileSync(INDEX_PATH, 'utf8');
  const composites = parseIndex(md);
  const formSection = composites.get('Form').raw;
  const { stdout } = runCli(['Form']);
  assert.ok(
    stdout.length < formSection.length,
    `default slice (${stdout.length} chars) should be smaller than full section (${formSection.length} chars)`
  );
});

// ---------------------------------------------------------------------------
// Isolation: parseIndex against a synthetic file (no dependency on OOB_INDEX shape)
// ---------------------------------------------------------------------------

test('parseIndex parses a synthetic multi-composite file end-to-end', () => {
  const md = [
    '# Header',
    '',
    '## Quick-reference',
    '',
    'Table goes here.',
    '',
    '## Composite API reference',
    '',
    '### Alpha',
    '',
    'Default export: `import Alpha from "@/components/oob/Alpha";`',
    '',
    '```ts',
    'interface AlphaProps { a: string; }',
    '```',
    '',
    '```tsx',
    '<Alpha a="x" />',
    '```',
    '',
    '**A11y:** alpha note.',
    '',
    '---',
    '',
    '### Beta',
    '',
    'Default export: `import Beta from "@/components/oob/Beta";`',
    '',
    '```ts',
    'interface BetaProps { b: number; }',
    '```',
    '',
    '```tsx',
    '<Beta b={1} />',
    '```',
    '',
    '**A11y:** beta note.',
    '',
    '> **Note:** beta is special.',
    '',
    '## Trailing section',
    '',
    'Should not be parsed as a composite.',
  ].join('\n');

  const composites = parseIndex(md);
  assert.equal(composites.size, 2);
  assert.ok(composites.has('Alpha'));
  assert.ok(composites.has('Beta'));
  assert.equal(composites.get('Alpha').note, null);
  assert.match(composites.get('Beta').note, /beta is special/);
});

test('readIndex throws with exitCode=2 when OOB_INDEX path is unreadable', () => {
  const { readIndex } = require('../get-oob-detail');
  const bogus = path.join(os.tmpdir(), 'does-not-exist-' + Date.now() + '.md');
  assert.throws(
    () => readIndex(bogus),
    (err) => err.message.includes('Cannot read OOB_INDEX.md') && err.exitCode === 2
  );
});
