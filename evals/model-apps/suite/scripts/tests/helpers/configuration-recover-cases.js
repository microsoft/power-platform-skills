'use strict';
// The configuration recovery pins, dealt over test files: the command line's (configuration-recovery-pins*.test.js) and the
// dispatcher's (configuration-recover-dispatch*.test.js). The bare-V8 proofs run them again in a child `node --test` that gives each
// file 60 s by default (its --test-timeout, helpers/bare-engine-swap.js); the sampled faults still exceeded that limit under load
// after the split, though the dispatcher took 16–22 s alone. Only that group gets an expanded budget for its real subprocesses. Each group's files run bare
// in a child and a test file of their own (configuration-recover-bare-v8-<group>.test.js).
//
// Here: the case tables the files run (TABLES), which file declares which tests and runs which tables (GROUPS), the guard that the
// split lost no file, test or table (splitGuard), and one group's bare proof (bareGroupProof).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const TESTS = path.resolve(__dirname, '..');

// The engine files the bare proofs swap: the recovery rules, their arguments, their ports and the operation.
const MODULES = Object.freeze(['features/configuration/configuration-recovery-run.js', 'features/configuration/configuration-recovery-arguments.js',
  'contract/configuration-recover-ports.js', 'operations/configuration-recover.js']);

const TABLES = Object.freeze({
  // The command line's sample: every fault kind, each at a position where a unit is left open (so prepare and resolve run as well as
  // inspect), and the argument forms beside it.
  RECOVERY_SCENARIOS: Object.freeze(['lost@2', '401@4', '412@6', '429@3', '500@5', 'reset@7']),
  RECOVERY_FORMS: Object.freeze(['--help', '--app-dir=value form', '--spec form', 'unknown option', 'prepare no env', 'resolve a wrong token',
    'quarantine of a valid receipt']),
  // The dispatcher's sample.
  DISPATCH_SCENARIOS: Object.freeze(['lost@3', '429@5', '500@8']),
  DISPATCH_FORMS: Object.freeze(['no command', 'two commands', '--help', 'unknown option', '--app-dir with no value', '--app-dir blank',
    '--app-dir=value form', '--spec form', '--app-dir repeated (last wins)', '--env with a path', 'inspect --unit', 'prepare no env',
    'quarantine without acknowledgment', 'quarantine of a valid receipt', 'quarantine-unreadable --acknowledge-unknown-dispatch=yes']),
  // Refused at the operation's admission on the dispatcher's route, where the command line takes the lease and refuses it later: an
  // approval token that is not one prepare prints. Each is INVALID_INPUT with nothing read, written or leased; each names the input it
  // refuses.
  ADMITTED: Object.freeze({ 'resolve a wrong token': 'approvalToken', 'resolve --accept-current-private-state=yes': 'approvalToken' }),
  // What a build binds in the redaction runs: values no fixture prints, so finding one anywhere is a leak, never a coincidence.
  PRIVATE: Object.freeze({ value: 'https://recovery-private-4f2d9a.contoso.com', connectionId: 'recovery-private-connection-8e3b71' }),
  // The dispatcher's command line reads its flags as the command line does: each switch, in each spelling, on each command.
  SWITCHES: Object.freeze(['accept-current-private-state', 'acknowledge-unknown-dispatch']),
  SPELLINGS: Object.freeze({
    '=false': (flag) => [`--${flag}=false`],
    '=true': (flag) => [`--${flag}=true`],
    'an empty value': (flag) => [`--${flag}=`],
    'a whitespace value': (flag) => [`--${flag}=  `],
    'a whitespace word after it': (flag) => [`--${flag}`, '  '],
  }),
  // The command lines, over a faulted state `s`, an app folder copy, its open unit and (for resolve) the token prepare printed.
  LINES: Object.freeze({
    inspect: (s, app) => ['inspect', '--app-dir', app, '--env', s.origin],
    prepare: (s, app, unit) => ['prepare', ...unitLine(s, app, unit)],
    resolve: (s, app, unit, token) => ['resolve', ...unitLine(s, app, unit), '--approval-token', token],
    'resolve quarantine-unreadable': (s, app) => ['resolve', '--app-dir', app, '--resolution', 'quarantine-unreadable'],
  }),
  // An accepted unit settled with a switch given false or a whitespace value: [name, faulted state, extra flags, the answer's code].
  // lost@7 leaves a Custom API to accept, lost@2 an environment variable whose current value needs the private-state acknowledgment.
  SETTLE_CASES: Object.freeze([
    ['custom-api =false', 'lost@7', ['--accept-current-private-state=false'], 'configuration-create-reconciled'],
    ['custom-api whitespace', 'lost@7', ['--accept-current-private-state=  '], 'configuration-create-reconciled'],
    ['environment variable =false', 'lost@2', ['--accept-current-private-state=false'], 'configuration-create-private-review-required'],
    ['environment variable whitespace', 'lost@2', ['--accept-current-private-state=  '], 'configuration-create-private-review-required'],
  ]),
  // Lines the command line refuses as a usage error: [command, extra flags, the words its stderr starts with].
  USAGE_REFUSALS: Object.freeze([
    ['inspect', ['--accept-current-private-state=false'], '--accept-current-private-state is not an inspect option'],
    ['resolve quarantine-unreadable', ['--acknowledge-unknown-dispatch=yes'], 'quarantine-unreadable needs --acknowledge-unknown-dispatch'],
  ]),
});

function unitLine(s, app, unit) {
  return ['--app-dir', app, '--env', s.origin, '--unit', unit, '--resolution', 'accept-current', '--deployment-settings', s.settingsFile];
}

// Each group: its pin files (names under scripts/tests/), each with the tests it declares and the tables it runs. The groups' files run
// bare one child per group; a group's child must count every test its files declare.
const GROUPS = Object.freeze({
  sample: {
    label: 'the sampled faults, argument forms, quarantine and lease',
    files: {
      'configuration-recovery-pins': {
        titles: ['the recovery command line answers what it answered: the sampled faults, argument forms, quarantine and lease'],
        tables: ['RECOVERY_SCENARIOS', 'RECOVERY_FORMS'],
      },
      'configuration-recover-dispatch': {
        titles: ['the dispatcher route answers what the command line answered: the sampled faults, argument forms, quarantine and lease'],
        tables: ['DISPATCH_SCENARIOS', 'DISPATCH_FORMS', 'ADMITTED'],
      },
    },
  },
  redaction: {
    label: 'the unit prepared and never sent, and the redaction scan',
    files: {
      'configuration-recovery-pins-redaction': {
        titles: ['a unit prepared and never sent: cancel-unsent resolves it, as the command line did',
          'no value a build bound, a variable value or a connection reference, reaches any raw output, request or file of the command'],
        tables: ['PRIVATE'],
      },
      'configuration-recover-dispatch-redaction': {
        titles: ['the dispatcher route cancels a unit prepared and never sent as the command line did',
          'on the dispatcher route no value a build bound, a variable value or a connection reference, reaches any raw output, request or file'],
        tables: ['PRIVATE'],
      },
    },
  },
  switches: {
    label: 'every switch spelling and usage refusal',
    files: {
      'configuration-recover-dispatch-switches': {
        titles: ['the dispatcher route settles an accepted unit with a switch given false or a whitespace value as the command line does',
          'the dispatcher route carries a line the command line refuses as a usage error whole: its printed object and its stderr text',
          'the dispatcher route reads every switch spelling on every command as the command line does'],
        tables: ['SETTLE_CASES', 'USAGE_REFUSALS', 'SWITCHES', 'SPELLINGS', 'LINES'],
      },
    },
  },
});

// The recovery pin files that are in scripts/tests now: every one of them must be in exactly one group, so a pin file added (or one
// split again) is run bare too, and a group naming a file that is gone fails.
const PIN_FILE = /^configuration-recover(?:y-pins|-dispatch)(?:-[\w-]+)?\.test\.js$/;
const pinFiles = () => fs.readdirSync(TESTS, { recursive: true }).map((name) => path.basename(name)).filter((name) => PIN_FILE.test(name)).map((name) => name.replace(/\.test\.js$/, ''));
const filesOf = (group) => Object.keys(GROUPS[group].files);

// What the split must keep, as problems (empty when it kept all): every pin file in one group, each file declaring the tests its group
// lists and naming the tables it runs, and every table run by some file. `read(name)` answers a pin file's source.
function splitProblems({ files = pinFiles(), read = (name) => fs.readFileSync(fs.readdirSync(TESTS, { recursive: true }).map((one) => path.join(TESTS, one)).find((one) => path.basename(one) === `${name}.test.js`), 'utf8') } = {}) {
  const { titleIndex } = require('./test-durations-refresh.js');
  const problems = [];
  const listed = Object.keys(GROUPS).flatMap(filesOf);
  for (const name of new Set(listed)) if (listed.filter((other) => other === name).length > 1) problems.push(`${name} is in two groups`);
  for (const name of listed) if (!files.includes(name)) problems.push(`${name} is in a group but not in scripts/tests`);
  for (const name of files) if (!listed.includes(name)) problems.push(`${name} is in no group, so no bare proof runs it`);
  const present = listed.filter((name) => files.includes(name));
  const keyOf = (name) => `scripts/tests/${name}.test.js`;
  const titlesOf = titleIndex(present.map(keyOf), (key) => read(path.basename(key, '.test.js')));
  const used = new Set();
  for (const group of Object.keys(GROUPS)) {
    for (const [name, { titles, tables }] of Object.entries(GROUPS[group].files)) {
      if (!present.includes(name)) continue;
      for (const title of titles) if (!titlesOf(title).includes(keyOf(name))) problems.push(`${name} does not declare the test "${title}"`);
      const source = read(name);
      for (const table of tables) {
        if (!Object.hasOwn(TABLES, table)) problems.push(`${name} runs the table ${table}, which is not in TABLES`);
        else if (!new RegExp(`\\b${table}\\b`).test(source)) problems.push(`${name} does not run the table ${table}`);
        else used.add(table);
      }
    }
  }
  for (const table of Object.keys(TABLES)) if (!used.has(table)) problems.push(`no pin file runs the table ${table}`);
  return problems;
}

function splitGuard() {
  test('the configuration recovery pin files, their tests and their case tables are all in the split, each file in one bare group', () => {
    assert.deepEqual(splitProblems(), []);
  });
}

// One group's bare proof: its pin files pass over MODULES with every Node global shadowed, one child for the group, counting every
// test the group's files declare.
function bareGroupProof(group) {
  if (!Object.hasOwn(GROUPS, group)) throw new Error(`configuration-recover-cases: no group ${JSON.stringify(group)}`);
  const { runSwapped } = require('./bare-engine-swap.js');
  const tests = Object.values(GROUPS[group].files).reduce((sum, file) => sum + file.titles.length, 0);
  const budget = group === 'sample' ? { testTimeoutMs: 300000, runTimeoutMs: 360000 } : {};
  const run = runSwapped({ modules: MODULES, suites: filesOf(group), ...budget });
  assert.equal(run.status, 0, run.out.slice(-4000));
  assert.ok(run.tests >= tests && run.fail === 0, `${run.tests} tests (${tests} expected), ${run.fail} failed`);
}

module.exports = { MODULES, TABLES, GROUPS, PIN_FILE, splitProblems, splitGuard, bareGroupProof };
