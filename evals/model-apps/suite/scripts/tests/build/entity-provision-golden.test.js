'use strict'; // @test area=build layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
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
let { entityProvisionVectors, optionBagVectors, dataModelRun, seamsFor, environment, ticketSpec, twoTables } = require('../../../engine/tests/helpers/entity-provision-vectors.js');

// Table provisioning driven directly here holds no write permission (engine/transport/write-outcome.js): only a stock apply
// composition mints one, and without it a refused change set is settled by reading its columns by key, never sent again or created one by one.
// The tests that pin what the build decides once it MAY fall back are decision controls: under Node their bodies run over the authorized graph
// (helpers/authorized-decision-graph.js), a fresh copy of the plugin in which only that verdict says yes, and in a hosted realm over the bundle
// edited at that verdict alone (authorizedBundle). The other tests run over the plugin as it is.
const { authorizedDecisionGraph, authorizedBundle } = require('../helpers/authorized-decision-graph.js');
const GRAPH = authorizedDecisionGraph();
const VECTORS = require.resolve('../../../engine/tests/helpers/entity-provision-vectors.js');
async function authorized(body) {
  const normal = { entityProvisionVectors, optionBagVectors, dataModelRun, seamsFor, environment, ticketSpec, twoTables };
  return GRAPH.run(async (load) => {
    ({ entityProvisionVectors, optionBagVectors, dataModelRun, seamsFor, environment, ticketSpec, twoTables } = load(VECTORS));
    try {
      return await body();
    } finally {
      ({ entityProvisionVectors, optionBagVectors, dataModelRun, seamsFor, environment, ticketSpec, twoTables } = normal);
    }
  });
}
const decision = (name, ...rest) => { const body = rest.pop(); return test(name, ...rest, (...args) => authorized(() => body(...args))); };

const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden', 'entity-provision-vectors.json');
const { readGoldenText } = require('../helpers/golden-text.js');
const readGolden = () => readGoldenText(GOLDEN);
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

const ENGINE = '../../../../../../plugins/model-apps/engine/features/tables/entity-provision.js';
const golden = () => JSON.parse(readGolden());

decision('table provisioning sends, says and answers what the golden holds (Node, library module)', async () => {
  const ep = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  const { vectors, direct } = await capturingStderr((seams) => entityProvisionVectors(ep, { seams }));
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(vectors));
  assert.equal(text(vectors), readGolden());
  assert.equal(direct, 0, 'a run handed a stderr writer writes nothing to the process\'s stream');
});

decision('the library module binds what a caller does not hand: Node\'s clock, timer and jitter, and the process\'s stderr for the warnings of sample rows with no key', async () => {
  const lib = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  const { vectors, direct } = await capturingStderr((seams) => entityProvisionVectors(lib, { seams }), { omit: ['writeStderr'] });
  assert.equal(text(vectors), readGolden());
  // The one thing the stderr writer carries is the warning of a sample group: with no key, added to an empty table or left out of one with rows (three times, once before the
  // rows that bind to it are refused), and
  // with a key and bound to rows left out, left as it is.
  assert.equal(direct, 5, 'only those five warnings reach the process\'s stderr');
  // A create meets no wait: the clock, timer and jitter the module binds itself give the run the golden pins.
  const create = await dataModelRun(lib, environment(), ticketSpec(), {}, (io) => ({ warn: (m) => io.warnings.push(String(m)) }));
  assert.equal(JSON.stringify(create), JSON.stringify(golden().dataModel.create));
});

// The same vectors made and judged INSIDE a hosted realm (the hosting worker's globals only): the engine's half runs from the engine
// bundle with the helper's own seams, and reaches for nothing the worker does not offer.
decision('table provisioning sends, says and answers what the golden holds (bare V8)', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: { ep: 'features/tables/entity-provision.js' },
    helpers: { vectors: 'entity-provision-vectors.js' },
    mutate: authorizedBundle,
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.entityProvisionVectors);
  const vectors = await run(copy.toHost(hosted.engine.ep));
  assert.equal(text(vectors), readGolden());
  assert.deepEqual(hosted.trespass(), [], 'the module reached for nothing the hosting worker lacks');
});

// The same vectors over the plugin as it is: driven directly, table provisioning holds no write permission, so the one vector whose change set
// is refused (`lagBatch`, the lag of a table just made) is settled by key - the change set is not sent again, no column is sent on its own, and
// the build stops - while every other vector is the golden's.
test('table provisioning driven directly with no write permission reads a refused change set by key: the golden but for that one vector', async () => {
  const ep = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  const { vectors } = await capturingStderr((seams) => entityProvisionVectors(ep, { seams }));
  const plainVectors = JSON.parse(JSON.stringify(vectors));
  const expected = golden();
  for (const [group, runs] of Object.entries(expected)) {
    for (const [name, run] of Object.entries(runs)) if (!(group === 'dataModel' && name === 'lagBatch')) assert.deepEqual(plainVectors[group][name], run, `${group}.${name}: the golden's`);
  }
  const { lagBatch } = plainVectors.dataModel;
  const names = lagBatch.calls.map((c) => c[0]);
  assert.equal(names.filter((n) => n === 'createColumns').length, 1, 'the change set is sent once');
  assert.ok(!names.includes('createColumn'), 'no column is sent on its own');
  assert.ok(lagBatch.calls.some((c) => c[0] === 'raw.get' && /\/Attributes\(LogicalName='contoso_title'\)/.test(c[1])), 'its columns are read by key');
  assert.ok(lagBatch.threw, 'the build stops');
  assert.equal(expected.dataModel.lagBatch.calls.filter((c) => c[0] === 'createColumns').length, 2, 'control: given a permission, the golden sends it again');
});

// A caller's options are read, never written to or extended, and no option is read twice: a bag that is frozen, sealed, frozen with no
// prototype, inherited from a frozen object or behind getters answers what the module answered before the split (the golden's
// `optionBags`, recorded from it), through the library module and through the engine, in Node and in a hosted realm.
test('an options bag is read once and never written to: frozen, sealed, with no prototype, inherited or behind getters', async () => {
  const expected = golden().optionBags;
  const judge = ({ answers, reads }, where) => {
    assert.deepEqual(JSON.parse(JSON.stringify(answers)), expected, `${where}: the answers`);
    for (const [call, keys] of Object.entries(reads)) for (const [key, n] of Object.entries(keys)) assert.ok(n <= 1, `${where}: ${call} read ${key} ${n} times`);
  };
  judge(await optionBagVectors(require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js')), 'library module');
  judge(await optionBagVectors(require(ENGINE)), 'engine');
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({ entries: { ep: 'features/tables/entity-provision.js' }, helpers: { vectors: 'entity-provision-vectors.js' } });
  const copy = createRealmCopy({ realm: hosted.realm });
  judge(await copy.toHost(hosted.helpers.vectors.optionBagVectors)(copy.toHost(hosted.engine.ep)), 'engine (bare V8)');
  assert.deepEqual(hosted.trespass(), [], 'the module reached for nothing the hosting worker lacks');
});

// Every port a function names is refused by name, as a TypeError with code PORT_MISSING, before anything is read, sent or written: one
// case per port of each entry point, and no arguments at all (or a value that is not an object), which is every port missing. A sample
// data call with no dataModel is refused as INVALID_INPUT. Nothing is sent and no port is called.
test('the engine refuses a missing port by name, before anything is read or sent', async () => {
  const ep = require(ENGINE);
  const refused = (ports, code = 'PORT_MISSING') => (err) => err instanceof TypeError && err.code === code && JSON.stringify(err.ports) === JSON.stringify(ports);
  const env = environment();
  const touched = [];
  const port = (name) => (...args) => { touched.push(name); return args; };
  const runner = ep.makeRunner({ emit: () => undefined, total: 9 });
  const languages = () => ({ orgLanguageCode: port('orgLanguageCode'), provisionedLanguages: port('provisionedLanguages') });
  const entries = {
    provisionDataModel: [() => ({ sdk: env.sdk, provision: env.provision, runner, spec: ticketSpec(), apply: true, preResolvedLanguageCode: 1033, now: port('now'), sleep: port('sleep'), random: port('random') }), ['now', 'sleep', 'random']],
    settleOwedLengths: [() => ({ sdk: env.sdk, provision: env.provision, spec: twoTables(), owed: [{ table: 'contoso_ticket', column: 'contoso_name', asked: 300 }], sleep: port('sleep') }), ['sleep']],
    provisionSampleData: [() => ({ sdk: env.sdk, provision: env.provision, runner, spec: twoTables(), dataModel: { entities: {}, statusReasonValues: {} }, writeStderr: port('writeStderr') }), ['writeStderr']],
  };
  for (const [name, [complete, ports]] of Object.entries(entries)) {
    for (const missing of ports) {
      const args = complete();
      delete args[missing];
      await assert.rejects(ep[name](args), refused([missing]), `${name} without ${missing}`);
    }
    for (const args of [null, undefined, 5]) await assert.rejects(ep[name](args), refused(ports), `${name}(${args})`);
  }
  const sample = entries.provisionSampleData[0]();
  delete sample.dataModel;
  await assert.rejects(ep.provisionSampleData(sample), (err) => err instanceof TypeError && err.code === 'INVALID_INPUT' && /dataModel/.test(err.message));
  const both = ['languages.orgLanguageCode', 'languages.provisionedLanguages'];
  const language = (extra) => ({ envUrl: 'https://contoso.crm.dynamics.com', spec: ticketSpec(), ...extra });
  const noOrgRead = languages();
  delete noOrgRead.orgLanguageCode;
  const noProbe = languages();
  delete noProbe.provisionedLanguages;
  for (const [args, ports] of [
    [language({ languages: noOrgRead }), ['languages.orgLanguageCode']],
    [language({ languages: noProbe }), ['languages.provisionedLanguages']],
    [language({ languages: noProbe, readOrg: port('readOrg'), provisionedLanguages: port('probe') }), ['languages.provisionedLanguages']],
    [language({}), both],
    [language({ readOrg: port('readOrg') }), both],
    [language({ provisionedLanguages: port('probe') }), both],
    [null, both], [undefined, both], [5, both],
  ]) await assert.rejects(ep.resolveAuthoringLanguage(args), refused(ports), JSON.stringify(args));
  assert.deepEqual(env.log, []);
  assert.deepEqual(touched, []);
});

// The library module keeps what the module did before the split for every caller of it: a wrong call fails with the same TypeError,
// what the caller's object inherits is read, and a run settles after as many microtasks. Recorded from the module before it was split.
test('the library module answers a wrong call, an inherited argument and the microtasks as before the split', async () => {
  const ep = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  const settle = async (promise) => {
    let ticks = 0;
    let out;
    promise.then((v) => { out = { value: v === undefined ? '<undefined>' : JSON.parse(JSON.stringify(v)) }; }, (e) => { out = { name: e.constructor.name, message: e.message }; });
    while (!out && ticks < 500) { await null; ticks += 1; }
    return { ...out, ticks };
  };
  const answer = async (promise) => { const { ticks, ...out } = await settle(promise); return out; };
  const nullObject = "'(intermediate value)(intermediate value)(intermediate value)'";
  const noLanguage = 'could not determine the organization\'s base language (no Dataverse reader was supplied); nothing was written. Pass --language-code (or --languageCode) <lcid>, or set "languageCode" in the App Spec.';
  const recorded = [
    ['provisionDataModel', null, { name: 'TypeError', message: "Cannot read properties of null (reading 'owedLengths')" }],
    ['provisionDataModel', undefined, { name: 'TypeError', message: "Cannot read properties of undefined (reading 'owedLengths')" }],
    ['provisionDataModel', 5, { name: 'Error', message: noLanguage }],
    ['settleOwedLengths', null, { name: 'TypeError', message: `Cannot destructure property 'sdk' of ${nullObject} as it is null.` }],
    ['settleOwedLengths', undefined, { value: '<undefined>' }],
    ['settleOwedLengths', 5, { value: '<undefined>' }],
    ['settleOwedLengths', {}, { value: '<undefined>' }],
    ['provisionSampleData', null, { name: 'TypeError', message: "Cannot destructure property 'sdk' of 'object null' as it is null." }],
    ['provisionSampleData', undefined, { name: 'TypeError', message: "Cannot destructure property 'sdk' of 'undefined' as it is undefined." }],
    ['provisionSampleData', 5, { name: 'TypeError', message: "Cannot destructure property 'entities' of 'dataModel' as it is undefined." }],
    ['provisionSampleData', {}, { name: 'TypeError', message: "Cannot destructure property 'entities' of 'dataModel' as it is undefined." }],
    ['resolveAuthoringLanguage', null, { name: 'TypeError', message: "Cannot destructure property 'envUrl' of 'object null' as it is null." }],
    ['resolveAuthoringLanguage', undefined, { name: 'TypeError', message: "Cannot destructure property 'envUrl' of 'undefined' as it is undefined." }],
  ];
  for (const [name, args, out] of recorded) assert.deepEqual(await answer(ep[name](args)), out, `${name}(${JSON.stringify(args)})`);
  const envUrl = 'https://contoso.crm.dynamics.com';
  const readers = { readOrg: async () => 1033, provisionedLanguages: async () => [1033, 1036], warn: () => undefined };
  const inherits = Object.assign(Object.create({ languageCode: 1036 }), { envUrl, spec: {}, ...readers });
  assert.deepEqual(await settle(ep.resolveAuthoringLanguage(inherits)), { value: 1036, ticks: 4 });
  assert.deepEqual(await settle(ep.resolveAuthoringLanguage({ envUrl, spec: {}, languageCode: 1033, ...readers })), { value: 1033, ticks: 4 });
  assert.deepEqual(await settle(ep.settleOwedLengths({ owed: [] })), { value: '<undefined>', ticks: 1 });
  assert.deepEqual(await settle(ep.provisionSampleData({ spec: { entities: [] }, dataModel: {}, writeStderr: () => undefined })), { value: { records: {} }, ticks: 1 });
  assert.deepEqual(await settle(ep.provisionDataModel({ spec: { entities: [] } })), { name: 'Error', message: noLanguage, ticks: 6 });
});