'use strict';

// Renders a grade into an HTML report placed next to its screenshots (referenced relatively).
// Layout and styling follow the audit-permissions report (top bar, sidebar tabs, stat cards, expandable issue cards)
// through the shared SHELL_CSS; the design-specific additions are in EXTRA_CSS.

const fs = require('fs');
const path = require('path');
const { loadCatalog, judgmentIds } = require('./catalog');
const { formatTokens, activeDurationMs } = require('./run-info');
const { SHELL_CSS } = require('./report-shell');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const VERDICT_COLOR = { 'Not ready': 'var(--critical)', Incomplete: 'var(--warning)', Ready: 'var(--pass)' };
const A11Y_RESULT = { fail: ['var(--critical)', 'Fails'], incomplete: ['var(--warning)', 'Incomplete'], pass: ['var(--pass)', 'Passes automated checks'] };
const A11Y_STATUS = {
  fail: ['severity-major', 'Fails'],
  issues: ['severity-minor', 'Lesser issues'],
  'passed-automated': ['severity-pass', 'No failures found'],
  'passed-automated-review-manually': ['severity-pass', 'No automated failures'],
  manual: ['severity-info', 'Manual review'],
};
const FAIL_IMPACT = new Set(['critical', 'serious']);

const ICON_PATH = path.join(__dirname, '..', '..', '..', 'assets', 'power-apps-icon.svg');
let iconCache;
// The logo is embedded so the report also displays correctly when copied or opened away from the plugin.
function iconDataUri() {
  if (iconCache === undefined) {
    try { iconCache = `data:image/svg+xml;base64,${fs.readFileSync(ICON_PATH).toString('base64')}`; } catch { iconCache = null; }
  }
  return iconCache;
}

const fmt = (s) => (s == null ? '—' : s.toFixed(2));
const scoreColor = (s) => (s == null ? 'var(--text-dim)' : s >= 4.5 ? 'var(--pass)' : s >= 3.5 ? 'var(--accent)' : s >= 2.5 ? 'var(--warning)' : 'var(--critical)');
const sevBadge = (i) => `<span class="severity severity-${i.severity === 'major' ? 'major' : 'minor'}">${esc(i.severity)}</span>`;
const VERDICT_TEXT = {
  'Not ready': 'At least one major issue must be fixed before the app ships.',
  Incomplete: 'No major issue was found, but some screens, color schemes, or checks could not be evaluated, so the app cannot be called ready.',
  Ready: 'No major issues; the minor issues are optional polish.',
};
const lowerFirst = (t) => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);
function listPhrase(items, max = 3) {
  const names = items.slice(0, max).map((i) => `${lowerFirst(i.title)}${i.routes.length === 1 ? ` (${i.routes[0]})` : ''}`);
  if (items.length > max) names.push(`${items.length - max} more`);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
}
// One line saying why the verdict is what it is, naming the issues behind it.
function verdictReason(grade) {
  const major = grade.issues.filter((i) => i.severity === 'major');
  const minor = grade.issues.filter((i) => i.severity === 'minor');
  const v = grade.verdict.verdict;
  if (major.length) return `${v} because of ${major.length === 1 ? 'a major issue' : 'major issues'}: ${listPhrase(major)}.`;
  if (v === 'Incomplete') return `Incomplete because ${(grade.coverage.gaps || []).length || grade.coverage.screensFailed.length} part(s) of the evaluation could not run.`;
  return minor.length ? `${v}: only minor issues remain, such as ${listPhrase(minor, 2)}.` : `${v}: no issues found.`;
}
function spokenDuration(ms) {
  if (ms == null) return null;
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), sec = total % 60;
  const part = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const parts = [h ? part(h, 'hour') : null, m ? part(m, 'minute') : null, sec || (!h && !m) ? part(sec, 'second') : null].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
}
// Shows only what is known: the review's working time (never time spent waiting) and the credits or tokens the host reported.
function runLine(info) {
  if (!info) return '';
  const took = spokenDuration(activeDurationMs(info));
  const u = (info.usage || {}).judge;
  const used = u && u.credits != null ? `used ${esc(String(u.credits))} ${esc(u.creditUnit)}`
    : u && u.totalTokens != null ? `used ${esc(formatTokens(u.totalTokens))} tokens` : null;
  if (!took && !used) return '';
  return `The review ${took ? `took ${took}` : ''}${took && used ? ' and ' : ''}${used || ''}.`;
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const EXTRA_CSS = `
.content{max-width:1100px;padding-bottom:72px;}
.stats-grid.three{grid-template-columns:repeat(3,1fr);}
.verdict-big{font-size:30px;font-weight:800;line-height:1.2;}
.verdict-reason{font-size:13px;color:var(--text);margin-top:2px;}
.run-line{margin-top:28px;font-size:12px;color:var(--text-dim);border-top:1px solid var(--border);padding-top:12px;}
.cat-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;}
.cat-card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:16px 18px;box-shadow:var(--shadow-4);}
.cat-score{font-size:28px;font-weight:800;font-family:var(--mono);line-height:1.1;margin:4px 0;}
.cat-score small{font-size:13px;color:var(--text-dim);font-weight:600;}
.cat-q{font-size:12px;color:var(--text-dim);margin-bottom:8px;}
.dims{list-style:none;font-size:12px;}
.dims li{display:flex;justify-content:space-between;border-top:1px dashed var(--border);padding:4px 0;}
.c-major{color:var(--critical);font-weight:700;}.c-minor{color:var(--warning);}
.finding-meta{font-size:12px;color:var(--text-dim);margin-top:12px;}
.finding-body .field-label{margin-top:14px;}
.finding-body ul,.finding-body ol{padding-left:20px;font-size:13px;}
.finding-body li{margin:2px 0;}
.impact-block{background:var(--surface2);border-left:2px solid var(--purple);border-radius:var(--radius-sm);padding:10px 14px;margin-top:6px;font-size:13px;color:var(--text);line-height:1.7;}
.shots-row{display:flex;gap:10px;flex-wrap:wrap;margin-top:6px;}
.shots-row img{display:block;max-height:220px;max-width:280px;border:1px solid var(--border);border-radius:var(--radius-sm);}
.shots-row figcaption{font-size:11px;color:var(--text-dim);}
.shots-row figure{margin:0;}
code{font-family:var(--mono);font-size:12px;background:var(--surface2);padding:1px 5px;border-radius:3px;}
.snip{display:inline-block;margin-top:2px;white-space:pre-wrap;}
.muted{color:var(--text-dim);}
.top-list{padding-left:20px;}.top-list li{margin:6px 0;}
.phone{display:inline-block;margin:0;text-align:center;}
.phone a{display:block;border:6px solid #1f1f1f;border-radius:22px;overflow:hidden;background:#000;box-shadow:var(--shadow-4);}
.phone img{display:block;width:180px;height:auto;max-height:none;border:0;border-radius:0;}
.phone.dark a{border-color:#4a4a4a;}
.phone figcaption{font-size:11px;color:var(--text-dim);margin-top:4px;}
.screen-row{display:flex;gap:18px;flex-wrap:wrap;align-items:flex-start;margin:6px 0 22px;}
.screen-meta{font-size:12px;color:var(--text-dim);max-width:320px;}
.screen-meta b{color:var(--text-bright);font-size:14px;}
.steps-row{display:flex;gap:10px;overflow-x:auto;padding-bottom:6px;}
.steps-row figure{margin:0;flex:0 0 auto;width:120px;font-size:11px;color:var(--text-dim);}
.steps-row img{width:120px;border:1px solid var(--border);border-radius:10px;display:block;}
.steps-row .bad img{outline:2px solid var(--critical);}
.passed-grid{columns:2;font-size:13px;}.passed-grid div{break-inside:avoid;margin-bottom:12px;}
.passed-grid ul{list-style:none;}.passed-grid li{padding:2px 0;}
.inv-table td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;}
.criteria-row.hidden{display:none;}
.finding-card:target{box-shadow:var(--shadow-8);}
@media(max-width:900px){.cat-grid,.stats-grid.three{grid-template-columns:1fr;}.passed-grid{columns:1;}}
@media print{.sidebar,.filter-bar,#expandAllBtn,footer{display:none!important;}.section{display:block!important;}.finding-body{display:block!important;}}
`;

function instancesTable(rows) {
  if (!rows.length) return '';
  return `<table class="inv-table"><thead><tr><th>Screen</th><th>Element</th><th>Detail</th></tr></thead><tbody>${rows.map((x) => `<tr><td style="white-space:nowrap">${esc(x.page)}</td><td><code>${esc(x.element)}</code></td><td>${esc(x.detail)}</td></tr>`).join('')}</tbody></table>`;
}

function sourceTable(rows) {
  if (!rows.length) return '';
  return `<table class="inv-table"><thead><tr><th>File</th><th>Detail</th></tr></thead><tbody>${rows.map((x) => `<tr><td style="white-space:nowrap"><code>${esc(x.selector)}</code></td><td>${esc(x.detail)}</td></tr>`).join('')}</tbody></table>`;
}

function issueCard(i, cat) {
  const dim = cat.dimensions[i.dimension];
  const category = cat.categories.find((c) => c.dimensions.includes(i.dimension));
  const how = i.detection === 'auto' ? (i.viewports.includes('source') ? 'found in the app source' : 'measured') : i.detection === 'derived' ? 'combined from other checks' : 'visual review';
  const fromSource = i.viewports.length === 1 && i.viewports[0] === 'source';
  const shots = (i.screenshots || []).slice(0, 6).map((s) => `<figure class="phone${/-dark-/.test(s.path) ? ' dark' : ''}"><a href="${esc(s.path)}" target="_blank" rel="noopener"><img src="${esc(s.path)}" alt="Screenshot of ${esc(s.route)}" loading="lazy"></a><figcaption>${esc(s.route)}</figcaption></figure>`).join('');
  const filters = ['all', i.severity, category ? `cat-${category.id}` : null].filter(Boolean).join(' ');
  return `<div class="finding-card" id="issue-${esc(i.key)}" data-filters="${esc(filters)}">
  <div class="finding-header">
    ${sevBadge(i)}
    <span class="finding-title">${esc(i.title)}</span>
    <span class="rc rc-upstream">${esc(category ? category.name : dim.name)}</span>
    <span class="finding-table">${esc(i.key)}</span>
    <span class="finding-chevron">&#9654;</span>
  </div>
  <div class="finding-body">
    ${i.impact ? `<div class="field-label">What people experience</div><div class="impact-block">${esc(i.impact)}</div>` : ''}
    <div class="finding-meta">${i.routes.length ? `Screens: ${i.routes.map((r) => `<code>${esc(r)}</code>`).join(' ')}` : 'App files'}${i.viewports.length ? ` · ${esc(i.viewports.join(', '))}` : ''}${i.aboveFold ? ' · first screen' : ''} · ${esc(dim.name)} · effort ${esc(i.effort)}${i.quickWin ? ' · <b>quick win</b>' : ''}${i.uncatalogued ? ' · <i>uncatalogued</i>' : ''} · ${how} · rank #${i.rank}</div>
    <div class="field-label">What the evaluation found</div>
    <div class="reasoning-block"><ul>${i.summaries.map((s) => `<li>${i.routes.length > 1 ? `<code>${esc(s.route)}</code> ` : ''}${esc(s.text)}</li>`).join('')}</ul></div>
    ${shots ? `<div class="field-label">Screenshots</div><div class="shots-row">${shots}</div>` : ''}
    ${i.instances.length ? `<div class="field-label">Where (${plural(i.instanceCount, 'instance')}${i.instanceCount > i.instances.length ? `, showing ${i.instances.length}` : ''})</div>${fromSource ? sourceTable(i.instances) : instancesTable(i.instances.map((x) => ({ page: x.route, element: x.selector, detail: x.detail })))}` : ''}
    <div class="field-label">Suggested fix</div>
    <div class="fix-block"><ol>${(i.fix || []).map((f) => `<li>${esc(f)}</li>`).join('')}</ol></div>
    ${i.sourceHints && i.sourceHints.length ? `<div class="field-label">Likely source</div><ul>${i.sourceHints.map((h) => `<li><code>${esc(h.file)}:${h.line}</code> <span class="muted">${esc(h.reason)}</span><br><code class="snip">${esc(h.match)}</code></li>`).join('')}</ul>` : ''}
    ${i.trigger ? `<div class="field-label">Checklist rule</div><div style="font-size:12px;color:var(--text-dim)">${esc(i.trigger)}</div>` : ''}
    ${i.refs && i.refs.length ? `<div class="finding-meta">Refs: ${esc(i.refs.join(', '))}</div>` : ''}
  </div>
</div>`;
}

function a11yCard(f) {
  const fail = FAIL_IMPACT.has(f.impact);
  return `<div class="finding-card" data-filters="all ${fail ? 'fail' : 'lesser'}">
  <div class="finding-header">
    <span class="severity severity-${fail ? 'major' : 'minor'}">${esc(f.impact)}</span>
    <span class="finding-title">${esc(f.title)}</span>
    <span class="finding-table">${esc(f.criteria.join(', ') || 'WCAG')}</span>
    <span class="finding-chevron">&#9654;</span>
  </div>
  <div class="finding-body">
    <div class="finding-meta">Tested by ${esc(f.source)}${f.rule ? ` · rule <code>${esc(f.rule)}</code>` : ''} · screens ${f.routes.map((r) => `<code>${esc(r)}</code>`).join(' ')} · ${esc(f.viewports.join(', '))} · ${plural(f.count, 'instance')}</div>
    <div class="field-label">Where</div>
    ${instancesTable(f.instances.map((x) => ({ page: `${x.route} ${x.viewport || ''}`, element: x.target, detail: x.detail || '' })))}
    ${f.helpUrl ? `<div class="fix-block"><strong>How to fix:</strong> <a href="${esc(f.helpUrl)}" target="_blank" rel="noopener">${esc(f.helpUrl)}</a></div>` : ''}
  </div>
</div>`;
}

function filterBar(id, entries) {
  return `<div class="filter-bar" id="${id}" style="margin-bottom:0;">${entries.filter((e) => e.count > 0 || e.key === 'all').map((e, n) => `<button class="filter-btn${n === 0 ? ' active' : ''}" data-filter="${esc(e.key)}">${esc(e.label)}<span class="filter-count">${e.count}</span></button>`).join('')}</div>`;
}

function overviewTab(grade, cat, appName) {
  const a = grade.accessibility;
  const major = grade.counts.major;
  const minor = grade.counts.minor;
  const fixFirst = grade.issues.filter((i) => i.severity === 'major');
  const summary = `${VERDICT_TEXT[grade.verdict.verdict] || ''} The evaluation found ${plural(major, 'major issue')} and ${plural(minor, 'minor issue')} across ${plural(grade.coverage.screensGraded.length, 'screen')}.`;
  const [aColor, aLabel] = a ? A11Y_RESULT[a.result] : [];
  const run = runLine(grade.runInfo);
  return `<div class="section active" id="tab-overview">
  <h2>Design Overview</h2>
  <p class="section-desc">Design evaluation of ${esc(appName)} · ${plural(grade.coverage.screensGraded.length, 'screen')} on a 390×844 phone in light and dark mode (web preview, sample data) · ${(grade.roles || []).length ? `as ${(grade.roles || []).map((r) => esc(r.name)).join(', ')} · ` : ''}${(grade.tasks || []).length ? `${plural(grade.tasks.length, 'task')} walked through · ` : ''}checklist v${esc(grade.catalogVersion)}${grade.judgmentMode === 'auto-only' ? ' · <b>automated checks only — visual review not performed</b>' : ''}</p>
  <h3>Summary</h3>
  <div class="card" style="line-height:1.75;">${esc(summary)}</div>
  <h3 style="margin-top:18px;">Issues</h3>
  <div class="stats-grid">
    <div class="stat-card"><div class="stat-num" style="color:var(--critical)">${major}</div><div class="stat-label">Major</div></div>
    <div class="stat-card"><div class="stat-num" style="color:var(--warning)">${minor}</div><div class="stat-label">Minor</div></div>
  </div>
  <div class="sev-legend">
    <div><b style="color:var(--critical)">Major</b> &mdash; ${esc(cat.severities.major.definition)} Any major issue makes the app Not ready.</div>
    <div><b style="color:var(--warning)">Minor</b> &mdash; ${esc(cat.severities.minor.definition)}</div>
  </div>
  <h3>Verdict</h3>
  <div style="margin:4px 0 2px;"><span class="verdict-big" style="color:${VERDICT_COLOR[grade.verdict.verdict] || 'var(--text-bright)'}">${esc(grade.verdict.verdict)}</span></div>
  <div class="verdict-reason">${esc(verdictReason(grade))}</div>
  ${grade.categories.some((c) => c.score != null) ? `<h3 style="margin-top:18px;">Category Scores</h3>
  <div class="cat-grid">${grade.categories.map((c) => `<div class="cat-card"><div class="field-label">${esc(c.name)}</div><div class="cat-score" style="color:${scoreColor(c.score)}">${fmt(c.score)}<small> / 5</small></div><div class="cat-q">${esc(c.question)}</div>
  <ul class="dims">${c.dimensions.map((d) => `<li><span>${esc(d.name)}</span><span>${d.counts.major ? `<span class="c-major">${d.counts.major}M</span> ` : ''}${d.counts.minor ? `<span class="c-minor">${d.counts.minor}m</span>` : ''}${!d.counts.major && !d.counts.minor ? '<span class="muted">✓</span>' : ''}</span></li>`).join('')}</ul></div>`).join('')}</div>
  <div class="sev-legend">M = major, m = minor issues in that area.</div>` : ''}
  ${fixFirst.length ? `<h3>Fix these major issues first</h3>
  <div class="card"><ol class="top-list">${fixFirst.map((i) => `<li><a href="#issue-${esc(i.key)}"><b>${esc(i.title)}</b></a> — ${sevBadge(i)} effort ${esc(i.effort)}${i.quickWin ? ' (quick win)' : ''}<br><span class="muted">${esc(i.impact || '')}</span></li>`).join('')}</ol></div>` : ''}
  ${(grade.tasks || []).length ? `<h3>Tasks</h3>
  <div class="card" style="padding:0"><table class="inv-table" style="margin:0"><thead><tr><th>Task</th><th>Result</th><th>Effort</th></tr></thead><tbody>${grade.tasks.map((t) => `<tr><td><b>${esc(t.name)}</b>${t.role ? ` <span class="muted">as ${esc(t.role)}</span>` : ''}</td><td>${t.setupError ? '<span class="severity severity-info">not run</span> <span class="muted">could not switch to this user</span>' : t.completed ? `<span class="severity severity-pass">completed</span>${t.back && !t.back.ok ? ' <span class="muted">Back button breaks afterwards</span>' : ''}` : `<span class="severity severity-major">stopped</span> <span class="muted">at step ${t.failedAt}${(t.steps || []).find((x) => !x.ok) ? `: ${esc((t.steps || []).find((x) => !x.ok).label)}` : ''}</span>`}</td><td class="muted">${t.setupError ? '' : `${plural(t.taps, 'tap')}, ${t.inputs} field ${t.inputs === 1 ? 'entry' : 'entries'}, ${plural(t.screens, 'screen')}`}</td></tr>`).join('')}</tbody></table></div>` : ''}
  ${a ? `<h3>Accessibility · ${esc(a.standard)}</h3>
  <div class="card" style="line-height:1.7;"><span style="font-size:18px;font-weight:800;color:${aColor}">${aLabel}</span><br>${esc(a.summary)}<br><span class="muted">${a.counts.critical} critical · ${a.counts.serious} serious · ${a.counts.moderate} moderate · ${a.counts.minor} minor finding(s). <a href="#tab-accessibility">Details by success criterion</a>. This result does not change the design verdict.</span></div>` : ''}
  ${grade.coverage.screensFailed.length || (grade.coverage.gaps || []).length ? `<h3>Coverage</h3>
  <div class="card" style="line-height:1.7;">
    ${grade.coverage.screensFailed.length ? `<div style="color:var(--critical)">Could not grade: ${grade.coverage.screensFailed.map((p) => `<code>${esc(p.route)}</code> (${esc(p.error)})`).join(', ')}</div>` : ''}
    ${(grade.coverage.gaps || []).length ? `<div>Some evidence could not be collected, so issues in these areas may be missing:</div><ul style="padding-left:20px">${grade.coverage.gaps.map((g) => `<li><code>${esc(g.route)}</code> · ${esc(g.viewport)} · ${esc(g.step)}: ${esc(g.error)}</li>`).join('')}</ul>` : ''}
  </div>` : ''}
  ${run ? `<p class="run-line">${run}</p>` : ''}
</div>`;
}

function issuesTab(grade, cat) {
  const count = (f) => grade.issues.filter(f).length;
  const entries = [
    { key: 'all', label: 'All', count: grade.issues.length },
    { key: 'major', label: 'Major', count: count((i) => i.severity === 'major') },
    { key: 'minor', label: 'Minor', count: count((i) => i.severity === 'minor') },
    ...cat.categories.map((c) => ({ key: `cat-${c.id}`, label: c.name, count: count((i) => c.dimensions.includes(i.dimension)) })),
  ];
  return `<div class="section" id="tab-issues">
  <h2>Issues</h2>
  <p class="section-desc">${plural(grade.issues.length, 'issue')} — ${grade.counts.major} major, ${grade.counts.minor} minor. Most important first. Click an issue to see the evidence and the fix.</p>
  <div class="sev-legend" style="margin-bottom:14px;">
    <div><b style="color:var(--critical)">Major</b> &mdash; ${esc(cat.severities.major.definition)}</div>
    <div><b style="color:var(--warning)">Minor</b> &mdash; ${esc(cat.severities.minor.definition)}</div>
  </div>
  <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
    ${filterBar('issueFilter', entries)}
    <button class="filter-btn" id="expandAllBtn" style="white-space:nowrap;">Expand All</button>
  </div>
  <div id="issuesContainer" style="margin-top:16px;">${grade.issues.map((i) => issueCard(i, cat)).join('\n') || '<div class="card">No issues found.</div>'}</div>
  ${(grade.merged || []).length ? `<h3>Counted once (${grade.merged.length})</h3>
  <p class="section-desc">Findings that describe the same problem as a measured issue on the same screen; they are not scored twice.</p>
  <table class="inv-table"><thead><tr><th>Check</th><th>Screen</th><th>Same problem as</th><th>Evidence</th></tr></thead><tbody>${grade.merged.map((m) => `<tr><td><code>${esc(m.key)}</code></td><td><code>${esc(m.route)}</code></td><td><a href="#issue-${esc(m.coveredBy)}">${esc(m.coveredBy)}</a></td><td>${esc(m.evidence)}</td></tr>`).join('')}</tbody></table>` : ''}
</div>`;
}

function accessibilityTab(a) {
  if (!a) return '';
  const [aColor, aLabel] = A11Y_RESULT[a.result];
  const byKey = Object.fromEntries(a.findings.map((f) => [f.key, f]));
  const fails = a.findings.filter((f) => FAIL_IMPACT.has(f.impact)).length;
  const rows = a.criteria.map((c) => {
    const [cls, label] = A11Y_STATUS[c.status];
    const group = c.status === 'fail' ? 'fail' : c.status === 'issues' ? 'issues' : c.status === 'manual' ? 'manual' : 'passed';
    const methods = c.automated.map((m) => (m === 'axe' ? 'axe-core' : (a.probes[m] || {}).name || m)).join(', ');
    return `<tr class="criteria-row" data-filters="all ${group}${c.manual ? ' needs-manual' : ''}"><td><b>${esc(c.id)}</b> ${esc(c.name)}</td><td>${esc(c.level)}</td><td><span class="severity ${cls}">${label}</span>${c.findings.length ? `<div class="muted" style="font-size:11px;margin-top:3px">${c.findings.map((k) => esc((byKey[k] || {}).rule || k)).join(', ')}</div>` : ''}</td><td class="muted">${esc(methods || '—')}</td><td class="muted">${esc(c.manual || '')}</td></tr>`;
  }).join('');
  const group = (g) => a.criteria.filter((c) => (g === 'passed' ? c.status.startsWith('passed') : c.status === g)).length;
  return `<div class="section" id="tab-accessibility">
  <h2 id="accessibility">Accessibility — ${esc(a.standard)}</h2>
  <p class="section-desc">Measured on the web preview with axe-core (light and dark mode) and narrow-phone, text-spacing, and form-field probes against every WCAG 2.2 Level A and AA success criterion. No judge is involved. Screen reader (VoiceOver, TalkBack) and keyboard behaviour need a check on a device. This result does not change the design verdict.</p>
  <h3>Result</h3>
  <div style="margin:4px 0 2px;"><span class="verdict-big" style="color:${aColor}">${aLabel}</span></div>
  <div style="font-size:12px;color:var(--text-dim);margin-bottom:10px;">${esc(a.summary)} Fails on any ${esc(a.failOn.join(' or '))} finding. Automated checks find many but not all failures, so passing them is not a conformance claim.</div>
  <div class="stats-grid">
    <div class="stat-card"><div class="stat-num" style="color:var(--critical)">${a.counts.critical}</div><div class="stat-label">Critical</div></div>
    <div class="stat-card"><div class="stat-num" style="color:var(--critical)">${a.counts.serious}</div><div class="stat-label">Serious</div></div>
    <div class="stat-card"><div class="stat-num" style="color:var(--warning)">${a.counts.moderate}</div><div class="stat-label">Moderate</div></div>
    <div class="stat-card"><div class="stat-num" style="color:var(--warning)">${a.counts.minor}</div><div class="stat-label">Minor</div></div>
  </div>
  ${a.coverage.missing.length ? `<div class="card" style="color:var(--warning)">Not checked: ${a.coverage.missing.map(esc).join('; ')}</div>` : ''}
  <h3>Findings (${a.findings.length})</h3>
  ${a.findings.length ? `<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">${filterBar('a11yFilter', [
    { key: 'all', label: 'All', count: a.findings.length },
    { key: 'fail', label: 'Critical or serious', count: fails },
    { key: 'lesser', label: 'Moderate or minor', count: a.findings.length - fails },
  ])}</div><div style="margin-top:12px;">${a.findings.map(a11yCard).join('\n')}</div>` : '<div class="card">No WCAG findings from axe-core or the probes.</div>'}
  <h3>By success criterion (${a.criteriaCounts.total})</h3>
  <p class="section-desc" style="margin-bottom:8px;">${a.criteriaCounts.fail} fail · ${a.criteriaCounts.issues} with lesser issues · ${a.criteriaCounts.passedAutomated} with no automated failure · ${a.criteriaCounts.manualOnly} manual only. Criteria marked for manual review need a person to check them.</p>
  ${filterBar('criteriaFilter', [
    { key: 'all', label: 'All', count: a.criteria.length },
    { key: 'fail', label: 'Fails', count: group('fail') },
    { key: 'issues', label: 'Lesser issues', count: group('issues') },
    { key: 'passed', label: 'No automated failures', count: group('passed') },
    { key: 'needs-manual', label: 'Needs manual review', count: a.criteria.filter((c) => c.manual).length },
  ])}
  <div class="card" style="padding:0;margin-top:12px;"><table class="inv-table" id="criteriaTable" style="margin:0"><thead><tr><th>Success criterion</th><th>Level</th><th>Result</th><th>Tested by</th><th>Check manually</th></tr></thead><tbody>${rows}</tbody></table></div>
  ${a.bestPractice.length ? `<h3>axe-core best practice (${a.bestPractice.length})</h3><p class="section-desc">Recommendations that are not WCAG requirements; they never fail the check.</p><div class="card"><ul style="padding-left:20px;font-size:13px">${a.bestPractice.map((b) => `<li><code>${esc(b.rule)}</code> ${esc(b.title)} — ${esc(b.impact)}, ${plural(b.count, 'instance')} on ${b.routes.map(esc).join(', ')}</li>`).join('')}</ul></div>` : ''}
  <h3>How the probes work</h3>
  <div class="card"><ul style="padding-left:20px;font-size:13px">${Object.values(a.probes).map((p) => `<li><b>${esc(p.name)}:</b> ${esc(p.what)}</li>`).join('')}</ul></div>
</div>`;
}

function checksTab(passed, cat) {
  const byDim = cat.categories.map((c) => ({ c, dims: c.dimensions.map((d) => ({ d, items: passed.filter((p) => p.dimension === d) })).filter((x) => x.items.length) })).filter((x) => x.dims.length);
  return `<div class="section" id="tab-checks">
  <h2>Checks passed</h2>
  <p class="section-desc">${plural(passed.length, 'checklist item')} found no problem on any screen.</p>
  ${byDim.map(({ c, dims }) => `<h3>${esc(c.name)}</h3><div class="card passed-grid">${dims.map(({ d, items }) => `<div><div class="field-label">${esc(cat.dimensions[d].name)}</div><ul>${items.map((i) => `<li><code>${esc(i.id)}</code> ${esc(i.title)}</li>`).join('')}</ul></div>`).join('')}</div>`).join('')}
</div>`;
}


const SCRIPT = `
(function () {
  function show(tab) {
    document.querySelectorAll('.nav-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === tab); });
    document.querySelectorAll('.section').forEach(function (s) { s.classList.toggle('active', s.id === 'tab-' + tab); });
  }
  document.querySelectorAll('.nav-btn').forEach(function (b) {
    b.addEventListener('click', function () { show(b.dataset.tab); history.replaceState(null, '', '#tab-' + b.dataset.tab); window.scrollTo(0, 0); });
  });
  document.addEventListener('click', function (e) {
    var head = e.target.closest('.finding-header');
    if (head) { head.parentElement.classList.toggle('expanded'); return; }
    var link = e.target.closest('a[href^="#"]');
    if (link && go(link.getAttribute('href').slice(1))) e.preventDefault();
  });
  function go(id) {
    var el = id && document.getElementById(id);
    if (!el) return false;
    var section = el.classList.contains('section') ? el : el.closest('.section');
    if (section) show(section.id.replace(/^tab-/, ''));
    if (el.classList.contains('finding-card')) el.classList.add('expanded');
    if (el.classList.contains('section')) window.scrollTo(0, 0); else el.scrollIntoView({ block: 'start' });
    history.replaceState(null, '', '#' + id);
    return true;
  }
  function filters(barId, items) {
    var bar = document.getElementById(barId);
    if (!bar) return;
    bar.addEventListener('click', function (e) {
      var btn = e.target.closest('.filter-btn');
      if (!btn) return;
      bar.querySelectorAll('.filter-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      document.querySelectorAll(items).forEach(function (el) {
        var on = (el.dataset.filters || '').split(' ').indexOf(btn.dataset.filter) >= 0;
        el.style.display = on ? '' : 'none';
      });
    });
  }
  filters('issueFilter', '#issuesContainer .finding-card');
  filters('a11yFilter', '#tab-accessibility .finding-card');
  filters('criteriaFilter', '#criteriaTable .criteria-row');
  var expand = document.getElementById('expandAllBtn');
  if (expand) expand.addEventListener('click', function () {
    var cards = document.querySelectorAll('#issuesContainer .finding-card');
    var open = expand.textContent === 'Expand All';
    cards.forEach(function (c) { c.classList.toggle('expanded', open); });
    expand.textContent = open ? 'Collapse All' : 'Expand All';
  });
  window.addEventListener('hashchange', function () { go(location.hash.slice(1)); });
  if (location.hash) go(location.hash.slice(1));
})();
`;

// Every screen in light and dark mode, in a phone frame, then each task's steps.
function screensTab(grade) {
  const byScreen = new Map();
  for (const i of grade.issues) for (const r of i.routes) byScreen.set(r, (byScreen.get(r) || []).concat(i));
  const phone = (src, cap, dark) => (src ? `<figure class="phone${dark ? ' dark' : ''}"><a href="${esc(src)}" target="_blank" rel="noopener"><img src="${esc(src)}" alt="${esc(cap)}" loading="lazy"></a><figcaption>${esc(cap)}</figcaption></figure>` : '');
  const rows = (grade.screens || []).map((s) => {
    const sh = s.screenshots || {};
    const issues = byScreen.get(s.key) || [];
    const maj = issues.filter((i) => i.severity === 'major').length;
    return `<div class="screen-row">
    ${phone((sh.light || {}).fold, 'Light', false)}${phone((sh.dark || {}).fold, 'Dark', true)}${(sh.light || {}).full && sh.light.full !== sh.light.fold ? phone(sh.light.full, 'Whole screen', false) : ''}
    <div class="screen-meta"><b>${esc(s.name || s.key)}</b><br><code>${esc(s.key)}</code>${s.file ? `<br><code>${esc(s.file)}</code>` : ''}<br>${s.loaded ? `${maj ? `<span class="c-major">${maj} major</span> · ` : ''}${issues.length - maj} minor${issues.length ? `<ul style="padding-left:16px;margin-top:6px">${issues.slice(0, 8).map((i) => `<li><a href="#issue-${esc(i.key)}">${esc(i.title)}</a></li>`).join('')}</ul>` : ''}` : '<span class="c-major">not graded</span>'}</div>
  </div>`;
  }).join('');
  const tasks = (grade.tasks || []).map((t) => `<h3>${esc(t.name)}${t.role ? ` <span class="muted">as ${esc(t.role)}</span>` : ''}</h3>
  <div class="steps-row">${(t.steps || []).filter((x) => x.shot).map((x) => `<figure class="${x.ok ? '' : 'bad'}"><a href="${esc(x.shot)}" target="_blank" rel="noopener"><img src="${esc(x.shot)}" alt="Step ${x.n}" loading="lazy"></a>${x.n}. ${esc(x.label)}${x.error ? `<br><span class="c-major">${esc(x.error)}</span>` : ''}</figure>`).join('')}</div>`).join('');
  return `<div class="section" id="tab-screens">
  <h2>Screens</h2>
  <p class="section-desc">Every evaluated screen on a 390×844 phone in light and dark mode, as the web preview renders it on sample data. Native controls (date pickers, alerts), safe areas, and fonts can look slightly different on a device.</p>
  ${rows || '<div class="card">No screens were captured.</div>'}
  ${tasks ? `<h2 style="margin-top:28px">Tasks</h2><p class="section-desc">Each task walked step by step; a red outline marks the step where it stopped.</p>${tasks}` : ''}
</div>`;
}

function render(grade, { appName } = {}) {
  const cat = loadCatalog();
  const triggered = new Set(grade.issues.map((i) => i.id));
  const inProfile = (c) => (c.detection !== 'judgment' || (grade.judgmentMode === 'full' && (judgmentIds().includes(c.id) || c.scope === 'flow')));
  const passed = cat.issues.filter((c) => !triggered.has(c.id) && inProfile(c));
  const name = appName || grade.appName || grade.baseUrl;
  const a = grade.accessibility;
  const a11yFails = a ? a.findings.filter((f) => FAIL_IMPACT.has(f.impact)).length : 0;
  const icon = iconDataUri();
  const nav = [
    ['overview', '&#9673;', 'Overview', ''],
    ['screens', '&#9776;', 'Screens', ''],
    ['issues', '&#9888;', 'Issues', grade.issues.length ? `<span class="nav-badge" style="background:var(--critical-bg);color:var(--critical);">${grade.issues.length}</span>` : ''],
    ...(a ? [['accessibility', '&#9672;', 'Accessibility', a11yFails ? `<span class="nav-badge" style="background:var(--critical-bg);color:var(--critical);">${a11yFails}</span>` : `<span class="nav-badge" style="background:var(--pass-bg);color:var(--pass);">${a.result === 'pass' ? '✓' : '!'}</span>`]] : []),
    ['checks', '&#10003;', 'Checks passed', ''],
  ];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Design Evaluation Report — ${esc(name)}</title>
<style>${SHELL_CSS}${EXTRA_CSS}</style>
<noscript><style>.section{display:block!important}.finding-body{display:block!important}</style></noscript>
</head><body>
<div id="mainApp">
  <div class="topbar">
    <div class="topbar-left">
      ${icon ? `<img class="logo" src="${icon}" alt="Power Apps" />` : ''}
      <div>
        <div class="topbar-title">Design Evaluation Report · Mobile app</div>
        <div class="topbar-sub">${esc(name)}</div>
      </div>
    </div>
  </div>
  <div class="layout">
    <div class="sidebar">
      ${nav.map(([id, glyph, label, badge], n) => `<button class="nav-btn${n === 0 ? ' active' : ''}" data-tab="${id}"><span class="nav-icon">${glyph}</span> ${label}${badge}</button>`).join('\n      ')}
    </div>
    <div class="content">
${overviewTab(grade, cat, name)}
${screensTab(grade)}
${issuesTab(grade, cat)}
${accessibilityTab(a)}
${checksTab(passed, cat)}
    </div>
  </div>
</div>
<footer style="position:fixed;bottom:0;left:0;right:0;text-align:center;padding:10px;font-size:12px;color:#605e5c;border-top:1px solid #c8c6c4;background:#ffffff;z-index:100;">AI-generated content may be incorrect</footer>
<script>${SCRIPT}</script>
</body></html>`;
}

module.exports = { render, EXTRA_CSS };
