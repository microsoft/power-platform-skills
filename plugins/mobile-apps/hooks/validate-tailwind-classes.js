#!/usr/bin/env node
'use strict';

/**
 * Explicit validator: find Tailwind classes that do nothing in this app.
 *
 * `@tamagui/tailwind` resolves each class against the app's own theme and passes a name it does not
 * know straight through. In a browser that is a missing style; on a phone the class is gone. Neither
 * TypeScript nor a web preview reports it, and the names people reach for first are often missing
 * from the Host's theme: `shadow-sm`, `text-muted`, `bg-gray-100`, `rounded-14`.
 *
 * So this asks the installed resolver, with the app's real `tamagui.config.ts`, instead of keeping a
 * list of names here that would drift from it:
 *   parseStaticStyle('bg-surface1', config) -> { backgroundColor: 'surface1' }   known
 *   parseStaticStyle('shadow-sm', config)   -> { className: 'shadow-sm' }        does nothing
 *
 * Exit codes: 0 = clean, not a Tailwind file, or the theme could not be loaded (reported, because
 * "not checked" is not a fault in the screen); 2 = block and show stderr to the model.
 */

const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

/**
 * Class names in real JSX `className` attributes, with their character offsets.
 *
 * Skips comments, ordinary JS strings, JSX text, condition operands (`['overdue', 'late'].includes(x)`),
 * glued template fragments (`bg-${tone}`), and unsupported expressions (treated as unverified rather
 * than producing false positives):
 *   className="p-4 bg-surface1"
 *   className={['overdue', 'late'].includes(status) ? 'bg-a' : 'bg-b'}
 *   className={`p-4 ${late && 'border-x'} bg-${tone} flex-1`}
 */
function classNames(content) {
  const found = [];
  const add = (text, offset) => {
    for (const match of text.matchAll(/\S+/g)) found.push({ name: match[0], index: offset + match.index });
  };

  /** Index right after a quoted string starting at `open`, honouring backslash escapes. */
  const skipString = (open) => {
    const quote = content[open];
    let i = open + 1;
    while (i < content.length) {
      if (content[i] === '\\') { i += 2; continue; }
      if (content[i] === quote) return i + 1;
      i += 1;
    }
    return content.length;
  };

  /** Index right after a `//` or `/*` comment starting at `open`, or `open` if none. */
  const skipComment = (open) => {
    if (content[open] === '/' && content[open + 1] === '/') {
      const nl = content.indexOf('\n', open + 2);
      return nl < 0 ? content.length : nl + 1;
    }
    if (content[open] === '/' && content[open + 1] === '*') {
      const end = content.indexOf('*/', open + 2);
      return end < 0 ? content.length : end + 2;
    }
    return open;
  };

  /** Index right after a balanced `{...}` block whose `{` is at `open`. */
  const skipBraces = (open) => {
    let i = open + 1;
    let depth = 1;
    while (i < content.length && depth > 0) {
      const afterComment = skipComment(i);
      if (afterComment > i) { i = afterComment; continue; }
      const ch = content[i];
      if (ch === '"' || ch === "'") { i = skipString(i); continue; }
      if (ch === '`') { i = skipTemplate(i); continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      i += 1;
    }
    return i;
  };

  /** Index right after a template literal whose opening backtick is at `open`. */
  const skipTemplate = (open) => {
    let i = open + 1;
    while (i < content.length) {
      if (content[i] === '\\') { i += 2; continue; }
      if (content[i] === '`') return i + 1;
      if (content[i] === '$' && content[i + 1] === '{') { i = skipBraces(i + 1); continue; }
      i += 1;
    }
    return content.length;
  };

  /** Trim leading and trailing whitespace and comments from slice `[start, end)`. */
  const trimRange = (start, end) => {
    let s = start;
    let e = end;
    while (s < e) {
      if (/\s/.test(content[s])) { s += 1; continue; }
      const after = skipComment(s);
      if (after > s && after <= e) { s = after; continue; }
      break;
    }
    while (e > s && /\s/.test(content[e - 1])) e -= 1;
    // Strip trailing `/* ... */` comments if any.
    while (e - s >= 4 && content[e - 2] === '*' && content[e - 1] === '/') {
      const open = content.lastIndexOf('/*', e - 2);
      if (open < s) break;
      e = open;
      while (e > s && /\s/.test(content[e - 1])) e -= 1;
    }
    return [s, e];
  };

  /**
   * Extract class names from a single class-producing JS expression slice `[rawStart, rawEnd)`.
   * Unsupported expressions (function calls, arrays, identifiers, etc.) are treated as unverified
   * and skipped so condition arguments like `['overdue', 'late'].includes(s)` never false-positive.
   */
  const extractExpr = (rawStart, rawEnd) => {
    let [start, end] = trimRange(rawStart, rawEnd);
    if (start >= end) return;

    // Unwrap matching outer parentheses `(expr)`.
    while (content[start] === '(' && content[end - 1] === ')') {
      let depth = 0;
      let wrapsAll = true;
      for (let i = start; i < end; ) {
        const after = skipComment(i);
        if (after > i) { i = after; continue; }
        const ch = content[i];
        if (ch === '"' || ch === "'") { i = skipString(i); continue; }
        if (ch === '`') { i = skipTemplate(i); continue; }
        if (ch === '(') depth += 1;
        else if (ch === ')') {
          depth -= 1;
          if (depth === 0 && i < end - 1) { wrapsAll = false; break; }
        }
        i += 1;
      }
      if (!wrapsAll || depth !== 0) break;
      [start, end] = trimRange(start + 1, end - 1);
      if (start >= end) return;
    }

    // 1. Plain quoted string literal covering the entire expression.
    if ((content[start] === '"' || content[start] === "'") && skipString(start) === end) {
      add(content.slice(start + 1, end - 1), start + 1);
      return;
    }

    // 2. Template literal covering the entire expression.
    if (content[start] === '`' && skipTemplate(start) === end) {
      let from = start + 1;
      let i = from;
      while (i < end - 1) {
        if (content[i] === '\\') { i += 2; continue; }
        if (content[i] === '$' && content[i + 1] === '{') {
          const before = content.slice(from, i);
          const gluedLeft = before.length > 0 && !/\s$/.test(before);
          add(gluedLeft ? before.replace(/\S+$/, '') : before, from);
          const exprEnd = skipBraces(i + 1);
          const gluedRight = exprEnd < end - 1 && !/^\s/.test(content[exprEnd]);
          if (!gluedLeft && !gluedRight) extractExpr(i + 2, exprEnd - 1);
          i = exprEnd;
          if (gluedRight) {
            while (i < end - 1 && !/\s/.test(content[i]) && !(content[i] === '$' && content[i + 1] === '{')) i += 1;
          }
          from = i;
          continue;
        }
        i += 1;
      }
      add(content.slice(from, end - 1), from);
      return;
    }

    // Scan top-level operators at paren/bracket/brace depth 0.
    let depth = 0;
    let ternaryQ = -1;
    let ternaryColon = -1;
    let ternaryNest = 0;
    let logicalOp = null; // { kind: '&&' | '||' | '??', index }
    for (let i = start; i < end; ) {
      const after = skipComment(i);
      if (after > i) { i = after; continue; }
      const ch = content[i];
      if (ch === '"' || ch === "'") { i = skipString(i); continue; }
      if (ch === '`') { i = skipTemplate(i); continue; }
      if ('([{'.includes(ch)) { depth += 1; i += 1; continue; }
      if (')]}'.includes(ch)) { depth -= 1; i += 1; continue; }
      if (depth === 0) {
        const two = content.slice(i, i + 2);
        if (two === '??') {
          if (ternaryQ < 0 && !logicalOp) logicalOp = { kind: '??', index: i };
          i += 2;
          continue;
        }
        if (ch === '?' && content[i + 1] !== '.') {
          if (ternaryQ < 0) ternaryQ = i;
          else ternaryNest += 1;
          i += 1;
          continue;
        }
        if (ch === ':' && ternaryQ >= 0) {
          if (ternaryNest === 0) { ternaryColon = i; break; }
          ternaryNest -= 1;
          i += 1;
          continue;
        }
        if ((two === '||' || two === '&&') && ternaryQ < 0) {
          // Lower-precedence `||` splits ahead of `&&`.
          if (!logicalOp || (two === '||' && logicalOp.kind === '&&')) logicalOp = { kind: two, index: i };
          i += 2;
          continue;
        }
      }
      i += 1;
    }

    // 3. Ternary: condition is data (skip); both result branches produce classes.
    if (ternaryQ >= 0 && ternaryColon > ternaryQ) {
      extractExpr(ternaryQ + 1, ternaryColon);
      extractExpr(ternaryColon + 1, end);
      return;
    }

    // 4. Logical operators: `cond && classes` skips `cond`; `a || b` / `a ?? b` inspect both sides.
    if (logicalOp) {
      if (logicalOp.kind !== '&&') extractExpr(start, logicalOp.index);
      extractExpr(logicalOp.index + 2, end);
    }
  };

  // Walk source to find actual JSX opening tags and their `className=` attributes only.
  for (let i = 0; i < content.length; ) {
    const afterComment = skipComment(i);
    if (afterComment > i) { i = afterComment; continue; }
    const ch = content[i];
    if (ch === '"' || ch === "'") { i = skipString(i); continue; }
    if (ch === '`') { i = skipTemplate(i); continue; }

    if (ch === '<' && /[A-Za-z_]/.test(content[i + 1] || '')) {
      let j = i + 1;
      while (j < content.length && /[\w.$]/.test(content[j])) j += 1;
      // Only a JSX opening tag if followed by whitespace, `/`, or `>`.
      if (j < content.length && /[\s/>]/.test(content[j])) {
        while (j < content.length) {
          while (j < content.length) {
            if (/\s/.test(content[j])) { j += 1; continue; }
            const c = skipComment(j);
            if (c > j) { j = c; continue; }
            break;
          }
          if (j >= content.length || content[j] === '>') { j += 1; break; }
          if (content[j] === '/' && content[j + 1] === '>') { j += 2; break; }
          if (content[j] === '{') { j = skipBraces(j); continue; }
          if (!/[A-Za-z_]/.test(content[j])) break; // Not a JSX tag (e.g., `a < b && c`).
          const attrStart = j;
          while (j < content.length && /[\w:-]/.test(content[j])) j += 1;
          const attrName = content.slice(attrStart, j);
          while (j < content.length && /\s/.test(content[j])) j += 1;
          if (content[j] !== '=') continue; // Boolean attribute such as `disabled`.
          j += 1;
          while (j < content.length && /\s/.test(content[j])) j += 1;
          if (content[j] === '"' || content[j] === "'") {
            const valEnd = skipString(j);
            if (attrName === 'className') add(content.slice(j + 1, valEnd - 1), j + 1);
            j = valEnd;
          } else if (content[j] === '{') {
            const valEnd = skipBraces(j);
            if (attrName === 'className') extractExpr(j + 1, valEnd - 1);
            j = valEnd;
          } else break;
        }
        i = j;
        continue;
      }
    }
    i += 1;
  }

  return found;
}

/** The app's own resolver bound to its own theme. Throws when either cannot be loaded. */
function loadResolver(root) {
  const appRequire = Module.createRequire(path.join(root, 'package.json'));
  const { parseStaticStyle } = appRequire('@tamagui/tailwind');
  const ts = appRequire('typescript');
  const previous = require.extensions['.ts'];
  // The theme and the brand tokens it imports are TypeScript, which Node cannot require by itself.
  require.extensions['.ts'] = (module, filename) => {
    module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText, filename);
  };
  try {
    const config = appRequire('./tamagui.config.ts');
    const theme = config.tamaguiConfig || config.default;
    return (name) => parseStaticStyle(name, theme);
  } finally {
    if (previous) require.extensions['.ts'] = previous;
    else delete require.extensions['.ts'];
  }
}

function deadClasses(content, resolve) {
  const known = new Map();
  return classNames(content).filter(({ name }) => {
    if (!known.has(name)) {
      let style = null;
      try {
        style = resolve(name);
      } catch {
        // A resolver error means the class cannot be used either.
      }
      known.set(name, Boolean(style) && Object.keys(style).some((key) => key !== 'className'));
    }
    return !known.get(name);
  });
}

function main(input) {
  const toolName = input.tool_name || input.toolName;
  if (!['Write', 'Edit', 'MultiEdit'].includes(toolName)) return 0;
  const toolInput = input.tool_input || input.toolInput || {};
  const file = toolInput.file_path || toolInput.filePath;
  if (typeof file !== 'string' || !file.endsWith('.tsx') || /[/\\]node_modules[/\\]/.test(file)) return 0;
  const content = typeof toolInput.content === 'string' ? toolInput.content : fs.readFileSync(file, 'utf8');
  if (!/from\s+['"]@tamagui\/tailwind['"]/.test(content)) return 0;

  const root = input.cwd || process.cwd();
  let resolve;
  try {
    resolve = loadResolver(root);
  } catch (error) {
    process.stderr.write(`[mobile-app] Tailwind classes were not checked: the app's theme did not load (${String(error.message).split('\n')[0]}).\n`);
    return 0;
  }

  const dead = deadClasses(content, resolve);
  if (!dead.length) return 0;
  const line = (index) => content.slice(0, index).split('\n').length;
  process.stderr.write([
    `[mobile-app] BLOCKED: these classes do nothing in this app (${path.relative(root, file) || file}):`,
    ...dead.slice(0, 12).map(({ name, index }) => `  - ${name} (line ${line(index)})`),
    'They are not in the app\'s theme, so a phone drops them without a warning. Use the names in shared/references/tamagui-versioned-authoring.md, or an exact value such as rounded-[14px].',
    '',
  ].join('\n'));
  return 2;
}

if (require.main === module) {
  let input = '';
  process.stdin.on('data', (chunk) => { input += chunk; });
  process.stdin.on('end', () => {
    let parsed;
    try {
      parsed = JSON.parse(input);
    } catch {
      return;
    }
    process.exitCode = main(parsed);
  });
}

module.exports = { classNames, deadClasses };
