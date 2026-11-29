'use strict';
// The recording comparison (helpers/recording-compare.js): the proof, when the vendored SDK bundle is replaced, that every stored
// recording still sends the same writes and only listed reads. These tests hold it to that on today's recordings as they are stored:
// each set compared with itself shows nothing, a newer bundle's harmless shifts (more minted ids, more workspace files) show nothing,
// and every mutation that IS a behaviour change — a write reordered, changed, removed or added, a batch part changed, a read no class
// lists, an exit changed — shows as a difference naming its scenario.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const compare = require('./helpers/recording-compare.js');
const { READ_CLASSES, SEEN, TO_CONFIRM } = require('./helpers/recording-read-classes.js');
const { recordingsDir, recordingsSkip } = require('./helpers/recordings-dir.js');
const { linesOf } = require('./helpers/route-oracle-kit.js');
const { removeTreeSync } = require('./helpers/remove-tree.js');

const skip = recordingsSkip('route-oracle') || recordingsSkip('download-oracle') || recordingsSkip('schedule-replay');
const CLI = path.join(__dirname, 'helpers', 'recording-compare.js');
const clone = (value) => JSON.parse(JSON.stringify(value));
// A recording's text as the comparison reads it: a checkout may give it CRLF line ends.
const text = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n');
const kinds = (result) => result.differences.map((d) => `${d.kind}:${d.change}`);

function tempDir(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `recording-compare-${name}-`));
  t.after(() => removeTreeSync(dir));
  return dir;
}

// One real build recording with writes, a batch among them, a business process flow read and an exit: every mutation below has
// something to act on.
const ROUTE_SCENARIO = 'bpf-new';
const routeLines = () => linesOf(path.join(recordingsDir('route-oracle'), 'build'), ROUTE_SCENARIO);
const routeCompare = (base, tip, scenario = `build/${ROUTE_SCENARIO}`) =>
  compare.compareScenario(compare.projectRoute(base), compare.projectRoute(tip), { where: `route/${scenario}`, scenario });
const sendsOf = (lines) => lines.filter((l) => l.ev === 'send');
const writesOf = (lines) => sendsOf(lines).filter((l) => l.method !== 'GET');
const MINTED = /dec0de00-0000-4000-8000-([0-9a-f]{12})/g;
const shiftMinted = (lines, by) => JSON.parse(JSON.stringify(lines).replace(MINTED, (_, n) => `dec0de00-0000-4000-8000-${(parseInt(n, 16) + by).toString(16).padStart(12, '0')}`));
// A read appended to a route recording, shaped as the recorder writes a send.
const routeRead = (url) => ({ ev: 'send', op: `GET ${url}`, call: 1, attempt: 1, offer: 1, method: 'GET', url, headers: [['Accept', 'string', 'application/json']], policy: {}, body: null });
const ORG = 'https://contoso.crm.dynamics.com/api/data/v9.0';

test('today\'s recordings compared with themselves show no difference, in every set, and every send is projected', { skip }, () => {
  const expected = { route: 102, download: 67, replay: 31, 'teardown-plan': 32 };
  for (const set of compare.SETS) {
    const result = compare.compareSets(set, { base: compare.defaultDir(set), tip: compare.defaultDir(set) });
    assert.equal(result.scenarios, expected[set], `${set}: every stored scenario is compared`);
    assert.deepEqual(result.differences, [], `${set}: no difference`);
    assert.deepEqual(result.listed, [], `${set}: no listed read`);
  }
  // The route projection holds every send of every recording: none is lost to the read/write split.
  const routes = compare.loadSet('route', compare.defaultDir('route'));
  let sends = 0;
  let projected = 0;
  for (const [name, projection] of routes) {
    const [operation, scenario] = name.split('/');
    sends += sendsOf(linesOf(path.join(recordingsDir('route-oracle'), operation), scenario)).length;
    projected += projection.writes.length + projection.reads.length;
  }
  assert.equal(projected, sends);
  assert.ok(sends > 5000);
});

test('route: more minted ids and more workspace files (what the newer bundle\'s storage adds) are not a difference', { skip }, () => {
  const base = routeLines();
  const tip = shiftMinted(base, 7);
  // Seven more workspace writes at the start, named with the ids the shift skipped: dropped with every other file event.
  const marks = Array.from({ length: 7 }, (_, i) => ({ ev: 'mark', op: 'writeFile', path: `<run>/app/.maker-workspace/.tmp-dec0de00-0000-4000-8000-${(i + 1).toString(16).padStart(12, '0')}` }));
  tip.splice(1, 0, ...marks);
  tip.push({ ev: 'file', path: '<run>/app/.maker-workspace/.metadata/form/x.baseline.json', text: '{}' });
  assert.notDeepEqual(writesOf(tip).map((w) => w.url), writesOf(base).map((w) => w.url), 'the shift reaches the wire');
  const result = routeCompare(base, tip);
  assert.deepEqual(result.differences, []);
});

test('route: a reordered write, a changed batch part, a removed write, a changed header and a changed exit are each a difference', { skip }, () => {
  const base = routeLines();
  const writeAt = (lines, i) => lines.indexOf(writesOf(lines)[i]);

  const reordered = clone(base);
  const [a, b] = [writeAt(reordered, 0), writeAt(reordered, 1)];
  [reordered[a], reordered[b]] = [reordered[b], reordered[a]];
  assert.ok(kinds(routeCompare(base, reordered)).includes('write:removed'), 'reordered write');

  const batchPart = clone(base);
  const batch = writesOf(batchPart).find((w) => /\$batch$/.test(w.url));
  assert.ok(batch && /Content-ID: 1/.test(batch.body.text));
  batch.body.text = batch.body.text.replace('"@odata.type"', '"@odata.typx"');
  assert.deepEqual(kinds(routeCompare(base, batchPart)), ['write:changed'], 'changed batch part');

  const removed = clone(base);
  removed.splice(writeAt(removed, 2), 1);
  assert.deepEqual(kinds(routeCompare(base, removed)), ['write:removed'], 'removed write');

  const added = clone(base);
  added.splice(writeAt(added, 2), 0, clone(writesOf(added)[2]));
  assert.deepEqual(kinds(routeCompare(base, added)), ['write:added'], 'added write');

  const header = clone(base);
  writesOf(header)[0].headers.push(['If-Match', 'string', '*']);
  assert.deepEqual(kinds(routeCompare(base, header)), ['write:changed'], 'changed header');

  const exit = clone(base);
  exit.find((l) => l.ev === 'exit').code = 1;
  assert.deepEqual(kinds(routeCompare(base, exit)), ['exit:changed'], 'changed exit');
});

test('route: a write that names another minted row is a difference, though ids are relabelled', { skip }, () => {
  const base = routeLines();
  const tip = clone(base);
  const named = writesOf(tip).filter((w) => MINTED.test(w.url) && !(MINTED.lastIndex = 0));
  assert.ok(named.length >= 1, 'a write names a minted row in its URL');
  named[named.length - 1].url = named[named.length - 1].url.replace(MINTED, 'dec0de00-0000-4000-8000-0000000fffff');
  assert.deepEqual(kinds(routeCompare(base, tip)), ['write:changed']);
});

test('route: an added or removed read is a difference unless a class lists it, for that change and in that place', { skip }, () => {
  const base = routeLines();
  const formId = writesOf(base).map((w) => /dec0de00-0000-4000-8000-[0-9a-f]{12}/.exec(w.url)).find(Boolean)[0];

  const unlisted = clone(base);
  unlisted.push(routeRead(`${ORG}/contoso_tasks?$select=contoso_name`));
  assert.deepEqual(kinds(routeCompare(base, unlisted)), ['read:added'], 'unlisted read');

  const listed = clone(base);
  listed.splice(listed.indexOf(writesOf(listed)[3]), 0, routeRead(`${ORG}/systemforms(${formId})?$select=formid`));
  const ok = routeCompare(base, listed);
  assert.deepEqual(ok.differences, []);
  assert.deepEqual(ok.listed.map((l) => `${l.class}:${l.change}`), ['form-row-probe:added']);

  // The class lists the read as added: the same read REMOVED is not listed.
  assert.deepEqual(kinds(routeCompare(listed, base)), ['read:removed'], 'a listed read in the other direction');

  // The attribute-type reads are listed for downloads and replays only.
  const elsewhere = clone(base);
  elsewhere.push(routeRead(`${ORG}/EntityDefinitions(LogicalName='contoso_task')/Attributes/Microsoft.Dynamics.CRM.MemoAttributeMetadata?$select=LogicalName`));
  assert.deepEqual(kinds(routeCompare(base, elsewhere)), ['read:added'], 'a listed read outside its place');

  const dropped = clone(base);
  dropped.splice(dropped.indexOf(sendsOf(dropped).find((s) => s.method === 'GET')), 1);
  assert.deepEqual(kinds(routeCompare(base, dropped)), ['read:removed'], 'removed read');

  // A read whose headers change is the read removed and another added (a read no class lists, so neither half is excused).
  const header = clone(base);
  sendsOf(header).find((s) => s.method === 'GET' && /\/EntityDefinitions\(LogicalName='solution'\)/.test(s.url)).headers.push(['Prefer', 'string', 'odata.include-annotations="*"']);
  assert.deepEqual(kinds(routeCompare(base, header)).sort(), ['read:added', 'read:removed']);
});

test('route: a read whose $select gains exactly a class\'s columns is listed; other columns are not', { skip }, () => {
  const base = routeLines();
  const bpf = sendsOf(base).find((s) => /\/workflows\?\$select=workflowid&\$filter=category%20eq%204/.test(s.url));
  assert.ok(bpf, 'the recording reads its business process flow');
  const widen = (columns) => {
    const tip = clone(base);
    const read = sendsOf(tip).find((s) => s.url === bpf.url);
    read.url = read.url.replace('$select=workflowid', `$select=workflowid%2C${columns}`);
    return routeCompare(base, tip);
  };
  const ok = widen('statecode%2Cuniquename');
  assert.deepEqual(ok.differences, []);
  assert.deepEqual(ok.listed.map((l) => `${l.class}:${l.change}`), ['process-flow-state:widened']);
  assert.deepEqual(kinds(widen('statecode%2Cname')).sort(), ['read:added', 'read:removed']);
});

test('download and teardown-plan: seeded ids shifted are no difference; an unlisted read, a header or an exit change is', { skip }, () => {
  const record = JSON.parse(fs.readFileSync(path.join(compare.defaultDir('download'), 'bare.json'), 'utf8'));
  const cmp = (base, tip, where = 'download/bare') => compare.compareScenario(compare.projectRecord(base), compare.projectRecord(tip), { where, scenario: 'bare' });
  const SEEDED = /00000000-0000-4000-8000-([0-9a-f]{12})/g;
  const shifted = JSON.parse(JSON.stringify(record).replace(SEEDED, (_, n) => `00000000-0000-4000-8000-${(parseInt(n, 16) + 3).toString(16).padStart(12, '0')}`));
  assert.ok(record.requests.some((r) => SEEDED.test(r) && !(SEEDED.lastIndex = 0)), 'the record\'s requests name seeded ids');
  assert.deepEqual(cmp(record, shifted).differences, []);

  const unlisted = clone(record);
  unlisted.requests.push(`GET ${ORG}/contoso_tasks?$select=contoso_name [h1]`);
  assert.deepEqual(kinds(cmp(record, unlisted)), ['read:added']);

  const perType = clone(record);
  perType.requests.push(`GET ${ORG}/EntityDefinitions(LogicalName='contoso_task')/Attributes/Microsoft.Dynamics.CRM.MemoAttributeMetadata?$select=LogicalName,MaxLength [h1]`);
  assert.deepEqual(cmp(record, perType).listed.map((l) => l.class), ['attribute-type-read']);
  assert.deepEqual(cmp(record, perType).differences, []);

  const header = clone(record);
  header.headerSets.h1 = [...header.headerSets.h1, 'Prefer: return=minimal'];
  assert.ok(kinds(cmp(record, header)).includes('read:added'));

  const exit = { ...clone(record), exit: 1 };
  assert.deepEqual(kinds(cmp(record, exit)), ['exit:changed']);

  const plan = JSON.parse(fs.readFileSync(path.join(compare.defaultDir('teardown-plan'), 'pages.json'), 'utf8'));
  assert.deepEqual(kinds(compare.compareScenario(compare.projectRecord(plan), compare.projectRecord({ ...clone(plan), exit: 2 }), { where: 'teardown-plan/pages', scenario: 'pages' })), ['exit:changed']);
  const pin = JSON.parse(fs.readFileSync(path.join(compare.defaultDir('teardown-plan'), 'pages.approved.json'), 'utf8'));
  const changedPin = { ...clone(pin), differences: [...pin.differences, 'refused'] };
  assert.deepEqual(kinds(compare.compareScenario(compare.projectPin(pin), compare.projectPin(changedPin), { where: 'teardown-plan/pages.approved', scenario: 'pages.approved' })), ['pin:changed']);
  // The pin's digest is of a record derived from the goldens, which are compared themselves: it alone is not a difference.
  assert.deepEqual(compare.compareScenario(compare.projectPin(pin), compare.projectPin({ ...pin, recordSha256: '0'.repeat(64) }), { where: 'teardown-plan/pages.approved', scenario: 'pages.approved' }).differences, []);
});

test('replay: a write reordered or changed, an unlisted read or a changed end is a difference; a shifted mint numbering is not', { skip }, () => {
  const dir = compare.defaultDir('replay');
  const trace = text(dir, 'build.in-order.trace.txt');
  const schedule = text(dir, 'build.in-order.schedule.txt');
  const cmp = (t, s = schedule) => compare.compareScenario(compare.projectTrace(trace, schedule), compare.projectTrace(t, s), { where: 'replay/build.in-order', scenario: 'build.in-order' });
  const lines = trace.split('\n');
  const writeIdx = lines.map((l, i) => (/^s\d+ (POST|PATCH|PUT|DELETE) /.test(l) ? i : -1)).filter((i) => i >= 0);

  const reordered = [...lines];
  [reordered[writeIdx[0]], reordered[writeIdx[1]]] = [reordered[writeIdx[1]], reordered[writeIdx[0]]];
  assert.ok(kinds(cmp(reordered.join('\n'))).includes('write:removed'), 'reordered write');

  // A body digest changed in the trace alone, with the mint numbering unchanged: a difference (the schedule's masked digest only
  // stands in when the numbering moved).
  const digest = [...lines];
  digest[writeIdx[0]] = digest[writeIdx[0]].replace(/#[0-9a-f]{12}/, '#000000000000');
  assert.deepEqual(kinds(cmp(digest.join('\n'))), ['write:changed'], 'changed write body');

  // The newer bundle's storage mints more ids: every <newN> moves and every write body naming one digests differently in the trace,
  // while the schedule's digest (every id masked) stays.
  const moved = lines.map((l) => l.replace(/<new(\d+)>/g, (_, n) => `<new${Number(n) + 3}>`)
    .replace(/^(s\d+ (?:POST|PATCH|PUT|DELETE) .*?#)([0-9a-f]{12})/, (m, head, d) => (/<new/.test(m) ? `${head}${d.split('').reverse().join('')}` : m)));
  assert.notEqual(moved.join('\n'), trace);
  assert.deepEqual(cmp(moved.join('\n')).differences, []);
  // ... but a write whose masked body changed too is still a difference.
  const scheduleLines = schedule.split('\n');
  const firstWrite = scheduleLines.findIndex((l) => / (POST|PATCH|PUT|DELETE) /.test(l));
  scheduleLines[firstWrite] = scheduleLines[firstWrite].replace(/#[0-9a-f]{12}/, '#111111111111');
  const movedWrite = moved.map((l, i) => (i === writeIdx[0] ? l.replace(/#[0-9a-f]{12}/, '#222222222222') : l));
  assert.deepEqual(kinds(cmp(movedWrite.join('\n'), scheduleLines.join('\n'))), ['write:changed']);

  const read = [...lines];
  read.splice(writeIdx[0], 0, 's999 GET /contoso_tasks?$select=contoso_name #-');
  assert.deepEqual(kinds(cmp(read.join('\n'))), ['read:added'], 'unlisted read');

  const end = trace.replace(/\nend value ok=true #/, '\nend error BuildHalt phase=pages #');
  assert.deepEqual(kinds(cmp(end)), ['exit:changed'], 'changed end');

  const trail = text(dir, 'theme.trail.txt');
  const trailCmp = (t) => compare.compareScenario(compare.projectTrail(trail), compare.projectTrail(t), { where: 'replay/theme.trail', scenario: 'theme.trail' });
  assert.deepEqual(kinds(trailCmp(trail.replace(/\n {2}1x GET (\S+) -> 200\n/, '\n  2x GET $1 -> 200\n'))), ['read:added'], 'trail: one read more');
  assert.deepEqual(kinds(trailCmp(trail.replace(/(## after the last publish\n)/, '$1  1x PATCH /contoso_tasks(<id>) -> 204\n'))), ['write:added'], 'trail: a write');
  const capture = text(dir, 'theme.capture.txt');
  assert.deepEqual(kinds(compare.compareScenario(compare.projectCapture(capture), compare.projectCapture(capture.replace('"ok": true', '"ok": false')), { where: 'replay/theme.capture', scenario: 'theme.capture' })), ['exit:changed'], 'capture: ok');
});

test('every read class is marked, and each one marked seen is a read of today\'s recordings in its place', { skip }, () => {
  assert.equal(new Set(READ_CLASSES.map((c) => c.name)).size, READ_CLASSES.length, 'class names are unique');
  const reads = [];
  for (const set of compare.SETS) {
    for (const [name, projection] of compare.loadSet(set, compare.defaultDir(set))) reads.push(...projection.reads.map((read) => ({ read, where: `${set}/${name}` })));
  }
  for (const cls of READ_CLASSES) {
    assert.ok([SEEN, TO_CONFIRM].includes(cls.status), `${cls.name}: its status`);
    assert.ok(cls.why && cls.where.length && cls.target instanceof RegExp, `${cls.name}: why, where and target`);
    assert.ok(cls.kind === 'read' ? ['added', 'removed', 'either'].includes(cls.change) : cls.kind === 'widened-select' && cls.columns.length, `${cls.name}: its kind`);
    if (cls.status !== SEEN) continue;
    const hit = reads.find(({ read, where }) => compare.inPlace(cls, where) && cls.target.test(compare.matchText(read)));
    assert.ok(hit, `${cls.name} is marked seen: a read of today's recordings in its place has its spelling`);
  }
});

test('on disk, through the command line: an unchanged copy shows nothing; one removed write fails naming its scenario', { skip }, (t) => {
  const tip = path.join(tempDir(t, 'route'), 'route-oracle');
  fs.cpSync(compare.defaultDir('route'), tip, { recursive: true });
  const run = () => spawnSync(process.execPath, [CLI, 'route', '--tip', tip], { encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1' } });
  const same = run();
  assert.equal(same.status, 0, same.stdout + same.stderr);
  assert.match(same.stdout, /route: 102 scenarios, no difference/);

  const file = path.join(tip, 'build', `${ROUTE_SCENARIO}.jsonl`);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const at = lines.findIndex((l) => l.startsWith('{"ev":"send"') && !l.includes('"method":"GET"'));
  lines.splice(at, 1);
  fs.writeFileSync(file, lines.join('\n'));
  const changed = run();
  assert.equal(changed.status, 1, changed.stdout + changed.stderr);
  assert.match(changed.stdout, new RegExp(`build/${ROUTE_SCENARIO}: write removed`));
});
