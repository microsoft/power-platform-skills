#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { inspectTamaguiSupport } = require('../scripts/inspect-tamagui-support');

const TAMAGUI_IMPORT = /(?:from\s+|require\s*\(\s*)['"](tamagui(?:\/[^'"]*)?|@tamagui\/[^'"]*)['"]/g;

// Dependency-only validator: checks that Tamagui and @tamagui/tailwind imports
// match the app's installed, aligned packages sharing one @tamagui/core instance.
// Prop, token, and component API checks belong to TypeScript (`tsc --noEmit`)
// rather than regex source scans, which misclassify comments, string literals,
// and app-owned React Native components that happen to share a tag name.
function validateTamaguiAuthoring(content, support) {
  const issues = [];
  const warnings = [];
  const imports = [...content.matchAll(TAMAGUI_IMPORT)];
  if (!imports.length) return { issues, warnings };

  const usesTailwind = imports.some(match => match[1] === '@tamagui/tailwind');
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
  if (!/(?:from\s+|require\s*\(\s*)['"](?:tamagui|@tamagui\/)/.test(content)) return 0;
  const root = input.cwd || process.cwd();
  if (!fs.existsSync(path.join(root, 'package.json'))) {
    process.stderr.write('[mobile-app] Cannot verify Tamagui authoring without the app package.json; version-specific UI needs inspection before completion.\n');
    return /@tamagui\/tailwind/.test(content) ? 2 : 0;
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

module.exports = { main, validateTamaguiAuthoring };
