'use strict'; // @test area=teardown layer=root kind=behaviour
// The teardown apply (host/sdk-teardown.js runTeardown) handed the engine's checked page-ownership readers (`opts.pageReaders`,
// engine/teardown/page-readers.js over the host composition scripts/host/teardown-records.js), against the preview
// (engine/teardown/preview.js) handed the same readers:
//   - on identical state, the pages the preview says it would delete are the pages the apply deletes, in order, and the preview's
//     kept pages and refusal are the apply's; the other steps' errors are compared with the apply's own { step, message } entries,
//     as the preview prints only labels for them. A reader rejection is a failure by its presence, a falsy one too;
//   - each of the three places the apply reads the records again after its page step reads them through the readers, and a
//     refusal there fails the step as any other error does there: the page manifest and the solution are kept;
//   - only the engine's teardown apply hands the apply these readers (host/teardown-records.js teardownPageReaders, passed by
//     teardown-model-app.js on that route alone), and no command line reaches that route yet, so the refusals only they make (an
//     ambiguous or an overflowing set of records, where the command line's own reader goes on) are not reachable from any command;
//     today's route never looks the option up;
//   - with the readers, a page step whose resolution threw something wordless (a falsy value, an error with no message) fails in
//     fixed words before the app is deleted; without them the run is as it was.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runTeardown: productRunTeardown, KIND_HANDLERS } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
const { answeringPreflight, withPreflightAnswers } = require('../helpers/teardown-preflight-answers.js');
const runTeardown = answeringPreflight(productRunTeardown);
const { teardownModelApp: productTeardownModelApp } = require('../../../../../../plugins/model-apps/scripts/teardown-model-app.js');
const teardownModelApp = answeringPreflight(productTeardownModelApp);
const { previewTeardown } = require('../../../../../../plugins/model-apps/engine/teardown/preview.js');
const { checkedRecords, pageNamesOf, createPageReaders } = require('../../../../../../plugins/model-apps/engine/teardown/page-readers.js');
const { recordName, environmentFingerprint } = require('../../../../../../plugins/model-apps/engine/features/pages/ownership-records.js');
const { teardownRecords } = require('../../../../../../plugins/model-apps/scripts/host/teardown-records.js');
const { createNodeRecordReader } = require('../../../../../../plugins/model-apps/scripts/host/node/records-reader.js');
const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');
const { LOCAL_RECORD_LIMITS, recordStoreLimits } = require('../../../../../../plugins/model-apps/scripts/host/node-command-run.js');
const { recordPageCreation, recordPagePending, recordPageTeardown } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { seedManagedDebt } = require('../helpers/managed-debt.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { ENV, APP_UNIQUE, MANIFEST, PAGES_STEP, pageSpec, pageWorld } = require('../helpers/page-teardown-world.js');

const OWN = '11111111-1111-4111-8111-111111111111';
const PENDING = '22222222-2222-4222-8222-222222222222';
const SOURCE = 'c'.repeat(64);
const NO_REASON = 'the page step failed without a readable reason, so which pages this app made is not known - re-run the teardown';
const LIVE = [{ id: OWN, name: 'Overview' }, { id: PENDING, name: 'Detail' }];
const OWN_MANIFEST = [{ key: 'overview', name: 'Overview', pageId: OWN }];

const owned = (dir) => recordPageCreation(dir, APP_UNIQUE, 'overview', OWN, 'Overview', ENV);
const pending = (dir) => recordPagePending(dir, APP_UNIQUE, 'detail', PENDING, 'Detail', ENV, SOURCE);
const receipts = (dir) => { owned(dir); recordPageCreation(dir, APP_UNIQUE, 'detail', PENDING, 'Detail', ENV); };

// The checked readers over this machine's composition of the workspace's records — or, for `limits`, over a reader bounded by them —
// with `wrap` standing between the reader and the checks, as a host answering otherwise would.
function readersFor(workspaceDir, { limits, wrap = (port) => port } = {}) {
  const composed = teardownRecords({ workspaceDir, clock: createNodeClock() });
  const port = limits ? createNodeRecordReader({ root: path.resolve(workspaceDir), clock: createNodeClock(), limits: recordStoreLimits(limits) }).port : composed.records;
  const records = checkedRecords(wrap(port, workspaceDir), { limits: limits || composed.recordLimits, folder: composed.recordFolder });
  return createPageReaders(records, { origin: ENV, appUniqueName: APP_UNIQUE, pageNames: pageNamesOf(pageSpec()) });
}

// A port whose listings run in reverse, whose reads answer a version their listing did not, or which writes `files` after its first listing.
const reversed = (port) => ({ list: async (prefix) => { const a = await port.list(prefix); return a.entries ? { ...a, entries: [...a.entries].reverse() } : a; }, read: (name) => port.read(name) });
const changedVersion = (port) => ({ list: (prefix) => port.list(prefix), read: async (name) => { const a = await port.read(name); return a && a.bytes ? { ...a, version: `${a.version}-changed` } : a; } });
const writesAfterFirstListing = (write) => (port, dir) => {
  let listings = 0;
  return { list: async (prefix) => { const a = await port.list(prefix); listings += 1; if (listings === 1) write(dir); return a; }, read: (name) => port.read(name) };
};

// The table steps' calls, for a spec with tables: a default-view reset saves without publishing and owes the publish, which the run
// sends in one batch (as the bundled SDK does); the relationship and the tables are deleted.
const tableCalls = ({ calls }) => ({
  deleteRelationship: async (name) => { calls.push(`delete:relationship:${name}`); },
  deleteTable: async (logical) => { calls.push(`delete:table:${logical}`); },
  enrichDefaultViews: async (logical, cols, opts) => {
    calls.push(`reset:${logical}`);
    const target = { type: 'view', id: `view-${logical}` };
    return opts && opts.publish === false ? { updated: [target.id], results: [], pendingPublish: [{ scope: { envelope: 'entity', entityLogicalName: logical }, artifacts: [target] }] } : { updated: [target.id] };
  },
  publishArtifacts: async (targets) => {
    calls.push(...targets.map((t) => `publish:${t.id}`));
    return targets.map(({ type, id }) => ({ type, id, shipped: true, publish: { kind: 'verified' } }));
  },
  publishArtifact: async (type, id) => { calls.push(`publish:${id}`); return { type, id, shipped: true, publish: { kind: 'verified' } }; },
});
const table = (name) => ({ schemaName: `contoso_${name}`, primaryAttribute: { schemaName: 'contoso_name' }, columns: [] });
const oneToMany = (referenced, referencing) => ({ type: 'OneToMany', referenced: `contoso_${referenced}`, referencing: `contoso_${referencing}`, lookup: { schemaName: `contoso_${referenced}${referencing}Id` } });
// Tearing the relationship down first resets the child's default views, and that reset is published once the run ends.
const resetSpec = () => ({ ...pageSpec(), entities: [table('parent'), table('child')], relationships: [oneToMany('parent', 'child')] });
// A relationship from a table to itself is scheduled after its table, which a guarded relationship step refuses before anything is sent.
const selfSpec = () => ({ ...pageSpec(), entities: [table('widget')], relationships: [oneToMany('widget', 'widget')] });
const debtOn = (dir, table) => seedManagedDebt({ workspaceDir: dir, environment: ENV, appUniqueName: APP_UNIQUE, solutionUniqueName: 'ContosoPages' }, { key: `${table}/held`, table });

// One run on a fresh copy of the state: the preview, or the apply, with readers made for it, or the apply with no readers at all. The
// kinds `state.guarded` names are guarded for the run, in the table both the preview and the apply judge the plan by.
async function runOn(state, mode) {
  // One folder name for every copy: a refusal says it.
  const dir = path.join(makeTempDir('contoso-page-readers-'), 'workspace');
  fs.mkdirSync(dir);
  (state.seed || (() => undefined))(dir);
  const world = pageWorld(state.world);
  if (state.tables) Object.assign(world.sdk, tableCalls(world));
  const spec = (state.spec || pageSpec)();
  const readers = mode === 'old apply' ? null : state.readers ? state.readers() : readersFor(dir, state.reading);
  const warnings = [];
  const loaded = { ...KIND_HANDLERS };
  for (const kind of state.guarded || []) KIND_HANDLERS[kind] = { ...loaded[kind], guarded: true, receipt: (answer) => (answer && answer.receipt) || null };
  try {
    const result = mode === 'preview'
      ? await previewTeardown(spec, { sdk: withPreflightAnswers(world.sdk), readers, handlers: KIND_HANDLERS })
      : await runTeardown(spec, { apply: true, workspaceDir: dir, env: ENV, ...(readers ? { pageReaders: readers } : {}) }, { sdk: world.sdk, warn: (message) => warnings.push(message) });
    return { result, world, warnings };
  } finally {
    Object.assign(KIND_HANDLERS, loaded);
  }
}

const keptLine = /^(\S+) ("(?:[^"\\]|\\.)*") \(kept — (?!page proof unreadable)(.*)\)$/;
const pageErrors = (errors = []) => errors.filter((e) => e.step === PAGES_STEP).map((e) => e.message);
function predicted({ plan, errors }) {
  const lines = plan.map((l) => /^generative pages(?: proven for this app)?: (.*)$/.exec(l)).filter(Boolean).map(([, line]) => line); // a page that is not proven stands under the shorter heading
  return {
    deletes: lines.filter((l) => l.endsWith(' (would delete)')).map((l) => l.split(' ')[0]),
    kept: lines.filter((l) => keptLine.test(l)),
    refusals: pageErrors(errors),
    others: (errors || []).filter((e) => e.step !== PAGES_STEP),
  };
}
function applied({ deleted, skipped, errors }) {
  return {
    deletes: deleted.genpage || [],
    kept: skipped.filter((l) => keptLine.test(l)),
    refusals: pageErrors(errors),
    others: errors.filter((e) => e.step !== PAGES_STEP).map(({ step, message }) => ({ step, message })),
  };
}

const STATES = {
  owned: { seed: owned, world: { pages: LIVE.slice(0, 1), manifest: OWN_MANIFEST, navigation: [OWN] }, deletes: [OWN] },
  pending: { seed: pending, world: { pages: LIVE.slice(1) }, deletes: [PENDING] },
  'owned and pending': { seed: (dir) => { owned(dir); pending(dir); }, world: { pages: LIVE, manifest: OWN_MANIFEST, navigation: [OWN] }, deletes: [OWN, PENDING] },
  'a pending page named otherwise': { seed: pending, world: { pages: [{ id: PENDING, name: 'Renamed' }] }, deletes: [], kept: 1 },
  'no pages': { world: {}, deletes: [] },
  // The reset of the table the debt holds is saved and never published, with the run's own warning; with no debt it is published.
  'managed debt': {
    seed: (dir) => { owned(dir); debtOn(dir, 'contoso_child'); }, spec: resetSpec, tables: true,
    world: { pages: LIVE.slice(0, 1), manifest: OWN_MANIFEST, navigation: [OWN] }, deletes: [OWN], withheld: 'contoso_child',
  },
  'no managed debt': { seed: owned, spec: resetSpec, tables: true, world: { pages: LIVE.slice(0, 1), manifest: OWN_MANIFEST, navigation: [OWN] }, deletes: [OWN], withheld: null },
  // A refusal of another step: both refuse the plan with the same raw error before anything is read or sent.
  'a guarded relationship from a table to itself': { seed: owned, spec: selfSpec, guarded: ['relationship'], world: { pages: LIVE.slice(0, 1), manifest: OWN_MANIFEST, navigation: [OWN] }, planRefused: /relationship/ },
  // A teardown record the ownership scan never saw exempts nothing in the pending scan: two keys sending other names under one id refuse.
  'torn only on scan two': {
    seed: (dir) => recordPagePending(dir, APP_UNIQUE, 'overview', OWN, 'Overview', ENV, SOURCE),
    reading: { wrap: writesAfterFirstListing((dir) => { recordPagePending(dir, APP_UNIQUE, 'detail', OWN, 'Other', ENV, SOURCE); recordPageTeardown(dir, APP_UNIQUE, [{ id: OWN, key: 'overview', name: 'Overview' }], ENV); }) },
    world: { pages: LIVE.slice(0, 1) }, refusal: /disagree about which names identify page /,
  },
  'torn on both scans': {
    seed: (dir) => { recordPagePending(dir, APP_UNIQUE, 'overview', OWN, 'Overview', ENV, SOURCE); recordPagePending(dir, APP_UNIQUE, 'detail', OWN, 'Other', ENV, SOURCE); recordPageTeardown(dir, APP_UNIQUE, [{ id: OWN, key: 'overview', name: 'Overview' }], ENV); },
    world: { pages: LIVE.slice(0, 1) }, deletes: [OWN],
  },
  ambiguous: {
    seed: (dir) => { owned(dir); recordPageCreation(dir, APP_UNIQUE, 'detail', OWN, 'Overview', ENV); },
    world: { pages: LIVE.slice(0, 1), manifest: OWN_MANIFEST, navigation: [OWN] }, refusal: /disagree about which names identify page /, oldApplyGoesOn: [OWN],
  },
  overflow: {
    seed: (dir) => { owned(dir); pending(dir); }, reading: { limits: { ...LOCAL_RECORD_LIMITS, matches: 1 } },
    world: { pages: LIVE, manifest: OWN_MANIFEST, navigation: [OWN] }, refusal: /^The workspace folder 'workspace' has more than 1 names that look like page records; /, oldApplyGoesOn: [OWN, PENDING],
  },
  unreadable: {
    seed: (dir) => { owned(dir); fs.writeFileSync(path.join(dir, fs.readdirSync(dir).find((n) => n.includes('.created.'))), '{'); },
    world: { pages: LIVE.slice(0, 1), manifest: OWN_MANIFEST, navigation: [OWN] }, refusal: /not valid JSON/,
  },
  // Two receipts and nothing else to find the pages by: the pages are taken in the receipts' name order (`page-ownership.created.0b27…`
  // names OWN, `…ae29…` PENDING), whatever order the host lists them in.
  'two receipts': { seed: receipts, world: { pages: LIVE }, deletes: [OWN, PENDING] },
  'two receipts, listed in reverse': { seed: receipts, reading: { wrap: reversed }, world: { pages: LIVE }, deletes: [OWN, PENDING] },
  'changed version': { seed: owned, reading: { wrap: changedVersion }, world: { pages: LIVE.slice(0, 1), manifest: OWN_MANIFEST, navigation: [OWN] }, refusal: /changed while/ },
};
for (const value of [undefined, null, 0, '']) {
  STATES[`a reader rejecting with ${JSON.stringify(value) || 'undefined'}`] = {
    seed: owned, readers: () => ({ ownership: () => Promise.reject(value), pendingCreations: async () => new Map() }),
    world: { pages: LIVE.slice(0, 1), manifest: OWN_MANIFEST, navigation: [OWN] }, refusal: new RegExp(`^${NO_REASON}$`),
  };
}

for (const [name, state] of Object.entries(STATES)) {
  test(`the preview predicts the apply handed the same readers: ${name}`, async () => {
    const before = await runOn(state, 'preview');
    const preview = predicted(before.result);
    const { result, world, warnings } = await runOn(state, 'apply');
    const apply = applied(result);
    assert.deepEqual(apply.deletes, preview.deletes, 'the pages deleted, in order');
    assert.deepEqual(world.calls.filter((c) => c.startsWith('delete:') && LIVE.some((p) => c.endsWith(p.id))).map((c) => c.split(':').pop()), apply.deletes, 'the deletes sent, in order');
    assert.deepEqual(apply.kept, preview.kept, 'the pages kept, and why');
    assert.equal(apply.refusals.length, preview.refusals.length, 'a refusal in one is a refusal in the other');
    // A resolution that answered a read error lists its candidates after the reason in the apply's entry.
    apply.refusals.forEach((message, i) => assert.ok(message === preview.refusals[i] || message.startsWith(`${preview.refusals[i]}; `), `${message} / ${preview.refusals[i]}`));
    assert.deepEqual(apply.others, preview.others, 'the other steps fail alike');
    if (state.planRefused) {
      assert.equal(apply.others.length, 1, JSON.stringify(result.errors));
      assert.match(apply.others[0].step, state.planRefused);
      assert.ok(apply.others[0].message.trim(), 'the refusal says why');
      assert.equal(result.ok, false);
      assert.deepEqual([before.world.calls, world.calls], [[], []], 'nothing is read or sent');
    } else if (state.refusal) {
      assert.equal(preview.refusals.length, 1);
      assert.match(preview.refusals[0], state.refusal);
      assert.equal(result.ok, false);
      assert.deepEqual(result.deleted, {}, 'a refused page step deletes nothing, the app included');
      assert.ok(world.state.app && world.state.solution);
    } else {
      assert.deepEqual(preview.refusals, []);
      assert.deepEqual(apply.deletes, state.deletes);
      assert.equal(apply.kept.length, state.kept || 0);
      assert.equal(result.ok, true, JSON.stringify(result.errors));
    }
    if ('withheld' in state) {
      const published = world.calls.filter((c) => c.startsWith('publish:'));
      assert.ok(world.calls.includes('reset:contoso_child'), 'the reset is saved');
      if (state.withheld) {
        assert.ok(!published.includes(`publish:view-${state.withheld}`), published.join(', '));
        assert.equal(warnings.length, 1, warnings.join('\n'));
        assert.match(warnings[0], new RegExp(`${state.withheld} is saved and was not published`));
      } else {
        assert.deepEqual(published, ['publish:view-contoso_child']);
        assert.deepEqual(warnings, []);
      }
    }
  });
}

// What only the checked readers refuse, the command line's own reader goes on through: the run deletes the app and its pages. That is
// why only the engine's apply hands the apply these readers, and no command reaches it before the switch that declares it.
for (const name of Object.keys(STATES).filter((n) => STATES[n].oldApplyGoesOn)) {
  test(`without the readers the apply goes on: ${name}`, async () => {
    const { result } = await runOn(STATES[name], 'old apply');
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.deepEqual(result.deleted.genpage, STATES[name].oldApplyGoesOn);
  });
}

// Each refusal of the records, word for word with the values it names, on the preview and on the apply handed the same readers. The
// words are the same in both and at either stage of an apply (before any delete, or at a completion scan after the deletes), so none
// may say what was or was not deleted, or send the maker back to the preview; and none may tell the maker to remove, rename or trim
// a record by its size, its age, its place in the folder or whether the spec still names its page — a record that looks redundant may
// be the only evidence a page is this app's. Only the two spelling refusals mention renaming, and only after checking the original.
// Each is a real folder (`start`) changed on disk (`mutate`): the preview and the apply see both before anything runs, and the
// re-read after the page step (below) sees only `start` until its own listing, so all three meet the same files under one folder name.
// By then the run may have set aside the records of pages it settled, so each change crosses its bound, or makes its conflict, alone.
const FOLDER = "the workspace folder 'workspace'";
const receiptName = (key, name) => recordName({ schemaVersion: 2, kind: 'created', appUniqueName: APP_UNIQUE, key, pageId: OWN, name, environmentFingerprint: environmentFingerprint(ENV) });
const CASE_ONLY = `PAGE-OWNERSHIP.created.${'e'.repeat(64)}.json`;
const OTHER_SPELLING = `page-owner\u017fhip.created.${'e'.repeat(64)}.json`;
// Files under a record's name that no build wrote: `bytes` spaces each, so their sizes are what the bounds meet.
const strayName = (i) => `page-ownership.created.${'f'.repeat(63)}${i}.json`;
const STRAY = strayName(0);
const strays = (count, bytes) => (dir) => { for (let i = 0; i < count; i += 1) fs.writeFileSync(path.join(dir, strayName(i)), ' '.repeat(bytes)); };
const beside = (name) => (dir) => fs.writeFileSync(path.join(dir, name), '{}');
const ownedAndPending = (dir) => { owned(dir); pending(dir); };
const BOTH_PAGES = { pages: LIVE, manifest: OWN_MANIFEST, navigation: [OWN] };
const ONE_PAGE = { pages: LIVE.slice(0, 1), manifest: OWN_MANIFEST, navigation: [OWN] };
const REFUSALS = {
  'too many matching names': {
    start: ownedAndPending, mutate: strays(3, 2), reading: { limits: { ...LOCAL_RECORD_LIMITS, matches: 2 } }, world: BOTH_PAGES,
    values: { folder: 'The workspace folder \'workspace\'', limit: '2' },
    words: "The workspace folder 'workspace' has more than 2 names that look like page records; check that `--workspace` points to the workspace this app was built with.",
  },
  'too many directory entries': {
    start: ownedAndPending, mutate: (dir) => { for (const n of [1, 2, 3]) fs.writeFileSync(path.join(dir, `notes-${n}.txt`), ''); }, reading: { limits: { ...LOCAL_RECORD_LIMITS, scanned: 2 } }, world: BOTH_PAGES,
    values: { folder: 'The workspace folder \'workspace\'', limit: '2' },
    words: "The workspace folder 'workspace' has more than 2 files and folders to check; when the workspace is idle, move only files or folders you know are unrelated to the build workspace out of it.",
  },
  // Two strays of 600 bytes together pass 1,000 bytes, with or without the records beside them; no one file does.
  'record files together past the byte limit': {
    start: ownedAndPending, mutate: strays(2, 600), reading: { limits: { ...LOCAL_RECORD_LIMITS, listBytes: 1000 } }, world: BOTH_PAGES,
    values: { folder: FOLDER, limit: '1,000 bytes' },
    words: `The page record files in ${FOLDER} together exceed 1,000 bytes; compare the largest ones with a backup of this workspace before changing any file.`,
  },
  // One byte over a limit one byte over 1.5 MiB: said in bytes, as "1.5 MiB" would name a limit below the file's size.
  'one record past its own limit': {
    start: ownedAndPending, mutate: strays(1, 1572866), reading: { limits: { ...LOCAL_RECORD_LIMITS, recordBytes: 1572865 } }, world: BOTH_PAGES,
    values: { file: STRAY, limit: '1,572,865 bytes' },
    words: `${STRAY} is larger than the 1,572,865 bytes allowed for one page record; compare it with a backup of this workspace before changing it.`,
  },
  'a case-only spelling': {
    start: ownedAndPending, mutate: beside(CASE_ONLY), world: BOTH_PAGES, renames: true,
    values: { file: CASE_ONLY },
    words: `The capitalisation of ${CASE_ONLY} differs from the name a build writes; check its original filename in a backup of this workspace before renaming it.`,
  },
  'another spelling that can be read as a record\'s name': {
    start: ownedAndPending, mutate: beside(OTHER_SPELLING), world: BOTH_PAGES, renames: true,
    values: { file: OTHER_SPELLING },
    words: `The spelling of ${OTHER_SPELLING} can be read as a page record's name on another file system; check its original filename in a backup of this workspace before renaming it.`,
  },
  'two keys naming one page by different names': {
    start: owned, mutate: (dir) => { owned(dir); recordPageCreation(dir, APP_UNIQUE, 'detail', OWN, 'Overview', ENV); }, world: ONE_PAGE,
    values: { files: [receiptName('overview', 'Overview'), receiptName('detail', 'Overview')].sort().join(', '), id: OWN },
    repairs: true,
    words: `This app's records (${[receiptName('overview', 'Overview'), receiptName('detail', 'Overview')].sort().join(', ')}) disagree about which names identify page ${OWN}; run the same teardown command again when no build or other teardown is using this workspace. If it refuses again, move aside all but one of the listed files (keep them, unedited; touch no other file) and preview without --apply. Apply only after a successful preview lists the page as "would delete"; if it fails or omits the page, stop; if not proven, try another listed file. If none says "would delete", the apply leaves the page: remove it only if yours. Re-preview after any change; unsure where a record came from? Check the page in Power Apps first.`,
  },
};
const refusedOn = async (refusal) => {
  const state = { ...refusal, seed: (dir) => { refusal.start(dir); refusal.mutate(dir); } };
  const preview = (await runOn(state, 'preview')).result;
  const apply = (await runOn(state, 'apply')).result;
  return { preview: pageErrors(preview.errors), apply: pageErrors(apply.errors), deleted: apply.deleted };
};
for (const [name, refusal] of Object.entries(REFUSALS)) {
  test(`the preview and the apply refuse in the same words: ${name}`, async () => {
    const { preview, apply, deleted } = await refusedOn(refusal);
    assert.deepEqual(preview, [refusal.words]);
    assert.deepEqual(apply, [refusal.words]);
    assert.deepEqual(deleted, {}, 'refused while the page step resolves, before the app');
  });
}
// A refusal keeps every record where it is, and its words must not undo that: a record that looks stray, redundant or too large may
// be the only evidence a page is this app's, and one set aside lets the teardown go on without it. So once the values it names are
// taken out, none of these words would have a maker delete, remove, rename (outside the two spelling refusals, which send the maker
// to a backup first) or trim a record, choose one by age, place or the spec, or re-run a preview; nor names the records' file prefix.
// One refusal states a repair, and only after its retry: a disagreement that stays ends only when one of the files it lists is left.
// It is safe only as worded — only the listed files moved aside, never deleted or edited (another record may be the only proof of
// another page), the one kept chosen by a successful preview naming the page, which runs the apply's own check of the page's
// current name (engine/teardown/page-preview.js), never by age, place or the spec — so that sentence is pinned whole, and the rest
// of its message is held to the same list as every other refusal.
const FORBIDDEN = [/remov/i, /delet/i, /preview/i, /trim/i, /\bspec\b/i, /\b(?:older|oldest|newer|newest|first|last)\b/i, /page-ownership/i, /nothing was/i];
const REPAIR = ' If it refuses again, move aside all but one of the listed files (keep them, unedited; touch no other file) and preview without --apply. Apply only after a successful preview lists the page as "would delete"; if it fails or omits the page, stop; if not proven, try another listed file. If none says "would delete", the apply leaves the page: remove it only if yours. Re-preview after any change; unsure where a record came from? Check the page in Power Apps first.';
// The repair touches only the files the refusal lists, keeps them, and never edits them; and it never has the maker apply on a
// preview that failed or does not name the page.
test('the stated repair moves aside only the listed files, unedited, and applies only on a successful preview listing the page', () => {
  assert.match(REPAIR, /move aside all but one of the listed files \(keep them, unedited; touch no other file\)/);
  assert.match(REPAIR, /Apply only after a successful preview lists the page as "would delete"; if it fails or omits the page, stop;/);
  assert.doesNotMatch(REPAIR, /workspace folder|any one|different builds/);
});
test('none of the seven refusals above, on the preview or the apply, tells the maker to remove, delete, trim or pick a record, or to re-run the preview — but for the one repair stated after a retry', async () => {
  for (const [name, refusal] of Object.entries(REFUSALS)) {
    const { preview, apply } = await refusedOn(refusal);
    for (const message of [...preview, ...apply]) {
      let words = Object.entries(refusal.values).reduce((text, [slot, value]) => text.split(value).join(`{${slot}}`), message);
      if (refusal.repairs) {
        assert.ok(words.endsWith(REPAIR), `${name}: ${words}`);
        words = words.slice(0, -REPAIR.length);
      }
      for (const word of FORBIDDEN) assert.doesNotMatch(words, word, `${name}: ${words}`);
      if (refusal.renames) assert.match(words, /check its original filename in a backup of this workspace before renaming it\.$/, name);
      else assert.doesNotMatch(words, /renam/i, `${name}: ${words}`);
    }
  }
});

// The three re-reads: no page to delete, every page proven absent (a guarded page step), pages deleted. Each reads the records through
// the readers (the third listing of the run, after the resolution's two), and with readers that agree with the disk ends as the run
// with none does; a refusal there, or any rejection, fails the page step as any other error there does.
const SCANS = {
  'no page to delete': { world: { pages: [], manifest: OWN_MANIFEST, navigation: [] } },
  'every page proven absent': { world: { pages: LIVE, manifest: OWN_MANIFEST, navigation: [OWN] }, guardedPages: true },
  'pages deleted': { world: { pages: LIVE, manifest: OWN_MANIFEST, navigation: [OWN] } },
};
const ANSWERS = {
  'an overflowing listing': { list: () => ({ overflow: true, bound: 'matches' }), message: /^The workspace folder 'contoso-page-scans-[^']+' has more than 65,536 names that look like page records; check that `--workspace` points to the workspace this app was built with\.$/ },
  'a listing the contract refuses': { list: () => ({}), message: /^The records listing is not one the contract accepts/ },
  'a plain error': { readers: (readers) => ({ ...readers, ownership: (() => { let n = 0; return () => { n += 1; return n > 1 ? Promise.reject(new Error('boom')) : readers.ownership(); }; })() }), message: /^boom$/ },
  'a falsy rejection': { readers: (readers) => ({ ...readers, ownership: (() => { let n = 0; return () => { n += 1; return n > 1 ? Promise.reject(undefined) : readers.ownership(); }; })() }), message: new RegExp(`^${NO_REASON}$`) },
};

// The option is a getter that counts its lookups and answers a poisoned reader after the first, so a second lookup cannot go unseen.
// A refusal's `start` and `mutate` (REFUSALS above) put its folder on disk as the preview and the apply saw it, but the change lands
// only at the re-read's own listing — on the real folder, through the real reader, with the refusal's limits and folder name.
async function scanRun({ world, guardedPages = false }, { list, readers: alter, start, mutate, reading } = {}, withReaders = true, apply = true) {
  const workspaceDir = start ? path.join(makeTempDir('contoso-page-scans-'), 'workspace') : makeTempDir('contoso-page-scans-');
  if (start) fs.mkdirSync(workspaceDir);
  (start || ownedAndPending)(workspaceDir);
  const run = pageWorld(world);
  let listings = 0;
  const wrap = (port) => ({
    list: async (prefix) => { listings += 1; if (mutate && listings === 3) mutate(workspaceDir); const a = await port.list(prefix); return list && listings > 2 ? list() : a; },
    read: (name) => port.read(name),
  });
  const base = readersFor(workspaceDir, { wrap, limits: reading && reading.limits });
  const readers = alter ? await alter(base) : base;
  const loaded = KIND_HANDLERS.genpage;
  if (guardedPages) KIND_HANDLERS.genpage = { ...loaded, guarded: true, receipt: () => null };
  let lookups = 0;
  const poisoned = { ownership: () => assert.fail('the option was looked up again'), pendingCreations: () => assert.fail('the option was looked up again') };
  try {
    const opts = { apply, workspaceDir, env: ENV };
    if (withReaders) Object.defineProperty(opts, 'pageReaders', { enumerable: true, get: () => { lookups += 1; return lookups === 1 ? readers : poisoned; } });
    const result = await runTeardown(pageSpec(), opts, { sdk: run.sdk });
    return { result, state: run.state, calls: run.calls, listings, lookups, left: fs.readdirSync(workspaceDir).filter((n) => n.startsWith('page-ownership.')).sort() };
  } finally {
    KIND_HANDLERS.genpage = loaded;
  }
}

for (const [scan, world] of Object.entries(SCANS)) {
  test(`the re-read reads through the readers and ends as the run without them: ${scan}`, async () => {
    const without = await scanRun(world, {}, false);
    const through = await scanRun(world);
    assert.equal(through.listings, 3, 'the resolution\'s two listings and the re-read');
    assert.equal(through.lookups, 1, 'the option is looked up once');
    assert.deepEqual(through.result, without.result);
    assert.deepEqual(through.left, without.left);
    assert.equal(through.result.ok, true);
  });
  for (const [answer, refusal] of Object.entries(ANSWERS)) {
    test(`a re-read that fails fails the page step and keeps the manifest and the solution: ${scan}, ${answer}`, async () => {
      const { result, state } = await scanRun(world, refusal);
      assert.equal(result.ok, false);
      const errors = result.errors.filter((e) => e.step === PAGES_STEP);
      assert.equal(errors.length, 1, JSON.stringify(result.errors));
      assert.match(errors[0].message, refusal.message);
      assert.ok(state.resources.has(MANIFEST), 'the page manifest is kept');
      assert.equal(state.solution, true, 'the solution is kept');
      assert.equal(state.app, false, 'the step before the pages ran');
    });
  }
  for (const [name, refusal] of Object.entries(REFUSALS)) {
    test(`a refusal at the re-read says the words of the preview and the apply, and keeps the manifest and the solution: ${scan}, ${name}`, async () => {
      const { result, state, listings } = await scanRun(world, refusal);
      assert.equal(listings, 3, 'refused at the re-read, not before it');
      assert.equal(result.ok, false);
      assert.deepEqual(pageErrors(result.errors), [refusal.words]);
      assert.ok(state.resources.has(MANIFEST), 'the page manifest is kept');
      assert.equal(state.solution, true, 'the solution is kept');
      assert.equal(state.app, false, 'the step before the pages ran');
    });
  }
}

// The shapes a host's reader may answer in, at the candidate resolution (the first ownership read) or at the re-read after the page
// step (the second). Each answer is taken once: a host thenable's `then` is read once and called on the thenable, and a refusal's
// words are read once and become the run's own — a host's error is never read again, so a message that answers once and then throws
// cannot fail the run or change what it says. An ownership answer that is no `{ created, teardown }` refuses before anything else is
// read. Whatever the answer, the option is looked up once, the pending creations are read once (only after an ownership answer), and
// the ownership twice — never again after a refusal.
const UNREADABLE = 'the page-ownership records gave no readable answer, so which pages this app made is not known - re-run the teardown';
const exactly = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
// A host thenable whose `then` may be read only once, and must be called on the thenable itself; `reads` holds one count per thenable.
function oneShot(settle, reads) {
  const thenable = {};
  const count = { n: 0 };
  reads.push(count);
  Object.defineProperty(thenable, 'then', {
    get() {
      count.n += 1;
      if (count.n > 1) throw new Error('then was read twice');
      return function then(resolve, reject) {
        if (this !== thenable) return reject(new Error('then was called on another receiver'));
        return Promise.resolve(settle()).then(resolve, reject);
      };
    },
  });
  return thenable;
}
// An error whose message answers once, then throws.
function answersOnce(text, reads) {
  const error = new Error('placeholder');
  const count = { n: 0 };
  reads.push(count);
  Object.defineProperty(error, 'message', { get() { count.n += 1; if (count.n > 1) throw new Error('the message was read again'); return text; } });
  return error;
}
const NOTHING_LEFT = () => ({ created: [], teardown: [] });
// `answer(real, snapshot, reads)`: `real()` reads the disk through the checked readers; `snapshot` is what they answered before the run.
const SHAPES = {
  'a synchronous answer': { answer: (real, snapshot) => snapshot, after: NOTHING_LEFT },
  'a synchronous throw': { answer: () => { throw new Error('refused at once'); }, message: exactly('refused at once') },
  'a host thenable that fulfils': { answer: (real) => ({ then(resolve) { real().then(resolve); } }) },
  'a host thenable that rejects with 0': { answer: () => ({ then(resolve, reject) { reject(0); } }), message: exactly(NO_REASON) },
  'a falsy fulfilment': { answer: () => Promise.resolve(false), message: exactly(UNREADABLE) },
  'an answer with no teardown records': { answer: () => Promise.resolve({ created: [] }), message: exactly(UNREADABLE) },
  'a thenable whose then is read once': { answer: (real, snapshot, reads) => oneShot(real, reads), pending: (real, reads) => oneShot(real, reads) },
  'an error whose message answers once': { answer: (real, snapshot, reads) => Promise.reject(answersOnce('first refusal', reads)), message: exactly('first refusal') },
};
// Readers that count their calls; the ownership read numbered `at` answers in the shape, every other read as the disk does.
function shaped(shape, at, counts, reads) {
  return async (base) => {
    const snapshot = shape.after && at > 1 ? shape.after() : await base.ownership();
    return {
      ownership: () => {
        counts.ownership += 1;
        return counts.ownership === at ? shape.answer(() => base.ownership(), snapshot, reads) : base.ownership();
      },
      pendingCreations: () => {
        counts.pending += 1;
        return shape.pending ? shape.pending(() => base.pendingCreations(), reads) : base.pendingCreations();
      },
    };
  };
}
function assertKept(result, state, message) {
  assert.equal(result.ok, false);
  const errors = result.errors.filter((e) => e.step === PAGES_STEP);
  assert.deepEqual(errors, [{ step: PAGES_STEP, message: errors[0] && errors[0].message }], JSON.stringify(result.errors));
  assert.match(errors[0].message, message, 'the reason, as it was first read');
  assert.ok(state.resources.has(MANIFEST), 'the page manifest is kept');
  assert.equal(state.solution, true, 'the solution is kept');
}

for (const [name, shape] of Object.entries(SHAPES)) {
  test(`a candidate resolution whose ownership read answers ${name}`, async () => {
    for (const apply of [true, false]) {
      const counts = { ownership: 0, pending: 0 };
      const reads = [];
      const { result, state, calls, lookups } = await scanRun(SCANS['pages deleted'], { readers: shaped(shape, 1, counts, reads) }, true, apply);
      assert.equal(lookups, 1, 'the option is looked up once');
      assert.ok(reads.every((r) => r.n === 1), `each answer is read once: ${reads.map((r) => r.n)}`);
      if (shape.message) {
        assertKept(result, state, shape.message);
        assert.deepEqual(counts, { ownership: 1, pending: 0 }, 'nothing is read after the refusal');
        assert.ok(!calls.includes('query:webresource'), 'the manifest is not read');
        assert.equal(state.app, true, 'a refused page step deletes nothing, the app included');
      } else {
        assert.equal(result.ok, true, JSON.stringify(result.errors));
        assert.ok(calls.includes('query:webresource'), 'the manifest is read');
        if (apply) assert.deepEqual(result.deleted.genpage, [OWN, PENDING]);
        else assert.deepEqual(predicted(result).deletes, [OWN, PENDING]);
        assert.deepEqual(counts, { ownership: apply ? 2 : 1, pending: 1 }, 'the resolution, and the apply\'s re-read');
      }
      if (shape.pending) assert.equal(reads.length, 2, 'both answers were such thenables');
    }
  });
  for (const [scan, world] of Object.entries(SCANS)) {
    test(`a re-read whose ownership read answers ${name}: ${scan}`, async () => {
      const counts = { ownership: 0, pending: 0 };
      const reads = [];
      const { result, state, lookups } = await scanRun(world, { readers: shaped(shape, 2, counts, reads) });
      assert.equal(lookups, 1, 'the option is looked up once');
      assert.ok(reads.every((r) => r.n === 1), `each answer is read once: ${reads.map((r) => r.n)}`);
      assert.deepEqual(counts, { ownership: 2, pending: 1 }, 'the resolution and the re-read, and nothing after');
      if (shape.message) {
        assertKept(result, state, shape.message);
        assert.equal(state.app, false, 'the step before the pages ran');
      } else {
        assert.equal(result.ok, true, JSON.stringify(result.errors));
      }
    });
  }
}

// The checked port takes a complete listing only up to the host's bound: one record at a bound of one is read, two are refused as an
// answer the contract does not accept, before any record is read — whatever the host's own reader is bounded by.
test('the checked port takes a complete listing up to the bound, and refuses one past it unread', async () => {
  for (const [seed, count] of [[owned, 1], [receipts, 2]]) {
    const dir = makeTempDir('contoso-page-bound-');
    seed(dir);
    const reads = [];
    const port = teardownRecords({ workspaceDir: dir, clock: createNodeClock() }).records;
    const counted = { list: (prefix) => port.list(prefix), read: (name) => { reads.push(name); return port.read(name); } };
    assert.equal((await port.list('page-ownership.')).entries.length, count, 'the host lists them all');
    const records = checkedRecords(counted, { limits: { ...LOCAL_RECORD_LIMITS, matches: 1 }, folder: 'workspace' });
    const readers = createPageReaders(records, { origin: ENV, appUniqueName: APP_UNIQUE, pageNames: pageNamesOf(pageSpec()) });
    if (count === 1) {
      assert.deepEqual((await readers.ownership()).created.map((r) => r.pageId), [OWN]);
      assert.equal(reads.length, 1, 'the record is read');
    } else {
      await assert.rejects(readers.ownership(), (error) => error.code === 'SESSION_RESULT_UNAPPROVED');
      assert.deepEqual(reads, [], 'no record is read');
    }
  }
});

// Only the engine's apply hands the runner the readers: outside its tests, the runner names the option, the entry names it once — in
// the options of its engine route (applyOnEngine) —, and the teardown's Node host (host/teardown-app-run.js) hands them on only when
// that route's end is there (`ending`).
// teardownPageReaders is made nowhere else. A comment naming either is no caller; inside the runner, every line naming them is pinned.
test('only the engine apply passes pageReaders', () => {
  const root = path.resolve(PLUGIN_ROOT);
  const found = new Map();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'tests' && entry.name !== 'node_modules') walk(full); continue; }
      if (!/\.(c|m)?js$/.test(entry.name)) continue;
      const code = fs.readFileSync(full, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
      const lines = code.split(/\r?\n/).filter((line) => /\bpageReaders\b|\bteardownPageReaders\b/.test(line));
      if (lines.length) found.set(path.relative(root, full).split(path.sep).join('/'), lines.map((line) => line.trim()));
    }
  };
  for (const top of ['scripts', 'engine', 'hooks', 'skills']) if (fs.existsSync(path.join(root, top))) walk(path.join(root, top));
  assert.deepEqual([...found.keys()].sort(), ['engine/teardown/apply.js', 'scripts/host/teardown-app-run.js', 'scripts/host/teardown-records.js', 'scripts/teardown-model-app.js']);
  const entry = found.get('scripts/teardown-model-app.js');
  assert.equal(entry.length, 1, entry.join('\n'));
  assert.deepEqual(found.get('scripts/host/teardown-app-run.js'), ['...(ending !== null ? { pageReaders: held.pageReaders } : {}),']);
  assert.match(entry[0], /^return applyOnEngine\(\{ env, spec, opts: \{ [^}]*pageReaders: require\('\.\/host\/teardown-records\.js'\)\.teardownPageReaders\(\{ env, spec, workspaceDir \}\) \}/);
  assert.deepEqual(found.get('scripts/host/teardown-records.js').filter((line) => !/^function teardownPageReaders\(|^module\.exports = /.test(line)), []);
  // Inside the runner, each use is pinned: the one read of the caller's option, handed to the resolution and the three completion
  // scans — a second caller in the runner (a wrapper handing runTeardown readers of its own) adds a line here, or a call below.
  // The runner's page step is its pure half (engine/teardown/apply.js); the run around it (engine/teardown/run.js) and its Node binding
  // (host/sdk-teardown.js) name neither.
  assert.deepEqual(found.get('engine/teardown/apply.js'), [
    'resolve(sdk, target, pageReaders) {',
    'return resolvePageCandidates(sdk, target, pageReaders || {',
    'function pageTeardownRecords(guard, pageReaders, opts, step) {',
    "if (!pageReaders) return guard.effect('read', () => readPageOwnership(opts.workspaceDir, step.target.appUnique, opts.env)).teardown;",
    "return new Promise((resolve) => resolve(guard.effect('read', () => pageReaders.ownership()))).then((owned) => owned.teardown);",
    'const pageReaders = ownedPageReaders(opts.pageReaders);',
    "pageResolutions.set(step, { resolved: await guard.effect('read', () => guard.handler('genpage').resolve(sdk, { ...step.target, workspaceDir: opts.workspaceDir, env: opts.env }, pageReaders)) });",
    'pageResolutions.set(step, { error: pageReaders ? presentFailure(error) : error });',
    "const facts = sdk && pagesRead(pageResolutions) ? await guard.effect('read', () => preflightTeardown(plan, spec, requestClientOf(sdk), { wait: (ms) => wait.wait(ms), apply, workspace: pageReaders && pageReaders.creations, choice: opts.choice })) : NOTHING_READ;",
    ...Array(3).fill('let pending = pageTeardownRecords(guard, pageReaders, opts, step);'),
  ]);
  const runner = ['scripts/host/sdk-teardown.js', 'engine/teardown/run.js', 'engine/teardown/apply.js'].map((file) => fs.readFileSync(path.join(root, file), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  assert.deepEqual(runner.split(/\r?\n/).filter((line) => /\brunTeardown\b/.test(line)).map((line) => line.trim()), [
    'const { runTeardown, teardownHandlers } = createTeardownRun({',
    'module.exports = { planTeardown, runTeardown, deleteStep, odataStr, KIND_HANDLERS, teardownHandlers };',
    'async function runTeardown(spec, opts = {}, deps = {}) {',
    'return Object.freeze({ runTeardown, teardownHandlers });',
    "throw new Error('runTeardown requires deps.sdk when apply is true');",
  ], 'the runner never calls itself');
});

// Today's route is handed its options by its callers (teardownModelApp is exported), and never looks the readers up on them.
test('today\'s teardown never looks up pageReaders on the options it is handed', async () => {
  const workspaceDir = makeTempDir('contoso-today-options-');
  owned(workspaceDir);
  const run = pageWorld({ pages: LIVE.slice(0, 1), manifest: OWN_MANIFEST, navigation: [OWN] });
  const looked = new Set();
  const trap = { get: (target, key, receiver) => { looked.add(key); return Reflect.get(target, key, receiver); }, has: (target, key) => { looked.add(key); return Reflect.has(target, key); }, getOwnPropertyDescriptor: (target, key) => { looked.add(key); return Reflect.getOwnPropertyDescriptor(target, key); } };
  const opts = new Proxy({ apply: true, allowDestructive: true, workspaceDir, env: ENV }, trap);
  const spec = { ...pageSpec(), appShell: { areas: [{ label: 'Main', groups: [{ label: 'Pages', subAreas: [{ url: 'https://contoso.example/help', title: 'Help' }] }] }] } };
  const result = await teardownModelApp(spec, opts, { sdk: run.sdk });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(result.deleted.genpage, [OWN]);
  assert.ok(looked.has('workspaceDir'), 'the options were read');
  assert.ok(!looked.has('pageReaders'), [...looked].map(String).join(', '));
});

// A page handler whose resolution throws something wordless. With the readers the page step fails in fixed words before the app is
// deleted; without them the run is today's (pinned so that only the readers' path changes): an error with no message is named by its
// class, but a falsy throw is taken for no error, so the app is deleted before the page step fails on what it never resolved. A worded
// error is the runner's own words on both.
const HANDLER_THROWS = { undefined, 'the number 0': 0, 'an empty string': '', 'an error with no message': new Error('') };
async function handlerThrowRun(thrown, withReaders) {
  const workspaceDir = makeTempDir('contoso-handler-throws-');
  owned(workspaceDir);
  const run = pageWorld({ pages: LIVE.slice(0, 1), manifest: OWN_MANIFEST, navigation: [OWN] });
  const loaded = KIND_HANDLERS.genpage;
  KIND_HANDLERS.genpage = { ...loaded, resolve: async () => { throw thrown; } };
  try {
    const result = await runTeardown(pageSpec(), { apply: true, workspaceDir, env: ENV, ...(withReaders ? { pageReaders: readersFor(workspaceDir) } : {}) }, { sdk: run.sdk });
    return { result, state: run.state };
  } finally {
    KIND_HANDLERS.genpage = loaded;
  }
}
for (const [label, thrown] of Object.entries(HANDLER_THROWS)) {
  test(`a page handler that throws ${label}: with the readers the page step fails in fixed words, and the app is kept`, async () => {
    const { result, state } = await handlerThrowRun(thrown, true);
    assert.equal(result.ok, false);
    assert.deepEqual(pageErrors(result.errors), [NO_REASON]);
    assert.deepEqual(result.deleted, {}, 'nothing is deleted, the app included');
    assert.ok(state.app && state.solution && state.resources.has(MANIFEST));
  });
  test(`a page handler that throws ${label}: without the readers the run is today's`, async () => {
    const { result, state } = await handlerThrowRun(thrown, false);
    assert.equal(result.ok, false);
    if (thrown) {
      assert.deepEqual(pageErrors(result.errors), ['Error']);
      assert.deepEqual(result.deleted, {});
      assert.ok(state.app);
    } else {
      // Today a falsy throw is no error to the first pass: the app is deleted, and the page step fails later on what it never resolved.
      assert.deepEqual(pageErrors(result.errors), ["Cannot read properties of undefined (reading 'items')"]);
      assert.deepEqual(Object.keys(result.deleted).sort(), ['app', 'webResource']);
      assert.ok(!state.app);
    }
    assert.ok(state.solution && state.resources.has(MANIFEST));
  });
}
test('a page handler that throws a worded error: its words, with the readers and without', async () => {
  for (const withReaders of [true, false]) {
    const { result, state } = await handlerThrowRun(new Error('the page service answered 500'), withReaders);
    assert.equal(result.ok, false);
    assert.deepEqual(pageErrors(result.errors), ['the page service answered 500']);
    assert.ok(state.app, 'the app is kept');
  }
});
