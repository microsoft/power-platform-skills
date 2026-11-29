'use strict';
// Which package an SDK checkout holds, and the package names the build makes from it.
//
// The SDK lives in another repository and this one is public, so the build does not write that repository's package names down.
// The SDK package's own name is read from the checkout's package.json when the build runs. The sibling packages the bundle stubs
// or redirects are published under the same scope, so they are kept here by their unscoped names and joined to that scope at build
// time: for the scope the SDK is published under, the filters below are the ones a written-out list would give.
const fs = require('node:fs');
const path = require('node:path');

// Where the SDK package sits in a checkout. `cds-maker-sdk` is also the name the vendored files carry (../vendor/cds-maker-sdk*.cjs).
const SDK_FOLDER = 'packages/cds-maker-sdk';

// A scoped npm package name, "@scope/name": lower case, URL-safe characters, no leading dot or underscore.
// https://docs.npmjs.com/cli/v10/configuring-npm/package-json#name
const SCOPED_NAME = /^(@[a-z0-9][a-z0-9._~-]*)\/([a-z0-9][a-z0-9._~-]*)$/;

/**
 * The SDK package of a checkout, as its own package.json names it:
 *   { "name": "@scope/name", "version": "…", … }
 * A package with no scoped name is refused rather than given a scope: every stubbed and redirected sibling is matched under that
 * scope, so a guessed one would bundle the real packages without a word.
 * @param {string} sdkRoot the checkout's root folder
 * @returns {{ name: string, scope: string, dir: string }} `scope` with its '@', `dir` the package's folder
 */
function readSdkPackage(sdkRoot) {
  const file = path.join(sdkRoot, ...SDK_FOLDER.split('/'), 'package.json');
  let name;
  try {
    name = JSON.parse(fs.readFileSync(file, 'utf8')).name;
  } catch (error) {
    throw new Error(`cannot read the SDK package's name from ${file}: ${error.message}`);
  }
  const scoped = typeof name === 'string' ? SCOPED_NAME.exec(name) : null;
  if (!scoped) throw new Error(`the SDK package's name in ${file} is not a scoped npm name ("@scope/name"), so the scope of the packages to stub is not known`);
  return { name, scope: scoped[1], dir: path.dirname(file) };
}

// Packages of the SDK's scope that its designer packages pull in but the headless serialize-and-push path never runs: browser
// shell, sign-in, UI, localization and storage infrastructure. They read browser globals at import and are most of an unstubbed
// bundle's size, and some embed ownership metadata that must not ship in a public repository. Unscoped names; see stubFilter.
const SCOPED_STUBS = [
  'shell-authentication', 'authentication',
  'powerapps-ui-common', 'shell-telemetry',
  'shell-icm-info', 'shell-localization',
  'shell-embedding', 'shell-persistent-storage',
  'shell-storage',
];
// A telemetry API package of the scope, whatever its one-word prefix, is stubbed for the same reason. A pattern over the unscoped
// name (not escaped: it is written here, never read from input).
const SCOPED_STUB_PATTERNS = ['[a-z0-9]+-telemetry-api'];
// The same kind of infrastructure from outside the SDK's scope: data fetching, experimentation, React, routing and localization.
const THIRD_PARTY_STUBS = [
  '@tanstack/react-query', '@tanstack/query-core', '@skype/ecsclient',
  'react', 'react-dom', 'react-is', 'react-fast-compare', 'react-helmet',
  'react-router', 'react-router-dom', 'react-side-effect', 'prop-types',
  'i18next', 'react-i18next',
];
// The one package the SDK's hosted build redirects to a shim of its own instead of the generic stub (build-v2.js hostedRedirects).
const HOSTED_REDIRECT = 'shell-telemetry';

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Matches an import of a stubbed package or of a path under one, and nothing else: `<name>` or `<name>/…`, never `<name>-more`.
 * @param {string} scope the SDK package's scope, with its '@'
 * @returns {RegExp}
 */
function stubFilter(scope) {
  const scoped = [...SCOPED_STUBS.map(escapeRe), ...SCOPED_STUB_PATTERNS].map((name) => `${escapeRe(scope)}/${name}`);
  return new RegExp(`^(${[...scoped, ...THIRD_PARTY_STUBS.map(escapeRe)].join('|')})(/|$)`);
}

/**
 * Matches an import of the redirected package or of a path under it.
 * @param {string} scope the SDK package's scope, with its '@'
 * @returns {RegExp}
 */
function hostedRedirectFilter(scope) {
  return new RegExp(`^${escapeRe(scope)}/${escapeRe(HOSTED_REDIRECT)}(/.*)?$`);
}

module.exports = { SDK_FOLDER, SCOPED_STUBS, THIRD_PARTY_STUBS, readSdkPackage, stubFilter, hostedRedirectFilter };
