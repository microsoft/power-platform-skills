'use strict';
// The recording comparison: when the vendored SDK bundle is replaced, every stored recording is recorded again with the newer bundle
// and compared here with today's, scenario by scenario. The newer bundle may READ more or less (a listed class of read, see
// recording-read-classes.js); it may not WRITE anything else, in any other order, with any other body or header, nor end any other way.
//
// What is compared, per scenario:
//   writes  every request that is not a GET, in order: method, URL, headers, body (a batch's parts included). Equal or a difference.
//   reads   every GET, as a multiset (a read moved among other reads is not a difference): method, URL, headers. Each read added or
//           removed must match a class of recording-read-classes.js for that change and that place, or it is a difference.
//   exit    how the run ended: the exit code (route, download, teardown plan), the run's end (replay trace), its outcome (capture).
//   output  what the run delivers: a download's or plan's stdout (the spec summary; the dry-run `plan` itself) and every file it leaves
//           outside the workspace (`out/app-spec.json`, `out/pages/**`); a plan's file effects outside temporary storage (a dry run
//           that writes the workspace is a difference); every field of a theme replay's capture (`theme`, `themeLines`, `specSha256`, …).
//   pin     an approved difference's facts (download and teardown-plan `<case>.approved.json`), except its digest: that digests a record
//           derived from goldens that are compared themselves, so it changes whenever they do and says nothing more.
// What is NOT compared: what the environment answered (the fakes answer), a route run's stdout and stderr, stderr anywhere, which
// socket a request left on, the transport's policy, and every workspace file event — a newer bundle's storage writes more files and
// names its temporary files with minted ids (route `mark`, `dir` and `file` events; `.maker-workspace/` files and temporary-storage
// effects of a download or plan; a replay trace's `file` lines).
//
// Minted ids are relabelled by first appearance, so the same run with more ids minted before it (by those file names) compares equal:
//   route         `dec0de00-0000-4000-8000-<counter>` (minted by the run) and `5eed0000-0000-4000-8000-<counter>` (by its set-up)
//                 become <minted:N> and <setup:N>; every other GUID is a fixture's and is kept as it is;
//   download, plan `00000000-0000-4000-8000-<counter>` (the seeded stream the fakes and the build draw from) becomes <seeded:N>;
//   replay trace  <newN> (minted in the run, numbered by when) becomes <new:N>, and every raw GUID <id:N>: a raw GUID there was minted
//                 by an earlier phase from the same seeded stream, so it moves when that phase mints more; schedules and trails already
//                 mask every GUID as <id>.
// Labels are given in the order of the WRITES first, then the reads, the end and the outputs: an added read that names a row before
// the write that first names it does not renumber the writes. A download or plan, which writes nothing, numbers its ids in the order
// it sent its requests instead, so a write it should not send does not renumber every read after it. A relabelled id that appears once is compared by where it appears, not by value —
// which is right for a minted value, and means a write that names a fresh id where today's named another fresh id is not a difference.
// A replay trace digests each write body with minted ids by their numbers, so when the WRITES' numbering moved (a read naming another
// id does not count), the digest from the replay's schedule (every id masked) stands in for it; a write that changes only which row
// its body names is then not seen in a replay — the route recordings, which keep the body text, show it. The output says how many
// writes matched that way, so the limit is visible when it is in play.
const fs = require('node:fs');
const path = require('node:path');
const { recordingsDir } = require('./recordings-dir.js');
const { fixtureNames, linesOf } = require('./route-oracle-kit.js');
const { ID_PREFIX } = require('./route-oracle-recorder.js');
const { READ_CLASSES, TO_CONFIRM } = require('./recording-read-classes.js');

const SETS = Object.freeze(['route', 'download', 'replay', 'teardown-plan']);
const GOLDEN_TEARDOWN_PLAN = path.join(__dirname, '..', 'golden', 'teardown-plan-oracle');

function defaultDir(set) {
  if (set === 'route') return recordingsDir('route-oracle');
  if (set === 'download') return recordingsDir('download-oracle');
  if (set === 'replay') return recordingsDir('schedule-replay');
  if (set === 'teardown-plan') return GOLDEN_TEARDOWN_PLAN;
  throw new Error(`unknown recording set ${set}: one of ${SETS.join(', ')}`);
}

// ---- ids ------------------------------------------------------------------------------------------------------------------------------

const hexId = (prefix) => new RegExp(`${prefix.replace(/[-]/g, '\\-')}[0-9a-f]{12}`, 'gi');
// The set-up prefix is the recorder's (route-oracle-recorder.js SETUP_ID_PREFIX), which it does not export.
const ROUTE_IDS = [{ re: hexId(ID_PREFIX), ns: 'minted' }, { re: hexId('5eed0000-0000-4000-8000-'), ns: 'setup' }];
const SEEDED_IDS = [{ re: hexId('00000000-0000-4000-8000-'), ns: 'seeded' }];
const GUID = /\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?/gi;
const TRACE_IDS = [{ re: /<new(\d+)>/g, ns: 'new' }, { re: GUID, ns: 'id' }];

// One relabelling per scenario: each pattern's ids numbered in the order `apply` first meets them. `signature` says which raw id got
// which label, so two runs whose minted numbering differs can be told apart from two that minted alike.
function relabeller(patterns) {
  const maps = patterns.map(() => new Map());
  const apply = (text) => patterns.reduce((out, { re, ns }, i) => out.replace(re, (raw) => {
    const key = raw.replace(/[{}]/g, '').toLowerCase();
    if (!maps[i].has(key)) maps[i].set(key, `<${ns}:${maps[i].size + 1}>`);
    return maps[i].get(key);
  }), String(text));
  return { apply, signature: () => JSON.stringify(maps.map((m) => [...m])) };
}

// ---- projections ----------------------------------------------------------------------------------------------------------------------
// A projection: { writes: [{ target, line, body, alt }], reads: [{ method, target, headers }], exit: [text], outputs: [{ name, text }],
// pin: text|null, ids }. `ids` is the relabelling of the writes alone: it moves only when the writes' own ids were numbered otherwise.

const isRead = (method) => String(method).toUpperCase() === 'GET';

// `sent`: the requests in the order they were sent, when the ids are numbered in that order rather than the writes' first.
function relabelled(patterns, writes, reads, exit, outputs = [], sent = []) {
  const rl = relabeller(patterns);
  for (const text of sent) rl.apply(text);
  const w = writes.map((x) => ({ target: rl.apply(x.target), line: rl.apply(x.line), body: rl.apply(x.body), alt: x.alt == null ? null : x.alt }));
  const ids = rl.signature();
  const r = reads.map((x) => ({ method: x.method, target: rl.apply(x.target), headers: rl.apply(x.headers) }));
  const e = exit.map((x) => rl.apply(x));
  const o = outputs.map((x) => ({ name: rl.apply(x.name), text: rl.apply(x.text) }));
  return { writes: w, reads: r, exit: e, outputs: o, pin: null, ids };
}

// A route recording's lines (route-oracle-kit.js linesOf). A send, as the recorder writes it:
//   {"ev":"send","op":"POST https://…/PublishXml","call":2,"attempt":1,"offer":null,"method":"POST","url":"https://…/PublishXml",
//    "headers":[["Content-Type","string","application/json; charset=utf-8"],…],"policy":{…},"body":{"text":"…","bytes":109,"sha256":"…"},
//    "parts":["1 POST https://… HTTP/1.1",…]}
// `body` is null for none; `parts` (a batch's request lines) only on a batch. Headers keep their casing and order: both are on the wire.
function projectRoute(lines) {
  const headerText = (headers) => ` {${(headers || []).map(([name, type, value]) => (type === 'string' ? `${name}: ${value}` : `${name}:${type} ${value}`)).join('; ')}}`;
  const bodyText = (s) => {
    const body = s.body == null ? '' : typeof s.body.text === 'string' ? s.body.text : `sha256:${s.body.sha256}`;
    return Array.isArray(s.parts) ? `${body}\nparts: ${s.parts.join(' | ')}` : body;
  };
  const sends = lines.filter((l) => l && l.ev === 'send');
  const writes = sends.filter((s) => !isRead(s.method)).map((s) => ({ target: `${s.method} ${s.url}`, line: `${s.method} ${s.url}${headerText(s.headers)}`, body: bodyText(s) }));
  const reads = sends.filter((s) => isRead(s.method)).map((s) => ({ method: 'GET', target: s.url, headers: headerText(s.headers) }));
  const exit = lines.filter((l) => l && (l.ev === 'exit' || l.ev === 'end'))
    .map((l) => (l.ev === 'exit' ? `exit ${l.code}` : `end ${l.status}${l.cancelled ? ' cancelled' : ''}`));
  return relabelled(ROUTE_IDS, writes, reads, exit);
}

// A download or teardown-plan golden (download-oracle.js, teardown-plan-oracle.js): `requests` one line each,
//   GET https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI [h1]
//   POST https://…/x [h2] body "{\"a\":1}"        (a body: its text, JSON-quoted, or `body64 <base64>`)
// with the header list each names in `headerSets` (raw `Name: value` pairs, in order).
const REQUEST_LINE = /^(\S+) (\S+) \[(h\d+)\](?: (body|body64) (.*))?$/;
function projectRecord(record) {
  const parsed = (record.requests || []).map((line) => {
    const m = REQUEST_LINE.exec(line);
    if (!m || !Array.isArray((record.headerSets || {})[m[3]])) throw new Error(`a request line this comparison cannot read: ${String(line).slice(0, 160)}`);
    return { method: m[1], url: m[2], headers: ` {${record.headerSets[m[3]].join('; ')}}`, body: m[4] ? `${m[4]} ${m[5]}` : '' };
  });
  const writes = parsed.filter((r) => !isRead(r.method)).map((r) => ({ target: `${r.method} ${r.url}`, line: `${r.method} ${r.url}${r.headers}`, body: r.body }));
  const reads = parsed.filter((r) => isRead(r.method)).map((r) => ({ method: 'GET', target: r.url, headers: r.headers }));
  return relabelled(SEEDED_IDS, writes, reads, [`exit ${record.exit}`], recordOutputs(record), parsed.map((r) => `${r.url}${r.headers}${r.body}`));
}

// What a download or plan delivers. `files` maps each path left in the work folder to its entry ({folder}, {text}, {link}, {text, names}):
//   "out/app-spec.json": { "text": "{\"schemaVersion\":2,…}" }      compared
//   "out/.maker-workspace/last-applied.json": { "text": "…" }       not: the workspace (see the top of this file)
// `effects` (a plan's file system calls, in order) name temporary storage as `<work>/tmp/…` or `<mkdtempN>/…`, and a call's result as
//   "  = <mkdtemp1>"
// — both not compared; any other effect (a write to the app folder or its workspace in a dry run) is, one entry per repeat, unordered:
// the order the storage layer touches files in is its own.
const WORKSPACE = /(^|\/)\.maker-workspace(\/|$)/;
const TEMPORARY_EFFECT = /<work>\/tmp(\/|\b)|<mkdtemp\d+>|^\s+= /;
function recordOutputs(record) {
  const outputs = [];
  if (record.stdout !== undefined) outputs.push({ name: 'stdout', text: String(record.stdout) });
  for (const [name, entry] of Object.entries(record.files || {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!WORKSPACE.test(name)) outputs.push({ name: `file ${name}`, text: JSON.stringify(entry) });
  }
  const repeats = new Map();
  for (const effect of record.effects || []) {
    if (TEMPORARY_EFFECT.test(effect)) continue;
    repeats.set(effect, (repeats.get(effect) || 0) + 1);
    outputs.push({ name: `effect ${effect} #${repeats.get(effect)}`, text: '' });
  }
  return outputs;
}

// An approved difference's pin: its facts, without the digest of the record it derives (see the top of this file).
function projectPin(pin) {
  const { recordSha256, ...facts } = pin;
  return { writes: [], reads: [], exit: [], outputs: [], pin: JSON.stringify(facts), ids: '' };
}

// A schedule replay's merged trace (replay-trace.js) with its schedule (schedule-replay.js). The trace lines read here:
//   s19 POST /$batch #16cbce0f96e7 content-type=multipart/mixed;boundary=batch_<new101>    a send, numbered in the order asked: digest
//                                                                                          of its body (`-`: none), then what it
//                                                                                          carried besides
//   s4 GET /appmodules?$select=uniquename&$filter=appmoduleid eq b721eb5f-…&$top=1 #-     the target is decoded: it holds spaces
//   settled: threw / end value ok=true #f067a6a0558c                                       how the run ended; the last digest is the
//                                                                                          whole outcome's, with minted ids by number
// Every other line (a release `  <- s19 200 #…`, file, log, stderr, warn, timer) is not a request on the wire, and the order the
// answers were released in is the schedule's choice, not the plugin's: the plugin's order is the order it asked.
// The schedule holds one line per release: `<askedAfter> a<attempt> <METHOD> <target> #<digest> o<occurrence>`, e.g.
//   21 a1 POST /EntityDefinitions(LogicalName='contoso_project')/Attributes #0b59a776cbae o1
// its target and digest with EVERY id masked as <id>, o<k> the k-th repeat of that same masked request, in the order the replay
// released them (not the order asked). A send finds its line by method and masked target and, among several (three columns created
// on one table), by when it was asked: askedAfter counts the sends before it in an in-order replay and the answers released before it
// in a seeded one, and the trace gives both. A send that has no single digest that way has no stand-in, and is compared by its own.
const DIGEST = '(-|raw:[0-9a-f]+|[0-9a-f]{12})';
const TRACE_SEND = new RegExp(`^s(\\d+) ([A-Z]+) (.+?) #${DIGEST}(?: (.*))?$`);
const TRACE_RELEASE = /^\s+<- /;
const SCHEDULE_LINE = new RegExp(`^(\\d+) a(\\d+) ([A-Z]+) (.+?) #${DIGEST} o(\\d+)$`);
function projectTrace(traceText, scheduleText) {
  const scheduled = new Map();
  let lines = 0;
  for (const line of String(scheduleText).replace(/\r\n/g, '\n').split('\n').filter(Boolean)) {
    const m = SCHEDULE_LINE.exec(line);
    if (!m) throw new Error(`a schedule line this comparison cannot read: ${line.slice(0, 160)}`);
    lines += 1;
    if (m[2] !== '1') continue;
    const key = `${m[3]} ${maskAll(m[4])}`;
    if (!scheduled.has(key)) scheduled.set(key, []);
    scheduled.get(key).push({ askedAfter: Number(m[1]), digest: m[5] });
  }
  const one = (candidates) => (new Set(candidates.map((c) => c.digest)).size === 1 ? candidates[0].digest : null);
  const sends = [];
  const exit = [];
  let released = 0;
  for (const line of String(traceText).replace(/\r\n/g, '\n').split('\n')) {
    const m = TRACE_SEND.exec(line);
    if (m) {
      const candidates = scheduled.get(`${m[2]} ${maskAll(m[3])}`);
      const before = sends.length;
      const alt = !candidates ? undefined : one(candidates) ?? one(candidates.filter((c) => c.askedAfter === released || c.askedAfter === before)) ?? null;
      sends.push({ n: m[1], method: m[2], target: m[3], digest: m[4], notes: m[5] ? ` ${m[5]}` : '', alt });
    } else if (TRACE_RELEASE.test(line)) released += 1;
    else if (line.startsWith('settled:')) exit.push(line);
    else if (line.startsWith('end ')) exit.push(line.replace(new RegExp(` #${DIGEST}$`), ''));
  }
  // A recorded trace and its schedule always pair, so a send with no line there is a parser fault, not a finding. A hand-made trace
  // in a test may add a send, which is then compared by its own digest.
  const unpaired = sends.find((s) => s.alt === undefined);
  if (unpaired && sends.length === lines) throw new Error(`send s${unpaired.n} of the trace has no line in its schedule`);
  const writes = sends.filter((s) => !isRead(s.method)).map((s) => ({ target: `${s.method} ${s.target}`, line: `${s.method} ${s.target}${s.notes}`, body: s.digest, alt: s.alt == null ? null : s.alt }));
  const reads = sends.filter((s) => isRead(s.method)).map((s) => ({ method: 'GET', target: s.target, headers: s.notes }));
  return relabelled(TRACE_IDS, writes, reads, exit);
}

// A lifecycle trail (lifecycle-trail-format.js trailOf): the requests between two publishes, counted, ids already masked as <id>:
//   # 136 requests, 0 publishes
//   ## after the last publish
//     4x GET /EntityDefinitions(<id>)?$select=LogicalName,IsCustomEntity -> 200
//   # shapes
//   <one line per body shape a write refers to>
// A GET line is that many reads, each placed in its span; any other line is a write, kept whole and in order.
const TRAIL_LINE = /^\s+(\d+)x ([A-Z]+) (.+?) -> (\S+)$/;
function projectTrail(text) {
  const writes = [];
  const reads = [];
  let span = '';
  let shapes = false;
  for (const line of String(text).replace(/\r\n/g, '\n').split('\n')) {
    if (!line.trim()) continue;
    if (line === '# shapes') { shapes = true; continue; }
    if (line.startsWith('## ')) { span = line.slice(3); continue; }
    if (line.startsWith('# ')) continue;
    if (shapes) { writes.push({ target: `shape ${line.trim()}`, line: `shape ${line.trim()}`, body: '' }); continue; }
    const m = TRAIL_LINE.exec(line);
    if (!m) throw new Error(`a trail line this comparison cannot read: ${line.slice(0, 160)}`);
    if (isRead(m[2])) for (let i = 0; i < Number(m[1]); i += 1) reads.push({ method: 'GET', target: m[3], headers: ` -> ${m[4]} in ${span}` });
    else writes.push({ target: `${span} | ${m[2]} ${m[3]}`, line: `${span} | ${m[1]}x ${m[2]} ${m[3]} -> ${m[4]}`, body: '' });
  }
  return relabelled([], writes, reads, []);
}

// A theme download's capture: the result the replayed download answered, one JSON object —
//   { "ok": true, "code": null, "theme": {…}, "minimumPluginVersion": "…", "themeWebResources": […], "themeLines": […], "specSha256": "…" }
// `ok` and `code` are how it ended; every other field is what it delivered, compared as it is.
function projectCapture(text) {
  const said = JSON.parse(text);
  const outputs = Object.keys(said).filter((k) => k !== 'ok' && k !== 'code').sort().map((k) => ({ name: `capture ${k}`, text: JSON.stringify(said[k]) }));
  return { writes: [], reads: [], exit: [`ok ${JSON.stringify(said.ok)}`, `code ${JSON.stringify(said.code)}`], outputs, pin: null, ids: '' };
}

// ---- loading a set --------------------------------------------------------------------------------------------------------------------

const readText = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

function loadSet(set, dir) {
  const out = new Map();
  if (set === 'route') {
    for (const operation of fs.readdirSync(dir).sort()) {
      const sub = path.join(dir, operation);
      if (!fs.statSync(sub).isDirectory()) continue;
      for (const name of fixtureNames(sub)) out.set(`${operation}/${name}`, projectRoute(linesOf(sub, name)));
    }
    return out;
  }
  if (set === 'download' || set === 'teardown-plan') {
    for (const file of fs.readdirSync(dir).sort()) {
      if (!file.endsWith('.json')) throw new Error(`${set}: a file this comparison does not know: ${file}`);
      const json = JSON.parse(readText(path.join(dir, file)));
      if (file.endsWith('.approved.json')) out.set(file.slice(0, -'.json'.length), projectPin(json));
      else out.set(file.slice(0, -'.json'.length), projectRecord(json));
    }
    return out;
  }
  if (set === 'replay') {
    const files = new Set(fs.readdirSync(dir));
    for (const file of [...files].sort()) {
      let m;
      if ((m = /^(.+)\.trace\.txt$/.exec(file))) {
        const schedule = `${m[1]}.schedule.txt`;
        if (!files.has(schedule)) throw new Error(`replay: ${file} has no ${schedule}`);
        out.set(m[1], projectTrace(readText(path.join(dir, file)), readText(path.join(dir, schedule))));
      } else if ((m = /^(.+)\.schedule\.txt$/.exec(file))) {
        if (!files.has(`${m[1]}.trace.txt`)) throw new Error(`replay: ${file} has no trace`);
      } else if ((m = /^(.+)\.trail\.txt$/.exec(file))) out.set(`${m[1]}.trail`, projectTrail(readText(path.join(dir, file))));
      else if ((m = /^(.+)\.capture\.txt$/.exec(file))) out.set(`${m[1]}.capture`, projectCapture(readText(path.join(dir, file))));
      else throw new Error(`replay: a file this comparison does not know: ${file}`);
    }
    return out;
  }
  throw new Error(`unknown recording set ${set}: one of ${SETS.join(', ')}`);
}

// ---- reads and their classes ----------------------------------------------------------------------------------------------------------

const decode = (text) => { try { return decodeURIComponent(text); } catch { return text; } };
const stripRoot = (target) => String(target).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/data\/v\d+(\.\d+)?/, '');
const maskAll = (text) => text.replace(/<(?:[a-z]+:\d+|id|new\d+)>/g, '<id>').replace(GUID, '<id>');
// A read as the classes match it: `GET /path?query`, the query decoded, every id `<id>`.
const matchText = (read) => `${read.method} ${maskAll(decode(stripRoot(read.target)))}`;
const readKey = (read) => `${read.method} ${read.target}${read.headers}`;
// A class's `where` entry is a prefix of `<set>/<scenario>` ending at a `/`, `.` or `-`: `replay/theme` is every theme replay
// (`replay/theme.in-order`, `replay/theme-logo.trail`, …), `route/build` every route build recording.
const inPlace = (cls, where) => cls.where.some((w) => where === w || ['/', '.', '-'].some((sep) => where.startsWith(`${w}${sep}`)));

// The read with `columns` taken out of its $select, decoded; null when it does not select every one of them or selects nothing else.
function narrowed(read, columns) {
  const text = decode(read.target);
  const at = text.indexOf('?');
  if (at < 0) return null;
  const params = text.slice(at + 1).split('&');
  const i = params.findIndex((p) => p.startsWith('$select='));
  if (i < 0) return null;
  const selected = params[i].slice('$select='.length).split(',');
  if (!columns.every((c) => selected.includes(c))) return null;
  const kept = selected.filter((c) => !columns.includes(c));
  if (!kept.length) return null;
  params[i] = `$select=${kept.join(',')}`;
  return `${text.slice(0, at)}?${params.join('&')}`;
}

function multisetDiff(base, tip) {
  const counts = new Map();
  for (const r of base) counts.set(readKey(r), (counts.get(readKey(r)) || 0) + 1);
  const added = [];
  for (const r of tip) {
    const k = readKey(r);
    if (counts.get(k) > 0) counts.set(k, counts.get(k) - 1);
    else added.push(r);
  }
  const left = new Map(counts);
  const removed = [];
  for (const r of base) {
    const k = readKey(r);
    if (left.get(k) > 0) { left.set(k, left.get(k) - 1); removed.push(r); }
  }
  return { added, removed };
}

function classifyReads(base, tip, { scenario, where, classes }) {
  const differences = [];
  const listed = [];
  let { added, removed } = multisetDiff(base, tip);
  // The same read sent with other headers (or, in a trail, answered otherwise or in another span) is one read CHANGED: a class names a
  // read's target, not its headers, so no class may excuse it — not even one that lets the read come and go (`either`).
  for (const a of [...added]) {
    const at = removed.findIndex((r) => r.method === a.method && r.target === a.target);
    if (at < 0) continue;
    differences.push({ scenario, kind: 'read', change: 'changed', line: `${a.method} ${a.target}${a.headers}`, was: `${removed[at].method} ${removed[at].target}${removed[at].headers}` });
    removed = removed.filter((_, i) => i !== at);
    added = added.filter((x) => x !== a);
  }
  for (const cls of classes.filter((c) => c.kind === 'widened-select' && inPlace(c, where))) {
    const keep = [];
    for (const a of added) {
      const narrow = cls.target.test(matchText(a)) ? narrowed(a, cls.columns) : null;
      const at = narrow === null ? -1 : removed.findIndex((r) => r.method === a.method && r.headers === a.headers && decode(r.target) === narrow);
      if (at < 0) { keep.push(a); continue; }
      listed.push({ scenario, class: cls.name, status: cls.status, change: 'widened', read: matchText(a), was: matchText(removed[at]) });
      removed = removed.filter((_, i) => i !== at);
    }
    added = keep;
  }
  const place = (read, change) => {
    const cls = classes.find((c) => c.kind === 'read' && (c.change === 'either' || c.change === change) && inPlace(c, where) && c.target.test(matchText(read)));
    if (cls) listed.push({ scenario, class: cls.name, status: cls.status, change, read: matchText(read) });
    else differences.push({ scenario, kind: 'read', change, line: `${read.method} ${read.target}${read.headers}` });
  };
  removed.forEach((r) => place(r, 'removed'));
  added.forEach((r) => place(r, 'added'));
  return { differences, listed };
}

// ---- writes ---------------------------------------------------------------------------------------------------------------------------

// The writes' differences, from a longest common subsequence: between two matched writes, a removed and an added write to the same
// target pair as one `changed` (its headers or body differ); the rest are `removed` (at its index in today's) or `added` (in the new).
function diffWrites(base, tip, same) {
  const n = base.length;
  const m = tip.length;
  const table = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) table[i][j] = same(base[i], tip[j]) ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const out = [];
  let block = { removed: [], added: [] };
  // Pairs a removed and an added write first by the same method and URL, then by the same method alone (a write that names another row).
  const flush = () => {
    const changed = [];
    for (const sameTarget of [true, false]) {
      for (const r of [...block.removed]) {
        const at = block.added.findIndex((a) => (sameTarget ? a.write.target === r.write.target : a.write.target.split(' ')[0] === r.write.target.split(' ')[0]));
        if (at < 0) continue;
        const [a] = block.added.splice(at, 1);
        block.removed.splice(block.removed.indexOf(r), 1);
        changed.push({ change: 'changed', at: a.at, line: a.write.line, was: r.write.line, bodyDiffers: r.write.body !== a.write.body });
      }
    }
    out.push(...changed.sort((x, y) => x.at - y.at));
    for (const r of block.removed) out.push({ change: 'removed', at: r.at, line: r.write.line });
    for (const a of block.added) out.push({ change: 'added', at: a.at, line: a.write.line });
    block = { removed: [], added: [] };
  };
  let i = 0;
  let j = 0;
  // Matched writes whose own digests differ: equal only through the schedule's masked digest (see the top of this file).
  let maskedOnly = 0;
  while (i < n || j < m) {
    if (i < n && j < m && same(base[i], tip[j])) {
      flush();
      if (base[i].body !== tip[j].body) maskedOnly += 1;
      i += 1;
      j += 1;
    } else if (j >= m || (i < n && table[i + 1][j] >= table[i][j + 1])) { block.removed.push({ at: i, write: base[i] }); i += 1; } else { block.added.push({ at: j, write: tip[j] }); j += 1; }
  }
  flush();
  return { diffs: out, maskedOnly };
}

// ---- comparing ------------------------------------------------------------------------------------------------------------------------

// Outputs by name: one gone, one new, or one whose text differs.
function diffOutputs(base = [], tip = []) {
  const before = new Map(base.map((o) => [o.name, o.text]));
  const after = new Map(tip.map((o) => [o.name, o.text]));
  const out = [];
  for (const [name, text] of before) {
    if (!after.has(name)) out.push({ change: 'removed', line: name });
    else if (after.get(name) !== text) out.push({ change: 'changed', line: `${name}: ${after.get(name)}`, was: `${name}: ${text}` });
  }
  for (const name of after.keys()) if (!before.has(name)) out.push({ change: 'added', line: name });
  return out;
}

// `where` is `<set>/<scenario>`, the place the read classes are scoped by.
function compareScenario(base, tip, { scenario, where, classes = READ_CLASSES }) {
  const differences = [];
  if ((base.pin ?? null) !== (tip.pin ?? null)) differences.push({ scenario, kind: 'pin', change: 'changed', line: `${base.pin} -> ${tip.pin}` });
  // The schedule's masked digest stands in for a trace's body digest only when the writes' minted numbering moved.
  const numberingMoved = base.ids !== tip.ids;
  const same = (a, b) => a.line === b.line && (a.body === b.body || (numberingMoved && a.alt != null && a.alt === b.alt));
  const writes = diffWrites(base.writes, tip.writes, same);
  for (const d of writes.diffs) differences.push({ scenario, kind: 'write', ...d });
  const reads = classifyReads(base.reads, tip.reads, { scenario, where, classes });
  differences.push(...reads.differences);
  if (JSON.stringify(base.exit) !== JSON.stringify(tip.exit)) differences.push({ scenario, kind: 'exit', change: 'changed', line: `${base.exit.join(' / ')} -> ${tip.exit.join(' / ')}` });
  for (const d of diffOutputs(base.outputs, tip.outputs)) differences.push({ scenario, kind: 'output', ...d });
  return { differences, listed: reads.listed, maskedOnly: writes.maskedOnly };
}

function compareSets(set, { base = defaultDir(set), tip, classes = READ_CLASSES } = {}) {
  if (!tip) throw new Error('compareSets: the recordings to compare with today\'s (tip) are required');
  const before = loadSet(set, base);
  const after = loadSet(set, tip);
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  const differences = [];
  const listed = [];
  let maskedOnly = 0;
  for (const scenario of names) {
    if (!after.has(scenario)) { differences.push({ scenario, kind: 'scenario', change: 'removed', line: 'not recorded' }); continue; }
    if (!before.has(scenario)) { differences.push({ scenario, kind: 'scenario', change: 'added', line: 'recorded only in the new set' }); continue; }
    const result = compareScenario(before.get(scenario), after.get(scenario), { scenario, where: `${set}/${scenario}`, classes });
    differences.push(...result.differences);
    listed.push(...result.listed);
    maskedOnly += result.maskedOnly;
  }
  return { set, scenarios: names.length, differences, listed, maskedOnly, classes };
}

// The summary, each difference, each listed read — a read excused by a class not yet confirmed from a recording tagged [TO CONFIRM],
// since such a class is wider than the read it was written for — then the classes still to confirm for this set and, for replays,
// the two limits of the replay comparison, so neither is forgotten at the switch.
function formatResult(result) {
  const unconfirmed = result.listed.filter((l) => l.status === TO_CONFIRM);
  const out = [`${result.set}: ${result.scenarios} scenarios, ${result.differences.length ? `${result.differences.length} differences` : 'no difference'}, ${result.listed.length} listed reads${unconfirmed.length ? `, ${unconfirmed.length} to confirm at the switch` : ''}`];
  for (const d of result.differences) {
    const at = Number.isInteger(d.at) ? ` at ${d.at}` : '';
    const body = d.bodyDiffers ? ' (body differs)' : '';
    out.push(`  ${d.scenario}: ${d.kind} ${d.change}${at}: ${String(d.line).slice(0, 300)}${body}`);
    if (d.change === 'changed' && d.was && d.was !== d.line) out.push(`      was: ${String(d.was).slice(0, 300)}`);
  }
  for (const l of result.listed) out.push(`  listed ${l.status === TO_CONFIRM ? '[TO CONFIRM] ' : ''}${l.scenario}: ${l.class} ${l.change}: ${l.read}${l.was ? ` (was ${l.was})` : ''}`);
  const pending = (result.classes || READ_CLASSES).filter((c) => c.status === TO_CONFIRM && c.where.some((w) => w === result.set || w.startsWith(`${result.set}/`)));
  if (pending.length) out.push(`  classes to confirm at the switch: ${pending.map((c) => c.name).join(', ')} — narrow each to the read the newer bundle sends, then mark it seen`);
  if (result.set === 'replay') {
    out.push(`  limit: ${result.maskedOnly || 0} replay writes matched only by their schedule's id-masked digest (which row a body names is not compared there; the route set compares it)`);
    out.push('  limit: raw GUIDs in replay traces are relabelled, so a fixture id swapped for one seen nowhere else is not caught here (the route set keeps fixture ids)');
  }
  return `${out.join('\n')}\n`;
}

// node scripts/tests/helpers/recording-compare.js <route|download|replay|teardown-plan> --tip <dir> [--base <dir>]
// Exit 0: no difference; 1: a difference; 2: the arguments.
if (require.main === module) {
  const args = process.argv.slice(2);
  const value = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const set = args[0];
  if (!SETS.includes(set) || !value('--tip')) {
    process.stderr.write(`usage: recording-compare.js <${SETS.join('|')}> --tip <dir> [--base <dir>]\n`);
    process.exitCode = 2;
  } else {
    const result = compareSets(set, { base: value('--base') || defaultDir(set), tip: value('--tip') });
    process.stdout.write(formatResult(result));
    process.exitCode = result.differences.length ? 1 : 0;
  }
}

module.exports = {
  SETS, defaultDir, loadSet, compareSets, compareScenario, formatResult,
  projectRoute, projectRecord, projectPin, projectTrace, projectTrail, projectCapture, matchText, inPlace,
};
