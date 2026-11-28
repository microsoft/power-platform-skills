'use strict';
// The pure App Spec validation half of engine/features/views/quick-find.js; the Quick Find reconcile stays there and re-exports these.

const NAME_RE = /^[a-z_][a-z0-9_]{0,127}$/i;

/** Shape errors for one table's Quick Find/search fields. Each error is { path, message }. */
function validateQuickFindSpec(entity, at = 'entities[]') {
  const errors = [];
  if (!entity || typeof entity !== 'object') return errors;
  const qf = entity.quickFind;
  if (qf !== undefined) {
    if (!qf || typeof qf !== 'object' || Array.isArray(qf)) {
      errors.push({ path: `${at}.quickFind`, message: 'quickFind must be an object: { findColumns: [...] }' });
    } else if (!Array.isArray(qf.findColumns)) {
      errors.push({ path: `${at}.quickFind.findColumns`, message: 'findColumns must be a list of column logical names' });
    } else {
      const seen = new Set();
      qf.findColumns.forEach((c, i) => {
        if (typeof c !== 'string' || !NAME_RE.test(c)) {
          errors.push({ path: `${at}.quickFind.findColumns[${i}]`, message: 'a find column must be a column logical name' });
          return;
        }
        const k = c.toLowerCase();
        if (seen.has(k)) errors.push({ path: `${at}.quickFind.findColumns[${i}]`, message: `'${c}' is listed twice` });
        seen.add(k);
      });
    }
  }
  if (entity.searchEnabled !== undefined && typeof entity.searchEnabled !== 'boolean') {
    errors.push({ path: `${at}.searchEnabled`, message: 'searchEnabled must be true or false' });
  }
  if (entity.changeTrackingEnabled !== undefined && entity.changeTrackingEnabled !== true) {
    // Change tracking cannot be turned off once on, so `false` would promise something the platform
    // will not do; leaving the field out is how a spec says "do not change it".
    errors.push({ path: `${at}.changeTrackingEnabled`, message: 'changeTrackingEnabled can only be true (tracking cannot be switched off); leave it out to keep the current setting' });
  }
  return errors;
}

module.exports = {
  validateQuickFindSpec,
};
