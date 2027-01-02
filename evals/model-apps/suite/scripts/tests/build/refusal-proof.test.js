'use strict'; // @test area=build layer=root kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// WHAT PROVES A REFUSAL (engine/transport/governed-answer.js wholeAnswerOf): a status and a body the service answered with. Never a number on an error that ended the
// request, an error inside a success, a status written inside an answer, the customization lock's 429 - which can follow a publish that ran - nor what an earlier send
// of the same publish was answered. One table: each of those, after a publish that DID run, against every place that says a write was refused, was not applied or
// is not published, or that sends it again - the readers themselves, and every publish a whole build makes.
// Off (any reader taking a number for an answer): the envelope of tables and app is sent again as three publishes, and a new app that is live is said to be refused.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { environment, publishesSince, scopes, build, LOCKED, PROTECTED } = require('../helpers/publish-once-env.js');

const ENGINE = path.resolve(SORTED_TESTS_DIR, '../../../../../plugins/model-apps/engine');
const { provedUnapplied, leftOpen, lockHeld, PUBLISH_RESPONSE } = require(`${ENGINE}/transport/governed-answer.js`);
const { failureWords, publishedCopy, maybeApplied } = require(`${ENGINE}/transport/retry-policy.js`);
const { reportPartialPush, pushWithPublishProof } = require(`${ENGINE}/managed/push-outcome.js`);
const { describeWithheldApp, describeWithheld, LOCK_REFUSED } = require(`${ENGINE}/support/publication-withheld-text.js`);

const URL_OF_PUBLISH = 'https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml';
const lock = { error: { code: '0x80071151', message: 'Cannot start another [PublishXml] because there is a previous [Import] running at this moment.' } };
const ended = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET', statusCode: 403 });
const sdkError = (statusCode, cause) => Object.assign(new Error(`HTTP ${statusCode} from ${URL_OF_PUBLISH}`), { code: 'CONNECTION_ERROR', statusCode, url: URL_OF_PUBLISH, cause });
const raw = (status, body) => ({ status, headers: {}, body });
const carried = (answer) => Object.defineProperty(new Error(`publishing returned HTTP ${answer.status}`), PUBLISH_RESPONSE, { value: answer });
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const failed = { error: { code: '0x80040216', message: 'An unexpected error occurred.' } };
const nested = { status: 403, statusCode: 403, error: { message: 'Forbidden.', status: 403, statusCode: 403, body: {} } };

// The SDK's error for a change set the service answered whole and refused; `status` is the refused part's. A 5xx around one is worded as any other answer.
const BATCH = 'https://contoso.crm.dynamics.com/api/data/v9.0/$batch';
const partRefused = (status, cause) => Object.assign(new Error(`HTTP ${status} from ${BATCH}: The guarded publish of app '${'1'.repeat(8)}-0000-4000-8000-000000000001' was refused and rolled back: POST /PublishXml answered HTTP ${status} ${cause.error.code}: ${cause.error.message}. Nothing was committed: the change set is atomic.`), { code: 'CONNECTION_ERROR', statusCode: status, url: BATCH, cause });
const around = (status, words) => Object.assign(new Error(`HTTP ${status} from ${BATCH}: ${words}`), { code: 'CONNECTION_ERROR', statusCode: status, url: BATCH, cause: failed });

// `readers`: the failure in each form a reader is handed it; `wire(n)`: the answer to the n-th send of that publish, made after it ran; `sends`: how often it may be sent.
const FAULTS = {
  'an error with a status on it': { readers: [ended(), sdkError(0, ended())], wire: () => { throw ended(); }, sends: 1 },
  'a 200 with an error': { readers: [raw(200, failed), sdkError(0, failed), carried(raw(200, failed))], wire: () => json(200, failed), sends: 1 },
  'a 200 with a status inside': { readers: [raw(200, nested), sdkError(0, nested), carried(raw(200, nested))], wire: () => json(200, nested), sends: 1 },
  'the lock\u2019s 429 after the publish': { readers: [raw(429, lock), sdkError(429, lock), carried(raw(429, lock))], wire: LOCKED, sends: 1 },
  'the lock\u2019s 429 inside a change set': { readers: [partRefused(429, lock)], sends: 0 },
  'a 5xx around a change set': { readers: [around(500, failed.error.message), around(500, 'The update of app \'a\' was refused and rolled back: POST /x answered HTTP 412'), around(503, 'x: the publish of app \'a\' was refused and rolled back: POST /x answered HTTP 503')], sends: 0 },
  'no answer, after a throttle': { readers: [sdkError(0, Object.assign(ended(), { cause: raw(429, failed) }))], wire: (n) => { if (n === 1) return PROTECTED('1'); throw ended(); }, sends: 2 },
};
// Every form a refusal comes in. The last two are the SDK's typed errors for a 412: they hold no status, and the second says that its change set WAS sent.
const conflict = (code, message) => Object.assign(new Error(message), { code });
const REFUSED = [[403, raw(403, failed)], [403, raw(403, '')], [403, sdkError(403, failed)], [403, sdkError(403, undefined)], [403, carried(raw(403, failed))],
  [500, partRefused(500, failed)], [429, partRefused(429, failed)], [503, partRefused(503, failed)],
  [412, conflict('VERSION_CONFLICT', `Version conflict (412) from ${URL_OF_PUBLISH}`)],
  [412, conflict('APP_MAIN_FORM_PUBLISH_CONFLICT', 'App \'a\': the guarded publish change set WAS sent, and its guard refused it (412). Nothing was published.')]];
const CLAIMS = /refused before anything|previously published copy|HTTP 403|not applied/;

test('the readers: only a real answer proves a refusal, and only then is anything said to be refused, not applied or not live', async () => {
  const said = async (failure) => {
    const lines = [];
    let owed = 0;
    reportPartialPush({ type: 'app', id: 'a', publish: { kind: 'failed', error: failure } }, 'app Desk', (line) => lines.push(line));
    // The push of a new app whose publish failed so: kept by the SDK, or thrown by it.
    const kept = { type: 'app', id: 'a', saved: true, publish: { kind: 'unknown', error: failure } };
    const thrown = Object.assign(new Error('the publish failed'), { cause: failure, pushFacts: { outcome: 'unknown', type: 'app', id: 'a', publish: { kind: 'unknown' } } });
    for (const push of [async () => kept, async () => { throw thrown; }]) {
      await assert.rejects(pushWithPublishProof(push, () => { owed += 1; }, () => {}), (error) => { if (error !== thrown) lines.push(error.message); return true; });
    }
    return { text: [...lines, failureWords(failure), publishedCopy(failure)].join('\n'), owed };
  };
  for (const [what, { readers }] of Object.entries(FAULTS)) {
    for (const [i, failure] of readers.entries()) {
      const label = `${what}, form ${i}`;
      assert.deepEqual([provedUnapplied(failure), leftOpen(failure), maybeApplied(failure)], [false, true, true], label);
      const { text, owed } = await said(failure);
      assert.doesNotMatch(text, CLAIMS, label);
      assert.match(text, /whether it was published is not confirmed/, label);
      assert.equal(owed > 0, !lockHeld(failure), `${label}: the build stops with its publish owed, or in the lock's words`);
    }
  }
  for (const [i, [status, failure]] of REFUSED.entries()) {
    assert.deepEqual([provedUnapplied(failure), leftOpen(failure), maybeApplied(failure)], [true, false, false], `a real ${status}, form ${i}`);
    const { text, owed } = await said(failure);
    for (const claim of [/refused before anything of it was applied/, /previously published copy/, new RegExp(`HTTP ${status}`)]) assert.match(text, claim, `a real ${status}, form ${i}`);
    assert.equal(owed, 0);
  }
});

// Off: a second note of one answer throws (a private field is added once), and the build ends in that error instead of saying what failed.
test('one failed answer that stands for several publishes is said for each of them', async () => {
  const { publishTargets } = require(`${ENGINE}/build/writer/publication.js`);
  const shared = Object.freeze({ type: 'table', id: 'a', shipped: false, publish: Object.freeze({ kind: 'failed', error: sdkError(403, failed) }) });
  const lines = [];
  const out = await publishTargets({ publishArtifact: async () => shared }, { mapLimit: async (items, _limit, run) => Promise.all(items.map(run)) }, 1, [['view', 'a', 'view A'], ['view', 'b', 'view B']], ['app', 'c', 'app C'], (line) => lines.push(line));
  assert.equal(out.failed.length, 2);
  assert.deepEqual(lines.map((line) => /^publish ((?:view|app) \w) FAILED: .* but the runtime still serves the previously published copy/.exec(line)?.[1]), ['view A', 'view B', 'app C']);
});

test('a dashboard the lock may have published is not said to be unpublished', () => {
  const by = [`dashboard "Overview" ${LOCK_REFUSED}`];
  for (const line of [describeWithheld({ dashboard: 'd', blockedBy: by }), describeWithheldApp({ dashboards: ['d'], blockedBy: by })]) {
    assert.match(line, /whether (?:it|that dashboard) was published is not confirmed/);
    assert.doesNotMatch(line, /dashboard d was not published|that dashboard and the app are not published/);
  }
  assert.doesNotMatch(describeWithheldApp({ dashboards: ['d'], blockedBy: ['dashboard "Overview" (its publish was sent and is not confirmed: it may have been applied)'] }), /unpublished; repair/);
});

// A place that claims it must ask for the proof first, so a new one is met here. Where each asks: publication.js after publishWitnessed (leftOpen; it says so
// to publishedCopy by its second argument, `true`), page-upload-ways.js and
// pages-deployment.js after maybeApplied, retry-policy.js publishedCopy itself. build-halts.js says it no more: it reads nothing, and one of its publishes may have been sent.
test('the places that say the published copy is the old one, or that a write was refused before it was applied, are the ones that ask', () => {
  const found = {};
  for (const file of fs.readdirSync(ENGINE, { recursive: true }).filter((name) => name.endsWith('.js'))) {
    const lines = fs.readFileSync(path.join(ENGINE, file), 'utf8').split(/\r?\n/).filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line) && /still serves the previously published copy|refused before anything of it was applied|\bpublishedCopy\([^()]*, true\)/.test(line));
    if (lines.length) found[file.replace(/\\/g, '/')] = lines.length;
  }
  assert.deepEqual(found, {
    'build/writer/pages-deployment.js': 1, 'build/writer/publication.js': 1, 'features/pages/page-upload-ways.js': 1, 'managed/push-outcome.js': 1, 'transport/retry-policy.js': 1,
  });
});

// ---- Every publish of a whole build -------------------------------------------------------------------------------------------------
// In the order a healthy kitchen-sink build sends them. `rewrites`: a run again writes the target by its id before it publishes it, so there it is sent again only after that write.
const PLACES = [
  ['a script', '<webresources><webresource>G</webresource></webresources>', { rewrites: true }],
  ['a table\u2019s icon file', '<webresources><webresource>G</webresource></webresources>', { rewrites: true }],
  ['the table that takes the icon', '<entities><entity>contoso_project</entity></entities>', { rewrites: true }],
  ['a dashboard', '<dashboards><dashboard>G</dashboard></dashboards>', {}],
  ['the app\u2019s icon', '<webresources><webresource>G</webresource></webresources>', { rewrites: true }],
  ['the tables before the app', '<entities><entity>contoso_project</entity><entity>contoso_tag</entity><entity>contoso_task</entity></entities>', {}],
  ['the new app', '<appmodules><appmodule>G</appmodule></appmodules>', {}],
  ['the app after its tables are pinned', '<appmodules><appmodule>G</appmodule></appmodules>', {}],
  ['a page', '<uxagentprojects><uxagentproject>G</uxagentproject></uxagentprojects>', {}],
  ['the page list', '<webresources><webresource>G</webresource></webresources>', { rewrites: true }],
  ['the app after its pages', '<appmodules><appmodule>G</appmodule></appmodules>', {}],
  ['the tables and the app together', '<entities><entity>contoso_project</entity><entity>contoso_task</entity></entities><appmodules><appmodule>G</appmodule></appmodules>', {}],
];
for (const [what, { wire, sends }] of Object.entries(FAULTS).filter(([, { wire: sent }]) => sent)) { // the two of a change set: exact-publish-refused-build.test.js
  test(`every publish of a build that ran and was answered with ${what}: never said to be refused or not published, and sent again only after its target was written again`, { timeout: 10 * 60 * 1000 }, async () => {
    for (const [at, [place, scope, { rewrites = false }]] of PLACES.entries()) {
      const env = environment({ observer: { clientDeps: { sleep: async () => {} } } });
      let n = 0;
      const mark = env.arm({ at, every: sends > 1, answer: async (req, sent, forward) => { n += 1; if (n > sends) return forward(req); if (n === sends) await forward(req); return wire(n); } });
      const { halt, out } = await build(env);
      const label = `${place}: ${halt ? halt.message : 'ok'}`;
      const since = env.wire.slice(mark);
      const sent = publishesSince(env, mark);
      assert.equal(scopes(sent[at].xml), scope, `${place} is the publish at ${at}`);
      const again = since.map((r, i) => [r, i]).filter(([r]) => r.xml === sent[at].xml);
      const firstOf = again.findIndex(([r]) => r === sent[at]);
      for (let k = firstOf + sends; k < again.length; k += 1) {
        const writes = since.slice(again[k - 1][1] + 1, again[k][1]).filter((r) => r.method !== 'GET' && r.xml === undefined);
        assert.ok(writes.length > 0, `${label}\n${place} is sent again with nothing written in between`);
      }
      if (!rewrites) assert.equal(sent.slice(at + sends).filter((r) => r.faulted).length, 0, label);
      const text = [halt && halt.message, ...(out ? out.warnings : [])].filter(Boolean).join('\n');
      assert.doesNotMatch(text, CLAIMS, label);
      assert.doesNotMatch(text.replace(/The app is not published, and whether that dashboard was/, ''), /\b(?:is|are|as) not published/, label);
      if (!halt) assert.equal(out.result.ok, true, label);
    }
  });
}
