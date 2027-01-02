'use strict';
// Scenarios of the engine's teardown apply (engine/operations/app-teardown.js, app.teardown) as plain data, run through the engine
// itself (engine/index.js createEngine) with every port in memory: the steps are engine/teardown/run.js over engine/teardown/apply.js
// and an SDK that records each call, and the workspace's journal — the build lease, the changed-only tombstone and its heartbeat, the
// configuration create evidence, the folders a lease makes — is a map this helper holds. Teardown deletes in a user's environment, so
// what is compared is what it asks for: each SDK call in order, each journal call, each printed line, and the answer.
//
// Pure, so a hosted realm (helpers/hosted-realm.js) runs it on the engine's own bundled copy and Node runs it on the modules: the two
// lists are the same (scripts/tests/teardown/teardown-op-hosted.test.js). Only the URL parser crosses, as JSON text (`urlText(text, base)`).
//
//   await teardownOpVectors(urlText) → [{ name, answer, sdk, journal, printed }]
//   teardownOpCase(url, how) → { input, ports, ... }: one scenario's request and in-memory ports, for a test that runs it its own way
//     (the answer-completeness and safe-projection tests); `how.failMessage` words the scripted failure, `how.worldOver` sets
//     the fresh workspace's state (`{ evidence: true }`, `{ tombstoneRefused: true }`, `{ othersRunning: true }`), and `how.applyReads` answers the
//     caller's `apply` read by read (the last one repeated; each read noted in the journal), as a caller that withdraws it mid-run would.

const { createEngine } = require('../../../../../../plugins/model-apps/engine/index.js');
const { createTeardownApply } = require('../../../../../../plugins/model-apps/engine/teardown/apply.js');
const { createTeardownRun } = require('../../../../../../plugins/model-apps/engine/teardown/run.js');
const { newRecord, recordIdOf } = require('../../../../../../plugins/model-apps/engine/contract/creation-record.js');
const { encodeBase64 } = require('../../../../../../plugins/model-apps/engine/support/base64.js');
const { encodeUtf8 } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');

const PLUGIN_VERSION = '1.0.0';
const WORKSPACE = 'C:/work/support-desk/.maker-workspace';
const ENV = 'https://contoso.crm.dynamics.com';

const spec = () => ({
  app: { name: 'Support Desk' },
  solution: { uniqueName: 'SupportDesk', publisherPrefix: 'new' },
  entities: [{ schemaName: 'new_Ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'new_Name', displayName: 'Name' } }],
});

// What a teardown asks before its first delete (engine/teardown/preflight.js, ownership.js): an unmanaged solution, a custom table that a build of this app made, nothing
// else on it and nobody who uses it. An earlier teardown deleted the app.
const [ORGANIZATION, SOLUTION, TABLE, GONE_APP] = [1, 2, 3, 4].map((n) => `0a7c1e00-0000-4000-8000-00000000000${n}`);
const MADE = '2026-10-01T00:00:00Z';
const RECORD = recordIdOf(sha256Hex, { organization: ORGANIZATION, solution: SOLUTION });
function firstLook(path) {
  const ok = (body) => ({ status: 200, headers: {}, body });
  if (path.startsWith("/EntityDefinitions(LogicalName='new_ticket')")) return ok({ LogicalName: 'new_ticket', MetadataId: TABLE, CreatedOn: MADE, IsCustomEntity: true, IsManaged: false, Attributes: [], ManyToOneRelationships: [], ManyToManyRelationships: [] });
  if (path.startsWith('/solutions?')) return ok({ value: [{ solutionid: SOLUTION, uniquename: 'SupportDesk', ismanaged: false }] });
  if (path === '/WhoAmI()') return ok({ OrganizationId: ORGANIZATION });
  if (path.startsWith(`/webresourceset(${RECORD})`)) {
    const entry = { kind: 'table', id: TABLE, name: 'new_ticket', at: MADE, answeredAt: MADE, run: GONE_APP, app: GONE_APP, appName: 'new_supportdesk' };
    return ok({ webresourceid: RECORD, ismanaged: false, content: encodeBase64(encodeUtf8(JSON.stringify({ ...newRecord({ organization: ORGANIZATION, solution: SOLUTION }), entries: [entry] }))) });
  }
  if (path.startsWith(`/appmodules(${GONE_APP})/`)) return { status: 404, headers: {}, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } };
  return ok({ value: [] });
}

const DELETE_NAME = /^(delete|remove)/i;
const LIST_NAME = /^(query|resolve|list|retrieve|find|read|fetch)/i;

// An SDK that answers every method: resolveArtifact the rows of `live` (the environment, `kind:name`, carried from run to run) that it
// asks for, any other list-like method an empty list, anything else nothing — or the scripted failure, thrown by the delete-like call
// numbered `failAt` (1-based); a delete that succeeds takes its row out of `live`. `sdk.dataverse.<m>` likewise. Every call is logged
// by its path and arguments.
function recordingSdk(failAt, live, failMessage = 'HTTP 503: Service Unavailable') {
  const calls = [];
  let deletes = 0;
  const brief = (v) => (v === undefined ? '<undefined>' : typeof v === 'function' ? '<fn>' : JSON.parse(JSON.stringify(v)));
  const method = (prefix, name) => async (...args) => {
    calls.push([prefix + name, ...args.map(brief)]);
    if (DELETE_NAME.test(name)) {
      deletes += 1;
      if (deletes === failAt) throw Object.assign(new Error(failMessage), { code: 'CONNECTION_ERROR', statusCode: 503 });
      live.splice(0, live.length, ...live.filter((row) => row !== args[0]));
    }
    if (prefix === '' && name === 'resolveArtifact') {
      const row = `${args[0]}:${args[1].name || args[1].uniqueName}`;
      return live.includes(row) ? [{ id: row, name: args[1].name || args[1].uniqueName }] : [];
    }
    // The solution step reads `ismanaged` with the solution it finds.
    if (prefix === '' && name === 'queryRecords' && args[0] === 'solution') {
      const uniqueName = /^uniquename eq '(.*)'$/.exec(args[1].filter)[1];
      return live.includes(`solution:${uniqueName}`) ? [{ solutionid: `solution:${uniqueName}`, uniquename: uniqueName, ismanaged: false }] : [];
    }
    if (prefix === 'dataverse.' && name === 'get') return firstLook(args[0]);
    return LIST_NAME.test(name) ? [] : undefined;
  };
  const surface = (prefix) => new Proxy({}, {
    get(target, name) {
      if (typeof name !== 'string' || name === 'then') return undefined;
      if (name === 'dataverse' && prefix === '') return surface('dataverse.');
      if (name === 'chain' && prefix === 'dataverse.') return undefined; // a client that reads each page as it is asked (managed/app-components.js collectionRows)
      return method(prefix, name);
    },
  });
  return { sdk: surface(''), calls };
}

// The page-ownership records' ports (engine/state/page-ownership-records.js) over a workspace that holds no record: its folder is not
// there to list, so a page step finds nothing of this app's, and a write or a delete of a record would change a scenario's answer.
function emptyRecords(url) {
  const absent = (what) => () => { throw Object.assign(new Error(`${what}: no such file or directory`), { code: 'ENOENT' }); };
  const refused = (what) => () => { throw new Error(`state.files.${what}: no teardown scenario writes a record`); };
  return {
    files: {
      resolve: (dir) => dir, join: (...parts) => parts.join('/'), appSource: (root, file) => `${root}/${file}`,
      lstat: absent('lstat'), readdir: absent('readdir'), readText: absent('readText'),
      safeDir: refused('safeDir'), unlink: refused('unlink'), writeAtomic: refused('writeAtomic'),
    },
    url,
    redact: { text: (text) => text },
  };
}

// The workspace's journal, in memory: one snapshot (`tombstoned`, the teardowns in flight), the lease's holder, the configuration
// create evidence, and which folders exist. `world` carries over from one run to the next, so a resumed teardown finds what an
// interrupted one left.
function memoryJournal(world, log) {
  const note = (...entry) => log.push(entry);
  return {
    missingTop(dir) { note('missingTop', dir); return world.folderMade ? null : dir; },
    unresolved(dir) {
      note('unresolved', dir);
      if (world.evidence) {
        throw Object.assign(new Error('a configuration create unit is not settled (configuration-create-pending)'), {
          name: 'ConfigurationCreateHalt', code: 'configuration-create-pending', retry: 'never', nextStep: 'Run configuration-recovery.js inspect.',
        });
      }
    },
    async withLease(options, work) {
      note('withLease', options.workspaceDir, options.appUniqueName);
      if (world.leaseHeld) throw Object.assign(new Error(`a build of ${options.appUniqueName} holds the lease`), { code: 'build-locked' });
      world.leaseHeld = true;
      world.folderMade = true;
      try {
        return await work();
      } finally {
        world.leaseHeld = false;
        note('leaseReleased');
      }
    },
    tombstone(dir) {
      note('tombstone', dir);
      if (world.tombstoneRefused) return { ok: false, reason: 'the snapshot is locked' };
      world.generation += 1;
      const teardownId = `teardown-${world.generation}`;
      world.snapshot = { tombstoned: true, inFlight: [...(world.snapshot ? world.snapshot.inFlight : []), teardownId] };
      return { ok: true, teardownId, createdDir: world.createdOnce ? null : dir };
    },
    beat(dir, teardownId) { note('beat', teardownId); return () => note('beatStopped', teardownId); },
    release(dir, teardownId, options) {
      note('release', teardownId, Boolean(options && options.keep));
      const inFlight = world.snapshot.inFlight.filter((id) => id !== teardownId);
      if (!(options && options.keep) && inFlight.length === 0) world.snapshot = null;
      else world.snapshot = { tombstoned: true, inFlight };
      // Another teardown of this workspace still listed, its process id in use (host/apply-snapshot-store.js releaseTombstone's answer).
      if (world.othersRunning) return { ok: true, left: 1, others: [{ pid: 99999 }], staleMs: 600000, reason: '1 other teardown running' };
      return { ok: true, left: inFlight.length };
    },
    removeCreatedDir(dir, createdDir) { note('removeCreatedDir', createdDir); world.folderMade = false; },
  };
}

function environmentOf(sdk, log, url) {
  const printed = [];
  const run = createTeardownRun({
    apply: createTeardownApply({ wait: { wait: () => Promise.resolve() }, state: emptyRecords(url) }),
    fence: { open: () => { log.push(['fenceOpened']); return { barrier: null }; } },
    views: { stopHeld: () => { throw new Error('views.stopHeld: the recording SDK guards no delete'); } },
    marks: { guardedDeletes: () => false },
  });
  return {
    printed,
    environment: {
      runTeardown: (s, opts, deps) => run.runTeardown(s, opts, { sdk, emit: deps.emit, warn: deps.warn }),
      rereadFence: () => { log.push(['rereadFence']); },
      log: (line) => { printed.push(line); },
      warn: (message) => { printed.push(`warn: ${message}`); },
      emit: () => { throw new Error('emit: a tallied run prints its own steps'); },
      underLease: async (result, info) => { log.push(['underLease', Boolean(result && result.ok), info.workspaceCreated]); },
      endFenced: (ran) => ran,
      endLeased: (work) => work,
      endWarned: (told) => told,
    },
  };
}

const plain = (v) => (v === undefined ? '<undefined>' : JSON.parse(JSON.stringify(v)));

const freshWorld = () => ({ live: ['webResource:new_supportdesk_icon', 'solution:SupportDesk'], leaseHeld: false, folderMade: false, evidence: false, tombstoneRefused: false, generation: 0, snapshot: null, createdOnce: false });

function teardownOpCase(url, { failAt = 0, failMessage, options = {}, drop = null, world = freshWorld(), worldOver = {}, applyReads = null } = {}) {
  Object.assign(world, worldOver);
  const { sdk, calls } = recordingSdk(failAt, world.live, failMessage);
  const journalLog = [];
  const { environment, printed } = environmentOf(sdk, journalLog, url);
  const journal = memoryJournal(world, journalLog);
  const ports = { environment, journal };
  // An input is plain data, so an option a scenario takes away is left out, not set to undefined.
  const given = Object.fromEntries(Object.entries({ apply: true, allowDestructive: true, workspaceDir: WORKSPACE, env: ENV, tally: true, ...options }).filter(([, v]) => v !== undefined));
  const reads = applyReads ? [...applyReads] : null;
  environment.applying = () => {
    if (!reads) return given.apply;
    const value = reads.length > 1 ? reads.shift() : reads[0];
    journalLog.push(['applying', value]);
    return value;
  };
  // A method taken away, or the whole port: left out, or handed as null.
  if (drop && drop.method) delete ports[drop.port][drop.method];
  else if (drop && drop.asNull) ports[drop.port] = null;
  else if (drop) delete ports[drop.port];
  return { input: { spec: spec(), options: given }, ports, calls, journalLog, printed, world };
}

async function runOnce(services, world, how = {}) {
  const { input, ports, calls, journalLog, printed } = teardownOpCase(services.url, { ...how, world });
  const engine = createEngine(ports, { profile: 'local', services, capabilities: ['environment', 'journal'] });
  const envelope = await engine.run({ op: 'app.teardown', input });
  const answer = envelope.ok ? { ok: true, result: plain(envelope.result) } : { ok: false, code: envelope.error.code, message: String(envelope.error.message) };
  return { answer, sdk: calls, journal: journalLog, printed, world: plain(world) };
}

async function teardownOpVectors(urlText) {
  const services = {
    url: { parse: (text, base) => JSON.parse(urlText(String(text), base === undefined ? undefined : String(base))) },
    facts: { pluginVersion: PLUGIN_VERSION },
  };
  const out = [];
  const scenario = async (name, world, how) => { out.push({ name, ...(await runOnce(services, world, how)) }); };
  await scenario('clean teardown in a workspace it makes', freshWorld());
  // A delete fails in the middle: the run goes on, finishes with errors, and keeps the tombstone. Run again over what it left: the
  // resumed teardown is clean, so the snapshot goes and the folder the first run made stays (the first run made it).
  const interrupted = freshWorld();
  await scenario('a delete that fails in the middle', interrupted, { failAt: 2 });
  interrupted.createdOnce = true;
  await scenario('the interrupted teardown resumed', interrupted);
  await scenario('not authorized: refused, nothing read', freshWorld(), { options: { allowDestructive: false } });
  await scenario('a dry run: nothing fenced or leased', freshWorld(), { options: { apply: false } });
  await scenario('the build lease held: refused before the fence', { ...freshWorld(), leaseHeld: true });
  await scenario('configuration create evidence: refused under the lease', { ...freshWorld(), evidence: true });
  await scenario('a tombstone that cannot be written: nothing deleted', { ...freshWorld(), tombstoneRefused: true });
  await scenario('no workspace: no lease, no tombstone', freshWorld(), { options: { workspaceDir: undefined } });
  // A host that lacks a port the operation declares is refused by name before anything is read or changed.
  await scenario('no rereadFence on the environment port', freshWorld(), { drop: { port: 'environment', method: 'rereadFence' } });
  await scenario('no release on the journal port', freshWorld(), { drop: { port: 'journal', method: 'release' } });
  // The caller withdraws `apply` after the authorization: the run is a preview from there on, nothing fenced or deleted. A run admitted
  // as a preview stays one when a later read says apply.
  await scenario('apply withdrawn after the authorization: a preview', freshWorld(), { applyReads: [true, false] });
  await scenario('apply withdrawn under the lease, before the steps: a preview', freshWorld(), { applyReads: [true, true, false] });
  await scenario('a preview that a later read says apply: still a preview', freshWorld(), { options: { apply: false }, applyReads: [false, true] });
  await scenario('no journal port', freshWorld(), { drop: { port: 'journal' } });
  await scenario('a null environment port', freshWorld(), { drop: { port: 'environment', asNull: true } });
  // A clean teardown on the engine route whose release keeps the snapshot: another teardown of the workspace is still listed.
  await scenario('another teardown still listed: the snapshot kept', freshWorld(), { worldOver: { othersRunning: true }, options: { engineRoute: true } });
  return out;
}

module.exports = { teardownOpVectors, teardownOpCase, PLUGIN_VERSION };
