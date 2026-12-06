'use strict';
// Characterization cases for the page tools that work on local files only: check-page-files, check-griffel-styles, genpage-worker-output,
// generate-page-manifest, promote-intent-pages, write-page-plan and genpage-plan-provenance. Inputs are the committed /genpage evaluation
// fixtures, the sample pages and App Specs, and small invalid mutations of them.
const fs = require('node:fs');
const path = require('node:path');
const { committed, write, copy, copyDir, withBom, committedFilesUnder, contract } = require('./cli-case-kit.js');
const { GENPAGE_FIXTURES, APP_FIXTURES, PLUGIN } = require('./cli-characterization.js');

const SAMPLES = path.join(PLUGIN, 'samples');
// The folder as a child started in it names it (process.cwd(), so path.resolve): getcwd(3) answers the physical path on Linux and macOS — on
// macOS the temp folder /var/folders/… is /private/var/folders/… — and Windows answers the folder as it was given (a short name such as
// RUNNER~1 stays short). A stamp written for the page the child checks names it so, as the child's own --stamp would.
const cwdOf = (dir) => (process.platform === 'win32' ? dir : fs.realpathSync(dir));
const fixture = (rel) => path.join(GENPAGE_FIXTURES, rel);
const samplePages = () => fs.readdirSync(SAMPLES).filter((n) => n.endsWith('.tsx')).sort();
const fixturePages = () => committedFilesUnder(GENPAGE_FIXTURES, /\.tsx$/);
const fixturePlans = () => committedFilesUnder(GENPAGE_FIXTURES, /^genpage-plan\.md$/);

// A page whose style object uses a CSS shorthand Griffel drops, and one whose top element never scrolls: the two problem kinds.
const SHORTHAND_PAGE = [
  "import * as React from 'react';",
  "import { makeStyles } from '@fluentui/react-components';",
  "const useStyles = makeStyles({ root: { borderWidth: '1px', height: '100%', overflowY: 'auto' } });",
  'export default function Page() { const s = useStyles(); return <div className={s.root}>x</div>; }',
  '',
].join('\n');
const UNSCROLLED_PAGE = [
  "import * as React from 'react';",
  'export default function Page() { return <div>x</div>; }',
  '',
].join('\n');
const PLAN_ONE_PAGE = (file) => `# Genpage Plan\n\n## Pages\n\n| Page | File |\n|---|---|\n| One | ${file} |\n`;

// A run of `script --file in/<name> ...more` on a committed page copied into the run's folder.
const onCopy = (script, id, from, more = []) => {
  const rel = `in/${path.basename(path.dirname(from))}/${path.basename(from)}`;
  return { script, id, setup: (ctx) => copy(ctx, from, rel), argv: ['--file', rel, ...more] };
};

function checkPageFiles() {
  const script = 'check-page-files.js';
  return [
    ...contract(script, [
      ['no-args', []],
      ['unknown-flag', ['--bogus']],
      ['plan-without-value', ['--plan']],
      ['plan-not-found', ['--plan', 'missing/genpage-plan.md']],
      ['plan-with-bom', ['--plan', 'wd/genpage-plan.md'], { setup: (ctx) => withBom(ctx, fixture('1-account-card-gallery/genpage-plan.md'), 'wd/genpage-plan.md') }],
      ['working-dir-not-found', ['--plan', 'wd/genpage-plan.md', '--working-dir', 'nowhere'], { setup: (ctx) => copy(ctx, fixture('1-account-card-gallery/genpage-plan.md'), 'wd/genpage-plan.md') }],
    ]),
    ...fixturePlans().map((rel) => path.posix.dirname(rel)).map((dir) => ({ script, id: `fixture/${dir}`, setup: (ctx) => copyDir(ctx, fixture(dir), 'wd'), argv: ['--plan', 'wd/genpage-plan.md'] })),
    { script, id: 'mutation/no-pages-table', setup: (ctx) => write(ctx, 'wd/genpage-plan.md', '# Genpage Plan\n\nnothing here\n'), argv: ['--plan', 'wd/genpage-plan.md'] },
    { script, id: 'mutation/empty-pages-table', setup: (ctx) => write(ctx, 'wd/genpage-plan.md', '# Genpage Plan\n\n## Pages\n\n| Page | File |\n|---|---|\n'), argv: ['--plan', 'wd/genpage-plan.md'] },
    { script, id: 'mutation/traversal', setup: (ctx) => write(ctx, 'wd/genpage-plan.md', PLAN_ONE_PAGE('../outside.tsx')), argv: ['--plan', 'wd/genpage-plan.md'] },
    { script, id: 'mutation/absolute-path', setup: (ctx) => write(ctx, 'wd/genpage-plan.md', PLAN_ONE_PAGE('/etc/page.tsx')), argv: ['--plan', 'wd/genpage-plan.md'] },
    { script, id: 'mutation/two-tables', setup: (ctx) => write(ctx, 'wd/genpage-plan.md', PLAN_ONE_PAGE('a.tsx') + '\n' + PLAN_ONE_PAGE('b.tsx').replace('# Genpage Plan\n\n', '')), argv: ['--plan', 'wd/genpage-plan.md'] },
    { script, id: 'mutation/case-collision', setup: (ctx) => write(ctx, 'wd/genpage-plan.md', '# Genpage Plan\n\n## Pages\n\n| Page | File |\n|---|---|\n| A | page.tsx |\n| B | Page.tsx |\n'), argv: ['--plan', 'wd/genpage-plan.md'] },
  ];
}

function checkGriffelStyles() {
  const script = 'check-griffel-styles.js';
  return [
    ...contract(script, [
      ['no-args', []],
      ['unknown-flag', ['--bogus']],
      ['file-without-value', ['--file']],
      ['file-not-found', ['--file', 'missing.tsx']],
      ['file-is-a-folder', ['--file', 'out']],
      ['file-with-bom', ['--file', 'page.tsx'], { setup: (ctx) => withBom(ctx, path.join(SAMPLES, '1-account-grid.tsx'), 'page.tsx') }],
    ]),
    ...samplePages().map((name) => onCopy(script, `sample/${name}`, path.join(SAMPLES, name))),
    ...samplePages().slice(0, 3).map((name) => onCopy(script, `sample-existing/${name}`, path.join(SAMPLES, name), ['--existing'])),
    ...fixturePages().map((rel) => onCopy(script, `fixture/${rel}`, fixture(rel))),
    { script, id: 'mutation/shorthand', setup: (ctx) => write(ctx, 'page.tsx', SHORTHAND_PAGE), argv: ['--file', 'page.tsx'] },
    { script, id: 'mutation/no-scroll-context', setup: (ctx) => write(ctx, 'page.tsx', UNSCROLLED_PAGE), argv: ['--file', 'page.tsx'] },
    { script, id: 'mutation/no-scroll-context-existing', setup: (ctx) => write(ctx, 'page.tsx', UNSCROLLED_PAGE), argv: ['--file', 'page.tsx', '--existing'] },
    { script, id: 'mutation/empty-file', setup: (ctx) => write(ctx, 'page.tsx', ''), argv: ['--file', 'page.tsx'] },
  ];
}

function genpageWorkerOutput() {
  const script = 'genpage-worker-output.js';
  return [
    ...contract(script, [
      ['no-args', []],
      ['unknown-flag', ['--bogus']],
      ['file-without-value', ['--file']],
      ['file-not-found', ['--file', 'missing.tsx']],
      ['stamp-without-file', ['--stamp']],
      ['file-with-bom', ['--file', 'page.tsx'], { setup: (ctx) => withBom(ctx, path.join(SAMPLES, '1-account-grid.tsx'), 'page.tsx') }],
    ]),
    ...samplePages().map((name) => onCopy(script, `sample/${name}`, path.join(SAMPLES, name))),
    ...fixturePages().map((rel) => onCopy(script, `fixture/${rel}`, fixture(rel))),
    // The stamp records the page's modification time, a clock reading: that one number is replaced.
    { script, id: 'stamp/sample', setup: (ctx) => copy(ctx, path.join(SAMPLES, '1-account-grid.tsx'), 'wd/page.tsx'), argv: ['--file', 'wd/page.tsx', '--stamp'], normalize: [[/"mtimeMs":[0-9.e+-]+/g, '"mtimeMs":"<MTIME>"']] },
    { script, id: 'stamp/not-there-yet', argv: ['--file', 'wd/page.tsx', '--stamp'] },
    { script, id: 'stamp/unreadable-stamp', setup: (ctx) => { copy(ctx, path.join(SAMPLES, '1-account-grid.tsx'), 'wd/page.tsx'); write(ctx, 'wd/.page.tsx.dispatch-stamp.json', '{ nope'); }, argv: ['--file', 'wd/page.tsx'] },
    { script, id: 'stamp/other-page', setup: (ctx) => { copy(ctx, path.join(SAMPLES, '1-account-grid.tsx'), 'wd/page.tsx'); write(ctx, 'wd/.page.tsx.dispatch-stamp.json', JSON.stringify({ filePath: path.join(ctx.run, 'wd', 'other.tsx'), existed: false })); }, argv: ['--file', 'wd/page.tsx'] },
    { script, id: 'stamp/never-written-since', setup: (ctx) => { copy(ctx, path.join(SAMPLES, '1-account-grid.tsx'), 'wd/page.tsx'); write(ctx, 'wd/.page.tsx.dispatch-stamp.json', JSON.stringify({ filePath: path.join(cwdOf(ctx.run), 'wd', 'page.tsx'), existed: false })); }, argv: ['--file', 'wd/page.tsx'] },
    { script, id: 'mutation/truncated', setup: (ctx) => write(ctx, 'page.tsx', committed(path.join(SAMPLES, '1-account-grid.tsx')).slice(0, 1500)), argv: ['--file', 'page.tsx'] },
    { script, id: 'mutation/empty-file', setup: (ctx) => write(ctx, 'page.tsx', ''), argv: ['--file', 'page.tsx'] },
    { script, id: 'mutation/no-default-export', setup: (ctx) => write(ctx, 'page.tsx', "import * as React from 'react';\nexport function Page() { return <div/>; }\n"), argv: ['--file', 'page.tsx'] },
  ];
}

function generatePageManifest() {
  const script = 'generate-page-manifest.js';
  const wd = (ctx) => fs.mkdirSync(path.join(ctx.run, 'wd'), { recursive: true });
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['help-short', ['-h']],
      ['one-positional', ['wd']],
      ['unknown-flag', ['wd', 'my-page', '--bogus']],
      ['features-without-value', ['wd', 'my-page', '--features']],
      ['unknown-feature', ['wd', 'my-page', '--features', 'charts,nope'], { setup: wd }],
      ['working-dir-not-found', ['nowhere', 'my-page']],
      ['working-dir-is-a-file', ['wd', 'my-page'], { setup: (ctx) => write(ctx, 'wd', 'x') }],
      ['slug-not-kebab', ['wd', 'My Page'], { setup: wd }],
      ['three-positionals', ['wd', 'my-page', 'extra'], { setup: wd }],
    ]),
    { script, id: 'write/fresh', setup: wd, argv: ['wd', 'my-page'] },
    { script, id: 'write/fresh-all-features', setup: wd, argv: ['wd', 'my-page', '--features', 'charts,datepicker,timepicker'] },
    { script, id: 'write/existing-kept', setup: (ctx) => { write(ctx, 'wd/genpage.d.ts', '// mine\n'); }, argv: ['wd', 'my-page'] },
    { script, id: 'write/existing-package-missing-dependency', setup: (ctx) => write(ctx, 'wd/package.json', '{ "name": "my-page", "dependencies": {} }\n'), argv: ['wd', 'my-page', '--features', 'charts'] },
    { script, id: 'write/existing-package-unparseable', setup: (ctx) => write(ctx, 'wd/package.json', '{ nope'), argv: ['wd', 'my-page'] },
    { script, id: 'write/existing-package-with-bom', setup: (ctx) => write(ctx, 'wd/package.json', '\uFEFF{ "name": "my-page", "dependencies": {} }\n'), argv: ['wd', 'my-page'] },
    { script, id: 'write/force', setup: (ctx) => { write(ctx, 'wd/package.json', '{ nope'); write(ctx, 'wd/genpage.d.ts', '// mine\n'); }, argv: ['wd', 'my-page', '--force'] },
  ];
}

// The App Specs with pages, and a page file each worker would write: promotion needs every intent page's file to be a valid page.
function promoteIntentPages() {
  const script = 'promote-intent-pages.js';
  const spec = (ctx, from) => copy(ctx, from, 'app/app-spec.json');
  const orders = path.join(APP_FIXTURES, '2-orders-multipage', 'app-spec.json');
  const page = committed(path.join(SAMPLES, '1-account-grid.tsx'));
  return [
    ...contract(script, [
      ['no-args', []],
      ['unknown-flag', ['--bogus']],
      ['spec-without-value', ['--spec', '--working-dir', 'app']],
      ['spec-only', ['--spec', '@app/app-spec.json']],
      ['working-dir-only', ['--working-dir', 'app']],
      ['spec-not-found', ['--spec', '@app/app-spec.json', '--working-dir', 'app']],
      ['spec-unparseable', ['--spec', '@app/app-spec.json', '--working-dir', 'app'], { setup: (ctx) => write(ctx, 'app/app-spec.json', '{ nope') }],
      ['spec-with-bom', ['--spec', '@app/app-spec.json', '--working-dir', 'app'], { setup: (ctx) => withBom(ctx, orders, 'app/app-spec.json') }],
      ['spec-array', ['--spec', '@app/app-spec.json', '--working-dir', 'app'], { setup: (ctx) => write(ctx, 'app/app-spec.json', '[]') }],
      ['pages-not-array', ['--spec', '@app/app-spec.json', '--working-dir', 'app'], { setup: (ctx) => write(ctx, 'app/app-spec.json', '{ "pages": {} }') }],
      ['spec-positional', ['app/app-spec.json', '--working-dir', 'app'], { setup: (ctx) => spec(ctx, orders) }],
    ]),
    { script, id: 'promote/no-intent-pages', setup: (ctx) => spec(ctx, path.join(SAMPLES, 'app-spec.project-tracker.json')), argv: ['--spec', '@app/app-spec.json', '--working-dir', 'app'] },
    { script, id: 'promote/pages-not-written', setup: (ctx) => spec(ctx, orders), argv: ['--spec', '@app/app-spec.json', '--working-dir', 'app'] },
    { script, id: 'promote/one-page-missing', setup: (ctx) => { spec(ctx, orders); write(ctx, 'app/overview.tsx', page); }, argv: ['--spec', '@app/app-spec.json', '--working-dir', 'app'] },
    { script, id: 'promote/all-pages-written', setup: (ctx) => { spec(ctx, orders); write(ctx, 'app/overview.tsx', page); write(ctx, 'app/order-detail.tsx', page); }, argv: ['--spec', '@app/app-spec.json', '--working-dir', 'app'] },
    { script, id: 'promote/page-truncated', setup: (ctx) => { spec(ctx, orders); write(ctx, 'app/overview.tsx', page); write(ctx, 'app/order-detail.tsx', page.slice(0, 900)); }, argv: ['--spec', '@app/app-spec.json', '--working-dir', 'app'] },
    { script, id: 'promote/name-scope', setup: (ctx) => spec(ctx, path.join(APP_FIXTURES, '10-name-scope', 'app-spec.json')), argv: ['--spec', '@app/app-spec.json', '--working-dir', 'app'] },
    { script, id: 'promote/page-roundtrip', setup: (ctx) => { spec(ctx, path.join(APP_FIXTURES, '8-page-roundtrip', 'app-spec.json')); for (const k of ['revenue', 'help', 'archive']) write(ctx, `app/${k}.tsx`, page); }, argv: ['--spec', '@app/app-spec.json', '--working-dir', 'app'] },
  ];
}

function writePagePlan() {
  const script = 'write-page-plan.js';
  const specs = [
    ['orders-multipage', path.join(APP_FIXTURES, '2-orders-multipage', 'app-spec.json')],
    ['name-scope', path.join(APP_FIXTURES, '10-name-scope', 'app-spec.json')],
    ['page-roundtrip', path.join(APP_FIXTURES, '8-page-roundtrip', 'app-spec.json')],
    ['changed-only', path.join(APP_FIXTURES, '9-changed-only', 'app-spec.json')],
    ['project-tracker', path.join(SAMPLES, 'app-spec.project-tracker.json')],
    ['support-desk', path.join(SAMPLES, 'app-spec.support-desk.json')],
  ];
  const orders = specs[0][1];
  return [
    ...contract(script, [
      ['no-args', []],
      ['unknown-flag', ['--bogus']],
      ['spec-without-value', ['--spec', '--working-dir', 'wd']],
      ['env-without-value', ['--spec', '@app-spec.json', '--working-dir', 'wd', '--env']],
      ['spec-only', ['--spec', '@app-spec.json']],
      ['spec-not-found', ['--spec', '@app-spec.json', '--working-dir', 'wd']],
      ['spec-unparseable', ['--spec', '@app-spec.json', '--working-dir', 'wd'], { setup: (ctx) => write(ctx, 'app-spec.json', '{ nope') }],
      ['spec-with-bom', ['--spec', '@app-spec.json', '--working-dir', 'wd'], { setup: (ctx) => withBom(ctx, orders, 'app-spec.json') }],
      ['working-dir-is-a-file', ['--spec', '@app-spec.json', '--working-dir', 'wd'], { setup: (ctx) => { copy(ctx, orders, 'app-spec.json'); write(ctx, 'wd', 'x'); } }],
      ['plan-path-is-a-folder', ['--spec', '@app-spec.json', '--working-dir', 'wd'], { setup: (ctx) => { copy(ctx, orders, 'app-spec.json'); fs.mkdirSync(path.join(ctx.run, 'wd', 'app-builder-page-plan.md'), { recursive: true }); } }],
    ]),
    ...specs.map(([name, file]) => ({ script, id: `plan/${name}`, setup: (ctx) => copy(ctx, file, 'app-spec.json'), argv: ['--spec', '@app-spec.json', '--working-dir', 'wd'] })),
    { script, id: 'plan/orders-with-env-app-languages', setup: (ctx) => copy(ctx, orders, 'app-spec.json'), argv: (ctx) => ['--spec', '@app-spec.json', '--working-dir', 'wd', '--env', ctx.envUrl, '--app', 'Orders', '--languages', 'English (1033) only'] },
    { script, id: 'plan/orders-rewrites-earlier-plan', setup: (ctx) => { copy(ctx, orders, 'app-spec.json'); write(ctx, 'wd/app-builder-page-plan.md', 'old\n'); }, argv: ['--spec', '@app-spec.json', '--working-dir', 'wd'] },
  ];
}

function genpagePlanProvenance() {
  const script = 'genpage-plan-provenance.js';
  const plan14 = (ctx) => copyDir(ctx, fixture('14-account-list-edit-collision'), 'wd');
  const plan12 = (ctx) => copyDir(ctx, fixture('12-account-plan-revision'), 'wd');
  return [
    ...contract(script, [
      ['no-args', []],
      ['unknown-command', ['frobnicate']],
      ['prepare-without-plan', ['prepare']],
      ['prepare-unknown-flag', ['prepare', '--bogus']],
      ['prepare-stray-argument', ['prepare', 'stray']],
      ['prepare-with-verify-flag', ['prepare', '--plan', 'wd/genpage-plan.md', '--require-assumptions']],
      ['verify-lookup-metadata-without-value', ['verify', '--plan', 'wd/genpage-plan.md', '--approved', '@wd/.approved-genpage-plan.md', '--lookup-metadata']],
      ['verify-without-approved', ['verify', '--plan', 'wd/genpage-plan.md'], { setup: plan12 }],
      ['verify-approved-not-found', ['verify', '--plan', 'wd/genpage-plan.md', '--approved', '@wd/missing.md'], { setup: plan12 }],
      ['verify-approved-is-a-folder', ['verify', '--plan', 'wd/genpage-plan.md', '--approved', '@wd'], { setup: plan12 }],
      ['verify-plan-not-found', ['verify', '--plan', 'wd/nothing.md', '--approved', '@wd/.approved-genpage-plan.md'], { setup: plan12 }],
      ['verify-lookup-metadata-not-found', ['verify', '--plan', 'wd/genpage-plan.md', '--approved', '@wd/.approved-genpage-plan.md', '--lookup-metadata', 'wd/none.json'], { setup: plan12 }],
      ['verify-lookup-metadata-unparseable', ['verify', '--plan', 'wd/genpage-plan.md', '--approved', '@wd/.approved-genpage-plan.md', '--lookup-metadata', 'wd/bad.json'], { setup: (ctx) => { plan12(ctx); write(ctx, 'wd/bad.json', '{ nope'); } }],
    ]),
    { script, id: 'prepare/plan-present', setup: plan14, argv: ['prepare', '--plan', 'wd/genpage-plan.md'] },
    { script, id: 'prepare/plan-absent', argv: ['prepare', '--plan', 'wd/genpage-plan.md'] },
    { script, id: 'prepare/edit-plan', setup: (ctx) => copyDir(ctx, fixture('19-add-weather-connector'), 'wd'), argv: ['prepare', '--plan', 'wd/genpage-edit-plan.md'] },
    { script, id: 'verify/fixture-12', setup: plan12, argv: ['verify', '--plan', 'wd/genpage-plan.md', '--approved', '@wd/.approved-genpage-plan.md'] },
    { script, id: 'verify/fixture-12-require-assumptions', setup: plan12, argv: ['verify', '--plan', 'wd/genpage-plan.md', '--approved', '@wd/.approved-genpage-plan.md', '--require-assumptions', '--require-observed-lookups'] },
    { script, id: 'verify/fixture-14', setup: plan14, argv: ['verify', '--plan', 'wd/genpage-plan.md', '--approved', '@wd/.approved-genpage-plan.md'] },
    { script, id: 'verify/fixture-14-approved-inline', setup: plan14, argv: ['verify', '--plan', 'wd/genpage-plan.md', '--approved', committed(fixture('14-account-list-edit-collision/.approved-genpage-plan.md'))] },
    { script, id: 'verify/approved-other-plan', setup: (ctx) => { plan14(ctx); copy(ctx, fixture('12-account-plan-revision/.approved-genpage-plan.md'), 'wd/other.md'); }, argv: ['verify', '--plan', 'wd/genpage-plan.md', '--approved', '@wd/other.md'] },
    ...['26-customer-lookup', '27-page-error-helper'].map((name) => ({ script, id: `verify/${name}`, setup: (ctx) => copyDir(ctx, fixture(name), 'wd'), argv: ['verify', '--plan', 'wd/genpage-plan.md', '--approved', '@wd/approved-plan.md'] })),
  ];
}

module.exports = () => [
  ...checkPageFiles(),
  ...checkGriffelStyles(),
  ...genpageWorkerOutput(),
  ...generatePageManifest(),
  ...promoteIntentPages(),
  ...writePagePlan(),
  ...genpagePlanProvenance(),
];
