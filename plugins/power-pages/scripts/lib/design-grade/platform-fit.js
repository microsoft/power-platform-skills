'use strict';

// Platform fit: does the site use the Power Pages platform where the user asked for a platform capability?
// Built from the project's files only (plan, requirements, source, site settings); no browser and no judge, so the
// same project always gives the same result. Reported next to the design grade; it never changes the design verdict.
//
// Rules for the generative-AI summarization APIs (both in preview; /add-ai-webapi integrates them):
//   - Not requested (no AI-summary request in the plan or requirements, no slot, no integration) -> nothing to check.
//     Ordinary search or list filtering is not a request for Search Summary.
//   - Requested and create-site has finished (no integration yet) -> minor if a requested summary has no reserved
//     POWERPAGES:AI-SLOT marker, or the requirements ask for it but the site plan does not carry it.
//   - Requested and /add-ai-webapi has run -> minor if a requested summary does not call the platform API, the calls
//     do not send the security token, or data summarization is not switched on in the site settings.
//   - Built from scratch -> major: an outside AI service called from the browser, or "AI summary" text that no AI produces.

const fs = require('fs');
const path = require('path');

const KINDS = {
  'search-summary': { name: 'Search Summary', api: '/_api/search/v1.0/summary' },
  'data-summarization': { name: 'Data Summarization', api: '/_api/summarization/data/v1.0/' },
};
const SOURCE_EXT = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.vue', '.svelte', '.astro', '.html']);
const MAX_FILES = 2000;
const MAX_BYTES = 1024 * 1024;

const NEGATION = /\b(no|not|without|never|excluded?|excludes|out of scope|isn't|aren't|don't|do not|won't|will not|later|deferred|none for now)\b/i;
const REQUEST_TERMS = {
  'search-summary': /\b(search summar\w*|summar\w* (of )?(the )?search results|generative[- ]ai (site )?search|ai[- ](powered )?search|site search with generative ai|copilot search)\b/i,
  'data-summarization': /\b(data summari[sz]ation|ai[- ](generated )?summar\w*|copilot summar\w*|summari[sz]e (the |each |a |an )?(record|case|ticket|article|application|request|order|item|page)s?\b|record summar\w*|case summar\w*)/i,
};
const MARKER = /POWERPAGES:AI-SLOT\s+kind=(search-summary|data-summarization)/g;
const CSRF = /__RequestVerificationToken/;
const OUTSIDE_AI_HOSTS = /\b(api\.openai\.com|[a-z0-9-]+\.openai\.azure\.com|[a-z0-9-]+\.cognitiveservices\.azure\.com\/openai|generativelanguage\.googleapis\.com|api\.anthropic\.com|api\.cohere\.(ai|com)|api-inference\.huggingface\.co|api\.mistral\.ai|api\.groq\.com|openrouter\.ai\/api)\b/i;
const OUTSIDE_AI_PACKAGES = /^(openai|@azure\/openai|@anthropic-ai\/sdk|@google\/generative-ai|@google\/genai|cohere-ai|@mistralai\/mistralai|groq-sdk|@ai-sdk\/.+|@huggingface\/inference)$/;
const FAKE_LABEL = /\b(ai[- ]generated summar\w*|ai summar(y|ies)|summar(y|ized) by ai|copilot summar(y|ies)|ai insights?)\b/i;
const HONEST_EMPTY = /\b(not available|unavailable|coming soon|disabled|turned off|isn't|is not|will appear|not yet|no summary)\b/i;
// An honest empty state is often on the lines next to its label (a heading, then a paragraph), so nearby lines count.
const HONEST_WINDOW = { before: 2, after: 3 };
const IMPORTS = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;

function walk(dir, out = [], root = dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (out.length >= MAX_FILES) break;
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === 'build' || e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out, root);
    else if (e.isFile() && SOURCE_EXT.has(path.extname(e.name))) out.push(full);
  }
  return out;
}

function read(file) {
  try {
    const st = fs.statSync(file);
    return st.size <= MAX_BYTES ? fs.readFileSync(file, 'utf8') : '';
  } catch { return ''; }
}

const rel = (root, file) => path.relative(root, file).split(path.sep).join('/');

// Removes comments while keeping line numbers, so labels inside comments (including the slot marker) are not UI text.
function stripComments(text) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  return text.replace(/\{\/\*[\s\S]*?\*\/\}/g, blank).replace(/\/\*[\s\S]*?\*\//g, blank).replace(/<!--[\s\S]*?-->/g, blank).replace(/(^|[^:"'`])\/\/[^\n]*/g, (m, p) => p + blank(m.slice(p.length)));
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

function snippet(line) {
  return line.trim().replace(/\s+/g, ' ').slice(0, 140);
}

// Plain text of the plan HTML (its PAGES_DATA descriptions carry the user's AI picks).
function htmlText(html) {
  return html.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\\n/g, '\n');
}

// Sentences (or list items) that ask for an AI summary of a kind; a sentence that negates it does not count.
function requestsIn(text, file) {
  const out = [];
  const pieces = text.split(/(?<=[.!?])\s+|\n+/);
  for (const piece of pieces) {
    for (const [kind, re] of Object.entries(REQUEST_TERMS)) {
      const m = re.exec(piece);
      if (!m) continue;
      if (NEGATION.test(piece) && !/\breserved slot\b/i.test(piece)) continue;
      out.push({ kind, file, text: snippet(piece) });
    }
  }
  return out;
}

function siteSettings(root) {
  const dir = path.join(root, '.powerpages-site', 'site-settings');
  const out = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.sitesetting.yml')); } catch { return out; }
  for (const f of files) {
    const yaml = read(path.join(dir, f));
    const name = (yaml.match(/^name\s*:\s*['"]?([^'"\n]+?)['"]?\s*$/m) || [])[1];
    const value = (yaml.match(/^value\s*:\s*['"]?([^'"\n]*?)['"]?\s*$/m) || [])[1];
    if (name) out.push({ name: name.trim(), value: (value || '').trim(), file: rel(root, path.join(dir, f)) });
  }
  return out;
}

const FIX = {
  slot: ['Add the hidden marker the plan calls for to the target page, for example {/* POWERPAGES:AI-SLOT kind=data-summarization */} in a React component, so /add-ai-webapi can find the insertion point.'],
  plan: ['Record the AI summary in the site plan (the page that carries it and the reserved slot), then add the slot marker to that page.'],
  integrate: ['Run /add-ai-webapi to add the summary through the Power Pages API, with its site settings, Web API permissions, and error states.'],
  csrf: ['Fetch the anti-forgery token from /_layout/tokenhtml and send it as the __RequestVerificationToken header on every summary request (the /add-ai-webapi service does this).'],
  enable: ['Add the Summarization/Data/Enable site setting with the value true (run /add-ai-webapi to create it with the prompt settings).'],
  outside: ['Remove the direct call to the outside AI service and any key from the site code.', 'Use the Power Pages summarization APIs through /add-ai-webapi; they run inside the site\'s sign-in and table permissions.'],
  fake: ['Remove the "AI summary" wording, or produce the summary with the Power Pages summarization APIs through /add-ai-webapi.'],
};

function analyzePlatformFit(projectRoot) {
  const root = path.resolve(projectRoot);
  const findings = [];
  const add = (f) => findings.push(f);

  // What the user asked for: the create-site plan (it lists the AI picks) and requirement documents.
  const plan = path.join(root, 'docs', 'create-site-plan.html');
  const planText = fs.existsSync(plan) ? htmlText(read(plan)) : null;
  const requests = [];
  const planRequests = planText ? requestsIn(planText, 'docs/create-site-plan.html') : [];
  requests.push(...planRequests);
  let docs = [];
  try { docs = fs.readdirSync(path.join(root, 'docs')).filter((f) => /\.(md|txt)$/i.test(f) && /require|brief|spec/i.test(f)); } catch { /* no docs */ }
  for (const f of docs) requests.push(...requestsIn(read(path.join(root, 'docs', f)), `docs/${f}`));

  // What the site does: slot markers, platform API calls, the security token, and hand-built summaries.
  const files = walk(path.join(root, 'src'));
  for (const extra of ['index.html']) if (fs.existsSync(path.join(root, extra))) files.push(path.join(root, extra));
  const markers = [];
  const calls = [];
  let csrf = null;
  const outside = [];
  const labels = [];
  const imported = new Set();
  for (const file of files) {
    const text = read(file);
    if (!text) continue;
    for (const m of text.matchAll(MARKER)) markers.push({ kind: m[1], file: rel(root, file), line: lineOf(text, m.index) });
    for (const [kind, k] of Object.entries(KINDS)) {
      const i = text.indexOf(k.api);
      if (i >= 0) calls.push({ kind, file: rel(root, file), line: lineOf(text, i) });
    }
    if (!csrf && CSRF.test(text)) csrf = rel(root, file);
    const code = stripComments(text);
    const lines = code.split('\n');
    lines.forEach((line, n) => {
      const o = OUTSIDE_AI_HOSTS.exec(line);
      if (o) outside.push({ file: rel(root, file), line: n + 1, text: snippet(text.split('\n')[n]), what: o[1] });
      const near = lines.slice(Math.max(0, n - HONEST_WINDOW.before), n + HONEST_WINDOW.after + 1).join('\n');
      if (FAKE_LABEL.test(line) && !HONEST_EMPTY.test(near)) labels.push({ file: rel(root, file), line: n + 1, text: snippet(text.split('\n')[n]) });
    });
    for (const m of code.matchAll(IMPORTS)) imported.add(m[1]);
  }
  let pkg = {};
  try { pkg = JSON.parse(read(path.join(root, 'package.json')) || '{}'); } catch { pkg = {}; }
  // A listed package alone does not reach visitors; it counts only when the site's code imports it.
  const unusedAiPackages = [];
  for (const dep of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })) {
    if (!OUTSIDE_AI_PACKAGES.test(dep)) continue;
    const used = [...imported].some((spec) => spec === dep || spec.startsWith(`${dep}/`));
    if (used) outside.push({ file: 'package.json', line: null, text: `dependency "${dep}", imported by the site code`, what: dep });
    else unusedAiPackages.push(dep);
  }
  const settings = siteSettings(root);
  const dataEnabled = settings.find((s) => s.name.toLowerCase() === 'summarization/data/enable');
  const summarizationSettings = settings.filter((s) => /^summarization\//i.test(s.name));

  const requested = new Set(requests.map((r) => r.kind));
  for (const m of markers) requested.add(m.kind);
  for (const c of calls) requested.add(c.kind);
  const integrated = calls.length > 0 || summarizationSettings.length > 0;
  const stage = integrated ? 'integrated' : 'created';

  // Built from scratch.
  if (outside.length) {
    add({
      id: 'PF-10', dimension: 'TP', severity: 'major', title: 'Calls an outside AI service from the browser',
      impact: 'The site sends visitor data to an outside AI service from the browser, which exposes any key in the site code and bypasses the site\'s sign-in and table permissions.',
      evidence: outside.slice(0, 8), fix: FIX.outside,
    });
  }
  if (labels.length && !calls.length && !outside.length) {
    add({
      id: 'PF-11', dimension: 'TP', severity: 'major', title: 'Shows an "AI summary" that no AI produces',
      impact: 'Visitors are told they are reading an AI summary, but nothing in the site calls an AI service, so the text is written by hand or made up. This also misrepresents the site (see design check J-20).',
      evidence: labels.slice(0, 8), fix: FIX.fake,
    });
  }

  for (const kind of Object.keys(KINDS).filter((k) => requested.has(k))) {
    const name = KINDS[kind].name;
    const asked = requests.filter((r) => r.kind === kind);
    if (stage === 'created') {
      if (!markers.some((m) => m.kind === kind)) {
        add({
          id: 'PF-01', kind, dimension: 'UX', severity: 'minor', title: `${name} was requested but no page reserves a slot for it`,
          impact: `${name} was requested, but no page marks where it goes, so /add-ai-webapi cannot add it to the planned page without redesigning it.`,
          evidence: asked.slice(0, 4).map((r) => ({ file: r.file, line: null, text: r.text })), fix: FIX.slot,
        });
      }
      if (planText !== null && !planRequests.some((r) => r.kind === kind) && asked.length) {
        add({
          id: 'PF-02', kind, dimension: 'UX', severity: 'minor', title: `The site plan does not include the requested ${name}`,
          impact: `The requirements ask for ${name}, but the site plan does not mention it, so it was dropped before the pages were built.`,
          evidence: asked.slice(0, 4).map((r) => ({ file: r.file, line: null, text: r.text })), fix: FIX.plan,
        });
      }
    } else {
      const kindCalls = calls.filter((c) => c.kind === kind);
      if (!kindCalls.length) {
        add({
          id: 'PF-03', kind, dimension: 'UX', severity: 'minor', title: `${name} was requested but is not integrated`,
          impact: `${name} was requested, but no page calls the Power Pages ${name} API, so visitors don't get the summary.`,
          evidence: (markers.filter((m) => m.kind === kind).length ? markers.filter((m) => m.kind === kind) : asked).slice(0, 4).map((x) => ({ file: x.file, line: x.line || null, text: x.text || 'reserved slot still empty' })),
          fix: FIX.integrate,
        });
        continue;
      }
      if (!csrf) {
        add({
          id: 'PF-04', kind, dimension: 'UX', severity: 'minor', title: `${name} requests don't send the security token`,
          impact: `The ${name} calls don't attach the anti-forgery token, so Power Pages rejects them and the summary never appears.`,
          evidence: kindCalls.slice(0, 4).map((c) => ({ file: c.file, line: c.line, text: KINDS[kind].api })), fix: FIX.csrf,
        });
      }
      if (kind === 'data-summarization' && !(dataEnabled && /^true$/i.test(dataEnabled.value))) {
        add({
          id: 'PF-05', kind, dimension: 'UX', severity: 'minor', title: 'Data summarization is not switched on for the site',
          impact: 'The site calls the Data Summarization API, but the Summarization/Data/Enable site setting is missing or false, so every request is refused.',
          evidence: dataEnabled ? [{ file: dataEnabled.file, line: null, text: `value: ${dataEnabled.value}` }] : [{ file: '.powerpages-site/site-settings', line: null, text: 'Summarization/Data/Enable not found' }],
          fix: FIX.enable,
        });
      }
    }
  }

  const majors = findings.filter((f) => f.severity === 'major').length;
  const minors = findings.length - majors;
  const kinds = Object.keys(KINDS).filter((k) => requested.has(k));
  const result = majors ? 'fail' : minors ? 'issues' : kinds.length ? 'pass' : 'not-requested';
  const kindNames = kinds.map((k) => KINDS[k].name).join(' and ');
  const are = kinds.length > 1 ? 'are' : 'is';
  const counted = [majors ? `${majors} major` : null, minors ? `${minors} minor` : null].filter(Boolean).join(' and ');
  const summary = result === 'not-requested'
    ? 'No AI summaries were requested, and none are built into the site, so there is nothing to check.'
    : result === 'pass'
      ? `${kindNames} ${are} ${stage === 'created' ? 'planned with a reserved slot; run /add-ai-webapi to add it' : 'integrated through the Power Pages API as expected'}.`
      : `${counted} finding${findings.length === 1 ? '' : 's'}${kinds.length ? ` for the requested ${kindNames}` : ''}.`;
  const notes = [];
  if (kinds.length) notes.push('The Power Pages summarization APIs are in preview and not meant for production use; they also need generative AI enabled for the tenant.');
  if (requested.has('search-summary') && stage === 'integrated') notes.push('Search Summary also needs "Enable Site search with generative AI (preview)" turned on in the Set up workspace; that switch is not stored in the project, so check it in the environment.');
  return {
    result, summary, stage,
    requested: kinds.map((k) => ({ kind: k, name: KINDS[k].name, sources: [...new Set(requests.filter((r) => r.kind === k).map((r) => r.file).concat(markers.filter((m) => m.kind === k).map((m) => `${m.file}:${m.line}`)))] })),
    findings,
    counts: { major: majors, minor: minors },
    signals: { markers, calls, csrf, outside: outside.length, unusedAiPackages, summarizationSettings: summarizationSettings.map((s) => s.name), plan: planText !== null },
    notes,
  };
}


const RULES = {
  'PF-01': 'Requested AI summaries need a reserved POWERPAGES:AI-SLOT marker on the planned page after create-site.',
  'PF-02': 'An AI summary the requirements ask for must be carried into the site plan.',
  'PF-03': 'After /add-ai-webapi, each requested AI summary must call its Power Pages API.',
  'PF-04': 'Summary requests must send the __RequestVerificationToken anti-forgery header.',
  'PF-05': 'Data summarization needs the Summarization/Data/Enable site setting set to true.',
  'PF-10': 'The site must not call an outside AI service from the browser; use the Power Pages summarization APIs.',
  'PF-11': 'Text presented as an AI summary must come from an AI service, not be written into the page.',
};

// Platform-fit findings as regular issues: ranked, counted, and scored in their design area like any other issue.
// They come from source files, so they carry files instead of pages.
function platformIssues(pf) {
  if (!pf) return [];
  const preview = (pf.notes || []).join(' ');
  return pf.findings.map((f) => ({
    key: f.kind ? `${f.id}:${f.kind}` : f.id, id: f.id, variant: f.kind || null, dimension: f.dimension, detection: 'source',
    uncatalogued: false, gate: null, severity: f.severity, title: f.title, impact: f.impact, effort: f.id === 'PF-10' ? 'M' : 'S',
    routes: [], viewports: [], aboveFold: false,
    summaries: [{ route: '', text: f.evidence.length ? `Found in ${[...new Set(f.evidence.map((e) => e.file))].join(', ')}.` : f.title }],
    instances: f.evidence.map((e) => ({ route: '', selector: `${e.file}${e.line ? `:${e.line}` : ''}`, detail: e.text })), instanceCount: f.evidence.length,
    metrics: {}, screenshots: [], refs: [], fix: f.fix,
    trigger: `${RULES[f.id]}${preview ? ` ${preview}` : ''}`,
  }));
}

module.exports = { analyzePlatformFit, platformIssues, requestsIn, stripComments, KINDS };
