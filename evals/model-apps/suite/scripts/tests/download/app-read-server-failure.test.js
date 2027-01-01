'use strict'; // @test area=download layer=root kind=behaviour
// A SERVER failure on a later page is not an engine refusal. When the service answers a follow with an HTTP error, the registered
// app.read does exactly what today's command line does with the same answer: the same requests in the same order, the same outcome
// (it publishes where the command line tolerates the failure and writes its files, it fails where the command line fails), and the
// same files. Only a read the ENGINE refuses faults the session (engine/gates/session-fault.js); a status the service answered is the
// feature code's to judge, as it is on the command line.
//
// The oracle is the command line over the stateful fake (helpers/app-read-replay.js recordDownload), with the reads of one family
// answered one row a page and page 2 of each answered with the status (fake-lifecycle-org.js `pageReads` `fail`); the registered
// operation is then answered from that recording alone, in its global order, in Node and in the strict realm.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { disposeSdkRealm } = require('../../../engine/tests/helpers/strict-sdk-realms.js');
const { recordDownload, hostAnswering, runInNode, runInStrictRealm, bytes } = require('../helpers/app-read-replay.js');

test.after(disposeSdkRealm);

// The app-component inventory (the SDK's pager over appmodulecomponents) and the views (the SDK's pager over savedqueries).
const FAMILIES = Object.freeze({
  inventory: /^\/?appmodulecomponents\?/,
  savedqueries: /^\/?savedqueries\?\$select=savedqueryid,name/,
});

for (const [family, match] of Object.entries(FAMILIES)) {
  for (const status of [400, 418]) {
    test(`an HTTP ${status} on page 2 of the ${family}: the registered read sends, answers and stages what the command line did`, async () => {
      const recorded = await recordDownload({
        root: makeTempDir(`app-read-${family}-${status}-`),
        guessedPage: false,
        expectOk: false,
        seed: (org) => org.pageReads({ match: (where) => match.test(where), size: 1, fail: { page: 2, status } }),
      });
      const { sent, files, emitted, app } = recorded;
      assert.ok(sent.some((x) => x.status === status), `the command line was answered ${status} on a later page`);
      const cliOk = Boolean(emitted && emitted.ok);
      for (const [host, run] of [['node', runInNode], ['strict realm', runInStrictRealm]]) {
        const answering = hostAnswering(sent);
        const { answer } = await run(answering, app);
        assert.deepEqual(answering.offOrder, [], host);
        assert.equal(answering.sentCount(), sent.length, `${host}: every request the command line sent, and no other`);
        assert.equal(answer.ok, cliOk, `${host}: the command line ${cliOk ? 'published' : `failed (${recorded.stderr})`}; the engine answered ${JSON.stringify(answer)}`);
        const staged = answering.host.stagingState();
        if (cliOk) {
          assert.ok(Buffer.from(files['app-spec.json']).equals(bytes(staged.spec)), `${host}: the same app-spec.json bytes`);
          const pages = Object.keys(files).filter((name) => name.startsWith('pages/')).sort();
          assert.deepEqual(Object.keys(staged.tree).sort(), pages, host);
          for (const name of pages) assert.ok(Buffer.from(files[name]).equals(bytes(staged.tree[name])), `${host}: the same bytes in ${name}`);
        } else {
          assert.deepEqual(Object.keys(files), [], 'the command line wrote nothing');
          assert.equal(staged.spec, null, `${host}: nothing published`);
          assert.equal(answer.publication && answer.publication.state, 'none', host);
        }
      }
    });
  }
}

// The negative control: the same recording, its first page of views answering the link to page 2 with a second `$skiptoken` (a link
// the read policy refuses), and the exchange that link was answered with removed. The engine refuses the follow unsent; the SDK's pager
// fails, the inventory catches it and the read goes on to the end — and still the session is faulted, so the operation fails (the
// session with the refusal's code: its words in full diagnostics) and publishes nothing.
test('a follow the ENGINE refuses, caught by the feature code, fails the registered read and publishes nothing', async () => {
  const { sent, app } = await recordDownload({
    root: makeTempDir('app-read-refused-follow-'),
    guessedPage: false,
    seed: (org) => org.pageReads({ match: (where) => FAMILIES.savedqueries.test(where), size: 1, fail: { page: 2, status: 418 } }),
  });
  const at = sent.findIndex((x) => x.status === 200 && x.url.includes('/savedqueries?') && /"@odata\.nextLink"/.test(x.replyBody.toString('utf8')));
  assert.ok(at >= 0, 'a page of views answered a link');
  const body = JSON.parse(sent[at].replyBody.toString('utf8'));
  const link = body['@odata.nextLink'];
  const followed = sent.findIndex((x) => x.url === link);
  assert.ok(followed > at, 'the command line followed it');
  body['@odata.nextLink'] = `${link}&$skiptoken=again`;
  const replayed = sent.map((x, i) => (i === at ? { ...x, replyBody: Buffer.from(JSON.stringify(body), 'utf8') } : x)).filter((_, i) => i !== followed);
  // In Node with full diagnostics the answer carries the refusal's own words; the strict realm answers the safe projection.
  const inNode = (answering) => runInNode(answering, app, { diagnostics: 'full' });
  for (const [host, run] of [['node', inNode], ['strict realm', (answering) => runInStrictRealm(answering, app)]]) {
    const answering = hostAnswering(replayed);
    const { answer } = await run(answering);
    assert.deepEqual(answering.offOrder, [], host);
    assert.equal(answering.sentCount(), replayed.length, `${host}: the refused follow unsent, the rest of the read sent`);
    assert.equal(answer.ok, false, `${host}: ${JSON.stringify(answer)}`);
    assert.equal(answer.error.code, 'OPERATION_FAILED', host);
    assert.equal(answer.error.outcome, 'nothing', host);
    if (host === 'node') assert.match(answer.error.message, /only reads: a continuation link was refused|only reads: a GET request was refused|refused before it was sent/, host);
    // The safe answer (the strict realm's) names the refusal by its code too, from the closed list of session faults.
    assert.match(answer.error.details.faultCode, /^(READ_ONLY_SESSION_WRITE_REFUSED|READ_CONTINUATION_UNISSUED)$/, host);
    assert.equal(answering.host.stagingState().spec, null, `${host}: nothing published`);
  }
});