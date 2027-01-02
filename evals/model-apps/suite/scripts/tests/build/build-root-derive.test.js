'use strict'; // @test area=build layer=root kind=behaviour
// The build root's derive at run time. Each lease's SDKs come from the two bases through the owner's derive, which hands the
// transport each base's `withTransport` wrap was given to the run's `bind` UNCHANGED: bind stamps the very object the SDK piece
// sends through, so a copy or a wrapper between them would send outside what the run tracks. build-bind-reach.test.js pins the
// form of that derive over the source; this pins what bind is actually handed, by identity, over the real bases and the real run.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const lineage = require('../../../../../../plugins/model-apps/engine/context/scope-lineage.js');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { witness } = require('../helpers/build-root-witness.js');

test('the run\'s bind is handed, by identity, the transport each base\'s wrap was given, for both bases and in each lease', async (t) => {
  // The transports each base's wrap was given, in order, with the base and the lease they were given in.
  const given = [];
  let lease = null;
  const spied = (base, name) => ({
    withTransport: (wrap) => base.withTransport((transport) => { given.push({ transport, base: name, lease }); return wrap(transport); }),
  });
  const bases = async (input, client) => {
    const made = await makeBuildBases(input, client);
    return Object.freeze({ sdk: spied(made.sdk, 'sdk'), provisionSdk: spied(made.provisionSdk, 'provisionSdk'), release: made.release });
  };
  // The run's bind binds a transport through the lineage's bindView with the run's client as the receiver; a view's own roles are
  // bound with none. Recorded at the run, so what is seen is what bind itself was handed.
  const bound = [];
  const original = lineage.bindView;
  lineage.bindView = (base, ...rest) => {
    if (rest[2] && Object.prototype.hasOwnProperty.call(rest[2], 'receiver')) bound.push(base);
    return original(base, ...rest);
  };
  t.after(() => { lineage.bindView = original; });
  const w = await witness({ bases });
  try {
    for (const kind of ['pre', 'attempt']) {
      lease = kind;
      await w.built.withAttempt(kind, async (l) => {
        await l.provisionSdk.queryRecords('solution', { select: ['solutionid'], top: 1 });
        await l.sdk.queryRecords('solution', { select: ['solutionid'], top: 1 });
      });
    }
  } finally { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); }
  for (const kind of ['pre', 'attempt']) {
    for (const base of ['sdk', 'provisionSdk']) assert.ok(given.some((g) => g.lease === kind && g.base === base), `the ${base} base's wrap ran in the ${kind} lease`);
  }
  assert.strictEqual(bound.length, given.length, 'bind was called once for each transport a wrap was given, and for nothing else');
  bound.forEach((transport, i) => assert.strictEqual(transport, given[i].transport, `bind call ${i} (the ${given[i].base} base, ${given[i].lease} lease) was handed the wrap's own transport`));
});
