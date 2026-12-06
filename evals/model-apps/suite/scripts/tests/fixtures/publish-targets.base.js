'use strict';
// FROZEN ORACLE — do not edit. parameterTargets of engine/gates/publish-request.js (the gate's byte copy of the one in
// lib/publication-barrier.js), byte for byte as it was before its child lookup stopped filtering every element of the
// document for each list, which is quadratic in a wide ParameterXml. scripts/tests/publish-readers-linear.test.js pins its
// SHA-256 and reads the live reader against it: the same answer for every ParameterXml, in less work. Kept as a file (not
// read from Git at test time) because CI clones are shallow. Remove it with that test once the old reading is no longer
// worth comparing with.

const { readXmlElements } = require('../../../engine/codec/strict-xml.js');
const { tableKey, dashboardKey } = require('../../../engine/gates/publication-answers.js');

const TARGET_LISTS = Object.freeze({ entities: 'entity', dashboards: 'dashboard' });

function parameterTargets(xml) {
  // A ParameterXml nests three deep at most (importexportxml / entities / entity): anything deeper is not read.
  const read = readXmlElements(xml, () => true, { spans: true, maxDepth: 3 });
  if (!read.ok) return null;
  const els = read.elements.slice().sort((a, b) => a.start - b.start);
  const root = els[0];
  if (!root || root.path !== '' || xml.slice(0, root.start).trim() || xml.slice(root.end).trim()) return null;
  const childPath = (e) => (e.path ? `${e.path}/${e.name}` : e.name);
  const selfClosing = (e) => xml.charCodeAt(e.end - 2) === 0x2F && xml.charCodeAt(e.end - 1) === 0x3E;
  // A paired element's content, between `<name>` and `</name>` written exactly so; null for any other spelling.
  const inner = (e) => {
    const open = `<${e.name}>`;
    const close = `</${e.name}>`;
    if (!xml.startsWith(open, e.start) || xml.slice(e.end - close.length, e.end) !== close) return null;
    return { from: e.start + open.length, to: e.end - close.length };
  };
  // The text directly in `e` (its children cut out) is white space only: no text, comment, CDATA or reference.
  const onlySpaceAround = (e, kids) => {
    const box = inner(e);
    if (!box) return false;
    let at = box.from;
    for (const k of kids) {
      if (xml.slice(at, k.start).trim()) return false;
      at = k.end;
    }
    return !xml.slice(at, box.to).trim();
  };
  const childrenOf = (e) => els.filter((k) => k.path === childPath(e) && k.start > e.start && k.end <= e.end);
  for (const e of els) {
    if (e.name.includes(':') || Object.keys(e.attrs).length) return null;
  }
  if (root.name.toLowerCase() !== 'importexportxml') return null;
  const targets = [];
  const add = (name) => { if (!targets.includes(name)) targets.push(name); };
  if (selfClosing(root)) return els.length === 1 ? targets : null;
  const top = childrenOf(root);
  if (!onlySpaceAround(root, top)) return null;
  for (const list of top) {
    const leafName = TARGET_LISTS[list.name.toLowerCase()];
    // A target leaf straight under the root, outside its list, is not read — in any spelling, empty or not.
    if (Object.values(TARGET_LISTS).includes(list.name.toLowerCase())) return null;
    const leaves = childrenOf(list);
    if (selfClosing(list)) continue;
    if (!onlySpaceAround(list, leaves)) return null;
    if (!leaves.length) continue;
    // A leaf in a container that is not its list (`<appmodules><appmodule>…`), or in the other list.
    if (!leafName) return null;
    for (const leaf of leaves) {
      if (leaf.name.toLowerCase() !== leafName || selfClosing(leaf)) return null;
      const box = inner(leaf);
      if (!box) return null;
      const text = xml.slice(box.from, box.to);
      // A leaf's text is a name or an id and nothing else: a comment, CDATA section or reference inside it is not read.
      if (/[<&]/.test(text)) return null;
      if (leafName === 'entity') {
        const t = tableKey(text);
        if (!t) return null;
        add(t);
      } else {
        const d = dashboardKey(text);
        if (!d) return null;
        add(`dashboard ${d}`);
      }
    }
  }
  return targets;
}

module.exports = { parameterTargets };
