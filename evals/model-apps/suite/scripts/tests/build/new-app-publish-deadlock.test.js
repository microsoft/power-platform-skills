'use strict'; // @test area=build layer=root kind=behaviour
// The first publish of a new app that loses a SQL deadlock. The deadlock rolls one statement back and a publish does several things, so the app may be live, whole or in part. Whatever comes
// later, the build never removes it, and it goes on with the SAME app: it publishes it again only while everything saved is as its create sent it, and sends no part of it again. What it finds
// live is one of three: all of it (it goes on), a part of it, which nobody can tell from a part somebody took out (it keeps the app, sends nothing and says what to check), or an edit (kept).
//
// Over the real vendored SDK, the plugin's own HTTP client and the stateful fake: what the service did of the publish is carried out there, whatever it answered.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DEADLOCK, ORDER, SHAPES, environment, build, publishesSince, scopes, sendsInARow, cut } = require('../helpers/publish-once-env.js');
const { world, creates, publishesApp, publish, mapsOf, appRow, membersOf, settingNamed, send, finished, refusedBy } = require('../helpers/unfinished-app-build.js');

const REFUSED = () => ({ statusCode: 400, headers: {}, body: JSON.stringify({ error: { code: '0x80040203', message: 'Invalid argument.' } }) });
const LOST = () => { throw cut(); };
const UNATTENDED = { nonInteractive: true };
const SETTING = 'HeaderAndNavigationRefresh'; // the one setting this create sends
const asPublished = (row) => { row.published = { ...row.data }; };
const NOTHING = 'nothing of it', ALL = 'all of it';
const DID = {
  [NOTHING]: async () => {},
  [ALL]: (w, id) => publish(w, id),
  // The create of a navigation publishes it by itself (live-verified, see the fake), so a half-done publish leaves an app without its settings. The other is one nobody has seen.
  'the app without its settings': async (w, id) => asPublished(appRow(w, id)),
  'the app without its navigation and settings': async (w, id) => { asPublished(appRow(w, id)); mapsOf(w)[0].published = null; },
};

/** What people who open the app get, without ids: a flag that says "published" says nothing of the navigation, the settings or what the app holds. */
function liveApp(w, id) {
  const rows = (set) => [...w.env.org.rowsOf(set).values()];
  const plain = (value) => String(value).replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '<id>');
  const count = (list) => Object.fromEntries([...new Set(list)].sort().map((x) => [x, list.filter((y) => y === x).length]));
  const { published } = appRow(w, id);
  return {
    app: published && [published.name, published.description, published.uniquename],
    navigation: mapsOf(w).map((map) => map.published && plain(map.published.sitemapxml)),
    settings: rows('appsettings').filter((row) => row.data._parentappmoduleid_value === id).map((row) => `${rows('settingdefinitions').find((d) => d.id === row.data._settingdefinitionid_value).data.uniquename}=${row.published && row.published.value}`).sort(),
    components: count(membersOf(w, id).map((c) => c.data.componenttype)),
    solution: count(rows('solutioncomponents').map((c) => c.data.componenttype)),
  };
}
/** The parts of the app a run sent from its first publish of it on: its navigation as a new one, its settings, its components, its roles. Later steps of a build send some, always the same. */
const partsSent = (run) => run.attempted.slice(run.attempted.findIndex(publishesApp) + 1).filter((r) => r.method !== 'GET' && /^\/(?:sitemaps(?:\?|$)|appsettings|AddAppComponents|appmodules\([^)]*\)\/appmoduleroles)/.test(r.where)).map((r) => `${r.method} ${r.where.split(/[?(]/)[0]}`).sort();
let healthy = null;
test.before(async () => {
  const w = world();
  const run = await w.run(undefined, UNATTENDED);
  healthy = { live: liveApp(w, w.apps()[0][0]), parts: partsSent(run) };
  assert.ok(healthy.live.navigation[0] && healthy.live.settings.some((s) => s.startsWith(SETTING)) && !JSON.stringify(healthy.live).includes('undefined'), 'a healthy build publishes its navigation and settings');
});
/** Finished as a build nobody interrupted: the same app, whole and live. */
const whole = (run, w, id) => { finished(run, w, id); assert.deepEqual(liveApp(w, id), healthy.live); };

/**
 * An unattended first build whose app publishes are answered by `answers` in turn, then as the service does. `did`: what the first had published when it answered; `then`: done right after it.
 * `after`: what the build sent from that answer on.
 */
async function firstBuild(answers, { did = NOTHING, then = async () => {}, ...options } = {}) {
  const w = world();
  const left = [...answers];
  const ids = new Set();
  let own = false;
  let from = null;
  const seen = [];
  const run = await w.run(undefined, {
    ...UNATTENDED, ...options,
    stop: {
      when: (r) => { if (!own) seen.push(r); return !own && publishesApp(r); }, times: answers.length,
      how: async () => {
        const [[id]] = w.apps();
        if (from === null) { own = true; await DID[did](w, id); await then(w, id); own = false; from = seen.length; }
        ids.add(id);
        return left.shift()();
      },
    },
  });
  return { w, run, id: [...ids][0], apps: ids.size, made: run.attempted.filter(creates('appmodules')).length, after: run.attempted.slice(run.attempted.findIndex(publishesApp) + 1) };
}
const kept = ({ w, id, apps, made }) => assert.deepEqual([w.apps().map(([x]) => x), mapsOf(w).length, apps, made], [[id], 1, 1, 1], 'the app and its navigation are there, and no other was made');
const writes = (list) => list.filter((r) => r.method !== 'GET' && !/^\/(?:WhoAmI|Retrieve)/.test(r.where));

for (const did of [NOTHING, ALL]) {
  test(`a new app whose first publish lost a deadlock is finished by the same build as the same app, where the service had published ${did}`, async () => {
    const first = await firstBuild([DEADLOCK], { did });
    whole(first.run, first.w, first.id);
    kept(first);
    assert.deepEqual(partsSent(first.run), healthy.parts, 'no part of the app is sent again');
  });
}

for (const did of ['the app without its settings', 'the app without its navigation and settings']) {
  test(`a new app whose first publish lost a deadlock and left ${did}: the build stops, keeps it and sends nothing; published by a person, the same command goes on`, async () => {
    const first = await firstBuild([DEADLOCK], { did });
    assert.ok(first.run.halt, 'the build stopped');
    kept(first);
    const says = /is live, but not all of it: its (?:navigation and )?settings are saved and not in the published app\. .*nothing was sent and the app was kept\. Open the app in Power Apps, check it and publish it there\. Then run the same command again: it goes on with that app\./;
    assert.match(first.run.halt.message, says);
    assert.doesNotMatch(first.run.halt.message, /--allow-destructive/);
    assert.deepEqual(first.after.filter((r) => publishesApp(r) || (r.method !== 'GET' && /appmodules|sitemaps|appsettings|AppComponents/.test(r.where))), [], 'nothing of the app is sent again');
    const again = await first.w.run(undefined, UNATTENDED);
    assert.match(refusedBy(again).message, says);
    assert.deepEqual(writes(again.sent), [], 'and nothing at all by the next run');
    await publish(first.w, first.id);
    whole(await first.w.run(undefined, UNATTENDED), first.w, first.id);
  });
}

test('a setting somebody saved after the first publish lost a deadlock is not written back: the build stops, keeps app and edit, and the next run asks', async () => {
  const edit = (w, id) => send(w, 'PATCH', `/appsettings(${settingNamed(w, id, SETTING).id})`, { value: '0' });
  const first = await firstBuild([DEADLOCK], { then: edit });
  kept(first);
  assert.match(first.run.halt.message, /is no longer as it left it: its settings were changed\. That was kept\./);
  assert.equal(first.after.filter(publishesApp).length, 0, 'it is not put live');
  assert.equal(settingNamed(first.w, first.id, SETTING).data.value, '0');
  assert.match(refusedBy(await first.w.run(undefined, UNATTENDED)).message, /since then its settings were changed\).*--allow-destructive/);
  assert.equal(settingNamed(first.w, first.id, SETTING).data.value, '0');
});

const addView = async (w, id) => {
  const held = membersOf(w, id).map((c) => c.data.objectid);
  const view = [...w.env.org.rowsOf('savedqueries').keys()].find((x) => !held.includes(x));
  await send(w, 'POST', '/AddAppComponents', { AppId: id, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.savedquery', savedqueryid: view }] });
  return view;
};
test('a view somebody added to the app after the first publish lost a deadlock is not published: the build stops and keeps it', async () => {
  const first = await firstBuild([DEADLOCK], { then: addView });
  kept(first);
  assert.match(first.run.halt.message, /a component was added to it\. That was kept\./);
  assert.equal(first.after.filter(publishesApp).length, 0);
});

// What stays open: Dataverse gives an app that was never published no version, so nothing can refuse an edit saved between the last comparison and the publish. It is not lost; it goes live early.
test('a view somebody adds to the app after the last comparison is not taken out by the publish: it goes live with it', async () => {
  const w = world();
  let [id, view, met] = [null, null, 0];
  const run = await w.run(undefined, { ...UNATTENDED, stop: { times: 2, when: publishesApp, how: async () => {
    met += 1;
    if (met === 1) { [[id]] = w.apps(); return DEADLOCK(); }
    view = await addView(w, id);
    await publish(w, id);
    return { statusCode: 204, headers: {}, body: '' };
  } } });
  assert.equal(run.out && run.out.result.ok, true, refusedBy(run).message);
  assert.ok(membersOf(w, id).some((c) => c.data.objectid === view));
});

for (const [then, answers, did] of [
  ['the next one is refused', [DEADLOCK, REFUSED], NOTHING],
  ['the answer of the next one is lost', [DEADLOCK, LOST], NOTHING],
  ['every one after it does too', [DEADLOCK, DEADLOCK, DEADLOCK, DEADLOCK], NOTHING],
]) {
  test(`a new app whose first publish lost a deadlock is kept when ${then}, and the same command finishes it`, async () => {
    const first = await firstBuild(answers, { did });
    assert.ok(first.run.halt, 'the build stopped');
    kept(first);
    assert.doesNotMatch(first.run.halt.message, /was removed|refused before anything of it was applied|remove it in the maker portal|partial app/);
    assert.match(first.run.halt.message, answers.includes(LOST) ? /may still take effect/ : /The app may already be live, whole or in part, so it was kept\. Once the cause is cleared, run the same command again: it goes on with that app\./);
    whole(await first.w.run(undefined, UNATTENDED), first.w, first.id);
  });
}

test('a first publish that lost a deadlock and had published all of it: after a restart the same command goes on without asking, and publishes no part of it to find out', async () => {
  const first = await firstBuild([DEADLOCK], { did: ALL, sleep: async () => { throw new Error('ended while it waited to run again'); } });
  assert.match(first.run.halt.message, /ended while it waited/);
  kept(first);
  whole(await first.w.run(undefined, UNATTENDED), first.w, first.id);
});

test('control: a new app whose first publish is refused outright was never live, and is removed as before', async () => {
  const { w, run, made } = await firstBuild([REFUSED]);
  assert.match(run.halt.message, /was removed/);
  assert.deepEqual([w.apps(), mapsOf(w).length, made], [[], 0, 1]);
});

// The plugin's own publishes are sent again by its HTTP client when they lose a deadlock. Off (the last answer read alone): the refusal counts for both, and the build goes on as if nothing were live.
for (const which of ['plainTables', 'pinnedApp']) {
  test(`the ${which === 'plainTables' ? 'publish of the tables before the app' : 'app\u2019s publish after its tables are pinned'}, refused after it lost a deadlock, stops the build owed: the first send may have published`, async () => {
    const env = environment();
    let sends = 0;
    const mark = env.arm({ at: ORDER[which], every: true, answer: async () => { sends += 1; return sends === 1 ? DEADLOCK() : REFUSED(); } });
    const run = await build(env);
    const sent = publishesSince(env, mark);
    assert.match(scopes(sent[ORDER[which]].xml), SHAPES[which]);
    assert.equal(run.halt && run.halt.code, 'publish-owed', run.halt && run.halt.message);
    assert.equal(sendsInARow(sent, ORDER[which]), 2, 'sent again once, for the deadlock, and never after the refusal');
  });
}
