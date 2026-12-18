#!/usr/bin/env node

// Grades a /design-eval run on a Power Apps mobile app: lists the measured candidates for the judges, then turns their
// answers into per-category scores, critical gates, a verdict, ranked issues with fix steps and source hints, and an
// HTML report that it opens in the default browser.
//
// Usage (JSON on stdin, inside a quoted heredoc):
//   {"action": "task-candidates", "dir": "<runDir>"}  as soon as collect.js has written tasks.json: the task judge's list
//   {"action": "candidates", "dir": "<runDir>"}       after collect.js: the screen judge's list and judge-plan.json
//   {"action": "grade", "dir": "<runDir>"}            reads judgments.json (screens) and judgments-tasks.json (tasks)
//   {"action": "grade", "dir": "<runDir>", "open": false}
//
// `dir` must be a run folder created by collect.js (<app>/docs/design-eval/<run>). The app is read for file:line hints,
// never run. Output: JSON on stdout. Exit 0 on success; 1 on usage errors or when the
// judgments are incomplete (the error lists exactly what is missing).

const fs = require('node:fs');
const path = require('node:path');
const { isBoolean, isString, parseRequest } = require('../../../scripts/lib/design-grade/request');
const { openInDefaultBrowser } = require('../../../scripts/lib/design-grade/default-browser');
const { isMobileApp } = require('../../../scripts/lib/design-grade/app-project');
const { buildGrade, validateJudgments, candidateIssues } = require('../../../scripts/lib/design-grade/grade');
const { loadCatalog } = require('../../../scripts/lib/design-grade/catalog');
const { judgePlan } = require('../../../scripts/lib/design-grade/judge-plan');
const { locate } = require('../../../scripts/lib/design-grade/locate-source');
const { render } = require('../../../scripts/lib/design-grade/render-report');
const { validateUsage, buildRunInfo, activeDurationMs, formatDuration } = require('../../../scripts/lib/design-grade/run-info');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const REQUEST_FIELDS = { action: isString, dir: isString, open: isBoolean, usage: isObject };
const USAGE = 'Usage: node grade.js --input -   (JSON request on stdin: action "task-candidates" | "candidates" | "grade", dir, open, optional usage)';
// Task issues measured from the walkthroughs; the task judge decides them.
const isTaskKey = (key) => /^FLOW-/.test(key);
const TOP_ISSUES = 4;

// A run folder is <app>/docs/design-eval/<run> with evidence.json, inside a Power Apps mobile app.
function resolveRun(dir) {
  const runDir = path.resolve(dir);
  const project = path.resolve(runDir, '..', '..', '..');
  if (path.basename(path.dirname(runDir)) !== 'design-eval' || path.basename(path.dirname(path.dirname(runDir))) !== 'docs' ||
      !isMobileApp(project)) {
    return { error: 'dir must be a run folder created by collect.js (<app>/docs/design-eval/<run>).' };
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

// Judgment fails from the previous run, per screen, that the judge must re-check on this run.
function previousFails(runDir, routes) {
  const prevDir = previousRunDir(runDir);
  if (!prevDir) return [];
  try {
    const j = JSON.parse(fs.readFileSync(path.join(prevDir, 'judgments.json'), 'utf8'));
    return Object.entries(j.screens || {}).filter(([route]) => routes.includes(route)).flatMap(([route, items]) =>
      Object.entries(items).filter(([, a]) => a && a.result === 'fail').map(([id, a]) => ({ route, id, evidence: a.evidence })));
  } catch {
    return [];
  }
}

// The screen judge's answers (judgments.json) with the task judge's (judgments-tasks.json): its task answers and its
// decisions on the measured task issues. The task judge's own entries win for tasks.
function mergeJudgments(screens, tasks) {
  return {
    ...screens,
    candidates: { ...(screens.candidates || {}), ...(tasks.candidates || {}) },
    flows: { ...(screens.flows || {}), ...(tasks.flows || {}) },
    extra: (screens.extra || []).concat(tasks.extra || []),
  };
}

// A previous fail may only turn into a pass with evidence of what visibly changed.
// It must be answered by the judge itself, never copied from a shared page or pre-filled.
function recheckErrors(fails, judgments) {
  return fails.map((f) => {
    const a = ((judgments.screens || {})[f.route] || {})[f.id];
    if (a && a.copiedFrom) return `screens["${f.route}"]["${f.id}"] failed in the previous run; answer it on this screen yourself (it cannot be copied).`;
    if (!a || a.prefilled) return `screens["${f.route}"]["${f.id}"] failed in the previous run; answer it on this screen (it cannot be skipped).`;
    if (a.result === 'pass' && !String(a.evidence || '').trim()) return `screens["${f.route}"]["${f.id}"] failed in the previous run; a pass needs evidence describing what visibly changed (or answer fail again).`;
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
    subDimension: cat.dimensions[i.dimension].name, effort: i.effort, screens: i.routes, themes: i.viewports,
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
    const ends = ['judgments.json', 'judgments-tasks.json'].map(mtime).filter((x) => x != null);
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
  key: i.key, title: i.title, severity: i.severity, gate: i.gate, trigger: i.trigger, screens: i.routes, themes: i.viewports,
  evidence: i.summaries.map((s) => `${s.route}: ${s.text}`), where: i.instances.slice(0, 6).map((x) => `${x.route} ${x.selector} - ${x.detail}`),
}));

// The task judge's list, from the walked tasks alone (tasks.json).
function writeTaskCandidates(runDir, tasks) {
  const list = listOf(candidateIssues({ screens: [], app: {}, flows: tasks.flows || [] }).filter((i) => isTaskKey(i.key)));
  fs.writeFileSync(path.join(runDir, 'candidates-tasks.json'), JSON.stringify(list, null, 2));
  return { candidatesFile: path.join(runDir, 'candidates-tasks.json'), count: list.length, keys: list.map((c) => c.key), tasks: (tasks.flows || []).map((f) => f.key) };
}

// The screen judge's list, the judge plan, and the re-check list, from the finished evidence.
function writeCandidates(runDir, evidence) {
  const all = candidateIssues(evidence);
  // The task list may already be written (the task judge can start early); it is the same list either way.
  const taskList = path.join(runDir, 'candidates-tasks.json');
  if (!fs.existsSync(taskList)) fs.writeFileSync(taskList, JSON.stringify(listOf(all.filter((i) => isTaskKey(i.key))), null, 2));
  const list = listOf(all.filter((i) => !isTaskKey(i.key)));
  fs.writeFileSync(path.join(runDir, 'candidates.json'), JSON.stringify(list, null, 2));
  const recheck = previousFails(runDir, evidence.screens.map((s) => s.key));
  if (recheck.length) fs.writeFileSync(path.join(runDir, 'recheck.json'), JSON.stringify(recheck, null, 2));
  const plan = judgePlan(evidence);
  fs.writeFileSync(path.join(runDir, 'judge-plan.json'), JSON.stringify(plan, null, 2));
  const prefilled = Object.values(plan.prefilled).reduce((n, a) => n + Object.keys(a).length, 0);
  return { candidatesFile: path.join(runDir, 'candidates.json'), count: list.length, keys: list.map((c) => c.key), recheck: recheck.map((f) => `${f.route} ${f.id}`), sharedScreens: Object.entries(plan.shared).map(([r, x]) => `${r} = ${x.sameAs}`), prefilledAnswers: prefilled };
}

function run(args, { open = openInDefaultBrowser, now = () => new Date() } = {}) {
  const gradeStartedAt = now().toISOString();
  if (args.action === 'task-candidates') return { code: 0, out: writeTaskCandidates(args.runDir, JSON.parse(fs.readFileSync(path.join(args.runDir, 'tasks.json'), 'utf8'))) };
  const evidence = JSON.parse(fs.readFileSync(path.join(args.runDir, 'evidence.json'), 'utf8'));
  if (args.action === 'candidates') return { code: 0, out: writeCandidates(args.runDir, evidence) };
  const judgmentsFile = path.join(args.runDir, 'judgments.json');
  if (!fs.existsSync(judgmentsFile)) return { code: 1, err: `No judgments.json in ${args.runDir}. Run the design-judge agent first.\n` };
  let judgments;
  try { judgments = JSON.parse(fs.readFileSync(judgmentsFile, 'utf8')); } catch (error) { return { code: 1, err: `judgments.json is not valid JSON: ${error.message}\n` }; }
  // The task judge writes its answers separately; they are merged with the page judge's.
  const tasksFile = path.join(args.runDir, 'judgments-tasks.json');
  if (fs.existsSync(tasksFile)) {
    let t;
    try { t = JSON.parse(fs.readFileSync(tasksFile, 'utf8')); } catch (error) { return { code: 1, err: `judgments-tasks.json is not valid JSON: ${error.message}\n` }; }
    judgments = mergeJudgments(judgments, t);
  }
  const { completeJudgments } = require('../../../scripts/lib/design-grade/judge-plan');
  const errors = validateJudgments(evidence, judgments).concat(recheckErrors(previousFails(args.runDir, evidence.screens.map((s) => s.key)), completeJudgments(evidence, judgments)));
  if (errors.length) return { code: 1, err: `Judgments are incomplete or invalid:\n- ${errors.join('\n- ')}\n` };
  const grade = buildGrade(evidence, judgments);
  locate(grade, args.project);
  if (!grade.appName) {
    try {
      const name = JSON.parse(fs.readFileSync(path.join(args.project, 'app.json'), 'utf8')).expo.name;
      if (typeof name === 'string' && name.trim()) grade.appName = name.trim().slice(0, 120);
    } catch { /* the report falls back to the folder name */ }
  }
  grade.appName = grade.appName || path.basename(args.project);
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
        counts: grade.accessibility.counts,
        failing: grade.accessibility.findings.filter((f) => grade.accessibility.failOn.includes(f.impact)).map((f) => ({
          criteria: f.criteria, title: f.title, impact: f.impact, rule: f.rule, screens: f.routes, themes: f.viewports,
          where: f.instances.slice(0, 3).map((x) => `${x.route} ${x.target} - ${x.detail}`), helpUrl: f.helpUrl,
        })),
        notChecked: grade.accessibility.coverage.missing,
        manualReview: grade.accessibility.criteria.filter((c) => c.status === 'manual' || c.status === 'passed-automated-review-manually').map((c) => `${c.id} ${c.name}`),
      },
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

module.exports = { main, parseArgs, run, writeCandidates, writeTaskCandidates, mergeJudgments, topIssues, previousRun, previousFails, recheckErrors, resolveRun, TOP_ISSUES };
