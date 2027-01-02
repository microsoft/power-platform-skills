'use strict';
// Characterization harness for the CLIs that now go through the engine facade (engine/index.js).
//
// It runs each CLI as a REAL child process — the same node, the real script, the real `emitResult` and exit path — over a fixed
// offline corpus of App Specs, and records exactly what a caller can observe: stdout, stderr, the exit status and every file the
// run left behind. The goldens it produces were written by the code BEFORE the CLIs were re-pointed, so a re-pointed CLI that
// prints one byte differently fails here.
//
// Offline by construction: PATH holds only an empty folder, so a CLI that reached for `az` or `pac` would fail rather than sign in,
// and the build's dry run is given `--no-live-plan`. verify-model-app runs under helpers/fake-verify-preload.js, which replaces the
// four things that would reach an environment.
//
// What is normalized, and why (nothing else is):
//   - absolute paths: the repository root, the corpus folder and each run's own folder are machine-specific. They become <REPO>,
//     <CORPUS> and <RUN>, with the rest of the path written with '/', so the goldens are the same on Windows, Linux and macOS.
//   - a Node crash: see normalizeCrash.
// Large outputs are recorded as their SHA-256 and length (plus the first line) rather than in full, to keep the goldens small: the
// hash pins every byte all the same.
const { PLUGIN_ROOT, REPO_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { envWithOnlyOnPath } = require('./fake-pac.js');
const { endedItself, track, waitForDetached } = require('./detached-children.js');

const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');
const PLUGIN = path.resolve(PLUGIN_ROOT);
const REPO = path.resolve(REPO_ROOT, '.');
const FAKE_VERIFY_PRELOAD = path.join(__dirname, 'fake-verify-preload.js');
const ENV_URL = 'https://contoso.crm.dynamics.com';
const INLINE_LIMIT = 4096;

// Every committed App Spec the evaluations and the samples ship: the valid half of the corpus.
function committedSpecs() {
  const out = [];
  const fixtures = path.join(REPO, 'evals', 'model-apps', 'app-builder', 'fixtures');
  for (const dir of fs.readdirSync(fixtures).sort()) {
    for (const name of fs.readdirSync(path.join(fixtures, dir)).sort()) {
      if (/app-spec\.json$/.test(name)) out.push({ id: `eval/${dir}/${name}`, file: path.join(fixtures, dir, name) });
    }
  }
  const samples = path.join(PLUGIN, 'samples');
  for (const name of fs.readdirSync(samples).sort()) {
    if (/^app-spec\..*\.json$/.test(name)) out.push({ id: `sample/${name}`, file: path.join(samples, name) });
  }
  return out;
}

// Invalid mutations of one sample: each is a shape an author really produces mid-edit, or a file that is not a spec at all.
function mutations() {
  const base = () => JSON.parse(fs.readFileSync(path.join(PLUGIN, 'samples', 'app-spec.project-tracker.json'), 'utf8'));
  const edit = (fn) => { const s = base(); fn(s); return JSON.stringify(s, null, 2); };
  return {
    // An empty file: the one JSON failure whose message every supported Node release words the same way.
    'not-json': '',
    'empty-object': '{}',
    'array-root': '[]',
    'entities-object': edit((s) => { s.entities = {}; }),
    'entities-null-entry': edit((s) => { s.entities = [null]; }),
    'bad-column-type': edit((s) => { s.entities[0].columns[0].type = 'Nope'; }),
    'missing-app': edit((s) => { delete s.app; }),
    'unknown-top-level-key': edit((s) => { s.frobnicate = true; }),
    'schema-version-99': edit((s) => { s.schemaVersion = 99; }),
    'form-without-entity': edit((s) => { s.forms = [{ name: 'Orphan' }]; }),
  };
}

// Writes the mutations into `dir` and answers the whole corpus: [{ id, file }].
function buildCorpus(dir) {
  const specs = committedSpecs();
  for (const [name, text] of Object.entries(mutations())) {
    const caseDir = path.join(dir, name);
    fs.mkdirSync(caseDir, { recursive: true });
    const file = path.join(caseDir, 'app-spec.json');
    fs.writeFileSync(file, text);
    specs.push({ id: `invalid/${name}`, file });
  }
  return specs;
}

// The CLI variants characterized. `argv(spec, run)` builds the arguments from the spec path and the run's own folder.
const VARIANTS = {
  'lint-app-spec': { script: 'lint-app-spec.js', argv: (s) => ['--spec', `@${s}`] },
  'lint-app-spec-json': { script: 'lint-app-spec.js', argv: (s) => ['--spec', `@${s}`, '--json'] },
  'lint-app-spec-strict-deploy': { script: 'lint-app-spec.js', argv: (s) => ['--spec', `@${s}`, '--json', '--strict', '--profile', 'deploy'] },
  'preview-app': { script: 'preview-app.js', argv: (s) => ['--spec', `@${s}`] },
  'preview-form': { script: 'preview-form.js', argv: (s) => ['--spec', `@${s}`] },
  'write-app-spec-doc': { script: 'write-app-spec-doc.js', argv: (s, run) => ['--spec', `@${s}`, '--out', path.join(run, 'out', 'model-app-plan.md')] },
  'build-model-app-dry-run': { script: 'build-model-app.js', argv: (s) => ['--env', ENV_URL, '--spec', `@${s}`, '--no-live-plan'] },
  'verify-model-app': {
    script: 'verify-model-app.js',
    argv: (s) => ['--env', ENV_URL, '--spec', `@${s}`],
    preload: FAKE_VERIFY_PRELOAD,
    env: { FAKE_VERIFY: JSON.stringify({ result: { ok: false, checks: [{ kind: 'entity', name: 'new_project', present: true }, { kind: 'view', name: 'new_project.Active Projects', present: false, detail: 'not found' }], missing: [{ kind: 'view', name: 'new_project.Active Projects', detail: 'not found' }], unverified: ['a label was not compared'] } }) },
  },
};

// Usage errors, which need no spec: each CLI's own refusal of a flag it does not know and of a missing --spec.
const USAGE_CASES = {
  'lint-app-spec': [['--bogus'], [], ['--spec'], ['--json', '--profile', 'nope', '--spec', '@x.json'], ['--json', 'stray', '--spec', '@x.json'], ['--help']],
  'preview-app': [['--bogus'], []],
  'preview-form': [['--bogus'], [], ['--spec', '@x.json', '--entity']],
  'write-app-spec-doc': [['--bogus'], []],
  'build-model-app-dry-run': [['--bogus'], [], ['--env', ENV_URL, '--spec', '@x.json', '--preview-push', '--no-live-plan']],
  'verify-model-app': [['--bogus'], [], ['--env', ENV_URL, '--spec', '@x.json', '--language-code', 'abc']],
};

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Replaces each root (raw, and JSON-escaped where its separator is '\') and the rest of the path after it with `<TOKEN>/rest`.
function normalizePaths(text, roots) {
  let out = text;
  for (const [root, token] of roots) {
    const variants = new Set([root]);
    try { variants.add(fs.realpathSync.native(root)); } catch { /* not there any more */ }
    for (const v of [...variants]) {
      if (v.includes('\\')) variants.add(v.replace(/\\/g, '\\\\'));
      variants.add(v.replace(/\\/g, '/'));
    }
    for (const v of [...variants].sort((a, b) => b.length - a.length)) {
      const re = new RegExp(`${escapeRegExp(v)}([\\\\/][^\\s"'\`<>|*?,;)\\]]*)?`, 'g');
      out = out.replace(re, (_, rest) => token + (rest ? rest.replace(/\\\\/g, '/').replace(/\\/g, '/') : ''));
    }
  }
  return out;
}

// An uncaught error prints a source excerpt, `    at …` frames and a `Node.js vNN` line, all of which depend on the Node
// release (and its line endings on the platform), not on the script. Only the error's own message line is pinned.
function normalizeCrash(text) {
  if (!/\n\s+at\s/.test(text) && !/^<anonymous_script>:\d/m.test(text)) return text;
  const messages = text.split(/\r?\n/).filter((line) => /^[A-Za-z]*Error\b/.test(line));
  return `[uncaught] ${messages.join(' | ')}\n`;
}

// `extra` is a case's own list of [pattern, replacement] pairs (runCases), applied after the paths; the facade variants pass none.
function applyExtra(text, extra = []) {
  return extra.reduce((acc, [pattern, replacement]) => acc.replace(pattern, replacement), text);
}

// A Node file-system error names its path as Windows resolved it and as POSIX was given it: reading `nowhere.json` in a run's folder fails
//   on Windows  ENOENT: no such file or directory, open 'C:\…\runs\3\nowhere.json'
//   elsewhere   ENOENT: no such file or directory, open 'nowhere.json'
// (libuv's message, https://nodejs.org/api/errors.html#class-systemerror), and the goldens hold the first, as `<RUN>/nowhere.json`. So a
// path in such a message that is not absolute is resolved against the folder the child ran in, then normalized as every other path is.
// An absolute one (or one already normalized, `<RUN>/…`) is left alone, so nothing changes where the path was already whole.
function fsErrorPaths(cwd, roots) {
  const whole = (p) => (/^(?:[A-Za-z]:[\\/]|[\\/]|<)/.test(p) ? p : normalizePaths(path.resolve(cwd, p), roots));
  return [/(\b[A-Z][A-Z0-9]+: [^,\n'"]*, [a-z]+ )'([^'\n]+)'(?: -> '([^'\n]+)')?/g,
    (_, head, from, to) => `${head}'${whole(from)}'${to === undefined ? '' : ` -> '${whole(to)}'`}`];
}

function record(buf, roots, extra = []) {
  const raw = buf.toString('utf8');
  // A lossy decode would let two different byte strings record as one text; refuse that rather than pin something else.
  if (!Buffer.from(raw, 'utf8').equals(buf)) return { sha256: sha256(buf), bytes: buf.length, binary: true };
  const text = normalizeCrash(applyExtra(normalizePaths(raw, roots), extra));
  if (Buffer.byteLength(text, 'utf8') <= INLINE_LIMIT) return text;
  return { sha256: sha256(Buffer.from(text, 'utf8')), bytes: Buffer.byteLength(text, 'utf8'), head: text.split('\n')[0].slice(0, 200) };
}

function listFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

// A run that has not ended after this long is stopped: it is hung, not slow (the slowest case takes seconds alone, a few times that
// beside the whole suite).
const RUN_LIMIT_MS = 120000;
// How long to wait for 'close' once a hung run was stopped. 'close' waits for the child's output pipes to close as well as for the
// child to exit, and on Linux and macOS a process the child started that inherited them keeps them open after the child itself is
// gone, so without a bound the run (and the test waiting for it) would never end. `spawnChild` lets a test stand in such a child.
const CLOSE_LIMIT_MS = 15000;

// Spawns `node <args>` and settles ONCE: with what `onClose(code, signal, stdout, stderr)` answers when the child has closed, or with
// the first failure — the child could not be started (also before it had pipes), `onClose` threw while recording what the run left (a
// file that vanished or is locked under load), stopping a hung child threw or failed, or the child never closed after it was stopped. An exception thrown inside the 'close' listener itself would be
// an uncaught exception instead of a rejection: the promise would never settle and the test waiting on it would hang until its own
// timeout, so the recording runs inside a try and its failure is the promise's.
function runChild(args, options, onClose, { label, runLimitMs = RUN_LIMIT_MS, closeLimitMs = CLOSE_LIMIT_MS, spawnChild = spawn, endedItself = () => true } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let runTimer = null;
    let closeTimer = null;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(runTimer);
      clearTimeout(closeTimer);
      fn(value);
    };
    const fail = (message, cause) => settle(reject, new Error(`${label}: ${message}${cause ? `: ${cause.message}` : ''}`, cause ? { cause } : undefined));
    let child;
    try {
      child = spawnChild(process.execPath, args, options);
    } catch (e) {
      fail('the run could not be started', e);
      return;
    }
    const stdout = [];
    const stderr = [];
    // The error listener comes first, before any pipe is touched: Node can report a failed start (EMFILE, ENFILE) on a child it made
    // no pipes for, and an 'error' with no listener is an uncaught exception.
    child.on('error', (e) => fail('the run failed', e));
    if (child.stdout) child.stdout.on('data', (d) => stdout.push(d));
    if (child.stderr) child.stderr.on('data', (d) => stderr.push(d));
    runTimer = setTimeout(() => {
      // kill() can throw, or emit 'error' (and so settle the run) before it returns; either way nothing is left to wait for.
      try {
        child.kill();
      } catch (e) {
        fail('stopping the run failed', e);
        return;
      }
      if (settled) return;
      closeTimer = setTimeout(() => {
        if (child.stdout) child.stdout.destroy();
        if (child.stderr) child.stderr.destroy();
        fail(`the run was stopped after ${runLimitMs} ms and had not closed ${closeLimitMs} ms later (a process it started may still hold its output)`);
      }, closeLimitMs);
    }, runLimitMs);
    child.on('close', (code, signal) => {
      if (settled) return;
      // Not the script's doing, so not a record of it: comparing it would say that the script's output changed (detached-children.js).
      if (code === 1 && !signal && !endedItself()) {
        fail(`the process did not come to its own end: another process ended it (exit code 1, no signal, and its own 'exit' never ran; it had printed ${stdout.concat(stderr).reduce((n, d) => n + d.length, 0)} bytes), so this run says nothing of the script`);
        return;
      }
      let value;
      try {
        value = onClose(code, signal, Buffer.concat(stdout), Buffer.concat(stderr));
      } catch (e) {
        fail('recording what the run left failed', e);
        return;
      }
      settle(resolve, value);
    });
  });
}

// Spawns one CLI run. `runDir` is the run's own folder: its `tmp/` is the child's temp directory, so anything the run leaves in
// the temp directory is seen, and its `out/` takes the files a CLI is asked to write.
function runOnce({ script, argv, preload, env = {} }, runDir, roots, configDir) {
  fs.mkdirSync(path.join(runDir, 'tmp'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'out'), { recursive: true });
  const emptyPath = path.join(runDir, 'no-tools');
  fs.mkdirSync(emptyPath, { recursive: true });
  const base = { ...process.env };
  // The developer's own switches must not reach the child: a rollout flag or an interaction mode set in the shell would change
  // what these CLIs print, and the goldens would then describe that shell rather than the code.
  for (const key of Object.keys(base)) {
    if (/^GENPAGE_ENABLE_/i.test(key) || /^POWER_PLATFORM_SKILLS_/i.test(key) || /^FAKE_/i.test(key)) delete base[key];
  }
  const tmp = path.join(runDir, 'tmp');
  const childEnv = envWithOnlyOnPath(base, emptyPath, {
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_CONFIG_DIR: configDir,
    TMP: tmp, TEMP: tmp, TMPDIR: tmp,
    ...env,
  });
  const pids = path.join(configDir, `detached-${path.basename(runDir)}.pids`);
  const tracked = track(childEnv, pids);
  const args = [...tracked.args, ...(preload ? ['--require', preload] : []), path.join(SCRIPTS, script), ...argv];
  return afterDetached(pids, runChild(args, { cwd: runDir, env: tracked.env, stdio: ['ignore', 'pipe', 'pipe'] }, (code, signal, stdout, stderr) => {
    const files = {};
    for (const rel of listFiles(runDir)) {
      // Every run's own scaffolding; only what the CLI added counts.
      if (rel === 'no-tools' || rel.startsWith('no-tools/')) continue;
      files[rel] = sha256(fs.readFileSync(path.join(runDir, rel)));
    }
    return {
      argv: argv.map((a) => normalizePaths(a, roots)),
      exit: signal ? `signal ${signal}` : code,
      stdout: record(stdout, roots, [fsErrorPaths(runDir, roots)]),
      stderr: record(stderr, roots, [fsErrorPaths(runDir, roots)]),
      files,
    };
  }, { label: `${script} ${argv.join(' ')}`, endedItself: () => endedItself(pids) }));
}

// The config folder every child of one recording shares: inside the caller's work folder, so it is removed with it, and beside the
// runs' own folders, so nothing in it is recorded. A script that reports its run (smoke-eval, build-model-app, genpage-upload) starts
// a detached telemetry sender, which the opt-out keeps from sending but not from logging the event under its config folder. Without
// this the log went to the real home's ~/.power-platform-skills on every recorded run (POWER_PLATFORM_SKILLS_* is stripped from the
// inherited environment), and the sender's sweep of that ever-growing folder kept it alive, holding the run's folder as its working
// folder, past the test's removal of it (EPERM on Windows). Each run also waits for that sender (afterDetached), which would otherwise
// make this folder again after the caller removed it. A case's own env may still name another folder.
function recordingConfigDir(workDir) {
  const dir = path.join(workDir, 'config');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// A run's record (or its failure) once every process it left detached has ended too (helpers/detached-children.js): the caller then
// removes a work folder nothing of the run still holds, or writes in.
async function afterDetached(pids, run) {
  try {
    return await run;
  } finally {
    await waitForDetached(pids);
  }
}

async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  // Don't start queued cases after a failure, but join the active ones before rejecting: the caller can then remove their folders.
  let failure = null;
  const worker = async () => {
    while (!failure && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw failure.error;
  return results;
}

// Runs every variant over the corpus (and its usage cases) and answers { [variant]: { [caseId]: record } }, keys sorted.
// `workDir` is a folder the caller owns and removes; `only` limits the variants (all by default).
// Two at a time, for the reason given at runCases: these runs share the machine with tests that wait on real time.
async function characterize(workDir, { only = Object.keys(VARIANTS), concurrency = 2 } = {}) {
  const corpusDir = path.join(workDir, 'corpus');
  const specs = buildCorpus(corpusDir);
  const jobs = [];
  for (const variant of only) {
    const def = VARIANTS[variant];
    for (const spec of specs) jobs.push({ variant, id: spec.id, def, argvOf: (run) => def.argv(spec.file, run) });
    (USAGE_CASES[variant] || []).forEach((argv, i) => jobs.push({ variant, id: `usage/${i}:${argv.join(' ')}`, def, argvOf: () => argv }));
  }
  const before = snapshotCorpus(specs);
  const configDir = recordingConfigDir(workDir);
  const results = await pool(jobs, concurrency, async (job, i) => {
    const runDir = path.join(workDir, 'runs', String(i));
    const roots = [[runDir, '<RUN>'], [corpusDir, '<CORPUS>'], [REPO, '<REPO>']];
    return runOnce({ ...job.def, argv: job.argvOf(runDir) }, runDir, roots, configDir);
  });
  const after = snapshotCorpus(specs);
  const out = {};
  for (const variant of only) out[variant] = {};
  jobs.forEach((job, i) => { out[job.variant][job.id] = results[i]; });
  for (const variant of only) {
    out[variant] = Object.fromEntries(Object.entries(out[variant]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }
  return { results: out, corpusUnchanged: before === after, corpusSize: specs.length };
}

// A digest of every file in every folder that holds a corpus spec: no CLI characterized here may write next to the spec it reads.
function snapshotCorpus(specs) {
  const dirs = [...new Set(specs.map((s) => path.dirname(s.file)))].sort();
  const h = crypto.createHash('sha256');
  for (const dir of dirs) {
    for (const rel of listFiles(dir)) {
      h.update(`${dir}/${rel}\0`);
      h.update(fs.readFileSync(path.join(dir, rel)));
    }
  }
  return h.digest('hex');
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Per-script characterization (runCases / assertCliGoldens): the same recording for every other entry script, case by case.
//
// A case is { id, script, argv, preload?, env?, setup?, tools?, normalize? }:
//   argv       string[] or (ctx) => string[]
//   env        object or (ctx) => object, laid over the scrubbed environment
//   setup      (ctx) => void, writes the run's inputs into ctx.run before the child starts (they are recorded with what the run wrote)
//   tools      { az?: responses, pac?: responses } — a fake az / pac (helpers/fake-pac.js) alone on PATH; without it PATH is an empty
//              folder, a machine with neither CLI
//   normalize  [pattern, replacement][] for a token the script prints that changes from run to run (a clock, a random id): each case
//              says which, next to the case, and only that token is replaced — never the line
// ctx is { run, tmp, out, repo, plugin, scripts, samples, genpageFixtures, appFixtures, envUrl }.
//
// What is recorded per case: the argv (paths normalized), the exit status, stdout and stderr as separate texts (so a line that moves
// from one stream to the other changes both), and every file the run wrote, rewrote or removed under its folder — with the SHA-256
// of its normalized text, or 'removed'. An input the run left untouched is not listed (the case's setup says what it was). Files
// are hashed after the same normalization as the streams: a written plan that names the run's folder would otherwise differ per
// machine. A file that is not UTF-8 is hashed as bytes. The committed inputs a case copies in reach the script with LF endings
// (helpers/cli-case-kit.js `committed`), so nothing here depends on how Git checked them out.
const GENPAGE_FIXTURES = path.join(REPO, 'evals', 'model-apps', 'genpage', 'fixtures');
const APP_FIXTURES = path.join(REPO, 'evals', 'model-apps', 'app-builder', 'fixtures');

// What a developer's shell or the agent host sets that one of these scripts reads (check-version.js reads COPILOT_CLI to name the
// host it prints instructions for); dropped so a golden describes the code, not the shell it was recorded in.
const HOST_VARIABLES = /^(GENPAGE_ENABLE_|POWER_PLATFORM_SKILLS_|FAKE_|COPILOT_|CLAUDE|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/i;

// A folder made with fs.mkdtemp under the run's own temp folder ends in six random characters; the folder is the run's, so only
// those six are replaced. Every case gets this one: it can match nothing but such a name.
const MKDTEMP_SUFFIX = [/(<RUN>\/tmp\/[A-Za-z0-9._-]*?)[A-Za-z0-9]{6}(?=[/"'\s`)\],;]|$)/gm, '$1XXXXXX'];

// JSON.parse's own wording changes between the Node releases CI runs (20 and 22 word the same failure differently, and later ones
// add "(line 1 column 3)"), so the parser's message is replaced wherever a script repeats it; what the script says around it stays.
const JSON_PARSE_ERROR = [
  /Unexpected token [\s\S]{1,8}?, [\s\S]*?is not valid JSON|(?:Unexpected|Expected|Bad)[^\n"\\]{0,80}? (?:in|after) JSON at position \d+(?: \(line \d+ column \d+\))?|Unexpected end of JSON input/g,
  '<JSON.parse error>',
];

function caseRoots(runDir) {
  return [[runDir, '<RUN>'], [REPO, '<REPO>']];
}

function hashFile(file, roots, extra) {
  const buf = fs.readFileSync(file);
  const raw = buf.toString('utf8');
  if (!Buffer.from(raw, 'utf8').equals(buf)) return sha256(buf);
  return sha256(Buffer.from(applyExtra(normalizePaths(raw, roots), extra), 'utf8'));
}

// `configDir` is the child's own config folder (recordingConfigDir). `limits` ({ runLimitMs, closeLimitMs }) is for tests of runChild's
// bounds only; the recordings use the defaults.
function runCase(def, runDir, configDir, limits = {}) {
  const { installFakePac } = require('./fake-pac.js');
  const ctx = {
    run: runDir,
    tmp: path.join(runDir, 'tmp'),
    out: path.join(runDir, 'out'),
    repo: REPO,
    plugin: PLUGIN,
    scripts: SCRIPTS,
    samples: path.join(PLUGIN, 'samples'),
    genpageFixtures: GENPAGE_FIXTURES,
    appFixtures: APP_FIXTURES,
    envUrl: ENV_URL,
  };
  fs.mkdirSync(ctx.tmp, { recursive: true });
  fs.mkdirSync(ctx.out, { recursive: true });
  const toolDir = path.join(runDir, 'bin');
  fs.mkdirSync(toolDir, { recursive: true });
  const toolEnv = {};
  // fake-pac-program.js reads one configuration (FAKE_PAC_CONFIG) whatever name it was started as, so a run with both a fake az and a
  // fake pac gives both every response: their leading arguments (`account …`, `org …`) never overlap.
  const responses = Object.values(def.tools || {}).flat();
  for (const name of Object.keys(def.tools || {})) toolEnv.FAKE_PAC_CONFIG = installFakePac(toolDir, { name, responses }).configPath;
  if (def.setup) def.setup(ctx);
  // What the case laid down, so the record keeps only what the run changed: a file it wrote or rewrote, and one it removed.
  const inputs = new Map(listFiles(runDir).filter((rel) => !rel.startsWith('bin/')).map((rel) => [rel, sha256(fs.readFileSync(path.join(runDir, rel)))]));
  const base = { ...process.env };
  for (const key of Object.keys(base)) if (HOST_VARIABLES.test(key)) delete base[key];
  const caseEnv = typeof def.env === 'function' ? def.env(ctx) : (def.env || {});
  // Each case its own config folder inside the recording's: a placed page create keeps a record there of a
  // create that did not finish, which the next run of the same command reads. Shared, one case's record would steer another case's run.
  const caseConfigDir = path.join(configDir, `case-${path.basename(runDir)}`);
  fs.mkdirSync(caseConfigDir, { recursive: true });
  const childEnv = envWithOnlyOnPath(base, toolDir, {
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_CONFIG_DIR: caseConfigDir,
    TMP: ctx.tmp, TEMP: ctx.tmp, TMPDIR: ctx.tmp,
    ...toolEnv,
    ...caseEnv,
  });
  const argv = typeof def.argv === 'function' ? def.argv(ctx) : (def.argv || []);
  const roots = caseRoots(runDir);
  const cwd = def.cwd ? def.cwd(ctx) : runDir;
  const extra = [fsErrorPaths(cwd, roots), MKDTEMP_SUFFIX, JSON_PARSE_ERROR, ...(def.normalize || [])];
  const pids = path.join(configDir, `detached-${path.basename(runDir)}.pids`);
  const tracked = track(childEnv, pids);
  const args = [...tracked.args, ...(def.preload ? ['--require', def.preload] : []), path.join(SCRIPTS, def.script), ...argv];
  return afterDetached(pids, runChild(args, { cwd, env: tracked.env, stdio: ['ignore', 'pipe', 'pipe'] }, (code, signal, stdout, stderr) => {
    const files = {};
    const left = new Set(listFiles(runDir));
    for (const rel of left) {
      // The run's scaffolding (the PATH folder and any fake CLI in it), and an input the run left exactly as the case wrote it.
      if (rel.startsWith('bin/')) continue;
      const file = path.join(runDir, rel);
      if (inputs.has(rel) && inputs.get(rel) === sha256(fs.readFileSync(file))) continue;
      files[applyExtra(`<RUN>/${rel}`, extra).slice('<RUN>/'.length)] = hashFile(file, roots, extra);
    }
    for (const rel of inputs.keys()) if (!left.has(rel)) files[applyExtra(`<RUN>/${rel}`, extra).slice('<RUN>/'.length)] = 'removed';
    return {
      argv: argv.map((a) => applyExtra(normalizePaths(a, roots), extra)),
      exit: signal ? `signal ${signal}` : code,
      stdout: record(stdout, roots, extra),
      stderr: record(stderr, roots, extra),
      files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    };
  }, { label: `${def.script} case ${def.id}`, endedItself: () => endedItself(pids), ...limits }));
}

/**
 * Runs every case, each in its own folder under `workDir` (a folder the caller owns and removes), and answers
 * { [script]: { [caseId]: record } } with both levels' keys sorted. Case ids must be unique per script.
 *
 * Why one at a time: the whole suite runs many test files at once, and each case here is a child process. The suite also
 * holds tests that wait on real time (a folder-permission probe with a ten-second limit, a detached sender, a console
 * signal). With six cases at once per file, the five recording files added about thirty processes to the suite's peak, and
 * the first full runs with them saw such tests fail that pass on their own. The recordings are not time-critical; those
 * tests are. Each recording file still runs beside the rest of the suite, so the whole run is no longer.
 */
async function runCases(workDir, cases, { concurrency = 1, limits } = {}) {
  const seen = new Set();
  for (const c of cases) {
    const key = `${c.script}\0${c.id}`;
    if (seen.has(key)) throw new Error(`duplicate case id for ${c.script}: ${c.id}`);
    seen.add(key);
  }
  const configDir = recordingConfigDir(workDir);
  const results = await pool(cases, concurrency, (c, i) => runCase(c, path.join(workDir, String(i)), configDir, limits));
  const out = {};
  cases.forEach((c, i) => { (out[c.script] = out[c.script] || {})[c.id] = results[i]; });
  const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return sorted(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, sorted(v)])));
}

const goldenName = (script) => `cli-${script.replace(/\.js$/, '')}.json`;

// Windows reports a process the system ended with an NTSTATUS failure code as its exit code: 0xC0000000 and above, e.g. 0xC0000142
// (3221225794) for a child of a detached console that could not initialise. No script here exits with such a code itself.
const NTSTATUS_FAILURE = 0xC0000000;

/**
 * The runs among `records` ({ [caseId]: record }) that the system ended (a signal, or an NTSTATUS failure), as `"<id>" (exit <exit>)`.
 * Such a record holds how the machine failed, not what the script does, so a golden must never be regenerated from it: a run from a
 * detached console once wrote crash codes over the real records of every golden it regenerated.
 */
function systemEndedRuns(records) {
  return Object.entries(records)
    .filter(([, r]) => (typeof r.exit === 'string' && r.exit.startsWith('signal ')) || (typeof r.exit === 'number' && r.exit >= NTSTATUS_FAILURE))
    .map(([id, r]) => `"${id}" (exit ${r.exit})`);
}

/** Throws, naming the runs, when any run in `records` was ended by the system; called before a golden is (re)written. */
function refuseSystemEnded(script, file, records) {
  const ended = systemEndedRuns(records);
  if (ended.length) {
    throw new Error(`${script}: not writing golden/${file}: the system ended run ${ended.join(', ')} — re-run from a normal console; the golden is unchanged`);
  }
}

/**
 * Compares one script's records with golden/cli-<script>.json (UPDATE_GOLDENS=1 writes it instead, unless a run was ended by the
 * system). A mismatch names the script, each run that differs and the field (exit, stdout, stderr, files), with both values, so a
 * refactor that moves one line is pointed at. `options` is the guard's test seam: `update` (default UPDATE_GOLDENS) and `write`.
 */
function assertCliGoldens(script, records, options = {}) {
  const { assertGolden, GOLDEN_DIR, UPDATE } = require('./golden.js');
  const { update = UPDATE, write = assertGolden, platform = process.platform } = options;
  const text = JSON.stringify(records, null, 2) + '\n';
  const name = goldenName(script);
  if (update) {
    refuseSystemEnded(script, name, records);
    return write(name, text);
  }
  const file = path.join(GOLDEN_DIR, name);
  if (!fs.existsSync(file)) throw new Error(`${script}: no golden ${name} — record it with UPDATE_GOLDENS=1`);
  const expected = JSON.parse(fs.readFileSync(file, 'utf8'));
  const problems = [];
  const show = (v) => { const s = JSON.stringify(v); return s.length > 600 ? `${s.slice(0, 600)}…` : s; };
  for (const id of new Set([...Object.keys(expected), ...Object.keys(records)])) {
    if (!(id in records)) { problems.push(`${script} run "${id}": recorded in ${name} but no longer run`); continue; }
    if (!(id in expected)) { problems.push(`${script} run "${id}": new, not in ${name}`); continue; }
    for (const field of ['argv', 'exit', 'stdout', 'stderr', 'files']) {
      let actual = records[id][field];
      // A Windows helper may take five seconds on a busy runner; it prints this exact notice once, without changing the command's answer.
      if (field === 'stderr' && platform === 'win32' && typeof actual === 'string') {
        actual = actual.replace(/(^|\n)Still working: waiting for Windows PowerShell to check that a private folder is yours alone\. This can take a minute or two on a new or busy machine\.\n/, '$1');
      }
      if (JSON.stringify(expected[id][field]) !== JSON.stringify(actual)) {
        problems.push(`${script} run "${id}": ${field} differs\n    expected ${show(expected[id][field])}\n    actual   ${show(actual)}`);
      }
    }
  }
  if (problems.length) {
    throw new Error(`${script} no longer prints what golden/${name} recorded (${problems.length} difference(s)) — re-run with UPDATE_GOLDENS=1 only for an intended change:\n  ${problems.join('\n  ')}`);
  }
}

module.exports = {
  characterize, VARIANTS, USAGE_CASES, committedSpecs, mutations, normalizePaths, ENV_URL,
  runCases, assertCliGoldens, refuseSystemEnded, GENPAGE_FIXTURES, APP_FIXTURES, PLUGIN, REPO, runChild,
};
