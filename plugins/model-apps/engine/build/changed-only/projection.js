'use strict';
// Projection framework for `--changed-only` (design deliverable #1) — TEST-ONLY TODAY: these projections are NOT run by any build.
//
// PURE + I/O-free. Produces canonical, id-free, normalized PROJECTIONS of a form and a sitemap, meant for comparing a
// spec-side projection with a deployed-side one. No product module loads this file (pinned by projection.test.js): the
// v1 fast path is pages-only, and what checks it after an apply is the build's mandatory page verify
// (scripts/lib/changed-only-flow.js re-blesses the snapshot only when it passed). The form and sitemap fast shapes that
// would need these are not wired. Before a build relies on them, fix the sitemap URL rule below (see subAreaRef).
//
// Three projections, one per convergent shape that has structure worth verifying:
//   · formProjection  — placement-exact: tab/section/row/cell + binding + isRequired + subgrid, NO ids.
//   · sitemapProjection — normalized structural sitemap (GUID casing/braces + env-url noise removed).
//   · page hashing     — source vs deployed bytes are hashed SEPARATELY (cross-page-nav rewrites the
//                        bytes at upload, so the deployed hash ≠ the canonical source hash).

const { stableStringify } = require('../../contract/phase-diff.js');
const { sha256Hex: sha256 } = require('../../support/sha256.js');
// The non-field control rule (quick-view, sub-grid, notes/timeline class ids) lives in the compiler
// that places those controls, so the verifier and the compiler cannot disagree about what counts.
const { isNonFieldControl } = require('../../features/forms/artifact-intent.js');

// Normalize a GUID for comparison: drop braces, lowercase. Non-guid strings pass through lowercased-trim.
function normId(s) {
  return String(s == null ? '' : s).replace(/[{}]/g, '').trim().toLowerCase();
}

function normClassId(id) {
  return String(id || '').replace(/[{}]/g, '').toUpperCase();
}

// One cell's projection: a bound field (name + required), a sub-grid (relationship/target/view/label,
// id-normalized), a notes/quick-view control (class + label), or empty. NO layout ids.
function cellProjection(cell) {
  const ctrl = (cell && cell.control) || {};
  if (ctrl.fieldName && !isNonFieldControl(ctrl)) {
    return { field: normId(ctrl.fieldName), required: ctrl.isRequired === true };
  }
  if (ctrl.parameters && ctrl.parameters.RelationshipName) {
    return {
      subgrid: {
        rel: normId(ctrl.parameters.RelationshipName),
        target: normId(ctrl.parameters.TargetEntityType),
        view: normId(ctrl.parameters.ViewId),
        label: String(ctrl.label || ''),
      },
    };
  }
  if (isNonFieldControl(ctrl) && ctrl.fieldName) {
    // quick-view: bound to a lookup but rendered as a card
    return { control: normClassId(ctrl.classId), field: normId(ctrl.fieldName), label: String(ctrl.label || '') };
  }
  if (ctrl.classId) return { control: normClassId(ctrl.classId), label: String(ctrl.label || '') };
  return {};
}

// Placement-EXACT form projection over the NEW topology tabs → columns → sections → rows → cells.
// Captures ORDER + placement + binding + isRequired + subgrid, and NO ids/widths that the adapter
// defaults — so two forms with identical field NAMES but different tab/section/cell/requiredness/subgrid
// produce DIFFERENT projections (adversarial test #1). Works for a compiled intent OR a fetched form.
function formProjection(form) {
  const tabs = (form && form.tabs ? form.tabs : []).map((t) => ({
    label: String(t.label || ''),
    columns: (t.columns || []).map((col) => ({
      sections: (col.sections || []).map((s) => ({
        label: String(s.label || ''),
        cols: s.columns || 1,
        rows: (s.rows || []).map((r) => ({ cells: (r.cells || []).map(cellProjection) })),
      })),
    })),
  }));
  return { entity: normId(form && (form.entityLogicalName || form.entity)), formType: String((form && form.formType) || 'Main'), tabs };
}

function formProjectionHash(form) {
  return sha256(stableStringify(formProjection(form)));
}

// Normalized structural sitemap projection: ordered areas → groups → subareas as {type, ref}, with every
// id normId'd. GUID casing/brace + env-url noise are removed (compare EQUAL), while a reordered / renamed
// / retargeted subarea compares UNEQUAL (adversarial test #3). Accepts the SDK siteMap object shape
// { areas:[{ title/label, groups:[{ title/label, subAreas:[{ type, entity|genPageId|dashboardId|url }] }] }] }.
function sitemapProjection(siteMap) {
  const areas = (siteMap && siteMap.areas ? siteMap.areas : []).map((a) => ({
    label: String(a.title || a.label || ''),
    groups: (a.groups || []).map((g) => ({
      label: String(g.title || g.label || ''),
      subAreas: (g.subAreas || []).map((sa) => subAreaRef(sa)),
    })),
  }));
  return { areas };
}

// A subarea's {type, ref} — env-url + guid noise removed so a $webresource/env-qualified url compares by
// its stable tail, and a genpage/dashboard id compares case/brace-insensitively.
// Known limit, one reason this is not a build gate: a url loses EVERY host, not only the environment's, and its path is
// lowercased although URL paths are case-sensitive — a subarea retargeted to another site, or to a path differing only in
// case, would compare EQUAL.
function subAreaRef(sa) {
  if (!sa || typeof sa !== 'object') return { type: 'unknown', ref: '' };
  if (sa.entity) return { type: 'entity', ref: normId(sa.entity) };
  if (sa.genPageId || sa.page) return { type: 'genpage', ref: normId(sa.genPageId || sa.page) };
  if (sa.dashboardId || sa.dashboard) return { type: 'dashboard', ref: normId(sa.dashboardId || sa.dashboard) };
  if (sa.url) return { type: 'url', ref: String(sa.url).replace(/^https?:\/\/[^/]+/i, '').toLowerCase() };
  return { type: 'unknown', ref: '' };
}

function sitemapProjectionHash(siteMap) {
  return sha256(stableStringify(sitemapProjection(siteMap)));
}

module.exports = {
  sha256,
  normId,
  formProjection,
  formProjectionHash,
  sitemapProjection,
  sitemapProjectionHash,
  cellProjection,
};
