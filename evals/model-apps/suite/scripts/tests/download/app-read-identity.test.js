'use strict'; // @test area=download layer=root kind=behaviour
// The app the registered app.read publishes is ONE app. The id the request resolves to is the authority; the unique name first read
// for that id (the published lookup, or the saved layer for a draft whose published lookup has no row) is bound with it, and any later
// reply naming another unique name for the same id refuses the read (APP_IDENTITY_CHANGED) before anything of that other name is
// read or staged — so the page manifest, the spec and the baseline all name the bound app. A published lookup with NO row is not a
// conflicting answer: a draft's published projection is empty, and the read goes on to the saved name (the draft contract,
// app-membership-download.test.js).
//
// Proven on the composed path: a recorded command-line download replayed through the real session root, gate view, checked
// transport and sending client (helpers/app-read-replay.js), in Node and in the strict realm, with one reply of it altered.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { disposeSdkRealm } = require('../../../engine/tests/helpers/strict-sdk-realms.js');
const { recordDownload, hostAnswering, runInNode, runInStrictRealm, bytes } = require('../helpers/app-read-replay.js');

test.after(disposeSdkRealm);

let recording = null;
const recorded = async () => (recording ||= await recordDownload({ root: makeTempDir('app-read-identity-'), guessedPage: false }));

// The published lookup by id: GET appmodules?$select=uniquename&$filter=appmoduleid eq <id>&$top=1, answered { value: [{ uniquename }] }.
const isPublishedLookup = (x) => x.method === 'GET' && /\/appmodules\?\$select=uniquename&\$filter=appmoduleid/.test(x.url);
// The saved layer of the app: GET appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,uniquename,...
const isSavedApp = (x) => x.method === 'GET' && /\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)/.test(x.url);

function altered(sent, pick, edit) {
  const at = sent.findIndex(pick);
  assert.ok(at >= 0, 'the recording has the reply to alter');
  const body = JSON.parse(sent[at].replyBody.toString('utf8'));
  edit(body);
  return { at, replayed: sent.map((x, i) => (i === at ? { ...x, replyBody: Buffer.from(JSON.stringify(body), 'utf8') } : x)) };
}

const HOSTS = [
  ['node', (answering, app) => runInNode(answering, app, { diagnostics: 'full' })],
  ['strict realm', (answering, app) => runInStrictRealm(answering, app)],
];

async function refusedAt(replayed, at, app, { readsBefore = at + 1 } = {}) {
  for (const [host, run] of HOSTS) {
    const answering = hostAnswering(replayed);
    const { answer } = await run(answering, app);
    assert.deepEqual(answering.offOrder, [], host);
    const count = answering.sentCount();
    assert.ok(count >= at + 1 && count <= readsBefore, `${host}: ${count} sent; nothing of the app read after the reply that named another (at most ${readsBefore})`);
    assert.equal(answer.ok, false, `${host}: ${JSON.stringify(answer)}`);
    assert.equal(answer.error.code, 'OPERATION_FAILED', host);
    assert.equal(answer.error.outcome, 'nothing', host);
    if (host === 'node') assert.match(answer.error.message, /APP_IDENTITY_CHANGED: app '.+' was read as 'contoso_kitchensink' and then answered as 'contoso_other'/, host);
    const staged = answering.host.stagingState();
    assert.equal(staged.spec, null, `${host}: no spec published`);
    assert.equal(staged.baseline, null, `${host}: no baseline published`);
  }
}

test('the published lookup naming another unique name for the bound id refuses the read: APP_IDENTITY_CHANGED, nothing staged', async () => {
  const { sent, app } = await recorded();
  const { at, replayed } = altered(sent, isPublishedLookup, (body) => { body.value[0].uniquename = 'contoso_other'; });
  await refusedAt(replayed, at, app);
});

test('the saved layer naming another unique name for the bound id refuses before its inventory, manifest or any page is read', async () => {
  const { sent, app } = await recorded();
  const { at, replayed } = altered(sent, isSavedApp, (body) => { body.value[0].uniquename = 'contoso_other'; });
  // The saved layer is one read of the SDK's app artifact (its sitemap with it); the name is checked when that artifact is answered,
  // before the first read of the app's component inventory, and long before its page manifest.
  const inventory = sent.findIndex((x, i) => i > at && /\/appmodulecomponents\?\$select=objectid(?:,|%2C)componenttype/.test(x.url));
  const manifest = sent.findIndex((x) => /_pagemanifest/.test(x.url));
  assert.ok(inventory > at && manifest > inventory, 'the command line read the inventory and then the manifest after it');
  await refusedAt(replayed, at, app, { readsBefore: inventory });
});

test('a published lookup with no row (a draft) binds nothing and refuses nothing: the saved name is bound and the read publishes', async () => {
  const { sent, app, files } = await recorded();
  const { replayed } = altered(sent, isPublishedLookup, (body) => { body.value = []; });
  for (const [host, run] of HOSTS) {
    const answering = hostAnswering(replayed);
    const { answer } = await run(answering, app);
    assert.deepEqual(answering.offOrder, [], host);
    assert.equal(answering.sentCount(), replayed.length, `${host}: every request the command line sent`);
    assert.equal(answer.ok, true, `${host}: ${JSON.stringify(answer)}`);
    assert.ok(Buffer.from(files['app-spec.json']).equals(bytes(answering.host.stagingState().spec)), `${host}: the same app-spec.json bytes`);
  }
});
