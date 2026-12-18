'use strict';

// Reads a generated Power Apps mobile app folder (files only; nothing in it is run): whether it can be graded on sample
// data, its screens from the plan's Screen Map, sample-record ids for dynamic routes, the design it declares, a static
// navigation graph from the screen files, and the plugin's own screen-quality validator findings.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLUGIN_ROOT = path.resolve(__dirname, '..', '..', '..');
const { checkDataLayer } = require(path.join(PLUGIN_ROOT, 'scripts', 'check-data-layer.js'));
const QUALITY_VALIDATOR = path.join(PLUGIN_ROOT, 'hooks', 'validate-screen-quality.js');

// Template screens that are not part of the app's own experience.
const TEMPLATE_ROUTES = new Set(['/login', '/oauth-callback', '/']);
const SKIP_DIRS = new Set(['node_modules', '.expo', '.git', 'dist', 'dist-web', '.powernative']);
const MAX_SCREENS = 14;

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const posix = (p) => p.split(path.sep).join('/');

function isMobileApp(root) {
  const pkg = read(path.join(root, 'package.json'));
  if (!pkg || !fs.existsSync(path.join(root, 'app'))) return false;
  try {
    const j = JSON.parse(pkg);
    return !!({ ...(j.dependencies || {}), ...(j.devDependencies || {}) })['@microsoft/power-apps-native-host'];
  } catch {
    return false;
  }
}

// Gradable only while the screens still run on sample data: the web preview then needs no sign-in, and the records are
// the fixtures the plan approved. Once every source is wired to real data, the preview needs a signed-in host.
function gradability(root) {
  const layer = checkDataLayer(root);
  if (layer.status === 'absent') {
    return { gradable: false, dataLayer: layer.status, reason: 'This app has no sample-data layer (src/hooks/data), so its web preview needs a signed-in host and live data. /design-eval grades apps while their screens run on sample data (screens-first creation, before real data is connected).' };
  }
  if (!layer.previewBound.length) {
    return { gradable: false, dataLayer: 'wired', reason: 'Every data source in this app is connected to real data, so its web preview needs a signed-in host. /design-eval grades apps while their screens run on sample data (screens-first creation, before real data is connected).' };
  }
  return { gradable: true, dataLayer: 'preview', previewBound: layer.previewBound.length, violations: layer.violations.length };
}

// `/(app)/(tabs)/inspections/[id]` -> `/inspections/[id]`; `/(app)/home` -> `/home`.
function urlPattern(route) {
  const parts = String(route).replace(/\\/g, '/').split('/').filter((s) => s && !/^\(.*\)$/.test(s) && s !== 'index');
  return `/${parts.join('/')}`;
}

const isDynamic = (pattern) => /\[[^\]]+\]/.test(pattern);

function fileToRoute(rel) {
  const noExt = rel.replace(/\.(tsx|ts|jsx|js)$/, '');
  return urlPattern(noExt.replace(/^app\//, ''));
}

function walk(root, dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) walk(root, rel, out);
    else if (/\.(tsx|ts|jsx|js)$/.test(e.name)) out.push(rel);
  }
  return out;
}

function screenFiles(root) {
  return walk(root, 'app').filter((f) => !/(^|\/)(_layout|\+[\w-]+)\.\w+$/.test(f));
}

// Rows of the plan's "### Screen Map" table: { name, route, file, presentation, purpose }.
function parseScreenMap(planText) {
  if (!planText) return [];
  const at = planText.search(/^#{2,4}\s+Screen Map\s*$/m);
  if (at < 0) return [];
  const lines = planText.slice(at).split('\n').slice(1);
  const rows = [];
  let header = null;
  for (const line of lines) {
    if (/^#{1,4}\s/.test(line)) break;
    if (!line.trim().startsWith('|')) { if (header && rows.length) break; continue; }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim().replace(/^`|`$/g, ''));
    if (!header) { header = cells.map((c) => c.toLowerCase()); continue; }
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    const get = (name) => cells[header.indexOf(name)] || '';
    rows.push({ name: get('screen'), route: get('route'), file: get('file'), presentation: get('presentation') || 'default', purpose: get('purpose'), data: get('data') });
  }
  return rows.filter((r) => r.route || r.file);
}

// Params each route needs, from the plan's "### Navigation Contracts" table: { '/counts/[id]/count': ['lineId'] } lists the
// required params that are not in the path (query params), so the screen is reached by tapping rather than by URL.
function requiredQueryParams(planText) {
  const out = {};
  if (!planText) return out;
  const at = planText.search(/^#{2,4}\s+Navigation Contracts\s*$/m);
  if (at < 0) return out;
  let header = null;
  for (const line of planText.slice(at).split('\n').slice(1)) {
    if (/^#{1,4}\s/.test(line)) break;
    if (!line.trim().startsWith('|')) { if (header) break; continue; }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (!header) { header = cells.map((c) => c.toLowerCase()); continue; }
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    const route = (cells[header.findIndex((h) => h.startsWith('route'))] || '').replace(/`/g, '');
    const paramsCell = header.map((h, i) => (/param/.test(h) && !/path/.test(h) ? cells[i] : '')).join(' ');
    if (!route.startsWith('/')) continue;
    const pattern = urlPattern(route);
    const inPath = new Set([...pattern.matchAll(/\[(?:\.\.\.)?([^\]]+)\]/g)].map((m) => m[1]));
    const required = [...paramsCell.matchAll(/`?(\w+)(\??)\s*:/g)].filter((m) => !m[2] && !inPath.has(m[1])).map((m) => m[1]);
    if (required.length) out[pattern] = [...new Set(required)];
  }
  return out;
}

// Sample-record ids per fixture file, in file order: { inspections: ['insp-1', ...] }.
function fixtureIds(root) {
  const dir = path.join(root, 'src', 'hooks', 'data', 'fixtures');
  const out = {};
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /\.(ts|tsx|js)$/.test(f)); } catch { return out; }
  for (const f of files.sort()) {
    const text = read(path.join(dir, f)) || '';
    const ids = [...text.matchAll(/\bid\s*:\s*['"`]([^'"`\s]{1,80})['"`]/g)].map((m) => m[1]).filter((id) => !id.includes('${'));
    if (ids.length) out[f.replace(/\.\w+$/, '')] = [...new Set(ids)];
  }
  return out;
}

const singular = (w) => w.replace(/ies$/, 'y').replace(/(ses|xes|zes|ches|shes)$/, (m) => m.slice(0, -2)).replace(/s$/, '');
const norm = (w) => singular(String(w).toLowerCase().replace(/[^a-z0-9]/g, ''));

// Fills each [param] with a sample-record id. The entity comes from the Screen Map's Data column when it reads the param
// (useCountTask(id) -> fixtures/countTasks), else from the segment before it (inspections/[id] -> fixtures/inspections) or
// the param's own name ([inspectionId] -> inspection). An ambiguous match returns null, so the screen is reached by tapping.
function concretePath(pattern, fixtures, data = '') {
  const segs = pattern.split('/');
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    const m = /^\[(?:\.\.\.)?([^\]]+)\]$/.exec(segs[i]);
    if (!m) { out.push(segs[i]); continue; }
    const keys = Object.keys(fixtures);
    const fromData = [...String(data).matchAll(/use([A-Z]\w*?)\(\s*(\w+)\s*\)/g)].filter((h) => h[2] === m[1]).map((h) => norm(h[1]));
    const want = [norm(segs[i - 1] || ''), norm(m[1].replace(/id$/i, ''))].filter(Boolean);
    const loose = keys.filter((k) => want.some((w) => w && (norm(k).includes(w) || w.includes(norm(k)))));
    const key = keys.find((k) => fromData.includes(norm(k))) || keys.find((k) => want.includes(norm(k))) || (loose.length === 1 ? loose[0] : null);
    if (!key) return null;
    out.push(encodeURIComponent(fixtures[key][0]));
  }
  return out.join('/');
}

// The screens to evaluate: the plan's Screen Map (template screens left out), else every screen file. Dynamic routes get
// a sample-record id, or are listed under `unresolved` so the collector can reach them by tapping instead.
function discoverScreens(root) {
  const plan = read(path.join(root, 'native-app-plan.md'));
  const fixtures = fixtureIds(root);
  let rows = parseScreenMap(plan).map((r) => ({ ...r, pattern: urlPattern(r.route || fileToRoute(r.file)) }));
  const source = rows.length ? 'screen-map' : 'files';
  if (!rows.length) rows = screenFiles(root).map((f) => ({ name: null, route: fileToRoute(f), file: f, presentation: 'default', purpose: '', pattern: fileToRoute(f) }));
  const needsQuery = requiredQueryParams(plan);
  const screens = [];
  const unresolved = [];
  for (const r of rows) {
    if (TEMPLATE_ROUTES.has(r.pattern)) continue;
    if (r.file && !fs.existsSync(path.join(root, r.file))) { screens.push({ ...r, path: null, missing: true }); continue; }
    if (needsQuery[r.pattern]) { unresolved.push({ ...r, needs: needsQuery[r.pattern] }); continue; }
    if (!isDynamic(r.pattern)) { screens.push({ ...r, path: r.pattern }); continue; }
    const p = concretePath(r.pattern, fixtures, r.data);
    if (p) screens.push({ ...r, path: p }); else unresolved.push(r);
  }
  return { source, screens, unresolved, fixtures: Object.fromEntries(Object.entries(fixtures).map(([k, v]) => [k, v.length])) };
}

// The design the app declares: brand tokens, fonts it loads, and the plan's design notes. Read for plan-fit checks and
// the judge's brief.
function designOf(root) {
  const tokensText = read(path.join(root, 'brand', 'tokens.ts')) || '';
  const designMd = read(path.join(root, 'brand', 'design-system.md'));
  const plan = read(path.join(root, 'native-app-plan.md')) || '';
  const colors = {};
  for (const m of tokensText.matchAll(/['"]?([A-Za-z][\w-]*)['"]?\s*:\s*['"](#[0-9a-fA-F]{3,8})['"]/g)) if (!colors[m[1]]) colors[m[1]] = m[2].toLowerCase();
  // Fonts the app actually loads (an @expo-google-fonts import, or a useFonts/loadAsync key), and fonts the design only
  // names (brand tokens). A loaded font that never renders failed; a named font that is never loaded was never wired.
  const loaded = new Set();
  for (const f of walk(root, 'app').concat(walk(root, 'src'), ['tamagui.config.ts'])) {
    const text = read(path.join(root, f)) || '';
    for (const m of text.matchAll(/@expo-google-fonts\/([a-z0-9-]+)/g)) if (m[1] !== 'dev') loaded.add(m[1].split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' '));
    for (const block of text.matchAll(/(?:useFonts|loadAsync)\s*\(\s*\{([\s\S]{0,800}?)\}\s*\)/g)) for (const k of block[1].matchAll(/['"]?([A-Za-z][\w-]{1,40})['"]?\s*:/g)) loaded.add(k[1].replace(/[_-]\d{3}\w*$/, '').replace(/[_-](Regular|Medium|SemiBold|Bold|Light|Italic)$/i, ''));
  }
  const fonts = new Set(loaded);
  for (const m of tokensText.matchAll(/(?:family|font)\w*\s*:\s*['"]([A-Za-z][\w ]{1,40})['"]/gi)) fonts.add(m[1].replace(/_\d{3}\w*$/, '').trim());
  const section = (text, title) => {
    const at = text.search(new RegExp(`^##\\s+${title}\\b.*$`, 'm'));
    if (at < 0) return null;
    const rest = text.slice(at);
    const end = rest.slice(3).search(/^##\s/m);
    return (end < 0 ? rest : rest.slice(0, end + 3)).trim().slice(0, 4000);
  };
  const overview = section(plan, 'Overview');
  const pick = (label) => { const m = overview && new RegExp(`\\*\\*${label}:\\*\\*\\s*(.+)`, 'i').exec(overview); return m ? m[1].trim().slice(0, 200) : null; };
  return {
    tokens: { file: tokensText ? 'brand/tokens.ts' : null, colors },
    fonts: [...fonts].sort(),
    loadedFonts: [...loaded].sort(),
    designSystem: designMd ? { file: 'brand/design-system.md', excerpt: designMd.slice(0, 3000) } : null,
    planDesign: section(plan, 'Design') || section(plan, 'Design Direction'),
    appName: pick('App name'),
    aesthetic: pick('Aesthetic'),
    industry: pick('Industry'),
    requirements: section(plan, 'App Requirements'),
  };
}

// Route targets each screen file names: router.push/replace/navigate('/x'), href="/x", Link href={`/x/${id}`}.
const ROUTE_REF = /(?:router\.(?:push|replace|navigate)\s*\(\s*|href\s*=\s*\{?\s*|pathname\s*:\s*)(['"`])(\/[^'"`]*)\1/g;
function navGraph(root) {
  const files = screenFiles(root);
  const edges = {};
  const known = files.map((f) => ({ file: f, pattern: fileToRoute(f) }));
  const matchPattern = (target) => {
    const t = urlPattern(target.split('?')[0].replace(/\$\{[^}]*\}/g, '__param__'));
    const tSegs = t.split('/');
    // A literal route (/inspections/new) wins over a dynamic sibling (/inspections/[id]).
    const fits = (k) => { const kSegs = k.pattern.split('/'); return kSegs.length === tSegs.length && kSegs.every((s, i) => s === tSegs[i] || /^\[.+\]$/.test(s)); };
    const hit = known.find((k) => k.pattern === t) || known.find(fits);
    return hit ? hit.pattern : null;
  };
  for (const k of known) {
    const text = read(path.join(root, k.file)) || '';
    const to = new Set();
    for (const m of text.matchAll(ROUTE_REF)) { const p = matchPattern(m[2]); if (p && p !== k.pattern) to.add(p); }
    edges[k.pattern] = [...to].sort();
  }
  // Tab roots: screens in a folder whose _layout uses <Tabs>, else top-level (app) screens.
  const tabRoots = new Set();
  for (const layout of walk(root, 'app').filter((f) => /(^|\/)_layout\.\w+$/.test(f))) {
    const text = read(path.join(root, layout)) || '';
    if (!/<Tabs\b|NativeTabs\b|createBottomTabNavigator/.test(text)) continue;
    const dir = layout.replace(/\/_layout\.\w+$/, '');
    for (const k of known) {
      const rel = k.file.slice(dir.length + 1);
      if (k.file.startsWith(`${dir}/`) && (!rel.includes('/') || /^[^/]+\/index\.\w+$/.test(rel))) tabRoots.add(k.pattern);
    }
  }
  return { edges, tabRoots: [...tabRoots].sort(), files: known };
}

// Shortest number of taps from a start screen (a tab root counts as reachable in one tap from any other tab root).
function depths(graph, start) {
  const roots = graph.tabRoots.length ? graph.tabRoots : [start];
  const depth = {};
  const queue = [];
  for (const r of new Set([start, ...roots])) { depth[r] = r === start ? 0 : 1; queue.push(r); }
  while (queue.length) {
    const cur = queue.shift();
    for (const next of graph.edges[cur] || []) if (depth[next] === undefined) { depth[next] = depth[cur] + 1; queue.push(next); }
  }
  return depth;
}

// The plugin's own screen-quality validator, in report mode, over the screen files. It only reads files.
function runQualityValidator(root, files, { spawn = spawnSync } = {}) {
  if (!files.length) return { issues: [] };
  const r = spawn(process.execPath, [QUALITY_VALIDATOR, '--report', ...files], { cwd: root, encoding: 'utf8', timeout: 60000, shell: false });
  if (r.status !== 0 || !r.stdout) return { issues: [], error: String(r.stderr || r.error || 'validator failed').split('\n')[0].slice(0, 200) };
  try {
    return { issues: (JSON.parse(r.stdout).issues || []).map((i) => ({ file: posix(i.file), line: i.line, rule: i.rule, match: String(i.match || '').slice(0, 160), fix: i.fix })) };
  } catch {
    return { issues: [], error: 'validator output was not JSON' };
  }
}

function readApp(root) {
  const discovered = discoverScreens(root);
  const graph = navGraph(root);
  const files = screenFiles(root);
  return {
    root,
    gradability: gradability(root),
    screens: discovered,
    design: designOf(root),
    navigation: { ...graph, depthFrom: (start) => depths(graph, start) },
    source: { validator: runQualityValidator(root, files), screenFiles: files },
  };
}

module.exports = {
  MAX_SCREENS, PLUGIN_ROOT, TEMPLATE_ROUTES,
  concretePath, depths, designOf, discoverScreens, fileToRoute, fixtureIds, gradability, isDynamic, isMobileApp, navGraph,
  parseScreenMap, readApp, requiredQueryParams, runQualityValidator, screenFiles, urlPattern,
};
