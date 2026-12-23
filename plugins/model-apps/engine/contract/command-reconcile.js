'use strict';
// The pure App Spec contract half of engine/features/commands/reconcile.js, which re-exports these names.
const { normalizeGuid } = require('./reconcile-common.js');

const KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const BARS = ['MainTab', 'HomeTab', 'ContextualTab'];
const CONTAINER_TYPES = new Set(['FlyoutAnchor', 'SplitButton']);
const TYPES = new Set(['Button', 'FlyoutAnchor', 'SplitButton']);

/** True when an entity's commands opt into managed behaviour (any of them carries a key). */
function isManagedEntity(cmds) {
  const keyed = (c) => !!(c && (c.key !== undefined || (Array.isArray(c.children) && c.children.some(keyed))));
  return (cmds || []).some(keyed);
}

/**
 * Validation of the managed command fields. Pure; the app-spec validator calls it.
 * @returns {{ errors: string[], warnings: string[] }}
 */
function validateManagedCommands(spec) {
  const errors = [];
  const warnings = [];
  const byEntity = new Map();
  for (const c of (spec && spec.commands) || []) {
    const e = String((c && c.entity) || '').toLowerCase();
    if (!byEntity.has(e)) byEntity.set(e, []);
    byEntity.get(e).push(c);
  }
  for (const [entity, cmds] of byEntity) {
    if (!isManagedEntity(cmds)) {
      for (const c of cmds) if (c && c.rowId !== undefined) errors.push(`commands: '${entity}' \u2014 rowId is only allowed on a command that has a key`);
      continue;
    }
    const rowIds = new Set();
    const walk = (list, parentPath, parentBar, where) => {
      const seen = new Set();
      for (const c of list) {
        if (!c || typeof c !== 'object') continue;
        if (typeof c.key !== 'string' || !KEY_RE.test(c.key)) {
          errors.push(`commands: '${entity}'${where} \u2014 every command on a table with keyed commands needs a key (letters, digits, '_', '.', '-'; at most 64)`);
          continue;
        }
        const keyPath = parentPath ? `${parentPath}/${c.key}` : c.key;
        if (seen.has(c.key)) errors.push(`commands: '${entity}' \u2014 key '${keyPath}' is used twice`);
        seen.add(c.key);
        const type = c.type || 'Button';
        if (!TYPES.has(type)) errors.push(`commands: '${entity}/${keyPath}' \u2014 type must be Button, FlyoutAnchor or SplitButton`);
        if (c.location !== undefined && !BARS.includes(c.location)) errors.push(`commands: '${entity}/${keyPath}' \u2014 location must be MainTab, HomeTab or ContextualTab`);
        const bar = parentBar || c.location || 'MainTab';
        if (parentBar && c.location !== undefined && c.location !== parentBar) {
          errors.push(`commands: '${entity}/${keyPath}' \u2014 a child is served only at its parent's location (${parentBar}); it cannot state ${c.location}`);
        }
        for (const flag of ['hidden', 'disabled']) {
          if (c[flag] !== undefined && typeof c[flag] !== 'boolean') errors.push(`commands: '${entity}/${keyPath}' \u2014 ${flag} must be true or false`);
        }
        if (c.rowId !== undefined) {
          const id = normalizeGuid(c.rowId);
          if (!id) errors.push(`commands: '${entity}/${keyPath}' \u2014 rowId must be a GUID`);
          else if (rowIds.has(id)) errors.push(`commands: '${entity}/${keyPath}' \u2014 rowId is used by another command`);
          else rowIds.add(id);
        }
        if (c.position !== undefined || c.after !== undefined || c.before !== undefined) {
          errors.push(`commands: '${entity}/${keyPath}' \u2014 placing a control at a position in an existing bar is not supported; new controls are appended`);
        }
        if (Array.isArray(c.children) && c.children.length) {
          if (!CONTAINER_TYPES.has(type)) errors.push(`commands: '${entity}/${keyPath}' \u2014 only a FlyoutAnchor or SplitButton has children`);
          walk(c.children, keyPath, bar, ` under '${keyPath}'`);
        }
      }
    };
    walk(cmds, '', '', '');
  }
  return { errors, warnings };
}

module.exports = {
  isManagedEntity,
  validateManagedCommands,
};
