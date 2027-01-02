'use strict'; // @test area=build layer=root kind=behaviour
// A generative page's publish the customization lock refused (#848), through the whole build — the REAL vendored SDK, the plugin's own HTTP
// client and the stateful fake Dataverse the lifecycle tests share (helpers/fake-lifecycle-org.js, helpers/lifecycle-harness.js).
//
// The lock is held by another customization — a solution import, another publish — and Dataverse refuses the page's PublishXml with
//
//   HTTP 429  Retry-After: 40
//   { "error": { "code": "0x80071151", "message": "Cannot start the requested operation [Publish] because there is another [Import] running at this moment." } }
//
// A publish the lock refused is never sent again in the build that sent it, whatever its Retry-After: the lock is not service protection, and a
// wait would give the other customization time to replace the compiled page the next publish would put live unseen. The build stops owed with the
// page saved, says the lock refused its publish, and gives the advice every governed publish the lock refuses gives. The lock's status and code
// are the ones observed on a real publish; what was not observed is VARIED - the envelope's casing (`error` or `Error`), the Retry-After (none,
// 0, positive seconds, an HTTP date, malformed), other headers and other body fields - and the outcome must not depend on it. The cases pin
// that over the wire, by a timestamped ledger of every request and the build's waits:
//   * nothing changed: one page publish, no wait, no read-back or rewrite of the page, and nothing published;
//   * another workspace changes the saved page while the lock refuses the publish (inside the refused answer, before the build reads it):
//     still one page publish, no wait, no rewrite, and the environment publishes neither copy.
// Only this test's own page's publish is refused, in front of the fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');

const PAGE_TSX = 'src/pages/page.tsx';
const LOCK = { code: '0x80071151', message: 'Cannot start the requested operation [Publish] because there is another [Import] running at this moment.' };
// The advice, written out here rather than imported, so a change to it is a change this test sees.
const LOCK_ADVICE = 'The customization lock was held. Check the saved changes once the other customization has ended, then publish them.';
const JSON_TYPE = { 'content-type': 'application/json' };
// Each VARIED form of the lock's answer: its headers and its body.
const LOCK_ANSWERS = {
  'Retry-After 40': () => ({ headers: { 'Retry-After': '40', ...JSON_TYPE }, body: { error: LOCK } }),
  'a capitalised envelope and Retry-After 40': () => ({ headers: { 'Retry-After': '40', ...JSON_TYPE }, body: { Error: LOCK } }),
  'no Retry-After': () => ({ headers: { ...JSON_TYPE }, body: { error: LOCK } }),
  'Retry-After 0': () => ({ headers: { 'Retry-After': '0', ...JSON_TYPE }, body: { error: LOCK } }),
  'Retry-After as an HTTP date': () => ({ headers: { 'Retry-After': new Date(Date.now() + 30000).toUTCString(), ...JSON_TYPE }, body: { error: LOCK } }),
  'a malformed Retry-After': () => ({ headers: { 'Retry-After': 'soon', ...JSON_TYPE }, body: { error: LOCK } }),
  'no headers, a capitalised envelope and extra body fields': () => ({ headers: {}, body: { Error: { ...LOCK, innererror: { message: 'held' } }, '@odata.context': 'x' } }),
};
const THEIRS = "import * as React from 'react';\nexport default function KitchenPage() { return <div>Imported over the build</div>; }\n";

function lockSpec() {
  return {
    schemaVersion: 2,
    solution: { uniqueName: 'ContosoLockWait', displayName: 'Contoso Lock Wait', publisherPrefix: 'contoso' },
    app: { name: 'Lock Wait', uniqueName: 'contoso_lockwait' },
    entities: [{ schemaName: 'contoso_item', displayName: 'Item', pluralName: 'Items', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
    pages: [{ key: 'overview', name: 'Overview', purpose: 'A page over items.', dataSources: ['contoso_item'], source: { kind: 'tsx', codeFile: 'KitchenPage.tsx' } }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }, { page: 'overview', title: 'Overview' }] }] }] },
  };
}

// A page's publish names it in the ParameterXml, e.g.
//   <importexportxml><uxagentprojects><uxagentproject>{2b857bb3-fc46-4be3-987a-0d002c6ea843}</uxagentproject></uxagentprojects></importexportxml>
// (braces and case vary with the sender), so the id is the first GUID inside a <uxagentproject> element.
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const pageIdOf = (xml) => { const m = /<uxagentproject>([\s\S]*?)<\/uxagentproject>/i.exec(String(xml || '')); const id = m && GUID.exec(m[1]); return id ? id[0].toLowerCase() : null; };
const isPagePublish = (r) => r.method === 'POST' && /\/PublishXml$/.test(r.url) && !!pageIdOf(r.body && r.body.ParameterXml);
// A write of the page's own rows: a request to `uxagentprojects(…)`/`uxagentprojectfiles(…)`, or a `$batch` whose parts change one, e.g.
//   PATCH https://contoso.crm.dynamics.com/api/data/v9.2/uxagentprojectfiles(5f0c…)/content HTTP/1.1
const isPageWrite = (r) => r.method !== 'GET' && !/\/PublishXml$/.test(r.url)
  && (/uxagentproject/i.test(r.url) && !/\$batch$/.test(r.url) || (/\$batch$/.test(r.url) && /\b(?:PATCH|PUT|POST|DELETE)\s+[^\r\n]*uxagentproject/i.test(String(r.body))));
// A read of the page by its id: a GET that names it (the project row, or its file rows filtered by it).
const isPageRead = (r, id) => r.method === 'GET' && /uxagentproject/i.test(r.url) && decodeURIComponent(r.url).toLowerCase().includes(id);

// One build of lockSpec in which the page's first publish is refused by the lock; `whileRefused(org, pageId)` runs inside that refusal,
// after the draft the build saved is recorded and before the 429 reaches the build.
async function lockedBuild(whileRefused, lockAnswer = LOCK_ANSWERS['Retry-After 40']) {
  const org = createLifecycleOrg();
  const send = org.request;
  const ledger = [];
  let refused = 0;
  let intended = null;
  org.request = async (request) => {
    let body;
    try { body = JSON.parse(request.body); } catch { body = request.body; }
    const entry = { at: ledger.length, method: request.method, url: request.url, body };
    if (isPagePublish(entry) && refused === 0) {
      refused += 1;
      // What the build saved and was about to publish: what the environment must end up publishing.
      intended = org.pageServer.rowText(pageIdOf(body.ParameterXml), PAGE_TSX);
      ledger.push({ ...entry, status: 429 });
      // The competing customization holds the lock now, and its draft of the page lands while the refusal is still on its way.
      if (whileRefused) whileRefused(org, pageIdOf(body.ParameterXml));
      const { headers, body: refusal } = lockAnswer();
      return { statusCode: 429, headers, body: JSON.stringify(refusal) };
    }
    const answer = await send(request);
    ledger.push({ ...entry, status: answer.statusCode });
    return answer;
  };
  const harness = createLifecycleHarness(org, makeTempDir('lock-page-'));
  const sleeps = [];
  let error = null;
  try {
    await harness.build(lockSpec(), {
      sleep: async (ms) => {
        sleeps.push(ms);
        ledger.push({ at: ledger.length, sleep: ms });
      },
    });
  } catch (e) {
    error = e;
  }
  const refusal = ledger.findIndex((r) => r.status === 429);
  const pageId = pageIdOf(ledger[refusal].body.ParameterXml);
  const after = ledger.slice(refusal + 1);
  const publishedRow = (org.pageServer.publishedPages.get(pageId) || { files: [] }).files.find((f) => f.filename === PAGE_TSX);
  return {
    org, error, ledger, sleeps, refused, intended, pageId, refusal,
    pagePublishes: ledger.filter((r) => isPagePublish(r) && pageIdOf(r.body.ParameterXml) === pageId).length,
    readsAfter: after.filter((r) => isPageRead(r, pageId)).length,
    writesAfter: after.filter(isPageWrite).length,
    published: publishedRow && publishedRow.content ? Buffer.from(publishedRow.content).toString('utf8') : undefined,
  };
}

function assertStoppedOnce(out) {
  // What was sent is checked before how the build ended: a wait and a second publish fail on the wire, not only on the exit.
  assert.strictEqual(out.refused, 1);
  assert.strictEqual(out.pagePublishes, 1, 'the page is published once in the whole build');
  assert.deepStrictEqual(out.sleeps, [], 'no wait, neither the ordinary one nor the Retry-After');
  assert.strictEqual(out.writesAfter, 0, 'the page is not written again');
  assert.strictEqual(out.readsAfter, 0, 'the page is not read back for a second publish');
  assert.ok(out.error, 'the build stops');
  assert.strictEqual(out.error.code, 'publish-owed', out.error.message);
  assert.strictEqual(out.error.retry, 'never', 'another attempt of the build is never made');
  assert.match(out.error.message, /refused by the customization lock \(HTTP 429\) and was not sent again/);
  assert.ok(out.error.message.includes(LOCK_ADVICE), out.error.message);
  assert.ok(out.intended && out.intended.includes('Kitchen'), `the saved page: ${out.intended}`);
  assert.strictEqual(out.published, undefined, 'nothing of the page is published');
  assert.deepStrictEqual(out.org.unexpected, []);
}

// The halt is the same, word for word, whatever form the lock's answer took.
const halts = new Map();
const sameHalt = (out) => {
  const said = out.error.message.replace(out.pageId, '<page>');
  halts.set(said, (halts.get(said) || 0) + 1);
  assert.equal(halts.size, 1, `one halt for every form: ${[...halts.keys()].join(' || ')}`);
};
for (const [label, lockAnswer] of Object.entries(LOCK_ANSWERS)) {
  test(`a page publish the lock refused (${label}) is sent once: the build stops owed with the page saved and gives the lock's advice`, async () => {
    const out = await lockedBuild(undefined, lockAnswer);
    assertStoppedOnce(out);
    sameHalt(out);
  });

  test(`a page publish the lock refused (${label}) is not sent again even when another workspace changes the saved page inside the refusal: no wait, no rewrite, no second publish`, async () => {
    const out = await lockedBuild((org, pageId) => org.pageServer.otherWorkspaceDraft(pageId, PAGE_TSX, THEIRS), lockAnswer);
    assertStoppedOnce(out);
    sameHalt(out);
    assert.notStrictEqual(out.intended, THEIRS);
    assert.strictEqual(out.org.pageServer.rowText(out.pageId, PAGE_TSX), THEIRS, 'the competing draft is what the environment holds saved');
  });
}
