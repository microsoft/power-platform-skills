'use strict'; // @test area=build layer=unit kind=golden
// What table provisioning sends, says and answers over the scenarios a build meets (engine/tests/helpers/entity-provision-vectors.js
// makes them): a create, a column added, a label changed, a table adopted, a refused create, a run that fails part-way and the run
// again, a create refused with the lag of a table just made, the length a halted run owes, the sample rows, the solution, the
// runner's halts and the authoring language. Pinned as a golden of plain data captured from the module before it was made to take its
// waits, clock, jitter and stderr from its caller, so a change that alters one request, its order, one word or one exit code fails.
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { entityProvisionVectors, dataModelRun, seamsFor, environment, ticketSpec, twoTables } = require('../../engine/tests/helpers/entity-provision-vectors.js');

const GOLDEN = path.join(__dirname, 'golden', 'entity-provision-vectors.json');
// A Windows checkout (core.autocrlf) gives the committed golden CRLF line ends; the vectors are compared as LF text.
const readGolden = () => fs.readFileSync(GOLDEN, 'utf8').replace(/\r\n/g, '\n');
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;

// A line written to the process's stderr while the vectors run is taken into the lines of the run that wrote it, as a line handed to
// the run's own stderr writer is; `direct` counts the lines that took the process's stream. `omit` names seams the run is NOT handed,
// so that the library module binds its own.
async function capturingStderr(run, { omit = [] } = {}) {
  const capture = { current: null, direct: 0 };
  const seams = (io) => {
    const s = seamsFor(io);
    capture.current = s;
    return Object.fromEntries(Object.entries(s).filter(([name]) => !omit.includes(name)));
  };
  const write = process.stderr.write;
  process.stderr.write = (chunk) => { capture.direct += 1; capture.current.writeStderr(String(chunk)); return true; };
  try {
    return { vectors: await run(seams), direct: capture.direct };
  } finally {
    process.stderr.write = write;
  }
}

const ENGINE = '../../engine/features/tables/entity-provision.js';
const golden = () => JSON.parse(readGolden());

test('table provisioning sends, says and answers what the golden holds (Node, library module)', async () => {
  const ep = require('../lib/entity-provision.js');
  const { vectors, direct } = await capturingStderr((seams) => entityProvisionVectors(ep, { seams }));
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(vectors));
  assert.equal(text(vectors), readGolden());
  assert.equal(direct, 0, 'a run handed a stderr writer writes nothing to the process\'s stream');
});

test('the library module binds what a caller does not hand: the process\'s stderr, and Node\'s clock, timer and jitter', async () => {
  const lib = require('../lib/entity-provision.js');
  const { vectors, direct } = await capturingStderr((seams) => entityProvisionVectors(lib, { seams }), { omit: ['writeStderr'] });
  assert.equal(text(vectors), readGolden());
  assert.equal(direct, 1, 'the warning of the keyless sample rows went to the process\'s stderr');
  // A create meets no wait: the clock, timer and jitter the module binds itself give the run the golden pins.
  const create = await dataModelRun(lib, environment(), ticketSpec(), {}, (io) => ({ warn: (m) => io.warnings.push(String(m)) }));
  assert.equal(JSON.stringify(create), JSON.stringify(golden().dataModel.create));
});

// The same vectors made and judged INSIDE a hosted realm (the hosting worker's globals only): the engine's half runs from the engine
// bundle with the helper's own seams, and reaches for nothing the worker does not offer.
test('table provisioning sends, says and answers what the golden holds (bare V8)', async () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: { ep: 'features/tables/entity-provision.js' },
    helpers: { vectors: 'entity-provision-vectors.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.entityProvisionVectors);
  const vectors = await run(copy.toHost(hosted.engine.ep));
  assert.equal(text(vectors), readGolden());
  assert.deepEqual(hosted.trespass(), [], 'the module reached for nothing the hosting worker lacks');
});

// Every port a function names is refused by name, as a TypeError with code PORT_MISSING, before anything is read, sent or written.
test('the engine refuses a missing port by name, before anything is read or sent', async () => {
  const ep = require(ENGINE);
  const refused = (ports) => (err) => err instanceof TypeError && err.code === 'PORT_MISSING' && JSON.stringify(err.ports) === JSON.stringify(ports);
  const env = environment();
  const runner = ep.makeRunner({ emit: () => undefined, total: 9 });
  await assert.rejects(ep.provisionDataModel({ sdk: env.sdk, provision: env.provision, runner, spec: ticketSpec(), apply: true, preResolvedLanguageCode: 1033 }), refused(['now', 'sleep', 'random']));
  await assert.rejects(ep.provisionDataModel({ sdk: env.sdk, provision: env.provision, runner, spec: ticketSpec(), apply: true, preResolvedLanguageCode: 1033, now: () => 0, random: () => 0.5 }), refused(['sleep']));
  await assert.rejects(ep.settleOwedLengths({ sdk: env.sdk, provision: env.provision, spec: twoTables(), owed: [{ table: 'contoso_ticket', column: 'contoso_name', asked: 300 }] }), refused(['sleep']));
  await assert.rejects(ep.provisionSampleData({ sdk: env.sdk, provision: env.provision, runner, spec: twoTables(), dataModel: { entities: {}, statusReasonValues: {} } }), refused(['writeStderr']));
  await assert.rejects(ep.resolveAuthoringLanguage({ envUrl: 'https://contoso.crm.dynamics.com', spec: ticketSpec() }), refused(['languages.orgLanguageCode', 'languages.provisionedLanguages']));
  await assert.rejects(ep.resolveAuthoringLanguage({ envUrl: 'https://contoso.crm.dynamics.com', spec: ticketSpec(), readOrg: async () => 1033 }), refused(['languages.orgLanguageCode', 'languages.provisionedLanguages']));
  assert.deepEqual(env.log, []);
});
