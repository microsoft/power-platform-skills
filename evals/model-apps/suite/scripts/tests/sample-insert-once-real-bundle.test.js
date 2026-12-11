'use strict'; // @test area=build layer=root kind=behaviour
// Sample rows that have no key are inserted at most once — over the REAL vendored SDK, the plugin's own HTTP client, the build's own
// whole-run retry loop (buildModelApp) and the stateful fake Dataverse of helpers/fake-lifecycle-org.js, through the harness the
// lifecycle tests share (helpers/lifecycle-harness.js).
//
// Rows with no single-column alternate key and no unique primary name cannot be matched by a re-run, and the bulk insert that writes
// them (CreateMultiple) carries no per-row identity the service could use to drop a second copy. So the only thing that keeps a second
// copy out is never sending the insert again unless it is PROVED that the first did not run. Before this, an insert the service ran and
// then answered with a SQL timeout (`0x80044151`, a code the build's retry rides out) was sent again by the build's own retry — one
// successful build, two inserts, two copies. Held here, within one run of the build (a later, separate run is the maker's to make: the
// stop tells them that it inserts every keyless table's rows again):
//   1. every answer that does not PROVE the insert did not run — a SQL timeout, a 500 (one whose words read as a deadlock victim's too:
//      the HTTP client does not send this request again on one), a gateway's 504, a reset after the send, a 200 whose body could not be
//      read or was cut off (whatever its words or code say of a name that did not resolve: the status proves the request arrived), a
//      failure the transport could not explain, a 200 without the ids of the rows or with ids that are not ids (the empty GUID is not
//      one) — stops the build with the unknown-outcome code, after ONE insert on the wire, in words that name the table, say the rows
//      may already be there, and say that the next build inserts the sample rows of every keyless table again;
//   2. a failure that proves the insert never left still lets the build's retry run it, once, as before;
//   3. an insert that SUCCEEDED is not sent again when a later phase fails and the build's retry runs every phase again.
const { test } = require('node:test');
const assert = require('node:assert');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('./helpers/lifecycle-harness.js');
const { stampAnswerEvidence } = require('../../../../../plugins/model-apps/engine/transport/answer-evidence.js');

// One table whose sample rows have no key: the second row has no primary name, so the build cannot match the rows by name
// (entity-provision.js chooseMatchOn) and the SDK inserts every row it is given.
function keylessSpec() {
  return {
    schemaVersion: 2,
    solution: { uniqueName: 'ContosoNotes', displayName: 'Contoso Notes', publisherPrefix: 'contoso' },
    app: { name: 'Notes' },
    entities: [{
      schemaName: 'contoso_note', displayName: 'Note', pluralName: 'Notes',
      primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_body', displayName: 'Body', type: 'Text', maxLength: 200 }],
    }],
    sampleData: { contoso_note: [{ contoso_name: 'Alpha' }, { contoso_body: 'a note with no name' }] },
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_note', title: 'Notes' }] }] }] },
  };
}

// The bulk insert as the fake's transport receives it:
//   POST https://<org>/api/data/v9.2/contoso_notes/Microsoft.Dynamics.CRM.CreateMultiple   { "Targets": [ … ] }
const isInsert = (req, set = 'contoso_notes') => req.method === 'POST' && new URL(req.url).pathname.endsWith(`/${set}/Microsoft.Dynamics.CRM.CreateMultiple`);
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// How the first insert ends. `ran`: the fake applies it before answering, so the rows are in the environment whatever the answer says.
const ANSWERS = {
  'a SQL timeout (500 0x80044151) after it ran': { ran: true, answer: () => json(500, { error: { code: '0x80044151', message: 'SQL timeout expired.' } }) },
  // A SQL timeout whose message quotes a row's text that happens to spell the deadlock victim's SQL number: the HTTP client used to read
  // that as a rollback and send the insert again below the build — two inserts, four rows, a clean build.
  'a SQL timeout whose message quotes the deadlock number': { ran: true, answer: () => json(500, { error: { code: '0x80044151', message: "SQL timeout expired while processing sample row 'Sql Number: 1205'." } }) },
  // The shape of a live-captured deadlock victim (retry-policy.js isDeadlockVictimAnswer), which no recording shows for this request: it is
  // not proof the insert rolled back here, so the client hands it up as it came.
  'a 500 that reads as a deadlock victim': { ran: true, answer: () => json(500, { error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } }) },
  'a plain 500 after it ran': { ran: true, answer: () => json(500, { error: { code: '0x80040216', message: 'An unexpected error occurred.' } }) },
  'a gateway 504 after it ran': { ran: true, answer: () => json(504, { error: { code: '0x80040216', message: 'Gateway Timeout' } }) },
  // The shape the plugin's transport reports a connection that broke after the request was written (host/dataverse-auth.js makeRequest).
  'a reset after it ran': { ran: true, answer: () => ({ error: 'socket hang up', code: 'ECONNRESET' }) },
  // The service wrote the rows and its answer lost their ids: the SDK raises INVALID_ARGUMENT ("returned 0 id(s) for 2 row(s)").
  'a 200 without the ids': { ran: true, answer: () => json(200, {}) },
  // One entry per row, so the SDK counts it as an answer, but no entry is a row's id: nothing proves which rows were written.
  'a 200 whose ids are not ids': { ran: true, answer: () => json(200, { Ids: [null, null] }) },
  // The empty GUID (Guid.Empty) has the shape of an id but names no row.
  'a 200 with the empty GUID for a row': { ran: true, answer: () => json(200, { Ids: ['5f1c2d3e-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000'] }) },
  // The status line said 200 and the connection then broke, in words (and a code) that read as a name that did not resolve: the status
  // proves the request arrived, so the words prove nothing of its dispatch.
  'a 200 cut off in words of a name that did not resolve': { ran: true, answer: () => ({ error: 'getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', code: 'EAI_AGAIN', incompleteResponse: true, statusCode: 200 }) },
  // The same, as the port reports it (legacy-request.js answerOf): no answer DURING the body of a 200, its cause a temporary DNS failure.
  'the port\'s no-answer during a 200\'s body, its cause a DNS failure': { ran: true, answer: () => stampAnswerEvidence({ error: 'getaddrinfo EAI_AGAIN', code: 'EAI_AGAIN', incompleteResponse: true, statusCode: 200 }, { kind: 'no-answer', cause: 'dns-temporary', phase: 'during-body', status: 200, diagnosed: true }) },
  // The port's evidence alone says the headers had arrived; the words carry neither the status nor the cut-off.
  'the port\'s no-answer after the headers, in DNS words alone': { ran: true, answer: () => stampAnswerEvidence({ error: 'getaddrinfo EAI_AGAIN', code: 'EAI_AGAIN' }, { kind: 'no-answer', cause: 'dns-temporary', phase: 'during-body', status: 200, diagnosed: true }) },
  // The status line said 200 and the body was then refused as too large (legacy-request.js GENERIC_WORDS 'too-large', during the body).
  'a 200 whose body was over the size limit': { ran: true, answer: () => ({ error: 'The response is larger than this client accepts', incompleteResponse: true, statusCode: 200 }) },
  // No answer before the headers, for a reason the transport could not name (GENERIC_WORDS 'other'): nothing says the request did not leave.
  'a failure the transport could not explain': { ran: true, answer: () => ({ error: 'The request failed' }) },
};

// A fake environment whose first `failFirst` bulk inserts end as `cut` says; every other request is the fake's own. `inserts` is every
// insert that reached the transport. `later`: a request after the first insert that fails, `{ pick(req), answer() }`, until the build's
// own retry loop has started to wait for its next run of the phases. `insertOf`: the entity set whose inserts are cut and counted.
function environment({ cut, failFirst = 1, until, later, insertOf } = {}) {
  const org = createLifecycleOrg();
  const inserts = [];
  const attempts = [];
  const request = async (req) => {
    if (later && inserts.length && !attempts.length && later.pick(req)) return later.answer();
    if (!isInsert(req, insertOf)) return org.request(req);
    inserts.push(req);
    const failing = cut && (until ? !until() : inserts.length <= failFirst);
    if (!failing) return org.request(req);
    if (cut.ran) await org.request(req);
    return cut.answer();
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('sample-once-'), { observer: { attempt: (ms) => attempts.push(ms) } });
  return { org, harness, inserts, attempts, notes: () => org.find('contoso_notes', () => true).length };
}

// A build's outcome: the error it stopped with (thrown, or the first a failed result lists), or null when it succeeded.
async function run(env, spec = keylessSpec()) {
  let outcome;
  try {
    outcome = await env.harness.build(spec, { verify: false });
  } catch (error) {
    return error;
  }
  if (outcome.result && outcome.result.ok === false) return (outcome.result.errors || [])[0] || new Error('the build failed');
  return null;
}
const codeOf = (error) => (error && (error.code || (error.cause && error.cause.code))) || null;
const messageOf = (error) => String((error && (error.message || error.detail)) || error);

test('an insert that may have run is sent once: the build stops with the unknown-outcome code, and its own retry never sends it again', async () => {
  for (const [what, cut] of Object.entries(ANSWERS)) {
    const env = environment({ cut });
    const stopped = await run(env);
    assert.ok(stopped, `${what}: the build stops`);
    assert.strictEqual(codeOf(stopped), 'SAMPLE_DATA_OUTCOME_UNKNOWN', `${what}: ${messageOf(stopped)}`);
    assert.strictEqual(env.inserts.length, 1, `${what}: one insert on the wire`);
    assert.strictEqual(env.notes(), 2, `${what}: one copy of the rows`);
    assert.match(messageOf(stopped), /2 sample row\(s\) for contoso_note/, `${what}: which rows`);
    assertStopWords(messageOf(stopped), what);
  }
});

// What every unknown-outcome stop must tell the maker, now that nothing in the workspace remembers the insert for the next build: which
// table, that its rows may already be there, and that the next build with sample data inserts the rows of EVERY keyless table again —
// so check first, or build without sample data. It names no file to delete: there is none.
function assertStopWords(words, what) {
  assert.match(words, /sample row\(s\) for contoso_note\b/, `${what}: which table: ${words}`);
  assert.match(words, /may already be in the contoso_note table/, `${what}: the rows may be there: ${words}`);
  assert.match(words, /'Alpha'/, `${what}: a name to look for`);
  assert.match(words, /inserts the sample rows again for every table whose rows have no key/, `${what}: what the next build does: ${words}`);
  assert.match(words, /without --sample-data/, `${what}: the other way: ${words}`);
  assert.doesNotMatch(words, /delete the file|workspace \(/, `${what}: no file to delete: ${words}`);
}

test('the stop names the keyless tables this build already inserted, whose rows the next build inserts again too', async () => {
  // Two keyless tables: notes are inserted and proved; the tags' insert then ends with a gateway 504 after it ran.
  const spec = keylessSpec();
  spec.entities.push({ schemaName: 'contoso_tag', displayName: 'Tag', pluralName: 'Tags', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_color', displayName: 'Color', type: 'Text', maxLength: 50 }] });
  spec.sampleData.contoso_tag = [{ contoso_name: 'Red' }, { contoso_color: 'no name' }];
  const env = environment({ cut: ANSWERS['a gateway 504 after it ran'], insertOf: 'contoso_tags' });
  const stopped = await run(env, spec);
  assert.strictEqual(codeOf(stopped), 'SAMPLE_DATA_OUTCOME_UNKNOWN', messageOf(stopped));
  assert.strictEqual(env.inserts.length, 1, 'one insert of the tags on the wire');
  const words = messageOf(stopped);
  assert.match(words, /sample row\(s\) for contoso_tag\b/, words);
  assert.match(words, /including contoso_note, whose insert this build already made/, `the notes already inserted are named: ${words}`);
});

test('a failure that proves the insert never left is still run again by the build\'s retry, once', async () => {
  // The name of the environment did not resolve: nothing was sent (unanswered-create.js unansweredCreateOf, a failure before the request could leave).
  const refusedBeforeSend = { ran: false, answer: () => ({ error: 'getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', code: 'EAI_AGAIN' }) };
  const env = environment({ cut: refusedBeforeSend, until: () => env.attempts.length > 0 });
  assert.strictEqual(await run(env), null, 'the build succeeds');
  assert.ok(env.attempts.length >= 1, 'after the build ran its phases again');
  assert.strictEqual(env.notes(), 2, 'one copy of the rows');
});

test('an insert that succeeded is not sent again when a later phase fails and the build runs every phase again', async () => {
  // The views phase's first read, answered with the SQL timeout the build's retry rides out, again and again until the HTTP client gives up
  // and the build's own loop runs the whole build again. Before, that run inserted the keyless rows a second time: a successful build, two
  // copies. The insert was proved to have run (every id came back), so this run of the build remembers it and the next run of the phases skips it.
  const viewsRead = { pick: (req) => req.method === 'GET' && /\/savedqueries$/.test(new URL(req.url).pathname), answer: () => json(500, { error: { code: '0x80044151', message: 'SQL timeout expired.' } }) };
  const env = environment({ later: viewsRead });
  const outcome = await env.harness.build(keylessSpec(), { verify: false });
  assert.strictEqual(outcome.result.ok, true, JSON.stringify(outcome.result.errors));
  assert.ok(env.attempts.length >= 1, 'the build ran its phases again');
  assert.strictEqual(env.inserts.length, 1, 'one insert on the wire');
  assert.strictEqual(env.notes(), 2, 'one copy of the rows');
  assert.ok(outcome.log.some((line) => /contoso_note/.test(line) && /already inserted by an earlier run of this build/.test(line)), `the skip is said: ${outcome.log.join('\n')}`);
});

test('a build whose sample rows are written in one answer sends exactly one insert', async () => {
  const env = environment();
  assert.strictEqual(await run(env), null);
  assert.strictEqual(env.inserts.length, 1);
  assert.strictEqual(env.notes(), 2);
});
