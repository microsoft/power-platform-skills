'use strict';
// FROZEN ORACLE — do not edit. The removal of empty elements as lib/publication-barrier.js (screenPublish) and
// engine/gates/publish-trim.js (publishesSomething) both made it before it became one scan linear in the text: their
// EMPTY_ELEMENT replaced with '' again and again until the text stopped changing — one pass a level of nesting, so
// quadratic in a deeply nested ParameterXml. scripts/tests/empty-elements-linear.test.js pins its SHA-256 and reads the
// live scan against it: the same text for every input, in less work. Kept as a file (not read from Git at test time)
// because CI clones are shallow. Remove it with that test once the old reading is no longer worth comparing with.

const EMPTY_ELEMENT = /<([A-Za-z_][\w.-]*)(\s[^<>]*)?>\s*<\/\1>|<[A-Za-z_][\w.-]*(\s[^<>]*)?\/>/g;

function withoutEmptyElements(xml) {
  let rest = xml;
  for (let before = null; before !== rest;) {
    before = rest;
    rest = rest.replace(EMPTY_ELEMENT, '');
  }
  return rest;
}

module.exports = { EMPTY_ELEMENT, withoutEmptyElements };
