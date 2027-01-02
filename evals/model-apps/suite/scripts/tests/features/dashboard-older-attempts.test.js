'use strict'; // @test area=features layer=root kind=behaviour
// A declared dashboard whose create an earlier release recorded and could not finish, gone on with by this one. What the releases left is recorded from them
// (record-older-dashboard-attempts.js), with what the next build of 2.31.1 does then. Releases 2.21.0 to 2.31.1 plan a dashboard with the caption of a new tile in
// every installed language and do not say which language the proof is in; this one plans otherwise, and a build goes on only with the plan that was recorded. So the
// attempt is planned again as its release planned it, or it would be refused on every build from then on.
const test = require('node:test');
const { mock } = test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { ORIGIN, createManagedWire, sdkOver } = require('../helpers/managed-wire.js');
const { KEY, CASES, specOf, platformOf, languagesOf, contentWrites, replay, requestLine, LATER_MS } = require('../helpers/older-dashboard-attempts.js');
const owed = require('../helpers/owed-dashboards.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');

// Later than the recording by as much as the recorder let its own next build be (older-dashboard-attempts.js LATER_MS), however new the fixture is.
mock.timers.enable({ apis: ['Date'], now: Date.now() + LATER_MS });

const RECORDED = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'older-dashboard-attempts.json.gz'))));

async function goOn(left, { languages, more, authorize }, { unreadable = false } = {}) {
  const dir = makeTempDir('older-attempt-');
  for (const [name, text] of Object.entries(left.files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const wire = createManagedWire({ platform: platformOf(languages) });
  await replay(wire, left.writes);
  const build = async (can = !unreadable) => {
    const at = wire.log.length;
    const barrier = createPublicationBarrier();
    const sendObserver = createAttemptSendObserver();
    const { sdk } = await sdkOver(wire, { barrier, observer: sendObserver, workspaceDir: dir });
    let stop = null;
    try {
      await runSdkBuild(specOf(more), { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {}, phases: ['dashboards'], publicationBarrier: barrier, sendObserver, publicationSettle: { sleep: async () => {} }, provisionedLanguages: async () => { if (!can) throw new Error('not now'); return languagesOf(languages); }, ...authorize });
    } catch (e) { stop = String(e.message).split('\n')[0]; }
    return { stop, log: wire.log.slice(at) };
  };
  const group = () => openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: specOf().app.uniqueName, solutionUniqueName: specOf().solution.uniqueName }).readGroup('dashboard', KEY);
  return { wire, build, group };
}

for (const [release, cases] of Object.entries(RECORDED)) {
  for (const [name, c] of Object.entries(CASES)) {
    const left = cases[name];
    // Deleted since, with the workspace copy still there: 2.31.1 could not go on (left.next.stop), this release makes the dashboard anew.
    if (c.gone && !c.discarded) {
      test(`${release}, ${name}: 2.31.1 stops, and this release makes it anew under an id of its own`, async () => {
        assert.match(left.next.stop, /dashboard-rejected/);
        const env = await goOn(left, c);
        const gone = env.group().pending.root.id;
        const { stop, log } = await env.build();
        assert.deepEqual([stop, contentWrites(log).map(requestLine)], [null, ['POST systemforms']]);
        assert.notEqual(env.group().committed.root.id, gone);
        const again = await env.build();
        assert.deepEqual([again.stop, contentWrites(again.log)], [null, []]);
      });
      continue;
    }
    test(`${release}, ${name}: this release does with it what 2.31.1 does`, async () => {
      const env = await goOn(left, c);
      const { stop, log } = await env.build();
      assert.equal(stop, left.next.stop);
      assert.deepEqual(log.map(requestLine), left.next.requests);
      assert.deepEqual(contentWrites(log), left.next.writes);
      if (stop) return;
      assert.ok(env.group().committed && !env.group().pending, 'the dashboard is proved and nothing of the attempt is left');
      const again = await env.build();
      assert.deepEqual([again.stop, contentWrites(again.log)], [null, []], 'and the next build leaves it alone');
    });
  }
}

test('with the installed languages unreadable a recorded create is not sent in fewer languages than planned: the build stops, and the next one sends it', async () => {
  const name = 'the create was refused before it started, two languages';
  const env = await goOn(RECORDED['2.31.1'][name], CASES[name], { unreadable: true });
  const { stop, log } = await env.build();
  assert.match(stop, /languages of the environment could not be read/);
  assert.deepEqual(contentWrites(log), []);
  const next = await env.build(true);
  assert.equal(next.stop, null);
  assert.deepEqual(contentWrites(next.log), [RECORDED['2.31.1'][name].sent]);
});

// --- a publish 2.31.1 left owed ---------------------------------------------------------------------------------------------------------------------------------

// The debts are the release's own (helpers/owed-dashboards.js). Such a proof names no language, and need not be of the row the debt was made of, so what is owed is
// known by its recorded hash alone, compared as that release compares it: paid when the saved row is what is owed, and only then is the dashboard proved in one
// language. Anything else stops before anything is bound or sent.
const OWED = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'owed-dashboards.json.gz'))));
const { GERMAN, ENGLISH } = owed;

function inDebt(name) {
  const left = OWED[name];
  const dir = makeTempDir('owed-dashboard-');
  for (const [file, text] of Object.entries(left.files)) fs.writeFileSync(path.join(dir, file), text);
  const { wire, account } = owed.environment(left);
  const dashboard = owed.dashboardOf('Plan');
  const group = () => openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: 'contoso_tafel', solutionUniqueName: 'ContosoTafel' }).readGroup('dashboard', owed.KEY).committed;
  const [id] = left.saved.map((r) => r.formid).filter((formid) => formid === group().root.id);
  const build = async (as = ENGLISH) => {
    const barrier = createPublicationBarrier();
    const sendObserver = createAttemptSendObserver();
    const { sdk } = await sdkOver(wire, { barrier, observer: sendObserver, languageCode: as });
    const at = wire.log.length;
    let stop = null;
    try {
      await runSdkBuild(owed.specOf(dashboard), { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {}, phases: ['dashboards'], publicationBarrier: barrier, sendObserver, publicationSettle: { sleep: async () => {} }, provisionedLanguages: async () => owed.LANGUAGES });
    } catch (e) { stop = String(e.message).split('\n')[0]; }
    return { stop, sent: owed.sentOf(wire.log.slice(at)) };
  };
  const live = () => [...wire.published.get(id).formxml.matchAll(/<label description="([^"]+)" languagecode="(\d+)"/g)].map((m) => `${m[2]} ${m[1]}`).sort();
  const draft = (lcid, text) => { const row = wire.saved.get(id); row.formxml = owed.captioned(row.formxml, lcid, text); };
  const caption = (lcid, text) => { const row = wire.saved.get(id); row.formxml = row.formxml.replace(/(<cell\b[^>]*><labels>(?:<label [^>]*\/>)*)/, `$1<label description="${text}" languagecode="${lcid}" />`); };
  const onPublish = (heard) => wire.script((e) => { if (e.path === 'PublishXml') heard(); return false; }, {});
  const publishInMaker = () => wire.request({ method: 'POST', url: `${ORIGIN}/api/data/v9.2/PublishXml`, headers: {}, body: JSON.stringify({ ParameterXml: `<importexportxml><dashboards><dashboard>${id}</dashboard></dashboards></importexportxml>` }) });
  // Two builds in a row that stop with these words, send nothing and leave the record as it is.
  const stops = async (words, as) => {
    const before = group();
    assert.deepEqual([before.proofSchema, before.publication.state], ['dashboard-v1', 'owed']);
    const was = live();
    for (const which of ['the first', 'the next']) {
      const { stop, sent } = await build(as);
      assert.match(String(stop), words, which);
      assert.deepEqual([sent, group(), live()], [[], before, was], which);
    }
  };
  return { dashboard, account, group, build, live, draft, caption, onPublish, publishInMaker, stops, id, next: left.next };
}
const DECLARED = { 'the spec unchanged': () => {}, 'the id of the dashboard added to the spec': (d) => { d.dashboard.dashboardId = d.id; } };
const NOT_SHOWN = /left, and this account is not shown its published text in language 1031, .* Run the build once as a user who reads language 1031/;
const CHANGED = /left, and what is saved now does not read as what that version was to publish, .* In the maker, publish the dashboard if what is saved should be kept, or undo the change there and save, then run the build again/;

for (const [declared, redeclare] of Object.entries(DECLARED)) {
  for (const [name, captions] of [['an English name', ['1031 Karte', '1033 Plan']], ['a German name, English the same on both layers', ['1031 Plan', '1033 Plan']]]) {
    test(`what 2.31.1 left owed (${name}) of a dashboard nobody touched since is paid in one go, as by that release, and the spec is settled after it: ${declared}`, async () => {
      const d = inDebt(name);
      redeclare(d);
      assert.deepEqual(d.next, { stop: null, sent: ['POST PublishXml'] });
      assert.deepEqual(await d.build(), d.next);
      assert.deepEqual([d.live(), d.group().publication.state === 'owed'], [captions, false]);
      assert.equal(d.group().originalDeclaration.dashboardId, d.dashboard.dashboardId);
      assert.deepEqual(await d.build(), { stop: null, sent: [] });
    });
  }

  test(`a German name 2.31.1 left owed is not taken for live by an account shown English alone, which reads the same on both layers: ${declared}`, async () => {
    const d = inDebt('a German name, English the same on both layers');
    d.account.hide = GERMAN;
    redeclare(d);
    await d.stops(NOT_SHOWN);
    // As a user who reads German too, in whatever language the build writes.
    d.account.hide = null;
    assert.deepEqual(await d.build(), { stop: null, sent: ['POST PublishXml'] });
    assert.deepEqual(d.live(), ['1031 Plan', '1033 Plan']);
  });

  for (const [name, drafting] of [['an English name, a German draft proved again since', () => {}], ['an English name', (d) => d.draft(GERMAN, 'Entwurf')], ['an English name, by an account not shown German', (d) => d.draft(GERMAN, 'Entwurf')]]) {
    test(`a German draft does not go live with what 2.31.1 left owed (${name}), and goes on once it is published in Maker: ${declared}`, async () => {
      const d = inDebt(name);
      drafting(d);
      redeclare(d);
      await d.stops(CHANGED);
      await d.publishInMaker();
      for (const which of ['the first', 'the next']) assert.deepEqual(await d.build(), { stop: null, sent: [] }, which);
      assert.deepEqual([d.live(), d.group().publication.state === 'owed'], [['1031 Entwurf', '1033 Plan'], false]);
    });
  }

  test(`a German draft the account is not shown does not go live with what 2.31.1 left owed, which that release itself published: ${declared}`, async () => {
    const d = inDebt('an English name, by an account not shown German');
    d.account.hide = GERMAN;
    d.draft(GERMAN, 'Entwurf');
    redeclare(d);
    await d.stops(NOT_SHOWN);
  });
}

test('what 2.31.1 left owed by an account not shown German cannot be judged by that account, nor by its hash as one that is: both stop, and a publish in Maker settles it', async () => {
  // That release paid it: it did not say that it could not see German. Here one stop is taken over a publish that might be wrong.
  const d = inDebt('an English name, by an account not shown German');
  assert.deepEqual(d.next, { stop: null, sent: ['POST PublishXml'] });
  d.account.hide = GERMAN;
  await d.stops(NOT_SHOWN);
  d.account.hide = null;
  await d.stops(CHANGED);
  await d.publishInMaker();
  assert.deepEqual(await d.build(), { stop: null, sent: [] });
  d.account.hide = GERMAN;
  assert.deepEqual(await d.build(), { stop: null, sent: [] });
  assert.deepEqual([d.live(), d.group().publication.state === 'owed'], [['1031 Karte', '1033 Plan'], false]);
});

test('what 2.31.1 left owed of a dashboard never published is not paid while its comparison leaves the German captions out: a draft that release proved again would go live with it', async () => {
  const d = inDebt('an English name never published, a German draft proved again since');
  assert.deepEqual(d.next, { stop: null, sent: ['POST PublishXml'] }, 'that release itself publishes the draft');
  d.account.hide = GERMAN;
  const before = d.group();
  for (const which of ['the first', 'the next']) {
    const { stop, sent } = await d.build();
    assert.match(String(stop), CHANGED, which);
    assert.deepEqual([sent, d.group()], [[], before], which);
  }
  await d.publishInMaker();
  d.account.hide = null;
  assert.deepEqual(await d.build(), { stop: null, sent: [] });
});

test('a caption in a language not published yet, drafted while the build is about to pay what 2.31.1 left owed, does not go live with it: the last check before the publish refuses it', async () => {
  // The last read of the saved row is the SDK's own, inside its publish: after every check of the build, and the publish itself takes no version.
  const settled = inDebt('an English name');
  let reads = 0;
  let readsBefore = null;
  settled.account.onSavedRead = (n) => { reads = n; };
  settled.onPublish(() => { readsBefore = readsBefore === null ? reads : readsBefore; });
  assert.deepEqual(await settled.build(), { stop: null, sent: ['POST PublishXml'] });
  assert.ok(readsBefore > 2, `${readsBefore} reads of the saved row before the publish`);
  const live = [];
  for (let at = 1; at < readsBefore; at += 1) {
    const d = inDebt('an English name');
    d.account.onSavedRead = (n) => { if (n === at) d.caption(1041, 'Japanese draft'); };
    const { stop, sent } = await d.build();
    if (d.live().some((c) => /Japanese draft/.test(c))) live.push(at);
    else assert.deepEqual([/create-completion-required|changed while it was read/.test(String(stop)), sent], [true, []], `drafted before read ${at}`);
  }
  assert.deepEqual(live, []);
});

test('a German draft undone again leaves what 2.31.1 owed, and the next build pays it', async () => {
  const d = inDebt('an English name, a German draft proved again since');
  await d.stops(CHANGED);
  d.draft(GERMAN, 'Karte');
  assert.deepEqual(await d.build(), { stop: null, sent: ['POST PublishXml'] });
  assert.deepEqual(d.live(), ['1031 Karte', '1033 Plan']);
});

test('a German build over what 2.31.1 left owed in English sends nothing when its first read of the saved row fails, a German draft in it or not', async () => {
  for (const draft of [true, false]) {
    const d = inDebt('an English name');
    if (draft) d.draft(GERMAN, 'Entwurf');
    const before = d.group();
    d.account.refuseSaved = 1;
    const { stop, sent } = await d.build(GERMAN);
    assert.match(stop, /could not be read/);
    assert.deepEqual([sent, d.group()], [[], before]);
    // Then the draft stops it. Without one what is owed is paid first, and the German build stops over the German name, which is not the spec's.
    const next = await d.build(GERMAN);
    assert.match(next.stop, draft ? CHANGED : /dashboard-tile-drift/);
    assert.deepEqual([next.sent, d.live()], draft ? [[], ['1031 Karte', '1033 Karte']] : [['POST PublishXml'], ['1031 Karte', '1033 Plan']]);
  }
});
