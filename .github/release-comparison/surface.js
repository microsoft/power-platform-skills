'use strict';
// The whole command surface: the released version against the version under test.
//
//   node surface.js --head <commit> [--plugin model-apps|pcf|both] [--match <text>] [--jobs 8]
//
// Every command, option, exit code, printed byte, request, process, wait and file effect of P and of T is recorded with the suite's own
// command-line differential (cli-differential.js: its fake, recorder, comparison and rules for volatile values), on its own scenarios and on
// chosen working command lines and every hook (lib/surface-scenarios.js); what each command accepts is compared as a list (surface-inventory.js). A difference is right only when the reviewed list explains it: exact values, scenarios
// named, a reason; an entry that explains nothing is stale. Everything else is a red, and so is a script of either version that no scenario ran.
// Exit: 0 no red, 1 a red, 2 the comparison could not be made: a scenario could not be recorded, say.
const fs = require('node:fs');
const path = require('node:path');
const setup = require('./lib/setup.js');
const { inventory, inventoryDifferences } = require('./lib/surface-inventory.js');
const access = require('./lib/access.js');
const { differencesOf, stopsOf, judged } = require('./lib/compare.js');
const { rowsFor, entriesHere } = require('./lib/lists.js');
const { workingScenarios, hookScenarios, gapScenarios, NOT_RUN } = require('./lib/surface-scenarios.js');

const { say, progress } = setup;
const EGRESS = path.join(setup.TMP, `egress-surface-${process.pid}.jsonl`);
const GUARD = path.join(setup.TMP, `guard-${process.pid}.js`);

/** One version's recording of the scenarios. One that cannot be recorded ends the run: a comparison without it would not be whole. */
const NEEDS_HELPER = /^(?:import|plan)-private-recovers$/;
async function recordAll(cli, plugin, scenarios, { jobs, label, parts = null, commit = null }) {
  const recorded = {};
  const root = fs.mkdtempSync(path.join(setup.TMP, 'surface-'));
  let done = 0;
  await setup.pool(scenarios.map((s) => async () => {
    // Each recording is kept as it ends (--resume <out folder> goes on from there), so a run that is stopped loses nothing.
    const part = parts && path.join(parts, label, `${s.id}.json`);
    // One of another commit is not this version's, and is made again.
    const kept = part && fs.existsSync(part) ? setup.readJson(part) : null;
    if (kept && kept.commit === commit) {
      if (kept.id !== s.id || kept.label !== label) throw new setup.Unusable(`${part} holds ${kept.label} ${kept.id}`);
      recorded[s.id] = kept.recording;
      done += 1;
      return;
    }
    try {
      recorded[s.id] = await cli.recordScenario(plugin, s, { root, texts: true, accessOf: process.platform === 'win32' ? access.accessOf : null });
      if (part) { fs.mkdirSync(path.dirname(part), { recursive: true }); fs.writeFileSync(part, JSON.stringify({ id: s.id, label, commit, recording: recorded[s.id] })); }
    } catch (error) { throw new setup.Unusable(`INCOMPLETE: ${s.id} could not be recorded on ${label === 'head' ? 'the version under test' : 'the released version'}: ${String((error && error.message) || error).slice(0, 700)}`); }
    done += 1;
    if (done % 25 === 0) progress(`${label} ${done}/${scenarios.length}`);
  }), jobs);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  const ordered = {};
  for (const s of scenarios) if (recorded[s.id]) ordered[s.id] = recorded[s.id];
  return { recording: { format: cli.FORMAT, platform: process.platform, scenarios: ordered } };
}

/**
 * Records and compares. `make(plugin folder, tree)` gives a version its scenarios (a hook's command names its own folder). Answers
 * { differences, problems, ran }: `ran` is every scenario that both versions were recorded on.
 */
async function compareTrees(cli, base, head, make, { jobs = 8, save = null, parts = null, shard = null, complete = false } = {}) {
  // Loaded into every measured command by the flags the harness adds (memory-budget.js); the log cannot be named that way, so a file of this run does.
  fs.writeFileSync(GUARD, `process.env.REGRESS_EGRESS_LOG = ${JSON.stringify(EGRESS)};\nrequire(${JSON.stringify(path.join(setup.CHILDREN, 'egress-guard.js'))});\n`);
  process.env.MEMORY_BUDGET_NODE_FLAGS = `--require ${GUARD.replace(/\\/g, '/')}`;
  fs.rmSync(EGRESS, { force: true });
  const half = Math.max(1, Math.floor(jobs / 2));
  // The comparison reads only scenarios the recorder defines, so this check's own are made known to it (in this process alone).
  for (const s of make(head.plugin, head)) if (!cli.SCENARIOS.some((own) => own.id === s.id)) cli.SCENARIOS.push(s);
  const lists = [make(base.plugin, base), make(head.plugin, head)];
  // --shard: that part of both lists is recorded and nothing is compared. --complete: everything is there, or it is named and nothing is compared.
  const mine = lists.map((list) => (shard ? list.filter((s, k) => shard.has(k)) : list));
  if (complete) {
    const missing = lists.flatMap((list, i) => list.filter((s) => { const file = path.join(parts, ['base', 'head'][i], `${s.id}.json`); return !fs.existsSync(file) || setup.readJson(file).commit !== [base, head][i].commit; }).map((s) => `${['production', 'under test'][i]} ${s.id}`));
    if (missing.length) throw new setup.Unusable(`${missing.length} of ${lists[0].length + lists[1].length} recordings are missing or of another commit: ${missing.slice(0, 12).join(', ')}`);
  }
  // Two scenarios need the plugin's PowerShell helper, which has 20 seconds for an answer, in a home folder no PowerShell was ever started in: they
  // run first and alone, so that what they show is the plugin and not a busy machine. What they leave is taken up by the run of all below.
  if (!complete && parts) for (const [i, tree] of [base, head].entries()) await recordAll(cli, tree.plugin, mine[i].filter((s) => NEEDS_HELPER.test(s.id)), { jobs: 1, label: ['base', 'head'][i], parts, commit: tree.commit });
  const [a, b] = await Promise.all([
    recordAll(cli, base.plugin, mine[0], { jobs: half, label: 'base', parts, commit: base.commit }),
    recordAll(cli, head.plugin, mine[1], { jobs: half, label: 'head', parts, commit: head.commit }),
  ]);
  if (shard) {
    // The connections that were refused while this part ran, for the run that judges all parts.
    fs.writeFileSync(path.join(path.dirname(parts), 'egress.jsonl'), fs.existsSync(EGRESS) ? fs.readFileSync(EGRESS, 'utf8') : '');
    return { total: lists[0].length + lists[1].length, count: mine[0].length + mine[1].length };
  }
  if (save) save([a, b]);
  const problems = [];
  if (process.platform === 'win32' && ![a, b].every((x) => access.recorded(x.recording))) problems.push('who may open the files left was not recorded');
  const { differences, refused } = differencesOf(cli, a.recording, b.recording, base.plugin, head.plugin);
  for (const [side, { recording }] of [['production', a], ['under test', b]]) problems.push(...[...cli.problemsOf(recording), ...stopsOf(recording)].map((p) => `${side} ${p}`));
  // Refused renamings: their raw differences are in `differences` already, so they are red by themselves; this says why there are so many.
  const notes = refused.map((r) => `${r.scenario}: ids could not be renamed one to one (${r.reason})`);
  const refusedIn = complete ? path.join(path.dirname(parts), 'egress.jsonl') : EGRESS;
  const refusedLines = fs.existsSync(refusedIn) ? fs.readFileSync(refusedIn, 'utf8').split('\n').filter(Boolean) : [];
  if (refusedLines.length) problems.push(`a connection off this machine was refused: ${[...new Set(refusedLines)].join(' ').slice(0, 800)}`);
  return { differences, problems, notes, ran: Object.keys(a.recording.scenarios), recordings: [a.recording, b.recording] };
}

/** `versions`: those of this checkout, unless a test gives its own. */
async function main(argv, { versions = setup.versions } = {}) {
  const o = setup.options(argv, { valued: ['head', 'plugin', 'match', 'jobs', 'resume', 'shard', 'out'], switches: ['complete', 'suite'] });
  const v = versions({ head: o.head });
  const cli = v.helper('cli-differential');
  const plugins = o.plugin && o.plugin !== 'both' ? [o.plugin] : ['model-apps', 'pcf'];
  if (plugins.some((p) => !['model-apps', 'pcf'].includes(p))) throw new setup.Unusable('--plugin is model-apps, pcf or both');
  const suite = cli.SCENARIOS.filter((s) => !NOT_RUN.some((name) => s.command.script === `${name}.js`));
  if (!o.complete && access.account() !== 'user') throw new setup.Unusable('run this as an ordinary user, not as the built-in Administrator (as-user.ps1)');
  const jobs = Number(o.jobs || 8);
  const shard = setup.shardOf(o.shard);
  if (shard && plugins.length !== 1) throw new setup.Unusable('--shard takes one plugin at a time');
  const started = Date.now();
  const out = o.resume || o.out ? path.resolve(o.resume || o.out) : setup.outFolder('surface', v.T);
  if (!o.out && !path.basename(out).includes(v.T.commit.slice(0, 9))) throw new setup.Unusable(`${out} is not a run of ${v.T.commit}`);
  const all = { differences: [], problems: [], notes: [], uncovered: [], ids: [] };
  let chosen = 0;

  for (const which of plugins) {
    const side = (t) => ({ plugin: which === 'pcf' ? t.pcf : t.plugin, fixtures: path.join(v.T.pcf, 'scripts', 'tests', 'fixtures'), label: t.label, commit: t.commit });
    const [base, head] = [side(v.P), side(v.T)];
    progress(`${which}: reading what each version accepts`);
    const [invP, invT] = [await inventory(base.plugin, which, { jobs }), await inventory(head.plugin, which, { jobs })];
    setup.writeJson(path.join(out, `${which}-inventory.json`), { P: invP, T: invT });
    all.differences.push(...inventoryDifferences(which, invP, invT));
    all.ids.push(`${which}-inventory`);

    const hooks = [...new Set([...invP.hooks, ...invT.hooks])];
    // --suite: the suite's own scenarios alone.
    const make = (plugin, tree) => {
      if (o.suite) return suite;
      const list = [...(which === 'model-apps' ? [...suite, ...gapScenarios(cli)] : []), ...workingScenarios(cli, which, tree), ...hookScenarios(which, plugin, hooks)];
      const twice = list.find((s, i) => list.findIndex((x) => x.id === s.id) !== i);
      if (twice) throw new Error(`two scenarios are named ${twice.id}`);
      return o.match ? list.filter((s) => s.id.includes(o.match)) : list;
    };
    const scenarios = make(head.plugin, head);
    chosen += scenarios.length;
    if (!scenarios.length) continue;
    progress(`${which}: ${scenarios.length} scenarios on two versions, ${jobs} at a time`);
    const kept = `${which}-recordings.json`;
    // Written before anything is compared: a recording takes long, a comparison can be made again.
    const save = (sides) => { fs.writeFileSync(path.join(out, kept), JSON.stringify({ of: { P: v.P.commit, T: v.T.commit }, sides })); };
    const result = await compareTrees(cli, base, head, make, { jobs, save, parts: path.join(out, `${which}-parts`), shard, complete: Boolean(o.complete) });
    if (shard) { setup.writeShard(out, which === 'pcf' ? 'pcf' : 'surface', shard, v, result); say(`part ${shard.index} of ${shard.of}: ${result.count} of ${result.total} recordings; ${out}`); return 0; }
    all.differences.push(...result.differences);
    all.problems.push(...result.problems.map((p) => `${which} ${p}`));
    all.notes.push(...result.notes);
    all.ids.push(...result.ran);
    // The suite's scenarios of a whole app name their command by what it is (apply, verify), and each script has one of its own besides.
    if (!o.match && !o.suite) all.uncovered.push(...new Set([...Object.keys(invP.scripts), ...Object.keys(invT.scripts)].filter((name) => !NOT_RUN.includes(name) && !scenarios.some((s) => s.command.script === `${name}.js`)).map((name) => `${which} ${name}.js`)));
  }

  // One plugin may have none that --match names; with none in any, nothing was recorded, and that is no comparison without a difference.
  if (!chosen) throw new setup.Unusable(`no scenario of ${plugins.join(' or ')} has "${o.match}" in its name, so nothing was compared`);

  const { problems: listProblems, verdict } = judged(cli, all.differences, entriesHere(cli), [...new Set(all.ids)], { whole: o.match || o.suite ? [] : plugins });
  setup.writeJson(path.join(out, 'surface.json'), { ...setup.binding(v), plugins, seconds: Math.round((Date.now() - started) / 1000), ids: all.ids, ...all, listProblems, verdict });
  fs.writeFileSync(path.join(out, 'rows.txt'), rowsFor(verdict.unexplained));
  cli.report(all.differences, verdict, say);
  for (const e of [...verdict.stale, ...verdict.overBroad]) say(`  ${e.id} is the row ${e.row}`);
  for (const p of listProblems) say(`REVIEWED LIST ${p}`);
  for (const p of all.problems) say(`PROBLEM ${p}`);
  for (const p of all.uncovered) say(`NOT RUN ${p}`);
  for (const n of all.notes) say(`note ${n}`);
  const red = verdict.unexplained.length + verdict.ambiguous.length + verdict.stale.length + verdict.overBroad.length + listProblems.length + all.uncovered.length;
  say(`\n${all.ids.length} scenarios and inventories, ${all.differences.length} differences, ${verdict.explained.length} reviewed, ${red} red, ${all.problems.length} problems; ${Math.round((Date.now() - started) / 1000)} s; ${out}`);
  return all.problems.length ? 2 : red ? 1 : 0;
}

if (require.main === module) setup.run(main);
module.exports = { compareTrees, main };
