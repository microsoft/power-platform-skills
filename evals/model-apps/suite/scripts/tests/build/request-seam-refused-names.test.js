'use strict'; // @test area=build layer=entry kind=pin
// A web resource name a maker may write in a spec — one with a '#', one with a line break — is looked up with the whole name as one
// percent-encoded $filter literal (odataFilterLiteral, engine/contract/odata.js): `#` is sent as %23 and the line break as %0A, so
// Node can neither drop a fragment nor remove a line break, and the lookup asks for exactly the name the spec gives. (Before, the
// '#' cut the literal off — the service answered 400 — and the line break was removed, so the lookup named another resource.)
// Neither name is made legal here: what the service answers to it is what the build acts on. Command level, over the route oracle's
// organisation: each run's requests, writes, request lines and ending are the recorded ones (helpers/request-seam-commands.js).
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const org = require('../helpers/route-oracle-org.js');
const { buildRun, summary, expected } = require('../helpers/request-seam-commands.js');

process.env.POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT = '1';

const SCRIPT = 'var Contoso = Contoso || {}; Contoso.version = 1;';
const declared = (name) => org.spec({ minimumPluginVersion: '2.21.0', webResources: [{ name, type: 'js', content: SCRIPT, reconcile: 'declared' }] });
const API = `${org.ENVIRONMENT}/api/data/v9.0`;

const withDir = async (fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seam-names-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

for (const [name, resource, lookup] of [
  ['build, a web resource name with a "#"', 'contoso_sales#east.js', "$filter=name%20eq%20%27contoso_sales%23east.js%27"],
  ['build, a web resource name with a line break', 'contoso_sales\neast.js', "$filter=name%20eq%20%27contoso_sales%0Aeast.js%27"],
]) {
  test(`${name}: its lookup carries the whole name as one encoded literal, and the build ends as recorded`, () => withDir(async (dir) => {
    const run = await buildRun(dir, declared(resource));
    const got = summary(run.sent, { exit: run.exit }, dir);
    assert.ok(got.reads.some((line) => line.startsWith(`GET ${API}/webresourceset?`) && line.endsWith(lookup)), `the lookup ending ${lookup} was sent`);
    assert.deepStrictEqual(got, expected(name, got));
  }));
}
