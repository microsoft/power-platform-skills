'use strict';
// The scenarios of the command surface, in the recorder's own shape (cli-differential.js SCENARIOS), so its fake, its recorder, its comparison
// and its reviewed-list rules serve them unchanged. Per script and command, from surface-bases.js:
//   base-…                    the smallest command that does something
//   opt-…-<option>            the base with the option given (a value, or on)
//   none-…-<option>           a value option given no value
//   word-…-<option>           a switch given a word it does not take
//   eq-…-<option>             a value option written --option=value
//   typo-…                    an option that is not one, and a near miss of a real one
// and beside them: the hooks, the dispatcher's batch, and the repair's resume and revert, which the suite's list says it does not cover.
const path = require('node:path');
const { CHILDREN, ENVIRONMENT } = require('./setup.js');
const { MODEL_APPS, PCF, valueOf } = require('./surface-bases.js');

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

// The base with one option taken out (with its value), so the option can be given in another form.
function without(args, flag, takesValue) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === `--${flag}`) { if (takesValue) i += 1; continue; }
    if (!String(args[i]).startsWith(`--${flag}=`)) out.push(args[i]);
  }
  return out;
}

/**
 * The scenarios of one plugin for one tree. `inventory` is what surface-inventory.js read of BOTH versions ({ script: { command: { known,
 * needValue } } }, the union), so an option only one of them has is run on both. `covers` on each says which rows of the join it proves.
 */
function optionScenarios(cli, which, inventory, tree) {
  const bases = which === 'pcf' ? PCF : MODEL_APPS;
  const dataFixOrg = cli.SCENARIOS.find((s) => s.id === 'data-fix-plan').faults;
  const planStep = cli.SCENARIOS.find((s) => s.id === 'data-fix-plan').command;
  const out = [];
  const missing = [];
  const add = (id, script, base, command, args, covers, { bare = false } = {}) => {
    // An option checked before anything is read needs no set-up, and none is paid for.
    const setup = bare ? undefined : base.approves ? planStep : base.setup;
    out.push({
      id: `${which === 'pcf' ? 'pcf-' : ''}${id}`,
      command: { name: id.slice(0, 20), script: `${script}.js`, setup, args: (run, handed, printed) => args(run, printed, base.approves && handed && !bare ? approval(handed) : ['--plan-id', 'none', '--approve', 'none']).map(String) },
      input: base.input || 'small', entry: true,
      ...(base.service === 'data-fix' ? { faults: dataFixOrg.map((f) => ({ ...f, min: 0 })), fixedIds: true, privateFolder: true } : {}),
      ...(base.service === 'pcf' ? { faults: [PCF_ORG] } : {}),
      ...(base.platform ? { platform: base.platform } : {}),
      ...(base.files && !bare ? { prepare: (run) => base.files(run, tree) } : {}),
      covers: covers.map((c) => `${which} ${script}${command ? ` ${command}` : ''}${c}`),
    });
  };
  for (const [script, commands] of Object.entries(inventory)) {
    for (const [command, spec] of Object.entries(commands)) {
      const base = (bases[script] || {})[command];
      const at = `${script}${command ? `-${command}` : ''}`;
      if (!base) { missing.push(`${which} ${script}${command ? ` ${command}` : ''}: no base command in surface-bases.js`); continue; }
      const plain = (run, printed, handed) => base.args(run, printed, handed);
      const given = plain;
      add(`base-${at}`, script, base, command, given, ['']);
      if (!spec.known.length) continue;
      const needs = new Set(spec.needValue);
      add(`typo-${at}`, script, base, command, (run, p, h) => [...given(run, p, h), '--not-an-option'], [''], { bare: true });
      const near = spec.known.find((k) => k.length > 4);
      if (near) add(`typo-near-${at}`, script, base, command, (run, p, h) => [...given(run, p, h), `--${near.slice(0, -1)}`], [''], { bare: true });
      for (const flag of spec.known) {
        const takesValue = needs.has(flag);
        const given = (base.withOption && base.withOption[flag]) || plain;
        const value = takesValue ? valueOf(script, flag) : null;
        const row = [` --${flag}`];
        if (takesValue && !value) { missing.push(`${which} ${script}${command ? ` ${command}` : ''} --${flag}: no value in surface-bases.js`); continue; }
        const more = (run, p) => (takesValue ? [`--${flag}`, value(run, p)] : [`--${flag}`]);
        add(`opt-${at}-${flag}`, script, base, command, (run, p, h) => { const args = given(run, p, h); return [...without(args, flag, takesValue), ...more(run, p)]; }, row);
        if (takesValue) {
          add(`none-${at}-${flag}`, script, base, command, (run, p, h) => [...without(given(run, p, h), flag, true), `--${flag}`], row, { bare: true });
          add(`eq-${at}-${flag}`, script, base, command, (run, p, h) => [...without(given(run, p, h), flag, true), `--${flag}=${String(value(run, p))}`], row, { bare: true });
        } else add(`word-${at}-${flag}`, script, base, command, (run, p, h) => [...without(given(run, p, h), flag, false), `--${flag}`, 'maybe'], row, { bare: true });
      }
    }
  }
  return { scenarios: out, missing };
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
    input: 'pages3', entry: true, covers: [`${which} hooks/${file}`],
  })));
}

// What the suite's own list says it does not cover and this one can: the dispatcher's batch, and a repair resumed and put back after its journal.
function gapScenarios(cli) {
  const fs = require('node:fs');
  const find = (id) => cli.SCENARIOS.find((s) => s.id === id);
  const applied = find('data-fix-apply');
  const planned = (printed) => approval(printed[0]);
  const app = (run) => path.join(run, 'app');
  const after = (id, args) => ({ id, command: { name: id, script: 'data-fix.js', args, setup: applied.command }, input: 'small', faults: applied.faults, fixedIds: true, privateFolder: true });
  const batch = (id, lines) => ({
    id, input: 'small', command: { name: id, script: 'modelapps.js', args: (run) => ['--batch', `@${path.join(app(run), 'requests.json')}`] },
    prepare: (run) => fs.writeFileSync(path.join(app(run), 'requests.json'), JSON.stringify(lines(`@${path.join(app(run), 'app-spec.json')}`))), covers: ['model-apps modelapps --batch'],
  });
  return [
    after('gap-data-fix-resume-journal', (run, handed, printed) => ['resume', '--env', ENVIRONMENT, '--app-dir', app(run), ...planned(printed)]),
    after('gap-data-fix-revert-asks', (run, handed, printed) => ['revert', '--env', ENVIRONMENT, '--app-dir', app(run), ...planned(printed).slice(0, 2)]),
    batch('gap-batch-mixed', (spec) => [['spec.lint', '--spec', spec], ['spec.lint', '--nope'], ['no.such.operation'], ['spec.validate', '--spec', spec]]),
    batch('gap-batch-not-an-array', () => ({})),
    batch('gap-batch-signs-in-once', (spec) => [['app.plan', '--spec', spec, '--env', ENVIRONMENT], ['app.plan', '--spec', spec, '--env', ENVIRONMENT]]),
  ];
}

module.exports = { optionScenarios, hookScenarios, gapScenarios, PCF_ORG };
