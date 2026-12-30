'use strict';

// Platform fit: requested AI summaries are planned (create-site) or integrated (add-ai-webapi) through the
// Power Pages APIs; hand-built summaries are flagged. One small project per situation.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { analyzePlatformFit, requestsIn, stripComments } = require('../lib/design-grade/platform-fit');

function project(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-fit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const all = { 'powerpages.config.json': '{"siteName":"Contoso Help","compiledPath":"dist","defaultLandingPage":"index.html"}', 'package.json': '{"dependencies":{"react":"19.0.0"}}', ...files };
  for (const [rel, text] of Object.entries(all)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return root;
}

const plan = (pagesText) => `<!doctype html><html lang="en"><head><title>Plan</title></head><body><h1>Plan</h1><script>const PAGES_DATA = ${JSON.stringify([{ name: 'Case detail', route: '/cases/:id', description: pagesText }])};</script><p>${pagesText}</p></body></html>`;
const PICKED = 'Case details and history. Reserved slot for an AI summary card; populated later by /add-ai-webapi. The page ships without AI.';
const SLOT = 'export default function CaseDetail() {\n  return (<main>\n    <h1>Case</h1>\n    {/* POWERPAGES:AI-SLOT kind=data-summarization */}\n  </main>);\n}\n';
const SERVICE = "const token = await (await fetch('/_layout/tokenhtml')).text();\nexport async function summarizeCase(id) {\n  return fetch(`/_api/summarization/data/v1.0/incidents(${id})?$select=description,title`, { method: 'POST', headers: { __RequestVerificationToken: token, 'OData-Version': '4.0', 'OData-MaxVersion': '4.0' } });\n}\n";
const ENABLE = 'id: 11111111-1111-1111-1111-111111111111\nname: Summarization/Data/Enable\nvalue: true\n';
const ids = (r) => r.findings.map((f) => f.id).sort();

test('requests are read from sentences that ask for an AI summary; negations and list search do not count', () => {
  const kinds = (t) => requestsIn(t, 'x').map((r) => r.kind);
  assert.deepEqual(kinds('Add an AI summary of each support case on the case page.'), ['data-summarization']);
  assert.deepEqual(kinds('Search summary on site-wide search.'), ['search-summary']);
  assert.deepEqual(kinds('Reserved slot for an AI summary card; populated later by /add-ai-webapi.'), ['data-summarization']);
  assert.deepEqual(kinds('No actual authentication, self-registration, AI integration, or external data calls are included.'), []);
  assert.deepEqual(kinds('We do not need AI summaries.'), []);
  assert.deepEqual(kinds('My cases: own-case counts, search, status filtering and case links.'), []);
  assert.deepEqual(kinds('Project title, summary, and amount.'), []);
  assert.match(stripComments('a {/* AI summary */} b // AI summary\nc'), /^a\s+b\s+\nc$/);
});

test('not requested: ordinary search and filtering is not a request, so there is nothing to check', (t) => {
  const r = analyzePlatformFit(project(t, {
    'docs/business-requirements.md': '# Help\n\n- Public help center with search and category filters.\n- No AI integration.\n',
    'src/pages/Home.tsx': 'export const Home = () => <input placeholder="Search articles" />;\n',
  }));
  assert.equal(r.result, 'not-requested');
  assert.deepEqual(r.findings, []);
});

test('create-site finished: a picked AI summary with its reserved slot passes', (t) => {
  const r = analyzePlatformFit(project(t, { 'docs/create-site-plan.html': plan(PICKED), 'src/pages/CaseDetail.tsx': SLOT }));
  assert.equal(r.result, 'pass');
  assert.equal(r.stage, 'created');
  assert.deepEqual(r.requested.map((x) => x.kind), ['data-summarization']);
  assert.match(r.summary, /planned with a reserved slot; run \/add-ai-webapi/);
  assert.ok(r.notes.some((n) => /preview/.test(n)));
});

test('create-site finished: a picked summary without its slot is minor (PF-01)', (t) => {
  const r = analyzePlatformFit(project(t, { 'docs/create-site-plan.html': plan(PICKED), 'src/pages/CaseDetail.tsx': 'export default () => <h1>Case</h1>;\n' }));
  assert.deepEqual(ids(r), ['PF-01']);
  assert.equal(r.findings[0].severity, 'minor');
  assert.equal(r.result, 'issues');
});

test('create-site finished: requirements ask for a summary but the plan dropped it (PF-01 and PF-02, both minor)', (t) => {
  const r = analyzePlatformFit(project(t, {
    'docs/business-requirements.md': 'Agents and customers want an AI summary of each support case.\nAdd a search summary to the knowledge base search.\n',
    'docs/create-site-plan.html': plan('Case details and history.'),
    'src/pages/CaseDetail.tsx': 'export default () => <h1>Case</h1>;\n',
  }));
  assert.deepEqual(ids(r), ['PF-01', 'PF-01', 'PF-02', 'PF-02']);
  assert.ok(r.findings.every((f) => f.severity === 'minor'));
  assert.deepEqual(r.requested.map((x) => x.kind).sort(), ['data-summarization', 'search-summary']);
});

test('after /add-ai-webapi: a correct data summarization integration passes', (t) => {
  const r = analyzePlatformFit(project(t, {
    'docs/create-site-plan.html': plan(PICKED),
    'src/services/aiSummaryService.ts': SERVICE,
    '.powerpages-site/site-settings/Summarization-Data-Enable.sitesetting.yml': ENABLE,
  }));
  assert.equal(r.stage, 'integrated');
  assert.equal(r.result, 'pass', JSON.stringify(r.findings));
  assert.match(r.summary, /integrated through the Power Pages API/);
});

test('after /add-ai-webapi: a requested summary that was not wired in, a missing token, and a switched-off setting are minor', (t) => {
  const r = analyzePlatformFit(project(t, {
    'docs/create-site-plan.html': plan(`${PICKED} Search summary on site-wide search.`),
    'src/services/aiSummaryService.ts': SERVICE.replace(/__RequestVerificationToken/g, 'Authorization'),
    '.powerpages-site/site-settings/Summarization-Data-Enable.sitesetting.yml': ENABLE.replace('true', 'false'),
  }));
  assert.deepEqual(ids(r), ['PF-03', 'PF-04', 'PF-05']);
  assert.equal(r.findings.find((f) => f.id === 'PF-03').kind, 'search-summary');
  assert.ok(r.findings.every((f) => f.severity === 'minor'));
  assert.equal(r.result, 'issues');
});

test('built from scratch: a browser call to an outside AI service is major (PF-10)', (t) => {
  const r = analyzePlatformFit(project(t, {
    'docs/create-site-plan.html': plan(PICKED),
    'src/services/summary.ts': "// summarise with OpenAI\nexport const summarize = (text) => fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer sk-demo' }, body: JSON.stringify({ text }) });\n",
    'package.json': '{"dependencies":{"react":"19.0.0","openai":"4.0.0"}}',
  }));
  assert.ok(ids(r).includes('PF-10'));
  const f = r.findings.find((x) => x.id === 'PF-10');
  assert.equal(f.severity, 'major');
  assert.deepEqual(f.evidence.map((e) => e.file), ['src/services/summary.ts'], 'the package is listed but this code calls the service with fetch');
  assert.equal(r.result, 'fail');
});

test('an outside AI package counts only when the site code imports it (PF-10)', (t) => {
  const unused = analyzePlatformFit(project(t, {
    'src/pages/Home.tsx': 'export default () => <h1>Contoso Help</h1>;\n',
    'package.json': '{"dependencies":{"react":"19.0.0"},"devDependencies":{"openai":"4.0.0"}}',
  }));
  assert.ok(!ids(unused).includes('PF-10'), 'a package nothing imports sends nothing anywhere');
  assert.deepEqual(unused.signals.unusedAiPackages, ['openai']);
  const used = analyzePlatformFit(project(t, {
    'src/services/summary.ts': "import OpenAI from 'openai';\nexport const client = new OpenAI({ dangerouslyAllowBrowser: true });\n",
    'package.json': '{"dependencies":{"react":"19.0.0","openai":"4.0.0"}}',
  }));
  assert.deepEqual(used.findings.find((x) => x.id === 'PF-10').evidence.map((e) => e.text), ['dependency "openai", imported by the site code']);
});

test('built from scratch: "AI summary" text that no AI produces is major (PF-11); an honest empty state is not', (t) => {
  const fake = analyzePlatformFit(project(t, {
    'src/pages/CaseDetail.tsx': 'export default () => (<section>\n  <h2>AI summary</h2>\n  <p>This case is about a billing error and is nearly resolved.</p>\n</section>);\n',
  }));
  assert.deepEqual(ids(fake), ['PF-11']);
  assert.equal(fake.findings[0].severity, 'major');
  assert.equal(fake.findings[0].evidence[0].line, 2);
  const honest = analyzePlatformFit(project(t, {
    'src/pages/CaseDetail.tsx': 'export default () => <p>AI summaries are not available yet.</p>;\n// AI summary goes here later\n',
  }));
  assert.equal(honest.result, 'not-requested');
  const multiline = analyzePlatformFit(project(t, {
    'src/pages/CaseDetail.tsx': 'export default () => (<section>\n  <h2>AI summary</h2>\n  <p>Not available yet.</p>\n</section>);\n',
  }));
  assert.deepEqual(ids(multiline), [], 'an honest empty state on the line after its heading is not made-up content');
});

test('platform-fit findings are regular issues in existing design areas: listed under Issues, counted, and scored', (t) => {
  const { page } = require('./design-grade-synthetic');
  const { buildGrade } = require('../lib/design-grade/grade');
  const { render } = require('../lib/design-grade/render-report');
  const { judgmentIds } = require('../lib/design-grade/catalog');
  const evidence = { baseUrl: 'http://x', viewports: { desktop: {}, mobile: {} }, pages: [page()] };
  const judged = { candidates: {}, pages: { '/': Object.fromEntries(judgmentIds().map((id) => [id, { result: 'pass' }])) } };
  const clean = buildGrade(evidence, judged, {});
  assert.equal(clean.verdict.verdict, 'Ready');

  const slotMissing = buildGrade(evidence, judged, { platformFit: analyzePlatformFit(project(t, { 'docs/create-site-plan.html': plan(PICKED), 'src/pages/CaseDetail.tsx': 'export default () => <h1>Case</h1>;\n' })) });
  const pf01 = slotMissing.issues.find((i) => i.key === 'PF-01:data-summarization');
  assert.ok(pf01, 'listed among the issues');
  assert.deepEqual([pf01.severity, pf01.dimension, pf01.category], ['minor', 'UX', 'usability'], 'an existing design area and category');
  assert.equal(slotMissing.verdict.verdict, 'Ready', 'a minor finding does not block');
  assert.equal(slotMissing.categories.find((c) => c.id === 'usability').counts.minor, 1, 'counted in its category');
  const html = render(slotMissing);
  assert.doesNotMatch(html, /data-tab="platform"|id="tab-platform"|<h3>Platform fit<\/h3>/, 'no separate tab or overview card');
  assert.match(html, /<div class="finding-card" id="issue-PF-01:data-summarization" data-filters="all minor cat-usability">/);
  assert.match(html, /<th>File<\/th><th>Detail<\/th>/, 'source issues list files, not pages');
  assert.match(html, /found in the site files/);

  const outside = buildGrade(evidence, judged, { platformFit: analyzePlatformFit(project(t, { 'src/services/summary.ts': "export const s = (t) => fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', body: t });\n" })) });
  const pf10 = outside.issues.find((i) => i.key === 'PF-10');
  assert.deepEqual([pf10.severity, pf10.category], ['major', 'message'], 'trust & proof, in Message & Persuasion');
  assert.equal(outside.verdict.verdict, 'Not ready', 'a major platform-fit issue blocks like any major issue');
  assert.ok(outside.categories.find((c) => c.id === 'message').score < 5);
});
