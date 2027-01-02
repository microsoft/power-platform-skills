'use strict';
// How two recordings of the command surface are compared (cli-differential.js makes them and matches entries): what two versions, or two runs of ONE
// version, cannot have in common is taken out first, and what is left is held to the reviewed entries. Each rule is narrow and has a control
// (controls.js, release-check.test.js): a log that names another version, or a file in another place, order or number, is still a difference.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const access = require('./access.js');
const { isReason } = require('./lists.js');
const { crashed } = require('./judge.js');

const versionOf = (plugin) => JSON.parse(fs.readFileSync(path.join(plugin, '.plugin', 'plugin.json'), 'utf8')).version;
const digest = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
const unmarked = (text) => text.replace(/\uE002[0-9a-f]{16}\./g, '').replace(/[\uE000-\uE005]/g, '');

/**
 * Each version's telemetry log names the version that wrote it: {"pluginName":"model-apps","pluginVersion":"2.31.0",...}. That field, where it holds exactly `own`, is written as `released`, in the
 * recorded texts and in the digests made of them.
 */
function withVersionOf(recording, own, released) {
  if (own === released) return;
  const named = (text) => text.split(`"pluginVersion":"${own}"`).join(`"pluginVersion":"${released}"`);
  for (const s of Object.values(recording.scenarios)) {
    if (s.absent || !s.origins) continue;
    const moved = new Map();
    for (const [key, text] of Object.entries(s.origins.texts)) {
      const now = named(text);
      if (now === text) continue;
      delete s.origins.texts[key];
      s.origins.texts[digest(now)] = now;
      moved.set(key, digest(now));
      moved.set(digest(unmarked(text)), digest(unmarked(now)));
    }
    const walk = (x) => {
      if (typeof x === 'string') return named(x).replace(/(?<![0-9a-f])[0-9a-f]{16}(?![0-9a-f])/g, (d) => moved.get(d) || d);
      if (Array.isArray(x)) return x.map(walk);
      return x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)])) : x;
    };
    for (const part of ['stdout', 'fileOps', 'files']) for (const at of [s, s.origins.marked]) at[part] = walk(at[part]);
  }
}

/**
 * The random part of a temporary file's name is drawn in order from the recorder's seed, so a version that draws once more gives every later file another name:
 *   .manifest.json.1735689600000.84f76bb8c97765cf545aca57a034cacd.tmp    .build-status.json.<pid>.96874b52.tmp    .hold-<machine>-<pid>-0de8fd
 */
const DRAWN_IN = ['fileOps', 'spawns'];
const withoutDrawn = (text) => text.replace(/(?<=[.-])(?:[0-9a-f]{32}|[0-9a-f]{12}|[0-9a-f]{8})(?=\.(?:tmp|txt)(?![\w.]))|(?<=\.hold-<machine>-<pid>-)[0-9a-f]{6}(?![0-9a-f])/g, '<drawn>');

/** Entries with those names taken out, as the differences have them. */
const entriesWithoutDrawn = (entries) => entries.map((e) => (e && e.match && DRAWN_IN.includes(e.match.part) && typeof e.match.subject === 'string' ? { ...e, match: { ...e.match, subject: withoutDrawn(e.match.subject) }, ...Object.fromEntries(['before', 'after'].map((k) => [k, typeof e[k] === 'string' ? withoutDrawn(e[k]) : e[k]])) } : e));

/**
 * The scenarios in which a command stopped without a decision of its own: a problem of the run, which no reviewed row can explain, whichever version it was. A hook
 * runs inside children/hook-child.js, which prints "exit <code or signal>" and both of its streams; what a hook or a command says when it refuses is no stop.
 */
function stopsOf(recording) {
  return Object.entries(recording.scenarios).filter(([, s]) => !s.absent).flatMap(([id, s]) => {
    const hook = /(?:^|-)hook-/.test(id) ? /^exit (\S+)\n([\s\S]*)/.exec(s.stdout.join('\n')) : null;
    const how = crashed({ ...s, stderr: s.stderr.join('\n') }) || (hook && crashed({ exit: Number(hook[1]), signal: hook[1], stderr: hook[2] }));
    return how ? [`${id} ${how[0]}: ${how[1]}`] : [];
  });
}

/** The differences of two recordings as they are judged. */
function differencesOf(cli, a, b, basePlugin, headPlugin) {
  withVersionOf(b, versionOf(headPlugin), versionOf(basePlugin));
  for (const s of [a, b].flatMap((r) => Object.values(r.scenarios))) for (const at of s.absent ? [] : [s, s.origins && s.origins.marked]) for (const part of DRAWN_IN) if (at && at[part]) at[part] = at[part].map(withoutDrawn);
  const { differences: raw, refused } = cli.compareRenumbered(a, b);
  return { differences: withoutVolatile(access.apart(creationRecordNamed(namedRecords(raw, [a, b])))), refused };
}

/**
 * Names the record of an `apps.js create`, and the records of an app's first build (…\\first-build\\<digest>.json), by what they are. Their files are named by a
 * digest of the request or of the table's and the solution's id, which the fake draws at random, and some of their lines hold ids drawn in the run, so neither is
 * the same in two runs of one version:
 *   write fd:<RUN>\\home\\.power-platform-skills\\model-apps\\app-create\\76e330ac…f98.json data 6115181fd694ea19 -> ok
 * The digest of a line whose text the recorder kept has nothing drawn in it (it keeps a text only then) and stays, and so do the order of the
 * calls, their number, the file's mode and its removal: only the file's name and those lines are given a name.
 */
function namedRecords(differences, recordings) {
  const NAME = /(model-apps(?:\\{1,4}|\/)(?:app-create|first-build)(?:\\{1,4}|\/))[0-9a-f]{64}(?=\.(?:json|lock))/g;
  const kept = (scenario, digest) => recordings.some((r) => { const s = r.scenarios[scenario]; return s && s.origins && s.origins.texts && s.origins.texts[digest] !== undefined; });
  const named = (scenario, value) => (typeof value !== 'string' || !NAME.test(value) ? value : value.replace(NAME, '$1<request>').replace(/^(write .*) data ([0-9a-f]{16})(?= -> )/, (all, call, digest) => (kept(scenario, digest) ? all : `${call} data <a line with an id drawn in the run>`)));
  const out = differences.map((d) => { NAME.lastIndex = 0; if (!NAME.test(String(d.subject))) return d; const of = (v) => { NAME.lastIndex = 0; return named(d.scenario, v); }; return { ...d, subject: of(d.subject), before: of(d.before), after: of(d.after), record: true }; });
  // Once both versions keep such a record, a line that is the same but for those names is no difference.
  for (const d of out.filter((x) => x.record && x.change === 'removed')) { const twin = out.find((x) => x.record && x.change === 'added' && x.scenario === d.scenario && x.part === d.part && x.subject === d.subject); if (twin) for (const x of [d, twin]) out.splice(out.indexOf(x), 1); }
  return out.map(({ record, ...d }) => d);
}

/**
 * Names what a build sends and keeps for the solution's creation record. The record's own id and that of the run in it are derived from ids the fake draws, so what
 * holds them is not the same in two runs of one version:
 *   requests added "GET /api/data/v9.0/webresourceset(996a6623-7bc3-88eb-a690-a2861450a143)?$select=webresourceid,name,…", then "POST /api/data/v9.0/webresourceset"
 *   fileOps added "writeFile fd:<RUN>\\workspace\\creation-record.<64 hex>.json.<pid>.1735689600000.build.tmp data d9be19f5bbdfd9b7 -> ok"
 * The calls, their order and number, and a file's name and mode stay. What the record says is held by the suite (creation-record.test.js).
 */
function creationRecordNamed(differences) {
  const READ = /(\/webresourceset\()[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}(?=\))/;
  const read = (d) => d && d.part === 'requests' && READ.test(d.subject);
  const inFile = (v) => (typeof v === 'string' ? v.replace(/ [0-9a-f]{16}(?= -> | access |$)/, ' <an id derived in the run>') : v);
  return differences.map((d, i) => {
    if (d.change === 'added' && read(d)) return { ...d, subject: d.subject.replace(READ, '$1<creation record>'), after: '<creation record>' };
    const before = differences[i - 1];
    if (d.change === 'added' && d.part === 'requests' && /^POST \S+\/webresourceset$/.test(d.subject) && read(before) && before.scenario === d.scenario && before.at + 1 === d.at) return { ...d, after: '<creation record>' };
    if (d.part === 'fileOps' && /^writeFile fd:\S+[\\/]creation-record\.[0-9a-f]{64}\.json\./.test(d.subject)) return { ...d, subject: inFile(d.subject), before: inFile(d.before), after: inFile(d.after) };
    return d.part === 'files' && /^workspace\/creation-record\.[0-9a-f]{64}\.json$/.test(d.subject) ? { ...d, before: inFile(d.before), after: inFile(d.after) } : d;
  });
}
/**
 * Takes out what differs between two runs of ONE version too: PowerShell's own cache, the bytes of npm's compile cache, and two `az` processes started
 * together that ended in the other order, which the recorder shows as one token line removed and the same line added:
 *   tokens removed "az account show …" at 0  +  tokens added "az account show …" at 1
 * A file only one version makes, or a token asked for a different number of times, stays.
 */
function withoutVolatile(differences) {
  // `az` started another number of times, or in another way: then nothing about its tokens is taken for the order two of them ended in.
  const started = new Set(differences.filter((d) => d.part === 'spawns' && /(?:^|[\\/\s"])az(?:\.cmd|\.exe)?(?=[\s"\\]|$)/i.test(`${d.subject} ${d.before} ${d.after}`)).map((d) => d.scenario));
  const left = differences.slice();
  const drop = (d) => { left.splice(left.indexOf(d), 1); };
  // PowerShell keeps a cache of its own in the home folder when it has run long enough: https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_environment_variables (PSModuleAnalysisCachePath)
  const POWERSHELL = /^home\/AppData\/Local\/Microsoft(?:\/Windows(?:\/PowerShell(?:\/ModuleAnalysisCache)?)?)?$/;
  for (const d of differences.filter((x) => x.part === 'files')) if (POWERSHELL.test(d.subject) || (d.change === 'changed' && /^tmp\/node-compile-cache\//.test(d.subject))) drop(d);
  for (const d of differences) {
    if (d.part !== 'tokens' || d.change !== 'removed' || started.has(d.scenario)) continue;
    const twin = left.find((x) => x.part === 'tokens' && x.change === 'added' && x.scenario === d.scenario && x.subject === d.subject);
    if (twin) { drop(d); drop(twin); }
  }
  // A command that signs in to two services starts both `az` at once, and the fake numbers the tokens in the order they were asked for:
  //   tokens   "az … --resource https://contoso… -> <token g1>" here, "-> <token g2>" there, and the request headers that carry them.
  // Dropped only where the same services were asked the same number of times, and only what differs in nothing but that number.
  const unnumbered = (value) => JSON.stringify(value === undefined ? null : value).replace(/<token g\d+>/g, '<token>');
  for (const scenario of new Set(left.filter((d) => d.part === 'tokens').map((d) => d.scenario))) {
    const mine = left.filter((d) => d.scenario === scenario && d.part === 'tokens');
    const lines = (change, side) => JSON.stringify(mine.filter((d) => d.change === change).map((d) => unnumbered(d[side])).sort());
    if (started.has(scenario) || lines('removed', 'before') !== lines('added', 'after') || new Set(mine.filter((d) => d.change === 'removed').map((d) => unnumbered(d.before))).size < 2) continue;
    mine.forEach(drop);
    for (const d of left.filter((x) => x.scenario === scenario && x.part === 'requests' && x.change === 'changed' && unnumbered(x.before) === unnumbered(x.after))) drop(d);
  }
  return left;
}

/**
 * The verdict on differences. `whole`: every scenario of these plugins ran, so an entry about one that did not is about nothing; a narrowed run says nothing about it.
 */
function judged(cli, all, entries, scenarioIds, { platform = process.platform, whole = [] } = {}) {
  const known = new Set(scenarioIds);
  const gone = (e) => (e && e.match && Array.isArray(e.match.scenarios) ? e.match.scenarios : []).filter((s) => !known.has(s) && whole.includes(/^pcf-/.test(s) ? 'pcf' : 'model-apps'));
  const problems = [...entries.filter((e) => !isReason(e.why)).map((e) => `${e.id} (${e.unit}) has no reason`), ...cli.validateApproved({ entries }, { scenarioIds }).filter((p) => !/names an unknown scenario/.test(p)), ...entries.flatMap((e) => gone(e).map((s) => `${e.id} (${e.unit}) names the scenario ${s}, which did not run`))];
  // An entry about more scenarios than this run made is held to those it made.
  const held = entriesWithoutDrawn(entries).filter((e) => e && e.match && Array.isArray(e.match.scenarios) && e.match.scenarios.some((s) => known.has(s))).map((e) => ({ ...e, match: { ...e.match, scenarios: e.match.scenarios.filter((s) => known.has(s)) } }));
  const verdict = cli.applyApproved(all, held, platform);
  // The id of a row is its place in the list: what it says of one that fits no more is the row itself.
  const rowOf = (x) => { const { unit, match } = entries.find((e) => e.id === x.id); return { ...x, row: `${unit}: ${match.part} ${match.change} ${match.subject}`.slice(0, 300) }; };
  return { problems, verdict: { ...verdict, stale: verdict.stale.map(rowOf), overBroad: verdict.overBroad.map(rowOf) } };
}

module.exports = { differencesOf, stopsOf, withVersionOf, withoutDrawn, entriesWithoutDrawn, namedRecords, creationRecordNamed, withoutVolatile, judged };
