'use strict'; // @test area=support layer=entry kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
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
//   - the raw POST history (fixtures/raw-post-500-changes.json) is a valid, pinned list of exactly its eight differences, kept out of
//     the approved-changes list;
//   - every command line of the plugin has its entry scenarios, and the scenarios a committed baseline holds cannot be removed;
//   - a renumbering is recognised only when it is proven: one id of the head for one id of the base in every place, every content
//     digest recomputed and equal; two ids of the base under one id of the head, or a content change beside the ids, stays a difference;
//   - the comparison is made by origin, on both sides: literal text and a recorder id or digest that print alike are still different,
//     and a renaming refused, or origins that are missing or do not match their kept texts, keep every raw difference and fail the verdict.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile, spawnSync } = require('node:child_process');
const differential = require('../helpers/cli-differential.js');
const { REPO_ROOT } = require('../helpers/plugin-root.js');

const { record, compare, compareRenumbered, applyApproved, validateApproved, validatePins, pinOf, entriesBetween, makeNormaliser, sdkDerivedIds, outputLines, contentDigest } = differential;
const CLI = path.join(SORTED_TESTS_DIR, 'helpers', 'cli-differential.js');
const PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'cli-differential-preload.js');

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
const send = (method, subject, { headers = {}, body, ...limit } = {}) => new Promise((resolve, reject) => {
  const request = https.request(ENVIRONMENT + subject, { ...limit, method, headers: { accept: 'application/json', authorization: 'Bearer planted', ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, (response) => {
    response.resume();
    response.on('end', () => resolve(response.statusCode));
  });
  request.on('error', reject);
  if (limit.timeout) request.on('timeout', () => { request.destroy(); resolve('timed out'); });
  request.end(body);
});
const get = (subject, headers) => send('GET', subject, { headers });
(async () => {
  const statuses = [];
  // limit: the command gives the read 50 ms without a byte, then gives up on it.
  if (VARIANT === 'limit') statuses.push(await send('GET', 'WhoAmI', { timeout: 50, headers: { 'odata-maxversion': '4.0' } }));
  else statuses.push(await get('WhoAmI', VARIANT === 'drop-header' ? {} : { 'odata-maxversion': '4.0' }));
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
// The slow machine, forced: the first read is answered as usual, but only after `ms`. Node's global agent gives every socket an inactivity timer of 5 s (https.globalAgent.options.timeout), and the variant `limit` asks for
// 50 ms, so a real timer runs out in between. And the scenario that asks for a timeout: the service never answers that read.
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const firstRead = (rest) => ({ ...PLANTED, faults: [{ method: 'GET', path: /^\/api\/data\/v9\.2\/WhoAmI$/, nth: 1, ...rest }] });
const SLOW = (ms) => firstRead({ min: 0, transform: () => pause(ms).then(() => undefined) });
const SILENT = (ms) => firstRead({ transform: () => pause(ms).then(() => ({ silent: true })) });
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
    ['first', plugins.none, PLANTED], ['second', plugins.none, PLANTED], ['texts', plugins.none, PLANTED, { texts: true }], ['exit-texts', plugins.exit, PLANTED, { texts: true }], ['fault', plugins.none, FAULTED], ['unfired', plugins.none, UNFIRED],
    ...VARIANTS.filter((v) => v !== 'none' && v !== 'follow-ups').map((v) => [v, plugins[v], PLANTED]),
    ['late-a', plugins['follow-ups'], DELAY_A], ['late-b', plugins['follow-ups'], DELAY_B],
    ['late-a-unsequenced', plugins['follow-ups'], UNSEQUENCED_A()], ['late-b-unsequenced', plugins['follow-ups'], UNSEQUENCED_B()],
  ];
  const limit = plant(root, 'limit');
  runs.push(['slow', plugins.none, SLOW(6500)], ['limit', limit, PLANTED], ['limit-slow', limit, SLOW(1000)], ['silent', limit, SILENT(0)], ['silent-slow', limit, SILENT(1000)]);
  const ofPlugin = differential.SCENARIOS.filter((s) => ['raw-read-401', 'verify-429-delay', 'verify-401-in-flight'].includes(s.id));
  const again = differential.SCENARIOS.filter((s) => s.id === 'verify-401-in-flight');
  const [done, plugin, second] = await Promise.all([
    Promise.all(runs.map(([, planted, scenario, options]) => record(planted, { scenarios: [scenario], jobs: 1, root, ...options }))),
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

// The real clock is the machine's: a socket that is quiet for longer than a limit, because the machine is slow, must not show in a recording.
test('a slow answer is no timeout: neither the agent\'s own limit of 5 s nor one the command asks for runs out on the machine\'s clock', () => {
  assert.deepEqual(differences('slow'), [], shown(differences('slow')));
  for (const name of ['first', 'slow', 'limit', 'limit-slow']) {
    const { requests, problems, exit } = recordings[name].scenarios.planted;
    assert.deepEqual([exit, problems, requests[0].status, requests[0].how, requests.map((r) => r.timeouts)], [0, [], 200, 'end', requests.map(() => undefined)], name);
  }
  assert.deepEqual(compare(recordings.limit, recordings['limit-slow']), []);
});

test('a timeout the scenario asks for is recorded, compared, and on the recorder\'s clock, however fast the machine is', () => {
  for (const name of ['silent', 'silent-slow']) {
    const { requests, problems, stdout } = recordings[name].scenarios.planted;
    assert.deepEqual([problems, requests[0].timeouts, requests[0].status, requests[0].arrived, requests[0].fault], [[], 1, null, 'unanswered', 1], `${name}: ${JSON.stringify(requests[0])}`);
    assert.deepEqual(requests.slice(1).map((r) => r.timeouts), requests.slice(1).map(() => undefined), name);
    // 50 ms of waiting, then the run's own 5 + 7 + 3 + 1100.
    assert.deepEqual(stdout, ['planted <id 1> at 2025-01-01T00:00:01.165Z', ''], name);
  }
  assert.deepEqual(compare(recordings.silent, recordings['silent-slow']), []);
  // And it is compared: the same recording without it differs in that alone.
  const without = structuredClone(recordings.silent);
  delete without.scenarios.planted.requests[0].timeouts;
  assert.equal(shown(compare(recordings.silent, without)), 'planted requests #1 changed GET /api/data/v9.2/WhoAmI timeouts: 1 -> null');
  assert.ok(compare(recordings.limit, recordings.silent).some((d) => d.part === 'requests'));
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
    const baseline = JSON.parse(fs.readFileSync(path.join(SORTED_TESTS_DIR, 'fixtures', 'cli-baselines', `${name}.json`), 'utf8'));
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
  why: 'a planted change', affected: 'none', changelog: null, test: 'support/cli-differential.test.js', ...over,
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

// fixtures/raw-post-500-changes.json: what sending a raw POST once changed in scenario raw-post-500 since the 2.28.0 release, for
// `compare <release> <today> --approved` to apply. It is history, not an approval: a comparison of a change with its parent applies
// the entries the change adds to approved-changes.json, and would count these stale, so they are kept in a list of their own.
test('the raw POST history names, exactly and pinned, the eight differences of a POST sent once, outside the approved list', () => {
  const history = JSON.parse(fs.readFileSync(path.join(SORTED_TESTS_DIR, 'fixtures', 'raw-post-500-changes.json'), 'utf8'));
  // Without its pins the list's checks would not read them (entriesBetween checks pins only when the list has them).
  assert.deepEqual(Object.keys(history.pins).sort(), history.entries.map((e) => e.id).sort());
  assert.deepEqual(entriesBetween({ entries: [] }, history).problems, []);
  assert.equal(history.entries.length, 8);
  for (const e of history.entries) {
    assert.deepEqual([e.match.scenarios, e.count, typeof e.match.subject, e.match.subjectPattern, e.match.platform], [['raw-post-500'], 1, 'string', undefined, undefined], e.id);
  }
  const approved = differential.approvedAt(null);
  assert.deepEqual(history.entries.filter((e) => approved.entries.some((a) => a.id === e.id) || e.id in approved.pins).map((e) => e.id), []);
  assert.deepEqual(approved.entries.filter((e) => e.match.scenarios.includes('raw-post-500')).map((e) => e.id), []);
  // The transition: the release's second POST and the answer it printed are gone, and the run stops with exit 1 and an unknown outcome.
  const of = (part, change) => history.entries.filter((e) => e.match.part === part && e.match.change === change).map((e) => [e.match.subject, e.before, e.after]);
  assert.deepEqual(of('exit', 'changed'), [['exit', 0, 1]]);
  assert.deepEqual(of('requests', 'removed').map(([subject, , after]) => [subject, after]), [['POST /api/data/v9.2/contoso_projects', null]]);
  assert.deepEqual(of('retries', 'removed').map(([subject]) => subject), ['after fault 1 (500) on POST /api/data/v9.2/contoso_projects: sent again with the same token after timeout 2000 (0 other requests open)']);
  assert.deepEqual(of('retries', 'added').map(([subject]) => subject), ['after fault 1 (500) on POST /api/data/v9.2/contoso_projects: not sent again']);
  assert.match(of('stderr', 'added')[0][0], /^POST outcome unknown \(HTTP 500\); this attempt was not retried\./);
  assert.deepEqual([of('stderr', 'added').length, of('stdout', 'removed').length], [2, 2]);
});

test('compare exits 0 on no difference, 1 on an unexplained one, 0 when the list explains it, 2 when it cannot compare, and 1 on recordings without their texts', () => {
  const at = (name) => path.join(root, `${name}.json`);
  // The planted run filed under a scenario id the list may name (the list's checks refuse an id that is not in SCENARIOS). The recordings
  // compared keep their texts, as `record` and `diff` make them: only proven origins can pass.
  const as = (recording) => ({ ...recording, scenarios: { 'raw-read': recording.scenarios.planted } });
  fs.writeFileSync(at('first'), JSON.stringify(as(recordings.texts)));
  fs.writeFileSync(at('exit'), JSON.stringify(as(recordings['exit-texts'])));
  fs.writeFileSync(at('plain'), JSON.stringify(as(recordings.first)));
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
  assert.equal(exit(at('plain'), at('plain')), 1, 'the same recording without its texts proves nothing');
});
// Renumbering. Ids are named by the order they first appear (makeNormaliser), so a read added before them renames every later id, and
// each request, line and file that holds one differs. The comparison accepts a renaming only when it is proven, and compares what is
// left as any other difference.
const digest16 = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex').slice(0, 16);
// What the recorder emits as it names a value is marked by ORIGIN, not by how it looks: each ordinal name it gives (`<id 3>`, `<record 1>`,
// `<text digest of document 2>`) is wrapped in OPEN … CLOSE, and each content digest it computes over a kept text is DIGEST_OPEN <digest of
// the marked text> '.' <digest of the plain text> DIGEST_CLOSE. A recording made with its texts holds the plain parts (exactly as one made
// without) and, beside them, `origins`: the same parts marked, and the marked text behind each marked digest. Literal text — a product's
// own `<id 2>`, a 16-hex tag it printed — is never marked, so it is compared as it is. Here a name written `[[<id 1>]]` is literal text.
// A digest the recorder computed over what it did not keep (binary bytes, an empty body, a text too long to keep) is OPAQUE_OPEN … CLOSE;
// a body or file given as { opaque } is one, and one given as { literal } is a field holding literal text that merely reads as a digest.
const MARKS = { open: '\uE000', close: '\uE001', digestOpen: '\uE002', digestClose: '\uE003', opaqueOpen: '\uE004', opaqueClose: '\uE005' };
const RECORDER_NAME = /\[\[([^\]]*)\]\]|<(?:id nodash|id|ID|record|text digest of document|value digest of document) \d+(?: [a-z]+)*>/g;
// Opaque digests are marked as the recorder under test marks them (the recorder in use writes them in the form its comparison reads).
const opaqueOf = (d) => `${differential.ORIGIN_MARKS.opaqueOpen || ''}${d}${differential.ORIGIN_MARKS.opaqueClose || ''}`;
function scenarioOf({ requests = [], stdout = [], files = {}, texts = true }) {
  const markOf = (text) => text.replace(RECORDER_NAME, (m, literal) => (literal !== undefined ? literal : `${MARKS.open}${m}${MARKS.close}`));
  const plainOf = (text) => text.replace(RECORDER_NAME, (m, literal) => (literal !== undefined ? literal : m));
  const marked = {};
  const keep = (text) => {
    if (text && text.opaque !== undefined) return { plain: text.opaque, marked: opaqueOf(text.opaque) };
    if (text && text.literal !== undefined) return { plain: text.literal, marked: text.literal };
    const d = digest16(plainOf(text));
    const m = markOf(text);
    marked[digest16(m)] = m;
    return { plain: d, marked: `${MARKS.digestOpen}${digest16(m)}.${d}${MARKS.digestClose}` };
  };
  const build = (side) => {
    const of = side === 'plain' ? plainOf : markOf;
    return {
      requests: requests.map(([line, body]) => ({ line: of(line), headers: ['Host: contoso.crm.dynamics.com'], body: body === undefined ? null : keep(body)[side], status: 200, how: 'ended', arrived: 200 })),
      unmatched: [], tokens: [], retries: [], spawns: [], waits: [], stdout: stdout.map(of), stderr: [], fileOps: null,
      files: Object.fromEntries(Object.entries(files).map(([name, content]) => [of(name), `created file 666 ${keep(content)[side]}`])),
      problems: [],
    };
  };
  return {
    exit: 0, timedOut: false,
    ...build('plain'),
    ...(texts ? { origins: { marked: build('marked'), texts: marked } } : {}),
  };
}
const pairOf = (base, head) => [base, head].map((s) => ({ format: differential.FORMAT, platform: process.platform, scenarios: { 'apply-cold': s } }));

test('a read added before the ids renames them: the renaming is proven one-to-one with every content digest recomputed, and only the added read is left', () => {
  const base = scenarioOf({
    requests: [['POST /tables', '{"name":"t","id":"<id 1>"}'], ['GET /tables(<id 1>)'], ['PATCH /views(<id 2>)', '{"view":"<id 2>","table":"<id 1>"}']],
    stdout: ['made <id 1>'],
    files: { 'views/<id 2>.json': '{"id":"<id 2>","table":"<id 1>"}' },
  });
  const head = scenarioOf({
    requests: [['GET /roles?bu=<id 1>'], ['POST /tables', '{"name":"t","id":"<id 2>"}'], ['GET /tables(<id 2>)'], ['PATCH /views(<id 3>)', '{"view":"<id 3>","table":"<id 2>"}']],
    stdout: ['made <id 2>'],
    files: { 'views/<id 3>.json': '{"id":"<id 3>","table":"<id 2>"}' },
  });
  const [a, b] = pairOf(base, head);
  assert.ok(compare(a, b).length > 5, 'unproven, every renamed id is a difference');
  const proven = compareRenumbered(a, b);
  assert.deepEqual(proven.differences.map((d) => [d.part, d.change, d.subject]), [['requests', 'added', 'GET /roles?bu=<id new 1>']]);
  assert.deepEqual(proven.refused, []);
  assert.equal(proven.renumbered.length, 1);
  const [proof] = proven.renumbered;
  assert.deepEqual(proof.mapping, { 'id 2': 'id 1', 'id 3': 'id 2' });
  assert.equal(proof.newIds, 1);
  // The two bodies and the file hold renamed ids: their digests were recomputed over the renamed text, and equal the base's.
  assert.equal(proof.digests, 3);
});

test('a renaming that is not one-to-one, or a content change beside the ids, is not explained away', () => {
  // One id of the head where the base has two: not a renaming. Every raw difference stays.
  const [a, b] = pairOf(
    scenarioOf({ requests: [['GET /a(<id 1>)'], ['GET /b(<id 2>)']] }),
    scenarioOf({ requests: [['GET /x(<id 1>)'], ['GET /a(<id 2>)'], ['GET /b(<id 2>)']] }),
  );
  const merged = compareRenumbered(a, b);
  assert.deepEqual(merged.differences, compare(a, b));
  assert.deepEqual(merged.renumbered, []);
  assert.equal(merged.refused.length, 1);
  assert.match(merged.refused[0].reason, /one-to-one/);
  // A renaming that holds, with a body that changed beside its ids: the changed body is a difference after the renaming.
  const [c, d] = pairOf(
    scenarioOf({ requests: [['GET /t(<id 1>)'], ['POST /t', '{"id":"<id 1>","n":1}']] }),
    scenarioOf({ requests: [['GET /x(<id 1>)'], ['GET /t(<id 2>)'], ['POST /t', '{"id":"<id 2>","n":2}']] }),
  );
  const changed = compareRenumbered(c, d);
  assert.ok(changed.differences.some((x) => x.part === 'requests' && x.change === 'changed' && x.subject === 'POST /t body'), shown(changed.differences));
  // Without the texts a recording keeps on request, nothing is renamed or proven: every plain difference is kept, and the comparison is refused.
  const [e, f] = pairOf(scenarioOf({ requests: [['GET /t(<id 1>)']], texts: false }), scenarioOf({ requests: [['GET /x(<id 1>)'], ['GET /t(<id 2>)']], texts: false }));
  const unproven = compareRenumbered(e, f);
  assert.deepEqual([unproven.differences, unproven.renumbered], [compare(e, f), []]);
  assert.equal(unproven.refused.length, 1);
  assert.match(unproven.refused[0].reason, /base recording's origins are not proven: .*without its texts.*head recording's origins are not proven: .*without its texts/);
});

// The renaming touches only what the recorder emitted. A file the product wrote that holds the TEXT `<id 1>` in the base and `<id 2>` in
// the head changed, whatever a proven renaming of the recorder's own names maps `<id 2>` to: it is still a difference.
test('a changed literal file value that looks like an id name is a difference after a proven renaming', () => {
  const [a, b] = pairOf(
    scenarioOf({ requests: [['GET /t(<id 1>)']], files: { 'notes.txt': 'see [[<id 1>]]' } }),
    scenarioOf({ requests: [['GET /x(<id 1>)'], ['GET /t(<id 2>)']], files: { 'notes.txt': 'see [[<id 2>]]' } }),
  );
  const proven = compareRenumbered(a, b);
  assert.equal(proven.renumbered.length, 1, 'the recorder\'s own names were renamed');
  assert.deepEqual(proven.renumbered[0].mapping, { 'id 2': 'id 1' });
  assert.deepEqual(proven.differences.map((d) => [d.part, d.change, d.subject]), [['requests', 'added', 'GET /x(<id new 1>)'], ['files', 'changed', 'notes.txt']], shown(proven.differences));
});

// Only a digest the recorder computed over a text it kept is recomputed. A tag the product printed whose hex happens to equal such a
// digest is the product's own text: it changed from the base's tag, and stays a difference.
test('a changed output tag whose hex equals a kept digest is a difference after a proven renaming', () => {
  const bodyOf = (n) => `{"id":"<id ${n}>"}`;
  const [a, b] = pairOf(
    scenarioOf({ requests: [['POST /t', bodyOf(1)]], stdout: [`tag ${digest16(bodyOf(1))}`] }),
    scenarioOf({ requests: [['GET /x(<id 1>)'], ['POST /t', bodyOf(2)]], stdout: [`tag ${digest16(bodyOf(2))}`] }),
  );
  const proven = compareRenumbered(a, b);
  assert.equal(proven.renumbered.length, 1, 'the recorder\'s own names were renamed');
  // A text part is compared line by line, so the changed tag is the base's line removed and the head's added.
  assert.deepEqual(proven.differences.map((d) => [d.part, d.change]), [['requests', 'added'], ['stdout', 'removed'], ['stdout', 'added']], shown(proven.differences));
});

// The comparison itself is made on the parts marked by origin, on both sides, and only its result is printed plain: so a change of
// origin is a difference even where both sides print alike, and the report says that it is one.
const triples = (list) => list.map((d) => [d.part, d.change, d.subject]);
const originChanges = (list) => list.filter((d) => d.origin === 'changed').map((d) => [d.part, d.change, d.subject]);

test('a consistent renaming of every id, in requests, printed lines, file names and kept contents, leaves no difference', () => {
  const sideOf = (x, y) => scenarioOf({
    requests: [[`GET /a(<id ${x}>)`], ['POST /b', `{"x":"<id ${y}>","a":"<id ${x}>"}`]],
    stdout: [`made <id ${x}> and <id ${y}>`],
    files: { [`v/<id ${y}>.json`]: `{"a":"<id ${x}>"}` },
  });
  const [a, b] = pairOf(sideOf(1, 2), sideOf(2, 1));
  assert.ok(compare(a, b).length > 0, 'unproven, the renamed ids differ');
  const proven = compareRenumbered(a, b);
  assert.deepEqual(proven.differences, [], shown(proven.differences));
  assert.deepEqual(proven.refused, []);
  assert.deepEqual(proven.renumbered.map((r) => r.mapping), [{ 'id 1': 'id 2', 'id 2': 'id 1' }]);
});

test('literal text in the base that the head writes as a recorder id renamed to the same spelling is a change of origin, in a file and in the output', () => {
  const [a, b] = pairOf(
    scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: ['see [[<id 1>]]'], files: { 'notes.txt': 'see [[<id 1>]]' } }),
    scenarioOf({ requests: [['GET /x(<id 1>)'], ['GET /t(<id 2>)']], stdout: ['see <id 2>'], files: { 'notes.txt': 'see <id 2>' } }),
  );
  const proven = compareRenumbered(a, b);
  assert.deepEqual(proven.renumbered.map((r) => r.mapping), [{ 'id 2': 'id 1' }]);
  const expected = [['stdout', 'removed', 'see <id 1>'], ['stdout', 'added', 'see <id 1>'], ['files', 'changed', 'notes.txt']];
  assert.deepEqual(triples(proven.differences), [['requests', 'added', 'GET /x(<id new 1>)'], ...expected], shown(proven.differences));
  assert.deepEqual(originChanges(proven.differences), expected);
  assert.match(shown(proven.differences.slice(1)), /^(?:.*origin changed.*\n?){3}$/);
});

test('a recorder id in the base that the head writes as the same literal text is a change of origin, also when every plain part is equal', () => {
  const expected = [['stdout', 'removed', 'see <id 1>'], ['stdout', 'added', 'see <id 1>'], ['files', 'changed', 'notes.txt']];
  const [a, b] = pairOf(
    scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: ['see <id 1>'], files: { 'notes.txt': 'see <id 1>' } }),
    scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: ['see [[<id 1>]]'], files: { 'notes.txt': 'see [[<id 1>]]' } }),
  );
  assert.deepEqual(compare(a, b), [], 'the plain parts are equal');
  const equalPlain = compareRenumbered(a, b);
  assert.deepEqual(triples(equalPlain.differences), expected, shown(equalPlain.differences));
  assert.deepEqual(originChanges(equalPlain.differences), expected);
  assert.deepEqual([equalPlain.renumbered, equalPlain.refused], [[], []]);
  // The same change beside a proven renaming.
  const [c, d] = pairOf(
    scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: ['see <id 1>'], files: { 'notes.txt': 'see <id 1>' } }),
    scenarioOf({ requests: [['GET /x(<id 1>)'], ['GET /t(<id 2>)']], stdout: ['see [[<id 1>]]'], files: { 'notes.txt': 'see [[<id 1>]]' } }),
  );
  const renamed = compareRenumbered(c, d);
  assert.equal(renamed.renumbered.length, 1);
  assert.deepEqual(triples(renamed.differences), [['requests', 'added', 'GET /x(<id new 1>)'], ...expected], shown(renamed.differences));
  assert.deepEqual(originChanges(renamed.differences), expected);
});

test('literal and recorder spans that exchange places are a change, though the plain text and the number of recorder ids are the same', () => {
  const sideOf = (first, second) => scenarioOf({
    requests: [['GET /t(<id 1>)'], ['POST /t', `{"a":"${first}","b":"${second}"}`]],
    stdout: [`from ${first} to ${second}`],
    files: { 'notes.txt': `from ${first} to ${second}` },
  });
  const [a, b] = pairOf(sideOf('<id 1>', '[[<id 1>]]'), sideOf('[[<id 1>]]', '<id 1>'));
  assert.deepEqual(compare(a, b), [], 'the plain parts are equal');
  const result = compareRenumbered(a, b);
  const expected = [['requests', 'changed', 'POST /t body'], ['stdout', 'removed', 'from <id 1> to <id 1>'], ['stdout', 'added', 'from <id 1> to <id 1>'], ['files', 'changed', 'notes.txt']];
  assert.deepEqual(triples(result.differences), expected, shown(result.differences));
  assert.deepEqual(originChanges(result.differences), expected);
});

test('one id of the base standing for two ids of the head refuses the renaming and keeps every raw difference', () => {
  const [a, b] = pairOf(
    scenarioOf({ requests: [['GET /a(<id 1>)'], ['GET /b(<id 1>)']] }),
    scenarioOf({ requests: [['GET /x(<id 1>)'], ['GET /a(<id 2>)'], ['GET /b(<id 3>)']] }),
  );
  const result = compareRenumbered(a, b);
  assert.deepEqual(result.differences, compare(a, b));
  assert.deepEqual(result.renumbered, []);
  assert.equal(result.refused.length, 1);
  assert.match(result.refused[0].reason, /one-to-one/);
});

test('a recorder id that changes its form, its derived suffix or its kind is a changed value after a proven renaming', () => {
  const [a, b] = pairOf(
    scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: ['form <id 1>', 'suffix <id 1 lower>', 'kind <id 1>'] }),
    scenarioOf({ requests: [['GET /x(<id 1>)'], ['GET /t(<id 2>)']], stdout: ['form <ID 2>', 'suffix <id 2 upper>', 'kind <record 1>'] }),
  );
  const result = compareRenumbered(a, b);
  assert.deepEqual(result.renumbered.map((r) => r.mapping), [{ 'id 2': 'id 1' }]);
  assert.deepEqual(triples(result.differences), [
    ['requests', 'added', 'GET /x(<id new 1>)'],
    ['stdout', 'removed', 'form <id 1>'], ['stdout', 'removed', 'suffix <id 1 lower>'], ['stdout', 'removed', 'kind <id 1>'],
    ['stdout', 'added', 'form <ID 1>'], ['stdout', 'added', 'suffix <id 1 upper>'], ['stdout', 'added', 'kind <record new 1>'],
  ], shown(result.differences));
  assert.deepEqual(originChanges(result.differences), []);
});

test('a kept body or file holding a renamed id and a changed literal is still changed after its digest is recomputed', () => {
  const sideOf = (ids, word) => scenarioOf({
    requests: [...ids.slice(0, -1).map((n) => [`GET /x(<id ${n}>)`]), [`GET /t(<id ${ids.at(-1)}>)`], ['POST /t', `{"id":"<id ${ids.at(-1)}>","n":"${word}"}`]],
    files: { [`t/<id ${ids.at(-1)}>.json`]: `{"id":"<id ${ids.at(-1)}>","n":"${word}"}` },
  });
  const [a, b] = pairOf(sideOf([1], 'one'), sideOf([1, 2], 'two'));
  const result = compareRenumbered(a, b);
  assert.deepEqual(result.renumbered.map((r) => r.mapping), [{ 'id 2': 'id 1' }]);
  assert.deepEqual(triples(result.differences), [['requests', 'added', 'GET /x(<id new 1>)'], ['requests', 'changed', 'POST /t body'], ['files', 'changed', 't/<id 1>.json']], shown(result.differences));
  const body = result.differences.find((d) => d.subject === 'POST /t body');
  assert.notEqual(body.before, body.after);
});

test('a binary or unkept digest that changed is a difference after a proven renaming, compared as it is and never recomputed', () => {
  const hex = (c) => c.repeat(16);
  // `long.txt`: a text too long to keep, so its digest is opaque too.
  const sideOf = (ids, body, logo, long) => scenarioOf({
    requests: [...ids.slice(0, -1).map((n) => [`GET /x(<id ${n}>)`]), [`GET /t(<id ${ids.at(-1)}>)`], ['POST /t', { opaque: `bin:${body}` }]],
    files: { 'logo.png': { opaque: `bin:${logo}` }, 'long.txt': { opaque: long } },
  });
  const [a, b] = pairOf(sideOf([1], hex('a'), hex('1'), hex('2')), sideOf([1, 2], hex('b'), hex('3'), hex('4')));
  const result = compareRenumbered(a, b);
  assert.equal(result.renumbered.length, 1);
  assert.equal(result.renumbered[0].digests, 0, 'no opaque digest is recomputed');
  assert.deepEqual(triples(result.differences), [['requests', 'added', 'GET /x(<id new 1>)'], ['requests', 'changed', 'POST /t body'], ['files', 'changed', 'logo.png'], ['files', 'changed', 'long.txt']], shown(result.differences));
  const body = result.differences.find((d) => d.subject === 'POST /t body');
  assert.deepEqual([body.before, body.after], [`bin:${hex('a')}`, `bin:${hex('b')}`]);
  const long = result.differences.find((d) => d.subject === 'long.txt');
  assert.deepEqual([long.before, long.after], [`created file 666 ${hex('2')}`, `created file 666 ${hex('4')}`]);
});

test('a digest the recorder computed and literal text of the same hex are a change of origin, in either direction', () => {
  const text = '{"id":"<id 1>"}';
  const hex = digest16(text);
  const recorded = scenarioOf({ requests: [['GET /t(<id 1>)'], ['POST /t', text]], files: { 'f.json': text } });
  const literal = scenarioOf({ requests: [['GET /t(<id 1>)'], ['POST /t', { literal: hex }]], files: { 'f.json': { literal: hex } } });
  const expected = [['requests', 'changed', 'POST /t body'], ['files', 'changed', 'f.json']];
  for (const [base, head] of [[recorded, literal], [literal, recorded]]) {
    const [a, b] = pairOf(base, head);
    assert.deepEqual(compare(a, b), [], 'the plain parts are equal');
    const result = compareRenumbered(a, b);
    assert.deepEqual(triples(result.differences), expected, shown(result.differences));
    assert.deepEqual(originChanges(result.differences), expected);
  }
});

// Where the origin evidence is missing or inconsistent, or the renaming would make two file names one, no renaming is certified, every
// raw difference is kept (exactly the plain comparison where the origins are not proven; where they are, the comparison by origin
// without the renaming, which holds the subject of every plain difference), and the verdict fails.
const originBase = () => scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: ['see <id 1>'], files: { f: 'v <id 1> one' } });
const originHead = (options = {}) => scenarioOf({ requests: [['GET /x(<id 1>)'], ['GET /t(<id 2>)']], stdout: ['see <id 2>'], files: { f: 'v <id 2> two' }, ...options });
const keptKeyOf = (s, name) => new RegExp(`${MARKS.digestOpen}([0-9a-f]{16})\\.`).exec(s.origins.marked.files[name])[1];
function refusedWith(a, b, reason, { exact = true } = {}) {
  const result = compareRenumbered(a, b);
  assert.deepEqual(result.renumbered, [], `no renaming is certified:\n${shown(result.differences)}`);
  assert.equal(result.refused.length, 1, shown(result.differences));
  assert.match(result.refused[0].reason, reason);
  if (exact) assert.deepEqual(result.differences, compare(a, b), 'every raw difference is kept');
  const subjects = new Set(result.differences.map((d) => `${d.part} ${d.subject}`));
  for (const d of compare(a, b)) assert.ok(subjects.has(`${d.part} ${d.subject}`), `kept: ${differential.describe(d)}`);
  return result;
}

test('a kept text that is not the text its digest names certifies no renaming, and the edit it would hide stays a difference', () => {
  const tampered = originHead();
  tampered.origins.texts[keptKeyOf(tampered, 'f')] = `v ${MARKS.open}<id 2>${MARKS.close} one`;
  const result = refusedWith(...pairOf(originBase(), tampered), /does not match its kept text/);
  assert.ok(result.differences.some((d) => d.part === 'files' && d.subject === 'f'), shown(result.differences));
});

test('a digest whose text was not kept certifies no renaming', () => {
  const missing = originHead();
  delete missing.origins.texts[keptKeyOf(missing, 'f')];
  refusedWith(...pairOf(originBase(), missing), /no kept text/);
});

test('a side recorded without its texts certifies no renaming, also when both sides print alike, and the verdict fails', async () => {
  refusedWith(...pairOf(originBase(), originHead({ texts: false })), /without its texts/);
  const alike = scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: ['see [[<id 1>]]'], files: { f: 'v [[<id 1>]] one' }, texts: false });
  assert.deepEqual(refusedWith(...pairOf(originBase(), alike), /without its texts/).differences, []);
  // The command's verdict fails on a refused renaming, whatever the approved list explains.
  const dir = fs.mkdtempSync(path.join(root, 'refused-'));
  const files = pairOf(originBase(), alike).map((recording, i) => {
    const file = path.join(dir, `${i}.json`);
    fs.writeFileSync(file, JSON.stringify(recording));
    return file;
  });
  const lines = [];
  assert.equal(await differential.main(['compare', ...files], root, (line) => lines.push(line)), 1, lines.join('\n'));
  assert.match(lines.join('\n'), /NOT RENUMBERED apply-cold: .*without its texts/);
  assert.match(lines.join('\n'), /RESULT: FAIL/);
});

// Plain equality is never proof: two recordings without their texts cannot tell literal text from a recorder id that reads the same.
const compareFiles = async (pair, name) => {
  const dir = fs.mkdtempSync(path.join(root, `${name}-`));
  const files = pair.map((recording, i) => {
    const file = path.join(dir, `${i}.json`);
    fs.writeFileSync(file, JSON.stringify(recording));
    return file;
  });
  const lines = [];
  const code = await differential.main(['compare', ...files], root, (line) => lines.push(line));
  return { code, lines };
};

test('two sides recorded without their texts certify nothing, also when every plain part is equal, and the verdict fails', async () => {
  const literal = scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: ['see [[<id 1>]]'], files: { f: 'v [[<id 1>]] one' }, texts: false });
  const generated = scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: ['see <id 1>'], files: { f: 'v <id 1> one' }, texts: false });
  const pair = pairOf(literal, generated);
  assert.deepEqual(compare(...pair), [], 'the plain parts are equal');
  const result = refusedWith(...pair, /base recording's origins are not proven: .*without its texts.*head recording's origins are not proven/);
  assert.deepEqual(result.differences, []);
  const { code, lines } = await compareFiles(pair, 'unproven');
  assert.equal(code, 1, lines.join('\n'));
  assert.match(lines.join('\n'), /NOT RENUMBERED apply-cold: the base recording's origins are not proven/);
  assert.match(lines.join('\n'), /RESULT: FAIL/);
  assert.doesNotMatch(lines.join('\n'), /RESULT: PASS/);
  // The base alone without its texts is refused as the head alone is.
  refusedWith(...pairOf({ ...originBase(), origins: undefined }, originHead()), /base recording's origins are not proven: .*without its texts/);
});

test('origins without their marked parts, or with marked parts or kept texts of another shape, certify nothing and keep every raw difference', async () => {
  const broken = {
    'no marked parts': (o) => { delete o.marked; },
    'marked parts that are text': (o) => { o.marked = 'marked'; },
    'marked parts that are a list': (o) => { o.marked = []; },
    'marked requests that are text': (o) => { o.marked.requests = 'GET /t'; },
    'marked files that are null': (o) => { o.marked.files = null; },
    'a marked part left out': (o) => { delete o.marked.stdout; },
    'origins that are text': (o, s) => { s.origins = 'origins'; },
    'kept texts that are a list': (o) => { o.texts = []; },
  };
  for (const [name, breakIt] of Object.entries(broken)) {
    const head = originHead();
    breakIt(head.origins, head);
    const pair = pairOf(originBase(), head);
    let result;
    assert.doesNotThrow(() => { result = refusedWith(...pair, /head recording's origins are not proven/); }, name);
    assert.ok(result.differences.length > 0, name);
    const { code, lines } = await compareFiles(pair, 'shape');
    assert.equal(code, 1, `${name}\n${lines.join('\n')}`);
    assert.match(lines.join('\n'), /RESULT: FAIL/, name);
  }
});

test('a change of origin on lines too long to print whole is still named on each of their differences', async () => {
  const tail = ' '.concat('x'.repeat(600));
  const pair = pairOf(
    scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: [`one [[<id 1>]]${tail}`, `two [[<id 1>]]${tail}`] }),
    scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: [`one <id 1>${tail}`, `two <id 1>${tail}`] }),
  );
  const result = compareRenumbered(...pair);
  const changes = originChanges(result.differences).filter(([part]) => part === 'stdout');
  assert.ok(changes.length >= 2, shown(result.differences));
  const { code, lines } = await compareFiles(pair, 'long');
  assert.equal(code, 1, lines.join('\n'));
  const printed = lines.filter((line) => / stdout #/.test(line));
  assert.equal(printed.length, changes.length, lines.join('\n'));
  for (const line of printed) {
    assert.match(line, /… \(\d+ characters\)/, 'the line is cut');
    assert.match(line, /\(origin changed: /, line);
  }
});

// A scenario is either the recorder's standalone absence marker ({ absent }: it did not run) or a run with every part the recorder writes,
// plain and marked, each of its kind. Anything else is refused before a comparison is chosen: the command fails and never passes, though
// both sides are alike, and nothing it lacks is read as empty.
const RUN_PARTS = ['requests', 'unmatched', 'tokens', 'retries', 'spawns', 'waits', 'stdout', 'stderr', 'fileOps', 'files', 'problems'];
const fullRun = () => scenarioOf({ requests: [['GET /t(<id 1>)'], ['POST /t', '{"id":"<id 1>"}']], stdout: ['made <id 1>'], files: { f: 'v <id 1>' } });
async function refusedByCommand(pair, reason, name) {
  let result;
  assert.doesNotThrow(() => { result = compareRenumbered(...pair); }, name);
  assert.equal(result.refused.length, 1, `${name}: ${JSON.stringify(result.refused)}`);
  assert.match(result.refused[0].reason, reason, name);
  const { code, lines } = await compareFiles(pair, 'shape');
  const text = lines.join('\n');
  assert.equal(code, 1, `${name}\n${text}`);
  assert.match(text, /NOT RENUMBERED apply-cold: /, name);
  assert.match(text, /RESULT: FAIL/, name);
  assert.doesNotMatch(text, /RESULT: PASS/, name);
}

test('recording comparison refuses filenames that only differ by their origin marks', async () => {
  const clean = () => scenarioOf({ files: { '<id 1>.txt': 'kept' } });
  const colliding = () => {
    const run = clean();
    // The literal key comes first, so simply stripping marks and rebuilding the map would overwrite it with the recorded key.
    run.origins.marked.files = {
      '<id 1>.txt': `created file 666 ${opaqueOf(digest16('shadowed'))}`,
      ...run.origins.marked.files,
    };
    return run;
  };
  for (const [label, pair, sides] of [
    ['both', pairOf(colliding(), colliding()), ['base', 'head']],
    ['base', pairOf(colliding(), clean()), ['base']],
    ['head', pairOf(clean(), colliding()), ['head']],
  ]) {
    const { code, lines } = await compareFiles(pair, 'colliding-filenames');
    const text = lines.join('\n');
    assert.equal(code, 1, `${label}: ${text}`);
    assert.match(lines.at(-1), /^RESULT: FAIL/);
    assert.doesNotMatch(text, /RESULT: PASS/);
    const { refused, differences } = compareRenumbered(...pair);
    assert.deepEqual(differences, []);
    assert.equal(refused.length, 1, label);
    assert.deepEqual([...refused[0].reason.matchAll(/the (base|head) recording's origins are not proven/g)].map((m) => m[1]), sides);
    assert.match(text, /NOT RENUMBERED apply-cold: .*same name after stripping origin marks/);
  }
});

test('recordings with output and no origins, each beside the same absence marker, are refused and the command fails', async () => {
  const marked = () => ({ ...scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: ['see [[<id 1>]]'], texts: false }), absent: 'scripts/apply.js' });
  await refusedByCommand(pairOf(marked(), marked()), /base recording is not of the recorded shape: .*absence marker.*head recording is not of the recorded shape/, 'marker beside output');
});

test('a run whose stdout is left out of its plain and its marked parts is not a run with no output', async () => {
  const head = scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: [] });
  delete head.stdout;
  delete head.origins.marked.stdout;
  await refusedByCommand(pairOf(scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: [] }), head), /head recording is not of the recorded shape: it has no stdout/, 'stdout left out');
});

test('an absence marker beside any part of a run is refused, on one side or on both alike', async () => {
  const full = fullRun();
  for (const key of ['exit', 'timedOut', ...RUN_PARTS, 'origins', 'volatileHits', 'unknown']) {
    const withMarker = () => ({ absent: 'scripts/apply.js', [key]: key in full ? structuredClone(full[key]) : 1 });
    await refusedByCommand(pairOf(withMarker(), withMarker()), /base recording is not of the recorded shape: .*absence marker/, `both, ${key}`);
    await refusedByCommand(pairOf({ absent: 'scripts/apply.js' }, withMarker()), /head recording is not of the recorded shape: .*absence marker/, `one, ${key}`);
  }
  await refusedByCommand(pairOf({ absent: 'scripts/apply.js' }, { absent: 7 }), /head recording is not of the recorded shape/, 'a marker that names no script');
});

test('a part missing from the plain parts, the marked parts or both, on one side or on both alike, is refused for every part kind', async () => {
  const drop = (part, where) => (s) => {
    if (where !== 'marked') delete s[part];
    if (where !== 'plain') delete s.origins.marked[part];
    return s;
  };
  for (const part of RUN_PARTS) {
    for (const where of ['plain', 'marked', 'both']) {
      const reason = where === 'marked' ? new RegExp(`origins are not proven: .*no marked ${part}`) : new RegExp(`not of the recorded shape: it has no ${part}`);
      await refusedByCommand(pairOf(fullRun(), drop(part, where)(fullRun())), reason, `head, ${where} ${part}`);
      await refusedByCommand(pairOf(drop(part, where)(fullRun()), drop(part, where)(fullRun())), reason, `both, ${where} ${part}`);
    }
  }
  for (const part of ['exit', 'timedOut']) {
    const without = () => { const s = fullRun(); delete s[part]; return s; };
    await refusedByCommand(pairOf(without(), without()), new RegExp(`it has no ${part}`), `both, ${part}`);
  }
});

test('parts of another kind, or keys the recorder never writes, are refused though both sides are alike', async () => {
  const broken = {
    'stdout as text': (s) => { s.stdout = 'made'; s.origins.marked.stdout = 'made'; },
    'files as a list': (s) => { s.files = []; s.origins.marked.files = []; },
    'fileOps as text': (s) => { s.fileOps = 'none'; s.origins.marked.fileOps = 'none'; },
    'a request without its line': (s) => { delete s.requests[0].line; delete s.origins.marked.requests[0].line; },
    'a request with a key the recorder never writes': (s) => { s.requests[0].extra = 1; s.origins.marked.requests[0].extra = 1; },
    'an exit that is text': (s) => { s.exit = '0'; },
    'a key beside the parts': (s) => { s.extra = 1; },
    'a key beside the marked parts': (s) => { s.origins.marked.extra = 1; },
    'a key beside the origins': (s) => { s.origins.extra = 1; },
  };
  for (const [name, breakIt] of Object.entries(broken)) {
    const of = () => { const s = fullRun(); breakIt(s); return s; };
    await refusedByCommand(pairOf(of(), of()), /(?:not of the recorded shape|origins are not proven): /, name);
  }
});

test('a comparison whose recordings hold a problem prints no PASS, and its one result line comes after every problem', async () => {
  const troubled = () => {
    const s = fullRun();
    s.problems = ['the run was killed: it did not end in time'];
    s.origins.marked.problems = [...s.problems];
    return s;
  };
  const { code, lines } = await compareFiles(pairOf(troubled(), troubled()), 'problem');
  const text = lines.join('\n');
  assert.equal(code, 2, text);
  assert.doesNotMatch(text, /RESULT: PASS/);
  const results = lines.filter((line) => /^RESULT: /.test(line));
  assert.deepEqual(results, ['RESULT: PROBLEM'], text);
  assert.equal(lines.at(-1), 'RESULT: PROBLEM', text);
  assert.ok(lines.some((line) => /^ {2}PROBLEM base apply-cold: the run was killed/.test(line)), text);
});

// The recording around the scenarios is checked as they are: only a recording this recorder writes now — its format, a platform, a
// non-empty map of the scenarios it defines, the same ones on both sides — is compared; any other is not compared at all (exit 2).
const ownKey = (object, key, value) => Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });
async function notComparedByCommand(pair, reason, name) {
  assert.throws(() => compareRenumbered(...pair), reason, name);
  const dir = fs.mkdtempSync(path.join(root, 'envelope-'));
  const files = pair.map((recording, i) => {
    const file = path.join(dir, `${i}.json`);
    fs.writeFileSync(file, JSON.stringify(recording));
    return file;
  });
  const lines = [];
  await assert.rejects(differential.main(['compare', ...files], root, (line) => lines.push(line)), reason, name);
  assert.doesNotMatch(lines.join('\n'), /RESULT:/, name);
  return files;
}

test('a recording of a format this recorder does not write, without scenarios, or with keys it never writes is not compared, though both sides are alike', async () => {
  const alike = (change) => pairOf(fullRun(), fullRun()).map((recording) => { change(recording); return recording; });
  const broken = {
    'a later format': [(r) => { r.format = differential.FORMAT + 1; }, /format/],
    'an earlier format': [(r) => { r.format = differential.FORMAT - 1; }, /format/],
    'a format that is text': [(r) => { r.format = String(differential.FORMAT); }, /format/],
    'no format': [(r) => { delete r.format; }, /format/],
    'scenarios that are an empty list': [(r) => { r.scenarios = []; }, /scenarios/],
    'no scenario': [(r) => { r.scenarios = {}; }, /scenarios/],
    'scenarios that are null': [(r) => { r.scenarios = null; }, /scenarios/],
    'no scenarios': [(r) => { delete r.scenarios; }, /scenarios/],
    'a scenario this recorder does not define': [(r) => { r.scenarios = { 'no-such-scenario': fullRun() }; }, /no-such-scenario/],
    'a platform this recorder does not know': [(r) => { r.platform = 'plan9'; }, /platform/],
    'no platform': [(r) => { delete r.platform; }, /platform/],
    'a commit that is not one': [(r) => { r.commit = 7; }, /commit/],
  };
  for (const name of ['extra', 'valueOf', 'toString', '__proto__', 'constructor']) broken[`a key named ${name}`] = [(r) => { ownKey(r, name, 1); }, new RegExp(`never writes: ${name}`)];
  for (const [name, [change, reason]] of Object.entries(broken)) await notComparedByCommand(alike(change), reason, name);
  // The scenarios each side holds are required of the other.
  const [a, b] = pairOf(fullRun(), fullRun());
  b.scenarios['raw-read'] = fullRun();
  await notComparedByCommand([a, b], /raw-read/, 'a scenario on one side only');
  // As a command: exit 2, and no result line.
  const files = await notComparedByCommand(alike(broken['a later format'][0]), /format/, 'a later format, again');
  const run = spawnSync(process.execPath, [CLI, 'compare', ...files], { encoding: 'utf8' });
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.doesNotMatch(run.stdout, /RESULT:/);
  assert.match(run.stderr, /format/);
});

test('a field the recorder never writes is refused at every level of a scenario, also one named as a property every object inherits; a file so named is a file', async () => {
  const levels = {
    run: (s) => s,
    request: (s) => [s.requests[0], s.origins.marked.requests[0]],
    'marked request': (s) => s.origins.marked.requests[0],
    origins: (s) => s.origins,
    'marked parts': (s) => s.origins.marked,
    'values replaced': (s) => { s.volatileHits = { id: 1 }; return s.volatileHits; },
  };
  for (const [level, at] of Object.entries(levels)) {
    for (const name of ['valueOf', 'toString', '__proto__', 'constructor', 'hasOwnProperty', 'extra']) {
      const of = () => {
        const s = fullRun();
        for (const object of [at(s)].flat()) ownKey(object, name, 1);
        return s;
      };
      await refusedByCommand(pairOf(of(), of()), new RegExp(`(?:not of the recorded shape|origins are not proven): .*${name}`), `${level}, ${name}`);
      await refusedByCommand(pairOf(fullRun(), of()), new RegExp(`head recording(?: is not of the recorded shape|'s origins are not proven): .*${name}`), `${level}, ${name}, head only`);
    }
  }
  // File names are the recorder's data, not its fields: a file named after an inherited property is compared as any other file.
  const inherited = Object.fromEntries([['f', 'v <id 1>'], ['toString', 'one'], ['__proto__', 'two'], ['valueOf', 'three']]);
  const result = compareRenumbered(...pairOf(fullRun(), scenarioOf({ requests: [['GET /t(<id 1>)'], ['POST /t', '{"id":"<id 1>"}']], stdout: ['made <id 1>'], files: inherited })));
  assert.deepEqual(result.refused, []);
  assert.deepEqual(triples(result.differences), [['files', 'added', '__proto__'], ['files', 'added', 'toString'], ['files', 'added', 'valueOf']], shown(result.differences));
  for (const d of result.differences) assert.equal(d.before, null, shown([d]));
});

test('origin marks that do not pair, nest, name no recorder span, or stand in a kept text are refused before any mark is stripped', async () => {
  const span = `${MARKS.open}<id 1>${MARKS.close}`;
  const inStdout = (marked) => (s) => { s.origins.marked.stdout[0] = s.origins.marked.stdout[0].replace(span, marked); };
  const keptBody = (extra) => (s) => {
    const [, key, plain] = new RegExp(`^${MARKS.digestOpen}([0-9a-f]{16})\\.([0-9a-f]{16})${MARKS.digestClose}$`).exec(s.origins.marked.requests[1].body);
    const text = `${s.origins.texts[key]}${extra}`;
    delete s.origins.texts[key];
    s.origins.texts[digest16(text)] = text;
    s.origins.marked.requests[1].body = `${MARKS.digestOpen}${digest16(text)}.${plain}${MARKS.digestClose}`;
  };
  const broken = {
    'an unmatched closing mark': inStdout(`${span}${MARKS.close}`),
    'an unmatched opening mark': inStdout(`${MARKS.open}${span}`),
    'a span inside a span': inStdout(`${MARKS.open}${span}${MARKS.close}`),
    'an empty opaque span inside a recorder name': inStdout(`${MARKS.open}<id 1>${MARKS.opaqueOpen}${MARKS.opaqueClose}${MARKS.close}`),
    'an unmatched closing digest mark': inStdout(`${span}${MARKS.digestClose}`),
    'an unmatched closing opaque mark': inStdout(`${span}${MARKS.opaqueClose}`),
    'a span that is no name the recorder gives': (s) => { s.stdout[0] = 'made hello'; s.origins.marked.stdout[0] = `made ${MARKS.open}hello${MARKS.close}`; },
    'an unmatched closing mark in a file name': (s) => {
      const [name] = Object.keys(s.origins.marked.files);
      const value = s.origins.marked.files[name];
      delete s.origins.marked.files[name];
      s.origins.marked.files[`${name}${MARKS.close}`] = value;
    },
    'an unmatched opening mark in a kept text': keptBody(MARKS.open),
    'an unmatched closing mark in a kept text': keptBody(MARKS.close),
    'a closing digest mark in a kept text': keptBody(MARKS.digestClose),
    'a closing opaque mark in a kept text': keptBody(MARKS.opaqueClose),
    'a kept text, referred to by nothing, with an unmatched mark': (s) => { const text = `x${MARKS.close}`; s.origins.texts[digest16(text)] = text; },
    'a kept text filed under another digest': (s) => { s.origins.texts['0123456789abcdef'] = 'x'; },
  };
  for (const [name, breakIt] of Object.entries(broken)) {
    const of = () => { const s = fullRun(); breakIt(s); return s; };
    await refusedByCommand(pairOf(of(), of()), /origins are not proven: .*(?:origin marks that are not well formed|kept text)/, name);
    await refusedByCommand(pairOf(fullRun(), of()), /head recording's origins are not proven: /, `${name}, head only`);
  }
});

test('a refused recording keeps the line and file differences of its intact parts, and names only the part that is not of the recorded shape', () => {
  const run = (stdout, files) => scenarioOf({ requests: [['GET /t(<id 1>)']], stdout, files });
  const base = run(['one', 'two', 'three', 'four'], { a: 'first', b: 'second', c: 'third' });
  const head = run(['one more', 'two more', 'three more', 'four more'], { a: 'first changed', b: 'second changed', c: 'third' });
  delete head.stderr;
  delete head.origins.marked.stderr;
  const result = compareRenumbered(...pairOf(base, head));
  assert.equal(result.refused.length, 1);
  assert.match(result.refused[0].reason, /head recording is not of the recorded shape: it has no stderr/);
  const stdout = triples(result.differences.filter((d) => d.part === 'stdout'));
  assert.deepEqual(stdout, [
    ...['one', 'two', 'three', 'four'].map((line) => ['stdout', 'removed', line]),
    ...['one more', 'two more', 'three more', 'four more'].map((line) => ['stdout', 'added', line]),
  ], shown(result.differences));
  assert.deepEqual(triples(result.differences.filter((d) => d.part === 'files')), [['files', 'changed', 'a'], ['files', 'changed', 'b']], shown(result.differences));
  // The part left out is named once, as a part.
  assert.deepEqual(triples(result.differences.filter((d) => d.part === 'stderr')), [['stderr', 'removed', 'apply-cold stderr']], shown(result.differences));
  assert.deepEqual(result.differences.filter((d) => !['stdout', 'files', 'stderr'].includes(d.part)), [], shown(result.differences));
});

test('recording comparison reports intact stdout and file differences beside a malformed problem', async () => {
  const base = scenarioOf({ stdout: ['before'], files: { 'notes.txt': 'one' } });
  const head = scenarioOf({ stdout: ['after'], files: { 'notes.txt': 'two' } });
  // JSON can carry a non-callable toString; interpolating this entry would abort before printing the refusal or differences.
  head.problems = head.origins.marked.problems = [{ toString: null }];
  const { code, lines } = await compareFiles(pairOf(base, head), 'malformed-problem');
  const text = lines.join('\n');
  assert.equal(code, 1, text);
  assert.match(text, /NOT RENUMBERED apply-cold: .*its problems/);
  assert.deepEqual(lines.filter((line) => /^  UNEXPLAINED apply-cold (?:stdout|files)\b/.test(line)).map((line) => line.split(': ')[0]), [
    '  UNEXPLAINED apply-cold stdout #1 removed before',
    '  UNEXPLAINED apply-cold stdout #1 added after',
    '  UNEXPLAINED apply-cold files changed notes.txt',
  ], text);
  assert.deepEqual(lines.filter((line) => /^  PROBLEM /.test(line)), [], text);
  assert.match(lines.at(-1), /^RESULT: FAIL/);
  assert.doesNotMatch(text, /RESULT: PASS/);
});

test('recording report digest preserves the CLI report when parsed problems are too deep to serialize', () => {
  const recording = (text, problems) => {
    const run = scenarioOf({ stdout: [text] });
    run.fileOps = run.origins.marked.fileOps = [];
    run.files = run.origins.marked.files = { 'draft.tsv': text };
    run.problems = run.origins.marked.problems = problems;
    return run;
  };
  const dir = fs.mkdtempSync(path.join(root, 'deep-problem-'));
  const depth = 16000;
  const problem = `{"toString":null,"details":${'['.repeat(depth)}{"1":0}${']'.repeat(depth)}}`;
  // Insert the problem as JSON text: the input is parseable even though it cannot be produced by JSON.stringify.
  const files = pairOf(recording('a', []), recording('b', ['problem-placeholder'])).map((input, i) => {
    const file = path.join(dir, `${i}.json`);
    const text = JSON.stringify(input).replaceAll('"problem-placeholder"', problem);
    assert.doesNotThrow(() => JSON.parse(text));
    fs.writeFileSync(file, text);
    return file;
  });
  const run = spawnSync(process.execPath, [CLI, 'compare', ...files], { encoding: 'utf8', timeout: 12000, windowsHide: true });
  assert.ifError(run.error);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.equal(run.stderr, '', 'the completed refusal does not print a stack');
  assert.match(run.stdout, /^  NOT RENUMBERED apply-cold: .*its problems/m);
  assert.match(run.stdout, /^  UNEXPLAINED apply-cold stdout #1 removed a\r?$/m);
  assert.match(run.stdout, /^  UNEXPLAINED apply-cold stdout #1 added b\r?$/m);
  assert.match(run.stdout, /^  UNEXPLAINED apply-cold files changed draft\.tsv: "a" -> "b"\r?$/m);
  assert.match(run.stdout, /apply-cold problems: "4f53cda18c2baa0c" -> "<not serializable>"/);
  assert.equal(run.stdout.trimEnd().split(/\r?\n/).at(-1), 'RESULT: FAIL');
  assert.doesNotMatch(run.stdout, /RESULT: PASS/);
});

for (const [label, problem] of [
  ['a BigInt', 1n],
  ['a throwing toJSON', { toJSON() { throw new Error('cannot serialize this problem'); } }],
]) {
  test(`recording report digest reports intact parts beside ${label}`, () => {
    const base = scenarioOf({ stdout: ['before'], files: { 'notes.txt': 'one' } });
    const head = scenarioOf({ stdout: ['after'], files: { 'notes.txt': 'two' } });
    head.problems = head.origins.marked.problems = [problem];
    const result = compareRenumbered(...pairOf(base, head));
    assert.equal(result.refused.length, 1);
    assert.match(result.refused[0].reason, /its problems is not a list of texts/);
    assert.deepEqual(triples(result.differences.filter((d) => d.part !== 'problems')), [
      ['stdout', 'removed', 'before'], ['stdout', 'added', 'after'], ['files', 'changed', 'notes.txt'],
    ]);
    assert.deepEqual(result.differences.filter((d) => d.part === 'problems').map((d) => [d.before, d.after]), [
      ['4f53cda18c2baa0c', '<not serializable>'],
    ]);

    // Unknown values must not compare equal just because their display markers are the same.
    const both = compareRenumbered(...pairOf(head, head));
    assert.equal(both.refused.length, 1);
    assert.deepEqual(both.differences.map((d) => [d.part, d.change, d.before, d.after]), [
      ['problems', 'changed', '<not serializable>', '<not serializable>'],
    ]);
  });
}

test('recording report digest preserves the original digest of serializable malformed parts', () => {
  for (const [problems, expected] of [
    [{ detail: { count: 2, done: true } }, 'd0c6baa8507a9652'],
    ['a\uE000<id 1>\uE001\r\nb', 'a3016cc7856235b0'],
    [[null, 3, { text: 'fixed' }], '86349b2ea8a4db5d'],
    [null, '74234e98afe7498f'],
  ]) {
    const head = fullRun();
    head.problems = problems;
    const result = compareRenumbered(...pairOf(fullRun(), head));
    assert.deepEqual(result.differences.map((d) => [d.part, d.change, d.before, d.after]), [
      ['problems', 'changed', '4f53cda18c2baa0c', expected],
    ]);
  }
});

test('recording comparison preserves a valid renaming, origin differences and a real problem beside a refused scenario', async () => {
  const pair = pairOf(
    scenarioOf({ requests: [['GET /t(<id 1>)']], stdout: ['see [[<id 1>]]'], files: { 'notes.txt': 'see [[<id 1>]]' } }),
    scenarioOf({ requests: [['GET /x(<id 1>)'], ['GET /t(<id 2>)']], stdout: ['see <id 2>'], files: { 'notes.txt': 'see <id 2>' } }),
  );
  for (const { scenarios } of pair) {
    const run = scenarios['apply-cold'];
    run.problems = run.origins.marked.problems = ['the run was killed'];
    const refused = scenarios['raw-read'] = fullRun();
    refused.problems = refused.origins.marked.problems = [{ toString: null }];
  }
  const { code, lines } = await compareFiles(pair, 'preserved-report');
  const text = lines.join('\n');
  assert.match(text, /^  RENUMBERED apply-cold: 1 ids renamed one-to-one/m);
  assert.match(text, /^  NOT RENUMBERED raw-read: /m);
  assert.deepEqual(lines.filter((line) => /^  UNEXPLAINED /.test(line)).map((line) => line.split(' (origin changed:')[0].split(': ')[0]), [
    '  UNEXPLAINED apply-cold requests #1 added GET /x(<id new 1>)',
    '  UNEXPLAINED apply-cold stdout #1 removed see <id 1>',
    '  UNEXPLAINED apply-cold stdout #1 added see <id 1>',
    '  UNEXPLAINED apply-cold files changed notes.txt',
  ], text);
  assert.equal(lines.filter((line) => line.includes('(origin changed:')).length, 3, text);
  assert.deepEqual(lines.filter((line) => /^  PROBLEM /.test(line)), [
    '  PROBLEM base apply-cold: the run was killed',
    '  PROBLEM head apply-cold: the run was killed',
  ], text);
  assert.equal(code, 2, text);
  assert.deepEqual(lines.filter((line) => /^RESULT: /.test(line)), ['RESULT: PROBLEM'], text);
  assert.equal(lines.at(-1), 'RESULT: PROBLEM');
});

test('a command prints its result only once every output it writes and every clean-up it does has succeeded', async () => {
  // compare, whose clean-up fails after the comparison passed: the failure, and no result line.
  const files = pairOf(fullRun(), fullRun()).map((recording, i) => {
    const file = path.join(fs.mkdtempSync(path.join(root, 'cleanup-')), `${i}.json`);
    fs.writeFileSync(file, JSON.stringify(recording));
    return file;
  });
  const lines = [];
  assert.equal(await differential.main(['compare', ...files], root, (line) => lines.push(line)), 0, lines.join('\n'));
  lines.length = 0;
  await assert.rejects(differential.main(['compare', ...files], root, (line) => lines.push(line), { cleanup: () => { throw new Error('EBUSY: the folder is in use'); } }), /EBUSY/);
  assert.doesNotMatch(lines.join('\n'), /RESULT:/);
  // diff, whose --out cannot be written: exit 2, the error, and no result line.
  const out = path.join(root, 'no-such-folder', 'diff.json');
  const run = spawnSync(process.execPath, [CLI, 'diff', '--base', 'HEAD', '--head', 'HEAD', '--scenarios', 'help-modelapps', '--jobs', '2', '--out', out], { encoding: 'utf8', cwd: path.join(SORTED_TESTS_DIR, '..', '..'), env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root } });
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stderr, /ENOENT/);
  assert.doesNotMatch(run.stdout, /RESULT:/, run.stdout);
});

test('a renaming that would give two files of the head one name certifies no renaming', () => {
  // The head's own literal file name `<id 1>.txt` beside its recorder id 2, which the renaming makes id 1.
  refusedWith(...pairOf(
    scenarioOf({ requests: [['GET /t(<id 1>)']], files: { '<id 1>.txt': 'a' } }),
    scenarioOf({ requests: [['GET /x(<id 1>)'], ['GET /t(<id 2>)']], files: { '<id 2>.txt': 'a', '[[<id 1>]].txt': 'b' } }),
  ), /same name/, { exact: false });
});

test('a recording made with texts keeps its parts marked by origin beside the plain ones, the text of each marked digest, and compares as one made without', () => {
  assert.deepEqual(differential.ORIGIN_MARKS, MARKS);
  const kept = recordings.texts.scenarios.planted;
  const { marked, texts } = kept.origins;
  const markedDigest = new RegExp(`${MARKS.digestOpen}([0-9a-f]{16})\\.([0-9a-f]{16})${MARKS.digestClose}`);
  const digests = [...marked.requests.map((r) => r.body), ...Object.values(marked.files).map((v) => v.split(' ').pop())].map((d) => markedDigest.exec(d || '')).filter(Boolean);
  assert.ok(digests.length > 0);
  for (const [, key, plain] of digests) {
    assert.equal(digest16(texts[key]), key, 'the marked digest names its kept marked text');
    assert.equal(digest16(differential.stripMarks(texts[key])), plain, 'and its plain half is the digest of the same text without the marks');
  }
  assert.ok(JSON.stringify(marked).includes(MARKS.open), 'the recorder\'s names are marked');
  // Dropping the marks gives the plain parts exactly; the plain parts are those of a recording made without texts.
  const strip = (value) => JSON.parse(differential.stripMarks(JSON.stringify(value)));
  for (const part of ['requests', 'stdout', 'stderr', 'fileOps', 'files']) assert.deepEqual(strip(marked[part]), kept[part], part);
  assert.equal(recordings.first.scenarios.planted.origins, undefined);
  assert.deepEqual(compare(recordings.first, recordings.texts), []);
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
    const child = spawnSync(process.execPath, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'program-fault-preload.js'), script], { encoding: 'utf8', windowsHide: true, env: { ...process.env, PROGRAM_FAULTS: JSON.stringify(faults) } });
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
    const preloads = ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'program-fault-preload.js'), '--require', path.join(SORTED_TESTS_DIR, 'helpers', 'cli-differential-preload.js')];
    const child = spawnSync(process.execPath, [...preloads, script], { encoding: 'utf8', windowsHide: true, env: { ...process.env, PROGRAM_FAULTS: JSON.stringify(faults), CLI_DIFFERENTIAL_TAPE: tape } });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), [['ENOENT', 'started'], ['ENOENT', 'started']], 'the process, and its thread');
    // The recorder: ONE process wrote the tape, and each start is on it — the thread's numbered apart from the process's — with how it ended.
    const events = fs.readFileSync(tape, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(events.filter((event) => event.e === 'start').length, 1, 'a thread is not a second process');
    assert.equal(events.filter((event) => event.e === 'clock').length, 1, 'a thread moves no time: a later command reads the same clock with and without it');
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
const BASELINES = path.join(SORTED_TESTS_DIR, 'fixtures', 'cli-baselines');
test('every scenario has a digest in each committed baseline', () => {
  const ids = differential.SCENARIOS.map((s) => s.id);
  for (const name of fs.readdirSync(BASELINES).filter((f) => f.endsWith('.json'))) {
    const baseline = JSON.parse(fs.readFileSync(path.join(BASELINES, name), 'utf8'));
    assert.deepEqual(ids.filter((id) => !(id in baseline.scenarios)), [], `${name} holds no digest for these: record ${String(baseline.commit).slice(0, 9)} with --digest again`);
  }
});

// `check` in a folder of this test's own, under the temporary folder, so that nothing is left in the suite's.
const check = (baseline) => spawnSync(process.execPath, [CLI, 'check', '--baseline', baseline], { encoding: 'utf8', cwd: path.join(SORTED_TESTS_DIR, '..', '..'), env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root } });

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

const windowsFix = require('../helpers/cumulative-data-fix.js');
const windowsFixEntries = require('../fixtures/cumulative-data-fix.json');
const windowsApply = 'data-fix-apply';
const windowsTick = 'data-fix-apply-ticking';
const windowsLegacy = 'data-fix-resume-legacy';
const windowsPlan = '<RUN>\\app\\.data-fix\\<id 5>';
const windowsLock = '<RUN>\\app\\.data-fix\\data-fix.25e7f9102f5f81b4.lock';
const windowsFinal = `${windowsPlan}\\result-002-apply.json`;
const windowsPartial = `${windowsFinal}.20cddc253d83.partial`;
const windowsBatch = `${windowsPlan}\\batches-001-apply.jsonl`;
const batchFile = 'app/.data-fix/<id 5>/batches-001-apply.jsonl';
const windowsSpawn = (exe, args, exit = 0) => `spawnSync C:\\Windows\\System32\\${exe}.exe ${JSON.stringify(args)} -> exit ${exit}`;
const readAcl = (file, exit) => windowsSpawn('cacls', [file, '/S', '/L'], exit);
const folderRead = readAcl(windowsPlan);
const accessScratch = (n) => `${windowsPlan}\\access-list-<pid>-${n}.tmp`;
const forceRemove = (file) => `rm ${file} flags force -> ok`;
const stagedWrite = `write fd:${windowsPartial} data 57a404819698bb68 -> ok`;
const flushedBatch = `fsync fd:${windowsBatch} -> ok`;
const batchIntent = `write fd:${windowsBatch} data 984295084e50181c -> ok`;

function windowsRun({ spawns = [], fileOps = [], files = {} } = {}) {
  const run = scenarioOf({ files });
  // These are already-normalized literal events; the focused recording keeps the same text on the marked side.
  run.spawns = run.origins.marked.spawns = spawns;
  run.fileOps = run.origins.marked.fileOps = fileOps;
  return run;
}

function runWindowsMatcher(base, head, approvals, platform = 'win32') {
  const pair = [base, head].map((scenarios) => ({ format: differential.FORMAT, platform, scenarios }));
  const { differences, refused } = compareRenumbered(...pair);
  assert.deepEqual(refused, []);
  return applyApproved(differences, approvals, platform);
}

function windowsInputs() {
  const empty = windowsRun();
  const scenarios = Object.fromEntries(differential.SCENARIOS.map(({ id }) => [id, empty]));
  const baseCommit = require('../fixtures/cli-baselines/engine.json').commit;
  const headCommit = '1'.repeat(40);
  const recording = (commit) => ({ commit, format: differential.FORMAT, platform: 'win32', scenarios: { ...scenarios } });
  const headList = differential.approvedAt(null);
  return { base: recording(baseCommit), head: recording(headCommit), options: { headCommit, baseList: { entries: [], pins: {} }, headList } };
}

function windowsApprovals() {
  const { base, head, options } = windowsInputs();
  return windowsFix.buildEffectiveList(base, head, options).entries;
}

function leaseEffects(suffix, before, after) {
  const staging = `${windowsLock}.${suffix}.tmp`;
  const write = (target, dig) => [
    `writeFile ${target} flags wx data ${dig} -> ok`,
    `open ${target} wx flags wx -> ok`,
    `write fd:${target} data ${dig} -> ok`,
  ];
  return [
    write(windowsLock, before),
    [...write(staging, after), `link ${staging} -> ${windowsLock} -> ok`, forceRemove(staging)],
  ];
}

function windowsVector() {
  const approval = `${windowsPlan}\\approval.json`;
  const send = `${windowsPlan}\\journal-001-apply-send.json`;
  const result = `${windowsPlan}\\journal-002-apply-result.json`;
  const save = (file, index) => windowsSpawn('icacls', [file, '/save', accessScratch(index)]);
  const acl = [[windowsPlan, '/reset'], [windowsPlan, '/inheritance:r'], [windowsPlan, '/grant:r', '*<user sid>:(OI)(CI)F']];
  const earlier = [approval, send, windowsFinal, result].flatMap((file, i) => [
    ...acl.map((args) => windowsSpawn('icacls', args)), save(windowsPlan, 2 * i + 1), save(file, 2 * i + 2),
  ]);
  const [direct, staged] = leaseEffects('f205ff217223', '90d21cbe84ebb471', '48290e037b98c6c0');
  const [legacyDirect, legacyStaged] = leaseEffects('19ad3172b132', 'e1dec2aaea8f9b21', '3cf07a167c969d2e');
  const scratch = (n) => forceRemove(accessScratch(n));
  const openResult = (file) => `open ${file} wx mode 0o600 flags wx -> ok`;
  return [{
    [windowsApply]: windowsRun(),
    [windowsTick]: windowsRun({ spawns: earlier, fileOps: [
      scratch(1), scratch(2), ...direct, scratch(3), scratch(4), scratch(5),
      openResult(windowsFinal), scratch(6), `writeFile fd:${windowsFinal} data 57a404819698bb68 -> ok`, scratch(7), scratch(8),
    ] }),
    [windowsLegacy]: windowsRun({ fileOps: legacyDirect }),
  }, {
    [windowsApply]: windowsRun({ spawns: Array(5).fill(folderRead) }),
    [windowsTick]: windowsRun({
      spawns: [folderRead, readAcl(approval), folderRead, readAcl(send), folderRead, folderRead, readAcl(windowsPartial), folderRead, readAcl(result)],
      fileOps: [...staged, openResult(windowsPartial), stagedWrite, `fsync fd:${windowsPartial} -> ok`,
        `link ${windowsPartial} -> ${windowsFinal} -> ok`, forceRemove(windowsPartial)],
    }),
    [windowsLegacy]: windowsRun({ fileOps: legacyStaged }),
  }];
}

const additionalWindowsApprovals = () => windowsApprovals().filter(({ id }) => Object.hasOwn(windowsFixEntries.pins, id));

test('Windows data-fix operations are each accounted for', () => {
  const result = runWindowsMatcher(...windowsVector(), additionalWindowsApprovals());
  assert.deepEqual(result.unexplained, [], 'all data-fix rows uniquely explained');
  assert.deepEqual([windowsApply, windowsTick, windowsLegacy].map((id) => result.explained.filter((d) => d.scenario === id).length),
    [5, 52, 8], 'all data-fix rows uniquely explained');
});

test('Windows data-fix approvals do not overlap or leave unused selectors', () => {
  const result = runWindowsMatcher(...windowsVector(), additionalWindowsApprovals());
  assert.deepEqual([result.ambiguous, result.stale, result.overBroad], [[], [], []], 'no ambiguous, stale or over-broad selectors');
});

function folderVerdict(applyCount, tickingCount) {
  return runWindowsMatcher({ [windowsApply]: windowsRun(), [windowsTick]: windowsRun() }, {
    [windowsApply]: windowsRun({ spawns: Array(applyCount).fill(folderRead) }),
    [windowsTick]: windowsRun({ spawns: Array(tickingCount).fill(folderRead) }),
  }, additionalWindowsApprovals().filter(({ match }) => match.subject === folderRead));
}

const folderCount = (scenario, explained) => ({ id: 'CLI-8001', scenario, explained, count: 5 });
const rowsAt = (rows) => rows.map(({ scenario, part, change, subject, before, after }) => [scenario, part, change, subject, before, after]);
const addition = (scenario, part, subject, value = subject) => [scenario, part, 'added', subject, null, value];
for (const [scenario, label] of [[windowsApply, 'ordinary apply'], [windowsTick, 'apply with a ticking clock']]) {
  test(`a sixth folder read is not approved during ${label}`, () => {
    const result = scenario === windowsApply ? folderVerdict(6, 5) : folderVerdict(5, 6);
    assert.deepEqual([rowsAt(result.unexplained), result.overBroad, result.stale],
      [Array.from({ length: 6 }, () => addition(scenario, 'spawns', folderRead)), [folderCount(scenario, 6)], []], 'sixth read rejected');
  });
  test(`four folder reads leave a stale approval during ${label}`, () => {
    const result = scenario === windowsApply ? folderVerdict(4, 5) : folderVerdict(5, 4);
    assert.deepEqual([rowsAt(result.unexplained), result.overBroad, result.stale],
      [[], [], [folderCount(scenario, 4)]], 'missing read stale');
  });
}

test('folder reads cannot be pooled across apply scenarios', () => {
  const result = folderVerdict(6, 4);
  assert.deepEqual([rowsAt(result.unexplained), result.overBroad, result.stale],
    [Array.from({ length: 6 }, () => addition(windowsApply, 'spawns', folderRead)), [folderCount(windowsApply, 6)], [folderCount(windowsTick, 4)]],
    'counts never pooled');
});

const extraWindowsOperations = [
  ['sibling path', windowsTick, 'spawns', readAcl(`${windowsPlan}-sibling`)],
  ['lock unlink', windowsLegacy, 'fileOps', `unlink ${windowsLock} -> ok`],
  ['staging suffix', windowsTick, 'fileOps', stagedWrite.replace('20cddc253d83', '20cddc253d84')],
  ['staged data digest', windowsTick, 'fileOps', stagedWrite.replace('57a404819698bb68', '57a404819698bb69')],
  ['open flags', windowsTick, 'fileOps', `open ${windowsPartial} wx mode 0o600 flags ax -> ok`],
  ['exit status', windowsTick, 'spawns', readAcl(windowsPlan, 1)],
  ['different scenario', windowsLegacy, 'spawns', folderRead],
];
for (const [label, scenario, part, subject] of extraWindowsOperations) {
  test(`a Windows data-fix approval does not cover an extra ${label}`, () => {
    const [base, head] = windowsVector();
    const effects = head[scenario];
    effects[part].push(subject);
    const result = runWindowsMatcher(base, head, additionalWindowsApprovals());
    assert.deepEqual([rowsAt(result.unexplained), result.ambiguous, result.overBroad, result.stale],
      [[addition(scenario, part, subject)], [], [], []], 'unlisted event rejected');
  });
}

test('writing the same staged result twice is not approved', () => {
  const [base, head] = windowsVector();
  head[windowsTick].fileOps.push(stagedWrite);
  const approvals = additionalWindowsApprovals();
  const target = approvals.find(({ match }) => match.subject === stagedWrite);
  const result = runWindowsMatcher(base, head, approvals);
  assert.deepEqual([rowsAt(result.unexplained), result.overBroad, result.ambiguous, result.stale],
    [[addition(windowsTick, 'fileOps', stagedWrite), addition(windowsTick, 'fileOps', stagedWrite)],
      [{ id: target.id, scenario: windowsTick, explained: 2, count: 1 }], [], []], 'duplicate operation rejected');
});

test('a staged Windows write is not approved in a Linux recording', () => {
  const target = additionalWindowsApprovals().find(({ match }) => match.subject === stagedWrite);
  const result = runWindowsMatcher({ [windowsTick]: windowsRun() },
    { [windowsTick]: windowsRun({ fileOps: [stagedWrite] }) }, [target], 'linux');
  assert.deepEqual([rowsAt(result.unexplained), result.explained, result.ambiguous, result.overBroad, result.stale],
    [[addition(windowsTick, 'fileOps', stagedWrite)], [], [], [], []], 'platform isolated');
});

const goodBatch = () => windowsRun({
  spawns: [readAcl(windowsBatch)],
  fileOps: [
    `open ${windowsBatch} wx mode 0o600 flags wx -> ok`, `write fd:${windowsBatch} data f0cb734c4f6db571 -> ok`, flushedBatch,
    `open ${windowsBatch} 9 flags 9 -> ok`, batchIntent, flushedBatch,
    `open ${windowsBatch} 9 flags 9 -> ok`, `write fd:${windowsBatch} data 823f467bbdea6fe7 -> ok`, flushedBatch,
  ],
  files: { [batchFile]: { opaque: 'c2f8259f965801a1' } },
});
const journalReplacements = [
  ['batch file access check', 'CLI-331', 0, (run) => run.spawns.pop(), []],
  ['intent write', 'CLI-337', 0, (run) => run.fileOps.splice(run.fileOps.indexOf(batchIntent), 1), []],
  ['one flush', 'CLI-338', 2, (run) => run.fileOps.splice(run.fileOps.indexOf(flushedBatch), 1), []],
  ['final journal file', 'CLI-340', 0, (run) => { run.files = {}; run.origins.marked.files = {}; }, []],
  ['final journal digest', 'CLI-340', 0, (run) => {
    const replacement = 'c2f8259f965801a2';
    run.files[batchFile] = `created file 666 ${replacement}`;
    const [markedPath] = Object.keys(run.origins.marked.files);
    run.origins.marked.files[markedPath] = `created file 666 ${opaqueOf(replacement)}`;
  }, [addition(windowsApply, 'files', batchFile, 'created file 666 c2f8259f965801a2')]],
];
for (const [label, id, explained, alter, unexpected] of journalReplacements) {
  test(`the approval still requires the ${label}`, () => {
    const approvals = windowsApprovals().filter((e) => e.match.scenarios.includes(windowsApply) && e.match.subject.includes('batches-001-apply.jsonl'))
      .map((e) => ({ ...e, match: { ...e.match, scenarios: [windowsApply] } }));
    const target = approvals.find((e) => e.id === id);
    const base = { [windowsApply]: windowsRun() };
    const run = goodBatch();
    const control = runWindowsMatcher(base, { [windowsApply]: run }, approvals);
    assert.deepEqual([control.unexplained, control.stale, control.ambiguous, control.overBroad], [[], [], [], []]);
    alter(run);
    const result = runWindowsMatcher(base, { [windowsApply]: run }, approvals);
    assert.deepEqual([result.stale, rowsAt(result.unexplained), result.ambiguous, result.overBroad],
      [[{ id, scenario: windowsApply, explained, count: target.count }], unexpected, [], []], 'missing journal evidence rejected');
  });
}

const changeApproval = (list, id) => {
  const entries = list.entries.map((entry) => entry.id === id ? { ...entry, why: 'Different explanation.' } : entry);
  return { entries, pins: { ...list.pins, [id]: pinOf(entries.find((entry) => entry.id === id)) } };
};
const invalidWindowsInputs = [
  ['different base', ({ base }) => { base.commit = '2'.repeat(40); }, /not from the engine baseline/],
  ['different candidate', ({ head }) => { head.commit = '2'.repeat(40); }, /does not name the requested candidate/],
  ['different platform', ({ base, head }) => { base.platform = head.platform = 'linux'; }, /both be from Windows/],
  ['partial scenarios', ({ base, head }) => { delete base.scenarios[windowsTick]; delete head.scenarios[windowsTick]; }, /base recording does not cover the full scenario set/],
  ['recording problem', ({ head }) => { head.scenarios[windowsTick] = { ...windowsRun(), problems: ['event tape is incomplete'] }; }, /data-fix-apply-ticking: event tape is incomplete/],
  ['re-pinned original', ({ options }) => { options.headList = changeApproval(options.headList, 'CLI-71'); }, /CLI-71: the entry was edited/],
  ['missing original', ({ options }) => {
    options.headList.entries = options.headList.entries.filter(({ id }) => id !== 'CLI-71');
    delete options.headList.pins['CLI-71'];
  }, /CLI-71: a pinned entry was deleted/],
  ['duplicate ID', ({ options }) => { options.headList.entries.push(options.headList.entries[0]); }, /CLI-1\): id used twice/],
  ['ID collision', ({ options }) => {
    options.headList.entries.push(options.added.entries[0]);
    Object.assign(options.headList.pins, { 'CLI-8001': options.added.pins['CLI-8001'] });
  }, /data-fix ID collides with a default approval/],
  ['missing pin', ({ options }) => { delete options.added.pins['CLI-8001']; }, /CLI-8001: no pin/],
  ['edited entry', ({ options }) => { options.added.entries[0].why = 'Different explanation.'; }, /CLI-8001: the entry was edited/],
];
for (const [label, alter, reason] of invalidWindowsInputs) {
  test(`the Windows comparison refuses ${label}`, () => {
    const input = windowsInputs();
    input.options.added = structuredClone(windowsFixEntries);
    alter(input);
    assert.throws(() => windowsFix.buildEffectiveList(input.base, input.head, input.options), reason, 'invalid cumulative list refused');
  });
}

test('the serialized comparison list must carry its pins', () => {
  const { base, head, options } = windowsInputs();
  const list = windowsFix.buildEffectiveList(base, head, options);
  const file = path.join(root, 'effective.json');
  fs.writeFileSync(file, JSON.stringify({ entries: list.entries }));
  assert.throws(() => windowsFix.validateEffectiveList(JSON.parse(fs.readFileSync(file, 'utf8'))),
    /pins must be an object/, 'invalid cumulative list refused');
});

test('only the same POST differences can remain unexplained', () => {
  const raw = 'raw-post-500';
  const get = ['GET /api/data/v9.2/WhoAmI'];
  const post = ['POST /api/data/v9.2/contoso_projects', '{"name":"example"}'];
  const before = scenarioOf({ requests: [get, post, post], stdout: ['retry answered', ''] });
  const after = scenarioOf({ requests: [get, post] });
  after.exit = 1;
  before.retries = before.origins.marked.retries = ['sent again'];
  after.retries = after.origins.marked.retries = ['not sent again'];
  after.stderr = after.origins.marked.stderr = ['outcome unknown', ''];
  const reference = runWindowsMatcher({ [raw]: before }, { [raw]: after }, []);
  windowsFix.checkResidual(reference, reference);

  const other = scenarioOf({ stdout: ['extra line'] });
  const additional = runWindowsMatcher({ [raw]: before, 'raw-read': scenarioOf({}) }, { [raw]: after, 'raw-read': other }, []);
  assert.throws(() => windowsFix.checkResidual(reference, additional), /remaining differences are not the original eight POST rows/, 'exact residual only');

  const different = structuredClone(after);
  different.stderr[0] = 'different outcome';
  different.origins.marked.stderr[0] = 'different outcome';
  const exchanged = runWindowsMatcher({ [raw]: before }, { [raw]: different }, []);
  assert.equal(exchanged.unexplained.length, reference.unexplained.length);
  assert.throws(() => windowsFix.checkResidual(reference, exchanged), /remaining differences are not the original eight POST rows/, 'exact residual only');
});
