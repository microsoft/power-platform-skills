'use strict'; // @test area=build layer=root kind=behaviour
// The first publish of a new app that loses a SQL deadlock. The deadlock rolls one statement back and a publish does several things, so the app may be live, whole or in part. Whatever comes
// later, the build never removes it, and it goes on with the SAME app: it publishes it again only while everything saved is as its create sent it, and sends no part of it again. What it finds
// live is one of three: all of it (it goes on), a part of it, which nobody can tell from a part somebody took out (it keeps the app, sends nothing and says what to check), or an edit (kept).
//
// Over the real vendored SDK, the plugin's own HTTP client and the stateful fake: what the service did of the publish is carried out there, whatever it answered.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { DEADLOCK, ORDER, SHAPES, environment, build, publishesSince, scopes, sendsInARow, cut } = require('../helpers/publish-once-env.js');
const { kitchenSinkSpec } = require('../helpers/lifecycle-harness.js');
const { world, creates, publishesApp, publish, mapsOf, appRow, membersOf, settingNamed, addSetting, send, finished, refusedBy, sentFile, liveUnconfirmed, edits } = require('../helpers/unfinished-app-build.js');

const REFUSED = () => ({ statusCode: 400, headers: {}, body: JSON.stringify({ error: { code: '0x80040203', message: 'Invalid argument.' } }) });
const LOST = () => { throw cut(); };
const LATER = '2026-10-01T02:00:00Z'; // than anything the build made or published
const ACCEPTED = () => ({ statusCode: 204, headers: {}, body: '' });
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
async function firstBuild(answers, { did = NOTHING, then = async () => {}, spec, ...options } = {}) {
  const w = world();
  const left = [...answers];
  const ids = new Set();
  let own = false;
  let from = null;
  const seen = [];
  const run = await w.run(spec, {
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

// The list of what builds created (the solution's creation record) goes by the answer of a create, and this create was answered: only its publish was lost.
test('a new app whose first publish lost a deadlock is in the list of what the build created, once, and so are its tables, under that app', async () => {
  const entriesOf = (w) => w.env.org.creationRecords().flatMap((row) => JSON.parse(Buffer.from(row.content, 'base64').toString('utf8')).entries);
  const control = world();
  await control.run(undefined, UNATTENDED);
  const first = await firstBuild([DEADLOCK]);
  const entries = entriesOf(first.w);
  assert.deepEqual(entries.map((e) => [e.kind, e.name]).sort(), entriesOf(control).map((e) => [e.kind, e.name]).sort());
  assert.deepEqual(entries.filter((e) => e.kind === 'app').map((e) => e.id), [first.id]);
  assert.ok(entries.every((e) => e.app === first.id));
});

// An app without pages has its whole navigation from its create, so a build that created it writes it no more; one that found it does. Measured live: after a deadlock the same build took the app
// it had just finished for one it had found, and wrote the navigation, added the components and published the app once more.
const pageless = (edit = () => {}) => {
  const spec = kitchenSinkSpec();
  delete spec.pages;
  const group = spec.appShell.areas[0].groups[0];
  group.subAreas = group.subAreas.filter((sub) => !sub.page);
  edit(spec, group.subAreas);
  return spec;
};
const ofTheApp = (run) => run.attempted.slice(run.attempted.findIndex(publishesApp) + 1).filter((r) => r.method !== 'GET' && (publishesApp(r) || /^\/(?:sitemaps|appsettings|AddAppComponents|appmodules|\$batch)/.test(r.where))).map((r) => `${r.method} ${r.where.split(/[?(]/)[0]}`);
test('an app without pages that this build created and finished is left as its create leaves it: the same writes and publishes of it follow as in a build with no deadlock', async () => {
  const control = world();
  const run = await control.run(pageless(), UNATTENDED);
  const live = liveApp(control, control.apps()[0][0]);
  assert.ok(ofTheApp(run).includes('POST /PublishXml'));
  for (const did of [NOTHING, ALL]) {
    const first = await firstBuild([DEADLOCK], { did, spec: pageless() });
    finished(first.run, first.w, first.id);
    assert.deepEqual(liveApp(first.w, first.id), live, did);
    // One publish more: the build's second one where nothing was live, and where all of it was, the one this case makes in the deadlock's place.
    assert.deepEqual(ofTheApp(first.run), ['POST /PublishXml', ...ofTheApp(run)], did);
  }
});

test('the navigation of an app without pages is written all the same where the app is not as this spec\u2019s create sent it: one somebody changed, with --allow-destructive, and one an earlier run created', async () => {
  const first = await firstBuild([DEADLOCK], { spec: pageless(), allowDestructive: true, then: edits['its navigation was changed'] });
  finished(first.run, first.w, first.id);
  assert.ok(liveApp(first.w, first.id).navigation[0].includes('Title="Tasks"'));
  const stopped = await firstBuild([DEADLOCK], { spec: pageless(), sleep: async () => { throw new Error('ended while it waited to run again'); } });
  const renamed = pageless((_, subAreas) => { subAreas.find((sub) => sub.entity === 'contoso_task').title = 'To do'; });
  finished(await stopped.w.run(renamed, UNATTENDED), stopped.w, stopped.id);
  assert.ok(liveApp(stopped.w, stopped.id).navigation[0].includes('Title="To do"'));
});

for (const did of ['the app without its settings', 'the app without its navigation and settings']) {
  test(`a new app whose first publish lost a deadlock and left ${did}: the build stops, keeps it and sends nothing; published by a person, the same command goes on`, async () => {
    const first = await firstBuild([DEADLOCK], { did });
    assert.ok(first.run.halt, 'the build stopped');
    kept(first);
    const says = /is live, but not all of it: its (?:navigation and )?settings are saved and not in the published app\. .*so the build does not publish it again, and the app was kept\. Open the app in Power Apps, check it and publish it there\. Then run the same command again: it goes on with that app\./;
    assert.match(first.run.halt.message, says);
    assert.doesNotMatch(first.run.halt.message, /--allow-destructive/);
    assert.deepEqual(first.after.filter((r) => publishesApp(r) || (r.method !== 'GET' && /appmodules|sitemaps|appsettings|AppComponents/.test(r.where))), [], 'nothing of the app is sent again');
    const again = await first.w.run(undefined, UNATTENDED);
    assert.match(refusedBy(again).message, says);
    assert.deepEqual(writes(again.sent), [], 'and nothing at all by the next run');
    // Off (the general approval to overwrite taken for this too): the app is published, and nobody looked at it.
    for (const options of [{ ...UNATTENDED, allowDestructive: true }, {}, { allowDestructive: true }]) {
      const approved = await first.w.run(undefined, options);
      assert.match(refusedBy(approved).message, says, JSON.stringify(options));
      assert.deepEqual(writes(approved.sent), [], JSON.stringify(options));
    }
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

// The service gives a new app settings of its own, which no create sends, and the navigation has switches beside its entries. Off (only what was sent compared): each goes live.
for (const [what, told, edit] of [
  ['a setting the service made', 'its settings were changed', (w, id) => send(w, 'PATCH', `/appsettings(${settingNamed(w, id, 'AppChannel').id})`, { value: '2' })],
  ['a setting the spec declares', 'its settings were changed', (w, id) => addSetting(w, id, 'NewLookAlwaysOn', 'true')],
  ['a setting the app did not have', 'its settings were changed', async (w, id) => {
    const definition = '66666666-0000-4000-8000-000000000006';
    w.env.org.rowsOf('settingdefinitions').set(definition, { id: definition, data: { settingdefinitionid: definition, uniquename: 'contoso_Mine' } });
    await addSetting(w, id, 'contoso_Mine', 'true');
    settingNamed(w, id, 'contoso_Mine').data.createdon = settingNamed(w, id, 'contoso_Mine').data.modifiedon = LATER;
  }],
  ['a switch of its navigation', 'its navigation was changed', async (w) => { const [map] = mapsOf(w); map.published.showhome = true; map.data.showhome = false; }],
  ['its navigation style', 'its navigation style or form factor was changed', (w, id) => send(w, 'PATCH', `/appmodules(${id})`, { navigationtype: 1 })],
]) {
  test(`${what}, edited after the first publish lost a deadlock and before the app is looked at, does not go live: the build stops and keeps it`, async () => {
    const first = await firstBuild([DEADLOCK], { then: edit });
    kept(first);
    assert.ok(first.run.halt, 'the build stopped');
    assert.ok(first.run.halt.message.includes(told), first.run.halt.message);
    assert.equal(first.after.filter(publishesApp).length, 0, 'it is not put live');
    assert.equal(appRow(first.w, first.id).published, null);
    assert.ok(refusedBy(await first.w.run(undefined, UNATTENDED)).message.includes(told));
  });
}

// Off (an accepted publish taken for a whole one): the record is dropped, the build fails at its pages, and the next run asks about an app of somebody's.
test('a second publish that is accepted and leaves the navigation out: the record stays, and the build says what to check', async () => {
  const w = world();
  let [id, met] = [null, 0];
  const run = await w.run(undefined, { ...UNATTENDED, stop: { times: 2, when: publishesApp, how: async () => {
    met += 1;
    if (met === 1) { [[id]] = w.apps(); return DEADLOCK(); }
    await publish(w, id);
    mapsOf(w)[0].published = null;
    return ACCEPTED();
  } } });
  const says = /is live, but not all of it: its navigation is saved and not in the published app\./;
  assert.match(refusedBy(run).message, says);
  assert.equal(fs.existsSync(sentFile(w, id)), true);
  assert.equal(run.attempted.filter(publishesApp).length, 3, 'two by the build and the one this case makes: it is not published over what nobody looked at');
  assert.match(refusedBy(await w.run(undefined, UNATTENDED)).message, says);
  await publish(w, id);
  whole(await w.run(undefined, UNATTENDED), w, id);
});

// Somebody saves between the publish and its answer: what went live is as it was compared, and the edit is saved alone. Off (only a missing part looked for): the record is dropped, and a later publish
// of this build puts the edit live.
for (const [what, edit] of [
  ['a setting the service made', (w, id) => send(w, 'PATCH', `/appsettings(${settingNamed(w, id, 'AppChannel').id})`, { value: '2' })],
  ['an entry of its navigation', edits['its navigation was changed']],
  ['its name', edits['its name was changed']],
]) {
  test(`${what}, saved after the second publish ran and before it was answered, does not go live: the build stops before any later write, and the next run asks`, async () => {
    const w = world();
    let [id, met, live] = [null, 0, null];
    const run = await w.run(undefined, { ...UNATTENDED, stop: { times: 2, when: publishesApp, how: async () => {
      met += 1;
      if (met === 1) { [[id]] = w.apps(); return DEADLOCK(); }
      await publish(w, id);
      live = JSON.stringify(liveApp(w, id));
      await edit(w, id);
      return ACCEPTED();
    } } });
    assert.equal(run.halt && run.halt.code, 'app-name-taken', run.halt ? run.halt.message : 'the build went on');
    assert.match(run.halt.message, /was changed as the build was writing it\. That was kept\. Run the same command again: it is then an app that exists/);
    assert.equal(JSON.stringify(liveApp(w, id)), live, 'the edit is not live');
    assert.equal(writes(run.attempted.slice(run.attempted.findLastIndex(publishesApp) + 1)).filter((r) => /appsettings|sitemaps|appmodule|AppComponents/.test(r.where + r.xml)).length, 1, 'nothing of the app is written after that publish but this case\u2019s edit');
    assert.equal(fs.existsSync(sentFile(w, id)), true);
    assert.match(refusedBy(await w.run(undefined, UNATTENDED)).message, /since then its .* changed\).*--allow-destructive/);
    assert.equal(JSON.stringify(liveApp(w, id)), live);
  });
}

test('a second publish that is accepted and not seen: the build stops, keeps the app and its record, and the same command finishes it', async () => {
  const first = await firstBuild([DEADLOCK, ACCEPTED]);
  kept(first);
  assert.match(first.run.halt.message, /was accepted, and the app cannot be seen as published\. The app may already be live, whole or in part, so it was kept\. Once the cause is cleared, run the same command again: it goes on with that app\./);
  assert.equal(fs.existsSync(sentFile(first.w, first.id)), true);
  whole(await first.w.run(undefined, UNATTENDED), first.w, first.id);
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

// A setting taken out of a live app and put back is saved as it was sent and has no published copy, as after a publish that stopped half-way (live-verified). Off (its time of making not read): the
// build would say that it cannot be told.
test('a setting somebody took out of the live app and put back is told from one the publish left out: it is an edit, and is asked about as one', async () => {
  const { w, id } = await liveUnconfirmed();
  const { value } = settingNamed(w, id, SETTING).data;
  await send(w, 'DELETE', `/appsettings(${settingNamed(w, id, SETTING).id})`);
  await publish(w, id);
  await addSetting(w, id, SETTING, value);
  settingNamed(w, id, SETTING).data.createdon = settingNamed(w, id, SETTING).data.modifiedon = LATER;
  assert.match(refusedBy(await w.run(undefined, UNATTENDED)).message, /since then its settings were changed\).*--allow-destructive/);
  finished(await w.run(undefined, { ...UNATTENDED, allowDestructive: true }), w, id);
});

// The plugin's own publishes, of the tables and of an app that is live already, are sent again by its HTTP client when they lose a deadlock. What a refusal after that means is not decided anew here:
// the build goes on or stops as it does for that refusal alone. Off (the deadlock counted against it): a build stops that went on before.
const AFTER = {
  'is refused': REFUSED,
  'is refused in plain text': () => ({ statusCode: 403, headers: {}, body: 'Forbidden' }),
};
for (const which of ['plainTables', 'pinnedApp']) {
  for (const [what, answer] of Object.entries(AFTER)) {
    test(`the ${which === 'plainTables' ? 'publish of the tables before the app' : 'app\u2019s publish after its tables are pinned'} loses a deadlock and then ${what}: the build ends as for that refusal alone`, async () => {
      const ends = [];
      for (const answers of [[answer], [DEADLOCK, answer]]) {
        const env = environment();
        let sends = 0;
        const mark = env.arm({ at: ORDER[which], every: true, answer: async () => answers[Math.min(sends++, answers.length - 1)]() });
        const run = await build(env);
        const sent = publishesSince(env, mark);
        assert.match(scopes(sent[ORDER[which]].xml), SHAPES[which]);
        assert.equal(sendsInARow(sent, ORDER[which]), answers.length);
        ends.push([run.halt ? run.halt.code : run.out.result.ok, sent.slice(ORDER[which] + answers.length).map((r) => scopes(r.xml))]);
      }
      assert.deepEqual(ends[1], ends[0]);
    });
  }
}
