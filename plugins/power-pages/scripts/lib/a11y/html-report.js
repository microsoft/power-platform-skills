'use strict';

// Self-contained, WCAG 2.2 AA-compliant HTML report generator for accessibility audits.
//
// Zero external dependencies (no CDN fonts/scripts/CSS) so the file opens offline and
// works behind strict enterprise proxies. All dynamic values from the audited site
// (URLs, selectors, HTML snippets, summaries) are strictly HTML-escaped.

const { isBlocking } = require('./report');
const { QUICKREF, criteriaRefs, criterionRef } = require('./wcag-quickref');

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function bucketOf(finding) {
  if (finding.kind === 'needsReview' || finding.heuristic) return 'verify';
  if (finding.bestPractice) return 'best-practice';
  if (isBlocking(finding)) return 'must-fix';
  return 'should-fix';
}

const BUCKET_META = {
  'must-fix': { label: 'Must fix', order: 0 },
  'should-fix': { label: 'Should fix', order: 1 },
  verify: { label: 'Verify', order: 2 },
  'best-practice': { label: 'Best practice', order: 3 },
};

function renderHtmlReport(report) {
  const s = report.summary || {};
  const allFindings = [
    ...(report.violations || []),
    ...(report.needsReview || []),
  ].map((f) => ({ ...f, bucket: bucketOf(f) }));

  const counts = { 'must-fix': 0, 'should-fix': 0, verify: 0, 'best-practice': 0 };
  for (const f of allFindings) counts[f.bucket]++;

  // Every criterion links to its entry in the W3C WCAG 2.2 A/AA quick reference, the
  // audit's source of truth. Older reports without wcagReference/wcagRefs fall back to
  // the same table, so the links are identical either way.
  const reference = report.wcagReference && report.wcagReference.url ? report.wcagReference : QUICKREF;
  const refsOf = (f) => (Array.isArray(f.wcagRefs) ? f.wcagRefs : criteriaRefs(f.wcag));
  const extLink = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
  const wcagTags = [...new Set(allFindings.flatMap((f) => f.wcag || []))].sort();
  const gaps = [
    ...(report.pages || []).filter((p) => p.error || (p.checkErrors && p.checkErrors.length)).map((p) => ({
      where: `${p.route} (${p.viewport})`,
      reason: p.error || p.checkErrors.map((e) => `${e.check}: ${e.message || e.error || 'unknown error'}`).join('; '),
    })),
    ...(report.states || []).filter((st) => st.error || (st.checkErrors && st.checkErrors.length)).map((st) => ({
      where: `State "${st.label}" on ${st.route} (${st.viewport})`,
      reason: st.error || st.checkErrors.map((e) => `${e.check}: ${e.message || e.error || 'unknown error'}`).join('; '),
    })),
  ];

  const diffHtml = report.diff ? `
    <section class="diff-banner" aria-label="Baseline comparison">
      <strong>Baseline delta:</strong>
      <span class="pill pill-pass">${esc(report.diff.summary.fixed)} fixed</span>
      <span class="pill pill-warn">${esc(report.diff.summary.remaining)} remaining</span>
      <span class="pill pill-fail">${esc(report.diff.summary.regressed)} regressed</span>
      ${report.diff.summary.unverified ? `<span class="pill pill-info">${esc(report.diff.summary.unverified)} unverified</span>` : ''}
    </section>` : '';

  const cardsHtml = allFindings
    .sort((a, b) => (BUCKET_META[a.bucket].order - BUCKET_META[b.bucket].order) || a.id.localeCompare(b.id))
    .map((f) => {
      const nodes = f.nodes || [];
      const runtimeCount = nodes.filter((n) => n.runtimeOwned).length;
      const wcagList = (f.wcag || []).join(',');
      const refs = refsOf(f);
      const refsHtml = refs.length
        ? `<p class="wcag-refs"><strong>WCAG 2.2:</strong> ${refs.map((r) => extLink(r.url, `${esc(r.sc)} ${esc(r.name)} (Level ${esc(r.level)})`)).join(', ')}</p>`
        : `<p class="wcag-refs">Best practice: not a WCAG 2.2 Level A or AA success criterion in the ${extLink(reference.url, 'W3C quick reference')}.</p>`;
      // Criterion guidance comes from the quick reference above. A tool's own rule page
      // (axe's helpUrl) is shown only as detection detail, never instead of it.
      const toolHelp = f.helpUrl && !String(f.helpUrl).startsWith(reference.url);
      const searchText = `${f.id} ${f.description || ''} ${wcagList} ${nodes.map((n) => n.target).join(' ')}`.toLowerCase();
      const occRows = nodes.map((n) => {
        const where = (n.occurrences || [])
          .map((o) => `${o.route} (${o.viewport}${o.state ? `, ${o.state}` : ''})`)
          .join(', ');
        return `
          <div class="node-item">
            <div class="node-head">
              <code class="selector">${esc(n.target)}</code>
              ${n.runtimeOwned ? '<span class="badge badge-runtime">Power Pages runtime</span>' : ''}
              <button type="button" class="copy-btn" data-copy="${esc(n.target)}" aria-label="Copy selector ${esc(n.target)}">Copy</button>
            </div>
            ${n.summary ? `<p class="node-summary">${esc(n.summary)}</p>` : ''}
            <p class="node-where"><strong>Where:</strong> ${esc(where || '(page)')}</p>
          </div>`;
      }).join('');

      return `
        <details class="finding-card" data-bucket="${esc(f.bucket)}" data-wcag="${esc(wcagList)}" data-search="${esc(searchText)}"${f.bucket === 'must-fix' ? ' open' : ''}>
          <summary>
            <span class="badge badge-${esc(f.bucket)}">${esc(BUCKET_META[f.bucket].label)}</span>
            <span class="badge badge-impact-${esc(f.impact || 'moderate')}">${esc(f.impact || 'moderate')}</span>
            <strong class="rule-id">${esc(f.id)}</strong>
            ${(f.wcag || []).map((w) => `<span class="badge badge-wcag">WCAG ${esc(w)}</span>`).join('')}
            ${runtimeCount > 0 ? '<span class="badge badge-runtime">Runtime-owned</span>' : ''}
            <span class="node-count">${nodes.length} element${nodes.length === 1 ? '' : 's'}</span>
          </summary>
          <div class="finding-body">
            <p>${esc(f.description || '')}</p>
            ${refsHtml}
            ${toolHelp ? `<p>${extLink(f.helpUrl, `How the tool detects ${esc(f.id)}`)}</p>` : ''}
            ${occRows}
          </div>
        </details>`;
    }).join('');

  const gapsHtml = gaps.length ? `
    <section aria-labelledby="gaps-heading">
      <h2 id="gaps-heading">Coverage gaps (${gaps.length})</h2>
      <table>
        <thead><tr><th scope="col">Page or state</th><th scope="col">Reason</th></tr></thead>
        <tbody>
          ${gaps.map((g) => `<tr><td>${esc(g.where)}</td><td>${esc(g.reason)}</td></tr>`).join('')}
        </tbody>
      </table>
    </section>` : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Accessibility audit — ${esc(report.baseUrl || 'Power Pages site')}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #ffffff; --surface: #f6f8fa; --border: #d0d7de; --text: #1f2328; --muted: #59636e;
      --accent: #0969da; --fail: #cf222e; --warn: #9a6700; --pass: #1a7f37; --runtime: #8250df;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0d1117; --surface: #161b22; --border: #30363d; --text: #e6edf3; --muted: #8b949e;
        --accent: #58a6ff; --fail: #f85149; --warn: #d29922; --pass: #3fb950; --runtime: #a371f7;
      }
    }
    * { box-sizing: border-box; }
    body { margin: 0; font: 16px/1.5 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); }
    .skip-link { position: absolute; left: -9999px; top: 0; background: var(--accent); color: #fff; padding: 8px 12px; z-index: 100; }
    .skip-link:focus { left: 8px; top: 8px; }
    header, main, footer { max-width: 1100px; margin: 0 auto; padding: 16px; }
    header { border-bottom: 1px solid var(--border); }
    h1 { margin: 0 0 8px; font-size: 1.75rem; overflow-wrap: anywhere; }
    .meta { color: var(--muted); font-size: 0.9rem; margin: 0; }
    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; margin: 16px 0; }
    .kpi { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 12px; }
    .kpi-value { font-size: 1.5rem; font-weight: 700; display: block; }
    .kpi-label { font-size: 0.85rem; color: var(--muted); }
    .diff-banner { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 12px; margin-bottom: 16px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .pill, .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.8rem; font-weight: 600; border: 1px solid currentColor; }
    .pill-pass, .badge-best-practice { color: var(--pass); }
    .pill-warn, .badge-should-fix, .badge-verify { color: var(--warn); }
    .pill-fail, .badge-must-fix, .badge-impact-critical, .badge-impact-serious { color: var(--fail); }
    .pill-info { color: var(--muted); }
    .badge-impact-moderate, .badge-impact-minor { color: var(--muted); }
    .badge-wcag { color: var(--accent); }
    .badge-runtime { color: var(--runtime); }
    .controls { display: flex; flex-wrap: wrap; gap: 8px; margin: 16px 0; align-items: center; }
    .controls button, .controls select, .controls input { font: inherit; padding: 6px 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--text); }
    .controls button[aria-pressed="true"] { background: var(--accent); color: #fff; border-color: var(--accent); }
    .controls input { flex: 1 1 200px; min-width: 0; }
    button:focus-visible, a:focus-visible, summary:focus-visible, input:focus-visible, select:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
    .finding-card { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 12px; background: var(--surface); }
    .finding-card summary { cursor: pointer; padding: 12px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .node-count { margin-left: auto; color: var(--muted); font-size: 0.85rem; }
    .finding-body { padding: 0 12px 12px; border-top: 1px solid var(--border); }
    .node-item { margin-top: 10px; padding: 10px; background: var(--bg); border: 1px solid var(--border); border-radius: 6px; }
    .node-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .selector { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 0.85rem; overflow-wrap: anywhere; }
    .copy-btn { margin-left: auto; font-size: 0.8rem; padding: 3px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); cursor: pointer; }
    .node-summary, .node-where { margin: 6px 0 0; font-size: 0.9rem; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { text-align: left; padding: 8px; border: 1px solid var(--border); overflow-wrap: anywhere; }
    th { background: var(--surface); }
    .empty { color: var(--muted); font-style: italic; }
    @media (forced-colors: active) {
      .kpi, .finding-card, .node-item, .controls button { border: 1px solid CanvasText; }
      .controls button[aria-pressed="true"] { background: Highlight; color: HighlightText; }
    }
  </style>
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to main content</a>
  <header>
    <h1>Accessibility audit: ${esc(report.baseUrl || 'Power Pages site')}</h1>
    <p class="meta">
      Audited ${esc(report.finishedAt || '')} &middot;
      Viewports: ${esc((report.viewports || []).join(', '))} &middot;
      Checks: ${esc((report.checks || []).join(', '))} &middot;
      Standard: ${extLink(reference.url, `WCAG ${esc(reference.version || '2.2')} Level A and AA (W3C quick reference)`)}
      ${report.signedIn ? ' &middot; Signed-in session' : ''}
    </p>
  </header>
  <main id="main-content">
    <section class="kpis" aria-label="Audit summary">
      <div class="kpi"><span class="kpi-value">${counts['must-fix']}</span><span class="kpi-label">Must fix</span></div>
      <div class="kpi"><span class="kpi-value">${counts['should-fix']}</span><span class="kpi-label">Should fix</span></div>
      <div class="kpi"><span class="kpi-value">${counts.verify}</span><span class="kpi-label">Verify</span></div>
      <div class="kpi"><span class="kpi-value">${counts['best-practice']}</span><span class="kpi-label">Best practice</span></div>
      <div class="kpi"><span class="kpi-value">${esc(s.pagesAudited || 0)}</span><span class="kpi-label">Pages audited</span></div>
      <div class="kpi"><span class="kpi-value">${esc(s.statesAudited || 0)}</span><span class="kpi-label">States audited</span></div>
    </section>
    ${diffHtml}
    <section aria-labelledby="findings-heading">
      <h2 id="findings-heading">Findings (${allFindings.length})</h2>
      <div class="controls" role="region" aria-label="Filter findings">
        <button type="button" data-filter="all" aria-pressed="true">All (${allFindings.length})</button>
        <button type="button" data-filter="must-fix" aria-pressed="false">Must fix (${counts['must-fix']})</button>
        <button type="button" data-filter="should-fix" aria-pressed="false">Should fix (${counts['should-fix']})</button>
        <button type="button" data-filter="verify" aria-pressed="false">Verify (${counts.verify})</button>
        <button type="button" data-filter="best-practice" aria-pressed="false">Best practice (${counts['best-practice']})</button>
        <label for="wcag-select" class="sr-only" style="position:absolute;left:-9999px">Filter by WCAG criterion</label>
        <select id="wcag-select" aria-label="Filter by WCAG criterion">
          <option value="">All WCAG criteria</option>
          ${wcagTags.map((w) => { const r = criterionRef(w); return `<option value="${esc(w)}">WCAG ${esc(w)}${r ? ` ${esc(r.name)}` : ''}</option>`; }).join('')}
        </select>
        <label for="search-input" style="position:absolute;left:-9999px">Search findings</label>
        <input id="search-input" type="search" placeholder="Filter by rule, selector, or text...">
      </div>
      <div id="findings-list">
        ${cardsHtml || '<p class="empty">No automated accessibility issues found.</p>'}
      </div>
    </section>
    ${gapsHtml}
  </main>
  <footer>
    <p class="meta">Generated by Power Pages <code>/audit-accessibility</code>. Automated checks cover part of WCAG 2.2 Level A and AA; complete manual keyboard and screen-reader checks before sign-off. Criteria and guidance: ${extLink(reference.url, `${esc(reference.title || QUICKREF.title)}, WCAG ${esc(reference.version || '2.2')} Levels A and AA`)}.</p>
  </footer>
  <script>
    (function () {
      var bucket = 'all';
      var cards = Array.prototype.slice.call(document.querySelectorAll('.finding-card'));
      var buttons = Array.prototype.slice.call(document.querySelectorAll('[data-filter]'));
      var wcagSelect = document.getElementById('wcag-select');
      var searchInput = document.getElementById('search-input');
      function apply() {
        var wcag = wcagSelect ? wcagSelect.value : '';
        var q = searchInput ? searchInput.value.trim().toLowerCase() : '';
        cards.forEach(function (c) {
          var okBucket = bucket === 'all' || c.dataset.bucket === bucket;
          var okWcag = !wcag || (c.dataset.wcag || '').split(',').indexOf(wcag) !== -1;
          var okSearch = !q || (c.dataset.search || '').indexOf(q) !== -1;
          c.hidden = !(okBucket && okWcag && okSearch);
        });
      }
      buttons.forEach(function (b) {
        b.addEventListener('click', function () {
          bucket = b.dataset.filter;
          buttons.forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
          apply();
        });
      });
      if (wcagSelect) wcagSelect.addEventListener('change', apply);
      if (searchInput) searchInput.addEventListener('input', apply);
      document.addEventListener('click', function (e) {
        var btn = e.target.closest && e.target.closest('.copy-btn');
        if (!btn || !navigator.clipboard) return;
        navigator.clipboard.writeText(btn.dataset.copy || '').then(function () {
          var prev = btn.textContent;
          btn.textContent = 'Copied';
          setTimeout(function () { btn.textContent = prev; }, 1200);
        }).catch(function () {});
      });
    })();
  </script>
</body>
</html>`;
}

module.exports = { bucketOf, esc, renderHtmlReport };
