'use strict';
// Puts the parts of a run that was made on several machines together, judges them as one run, and says the verdict.
//
//   node merge.js --head <commit> --parts <folder> --expect cross=6,surface=2,pcf=1,rows=1 [--self-check]
//
// Each folder under --parts is what one part left (shard.json beside its cells or recordings), and one holds controls.json. NOTHING IS MADE UP FOR:
// a part that is not there, that is there twice, or that ran another version, another tool or another Node than the rest, or as
// the built-in Administrator, stops the run (exit 2), and so does a cell or a recording that no part holds, or that is another one than its file says (--complete of
// cross-version.js, surface.js and rows.js). The judgement is theirs, unchanged. The App Specs are judged here (spec-check.js), with the same two checkouts.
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
const rowsCheck = require('./rows.js');
const { specCheck, gapsOf } = require('./spec-check.js');
const { judged, differencesOf } = require('./lib/compare.js');
const { reviewed, rowsFor, windowsEntries } = require('./lib/lists.js');
const { say } = setup;
const LONGEST_MS = 15 * 60 * 1000;

const cellsOf = (cells) => Object.fromEntries(cells.map((c) => [c.cell, judge.told(c)]));

/** The verdict of four finished runs (their folders), the controls and the App Specs. */
function verdictOf({ cross, surface, pcf, rows, controls }, specs, expected, mode) {
  const cells = setup.readJson(path.join(cross, 'summary.json'));
  const of = (dir) => seenOf(setup.readJson(path.join(dir, 'surface.json')));
  return { mode, versions: cells.versions, expected, specs, controls: setup.readJson(path.join(controls, 'controls.json')).outcomes, cells: cellsOf(cells.cells), cellProblems: cells.problems, surface: of(surface), pcf: of(pcf), rows: rowsSeen(setup.readJson(path.join(rows, 'rows.json'))) };
}

/** The verdict of the scenarios with sample rows. */
const rowsSeen = (r) => ({ scenarios: r.scenarios.length, reviewed: r.explained, red: [...r.invalid, ...rowsCheck.redsOf(r)] });

/** The verdict of one plugin's surface run. */
function seenOf(s) {
  const line = (d) => `${d.scenario} ${d.part} ${d.change} ${String(d.subject).slice(0, 300)}`;
  return {
    scenarios: s.ids.length, reviewed: s.verdict.explained.length, unexplained: s.verdict.unexplained.map(line).sort(),
    other: [...s.verdict.ambiguous.map((x) => `ambiguous ${line(x)}`), ...s.verdict.stale.map((x) => `stale in ${x.scenario}: ${x.row}`), ...s.verdict.overBroad.map((x) => `over-broad in ${x.scenario}: ${x.row}`), ...s.listProblems, ...s.uncovered.map((x) => `no scenario runs ${x}`), ...s.problems].sort(),
  };
}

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
    const is = cells[cell] || [];
    const red = is[0] && !expected.cells.includes(cell) ? 'is not expected' : judge.redOf(cell, is);
    if (red) reds.push(`cell ${cell}: ${red}`);
  }
  reds.push(...gapsOf(specs).map((x) => `specs: ${x}`), ...((specs || {}).red || []).map((x) => `specs refused now: ${x}`), ...((specs || {}).problems || []).map((x) => `specs: ${x}`));
  for (const which of ['surface', 'pcf']) {
    const s = { scenarios: 0, unexplained: [], other: [], ...plugins[which] };
    // One recording of each scenario on each version, and the inventory.
    if (!(s.scenarios >= expected[which] / 2 + 1 && expected[which] > 0)) reds.push(`${which}: ${s.scenarios} scenarios and inventories of ${expected[which]} recordings`);
    reds.push(...s.unexplained.map((x) => `${which} not reviewed: ${x}`), ...s.other.map((x) => `${which}: ${x}`));
  }
  const rows = { scenarios: 0, red: [], ...plugins.rows };
  if (!(rows.scenarios * 2 === expected.rows && expected.rows > 0)) reds.push(`rows: ${rows.scenarios} scenarios of ${expected.rows} runs`);
  reds.push(...rows.red.map((x) => `rows: ${x}`));
  return reds;
}

function report(v) {
  // What was compared, by content: a commit with the same two folder ids holds the same plugins, whatever its own id (git rev-parse <commit>:plugins/model-apps).
  for (const [name, x] of [['UNDER TEST', v.versions.T], ['RELEASED', v.versions.P]]) say(`${name} ${x.version} with PCF ${x.pcf}, commit ${x.commit}, plugins/model-apps ${x.plugin}, plugins/pcf ${x.pcfTree}`);
  const reds = redsOf(v);
  say(`CONTROLS ${Object.values(v.expected.controls).flat().length}, ${reds.filter((r) => r.startsWith('control ')).length} missed or not there`);
  for (const [what, name] of [['opened by the version under test', /^\w>T /], ['its states opened by the released version', /^T>P /], ['relays and round trips with it', /^(?:relay|trip) \S*T/]]) {
    const mine = Object.entries(v.cells).filter(([cell]) => name.test(cell)).map(([, x]) => x);
    const count = (truth) => mine.filter(truth).length;
    say(`CELLS ${what} ${mine.length}: ${count(([r]) => r === 'WORKS')} work, ${count(([r]) => r === 'REFUSES')} refuse cleanly, ${count(([r, , , s]) => r === 'FAILS' && !s)} fail, ${count(([, , , s]) => s === 'crashed')} crash, ${count(([, , , s]) => s === 'timed out')} time out, ${count(([r]) => r === 'INVALID')} invalid; ${count(([, , why]) => why === 'same in production')} of them as the released version does`);
  }
  say(`SPECS ${v.specs.count} (${v.specs.digest}) by ${Object.keys(v.specs.judged).length} judges: ${v.specs.red.length} groups refused now, ${v.specs.explained} explained, crashes both versions have: ${Object.entries(v.specs.crashesInBoth).map(([name, n]) => `${name} ${n}`).join(', ') || 'none'}`);
  for (const which of ['surface', 'pcf']) say(`${which.toUpperCase()} ${v[which].scenarios} recorded scenarios and inventories: ${v[which].reviewed} differences reviewed, ${v[which].unexplained.length} not, ${v[which].other.length} other`);
  say(`ROWS ${v.rows.scenarios} scenarios with sample rows, or that stop part way: ${v.rows.reviewed} differences reviewed, ${v.rows.red.length} red`);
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

/** Why these parts are not one whole run: { at, kind, index, of, total, count, account, node, platform, tool, versions } each. `here`: the same facts of this job. */
function partsProblems(parts, expected, here) {
  const wrong = parts.filter((p) => p.account !== 'user').map((p) => `${path.basename(p.at)} was made as the built-in Administrator`);
  wrong.push(...parts.filter((p) => factsOf(p) !== here).map((p) => `${path.basename(p.at)} ran another version, tool or Node than this job`), ...parts.filter((p) => !expected[p.kind]).map((p) => `${path.basename(p.at)} is a part of ${p.kind}, which was not expected`));
  for (const [kind, of] of Object.entries(expected)) {
    const mine = parts.filter((p) => p.kind === kind);
    for (let i = 1; i <= of; i += 1) { const n = mine.filter((p) => p.index === i && p.of === of).length; if (n !== 1) wrong.push(`${kind} part ${i} of ${of} is there ${n} times`); }
    const sum = mine.reduce((n, p) => n + p.count, 0);
    if (new Set(mine.map((p) => p.total)).size !== 1 || sum !== mine[0].total) wrong.push(`${kind}: the parts hold ${sum} of ${[...new Set(mine.map((p) => p.total))].join(' or ')}`);
  }
  return wrong;
}
const factsOf = (s) => JSON.stringify([s.node, s.platform, s.tool, s.versions]);

/** Puts the parts of one kind into `out`. Each part read what the versions accept, which must be the same in all; any other file is in one part only. */
function assemble(parts, out) {
  fs.rmSync(out, { recursive: true, force: true });
  for (const { at } of parts) {
    for (const entry of fs.readdirSync(at, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name !== 'shard.json')) {
      const from = path.join(entry.parentPath || entry.path, entry.name);
      const to = path.join(out, path.relative(at, from));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (entry.name === 'egress.jsonl') fs.appendFileSync(to, fs.readFileSync(from));
      else if (!fs.existsSync(to)) fs.copyFileSync(from, to);
      else if (!/-inventory\.json$/.test(entry.name)) throw new setup.Unusable(`NOT COMPLETE: ${path.relative(at, from)} is in two parts`);
      else if (!fs.readFileSync(from).equals(fs.readFileSync(to))) throw new setup.Unusable(`NOT COMPLETE: two parts read otherwise what a version accepts (${entry.name})`);
    }
  }
}

/** Has `script` judge the assembled run in `out`, whose result is the file `result` there. */
function judgeRun(out, script, args, result, longest = LONGEST_MS) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, timeout: longest, killSignal: 'SIGKILL' });
  fs.writeFileSync(path.join(out, 'judged.log'), r.stdout + r.stderr);
  if (r.error || ![0, 1, 2].includes(r.status) || !fs.existsSync(path.join(out, result))) throw new setup.Unusable(`NOT COMPLETE: ${path.basename(script)} ${r.error && r.error.code === 'ETIMEDOUT' ? `did not judge in ${longest / 60000} minutes` : `ended ${r.status}`}: ${(r.stderr || r.stdout).trim().split('\n').slice(-6).join(' ').slice(0, 1500)}`);
}

async function main(argv) {
  const o = setup.options(argv, { valued: ['head', 'parts', 'expect', 'rejudge'], switches: ['self-check'] });
  if (o.rejudge) return rejudge(o.rejudge);
  const v = setup.versions({ head: o.head });
  const mode = modeOf(v, o['self-check']);
  const here = factsOf(setup.binding(v));
  const folders = fs.readdirSync(o.parts).map((name) => path.join(o.parts, name)).filter((at) => fs.statSync(at).isDirectory());
  const parts = folders.filter((at) => fs.existsSync(path.join(at, 'shard.json'))).map((at) => ({ ...setup.readJson(path.join(at, 'shard.json')), at }));
  const wrong = partsProblems(parts, Object.fromEntries(o.expect.split(',').map((x) => { const [kind, n] = x.split('='); return [kind, Number(n)]; })), here);
  const controls = folders.filter((at) => fs.existsSync(path.join(at, 'controls.json')));
  if (controls.length !== 1) wrong.push(`the controls are there ${controls.length} times`);
  else if (factsOf(setup.readJson(path.join(controls[0], 'controls.json'))) !== here) wrong.push('the controls ran another version, tool or Node than this job');
  if (wrong.length) { for (const w of wrong) say(`NOT COMPLETE ${w}`); return 2; }

  const folder = (kind) => path.join(setup.OUT, `${kind}-${v.T.commit.slice(0, 9)}-merged`);
  for (const [kind, script, more, result] of [['cross', 'cross-version.js', [], 'summary.json'], ['surface', 'surface.js', ['--plugin', 'model-apps'], 'surface.json'], ['pcf', 'surface.js', ['--plugin', 'pcf'], 'surface.json'], ['rows', 'rows.js', [], 'rows.json']]) {
    assemble(parts.filter((p) => p.kind === kind), folder(kind));
    judgeRun(folder(kind), path.join(__dirname, script), [...more, '--head', v.T.commit, '--complete', '--resume', folder(kind)], result);
  }
  const recordings = (kind) => parts.find((p) => p.kind === kind).total;
  const wanted = { cells: tasksOf(v, makeCatalogue(v)).map((t) => t.cell), controls: titlesOf(v), surface: recordings('surface'), pcf: recordings('pcf'), rows: recordings('rows') };
  fs.mkdirSync(folder('specs'), { recursive: true });
  const specs = await specCheck({ base: v.P.plugin, head: v.T.plugin, out: folder('specs'), say: () => {} });
  const verdict = verdictOf({ cross: folder('cross'), surface: folder('surface'), pcf: folder('pcf'), rows: folder('rows'), controls: controls[0] }, specs, wanted, mode);
  setup.writeJson(path.join(setup.OUT, 'verdict.json'), verdict);
  return report(verdict);
}

/** `lists`: what the run is held to, those of this checkout unless a test gives its own. */
async function rejudge(dir, { versions = setup.versions, commands = rowsCheck.catalogue(), lists = { cells: reviewed('cells').entries, specs: reviewed('specs'), windows: windowsEntries(), rows: reviewed('rows') } } = {}) {
  const verdict = setup.readJson(path.join(dir, 'verdict.json'));
  const v = versions({ head: verdict.versions.T.commit });
  if (v.P.commit !== verdict.versions.P.commit) throw new setup.Unusable(`${dir} compares with ${verdict.versions.P.commit}, which is not the released version of this checkout`);
  const cli = v.helper('cli-differential');
  const of = (kind) => {
    const at = fs.readdirSync(dir).filter((name) => name.startsWith(`${kind}-`) && name.endsWith('-merged'));
    if (at.length !== 1) throw new setup.Unusable(`${dir} holds ${at.length} runs of ${kind}`);
    return path.join(dir, at[0]);
  };
  verdict.specs = await specCheck({ out: of('specs'), say: () => {}, again: true, list: lists.specs });
  const { cells } = setup.readJson(path.join(of('cross'), 'summary.json'));
  const again = judge.applyReviewed(cells.map(({ reviewed: was, ...c }) => c), lists.cells, new Set(cells.map((c) => c.cell)), { whole: true });
  Object.assign(verdict, { cells: cellsOf(again.cells), cellProblems: again.problems });
  for (const which of ['surface', 'pcf']) {
    const s = setup.readJson(path.join(of(which), 'surface.json'));
    // Compared again from its recordings; what each version accepts was not recorded as a scenario and is taken as it was found.
    const [name, side] = which === 'pcf' ? ['pcf', 'pcf'] : ['model-apps', 'plugin'];
    const [a, b] = setup.readJson(path.join(of(which), `${name}-recordings.json`)).sides.map((x) => x.recording);
    for (const id of new Set([...Object.keys(a.scenarios), ...Object.keys(b.scenarios)])) { if (!s.ids.includes(id)) { delete a.scenarios[id]; delete b.scenarios[id]; } else if (!cli.SCENARIOS.some((x) => x.id === id)) cli.SCENARIOS.push({ id }); }
    s.differences = [...s.differences.filter((d) => d.scenario === `${name}-inventory`), ...differencesOf(cli, a, b, v.P[side], v.T[side]).differences];
    const { problems: listProblems, verdict: found } = judged(cli, s.differences, lists.windows, [...new Set(s.ids)], { whole: s.plugins });
    fs.writeFileSync(path.join(of(which), 'rows-again.txt'), rowsFor(found.unexplained));
    verdict[which] = seenOf({ ...s, listProblems, verdict: found });
  }
  const { run } = rowsCheck.recordedIn(of('rows'));
  const { scenarios } = setup.readJson(path.join(of('rows'), 'rows.json'));
  verdict.rows = rowsSeen({ scenarios, ...rowsCheck.verdictOf(scenarios.map(run), lists.rows, { commands }) });
  setup.writeJson(path.join(dir, 'verdict-again.json'), verdict);
  return report(verdict);
}

if (require.main === module) setup.run(main);
module.exports = { redsOf, partsProblems, assemble, judgeRun, rejudge };
