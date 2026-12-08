'use strict';
// The host errors the catalogue's world cannot reach: its host answers every call with undefined, so no run gets as far as
// spec.writeDoc's document write, or past prepare-compiler-refresh's first check. These runs drive those calls with hosts that answer
// enough to reach them, each throwing a recording error (catalogue-world.js `recordingError`): plain, an SdkError the projector
// projects, either stating that nothing changed, each also frozen, sealed or not extensible; under both diagnostics levels, with and
// without the caller's hooks. The engine is the caller's (`createEngine`, `CAPABILITIES`), so the same runs can be made on another
// engine root. Each run answers what the engine read and wrote of the thrown error, in order, and the outcome.
const { SERVICES } = require('./node-url-facts.js');
const { planSpec } = require('./plan-files.js');
const { recordingError } = require('./catalogue-world.js');

const G = '0f8fad5b-d9cb-469f-a165-70867728950e';
const SEALS = { '': (e) => e, ' frozen': Object.freeze, ' sealed': Object.seal, ' non-extensible': Object.preventExtensions };
class SdkError extends Error {}
const KINDS = {
  plain: () => new Error('the host failed'),
  sdk: () => new SdkError('the host failed'),
  'stating nothing': () => Object.assign(new Error('refused before writing'), { outcome: 'nothing' }),
  'sdk stating nothing': () => Object.assign(new SdkError('refused before writing'), { outcome: 'nothing' }),
};
const sdk = { SdkError, toSafeError: () => ({ code: 'APP_UPDATE_OUTCOME_UNKNOWN', statusCode: 504, unknown: true, transient: true }) };
const noop = () => undefined;

// spec.writeDoc's ports over memory, the throwing member the target's.
function docPorts(throwing, fail) {
  let who = 'maker';
  const files = {
    resolve: (p) => `/work/${p}`, dirname: (p) => p.slice(0, p.lastIndexOf('/')), join: (a, b) => `${a}/${b}`,
    readText: () => JSON.stringify(planSpec()), safeDir: noop, writeSafe: throwing === 'writeSafe' ? fail : noop,
  };
  const tokens = { read: () => ({ token: 't', expiresOn: null, identity: who }), now: () => 0, identity: () => who };
  const environment = {
    readAppAccess: async (url, spec, given) => {
      if (throwing === 'readAppAccess, the account changed') {
        who = 'someone else';
        try { given.tokens.get(url); } catch { /* the change is the engine's to answer */ }
      }
      if (throwing.startsWith('readAppAccess')) fail();
      return { state: 'unreadable', appUnique: 'contoso_app', reason: 'not checked' };
    },
  };
  return { files, environment, tokens };
}

// page.command's ports over memory, the member `throwing` failing on its `at`-th call.
function pagePorts(throwing, at, fail) {
  const counted = (member, answer) => {
    let calls = 0;
    return (...args) => (member === throwing && ++calls === at ? fail() : answer(...args));
  };
  return {
    environment: {
      ...Object.fromEntries(['enumerateEnv', 'enumeratePages', 'read', 'describe', 'baseLanguage', 'placeInApp', 'removeFromApp', 'delete', 'underLease'].map((k) => [k, noop])),
      runtimeTypes: counted('runtimeTypes', () => ({ text: 'export {}' })),
      compilerRefresh: counted('compilerRefresh', async () => ({ action: 'refresh', proposedSource: 'export {}' })),
    },
    files: {
      resolve: (p) => `/work/${p}`, dirname: (p) => p.slice(0, p.lastIndexOf('/')), isThere: () => false, join: (a, b) => `${a}/${b}`,
      readBytes: noop, removeFile: noop, readText: () => 'export {}',
      outputFolder: counted('outputFolder', (p) => p), plainFileTarget: counted('plainFileTarget', noop),
      sameFile: counted('sameFile', () => false), writeText: counted('writeText', (p) => p),
    },
  };
}

const REFRESH = { verb: 'prepare-compiler-refresh', args: { pageId: G, file: 'page.tsx', outputFile: 'out/page.tsx' } };
const TYPES = { verb: 'types', args: { dataSources: ['account'], outputFile: 'types.ts', detail: 'none' } };
const TARGETS = [
  ...['writeSafe', 'readAppAccess', 'readAppAccess, the account changed'].map((throwing) => ({
    name: `spec.writeDoc ${throwing} throws`, op: 'spec.writeDoc', input: { specFile: 'app-spec.json', envUrl: 'https://contoso.crm.dynamics.com' },
    ports: (fail) => docPorts(throwing, fail),
  })),
  ...[['sameFile', 1], ['sameFile', 2], ['outputFolder', 1], ['compilerRefresh', 1], ['writeText', 1]].map(([throwing, at]) => ({
    name: `page.command refresh ${throwing} call ${at} throws`, op: 'page.command', input: REFRESH, ports: (fail) => pagePorts(throwing, at, fail),
  })),
  ...['plainFileTarget', 'runtimeTypes'].map((throwing) => ({
    name: `page.command types ${throwing} throws`, op: 'page.command', input: TYPES, ports: (fail) => pagePorts(throwing, 1, fail),
  })),
];

async function targetedRuns({ createEngine, CAPABILITIES }) {
  const runs = {};
  const engineOf = (ports, diagnostics) => createEngine(ports, { profile: 'local', capabilities: [...CAPABILITIES], services: SERVICES, sdk, diagnostics });
  const outcomeOf = async (engine, request, hooks) => {
    try {
      const answer = await engine.run(request, hooks);
      return answer.ok ? 'ok' : answer.error.outcome;
    } catch {
      return 'rejected';
    }
  };
  for (const target of TARGETS) {
    for (const [kind, make] of Object.entries(KINDS)) {
      for (const [seal, close] of Object.entries(SEALS)) {
        for (const diagnostics of ['safe', 'full']) {
          for (const hooksGiven of [false, true]) {
            const log = [];
            const error = recordingError(close(make()), 'thrown', log);
            const outcome = await outcomeOf(engineOf(target.ports(() => { throw error; }), diagnostics), { op: target.op, input: target.input }, hooksGiven ? { onWarning: noop } : undefined);
            runs[`${target.name}, ${kind}${seal} | ${diagnostics}${hooksGiven ? '+hooks' : ''}`] = { sequence: log.join('; '), outcome };
          }
        }
      }
    }
  }
  // One error object thrown twice: by the refresh's check after it made its folder, then by a later `types` refusing its output name.
  for (const diagnostics of ['safe', 'full']) {
    const log = [];
    const error = recordingError(new Error('could not compare'), 'thrown', log);
    const fail = () => { throw error; };
    const first = await outcomeOf(engineOf(pagePorts('sameFile', 2, fail), diagnostics), { op: 'page.command', input: REFRESH });
    runs[`one error: the refresh's second check | ${diagnostics}`] = { sequence: log.splice(0).join('; '), outcome: first };
    const later = await outcomeOf(engineOf(pagePorts('plainFileTarget', 1, fail), diagnostics), { op: 'page.command', input: TYPES });
    runs[`one error: then types' output name | ${diagnostics}`] = { sequence: log.join('; '), outcome: later };
  }
  return runs;
}

module.exports = { targetedRuns };
