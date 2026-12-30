'use strict';
// The heading readers of the plan's semantic contract (genpage-plan-semantics.js): ATX headings, the sections at one level and the
// blocks a bounded body splits into. Pure, with no I/O; a cohesive part moved out
// of the contract reader's own file, which is over the line budget.

// An ATX heading: `### A1 - Opportunity relationship` -> { level: 3, title: 'A1 - Opportunity relationship' }.
function heading(line) {
  const match = /^(#{1,6})[ \t]+(.*?)[ \t]*$/.exec(line);
  return match && match[2] ? { level: match[1].length, title: match[2] } : null;
}

// Every heading of exactly `level` among `lines`, each with its body: the lines up to the next heading at `level` or shallower.
function sectionsAt(lines, level) {
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const found = heading(lines[i]);
    if (!found || found.level !== level) continue;
    let end = i + 1;
    while (end < lines.length) {
      const next = heading(lines[end]);
      if (next && next.level <= level) break;
      end += 1;
    }
    out.push({ title: found.title, index: i, body: lines.slice(i + 1, end) });
  }
  return out;
}

// A bounded body split at its headings of `level`: { lead, blocks: [{ title, body }] }. A heading of any other level stays in the
// body it falls in, where the grammar refuses it.
function blocksAt(lines, level) {
  const lead = [];
  const blocks = [];
  let current = null;
  for (const line of lines) {
    const found = heading(line);
    if (found && found.level === level) {
      current = { title: found.title, body: [] };
      blocks.push(current);
      continue;
    }
    (current ? current.body : lead).push(line);
  }
  return { lead, blocks };
}

module.exports = { heading, sectionsAt, blocksAt };
