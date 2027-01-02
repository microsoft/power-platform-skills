// @test area=build layer=root kind=behaviour
'use strict';
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runProvisionSolution, findPublisher, odataEscape } = require('../../../../../../plugins/model-apps/scripts/provision-solution.js');

// Mock SDK for tests
function mockSdk({ publishers = [], solution = [], createSolutionResult = null, createSolutionError = null }) {
  const calls = [];
  return {
    queryRecords: async (entityLogicalName, options) => {
      calls.push({ method: 'queryRecords', entity: entityLogicalName, options });
      if (entityLogicalName === 'publisher') {
        return publishers.filter((p) => {
          if (!options.filter) return true;
          // Simple filter matcher for test purposes
          if (options.filter.includes(`uniquename eq '`)) {
            const match = options.filter.match(/uniquename eq '([^']*)'/);
            return match && p.uniquename === match[1];
          }
          if (options.filter.includes('publisherid eq ')) {
            // GUID literals are unquoted in Dataverse OData; tolerate an optional quote for the test.
            const match = options.filter.match(/publisherid eq '?([^'\s]+)'?/);
            return match && p.publisherid === match[1];
          }
          if (options.filter.includes('isreadonly eq false')) {
            return p.isreadonly === false;
          }
          return false;
        });
      }
      // The default-publisher path queries the `Default` solution for its publisher.
      if (entityLogicalName === 'solution') {
        return solution;
      }
      return [];
    },
    createSolution: async (opts) => {
      calls.push({ method: 'createSolution', opts });
      if (createSolutionError) throw new Error(createSolutionError);
      return createSolutionResult || { id: 'solution-id-123', uniqueName: opts.uniqueName };
    },
    calls,
  };
}

test('odataEscape handles single quotes', () => {
  assert.equal(odataEscape("O'Brien"), "O''Brien");
  assert.equal(odataEscape("Test"), "Test");
  assert.equal(odataEscape("It's"), "It''s");
});

test('findPublisher: explicit publisher found', async () => {
  const sdk = mockSdk({
    publishers: [
      { publisherid: 'pub-1', uniquename: 'contoso', customizationprefix: 'cto' },
      { publisherid: 'pub-2', uniquename: 'fabrikam', customizationprefix: 'fab' },
    ],
  });

  const result = await findPublisher(sdk, 'contoso');
  assert.equal(result.publisherid, 'pub-1');
  assert.equal(result.uniquename, 'contoso');
  assert.equal(result.customizationprefix, 'cto');

  // Verify queryRecords was called with correct filter
  const call = sdk.calls.find((c) => c.method === 'queryRecords' && c.entity === 'publisher');
  assert.ok(call);
  assert.ok(call.options.filter.includes("uniquename eq 'contoso'"));
});

test('findPublisher: explicit publisher not found', async () => {
  const sdk = mockSdk({
    publishers: [{ publisherid: 'pub-1', uniquename: 'contoso', customizationprefix: 'cto' }],
  });

  const result = await findPublisher(sdk, 'nonexistent');
  assert.equal(result, null);
});

test('findPublisher: default publisher via Default solution', async () => {
  const sdk = mockSdk({
    solution: [{ _publisherid_value: '00000000-0000-4000-8000-000000000100' }],
    publishers: [
      { publisherid: '00000000-0000-4000-8000-000000000100', uniquename: 'defaultpub', customizationprefix: 'new' },
      { publisherid: 'other-pub', uniquename: 'otherpub', customizationprefix: 'oth' },
    ],
  });

  const result = await findPublisher(sdk, null);
  assert.equal(result.publisherid, '00000000-0000-4000-8000-000000000100');
  assert.equal(result.uniquename, 'defaultpub');
  assert.equal(result.customizationprefix, 'new');

  // Verify the Default solution was queried for its publisher
  const solCall = sdk.calls.find((c) => c.entity === 'solution');
  assert.ok(solCall);
  assert.deepEqual(solCall.options.select, ['_publisherid_value']);
  assert.match(solCall.options.filter, /uniquename eq 'Default'/);
});

test('findPublisher: fallback to non-readonly publisher', async () => {
  const sdk = mockSdk({
    solution: [],
    publishers: [
      { publisherid: 'fallback-pub', uniquename: 'fallbackpub', customizationprefix: 'fbk', isreadonly: false },
    ],
  });

  const result = await findPublisher(sdk, null);
  assert.equal(result.publisherid, 'fallback-pub');
  assert.equal(result.customizationprefix, 'fbk');
});

test('runProvisionSolution: explicit publisher found', async () => {
  const sdk = mockSdk({
    publishers: [{ publisherid: 'pub-1', uniquename: 'contoso', customizationprefix: 'cto' }],
    createSolutionResult: { id: 'sol-123', uniqueName: 'MySolution' },
  });

  const result = await runProvisionSolution(
    {
      envUrl: 'https://test.crm.dynamics.com',
      uniqueName: 'MySolution',
      friendlyName: 'My Solution',
      description: 'Test solution',
      version: '1.0.0.0',
      publisherUniqueName: 'contoso',
    },
    { sdk }
  );

  assert.equal(result.ok, true);
  assert.equal(result.solutionId, 'sol-123');
  assert.equal(result.uniqueName, 'MySolution');
  assert.equal(result.friendlyName, 'My Solution');
  assert.equal(result.publisherUniqueName, 'contoso');
  assert.equal(result.publisherPrefix, 'cto');

  // Verify createSolution was called with correct args
  const createCall = sdk.calls.find((c) => c.method === 'createSolution');
  assert.ok(createCall);
  assert.equal(createCall.opts.uniqueName, 'MySolution');
  assert.equal(createCall.opts.friendlyName, 'My Solution');
  assert.equal(createCall.opts.description, 'Test solution');
  assert.equal(createCall.opts.version, '1.0.0.0');
  assert.equal(createCall.opts.publisherId, 'pub-1');
});

test('runProvisionSolution: default publisher', async () => {
  const sdk = mockSdk({
    solution: [{ _publisherid_value: '00000000-0000-4000-8000-000000000101' }],
    publishers: [{ publisherid: '00000000-0000-4000-8000-000000000101', uniquename: 'defaultpub', customizationprefix: 'new' }],
    createSolutionResult: { id: 'sol-456', uniqueName: 'AnotherSolution' },
  });

  const result = await runProvisionSolution(
    {
      envUrl: 'https://test.crm.dynamics.com',
      uniqueName: 'AnotherSolution',
      friendlyName: 'Another Solution',
    },
    { sdk }
  );

  assert.equal(result.ok, true);
  assert.equal(result.publisherUniqueName, 'defaultpub');
  assert.equal(result.publisherPrefix, 'new');

  // Verify default description was applied
  const createCall = sdk.calls.find((c) => c.method === 'createSolution');
  assert.ok(createCall.opts.description.includes('Another Solution'));
  assert.equal(createCall.opts.version, '1.0.0.0'); // default version
});

// A caller that passes null for an optional field (as for an absent one) got the defaults from the released script, which read them
// with `||`: the default publisher, the generated description and version 1.0.0.0. The engine's input refuses null, so the entry
// passes null as absent.
test('runProvisionSolution: null optional fields take the defaults, as an absent one does', async () => {
  const sdk = mockSdk({
    solution: [{ _publisherid_value: '00000000-0000-4000-8000-000000000101' }],
    publishers: [{ publisherid: '00000000-0000-4000-8000-000000000101', uniquename: 'defaultpub', customizationprefix: 'new' }],
  });
  const result = await runProvisionSolution(
    { envUrl: 'https://test.crm.dynamics.com', uniqueName: 'NullOptions', friendlyName: 'Null Options', description: null, version: null, publisherUniqueName: null },
    { sdk },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.publisherUniqueName, 'defaultpub');
  const createCall = sdk.calls.find((c) => c.method === 'createSolution');
  assert.equal(createCall.opts.description, 'Null Options (created by Power Platform model-apps)');
  assert.equal(createCall.opts.version, '1.0.0.0');
});
test('runProvisionSolution: explicit publisher not found', async () => {
  const sdk = mockSdk({
    publishers: [],
  });

  const result = await runProvisionSolution(
    {
      envUrl: 'https://test.crm.dynamics.com',
      uniqueName: 'MySolution',
      friendlyName: 'My Solution',
      publisherUniqueName: 'nonexistent',
    },
    { sdk }
  );

  assert.equal(result.ok, false);
  assert.ok(result.error.includes("No publisher 'nonexistent' found"));

  // createSolution should NOT have been called
  const createCall = sdk.calls.find((c) => c.method === 'createSolution');
  assert.equal(createCall, undefined);
});

test('runProvisionSolution: invalid uniqueName (starts with digit)', async () => {
  const sdk = mockSdk({});

  const result = await runProvisionSolution(
    {
      envUrl: 'https://test.crm.dynamics.com',
      uniqueName: '1BadName',
      friendlyName: 'Bad Name',
    },
    { sdk }
  );

  assert.equal(result.ok, false);
  assert.ok(result.error.includes('must start with a letter'));

  // No SDK calls should have been made
  assert.equal(sdk.calls.length, 0);
});

// The name is judged before the SDK is touched, as it always was: an SDK missing its methods is only found out when a call
// needs one, so a bad name still answers with the name's error and a partial SDK still reads the publisher before it fails.
test('runProvisionSolution: the name is judged before the SDK, and a partial SDK fails only at the call it lacks', async () => {
  const bad = await runProvisionSolution({ envUrl: 'https://test.crm.dynamics.com', uniqueName: '1Bad', friendlyName: 'F' }, { sdk: {} });
  assert.deepEqual(bad, { ok: false, error: 'uniqueName "1Bad" must start with a letter and contain only letters, digits, and underscores (no spaces or hyphens)' });
  const reads = [];
  const partial = {
    queryRecords: async (table, options) => {
      reads.push(table);
      return table === 'publisher' ? [{ publisherid: 'p1', uniquename: 'contoso', customizationprefix: 'con' }] : [];
    },
  };
  const result = await runProvisionSolution({ envUrl: 'https://test.crm.dynamics.com', uniqueName: 'Good', friendlyName: 'Good', publisherUniqueName: 'contoso' }, { sdk: partial });
  assert.deepEqual(reads, ['publisher']);
  assert.equal(result.ok, false);
  assert.match(result.error, /createSolution is not a function/);
});

test('runProvisionSolution: invalid uniqueName (contains hyphen)', async () => {
  const sdk = mockSdk({});

  const result = await runProvisionSolution(
    {
      envUrl: 'https://test.crm.dynamics.com',
      uniqueName: 'Bad-Name',
      friendlyName: 'Bad Name',
    },
    { sdk }
  );

  assert.equal(result.ok, false);
  assert.ok(result.error.includes('must start with a letter'));
  assert.equal(sdk.calls.length, 0);
});

test('runProvisionSolution: createSolution throws error', async () => {
  const sdk = mockSdk({
    publishers: [{ publisherid: 'pub-1', uniquename: 'contoso', customizationprefix: 'cto' }],
    createSolutionError: 'Solution already exists',
  });

  const result = await runProvisionSolution(
    {
      envUrl: 'https://test.crm.dynamics.com',
      uniqueName: 'MySolution',
      friendlyName: 'My Solution',
      publisherUniqueName: 'contoso',
    },
    { sdk }
  );

  assert.equal(result.ok, false);
  assert.ok(result.error.includes('Solution already exists'));
});

test('runProvisionSolution: valid uniqueName with underscores', async () => {
  const sdk = mockSdk({
    publishers: [{ publisherid: 'pub-1', uniquename: 'contoso', customizationprefix: 'cto' }],
    createSolutionResult: { id: 'sol-789', uniqueName: 'Good_Name_123' },
  });

  const result = await runProvisionSolution(
    {
      envUrl: 'https://test.crm.dynamics.com',
      uniqueName: 'Good_Name_123',
      friendlyName: 'Good Name',
      publisherUniqueName: 'contoso',
    },
    { sdk }
  );

  assert.equal(result.ok, true);
  assert.equal(result.uniqueName, 'Good_Name_123');
});

// --- CLI main(): temp-workspace lifecycle -----------------------------------
//
// main() creates a throwaway SDK workspace with mkdtempSync. The SDK is only needed for its
// Dataverse client here — the workspace persists nothing — so it MUST be removed on every exit
// path. A leak is invisible per-run and only shows up as an ever-growing temp directory, which is
// exactly the kind of bug a test has to pin because nobody notices it manually.

const path = require('node:path');
const { loadCli } = require('../helpers/cli-harness.js');

const scriptPath = path.join(PLUGIN_ROOT, 'scripts', 'provision-solution.js');
const ENVU = 'https://contoso.crm.dynamics.com';

function solutionHarness({ argv, sdkFactoryThrows = null, initThrows = null, rmThrows = null, createSolution } = {}) {
  const fsCalls = [];
  const real = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
  const emitted = [];
  const fsStub = {
    mkdtempSync: (p) => { fsCalls.push({ op: 'mkdtemp', p }); return p + 'XXXX'; },
    rmSync: (p, o) => {
      fsCalls.push({ op: 'rm', p, o });
      if (rmThrows) throw new Error(rmThrows);
    },
  };
  const cli = loadCli(scriptPath, {
    argv: argv || [ENVU, 'my_solution', 'My Solution'],
    requires: {
      fs: fsStub,
      // The throwaway workspace is made by the plugin's one maker of them (host/temp-workspace.js), which works on the real file system: the harness stands
      // in for it with the very call the script made before it existed, so what this test pins — that it is made, and removed on every exit path — is as it was.
      // Its removal (sdkWorkspace) is the real one, removing through this stub.
      './host/temp-workspace.js': {
        makeTempWorkspace: (prefix) => fsStub.mkdtempSync(path.join(require('node:os').tmpdir(), prefix)),
        sdkWorkspace: (dirs) => require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js').sdkWorkspace(dirs, { rmSync: fsStub.rmSync }),
      },
      './host/dataverse-auth': {
        parseArgs: real.parseArgs,
        validateFlags: real.validateFlags,
        emitResult: (ok, payload) => { emitted.push({ ok, payload }); },
      },
      './host/sdk-http-client': { createAzHttpClient: () => ({}) },
      './host/maker-sdk.js': {
        // The CLI builds its store explicitly via the /node adapter, so the mocked bundle must
        // expose it. The marker carries the root so assertions can still check WHERE the throwaway
        // workspace was placed.
        createNodeWorkspaceStorage: (root) => ({ __mockWorkspaceRoot: root }),
        createMakerSdk: () => {
          if (sdkFactoryThrows) throw new Error(sdkFactoryThrows);
          return {
            initWorkspace: () => { if (initThrows) throw new Error(initThrows); },
            queryRecords: async (entity) => (entity === 'publisher'
              ? [{ publisherid: 'pub-1', uniquename: 'contoso', customizationprefix: 'new' }]
              : []),
            createSolution: createSolution || (async () => ({ id: 'sol-1' })),
          };
        },
      },
    },
  });
  return { cli, fsCalls, emitted };
}

test('main removes the throwaway workspace after a successful provision', async () => {
  const h = solutionHarness({});
  await h.cli.main();
  const made = h.fsCalls.find((c) => c.op === 'mkdtemp');
  const removed = h.fsCalls.find((c) => c.op === 'rm');
  assert.ok(made, 'a temp workspace is created');
  assert.ok(removed, 'and removed');
  assert.equal(removed.p, made.p + 'XXXX', 'the SAME directory mkdtempSync returned is removed');
  assert.deepEqual(removed.o, { recursive: true, force: true });
  assert.equal(h.emitted[0].ok, true);
});

test('main removes the workspace even when SDK CONSTRUCTION throws', async () => {
  // The documented hazard: a failing constructor happens after mkdtempSync, so construction must
  // sit inside the try or the directory leaks.
  const h = solutionHarness({ sdkFactoryThrows: 'bundle missing' });
  await h.cli.main();
  assert.ok(h.fsCalls.some((c) => c.op === 'rm'), 'workspace removed despite the constructor throwing');
  assert.equal(h.emitted[0].ok, false);
  assert.match(String(h.emitted[0].payload.message), /bundle missing/);
});

test('main removes the workspace even when initWorkspace throws', async () => {
  const h = solutionHarness({ initThrows: 'workspace init failed' });
  await h.cli.main();
  assert.ok(h.fsCalls.some((c) => c.op === 'rm'));
  assert.equal(h.emitted[0].ok, false);
  assert.match(String(h.emitted[0].payload.message), /workspace init failed/);
});

test('a cleanup failure does not mask the real provisioning error', async () => {
  // Windows can hold a transient handle on the temp dir; losing the Dataverse error behind an
  // EBUSY would leave the operator with nothing actionable.
  const h = solutionHarness({ sdkFactoryThrows: 'real failure', rmThrows: 'EBUSY' });
  await h.cli.main();
  assert.equal(h.emitted[0].ok, false);
  assert.match(String(h.emitted[0].payload.message), /real failure/);
  assert.doesNotMatch(String(h.emitted[0].payload.message), /EBUSY/);
});

test('a cleanup failure does not turn a SUCCESSFUL provision into a failure', async () => {
  const h = solutionHarness({ rmThrows: 'EBUSY' });
  await h.cli.main();
  assert.equal(h.emitted[0].ok, true, 'the solution was created; a temp-dir handle must not undo that');
  assert.equal(h.emitted[0].payload.solutionId, 'sol-1');
});

test('optional flags are forwarded to the solution record', async () => {
  let seen = null;
  const h = solutionHarness({
    argv: [ENVU, 'my_solution', 'My Solution', '--description', 'D', '--version', '2.0.0.0', '--publisher', 'contoso'],
    createSolution: async (args) => { seen = args; return { id: 'sol-2' }; },
  });
  await h.cli.main();
  assert.equal(seen.description, 'D');
  assert.equal(seen.version, '2.0.0.0');
  assert.equal(seen.publisherId, 'pub-1');
});

test('an omitted --version defaults to 1.0.0.0 and description is generated', async () => {
  let seen = null;
  const h = solutionHarness({ createSolution: async (args) => { seen = args; return { id: 'sol-3' }; } });
  await h.cli.main();
  assert.equal(seen.version, '1.0.0.0');
  assert.match(seen.description, /My Solution/);
});

// The /genpage skill's packaging step runs this script for a solution that may already exist. The script does not look for the solution first: the create is sent, and
// the service's refusal of a unique name that is taken (an HTTP 400 whose message says the name "is already being used") is the answer. So the skill's step has to say
// that this answer means "it exists, go on" — and must not tell the agent to create the solution "only if it doesn't already exist", which names a check that the
// script does not make and the skill gave no command for.
test('a solution that already exists: the script does not read it first, the create\'s refusal is the answer — and the genpage skill says to go on from it', async () => {
  const refusal = "HTTP 400: The solution unique name 'ContosoPack' is already being used and cannot be used again.";
  const sdk = mockSdk({
    publishers: [{ publisherid: 'pub-1', uniquename: 'contoso', customizationprefix: 'cto' }],
    createSolutionError: refusal,
  });
  const result = await runProvisionSolution({ envUrl: 'https://contoso.crm.dynamics.com', uniqueName: 'ContosoPack', friendlyName: 'Contoso Pack', publisherUniqueName: 'contoso' }, { sdk });
  assert.deepEqual(result, { ok: false, error: refusal });
  assert.deepEqual(sdk.calls.map((c) => (c.method === 'queryRecords' ? `query ${c.entity}` : c.method)), ['query publisher', 'createSolution'], 'only the publisher is read: the solution is not looked for');

  const skill = require('node:fs').readFileSync(path.join(PLUGIN_ROOT, 'skills', 'genpage', 'SKILL.md'), 'utf8');
  const start = skill.indexOf('### Phase 6.7: Solution Packaging');
  assert.ok(start > 0, 'the packaging phase is there');
  const phase = skill.slice(start, skill.indexOf('\n### ', start + 1)).replace(/\s+/g, ' ');
  assert.match(phase, /1\. Ensure the solution exists\. The solution the pages joined in Phase 6 exists: skip this step for it\. For any other, create it: `node "\$\{PLUGIN_ROOT\}\/scripts\/provision-solution\.js"/);
  assert.match(phase, /The script does not look for the solution first: when it already exists, the create exits 1 with an HTTP 400 that says the name `is already being used`\. Nothing was changed — go on to step 2\. Any other failure is a stop\./);
  assert.doesNotMatch(phase, /only if it doesn't already exist/, 'no check is named that the script does not make');
});
