'use strict';

// Runs the /audit-accessibility engine (scripts/lib/a11y) on a page that design-eval has already loaded and switched
// to the right user, so both skills apply the same axe-core rules, the same extended checks, and the same WCAG 2.2
// A/AA conformance rules. design-eval cannot call a11y-audit.js itself: that script loads each URL fresh, which
// would lose the preview user that design-eval switches to after every page load.
//
// Differences from a11y-audit.js, all deliberate:
// - axe runs once per page and width, and its raw violations are also kept for the design checklist's ACC items
//   (they need contrast ratios, which the engine's normalized findings drop).
// - The motion check runs before design-eval freezes animations for its measurements (runEarlyChecks).
// - No write guard: design-eval runs against the user's local dev server, where its tasks already submit forms.

const { AXE_KEY, axeTags, normalizeAxeResults, wrapAxeSource } = require('../a11y/axe-runner');
const { ensureHelpers } = require('../a11y/page-helpers');
const { runMotionCheck } = require('../a11y/checks/motion');
const { runZoomCheck } = require('../a11y/checks/zoom');
const { runTextSpacingCheck } = require('../a11y/checks/text-spacing');
const { runForcedColorsCheck } = require('../a11y/checks/forced-colors');
const { runReflowCheck } = require('../a11y/checks/reflow');
const { runKeyboardCheck } = require('../a11y/checks/keyboard');

// The checks a11y-audit.js runs by default, in its order. Titles are compared across pages when grading.
const CHECKS = Object.freeze(['axe', 'motion', 'zoom', 'text-spacing', 'forced-colors', 'reflow', 'keyboard', 'titles']);

// axe-core 4.13.0 (MPL-2.0): the version /audit-accessibility pins in lib/a11y/runtime/package.json, downloaded when
// that install is not present so the user is never asked to install anything. The integrity value is the hash cdnjs
// publishes for this file, and it matches axe.min.js in the axe-core@4.13.0 npm package byte for byte. Change it
// together with that pin; a test checks that the two versions agree.
const ENGINE_AXE_SCRIPT = Object.freeze({
  version: '4.13.0',
  url: 'https://cdnjs.cloudflare.com/ajax/libs/axe-core/4.13.0/axe.min.js',
  integrity: 'sha512-PNyzWUPjC/0f6drOx9VIObWARaGnTKgc1SUfbubAR5rMsS8DlwIcwYVFjidHDejFTPgGzNoYSSF2zhlsmxHObQ==',
  maxBytes: 2 * 1024 * 1024,
});
const LATE_CHECKS = Object.freeze([
  ['zoom', runZoomCheck],
  ['text-spacing', runTextSpacingCheck],
  ['forced-colors', runForcedColorsCheck],
  ['reflow', runReflowCheck],
  // Last, as in a11y-audit.js: moving focus can open menus that would skew the other checks.
  ['keyboard', runKeyboardCheck],
]);

const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);

// Same contract as a11y-audit.js runCheck: a failure or a partial run becomes a check error, never a lost page.
async function runCheck(name, fn, run) {
  try {
    const result = await fn();
    if (result && result.incomplete) run.checkErrors.push({ check: name, message: result.incomplete });
    if (result && result.findings) run.findings.push(...result.findings);
    return result;
  } catch (error) {
    run.checkErrors.push({ check: name, message: firstLine(error) });
    return null;
  }
}

function slot(record, width) {
  record.a11yAudit = record.a11yAudit || {};
  record.a11yAudit[width] = record.a11yAudit[width] || { findings: [], checkErrors: [], axeVersion: null, title: null };
  return record.a11yAudit[width];
}

// axe with the engine's tags and result types, returning both forms: the raw violations (trimmed) for the design
// checklist and the engine's normalized findings (violations and needs-review items) for the accessibility result.
async function runAxeBoth(page, axeSource) {
  const ready = (key) => !!window[key] && typeof window[key].run === 'function';
  if (!(await page.evaluate(ready, AXE_KEY))) await page.addScriptTag({ content: wrapAxeSource(axeSource, AXE_KEY) });
  if (!(await page.evaluate(ready, AXE_KEY))) throw new Error('axe-core did not initialize on this page');
  const raw = await page.evaluate(async ({ key, tags }) => {
    const res = await window[key].run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations', 'incomplete'] });
    const slim = (list) => list.map((v) => ({
      id: v.id, impact: v.impact, tags: v.tags, help: v.help, description: v.description, helpUrl: v.helpUrl,
      nodes: v.nodes.map((n) => {
        const data = (n.any && n.any[0] && n.any[0].data) || {};
        return { target: n.target, html: n.html, failureSummary: n.failureSummary, contrastRatio: data.contrastRatio, fgColor: data.fgColor, bgColor: data.bgColor, fontSize: data.fontSize };
      }),
    }));
    return { violations: slim(res.violations), incomplete: slim(res.incomplete), testEngine: res.testEngine };
  }, { key: AXE_KEY, tags: axeTags() });
  const design = raw.violations.map((v) => ({
    id: v.id, impact: v.impact, tags: v.tags, help: v.help, helpUrl: v.helpUrl, nodeCount: v.nodes.length,
    nodes: v.nodes.slice(0, 15).map((n) => ({
      target: [].concat(n.target).join(' '), html: String(n.html || '').slice(0, 200), contrastRatio: n.contrastRatio, fgColor: n.fgColor, bgColor: n.bgColor, fontSize: n.fontSize,
    })),
  }));
  return { design, engine: normalizeAxeResults(raw) };
}

// Before design-eval freezes animations: the motion check asks the browser which animations still run.
async function runEarlyChecks(page, { record, width }) {
  const run = slot(record, width);
  await ensureHelpers(page);
  await runCheck('motion', () => runMotionCheck(page), run);
}

// After design-eval's measurements. Returns the raw axe violations for the design checklist (null when axe failed).
async function runLateChecks(page, { record, width, axeSource }) {
  const run = slot(record, width);
  if (width === 'desktop') run.title = await page.title().catch(() => null);
  await ensureHelpers(page);
  let design = null;
  if (axeSource) {
    await runCheck('axe', async () => {
      const both = await runAxeBoth(page, axeSource);
      design = both.design;
      run.axeVersion = both.engine.axeVersion || null;
      return { findings: both.engine.findings };
    }, run);
  } else {
    run.checkErrors.push({ check: 'axe', message: 'axe-core could not be loaded' });
  }
  for (const [name, fn] of LATE_CHECKS) await runCheck(name, () => fn(page), run);
  return design;
}

module.exports = { CHECKS, ENGINE_AXE_SCRIPT, runEarlyChecks, runLateChecks, runAxeBoth };
