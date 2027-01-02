'use strict'; // @test area=build layer=unit kind=behaviour

// The publish phase (phase 8) publishes the app through its own target list, not through the build's app-publication
// port (engine/features/app/app-publication-policy.js), so it reports every app publish it makes to the port: an accepted answer is a
// publish, a failed-by-value answer that may have reached the server and a throw un-prove an exact Main-form list, and
// a WITHHELD / CONFLICT refusal (nothing was published) keeps the earlier proof. An exact list left unproven makes the
// build incomplete: it stops after every phase ran, with the change saved. A publish that may have reached the server is
// never sent again: the build stops with it owed, and the port is told so.

const test = require('node:test');
const assert = require('node:assert/strict');

// The engine takes createAppPublication when it loads, so the spy is in place before it is required: it hands the test
// each port the engine makes.
const policy = require('../../../../../../plugins/model-apps/engine/features/app/app-publication-policy.js');
const createAppPublication = policy.createAppPublication;
let onPort = null;
policy.createAppPublication = (...args) => {
  const port = createAppPublication(...args);
  if (onPort) onPort(port);
  return port;
};
const { inOwnFolder } = require('../helpers/own-app-folder.js');
const { runSdkBuild: runSdkBuildInPlace, publishTargets } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { membershipSpec, membershipSdk, APP, FORM_A, FORM_B } = require('../helpers/app-membership-sdk.js');

const runSdkBuild = inOwnFolder(runSdkBuildInPlace);
const provenPush = { appMainForms: { mode: 'exact', published: 'matches', tables: [{ table: 'contoso_item', membership: 'exact' }] } };
const PUBLISHED_LAYER = '77777777-0000-4000-8000-000000000077';
const sdkError = (code) => Object.assign(new Error(`publish ${code}`), { code });

// phase8: what the publish phase's app publish does once the server has (or has not) run it. The exact proof is recorded
// just before that publish, standing in for one an earlier push or publish of this run established.
async function build(phase8) {
  const fake = membershipSdk();
  const ports = [];
  const reports = [];
  onPort = (port) => {
    ports.push(port);
    const note = port.noteAppPublication;
    port.noteAppPublication = async (appId, outcome) => {
      const noted = await note(appId, outcome);
      reports.push({ appId, outcome, noted });
      return noted;
    };
  };
  // An accepted publish is proven from the published layer (publishedMainFormsProof): the app names that layer, and the
  // layer offers FORM_A, the one Main form the list allows.
  //   GET /appmodules(<APP>)?$select=appmoduleidunique                              -> { appmoduleidunique: <layer> }
  //   GET /appmodulecomponents?...<layer> and componenttype eq 60                 -> [{ objectid: FORM_A, componenttype: 60 }]
  const get = fake.sdk.dataverse.get;
  fake.sdk.dataverse.get = async (url) => {
    if (url === `/appmodules(${APP})?$select=appmoduleidunique`) return { status: 200, body: { appmoduleidunique: PUBLISHED_LAYER } };
    if (url.startsWith('/appmodulecomponents') && url.includes(PUBLISHED_LAYER) && /componenttype eq 60/.test(url)) {
      return { status: 200, body: { value: [{ objectid: FORM_A, componenttype: 60 }] } };
    }
    return get(url);
  };
  const publishArtifact = fake.sdk.publishArtifact;
  // In this build the app step publishes the app with its own PublishXml, so the one publishArtifact('app') is the
  // publish phase's: publishTargets' app target, after the phase's table PublishXml.
  let appPublishes = 0;
  fake.sdk.publishArtifact = async (kind, id, options, tap) => {
    if (kind !== 'app') return publishArtifact(kind, id, options, tap);
    appPublishes += 1;
    ports.at(-1).recordExact(APP, provenPush, { name: 'Membership', mainFormsByTable: { contoso_item: [FORM_A] } });
    return phase8(() => publishArtifact(kind, id, options, tap), kind, id, tap);
  };
  let result;
  let error;
  try {
    result = await runSdkBuild(membershipSpec(), { sdk: fake.sdk, apply: true, phases: ['app-shell', 'publish'], publish: true });
  } catch (e) {
    error = e;
  } finally {
    onPort = null;
  }
  return { fake, port: ports.at(-1), ports, reports, result, error, appPublishes };
}

for (const [what, readLayer, why] of [
  ['left the list since it was published', null, /\(APP_MAIN_FORM_PUBLISH_WITHHELD: its saved Main forms are no longer the listed ones: 'contoso_item' \(1 extra, 0 missing\)\)/],
  // What the service answers once a throttle has outlasted the waits a build gives it.
  ['could not be read', { status: 429, body: { error: { code: '0x80072322', message: 'Number of requests exceeded the limit.' } } }, /\(APP_MAIN_FORM_PUBLISH_WITHHELD: its saved Main forms could not be read \(.*HTTP 429.*\)\)/],
]) {
  test(`phase 8: an exact app whose saved Main forms ${what} is not published; the phase still publishes the tables, and the halt says why`, async () => {
    const fake = membershipSdk();
    const { get, post } = fake.sdk.dataverse;
    const tables = [];
    fake.sdk.dataverse.post = async (url, body) => { if (url === '/PublishXml') tables.push(body.ParameterXml); return post(url, body); };
    // The app's one layer holds the listed form and another maker's.
    fake.sdk.dataverse.get = async (url) => {
      if (readLayer && url.startsWith('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple')) return readLayer;
      return url.startsWith('/appmodulecomponents') && /componenttype eq 60/.test(url)
        ? { status: 200, body: { value: [FORM_A, FORM_B].map((objectid) => ({ objectid, componenttype: 60 })) } } : get(url);
    };
    const publishes = [];
    const { publishArtifact } = fake.sdk;
    fake.sdk.publishArtifact = async (kind, id) => { publishes.push(kind); return publishArtifact(kind, id); };
    // The list is published by the time the phase starts, as an earlier publish of the run leaves it.
    onPort = (port) => port.recordExact(APP, provenPush, { name: 'Membership', mainFormsByTable: { contoso_item: [FORM_A] } });
    try {
      await assert.rejects(runSdkBuild(membershipSpec({ hidden: false }), { sdk: fake.sdk, apply: true, phases: ['app-shell', 'publish'], publish: true }),
        (error) => { assert.match(error.message, why); return error.incomplete.some((entry) => entry.code === 'APP_MAIN_FORM_PUBLISH_WITHHELD'); });
    } finally {
      onPort = null;
    }
    assert.ok(!publishes.includes('app') && !tables.some((xml) => xml.includes('<appmodule>')), JSON.stringify([publishes, tables]));
    assert.ok(tables.some((xml) => xml.includes('<entity>contoso_item</entity>')));
  });
}

// Another maker changes the app during the envelope. Only an answer that proves nothing was published permits fallback.
const envelopeRefusal = (all, error) => all.map(({ type, id }) => ({ type, id, shipped: false, publish: { kind: 'failed', error } }));
for (const [what, envelope, definitive] of [
  ['ambiguous', (all) => envelopeRefusal(all, sdkError('CONNECTION_ERROR')), false],
  ['lost', () => { throw sdkError('ECONNRESET'); }, false],
  ['definitively refused', (all) => envelopeRefusal(all, Object.assign(sdkError('CONNECTION_ERROR'), { statusCode: 403, body: { error: { code: '0x80040220', message: 'Permission denied' } } })), true],
]) {
  test(`phase 8: an envelope that was ${what} ${definitive ? 'permits fallback, with the exact app checked again' : 'stops owed after one send'}`, async () => {
    for (const exact of [true, false]) {
      const forms = [FORM_A];
      const reads = [];
      const client = { get: async (path) => {
        reads.push(path);
        if (path.startsWith('/appmodules/')) return { status: 200, body: { value: [{ appmoduleid: APP, appmoduleidunique: PUBLISHED_LAYER, componentstate: 0 }] } };
        const value = path.startsWith('/appmodulecomponents') ? forms.map((objectid) => ({ objectid, componenttype: 60 })) : forms.map((formid) => ({ formid, type: 2, objecttypecode: 'contoso_item', name: formid }));
        return { status: 200, body: { value } };
      } };
      const port = createAppPublication({ client });
      if (exact) port.recordExact(APP, provenPush, { name: 'Membership', mainFormsByTable: { contoso_item: [FORM_A] } });
      const sent = [];
      const provision = {
        publishArtifacts: async (all) => { sent.push(all.map(({ type }) => type).join('+')); forms.push(FORM_B); return envelope(all); },
        publishArtifact: async (type, id) => { sent.push(type); return { type, id, shipped: true, publish: { kind: 'submitted' } }; },
      };
      const withholdApp = async (earlier) => { if (earlier) await port.noteAppPublication(APP, earlier); return port.withheldByDrift(APP); };
      const publish = () => publishTargets(provision, { mapLimit: (items, _limit, run) => Promise.all(items.map(run)) }, 1, [['view', FORM_A]], ['app', APP, 'app Membership'], () => {}, { withholdApp });
      if (!definitive) {
        await assert.rejects(publish, { code: 'publish-owed', retry: 'never' });
        assert.deepEqual(sent, ['view+app'], 'no table or app is sent again');
        continue;
      }
      const { appResult } = await publish();
      assert.deepEqual(sent, exact ? ['view+app', 'view'] : ['view+app', 'view', 'app']);
      assert.equal(appResult.publish.kind, exact ? 'failed' : 'submitted');
      if (exact) {
        assert.equal(appResult.publish.error.code, 'APP_MAIN_FORM_PUBLISH_WITHHELD');
        assert.match(notExact(port)[0].reason, /may have reached the server|was not answered/, 'the envelope may have published it: the earlier proof is gone');
      } else assert.deepEqual(reads, [], 'and nothing is read for it');
    }
  });
}
test('phase 8: an app publish that is sent again after a wait asks again whether the app was changed meanwhile, and is not sent then', async () => {
  const late = Object.assign(sdkError('CONNECTION_ERROR'), { statusCode: 400, cause: { error: { code: '0x80040303', message: 'not known yet' } } });
  for (const changed of [true, false]) {
    const sent = [], told = [];
    const provision = { publishArtifact: async (type, id) => { sent.push(type); return { type, id, shipped: false, publish: sent.length === 1 ? { kind: 'failed', error: late } : { kind: 'submitted' } }; } };
    const held = { type: 'app', id: APP, shipped: false, publish: { kind: 'failed', error: sdkError('APP_MAIN_FORM_PUBLISH_WITHHELD') } };
    const withholdApp = async (earlier) => { told.push(earlier && earlier.answer.publish.error); return changed && sent.length ? held : null; };
    const warnings = [];
    const { appResult, appPublished } = await publishTargets(provision, { mapLimit: async () => [] }, 1, [], ['app', APP, 'app Membership'], (line) => warnings.push(line), { withholdApp, sendLater: () => ({ names: () => true, again: (_first, send) => send() }) });
    assert.deepEqual([sent, told, appPublished], [changed ? ['app'] : ['app', 'app'], [undefined, late], !changed]);
    assert.equal(appResult.publish.kind, changed ? 'failed' : 'submitted');
    assert.deepEqual(warnings.length, changed ? 1 : 0, 'the answer that held it is the one reported');
  }
});
const notExact = (port) => port.unsettled().filter((entry) => entry.code === 'APP_MAIN_FORMS_NOT_EXACT');

test('phase 8: an accepted app publish is reported to the port as published', async () => {
  const { port, ports, reports, error, appPublishes } = await build(async (run) => run());
  assert.equal(error, undefined, error && error.stack);
  assert.equal(ports.length, 1, 'the engine makes one port per build');
  assert.equal(appPublishes, 1, 'the publish phase published the app once');
  assert.equal(reports.length, 1, JSON.stringify(reports));
  assert.equal(reports[0].appId, APP);
  assert.equal(reports[0].outcome.answer.publish.kind, 'verified');
  assert.deepEqual(reports[0].noted, { accepted: true });
  assert.deepEqual(port.unsettled(), []);
});

test('phase 8: an app publish failed by value after the server ran it un-proves the exact app, and the build stops with it owed', async () => {
  const { port, reports, error, appPublishes } = await build(async (run, kind, id) => {
    await run();
    return { type: kind, id, shipped: false, publish: { kind: 'failed', error: sdkError('CONNECTION_ERROR') } };
  });
  assert.equal(appPublishes, 1, 'it is not sent again');
  assert.equal(reports.length, 1, JSON.stringify(reports));
  assert.deepEqual(reports[0].noted, { accepted: false, code: 'publish-owed' });
  assert.equal(notExact(port).length, 1);
  assert.match(notExact(port)[0].reason, /its publish was not answered \(publish-owed\)/);
  assert.ok(error, 'an unproven exact list is never a success');
  assert.equal(error.name, 'BuildHalt');
  assert.equal(error.code, 'publish-owed');
  assert.match(error.message, /publish of app Membership was sent and PublishXml got no usable answer \(CONNECTION_ERROR\)/);
  assert.equal(error.transient, false, 'a re-run of the same attempt cannot prove it: the build does not retry on its own');
});

test('phase 8: an app publish that throws after the server ran it un-proves the exact app, and the build stops with it owed', async () => {
  const { port, reports, error, appPublishes } = await build(async (run) => {
    await run();
    throw sdkError('ECONNRESET');
  });
  assert.ok(error, 'the build still fails');
  assert.equal(appPublishes, 1, 'it is not sent again');
  assert.equal(error.code, 'publish-owed');
  assert.match(error.message, /publish of app Membership was sent and PublishXml got no usable answer \(ECONNRESET\)/);
  let root = error;
  while (root.cause) root = root.cause;
  assert.equal(root.code, 'ECONNRESET', 'the throw is kept as the cause');
  assert.equal(reports.length, 1, JSON.stringify(reports));
  assert.equal(reports[0].outcome.error.code, 'publish-owed');
  assert.deepEqual(reports[0].noted, { accepted: false, code: 'publish-owed' });
  assert.equal(notExact(port).length, 1);
});

for (const code of ['APP_MAIN_FORM_PUBLISH_WITHHELD', 'APP_MAIN_FORM_PUBLISH_CONFLICT']) {
  test(`phase 8: a ${code} refusal (nothing was published) keeps the earlier proof`, async () => {
    // The SDK withholds before any request is made, so the session reports that nothing was sent. A conflict is its change set refused by the guard (HTTP 412): it WAS sent,
    // and the answer alone shows that nothing was published. Off (that answer not read): the build stops with a publish owed that cannot take effect.
    const { port, reports, error } = await build(async (_run, kind, id, tap) => {
      if (tap && code === 'APP_MAIN_FORM_PUBLISH_WITHHELD') tap[Symbol.for('power-platform-skills.model-apps.write-recorder')](null);
      return { type: kind, id, shipped: false, publish: { kind: 'failed', error: sdkError(code) } };
    });
    assert.equal(error, undefined, error && error.stack);
    assert.equal(reports.length, 1, JSON.stringify(reports));
    assert.deepEqual(reports[0].noted, { accepted: false, code });
    assert.deepEqual(notExact(port), []);
  });
}

test('phase 8: a build that asks for no exact list reports to the port and ends as before', async () => {
  const fake = membershipSdk();
  const ports = [];
  onPort = (port) => ports.push(port);
  try {
    const result = await runSdkBuild(membershipSpec(), { sdk: fake.sdk, apply: true, phases: ['app-shell', 'publish'], publish: true });
    assert.equal(result.ok, true);
    assert.equal(result.incomplete, undefined);
  } finally {
    onPort = null;
  }
  assert.equal(ports.length, 1);
  assert.deepEqual(ports[0].unsettled(), []);
});
