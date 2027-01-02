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

// What a build makes of one command of the spec, as its writer (build/writer/commands.js) and the verify both read it: a button calls a script only with
// both a library and a function, and only a flyout or a split button has children. `children` of a plain button make nothing.
const callsScript = (c) => !!(c && c.library && c.function);
const childrenMade = (c) => (c && (c.type === 'FlyoutAnchor' || c.type === 'SplitButton') && Array.isArray(c.children) ? c.children : null);

module.exports = { commandsByEntity, callsScript, childrenMade };
