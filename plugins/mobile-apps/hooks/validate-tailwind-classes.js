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
 * Class names in a file with their offsets. Reads literals only:
 *   className="p-4 bg-surface1"
 *   className={selected ? 'bg-accentSoft' : 'bg-surface1'}
 *   className={`p-4 ${late && 'border-statusOverdue'}`}
 * A string that is compared (`status === 'open'`) is data, and a name glued to an interpolation
 * (`bg-${tone}`) is only part of one, so neither is reported.
 */
function classNames(content) {
  const found = [];
  const add = (text, offset) => {
    for (const match of text.matchAll(/\S+/g)) found.push({ name: match[0], index: offset + match.index });
  };

  // Scans an expression from just inside its opening brace and returns the offset after the closing one.
  const scan = (start) => {
    let index = start;
    let depth = 1;
    while (index < content.length) {
      const char = content[index];
      if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) return index + 1;
      } else if (char === '"' || char === "'") {
        const close = content.indexOf(char, index + 1);
        if (close < 0) return content.length;
        const compared = /[=!]==?\s*$/.test(content.slice(Math.max(0, index - 6), index))
          || /^\s*[=!]==?/.test(content.slice(close + 1, close + 6));
        if (!compared) add(content.slice(index + 1, close), index + 1);
        index = close;
      } else if (char === '`') {
        let from = index + 1;
        let cursor = from;
        while (cursor < content.length && content[cursor] !== '`') {
          if (content[cursor] === '$' && content[cursor + 1] === '{') {
            add(content.slice(from, cursor).replace(/\S+$/, ''), from);
            cursor = scan(cursor + 2);
            const glued = /^[^\s`$]*/.exec(content.slice(cursor))[0].length;
            cursor += glued;
            from = cursor;
          } else cursor += 1;
        }
        add(content.slice(from, cursor), from);
        index = cursor;
      }
      index += 1;
    }
    return index;
  };

  const attribute = /\bclassName\s*=\s*(?:"([^"]*)"|'([^']*)'|\{)/g;
  let match;
  while ((match = attribute.exec(content)) !== null) {
    const literal = match[1] ?? match[2];
    if (literal === undefined) attribute.lastIndex = scan(attribute.lastIndex);
    else add(literal, match.index + match[0].length - 1 - literal.length);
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
