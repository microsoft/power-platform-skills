'use strict'; // @test area=build layer=entry kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The route oracle of build, data and verify fails on each planted fault of the kinds it exists to catch: a durable mark
// missing, a write the run no longer waits for, a header that changed its casing or went missing, and two requests that traded
// places. Each fault is a file `--require`d into the replay after the recorder, and each must fail its scenario with a diff
// that names what changed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const kit = require('../helpers/route-oracle-kit.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');

const { tempDir, runner } = kit;
const skip = recordingsSkip('route-oracle');

const VIEWS = ['/savedqueries(f0e00000-0000-4000-8000-0000000008c6)?$select=savedqueryid', '/savedqueries(f0e00000-0000-4000-8000-0000000008c7)?$select=savedqueryid'];
const SIDE_BY_SIDE = ["/savedqueries?$select=savedqueryid%2Clayoutxml%2Cfetchxml%2Cstatecode&$filter=returnedtypecode%20eq%20'contoso_project'%20and%20name%20eq%20'Open%20Projects'&$top=1", "/systemforms?$select=formid%2Cname&$filter=type%20eq%200%20and%20name%20eq%20'Status%20board'"];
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
    // Offer 6: the collection names of the platform's tables are known, so no lookup is offered before it.
    diff: new RegExp(`^\\s+\\+\\s+\\d+ .*"op":"GET [^"]*${esc(RECEIPT_READS[1])}","call":1,"attempt":1,"offer":6,`, 'm'),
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
  'two side-by-side reads that traded places': {
    // Verify's reads (the only recordings this fault is planted in) go out on the SDK's own Node transport.
    code: kit.swapUrls(...SIDE_BY_SIDE),
    diff: new RegExp(`^\\s+\\+\\s+\\d+ \\{"ev":"send","op":"GET [^"]*${esc(SIDE_BY_SIDE[1])}","call":1,"attempt":1,"offer":2,`, 'm'),
  },
};

// Each operation's fullest command-line recording, and the faults it can show: verify writes no durable mark of its own and
// patches no view, so it carries the header, the swapped reads and its throwaway workspace's write; the data stage run alone
// (stage-cold) makes nothing durable with fsync and patches no view, so it carries the header and its manifest's write.
const CASES = [
  ['build', 'cold-representative', ['a durable mark missing', 'a header that changed its casing', 'two default-view requests that traded places']],
  ['data', 'build-embedded', ['a durable mark missing', 'a header that changed its casing', 'two default-view requests that traded places']],
  ['data', 'stage-cold', ['a write whose join was dropped', 'a header that changed its casing']],
  ['verify', 'built-app', ['a write whose join was dropped', 'a header that changed its casing', 'two side-by-side reads that traded places']],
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
  const out = path.join(work, 'out');
  const run = runner(['--operation', 'build', '--only', name, '--out-dir', out, '--preload', preload], { work });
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

// A column change set answered with the platform's own multipart success bytes but without the envelope's Content-Type (the header
// removed from the response, nothing else). Since SDK commit 4e3a1001250e the SDK cannot read a boundary it was not told and reports the
// write as unknown (SCHEMA_WRITE_UNKNOWN); the bundle before it took that same answer as a success. An answer that cannot be read is
// not proof of what the change set did, and a missing column in a read-back is not proof that its create did not run. So each column
// is read by its key, right away and at most twice more a second apart: found as declared, every one, the run goes on as a success
// does and prints what it prints; otherwise the build stops, and no column of the change set is sent on its own. Each row's state is
// made by the preload below: a column renamed in the change set's body (same length, so its Content-Length still holds) is one the
// fake service never got; a column hidden from (404), or a status put on, its own n-th read is a read that lags or fails. Judged on
// the physical sends and on what the run wrote to its workspace, not only on its exit code.
const unknownBatchPreload = (state) => `'use strict';
const https = require('node:https');
const { unapplied = [], reads = [] } = ${JSON.stringify(state)};
const request = https.request;
const read = {};
https.request = function productRequest(target, options, ...rest) {
  const req = request.call(this, target, options, ...rest);
  const url = String(target);
  if (/\\/\\$batch$/.test(url)) {
    const swap = (chunk) => {
      if (chunk === undefined || chunk === null) return chunk;
      let text = Buffer.from(chunk).toString('utf8');
      for (const name of unapplied) text = text.split('"SchemaName":"' + name + '"').join('"SchemaName":"' + name.slice(0, -1) + 'x"');
      return Buffer.from(text, 'utf8');
    };
    const write = req.write;
    const end = req.end;
    req.write = (chunk, ...more) => write.call(req, swap(chunk), ...more);
    req.end = (chunk, ...more) => end.call(req, swap(chunk), ...more);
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
  }
  const keyed = /\\/Attributes\\(LogicalName='([^']+)'\\)\\?\\$select=MetadataId,LogicalName,SchemaName,AttributeTypeName(?:,SourceType)?$/.exec(url);
  if (!keyed || !reads.length) return req;
  const column = keyed[1];
  read[column] = (read[column] || 0) + 1;
  const step = reads[Math.min(read[column] - 1, reads.length - 1)];
  const plan = step.status ? step : (step.hide && step.hide.includes(column) ? { status: 404 } : {});
  const emit = req.emit;
  req.emit = function (event, res, ...more) {
    if (event === 'response' && res) {
      const pieces = [];
      const resEmit = res.emit;
      if (plan.status) res.statusCode = plan.status;
      res.emit = function (what, ...args) {
        if (what === 'data') { pieces.push(Buffer.from(args[0])); return true; }
        if (what === 'end') {
          let body = Buffer.concat(pieces).toString('utf8');
          if (plan.status) body = JSON.stringify({ error: { code: '0x80040220', message: 'the read of the column failed (HTTP ' + plan.status + ')' } });
          resEmit.call(this, 'data', Buffer.from(body, 'utf8'));
        }
        return resEmit.call(this, what, ...args);
      };
    }
    return emit.call(this, event, res, ...more);
  };
  return req;
};
`;
const BUDGET = 'contoso_budget';
const DUE = 'contoso_due';
// A set read back short stops, and none of its columns is counted as created: `ok` counts the steps before it.
const UNKNOWN_BATCH_ROWS = [
  // Two requests, one of them a write, are the solution's creation record's, once the stage is done: what a stopped stage sends holds none.
  { what: 'both applied, the first read shows both', state: {}, requests: 21, writes: 6, reads: 2, casts: 2, halts: false, ok: 5, skip: 0, error: 0 },
  { what: 'neither applied', state: { unapplied: [BUDGET, DUE] }, requests: 18, writes: 4, reads: 6, casts: 0, halts: true, ok: 2, skip: 0, error: 1 },
  { what: 'only budget applied', state: { unapplied: [DUE] }, requests: 17, writes: 4, reads: 4, casts: 1, halts: true, ok: 2, skip: 0, error: 1 },
  { what: 'both applied, due not found on its first read', state: { reads: [{ hide: [DUE] }, {}] }, requests: 22, writes: 6, reads: 3, casts: 2, halts: false, ok: 5, skip: 0, error: 0 },
  { what: 'both applied, due not found on any read', state: { reads: [{ hide: [DUE] }] }, requests: 17, writes: 4, reads: 4, casts: 1, halts: true, ok: 2, skip: 0, error: 1 },
  { what: 'both applied, the first read of each 404, then found', state: { reads: [{ status: 404 }, {}] }, requests: 23, writes: 6, reads: 4, casts: 2, halts: false, ok: 5, skip: 0, error: 0 },
  { what: 'both applied, the first read 403', state: { reads: [{ status: 403 }, {}] }, requests: 13, writes: 4, reads: 1, casts: 0, halts: true, ok: 2, skip: 0, error: 1 },
];
const DATA_SCENARIOS = path.join(SORTED_TESTS_DIR, 'fixtures', 'route-oracle', 'data', 'scenarios.js');
for (const row of UNKNOWN_BATCH_ROWS) {
  test(`data/stage-cold, a column change set whose success answer lost its Content-Type — ${row.what}: each column read by its key, ${row.halts ? 'the build stops and sends no column on its own' : 'confirmed as a success'}`, { skip }, (t) => {
    const work = tempDir(t, 'fault-batch-type');
    const preload = path.join(work, 'fault.js');
    fs.writeFileSync(preload, unknownBatchPreload(row.state));
    const name = 'stage-cold';
    const out = path.join(work, 'out');
    // A run that stops is recorded against the facts of the stop (no sample rows sent), through a wrapper as for the id collision below.
    let runnerPath;
    if (row.halts) {
      runnerPath = path.join(work, 'stops.js');
      fs.writeFileSync(runnerPath, [
        "'use strict';",
        `const scenario = require(${JSON.stringify(DATA_SCENARIOS)}).scenarios[${JSON.stringify(name)}];`,
        `scenario.facts = [{ kind: 'end', status: 1 }, { kind: 'sends', op: scenario.facts.find((f) => f.kind === 'sends').op, count: 0 }];`,
        `process.argv[1] = ${JSON.stringify(path.join(SORTED_TESTS_DIR, 'record-route-oracle.js'))};`,
        "require('node:module').runMain();",
      ].join('\n'));
    }
    const run = runner(['--operation', 'data', '--only', name, '--out-dir', out, '--preload', preload], { work, runnerPath });
    assert.equal(run.status, 0, run.out);
    const lines = kit.linesOf(path.join(out, 'data'), name);
    assert.deepEqual(lines.filter((l) => l.ev === 'end').map((l) => l.status), [row.halts ? 1 : 0], `the run ends ${row.halts ? 1 : 0}`);
    const sends = lines.filter((l) => l.ev === 'send');
    const ops = sends.map((l) => l.op);
    const batch = ops.findIndex((op) => /^POST \S*\/\$batch$/.test(op));
    assert.ok(batch > 0, 'the columns went out in one change set');
    assert.equal(ops.filter((op) => /^POST \S*\/\$batch$/.test(op)).length, 1, 'once');
    const isRead = (op) => /^GET \S*\/EntityDefinitions\([^)]+\)\/Attributes\(LogicalName='[^']+'\)\?\$select=MetadataId,LogicalName,SchemaName,AttributeTypeName,SourceType$/.test(op);
    // A whole number or date column's kind is stated by its typed cast, read right after the column's keyed read.
    const isCast = (op) => /^GET \S*\/EntityDefinitions\([^)]+\)\/Attributes\(LogicalName='[^']+'\)\/Microsoft\.Dynamics\.CRM\.(Integer|DateTime)AttributeMetadata\?\$select=MetadataId(,\w+)+$/.test(op);
    assert.ok(ops.slice(batch + 1, batch + 1 + row.reads + row.casts).every((op) => isRead(op) || isCast(op)), 'the change set is followed by the keyed reads of its columns, nothing between');
    assert.equal(ops.filter(isRead).length, row.reads, 'keyed reads');
    assert.equal(ops.filter(isCast).length, row.casts, 'cast reads');
    assert.ok(!ops.some((op) => /^GET \S*\/Attributes\?\$select=MetadataId,LogicalName$/.test(op)), 'the column list is not read');
    assert.deepEqual(sends.filter((l) => /^POST \S*\/Attributes$/.test(l.op)).map((l) => JSON.parse(l.body.text).SchemaName), [], 'no column is created on its own');
    assert.equal(ops.length, row.requests, 'physical requests');
    assert.equal(ops.filter((op) => !/^GET /.test(op)).length, row.writes, 'physical writes');
    const printed = (l) => (l.ev === 'stdout' || l.ev === 'stderr' ? [`${l.ev} ${l.text}`] : []);
    if (!row.halts) {
      // Confirmed in full, the run says what the run whose answer was read says, on stdout and stderr: no warning a success does not give.
      assert.deepEqual(lines.flatMap(printed), kit.linesOf(path.join(kit.ORACLE, 'data'), name).flatMap(printed), 'printed as the committed run printed');
    } else {
      assert.match(lines.flatMap(printed).join(''), /stops here and does not create those columns again in this run|does not send the create again in this run/, 'and the stop says it does not create them again');
    }
    const file = (suffix) => lines.find((l) => l.ev === 'file' && l.path.endsWith(suffix)).text;
    const runEnd = file('/.maker-workspace/build-log.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.event === 'run-end');
    const status = JSON.parse(file('/.maker-workspace/build-status.json'));
    for (const [where, counts] of [['build-log.jsonl', runEnd], ['build-status.json', status]]) {
      assert.deepEqual({ ok: counts.ok, skip: counts.skip, error: counts.error }, { ok: row.ok, skip: row.skip, error: row.error }, `${where}: created / skipped / failed`);
    }
  });
}

// The interrupted-apply reruns count their ids on from CHAINED_IDS, as a new process mints new ids. Restarted at zero instead, the
// rerun of a create the service never received mints the very view id the interrupted apply left in its workspace — a collision no real process makes (a randomUUID
// does not repeat). Since SDK commit 4e3a1001250e the SDK refuses that create before it sends it: the build stops, says so, and sends no view create (the released bundle re-sent the id and recovered on the
// answer). An accepted, safer refusal, pinned here because the recorded reruns no longer reach it. (A create the service did carry out is found by name and no id is minted for it.) The runner is loaded through a
// wrapper that takes the scenario's idsFrom away and states the facts of the refusal, so the recorder holds them too.
for (const name of ['interrupted-rerun-unsent']) {
  test(`build/${name} with the id counter restarted at zero: the minted view id the workspace already holds is refused, no view is created`, { skip }, (t) => {
    const work = tempDir(t, 'id-collision');
    const wrapper = path.join(work, 'same-ids.js');
    const scenariosPath = path.join(SORTED_TESTS_DIR, 'fixtures', 'route-oracle', 'build', 'scenarios.js');
    const viewCreate = require(scenariosPath).scenarios['interrupted-rerun-unsent'].facts.find((f) => f.kind === 'sends').op;
    fs.writeFileSync(wrapper, [
      "'use strict';",
      `const scenario = require(${JSON.stringify(scenariosPath)}).scenarios[${JSON.stringify(name)}];`,
      'delete scenario.idsFrom;',
      `scenario.facts = [{ kind: 'end', status: 1 }, { kind: 'sends', op: ${JSON.stringify(viewCreate)}, count: 0 }];`,
      `process.argv[1] = ${JSON.stringify(path.join(SORTED_TESTS_DIR, 'record-route-oracle.js'))};`,
      "require('node:module').runMain();",
    ].join('\n'));
    const out = path.join(work, 'out');
    const run = runner(['--operation', 'build', '--only', name, '--out-dir', out], { work, runnerPath: wrapper });
    assert.equal(run.status, 0, run.out);
    const lines = kit.linesOf(path.join(out, 'build'), name);
    assert.equal(lines.find((l) => l.ev === 'end').status, 1);
    assert.deepEqual(lines.filter((l) => l.ev === 'send' && l.op === viewCreate).map((l) => l.op), [], 'no view create is sent');
    assert.match(lines.filter((l) => l.ev === 'stderr').map((l) => l.text).join(''), /views failed: The new view's minted id '[0-9a-f-]{36}' is already held in this workspace: the connection host's randomUUID repeated an id\. Nothing was written; give each new artifact its own id\.\n$/);
  });
}
