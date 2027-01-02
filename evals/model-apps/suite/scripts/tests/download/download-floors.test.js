'use strict'; // @test area=download layer=entry kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { isUtf8 } = require('node:buffer');
const { COMMANDS, measure } = require('../helpers/memory-budget.js');
const { steadyPeak } = require('../helpers/steady-peak.js');
const { manyPages } = require('../helpers/many-pages.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { RELEASES, releaseRoot } = require('../helpers/downgrade-release.js');
const { runFolderNormaliser } = require('../helpers/run-folder.js');

const SMALL = { command: 'download', input: 'small' };
const VERIFY = { command: 'verify', input: 'small' };
const PAGED = { ...SMALL, paged: true };
const PARENT = process.env.DOWNLOAD_FLOORS_PARENT_PLUGIN;
const REFERENCE = process.env.DOWNLOAD_FLOORS_REFERENCE_PLUGIN;
const QUIET = process.env.DOWNLOAD_FLOORS_QUIET === '1';
const RELEASE = process.env.DOWNLOAD_FLOORS_RELEASE_PLUGIN || (QUIET ? releaseRoot(RELEASES[0]) : null);
const TRAFFIC_ONLY = !QUIET && process.env.DOWNLOAD_FLOORS_REFERENCE_TRAFFIC === '1';
// What the CI job that runs these limits leaves to a developer's quiet machine: the seconds and the sampled peak against a fixed ceiling
// (cli/dispatcher-freeze.test.js says why).
const QUIET_MACHINE_ONLY = /seconds|absolute peak|ten-page peak/;
const HOSTED = process.env.LIMITS_ON_HOSTED_RUNNER === '1';
const TIMEOUT = 3600000;
const MODULES = path.join(SORTED_TESTS_DIR, 'helpers', 'loaded-modules-preload.js');
const moduleCapture = {
  nodeFlags: ['--require', MODULES],
  env: (run) => ({ LOADED_MODULES_FILE: path.join(run, 'modules.jsonl') }),
};

function moduleCounts(run) {
  return fs.readFileSync(path.join(run, 'modules.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line).length);
}

// These are the three unexpanded reads for `small`: the SDK's length and target reads, and the download's option read.
// The SDK encodes the select commas as %2C; the download writes them literally.
const TYPED = [
  [/\.StringAttributeMetadata\?\$select=LogicalName%2CMaxLength$/, { MaxLength: 100 }],
  [/\.LookupAttributeMetadata\?\$select=LogicalName%2CTargets$/, { Targets: ['account'] }],
  [/\.StringAttributeMetadata\?\$select=LogicalName,MaxLength,FormatName,AutoNumberFormat$/, { MaxLength: 100, FormatName: { Value: 'Text' }, AutoNumberFormat: null }],
].map(([pattern, fields]) => ({
  pattern,
  filler: (i, page) => ({ LogicalName: `contoso_filler_${page}_${i}`, ...fields }),
}));

const OPTION_LENGTH = 173;
const CONTINUATION = /&\$skiptoken=mp(\d+)$/;
const NAMED_OPTION = /\.StringAttributeMetadata\?\$select=LogicalName,MaxLength,FormatName,AutoNumberFormat&\$filter=/;
function downloadAnswer(paged) {
  const pages = paged ? manyPages(TYPED, { pages: 10, rows: 500 }) : null;
  return {
    split: pages?.split,
    async answer(request, org) {
      // Exercise the whole fallback when the service cannot answer the optional by-name query.
      if (request.method === 'GET' && NAMED_OPTION.test(request.url)) return { statusCode: 400, headers: {}, body: '' };
      const response = await pages?.answer(request, org);
      if (request.method !== 'GET' || !TYPED[2].pattern.test(request.url.replace(/&\$skiptoken=mp10$/, ''))) return response;
      // Only a whole list or the last page contains Notes. Its non-default length proves the option survived paging
      // even if the command still exits successfully after losing the last page.
      const whole = response || await org.request(request);
      const body = typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body;
      const notes = body.value?.find((row) => row.LogicalName === 'contoso_notes');
      if (notes) notes.MaxLength = OPTION_LENGTH;
      return { ...whole, body };
    },
  };
}

function setupIds(org) {
  const ids = new Map();
  // Name only the IDs this fake generated, by the records it assigned them to. A changed
  // request must not compare equal just because it targeted some other GUID in that slot.
  for (const table of org.metadata.tables.values()) ids.set(table.MetadataId, `<table:${table.LogicalName}>`);
  for (const [set, name, fields] of [
    ['appmodules', (row) => row.uniquename, ['appmoduleid', 'appmoduleidunique']],
    ['sitemaps', (row) => row.sitemapname, ['sitemapid']],
    ['solutions', (row) => row.uniquename, ['solutionid']],
    ['savedqueries', (row) => `${row.returnedtypecode}:${row.name}`, ['savedqueryid']],
    ['systemforms', (row) => `${row.objecttypecode}:${row.name}`, ['formid']],
    ['settingdefinitions', (row) => row.uniquename, ['settingdefinitionid']],
  ]) {
    for (const row of org.find(set, () => true)) {
      for (const field of fields) if (row[field]) ids.set(row[field], `<${field}:${name(row)}>`);
    }
  }
  return ids;
}

function fileBytes(run) {
  const files = {};
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else files[path.relative(run, file).split(path.sep).join('/')] = fs.readFileSync(file);
    }
  }
  for (const dir of ['out', 'workspace']) walk(path.join(run, dir));
  return files;
}

async function observeRun(row, root, plugin) {
  const fixture = row.command === 'download' ? downloadAnswer(row.paged) : null;
  const arrivals = [];
  let ids;
  let before;
  const result = await measure({
    command: row.command, input: row.input, plugin, root, traceGc: false,
    ...moduleCapture,
    answer(request, org) {
      ids ??= setupIds(org);
      return fixture?.answer(request, org);
    },
    prepare: (run) => { before = fileBytes(run); },
    observe: (arrival) => arrivals.push(arrival),
    inspect({ run, result: child }) {
      const nameFolder = runFolderNormaliser(run);
      const name = (bytes) => {
        let text = nameFolder(bytes.toString('utf8'));
        for (const [id, label] of ids || []) text = text.replaceAll(id, label);
        return text;
      };
      const after = fileBytes(run);
      // Compare only effects of the measured command, not the setup apply's log, timestamps, or filenames.
      const workspace = Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter((file) => !before[file] || !after[file]?.equals(before[file]))
        .map((file) => [file, after[file] === undefined ? null : isUtf8(after[file]) ? Buffer.from(name(after[file])) : after[file]]));
      return {
        output: { stdout: Buffer.from(name(child.stdoutBytes)), stderr: Buffer.from(name(child.stderrBytes)) },
        wire: arrivals.map(({ method, url, host, headers, body, complete, answered }) => ({
          method, url: name(url), headers: { ...headers, host }, body: body.toString('hex'), complete, answered,
        })),
        modules: moduleCounts(run),
        workspace,
        spec: after['out/app-spec.json'] && name(after['out/app-spec.json']),
      };
    },
  });
  return { ...result, split: [...(fixture?.split?.values() || [])] };
}

function success(run) {
  assert.equal(run.status, 0, run.stderr.slice(-2000));
  assert.deepEqual(run.foreign, [], 'all requests stay on the fake');
  assert.deepEqual(run.leftovers, { temp: [], locks: [] });
}

function onlyGets(run, count) {
  assert.equal(run.requests, count, 'physical GET count');
  assert.equal(run.writes, 0, 'a read must not write');
  assert.deepEqual(run.inspected.wire.map((request) => request.method), Array(count).fill('GET'));
}

function wireOrder(wire) {
  // The SDK starts the length and lookup pagers together. Only reorder adjacent
  // continuations of those streams; first pages, option reads and every other request are barriers.
  const ordered = [];
  const lengths = [];
  const targets = [];
  for (const request of wire) {
    const first = request.url.replace(CONTINUATION, '');
    if (first !== request.url && TYPED[0].pattern.test(first)) lengths.push(request);
    else if (first !== request.url && TYPED[1].pattern.test(first)) targets.push(request);
    else {
      ordered.push(...lengths, ...targets, request);
      lengths.length = targets.length = 0;
    }
  }
  return ordered.concat(lengths, targets);
}

// Verify runs its checks concurrently, a few at a time, so the reads of different checks reach the wire in whatever order the
// answers before them arrive - that order can change from one run to the next. Only the order inside one check is fixed: each of
// its reads waits for the answer to the one before it. So the two runs must send exactly the same requests, every request must be
// a read named below (an unknown one fails, it is never sorted away), each run must keep the order the code guarantees between
// those reads, and a read that takes part in no such order must stay at its exact position (for `small`, every read takes part).
// For `small`, verify makes three concurrent chains of reads (the spec declares no main forms, theme, AI description, personas,
// pages or command states, so no other check reads the app's rows or components):
//   - the table check: the table list, then that table's columns (the columns are looked up in the list);
//   - the app's table membership: the app row, the component table's set name, its table components, then the id of each listed
//     table and of the `entity` table it asks for last;
//   - the sitemap: the app row, its sitemap component, the sitemap table's set name, then the sitemap row.
// Both app chains ask for the app row. The first time a table is read goes alone and later reads of that table wait for its
// answer (the plugin's engine/verify/single-flight-reads.js), and the SDK resolves a table's set name before that first read. So
// the app table's set name comes before the first app row, the first app row before the second, and the component table's set
// name follows the first app row. The second app row belongs to whichever chain asked second and comes before that chain's
// component read; which chain that is varies, so the second app row only has to precede the later of the two component reads.
const API = '/api/data/v9.0/';
const COMPONENTS = `${API}appmodulecomponents?$select=objectid%2Ccomponenttype&$filter=_appmoduleidunique_value%20eq%20<appmoduleidunique:contoso_memoryreview>%20and%20componenttype%20eq%20`;
const VERIFY_READS = [
  ['app set', `${API}EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName`],
  ['table list', `${API}EntityDefinitions?$select=LogicalName%2CSchemaName%2CEntitySetName%2CDisplayName%2CIsCustomEntity`],
  ['app', `${API}appmodules?$select=appmoduleid%2Cappmoduleidunique&$filter=uniquename%20eq%20%27contoso_memoryreview%27&$top=1`, 2],
  ['columns', `${API}EntityDefinitions(LogicalName='contoso_project')/Attributes?$select=LogicalName%2CSchemaName%2CDisplayName%2CAttributeType%2CIsCustomAttribute`],
  ['component set', `${API}EntityDefinitions(LogicalName='appmodulecomponent')?$select=EntitySetName`],
  ['table components', `${COMPONENTS}1`],
  ['project id', `${API}EntityDefinitions(LogicalName='contoso_project')?$select=MetadataId`],
  ['entity id', `${API}EntityDefinitions(LogicalName='entity')?$select=MetadataId`],
  ['sitemap component', `${COMPONENTS}62&$top=1`],
  ['sitemap set', `${API}EntityDefinitions(LogicalName='sitemap')?$select=EntitySetName`],
  ['sitemap', `${API}sitemaps?$select=sitemapxml&$filter=sitemapid%20eq%20<sitemapid:Memory Review>&$top=1`],
].map(([name, url, count = 1]) => ({ name, url, count }));
// Each pair is [earlier, later]; `app #2` must come before the later of the two component reads, which `beforeLater` states.
const VERIFY_ORDER = {
  before: [
    ['table list', 'columns'],
    ['app set', 'app #1'], ['app #1', 'app #2'],
    ['app #1', 'component set'], ['component set', 'table components'], ['table components', 'project id'], ['project id', 'entity id'],
    ['component set', 'sitemap component'], ['sitemap component', 'sitemap set'], ['sitemap set', 'sitemap'],
  ],
  beforeLater: [['app #2', ['table components', 'sitemap component']]],
};
const WIRE = 'physical wire, in order within each read';

// Key order is not part of a request, so sort it away before two requests are compared as text.
const canonical = (value) => JSON.stringify(value, (key, item) => (item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  : item));

function verifyPositions(wire, side, reads) {
  const at = new Map();
  wire.forEach((request, i) => {
    const matches = reads.filter((read) => request.method === 'GET' && request.url === read.url);
    assert.ok(matches.length > 0, `${WIRE}: ${side} request ${i} (${request.method} ${request.url}) is not a read verify is known to make`);
    assert.equal(matches.length, 1, `${WIRE}: ${side} request ${i} (${request.url}) matches more than one known read`);
    const { name, count } = matches[0];
    const seen = [...at.keys()].filter((key) => key === name || key.startsWith(`${name} #`)).length;
    assert.ok(seen < count, `${WIRE}: ${side} makes the '${name}' read more than ${count} time(s)`);
    at.set(count === 1 ? name : `${name} #${seen + 1}`, i);
  });
  for (const { name, count } of reads) {
    for (let n = 1; n <= count; n += 1) {
      assert.ok(at.has(count === 1 ? name : `${name} #${n}`), `${WIRE}: ${side} does not make the '${name}' read ${count} time(s)`);
    }
  }
  return at;
}

function assertSameVerifyWire(actual, expected, reads = VERIFY_READS) {
  assert.deepEqual(actual.map(canonical).sort(), expected.map(canonical).sort(), `${WIRE}: the same requests on both sides`);
  const sides = [['actual', verifyPositions(actual, 'actual', reads)], ['expected', verifyPositions(expected, 'expected', reads)]];
  for (const [side, at] of sides) {
    for (const [earlier, later] of VERIFY_ORDER.before) {
      assert.ok(at.get(earlier) < at.get(later), `${WIRE}: ${side} reads '${later}' before '${earlier}'`);
    }
    for (const [earlier, laters] of VERIFY_ORDER.beforeLater) {
      assert.ok(at.get(earlier) < Math.max(...laters.map((later) => at.get(later))), `${WIRE}: ${side} reads '${earlier}' after both '${laters.join("' and '")}'`);
    }
  }
  const ordered = new Set([...VERIFY_ORDER.before.flat(), ...VERIFY_ORDER.beforeLater.flat(2)]);
  for (const [name, i] of sides[1][1]) {
    if (!ordered.has(name)) assert.equal(sides[0][1].get(name), i, `${WIRE}: '${name}' is not at its fixed position ${i}`);
  }
}

function assertSameWire(actual, expected, command) {
  if (command === 'verify') {
    assertSameVerifyWire(actual, expected);
    return;
  }
  assert.deepEqual(wireOrder(actual), wireOrder(expected), WIRE);
}

async function sameAsParent(t, run, parent, command) {
  success(parent);
  await t.test('physical wire, in order within each read', () => {
    assertSameWire(run.inspected.wire, parent.inspected.wire, command);
  });
  for (const [key, description] of [
    ['output', 'CLI output bytes'],
    ['modules', 'module counts'],
    ['workspace', 'workspace file bytes'],
  ]) {
    await t.test(description, () => assert.deepEqual(run.inspected[key], parent.inspected[key], description));
  }
  t.diagnostic(`${run.requests} requests, ${run.inspected.modules.join('/')} loaded modules, ${Object.keys(run.inspected.workspace).length} changed files`);
}

test('download floors: three complete typed reads', { timeout: TIMEOUT }, async (t) => {
  const root = makeTempDir('df-');
  const whole = await observeRun(SMALL, root);
  const paged = await observeRun(PAGED, root);
  success(whole);
  success(paged);
  onlyGets(whole, 58);
  await t.test('86 GETs, including the optional read and nine continuations of each projection', () => {
    onlyGets(paged, 58 + 1 + 27);
    assert.equal(paged.inspected.wire.filter(({ url }) => NAMED_OPTION.test(url)).length, 1, 'one optional request before falling back');
    assert.deepEqual(paged.split, [1, 1, 1]);
    for (const { pattern } of TYPED) {
      const pages = paged.inspected.wire.flatMap(({ url }) => pattern.test(url.replace(CONTINUATION, '')) ? [Number(CONTINUATION.exec(url)?.[1] || 1)] : []);
      assert.deepEqual(pages, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], String(pattern));
    }
  });
  await t.test('the authored Notes option on the last page is kept', () => {
    const column = JSON.parse(paged.inspected.spec).entities[0].columns.find((item) => item.schemaName === 'contoso_notes');
    assert.equal(column?.maxLength, OPTION_LENGTH, 'the last page supplies the Notes length');
  });
  await t.test('complete output and files agree with the whole responses', () => {
    for (const key of ['output', 'spec', 'workspace']) assert.deepEqual(paged.inspected[key], whole.inspected[key], key);
  });
  await t.test('concurrent continuations may swap each other, not the option read', () => {
    const wire = paged.inspected.wire;
    const last = TYPED.slice(0, 2).map(({ pattern }) => wire.find(({ url }) =>
      CONTINUATION.exec(url)?.[1] === '10' && pattern.test(url.replace(CONTINUATION, ''))));
    const option = wire.find(({ url }) => TYPED[2].pattern.test(url));
    assert.ok(last.every(Boolean) && option, 'the wire includes both final continuations and the option request');
    assertSameWire([last[1], last[0], option], [...last, option], PAGED.command);

    const moved = wire.slice();
    const at = moved.indexOf(last[0]);
    assert.ok(at < moved.indexOf(option), 'the length pager finishes before the option read');
    moved.splice(at, 1);
    moved.splice(moved.indexOf(option) + 1, 0, last[0]);
    assert.throws(() => assertSameWire(moved, wire, PAGED.command), /physical wire, in order within each read/);
  });
  await t.test('parent comparison (paged download)', { skip: !PARENT }, async (parentTest) => {
    await sameAsParent(parentTest, paged, await observeRun(PAGED, root, PARENT), PAGED.command);
  });
});

test('download floors: verify reads of different checks may interleave, not reorder within a check', () => {
  const read = (name, changes = {}) => ({
    method: 'GET',
    url: VERIFY_READS.find((known) => known.name === name).url,
    headers: { accept: 'application/json', host: 'contoso.crm.dynamics.com' },
    body: '',
    complete: true,
    answered: name === 'entity id' ? 404 : 200,
    ...changes,
  });
  const wire = (names) => names.map((name) => read(name));
  // The two orders verify was seen to send for `small`: the second app row before or after the table components and project id.
  const first = wire(['app set', 'table list', 'app', 'columns', 'component set', 'app', 'table components', 'project id',
    'sitemap component', 'entity id', 'sitemap set', 'sitemap']);
  const second = wire(['app set', 'table list', 'app', 'columns', 'component set', 'table components', 'project id', 'app',
    'entity id', 'sitemap component', 'sitemap set', 'sitemap']);
  assertSameWire(second, first, 'verify');
  assertSameWire(first, second, 'verify');
  const moved = (from, to) => {
    const names = first.map((request) => VERIFY_READS.find((known) => known.url === request.url).name);
    const [name] = names.splice(from, 1);
    names.splice(to, 0, name);
    return wire(names);
  };
  const rejects = (actual, reason, expected = first, reads) => assert.throws(
    () => (reads ? assertSameVerifyWire(actual, expected, reads) : assertSameWire(actual, expected, 'verify')),
    (error) => error.message.startsWith(WIRE) && reason.test(error.message));

  // Order inside one chain: the entity id after the project id, and the columns after the table list.
  rejects(moved(9, 7), /reads 'entity id' before 'project id'/);
  rejects(moved(1, 3), /reads 'columns' before 'table list'/);
  // A read moved ahead of the read it depends on in another chain: the second app row after both component reads.
  rejects(moved(5, 8), /reads 'app #2' after both/);
  // A changed, a missing and an extra request; the same unknown request on both sides is not sorted away either.
  rejects(first.map((request, i) => (i === 11 ? read('sitemap', { answered: 500 }) : request)), /the same requests/);
  rejects(first.slice(0, -1), /the same requests/);
  rejects([...first, read('project id')], /the same requests/);
  rejects([...first, read('project id')], /'project id' read more than 1/, [...second, read('project id')]);
  const unknown = { ...read('sitemap'), url: `${API}WhoAmI` };
  rejects([...first, unknown], /is not a read verify is known to make/, [...second, unknown]);
  // A read in no chain keeps its exact position; `small` has none, so name one for this control only.
  const fixed = [...VERIFY_READS, { name: 'fixed', url: unknown.url, count: 1 }];
  assertSameVerifyWire([...second.slice(0, 4), unknown, ...second.slice(4)], [...first.slice(0, 4), unknown, ...first.slice(4)], fixed);
  rejects([...second.slice(0, 8), unknown, ...second.slice(8)], /'fixed' is not at its fixed position 4/,
    [...first.slice(0, 4), unknown, ...first.slice(4)], fixed);
});

for (const row of [SMALL, VERIFY]) {
  test(`download floors: parent comparison (${row.command} small)`, { skip: !PARENT, timeout: TIMEOUT }, async (t) => {
    const root = makeTempDir('df-');
    const run = await observeRun(row, root);
    success(run);
    onlyGets(run, row === SMALL ? 58 : 9);
    await sameAsParent(t, run, await observeRun(row, root, PARENT), row.command);
  });
}

async function measureRow(row, root, { plugin, budget, traceGc, countModules, nodeFlags } = {}) {
  const result = await measure({
    command: row.command, input: row.input, plugin, budget, traceGc, root,
    answer: row.paged ? downloadAnswer(true).answer : null,
    ...(nodeFlags ? { nodeFlags } : {}),
    ...(countModules ? { ...moduleCapture, inspect: ({ run }) => moduleCounts(run)[0] } : {}),
  });
  return countModules ? { ...result, modules: result.inspected } : result;
}

const median = (rows, key) => {
  const values = rows.map((row) => row[key]).sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
};
const METRICS = ['peakMiB', 'rssMiB', 'seconds'];
async function defaultHeap(row, root, reference, { trials = 5, traceGc = true, keys = METRICS } = {}) {
  const count = Number(process.env.DOWNLOAD_FLOORS_TRIALS || trials);
  assert.ok(Number.isInteger(count) && count > 0, 'use a positive number of trials');
  const current = [];
  const control = [];
  const options = { traceGc, countModules: keys.includes('modules') };
  for (let i = 0; i < count; i += 1) {
    if (reference && i % 2 === 0) control.push(await measureRow(row, root, { ...options, plugin: reference }));
    current.push(await measureRow(row, root, options));
    if (reference && i % 2 === 1) control.push(await measureRow(row, root, { ...options, plugin: reference }));
  }
  for (const run of [...current, ...control]) success(run);
  const summary = (runs) => Object.fromEntries([...keys, 'requests', 'writes'].map((key) => [key, median(runs, key)]));
  return { current: summary(current), control: reference && summary(control), runs: current, controlRuns: control };
}

function ceiling(actual, limit, label) {
  assert.ok(Number.isFinite(actual) && Number.isFinite(limit) && actual <= limit, `${label}: ${actual} exceeds ${limit}`);
}

async function ceilings(t, limits) {
  for (const [label, actual, limit] of limits) if (!HOSTED || !QUIET_MACHINE_ONLY.test(label)) await t.test(label, () => ceiling(actual, limit, label));
}

test('download floors quiet: ten pages', { skip: !QUIET, timeout: TIMEOUT }, async (t) => {
  const { current, runs } = await defaultHeap(PAGED, makeTempDir('df-'));
  t.diagnostic(JSON.stringify(current));
  for (const run of runs) {
    assert.equal(run.requests, 86);
    assert.equal(run.writes, 0);
  }
  await ceilings(t, [['ten-page peak MiB', current.peakMiB, 36], ['ten-page wall seconds', current.seconds, 1.0]]);
});

const SMALL_BUDGETS = [...Array.from({ length: 13 }, (_, i) => 16 + 2 * i), 48, 64];

async function firstPassing(row, root, budgets, check) {
  // A ladder measures capacity, not peak. GC trace lines can straddle the CLI's JSON at the heap limit.
  for (const budget of budgets) {
    const run = await measureRow(row, root, { budget, traceGc: false });
    if (run.status !== 0) {
      assert.match(run.stderr, /(?:heap out of memory|Reached heap limit)/i, `unexpected exit at ${budget} MiB: ${run.stderr.slice(-1000)}`);
      continue;
    }
    success(run);
    check(run, budget);
    return budget;
  }
  return Infinity;
}

async function smallest(row, root, requests) {
  const complete = await measureRow(row, root, { traceGc: false });
  success(complete);
  assert.equal(complete.requests, requests);
  assert.equal(complete.writes, 0);
  // Continue beyond the ceiling when it misses, so the report can say what did pass.
  return firstPassing(row, root, SMALL_BUDGETS, (run, budget) => {
    assert.equal(run.requests, complete.requests, `${budget} MiB must perform the complete read`);
    assert.equal(run.writes, complete.writes);
    assert.equal(run.stdout, complete.stdout, `${budget} MiB must produce the complete output`);
    assert.equal(run.stderr, complete.stderr, `${budget} MiB must produce the complete diagnostics`);
  });
}

// `margin`: how many MiB above the release's peak this checkout's may be (cli/dispatcher-freeze.test.js PLAN_GATE says why there is
// one). Over 30 runs of one tree on Node 26 a download's peak differed by 1.2 MiB and a verify's by 0.6; 2.31.0 went 17 and 3 below 2.30.0.
// What is compared is steadyPeak, the second lowest of seven, never the median: a download's runs fall into two groups, 28.6 to 30.1 MiB and 33.1 to 33.2, and nothing lies between them. In the high one a scavenge comes just
// before the mark-compact instead of after it, so one fewer follows, and the run ends with 9.9 MiB nobody has collected instead of 5.5 to 6.8; what the last scavenge left is the same. Measured over 69 runs of 2.32.0 and
// 69 of 2.31.1 (high: 3 and 4; on four processors 3 and 1 of 22): a median of five was high about once in fifty jobs, with nothing grown. Six high runs of seven are less than one in ten thousand.
const SAMPLES_PER_ROW = 7;
const HELD = 48;
const peaksOf = (runs) => runs.map((run) => run.peakMiB);
const grewBeyond = (current, release, margin) => steadyPeak(peaksOf(current)) > steadyPeak(peaksOf(release)) + margin;
for (const [row, peak, rung, requests, margin] of [[SMALL, 32, 28, 58, 3], [VERIFY, 25, 20, 9, 2]]) {
  test(`download floors quiet: ${row.command} small`, { skip: !QUIET, timeout: TIMEOUT }, async (t) => {
    assert.ok(RELEASE, `model-apps ${RELEASES[0].version} is not here to compare with: fetch its commit (${RELEASES[0].commit}) or name its plugins/model-apps folder in DOWNLOAD_FLOORS_RELEASE_PLUGIN`);
    const root = makeTempDir('df-');
    const { current, control, runs, controlRuns } = await defaultHeap(row, root, RELEASE, { trials: SAMPLES_PER_ROW });
    t.diagnostic(JSON.stringify({ current, release: control }));
    t.diagnostic(`peak MiB of each run: ${peaksOf(runs).join('; ')} (second lowest ${steadyPeak(peaksOf(runs))}); release: ${peaksOf(controlRuns).join('; ')} (second lowest ${steadyPeak(peaksOf(controlRuns))})`);
    for (const run of runs) {
      assert.equal(run.requests, requests);
      assert.equal(run.writes, 0);
    }
    // The verify's bound, 20 MiB, is the smallest heap it finishes in on most tries and one rung too small on the others, so a hosted run
    // would fail by chance; the download's leaves two rungs or more.
    const rungs = HOSTED && row === VERIFY ? [] : [['smallest passing old-space MiB', await smallest(row, root, requests), rung]];
    for (const [, smallestMiB] of rungs) t.diagnostic(`smallest passing MiB: ${smallestMiB === Infinity ? '>64' : smallestMiB}`);
    await ceilings(t, [
      ['absolute peak MiB', current.peakMiB, peak],
      [`peak MiB within ${margin} of the release's`, steadyPeak(peaksOf(runs)), steadyPeak(peaksOf(controlRuns)) + margin],
      ['wall seconds no slower than release', current.seconds, control.seconds],
      ...rungs,
    ]);
    if (row !== SMALL) return;
    // The comparison is worth nothing if it misses what it is for. The same command, holding 3 MiB more from its start to its end, must fail it.
    await t.test(`a growth of ${margin} MiB would fail it`, async () => {
      const plant = path.join(root, 'holds-more.js');
      // `HELD` arrays of 8,192 numbers that are no small integers, 8 bytes each: 3.0 MiB of the JS heap after a full collection, measured.
      fs.writeFileSync(plant, 'globalThis.heldForTheMeasure = Array.from({ length: HELD }, () => new Array(8192).fill(0.5));'.replace('HELD', String(HELD)));
      const grown = [];
      for (let i = 0; i < SAMPLES_PER_ROW; i += 1) grown.push(await measureRow(row, root, { traceGc: true, nodeFlags: ['--require', plant] }));
      for (const run of grown) success(run);
      t.diagnostic(`peak MiB of each run that holds ${margin} MiB more: ${peaksOf(grown).join('; ')} (second lowest ${steadyPeak(peaksOf(grown))})`);
      assert.ok(grewBeyond(grown, controlRuns, margin));
    });
  });
}

test('the peak comparison of a download: the high group decides nothing, and a growth of 3 MiB fails it in either group', () => {
  const of = (...peaks) => peaks.map((peakMiB) => ({ peakMiB }));
  const release = of(28.7, 28.8, 29.6, 28.7, 33.1, 28.9, 28.8);
  const high = of(33.2, 29.8, 33.2, 33.2, 28.8, 33.1, 29.7); // four of seven: the median is high
  assert.equal(grewBeyond(high, release, 3), false);
  assert.equal(grewBeyond(high.map(({ peakMiB }) => ({ peakMiB: peakMiB + 3 })), release, 3), true);
  assert.equal(grewBeyond(of(29.8, 29.8, 29.7, 29.8, 30, 30, 20), release, 3), false, 'a run far too low');
  assert.equal(grewBeyond(of(32.8, 32.8, 32.7, 32.8, 33, 33, 20), release, 3), true, 'nor does it hide a growth');
});

// Only add a capacity ceiling or a traffic comparison where that row has that reference measure.
for (const row of [
  { command: 'dry', input: 'small', capacity: 32 },
  { command: 'dry', input: 'r220', capacity: 80 },
  { command: 'dry', input: 'wide', capacity: 48 },
  { command: 'dry', input: 'pages' },
  { command: 'tdplan', input: 'wide', traffic: ['requests'] },
  { command: 'again', input: 'pages', traffic: ['requests', 'writes'], capacity: 96 },
  // Wide verify includes a full wide apply as setup. Like the cold wide apply, measure it once per tree.
  { command: 'verify', input: 'wide', trials: 1, traffic: ['requests'] },
  { command: 'cold', input: 'wide', trials: 1, traffic: ['requests', 'writes'] },
]) {
  const { command, input, trials, traffic = [], capacity } = row;
  test(`download floors quiet: reference ${command} ${input}`, { skip: !QUIET && !(TRAFFIC_ONLY && traffic.length), timeout: TIMEOUT }, async (t) => {
    assert.ok(REFERENCE, 'set DOWNLOAD_FLOORS_REFERENCE_PLUGIN to the performance reference plugin directory');
    const root = makeTempDir('df-');
    const { current, control, runs, controlRuns } = await defaultHeap(row, root, REFERENCE,
      TRAFFIC_ONLY ? { trials: 1, traceGc: false, keys: [] } : { trials });
    t.diagnostic(JSON.stringify({ current, reference: control }));
    for (const key of traffic) {
      await t.test(`${key} match reference exactly`, () => {
        const expected = controlRuns[0][key];
        assert.ok(Number.isSafeInteger(expected) && expected >= 0, `the reference measured ${key}`);
        for (const run of [...controlRuns, ...runs]) assert.equal(run[key], expected, `${key} match reference exactly`);
      });
    }
    if (TRAFFIC_ONLY) return;
    await ceilings(t, METRICS.map((key) => [key, current[key], control[key]]));
    if (capacity !== undefined) {
      await t.test('smallest passing old-space MiB no worse than reference', async (rung) => {
        const budgets = [...(command === 'again' ? [64] : SMALL_BUDGETS), 80, 96, 128, 192];
        const smallestMiB = await firstPassing(row, root, budgets, (run, budget) => {
          for (const key of ['requests', 'writes']) assert.equal(run[key], runs[0][key], `${budget} MiB: complete ${key}`);
        });
        rung.diagnostic(`smallest passing MiB: ${smallestMiB === Infinity ? '>192' : smallestMiB}`);
        ceiling(smallestMiB, capacity, 'smallest passing old-space MiB no worse than reference');
      });
    }
  });
}

test('download floors quiet: reference dry startup', { skip: !QUIET, timeout: TIMEOUT }, async (t) => {
  assert.ok(REFERENCE, 'set DOWNLOAD_FLOORS_REFERENCE_PLUGIN to the performance reference plugin directory');
  // A trace line would be counted as first output before the command printed its own.
  const { current, control } = await defaultHeap({ command: 'dry', input: 'small' }, makeTempDir('df-'), REFERENCE,
    { traceGc: false, trials: 10, keys: ['firstOutputMs', 'modules'] });
  t.diagnostic(JSON.stringify({ current, reference: control }));
  await ceilings(t, [
    ['first output milliseconds', current.firstOutputMs, control.firstOutputMs],
    ['loaded modules', current.modules, control.modules],
  ]);
});

test('download floors quiet: ten-table request report', { skip: !QUIET, timeout: TIMEOUT }, async (t) => {
  const command = {
    ...COMMANDS.download,
    name: 'download-ten',
    setup: {
      ...COMMANDS.cold,
      args(run) {
        const file = path.join(run, 'app', 'app-spec.json');
        const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
        const table = spec.entities[0];
        spec.entities = Array.from({ length: 10 }, (_, i) => ({
          ...table, schemaName: `${table.schemaName}${i}`, displayName: `${table.displayName} ${i}`, pluralName: `${table.pluralName} ${i}`,
        }));
        spec.appShell.areas[0].groups[0].subAreas = spec.entities.map(({ schemaName, pluralName }) => ({ entity: schemaName, title: pluralName }));
        fs.writeFileSync(file, JSON.stringify(spec));
        return COMMANDS.cold.args(run);
      },
    },
  };
  const wire = [];
  const result = await measure({
    command, input: 'small', root: makeTempDir('df-'),
    observe: (arrival) => wire.push(arrival.method),
    inspect: ({ run }) => JSON.parse(fs.readFileSync(path.join(run, 'out', 'app-spec.json'), 'utf8')).entities.length,
  });
  success(result);
  assert.equal(result.inspected, 10);
  assert.deepEqual(wire, Array(result.requests).fill('GET'));
  assert.equal(result.writes, 0);
  t.diagnostic(`${result.inspected} tables, ${result.requests} GETs, ${result.writes} writes`);
});
