'use strict'; // @test area=download layer=recorded kind=golden
// The command line's download, held to its differential oracle (helpers/download-oracle.js): each case run as a maker runs it — its own
// process, sign-in probe, token and socket, against a fake environment on loopback TLS — must answer exactly its golden: the exit code,
// both streams, every file left in the work folder, and every request in the order it was dispatched. The goldens were recorded from the
// command line before its download moves to the engine (record-download-oracle.js; never by a test), so the switch is held to them.
//
// The approved difference (a linked earlier app-spec.json is read through by nothing) has its own expected record per linked case,
// derived from goldens alone; these tests pin that derivation and its controls, so the switch can show exactly that difference and no
// other.
// First: the planting test below puts a killed run's workspace where this process's workspaces go, which must not be where any other test file's are.
require('../helpers/own-temp-folder.js');
const oracle = require('../helpers/download-oracle.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { recordingsSkip } = require('../helpers/recordings-dir.js');
const { recordWithoutKnownLookups } = require('../helpers/known-lookups.js');

const { CASES, APPROVED, runCase, approvedRecord, approvedPin, matchesApproved, goldenFile, approvedFile, recordText, NOT_PRESERVED_LINE } = oracle;
const skip = recordingsSkip('download-oracle');
const golden = (name) => JSON.parse(fs.readFileSync(goldenFile(name), 'utf8'));
const specOf = (record) => JSON.parse(record.files['out/app-spec.json'].text);
// The read of the environment's base language, which the command line makes only when no language is given or pinned.
const isLanguageRead = (request) => /^GET https:\/\/[^/]+\/api\/data\/v9\.2\/organizations\?\$select=languagecode/.test(request);

const servicePrivilegeIds = [1, 2, 3, 4].map((i) => `5e5b1ce0-0000-4000-8000-00000000000${i}`);
// A persona's role is read with who made it and changed it last since: a build reuses only the calling account's own.
const ROLE_COLUMNS = '/roles?$select=roleid%2Cname%2Cdescription%2Cismanaged';
function withPersonaReads(name, golden) {
  if (!['managed-persona', 'managed-persona-refused'].includes(name)) return golden;
  assert.equal(golden.requests.filter((line) => line.includes(`${ROLE_COLUMNS}&`)).length, 1, 'the persona\'s role is read once');
  const record = { ...golden, requests: golden.requests.map((line) => line.replace(`${ROLE_COLUMNS}&`, () => `${ROLE_COLUMNS}%2C_createdby_value%2C_modifiedby_value&`)) };
  const request = (ids, headers) => `GET https://contoso.crm.dynamics.com/api/data/v9.0/privileges?$select=privilegeid%2Cname&$filter=${encodeURIComponent(ids.map((id) => `privilegeid eq ${id}`).join(' or '))} [${headers}]`;
  const requests = [...record.requests];
  if (name === 'managed-persona-refused') {
    const exportId = '7a1c0e55-0000-4000-8000-00000000e0e1';
    const index = requests.indexOf(request([exportId], 'h1'));
    assert.notEqual(index, -1, 'the original refusal names the unmapped privilege');
    requests[index] = request([...servicePrivilegeIds, exportId], 'h1');
    return { ...record, requests };
  }
  const index = requests.findIndex((line) => line.includes("/EntityDefinitions(LogicalName='appmodule')?$select=LogicalName%2CPrivileges"));
  assert.notEqual(index, -1, 'the name proof comes before compiling the persona privileges');
  requests.splice(index, 0, request(servicePrivilegeIds, 'h1'));
  assert.deepEqual(record.sockets, [`${record.requests.length} × adapter GET contoso.crm.dynamics.com`]);
  return { ...record, requests, sockets: [`${requests.length} × adapter GET contoso.crm.dynamics.com`] };
}

// A dashboard's proof now says the language it was made in. The case's store is written by today's build, so its copy in the work folder says it
// too; what the download asks and answers over it is the golden's.
function withProofLanguage(name, golden) {
  if (name !== 'managed-dashboard') return golden;
  const [store, held] = Object.entries(golden.files).find(([file]) => file.startsWith('store/managed-bindings.'));
  const parts = held.text.split('"dashboard-v1"');
  assert.equal(parts.length, 2, 'the store holds one dashboard proof');
  return { ...golden, files: { ...golden.files, [store]: { ...held, text: parts.join('"dashboard-v1;1033"') } } };
}

let root;
test.before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'download-oracle-test-')); });
test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });

for (const name of Object.keys(CASES)) {
  const expected = APPROVED[name] ? 'exactly its approved record' : 'exactly its golden';
  test(`the command line's download, ${name}: ${expected}`, { timeout: 240000, skip }, async (t) => {
    assert.ok(fs.existsSync(goldenFile(name)), `${name} has a golden (record it: node scripts/tests/record-download-oracle.js)`);
    const ran = await runCase(CASES[name], { root });
    if (ran.skipped) { t.skip(ran.skipped); return; }
    const want = APPROVED[name] ? approvedRecord(name, golden(name), golden(APPROVED[name].twin)).record : golden(name);
    // The goldens are the download before the session knew the platform tables' collection names: today's sends all but those lookups.
    assert.equal(recordText(ran.record), recordText(withProofLanguage(name, withPersonaReads(name, recordWithoutKnownLookups(want)))));
  });
}

// A download sweeps the plugin's temp folder for the workspaces of runs that are gone and names each one on stderr (host/temp-workspace.js).
// Test files run side by side, and a child that another file killed (or whose own removal Windows refused) leaves its workspace behind: in a
// temp folder shared with the cases, the next case to start swept it, named it, and no longer matched its golden. So each case's command
// line is given a temp folder of its own, and a killed run's workspace where this process's workspaces go is not seen by it.
test('a case neither sweeps nor names a workspace a killed run left in the temp folder the case was started from', { timeout: 240000, skip }, async () => {
  const name = 'earlier-ordinary-language';
  assert.equal(CASES[name].answers, undefined, `${name} has no answers of its own for the plant to replace`);
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  let left = null;
  // Planted from the answers hook, after this process has built the case's environment (its own build makes workspaces here, and sweeps once)
  // and before the command line starts: a real run killed outright after making its workspace, whose owner record names a pid that is gone.
  const plant = () => {
    left = spawnSync(process.execPath, ['-e', [
      `const ws = require(${JSON.stringify(require.resolve('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js'))}).makeTempWorkspace('model-app-download-');`,
      "require('node:fs').writeSync(1, ws); process.kill(process.pid, 'SIGKILL');",
    ].join('\n')], { env: childEnv, encoding: 'utf8' }).stdout.trim();
    assert.ok(left && fs.existsSync(left), `the killed run left its workspace: ${left}`);
    return undefined;
  };
  try {
    const ran = await runCase({ ...CASES[name], answers: plant }, { root });
    assert.equal(recordText(ran.record), recordText(recordWithoutKnownLookups(golden(name))));
    assert.ok(fs.existsSync(left), 'the killed run\'s workspace was not the case\'s to sweep');
  } finally {
    if (left) fs.rmSync(left, { recursive: true, force: true });
  }
});

// The record is LOSSLESS for what can tell two command lines apart: each request's header pairs as sent (name casing, order,
// repeats), its body as bytes, the authority it was addressed to; the child's streams and the files it left as bytes.
test('the record tells apart header casing and order, body bytes and the authority of each request', () => {
  const same = (text) => text;
  const request = (rawHeaders, body = Buffer.alloc(0)) => ({
    method: 'GET', path: '/api/data/v9.2/WhoAmI', body, rawHeaders,
    headers: Object.fromEntries(Array.from({ length: rawHeaders.length / 2 }, (_, i) => [rawHeaders[2 * i].toLowerCase(), rawHeaders[2 * i + 1]])),
  });
  const sent = (authority) => [{ socket: 'adapter', method: 'GET', host: authority, authority, path: '/api/data/v9.2/WhoAmI' }];
  const base = oracle.requestRecord([request(['Accept', 'application/json', 'Host', 'h'])], same, sent('contoso.crm.dynamics.com'));
  const variants = {
    'a header name in another casing': oracle.requestRecord([request(['aCcEpT', 'application/json', 'Host', 'h'])], same, sent('contoso.crm.dynamics.com')),
    'the headers in another order': oracle.requestRecord([request(['Host', 'h', 'Accept', 'application/json'])], same, sent('contoso.crm.dynamics.com')),
    'another authority': oracle.requestRecord([request(['Accept', 'application/json', 'Host', 'h'])], same, sent('fabrikam.crm.dynamics.com')),
  };
  for (const [what, record] of Object.entries(variants)) assert.notDeepEqual(record, base, what);
  const bodies = [Buffer.from([0xff, 0x00]), Buffer.from([0xfe, 0x00])].map((bytes) => oracle.requestRecord([request(['Accept', 'a'], bytes)], same, sent('contoso.crm.dynamics.com')));
  assert.notDeepEqual(bodies[0], bodies[1], 'two bodies that are not UTF-8 text');
});

test('the record keeps the streams and the files as bytes', () => {
  const same = (text) => text;
  assert.equal(oracle.bytesRecord(Buffer.from('café\n'), same), 'café\n', 'UTF-8 text stays readable');
  for (const bytes of [Buffer.from([0xff, 0x00]), Buffer.from([0x61, 0x00])]) {
    assert.deepEqual(Buffer.from(oracle.bytesRecord(bytes, same).base64, 'base64'), bytes);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'download-oracle-bytes-'));
  try {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    fs.writeFileSync(path.join(dir, 'logo.png'), bytes);
    assert.deepEqual(Buffer.from(oracle.filesOf(dir, same)['logo.png'].base64, 'base64'), bytes, 'a file that is not text, whole');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('every record holds one socket dispatch per request; an approved record has its twin\'s requests AND sockets', { skip }, () => {
  const dispatches = (record) => record.sockets.reduce((n, line) => n + Number(/^(\d+) × /.exec(line)[1]), 0);
  for (const name of Object.keys(CASES)) {
    if (!fs.existsSync(goldenFile(name))) continue;
    assert.equal(dispatches(golden(name)), golden(name).requests.length, `${name}: its golden`);
  }
  for (const [name, { twin }] of Object.entries(APPROVED)) {
    const { record } = approvedRecord(name, golden(name), golden(twin));
    assert.equal(dispatches(record), record.requests.length, `${name}: the approved record`);
    assert.deepEqual(record.sockets, golden(twin).sockets, `${name}: the twin's sockets`);
  }
});

test('each approved record is derived from the goldens, and today\'s command line does not answer as it', { skip }, () => {
  assert.equal(Object.keys(APPROVED).length, 10, 'a symbolic and a hard link for each of the five reasons the earlier spec is read');
  for (const [name, { twin, control }] of Object.entries(APPROVED)) {
    assert.ok(CASES[twin] && CASES[control], `${name}: its twin and its control are cases`);
    const approved = approvedRecord(name, golden(name), golden(twin));
    assert.deepEqual(JSON.parse(fs.readFileSync(approvedFile(name), 'utf8')), approvedPin(approved), `${name}: the pinned approved record is the derivation of the goldens`);
    // The negative control: the record the command line answers today is not the approved one.
    assert.equal(matchesApproved(golden(name), approved), false, `${name}: today's record does not match the approved one`);
  }
});

test('an approved record is matched by the one warning, worded whole, in its place, and by nothing else', { skip }, () => {
  const approved = approvedRecord('earlier-hardlink-tables', golden('earlier-hardlink-tables'), golden('kitchen'));
  const lines = approved.record.stderr.split('\n');
  const at = lines.indexOf(NOT_PRESERVED_LINE);
  assert.equal(at, lines.findIndex((line) => oracle.PAGE_KEYS_WARNING.test(line)) + 1, 'right after the page-keys warning');
  const withLine = (all) => ({ ...approved.record, stderr: all.join('\n') });
  assert.equal(matchesApproved(withLine(lines), approved), true, 'the warning, worded, right after the page-keys warning');
  assert.equal(matchesApproved(withLine(lines.filter((_, i) => i !== at)), approved), false, 'no warning');
  const early = [...lines]; [early[at - 1], early[at]] = [early[at], early[at - 1]];
  assert.equal(matchesApproved(withLine(early), approved), false, 'the warning before the page-keys warning');
  // Another wording that still names the file and the two fields is not the pinned line: the whole line is the approval.
  const reworded = [...lines]; reworded[at] = 'WARNING: the app-spec.json in <work>/out is a link, so nothing was read through it: its languageCode and minimumPluginVersion were not preserved.';
  assert.equal(matchesApproved(withLine(reworded), approved), false, 'the same facts worded otherwise');
  const unnormalized = [...lines]; unnormalized[at] = lines[at].replace('<work>/out', '<work>\\out');
  assert.equal(matchesApproved(withLine(unnormalized), approved), false, 'the folder written otherwise than every other path in the record');
  const vague = [...lines]; vague[at] = 'WARNING: the earlier app-spec.json was not preserved.';
  assert.equal(matchesApproved(withLine(vague), approved), false, 'a warning that does not say what was not preserved');
  assert.equal(matchesApproved({ ...approved.record, requests: golden('earlier-hardlink-tables').requests }, approved), false, "today's requests");
});

test('today, a linked earlier spec is refused for its page keys but read through for its language, and its write is refused', { skip }, () => {
  for (const [name, { twin, control }] of Object.entries(APPROVED)) {
    const linked = golden(name);
    assert.equal(linked.exit, 1, `${name}: the final write refuses to replace the linked file`);
    assert.match(linked.stderr, /refusing to write .*app-spec\.json: it is a (?:symbolic link or junction|hard link \(2 names share this file\))/, name);
    assert.ok(linked.stderr.split('\n').some((line) => oracle.PAGE_KEYS_WARNING.test(line)), `${name}: the page-keys warning`);
    // The language: pinned by the earlier spec, read through the link exactly as from the ordinary file (no read of the environment's
    // language) — and, with no language there, read from the environment, as with no earlier spec at all.
    const pinsLanguage = !name.endsWith('-no-language');
    const requests = (record) => oracle.expandedRequests(record);
    assert.deepEqual(requests(linked), requests(golden(control)), `${name}: the requests of the ordinary earlier spec`);
    assert.deepEqual(requests(linked), requests(golden(twin)).filter((r) => !pinsLanguage || !isLanguageRead(r)), `${name}: the twin's, but for the language read`);
    assert.equal(golden(twin).requests.filter(isLanguageRead).length, 1, `${twin}: the environment's language is read once`);
  }
});

test('the control: an ordinary earlier spec keeps its language and, when the app has membership, its floor', { skip }, () => {
  for (const reason of ['language', 'tables', 'mainForms', 'theme', 'no-language']) {
    const control = golden(`earlier-ordinary-${reason}`);
    const twin = golden(APPROVED[`earlier-hardlink-${reason}`].twin);
    assert.equal(control.exit, 0, reason);
    const spec = specOf(control);
    const fresh = specOf(twin);
    assert.equal(spec.languageCode, reason === 'no-language' ? undefined : 1033, `${reason}: the language`);
    assert.equal(fresh.languageCode, undefined, `${reason}: no language with no earlier spec`);
    assert.equal(spec.minimumPluginVersion, reason === 'language' ? undefined : '2.27.0', `${reason}: the floor`);
    assert.notEqual(fresh.minimumPluginVersion, '2.27.0', `${reason}: not the earlier floor with no earlier spec`);
  }
});
