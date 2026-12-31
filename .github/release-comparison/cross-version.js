'use strict';
// State written by one version, opened by another.
//
//   node cross-version.js --head <commit> [--cells "P>T built verify,relay P>T>P,cut-app"] [--jobs 6]
//
// Each cell is one fresh environment and folder: version W makes a state (finished, or cut at a chosen request), then version X's first
// command on it is run and judged (lib/judge.js). The same state made and read by X alone is the cell's control. The result of each is
//   works / refuses cleanly with nothing changed / FAILS
// and a verdict; the evidence of every cell (output, requests, files changed, differences) is in out/<run>/cells/<cell>.json.
// Exit: 0 no red, 1 a red cell or a reviewed list that no longer fits, 2 the check could not be made (an INVALID cell is one).
const fs = require('node:fs');
const path = require('node:path');
const setup = require('./lib/setup.js');
const { runChain } = require('./lib/chain.js');
const { makeCatalogue } = require('./lib/states.js');
const { reviewed } = require('./lib/lists.js');
const judge = require('./lib/judge.js');

const { say, progress } = setup;
const cellName = (W, X, state, command) => `${W}>${X} ${state} ${command}`;
/** The cell a cell is held to: the same work inside the reader's own version. */
const controlOf = (name) => name.replace(/^((?:relay|trip) )?\S*>(\w)(?= |$)/, (all, chain, X) => (chain ? `${chain}${X}>${X}>${X}` : `${X}>${X}`));

async function oneCell(v, catalogue, { W, X, state, command }) {
  const reader = catalogue.READERS[command];
  const writer = state.writes(v[W]);
  const steps = reader.steps(v[X], state.kind);
  let edits = [];
  if (state.beforeReader) {
    const before = steps[0].before;
    steps[0] = { ...steps[0], before: async (ctx) => { await state.beforeReader(ctx); if (before) await before(ctx); edits = ctx.edits || []; } };
  } else if (steps[0].before) {
    const { before } = steps[0];
    steps[0] = { ...steps[0], before: async (ctx) => { await before(ctx); edits = ctx.edits || []; } };
  }
  const name = cellName(W, X, state.id, command);
  let chain;
  try {
    chain = await runChain(v, { id: name, steps: [...writer, ...steps], seed: catalogue.seed });
  } catch (error) {
    return { cell: name, W, X, state: state.id, command, result: 'INVALID', reasons: [`the harness failed: ${String((error && error.stack) || error).slice(0, 1500)}`], refusal: null, changes: [], stopped: null, steps: [] };
  }
  const problems = [...chain.problems];
  chain.steps.slice(0, writer.length).forEach((s, i) => {
    if (!writer[i].cut && s.exit !== 0) problems.push(`${W} could not make the state: ${s.id} ended ${s.exit}: ${(judge.refusalOf(s) || { text: s.stderr.slice(-500) }).text}`);
  });
  const read = chain.steps.slice(writer.length);
  if (read.length !== steps.length && !problems.length) problems.push('the reader did not run');
  const judged = judge.judgeCell({ reader, steps: read, problems, edits });
  return {
    cell: name, W, X, state: state.id, command, ...judged,
    outcome: judged.result === 'INVALID' ? null : judge.outcome(read),
    steps: chain.steps.map((s) => ({
      id: s.id, pid: s.pid, version: s.version, script: s.script, argv: s.argv, exit: s.exit, ms: s.ms, cut: s.cutFired, stdout: s.stdout.slice(0, 20000), stderr: s.stderr.slice(-20000),
      requests: s.requests.length, writes: s.writes.map((w) => `${w.method} ${w.where} -> ${w.status}`.slice(0, 400)), files: judge.folderChanges(s.folderBefore, s.folderAfter), unexpected: s.unexpected,
    })),
  };
}

// A relay or a round trip has no single reader: every leg is judged by itself, with the edits made until then, and the last version must be able to take the whole
// app down. Its control is the same relay inside the last version.
async function oneRelay(v, catalogue, order, kind = 'relay') {
  const name = `${kind} ${order.join('>')}`;
  const edits = [];
  const steps = catalogue[kind](order).map((s, i) => ({ ...s, before: async (ctx) => { if (s.before) await s.before(ctx); edits[i] = [...(ctx.edits || [])]; } }));
  let chain;
  try { chain = await runChain(v, { id: name, steps, seed: catalogue.seed }); } catch (error) { chain = { problems: [`the harness failed: ${String((error && error.stack) || error).slice(0, 1500)}`], steps: [] }; }
  const shown = (chain.steps || []).map((s) => ({ id: s.id, version: s.version, argv: s.argv, exit: s.exit, stdout: s.stdout.slice(0, 20000), stderr: s.stderr.slice(-20000), writes: s.writes.length, files: judge.folderChanges(s.folderBefore, s.folderAfter) }));
  const base = { cell: name, W: order[0], X: order[order.length - 1], state: kind, command: kind, refusal: null, changes: [], stopped: null, steps: shown };
  if (chain.problems.length) return { ...base, result: 'INVALID', reasons: chain.problems };
  const wrong = chain.steps.map((s, i) => [s, judge.judgeCell({ reader: steps[i].leg || {}, steps: [s], edits: edits[i] })]).filter(([, leg]) => leg.result !== 'WORKS');
  const reasons = wrong.flatMap(([s, leg]) => (leg.reasons.length ? leg.reasons : [leg.refusal.text]).map((r) => `${s.version} ${s.id}: ${r}`));
  return { ...base, result: !wrong.length ? 'WORKS' : wrong.every(([, leg]) => leg.result === 'REFUSES') ? 'REFUSES' : 'FAILS', reasons, refusal: wrong.length ? wrong[0][1].refusal : null, stopped: wrong.map(([, leg]) => leg.stopped).find(Boolean) || null, outcome: { ...judge.outcome(chain.steps), census: Object.assign({}, ...chain.steps.slice(-2).map((s) => Object.fromEntries(Object.entries(judge.census(s.after)).map(([k, n]) => [`after ${s.id}: ${k}`, n])))) } };
}

/** The cell of the released version beside a cell: what a maker has today with the same state and command. A state only T wrote has none, so P's own is taken. */
const productionOf = (name) => name.replace(/^(\w)>\w(?= )/, (all, W) => `${W === 'T' ? 'P' : W}>P`);

/** Every cell beside its control, and beside the released version: the verdicts before any reviewed entry. An error names the cell it was made with. */
function besideOthers(cells, { READERS, STATES }) {
  const each = (list, work) => list.map((c) => { try { return work(c); } catch (error) { throw new Error(`${c.cell} could not be judged: ${error.message}`, { cause: error }); } });
  const byName = new Map(cells.map((c) => [c.cell, c]));
  const compared = each(cells, (c) => judge.besideControl(c, controlOf(c.cell) === c.cell ? null : byName.get(controlOf(c.cell)) || null, READERS[c.command] || {}));
  // A red cell that production has in the same words, on a state production made too, is no loss of this version: it is said as such, never hidden.
  // Never a crash. A state the version under test made counts for nothing here: what both versions do with a broken one is this version's doing.
  // A relay or a round trip has no such cell: the version under test is a leg of each, so what goes wrong in one is always this version's.
  const byCell = new Map(compared.map((c) => [c.cell, c]));
  each(compared.filter((c) => [c.W, c.X].includes('T') && c.verdict !== 'INVALID' && c.outcome && productionOf(c.cell) !== c.cell), (c) => {
    const twin = byCell.get(productionOf(c.cell));
    if (!twin) return;
    // The version under test refusing its own state too makes its control refuse: production, asked the same, is what a maker has today.
    if (c.X === 'T') Object.assign(c, judge.besideProduction(c, twin));
    if (c.verdict !== 'ok') Object.assign(c, { production: twin.result, sameInProduction: !c.stopped && judge.alike(c, twin, STATES.find((s) => s.id === c.state).aside) });
  });
  return compared;
}

/** What a recorded cell is instead of the one it is taken for, by what it holds: whose state it was, who read it, and which versions really ran. Null when it is that one. */
function misplaced(raw, { cell, of }) {
  const [first, last] = raw.result === 'INVALID' ? of : [raw.steps[0], raw.steps[raw.steps.length - 1]].map((s) => s && s.version);
  const is = JSON.stringify([raw.cell, raw.W, raw.X, raw.state, raw.command, first, last]);
  return is === JSON.stringify([cell, ...of, of[0], of[1]]) ? null : is;
}

/** Every cell, relay and round trip: { cell, of: [writer, reader, state, command], run }. The controls stand first, and each only once. */
function tasksOf(v, catalogue) {
  const cells = catalogue.STATES.flatMap((state) => state.readers.flatMap((command) => (
    ['P', 'T'].flatMap((X) => [...new Set([X, 'R', 'P', 'T'])].map((W) => ({ cell: cellName(W, X, state.id, command), of: [W, X, state.id, command], run: () => oneCell(v, catalogue, { W, X, state, command }) }))))));
  const chains = [['relay', catalogue.RELAYS], ['trip', catalogue.TRIPS]].flatMap(([kind, orders]) => [...new Set(orders.map((r) => r[2]))].map((label) => [label, label, label]).concat(orders).map((order) => ({ cell: `${kind} ${order.join('>')}`, of: [order[0], order[2], kind, kind], run: () => oneRelay(v, catalogue, order, kind) })));
  return [...cells, ...chains];
}

/** The exit code of judged cells, by the rule of the full verdict: 2 where a cell could not be measured, 1 where one is red or the reviewed list is wrong. */
function codeOf(cells, problems) {
  if (cells.some((c) => !c.result || c.result === 'INVALID')) return 2;
  return problems.length || cells.some((c) => judge.redOf(c.cell, judge.told(c))) ? 1 : 0;
}

async function main(argv) {
  const o = setup.options(argv, { valued: ['head', 'cells', 'out', 'jobs', 'resume', 'shard'], switches: ['complete'] });
  const v = setup.versions({ head: o.head });
  const catalogue = makeCatalogue(v);
  const jobs = Number(o.jobs || 6);
  const everything = tasksOf(v, catalogue);
  // --cells: the cell of that name, or every one that has the text in its name, and what each is held to: the same work inside its version, and the released version's.
  const named = o.cells && new Set(o.cells.split(',').flatMap((text) => {
    const found = everything.map((t) => t.cell).filter((cell, i, all) => (all.includes(text) ? cell === text : cell.includes(text)));
    if (!found.length) throw new setup.Unusable(`no cell is named ${text}`);
    return found.flatMap((cell) => [cell, controlOf(cell), productionOf(cell)]);
  }));
  const tasks = named ? everything.filter((t) => named.has(t.cell)) : everything;
  if (!tasks.length) throw new setup.Unusable('no cell is selected');
  const started = Date.now();
  progress(`${tasks.length} cells and relays, ${jobs} at a time`);
  // Written as each cell ends, so a long run can be read while it goes on; the judged cell replaces it at the end.
  // --resume <folder>: the cells an earlier run of this same version wrote are taken from there, and the rest are run into it.
  const out = o.resume || o.out ? path.resolve(o.resume || o.out) : setup.outFolder('cross-version', v.T);
  if (!o.out && !path.basename(out).includes(v.T.commit.slice(0, 9))) throw new setup.Unusable(`${out} is not a run of ${v.T.commit}`);
  const fileOf = (c) => path.join(out, 'cells', `${c.cell.replace(/>/g, '-').replace(/ /g, '_')}.json`);
  const kept = ({ cell, of }) => {
    const file = fileOf({ cell });
    if (!o.resume || !fs.existsSync(file)) return null;
    const { verdict, against, differences, production, sameInProduction, reviewed, ...raw } = setup.readJson(file);
    if (misplaced(raw, { cell, of })) throw new setup.Unusable(`${file} does not hold ${cell}: ${misplaced(raw, { cell, of })}`);
    return raw;
  };
  let done = 0;
  const tick = (cell) => { done += 1; setup.writeJson(fileOf(cell), cell); progress(`[${done}/${tasks.length}] ${cell.cell}: ${cell.result}${cell.reasons.length ? ` — ${cell.reasons[0].slice(0, 180)}` : ''}`); return cell; };
  // --shard <part>/<parts>: records that part and judges nothing; merge.js puts the parts together, and --resume --complete judges them.
  const shard = setup.shardOf(o.shard);
  if (shard) {
    const mine = tasks.filter((t, k) => shard.has(k));
    await setup.pool(mine.map((t) => async () => tick(await t.run())), jobs);
    setup.writeShard(out, 'cross', shard, v, { total: tasks.length, count: mine.length });
    say(`part ${shard.index} of ${shard.of}: ${mine.length} of ${tasks.length} cells; ${out}`);
    return 0;
  }
  // --complete: judges what is there and runs nothing, so a cell that is not there is named, never made up for.
  if (o.complete) {
    const files = new Set(tasks.map((t) => path.basename(fileOf(t))));
    const others = fs.readdirSync(path.join(out, 'cells')).filter((name) => !files.has(name));
    if (others.length) throw new setup.Unusable(`not cells of this comparison: ${others.slice(0, 12).join(', ')}`);
    const missing = tasks.filter((t) => !kept(t));
    if (missing.length) throw new setup.Unusable(`${missing.length} of ${tasks.length} cells are missing: ${missing.slice(0, 12).map((t) => t.cell).join(', ')}`);
  }
  const cells = await setup.pool(tasks.map((t) => async () => kept(t) || tick(await t.run())), jobs);

  const compared = besideOthers(cells, catalogue);
  const verdict = judge.applyReviewed(compared, reviewed('cells').entries, new Set(compared.map((c) => c.cell)), { whole: !o.cells });

  for (const c of verdict.cells) setup.writeJson(fileOf(c), c);
  setup.writeJson(path.join(out, 'summary.json'), {
    ...setup.binding(v), seconds: Math.round((Date.now() - started) / 1000), problems: verdict.problems,
    cells: verdict.cells.map(({ steps, outcome, changes, ...c }) => c),
  });
  const red = verdict.cells.filter((c) => judge.redOf(c.cell, judge.told(c)));
  for (const c of new Set([...red, ...verdict.red])) {
    say(`${red.includes(c) ? '' : 'NOT RED, the released version does so: '}${c.verdict} ${c.cell}: ${c.result}${c.refusal && c.refusal.code ? ` [${c.refusal.code}]` : ''}, control ${c.against}${c.production ? `, production ${c.production}${c.sameInProduction ? ' IN THE SAME WORDS' : ''}` : ''}`);
    say(`    all of it: ${fileOf(c)}`);
    for (const line of [...c.reasons, ...(c.verdict === 'GAP' && c.refusal ? [`it said: ${c.refusal.text}`] : []), ...c.differences].slice(0, 8)) say(`    ${String(line).replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  for (const p of verdict.problems) say(`REVIEWED LIST ${p}`);
  fs.writeFileSync(path.join(out, 'cell-rows.txt'), red.filter((c) => c.result === 'REFUSES').map((c) => `    ${JSON.stringify({ cell: c.cell, says: judge.saysOf(c), why: '?' })},\n`).join(''));
  const count = (what) => verdict.cells.filter((c) => c.verdict === what && !c.reviewed).length;
  say(`\n${verdict.cells.length} cells: ${count('ok')} ok, ${count('GAP')} gap, ${count('FAIL')} fail, ${count('INVALID')} invalid, ${verdict.cells.filter((c) => c.reviewed).length} reviewed; ${red.length} red; ${Math.round((Date.now() - started) / 1000)} s; ${out}`);
  return codeOf(verdict.cells, verdict.problems);
}

if (require.main === module) setup.run(main);
module.exports = { oneCell, oneRelay, tasksOf, controlOf, productionOf, besideOthers, codeOf, misplaced };
