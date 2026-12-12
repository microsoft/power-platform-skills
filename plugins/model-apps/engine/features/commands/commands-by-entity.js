'use strict';
// A spec's commands grouped by table.
// Kept out of sdk-build.js so verify, teardown and the settlement modules can read it without loading the build engine.

// Group an entity's commands (keyed by lowercased entity logical name). A null-prototype map: the name is the spec's text, and
// `(map[k] = map[k] || []).push(...)` on a plain object throws for `constructor` or `__proto__` (it reads the inherited member).
function commandsByEntity(spec) {
  const byEntity = Object.create(null);
  for (const c of spec.commands || []) {
    const k = String(c.entity).toLowerCase();
    (byEntity[k] = byEntity[k] || []).push(c);
  }
  return byEntity;
}

module.exports = { commandsByEntity };
