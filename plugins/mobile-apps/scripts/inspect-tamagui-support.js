#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const semver = require('./vendor/semver.cjs');

const PACKAGES = ['tamagui', '@tamagui/core', '@tamagui/config', '@tamagui/tailwind', '@tamagui/metro-plugin', '@tamagui/cli'];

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
    const consumers = ['tamagui', '@tamagui/tailwind']
      .filter(name => packagePaths[name])
      .map(name => ({ name, packagePath: packagePaths[name] }));

    // PowerAppsProvider lives in @microsoft/power-apps-native-host. If the Host
    // resolves its own nested Tamagui/core subtree, screens and provider end up
    // on separate React theme contexts even when version strings match.
    let hostPackagePath = null;
    try {
      hostPackagePath = projectRequire.resolve('@microsoft/power-apps-native-host/package.json');
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
    if (hostPackagePath) {
      consumers.push({ name: '@microsoft/power-apps-native-host', packagePath: hostPackagePath });
    }

    for (const { name, packagePath } of consumers) {
      const consumerRequire = createRequire(packagePath);
      try {
        const consumerCore = consumerRequire.resolve('@tamagui/core/package.json');
        if (fs.realpathSync(consumerCore) !== appCore) {
          issues.push(`${name} resolves a different @tamagui/core instance. Deduplicate the approved dependency tree before rendering.`);
        }
      } catch (error) {
        if (error.code !== 'MODULE_NOT_FOUND') throw error;
      }
      if (name === '@microsoft/power-apps-native-host') {
        try {
          const hostTamagui = consumerRequire.resolve('tamagui/package.json');
          if (appTamagui && fs.realpathSync(hostTamagui) !== appTamagui) {
            issues.push(`${name} resolves a different tamagui instance. Deduplicate the approved dependency tree before rendering.`);
          }
          const hostTamaguiCore = createRequire(hostTamagui).resolve('@tamagui/core/package.json');
          if (fs.realpathSync(hostTamaguiCore) !== appCore) {
            issues.push(`${name} resolves a different @tamagui/core instance via tamagui. Deduplicate the approved dependency tree before rendering.`);
          }
        } catch (error) {
          if (error.code !== 'MODULE_NOT_FOUND') throw error;
        }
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
