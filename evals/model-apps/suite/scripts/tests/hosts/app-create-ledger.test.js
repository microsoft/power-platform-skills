'use strict'; // @test area=hosts layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The first run's ledger of an unnamed `apps.js create` (scripts/host/app-create-ledger.js), driven directly: what it noted before the app's
// POST is the manifest the record opens with, and a noted fact of a shape its producer never makes is refused before the record is made and
// before anything is sent. No process, no file and no network: the transport and the journal are stand-ins that record what they were asked.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const PLUGIN = process.env.APP_RERUN_PLUGIN_ROOT || path.join(SORTED_TESTS_DIR, '..', '..', '..', '..', '..', 'plugins', 'model-apps');
const { createLedger, requestConflict } = require(path.join(PLUGIN, 'scripts', 'host', 'app-create-ledger.js'));
const { finish } = require(path.join(PLUGIN, 'scripts', 'host', 'app-create-record.js'));
const { appDefinition, uniqueNameOf } = require(path.join(PLUGIN, 'engine', 'features', 'app', 'app-create.js'));

const SERVICE = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const APP = '9737a4fb-d1a4-4433-9508-95cee1fca096';
const PAGE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const SITEMAP = '2b4c6d8e-0f1a-4b3c-9d5e-7f8a9b0c1d2e';
const SOLUTION = '5c8f3e4a-7d6f-4a0b-9c9d-3e4f5a6b7c8d';
const NAME = 'Account Metrics';
const INPUT = { env: 'https://contoso.crm.dynamics.com', name: NAME, solution: 'ContosoCore', pageIds: [PAGE], publish: true };

// The reads the first run makes before its app POST, as the ledger notes them (the host's client answers each with { status, body }).
const READS = [
  [`${SERVICE}/solutions?$select=solutionid,uniquename,friendlyname,ismanaged&$filter=uniquename%20eq%20'ContosoCore'&$top=1`, { value: [{ solutionid: SOLUTION, uniquename: 'ContosoCore', friendlyname: 'Contoso Core', ismanaged: false }] }],
  [`${SERVICE}/EntityDefinitions(LogicalName='uxagentproject')?$select=ObjectTypeCode`, { ObjectTypeCode: 10372 }],
  [`${SERVICE}/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=uxagentprojectid,name,componentstate&$filter=x`, { value: [{ uxagentprojectid: PAGE, name: 'Overview', componentstate: 0 }] }],
  [`${SERVICE}/organizations?$select=languagecode&$top=1`, { value: [{ languagecode: 1033 }] }],
];

/**
 * One first run up to its app POST, with the suffix drawn as `hex` and the pinned views' warnings read as `warnings`; its app sent to `service`;
 * its record answered `made` (host/app-create-journal.js createJournal). `pins` replaces fields of the pinned views' answer, and `reads` the reads.
 */
async function firstRun(hex, warnings, service = SERVICE, made = { unrecorded: 'not in this test' }, { pins = {}, reads = READS } = {}) {
  const opened = [];
  const sent = [];
  const transport = {
    get: async (url) => ({ status: 200, body: reads.find(([u]) => u === url)[1] }),
    post: async (url, body) => { sent.push({ url, body }); return { status: 204, headers: {}, body: '' }; },
  };
  // By default the journal could not be set up: the create goes on unrecorded, so a manifest the ledger accepted is seen sent.
  const createJournal = async (file, line) => { opened.push(line); return made; };
  const ledger = createLedger({ input: INPUT, file: 'unused', createJournal, origin: INPUT.env });
  const client = ledger.wrap(transport);
  for (const [url, , unread] of reads) if (!unread) await client.get(url);
  ledger.note('hex', hex);
  ledger.note('newId', SITEMAP);
  ledger.note('pins', { viewIds: [], dataSources: [], warnings, ...pins });
  // The body the SDK would build from the same draw, so a shape the ledger let through would be sent (a draw it cannot even name an app by
  // gets a placeholder name: that one is refused either way).
  let uniqueName = 'placeholder';
  try { uniqueName = uniqueNameOf(NAME, hex); } catch { /* see above */ }
  const icon = appDefinition({ name: NAME, uniqueName, pages: [{ id: PAGE, title: 'Overview' }], sitemapId: SITEMAP }).iconWebResourceId;
  const body = { name: NAME, uniquename: uniqueName, clienttype: 4, formfactor: 1, navigationtype: 0, webresourceid: icon, appmoduleid: APP };
  let error = null;
  try { await client.post(`${service}/appmodules`, body); } catch (e) { error = e; }
  return { opened, sent, error, why: ledger.state().why, ledger };
}

// The SDK names the address of the app's POST; the ledger admits it only under the invocation environment's Web API root, before the record
// is made, so a POST anywhere else leaves no record, sends no app and makes no later write. The reads before it are the run's own.
test('the app is sent, and its record made, only under the environment the command named', async (t) => {
  for (const [what, service] of [
    ['another host', 'https://fabrikam.crm.dynamics.com/api/data/v9.0'], ['the host in another case', 'https://CONTOSO.crm.dynamics.com/api/data/v9.0'],
    ['a port', 'https://contoso.crm.dynamics.com:444/api/data/v9.0'], ['another path', 'https://contoso.crm.dynamics.com/api/data/v9.0/x'],
    ['plain http', 'http://contoso.crm.dynamics.com/api/data/v9.0'], ['credentials', 'https://u@contoso.crm.dynamics.com/api/data/v9.0'],
    ['a look-alike host', 'https://contoso.crm.dynamics.com.fabrikam.com/api/data/v9.0'],
  ]) {
    await t.test(`${what}: nothing is recorded or sent`, async () => {
      const r = await firstRun('1a2b3c4d', [], service);
      assert.ok(r.error, `${what}: the app POST is refused`);
      assert.match(r.why, /not in the environment https:\/\/contoso\.crm\.dynamics\.com/, `${what}: ${r.why}`);
      assert.deepEqual(r.opened, [], `${what}: no record is made`);
      assert.deepEqual(r.sent, [], `${what}: nothing is sent`);
    });
  }
  await t.test('another API version under the same environment is still that environment', async () => {
    const r = await firstRun('1a2b3c4d', [], 'https://contoso.crm.dynamics.com/api/data/v9.2');
    assert.equal(r.error, null, `${r.error && r.error.message}`);
    assert.equal(r.opened.length, 1);
  });
});

// What the SDK says of an app POST that failed with no answer - the ledger's refusal reaches it as that, and so does a lost answer - with a
// read-back that could not be made.
const SDK_LINE = Object.freeze({
  ok: false, code: 'PUSH_OUTCOME_UNKNOWN', error: `push app ${APP}: a write was sent and its answer was lost or ambiguous, so whether it was applied is not known.`,
  written: null, stage: 'create', uniqueName: 'account_metrics_1a2b3c4d', sitemapId: SITEMAP, lookFor: { appId: APP }, readBackError: 'HTTP 503',
  addedToSolution: false, inSolution: [],
});
// Off (the refused-unsent branch of host/app-create-record.js finish): the SDK's line, which says a write was sent, is printed.
test('a create refused before its app was sent says so, and claims no send; one that sent its app keeps what the SDK says', async (t) => {
  const unsent = (why) => ({
    ok: false, code: 'APP_CREATE_REFUSED', error: `The create stopped before its app was sent: ${why}. Nothing was written.`, written: false, stage: 'create',
    uniqueName: 'account_metrics_1a2b3c4d', sitemapId: SITEMAP, addedToSolution: false, inSolution: [], left: { app: false, sitemap: false },
  });
  await t.test('an app that would go to another environment', async () => {
    const r = await firstRun('1a2b3c4d', [], 'https://fabrikam.crm.dynamics.com/api/data/v9.0');
    assert.deepEqual(r.sent, [], 'no write');
    assert.deepEqual(finish(r.ledger, 'unused', SDK_LINE), unsent(r.why));
  });
  for (const stop of ['another run of this create holds its record', 'its record could not be written (EIO), and the record could not be removed (EPERM)']) {
    await t.test(stop, async () => {
      const r = await firstRun('1a2b3c4d', [], SERVICE, { stop });
      assert.deepEqual(r.sent, [], 'no write');
      assert.deepEqual(finish(r.ledger, 'unused', SDK_LINE), unsent(stop));
    });
  }
  await t.test('an app sent by a create that keeps no record: the warning stands', async () => {
    const r = await firstRun('1a2b3c4d', []);
    assert.equal(r.sent.length, 1, 'the app was sent');
    assert.equal(finish(r.ledger, 'unused', SDK_LINE), SDK_LINE);
  });
});

test('the suffix and the pinned views\' warnings are taken only in the shapes their producers make', async (t) => {
  await t.test('eight lower-case hex digits and a list of warnings: the record opens and the app is sent', async () => {
    for (const warnings of [[], ['The view for account is not pinned.']]) {
      const r = await firstRun('1a2b3c4d', warnings);
      assert.equal(r.error, null, `${r.error && r.error.message}`);
      assert.equal(r.opened.length, 1, 'the record is opened once');
      assert.equal(r.opened[0].manifest.app.uniqueName, uniqueNameOf(NAME, '1a2b3c4d'));
      assert.deepEqual(r.opened[0].manifest.report.pinWarnings, warnings);
      assert.deepEqual(r.sent.map((s) => s.url), [`${SERVICE}/appmodules`]);
    }
  });
  const suffixes = [
    ['a number', 12345678], ['upper case', '1A2B3C4D'], ['seven digits', '1a2b3c4'], ['nine digits', '1a2b3c4d5'], ['not hex', 'gggggggg'],
    ['a list', ['1a2b3c4d']], ['null', null], ['a trailing line break', '1a2b3c4d\n'], ['a boxed string', Object('1a2b3c4d')],
  ];
  const warningLists = [
    ['text', 'The view for account is not pinned.'], ['an object', { 0: 'w', length: 1 }], ['null', null], ['missing', undefined], ['a number', 0],
  ];
  for (const [what, hex] of suffixes) {
    await t.test(`a suffix that is ${what}: nothing is recorded or sent`, async () => {
      const r = await firstRun(hex, []);
      assert.ok(r.error, `${what}: the app POST is refused`);
      assert.match(r.why, /suffix drawn is not eight hex digits/, `${what}: ${r.why}`);
      assert.deepEqual(r.opened, [], `${what}: no record is made`);
      assert.deepEqual(r.sent, [], `${what}: nothing is sent`);
    });
  }
  for (const [what, warnings] of warningLists) {
    await t.test(`warnings that are ${what}: nothing is recorded or sent`, async () => {
      const r = await firstRun('1a2b3c4d', warnings);
      assert.ok(r.error, `${what}: the app POST is refused`);
      assert.match(r.why, /warnings were not read as a list/, `${what}: ${r.why}`);
      assert.deepEqual(r.opened, [], `${what}: no record is made`);
      assert.deepEqual(r.sent, [], `${what}: nothing is sent`);
    });
  }
});

// The producer (host/app-create-node.js readViewPins) always answers lists. Off (the check of each list in manifestOf): the app is sent, without
// the views its pages need, and the record says none was asked for.
test('the pinned views and the tables the pages read are taken only as lists', async (t) => {
  await t.test('empty lists, given as such: the app is sent', async () => {
    const r = await firstRun('1a2b3c4d', [], SERVICE, undefined, { pins: { viewIds: [], dataSources: [] } });
    assert.equal(r.error, null, `${r.error && r.error.message}`);
    assert.equal(r.sent.length, 1);
  });
  for (const [field, words] of [['viewIds', /the pinned views were not read as a list/], ['dataSources', /the tables the pages read were not read as a list/]]) {
    for (const [what, value] of [['missing', undefined], ['null', null], ['text', 'account'], ['an object', { length: 0 }]]) {
      await t.test(`${field} ${what}: nothing is recorded or sent`, async () => {
        const r = await firstRun('1a2b3c4d', [], SERVICE, undefined, { pins: { [field]: value } });
        assert.ok(r.error, 'the app POST is refused');
        assert.match(r.why, words);
        assert.deepEqual([r.opened, r.sent], [[], []]);
      });
    }
  }
});

// The service may answer the pages in parts. The reader follows each part's link (engine/managed/app-components.js collectionRows), so the
// ledger takes every part it reads. Off (the link not followed in noteRead): the rows are dropped, and a healthy create is refused.
test('pages answered in parts are read to their end, and the app is sent; a part never read refuses it', async (t) => {
  const LINK = `${SERVICE}/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$skiptoken=%3Ccookie%20pagenumber=%222%22%20/%3E`;
  const pagesAt = READS.findIndex(([url]) => url.includes('/uxagentprojects/'));
  const parts = (first, second, unread) => READS.flatMap((r, i) => (i !== pagesAt ? [r] : [[r[0], { value: first, '@odata.nextLink': LINK }], [LINK, { value: second }, unread]]));
  const row = READS[pagesAt][1].value[0];
  for (const [what, first, second] of [['the page in the first part', [row], []], ['the page in the second part', [], [row]]]) {
    await t.test(what, async () => {
      const r = await firstRun('1a2b3c4d', [], SERVICE, undefined, { reads: parts(first, second) });
      assert.equal(r.error, null, `${r.error && r.error.message}`);
      assert.deepEqual(r.opened[0].manifest.report.titles, ['Overview']);
      assert.equal(r.sent.length, 1);
    });
  }
  await t.test('a second part that is not read', async () => {
    const r = await firstRun('1a2b3c4d', [], SERVICE, undefined, { reads: parts([row], [], true) });
    assert.match(r.why, /the pages were not read to their end/);
    assert.deepEqual([r.opened, r.sent], [[], []]);
  });
});

// A rerun compares the record's manifest with the command it was given (the host's recovery calls this before any read or send). The command
// line spells the same request in more than one way; each spelling the record's key already folds together is the same request here too.
test('a recorded manifest is the request of the command that spells it again, and of no other', async (t) => {
  const { opened } = await firstRun('1a2b3c4d', []);
  const m = opened[0].manifest;
  const same = [
    ['the command as given', INPUT],
    ['the description omitted or empty', { ...INPUT, description: '' }],
    ['a page id in upper case', { ...INPUT, pageIds: [PAGE.toUpperCase()] }],
    ['the solution in another case', { ...INPUT, solution: 'contosocore' }],
  ];
  for (const [what, input] of same) {
    await t.test(`${what}: no conflict`, () => assert.equal(requestConflict(m, input), null));
  }
  await t.test('a unique name an earlier release cut at 100 characters: no conflict, so that run can still be settled', () => {
    const name = `Account ${'x'.repeat(60)}`;
    const named = (uniqueName) => ({ ...m, app: { ...m.app, name, uniqueName }, sitemap: { ...m.sitemap, name, uniqueName } });
    assert.equal(requestConflict(named(`account_${'x'.repeat(60)}_1a2b3c4d`), { ...INPUT, name }), null);
    assert.match(requestConflict(named(`account_${'x'.repeat(50)}_1a2b3c4d`), { ...INPUT, name }).why, /\(\/manifest\/app\/uniqueName\)/);
  });
  const other = [
    ['another name', { ...INPUT, name: 'Account Totals' }, '/manifest/app/name'],
    ['a description', { ...INPUT, description: 'Totals' }, '/manifest/app/description'],
    ['no publish', { ...INPUT, publish: false }, '/manifest/publish'],
    ['another page', { ...INPUT, pageIds: [SITEMAP] }, '/manifest/pages'],
    ['a second page', { ...INPUT, pageIds: [PAGE, PAGE] }, '/manifest/pages'],
    ['another solution', { ...INPUT, solution: 'ContosoExtras' }, '/manifest/solution/uniqueName'],
  ];
  for (const [what, input, where] of other) {
    await t.test(`${what}: the conflict names ${where}`, () => {
      const conflict = requestConflict(m, input);
      assert.ok(conflict, `${what}: a conflict`);
      assert.ok(conflict.why.includes(`(${where})`), `${what}: ${conflict.why}`);
    });
  }
  await t.test('a manifest the comparison cannot evaluate is a conflict, not a match', () => {
    const conflict = requestConflict({ ...m, report: { ...m.report, titles: null } }, INPUT);
    assert.ok(conflict && conflict.why.includes('(/manifest/app/uniqueName)') === false && /\(\/manifest\//.test(conflict.why), `${conflict && conflict.why}`);
  });
});
