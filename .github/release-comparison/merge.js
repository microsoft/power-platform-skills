'use strict';
// Puts the parts of a run that was made on several machines together, judges them as one run, and says the verdict.
//
//   node merge.js --head <commit> --parts <folder> --expect cross=12,surface=8,pcf=1 [--self-check]
//
// Each folder under --parts is what one part left (shard.json beside its cells or recordings), and one holds controls.json. NOTHING IS MADE UP FOR:
// a part that is not there, that is there twice, or that ran another version, another tool or another Node than the rest, or as
// the built-in Administrator, stops the run (exit 2), and so does a cell or a recording that no part holds, or that is another one than its file says (cross-version.js and surface.js
// --complete). The judgement is theirs, unchanged. The App Specs are judged here (spec-check.js), with the same two checkouts.
//
// A release is never compared with itself: plugins that are those of the released version are refused, but with --self-check, which takes nothing else and whose
// result says that it is no verdict on a release.
//
//   node merge.js --rejudge <folder>
//
// Judges again what a CI run's judge left (its artifact `judged`), with the rules and the reviewed lists of this checkout, so an entry can be tried
// without a new run. The controls are that run's. The verdict is written beside it, as verdict-again.json.
// Exit: 0 nothing red, 1 a red, 2 not complete.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const setup = require('./lib/setup.js');
const judge = require('./lib/judge.js');
const { titlesOf } = require('./controls.js');
const { tasksOf } = require('./cross-version.js');
const { makeCatalogue } = require('./lib/states.js');
const { specCheck, gapsOf } = require('./spec-check.js');
const { NEEDS_HELPER } = require('./surface.js');
const { judged, differencesOf } = require('./lib/compare.js');
const { newLeaksOf } = require('./lib/leak-sinks.js');
const { reviewed, rowsFor, windowsEntries } = require('./lib/lists.js');
const { say } = setup;
const LONGEST_MS = 15 * 60 * 1000;

// Red in every run on every version, each for a reason outside the plugins; anything else of these scenarios is a red like any other.
const KNOWN = [
  // npm is told it is offline; which folders it could not remove afterwards, and which package it asked for first, differs from run to run.
  { which: 'pcf', scenario: /^pcf-opt-pcf-(?:scaffold-install|ci-build-keep)$/, holds: (d) => (d.part === 'stderr' && /^npm (?:warn cleanup |error request to https:\/\/registry\.npmjs\.org\/)/.test(d.subject)) || (d.part === 'files' && d.change !== 'changed' && /^(?:app\/StarRating|tmp\/pcf-ci-[0-9a-f]+\/[\w-]+)\/node_modules(?:\/|$)/.test(d.subject) && /^created dir /.test(d.before || d.after)), why: 'what npm says of folders it could not remove' },
];
// smoke-eval starts builds of its own, which the fake does not reach; the guard refuses them on both versions.
const knownProblem = (p) => /^model-apps a connection off this machine was refused: /.test(p) && [...p.matchAll(/\{[^{}]*\}/g)].every((m) => { const e = JSON.parse(m[0]); return e.how === 'connect' && e.host === 'contoso.crm.dynamics.com' && /[\\/]scripts[\\/](?:build|teardown)-model-app\.js$/.test(e.script); });

/**
 * The scenarios that this machine could not decide: the version under test asked its PowerShell helper and gave up on it. On a machine where PowerShell
 * answers in time each ends 0. They are named, with what is red in them, and are to be run again: surface.js --match private-recovers.
 */
function undecidedIn(dir) {
  const at = path.join(dir, 'model-apps-parts', 'head');
  if (!fs.existsSync(at)) return [];
  return fs.readdirSync(at).map((n) => n.slice(0, -5)).filter((id) => NEEDS_HELPER.test(id)).filter((id) => {
    const x = setup.readJson(path.join(at, `${id}.json`)).recording;
    const asked = x.spawns.findLastIndex((s) => /powershell\.exe .*did not end$/.test(s));
    // Given up on: nothing was read back after the last time it was asked.
    return x.exit === 1 && asked >= 0 && !x.spawns.slice(asked + 1).some((s) => /cacls\.exe/.test(s));
  });
}

const cellsOf = (cells) => Object.fromEntries(cells.map((c) => [c.cell, [c.result, c.verdict, c.reviewed ? 'reviewed' : c.sameInProduction ? 'same in production' : '', c.stopped || null]]));

/** The verdict of three finished runs (their folders), the controls and the App Specs. */
function verdictOf({ cross, surface, pcf, controls }, specs, expected, mode) {
  const cells = setup.readJson(path.join(cross, 'summary.json'));
  const of = (dir, which) => seenOf(setup.readJson(path.join(dir, 'surface.json')), which, which === 'surface' ? undecidedIn(dir) : []);
  return { mode, versions: cells.versions, expected, specs, controls: setup.readJson(path.join(controls, 'controls.json')).outcomes, cells: cellsOf(cells.cells), cellProblems: cells.problems, surface: of(surface, 'surface'), pcf: of(pcf, 'pcf') };
}

/** The verdict of one plugin's surface run. */
function seenOf(s, which, undecided) {
  const open = (id) => undecided.includes(id);
  s.verdict.unexplained = s.verdict.unexplained.filter((d) => !open(d.scenario));
  for (const kind of ['ambiguous', 'stale', 'overBroad']) s.verdict[kind] = s.verdict[kind].filter((x) => !open(x.scenario));
  const known = s.verdict.unexplained.filter((d) => KNOWN.some((k) => k.which === which && k.scenario.test(d.scenario) && k.holds(d)));
  const line = (d) => `${d.scenario} ${d.part} ${d.change} ${String(d.subject).slice(0, 300)}`;
  return {
    undecided, scenarios: s.ids.length, reviewed: s.verdict.explained.length, unexplained: s.verdict.unexplained.filter((d) => !known.includes(d)).map(line).sort(), known: known.length,
    other: [...s.verdict.ambiguous.map((x) => `ambiguous ${line(x)}`), ...s.verdict.stale.map((x) => `stale in ${x.scenario}: ${x.row}`), ...s.verdict.overBroad.map((x) => `over-broad in ${x.scenario}: ${x.row}`), ...s.listProblems, ...s.leaks.map((x) => `comes out, and not of the released version: ${x}`), ...s.uncovered, ...s.documented, ...s.problems.filter((p) => !knownProblem(p))].sort(),
    knownProblems: s.problems.filter(knownProblem).length,
  };
}

// A cell the version under test has a part in: as the reader, as the writer, or as a leg of a relay.
const involved = (cell) => /^(?:relay )?\S*T/.test(cell);

/** Every red of a verdict, a line each. What was expected and is not there is red: a check that did nothing found nothing wrong. */
function redsOf({ expected, cells = {}, cellProblems = [], controls = {}, specs, ...plugins }) {
  const reds = cellProblems.map((p) => `cells: ${p}`);
  for (const group of new Set([...Object.keys(expected.controls), ...Object.keys(controls)])) {
    for (const title of new Set([...(expected.controls[group] || []), ...Object.keys(controls[group] || {})])) {
      const outcome = (expected.controls[group] || []).includes(title) ? (controls[group] || {})[title] || 'not there' : 'not a control of this tool';
      if (outcome !== 'held') reds.push(`control ${group}: ${title}: ${outcome}`);
    }
  }
  for (const cell of new Set([...expected.cells, ...Object.keys(cells)])) {
    const [result, verdict, why, stopped] = cells[cell] || [];
    if (!result || !expected.cells.includes(cell)) reds.push(`cell ${cell}: ${result ? 'is not expected' : 'not there'}`);
    else if (result === 'INVALID' || (involved(cell) && verdict !== 'ok' && !why)) reds.push(`cell ${cell}: ${stopped ? `${stopped.toUpperCase()}, no refusal` : result === 'REFUSES' ? 'refuses cleanly' : result}, and not in the released version`);
  }
  reds.push(...gapsOf(specs).map((x) => `specs: ${x}`), ...((specs || {}).red || []).map((x) => `specs refused now: ${x}`), ...((specs || {}).problems || []).map((x) => `specs: ${x}`));
  for (const which of ['surface', 'pcf']) {
    const s = { scenarios: 0, unexplained: [], other: [], undecided: [], ...plugins[which] };
    // One recording of each scenario on each version, and the inventory.
    if (!(s.scenarios >= expected[which] / 2 + 1 && expected[which] > 0)) reds.push(`${which}: ${s.scenarios} scenarios and inventories of ${expected[which]} recordings`);
    reds.push(...s.unexplained.map((x) => `${which} not reviewed: ${x}`), ...s.other.map((x) => `${which}: ${x}`), ...s.undecided.map((x) => `NOT DECIDED HERE ${x}: PowerShell did not answer the plugin in time on this machine; run it elsewhere`));
  }
  return reds;
}

function report(v) {
  // What was compared, by content: a commit with the same two folder ids holds the same plugins, whatever its own id (git rev-parse <commit>:plugins/model-apps).
  for (const [name, x] of [['UNDER TEST', v.versions.T], ['RELEASED', v.versions.P]]) say(`${name} ${x.version} with PCF ${x.pcf}, commit ${x.commit}, plugins/model-apps ${x.plugin}, plugins/pcf ${x.pcfTree}`);
  const reds = redsOf(v);
  say(`CONTROLS ${Object.values(v.expected.controls).flat().length}, ${reds.filter((r) => r.startsWith('control ')).length} missed or not there`);
  for (const [what, name] of [['opened by the version under test', /^\w>T /], ['its states opened by the released version', /^T>P /], ['relays with it', /^relay \S*T/]]) {
    const mine = Object.entries(v.cells).filter(([cell]) => name.test(cell)).map(([, x]) => x);
    const count = (truth) => mine.filter(truth).length;
    say(`CELLS ${what} ${mine.length}: ${count(([r]) => r === 'WORKS')} work, ${count(([r]) => r === 'REFUSES')} refuse cleanly, ${count(([r, , , s]) => r === 'FAILS' && !s)} fail, ${count(([, , , s]) => s === 'crashed')} crash, ${count(([, , , s]) => s === 'timed out')} time out, ${count(([r]) => r === 'INVALID')} invalid; ${count(([, , why]) => why === 'same in production')} of them as the released version does`);
  }
  say(`SPECS ${v.specs.count} (${v.specs.digest}) by ${Object.keys(v.specs.judged).length} judges: ${v.specs.red.length} groups refused now, ${v.specs.explained} explained`);
  for (const which of ['surface', 'pcf']) say(`${which.toUpperCase()} ${v[which].scenarios} recorded scenarios and inventories: ${v[which].reviewed} differences reviewed, ${v[which].unexplained.length} not, ${v[which].known} known, ${v[which].other.length} other`);
  for (const r of reds.slice(0, 80)) say(`RED ${r.slice(0, 400)}`);
  if (reds.length > 80) say(`... ${reds.length - 80} more`);
  say(`\n${reds.length ? `${reds.length} red` : 'Nothing red.'}${v.mode === 'release' ? '' : ' SELF-CHECK of the released version beside itself: this is no verdict on a release.'}`);
  return reds.length ? 1 : 0;
}

/** What this run can say: a verdict on a release, or that the tool finds nothing where there is nothing. */
function modeOf({ P, T }, selfCheck) {
  const same = P.pluginTreeId === T.pluginTreeId && P.pcfTreeId === T.pcfTreeId;
  if (same && !selfCheck) throw new setup.Unusable(`both plugins of ${T.commit} are those of the released version, and a release is not compared with itself (--self-check does, and is no release verdict)`);
  if (!same && selfCheck) throw new setup.Unusable(`${T.commit} has other plugins than the released version: that is no self-check`);
  return same ? 'self-check' : 'release';
}

async function main(argv) {
  const o = setup.options(argv, { valued: ['head', 'parts', 'expect', 'rejudge'], switches: ['self-check'] });
  if (o.rejudge) return rejudge(o.rejudge);
  const v = setup.versions({ head: o.head });
  const mode = modeOf(v, o['self-check']);
  const facts = (s) => JSON.stringify([s.node, s.platform, s.tool, s.versions]);
  const here = facts(setup.binding(v));
  const folders = fs.readdirSync(o.parts).map((name) => path.join(o.parts, name)).filter((at) => fs.statSync(at).isDirectory());
  const parts = folders.filter((at) => fs.existsSync(path.join(at, 'shard.json'))).map((at) => ({ at, ...setup.readJson(path.join(at, 'shard.json')) }));
  const wrong = [];
  for (const p of parts) if (p.account !== 'user') wrong.push(`${path.basename(p.at)} was made as the built-in Administrator`);
  for (const p of parts) if (facts(p) !== here) wrong.push(`${path.basename(p.at)} ran another version, tool or Node than this job`);
  const expected = Object.fromEntries(o.expect.split(',').map((x) => { const [kind, n] = x.split('='); return [kind, Number(n)]; }));
  for (const [kind, of] of Object.entries(expected)) {
    const mine = parts.filter((p) => p.kind === kind);
    for (let i = 1; i <= of; i += 1) { const n = mine.filter((p) => p.index === i && p.of === of).length; if (n !== 1) wrong.push(`${kind} part ${i} of ${of} is there ${n} times`); }
    const totals = [...new Set(mine.map((p) => p.total))];
    const sum = mine.reduce((n, p) => n + p.count, 0);
    if (totals.length !== 1 || sum !== totals[0]) wrong.push(`${kind}: the parts hold ${sum} of ${totals.join(' or ')}`);
  }
  for (const p of parts) if (!expected[p.kind]) wrong.push(`${path.basename(p.at)} is a part of ${p.kind}, which was not expected`);
  const controls = folders.filter((at) => fs.existsSync(path.join(at, 'controls.json')));
  if (controls.length !== 1) wrong.push(`the controls are there ${controls.length} times`);
  else if (facts(setup.readJson(path.join(controls[0], 'controls.json'))) !== here) wrong.push('the controls ran another version, tool or Node than this job');
  if (wrong.length) { for (const w of wrong) say(`NOT COMPLETE ${w}`); return 2; }

  const short = v.T.commit.slice(0, 9);
  const run = (kind) => {
    const out = path.join(setup.OUT, `${kind}-${short}-merged`);
    fs.rmSync(out, { recursive: true, force: true });
    for (const p of parts.filter((x) => x.kind === kind)) {
      // A file two parts hold is refused, not written over.
      fs.cpSync(p.at, out, { recursive: true, force: false, errorOnExist: true, filter: (from) => !/(?:shard\.json|egress\.jsonl)$/.test(from) });
      const refused = path.join(p.at, 'egress.jsonl');
      if (fs.existsSync(refused)) fs.appendFileSync(path.join(out, 'egress.jsonl'), fs.readFileSync(refused));
    }
    const args = kind === 'cross' ? ['cross-version.js'] : ['surface.js', '--plugin', kind === 'pcf' ? 'pcf' : 'model-apps'];
    const r = spawnSync(process.execPath, [path.join(__dirname, args[0]), ...args.slice(1), '--head', v.T.commit, '--complete', '--resume', out], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, timeout: LONGEST_MS, killSignal: 'SIGKILL' });
    fs.writeFileSync(path.join(out, 'judged.log'), r.stdout + r.stderr);
    if (!fs.existsSync(path.join(out, kind === 'cross' ? 'summary.json' : 'surface.json')) || ![0, 1, 2].includes(r.status)) { say(`NOT COMPLETE ${kind}: ${r.error && r.error.code === 'ETIMEDOUT' ? `not judged in ${LONGEST_MS / 60000} minutes` : `exit ${r.status}`}: ${(r.stderr || r.stdout).trim().split('\n').slice(-6).join(' ').slice(0, 1500)}`); return null; }
    return out;
  };
  const dirs = { cross: run('cross'), surface: run('surface'), pcf: run('pcf'), controls: controls[0] };
  if (Object.values(dirs).some((d) => !d)) return 2;
  const recordings = (kind) => parts.find((p) => p.kind === kind).total;
  const wanted = { cells: tasksOf(v, makeCatalogue(v)).map((t) => t.cell), controls: titlesOf(v), surface: recordings('surface'), pcf: recordings('pcf') };
  const at = path.join(setup.OUT, `specs-${short}-merged`);
  fs.mkdirSync(at, { recursive: true });
  const specs = await specCheck({ base: v.P.plugin, head: v.T.plugin, out: at, say: () => {} });
  const verdict = verdictOf(dirs, specs, wanted, mode);
  setup.writeJson(path.join(setup.OUT, 'verdict.json'), verdict);
  return report(verdict);
}

async function rejudge(dir) {
  const verdict = setup.readJson(path.join(dir, 'verdict.json'));
  const v = setup.versions({ head: verdict.versions.T.commit });
  if (v.P.commit !== verdict.versions.P.commit) throw new setup.Unusable(`${dir} compares with ${verdict.versions.P.commit}, which is not the released version of this checkout`);
  const cli = v.helper('cli-differential');
  const of = (kind) => {
    const at = fs.readdirSync(dir).filter((name) => name.startsWith(`${kind}-`) && name.endsWith('-merged'));
    if (at.length !== 1) throw new setup.Unusable(`${dir} holds ${at.length} runs of ${kind}`);
    return path.join(dir, at[0]);
  };
  verdict.specs = await specCheck({ out: of('specs'), say: () => {}, again: true });
  const { cells } = setup.readJson(path.join(of('cross'), 'summary.json'));
  const again = judge.applyReviewed(cells.map(({ reviewed: was, ...c }) => c), reviewed('cells').entries, new Set(cells.map((c) => c.cell)), { whole: true });
  Object.assign(verdict, { cells: cellsOf(again.cells), cellProblems: again.problems });
  for (const which of ['surface', 'pcf']) {
    const s = setup.readJson(path.join(of(which), 'surface.json'));
    // Compared again from its recordings; what each version accepts was not recorded as a scenario and is taken as it was found.
    const [name, side] = which === 'pcf' ? ['pcf', 'pcf'] : ['model-apps', 'plugin'];
    const [a, b] = setup.readJson(path.join(of(which), `${name}-recordings.json`)).sides.map((x) => x.recording);
    for (const id of new Set([...Object.keys(a.scenarios), ...Object.keys(b.scenarios)])) { if (!s.ids.includes(id)) { delete a.scenarios[id]; delete b.scenarios[id]; } else if (!cli.SCENARIOS.some((x) => x.id === id)) cli.SCENARIOS.push({ id }); }
    s.leaks = newLeaksOf(a, b);
    s.differences = [...s.differences.filter((d) => d.scenario === `${name}-inventory`), ...differencesOf(cli, a, b, v.P[side], v.T[side]).differences];
    const { problems: listProblems, verdict: found } = judged(cli, s.differences, windowsEntries(), [...new Set(s.ids)], { whole: s.plugins });
    fs.writeFileSync(path.join(of(which), 'rows-again.txt'), rowsFor(found.unexplained));
    verdict[which] = seenOf({ ...s, listProblems, verdict: found }, which, verdict[which].undecided);
  }
  setup.writeJson(path.join(dir, 'verdict-again.json'), verdict);
  return report(verdict);
}

if (require.main === module) setup.run(main);
module.exports = { redsOf, modeOf, KNOWN };
