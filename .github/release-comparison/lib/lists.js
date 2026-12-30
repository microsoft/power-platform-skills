'use strict';
// The released version (released.json) and the reviewed differences from it (reviewed/*.json): the one place both are read.
//
// A reviewed list says which release its differences are from (`since`, a commit). One that is of another release is refused, so entries that explained the
// last release can neither pile up nor explain a difference from the next one: next-release.js empties the lists as it moves released.json.
//
// A difference is one row, and what many rows share is said once, under the row's first word:
//   "reasons": { "raw-post-once": { "why": "…", "affected": "…", "changelog": "…" or null, "test": "…" } }
//   "rows": [ ["raw-post-once", ["raw-post-500"], "stderr", "added", "POST outcome unknown (HTTP 500)…", 1], … ]
// that is [reason, scenarios, part, change, subject, how many in each scenario, before, after]. The last two are left out where they are the subject
// itself: a line that was added or removed. Values are exact; there are no patterns.
const fs = require('node:fs');
const path = require('node:path');

const TOOL = path.resolve(__dirname, '..');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
/** Whether a text says why: words, and not the "?" a row is offered with. */
const isReason = (text) => /\p{L}{2}.*\s.*\p{L}{2}/su.test(String(text || ''));
const releasedIn = (dir) => readJson(path.join(dir, 'released.json'));

function reviewed(name, dir = TOOL) {
  const { released } = releasedIn(dir);
  const list = readJson(path.join(dir, 'reviewed', `${name}.json`));
  if (list.since !== released.commit) throw new Error(`reviewed/${name}.json holds differences from ${list.since}, and the released version is ${released.version} (${released.commit}): move on with next-release.js, which empties the lists`);
  return list;
}

/** The rows of a list in the form of the suite's approved-changes.json, which its comparison reads. */
function entriesOf(rows, reasons, firstId) {
  return rows.map(([reason, scenarios, part, change, subject, count, before = change === 'removed' ? subject : null, after = change === 'added' ? subject : null], i) => ({
    id: `CLI-${firstId + i}`, unit: reason, match: { scenarios, part, change, subject }, before, after, count, ...reasons[reason],
  }));
}

/** The rows that would explain `differences`, one a line, for a person to give each its reason in place of "?". */
function rowsFor(differences) {
  const groups = new Map();
  for (const { scenario, part, change, subject, before = null, after = null } of differences) {
    const itself = before === (change === 'removed' ? subject : null) && after === (change === 'added' ? subject : null);
    const key = JSON.stringify([part, change, subject, ...(itself ? [] : [before, after])]);
    if (!groups.has(key)) groups.set(key, new Map());
    groups.get(key).set(scenario, (groups.get(key).get(scenario) || 0) + 1);
  }
  const rows = [...groups].flatMap(([key, counts]) => [...new Set(counts.values())].map((count) => {
    const [part, change, subject, ...values] = JSON.parse(key);
    return ['?', [...counts].filter(([, n]) => n === count).map(([scenario]) => scenario), part, change, subject, count, ...values];
  }));
  return rows.map((row) => `    ${JSON.stringify(row)},\n`).join('');
}

/** What a run on Windows is held to. */
function windowsEntries() {
  const { reasons, rows } = reviewed('windows');
  return entriesOf(rows, reasons, 90001);
}

/**
 * What a run on Linux is held to, the short check: the suite's own list of approved changes, as far as it was written since the release, and the rows of
 * reviewed/linux.json. That list is only ever added to, so an entry that holds a value of an earlier release, or of Windows, is named in `supersedes`.
 */
function linuxEntries(cli) {
  const { supersedes, reasons, rows } = reviewed('linux');
  const { entries, problems } = cli.entriesBetween(cli.approvedAt(releasedIn(TOOL).released.commit), cli.approvedAt(null));
  const unknown = supersedes.filter((id) => !entries.some((e) => e.id === id));
  return { entries: [...entries.filter((e) => !supersedes.includes(e.id)), ...entriesOf(rows, reasons, 9001)], problems: [...problems, ...unknown.map((id) => `reviewed/linux.json supersedes ${id}, which is not there`)] };
}

const entriesHere = (cli) => {
  if (process.platform === 'win32') return windowsEntries();
  const { entries, problems } = linuxEntries(cli);
  if (problems.length) throw new Error(problems.join('; '));
  return entries;
};

module.exports = { TOOL, readJson, isReason, reviewed, entriesOf, rowsFor, windowsEntries, linuxEntries, entriesHere, ...releasedIn(TOOL) };