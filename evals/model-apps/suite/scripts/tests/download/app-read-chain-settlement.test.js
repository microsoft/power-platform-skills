'use strict'; // @test area=download layer=root kind=behaviour
// HOW A PAGE CHAIN SETTLES, on the composed path (the recorded command-line download replayed through the registered app.read, in
// Node and in the strict realm; helpers/app-read-replay.js).
//
// An ENGINE fact faults the invocation's session itself (engine/gates/session-fault.js), not only the session's answer: a link the
// read was handed and never followed (READ_CONTINUATION_UNFINISHED) leaves the session faulted, so a producer that goes on past the
// failed session still cannot publish.
//
// A SERVER anomaly is not an engine fact. A follow's claim is settled once its request was ANSWERED; what the answer says is the
// reader's to judge, as it is on the command line. Three anomalies of an unmodified read, each decided by what today's command line
// does with the same answers — same requests, same outcome, same warning, same files:
//   - page 2 of an app's main forms answering HTTP 200 with no `value`;
//   - page 2 linking to itself;
//   - page 1 linking to another origin (the SDK's own guard refuses it before anything is sent).
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { disposeSdkRealm } = require('../../../engine/tests/helpers/strict-sdk-realms.js');
const { recordDownload, hostAnswering, runInNode, runInStrictRealm, bytes } = require('../helpers/app-read-replay.js');
const OPERATIONS = require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();

test.after(disposeSdkRealm);

const MAIN_FORMS = /^\/?systemforms\?\$select=formid,name,formactivationstate/;
const isMainForms = (url) => /\/systemforms\?\$select=formid,name,formactivationstate/.test(url);
const isPageTwo = (url) => isMainForms(url) && url.includes('$skiptoken=');
const textOf = (body) => (Buffer.isBuffer(body) ? body.toString('utf8') : String(body));
const answered = (answer, body) => ({ ...answer, body: JSON.stringify(body) });

// The command line's download with the main forms read one row a page, its answers rewritten by `alter(sent, body)` (null: as served).
const recordAnomaly = (name, alter) => recordDownload({
  root: makeTempDir(`app-read-anomaly-${name}-`),
  guessedPage: false,
  seed: (org) => org.pageReads({ match: (where) => MAIN_FORMS.test(where), size: 1 }),
  rewrite: (sent, answer) => {
    if (!isMainForms(sent.url) || answer.statusCode !== 200) return answer;
    const body = alter(sent, JSON.parse(textOf(answer.body)));
    return body === null ? answer : answered(answer, body);
  },
});

const ANOMALIES = Object.freeze({
  'page 2 of the main forms answering HTTP 200 with no value': {
    alter: (sent, body) => (isPageTwo(sent.url) ? { '@odata.context': body['@odata.context'] || 'context' } : null),
    warning: /no readable result set/,
  },
  'page 2 of the main forms linking to itself': {
    alter: (sent, body) => (isPageTwo(sent.url) ? { ...body, '@odata.nextLink': sent.url } : null),
    warning: /repeated @odata\.nextLink/,
  },
  'page 1 of the main forms linking to another origin': {
    alter: (sent, body) => (!isPageTwo(sent.url) && typeof body['@odata.nextLink'] === 'string'
      ? { ...body, '@odata.nextLink': body['@odata.nextLink'].replace(/^https:\/\/[^/]+/, 'https://elsewhere.example.com') } : null),
    warning: /Refusing to follow a cross-origin link/,
  },
});

for (const [name, { alter, warning }] of Object.entries(ANOMALIES)) {
  test(`${name}: the registered read sends, warns and publishes what the command line did`, async () => {
    const { sent, files, emitted, stderr, app } = await recordAnomaly(name.replace(/\W+/g, '-'), alter);
    assert.ok(emitted && emitted.ok, `the command line published: ${stderr}`);
    assert.match(stderr, warning, 'the command line warned of the anomaly');
    const pages = Object.keys(files).filter((file) => file.startsWith('pages/')).sort();
    const inNode = (answering) => {
      const warnings = [];
      return runInNode(answering, app, { diagnostics: 'full', onWarning: (text) => warnings.push(String(text)) }).then((ran) => ({ ...ran, warnings }));
    };
    for (const [host, run] of [['node', inNode], ['strict realm', (answering) => runInStrictRealm(answering, app)]]) {
      const answering = hostAnswering(sent);
      const { answer, warnings } = await run(answering);
      assert.deepEqual(answering.offOrder, [], host);
      assert.equal(answering.sentCount(), sent.length, `${host}: every request the command line sent, and no other`);
      assert.equal(answer.ok, true, `${host}: ${JSON.stringify(answer)}`);
      assert.deepEqual(answer.result.publication, { state: 'published', baseline: 'written' }, host);
      if (warnings) assert.ok(warnings.some((text) => warning.test(text)), `${host}: the same warning: ${warnings.join('')}`);
      const staged = answering.host.stagingState();
      assert.ok(Buffer.from(files['app-spec.json']).equals(bytes(staged.spec)), `${host}: the same app-spec.json bytes`);
      assert.deepEqual(Object.keys(staged.tree).sort(), pages, host);
      for (const file of pages) assert.ok(Buffer.from(files[file]).equals(bytes(staged.tree[file])), `${host}: the same bytes in ${file}`);
    }
  });
}

// A producer that takes the session's answer as a success whatever it says: a stand-in for registered code that ignores a failed
// session. `context.ports.session.read` answers `ok` with what `use` returned.
async function ignoringFailedSessions(run) {
  const op = Object.values(OPERATIONS).find((candidate) => candidate.id === 'app.read');
  const original = op.run;
  op.run = async function ignoring(context) {
    const read = async (use, options) => {
      let made;
      const outcome = await context.ports.session.read(async (...args) => (made = await use(...args)), options);
      return { ...outcome, status: 'ok', error: null, value: made };
    };
    return original.call(this, { ...context, ports: Object.freeze({ ...context.ports, session: Object.freeze({ read }) }) });
  };
  try {
    return await run();
  } finally {
    op.run = original;
  }
}

test('a link a read was handed and never followed faults the session: a producer that ignores the failed session publishes nothing', async () => {
  const { sent, app } = await recordDownload({ root: makeTempDir('app-read-unfinished-'), guessedPage: false });
  // The first unpublished-layer query of the app answered with a link to a further page, which nothing of the read follows.
  const at = sent.findIndex((x) => x.status === 200 && x.url.includes('RetrieveUnpublishedMultiple') && !/"@odata\.nextLink"/.test(x.replyBody.toString('utf8')));
  assert.ok(at >= 0);
  const body = JSON.parse(sent[at].replyBody.toString('utf8'));
  const url = new URL(sent[at].url);
  body['@odata.nextLink'] = `${url.origin}${url.pathname}?$skiptoken=unread`;
  const replayed = sent.map((x, i) => (i === at ? { ...x, replyBody: Buffer.from(JSON.stringify(body), 'utf8') } : x));

  const control = hostAnswering(replayed);
  const { answer: plain } = await runInNode(control, app, { diagnostics: 'full' });
  assert.equal(plain.ok, false, JSON.stringify(plain));
  assert.match(plain.error.message, /never read; it is not complete/);

  const answering = hostAnswering(replayed);
  const { answer } = await ignoringFailedSessions(() => runInNode(answering, app, { diagnostics: 'full' }));
  assert.equal(answering.host.stagingState().spec, null, 'nothing published');
  assert.equal(answer.ok, false, JSON.stringify(answer));
  assert.equal(answer.error.outcome, 'nothing');
  assert.match(answer.error.message, /never read; it is not complete/);
});
