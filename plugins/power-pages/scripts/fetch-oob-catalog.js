#!/usr/bin/env node
'use strict';

// Fetches (or reuses from cache) the OOB components catalog for one framework.
// Prints JSON: {ok, available, root, sha, cli, picker, index, ...}. Exits 0 even
// on failure ({ok:false,error}) so create-site can fall back to a generative build.

const { fetchOobCatalog, DEFAULT_FRAMEWORK } = require('./lib/oob-catalog');
const { runBestEffortJsonCli } = require('./lib/template-cli-args');

function parseArgs(argv) {
  const value = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    framework: value('--framework') || DEFAULT_FRAMEWORK,
    repoUrl: value('--repo-url'),
    ref: value('--ref'),
    cacheRoot: value('--cacheRoot'),
  };
}

function run(argv = process.argv.slice(2), deps = {}) {
  return fetchOobCatalog(parseArgs(argv), deps);
}

if (require.main === module) {
  runBestEffortJsonCli(() => run());
}

module.exports = { parseArgs, run };
