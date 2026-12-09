'use strict'; // @test area=support layer=entry kind=guard
// The command-line differential's own proof (helpers/cli-differential.js). Most of it runs on planted trees rather than the plugin: a tiny
// command line that sends requests through node:https to the fake Dataverse, writes, renames and deletes workspace files, prints a random
// id and the time, and exits. It runs through the same recorder (the harness, its fake, the preloads) as the plugin's scenarios, so what
// this file proves of the recorder holds for them:
//   - two recordings of one tree are equal, and only the volatile values were replaced: a GUID nobody drew, a digest, an entity code
//     equal to the pid and a changed line ending all still differ, and each counterexample a review found to a volatile rule (a short
//     random draw equal to "GET", a user name inside a sentence, a pid inside a version, a wrong record hash, a digest of the right
//     document in the wrong field, a corrupted token, a time one second off, an owner stamp's start ticks of another process, a dropped
//     uid suffix or byte-order mark) is compared as it is;
//   - each planted change no entry approves is found, by `diff` and by the committed digest `check` compares: two concurrent reads
//     started the other way round, a request moved across a barrier or a write, an extra re-send, a changed body, a dropped header, a
//     changed exit code, a stderr line, a permission argument, the bytes of a file written then deleted (through writeFile and through a
//     write stream, and through a stream whose buffer the command reused after the write), a delete, a rename, a short wait armed inside
//     a timer, a wait moved to another attempt, a time one second earlier; a request the service received that the client's tape does not
//     hold makes the recording unusable;
//   - the order is compared everywhere, as dispatched (no group of reads is sorted), and the recorder's fake answers in dispatch order:
//     two runs of a tree whose follow-up reads go out as their own answers come read the same however late the fake answers, which an
//     unsequenced control does not; the recorded process and its children read the recorder's clock;
//   - the retry contract: a resend after a refused token carries the new token generation (on the pass's last read, and on a read sent
//     while sibling reads are open, recorded twice the same), a positive Retry-After is waited for before the resend it belongs to, and a
//     scheduled fault that never fires makes the recording unusable;
//   - the recorder only observes: a request with no error handler still kills the command, and the header block on the wire is the same;
//   - the approved-changes list, counted per scenario: an unlisted, a listed, a stale, an over-broad entry, a pooled count (two differences
//     in one listed scenario, none in the other), an approved and an unapproved difference together,
//     open-ended patterns and unknown scenarios refused, pins against edits and deletions, and the command's exit codes;
//   - every command line of the plugin has its entry scenarios, and the scenarios a committed baseline holds cannot be removed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile, spawnSync } = require('node:child_process');
const differential = require('./helpers/cli-differential.js');
const { REPO_ROOT } = require('./helpers/plugin-root.js');

const { record, compare, applyApproved, validateApproved, validatePins, pinOf, entriesBetween, makeNormaliser, sdkDerivedIds, outputLines, contentDigest } = differential;
const CLI = path.join(__dirname, 'helpers', 'cli-differential.js');
const PRELOAD = path.join(__dirname, 'helpers', 'cli-differential-preload.js');

// The planted command line. Its variant (a change, or none) is a constant in its own source, as a change to a tree would be.
function plantedSource(variant) {
  return `'use strict';
const https = require('node:https');
const fs = require('node:fs');
const crypto = require('node:crypto');
const tls = require('node:tls');
const { once } = require('node:events');
const VARIANT = ${JSON.stringify(variant)};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ENVIRONMENT = 'https://contoso.crm.dynamics.com/api/data/v9.2/';
const send = (method, subject, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const request = https.request(ENVIRONMENT + subject, { method, headers: { accept: 'application/json', authorization: 'Bearer planted', ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, (response) => {
    response.resume();
    response.on('end', () => resolve(response.statusCode));
  });
  request.on('error', reject);
  request.end(body);
});
const get = (subject, headers) => send('GET', subject, { headers });
(async () => {
  const statuses = [];
  statuses.push(await get('WhoAmI', VARIANT === 'drop-header' ? {} : { 'odata-maxversion': '4.0' }));
  if (VARIANT === 'resend') statuses.push(await get('WhoAmI', { 'odata-maxversion': '4.0' }));
  // A short wait, and one armed inside that timer's callback: both are the command's, whatever their length.
  await new Promise((resolve) => setTimeout(() => setTimeout(resolve, VARIANT === 'wait' ? 8 : 7), 5));
  // Two reads at once: their order at the fake is the scheduler's, their dispatch order the command's.
  const pair = VARIANT === 'barrier' ? ['organizations?$select=name', 'systemusers?$select=fullname'] : ['organizations?$select=name', 'solutions?$select=uniquename'];
  if (VARIANT === 'swap-concurrent') pair.reverse();
  // follow-ups: each read of the pair has a follow-up of its own, sent when ITS answer comes, so the order the follow-ups go out is the
  // order the service answered in.
  if (VARIANT === 'follow-ups') statuses.push(...await Promise.all(pair.map(async (subject) => { const status = await get(subject); await get(subject + '&$top=1'); return status; })));
  else statuses.push(...await Promise.all(pair.map((subject) => get(subject))));
  // After the pair has been answered: a read that may depend on it.
  if (VARIANT === 'wait-moved') await sleep(3);
  statuses.push(await get(VARIANT === 'barrier' ? 'solutions?$select=uniquename' : 'systemusers?$select=fullname'));
  if (VARIANT === 'across-write') statuses.push(await get('publishers?$select=uniquename'));
  if (VARIANT !== 'wait-moved') await sleep(3);
  statuses.push(await send('POST', 'contoso_projects', { body: JSON.stringify({ contoso_name: VARIANT === 'body' ? 'Pantry' : 'Kitchen' }) }));
  if (VARIANT !== 'across-write') statuses.push(await get('publishers?$select=uniquename'));
  fs.mkdirSync('workspace', { recursive: true });
  fs.writeFileSync('workspace/scratch.tmp', VARIANT === 'intermediate' ? 'two' : 'one');
  fs.unlinkSync('workspace/scratch.tmp');
  const stream = fs.createWriteStream('workspace/streamed.tmp');
  stream.end(VARIANT === 'stream' ? 'two' : 'one');
  await once(stream, 'close');
  fs.unlinkSync('workspace/streamed.tmp');
  // A buffer the command reuses: cleared once the stream has written it, so what was written is only what was copied at write().
  const reused = fs.createWriteStream('workspace/reused.tmp');
  const buffer = Buffer.from(VARIANT === 'stream-reused' ? 'two' : 'one');
  reused.write(buffer, () => buffer.fill(0));
  reused.end();
  await once(reused, 'close');
  fs.unlinkSync('workspace/reused.tmp');
  fs.writeFileSync('workspace/keep.txt', 'kept');
  if (VARIANT === 'delete') fs.unlinkSync('workspace/keep.txt');
  fs.writeFileSync('workspace/staged.json', '{}');
  fs.renameSync('workspace/staged.json', VARIANT === 'rename' ? 'workspace/other.json' : 'workspace/final.json');
  // Past the run's first second, so a time one second earlier is still inside the run.
  await sleep(1100);
  const at = new Date(Date.now() - (VARIANT === 'clock' ? 1000 : 0)).toISOString();
  const record = { id: crypto.randomUUID(), at, statuses };
  fs.writeFileSync('workspace/planted.json', JSON.stringify(record));
  fs.chmodSync('workspace/planted.json', VARIANT === 'chmod' ? 0o600 : 0o644);
  console.log('planted ' + record.id + ' at ' + record.at);
  if (VARIANT === 'stderr') console.error('warning: planted');
  // A request past node:http(s), straight on a TLS socket: the service receives it, the client's tape does not hold it.
  if (VARIANT === 'off-tape') {
    await new Promise((resolve, reject) => {
      const socket = tls.connect({ host: 'contoso.crm.dynamics.com', port: 443, servername: 'contoso.crm.dynamics.com' }, () => {
        socket.end('GET /api/data/v9.2/WhoAmI HTTP/1.1\\r\\nHost: contoso.crm.dynamics.com\\r\\nConnection: close\\r\\n\\r\\n');
      });
      socket.resume();
      socket.on('close', resolve);
      socket.on('error', reject);
    });
  }
  process.exitCode = VARIANT === 'exit' ? 3 : 0;
})();
`;
}

function plant(root, variant) {
  const plugin = path.join(root, variant, 'plugins', 'model-apps');
  fs.mkdirSync(path.join(plugin, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(plugin, 'scripts', 'planted.js'), plantedSource(variant));
  return plugin;
}

// Every planted run has the same scenario id, so each draws the same seeded Math.random values.
const PLANTED = { id: 'planted', command: { name: 'planted', script: 'planted.js', args: () => [] }, input: 'small' };
const FAULTED = { ...PLANTED, faults: [{ method: 'GET', path: /^\/api\/data\/v9\.2\/WhoAmI$/, nth: 1, answer: { statusCode: 503, headers: { 'retry-after': '0' }, body: '' } }] };
const UNFIRED = { ...PLANTED, faults: [{ method: 'DELETE', path: /^\/api\/data\/v9\.2\/nothing$/, nth: 1, answer: { statusCode: 500, body: '' } }] };
// The fake answers one read of the concurrent pair 150 ms late (and lets the fault schedule answer it as usual: `min: 0`). Without control
// of the answer order, the read answered first sends its follow-up first; the recorder releases answers in dispatch order instead.
const lateAnswer = (subject) => ({ method: 'GET', path: new RegExp(`^/api/data/v9\\.2/${subject}$`), min: 0, transform: () => new Promise((resolve) => setTimeout(() => resolve(undefined), 150)) });
const DELAY_A = { ...PLANTED, faults: [lateAnswer('organizations\\?\\$select=name')] };
const DELAY_B = { ...PLANTED, faults: [lateAnswer('solutions\\?\\$select=uniquename')] };
// The unsequenced control holds the late read until the fake has received the OTHER read's follow-up (at most 10 s), not for a fixed
// 150 ms: on a loaded machine the early answer's follow-up could take longer than that to go out, and the two controls read the same.
const heldUntilOther = (subject, other) => {
  let release;
  const sent = new Promise((resolve) => { release = resolve; });
  const signal = { method: 'GET', path: new RegExp(`^/api/data/v9\\.2/${other}&\\$top=1$`), min: 0, transform: () => { release(); return undefined; } };
  const late = { ...lateAnswer(subject), transform: () => Promise.race([sent, new Promise((resolve) => setTimeout(resolve, 10000))]).then(() => undefined) };
  return { ...PLANTED, unsequenced: true, faults: [late, signal] };
};
const UNSEQUENCED_A = () => heldUntilOther('organizations\\?\\$select=name', 'solutions\\?\\$select=uniquename');
const UNSEQUENCED_B = () => heldUntilOther('solutions\\?\\$select=uniquename', 'organizations\\?\\$select=name');
const VARIANTS = ['none', 'swap-concurrent', 'barrier', 'across-write', 'resend', 'body', 'drop-header', 'exit', 'stderr', 'chmod', 'intermediate', 'stream', 'stream-reused', 'delete', 'rename', 'wait', 'wait-moved', 'clock', 'follow-ups', 'off-tape'];
const PLUGIN = path.join(REPO_ROOT, 'plugins', 'model-apps');

// Every recording at once (each its own fake and process), so the file takes about as long as its slowest run.
let recordings;
let retried;
let delayed;
let inFlight;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-differential-test-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
test.before(async () => {
  const plugins = Object.fromEntries(VARIANTS.map((v) => [v, plant(root, v)]));
  const runs = [
    ['first', plugins.none, PLANTED], ['second', plugins.none, PLANTED], ['fault', plugins.none, FAULTED], ['unfired', plugins.none, UNFIRED],
    ...VARIANTS.filter((v) => v !== 'none' && v !== 'follow-ups').map((v) => [v, plugins[v], PLANTED]),
    ['late-a', plugins['follow-ups'], DELAY_A], ['late-b', plugins['follow-ups'], DELAY_B],
    ['late-a-unsequenced', plugins['follow-ups'], UNSEQUENCED_A()], ['late-b-unsequenced', plugins['follow-ups'], UNSEQUENCED_B()],
  ];
  const ofPlugin = differential.SCENARIOS.filter((s) => ['raw-read-401', 'verify-429-delay', 'verify-401-in-flight'].includes(s.id));
  const again = differential.SCENARIOS.filter((s) => s.id === 'verify-401-in-flight');
  const [done, plugin, second] = await Promise.all([
    Promise.all(runs.map(([, planted, scenario]) => record(planted, { scenarios: [scenario], jobs: 1, root }))),
    record(PLUGIN, { scenarios: ofPlugin, jobs: 3, root }),
    again.length ? record(PLUGIN, { scenarios: again, jobs: 1, root }) : null,
  ]);
  recordings = Object.fromEntries(runs.map(([name], i) => [name, done[i]]));
  retried = plugin.scenarios['raw-read-401'];
  delayed = plugin.scenarios['verify-429-delay'];
  inFlight = [plugin.scenarios['verify-401-in-flight'], second && second.scenarios['verify-401-in-flight']];
});

const differences = (name) => compare(recordings.first, recordings[name]);
const shown = (list) => list.map(differential.describe).join('\n');
const found = (name, expected) => {
  const list = differences(name);
  for (const [part, change, subject] of expected) {
    assert.ok(list.some((d) => d.part === part && d.change === change && subject.test(d.subject)), `${name}: no ${part} ${change} ${subject}:\n${shown(list)}`);
  }
  return list;
};

test('two recordings of one tree are equal, and the run\'s random id was there to normalise and its clock was the recorder\'s', () => {
  assert.deepEqual(differences('second'), []);
  const planted = recordings.first.scenarios.planted;
  assert.equal(planted.exit, 0);
  assert.deepEqual(planted.problems, []);
  // The clock the recorded process reads starts at a fixed instant and moves only by the waits it fired: 5 + 7 + 3 + 1100 ms.
  assert.deepEqual(planted.stdout, ['planted <id 1> at 2025-01-01T00:00:01.115Z', '']);
  assert.deepEqual(planted.requests.map((r) => r.line), [
    'GET /api/data/v9.2/WhoAmI',
    'GET /api/data/v9.2/organizations?$select=name', 'GET /api/data/v9.2/solutions?$select=uniquename',
    'GET /api/data/v9.2/systemusers?$select=fullname',
    'POST /api/data/v9.2/contoso_projects',
    'GET /api/data/v9.2/publishers?$select=uniquename',
  ]);
  // Every wait, by the delay asked, with the request it came before: the 7 ms one was armed inside the 5 ms one's callback.
  assert.deepEqual(planted.requests.map((r) => r.waits || []), [[], ['timeout 5', 'timeout 7'], [], [], ['timeout 3'], []]);
  assert.deepEqual([planted.unmatched, planted.problems], [[], []]);
  assert.ok(planted.fileOps.some((op) => /^createWriteStream workspace\/streamed\.tmp data [0-9a-f]{16} /.test(op)), planted.fileOps.join('\n'));
  // The raw header lines, in the order sent, with the recorder's nothing among them.
  assert.ok(planted.requests[0].headers.includes('authorization: Bearer planted'), planted.requests[0].headers.join('\n'));
  assert.ok(planted.requests[0].headers.includes('odata-maxversion: 4.0'));
  assert.deepEqual(planted.files['workspace/planted.json'].split(' ').slice(0, 2), ['created', 'file']);
  assert.ok(!('workspace/scratch.tmp' in planted.files), 'a file written then deleted is not in the end state');
  assert.ok(planted.fileOps.some((op) => /scratch\.tmp/.test(op) && / data [0-9a-f]{16} /.test(op)), planted.fileOps.join('\n'));
});

// Each plant: the differences `diff` must find, and `only`, the one part they must all be in (a file written then deleted shows only in
// the bytes handed over). Each must also change the committed digest `check` compares, which keeps the same order `diff` does.
const PLANTS = {
  // The command dispatches the two concurrent reads in another order: that is its own doing, not the scheduler's.
  'swap-concurrent': { expected: [['requests', 'moved', /organizations|solutions/]] },
  barrier: { expected: [['requests', 'moved', /solutions|systemusers/]] },
  // The read and the write changed places: whichever of the two the alignment calls moved, the order across a write is compared.
  'across-write': { expected: [['requests', 'moved', /publishers|contoso_projects/]] },
  resend: { expected: [['requests', 'added', /^GET \/api\/data\/v9\.2\/WhoAmI$/]] },
  body: { expected: [['requests', 'changed', /^POST \/api\/data\/v9\.2\/contoso_projects body$/]] },
  'drop-header': { expected: [['requests', 'changed', /WhoAmI headers$/]] },
  exit: { expected: [['exit', 'changed', /^exit$/]] },
  stderr: { expected: [['stderr', 'added', /^warning: planted$/]] },
  chmod: { expected: [['fileOps', 'added', /planted\.json/], ['fileOps', 'removed', /planted\.json/]] },
  intermediate: { expected: [['fileOps', 'added', /scratch\.tmp/]], only: 'fileOps' },
  stream: { expected: [['fileOps', 'added', /^createWriteStream workspace\/streamed\.tmp data /]], only: 'fileOps' },
  // The bytes a stream was handed, as they were at write(): the command clears its buffer once the stream has written it.
  'stream-reused': { expected: [['fileOps', 'added', /^createWriteStream workspace\/reused\.tmp data /]], only: 'fileOps' },
  // A time one second earlier, inside the run's window: the recorder's clock makes it a different value, not another `<instant>`.
  clock: { expected: [['files', 'changed', /^workspace\/planted\.json$/], ['stdout', 'added', /^planted <id 1> at 2025-01-01T00:00:00\.115Z$/]] },
  delete: { expected: [['files', 'removed', /^workspace\/keep\.txt$/], ['fileOps', 'added', /keep\.txt/]] },
  rename: { expected: [['files', 'added', /^workspace\/other\.json$/], ['files', 'removed', /^workspace\/final\.json$/]] },
  // A 7 ms wait armed inside a 5 ms timer's callback became 8 ms (the recorder's clock, which only the waits move, moved with it).
  wait: { expected: [['requests', 'changed', /organizations\?\$select=name waits$/]] },
  // The same 3 ms wait, before another attempt.
  'wait-moved': { expected: [['requests', 'changed', /systemusers\?\$select=fullname waits$/], ['requests', 'changed', /contoso_projects waits$/]], only: 'requests' },
};
const digestDiffers = (name) => differential.compareDigests(differential.digestOf(recordings.first), differential.digestOf(recordings[name])).length > 0;
for (const [name, { expected, only }] of Object.entries(PLANTS)) {
  test(`the planted change ${name} is found by diff and changes the committed digest`, () => {
    const list = found(name, expected);
    if (only) assert.ok(list.every((d) => d.part === only), shown(list));
    assert.equal(digestDiffers(name), true);
  });
}

test('a recording equals another of the same tree by digest too; a fault is found; a request off the tape makes the recording unusable', () => {
  assert.equal(digestDiffers('second'), false);
  found('fault', [['requests', 'changed', /WhoAmI status$/], ['requests', 'changed', /WhoAmI fault$/], ['retries', 'added', /not sent again/]]);
  const offTape = recordings['off-tape'].scenarios.planted.problems;
  assert.ok(offTape.some((p) => /^arrived, not on the tape: GET \/api\/data\/v9\.2\/WhoAmI /.test(p)), offTape.join('\n'));
  assert.ok(differential.problemsOf(recordings['off-tape']).length >= 1);
  assert.deepEqual(Object.keys(PLANTS).sort(), VARIANTS.filter((v) => v !== 'none' && v !== 'off-tape' && v !== 'follow-ups').sort());
});

// A tape as the preload writes it: each request's dispatch and its end, in the order given.
const tapeOf = (paths) => paths.flatMap((p, i) => [
  { e: 'request', n: i + 1, open: [], scheme: 'https', method: p.startsWith('POST ') ? 'POST' : 'GET', host: 'contoso.crm.dynamics.com', path: p.replace(/^(GET|POST) /, '') },
  { e: 'done', n: i + 1, how: 'end' },
]);
const comparedPaths = (scenario, paths) => differential.requestsCompared(scenario, tapeOf(paths)).map((r) => r.path);
const V = '/api/data/v9.0';

test('diff and check compare every scenario in dispatch order: no group of reads is sorted', () => {
  // apply-discovery.js checkCollisions: the solution lookup's entity-set read, then its own query. Sent the other way round, the query
  // went out before the read it depends on: that is a change of the command line, whatever another branch did meanwhile.
  const discovery = [
    `GET ${V}/EntityDefinitions(LogicalName='solution')?$select=EntitySetName`,
    `GET ${V}/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName`,
    `GET ${V}/solutions?$select=solutionid&$filter=uniquename%20eq%20%27ContosoKitchen%27&$top=1`,
    `GET ${V}/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20%27contoso_memoryreview%27&$top=1`,
  ];
  const lookupFirst = [discovery[2], discovery[1], discovery[0], discovery[3]];
  for (const scenario of ['apply-cold', 'apply-pages', 'publish-busy']) {
    assert.deepEqual(comparedPaths(scenario, lookupFirst), lookupFirst.map((p) => p.slice(4)), scenario);
  }
  // apply-pages: an app-module metadata read moved from the discovery to the verify pass at the end (both read it), across the writes.
  const layer = 'df0b3aed-8be1-456b-9881-6c3fa1d2e7a4';
  const verify = [
    `GET ${V}/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName`,
    `GET ${V}/appmodules?$select=appmoduleid%2Cappmoduleidunique&$filter=uniquename%20eq%20%27contoso_memoryreview%27&$top=1`,
    `GET ${V}/sitemaps?$select=sitemapxml&$filter=sitemapid%20eq%20${layer}&$top=1`,
  ];
  const original = [...discovery, `POST ${V}/PublishXml`, ...verify];
  const moved = [discovery[0], discovery[2], discovery[3], `POST ${V}/PublishXml`, discovery[1], ...verify];
  const diffOf = (a, b) => differential.requestDiff('apply-pages', ...[a, b].map((list) => comparedPaths('apply-pages', list).map((p) => ({ line: `GET ${p}`, headers: [], body: null }))));
  assert.ok(diffOf(original, moved).some((d) => d.change === 'moved' || d.change === 'added' || d.change === 'removed'), 'a read moved across a write is a difference');
  // The verify pass sent in another order (its type-62 read before a MetadataId read) is a difference too: the recorder answers the reads
  // in dispatch order, so the pass sends them in one order on every run of one tree.
  const pass = [verify[0], verify[1], `GET ${V}/EntityDefinitions(LogicalName='contoso_project')?$select=MetadataId`, verify[2]];
  const swapped = [pass[0], pass[1], pass[3], pass[2]];
  for (const scenario of ['verify', 'verify-401', 'apply-pages']) assert.deepEqual(comparedPaths(scenario, swapped), swapped.map((p) => p.slice(4)), scenario);
  assert.equal(differential.NAMED_UNORDERED, undefined, 'no named unordered group is left');
});

test('the recorder answers in dispatch order: reads whose follow-ups go out when their own answer comes read the same however late the fake answers', () => {
  // The same tree, the fake answering the first read of the pair 150 ms late in one run and the second in the other.
  const lines = (name) => recordings[name].scenarios.planted.requests.map((r) => r.line);
  assert.deepEqual(recordings['late-a'].scenarios.planted.problems, []);
  assert.deepEqual(compare(recordings['late-a'], recordings['late-b']), []);
  assert.deepEqual(lines('late-a').slice(1, 5), [
    'GET /api/data/v9.2/organizations?$select=name', 'GET /api/data/v9.2/solutions?$select=uniquename',
    'GET /api/data/v9.2/organizations?$select=name&$top=1', 'GET /api/data/v9.2/solutions?$select=uniquename&$top=1',
  ]);
  // Without that control the follow-ups go out in the order the fake answered: the scheduler's, which a loaded machine changes.
  const followUps = (name) => lines(name).filter((l) => l.endsWith('&$top=1'));
  assert.deepEqual(followUps('late-a-unsequenced'), ['GET /api/data/v9.2/solutions?$select=uniquename&$top=1', 'GET /api/data/v9.2/organizations?$select=name&$top=1']);
  assert.deepEqual(followUps('late-b-unsequenced'), ['GET /api/data/v9.2/organizations?$select=name&$top=1', 'GET /api/data/v9.2/solutions?$select=uniquename&$top=1']);
  assert.notDeepEqual(lines('late-a-unsequenced'), lines('late-b-unsequenced'));
});

test('a fault inside the verify pass targets one read; the 401 is answered once to the pass\'s last read and once while sibling reads are open', () => {
  // The verify pass's request paths (an idle run of the engine), the fault must match exactly one of.
  const layer = 'df0b3aed-8be1-456b-9881-6c3fa1d2e7a4';
  const paths = [
    "/api/data/v9.0/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName",
    '/api/data/v9.0/appmodules?$select=appmoduleid%2Cappmoduleidunique&$filter=uniquename%20eq%20%27contoso_memoryreview%27&$top=1',
    `/api/data/v9.0/appmodulecomponents?$select=objectid%2Ccomponenttype&$filter=_appmoduleidunique_value%20eq%20${layer}%20and%20componenttype%20eq%201`,
    `/api/data/v9.0/appmodulecomponents?$select=objectid%2Ccomponenttype&$filter=_appmoduleidunique_value%20eq%20${layer}%20and%20componenttype%20eq%2062&$top=1`,
    `/api/data/v9.0/sitemaps?$select=sitemapxml&$filter=sitemapid%20eq%20${layer}&$top=1`,
  ];
  for (const id of ['verify-401', 'verify-401-in-flight', 'verify-429', 'verify-429-delay', 'verify-503']) {
    const s = differential.SCENARIOS.find((x) => x.id === id);
    assert.ok(s, `${id} is a scenario`);
    assert.equal(paths.filter((p) => s.faults[0].path.test(p)).length, 1, id);
  }
  // verify-401: the pass's last read, so nothing is open beside the token refresh.
  assert.ok(differential.SCENARIOS.find((x) => x.id === 'verify-401').faults[0].path.test(paths[4]));
  // verify-401-in-flight: a read the pass sends among others (not its last), refused once, to the first measured token.
  const early = differential.SCENARIOS.find((x) => x.id === 'verify-401-in-flight').faults[0];
  assert.ok(early.path.test(paths[1]) && !early.path.test(paths[4]));
  assert.equal(early.token, 1);
  // The refresh happened while sibling reads were open, the resend carried the newer token, and two recordings read the same: the recorder
  // answers the pass in dispatch order, so which siblings are open at the resend is the command's, not the scheduler's.
  const [one, two] = inFlight;
  assert.ok(one && two, 'verify-401-in-flight was recorded twice');
  assert.deepEqual([one.problems, two.problems], [[], []]);
  assert.equal(one.retries.length, 1, one.retries.join('\n'));
  assert.match(one.retries[0], /sent again with a newer token .*\(([1-9]\d*) other requests? open\)$/);
  assert.deepEqual(compare({ scenarios: { s: one } }, { scenarios: { s: two } }), []);
});

test('the retry contract: a resend after a refused token carries the new generation; a fault that never fires is a problem', () => {
  assert.deepEqual(retried.problems, []);
  assert.deepEqual(retried.retries.map((r) => /sent again with a newer token/.test(r)), [true], retried.retries.join('\n'));
  const auth = retried.requests.filter((r) => r.headers).map((r) => r.headers.find((h) => /^authorization:/i.test(h)));
  assert.deepEqual(auth.map((h) => (/<token (g\d+)>/.exec(h) || [])[1]), ['g1', 'g2']);
  assert.equal(retried.requests[0].fault, 1);
  // A positive Retry-After (3 s), longer than the engine client's first backoff (1 s to 1.25 s): the resend comes after the service's ask,
  // a wait recorded before the resend (the recorder answers nothing else until the resend arrives, so no other request comes between).
  assert.deepEqual(delayed.problems, []);
  const faulted = delayed.requests.findIndex((r) => r.fault === 1);
  const resend = delayed.requests.findIndex((r, i) => i > faulted && r.line === delayed.requests[faulted].line);
  assert.ok(faulted >= 0 && resend > faulted, delayed.requests.map((r) => r.line).join('\n'));
  assert.deepEqual(delayed.requests[resend].waits, ['timeout 3000'], JSON.stringify(delayed.requests[resend]));
  assert.match(delayed.retries[0], /sent again with the same token after (?:.*, )?timeout 3000 \(\d+ other requests? open\)$/);
  assert.deepEqual(recordings.unfired.scenarios.planted.problems, ['fault 1 fired 0 of 1 times']);
  assert.ok(differential.problemsOf(recordings.unfired).length === 1);
});

test('the recorder only observes: the wire header block is the same, and a request with no error handler still kills the command', async () => {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push(req.rawHeaders.join('\n')); res.end('ok'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const script = path.join(root, 'no-handler.js');
  fs.writeFileSync(script, `const http = require('node:http');
http.get({ host: '127.0.0.1', port: ${server.address().port}, path: '/p', headers: { 'x-planted': 'a' } }, (res) => {
  res.resume();
  res.on('end', () => http.get('http://127.0.0.1:1/'));
});
`);
  const run = (args, env) => new Promise((resolve) => {
    execFile(process.execPath, [...args, script], { env: { ...process.env, ...env }, cwd: root }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stderr }));
  });
  const tape = path.join(root, 'observe-tape.jsonl');
  const bare = await run([], {});
  const watched = await run(['--require', PRELOAD], { CLI_DIFFERENTIAL_TAPE: tape });
  server.close();
  const errorLine = (stderr) => stderr.split('\n').find((l) => /^Error: /.test(l));
  assert.equal(bare.code, 1);
  assert.equal(watched.code, bare.code);
  assert.equal(errorLine(watched.stderr), errorLine(bare.stderr));
  assert.match(errorLine(bare.stderr), /ECONNREFUSED/);
  assert.equal(seen.length, 2);
  assert.equal(seen[1], seen[0]);
  const events = fs.readFileSync(tape, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(events.filter((e) => e.e === 'request').map((e) => `${e.host}${e.path}`), ['127.0.0.1/p', '127.0.0.1/']);
});

test('a child process the command starts reads the recorder\'s clock, from the time of its spawn, without the caller\'s options changed', () => {
  // The detached telemetry dispatcher stamps each event it mirrors with its own `new Date()`: a child must not read the machine's clock.
  const script = path.join(root, 'child-clock.js');
  fs.writeFileSync(script, `const cp = require('node:child_process');
const child = ['-e', 'setTimeout(() => process.stdout.write(new Date().toISOString()), 20)'];
setTimeout(() => {
  const options = { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '--no-warnings' } };
  const sync = cp.spawnSync(process.execPath, child, options).stdout;
  const kept = JSON.stringify(Object.keys(options.env).filter((k) => /^(NODE_OPTIONS|CLI_DIFFERENTIAL_CLOCK_AT)$/i.test(k)));
  const out = [];
  const p = cp.spawn(process.execPath, child);
  p.stdout.on('data', (d) => out.push(d));
  p.on('close', () => console.log([sync, Buffer.concat(out).toString(), kept, options.env.NODE_OPTIONS].join(' ')));
}, 250);
`);
  const tape = path.join(root, 'child-clock-tape.jsonl');
  const r = spawnSync(process.execPath, ['--require', PRELOAD, script], { encoding: 'utf8', env: { ...process.env, CLI_DIFFERENTIAL_TAPE: tape, CLI_DIFFERENTIAL_CLOCK_FROM: '' } });
  assert.equal(r.status, 0, r.stderr);
  // Both children start at the parent's 250 ms and move by their own 20 ms; the caller's env object is as it gave it.
  assert.equal(r.stdout.trim(), '2025-01-01T00:00:00.270Z 2025-01-01T00:00:00.270Z ["NODE_OPTIONS"] --no-warnings');
});
test('only the run\'s own values are replaced: a fixed GUID, a digest, an entity code and a line ending are compared', () => {
  const drawn = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const { norm } = makeNormaliser({ ids: new Set([drawn]), pid: 10300, window: [Date.now() - 1000, Date.now()] });
  const major = `v${process.versions.node.split('.')[0]}`;
  assert.equal(norm(`row ${drawn}`), 'row <id 1>');
  assert.notEqual(norm('row 11111111-1111-4111-8111-111111111111'), norm('row 22222222-2222-4222-8222-222222222222'));
  assert.notEqual(norm(`"hash":"sha256:${'a'.repeat(64)}"`), norm(`"hash":"sha256:${'b'.repeat(64)}"`));
  assert.equal(norm('{"code":10300}'), '{"code":10300}');
  assert.equal(norm('{"pid":10300} app.json.10300.lzx9k1.tmp'), '{"pid":<pid>} app.json.<pid>.lzx9k1.tmp');
  assert.equal(norm('published 2024-01-01T00:00:00Z'), 'published 2024-01-01T00:00:00Z');
  assert.equal(norm(`{"nodeVersion":"${major}","tag":"${major}"}`), `{"nodeVersion":"<node version>","tag":"${major}"}`);
  assert.equal(norm('    at f (D:/p/a.js:1:2)\n    at Function._load (node:internal/modules/cjs/loader:1104:12)\n    at node:internal/main/run_main_module:28:49 {'),
    norm('    at f (D:/p/a.js:1:2)\n    at Module._load (node:internal/modules/cjs/loader:1307:12) {'));
  assert.notEqual(norm('    at load (D:/p/scripts/a.js:1:2)'), norm('    at read (D:/p/scripts/a.js:1:2)'));
  assert.notDeepEqual(outputLines(Buffer.from('a\r\nb\n'), norm), outputLines(Buffer.from('a\nb\n'), norm));
  assert.notEqual(contentDigest(Buffer.from('a\r\n'), norm), contentDigest(Buffer.from('a\n'), norm));
});

// Each counterexample a review found to a volatile rule: compared as it is, while the rule still applies at its named position.
const NOW = Date.now();
const WINDOW = [NOW - 60000, NOW + 60000];
const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const counterexample = (name, check) => test(`counterexample: ${name}`, check);

counterexample('a 3-byte random draw rendered in the 62-letter alphabet can be ordinary text (GET, xml, 200)', () => {
  const drawn = makeNormaliser({ bytes: ['060413', '312625', '363434'] }).norm;
  for (const text of ['GET /x', '<?xml version="1.0"?>', 'HTTP/1.1 200 OK']) assert.equal(drawn(text), text);
});

counterexample('the user and machine names are ordinary words; only the owner stamp host, a hold machine hash and a grant sid are replaced', () => {
  for (const facts of [{ host: 'runner', user: 'maker', sid: SID }, { host: 'model', user: 'user' }]) {
    const { norm } = makeNormaliser({ ...facts, pid: 4242 });
    for (const text of ['Principal user is missing prvReadAttribute privilege.', 'maker@contoso.onmicrosoft.com', '    at run (D:/p/scripts/lib/process-runner.js:1:2)', 'node build-model-app.js', `named ${SID}`]) assert.equal(norm(text), text);
  }
  const machine = makeNormaliser({ host: 'runner', sid: SID, pid: 4242 }).norm;
  const hash = require('node:crypto').createHash('sha256').update('runner').digest('hex').slice(0, 8);
  assert.equal(machine('{"v":1,"pid":4242,"host":"runner"}'), '{"v":1,"pid":<pid>,"host":"<host>"}');
  assert.equal(machine(`.hold-${hash}-4242-a1b2c3`), '.hold-<machine>-<pid>-a1b2c3');
  assert.equal(machine('.hold-deadbeef-4242-a1b2c3'), '.hold-deadbeef-<pid>-a1b2c3');
  assert.equal(machine(`icacls x /grant:r *${SID}:(OI)(CI)F`), 'icacls x /grant:r *<user sid>:(OI)(CI)F');
});

counterexample('a pid is a short number: inside a version, a date or a GUID it is compared', () => {
  const pids = makeNormaliser({ pid: 2, setupPids: [12, 4111] }).norm;
  for (const text of ['/api/data/v9.2.0/x', 'on 2024-12-01', 'row 11111111-4111-4111-8111-111111111111', 'code 2-12.']) assert.equal(pids(text), text);
  assert.equal(pids('{"pid":2} a.json.2.lzx9k1.tmp x.json.12.1700000000000.lzx9k1.tmp'), '{"pid":<pid>} a.json.<pid>.lzx9k1.tmp x.json.<setup pid>.1700000000000.lzx9k1.tmp');
  // A workspace folder is named for its maker, `<prefix><pid>-<6 characters>`, only inside the plugin's own temporary folder.
  assert.equal(pids('t\\power-platform-skills-model-apps\\genpage-2-AbC123 t/power-platform-skills-model-apps-1000/model-app-12-'), 't\\power-platform-skills-model-apps\\genpage-<pid>-AbC123 t/power-platform-skills-model-apps-1000/model-app-<setup pid>-');
  assert.equal(pids('t/other/genpage-2-AbC123'), 't/other/genpage-2-AbC123');
});

counterexample('a page-ownership record name that is not the hash of a record the run holds', () => {
  const ownership = { schemaVersion: 2, kind: 'created', appUniqueName: 'contoso_app', key: 'overview', pageId: '11111111-1111-4111-8111-111111111111', name: 'Overview', environmentFingerprint: 'a'.repeat(64) };
  const wrongName = `page-ownership.created.${'b'.repeat(64)}.json`;
  assert.equal(makeNormaliser({}).norm(wrongName), wrongName);
  const goodName = differential.ownershipRecordName(ownership);
  const owned = makeNormaliser(differential.derivedFacts([JSON.stringify(ownership, null, 2)])).norm;
  assert.equal(owned(`ws/${goodName} ws/${wrongName}`), `ws/page-ownership.created.<record 1>.json ws/${wrongName}`);
});

counterexample('a corrupted baseline digest, or a digest of the right document in the wrong field', () => {
  const text = '{\n  "a": 1\n}\n';
  const other = '{\n  "b": 2\n}\n';
  const facts = differential.derivedFacts([text, other]);
  const raw = differential.sdkTextDigest(text);
  const canonical = differential.sdkValueDigest(JSON.parse(text));
  const header = (r, c) => `{\n  "baselineFormat": 2,\n  "baselineRawDigest": "${r}",\n  "baselineCanonicalDigest": "${c}"\n}\n`;
  const norm = () => makeNormaliser(facts).norm;
  // The canonical digest of the same document where the raw one belongs, and a corrupted digest, are compared as they are.
  for (const bad of [header(canonical, canonical), header(`sha256:${'c'.repeat(64)}`, canonical)]) {
    assert.equal(norm()(bad), bad);
  }
  // Each field is recomputed from ITS document by ITS recipe: the raw digest names the document, the canonical one must be that document's.
  assert.equal(norm()(header(raw, canonical)), header('sha256:<text digest of document 1>', 'sha256:<value digest of document 1>'));
  const crossed = header(raw, differential.sdkValueDigest(JSON.parse(other)));
  assert.equal(norm()(crossed), header('sha256:<text digest of document 1>', differential.sdkValueDigest(JSON.parse(other))));
});

counterexample('an owner stamp\'s start whose ticks are not the recorded process\'s', () => {
  const boot = '6f0c0c4e-6a0e-4b8e-9d2a-3c1f0b2e9a71';
  const { norm } = makeNormaliser({ bootId: boot, startTicks: new Map([['5382613', '<start ticks>'], ['5382001', '<setup start ticks>']]) });
  for (const ticks of ['0', '5382614']) assert.equal(norm(`{"start":"${boot}:${ticks}"}`), `{"start":"${boot}:${ticks}"}`);
  assert.equal(norm(`{"start":"${boot}:5382613"}`), '{"start":"<boot id>:<start ticks>"}');
  assert.equal(norm(`{"start":"${boot}:5382001"}`), '{"start":"<boot id>:<setup start ticks>"}');
});

counterexample('a Node version that is not this Node\'s', () => {
  assert.equal(makeNormaliser({}).norm('{"nodeVersion":"v999"}'), '{"nodeVersion":"v999"}');
});

counterexample('a time inside the run\'s window, one second off, or in another format', () => {
  // No time is replaced: the recorded processes read the recorder's clock, so a time is compared as it is.
  const clock = makeNormaliser({ window: WINDOW }).norm;
  const at = new Date(NOW).toISOString();
  for (const text of [`at ${at}`, `at ${new Date(NOW - 1000).toISOString()}`, `at ${at.replace(/\.\d{3}Z$/, 'Z')}`, `at ${NOW}`]) assert.equal(clock(text), text);
});

counterexample('a corrupted synthetic token, or a generation the fake never issued', () => {
  const token = (g, tail = '0123456789abcdef'.repeat(4)) => `memory-budget-fake-token-g${g}-${tail}`;
  const tokens = makeNormaliser({ setupTokens: 1, issuedTokens: 3 }).norm;
  assert.equal(tokens(`Bearer ${token(2)}`), 'Bearer <token g1>');
  assert.equal(tokens(`Bearer ${token(1)}`), 'Bearer <setup token g1>');
  for (const bad of [token(2, 'f'.repeat(64)), token(9), `${token(2)}0`]) assert.equal(tokens(bad), bad);
});

counterexample('the per-user suffix of the plugin temp folder dropped', () => {
  const run = makeNormaliser({ run: root }).norm;
  assert.notEqual(run(path.join(root, 'tmp', 'power-platform-skills-model-apps-1000', 'w')), run(path.join(root, 'tmp', 'power-platform-skills-model-apps', 'w')));
});

counterexample('a leading byte-order mark stripped', () => {
  const run = makeNormaliser({ run: root }).norm;
  assert.notEqual(contentDigest(Buffer.from('\ufeff{}'), run), contentDigest(Buffer.from('{}'), run));
  assert.notDeepEqual(outputLines(Buffer.from('\ufeffa\n'), run), outputLines(Buffer.from('a\n'), run));
});

test('every volatile rule was applied in a committed baseline of its platform, and no rule is replaced by shape alone', () => {
  const hits = {};
  const platforms = new Set();
  for (const name of ['engine', 'released-2.28.0']) {
    const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'cli-baselines', `${name}.json`), 'utf8'));
    platforms.add(baseline.platform);
    for (const [id, n] of Object.entries(baseline.volatileHits || {})) hits[id] = (hits[id] || 0) + n;
  }
  for (const rule of differential.VOLATILE) {
    if (rule.platforms && !rule.platforms.some((p) => platforms.has(p))) continue;
    assert.ok(hits[rule.id] > 0, `${rule.id} was never applied: a rule that is never applied is deleted`);
    assert.ok(rule.where && rule.check, `${rule.id} names its position and its validation`);
  }
});

test('an id the maker SDK derives is named after its parent; an encoded or id-keyed document keeps its formatting compared', () => {
  const page = '6a1f3e2c-0b4d-4e8f-9a7b-1c2d3e4f5a6b';
  const other = '7b2a4f3d-1c5e-4f90-8b8c-2d3e4f5a6b7c';
  const derived = sdkDerivedIds([page]);
  const source = [...derived].find(([, v]) => v.kind === 'source')[0];
  const ofOther = [...sdkDerivedIds([other])].find(([, v]) => v.kind === 'source')[0];
  const { norm } = makeNormaliser({ ids: new Set([page, other]), derived: new Map([...derived, ...sdkDerivedIds([other])]) });
  assert.equal(norm(`${page} ${source} ${ofOther}`), '<id 1> <id 1 source> <id 2 source>');
  const encoded = (text) => `{"content":"${Buffer.from(text).toString('base64')}"}`;
  assert.equal(makeNormaliser({ ids: new Set([page]) }).norm(encoded(`{"id":"${page}"}`)), '{"content":"<base64 of> {\\"id\\":\\"<id 1>\\"}"}');
  assert.equal(norm(encoded('no id here')), encoded('no id here'));
  const keyed = (a, b, indent) => JSON.stringify({ [a]: { n: a === page ? 'x' : 'y' }, [b]: { n: b === page ? 'x' : 'y' } }, null, indent);
  const fresh = () => makeNormaliser({ ids: new Set([page, other]) }).norm;
  assert.equal(fresh()(keyed(page, other)), fresh()(keyed(other, page)));
  assert.notEqual(fresh()(keyed(page, other)), fresh()(keyed(page, other, 2)));
});

// The approved-changes list, on differences of the shape compare() returns.
const DIFF = { scenario: 'raw-read', part: 'stdout', change: 'added', subject: 'hello', before: null, after: 'hello' };
const OTHER = { scenario: 'raw-read', part: 'exit', change: 'changed', subject: 'exit', before: 0, after: 1 };
const entry = (over = {}) => ({
  id: 'CLI-1', unit: 'planted', match: { scenarios: ['raw-read'], part: 'stdout', change: 'added', subject: 'hello' }, before: null, after: 'hello', count: 1,
  why: 'a planted change', affected: 'none', changelog: null, test: 'cli-differential.test.js', ...over,
});

test('an entry explains exactly the differences it names, and fails when it explains fewer or more', () => {
  assert.deepEqual(applyApproved([DIFF], []).unexplained, [DIFF]);
  const listed = applyApproved([DIFF], [entry()]);
  assert.deepEqual([listed.explained.length, listed.unexplained.length, listed.stale.length, listed.overBroad.length], [1, 0, 0, 0]);
  assert.deepEqual(applyApproved([], [entry()]).stale, [{ id: 'CLI-1', scenario: 'raw-read', explained: 0, count: 1 }]);
  const broad = applyApproved([DIFF, { ...DIFF }], [entry()]);
  assert.deepEqual([broad.explained.length, broad.unexplained.length, broad.overBroad.length], [0, 2, 1]);
  const both = applyApproved([DIFF, OTHER], [entry()]);
  assert.deepEqual([both.explained.length, both.unexplained], [1, [OTHER]]);
  // Another value than the entry's is not explained.
  assert.deepEqual(applyApproved([{ ...DIFF, subject: 'hello!', after: 'hello!' }], [entry()]).stale.length, 1);
  assert.deepEqual(applyApproved([DIFF], [entry(), entry({ id: 'CLI-2' })]).ambiguous.length, 1);
});

test('an entry\'s count is per listed scenario, never pooled across them', () => {
  // One difference in each of two listed scenarios is what an entry of count 1 names; two in one of them with none in the other is
  // over-broad there AND stale there.
  const two = entry({ match: { ...entry().match, scenarios: ['raw-read', 'raw-read-500'] } });
  const each = applyApproved([DIFF, { ...DIFF, scenario: 'raw-read-500' }], [two]);
  assert.deepEqual([each.explained.length, each.unexplained.length, each.stale.length, each.overBroad.length], [2, 0, 0, 0]);
  const pooled = applyApproved([DIFF, { ...DIFF }], [two]);
  assert.deepEqual([pooled.explained.length, pooled.unexplained.length], [0, 2]);
  assert.deepEqual(pooled.stale, [{ id: 'CLI-1', scenario: 'raw-read-500', explained: 0, count: 1 }]);
  assert.deepEqual(pooled.overBroad, [{ id: 'CLI-1', scenario: 'raw-read', explained: 2, count: 1 }]);
});

test('the list refuses open-ended patterns, unknown scenarios and missing fields; pins refuse edits and deletions', () => {
  assert.deepEqual(validateApproved({ entries: [entry()] }), []);
  assert.match(validateApproved({ entries: [entry({ match: { ...entry().match, subject: undefined, subjectPattern: '^GET .+$' } })] }).join('\n'), /open-ended/);
  assert.match(validateApproved({ entries: [entry({ match: { ...entry().match, scenarios: ['nope'] } })] }).join('\n'), /unknown scenario nope/);
  assert.match(validateApproved({ entries: [entry({ match: { ...entry().match, scenarios: '*' } })] }).join('\n'), /list of scenario ids/);
  const { count, ...noCount } = entry();
  assert.match(validateApproved({ entries: [noCount] }).join('\n'), /missing count/);
  assert.match(validateApproved({ entries: [entry(), entry()] }).join('\n'), /id used twice/);
  const pinned = { 'CLI-1': pinOf(entry()) };
  assert.deepEqual(validatePins({ entries: [entry()] }, pinned), []);
  assert.match(validatePins({ entries: [entry()] }, {}).join('\n'), /no pin/);
  assert.match(validatePins({ entries: [entry({ why: 'reworded' })] }, pinned).join('\n'), /edited after it was pinned/);
  assert.match(validatePins({ entries: [] }, pinned).join('\n'), /pinned entry was deleted/);
  // Between two commits: the head's new entries apply; a base entry edited or deleted in the head is a problem.
  const head = { entries: [entry(), entry({ id: 'CLI-2' })], pins: { ...pinned, 'CLI-2': pinOf(entry({ id: 'CLI-2' })) } };
  const between = entriesBetween({ entries: [entry()] }, head);
  assert.deepEqual([between.entries.map((e) => e.id), between.problems], [['CLI-2'], []]);
  assert.match(entriesBetween({ entries: [entry()] }, { entries: [entry({ why: 'reworded' })], pins: { 'CLI-1': pinOf(entry({ why: 'reworded' })) } }).problems.join('\n'), /base was edited/);
  assert.match(entriesBetween({ entries: [entry()] }, { entries: [], pins: {} }).problems.join('\n'), /base was deleted/);
  // The committed list and pins pass their own checks.
  const committed = differential.approvedAt(null);
  assert.deepEqual(entriesBetween({ entries: [] }, committed).problems, []);
});

test('compare exits 0 on no difference, 1 on an unexplained one, 0 when the list explains it, and 2 when it cannot compare', () => {
  const at = (name) => path.join(root, `${name}.json`);
  // The planted run filed under a scenario id the list may name (the list's checks refuse an id that is not in SCENARIOS).
  const as = (recording) => ({ ...recording, scenarios: { 'raw-read': recording.scenarios.planted } });
  fs.writeFileSync(at('first'), JSON.stringify(as(recordings.first)));
  fs.writeFileSync(at('exit'), JSON.stringify(as(recordings.exit)));
  const explains = entry({ match: { scenarios: ['raw-read'], part: 'exit', change: 'changed', subject: 'exit' }, before: 0, after: 3 });
  fs.writeFileSync(at('list'), JSON.stringify({ entries: [explains] }));
  fs.writeFileSync(at('stale'), JSON.stringify({ entries: [explains, entry({ id: 'CLI-2' })] }));
  fs.writeFileSync(at('open'), JSON.stringify({ entries: [entry({ match: { ...entry().match, subject: undefined, subjectPattern: '^.+$' } })] }));
  const exit = (...args) => spawnSync(process.execPath, [CLI, 'compare', ...args], { encoding: 'utf8' }).status;
  assert.equal(exit(at('first'), at('first')), 0);
  assert.equal(exit(at('first'), at('exit')), 1);
  assert.equal(exit(at('first'), at('exit'), '--approved', at('list')), 0);
  assert.equal(exit(at('first'), at('exit'), '--approved', at('stale')), 1);
  assert.equal(exit(at('first'), at('exit'), '--approved', at('open')), 2);
  assert.equal(exit(at('first'), at('missing')), 2);
});
test('every command line has its entry scenarios, and the scenarios a committed baseline holds are required', () => {
  const scripts = fs.readdirSync(path.join(PLUGIN, 'scripts')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3)).sort();
  assert.deepEqual([...differential.ENTRY_SCRIPTS].sort(), scripts);
  const ids = differential.SCENARIOS.map((s) => s.id);
  for (const name of differential.ENTRY_SCRIPTS) for (const kind of ['entry', 'help']) assert.ok(ids.includes(`${kind}-${name}`));
  const required = differential.requiredScenarioIds();
  for (const id of ['apply-pages', 'verify-429-delay', 'read-multipage', 'read-interrupted', 'raw-read-500', 'raw-read-502', 'raw-post-500', 'publish-busy', 'teardown-apply', 'markers-success', 'markers-error', 'markers-apply-error']) {
    assert.ok(required.has(id), `${id} is not in a committed baseline`);
  }
  assert.deepEqual(differential.missingScenarios(required), []);
  assert.deepEqual(differential.missingScenarios(required, ids.filter((id) => id !== 'publish-busy')), ['publish-busy']);
  assert.ok(differential.NOT_COVERED.length > 0);
});

// `fixedIds` (the data-fix scenarios): a plan's digest is over the plan, which holds an id the command line drew, so those ids are derived from the scenario's seed. They are the same in every run of a
// scenario, differ from scenario to scenario and from draw to draw, are version-4 ids, and are listed on the tape like any id (the recorder renames exactly the listed ones).
test('with fixed ids the ids a recorded process draws are derived from its seed — the same in every run, another per seed and per draw — and still listed on the tape', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-differential-ids-'));
  try {
    const draw = (seed, fixed) => {
      const tape = path.join(dir, `tape-${fs.readdirSync(dir).length}.jsonl`);
      const child = spawnSync(process.execPath, ['--require', PRELOAD, '-e', "const c = require('node:crypto'); console.log(JSON.stringify([c.randomUUID(), c.randomUUID(), globalThis.crypto.randomUUID()]))"], {
        encoding: 'utf8', windowsHide: true, env: { ...process.env, CLI_DIFFERENTIAL_TAPE: tape, CLI_DIFFERENTIAL_SEED: seed, ...(fixed ? { CLI_DIFFERENTIAL_FIXED_IDS: '1' } : {}) },
      });
      assert.equal(child.status, 0, child.stderr);
      const listed = fs.readFileSync(tape, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.e === 'uuid').map((entry) => entry.v);
      return { ids: JSON.parse(child.stdout), listed };
    };
    const first = draw('data-fix-plan', true);
    assert.deepEqual(draw('data-fix-plan', true).ids, first.ids, 'the same in every run');
    assert.equal(new Set(first.ids).size, 3, 'another id per draw, whichever function drew it');
    for (const id of first.ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual(first.listed, first.ids, 'and each is listed');
    assert.notDeepEqual(draw('data-fix-apply', true).ids, first.ids, 'another seed, other ids');
    assert.notDeepEqual(draw('data-fix-plan', false).ids, draw('data-fix-plan', false).ids, 'without it the ids are random, as they were');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// An entry is a record made on one platform: the programs a command line starts and the file-system calls it makes are the platform's. An entry that names its platform (`match.platform`) applies to a
// comparison made there and to no other: elsewhere it explains nothing and is not stale either, so the differences of that platform are unexplained — a FAIL — until its own entries are recorded.
test('an entry that names the platform it was recorded on explains nothing on another: the difference is unexplained there, and the entry is not stale', () => {
  const windows = entry({ match: { scenarios: ['raw-read'], part: 'stdout', change: 'added', subject: 'hello', platform: 'win32' } });
  assert.deepEqual(validateApproved({ entries: [windows] }), []);
  assert.match(validateApproved({ entries: [entry({ match: { ...windows.match, platform: 'windows' } })] }).join('\n'), /match\.platform/);
  const there = applyApproved([DIFF], [windows], 'win32');
  assert.deepEqual([there.explained.length, there.unexplained.length, there.stale.length], [1, 0, 0]);
  const elsewhere = applyApproved([DIFF], [windows], 'linux');
  assert.deepEqual([elsewhere.explained.length, elsewhere.unexplained, elsewhere.stale.length], [0, [DIFF], 0], 'unexplained, so the comparison fails; and nothing is stale');
  assert.deepEqual(applyApproved([], [windows], 'linux').stale, [], 'on a platform it is not of, an entry is owed no difference');
  assert.equal(applyApproved([], [windows], 'win32').stale.length, 1, 'on its own it is');
  // An exact subject may be the empty line — what follows an output's last line end — and explains exactly that line.
  const emptyLine = { scenario: 'raw-read', part: 'stderr', change: 'removed', subject: '', before: '', after: null };
  const lastLine = entry({ match: { scenarios: ['raw-read'], part: 'stderr', change: 'removed', subject: '' }, before: '', after: null });
  assert.deepEqual(validateApproved({ entries: [lastLine] }), []);
  assert.deepEqual([applyApproved([emptyLine], [lastLine]).explained.length, applyApproved([DIFF], [lastLine]).unexplained.length], [1, 1]);
  assert.match(validateApproved({ entries: [entry({ match: { scenarios: ['raw-read'], part: 'stderr', change: 'removed' } })] }).join('\n'), /exactly one of subject/);
  // An entry without a platform applies everywhere, as it always did.
  assert.equal(applyApproved([DIFF], [entry()], 'linux').explained.length, 1);
  // The entries of the lock-down, the data fix's lock and its result are records of Windows programs and file-system calls, and say so.
  const committed = differential.approvedAt(null).entries.filter((e) => e.unit === 'data-fix-folder');
  assert.ok(committed.length > 0 && committed.every((e) => e.match.platform === 'win32'));
});

// `programFaults` (the import scenarios in which a system program refuses): the named program is not started, and its start is answered as spawnSync answers a program that exited with a status or
// one that is not there; a start that no fault names is made as it is.
test('a program fault answers the named program\'s start — an exit status, or a program that is not there — without starting it, and leaves every other start alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-differential-faults-'));
  try {
    const script = path.join(dir, 'starts.js');
    fs.writeFileSync(script, [
      "const { spawnSync } = require('node:child_process');",
      'const start = (file, args, options) => { const a = spawnSync(file, args, options); return [a.status, a.error ? a.error.code : null, typeof a.stdout === "string" ? a.stdout : null]; };',
      'const folder = ["work", "tmp", "plan"].join("\\\\");',
      'console.log(JSON.stringify([',
      '  start("C:\\\\nowhere\\\\ICACLS.exe", [folder, "/grant:r", "x"], { encoding: "utf8" }),',
      '  start("C:\\\\nowhere\\\\icacls.exe", [folder + "\\\\file", "/grant:r"], { encoding: "utf8" }).slice(0, 2),',
      '  start("C:\\\\nowhere\\\\icacls.exe", [folder, "/save"], { encoding: "utf8" }).slice(0, 2),',
      '  start("C:\\\\nowhere\\\\tool.exe", ["x"]),',
      '  start(process.execPath, ["-e", "process.stdout.write(String(40 + 2))"], { encoding: "utf8" }),',
      ']));',
    ].join('\n'));
    const faults = [
      { program: 'icacls.exe', target: 'tmp[\\\\/][^\\\\/]+$', arg: '/grant:r', status: 5 },
      { program: 'icacls.exe', target: 'tmp[\\\\/][^\\\\/]+$', without: '/grant:r', status: 0 },
      { program: 'tool.exe', missing: 'ENOENT' },
    ];
    const child = spawnSync(process.execPath, ['--require', path.join(__dirname, 'helpers', 'program-fault-preload.js'), script], { encoding: 'utf8', windowsHide: true, env: { ...process.env, PROGRAM_FAULTS: JSON.stringify(faults) } });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), [
      [5, null, ''], // the named program, the named folder, the named argument: exited 5, having printed nothing
      [null, 'ENOENT'], // a file IN the folder is not the folder: started for real, and that program is not there
      [0, null], // the second fault: the call without the argument is answered as done
      [null, 'ENOENT', null], // a program that "is not there"
      [0, null, '42'], // any other program is started
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The one Windows PowerShell a process keeps is started from a THREAD of the process, and not synchronously (scripts/host/windows-access-helper-worker.js). A preload given to the process is
// loaded into its threads too, so a fault reaches that start, and the recorder lists it — as the same process.
test('a program fault names a start that is not synchronous too — by a pattern of the script the program is given — in the process and in a thread of it: the start throws, and another start is left alone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-differential-faults-'));
  try {
    const script = path.join(dir, 'starts.js');
    fs.writeFileSync(script, [
      "const { spawn } = require('node:child_process');",
      "const { Worker, isMainThread, parentPort } = require('node:worker_threads');",
      "const attempt = (args) => { try { spawn(process.execPath, args, { stdio: 'ignore' }).on('error', () => {}); return 'started'; } catch (error) { return error.code; } };",
      "const both = () => [attempt(['-e', '/* the helper loop */']), attempt(['-e', '0'])];",
      "if (isMainThread) new Worker(__filename).on('message', (inThread) => console.log(JSON.stringify([both(), inThread])));",
      'else parentPort.postMessage(both());',
    ].join('\n'));
    const faults = [{ program: path.basename(process.execPath), script: 'the helper loop', missing: 'ENOENT' }];
    const tape = path.join(dir, 'tape.jsonl');
    const preloads = ['--require', path.join(__dirname, 'helpers', 'program-fault-preload.js'), '--require', path.join(__dirname, 'helpers', 'cli-differential-preload.js')];
    const child = spawnSync(process.execPath, [...preloads, script], { encoding: 'utf8', windowsHide: true, env: { ...process.env, PROGRAM_FAULTS: JSON.stringify(faults), CLI_DIFFERENTIAL_TAPE: tape } });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), [['ENOENT', 'started'], ['ENOENT', 'started']], 'the process, and its thread');
    // The recorder: ONE process wrote the tape, and each start is on it — the thread's numbered apart from the process's — with how it ended.
    const events = fs.readFileSync(tape, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(events.filter((event) => event.e === 'start').length, 1, 'a thread is not a second process');
    const starts = events.filter((event) => event.e === 'spawn');
    assert.deepEqual(starts.map((event) => String(event.n)).sort(), ['1', '2', ...starts.map((event) => String(event.n)).filter((n) => /^t\d+\.[12]$/.test(n))].sort());
    assert.equal(starts.filter((event) => /^t\d+\.[12]$/.test(String(event.n))).length, 2, 'the thread\'s two starts');
    const ended = (n) => events.find((event) => event.e === 'spawn-exit' && event.n === n);
    for (const event of starts) {
      const faulted = event.args.includes('/* the helper loop */');
      assert.equal(ended(event.n) && ended(event.n).error, faulted ? 'ENOENT' : undefined, `${event.n}: ${faulted ? 'the faulted start is listed as a program that could not be started' : 'the other ran'}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('what a run left behind leaves out ONE file — the start-up profile Windows PowerShell writes for itself, on Windows — and nothing else in that folder: a file beside it, a folder in it and a file of that name in the folder are all reported', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-differential-left-'));
  try {
    const own = path.join(dir, 'home', 'AppData', 'Local', 'Microsoft', 'Windows', 'PowerShell');
    fs.mkdirSync(path.join(own, 'nested'), { recursive: true });
    for (const file of ['StartupProfileData-NonInteractive', 'beside.txt', path.join('nested', 'StartupProfileData-NonInteractive')]) fs.writeFileSync(path.join(own, file), 'x');
    // A FOLDER of that name is not that file.
    fs.mkdirSync(path.join(dir, 'app', 'StartupProfileData-NonInteractive'), { recursive: true });
    const left = [...differential.snapshot(dir, differential.HARNESS_ENTRY).keys()];
    const at = 'home/AppData/Local/Microsoft/Windows/PowerShell';
    for (const kept of [at, `${at}/beside.txt`, `${at}/nested`, `${at}/nested/StartupProfileData-NonInteractive`, 'app/StartupProfileData-NonInteractive']) assert.ok(left.includes(kept), kept);
    assert.equal(left.includes(`${at}/StartupProfileData-NonInteractive`), process.platform !== 'win32', 'the one file, on Windows only');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a scenario that makes a private folder is recorded only under a work folder whose path is ASCII — another is refused before anything is run, since the lock-down would start other programs there', async () => {
  const plugin = path.join(REPO_ROOT, 'plugins', 'model-apps');
  const marked = differential.SCENARIOS.filter((scenario) => scenario.privateFolder).map((scenario) => scenario.id);
  for (const id of ['data-fix-plan', 'data-fix-apply', 'solution-import']) assert.ok(marked.includes(id), id);
  for (const scenario of differential.SCENARIOS.filter((one) => one.programFaults)) assert.ok(scenario.privateFolder, `${scenario.id}: its faults name the programs of a lock-down`);
  const scenario = differential.SCENARIOS.find((one) => one.id === 'solution-import');
  await assert.rejects(differential.recordScenario(plugin, scenario, { root: path.join(os.tmpdir(), 'caf\u00e9') }), /solution-import makes a private folder, and is recorded only under a work folder whose path is ASCII/);
});

// A baseline is the durable half of the differential: `check` records and compares the scenarios it holds a digest for, so a scenario
// with no digest would never be compared, and a baseline that passed would say nothing about it. Read from the baselines alone: no
// commit, no recording, on every platform.
const BASELINES = path.join(__dirname, 'fixtures', 'cli-baselines');
test('every scenario has a digest in each committed baseline', () => {
  const ids = differential.SCENARIOS.map((s) => s.id);
  for (const name of fs.readdirSync(BASELINES).filter((f) => f.endsWith('.json'))) {
    const baseline = JSON.parse(fs.readFileSync(path.join(BASELINES, name), 'utf8'));
    assert.deepEqual(ids.filter((id) => !(id in baseline.scenarios)), [], `${name} holds no digest for these: record ${String(baseline.commit).slice(0, 9)} with --digest again`);
  }
});

// `check` in a folder of this test's own, under the temporary folder, so that nothing is left in the suite's.
const check = (baseline) => spawnSync(process.execPath, [CLI, 'check', '--baseline', baseline], { encoding: 'utf8', cwd: path.join(__dirname, '..', '..'), env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root } });

// `check` records the scenarios from the tree of the commit the baseline was recorded at, so on the baseline's platform it needs that
// commit: a CI checkout is shallow, and the workflow fetches each baseline's commit (run-tests.test.js holds it to the baselines). A
// clone without it is no reason to skip — the baselines are of one platform, so the test would then run nowhere — and `check` fails, naming
// the commit to fetch (the test below).
test('check fails on a baseline that lacks a digest for a scenario', () => {
  // check, on a baseline cut down to one scenario, records that one, finds it as it was, and fails on every other.
  const engine = JSON.parse(fs.readFileSync(path.join(BASELINES, 'engine.json'), 'utf8'));
  const cut = path.join(root, 'one-scenario.json');
  fs.writeFileSync(cut, JSON.stringify({ ...engine, scenarios: { 'help-modelapps': engine.scenarios['help-modelapps'] } }));
  const run = check(cut);
  if (engine.platform !== process.platform) {
    assert.equal(run.status, 2, run.stdout + run.stderr);
    assert.match(run.stdout, /^SKIPPED, NOT PASSED: /m, 'a baseline of another platform is skipped, not passed');
    return;
  }
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /NO DIGEST bearer-echo-download-retry: /);
  assert.match(run.stdout, /1 scenarios, 0 differ, \d+ without a digest/);
  assert.match(run.stdout, /RESULT: FAIL/);
});

test('check on a baseline whose commit this clone does not have — a shallow checkout — fails before it records anything, and says which commit to fetch and how', () => {
  const engine = JSON.parse(fs.readFileSync(path.join(BASELINES, 'engine.json'), 'utf8'));
  const absent = '0123456789abcdef0123456789abcdef01234567';
  const cut = path.join(root, 'absent-commit.json');
  fs.writeFileSync(cut, JSON.stringify({ ...engine, commit: absent, platform: process.platform, scenarios: { 'help-modelapps': engine.scenarios['help-modelapps'] } }));
  const run = check(cut);
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stderr, new RegExp(`^cli-differential: baseline .+ was recorded at ${absent}, which this clone does not have \\(a shallow checkout has only its own commit\\): fetch it with \`git fetch --no-tags --depth=1 origin ${absent}\`$`, 'm'));
  assert.doesNotMatch(run.stdout, /RESULT:/, 'nothing was recorded or compared');
});
