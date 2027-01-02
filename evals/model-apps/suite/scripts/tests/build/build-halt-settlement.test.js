'use strict'; // @test area=build layer=unit kind=behaviour
// A build that stops for good still settles what its attempts owed (build-model-app.js, after the last attempt): the views and forms they
// saved that no publish phase published, what the spec's tables still hold saved and not published, and the name column lengths no
// attempt got as far as setting. Today's route sends that over the SDKs the command holds; the engine route holds none, so it sends it in
// one 'post' lease of the run's own root (host/engine-build-deps.js settleHalt) before the root ends. Each case runs from the real entry,
// main(), on both routes, over the same organisation and the same test body, and compares what the settlement sent (the requests after the
// body's last attempt), what it said, how the run exited and what the journal closed with.
// First, before a module can take the real timers: the pauses before a stopped build is run again are skipped, not waited out (helpers/virtual-clock.js).
require('../helpers/virtual-clock.js').installVirtualClock({ maxSkippedMs: 45000 }); // the file waits 29 s in all
require('../helpers/own-temp-folder.js');
// Before anything loads the build writer: the test-only look at an attempt's run state the pin halt cases below inject through.
const { onWriterRun } = require('../helpers/writer-run-hook.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { appFolder } = require('../helpers/build-command-harness.js');
const entry = require('../helpers/engine-entry-route.js');
const { makeOrg, spec: orgSpec } = require('../helpers/route-oracle-org.js');
const realSdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const realEngineDeps = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { makeRunner, provisionDataModel } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
const genpageSdk = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { pinHoldWorld, isPin } = require('../helpers/app-component-recovery-build.js');
const { KITCHEN_SINK_GRANT_KEYS } = require('../helpers/lifecycle-harness.js');

const TRANSIENT = 'CustomizationLockException: try again later';
const TABLE = 'contoso_project';
const LONG = { ...entry.PROJECT, primaryAttribute: { ...entry.PROJECT.primaryAttribute, maxLength: 200 } };
// What a halt carries is not enumerable (host/sdk-build.js runSdkBuild), so the test body's halts carry it the same way.
const carrying = (error, fields) => { for (const [k, v] of Object.entries(fields)) Object.defineProperty(error, k, { value: v }); return error; };
const finalHalt = (fields = {}) => carrying(new realSdkBuild.BuildHalt('refused', { phase: 'data-model', statusCode: 400 }), fields);

// One request as a line: its method and its decoded path below the Web API root, whichever route sent it (today's hands the hook a full
// URL, the engine's in-memory socket the path alone).
const lineOf = (req) => `${req.method} ${decodeURIComponent(String(req.url)).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/data\/v\d+(\.\d+)?/, '')}`;

// Each organisation makes its own ids, so an id is compared by where it first appears among the requests compared.
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
function aliased(lines) {
  const seen = new Map();
  return lines.map((l) => l.replace(GUID, (id) => { const k = id.toLowerCase(); if (!seen.has(k)) seen.set(k, `<id ${seen.size + 1}>`); return seen.get(k); }));
}

// The organisation's own answer to a read the test makes to set a case up.
async function read(orgOf, apiPath) {
  const res = await orgOf.request({ url: `${orgOf.origin}/api/data/v9.2/${apiPath}`, method: 'GET', headers: {} });
  assert.strictEqual(res.statusCode, 200, `${apiPath}: ${res.body}`);
  return JSON.parse(String(res.body));
}

// The command calls `deps.settleHalt` unguarded after a final halt (build-model-app.js), and the engine deps the command makes always
// carry it (host/engine-build-deps.js), so engine deps without it would end a halted build on a TypeError in the halt's place. That is
// a test's mistake, not a route the command can take, so it is refused here rather than guarded in the command: every engine run
// below makes its deps through this.
function settlingDeps(make) {
  return (...args) => {
    const deps = make(...args);
    if (!deps || typeof deps.complete !== 'function' || typeof deps.settleHalt !== 'function') throw new Error('these engine deps carry no settleHalt: a final halt would end on a TypeError in its place');
    return deps;
  };
}

// The run of `spec` on `route` from main() over `orgOf`, with the build body replaced by `body(spec, opts, attempt)`. Every request either
// route sends is a line in `events`, and each attempt of the body a marker, so what the settlement sent is what follows the last marker;
// `settled` is what follows the end of the body's last attempt, leaving out what the body sent itself. On the engine route, `leases`
// lists the kind of each lease the command's deps ask the root for (their only use of it, engine-build-deps.js), and `deps(made)`, when
// given, answers the deps the command is handed in place of those it made. With `real` (the engine route), each attempt is the product's
// own engine entry, counted the same way: the body is handed, as its fourth argument, the call that runs that attempt for real. `fault(req,
// text)`, when given, answers a request in the organisation's place (null to let it).
async function run(t, route, spec, { orgOf, folder, body, argv = entry.RESUME_ARGV, deps = null, real = false, fault = null }) {
  const events = [];
  const leases = [];
  let attempts = 0;
  const attempt = async (s, o, through) => {
    attempts += 1;
    events.push(`-- attempt ${attempts}`);
    try { return await body(s, o, attempts, through); } finally { events.push(`-- attempt ${attempts} ended`); }
  };
  const stub = (s, o) => attempt(s, o, undefined);
  const countedPair = (pair) => Object.freeze({ ...pair, run: (s, o, sealed) => attempt(s, o, () => pair.run(s, o, sealed)) });
  const answer = async (req, text) => { events.push(lineOf(req)); return fault ? fault(req, text) : null; };
  let exit;
  let stderr;
  let thrown;
  if (route === 'today') {
    const r = await entry.todayRun(spec, { folder, orgOf, argv, answer, requires: { './host/sdk-build.js': { ...realSdkBuild, runSdkBuild: stub } } });
    exit = r.exit;
    stderr = r.stderr;
  } else {
    const counted = (built) => Object.freeze({ withAttempt: (kind, work) => { leases.push(kind); return built.withAttempt(kind, work); } });
    const engineBuildDeps = settlingDeps((built, ...rest) => { const made = realEngineDeps.engineBuildDeps(counted(built), ...rest); return deps ? deps(made) : made; });
    const entries = real
      ? { openApplyEntry: (binding) => countedPair(realSdkBuild.openApplyEntry(binding)), commandLineEngineEntry: (token, binding) => countedPair(realSdkBuild.commandLineEngineEntry(token, binding)) }
      : { openApplyEntry: entriesOver(stub).createEngineEntry };
    const r = await entry.mainRun(t, spec, { argv, folder, orgOf, answer, modules: { './host/sdk-build.js': { ...realSdkBuild, ...entries }, './host/engine-build-deps.js': { ...realEngineDeps, engineBuildDeps } } });
    // main() rejects with a halt, which the command line's handler prints and exits on (build-model-app.js `main().catch(reportMainFailure)`).
    ({ thrown } = r.settled);
    if (thrown) { try { await r.run.cli.exports.reportMainFailure(thrown); } catch (e) { if (e.exitCode === undefined) throw e; exit = e.exitCode; } } else exit = r.settled.exitCode;
    stderr = r.run.cli.stderrText();
  }
  const journal = fs.readFileSync(path.join(folder.workspaceDir, 'build-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const end = journal.filter((r) => r.event === 'run-end').pop();
  const ending = end ? { status: end.status, phase: end.phase, message: end.message } : null;
  assert.ok(attempts > 0, `the ${route} route ran the body: ${stderr.slice(-800)}`);
  const warnings = stderr.split('\n').filter((l) => l.startsWith('\u26a0'));
  const after = (marker) => aliased(events.slice(events.lastIndexOf(marker) + 1).filter((l) => !l.startsWith('-- ')));
  return { sent: after(`-- attempt ${attempts}`), settled: after(`-- attempt ${attempts} ended`), leases, attempts, exit, stderr, warnings, ending, thrown, retries: journal.filter((r) => r.status === 'retry').length };
}

// Both routes over organisations made the same way, each set up by `seed(orgOf, folder)`; the engine's settlement is today's.
async function bothRoutes(t, spec, { seed = async () => {}, body, said = [], argv }) {
  const out = {};
  for (const route of ['today', 'engine']) {
    const orgOf = makeOrg();
    const folder = appFolder(spec);
    const given = await seed(orgOf, folder);
    out[route] = await run(t, route, spec, { orgOf, folder, argv, body: (s, o, n) => body(s, o, n, given) });
  }
  const { today, engine } = out;
  for (const line of said) {
    assert.ok(today.stderr.includes(line), `today's route says: ${line}\n${today.stderr}`);
    assert.ok(engine.stderr.includes(line), `the engine route says what today's does: ${line}\n${engine.stderr}`);
  }
  assert.deepStrictEqual(engine.sent, today.sent, 'the engine route settles with the requests today\'s sends, in the same order');
  assert.deepStrictEqual(engine.warnings, today.warnings, 'the engine route warns as today\'s does, in the same order');
  assert.deepStrictEqual([engine.exit, engine.ending, engine.attempts, engine.retries], [today.exit, today.ending, today.attempts, today.retries], 'the same exit, journal close and attempts');
  assert.strictEqual(today.exit, 1, 'the run halted');
  assert.deepStrictEqual([today.ending.status, today.ending.phase, today.ending.message.split(' ')[0]], ['halt', 'data-model', 'refused'], 'the halt is what the journal closes with');
  return out;
}

// The organisation the case's table was built into, by an ordinary build on today's route from the same folder (the command reads the
// folder's spec file, so the seed's spec is put there for its build and the case's put back).
async function seeded(orgOf, folder) {
  const asked = fs.readFileSync(folder.specPath);
  fs.writeFileSync(folder.specPath, JSON.stringify(orgSpec({ entities: [entry.PROJECT] })));
  const built = await entry.todayRun(null, { folder, orgOf, argv: entry.PUBLISH });
  fs.writeFileSync(folder.specPath, asked);
  assert.strictEqual(built.exit, 0, `the seed build: ${built.stderr.slice(-1500)}`);
}

test('a final halt publishes the view an earlier attempt saved and no publish phase published', { timeout: 120000 }, async (t) => {
  const spec = orgSpec({ entities: [entry.PROJECT] });
  const out = await bothRoutes(t, spec, {
    seed: async (orgOf, folder) => {
      await seeded(orgOf, folder);
      const [view] = orgOf.find('savedqueries', (r) => r.name === 'Active Projects');
      assert.ok(view, 'the seed build made the table\'s view');
      return view.savedqueryid;
    },
    // The first attempt loads the view into the workspace (as one that saved it has it) and stops on a transient answer, owing its
    // publish; the retry halts for good before its publish phase.
    body: async (s, o, n, viewId) => {
      if (n > 1) throw finalHalt();
      await o.provisionSdk.fetchArtifact('view', viewId);
      throw carrying(new Error(TRANSIENT), { owedPublishes: [['view', viewId, ['view Active Projects']]] });
    },
  });
  const publishes = out.today.sent.filter((l) => /^POST \/PublishXml/.test(l));
  assert.strictEqual(publishes.length, 1, `the owed view is published once: ${JSON.stringify(out.today.sent)}`);
  assert.ok(out.today.sent.indexOf(publishes[0]) < out.today.sent.findIndex((l) => /RetrieveUnpublishedMultiple/.test(l)), 'the publish comes before the saved-layer reads');
});

test('a table one of whose forms waits for an answer is not published by the halt, whichever attempt owes it, and is named', { timeout: 120000 }, async (t) => {
  for (const waiting of [true, false]) {
    const out = await bothRoutes(t, orgSpec({ entities: [entry.PROJECT] }), {
      seed: async (orgOf, folder) => { await seeded(orgOf, folder); return orgOf.find('savedqueries', (r) => r.name === 'Active Projects')[0].savedqueryid; },
      body: async (s, o, n, viewId) => {
        const view = ['view', viewId, ['view Active Projects']];
        if (n > 1) throw finalHalt(waiting ? { tablesWaiting: () => [{ type: 'form', table: TABLE }] } : {});
        await o.provisionSdk.fetchArtifact('view', viewId);
        o.publicationBarrier.noteTarget(TABLE, view);
        throw carrying(new Error(TRANSIENT), { owedPublishes: [view] });
      },
      said: waiting ? [`table ${TABLE} was not published: a form of ${TABLE} waits to be settled (see the stop), and a publish of the table, by hand too, would also put live what somebody else may have saved there.`] : [],
    });
    assert.strictEqual(out.today.sent.filter((l) => /^POST \/PublishXml/.test(l)).length, waiting ? 0 : 1, JSON.stringify(out.today.sent));
  }
});

test('a final halt sets the name column length it owed, to the table it recorded, once', { timeout: 120000 }, async (t) => {
  const out = await bothRoutes(t, orgSpec({ entities: [LONG] }), {
    seed: async (orgOf, folder) => {
      await seeded(orgOf, folder);
      const table = await read(orgOf, `EntityDefinitions(LogicalName='${TABLE}')?$select=MetadataId`);
      const column = await read(orgOf, `EntityDefinitions(LogicalName='${TABLE}')/Attributes(LogicalName='contoso_name')?$select=MetadataId`);
      const length = await read(orgOf, `EntityDefinitions(${table.MetadataId})/Attributes(${column.MetadataId})/Microsoft.Dynamics.CRM.StringAttributeMetadata?$select=MaxLength`);
      assert.notStrictEqual(length.MaxLength, 200, 'the column is not yet the length the spec asks');
      return { table: TABLE, column: 'contoso_name', asked: 200, tried: false, tableId: table.MetadataId, columnId: column.MetadataId };
    },
    body: async (s, o, n, debt) => { throw finalHalt({ owedLengths: [debt] }); },
  });
  const writes = out.today.sent.filter((l) => !/^GET /.test(l));
  assert.strictEqual(writes.length, 1, `one update: ${JSON.stringify(out.today.sent)}`);
  assert.match(writes[0], /^PUT \/EntityDefinitions\(.*\)\/Attributes\(/, 'the identity-bound update of the column');
  // The control for the tests below that see no settling lease: a halt that owes a length is settled in one.
  assert.deepStrictEqual(out.engine.leases.filter((kind) => kind !== 'attempt'), ['post'], 'the engine route settles in one post lease');
});

test('a final halt says what the spec\'s tables still hold saved and not published, with no publish owed', { timeout: 120000 }, async (t) => {
  const out = await bothRoutes(t, orgSpec({ entities: [entry.PROJECT] }), {
    seed: async (orgOf) => { orgOf.seedRow('savedqueries', { savedqueryid: '6e1d2b3c-0000-4000-8000-0000000000a1', name: 'Project Backlog', returnedtypecode: TABLE, querytype: 0 }); },
    body: async () => { throw finalHalt(); },
    said: ['the build stopped before its publish phase;', 'Project Backlog'],
  });
  assert.ok(out.today.sent.some((l) => /RetrieveUnpublishedMultiple/.test(l)), `the saved layer is read: ${JSON.stringify(out.today.sent)}`);
  assert.ok(out.today.sent.every((l) => /^GET /.test(l)), 'and nothing is written');
});

test('a final halt leaves a held table\'s owed publish held and says so, and a halt that stops service writes sends nothing', { timeout: 120000 }, async (t) => {
  const view = ['view', '6e1d2b3c-0000-4000-8000-0000000000b1', ['view Held Projects']];
  const held = await bothRoutes(t, orgSpec({ entities: [entry.PROJECT] }), {
    body: async (s, o) => {
      o.publicationBarrier.noteTarget(TABLE, view);
      o.publicationBarrier.block(TABLE, 'the project form');
      throw finalHalt({ owedPublishes: [view] });
    },
  });
  assert.ok(held.today.sent.every((l) => !/PublishXml/.test(l)), `nothing of the held table is published: ${JSON.stringify(held.today.sent)}`);
  const withheld = held.today.stderr.split('\n').filter((l) => l.includes('the project form'));
  assert.ok(withheld.length > 0, `today's route says what it withheld: ${held.today.stderr}`);
  for (const line of withheld) assert.ok(held.engine.stderr.includes(line), `the engine route says it too: ${line}`);

  const stopped = await bothRoutes(t, orgSpec({ entities: [LONG] }), {
    body: async (s, o, n) => {
      if (n === 1) throw carrying(new Error(TRANSIENT), { owedPublishes: [view] });
      throw finalHalt({ stopsServiceWrites: true, owedLengths: [{ table: TABLE, column: 'contoso_name', asked: 200, tried: false, tableId: '6e1d2b3c-0000-4000-8000-0000000000c1' }] });
    },
  });
  assert.deepStrictEqual(stopped.today.sent, [], 'a halt that stops service writes sends nothing after it');
});

test('engine deps that carry no settleHalt are refused where a test makes them, never left to end a halt on a TypeError', () => {
  const refused = /carry no settleHalt/;
  assert.throws(() => settlingDeps(() => ({ complete: async () => {} }))(), refused);
  const { settleHalt, ...without } = realEngineDeps.engineBuildDeps({ withAttempt: () => assert.fail('no lease') }, async () => {}, { opts: { checkCollisions: false } });
  assert.strictEqual(typeof settleHalt, 'function', 'the command\'s own engine deps carry it');
  assert.throws(() => settlingDeps(() => without)(), refused, 'the same deps without it are refused');
});

// The settlement asks for a lease on any untried length debt without reading the spec (engine-build-deps.js owes): it relies on a
// halt never carrying one for a table whose spec asks no length. The data-model phase records none (provisionDataModelSteps) and drops
// any it finds before a halt leaves the phase (payOwedLengths), so it takes both to fail for this to go red.
test('a final halt of a spec that asks no name column length records no length debt and asks the root for no lease to settle it', { timeout: 120000 }, async (t) => {
  const recorded = [];
  const out = await bothRoutes(t, orgSpec({ entities: [entry.PROJECT] }), {
    // No --publish: the saved-layer reads a build with a publish phase still owes would open the settlement's lease by themselves.
    argv: ['--non-interactive'],
    // The data-model phase itself creates the table, as an attempt does; the halt carries what it recorded, as sdk-build.js has a halt carry it.
    body: async (s, o) => {
      const owedLengths = new Map();
      await provisionDataModel({ sdk: o.provisionSdk, provision: o.provisionSdk, runner: makeRunner({ emit: () => {}, total: 99 }), spec: s, apply: true, preResolvedLanguageCode: 1033, provisionedLanguages: async () => [1033], sleep: async () => {}, warn: () => {}, owedLengths });
      recorded.push([...owedLengths.values()]);
      throw finalHalt({ owedLengths: [...owedLengths.values()] });
    },
  });
  assert.ok(out.today.sent.some((l) => /^POST \/EntityDefinitions$/.test(l)), `the body created the table: ${JSON.stringify(out.today.sent)}`);
  assert.deepStrictEqual(recorded, [[], []], 'no length debt on either route');
  assert.deepStrictEqual([out.today.settled, out.engine.settled], [[], []], 'nothing is sent after the body');
  assert.deepStrictEqual(out.engine.leases.filter((kind) => kind !== 'attempt'), [], 'attempt leases only (the collision read and the attempt), none to settle');
});

// The debt the halts below carry: a table an earlier attempt created whose name column length no attempt set.
const DEBT = { table: TABLE, column: 'contoso_name', asked: 200, tried: false, tableId: '6e1d2b3c-0000-4000-8000-0000000000c1' };
const OWED_VIEW = ['view', '6e1d2b3c-0000-4000-8000-0000000000d1', ['view Owed Projects']];
const STOPPED_SAYS = ['the build stopped before its publish phase and sends nothing more in this run; an earlier attempt of this run saved and did not publish view Owed Projects',
  `table ${TABLE}, which an earlier attempt of this run created, may not have its name column contoso_name at 200 characters`];

test('a halt that stops service writes sends nothing after the body and asks for no lease, says what the barrier withheld and keeps what it owed', { timeout: 120000 }, async (t) => {
  const held = ['view', '6e1d2b3c-0000-4000-8000-0000000000b2', ['view Held Projects']];
  const out = await bothRoutes(t, orgSpec({ entities: [LONG] }), {
    body: async (s, o, n) => {
      if (n === 1) throw carrying(new Error(TRANSIENT), { owedPublishes: [OWED_VIEW] });
      o.publicationBarrier.noteTarget(TABLE, held);
      o.publicationBarrier.block(TABLE, 'the project form');
      throw finalHalt({ stopsServiceWrites: true, owedLengths: [DEBT] });
    },
    said: STOPPED_SAYS,
  });
  assert.deepStrictEqual([out.today.settled, out.engine.settled], [[], []], 'nothing is sent after the body');
  assert.deepStrictEqual(out.engine.leases.filter((kind) => kind !== 'attempt'), [], 'attempt leases only, none to settle');
  for (const route of ['today', 'engine']) assert.ok(out[route].warnings.some((l) => l.includes('the project form')), `${route}: says what the barrier withheld\n${out[route].stderr}`);
});

test('engine deps with no publication barrier reach the same stopped branch: nothing is sent after the body, no lease is asked for, and what was owed is said', { timeout: 120000 }, async (t) => {
  const spec = orgSpec({ entities: [LONG] });
  const out = await run(t, 'engine', spec, {
    orgOf: makeOrg(), folder: appFolder(spec), deps: (made) => ({ ...made, publicationBarrier: undefined }),
    body: async (s, o, n) => {
      if (n === 1) throw carrying(new Error(TRANSIENT), { owedPublishes: [OWED_VIEW] });
      throw finalHalt({ owedLengths: [DEBT] });
    },
  });
  for (const line of STOPPED_SAYS) assert.ok(out.stderr.includes(line), `says: ${line}\n${out.stderr}`);
  assert.deepStrictEqual(out.settled, [], 'nothing is sent after the body');
  assert.deepStrictEqual(out.leases.filter((kind) => kind !== 'attempt'), [], 'attempt leases only, none to settle');
  assert.deepStrictEqual([out.exit, out.attempts, out.ending && out.ending.status], [1, 2, 'halt'], 'the run halts on its second attempt');
});

// Only the halt's own flag and a settled stop of a metadata create registered on the invocation (lost-table-read-back.js settledStop, read by
// write-outcome.js runStopped) stop the settlement: a flag some other error deeper down carries is not the halt's, so the length the halt owes
// is still set.
const lengthDebtOf = async (orgOf, folder) => {
  await seeded(orgOf, folder);
  return identityDebtOf(orgOf);
};
// The debt of a table that exists in `orgOf`: its name column, bound to the ids the organisation gave both.
async function identityDebtOf(orgOf, { table = TABLE, column = 'contoso_name', asked = 200 } = {}) {
  const tableRow = await read(orgOf, `EntityDefinitions(LogicalName='${table}')?$select=MetadataId`);
  const columnRow = await read(orgOf, `EntityDefinitions(LogicalName='${table}')/Attributes(LogicalName='${column}')?$select=MetadataId`);
  return { table, column, asked, tried: false, tableId: tableRow.MetadataId, columnId: columnRow.MetadataId };
}

test('a final halt whose cause carries a flag of its own still sets the name column length it owed', { timeout: 120000 }, async (t) => {
  const out = await bothRoutes(t, orgSpec({ entities: [LONG] }), {
    seed: lengthDebtOf,
    body: async (s, o, n, debt) => { throw finalHalt({ owedLengths: [debt], cause: carrying(new Error('a refusal of another write'), { stopsServiceWrites: true }) }); },
  });
  const writes = out.today.sent.filter((l) => !/^GET /.test(l));
  assert.strictEqual(writes.length, 1, `one update: ${JSON.stringify(out.today.sent)}`);
  assert.match(writes[0], /^PUT \/EntityDefinitions\(.*\)\/Attributes\(/);
});

test('a final halt over a settled stop of a metadata create that no cause of it reaches sends nothing after the body', { timeout: 120000 }, async (t) => {
  const { settledStop, invocationClaims } = require('../../../../../../plugins/model-apps/engine/features/tables/lost-table-read-back.js');
  const out = await bothRoutes(t, orgSpec({ entities: [LONG] }), {
    seed: lengthDebtOf,
    body: async (s, o, n, debt) => {
      const stop = settledStop(new Error('the answer to the create of a column was uncertain'), {}, invocationClaims(o.createdTables));
      throw finalHalt({ owedLengths: [debt], cause: new AggregateError([stop], 'the attempt failed') });
    },
  });
  assert.deepStrictEqual([out.today.settled, out.engine.settled], [[], []], 'nothing is sent after the body');
});

test('an attempt that ends on a retryable error over a settled stop of a metadata create is not run again, though retries are left', { timeout: 120000 }, async (t) => {
  const { settledStop, invocationClaims } = require('../../../../../../plugins/model-apps/engine/features/tables/lost-table-read-back.js');
  for (const route of ['today', 'engine']) {
    const spec = orgSpec({ entities: [LONG] });
    const out = await run(t, route, spec, { orgOf: makeOrg(), folder: appFolder(spec), body: async (s, o, n) => {
      if (n > 1) throw finalHalt();
      const stop = settledStop(new Error('the answer to the create of a column was uncertain'), {}, invocationClaims(o.createdTables));
      throw carrying(new Error(TRANSIENT), { cause: stop });
    } });
    assert.deepStrictEqual([out.attempts, out.retries, out.exit, out.settled], [1, 0, 1, []], route + ': ' + out.stderr.slice(-800));
  }
});

// The build already reads a halt's cause, in this order on each route, as it did before: to decide whether to run again (write-outcome.js
// causeChain), whether a publication was blocked (build-halts.js blockedPublicationOf) and what to say of shared captions
// (form-caption-sharing.js captionSharingNoteOf). The halt cleanup's own decision reads the invocation's state, never the halt, so those are
// the only reads of a cause behind a getter. A getter that throws ends the run at the first of them, before any cleanup, as before.
const readerOf = (stack) => (stack.split('\n')[2] || '').trim().split(' ')[1];
const BASE_READERS = ['causeChain', 'blockedPublicationOf', 'captionSharingNoteOf'];

test('a final halt whose cause is behind a getter still sets the name column length it owed, and the halt cleanup does not ask for the cause', { timeout: 120000 }, async (t) => {
  const stacks = [];
  const out = await bothRoutes(t, orgSpec({ entities: [LONG] }), {
    seed: lengthDebtOf,
    body: async (s, o, n, debt) => {
      const halt = finalHalt({ owedLengths: [debt] });
      Object.defineProperty(halt, 'cause', { get() { stacks.push(new Error().stack); return undefined; } });
      throw halt;
    },
  });
  for (const route of ['today', 'engine']) {
    const writes = out[route].settled.filter((l) => !/^GET /.test(l));
    assert.strictEqual(writes.length, 1, route + ': one update: ' + JSON.stringify(out[route].settled));
    assert.match(writes[0], /^PUT \/EntityDefinitions\(.*\)\/Attributes\(/);
  }
  assert.deepStrictEqual(stacks.map(readerOf), [...BASE_READERS, ...BASE_READERS], 'the cause is read by what read it before, in the same order');
});

test('a final halt whose cause getter throws ends as it did before, on both routes: the halt cleanup adds no read of it', { timeout: 120000 }, async (t) => {
  const stacks = [];
  const out = {};
  for (const route of ['today', 'engine']) {
    const orgOf = makeOrg();
    const folder = appFolder(orgSpec({ entities: [LONG] }));
    const debt = await lengthDebtOf(orgOf, folder);
    out[route] = await run(t, route, orgSpec({ entities: [LONG] }), { orgOf, folder, body: async () => {
      const halt = finalHalt({ owedLengths: [debt] });
      Object.defineProperty(halt, 'cause', { get() { stacks.push(new Error().stack); throw new Error('the cause cannot be read'); } });
      throw halt;
    } });
  }
  for (const route of ['today', 'engine']) {
    assert.deepStrictEqual(out[route].ending, { status: 'halt', phase: 'end', message: 'the cause cannot be read' }, route + ': the journal closes as before');
    assert.deepStrictEqual(out[route].settled, [], route + ': nothing is sent after the body');
  }
  assert.deepStrictEqual(stacks.map(readerOf), ['causeChain', 'causeChain'], 'the first reader that read it before, and nothing else');
});

// ---- The build's stop on an app component pin it could not confirm, through the real writer ------------------------------------------------
// The kitchen-sink app built cold and changed in Maker (helpers/app-component-recovery-build.js), so the next build's app pin is a real change
// set; every one loses its connection, so the writer's own pin halt (engine/build/writer/run-publish-app.js pinUnconfirmedHalt) ends the
// attempt. The world is made inside a subtest: its engine route doubles are undone when that ends, before this test's own route is made.
async function pinWorld(t) {
  let world;
  await t.test('the kitchen-sink app, built and then changed in Maker', async (s) => {
    world = await pinHoldWorld(s, { root: 'main' });
    assert.strictEqual(await world.cold(), 0, 'the cold build');
    await world.damage();
  });
  return world;
}

const PIN_ARGV = [...entry.RESUME_ARGV, ...KITCHEN_SINK_GRANT_KEYS.flatMap((key) => ['--authorize', key])];
const PRIOR = Object.freeze({ phase: 'forms', code: 'form-reconcile-partial', message: 'a form this attempt reconciled earlier was left partly applied' });
const DISPOSAL = new Error('the page backend could not be disposed of');
const STATES = Object.freeze({ rows: [], publication: [{ entity: 'contoso_task', outcome: 'not confirmed', reason: 'a command-state fact put on the attempt by this test' }] });

// The run of the changed kitchen-sink app with every pin lost. `before(n)` runs an attempt's body before the real attempt (a throw ends the
// attempt there). TEST-ONLY INJECTION, made at the first pin of the attempt that sends one, through the attempt's own members: `inject(run)`
// (by default: an earlier incomplete entry by markIncomplete, an untried name column length of the tag table with the ids the organisation
// gave it, a command-state observer that puts STATES on the halt, and every later page backend disposal failing with DISPOSAL).
async function pinHaltRun(t, { before = async () => {}, inject = null } = {}) {
  const world = await pinWorld(t);
  const tagDebt = await identityDebtOf(world.org, { table: 'contoso_tag', column: 'contoso_label', asked: 150 });
  let current = null;
  let injected = null;
  let failDisposal = false;
  onWriterRun((r) => { current = r; }, t);
  const realMake = genpageSdk.makeGenpageSdk;
  t.mock.method(genpageSdk, 'makeGenpageSdk', function (...args) {
    const backend = Reflect.apply(realMake, this, args);
    const dispose = backend.dispose;
    t.mock.method(backend, 'dispose', function (...a) { return Promise.resolve(dispose.apply(this, a)).then((left) => { if (failDisposal) throw DISPOSAL; return left; }); });
    return backend;
  });
  const injectDefault = (r) => {
    r.markIncomplete({ ...PRIOR });
    r.owed.lengths.set('contoso_tag', { ...tagDebt });
    const real = r.owed.commandStateObserver;
    r.owed.commandStateObserver = Object.freeze({
      declaredTables: () => real ? real.declaredTables() : [],
      attachFailure(err) {
        if (real) real.attachFailure(err);
        Object.defineProperty(err, 'commandStates', { value: STATES, enumerable: false, configurable: true, writable: true });
      },
    });
    failDisposal = true;
  };
  const fault = (req, text) => {
    if (!isPin(req.method, new URL(req.url, 'https://x').pathname, text || '')) return null;
    if (!injected) { injected = current; (inject || injectDefault)(current); }
    return { reset: true };
  };
  let preRewrap;
  const out = await run(t, 'engine', world.spec, {
    orgOf: world.org, folder: world.folder, argv: PIN_ARGV, real: true, fault,
    body: async (s, o, n, through) => {
      await before(n, world);
      try { return await through(); } catch (err) { preRewrap = err; throw err; }
    },
  });
  return { ...out, world, preRewrap, attemptRun: injected, tagDebt };
}

const NAMED_FACTS = 'the pin halt retains earlier incomplete work, debts and cleanup evidence';
const NAMED_SECOND = 'a second-attempt pin halt is nontransient and obtains no settlement lease';
const hidden = (halt, key) => { const d = Object.getOwnPropertyDescriptor(halt, key); return d ? (d.enumerable ? 'enumerable' : 'hidden') : 'absent'; };
// What the halt the run ends on carries, beside what the run sent after its last attempt: the attempt's incomplete work in its own order
// (the earlier entry, then the pin), the stop marker, the length still owed (bound to the ids the organisation gave the table and column)
// and what the cleanup left (the disposal that failed, the command states).
function carriedFacts(halt, out) {
  return {
    incomplete: [hidden(halt, 'incomplete'), halt.incomplete],
    stopsServiceWrites: [hidden(halt, 'stopsServiceWrites'), halt.stopsServiceWrites],
    owedLengths: [hidden(halt, 'owedLengths'), (halt.owedLengths || []).map((d) => `${d.table}.${d.column} ${d.asked} tried=${d.tried} ${d.tableId} ${d.columnId}`)],
    disposeFailure: [hidden(halt, 'disposeFailure'), halt.disposeFailure === DISPOSAL],
    commandStates: [hidden(halt, 'commandStates'), halt.commandStates === STATES],
    settled: out.settled,
  };
}
const expectedFacts = (out) => ({
  incomplete: ['hidden', [{ ...PRIOR }, { phase: 'app-shell', code: 'APP_PIN_UNCONFIRMED', message: out.attemptRun.pinHaltSignal.message }]],
  stopsServiceWrites: ['hidden', true],
  owedLengths: ['hidden', [`contoso_tag.contoso_label 150 tried=false ${out.tagDebt.tableId} ${out.tagDebt.columnId}`]],
  disposeFailure: ['hidden', true],
  commandStates: ['hidden', true],
  settled: [],
});
const PIN_WORDS = "App Kitchen Sink: the build could not confirm all intended app components. App publication and the remaining steps were withheld. Diagnosis: the repair push's pin answer was lost too. Earlier changes may remain. Keep this workspace and rerun the full build after checking the app and connection.";
const REMEDY = 'table contoso_tag, which this build created, may not have its name column contoso_label at 150 characters: the environment may have given it another length, and this run did not check (it sends nothing more); a later build leaves the column of a table it finds as it is, so check contoso_label in Maker and set it to 150 characters if it differs';

test('the writer\'s own pin halt on a first attempt carries the attempt\'s incomplete work, debts and cleanup, and nothing is sent after it', { timeout: 240000 }, async (t) => {
  const out = await pinHaltRun(t);
  const halt = out.thrown;
  const signal = out.attemptRun && out.attemptRun.pinHaltSignal;
  assert.ok(signal, `the writer's pin halt ended the attempt: ${out.stderr.slice(-1500)}`);
  assert.deepStrictEqual(carriedFacts(halt, out), expectedFacts(out), NAMED_FACTS);
  // On a first attempt the halt the attempt threw is the one the run ends on: the step runner's wrapper of the writer's own error.
  assert.deepStrictEqual({ same: halt === out.preRewrap, cause: halt.cause === signal, phase: halt.phase, code: halt.code, message: halt.message, recoverable: halt.recoverable, retry: halt.retry, transient: halt.transient },
    { same: true, cause: true, phase: 'app-shell', code: 'APP_PIN_UNCONFIRMED', message: PIN_WORDS, recoverable: true, retry: 'never', transient: false }, `${NAMED_FACTS}: its cause, words and policy`);
  assert.deepStrictEqual([out.attempts, out.retries, out.exit, out.leases.filter((kind) => kind !== 'attempt')], [1, 0, 1, []], 'one attempt, no lease to settle');
  // The steps that owe them run concurrently, so the order of the tables named is not fixed.
  assert.ok(out.warnings.some((l) => l.includes('this build saved and did not publish') && l.includes('view Open Projects') && l.includes('view Open Tasks')), `the owed publishes are said of this build\n${out.stderr}`);
  assert.ok(out.warnings.includes(`\u26a0 ${REMEDY}`), `the manual column length remedy\n${out.stderr}`);
});

test('a pin halt on the second attempt, after an unrelated transient one, is not retried, keeps its facts and settles nothing', { timeout: 240000 }, async (t) => {
  let carried;
  const out = await pinHaltRun(t, {
    before: async (n, world) => {
      if (n > 1) return;
      // Attempt 1 ends on a transient failure owing a view the organisation holds and the name column length of a table it holds.
      const view = world.org.find('savedqueries', (q) => q.returnedtypecode === 'contoso_tag')[0];
      assert.ok(view, 'a view of the tag table');
      carried = { view: ['view', view.savedqueryid, [`view ${view.name}`]], debt: await identityDebtOf(world.org) };
      throw carrying(new Error(TRANSIENT), { owedPublishes: [carried.view], owedLengths: [carried.debt] });
    },
  });
  const halt = out.thrown;
  const signal = out.attemptRun && out.attemptRun.pinHaltSignal;
  assert.ok(signal, `the writer's pin halt ended the second attempt: ${out.stderr.slice(-1500)}`);
  assert.strictEqual(halt.transient, false, `${NAMED_SECOND}: strictly nontransient`);
  assert.deepStrictEqual({
    cause: halt.cause === out.preRewrap, writer: out.preRewrap.cause === signal, phase: halt.phase, code: halt.code, message: halt.message, recoverable: halt.recoverable, retry: halt.retry,
    attempts: out.attempts, retries: out.retries, waits: (out.stderr.match(/\u27f3/g) || []).length, leases: out.leases.filter((kind) => kind !== 'attempt'), settled: out.settled,
  }, {
    cause: true, writer: true, phase: 'app-shell', code: 'APP_PIN_UNCONFIRMED', recoverable: true, retry: 'never',
    message: `${PIN_WORDS} That is attempt 2 of this run: an earlier attempt ended on a transient failure and was retried, and what it had already sent stays as it is; nothing more is sent in this run.`,
    attempts: 2, retries: 1, waits: 1, leases: [], settled: [],
  }, NAMED_SECOND);
  // The halt the attempt threw is finished as on a first attempt; the run's own halt, said again, carries its facts.
  assert.deepStrictEqual([out.preRewrap.retry, out.preRewrap.transient, out.preRewrap.recoverable], ['never', false, true], 'the attempt\'s own halt');
  assert.deepStrictEqual(carriedFacts(halt, out), expectedFacts(out), NAMED_FACTS);
  // What attempt 1 owed is in this run's ledger and its words: its view among what this build saved and did not publish, and the length,
  // handed to attempt 2, left as the spec now asks (it asks the column for no length).
  const owedSaid = out.warnings.find((l) => l.includes('the build stopped before its publish phase'));
  assert.ok(owedSaid && owedSaid.includes('this build saved and did not publish') && owedSaid.includes(carried.view[2][0]) && owedSaid.includes('view Open Projects'), `attempt 1's view is said of this build\n${out.stderr}`);
  assert.ok(out.warnings.some((l) => l.includes('did not set the length of the primary name column contoso_project.contoso_name to 200')), `attempt 1's length is accounted for\n${out.stderr}`);
  assert.ok(out.warnings.includes(`\u26a0 ${REMEDY}`), `the manual column length remedy\n${out.stderr}`);
  assert.ok(!out.warnings.some((l) => l.includes('an earlier attempt of this run')), 'nothing is said of an earlier attempt alone');
});

// A halt with the pin's code that is not the writer's finished pin halt (no stop marker) is said again as every other halt from a second
// attempt is: what it owes is an earlier attempt's, and nothing it carries beyond its findings rides on the halt said again.
test('a second-attempt halt with the pin code but no stop marker keeps the earlier-attempt words and carries nothing more', () => {
  const { stoppedAfterEarlierAttempts } = require('../../../../../../plugins/model-apps/engine/build/build-halts.js');
  const err = new realSdkBuild.BuildHalt('a halt that shares the code', { phase: 'app-shell', code: 'APP_PIN_UNCONFIRMED', recoverable: true, retry: 'never' });
  Object.defineProperty(err, 'incomplete', { value: [{ ...PRIOR }], enumerable: false, configurable: true });
  const said = [];
  const halt = stoppedAfterEarlierAttempts(err, 2, [OWED_VIEW], [DEBT], (m) => said.push(m));
  assert.deepStrictEqual({
    earlier: said.filter((m) => m.includes('an earlier attempt of this run')).length, thisBuild: said.filter((m) => m.includes('this build')).length,
    incomplete: hidden(halt, 'incomplete'), cause: halt.cause === err,
  }, { earlier: 2, thisBuild: 0, incomplete: 'absent', cause: true }, 'a halt with the pin code and no stop marker is said of an earlier attempt and carries nothing more');
});