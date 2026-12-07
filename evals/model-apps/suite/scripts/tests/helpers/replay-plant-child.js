'use strict';
// Run one schedule replay under a PLANTED change to the code under test, in a child process of schedule-replay-planted.test.js:
//
//   node replay-plant-child.js <plant> <scenario> <empty folder>
//
// The plant is a set of exact source replacements in product files (PLANTS below), made by the module loader as each file is compiled,
// in this process only: nothing on disk changes. Every replacement must match exactly once, or the child fails, and the files it
// planted are reported — so a plant that no longer applies to the code it was written against fails loudly instead of passing for the
// wrong reason. `none` plants nothing: the baseline a scenario is compared with.
//
// The child prints one JSON line: { plant, scenario, applied, text, invariants, recorded } — the merged trace (replay-trace.js
// renderTrace), the violations of every invariant, and, for a stored lifecycle replay, whether the trace equals its recording.
//
// WHY a child process: the planted source must be compiled before anything requires it, and product modules take their dependencies
// apart when they load (`const { mapLimit } = require('./map-limit.js')`), so a change made after the fact would not reach them; and a
// planted module must never be cached in the test runner's own process.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const Module = require('node:module');
const path = require('node:path');

const LIB = path.resolve(PLUGIN_ROOT, 'scripts', 'lib');
// Plants name a file by its name alone, so `<plant>/<file>` stays one path segment; a planted file that has moved into engine/, or a
// part host/sdk-build.js was cut into (lib/build-writer/), is found where it now lives.
const ENGINE = path.resolve(PLUGIN_ROOT, 'engine');
const MOVED = {
  'map-limit.js': path.join(ENGINE, 'support', 'map-limit.js'),
  'http-client.js': path.join(ENGINE, 'transport', 'http-client.js'),
  'pages-create.js': path.join(LIB, '..', '..', 'engine', 'build', 'writer', 'pages-create.js'),
  'creates-stable-build.js': path.join(ENGINE, 'managed', 'creates-stable-build.js'),
};

// Each plant: { file: [[old, new], ...] }, paths relative to scripts/lib (or listed in MOVED).
const PLANTS = {
  none: {},
  // A send moved before its durable mark: the page backend's pending-create record ("a create under this id may have reached the
  // environment") is written once the create has been answered, instead of before it is handed over.
  'mark-after-send': {
    'pages-create.js': [
      ['          return await genpage.create({', '          let lateMark = null;\n          const creating = genpage.create({'],
      [
        'if (opts.workspaceDir) pageOwnership.recordPagePending(opts.workspaceDir, appUnique, key, id, sent.name, opts.env, sent.sourceSha256);',
        'lateMark = () => { if (opts.workspaceDir) pageOwnership.recordPagePending(opts.workspaceDir, appUnique, key, id, sent.name, opts.env, sent.sourceSha256); };',
      ],
      [
        '          });\n        } catch (e) {\n          // A page found under the id that no create under it sent',
        '          });\n          try { return await creating; } finally { if (lateMark) lateMark(); }\n        } catch (e) {\n          // A page found under the id that no create under it sent',
      ],
    ],
  },
  // A step whose failure no longer waits for its sibling workers: the bounded map rejects as soon as one worker fails (a plain
  // Promise.all would), leaving the others running behind the phase's failure.
  'fail-fast-map': {
    'map-limit.js': [[
      '  await Promise.all(workers);\n  if (failed) throw firstError;',
      '  await new Promise((resolve, reject) => { for (const w of workers) w.then(() => { if (failed) reject(firstError); }); Promise.all(workers).then(resolve); });\n  if (failed) throw firstError;',
    ]],
  },
  // An extra await that lets a sibling overtake a commit: a managed group waits for a timer between its membership and its commit, so
  // the other workers of the phase run their next completions first.
  'await-before-commit': {
    'creates-stable-build.js': [[
      'await ensureMember(normalizeGuid(root.id), !recovering && !!(applied && applied.plan.action === \'create\'));',
      'await ensureMember(normalizeGuid(root.id), !recovering && !!(applied && applied.plan.action === \'create\'));\n        await new Promise((resolve) => setTimeout(resolve, 0));',
    ]],
  },
  // A request re-sent after an unknown outcome: the HTTP client no longer exempts a conditional write whose answer was lost from its
  // transport retry. An SDK that answers typed outcomes marks each of its writes to go once (answer-evidence.js writesOnce), a second
  // guard behind the first, so the plant drops both: with only the first gone, the lost write is still sent once.
  'resend-after-lost': {
    'http-client.js': [
      ['        if (conditional) {\n          throw markWriteAnswerLost(transportError(res, `Request failed: ${scrubText(res.error)} — this conditional', '        if (false) {\n          throw markWriteAnswerLost(transportError(res, `Request failed: ${scrubText(res.error)} — this conditional'],
      ['const resendable = createOnce || writeOnce ? provedNotDispatched(res)', 'const resendable = createOnce ? provedNotDispatched(res)'],
    ],
  },
  // The control: promise turns that change no order — an `await null` at each place the plants above change, and around every item of
  // the bounded map. Every replay must stay exactly as recorded.
  'await-null': {
    'pages-create.js': [[
      'beforeSend: async (id, sent) => {\n              sentUnder = id;',
      'beforeSend: async (id, sent) => {\n              await null;\n              sentUnder = id;',
    ]],
    'map-limit.js': [['        out[idx] = await fn(items[idx], idx);', '        await null;\n        out[idx] = await fn(items[idx], idx);\n        await null;']],
    'creates-stable-build.js': [[
      'await ensureMember(normalizeGuid(root.id), !recovering && !!(applied && applied.plan.action === \'create\'));',
      'await null;\n        await ensureMember(normalizeGuid(root.id), !recovering && !!(applied && applied.plan.action === \'create\'));\n        await null;',
    ]],
  },
};

// The folder is the parent's (made with temp-dirs.js, which only a test file may load: it registers a node:test hook).
// `<plant>/<file>` plants only that file's part of a plant: which place of a control matters.
const [plantName, scenario, root] = process.argv.slice(2);
const [plantBase, only] = plantName.split('/');
const plant = PLANTS[plantBase] && (only ? { [only]: PLANTS[plantBase][only] } : PLANTS[plantBase]);
if (!plant || (only && !plant[only])) throw new Error(`no plant ${plantName}; known: ${Object.keys(PLANTS).join(', ')}`);
const pending = new Map(Object.entries(plant).map(([rel, edits]) => [(MOVED[rel] || path.join(LIB, rel)).toLowerCase(), { rel, edits }]));
const applied = [];
const compile = Module.prototype._compile;
Module.prototype._compile = function plantedCompile(content, filename) {
  const entry = pending.get(String(filename).toLowerCase());
  if (!entry) return compile.call(this, content, filename);
  pending.delete(String(filename).toLowerCase());
  // The working tree may hold CRLF line ends: plant against LF and compile the LF text (line numbers are unchanged).
  let text = content.replace(/\r\n/g, '\n');
  for (const [from, to] of entry.edits) {
    const at = text.indexOf(from);
    if (at === -1 || text.indexOf(from, at + 1) !== -1) throw new Error(`plant ${plantName}: ${entry.rel} does not hold exactly one ${JSON.stringify(from.slice(0, 80))}`);
    text = text.slice(0, at) + to + text.slice(at + from.length);
    applied.push(entry.rel);
  }
  return compile.call(this, text, filename);
};

require('./replay-determinism.js');
const { checkInvariants } = require('./replay-trace.js');
const { parseSchedule } = require('./schedule-replay.js');
const { openLifecycle, storedFor } = require('./replay-lifecycle.js');
const { isRecordedTrace } = require('./seeded-names.js');
const scenarios = require('./replay-witness-scenarios.js');

const SCENARIOS = {
  // The kitchen-sink build phase, replayed from its stored schedule of each set (replay-lifecycle.js SETS).
  'build:in-order': () => storedBuild('in-order'),
  'build:seed1': () => storedBuild('seed1'),
  'build:in-order-held': () => storedBuild('in-order', { eager: false }),
  // The witnesses' scenarios (schedule-replay-witnesses.test.js).
  // Witness a under the last-asked chooser: the plain chart's lookup is held until the managed chart has finished. `shape` is what the
  // witness pins of it (sharedMembershipShape).
  'witness-a': async () => {
    const out = await scenarios.sharedMembership({ root, choose: scenarios.lastAsked, observed: true });
    return Object.assign(out.r, { shape: scenarios.sharedMembershipShape(out) });
  },
  'witness-b': async () => (await scenarios.witness(scenarios.twoCharts(), { root, answerFor: scenarios.refuseFirstChart, choose: scenarios.holdSecondChart })).r,
  'witness-f': async () => (await scenarios.witness(scenarios.twoCharts(), { root, answerFor: scenarios.loseFirstViewPatch().answerFor })).r,
};

async function storedBuild(set, { eager = set === 'in-order' } = {}) {
  const stored = storedFor('build', set);
  const lc = await openLifecycle({ root });
  const r = await lc.phase('build', { schedule: parseSchedule(stored.schedule), eager });
  // Compared as every recorded replay is (seeded-names.js isRecordedTrace), so a baseline is held to the same rule as the replays.
  return Object.assign(r, { recorded: isRecordedTrace(stored.trace, r.text) });
}

(async () => {
  if (!SCENARIOS[scenario]) throw new Error(`no scenario ${scenario}; known: ${Object.keys(SCENARIOS).join(', ')}`);
  let r;
  let failure = null;
  try { r = await SCENARIOS[scenario](); } catch (e) { failure = String((e && e.message) || e).slice(0, 2000); }
  // A planted file the scenario never loads is reported, not refused: the control plants every place at once, and each scenario
  // reaches some of them. The test checks that a plant it counts on was applied.
  const unloaded = [...pending.values()].map((p) => p.rel);
  const out = r
    ? { plant: plantName, scenario, applied, unloaded, text: r.text, invariants: checkInvariants(r.events), ...(r.recorded !== undefined ? { recorded: r.recorded } : {}), ...(r.shape ? { shape: r.shape } : {}) }
    : { plant: plantName, scenario, applied, unloaded, failure };
  process.stdout.write(`${JSON.stringify(out)}\n`);
})().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exitCode = 1; });
