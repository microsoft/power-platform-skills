'use strict'; // @test area=build layer=unit kind=golden
// The dispatcher's route of configuration recovery (`node scripts/modelapps.js configuration.recover …`, the engine operation
// configuration.recover) against what the command line answered before its rules moved into the engine
// (golden/configuration-recovery-pins.json): for the same command line, the payload the script printed (the envelope's result, or its
// refusal's details.payload; the dispatcher's own refusal of a line carries the script's words), the exit code, every request with a
// hash of its body, every file effect in order and the files left. Only the printing differs: the dispatcher prints the engine's
// envelope on stdout and a warning as the envelope's, not the script's line on stderr. No value the deployment settings bind reaches
// any output, request or file. Every answer (inspect's and prepare's) declares each field it has in the operation's result schema.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { recordAll, recordUnsent, GOLDEN, UNSENT_GOLDEN, payloadOf, faultedState, copyApp, runOnce, normaliser, filesUnder } = require('./helpers/configuration-recovery-pins.js');
const { OPERATIONS } = require('../../engine/operations/registry.js');
const { undeclared } = require('../../engine/contract/result-schema.js');

const SCENARIOS = ['lost@3', '429@5', '500@8'];
const FORMS = ['no command', 'two commands', '--help', 'unknown option', '--app-dir with no value', '--app-dir blank', '--app-dir=value form',
  '--spec form', '--app-dir repeated (last wins)', '--env with a path', 'inspect --unit', 'prepare no env', 'quarantine without acknowledgment',
  'quarantine of a valid receipt', 'quarantine-unreadable --acknowledge-unknown-dispatch=yes'];
// Refused at the operation's admission on the dispatcher's route, where the command line takes the lease and refuses it later: an
// approval token that is not one prepare prints. Each is INVALID_INPUT with nothing read, written or leased; each names the input it
// refuses.
const ADMITTED = { 'resolve a wrong token': 'approvalToken', 'resolve --accept-current-private-state=yes': 'approvalToken' };
const PINNED = ['status', 'requests', 'effects', 'files'];
// What a build binds in the redaction runs: values no fixture prints, so finding one anywhere is a leak, never a coincidence.
const PRIVATE = { value: 'https://recovery-private-4f2d9a.contoso.com', connectionId: 'recovery-private-connection-8e3b71' };

const op = OPERATIONS.find((o) => o.id === 'configuration.recover');
const answered = { inspect: 0, prepare: 0 };
const same = (now, was, where) => {
  if (now.parsed && now.parsed.ok) {
    answered[now.parsed.result.command] += 1;
    assert.deepEqual(undeclared(op.result, now.parsed.result), [], `${where}: a field the result schema does not declare`);
  }
  assert.deepEqual(now.payloadText, was.stdout, `${where}: the payload`);
  for (const key of PINNED) assert.deepEqual(now[key], was[key], `${where}: ${key}`);
};

test('the dispatcher route answers what the command line answered: the sampled faults, argument forms, quarantine and lease', async () => {
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const { golden: now, leaked } = await recordAll({ route: 'dispatch', scenarios: SCENARIOS, forms: [...FORMS, ...Object.keys(ADMITTED)], extras: true });
  assert.deepEqual(leaked, []);
  for (const name of SCENARIOS) {
    assert.equal(now.scenarios[name].length, golden.scenarios[name].length, `${name}: the runs`);
    now.scenarios[name].forEach((run, i) => same(run, golden.scenarios[name][i], `${name} run ${i}`));
  }
  for (const name of FORMS) same(now.arguments[name], golden.arguments[name], name);
  for (const [name, member] of Object.entries(ADMITTED)) {
    const { parsed, status, requests, effects } = now.arguments[name];
    assert.equal(status, 1, name);
    assert.deepEqual([parsed.error.code, parsed.error.outcome, requests, effects], ['INVALID_INPUT', 'nothing', [], []], name);
    assert.ok(parsed.error.message.includes(member), `${name}: ${parsed.error.message}`);
  }
  now.quarantine.runs.forEach((run, i) => same(run, golden.quarantine.runs[i], `quarantine run ${i}`));
  same(now.lease.held, golden.lease.held, 'lease held');
  same(now.lease.gone, golden.lease.gone, 'lease gone');
  // The taken-over lock's warning is the envelope's, with the command line's words.
  const gone = JSON.parse(now.lease.gone.stdout);
  assert.ok(Array.isArray(gone.warnings) && gone.warnings.length > 0, 'the lease warning reaches the envelope');
  assert.ok(golden.lease.gone.stderr.includes(gone.warnings[0]), 'with the command line\'s words');
  assert.ok(answered.inspect > 0 && answered.prepare > 0, `answers held to the result schema: ${JSON.stringify(answered)}`);
});

test('the dispatcher route cancels a unit prepared and never sent as the command line did', async () => {
  const golden = JSON.parse(fs.readFileSync(UNSENT_GOLDEN, 'utf8'));
  const { golden: now, leaked } = await recordUnsent({ route: 'dispatch' });
  assert.deepEqual(leaked, []);
  assert.equal(now.runs.length, golden.runs.length, 'the runs');
  now.runs.forEach((run, i) => same(run, golden.runs[i], `unsent run ${i}`));
  // The completed resolution is the command line's stop: OPERATION_FAILED, partial (the receipt changed), the printed object kept.
  const { error } = now.runs[2].parsed;
  assert.deepEqual([error.code, error.outcome, error.details.payload.code], ['OPERATION_FAILED', 'partial', 'configuration-create-reconciled']);
});

test('on the dispatcher route no value a build bound, a variable value or a connection reference, reaches any raw output, request or file', async () => {
  const all = await recordAll({ route: 'dispatch', scenarios: ['lost@2', 'lost@3'], forms: ['inspect --deployment-settings'], extras: true, secrets: PRIVATE });
  const unsent = await recordUnsent({ route: 'dispatch', secrets: PRIVATE });
  for (const { leaked, planted } of [all, unsent]) {
    assert.deepEqual(leaked, []);
    assert.ok(planted.includes(PRIVATE.value) && planted.includes(PRIVATE.connectionId), `bound: ${planted.join(', ')}`);
  }
});

// The dispatcher's command line reads its flags as the command line does, so for the same flags it does what the command line does.
// Each line runs on both routes, each over its own copy of the app folder, and is compared as one run: the payload printed (the
// dispatcher's envelope result, or its refusal's details.payload), the exit code, the diagnostic written on stderr (on the dispatcher's
// route, the text its envelope carries as error.details.stderr), every request, every file effect and the files left. One normaliser
// per run, reading its texts in the same order on both routes, so an id or a hash is numbered alike on each.
const SWITCHES = ['accept-current-private-state', 'acknowledge-unknown-dispatch'];
const SPELLINGS = {
  '=false': (flag) => [`--${flag}=false`],
  '=true': (flag) => [`--${flag}=true`],
  'an empty value': (flag) => [`--${flag}=`],
  'a whitespace value': (flag) => [`--${flag}=  `],
  'a whitespace word after it': (flag) => [`--${flag}`, '  '],
};
const unitLine = (s, app, unit) => ['--app-dir', app, '--env', s.origin, '--unit', unit, '--resolution', 'accept-current', '--deployment-settings', s.settingsFile];
const LINES = {
  inspect: (s, app) => ['inspect', '--app-dir', app, '--env', s.origin],
  prepare: (s, app, unit) => ['prepare', ...unitLine(s, app, unit)],
  resolve: (s, app, unit, token) => ['resolve', ...unitLine(s, app, unit), '--approval-token', token],
  'resolve quarantine-unreadable': (s, app) => ['resolve', '--app-dir', app, '--resolution', 'quarantine-unreadable'],
};
const ROUTES = ['script', 'dispatch'];
const compared = (run) => Object.fromEntries(Object.entries(run).filter(([key]) => !['raw', 'parsed', 'app', 'argv'].includes(key)));

async function lineRun(state, route, argv, appDir) {
  const raw = await runOnce({ route, argv, caseDir: state.caseDir, orgFile: state.orgFile });
  const norm = normaliser([appDir, state.caseDir]);
  let parsed = null;
  try {
    parsed = JSON.parse(raw.stdout);
  } catch { /* not JSON: compared as text */ }
  const details = route === 'dispatch' && parsed && parsed.error && parsed.error.details;
  return {
    status: raw.status,
    payload: parsed ? JSON.parse(norm(JSON.stringify(payloadOf(parsed, route)), { json: true })) : norm(raw.stdout),
    stderr: norm(route === 'dispatch' ? (details && details.stderr) || '' : raw.stderr),
    requests: raw.requests.map((line) => norm(line, { json: true })),
    effects: raw.effects.map((line) => norm(line)),
    files: filesUnder(appDir, norm),
    raw,
    parsed,
  };
}

// The jobs, a few processes at a time.
async function inTurn(jobs) {
  const out = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++;
      out[i] = await jobs[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.max(2, Math.min(6, os.cpus().length - 1)) }, worker));
  return out;
}

// A faulted first build (configuration-recovery-pins.js faultedState) and the unit inspect lists as open: lost@7 leaves a Custom API
// to accept, lost@2 an environment variable whose current value needs the private-state acknowledgment.
let tmpRoot = null;
const states = new Map();
async function stateOf(name) {
  if (!states.has(name)) {
    states.set(name, (async () => {
      tmpRoot = tmpRoot || fs.mkdtempSync(path.join(os.tmpdir(), 'configuration-recover-argv-'));
      const [kind, at] = name.split('@');
      const restore = require('./helpers/configuration-fold-vectors.js').fastTimers();
      let state;
      try {
        state = await faultedState(tmpRoot, kind, Number(at));
      } finally {
        restore();
      }
      const inspected = await runOnce({ route: 'script', argv: LINES.inspect(state, state.appDir), caseDir: state.caseDir, orgFile: state.orgFile });
      const unit = JSON.parse(inspected.stdout).units.find((u) => u.state === 'open');
      assert.ok(unit, `${name}: an open unit`);
      return { ...state, unit: unit.unitId };
    })());
  }
  return states.get(name);
}
test.after(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5 });
});

// One command with `extra` flags on both routes, each over its own copy; a resolve is first prepared (by the command line) on that copy.
let copies = 0;
async function bothRoutes(state, command, extra) {
  const slug = `argv-${(copies += 1)}`;
  const out = {};
  for (const route of ROUTES) {
    const app = copyApp(state, `${slug}-${route}`);
    let token;
    if (command === 'resolve') {
      const prepared = await runOnce({ route: 'script', argv: LINES.prepare(state, app, state.unit), caseDir: state.caseDir, orgFile: state.orgFile });
      token = JSON.parse(prepared.stdout).approvalToken;
      assert.equal(typeof token, 'string', `prepared: ${prepared.stdout}`);
    }
    const argv = [...LINES[command](state, app, state.unit, token), ...extra];
    out[route] = { ...(await lineRun(state, route, argv, app)), app, argv };
  }
  return out;
}

test('the dispatcher route settles an accepted unit with a switch given false or a whitespace value as the command line does', async () => {
  const custom = await stateOf('lost@7');
  const variable = await stateOf('lost@2');
  const cases = [
    ['custom-api =false', custom, ['--accept-current-private-state=false'], 'configuration-create-reconciled'],
    ['custom-api whitespace', custom, ['--accept-current-private-state=  '], 'configuration-create-reconciled'],
    ['environment variable =false', variable, ['--accept-current-private-state=false'], 'configuration-create-private-review-required'],
    ['environment variable whitespace', variable, ['--accept-current-private-state=  '], 'configuration-create-private-review-required'],
  ];
  await inTurn(cases.map(([name, state, extra, code]) => async () => {
    const runs = await bothRoutes(state, 'resolve', extra);
    assert.deepEqual(compared(runs.dispatch), compared(runs.script), name);
    assert.equal(runs.script.payload.code, code, name);
    if (code !== 'configuration-create-reconciled') return;
    // Settled: the environment read with GETs only (17 for this Custom API), the receipt changed and the token spent.
    assert.equal(runs.script.status, 1, name);
    assert.equal(runs.script.requests.length, 17, name);
    assert.ok(runs.script.requests.every((line) => JSON.parse(line)[0] === 'GET'), name);
    const again = {};
    for (const route of ROUTES) again[route] = await lineRun(state, route, runs[route].argv, runs[route].app);
    assert.deepEqual(compared(again.dispatch), compared(again.script), `${name}: again`);
    assert.equal(again.script.payload.code, 'configuration-create-approval-stale', `${name}: again`);
  }));
});

test('the dispatcher route carries a line the command line refuses as a usage error whole: its printed object and its stderr text', async () => {
  const state = await stateOf('lost@7');
  const cases = [
    ['inspect', ['--accept-current-private-state=false'], '--accept-current-private-state is not an inspect option'],
    ['resolve quarantine-unreadable', ['--acknowledge-unknown-dispatch=yes'], 'quarantine-unreadable needs --acknowledge-unknown-dispatch'],
  ];
  await inTurn(cases.map(([command, extra, words]) => async () => {
    const runs = await bothRoutes(state, command, extra);
    const { script, dispatch } = runs;
    assert.ok(script.raw.stderr.startsWith(words) && script.raw.stderr.includes('Usage: node scripts/configuration-recovery.js'), script.raw.stderr);
    assert.deepEqual([dispatch.parsed.error.code, dispatch.parsed.error.outcome], ['INVALID_INPUT', 'nothing'], command);
    assert.deepEqual(dispatch.parsed.error.details.payload, JSON.parse(script.raw.stdout), `${command}: the printed object`);
    assert.equal(dispatch.parsed.error.details.stderr, script.raw.stderr, `${command}: the stderr text`);
    assert.equal(dispatch.status, script.status, command);
    for (const run of [script, dispatch]) assert.deepEqual([run.raw.requests, run.raw.effects], [[], []], `${command}: nothing read or written`);
  }));
});

test('the dispatcher route reads every switch spelling on every command as the command line does', async () => {
  const state = await stateOf('lost@7');
  const cases = [];
  for (const command of Object.keys(LINES)) {
    for (const flag of SWITCHES) for (const [spelling, extra] of Object.entries(SPELLINGS)) cases.push([`${command} --${flag} ${spelling}`, command, extra(flag)]);
  }
  const differing = [];
  await inTurn(cases.map(([name, command, extra]) => async () => {
    const runs = await bothRoutes(state, command, extra);
    try {
      assert.deepEqual(compared(runs.dispatch), compared(runs.script));
    } catch (error) {
      differing.push(`${name}: ${error.message.split('\n').slice(0, 12).join(' ')}`);
    }
  }));
  assert.deepEqual(differing, [], `${differing.length} of ${cases.length} lines differ`);
});
