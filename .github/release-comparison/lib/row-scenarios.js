'use strict';
// SAMPLE ROWS, and what else stops part way: each scenario is one maker's afternoon, run whole by the released version and whole by the one under test
// (rows.js). A step is a command line; between two of them somebody else may have done something. What the service answers is lib/row-world.js's.
//
// contoso_log has rows WITHOUT a key (no name), contoso_entry and contoso_line rows with one (their name). An entry is under a log, a line under an entry, and a
// log may be under another log, which makes a table's rows go in several waves.
const fs = require('node:fs');
const path = require('node:path');
const { ENVIRONMENT } = require('./setup.js');
const { createRowWorld, refusal } = require('./row-world.js');

const [LOG, ENTRY, LINE] = ['contoso_log', 'contoso_entry', 'contoso_line'];
const PAGE = "import * as React from 'react';\nexport default function NotesPage() { return <div>Notes</div>; }\n";
const table = (schemaName, displayName, more = {}) => ({
  schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 }, { schemaName: 'contoso_code', displayName: 'Code', type: 'Text', maxLength: 50 }, { schemaName: 'contoso_qty', displayName: 'Quantity', type: 'Integer' }], ...more,
});
const under = (referenced, referencing, schemaName) => ({ type: 'OneToMany', referenced, referencing, lookup: { schemaName, displayName: 'Above' } });
const below = (entity, note) => ({ $parent: { entity, match: { contoso_note: note } } });
// Every row has a quantity of its own, so that a value of any of them that is lost or changed is seen.
const row = (note, more = {}) => ({ contoso_note: note, contoso_qty: [...note].reduce((n, c) => n * 7 + c.charCodeAt(0), 0) % 997, ...more });
const named = (name, note, more = {}) => row(note, { contoso_name: name, ...more });
const spec = (sampleData, more = {}) => ({
  schemaVersion: 2, solution: { uniqueName: 'ContosoRows', displayName: 'Contoso Rows', publisherPrefix: 'contoso' }, app: { name: 'Rows' },
  entities: [table(LOG, 'Log'), table(ENTRY, 'Entry'), table(LINE, 'Line')],
  relationships: [under(LOG, LOG, 'contoso_above'), under(LOG, ENTRY, 'contoso_logref'), under(ENTRY, LINE, 'contoso_entryref')],
  sampleData, appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: LOG, title: 'Logs' }] }] }] }, ...more,
});
const ID = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const LOGS = [row('a'), row('b')];
const ENTRIES = [named('E1', 'e1', below(LOG, 'a')), named('E2', 'e2', below(LOG, 'b'))];
const LINES = [named('L1', 'l1', below(ENTRY, 'e1')), named('L2', 'l2', below(ENTRY, 'e2'))];
const THREE = { [LOG]: LOGS, [ENTRY]: ENTRIES, [LINE]: LINES };
const WAVES = { [LOG]: [row('a'), row('b', below(LOG, 'a')), row('c', below(LOG, 'b')), row('d', below(LOG, 'c'))] };
const keyed = (columns, more) => ({ entities: [table(LOG, 'Log'), table(ENTRY, 'Entry', { alternateKeys: [{ schemaName: 'contoso_codekey', displayName: 'Code', columns }], ...more }), table(LINE, 'Line')] });

/**
 * Every scenario: { id, shows, steps(tree, released) }. The steps of one call share one world, so each call runs on a service and a folder of its own. A step that
 * is `by: 'released'` is made by the released version whichever is asked: what a maker has when the plugin is updated.
 */
function rowScenarios() {
  const scenario = (id, shows, first, play) => ({
    id, shows,
    steps: (asked, released) => {
      let folder = null;
      const file = () => path.join(folder, 'app-spec.json');
      const read = () => JSON.parse(fs.readFileSync(file(), 'utf8'));
      const world = createRowWorld({ specOf: read });
      const write = (value) => fs.writeFileSync(file(), `${JSON.stringify(value, null, 2)}\n`);
      let laid = false;
      // `then`: what is done before the command, by somebody else or to the App Spec. `meets`: what its requests meet (row-world.js rules).
      const step = (name, script, args, { then, meets = [], more, by } = {}) => ({
        id: name, tree: by === 'released' ? released : asked, script, args: (ctx) => args(ctx),
        before: async (ctx) => {
          folder = ctx.app;
          if (!laid) { laid = true; write(first); if ((first.pages || []).length) fs.writeFileSync(path.join(folder, 'NotesPage.tsx'), PAGE); }
          world.begin(ctx);
          if (then) await then({ ...world.maker, ctx, edit: (change) => { const value = read(); change(value); write(value); } });
          world.began();
        },
        serve: world.serve(meets), facts: (ended) => { const facts = world.facts(ended, meets); const { wrong = [], ...rest } = more ? more(ended) : {}; return { ...facts, ...rest, wrong: [...facts.wrong, ...wrong] }; },
      });
      const base = () => ['--env', ENVIRONMENT, '--spec', `@${file()}`];
      const build = (name, more = {}) => step(name, 'build-model-app.js', () => [...base(), '--apply', '--publish', ...(more.rows === false ? [] : ['--sample-data']), ...(more.extra || [])], more);
      return play({ build, step, base, rules: world.rules, inserts: world.inserts });
    },
  });
  // A column added to a table between two builds: the first insert after it tells a duplicate as an SQL error (row-world.js).
  const newColumn = (logical) => ({ edit }) => edit((s) => s.entities.find((e) => e.schemaName === logical).columns.push({ schemaName: 'contoso_added', displayName: 'Added', type: 'Text' }));
  const both = (...doings) => async (hand) => { for (const one of doings) await one(hand); };
  const people = (logicals, depth) => ({ reads }) => reads(logicals, depth);
  const ALL = [LOG, ENTRY, LINE];

  const rows = [
    scenario('rows-with-a-key', 'rows found by their name: built, built again, and one row more in the App Spec', spec({ [ENTRY]: [named('E1', 'e1'), named('E2', 'e2')] }), ({ build }) => [
      build('first'), build('same'), build('one-more', { then: ({ edit }) => edit((s) => s.sampleData[ENTRY].push(named('E3', 'e3'))) })]),
    scenario('rows-with-an-alternate-key', 'rows of one name, told apart by an alternate key', spec({ [ENTRY]: [named('E', 'e1', { contoso_code: 'one' }), named('E', 'e2', { contoso_code: 'two' })] }, keyed(['contoso_code'])), ({ build }) => [build('first'), build('same')]),
    scenario('rows-without-a-key', 'rows no build can find again, and rows with a key two levels below them', spec(THREE), ({ build }) => [
      build('first'), build('same'), build('one-more-below', { then: ({ edit }) => edit((s) => s.sampleData[ENTRY].push(named('E3', 'e3', below(LOG, 'a')))) })]),
    scenario('rows-in-waves', 'a table whose rows are under one another, four deep', spec(WAVES), ({ build }) => [build('first'), build('same')]),
    scenario('rows-in-a-circle', 'two tables whose rows refer to each other: neither can come first', spec({ [LOG]: [row('a', below(ENTRY, 'e1'))], [ENTRY]: [named('E1', 'e1', below(LOG, 'a'))] }, {
      relationships: [under(LOG, ENTRY, 'contoso_logref'), under(ENTRY, LOG, 'contoso_entryback'), under(ENTRY, LINE, 'contoso_entryref')],
    }), ({ build }) => [build('first')]),

    // A lost answer: the insert ran and nobody was told, in each place it can happen.
    ...[['parent', LOG, 1, spec(THREE)], ['child', ENTRY, 1, spec(THREE)], ['grandchild', LINE, 1, spec(THREE)], ['wave', LOG, 2, spec(WAVES)]].map(([what, logical, n, of]) => scenario(`rows-answer-lost-${what}`, `the answer to the insert of the ${what} rows is lost; the same command again, twice`, of, ({ build, rules }) => [
      build('lost', { meets: [rules.answerLost(logical, n)] }), build('same'), build('same-again')])),
    scenario('rows-insert-not-sent', 'the insert never reached the service, and the same command again', spec(THREE), ({ build, inserts, rules }) => [
      build('refused', { meets: [rules.refused(inserts(LOG), 503)] }), build('same')]),

    // The insert that was given up arrives after all, just before the next build's own: 412.
    ...[['parent', LOG], ['child', ENTRY], ['grandchild', LINE]].map(([what, logical]) => scenario(`rows-late-${what}`, `the insert of the ${what} rows arrives after the command gave up, just before the next one's own`, spec(THREE), ({ build, rules }) => [
      build('given-up', { meets: [rules.onItsWay(logical)] }), build('same', { meets: [rules.arrives(logical), rules.toldDuplicate(logical, '412')] }), build('same-again')])),
    // The same with a column added in between, after which the first duplicate is told as 400, SQL 2627.
    ...[['parent', LOG], ['child', ENTRY], ['grandchild', LINE]].map(([what, logical]) => scenario(`rows-late-${what}-sql`, `as rows-late-${what}, with a column added in between: the service says 400, SQL 2627`, spec(THREE), ({ build, rules }) => [
      build('given-up', { meets: [rules.onItsWay(logical)] }), build('same', { then: newColumn(logical), meets: [rules.arrivesUnseen(logical), rules.toldDuplicate(logical, 'SQL 2627')] }), build('same-again')])),

    // Another account, which reads only its own rows, or none.
    ...[['own-rows', 'own', 'Basic', spec(THREE)], ['own-rows-waves', 'own', 'Basic', spec(WAVES)], ['no-read', 'none', '', spec(THREE)]].map(([what, see, depth, of]) => scenario(`rows-account-${what}`, `a second account that may read ${see === 'own' ? 'only its own rows' : 'no row'} runs the same command, then the first one again`, of, ({ build, rules }) => [
      build('first'), build('second-account', { then: people(ALL, depth), meets: [rules.hides(ALL, see), ...(see === 'own' ? [rules.toldDuplicate(LOG, '412')] : [])] }), build('first-account-again', { then: people(ALL, null) })])),
    scenario('rows-account-one-gone', 'a row two waves down was deleted, and an account that sees none of the rows builds', spec(WAVES), ({ build, rules }) => [
      build('first'), build('second-account', { then: both(people(ALL, 'Basic'), ({ remove }) => remove(LOG, 'd')), meets: [rules.hides(ALL, 'own'), rules.toldDuplicate(LOG, '412')] })]),

    // Somebody renames a row.
    ...[['child', ENTRY, 'e1', spec(THREE)], ['grandchild', LINE, 'l1', spec(THREE)]].map(([what, logical, note, of]) => scenario(`rows-renamed-${what}`, `somebody renames a ${what} row; the same command again, twice`, of, ({ build, rules }) => [
      build('first'), build('same', { then: ({ rename }) => rename(logical, note, 'Renamed'), meets: [rules.toldDuplicate(logical, '412')] }), build('same-again')])),
    scenario('rows-renamed-and-reused', 'two rows get new names, and one of them the name the other had; the same command again, twice', spec(THREE), ({ build, rules }) => [
      build('first'), build('same', { then: both(({ rename }) => rename(LINE, 'l1', 'Renamed'), ({ rename }) => rename(LINE, 'l2', 'L1')), meets: [rules.toldDuplicate(LINE, '412')] }), build('same-again')]),
    scenario('rows-renamed-and-a-column', 'a grandchild row is renamed and its table gets a column: the refusal is an SQL error', spec(THREE), ({ build, rules }) => [
      build('first'), build('same', { then: both(({ rename }) => rename(LINE, 'l1', 'Renamed'), newColumn(LINE)), meets: [rules.toldDuplicate(LINE, 'SQL 2627')] }), build('same-again')]),

    // The build that is still running, or died: the first wave is there and no other.
    scenario('rows-half-there', 'a build that died after its first wave of rows; the same command by the same person, twice', spec(WAVES), ({ build, inserts, rules }) => [
      build('died', { meets: [rules.refused((q) => inserts(LOG)(q) && /contoso_above/.test(String(q.request.body)), 403, '{"error":{"code":"0x80040220","message":"no"}}')] }), build('same'), build('same-again')]),

    // What the released version left, taken over: rows it added have no ids by which another build knows them.
    scenario('rows-of-the-release', 'the released version built the app; the same command, and one row more below', spec(THREE), ({ build }) => [
      build('released', { by: 'released' }), build('same'), build('one-more-below', { then: ({ edit }) => edit((s) => s.sampleData[ENTRY].push(named('E3', 'e3', below(LOG, 'a')))) })]),
    scenario('rows-of-the-release-answer-lost', 'the released version lost the answer to its first insert; the same command, twice', spec(THREE), ({ build, rules }) => [
      build('released', { by: 'released', meets: [rules.answerLost(LOG)] }), build('same'), build('same-again')]),

    // Rows that state their own ids, two of them the same one: Dataverse has one row for it.
    scenario('rows-one-id-twice', 'two sample rows state one id; then each its own', spec({ [ENTRY]: [named('E1', 'e1', { contoso_entryid: ID(1) }), named('E2', 'e2', { contoso_entryid: ID(1) })] }), ({ build }) => [
      build('one-id'), build('put-right', { then: ({ edit }) => edit((s) => { s.sampleData[ENTRY][1].contoso_entryid = ID(2); }) })]),
    // The same, where both rows are there by their names: neither is sent, so the id they state is never used.
    scenario('rows-one-id-twice-there', 'two named rows are there under ids of their own, and the App Spec then states one id for both; the same command, twice', spec({ [ENTRY]: [named('E1', 'e1'), named('E2', 'e2')] }), ({ build }) => [
      build('first'), build('one-id', { then: ({ edit }) => edit((s) => { for (const one of s.sampleData[ENTRY]) one.contoso_entryid = ID(1); }) }), build('one-id-again')]),

    scenario('rows-value-refused', 'text in a number column of a row that is there', spec({ [ENTRY]: [named('E1', 'e1', { contoso_qty: 7 })] }), ({ build }) => [
      build('first'), build('bad-value', { then: ({ edit }) => edit((s) => { s.sampleData[ENTRY][0].contoso_qty = 'n/a'; }) }), build('put-right', { then: ({ edit }) => edit((s) => { s.sampleData[ENTRY][0].contoso_qty = 7; }) })]),
    ...['Failed', 'Pending'].map((state) => scenario(`key-index-${state.toLowerCase()}`, `the index of an alternate key is ${state}: verify, and a build that verifies`, spec({ [ENTRY]: [named('E1', 'e1', { contoso_code: 'one' })] }, keyed(['contoso_code'])), ({ build, step, base, rules }) => [
      build('first'), step('verify', 'verify-model-app.js', () => base(), { meets: [rules.keyIndex(ENTRY, state)] }), build('build-and-verify', { extra: ['--verify'], meets: [rules.keyIndex(ENTRY, state)] })])),
  ];

  // --- pages --------------------------------------------------------------------------------------------------------------------------------------
  const paged = () => spec(undefined, {
    pages: [{ key: 'notes', name: 'Notes', purpose: 'A page of notes.', dataSources: [LOG], source: { kind: 'tsx', codeFile: 'NotesPage.tsx' } }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: LOG, title: 'Logs' }, { page: 'notes', title: 'Notes' }] }] }] },
  });
  const idsOf = (ctx, name = 'Notes') => {
    const [app] = ctx.org.find('appmodules', (x) => x.name === 'Rows');
    const [page] = [...ctx.org.pageServer.state.projects].find(([, p]) => p.name === name) || [];
    if (!app || (!page && name === 'Notes')) throw new Error('the app or its page is not there');
    return { app: app.appmoduleid, page };
  };
  const wordsIn = (files) => (files || []).filter((f) => /page\.tsx$/.test(f.filename) && f.content).map((f) => (/>([^<]*)</.exec(Buffer.from(f.content).toString('utf8')) || ['', '?'])[1]);
  // The words on the page and its model, as it is saved and as people see it. `theirs`: another person saved the page, and no command was told to write over that.
  const modelIn = (files) => (files || []).filter((f) => /config\.json$/.test(f.filename) && f.content).map((f) => JSON.parse(Buffer.from(f.content).toString('utf8')).model || 'no model');
  const pagesOf = (kept) => ({ ctx }) => { const page = pageLines(ctx); return { page, wrong: kept.theirs && !page.some((line) => line.includes(kept.theirs) && line.includes(' saved: ')) ? [`what another person saved on the page is gone: ${kept.theirs}`] : [] }; };
  const pageLines = (ctx) => [...ctx.org.pageServer.state.projects].flatMap(([id, p]) => [
    ...[['saved', ctx.org.pageServer.filesOf(id)], ['published', (ctx.org.pageServer.publishedPages.get(id) || {}).files]].flatMap(([side, files]) => wordsIn(files).map((text) => `page ${p.name} ${side}: ${text}, ${modelIn(files).join()}`)),
  ]).sort();
  const publish = ({ method, path: at }) => method === 'POST' && at === '/PublishXml';
  const upload = ({ step }, kept = {}) => (name, text, more = {}) => step(name, 'genpage-upload.js', (ctx) => {
    const { app, page } = idsOf(ctx, more.create ? 'Second' : 'Notes');
    return ['--env', ENVIRONMENT, '--app-id', app, ...(more.create ? ['--name', 'Second'] : []), ...(page ? ['--page-id', page] : []), '--code-file', path.join(ctx.app, 'upload.tsx'), '--prompt', 'p', '--agent-message', 'm', '--app-dir', ctx.app, ...(more.extra || [])];
  }, { ...more, more: pagesOf(kept), then: async (hand) => { fs.writeFileSync(path.join(hand.ctx.app, 'upload.tsx'), PAGE.replace('Notes<', `${text}<`)); if (more.then) kept.theirs = more.then(hand); if ((more.extra || []).includes('--overwrite-deployed')) kept.theirs = null; } });
  // Another person saves the page: its text, or its model.
  const saves = (name, change) => (what, said) => ({ ctx }) => { const { pageServer } = ctx.org; const { page } = idsOf(ctx, name); const file = pageServer.filesOf(page).find((f) => what.test(f.filename)); pageServer.otherWorkspaceDraft(page, file.filename, change(Buffer.from(file.content).toString('utf8'))); return said; };
  const theirText = (name) => saves(name, (text) => text.replace(/>[^<]*</, '>Theirs<'))(/page\.tsx$/, 'Theirs');
  const theirModel = (name) => saves(name, (text) => JSON.stringify({ ...JSON.parse(text), model: 'their-model' }))(/config\.json$/, 'their-model');
  // An upload that wrote the page and whose publish was refused, and what a maker does next. The first upload is the one that makes the file the page's own.
  const refusedPublish = (o, kept) => [o.build('first', { rows: false }), upload(o, kept)('earlier', 'Before', { extra: ['--overwrite-deployed'] }), upload(o, kept)('publish-refused', 'Mine', { meets: [o.rules.refused(publish)] })];
  const pages = [
    scenario('page-publish-failed', 'the publish of an upload is refused; the same command again', paged(), (o) => { const kept = {}; return [...refusedPublish(o, kept), upload(o, kept)('same', 'Mine')]; }),
    ...[['text', theirText], ['model', theirModel]].map(([what, theirs]) => scenario(`page-publish-failed-their-${what}`, `the publish of an upload is refused, another person saves the ${what} of the page, and the same command again; then told to write over it`, paged(), (o) => {
      const kept = {};
      return [...refusedPublish(o, kept), upload(o, kept)('same', 'Mine', { then: theirs('Notes') }), upload(o, kept)('write-over', 'Mine', { extra: ['--overwrite-deployed'] })];
    })),
    ...[['', null], ['-their-model', theirModel]].map(([what, theirs]) => scenario(`page-create-publish-failed${what}`, `the publish of a new page is refused${theirs ? ', another person sets its model' : ''}; the same command with the page's id, as the command says`, paged(), (o) => {
      const kept = {};
      return [o.build('first', { rows: false }), upload(o, kept)('publish-refused', 'Second', { create: true, meets: [o.rules.refused(publish)] }), upload(o, kept)('finish', 'Second', { create: true, ...(theirs ? { then: theirs('Second') } : {}) })];
    })),
  ];

  // --- a page put into a solution ----------------------------------------------------------------------------------------------------------------
  const holds = ({ ctx }) => ({ solution: ctx.org.solutionComponents().filter((c) => c._solutionid_value === (ctx.org.find('solutions', (s) => s.uniquename === 'ContosoSecond')[0] || {}).solutionid).map((c) => `ContosoSecond holds a component of type ${c.componenttype}`).sort() });
  const adds = ({ method, path: at }) => method === 'POST' && at === '/AddSolutionComponent';
  const solution = scenario('add-page-stops-part-way', 'an app and its page are put into another solution, and the second one is refused; the same command again', paged(), ({ build, step, rules }) => {
    const put = (name, more) => step(name, 'add-page-to-solution.js', (ctx) => { const { app, page } = idsOf(ctx); return [ENVIRONMENT, 'ContosoSecond', app, '--page-ids', page]; }, { ...more, more: holds });
    return [build('first', { rows: false }), step('second-solution', 'provision-solution.js', () => [ENVIRONMENT, 'ContosoSecond', 'Contoso Second']),
      put('refused-at-the-second', { meets: [rules.refusedAt(adds, 2, refusal(403, '0x80040220', 'Principal user is missing prvWriteSolution privilege'))] }), put('same')];
  });
  return [...rows, ...pages, solution];
}

module.exports = { rowScenarios };
