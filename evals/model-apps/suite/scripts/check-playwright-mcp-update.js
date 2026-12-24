#!/usr/bin/env node
'use strict';
// Maintainer check, run by hand before a release: reports whether the npm registry holds a newer
// version of the browser tool than the one the launcher pins (plugins/model-apps/scripts/launch-playwright-mcp.js).
//
//   node scripts/check-playwright-mcp-update.js
//
// It reads the registry, so it needs the network; no test starts it (the tests give `check` a stand-in for the
// registry call). It changes nothing: a newer version is adopted by editing the pinned constant in an ordinary change,
// after a browser smoke. It compares against every PUBLISHED version, not the registry's `latest` tag, which a
// publisher can move backwards or leave behind. Pre-release versions count only when the pin is itself one.
// Exit code: 0 the pin is the newest eligible version (or newer), 1 a newer version exists, 2 the pin or the
// registry's answer could not be read.

const { buildMcpArgs } = require('../../../../plugins/model-apps/scripts/launch-playwright-mcp.js');
const { spawnResultSync } = require('../../../../plugins/model-apps/scripts/host/process-runner.js');

const PACKAGE = '@playwright/mcp';

// Strict SemVer 2.0.0 (https://semver.org/#semantic-versioning-200): MAJOR.MINOR.PATCH without leading zeros, then an
// optional `-` pre-release of dot-separated identifiers that are non-empty, made of [0-9A-Za-z-], with numeric ones
// free of leading zeros. Accepts `0.0.86` and `0.0.79-alpha-1787869812000`; refuses `0.0.87-rc.` (empty identifier),
// `01.0.0`, `v1.0.0`, `1.0`, ranges and tags. Build metadata (`+build`) is refused for the pin: a pin names one published
// version. A version the REGISTRY lists may carry build metadata (`1.0.1+build.7`); that is valid SemVer and has no effect
// on precedence, so `PUBLISHED` accepts it and the comparison ignores it.
const IDENTIFIER = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const CORE = `(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${IDENTIFIER}(?:\\.${IDENTIFIER})*))?`;
const VERSION = new RegExp(`^${CORE}$`);
const PUBLISHED = new RegExp(`^${CORE}(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);

function isExactVersion(value) {
  return typeof value === 'string' && VERSION.test(value);
}

function isPublishedVersion(value) {
  return typeof value === 'string' && PUBLISHED.test(value);
}

// The launcher's package argument reads `@playwright/mcp@0.0.86`; the version is what follows the LAST `@`
// (the scope's leading `@` is part of the name).
function pinnedVersion(args = buildMcpArgs('chrome')) {
  const spec = args[1];
  return spec.slice(spec.lastIndexOf('@') + 1);
}

// -1, 0 or 1 for two digit strings without leading zeros. Compared by length, then as text, because a `Number` loses
// precision above 2^53 (`9007199254740992` and `9007199254740993` would read as equal) and SemVer puts no limit on size.
function compareNumeric(x, y) {
  if (x.length !== y.length) return x.length < y.length ? -1 : 1;
  if (x === y) return 0;
  return x < y ? -1 : 1;
}

// -1, 0 or 1, by SemVer precedence (https://semver.org/#spec-item-11): the three numbers compare as numbers; a version
// with a pre-release part sorts before the same MAJOR.MINOR.PATCH without one; pre-release identifiers compare left to
// right, numeric ones as numbers (so `rc.10` is above `rc.2`), numeric below alphanumeric, alphanumeric as text, and a
// shorter list below a longer one that begins with it. Build metadata is ignored.
function compareVersions(a, b) {
  const left = isPublishedVersion(a) ? PUBLISHED.exec(a) : null;
  const right = isPublishedVersion(b) ? PUBLISHED.exec(b) : null;
  if (!left || !right) throw new Error(`not an exact version: ${left ? b : a}`);
  for (let i = 1; i <= 3; i += 1) {
    const difference = compareNumeric(left[i], right[i]);
    if (difference !== 0) return difference;
  }
  if (left[4] === right[4]) return 0;
  if (left[4] === undefined) return 1;
  if (right[4] === undefined) return -1;
  const leftIds = left[4].split('.');
  const rightIds = right[4].split('.');
  for (let i = 0; i < Math.min(leftIds.length, rightIds.length); i += 1) {
    const x = leftIds[i];
    const y = rightIds[i];
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) return compareNumeric(x, y);
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    return x < y ? -1 : 1;
  }
  if (leftIds.length === rightIds.length) return 0;
  return leftIds.length < rightIds.length ? -1 : 1;
}

// One line of what the registry said, for an error message: a proxy or shim can answer with a long, many-line body.
function preview(text) {
  return String(text).split(/\r?\n/)[0].slice(0, 80);
}

// `npm view @playwright/mcp versions --json` answers every published version as a JSON array, oldest first:
//   ["0.0.1","0.0.2", ... ,"0.0.86"]
// A package with a single version answers a bare string, `"0.0.1"`. Anything else, or any entry that is not an exact
// version, is an unusable answer rather than something to skip: skipping could hide the newest version.
function publishedVersions(run = spawnResultSync) {
  const result = run('npm', ['view', PACKAGE, 'versions', '--json'], { encoding: 'utf8', timeout: 60000 });
  if (result.error || result.status !== 0) {
    const reason = result.error ? result.error.message : preview(String(result.stderr || '').trim());
    throw new Error(`could not read the registry: ${reason || `npm exited with ${result.status}`}`);
  }
  const text = String(result.stdout || '').trim();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`the registry answered "${preview(text)}", which is not a list of versions`);
  }
  const list = typeof parsed === 'string' ? [parsed] : parsed;
  if (!Array.isArray(list) || list.length === 0) throw new Error(`the registry answered "${preview(text)}", which is not a list of versions`);
  const bad = list.find((entry) => !isPublishedVersion(entry));
  if (bad !== undefined) throw new Error(`the registry listed "${preview(bad)}", which is not a version`);
  return list;
}

// A pre-release is a version with a `-` part BEFORE any build metadata: `1.0.1+build-7` has a hyphen but is a release.
function isPrerelease(version) {
  return PUBLISHED.exec(version)[4] !== undefined;
}

function newestEligible(versions, pinned) {
  const eligible = versions.filter((version) => isPrerelease(pinned) || !isPrerelease(version));
  if (eligible.length === 0) throw new Error('the registry lists no version to compare with');
  return eligible.reduce((best, version) => (compareVersions(version, best) > 0 ? version : best));
}

function check({ pinned = pinnedVersion(), run = spawnResultSync } = {}) {
  let newest;
  try {
    if (!isExactVersion(pinned)) throw new Error(`the launcher's version "${preview(pinned)}" is not an exact version`);
    newest = newestEligible(publishedVersions(run), pinned);
  } catch (error) {
    return { code: 2, message: `${PACKAGE}: ${error.message}\n` };
  }
  const kind = isPrerelease(pinned) ? 'newest published version' : 'newest published release';
  if (compareVersions(pinned, newest) >= 0) {
    return { code: 0, message: `${PACKAGE}: the launcher is pinned to ${pinned}, the ${kind} is ${newest}. Nothing to update.\n` };
  }
  return {
    code: 1,
    message: `${PACKAGE}: the launcher is pinned to ${pinned}; ${newest} is published.\n`
      + 'Review the release, change PLAYWRIGHT_MCP_VERSION in plugins/model-apps/scripts/launch-playwright-mcp.js, and run a browser smoke before merging.\n',
  };
}

if (require.main === module) {
  const { code, message } = check();
  (code === 2 ? process.stderr : process.stdout).write(message);
  process.exitCode = code;
}

module.exports = { check, compareVersions, isExactVersion, isPublishedVersion, newestEligible, pinnedVersion, publishedVersions };
