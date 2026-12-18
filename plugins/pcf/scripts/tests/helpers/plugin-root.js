'use strict';
// Where the pcf suite and the plugin it tests live. The helpers pcf shares with model-apps (scripts/validate-plugin-copies.js) read
// their roots from this file, so the same bytes work in both plugins: model-apps keeps its suite outside the plugin folder
// (evals/model-apps/suite), while pcf's tests are still inside it, so here every root but the repository's is the plugin folder.
const path = require('node:path');

const PLUGIN_ROOT = path.resolve(__dirname, '..', '..', '..');
const TESTS_ROOT = PLUGIN_ROOT;
const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..', '..');
const TEST_DIRS = ['scripts/tests'];
const isTestPath = (rel) => rel === 'scripts/run-tests.js' || TEST_DIRS.some((d) => rel === d || rel.startsWith(`${d}/`));
const resolveNamed = (rel) => path.join(PLUGIN_ROOT, ...rel.split('/'));

module.exports = { TESTS_ROOT, REPO_ROOT, PLUGIN_ROOT, TEST_DIRS, isTestPath, resolveNamed };
