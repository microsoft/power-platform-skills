#!/usr/bin/env node
'use strict';
// Records the committed route-oracle scenarios on the engine build route (helpers/engine-route-preload.js) and holds each to the
// recording today's route made (evals/model-apps/engine/recordings/route-oracle): the scenario's own inputs, answered by its own
// scenario module, through the recorder's child, exactly as record-route-oracle.js records them, only with the parity preload.
// The engine route is the product's own selection: nothing is injected into an engine run, and its witness must show a selection that
// was handed no host. --named-ambient instead records every scenario on today's route (its build command line handed the ambient
// host by name, helpers/ambient-route-preload.js), --times times, and holds each run to its committed recording byte for byte, with
// no class applied.
// Nothing is written beside the committed recordings: each run lives in its own work folder, which is removed after it.
//
//   node scripts/tests/record-route-parity.js [--operation build|data|verify|plan]… [--only <scenario>]… [--times <n>] [--named-ambient] [--work-dir <dir>]
const fs = require('node:fs');
const path = require('node:path');
const recorder = require('./helpers/route-oracle-recorder.js');
const { recordingsDir } = require('./helpers/recordings-dir.js');
const { brokenFacts, unsettled, readFixture, SCENARIOS } = require('./record-route-oracle.js');
const { factsOnEngine, withoutSleeps, withoutWitness, witnessOf, witnessProblems, portEvidenceProblems, SLEEPS_PATH, compareRoutes, classifyRoutes, deadEntries, lockCyclesHeld, exactShortfalls } = require('./helpers/route-parity.js');

const PRELOAD = path.join(__dirname, 'helpers', 'engine-route-preload.js');
const AMBIENT = path.join(__dirname, 'helpers', 'ambient-parity-preload.js');
const RECORDINGS = recordingsDir('route-oracle');
const OPERATIONS = ['build', 'data', 'verify', 'plan'];

const scenarioModule = (operation) => path.join(SCENARIOS, operation, 'scenarios.js');
const scenarioNames = (operation) => Object.keys(require(scenarioModule(operation)).scenarios);
const END_RELEASE = require('./fixtures/route-parity/end-release.js');

// The clean end is compared only in the scenarios its frozen membership names (fixtures/route-parity/end-release.js), and there it
// must hold, its release crossing exactly the frozen number of today's lines; otherwise the scenario keeps a difference that says
// why. Answers that difference, or null.
const endReleaseOn = (scenario, membership = END_RELEASE) => Object.hasOwn(membership, scenario);
function endReleaseHeld(scenario, compared, membership = END_RELEASE) {
  if (!endReleaseOn(scenario, membership)) return null;
  const er = compared.inversions.endRelease;
  if (!er || er.rank === undefined) return { why: (er && er.why) || 'the clean end was not compared' };
  if (er.release.crossed.length !== membership[scenario]) return { why: `the release crossed ${er.release.crossed.length} lines, not the frozen ${membership[scenario]}` };
  return null;
}
// The certification read is compared only in the scenario its frozen record names (fixtures/route-parity/certification.js),
// and there the permutation must hold with exactly the frozen steps moved and crossed; otherwise the scenario keeps a difference
// that says why. Its crossed pairs are its own: such a scenario is under no clean-end rule. Answers that difference, or null.
const CERTIFICATION = require('./fixtures/route-parity/certification.js');
const certificationOn = (scenario, membership = CERTIFICATION) => Object.hasOwn(membership, scenario);
function certificationHeld(scenario, compared, membership = CERTIFICATION) {
  if (!certificationOn(scenario, membership)) return null;
  const c = compared.inversions.certification;
  if (!c || c.why) return { why: (c && c.why) || 'the certification read was not compared' };
  const frozen = membership[scenario];
  for (const key of ['moved', 'crossedByIdentity', 'crossedByRelease', 'pairs']) {
    if (JSON.stringify(c[key]) !== JSON.stringify(frozen[key])) return { why: `the certification read's ${key} is not the frozen one: ${JSON.stringify(c[key]).slice(0, 300)}` };
  }
  return null;
}
// The cold helper launch likewise, only in the scenarios its frozen record names (fixtures/route-parity/helper-launch.js),
// each with exactly its frozen launch and crossed inventory steps. These pairs are their own: the clean end counts only its release.
const HELPER_LAUNCH = require('./fixtures/route-parity/helper-launch.js');
const helperLaunchOn = (scenario, membership = HELPER_LAUNCH) => Object.hasOwn(membership, scenario);
function helperLaunchHeld(scenario, compared, membership = HELPER_LAUNCH) {
  if (!helperLaunchOn(scenario, membership)) return null;
  const c = compared.inversions.helperLaunch;
  if (!c || c.why) return { why: (c && c.why) || 'the helper launch was not compared' };
  for (const key of ['moved', 'crossed', 'pairs']) {
    if (JSON.stringify(c[key]) !== JSON.stringify(membership[scenario][key])) return { why: `the helper launch's ${key} is not the frozen one: ${JSON.stringify(c[key]).slice(0, 300)}` };
  }
  return null;
}
// The two keyed staging writers (helpers/route-parity.js STAGED, `status` and `sdk`) are renamed per owning replace only where a
// run proves the replace's lifetime; how many such replaces each route made is frozen per operation and scenario
// (fixtures/route-parity/staged-writers.js), so a writer that starts or stops staging in a scenario, or stages once more or less,
// is a difference here even when both routes moved alike. Counts the distinct keyed staging names in a route's marks, e.g.
//   {"ev":"mark","op":"openSync","path":"<run>/app/.maker-workspace/.build-status.json.<pid>.<nonce:status#2>.tmp","flags":"wx"}
// the k-th replace of one final path its own name, so a name counts once however many steps its lifetime took.
const STAGED_WRITERS = require('./fixtures/route-parity/staged-writers.js');
const KEYED = /<nonce:(status|sdk)#\d+>/;
function keyedReplaces(channels) {
  const names = { status: new Set(), sdk: new Set() };
  for (const line of channels.marks || []) {
    const m = JSON.parse(line);
    for (const p of [m.path, m.from]) {
      const k = typeof p === 'string' ? KEYED.exec(p) : null;
      if (k) names[k[1]].add(p);
    }
  }
  return { status: names.status.size, sdk: names.sdk.size };
}
function stagedWritersHeld(operation, scenario, compared, membership = STAGED_WRITERS) {
  const frozen = membership[`${operation}/${scenario}`] || { status: 0, sdk: 0 };
  for (const side of ['today', 'engine']) {
    const got = keyedReplaces(compared[side]);
    if (got.status !== frozen.status || got.sdk !== frozen.sdk) return { why: `${side}'s keyed staging replaces are ${JSON.stringify(got)}, not the frozen ${JSON.stringify(frozen)}` };
  }
  return null;
}
// runs: { todayText, engineText, engineEvidence }, the two recorded runs the lock cycles are held to (lockCyclesHeld).
function classifiedEnd(operation, scenario, compared, entries, runs) {
  const r = classifyRoutes(scenario, compared, entries);
  const locked = lockCyclesHeld(scenario, runs, entries);
  const short = exactShortfalls(scenario, r.absorbed, entries);
  const held = endReleaseHeld(scenario, compared);
  const certified = certificationHeld(scenario, compared);
  const launched = helperLaunchHeld(scenario, compared);
  const staged = stagedWritersHeld(operation, scenario, compared);
  return held || certified || launched || staged || locked || short ? { ...r, left: { ...r.left, ...(held ? { endRelease: held } : {}), ...(certified ? { certification: certified } : {}), ...(launched ? { helperLaunch: launched } : {}), ...(staged ? { stagedWriters: staged } : {}), ...(locked ? { lockCycles: locked } : {}), ...(short ? { exact: short } : {}) } } : r;
}
const committed = (operation, name) => readFixture(path.join(RECORDINGS, operation, `${name}.jsonl`));

// The committed recording's header: the inputs today's route was recorded with, which a parity run is given unchanged (a chained
// scenario's run folder aside: rerunOver).
const committedHeader = (operation, name) => { const t = committed(operation, name); return JSON.parse(t.slice(0, t.indexOf('\n'))); };

// The file a chained scenario's environment is replayed from (helpers/route-oracle-org.js chainFile): `<work>/org-chain.json`,
// two folders above both the set-up's run folder (`<work>/seed/run`) and the recorded run's (`<work>/run/run`).
const chainFileOf = (work) => path.join(work, 'org-chain.json');

// Two recordings of one scenario are the same run when they agree byte for byte apart from the header's source.commit.
const sameAfterSource = (a, b) => {
  const head = (t) => { const h = JSON.parse(t.slice(0, t.indexOf('\n'))); return JSON.stringify({ ...h, source: { ...h.source, sha: null } }); };
  return head(a) === head(b) && a.slice(a.indexOf('\n')) === b.slice(b.indexOf('\n'));
};

/**
 * Records one scenario in `work` on a route: 'engine' (the parity preload, and the product's own selection: nothing injected) or 'today'
 * (no parity preload; the build command line is handed the ambient host by name, route-oracle-recorder.js buildRoutePreloads). An
 * engine run's witness must show a selection that was handed no host. `chainedOver` (optional) is a
 * first run on the engine route that a chained scenario starts over instead of the one its set-up ran on today's route (rerunOver).
 * evidence turns the recorder's sidecar on (run.evidence) and adds the causal numbers of the run's async marks to it (one
 * {ev:'mark-order', ordinals:[[issued, seen], …]} line, one pair per async mark in the order the recording lists them, and one
 * {ev:'mark-preimage', sha256, text} per written text the recording keeps only as a digest); supply is the jitter draws another run's sidecar wrote, drawn again here.
 * Answers { header, run, text, problems, witness }.
 */
async function recordScenario({ operation, scenario, route, work, chainedOver = null, extraPreloads = [], evidence = false, supply = null }) {
  if (route !== 'engine' && route !== 'today') throw new Error(`route parity: a route is 'engine' or 'today', not ${JSON.stringify(route)}`);
  const modulePath = scenarioModule(operation);
  // The set-up runs again only for what it leaves beside the run folder (a chained scenario's chain file); the files it seeds must be
  // the committed inputs, or the base moved.
  const header = committedHeader(operation, scenario);
  const seeded = await recorder.seedInputs({ scenarioModule: modulePath, scenario, workDir: path.join(work, 'seed'), seed: header.replaySeed });
  const problems = [];
  if (JSON.stringify(seeded) !== JSON.stringify(header.inputs.files)) problems.push('the set-up no longer seeds the committed inputs; record the scenario again');
  if (chainedOver) header.inputs.files = rerunOver(header.inputs.files, chainedOver, work);
  const preloads = [...(route === 'engine' ? [PRELOAD] : []), ...extraPreloads];
  const buildRoute = buildRouteOf(header, route);
  const run = await recorder.runEntry({ header, mode: 'record', workDir: path.join(work, 'run'), scenarioModule: modulePath, preloads, evidence, supply, buildRoute });
  const ordinals = evidence ? [] : null;
  const markPreimages = evidence ? [] : null;
  const text = recorder.oracleLines(header, run, { ordinals, markPreimages });
  if (run.events.some((e) => e.ev === 'unexpected')) problems.push(`requests no rule answered: ${run.events.filter((e) => e.ev === 'unexpected').map((e) => e.op).join('; ')}`);
  if (run.events.some((e) => e.ev === 'network-refused')) problems.push(`sockets asked for outside the port: ${run.events.filter((e) => e.ev === 'network-refused').map((e) => e.what).join('; ')}`);
  problems.push(...brokenFacts(route === 'engine' ? factsOnEngine(header.facts) : header.facts, text), ...unsettled(text));
  // Observer-only evidence never changes the run it observes: today's route recorded with its sidecar is still the committed
  // recording, line for line after the header (whose source sha names the checkout that recorded it).
  // A run the recorder cut with its SIGINT never reaches the exit that writes the observer's sleep trace (its waits are the
  // sidecar's, written as each was asked); every other run the observer saw carries exactly one.
  const cutUntraced = /\n\{"ev":"end","cancelled":/.test(text) && !text.includes(`"path":"${SLEEPS_PATH}"`);
  const observed = extraPreloads.includes(AMBIENT) && !cutUntraced ? withoutSleeps(text) : text;
  if (evidence && route === 'today' && !sameAfterSource(observed, committed(operation, scenario))) problems.push('the evidence sidecar changed today\'s recording');
  // On the engine route the ports' own record of their attempts must pair one to one with the run's Node sends, a killed run's too.
  const witness = route === 'engine' ? witnessOf(run.dirs.work) : null;
  if (evidence && route === 'engine') problems.push(...portEvidenceProblems(text, run.evidence, { pid: (run.events.find((e) => e.ev === 'host') || {}).pid, witness }).problems);
  // A run the recorder killed never reaches the exit that writes the witness; every other engine run's selection was handed no host.
  const killed = run.events.some((e) => e.ev === 'cancel' && e.handled === false);
  if (route === 'engine' && !killed) problems.push(...witnessProblems(witness, { apply: null, selects: buildRoute !== undefined }));
  return { header, run, text, problems, witness, evidence: evidence ? [...(run.evidence || []), { ev: 'mark-order', ordinals }, ...uniquePreimages(markPreimages)] : null };
}

// What the recorder gives a run's build command line (route-oracle-recorder.js buildRoutePreloads) on a route: nothing for an entry that
// chooses no build route, nothing on the engine route (null: the product's own selection), the ambient host by name on today's route.
const buildRouteOf = (header, route) => (header.source.entry !== 'scripts/build-model-app.js' ? undefined : route === 'engine' ? null : 'ambient');

// The route a run's witness shows the build host was selected onto: 'engine', 'plan', 'ambient', or 'none' (an entry that selects no build host).
const selectedOf = (witness) => {
  const [selection] = (witness && witness.selections) || [];
  return !selection ? 'none' : typeof selection.route === 'string' ? selection.route : JSON.stringify(selection.route);
};

// A recording of an apply the build route is chosen for: the build command with `--apply` and no push preview (as the selector reads it,
// host/build-host-select.js).
const isApply = (header) => Boolean(header) && header.source.entry === 'scripts/build-model-app.js'
  && header.inputs.argv.includes('--apply') && !header.inputs.argv.includes('--preview-push');

// The route the product's own selection must put a recording's run on, read from its committed header alone: an apply onto the engine host, a
// dry run or a push preview of the build command onto the plan host (host/build-host-select.js: the plan host is a host of its own, with its
// one read session, not the engine host), and anything else — another entry, or a run the recorder kills before its witness — onto none.
const expectedRouteOf = (header) => (!header || header.source.entry !== 'scripts/build-model-app.js' || header.inputs.cancel ? 'none' : isApply(header) ? 'engine' : 'plan');

// A written text the recording keeps only as its digest, once per digest (the same bytes written twice are one preimage).
const uniquePreimages = (list) => [...new Map((list || []).map((p) => [p.sha256, p])).values()];

// The lock-stamp keys that name the holder and its machine; what is left is the input (route-oracle-recorder.js goneHolderOf).
const STAMP_KEYS = ['v', 'pid', 'at', 'host', 'platform', 'ns', 'start'];

/**
 * What a first run left, as a chained scenario's set-up carries it over (helpers/route-oracle-org.js runChain): the run folder's
 * files, as seedInputs answers them (a lock the ended run held is a lock no process holds), and its sends in order, each with its
 * answer's outcome or marked as the one a cancel cut off.
 */
function leftBy({ run, header }) {
  const killed = (run.events.find((e) => e.ev === 'host') || {}).pid;
  const files = new Map();
  for (const e of recorder.listTree(run.dirs.run)) {
    if (e.dir) continue;
    const bytes = fs.readFileSync(e.abs);
    const text = bytes.toString('utf8');
    const at = `<run>/${e.rel}`;
    if (!Buffer.from(text, 'utf8').equals(bytes)) { files.set(at, { base64: bytes.toString('base64') }); continue; }
    let stamp = null;
    try { stamp = JSON.parse(text); } catch { /* not a lock */ }
    if (stamp && typeof stamp === 'object' && stamp.v === 1 && stamp.host === recorder.FIXED.hostname && Number.isInteger(stamp.pid)) {
      if (stamp.pid !== killed) throw new Error(`chain: <run>/${e.rel} is held by pid ${stamp.pid}, not the ended first run (${killed})`);
      files.set(at, { goneHolder: { at: stamp.at, ...Object.fromEntries(Object.entries(stamp).filter(([k]) => !STAMP_KEYS.includes(k))) } });
      continue;
    }
    files.set(at, { text });
  }
  const answers = new Map(run.events.filter((e) => e.ev === 'answer').map((e) => [`${e.op}#${e.call}#${e.attempt}`, e]));
  const sends = [];
  run.events.forEach((e, i) => {
    if (e.ev !== 'send') return;
    const a = answers.get(`${e.op}#${e.call}#${e.attempt}`);
    const cancelled = !a && run.events[i + 1] && run.events[i + 1].ev === 'cancel';
    if (!a && !cancelled) throw new Error(`chain: ${e.op} was in flight when ${header.scenario} ended`);
    const body = e.body || {};
    const sentText = body.text !== undefined ? body.text : body.json !== undefined ? body.json : body.base64 !== undefined ? Buffer.from(body.base64, 'base64').toString('utf8') : '';
    sends.push({ method: e.method, url: e.url, headers: Object.fromEntries((e.headers || []).map(([k, , v]) => [k, v])), text: sentText, ...(cancelled ? { cancelled: true } : { got: a.lost ? `lost ${a.lost}` : String(a.status) }) });
  });
  const cuts = header.inputs.cancel && !header.inputs.cancel.after ? 1 : 0;
  if (sends.filter((s) => s.cancelled).length !== cuts) throw new Error(`chain: ${header.scenario} has ${cuts ? 'no request its cancel cut off' : 'a request no answer reached'}`);
  return { files, sends };
}

/**
 * A chained scenario's inputs over a first run on the engine route. Its set-up ran the first run on today's route (`today`, the
 * same first run recorded again here) and then changed the app folder (its `after`, the spec it writes); so each seeded file is
 * three-way merged: one the set-up left as the first run left it is taken as the engine's first run left it (or dropped when it
 * left none), one the set-up changed is kept, and a file both changed is refused. The chain file the set-up wrote keeps its
 * scenario and options and takes the engine first run's sends.
 */
function rerunOver(seeded, { today, engine }, work) {
  const base = leftBy(today);
  const theirs = leftBy(engine);
  const same = (x, y) => JSON.stringify(x === undefined ? null : x) === JSON.stringify(y === undefined ? null : y);
  const body = ({ path: p, ...rest }) => rest; // eslint-disable-line no-unused-vars
  const ours = new Map(seeded.map((f) => [f.path, body(f)]));
  const out = [];
  for (const p of [...new Set([...ours.keys(), ...base.files.keys(), ...theirs.files.keys()])].sort()) {
    const [o, b, t] = [ours.get(p), base.files.get(p), theirs.files.get(p)];
    let pick;
    if (same(o, b)) pick = t;
    else if (same(t, b) || same(t, o)) pick = o;
    else throw new Error(`chain: ${p} was changed both by the set-up and by the engine's first run`);
    if (pick) out.push({ path: p, ...pick });
  }
  const chain = JSON.parse(fs.readFileSync(chainFileOf(work), 'utf8'));
  if (!same(chain.sends, base.sends)) throw new Error('chain: the set-up\'s first run is not the one recorded again on today\'s route');
  fs.writeFileSync(chainFileOf(work), JSON.stringify({ ...chain, sends: theirs.sends }));
  return out;
}

// The matrix a whole run covers, one row per committed scenario: a scenario module that lost or gained one is a different base,
// not a smaller or larger run.
const MATRIX = Object.freeze({ build: 76, data: 7, verify: 7, plan: 18 });
const RUN_PASSES = new Set(['identical', 'allowed']);

// One engine run of a scenario held to the committed recording and classified: the comparison is at the port entry (the like
// boundary), and the projected engine channels are kept so two runs of one scenario can be told apart.
function classifyRun(operation, scenario, today, engine, entries) {
  // A run the recorder cut never reaches the exit that writes the engine preload's witness and sleep trace (recordScenario).
  const cutUntraced = /\n\{"ev":"end","cancelled":/.test(engine.text) && !engine.text.includes(`"path":"${SLEEPS_PATH}"`);
  const compared = compareRoutes(scenario, committed(operation, scenario), cutUntraced ? engine.text : withoutWitness(engine.text),
    { todayEvidence: today.evidence, engineEvidence: engine.evidence, boundary: 'entry', endRelease: endReleaseOn(scenario), certification: certificationOn(scenario), helperLaunch: helperLaunchOn(scenario) });
  return { ...classifiedEnd(operation, scenario, compared, entries, { todayText: committed(operation, scenario), engineText: engine.text, engineEvidence: engine.evidence }), channels: compared.engine };
}

/**
 * The full parity run: every scenario of `operations` (or only the named ones) recorded once on today's route, which must still be
 * the committed recording, and `times` times on the engine route, each given today's jitter draws; each engine run classified
 * through the allow-list. A row per scenario: { operation, scenario, class, entries, first }, the class one of identical, allowed
 * (only allow-list entries differ: `entries`), difference (`first` names what is left), refused (the recorder refused a run:
 * an unanswered request, a broken fact, a changed recording of today's route) or nondeterministic (two engine runs differ).
 * A refused or failed run is a row of its own, never skipped and never classified past. `record`, `classify` and `names` are
 * seams for the runner's own tests. Answers { rows, dead, stopped }: `stopped` the rows that are neither identical nor allowed.
 */
async function runParity({ operations = OPERATIONS, only = [], times = 2, namedAmbient = false, work, entries = require('./fixtures/route-parity/allow-list.js'),
  record = recordScenario, classify = classifyRun, names = scenarioNames, concurrency = 4 }) {
  if (!Number.isInteger(times) || times < 1) throw new Error('route parity: --times is a whole number of engine runs, at least 1');
  const jobs = [];
  for (const operation of operations) {
    const all = names(operation);
    if (!only.length && all.length !== MATRIX[operation]) throw new Error(`route parity: ${operation} has ${all.length} scenarios, not ${MATRIX[operation]}`);
    for (const scenario of all) if (!only.length || only.includes(scenario)) jobs.push({ operation, scenario });
  }
  const unknown = only.filter((n) => !jobs.some((j) => j.scenario === n));
  if (unknown.length) throw new Error(`route parity: no such scenario: ${unknown.join(', ')}`);
  const rows = new Map();
  const results = {};
  const one = async ({ operation, scenario }) => {
    const w = path.join(work, `${operation}-${scenario}`);
    const row = (cls, extra = {}) => ({ operation, scenario, class: cls, entries: [], first: null, ...extra });
    try {
      // The named-ambient check: every run on today's route must be the committed recording itself, with no class applied.
      if (namedAmbient) {
        for (let k = 0; k < times; k += 1) {
          const ambient = await record({ operation, scenario, route: 'today', work: path.join(w, `ambient-${k + 1}`), extraPreloads: [AMBIENT], evidence: true });
          if (ambient.problems.length) return row(/changed today's recording/.test(ambient.problems[0]) ? 'difference' : 'refused', { first: `ambient run ${k + 1}: ${ambient.problems[0]}` });
        }
        return row('identical');
      }
      const today = await record({ operation, scenario, route: 'today', work: path.join(w, 'today'), extraPreloads: [AMBIENT], evidence: true });
      if (today.problems.length) return row('refused', { first: `today: ${today.problems[0]}` });
      const supply = today.evidence.filter((e) => e.ev === 'draw');
      const runs = [];
      for (let k = 0; k < times; k += 1) {
        const engine = await record({ operation, scenario, route: 'engine', work: path.join(w, `engine-${k + 1}`), evidence: true, supply });
        if (engine.problems.length) return row('refused', { first: `engine run ${k + 1}: ${engine.problems[0]}` });
        // The product's own selection takes the engine for an apply and the plan host for a dry run or a push preview: one selected elsewhere is
        // refused here, whatever its recording shows. A killed run left no witness to read (recordScenario).
        const onto = selectedOf(engine.witness);
        if (isApply(engine.header) && engine.witness && onto !== 'engine') return row('refused', { first: `engine run ${k + 1}: the apply was selected onto the ${onto} route, not the engine route` });
        if (expectedRouteOf(engine.header) === 'plan' && engine.witness && onto !== 'plan') return row('refused', { first: `engine run ${k + 1}: the plan or preview was selected onto the ${onto} route, not the plan route` });
        runs.push({ ...classify(operation, scenario, today, engine, entries), selected: onto });
      }
      const moved = runs.findIndex((r) => JSON.stringify(r.channels) !== JSON.stringify(runs[0].channels));
      if (moved !== -1) {
        const channel = Object.keys(runs[0].channels).find((c) => JSON.stringify(runs[0].channels[c]) !== JSON.stringify(runs[moved].channels[c]));
        return row('nondeterministic', { first: `engine runs 1 and ${moved + 1} differ in ${channel}` });
      }
      const [r] = runs;
      results[`${operation}/${scenario}`] = r;
      const selected = { selected: r.selected };
      const entriesOf = Object.keys(r.absorbed).sort();
      const left = Object.keys(r.left);
      if (left.length || r.over.length) {
        const first = left.length ? `${left[0]}: ${JSON.stringify(r.left[left[0]]).slice(0, 240)}` : `over its bound: ${r.over.join(', ')}`;
        return row('difference', { entries: entriesOf, first, ...selected });
      }
      return row(entriesOf.length ? 'allowed' : 'identical', { entries: entriesOf, ...selected });
    } catch (e) {
      return row('refused', { first: `the run failed: ${String((e && e.message) || e).split('\n')[0]}` });
    } finally {
      removeWork(w);
    }
  };
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, jobs.length)) }, async () => {
    while (next < jobs.length) { const job = jobs[next++]; rows.set(`${job.operation}/${job.scenario}`, await one(job)); }
  }));
  const ordered = jobs.map((j) => rows.get(`${j.operation}/${j.scenario}`));
  if (ordered.some((r) => !r)) throw new Error('route parity: a scenario has no row');
  // Dead entries are told only over the whole matrix: a slice (some scenarios, or some operations) leaves most entries nothing to absorb,
  // and the named-ambient check applies no class.
  const sliced = only.length || OPERATIONS.some((op) => !operations.includes(op));
  const dead = namedAmbient || sliced || ordered.some((r) => !RUN_PASSES.has(r.class) && r.class !== 'difference') ? [] : deadEntries(entries, results);
  return { rows: ordered, dead, stopped: ordered.filter((r) => !RUN_PASSES.has(r.class)) };
}

// A run's folder, removed once its rows are taken. On Windows a file of a process that has just ended can be held a moment longer
// (EPERM / EBUSY), so retry as helpers/az-guard.js does; a folder that still will not go is reported, never thrown from a `finally`,
// where it would replace the matrix's result after every run had finished.
function removeWork(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    return true;
  } catch (e) {
    process.stderr.write(`route parity: could not remove ${dir}: ${(e && e.message) || e}\n`);
    return false;
  }
}

async function main(argv) {
  const opts = { operations: [], only: [], times: 2, namedAmbient: false, work: null };
  for (let i = 0; i < argv.length; i += 1) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (flag === '--named-ambient') { opts.namedAmbient = true; continue; }
    if (flag === '--operation' && OPERATIONS.includes(value)) opts.operations.push(value);
    else if (flag === '--only' && value) opts.only.push(value);
    else if (flag === '--times' && /^[1-9][0-9]*$/.test(value || '')) opts.times = Number(value);
    else if (flag === '--work-dir' && value) opts.work = path.resolve(value);
    else throw new Error(`route parity: unknown or incomplete argument ${flag}`);
    i += 1;
  }
  if (!opts.operations.length) opts.operations = [...OPERATIONS];
  const work = opts.work || fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'route-parity-'));
  try {
    const { rows, dead, stopped } = await runParity({ ...opts, work });
    for (const r of rows) process.stdout.write(`${r.class.padEnd(16)} ${r.operation}/${r.scenario}${r.entries.length ? ` [${r.entries.join(', ')}]` : ''}${r.first ? `  ${r.first}` : ''}\n`);
    const count = (c) => rows.filter((r) => r.class === c).length;
    process.stdout.write(`${rows.length} scenarios: ${['identical', 'allowed', 'difference', 'refused', 'nondeterministic'].map((c) => `${c} ${count(c)}`).join(', ')}; dead entries: ${dead.length ? dead.join(', ') : 'none'}\n`);
    // Which route the build host was selected onto, as the engine runs' witnesses show it (the named-ambient check runs without the witness).
    if (!opts.namedAmbient) {
      const tally = {};
      for (const r of rows) if (r.selected) tally[r.selected] = (tally[r.selected] || 0) + 1;
      process.stdout.write(`selected ${Object.keys(tally).sort().map((k) => `${k} ${tally[k]}`).join(', ') || 'nothing'}\n`);
    }
    return stopped.length || dead.length ? 1 : 0;
  } finally {
    if (!opts.work) removeWork(work);
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { process.stderr.write(`${(e && e.message) || e}\n`); process.exitCode = 2; });
}

module.exports = { runParity, expectedRouteOf, removeWork, classifyRun, endReleaseOn, endReleaseHeld, certificationOn, certificationHeld, helperLaunchOn, helperLaunchHeld, keyedReplaces, stagedWritersHeld, MATRIX, PRELOAD, AMBIENT, RECORDINGS, OPERATIONS, committedHeader, recordScenario, sameAfterSource, leftBy, rerunOver, committed, scenarioNames, scenarioModule };
