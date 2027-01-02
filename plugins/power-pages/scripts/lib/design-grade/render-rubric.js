'use strict';

// Generates, from references/design-rubric-catalog.json:
//   - references/design-rubric-checks.md: the readable checklist, every item;
//   - references/design-judge-pages.md and design-judge-tasks.md: what each design-judge agent reads, only the
//     judgment items it answers with their exact wording. Each stays small enough to read in one call: a host caps the
//     size of one file read (GitHub Copilot CLI refuses files over about 50 KB), and a judge that has to read a file
//     in parts spends calls and time on it.
// Usage: node scripts/lib/design-grade/render-rubric.js [--check]

const fs = require('fs');
const path = require('path');
const { loadCatalog } = require('./catalog');

const REF = path.join(__dirname, '..', '..', '..', 'references');
const OUT = path.join(REF, 'design-rubric-checks.md');
const JUDGE_OUT = { pages: path.join(REF, 'design-judge-pages.md'), tasks: path.join(REF, 'design-judge-tasks.md') };
// Well under the host's single-read limit, so a judge always reads its checklist in one call.
const JUDGE_MAX_BYTES = 40 * 1024;
const cell = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

function render() {
  const cat = loadCatalog();
  const lines = [
    '# Design Rubric — Check Catalog',
    '',
    `<!-- Generated from design-rubric-catalog.json v${cat.version} by scripts/lib/design-grade/render-rubric.js. Do not edit by hand. -->`,
    '',
    'Each row is one check. **Auto** checks are measured with fixed thresholds and become *candidates* the reviewer confirms or dismisses. **Judgment** checks are answered from screenshots using the pass/fail anchors. **Derived** checks are counted by the grader from other confirmed checks; the reviewer does not answer them. *Visitors* says in plain words what a visitor experiences. Severity is fixed per check unless an escalation rule is listed. See [design-rubric.md](design-rubric.md) for the method.',
    '',
    '## Severities',
    '',
    ...Object.entries(cat.severities).map(([k, v]) => `- **${k}** (weight ${v.weight}): ${v.definition}`),
    '',
    '## Critical gates',
    '',
    'A failing gate makes the verdict **Not ready**. Gate issues are always major.',
    '',
    '| Gate | Title | Definition | Checks |',
    '|---|---|---|---|',
    ...Object.entries(cat.gates).map(([g, v]) => `| ${g} | ${cell(v.title)} | ${cell(v.definition)} | ${cat.issues.filter((i) => i.gate === g).map((i) => i.id).join(', ')} |`),
    '',
  ];
  for (const c of cat.categories) {
    lines.push(`## ${c.name}`, '', `_${c.question}_`, '');
    for (const d of c.dimensions) {
      const dim = cat.dimensions[d];
      lines.push(`### ${d} — ${dim.name}`, '', `_${dim.question}_`, '', '| ID | Check | Detection | Severity | Gate | Effort | Trigger |', '|---|---|---|---|---|---|---|');
      for (const i of cat.issues.filter((x) => x.dimension === d)) {
        const sev = i.escalation ? `${i.severity} (${cell(i.escalation)})` : i.severity;
        lines.push(`| ${i.id} | ${cell(i.title)} | ${i.detection} | ${sev} | ${i.gate ? `${i.gate}: ${cell(i.gateWhen)}` : ''} | ${i.effort} | ${i.impact ? `Visitors: ${cell(i.impact)} ` : ''}Trigger: ${cell(i.trigger)}${i.applies ? ` Applies to: ${cell(i.applies)}` : ''}${i.scope === 'flow' ? ' Answered once per task, from its step screenshots.' : ''}${i.pass_anchor ? ` PASS example: ${cell(i.pass_anchor)}` : ''}${i.fail_example ? ` FAIL example: ${cell(i.fail_example)}` : ''}${i.coveredBy ? ` Not counted on a page where ${i.coveredBy.join(', ')} is confirmed.` : ''} |`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

// One judge's checklist: the judgment items of its part, grouped by sub-dimension, with every field the judge applies.
// Measured items are not listed: they reach the judge as candidates (candidates.json), each with its own trigger.
function renderJudge(part) {
  const cat = loadCatalog();
  const mine = (i) => i.detection === 'judgment' && (part === 'tasks' ? i.scope === 'flow' : i.scope !== 'flow');
  const lines = [
    `# Design judge checklist: ${part}`,
    '',
    `<!-- Generated from design-rubric-catalog.json v${cat.version} by scripts/lib/design-grade/render-rubric.js. Do not edit by hand. -->`,
    '',
    part === 'tasks'
      ? 'The judgment items you answer once per task, from its step screenshots, under `flows["<task key>"]`. Severity is fixed; never assign one.'
      : 'The judgment items you answer for every page, under `pages["<route>"]`. Severity is fixed; never assign one. Measured problems are not listed here: decide them from `candidates.json`, where each has its own trigger. Items marked *Not counted where* are skipped by the grader on a page where that measured item is confirmed; still answer them.',
    '',
    'For each item: **FAIL only** under its trigger, applying the PASS and FAIL examples literally; **n/a** only where *Applies to* excludes the page. When in doubt, pass.',
    '',
  ];
  for (const c of cat.categories) {
    const dims = c.dimensions.filter((d) => cat.issues.some((i) => i.dimension === d && mine(i)));
    if (!dims.length) continue;
    lines.push(`## ${c.name}`, '');
    for (const d of dims) {
      lines.push(`### ${d} — ${cat.dimensions[d].name}`, '');
      for (const i of cat.issues.filter((x) => x.dimension === d && mine(x))) {
        lines.push(`**${i.id} ${i.title}** (${i.severity}${i.gate ? `, gate ${i.gate}` : ''})`, '');
        lines.push(`- Trigger: ${i.trigger}`);
        if (i.applies) lines.push(`- Applies to: ${i.applies}`);
        if (i.pass_anchor) lines.push(`- PASS example: ${i.pass_anchor}`);
        if (i.fail_example) lines.push(`- FAIL example: ${i.fail_example}`);
        if (i.coveredBy) lines.push(`- Not counted where: ${i.coveredBy.join(', ')} is confirmed on the same page.`);
        lines.push('');
      }
    }
  }
  return lines.join('\n');
}

function outputs() {
  return [[OUT, render()], [JUDGE_OUT.pages, renderJudge('pages')], [JUDGE_OUT.tasks, renderJudge('tasks')]];
}

if (require.main === module) {
  const check = process.argv.includes('--check');
  let stale = false;
  for (const [file, md] of outputs()) {
    const name = path.basename(file);
    if (Buffer.byteLength(md) > JUDGE_MAX_BYTES && file !== OUT) { console.error(`${name} is ${Buffer.byteLength(md)} bytes; keep it under ${JUDGE_MAX_BYTES} so a judge reads it in one call.`); process.exit(1); }
    if (check) {
      // A Windows checkout (core.autocrlf) has \r\n where render() makes \n: that is no change of the file.
      const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : '';
      if (cur !== md) { console.error(`${name} is stale. Run: node scripts/lib/design-grade/render-rubric.js`); stale = true; } else console.log(`${name} is up to date.`);
    } else {
      fs.writeFileSync(file, md);
      console.log(file);
    }
  }
  if (stale) process.exit(1);
}

module.exports = { render, renderJudge, outputs, OUT, JUDGE_OUT, JUDGE_MAX_BYTES };
