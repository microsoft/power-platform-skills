'use strict';
// The lifecycle of lifecycle-trail-golden-real-bundle.test.js (build, rebuild, edit, download, verify, teardown of the kitchen-sink spec
// over the fake environment), each phase run as a schedule replay (schedule-replay.js). Shared by the replay tests and the command that
// records their expectations (scripts/tests/record-schedule-replays.js).
//
// The fake environment is made, and another maker's work seeded into it, under the determinism controls too, so the rows the fake
// creates get the same ids on every run.
require('./replay-determinism.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createReplay, seededChooser } = require('./schedule-replay.js');
const { renderTrace, foldRetriedRenames } = require('./replay-trace.js');
const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { createLifecycleHarness, seedForeignWork } = require('./lifecycle-harness.js');
const { lifecycleSteps, trailOf } = require('./lifecycle-trail-format.js');
const { recordingsDir } = require('./recordings-dir.js');

// The SDK workspaces each command makes and throws away (lifecycle-harness.js `throwaway`): `<prefix>-` and the six characters mkdtemp
// adds. What the SDK keeps there is its own cache, gone when the command ends, and not a record of the run, so the trace leaves it out.
const SCRATCH = /^(sdk|preview|verify|teardown)-[A-Za-z0-9]{6}(\/|$)/;
const scratch = (rel) => SCRATCH.test(rel);

/**
 * The harness observer (lifecycle-harness.js `observer`) that routes what the commands do to the replay running now, and passes it
 * through untouched while none is: `observer` for createLifecycleHarness, and `within(replay, fn)`, which runs `fn` as that replay
 * (replay.run) and answers its result. `extra` adds observer members of the caller's own.
 */
function replayRouting(extra = {}) {
  let current = null;
  const observer = {
    transport: (request) => {
      const held = new Map();
      return (req) => {
        if (!current) return request(req);
        if (!held.has(current)) held.set(current, current.transport(request));
        return held.get(current)(req);
      };
    },
    aboveGate: (gated) => (req) => (current ? current.aboveGate(gated)(req) : gated(req)),
    line: (kind, text) => { if (current) current.line(kind, text); },
    attempt: (ms) => { if (current) current.nextAttempt(ms); },
    ...extra,
  };
  async function within(replay, fn) {
    current = replay;
    try {
      return await replay.run(fn);
    } finally {
      current = null;
    }
  }
  return { observer, within };
}

/**
 * Make the fake environment and the harness, under replay. Answers { org, harness, root, phase(step, options), dispose() }.
 * `createMakerSdk`: the harness's SDK factory (lifecycle-harness.js), for a witness that stands in for one SDK call.
 * `phase(step, { schedule, choose, answerFor, seed })` replays one lifecycle step and answers the replay's result with `text` (the
 * canonical trace, a rename the product waited out on Windows counted as the one rename it is: replay-trace.js foldRetriedRenames;
 * `events` keeps every attempt), `trail` (the request trail, as the golden test writes it) and `step` (the phase).
 */
const realOf = (p) => {
  try { return fs.realpathSync.native(p); } catch (error) {
    if (error.code !== 'ENOENT' || path.dirname(p) === p) throw error;
    return path.join(realOf(path.dirname(p)), path.basename(p));
  }
};
async function openLifecycle({ seed = 1, observer = {}, root: given, createMakerSdk } = {}) {
  // A test passes a folder from helpers/temp-dirs.js (removed when its file ends); the recording command makes its own.
  // By its real path: the command line's download names the folders it stages by the output folder's real path, so a temporary
  // folder reached through a link or a short name (a Windows runner's TEMP is C:\Users\RUNNER~1\…, macOS's /var is /private/var)
  // would leave them outside the <root> the trace masks. A given folder may not exist yet (the harness makes it): its parent's is taken.
  const root = realOf(given || fs.mkdtempSync(path.join(os.tmpdir(), 'schedule-replay-')));
  // Every lifecycle replay mints the same solution and table IDs. A completed run must not
  // supply the first-build account of the next replay set or the theme fixtures.
  const config = path.join(root, 'config');
  const withConfig = async (fn) => {
    const prior = process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR;
    process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = config;
    try { return await fn(); }
    finally {
      if (prior === undefined) delete process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR;
      else process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = prior;
    }
  };
  const routing = replayRouting(observer);
  let org;
  let harness;
  const setup = createReplay({ root, scratch, seed, label: 'setup', eager: true });
  try {
    await setup.run(async () => {
      org = createLifecycleOrg();
      harness = createLifecycleHarness(org, root, { observer: routing.observer, ...(createMakerSdk ? { createMakerSdk } : {}) });
      await seedForeignWork(org);
    });
  } catch (e) {
    if (!given) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    throw e;
  }
  const steps = lifecycleSteps(harness);
  async function phase(name, { schedule, choose, answerFor, seed: phaseSeed = seed, run, eager = !choose } = {}) {
    const step = steps.find((s) => s.phase === name);
    if (!step) throw new Error(`no lifecycle phase ${name}`);
    if (step.before) step.before();
    const replay = createReplay({ root, scratch, schedule, choose, answerFor, seed: phaseSeed, label: name, eager });
    const mark = org.mark();
    const result = await withConfig(() => routing.within(replay, run || step.run));
    const range = { mark, end: org.mark() };
    return { ...result, phase: name, range, unexpected: org.unexpected.slice(), text: renderTrace({ ...result, events: foldRetriedRenames(result.events) }, { root, title: name }), trail: () => trailOf(org, range) };
  }
  const dispose = () => { if (!given) fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); };
  return { org, harness, root, steps, phase, dispose };
}

// ---- the stored schedules and their recordings ---------------------------------------------------------------------------------------
// Two SETS, each one run of the whole lifecycle (a phase starts from what the phase before it left, so a set is replayed in order):
//   in-order  every phase EAGER, in request order — each request answered as soon as it is asked, as the lifecycle trail test runs it.
//             Its requests must match that test's recorded trail (golden/lifecycle-trail.<phase>.txt) the way that test compares
//             them: per span between publishes, counted, with body shapes (lifecycle-trail-format.js), not as an ordered sequence.
//             A DIAGNOSTIC, not evidence that a change is order-neutral: the order an eager replay asks in follows real promise turns,
//             so a change that only adds a turn can change the history it delivers, and re-recording it shows nothing.
//   seed1     every phase HELD, its completions released in an order a seeded chooser picked, once, among those outstanding at the
//             same time; stored as a schedule and replayed from it. A phase that never has two completions outstanding at once (each
//             request waits for the one before) has one schedule only, the in-order one: nothing of it is stored for seed1, and the
//             replay of seed1 holds that phase under the in-order schedule instead — which fails, naming the completion, the day the
//             phase starts asking for two things at once, and then the recording command stores a seeded schedule for it.
//             Its evidence is sampled: one seeded order per phase, replayed unchanged on the code under test. It is not a proof of
//             the scheduling contract (other orders are not tried).
// For each recorded phase of a set: <phase>.<set>.schedule.txt (the schedule, one completion per line) and
// <phase>.<set>.trace.txt (the merged trace it must produce, replay-trace.js).
const RECORDING_DIR = recordingsDir('schedule-replay');
const PHASES = ['build', 'rebuild', 'edit', 'download', 'verify', 'teardown'];
const SETS = {
  'in-order': { seed: null, kind: 'eager-diagnostic', recorded: PHASES },
  seed1: { seed: 1, kind: 'held', recorded: PHASES },
};
const recordingFile = (phase, set, kind) => path.join(RECORDING_DIR, `${phase}.${set}.${kind}.txt`);
const readRecording = (phase, set, kind) => { const f = recordingFile(phase, set, kind); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n') : null; };
// Which stored recording a set's phase replays: its own, or — for a seeded set's sequential phase — the in-order one, held.
function storedFor(phase, set) {
  const own = readRecording(phase, set, 'schedule');
  if (own !== null || set === 'in-order') return { set, schedule: own, trace: readRecording(phase, set, 'trace') };
  return { set: 'in-order', sequential: true, schedule: readRecording(phase, 'in-order', 'schedule'), trace: readRecording(phase, 'in-order', 'trace') };
}

// ---- the theme downloads -------------------------------------------------------------------------------------------------------------
// The lifecycle's own download never captures the app's theme (it gives no --include-capabilities), so these download the kitchen-sink
// app again after a theme is put in place for it, each in a phase of its own and into a folder of its own:
//   theme-off           the themed app downloaded WITHOUT --include-capabilities: no theme read, no app.theme
//   theme               --include-capabilities: the app's own published theme (palette and header colours) is captured
//   theme-logo          the theme names a header logo, an image web resource of the app's publisher: the logo follow-up read, and the
//                       logo exported as an external image
//   theme-paged         the setting definitions the capture reads come in two pages (a link to the second); the logo theme is still
//                       the app's (each phase leaves the environment as it found it, and the next starts from there)
//   theme-failed-page   that second page fails: the capture is incomplete and the strict download refuses, writing nothing
// The theme is put in place as another maker's tools leave it (seedRow: rows as the platform holds them, published, no request), after
// the kitchen sink is built — the build is set-up here, not a recorded phase. Each phase is recorded, in both sets, like a lifecycle
// phase (<phase>.<set>.{schedule,trace}.txt); the in-order set also keeps the phase's request trail (<phase>.trail.txt, as
// lifecycle-trail-format.js writes a phase's) and what the download captured (<phase>.capture.txt, captureText).
const THEME_PHASES = ['theme-off', 'theme', 'theme-logo', 'theme-paged', 'theme-failed-page'];
const { seedAppTheme, pointThemeAtLogo, THEME_DEFINITIONS_READ } = require('./app-theme-seed.js');

const THEME_FAMILY = {
  phases: THEME_PHASES,
  async prepare(lc) {
    await lc.phase('build', { eager: true });
    seedAppTheme(lc.org);
    const out = (name) => path.join(lc.harness.appDir, '..', `download-${name}`);
    const download = (name, options) => () => lc.harness.download('contoso_kitchensink', out(name), options);
    lc.steps.push(
      { phase: 'theme-off', run: download('theme-off') },
      { phase: 'theme', run: download('theme', { includeCapabilities: true }) },
      { phase: 'theme-logo', before: () => pointThemeAtLogo(lc.org), run: download('theme-logo', { includeCapabilities: true }) },
      { phase: 'theme-paged', before: () => lc.org.pageReads({ match: THEME_DEFINITIONS_READ, size: 1 }), run: download('theme-paged', { includeCapabilities: true }) },
      { phase: 'theme-failed-page', before: () => lc.org.pageReads({ match: THEME_DEFINITIONS_READ, size: 1, fail: { page: 2, status: 400 } }), run: download('theme-failed-page', { includeCapabilities: true }) },
    );
  },
};
const FAMILIES = { lifecycle: { phases: PHASES, prepare: null }, theme: THEME_FAMILY };

// What a theme download captured, as text a reviewer reads: the result it printed (ok, its code), the theme the spec states, the floor
// it asks for, the web resources it exports for the theme, the WARNING/ERROR lines about the theme, and the spec's bytes by digest.
// The digest is of the file as written; the merged trace hashes it as well, this names it in plain sight.
function captureText(result) {
  const value = result.value || {};
  const emitted = value.emitted || {};
  const spec = value.spec;
  const payload = emitted.payload || {};
  const lines = String(value.stderr || '').split('\n').filter((line) => /theme|logo/i.test(line));
  const text = value.text === null || value.text === undefined ? null : String(value.text);
  const out = {
    ok: emitted.ok === undefined ? null : emitted.ok,
    code: payload.code === undefined ? null : payload.code,
    theme: spec && spec.app && 'theme' in spec.app ? spec.app.theme : '(absent)',
    minimumPluginVersion: spec ? spec.minimumPluginVersion : null,
    themeWebResources: spec ? (spec.webResources || []).filter((wr) => /\/images\/|\/apptheme\//.test(wr.name)) : null,
    themeLines: lines,
    specSha256: text === null ? null : require('node:crypto').createHash('sha256').update(text, 'utf8').digest('hex'),
  };
  return `${JSON.stringify(out, null, 2)}\n`;
}
const sidecarFile = (phase, kind) => path.join(RECORDING_DIR, `${phase}.${kind}.txt`);
const readSidecar = (phase, kind) => { const f = sidecarFile(phase, kind); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n') : null; };

/**
 * Run one set's lifecycle. `schedules` maps a recorded phase to its stored schedule (replay), or is null (record: the in-order set
 * answers in request order, the seeded set's chooser picks). `onPhase(phase, result, recorded)` sees each phase's result.
 * `family` is which lifecycle (FAMILIES): the kitchen sink's own, or the theme downloads. `observer` is openLifecycle's.
 */
async function runSet(set, { schedules = null, root, onPhase, family = 'lifecycle', observer } = {}) {
  const spec = SETS[set];
  const { phases, prepare } = FAMILIES[family];
  const lc = await openLifecycle({ root, ...(observer ? { observer } : {}) });
  try {
    if (prepare) await prepare(lc);
    for (const phase of phases) {
      // A chooser of its own per phase, so a phase that asks one request more or fewer does not reshuffle every phase after it.
      const chooser = spec.seed ? seededChooser(spec.seed + phases.indexOf(phase) * 0x9E3779B9) : null;
      const recorded = spec.recorded.includes(phase) || family !== 'lifecycle';
      const held = recorded && spec.seed !== null;
      const options = held
        ? (schedules ? { schedule: schedules[phase], eager: false } : { choose: chooser, eager: false })
        : (recorded && schedules ? { schedule: schedules[phase], eager: true } : { eager: true });
      const result = await lc.phase(phase, options);
      if (onPhase) await onPhase(phase, result, recorded);
    }
  } finally {
    lc.dispose();
  }
}

module.exports = { openLifecycle, replayRouting, scratch, runSet, SETS, PHASES, THEME_PHASES, seedAppTheme, pointThemeAtLogo, THEME_DEFINITIONS_READ, RECORDING_DIR, recordingFile, readRecording, storedFor, captureText, sidecarFile, readSidecar };
