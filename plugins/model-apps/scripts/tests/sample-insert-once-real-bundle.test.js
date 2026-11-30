'use strict'; // @test area=build layer=root kind=behaviour
// Sample rows that have no key are inserted at most once — over the REAL vendored SDK, the plugin's own HTTP client, the build's own
// whole-run retry loop (buildModelApp) and the stateful fake Dataverse of helpers/fake-lifecycle-org.js, through the harness the
// lifecycle tests share (helpers/lifecycle-harness.js).
//
// Rows with no single-column alternate key and no unique primary name cannot be matched by a re-run, and the bulk insert that writes
// them (CreateMultiple) carries no per-row identity the service could use to drop a second copy. So the only thing that keeps a second
// copy out is never sending the insert again unless it is PROVED that the first did not run. Before this, an insert the service ran and
// then answered with a SQL timeout (`0x80044151`, a code the build's retry rides out) was sent again by the build's own retry — one
// successful build, two inserts, two copies — and a stop with SAMPLE_DATA_OUTCOME_UNKNOWN was forgotten by the next build in the same
// workspace, which inserted the rows again. Held here:
//   1. every answer that does not prove the insert did not run — a SQL timeout, a 500, a gateway's 504, a reset after the send, and a
//      200 without the ids of the rows — stops the build with the unknown-outcome code and words, after ONE insert on the wire;
//   2. that stop leaves a mark in the workspace, and a later build there inserts nothing until the maker has checked and removed it;
//   3. a failure that proves the insert never left still lets the build's retry run it, once, as before;
//   4. an insert that SUCCEEDED is not sent again when a later phase fails and the build's retry runs every phase again.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('./helpers/lifecycle-harness.js');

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
const isInsert = (req) => req.method === 'POST' && /\/contoso_notes\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/.test(new URL(req.url).pathname);
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// How the first insert ends. `ran`: the fake applies it before answering, so the rows are in the environment whatever the answer says.
const ANSWERS = {
  'a SQL timeout (500 0x80044151) after it ran': { ran: true, answer: () => json(500, { error: { code: '0x80044151', message: 'SQL timeout expired.' } }) },
  'a plain 500 after it ran': { ran: true, answer: () => json(500, { error: { code: '0x80040216', message: 'An unexpected error occurred.' } }) },
  'a gateway 504 after it ran': { ran: true, answer: () => json(504, { error: { code: '0x80040216', message: 'Gateway Timeout' } }) },
  // The shape the plugin's transport reports a connection that broke after the request was written (lib/dataverse-auth.js makeRequest).
  'a reset after it ran': { ran: true, answer: () => ({ error: 'socket hang up', code: 'ECONNRESET' }) },
  // The service wrote the rows and its answer lost their ids: the SDK raises INVALID_ARGUMENT ("returned 0 id(s) for 2 row(s)").
  'a 200 without the ids': { ran: true, answer: () => json(200, {}) },
};

// A fake environment whose first `failFirst` bulk inserts end as `cut` says; every other request is the fake's own. `inserts` is every
// insert that reached the transport. `later`: a request after the first insert that fails, `{ pick(req), answer() }`, until the build's
// own retry loop has started to wait for its next run of the phases.
function environment({ cut, failFirst = 1, until, later } = {}) {
  const org = createLifecycleOrg();
  const inserts = [];
  const attempts = [];
  const request = async (req) => {
    if (later && inserts.length && !attempts.length && later.pick(req)) return later.answer();
    if (!isInsert(req)) return org.request(req);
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
const marks = (env) => fs.readdirSync(env.harness.workspaceDir).filter((f) => /^sample-insert-unresolved\..+\.json$/.test(f));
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
    assert.match(messageOf(stopped), /may have been written/, `${what}: what may have happened`);
    assert.match(messageOf(stopped), /'Alpha'/, `${what}: a name to look for`);
    assert.strictEqual(marks(env).length, 1, `${what}: the workspace remembers the insert`);
  }
});

test('a later build in the same workspace does not insert the rows again until the maker has checked them and removed the mark', async () => {
  const env = environment({ cut: ANSWERS['a gateway 504 after it ran'] });
  assert.strictEqual(codeOf(await run(env)), 'SAMPLE_DATA_OUTCOME_UNKNOWN');
  const [mark] = marks(env);
  assert.ok(mark, 'the first build left a mark');

  // A fresh build — a new SDK, a new HTTP client, the same workspace and environment, every request answered as it should be.
  const again = await run(env);
  assert.ok(again, 'the second build stops');
  assert.strictEqual(codeOf(again), 'SAMPLE_DATA_OUTCOME_UNKNOWN', messageOf(again));
  assert.strictEqual(env.inserts.length, 1, 'and sends no insert');
  assert.strictEqual(env.notes(), 2, 'one copy of the rows');
  const words = messageOf(again);
  assert.match(words, /contoso_note/, 'it names the table to check');
  assert.ok(words.includes(mark), `it names the file to remove: ${words}`);
  assert.match(words, /delete/i, 'and says to remove it');
  assert.deepStrictEqual(marks(env), [mark], 'the mark stays until the maker removes it');

  // The maker checked the table, deleted the rows that were written, and removed the mark, as the words say.
  for (const row of env.org.find('contoso_notes', () => true)) await env.org.request({ method: 'DELETE', url: `${env.org.origin}/api/data/v9.0/contoso_notes(${row.contoso_noteid})`, headers: {} });
  fs.rmSync(path.join(env.harness.workspaceDir, mark));
  assert.strictEqual(await run(env), null, 'the next build succeeds');
  assert.strictEqual(env.inserts.length, 2, 'with one insert');
  assert.strictEqual(env.notes(), 2);
  assert.deepStrictEqual(marks(env), [], 'and the proven insert leaves no mark');
});

test('a failure that proves the insert never left is still run again by the build\'s retry, once, and leaves no mark', async () => {
  // The name of the environment did not resolve: nothing was sent (retry-policy.js unansweredCreateOf, a failure before the request could leave).
  const refusedBeforeSend = { ran: false, answer: () => ({ error: 'getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', code: 'EAI_AGAIN' }) };
  const env = environment({ cut: refusedBeforeSend, until: () => env.attempts.length > 0 });
  assert.strictEqual(await run(env), null, 'the build succeeds');
  assert.ok(env.attempts.length >= 1, 'after the build ran its phases again');
  assert.strictEqual(env.notes(), 2, 'one copy of the rows');
  assert.deepStrictEqual(marks(env), [], 'no mark is left');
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
  assert.deepStrictEqual(marks(env), [], 'and no mark is left');
});

test('a build whose sample rows are written in one answer sends exactly one insert and leaves no mark', async () => {
  const env = environment();
  assert.strictEqual(await run(env), null);
  assert.strictEqual(env.inserts.length, 1);
  assert.strictEqual(env.notes(), 2);
  assert.deepStrictEqual(marks(env), []);
});
