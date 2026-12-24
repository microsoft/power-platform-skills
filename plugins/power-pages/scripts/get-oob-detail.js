#!/usr/bin/env node
/**
 * get-oob-detail.js — Targeted slice extractor for OOB_INDEX.md.
 *
 * Returns just the detail the agent needs for ONE composite — never the
 * whole 40+ KB index. This is the *only* sanctioned way for the agent to
 * query the OOB composite API surface during Phase 5 page authoring.
 *
 * Usage:
 *   node get-oob-detail.js <Composite>                  # default: props + usage + variants + a11y
 *   node get-oob-detail.js <Composite> --props          # TS prop block only
 *   node get-oob-detail.js <Composite> --usage          # minimal usage snippet only
 *   node get-oob-detail.js <Composite> --variants       # variant vocabulary only (if present)
 *   node get-oob-detail.js <Composite> --a11y           # accessibility + note (if any)
 *   node get-oob-detail.js <Composite> --full           # whole section (heading + import + props + usage + a11y + note)
 *   node get-oob-detail.js --list                       # print all valid composite names
 *
 * Every form also takes `--catalog <OOB_CATALOG_ROOT>` (the `root` printed by
 * fetch-oob-catalog.js); POWERPAGES_OOB_CATALOG is the fallback.
 *
 * Exit codes:
 *   0  composite found / list rendered
 *   1  unknown composite (lists valid names on stderr)
 *   2  bad arguments / OOB_INDEX.md unreadable
 *
 * The composite name is case-sensitive and must match the `### <Name>`
 * heading in OOB_INDEX.md exactly (e.g. `Form`, `CenteredLoginForm`).
 */

'use strict';

const fs = require('node:fs');
const { describeCatalog, resolveCatalogRoot } = require('./lib/oob-catalog');

/**
 * Parse OOB_INDEX.md into a Map of composite name -> { default_export, props, usage, a11y, note, raw }.
 *
 * Each `### <Name>` H3 starts a section. Sections end at the next `### ` or
 * at the next H2 (`## `). Within a section we look for:
 *   - default_export: line starting with "Default export:"
 *   - props:          first ```ts ... ``` fenced code block
 *   - usage:          first ```tsx ... ``` fenced code block
 *   - variants:       paragraph starting with **Variants:** (single block, ends at blank line)
 *   - a11y:           paragraph starting with **A11y:** (single paragraph, ends at blank line)
 *   - note:           blockquote starting with "> **Note:**" or "> Note:" (single paragraph)
 *
 * Anything else in the section is preserved only in `raw` (used by --full).
 */
function parseIndex(markdown) {
  const lines = markdown.split(/\r?\n/);
  const composites = new Map();

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const h3 = /^### (\S+)\s*$/.exec(line);
    if (!h3) {
      i++;
      continue;
    }
    const name = h3[1];
    const startIdx = i;
    let endIdx = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      if (/^### \S/.test(lines[j]) || /^## /.test(lines[j])) {
        endIdx = j;
        break;
      }
    }
    const section = lines.slice(startIdx, endIdx);
    composites.set(name, extractParts(section));
    i = endIdx;
  }

  return composites;
}

function extractParts(sectionLines) {
  const parts = {
    default_export: null,
    props: null,
    usage: null,
    variants: null,
    a11y: null,
    note: null,
    raw: sectionLines.join('\n').replace(/\s*---\s*$/, '').trimEnd(),
  };

  // default export line
  for (const l of sectionLines) {
    if (/^Default export:/.test(l)) {
      parts.default_export = l.trim();
      break;
    }
  }

  // fenced code blocks — capture first ```ts and first ```tsx blocks
  let inFence = null;
  let buf = [];
  let fenceStart = -1;
  for (let k = 0; k < sectionLines.length; k++) {
    const l = sectionLines[k];
    const open = /^```(\w+)?\s*$/.exec(l);
    if (open && inFence === null) {
      inFence = (open[1] || '').toLowerCase();
      buf = [];
      fenceStart = k;
      continue;
    }
    if (/^```\s*$/.test(l) && inFence !== null) {
      const body = buf.join('\n');
      if (inFence === 'ts' && parts.props === null) {
        parts.props = '```ts\n' + body + '\n```';
      } else if (inFence === 'tsx' && parts.usage === null) {
        parts.usage = '```tsx\n' + body + '\n```';
      }
      inFence = null;
      buf = [];
      fenceStart = -1;
      continue;
    }
    if (inFence !== null) {
      buf.push(l);
    }
  }

  // **Variants:** vocabulary block — start at the first line beginning with
  // **Variants:** (or **Variant vocabulary:**) and continue until a blank line,
  // a `---` separator, or the next `### ` heading. Captures the variant value
  // list + any **Visual axes:** continuation lines (a tight block, no blanks).
  for (let k = 0; k < sectionLines.length; k++) {
    if (/^\*\*Variants?(?: vocabulary)?:\*\*/.test(sectionLines[k])) {
      const vBuf = [sectionLines[k]];
      for (let m = k + 1; m < sectionLines.length; m++) {
        const lm = sectionLines[m];
        if (lm.trim() === '' || /^---\s*$/.test(lm) || /^### /.test(lm)) {
          break;
        }
        vBuf.push(lm);
      }
      parts.variants = vBuf.join('\n').trimEnd();
      break;
    }
  }

  // **A11y:** paragraph — start at the first line beginning with **A11y:**
  // and continue until a blank line, a `---` separator, or a blockquote `>`.
  for (let k = 0; k < sectionLines.length; k++) {
    if (/^\*\*A11y:\*\*/.test(sectionLines[k])) {
      const a11yBuf = [sectionLines[k]];
      for (let m = k + 1; m < sectionLines.length; m++) {
        const lm = sectionLines[m];
        if (lm.trim() === '' || /^---\s*$/.test(lm) || /^>/.test(lm) || /^### /.test(lm)) {
          break;
        }
        a11yBuf.push(lm);
      }
      parts.a11y = a11yBuf.join('\n').trimEnd();
      break;
    }
  }

  // > **Note:** or > Note: blockquote (single paragraph)
  for (let k = 0; k < sectionLines.length; k++) {
    if (/^>\s+(\*\*Note:\*\*|Note:)/.test(sectionLines[k])) {
      const noteBuf = [sectionLines[k]];
      for (let m = k + 1; m < sectionLines.length; m++) {
        const lm = sectionLines[m];
        if (lm.trim() === '' || /^---\s*$/.test(lm) || /^### /.test(lm)) {
          break;
        }
        if (!/^>/.test(lm)) {
          break;
        }
        noteBuf.push(lm);
      }
      parts.note = noteBuf.join('\n').trimEnd();
      break;
    }
  }

  return parts;
}

function resolveIndexPath(catalogRoot, env = process.env) {
  try {
    return describeCatalog(resolveCatalogRoot(catalogRoot, env)).index;
  } catch (err) {
    err.exitCode = 2;
    throw err;
  }
}

function readIndex(indexPath) {
  let raw;
  try {
    raw = fs.readFileSync(indexPath, 'utf8');
  } catch (err) {
    const e = new Error(`Cannot read OOB_INDEX.md at ${indexPath}: ${err.message}`);
    e.exitCode = 2;
    throw e;
  }
  return parseIndex(raw);
}

function formatDefault(parts) {
  // Default slice: heading + import + props + usage + variants + a11y + note.
  // This is what the agent gets when it calls `node get-oob-detail.js <Composite>`
  // with no flags. Typical size: 40-100 lines vs a 100-250-line view_range.
  const out = [];
  if (parts.default_export) out.push(parts.default_export, '');
  if (parts.props) out.push(parts.props, '');
  if (parts.usage) out.push(parts.usage, '');
  if (parts.variants) out.push(parts.variants, '');
  if (parts.a11y) out.push(parts.a11y);
  if (parts.note) {
    if (parts.a11y) out.push('');
    out.push(parts.note);
  }
  return out.join('\n').trimEnd();
}

function formatPart(parts, flag) {
  switch (flag) {
    case '--props':
      return parts.props || '';
    case '--usage':
      return parts.usage || '';
    case '--variants':
      return parts.variants || '';
    case '--a11y': {
      const out = [];
      if (parts.a11y) out.push(parts.a11y);
      if (parts.note) {
        if (parts.a11y) out.push('');
        out.push(parts.note);
      }
      return out.join('\n').trimEnd();
    }
    case '--full':
      return parts.raw;
    default:
      return formatDefault(parts);
  }
}

function printUsage(stream = process.stderr) {
  stream.write(
    [
      'Usage: node get-oob-detail.js <Composite> [--props|--usage|--variants|--a11y|--full] [--catalog <OOB_CATALOG_ROOT>]',
      '       node get-oob-detail.js --list [--catalog <OOB_CATALOG_ROOT>]',
      '',
      'Default (no flag): emits props + usage + variants + a11y for the named composite.',
      'Use --list to see all valid composite names.',
      '',
    ].join('\n')
  );
}

function listComposites(composites) {
  return Array.from(composites.keys()).sort();
}

/** Remove `--catalog <root>` from argv (any position). */
function takeCatalogArg(argv) {
  const rest = [...argv];
  const i = rest.indexOf('--catalog');
  if (i < 0) return { catalogRoot: undefined, rest };
  const catalogRoot = rest[i + 1];
  rest.splice(i, 2);
  return { catalogRoot, rest };
}

function main(rawArgv, env = process.env) {
  const { catalogRoot, rest: argv } = takeCatalogArg(rawArgv);
  if (argv.length === 0) {
    printUsage();
    return 2;
  }

  if (argv[0] === '--list' || argv[0] === '-l' || argv[0] === '--help' || argv[0] === '-h') {
    if (argv[0] === '--help' || argv[0] === '-h') {
      printUsage(process.stdout);
      return 0;
    }
    const composites = readIndex(resolveIndexPath(catalogRoot, env));
    process.stdout.write(listComposites(composites).join('\n') + '\n');
    return 0;
  }

  const name = argv[0];
  const flag = argv[1];
  const ALLOWED_FLAGS = new Set(['--props', '--usage', '--variants', '--a11y', '--full']);
  if (flag && !ALLOWED_FLAGS.has(flag)) {
    process.stderr.write(`Unknown flag: ${flag}\n`);
    printUsage();
    return 2;
  }

  const composites = readIndex(resolveIndexPath(catalogRoot, env));
  if (!composites.has(name)) {
    process.stderr.write(`Unknown composite: ${name}\n`);
    process.stderr.write(`Valid composites:\n  ${listComposites(composites).join('\n  ')}\n`);
    return 1;
  }

  const out = formatPart(composites.get(name), flag);
  process.stdout.write(out + (out.endsWith('\n') ? '' : '\n'));
  return 0;
}

module.exports = {
  parseIndex,
  extractParts,
  readIndex,
  resolveIndexPath,
  takeCatalogArg,
  formatDefault,
  formatPart,
  listComposites,
  main,
};

if (require.main === module) {
  try {
    const code = main(process.argv.slice(2));
    process.exit(code);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(typeof err.exitCode === 'number' ? err.exitCode : 2);
  }
}
