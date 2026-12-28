#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { inspectTamaguiSupport } = require('../scripts/inspect-tamagui-support');

/**
 * Extracts executable Tamagui module specifiers from JS/TS source without
 * matching comments or string literals (such as migration notes or help copy).
 *
 * Recognizes:
 *   import ... from 'tamagui' / '@tamagui/tailwind'
 *   import '@tamagui/tailwind'
 *   export ... from 'tamagui'
 *   require('tamagui') / import('@tamagui/tailwind')
 */
function findTamaguiImports(content) {
  const tokens = [];
  let index = 0;

  while (index < content.length) {
    const ch = content[index];
    const next = content[index + 1];

    // Skip whitespace
    if (/\s/.test(ch)) {
      index += 1;
      continue;
    }

    // Skip line comments
    if (ch === '/' && next === '/') {
      index += 2;
      while (index < content.length && content[index] !== '\n') index += 1;
      continue;
    }

    // Skip block comments
    if (ch === '/' && next === '*') {
      index += 2;
      while (index < content.length && !(content[index] === '*' && content[index + 1] === '/')) index += 1;
      index += 2;
      continue;
    }

    // String literals: '...', "...", or static `...`
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      index += 1;
      let value = '';
      let dynamic = false;
      while (index < content.length && content[index] !== quote) {
        if (content[index] === '\\') {
          if (index + 1 < content.length) value += content[index + 1];
          index += 2;
          continue;
        }
        if (quote === '`' && content[index] === '$' && content[index + 1] === '{') {
          // Skip template interpolation body so embedded quotes/braces stay balanced.
          dynamic = true;
          index += 2;
          let depth = 1;
          while (index < content.length && depth > 0) {
            if (content[index] === '{') depth += 1;
            else if (content[index] === '}') depth -= 1;
            index += 1;
          }
          continue;
        }
        value += content[index];
        index += 1;
      }
      index += 1; // closing quote
      tokens.push({ type: dynamic ? 'other' : 'string', value });
      continue;
    }

    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      let end = index + 1;
      while (end < content.length && /[\w$]/.test(content[end])) end += 1;
      tokens.push({ type: 'ident', value: content.slice(index, end) });
      index = end;
      continue;
    }

    // Single-character punctuation relevant to import/export/require syntax
    tokens.push({ type: 'punct', value: ch });
    index += 1;
  }

  const isTamagui = (specifier) => specifier === 'tamagui' || specifier.startsWith('tamagui/') || specifier.startsWith('@tamagui/');
  const found = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];

    // require('...') or dynamic import('...')
    if (tok.type === 'ident' && (tok.value === 'require' || tok.value === 'import')) {
      const prev = tokens[i - 1];
      const isPropertyAccess = prev && prev.type === 'punct' && prev.value === '.';
      if (!isPropertyAccess
        && tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === '('
        && tokens[i + 2]?.type === 'string'
        && tokens[i + 3]?.type === 'punct' && tokens[i + 3].value === ')') {
        if (isTamagui(tokens[i + 2].value)) found.push(tokens[i + 2].value);
        i += 3;
        continue;
      }
    }

    // Side-effect import: import 'tamagui'
    if (tok.type === 'ident' && tok.value === 'import' && tokens[i + 1]?.type === 'string') {
      if (isTamagui(tokens[i + 1].value)) found.push(tokens[i + 1].value);
      i += 1;
      continue;
    }

    // Static import/export ... from '...'
    if (tok.type === 'ident' && (tok.value === 'import' || tok.value === 'export')) {
      let j = i + 1;
      while (j < tokens.length) {
        const cur = tokens[j];
        if (cur.type === 'punct' && cur.value === ';') break;
        if (cur.type === 'ident' && cur.value === 'from' && tokens[j + 1]?.type === 'string') {
          if (isTamagui(tokens[j + 1].value)) found.push(tokens[j + 1].value);
          i = j + 1;
          break;
        }
        // Stop scanning if another statement keyword appears before `from` (e.g. `export const ...`).
        if (cur.type === 'ident' && ['const', 'let', 'var', 'function', 'class', 'interface', 'enum', 'import', 'export', 'return'].includes(cur.value)) {
          break;
        }
        j += 1;
      }
    }
  }

  return found;
}

// Dependency-only validator: checks that Tamagui and @tamagui/tailwind imports
// match the app's installed, aligned packages sharing one @tamagui/core instance.
// Prop, token, and component API checks belong to TypeScript (`tsc --noEmit`)
// rather than regex source scans, which misclassify comments, string literals,
// and app-owned React Native components that happen to share a tag name.
function validateTamaguiAuthoring(content, support) {
  const issues = [];
  const warnings = [];
  const imports = findTamaguiImports(content);
  if (!imports.length) return { issues, warnings };

  const usesTailwind = imports.some(specifier => specifier === '@tamagui/tailwind');
  if (usesTailwind && !support.tailwindAvailable) {
    issues.push('Tailwind requires aligned, installed Tamagui v3/core/tailwind packages sharing one core instance. Use the reviewed upgrade workflow; do not install or upgrade packages from a screen builder.');
  }
  if (support.issues && support.issues.length) {
    issues.push(...support.issues);
  }
  if (!['v2', 'v3'].includes(support.family)) {
    issues.push(`Installed Tamagui setup (${support.family || 'unconfigured'}) is not verified. Restore the reviewed dependencies before authoring Tamagui screens.`);
  }
  return { issues: [...new Set(issues)], warnings };
}

function main(input) {
  const toolName = input.tool_name || input.toolName;
  if (!['Write', 'Edit', 'MultiEdit'].includes(toolName)) return 0;
  const toolInput = input.tool_input || input.toolInput || {};
  const file = toolInput.file_path || toolInput.filePath;
  if (typeof file !== 'string' || !/\.[jt]sx?$/.test(file)
    || /(?:^|[/\\])node_modules(?:[/\\]|$)|(?:^|[/\\])src[/\\]generated(?:[/\\]|$)/.test(file)) return 0;
  const content = typeof toolInput.content === 'string' ? toolInput.content : fs.readFileSync(file, 'utf8');
  const imports = findTamaguiImports(content);
  if (!imports.length) return 0;
  const root = input.cwd || process.cwd();
  if (!fs.existsSync(path.join(root, 'package.json'))) {
    process.stderr.write('[mobile-app] Cannot verify Tamagui authoring without the app package.json; version-specific UI needs inspection before completion.\n');
    return imports.includes('@tamagui/tailwind') ? 2 : 0;
  }
  const support = inspectTamaguiSupport(root);
  const result = validateTamaguiAuthoring(content, support);
  for (const warning of result.warnings) process.stderr.write(`[mobile-app] Tamagui authoring warning: ${warning}\n`);
  for (const issue of result.issues) process.stderr.write(`[mobile-app] Tamagui authoring: ${issue}\n`);
  return result.issues.length ? 2 : 0;
}

if (require.main === module) {
  let input = '';
  process.stdin.on('data', chunk => { input += chunk; });
  process.stdin.on('end', () => {
    try {
      process.exitCode = main(JSON.parse(input));
    } catch (error) {
      process.stderr.write(`[mobile-app] Cannot validate Tamagui authoring: ${error.message}\n`);
      process.exitCode = 2;
    }
  });
}

module.exports = { findTamaguiImports, main, validateTamaguiAuthoring };
