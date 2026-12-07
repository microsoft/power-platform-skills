'use strict';
// The older read's recorded outcomes (golden/older-read/*.json) were recorded on Windows, before that read was removed. Where a
// recorded line names a file in the output folder, the older read built that name with path.join, so the separator after `<out>` is
// the recording platform's (`\`), not part of what the read said. The expectation is therefore made with THIS platform's separator,
// here and only here; the command line's own output is compared as it is printed, never normalised.
//   a value             "spec": "<out>\\app-spec.json"                    (JSON for <out>\app-spec.json)
//   a JSON text inside  "emitted": "{\"spec\":\"<out>\\\\app-spec.json\"}" (the result line as printed, its `\` escaped once more)
const assert = require('node:assert/strict');
const path = require('node:path');

const RECORDED_AFTER_OUT = /<out>(\\\\|\\)/g;
const escaped = JSON.stringify(path.sep).slice(1, -1);

function onThisPlatform(value) {
  if (typeof value === 'string') return value.replace(RECORDED_AFTER_OUT, (_, sep) => `<out>${sep.length === 2 ? escaped : path.sep}`);
  if (Array.isArray(value)) return value.map(onThisPlatform);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, onThisPlatform(v)]));
  return value;
}

// The older read's outcome for one case, as recorded; the header says which route recorded it.
function olderCase(golden, key) {
  assert.equal(golden.source.route, 'older');
  assert.ok(golden.cases[key], key);
  return onThisPlatform(golden.cases[key]);
}

module.exports = { olderCase, onThisPlatform };
