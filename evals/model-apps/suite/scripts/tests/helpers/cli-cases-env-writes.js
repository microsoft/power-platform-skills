'use strict';
// Characterization cases for the scripts that write an environment or that only work against one: genpage, genpage-upload, genpage-base
// (its `check`; `record` is offline), genpage-shared-check, configuration-recovery, data-fix, provision-solution, provision-entities, add-page-to-solution, teardown-model-app,
// download-model-app, plan-app-promotion, smoke-eval, and the live modes of build-model-app and verify-model-app (their offline runs are
// pinned by engine-facade-goldens.test.js). A successful run is recorded where a fake the plugin's own tests use can drive the script as a
// child process (helpers/fake-genpage-preload.js, helpers/data-fix-org-preload.js); otherwise the failure paths the generic fake Power
// Platform can answer are recorded (a refused sign-in, a missing resource, a throttled answer, no answer at all), and with no `az` on PATH.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { write, copy, withBom, contract } = require('./cli-case-kit.js');
const { ENV, dvFailures } = require('./cli-cases-env-reads.js');
const { APP_ID, APP_EXISTING_PAGE_ID, APP_VIEW_ID } = require('./fake-genpage-server.js');

const HELPERS = __dirname;
const PLUGIN = path.resolve(PLUGIN_ROOT);
const SAMPLES = path.join(PLUGIN, 'samples');
const SPEC = path.join(SAMPLES, 'app-spec.support-desk.json');
const preload = (name) => path.join(HELPERS, name);
// The fake Power Platform answers at once but does not fake the client's wait between retries, so a throttled or unanswered request
// costs these scripts their real backoff (30 s to over two minutes a run, as measured). Their refused sign-in and missing resource are
// recorded; the retried answers are pinned for the scripts that give up quickly, and for these by their own unit tests.
const SLOW_TO_FAIL = ['401', '404'];

// --- genpage.js over helpers/fake-genpage-preload.js -----------------------------------------------------------------------------
const P1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const P2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MISSING = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PAGES = [
  { id: P1, name: '\u00dcberblick \u2014 \u00dcbersicht', source: 'export default function Page() { return <div>Gr\u00fc\u00dfe</div>; }\r\n', config: { dataSources: ['account'], model: '' }, prompt: 'Make an overview' },
  { id: P2, name: 'alpha', config: { dataSources: ['account'], model: '' }, prompt: 'Two' },
  { id: APP_EXISTING_PAGE_ID, name: 'Existing', config: { dataSources: ['account'], model: '' }, prompt: 'In the app' },
];
const genpageOrg = (script, id, argv, world, extra = {}) => ({ script, id, argv, preload: preload('fake-genpage-preload.js'), ...extra, env: { FAKE_GENPAGE: JSON.stringify(world), ...(extra.env || {}) } });

function genpage() {
  const script = 'genpage.js';
  const g = (id, argv, world = { pages: PAGES }, extra) => genpageOrg(script, id, argv, world, extra);
  const local = (ctx) => write(ctx, 'local/page.tsx', 'export default function Page() { return <div>Gr\u00fc\u00dfe</div>; }\n');
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['unknown-command', ['publish', '--env', ENV]],
      ['list-without-env', ['list']],
      ['list-env-without-value', ['list', '--env']],
      ['list-bad-env', ['list', '--env', 'contoso']],
      ['list-unknown-flag', ['list', '--env', ENV, '--bogus', 'x']],
      ['list-bad-app-id', ['list', '--env', ENV, '--app-id', 'not-a-guid']],
      ['download-without-output-directory', ['download', '--env', ENV, '--page-id', P1]],
      ['download-bad-page-id', ['download', '--env', ENV, '--page-id', 'nope', '--output-directory', 'out']],
      ['types-without-data-sources', ['types', '--env', ENV, '--output-file', 'out/t.ts']],
      ['types-bad-detail', ['types', '--env', ENV, '--data-sources', 'account', '--output-file', 'out/t.ts', '--detail', 'all']],
      ['add-to-app-without-app-id', ['add-to-app', '--env', ENV, '--page-id', P2]],
      ['add-to-app-draft-with-value', ['add-to-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2, '--draft', 'yes']],
      ['delete-without-page-id', ['delete', '--env', ENV]],
      ['prepare-without-file', ['prepare-compiler-refresh', '--env', ENV, '--page-id', P1, '--output-file', 'out/base.tsx']],
      ['list-no-az', ['list', '--env', ENV]],
    ]),
    g('fake/list', ['list', '--env', ENV]),
    g('fake/list-in-app', ['list', '--env', ENV, '--app-id', APP_ID], { pages: PAGES, app: { savedOnly: [P2] } }),
    g('fake/list-in-app-unpublished', ['list', '--env', ENV, '--app-id', APP_ID, '--include-unpublished'], { pages: PAGES, app: { savedOnly: [P2] } }),
    g('fake/download', ['download', '--env', ENV, '--page-id', `${P1},${P2}`, '--output-directory', 'out']),
    g('fake/download-missing-page', ['download', '--env', ENV, '--page-id', `${P1},${MISSING}`, '--output-directory', 'out']),
    g('fake/types', ['types', '--env', ENV, '--data-sources', 'Account', '--output-file', 'out/RuntimeTypes.ts']),
    g('fake/types-unknown-table', ['types', '--env', ENV, '--data-sources', 'account,NoSuchTable', '--output-file', 'out/RuntimeTypes.ts']),
    g('fake/add-to-app', ['add-to-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2], { pages: PAGES, app: true }),
    g('fake/add-to-app-draft', ['add-to-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2, '--draft'], { pages: PAGES, app: true }),
    g('fake/add-to-app-retitle', ['add-to-app', '--env', ENV, '--app-id', APP_ID, '--page-id', APP_EXISTING_PAGE_ID, '--title', 'New title'], { pages: PAGES, app: { views: [APP_VIEW_ID] } }),
    g('fake/add-to-app-publish-fails', ['add-to-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2], { pages: PAGES, app: { publishFailures: 1 } }),
    g('fake/remove-from-app-last-page', ['remove-from-app', '--env', ENV, '--app-id', APP_ID, '--page-id', APP_EXISTING_PAGE_ID], { pages: PAGES, app: true }),
    g('fake/remove-from-app', ['remove-from-app', '--env', ENV, '--app-id', APP_ID, '--page-id', P2], { pages: PAGES, app: { published: [P2] } }),
    g('fake/delete-in-app', ['delete', '--env', ENV, '--page-id', APP_EXISTING_PAGE_ID], { pages: PAGES, app: true }),
    g('fake/delete-unconfirmed', ['delete', '--env', ENV, '--page-id', P2], { pages: PAGES, app: true }),
    g('fake/delete', ['delete', '--env', ENV, '--page-id', P2, '--allow-destructive'], { pages: PAGES, app: true }),
    g('fake/prepare-compiler-refresh-differs', ['prepare-compiler-refresh', '--env', ENV, '--page-id', P1, '--file', 'local/page.tsx', '--output-file', 'out/base.tsx'], { pages: PAGES }, { setup: local }),
    g('fake/prepare-compiler-refresh', ['prepare-compiler-refresh', '--env', ENV, '--page-id', P1, '--file', 'local/page.tsx', '--output-file', 'out/base.tsx'], { pages: PAGES }, { setup: (ctx) => write(ctx, 'local/page.tsx', PAGES[0].source) }),
    ...[401, 403, 404, 429, 500].map((status) => g(`fake/list-refused-${status}`, ['list', '--env', ENV], { pages: PAGES, refuse: { status } })),
  ];
}

// --- genpage-upload.js: over the fake page tables when it can, else its contract ---------------------------------------------------
function genpageUpload() {
  const script = 'genpage-upload.js';
  const files = (ctx) => {
    copy(ctx, path.join(SAMPLES, '1-account-grid.tsx'), 'page.tsx');
    write(ctx, 'prompt.txt', 'Show accounts in a grid\n');
    write(ctx, 'message.txt', 'Here is your page.\n');
    write(ctx, 'name.txt', 'Accounts\n');
  };
  const base = ['--env', ENV, '--code-file', 'page.tsx', '--prompt-file', 'prompt.txt', '--agent-message-file', 'message.txt', '--name', 'Accounts', '--data-sources', 'account'];
  // A create makes the page's id fresh each run (randomUUID, before it validates anything, so a refusal names it too), and the marker it
  // writes beside the page carries that id and the time: those tokens are replaced. The fixed ids of the fake's pages and app are kept.
  const FIXED = new Set([P1, P2, MISSING, APP_ID, APP_EXISTING_PAGE_ID, APP_VIEW_ID]);
  const NEW_PAGE = [[/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, (id) => (FIXED.has(id) ? id : '<new id>')], ...RECORDED_AT];
  const c = (label, argv) => [label, argv, { setup: files, normalize: NEW_PAGE }];
  const fake = (id, argv, world, more) => genpageOrg(script, id, argv, world, { setup: (ctx) => { files(ctx); if (more) more(ctx); }, normalize: NEW_PAGE });
  // The source the fake seeds a page with when the page names none (helpers/fake-genpage-server.js, seedPage).
  const SEEDED_SOURCE = 'export default function Page() { return null; }\n';
  return [
    ...contract(script, [
      c('no-args', []),
      c('help', ['--help']),
      c('unknown-flag', [...base, '--bogus', 'x']),
      c('env-without-value', ['--env']),
      c('bad-env', ['--env', 'contoso', ...base.slice(2)]),
      c('without-code-file', base.filter((a, i) => i !== 2 && i !== 3)),
      c('without-prompt-file', base.filter((a, i) => i !== 4 && i !== 5)),
      c('without-agent-message-file', base.filter((a, i) => i !== 6 && i !== 7)),
      c('missing-code-file', ['--env', ENV, '--code-file', 'nowhere.tsx', ...base.slice(4)]),
      c('name-and-name-file', [...base, '--name-file', 'name.txt']),
      c('page-id-without-app-id', [...base, '--page-id', P2]),
      c('bad-page-id', [...base, '--app-id', APP_ID, '--page-id', 'not-a-guid']),
      c('bad-app-id', [...base, '--app-id', 'not-a-guid']),
      c('data-sources-and-clear', [...base, '--clear-data-sources']),
      c('draft-with-value', [...base, '--draft', 'yes']),
      c('no-az', base),
    ]),
    fake('fake/create', base, { pages: [] }),
    fake('fake/update', [...base, '--app-id', APP_ID, '--page-id', P2], { pages: PAGES, app: { published: [P2] } }, (ctx) => {
      // An update goes ahead only on a base: the marker a download left beside the file, naming the page as the fake deploys it.
      const { writeMarker, pageHash } = require('../../../../../../plugins/model-apps/scripts/host/genpage-base.js');
      const code = path.join(ctx.run, 'page.tsx');
      writeMarker(code, { pageId: P2, appId: APP_ID, deployedSha256: pageHash(SEEDED_SOURCE), localSha256: pageHash(fs.readFileSync(code, 'utf8')), source: 'download' });
    }),
    fake('fake/update-not-in-app', [...base, '--app-id', APP_ID, '--page-id', P2], { pages: PAGES, app: true }),
    fake('fake/refused-403', base, { pages: [], refuse: { status: 403 } }),
  ];
}

// --- genpage-base.js: `record` is offline; `check` reads the deployed page over the fake page tables -----------------------------------
// `record` stamps the marker it writes, and the line it prints, with the time it ran: that ISO timestamp is the one token replaced.
const RECORDED_AT = [[/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '<time>']];
function genpageBase() {
  const script = 'genpage-base.js';
  const page = (ctx) => copy(ctx, path.join(SAMPLES, '1-account-grid.tsx'), 'page.tsx');
  const local = (ctx) => write(ctx, 'page.tsx', 'export default function Page() { return <div>Gr\u00fc\u00dfe</div>; }\n');
  const rec = (label, argv, setup = page) => [label, argv, { setup, normalize: RECORDED_AT }];
  const checkArgv = ['check', '--env', ENV, '--app-id', APP_ID, '--page-id', P1, '--file', 'page.tsx'];
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['unknown-command', ['verify']],
      rec('record-without-page-id', ['record', '--file', 'page.tsx']),
      rec('record-without-file', ['record', '--page-id', P1]),
      rec('record-unknown-flag', ['record', '--page-id', P1, '--file', 'page.tsx', '--env', ENV]),
      rec('record-page-id-without-value', ['record', '--file', 'page.tsx', '--page-id']),
      rec('record-missing-file', ['record', '--page-id', P1, '--file', 'nowhere.tsx']),
      rec('record-bad-page-id', ['record', '--page-id', 'not-a-guid', '--file', 'page.tsx']),
      rec('record-bad-deployed-sha256', ['record', '--page-id', P1, '--file', 'page.tsx', '--deployed-sha256', 'xyz']),
      rec('check-without-env', ['check', '--app-id', APP_ID, '--page-id', P1, '--file', 'page.tsx']),
      rec('check-bad-env', ['check', '--env', 'contoso', '--app-id', APP_ID, '--page-id', P1, '--file', 'page.tsx']),
      rec('check-no-az', checkArgv, local),
    ]),
    { script, id: 'offline/record', argv: ['record', '--page-id', P1, '--file', 'page.tsx'], setup: page, normalize: RECORDED_AT },
    { script, id: 'offline/record-with-app-and-hash', argv: ['record', '--page-id', P1, '--app-id', APP_ID, '--file', 'page.tsx', '--deployed-sha256', 'a'.repeat(64)], setup: page, normalize: RECORDED_AT },
    { script, id: 'offline/record-bom-file', argv: ['record', '--page-id', P1, '--file', 'page.tsx'], setup: (ctx) => withBom(ctx, path.join(SAMPLES, '1-account-grid.tsx'), 'page.tsx'), normalize: RECORDED_AT },
    genpageOrg(script, 'fake/check-same', checkArgv, { pages: PAGES }, { setup: local, normalize: RECORDED_AT }),
    genpageOrg(script, 'fake/check-changed', checkArgv, { pages: PAGES }, { setup: (ctx) => write(ctx, 'page.tsx', 'export default function Page() { return <div>Edited</div>; }\n'), normalize: RECORDED_AT }),
    genpageOrg(script, 'fake/check-missing-page', ['check', '--env', ENV, '--app-id', APP_ID, '--page-id', MISSING, '--file', 'page.tsx'], { pages: PAGES }, { setup: local, normalize: RECORDED_AT }),
    genpageOrg(script, 'fake/check-refused-403', checkArgv, { pages: PAGES, refuse: { status: 403 } }, { setup: local, normalize: RECORDED_AT }),
  ];
}

// --- data-fix.js over helpers/data-fix-org-preload.js --------------------------------------------------------------------------------
// The fake org's rows are seeded with fixed ids (the fake would mint random ones), so every plan names the same rows.
const TICKETS = [0, 1, 2].map((i) => {
  const id = `00000000-0000-4000-8000-00000000000${i + 1}`;
  return [id, { contoso_ticketid: id, contoso_name: `Ticket ${i}`, contoso_note: `note-${i}`, contoso_status: i === 2 ? 'closed' : 'open', etag: `W/"${101 + i}"` }];
});
const DATA_FIX_STATE = { tickets: TICKETS, version: 103, identity: { UserId: '11111111-1111-4111-8111-111111111111', OrganizationId: '22222222-2222-4222-8222-222222222222', BusinessUnitId: '33333333-3333-4333-8333-333333333333' } };
function dataFix() {
  const script = 'data-fix.js';
  const planArgs = ['--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', JSON.stringify({ contoso_note: 'fixed' }), '--max-rows', '10'];
  const plan = ['plan', '--env', ENV, '--app-dir', 'app'];
  const PLAN_ID = '00000000-0000-4000-8000-0000000000aa';
  // A plan is named by a fresh random id and stamped with the time it was made, and its digest is taken over both: those three
  // tokens are replaced (the id wherever it appears: the plan's folder, its files, the review's heading). The rows' and the fake
  // identity's ids are fixed, and kept.
  const FIXED = new Set([PLAN_ID, ...TICKETS.map(([id]) => id), ...Object.values(DATA_FIX_STATE.identity)]);
  const PLAN = [
    [/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, (id) => (FIXED.has(id) ? id : '<plan id>')],
    [/("createdAt": ?")\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z"/g, '$1<time>"'],
    [/("planDigest": ?")[0-9a-f]{64}"/g, '$1<plan digest>"'],
  ];
  const org = (id, argv, state = DATA_FIX_STATE, setup) => ({
    script, id, argv, normalize: PLAN,
    preload: preload('data-fix-org-preload.js'),
    // The preload writes the fake's rows back into its state file as the process exits: that file is the fake's, so it lives next to the
    // run's folder rather than in it, where it would be recorded as an output of the script.
    setup: (ctx) => { fs.writeFileSync(`${ctx.run}.fake-org.json`, JSON.stringify(state)); fs.mkdirSync(path.join(ctx.run, 'app'), { recursive: true }); if (setup) setup(ctx); },
    env: (ctx) => ({ FAKE_DATA_FIX_ORG: `${ctx.run}.fake-org.json` }),
  });
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['unknown-verb', ['upsert', '--env', ENV]],
      ['plan-without-env', ['plan', '--app-dir', 'app', ...planArgs]],
      ['plan-without-app-dir', ['plan', '--env', ENV, ...planArgs]],
      ['plan-bad-env', ['plan', '--env', 'contoso', '--app-dir', 'app', ...planArgs]],
      ['plan-unknown-flag', [...plan, ...planArgs, '--bogus', 'x']],
      ['plan-set-without-value', [...plan, ...planArgs.slice(0, 4), '--set']],
      ['plan-without-max-rows', [...plan, ...planArgs.slice(0, 6)]],
      ['plan-max-rows-not-a-number', [...plan, ...planArgs.slice(0, 6), '--max-rows', 'ten']],
      ['plan-set-unparseable', [...plan, ...planArgs.slice(0, 4), '--set', '{contoso_note:', '--max-rows', '10']],
      ['plan-request-and-table', [...plan, '--request', 'request.json', ...planArgs]],
      ['plan-request-missing', [...plan, '--request', 'nowhere.json']],
      ['apply-without-approve', ['apply', '--env', ENV, '--app-dir', 'app', '--plan-id', 'p1']],
      ['apply-bad-plan-id', ['apply', '--env', ENV, '--app-dir', 'app', '--plan-id', 'p1', '--approve', 'd']],
      ['apply-batch-size-not-a-number', ['apply', '--env', ENV, '--app-dir', 'app', '--plan-id', PLAN_ID, '--approve', 'd', '--batch-size', 'many']],
      ['apply-unknown-plan', ['apply', '--env', ENV, '--app-dir', 'app', '--plan-id', PLAN_ID, '--approve', 'd']],
      ['revert-unknown-plan', ['revert', '--env', ENV, '--app-dir', 'app', '--plan-id', PLAN_ID]],
      ['plan-no-az', [...plan, ...planArgs]],
    ], { setup: (ctx) => fs.mkdirSync(path.join(ctx.run, 'app'), { recursive: true }) }),
    org('fake/plan', [...plan, ...planArgs]),
    org('fake/plan-request-file', [...plan, '--request', 'request.json'], DATA_FIX_STATE, (ctx) => write(ctx, 'request.json', JSON.stringify({ table: 'contoso_ticket', filter: "contoso_status eq 'open'", set: { contoso_note: 'fixed' }, maxRows: 10 }))),
    org('fake/plan-too-many-rows', [...plan, ...planArgs.slice(0, 6), '--max-rows', '1']),
    org('fake/plan-no-rows', [...plan, '--table', 'contoso_ticket', '--filter', "contoso_status eq 'pending'", '--set', JSON.stringify({ contoso_note: 'fixed' }), '--max-rows', '10']),
    org('fake/plan-unknown-column', [...plan, ...planArgs.slice(0, 4), '--set', JSON.stringify({ contoso_nope: 'x' }), '--max-rows', '10']),
  ];
}

// --- Scripts with no offline fake that can drive a successful run: their contract, no `az`, and what the fake Power Platform answers -
function provisionSolution() {
  const script = 'provision-solution.js';
  const argv = [ENV, 'ContosoCore', 'Contoso Core'];
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['without-friendly-name', [ENV, 'ContosoCore']],
      ['unknown-flag', [...argv, '--bogus', 'x']],
      ['version-without-value', [...argv, '--version']],
      ['bad-env', ['contoso', 'ContosoCore', 'Contoso Core']],
      ['bad-unique-name', [ENV, 'Contoso Core!', 'Contoso Core']],
      ['bad-version', [...argv, '--version', 'one']],
      ['no-az', argv],
    ]),
    ...dvFailures(script, argv, SLOW_TO_FAIL),
  ];
}

function provisionEntities() {
  const script = 'provision-entities.js';
  const input = (ctx) => copy(ctx, SPEC, 'app/app-spec.json');
  const argv = ['--env', ENV, '--input', '@app/app-spec.json'];
  const c = (label, a, setup = input) => [label, a, { setup }];
  return [
    ...contract(script, [
      c('no-args', []),
      c('help', ['--help']),
      c('without-input', ['--env', ENV]),
      c('without-env', ['--input', '@app/app-spec.json']),
      c('unknown-flag', [...argv, '--bogus', 'x']),
      c('input-without-value', ['--env', ENV, '--input']),
      c('apply-with-value', [...argv, '--apply', 'yes']),
      c('bad-env', ['--env', 'contoso', '--input', '@app/app-spec.json']),
      c('bad-language-code', [...argv, '--language-code', 'en-US']),
      c('missing-input', ['--env', ENV, '--input', '@nowhere.json']),
      c('unparseable-input', argv, (ctx) => write(ctx, 'app/app-spec.json', '{"entities": [')),
      c('bom-input', argv, (ctx) => withBom(ctx, SPEC, 'app/app-spec.json')),
      c('no-az', argv),
      c('apply-no-az', [...argv, '--apply']),
    ]),
    // Without --apply the provisioning is a plan made from the input alone, with no request to fail: with it, the reads meet each answer.
    ...dvFailures(script, [...argv, '--apply'], SLOW_TO_FAIL).map((r) => ({ ...r, setup: (ctx) => { r.setup(ctx); input(ctx); } })),
  ];
}

function addPageToSolution() {
  const script = 'add-page-to-solution.js';
  const argv = [ENV, 'ContosoCore', APP_ID, '--page-ids', P1];
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['without-solution', [ENV]],
      ['unknown-flag', [...argv, '--bogus', 'x']],
      ['page-ids-without-value', [ENV, 'ContosoCore', '--page-ids']],
      ['bad-env', ['contoso', 'ContosoCore']],
      ['bad-app-id', [ENV, 'ContosoCore', 'not-a-guid']],
      ['bad-page-id', [ENV, 'ContosoCore', '--page-ids', 'nope']],
      ['nothing-to-add', [ENV, 'ContosoCore']],
      ['no-az', argv],
    ]),
    ...dvFailures(script, argv),
  ];
}

function teardownModelApp() {
  const script = 'teardown-model-app.js';
  const spec = (ctx) => copy(ctx, SPEC, 'app/app-spec.json');
  const argv = ['--env', ENV, '--spec', '@app/app-spec.json'];
  const c = (label, a, setup = spec) => [label, a, { setup }];
  return [
    ...contract(script, [
      c('no-args', []),
      c('help', ['--help']),
      c('without-spec', ['--env', ENV]),
      c('without-env', ['--spec', '@app/app-spec.json']),
      c('unknown-flag', [...argv, '--bogus', 'x']),
      c('spec-without-value', ['--env', ENV, '--spec']),
      c('apply-with-value', [...argv, '--apply', 'yes']),
      c('bad-env', ['--env', 'contoso', '--spec', '@app/app-spec.json']),
      c('missing-spec', ['--env', ENV, '--spec', '@nowhere.json']),
      c('unparseable-spec', argv, (ctx) => write(ctx, 'app/app-spec.json', '{"entities": [')),
      c('bom-spec', argv, (ctx) => withBom(ctx, SPEC, 'app/app-spec.json')),
      c('destructive-without-apply', [...argv, '--allow-destructive']),
      c('no-az', argv),
      c('apply-no-az', [...argv, '--apply', '--allow-destructive']),
    ]),
    ...dvFailures(script, argv, SLOW_TO_FAIL).map((r) => ({ ...r, setup: (ctx) => { r.setup(ctx); spec(ctx); } })),
  ];
}

function downloadModelApp() {
  const script = 'download-model-app.js';
  const argv = ['--env', ENV, '--app', 'contoso_support', '--out', 'out'];
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['without-out', ['--env', ENV, '--app', 'contoso_support']],
      ['without-app', ['--env', ENV, '--out', 'out']],
      ['unknown-flag', [...argv, '--bogus', 'x']],
      ['out-and-output', [...argv, '--output', 'other']],
      ['app-without-value', ['--env', ENV, '--out', 'out', '--app']],
      ['bad-env', ['--env', 'contoso', '--app', 'contoso_support', '--out', 'out']],
      ['bad-language-code', [...argv, '--language-code', 'fr']],
      ['include-managed-without-manifest', [...argv, '--include-managed']],
      ['manifest-without-include-managed', [...argv, '--managed-manifest', 'm.json']],
      ['no-az', argv],
    ]),
    // No fake reaches this script: it takes its token through the SDK's HTTP client rather than through dataverse-auth.js or the client the
    // generative-page fake replaces, so every run past its flags stops at the missing `az` above. Its environment paths need a transport seam.
  ];
}

function planAppPromotion() {
  const script = 'plan-app-promotion.js';
  const TARGET = 'https://fabrikam.crm.dynamics.com';
  const pkg = (ctx) => write(ctx, 'solution.zip', 'PK\u0003\u0004 not really a zip\n');
  const argv = ['--source-env', ENV, '--target-env', TARGET, '--package', 'solution.zip', '--app', 'contoso_support'];
  const c = (label, a, setup = pkg) => [label, a, { setup }];
  return [
    ...contract(script, [
      c('no-args', []),
      c('help', ['--help']),
      c('apply-verb', ['apply', ...argv]),
      c('apply-flag', [...argv, '--apply']),
      c('without-target-env', argv.filter((a, i) => i !== 2 && i !== 3)),
      c('without-package', argv.filter((a, i) => i !== 4 && i !== 5)),
      c('without-app', argv.slice(0, 6)),
      c('switch-with-value', [...argv, '--acknowledge-non-atomic-import', 'yes']),
      c('bad-source-env', ['--source-env', 'https://contoso.crm.dynamics.com/x', ...argv.slice(2)]),
      c('same-env', ['--source-env', ENV, '--target-env', ENV, ...argv.slice(4)]),
      c('bad-mode', [...argv, '--mode', 'both']),
      c('missing-package', ['--source-env', ENV, '--target-env', TARGET, '--package', 'nowhere.zip', '--app', 'contoso_support']),
      c('missing-settings', [...argv, '--settings', 'nowhere.json']),
      c('unparseable-settings', [...argv, '--settings', 'settings.json'], (ctx) => { pkg(ctx); write(ctx, 'settings.json', '{"EnvironmentVariables": ['); }),
      c('bom-settings', [...argv, '--settings', 'settings.json'], (ctx) => { pkg(ctx); write(ctx, 'settings.json', '\uFEFF{"EnvironmentVariables": [], "ConnectionReferences": []}'); }),
      c('not-a-zip', argv),
    ]),
  ];
}

function smokeEval() {
  const script = 'smoke-eval.js';
  return contract(script, [
    ['no-args', []],
    ['help', ['--help']],
    ['env-without-value', ['--env']],
    ['env-followed-by-flag', ['--env', '--prefix', 'smk']],
    ['bad-env', ['--env', 'contoso']],
    ['no-az', ['--env', ENV]],
  ]);
}

// build-model-app and verify-model-app: their offline runs are in engine-facade-goldens.test.js; here, what reaches the environment.
function buildModelApp() {
  const script = 'build-model-app.js';
  const spec = (ctx) => copy(ctx, SPEC, 'app/app-spec.json');
  const argv = ['--env', ENV, '--spec', '@app/app-spec.json'];
  const c = (label, a, setup = spec) => [label, a, { setup }];
  return [
    ...contract(script, [
      c('help', ['--help']),
      c('without-env', ['--spec', '@app/app-spec.json']),
      c('unknown-flag', [...argv, '--bogus', 'x']),
      c('spec-without-value', ['--env', ENV, '--spec']),
      c('bad-env', ['--env', 'contoso', '--spec', '@app/app-spec.json']),
      c('bad-stage', [...argv, '--stage', 'everything']),
      c('only-and-skip', [...argv, '--only', 'tables', '--skip', 'views']),
      c('unknown-phase', [...argv, '--only', 'nothing']),
      c('bad-language-code', [...argv, '--language-code', 'en']),
      c('publish-without-apply', [...argv, '--publish']),
      c('missing-spec', ['--env', ENV, '--spec', '@nowhere.json']),
      c('unparseable-spec', argv, (ctx) => write(ctx, 'app/app-spec.json', '{"entities": [')),
      c('bom-spec', argv, (ctx) => withBom(ctx, SPEC, 'app/app-spec.json')),
      c('plan-no-az', argv),
      c('apply-no-az', [...argv, '--apply']),
    ]),
    ...dvFailures(script, argv, SLOW_TO_FAIL).map((r) => ({ ...r, setup: (ctx) => { r.setup(ctx); spec(ctx); } })),
  ];
}

function verifyModelApp() {
  const script = 'verify-model-app.js';
  const spec = (ctx) => copy(ctx, SPEC, 'app/app-spec.json');
  const argv = ['--env', ENV, '--spec', '@app/app-spec.json'];
  const c = (label, a, setup = spec) => [label, a, { setup }];
  return [
    ...contract(script, [
      c('no-args', []),
      c('help', ['--help']),
      c('without-spec', ['--env', ENV]),
      c('unknown-flag', [...argv, '--bogus', 'x']),
      c('workspace-without-value', [...argv, '--workspace']),
      c('bad-env', ['--env', 'contoso', '--spec', '@app/app-spec.json']),
      c('bad-language-code', [...argv, '--languageCode', '0']),
      c('missing-spec', ['--env', ENV, '--spec', '@nowhere.json']),
      c('unparseable-spec', argv, (ctx) => write(ctx, 'app/app-spec.json', '{"entities": [')),
      c('bom-spec', argv, (ctx) => withBom(ctx, SPEC, 'app/app-spec.json')),
      c('no-az', argv),
    ]),
    ...dvFailures(script, argv, SLOW_TO_FAIL).map((r) => ({ ...r, setup: (ctx) => { r.setup(ctx); spec(ctx); } })),
  ];
}

// configuration-recovery.js: it reads the environment with GETs only and rewrites the app's local receipt under the build lease. No fake
// drives a receipt through it as a child process, so what is recorded is its command line and the runs that stop before any read: a
// workspace with no receipt (inspect, with and without --env, reads nothing), a resolution of a unit that is not there, and the
// quarantine of a receipt that is not there.
function configurationRecovery() {
  const script = 'configuration-recovery.js';
  const spec = (ctx) => copy(ctx, SPEC, 'app/app-spec.json');
  const app = ['--app-dir', 'app'];
  const unit = [...app, '--env', ENV, '--unit', 'unit-1'];
  const c = (label, a, setup = spec) => [label, a, { setup }];
  return contract(script, [
    c('no-args', []),
    c('help', ['--help']),
    c('unknown-command', ['repair', ...app]),
    c('two-commands', ['inspect', 'prepare', ...app]),
    c('unknown-flag', ['inspect', ...app, '--bogus', 'x']),
    c('without-app-dir', ['inspect']),
    c('app-dir-without-value', ['inspect', '--app-dir']),
    c('app-dir-and-spec', ['inspect', ...app, '--spec', '@app/app-spec.json']),
    c('bad-env', ['inspect', ...app, '--env', 'contoso']),
    c('bad-language-code', ['inspect', ...app, '--language-code', 'en']),
    c('inspect-with-unit', ['inspect', ...app, '--unit', 'unit-1']),
    c('missing-spec', ['inspect', '--app-dir', 'nowhere']),
    c('unparseable-spec', ['inspect', ...app], (ctx) => write(ctx, 'app/app-spec.json', '{"entities": [')),
    c('bom-spec', ['inspect', ...app], (ctx) => withBom(ctx, SPEC, 'app/app-spec.json')),
    c('inspect-no-receipt', ['inspect', ...app]),
    c('inspect-spec-no-receipt', ['inspect', '--spec', '@app/app-spec.json']),
    c('inspect-env-no-receipt', ['inspect', ...app, '--env', ENV]),
    c('prepare-without-resolution', ['prepare', ...unit]),
    c('prepare-bad-resolution', ['prepare', ...unit, '--resolution', 'retry']),
    c('prepare-without-unit', ['prepare', ...app, '--env', ENV, '--resolution', 'defer']),
    c('prepare-without-env', ['prepare', ...app, '--unit', 'unit-1', '--resolution', 'defer']),
    c('prepare-with-approval-token', ['prepare', ...unit, '--resolution', 'defer', '--approval-token', 'token']),
    c('prepare-with-quarantine-id', ['prepare', ...unit, '--resolution', 'defer', '--quarantine-id', 'q1']),
    c('prepare-quarantine', ['prepare', ...app, '--resolution', 'quarantine-unreadable', '--acknowledge-unknown-dispatch']),
    c('resolve-without-approval-token', ['resolve', ...unit, '--resolution', 'defer']),
    c('resolve-private-state-on-defer', ['resolve', ...unit, '--resolution', 'defer', '--approval-token', 'token', '--accept-current-private-state']),
    c('quarantine-without-acknowledge', ['resolve', ...app, '--resolution', 'quarantine-unreadable']),
    c('quarantine-with-unit', ['resolve', ...app, '--resolution', 'quarantine-unreadable', '--acknowledge-unknown-dispatch', '--unit', 'unit-1']),
    c('missing-deployment-settings', ['prepare', ...unit, '--resolution', 'defer', '--deployment-settings', 'nowhere.json']),
    c('prepare-no-receipt', ['prepare', ...unit, '--resolution', 'defer']),
    c('resolve-no-receipt', ['resolve', ...unit, '--resolution', 'cancel-unsent', '--approval-token', 'token']),
    c('quarantine-no-receipt', ['resolve', ...app, '--resolution', 'quarantine-unreadable', '--acknowledge-unknown-dispatch']),
  ]);
}

// genpage-shared-check.js: its command line, and a full check with no `az` on PATH (the scan cannot run, so it fails closed). The
// generative-page fake answers one app's navigation only, so the shared and unshared answers are pinned by its own unit tests.
function genpageSharedCheck() {
  const script = 'genpage-shared-check.js';
  const argv = ['--env', ENV, '--app-id', APP_ID, '--page-id', P2];
  return contract(script, [
    ['no-args', []],
    ['help', ['--help']],
    ['unknown-flag', [...argv, '--bogus', 'x']],
    ['positional', [...argv, 'extra']],
    ['env-without-value', ['--env']],
    ['without-env', argv.slice(2)],
    ['without-app-id', ['--env', ENV, '--page-id', P2]],
    ['without-page-id', ['--env', ENV, '--app-id', APP_ID]],
    ['bad-env', ['--env', 'contoso', ...argv.slice(2)]],
    ['env-with-path', ['--env', `${ENV}/main.aspx`, ...argv.slice(2)]],
    ['bad-app-id', ['--env', ENV, '--app-id', 'not-a-guid', '--page-id', P2]],
    ['bad-page-id', ['--env', ENV, '--app-id', APP_ID, '--page-id', 'not-a-guid']],
    ['repeated-page-id', [...argv, '--page-id', P1]],
    ['repeated-confirmed-apps', [...argv, '--confirmed-apps', 'contoso_ops', '--confirmed-apps', 'contoso_hr']],
    ['empty-confirmed-app', [...argv, '--confirmed-apps', 'contoso_ops,,contoso_hr']],
    ['no-az', argv],
    ['confirmed-no-az', [...argv, '--confirmed-apps', 'contoso_ops']],
  ]);
}

// A run that opens an app's workspace (a teardown, a build, the smoke evaluation's) stamps its apply snapshot with a fresh random
// `generation` id: that id is the one token replaced, in every case of this file.
const GENERATION = [/("generation":")[0-9a-f-]{36}"/g, '$1<generation>"'];
const withGeneration = (family) => () => family().map((c) => ({ ...c, normalize: [...(c.normalize || []), GENERATION] }));

const FAMILIES = Object.fromEntries(Object.entries({
  genpage, genpageUpload, genpageBase, genpageSharedCheck, dataFix, provisionSolution, provisionEntities, addPageToSolution, teardownModelApp,
  downloadModelApp, planAppPromotion, smokeEval, buildModelApp, verifyModelApp, configurationRecovery,
}).map(([name, family]) => [name, withGeneration(family)]));
module.exports = { ...FAMILIES, all: () => Object.values(FAMILIES).flatMap((f) => f()) };
