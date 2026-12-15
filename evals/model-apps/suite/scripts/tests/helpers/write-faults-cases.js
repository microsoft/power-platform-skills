'use strict';
// The fault pins of the write scripts (write-faults-<script>.test.js): each case runs the REAL script over its fake, with a fault put in
// front of the fake at the transport the client sends on (write-pin-faults-preload.js), under the request recorder — so a case pins the
// exit status, stdout, stderr, the files the run left, and every request the run sent, in order, the faulted one included.
//   ANSWERS      the answers a request can meet: each HTTP refusal the platform gives (429 with and without a Retry-After), a dropped
//                connection, an answer lost after the write was applied, and a body cut off
//   rerun        a second run after a first one (a lost answer, or a run killed with its write in flight), over the environment the first
//                left: the first is run in the case's setup, with the fault, and its applied writes are replayed into the second's fake
// Recorded from the scripts as they were before their logic moved behind engine operations; regenerate (only for an intended change)
// with UPDATE_GOLDENS=1.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('./temp-dirs.js');
const { runCases, refuseSystemEnded } = require('./cli-characterization.js');
const { GOLDEN_DIR, UPDATE } = require('./golden.js');

const HELPERS = __dirname;
const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');
const RECORDER = path.join(HELPERS, 'write-request-recorder-preload.js');
const FAULTS = path.join(HELPERS, 'write-pin-faults-preload.js');
const ENV = 'https://contoso.crm.dynamics.com';

const ANSWERS = {
  '401': { status: 401, message: 'The user is not a member of the organization.' },
  '403': { status: 403, message: 'Principal user is missing a privilege.' },
  '404': { status: 404, message: 'Resource not found.' },
  '412': { status: 412, message: 'A record with matching key values already exists.' },
  '429-retry-after': { status: 429, retryAfter: 2, message: 'Number of requests exceeded the limit.' },
  '429': { status: 429, message: 'Number of requests exceeded the limit.' },
  '500': { status: 500, message: 'Internal error.' },
  '503': { status: 503, message: 'Service unavailable.' },
  drop: 'drop',
  lost: 'lost',
  broken: 'broken',
};
const EVERY = Object.keys(ANSWERS);

// A fake: its preload and the environment variables that configure it.
const fake = (preload, env = {}) => ({ preload: path.join(HELPERS, preload), env });

// One case: `faults` is [{ method?, path, nth?, answer }] (write-pin-faults-preload.js), `answer` a key of ANSWERS or the answer itself.
function faultCase(script, id, argv, over, faults = [], extra = {}) {
  const rules = faults.map((rule) => ({ ...rule, answer: typeof rule.answer === 'string' && ANSWERS[rule.answer] ? ANSWERS[rule.answer] : rule.answer }));
  return {
    script,
    id,
    argv,
    ...extra,
    preload: RECORDER,
    env: (ctx) => ({
      ...over.env,
      ...(extra.env ? extra.env(ctx) : {}),
      WRITE_PIN_INNER_PRELOAD: FAULTS,
      WRITE_PIN_FAULTS_INNER: over.preload,
      WRITE_PIN_FAULTS: JSON.stringify(rules),
      WRITE_PIN_REQUEST_LOG: path.join(ctx.run, '..', `${path.basename(ctx.run)}.requests.json`),
    }),
  };
}

// The case's fault answers each of `answers` on the request `where` names: one case each, `<prefix>-<answer>`.
const eachAnswer = (script, prefix, argv, over, where, answers = EVERY, extra = {}) => answers.map((answer) => faultCase(script, `${prefix}-${answer}`, argv, over, [{ ...where, answer }], extra));

// A rerun: the first run (with `first` faults) is made in the case's setup, in the same folder and temp folder, and what it applied is
// replayed into the second run's fake. The first run's own record is its own case (its fault alone); here only what the second does is pinned.
function rerun(script, id, argv, over, first, extra = {}) {
  const journal = (ctx) => path.join(ctx.run, '..', `${path.basename(ctx.run)}.journal`);
  return faultCase(script, id, argv, over, [], {
    ...extra,
    setup: (ctx) => {
      if (extra.setup) extra.setup(ctx);
      const env = { ...process.env };
      for (const key of Object.keys(env)) if (/^(GENPAGE_ENABLE_|FAKE_|WRITE_PIN_|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/i.test(key)) delete env[key];
      const config = path.join(ctx.run, '..', `${path.basename(ctx.run)}.config`);
      fs.mkdirSync(config, { recursive: true });
      const firstArgv = typeof argv === 'function' ? argv(ctx) : argv;
      // spawnSync waits for the first run to end — a killed one included — so no process of it outlives the setup.
      const run = spawnSync(process.execPath, ['--require', FAULTS, path.join(SCRIPTS, script), ...firstArgv], {
        cwd: ctx.run,
        encoding: 'utf8',
        timeout: 60000,
        env: {
          ...env,
          ...over.env,
          POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
          POWER_PLATFORM_SKILLS_CONFIG_DIR: config,
          TMP: ctx.tmp, TEMP: ctx.tmp, TMPDIR: ctx.tmp,
          WRITE_PIN_FAULTS_INNER: over.preload,
          WRITE_PIN_FAULTS: JSON.stringify(first.map((rule) => ({ ...rule, answer: ANSWERS[rule.answer] || rule.answer }))),
          WRITE_PIN_FAULTS_JOURNAL: journal(ctx),
        },
      });
      if (run.error) throw run.error;
      if (!fs.existsSync(journal(ctx))) throw new Error(`${script} ${id}: the first run applied nothing (exit ${run.status}, ${run.signal}): ${run.stderr}`);
    },
    env: (ctx) => ({ ...(extra.env ? extra.env(ctx) : {}), WRITE_PIN_FAULTS_REPLAY: journal(ctx) }),
  });
}

// Every access token a fake hands the client: none may reach what a run prints or writes.
const TOKENS = ['test-token'];

const goldenName = (script) => `write-faults-${script.replace(/\.js$/, '')}.json`;

// A run's temporary workspace is named by the script, its pid and a random suffix (mkdtemp), as is the notice a later run gives when it
// removes one a killed run left: "… create-connection-reference-29436-Ywg7ZE (pid 29436)". Only the pid and the suffix are replaced.
// Where the system has user ids (Linux, macOS) the folder that holds the workspaces carries the user's id, so that two users of one
// machine do not share it: ".../power-platform-skills-model-apps-1001". Windows has no such id and no suffix; the pins name the folder
// without one, so the id is dropped.
const WORKSPACE = [
  [/(power-platform-skills-model-apps)-\d+(?![-\w])/g, '$1'],
  [/([a-z]+(?:-[a-z]+)*)-\d+-[A-Za-z0-9]{6}\b/g, '$1-<pid>-<suffix>'],
  [/\(pid \d+\)/g, '(pid <pid>)'],
];
const scrub = (value, rules) => (value === null || value === undefined ? value : JSON.parse(rules.reduce((t, [re, to]) => t.replace(re, to), JSON.stringify(value))));

async function record(script, cases, normalize = []) {
  const work = makeTempDir('write-faults-');
  const records = (await runCases(path.join(work, 'runs'), cases, { concurrency: 4 }))[script];
  for (const r of Object.values(records)) for (const field of ['stdout', 'stderr', 'files']) r[field] = scrub(r[field], WORKSPACE);
  cases.forEach((c, i) => {
    const log = path.join(work, 'runs', `${i}.requests.json`);
    const text = fs.existsSync(log) ? normalize.reduce((t, [re, to]) => t.replace(re, to), fs.readFileSync(log, 'utf8')) : null;
    records[c.id].requests = text === null ? null : JSON.parse(text);
  });
  return records;
}

// Records the cases and compares them with the golden (or writes it, under UPDATE_GOLDENS=1), field by field.
async function pinFaults(script, cases, normalize = []) {
  const records = await record(script, cases, normalize);
  const file = path.join(GOLDEN_DIR, goldenName(script));
  if (UPDATE) {
    refuseSystemEnded(script, goldenName(script), records);
    fs.writeFileSync(file, `${JSON.stringify(records, null, 2)}\n`);
  }
  const problems = [];
  for (const [id, r] of Object.entries(records)) {
    for (const token of TOKENS) {
      if (`${r.stdout}\n${r.stderr}`.includes(token)) problems.push(`${id}: prints the access token`);
    }
  }
  if (!UPDATE) {
    const expected = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const id of new Set([...Object.keys(expected), ...Object.keys(records)])) {
      if (!(id in records) || !(id in expected)) { problems.push(`${id}: ${id in records ? 'new' : 'no longer run'}`); continue; }
      for (const field of ['argv', 'exit', 'stdout', 'stderr', 'files', 'requests']) {
        if (JSON.stringify(expected[id][field]) === JSON.stringify(records[id][field])) continue;
        problems.push(`${id}: ${field} differs\n    expected ${JSON.stringify(expected[id][field]).slice(0, 800)}\n    actual   ${JSON.stringify(records[id][field]).slice(0, 800)}`);
      }
    }
  }
  assert.deepEqual(problems, [], `${script} no longer does what golden/${goldenName(script)} pinned`);
}

module.exports = { ENV, ANSWERS, EVERY, fake, faultCase, eachAnswer, rerun, pinFaults };
