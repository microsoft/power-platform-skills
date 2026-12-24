'use strict';

/**
 * Power Pages OOB catalog — fetches the OOB components catalog for one
 * framework from the OOB components repo, the same way templates are fetched:
 * pinned to a commit, shallow sparse git checkout, cached per commit.
 *
 * The repo's root `frameworks.json` lists each framework's status and the
 * folders to download (`paths`), plus where the picker, index, registry items,
 * composites and AI-control assets live. Only the requested framework's
 * folders are downloaded.
 *
 * Cache layout: <cacheRoot>/<sha>/<framework>/ is a plain copy of the repo's
 * sparse checkout (repo-relative paths), completed by `.oob-catalog.json`.
 *
 * Overrides (tests, local development):
 *   POWERPAGES_OOB_CATALOG   use an existing checkout of the repo; nothing is fetched
 *   POWERPAGES_OOB_REPO_URL  git remote (URL or local path) instead of the default
 *   POWERPAGES_OOB_REF       branch, tag, or commit instead of the default branch
 *
 * Consumed by:
 *   - scripts/fetch-oob-catalog.js (CLI used by create-site)
 *   - scripts/lib/oob-resolver.js, scripts/get-oob-detail.js,
 *     scripts/lib/install-ai-controls.js (read a fetched catalog)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { ensurePrivateCacheRoot, assertValidSha } = require('./template-catalog');

const DEFAULT_OOB_REPO_URL = 'https://microsoft.ghe.com/bic/Pages.AI.git';
const DEFAULT_OOB_REF = 'powerpages-oob-comp';
const DEFAULT_FRAMEWORK = 'react';
const FRAMEWORKS_MANIFEST = 'frameworks.json';
const FRAMEWORKS_MANIFEST_VERSION = 1;
const CATALOG_MARKER = '.oob-catalog.json';
const CATALOG_MARKER_VERSION = 1;
const ENV_CATALOG_ROOT = 'POWERPAGES_OOB_CATALOG';
const ENV_REPO_URL = 'POWERPAGES_OOB_REPO_URL';
const ENV_REF = 'POWERPAGES_OOB_REF';
const FRAMEWORK_PATTERN = /^[a-z][a-z0-9-]*$/;
const RELATIVE_PATH_PATTERN = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;
const ENTRY_LOCATIONS = ['picker', 'index', 'registry', 'composites', 'aiControls'];

function getDefaultOobCacheRoot() {
  return path.join(os.homedir(), '.power-platform-skills', 'oob-cache');
}

function runGit(args, deps = {}) {
  const execFile = deps.execFileSync || execFileSync;
  return execFile('git', args, {
    encoding: 'utf8',
    timeout: deps.gitTimeoutMs || 120000,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Fail instead of waiting on a terminal credential prompt nobody can answer.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

function normalizeFramework(framework) {
  const value = String(framework || DEFAULT_FRAMEWORK).toLowerCase();
  if (!FRAMEWORK_PATTERN.test(value)) throw new Error(`Invalid framework: ${framework}`);
  return value;
}

function checkRelativePath(value, label) {
  if (
    typeof value !== 'string' ||
    !RELATIVE_PATH_PATTERN.test(value) ||
    value.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    throw new Error(`${FRAMEWORKS_MANIFEST}: invalid ${label}: ${JSON.stringify(value)}`);
  }
  return value;
}

function readFrameworksManifest(root) {
  const file = path.join(root, FRAMEWORKS_MANIFEST);
  if (!fs.existsSync(file)) throw new Error(`${FRAMEWORKS_MANIFEST} not found in ${root}`);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`${FRAMEWORKS_MANIFEST} is not valid JSON: ${err.message}`);
  }
  if (manifest.version !== FRAMEWORKS_MANIFEST_VERSION) {
    throw new Error(
      `Unsupported ${FRAMEWORKS_MANIFEST} version ${manifest.version} (expected ${FRAMEWORKS_MANIFEST_VERSION})`
    );
  }
  if (!manifest.frameworks || typeof manifest.frameworks !== 'object') {
    throw new Error(`${FRAMEWORKS_MANIFEST} has no "frameworks" object`);
  }
  checkRelativePath(manifest.cli, 'cli');
  return manifest;
}

function availableFrameworks(manifest) {
  return Object.keys(manifest.frameworks)
    .filter((name) => manifest.frameworks[name] && manifest.frameworks[name].status === 'available')
    .sort();
}

/** The validated entry for an available framework, or null when it is missing or not available yet. */
function frameworkEntry(manifest, framework) {
  const entry = manifest.frameworks[framework];
  if (!entry || entry.status !== 'available') return null;
  if (!Array.isArray(entry.paths) || entry.paths.length === 0) {
    throw new Error(`${FRAMEWORKS_MANIFEST}: ${framework}.paths must be a non-empty array`);
  }
  entry.paths.forEach((p, i) => checkRelativePath(p, `${framework}.paths[${i}]`));
  for (const key of ['picker', 'index', 'registry']) checkRelativePath(entry[key], `${framework}.${key}`);
  for (const key of ['composites', 'aiControls']) {
    if (entry[key] !== undefined) checkRelativePath(entry[key], `${framework}.${key}`);
  }
  return entry;
}

function readMarker(root) {
  const file = path.join(root, CATALOG_MARKER);
  if (!fs.existsSync(file)) return null;
  try {
    const marker = JSON.parse(fs.readFileSync(file, 'utf8'));
    return marker && marker.schemaVersion === CATALOG_MARKER_VERSION ? marker : null;
  } catch {
    return null;
  }
}

/**
 * Absolute locations inside a catalog root (a fetched cache entry, or any
 * checkout of the OOB components repo). The framework defaults to the one the
 * root was fetched for, else react. Throws when the framework is unavailable.
 */
function describeCatalog(root, { framework } = {}) {
  if (!root) throw new Error('OOB catalog root is required');
  const resolved = path.resolve(root);
  const marker = readMarker(resolved);
  const name = normalizeFramework(framework || (marker && marker.framework));
  const manifest = readFrameworksManifest(resolved);
  const entry = frameworkEntry(manifest, name);
  if (!entry) {
    throw new Error(
      `OOB components are not available for ${name} in ${resolved}. Available: ${availableFrameworks(manifest).join(', ') || 'none'}`
    );
  }
  const abs = (rel) => (rel ? path.join(resolved, ...rel.split('/')) : null);
  return {
    root: resolved,
    framework: name,
    sha: (marker && marker.sha) || null,
    ref: (marker && marker.ref) || null,
    repoUrl: (marker && marker.repoUrl) || null,
    cli: abs(manifest.cli),
    picker: abs(entry.picker),
    index: abs(entry.index),
    registry: abs(entry.registry),
    composites: abs(entry.composites),
    aiControls: abs(entry.aiControls),
    unpublished: Array.isArray(entry.unpublished) ? [...entry.unpublished] : [],
  };
}

/** Catalog root from an explicit value, else POWERPAGES_OOB_CATALOG. Throws when neither is set. */
function resolveCatalogRoot(explicit, env = process.env) {
  const root = explicit || env[ENV_CATALOG_ROOT];
  if (!root) {
    throw new Error(
      `OOB catalog root is required: pass --catalog <OOB_CATALOG_ROOT> (from fetch-oob-catalog.js) or set ${ENV_CATALOG_ROOT}.`
    );
  }
  return root;
}

function resolveOobRefToSha({ repoUrl, ref }, deps = {}) {
  if (/^[0-9a-f]{40}$/i.test(ref)) return ref.toLowerCase();
  const output = runGit(['ls-remote', repoUrl, ref], deps);
  const match = String(output || '').match(/^([0-9a-f]{40})\s+/im);
  if (!match) throw new Error(`git ls-remote did not resolve "${ref}" in ${repoUrl}`);
  return match[1].toLowerCase();
}

function isCompleteCatalog(dir, sha, framework) {
  const marker = readMarker(dir);
  return Boolean(
    marker && marker.sha === sha && marker.framework === framework && fs.existsSync(path.join(dir, FRAMEWORKS_MANIFEST))
  );
}

function available(catalog, extra) {
  return { ok: true, available: true, ...extra, ...catalog };
}

/**
 * Fetch (or reuse from cache) the catalog for one framework.
 *
 * @returns {{ok: true, available: true, cached: boolean, root, cli, picker, index, ...}
 *         | {ok: true, available: false, framework, sha, availableFrameworks: string[]}}
 *   Throws on git/network/access errors; callers treat that as "build without OOB".
 */
function fetchOobCatalog(options = {}, deps = {}) {
  const env = options.env || process.env;
  const framework = normalizeFramework(options.framework);

  if (env[ENV_CATALOG_ROOT]) {
    const root = path.resolve(env[ENV_CATALOG_ROOT]);
    const manifest = readFrameworksManifest(root);
    if (!frameworkEntry(manifest, framework)) {
      return { ok: true, available: false, framework, source: 'local', availableFrameworks: availableFrameworks(manifest) };
    }
    return available(describeCatalog(root, { framework }), { source: 'local', cached: true });
  }

  const repoUrl = options.repoUrl || env[ENV_REPO_URL] || DEFAULT_OOB_REPO_URL;
  const ref = options.ref || env[ENV_REF] || DEFAULT_OOB_REF;
  const sha = resolveOobRefToSha({ repoUrl, ref }, deps);
  assertValidSha(sha);

  const cacheRoot = ensurePrivateCacheRoot(options.cacheRoot || getDefaultOobCacheRoot());
  const catalogDir = path.join(cacheRoot, sha, framework);
  if (isCompleteCatalog(catalogDir, sha, framework)) {
    return available(describeCatalog(catalogDir, { framework }), { source: 'cache', cached: true });
  }

  fs.mkdirSync(path.dirname(catalogDir), { recursive: true, mode: 0o700 });
  const partial = `${catalogDir}.partial-${process.pid}-${Date.now()}`;
  fs.rmSync(partial, { recursive: true, force: true });
  try {
    runGit(['init', '--quiet', partial], deps);
    runGit(['-C', partial, 'remote', 'add', 'origin', repoUrl], deps);
    // Root files only (frameworks.json) until we know which folders the framework needs.
    runGit(['-C', partial, 'sparse-checkout', 'set', '--cone'], deps);
    runGit(['-C', partial, 'fetch', '--quiet', '--depth', '1', '--filter=blob:none', 'origin', sha], deps);
    runGit(['-C', partial, 'checkout', '--quiet', '--detach', 'FETCH_HEAD'], deps);

    const manifest = readFrameworksManifest(partial);
    const entry = frameworkEntry(manifest, framework);
    if (!entry) {
      fs.rmSync(partial, { recursive: true, force: true });
      return { ok: true, available: false, framework, sha, ref, repoUrl, availableFrameworks: availableFrameworks(manifest) };
    }

    runGit(['-C', partial, 'sparse-checkout', 'set', '--cone', '--', ...entry.paths], deps);
    fs.rmSync(path.join(partial, '.git'), { recursive: true, force: true });
    fs.writeFileSync(
      path.join(partial, CATALOG_MARKER),
      `${JSON.stringify({ schemaVersion: CATALOG_MARKER_VERSION, sha, framework, ref, repoUrl, fetchedAt: new Date().toISOString() }, null, 2)}\n`
    );
    describeCatalog(partial, { framework });

    // An incomplete or stale entry (no marker) is replaced; a concurrent fetch that won the race is reused.
    if (fs.existsSync(catalogDir)) {
      if (isCompleteCatalog(catalogDir, sha, framework)) {
        fs.rmSync(partial, { recursive: true, force: true });
        return available(describeCatalog(catalogDir, { framework }), { source: 'cache', cached: true });
      }
      fs.rmSync(catalogDir, { recursive: true, force: true });
    }
    fs.renameSync(partial, catalogDir);
  } catch (err) {
    fs.rmSync(partial, { recursive: true, force: true });
    throw err;
  }
  return available(describeCatalog(catalogDir, { framework }), { source: 'remote', cached: false });
}

module.exports = {
  DEFAULT_OOB_REPO_URL,
  DEFAULT_OOB_REF,
  DEFAULT_FRAMEWORK,
  FRAMEWORKS_MANIFEST,
  CATALOG_MARKER,
  ENV_CATALOG_ROOT,
  ENV_REPO_URL,
  ENV_REF,
  ENTRY_LOCATIONS,
  getDefaultOobCacheRoot,
  readFrameworksManifest,
  frameworkEntry,
  availableFrameworks,
  describeCatalog,
  resolveCatalogRoot,
  resolveOobRefToSha,
  fetchOobCatalog,
};
