#!/usr/bin/env node

// Grades a /design-eval run: lists the measured candidates for the judge, then turns the judge's answers
// into per-category scores, critical gates, a verdict, ranked issues with fix steps and source hints,
// and an HTML report that it opens in the default browser.
//
// Usage (JSON on stdin, inside a quoted heredoc):
//   {"action": "task-candidates", "dir": "<runDir>"}  as soon as collect.js has written tasks.json: the task judge's list
//   {"action": "candidates", "dir": "<runDir>"}       after collect.js: the page judge's list and judge-plan.json
//   {"action": "grade", "dir": "<runDir>"}            reads judgments.json (pages) and judgments-tasks.json (tasks)
//   {"action": "grade", "dir": "<runDir>", "open": false}
//
// `dir` must be a run folder created by collect.js (<project>/docs/design-eval/<run>). The project is read
// for file:line hints, never run. Output: JSON on stdout. Exit 0 on success; 1 on usage errors or when the
// judgments are incomplete (the error lists exactly what is missing).

const fs = require('node:fs');
const path = require('node:path');
const { isBoolean, isString, parseRequest } = require('../../../scripts/lib/review-navigation');
const { openInDefaultBrowser } = require('../../../scripts/lib/default-browser');
const { buildGrade, validateJudgments, candidateIssues } = require('../../../scripts/lib/design-grade/grade');
const { loadCatalog } = require('../../../scripts/lib/design-grade/catalog');
const { judgePlan, pageBatches, taskBatches } = require('../../../scripts/lib/design-grade/judge-plan');
const { locate } = require('../../../scripts/lib/design-grade/locate-source');
const { render } = require('../../../scripts/lib/design-grade/render-report');
const { validateUsage, buildRunInfo, activeDurationMs, formatDuration } = require('../../../scripts/lib/design-grade/run-info');
const { analyzePlatformFit } = require('../../../scripts/lib/design-grade/platform-fit');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const REQUEST_FIELDS = { action: isString, dir: isString, open: isBoolean, usage: isObject };
const USAGE = 'Usage: node grade.js --input -   (JSON request on stdin: action "task-candidates" | "candidates" | "grade", dir, open, optional usage)';
// Task issues measured from the walkthroughs; the task judge decides them.
const isTaskKey = (key) => /^FLOW-/.test(key);
const TOP_ISSUES = 4;

// A run folder is <project>/docs/design-eval/<run> with evidence.json, inside a Power Pages code site.
function resolveRun(dir) {
  const runDir = path.resolve(dir);
  const project = path.resolve(runDir, '..', '..', '..');
  if (path.basename(path.dirname(runDir)) !== 'design-eval' || path.basename(path.dirname(path.dirname(runDir))) !== 'docs' ||
      !fs.existsSync(path.join(project, 'powerpages.config.json'))) {
    return { error: 'dir must be a run folder created by collect.js (<project>/docs/design-eval/<run>).' };
  }
  return { runDir, project };
}

function parseArgs(argv, { readStdin = () => fs.readFileSync(0, 'utf8') } = {}) {
  if (!(argv[0] === '--input' && argv[1] === '-')) return { error: USAGE };
  const { request, error } = parseRequest(readStdin(), REQUEST_FIELDS);
  if (error) return { error };
  if (!['task-candidates', 'candidates', 'grade'].includes(request.action) || !request.dir) return { error: USAGE };
  const run = resolveRun(request.dir);
  if (run.error) return run;
  const needs = request.action === 'task-candidates' ? 'tasks.json' : 'evidence.json';
  if (!fs.existsSync(path.join(run.runDir, needs))) return { error: `No ${needs} in dir. Run collect.js first${needs === 'tasks.json' ? ' (it writes tasks.json once the tasks are walked)' : ''}.` };
  const usage = validateUsage(request.usage);
  if (usage.error) return { error: usage.error };
  return { action: request.action, open: request.open !== false, usage: usage.usage, ...run };
}

// The issues shown in chat: gates first, then other major issues, in the grade's rank order.
function topIssues(grade, max = TOP_ISSUES) {
  return grade.issues.filter((i) => i.severity === 'major').slice(0, max);
}

function previousRunDir(runDir) {
  const root = path.dirname(runDir);
  const runs = fs.readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name < path.basename(runDir) && fs.existsSync(path.join(root, e.name, 'grade.json')))
    .map((e) => e.name).sort();
  return runs.length ? path.join(root, runs[runs.length - 1]) : null;
}

// Judgment fails from the previous run, per route, that the judge must re-check on this run.
function previousFails(runDir, routes) {
  const prevDir = previousRunDir(runDir);
  if (!prevDir) return [];
  try {
    const merged = path.join(prevDir, 'judgments-all.json');
    const j = JSON.parse(fs.readFileSync(fs.existsSync(merged) ? merged : path.join(prevDir, 'judgments.json'), 'utf8'));
    return Object.entries(j.pages || {}).filter(([route]) => routes.includes(route)).flatMap(([route, items]) =>
      Object.entries(items).filter(([, a]) => a && a.result === 'fail').map(([id, a]) => ({ route, id, evidence: a.evidence })));
  } catch {
    return [];
  }
}

// The judges' answers in one set: the page judges' pages, the task judges' tasks, and everyone's decisions on the
// measured problems and extra findings. A later file's entries win (task files come after page files).
function mergeAll(list) {
  const out = { candidates: {}, pages: {}, flows: {}, extra: [] };
  for (const j of list) {
    for (const [k, v] of Object.entries(j)) if (!(k in out)) out[k] = v;
    Object.assign(out.candidates, j.candidates || {});
    for (const [route, a] of Object.entries(j.pages || {})) out.pages[route] = { ...(out.pages[route] || {}), ...a };
    Object.assign(out.flows, j.flows || {});
    out.extra = out.extra.concat(j.extra || []);
  }
  return out;
}
const mergeJudgments = (pages, tasks) => mergeAll([pages, tasks]);

// Every judge's file in the run folder: judgments.json and judgments-pages-<n>.json (pages), then
// judgments-tasks.json and judgments-tasks-<n>.json (tasks).
const JUDGMENT_FILE = /^judgments(-pages-\d+|-tasks(-\d+)?)?\.json$/;
function judgmentFiles(runDir) {
  const order = (f) => (/-tasks/.test(f) ? 1 : 0);
  return fs.readdirSync(runDir).filter((f) => JUDGMENT_FILE.test(f)).sort((a, b) => order(a) - order(b) || a.localeCompare(b, 'en', { numeric: true }));
}

// Names the judge's file that answers each problem, from the batches in judge-plan.json and task-plan.json.
function withOwner(errors, runDir) {
  const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(runDir, f), 'utf8')).batches || []; } catch { return []; } };
  const batches = read('judge-plan.json').concat(read('task-plan.json'));
  if (batches.length <= 2 && !batches.some((b) => b.batch)) return errors;
  const owner = (e) => {
    for (const b of batches) {
      if ((b.routes || []).some((r) => e.startsWith(`${r}:`) || e === `Missing judgments for page ${r}.`)) return b.file;
      if ((b.tasks || []).some((k) => e.includes(`task "${k}"`))) return b.file;
      if ((b.candidates || []).some((k) => new RegExp(`(^|\\s)${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|\\.|$)`).test(e.replace(/^candidates: /, ' ')))) return b.file;
    }
    return null;
  };
  return errors.map((e) => { const f = owner(e); return f ? `${e} [${f}]` : e; });
}

// A previous fail may only turn into a pass with evidence of what visibly changed.
// It must be answered by the judge itself, never copied from a shared page or pre-filled.
function recheckErrors(fails, judgments) {
  return fails.map((f) => {
    const a = ((judgments.pages || {})[f.route] || {})[f.id];
    if (!a) return `pages["${f.route}"]["${f.id}"] failed in the previous run; answer it on this page (it cannot be skipped).`;
    if (a.result === 'pass' && !String(a.evidence || '').trim()) return `pages["${f.route}"]["${f.id}"] failed in the previous run; a pass needs evidence describing what visibly changed (or answer fail again).`;
    return null;
  }).filter(Boolean);
}

function previousRun(runDir) {
  const prevDir = previousRunDir(runDir);
  if (!prevDir) return null;
  try {
    const prev = JSON.parse(fs.readFileSync(path.join(prevDir, 'grade.json'), 'utf8'));
    return { run: path.basename(prevDir), verdict: prev.verdict.verdict, categories: prev.categories.map((c) => ({ name: c.name, score: c.score })), counts: prev.counts, keys: [...new Set(prev.issues.map((i) => i.key).concat((prev.merged || []).map((m) => m.key)))] };
  } catch {
    return null;
  }
}

function brief(i, cat) {
  return {
    rank: i.rank, key: i.key, title: i.title, severity: i.severity, impact: i.impact || null,
    subDimension: cat.dimensions[i.dimension].name, effort: i.effort, pages: i.routes, viewports: i.viewports,
    evidence: i.summaries.map((s) => `${s.route}: ${s.text}`),
    where: i.instances.slice(0, 3).map((x) => `${x.route} ${x.selector} - ${x.detail}`),
    fix: i.fix, source: (i.sourceHints || []).slice(0, 3).map((h) => `${h.file}:${h.line} ${h.match}`),
  };
}

// Judge time: as reported by the host, otherwise from when the candidate list was written to when the answers were saved.
function judgeTiming(runDir, usage) {
  if (usage && usage.durationMs != null) return { durationMs: usage.durationMs, source: 'host' };
  try {
    const mtime = (f) => (fs.existsSync(path.join(runDir, f)) ? fs.statSync(path.join(runDir, f)).mtime.getTime() : null);
    const starts = ['candidates-tasks.json', 'candidates.json'].map(mtime).filter((x) => x != null);
    const ends = judgmentFiles(runDir).filter((f) => f !== 'judgments-all.json').map(mtime).filter((x) => x != null);
    const startedAt = new Date(Math.min(...starts)).toISOString();
    const finishedAt = new Date(Math.max(...ends)).toISOString();
    return Date.parse(finishedAt) >= Date.parse(startedAt) ? { startedAt, finishedAt, source: 'files' } : null;
  } catch {
    return null;
  }
}

// The judges' inputs. collect.js writes them itself as soon as their data is ready, so a run needs no separate step;
// the task-candidates and candidates actions write the same files.
const listOf = (issues) => issues.map((i) => ({
  key: i.key, title: i.title, severity: i.severity, gate: i.gate, trigger: i.trigger, routes: i.routes, viewports: i.viewports,
  evidence: i.summaries.map((s) => `${s.route}: ${s.text}`), where: i.instances.slice(0, 6).map((x) => `${x.route} ${x.selector} - ${x.detail}`),
}));

// The task judge's list, from the walked tasks alone (tasks.json).
function writeTaskCandidates(runDir, tasks) {
  const list = listOf(candidateIssues({ pages: [], navigation: [], flows: tasks.flows || [] }).filter((i) => isTaskKey(i.key)));
  fs.writeFileSync(path.join(runDir, 'candidates-tasks.json'), JSON.stringify(list, null, 2));
  const batches = taskBatches(tasks.flows || [], list);
  fs.writeFileSync(path.join(runDir, 'task-plan.json'), JSON.stringify({ batches }, null, 2));
  return { candidatesFile: path.join(runDir, 'candidates-tasks.json'), count: list.length, keys: list.map((c) => c.key), tasks: (tasks.flows || []).map((f) => f.key), taskJudges: batches.map((b) => ({ batch: b.batch, file: b.file, tasks: b.tasks })) };
}

// The page judge's list, the judge plan, and the re-check list, from the finished evidence.
function writeCandidates(runDir, evidence) {
  const all = candidateIssues(evidence);
  // The task list may already be written (the task judge can start early); it is the same list either way.
  const taskList = path.join(runDir, 'candidates-tasks.json');
  if (!fs.existsSync(taskList)) fs.writeFileSync(taskList, JSON.stringify(listOf(all.filter((i) => isTaskKey(i.key))), null, 2));
  if (!fs.existsSync(path.join(runDir, 'task-plan.json'))) {
    fs.writeFileSync(path.join(runDir, 'task-plan.json'), JSON.stringify({ batches: taskBatches(evidence.flows || [], JSON.parse(fs.readFileSync(taskList, 'utf8'))) }, null, 2));
  }
  const list = listOf(all.filter((i) => !isTaskKey(i.key)));
  fs.writeFileSync(path.join(runDir, 'candidates.json'), JSON.stringify(list, null, 2));
  const recheck = previousFails(runDir, evidence.pages.map((p) => p.route));
  if (recheck.length) fs.writeFileSync(path.join(runDir, 'recheck.json'), JSON.stringify(recheck, null, 2));
  const plan = judgePlan(evidence);
  plan.batches = pageBatches(evidence, plan, list);
  fs.writeFileSync(path.join(runDir, 'judge-plan.json'), JSON.stringify(plan, null, 2));
  const prefilled = Object.values(plan.prefilled).reduce((n, a) => n + Object.keys(a).length, 0);
  return { candidatesFile: path.join(runDir, 'candidates.json'), count: list.length, keys: list.map((c) => c.key), recheck: recheck.map((f) => `${f.route} ${f.id}`), sharedPages: Object.entries(plan.shared).map(([r, x]) => `${r} = ${x.sameAs}`), prefilledAnswers: prefilled, pageJudges: plan.batches.map((b) => ({ batch: b.batch, file: b.file, routes: b.routes })) };
}

function run(args, { open = openInDefaultBrowser, now = () => new Date() } = {}) {
  const gradeStartedAt = now().toISOString();
  if (args.action === 'task-candidates') return { code: 0, out: writeTaskCandidates(args.runDir, JSON.parse(fs.readFileSync(path.join(args.runDir, 'tasks.json'), 'utf8'))) };
  const evidence = JSON.parse(fs.readFileSync(path.join(args.runDir, 'evidence.json'), 'utf8'));
  if (args.action === 'candidates') return { code: 0, out: writeCandidates(args.runDir, evidence) };
  const files = judgmentFiles(args.runDir).filter((f) => f !== 'judgments-all.json');
  if (!files.some((f) => !/-tasks/.test(f))) return { code: 1, err: `No page judgments in ${args.runDir}. Run the design-judge agents first (judge-plan.json lists one file per page judge).\n` };
  const answers = [];
  for (const f of files) {
    try { answers.push(JSON.parse(fs.readFileSync(path.join(args.runDir, f), 'utf8'))); } catch (error) { return { code: 1, err: `${f} is not valid JSON: ${error.message}\n` }; }
  }
  // The judges write their answers separately (pages and tasks, in batches); they are merged into one set.
  const judgments = answers.length === 1 ? answers[0] : mergeAll(answers);
  const errors = withOwner(validateJudgments(evidence, judgments).concat(recheckErrors(previousFails(args.runDir, evidence.pages.map((p) => p.route)), judgments)), args.runDir);
  if (errors.length) return { code: 1, err: `Judgments are incomplete or invalid:\n- ${errors.join('\n- ')}\n` };
  if (files.length > 1) fs.writeFileSync(path.join(args.runDir, 'judgments-all.json'), JSON.stringify(judgments, null, 2));
  const grade = buildGrade(evidence, judgments, { platformFit: analyzePlatformFit(args.project) });
  locate(grade, args.project);
  try {
    const siteName = JSON.parse(fs.readFileSync(path.join(args.project, 'powerpages.config.json'), 'utf8')).siteName;
    if (typeof siteName === 'string' && siteName.trim()) grade.siteName = siteName.trim().slice(0, 120);
  } catch { /* the report falls back to the site URL */ }
  grade.runInfo = buildRunInfo({ collect: (evidence.timing || {}).collect, judge: judgeTiming(args.runDir, args.usage), grade: { startedAt: gradeStartedAt, finishedAt: now().toISOString() }, usage: args.usage });
  fs.writeFileSync(path.join(args.runDir, 'grade.json'), JSON.stringify(grade, null, 2));
  const report = path.join(args.runDir, 'report.html');
  fs.writeFileSync(report, render(grade));
  let opened = false;
  if (args.open) {
    try { open(report); opened = true; } catch { /* the path is printed for the user to open */ }
  }
  const cat = loadCatalog();
  const top = topIssues(grade);
  return {
    code: 0,
    out: {
      verdict: grade.verdict.verdict, meaning: grade.verdict.meaning,
      categories: grade.categories.map((c) => ({ name: c.name, score: c.score, major: c.counts.major, minor: c.counts.minor })),
      counts: grade.counts,
      topIssues: top.map((i) => brief(i, cat)),
      moreMajor: grade.issues.filter((i) => i.severity === 'major').length - top.length,
      dismissed: grade.dismissed.map((d) => `${d.key}: ${d.reason}`),
      countedOnce: (grade.merged || []).map((m) => `${m.key} on ${m.route} is the same problem as ${m.coveredBy}`),
      coverageGaps: grade.coverage.gaps.map((g) => `${g.route} ${g.viewport} ${g.step}: ${g.error}`),
      previous: previousRun(args.runDir),
      ...(() => {
        const prev = previousRun(args.runDir);
        if (!prev) return {};
        // Merged findings still exist (they were counted under a measured issue), so they are neither resolved nor new.
        const now = [...new Set(grade.issues.map((i) => i.key).concat((grade.merged || []).map((m) => m.key)))];
        return { resolvedSinceLast: prev.keys.filter((k) => !now.includes(k)), newSinceLast: now.filter((k) => !prev.keys.includes(k)) };
      })(),
      accessibility: {
        standard: grade.accessibility.standard,
        result: grade.accessibility.result,
        summary: grade.accessibility.summary,
        groups: grade.accessibility.groups,
        axeVersion: grade.accessibility.engine.axeVersion,
        matchesAuditAccessibility: grade.accessibility.engine.matchesAudit,
        failing: grade.accessibility.findings.filter((f) => f.blocking).map((f) => ({
          criteria: f.criteria, title: f.title, impact: f.impact, rule: f.rule, pages: f.routes, viewports: f.viewports,
          where: f.instances.slice(0, 3).map((x) => `${x.route} ${x.target} - ${x.detail}`), helpUrl: f.helpUrl,
        })),
        notChecked: grade.accessibility.coverage.missing,
        verify: grade.accessibility.findings.filter((f) => f.group === 'verify').map((f) => `${f.criteria.join(', ') || 'WCAG'} ${f.title} (${f.rule})`),
        manualReview: grade.accessibility.criteria.filter((c) => c.status !== 'failed').map((c) => `${c.id} ${c.name}`),
      },
      platformFit: { result: grade.platformFit.result, summary: grade.platformFit.summary, notes: grade.platformFit.notes },
      runInfo: {
        // Working time only; null when the judge's time is known only from file times, which can include waiting.
        reviewTime: activeDurationMs(grade.runInfo) == null ? null : formatDuration(activeDurationMs(grade.runInfo)),
        judgeUsage: grade.runInfo.usage.judge || null,
      },
      report, opened,
    },
  };
}

function main(argv = process.argv.slice(2), {
  write = (s) => process.stdout.write(s),
  writeError = (s) => process.stderr.write(s),
  readStdin,
  open,
} = {}) {
  const args = parseArgs(argv, { readStdin });
  if (args.error) {
    writeError(`${args.error}\n`);
    return 1;
  }
  try {
    const result = run(args, { open });
    if (result.err) writeError(result.err);
    if (result.out) write(`${JSON.stringify(result.out, null, 1)}\n`);
    return result.code;
  } catch (error) {
    writeError(`Design evaluation grading failed: ${error.message}\n`);
    return 1;
  }
}

if (require.main === module) {
  process.exit(main());
}

module.exports = { main, parseArgs, run, writeCandidates, writeTaskCandidates, mergeJudgments, mergeAll, judgmentFiles, withOwner, topIssues, previousRun, previousFails, recheckErrors, resolveRun, TOP_ISSUES };
