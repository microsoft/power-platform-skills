'use strict';
// Sample rows, and other work that stops part way, on the released version and on the one under test: what a maker sees, and what is on the service afterwards.
//
//   node rows.js --head <commit> [--match rows-late] [--jobs 6]
//
// Each scenario (lib/row-scenarios.js) is run whole by each version, on a service and in a folder of its own. After every command three things are kept: its exit
// code, the lines it said (`says`), and what the service holds (`server`, each row with every value a fixture gives it; for a page `page`, for a solution
// `solution`); of one that ended badly also whether it had written by then (`wrote`), and of a fault the step plans whether it met it (`met`). Where the two versions have not the
// same, a person says why in reviewed/rows.json; without a reason it is red.
//
// RED ALWAYS, whatever a list says, in the version under test (`wrong`, lib/row-world.js): a sample row added twice, one that was there and is gone or changed,
// one under another row or with another value than the App Spec says, one that is not there and nothing said of it, a write of a command that says it wrote nothing,
// another person's page written over unasked, a planned fault that was not met, and a crash or a hang.
// A scenario counts as run when each version gave exactly its commands, in their order.
// Exit: 0 no red, 1 a red or a list that no longer fits, 2 a scenario could not be made.
const fs = require('node:fs');
const path = require('node:path');
const setup = require('./lib/setup.js');
const { runChain } = require('./lib/chain.js');
const { rowScenarios } = require('./lib/row-scenarios.js');
const { crashed, withoutIds } = require('./lib/judge.js');
const { reviewed, isReason } = require('./lib/lists.js');

const { say, progress } = setup;
const PARTS = ['exit', 'says', 'wrote', 'met', 'server', 'page', 'solution'];
/** The commands of every scenario, in their order: scenario id -> command ids. */
const catalogue = () => new Map(rowScenarios().map((s) => [s.id, s.steps({}, {}).map((step) => step.id)]));

// A step of the build's list: "  [17/24] ⊘ 2 record(s) -> contoso_entry (exists — reuse)". Only what it says of rows is kept; surface.js holds the rest.
const PROGRESS = /^\s*(?:\[\d+\/\d+\]|▶|▸)/;
/** What a command said, line by line, without what two runs of one version do not share: ids, folders, times. */
function saysOf({ stdout, stderr }) {
  const plain = (text) => withoutIds(text).replace(/[A-Za-z]:\\\S*?[\\/]mem-chain-[\w-]+|\/\S*?\/mem-chain-[\w-]+/g, '<folder>').replace(/\b\d{4}-\d\d-\d\dT[\d:.]+Z\b/g, '<time>').replace(/\s+$/, '');
  const said = stderr.split('\n').map(plain).filter((line) => line.trim() && (!PROGRESS.test(line) || line.includes('record(s)'))).map((line) => line.trim().replace(/^\[\d+\/\d+\] /, ''));
  let answer = null;
  try { answer = JSON.parse(stdout); } catch { /* no JSON: its lines are taken as they are */ }
  if (!answer || typeof answer !== 'object') return [...said, ...stdout.split('\n').map(plain).filter((line) => line.trim())];
  // Of a build's answer the verdict and how many rows of each table it counts; what it made is in the lines above and on the service.
  const { created, ...rest } = answer;
  const counted = created && created.records ? { records: Object.fromEntries(Object.entries(created.records).map(([name, ids]) => [name, Array.isArray(ids) ? ids.length : ids])) } : {};
  return [...said, plain(JSON.stringify({ ...rest, ...counted }))];
}

/** One scenario by one version. `steps`: how its steps are changed first (controls.js). */
async function record(v, scenario, tree, { label = tree.label, steps = (all) => all } = {}) {
  let chain;
  try { chain = await runChain(v, { id: `rows-${label}-${scenario.id}`, steps: steps(scenario.steps(tree, v.P)) }); } catch (error) { chain = { steps: [], problems: [`the harness failed: ${String((error && error.stack) || error).slice(0, 1500)}`] }; }
  return {
    id: scenario.id, label, problems: chain.problems,
    steps: chain.steps.map((s) => ({ id: s.id, argv: s.argv.map((x) => withoutIds(x)), ms: s.ms, exit: s.exit, stopped: (crashed(s) || [null, null])[1], says: saysOf(s), ...s.facts, inserts: s.writes.filter((w) => /CreateMultiple$/.test(w.where)).map((w) => `${w.where.replace(/^.*\/(\w+)\/[^/]*$/, '$1')} -> ${w.status || 'no answer'}`) })),
  };
}

/** The lines of `a` that `b` does not have, each as often as it is there more. */
function onlyIn(a, b) {
  const left = [...b];
  return a.filter((line) => { const at = left.indexOf(line); if (at >= 0) left.splice(at, 1); return at < 0; });
}
/**
 * What the two versions have otherwise, a line each: { at: "<scenario>/<step>", part, released, tested }, null on the side that does not have the line. Lines that
 * are the same and stand in another order are one difference, with all of them.
 */
function differencesOf(released, tested) {
  const out = [];
  const steps = (r) => new Map(r.steps.map((s) => [s.id, s]));
  const [a, b] = [steps(released), steps(tested)];
  for (const id of new Set([...a.keys(), ...b.keys()])) for (const part of PARTS) {
    const at = `${tested.id}/${id}`;
    const [was, is] = [a, b].map((side) => { const s = side.get(id); return s && s[part] !== undefined ? s[part] : null; });
    if (JSON.stringify(was) === JSON.stringify(is)) continue;
    if (!Array.isArray(was) || !Array.isArray(is)) { out.push({ at, part, released: was, tested: is }); continue; }
    const [gone, more] = [onlyIn(was, is), onlyIn(is, was)];
    out.push(...gone.map((line) => ({ at, part, released: line, tested: null })), ...more.map((line) => ({ at, part, released: null, tested: line })));
    if (!gone.length && !more.length) out.push({ at, part, released: was, tested: is });
  }
  return out;
}

/**
 * The verdict of recorded scenarios: `runs` is [{ id, released, tested }], each a record. `whole`: every scenario ran, so an entry about another one is said.
 * An entry holds for exactly the two values it names, at the places it names, and for one difference a place: [reason, ["<scenario>/<step>", …], part, released, tested].
 * One that is there twice needs its place twice. `commands`: what each scenario has to have run (catalogue).
 */
function verdictOf(runs, { reasons = {}, rows = [] }, { whole = true, commands = catalogue() } = {}) {
  const problemsOf = (id, r) => {
    if (!r) return [`${id} was not recorded on both versions`];
    const [ran, has] = [r.steps.map((s) => s.id).join(', '), (commands.get(id) || []).join(', ')];
    return [...r.problems, ...(has && ran === has ? [] : [`its commands were "${ran}", and the scenario has "${has}"`])].map((p) => `${r.label} ${id}: ${p}`);
  };
  const invalid = [...runs.flatMap(({ id, released, tested }) => [released, tested].flatMap((r) => problemsOf(id, r))), ...(whole ? [...commands.keys()].filter((id) => !runs.some((r) => r.id === id)).map((id) => `${id} did not run`) : [])];
  const measured = runs.filter((r) => !problemsOf(r.id, r.released).length && !problemsOf(r.id, r.tested).length);
  const never = measured.flatMap(({ id, released, tested }) => [
    ...tested.steps.flatMap((s) => s.wrong.map((w) => `${id}/${s.id}: ${w}`)),
    ...[released, tested].flatMap((r) => r.steps.filter((s) => s.stopped).map((s) => `${r.label} ${id}/${s.id}: ${s.stopped}`)),
  ]);
  const differences = measured.flatMap(({ released, tested }) => differencesOf(released, tested));
  const key = (at, part, was, is) => JSON.stringify([at, part, was, is]);
  const keyOf = (d) => key(d.at, d.part, d.released, d.tested);
  const entries = rows.flatMap(([reason, places, part, was, is]) => places.map((at) => ({ reason, at, part, key: key(at, part, was, is) })));
  // Each difference takes one entry of its key, and no entry explains two.
  const open = new Map();
  for (const e of entries) open.set(e.key, [...(open.get(e.key) || []), e]);
  const unexplained = differences.filter((d) => !(open.get(keyOf(d)) || []).shift());
  const left = [...open.values()].flat();
  const ran = new Set(measured.map((r) => r.id));
  const problems = [
    ...[...new Set(rows.map(([reason]) => reason))].filter((name) => !isReason((reasons[name] || {}).why)).map((name) => `a row has no reason: ${name}`),
    ...Object.keys(reasons).filter((name) => !rows.some((row) => row[0] === name)).map((name) => `the reason ${name} is used by no row`),
    ...left.filter((e) => ran.has(e.at.split('/')[0]) || whole).map((e) => `${e.reason} explains nothing: ${e.key}`),
    ...entries.filter((e, i) => entries.findIndex((other) => other.key === e.key && other.reason !== e.reason) > i).map((e) => `${e.reason} explains what another row does: ${e.key}`),
  ];
  // One row for one value, wherever it is, for a person to give it its reason in place of "?". `was`: the reasons these places had for this part.
  const offered = new Map();
  for (const d of unexplained) {
    const one = JSON.stringify([d.part, d.released, d.tested]);
    if (!offered.has(one)) offered.set(one, { row: ['?', [], d.part, d.released, d.tested], was: [] });
    const { row, was } = offered.get(one);
    row[1].push(d.at);
    for (const e of entries) if (e.at === d.at && e.part === d.part && !was.includes(e.reason)) was.push(e.reason);
  }
  return { invalid, never, explained: differences.length - unexplained.length, unexplained, problems, offered: [...offered.values()] };
}
const told = (value) => (Array.isArray(value) ? value.join(' / ') : String(value));
const redsOf = (verdict) => [
  ...verdict.never.map((x) => `never right: ${x}`),
  ...verdict.offered.map(({ row: [, places, part, was, is] }) => `not reviewed: ${part} of ${places.join(', ')}: ${was === null ? `now: ${told(is)}` : is === null ? `no longer: ${told(was)}` : `${told(was)} became ${told(is)}`}`),
  ...verdict.problems.map((p) => `list: ${p}`),
];

/** The recordings a run left, by scenario. */
function recordedIn(dir) {
  const files = fs.existsSync(path.join(dir, 'rows')) ? fs.readdirSync(path.join(dir, 'rows')) : [];
  const all = files.map((name) => setup.readJson(path.join(dir, 'rows', name)));
  const of = (label) => new Map(all.filter((r) => r.label === label).map((r) => [r.id, r]));
  const [P, T] = [of('P'), of('T')];
  return { files, run: (id) => ({ id, released: P.get(id), tested: T.get(id) }) };
}

function report(verdict, runs, { out, seconds }) {
  for (const x of verdict.invalid) say(`PROBLEM ${x.slice(0, 1200)}`);
  for (const x of redsOf(verdict)) say(`RED ${x.slice(0, 1200)}`);
  fs.writeFileSync(path.join(out, 'rows-rows.txt'), verdict.offered.map(({ row, was }) => `    ${JSON.stringify(row)},${was.length ? `   <- the reasons here were ${was.join(', ')}` : ''}\n`).join(''));
  setup.writeJson(path.join(out, 'rows.json'), { ...verdict, scenarios: runs.map((r) => r.id), seconds });
  say(`\n${runs.length} scenarios on two versions: ${verdict.explained} differences reviewed, ${redsOf(verdict).length} red, ${verdict.invalid.length} problems; ${seconds} s; ${out}`);
  return verdict.invalid.length ? 2 : redsOf(verdict).length ? 1 : 0;
}

async function main(argv) {
  const o = setup.options(argv, { valued: ['head', 'match', 'jobs', 'resume', 'shard', 'out'], switches: ['complete'] });
  const v = setup.versions({ head: o.head });
  const all = rowScenarios();
  const chosen = o.match ? all.filter((s) => s.id.includes(o.match)) : all;
  if (!chosen.length) throw new setup.Unusable(`no scenario has "${o.match}" in its name`);
  const started = Date.now();
  const out = o.resume || o.out ? path.resolve(o.resume || o.out) : setup.outFolder('rows', v.T);
  const tasks = chosen.flatMap((scenario) => ['P', 'T'].map((label) => ({ scenario, label })));
  const fileOf = ({ scenario, label }) => path.join(out, 'rows', `${label}-${scenario.id}.json`);
  const shard = setup.shardOf(o.shard);
  const mine = shard ? tasks.filter((t, k) => shard.has(k)) : tasks;
  if (!o.complete) {
    progress(`${mine.length} runs, ${o.jobs || 6} at a time`);
    let done = 0;
    await setup.pool(mine.map((t) => async () => { const r = await record(v, t.scenario, v[t.label]); setup.writeJson(fileOf(t), r); done += 1; progress(`[${done}/${mine.length}] ${t.label} ${t.scenario.id}: ${r.problems.length ? `PROBLEM ${r.problems[0].slice(0, 160)}` : r.steps.map((s) => s.exit).join(' ')}`); }), Number(o.jobs || 6));
  }
  if (shard) { setup.writeShard(out, 'rows', shard, v, { total: tasks.length, count: mine.length }); say(`part ${shard.index} of ${shard.of}: ${mine.length} of ${tasks.length} runs; ${out}`); return 0; }
  const { files, run } = recordedIn(out);
  const others = files.filter((name) => !tasks.some((t) => path.basename(fileOf(t)) === name));
  if (o.complete && others.length) throw new setup.Unusable(`not runs of this comparison: ${others.slice(0, 12).join(', ')}`);
  const runs = chosen.map((s) => run(s.id));
  return report(verdictOf(runs, reviewed('rows'), { whole: !o.match }), runs, { out, seconds: Math.round((Date.now() - started) / 1000) });
}

if (require.main === module) setup.run(main);
module.exports = { catalogue, record, saysOf, differencesOf, verdictOf, redsOf, recordedIn };
