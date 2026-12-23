'use strict';

/**
 * Power Pages OOB — composite installer (flat-catalog version).
 *
 * Inputs: a list of OOB composites to install by name (e.g. ["Form", "DataTable"])
 * and a target React+Vite project root.
 *
 * Layout: the plugin catalog at `plugins/power-pages/components/react/` is flat:
 *
 *   shadcn_components/<kebab>.tsx   (50 shadcn primitives)
 *   oob_components/<Pascal>.tsx     (29 Power Pages composites)
 *
 * For each picked OOB composite, this script:
 *
 *   1. Reads the .tsx source and parses `import ... from '@/components/ui/<x>'`
 *      and `import ... from '@/components/oob/<X>'` lines.
 *   2. Computes the **transitive closure** of OOB composites (a composite
 *      may import a sibling composite) and the **union of shadcn primitives**
 *      reached from that closure.
 *   3. Copies the resolved files into the project, preserving the flat layout:
 *
 *        shadcn primitives  → <projectRoot>/src/components/ui/<kebab>.tsx
 *        OOB composites     → <projectRoot>/src/components/oob/<Pascal>.tsx
 *        required hooks     → <projectRoot>/src/hooks/<name>.(ts|tsx)
 *
 * Behaviour:
 *   - Idempotent: re-running with the same picks is a no-op (byte-compared).
 *   - Validates every pick up-front; unknown composite name surfaces as a
 *     thrown Error before any file is copied.
 *   - Returns a deterministic sorted summary.
 *
 * Consumed by:
 *   - scripts/components/install-oob-composites.js (CLI)
 *   - skills/create-site/SKILL.md Phase 5.2 step 3
 *   - scripts/tests/components/install-oob-composites.test.js
 */

const fs = require('node:fs');
const path = require('node:path');

const COMPONENTS_ROOT_REL = path.join('plugins', 'power-pages', 'components');

/** Walk up from startDir until `plugins/power-pages/components` is found. */
function resolveComponentsRoot(startDir) {
  let current = path.resolve(startDir || __dirname);
  for (let i = 0; i < 12; i += 1) {
    const candidate = path.join(current, COMPONENTS_ROOT_REL);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) return candidate;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  // Fall back to a path relative to this file (scripts/lib/.. -> ../components).
  return path.resolve(__dirname, '..', '..', 'components');
}

/** List every <Pascal>.tsx under oob_components/ (returns the basename without ext). */
function listOobNames(componentsRoot) {
  const dir = path.join(componentsRoot, 'react', 'oob_components');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.tsx'))
    .map((e) => e.name.slice(0, -4))
    .sort();
}

/** List every <kebab>.tsx under shadcn_components/ (returns the basename without ext). */
function listShadcnNames(componentsRoot) {
  const dir = path.join(componentsRoot, 'react', 'shadcn_components');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.tsx'))
    .map((e) => e.name.slice(0, -4))
    .sort();
}

/**
 * Parse imports from a catalog source file.
 *   - shadcn primitive imports: `from '@/components/ui/<kebab>'`
 *   - OOB composite imports (alias form): `from '@/components/oob/<Pascal>'`
 *   - OOB composite imports (relative-sibling form, catalog-internal only):
 *     `from './<Pascal>'` or `from '../<Pascal>'` — used by composites like
 *     DetailView (`./Tabs`), ListDetailSplit (`./ItemList`), CatalogView
 *     (`./ComparisonView`, `./FeatureCard`).
 * Both OOB forms feed the same transitive closure so the installer never
 * drops a sibling composite that a pick depends on.
 */
const UI_IMPORT_RE = /from\s+['"]@\/components\/ui\/([a-z0-9-]+)['"]/g;
const OOB_IMPORT_RE = /from\s+['"]@\/components\/oob\/([A-Za-z0-9-]+)['"]/g;
const OOB_RELATIVE_IMPORT_RE = /from\s+['"]\.{1,2}\/([A-Z][A-Za-z0-9]*)['"]/g;
const HOOK_IMPORT_RE = /from\s+['"]@\/hooks\/([a-z0-9-]+)['"]/g;

function parseCatalogImports(src) {
  const ui = new Set();
  const oob = new Set();
  const hooks = new Set();
  let m;
  UI_IMPORT_RE.lastIndex = 0;
  while ((m = UI_IMPORT_RE.exec(src)) !== null) ui.add(m[1]);
  OOB_IMPORT_RE.lastIndex = 0;
  while ((m = OOB_IMPORT_RE.exec(src)) !== null) oob.add(m[1]);
  OOB_RELATIVE_IMPORT_RE.lastIndex = 0;
  while ((m = OOB_RELATIVE_IMPORT_RE.exec(src)) !== null) oob.add(m[1]);
  HOOK_IMPORT_RE.lastIndex = 0;
  while ((m = HOOK_IMPORT_RE.exec(src)) !== null) hooks.add(m[1]);
  return { ui, oob, hooks };
}

function listRuntimeHooks(componentsRoot) {
  const hooksDir = path.join(componentsRoot, 'react', '_runtime', 'hooks');
  if (!fs.existsSync(hooksDir)) return new Map();
  const hooks = new Map();
  for (const entry of fs.readdirSync(hooksDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const match = /^(.+)\.(tsx?)$/.exec(entry.name);
    if (!match) continue;
    if (hooks.has(match[1])) {
      throw new Error(`duplicate runtime hook '${match[1]}' in ${hooksDir}`);
    }
    hooks.set(match[1], path.join(hooksDir, entry.name));
  }
  return hooks;
}

/**
 * Given picks (array of OOB composite names), compute:
 *   - oobInstallSet: Set of OOB composite names to copy (picks ∪ transitive oob imports)
 *   - shadcnInstallSet: Set of shadcn primitive names to copy (union across the closure)
 *   - hookInstallSet: Set of runtime hook names reached from that closure
 *
 * Throws if any pick or transitive import does not resolve to a file on disk.
 */
function resolvePicks({ picks, componentsRoot }) {
  if (!Array.isArray(picks)) throw new Error('picks must be an array');

  const oobDir = path.join(componentsRoot, 'react', 'oob_components');
  const shadcnDir = path.join(componentsRoot, 'react', 'shadcn_components');

  const knownOob = new Set(listOobNames(componentsRoot));
  const knownShadcn = new Set(listShadcnNames(componentsRoot));
  const knownHooks = listRuntimeHooks(componentsRoot);

  // Up-front validation: every pick must resolve.
  for (const pick of picks) {
    const name = typeof pick === 'string' ? pick : pick && pick.name;
    if (!name) throw new Error(`each pick must be a string or {name: string} (got ${JSON.stringify(pick)})`);
    if (!knownOob.has(name)) {
      throw new Error(
        `unknown OOB composite '${name}'. Valid: [${[...knownOob].sort().join(', ')}]`
      );
    }
  }

  const oobInstallSet = new Set();
  const shadcnInstallSet = new Set();
  const hookInstallSet = new Set();
  const hookQueue = [];
  const queue = picks.map((p) => (typeof p === 'string' ? p : p.name));

  function enqueueHook(name, owner) {
    if (!knownHooks.has(name)) {
      throw new Error(`${owner} imports '@/hooks/${name}' but no runtime hook '${name}' exists`);
    }
    if (!hookInstallSet.has(name)) {
      hookInstallSet.add(name);
      hookQueue.push(name);
    }
  }

  while (queue.length) {
    const name = queue.shift();
    if (oobInstallSet.has(name)) continue;
    if (!knownOob.has(name)) {
      throw new Error(`transitive OOB import '${name}' is not in the catalog`);
    }
    oobInstallSet.add(name);

    const src = fs.readFileSync(path.join(oobDir, `${name}.tsx`), 'utf8');
    const { ui, oob, hooks } = parseCatalogImports(src);

    for (const u of ui) {
      if (!knownShadcn.has(u)) {
        throw new Error(
          `OOB composite '${name}' imports '@/components/ui/${u}' but no shadcn primitive '${u}.tsx' exists in the catalog`
        );
      }
      shadcnInstallSet.add(u);
    }
    for (const o of oob) {
      if (o === name) continue;
      if (!oobInstallSet.has(o)) queue.push(o);
    }
    for (const hook of hooks) enqueueHook(hook, `OOB composite '${name}'`);
  }

  // Resolve sibling primitives and hooks as one graph. Hooks may themselves
  // require a primitive (use-toast -> toast).
  const shadcnQueue = [...shadcnInstallSet];
  const visitedShadcn = new Set();
  const visitedHooks = new Set();
  while (shadcnQueue.length || hookQueue.length) {
    if (shadcnQueue.length) {
      const name = shadcnQueue.shift();
      if (visitedShadcn.has(name)) continue;
      visitedShadcn.add(name);
      const src = fs.readFileSync(path.join(shadcnDir, `${name}.tsx`), 'utf8');
      const { ui, hooks } = parseCatalogImports(src);
      for (const u of ui) {
        if (!knownShadcn.has(u)) {
          throw new Error(
            `shadcn primitive '${name}' imports '@/components/ui/${u}' but no such primitive exists`
          );
        }
        if (!shadcnInstallSet.has(u)) {
          shadcnInstallSet.add(u);
          shadcnQueue.push(u);
        }
      }
      for (const hook of hooks) enqueueHook(hook, `shadcn primitive '${name}'`);
      continue;
    }

    const name = hookQueue.shift();
    if (visitedHooks.has(name)) continue;
    visitedHooks.add(name);
    const src = fs.readFileSync(knownHooks.get(name), 'utf8');
    const { ui, hooks } = parseCatalogImports(src);
    for (const u of ui) {
      if (!knownShadcn.has(u)) {
        throw new Error(
          `runtime hook '${name}' imports '@/components/ui/${u}' but no such primitive exists`
        );
      }
      if (!shadcnInstallSet.has(u)) {
        shadcnInstallSet.add(u);
        shadcnQueue.push(u);
      }
    }
    for (const hook of hooks) enqueueHook(hook, `runtime hook '${name}'`);
  }

  return { oobInstallSet, shadcnInstallSet, hookInstallSet };
}

function copyFileIfChanged(srcAbs, destAbs) {
  fs.mkdirSync(path.dirname(destAbs), { recursive: true });
  const content = fs.readFileSync(srcAbs);
  if (fs.existsSync(destAbs) && fs.readFileSync(destAbs).equals(content)) {
    return 'skipped';
  }
  fs.writeFileSync(destAbs, content);
  return 'written';
}

/**
 * @param {object} opts
 * @param {string} opts.projectRoot - Absolute path to the scaffolded React+Vite project.
 * @param {string} [opts.componentsRoot] - Catalog root; auto-detected if omitted.
 * @param {Array<string | {name: string}>} opts.picks - OOB composites to install (by name).
 * @returns {object} Summary: shadcnInstalled / oobInstalled / hooksInstalled / requestedPicks / skipped.
 */
function installOobComposites({ projectRoot, componentsRoot, picks }) {
  if (!projectRoot || !fs.existsSync(projectRoot)) {
    throw new Error(`projectRoot not found: ${projectRoot}`);
  }
  if (!Array.isArray(picks)) throw new Error('picks must be an array');

  const catalogRoot = componentsRoot || resolveComponentsRoot();
  const { oobInstallSet, shadcnInstallSet, hookInstallSet } = resolvePicks({
    picks,
    componentsRoot: catalogRoot,
  });

  const shadcnSrcDir = path.join(catalogRoot, 'react', 'shadcn_components');
  const oobSrcDir = path.join(catalogRoot, 'react', 'oob_components');
  const runtimeHooks = listRuntimeHooks(catalogRoot);
  const uiDest = path.join(projectRoot, 'src', 'components', 'ui');
  const oobDest = path.join(projectRoot, 'src', 'components', 'oob');
  const hooksDest = path.join(projectRoot, 'src', 'hooks');

  const shadcnInstalled = [];
  const oobInstalled = [];
  const hooksInstalled = [];
  const skipped = [];

  for (const name of [...shadcnInstallSet].sort()) {
    const status = copyFileIfChanged(
      path.join(shadcnSrcDir, `${name}.tsx`),
      path.join(uiDest, `${name}.tsx`)
    );
    if (status === 'written') shadcnInstalled.push(name);
    else skipped.push({ kind: 'shadcn', name });
  }

  for (const name of [...oobInstallSet].sort()) {
    const status = copyFileIfChanged(
      path.join(oobSrcDir, `${name}.tsx`),
      path.join(oobDest, `${name}.tsx`)
    );
    if (status === 'written') oobInstalled.push(name);
    else skipped.push({ kind: 'oob', name });
  }

  for (const name of [...hookInstallSet].sort()) {
    const src = runtimeHooks.get(name);
    const status = copyFileIfChanged(src, path.join(hooksDest, path.basename(src)));
    if (status === 'written') hooksInstalled.push(name);
    else skipped.push({ kind: 'hook', name });
  }

  return {
    requestedPicks: picks.map((p) => (typeof p === 'string' ? p : p.name)),
    shadcnInstallCount: shadcnInstallSet.size,
    oobInstallCount: oobInstallSet.size,
    hookInstallCount: hookInstallSet.size,
    shadcnInstalled,
    oobInstalled,
    hooksInstalled,
    skipped,
  };
}

module.exports = {
  resolveComponentsRoot,
  listOobNames,
  listShadcnNames,
  listRuntimeHooks,
  parseCatalogImports,
  resolvePicks,
  installOobComposites,
};
