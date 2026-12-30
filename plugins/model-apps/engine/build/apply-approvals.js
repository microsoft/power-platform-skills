'use strict';
// The rules of the destructive-approval record a build keeps in its workspace (destructive-approval.json): its shape on read, the record
// a build's removals make, the removals it authorizes, and which removals are not on the list a maker approved. Pure: the record's file
// I/O (read with its fingerprint, the atomic write, the removal) stays with the Node entry (scripts/build-model-app.js).
//
// Made over a host (createApplyApprovals); the text below is the entry's as it was, kept at its indent inside the factory. It takes one
// member, by each entrance that reads a form id before it reads its arguments (portsOnUse): normalizeFormId(value), the one spelling of
// a form id (engine/features/forms/form-lookup.js), which the Node entry hands from the lazy group it always called it through.

const { portsOnUse } = require('../support/required-ports.js');

const HOST = Object.freeze({ normalizeFormId: null });

function createApplyApprovals(host) {
const take = portsOnUse('createApplyApprovals', host, HOST);

// Approval records are deliberately tiny and human-readable because they bind a later
// `--allow-destructive` run to the exact refusal list a maker reviewed:
//   {
//     "schemaVersion": 1,
//     "generatedAt": "2026-01-01T00:00:00.000Z",
//     "formRemovals": { "<form-id>": { "label": "form \"Main\" (new_table)", "fields": ["new_field"] } },
//     "sitemapRemovals": ["entity:new_table", "url:https://contoso.crm.dynamics.com/help"],
//     "runId": "<the build that wrote it>"
//   }
// `runId` makes every record's bytes unique, so a record's content fingerprint says which build wrote
// it (approvalFingerprint, scripts/build-model-app.js). Reading ignores it.
// Treat every malformed shape as unreadable: guessing at a damaged approval would widen destructive
// authority, which is exactly what this file is meant to prevent.
function normalizeApprovalRecord(value) {
  const { normalizeFormId } = take('normalizeFormId');
  if (!value || value.schemaVersion !== 1 || !value.formRemovals || Array.isArray(value.formRemovals) || typeof value.formRemovals !== 'object' || !Array.isArray(value.sitemapRemovals)) return null;
  const formRemovals = {};
  for (const [formId, entry] of Object.entries(value.formRemovals)) {
    if (!entry || !Array.isArray(entry.fields)) return null;
    const normalizedFormId = normalizeFormId(formId);
    if (!normalizedFormId) return null;
    formRemovals[normalizedFormId] = {
      label: typeof entry.label === 'string' ? entry.label : normalizedFormId,
      fields: entry.fields.map((f) => String(f).toLowerCase()),
    };
  }
  return {
    schemaVersion: 1,
    generatedAt: typeof value.generatedAt === 'string' ? value.generatedAt : '',
    formRemovals,
    sitemapRemovals: value.sitemapRemovals.map((target) => String(target)),
  };
}

function removalRecordFromOps(removals) {
  const { normalizeFormId } = take('normalizeFormId');
  const byForm = new Map();
  const sitemap = [];
  for (const op of removals || []) {
    if (op.kind === 'form-field-removal') {
      const formId = normalizeFormId(op.formId);
      if (!formId) continue;
      if (!byForm.has(formId)) byForm.set(formId, { formId, label: op.label, fields: [] });
      byForm.get(formId).fields.push(...(op.fields || []));
    } else if (op.kind === 'sitemap-removal') {
      sitemap.push(...(op.targets || []));
    }
  }
  const formRemovals = {};
  for (const entry of byForm.values()) {
    formRemovals[entry.formId] = { label: entry.label, fields: [...new Set(entry.fields.map((f) => String(f).toLowerCase()))] };
  }
  return {
    formRemovals,
    sitemapRemovals: [...new Set(sitemap.map((target) => String(target)))],
  };
}

function authorizedFormRemovalMap(state, removals) {
  const { normalizeFormId } = take('normalizeFormId');
  const map = new Map();
  for (const f of (state && state.forms) || []) {
    if (f && f.formId && f.def && f.def.__explicitLayout && f.def.__prune !== false) map.set(normalizeFormId(f.formId), new Set());
  }
  for (const [formId, entry] of Object.entries(removalRecordFromOps(removals).formRemovals)) {
    const normalizedFormId = normalizeFormId(formId);
    if (!normalizedFormId) continue;
    if (!map.has(normalizedFormId)) map.set(normalizedFormId, new Set());
    for (const field of entry.fields || []) map.get(normalizedFormId).add(field);
  }
  return map;
}

function findNewlyUnapprovedRemovals(current, approved) {
  const { normalizeFormId } = take('normalizeFormId');
  const approvedSitemap = new Set(approved.sitemapRemovals || []);
  const newOps = [];
  for (const [formId, entry] of Object.entries(current.formRemovals || {})) {
    const normalizedFormId = normalizeFormId(formId);
    const approvedEntry = (approved.formRemovals || {})[normalizedFormId];
    const ok = new Set((approvedEntry && approvedEntry.fields) || []);
    const fields = (entry.fields || []).filter((field) => !ok.has(field));
    if (fields.length) newOps.push({ kind: 'form-field-removal', label: entry.label, fields });
  }
  const sitemap = (current.sitemapRemovals || []).filter((target) => !approvedSitemap.has(target));
  if (sitemap.length) newOps.push({ kind: 'sitemap-removal', label: 'app sitemap', targets: sitemap });
  return newOps;
}

function formatNewRemovalDetail(op) {
  if (op.kind === 'form-field-removal') return `removes field(s): ${op.fields.join(', ')} \u2014 not on the list the maker approved (another maker may have added them, or the spec changed since)`;
  return `drops navigation target(s): ${op.targets.join(', ')} \u2014 not on the list the maker approved (another maker may have added them, or the spec changed since)`;
}

return { normalizeApprovalRecord, removalRecordFromOps, authorizedFormRemovalMap, findNewlyUnapprovedRemovals, formatNewRemovalDetail };
}

// The record's file name in the workspace, which the refusals and warnings name.
const DESTRUCTIVE_APPROVAL_FILE = 'destructive-approval.json';

module.exports = { createApplyApprovals, HOST, DESTRUCTIVE_APPROVAL_FILE };
