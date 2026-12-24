'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const {
  CATALOG_MARKER,
  describeCatalog,
  fetchOobCatalog,
  resolveCatalogRoot,
} = require('../lib/oob-catalog');

const FIXTURE = path.join(__dirname, 'fixtures', 'oob-catalog');
const CLI = path.join(__dirname, '..', 'fetch-oob-catalog.js');

function tmp(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `oob-catalog-${label}-`));
}

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
}

/** A local git repo shaped like the OOB components repo, plus a folder no framework lists. */
function makeRepo(mutate) {
  const repo = tmp('repo');
  fs.cpSync(FIXTURE, repo, { recursive: true });
  fs.mkdirSync(path.join(repo, 'playground'));
  fs.writeFileSync(path.join(repo, 'playground', 'app.tsx'), 'export {};\n');
  if (mutate) mutate(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'catalog');
  return { repo, sha: git(repo, 'rev-parse', 'HEAD') };
}

const noEnv = {};

test('fetchOobCatalog downloads only the framework paths, pinned to the commit', () => {
  const { repo, sha } = makeRepo();
  const cacheRoot = tmp('cache');
  const result = fetchOobCatalog({ repoUrl: repo, ref: 'main', cacheRoot, env: noEnv });

  assert.equal(result.ok, true);
  assert.equal(result.available, true);
  assert.equal(result.source, 'remote');
  assert.equal(result.cached, false);
  assert.equal(result.sha, sha);
  assert.equal(result.root, path.join(cacheRoot, sha, 'react'));
  for (const key of ['picker', 'index', 'registry', 'composites', 'aiControls', 'cli']) {
    assert.ok(fs.existsSync(result[key]), `${key} should exist at ${result[key]}`);
  }
  assert.deepEqual(result.unpublished, ['NLSearchBar', 'SummaryControl']);
  assert.equal(fs.existsSync(path.join(result.root, 'playground')), false, 'unlisted folders are not downloaded');
  assert.equal(fs.existsSync(path.join(result.root, '.git')), false);
  assert.ok(fs.existsSync(path.join(result.root, CATALOG_MARKER)));
  assert.deepEqual(
    fs.readdirSync(path.join(cacheRoot, sha)),
    ['react'],
    'no partial directories are left behind'
  );
});

test('fetchOobCatalog reuses the cached commit without fetching again', () => {
  const { repo } = makeRepo();
  const cacheRoot = tmp('cache');
  const first = fetchOobCatalog({ repoUrl: repo, ref: 'main', cacheRoot, env: noEnv });

  const calls = [];
  const execFileSyncSpy = (cmd, args, opts) => {
    calls.push(args[0]);
    return execFileSync(cmd, args, opts);
  };
  const second = fetchOobCatalog({ repoUrl: repo, ref: 'main', cacheRoot, env: noEnv }, { execFileSync: execFileSyncSpy });
  assert.equal(second.source, 'cache');
  assert.equal(second.cached, true);
  assert.equal(second.root, first.root);
  assert.deepEqual(calls, ['ls-remote'], 'only the ref is resolved');
});

test('fetchOobCatalog reports a framework that is not available yet', () => {
  const { repo, sha } = makeRepo();
  const cacheRoot = tmp('cache');
  const result = fetchOobCatalog({ repoUrl: repo, ref: 'main', framework: 'vue', cacheRoot, env: noEnv });
  assert.equal(result.ok, true);
  assert.equal(result.available, false);
  assert.equal(result.framework, 'vue');
  assert.deepEqual(result.availableFrameworks, ['react']);
  assert.deepEqual(fs.readdirSync(path.join(cacheRoot, sha)), [], 'nothing is cached');
});

test('fetchOobCatalog rejects manifest paths that escape the checkout', () => {
  const { repo } = makeRepo((dir) => {
    const file = path.join(dir, 'frameworks.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    manifest.frameworks.react.paths.push('../outside');
    fs.writeFileSync(file, JSON.stringify(manifest));
  });
  assert.throws(
    () => fetchOobCatalog({ repoUrl: repo, ref: 'main', cacheRoot: tmp('cache'), env: noEnv }),
    /invalid react\.paths\[5\]/
  );
});

test('POWERPAGES_OOB_CATALOG uses a local checkout without running git', () => {
  const deps = {
    execFileSync: () => {
      throw new Error('git must not run');
    },
  };
  const result = fetchOobCatalog({ env: { POWERPAGES_OOB_CATALOG: FIXTURE } }, deps);
  assert.equal(result.available, true);
  assert.equal(result.source, 'local');
  assert.equal(result.root, path.resolve(FIXTURE));
  assert.equal(result.index, path.join(FIXTURE, 'react', 'OOB_INDEX.md'));
});

test('describeCatalog and resolveCatalogRoot fail clearly', () => {
  assert.throws(() => resolveCatalogRoot(undefined, {}), /--catalog <OOB_CATALOG_ROOT>/);
  assert.throws(() => describeCatalog(FIXTURE, { framework: 'vue' }), /not available for vue.*Available: react/);
  assert.throws(() => describeCatalog(os.tmpdir()), /frameworks\.json not found/);
});

test('fetch-oob-catalog CLI prints the catalog JSON, and ok:false (exit 0) when the fetch fails', () => {
  const { repo, sha } = makeRepo();
  const cacheRoot = tmp('cache');
  const env = { ...process.env };
  delete env.POWERPAGES_OOB_CATALOG;

  const okRun = spawnSync(process.execPath, [CLI, '--repo-url', repo, '--ref', 'main', '--cacheRoot', cacheRoot], {
    encoding: 'utf8',
    env,
  });
  assert.equal(okRun.status, 0, okRun.stderr);
  const ok = JSON.parse(okRun.stdout);
  assert.equal(ok.available, true);
  assert.equal(ok.sha, sha);

  const badRun = spawnSync(
    process.execPath,
    [CLI, '--repo-url', path.join(tmp('missing'), 'nope'), '--ref', 'main', '--cacheRoot', cacheRoot],
    { encoding: 'utf8', env }
  );
  assert.equal(badRun.status, 0);
  const bad = JSON.parse(badRun.stdout);
  assert.equal(bad.ok, false);
  assert.ok(bad.error);
});
