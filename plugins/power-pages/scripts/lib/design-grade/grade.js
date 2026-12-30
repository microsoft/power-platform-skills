'use strict';

// Builds grade.json from evidence.json (+ judgments.json). Pure apart from file I/O in the CLI wrapper.

const { completeJudgments } = require('./judge-plan');
const { loadCatalog, judgmentIds, flowJudgmentIds, measuredAllowed, profileOf, maxSeverity, severityRank } = require('./catalog');
const { runChecks } = require('./checks');
const { scoreAll, rankIssues } = require('./scoring');
const { buildAccessibility } = require('./accessibility');
const { platformIssues } = require('./platform-fit');

const RESULTS = new Set(['pass', 'fail', 'n/a']);
const DECISIONS = new Set(['confirm', 'dismiss']);
const MIN_DISMISS_REASON = 20;

// Measured issues, merged across pages: the candidates the judge must confirm or dismiss.
function profilePages(evidence, profile) {
  // The first-impression profile looks only at the start page (the first captured route).
  return profile === 'first-impression' ? { ...evidence, pages: evidence.pages.slice(0, 1), navigation: [], flows: [] } : evidence;
}

function autoIssues(evidence, profile = 'full') {
  const allowed = measuredAllowed(profile);
  return runChecks(profilePages(evidence, profile)).issues.filter((i) => allowed(i.id));
}

function candidateIssues(evidence, profile = 'full') {
  return mergeAcrossPages(autoIssues(evidence, profile)).sort((a, b) => a.key.localeCompare(b.key));
}

// Tasks that ran far enough to judge: the user switch worked and there is at least one step screenshot.
function flowJudgedTasks(evidence, profile = 'full') {
  if (!flowJudgmentIds(profile).length) return [];
  return (evidence.flows || []).filter((f) => !f.setupError && (f.steps || []).some((x) => x.shot));
}

function validateJudgments(evidence, given, profile = 'full') {
  const errors = [];
  // Shared pages and pre-filled answers (judge-plan.js) count as answered.
  const judgments = completeJudgments(evidence, given, profile);
  profileOf(profile);
  const ids = judgmentIds(profile);
  const cat = loadCatalog();
  const routes = profilePages(evidence, profile).pages.filter((p) => p.viewports.desktop && !p.viewports.desktop.error).map((p) => p.route);
  if (!judgments || typeof judgments !== 'object' || !judgments.pages) {
    return ['judgments.json must have a "pages" object keyed by route.'];
  }
  for (const route of routes) {
    const pj = judgments.pages[route];
    if (!pj) { errors.push(`Missing judgments for page ${route}.`); continue; }
    for (const id of ids) {
      const j = pj[id];
      if (!j) { errors.push(`${route}: missing result for ${id} (${cat.byId.get(id).title}).`); continue; }
      if (!RESULTS.has(j.result)) errors.push(`${route}: ${id} result must be pass, fail, or n/a (got "${j.result}").`);
      if ((j.result === 'fail' || j.result === 'n/a') && !(j.evidence || '').trim()) errors.push(`${route}: ${id} is "${j.result}" but has no evidence text.`);
      if (j.severity && j.severity !== cat.byId.get(id).severity) errors.push(`${route}: ${id} severity is fixed at "${cat.byId.get(id).severity}"; remove the severity override.`);
    }
    for (const key of Object.keys(pj)) if (!ids.includes(key)) errors.push(`${route}: ${key} is not a judgment item of the "${profile}" review.`);
  }
  // An answer for a page that was not captured would still be scored, so it is rejected.
  for (const key of Object.keys((given && given.pages) || {})) if (!routes.includes(key)) errors.push(`${key} is not a page of this review; answer only the evaluated pages (${routes.join(', ')}).`);
  // Tasks the collector walked are judged once each, from their step screenshots.
  const flowIds = flowJudgmentIds(profile);
  for (const f of flowJudgedTasks(evidence, profile)) {
    const fj = (judgments.flows || {})[f.key];
    if (!fj) { errors.push(`Missing judgments for task "${f.key}" (flows["${f.key}"]).`); continue; }
    for (const id of flowIds) {
      const j = fj[id];
      if (!j) { errors.push(`task "${f.key}": missing result for ${id} (${cat.byId.get(id).title}).`); continue; }
      if (!RESULTS.has(j.result)) errors.push(`task "${f.key}": ${id} result must be pass, fail, or n/a (got "${j.result}").`);
      if ((j.result === 'fail' || j.result === 'n/a') && !(j.evidence || '').trim()) errors.push(`task "${f.key}": ${id} is "${j.result}" but has no evidence text.`);
    }
    for (const key of Object.keys(fj)) if (!flowIds.includes(key)) errors.push(`task "${f.key}": ${key} is not a task judgment item.`);
  }
  for (const key of Object.keys(judgments.flows || {})) if (!flowJudgedTasks(evidence, profile).some((f) => f.key === key)) errors.push(`flows: "${key}" is not a task in this evidence.`);
  const decisions = judgments.candidates || {};
  const keys = candidateIssues(evidence, profile).map((c) => c.key);
  for (const key of keys) {
    const d = decisions[key];
    if (!d) { errors.push(`candidates: missing decision for measured issue ${key}.`); continue; }
    if (!DECISIONS.has(d.decision)) errors.push(`candidates: ${key} decision must be confirm or dismiss (got "${d.decision}").`);
    if (d.decision === 'dismiss' && (d.reason || '').trim().length < MIN_DISMISS_REASON) errors.push(`candidates: dismissing ${key} needs a reason of at least ${MIN_DISMISS_REASON} characters that cites what the screenshots or source show.`);
  }
  for (const key of Object.keys(decisions)) if (!keys.includes(key)) errors.push(`candidates: ${key} is not a measured issue in this evidence.`);
  for (const [i, x] of (judgments.extra || []).entries()) {
    if (!cat.dimensions[x.dimension]) errors.push(`extra[${i}]: unknown dimension "${x.dimension}".`);
    if (!['major', 'minor'].includes(x.severity)) errors.push(`extra[${i}]: uncatalogued issues may only be major or minor.`);
    if (!(x.title || '').trim() || !(x.evidence || '').trim()) errors.push(`extra[${i}]: title and evidence are required.`);
    if (!routes.includes(x.route)) errors.push(`extra[${i}]: route "${x.route}" was not graded.`);
  }
  return errors;
}

function judgmentIssues(judgments, profile = 'full') {
  const cat = loadCatalog();
  const out = [];
  for (const [route, pj] of Object.entries(judgments.pages || {}).sort(([a], [b]) => a.localeCompare(b))) {
    for (const id of judgmentIds(profile)) {
      const j = pj[id];
      if (!j || j.result !== 'fail') continue;
      const c = cat.byId.get(id);
      out.push({
        id, variant: null, dimension: c.dimension, detection: 'judgment', gate: c.gate || null, severity: c.severity, title: c.title, route,
        viewports: j.viewports || [], aboveFold: j.aboveFold !== false, summary: j.evidence,
        instances: (j.instances || []).slice(0, 10), instanceCount: (j.instances || []).length, metrics: {}, screenshot: j.screenshot || null,
      });
    }
  }
  for (const [key, fj] of Object.entries(judgments.flows || {}).sort(([a], [b]) => a.localeCompare(b))) {
    for (const id of flowJudgmentIds(profile)) {
      const j = fj[id];
      if (!j || j.result !== 'fail') continue;
      const c = cat.byId.get(id);
      out.push({
        id, variant: null, dimension: c.dimension, detection: 'judgment', gate: null, severity: c.severity, title: c.title, route: `Task: ${key}`,
        viewports: ['desktop'], aboveFold: false, summary: j.evidence,
        instances: (j.instances || []).slice(0, 10), instanceCount: (j.instances || []).length, metrics: {}, screenshot: j.screenshot || null,
      });
    }
  }
  (judgments.extra || []).forEach((x, i) => {
    out.push({
      id: `X-${String(i + 1).padStart(2, '0')}`, variant: null, dimension: x.dimension, detection: 'judgment', uncatalogued: true,
      severity: x.severity, title: x.title, route: x.route, viewports: x.viewports || [], aboveFold: !!x.aboveFold, summary: x.evidence,
      instances: (x.instances || []).slice(0, 10), instanceCount: (x.instances || []).length, metrics: {}, screenshot: x.screenshot || null, extraFix: x.fix || [],
    });
  });
  return out;
}

// Same catalog id (+variant) on several pages is one root cause, so it is reported and scored once.
function mergeAcrossPages(issues) {
  const cat = loadCatalog();
  const map = new Map();
  for (const i of issues) {
    const key = i.variant ? `${i.id}:${i.variant}` : i.id;
    const keyed = i.uncatalogued ? `${key}` : key;
    let m = map.get(keyed);
    if (!m) {
      const c = cat.byId.get(i.id);
      m = {
        key: keyed, id: i.id, variant: i.variant, dimension: i.dimension, category: cat.dimToCategory[i.dimension], detection: i.detection,
        uncatalogued: !!i.uncatalogued, gate: null, severity: i.severity, title: i.title, impact: c ? c.impact : null, effort: c ? c.effort : 'M',
        routes: [], viewports: [], aboveFold: false, summaries: [], instances: [], instanceCount: 0, metrics: {}, screenshots: [],
        refs: c ? c.refs || [] : [],
        fix: c ? c.fix : i.extraFix,
        trigger: c ? c.trigger : null,
      };
      map.set(keyed, m);
    }
    m.severity = maxSeverity(m.severity, i.severity);
    if (i.gate) m.gate = i.gate;
    if (!m.routes.includes(i.route)) m.routes.push(i.route);
    m.viewports = [...new Set(m.viewports.concat(i.viewports))];
    m.aboveFold = m.aboveFold || i.aboveFold;
    m.summaries.push({ route: i.route, text: i.summary, severity: i.severity });
    m.instances.push(...i.instances.map((x) => ({ route: i.route, ...x, severity: i.severity })));
    m.instanceCount += i.instanceCount;
    if (Object.keys(i.metrics || {}).length) m.metrics[i.route] = i.metrics;
    if (i.screenshot) m.screenshots.push({ route: i.route, path: i.screenshot });
  }
  for (const m of map.values()) {
    // The pages that set the severity come first, so the evidence shows why it is major (for example the one page with
    // text below 12px), not a page that would only be minor. The sort is stable, so page order is kept otherwise.
    const first = (x) => (x.severity === m.severity ? 0 : 1);
    m.summaries = m.summaries.sort((a, b) => first(a) - first(b)).map(({ severity, ...x }) => x);
    m.instances = m.instances.sort((a, b) => first(a) - first(b)).map(({ severity, ...x }) => x);
    m.instances = m.instances.slice(0, 15);
    m.routes.sort();
    const vpOrder = ['mobile', 'tablet', 'desktop'];
    m.viewports.sort((a, b) => vpOrder.indexOf(a) - vpOrder.indexOf(b));
  }
  return [...map.values()];
}

// An item with `siteWide` in the catalog counts at a higher severity when it is found on enough of the evaluated pages:
// most of them for LAY-01 and TYP-08 (a site-wide problem), or 2 or more for J-26 (a pattern, not a one-off). Pages are counted by path, so a page
// evaluated as several users counts once.
function siteWide(issues, pages) {
  const cat = loadCatalog();
  const pathOf = (r) => r.replace(/ \([^)]*\)$/, '');
  const total = new Set(pages.filter((p) => p.viewports.desktop && !p.viewports.desktop.error).map((p) => pathOf(p.route))).size;
  return issues.map((i) => {
    const rule = (cat.byId.get(i.id) || {}).siteWide;
    if (!rule || !total) return i;
    const found = new Set(i.routes.map(pathOf)).size;
    if (found < rule.minPages || found / total < rule.minShare) return i;
    // Already at that severity (for example TYP-08 on a page with 14 sizes): still a site-wide problem, which keeps DS-01
    // from counting the same cause again.
    if (severityRank(i.severity) <= severityRank(rule.severity)) return { ...i, siteWide: { found, total } };
    return { ...i, severity: rule.severity, siteWide: { found, total },
      summaries: [{ route: 'Site-wide', text: rule.minShare > 0
        ? `Found on ${found} of ${total} pages, so it is a site-wide problem and counts as ${rule.severity}.`
        : `Found on ${found} different pages, so it is a pattern rather than a one-off and counts as ${rule.severity}.` }, ...i.summaries] };
  });
}

// Derived items (for example DS-01) summarize a pattern across other confirmed issues on the site. They are added
// on top of the issues they are derived from, and only in profiles that produce scores.
function derivedIssues(issues, profile = 'full') {
  const cat = loadCatalog();
  if (!profileOf(profile).scores) return [];
  const out = [];
  for (const d of cat.issues.filter((x) => x.detection === 'derived')) {
    // A judged item counts only when it recurs on several pages: one off-style component is not a missing system.
    const pagesOf = (i) => new Set((i.routes || []).map((r) => r.replace(/ \([^)]*\)$/, ''))).size;
    const hits = issues.filter((i) => !i.uncatalogued && d.derivedFrom.includes(i.id)
      && !(i.detection === 'judgment' && d.judgedMinPages && pagesOf(i) < d.judgedMinPages));
    if (hits.length < d.minCount) continue;
    // When 2 or more of these checks already count as major because they are site-wide, the missing design system is
    // already counted; adding DS-01 on top would count the same cause again.
    if (hits.filter((h) => h.siteWide).length >= 2) continue;
    const routes = [...new Set(hits.flatMap((h) => h.routes))].sort();
    out.push({
      key: d.id, id: d.id, variant: null, dimension: d.dimension, category: cat.dimToCategory[d.dimension], detection: 'derived',
      uncatalogued: false, gate: d.gate || null, severity: d.severity, title: d.title, impact: d.impact, effort: d.effort,
      routes, viewports: [...new Set(hits.flatMap((h) => h.viewports))], aboveFold: hits.some((h) => h.aboveFold),
      summaries: [{ route: routes[0] || '/', text: `${hits.length} consistency checks found: ${hits.map((h) => `${h.key} ${h.title.toLowerCase()}`).join('; ')}.` }],
      instances: hits.map((h) => ({ route: h.routes[0], selector: h.key, detail: h.title })), instanceCount: hits.length,
      metrics: {}, screenshots: [], refs: d.refs || [], fix: d.fix, trigger: d.trigger, derivedFrom: hits.map((h) => h.key),
    });
  }
  return out;
}

function buildGrade(evidence, judgments, opts = {}) {
  const cat = loadCatalog();
  const profile = opts.profile || 'full';
  profileOf(profile);
  const scoped = profilePages(evidence, profile);
  const { profiles } = runChecks(scoped);
  const judgmentMode = opts.autoOnly ? 'auto-only' : 'full';
  const full = judgments && !opts.autoOnly;
  const decisions = (full && judgments.candidates) || {};
  const measured = autoIssues(evidence, profile);
  const keyOf = (i) => (i.variant ? `${i.id}:${i.variant}` : i.id);
  const confirmed = measured.filter((a) => !(decisions[keyOf(a)] && decisions[keyOf(a)].decision === 'dismiss'));
  // A judgment item whose catalog `coveredBy` lists a measured item is the same root cause when that
  // measured item is confirmed on the same page; it is recorded as merged instead of counted twice.
  const merged = [];
  const judged = (full ? judgmentIssues(completeJudgments(evidence, judgments, profile), profile) : []).filter((j) => {
    const covering = ((cat.byId.get(j.id) || {}).coveredBy || []);
    const hit = confirmed.find((a) => covering.includes(a.id) && a.route === j.route);
    if (hit) merged.push({ key: j.id, route: j.route, coveredBy: keyOf(hit), evidence: j.summary });
    return !hit;
  });
  const all = measured.concat(judged);
  const mergedAll = mergeAcrossPages(all);
  const isDismissed = (i) => i.detection === 'auto' && decisions[i.key] && decisions[i.key].decision === 'dismiss';
  const dismissed = mergedAll.filter(isDismissed).sort((a, b) => a.key.localeCompare(b.key))
    .map((i) => ({ key: i.key, title: i.title, severity: i.severity, gate: i.gate, routes: i.routes, reason: decisions[i.key].reason }));
  const kept = siteWide(mergedAll.filter((i) => !isDismissed(i)), scoped.pages);
  const platform = profileOf(profile).scores ? platformIssues(opts.platformFit).map((i) => ({ ...i, category: cat.dimToCategory[i.dimension] })) : [];
  const ranked = rankIssues(kept.concat(derivedIssues(kept, profile), platform));
  const graded = scoped.pages.filter((p) => p.viewports.desktop && !p.viewports.desktop.error);
  const failedPages = scoped.pages.filter((p) => !graded.includes(p)).map((p) => ({ route: p.route, error: (p.viewports.desktop || {}).error || 'not collected' }));
  const gaps = [];
  for (const p of scoped.pages) {
    // A failed capture is stored as { error }, so it is missing evidence just like a viewport that was never collected.
    for (const vp of Object.keys(evidence.viewports || {})) {
      const v = p.viewports[vp];
      if (!v || v.error) gaps.push({ route: p.route, viewport: vp, step: 'measure', error: (v && v.error) || 'not collected' });
    }
    // Accessibility probe failures are reported in the accessibility result, not as design coverage gaps.
    for (const e of p.collectionErrors || []) if (e.step !== 'screenshot' && !/^a11y/.test(e.step)) gaps.push({ route: p.route, ...e });
  }
  for (const f of scoped.flows || []) if (f.setupError) gaps.push({ route: `Task: ${f.key}`, viewport: 'desktop', step: 'task', error: f.setupError });
  for (const n of scoped.navigation || []) {
    const where = n.role ? `Navigation map (${n.role})` : 'Navigation map';
    if (n.error) { gaps.push({ route: where, viewport: 'desktop', step: 'navigation', error: n.error }); continue; }
    // A page the crawl could not load leaves its links unknown, so the map is incomplete.
    for (const r of Object.values(n.pages || {})) if (r && r.error) gaps.push({ route: where, viewport: 'desktop', step: 'navigation', error: `${r.path}: ${r.error}` });
  }
  const score = scoreAll(ranked, { incomplete: gaps.length > 0, nothingGraded: graded.length === 0, profile });
  return {
    tool: 'design-grade',
    profile,
    catalogVersion: cat.version,
    baseUrl: evidence.baseUrl,
    collectedAt: evidence.collectedAt,
    projectRoot: evidence.projectRoot || null,
    judgmentMode,
    pages: scoped.pages.map((p) => ({ route: p.route, url: p.url, status: p.status, screenshots: p.screenshots })),
    coverage: {
      pagesGraded: graded.map((p) => p.route),
      pagesFailed: failedPages,
      gaps,
      complete: gaps.length === 0 && graded.length > 0,
      notes: scoped.pages.flatMap((p) => {
        const c = (p.viewports.desktop && p.viewports.desktop.coverage) || {};
        const cut = Object.entries(p.screenshots || {}).filter(([, s]) => s && s.fullCut)
          .map(([w, s]) => ({ route: p.route, note: `${w} full-page screenshot shows the top ${s.fullCut.shownPx}px of ${s.fullCut.pageHeightPx}px; the rest was measured but not seen by the visual review` }));
        return (c.iframes ? [{ route: p.route, note: `${c.iframes} iframe(s) not measured; review them in the screenshots` }] : []).concat(cut);
      }),
      autoChecks: cat.issues.filter((i) => i.detection === 'auto' && measuredAllowed(profile)(i.id)).length,
      judgmentChecks: judgmentMode === 'full' ? judgmentIds(profile).length : 0,
    },
    verdict: score.verdict,
    counts: score.counts,
    failingGates: score.failingGates,
    categories: score.categories,
    profiles,
    issues: ranked,
    dismissed,
    merged,
    roles: scoped.roles || [],
    tasks: (scoped.flows || []).map((f) => ({
      key: f.key, name: f.name, role: f.role || null, start: f.start, completed: !!f.completed, failedAt: f.failedAt, setupError: f.setupError || null,
      clicks: f.clicks || 0, inputs: f.inputs || 0, screens: (f.pageChanges || 0) + 1, steps: (f.steps || []).length - 1,
      failedStep: ((f.steps || []).find((x) => !x.ok) || null), back: f.back || null,
    })),
    navigation: (scoped.navigation || []).map((n) => ({ role: n.role || null, pages: Object.keys(n.pages || {}).length, truncated: !!n.truncated, error: n.error || null })),
    accessibility: buildAccessibility(scoped),
    ...(opts.platformFit ? { platformFit: opts.platformFit } : {}),
    ...(opts.runInfo ? { runInfo: opts.runInfo } : {}),
  };
}

module.exports = { flowJudgedTasks, buildGrade, validateJudgments, mergeAcrossPages, judgmentIssues, candidateIssues, derivedIssues };
