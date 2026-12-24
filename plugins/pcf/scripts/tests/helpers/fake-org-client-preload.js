'use strict';
// Loaded with `node --require` ahead of pcf-inventory.js or verify-pcf.js: lib/pcf-dataverse.js's makePcfSdk builds the REAL SDK with the
// arguments the script passes it, over an HTTP client that answers a small org from memory instead of the network (one unmanaged
// control, one main form on `account` with nothing bound). So the script runs its own code path end to end — flags, the SDK, the reads,
// the printer — with no Dataverse and no Azure CLI, and a test can see what it left on disk.
const path = require('node:path');

const target = require.resolve(path.join(__dirname, '..', '..', 'lib', 'pcf-dataverse.js'));
const real = require(target);

const FORM_ID = '22222222-2222-4222-8222-222222222222';
const DEFAULT_FORMXML = '<form><tabs><tab><columns><column><sections><section><rows><row><cell id="{c1}"><control id="name" datafieldname="name" classid="{4273EDBD-AC1D-40D3-9FB2-095C621B552D}" /></cell></row></rows></section></sections></column></columns></tab></tabs></form>';
// A test that needs the form to carry the control passes its FormXML here; it is read per process, so each spawned script sees its own.
const FORMXML = process.env.PCF_FAKE_ORG_FORMXML || DEFAULT_FORMXML;

function answer(url) {
  const text = decodeURIComponent(String(url));
  const body = (value) => ({ status: 200, headers: {}, body: value });
  if (/EntityDefinitions\(LogicalName='customcontrol'\)/.test(text)) return body({ EntitySetName: 'customcontrols' });
  if (/EntityDefinitions\(LogicalName='systemform'\)/.test(text)) return body({ EntitySetName: 'systemforms' });
  if (/\/customcontrols\?/.test(text)) {
    return body({ value: [{ customcontrolid: '11111111-1111-4111-8111-111111111111', name: 'new_Contoso.StarRating', version: '1.0.0', componentstate: 0, ismanaged: false }] });
  }
  if (/\/systemforms\?/.test(text)) return body({ value: [{ formid: FORM_ID, name: 'Information', type: 2 }] });
  if (text.includes(`systemforms(${FORM_ID})`)) return body({ formxml: FORMXML });
  throw new Error(`unexpected read ${text}`);
}

const refuse = async () => { throw new Error('this fake org answers reads only'); };
const httpClient = { get: async (url) => answer(url), post: refuse, patch: refuse, delete: refuse };

// The script's own `require('./lib/pcf-dataverse.js')` resolves to the same file, so it is handed this object from the module cache.
require.cache[target].exports = {
  ...real,
  makePcfSdk: (env, workspaceDir) => real.makePcfSdk(env, workspaceDir, httpClient),
};
