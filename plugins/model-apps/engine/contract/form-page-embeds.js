'use strict';
// The pure App Spec contract half of engine/features/app/form-page-embeds.js, which re-exports these names.
const { isPlainJson } = require('./page-content.js');
// app-spec.js requires this module, so its exports are read when an embed is checked, not while the two load.
const appSpec = () => require('./app-spec.js');

const EMBED_KEYS = ['key', 'page', 'tab', 'section', 'after', 'inputData'];
const PLACEMENTS = ['sitemap', 'form'];

const lower = (v) => String(v).toLowerCase();
const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const formTypeOf = (f) => (f && f.formType) || 'Main';
const formLabel = (f) => `form '${(f && (f.name || f.entity)) || '?'}'`;
const pageRefOf = (spec, p) => ((spec.schemaVersion || 0) >= 2 ? p && p.key : p && p.name);

// The page references the sitemap holds (appShell.areas[].groups[].subAreas[].page) - a key in a schemaVersion 2 spec, a name before it.
function sitemapPageRefs(spec) {
  const refs = new Set();
  for (const area of (spec.appShell && Array.isArray(spec.appShell.areas) ? spec.appShell.areas : [])) {
    for (const group of (area && Array.isArray(area.groups) ? area.groups : [])) {
      for (const sub of (group && Array.isArray(group.subAreas) ? group.subAreas : [])) if (sub && isText(sub.page)) refs.add(sub.page);
    }
  }
  return refs;
}

// Where a tab/section pair lands on the form the spec describes, by the names the build gives it (formLayoutNames: the authored name, else
// the generated one, lower-cased). A section name may legally repeat across a tab's form-columns, and then "section X" names no one place.
function resolveSpecSection(layout, tab, section) {
  const tabs = layout.filter((t) => t.name === lower(tab));
  if (tabs.length !== 1) return tabs.length ? 'ambiguous-tab' : 'no-tab';
  const hits = tabs[0].columns.reduce((n, col) => n + col.sections.filter((s) => s === lower(section)).length, 0);
  return hits === 1 ? 'ok' : hits ? 'ambiguous-section' : 'no-section';
}

function validateFormPageEmbeds(spec) {
  const errors = [];
  const warnings = [];
  if (!spec || typeof spec !== 'object') return { errors, warnings };
  const pages = Array.isArray(spec.pages) ? spec.pages : [];
  const forms = Array.isArray(spec.forms) ? spec.forms : [];
  const declared = new Set(pages.map((p) => pageRefOf(spec, p)).filter(isText));
  const embedded = new Set();

  for (const p of pages) {
    if (p && p.placement !== undefined && !PLACEMENTS.includes(p.placement)) {
      errors.push(`page '${pageRefOf(spec, p) || '?'}': placement must be one of ${PLACEMENTS.join(', ')} (got ${JSON.stringify(p.placement)})`);
    }
  }

  for (const f of forms) {
    if (!f || f.genPages === undefined) continue;
    const label = formLabel(f);
    if (!Array.isArray(f.genPages)) { errors.push(`${label}: genPages must be an array`); continue; }
    if (f.genPages.length && formTypeOf(f) !== 'Main') {
      // The SDK refuses a genPage control on any other form type (genpage-embed-main-form-only); say so before a build gets there.
      errors.push(`${label}: genPages is allowed on a Main form only (this form is ${formTypeOf(f)})`);
      continue;
    }
    const layout = appSpec().formLayoutNames(f);
    const keys = new Set();
    const pagesHere = new Set();
    f.genPages.forEach((e, i) => {
      if (!isObject(e)) { errors.push(`${label}: genPages[${i}] must be an object`); return; }
      const at = `${label} genPages[${i}]${isText(e.key) ? ` '${e.key}'` : ''}`;
      for (const k of Object.keys(e)) if (!EMBED_KEYS.includes(k)) errors.push(`${at}: unknown key '${k}' (the keys are ${EMBED_KEYS.join(', ')})`);
      if (!isText(e.key)) errors.push(`${at}: key must be a non-empty string`);
      else if (keys.has(e.key)) errors.push(`${at}: duplicate key '${e.key}' in this form`);
      else keys.add(e.key);
      if (!isText(e.page)) errors.push(`${at}: page must name a declared page`);
      else if (!declared.has(e.page)) errors.push(`${at}: page '${e.page}' is not declared in pages[]`);
      else if (pagesHere.has(e.page)) errors.push(`${at}: page '${e.page}' is embedded twice in this form`);
      else { pagesHere.add(e.page); embedded.add(e.page); }
      if (!isText(e.tab) || !isText(e.section)) errors.push(`${at}: tab and section are both required`);
      else {
        const where = resolveSpecSection(layout, e.tab, e.section);
        if (where === 'no-tab') errors.push(`${at}: tab '${e.tab}' is not on this form`);
        else if (where === 'ambiguous-tab') errors.push(`${at}: tab '${e.tab}' names more than one tab on this form`);
        else if (where === 'no-section') errors.push(`${at}: section '${e.section}' is not in tab '${e.tab}'`);
        else if (where === 'ambiguous-section') errors.push(`${at}: section '${e.section}' names more than one section in tab '${e.tab}' \u2014 give the sections distinct names`);
      }
      if (e.after !== undefined && !isText(e.after)) errors.push(`${at}: after must name a field (a column logical name)`);
      // inputData is stored in the form as static JSON and handed to the page as its input; it is never evaluated, so only JSON's own values fit.
      if (e.inputData !== undefined && !(isObject(e.inputData) && isPlainJson(e.inputData))) errors.push(`${at}: inputData must be a JSON object`);
    });
  }

  // A form-only page has no other way in: it must be embedded somewhere, and the sitemap must not also link it (that is placement 'sitemap').
  const inSitemap = sitemapPageRefs(spec);
  for (const p of pages) {
    if (!p || p.placement !== 'form') continue;
    const ref = pageRefOf(spec, p);
    if (!embedded.has(ref)) errors.push(`page '${ref}': placement is 'form' but no form's genPages embeds it`);
    if (inSitemap.has(ref)) errors.push(`page '${ref}': placement is 'form' but the sitemap links it \u2014 use placement 'sitemap' for a page in both`);
  }
  return { errors, warnings };
}

// The kind a form embed carries in the plan's operations and in its managed bindings.
const OPERATION_KIND = 'formPageEmbed';

const hasFormPageEmbeds = (spec) => !!(spec && Array.isArray(spec.forms) && spec.forms.some((f) => f && Array.isArray(f.genPages) && f.genPages.length));

// The embed step runs in the pages phase, after the pages exist. A run whose phases build the forms but not the pages would save every
// form the spec names and end without one embed it asks for, and nothing would say so. Refused before anything is written (phase
// 'preflight', never retried: a run again selects the same phases); the halt names each embed key. Every other phase set is let through:
// a run with the pages phase embeds (or says form-not-built when it has no forms), and one with neither builds no form to embed on.
// The rule itself is pagesPhaseMissingForEmbeds - { notApplied, why } for a phase set it refuses, else undefined - which a dry run reads
// too, to mark the plan with the halt an apply would meet.
function pagesPhaseMissingForEmbeds(spec, phases) {
  if (!hasFormPageEmbeds(spec) || !Array.isArray(phases) || !phases.includes('forms') || phases.includes('pages')) return undefined;
  const notApplied = [];
  for (const f of spec.forms) {
    if (!f || !Array.isArray(f.genPages)) continue;
    const formKey = appSpec().formIdentityKey(f);
    for (const e of f.genPages) notApplied.push({ key: `${formKey}#${e && e.key}`, kind: OPERATION_KIND, reason: 'pages-phase-not-selected', outcome: 'unknown' });
  }
  return { notApplied, why: `the generative pages requested on forms are embedded by the pages phase, which this run does not include: ${notApplied.map((m) => m.key).join(', ')}` };
}

// The forms of `spec` that embed `page`, with the embed: the genPages entries naming the page (by key in a schemaVersion 2 spec, by name before).
function formEmbedsOfPage(spec, page) {
  const ref = pageRefOf(spec || {}, page);
  const found = [];
  if (!isText(ref)) return found;
  for (const form of (spec && Array.isArray(spec.forms) ? spec.forms : [])) {
    for (const embed of (form && Array.isArray(form.genPages) ? form.genPages : [])) if (embed && embed.page === ref) found.push({ form, embed });
  }
  return found;
}

module.exports = {
  EMBED_KEYS,
  PLACEMENTS,
  lower,
  isText,
  isObject,
  pageRefOf,
  sitemapPageRefs,
  validateFormPageEmbeds,
  OPERATION_KIND,
  hasFormPageEmbeds,
  pagesPhaseMissingForEmbeds,
  formEmbedsOfPage,
};
