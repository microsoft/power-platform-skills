'use strict';

/**
 * Power Pages OOB — binding-map resolver.
 *
 * Thin facade over `install-oob-composites.js` that the OOB-binding tooling
 * (generate-oob-binding-map.js, get-oob-binding.js) consumes. Keeping it in
 * its own module means the installer's public surface and tests are
 * untouched while we add:
 *
 *   - resolveComposite(name)      → transitive composite + shadcn closure
 *   - detectExportStyle(name)     → 'default' | 'named' (read from the .tsx)
 *   - buildOobBindingMap(plan)    → the JSON shape persisted to disk
 *
 * Consumed by:
 *   - scripts/generate-oob-binding-map.js
 *   - scripts/get-oob-binding.js
 *   - scripts/tests/oob-resolver.test.js
 */

const fs = require('node:fs');
const path = require('node:path');

const {
  resolveComponentsRoot,
  listOobNames,
  resolvePicks,
} = require('./install-oob-composites');

const BINDING_MAP_VERSION = 1;

/**
 * Read a composite source file and decide whether its public export is default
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
  const componentsRoot = opts.componentsRoot || resolveComponentsRoot();
  const srcPath = path.join(componentsRoot, 'react', 'oob_components', `${name}.tsx`);
  if (!fs.existsSync(srcPath)) {
    throw new Error(`OOB composite '${name}' not found at ${srcPath}`);
  }
  const src = fs.readFileSync(srcPath, 'utf8');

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
 * shadcn-primitive closure. Re-uses the installer's resolvePicks() so the
 * binding map can NEVER drift from the actual install set.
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
  const componentsRoot = opts.componentsRoot || resolveComponentsRoot();
  const { oobInstallSet, shadcnInstallSet } = resolvePicks({
    picks: [name],
    componentsRoot,
  });
  const exportStyle = detectExportStyle(name, { componentsRoot });
  return {
    composite: name,
    exportStyle,
    importLine: buildImportLine(name, exportStyle),
    transitiveComposites: [...oobInstallSet].sort(),
    shadcnPrimitives: [...shadcnInstallSet].sort(),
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
 * @param {string} [opts.componentsRoot] - Catalog root override (tests).
 * @returns {object} The binding map.
 */
function buildOobBindingMap(plan, opts = {}) {
  if (!plan || typeof plan !== 'object') {
    throw new Error('plan must be a non-null object');
  }
  const framework = plan.FRAMEWORK || plan.framework || 'React';
  const componentsData = Array.isArray(plan.COMPONENTS_DATA) ? plan.COMPONENTS_DATA : [];
  const pagesData = Array.isArray(plan.PAGES_DATA) ? plan.PAGES_DATA : [];

  const componentsRoot = opts.componentsRoot || resolveComponentsRoot();
  const isReact = String(framework).toLowerCase() === 'react';

  const usedByMap = invertUsedBy(pagesData);

  // The catalog lookup is React-specific (the flat catalog ships React .tsx).
  // For non-React plans we still produce the map (usedBy + generative reasons)
  // but skip the composite resolution step.
  const knownComposites = isReact
    ? new Set(listOobNames(componentsRoot))
    : new Set();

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
      const resolved = resolveComposite(oobName, { componentsRoot });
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
      const resolved = resolveComposite(oobName, { componentsRoot });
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
    components,
    directOob,
    pages,
  };
}

module.exports = {
  BINDING_MAP_VERSION,
  detectExportStyle,
  buildImportLine,
  resolveComposite,
  invertUsedBy,
  buildOobBindingMap,
};
