'use strict';

// Adds source-location hints (file:line) to every issue in a mobile grade. Reads the app, never runs it.
// Order of evidence: an exact file:line from the plugin's validator; the screen's own file (quoted text, aria-labels,
// fixed sizes); then the design system (brand/tokens.ts, tamagui.config.ts) or the tab layout for app-wide issues.

const fs = require('fs');
const path = require('path');

const EXT = /\.(tsx|ts|jsx|js)$/i;
const IGNORE = new Set(['node_modules', '.expo', '.git', 'dist', 'dist-web', 'docs', '.powernative', '.tmp', 'generated', 'fixtures', 'assets']);

const THEME = {
  color: /#[0-9a-fA-F]{3,8}\b|color\w*\s*:/,
  font: /fontFamily|@expo-google-fonts|useFonts|createFont|face\s*:/,
  spacing: /space\s*:|\bpadding\w*\s*[:=]|\bgap\s*[:=]|\bmargin\w*\s*[:=]/,
  radius: /radius\s*:|borderRadius|rounded/,
  shadow: /shadow\w*\s*[:=]|elevation/,
  typeScale: /fontSize|size\s*:\s*\{|H[1-6]\b/,
  motion: /Animated|withTiming|withSpring|animation|useReducedMotion/,
  tabs: /<Tabs\b|tabBar\w*|Tabs\.Screen/,
  theme: /defaultTheme|useColorScheme|themes\s*:|createTamagui/,
};
const ISSUE_THEME = {
  'ACC-01': ['color'], 'DRK-02': ['color', 'theme'], 'DRK-03': ['color', 'theme'], 'DRK-01': ['theme'], 'J-21': ['theme'],
  'SYS-06': ['color'], 'SYS-09': ['color'], 'VIS-01': ['color'], 'FIT-04': ['color'], 'J-29': ['color', 'font'], 'J-30': ['color', 'font'],
  'TYP-01': ['typeScale'], 'ACC-07': ['typeScale'], 'ACC-08': ['typeScale'], 'SYS-04': ['typeScale'], 'SYS-05': ['font'],
  'FIT-01': ['font'], 'FIT-02': ['font'], 'VIS-04': ['font'],
  'SYS-01': ['spacing'], 'SYS-02': ['radius'], 'SYS-03': ['shadow'], 'J-23': ['spacing'], 'J-27': ['spacing'],
  'ACC-10': ['motion'],
  'FIT-03': ['tabs'], 'NAV-04': ['tabs'], 'NAV-05': ['tabs'], 'J-08': ['tabs'],
};
const DESIGN_FILES = /^(brand\/tokens\.ts|tamagui\.config\.ts|src\/tokens\/|src\/theme)/;

function walk(root, dir, out, depth = 0) {
  if (depth > 10 || out.length > 2500) return;
  let entries;
  try { entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (IGNORE.has(e.name) || e.name.startsWith('.')) continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) walk(root, rel, out, depth + 1);
    else if (EXT.test(e.name) && !/\.(test|spec)\./.test(e.name)) out.push(rel);
  }
}

function loadFiles(root) {
  const rels = [];
  for (const top of ['app', 'src', 'brand']) walk(root, top, rels);
  if (fs.existsSync(path.join(root, 'tamagui.config.ts'))) rels.push('tamagui.config.ts');
  return rels.map((rel) => {
    try { return { rel, lines: fs.readFileSync(path.join(root, rel), 'utf8').split('\n') }; } catch { return null; }
  }).filter(Boolean);
}

function findLines(files, test, max = 2) {
  const hits = [];
  for (const f of files) {
    for (let i = 0; i < f.lines.length; i++) if (test(f.lines[i])) { hits.push({ file: f.rel, line: i + 1, match: f.lines[i].trim().slice(0, 140) }); break; }
    if (hits.length >= max) break;
  }
  return hits;
}

// Text a person sees, or an aria-label, quoted in an instance's detail or selector.
function needlesOf(inst) {
  const out = [];
  for (const m of String(inst.detail || '').matchAll(/"([^"]{3,60})"/g)) out.push(m[1]);
  const label = /aria-label="([^"]{3,40})"/.exec(inst.selector || '');
  if (label) out.push(label[1]);
  return [...new Set(out.map((s) => s.replace(/…$/, '').trim()).filter((s) => s.length >= 3 && !/^\d+$/.test(s)))];
}

function locate(grade, root) {
  const files = loadFiles(root);
  const byRel = new Map(files.map((f) => [f.rel, f]));
  const screenFile = new Map((grade.screens || []).filter((s) => s.file).map((s) => [s.key, s.file]));
  const design = files.filter((f) => DESIGN_FILES.test(f.rel));
  const layouts = files.filter((f) => /(^|\/)_layout\.tsx$/.test(f.rel));
  for (const issue of grade.issues) {
    const hints = [];
    const seen = new Set();
    const push = (h) => { const k = `${h.file}:${h.line}`; if (!seen.has(k) && hints.length < 5) { seen.add(k); hints.push(h); } };
    // 1. Exact locations from the source validator ("app/x.tsx:12").
    for (const inst of issue.instances) {
      const m = /^([\w./()[\]-]+\.(?:tsx|ts|jsx|js)):(\d+)$/.exec(inst.selector || '');
      if (m) { const f = byRel.get(m[1]); push({ file: m[1], line: +m[2], match: f ? (f.lines[+m[2] - 1] || '').trim().slice(0, 140) : inst.detail, reason: 'validator finding' }); }
    }
    // 2. Quoted text in the screen's own file, then anywhere in the app.
    for (const inst of issue.instances.slice(0, 6)) {
      const own = byRel.get(screenFile.get(inst.route));
      for (const needle of needlesOf(inst)) {
        const hit = (own && findLines([own], (l) => l.includes(needle), 1)) || [];
        const hits = hit.length ? hit : findLines(files, (l) => l.includes(needle), 1);
        hits.forEach((h) => push({ ...h, reason: `text "${needle.slice(0, 30)}"` }));
        if (hits.length) break;
      }
    }
    // 3. The design system or tab layout for app-wide issues.
    for (const kind of ISSUE_THEME[issue.id] || []) {
      const pool = kind === 'tabs' ? layouts : design.concat(layouts);
      findLines(pool, (l) => THEME[kind].test(l), 2).forEach((h) => push({ ...h, reason: `${kind} definition` }));
    }
    // 4. Otherwise, the affected screens' files.
    if (!hints.length) for (const r of issue.routes.slice(0, 3)) { const f = screenFile.get(r); if (f && byRel.has(f)) push({ file: f, line: 1, match: `screen ${r}`, reason: 'screen file' }); }
    issue.sourceHints = hints;
  }
  grade.projectRoot = root;
  return grade;
}

module.exports = { locate, needlesOf };
