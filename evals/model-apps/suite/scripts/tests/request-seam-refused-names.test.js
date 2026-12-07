'use strict'; // @test area=build layer=entry kind=pin
// A web resource name a maker may write in a spec — one with a '#', one with a line break — is looked up as the raw Dataverse
// client looked it up before the engine's request seam (engine/transport/dataverse-requests.js) sent through the SDK's request
// call: the SDK's request call refuses such a path before sending it, and the seam then sends it on the raw client, so Node puts
// on the wire what it put there before (the fragment dropped, the line break removed). Neither name is made legal or given another
// meaning here: what the service answers is what it answered. Command level, over the route oracle's organisation: each run's
// requests, writes, request lines and ending are the ones recorded from the code before the seam (helpers/request-seam-commands.js).
require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const org = require('./helpers/route-oracle-org.js');
const { buildRun, summary, expected } = require('./helpers/request-seam-commands.js');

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
  // The fragment never reaches the wire: the lookup's literal is left unterminated, and the organisation answers 400 to it.
  ['build, a web resource name with a "#"', 'contoso_sales#east.js', "$filter=name%20eq%20%27contoso_sales"],
  // The line break never reaches the wire: the lookup names 'contoso_saleseast.js'.
  ['build, a web resource name with a line break', 'contoso_sales\neast.js', "$filter=name%20eq%20%27contoso_saleseast.js%27"],
]) {
  test(`${name}: its lookup is sent as it was, and the build ends as it did`, () => withDir(async (dir) => {
    const run = await buildRun(dir, declared(resource));
    const got = summary(run.sent, { exit: run.exit }, dir);
    assert.ok(got.reads.some((line) => line.startsWith(`GET ${API}/webresourceset?`) && line.endsWith(lookup)), `the lookup ending ${lookup} was sent`);
    assert.deepStrictEqual(got, expected(name, got));
  }));
}
