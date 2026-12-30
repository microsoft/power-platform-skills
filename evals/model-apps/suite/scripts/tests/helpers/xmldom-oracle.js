'use strict';
// The pinned xmldom parser the strict XML reader's oracle test (strict-xml-oracle.test.js) holds the reader to, and the check that it is
// the parser the vendored SDK bundles.
//
// It used to be taken from the process: the bundle's first XML parse installed xmldom as `globalThis.DOMParser`. The bundle no longer
// writes any global (the SDK's own hosting steps bind its XML names to the module it imports), so the oracle is installed beside the
// tests instead: CI installs the package at the version the vendored SDK's provenance records (thirdPartyPackages['@xmldom/xmldom']) and
// names its folder in XMLDOM_ORACLE_PATH (.github/workflows/model-apps-script-tests.yml). A folder of another package or another version
// is refused, so a pin moved on one side only fails loudly instead of proving the reader against some other parser.
//
// Where the variable is not set the oracle tests skip - except in CI (GITHUB_ACTIONS), where its absence is a failure: the proof must run
// there, on every system and Node version of the matrix.
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('./plugin-root.js');

const PACKAGE = '@xmldom/xmldom';
const IN_CI = Boolean(process.env.GITHUB_ACTIONS);
const PROVENANCE = path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.provenance.json');

// The version the vendored SDK bundles, as its provenance records it.
function bundledVersion() {
  const recorded = JSON.parse(fs.readFileSync(PROVENANCE, 'utf8')).thirdPartyPackages;
  const version = recorded && recorded[PACKAGE];
  if (!version) throw new Error(`the vendored SDK's provenance records no ${PACKAGE} version (thirdPartyPackages)`);
  return version;
}

let loaded;
// { DOMParser, version, from }, or null where XMLDOM_ORACLE_PATH is not set outside CI. Throws for a missing variable in CI, a folder that
// is not the package, or another version than the bundle's.
function xmldomOracle() {
  if (loaded !== undefined) return loaded;
  const from = process.env.XMLDOM_ORACLE_PATH;
  if (!from) {
    if (IN_CI) throw new Error(`XMLDOM_ORACLE_PATH is not set: CI must install ${PACKAGE}@${bundledVersion()} and name its folder there`);
    return (loaded = null);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
  const want = bundledVersion();
  if (manifest.name !== PACKAGE || manifest.version !== want) {
    throw new Error(`XMLDOM_ORACLE_PATH names ${manifest.name}@${manifest.version}; the vendored SDK bundles ${PACKAGE}@${want}`);
  }
  const { DOMParser } = require(path.resolve(from));
  if (typeof DOMParser !== 'function') throw new Error(`${from} exports no DOMParser`);
  return (loaded = { DOMParser, version: manifest.version, from });
}

// The `skip` option of an oracle test: false where the oracle is there, and in CI (where its absence then fails the test, through
// xmldomOracle); the reason elsewhere.
function skipWithoutOracle() {
  if (IN_CI || process.env.XMLDOM_ORACLE_PATH) return false;
  return `no xmldom oracle: set XMLDOM_ORACLE_PATH to a ${PACKAGE}@${bundledVersion()} package to run it`;
}

module.exports = { xmldomOracle, skipWithoutOracle, bundledVersion, PACKAGE };
