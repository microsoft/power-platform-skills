'use strict'; // @test area=build layer=root kind=behaviour
// A governed publish whose FIRST credential cannot be had: the client is handed the publish, asks for a token before it sends anything, and
// the token is not had (http-client.js: `ensureToken` throws on the first attempt, before the attempt's capture or `request()`). Nothing
// was sent, so the publish was not left open - but nothing else is proved: it is no refusal, no success and no permission to send again.
// The client tells the session's slot for that one handoff (send-hooks.js `firstTokenFailed`), and the publish's own invocation keeps,
// privately, that every write it observed was such a handoff and was never sent (`unsentAccount`, `notDispatchedFor`). A build, a cleanup and
// a teardown then go on as the release before the publish-once change did.
//
// The first part runs the build's routes over the REAL vendored SDK, the plugin's own HTTP client and the stateful fake of
// helpers/fake-lifecycle-org.js, and compares each with what the build before the change did (fixtures/publish-first-credential/parent.json,
// recorded with helpers/publish-refresh-runs.js on that build): the publishes in order, the credential requests, every wait, every warning
// and how the run ended, for each body the refusal may carry and two sign-ins - one lapsed for good, one whose refresh and FIRST fallback
// credential are refused and every later one answered. The second part tries the slot, the account and the receipt at their seam.
//
// The helper is loaded first: it wraps two accounting steps of send-hooks.js before the session takes them.
const runs = require('../helpers/publish-refresh-runs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { FORM_RECHECK, requestDigest, withoutRecheck, matchesRecheck, withRecheck, assertRecheckControl } = require('../helpers/publish-order.js');
const { isDeepStrictEqual } = require('node:util');

const PLUGIN = '../../../../../../plugins/model-apps';
const PRODUCT = `${PLUGIN}/engine`;
const hooks = require(`${PRODUCT}/transport/send-hooks.js`);
const tablePublish = require(`${PRODUCT}/managed/table-publish.js`);
const { UNAVAILABLE } = require('../helpers/publish-once-env.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createAzHttpClient } = require(`${PLUGIN}/scripts/host/sdk-http-client.js`);
const { createMakerSdk, createNodeWorkspaceStorage } = require(`${PLUGIN}/scripts/host/sdk-bundle.js`);
const { requestClientOf } = require(`${PRODUCT}/transport/dataverse-requests.js`);
const answers = () => require(`${PRODUCT}/transport/governed-answer.js`);
const { withoutLeadQuery } = require('../helpers/lead-query.js');
const PARENT = withoutLeadQuery(require('../fixtures/publish-first-credential/parent.json'));

const GP = Symbol.for('power-platform-skills.model-apps.governed-publish');
const GA = hooks.GOVERNED_ANSWER;
const ORG = 'https://contoso.crm.dynamics.com';
const LAPSED = 'its sign-in lapsed';
const FIRST_REFUSED = 'its refresh and first fallback credential refused';
const BODY_NAMES = Object.keys(runs.BODIES);
const TASK = '<entities><entity>contoso_task</entity></entities>';

// The SDK invalidates its saved-copy cache on a sibling's write. The forms of these builds are kept in one order (helpers/publish-refresh-runs.js
// formsApart), which reduces the chance of a re-read. FORM_RECHECK is what one is read again by if a sibling's write lands there. The views of a rebuild are
// not: either worker's saved view can be looked up again (VIEW_RECHECK, 2 reads), independently. The full baseline plus one or two exact
// pairs is accepted there. Every other read count and every write still contributes to the digest.
const VIEW_LOOKUP = 'GET /savedqueries(G)?$select=savedqueryid';
const VIEW_SAVED = 'GET /savedqueries(G)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=savedqueryid,name,description,fetchxml,layoutxml,querytype,returnedtypecode,isdefault';
const VIEW_RECHECK = [VIEW_LOOKUP, VIEW_SAVED];
const BOTH_VIEW_RECHECKS = [...VIEW_RECHECK, ...VIEW_RECHECK];

// --- 1: the build's routes, against the build before the change -------------------------------------------------------------------------

// A fallback publishes its tables at once, so the order of a run of single-table publishes varies from run to run on any tree; such a run is
// compared sorted, everything else in order. The fixture keeps the (already sorted) other requests as their count and digest.
const SINGLE = /^<entities><entity>[^<]+<\/entity><\/entities>$/;
function settledOrder(published) {
  const out = [];
  let run = [];
  for (const scope of [...published, null]) {
    if (scope !== null && SINGLE.test(scope)) { run.push(scope); continue; }
    out.push(...run.sort());
    run = [];
    if (scope !== null) out.push(scope);
  }
  return out;
}
const summed = ({ accounts, ...run }) => ({ ...run, published: settledOrder(run.published),
  requests: requestDigest(run.requests) });
const brief = (run) => JSON.stringify({ published: run.published.slice(-4), credential: run.credential, warnings: run.warnings, ended: run.ended }).slice(0, 900);
// When only ONE credential is refused, the two tables' fallback publishes race for it: on a loaded machine the other table may ask
// first, on the build before the change as on this one (measured on that build: 3 of 240 runs under four parallel runs, never alone).
// The run is then the exact mirror - the two tables swap their single publish and their own "publish default views of <table>, ..."
// warning - and only that mirror is accepted besides the recorded run.
const PROJECT = '<entities><entity>contoso_project</entity></entities>';
const LABELS = (() => {
  const label = {};
  for (const modes of Object.values(PARENT)) for (const r of Object.values(modes)) for (const w of r.warnings) {
    const m = /^(publish default views of (contoso_project|contoso_task), .*?) FAILED: /.exec(w);
    if (m) label[m[2]] = m[1];
  }
  assert.ok(label.contoso_project && label.contoso_task, 'the recorded runs name both tables\' warnings');
  return label;
})();
const swapScope = (s) => (s === PROJECT ? TASK : s === TASK ? PROJECT : s);
const swapWarning = (w) => (w.startsWith(`${LABELS.contoso_project} FAILED: `) ? LABELS.contoso_task + w.slice(LABELS.contoso_project.length)
  : w.startsWith(`${LABELS.contoso_task} FAILED: `) ? LABELS.contoso_project + w.slice(LABELS.contoso_task.length) : w);
// Only the fallback after the envelope's refusal (its `!` entry) races; publishes before it are the plan's own and are never swapped.
const mirrored = (run) => {
  const fell = run.published.findLastIndex((s) => s.startsWith('!<entities>'));
  return { ...run, published: run.published.map((s, i) => (fell >= 0 && i > fell ? swapScope(s) : s)), warnings: run.warnings.map(swapWarning) };
};
// Every body, each sign-in in `modes`: as the build before the change. Hands back each run, with its accounts, for a case to read further.
async function sameAsBefore(route, run, modes = [LAPSED, FIRST_REFUSED]) {
  const seen = [];
  for (const mode of modes) {
    for (const body of BODY_NAMES) {
      const got = await run(body, mode);
      const actual = summed(got);
      const want = PARENT[route][mode];
      if (!isDeepStrictEqual(summed(mirrored(got)), want)) {
        assert.deepEqual(actual, want, `${route}, ${body}, ${mode}: as the build before the change (got ${brief(got)})`);
      }
      seen.push({ mode, body, got });
    }
  }
  return seen;
}
const traced = (which, sdk, extra = {}) => (body, mode) => runs.tracedBuild(which, body, mode, { ...(sdk ? { sdk } : {}), ...extra });
// The positions of the accounts that saw every write as never sent.
const allUnsent = (accounts) => accounts.filter((a) => a.unsent !== null);

test('plain tables: a first fallback credential refused or a lapsed sign-in ends as before', async () => {
  await sameAsBefore('plainTables', traced('plainTables'));
});

test('stock envelope: each target whose first credential is refused warns and the build goes on, as before', async () => {
  await sameAsBefore('envelope', traced('envelope'));
});

test('rejecting envelope: both concurrent first-token failures preserve CONNECTION_ERROR/service and nine credential calls', async () => {
  const seen = await sameAsBefore('paired rejecting', traced('envelope', 'paired rejecting'), [LAPSED]);
  for (const { body, got } of seen) {
    assert.deepEqual([got.ended.code, got.ended.retry, got.credential.split(' ').length], ['CONNECTION_ERROR', 'service', 9], body);
    // The overlap is real: both targets' publishes were watched while both writes were handed over, and each saw two writes never sent.
    const paired = got.accounts.filter((a) => a.observed === 2);
    assert.equal(paired.length, 2, `${body}: two watches saw both writes (${JSON.stringify(got.accounts)})`);
    assert.notEqual(paired[0].owner, paired[1].owner, `${body}: two owners`);
    assert.deepEqual(paired.map((a) => [a.positions.every((p) => /^#\d+ told$/.test(p)), a.unsent]), [[true, 2], [true, 2]], body);
  }
});

test('two concurrent denials preserve both owners and nine credential calls', async () => {
  const seen = await sameAsBefore('rejecting', traced('envelope', 'rejecting'));
  for (const { body, got } of seen.filter((s) => s.mode === LAPSED)) {
    assert.equal(got.credential.split(' ').length, 9, body);
    const unsent = allUnsent(got.accounts);
    assert.ok(unsent.some((a) => a.observed === 2 && a.unsent === 2), `${body}: a watch saw both denied writes (${JSON.stringify(got.accounts)})`);
    assert.ok(new Set(unsent.map((a) => a.owner)).size >= 2, `${body}: each target's own publish kept its own account`);
  }
});

// The build makes its forms side by side, and reads the one it wires twice: a sibling's write answered in between has the SDK fetch that copy again.
test('a sibling form\'s write between the wiring\'s fetch and its read adds the three reads of that form, and nothing else', async () => {
  const parent = PARENT.rejecting[FIRST_REFUSED];
  const got = await runs.tracedBuild('envelope', BODY_NAMES[0], FIRST_REFUSED, { sdk: 'rejecting, a sibling form inside the wiring' });
  assert.equal(got.requests.length, parent.requests.count + FORM_RECHECK.length);
  assert.ok(matchesRecheck(got.requests, parent.requests, FORM_RECHECK), 'the recorded requests and one more fetch of a form');
  assertRecheckControl(got.requests, parent.requests, FORM_RECHECK);
  const rest = (run) => ({ ...summed(run), requests: null });
  assert.ok([got, mirrored(got)].some((run) => isDeepStrictEqual(rest(run), { ...parent, requests: null })), `everything else as recorded: ${brief(got)}`);
});

// The paired double, after its first envelope rejected: the first target's credential is refused, its sibling's is had and its publish
// already started (`paired lost`: and its answer is lost) while the first is watched. That watch saw one write never sent and one that
// left, so it proves nothing: the build stops owed. The build before the change propagated the connection error and went on to its
// cleanup; this is the deliberately altered SDK control (the vendored SDK does not reject with these failures), and nothing after the
// stop is published.
async function mixedWatch(route) {
  await sameAsBefore(route, traced('envelope', 'paired rejecting', route === 'paired lost' ? { transport: runs.losing() } : {}), [LAPSED]);
  for (const body of BODY_NAMES) {
    const parent = PARENT[route][FIRST_REFUSED];
    const got = await runs.tracedBuild('envelope', body, FIRST_REFUSED, { sdk: 'paired rejecting', ...(route === 'paired lost' ? { transport: runs.losing() } : {}) });
    assert.deepEqual([got.ended.code, got.ended.retry], ['publish-owed', 'never'], `${route}, ${body}: ${brief(got)}`);
    // The other table may have won the credential race (see `mirrored`): read the run in the recorded orientation.
    const published = settledOrder((settledOrder(got.published).at(-1) === PROJECT ? mirrored(got) : got).published);
    assert.deepEqual(published, parent.published.slice(0, published.length), `${route}, ${body}: what was published is what the build before the change published up to the stop`);
    assert.ok(published.length < parent.published.length && published[published.length - 1] === TASK, `${route}, ${body}: the started sibling is the last publish`);
    assert.equal(got.credential, parent.credential, `${route}, ${body}: the same credential requests`);
    assert.deepEqual([got.clientWaits, got.buildWaits], [[], []], `${route}, ${body}: no wait`);
    assert.ok(got.warnings.length === 1 && /sends nothing more in this run/.test(got.warnings[0]), `${route}, ${body}: ${JSON.stringify(got.warnings)}`);
    const mixed = got.accounts.filter((a) => a.observed === 2);
    assert.equal(mixed.length, 2, `${route}, ${body}: both watches saw both writes`);
    for (const a of mixed) assert.deepEqual([/ told$/.test(a.positions[0]), /entered/.test(a.positions[1]), a.unsent], [true, true, null], `${route}, ${body}: ${JSON.stringify(a)}`);
  }
}
test('recovered sibling already dispatched: mixed watch still stops before any later publish', async () => {
  await mixedWatch('paired rejecting');
});
test('mixed watch: one dispatched loss plus one credential failure remains open, no later publish', async () => {
  await mixedWatch('paired lost');
});

test('only the envelope rejects: each target\'s own failure warns and the build goes on, as before', async () => {
  await sameAsBefore('envelope rejecting', traced('envelope', 'envelope rejecting'));
});

test('pin: the pinned app\'s refusal and its tables\' cleanup, as before', async () => {
  await sameAsBefore('pinnedApp', traced('pinnedApp'));
});

// The stock cleanup reads each saved view before it publishes it, so a lapsed sign-in fails that read, not a publish. The cleanup
// double sends the cleanup's envelope and each single target straight through the session's own client: with the sign-in lapsed each
// is refused its first credential, never sent, and warns as the build before the change warned - no "was sent", no other stop.
test('denied cleanup preserves the parent\'s per-target warnings', async () => {
  const seen = await sameAsBefore('cleanup preflight', traced('pinnedApp', 'cleanup preflight'));
  for (const { body, got } of seen.filter((s) => s.mode === LAPSED)) {
    assert.equal(got.published[got.published.length - 1], '!<appmodules><appmodule>G</appmodule></appmodules>', `${body}: no cleanup publish on the wire`);
    assert.deepEqual(allUnsent(got.accounts).map((a) => a.unsent), [1, 1, 1], `${body}: the cleanup envelope and both targets were handed over and never sent`);
    assert.equal(got.warnings.filter((w) => /FAILED: Transport failure reaching .*PublishXml: Failed to get Azure CLI token/.test(w)).length, 2, `${body}: ${JSON.stringify(got.warnings)}`);
    assert.equal(got.warnings.some((w) => /was sent/.test(w)), false, body);
  }
});

test('the app\'s own publish through the SDK ends as before', async () => {
  await sameAsBefore('sdkApp', traced('sdkApp'));
});
test('app create --publish ends as before', async () => {
  await sameAsBefore('create', (body, mode) => runs.tracedCreate(body, mode));
});
test('a teardown\'s reset publish and its retries end as before', async () => {
  await sameAsBefore('teardown', (body, mode) => runs.tracedTeardown(body, mode));
});
// A rebuild after one view was edited: the rebuild saves the edit, so it owes that table's publish before the app, and its publish of the
// tables before the app is refused 401 with each body. The SDK is then handed the reconciled targets, and its publish of them meets the
// credential: lapsed for good, or back after one refusal. Each run is compared with the build before the change
// (fixtures/publish-first-credential/reconciled-parent.json, recorded on that build with helpers/publish-refresh-runs.js reconciledView,
// but for the role grants: this rebuild reads what its two roles hold and, finding all of it, sends neither privilege write nor the
// all-tables privilege read);
// the witnesses below are read on this build, from its trace in the order things happened.
const RECONCILED = withoutLeadQuery(require('../fixtures/publish-first-credential/reconciled-parent.json'));
const RESUMED = 'its refresh unavailable for a moment';
const EDITED = 'view {view contoso_project:Open Projects}';
const PLAIN_TABLES = '<entities><entity>contoso_project</entity><entity>contoso_tag</entity><entity>contoso_task</entity></entities>';
const TABLES_BEFORE_APP = /^wire POST \/PublishXml <entities>(?:<entity>contoso_project<\/entity><entity>contoso_task<\/entity>|<entity>contoso_task<\/entity><entity>contoso_project<\/entity>)<\/entities>$/;

// The lapsed view lookups are checked by wave and by table below, not by the
// old summary's count attributed to one particular head of the SDK batch.
const verificationRead = RECONCILED[LAPSED].afterRefusal.find((line) => line.startsWith('try GET /savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()'));
const verificationWarning = RECONCILED[LAPSED].afterRefusal.find((line) => line.startsWith('warn ') && line.includes('which forms, views and charts'));
const chain = ['single publish', 'view read', 'credential plain none', 'credential rejection'];
const wave = (steps) => ({ readsHead: true, launchesHeadFirst: true, credential: 'credential plain none',
  chains: { contoso_project: steps, contoso_task: steps }, unexpected: [] });
const LAPSED_ORDER = {
  prefix: [`wire !POST /PublishXml ${PLAIN_TABLES}`, 'credential fresh none'],
  publish: wave(chain), haltNamesFirstSingleFailure: true, cleanup: { ...wave([...chain, 'warning']), bothRejected: true },
  verification: [verificationRead, 'credential plain none', verificationWarning],
};

// The names of the rights a persona's role holds beside its own. The recorded build asked for them in the security step, right before the role would be written; they are asked for at the start now, to see whether a right would be
// taken out of the role (engine/build/role-takeover.js). A rebuild that runs to its end sends what the recorded one did. One that stops before that step has asked already: that read, and no other, is what it sends more.
const ROLE_NAMES = /^GET \/privileges\?\$select=privilegeid,name&/;
// What the recorded build did after the refusal, where that read comes before it: without it, and with the one id that was first seen after it numbered as if the read had not been there. Every other line stays as it was recorded.
const NAMED_LATE = 'GET /privileges?$select=privilegeid,name&$filter=privilegeid eq {#17} or privilegeid eq {#18} or privilegeid eq {#19} or privilegeid eq {#20}';
function namedBefore(lines) {
  for (const kind of ['try', 'wire']) assert.equal(lines.filter((l) => l === `${kind} ${NAMED_LATE}`).length, 1, `the recorded build asked for the names once (${kind})`);
  const rest = lines.filter((l) => !l.endsWith(` ${NAMED_LATE}`));
  assert.ok(!rest.some((l) => /\{#(?:1[789]|20|2[2-9])\}/.test(l)), 'the recorded build names those rights nowhere else, and sees one new id after them');
  return rest.map((l) => l.replaceAll('{#21}', '{#17}')).sort();
}
// Whose the role is, which is asked only where a right would go (engine/build/role-owner.js).
const ROLE_OWNER = /appmoduleroles_association\/any|\$select=objectid,_solutionid_value|\$select=solutionid,uniquename,friendlyname/;
test('a refused refresh preserves the nonempty reconciled-table fallback before the app', async (t) => {
  for (const mode of [LAPSED, RESUMED]) {
    for (const body of BODY_NAMES) {
      const label = `${mode}, ${body}`;
      const run = await runs.reconciledRebuild(body, mode);
      assert.deepEqual([run.requests.filter((r) => ROLE_NAMES.test(r)).length, run.requests.filter((r) => ROLE_OWNER.test(r)).length], [1, 0], `${label}: a rebuild that takes no right away asks for the names once, and not whose the role is`);
      if (mode === LAPSED) run.requests = run.requests.filter((r) => !ROLE_NAMES.test(r));
      const { trace } = run;
      assert.ok(trace.findIndex((l) => l.startsWith('wire GET /privileges?')) < trace.findIndex((l) => l.startsWith('wire !')), `${label}: the names are asked for before the tables' publish`);
      const recorded = mode === LAPSED ? RECONCILED[mode] : { ...RECONCILED[mode], afterRefusal: namedBefore(RECONCILED[mode].afterRefusal) };
      const first = (from, pred) => { for (let i = from; i < trace.length; i += 1) if (pred(trace[i])) return i; return -1; };
      // 1. The reconciled target exists before the publish: the edited view is saved, on the wire, before it.
      const refused = first(0, (l) => l.startsWith('wire !'));
      const edited = first(0, (l) => l.startsWith('wire PATCH /savedqueries({view contoso_project:Open Projects})'));
      assert.ok(edited >= 0 && edited < refused, `${label}: the edited view is saved before the tables' publish`);
      // 2. The tables' publish before the app reaches the service and is the one refused.
      assert.equal(trace[refused], `wire !POST /PublishXml ${PLAIN_TABLES}`, label);
      assert.equal(run.published[runs.REBUILD_PLAIN], `!${PLAIN_TABLES}`, label);
      // 3. After the refusal the refresh is asked for, and the SDK is handed a NONEMPTY list of the reconciled targets, the edited view among them.
      const fallback = first(refused, (l) => l.startsWith('sdk '));
      assert.match(trace[refused + 1], mode === LAPSED ? /^credential fresh none$/ : /^credential fresh threw /, label);
      assert.match(trace[fallback], /^sdk publishArtifacts \[.+\]$/, `${label}: the SDK is handed the reconciled tables`);
      assert.ok(trace[fallback].includes(EDITED), `${label}: ${trace[fallback]}`);
      assert.ok(run.sdkTargets.some((n) => n > 0), label);
      if (mode === LAPSED) {
        // 4. The fallback fails on the credential: its next credential request is answered with none, and nothing reaches the service after
        // the refusal - no app write, no app publish.
        assert.equal(trace[first(fallback, (l) => l.startsWith('credential '))], 'credential plain none', label);
        assert.deepEqual(trace.slice(refused + 1).filter((l) => l.startsWith('wire ')), [], `${label}: nothing sent after the refusal`);
        assert.ok(!trace.slice(refused).some((l) => /appmodule|sdk publishArtifacts? \[app /.test(l)), `${label}: no app write or publish`);
        assert.match(run.ended.message, /Failed to get Azure CLI token/, label);
        assert.deepEqual(runs.lapsedFallbackOrder(trace), LAPSED_ORDER, `${label}: ordered refusal, table fallbacks and verification`);
        if (body === BODY_NAMES[0]) {
          const attempt = trace.findIndex((line, i) => i > fallback && line.startsWith('try GET /savedqueries('));
          const single = trace.findIndex((line, i) => i > attempt && line.startsWith('sdk publishArtifact [view '));
          const firstFailure = first(single, (line) => line.startsWith('reject [view '));
          const secondFailure = first(firstFailure + 1, (line) => line.startsWith('reject [view '));
          const halt = first(secondFailure + 1, (line) => /^log .* app "Kitchen Sink" — Transport failure/.test(line));
          const position = trace[halt]?.indexOf(' — Transport failure');
          const firstView = /^reject \[view (\{[^}]+\})\]/.exec(trace[firstFailure])?.[1];
          const firstRead = first(single + 1, (line) => line.startsWith(`try GET /savedqueries(${firstView})`));
          assert.ok(attempt > fallback && single > attempt && firstRead > single && firstFailure > firstRead && secondFailure > firstFailure && halt > secondFailure && position >= 0);
          const wrongHalt = trace[halt].slice(0, position) + ' — ' + trace[secondFailure].slice(trace[secondFailure].indexOf('] ') + 2);
          for (const [reason, wrong] of [
            ['early publish', [...trace.slice(0, refused + 1), 'wire POST /PublishXml <appmodules><appmodule>{#4}</appmodule></appmodules>', ...trace.slice(refused + 1)]],
            ['dropped read', trace.filter((_, i) => i !== attempt)],
            ['added read', [...trace.slice(0, attempt), trace[attempt], ...trace.slice(attempt)]],
            ['reordered table chain', [...trace.slice(0, firstRead), trace[firstFailure], ...trace.slice(firstRead, firstFailure), ...trace.slice(firstFailure + 1)]],
            ['halt names the later failure', trace.map((line, i) => i === halt ? wrongHalt : line)],
            ['halt before the sibling drains', [...trace.slice(0, secondFailure), trace[halt], ...trace.slice(secondFailure, halt), ...trace.slice(halt + 1)]],
          ]) assert.notDeepEqual(runs.lapsedFallbackOrder(wrong), LAPSED_ORDER, reason);
        }
      } else {
        // The control: once the credential answers again the same populated fallback is executable - its publish of the reconciled tables
        // reaches the service after the refusal and before the app's own publish, and the build ends well.
        const sent = first(fallback, (l) => TABLES_BEFORE_APP.test(l));
        const app = first(refused, (l) => /^wire POST \/PublishXml <appmodules>/.test(l));
        assert.ok(sent > fallback && app > sent, `${label}: the reconciled tables are published, then the app`);
        assert.deepEqual(run.ended, { ok: true, code: null }, label);
      }
      // 5. As the build before the change: its halt, retry, warnings, credential requests, sends, waits and what followed the refusal.
      const view = mode === LAPSED ? runs.lapsedSummary : (v) => v;
      const actual = view(runs.reconciledView(run));
      // A sibling can invalidate the saved-view copy before the refresh outcome is known, in either sign-in case.
      const reads = run.requests.length === RECONCILED[mode].requests.count + BOTH_VIEW_RECHECKS.length ? BOTH_VIEW_RECHECKS : VIEW_RECHECK;
      const expected = withRecheck(view(recorded), actual, run.requests, reads);
      assert.deepEqual(actual, expected, `${label}: as the build before the change`);
      if (body === BODY_NAMES[0]) {
        assertRecheckControl(run.requests, RECONCILED[mode].requests, reads);
        const baseline = reads === VIEW_RECHECK ? withoutRecheck(run.requests, VIEW_RECHECK) : withoutRecheck(run.requests, BOTH_VIEW_RECHECKS);
        const original = run.requests.length === RECONCILED[mode].requests.count ? run.requests : baseline;
        assert.ok(matchesRecheck([...original, ...BOTH_VIEW_RECHECKS].sort(), RECONCILED[mode].requests, BOTH_VIEW_RECHECKS));
        assert.ok(!matchesRecheck([...original, ...BOTH_VIEW_RECHECKS, ...VIEW_RECHECK].sort(), RECONCILED[mode].requests, BOTH_VIEW_RECHECKS), 'a third pair still fails');
      }
      if (mode === RESUMED && body === BODY_NAMES[0]) {
        const index = runs.REBUILD_PLAIN + 1;
        const published = run.published;
        for (const wrong of [
          [...published.slice(0, index), published[index], ...published.slice(index)],
          [...published.slice(0, index), published[index].replace(/<entity>contoso_task<\/entity>/, ''), ...published.slice(index + 1)],
          [...published.slice(0, index - 1), published[index], published[index - 1], ...published.slice(index + 1)],
        ]) assert.notDeepEqual(runs.reconciledView({ ...run, published: wrong }), expected, 'duplicate, missing table, or early publish still differs');
      }
      if (body === BODY_NAMES[0]) t.diagnostic(`${mode}: refused at ${refused}, SDK handed ${trace[fallback]}; ended ${JSON.stringify(run.ended)}`);
    }
  }
});

// A teardown's reset, its publish refused 401 with each body: the reads, writes, publishes, credential answers and warnings of the reset
// and of what follows it, in the order they happened (helpers/publish-refresh-runs.js resetOrder), as the build before the change did
// (fixtures/publish-first-credential/reset-order-parent.json). The sorted digest above stays as the check of everything sent.
const RESET_ORDER = require('../fixtures/publish-first-credential/reset-order-parent.json');

test('denied reset publication preserves the parent\'s ordered reset reads, retries and warnings', async (t) => {
  let seen;
  for (const mode of [LAPSED, FIRST_REFUSED]) {
    const want = RESET_ORDER[mode];
    for (const body of BODY_NAMES) {
      const label = `${mode}, ${body}`;
      const run = await runs.orderedTeardown(body, mode);
      const window = runs.resetOrder(run.trace);
      assert.ok(window, `${label}: the reset is in the trace`);
      // Each default view the reset reads is named by its own identity, never one placeholder for all.
      const views = new Set(window.flatMap((l) => l.match(/\{view [^}]+\}/g) || []));
      assert.ok(views.size >= 4, `${label}: ${[...views].join(', ')}`);
      // The envelope is refused, and no saved view is read again after it: there is no verification read on this route.
      const refused = window.findIndex((l) => l.startsWith('wire !POST /PublishXml <entities>'));
      assert.ok(refused > 0, label);
      assert.ok(!window.slice(refused).some((l) => l.includes('savedqueries(')), `${label}: no read after the refused reset publish`);
      assert.deepEqual(window, want.window, `${label}: the reset in the order the build before the change ran it`);
      assert.deepEqual(run.warnings, want.warnings, label);
      assert.deepEqual(run.ended, want.ended, label);
      seen = seen || window;
    }
  }
  // The control: the same reset with two of its reads exchanged - the batch publish's pre-publish reads of two different views - is not
  // the parent's, though sorted it would be.
  const batch = seen.findIndex((l) => l.startsWith('sdk publishArtifacts ['));
  const a = seen.findIndex((l, i) => i > batch && /^try GET \/savedqueries\(\{view contoso_project:/.test(l));
  const b = seen.findIndex((l, i) => i > batch && /^try GET \/savedqueries\(\{view contoso_task:/.test(l));
  assert.ok(batch >= 0 && a > batch && b > a, 'two distinguishable reads of the batch publish');
  const swapped = [...seen];
  [swapped[a], swapped[b]] = [swapped[b], swapped[a]];
  assert.notDeepEqual(swapped, RESET_ORDER[LAPSED].window, 'exchanging two ordered reads fails the comparison');
  assert.deepEqual([...swapped].sort(), [...RESET_ORDER[LAPSED].window].sort(), 'the exchange is invisible once sorted');
  t.diagnostic(`control: exchanged ${JSON.stringify(seen[a])} with ${JSON.stringify(seen[b])} - the comparison fails`);
});

// --- 2: one governed raw publish in a session of its own -----------------------------------------------------------------------------

// A session over the plugin's own HTTP client: `handle(req, n)` answers the n-th PublishXml (and every other request 200 unless it says
// otherwise), `token(fresh, calls)` is the credential. `plain(tables)` makes ONE governed raw publish and hands back its outcome and the
// `send` it ran, the owner the stop reads it by.
const TOKEN = 'tok-'.padEnd(48, 'x');
function session({ handle = () => ({ statusCode: 204, headers: {}, body: '' }), token, noteToken }) {
  const sent = [];
  const calls = [];
  const request = async (req) => {
    if (!/\/PublishXml$/.test(req.url)) return (handle(req, -1) || { statusCode: 200, headers: {}, body: '{"value":[]}' });
    sent.push(JSON.parse(req.body).ParameterXml);
    return handle(req, sent.length - 1);
  };
  const getToken = (url, opts) => { const fresh = Boolean(opts && opts.fresh); calls.push(fresh ? 'fresh' : 'plain'); return token(fresh, calls); };
  const client = createAzHttpClient(ORG, { getToken, request, sleep: async () => {}, ...(noteToken ? { noteToken } : {}) });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('publish-first-credential-')), instanceUrl: ORG, httpClient: client });
  const plain = async (tables = ['contoso_task'], make, send) => {
    const own = send || (make ? make(requestClientOf(sdk)) : () => tablePublish.publishTablesXml(requestClientOf(sdk), tables));
    return { out: await sdk[GP](own), send: own };
  };
  return { sdk, client, plain, sent, calls };
}
const open = (failure, owner) => answers().leftOpen(failure, owner);

test('a publish whose first credential is refused is never sent and not left open, with no 401 before it', async () => {
  for (const [label, token] of [['answers no token', () => null], ['answers an empty token', () => ''], ['throws', () => { throw new Error('az: sign-in required'); }]]) {
    const s = session({ token });
    const { out, send } = await s.plain();
    assert.deepEqual([s.sent.length, s.calls], [0, ['plain']], `${label}: nothing sent, one ordinary credential asked for`);
    assert.equal(out.ok, false, label);
    assert.equal(open(out, send), false, `${label}: not left open`);
    assert.notEqual(answers().classOf(out, send), 'definitive', `${label}: and no refusal`);
  }
});

// --- the slot, the account and the receipt at their seam ---------------------------------------------------------------------------------

// A carrier armed as the session arms one, its callback defined configurable here so a case can take it away or change it.
function armed(rule = () => 'unknown', carrier = {}) {
  Object.defineProperty(carrier, GA, { value: rule, enumerable: true, configurable: true });
  return { carrier, rule, slot: hooks.armPreflight(carrier, rule, true) };
}
// A slot told the rejection on the first-credential edge, its handoff then closed.
function told(rejection) {
  const a = armed();
  hooks.firstTokenFailed(a.carrier, rejection);
  hooks.disarmPreflight(a.slot);
  return a.slot;
}
// The receipt an invocation that settled with `failure` (rejected) keeps, for a watch that saw `slots`.
function receipt(slots, failure, observed = slots.length) {
  const owner = {};
  hooks.ownRefusal(owner, hooks.unsentAccount({ observed, slots }, failure, true));
  return owner;
}
const wrapped = (cause) => Object.assign(new Error('Transport failure'), { statusCode: 0, cause });
// Whether the publish is left open when its invocation, whose watch saw `slots`, settled with the transport's wrapper of `rejection`.
const openWith = (slots, rejection) => { const failure = wrapped(rejection); return open(failure, receipt(slots, failure)); };

test('first note failure and dropped callback are still open despite zero captures', async () => {
  const N = new Error('note failed');
  const s = session({ token: () => TOKEN, noteToken: () => { throw N; } });
  const { out, send } = await s.plain();
  assert.equal(s.sent.length, 0, 'nothing was sent');
  assert.equal(open(out, send), true, 'a credential that was had proves nothing, though nothing was captured');
  // A slot never told, and one told after its callback was taken away: neither was captured, neither is proof.
  const untold = armed();
  hooks.disarmPreflight(untold.slot);
  const failure = wrapped(undefined);
  assert.equal(open(failure, receipt([untold.slot], failure)), true, 'an untold slot');
  const dropped = armed();
  delete dropped.carrier[GA];
  hooks.firstTokenFailed(dropped.carrier, undefined);
  hooks.disarmPreflight(dropped.slot);
  assert.equal(open(failure, receipt([dropped.slot], failure)), true, 'a slot told after its callback was dropped');
  assert.equal(open(failure, receipt([told(undefined)], failure)), false, 'positive control: a told slot');
});

test('capture cancels first-token proof even if the callback disappears', () => {
  const E = new Error('az: sign-in required');
  const a = armed();
  delete a.carrier[GA];
  hooks.governCapture(a.carrier, {});
  Object.defineProperty(a.carrier, GA, { value: a.rule, enumerable: true, configurable: true });
  hooks.firstTokenFailed(a.carrier, E);
  hooks.disarmPreflight(a.slot);
  assert.equal(openWith([a.slot], E), true);
  assert.equal(openWith([told(E)], E), false, 'control: a slot told before any capture');
});

test('a later credential failure cannot certify zero dispatch', () => {
  const E = new Error('az: sign-in required');
  const a = armed();
  hooks.governCapture(a.carrier, {});
  hooks.firstTokenFailed(a.carrier, E);
  hooks.disarmPreflight(a.slot);
  assert.equal(openWith([a.slot], E), true);
  assert.equal(openWith([told(E)], E), false, 'control: a slot told before any capture');
});

test('another target, copied cause or reused owner cannot consume the unsent credential receipt', async () => {
  const s = session({ token: () => null });
  const own = await s.plain();
  assert.equal(open(own.out, own.send), false, 'positive control: the publish\'s own status-0 wrapper with its exact cause');
  assert.equal(open(own.out, () => {}), true, 'another owner');
  assert.equal(open(own.out), true, 'no owner');
  const copy = Object.defineProperty({ ok: false }, 'thrown', { value: own.out.thrown });
  assert.equal(open(copy, own.send), true, 'a copy of the outcome');
  const sameText = wrapped(new Error(own.out.thrown.cause.message));
  assert.equal(open(sameText, own.send), true, 'a different error of identical text');
  // A publish whose result carries its own failed target and another's.
  const two = await s.plain(undefined, (client) => async () => {
    const mine = await tablePublish.publishTablesXml(client, ['contoso_task']);
    return [{ type: 'entity', publish: { kind: 'failed', error: mine.thrown } }, { type: 'entity', publish: { kind: 'failed', error: wrapped(new Error(mine.thrown.cause.message)) } }];
  });
  assert.equal(open(two.out[0].publish.error, two.send), false, 'its own failed entry');
  assert.equal(open(two.out[1].publish.error, two.send), true, 'another target\'s entry');
  // One owner handed to a second invocation: neither is vouched for again.
  const send = () => tablePublish.publishTablesXml(requestClientOf(s.sdk), ['contoso_task']);
  const first = await s.plain(undefined, undefined, send);
  const second = await s.plain(undefined, undefined, send);
  assert.equal(open(second.out, send), true, 'a reused owner, its second invocation');
  assert.equal(open(first.out, send), true, 'nor its first');
  // Two positions holding the same rejection: no unique match.
  const E = new Error('az: sign-in required');
  assert.equal(openWith([told(E), told(E)], E), true, 'two matches');
});

test('first-token failure after a send in doubt cannot clear the earlier uncertainty', async () => {
  // The first publish is answered 503 (in doubt) or 204; a read is then refused 401 and its fresh credential not had, so the client holds
  // no token; the second publish's first credential is refused too.
  for (const [label, first, expected] of [['after a 503', UNAVAILABLE, true], ['control: after a 204', () => ({ statusCode: 204, headers: {}, body: '' }), false]]) {
    let plainCalls = 0;
    const s = session({
      handle: (req, n) => (n === -1 ? (/WhoAmI/.test(req.url) ? { statusCode: 401, headers: {}, body: '' } : null) : first()),
      token: (fresh) => (fresh ? null : (++plainCalls === 1 ? TOKEN : null)),
    });
    await s.plain();
    await assert.rejects(s.client.get(`${ORG}/api/data/v9.2/WhoAmI`));
    const { out, send } = await s.plain();
    assert.equal(s.sent.length, 1, `${label}: the second publish was not sent`);
    assert.equal(open(out, send), expected, label);
  }
});

test('overlapping carriers cannot exchange their callbacks', async () => {
  // Three publishes at once, every first credential refused: each post is given a callback of its own, installed, and each publish's
  // own failure is matched against the writes its watch saw.
  const s = session({ token: () => null });
  runs.arms.seen.length = 0;
  runs.arms.on = true;
  let all;
  try { all = await Promise.all([s.plain(['contoso_project']), s.plain(['contoso_task']), s.plain(['contoso_tag'])]); } finally { runs.arms.on = false; }
  assert.equal(runs.arms.seen.length, 3, 'three posts armed');
  assert.deepEqual(runs.arms.seen.map((a) => a.installed), [true, true, true]);
  assert.equal(new Set(runs.arms.seen.map((a) => a.rule)).size, 3, 'each its own callback');
  for (const { out, send } of all) assert.equal(open(out, send), false, 'each not left open');
  // A carrier whose callback, when the client tells it, reads as another live carrier's.
  const E = new Error('az: sign-in required');
  const other = armed();
  for (const [label, swap, expected] of [['swapped', true, true], ['control: its own', false, false]]) {
    let swapping = false;
    const carrier = new Proxy({}, { getOwnPropertyDescriptor(target, key) {
      if (swapping && key === GA) return { value: other.rule, enumerable: true, configurable: true, writable: false };
      return Reflect.getOwnPropertyDescriptor(target, key);
    } });
    const a = armed(() => 'unknown', carrier);
    swapping = swap;
    hooks.firstTokenFailed(carrier, E);
    hooks.disarmPreflight(a.slot);
    assert.equal(openWith([a.slot], E), expected, label);
  }
  hooks.disarmPreflight(other.slot);
});

// A test-only barrier: each caller waits until the last of `n` has arrived, so publishes started together are PROVED in flight together,
// not assumed to be by how long they took.
function meeting(n) {
  const waiting = [];
  return () => new Promise((resolve) => { waiting.push(resolve); if (waiting.length === n) for (const go of waiting.splice(0)) go(); });
}
// One governed raw publish per [session, table], started at once: each enters its own invocation, waits until every one has entered,
// hands its write to its session's client through what it was handed for a write made later (`own`), and waits again once that write failed - so every invocation is still open while each other
// one is told, settles and keeps its receipt. `log` is the order it happened in.
function overlapping(pairs, log) {
  const entered = meeting(pairs.length);
  const failed = meeting(pairs.length);
  return pairs.map(([s, table]) => s.plain(undefined, undefined, async (own) => {
    log.push(`enter ${table}`);
    await entered();
    log.push(`hand ${table}`);
    let settled;
    try { settled = { value: await own(() => tablePublish.publishTablesXml(requestClientOf(s.sdk), [table])) }; } catch (error) { settled = { error }; }
    log.push(`failed ${table}`);
    await failed();
    if ('error' in settled) throw settled.error;
    return settled.value;
  }));
}
// Every outcome read against every owner: only its own owner holds the receipt that it was never sent.
const crossed = (all) => all.map(({ out }) => all.map(({ send }) => open(out, send)));
const exceptOwn = (n) => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) => i !== j));

test('simultaneous publications cannot consume another owner\'s unsent receipt', async (t) => {
  const TABLES = ['contoso_project', 'contoso_task', 'contoso_tag'];
  const s = session({ token: () => null });
  const log = [];
  runs.arms.seen.length = 0;
  runs.arms.on = true;
  let all;
  try { all = await Promise.all(overlapping(TABLES.map((table) => [s, table]), log)); } finally { runs.arms.on = false; }
  // The overlap: every invocation entered before any write was handed over, and every write failed before any invocation settled.
  assert.deepEqual(log.slice(0, 3).map((l) => l.split(' ')[0]), ['enter', 'enter', 'enter'], log.join(', '));
  assert.deepEqual(log.slice(6).map((l) => l.split(' ')[0]), ['failed', 'failed', 'failed'], log.join(', '));
  assert.equal(runs.arms.seen.length, 3, 'three posts armed');
  assert.deepEqual(runs.arms.seen.map((a) => a.installed), [true, true, true]);
  assert.equal(new Set(runs.arms.seen.map((a) => a.rule)).size, 3, 'each its own callback');
  assert.deepEqual([s.sent.length, s.calls], [0, ['plain', 'plain', 'plain']], 'nothing sent; one ordinary credential asked for each');
  assert.equal(new Set(all.map((r) => r.send)).size, 3, 'three owners');
  assert.equal(new Set(all.map((r) => r.out)).size, 3, 'three failures');
  assert.deepEqual(all.map((r) => r.out.ok), [false, false, false]);
  const matrix = crossed(all);
  t.diagnostic(`leftOpen(outcome[i], owner[j]), i by row: ${JSON.stringify(matrix)}`);
  assert.deepEqual(matrix, exceptOwn(3), 'each outcome is closed by its own owner only; every crossed owner leaves it open');
  // Two sessions, started at once: neither consumes the other's receipt.
  const [s1, s2] = [session({ token: () => null }), session({ token: () => null })];
  const pairLog = [];
  const pair = await Promise.all(overlapping([[s1, 'contoso_project'], [s2, 'contoso_task']], pairLog));
  assert.deepEqual(pairLog.map((l) => l.split(' ')[0]), ['enter', 'enter', 'hand', 'hand', 'failed', 'failed'], pairLog.join(', '));
  assert.deepEqual([s1.sent.length, s2.sent.length], [0, 0], 'nothing sent');
  const two = crossed(pair);
  t.diagnostic(`two sessions, leftOpen(outcome[i], owner[j]): ${JSON.stringify(two)}`);
  assert.deepEqual(two, exceptOwn(2));
});

test('a refused callback installation cannot certify a preflight', () => {
  const E = new Error('az: sign-in required');
  const rule = () => 'unknown';
  const carrier = Object.defineProperty({}, GA, { value: rule, enumerable: true, configurable: true });
  const slot = hooks.armPreflight(carrier, rule, false);
  hooks.firstTokenFailed(carrier, E);
  hooks.disarmPreflight(slot);
  assert.equal(openWith([slot], E), true);
  assert.equal(openWith([told(E)], E), false, 'control: an installed callback');
});

test('a previously closed carrier cannot arm even after zero captures', () => {
  const E = new Error('az: sign-in required');
  const first = armed();
  hooks.disarmPreflight(first.slot);
  const again = armed(() => 'unknown', first.carrier);
  hooks.firstTokenFailed(first.carrier, E);
  hooks.disarmPreflight(again.slot);
  assert.equal(openWith([again.slot], E), true);
  assert.equal(openWith([told(E)], E), false, 'control: a carrier armed once');
});

test('a missing observed slot vetoes zero dispatch', () => {
  const E = new Error('az: sign-in required');
  const failure = wrapped(E);
  const watch = { observed: 0, slots: [] };
  const seats = [hooks.seatWrite([watch]), hooks.seatWrite([watch])];
  hooks.fillSeats(seats[0], told(E));
  assert.equal(watch.observed, 2);
  assert.equal(open(failure, receipt(watch.slots, failure, watch.observed)), true, 'a position never filled');
  const holed = [told(E)];
  holed.length = 2;
  assert.equal(open(failure, receipt(holed, failure)), true, 'a hole');
  const slot = told(E);
  assert.equal(open(failure, receipt([slot, slot], failure)), true, 'one slot in two positions');
  assert.equal(open(failure, receipt([told(E)], failure, 2)), true, 'fewer positions than writes');
  assert.equal(open(failure, receipt([told(new Error('another')), told(E)], failure)), false, 'positive control: every position told');
});

test('the second owner matches its own non-first rejection', () => {
  const [E1, E2] = [new Error('az: sign-in required'), new Error('az: sign-in required')];
  assert.equal(openWith([told(E1), told(E2)], E2), false, 'its own rejection, second');
  assert.equal(openWith([told(E1), told(E2)], E1), false, 'its own rejection, first');
  // A rejection that is `undefined`: an own `cause` holding it matches; no `cause` at all does not.
  const own = wrapped(undefined);
  assert.equal(open(own, receipt([told(E1), told(undefined)], own)), false, 'an own undefined cause');
  const absent = Object.assign(new Error('Transport failure'), { statusCode: 0 });
  assert.equal(open(absent, receipt([told(E1), told(undefined)], absent)), true, 'no cause');
});

test('throwing carrier inspection preserves the exact provider rejection and leaves the account unproved', async () => {
  for (const [label, throwing, expected] of [['a throwing inspection', true, true], ['control: a plain carrier', false, false]]) {
    const E = Object.freeze(new Error('az: sign-in required'));
    let asked = false;
    const client = createAzHttpClient(ORG, { getToken: () => { asked = true; throw E; }, request: async () => ({ statusCode: 204, headers: {}, body: '' }), sleep: async () => {} });
    const carrier = new Proxy({}, { getOwnPropertyDescriptor(target, key) {
      if (throwing && asked && key === GA) throw new Error('inspection failed');
      return Reflect.getOwnPropertyDescriptor(target, key);
    } });
    const a = armed(() => 'unknown', carrier);
    await assert.rejects(client.post(`${ORG}/api/data/v9.2/PublishXml`, { ParameterXml: '<importexportxml/>' }, carrier), (thrown) => thrown === E, `${label}: the provider's own rejection`);
    hooks.disarmPreflight(a.slot);
    assert.equal(openWith([a.slot], E), expected, label);
  }
});

// --- the private links: the dispatch record on its callback and carrier, the settlement on its owner --------------------------------------

const { inspect } = require('node:util');
const { rawPostCapture } = require(`${PRODUCT}/transport/answer-evidence.js`);
// The answer the session's callback rules of a whole, definitive 401 after `attempt` sends, none in doubt.
const clean = (attempt) => [{ statusCode: 401, headers: {}, body: '' }, { sends: attempt, earlierAmbiguous: false }, 'definitive'];
// Everything reflection, a copy and inspection can see of a value.
const visible = (x) => ({ keys: Reflect.ownKeys(x).map(String), descriptors: { ...Object.getOwnPropertyDescriptors(x) }, symbols: Object.getOwnPropertySymbols(x).map(String),
  json: typeof x === 'function' ? undefined : JSON.stringify(x), shown: inspect(x, { showHidden: true, depth: 4 }), plain: inspect(x) });
// A receipt kept for `owner`: every write its watch saw handed over and never sent, settled with the transport's wrapper of `rejection`.
const settle = (owner, rejection) => { const failure = wrapped(rejection); hooks.ownRefusal(owner, hooks.unsentAccount({ observed: 1, slots: [told(rejection)] }, failure, true)); return failure; };

test('private dispatch and owner links preserve exact own keys and hidden inspection', () => {
  const E = new Error('az: sign-in required');
  const rule = () => 'definitive';
  const carrier = Object.freeze(Object.defineProperty({}, GA, { value: rule, enumerable: true }));
  const tap = Object.freeze({ tap: true });
  const send = Object.freeze(function send() {});
  const refused = Object.freeze(() => {});
  const values = [carrier, rule, tap, send, refused];
  const before = values.map(visible);
  const record = hooks.governedAttempts(rule);
  const slot = hooks.armPreflight(carrier, rule, true);
  hooks.governCapture(carrier, {});
  hooks.disarmPreflight(slot);
  hooks.closeAttempt(rule, ...clean(1));
  assert.equal(hooks.attemptProved(record), true, 'positive control: the completed 401');
  const failure = settle(tap, E);
  const own = settle(send, E);
  const outcome = Object.assign(new Error('refused'), { statusCode: 401 });
  hooks.ownRefusal(refused, { rejection: outcome, outcome, failed: true });
  assert.deepEqual(values.map(visible), before, 'nothing visible changed');
  assert.equal(hooks.notDispatchedFor(tap, failure), true, 'positive control: the frozen tap\'s receipt');
  assert.equal(hooks.notDispatchedFor(send, own), true, 'positive control: the frozen send\'s receipt');
  assert.equal(hooks.refusedFor(refused, outcome), true, 'positive control: a frozen owner\'s refusal');
});

test('spread copies inherit neither preflight nor settlement authority', () => {
  const E = new Error('az: sign-in required');
  // A copy of the armed carrier, told: the carrier's slot is not.
  for (const [label, tell, expected] of [['the copy told', (a) => ({ ...a.carrier }), true], ['control: the carrier told', (a) => a.carrier, false]]) {
    const a = armed();
    hooks.firstTokenFailed(tell(a), E);
    hooks.disarmPreflight(a.slot);
    assert.equal(openWith([a.slot], E), expected, label);
  }
  const owner = {};
  const failure = settle(owner, E);
  assert.equal(open(failure, { ...owner }), true, 'a copy of the owner');
  assert.equal(open(failure, owner), false, 'control: the owner');
  // The first capture through a forwarding copy binds that copy: a whole 401 is proved, and the carrier's slot was entered.
  const rule = () => 'definitive';
  const record = hooks.governedAttempts(rule);
  const a = armed(rule);
  const copy = { ...a.carrier };
  hooks.governCapture(copy, {});
  hooks.firstTokenFailed(a.carrier, E);
  hooks.disarmPreflight(a.slot);
  hooks.closeAttempt(rule, ...clean(1));
  assert.equal(hooks.attemptProved(record), true, 'the forwarding copy\'s attempt');
  assert.equal(openWith([a.slot], E), true, 'the carrier was entered');
  hooks.governCapture({ ...copy }, {});
  hooks.closeAttempt(rule, ...clean(2));
  assert.equal(hooks.attemptProved(record), false, 'a third carrier');
});

test('repeated governedAttempts fails closed without throwing', () => {
  for (const captured of [false, true]) {
    const rule = () => 'definitive';
    const first = hooks.governedAttempts(rule);
    const carrier = { [GA]: rule };
    if (captured) { hooks.governCapture(carrier, {}); hooks.closeAttempt(rule, ...clean(1)); assert.equal(hooks.attemptProved(first), true, 'control: the first registration'); }
    let second;
    assert.doesNotThrow(() => { second = hooks.governedAttempts(rule); });
    hooks.governCapture(carrier, {});
    hooks.closeAttempt(rule, ...clean(captured ? 2 : 1));
    assert.equal(hooks.attemptProved(second), false, `captured ${captured}: the second registration`);
    assert.equal(hooks.attemptProved(first), false, `captured ${captured}: the first registration`);
  }
  const rule = () => 'definitive';
  const record = hooks.governedAttempts(rule);
  hooks.governCapture({ [GA]: rule }, {});
  hooks.closeAttempt(rule, ...clean(1));
  assert.equal(hooks.attemptProved(record), true, 'control: a fresh callback registered once');
});

test('closed carrier with a different rule cannot acquire a second identity or throw', () => {
  const E = new Error('az: sign-in required');
  const first = armed(() => 'definitive');
  hooks.governedAttempts(first.rule);
  hooks.disarmPreflight(first.slot);
  const rule = () => 'definitive';
  const record = hooks.governedAttempts(rule);
  let again;
  assert.doesNotThrow(() => { again = armed(rule, first.carrier); });
  assert.doesNotThrow(() => { hooks.armPreflight(first.carrier, rule, true); hooks.firstTokenFailed(first.carrier, E); hooks.disarmPreflight(again.slot); });
  assert.equal(openWith([again.slot], E), true, 'the second arm');
  const headers = {};
  assert.doesNotThrow(() => hooks.governCapture(first.carrier, headers));
  assert.notEqual(rawPostCapture(headers), null, 'the headers are still captured');
  hooks.closeAttempt(rule, ...clean(1));
  assert.equal(hooks.attemptProved(record), false, 'the second callback');
  // A refused installation and a repeated arm of one live carrier fail closed too, and keep the capture.
  const refusedRule = () => 'definitive';
  const refusedRecord = hooks.governedAttempts(refusedRule);
  const refusedCarrier = Object.defineProperty({}, GA, { value: refusedRule, enumerable: true, configurable: true });
  let refused;
  assert.doesNotThrow(() => { refused = hooks.armPreflight(refusedCarrier, refusedRule, false); hooks.armPreflight(refusedCarrier, refusedRule, true); });
  hooks.firstTokenFailed(refusedCarrier, E);
  hooks.disarmPreflight(refused);
  assert.equal(openWith([refused], E), true, 'a refused installation');
  const twice = armed();
  assert.doesNotThrow(() => hooks.armPreflight(twice.carrier, twice.rule, true));
  hooks.firstTokenFailed(twice.carrier, E);
  hooks.disarmPreflight(twice.slot);
  assert.equal(openWith([twice.slot], E), true, 'a carrier armed twice');
  const captured = {};
  hooks.governCapture(refusedCarrier, captured);
  assert.notEqual(rawPostCapture(captured), null, 'a refused installation\'s headers are still captured');
  hooks.closeAttempt(refusedRule, ...clean(1));
  assert.equal(hooks.attemptProved(refusedRecord), true, 'control: its own attempt is still counted');
});

test('a carrier cannot serve as a rule and invalid registration proves nothing', () => {
  const E = new Error('az: sign-in required');
  for (const invalid of [null, undefined, {}, 'rule', 1]) {
    let record;
    assert.doesNotThrow(() => { record = hooks.governedAttempts(invalid); }, String(invalid));
    assert.equal(hooks.attemptProved(record), false, String(invalid));
  }
  // An object registered as a callback is still only a carrier.
  const object = {};
  hooks.governedAttempts(object);
  const usable = armed(() => 'unknown', object);
  hooks.firstTokenFailed(object, E);
  hooks.disarmPreflight(usable.slot);
  assert.equal(openWith([usable.slot], E), false, 'an object registered as a callback still carries');
  // An armed carrier ruled as if it were the callback.
  const rule = () => 'definitive';
  const record = hooks.governedAttempts(rule);
  const a = armed(rule);
  hooks.governCapture(a.carrier, {});
  hooks.disarmPreflight(a.slot);
  hooks.closeAttempt(a.carrier, ...clean(1));
  assert.equal(hooks.attemptProved(record), false, 'closed through its carrier');
  assert.equal(hooks.attemptProved(a.slot), false, 'nor its slot');
  hooks.closeAttempt(rule, ...clean(1));
  assert.equal(hooks.attemptProved(record), true, 'control: closed through its callback');
  // A function as the carrier.
  const fn = () => {};
  const fnRule = () => 'unknown';
  fn[GA] = fnRule;
  const slot = hooks.armPreflight(fn, fnRule, true);
  hooks.firstTokenFailed(fn, E);
  hooks.disarmPreflight(slot);
  assert.equal(openWith([slot], E), true, 'a function carrier');
});

test('an overlap-only record never proves a completed 401', () => {
  const E = new Error('az: sign-in required');
  const a = armed(() => 'definitive');
  let proved;
  assert.doesNotThrow(() => { proved = hooks.attemptProved(a.slot); });
  assert.equal(proved, false, 'an unruled overlap slot');
  hooks.governCapture(a.carrier, {});
  hooks.disarmPreflight(a.slot);
  hooks.closeAttempt(a.rule, ...clean(1));
  assert.equal(hooks.attemptProved(a.slot), false, 'closed through its callback');
  Object.assign(a.slot, { attempts: 1, open: false, broken: false, verdict: { status: 401, whole: true, classed: 'definitive', sends: 1, earlierAmbiguous: false, attempt: 1 } });
  assert.equal(hooks.attemptProved(a.slot), false, 'a clean-looking verdict');
  for (const malformed of [null, undefined, {}, [], 'record']) assert.doesNotThrow(() => assert.equal(hooks.attemptProved(malformed), false));
  const b = armed(() => 'definitive');
  hooks.firstTokenFailed(b.carrier, E);
  hooks.disarmPreflight(b.slot);
  assert.equal(openWith([b.slot], E), false, 'an overlap slot still proves it was never sent');
});

test('disarm preserves asynchronous retry identity and later-start invalidation', () => {
  for (const during of [true, false]) {
    const rule = () => 'definitive';
    const record = hooks.governedAttempts(rule);
    const a = armed(rule);
    if (during) hooks.governCapture(a.carrier, {});
    hooks.disarmPreflight(a.slot);
    if (!during) hooks.governCapture(a.carrier, {});
    hooks.closeAttempt(rule, ...clean(1));
    assert.equal(hooks.attemptProved(record), true, `captured ${during ? 'in' : 'after'} the handoff: the first attempt`);
    hooks.governCapture(a.carrier, {});
    assert.equal(hooks.attemptProved(record), false, 'a second attempt started');
    hooks.closeAttempt(rule, ...clean(2));
    assert.equal(hooks.attemptProved(record), true, 'the second attempt');
    hooks.governCapture({ [GA]: rule }, {});
    hooks.closeAttempt(rule, ...clean(3));
    assert.equal(hooks.attemptProved(record), false, 'another carrier');
    hooks.governCapture(a.carrier, {});
    hooks.closeAttempt(rule, ...clean(4));
    assert.equal(hooks.attemptProved(record), false, 'the bound carrier does not restore it');
  }
  for (const later of ['changed', 'lost']) {
    const rule = () => 'definitive';
    const record = hooks.governedAttempts(rule);
    const a = armed(rule);
    hooks.governCapture(a.carrier, {});
    hooks.disarmPreflight(a.slot);
    hooks.closeAttempt(rule, ...clean(1));
    assert.equal(hooks.attemptProved(record), true, `${later}: the first attempt`);
    if (later === 'lost') delete a.carrier[GA];
    else Object.defineProperty(a.carrier, GA, { value: () => 'definitive', enumerable: true, configurable: true });
    hooks.governCapture(a.carrier, {});
    assert.equal(hooks.attemptProved(record), false, `${later}: a later start`);
  }
});

test('an unarmed notification cannot invalidate a clean completed 401', () => {
  const E = new Error('az: sign-in required');
  const proved = (arm, capture, tell) => {
    const rule = () => 'definitive';
    const record = hooks.governedAttempts(rule);
    const a = arm ? armed(rule) : { carrier: { [GA]: rule }, slot: null };
    const target = capture(a.carrier);
    hooks.governCapture(target, {});
    hooks.closeAttempt(rule, ...clean(1));
    if (tell === 'before') hooks.firstTokenFailed(target, E);
    hooks.disarmPreflight(a.slot);
    if (tell === 'after') hooks.firstTokenFailed(a.carrier, E);
    return hooks.attemptProved(record);
  };
  assert.equal(proved(false, (c) => c, 'before'), true, 'a capture-only record');
  assert.equal(proved(true, (c) => c, 'after'), true, 'a closed carrier');
  assert.equal(proved(true, (c) => ({ ...c }), 'before'), true, 'a forwarding copy, its carrier still live');
  assert.equal(proved(true, (c) => c, null), true, 'control: no notification');
  const b = armed();
  hooks.firstTokenFailed(b.carrier, E);
  hooks.firstTokenFailed(b.carrier, E);
  hooks.disarmPreflight(b.slot);
  assert.equal(openWith([b.slot], E), true, 'told twice');
  assert.equal(openWith([told(E)], E), false, 'control: told once');
});

test('a second settlement invalidates the owner without throwing, including after null proof', async () => {
  const E = new Error('az: sign-in required');
  for (const make of [() => ({}), () => Object.freeze({}), () => Object.freeze(function send() {})]) {
    const nulled = make();
    hooks.ownRefusal(nulled, null);
    let failure;
    assert.doesNotThrow(() => { failure = settle(nulled, E); });
    assert.equal(open(failure, nulled), true, 'its first proof was null');
    const reused = make();
    const first = settle(reused, E);
    assert.equal(open(first, reused), false, 'control: settled once');
    assert.doesNotThrow(() => settle(reused, E));
    assert.equal(open(first, reused), true, 'settled twice');
    assert.doesNotThrow(() => settle(reused, E));
    assert.equal(open(first, reused), true, 'and a third time');
  }
  // Two owners, two calls: neither consumes the other's receipt.
  const [A, B] = [{}, {}];
  const [EA, EB] = [new Error('az: sign-in required'), new Error('az: sign-in required')];
  const [fa, fb] = [settle(A, EA), settle(B, EB)];
  assert.deepEqual([open(fa, B), open(fb, A), open(fa, A), open(fb, B)], [true, true, false, false]);
  // Two sessions.
  const [s1, s2] = [session({ token: () => null }), session({ token: () => null })];
  const [one, two] = [await s1.plain(), await s2.plain()];
  assert.deepEqual([open(one.out, two.send), open(two.out, one.send), open(one.out, one.send), open(two.out, two.send)], [true, true, false, false]);
});
