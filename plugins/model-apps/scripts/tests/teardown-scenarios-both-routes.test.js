'use strict';
// Every teardown scenario of the route oracle (fixtures/route-oracle/teardown/scenarios.js) and the ones it has not recorded
// (helpers/teardown-socket-scenarios.js), run on BOTH apply routes: the shipped engine route vs the retained older route. The engine
// route is main() — what the command line runs on --apply (host/teardown-apply.js over engine/gates/teardown-root.js, on Node's
// global agent); the older route is what main() ran before (helpers/teardown-older-entry.js, runOlder: host/node-transport.js under
// lib/sdk-http-client.js), kept for this comparison until it is deleted. Each runs in its
// own process over the same in-memory socket, answered by the same scenario, from the same starting folder, and compared.
// helpers/teardown-both-routes.js says what a run is read as (requests on the socket, calls above it, stdout, stderr, status,
// workspace, temp, home), when a run counts as having run at all, and its one normalisation; helpers/teardown-socket-child.js is
// the process.
//
// A run is compared only once it is shown to have done its scenario: the runner refuses a run that could not start, that its
// run limit ended, that never reached its entry or never called its route's own sender, and each run must then keep its
// scenario's facts (helpers/teardown-both-routes.js brokenFacts: how it ended, what arrived on the socket, the token asked for
// again, the result on stdout) — so two runs that both ended early never pass as equal.
//
// Two links make one chain. Here the engine route is held to the retained older route, below the socket and above it. The older route is held
// to the committed recordings (evals/model-apps/engine/recordings/route-oracle/teardown) by the link tests, on the SAME runs:
//   requests  every request on the socket against the recording's `send` lines, physically — method, URL, every header the
//             SDK's client wrote, in order and casing, and the body's bytes and digest; and the framing Node writes below that
//             client (Host, Connection, and a Content-Length that is the body's byte count) checked against what it must be;
//   calls     every call the SDK made of the HTTP client it was handed, how it settled and which settled with nothing sent —
//             instrumentation of that client, the same as the recorder's; not the engine root's attempt evidence, which these
//             tests do not read (engine/tests/write-root.test.js and engine/tests/teardown-root.test.js pin that);
//   stdout, stderr and how the run ended.
// So a recording proves the engine route through the retained older route, in this harness and not only in the recorder's.
//
// DISPOSITION says, per scenario, what the comparison is. A scenario it does not name is identical: the two observations must be
// deep-equal. A `declared` row names, by what it does, a difference listed for approval, with `rule(older, engine)`: it pins the
// difference exactly — each request, call ending, output and file that only one route has, whole — and returns the two
// observations with that difference resolved, which must then be deep-equal; a declared scenario still fails on anything else.
// Its `facts.engine` are the engine route's facts there. `excluded` says why a scenario is not run here. A later difference is
// declared the same way, by its own row and a scenario that shows it — never a loosened comparison. The engine route reads
// page-ownership records through checked readers: a record set it refuses as ambiguous or as overflowing, where the older route goes
// on, is one declared row each, and a record that is not JSON, which both refuse in other words, is a third. A clean run that
// keeps the changed-only snapshot because the tombstone lists another teardown says so in other words on the engine route: a fourth.
// Not a difference: the temporary workspace a killed run left (either route's: both name it `teardown-<pid>-<random>`) is removed,
// and stderr says so, by whichever route runs next — both make their workspace through lib/temp-workspace.js, whose
// first one per process sweeps (killed-run-workspace, identical, with that line among its facts).
//
// What a cancel is compared as (the `cancel` scenario): neither route has a SIGINT listener when the cancel comes at its
// request, so on both the platform ends the process there (helpers/teardown-socket-child.js cancel). The comparison is what each
// wrote before that — requests, calls, stdout, stderr, the workspace with the lease's lock and the tombstone left behind, temp,
// home — and how the process ended. A route that handled the signal would write `handled: true` and fail it.
const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { bothRoutes, runOn, brokenFacts, differences, tmpRoot } = require('./helpers/teardown-both-routes.js');
const { digestOf, FAKE_TOKEN } = require('./helpers/route-oracle-recorder.js');
const { recordingsDir, recordingsSkip } = require('./helpers/recordings-dir.js');
const { gateAtEntryClient, publishOf } = require('./helpers/teardown-scenario-dispositions.js');
const { writeReceipts, BROKEN_RECORD, NOT_JSON } = require('./helpers/teardown-socket-scenarios.js');

const RECORDED = path.join(__dirname, 'fixtures', 'route-oracle', 'teardown', 'scenarios.js');
const ADDED = path.join(__dirname, 'helpers', 'teardown-socket-scenarios.js');
const RECORDINGS = path.join(recordingsDir('route-oracle'), 'teardown');
const HOST = 'contoso.crm.dynamics.com';
const API = `https://${HOST}/api/data/v9.0`;
const ID = (n) => `0a7c1e00-0000-4000-8000-${String(n).padStart(12, '0')}`;

const ROOT = tmpRoot('teardown-both-routes-');
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

// A request on the socket as the runner reads it, every header line as written.
const BEARER = `Authorization: Bearer ${FAKE_TOKEN}`;
const ODATA = ['Accept: application/json', 'OData-MaxVersion: 4.0', 'OData-Version: 4.0'];
const NODE = [`Host: ${HOST}`, 'Connection: close'];
const PUBLISH_SENT = (body, length, url = `${API}/PublishXml`, method = 'POST') => ({
  method, url, body,
  rawHeaders: [BEARER, ...ODATA, 'Content-Type: application/json; charset=utf-8', `Content-Length: ${length}`, ...NODE],
});
const without = (list, indexes) => list.filter((_, i) => !indexes.includes(i));
// The settle of each offer `o` named, and its `no-send` line: what a declared difference above the socket is about.
const endingsOf = (calls, os) => calls.filter((e) => os.includes(e.o) && (e.ev === 'settle' || e.ev === 'no-send'));
const withoutEndings = (calls, os) => calls.filter((e) => !(os.includes(e.o) && (e.ev === 'settle' || e.ev === 'no-send')));
// A 204 as it settles, digested as helpers/route-oracle-recorder.js digestValue: SENT_204 as the socket answered it (and as the
// recorder's port would have, `asRecorded`); WITHHELD_204 the one the publication barrier answers in a withheld publish's place
// (lib/publication-barrier.js) — the older route settles its own withheld probe (`gate-at-entry-client`, o=2) with it too.
const SENT_204 = { value: { sha256: '2741807a9375cf42f12ddd651e59a063edef19ce31db0fb9a3ffe47d0dc6151d', status: 204 }, asRecorded: { sha256: 'e65d595fc07f70a97e838eca1c41b18a27de9021a9482eabfff43ea2afcd581f', status: 204 } };
const WITHHELD_204 = { sha256: 'c276b00ba81e18e3a2809babc661ab476df98c9ef0e956adb5b5850ef6091181', status: 204 };
const MILESTONE_RESET = '<importexportxml><entities><entity>contoso_milestone</entity></entities></importexportxml>';
const op = (method, address) => `${method} ${API}${address}`;

const PUBLISHER_KEPT = '▸ the publisher with prefix \'contoso\' is kept: teardown never deletes a publisher, which other solutions may share — delete it in Power Apps (Solutions → Publishers) once nothing uses it';

// The icon DELETE answered 101 (`http-101`): what the engine route does after it, which the older route never reaches.
const ICON = `${API}/webresourceset(${ID(5)})`;
const AFTER_101 = {
  requests: [
    { method: 'GET', url: `${API}/webresourceset?$select=webresourceid%2Cname&$filter=name%20eq%20%27contoso_oracleprojects_pagemanifest%27&$top=1`, rawHeaders: [BEARER, ...ODATA, ...NODE] },
    { method: 'DELETE', url: `${API}/webresourceset(${ID(6)})`, rawHeaders: [BEARER, ...ODATA, ...NODE] },
  ],
  calls: [
    { ev: 'settle', o: 47, error: { name: 'Error', message: 'Request failed: The request failed' } },
    { ev: 'offer', o: 48, call: 'get', url: `${API}/webresourceset?$select=webresourceid%2Cname&$filter=name%20eq%20'contoso_oracleprojects_pagemanifest'&$top=1`, headers: [], body: null },
    { ev: 'settle', o: 48, value: { sha256: '07695711d6ea85326171aa57149ccc935c7a57d1291a8a8cf62c38cdd67e5ae2', status: 200 }, asRecorded: { sha256: 'cc27c6a623b478050b875c3367e51b8b47d933f19b4587ebdcec7f68a9e7d2b8', status: 200 } },
    { ev: 'offer', o: 49, call: 'delete', url: `${API}/webresourceset(${ID(6)})`, headers: [], body: null },
    { ev: 'settle', o: 49, ...SENT_204 },
  ],
  stdout: `${JSON.stringify({
    ok: false,
    dryRun: false,
    deleted: {
      app: [ID(1)],
      resetDefaultViews: ['contoso_task', 'contoso_milestone'],
      relationship: ['contoso_project_contoso_task', 'contoso_project_contoso_milestone'],
      table: ['contoso_milestone', 'contoso_task', 'contoso_project'],
      webResource: [ID(6)],
    },
    skipped: [
      'generative pages proven for this app',
      'solution ContosoOracle (kept — 1 earlier step(s) failed, and a re-run needs this solution to tell the app\'s dashboards from same-named ones; it is deleted once the rest succeeds)',
    ],
    errors: [{ step: 'web resource contoso_oracleprojects_icon (generated app icon)', message: `Transport failure reaching ${ICON}: Request failed: The request failed` }],
  })}\n`,
  stderr: [
    `  [10/12] ✗ web resource contoso_oracleprojects_icon (generated app icon) — Transport failure reaching ${ICON}: Request failed: The request failed`,
    '  [11/12] ✓ web resource contoso_oracleprojects_pagemanifest (page manifest) (1 deleted)',
    '',
    '▶ solution',
    '  [12/12] ⊘ solution ContosoOracle (kept — 1 earlier step(s) failed, and a re-run needs this solution to tell the app\'s dashboards from same-named ones; it is deleted once the rest succeeds)',
    '',
    '✗ teardown finished with errors — 9 deleted, 1 not found, 1 failed, 1 kept (12 steps)',
    PUBLISHER_KEPT,
    'Operation completed with 1 error(s); see stdout JSON',
    '',
  ].join('\n'),
};
// The lease's lock (lib/app-operation-lease.js: `app-build.<sha256 of the lower-cased app unique name>.lock`, its token written
// by lib/apply-snapshot-store.js with the child's fixed host and seeded Math.random) and the tombstone (apply-snapshot.json), as
// the runner reads them: the process id is `<pid>`, so neither is JSON.
const LOCK_101 = `app-build.${crypto.createHash('sha256').update('contoso_oracleprojects').digest('hex')}.lock`;
const tombstone = (generation, teardowns) => `{"schema":3,"orgId":null,"envUrl":null,"appUniqueName":null,"appId":null,"solutionUniqueName":null,"generation":"${generation}","eligible":false,"debt":[{"artifactType":"app","identity":"","reason":"teardown-in-progress"}],"priorSpec":null,"expectedSitemap":null,"artifacts":{},"teardowns":${teardowns}}`;
const MINTED = (n) => `dec0de00-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WORKSPACE_101 = {
  older: {
    [LOCK_101]: `{"v":1,"pid":<pid>,"at":1735689600000,"host":"oracle-host","platform":"${process.platform}","rnd":"w4s40wpv84e"}`,
    'apply-snapshot.json': tombstone(MINTED(3), `[{"id":"${MINTED(2)}","pid":<pid>,"at":1735689600000}]`),
  },
  engine: { 'apply-snapshot.json': tombstone(MINTED(6), '[]') },
};

// The page-record scenarios (helpers/teardown-socket-scenarios.js). The engine route reads this app's page-ownership records through
// checked readers before it sends anything, and refuses a set it cannot read as one answer: nothing on the socket, the page step
// failed with its words, every step not attempted, the tombstone and the records kept. The older route reads every record as it
// is; over two records that name one page two ways, or past a listing bound, it goes on and tears the app down whole.
const PAGE_STEP = 'generative pages proven for this app';
const NOT_ATTEMPTED = ' (not attempted - page ownership could not be preserved before app deletion)';
const SECTIONS = [
  ['app', ['app module "Oracle Projects"']],
  ['pages', [PAGE_STEP]],
  ['views', ['reset default views for contoso_task (drop parent lookups)', 'reset default views for contoso_milestone (drop parent lookups)']],
  ['relationships', ['relationship contoso_project_contoso_task', 'relationship contoso_project_contoso_milestone']],
  ['tables', ['table contoso_milestone', 'table contoso_task', 'table contoso_project']],
  ['web-resources', ['web resource contoso_oracleprojects_icon (generated app icon)', 'web resource contoso_oracleprojects_pagemanifest (page manifest)']],
  ['solution', ['solution ContosoOracle']],
];
// What a run writes when its page step fails before the app delete, with `words` as the page step's error.
const refusedAt = (words) => {
  let step = 0;
  return {
    stdout: `${JSON.stringify({ ok: false, dryRun: false, deleted: {}, skipped: SECTIONS.flatMap(([, steps]) => steps).map((label) => `${label}${NOT_ATTEMPTED}`), errors: [{ step: PAGE_STEP, message: words }] })}\n`,
    stderr: [
      '', '▶ pages', `  [2/12] ✗ ${PAGE_STEP} — ${words}`, '',
      ...SECTIONS.flatMap(([section, steps]) => [`▶ ${section}`, ...steps.map((label) => `  [${++step}/12] ⊘ ${label}${NOT_ATTEMPTED}`), '']),
      '✗ teardown finished with errors — 0 deleted, 0 not found, 1 failed, 12 not attempted (13 steps)',
      PUBLISHER_KEPT,
      'Operation completed with 1 error(s); see stdout JSON',
      '',
    ].join('\n'),
  };
};
// The older route's result over the page-record scenarios: the app and everything it made deleted, the pages already gone.
const TORN_DOWN = `${JSON.stringify({
  ok: true,
  dryRun: false,
  deleted: {
    app: [ID(1)],
    resetDefaultViews: ['contoso_task', 'contoso_milestone'],
    relationship: ['contoso_project_contoso_task', 'contoso_project_contoso_milestone'],
    table: ['contoso_milestone', 'contoso_task', 'contoso_project'],
    webResource: [ID(5), ID(6)],
    solution: [ID(4)],
  },
  skipped: [PAGE_STEP],
  errors: [],
})}\n`;
// A scenario's receipts as the command line's writer leaves them, written again here into a folder of their own.
const receiptsOf = (name) => {
  const dir = fs.mkdtempSync(path.join(ROOT, `${name}-receipts-`));
  writeReceipts(dir, name);
  return Object.fromEntries(fs.readdirSync(dir).sort().map((file) => [file, fs.readFileSync(path.join(dir, file), 'utf8')]));
};
const PAGE_RECORD_FACTS = [{ kind: 'end', status: 1 }, { kind: 'sends', op: op('POST', '/$batch'), count: 0 }, { kind: 'stdout-json', match: { ok: false, dryRun: false } }];
const refusedWhereOlderGoesOn = (name, declared, wordsOf) => ({
  declared,
  facts: { engine: PAGE_RECORD_FACTS },
  rule(older, engine) {
    const receipts = receiptsOf(name);
    assert.equal(older.stdout, TORN_DOWN, 'the older route tears the app down whole');
    assert.deepEqual(older.workspace, {}, 'the older route clears the records with the rest of the workspace');
    return {
      older: {
        ...older,
        requests: [],
        calls: [],
        ...refusedAt(wordsOf(receipts)),
        status: 1,
        workspace: { 'apply-snapshot.json': tombstone(MINTED(4), '[]'), ...receipts },
      },
      engine,
    };
  },
});
// The parser's own words for the record that is not JSON, as both routes quote them.
const PARSER_WORDS = (() => { try { JSON.parse(NOT_JSON); } catch (error) { return error.message; } throw new Error('the record parsed'); })();
const NOT_READABLE = ' is not a readable page-ownership record';
const RECORD_ADVICE = ' - inspect it; delete it only if no page it names still exists';
const DISPOSITION = {
  'gate-below-entry': {
    // It drives the publication barrier below the entry with its own driver (fixtures/route-oracle/teardown/scenarios.js), not
    // the command line; on the engine route it would run the older route's code under another name, so it is not claimed as either.
    excluded: 'driven below the entry by its own driver, not by the command line',
  },
  'gate-at-entry-client': {
    declared: gateAtEntryClient.declared,
    // The probe's two-table publish (o=1) while contoso_task is held: the older route trims it to contoso_milestone and sends that,
    // the first request of the run; the engine route refuses the trimmed call (a prepared call is not trimmed) and sends nothing
    // for it. Everything else — the offer itself, every other request and call, output, files — must be the same.
    facts: {
      engine: [
        { kind: 'end', status: 0 },
        { kind: 'sends', op: op('POST', '/PublishXml'), count: 2, bodyIncludes: [MILESTONE_RESET] },
        { kind: 'sends', op: op('POST', '/PublishAllXml'), count: 0 },
      ],
    },
    rule(older, engine) {
      const { omitted: { index, offer, method, url, body }, engineEndings } = gateAtEntryClient;
      assert.deepEqual(older.requests[index], PUBLISH_SENT(body, Buffer.byteLength(body), url, method), 'the older route sends the trimmed publish first, as this request');
      assert.deepEqual(endingsOf(older.calls, [offer]), [{ ev: 'settle', o: offer, ...SENT_204 }]);
      assert.deepEqual(endingsOf(engine.calls, [offer]), engineEndings);
      return {
        older: { ...older, requests: without(older.requests, [index]), calls: withoutEndings(older.calls, [offer]) },
        engine: { ...engine, calls: withoutEndings(engine.calls, [offer]) },
      };
    },
  },
  'unreadable-inline': {
    declared: 'over an unreadable binding store, each inline table publish is withheld, not sent',
    // No batched publish (helpers/teardown-socket-scenarios.js): the older route publishes each reset view's table inline, over a
    // store it cannot read — requests 22 and 32; the engine route withholds every table publish it cannot clear and settles each
    // with the barrier's 204, sending nothing. Same stdout, stderr and status.
    facts: {
      engine: [
        { kind: 'end', status: 0 },
        { kind: 'sends', op: op('POST', '/PublishXml'), count: 0 },
        { kind: 'sends', op: op('POST', '/$batch'), count: 1 },
      ],
    },
    rule(older, engine) {
      assert.deepEqual([older.requests[22], older.requests[32]], [PUBLISH_SENT(publishOf('contoso_task'), 104), PUBLISH_SENT(publishOf('contoso_milestone'), 109)], 'the older route publishes the two reset tables inline, as these requests');
      for (const [o, tables] of [[23, ['contoso_task']], [33, ['contoso_milestone']]]) {
        const offer = { ev: 'offer', o, call: 'post', url: `${API}/PublishXml`, headers: [], body: { json: publishOf(...tables) } };
        assert.deepEqual(older.calls.find((e) => e.ev === 'offer' && e.o === o), offer);
        assert.deepEqual(endingsOf(older.calls, [o]), [{ ev: 'settle', o, ...SENT_204 }]);
        assert.deepEqual(endingsOf(engine.calls, [o]), [{ ev: 'no-send', o }, { ev: 'settle', o, value: WITHHELD_204, asRecorded: WITHHELD_204 }]);
      }
      return {
        older: { ...older, requests: without(older.requests, [22, 32]), calls: withoutEndings(older.calls, [23, 33]) },
        engine: { ...engine, calls: withoutEndings(engine.calls, [23, 33]) },
      };
    },
  },
  'http-101': {
    declared: 'a DELETE answered 101 fails as a transport failure and the run goes on, where the older route ends there',
    // The icon DELETE (o=47) answered 101. The older route hands the socket over and the DELETE never settles: with nothing left to
    // wait on, Node ends the process with status 0, nothing on stdout, and the lease's lock and the run's tombstone left behind
    // (its facts say so). The engine route fails that DELETE as a transport failure and     goes on: AFTER_101, exactly — two
        // requests and no other (the web resources' set name was read at the run's first request and is not asked again), their calls, the result,
        // the rest of stderr, status 1 — then releases the lease and keeps the tombstone's debt. The engine route's run is the older route's with that continuation, and nothing else.
    facts: {
      engine: [
        { kind: 'end', status: 1 },
        { kind: 'sends', op: `DELETE ${ICON}`, count: 1 },
        { kind: 'sends', op: op('DELETE', `/webresourceset(${ID(6)})`), count: 1 },
        { kind: 'stdout-json', match: { ok: false, dryRun: false } },
      ],
    },
    rule(older, engine) {
      assert.deepEqual(older.calls.at(-1), { ev: 'offer', o: 47, call: 'delete', url: ICON, headers: [], body: null }, 'the older route ends on the icon DELETE, unsettled');
      assert.deepEqual([older.stdout, older.status, older.signal], ['', 0, null]);
      assert.deepEqual(older.workspace, WORKSPACE_101.older, 'the older route leaves the lease\'s lock and its tombstone, as these');
      return {
        older: {
          ...older,
          requests: [...older.requests, ...AFTER_101.requests],
          calls: [...older.calls, ...AFTER_101.calls],
          stdout: AFTER_101.stdout,
          stderr: `${older.stderr}${AFTER_101.stderr}`,
          status: 1,
          workspace: WORKSPACE_101.engine,
        },
        engine,
      };
    },
  },
  'page-records-ambiguous': refusedWhereOlderGoesOn(
    'page-records-ambiguous',
    'two page-ownership records that name one page under two keys are refused before anything is sent, where the older route deletes the app',
    (receipts) => `This app's records (${Object.keys(receipts).join(', ')}) disagree about which names identify page ${ID(51)}; run the same teardown command again when no build or other teardown is using this workspace. If it refuses again, move aside all but one of the listed files (keep them, unedited; touch no other file) and preview without --apply. Apply only after a successful preview lists the page as "would delete"; if it fails or omits the page, stop; if not proven, try another listed file. If none says "would delete", the apply leaves the page: remove it only if yours. Re-preview after any change; unsure where a record came from? Check the page in Power Apps first.`,
  ),
  'page-records-overflow': refusedWhereOlderGoesOn(
    'page-records-overflow',
    'page-ownership records past the bound one listing reads are refused before anything is sent, where the older route deletes the app',
    () => 'The workspace folder \'.maker-workspace\' has more than 1 names that look like page records; check that `--workspace` points to the workspace this app was built with.',
  ),
  'page-record-not-json': {
    declared: 'a page-ownership record that is not JSON is refused in other words: the record by its file name, not its path, and the parser\'s words marked as such',
    // Both routes refuse it before anything is sent and keep the same files; only the page step's words differ, on stdout and stderr.
    facts: { engine: PAGE_RECORD_FACTS },
    rule(older, engine) {
      const olderWords = `${['<run>', 'app', '.maker-workspace', BROKEN_RECORD].join(path.sep)}${NOT_READABLE} (${PARSER_WORDS})${RECORD_ADVICE}`;
      const engineWords = `${BROKEN_RECORD}${NOT_READABLE} (not valid JSON: ${PARSER_WORDS})${RECORD_ADVICE}`;
      const ofOlder = refusedAt(olderWords);
      assert.deepEqual([older.stdout, older.stderr], [ofOlder.stdout, ofOlder.stderr], 'the older route names the record by its path');
      return { older: { ...older, ...refusedAt(engineWords) }, engine };
    },
  },
  'earlier-teardown-listed': {
    declared: 'a clean run that keeps the snapshot because the tombstone lists another teardown whose process id is in use says what it saw and to re-run this teardown once none runs, where the older route says the last of them to finish removes it',
    // Both delete the app, keep the same files and end ok; only the words for the kept snapshot differ, in the result's
    // `snapshotKept` (stdout) and the line on stderr. The listed id is this test's process (helpers/teardown-socket-scenarios.js).
    rule(older, engine) {
      const olderWords = '1 other teardown(s) of this workspace are still running';
      const engineWords = `it still lists 1 other teardown(s) of this workspace (pid ${process.pid}) whose process id is in use, and this run cannot tell `
        + 'whether that is a teardown still running or another process that now has its id. Once no other teardown of this app is running, '
        + 're-run this teardown to remove the snapshot (an entry stops counting 5 minutes after it was last seen).';
      const olderLine = `▸ the changed-only snapshot stays tombstoned: ${olderWords}. The last of them to finish removes it.`;
      const once = (text, part) => text.split(part).length - 1;
      assert.deepEqual([once(older.stdout, `"snapshotKept":"${olderWords}"`), once(older.stderr, `\n${olderLine}\n`)], [1, 1], 'the older route\'s words, once each');
      return {
        older: {
          ...older,
          stdout: older.stdout.replace(`"snapshotKept":"${olderWords}"`, `"snapshotKept":"${engineWords}"`),
          stderr: older.stderr.replace(`\n${olderLine}\n`, `\n▸ the changed-only snapshot stays tombstoned: ${engineWords}\n`),
        },
        engine,
      };
    },
  },
};

/**
 * Where a run of the retained older route differs from its committed recording, as `section: …` lines (empty when it is the one recorded).
 * `requests`: the recording's `send` lines and the requests on this socket, as one physical form each — method, URL (the
 * recording's as WHATWG URL serialises it, which is what Node writes: `'` in a query is `%27`), the header lines the SDK's client
 * wrote in order and casing (a recorded header's type is not on the wire), the body's byte count and sha256; and the framing Node
 * adds below that client, which the recording does not hold, held to what it must be instead: `Host` the environment's,
 * `Connection: close`, and `Content-Length` the body's byte count exactly when there is a body. The recorded transport policy
 * (timeouts, includeHeaders) is not on the wire and is not compared here.
 * `calls`: the run's calls read as the recording writes them (helpers/route-oracle-recorder.js oracleLines): an offer's body by
 * size and digest, a settled value as the recorder's in-memory port would have returned it (`asRecorded`). Then stdout, stderr
 * and how the run ended (`{ status }`, or `{ cancelled: 'SIGINT' }` for a run the platform ended at its cancel).
 */
function linkOf(run, name) {
  const recording = fs.readFileSync(path.join(RECORDINGS, `${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const bodyOf = (bytes) => ({ bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
  const recorded = recording.filter((e) => e.ev === 'send').map((s) => ({
    method: s.method,
    url: new URL(s.url).href,
    headers: s.headers.map(([k, , v]) => `${k}: ${v}`),
    body: s.body ? { bytes: s.body.bytes, sha256: s.body.sha256 } : null,
    framing: [`Host: ${HOST}`, 'Connection: close', ...(s.body ? [`Content-Length: ${s.body.bytes}`] : [])],
  }));
  const FRAMING = ['host', 'connection', 'content-length', 'transfer-encoding'];
  const physical = run.transcript.filter((e) => e.ev === 'request').sort((a, b) => a.n - b.n).map((req) => {
    const bytes = req.body === undefined ? null : typeof req.body === 'string' ? Buffer.from(req.body, 'utf8') : Buffer.from(req.body.base64, 'base64');
    const lines = (keep) => req.rawHeaders.filter(([k]) => FRAMING.includes(k.toLowerCase()) === keep).map(([k, v]) => `${k}: ${v}`);
    const framing = lines(true);
    return {
      method: req.method,
      url: req.url,
      headers: lines(false),
      body: bytes && bodyOf(bytes),
      // In one fixed order, so only what each says is compared: where Node writes Content-Length among the headers is the client's.
      framing: ['Host', 'Connection', 'Content-Length', 'Transfer-Encoding'].flatMap((k) => framing.filter((line) => line.startsWith(`${k}: `))),
    };
  });
  const ofRun = run.transcript.filter((e) => ['offer', 'no-send', 'settle'].includes(e.ev)).map((e) => {
    if (e.ev === 'offer') return { ...e, body: digestOf(e.body, { keep: 0 }) };
    if (e.ev === 'settle') return e.error ? { ev: 'settle', o: e.o, error: e.error } : { ev: 'settle', o: e.o, value: e.asRecorded };
    return e;
  });
  const text = (ev) => recording.filter((e) => e.ev === ev).map((e) => e.text).join('');
  const end = recording.find((e) => e.ev === 'end');
  const ended = end.cancelled ? { cancel: [{ ev: 'cancel', signal: end.cancelled, handled: false }] } : { status: end.status };
  return [
    ...differences(recorded, physical, 'requests'),
    ...differences(plain(recording.filter((e) => ['offer', 'no-send', 'settle'].includes(e.ev))), plain(ofRun), 'calls'),
    ...differences(text('stdout'), run.stdout, 'stdout'),
    ...differences(text('stderr'), run.stderr, 'stderr'),
    ...differences(ended, end.cancelled ? { cancel: run.cancel } : { status: run.status }, 'end'),
  ];
}
const ALL = [...Object.keys(require(RECORDED).scenarios).map((name) => [RECORDED, name]), ...Object.keys(require(ADDED).scenarios).map((name) => [ADDED, name])];
const RUN = ALL.filter(([, name]) => !(DISPOSITION[name] && DISPOSITION[name].excluded));
const fileOf = (name) => RUN.find(([, n]) => n === name)[0];
const runs = new Map();
// Each scenario runs once on each route; the link and plant tests read the same runs.
const pairOf = (name) => {
  if (!runs.has(name)) runs.set(name, bothRoutes(fileOf(name), name, { root: ROOT }));
  return runs.get(name);
};
// A route's facts in a scenario: the scenario's own (the retained older route), or the engine route's a declared row gives.
const factsOf = (name, route) => {
  const row = DISPOSITION[name];
  if (route === 'engine' && row && row.facts && row.facts.engine) return row.facts.engine;
  return require(fileOf(name)).scenarios[name].facts || [];
};
// Whether the comparison of a declared scenario fails: its rule refuses the runs, or what it returns is not deep-equal.
const declaredFails = (name, older, engine) => {
  let compared;
  try { compared = DISPOSITION[name].rule(older, engine); } catch (error) { return [`rule: ${error.message.split('\n')[0]}`]; }
  return differences(compared.older, compared.engine);
};

describe('teardown scenarios on both apply routes, over one socket', { concurrency: 4 }, () => {
  test('every disposition names a scenario that exists, and each scenario is run or excluded with a reason', () => {
    const names = ALL.map(([, name]) => name);
    assert.equal(new Set(names).size, names.length, 'a scenario name in both modules');
    for (const name of Object.keys(DISPOSITION)) assert.ok(names.includes(name), `DISPOSITION names ${name}, which no module has`);
    for (const [name, row] of Object.entries(DISPOSITION)) assert.ok(typeof row.excluded === 'string' || (typeof row.declared === 'string' && typeof row.rule === 'function'), name);
    for (const [file, name] of RUN) assert.ok(Array.isArray(require(file).scenarios[name].facts) && require(file).scenarios[name].facts.length > 0, `${name} has no facts`);
  });

  for (const [, name] of RUN) {
    const row = DISPOSITION[name];
    test(`${name}: ${row ? `declared — ${row.declared}` : 'identical'}`, async () => {
      const { older, engine } = await pairOf(name);
      assert.deepEqual(older.refused, [], 'the retained older route met a request no rule answers, the other route\'s sender, or a real socket');
      assert.deepEqual(engine.refused, [], 'the engine route met a request no rule answers, the other route\'s sender, or a real socket');
      assert.deepEqual(brokenFacts(older, factsOf(name, 'older')), [], 'the retained older route did not do the scenario');
      assert.deepEqual(brokenFacts(engine, factsOf(name, 'engine')), [], 'the engine route did not do the scenario');
      const compared = row ? row.rule(older, engine) : { older, engine };
      const found = differences(compared.older, compared.engine);
      assert.deepEqual(found, [], `the engine route vs the retained older route (older → engine):\n${found.slice(0, 20).join('\n')}`);
    });
  }

  test('cancel: the platform ends the process at the same request on both routes, no SIGINT handled', async () => {
    const { older, engine } = await pairOf('cancel');
    for (const run of [older, engine]) {
      assert.deepEqual(run.cancel, [{ ev: 'cancel', signal: 'SIGINT', handled: false }]);
      assert.ok(process.platform === 'win32' ? run.status === 1 && run.signal === null : run.signal === 'SIGINT', `ended as ${run.status}/${run.signal}`);
    }
  });

  test('retry-after-long: both routes wait the same capped 60 s for a Retry-After of 600 s, then send the DELETE once more', async () => {
    const { older, engine } = await pairOf('retry-after-long');
    const DELETE = `${API}/RelationshipDefinitions(${ID(31)})`;
    for (const run of [older, engine]) {
      assert.deepEqual(run.calls.filter((e) => e.ev === 'wait'), [{ ev: 'wait', ms: 60000 }]);
      assert.equal(run.requests.filter((req) => req.method === 'DELETE' && req.url === DELETE).length, 2);
    }
  });

  test('workflow-uncertain: the rule is deactivated and deleted on both routes, and the store keeps the unconfirmed effect', async () => {
    const { older, engine, start } = await pairOf('workflow-uncertain');
    const RULE = `${API}/workflows(${ID(41)})`;
    const store = (dir) => Object.entries(dir).filter(([name]) => name.startsWith('managed-bindings.'));
    const before = fs.readdirSync(path.join(start, 'app', '.maker-workspace')).filter((name) => name.startsWith('managed-bindings.'))
      .map((name) => [name, fs.readFileSync(path.join(start, 'app', '.maker-workspace', name), 'utf8')]);
    for (const run of [older, engine]) {
      assert.deepEqual(run.requests.filter((req) => req.url === RULE).map((req) => req.method), ['PATCH', 'DELETE']);
      assert.equal(run.status, 0);
      assert.deepEqual(store(run.workspace), before, 'the binding store is left as it was');
      assert.match(store(run.workspace)[0][1], /"state": "unconfirmed"/);
    }
  });

  // The declared page-record rows pin what only the engine route does there; this pins the retained older route's run whole: it is
  // no-debt's run with one read more — the saved layer asked for the records' pages, which are gone — and nothing else. The workspace
  // folder no-debt never has is the one its records were in, left empty.
  for (const [name, ids] of [['page-records-ambiguous', [ID(51)]], ['page-records-overflow', [ID(52), ID(51)]]]) {
    test(`${name}: the retained older route runs no-debt's teardown with one read of the records' pages more`, async () => {
      const [{ older }, { older: plain }] = await Promise.all([pairOf(name), pairOf('no-debt')]);
      const url = `${API}/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=uxagentprojectid,name,componentstate&$filter=${ids.map((id) => `uxagentprojectid%20eq%20${id}`).join('%20or%20')}`;
      const at = older.requests.findIndex((req) => req.url === url);
      assert.deepEqual(older.requests[at], { method: 'GET', url, rawHeaders: [BEARER, ...ODATA, ...NODE] }, 'the saved layer is asked for the records\' pages');
      const offers = older.calls.filter((e) => e.ev === 'offer' && e.url.includes('/uxagentprojects/'));
      assert.equal(offers.length, 1, 'one call reads the records\' pages');
      const { o } = offers[0];
      const calls = older.calls.filter((e) => e.o !== o).map((e) => (e.o > o ? { ...e, o: e.o - 1 } : e));
      assert.deepEqual([plain.workspace, older.workspace], [null, {}], 'the records\' folder is left empty');
      const found = differences(plain, { ...older, requests: without(older.requests, [at]), calls, workspace: null });
      assert.deepEqual(found, [], `no-debt → ${name} on the retained older route, that read aside:\n${found.slice(0, 20).join('\n')}`);
    });
  }
  const recorded = Object.keys(require(RECORDED).scenarios).filter((name) => RUN.some(([file, n]) => file === RECORDED && n === name));
  for (const name of recorded) {
    test(`${name}: the retained older route here is the one its recording holds, on the socket and above it`, { skip: recordingsSkip('route-oracle') }, async () => {
      const found = linkOf((await pairOf(name)).older, name);
      assert.deepEqual(found, [], `recording → the retained older route here:\n${found.slice(0, 20).join('\n')}`);
    });
  }

  test('planted: a run that never reaches its entry is refused on either route, not compared', async () => {
    const { start } = await pairOf('delete-401-once');
    for (const route of ['older', 'engine']) {
      await assert.rejects(runOn(route, ADDED, 'delete-401-once', start, { root: ROOT, plant: { exitBeforeEntry: true } }), /did not reach its entry once \(0 entry witnesses; status 0\)/);
    }
  });

  test('planted: the retained older route answered otherwise here no longer links to its recording', { skip: recordingsSkip('route-oracle') }, async () => {
    const { start } = await pairOf('no-debt');
    const planted = await runOn('older', RECORDED, 'no-debt', start, { root: ROOT, plant: { swapAnswers: ['contoso_task', 'contoso_milestone'] } });
    assert.ok(linkOf(planted, 'no-debt').some((line) => line.startsWith('calls')));
  });

  test('planted: a header dropped on both routes alike breaks the older route\'s link to its recording, on the socket', { skip: recordingsSkip('route-oracle') }, async () => {
    const { start } = await pairOf('no-debt');
    const plant = { dropHeader: 'OData-MaxVersion' };
    const [older, engine] = await Promise.all(['older', 'engine'].map((route) => runOn(route, RECORDED, 'no-debt', start, { root: ROOT, plant })));
    assert.deepEqual(differences(older, engine), [], 'the two routes still agree with each other');
    const found = linkOf(older, 'no-debt');
    assert.ok(found.length && found.every((line) => line.startsWith('requests[')) && found.some((line) => line.includes('OData-MaxVersion')), found.slice(0, 5).join('\n'));
  });

  // Each planted fault changes what the engine route DOES in one run from the same starting folder; the comparison with the retained older route's
  // unplanted run must then fail, in the section named.
  const tokensOf = (start) => {
    const dir = path.join(start, 'app', '.maker-workspace');
    const [file] = fs.readdirSync(dir).filter((name) => name.startsWith('managed-bindings.'));
    return [...new Set([...fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/"token": "([0-9a-f-]{36})"/g)].map((m) => m[1]))];
  };
  const PLANTS = [
    ['an extra request', 'no-debt', () => ({ extraRequestAfter: 3 }), '.requests'],
    ['a dropped header', 'no-debt', () => ({ dropHeader: 'OData-MaxVersion' }), '.requests'],
    ['two answers swapped', 'no-debt', () => ({ swapAnswers: ['contoso_task', 'contoso_milestone'] }), '.calls'],
    ['a same-length stdout edit', 'no-debt', () => ({ stdoutEdit: ['"ok":true', '"ok":tru3'] }), '.stdout'],
    ['another exit status', 'no-debt', () => ({ exitAs: 3 }), '.status'],
    ['a same-size byte edit in the workspace', 'workflow-uncertain', () => ({ workspaceEdit: ['"revision": 5', '"revision": 7'] }), '.workspace'],
    ['two ids the normalisation does not map, swapped', 'workflow-uncertain', (start) => {
      const tokens = tokensOf(start);
      assert.equal(tokens.length, 2, 'the seeded store holds two tokens');
      return { workspaceSwap: tokens };
    }, '.workspace'],
  ];
  for (const [fault, name, plantOf, section] of PLANTS) {
    test(`planted: ${fault} fails the comparison in ${section}`, async () => {
      const { older, engine, start } = await pairOf(name);
      assert.deepEqual(differences(older, engine), [], `${name} differs without the plant`);
      const planted = await runOn('engine', fileOf(name), name, start, { root: ROOT, plant: plantOf(start) });
      const found = differences(older, planted);
      assert.ok(found.some((line) => line.startsWith(section)), `expected a difference in ${section}, found:\n${found.slice(0, 10).join('\n')}`);
    });
  }

  // A declared difference is pinned whole: a fault in the part only one route has fails it as surely as one elsewhere.
  const DECLARED_PLANTS = [
    ['a header added to the request only the retained older route sends', 'gate-at-entry-client', 'older', { headerOn: [0, 'X-Oracle-Control', '1'] }],
    ['a request more after the engine route\'s continuation', 'http-101', 'engine', { extraRequestAfter: 49 }],
    ['a stdout edit outside the declared difference', 'unreadable-inline', 'engine', { stdoutEdit: ['"ok":true', '"ok":tru3'] }],
    ['the older route\'s result edited where it goes on', 'page-records-ambiguous', 'older', { stdoutEdit: ['"ok":true', '"ok":tru3'] }],
    ['a record the engine route keeps, edited', 'page-records-overflow', 'engine', { workspaceEdit: ['"key":"details"', '"key":"detailz"'] }],
    ['the engine route\'s words for a record that is not JSON, edited', 'page-record-not-json', 'engine', { stdoutEdit: ['not valid JSON: ', 'not valid JSON; '] }],
    ['the engine route\'s words for a kept snapshot, edited', 'earlier-teardown-listed', 'engine', { stdoutEdit: ['cannot tell whether', 'can tell whether'] }],
  ];
  for (const [fault, name, route, plant] of DECLARED_PLANTS) {
    test(`planted: ${fault} fails the declared ${name}`, async () => {
      const pair = await pairOf(name);
      assert.deepEqual(declaredFails(name, pair.older, pair.engine), [], `${name} differs beyond its declaration without the plant`);
      const planted = await runOn(route, fileOf(name), name, pair.start, { root: ROOT, plant });
      const found = declaredFails(name, route === 'older' ? planted : pair.older, route === 'engine' ? planted : pair.engine);
      assert.ok(found.length > 0, `${fault} passed the declared ${name}`);
    });
  }
});
