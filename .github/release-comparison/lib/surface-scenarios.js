'use strict';
// The scenarios this check adds to the suite's own (cli-differential.js SCENARIOS), in the recorder's shape, so its fake, its recorder, its comparison and its
// reviewed-list rules serve them unchanged: one working command line for each command the suite only starts or asks for help, and chosen ones for the options that
// write, delete, publish or lose something. Not every option: surface-inventory.js compares what each command accepts, and that is said to be all it does.
// Beside them the hooks, the dispatcher's batch, and the repair's resume and revert, which the suite's list says it does not cover.
const fs = require('node:fs');
const path = require('node:path');
const { CHILDREN, ENVIRONMENT } = require('./setup.js');

const GUID = '44444444-4444-4444-8444-444444444444';
const FIRST_GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const APP = 'contoso_memoryreview'; // the name of the suite's measured app (memory-budget.js APP_NAME)
const app = (run, ...more) => path.join(run, 'app', ...more);
const spec = (run) => `@${app(run, 'app-spec.json')}`;
const put = (run, name, text) => { fs.writeFileSync(app(run, name), text); return app(run, name); };
// Set-ups, run by the same version first (memory-budget.js measure(): each is a command line of its own, on the same fake).
const APPLY = { script: 'build-model-app.js', args: (run) => ['--env', ENVIRONMENT, '--spec', spec(run), '--workspace', path.join(run, 'workspace'), '--apply'] };
const APPS = { script: 'apps.js', args: () => ['list', '--env', ENVIRONMENT], setup: APPLY };
const PAGES = { script: 'genpage.js', args: () => ['list', '--env', ENVIRONMENT], setup: APPS };
// The ids of the app and its first page, from what the listings printed: [the apply's, the apps', the pages'].
const appId = (printed) => (FIRST_GUID.exec((printed && printed[1]) || '') || [GUID])[0];
const pageId = (printed) => (FIRST_GUID.exec((printed && printed[2]) || '') || [GUID])[0];
const deployed = { setup: PAGES, input: 'pages3' };
const applied = { setup: 'apply-input' };

// script: { command: { args(run, printed, approval), setup, input, files(run) laid down before it runs, more: { name: options added to them } } }
const MODEL_APPS = {
  'add-page-to-solution': { '': { args: (run, p) => [ENVIRONMENT, 'ContosoKitchen', appId(p)], ...deployed } },
  apps: { list: { args: () => ['list', '--env', ENVIRONMENT], ...applied }, create: { args: (run, p) => ['create', '--env', ENVIRONMENT, '--name', 'Second App', '--solution', 'ContosoKitchen', '--page-id', pageId(p)], ...deployed } },
  'build-model-app': { '': { args: (run) => ['--env', ENVIRONMENT, '--spec', spec(run)], more: {
    'sample-data': ['--apply', '--sample-data'], published: ['--apply', '--publish', '--verify'], only: ['--apply', '--only', 'data-model'], to: ['--apply', '--to', 'forms'], destructive: ['--apply', '--changed-only', '--allow-destructive'],
  } } },
  'check-auth': { '': { args: () => ['--env', ENVIRONMENT] } },
  'data-fix': {
    plan: { args: (run) => ['plan', '--env', ENVIRONMENT, '--app-dir', app(run), '--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', '{"contoso_note":"fixed"}', '--max-rows', '10'], service: 'data-fix' },
    apply: { args: (run, p, handed) => ['apply', '--env', ENVIRONMENT, '--app-dir', app(run), ...handed], service: 'data-fix', approves: true },
    revert: { args: (run, p, handed) => ['revert', '--env', ENVIRONMENT, '--app-dir', app(run), ...handed.slice(0, 2)], service: 'data-fix', approves: true },
  },
  'dataverse-request': { '': { args: () => [ENVIRONMENT, 'GET', 'organizations?$select=name'] } },
  'dataverse-write': { script: 'dataverse-request', '': { args: () => [ENVIRONMENT, 'PATCH', 'organizations(11111111-0000-4000-8000-000000000001)', '--body', '{"name":"x"}'] } },
  'download-model-app': { '': { args: (run) => ['--env', ENVIRONMENT, '--app', APP, '--out', path.join(run, 'dl')], ...applied, more: { capabilities: ['--include-capabilities', '--allow-lossy-download'] } } },
  'genpage-base': {
    record: { args: (run) => ['record', '--page-id', GUID, '--file', app(run, 'Page0.tsx')], input: 'pages3' },
    check: { args: (run, p) => ['check', '--env', ENVIRONMENT, '--app-id', appId(p), '--page-id', pageId(p), '--file', app(run, 'Page0.tsx')], ...deployed },
  },
  'genpage-shared-check': { '': { args: (run, p) => ['--env', ENVIRONMENT, '--app-id', appId(p), '--page-id', pageId(p)], ...deployed } },
  'genpage-upload': { '': { args: (run, p) => ['--env', ENVIRONMENT, '--app-id', appId(p), '--page-id', pageId(p), '--code-file', app(run, 'Page0.tsx'), '--prompt', 'p', '--agent-message', 'm'], ...deployed, more: { overwrite: ['--overwrite-deployed'], draft: ['--overwrite-deployed', '--draft'] } } },
  genpage: {
    list: { args: () => ['list', '--env', ENVIRONMENT], ...deployed },
    download: { args: (run, p) => ['download', '--env', ENVIRONMENT, '--page-id', pageId(p), '--output-directory', path.join(run, 'dl')], ...deployed },
    types: { args: (run) => ['types', '--env', ENVIRONMENT, '--data-sources', 'contoso_project', '--output-file', app(run, 'RuntimeTypes.ts')], ...deployed },
    'add-to-app': { args: (run, p) => ['add-to-app', '--env', ENVIRONMENT, '--app-id', appId(p), '--page-id', pageId(p)], ...deployed },
    'remove-from-app': { args: (run, p) => ['remove-from-app', '--env', ENVIRONMENT, '--app-id', appId(p), '--page-id', pageId(p)], ...deployed },
    'prepare-compiler-refresh': { args: (run, p) => ['prepare-compiler-refresh', '--env', ENVIRONMENT, '--page-id', pageId(p), '--file', app(run, 'Page0.tsx')], ...deployed },
  },
  'get-lookup-metadata': { '': { args: () => ['--env', ENVIRONMENT, '--tables', 'contoso_project'], ...applied } },
  'list-tables': { '': { args: () => ['--env', ENVIRONMENT], ...applied } },
  'promote-intent-pages': { '': { args: (run) => ['--spec', spec(run), '--working-dir', app(run)], input: 'pages3' } },
  'provision-solution': { '': { args: () => [ENVIRONMENT, 'ContosoSecond', 'Contoso Second'] } },
  solutions: { inspect: { args: () => ['inspect', '--env', ENVIRONMENT, '--solution', 'ContosoKitchen'], ...applied } },
  'verify-model-app': { '': { args: (run) => ['--env', ENVIRONMENT, '--spec', spec(run)], ...applied } },
  'write-page-plan': { '': { args: (run) => ['--spec', spec(run), '--working-dir', app(run)], input: 'pages3' } },
};

const SCAFFOLD = { script: 'pcf-scaffold.js', args: (run) => ['--template', 'field-standard', '--namespace', 'Contoso.Controls', '--name', 'StarRating', '--out', app(run, 'StarRating')] };
const control = (run) => app(run, 'StarRating');
const scaffolded = { setup: SCAFFOLD };
const intentFile = (run, tree) => fs.copyFileSync(path.join(tree.fixtures, 'pcf-verify', '001-intent-field-clean', 'pcf-intent.json'), app(run, 'pcf-intent.json'));
const PCF = {
  'check-auth': { '': { args: () => ['--env', ENVIRONMENT] } },
  'check-version': { '': { args: () => [] } },
  'resolve-interaction-mode': { '': { args: () => [] } },
  'telemetry-config': { '': { args: () => ['--action', 'status'] } },
  'lint-pcf': { '': { args: (run) => ['--project', control(run)], ...scaffolded } },
  'pcf-build': { '': { args: (run) => ['--project', control(run)], ...scaffolded } },
  'pcf-doctor': { '': { args: (run) => ['--project', control(run)], ...scaffolded } },
  'pcf-gates': { '': { args: (run) => ['--project', control(run), '--skip', 'lint,test,build'], ...scaffolded } },
  'pcf-inventory': { '': { args: () => ['--env', ENVIRONMENT], service: 'pcf' } },
  'pcf-push': { '': { args: (run) => ['--project', control(run), '--env', ENVIRONMENT, '--solution', 'ContosoCore'], ...scaffolded, service: 'pcf' } },
  'pcf-scaffold': { '': { args: (run) => SCAFFOLD.args(run) } },
  'pcf-upgrade': { '': { args: (run) => ['--project', control(run)], ...scaffolded } },
  'verify-pcf': { '': { args: () => ['--env', ENVIRONMENT, '--control', 'new_Contoso.StarRating', '--table', 'account', '--form', 'Information', '--column', 'name'], service: 'pcf' } },
  'write-pcf-plan': { '': { args: (run) => ['--intent', `@${app(run, 'pcf-intent.json')}`], files: intentFile } },
};

// Run by no scenario: they install from npm, which this check does not reach. The second is a maintainer's script, which no skill runs, and it ends with an uncaught
// exception where there is no npm, on --help too.
const NOT_RUN = ['pcf-ci-build', 'regenerate-verified-icons'];

const json = { 'content-type': 'application/json' };
const FORM = '22222222-2222-4222-8222-222222222222';
// What pcf's inventory and verification read: one unmanaged control and one form, answered in the harness's place with the rows pcf's own
// suite uses (plugins/pcf/scripts/tests/helpers/fake-org-client-preload.js), so the requests themselves are compared too.
const PCF_ROWS = [
  [/\/EntityDefinitions\(LogicalName='customcontrol'\)/, { EntitySetName: 'customcontrols' }],
  [/\/EntityDefinitions\(LogicalName='systemform'\)/, { EntitySetName: 'systemforms' }],
  [/\/customcontrols\?/, { value: [{ customcontrolid: '11111111-1111-4111-8111-111111111111', name: 'new_Contoso.StarRating', version: '1.0.0', componentstate: 0, ismanaged: false }] }],
  [/\/systemforms\?/, { value: [{ formid: FORM, name: 'Information', type: 2 }] }],
  [new RegExp(`/systemforms\\(${FORM}\\)`), { formid: FORM, name: 'Information', type: 2, formxml: '<form><tabs><tab><columns><column><sections><section><rows><row><cell id="{c1}"><control id="name" datafieldname="name" classid="{4273EDBD-AC1D-40D3-9FB2-095C621B552D}" /></cell></row></rows></section></sections></column></columns></tab></tabs></form>' }],
];
const PCF_ORG = { times: 1e9, min: 0, transform: async (request) => {
  const url = decodeURIComponent(request.url);
  const row = request.method === 'GET' && PCF_ROWS.find(([p]) => p.test(url));
  return row ? { statusCode: 200, headers: json, body: row[1] } : undefined;
} };

const WORKING = { 'model-apps': MODEL_APPS, pcf: PCF };
/** The working command lines of one plugin for one tree. */
function workingScenarios(cli, which, tree) {
  const planned = cli.SCENARIOS.find((s) => s.id === 'data-fix-plan');
  return Object.entries(WORKING[which]).flatMap(([name, { script = name, ...commands }]) => Object.entries(commands).flatMap(([command, base]) => (
    [['', []], ...Object.entries(base.more || {})].map(([title, more]) => ({
      id: [which === 'pcf' ? 'pcf' : 'run', name, command, title].filter(Boolean).join('-'),
      command: { name: name.slice(0, 20), script: `${script}.js`, setup: base.approves ? planned.command : base.setup, args: (run, handed, printed) => [...base.args(run, printed, base.approves && approval(handed)), ...more].map(String) },
      input: base.input || 'small', entry: true,
      ...(base.service === 'data-fix' ? { faults: planned.faults.map((f) => ({ ...f, min: 0 })), fixedIds: true, privateFolder: true } : {}),
      ...(base.service === 'pcf' ? { faults: [PCF_ORG] } : {}),
      ...(base.files ? { prepare: (run) => base.files(run, tree) } : {}),
    })))));
}
// The plan's id and digest, from what the plan before it printed.
const approval = (handed) => { const plan = JSON.parse(handed); return ['--plan-id', plan.planId, '--approve', plan.planDigest]; };

function hookScenarios(which, plugin, hooks) {
  const driver = path.relative(path.join(plugin, 'scripts'), path.join(CHILDREN, 'hook-child.js'));
  const events = (run) => ({
    write: { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(run, 'app', 'Page0.tsx'), content: 'x' }, cwd: path.join(run, 'app'), session_id: 'regress' },
    outside: { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(run, 'elsewhere.txt'), content: 'x' }, cwd: path.join(run, 'app'), session_id: 'regress' },
    icons: { hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: path.join(run, 'app', 'Bad.tsx'), content: "import { NoSuchIconRegular } from '@fluentui/react-icons';\nexport default function GeneratedComponent() { return null; }\n" }, cwd: path.join(run, 'app'), session_id: 'regress' },
    skill: { hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: which === 'pcf' ? 'pcf:pcf' : 'model-apps:genpage' }, cwd: path.join(run, 'app'), session_id: 'regress' },
    prompt: { hook_event_name: 'UserPromptSubmit', prompt: which === 'pcf' ? '/pcf:pcf a rating' : '/model-apps:genpage a page', cwd: path.join(run, 'app'), session_id: 'regress' },
    empty: {},
  });
  return hooks.flatMap((file) => ['write', 'outside', 'icons', 'skill', 'prompt', 'empty'].map((event) => ({
    id: `${which === 'pcf' ? 'pcf-' : ''}hook-${file.replace(/\.js$/, '')}-${event}`,
    command: { name: `hook-${event}`, script: driver, args: (run) => [path.join(plugin, 'hooks', file), Buffer.from(JSON.stringify(events(run)[event])).toString('base64')] },
    input: 'pages3', entry: true,
  })));
}

// What the suite's own list says it does not cover and this one can: the dispatcher's batch, and a repair resumed and put back after its journal.
function gapScenarios(cli) {
  const find = (id) => cli.SCENARIOS.find((s) => s.id === id);
  const applied = find('data-fix-apply');
  const planned = (printed) => approval(printed[0]);
  const after = (id, args) => ({ id, command: { name: id, script: 'data-fix.js', args, setup: applied.command }, input: 'small', faults: applied.faults, fixedIds: true, privateFolder: true });
  const batch = (id, lines) => ({
    id, input: 'small', command: { name: id, script: 'modelapps.js', args: (run) => ['--batch', `@${path.join(app(run), 'requests.json')}`] },
    prepare: (run) => fs.writeFileSync(path.join(app(run), 'requests.json'), JSON.stringify(lines(`@${path.join(app(run), 'app-spec.json')}`))),
  });
  return [
    after('gap-data-fix-resume-journal', (run, handed, printed) => ['resume', '--env', ENVIRONMENT, '--app-dir', app(run), ...planned(printed)]),
    after('gap-data-fix-revert-asks', (run, handed, printed) => ['revert', '--env', ENVIRONMENT, '--app-dir', app(run), ...planned(printed).slice(0, 2)]),
    batch('gap-batch-mixed', (spec) => [['spec.lint', '--spec', spec], ['spec.lint', '--nope'], ['no.such.operation'], ['spec.validate', '--spec', spec]]),
    batch('gap-batch-not-an-array', () => ({})),
    batch('gap-batch-signs-in-once', (spec) => [['app.plan', '--spec', spec, '--env', ENVIRONMENT], ['app.plan', '--spec', spec, '--env', ENVIRONMENT]]),
  ];
}

module.exports = { WORKING, workingScenarios, hookScenarios, gapScenarios, NOT_RUN };
