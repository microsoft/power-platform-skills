'use strict'; // @test area=build layer=entry kind=guard
// The route oracle of build, data and verify fails on each planted fault of the kinds it exists to catch: a durable mark
// missing, a write the run no longer waits for, a header that changed its casing or went missing, and two requests that traded
// places. Each fault is a file `--require`d into the replay after the recorder, and each must fail its scenario with a diff
// that names what changed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const kit = require('./helpers/route-oracle-kit.js');
const { recordingsSkip } = require('./helpers/recordings-dir.js');

const { tempDir, runner } = kit;
const skip = recordingsSkip('route-oracle');

const VIEWS = ['/savedqueries(f0e00000-0000-4000-8000-0000000008c6)?$select=savedqueryid', '/savedqueries(f0e00000-0000-4000-8000-0000000008c7)?$select=savedqueryid'];
const SET_NAMES = ["/EntityDefinitions(LogicalName='savedquery')?$select=EntitySetName", "/EntityDefinitions(LogicalName='systemform')?$select=EntitySetName"];
const RULE = '/duplicaterules';
const RULE_CONDITION = '/duplicateruleconditions';
const RECEIPT_ROW = '/webresourceset(f0e00000-0000-4000-8000-0000000008d2)';
const RECEIPT_READS = [`${RECEIPT_ROW}?$select=name%2Cdisplayname%2Cwebresourcetype%2Ccontent%2Cdescription`, `${RECEIPT_ROW}?$select=content`];
const VARIABLE = ['/environmentvariabledefinitions?$select=environmentvariabledefinitionid', '/environmentvariablevalues?$select=environmentvariablevalueid'];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A diff line is `     - <line> <recorded>` or `     + <line> <replayed>`, the line cut to a window around its first change.
const FAULTS = {
  'a durable mark missing': {
    code: kit.DROP_FIRST_FSYNC,
    diff: /^\s+-\s+\d+ \{"ev":"mark","op":"fsyncSync"/m,
  },
  // The write's mark comes back later in the run than it was recorded (the line it left is "-", where it lands now "+").
  'a write whose join was dropped': {
    code: kit.UNJOINED_WRITE,
    // The unjoined write lands after the rename that should follow it; the diff may show
    // either half of that pair as the moved line, so pin the pair rather than one side.
    diff: /^\s+\+\s+\d+ \{"ev":"mark","op":"promises\.(writeFile|rename)"/m,
  },
  'a header that changed its casing': {
    code: kit.LOWERCASE_PRODUCT_MAXVERSION,
    // Verify's reads go out on the SDK's own Node transport (host/node-transport.js), not through the engine's Node requests.
    verify: kit.LOWERCASE_MAXVERSION,
    diff: /^\s+\+\s+\d+ .*\["odata-maxversion","string","4\.0"\]/m,
  },
  'two default-view requests that traded places': {
    code: kit.swapProductUrls(...VIEWS),
    diff: new RegExp(`^\\s+\\+\\s+\\d+ \\{"ev":"send","op":"GET [^"]*${esc(VIEWS[1])}","call":1,"attempt":1,"offer":`, 'm'),
  },
  // The command-state PATCH on appactions is conditional on the etag it read; sent bare it would overwrite a row changed since.
  'a command-state write sent without its If-Match': {
    code: kit.dropProductIfMatch(String(/\/appactions\(/)),
    diff: /^\s+-\s+\d+ .*\["If-Match","string","W\/\\"\d+\\""\]/m,
  },
  // The duplicate rule is created before its condition, which names it; the condition sent first lands on the rule's URL.
  // The app theme's setting row is rewritten conditional on the version read; sent bare it would overwrite another writer's.
  'a theme write sent without its If-Match': {
    code: kit.dropProductIfMatch(String(/\/appsettings\(/)),
    diff: /^\s+-\s+\d+ .*\["If-Match","string","W\/\\"\d+\\""\]/m,
  },
  'a duplicate rule and its condition that traded places': {
    code: kit.swapProductUrls(RULE, RULE_CONDITION),
    diff: new RegExp(`^\\s+\\+\\s+\\d+ \\{"ev":"send","op":"POST [^"]*${esc(RULE_CONDITION)}","call":1,"attempt":1,`, 'm'),
  },
  // The receipt of an unconfirmed web-resource write is cleared only after the rewrite's published read-back; kept, the next
  // build would rewrite the row again.
  'an unconfirmed-write receipt never cleared': {
    code: kit.KEEP_RECEIPT,
    diff: /^\s+-\s+\d+ \{"ev":"mark","op":"unlinkSync","path":"<run>\/app\/\.maker-workspace\/web-resource-unconfirmed\./m,
  },
  // The receipt rewrite reads the recorded row before it writes and reads its content back after the publish; traded, the
  // read-back would come first and the write would go out unverified.
  'the receipt row read and its read-back that traded places': {
    code: kit.swapProductUrls(...RECEIPT_READS),
    // The send line is long, so the diff shows it from a window (`…`) before its op: the first read's offer now carries the read-back's URL.
    // Offer 8: the SDK remembers the web resource table's set name, so one lookup fewer is offered before it (9 when it was asked again).
    diff: new RegExp(`^\\s+\\+\\s+\\d+ .*"op":"GET [^"]*${esc(RECEIPT_READS[1])}","call":1,"attempt":1,"offer":8,`, 'm'),
  },
  // The declared form's layout is rewritten conditional on the version read; sent bare it would overwrite a maker's edit.
  'a form layout write sent without its If-Match': {
    code: kit.dropProductIfMatch(String(/\/systemforms\(/)),
    diff: /^\s+-\s+\d+ .*\["If-Match","string","W\/\\"\d+\\""\]/m,
  },
  // The variable's value names its definition; the value sent first lands on the definition's URL.
  'a variable definition and its value that traded places': {
    code: kit.swapProductUrls(...VARIABLE),
    diff: new RegExp(`^\\s+\\+\\s+\\d+ .*"op":"POST [^"]*${esc(VARIABLE[1])}","call":1,"attempt":1,`, 'm'),
  },
  // The bound API's root edit inside the change set is conditional on the version the set holds; the part sent bare would
  // overwrite an edit made since. The header is the part's own, inside the $batch body, so the outer request is unchanged.
  'a change-set root edit sent without its If-Match': {
    code: kit.dropProductBatchHeader('If-Match: [^\\r\\n]*\\r\\n'),
    // The recorder names what the set lost: its root edit's If-Match.
    diff: /^\s+expected a send of POST [^\n]*\/\$batch whose body includes If-Match: W\//m,
  },
  // A page update's parts overwrite the page's files and row unconditionally (If-Match: *, which fails only on a row that is gone);
  // sent with no If-Match at all, a part would create a row the page never had. The header is the part's own, inside the $batch body.
  'a page update part sent without its If-Match': {
    code: kit.dropProductBatchHeader('If-Match: \\*\\r\\n'),
    // The diff's window opens at the first change, the request's length: 39 bytes fewer, the three parts' `If-Match: *\r\n`.
    diff: [/^\s+-\s+\d+ .*\["Content-Length","string","3161"\]/m, /^\s+\+\s+\d+ .*\["Content-Length","string","3122"\]/m],
  },
  'two entity-set reads that traded places': {
    // Verify's reads (the only recordings this fault is planted in) go out on the SDK's own Node transport.
    code: kit.swapUrls(...SET_NAMES),
    diff: new RegExp(`^\\s+\\+\\s+\\d+ \\{"ev":"send","op":"GET [^"]*${esc(SET_NAMES[1])}","call":1,"attempt":1,"offer":1,`, 'm'),
  },
};

// Each operation's fullest command-line recording, and the faults it can show: verify writes no durable mark of its own and
// patches no view, so it carries the header, the swapped reads and its throwaway workspace's write; the data stage run alone
// (stage-cold) makes nothing durable with fsync and patches no view, so it carries the header and its manifest's write.
const CASES = [
  ['build', 'cold-representative', ['a durable mark missing', 'a header that changed its casing', 'two default-view requests that traded places']],
  ['data', 'build-embedded', ['a durable mark missing', 'a header that changed its casing', 'two default-view requests that traded places']],
  ['data', 'stage-cold', ['a write whose join was dropped', 'a header that changed its casing']],
  ['verify', 'built-app', ['a write whose join was dropped', 'a header that changed its casing', 'two entity-set reads that traded places']],
  // One of each family the build and verify recordings gained for producers no earlier recording reached: duplicate rules, a
  // command-state write, a declared web resource's update, a protected Custom API edit, and verify's caption export.
  ['build', 'duplicate-rule-new', ['a duplicate rule and its condition that traded places']],
  ['build', 'command-state-new', ['a command-state write sent without its If-Match']],
  ['build', 'web-resource-declared-update', ['a write whose join was dropped']],
  ['build', 'theme-changed', ['a theme write sent without its If-Match']],
  ['build', 'theme-removed', ['a write whose join was dropped']],
  ['build', 'duplicate-rule-protected-new', ['a durable mark missing']],
  ['build', 'custom-api-flat-new', ['a write whose join was dropped']],
  ['build', 'dashboard-declared-published', ['a durable mark missing']],
  ['build', 'form-declared-published', ['a header that changed its casing']],
  ['build', 'custom-api-described', ['a durable mark missing']],
  ['verify', 'captions-exported', ['a write whose join was dropped']],
  // And one for every other recording that carries a reach marker, so each marked exchange sits in a recording that fails on a
  // fault (the markers themselves are held by route-oracle-build.test.js, with their own negative controls).
  ['build', 'command-state-conflict', ['a command-state write sent without its If-Match']],
  ['build', 'theme-change-refused', ['a theme write sent without its If-Match']],
  ['build', 'custom-api-child-added', ['a write whose join was dropped']],
  ['build', 'custom-api-child-described', ['a header that changed its casing']],
  ['build', 'custom-api-response-added', ['a durable mark missing']],
  ['build', 'duplicate-rule-lost', ['a header that changed its casing']],
  ['build', 'web-resource-new', ['a header that changed its casing']],
  ['build', 'web-resource-declared-new', ['a durable mark missing']],
  ['build', 'web-resource-changed-unwritten', ['a write whose join was dropped']],
  ['build', 'web-resource-receipt-rewrite', ['an unconfirmed-write receipt never cleared', 'the receipt row read and its read-back that traded places']],
  ['build', 'form-declared-edited', ['a form layout write sent without its If-Match']],
  ['data', 'stage-protected-configuration', ['a variable definition and its value that traded places']],
  ['data', 'stage-verify', ['a header that changed its casing']],
  ['verify', 'build-captions-inline', ['a write whose join was dropped']],
  ['build', 'custom-api-edited-widened', ['a change-set root edit sent without its If-Match', 'a header that changed its casing']],
  ['build', 'dashboard-declared-acknowledged-interrupted', ['a durable mark missing', 'a header that changed its casing']],
  ['build', 'dashboard-declared-acknowledged-rerun', ['a write whose join was dropped', 'a durable mark missing']],
  ['build', 'page-new', ['a durable mark missing', 'a header that changed its casing']],
  ['build', 'page-unchanged', ['a write whose join was dropped']],
  ['build', 'page-changed', ['a page update part sent without its If-Match']],
  // The whole-build retry and the unproved workflow effect whose declaration is gone (absent, and legacy). The retry's replay waits
  // out the HTTP client's real backoff (~30 s), so it carries one fault.
  ['build', 'whole-build-retry', ['a durable mark missing']],
  ['build', 'workflow-rule-undeclared-pending', ['a write whose join was dropped', 'a header that changed its casing']],
  ['build', 'workflow-rule-legacy-fenced', ['a write whose join was dropped']],
];

for (const [op, scenario, faults] of CASES) {
  for (const fault of faults) {
    test(`--check fails ${op}/${scenario} on ${fault}`, { skip }, (t) => {
      const work = tempDir(t, 'fault');
      const preload = path.join(work, 'fault.js');
      fs.writeFileSync(preload, (op === 'verify' && FAULTS[fault].verify) || FAULTS[fault].code);
      const { status, out } = runner(['--check', '--operation', op, '--only', scenario, '--preload', preload], { work });
      assert.equal(status, 1, out);
      assert.match(out, new RegExp(`^FAIL ${op}/${scenario}$`, 'm'));
      for (const diff of [].concat(FAULTS[fault].diff)) assert.match(out, diff);
      assert.match(out, /route oracle check: 0 ok, 1 failed/);
    });
  }
}

// The interrupted dashboard's rerun rests on its predecessor's cut-off create having been carried out: the probe reads the
// committed form back (200) before the build halts on the unacknowledged create. Recorded again over a predecessor whose create
// was never carried out, the probe answers 404 and the recording is not the committed one — the same-id saved layer is what the
// scenario pins, not an unsent local copy. --check answers from the file and cannot see this, so this records.
test('dashboard-declared-unacknowledged-rerun recorded over a create that was never carried out is not the committed recording', { skip }, (t) => {
  const work = tempDir(t, 'fault-chain');
  const preload = path.join(work, 'fault.js');
  fs.writeFileSync(preload, kit.UNCOMMITTED_CHAIN);
  const name = 'dashboard-declared-unacknowledged-rerun';
  const committed = path.join(kit.ORACLE, 'build', `${name}.jsonl`);
  const sha = kit.linesOf(path.join(kit.ORACLE, 'build'), name)[0].source.sha;
  const out = path.join(work, 'out');
  const run = runner(['--operation', 'build', '--only', name, '--source-sha', sha, '--out-dir', out, '--preload', preload], { work });
  // The recorder accepts it (nothing it checks is broken: the run halts either way), so what fails is the comparison with the
  // committed recording — the probe's answer is the first line that differs.
  assert.equal(run.status, 0, run.out);
  const lines = kit.linesOf(path.join(out, 'build'), name);
  const probe = lines.findIndex((l) => l.ev === 'send' && /\/systemforms\([^)]*\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)/.test(l.op));
  assert.ok(probe > 0, 'the rerun probes the saved layer');
  assert.equal(lines.find((l, n) => n > probe && l.ev === 'answer' && l.op === lines[probe].op).status, 404, 'no saved layer over an uncarried create');
  const committedLines = kit.linesOf(path.join(kit.ORACLE, 'build'), name);
  assert.equal(committedLines.find((l, n) => n > probe && l.ev === 'answer' && l.op === lines[probe].op).status, 200);
  assert.notEqual(fs.readFileSync(path.join(out, 'build', `${name}.jsonl`), 'utf8'), fs.readFileSync(committed, 'utf8'));
});

// A column change set that COMMITTED, answered with the platform's own multipart success bytes but without the envelope's
// Content-Type (the header removed from the response, nothing else). The SDK cannot read a boundary it was not told and reports
// the write as unknown (SCHEMA_WRITE_UNKNOWN); the build must read the table's columns, find both, and send no column again —
// as it did when the same answer arrived as an unreadable ConnectionError. Judged on the physical sends, not the exit code.
const STRIP_BATCH_CONTENT_TYPE = `'use strict';
const https = require('node:https');
const request = https.request;
https.request = function productRequest(target, options, ...rest) {
  const req = request.call(this, target, options, ...rest);
  if (!/\\/\\$batch$/.test(String(target))) return req;
  const emit = req.emit;
  req.emit = function (event, res, ...more) {
    if (event === 'response' && res) {
      delete res.headers['content-type'];
      const raw = [];
      for (let i = 0; i < res.rawHeaders.length; i += 2) if (res.rawHeaders[i].toLowerCase() !== 'content-type') raw.push(res.rawHeaders[i], res.rawHeaders[i + 1]);
      res.rawHeaders = raw;
    }
    return emit.call(this, event, res, ...more);
  };
  return req;
};
`;
test('data/stage-cold: a committed column change set whose answer lost its Content-Type is read back — no column is posted again', { skip }, (t) => {
  const work = tempDir(t, 'fault-batch-type');
  const preload = path.join(work, 'fault.js');
  fs.writeFileSync(preload, STRIP_BATCH_CONTENT_TYPE);
  const name = 'stage-cold';
  const sha = kit.linesOf(path.join(kit.ORACLE, 'data'), name)[0].source.sha;
  const out = path.join(work, 'out');
  const run = runner(['--operation', 'data', '--only', name, '--source-sha', sha, '--out-dir', out, '--preload', preload], { work });
  assert.equal(run.status, 0, run.out);
  const sends = kit.linesOf(path.join(out, 'data'), name).filter((l) => l.ev === 'send').map((l) => l.op);
  const batch = sends.findIndex((op) => /^POST \S*\/\$batch$/.test(op));
  assert.ok(batch > 0, 'the columns went out in one change set');
  assert.match(sends[batch + 1], /^GET \S*\/EntityDefinitions\([^)]+\)\/Attributes\?\$select=MetadataId,LogicalName$/, 'the next request reads the table\'s columns');
  assert.deepEqual(sends.filter((op) => /^POST \S*\/Attributes$/.test(op)), [], 'no column is created after the change set');
  const committed = kit.linesOf(path.join(kit.ORACLE, 'data'), name).filter((l) => l.ev === 'send' && !/^GET /.test(l.op)).length;
  assert.equal(sends.filter((op) => !/^GET /.test(op)).length, committed, 'and no more writes than the run whose answer was read');
});

// The two interrupted-apply reruns count their ids on from CHAINED_IDS, as a new process mints new ids. Restarted at zero instead,
// the rerun mints the very view id the interrupted apply left in its workspace — a collision no real process makes (a randomUUID
// does not repeat). Since SDK commit 4e3a1001250e the SDK refuses that create before it sends it, whether or not the service carried
// out the first: the build stops, says so, and sends no view create (the released bundle re-sent the id and recovered on the
// answer). An accepted, safer refusal, pinned here because the recorded reruns no longer reach it. The runner is loaded through a
// wrapper that takes the scenario's idsFrom away and states the facts of the refusal, so the recorder holds them too.
for (const name of ['interrupted-rerun-unsent', 'interrupted-rerun-applied']) {
  test(`build/${name} with the id counter restarted at zero: the minted view id the workspace already holds is refused, no view is created`, { skip }, (t) => {
    const work = tempDir(t, 'id-collision');
    const wrapper = path.join(work, 'same-ids.js');
    const scenariosPath = path.join(__dirname, 'fixtures', 'route-oracle', 'build', 'scenarios.js');
    const viewCreate = require(scenariosPath).scenarios['interrupted-rerun-unsent'].facts.find((f) => f.kind === 'sends').op;
    fs.writeFileSync(wrapper, [
      "'use strict';",
      `const scenario = require(${JSON.stringify(scenariosPath)}).scenarios[${JSON.stringify(name)}];`,
      'delete scenario.idsFrom;',
      `scenario.facts = [{ kind: 'end', status: 1 }, { kind: 'sends', op: ${JSON.stringify(viewCreate)}, count: 0 }];`,
      `process.argv[1] = ${JSON.stringify(path.join(__dirname, 'record-route-oracle.js'))};`,
      "require('node:module').runMain();",
    ].join('\n'));
    const sha = kit.linesOf(path.join(kit.ORACLE, 'build'), name)[0].source.sha;
    const out = path.join(work, 'out');
    const run = runner(['--operation', 'build', '--only', name, '--source-sha', sha, '--out-dir', out], { work, runnerPath: wrapper });
    assert.equal(run.status, 0, run.out);
    const lines = kit.linesOf(path.join(out, 'build'), name);
    assert.equal(lines.find((l) => l.ev === 'end').status, 1);
    assert.deepEqual(lines.filter((l) => l.ev === 'send' && l.op === viewCreate).map((l) => l.op), [], 'no view create is sent');
    assert.match(lines.filter((l) => l.ev === 'stderr').map((l) => l.text).join(''), /views failed: The new view's minted id '[0-9a-f-]{36}' is already held in this workspace: the connection host's randomUUID repeated an id\. Nothing was written; give each new artifact its own id\.\n$/);
  });
}
