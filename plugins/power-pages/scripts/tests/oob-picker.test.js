'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { parseIndex } = require('../get-oob-detail');

const COMPONENTS_DIR = path.join(__dirname, '..', '..', 'components', 'react');
const INDEX_PATH = path.join(COMPONENTS_DIR, 'OOB_INDEX.md');
const PICKER_PATH = path.join(COMPONENTS_DIR, 'OOB_PICKER.md');

/**
 * Extract composite names from OOB_PICKER.md table rows. Each row looks like:
 *   | `Form` | Use when … | Avoid when … |
 *
 * We grab the first cell's backticked identifier and ignore the header / separator rows.
 */
function parsePickerComposites(markdown) {
  const names = new Set();
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('|')) continue;
    // Skip the header row ("| Composite | Use when | Avoid when |")
    // and the markdown separator row ("|---|---|---|").
    if (/\| Composite \|/i.test(line)) continue;
    if (/^\|\s*-+/.test(line)) continue;
    const cells = line.split('|').map((c) => c.trim()).filter((c) => c.length > 0);
    if (cells.length < 2) continue;
    const m = /^`([A-Za-z][A-Za-z0-9]*)`/.exec(cells[0]);
    if (m) names.add(m[1]);
  }
  return names;
}

test('OOB_PICKER.md exists and is small enough to be cheap to read fully', () => {
  const stat = fs.statSync(PICKER_PATH);
  // We deliberately keep the picker tiny so the agent can read it once during
  // Phase 3 without burning context. If it grows past ~10 KB we want a heads-up.
  // (Cap raised from 8 KB to 10 KB when the NLSearchBar / SummaryControl rows were added.)
  assert.ok(stat.size > 0, 'picker must not be empty');
  assert.ok(stat.size < 10 * 1024, `OOB_PICKER.md is ${stat.size} bytes — keep it under 10 KB. Move detail to OOB_INDEX.md.`);
});

test('every composite in OOB_INDEX.md has a row in OOB_PICKER.md, and vice versa', () => {
  const indexMd = fs.readFileSync(INDEX_PATH, 'utf8');
  const pickerMd = fs.readFileSync(PICKER_PATH, 'utf8');

  const indexNames = new Set(parseIndex(indexMd).keys());
  const pickerNames = parsePickerComposites(pickerMd);

  const missingInPicker = [...indexNames].filter((n) => !pickerNames.has(n)).sort();
  const missingInIndex = [...pickerNames].filter((n) => !indexNames.has(n)).sort();

  assert.deepEqual(
    missingInPicker,
    [],
    `Composites in OOB_INDEX.md but missing a row in OOB_PICKER.md: ${missingInPicker.join(', ')}`
  );
  assert.deepEqual(
    missingInIndex,
    [],
    `Composites in OOB_PICKER.md not found in OOB_INDEX.md: ${missingInIndex.join(', ')}`
  );
});

test('OOB_PICKER.md contains all 31 known composites', () => {
  const pickerMd = fs.readFileSync(PICKER_PATH, 'utf8');
  const pickerNames = parsePickerComposites(pickerMd);
  assert.equal(pickerNames.size, 31, `expected 31 picker rows, got ${pickerNames.size}: ${[...pickerNames].sort().join(', ')}`);
});

test('OOB_PICKER.md instructs the agent to use the get-oob-detail.js script', () => {
  const pickerMd = fs.readFileSync(PICKER_PATH, 'utf8');
  // The picker is the agent's entry point — it must point at the script for Phase 5 detail lookups.
  assert.match(pickerMd, /get-oob-detail\.js/, 'OOB_PICKER.md must reference the get-oob-detail.js script');
});

test('OOB_PICKER.md forbids direct reads of OOB_INDEX.md and oob_components/*.tsx', () => {
  const pickerMd = fs.readFileSync(PICKER_PATH, 'utf8');
  // The picker is the place the agent reads first, so the rule against direct
  // reads of the index and source files has to be stated here.
  assert.match(pickerMd, /Do not open `OOB_INDEX\.md`/i);
  assert.match(pickerMd, /oob_components\/<Name>\.tsx/);
});
