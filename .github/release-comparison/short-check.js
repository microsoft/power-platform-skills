'use strict';
// The short check, for every change: this checkout beside the released version, on Linux. Four parts:
//   diff      every command-line scenario of the suite on both versions, held to reviewed/linux.json; and what comes out of this version and not of
//             the released one (lib/leak-sinks.js), read from the same recordings
//   specs     the App Specs the released version accepts and this one refuses (spec-check.js)
//   commands  the command lines the plugin's instructions give (lib/documented-commands.js)
//   cells     an app, a stopped build and a row repair of the release, taken over by this version and handed back (cross-version.js, these cells only)
//
//   node .github/release-comparison/short-check.js [--parts diff,specs,commands,cells] [--scenarios a,b] [--jobs <n>] [--out <folder>]
//
// --out keeps both recordings, every difference, and rows.txt: the rows that would explain what no list explains yet. The full comparison (surface.js,
// cross-version.js) is the one for Windows; its list names that system's programs and paths, and this one names those of Linux.
// Exit code: 0 all passed, 1 one failed, 2 a check could not be made.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TOOL, released, rowsFor, linuxEntries } = require('./lib/lists.js');
const { differencesOf, judged } = require('./lib/compare.js');
const { newLeaksOf } = require('./lib/leak-sinks.js');

const PLUGIN = path.join(TOOL, '..', '..', 'plugins', 'model-apps');
const cli = require(path.join(TOOL, '..', '..', 'evals', 'model-apps', 'suite', 'scripts', 'tests', 'helpers', 'cli-differential.js'));
const PARTS = ['diff', 'specs', 'commands', 'cells'];
const failed = (v) => Boolean(v.unexplained.length || v.ambiguous.length || v.stale.length || v.overBroad.length);

/** Two recordings, compared and judged: { differences, leaks, problems, verdict }. Both are changed in place. */
function judgeRecordings(base, head, basePlugin, headPlugin, { whole = true } = {}) {
  const leaks = newLeaksOf(base, head);
  const recorded = [...cli.problemsOf(base).map((p) => `released ${p}`), ...cli.problemsOf(head).map((p) => `this version ${p}`)];
  const { differences, refused } = differencesOf(cli, base, head, basePlugin, headPlugin);
  const { entries, problems: listed } = linuxEntries(cli);
  const { problems, verdict } = judged(cli, differences, entries, Object.keys(head.scenarios), { platform: base.platform, whole: whole ? ['model-apps'] : [] });
  return { differences, leaks, verdict, problems: [...recorded, ...listed, ...problems, ...refused.map((r) => `${r.scenario}: ids could not be renamed one to one (${r.reason})`)] };
}

async function diff({ jobs, out, root, say, only }) {
  const [base, head] = [cli.extractTree(released.commit), cli.extractTree('HEAD')];
  const scenarios = only ? cli.SCENARIOS.filter((s) => only.includes(s.id)) : cli.SCENARIOS;
  const record = (tree, n) => cli.record(tree.plugin, { scenarios, jobs: Math.max(1, n), root, texts: true });
  const sides = await Promise.all([record(base, Math.floor(jobs / 2)), record(head, Math.ceil(jobs / 2))]);
  ['base', 'head'].forEach((name, i) => fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(sides[i])));
  const { differences, leaks, problems, verdict } = judgeRecordings(...sides, base.plugin, head.plugin, { whole: !only });
  fs.writeFileSync(path.join(out, 'differences.json'), `${JSON.stringify({ base: base.commit, head: head.commit, leaks, problems, ...verdict }, null, 2)}\n`);
  fs.writeFileSync(path.join(out, 'rows.txt'), rowsFor(verdict.unexplained));
  cli.report(differences, verdict, say);
  for (const e of [...verdict.stale, ...verdict.overBroad]) say(`  ${e.id} is the row ${e.row}`);
  for (const line of leaks) say(`  LEAK ${line}`);
  for (const line of problems) say(`  PROBLEM ${line}`);
  return problems.length ? 2 : leaks.length || failed(verdict) ? 1 : 0;
}

async function specs({ out, say }) {
  const { specCheck, codeOf } = require('./spec-check.js');
  return codeOf(await specCheck({ base: cli.extractTree(released.commit).plugin, head: cli.extractTree('HEAD').plugin, out, say }));
}

function commands({ say }) {
  const problems = require('./lib/documented-commands.js').documentedProblems(PLUGIN);
  for (const line of problems) say(`  ${line}`);
  return problems.length ? 1 : 0;
}

// Few on purpose: what a maker of the release has when the plugin is updated, each with the same work inside this version beside it.
const CELLS = ['P>T built rebuild-same-command', 'P>T built teardown', 'P>T cut-webresource rebuild-twice', 'P>T fix-planned fix-apply', 'P>T fix-applied fix-revert', 'relay P>T>P'];
const cells = ({ jobs }) => require('./cross-version.js').main(['--head', 'HEAD', '--jobs', String(jobs), '--cells', CELLS.join()]);

async function main(argv, say = (line) => process.stdout.write(`${line}\n`)) {
  const option = (name, fallback) => { const i = argv.indexOf(name); return i < 0 ? fallback : argv[i + 1]; };
  const parts = option('--parts', PARTS.join(',')).split(',');
  const unknown = parts.filter((p) => !PARTS.includes(p));
  if (unknown.length) throw new Error(`unknown part ${unknown.join(', ')} (known: ${PARTS.join(', ')})`);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'short-check-'));
  const out = path.resolve(option('--out', root));
  fs.mkdirSync(out, { recursive: true });
  const only = option('--scenarios', null);
  const codes = [];
  try {
    for (const part of parts) {
      const started = Date.now();
      codes.push(await { diff, specs, commands, cells }[part]({ jobs: Number(option('--jobs', os.availableParallelism())), out, root, say, only: only && only.split(',') }));
      say(`== ${part}: exit ${codes.at(-1)}, ${Math.round((Date.now() - started) / 1000)} s\n`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  return Math.max(...codes);
}

if (require.main === module) {
  // The harness's helpers load node:test, whose runner would print an empty summary at a natural end: the process ends once its output is written.
  const finish = (code) => process.stderr.write('', () => process.stdout.write('', () => process.exit(code)));
  main(process.argv.slice(2)).then(finish, (error) => { process.stderr.write(`short-check: ${(error && error.stack) || error}\n`); finish(2); });
}

module.exports = { judgeRecordings };