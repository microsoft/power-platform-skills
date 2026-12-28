#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const semver = require('./vendor/semver.cjs');

const PACKAGES = ['tamagui', '@tamagui/core', '@tamagui/config', '@tamagui/tailwind', '@tamagui/metro-plugin', '@tamagui/cli'];

// Some transitive Tamagui packages do not export package.json. Inspect the
// installed tree without loading package code or relying on those exports.
function installedManifest(from, name) {
  for (const directory of createRequire(from).resolve.paths(name)) {
    const file = path.join(directory, name, 'package.json');
    if (fs.existsSync(file)) return fs.realpathSync(file);
  }
  return null;
}

function inspectTamaguiSupport(projectRoot) {
  const manifestPath = path.join(path.resolve(projectRoot), 'package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const projectRequire = createRequire(manifestPath);
  const declared = { ...manifest.dependencies, ...manifest.devDependencies };
  const installed = {};
  const packagePaths = {};
  const issues = [];

  for (const name of PACKAGES) {
    let packagePath;
    try {
      packagePath = projectRequire.resolve(`${name}/package.json`);
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
      if (declared[name]) issues.push(`${name} is declared but not installed.`);
      continue;
    }
    const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
    if (pkg.name !== name || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(pkg.version)) {
      throw new Error(`Cannot determine the installed ${name} version.`);
    }
    installed[name] = pkg.version;
    packagePaths[name] = packagePath;
    if (declared[name] && semver.validRange(declared[name]) && !semver.satisfies(pkg.version, declared[name])) {
      issues.push(`${name}@${pkg.version} does not satisfy its declared ${declared[name]} requirement.`);
    }
  }

  const version = installed.tamagui || installed['@tamagui/core'];
  const major = version ? Number(version.split('.')[0]) : null;
  const family = major === 2 ? 'v2' : major === 3 ? 'v3' : version ? 'unsupported' : 'unconfigured';
  if (version) {
    for (const [name, installedVersion] of Object.entries(installed)) {
      if (installedVersion !== version) issues.push(`${name}@${installedVersion} does not match Tamagui ${version}.`);
    }
  }
  if (family === 'unsupported') issues.push(`Tamagui ${version} requires a separately reviewed migration.`);
  if (family === 'v3' && packagePaths['@tamagui/core']) {
    const appCore = fs.realpathSync(packagePaths['@tamagui/core']);
    const appTamagui = packagePaths.tamagui ? fs.realpathSync(packagePaths.tamagui) : null;
    const appWeb = installedManifest(appCore, '@tamagui/web') || installedManifest(manifestPath, '@tamagui/web');
    const host = installedManifest(manifestPath, '@microsoft/power-apps-native-host');
    const consumers = new Set([appTamagui, packagePaths['@tamagui/tailwind'], host].filter(Boolean));
    // Follow the Host's runtime and peer graph. Real paths break cycles and
    // distinguish separate theme contexts even when package versions match.
    for (const file of consumers) {
      const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [name, expected] of [['@tamagui/core', appCore], ['@tamagui/web', appWeb]]) {
        const actual = installedManifest(file, name);
        if (expected && actual && actual !== expected) {
          issues.push(`${pkg.name} resolves a different ${name} instance. Deduplicate the approved dependency tree before rendering.`);
        }
      }
      const dependencies = new Set(Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies }));
      if (file === host) dependencies.add('tamagui');
      for (const name of dependencies) {
        if (name !== 'tamagui' && !/^@tamagui\/[a-z0-9_-]+$/i.test(name)) continue;
        const child = installedManifest(file, name);
        if (!child) continue;
        if (file === host && name === 'tamagui' && appTamagui && child !== appTamagui) {
          issues.push(`${pkg.name} resolves a different tamagui instance. Deduplicate the approved dependency tree before rendering.`);
        }
        consumers.add(child);
      }
    }
  }
  const tailwindAvailable = family === 'v3'
    && Boolean(declared['@tamagui/tailwind'])
    && installed['@tamagui/core'] === version
    && installed['@tamagui/tailwind'] === version
    && issues.length === 0;

  return {
    family,
    installed,
    tailwindAvailable,
    syntax: family === 'v3' ? 'flat-values' : family === 'v2' ? 'v2-style-props' : null,
    issues,
  };
}

function newAppTailwindProblem(support) {
  if (support.tailwindAvailable && support.installed.tamagui) return null;
  return [
    'New app screens require a published template with matching Tamagui v3 and @tamagui/tailwind. Select a Tailwind-enabled template and install from its shipped lockfile.',
    ...support.issues,
  ].join(' ');
}

function main(argv) {
  if (argv.length !== 2 || argv[0] !== '--project-root' || !argv[1]) {
    throw new Error('Usage: node inspect-tamagui-support.js --project-root <app-directory>');
  }
  const result = inspectTamaguiSupport(argv[1]);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.issues.length || ['unsupported', 'unconfigured'].includes(result.family) ? 2 : 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[mobile-app] Cannot inspect Tamagui support: ${error.message}\n`);
    process.exitCode = 2;
  }
}

module.exports = { inspectTamaguiSupport, newAppTailwindProblem, main };
