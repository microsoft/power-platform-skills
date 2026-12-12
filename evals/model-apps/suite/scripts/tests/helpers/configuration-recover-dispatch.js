'use strict';
// What the dispatcher route's recovery pins (configuration-recover-dispatch*.test.js) share: the comparison of a dispatcher run with
// the command line's golden, and the runs of one command line on both routes over a faulted first build.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { faultedState, copyApp, runOnce, normaliser, filesUnder, payloadOf } = require('./configuration-recovery-pins.js');
const { TABLES } = require('./configuration-recover-cases.js');
const OPERATIONS = require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
const { undeclared } = require('../../../../../../plugins/model-apps/engine/contract/result-schema.js');

const PINNED = ['status', 'requests', 'effects', 'files'];

// A dispatcher run against the command line's golden run: the payload as the script prints it, the exit code, the requests, the file
// effects and the files left. Every answer (inspect's and prepare's) declares each field it has in the operation's result schema;
// `answered` counts them by command, so a test can show both kinds were held to it.
function goldenComparer() {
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
  return { same, answered };
}

// Each line runs on both routes, each over its own copy of the app folder, and is compared as one run: the payload printed (the
// dispatcher's envelope result, or its refusal's details.payload), the exit code, the diagnostic written on stderr (on the dispatcher's
// route, the text its envelope carries as error.details.stderr), every request, every file effect and the files left. One normaliser
// per run, reading its texts in the same order on both routes, so an id or a hash is numbered alike on each.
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

// The faulted first builds of one test file (configuration-recovery-pins.js faultedState), each built once and shared by the file's
// tests, with the unit inspect lists as open; removed when the file ends. `stateOf('lost@7')` answers the state of an answer lost at
// the 7th write. `bothRoutes(state, command, extra)` runs one command with `extra` flags on both routes, each over its own copy; a
// resolve is first prepared (by the command line) on that copy.
function faultedWorlds() {
  let tmpRoot = null;
  const states = new Map();
  test.after(() => {
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5 });
  });
  const { LINES } = TABLES;
  async function stateOf(name) {
    if (!states.has(name)) {
      states.set(name, (async () => {
        tmpRoot = tmpRoot || fs.mkdtempSync(path.join(os.tmpdir(), 'configuration-recover-argv-'));
        const [kind, at] = name.split('@');
        const restore = require('./configuration-fold-vectors.js').fastTimers();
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
  return { stateOf, bothRoutes };
}

module.exports = { ROUTES, goldenComparer, compared, lineRun, inTurn, faultedWorlds };
