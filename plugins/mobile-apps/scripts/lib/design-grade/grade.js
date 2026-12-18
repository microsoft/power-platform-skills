'use strict';

// Builds grade.json from evidence.json and the judges' answers. Pure apart from file I/O in the CLI wrapper.

const { completeJudgments } = require('./judge-plan');
const { loadCatalog, judgmentIds, flowJudgmentIds, profileOf, maxSeverity, severityRank } = require('./catalog');
const { runChecks } = require('./checks');
const { scoreAll, rankIssues } = require('./scoring');
const { buildAccessibility } = require('./accessibility');

const RESULTS = new Set(['pass', 'fail', 'n/a']);
const DECISIONS = new Set(['confirm', 'dismiss']);
const MIN_DISMISS_REASON = 20;

const loaded = (s) => !!(s.themes && s.themes.light && !s.themes.light.error);
const pathOf = (key) => key.replace(/ \([^)]*\)$/, '');

function autoIssues(evidence) {
  return runChecks(evidence).issues;
}

function candidateIssues(evidence) {
  return mergeAcrossScreens(autoIssues(evidence)).sort((a, b) => a.key.localeCompare(b.key));
}

// Tasks that ran far enough to judge: the user switch worked and there is at least one step screenshot.
function flowJudgedTasks(evidence) {
  return (evidence.flows || []).filter((f) => !f.setupError && (f.steps || []).some((x) => x.shot));
}

function validateJudgments(evidence, given, profile = 'full') {
  const errors = [];
  const judgments = completeJudgments(evidence, given, profile);
  const ids = judgmentIds(profile);
  const cat = loadCatalog();
  const keys = (evidence.screens || []).filter(loaded).map((s) => s.key);
  if (!judgments || typeof judgments !== 'object' || !judgments.screens) return ['judgments.json must have a "screens" object keyed by screen.'];
  for (const key of keys) {
    const sj = judgments.screens[key];
    if (!sj) { errors.push(`Missing judgments for screen ${key}.`); continue; }
    for (const id of ids) {
      const j = sj[id];
      if (!j) { errors.push(`${key}: missing result for ${id} (${cat.byId.get(id).title}).`); continue; }
      if (!RESULTS.has(j.result)) errors.push(`${key}: ${id} result must be pass, fail, or n/a (got "${j.result}").`);
      if ((j.result === 'fail' || j.result === 'n/a') && !String(j.evidence || '').trim()) errors.push(`${key}: ${id} is "${j.result}" but has no evidence text.`);
      if (j.severity && j.severity !== cat.byId.get(id).severity) errors.push(`${key}: ${id} severity is fixed at "${cat.byId.get(id).severity}"; remove the severity override.`);
    }
    for (const k of Object.keys(sj)) if (!ids.includes(k)) errors.push(`${key}: ${k} is not a screen judgment item.`);
  }
  for (const k of Object.keys(judgments.screens)) if (!keys.includes(k)) errors.push(`screens: "${k}" is not a graded screen in this evidence.`);
  const flowIds = flowJudgmentIds(profile);
  const walked = flowJudgedTasks(evidence);
  for (const f of walked) {
    const fj = (judgments.flows || {})[f.key];
    if (!fj) { errors.push(`Missing judgments for task "${f.key}" (flows["${f.key}"]).`); continue; }
    for (const id of flowIds) {
      const j = fj[id];
      if (!j) { errors.push(`task "${f.key}": missing result for ${id} (${cat.byId.get(id).title}).`); continue; }
      if (!RESULTS.has(j.result)) errors.push(`task "${f.key}": ${id} result must be pass, fail, or n/a (got "${j.result}").`);
      if ((j.result === 'fail' || j.result === 'n/a') && !String(j.evidence || '').trim()) errors.push(`task "${f.key}": ${id} is "${j.result}" but has no evidence text.`);
    }
    for (const k of Object.keys(fj)) if (!flowIds.includes(k)) errors.push(`task "${f.key}": ${k} is not a task judgment item.`);
  }
  for (const k of Object.keys(judgments.flows || {})) if (!walked.some((f) => f.key === k)) errors.push(`flows: "${k}" is not a walked task in this evidence.`);
  const decisions = judgments.candidates || {};
  const cand = candidateIssues(evidence).map((c) => c.key);
  for (const k of cand) {
    const d = decisions[k];
    if (!d) { errors.push(`candidates: missing decision for measured issue ${k}.`); continue; }
    if (!DECISIONS.has(d.decision)) errors.push(`candidates: ${k} decision must be confirm or dismiss (got "${d.decision}").`);
    if (d.decision === 'dismiss' && String(d.reason || '').trim().length < MIN_DISMISS_REASON) errors.push(`candidates: dismissing ${k} needs a reason of at least ${MIN_DISMISS_REASON} characters that cites what the screenshots or source show.`);
  }
  for (const k of Object.keys(decisions)) if (!cand.includes(k)) errors.push(`candidates: ${k} is not a measured issue in this evidence.`);
  for (const [i, x] of (judgments.extra || []).entries()) {
    if (!cat.dimensions[x.dimension]) errors.push(`extra[${i}]: unknown dimension "${x.dimension}".`);
    if (!['major', 'minor'].includes(x.severity)) errors.push(`extra[${i}]: uncatalogued issues may only be major or minor.`);
    if (!String(x.title || '').trim() || !String(x.evidence || '').trim()) errors.push(`extra[${i}]: title and evidence are required.`);
    if (!keys.includes(x.screen) && !String(x.screen || '').startsWith('Task: ')) errors.push(`extra[${i}]: screen "${x.screen}" was not graded.`);
  }
  return errors;
}

function judgmentIssues(judgments, profile = 'full') {
  const cat = loadCatalog();
  const out = [];
  const issue = (id, route, j, extra = {}) => {
    const c = cat.byId.get(id);
    return {
      id, variant: null, dimension: c.dimension, detection: 'judgment', gate: c.gate || null, severity: c.severity, title: c.title, route,
      viewports: j.viewports || ['light'], aboveFold: j.aboveFold !== false, summary: j.evidence,
      instances: (j.instances || []).slice(0, 10), instanceCount: (j.instances || []).length, metrics: {}, screenshot: j.screenshot || null, ...extra,
    };
  };
  for (const [key, sj] of Object.entries(judgments.screens || {}).sort(([a], [b]) => a.localeCompare(b))) {
    for (const id of judgmentIds(profile)) if (sj[id] && sj[id].result === 'fail') out.push(issue(id, key, sj[id]));
  }
  for (const [key, fj] of Object.entries(judgments.flows || {}).sort(([a], [b]) => a.localeCompare(b))) {
    for (const id of flowJudgmentIds(profile)) if (fj[id] && fj[id].result === 'fail') out.push(issue(id, `Task: ${key}`, fj[id], { gate: null, aboveFold: false }));
  }
  (judgments.extra || []).forEach((x, i) => {
    out.push({
      id: `X-${String(i + 1).padStart(2, '0')}`, variant: null, dimension: x.dimension, detection: 'judgment', uncatalogued: true,
      severity: x.severity, title: x.title, route: x.screen, viewports: x.viewports || ['light'], aboveFold: !!x.aboveFold, summary: x.evidence,
      instances: (x.instances || []).slice(0, 10), instanceCount: (x.instances || []).length, metrics: {}, screenshot: x.screenshot || null, extraFix: x.fix || [],
    });
  });
  return out;
}

// The same catalog item on several screens is one root cause, so it is reported and scored once.
function mergeAcrossScreens(issues) {
  const cat = loadCatalog();
  const map = new Map();
  for (const i of issues) {
    const key = i.variant ? `${i.id}:${i.variant}` : i.id;
    let m = map.get(key);
    if (!m) {
      const c = cat.byId.get(i.id);
      m = {
        key, id: i.id, variant: i.variant, dimension: i.dimension, category: cat.dimToCategory[i.dimension], detection: i.detection,
        uncatalogued: !!i.uncatalogued, gate: null, severity: i.severity, title: i.title, impact: c ? c.impact : null, effort: c ? c.effort : 'M',
        routes: [], viewports: [], aboveFold: false, summaries: [], instances: [], instanceCount: 0, metrics: {}, screenshots: [],
        refs: c ? c.refs || [] : [], fix: c ? c.fix : i.extraFix, trigger: c ? c.trigger : null,
      };
      map.set(key, m);
    }
    m.severity = maxSeverity(m.severity, i.severity);
    if (i.gate) m.gate = i.gate;
    if (!m.routes.includes(i.route)) m.routes.push(i.route);
    m.viewports = [...new Set(m.viewports.concat(i.viewports))];
    m.aboveFold = m.aboveFold || i.aboveFold;
    m.summaries.push({ route: i.route, text: i.summary });
    m.instances.push(...i.instances.map((x) => ({ route: i.route, ...x })));
    m.instanceCount += i.instanceCount;
    if (Object.keys(i.metrics || {}).length) m.metrics[i.route] = i.metrics;
    if (i.screenshot) m.screenshots.push({ route: i.route, path: i.screenshot });
  }
  const order = ['light', 'dark', 'narrow', 'source'];
  for (const m of map.values()) {
    m.instances = m.instances.slice(0, 15);
    m.routes.sort();
    m.viewports.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  }
  return [...map.values()];
}

// A measured item with `siteWide` counts at a higher severity when it is found on most screens: then it is an app-wide
// problem, not a local one. A screen evaluated as several users counts once.
function appWide(issues, screens) {
  const cat = loadCatalog();
  const total = new Set(screens.filter(loaded).map((s) => pathOf(s.key))).size;
  return issues.map((i) => {
    const rule = (cat.byId.get(i.id) || {}).siteWide;
    if (!rule || !total) return i;
    const found = new Set(i.routes.map(pathOf)).size;
    if (found < rule.minPages || found / total < rule.minShare || severityRank(i.severity) <= severityRank(rule.severity)) return i;
    return { ...i, severity: rule.severity, siteWide: { found, total },
      summaries: [{ route: 'App-wide', text: `Found on ${found} of ${total} screens, so it is an app-wide problem and counts as ${rule.severity}.` }, ...i.summaries] };
  });
}

function derivedIssues(issues) {
  const cat = loadCatalog();
  const out = [];
  for (const d of cat.issues.filter((x) => x.detection === 'derived')) {
    const screensOf = (i) => new Set((i.routes || []).map(pathOf)).size;
    const hits = issues.filter((i) => !i.uncatalogued && d.derivedFrom.includes(i.id) && !(i.detection === 'judgment' && d.judgedMinPages && screensOf(i) < d.judgedMinPages));
    if (hits.length < d.minCount) continue;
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

function coverageGaps(evidence) {
  const gaps = [];
  for (const s of evidence.screens || []) {
    for (const theme of Object.keys(evidence.viewports || {})) if (!s.themes[theme] || s.themes[theme].error) gaps.push({ route: s.key, viewport: theme, step: 'measure', error: (s.themes[theme] || {}).error || 'not collected' });
    for (const e of s.collectionErrors || []) if (e.step !== 'screenshot' && !/^a11y/.test(e.step)) gaps.push({ route: s.key, ...e });
  }
  for (const u of (evidence.app || {}).unresolved || []) gaps.push({ route: u.pattern, viewport: 'light', step: 'reach', error: `not evaluated: ${u.reason}` });
  for (const f of evidence.flows || []) if (f.setupError) gaps.push({ route: `Task: ${f.key}`, viewport: 'light', step: 'task', error: f.setupError });
  return gaps;
}

function buildGrade(evidence, judgments, opts = {}) {
  const cat = loadCatalog();
  const profile = opts.profile || 'full';
  profileOf(profile);
  const { profiles } = runChecks(evidence);
  const full = judgments && !opts.autoOnly;
  const decisions = (full && judgments.candidates) || {};
  const measured = autoIssues(evidence);
  const keyOf = (i) => (i.variant ? `${i.id}:${i.variant}` : i.id);
  const confirmed = measured.filter((a) => !(decisions[keyOf(a)] && decisions[keyOf(a)].decision === 'dismiss'));
  // A judgment item whose `coveredBy` lists a measured item confirmed on the same screen is the same root cause.
  const merged = [];
  const judged = (full ? judgmentIssues(completeJudgments(evidence, judgments, profile), profile) : []).filter((j) => {
    const hit = confirmed.find((a) => ((cat.byId.get(j.id) || {}).coveredBy || []).includes(a.id) && a.route === j.route);
    if (hit) merged.push({ key: j.id, route: j.route, coveredBy: keyOf(hit), evidence: j.summary });
    return !hit;
  });
  const all = mergeAcrossScreens(measured.concat(judged));
  const isDismissed = (i) => i.detection === 'auto' && decisions[i.key] && decisions[i.key].decision === 'dismiss';
  const dismissed = all.filter(isDismissed).sort((a, b) => a.key.localeCompare(b.key))
    .map((i) => ({ key: i.key, title: i.title, severity: i.severity, gate: i.gate, routes: i.routes, reason: decisions[i.key].reason }));
  const kept = appWide(all.filter((i) => !isDismissed(i)), evidence.screens || []);
  const ranked = rankIssues(kept.concat(derivedIssues(kept)));
  const graded = (evidence.screens || []).filter(loaded);
  const gaps = coverageGaps(evidence);
  const score = scoreAll(ranked, { incomplete: gaps.length > 0, nothingGraded: graded.length === 0, profile });
  return {
    tool: 'design-grade', platform: 'mobile', profile, catalogVersion: cat.version, baseUrl: evidence.baseUrl, collectedAt: evidence.collectedAt,
    appName: (evidence.app || {}).name || null,
    judgmentMode: opts.autoOnly ? 'auto-only' : 'full',
    screens: (evidence.screens || []).map((s) => ({ key: s.key, path: s.path, pattern: s.pattern, name: s.name, role: s.role, file: s.file, screenshots: s.screenshots, loaded: loaded(s) })),
    coverage: {
      screensGraded: graded.map((s) => s.key),
      screensFailed: (evidence.screens || []).filter((s) => !loaded(s)).map((s) => ({ route: s.key, error: (s.themes.light || {}).error || 'not collected' })),
      notReached: (evidence.app || {}).unresolved || [],
      gaps, complete: gaps.length === 0 && graded.length > 0,
      autoChecks: cat.issues.filter((i) => i.detection === 'auto').length,
      judgmentChecks: full ? judgmentIds(profile).length : 0,
    },
    verdict: score.verdict, counts: score.counts, failingGates: score.failingGates, categories: score.categories,
    profiles, issues: ranked, dismissed, merged,
    roles: evidence.roles || [],
    tasks: (evidence.flows || []).map((f) => ({
      key: f.key, name: f.name, role: f.role || null, start: f.start, completed: !!f.completed, failedAt: f.failedAt, setupError: f.setupError || null,
      taps: f.clicks || 0, inputs: f.inputs || 0, screens: (f.pageChanges || 0) + 1, steps: (f.steps || []).map((x) => ({ n: x.n, label: x.label, ok: x.ok, error: x.error || null, shot: x.shot || null })),
      back: f.back || null,
    })),
    accessibility: buildAccessibility(evidence),
    ...(opts.runInfo ? { runInfo: opts.runInfo } : {}),
  };
}

module.exports = { buildGrade, validateJudgments, mergeAcrossScreens, judgmentIssues, candidateIssues, derivedIssues, flowJudgedTasks, coverageGaps, loaded };
