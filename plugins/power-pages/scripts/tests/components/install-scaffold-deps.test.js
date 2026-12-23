'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  BASE_DEPS,
  VERSION_PINS,
  withVersionPin,
  RUNTIME_FILE_MAP,
  PATH_ALIAS_KEY,
  PATH_ALIAS_VALUE,
  MAIN_IMPORT_LINE,
  specifierToPackageName,
  scanCatalogNpmPackages,
  collectNpmDeps,
  copyRuntimeFiles,
  patchTsconfig,
  patchViteConfig,
  patchMainTsx,
  installScaffoldDeps,
} = require('../../lib/install-scaffold-deps');

const { createTempCatalog, createTempProject } = require('./test-helpers');

test('specifierToPackageName returns null for relative / alias / builtin / scoped without name', () => {
  assert.equal(specifierToPackageName('./foo'), null);
  assert.equal(specifierToPackageName('../bar'), null);
  assert.equal(specifierToPackageName('/abs'), null);
  assert.equal(specifierToPackageName('@/components/ui/button'), null);
  assert.equal(specifierToPackageName('node:fs'), null);
  assert.equal(specifierToPackageName('@'), null);
  assert.equal(specifierToPackageName(null), null);
  assert.equal(specifierToPackageName(''), null);
});

test('specifierToPackageName extracts unscoped + scoped packages', () => {
  assert.equal(specifierToPackageName('react'), 'react');
  assert.equal(specifierToPackageName('react-hook-form'), 'react-hook-form');
  assert.equal(specifierToPackageName('lucide-react/dist/esm/x'), 'lucide-react');
  assert.equal(specifierToPackageName('@radix-ui/react-slot'), '@radix-ui/react-slot');
  assert.equal(specifierToPackageName('@tanstack/react-table'), '@tanstack/react-table');
  assert.equal(specifierToPackageName('@radix-ui/react-dialog/inner'), '@radix-ui/react-dialog');
});

test('scanCatalogNpmPackages picks up npm packages and skips aliases / builtins', (t) => {
  const root = createTempCatalog(t, {
    primitives: [
      { name: 'button', source: "import * as React from 'react';\nimport { Slot } from '@radix-ui/react-slot';\nimport { cn } from '@/lib/utils';\nexport const Button = () => null;\n" },
    ],
    composites: [
      { name: 'Form', source: "import { useForm } from 'react-hook-form';\nimport { z } from 'zod';\nimport { Button } from '@/components/ui/button';\nimport { cn } from '@/lib/utils';\nexport default function Form(){return null}\n" },
    ],
  });
  const pkgs = scanCatalogNpmPackages(root);
  assert.ok(pkgs.has('react'));
  assert.ok(pkgs.has('@radix-ui/react-slot'));
  assert.ok(pkgs.has('react-hook-form'));
  assert.ok(pkgs.has('zod'));
  assert.ok(!pkgs.has('@/lib/utils'));
  assert.ok(!pkgs.has('@/components/ui/button'));
});

test('scanCatalogNpmPackages does not scan across non-import statements', (t) => {
  const root = createTempCatalog(t, {
    composites: [{
      name: 'Calendar',
      source: [
        "import 'sonner';",
        'export function Calendar() {',
        "  switch ('color') {",
        "    case 'blue': return null;",
        '  }',
        '}',
        "import { insetClassName } from '@/lib/layout';",
      ].join('\n'),
    }],
  });

  const pkgs = scanCatalogNpmPackages(root);
  assert.deepEqual([...pkgs], ['sonner']);
});

test('scanCatalogNpmPackages handles consecutive semicolonless and multiline imports', (t) => {
  const root = createTempCatalog(t, {
    primitives: [{
      name: 'toast',
      source: [
        'import * as AccordionPrimitive from "@radix-ui/react-accordion"',
        'import {',
        '  Provider,',
        '  Viewport,',
        '} from "@radix-ui/react-toast"',
        'import "sonner"',
        'export { Slot } from "@radix-ui/react-slot"',
      ].join('\n'),
    }],
  });

  const pkgs = scanCatalogNpmPackages(root);
  for (const expected of [
    '@radix-ui/react-accordion',
    '@radix-ui/react-toast',
    '@radix-ui/react-slot',
    'sonner',
  ]) {
    assert.ok(pkgs.has(expected), `missing ${expected}`);
  }
});

test('collectNpmDeps unions BASE_DEPS with scanned packages and filters prescaffolded', (t) => {
  const root = createTempCatalog(t, {
    primitives: [{ name: 'button', source: "import * as React from 'react';\nimport { Slot } from '@radix-ui/react-slot';\n" }],
  });
  const { prod, dev, scannedCount } = collectNpmDeps(root);
  // BASE_DEPS.prod is always present
  for (const dep of BASE_DEPS.prod) assert.ok(prod.includes(withVersionPin(dep)), `missing base prod dep ${dep}`);
  for (const dep of BASE_DEPS.dev) assert.ok(dev.includes(withVersionPin(dep)), `missing base dev dep ${dep}`);
  // Scanned dep
  assert.ok(prod.includes('@radix-ui/react-slot'));
  // react is filtered (prescaffolded by vite)
  assert.ok(!prod.includes('react'));
  // sorted
  assert.deepEqual([...prod].sort(), prod);
  assert.deepEqual([...dev].sort(), dev);
  assert.ok(scannedCount >= 2);
});

test('collectNpmDeps applies VERSION_PINS and keeps template-declared react-router-dom', (t) => {
  const root = createTempCatalog(t, {
    composites: [{
      name: 'Charts',
      source: [
        "import { BarChart } from 'recharts';",
        "import { DayPicker } from 'react-day-picker';",
        "import { useReactTable } from '@tanstack/react-table';",
        "import { Link } from 'react-router-dom';",
        "import { Slot } from '@radix-ui/react-slot';",
      ].join('\n'),
    }],
  });
  const { prod } = collectNpmDeps(root);
  for (const pkg of ['recharts', 'react-day-picker', '@tanstack/react-table', 'react-hook-form']) {
    assert.ok(prod.includes(`${pkg}@${VERSION_PINS[pkg]}`), `expected ${pkg} pinned to ${VERSION_PINS[pkg]}`);
    assert.ok(!prod.includes(pkg), `unpinned ${pkg} must not be installed`);
  }
  assert.ok(prod.includes('@radix-ui/react-slot'), 'unpinned packages stay bare');
  assert.ok(!prod.some((d) => d.startsWith('react-router-dom')), 'react-router-dom comes from the site template');
});

test('BASE_DEPS pins tailwindcss to v3.x (runtime configs are v3-shaped)', () => {
  // Regression guard: the _runtime/ files copied into every scaffolded site
  // (globals.css `@tailwind` directives, classic tailwind.config.js shape,
  // postcss.config.js using `tailwindcss` directly) are all v3 syntax.
  // Tailwind v4 dropped the PostCSS plugin and the classic config file shape,
  // so an unpinned install breaks `npm run dev`. The dep must be pinned to ^3.
  const twEntries = BASE_DEPS.dev.filter((d) => d === 'tailwindcss' || d.startsWith('tailwindcss@'));
  assert.equal(twEntries.length, 1, 'expected exactly one tailwindcss entry in BASE_DEPS.dev');
  assert.match(twEntries[0], /^tailwindcss@\^?3(\.|$)/, `tailwindcss must be pinned to v3.x, got "${twEntries[0]}"`);
});

test('copyRuntimeFiles copies all RUNTIME_FILE_MAP entries; idempotent', (t) => {
  const cat = createTempCatalog(t);
  const proj = createTempProject(t);
  const first = copyRuntimeFiles(cat, proj);
  assert.equal(first.written.length, RUNTIME_FILE_MAP.length);
  assert.equal(first.skipped.length, 0);
  // Every dest exists
  for (const { dest } of RUNTIME_FILE_MAP) {
    assert.ok(fs.existsSync(path.join(proj, dest)), `missing dest ${dest}`);
  }
  // Second run is a no-op
  const second = copyRuntimeFiles(cat, proj);
  assert.equal(second.written.length, 0);
  assert.equal(second.skipped.length, RUNTIME_FILE_MAP.length);
});

test('copyRuntimeFiles defers hooks until their OOB dependencies are selected', (t) => {
  const cat = createTempCatalog(t);
  const proj = createTempProject(t);
  copyRuntimeFiles(cat, proj);
  assert.ok(!fs.existsSync(path.join(proj, 'src', 'hooks', 'use-toast.ts')));
  assert.ok(!fs.existsSync(path.join(proj, 'src', 'hooks', 'use-mobile.tsx')));
});

test('patchTsconfig adds baseUrl + @/* alias once', (t) => {
  const proj = createTempProject(t);
  const a = patchTsconfig(path.join(proj, 'tsconfig.json'));
  assert.equal(a.patched, true);
  const parsed = JSON.parse(fs.readFileSync(path.join(proj, 'tsconfig.json'), 'utf8'));
  assert.equal(parsed.compilerOptions.baseUrl, '.');
  assert.deepEqual(parsed.compilerOptions.paths[PATH_ALIAS_KEY], PATH_ALIAS_VALUE);
  const b = patchTsconfig(path.join(proj, 'tsconfig.json'));
  assert.equal(b.patched, false);
  assert.equal(b.alreadyPresent, true);
});

test('patchViteConfig adds path import + alias once', (t) => {
  const proj = createTempProject(t);
  const a = patchViteConfig(path.join(proj, 'vite.config.ts'));
  assert.equal(a.patched, true);
  const src = fs.readFileSync(path.join(proj, 'vite.config.ts'), 'utf8');
  assert.match(src, /from\s+['"]node:path['"]/);
  assert.match(src, /'@':\s*path\.resolve\(__dirname,\s*'\.\/src'\)/);
  const b = patchViteConfig(path.join(proj, 'vite.config.ts'));
  assert.equal(b.alreadyPresent, true);
});

test('patchMainTsx prepends globals import once', (t) => {
  const proj = createTempProject(t);
  const a = patchMainTsx(path.join(proj, 'src', 'main.tsx'));
  assert.equal(a.patched, true);
  const src = fs.readFileSync(path.join(proj, 'src', 'main.tsx'), 'utf8');
  assert.ok(src.startsWith(MAIN_IMPORT_LINE));
  const b = patchMainTsx(path.join(proj, 'src', 'main.tsx'));
  assert.equal(b.alreadyPresent, true);
});

test('installScaffoldDeps end-to-end (skipNpmInstall) writes everything', (t) => {
  const cat = createTempCatalog(t, {
    primitives: [{ name: 'button', source: "import '@radix-ui/react-slot';\n" }],
  });
  const proj = createTempProject(t, { withTsconfigApp: true });
  const result = installScaffoldDeps({
    projectRoot: proj,
    componentsRoot: cat,
    skipNpmInstall: true,
  });
  assert.equal(result.npmInstall.skipped, true);
  assert.ok(result.deps.prod.length > 0);
  assert.equal(result.runtime.written.length, RUNTIME_FILE_MAP.length);
  assert.equal(result.edits.tsconfig.patched, true);
  assert.equal(result.edits.tsconfigApp.patched, true);
  assert.equal(result.edits.viteConfig.patched, true);
  assert.equal(result.edits.mainTsx.patched, true);
});

test('runNpmInstall is invoked twice (dev + prod) when not skipped', (t) => {
  const cat = createTempCatalog(t);
  const proj = createTempProject(t);
  const calls = [];
  const fakeRunner = (cmd, args) => {
    calls.push({ cmd, args });
    return { status: 0, stdout: '', stderr: '' };
  };
  installScaffoldDeps({ projectRoot: proj, componentsRoot: cat, runner: fakeRunner });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args.slice(0, 2), ['install', '-D']);
  assert.equal(calls[1].args[0], 'install');
  assert.notEqual(calls[1].args[1], '-D');
});

test('installScaffoldDeps throws on bad project root', () => {
  assert.throws(() => installScaffoldDeps({ projectRoot: '/no/such/dir', componentsRoot: '/tmp', skipNpmInstall: true }), /projectRoot not found/);
});
