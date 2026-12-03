'use strict'; // @test area=build layer=root kind=transition
// A lock on today's protected exact edit (the protected port edits the kind itself), on the route a build with no scope of its own
// takes: the requests it sends and their order, where its one push is made (the context's own SDK push, inside the send-once
// write scope, reached through the protected port's update), and the checked result the build reads. The engine route's exact
// edit goes through the lease's edit terminal instead; nothing about it may change this one.

require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { watchViews } = require('./helpers/sdk-views.js');
const { createConfigurationRuntime } = require('../lib/configuration-build.js');
const { API, configSpec, configHarness, configPass, shapeOf } = require('./helpers/protected-config-harness.js');

// A stack line, e.g. `    at async updateExactly (D:\...\scripts\lib\configuration-artifacts.js:1739:22)` or, for an anonymous
// arrow, `    at D:\...\scripts\lib\configuration-artifacts.js:1695:146`, as `<file>#<function>` (no line or column, so a lock on
// where the push is reached does not move with an unrelated edit). Node's own frames are dropped.
function framesOf(stack) {
  return stack.split('\n').slice(2).flatMap((line) => {
    const m = /^\s*at (?:async )?(?:(.+?) \()?(.+?):\d+:\d+\)?$/.exec(line);
    if (!m || m[2].startsWith('node:')) return [];
    // A module's rules split out beside it (`<name>-rules.js`) answer for its file until they move to the engine under its own name.
    return [`${m[2].split(/[\\/]/).pop().replace(/-rules\.js$/, '.js')}#${m[1] || ''}`];
  });
}
const guidless = (value) => JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>'));

test('today\'s protected exact edit: its requests in order, its one push made by the context\'s SDK inside the send-once write scope through the port\'s update, and its checked result', async () => {
  const seen = {};
  for (const [label, api] of [
    ['root', { ...API, description: 'Adds two numbers' }],
    ['root and child', { ...API, description: 'Adds two numbers', requestParameters: [...API.requestParameters, { uniqueName: 'B', type: 'string' }] }],
  ]) {
    const h = await configHarness();
    await configPass(h, configSpec());
    const pushes = [];
    // The push leaves through a view of the context's SDK (engine/context/run-scope-gates.js scopedView): the watch is on the SDK and on
    // each view of it, and `inScope` is the write scope that view's requests carry.
    const scopeOf = watchViews(h.sdk, (sdk) => {
      const push = sdk.pushArtifact;
      sdk.pushArtifact = function pushArtifact(...args) {
        pushes.push({ args: guidless(args), inScope: scopeOf(this).configurationWrite === true, frames: framesOf(new Error().stack).slice(0, 10) });
        return push.apply(this, args);
      };
    });
    const mark = h.org.requests.length;
    const runtime = createConfigurationRuntime({ spec: configSpec({ customApis: [api] }), sdk: h.sdk, opts: { protectedConfiguration: h.protectedConfiguration }, appUniqueName: 'contoso_configured' });
    await runtime.preflight();
    const result = await runtime.apply('data-model');
    runtime.throwIfIncomplete(result);
    const shape = shapeOf(h.org.requests.slice(mark));
    assert.deepEqual(h.org.unexpected, []);
    seen[label] = {
      writes: shape.filter((s) => !s.startsWith('GET ')),
      count: shape.length,
      sha256: crypto.createHash('sha256').update(shape.join('\n')).digest('hex'),
      pushes,
      outcome: guidless(result.outcome),
    };
  }
  assert.deepEqual(seen, LOCK);
});

const PUSH = {
  args: ['customApi', '<id>'],
  inScope: true,
  // The push leaves through the write scope's view over the create set's view (configuration-artifacts.js viewed, viaChild); the
  // stack's ten frames end at the update.
  frames: [
    'configuration-artifacts.js#',
    'configuration-artifacts.js#',
    'configuration-artifacts.js#',
    'configuration-transport.js#withConfigurationWriteView',
    'configuration-artifacts.js#write',
    'managed-create-set-scope.js#createSetView',
    'managed-create-context.js#Object.run',
    'configuration-protected.js#Object.update',
    'configuration-artifacts.js#updateExactly',
  ],
};
const saved = (fields, managedBindings = []) => ({ saved: [{ kind: 'customApi', key: 'contoso_Calc', id: '<id>', action: 'update', fields }], unchanged: [], pendingPublish: [], refused: [], unknown: [], managedBindings });
// The newer SDK reads the provisioned languages after each expanded fetch of the API as well as before its push.
const LOCK = {
  root: {
    writes: ['PATCH /customapis(<id1>)?$select=customapiid'],
    count: 57,
    sha256: '172ef339b458930350ab23e6acb1c9100ab82baf74f3a05c6c833176164f1a93',
    pushes: [PUSH],
    outcome: saved(['/description']),
  },
  'root and child': {
    writes: [
      'POST /$batch',
      '  PATCH /customapis(<id1>)?$select=customapiid',
      '  POST /customapirequestparameters?$select=customapirequestparameterid',
      'POST /AddSolutionComponent',
    ],
    count: 64,
    sha256: '3ab606575f55f9b66eeda6df5877ffe7051485764e6f9afd6f8ae61f454eaf64',
    pushes: [PUSH],
    outcome: saved(['/description', '/requestParameters'], [{ kind: 'customApi', key: 'contoso_Calc', id: '<id>', origin: 'resolved', childIds: { 'request:b': '<id>' } }]),
  },
};
