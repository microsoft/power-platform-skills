'use strict';
// What each version LEAVES BEHIND (states) and what the next version is asked to do FIRST with it (readers). Both are command lines as a maker
// or an agent runs them; nothing here writes a workspace file by hand, translates a record or adds a field a version did not write.
//
// The App Spec, the grants it needs, the page source and the other maker's work are the suite's own (helpers/lifecycle-harness.js), and the
// repair rows are the suite's fake (helpers/data-fix-org.js).
const fs = require('node:fs');
const path = require('node:path');
const { ENVIRONMENT } = require('./setup.js');

const TURN = '6f1c2a4e-9b3d-47a1-b85c-0e2f7d914a63';
const PAGE = 'Kitchen Page';
const NEW_COLUMN = 'contoso_regress';
const PCF_TEMPLATE = 'field-standard';

function makeCatalogue(v) {
  const life = v.helper('lifecycle-harness');
  const kitchen = () => life.kitchenSinkSpec();
  // Declared view and chart under stable ids: the store of managed bindings, its journal of attempts, and what a managed download restores.
  const managed = () => ({
    schemaVersion: 2, minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1',
    solution: { uniqueName: 'ContosoManaged', displayName: 'Contoso Managed', publisherPrefix: 'contoso' },
    app: { name: 'Managed Desk', description: 'Declared artifacts.' },
    entities: [{
      schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_notes', displayName: 'Notes', type: 'Text' }, { schemaName: 'contoso_priority', displayName: 'Priority', type: 'Choice', options: ['Low', 'High'] }],
    }],
    views: [{ entity: 'contoso_ticket', name: 'Declared Tickets', reconcile: 'declared', columns: ['contoso_name', 'contoso_notes'], sort: [{ attr: 'contoso_name', dir: 'asc' }] }],
    charts: [{ entity: 'contoso_ticket', name: 'Tickets by Priority', reconcile: 'declared', chartType: 'Pie', groupBy: 'contoso_priority', measure: 'count' }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Tickets', subAreas: [{ entity: 'contoso_ticket', title: 'Tickets' }] }] }] },
  });
  const SPECS = {
    kitchen: { spec: kitchen, grants: life.KITCHEN_SINK_GRANT_KEYS },
    managed: { spec: managed, grants: [] },
  };
  const uniqueName = (kind) => life.appUniqueName(SPECS[kind].spec());

  // --- the app folder ---------------------------------------------------------------------------------------------------------------
  const layDown = (kind) => (ctx) => {
    fs.writeFileSync(path.join(ctx.app, 'app-spec.json'), `${JSON.stringify(SPECS[kind].spec(), null, 2)}\n`);
    if (kind === 'kitchen') fs.writeFileSync(path.join(ctx.app, 'KitchenPage.tsx'), life.PAGE_SOURCE);
  };
  const specFile = (ctx) => path.join(ctx.app, 'app-spec.json');
  // An edit a maker makes to whatever spec is in the folder, authored or downloaded: a text of the app, a new column (in a declared view too),
  // and the source of the page. `mark` tells one edit from the next.
  const edit = (mark) => (ctx) => {
    const spec = JSON.parse(fs.readFileSync(specFile(ctx), 'utf8'));
    spec.app.description = `Edited by the ${mark} edit.`;
    const table = spec.entities.find((e) => /^contoso_(?:project|ticket)$/i.test(e.schemaName));
    const column = `${NEW_COLUMN}_${mark}`;
    if (!table.columns.some((c) => c.schemaName === column)) table.columns.push({ schemaName: column, displayName: `Regress ${mark}`, type: 'Text' });
    for (const view of spec.views || []) if (view.reconcile === 'declared') view.columns.push(column);
    for (const page of spec.pages || []) {
      const file = path.join(ctx.app, page.source.codeFile);
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Kitchen<', `Kitchen ${mark}<`));
    }
    fs.writeFileSync(specFile(ctx), `${JSON.stringify(spec, null, 2)}\n`);
    ctx.edits = [...(ctx.edits || []), { mark, column, table: table.schemaName.toLowerCase() }];
  };

  // --- command lines ----------------------------------------------------------------------------------------------------------------
  // Only for grants the spec in the folder declares: a downloaded spec holds none, and an approval that matches nothing is refused.
  const keys = (ctx, tree, kind, given) => (given && tree.grantKeys && fs.readFileSync(specFile(ctx), 'utf8').includes('Kitchen Planner') ? SPECS[kind].grants.flatMap((k) => ['--authorize', k]) : []);
  const base = (ctx) => ['--env', ENVIRONMENT, '--spec', `@${specFile(ctx)}`];
  const build = (tree, kind, { id = 'build', extra = [], granted = false, ...more } = {}) => ({
    id, tree, script: 'build-model-app.js', args: (ctx) => [...base(ctx), '--apply', '--publish', ...(kind === 'kitchen' ? ['--sample-data'] : []), ...extra, ...keys(ctx, tree, kind, granted)], ...more,
  });
  const plan = (tree) => ({ id: 'plan', tree, script: 'build-model-app.js', args: base });
  const verify = (tree, id = 'verify') => ({ id, tree, script: 'verify-model-app.js', args: base });
  const download = (tree, kind, { id = 'download', out = 'out', extra = () => [], ...more } = {}) => ({
    id, tree, script: 'download-model-app.js', args: (ctx) => ['--env', ENVIRONMENT, '--app', uniqueName(kind), '--out', path.join(ctx.run, out), ...extra(ctx)], ...more,
  });
  const teardown = (tree, { id = 'teardown', apply = true, ...more } = {}) => ({
    id, tree, script: 'teardown-model-app.js', args: (ctx) => [...base(ctx), ...(apply ? ['--apply', '--allow-destructive'] : [])], ...more,
  });
  const store = (ctx) => {
    const dir = path.join(ctx.run, 'app', '.maker-workspace');
    const file = fs.readdirSync(dir).find((f) => /^managed-bindings\..*\.json$/.test(f));
    if (!file) throw new Error(`no managed binding store in ${dir}: ${fs.readdirSync(dir).join(', ')}`);
    return path.join(dir, file);
  };
  const inFolder = (name) => (ctx) => { ctx.app = path.join(ctx.run, name); };

  // --- a page edit bound to a turn ----------------------------------------------------------------------------------------------------
  const turn = (tree, { id = 'turn', text = 'Turn', ...more } = {}) => ({
    id, tree, script: 'genpage-upload.js',
    before: (ctx) => fs.writeFileSync(path.join(ctx.app, 'turn.tsx'), life.PAGE_SOURCE.replace('Kitchen<', `${text}<`)),
    args: (ctx) => {
      const [app] = ctx.org.find('appmodules', (row) => String(row.uniquename).toLowerCase() === uniqueName('kitchen').toLowerCase());
      const [page] = [...ctx.org.pageServer.state.projects].find(([, project]) => project.name === PAGE) || [];
      if (!app || !page) throw new Error(`the app or its page is not there (app ${Boolean(app)}, page ${Boolean(page)})`);
      return ['--env', ENVIRONMENT, '--app-id', app.appmoduleid, '--page-id', page, '--code-file', path.join(ctx.app, 'turn.tsx'), '--prompt', 'p', '--agent-message', 'm', '--overwrite-deployed', '--turn-id', TURN, '--app-dir', ctx.app];
    },
    ...more,
  });

  // --- a reviewed row repair -------------------------------------------------------------------------------------------------------
  const printed = (ctx, id) => {
    const step = [...ctx.steps].reverse().find((s) => s.id === id);
    if (!step) throw new Error(`no step ${id} ran before this one`);
    return JSON.parse(step.stdout);
  };
  const fix = (tree, verb, { id = `fix-${verb}`, more = () => [], ...rest } = {}) => ({
    id, tree, script: 'data-fix.js', service: 'data-fix', args: (ctx) => [verb, '--env', ENVIRONMENT, '--app-dir', ctx.app, ...more(ctx)], ...rest,
  });
  const fixPlan = (tree) => fix(tree, 'plan', { more: () => ['--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', '{"contoso_note":"fixed"}', '--max-rows', '10'] });
  const approved = (ctx) => { const p = printed(ctx, 'fix-plan'); return ['--plan-id', p.planId, '--approve', p.planDigest]; };
  const fixApply = (tree, more = {}) => fix(tree, 'apply', { more: approved, ...more });
  const fixResume = (tree, id = 'fix-resume') => fix(tree, 'resume', { id, more: approved });
  // A revert is asked twice: the first names what it would put back and its digest, the second approves that digest.
  const fixRevertPlan = (tree) => fix(tree, 'revert', { id: 'fix-revert-plan', more: (ctx) => ['--plan-id', printed(ctx, 'fix-plan').planId] });
  const fixRevert = (tree) => fix(tree, 'revert', { id: 'fix-revert', more: (ctx) => ['--plan-id', printed(ctx, 'fix-plan').planId, '--approve', printed(ctx, 'fix-revert-plan').revertDigest] });

  // --- a control project ----------------------------------------------------------------------------------------------------------
  const project = (ctx) => path.join(ctx.app, 'StarRating');
  const pcf = (tree, id, script, args) => ({ id, tree, plugin: 'pcf', script, args });
  const intentFrom = path.join(v.T.pcf, 'scripts', 'tests', 'fixtures', 'pcf-verify', '001-intent-field-clean', 'pcf-intent.json');
  const intent = (ctx) => path.join(ctx.app, 'pcf-intent.json');
  const scaffold = (tree) => ({
    ...pcf(tree, 'pcf-scaffold', 'pcf-scaffold.js', (ctx) => ['--template', PCF_TEMPLATE, '--namespace', 'Contoso.Controls', '--name', 'StarRating', '--out', project(ctx)]),
    before: (ctx) => fs.copyFileSync(intentFrom, intent(ctx)),
  });
  const pcfPlan = (tree, id = 'pcf-plan') => pcf(tree, id, 'write-pcf-plan.js', (ctx) => ['--intent', `@${intent(ctx)}`, '--out', path.join(ctx.app, 'pcf-plan.md')]);

  // ---------------------------------------------------------------------------------------------------------------------------------
  // STATES. `writes(W)` are the steps version W runs; `readers` name what is asked of the reader first (each a cell of its own, from the same
  // state made again). A writer step that is cut may end as it likes; every other one must succeed.
  const first = (kind) => ({ before: layDown(kind) });
  const cutBuild = (cut) => (W) => [build(W, 'kitchen', { ...first('kitchen'), id: 'build-cut', cut })];
  const AFTER_BUILD = ['plan', 'verify', 'rebuild', 'edit', 'changed-only', 'download', 'teardown-plan', 'teardown', 'rebuild-same-command', 'edit-same-command'];
  const AFTER_CUT = ['plan', 'rebuild-twice', 'teardown'];
  const STATES = [
    { id: 'built', kind: 'kitchen', writes: (W) => [build(W, 'kitchen', first('kitchen'))], readers: AFTER_BUILD },
    { id: 'certified', kind: 'kitchen', writes: (W) => [build(W, 'kitchen', { ...first('kitchen'), extra: ['--changed-only'] })], readers: ['changed-only', 'edit-page-only', 'edit'] },
    { id: 'edited-unbuilt', kind: 'kitchen', writes: (W) => [build(W, 'kitchen', first('kitchen'))], beforeReader: edit('one'), readers: ['plan', 'rebuild', 'changed-only'] },
    { id: 'managed', kind: 'managed', writes: (W) => [build(W, 'managed', first('managed'))], readers: ['plan', 'verify', 'rebuild', 'edit', 'download-managed', 'teardown'] },
    { id: 'managed-cut-view', kind: 'managed', writes: (W) => [build(W, 'managed', { ...first('managed'), id: 'build-cut', cut: { how: 'after', method: 'POST', path: /\/savedqueries(?:\?|$)/ } })], readers: AFTER_CUT },
    { id: 'managed-cut-view-unsent', kind: 'managed', writes: (W) => [build(W, 'managed', { ...first('managed'), id: 'build-cut', cut: { how: 'before', method: 'POST', path: /\/savedqueries(?:\?|$)/ } })], readers: ['rebuild-twice'] },
    { id: 'cut-table', kind: 'kitchen', writes: cutBuild({ how: 'after', method: 'POST', path: /\/EntityDefinitions(?:\?|$)/, nth: 2 }), readers: AFTER_CUT },
    { id: 'cut-table-receipt', kind: 'kitchen', writes: cutBuild({ how: 'receipt', method: 'POST', path: /\/EntityDefinitions(?:\?|$)/, nth: 1 }), readers: ['rebuild-twice'] },
    // Three views are created side by side, so which one a cut meets first is chance: the view is named, and what a rebuild makes of it depends on it.
    { id: 'cut-view', kind: 'kitchen', writes: cutBuild({ how: 'after', method: 'POST', path: /\/savedqueries(?:\?|$)/, body: /"name":"Open Tasks"/ }), readers: AFTER_CUT },
    { id: 'cut-view-projects', kind: 'kitchen', writes: cutBuild({ how: 'after', method: 'POST', path: /\/savedqueries(?:\?|$)/, body: /"name":"Open Projects"/ }), readers: ['rebuild-twice'] },
    { id: 'cut-form', kind: 'kitchen', writes: cutBuild({ how: 'after', method: 'POST', path: /\/systemforms(?:\?|$)/ }), readers: ['rebuild-twice'] },
    { id: 'cut-app-unsent', kind: 'kitchen', writes: cutBuild({ how: 'before', method: 'POST', path: /\/appmodules(?:\?|$)/ }), readers: ['rebuild-twice'] },
    { id: 'cut-app', kind: 'kitchen', writes: cutBuild({ how: 'after', method: 'POST', path: /\/appmodules(?:\?|$)/ }), readers: AFTER_CUT },
    { id: 'cut-app-late', kind: 'kitchen', writes: cutBuild({ how: 'late', method: 'POST', path: /\/appmodules(?:\?|$)/ }), readers: ['rebuild-twice'] },
    { id: 'cut-page', kind: 'kitchen', writes: cutBuild({ how: 'after', path: /\/\$batch$/, body: /uxagentproject/i }), readers: AFTER_CUT },
    { id: 'cut-page-unsent', kind: 'kitchen', writes: cutBuild({ how: 'before', path: /\/\$batch$/, body: /uxagentproject/i }), readers: ['rebuild-twice'] },
    { id: 'cut-page-late', kind: 'kitchen', writes: cutBuild({ how: 'late', path: /\/\$batch$/, body: /uxagentproject/i }), readers: ['rebuild-twice'] },
    { id: 'cut-webresource', kind: 'kitchen', writes: cutBuild({ how: 'after', method: 'POST', path: /\/webresourceset(?:\?|$)/ }), readers: ['rebuild-twice'] },
    { id: 'cut-dashboard', kind: 'kitchen', writes: cutBuild({ how: 'after', method: 'POST', path: /\/systemforms(?:\?|$)/, nth: 5 }), readers: ['rebuild-twice'] },
    { id: 'cut-publish', kind: 'kitchen', writes: cutBuild({ how: 'after', method: 'POST', path: /\/PublishXml$/ }), readers: ['rebuild-twice'] },
    { id: 'cut-role', kind: 'kitchen', writes: cutBuild({ how: 'after', method: 'POST', path: /\/roles(?:\?|$)/ }), readers: ['rebuild-twice'] },
    { id: 'cut-teardown', kind: 'kitchen', writes: (W) => [build(W, 'kitchen', first('kitchen')), teardown(W, { id: 'teardown-cut', cut: { how: 'after', method: 'DELETE', nth: 4 } })], readers: ['teardown-twice'] },
    { id: 'downloaded', kind: 'kitchen', writes: (W) => [build(W, 'kitchen', first('kitchen')), download(W, 'kitchen')], beforeReader: inFolder('out'), readers: ['plan', 'verify', 'rebuild', 'edit', 'download-again', 'teardown-plan'] },
    { id: 'downloaded-full', kind: 'kitchen', writes: (W) => [build(W, 'kitchen', first('kitchen')), download(W, 'kitchen', { extra: () => ['--include-capabilities', '--allow-lossy-download'] })], beforeReader: inFolder('out'), readers: ['plan', 'rebuild', 'edit'] },
    { id: 'downloaded-managed', kind: 'managed', writes: (W) => [build(W, 'managed', first('managed')), download(W, 'managed', { extra: (ctx) => ['--include-managed', '--managed-manifest', store(ctx)] })], beforeReader: inFolder('out'), readers: ['plan', 'verify', 'rebuild', 'download-again'] },
    { id: 'cut-download', kind: 'kitchen', writes: (W) => [build(W, 'kitchen', first('kitchen')), download(W, 'kitchen'), download(W, 'kitchen', { id: 'download-cut', cut: { how: 'before', any: true, nth: 25 } })], beforeReader: inFolder('out'), readers: ['download-again', 'rebuild'] },
    { id: 'fix-planned', kind: 'fix', writes: (W) => [fixPlan(W)], readers: ['fix-apply'] },
    { id: 'fix-applied', kind: 'fix', writes: (W) => [fixPlan(W), fixApply(W)], readers: ['fix-revert', 'fix-resume', 'fix-apply'] },
    // A revert that one version showed for approval and another is handed; and a repair that is over, which nothing may take up again.
    { id: 'fix-reviewed', kind: 'fix', writes: (W) => [fixPlan(W), fixApply(W), fixRevertPlan(W)], readers: ['fix-approved-revert'] },
    { id: 'fix-reverted', kind: 'fix', writes: (W) => [fixPlan(W), fixApply(W), fixRevertPlan(W), fixRevert(W)], readers: ['fix-resume', 'fix-apply'] },
    { id: 'fix-cut-sent', kind: 'fix', writes: (W) => [fixPlan(W), fixApply(W, { id: 'fix-apply-cut', cut: { how: 'after', path: /\/\$batch$/ } })], readers: ['fix-resume', 'fix-apply'] },
    { id: 'fix-cut-unsent', kind: 'fix', writes: (W) => [fixPlan(W), fixApply(W, { id: 'fix-apply-cut', cut: { how: 'before', path: /\/\$batch$/ } })], readers: ['fix-resume'] },
    { id: 'turn', kind: 'kitchen', writes: (W) => [build(W, 'kitchen', first('kitchen')), turn(W)], readers: ['turn-same', 'turn-other'] },
    { id: 'cut-turn', kind: 'kitchen', writes: (W) => [build(W, 'kitchen', first('kitchen')), turn(W, { id: 'turn-cut', cut: { how: 'after', path: /\/\$batch$/ } })], readers: ['turn-same', 'turn-other'] },
    { id: 'cut-turn-unsent', kind: 'kitchen', writes: (W) => [build(W, 'kitchen', first('kitchen')), turn(W, { id: 'turn-cut', cut: { how: 'before', path: /\/\$batch$/ } })], readers: ['turn-same'] },
    { id: 'pcf-project', kind: 'pcf', writes: (W) => [scaffold(W), pcfPlan(W, 'pcf-plan-first')], readers: ['pcf-lint', 'pcf-plan', 'pcf-gates', 'pcf-upgrade', 'pcf-scaffold-over'] },
  ];

  // READERS. `steps(X, kind)` — the first is what is judged; the rest prove what it left. `reads`: it may change nothing at all in the
  // environment, and in the folder only `mayWrite`. `mustRefuse`: refusing is the right answer, whoever wrote the state.
  const granted = { granted: true };
  const SETTLED = [/^app\/\.data-fix\/[0-9a-f-]+\/(?:journal-\d+-apply-result|result-\d+-apply)\.json$/];
  const READERS = {
    plan: { reads: true, steps: (X) => [plan(X)] },
    verify: { reads: true, steps: (X) => [verify(X)] },
    rebuild: { steps: (X, kind) => [build(X, kind, { id: 'rebuild', ...granted }), verify(X)] },
    // The command line of the version before, unchanged: no approval is given that only this version knows, so a new one it asks for shows.
    'rebuild-same-command': { steps: (X, kind) => [build(X, kind, { id: 'rebuild-same-command' }), verify(X)] },
    'edit-same-command': { steps: (X, kind) => [build(X, kind, { id: 'edit-same-command', before: edit('two') }), verify(X)] },
    'rebuild-twice': { steps: (X, kind) => [build(X, kind, { id: 'rebuild', ...granted }), build(X, kind, { id: 'rebuild-again', ...granted }), verify(X)] },
    edit: { steps: (X, kind) => [build(X, kind, { id: 'edit', before: edit('two'), extra: ['--verify'], ...granted }), verify(X)] },
    'edit-page-only': {
      steps: (X, kind) => [build(X, kind, {
        id: 'edit-page', extra: ['--changed-only'], ...granted,
        before: (ctx) => fs.writeFileSync(path.join(ctx.app, 'KitchenPage.tsx'), life.PAGE_SOURCE.replace('Kitchen<', 'Kitchen page only<')),
      }), verify(X)],
    },
    'changed-only': { steps: (X, kind) => [build(X, kind, { id: 'changed-only', extra: ['--changed-only'], ...granted }), verify(X)] },
    download: { downloads: 'again', steps: (X, kind) => [download(X, kind, { out: 'again' })] },
    'download-again': { downloads: 'out', steps: (X, kind) => [download(X, kind)] },
    'download-managed': { downloads: 'again', steps: (X, kind) => [download(X, kind, { out: 'again', extra: (ctx) => ['--include-managed', '--managed-manifest', store(ctx)] })] },
    'teardown-plan': { reads: true, steps: (X) => [teardown(X, { id: 'teardown-plan', apply: false })] },
    teardown: { tearsDown: true, steps: (X) => [teardown(X)] },
    'teardown-twice': { tearsDown: true, steps: (X) => [teardown(X), teardown(X, { id: 'teardown-again' })] },
    // A repair settles the record of the apply that was cut, on disk only, before it says that nothing is left to send.
    'fix-apply': { mayWrite: SETTLED, steps: (X) => [fixApply(X)] },
    'fix-resume': { mayWrite: SETTLED, steps: (X) => [fixResume(X), fixResume(X, 'fix-resume-again')] },
    'fix-revert': { steps: (X) => [fixRevertPlan(X), fixRevert(X)], judged: 1 },
    'fix-approved-revert': { steps: (X) => [fixRevert(X)] },
    'turn-same': { steps: (X) => [turn(X, { id: 'turn-same' }), turn(X, { id: 'turn-same-again' })] },
    'turn-other': { mustRefuse: true, steps: (X) => [turn(X, { id: 'turn-other', text: 'Another turn' })] },
    'pcf-lint': { reads: true, steps: (X) => [pcf(X, 'pcf-lint', 'lint-pcf.js', (ctx) => ['--project', project(ctx)])] },
    'pcf-plan': { steps: (X) => [pcfPlan(X)] },
    'pcf-gates': { reads: true, steps: (X) => [pcf(X, 'pcf-gates', 'pcf-gates.js', (ctx) => ['--project', project(ctx), '--skip', 'lint,test,build'])] },
    'pcf-upgrade': { reads: true, steps: (X) => [pcf(X, 'pcf-upgrade', 'pcf-upgrade.js', (ctx) => ['--project', project(ctx)])] },
    'pcf-scaffold-over': { mustRefuse: true, steps: (X) => [{ ...scaffold(X), id: 'pcf-scaffold-over', before: undefined }] },
  };

  // RELAYS: one app handed on between versions, edited by each. The last version then verifies it and takes it down.
  const RELAYS = [['R', 'P', 'T'], ['R', 'T', 'P'], ['P', 'T', 'P'], ['T', 'P', 'T']];
  const relay = (order, kind = 'kitchen') => {
    const [a, b, c] = order.map((label) => v[label]);
    return [build(a, kind, first(kind)), build(b, kind, { id: 'edit-one', before: edit('one'), granted: true }), build(c, kind, { id: 'edit-two', before: edit('two'), granted: true }), verify(c), teardown(c)];
  };

  return { STATES, READERS, RELAYS, relay, seed: (ctx) => life.seedForeignWork(ctx.org) };
}

// What these states do not make, said with the result: a gap that is not listed would read as covered.
const NOT_COVERED = [
  'configuration items (environment variables, connection references, Custom APIs) and their create receipts: measure() makes a fake environment without them',
  'declared forms, dashboards, business rules and process flows left half settled (the managed states hold a declared view and chart)',
  'two processes racing for one lease, and a lock whose owner is in another pid namespace',
  'a cut at a rename or in the middle of a file write (only the row repair has such moments: helpers/stop-at-preload.js)',
  'pcf-receipt.json: pcf-push writes it and no script of any version reads it back',
  'the state that versions before R wrote (helpers/old-workspaces.js and previous-bundle.js cover older ones in the suite)',
];

module.exports = { makeCatalogue, NOT_COVERED };
