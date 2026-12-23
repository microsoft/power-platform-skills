'use strict';

/**
 * Shared helpers for the components/* test files (flat-catalog version).
 *
 * The post-pivot catalog has no meta.json — it is just flat .tsx files under
 * `react/shadcn_components/` and `react/oob_components/`. These helpers
 * spin up a minimal temp catalog matching that shape so tests don't depend
 * on the real on-disk catalog.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * Create a temp catalog root with the bare `react/_runtime/` skeleton +
 * empty shadcn_components/ and oob_components/ dirs.
 *
 * Pass `{ primitives, composites }` to seed flat .tsx files.
 *   primitives: [{ name: 'button', source: '...optional tsx body...' }]
 *   composites: [{ name: 'Form', source: '...optional tsx body...' }]
 */
function createTempCatalog(t, { primitives = [], composites = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oob-cat-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const runtimeDir = path.join(root, 'react', '_runtime');
  fs.mkdirSync(path.join(runtimeDir, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(runtimeDir, 'tailwind.config.js'), 'module.exports = {};\n');
  fs.writeFileSync(path.join(runtimeDir, 'postcss.config.js'), 'module.exports = {};\n');
  fs.writeFileSync(path.join(runtimeDir, 'components.json'), '{}\n');
  fs.writeFileSync(path.join(runtimeDir, 'lib', 'utils.ts'), 'export const cn = (...x) => x.join(" ");\n');
  fs.writeFileSync(path.join(runtimeDir, 'hooks', 'use-toast.ts'), 'export function useToast(){return{};}\n');
  fs.writeFileSync(path.join(runtimeDir, 'hooks', 'use-mobile.tsx'), 'export function useIsMobile(){return false;}\n');
  fs.writeFileSync(path.join(runtimeDir, 'globals.css'), '/* test */\n');

  const shadcnDir = path.join(root, 'react', 'shadcn_components');
  const oobDir = path.join(root, 'react', 'oob_components');
  fs.mkdirSync(shadcnDir, { recursive: true });
  fs.mkdirSync(oobDir, { recursive: true });

  for (const p of primitives) {
    const body = p.source ?? `import { cn } from '@/lib/utils';\nexport function X(){return null}\n`;
    fs.writeFileSync(path.join(shadcnDir, `${p.name}.tsx`), body);
  }
  for (const c of composites) {
    const body = c.source ?? `import { cn } from '@/lib/utils';\nexport default function ${c.name}(){return null}\n`;
    fs.writeFileSync(path.join(oobDir, `${c.name}.tsx`), body);
  }

  return root;
}

/** Build a temp React+Vite project skeleton suitable for installer tests. */
function createTempProject(t, { withMain = true, withViteConfig = true, withTsconfigApp = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oob-proj-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });

  fs.writeFileSync(
    path.join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { target: 'ES2020', module: 'ESNext', jsx: 'react-jsx', strict: true },
      include: ['src'],
    }, null, 2)
  );
  if (withTsconfigApp) {
    fs.writeFileSync(
      path.join(root, 'tsconfig.app.json'),
      JSON.stringify({ compilerOptions: { target: 'ES2020' }, include: ['src'] }, null, 2)
    );
  }
  if (withViteConfig) {
    fs.writeFileSync(
      path.join(root, 'vite.config.ts'),
      "import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\n\nexport default defineConfig({\n  plugins: [react()],\n});\n"
    );
  }
  if (withMain) {
    fs.writeFileSync(
      path.join(root, 'src', 'main.tsx'),
      "import React from 'react';\nimport ReactDOM from 'react-dom/client';\nimport App from './App';\n\nReactDOM.createRoot(document.getElementById('root')!).render(<App />);\n"
    );
  }
  return root;
}

module.exports = { createTempCatalog, createTempProject };
