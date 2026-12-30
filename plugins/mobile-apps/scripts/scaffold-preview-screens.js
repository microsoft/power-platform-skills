#!/usr/bin/env node

/**
 * scaffold-preview-screens.js - write the navigation shell and a placeholder for every planned screen,
 * straight from the approved screen graph.
 *
 * `/create-mobile-app` runs this right after the screen graph gate. Layouts and placeholders are
 * mechanical: they follow from each screen's file path and presentation, so writing them by hand
 * cost the agent several model turns before any screen could be built. With the shell in place,
 * Metro can bundle every route at once, screen-builders replace placeholders in parallel without
 * racing on shared `_layout.tsx` files, and the live preview shows the app's navigation while the
 * screens are still being built.
 *
 * Usage:
 *   node scaffold-preview-screens.js --working-dir <app root> --screens-file <screens.json>
 *
 * `screens.json` is the build plan's `screens` section with two extra fields per screen:
 *   {
 *     "navigation": "Tabs + Stack",            // Stack | Tabs | Tabs + Stack | Drawer
 *     "list": [
 *       { "name": "Today", "route": "/(app)/home", "file": "app/(app)/home.tsx",
 *         "presentation": "default", "source": "replace template", "icon": "today-outline" },
 *       { "name": "Inspection detail", "route": "/(app)/inspections/[id]",
 *         "file": "app/(app)/inspections/[id].tsx", "presentation": "default", "source": "new" }
 *     ]
 *   }
 * `presentation` is `default`, `modal`, or `formSheet`. A `source` that starts with `template` and
 * says `keep` (the Screen Map's `template (keep)`) marks a route the template owns, such as login.
 *
 * Prints one line of JSON and exits 0 (`status: "ok"`), 1 (`status: "blocked"`, with `reason`), or
 * 2 (bad arguments). `writtenFiles` lists every file this run created or changed, for the skill's
 * changed-file gate.
 *
 * Home replacement is bound to the acquired starter or to the exact file reviewed by the maker
 * (--replace-home-if-sha256). A rerun may also refresh this script's unedited placeholder.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { optionalFileSha256 } = require('./lib/mobile-package-artifacts');
const { inspectTamaguiSupport, newAppTailwindProblem } = require('./inspect-tamagui-support');

const LAYOUT_MARKER = '// Navigation shell written by scaffold-preview-screens.js from the approved screen graph.';
const PLACEHOLDER_MARKER = '// PREVIEW PLACEHOLDER - written by scaffold-preview-screens.js; screen-builder replaces this whole file.';

const APP_GROUP = 'app/(app)';
const OUTER_LAYOUT = `${APP_GROUP}/_layout.tsx`;
// Snapshot of the acquired published template's original protected Stack layout, saved before
// this script first converts `app/(app)/_layout.tsx` to Tabs or Drawer so reruns always rebuild
// from the app's own template rather than a bundled plugin copy.
const STARTER_OUTER_LAYOUT = '.tmp/starter-outer-layout.tsx';

// expo-router's root index (`app/index.tsx`) sends a signed-in user to this route, so it is the
// screen the preview opens on and the one built first.
const ENTRY_FILE = `${APP_GROUP}/home.tsx`;

// The template's protected layout ends with this plain stack. Tabs and Drawer replace exactly this
// statement, keeping the auth guard above it as the template wrote it.
const TEMPLATE_RETURN = /return \(\s*<Stack\s+screenOptions=\{\{\s*headerShown: false,?\s*\}\}\s*\/>\s*\);/;

const NAVIGATION = new Map([
  ['stack', 'Stack'],
  ['tabs', 'Tabs'],
  ['tabs + stack', 'Tabs'],
  ['tabs+stack', 'Tabs'],
  ['drawer', 'Drawer'],
]);
const PRESENTATIONS = new Set(['default', 'modal', 'formSheet']);

// The screen graph names each destination's icon, because only the planner knows what "Accounts"
// means in this app. These patterns are the fallback when it does not. Each one matches from
// the start of a word, so "Border checks" is not an order and "Homework" is not Home. First match
// wins; the name and file are both searched, so `Inspections` and `inspections/` agree.
const ICONS = [
  [/\b(home|dashboard|overview|today)\b/, 'home-outline'],
  [/\b(inspect|audit|check(?!out)|task|job|work|to-?do)/, 'clipboard-outline'],
  [/\b(order|cart|receipt|invoice|expense|claim)/, 'receipt-outline'],
  [/\b(search|discover|browse|explore)/, 'search-outline'],
  [/\b(schedule|calendar|events?\b|shift|booking|reserv|appointment)/, 'calendar-outline'],
  [/\b(alert|warn|issue|incident|defect|fault)/, 'alert-circle-outline'],
  [/\b(asset|equip|inventory|stock|product)/, 'cube-outline'],
  [/\b(catalog|collection|library)/, 'albums-outline'],
  [/\b(menu|food|meal|recipe)/, 'restaurant-outline'],
  [/\b(team|staff|people|contact|customer|client|patient|member)/, 'people-outline'],
  [/\b(profile|account|me|user)\b/, 'person-outline'],
  [/\b(setting|config|preference)/, 'settings-outline'],
  [/\b(report|analytic|chart|stats\b|statistic)/, 'bar-chart-outline'],
  [/\b(map|location|site|field)/, 'map-outline'],
  [/\b(message|chat|inbox|notif)/, 'chatbubble-outline'],
];
const ICON_NAMES = path.join('node_modules', '@expo', 'vector-icons', 'build', 'vendor', 'react-native-vector-icons', 'glyphmaps', 'Ionicons.json');

class Blocked extends Error {}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

/** `app/(app)/inspections/[id]/index.tsx` -> `/(app)/inspections/[id]`, as expo-router sees it. */
function expoRoute(file) {
  return `/${file.slice('app/'.length).replace(/\.tsx$/, '').replace(/(^|\/)index$/, '')}`.replace(/\/$/, '') || '/';
}

function pascalCase(name) {
  const words = String(name).normalize('NFKD').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const joined = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  return /^[A-Za-z]/.test(joined) ? joined : `Screen${joined}`;
}

function iconFor(name, file) {
  const haystack = `${name} ${file}`.toLowerCase();
  const match = ICONS.find(([pattern]) => pattern.test(haystack));
  return match ? match[1] : 'apps-outline';
}

function isTemplateKept(screen) {
  return /template/i.test(String(screen.source || '')) && /keep/i.test(String(screen.source || ''));
}

function normalizeGraph(graph) {
  if (!graph || typeof graph !== 'object') throw new Blocked('screens file must hold a JSON object');
  const navigation = NAVIGATION.get(String(graph.navigation || '').trim().toLowerCase());
  if (!navigation) throw new Blocked(`unknown navigation pattern '${graph.navigation}'; use Stack, Tabs, Tabs + Stack, or Drawer`);
  if (!Array.isArray(graph.list) || graph.list.length === 0) throw new Blocked('screens file has no screens in `list`');

  const screens = graph.list.map((screen, index) => {
    const file = toPosix(String(screen && screen.file || '').trim());
    const name = String(screen && screen.name || '').trim();
    if (!name) throw new Blocked(`screen ${index + 1} has no name`);
    if (!/^app\/.+\.tsx$/.test(file) || file.split('/').some((part) => part === '..' || part === '.' || part === '')) {
      throw new Blocked(`screen '${name}' has file '${file}'; every screen needs a relative app/...tsx path`);
    }
    const presentation = String(screen.presentation || 'default').trim();
    if (!PRESENTATIONS.has(presentation)) throw new Blocked(`screen '${name}' has presentation '${presentation}'; use default, modal, or formSheet`);
    return { name, file, presentation, kept: isTemplateKept(screen), icon: String(screen.icon || '').trim() };
  });

  const routes = new Map();
  for (const screen of screens) {
    const route = expoRoute(screen.file);
    if (routes.has(route)) {
      throw new Blocked(`duplicate Expo route ${route} from ${routes.get(route)} and ${screen.file}. Use [id]/index.tsx when a dynamic detail route owns child screens.`);
    }
    routes.set(route, screen.file);
  }
  const files = new Set(screens.map((s) => s.file));
  for (const file of files) {
    const asFolder = file.replace(/\.tsx$/, '/');
    const clash = [...files].find((other) => other.startsWith(asFolder));
    if (clash) throw new Blocked(`${file} and ${clash} make ${asFolder.slice(0, -1)} both a screen and a folder. Move the screen to ${asFolder}index.tsx.`);
  }
  return { navigation, screens };
}

/** The app group's folders, each with its direct screens and subfolders, in Screen Map order. */
function folderTree(screens) {
  const folders = new Map();
  const ensure = (dir) => {
    if (!folders.has(dir)) folders.set(dir, { dir, screens: [], subfolders: [] });
    return folders.get(dir);
  };
  for (const screen of screens) {
    if (!screen.file.startsWith(`${APP_GROUP}/`)) continue;
    const parts = screen.file.slice(APP_GROUP.length + 1).split('/');
    for (let depth = 1; depth < parts.length; depth += 1) {
      const dir = parts.slice(0, depth).join('/');
      const parent = parts.slice(0, depth - 1).join('/');
      const node = ensure(dir);
      if (depth > 1 && !ensure(parent).subfolders.includes(node.dir)) ensure(parent).subfolders.push(node.dir);
    }
    if (parts.length > 1) ensure(parts.slice(0, -1).join('/')).screens.push(screen);
  }
  for (const folder of folders.values()) {
    if (!folder.screens.some((s) => s.file.endsWith('/index.tsx'))) {
      const children = [...folder.screens.map((s) => s.file), ...folder.subfolders.map((d) => `${APP_GROUP}/${d}/`)];
      throw new Blocked(`folder ${APP_GROUP}/${folder.dir}/ has children (${children.join(', ')}) but no index.tsx. Every folder needs an index screen, or its tab cannot open it.`);
    }
  }
  return folders;
}

function innerLayout(folder) {
  const name = `${pascalCase(folder.dir.split('/').pop().replace(/[[\]]/g, ''))}Layout`;
  const entries = ['      <Stack.Screen name="index" />'];
  for (const screen of folder.screens) {
    if (screen.file.endsWith('/index.tsx')) continue;
    const route = path.posix.basename(screen.file, '.tsx');
    const options = screen.presentation === 'default' ? '' : ` options={{ presentation: '${screen.presentation}' }}`;
    entries.push(`      <Stack.Screen name=${JSON.stringify(route)}${options} />`);
  }
  for (const sub of folder.subfolders) entries.push(`      <Stack.Screen name=${JSON.stringify(path.posix.basename(sub))} />`);
  return stamped(LAYOUT_MARKER, `import { Stack } from 'expo-router';

export default function ${name}() {
  return (
    <Stack screenOptions={{ headerShown: false }}>
${entries.join('\n')}
    </Stack>
  );
}
`);
}

/** One tab or drawer item per top-level file or folder under app/(app)/, in Screen Map order. */
function outerEntries(screens) {
  const entries = [];
  const seen = new Set();
  for (const screen of screens) {
    if (!screen.file.startsWith(`${APP_GROUP}/`)) continue;
    const parts = screen.file.slice(APP_GROUP.length + 1).split('/');
    const entry = parts.length === 1 ? parts[0].replace(/\.tsx$/, '') : parts[0];
    if (entry === '_layout' || seen.has(entry)) continue;
    seen.add(entry);
    // A folder tab takes its title from the folder's index screen, not whichever child came first.
    const titled = parts.length === 1
      ? screen
      : screens.find((s) => s.file === `${APP_GROUP}/${entry}/index.tsx`) || screen;
    entries.push({ entry, title: titled.name, icon: iconFor(titled.name, entry), planned: titled.icon });
  }
  return entries;
}

/** The Ionicons names this app has installed, or null when they cannot be read. */
function installedIcons(root) {
  try {
    return new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(root, ICON_NAMES), 'utf8'))));
  } catch {
    return null;
  }
}

/**
 * Resolves the icon of every tab or drawer destination. `problems` are icons that would render as a
 * missing glyph; `warnings` are ones people cannot tell apart. The renderer reports both before the
 * maker approves the graph; the scaffold falls back to a guess rather than stop a run over an icon.
 */
function navigationIcons(root, navigation, screens) {
  const entries = outerEntries(screens);
  const problems = [];
  const warnings = [];
  if (navigation === 'Stack') return { entries, problems, warnings };
  const known = installedIcons(root);
  const guessed = [];
  const owners = new Map();
  for (const item of entries) {
    if (!item.planned) guessed.push(item.title);
    else if (!/^[a-z0-9-]+$/.test(item.planned) || (known && !known.has(item.planned))) {
      problems.push(`'${item.title}' has icon '${item.planned}', which is not an Ionicons name in this app. Choose one that shows what this destination holds.`);
    } else item.icon = item.planned;
    owners.set(item.icon, [...(owners.get(item.icon) || []), item.title]);
  }
  if (guessed.length) warnings.push(`${guessed.join(', ')}: no \`icon\` in the screen graph, so one is guessed from the name. Set an Ionicons name that shows what each destination holds.`);
  for (const [icon, titles] of owners) {
    if (titles.length > 1) warnings.push(`${titles.join(' and ')} share the icon '${icon}'. Give each destination its own.`);
  }
  return { entries, problems, warnings };
}

/**
 * Active tab / drawer items switch from `-outline` to their filled Ionicons glyph on focus,
 * matching iOS HIG and Material 3 navigation chrome. Falls back to the outline name if the
 * installed glyph map lacks a filled counterpart.
 */
function focusedIconName(icon, known) {
  if (!icon.endsWith('-outline')) return icon;
  const filled = icon.slice(0, -'-outline'.length);
  return !known || known.has(filled) ? filled : icon;
}

function outerLayout(base, navigation, entries, known = null) {
  if (!TEMPLATE_RETURN.test(base)) return null;
  const isTabs = navigation === 'Tabs';
  const item = isTabs ? 'Tabs.Screen' : 'Drawer.Screen';
  const iconProp = isTabs ? 'tabBarIcon' : 'drawerIcon';
  const screens = entries.map(({ entry, title, icon }) => {
    const activeIcon = focusedIconName(icon, known);
    const iconExpr = activeIcon !== icon
      ? `({ color, focused }) => <Ionicons name={focused ? ${JSON.stringify(activeIcon)} : ${JSON.stringify(icon)}} size={22} color={color} />`
      : `({ color }) => <Ionicons name=${JSON.stringify(icon)} size={22} color={color} />`;
    return `      <${item}
        name=${JSON.stringify(entry)}
        options={{
          title: ${JSON.stringify(title)},
          ${iconProp}: ${iconExpr},
        }}
      />`;
  }).join('\n');
  const options = isTabs
    ? `        headerShown: false,
        tabBarActiveTintColor: theme.accentDeep,
        // Use text1 (not the fainter text2) so inactive tab labels and icons pass AA contrast.
        tabBarInactiveTintColor: theme.text1,
        // Surface and border colors come from the active Host theme so dark mode never renders
        // React Navigation's default #ffffff tab bar behind light-on-dark tints. Web preview only
        // adds height 56 and lineHeight 13 so react-native-web does not clip descenders; native
        // keeps react-navigation's inset-aware height and padding.
        tabBarStyle: {
          backgroundColor: theme.surface1,
          borderTopColor: theme.surface3,
          ...(Platform.OS === 'web' ? { height: 56 } : null),
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '600',
          ...(Platform.OS === 'web' ? { lineHeight: 13 } : null),
        },
        sceneStyle: { backgroundColor: theme.surface0 },`
    : `        // A drawer is reachable only from the header's menu button, so the header stays on.
        headerShown: true,
        headerStyle: { backgroundColor: theme.surface1 },
        headerTintColor: theme.text0,
        drawerType: 'front',
        drawerActiveTintColor: theme.accentDeep,
        drawerActiveBackgroundColor: theme.accentSoft,
        drawerInactiveTintColor: theme.text1,
        drawerItemStyle: { borderRadius: 10 },
        drawerStyle: { width: 280, backgroundColor: theme.surface1 },
        sceneStyle: { backgroundColor: theme.surface0 },`;
  const navigator = isTabs ? 'Tabs' : 'Drawer';
  let out = base.replace(TEMPLATE_RETURN, `return (
    <${navigator}
      screenOptions={{
${options}
      }}
    >
${screens}
    </${navigator}>
  );`);
  out = out.replace(/import \{ Redirect, Stack \} from 'expo-router';/, isTabs
    ? "import { Redirect, Tabs } from 'expo-router';"
    : "import { Redirect } from 'expo-router';\nimport { Drawer } from 'expo-router/drawer';");
  out = out.replace(/import \{ useAuth \} from '@microsoft\/power-apps-native-host';/,
    "import { Ionicons } from '@expo/vector-icons';\nimport { useAuth, useThemeTokens } from '@microsoft/power-apps-native-host';\nimport { Platform } from 'react-native';");
  // Hooks run before the early return of the auth guard, as the rules of hooks require.
  out = out.replace(/(const \{[^}]*\} = useAuth\(\);\n)/, '$1  const theme = useThemeTokens();\n');
  if (!isTabs) out = out.replace("import { Platform } from 'react-native';\n", '');
  if (!/useThemeTokens\(\)/.test(out) || !out.includes(`<${navigator}`)) return null;
  return stamped(LAYOUT_MARKER, out);
}

/** Generated files open with a marker and the hash of what follows, so a rerun can tell its own work from an edit. */
function stamped(marker, body) {
  return `${marker} ${createHash('sha256').update(body).digest('hex')}\n${body}`;
}

/** True while `current` is still exactly what this script wrote. A marker without a hash predates the stamp. */
function untouched(current, marker) {
  const text = current.replace(/\r\n/g, '\n');
  if (!text.startsWith(marker)) return false;
  const end = text.indexOf('\n');
  return text.slice(marker.length, end).trim() === '' || text === stamped(marker, text.slice(end + 1));
}

function placeholder(screen, navigation = 'Stack') {
  const usesBottomTabs = navigation === 'Tabs' || navigation === 'Tabs + Stack';
  const edges = usesBottomTabs ? "['top']" : "['top', 'bottom']";
  const body = `import { SafeAreaView } from 'react-native-safe-area-context';
import { Text, View } from '@tamagui/tailwind';
import { Spinner, useTheme } from 'tamagui';

export default function ${pascalCase(screen.name)}Placeholder() {
  const theme = useTheme();
  return (
    <SafeAreaView edges={${edges}} style={{ flex: 1, backgroundColor: theme.surface0.val }}>
      <View className="flex-1 items-center justify-center gap-3 px-6 bg-surface0">
        <Spinner size="large" />
        <Text className="text-7 font-bold text-text0 text-center">
          {${JSON.stringify(screen.name)}}
        </Text>
        <Text className="text-4 text-text2 text-center">
          Building this screen. It replaces this message as soon as it is ready.
        </Text>
      </View>
    </SafeAreaView>
  );
}
`;
  return stamped(PLACEHOLDER_MARKER, body);
}

function canReplaceHome(root, expectedSha256, placeholderText) {
  const actual = optionalFileSha256(root, ENTRY_FILE);
  if (actual === null) {
    if (expectedSha256 !== undefined) throw new Blocked(`${ENTRY_FILE} was removed after review. Recheck the screen graph before creating Home.`);
    return true;
  }
  if (actual === expectedSha256) return true;
  const current = fs.readFileSync(path.join(root, ENTRY_FILE), 'utf8').replace(/\r\n/g, '\n');
  if (!current.startsWith(PLACEHOLDER_MARKER)) return false;
  // The label may change between graph revisions. Trust the marker only if the generated body is intact.
  const previousFormat = PLACEHOLDER_MARKER + placeholderText.slice(placeholderText.indexOf('\n'));
  return current === stamped(PLACEHOLDER_MARKER, current.slice(current.indexOf('\n') + 1))
    || current === previousFormat;
}

/** True when `relative` may be (re)written: absent or written by this script and still untouched. */
function owned(root, relative, marker) {
  const current = readText(path.join(root, relative));
  if (current === null) return true;
  if (current.startsWith(marker)) return untouched(current, marker);
  return false;
}

/**
 * Reconstructs the published template's protected Stack layout from a generated Tabs/Drawer file
 * when `.tmp/starter-outer-layout.tsx` is absent (for example after `.tmp/` was cleaned).
 */
function restoreStarterOuterLayout(generated) {
  const body = generated.startsWith(LAYOUT_MARKER)
    ? generated.slice(generated.indexOf('\n') + 1)
    : generated;
  const restored = body
    .replace(/import \{ Redirect, Tabs \} from 'expo-router';/, "import { Redirect, Stack } from 'expo-router';")
    .replace(/import \{ Redirect \} from 'expo-router';\nimport \{ Drawer \} from 'expo-router\/drawer';/, "import { Redirect, Stack } from 'expo-router';")
    .replace(
      /import \{ Ionicons \} from '@expo\/vector-icons';\nimport \{ useAuth, useThemeTokens \} from '@microsoft\/power-apps-native-host';\n(?:import \{ Platform \} from 'react-native';\n)?/,
      "import { useAuth } from '@microsoft/power-apps-native-host';\n",
    )
    .replace(/  const theme = useThemeTokens\(\);\n/, '')
    .replace(/return \(\s*<(?:Tabs|Drawer)\b[\s\S]*?<\/(?:Tabs|Drawer)>\s*\);/, 'return (\n    <Stack screenOptions={{ headerShown: false }} />\n  );');
  return TEMPLATE_RETURN.test(restored) ? restored : null;
}

const NOFOLLOW_FLAG = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;

/**
 * Rejects symlinked `.tmp` or `.tmp/starter-outer-layout.tsx` paths so snapshot reads and writes
 * can never escape the app root or overwrite a customer file outside it.
 */
function assertSafeSnapshotPath(root) {
  const tmpDir = path.join(root, '.tmp');
  const snapshotPath = path.join(root, STARTER_OUTER_LAYOUT);
  try {
    const dirStat = fs.lstatSync(tmpDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Blocked(`${path.posix.dirname(STARTER_OUTER_LAYOUT)} must be a regular directory inside the app root.`);
    }
  } catch (error) {
    if (error instanceof Blocked) throw error;
    if (error?.code !== 'ENOENT') throw error;
  }
  try {
    const fileStat = fs.lstatSync(snapshotPath);
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new Blocked(`${STARTER_OUTER_LAYOUT} must be a regular file inside the app root.`);
    }
  } catch (error) {
    if (error instanceof Blocked) throw error;
    if (error?.code !== 'ENOENT') throw error;
  }
  return snapshotPath;
}

function readStarterOuterLayout(root, currentGenerated) {
  const snapshotPath = assertSafeSnapshotPath(root);
  let saved = null;
  try {
    const fd = fs.openSync(snapshotPath, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
    try {
      const stat = fs.fstatSync(fd);
      if (stat.isFile()) {
        saved = fs.readFileSync(fd, 'utf8').replace(/\r\n/g, '\n');
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    if (error?.code === 'ELOOP') {
      throw new Blocked(`${STARTER_OUTER_LAYOUT} must not be a symbolic link.`);
    }
    if (error?.code !== 'ENOENT') throw error;
  }
  if (saved && TEMPLATE_RETURN.test(saved)) return saved;
  return currentGenerated ? restoreStarterOuterLayout(currentGenerated) : null;
}

function writeStarterOuterLayoutSnapshot(root, content) {
  const snapshotPath = assertSafeSnapshotPath(root);
  const tmpDir = path.dirname(snapshotPath);
  fs.mkdirSync(tmpDir, { recursive: true });
  // Re-verify after mkdir in case `.tmp` was replaced concurrently, then write via an exclusive
  // temp sibling and atomic rename so an existing file is replaced cleanly without following symlinks.
  assertSafeSnapshotPath(root);
  const stagePath = path.join(tmpDir, `.starter-outer-layout.${process.pid}.${Date.now()}.tmp`);
  const fd = fs.openSync(stagePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW_FLAG, 0o600);
  try {
    fs.writeFileSync(fd, content, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  try {
    assertSafeSnapshotPath(root);
    fs.renameSync(stagePath, snapshotPath);
  } catch (error) {
    fs.rmSync(stagePath, { force: true });
    throw error;
  }
}

function writeIfChanged(root, relative, content, written) {
  const target = path.join(root, relative);
  if (readText(target) === content) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  written.push(relative);
}

function hasDrawerSupport(root) {
  if (fs.existsSync(path.join(root, 'node_modules', '@react-navigation', 'drawer'))) {
    return true;
  }
  // Expo SDK 57's expo-router bundles react-navigation/drawer internally alongside react-native-drawer-layout.
  return (
    fs.existsSync(path.join(root, 'node_modules', 'expo-router', 'build', 'react-navigation', 'drawer'))
    && fs.existsSync(path.join(root, 'node_modules', 'react-native-drawer-layout'))
  );
}

/**
 * Why `navigation` cannot be built in this app, or null when it can. Drawer navigation imports
 * `expo-router/drawer`, which is built into Expo SDK 57's expo-router (with
 * `react-native-drawer-layout`) and requires `@react-navigation/drawer` on older templates.
 */
function navigationProblem(root, navigation) {
  if (navigation === 'Drawer' && !hasDrawerSupport(root)) {
    return 'Drawer navigation needs @react-navigation/drawer (or Expo SDK 57 built-in expo-router/drawer), which is not installed in this app. Plan Tabs + Stack or Stack navigation instead.';
  }
  return null;
}

function scaffoldPreviewScreens({ workingDir, graph, replaceHomeIfSha256 }) {
  const root = path.resolve(workingDir);
  if (!fs.existsSync(path.join(root, 'app'))) throw new Blocked(`${root} has no app/ folder; run this from a prepared template`);
  if (replaceHomeIfSha256 !== undefined && (typeof replaceHomeIfSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(replaceHomeIfSha256))) {
    throw new Blocked('--replace-home-if-sha256 requires the SHA-256 of the acquired or explicitly reviewed Home.');
  }
  const { navigation, screens } = normalizeGraph(graph);

  const entryScreen = screens.find((s) => s.file === ENTRY_FILE);
  if (!entryScreen) {
    throw new Blocked(`the root index redirects to /(app)/home, so the screen graph must assign ${ENTRY_FILE}`);
  }
  const unbuildable = navigationProblem(root, navigation);
  if (unbuildable) throw new Blocked(unbuildable);
  const stylingProblem = newAppTailwindProblem(inspectTamaguiSupport(root));
  if (stylingProblem) throw new Blocked(stylingProblem);
  // Preflight Home replacement and snapshot path safety before writing layouts so an invalid or
  // symlinked path blocks cleanly with zero partial writes.
  assertSafeSnapshotPath(root);
  if (!entryScreen.kept) {
    canReplaceHome(root, replaceHomeIfSha256, placeholder(entryScreen, navigation));
  }

  const folders = folderTree(screens);
  const written = [];
  const layouts = [];
  const kept = [];
  const warnings = [];

  for (const folder of folders.values()) {
    const relative = `${APP_GROUP}/${folder.dir}/_layout.tsx`;
    if (!owned(root, relative, LAYOUT_MARKER)) {
      kept.push(relative);
      if ((readText(path.join(root, relative)) || '').startsWith(LAYOUT_MARKER)) warnings.push(`${relative} was edited after it was generated, so it was kept. Add any new screens by hand.`);
      continue;
    }
    writeIfChanged(root, relative, innerLayout(folder), written);
    layouts.push(relative);
  }

  const outer = readText(path.join(root, OUTER_LAYOUT));
  if (outer && outer.startsWith(LAYOUT_MARKER) && !untouched(outer, LAYOUT_MARKER)) {
    kept.push(OUTER_LAYOUT);
    warnings.push(`${OUTER_LAYOUT} was edited after it was generated, so it was kept. Make its destinations and icons match the screen graph by hand.`);
  } else if (navigation === 'Stack') {
    const current = outer;
    if (current && current.startsWith(LAYOUT_MARKER)) {
      // An earlier run wrote Tabs or Drawer here, and the graph is now a Stack. Put the acquired
      // template's protected stack back as it shipped, auth guard and all: without the marker, a
      // later Tabs or Drawer rerun treats it as the untouched template again.
      const starter = readStarterOuterLayout(root, current);
      if (starter) {
        writeIfChanged(root, OUTER_LAYOUT, starter, written);
        layouts.push(OUTER_LAYOUT);
      } else {
        warnings.push(`${OUTER_LAYOUT} still renders an earlier navigator; the template's protected stack to restore it from is missing. Switch it to a Stack by hand.`);
      }
    } else if (current !== null && !/<Stack[\s/>]/.test(current)) {
      kept.push(OUTER_LAYOUT);
      warnings.push(`${OUTER_LAYOUT} is not a Stack and is not this script's, so it was kept. Switch it to a Stack by hand.`);
    }
  } else {
    const current = outer;
    // Snapshot the acquired template's untouched outer layout before our first rewrite so later
    // reruns start from this app's own published template, never a bundled plugin copy.
    if (current && !current.startsWith(LAYOUT_MARKER) && TEMPLATE_RETURN.test(current)) {
      writeStarterOuterLayoutSnapshot(root, current);
    }
    const base = current && current.startsWith(LAYOUT_MARKER)
      ? readStarterOuterLayout(root, current)
      : current;
    const icons = navigationIcons(root, navigation, screens);
    const generated = base ? outerLayout(base, navigation, icons.entries, installedIcons(root)) : null;
    if (generated) {
      warnings.push(...icons.problems, ...icons.warnings);
      writeIfChanged(root, OUTER_LAYOUT, generated, written);
      layouts.push(OUTER_LAYOUT);
    } else {
      warnings.push(`${OUTER_LAYOUT} is not the template's protected stack, so its ${navigation} navigator was not written. Add it by hand.`);
    }
  }

  const placeholders = [];
  for (const screen of screens) {
    if (screen.kept) continue;
    const content = placeholder(screen, navigation);
    const canReplace = screen.file === ENTRY_FILE
      ? canReplaceHome(root, replaceHomeIfSha256, content)
      : owned(root, screen.file, PLACEHOLDER_MARKER);
    if (!canReplace) {
      kept.push(screen.file);
      if (screen.file === ENTRY_FILE) warnings.push(`Kept ${ENTRY_FILE}: no matching starter or replacement approval. No Home builder was scheduled.`);
      continue;
    }
    writeIfChanged(root, screen.file, content, written);
    placeholders.push(screen.file);
  }

  const entry = screens.find((s) => s.file === ENTRY_FILE);
  return {
    status: 'ok',
    navigation,
    entry: { name: entry.name, file: entry.file },
    layouts,
    placeholders,
    kept,
    warnings,
    writtenFiles: written,
  };
}

function parseArgs(argv) {
  const options = {};
  const flags = { '--working-dir': 'workingDir', '--screens-file': 'screensFile', '--replace-home-if-sha256': 'replaceHomeIfSha256' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (Object.hasOwn(flags, flag)) {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`${flag} needs a value`);
      if (Object.hasOwn(options, flags[flag])) throw new Error(`duplicate argument ${flag}`);
      options[flags[flag]] = value;
      i += 1;
    } else {
      throw new Error(`unknown argument ${flag}`);
    }
  }
  if (!options.workingDir || !options.screensFile) throw new Error('usage: scaffold-preview-screens.js --working-dir <app root> --screens-file <screens.json> [--replace-home-if-sha256 <digest>]');
  return options;
}

if (require.main === module) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
  try {
    const graph = JSON.parse(fs.readFileSync(options.screensFile, 'utf8'));
    process.stdout.write(`${JSON.stringify(scaffoldPreviewScreens({ ...options, graph }))}\n`);
  } catch (error) {
    if (!(error instanceof Blocked) && !(error instanceof SyntaxError) && error.code !== 'MOBILE_RELEASE_BLOCKED') throw error;
    process.stdout.write(`${JSON.stringify({ status: 'blocked', reason: error.message })}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  Blocked,
  ENTRY_FILE,
  LAYOUT_MARKER,
  PLACEHOLDER_MARKER,
  expoRoute,
  isTemplateKept,
  navigationIcons,
  navigationProblem,
  normalizeGraph,
  scaffoldPreviewScreens,
};
