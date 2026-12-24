'use strict';

/**
 * Power Pages OOB — binding-map resolver.
 *
 * Reads a fetched OOB catalog (see lib/oob-catalog.js) and resolves what the
 * OOB-binding tooling needs, from the same registry items the catalog CLI
 * (`powerpages-oob.mjs add`) installs — so the map cannot drift from the
 * install set:
 *
 *   - resolveComposite(name)      → transitive composite + shadcn closure
 *   - detectExportStyle(name)     → 'default' | 'named' (read from the source)
 *   - buildOobBindingMap(plan)    → the JSON shape persisted to disk
 *
 * Every catalog-reading function takes `opts.catalog` (a describeCatalog()
 * result) or `opts.catalogRoot`; POWERPAGES_OOB_CATALOG is the fallback.
 *
 * Consumed by:
 *   - scripts/generate-oob-binding-map.js
 *   - scripts/tests/oob-resolver.test.js
 */

const fs = require('node:fs');
const path = require('node:path');

const { describeCatalog, resolveCatalogRoot } = require('./oob-catalog');

const BINDING_MAP_VERSION = 1;
const REGISTRY_SCOPE = '@powerpages/';

function loadCatalog(opts = {}) {
  if (opts.catalog) return opts.catalog;
  return describeCatalog(resolveCatalogRoot(opts.catalogRoot, opts.env));
}

function kebab(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();
}

function readRegistryItem(catalog, itemName) {
  const file = path.join(catalog.registry, `${itemName}.json`);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Composite name of a registry:component item (its title, else the file basename). */
function compositeName(item) {
  if (item.title) return item.title;
  const file = item.files && item.files[0] && item.files[0].path;
  return file ? path.basename(file, path.extname(file)) : item.name;
}

/** Composite names the catalog can install or resolve: registry `oob-*` items plus unpublished composites. */
function listOobNames(opts = {}) {
  const catalog = loadCatalog(opts);
  const names = new Set(catalog.unpublished);
  for (const file of fs.readdirSync(catalog.registry)) {
    if (!file.startsWith('oob-') || !file.endsWith('.json')) continue;
    const item = JSON.parse(fs.readFileSync(path.join(catalog.registry, file), 'utf8'));
    if (item.type === 'registry:component') names.add(compositeName(item));
  }
  return [...names].sort();
}

function compositeSource(name, catalog) {
  const item = readRegistryItem(catalog, `oob-${kebab(name)}`);
  if (item && item.files && item.files[0] && typeof item.files[0].content === 'string') {
    return item.files[0].content;
  }
  if (catalog.composites && catalog.unpublished.includes(name)) {
    const file = path.join(catalog.composites, `${name}.tsx`);
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  }
  throw new Error(`OOB composite '${name}' not found in the catalog at ${catalog.root}`);
}

/**
 * Read a composite's source and decide whether its public export is default
 * or named. Used to build the exact `import` line the agent must include.
 *
 * Rules (in order):
 *   1. If the file contains `export default ...` → 'default'.
 *   2. If the file contains `export { <PascalName> ... }` or
 *      `export const <PascalName>` or `export function <PascalName>` → 'named'.
 *   3. Otherwise default-assume 'default' (matches the create-site SKILL.md
 *      convention, but we surface a warning marker for the caller).
 */
function detectExportStyle(name, opts = {}) {
  const src = compositeSource(name, loadCatalog(opts));

  if (/^\s*export\s+default\s+/m.test(src)) return 'default';

  const namedRe = new RegExp(
    String.raw`(^|\W)export\s+(?:const|function|class)\s+${name}\b|export\s*\{[^}]*\b${name}\b[^}]*\}`,
    'm'
  );
  if (namedRe.test(src)) return 'named';

  // Sensible default: prefer default-export, matches the documented convention.
  return 'default';
}

/** Build the exact `import` line for an OOB composite given its export style. */
function buildImportLine(name, exportStyle) {
  if (exportStyle === 'named') {
    return `import { ${name} } from "@/components/oob/${name}";`;
  }
  return `import ${name} from "@/components/oob/${name}";`;
}

/**
 * Resolve a single OOB composite to its transitive composite closure +
 * shadcn-primitive closure by walking registry `registryDependencies`.
 * Unpublished composites (AI controls) have no registry item and resolve to
 * themselves with no primitives.
 *
 * @returns {{
 *   composite: string,
 *   exportStyle: 'default'|'named',
 *   importLine: string,
 *   transitiveComposites: string[],
 *   shadcnPrimitives: string[],
 * }}
 */
function resolveComposite(name, opts = {}) {
  const catalog = loadCatalog(opts);
  const composites = new Set();
  const primitives = new Set();
  const root = readRegistryItem(catalog, `oob-${kebab(name)}`);

  if (root) {
    const seen = new Set();
    const queue = [root.name];
    while (queue.length) {
      const itemName = queue.shift();
      if (seen.has(itemName)) continue;
      seen.add(itemName);
      const item = readRegistryItem(catalog, itemName);
      if (!item) throw new Error(`Registry item '${itemName}' (needed by ${name}) is missing from ${catalog.registry}`);
      if (item.type === 'registry:component') composites.add(compositeName(item));
      else if (item.type === 'registry:ui') primitives.add(item.name);
      for (const dep of item.registryDependencies || []) {
        if (dep.startsWith(REGISTRY_SCOPE)) queue.push(dep.slice(REGISTRY_SCOPE.length));
      }
    }
  } else if (catalog.unpublished.includes(name)) {
    composites.add(name);
  } else {
    throw new Error(`OOB composite '${name}' not found in the catalog at ${catalog.root}`);
  }

  const exportStyle = detectExportStyle(name, { catalog });
  return {
    composite: name,
    exportStyle,
    importLine: buildImportLine(name, exportStyle),
    transitiveComposites: [...composites].sort(),
    shadcnPrimitives: [...primitives].sort(),
  };
}

/**
 * Invert PAGES_DATA[].components into a {componentName -> [pageNames]} map so
 * we can record `usedBy` on each component entry deterministically. Names are
 * compared case-sensitively (component / page names are authored PascalCase).
 */
function invertUsedBy(pagesData) {
  const usedBy = new Map();
  if (!Array.isArray(pagesData)) return usedBy;
  for (const page of pagesData) {
    if (!page || typeof page !== 'object') continue;
    const pageName = String(page.name || '');
    if (!pageName) continue;
    const components = Array.isArray(page.components) ? page.components : [];
    for (const c of components) {
      const cName = typeof c === 'string' ? c : (c && c.name);
      if (!cName) continue;
      if (!usedBy.has(cName)) usedBy.set(cName, []);
      const arr = usedBy.get(cName);
      if (!arr.includes(pageName)) arr.push(pageName);
    }
  }
  return usedBy;
}

/**
 * Build the binding map JSON object from an approved plan. Pure function — no
 * filesystem writes — so it's trivially unit-testable.
 *
 * Component-entry shape (COMPONENTS_DATA[i]) — three cases, mutually exclusive:
 *   1. Wrapper around an OOB composite (adds real functionality on top):
 *      `{ name, wrapsOob: { name, additionalFunctionality }, usedBy?, ... }`
 *      Legacy `{ name, oob: { name }, oobReason }` is still accepted and
 *      treated as a wrapper for backward compatibility.
 *   2. Generative (no OOB match):
 *      `{ name, generativeReason, ... }`
 *   3. Direct-OOB passthroughs MUST NOT appear in COMPONENTS_DATA — list the
 *      composite on the page's `directOob` array instead. The plan template
 *      enforces this in its docs but the resolver is lenient (legacy plans
 *      with a passthrough `oob: { name }` entry still work).
 *
 * Page-entry shape (PAGES_DATA[i]) gains an optional `directOob: ["Name", ...]`
 * — OOB composites the page imports directly without a wrapper file. The
 * resolver emits a top-level `directOob` block grouping each composite to the
 * pages that consume it directly.
 *
 * @param {object} plan - The same JSON object passed to render-createsite-plan.js
 *   (must contain at least FRAMEWORK, COMPONENTS_DATA, PAGES_DATA).
 * @param {object} [opts]
 * @param {object} [opts.catalog] - describeCatalog() result.
 * @param {string} [opts.catalogRoot] - Fetched catalog root (else POWERPAGES_OOB_CATALOG).
 * @returns {object} The binding map.
 */
function buildOobBindingMap(plan, opts = {}) {
  if (!plan || typeof plan !== 'object') {
    throw new Error('plan must be a non-null object');
  }
  const framework = plan.FRAMEWORK || plan.framework || 'React';
  const componentsData = Array.isArray(plan.COMPONENTS_DATA) ? plan.COMPONENTS_DATA : [];
  const pagesData = Array.isArray(plan.PAGES_DATA) ? plan.PAGES_DATA : [];

  const isReact = String(framework).toLowerCase() === 'react';

  const usedByMap = invertUsedBy(pagesData);

  // The catalog lookup is React-specific (the fetched catalog is per framework).
  // For non-React plans we still produce the map (usedBy + generative reasons)
  // but skip the composite resolution step — and need no catalog.
  const catalog = isReact ? loadCatalog(opts) : null;
  const knownComposites = isReact ? new Set(listOobNames({ catalog })) : new Set();

  const components = {};
  for (const entry of componentsData) {
    if (!entry || typeof entry !== 'object') continue;
    const name = String(entry.name || '');
    if (!name) continue;

    const usedBy = usedByMap.get(name) || [];

    // New `wrapsOob: { name, additionalFunctionality }` is preferred; legacy
    // `oob: { name }` is treated identically (wrapper around the composite).
    const wrapsEntry = entry.wrapsOob && typeof entry.wrapsOob === 'object' ? entry.wrapsOob : null;
    const legacyOob = entry.oob && typeof entry.oob === 'object' ? entry.oob : null;
    const oobName = String((wrapsEntry && wrapsEntry.name) || (legacyOob && legacyOob.name) || '');
    const wrapsReason = wrapsEntry && typeof wrapsEntry.additionalFunctionality === 'string'
      ? wrapsEntry.additionalFunctionality
      : null;

    if (oobName && isReact && knownComposites.has(oobName)) {
      const resolved = resolveComposite(oobName, { catalog });
      components[name] = {
        oob: oobName,
        wraps: oobName,
        additionalFunctionality: wrapsReason || entry.oobReason || null,
        exportStyle: resolved.exportStyle,
        import: resolved.importLine,
        shadcnPrimitives: resolved.shadcnPrimitives,
        transitiveComposites: resolved.transitiveComposites,
        oobReason: entry.oobReason || wrapsReason || null,
        usedBy,
      };
    } else {
      components[name] = {
        oob: null,
        generativeReason: entry.generativeReason || (oobName ? `OOB composite '${oobName}' not in catalog` : null),
        usedBy,
      };
    }
  }

  // Build the per-page block AND the inverted direct-OOB index in one walk.
  const pages = {};
  const directOobUsage = new Map(); // OOBName -> Set<pageName>
  for (const page of pagesData) {
    if (!page || typeof page !== 'object') continue;
    const pName = String(page.name || '');
    if (!pName) continue;
    const pageComponents = Array.isArray(page.components) ? page.components : [];
    const pageDirectOob = Array.isArray(page.directOob)
      ? page.directOob
          .map((d) => (typeof d === 'string' ? d : (d && d.name)))
          .filter((n) => typeof n === 'string' && n.length > 0)
      : [];

    pages[pName] = {
      route: page.route || null,
      components: pageComponents.map((c) => (typeof c === 'string' ? c : (c && c.name))).filter(Boolean),
      directOob: pageDirectOob,
    };

    for (const oobName of pageDirectOob) {
      if (!directOobUsage.has(oobName)) directOobUsage.set(oobName, new Set());
      directOobUsage.get(oobName).add(pName);
    }
  }

  // Resolve each direct-OOB composite (React only — same constraint as
  // wrapper resolution) so the agent and verifier know the exact import line
  // to expect inside each page file.
  const directOob = {};
  for (const [oobName, pageSet] of directOobUsage) {
    const usedByPages = [...pageSet].sort();
    if (isReact && knownComposites.has(oobName)) {
      const resolved = resolveComposite(oobName, { catalog });
      directOob[oobName] = {
        exportStyle: resolved.exportStyle,
        import: resolved.importLine,
        shadcnPrimitives: resolved.shadcnPrimitives,
        transitiveComposites: resolved.transitiveComposites,
        usedByPages,
      };
    } else {
      directOob[oobName] = {
        exportStyle: null,
        import: null,
        shadcnPrimitives: [],
        transitiveComposites: [],
        usedByPages,
        unknown: true,
      };
    }
  }

  return {
    version: BINDING_MAP_VERSION,
    generatedAt: new Date().toISOString(),
    framework,
    catalog: catalog ? { sha: catalog.sha, framework: catalog.framework } : null,
    components,
    directOob,
    pages,
  };
}

module.exports = {
  BINDING_MAP_VERSION,
  listOobNames,
  detectExportStyle,
  buildImportLine,
  resolveComposite,
  invertUsedBy,
  buildOobBindingMap,
};
