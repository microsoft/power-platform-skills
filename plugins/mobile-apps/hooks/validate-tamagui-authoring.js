#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { inspectTamaguiSupport } = require('../scripts/inspect-tamagui-support');

const TAMAGUI_IMPORT = /(?:from\s+|require\s*\(\s*)['"](tamagui(?:\/[^'"]*)?|@tamagui\/[^'"]*)['"]/g;
const V2_REMOVED_JSX_PROP = /\b(?:pressStyle|hoverStyle|focusStyle)\s*=/;
const V2_TOKEN_PROP = /\b(?:bg|backgroundColor|color|borderColor|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|rounded|borderRadius|fontSize|size|minH|maxH|minW|maxW)\s*=\s*["']\$(?!\{)[a-zA-Z0-9_-]+["']/;
const V3_TAMAGUI_TEXT_TAG = /<(Paragraph|SizableText|Heading|H[1-6]|Label|Text)\b[^>]*\blineHeight\s*(?:=\s*\{\s*([4-9]|\d{2,})(?:\.\d+)?\s*\}|:\s*([4-9]|\d{2,})(?:\.\d+)?\b)/g;
const V3_TAILWIND_NUMERIC_SIZE = /\bclassName\s*=\s*["'][^"']*\b(?:w|h)-(?:[5-9]|10)\b[^"']*["']/;
const HAS_BOTTOM_ACTION_BAR = /<BottomActionBar\b/;
const HAS_SCROLL_VIEW = /<ScrollView\b/;
const HAS_SCROLL_BOTTOM_PADDING = /contentContainerStyle\s*=\s*\{[^}]*\b(?:paddingBottom|paddingVertical|padding)\b/;

function hasReactNativeTextImport(content) {
  return /import\s*\{[^}]*\bText\b[^}]*\}\s*from\s*['"]react-native['"]/.test(content);
}

function hasTamaguiPixelLineHeight(content) {
  const rnText = hasReactNativeTextImport(content);
  for (const match of content.matchAll(V3_TAMAGUI_TEXT_TAG)) {
    const tag = match[1];
    if (tag === 'Text' && rnText) continue;
    return true;
  }
  return false;
}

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
  if (support.family === 'v3') {
    if (V2_REMOVED_JSX_PROP.test(content)) {
      issues.push('Tamagui v3 removed pressStyle/hoverStyle/focusStyle props. Use flat conditional values (for example opacity="press:0.85") or Tailwind state utilities.');
    }
    if (/\bSheet\.Frame\b/.test(content)) {
      issues.push('Tamagui v3 removed Sheet.Frame. Use Sheet.Container and Sheet.Background instead.');
    }
    if (V2_TOKEN_PROP.test(content)) {
      issues.push('Tamagui v3 uses bare token names (or Tailwind classes), not v2 $token strings such as bg="$surface0" or size="$4".');
    }
    if (hasTamaguiPixelLineHeight(content)) {
      issues.push('Tamagui v3 treats numeric lineHeight on Tamagui Text/Paragraph (including inside style={{ lineHeight: 20 }}) as a font-size multiplier, causing giant line heights on Android/iOS. Use an explicit px string (lineHeight="20px") or Tailwind leading-[20px].');
    }
    if (/import\s*\{[^}]*\bTamaguiProvider\b[^}]*\}\s*from\s*['"]tamagui['"]/.test(content) && /<PortalProvider\b/.test(content)) {
      issues.push('TamaguiProvider from "tamagui" already mounts PortalProvider; remove the nested PortalProvider to prevent web hydration mismatches.');
    }
    if (usesTailwind && V3_TAILWIND_NUMERIC_SIZE.test(content)) {
      warnings.push('In Config v5, numeric Tailwind w-5..w-10 / h-5..h-10 classes bind to Tamagui size tokens (for example w-8 = 64px, not 32px). Use explicit bracket pixels such as w-[32px] h-[32px] for fixed-size icon buttons, steppers, and badges.');
    }
    if (HAS_BOTTOM_ACTION_BAR.test(content) && HAS_SCROLL_VIEW.test(content) && !HAS_SCROLL_BOTTOM_PADDING.test(content)) {
      warnings.push('ScrollView paired with BottomActionBar should set paddingBottom in contentContainerStyle so bottom controls stay clear of the sticky action bar on iOS and Android.');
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
