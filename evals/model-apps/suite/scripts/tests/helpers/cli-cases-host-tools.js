'use strict';
// Characterization cases for the scripts a host or a developer runs around the build: the interaction-mode probe, the version notice,
// the eval fixture capture, the engine's own entry point (modelapps.js), the test runner's usage error, the feature-flag command line,
// and the command-line contract
// of the four App Spec tools whose offline output engine-facade-goldens.test.js already pins. None reaches an environment.
//
// Not recorded at all, by design:
//   regenerate-verified-icons.js  takes no flag and starts with `npm install` from the registry, then rewrites a committed reference
//                                 file; npm sits beside node on most machines, so even a run with an empty PATH could reach it.
//   launch-playwright-mcp.js      takes no flag and starts `npx @playwright/mcp@latest` with the terminal; same reason.
// Their behaviour is covered by their own unit tests with an injected spawn.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');
const { write, copy, withBom, contract } = require('./cli-case-kit.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const SPEC = path.join(PLUGIN, 'samples', 'app-spec.support-desk.json');
const ENV = 'https://contoso.crm.dynamics.com';
const spec = (ctx) => copy(ctx, SPEC, 'app/app-spec.json');

function resolveInteractionMode() {
  const script = 'resolve-interaction-mode.js';
  const env = (value) => ({ env: { POWER_PLATFORM_SKILLS_NONINTERACTIVE: value } });
  return contract(script, [
    ['no-args', []],
    ['help', ['--help']],
    ['unknown-flag', ['--bogus', 'x']],
    ['non-interactive-flag', ['--non-interactive']],
    ['env-1', [], env('1')],
    ['env-true-upper', [], env('TRUE')],
    ['env-0', [], env('0')],
    ['env-yes', [], env('yes')],
    ['flag-and-env-0', ['--non-interactive'], env('0')],
  ]);
}

function checkVersion() {
  const script = 'check-version.js';
  // Every path that prints something compares against the plugin's own manifest version, which changes with each release, so those
  // are pinned by check-version.test.js (expected text computed from the manifest). Recorded here: the silent exits, which are fixed.
  const NOT_A_REPO = { match: ['rev-parse'], status: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git\n' };
  return contract(script, [
    ['no-git', []],
    ['no-git-copilot-host', [], { env: { COPILOT_CLI: '1' } }],
    ['args-ignored', ['--bogus', 'x']],
    ['not-a-checkout', [], { tools: { git: [NOT_A_REPO] } }],
  ]);
}

function captureFixture() {
  const script = 'capture-fixture.js';
  // A run that gets past its checks writes into the repository's evals/model-apps/genpage/fixtures, so only the refusals before any
  // write are recorded; "already exists" names a fixture that is committed, and refuses it without --force.
  const dir = (ctx) => { write(ctx, 'work/page.tsx', 'export default function Page() { return null; }\n'); };
  const c = (label, argv) => [label, argv, { setup: dir }];
  return contract(script, [
    c('no-args', []),
    c('help', ['--help']),
    c('without-eval', ['--working-dir', 'work', '--slug', 'cover']),
    c('without-slug', ['--working-dir', 'work', '--eval', '1']),
    c('without-working-dir', ['--eval', '1', '--slug', 'cover']),
    c('eval-not-a-number', ['--working-dir', 'work', '--eval', 'one', '--slug', 'cover']),
    c('slug-not-kebab', ['--working-dir', 'work', '--eval', '1', '--slug', 'Cover_Me']),
    c('unknown-flag', ['--working-dir', 'work', '--eval', '1', '--slug', 'cover', '--bogus']),
    c('missing-working-dir', ['--working-dir', 'nowhere', '--eval', '1', '--slug', 'cover']),
    c('unknown-eval', ['--working-dir', 'work', '--eval', '99999', '--slug', 'cover']),
    c('fixture-exists', ['--working-dir', 'work', '--eval', '1', '--slug', 'account-card-gallery']),
  ]);
}

function runTests() {
  // The runner's only offline outcome: anything else runs the whole plugin suite.
  return contract('run-tests.js', [['with-sdk-without-path', ['--with-sdk']]]);
}

// The feature-flag command line the skills gate on by its exit code. It reads the plugin's committed feature-flags.json and the
// environment; the host's GENPAGE_ENABLE_ variables are cleared for every case, so a case that wants an override sets its own.
function featureFlags() {
  const env = (name, value) => ({ env: { [name]: value } });
  return contract('feature-flags.js', [
    ['no-args', []],
    ['list', ['--list']],
    ['enabled-flag', ['custom-telemetry']],
    ['disabled-flag', ['dataverse-operations']],
    ['unknown-flag', ['no-such-flag']],
    ['env-enables', ['dataverse-operations'], env('GENPAGE_ENABLE_DATAVERSE_OPERATIONS', '1')],
    ['env-disables', ['custom-telemetry'], env('GENPAGE_ENABLE_CUSTOM_TELEMETRY', '0')],
    ['list-with-env', ['--list'], env('GENPAGE_ENABLE_DATAVERSE_OPERATIONS', 'true')],
  ]);
}

function modelapps() {
  const script = 'modelapps.js';
  const c = (label, argv, setup = spec) => [label, argv, { setup }];
  const batch = (lines) => (ctx) => { spec(ctx); write(ctx, 'batch.json', JSON.stringify(lines)); };
  return contract(script, [
    c('no-args', []),
    c('help', ['--help']),
    c('describe', ['--describe']),
    c('unknown-operation', ['app.deploy', '--spec', '@app/app-spec.json']),
    c('unknown-flag', ['spec.validate', '--spec', '@app/app-spec.json', '--bogus', 'x']),
    c('spec-without-value', ['spec.validate', '--spec']),
    c('positional', ['spec.validate', 'app/app-spec.json']),
    c('missing-spec', ['spec.validate', '--spec', '@nowhere.json']),
    c('unparseable-spec', ['spec.validate', '--spec', '@app/app-spec.json'], (ctx) => write(ctx, 'app/app-spec.json', '{"entities": [')),
    c('bom-spec', ['spec.validate', '--spec', '@app/app-spec.json'], (ctx) => withBom(ctx, SPEC, 'app/app-spec.json')),
    c('spec-validate', ['spec.validate', '--spec', '@app/app-spec.json']),
    c('spec-validate-bad-profile', ['spec.validate', '--spec', '@app/app-spec.json', '--profile', 'nope']),
    c('spec-lint-deploy', ['spec.lint', '--spec', '@app/app-spec.json', '--profile', 'deploy']),
    c('spec-render-app', ['spec.render', '--spec', '@app/app-spec.json', '--view', 'app']),
    c('spec-render-form-unknown-entity', ['spec.render', '--spec', '@app/app-spec.json', '--view', 'form', '--entity', 'nope']),
    c('spec-render-bad-view', ['spec.render', '--spec', '@app/app-spec.json', '--view', 'table']),
    c('app-plan-no-live-plan', ['app.plan', '--env', ENV, '--spec', '@app/app-spec.json', '--no-live-plan']),
    c('app-plan-bad-language-code', ['app.plan', '--env', ENV, '--spec', '@app/app-spec.json', '--no-live-plan', '--language-code', 'fr']),
    c('app-verify-no-az', ['app.verify', '--env', ENV, '--spec', '@app/app-spec.json']),
    c('batch-without-file', ['--batch']),
    c('batch-missing-file', ['--batch', '@nowhere.json']),
    c('batch-unparseable', ['--batch', '@batch.json'], (ctx) => write(ctx, 'batch.json', '[["spec.lint"')),
    c('batch-not-lines', ['--batch', '@batch.json'], (ctx) => write(ctx, 'batch.json', '{"spec.lint": []}')),
    c('batch-bom', ['--batch', '@batch.json'], (ctx) => { spec(ctx); write(ctx, 'batch.json', `\uFEFF${JSON.stringify([['spec.validate', '--spec', '@app/app-spec.json']])}`); }),
    c('batch', ['--batch', '@batch.json'], batch([
      ['spec.validate', '--spec', '@app/app-spec.json'],
      ['spec.unknown'],
      ['spec.lint', '--spec', '@app/app-spec.json', '--profile', 'structural'],
      ['app.plan', '--env', ENV, '--spec', '@app/app-spec.json', '--no-live-plan'],
    ])),
  ]);
}

// --- The App Spec tools whose output over the committed corpus engine-facade-goldens.test.js pins: the contract cases it leaves out ---
function specTools() {
  const s = (script, rows) => contract(script, rows.map(([label, argv, setup = spec]) => [label, argv, { setup }]));
  const inputs = (script, extra = []) => [
    ['missing-spec', ['--spec', '@nowhere.json', ...extra]],
    ['spec-without-at', ['--spec', 'app/app-spec.json', ...extra]],
    ['unparseable-spec', ['--spec', '@app/app-spec.json', ...extra], (ctx) => write(ctx, 'app/app-spec.json', '{"entities": [')],
    ['bom-spec', ['--spec', '@app/app-spec.json', ...extra], (ctx) => withBom(ctx, SPEC, 'app/app-spec.json')],
    ['not-an-object', ['--spec', '@app/app-spec.json', ...extra], (ctx) => write(ctx, 'app/app-spec.json', '[]')],
  ];
  return [
    ...s('lint-app-spec.js', [
      ...inputs('lint-app-spec.js'),
      ['json-missing-spec', ['--json', '--spec', '@nowhere.json']],
      ['profile-without-value', ['--spec', '@app/app-spec.json', '--profile']],
      ['empty-profile', ['--spec', '@app/app-spec.json', '--profile=']],
      ['h', ['-h']],
    ]),
    ...s('preview-app.js', [...inputs('preview-app.js'), ['spec-without-value', ['--spec']], ['positional', ['--spec', '@app/app-spec.json', 'extra']]]),
    ...s('preview-form.js', [
      ...inputs('preview-form.js'),
      ['unknown-entity', ['--spec', '@app/app-spec.json', '--entity', 'nope']],
    ]),
    ...s('write-app-spec-doc.js', [
      ...inputs('write-app-spec-doc.js', ['--out', 'out/plan.md']),
      ['bad-env', ['--spec', '@app/app-spec.json', '--env', 'contoso', '--out', 'out/plan.md']],
      ['env-with-path', ['--spec', '@app/app-spec.json', '--env', `${ENV}/main.aspx`, '--out', 'out/plan.md']],
      ['out-without-value', ['--spec', '@app/app-spec.json', '--out']],
      ['out-into-missing-folder', ['--spec', '@app/app-spec.json', '--out', 'deep/er/plan.md']],
    ]),
  ];
}

const FAMILIES = { resolveInteractionMode, checkVersion, captureFixture, runTests, featureFlags, modelapps, specTools };
module.exports = { ...FAMILIES, all: () => Object.values(FAMILIES).flatMap((f) => f()) };
