'use strict';
// The App Specs the released version accepts and another refuses. A maker's spec is years of work, and the app of it may be deployed: an update that
// refuses it stops a rebuild, or even the teardown.
//
//   node .github/release-comparison/spec-check.js --head <commit> [--out <folder>] [--before]
//
// --before compares with the version before the released one, and with no list: what the released version refused first is no news beside itself, and
// makers who skipped it, or a fix of it, need to know.
//
// Each version judges every spec (lib/spec-corpus.js) in one process of its own, as each command does (children/spec-judge.js); nothing is built. The
// specs only the released version accepts are put together by what the refusal says, and every such group is red unless reviewed/specs.json explains
// it, in a row for the whole group:
//   ["rows-lost", ["build with sample data"], "sampleData['…']: duplicate … value '…' …", 12, "0a1b2c3d4e5f"]
// that is [reason, commands, words, how many specs, a digest of which]. So a rule that is meant needs one row, and a spec that is refused in the same
// words for another cause, or in place of another, is still a red. Specs that were refused and are accepted now are counted, and never red.
// Exit code: 0 nothing red, 1 a red, 2 the check could not be made: a judge that is missing, hung or did not judge every spec is no judge that found nothing.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { TOOL, readJson, isReason, reviewed } = require('./lib/lists.js');

const JUDGES = ['build', 'build with sample data', 'build dry run', 'build dry run with sample data', 'lint-app-spec.js', 'spec.lint', 'spec.validate', 'teardown', 'verify', 'preview app', 'preview form', 'preview doc'];
// Fewer specs than this, and the suite's generated ones were not found.
const FEWEST = 5000;
const LONGEST_MS = 10 * 60 * 1000;
const digestOf = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

/** Why a finished check says nothing: { count, digest, judged: { <judge>: [[digest, how many] of each version] } }. */
const gapsOf = ({ count = 0, digest, judged = {} } = {}) => [
  ...(count < FEWEST ? [`${count} specs, and there are at least ${FEWEST}`] : []),
  ...[...new Set([...JUDGES, ...Object.keys(judged)])].filter((name) => !JUDGES.includes(name) || JSON.stringify(judged[name]) !== JSON.stringify([[digest, count], [digest, count]])).map((name) => `the judge "${name}" did not judge these ${count} specs with both versions: ${JSON.stringify(judged[name])}`),
];

/**
 * What a refusal says, without what the spec's author wrote in it: names, quoted values and numbers. For example
 *   sampleData['contoso_order']: duplicate contoso_name value 'One' in rows 0 and 2.  ->  sampleData['…']: duplicate … value '…' in rows # and #.
 */
function wordsOf(error, text) {
  const own = new Set();
  JSON.parse(text, (key, value) => { for (const x of [key, value]) if (typeof x === 'string' && x) own.add(x); return value; });
  let words = error;
  for (const x of [...own].sort((a, b) => b.length - a.length)) {
    // A value stands in quotes, and a name with its publisher prefix (contoso_order, and contoso_code in any case) also without them.
    for (const quote of ["'", '"', '`']) words = words.split(`${quote}${x}${quote}`).join(`${quote}…${quote}`);
    if (/^[a-z][a-z0-9]*_\w+$/i.test(x)) words = words.replace(new RegExp(`(?<![\\w-])${x}(?![\\w-])`, 'gi'), '…');
  }
  return words.replace(/(?<![\w-])(?:true|false|-?\d+(?:\.\d+)*)(?![\w-])/g, '#');
}

const idsOf = (ids) => digestOf([...ids].sort().join());

/** The specs `accepts` takes and `refuses` does not, by words and by which specs: [{ commands, words, ids, example }], the largest group first. */
function groupsOf(accepts, refuses, specs) {
  const groups = new Map();
  for (const [command, refused] of Object.entries(refuses)) {
    const said = new Map();
    for (const [id, errors] of Object.entries(refused)) {
      if (accepts[command][id]) continue;
      for (const error of errors) {
        const words = wordsOf(error, specs.get(id));
        if (!said.has(words)) said.set(words, { words, ids: new Set(), example: { id, error } });
        said.get(words).ids.add(id);
      }
    }
    for (const group of said.values()) {
      const key = `${idsOf(group.ids)} ${group.words}`;
      if (groups.has(key)) groups.get(key).commands.push(command); else groups.set(key, { commands: [command], ...group, ids: [...group.ids] });
    }
  }
  return [...groups.values()].sort((a, b) => b.ids.length - a.ids.length);
}

/** Holds groups to the reviewed rows: { explained, red, problems }. A row that fits no group, or not wholly, is a problem. */
function heldTo(groups, { reasons, rows }) {
  const problems = [];
  const left = new Map();
  for (const [reason, commands, words, count, digest] of rows) {
    if (!isReason((reasons[reason] || {}).why)) problems.push(`the row "${words.slice(0, 120)}" has no reason ${reason}`);
    for (const command of commands) {
      const key = `${command} ${words}`;
      if (left.has(key)) problems.push(`two rows for ${key.slice(0, 160)}`);
      left.set(key, { reason, command, words, count, digest });
    }
  }
  const [explained, red] = [[], []];
  for (const group of groups) {
    // Command by command: a rule that is meant for a build that loads the rows explains nothing of one that does not.
    const rowOf = (command) => left.get(`${command} ${group.words}`);
    const fits = (command) => { const row = rowOf(command); return Boolean(row) && row.count === group.ids.length && row.digest === idsOf(group.ids); };
    const [held, not] = [group.commands.filter(fits), group.commands.filter((command) => !fits(command))];
    if (held.length) explained.push({ ...group, commands: held, reason: rowOf(held[0]).reason });
    if (not.length) red.push({ ...group, commands: not, was: not.map(rowOf).filter(Boolean).map((row) => row.count) });
    for (const command of group.commands) left.delete(`${command} ${group.words}`);
  }
  for (const row of left.values()) problems.push(`the row "${row.words.slice(0, 160)}" for ${row.command} explains nothing any more`);
  return { explained, red, problems };
}

/** The rows that would explain `groups`, one a line, for a person to give each its reason in place of "?". */
const rowsFor = (groups) => groups.map((g) => `    ${JSON.stringify(['?', g.commands, g.words, g.ids.length, idsOf(g.ids)])},\n`).join('');

function judge(plugin, from, to) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(TOOL, 'children', 'spec-judge.js'), plugin, from, to], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, timeout: LONGEST_MS });
    let said = '';
    child.stderr.on('data', (c) => { said += c; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`INCOMPLETE: ${plugin} could not judge the specs${child.killed ? ` in ${LONGEST_MS / 60000} minutes` : ''}: ${said.slice(-1500)}`))));
  });
}

/**
 * Judges with both plugins and says what was found: { count, digest, judged, explained, red, problems }, the last two as lines. `again`: what an
 * earlier run left in `out` is held to the list once more, and nothing is judged.
 */
async function specCheck({ base, head, out, say, list = reviewed('specs'), again = false }) {
  const from = path.join(out, 'specs.json');
  const sides = ['released', 'head'].map((name) => path.join(out, `specs-${name}.json`));
  if (!again) {
    fs.writeFileSync(from, JSON.stringify([...require('./lib/spec-corpus.js').specs()]));
    await Promise.all([judge(base, from, sides[0]), judge(head, from, sides[1])]);
  }
  const text = fs.readFileSync(from, 'utf8');
  const specs = new Map(JSON.parse(text));
  const [was, is] = sides.map(readJson);
  const judged = Object.fromEntries([...new Set([was, is].flatMap(Object.keys))].map((name) => [name, [was, is].map((side) => side[name] && [side[name].digest, side[name].judged])]));
  const found = { count: specs.size, digest: digestOf(text), judged };
  const gaps = gapsOf(found);
  if (gaps.length) throw new Error(`INCOMPLETE: ${gaps.join('; ')}`);
  // Not accepted, for the version before; and what the version under test says in its own words.
  const taken = ({ refused, crashed }) => ({ ...refused, ...Object.fromEntries(Object.entries(crashed).map(([id, error]) => [id, [error]])) });
  const [accepts, refuses] = [was, is].map((side) => Object.fromEntries(Object.entries(side).map(([name, x]) => [name, taken(x)])));
  const { explained, red, problems } = heldTo(groupsOf(accepts, Object.fromEntries(JUDGES.map((name) => [name, is[name].refused])), specs), list);
  // No row explains a crash. One the released version has too, on the same spec, of the same class and in the same words, is told and is not this version's.
  const crashes = JUDGES.map((name) => { const all = Object.entries(is[name].crashed); const own = all.filter(([id, error]) => was[name].crashed[id] !== error); return { name, own, both: all.length - own.length }; });
  for (const { name, own } of crashes) if (own.length) problems.push(`CRASH ${name} on ${own.length} specs, for example ${own[0].join(': ')}`);
  for (const { name, both } of crashes) if (both) say(`  crashes in both versions: ${name} on ${both} specs`);
  fs.writeFileSync(path.join(out, 'specs-rows.txt'), rowsFor(red));
  // Every spec of every red group, by its id in specs.json.
  fs.writeFileSync(path.join(out, 'specs-red.json'), `${JSON.stringify(red.map(({ commands, words, ids }) => ({ commands, words, ids })), null, 1)}\n`);
  for (const name of JUDGES) say(`${name}: ${specs.size - Object.keys(accepts[name]).length} of ${specs.size} specs accepted before, ${specs.size - Object.keys(refuses[name]).length} now`);
  const of = (g) => `${g.ids.length} specs, ${g.commands.join(', ')}: ${g.words}`;
  for (const g of explained) say(`  explained (${g.reason}) ${of(g)}`);
  for (const g of groupsOf(refuses, accepts, specs)) say(`  accepted now, refused before: ${of(g)}`);
  for (const g of red) say(`  REFUSED NOW ${of(g)}${g.was.length ? ` (a row says ${[...new Set(g.was)].join(' and ')}, or other specs)` : ''}\n    for example ${g.example.id}: ${g.example.error}\n    ${specs.get(g.example.id).slice(0, 1200)}`);
  for (const p of problems) say(`  REVIEWED LIST ${p}`);
  if (red.length) say(`  every spec of each group: ${path.join(out, 'specs-red.json')}`);
  say(`specs: ${red.length} groups red, ${explained.length} explained, ${problems.length} problems of the list`);
  return { ...found, explained: explained.length, crashesInBoth: Object.fromEntries(crashes.filter(({ both }) => both).map(({ name, both }) => [name, both])), red: red.map((g) => `${of(g)}, for example ${g.example.id}`), problems };
}

const codeOf = ({ red, problems }) => (red.length || problems.length ? 1 : 0);

if (require.main === module) {
  const setup = require('./lib/setup.js');
  setup.run(async (argv) => {
    const o = setup.options(argv, { valued: ['head', 'out'], switches: ['before'] });
    const v = setup.versions({ head: o.head });
    const out = o.out ? path.resolve(o.out) : setup.outFolder('specs', v.T);
    fs.mkdirSync(out, { recursive: true });
    return codeOf(await specCheck({ base: (o.before ? v.R : v.P).plugin, head: v.T.plugin, out, say: setup.say, ...(o.before && { list: { reasons: {}, rows: [] } }) }));
  });
}

module.exports = { specCheck, codeOf, gapsOf, JUDGES, FEWEST, wordsOf, groupsOf, heldTo, rowsFor };
