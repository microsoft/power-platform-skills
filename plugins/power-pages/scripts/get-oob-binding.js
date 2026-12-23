#!/usr/bin/env node
/**
 * get-oob-binding.js — Print the OOB-binding contract for a single component
 * or page from docs/oob-binding-map.json. The agent runs this BEFORE creating
 * or editing any file under src/components/** or src/pages/** and uses the
 * stdout as the binding context for the file.
 *
 * Usage:
 *   node get-oob-binding.js <ComponentOrPageName> --project <root>
 *   node get-oob-binding.js --require-map --project <root>     (gate check only)
 *
 * Exit codes:
 *   0  Hit (printed binding contract) OR --require-map and the map is present.
 *   1  Usage error.
 *   2  Name not present in the map.
 *   3  Map file missing.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

function usage() {
  process.stderr.write(
    'Usage: node get-oob-binding.js <ComponentOrPageName> --project <root>\n' +
      '       node get-oob-binding.js --require-map --project <root>\n'
  );
}

function findArg(argv, name) {
  const idx = argv.indexOf(`--${name}`);
  if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1];
  return null;
}

function readPropSurface(projectRoot, oobName) {
  const tsx = path.join(projectRoot, 'src', 'components', 'oob', `${oobName}.tsx`);
  if (!fs.existsSync(tsx)) return null;
  const lines = fs.readFileSync(tsx, 'utf8').split(/\r?\n/);
  return { path: tsx, totalLines: lines.length, showLines: Math.min(200, lines.length) };
}

function renderContract({ name, entry, projectRoot, allPages }) {
  const lines = [];
  lines.push(`# OOB binding contract for: ${name}`);

  // Component entry.
  if (entry && entry.oob !== undefined) {
    if (entry.oob) {
      lines.push('');
      lines.push(`SHARED COMPONENT TYPE: wrapper around OOB composite`);
      lines.push(`OOB COMPOSITE: ${entry.oob}`);
      lines.push(`EXPORT STYLE:  ${entry.exportStyle}`);
      lines.push(`IMPORT:        ${entry.import}`);
      if (entry.shadcnPrimitives && entry.shadcnPrimitives.length) {
        lines.push(`SHADCN PRIMITIVES (installed): ${entry.shadcnPrimitives.join(', ')}`);
      }
      if (entry.transitiveComposites && entry.transitiveComposites.length) {
        lines.push(`TRANSITIVE COMPOSITES (installed): ${entry.transitiveComposites.join(', ')}`);
      }
      if (entry.additionalFunctionality) {
        lines.push(`ADDITIONAL FUNCTIONALITY: ${entry.additionalFunctionality}`);
      } else if (entry.oobReason) {
        lines.push(`REASON: ${entry.oobReason}`);
      }
      if (Array.isArray(entry.usedBy)) {
        lines.push(`USED BY PAGES: ${entry.usedBy.join(', ') || '(none)'}`);
      }

      const propSurface = readPropSurface(projectRoot, entry.oob);
      if (propSurface) {
        lines.push('');
        lines.push(`PROP SURFACE: open ${propSurface.path} and read lines 1-${propSurface.showLines} BEFORE writing.`);
        lines.push('Use ONLY the prop names defined on the composite. Do NOT invent props or variants.');
      } else {
        lines.push('');
        lines.push(`PROP SURFACE: WARNING — ${entry.oob}.tsx not yet installed under src/components/oob/.`);
        lines.push('Run: node plugins/power-pages/scripts/components/install-oob-composites.js --project <root>');
      }

      lines.push('');
      lines.push('RULE: This wrapper file MUST contain the IMPORT line above verbatim and MUST compose');
      lines.push('the OOB composite to deliver the ADDITIONAL FUNCTIONALITY above. Do not rewrite the');
      lines.push('composite internals. If the wrapper would just re-export the OOB composite unchanged,');
      lines.push('STOP — delete the wrapper from the plan and list the composite under the page\'s');
      lines.push('directOob array instead so pages import it directly.');
    } else {
      lines.push('');
      lines.push('OOB COMPOSITE: (none — generative component)');
      if (entry.generativeReason) lines.push(`REASON: ${entry.generativeReason}`);
      if (Array.isArray(entry.usedBy)) {
        lines.push(`USED BY PAGES: ${entry.usedBy.join(', ') || '(none)'}`);
      }
      lines.push('');
      lines.push('RULE: Generative component — implement from scratch. Do NOT import from @/components/oob/.');
    }
    return lines.join('\n') + '\n';
  }

  // Page entry.
  if (entry && Array.isArray(entry.components)) {
    const directOob = Array.isArray(entry.directOob) ? entry.directOob : [];
    lines.push('');
    lines.push(`ROUTE: ${entry.route || '(unspecified)'}`);
    lines.push(`SHARED COMPONENTS USED: ${entry.components.join(', ') || '(none)'}`);
    lines.push(`OOB COMPOSITES USED DIRECTLY: ${directOob.join(', ') || '(none)'}`);
    lines.push('');

    if (directOob.length && allPages && allPages.directOob) {
      lines.push('Direct-OOB imports the page MUST include verbatim:');
      for (const oobName of directOob) {
        const d = allPages.directOob[oobName];
        if (d && d.import) {
          lines.push(`  - ${d.import}`);
        } else {
          lines.push(`  - ${oobName}: (not in catalog — STOP and ask user)`);
        }
      }
      lines.push('');
    }

    if (entry.components.length) {
      lines.push('For each shared component above, the page MUST import it from its existing module under');
      lines.push('src/components/. Do NOT inline duplicates. Per-component bindings:');
      lines.push('');
      if (!allPages) return lines.join('\n') + '\n';
      for (const cName of entry.components) {
        const cEntry = allPages.components[cName];
        if (!cEntry) {
          lines.push(`  - ${cName}: (not in map — STOP and ask user)`);
          continue;
        }
        if (cEntry.oob) {
          lines.push(`  - ${cName} -> wraps ${cEntry.oob}  |  ${cEntry.import}`);
        } else {
          lines.push(`  - ${cName} -> generative`);
        }
      }
      lines.push('');
      lines.push('RULE: When wiring shared components on the page, re-run');
      lines.push(`      node plugins/power-pages/scripts/get-oob-binding.js <ComponentName> --project <root>`);
      lines.push('before editing each individual component file.');
    }
    return lines.join('\n') + '\n';
  }

  // Direct-OOB entry (from map.directOob[oobName]).
  if (entry && entry.usedByPages) {
    lines.push('');
    lines.push('SHARED COMPONENT TYPE: direct OOB import (no wrapper file)');
    lines.push(`OOB COMPOSITE: ${name}`);
    if (entry.import) {
      lines.push(`IMPORT:        ${entry.import}`);
    } else {
      lines.push('IMPORT:        (not in catalog — STOP and ask user)');
    }
    if (entry.shadcnPrimitives && entry.shadcnPrimitives.length) {
      lines.push(`SHADCN PRIMITIVES (installed): ${entry.shadcnPrimitives.join(', ')}`);
    }
    if (entry.transitiveComposites && entry.transitiveComposites.length) {
      lines.push(`TRANSITIVE COMPOSITES (installed): ${entry.transitiveComposites.join(', ')}`);
    }
    lines.push(`USED DIRECTLY BY PAGES: ${entry.usedByPages.join(', ') || '(none)'}`);

    const propSurface = readPropSurface(projectRoot, name);
    if (propSurface) {
      lines.push('');
      lines.push(`PROP SURFACE: open ${propSurface.path} and read lines 1-${propSurface.showLines} BEFORE writing each page that uses it.`);
    }

    lines.push('');
    lines.push('RULE: Pages listed above MUST contain the IMPORT line verbatim and render the OOB');
    lines.push('composite directly. Do NOT create a wrapper file for this composite — that would');
    lines.push('contradict the plan, which declared it as a direct page-level import.');
    return lines.join('\n') + '\n';
  }

  return null;
}

function main(argv) {
  const positional = argv.slice(2).filter((a) => !a.startsWith('--'));
  const name = positional[0];
  const projectArg = findArg(argv, 'project');
  const requireMapMode = argv.includes('--require-map');

  if (!projectArg) {
    usage();
    return 1;
  }
  if (!requireMapMode && !name) {
    usage();
    return 1;
  }

  const projectRoot = path.resolve(projectArg);
  const mapPath = path.join(projectRoot, 'docs', 'oob-binding-map.json');

  if (!fs.existsSync(mapPath)) {
    process.stderr.write(
      `[oob-binding] Map not found at: ${mapPath}\n` +
        '[oob-binding] Generate it: node plugins/power-pages/scripts/generate-oob-binding-map.js --project ' +
        projectRoot +
        '\n'
    );
    return 3;
  }

  if (requireMapMode) {
    process.stdout.write(`[oob-binding] OK — binding map present at ${mapPath}\n`);
    return 0;
  }

  let map;
  try {
    map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  } catch (err) {
    process.stderr.write(`[oob-binding] Failed to parse map: ${err.message}\n`);
    return 1;
  }

  const components = map.components || {};
  const pages = map.pages || {};
  const directOob = map.directOob || {};

  if (Object.prototype.hasOwnProperty.call(components, name)) {
    process.stdout.write(renderContract({ name, entry: components[name], projectRoot }));
    return 0;
  }
  if (Object.prototype.hasOwnProperty.call(pages, name)) {
    process.stdout.write(renderContract({ name, entry: pages[name], projectRoot, allPages: map }));
    return 0;
  }
  if (Object.prototype.hasOwnProperty.call(directOob, name)) {
    process.stdout.write(renderContract({ name, entry: directOob[name], projectRoot }));
    return 0;
  }

  process.stderr.write(
    `[oob-binding] '${name}' not found in map.\n` +
      `[oob-binding] Known components: ${Object.keys(components).join(', ') || '(none)'}\n` +
      `[oob-binding] Known pages: ${Object.keys(pages).join(', ') || '(none)'}\n` +
      `[oob-binding] Known direct-OOB composites: ${Object.keys(directOob).join(', ') || '(none)'}\n`
  );
  return 2;
}

if (require.main === module) {
  process.exit(main(process.argv));
}

module.exports = { main };
