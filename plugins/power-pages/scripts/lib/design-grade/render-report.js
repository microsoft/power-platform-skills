'use strict';

// Renders a grade into an HTML report placed next to its screenshots (referenced relatively).
// Layout and styling follow the audit-permissions report (top bar, sidebar tabs, stat cards, expandable issue cards)
// through the shared SHELL_CSS; the design-specific additions are in EXTRA_CSS.

const fs = require('fs');
const path = require('path');
const { loadCatalog, measuredAllowed, judgmentIds, profileOf } = require('./catalog');
const { formatTokens, activeDurationMs } = require('./run-info');
const { SHELL_CSS } = require('./report-shell');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const VERDICT_COLOR = { 'Not ready': 'var(--critical)', Incomplete: 'var(--warning)', Ready: 'var(--pass)', 'First impression fails': 'var(--critical)', 'First impression passes': 'var(--pass)' };
const A11Y_RESULT = { fail: ['var(--critical)', 'Fails'], incomplete: ['var(--warning)', 'Incomplete'], pass: ['var(--pass)', 'Passes automated checks'] };
// The /audit-accessibility statuses for a success criterion (lib/a11y/wcag-coverage.js).
const A11Y_STATUS = {
  failed: 'severity-major',
  review: 'severity-minor',
  incomplete: 'severity-minor',
  'not-tested': 'severity-info',
  'no-failures': 'severity-pass',
  manual: 'severity-info',
};
// The /audit-accessibility groups (lib/a11y/review-data.js).
const A11Y_GROUPS = [
  ['must-fix', 'Must fix', 'severity-major'],
  ['should-fix', 'Should fix', 'severity-minor'],
  ['verify', 'Verify', 'severity-info'],
];

const ICON_PATH = path.join(__dirname, '..', '..', '..', 'skills', 'create-site', 'assets', 'shared', 'power-pages-icon.png');
let iconCache;
// The logo is embedded so the report also displays correctly when copied or opened away from the plugin.
function iconDataUri() {
  if (iconCache === undefined) {
    try { iconCache = `data:image/png;base64,${fs.readFileSync(ICON_PATH).toString('base64')}`; } catch { iconCache = null; }
  }
  return iconCache;
}

const fmt = (s) => (s == null ? '—' : s.toFixed(2));
const scoreColor = (s) => (s == null ? 'var(--text-dim)' : s >= 4.5 ? 'var(--pass)' : s >= 3.5 ? 'var(--accent)' : s >= 2.5 ? 'var(--warning)' : 'var(--critical)');
const sevBadge = (i) => `<span class="severity severity-${i.severity === 'major' ? 'major' : 'minor'}">${esc(i.severity)}</span>`;
const VERDICT_TEXT = {
  'Not ready': 'At least one major issue must be fixed before the site ships.',
  Incomplete: 'No major issue was found, but some pages, screen sizes, or checks could not be evaluated, so the site cannot be called ready.',
  Ready: 'No major issues; the minor issues are optional polish.',
  'First impression fails': 'A major problem on the start page\'s first screens.',
  'First impression passes': 'No major problem on the start page\'s first screens. This is not a full review.',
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
  if (v === 'Incomplete') return `Incomplete because ${(grade.coverage.gaps || []).length || grade.coverage.pagesFailed.length} part(s) of the evaluation could not run.`;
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
.page-card .shots-row img{max-height:300px;}
.passed-grid{columns:2;font-size:13px;}.passed-grid div{break-inside:avoid;margin-bottom:12px;}
.passed-grid ul{list-style:none;}.passed-grid li{padding:2px 0;}
.inv-table td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;}
.criteria-row.hidden{display:none;}
.finding-card:target{box-shadow:var(--shadow-8);}
button.finding-header{width:100%;background:none;border:0;font:inherit;color:inherit;text-align:left;}
.finding-header:focus-visible,.nav-btn:focus-visible,.filter-btn:focus-visible{outline:2px solid var(--accent);outline-offset:-2px;}
@media(max-width:900px){.cat-grid,.stats-grid.three{grid-template-columns:1fr;}.passed-grid{columns:1;}}
/* The shared shell hides the sidebar on small screens; here it becomes a scrollable row of tabs instead. */
@media(max-width:768px){
  .layout{flex-direction:column;}
  .sidebar{display:flex;width:auto;overflow-x:auto;padding:0;border-right:0;border-bottom:1px solid var(--border);position:sticky;top:0;z-index:5;}
  .nav-btn{width:auto;flex-shrink:0;white-space:nowrap;padding:12px 14px;border-left:0;border-bottom:2px solid transparent;}
  .nav-btn.active{border-bottom-color:var(--accent);}
  .nav-badge{position:static;}
}
@media print{.sidebar,.filter-bar,.expand-all,footer{display:none!important;}.section{display:block!important;}.finding-body{display:block!important;}}
`;

function instancesTable(rows) {
  if (!rows.length) return '';
  return `<table class="inv-table"><thead><tr><th>Page</th><th>Element</th><th>Detail</th></tr></thead><tbody>${rows.map((x) => `<tr><td style="white-space:nowrap">${esc(x.page)}</td><td><code>${esc(x.element)}</code></td><td>${esc(x.detail)}</td></tr>`).join('')}</tbody></table>`;
}

function sourceTable(rows) {
  if (!rows.length) return '';
  return `<table class="inv-table"><thead><tr><th>File</th><th>Detail</th></tr></thead><tbody>${rows.map((x) => `<tr><td style="white-space:nowrap"><code>${esc(x.selector)}</code></td><td>${esc(x.detail)}</td></tr>`).join('')}</tbody></table>`;
}

function issueCard(i, cat) {
  const dim = cat.dimensions[i.dimension];
  const category = cat.categories.find((c) => c.dimensions.includes(i.dimension));
  const how = i.detection === 'auto' ? 'measured' : i.detection === 'derived' ? 'combined from other checks' : i.detection === 'source' ? 'found in the site files' : 'visual review';
  const fromSource = i.detection === 'source';
  const shots = (i.screenshots || []).map((s) => `<figure><a href="${esc(s.path)}" target="_blank" rel="noopener"><img src="${esc(s.path)}" alt="Screenshot of ${esc(s.route)}" loading="lazy"></a><figcaption>${esc(s.route)}</figcaption></figure>`).join('');
  const filters = ['all', i.severity, category ? `cat-${category.id}` : null].filter(Boolean).join(' ');
  return `<div class="finding-card" id="issue-${esc(i.key)}" data-filters="${esc(filters)}">
  <button type="button" class="finding-header" aria-expanded="false" aria-controls="issue-body-${esc(i.key)}">
    ${sevBadge(i)}
    <span class="finding-title">${esc(i.title)}</span>
    <span class="rc rc-upstream">${esc(category ? category.name : dim.name)}</span>
    <span class="finding-table">${esc(i.key)}</span>
    <span class="finding-chevron" aria-hidden="true">&#9654;</span>
  </button>
  <div class="finding-body" id="issue-body-${esc(i.key)}">
    ${i.impact ? `<div class="field-label">What visitors experience</div><div class="impact-block">${esc(i.impact)}</div>` : ''}
    <div class="finding-meta">${i.routes.length ? `Pages: ${i.routes.map((r) => `<code>${esc(r)}</code>`).join(' ')}` : 'Site files'}${i.viewports.length ? ` · ${esc(i.viewports.join(', '))}` : ''}${i.aboveFold ? ' · above the fold' : ''} · ${esc(dim.name)} · effort ${esc(i.effort)}${i.quickWin ? ' · <b>quick win</b>' : ''}${i.uncatalogued ? ' · <i>uncatalogued</i>' : ''} · ${how} · rank #${i.rank}</div>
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

function a11yCard(f, n) {
  const [, label, cls] = A11Y_GROUPS.find(([g]) => g === f.group) || [null, f.group, 'severity-info'];
  return `<div class="finding-card" data-filters="all ${esc(f.group)}">
  <button type="button" class="finding-header" aria-expanded="false" aria-controls="a11y-body-${n}">
    <span class="severity ${cls}">${esc(label)}</span>
    <span class="finding-title">${esc(f.title)}</span>
    <span class="finding-table">${esc(f.impact)} · ${esc(f.criteria.join(', ') || 'WCAG')}</span>
    <span class="finding-chevron" aria-hidden="true">&#9654;</span>
  </button>
  <div class="finding-body" id="a11y-body-${n}">
    <div class="finding-meta">Tested by ${esc(f.source)}${f.rule ? ` · rule <code>${esc(f.rule)}</code>` : ''}${f.kind === 'needsReview' ? ' · axe-core could not decide' : f.heuristic ? ' · possible failure, check the evidence' : ''} · pages ${f.routes.map((r) => `<code>${esc(r)}</code>`).join(' ')} · ${esc(f.viewports.join(', '))} · ${plural(f.count, 'instance')}</div>
    <div class="field-label">Where</div>
    ${instancesTable(f.instances.map((x) => ({ page: `${x.route} ${x.viewport || ''}`, element: x.target, detail: x.detail || '' })))}
    ${f.helpUrl ? `<div class="fix-block"><strong>How to fix:</strong> <a href="${esc(f.helpUrl)}" target="_blank" rel="noopener">${esc(f.helpUrl)}</a></div>` : ''}
  </div>
</div>`;
}

function filterBar(id, entries) {
  return `<div class="filter-bar" id="${id}" style="margin-bottom:0;">${entries.filter((e) => e.count > 0 || e.key === 'all').map((e, n) => `<button class="filter-btn${n === 0 ? ' active' : ''}" data-filter="${esc(e.key)}">${esc(e.label)}<span class="filter-count">${e.count}</span></button>`).join('')}</div>`;
}

function overviewTab(grade, cat, siteName) {
  const a = grade.accessibility;
  const major = grade.counts.major;
  const minor = grade.counts.minor;
  const fixFirst = grade.issues.filter((i) => i.severity === 'major');
  const summary = `${VERDICT_TEXT[grade.verdict.verdict] || ''} The evaluation found ${plural(major, 'major issue')} and ${plural(minor, 'minor issue')} across ${plural(grade.coverage.pagesGraded.length, 'page')}.`;
  const [aColor, aLabel] = a ? A11Y_RESULT[a.result] : [];
  const run = runLine(grade.runInfo);
  return `<div class="section active" id="tab-overview">
  <h2>Design Overview</h2>
  <p class="section-desc">Design evaluation of ${esc(siteName)} · ${plural(grade.coverage.pagesGraded.length, 'page')} at desktop and mobile widths · ${(grade.roles || []).length ? `as ${(grade.roles || []).map((r) => esc(r.name)).join(', ')} · ` : ''}${(grade.tasks || []).length ? `${plural(grade.tasks.length, 'task')} walked through · ` : ''}checklist v${esc(grade.catalogVersion)}${grade.judgmentMode === 'auto-only' ? ' · <b>automated checks only — visual review not performed</b>' : ''}</p>
  <h3>Summary</h3>
  <div class="card" style="line-height:1.75;">${esc(summary)}</div>
  <h3 style="margin-top:18px;">Issues</h3>
  <div class="stats-grid">
    <div class="stat-card"><div class="stat-num" style="color:var(--critical)">${major}</div><div class="stat-label">Major</div></div>
    <div class="stat-card"><div class="stat-num" style="color:var(--warning)">${minor}</div><div class="stat-label">Minor</div></div>
  </div>
  <div class="sev-legend">
    <div><b style="color:var(--critical)">Major</b> &mdash; ${esc(cat.severities.major.definition)} Any major issue makes the site Not ready.</div>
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
  <div class="card" style="padding:0"><table class="inv-table" style="margin:0"><thead><tr><th>Task</th><th>Result</th><th>Effort</th></tr></thead><tbody>${grade.tasks.map((t) => `<tr><td><b>${esc(t.name)}</b>${t.role ? ` <span class="muted">as ${esc(t.role)}</span>` : ''}</td><td>${t.setupError ? '<span class="severity severity-info">not run</span> <span class="muted">could not switch to this user</span>' : t.completed ? `<span class="severity severity-pass">completed</span>${t.back && !t.back.ok ? ' <span class="muted">Back button breaks afterwards</span>' : ''}` : `<span class="severity severity-major">stopped</span> <span class="muted">at step ${t.failedAt}${t.failedStep ? `: ${esc(t.failedStep.label)}` : ''}</span>`}</td><td class="muted">${t.setupError ? '' : `${plural(t.clicks, 'click')}, ${t.inputs} form ${t.inputs === 1 ? 'entry' : 'entries'}, ${plural(t.screens, 'screen')}`}</td></tr>`).join('')}</tbody></table></div>` : ''}
  ${a ? `<h3>Accessibility · ${esc(a.standard)}</h3>
  <div class="card" style="line-height:1.7;"><span style="font-size:18px;font-weight:800;color:${aColor}">${aLabel}</span><br>${esc(a.summary)}<br><span class="muted">${a.groups['must-fix']} must fix · ${a.groups['should-fix']} should fix · ${a.groups.verify} to verify. Same checks as <code>/audit-accessibility</code>. <a href="#tab-accessibility">Details by success criterion</a>. This result does not change the design verdict.</span></div>` : ''}
  ${grade.coverage.pagesFailed.length || (grade.coverage.gaps || []).length || (grade.coverage.notes || []).length ? `<h3>Coverage</h3>
  <div class="card" style="line-height:1.7;">
    ${grade.coverage.pagesFailed.length ? `<div style="color:var(--critical)">Could not grade: ${grade.coverage.pagesFailed.map((p) => `<code>${esc(p.route)}</code> (${esc(p.error)})`).join(', ')}</div>` : ''}
    ${(grade.coverage.gaps || []).length ? `<div>Some evidence could not be collected, so issues in these areas may be missing:</div><ul style="padding-left:20px">${grade.coverage.gaps.map((g) => `<li><code>${esc(g.route)}</code> · ${esc(g.viewport)} · ${esc(g.step)}: ${esc(g.error)}</li>`).join('')}</ul>` : ''}
    ${(grade.coverage.notes || []).length ? `<div class="muted">Limits: ${grade.coverage.notes.map((n) => `<code>${esc(n.route)}</code> ${esc(n.note)}`).join('; ')}</div>` : ''}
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
  <p class="section-desc">${plural(grade.issues.length, 'issue')} — ${grade.counts.major} major, ${grade.counts.minor} minor. Most important first. Open an issue to see the evidence and the fix.</p>
  <div class="sev-legend" style="margin-bottom:14px;">
    <div><b style="color:var(--critical)">Major</b> &mdash; ${esc(cat.severities.major.definition)}</div>
    <div><b style="color:var(--warning)">Minor</b> &mdash; ${esc(cat.severities.minor.definition)}</div>
  </div>
  <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
    ${filterBar('issueFilter', entries)}
    <button type="button" class="filter-btn expand-all" id="expandAllBtn" data-cards="#issuesContainer .finding-card" style="white-space:nowrap;">Expand All</button>
  </div>
  <div id="issuesContainer" style="margin-top:16px;">${grade.issues.map((i) => issueCard(i, cat)).join('\n') || '<div class="card">No issues found.</div>'}</div>
  ${(grade.merged || []).length ? `<h3>Counted once (${grade.merged.length})</h3>
  <p class="section-desc">Findings that describe the same problem as a measured issue on the same page; they are not scored twice.</p>
  <table class="inv-table"><thead><tr><th>Check</th><th>Page</th><th>Same problem as</th><th>Evidence</th></tr></thead><tbody>${grade.merged.map((m) => `<tr><td><code>${esc(m.key)}</code></td><td><code>${esc(m.route)}</code></td><td><a href="#issue-${esc(m.coveredBy)}">${esc(m.coveredBy)}</a></td><td>${esc(m.evidence)}</td></tr>`).join('')}</tbody></table>` : ''}
</div>`;
}

function accessibilityTab(a) {
  if (!a) return '';
  const [aColor, aLabel] = A11Y_RESULT[a.result];
  const byKey = Object.fromEntries(a.findings.concat(a.bestPractice).map((f) => [f.rule, f]));
  const rows = a.criteria.map((c) => `<tr class="criteria-row" data-filters="all ${esc(c.status)}"><td><a href="${esc(c.url)}" target="_blank" rel="noopener"><b>${esc(c.id)}</b></a> ${esc(c.name)}</td><td>${esc(c.level)}</td><td><span class="severity ${A11Y_STATUS[c.status] || 'severity-info'}">${esc(c.statusLabel)}</span>${c.findings.length ? `<div class="muted" style="font-size:11px;margin-top:3px">${c.findings.map((k) => esc((byKey[k] || {}).rule || k)).join(', ')}</div>` : ''}</td><td class="muted">${esc(c.testedBy.join(', ') || 'manual check only')}</td></tr>`).join('');
  const cc = a.criteriaCounts;
  const status = (s) => a.criteria.filter((c) => c.status === s).length;
  return `<div class="section" id="tab-accessibility">
  <h2 id="accessibility">Accessibility — ${esc(a.standard)}</h2>
  <p class="section-desc">The same checks as <code>/audit-accessibility</code>: axe-core${a.engine.axeVersion ? ` ${esc(a.engine.axeVersion)}` : ''} rules plus ${esc(a.checks.filter((c) => !/axe/.test(c)).join(', '))}, on every evaluated page at desktop and mobile width, against all ${cc.total} WCAG 2.2 Level A and AA success criteria. No judge is involved. This result does not change the design verdict. For hidden menus, dialogs, more pages, or signed-in pages, run <code>/audit-accessibility</code>.</p>
  <h3>Result</h3>
  <div style="margin:4px 0 2px;"><span class="verdict-big" style="color:${aColor}">${aLabel}</span></div>
  <div style="font-size:12px;color:var(--text-dim);margin-bottom:10px;">${esc(a.summary)} Fails on any confirmed ${esc(a.failOn.join(' or '))} violation. Automated checks find many but not all failures, so passing them is not a conformance claim.</div>
  <div class="stats-grid">
    <div class="stat-card"><div class="stat-num" style="color:var(--critical)">${a.groups['must-fix']}</div><div class="stat-label">Must fix</div></div>
    <div class="stat-card"><div class="stat-num" style="color:var(--warning)">${a.groups['should-fix']}</div><div class="stat-label">Should fix</div></div>
    <div class="stat-card"><div class="stat-num" style="color:var(--text-dim)">${a.groups.verify}</div><div class="stat-label">Verify</div></div>
    <div class="stat-card"><div class="stat-num" style="color:var(--text-dim)">${a.groups['best-practice']}</div><div class="stat-label">Best practice</div></div>
  </div>
  ${a.coverage.missing.length ? `<div class="card" style="color:var(--warning)">Not checked: ${a.coverage.missing.map(esc).join('; ')}</div>` : ''}
  <h3>Findings (${a.findings.length})</h3>
  ${a.findings.length ? `<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">${filterBar('a11yFilter', [
    { key: 'all', label: 'All', count: a.findings.length },
    ...A11Y_GROUPS.map(([g, label]) => ({ key: g, label, count: a.groups[g] })),
  ])}<button type="button" class="filter-btn expand-all" data-cards="#a11yContainer .finding-card" style="white-space:nowrap;">Expand All</button></div><div id="a11yContainer" style="margin-top:12px;">${a.findings.map(a11yCard).join('\n')}</div>` : '<div class="card">No WCAG findings.</div>'}
  <h3>By success criterion (${cc.total})</h3>
  <p class="section-desc" style="margin-bottom:8px;">${cc.failed} failed · ${cc.review} need review · ${cc['no-failures']} with no automated failures · ${cc.manual} manual check only${cc.incomplete ? ` · ${cc.incomplete} incomplete` : ''}${cc['not-tested'] ? ` · ${cc['not-tested']} not tested` : ''}. Every criterion that did not fail still needs a person to confirm it.</p>
  ${filterBar('criteriaFilter', [
    { key: 'all', label: 'All', count: a.criteria.length },
    { key: 'failed', label: 'Failed', count: status('failed') },
    { key: 'review', label: 'Needs review', count: status('review') },
    { key: 'incomplete', label: 'Incomplete', count: status('incomplete') },
    { key: 'no-failures', label: 'No automated failures', count: status('no-failures') },
    { key: 'manual', label: 'Manual check', count: status('manual') },
  ])}
  <div class="card" style="padding:0;margin-top:12px;"><table class="inv-table" id="criteriaTable" style="margin:0"><thead><tr><th>Success criterion</th><th>Level</th><th>Result</th><th>Tested by</th></tr></thead><tbody>${rows}</tbody></table></div>
  ${a.bestPractice.length ? `<h3>Best practice (${a.bestPractice.length})</h3><p class="section-desc">Recommendations that are not WCAG requirements; they never fail the check.</p><div class="card"><ul style="padding-left:20px;font-size:13px">${a.bestPractice.map((b) => `<li><code>${esc(b.rule)}</code> ${esc(b.title)} — ${esc(b.impact)}, ${plural(b.count, 'instance')} on ${b.routes.map(esc).join(', ')}</li>`).join('')}</ul></div>` : ''}
</div>`;
}

function checksTab(passed, cat) {
  const byDim = cat.categories.map((c) => ({ c, dims: c.dimensions.map((d) => ({ d, items: passed.filter((p) => p.dimension === d) })).filter((x) => x.items.length) })).filter((x) => x.dims.length);
  return `<div class="section" id="tab-checks">
  <h2>Checks passed</h2>
  <p class="section-desc">${plural(passed.length, 'checklist item')} found no problem on any page.</p>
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
    if (head) { setOpen(head.parentElement, !head.parentElement.classList.contains('expanded')); return; }
    var link = e.target.closest('a[href^="#"]');
    if (link && go(link.getAttribute('href').slice(1))) e.preventDefault();
  });
  function setOpen(card, open) {
    card.classList.toggle('expanded', open);
    var head = card.querySelector('.finding-header');
    if (head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function go(id) {
    var el = id && document.getElementById(id);
    if (!el) return false;
    var section = el.classList.contains('section') ? el : el.closest('.section');
    if (section) show(section.id.replace(/^tab-/, ''));
    if (el.classList.contains('finding-card')) setOpen(el, true);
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
  filters('a11yFilter', '#a11yContainer .finding-card');
  filters('criteriaFilter', '#criteriaTable .criteria-row');
  document.querySelectorAll('.expand-all').forEach(function (expand) {
    expand.addEventListener('click', function () {
      var open = expand.textContent === 'Expand All';
      document.querySelectorAll(expand.dataset.cards).forEach(function (c) { setOpen(c, open); });
      expand.textContent = open ? 'Collapse All' : 'Expand All';
    });
  });
  window.addEventListener('hashchange', function () { go(location.hash.slice(1)); });
  if (location.hash) go(location.hash.slice(1));
})();
`;

function render(grade, { siteName } = {}) {
  const cat = loadCatalog();
  const triggered = new Set(grade.issues.map((i) => i.id));
  const profile = grade.profile || 'full';
  const inProfile = (c) => (c.detection === 'auto' ? measuredAllowed(profile)(c.id) : c.detection === 'derived' ? profileOf(profile).scores : grade.judgmentMode === 'full' && judgmentIds(profile).includes(c.id));
  const passed = cat.issues.filter((c) => !triggered.has(c.id) && inProfile(c));
  const name = siteName || grade.siteName || grade.baseUrl;
  const a = grade.accessibility;
  const a11yFails = a ? a.groups['must-fix'] : 0;
  const icon = iconDataUri();
  const nav = [
    ['overview', '&#9673;', 'Overview', ''],
    ['issues', '&#9888;', 'Issues', grade.issues.length ? `<span class="nav-badge" style="background:var(--critical-bg);color:var(--critical);">${grade.issues.length}</span>` : ''],
    ...(a ? [['accessibility', '&#9672;', 'Accessibility', a11yFails ? `<span class="nav-badge" style="background:var(--critical-bg);color:var(--critical);">${a11yFails}</span>` : `<span class="nav-badge" style="background:var(--pass-bg);color:var(--pass);">${a.result === 'pass' ? '✓' : '!'}</span>`]] : []),
    ['checks', '&#10003;', 'Checks passed', ''],
  ];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${profile === 'first-impression' ? 'First-impression check' : 'Design Evaluation Report'} — ${esc(name)}</title>
<style>${SHELL_CSS}${EXTRA_CSS}</style>
<noscript><style>.section{display:block!important}.finding-body{display:block!important}</style></noscript>
</head><body>
<div id="mainApp">
  <div class="topbar">
    <div class="topbar-left">
      ${icon ? `<img class="logo" src="${icon}" alt="Power Pages" />` : ''}
      <div>
        <div class="topbar-title">${profile === 'first-impression' ? 'First-impression Check' : 'Design Evaluation Report'}</div>
        <div class="topbar-sub">${esc(name)}</div>
      </div>
    </div>
  </div>
  <div class="layout">
    <div class="sidebar">
      ${nav.map(([id, glyph, label, badge], n) => `<button type="button" class="nav-btn${n === 0 ? ' active' : ''}" data-tab="${id}"><span class="nav-icon">${glyph}</span> ${label}${badge}</button>`).join('\n      ')}
    </div>
    <div class="content">
${overviewTab(grade, cat, name)}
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
