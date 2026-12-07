'use strict';
// Decision vectors of promotion PLANNING (engine/read/promotion-plan.js, formerly lib/promotion-plan.js), as plain data: the SDK input
// made from each choice of the maker's (and each refusal of a bad one), what a plan says once its confidential parts are dropped, and
// the result of a plan over scripted SDKs — refused, ready, ready after a refused write, a planning failure of each shape. Pure, so a
// hosted realm (helpers/hosted-realm.js) runs it on the module's own bundled copy.
//
//   await promotionPlanVectors(pp, { bytesOf, codec })
//     bytesOf(text) → the package's bytes as the host holds them (a Buffer on Node; a Uint8Array on a bare host)
//     codec         the host codec handed in with the input (the unchanged module ignored it and used its own)

const thrown = (e) => (e !== null && typeof e === 'object'
  ? { threw: e.message, name: e.name, ...(e.code !== undefined ? { code: e.code } : {}), ...(e.publicMessage !== undefined ? { publicMessage: e.publicMessage } : {}) }
  : { threw: String(e) });

function attempt(fn) {
  try {
    return { value: fn() };
  } catch (e) {
    return thrown(e);
  }
}

// The SDK input without its codec, which is a host's functions: the input says which methods it carries, nothing more.
function inputData(input) {
  const { codec, ...rest } = input;
  return { ...rest, codec: codec && typeof codec === 'object' ? Object.keys(codec).sort() : typeof codec };
}

function settingsVectors(pp) {
  const cases = {
    undefined: undefined,
    null: null,
    'an array': [],
    'a string': 'x',
    'an empty object': {},
    'variables not an array': { EnvironmentVariables: {} },
    'references not an array': { ConnectionReferences: 'x' },
    'entries of each kind': {
      EnvironmentVariables: [{ SchemaName: 'contoso_A', Value: 'v' }, { SchemaName: 'contoso_Empty', Value: '' }, { SchemaName: '', Value: 'v' }, { SchemaName: 'contoso_N', Value: 5 }, null, 'x'],
      ConnectionReferences: [{ LogicalName: 'contoso_sql', ConnectionId: 'c1', ConnectorId: '/p' }, { LogicalName: 'contoso_u', ConnectionId: '' }, { LogicalName: '  ', ConnectionId: 'c2' }, null],
    },
  };
  return Object.entries(cases).map(([name, settings]) => ({ case: name, ...attempt(() => pp.deploymentSettingsOf(settings)) }));
}

function inputVectors(pp, { bytesOf, codec }) {
  const base = { packageBytes: bytesOf('PK\u0003\u0004zip'), appUniqueName: 'contoso_Tickets', codec };
  const cases = {
    'the least': {},
    'every switch granted': { acknowledgeNonAtomicImport: true, overwriteUnmanagedCustomizations: true, publishWorkflows: true, publishApp: true },
    'switches not a real true': { acknowledgeNonAtomicImport: 'yes', overwriteUnmanagedCustomizations: 1, publishWorkflows: {}, publishApp: 'true' },
    'mode managed': { mode: 'managed' },
    'mode unmanaged': { mode: 'unmanaged' },
    'mode empty': { mode: '' },
    'mode both': { mode: 'both' },
    'requirements': { requirements: [{ id: 'r1', kind: 'connection' }] },
    'requirements not an array': { requirements: { id: 'r1' } },
    'limits': { limits: { maxPackageBytes: 10 } },
    'settings': { settings: { EnvironmentVariables: [{ SchemaName: 'contoso_A', Value: 'v' }] } },
    'settings bad': { settings: [] },
    'package empty': { packageBytes: bytesOf('') },
    'package a string': { packageBytes: 'zip' },
    'package missing': { packageBytes: undefined },
    'package an array': { packageBytes: [1, 2, 3] },
    'package one byte': { packageBytes: bytesOf('z') },
    'package two bytes': { packageBytes: bytesOf('zi') },
    'app missing': { appUniqueName: undefined },
    'app blank': { appUniqueName: '   ' },
    'app a number': { appUniqueName: 5 },
    'package empty and mode bad': { packageBytes: bytesOf(''), mode: 'both' },
  };
  return Object.entries(cases).map(([name, change]) => {
    const r = attempt(() => pp.promotionInputOf({ ...base, ...change }));
    return { case: name, ...(r.value ? { value: inputData(r.value) } : r) };
  });
}

function plan(outcome, extra = {}) {
  return {
    schemaVersion: 1, planId: 'p', planDigest: 'd'.repeat(64), outcome, importKind: outcome === 'ready' ? 'upgrade' : 'undetermined',
    package: { sha256: 'a'.repeat(64), solutionUniqueName: 'ContosoTickets', version: '1.0.0.0', managed: true },
    intent: {
      appUniqueName: 'contoso_Tickets', mode: 'managed', values: [{ schemaName: 'contoso_A', value: 'SECRET' }], connections: [{ logicalName: 'c', connectionId: 'SECRET-ID' }],
      settingOverrides: [], requirements: [{ id: 'r1', kind: 'connection', requiredBefore: 'import', secret: 'SECRET' }],
      overwriteUnmanagedCustomizations: false, publishWorkflows: false, acknowledgeNonAtomicImport: true, publishApp: false,
    },
    coverage: [
      { subject: { kind: 'table', logicalName: 'contoso_ticket' }, delivery: 'refused', required: true, complete: false },
      { subject: { kind: 'app', uniqueName: 'contoso_Tickets' }, delivery: 'solution', required: true, complete: true },
      { subject: { kind: 'view' }, delivery: 'solution', required: false, complete: false },
      { subject: { kind: 'form' }, delivery: 'solution', required: true, complete: false },
    ],
    steps: [{ id: 's1', kind: 'import', secret: 'SECRET' }],
    problems: [
      { code: 'PROMOTION_COVERAGE_GAP', phase: 'preflight', blocking: true, message: 'A table cannot be promoted.', subject: { kind: 'table' }, stepId: 's1', httpStatus: 0, extra: 'SECRET' },
      { code: 'PROMOTION_NOTE', phase: 'plan', blocking: 'yes', message: 'A note.' },
    ],
    reads: { getAttempts: 7, complete: true },
    ...extra,
  };
}

function describeVectors(pp) {
  const cases = {
    refused: plan('refused'),
    ready: plan('ready'),
    unknown: plan('unknown', { coverage: undefined, steps: undefined, problems: undefined }),
    'no intent': plan('refused', { intent: undefined }),
    'intent without lists': plan('refused', { intent: { appUniqueName: 'a' } }),
  };
  return Object.entries(cases).map(([name, p]) => ({ case: name, ...attempt(() => pp.describePlan(p)) }));
}

async function planVectors(pp, { bytesOf, codec }, only) {
  const scripts = only || {
    refused: { answer: () => plan('refused') },
    ready: { answer: () => plan('ready') },
    'ready after a refused write': { write: true, answer: () => plan('ready') },
    'a promotion error': { answer: () => { throw Object.assign(new Error('server said SECRET'), { code: 'PROMOTION_REFUSED', problem: { code: 'P', phase: 'preflight', blocking: true, message: 'Fixed text.', extra: 'SECRET' } }); } },
    'an error with a code': { answer: () => { throw Object.assign(new Error('SECRET'), { code: 'ECONNRESET' }); } },
    'an error without a code': { answer: () => { throw new Error('SECRET'); } },
    'a throw of nothing': { answer: () => { throw null; } },
    'the SDK cannot be made': { makeThrows: true, answer: () => plan('ready') },
    'a bad input': { input: { appUniqueName: '' }, answer: () => plan('ready') },
  };
  const out = [];
  for (const [name, script] of Object.entries(scripts)) {
    const calls = [];
    const http = (side) => ({
      async get(url) { calls.push([side, 'GET', url]); return { status: 200, body: {} }; },
      async post(url) { calls.push([side, 'POST', url]); return { status: 204 }; },
    });
    const makeSdk = (client, side) => {
      calls.push(['makeSdk', side]);
      if (script.makeThrows) throw new Error('no SDK');
      return {
        async planPromotion(source, input) {
          calls.push(['planPromotion', source !== null && typeof source === 'object', inputData(input)]);
          if (script.sourceWrite) await source.sendThrough('https://contoso-dev.crm.dynamics.com/api/data/v9.2/solutions(00000000-0000-0000-0000-000000000001)').catch((e) => calls.push(['source write refused', e && e.message]));
          if (script.write) await client.post('https://contoso-test.crm.dynamics.com/api/data/v9.2/ImportSolution', {}).catch((e) => calls.push(['write refused', e && e.message]));
          await client.get('https://contoso-test.crm.dynamics.com/api/data/v9.2/WhoAmI');
          return script.answer();
        },
        sendThrough: (url) => client.post(url, {}),
      };
    };
    const input = { packageBytes: bytesOf('PK\u0003\u0004zip'), appUniqueName: 'contoso_Tickets', codec, ...(script.input || {}) };
    let result;
    try {
      result = { value: await pp.planAppPromotion({ sourceHttpClient: http('source'), targetHttpClient: http('target'), makeSdk, input }) };
    } catch (e) {
      result = thrown(e);
    }
    out.push({ case: name, calls, ...result });
  }
  return out;
}

// Edges recorded after the first golden, from the same unchanged module: a value that is only whitespace (kept, unlike a blank
// connection id), and a write the SOURCE side attempts while planning.
async function edgeVectors(pp, options) {
  const settings = { EnvironmentVariables: [{ SchemaName: 'contoso_Space', Value: '   ' }, { SchemaName: 'contoso_Tab', Value: '\t' }, { SchemaName: '   ', Value: 'v' }],
    ConnectionReferences: [{ LogicalName: 'contoso_space', ConnectionId: '   ' }, { LogicalName: 'contoso_ok', ConnectionId: ' c3 ' }] };
  return {
    settings: [{ case: 'whitespace values and ids', ...attempt(() => pp.deploymentSettingsOf(settings)) }],
    plan: await planVectors(pp, options, { 'ready after a refused source write': { sourceWrite: true, answer: () => plan('ready') } }),
  };
}

async function promotionPlanVectors(pp, options) {
  return {
    settings: settingsVectors(pp),
    input: inputVectors(pp, options),
    describe: describeVectors(pp),
    plan: await planVectors(pp, options),
    edges: await edgeVectors(pp, options),
  };
}

// What a bare host hands in, made where this file runs (a hosted realm's own values): the package's bytes as a plain Uint8Array
// (one byte per char code of the text, the bytes Buffer.from(text, 'latin1') holds), and a codec of the test's own whose base64 is
// the engine's pure encoder, a bare host's (bundled into the realm: the test names support/base64.js among its entries).
function bareHostOptions() {
  const { encodeBase64 } = require('../../../../../../plugins/model-apps/engine/support/base64.js');
  const bytesOf = (text) => { const out = new Uint8Array(text.length); for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff; return out; };
  return { bytesOf, codec: Object.freeze({ inflateRaw: () => new Uint8Array(0), sha256: () => '0'.repeat(64), encodeBase64 }) };
}

module.exports = { promotionPlanVectors, bareHostOptions };
