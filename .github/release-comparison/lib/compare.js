'use strict';
// How two recordings of the command surface are compared (cli-differential.js makes them and matches entries): what two versions, or two runs of ONE
// version, cannot have in common is taken out first, and what is left is held to the reviewed entries. Each rule is narrow and has a control
// (controls.js, release-check.test.js): a log that names another version, or a file in another place, order or number, is still a difference.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const access = require('./access.js');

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

/** Entries with those names taken out: entries that are one then count together, scenario by scenario. */
function entriesWithoutDrawn(entries) {
  const out = [];
  const groups = new Map();
  for (const e of entries) {
    if (!e || !e.match || !DRAWN_IN.includes(e.match.part) || typeof e.match.subject !== 'string') { out.push(e); continue; }
    const plain = (x) => (typeof x === 'string' ? withoutDrawn(x) : x);
    const [subject, before, after] = [e.match.subject, e.before, e.after].map(plain);
    const key = JSON.stringify([e.match.part, e.match.change, e.match.platform, subject, before, after]);
    if (!groups.has(key)) groups.set(key, { e: { ...e, match: { ...e.match, subject }, before, after }, counts: new Map() });
    const { counts } = groups.get(key);
    for (const scenario of e.match.scenarios) counts.set(scenario, (counts.get(scenario) || 0) + e.count);
  }
  for (const { e, counts } of groups.values()) {
    for (const count of new Set(counts.values())) out.push({ ...e, count, match: { ...e.match, scenarios: [...counts].filter(([, n]) => n === count).map(([scenario]) => scenario) } });
  }
  return out;
}

/** The differences of two recordings as they are judged. */
function differencesOf(cli, a, b, basePlugin, headPlugin) {
  withVersionOf(b, versionOf(headPlugin), versionOf(basePlugin));
  for (const s of [a, b].flatMap((r) => Object.values(r.scenarios))) for (const at of s.absent ? [] : [s, s.origins && s.origins.marked]) for (const part of DRAWN_IN) if (at && at[part]) at[part] = at[part].map(withoutDrawn);
  const { differences: raw, refused } = cli.compareRenumbered(a, b);
  return { ...withoutVolatile(access.apart(namedRecords(raw, [a, b])), [a, b]), refused };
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

// The fields that two runs of one version fill otherwise, in the files that hold them; every other field of the file is compared.
//   a page's dispatch stamp  {"filePath":"…","existed":true,"size":101,"mtimeMs":1798597065545.9175,"sha256":"a6f8…"}
//   an apply snapshot        {"schema":3,…,"generation":"4b02a71a-7897-43c6-9166-bec6806dafd2",…}
//   a telemetry event        {"time":"2026-12-30T02:19:08.262Z",…,"sessionId":"e169…","correlationId":"8bad…",…}
const DRAWN_FIELDS = [
  [/^(\{"filePath":.*,"mtimeMs":)[\d.]+(?=,"sha256":"[0-9a-f]{64}"\}$)/, '$1<time>'],
  [/^(\{"schema":\d+,"orgId":.*?"generation":")[0-9a-f-]{36}(?=")/, '$1<id>'],
  [/^(\{"time":")[\dT:.-]+Z(?=")/gm, '$1<time>'], [/(?<=^\{"time":.*"(?:sessionId|correlationId)":")[0-9a-f-]{36}(?=")/gm, '<id>'],
];

/**
 * Takes out what differs between two runs of ONE version too: the bytes of npm's compile cache and debug log (V8 cache data, times), and two
 * `az` processes started together that ended in the other order, which the recorder shows as one token line removed and the same line added:
 *   tokens removed "az account show …" at 0  +  tokens added "az account show …" at 1
 * A file only one version makes, or a token asked for a different number of times, stays.
 */
function withoutVolatile(differences, recordings = []) {
  const NPM = /^(?:tmp\/node-compile-cache\/|home\/AppData\/Local\/npm-cache\/_logs\/)/;
  // `az` started another number of times, or in another way: then nothing about its tokens is taken for the order two of them ended in.
  const started = new Set(differences.filter((d) => d.part === 'spawns' && /(?:^|[\\/\s"])az(?:\.cmd|\.exe)?(?=[\s"\\]|$)/i.test(`${d.subject} ${d.before} ${d.after}`)).map((d) => d.scenario));
  const left = differences.slice();
  const drop = (d) => { left.splice(left.indexOf(d), 1); };
  // PowerShell keeps a cache of its own in the home folder when it has run long enough: https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_environment_variables (PSModuleAnalysisCachePath)
  // A line or a file with the text its digest stands for, without those fields. A digest whose text was not kept stays, and so does the difference.
  // `solutions inspect --include-artifacts` lists views by their ids, which the fake draws: there an id, and what counts with it (a row's etag, the number of a
  // document), is one like another, and the same members and values in another order are the same answer.
  const drawn = (text) => text.replace(/<id \d+>/g, '<id>').replace(/(?<=digest of document |W\/\\*")\d+/g, '<n>');
  const members = (text) => { const out = []; const walk = (x, at) => { if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) walk(y, `${at}.${Array.isArray(x) ? '' : k}`); else out.push(`${at}=${x}`); }; walk(JSON.parse(drawn(text)), ''); return JSON.stringify(out.sort()); };
  const settled = (d, text) => { if (!d.scenario.includes('solutions-inspect-include-artifacts')) return text; try { return members(text); } catch { return drawn(text); /* no JSON */ } };
  const texts = new Map();
  // By both of its digests: a text is kept under that of its marked form, and a line holds that of the plain one (withVersionOf).
  const textsOf = (id) => { if (!texts.has(id)) texts.set(id, new Map(recordings.flatMap((r) => Object.entries(((r.scenarios[id] || {}).origins || {}).texts || {})).flatMap(([key, text]) => [[key, unmarked(text)], [digest(unmarked(text)), unmarked(text)]]))); return texts.get(id); };
  const plain = (d, value) => settled(d, String(value).replace(/(?<=^created file \d+ | data )[0-9a-f]{16}(?![0-9a-f])/, (of) => settled(d, DRAWN_FIELDS.reduce((text, [field, name]) => text.replace(field, name), textsOf(d.scenario).get(of) || of))));
  // The commands smoke-eval starts draw a telemetry session of their own, and name its folder by it.
  const session = (d) => (/^home\/\.power-platform-skills\/telemetry\/[\w-]+\/sessions\/[0-9a-f-]{36}(\/events\.jsonl)?$/.exec(d.subject) || [])[0];
  for (const d of differences.filter((x) => x.part === 'files' && x.change === 'removed' && session(x))) {
    const twin = left.find((x) => x.part === 'files' && x.change === 'added' && x.scenario === d.scenario && session(x) && x.subject.length === d.subject.length && (d.access || [])[0] === (x.access || [])[1] && plain(d, d.before) === plain(x, x.after));
    if (twin) { drop(d); drop(twin); for (const x of left.filter((y) => y.part === 'access' && y.scenario === d.scenario && y.subject === twin.subject)) drop(x); }
  }
  for (const d of differences) {
    if (d.part === 'files' && d.change === 'changed' && d.before !== d.after && plain(d, d.before) === plain(d, d.after)) drop(d);
    if (!['fileOps', 'stdout'].includes(d.part) || d.change !== 'removed' || plain(d, d.before) === d.before) continue;
    const twin = left.find((x) => x.part === d.part && x.change === 'added' && x.scenario === d.scenario && plain(x, x.after) === plain(d, d.before));
    if (twin) { drop(d); drop(twin); }
  }
  // `check-auth --require-pac` asks pac and the service side by side and ends as soon as pac says no: whether its read is answered before that is the
  // machine's doing, on either version. Only that read, and only answered here and not yet there.
  const CUT = { arrived: ['200', 'no'], how: ['end', 'not ended'], status: ['200', 'null'] };
  for (const d of differences) {
    const m = /^(?:pcf-)?\w+-check-auth-require-pac$/.test(d.scenario) && d.part === 'requests' && d.change === 'changed' && /^GET \/api\/data\/v9\.\d\/WhoAmI (arrived|how|status)$/.exec(d.subject);
    if (m && JSON.stringify([String(d.before), String(d.after)].sort()) === JSON.stringify([...CUT[m[1]]].sort())) drop(d);
  }
  const POWERSHELL = /^home\/AppData\/Local\/Microsoft(?:\/Windows(?:\/PowerShell(?:\/ModuleAnalysisCache)?)?)?$/;
  for (const d of differences) if (left.includes(d) && d.part === 'files' && ((d.change === 'changed' && NPM.test(d.subject)) || POWERSHELL.test(d.subject))) drop(d);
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
  // Two lines that are one line once what the RUN put into it is left out:
  //   which folders npm could not remove, for a scanner held them, and which package it asked for first; what else it said is compared:
  //     "npm ci failed: npm warn cleanup Failed to remove some directories [\nnpm warn cleanup   [\n…npm error code ENOTCACHED\nnpm error request to https://registry.npmjs.org/send failed…"
  //   the folder of the version's own checkout (…\wt\P\…), which capture-fixture.js writes below;
  //   the fake's `date` header, which --include-headers prints.
  const own = (text) => String(text).replace(/npm warn cleanup(?:[^"\\]|\\[^n])*(?:\\n)?/g, '').replace(/(?<=npm error request to https:\/\/registry\.npmjs\.org\/)[@\w./%-]+/g, '<package>').replace(/\\wt\\[PT](?:-[0-9a-f]+)?\\/g, '\\wt\\<version>\\').replace(/"date":"[^"]*"/g, '"date":"<date>"');
  for (const d of differences) {
    if (!['stdout', 'fileOps'].includes(d.part) || d.change !== 'removed' || own(d.before) === d.before) continue;
    const twin = left.find((x) => x.part === d.part && x.change === 'added' && x.scenario === d.scenario && x.at === d.at && own(x.after) === own(d.before));
    if (twin) { drop(d); drop(twin); }
  }
  return { differences: left };
}

/**
 * The verdict on differences. `whole`: every scenario of these plugins ran, so an entry about one that did not is about nothing; a narrowed run says nothing about it.
 */
function judged(cli, all, entries, scenarioIds, { platform = process.platform, whole = [] } = {}) {
  const known = new Set(scenarioIds);
  const gone = (e) => (e && e.match && Array.isArray(e.match.scenarios) ? e.match.scenarios : []).filter((s) => !known.has(s) && whole.includes(/^pcf-/.test(s) ? 'pcf' : 'model-apps'));
  const problems = [...cli.validateApproved({ entries }, { scenarioIds }).filter((p) => !/names an unknown scenario/.test(p)), ...entries.flatMap((e) => gone(e).map((s) => `${e.id} (${e.unit}) names the scenario ${s}, which did not run`))];
  // An entry about more scenarios than this run made is held to those it made.
  const held = entriesWithoutDrawn(entries).filter((e) => e && e.match && Array.isArray(e.match.scenarios) && e.match.scenarios.some((s) => known.has(s))).map((e) => ({ ...e, match: { ...e.match, scenarios: e.match.scenarios.filter((s) => known.has(s)) } }));
  const verdict = cli.applyApproved(all, held, platform);
  // The id of a row is its place in the list: what it says of one that fits no more is the row itself.
  const rowOf = (x) => { const { unit, match } = entries.find((e) => e.id === x.id); return { ...x, row: `${unit}: ${match.part} ${match.change} ${match.subject}`.slice(0, 300) }; };
  return { problems, verdict: { ...verdict, stale: verdict.stale.map(rowOf), overBroad: verdict.overBroad.map(rowOf) } };
}

module.exports = { differencesOf, withVersionOf, withoutDrawn, entriesWithoutDrawn, namedRecords, withoutVolatile, judged };
