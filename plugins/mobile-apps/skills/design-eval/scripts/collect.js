#!/usr/bin/env node

// Collects design evidence for /design-eval on a Power Apps mobile app: every screen of its sample-data web preview at
// phone size (390x844) in light and dark mode, with screenshots, measurements, an axe-core audit, and bottom-bar,
// pressed-state, narrow-phone, reduced-motion and loading probes; the user tasks walked step by step; the plugin's own
// screen-quality validator; and the app's declared design and navigation graph. One call per evaluation run.
//
// Usage (values only ever arrive as JSON on stdin, inside a quoted heredoc):
//   node collect.js --input - <<'REQUEST'
//   {"url": "http://localhost:8081", "project": "<APP_ROOT>"}
//   REQUEST
//
// Optional fields: "screens" (paths to evaluate instead of the plan's Screen Map), "exclude" (CSS selectors of preview
// tooling to hide), "roles" (users: name, about, setup steps, screens), "flows" (tasks: name, role, start, steps).
// Writes <APP_ROOT>/docs/design-eval/<run>/{evidence.json, tasks.json, candidates*.json, judge-plan.json, shots/*.jpg}.
// Playwright comes only from the plugin's pinned package and axe-core only when it matches the committed hash; nothing
// is loaded from the app. Output: JSON on stdout. Exit 0 when collection ran (gaps are data), 1 on usage or launch errors.

const fs = require('node:fs');
const path = require('node:path');
const { browserLaunchOptions, loadAxeSource, loadPlaywright } = require('../../../scripts/lib/design-grade/browser');
const { firstLine, isList, isString, isStringList, normalizePreviewUrl, parseRequest, redactUrl, sanitizeDeep, NAVIGATION_TIMEOUT_MS } = require('../../../scripts/lib/design-grade/request');
const { isMobileApp, readApp, isDynamic, MAX_SCREENS } = require('../../../scripts/lib/design-grade/app-project');
const { measureLoadedScreen, emptyRecord, slugOf } = require('../../../scripts/lib/design-grade/collect-screen');
const { NORMALIZE_SCRIPT, waitForStableLayout, reducedMotionProbe } = require('../../../scripts/lib/design-grade/interactions');
const { parseSteps, runSetup, runFlow, samePath, settle, pathOf } = require('../../../scripts/lib/design-grade/flows');

const PHONE = { width: 390, height: 844 };
const THEMES = ['light', 'dark'];
const CAPTURE_CONCURRENCY = 3;
const MAX_ROLES = 4;
const MAX_TOTAL = 20;
const MAX_FLOWS = 6;
const MAX_EXCLUDE = 10;
const SETTLE_MS = 600;
const DEV_TOOLING = ['#error-toast'];
const REQUEST_FIELDS = { url: isString, project: isString, screens: isStringList, exclude: isStringList, roles: isList, flows: isList };
const USAGE = 'Usage: node collect.js --input -   (JSON request on stdin: url, project, optional screens, exclude, roles, flows)';
const isPath = (p) => typeof p === 'string' && /^\/(?!\/)[^\s]*$/.test(p) && p.length <= 200;

async function inPool(items, limit, fn) {
  let next = 0;
  const worker = async () => { while (next < items.length) await fn(items[next++]); };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function parseRoles(list, defaults) {
  if (list === undefined) return { roles: [{ name: null, about: null, setup: [], screens: defaults }] };
  if (!list.length || list.length > MAX_ROLES) return { error: `roles: give 1 to ${MAX_ROLES} users.` };
  const roles = [];
  for (const [n, r] of list.entries()) {
    const at = `roles[${n}]`;
    if (!r || typeof r !== 'object' || Array.isArray(r)) return { error: `${at}: a role is an object with name, setup, and screens.` };
    const extra = Object.keys(r).filter((k) => !['name', 'about', 'setup', 'screens'].includes(k));
    if (extra.length) return { error: `${at}: unexpected field "${extra[0]}".` };
    if (typeof r.name !== 'string' || !/^[\p{L}\p{N} ._'-]{1,40}$/u.test(r.name.trim())) return { error: `${at}: name must be 1 to 40 letters, digits, or spaces.` };
    if (roles.some((x) => x.name === r.name.trim())) return { error: `${at}: duplicate role "${r.name}".` };
    if (r.about !== undefined && (typeof r.about !== 'string' || r.about.length > 300)) return { error: `${at}: about must be a short text.` };
    const setup = parseSteps(r.setup || [], `${at} setup`);
    if (setup.error) return { error: setup.error };
    if (r.screens !== undefined && !(isStringList(r.screens) && r.screens.every(isPath))) return { error: `${at}: screens must be a list of paths such as "/inspections".` };
    roles.push({ name: r.name.trim(), about: r.about || null, setup: setup.steps, screens: r.screens && r.screens.length ? r.screens : defaults });
  }
  const total = roles.reduce((n, r) => n + r.screens.length, 0);
  if (total > MAX_TOTAL) return { error: `At most ${MAX_TOTAL} screens across all roles (got ${total}).` };
  return { roles };
}

function parseFlows(list, roles) {
  if (list === undefined) return { flows: [] };
  if (list.length > MAX_FLOWS) return { error: `flows: at most ${MAX_FLOWS} tasks.` };
  const named = roles.filter((r) => r.name);
  const flows = [];
  for (const [n, f] of list.entries()) {
    const at = `flows[${n}]`;
    if (!f || typeof f !== 'object' || Array.isArray(f)) return { error: `${at}: a task is an object with name, start, and steps.` };
    const extra = Object.keys(f).filter((k) => !['name', 'role', 'start', 'steps'].includes(k));
    if (extra.length) return { error: `${at}: unexpected field "${extra[0]}".` };
    if (typeof f.name !== 'string' || !f.name.trim() || f.name.length > 80) return { error: `${at}: name is required (at most 80 characters).` };
    if (named.length && !named.some((r) => r.name === f.role)) return { error: `${at}: role must be one of ${named.map((r) => `"${r.name}"`).join(', ')}.` };
    if (!named.length && f.role !== undefined) return { error: `${at}: role is only used together with roles.` };
    if (!isPath(f.start)) return { error: `${at}: start must be a screen path such as "/home".` };
    const steps = parseSteps(f.steps, at);
    if (steps.error) return { error: steps.error };
    if (!steps.steps.length) return { error: `${at}: a task needs at least one step.` };
    const key = f.role ? `${f.name.trim()} (${f.role})` : f.name.trim();
    if (flows.some((x) => x.key === key)) return { error: `${at}: duplicate task "${key}".` };
    flows.push({ key, name: f.name.trim(), role: f.role || null, start: f.start, steps: steps.steps });
  }
  return { flows };
}

function parseExclude(list) {
  const out = [];
  for (const raw of list || []) {
    const sel = raw.trim();
    if (!sel) continue;
    if (sel.length > 200 || /[{};<\\]|\/\*/.test(sel)) return { error: `exclude: "${sel.slice(0, 60)}" is not a plain CSS selector.` };
    out.push(sel);
  }
  if (out.length > MAX_EXCLUDE) return { error: `exclude: at most ${MAX_EXCLUDE} selectors.` };
  return { exclude: out };
}

function excludeScript(selectors) {
  if (!selectors.length) return null;
  const css = selectors.map((sel) => `${sel}{display:none !important}`).join('\n');
  return `(() => { const css = ${JSON.stringify(css)}; const add = () => { if (document.getElementById('design-eval-exclude')) return; const s = document.createElement('style'); s.id = 'design-eval-exclude'; s.textContent = css; (document.head || document.documentElement).appendChild(s); }; if (document.documentElement) add(); document.addEventListener('DOMContentLoaded', add); })();`;
}

function parseArgs(argv, { readStdin = () => fs.readFileSync(0, 'utf8') } = {}) {
  if (!(argv[0] === '--input' && argv[1] === '-')) return { error: USAGE };
  const { request, error } = parseRequest(readStdin(), REQUEST_FIELDS);
  if (error) return { error };
  if (!request.url || !request.project) return { error: USAGE };
  const preview = normalizePreviewUrl(request.url);
  if (preview.error) return { error: preview.error };
  let stat = null;
  try { stat = fs.statSync(request.project); } catch { /* reported below */ }
  if (!stat || !stat.isDirectory() || !isMobileApp(request.project)) return { error: 'project must be a Power Apps mobile app folder (an app/ folder and @microsoft/power-apps-native-host in package.json).' };
  if (request.screens && !request.screens.every(isPath)) return { error: 'screens must be a list of paths such as "/inspections".' };
  if (request.screens && request.screens.length > MAX_SCREENS) return { error: `Evaluate at most ${MAX_SCREENS} screens per role.` };
  const ex = parseExclude(request.exclude);
  if (ex.error) return { error: ex.error };
  return { url: preview.url, project: path.resolve(request.project), screens: request.screens || null, exclude: ex.exclude, rolesRaw: request.roles, flowsRaw: request.flows };
}

function createRunDir(project, now = new Date()) {
  const root = path.join(project, 'docs', 'design-eval');
  fs.mkdirSync(root, { recursive: true });
  const dir = path.join(root, now.toISOString().replace(/[:.]/g, '-').replace(/Z$/, ''));
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  return dir;
}

const flowSlug = (key) => key.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 60) || 'task';

function contextOptions(theme, extra = {}) {
  return { viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme === 'dark' ? 'dark' : 'light', serviceWorkers: 'block', ...extra };
}

async function newContext(browser, theme, scripts, extra) {
  const ctx = await browser.newContext(contextOptions(theme, extra));
  for (const s of scripts) if (s) await ctx.addInitScript(s);
  return ctx;
}

// Loads a screen as a role: the path, then the role's setup steps. Never measures another screen under this one's name.
async function openAs(page, url, rec) {
  await page.goto(`${url}${rec.path}`, { waitUntil: 'load', timeout: NAVIGATION_TIMEOUT_MS });
  await settle(page, SETTLE_MS);
  const r = await runSetup(page, rec.setup, { baseUrl: url, returnTo: rec.path });
  if (!r.ok) throw new Error(`role setup failed: ${r.error}`);
  if (!samePath(r.landed, rec.path)) throw new Error(`${rec.role ? `as ${rec.role}, ` : ''}${rec.path} could not be opened (the app stayed on ${r.landed})`);
}

// While the screen first loads: how long a centered loading indicator was the only thing on it.
async function loadingSample(page) {
  let spinnerOnly = 0;
  let longest = 0;
  for (let t = 0; t < 30; t++) {
    const s = await page.evaluate(() => {
      const busy = [...document.querySelectorAll('[role="progressbar"]')].some((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && Math.abs((r.left + r.right) / 2 - innerWidth / 2) < 40; });
      const words = (document.body ? document.body.innerText : '').split(/\s+/).filter((w) => w.length > 1).length;
      return { busy, words };
    }).catch(() => null);
    if (s && s.busy && s.words < 5) { spinnerOnly += 100; longest = Math.max(longest, spinnerOnly); } else spinnerOnly = 0;
    if (s && !s.busy && s.words >= 5) break;
    await page.waitForTimeout(100);
  }
  return { spinnerOnlyMs: longest };
}

// A dynamic screen with no sample-record id in the fixtures is reached by tapping: open a screen that links to it and
// tap rows until the app lands on a path that fits the pattern.
async function resolveByTapping(browser, url, pattern, parents, scripts) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${pattern.split('/').map((seg) => (/^\[.+\]$/.test(seg) ? '[^/]+' : esc(seg))).join('/')}$`);
  const ctx = await newContext(browser, 'light', scripts);
  try {
    const page = await ctx.newPage();
    for (const parent of parents.slice(0, 3)) {
      for (let i = 0; i < 8; i++) {
        await page.goto(`${url}${parent}`, { waitUntil: 'load', timeout: NAVIGATION_TIMEOUT_MS });
        await waitForStableLayout(page);
        const targets = page.locator('main [role="button"], [role="button"], button, a[href]');
        const n = await targets.count();
        if (i >= n) break;
        const el = targets.nth(i);
        if (!(await el.isVisible().catch(() => false))) continue;
        await el.click({ timeout: 4000 }).catch(() => {});
        await settle(page, 400);
        const landed = pathOf(page.url());
        if (landed && re.test(landed.split('?')[0])) return landed;
      }
    }
  } finally {
    await ctx.close();
  }
  return null;
}

async function collect({ playwright, launch, url, app, runDir, axeSource, exclude, roles, flows, gaps }) {
  const startedAt = new Date().toISOString();
  const browser = await playwright.chromium.launch({ ...launch, headless: true });
  const shotsDir = path.join(runDir, 'shots');
  // The Expo development error toast is tooling, never app content; its message is still recorded as a script error.
  const hide = excludeScript([...DEV_TOOLING, ...exclude]);
  const scripts = [NORMALIZE_SCRIPT, hide];
  const timing = {};
  const stamp = () => new Date().toISOString();
  const byPath = new Map(app.screens.screens.filter((s) => s.path).map((s) => [s.path, s]));
  const records = roles.flatMap((role) => role.screens.map((p) => {
    const meta = byPath.get(p) || {};
    const key = role.name ? `${p} (${role.name})` : p;
    return { ...emptyRecord(key), path: p, pattern: meta.pattern || p, name: meta.name || null, file: meta.file || null, presentation: meta.presentation || 'default', purpose: meta.purpose || '', role: role.name, setup: role.setup, url: redactUrl(`${url}${p}`) };
  }));
  const tasks = [];
  try {
    // Each user's switch is tried once first: a wrong label is a request mistake that would otherwise fail every screen.
    await Promise.all(roles.filter((r) => r.setup.length).map(async (role) => {
      const ctx = await newContext(browser, 'light', scripts);
      try {
        const page = await ctx.newPage();
        await page.goto(`${url}${role.screens[0]}`, { waitUntil: 'load', timeout: NAVIGATION_TIMEOUT_MS });
        await settle(page, SETTLE_MS);
        const r = await runSetup(page, role.setup, { baseUrl: url, returnTo: role.screens[0] });
        if (!r.ok) throw new Error(`Could not switch to the user "${role.name}": ${r.error} Fix that user's setup steps and collect again.`);
      } finally {
        await ctx.close().catch(() => {});
      }
    }));

    const capture = async (rec) => {
      for (const theme of THEMES) {
        const ctx = await newContext(browser, theme, scripts);
        try {
          const page = await ctx.newPage();
          if (theme === 'light') {
            page.on('pageerror', (e) => rec.errors.push({ type: 'pageerror', message: String(e.message).slice(0, 300) }));
            page.on('console', (m) => { if (m.type() === 'error') rec.errors.push({ type: 'console', message: m.text().slice(0, 300) }); });
            page.on('requestfailed', (r) => rec.failedRequests.push({ url: r.url(), status: 'failed', type: r.resourceType(), reason: (r.failure() || {}).errorText || 'failed' }));
            page.on('response', (r) => { if (r.status() >= 400) rec.failedRequests.push({ url: r.url(), status: r.status(), type: r.request().resourceType() }); });
            await page.goto(`${url}${rec.path}`, { waitUntil: 'commit', timeout: NAVIGATION_TIMEOUT_MS }).catch(() => {});
            if (!rec.setup.length) rec.loading = await loadingSample(page);
          }
          await openAs(page, url, rec);
          await measureLoadedScreen(page, { record: rec, theme, viewport: PHONE, shotsDir, rootDir: runDir, axeSource });
        } catch (error) {
          if (!rec.themes[theme]) rec.themes[theme] = { error: firstLine(error) };
          else rec.collectionErrors.push({ viewport: theme, step: 'post-measure', error: firstLine(error) });
        } finally {
          await ctx.close();
        }
        if (theme === 'light' && rec.themes.light && rec.themes.light.error) break;
      }
      if (!rec.themes.light || rec.themes.light.error) return;
      const ctx = await newContext(browser, 'light', scripts, { reducedMotion: 'reduce' });
      try {
        const page = await ctx.newPage();
        await openAs(page, url, rec);
        await waitForStableLayout(page);
        rec.reducedMotion = await reducedMotionProbe(page);
      } catch (error) {
        rec.collectionErrors.push({ viewport: 'light', step: 'reduced-motion', error: firstLine(error) });
      } finally {
        await ctx.close();
      }
    };

    // Tasks run alongside the screen captures and are saved to tasks.json as soon as they finish, so the task judge can
    // start early.
    const walkTasks = async () => {
      timing.tasks = { startedAt: stamp() };
      for (const flow of flows) {
        const role = roles.find((r) => r.name === flow.role) || roles[0];
        const ctx = await newContext(browser, 'light', scripts);
        try {
          const page = await ctx.newPage();
          const slug = flowSlug(flow.key);
          const shot = async (pg, n) => {
            const file = path.join(shotsDir, `task-${slug}-${n}.jpg`);
            try { await pg.screenshot({ path: file, type: 'jpeg', quality: 70 }); return path.relative(runDir, file).split(path.sep).join('/'); } catch { return null; }
          };
          tasks.push(await runFlow(page, flow, { baseUrl: url, setup: role.setup, shot }));
        } catch (error) {
          tasks.push({ key: flow.key, name: flow.name, role: flow.role, start: flow.start, steps: [], completed: false, failedAt: 0, error: firstLine(error, 200) });
        } finally {
          await ctx.close();
        }
      }
      timing.tasks.finishedAt = stamp();
      const taskFile = sanitizeDeep({ tool: 'design-eval', baseUrl: redactUrl(url), roles: roles.filter((r) => r.name).map((r) => ({ name: r.name, about: r.about, screens: r.screens })), flows: tasks });
      fs.writeFileSync(path.join(runDir, 'tasks.json'), JSON.stringify(taskFile, null, 2));
      if (tasks.length) require('./grade').writeTaskCandidates(runDir, taskFile);
    };
    const captureScreens = async () => {
      timing.screens = { startedAt: stamp() };
      await inPool(records, CAPTURE_CONCURRENCY, capture);
      timing.screens.finishedAt = stamp();
    };
    await Promise.all([captureScreens(), walkTasks()]);
  } finally {
    await browser.close();
  }
  for (const r of records) delete r.setup;
  const finishedAt = new Date().toISOString();
  const nav = app.navigation;
  const entry = nav.tabRoots[0] || (records[0] && records[0].pattern) || '/';
  return sanitizeDeep({
    tool: 'design-eval', platform: 'mobile', collectedAt: finishedAt, timing: { collect: { startedAt, finishedAt }, ...timing }, baseUrl: redactUrl(url),
    viewports: { light: PHONE, dark: PHONE }, excluded: exclude,
    roles: roles.filter((r) => r.name).map((r) => ({ name: r.name, about: r.about, screens: r.screens })),
    app: {
      name: app.design.appName, gradability: app.gradability, screenSource: app.screens.source, fixtures: app.screens.fixtures,
      missing: app.screens.screens.filter((s) => s.missing).map((s) => ({ name: s.name, route: s.route, file: s.file, pattern: s.pattern })),
      unresolved: gaps.unresolved,
      design: { tokens: app.design.tokens, fonts: app.design.fonts, loadedFonts: app.design.loadedFonts, designSystem: app.design.designSystem, planDesign: app.design.planDesign, aesthetic: app.design.aesthetic, industry: app.design.industry },
      navigation: { edges: nav.edges, tabRoots: nav.tabRoots, entry, depth: nav.depthFrom(entry) },
    },
    source: { validator: app.source.validator },
    screens: records, flows: tasks,
  });
}

// The scope a run used, in the request's own form, so a later run can send it back unchanged.
const stepOut = (x) => ({ [x.action]: x.target, ...(x.value !== undefined ? { value: x.value } : {}) });
function scopeOf(args, roles, flows) {
  const named = roles.filter((r) => r.name);
  return {
    savedAt: new Date().toISOString(),
    ...(args.exclude.length ? { exclude: args.exclude } : {}),
    ...(named.length ? { roles: named.map((r) => ({ name: r.name, ...(r.about ? { about: r.about } : {}), ...(r.setup.length ? { setup: r.setup.map(stepOut) } : {}), screens: r.screens })) } : { screens: roles[0].screens }),
    ...(flows.length ? { flows: flows.map((f) => ({ name: f.name, ...(f.role ? { role: f.role } : {}), start: f.start, steps: f.steps.map(stepOut) })) } : {}),
  };
}

async function main(argv = process.argv.slice(2), {
  write = (s) => process.stdout.write(s), writeError = (s) => process.stderr.write(s), readStdin,
  loadPlaywrightFn = loadPlaywright, launchOptions = browserLaunchOptions, loadAxeSourceFn = loadAxeSource, now,
} = {}) {
  const args = parseArgs(argv, { readStdin });
  if (args.error) { writeError(`${args.error}\n`); return 1; }
  const app = readApp(args.project);
  if (!app.gradability.gradable) { writeError(`${app.gradability.reason}\n`); return 1; }
  // Screens: the request's list, else the Screen Map (dynamic routes filled with sample-record ids).
  const planned = app.screens.screens.filter((s) => s.path).map((s) => s.path);
  let defaults = (args.screens || planned).slice(0, MAX_SCREENS);
  const roleList = parseRoles(args.rolesRaw, defaults);
  if (roleList.error) { writeError(`${roleList.error}\n`); return 1; }
  const flowList = parseFlows(args.flowsRaw, roleList.roles);
  if (flowList.error) { writeError(`${flowList.error}\n`); return 1; }
  const playwright = loadPlaywrightFn();
  if (!playwright) { writeError('Playwright could not be loaded from the pinned playwright-core package. Check that npm can reach its registry.\n'); return 1; }
  let axeSource = null;
  try { axeSource = await loadAxeSourceFn(); } catch { /* recorded as a coverage gap per screen */ }
  const runDir = createRunDir(args.project, now);
  const gaps = { unresolved: [] };
  try {
    // Dynamic screens without a sample id are reached by tapping from a screen that links to them.
    if (!args.screens && app.screens.unresolved.length) {
      const browser = await playwright.chromium.launch({ ...launchOptions(), headless: true });
      try {
        for (const u of app.screens.unresolved) {
          // Screens that link to it, as concrete paths (a dynamic parent such as /counts/[id] uses its resolved path).
          const concrete = (pattern) => (!isDynamic(pattern) ? pattern : (app.screens.screens.find((x) => x.pattern === pattern && x.path) || {}).path);
          const parents = Object.entries(app.navigation.edges).filter(([, to]) => to.includes(u.pattern)).map(([from]) => concrete(from)).filter(Boolean);
          const found = parents.length ? await resolveByTapping(browser, args.url, u.pattern, parents, [NORMALIZE_SCRIPT, excludeScript([...DEV_TOOLING, ...args.exclude])]) : null;
          if (found && defaults.length < MAX_SCREENS) { app.screens.screens.push({ ...u, path: found }); for (const r of roleList.roles) if (r.screens === defaults || !args.rolesRaw) r.screens = r.screens.concat(found); defaults = defaults.concat(found); }
          else gaps.unresolved.push({ pattern: u.pattern, name: u.name, reason: parents.length ? 'no tap from a linking screen reached it' : u.needs ? `it needs ${u.needs.join(', ')} and no screen links to it` : 'no screen links to it and the fixtures have no matching id' });
        }
      } finally {
        await browser.close();
      }
    }
    const evidence = await collect({ playwright, launch: launchOptions(), url: args.url, app, runDir, axeSource, exclude: args.exclude, roles: roleList.roles, flows: flowList.flows, gaps });
    fs.writeFileSync(path.join(runDir, 'evidence.json'), JSON.stringify(evidence, null, 2));
    const cands = require('./grade').writeCandidates(runDir, evidence);
    const loaded = evidence.screens.filter((s) => s.themes.light && !s.themes.light.error);
    if (loaded.length) fs.writeFileSync(path.join(path.dirname(runDir), 'scope.json'), JSON.stringify(scopeOf(args, roleList.roles, flowList.flows), null, 2));
    write(`${JSON.stringify({
      runDir,
      candidates: { count: cands.count, keys: cands.keys, recheck: cands.recheck, sharedScreens: cands.sharedScreens, prefilledAnswers: cands.prefilledAnswers },
      screens: evidence.screens.map((s) => ({ screen: s.key, loaded: loaded.includes(s), error: (s.themes.light || {}).error || null })),
      notReached: gaps.unresolved, missingFromPlan: evidence.app.missing.map((m) => `${m.route} (${m.file})`),
      gaps: evidence.screens.flatMap((s) => s.collectionErrors.map((g) => `${s.key} ${g.viewport} ${g.step}: ${g.error}`)),
      tasks: evidence.flows.map((f) => ({ task: f.key, completed: f.completed, failedAt: f.failedAt, setupError: f.setupError || null, error: f.error || ((f.steps || []).find((x) => !x.ok) || {}).error || null })),
      validator: { findings: (evidence.source.validator.issues || []).length, error: evidence.source.validator.error || null },
      ...(args.exclude.length ? { excluded: args.exclude } : {}),
    }, null, 1)}\n`);
    return 0;
  } catch (error) {
    writeError(`Design evaluation capture failed: ${firstLine(error)}\n`);
    return 1;
  }
}

if (require.main === module) {
  main().then((code) => process.exit(code));
}

module.exports = { main, parseArgs, parseRoles, parseFlows, parseExclude, excludeScript, scopeOf, createRunDir, PHONE, THEMES, MAX_TOTAL };
