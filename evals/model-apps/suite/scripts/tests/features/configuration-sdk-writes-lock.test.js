'use strict'; // @test area=features layer=root kind=pin
// A lock on today's three configuration writes the context's own SDK makes, on the route a build with no scope of its own takes:
// the solution's version (setSolutionVersion), a found item's solution membership (addSolutionComponent, through
// ensureSolutionComponent) and a create through a caller's port that hands no writer (the fallback pushArtifact). For each: the
// requests it sends and their order, that its one call is the context's SDK's own inside the send-once write scope and where it is
// reached from, the step's outcome and every property it reads on the context and the SDK; and, when the write's answer is lost, that it was still sent once and what the step reports.
// The engine route sends these through its lease's configuration-write child instead; nothing about it may change this one.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { watchViews, ownFamilies, FAMILIES } = require('../helpers/sdk-views.js');
const { createConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
const artifacts = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { configSpec, configHarness, shapeOf } = require('../helpers/protected-config-harness.js');

// A stack line, e.g. `    at async applyVersion (D:\...\scripts\lib\configuration-artifacts.js:1645:5)`, as `<file>#<function>`.
// Only named frames are kept: an anonymous arrow is how a call is wrapped, not where it is reached from, so the lock does not move
// with an unrelated closure. Node's own frames are dropped.
function namedFrames(stack) {
  return stack.split('\n').slice(2).flatMap((line) => {
    const m = /^\s*at (?:async )?(?:(.+?) \()?(.+?):\d+:\d+\)?$/.exec(line);
    if (!m || !m[1] || m[2].startsWith('node:')) return [];
    return [`${m[2].split(/[\\/]/).pop()}#${m[1]}`];
  });
}
const guidless = (value) => JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>'));
const plainSpec = (over = {}) => { const { configurationIdentity, ...spec } = configSpec({ customApis: [], ...over }); return spec; };
const VARIABLE = { schemaName: 'contoso_Plain', type: 'string', defaultValue: 'x' };
// A caller's port the configuration kinds accept (it protects and resolves every one), whose run hands the create no writer: the
// create is then pushed by the context's SDK.
function callerPort() {
  const { run } = createPassthroughCreates();
  return { run, resolve: async () => ({ state: 'absent' }), protects: () => true, identityFor: () => null };
}
async function step(h, spec, phase, opts = {}, sdk = h.sdk) {
  const runtime = createConfigurationRuntime({ spec, sdk, opts: { workspaceDir: makeTempDir('sdk-writes-lock-'), ...opts }, appUniqueName: 'contoso_configured' });
  await runtime.preflight();
  return runtime.apply(phase);
}

const CASES = {
  version: { method: 'setSolutionVersion', spec: plainSpec({ solution: { ...configSpec().solution, version: '1.1.0.0' } }), phase: 'solution', sent: (r) => r.method === 'PATCH' && /^\/solutions\(/.test(r.path) },
  membership: { method: 'addSolutionComponent', spec: plainSpec({ environmentVariables: [VARIABLE] }), phase: 'data-model', sent: (r) => r.method === 'POST' && r.path === '/AddSolutionComponent', found: true },
  create: { method: 'pushArtifact', spec: plainSpec({ environmentVariables: [VARIABLE] }), phase: 'data-model', sent: (r) => r.method === 'POST' && r.path.startsWith('/environmentvariabledefinitions'), opts: () => ({ creates: callerPort() }) },
};

test('today\'s SDK configuration writes (version, membership, a writerless port\'s create): their requests in order, one call by the context\'s SDK inside the send-once write scope, and the step\'s outcome; a lost answer is sent once', async (t) => {
  const seen = {};
  let reads = null;
  // The context (made by configurationContext, so wrapped there) and the SDK the runtime is handed, each behind a Proxy that notes
  // every read while the armed step runs: a read of a property the object lacks (e.g. `ctx.edits` on today's route) is noted too.
  // A member read where the SDK places it (engine/support/sdk-families.js) is noted as the read of that member by name.
  const notedFamilies = (who, families) => (families === null || typeof families !== 'object' ? families : Object.fromEntries(Object.entries(families)
    .map(([family, members]) => [family, new Proxy(members, { get: (m, k) => (reads && reads.push(`${who}.${String(k)}`), Reflect.get(m, k)) })])));
  const noted = (who, target) => new Proxy(target, ownFamilies({ get: (o, k) => (k === FAMILIES ? notedFamilies(who, Reflect.get(o, k)) : (reads && reads.push(`${who}.${String(k)}`), Reflect.get(o, k))) }));
  const realContext = artifacts.configurationContext;
  t.mock.method(artifacts, 'configurationContext', (...args) => noted('ctx', realContext(...args)));
  for (const [name, c] of Object.entries(CASES)) {
    for (const lost of [false, true]) {
      let armed = false;
      const h = await configHarness({ intercept: (req) => (armed && lost && c.sent(req) ? ((armed = false), { statusCode: 503, body: {} }) : undefined) });
      if (c.found) {
        await step(h, c.spec, c.phase);
        h.org.sets.get('solutioncomponents').clear();
      }
      const handed = noted('sdk', h.sdk);
      const calls = [];
      // The write leaves through a view of the context's SDK (engine/context/run-scope-gates.js scopedView): the watch is on the SDK and on
      // each view of it; the receiver is the SDK the step was handed or a view of it, and `inScope` is the write scope that
      // view's requests carry.
      const scopeOf = watchViews(h.sdk, (sdk) => {
        const real = sdk[c.method];
        sdk[c.method] = function (...args) {
          calls.push({ args: guidless(args), receiver: this === (sdk === h.sdk ? handed : sdk), inScope: scopeOf(this).configurationWrite === true, frames: namedFrames(new Error().stack).slice(0, 4) });
          return real.apply(this, args);
        };
      });
      const mark = h.org.requests.length;
      armed = true;
      reads = [];
      const result = await step(h, c.spec, c.phase, c.opts ? c.opts() : {}, handed);
      const read = reads;
      reads = null;
      const shape = shapeOf(h.org.requests.slice(mark));
      seen[`${name}${lost ? ' lost' : ''}`] = {
        writes: shape.filter((s) => !s.startsWith('GET ')),
        count: shape.length,
        sha256: crypto.createHash('sha256').update(shape.join('\n')).digest('hex'),
        sends: h.org.requests.slice(mark).filter(c.sent).length,
        calls,
        outcome: guidless(result.outcome),
        reads: read,
      };
    }
  }
  assert.deepEqual(seen, LOCK);
});

const FRAMES_1 = ['configuration-transport.js#withConfigurationWriteView', 'configuration-artifacts.js#applyVersion', 'configuration-artifacts.js#applyUpdate', 'configuration-artifacts.js#applyConfiguration'];
const FRAMES_2 = ['membership.js#ensureSolutionComponent', 'configuration-artifacts.js#ensureIn', 'configuration-artifacts.js#applyConfiguration', 'configuration-artifacts.js#Object.runConfigurationStep'];
const FRAMES_3 = ['configuration-transport.js#withConfigurationWriteView', 'creates-passthrough.js#Object.run', 'configuration-artifacts.js#applyCreate', 'configuration-artifacts.js#applyConfiguration'];
// Every property read on the context and on the SDK it was handed, from the write step's start to its end, in order: today's
// route reads nothing more at the three sites (a planted extra read of `ctx.edits` or `ctx.sdk` there moves this). The write
// makes the write scope's view of the handed SDK (engine/context/run-scope-gates.js scopedView: `withTransport`, read twice, and the
// theme-read guard it keeps), then reads the write's member on that view, not on the handed SDK.
const VIEW = ['sdk.withTransport', 'sdk.withTransport', 'sdk.Symbol(model-apps.app-theme-read-guarded-sdk)'];
const READS = {
  'version': [
      'ctx.creates', 'ctx.createUnits', 'ctx.createUnits', 'ctx.sdk', 'sdk.getSolution', 'ctx.solutionUniqueName',
      'ctx.solutionUniqueName', 'ctx.connections', 'ctx.createUnits', 'ctx.createUnits', 'ctx.write', 'ctx.sdk',
      ...VIEW, 'ctx.sdk', 'sdk.getSolution', 'ctx.managed', 'ctx.bindings',
    ],
  'version lost': [
      'ctx.creates', 'ctx.createUnits', 'ctx.createUnits', 'ctx.sdk', 'sdk.getSolution', 'ctx.solutionUniqueName',
      'ctx.solutionUniqueName', 'ctx.connections', 'ctx.createUnits', 'ctx.createUnits', 'ctx.write', 'ctx.sdk',
      ...VIEW, 'ctx.managed', 'ctx.bindings',
    ],
  'membership': [
      'ctx.creates', 'ctx.createUnits', 'ctx.createUnits', 'ctx.creates', 'ctx.Symbol(configuration-artifacts.default-port)',
      'ctx.fence', 'ctx.Symbol(configuration-artifacts.default-port)', 'ctx.fence',
      'ctx.Symbol(configuration-artifacts.default-port)', 'ctx.bindings', 'ctx.managed', 'ctx.creates', 'ctx.creates',
      'ctx.Symbol(configuration-artifacts.default-port)', 'ctx.sdk', 'sdk.findArtifact', 'ctx.sdk', 'sdk.fetchArtifact',
      'ctx.creates', 'ctx.Symbol(configuration-artifacts.default-port)', 'ctx.creates',
      'ctx.Symbol(configuration-artifacts.default-port)', 'ctx.creates', 'ctx.Symbol(configuration-artifacts.default-port)',
      'ctx.solutionUniqueName', 'ctx.solutionUniqueName', 'ctx.connections', 'ctx.createUnits', 'ctx.createUnits', 'ctx.write',
      'ctx.sdk', 'ctx.solutionUniqueName', 'ctx.sdk', ...VIEW, 'ctx.solutionUniqueName', 'sdk.queryRecords', 'sdk.queryRecords',
      'sdk.queryRecords', 'ctx.sdk', 'ctx.solutionUniqueName', 'sdk.queryRecords', 'sdk.queryRecords',
      'sdk.queryRecords', 'ctx.managed', 'ctx.bindings',
    ],
  'membership lost': [
      'ctx.creates', 'ctx.createUnits', 'ctx.createUnits', 'ctx.creates', 'ctx.Symbol(configuration-artifacts.default-port)',
      'ctx.fence', 'ctx.Symbol(configuration-artifacts.default-port)', 'ctx.fence',
      'ctx.Symbol(configuration-artifacts.default-port)', 'ctx.bindings', 'ctx.managed', 'ctx.creates', 'ctx.creates',
      'ctx.Symbol(configuration-artifacts.default-port)', 'ctx.sdk', 'sdk.findArtifact', 'ctx.sdk', 'sdk.fetchArtifact',
      'ctx.creates', 'ctx.Symbol(configuration-artifacts.default-port)', 'ctx.creates',
      'ctx.Symbol(configuration-artifacts.default-port)', 'ctx.creates', 'ctx.Symbol(configuration-artifacts.default-port)',
      'ctx.solutionUniqueName', 'ctx.solutionUniqueName', 'ctx.connections', 'ctx.createUnits', 'ctx.createUnits', 'ctx.write',
      'ctx.sdk', 'ctx.solutionUniqueName', 'ctx.sdk', ...VIEW, 'ctx.solutionUniqueName', 'sdk.queryRecords', 'sdk.queryRecords',
      'sdk.queryRecords', 'ctx.managed', 'ctx.bindings',
    ],
  'create': [
      'ctx.creates', 'ctx.createUnits', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.bindings', 'ctx.managed', 'ctx.creates',
      'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.sdk', 'sdk.findArtifact', 'ctx.creates',
      'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates',
      'ctx.solutionUniqueName', 'ctx.solutionUniqueName', 'ctx.connections', 'ctx.createUnits', 'ctx.write', 'ctx.creates',
      'ctx.creates', 'ctx.creates', 'ctx.bindings', 'ctx.sdk', 'sdk.createArtifact', 'ctx.bindings', 'ctx.sdk', ...VIEW,
      'ctx.sdk', 'sdk.fetchArtifact', 'ctx.bindings', 'ctx.sdk', 'ctx.solutionUniqueName', 'sdk.queryRecords', 'sdk.queryRecords',
      'sdk.queryRecords', 'ctx.managed', 'ctx.bindings',
    ],
  'create lost': [
      'ctx.creates', 'ctx.createUnits', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.bindings', 'ctx.managed', 'ctx.creates',
      'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.sdk', 'sdk.findArtifact', 'ctx.creates',
      'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates', 'ctx.creates',
      'ctx.solutionUniqueName', 'ctx.solutionUniqueName', 'ctx.connections', 'ctx.createUnits', 'ctx.write', 'ctx.creates',
      'ctx.creates', 'ctx.creates', 'ctx.bindings', 'ctx.sdk', 'sdk.createArtifact', 'ctx.bindings', 'ctx.sdk', ...VIEW,
      'ctx.managed', 'ctx.bindings',
    ],
};
const outcome = (found) => ({ saved: [], unchanged: [], pendingPublish: [], refused: [], unknown: [], managedBindings: [], ...found });
const LOCK = {
  version: {
    writes: ['PATCH /solutions(<id1>)'],
    count: 3,
    sha256: '98b2ca3e516709a03588c4df80ec50e757b6249b33149a7f4b14dac0a2114fc7',
    sends: 1,
    calls: [{ args: ['<id>', '1.1.0.0'], receiver: true, inScope: true, frames: FRAMES_1 }],
    outcome: outcome({ saved: [{ kind: 'solutionVersion', key: 'ContosoSol', id: '<id>', action: 'update', fields: ['/version'] }] }),
    reads: READS['version'],
  },
  'version lost': {
    writes: ['PATCH /solutions(<id1>)'],
    count: 2,
    sha256: '1878f06ea897c0760b62fd0d1984b1e94fbbadeaecfeee1e070482f7dd1543a2',
    sends: 1,
    calls: [{ args: ['<id>', '1.1.0.0'], receiver: true, inScope: true, frames: FRAMES_1 }],
    outcome: outcome({ unknown: [{ kind: 'solutionVersion', key: 'ContosoSol', id: '<id>', code: 'CONFIGURATION_WRITE_UNKNOWN', cause: 'CONNECTION_ERROR' }] }),
    reads: READS['version lost'],
  },
  membership: {
    writes: ['POST /AddSolutionComponent'],
    count: 7,
    sha256: '249ef49822775af378ed2d9ed3e2d4c88a0394a972c83f0ab21a5d1a29b5cff7',
    sends: 1,
    calls: [{ args: [{ componentId: '<id>', componentType: 380, solutionUniqueName: 'ContosoSol' }], receiver: true, inScope: true, frames: FRAMES_2 }],
    outcome: outcome({ unchanged: [{ kind: 'environmentVariable', key: 'contoso_Plain', id: '<id>' }] }),
    reads: READS['membership'],
  },
  'membership lost': {
    writes: ['POST /AddSolutionComponent'],
    count: 5,
    sha256: 'f291a1699b9d1ed041c6e9d01a9621eebfbedf761cf3a5df7ec95ae38b382048',
    sends: 1,
    calls: [{ args: [{ componentId: '<id>', componentType: 380, solutionUniqueName: 'ContosoSol' }], receiver: true, inScope: true, frames: FRAMES_2 }],
    outcome: outcome({ unknown: [{ kind: 'environmentVariable', key: 'contoso_Plain', id: '<id>', code: 'SOLUTION_MEMBERSHIP_UNKNOWN', unit: 'membership' }] }),
    reads: READS['membership lost'],
  },
  create: {
    writes: ['POST /environmentvariabledefinitions?$select=environmentvariabledefinitionid'],
    // Two lookups fewer: the platform tables' collection names are known (engine/transport/dataverse-shim.js KNOWN_SET_NAMES).
    count: 5,
    sha256: '50763136d95aa00318ab4395aafa7360a9a758323d42dbf5c70b00ab9c5f9db2',
    sends: 1,
    calls: [{ args: ['environmentVariable', '<id>'], receiver: true, inScope: true, frames: FRAMES_3 }],
    outcome: outcome({ saved: [{ kind: 'environmentVariable', key: 'contoso_Plain', id: '<id>', action: 'create' }], managedBindings: [{ kind: 'environmentVariable', key: 'contoso_Plain', id: '<id>', origin: 'created' }] }),
    reads: READS['create'],
  },
  'create lost': {
    writes: ['POST /environmentvariabledefinitions?$select=environmentvariabledefinitionid'],
    count: 2,
    sha256: '9ac94c1a6a05ea443ee94f470dc6a845f07f5883bd1b4bc4fae6475754f4cf3c',
    sends: 1,
    calls: [{ args: ['environmentVariable', '<id>'], receiver: true, inScope: true, frames: FRAMES_3 }],
    // The SDK answers a push whose create lost its answer as a typed unknown outcome (engine/transport/push-result.js outcomeUnknown),
    // the lost answer beneath it.
    outcome: outcome({ unknown: [{ kind: 'environmentVariable', key: 'contoso_Plain', id: '<id>', code: 'create-outcome-unknown', cause: 'PUSH_OUTCOME_UNKNOWN' }] }),
    reads: READS['create lost'],
  },
};
