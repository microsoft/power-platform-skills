'use strict';
// Versions this plugin's own manifest may hold whose digits are too many for a JavaScript number, with text after them so the
// contract compares them by those digits (engine/contract/app-spec.js compareVersions reads each dotted part with parseInt): the
// first part read as 1e21, the second, and a part of 310 digits read as Infinity. The download oracle's `version-*` cases and the
// teardown preview's old/new pairs run the command line with each (helpers/manifest-version-preload.js).
const HUGE_VERSIONS = Object.freeze({
  'huge-first': '1000000000000000000000oops',
  'huge-second': '2.1000000000000000000000oops',
  overflowing: `${'9'.repeat(310)}oops`,
});

module.exports = { HUGE_VERSIONS };
