#!/usr/bin/env node

/**
 * Explicit validator: enforce screen-quality rules deterministically.
 *
 * Replaces these per-screen self-check rules from agents/screen-builder.md:
 *   - #20 Palette warmth (no raw grays in screens)
 *   - #29 No React Native shadow props on Tamagui components
 *   - #34 Color tokens are explicit ($color12 not $color)
 *   - #35 No raw hex outside brand/tokens.ts
 *   - #24 (partial) ListEmptyComponent — flag the "if data.length===0 above FlatList" anti-pattern
 *   - Mobile chrome/a11y guardrails observed from preview QA: safe-area clipping,
 *     bottom-anchored controls under the tab/home area, icon-only controls without
 *     labels, tappable custom stacks without roles, and too-small icon buttons.
 *
 * Fires after Write / Edit / MultiEdit on .tsx files inside `app/` or
 * `src/components/` of a generated project. Reads the tool_input from stdin,
 * scans content for forbidden patterns, exits 2 + corrective stderr to block.
 *
 * Scope:
 *   - Watches: app/(any-path)/*.tsx, src/components/(any-path)/*.tsx
 *   - Skips:   route layouts, brand/tokens.ts, tamagui.config.ts, tests,
 *              node_modules, src/generated (auto-generated), shared/samples
 *
 * Exit codes:
 *   0 = pass (clean, not watched, or unparseable input)
 *   2 = block + show stderr to model
 */

const fs = require('fs');
const path = require('path');
const { inspectTamaguiSupport } = require('../scripts/inspect-tamagui-support');

/** Walks up from `filePath` to find the owning app's `package.json` and detects Tamagui major family ('v2' | 'v3' | null). */
function detectTamaguiFamily(filePath) {
  if (typeof filePath !== 'string' || !filePath) return null;
  let dir = path.dirname(path.resolve(filePath));
  for (let depth = 0; depth < 10; depth += 1) {
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const result = inspectTamaguiSupport(dir);
        if (result && (result.family === 'v2' || result.family === 'v3')) {
          return result.family;
        }
        // Fallback when package.json declares tamagui without node_modules installed (e.g. unit fixtures).
        // Parse only the major version token so a minor version like `3.2.0` or `^3.2.0` never matches `2.`.
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const decl = { ...pkg.dependencies, ...pkg.devDependencies };
        const ver = String(decl.tamagui || decl['@tamagui/core'] || '').trim();
        const majorMatch = ver.match(/^(?:[\^~>=<\s]*)(\d+)(?:\.|$)/);
        if (majorMatch?.[1] === '2') return 'v2';
        if (majorMatch?.[1] === '3') return 'v3';
      } catch {
        return null;
      }
      return null;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

// ─── File-scope filtering ────────────────────────────────────────────────────

function isWriteTool(toolName) {
  return toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit';
}

function isWatchedFile(filePath) {
  if (typeof filePath !== 'string') return false;
  if (!/\.tsx$/i.test(filePath)) return false;

  const norm = filePath.replace(/\\/g, '/');

  // Exclusions — these legitimately contain hex / inline shadows / etc.
  const exclude = [
    /\/_layout\.tsx$/,
    /\/brand\//,
    /\/tamagui\.config\.ts/,
    /\/node_modules\//,
    /\/tests?\//,
    /\/src\/generated\//,
    /\/shared\/samples\//, // plugin source, not a generated app screen
    /\/\.expo\//,
    /\/dist\//,
    /\/build\//,
  ];
  for (const re of exclude) {
    if (re.test(norm)) return false;
  }

  // Inclusions — must be inside an `app/` or `src/components/` of a project
  return /\/app\//.test(norm) || /\/src\/components\//.test(norm);
}

// ─── Content extraction ──────────────────────────────────────────────────────

function extractContent(toolName, toolInput) {
  if (toolName === 'Write' && typeof toolInput.content === 'string') {
    return toolInput.content;
  }
  if (toolName === 'Edit' && typeof toolInput.new_string === 'string') {
    return toolInput.new_string;
  }
  if (toolName === 'MultiEdit' && Array.isArray(toolInput.edits)) {
    return toolInput.edits
      .map((e) => (e && typeof e.new_string === 'string' ? e.new_string : ''))
      .join('\n');
  }
  // Fallback: PostToolUse may have already executed the write — read from disk
  const fp = toolInput.file_path || toolInput.filePath;
  if (typeof fp === 'string' && fs.existsSync(fp)) {
    try {
      return fs.readFileSync(fp, 'utf8');
    } catch {
      return '';
    }
  }
  return '';
}

// ─── Rule 1: Forbidden vague Tamagui token shorthands ────────────────────────
// `color="$color"`, `bg="$bg"`, `color="$primary"` etc. — these don't resolve to
// any token in the default Tamagui 2 config. Builders must use $color12, $color2,
// or brand-aliased tokens.

const VAGUE_TOKEN_NAMES = new Set([
  '$color',     // missing scale digit — should be $color1..$color12
  '$bg',        // not a Tamagui token — use $background
  '$primary',   // not a Tamagui token — use $accentBase
  '$text',      // not a Tamagui token — use $color12
  '$accent',    // not a Tamagui token — use $accentBase
  '$secondary', // not a Tamagui token — use a verified project alias
  '$muted',     // not a Tamagui token — use $color10
  '$border',    // not a Tamagui token — use $borderColor
]);

function findVagueTokens(content) {
  const violations = [];
  // Match: prop=`$word` where prop is a color/bg-related Tamagui shorthand.
  // Props that resolve to color tokens in Tamagui: col, color, bg, background,
  // borderColor, borderTopColor, borderBottomColor, borderLeftColor, borderRightColor.
  const re = /\b(col|color|bg|background|borderColor|borderTopColor|borderBottomColor|borderLeftColor|borderRightColor)\s*=\s*["'](\$[a-zA-Z][a-zA-Z0-9_]*)["']/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    const prop = m[1];
    const token = m[2];
    if (VAGUE_TOKEN_NAMES.has(token)) {
      violations.push({
        rule: 'vague-token',
        match: `${prop}="${token}"`,
        fix: `Use a numbered or brand-aliased token: ${prop}="$color12" / ${prop}="$brandText" / ${prop}="$accentBase". Bare ${token} does not resolve in the default Tamagui 2 config — text becomes invisible.`,
      });
    }
  }
  return violations;
}

function findJsxOpeningTags(content, componentNames) {
  const names = [...componentNames]
    .sort((left, right) => right.length - left.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (names.length === 0) return [];

  const tags = [];
  const startRe = new RegExp(`<(${names.join('|')})(?:\\.[A-Za-z][A-Za-z0-9_]*)?(?=\\s|/?>)`, 'g');
  let startMatch;
  while ((startMatch = startRe.exec(content)) !== null) {
    let braceDepth = 0;
    let quote = null;
    let escaped = false;

    for (let index = startRe.lastIndex; index < content.length; index += 1) {
      const char = content[index];
      if (quote) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === quote) quote = null;
        continue;
      }

      // An apostrophe in a comment between props is not the start of a string:
      //   <Pressable // The row's main action opens the order
      if (char === '/' && (content[index + 1] === '/' || content[index + 1] === '*')) {
        const close = content[index + 1] === '/' ? '\n' : '*/';
        const stop = content.indexOf(close, index + 2);
        if (stop < 0) break;
        index = stop + close.length - 1;
      } else if (char === '"' || char === "'" || char === '`') quote = char;
      else if (char === '{') braceDepth += 1;
      else if (char === '}') braceDepth = Math.max(0, braceDepth - 1);
      else if (char === '>' && braceDepth === 0) {
        tags.push({
          name: startMatch[1],
          tag: content.slice(startMatch.index, index + 1),
          start: startMatch.index,
          end: index + 1,
        });
        startRe.lastIndex = index + 1;
        break;
      }
    }
  }
  return tags;
}

const isSelfClosing = (tag) => /\/\s*>$/.test(tag);

/** The content between an opening tag and its own closing tag, however many tags of that name sit inside. */
function jsxBody(content, { name, end }) {
  // `<Button.Text>` is a part of a Button, not another one, and closes with its own tag.
  const nested = findJsxOpeningTags(content.slice(end), new Set([name]))
    .filter(({ tag }) => !isSelfClosing(tag) && tag[name.length + 1] !== '.')
    .map(({ start }) => start + end);
  const closeRe = new RegExp(`</${name}\\s*>`, 'g');
  closeRe.lastIndex = end;
  let depth = 1;
  let close;
  while ((close = closeRe.exec(content)) !== null) {
    while (nested.length && nested[0] < close.index) {
      nested.shift();
      depth += 1;
    }
    depth -= 1;
    if (depth === 0) return content.slice(end, close.index);
  }
  return null;
}

const usesTailwind = (content) => /from\s+['"]@tamagui\/tailwind['"]/.test(content);

// ─── Rule 1b: Unsupported semantic button themes ────────────────────────────
// Generic theme names like theme="active" are not guaranteed by generated
// Tamagui configs. When unresolved, primary buttons can render as pale neutral
// controls and look disabled. Builders must use verified tokens or shared
// components unless the theme was explicitly present in tamagui.config.ts.

function findUnsupportedButtonThemes(content) {
  const violations = [];
  const re = /<Button\b[^>]*\btheme\s*=\s*["'](active|primary)["'][^>]*>/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    violations.push({
      rule: 'unsupported-button-theme',
      match: m[0].slice(0, 180),
      fix: 'Do not use theme="active" or theme="primary" unless that exact theme is defined in tamagui.config.ts. Use a confirmed Config v5 theme such as theme="blue", or compose explicit frame and label styles with <Button bg="$blue10"><Button.Text color="$color1">...</Button.Text></Button>.',
    });
  }
  return violations;
}

// ─── Rule 2: No raw hex outside brand/ ───────────────────────────────────────
// Match #fff, #ffffff, #FFFFFF, #fff8 etc. anywhere in the file's TSX/style content.
// Whitelist: hex inside `// brand-exception:` comments, inside string literals
// that are NOT style values (e.g. status copy mentioning "#1"), and inside
// `console.*` / `aria-label` strings.

function findRawHex(content) {
  const violations = [];
  // Strict: only flag hex that appears as the value of a known color-like prop
  // or inside a StyleSheet.create({...}) value. This avoids false positives
  // on ID strings, accessibility labels, etc.
  //
  // Patterns we flag:
  //   color="#abc"  /  color="#abcdef"  /  color="#abcdef99"
  //   bg="#..." / background="#..." / borderColor="#..."
  //   color: '#abc'  (inside StyleSheet)
  //   backgroundColor: '#abc'  (inside StyleSheet or style={{...}})
  //
  // Allowed escape: append `// brand-exception` on the same line.

  const propEqRe = /\b(col|color|bg|background|borderColor|borderTopColor|borderBottomColor|borderLeftColor|borderRightColor|tintColor|placeholderTextColor|underlineColorAndroid)\s*=\s*["'](#[0-9a-fA-F]{3,8})["'][^\n]*/g;
  let m;
  while ((m = propEqRe.exec(content)) !== null) {
    const line = m[0];
    if (/brand-exception/.test(line)) continue;
    violations.push({
      rule: 'raw-hex',
      match: `${m[1]}="${m[2]}"`,
      fix: `Replace with a Tamagui token from tamagui.config.ts (e.g. ${m[1]}="$color12" / ${m[1]}="$accentBase"). Raw hex breaks dark-mode swap and brand consistency. If this hex is intentional and brand-locked, append \`// brand-exception\` on the same line.`,
    });
  }

  // className="bg-[#ffffff]", or a stock colour such as bg-white, stays the same in dark mode.
  const classRe = /(?<![\w-])(?:bg|text|border(?:-[trblxy])?)-(?:\[#[0-9a-fA-F]{3,8}\]|(?:white|black)(?![\w-])|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|green|emerald|teal|sky|blue|indigo|violet|purple|pink|rose)-\d{2,3})[^\n]*/g;
  if (usesTailwind(content)) {
    while ((m = classRe.exec(content)) !== null) {
      if (/brand-exception/.test(m[0])) continue;
      const name = /^\S+?(?=["'`\s]|$)/.exec(m[0])[0];
      // White or black text is right on a photo or a coloured band; as a fill it breaks dark mode.
      if (/^text-(?:white|black)$/.test(name)) continue;
      violations.push({
        rule: 'raw-hex',
        match: name,
        fix: 'Use a theme colour class, which follows dark mode and the brand: bg-surface0, bg-surface1, bg-accentSoft, text-text0, text-text1, border-surface3, or a status pair such as bg-statusPendingBg with text-statusPending.',
      });
    }
  }

  const styleObjRe = /\b(color|backgroundColor|borderColor|borderTopColor|borderBottomColor|borderLeftColor|borderRightColor|tintColor)\s*:\s*['"](#[0-9a-fA-F]{3,8})['"][^\n]*/g;
  while ((m = styleObjRe.exec(content)) !== null) {
    const line = m[0];
    if (/brand-exception/.test(line)) continue;
    violations.push({
      rule: 'raw-hex',
      match: `${m[1]}: '${m[2]}'`,
      fix: `Replace with a Tamagui token reference or move the literal to brand/tokens.ts. If intentional, append \`// brand-exception\`.`,
    });
  }

  return violations;
}

// ─── Rule 3: No React Native shadow object on Tamagui components ────────────
// Tamagui 2 uses CSS-standard `boxShadow`. Raw React Native animated styles may
// still use platform shadow fields, but generated Tamagui screen code must not.

function findInlineShadows(content) {
  const violations = [];
  // Restrict this rule to opening tags for components generated as Tamagui
  // primitives. Raw Animated.View / React Native style objects legitimately use
  // the native shadow fields and must not be rewritten to CSS boxShadow.
  const re = /<(YStack|XStack|ZStack|Card|Button|Pressable)\b[^>]*(shadowOffset|shadowColor|shadowRadius|shadowOpacity)\s*(?:=|:)[^>]*>/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    violations.push({
      rule: 'inline-shadow',
      match: `${m[2]}: ...`,
      fix: 'Use Tamagui 2 `boxShadow`, for example `boxShadow="0 2px 8px $shadow3"`, or spread a verified v2 shadow token whose object contains `boxShadow`. Do not spread legacy React Native shadow objects into Tamagui components.',
    });
  }
  return violations;
}

// ─── Rule 4: ListEmptyComponent anti-pattern ─────────────────────────────────
// Flag the "if (data.length === 0) <EmptyState />" branch ABOVE a FlatList
// (which prevents pull-to-refresh on empty lists). EmptyState should live
// inside FlatList's `ListEmptyComponent` prop.
//
// Heuristic: if file contains a FlatList AND a guarded EmptyState branch that
// returns BEFORE the FlatList, flag it. Crude but catches the common bug.

function findEmptyStateAntiPattern(content) {
  const violations = [];
  // Cheap structural test: does file contain `<FlatList`?
  if (!/<FlatList\b/.test(content)) return violations;
  // Is there a guard like `if (...length === 0)` or `if (... .length < 1)` that
  // returns an EmptyState (or any JSX containing EmptyState/empty state)?
  // Look ahead rather than consume: a transient guard can span the next guard
  // when its own <LoadingState /> or <ErrorState /> isn't a target tag.
  const guardRe = /(?=if\s*\(([^)]*\.length\s*(?:===|==|<)\s*[01][^)]*)\)\s*[\s\S]{0,200}?return[\s\S]{0,400}?<(EmptyState|YStack|View)\b)/g;
  for (const match of content.matchAll(guardRe)) {
    // `loading && items.length === 0` and `error && ...` are transient
    // states, unlike an unconditional successful-empty branch.
    const transient = /^\s*(?:loading|isLoading|isFetching|isPending|error|isError)\s*&&\s*[\w.]+\.length\s*(?:===|==|<)\s*[01]\s*$/.test(match[1])
      || /^\s*[\w.]+\.length\s*(?:===|==|<)\s*[01]\s*&&\s*(?:loading|isLoading|isFetching|isPending|error|isError)\s*$/.test(match[1]);
    if (!transient && match.index < content.search(/<FlatList\b/)) {
      violations.push({
        rule: 'empty-state-branched-above-flatlist',
        match: `if (...length === 0) return <Empty/> ... <FlatList/>`,
        fix: `Move the empty state INTO FlatList's \`ListEmptyComponent\` prop. Branching above the FlatList kills pull-to-refresh on empty lists — users can't reload after a failed first fetch. Pattern: <FlatList ... ListEmptyComponent={<EmptyState .../>} />`,
      });
      break;
    }
  }
  return violations;
}

// ─── Rule 5: Safe-area + bottom chrome ──────────────────────────────────────

function findSafeAreaProblems(content) {
  const violations = [];
  const hasScreenChrome = /<SafeAreaView\b|useSafeAreaInsets\s*\(/.test(content);
  // A route may inherit native headers/tab insets from its layout. Only
  // custom chrome establishes a local need; a bare list cannot prove one.
  const hasCustomChrome = /<ScreenHeader\b/.test(content);

  // Outside its children a SafeAreaView shows the navigator's own light background, which leaves a
  // pale strip behind the status bar in dark mode. Only a device shows it: a browser has no inset.
  if (usesTailwind(content)) {
    for (const { tag } of findJsxOpeningTags(content, new Set(['SafeAreaView']))) {
      if (/backgroundColor/.test(tag) || /\bstyle=\{(?!\{)/.test(tag)) continue;
      violations.push({
        rule: 'safe-area-unpainted',
        match: tag.slice(0, 180),
        fix: 'Paint it: <SafeAreaView edges={...} style={{ flex: 1, backgroundColor: theme.surface0.val }}>, with const theme = useTheme() from tamagui.',
      });
    }
  }

  if (hasCustomChrome && !hasScreenChrome) {
    violations.push({
      rule: 'missing-safe-area-chrome',
      match: 'screen content without SafeAreaView/useSafeAreaInsets',
      fix: 'Check the owning navigator first. Give custom chrome only its uncovered safe-area edges; do not duplicate native header/tab or automatic scroll insets.',
    });
  }

  const bottomAnchoredRe = /<[^>]+\b(?:pos|position)=["']absolute["'][^>]+\bbottom=\{?([^}\s>]+)[^>]*>/g;
  let m;
  while ((m = bottomAnchoredRe.exec(content)) !== null) {
    const tag = m[0];
    if (/insets\.bottom|bottomInset|tabBarHeight/.test(tag)) continue;
    violations.push({
      rule: 'absolute-bottom-without-inset',
      match: tag.slice(0, 180),
      fix: 'Offset absolute FABs, snackbars, and sticky CTAs with b={insets.bottom + 16} (or tabBarHeight + inset) so controls clear the home indicator and tab bar.',
    });
  }

  // Branch parity guard: if the populated branch has SafeAreaView but loading/error
  // branches early-return shared states above it, headers can clip under the status bar or Dynamic Island.
  const hasSafeAreaView = /<SafeAreaView\b/.test(content);
  if (hasSafeAreaView) {
    if (/if\s*\(\s*(?:is)?loading[^)]*\)\s*return\s*<LoadingState\b/i.test(content)) {
      violations.push({
        rule: 'loading-branch-missing-safe-area',
        match: 'if (loading) return <LoadingState .../> before SafeAreaView',
        fix: 'Keep loading UI inside the same SafeAreaView/inset wrapper as the populated branch, or pass explicit insets to the loading branch wrapper so top chrome never clips.',
      });
    }
    if (/if\s*\(\s*\w*error\w*[^)]*\)\s*return\s*<ErrorState\b/i.test(content)) {
      violations.push({
        rule: 'error-branch-missing-safe-area',
        match: 'if (error) return <ErrorState .../> before SafeAreaView',
        fix: 'Keep error UI inside the same SafeAreaView/inset wrapper as the populated branch so status/header chrome remains consistent across states.',
      });
    }
  }

  return violations;
}

// ─── Rule 6b: Scanner processing spinner must be overlayed ──────────────────

function findScannerOverlayProblems(content) {
  const violations = [];
  if (!/<BarcodeScannerView\b/.test(content)) return violations;

  const hasSpinner = /<Spinner\b/.test(content);
  if (!hasSpinner) return violations;

  const spinnerInOverlayProp = /overlay\s*=\s*\{[\s\S]{0,1600}<Spinner\b/.test(content);
  if (!spinnerInOverlayProp) {
    violations.push({
      rule: 'scanner-loader-outside-overlay',
      match: '<BarcodeScannerView ...> + <Spinner ...> rendered outside overlay prop',
      fix: 'Render scanner processing feedback inside BarcodeScannerView overlay (spinner-only overlay). Do not place a separate loading card/panel above the camera preview.',
    });
  }

  return violations;
}

// ─── Rule 6: Icon-only controls need labels + roles ─────────────────────────

function isIconOnlyButton(content, button) {
  const { tag } = button;
  if (/^<Button\./.test(tag)) return false;
  const body = isSelfClosing(tag) ? '' : jsxBody(content, button);
  return body !== null && (body.trim() === ''
    ? /\bicon=/.test(tag)
    : /^\s*<Ionicons\b[^<]*\/>\s*$/.test(body));
}

function findA11yControlProblems(content) {
  const violations = [];

  const fontScalingDisabled = /\ballowFontScaling=\{false\}/g;
  for (const match of content.matchAll(fontScalingDisabled)) {
    violations.push({
      rule: 'dynamic-type-disabled',
      match: match[0],
      fix: 'Do not disable system text scaling for readable UI. Let text scale, then use numberOfLines, maxWidth, wrapping, or responsive layout to keep controls from overlapping.',
    });
  }

  for (const button of findJsxOpeningTags(content, new Set(['Button']))) {
    const { tag } = button;
    if (/^<Button\./.test(tag)) continue;
    const iconOnly = isIconOnlyButton(content, button);
    if (iconOnly && !/\b(?:aria-label|accessibilityLabel)=/.test(tag)) {
      violations.push({
        rule: 'icon-only-control-missing-label',
        match: tag.slice(0, 180),
        fix: 'Every icon-only Tamagui Button/Pressable needs `aria-label`; custom controls also need the appropriate `role` when the component does not provide one.',
      });
    }
    // Tamagui `<Button>` applies default horizontal padding (~18px/side); on a fixed-width
    // icon-only button (`width={44}`..`56`), that leaves ~8px and clips the icon on native iOS/Android.
    if (iconOnly) {
      const widthMatch = /\b(?:width|w)=\{\s*(\d+)\s*\}/.exec(tag);
      const numericWidth = widthMatch ? Number(widthMatch[1]) : null;
      const hasZeroHorizontalPadding =
        /\b(?:px|paddingHorizontal|p)=\{\s*0\s*\}|\bcircular(?:\s*=\s*\{true\}|(?=[\s/>]))/.test(tag)
        || /\b(?:px|paddingHorizontal|p)=\{[^}]*:\s*0\s*\}/.test(tag);
      if (numericWidth !== null && numericWidth <= 56 && !hasZeroHorizontalPadding) {
        violations.push({
          rule: 'icon-button-missing-zero-px',
          match: tag.slice(0, 180),
          fix: 'Add `px={0}` to fixed-width icon-only Tamagui `<Button>` controls so default horizontal padding does not clip the icon on native iOS/Android.',
        });
      }
    }
    if (/\bsize=["'](?:\$[12]|xs|sm)["']/.test(tag) && !/\bhitSlop=|\bminH=|\bheight=/.test(tag)) {
      violations.push({
        rule: 'small-touch-target-without-hitslop',
        match: tag.slice(0, 180),
        fix: 'This button size is under 44pt tall. Add minH={44}, or hitSlop={8} when it has to stay visually small.',
      });
    }
  }

  const stackTags = findJsxOpeningTags(content, new Set(['XStack', 'YStack', 'ZStack', 'Stack', 'View']));
  for (const { tag } of stackTags) {
    if (!/\bonPress\s*=/.test(tag)) continue;
    if (!/\brole=/.test(tag)) {
      violations.push({
        rule: 'custom-pressable-missing-role',
        match: tag.slice(0, 180),
        fix: 'Custom tappable Tamagui stacks must include role="button" (or the correct role) and a clear aria-label when the visual label is not enough.',
      });
    }
  }

  // Use brace-aware opening-tag parsing so self-closing controls with JSX props
  // (e.g. `<Button onPress={...} icon={<Ionicons ... />} />`) do not terminate early
  // at the inner `>` and falsely swallow a later sibling `<Button>`.
  const interactiveParents = findJsxOpeningTags(
    content,
    new Set(['Button', 'Pressable', 'TouchableOpacity', 'TouchableHighlight', 'TouchableWithoutFeedback', 'XStack', 'YStack', 'ZStack', 'Stack', 'View']),
  );
  for (const parent of interactiveParents) {
    if (!/\bonPress\s*=/.test(parent.tag) || isSelfClosing(parent.tag)) continue;
    const body = jsxBody(content, parent);
    if (body === null) continue;
    const nested = findJsxOpeningTags(body, new Set(['Button', 'Pressable', 'TouchableOpacity', 'TouchableHighlight', 'TouchableWithoutFeedback', 'Link', 'XStack', 'YStack', 'ZStack', 'Stack', 'View']))
      .some(({ name, tag }) => !/^<Button\./.test(tag)
        && (/^(?:XStack|YStack|ZStack|Stack|View)$/.test(name) ? /\bonPress\s*=/.test(tag) : true)
        && !/pointerEvents=["']none["']/.test(tag));
    if (nested) {
      violations.push({
        rule: 'nested-touch-targets',
        match: content.slice(parent.start, parent.start + 220),
        fix: 'Do not nest tappable controls inside another onPress parent. Give the row/card a single press owner, move child actions to siblings, or make decorative child overlays pointerEvents="none" so they do not intercept the parent tap.',
      });
    }
  }

  return violations;
}

// ─── Rule 7: Red/status visual discipline ───────────────────────────────────

function findStatusVisualProblems(content) {
  const violations = [];
  const largeRedHeaderRe = /<(YStack|XStack|View|Stack)\b[^>]*(?:bg|background|backgroundColor)=["']\$(?:red|status(?:Fail|Error|Danger))[89]|<(YStack|XStack|View|Stack)\b[^>]*(?:bg|background|backgroundColor)=["']\$(?:red|status(?:Fail|Error|Danger))1[0-2]/g;
  let m;
  while ((m = largeRedHeaderRe.exec(content)) !== null) {
    const tag = m[0];
    if (/height=\{?(?:1[8-9]\d|[2-9]\d\d)|minH=\{?(?:1[8-9]\d|[2-9]\d\d)|flex=\{?1/.test(tag)) {
      violations.push({
        rule: 'dominant-red-detail-header',
        match: tag.slice(0, 180),
        fix: 'Avoid full-screen-feeling red headers on detail screens. Use a compact status band, tinted red surface, or strong label plus structured details below so Fail states read as operational records, not app errors.',
      });
    }
  }

  return violations;
}

// ─── Rule 9: Single-filter & dark-mode disabled button guards ────────────────

function findCraftConsistencyProblems(content) {
  const violations = [];

  // 9a. Competing list filters: rendering an interactive filter MetricPill (`onPress` / `selected`)
  // alongside a SegmentedControl on the same screen stacks redundant filter chrome. Read-only
  // dashboard summary MetricPills without interactive filter props are allowed.
  const hasInteractiveMetricPill = findJsxOpeningTags(content, ['MetricPill']).some(
    ({ tag }) => /\b(?:onPress|selected)\s*=/.test(tag),
  );
  if (hasInteractiveMetricPill && /<SegmentedControl\b/.test(content)) {
    violations.push({
      rule: 'competing-list-filters',
      match: 'interactive <MetricPill ... /> alongside <SegmentedControl ... />',
      fix: 'Use one filter control per list: embed counts inside SegmentedControl options (`count`) instead of stacking interactive filter MetricPills above a SegmentedControl.',
    });
  }

  // 9b. Translucent opacity on a disabled primary accentBase Button still looks active in dark mode.
  for (const { tag } of findJsxOpeningTags(content, ['Button'])) {
    if (
      /\bbg=["']\$?accentBase["']/.test(tag)
      && /\bopacity=\{\s*[^}]*disabled[^}]*\}/i.test(tag)
    ) {
      violations.push({
        rule: 'translucent-disabled-primary-cta',
        match: tag.slice(0, 180),
        fix: 'Use neutral disabled tokens (`bg={disabled ? "surface2" : "accentBase"}` and `color={disabled ? "text2" : "accentOnAccent"}`) instead of translucent opacity over accentBase so disabled CTAs look clearly inactive in dark mode.',
      });
    }
  }

  return violations;
}

// ─── Rule 8: Mobile Dynamic Type & text-scaling guards ───────────────────────

function skipBalancedBraces(str, openIdx) {
  let depth = 0;
  let i = openIdx;
  while (i < str.length) {
    const ch = str[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch;
      i += 1;
      while (i < str.length && str[i] !== q) {
        if (str[i] === '\\') i += 1;
        i += 1;
      }
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return i;
}

/**
 * Extracts only the opening JSX tag's own top-level attributes (`{ name, raw }`) at brace depth 0,
 * ignoring attributes inside nested JSX prop values such as `icon={<Logo width={20} height={20} />}`.
 */
function topLevelJsxProps(tag) {
  const props = [];
  let i = tag.search(/[\s/>]/);
  if (i < 0) return props;
  while (i < tag.length) {
    while (i < tag.length && /\s/.test(tag[i])) i += 1;
    if (i >= tag.length || tag[i] === '>' || (tag[i] === '/' && tag[i + 1] === '>')) break;
    if (tag[i] === '{') {
      i = skipBalancedBraces(tag, i);
      continue;
    }
    const nameStart = i;
    while (i < tag.length && /[A-Za-z0-9_$-]/.test(tag[i])) i += 1;
    const name = tag.slice(nameStart, i);
    if (!name) {
      i += 1;
      continue;
    }
    while (i < tag.length && /\s/.test(tag[i])) i += 1;
    if (tag[i] !== '=') {
      props.push({ name, raw: '' });
      continue;
    }
    i += 1;
    while (i < tag.length && /\s/.test(tag[i])) i += 1;
    const valStart = i;
    if (tag[i] === '"' || tag[i] === "'") {
      const q = tag[i++];
      while (i < tag.length && tag[i] !== q) {
        if (tag[i] === '\\') i += 1;
        i += 1;
      }
      i += 1;
    } else if (tag[i] === '{') {
      i = skipBalancedBraces(tag, i);
    } else {
      while (i < tag.length && !/[\s/>]/.test(tag[i])) i += 1;
    }
    props.push({ name, raw: tag.slice(valStart, i) });
  }
  return props;
}

function isFixedHeightPropValue(raw) {
  return /^\{\s*\d+(?:\.\d+)?\s*\}$/.test(raw)
    || /^["']\$?\d+(?:\.\d+)?(?:px)?["']$/.test(raw)
    || /^\{\s*['"]\$?\d+(?:\.\d+)?(?:px)?['"]\s*\}$/.test(raw);
}

/**
 * True only for the published starter template's untouched `app/login.tsx` sign-in button
 * (`height="5"`), which cannot be changed until `@microsoft/power-apps-native-template`
 * releases a template update using `minH="5" py="3"`. Remove once the published template updates.
 */
function isPublishedStarterLoginButton(filePath, content, tag, rawHeight) {
  if (typeof filePath !== 'string' || !/\/app\/login\.tsx$/i.test(filePath.replace(/\\/g, '/'))) {
    return false;
  }
  return rawHeight === '"5"'
    && /<LoginFooter\b/.test(content)
    && /powerConfig\.appDisplayName/.test(content)
    && /\bonPress=\{signIn\}/.test(tag);
}

function findDynamicTypeProblems(content, { tamaguiFamily = null, filePath = '' } = {}) {
  const violations = [];

  // 8a. Fixed `height` / `h` (numeric `height={40}` or token/pixel string `height="5"` / `h="44px"`)
  // on text-bearing controls pins the vertical box (even when paired with `minH` or `px={0}`) and
  // clips enlarged Dynamic Type / Android font text. Inspect only the control's own top-level props
  // (never nested JSX props like `icon={<Logo height={20} />}`), and exempt icon-only buttons.
  for (const el of findJsxOpeningTags(content, ['Button', 'Input', 'MetricPill', 'SegmentedControl', 'FilterChipRow'])) {
    const { name, tag } = el;
    const heightProp = topLevelJsxProps(tag).find(
      (p) => (p.name === 'height' || p.name === 'h') && isFixedHeightPropValue(p.raw),
    );
    if (!heightProp) continue;
    if (name === 'Button' && isIconOnlyButton(content, el)) continue;
    if (name === 'Button' && isPublishedStarterLoginButton(filePath, content, tag, heightProp.raw)) continue;
    violations.push({
      rule: 'fixed-height-text-control',
      match: tag.slice(0, 180),
      fix: 'Remove fixed `height={...}` / `h={...}` (including token strings like `height="5"`) and use `minH={...}` plus vertical padding (`py`) so the control grows vertically under iOS Dynamic Type and Android font scaling without clipping text.',
    });
  }

  // 8b. Tight explicit pixel lineHeight (`lineHeight / fontSize < 1.2`) clips ascenders, descenders,
  // Android `includeFontPadding`, custom serif fonts, and non-Latin fallback glyphs.
  const textTags = ['Text', 'Paragraph', 'Heading', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'];
  // Only enforce the v3 bare-numeric lineHeight multiplier rule on Tamagui v3 apps (never on
  // Tamagui v2 apps, which legitimately pass numeric pixel lineHeight such as `lineHeight={34}`).
  const importsTamaguiTailwind = /from\s+['"]@tamagui\/tailwind['"]/.test(content);
  const importsTamagui = /from\s+['"]tamagui['"]/.test(content);
  const isTamaguiV3Text = importsTamaguiTailwind || (importsTamagui && tamaguiFamily !== 'v2');
  for (const { tag } of findJsxOpeningTags(content, textTags)) {
    const props = topLevelJsxProps(tag);
    const fsProp = props.find((p) => p.name === 'fontSize');
    const lhProp = props.find((p) => p.name === 'lineHeight');
    const styleProp = props.find((p) => p.name === 'style');

    const fsMatch = fsProp?.raw.match(/^\{\s*(\d+(?:\.\d+)?)\s*\}$/);
    const lhPxMatch = lhProp?.raw.match(/^(?:"(\d+(?:\.\d+)?)px"|'(\d+(?:\.\d+)?)px'|\{\s*['"](\d+(?:\.\d+)?)px['"]\s*\})$/);
    if (fsMatch && lhPxMatch) {
      const sz = Number(fsMatch[1]);
      const lh = Number(lhPxMatch[1] || lhPxMatch[2] || lhPxMatch[3]);
      if (sz > 0 && lh / sz < 1.2) {
        violations.push({
          rule: 'tight-pixel-line-height',
          match: tag.slice(0, 180),
          fix: `Increase lineHeight to at least ${Math.ceil(sz * 1.25)}px (or omit lineHeight on single-line text) so glyphs never clip across iOS, Android, custom fonts, and non-Latin scripts.`,
        });
      }
    }

    // 8c. Bare numeric lineHeight >= 4 on Tamagui v3 text multiplies fontSize (e.g. 20 * 14 = 280px)
    // in both direct JSX props (`lineHeight={24}`) and inline style (`style={{ lineHeight: 24 }}`).
    if (isTamaguiV3Text) {
      const barePropMatch = lhProp?.raw.match(/^\{\s*(\d+(?:\.\d+)?)\s*\}$/);
      const bareStyleMatch = styleProp?.raw.match(/\blineHeight\s*:\s*(\d+(?:\.\d+)?)\b/);
      const numericVal = barePropMatch
        ? Number(barePropMatch[1])
        : bareStyleMatch
          ? Number(bareStyleMatch[1])
          : null;
      if (numericVal !== null && numericVal >= 4) {
        violations.push({
          rule: 'bare-numeric-line-height',
          match: tag.slice(0, 180),
          fix: `Tamagui v3 multiplies bare numeric lineHeight (${numericVal} x fontSize) in both props and inline style. Use an explicit pixel string like "${numericVal}px" (paired >= 1.25x fontSize) or omit lineHeight on single-line text.`,
        });
      }
    }
  }

  return violations;
}

// ─── Rule 5: No raw grays — soft warning, fold into raw-hex catch ────────────
// Already handled by findRawHex (any #color is caught). Specific gray warning
// would just duplicate. Skip as a separate rule.

// ─── Aggregate ───────────────────────────────────────────────────────────────

function findAllViolations(content, options = {}) {
  return [
    ...findVagueTokens(content),
    ...findUnsupportedButtonThemes(content),
    ...findRawHex(content),
    ...findInlineShadows(content),
    ...findEmptyStateAntiPattern(content),
    ...findSafeAreaProblems(content),
    ...findScannerOverlayProblems(content),
    ...findA11yControlProblems(content),
    ...findStatusVisualProblems(content),
    ...findCraftConsistencyProblems(content),
    ...findDynamicTypeProblems(content, options),
  ];
}

function buildBlockMessage(filePath, violations) {
  const rel = path.relative(process.cwd(), filePath) || filePath;
  const lines = [];

  lines.push(
    `[mobile-app] A screen file was written with patterns known to cause silent UI bugs (invisible text, broken pull-to-refresh, dark-mode mismatch). The write was blocked; Claude will fix and retry — no action needed from you.`
  );
  lines.push('');
  lines.push(`For Claude: BLOCKED: screen-quality violations in ${rel}`);
  lines.push('');

  // Group by rule for readability
  const byRule = {};
  for (const v of violations) {
    if (!byRule[v.rule]) byRule[v.rule] = [];
    byRule[v.rule].push(v);
  }

  const ruleHeaders = {
    'vague-token': 'Vague Tamagui tokens that do not resolve in Config v5 (causes invisible text)',
    'unsupported-button-theme': 'Unsupported semantic button theme (primary CTA can look disabled)',
    'raw-hex': 'Raw hex colors in screen TSX (breaks dark-mode + brand tokens)',
    'inline-shadow': 'Inline shadow props (skip dark-mode elevation fallback)',
    'empty-state-branched-above-flatlist': 'EmptyState branched above FlatList (breaks pull-to-refresh on empty list)',
    'missing-safe-area-chrome': 'Screen content can clip under the status/header area',
    'safe-area-unpainted': 'SafeAreaView has no background (pale strip behind the status bar in dark mode)',
    'absolute-bottom-without-inset': 'Bottom-anchored controls can collide with tab bar/home indicator',
    'loading-branch-missing-safe-area': 'Loading branch can bypass safe-area wrapper',
    'error-branch-missing-safe-area': 'Error branch can bypass safe-area wrapper',
    'scanner-loader-outside-overlay': 'Scanner loader must be overlayed in camera preview',
    'icon-only-control-missing-label': 'Icon-only controls missing accessibility labels',
    'icon-button-missing-zero-px': 'Fixed-width icon-only Button missing px={0} (clips icon on native iOS/Android)',
    'small-touch-target-without-hitslop': 'Small mobile touch targets without hitSlop',
    'custom-pressable-missing-role': 'Custom tappable stacks missing accessibility roles',
    'nested-touch-targets': 'Nested touch targets can intercept parent taps',
    'dynamic-type-disabled': 'Dynamic type disabled on readable text',
    'fixed-height-text-control': 'Fixed numeric height without minH on text-bearing control (clips under Dynamic Type)',
    'tight-pixel-line-height': 'Tight explicit pixel lineHeight (< 1.2x fontSize) clips ascenders/descenders',
    'bare-numeric-line-height': 'Bare numeric lineHeight >= 4 on Tamagui v3 text multiplies fontSize',
    'dominant-red-detail-header': 'Over-dominant failure/error header treatment',
    'competing-list-filters': 'Stacked MetricPill + SegmentedControl creates competing list filters',
    'translucent-disabled-primary-cta': 'Translucent opacity on disabled accentBase CTA looks enabled in dark mode',
  };

  for (const ruleName of Object.keys(byRule)) {
    lines.push(`  ${ruleHeaders[ruleName] || ruleName}:`);
    // Show up to 5 examples per rule
    const examples = byRule[ruleName].slice(0, 5);
    for (const ex of examples) {
      lines.push(`    - ${ex.match}`);
    }
    if (byRule[ruleName].length > 5) {
      lines.push(`    ... and ${byRule[ruleName].length - 5} more`);
    }
    // One fix hint per rule (first violation's fix message)
    lines.push(`    Fix: ${byRule[ruleName][0].fix}`);
    lines.push('');
  }

  lines.push('Re-issue the Write/Edit with all violations fixed. Do NOT add `// brand-exception` to bypass — only use that for genuinely brand-locked literal colors that must NOT swap in dark mode.');
  return lines.join('\n');
}

function collectTargetFiles(targets) {
  const files = [];
  const roots = targets.length > 0 ? targets : [process.cwd()];

  function walk(target) {
    if (!fs.existsSync(target)) return;
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(target)) {
        if (entry === 'node_modules' || entry === '.expo' || entry === 'dist' || entry === 'build') continue;
        walk(path.join(target, entry));
      }
      return;
    }
    if (stat.isFile() && isWatchedFile(target)) files.push(target);
  }

  for (const target of roots) walk(path.resolve(target));
  return files;
}

function lineForMatch(content, match) {
  const idx = content.indexOf(match);
  if (idx < 0) return 1;
  return content.slice(0, idx).split(/\r?\n/).length;
}

function isAutoFixable(violation) {
  return [
    'vague-token',
    'raw-hex',
    'icon-only-control-missing-label',
    'icon-button-missing-zero-px',
    'small-touch-target-without-hitslop',
    'custom-pressable-missing-role',
    'nested-touch-targets',
    'dynamic-type-disabled',
  ].includes(violation.rule);
}

function runReportMode() {
  const targets = process.argv.filter((arg) => arg !== '--report').slice(2);
  const issues = [];
  for (const filePath of collectTargetFiles(targets)) {
    let content = '';
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
    for (const violation of findAllViolations(content, { tamaguiFamily: detectTamaguiFamily(filePath), filePath })) {
      issues.push({
        validator: 'validate-screen-quality',
        file: path.relative(process.cwd(), filePath) || filePath,
        line: lineForMatch(content, violation.match),
        rule: violation.rule,
        match: violation.match,
        fix: violation.fix,
        autoFixable: isAutoFixable(violation),
      });
    }
  }

  process.stdout.write(JSON.stringify({ validator: 'validate-screen-quality', issues }, null, 2) + '\n');
  process.exit(0);
}

// ─── stdin → exit ────────────────────────────────────────────────────────────

if (process.argv.includes('--report')) {
  runReportMode();
}

let inputData = '';
process.stdin.on('data', (chunk) => {
  inputData += chunk;
});
process.stdin.on('end', () => {
  let input;
  try {
    input = JSON.parse(inputData || '{}');
  } catch {
    process.exit(0);
  }

  const toolName = input.tool_name || input.toolName;
  const toolInput = input.tool_input || input.toolInput || {};

  if (!isWriteTool(toolName)) process.exit(0);

  const filePath = toolInput.file_path || toolInput.filePath;
  if (!isWatchedFile(filePath)) process.exit(0);

  const content = extractContent(toolName, toolInput);
  if (!content) process.exit(0);

  const violations = findAllViolations(content, { tamaguiFamily: detectTamaguiFamily(filePath), filePath });
  if (violations.length === 0) process.exit(0);

  process.stderr.write(buildBlockMessage(filePath, violations) + '\n');
  process.exit(2);
});
