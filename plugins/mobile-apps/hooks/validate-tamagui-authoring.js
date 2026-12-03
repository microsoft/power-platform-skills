#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { inspectTamaguiSupport } = require('../scripts/inspect-tamagui-support');
const { readJsxOpeningTag, stringLiteral } = require('../scripts/lib/jsx-opening-tag');

const LEGACY_STYLES = /^(?:hoverStyle|pressStyle|focusStyle|focusVisibleStyle|disabledStyle|enterStyle|exitStyle|\$[A-Za-z]\w*)$/;
const TOKEN_PROP = /^(?:bg|background|backgroundColor|color|borderColor|fontFamily|fontSize|lineHeight|size|gap|rounded|p[xytrbl]?|m[xytrbl]?|width|height|minW|maxW|minH|maxH|top|right|bottom|left)$/;
const WEB_ONLY = /^(?:grid(?:-|$)|inline-grid$|float-|clear-|columns-|backdrop-|space-[xy]-|divide-|sticky$|fixed$|block$|inline$|inline-flex$)/;

function utilityParts(value) {
  const parts = [];
  let start = 0;
  let brackets = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === '[') brackets += 1;
    else if (value[index] === ']') brackets -= 1;
    else if (value[index] === ':' && brackets === 0) {
      parts.push(value.slice(start, index));
      start = index + 1;
    }
  }
  return { modifiers: parts, utility: value.slice(start) };
}

function validateTamaguiAuthoring(content, support, classifyUtility) {
  const issues = [];
  const warnings = [];
  const imports = [...content.matchAll(/import\s+(?:type\s+)?([^;'"]+?)\s+from\s+['"](tamagui(?:\/[^'"]*)?|@tamagui\/(?:core|tailwind|ui))['"]/g)];
  if (!imports.length) return { issues, warnings };
  const tailwind = imports.some(match => match[2] === '@tamagui/tailwind');
  if (tailwind && !support.tailwindAvailable) {
    issues.push('Tailwind requires aligned, installed Tamagui v3/core/tailwind packages sharing one core instance. Use the reviewed upgrade workflow; do not install or upgrade packages from a screen builder.');
  }
  if (support.family === 'v3' && support.issues.length) issues.push(...support.issues);
  if (support.family !== 'v3') return { issues, warnings };

  const names = new Map();
  for (const match of imports) {
    const named = match[1].match(/\{([\s\S]*?)\}/)?.[1];
    if (named) {
      for (const item of named.split(',')) {
        const binding = item.trim().match(/^(?!type\b)([\w$]+)(?:\s+as\s+([\w$]+))?$/);
        if (binding) names.set(binding[2] || binding[1], binding[1]);
      }
    }
    const namespace = match[1].match(/\*\s+as\s+([\w$]+)/);
    if (namespace) names.set(namespace[1], '*');
  }
  for (const match of content.matchAll(/<([A-Za-z_$][\w$:-]*)((?:\.[\w$]+)*)(?=[\s/<>])/g)) {
    const imported = names.get(match[1]);
    if (!imported && !tailwind) continue;
    const tag = readJsxOpeningTag(content, match.index + match[0].length);
    if (!tag) {
      if (imported) warnings.push(`Could not fully check the opening tag for ${match[1]}${match[2]}; review its props before treating this screen as validated.`);
      continue;
    }
    if (imported) {
      if ((imported === 'Sheet' && match[2] === '.Frame') || (imported === '*' && match[2] === '.Sheet.Frame')) {
        issues.push('Tamagui v3 Sheet uses Container plus Background; review surface/layout ownership instead of retaining Sheet.Frame.');
      }
      for (const [prop, value] of tag.attributes) {
        if (LEGACY_STYLES.test(prop) || (TOKEN_PROP.test(prop) && stringLiteral(value)?.startsWith('$'))) {
          issues.push('Tamagui v3 requires bare tokens and flat conditional values. Do not copy v2 $token, hoverStyle, or $media examples into this app.');
        }
        if (/^(?:color|col|placeholderTextColor)$/.test(prop) && /^(?:(?:color|gray)[1-8]|text3)$/.test(stringLiteral(value))) {
          issues.push('Use a verified readable foreground token such as text0/text1; faint v5 foreground steps need contrast review in both themes.');
        }
      }
    }
    if (tailwind && tag.attributes.has('className')) {
      const classes = stringLiteral(tag.attributes.get('className'));
      if (classes === null) {
        warnings.push('Dynamic Tailwind classes were not fully checked. Validate their resolved values on native and web; this static check does not certify them.');
        continue;
      }
      const utilities = classes.split(/\s+/).filter(Boolean);
      for (const value of utilities) {
        const { utility, modifiers } = utilityParts(value);
        if (classifyUtility && classifyUtility(value).kind === 'passthrough') {
          warnings.push(`"${value}" is not claimed by the installed grammar with the Host's baseline tokens/media. Verify any custom app definition and native rendering; do not treat this class as validated.`);
        }
        if (!modifiers.includes('web') && (WEB_ONLY.test(utility) || modifiers.some(modifier => modifier.startsWith('[')))) {
          issues.push(`"${value}" is not portable to native. Use supported flex/layout utilities or an explicit web: modifier and validate the native alternative.`);
        }
        if (/^(?:bg|text|border(?:-[trblxy])?)-\[#[\da-f]{3,8}(?:\/[\d.]+)?\]$/i.test(utility)) {
          issues.push(`"${value}" bypasses the app's semantic theme. Use the approved tokens instead of an inline hex color.`);
        }
        if (/^text-(?:(?:color|gray)[1-8]|text3)(?:\/|$)/.test(utility)) {
          issues.push(`"${value}" uses a faint foreground. Use the app's verified readable text/status token and check both themes.`);
        }
      }
    }
  }
  return { issues: [...new Set(issues)], warnings: [...new Set(warnings)] };
}

function main(input) {
  const toolName = input.tool_name || input.toolName;
  if (!['Write', 'Edit', 'MultiEdit'].includes(toolName)) return 0;
  const toolInput = input.tool_input || input.toolInput || {};
  const file = toolInput.file_path || toolInput.filePath;
  if (typeof file !== 'string' || !/\.[jt]sx?$/.test(file)
    || /(?:^|[/\\])node_modules(?:[/\\]|$)|(?:^|[/\\])src[/\\]generated(?:[/\\]|$)/.test(file)) return 0;
  const content = typeof toolInput.content === 'string' ? toolInput.content : fs.readFileSync(file, 'utf8');
  if (!/(?:from\s*|require\(\s*)['"](?:tamagui|@tamagui\/)/.test(content)) return 0;
  const root = input.cwd || process.cwd();
  if (!fs.existsSync(path.join(root, 'package.json'))) {
    process.stderr.write('[mobile-app] Cannot verify Tamagui authoring without the app package.json; version-specific UI needs inspection before completion.\n');
    return /@tamagui\/tailwind/.test(content) ? 2 : 0;
  }
  const support = inspectTamaguiSupport(root);
  let classifyUtility;
  if (support.tailwindAvailable && /from\s*['"]@tamagui\/tailwind['"]/.test(content)) {
    const projectRequire = createRequire(path.join(path.resolve(root), 'package.json'));
    const frontendRequire = createRequire(projectRequire.resolve('@tamagui/tailwind/package.json'));
    const { createPowerAppsTamaguiConfig } = projectRequire('@microsoft/power-apps-native-host/config/tamaguiConfig');
    const { createGrammarConfigView } = frontendRequire('@tamagui/style-grammar/runtime');
    const { classifyCandidate } = frontendRequire('@tamagui/style-grammar/tooling/candidate');
    const grammar = createGrammarConfigView(createPowerAppsTamaguiConfig({}));
    classifyUtility = value => classifyCandidate(value, grammar);
  }
  const result = validateTamaguiAuthoring(content, support, classifyUtility);
  for (const warning of result.warnings) process.stderr.write(`[mobile-app] WARNING: ${warning}\n`);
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

module.exports = { main, utilityParts, validateTamaguiAuthoring };
