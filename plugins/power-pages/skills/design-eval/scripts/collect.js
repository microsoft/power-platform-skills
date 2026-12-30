#!/usr/bin/env node

// Collects design evidence for /design-eval: every route at desktop (1440x900) and mobile (390x844),
// with screenshots, measurements, the /audit-accessibility checks, and focus, hover, reduced-motion and
// layout-shift probes. One call per evaluation run.
//
// Usage (values only ever arrive as JSON on stdin, inside a quoted heredoc):
//   node collect.js --input - <<'REQUEST'
//   {"url": "http://localhost:5173", "routes": ["/", "/about"], "project": "<PROJECT_ROOT>"}
//   REQUEST
//
// Writes <project>/docs/design-eval/<run>/{evidence.json, shots/*.jpg}. Playwright comes only from the
// plugin's pinned package. axe-core is the version /audit-accessibility pins, so both skills run the same rules: from
// that skill's install when present, otherwise downloaded and checked against the hash committed in a11y-run.js.
// Nothing is loaded from the project. Output: JSON on stdout. Exit 0 when collection ran (gaps are data), 1 on usage
// or launch errors.

const fs = require('node:fs');
const path = require('node:path');
const { detectBrowser } = require('../../../scripts/lib/detect-browser');
const { loadPlaywright } = require('../../../scripts/lib/load-playwright');
const { downloadPinned } = require('../../../scripts/lib/pinned-download');
const { candidateRoots, loadAxeSource: loadPinnedAxe } = require('../../../scripts/lib/a11y/deps');
const { ENGINE_AXE_SCRIPT } = require('../../../scripts/lib/design-grade/a11y-run');
const {
  gotoSettled, isString, isStringList, normalizeSiteUrl, parseRequest, parseRouteList, redactUrl, redactUrlsInMarkup,
} = require('../../../scripts/lib/review-navigation');
const { measureLoadedPage, emptyRecord } = require('../../../scripts/lib/design-grade/collect-page');
const { CLS_INIT_SCRIPT, waitForStableLayout, reducedMotionProbe } = require('../../../scripts/lib/design-grade/interactions');
const { parseSteps, runSetup, runFlow, samePath } = require('../../../scripts/lib/design-grade/flows');
const { crawlSite, routeShape } = require('../../../scripts/lib/design-grade/navmap');
const { guardMutations } = require('../../../scripts/lib/a11y/states');

const VIEWPORTS = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };
// Pages captured at the same time. Kept low so a busy machine does not distort timing-sensitive measurements.
const CAPTURE_CONCURRENCY = 3;
// Users whose navigation is mapped at the same time, alongside the page captures.
const NAV_CONCURRENCY = 2;

// Runs fn on every item, at most `limit` at a time.
async function inPool(items, limit, fn) {
  let next = 0;
  const worker = async () => { while (next < items.length) await fn(items[next++]); };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
const MAX_ROUTES = 10;
const MAX_ROLES = 4;
const MAX_PAGES = 20;
const MAX_FLOWS = 6;
const MAX_EXCLUDE = 10;
const SETTLE_MS = 800;
const isList = (v) => Array.isArray(v);
const REQUEST_FIELDS = { url: isString, routes: isStringList, project: isString, exclude: isStringList, roles: isList, flows: isList };
const USAGE = 'Usage: node collect.js --input -   (JSON request on stdin: url, routes, project, optional exclude, roles, flows)';

// Users to evaluate as: [{ name, about?, setup?: steps that switch to the user after each page load, routes }].
// Without roles the site is evaluated once, as whoever the dev server shows by default.
function parseRoles(list, defaultRoutes) {
  if (list === undefined) return { roles: [{ name: null, about: null, setup: [], routes: defaultRoutes }] };
  if (!list.length || list.length > MAX_ROLES) return { error: `roles: give 1 to ${MAX_ROLES} users.` };
  const roles = [];
  for (const [n, r] of list.entries()) {
    const at = `roles[${n}]`;
    if (!r || typeof r !== 'object' || Array.isArray(r)) return { error: `${at}: a role is an object with name, setup, and routes.` };
    const extra = Object.keys(r).filter((k) => !['name', 'about', 'setup', 'routes'].includes(k));
    if (extra.length) return { error: `${at}: unexpected field "${extra[0]}".` };
    if (typeof r.name !== 'string' || !/^[\p{L}\p{N} ._'-]{1,40}$/u.test(r.name.trim())) return { error: `${at}: name must be 1 to 40 letters, digits, or spaces.` };
    if (roles.some((x) => x.name === r.name.trim())) return { error: `${at}: duplicate role "${r.name}".` };
    if (r.about !== undefined && (typeof r.about !== 'string' || r.about.length > 300)) return { error: `${at}: about must be a short text.` };
    const setup = parseSteps(r.setup || [], `${at} setup`);
    if (setup.error) return { error: setup.error };
    if (r.routes !== undefined && !isStringList(r.routes)) return { error: `${at}: routes must be a list of paths.` };
    const routes = parseRouteList(r.routes && r.routes.length ? r.routes : defaultRoutes);
    if (routes.length > MAX_ROUTES) return { error: `${at}: at most ${MAX_ROUTES} routes per role.` };
    // One real example per detail route: more records of the same route add time, not coverage.
    const shapes = routes.map(routeShape);
    const dup = routes.find((r, i) => shapes[i] !== r && shapes.indexOf(shapes[i]) !== i);
    if (dup) return { error: `${at}: ${dup} is a second example of ${shapes[routes.indexOf(dup)]}; evaluate one record per detail route.` };
    roles.push({ name: r.name.trim(), about: r.about || null, setup: setup.steps, routes });
  }
  const total = roles.reduce((n, r) => n + r.routes.length, 0);
  if (total > MAX_PAGES) return { error: `At most ${MAX_PAGES} pages across all roles (got ${total}).` };
  return { roles };
}

// Tasks to walk through: [{ name, role?, start, steps }]. A role is required when roles are given.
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
    if (typeof f.start !== 'string' || !/^\/(?!\/)[^\s]*$/.test(f.start)) return { error: `${at}: start must be a path such as "/".` };
    const steps = parseSteps(f.steps, at);
    if (steps.error) return { error: steps.error };
    if (!steps.steps.length) return { error: `${at}: a task needs at least one step.` };
    const key = f.role ? `${f.name.trim()} (${f.role})` : f.name.trim();
    if (flows.some((x) => x.key === key)) return { error: `${at}: duplicate task "${key}".` };
    flows.push({ key, name: f.name.trim(), role: f.role || null, start: f.start, steps: steps.steps });
  }
  return { flows };
}

// Selectors for elements that are not part of the product (for example a local preview or persona toolbar).
// They become one stylesheet rule, so braces, semicolons, comments, and markup are rejected.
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

// Hides excluded elements from the first paint on, so they affect neither screenshots, measurements, nor layout shift.
function excludeScript(selectors) {
  if (!selectors.length) return null;
  // One rule per selector: an invalid selector inside a selector list would drop the whole rule.
  const css = selectors.map((sel) => `${sel}{display:none !important}`).join('\n');
  return `(() => { const css = ${JSON.stringify(css)}; const add = () => { if (document.getElementById('design-eval-exclude')) return; const s = document.createElement('style'); s.id = 'design-eval-exclude'; s.textContent = css; (document.head || document.documentElement).appendChild(s); }; if (document.documentElement) add(); document.addEventListener('DOMContentLoaded', add); })();`;
}

function parseArgs(argv, { readStdin = () => fs.readFileSync(0, 'utf8') } = {}) {
  if (!(argv[0] === '--input' && argv[1] === '-')) return { error: USAGE };
  const { request, error } = parseRequest(readStdin(), REQUEST_FIELDS);
  if (error) return { error };
  if (!request.url || !request.project) return { error: USAGE };
  const site = normalizeSiteUrl(request.url);
  if (site.error) return { error: site.error };
  const routes = parseRouteList(request.routes && request.routes.length ? request.routes : ['/']);
  if (routes.length > MAX_ROUTES) return { error: `Evaluate at most ${MAX_ROUTES} routes per run.` };
  const ex = parseExclude(request.exclude);
  if (ex.error) return { error: ex.error };
  const rl = parseRoles(request.roles, routes);
  if (rl.error) return { error: rl.error };
  const fl = parseFlows(request.flows, rl.roles);
  if (fl.error) return { error: fl.error };
  let stat = null;
  try { stat = fs.statSync(request.project); } catch { /* reported below */ }
  if (!stat || !stat.isDirectory() || !fs.existsSync(path.join(request.project, 'powerpages.config.json'))) {
    return { error: 'project must be a Power Pages code site folder (it contains powerpages.config.json).' };
  }
  return { url: site.url, routes, project: path.resolve(request.project), exclude: ex.exclude, roles: rl.roles, flows: fl.flows };
}

// Each run gets its own folder, so earlier reports stay available for comparison.
function createRunDir(project, now = new Date()) {
  const root = path.join(project, 'docs', 'design-eval');
  fs.mkdirSync(root, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-').replace(/Z$/, '');
  const dir = path.join(root, stamp);
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  return dir;
}

// Facts that depend on a URL's query are read before redaction drops it.
function resolveBeforeRedaction(evidence) {
  for (const page of evidence.pages) {
    for (const v of Object.values(page.viewports)) {
      if (!v || !v.fonts) continue;
      v.fonts.googleFontLinks = (v.fonts.googleFontLinks || []).map((href) => ({ href, hasDisplay: /[?&]display=(swap|optional|fallback)\b/.test(href) }));
      v.links = (v.links || []).map((l) => ({ ...l, dead: l.href !== null && (l.href.trim() === '' || l.href.trim() === '#' || /^javascript:/i.test(l.href.trim())) }));
    }
  }
  return evidence;
}

// Every string in the evidence has URLs cut to origin and path before it is written.
function sanitizeDeep(value) {
  if (typeof value === 'string') return redactUrlsInMarkup(value);
  if (Array.isArray(value)) return value.map(sanitizeDeep);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizeDeep(v)]));
  return value;
}

// How many elements each excluded selector hid on this page. An invalid selector is a warning, not a coverage gap:
// the page is still measured in full.
async function countExcluded(page, selectors, onError) {
  const counts = {};
  for (const sel of selectors) {
    try { counts[sel] = await page.evaluate((x) => document.querySelectorAll(x).length, sel); } catch (error) { onError(`selector "${sel}": ${String(error.message).split('\n')[0]}`); }
  }
  return counts;
}

// Loads a page as a role: the path, then the role's setup steps (for example choosing a preview user). Layout shift
// from switching users is not the site's own, so the shift counter starts again once the setup has run.
async function openAs(page, url, p) {
  await gotoSettled(page, `${url}${p.path}`, { settleMs: SETTLE_MS });
  const r = await runSetup(page, p.setup, { baseUrl: url, returnTo: p.path });
  if (!r.ok) throw new Error(`role setup failed: ${r.error}`);
  // Never measure another page under this page's name.
  if ((p.setup || []).length && !samePath(r.landed, p.path)) throw new Error(`as ${p.role}, ${p.path} could not be opened (the site stayed on ${r.landed})`);
  if ((p.setup || []).length) await page.evaluate(() => { window.__dgCLS = 0; }).catch(() => {});
}

// Every browser context blocks writes (POST/PUT/PATCH/DELETE and WebSocket frames) with the /audit-accessibility guard,
// so loading, probing, and crawling pages never changes data, even when the URL is a deployed site.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const isLocalSite = (url) => { try { return LOCAL_HOSTS.has(new URL(url).hostname); } catch { return false; } };

function writeGuards(url) {
  const origin = (() => { try { return new URL(url).origin; } catch { return null; } })();
  const guards = [];
  return {
    async open(browser, options) {
      const ctx = await browser.newContext(options);
      // The guard routes the whole context, so popups and pages opened later are covered too.
      guards.push(await guardMutations({ context: () => ctx }, { origin }));
      return { ctx, guard: guards[guards.length - 1] };
    },
    summary() {
      const sum = (key) => guards.reduce((n, g) => n + g[key].count, 0);
      const samples = (key) => guards.flatMap((g) => g[key].requests).slice(0, 5);
      return { blocked: sum('blocked'), blockedSamples: samples('blocked'), taskWrites: sum('submitted'), taskWriteSamples: samples('submitted') };
    },
  };
}

const flowSlug = (key) => key.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 60) || 'task';

async function collect({ playwright, channel, url, routes, runDir, axeSource, exclude = [], roles = [{ name: null, setup: [], routes }], flows = [] }) {
  const startedAt = new Date().toISOString();
  const browser = await playwright.chromium.launch({ channel, headless: true });
  const shotsDir = path.join(runDir, 'shots');
  // A page is a path seen as one role; with roles, its key names the role, for example "/cases (Agent)".
  const pages = roles.flatMap((role) => role.routes.map((route) => ({
    ...emptyRecord(role.name ? `${route} (${role.name})` : route), path: route, role: role.name, setup: role.setup, url: redactUrl(`${url}${route}`),
  })));
  const hide = excludeScript(exclude);
  const collected = {};
  const guards = writeGuards(url);
  // Tasks submit forms. On a local dev server they may write to the site itself; on a deployed site they stay guarded.
  const taskWrites = isLocalSite(url);
  const gap = (p, viewport, step, error) => p.collectionErrors.push({ viewport, step, error: String((error && error.message) || error).split('\n')[0].slice(0, 300) });
  try {
    // Each user's setup is tried once first: a wrong label is a mistake in the request, and would otherwise time out on
    // every page.
    // All users at once: nothing is measured yet, so the extra load does not matter.
    await Promise.all(roles.filter((r) => (r.setup || []).length).map(async (role) => {
      const { ctx } = await guards.open(browser, { viewport: VIEWPORTS.desktop, serviceWorkers: 'block' });
      if (hide) await ctx.addInitScript(hide);
      try {
        const page = await ctx.newPage();
        await gotoSettled(page, `${url}${role.routes[0]}`, { settleMs: SETTLE_MS });
        const r = await runSetup(page, role.setup, { baseUrl: url, returnTo: role.routes[0] });
        if (!r.ok) throw new Error(`Could not switch to the user "${role.name}": ${r.error} Fix that user's setup steps and collect again.`);
      } finally {
        await ctx.close().catch(() => {});
      }
    }));
    // Pages are captured a few at a time, each in its own browser contexts, so users and their stored state never mix.
    // Each page is loaded at desktop and mobile width (measurements, then the accessibility checks, which narrow the page
    // to 320px themselves for reflow). Reduced motion needs its own load: switching the setting after the page has
    // started would leave script-driven animations as they were.
    const capture = async (p) => {
      for (const [width, viewport] of Object.entries(VIEWPORTS)) {
        const { ctx: context } = await guards.open(browser, { viewport, deviceScaleFactor: 1, serviceWorkers: 'block' });
        await context.addInitScript(CLS_INIT_SCRIPT);
        if (hide) await context.addInitScript(hide);
        const sizes = [];
        try {
          const page = await context.newPage();
          if (width === 'desktop') {
            page.on('pageerror', (error) => p.errors.push({ type: 'pageerror', message: String(error.message).slice(0, 300) }));
            page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) p.errors.push({ type: 'console', message: m.text().slice(0, 300) }); });
            page.on('requestfailed', (r) => p.failedRequests.push({ url: r.url(), status: 'failed', type: r.resourceType(), reason: (r.failure() || {}).errorText || 'failed' }));
            page.on('response', (r) => {
              if (r.status() >= 400) p.failedRequests.push({ url: r.url(), status: r.status(), type: r.request().resourceType() });
              sizes.push(r.request().sizes().then((s) => ({ type: r.request().resourceType(), bytes: s.responseBodySize + s.responseHeadersSize })).catch(() => ({ type: 'other', bytes: 0 })));
            });
          }
          try {
            await openAs(page, url, p);
            if (exclude.length && width === 'desktop') p.excluded = await countExcluded(page, exclude, (e) => { p.excludeWarnings = (p.excludeWarnings || []).concat(e); });
            await measureLoadedPage(page, { record: p, width, viewport, shotsDir, rootDir: runDir, axeSource });
          } catch (error) {
            if (!p.viewports[width]) p.viewports[width] = { error: String(error.message).split('\n')[0] };
            else gap(p, width, 'post-measure', error);
          }
          await page.close();
        } finally {
          await context.close();
        }
        if (width === 'desktop') {
          for (const { type, bytes } of await Promise.all(sizes)) p.pageWeightByType[type] = (p.pageWeightByType[type] || 0) + bytes;
        }
      }
      const { ctx: reduced } = await guards.open(browser, { viewport: VIEWPORTS.desktop, deviceScaleFactor: 1, reducedMotion: 'reduce', serviceWorkers: 'block' });
      if (hide) await reduced.addInitScript(hide);
      try {
        const page = await reduced.newPage();
        await openAs(page, url, p);
        await waitForStableLayout(page);
        p.reducedMotion = await reducedMotionProbe(page);
      } catch (error) {
        gap(p, 'desktop', 'reduced-motion', error);
      } finally {
        await reduced.close();
      }
    };
    // Tasks and the navigation map do not depend on the page captures, so they run alongside them, one at a time, in
    // their own browser contexts. Tasks run first and are saved to tasks.json as soon as they finish, so the task judge
    // can start while the pages are still being captured.
    const tasks = [];
    const navigation = [];
    const stamp = () => new Date().toISOString();
    const timing = {};
    const site = async () => {
      timing.tasks = { startedAt: stamp() };
      for (const [index, flow] of flows.entries()) {
        const role = roles.find((r) => r.name === flow.role) || roles[0];
        const { ctx, guard } = await guards.open(browser, { viewport: VIEWPORTS.desktop, deviceScaleFactor: 1, serviceWorkers: 'block' });
        if (hide) await ctx.addInitScript(hide);
        try {
          const page = await ctx.newPage();
          // The task number keeps names unique when two task keys share a slug or its 60-character prefix.
          const slug = `${index + 1}-${flowSlug(flow.key)}`;
          const shot = async (pg, n) => {
            const file = path.join(shotsDir, `task-${slug}-${n}.jpg`);
            try { await pg.screenshot({ path: file, type: 'jpeg', quality: 70 }); return path.relative(runDir, file).split(path.sep).join('/'); } catch { return null; }
          };
          const walk = () => runFlow(page, flow, { baseUrl: url, setup: role.setup, shot });
          tasks.push(await (taskWrites ? guard.allowWrites(walk) : walk()));
        } catch (error) {
          tasks.push({ key: flow.key, name: flow.name, role: flow.role, start: flow.start, steps: [], completed: false, failedAt: 0, error: String(error.message || error).split('\n')[0].slice(0, 200) });
        } finally {
          await ctx.close();
        }
      }
      timing.tasks.finishedAt = stamp();
      const taskFile = sanitizeDeep({
        tool: 'design-eval', baseUrl: redactUrl(url), roles: roles.filter((r) => r.name).map((r) => ({ name: r.name, about: r.about, routes: r.routes })), flows: tasks,
      });
      fs.writeFileSync(path.join(runDir, 'tasks.json'), JSON.stringify(taskFile, null, 2));
      // The task judge's inputs are complete now; it can start while the pages are still being captured.
      if (tasks.length) require('./grade').writeTaskCandidates(runDir, taskFile);
      // Navigation map, once per role, from the home page; NAV_CONCURRENCY users at a time, kept in role order.
      timing.navigation = { startedAt: stamp() };
      const maps = new Array(roles.length);
      await inPool(roles.map((role, i) => ({ role, i })), NAV_CONCURRENCY, async ({ role, i }) => {
        const { ctx } = await guards.open(browser, { viewport: VIEWPORTS.desktop, deviceScaleFactor: 1, serviceWorkers: 'block' });
        if (hide) await ctx.addInitScript(hide);
        try {
          maps[i] = { role: role.name, ...(await crawlSite({ openPage: () => ctx.newPage(), baseUrl: url, setup: role.setup })) };
        } catch (error) {
          maps[i] = { role: role.name, error: String(error.message || error).split('\n')[0].slice(0, 200), pages: {} };
        } finally {
          await ctx.close();
        }
      });
      navigation.push(...maps);
      timing.navigation.finishedAt = stamp();
    };
    const capturePages = async () => {
      timing.pages = { startedAt: stamp() };
      await inPool(pages, CAPTURE_CONCURRENCY, capture);
      timing.pages.finishedAt = stamp();
    };
    await Promise.all([capturePages(), site()]);
    collected.timing = timing;
    collected.navigation = navigation;
    collected.flows = tasks;
    collected.writeGuard = { taskWritesAllowed: taskWrites, ...guards.summary() };
  } finally {
    await browser.close();
  }
  const finishedAt = new Date().toISOString();
  for (const p of pages) delete p.setup;
  return sanitizeDeep(resolveBeforeRedaction({
    tool: 'design-eval', collectedAt: finishedAt, timing: { collect: { startedAt, finishedAt }, ...(collected.timing || {}) }, baseUrl: redactUrl(url), viewports: VIEWPORTS, excluded: exclude,
    roles: roles.filter((r) => r.name).map((r) => ({ name: r.name, about: r.about, routes: r.routes })),
    pages, navigation: collected.navigation || [], flows: collected.flows || [], writeGuard: collected.writeGuard || null,
  }));
}

// The scope a run used, in the request's own form, so a later run can send it back unchanged (see SKILL.md step 1).
const stepOut = (x) => ({ [x.action]: x.target, ...(x.value !== undefined ? { value: x.value } : {}) });
function scopeOf(args) {
  const named = args.roles.filter((r) => r.name);
  return {
    savedAt: new Date().toISOString(),
    ...(args.exclude.length ? { exclude: args.exclude } : {}),
    ...(named.length
      ? { roles: named.map((r) => ({ name: r.name, ...(r.about ? { about: r.about } : {}), ...(r.setup.length ? { setup: r.setup.map(stepOut) } : {}), routes: r.routes })) }
      : { routes: args.routes }),
    ...(args.flows.length ? { flows: args.flows.map((f) => ({ name: f.name, ...(f.role ? { role: f.role } : {}), start: f.start, steps: f.steps.map(stepOut) })) } : {}),
  };
}

// The axe-core version /audit-accessibility pins: from its install when present, otherwise downloaded and checked
// against the committed hash. Nothing is installed and nothing is asked; without a network the accessibility result
// is incomplete.
async function loadAxe({ roots = candidateRoots(), loadPinned = loadPinnedAxe, download = downloadPinned } = {}) {
  try {
    return loadPinned(roots).source;
  } catch {
    return (await download(ENGINE_AXE_SCRIPT)).toString('utf8');
  }
}

async function main(argv = process.argv.slice(2), {
  write = (s) => process.stdout.write(s),
  writeError = (s) => process.stderr.write(s),
  readStdin,
  loadPlaywrightFn = loadPlaywright,
  channel = detectBrowser,
  loadAxeSourceFn = loadAxe,
  now,
} = {}) {
  const args = parseArgs(argv, { readStdin });
  if (args.error) {
    writeError(`${args.error}\n`);
    return 1;
  }
  const playwright = loadPlaywrightFn();
  if (!playwright) {
    writeError('Playwright could not be loaded from the pinned @playwright/mcp package. Check that npm can reach its registry.\n');
    return 1;
  }
  let axeSource = null;
  try { axeSource = await loadAxeSourceFn(); } catch { /* recorded as a coverage gap per page */ }
  const runDir = createRunDir(args.project, now);
  try {
    const evidence = await collect({ playwright, channel: channel(), url: args.url, routes: args.routes, runDir, axeSource, exclude: args.exclude, roles: args.roles, flows: args.flows });
    fs.writeFileSync(path.join(runDir, 'evidence.json'), JSON.stringify(evidence, null, 2));
    // The page judge's inputs, so the skill goes straight from collecting to judging.
    const cands = require('./grade').writeCandidates(runDir, evidence);
    // Saved only when something loaded, so a broken request is not reused.
    if (evidence.pages.some((p) => p.viewports.desktop && !p.viewports.desktop.error)) {
      fs.writeFileSync(path.join(path.dirname(runDir), 'scope.json'), JSON.stringify(scopeOf(args), null, 2));
    }
    const loaded = evidence.pages.filter((p) => p.viewports.desktop && !p.viewports.desktop.error);
    write(`${JSON.stringify({
      runDir,
      candidates: { count: cands.count, keys: cands.keys, pageJudges: cands.pageJudges, recheck: cands.recheck, sharedPages: cands.sharedPages, prefilledAnswers: cands.prefilledAnswers },
      routes: evidence.pages.map((p) => ({ route: p.route, loaded: loaded.includes(p), error: (p.viewports.desktop || {}).error || null })),
      screenshots: evidence.pages.flatMap((p) => Object.values(p.screenshots).flatMap((s) => [s.fold, s.full]).map((f) => path.join(runDir, f))),
      gaps: evidence.pages.flatMap((p) => p.collectionErrors.map((g) => `${p.route} ${g.viewport} ${g.step}: ${g.error}`)),
      navigation: evidence.navigation.map((n) => ({ role: n.role, pages: Object.keys(n.pages || {}).length, truncated: !!n.truncated, error: n.error || null })),
      writeGuard: evidence.writeGuard,
      tasks: evidence.flows.map((f) => ({ task: f.key, completed: f.completed, failedAt: f.failedAt, setupError: f.setupError || null, error: f.error || (f.steps.find((x) => !x.ok) || {}).error || null })),
      ...(args.exclude.length ? {
        excluded: Object.fromEntries(args.exclude.map((sel) => [sel, evidence.pages.reduce((n, p) => n + ((p.excluded || {})[sel] || 0), 0)])),
        excludeWarnings: evidence.pages.flatMap((p) => (p.excludeWarnings || []).map((w) => `${p.route} ${w}`)),
      } : {}),
    }, null, 1)}\n`);
    return 0;
  } catch (error) {
    writeError(`Design evaluation capture failed: ${String(error.message).split('\n')[0]}\n`);
    return 1;
  }
}

if (require.main === module) {
  main().then((code) => process.exit(code));
}

module.exports = { main, isLocalSite, writeGuards, loadAxe, parseArgs, scopeOf, parseExclude, excludeScript, createRunDir, sanitizeDeep, resolveBeforeRedaction, inPool, VIEWPORTS, MAX_ROUTES, CAPTURE_CONCURRENCY, NAV_CONCURRENCY };
