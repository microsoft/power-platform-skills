'use strict'; // @test area=genpage layer=entry kind=behaviour
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const scriptPath = path.join(PLUGIN_ROOT, 'scripts', 'add-page-to-solution.js');
const scriptSrc = fs.readFileSync(scriptPath, 'utf8');
// The rules are the solution.addPage operation's; the script is its command line.
const operationSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', 'operations', 'solution-add-page.js'), 'utf8');
// How a page joins a solution — the read of its component type and its add — is engine/features/pages/solution.js, shared by every path that adds a page.
const pageSolutionSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', 'features', 'pages', 'solution.js'), 'utf8');
// The table a page is a row of is data the operation's descriptor reads too, so it is defined in the data-only contract module.
const operationInputsSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', 'contract', 'operation-inputs.js'), 'utf8');

test('adds appmodule (80) with required components', () => {
  assert.match(operationSrc, /APPMODULE_COMPONENT_TYPE\s*=\s*80/);
  assert.match(operationSrc, /addComponent\([^)]*APPMODULE_COMPONENT_TYPE,\s*true\)/);
});

test('discovers connection-reference component type from environment metadata', () => {
  assert.match(operationSrc, /connectionreferences\?\$filter=connectionreferencelogicalname eq \$\{odataFilterLiteral\(logicalName\)\}/);
  assert.match(operationSrc, /componentTypePath\(logicalName\)/);
  assert.match(pageSolutionSrc, /EntityDefinitions\(LogicalName=/);
  assert.match(operationSrc, /CONNECTION_REFERENCE_LOGICAL_NAME\s*=\s*'connectionreference'/);
});

test('discovers the GenPage component type from environment metadata', () => {
  assert.match(operationInputsSrc, /UXAGENTPROJECT_LOGICAL_NAME\s*=\s*'uxagentproject'/);
  assert.match(scriptSrc, /flags\['page-ids'\]/);
});

test('missing args exits 1 with usage', () => {
  const res = spawnSync(process.execPath, [scriptPath], { encoding: 'utf8' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Usage:/);
});

// --- Wire-level packaging contract ------------------------------------------
//
// These drive main() with a stubbed dataverseRequest and assert the ACTUAL sequence of
// AddSolutionComponent calls. The component type codes are live-verified values that are not
// locally obvious, and getting one wrong produces a solution that imports with unbound
// connectors — a failure that only shows up in the TARGET environment, long after this ran.

const { loadCli } = require('../helpers/cli-harness.js');

// Dataverse returns a connectionreferenceid as a GUID; it is the id sent to AddSolutionComponent.
const CR1 = '44444444-4444-4444-8444-444444444444';
const CR9 = '55555555-5555-4555-8555-555555555555';

// A lookup's row as Dataverse answers it: the id, and the logical name the filter matched, which the run checks against the name it
// asked for. The name is read back out of the lookup's path, e.g.
//   connectionreferences?$filter=connectionreferencelogicalname%20eq%20'new_o''brien'&$select=connectionreferenceid,connectionreferencelogicalname&$top=1
// (or, unencoded, `$filter=connectionreferencelogicalname eq 'new_sp'&...`): the $filter value is decoded and its OData quote undoubled.
function referenceRow(requestPath, id) {
  const filter = new URLSearchParams(requestPath.slice(requestPath.indexOf('?') + 1)).get('$filter') || '';
  const named = /^connectionreferencelogicalname eq '((?:[^']|'')*)'$/.exec(filter);
  return { connectionreferenceid: id, connectionreferencelogicalname: named ? named[1].replace(/''/g, "'") : undefined };
}

function defaultLookup(requestPath) {
  if (requestPath.includes("EntityDefinitions(LogicalName='uxagentproject')")) {
    return { status: 200, data: { ObjectTypeCode: 10372 } };
  }
  if (requestPath.includes("EntityDefinitions(LogicalName='connectionreference')")) {
    return { status: 200, data: { ObjectTypeCode: 10158 } };
  }
  return { status: 200, data: { value: [referenceRow(requestPath, CR1)] } };
}

function harness({ argv, refLookup = defaultLookup }) {
  const calls = [];
  const emitted = [];
  const authStub = {
    parseArgs: require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js').parseArgs,
    validateFlags: require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js').validateFlags,
    ensureOk: (res, what) => {
      if (!res || res.status < 200 || res.status >= 300) throw new Error(`${what} failed: ${res && res.status}`);
    },
    emitResult: (ok, payload) => { emitted.push({ ok, payload }); },
    dataverseRequest: async (envUrl, method, pathOrAction, body) => {
      calls.push({ envUrl, method, path: pathOrAction, body });
      if (method === 'GET') return refLookup(pathOrAction);
      return { status: 204, data: {} };
    },
  };
  const cli = loadCli(scriptPath, { requires: { './host/dataverse-auth': authStub }, argv });
  return { cli, calls, emitted };
}

const ENV = 'https://contoso.crm.dynamics.com';
const APP = '11111111-1111-4111-8111-111111111111';
const P1 = '22222222-2222-4222-8222-222222222222';
const P2 = '33333333-3333-4333-8333-333333333333';

test('packages appmodule, each page, and each connection reference with the right component types', async () => {
  const { cli, calls, emitted } = harness({
    argv: [ENV, 'sol', APP, '--page-ids', `${P1},${P2}`, '--connection-refs', 'new_sp'],
  });

  await cli.main();

  const adds = calls.filter((c) => c.path === 'AddSolutionComponent');
  // appmodule (80) with AddRequiredComponents=true pulls the sitemap + appmodulecomponent.
  assert.deepEqual(
    { ComponentId: adds[0].body.ComponentId, ComponentType: adds[0].body.ComponentType, AddRequiredComponents: adds[0].body.AddRequiredComponents },
    { ComponentId: APP, ComponentType: 80, AddRequiredComponents: true }
  );
  // Each GenPage is added EXPLICITLY as uxagentproject (10372) — it does not travel with the app.
  assert.deepEqual(adds.slice(1, 3).map((c) => [c.body.ComponentId, c.body.ComponentType, c.body.AddRequiredComponents]),
    [[P1, 10372, true], [P2, 10372, true]]);
  // The connection reference resolves by logical name, then is added as 10158 WITHOUT required
  // components (371 is msdyn_Connector and fails with a MetadataCache error).
  assert.deepEqual([adds[3].body.ComponentId, adds[3].body.ComponentType, adds[3].body.AddRequiredComponents],
    [CR1, 10158, false]);
  assert.equal(emitted[0].ok, true);
  assert.deepEqual(emitted[0].payload.added.map((a) => a.type),
    ['appmodule', 'uxagentproject', 'uxagentproject', 'connectionreference']);
});

test('discovers environment-specific component types for GenPages and connection references', async () => {
  const { cli, calls } = harness({
    argv: [ENV, 'sol', APP, '--page-ids', P1, '--connection-refs', 'new_sp'],
    refLookup: (requestPath) => {
      if (requestPath.includes("EntityDefinitions(LogicalName='uxagentproject')")) {
        return { status: 200, data: { ObjectTypeCode: 10380 } };
      }
      if (requestPath.includes("EntityDefinitions(LogicalName='connectionreference')")) {
        return { status: 200, data: { ObjectTypeCode: 10162 } };
      }
      return { status: 200, data: { value: [referenceRow(requestPath, CR1)] } };
    },
  });

  await cli.main();

  const adds = calls.filter((c) => c.path === 'AddSolutionComponent');
  assert.equal(adds[1].body.ComponentType, 10380);
  assert.equal(adds[2].body.ComponentType, 10162);
});

test('the appmodule is packaged BEFORE any page or connection reference', async () => {
  // Order is load-bearing when an app is named: a run that stops part-way must never leave pages in the
  // solution without the app whose navigation opens them.
  const { cli, calls } = harness({ argv: [ENV, 'sol', APP, '--page-ids', P1, '--connection-refs', 'new_sp'] });
  await cli.main();
  const types = calls.filter((c) => c.path === 'AddSolutionComponent').map((c) => c.body.ComponentType);
  assert.equal(types[0], 80, 'appmodule must be first');
  assert.ok(types.indexOf(10372) < types.indexOf(10158), 'pages before connection references');
});

test('a connection reference that does not exist fails the run instead of packaging a partial solution', async () => {
  const { cli, calls, emitted } = harness({
    argv: [ENV, 'sol', APP, '--connection-refs', 'new_missing'],
    refLookup: (requestPath) =>
      requestPath.includes("EntityDefinitions(LogicalName='connectionreference')")
        ? { status: 200, data: { ObjectTypeCode: 10158 } }
        : { status: 200, data: { value: [] } },
  });
  await cli.main();
  assert.equal(emitted[0].ok, false);
  assert.match(String(emitted[0].payload.message || emitted[0].payload), /new_missing.*not found/);
  assert.equal(
    calls.filter((call) => call.path === 'AddSolutionComponent').length,
    0,
    'missing connection references must be validated before any solution mutation',
  );
});

test('all requested connection references are validated before adding the app or pages', async () => {
  const { cli, calls, emitted } = harness({
    argv: [ENV, 'sol', APP, '--page-ids', `${P1},${P2}`, '--connection-refs', 'new_missing'],
    refLookup: (requestPath) => {
      if (requestPath.includes("EntityDefinitions(LogicalName='uxagentproject')")) {
        return { status: 200, data: { ObjectTypeCode: 10372 } };
      }
      if (requestPath.includes("EntityDefinitions(LogicalName='connectionreference')")) {
        return { status: 200, data: { ObjectTypeCode: 10158 } };
      }
      return { status: 200, data: { value: [] } };
    },
  });
  await cli.main();
  assert.equal(emitted[0].ok, false);
  assert.match(String(emitted[0].payload.message || emitted[0].payload), /new_missing.*not found/);
  assert.deepEqual(
    calls.filter((call) => call.path === 'AddSolutionComponent'),
    [],
    'a failed connection-reference lookup must leave app and pages unmodified',
  );
});

// The looked-up id is the ComponentId of the connection reference's AddSolutionComponent, and it comes from
// a response — so, like the ids on the command line, it must be a GUID before anything is written. A
// response whose id is `not-a-guid` (a damaged or mocked reply, say) used to go on to add the app, the
// pages, and then fail at the reference, leaving the solution half-packaged.
const MALFORMED_REFERENCE_IDS = ['not-a-guid', `{${CR1}}`, `${CR1}\nBAD`, `${CR1}-0`, ' ', 42, { id: CR1 }];

function connectionReferenceLookup(idFor) {
  return (requestPath) => {
    if (requestPath.includes("EntityDefinitions(LogicalName='uxagentproject')")) return { status: 200, data: { ObjectTypeCode: 10372 } };
    if (requestPath.includes("EntityDefinitions(LogicalName='connectionreference')")) return { status: 200, data: { ObjectTypeCode: 10158 } };
    return { status: 200, data: { value: [referenceRow(requestPath, idFor(requestPath))] } };
  };
}

test('a connection reference whose looked-up id is not a GUID refuses the run with zero writes', async () => {
  for (const id of MALFORMED_REFERENCE_IDS) {
    const { cli, calls, emitted } = harness({
      argv: [ENV, 'sol', APP, '--page-ids', `${P1},${P2}`, '--connection-refs', 'new_sp'],
      refLookup: connectionReferenceLookup(() => id),
    });
    await cli.main();
    const shown = JSON.stringify(id);
    assert.equal(emitted.length, 1, shown);
    assert.equal(emitted[0].ok, false, shown);
    assert.match(String(emitted[0].payload.message), /new_sp.*not a GUID/, shown);
    assert.deepEqual(calls.filter((c) => c.method !== 'GET'), [], `${shown}: no app, page or reference POST`);
  }
});

test('a malformed id on a later connection reference still leaves the solution untouched', async () => {
  const { cli, calls, emitted } = harness({
    argv: [ENV, 'sol', APP, '--page-ids', P1, '--connection-refs', 'new_first,new_second'],
    refLookup: connectionReferenceLookup((p) => (p.includes("'new_second'") ? 'not-a-guid' : CR1)),
  });
  await cli.main();
  assert.equal(emitted[0].ok, false);
  assert.match(String(emitted[0].payload.message), /new_second.*not a GUID/);
  assert.deepEqual(calls.filter((c) => c.method !== 'GET'), [], 'the valid first reference is not added either');
});

test('control: upper- and lower-case GUID reference ids are packaged verbatim', async () => {
  const upper = CR1.toUpperCase();
  const { cli, calls, emitted } = harness({
    argv: [ENV, 'sol', APP, '--connection-refs', 'new_first,new_second'],
    refLookup: connectionReferenceLookup((p) => (p.includes("'new_second'") ? upper : CR9)),
  });
  await cli.main();
  assert.equal(emitted[0].ok, true);
  assert.deepEqual(calls.filter((c) => c.path === 'AddSolutionComponent').map((c) => [c.body.ComponentType, c.body.ComponentId]),
    [[80, APP], [10158, CR9], [10158, upper]]);
});

test('a connection reference logical name with a quote is OData-escaped, not injected', async () => {
  const seen = [];
  const { cli } = harness({
    argv: [ENV, 'sol', APP, '--connection-refs', "new_o'brien"],
    refLookup: (p) => {
      if (p.includes("EntityDefinitions(LogicalName='connectionreference')")) {
        return { status: 200, data: { ObjectTypeCode: 10158 } };
      }
      seen.push(p);
      return { status: 200, data: { value: [referenceRow(p, CR9)] } };
    },
  });
  await cli.main();
  // OData escapes a single quote by DOUBLING it; an unescaped quote would terminate the literal
  // and make the $filter a syntax error (or worse, a different filter).
  assert.match(decodeURIComponent(seen[0]), /connectionreferencelogicalname eq 'new_o''brien'/);
});

test('no --connection-refs packages the app and pages only', async () => {
  const { cli, calls, emitted } = harness({ argv: [ENV, 'sol', APP, '--page-ids', P1] });
  await cli.main();
  assert.equal(calls.filter((c) => c.method === 'GET').length, 1, 'only the page component-type lookup runs');
  assert.deepEqual(emitted[0].payload.added.map((a) => a.type), ['appmodule', 'uxagentproject']);
});

test('a failing AddSolutionComponent surfaces as a failure, not a silent partial success', async () => {
  const calls = [];
  const emitted = [];
  let addCalls = 0;
  const authStub = {
    parseArgs: require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js').parseArgs,
    validateFlags: require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js').validateFlags,
    ensureOk: (res, what) => {
      if (!res || res.status < 200 || res.status >= 300) throw new Error(`${what} failed: ${res && res.status}`);
    },
    emitResult: (ok, payload) => { emitted.push({ ok, payload }); },
    dataverseRequest: async (envUrl, method, p, body) => {
      calls.push({ method, p, body });
      if (method === 'GET') return { status: 200, data: { ObjectTypeCode: 10372 } };
      // Fail on the SECOND add (the page), after the app already succeeded.
      addCalls += 1;
      return addCalls === 2 ? { status: 400, data: { error: { message: 'bad' } } } : { status: 204, data: {} };
    },
  };
  const cli = loadCli(scriptPath, {
    requires: { './host/dataverse-auth': authStub },
    argv: [ENV, 'sol', APP, '--page-ids', P1],
  });
  await cli.main();
  assert.equal(emitted[0].ok, false, 'a mid-sequence failure must not report ok:true');
  assert.deepEqual(
    calls.filter((call) => call.p === 'AddSolutionComponent').map((call) => call.body.ComponentType),
    [80, 10372],
    'the app add succeeds before the page add fails',
  );
});

// The solution keeps the parts added before the one that failed, and the maker was told only of that one.
test('a run that stops part-way names the parts already added, in the text and in the JSON answer', async () => {
  const real = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
  const all = [{ type: 'appmodule', id: APP }, { type: 'uxagentproject', id: P1 }, { type: 'uxagentproject', id: P2 }, { type: 'connectionreference', logicalName: 'new_sp', id: CR1 }];
  const lookup = connectionReferenceLookup((p) => (p.includes("'new_sql'") ? CR9 : CR1));
  const words = [`app ${APP}`, `page ${P1}`, `page ${P2}`, `connection reference new_sp (${CR1})`];
  for (const [failing, answer, why] of [
    [1, () => { throw new Error('add 1 refused'); }, 'add 1 refused'],
    [2, () => ({ status: 403, data: { error: { message: 'no right' } } }), `Add component ${P1} (type 10372) to sol failed: 403`],
    [3, () => { throw new Error('socket hang up'); }, 'socket hang up'],
    [4, () => ({ status: 400, data: {} }), `Add component ${CR1} (type 10158) to sol failed: 400`],
    [5, () => ({ status: 400, data: {} }), `Add component ${CR9} (type 10158) to sol failed: 400`],
  ]) {
    const emitted = [];
    let adds = 0;
    const authStub = {
      parseArgs: real.parseArgs, validateFlags: real.validateFlags,
      ensureOk: (res, what) => { if (!res || res.status < 200 || res.status >= 300) throw new Error(`${what} failed: ${res && res.status}`); },
      emitResult: (ok, payload) => { emitted.push({ ok, payload }); },
      dataverseRequest: async (envUrl, method, p) => {
        if (method === 'GET') return lookup(p);
        adds += 1;
        return adds === failing ? answer() : { status: 204, data: {} };
      },
    };
    await loadCli(scriptPath, { requires: { './host/dataverse-auth': authStub }, argv: [ENV, 'sol', APP, '--page-ids', `${P1},${P2}`, '--connection-refs', 'new_sp,new_sql'] }).main();
    assert.deepEqual([emitted.length, emitted[0].ok, adds], [1, false, failing], 'nothing is sent after the part that failed');
    const { payload } = emitted[0];
    if (failing === 1) {
      // Nothing was added before it: the error itself, as it always was.
      assert.ok(payload instanceof Error);
      assert.equal(payload.message, why);
      continue;
    }
    assert.deepEqual(payload, { ok: false, added: all.slice(0, failing - 1),
      error: `${why}\nAlready added to sol: ${words.slice(0, failing - 1).join(', ')}. The solution keeps them. Once the error is resolved, run the same command again to add the rest: adding a part that is already there changes nothing.` });
  }
});

// Ids are checked as GUIDs before ANYTHING is read or written. A malformed page id used to reach
// Dataverse only at its own AddSolutionComponent — after the app had been added — leaving the solution
// holding the app without its page.
test('a malformed page or app id refuses the run before any request', async () => {
  for (const [argv, named] of [
    [[ENV, 'sol', APP, '--page-ids', `${P1},not-a-guid`], /page id 'not-a-guid'/],
    [[ENV, 'sol', 'app-1', '--page-ids', P1], /app id 'app-1'/],
    [[ENV, 'sol', APP, '--page-ids', `{${P1}}`], /page id '\{/],
  ]) {
    const { cli, calls, emitted } = harness({ argv });
    await cli.main();
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].ok, false);
    assert.match(emitted[0].payload.message, named);
    assert.match(emitted[0].payload.message, /Nothing was added to sol/);
    assert.deepEqual(calls, [], 'no metadata read and no AddSolutionComponent');
  }
});

// The control check reads each entry as it was typed: trimming first would take a tab or line break off either end and look the
// remaining name up. Only the space padding a comma-joined list carries is trimmed, and only from an entry with no control in it.
test('a connection reference entry with a tab or line break at either end is refused before any request, not trimmed and added', async () => {
  for (const refs of ['contoso_ref\t', '\tcontoso_ref', 'contoso_ref\n', '\r\ncontoso_ref', 'contoso_first, contoso_ref\u0085', 'contoso_first,\u000bcontoso_ref ']) {
    const { cli, calls, emitted } = harness({ argv: [ENV, 'sol', APP, '--page-ids', P1, '--connection-refs', refs] });
    await cli.main();
    assert.equal(emitted.length, 1, JSON.stringify(refs));
    assert.equal(emitted[0].ok, false, JSON.stringify(refs));
    assert.match(emitted[0].payload.message, /holds a control character/, JSON.stringify(refs));
    assert.match(emitted[0].payload.message, /Nothing was added to sol/, JSON.stringify(refs));
    assert.deepEqual(calls, [], `${JSON.stringify(refs)}: no metadata read, no lookup and no AddSolutionComponent`);
  }
  // Space padding around an entry is still the list's separator padding: trimmed, and the name looked up as it always was.
  const { cli, calls, emitted } = harness({ argv: [ENV, 'sol', '--connection-refs', ' contoso_a ,  contoso_b '] });
  await cli.main();
  assert.equal(emitted[0].ok, true, JSON.stringify(emitted[0].payload));
  assert.deepEqual(calls.filter((c) => /connectionreferences\?/.test(c.path)).map((c) => c.path), [
    "connectionreferences?$filter=connectionreferencelogicalname eq 'contoso_a'&$select=connectionreferenceid,connectionreferencelogicalname&$top=1",
    "connectionreferences?$filter=connectionreferencelogicalname eq 'contoso_b'&$select=connectionreferenceid,connectionreferencelogicalname&$top=1",
  ]);
});

test('a page id or connection reference given twice is added once', async () => {
  const { cli, calls, emitted } = harness({ argv: [ENV, 'sol', APP, '--page-ids', `${P1},${P1.toUpperCase()},${P2}`, '--connection-refs', 'new_sp,NEW_SP'] });
  await cli.main();
  const adds = calls.filter((c) => c.path === 'AddSolutionComponent').map((c) => [c.body.ComponentType, c.body.ComponentId]);
  assert.deepEqual(adds, [[80, APP], [10372, P1], [10372, P2], [10158, CR1]]);
  assert.equal(calls.filter((c) => c.method === 'GET' && /connectionreferences\?/.test(c.path)).length, 1, 'one lookup per reference');
  assert.equal(emitted[0].ok, true);
});

test('the stable app component type and dynamic entity names are pinned', () => {
  const {
    APPMODULE_COMPONENT_TYPE,
    UXAGENTPROJECT_LOGICAL_NAME,
    CONNECTION_REFERENCE_LOGICAL_NAME,
  } = require(scriptPath);
  assert.equal(APPMODULE_COMPONENT_TYPE, 80);
  assert.equal(UXAGENTPROJECT_LOGICAL_NAME, 'uxagentproject');
  assert.equal(CONNECTION_REFERENCE_LOGICAL_NAME, 'connectionreference');
});

// --- Pages with no app -------------------------------------------------------
//
// A page made into an app that is not the run's own (an app that already existed), or one whose add failed after the page was made, joins the
// solution on its own: a page is a component of its own, and the app is not one of its required components (the app's navigation names the page,
// not the other way round). Adding the app as well would put another maker's app into the solution.

test('with no app id, --page-ids adds the pages alone — each as the page table\u2019s type, with its files — and no app', async () => {
  const { cli, calls, emitted } = harness({ argv: [ENV, 'sol', '--page-ids', `${P1},${P2}`] });
  await cli.main();
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].ok, true);
  const adds = calls.filter((c) => c.path === 'AddSolutionComponent').map((c) => [c.body.ComponentId, c.body.ComponentType, c.body.AddRequiredComponents, c.body.SolutionUniqueName]);
  assert.deepEqual(adds, [[P1, 10372, true, 'sol'], [P2, 10372, true, 'sol']]);
  assert.deepEqual(emitted[0].payload.added, [{ type: 'uxagentproject', id: P1 }, { type: 'uxagentproject', id: P2 }]);
});

test('with no app id and nothing to add, the run is a usage error: an app, a page or a connection reference is needed', async () => {
  const res = spawnSync(process.execPath, [scriptPath, ENV, 'sol'], { encoding: 'utf8' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Usage:/);
  assert.equal(res.stdout, '');
  // A list of separators names nothing: refused, with nothing read or written.
  const { cli, calls, emitted } = harness({ argv: [ENV, 'sol', '--page-ids', ','] });
  await cli.main();
  assert.equal(emitted[0].ok, false);
  assert.match(emitted[0].payload.message, /Nothing to add: name an app, --page-ids or --connection-refs\. Nothing was added to sol\./);
  assert.deepEqual(calls, []);
});

test('an app id given as the third argument is still added first, before its pages', async () => {
  const { cli, calls } = harness({ argv: [ENV, 'sol', APP, '--page-ids', P1] });
  await cli.main();
  assert.deepEqual(calls.filter((c) => c.path === 'AddSolutionComponent').map((c) => c.body.ComponentType), [80, 10372]);
});

// --- The connection reference lookup, on the wire ----------------------------
//
// A logical name is the caller's text, and the lookup puts it inside a $filter value. OData quoting (a quote doubled) keeps it one
// string literal, but the URL around it has its own syntax: an `&` would end the $filter parameter, a `#` would end the query, a `+`
// reads as a space, and a `%` followed by two hex digits is an escape. So the whole $filter value is percent-encoded, and the row
// Dataverse answers is checked to be the name asked for before it is added. These run the operation through the engine over the
// in-memory environment port, whose wire is every request that would leave the process, and read each request as a server does:
// `new URL(url)` (what host/dataverse-auth.js makeRequest sends: its pathname and search) and the query decoded by URLSearchParams.

const engineIndex = require('../../../../../../plugins/model-apps/engine/index.js');
const { createMemoryEnvironment } = require('../../../engine/tests/helpers/memory-environment.js');

const LOOKUP_SELECT = 'connectionreferenceid,connectionreferencelogicalname';

// `rows(name)` is the lookup's answer for the requested name; every GET for a component type answers 10300, a write answers 204.
// The diagnostics are the command line's ('full'), so a result carries the ids it added and an error its message.
function runAddPage(input, rows) {
  const answers = [
    { method: 'GET', pathIncludes: 'EntityDefinitions(', status: 200, body: { ObjectTypeCode: 10300 } },
    ...input.connectionRefs.map((name) => ({ method: 'GET', pathIncludes: 'connectionreferences?', once: true, status: 200, body: { value: rows(name) } })),
    { method: 'POST', status: 204, body: null },
  ];
  const environment = createMemoryEnvironment({ origin: ENV, answers });
  const engine = engineIndex.createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full' });
  return engine.run({ op: 'solution.addPage', input }).then((answer) => ({ answer, wire: environment.wire() }));
}

const lookupsOf = (wire) => wire.filter((sent) => sent.method === 'GET' && new URL(sent.url).pathname.endsWith('/connectionreferences'));
const writesOf = (wire) => wire.filter((sent) => sent.method !== 'GET');

// Each reaches the server as one $filter value: the literal is the name, quote doubled, and nothing of it leaks into another parameter.
const RESERVED_NAMES = ['contoso_a&b', 'contoso_a&$top=50', 'contoso_a#b', 'contoso_a+b', "contoso_o'brien", 'contoso_a%27b', 'contoso_50%25', 'contoso_100%', 'contoso_a b', 'contoso_a=b;c', 'contoso_naïve_ü_日本'];

test('a connection reference name with URL-reserved characters reaches the server as one $filter value', async () => {
  for (const name of RESERVED_NAMES) {
    const { answer, wire } = await runAddPage({ solutionUniqueName: 'sol', pageIds: [], connectionRefs: [name] },
      (asked) => [{ connectionreferenceid: CR1, connectionreferencelogicalname: asked }]);
    const [lookup, ...more] = lookupsOf(wire);
    assert.equal(more.length, 0, name);
    const url = new URL(lookup.url);
    assert.equal(url.hash, '', `${name}: nothing of the name is cut off as a fragment`);
    assert.deepEqual([...url.searchParams.keys()], ['$filter', '$select', '$top'], name);
    assert.equal(url.searchParams.get('$filter'), `connectionreferencelogicalname eq '${name.replace(/'/g, "''")}'`, name);
    assert.equal(url.searchParams.get('$select'), LOOKUP_SELECT, name);
    assert.equal(url.searchParams.get('$top'), '1', name);
    assert.equal(answer.ok, true, `${name}: ${JSON.stringify(answer.error)}`);
    assert.deepEqual(answer.result.added, [{ type: 'connectionreference', logicalName: name, id: CR1 }], name);
  }
});

test('a lookup answered with the row of another name is refused before the first write', async () => {
  for (const [label, row] of [
    ['another name', { connectionreferenceid: CR9, connectionreferencelogicalname: 'contoso_other' }],
    ['no name', { connectionreferenceid: CR9 }],
    ['a name that is not text', { connectionreferenceid: CR9, connectionreferencelogicalname: 42 }],
  ]) {
    // The mismatch is on the second reference: the app, the pages and the first reference are all known by then, and none is added.
    const { answer, wire } = await runAddPage({ solutionUniqueName: 'sol', appId: APP, pageIds: [P1, P2], connectionRefs: ['contoso_first', 'contoso_ref'] },
      (asked) => [asked === 'contoso_ref' ? row : { connectionreferenceid: CR1, connectionreferencelogicalname: asked }]);
    assert.equal(answer.ok, false, label);
    assert.equal(answer.error.outcome, 'nothing', label);
    assert.equal(lookupsOf(wire).length, 2, label);
    assert.deepEqual(writesOf(wire), [], `${label}: no AddSolutionComponent for the app, a page or a reference`);
  }
});

test('the command line refuses a row of another name: it says which, exits as a failure and adds nothing', async () => {
  const { cli, calls, emitted } = harness({
    argv: [ENV, 'sol', APP, '--page-ids', P1, '--connection-refs', 'new_sp'],
    refLookup: (requestPath) => (/connectionreferences\?/.test(requestPath)
      ? { status: 200, data: { value: [{ connectionreferenceid: CR9, connectionreferencelogicalname: 'new_other' }] } }
      : defaultLookup(requestPath)),
  });
  await cli.main();
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].ok, false);
  assert.match(String(emitted[0].payload.message), /new_sp.*"new_other"/);
  assert.deepEqual(calls.filter((c) => c.method !== 'GET'), []);
});

test('a row whose name differs from the requested one only in letter case is the same reference, and is added', async () => {
  const { answer, wire } = await runAddPage({ solutionUniqueName: 'sol', pageIds: [], connectionRefs: ['Contoso_Ref'] },
    () => [{ connectionreferenceid: CR1, connectionreferencelogicalname: 'contoso_ref' }]);
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.deepEqual(answer.result.added, [{ type: 'connectionreference', logicalName: 'Contoso_Ref', id: CR1 }]);
  assert.deepEqual(writesOf(wire).map((sent) => JSON.parse(sent.body).ComponentId), [CR1]);
});

// The name is put in one canonical form before it is sent and before the answered row is compared with it — space padding trimmed,
// Unicode NFC — at every lookup through the one helper (engine/contract/odata.js), so a padded or decomposed spelling of the name is
// the reference it spells, and a genuinely different name is still refused.
test('a padded or NFD spelling of the name is looked up as the name and accepts its row; a different name is still refused', async () => {
  const nfc = 'contoso_caf\u00e9';
  const nfd = 'contoso_cafe\u0301';
  for (const [label, asked, sent] of [
    ['trailing space', 'contoso_ref ', 'contoso_ref'],
    ['leading space', ' contoso_ref', 'contoso_ref'],
    ['NFD spelling of an NFC name', nfd, nfc],
    ['NFC name', nfc, nfc],
  ]) {
    const { answer, wire } = await runAddPage({ solutionUniqueName: 'sol', pageIds: [], connectionRefs: [asked] },
      () => [{ connectionreferenceid: CR1, connectionreferencelogicalname: label.startsWith('NFD') ? nfc : sent.toUpperCase() }]);
    assert.equal(answer.ok, true, `${label}: ${JSON.stringify(answer.error)}`);
    assert.equal(new URL(lookupsOf(wire)[0].url).searchParams.get('$filter'), `connectionreferencelogicalname eq '${sent}'`, label);
    assert.deepEqual(writesOf(wire).map((s) => JSON.parse(s.body).ComponentId), [CR1], label);
  }
  // An NFC row answered for an NFD request, and the reverse, are the same name; a row of another name is not.
  const reverse = await runAddPage({ solutionUniqueName: 'sol', pageIds: [], connectionRefs: [nfc] }, () => [{ connectionreferenceid: CR1, connectionreferencelogicalname: nfd }]);
  assert.equal(reverse.answer.ok, true, JSON.stringify(reverse.answer.error));
  for (const other of ['contoso_cafe', 'contoso_ref_', 'contoso_re f', 'contoso_caf\u00e8']) {
    const { answer, wire } = await runAddPage({ solutionUniqueName: 'sol', pageIds: [], connectionRefs: [other === 'contoso_caf\u00e8' ? nfd : 'contoso_ref '] },
      () => [{ connectionreferenceid: CR9, connectionreferencelogicalname: other }]);
    assert.equal(answer.ok, false, other);
    assert.equal(answer.error.outcome, 'nothing', other);
    assert.deepEqual(writesOf(wire), [], other);
  }
  // Two spellings of one name are one reference (one lookup, one write); a spelling with a control character is never folded into it.
  const twice = await runAddPage({ solutionUniqueName: 'sol', pageIds: [], connectionRefs: ['contoso_ref', ' CONTOSO_REF'] },
    () => [{ connectionreferenceid: CR1, connectionreferencelogicalname: 'contoso_ref' }]);
  assert.equal(twice.answer.ok, true, JSON.stringify(twice.answer.error));
  assert.equal(lookupsOf(twice.wire).length, 1);
  assert.deepEqual(writesOf(twice.wire).map((s) => JSON.parse(s.body).ComponentId), [CR1]);
  const folded = await runAddPage({ solutionUniqueName: 'sol', pageIds: [], connectionRefs: ['contoso_ref', 'contoso_ref\t'] },
    () => [{ connectionreferenceid: CR1, connectionreferencelogicalname: 'contoso_ref' }]);
  assert.equal(folded.answer.ok, false);
  assert.equal(folded.answer.error.code, 'INVALID_INPUT');
  assert.match(folded.answer.error.message, /holds a control character/);
  assert.deepEqual(folded.wire, []);
});

test('an empty lookup answer still stops the run as not found, with nothing added', async () => {
  const { answer, wire } = await runAddPage({ solutionUniqueName: 'sol', appId: APP, pageIds: [P1], connectionRefs: ['contoso_missing'] }, () => []);
  assert.equal(answer.ok, false);
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.outcome, 'unknown');
  assert.deepEqual(writesOf(wire), []);
});

// The literal is what is encoded, once: `%27` in a name is three characters of the name, so it is sent as `%2527` — never decoded by
// the server into a quote that would end the literal.
test('a name holding %27 is sent with its percent sign encoded, and the server reads the three characters back', async () => {
  const { answer, wire } = await runAddPage({ solutionUniqueName: 'sol', pageIds: [], connectionRefs: ['contoso_a%27b'] },
    (asked) => [{ connectionreferenceid: CR1, connectionreferencelogicalname: asked }]);
  const [lookup] = lookupsOf(wire);
  assert.match(new URL(lookup.url).search, /contoso_a%2527b/);
  assert.doesNotMatch(new URL(lookup.url).search, /contoso_a%27b/);
  assert.equal(new URL(lookup.url).searchParams.get('$filter'), "connectionreferencelogicalname eq 'contoso_a%27b'");
  assert.equal(answer.ok, true);
});

// A name that cannot be sent as it was given is invalid input, refused before ANY request — the component types are not read either.
// The length that counts is the URL's as it is put on the socket: the bound origin, the Web API root and the path, serialised as the
// WHATWG URL parser does (Node's request client and fetch), which writes a quote in the query as %27 — so a quote-heavy name serialises
// to far more than its text. The limit is the hosted transport's (engine/ports/http.js MAX_URL_LENGTH).
const { MAX_URL_LENGTH } = require('../../../../../../plugins/model-apps/engine/ports/http.js');
const serialisedLookupLength = (name) => new URL(`${ENV}/api/data/v9.2/connectionreferences?$filter=connectionreferencelogicalname eq '${encodeURIComponent(name.replace(/'/g, "''")).replace(/%2F/g, '/')}'&$select=${LOOKUP_SELECT}&$top=1`).href.length;

test('a connection reference name that is not sendable text is refused as invalid input before any request', async () => {
  const room = MAX_URL_LENGTH - serialisedLookupLength('');
  // Each quote is doubled in the literal and each of the two written %27: six characters on the wire for one of the name.
  const quotes = Math.floor(room / 6);
  assert.equal(serialisedLookupLength("'".repeat(quotes)), MAX_URL_LENGTH - (room % 6));
  assert.ok("'".repeat(quotes + 1).length * 2 < room, 'a name the earlier measure (its text, before serialisation) let through');
  for (const [label, name, said] of [
    ['NUL', 'contoso_a\u0000b', /holds a control character/],
    ['a newline', 'contoso_a\nb', /holds a control character/],
    ['a carriage return', 'contoso_a\rb', /holds a control character/],
    ['ESC', 'contoso_\u001b[2J', /holds a control character/],
    ['DEL', 'contoso_a\u007fb', /holds a control character/],
    ['NEL (C1)', 'contoso_a\u0085b', /holds a control character/],
    ['a lone high surrogate', 'contoso_a\ud800b', /not well-formed text/],
    ['a lone low surrogate', 'contoso_\udc00', /not well-formed text/],
    ['a name one character too long', 'a'.repeat(room + 1), /is too long/],
    ['a name too long once encoded', '&'.repeat(Math.ceil(room / 3) + 1), /is too long/],
    ['a quote-heavy name too long once serialised', "'".repeat(quotes + 1), /is too long/],
    ['a blank name', ' \u00a0 ', /is blank/],
  ]) {
    const { answer, wire } = await runAddPage({ solutionUniqueName: 'sol', appId: APP, pageIds: [P1], connectionRefs: ['contoso_first', name] }, () => []);
    assert.equal(answer.ok, false, label);
    assert.equal(answer.error.code, 'INVALID_INPUT', label);
    assert.equal(answer.error.outcome, 'nothing', label);
    assert.match(answer.error.message, said, label);
    assert.match(answer.error.message, /Nothing was added to sol\./, label);
    assert.doesNotMatch(answer.error.message, /[\u0000-\u001f\u007f-\u009f]|[\ud800-\udfff]/, `${label}: the message holds no control and no lone surrogate`);
    assert.deepEqual(wire, [], `${label}: no request at all`);
  }
  // The longest names that fit are sent, and the URL the port was handed fits.
  for (const name of ['a'.repeat(room), "'".repeat(quotes)]) {
    const { answer, wire } = await runAddPage({ solutionUniqueName: 'sol', pageIds: [], connectionRefs: [name] },
      (asked) => [{ connectionreferenceid: CR1, connectionreferencelogicalname: asked }]);
    assert.equal(answer.ok, true, JSON.stringify(answer.error && answer.error.message.slice(0, 200)));
    const [lookup] = lookupsOf(wire);
    assert.ok(new URL(lookup.url).href.length <= MAX_URL_LENGTH);
  }
});

test('an answer that is not exactly one usable row of the name is refused with nothing added, never read as not found', async () => {
  const row = (fields) => ({ connectionreferenceid: CR9, connectionreferencelogicalname: 'contoso_ref', ...fields });
  for (const [label, rows, said] of [
    ['two rows', [row(), row()], /answered 2 rows, where one was asked for/],
    ['a row with no id or name', [{}], /answered a row with no name/],
    ['a null name', [row({ connectionreferencelogicalname: null })], /answered a row with no name/],
    ['a name that is a number', [row({ connectionreferencelogicalname: 42 })], /answered a row with a name that is a number/],
    ['a name that is an object', [row({ connectionreferencelogicalname: { name: 'contoso_ref' } })], /answered a row with a name that is an object/],
    ['no id', [row({ connectionreferenceid: undefined })], /answered a row with no id/],
    ['a null id', [row({ connectionreferenceid: null })], /answered a row with no id/],
    ['an empty id', [row({ connectionreferenceid: '' })], /answered a row with no id/],
    ['an id that is a number', [row({ connectionreferenceid: 42 })], /connectionreferenceid that is not a GUID \(a number\)/],
    ['an id that is not a GUID', [row({ connectionreferenceid: `{${CR9}}` })], /connectionreferenceid that is not a GUID \("\{/],
    ['a row that is null', [null], /answered a row that is not a record \(null\)/],
    ['a row that is a string', ['contoso_ref'], /answered a row that is not a record \("contoso_ref"\)/],
  ]) {
    const { answer, wire } = await runAddPage({ solutionUniqueName: 'sol', appId: APP, pageIds: [P1], connectionRefs: ['contoso_ref'] }, () => rows);
    assert.equal(answer.ok, false, label);
    assert.equal(answer.error.code, 'OPERATION_FAILED', label);
    assert.equal(answer.error.outcome, 'nothing', label);
    assert.match(answer.error.message, said, label);
    assert.match(answer.error.message, /Nothing was added\.$/, label);
    assert.doesNotMatch(answer.error.message, /not found/, label);
    assert.deepEqual(writesOf(wire), [], `${label}: no write`);
  }
});

test('names in a refusal are control-escaped and bounded, and a value that is not text is described by its type', async () => {
  const answeredName = `contoso_x\u001b[2J\u009b31m\n\u2028${'y'.repeat(300)}`;
  const asked = `contoso_${'z'.repeat(300)}`;
  const { answer } = await runAddPage({ solutionUniqueName: 'sol', pageIds: [], connectionRefs: [asked] },
    () => [{ connectionreferenceid: CR9, connectionreferencelogicalname: answeredName }]);
  const { message } = answer.error;
  assert.equal(answer.error.outcome, 'nothing');
  assert.doesNotMatch(message, /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/, 'no control or line separator reaches the terminal');
  assert.match(message, /contoso_x\\u001b\[2J\\u009b31m\\u000a\\u2028y+…"/);
  assert.ok(message.includes(`'contoso_${'z'.repeat(120)}…'`), 'the requested name is shown to 128 characters');
  assert.ok(!message.includes('z'.repeat(121)));
  assert.ok(message.length < 400, `bounded: ${message.length}`);
  const typed = await runAddPage({ solutionUniqueName: 'sol', pageIds: [], connectionRefs: ['contoso_ref'] },
    () => [{ connectionreferenceid: CR9, connectionreferencelogicalname: { secret: 'x'.repeat(50) } }]);
  assert.doesNotMatch(typed.answer.error.message, /secret|xxxxx/);
  assert.match(typed.answer.error.message, /a name that is an object/);
});

// A refusal quotes what the service answered, so a credential-shaped answer (here a header line whose token the 128-character bound
// would cut) is masked like every other diagnostic: no part of the token reaches the message, wherever the refusal quotes it.
test('a credential in an answered name, id or row is masked in the refusal', async () => {
  const { SECRETS, TOKEN } = require('../helpers/synthetic-token.js');
  const carrier = `${'n'.repeat(40)} Authorization: Bearer ${TOKEN}`;
  for (const [label, rows] of [
    ['an answered name', [{ connectionreferenceid: CR9, connectionreferencelogicalname: carrier }]],
    ['an answered id', [{ connectionreferenceid: carrier, connectionreferencelogicalname: 'contoso_ref' }]],
    ['a row that is text', [carrier]],
  ]) {
    const { answer, wire } = await runAddPage({ solutionUniqueName: 'sol', pageIds: [], connectionRefs: ['contoso_ref'] }, () => rows);
    assert.equal(answer.ok, false, label);
    assert.equal(answer.error.outcome, 'nothing', label);
    for (const secret of SECRETS) assert.ok(!answer.error.message.includes(secret), `${label}: ${answer.error.message}`);
    assert.deepEqual(writesOf(wire), [], label);
  }
});

// The command line's own transport: the real dataverseRequest (host/dataverse-auth.js) with its token and socket seams, so what is
// checked is the URL the process would put on the socket, not the path the operation hands the port.
test('the command line puts a reserved-character name on the socket as one encoded $filter value', async () => {
  const realAuth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
  const name = "new_a&b#c+d'e%27 f";
  const sent = [];
  const authStub = {
    ...realAuth,
    emitResult: (ok, payload) => { sent.push({ emitted: { ok, payload } }); },
    dataverseRequest: (envUrl, method, apiPath, body, opts) => realAuth.dataverseRequest(envUrl, method, apiPath, body, {
      ...opts,
      getToken: () => 'test-token',
      request: async ({ url, method: verb }) => {
        sent.push({ url, method: verb });
        const target = new URL(url);
        if (target.pathname.endsWith('/connectionreferences')) {
          return { statusCode: 200, headers: {}, body: JSON.stringify({ value: [{ connectionreferenceid: CR1, connectionreferencelogicalname: name.toUpperCase() }] }) };
        }
        if (verb === 'GET') return { statusCode: 200, headers: {}, body: JSON.stringify({ ObjectTypeCode: 10158 }) };
        return { statusCode: 204, headers: {}, body: '' };
      },
    }),
  };
  const cli = loadCli(scriptPath, { requires: { './host/dataverse-auth': authStub }, argv: [ENV, 'sol', '--connection-refs', name] });
  await cli.main();
  const lookups = sent.filter((entry) => entry.url && new URL(entry.url).pathname.endsWith('/connectionreferences'));
  assert.equal(lookups.length, 1);
  const url = new URL(lookups[0].url);
  assert.equal(url.hash, '');
  assert.deepEqual([...url.searchParams.keys()], ['$filter', '$select', '$top']);
  assert.equal(url.searchParams.get('$filter'), `connectionreferencelogicalname eq '${name.replace(/'/g, "''")}'`);
  assert.match(url.search, /new_a%26b%23c%2Bd(%27%27|'')e%2527%20f/);
  const emitted = sent.find((entry) => entry.emitted).emitted;
  assert.equal(emitted.ok, true, String(emitted.payload && emitted.payload.message));
  assert.deepEqual(sent.filter((entry) => entry.method === 'POST').map((entry) => new URL(entry.url).pathname.split('/').pop()), ['AddSolutionComponent']);
});