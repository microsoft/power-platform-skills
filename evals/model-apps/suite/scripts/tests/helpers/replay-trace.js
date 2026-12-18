'use strict';
// The merged trace of a schedule replay (schedule-replay.js) as canonical text, and the invariants every trace must hold whatever the
// schedule.
//
// One line per observable event, in the order it happened, for the whole run — every attempt, retry, settlement and clean-up:
//   s12 PATCH /savedqueries(<new3>) #1a2b3c4d5e6f solution=contoso_kitchen if-match=W/"<n>"   a request handed to the transport (s<n>)
//   s12 POST /PublishXml #… publish=importexportxml(entities(entity=contoso_task))   a publish, with everything it names
//   s12 RESEND after 503 …                                                          the same request again, after an answer to it that failed
//     <- s12 204 #0f1e2d3c4b5a                                                      the replay released its answer (the schedule's step),
//                                                                                   with a digest of what the environment answered
//   refused POST /PublishXml #… solution=…                                          answered by the publication barrier's gate, unsent
//   held PATCH /workflows(<id>) #…                                                  offered above the gate, waiting (on a mark) before it
//                                                                                   was handed to the transport: a send follows
//   mark dispatching_<effect>                                                       a mark the code asked the replay to record (a completion)
//     <- marked dispatching_<effect>                                                the replay released it (FAILED <reason>: it failed)
//   file write .maker-workspace/page-ownership.pending.<hash1>.json #c0ffee00aa11    a durable record written (create | write | replace |
//                                                                                   append | remove | rename | link | copy), with its content
//   file create FAILED EEXIST .maker-workspace/build.lock                           an operation that failed, and why
//   log ⟳ transient error in pages — retrying …                                     a progress line (log), warning (warn) or stderr line;
//   log+ …                                                                          the further lines one call printed
//   attempt 2 after 5000ms                                                          the build's whole-run retry
//   timer 30000ms                                                                   a virtual timer the replay fired
//   settled: threw                                                                  the moment the run answered or threw, in order
//   end error BuildHalt phase=pages code=… owedPublishes=[2]#… owedPaid=absent … #…  what it answered or threw (always the last line)
//
// What is masked, so the text is the same on every machine and every run, and what is kept:
//   - the temporary root is <root>, and the process id is <pid> where the run writes it (pidSites: a `pid` field, a temporary file
//     or folder name) and nowhere else; a path under a POSIX root is written with Windows' separator (`<root>\download\app-spec.json`),
//     as the recordings, made on Windows, hold it (masker, below);
//   - a GUID the run itself minted (crypto.randomUUID during the replay, schedule-replay.js run().minted; any spelling: braces and case
//     do not matter) prints as <new1>, <new2>, … by the order it was MINTED, not where it first appears, so which minted row a request
//     names, a body links or an answer hands back is part of the text: two runs that mint the same ids but use them the other way round
//     print differently. Every other GUID prints as it is — a fixture's id, an id an earlier phase minted under the same seed — so a
//     request that names another fixed row, or an answer that hands back another id, changes the text too;
//   - a time the run itself made (an ISO time with milliseconds, or a 13-digit millisecond count, within the logical clock's span for
//     the run, schedule-replay.js run().clock) prints relative to the run's start, <t+1234>; any other time prints <time> (ISO) or
//     <ms> (a count) — it is the machine's, not the run's;
//   - a 64-digit hex hash that appears in a record's NAME (a lock named after the hash of the app folder's path, a page record named
//     after the hash of its key) changes with the temporary root, so each distinct one is <hash1>, <hash2>, …; a hash that appears only
//     in content prints as it is, so replacing it changes the text;
//   - an owner record's host name and platform print as <host> and <platform>, and its Linux-only `ns` and `start` are left out
//     (OWNER_STAMP): they describe the machine, not the run.
// Body, answer, record and outcome digests are 12 hex digits of SHA-256 over the text masked the same way (a record that is not valid
// UTF-8 is digested as its raw bytes, `raw:<digest>`), so they change exactly when the masked text does.
const crypto = require('node:crypto');
const { publishTargetsOf } = require('./lifecycle-trail-format.js');

const GUID = /\{?([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\}?/g;
// An ISO time with milliseconds (Date#toISOString) is one the run can have made; one without is printed <time> whatever it is, because
// a whole-second time compared against a span that starts at a fraction of a second would fall inside or outside it by chance.
const TIMESTAMP = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z?/g;
const EPOCH_MS = /\b1[6-9]\d{11}\b/g;
const HASH = /\b[0-9a-f]{64}\b/g;
// An owner record — a lock's token, a workspace's record (host/process-owner.js ownerStamp, as JSON.stringify writes it, with any
// field its writer adds after it: a lock's `rnd`, a workspace's `lent`) — names the machine that wrote it, e.g.
//   {"v":1,"pid":4242,"at":1700000000000,"host":"build-box","platform":"win32","rnd":"k3j2h1"}
//   {"v":1,"pid":4242,"at":1700000000000,"host":"ci-7","platform":"linux","ns":"pid:[4026531836]","start":"<boot id>:4711","rnd":"k3j2h1"}
// Its host name and platform, and on Linux its pid namespace and the process's start, are the machine's, not anything the run decides,
// so the recordings held the recording machine's and replayed only there. The host and the platform print as <host> and <platform>,
// and Linux's two members are left out, so a record reads as it did on the Windows machine the recordings were made on. Only this
// shape is touched: a `host` or `platform` anywhere else (a request body, a printed line) prints as it is.
const OWNER_STAMP = /(\{"v":\d+,"pid":\d+,"at":\d+,"host":)"(?:[^"\\]|\\.)*"(,"platform":)"[^"\\]*"(?:,"ns":"[^"\\]*")?(?:,"start":"[^"\\]*")?/g;
const digest = (data) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 12);

/**
 * The places the run writes its process id, as one global pattern for `pid`: ONLY these are masked. The id is a short run of digits,
 * so masking it wherever it stands between two separators (as this once did) also rewrote a fixture's GUID whenever its digits matched
 * a whole GUID group: with process id 2988, `…-2988-…` in an attribute's metadata id became `…-<pid>-…`, which changed that answer's
 * digest, so the held replays differed only on the runs that drew such a process id. Each site is delimited so no GUID group can match
 * it (a GUID has no dots, and its groups are 4, 4, 4 and 12 characters long):
 *   - a field that names it: `"pid": 1234`, `pid=1234` (lock and owner records);
 *   - a temporary sibling `<name>.<pid>.<suffix>.tmp`, all in one path segment (host/safe-fs.js, download-model-app.js,
 *     generate-page-manifest.js, promote-intent-pages.js, host/apply-snapshot-store.js, host/configuration-create-state.js,
 *     host/temp-workspace.js), and `<file>.tmp.<pid>.<n>` (the telemetry region cache);
 *   - a run's own folder `<prefix><pid>-<6 characters>` (host/temp-workspace.js workspaces and holds), and the `cleared-<pid>-`,
 *     `access-list-<pid>-`, `access-list-probe-<pid>-` and `skills-acl-<pid>-` names (host/apply-snapshot-store.js, host/private-folder.js,
 *     host/windows-folder-acl.js).
 */
function pidSites(pid) {
  const id = String(pid);
  if (!/^\d+$/.test(id)) throw new Error(`replay-trace: a process id is digits, got ${JSON.stringify(pid)}`);
  return new RegExp([
    `(["']?pid["']?\\s*[:=]\\s*)${id}\\b`,
    `(?<=\\.)${id}(?=\\.[^\\s/\\\\"']*\\.tmp(?![0-9A-Za-z]))`,
    `(?<=\\.tmp\\.)${id}(?=\\.\\d)`,
    `(?<=[0-9A-Za-z]-)${id}(?=-[0-9A-Za-z]{6}(?![0-9A-Za-z]))`,
    `(?<=(?:cleared|access-list|access-list-probe|skills-acl)-)${id}(?=-)`,
  ].join('|'), 'g');
}

/**
 * A stateful masker for one trace. `root` the temporary root; `clock` the run's { start, end } logical clock span; `nameHashes` the
 * set of 64-digit hashes that appear in record names (null: every hash is renamed); `minted` the GUIDs the run minted, in mint order.
 * The hash names it hands out (<hash2>) depend on the order texts are masked, so a trace masks everything in the order it prints it.
 */
function masker({ root, clock = null, nameHashes = null, minted = [], pid = process.pid } = {}) {
  const rootForms = root ? [root, root.replace(/\\/g, '/'), root.replace(/\\/g, '\\\\'), JSON.stringify(root).slice(1, -1)] : [];
  const posixRoot = Boolean(root) && !root.includes('\\');
  const pidPattern = pidSites(pid);
  const hashes = new Map();
  const hashOf = (h) => {
    if (nameHashes && !nameHashes.has(h)) return h;
    if (!hashes.has(h)) hashes.set(h, `<hash${hashes.size + 1}>`);
    return hashes.get(h);
  };
  const ids = new Map(minted.map((g, i) => [String(g).toLowerCase(), `<new${i + 1}>`]));
  const idOf = (m, g) => ids.get(g.toLowerCase()) || m;
  const inRun = (ms) => clock && clock.start !== null && clock.start !== undefined && ms >= clock.start && ms <= clock.end;
  const timeOf = (iso) => {
    const ms = /\.\d+Z$/.test(iso) ? Date.parse(iso) : NaN;
    return inRun(ms) ? `<t+${ms - clock.start}>` : '<time>';
  };
  const epochOf = (n) => (inRun(Number(n)) ? `<t+${Number(n) - clock.start}>` : '<ms>');
  return (text) => {
    let s = String(text).replace(OWNER_STAMP, '$1"<host>"$2"<platform>"');
    for (const form of rootForms) s = s.split(form).join('<root>');
    // The recordings were made on Windows, where a path the run names under its root (the download's `dir` and the spec it wrote, in
    // a download's end value) is `<root>\download\app-spec.json`; under a POSIX root the same path is `<root>/download/app-spec.json`,
    // so every outcome digest naming one differed off Windows. Measured over every in-order replay on Windows, each such path is a
    // plain string with single backslashes, never JSON-escaped text and never written with `/`, so a POSIX path under the root takes
    // the Windows separator and the recorded text is unchanged. A Windows root (it has a backslash) is left as it was.
    if (posixRoot) s = s.replace(/<root>((?:\/[^\s"'/\\]+)+)/g, (m, rest) => `<root>${rest.replace(/\//g, '\\')}`);
    return s.replace(HASH, hashOf).replace(GUID, idOf).replace(TIMESTAMP, timeOf).replace(EPOCH_MS, epochOf).replace(pidPattern, (m, label) => (label ? `${label}<pid>` : '<pid>'));
  };
}

const parseJson = (body) => {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'object' && !Buffer.isBuffer(body)) return body;
  try { return JSON.parse(String(body)); } catch { return undefined; }
};
const publishOf = (e) => (e.method === 'POST' && /^\/PublishXml\b/.test(e.target) ? publishTargetsOf((parseJson(e.body) || {}).ParameterXml) : null);
const isPublish = (e) => e.type === 'send' && publishOf(e) !== null;
const isWrite = (e) => e.type === 'send' && e.method !== 'GET' && !isPublish(e);

// The whole of a value, as canonical text: every own property (enumerable or not, symbols too — an error's `message` and `cause` are
// own non-enumerable properties) except an error's `stack`, in sorted key order; an own property holding `undefined` prints
// `undefined`, which an absent one does not; a getter prints [getter] (reading it could act); a reference to an object that contains it
// prints [cycle], but an object reached twice by two paths prints in full both times (the two paths are two facts). Strings and numbers
// go through the trace's masker.
function canonical(value, mask) {
  const ancestors = [];
  const key = (k) => (typeof k === 'symbol' ? `[${String(k)}]` : JSON.stringify(k));
  const walk = (x) => {
    if (x === undefined) return 'undefined';
    if (x === null) return 'null';
    switch (typeof x) {
      case 'string': return JSON.stringify(mask(x));
      case 'number': return Object.is(x, -0) ? '-0' : mask(String(x));
      case 'boolean': return String(x);
      case 'bigint': return `${x}n`;
      case 'symbol': return String(x);
      case 'function': return `[function ${x.name || 'anonymous'}]`;
      default: break;
    }
    if (ancestors.includes(x)) return '[cycle]';
    ancestors.push(x);
    try {
      if (Buffer.isBuffer(x)) return `Buffer(${x.length})#${digest(x)}`;
      if (x instanceof Date) return `Date(${Number.isNaN(x.getTime()) ? 'invalid' : mask(x.toISOString())})`;
      if (x instanceof Map) return `Map{${[...x].map(([k, v]) => `${walk(k)}=>${walk(v)}`).join(',')}}`;
      if (x instanceof Set) return `Set{${[...x].map(walk).join(',')}}`;
      const isError = x instanceof Error;
      // An array's `length` is kept: `['a']` and the same array with a hole after it (length 2) are two values.
      const keys = Reflect.ownKeys(x).filter((k) => !(isError && k === 'stack'));
      const strings = keys.filter((k) => typeof k === 'string').sort();
      const symbols = keys.filter((k) => typeof k === 'symbol').sort((a, b) => String(a).localeCompare(String(b)));
      const parts = [...strings, ...symbols].map((k) => {
        const d = Object.getOwnPropertyDescriptor(x, k);
        return `${key(k)}:${'value' in d ? walk(d.value) : '[getter]'}`;
      });
      const proto = Object.getPrototypeOf(x);
      const name = Array.isArray(x) ? 'Array' : proto === null ? 'null-proto' : (proto.constructor && proto.constructor.name) || 'Object';
      return `${name}{${parts.join(',')}}`;
    } finally {
      ancestors.pop();
    }
  };
  return walk(value);
}

// What the run answered or threw. The readable part: for an error, its class, phase, code, every owed-work attachment and the first
// line of its message; for a value, `ok` and the owed-work attachments. An attachment prints `absent` when the object has no such own
// property, `undefined` when it has one holding undefined, `[]` when empty, and otherwise its size or keys with a digest of the whole of
// it. The line ends with a digest of the whole outcome (canonical, above), so any change in what the caller receives changes the line.
const OWED = ['owedPublishes', 'owedPaid', 'owedLengths', 'commandStateObserver'];
function outcomeText(outcome, mask) {
  if (!outcome || (!('error' in outcome) && !('value' in outcome))) return 'end (none)';
  const has = (o, k) => o !== null && (typeof o === 'object' || typeof o === 'function') && Object.prototype.hasOwnProperty.call(o, k);
  const attachment = (o, k) => {
    if (!has(o, k)) return 'absent';
    const v = o[k];
    if (v === undefined) return 'undefined';
    if (Array.isArray(v)) return v.length ? `[${v.length}]#${digest(canonical(v, mask))}` : '[]';
    if (v && typeof v === 'object') return `{${Object.keys(v).sort().join(',')}}#${digest(canonical(v, mask))}`;
    return String(v);
  };
  if ('error' in outcome) {
    const e = outcome.error;
    const name = e && e.constructor ? e.constructor.name : typeof e;
    const parts = [`end error ${name}`, `phase=${has(e, 'phase') ? e.phase : 'absent'}`, `code=${has(e, 'code') ? e.code : 'absent'}`];
    for (const k of OWED) parts.push(`${k}=${attachment(e, k)}`);
    parts.push(`message=${JSON.stringify(mask(String(e && e.message).split('\n')[0]).slice(0, 300))}`);
    parts.push(`#${digest(canonical(e, mask))}`);
    return parts.join(' ');
  }
  const v = outcome.value;
  const result = v && typeof v === 'object' && 'result' in v ? v.result : v;
  const ok = result && typeof result === 'object' && 'ok' in result ? ` ok=${result.ok}` : '';
  const owed = result && typeof result === 'object' ? OWED.filter((k) => has(result, k)).map((k) => ` ${k}=${attachment(result, k)}`).join('') : '';
  return `end value${ok}${owed} #${digest(canonical(v, mask))}`;
}

/**
 * The canonical text of one replay. `result` is what createReplay().run answered; `root` the folder masked as <root>.
 */
function renderTrace(result, { root, title } = {}) {
  const nameHashes = new Set();
  for (const e of result.events) {
    if (e.type !== 'file') continue;
    for (const p of [e.rel, e.from]) for (const h of String(p || '').match(HASH) || []) nameHashes.add(h);
  }
  const mask = masker({ root, clock: result.clock, nameHashes, minted: result.minted || [] });
  const textDigest = (data) => {
    if (data === undefined || data === null || data === '') return '-';
    if (Buffer.isBuffer(data)) {
      const s = data.toString('utf8');
      return Buffer.from(s, 'utf8').equals(data) ? digest(mask(s)) : `raw:${digest(data)}`;
    }
    return digest(mask(typeof data === 'string' ? data : JSON.stringify(data)));
  };
  const out = [];
  const files = result.events.filter((e) => e.type === 'file').length;
  out.push(`# ${title || 'replay'}: ${result.sends} sends, ${result.releases} releases, ${files} record operations`);
  for (const e of result.events) {
    if (e.type === 'send') {
      const target = mask(e.rawTarget !== undefined ? e.rawTarget : e.target);
      const body = textDigest(e.body);
      const publish = publishOf(e);
      const notes = [...e.headers.map(mask), ...(publish !== null ? [`publish=${mask(publish)}`] : [])];
      out.push(`s${e.send}${e.resendAfter ? ` RESEND after ${e.resendAfter}` : ''} ${e.method} ${target} #${body}${notes.length ? ` ${notes.join(' ')}` : ''}`);
    } else if (e.type === 'answer') {
      const headers = (e.answerHeaders || []).map(mask);
      const answered = e.lost ? '' : ` #${e.body === undefined && !headers.length ? '-' : digest(`${mask(e.body === undefined ? '' : typeof e.body === 'string' || Buffer.isBuffer(e.body) ? String(e.body) : JSON.stringify(e.body))}\n${headers.join('\n')}`)}`;
      out.push(`  <- s${e.send} ${e.note}${answered}`);
    } else if (e.type === 'refused' || e.type === 'held') {
      const target = mask(e.rawTarget !== undefined ? e.rawTarget : e.target);
      const body = textDigest(e.body);
      const notes = (e.headers || []).map(mask);
      out.push(`${e.type} ${e.method} ${target} #${body}${notes.length ? ` ${notes.join(' ')}` : ''}`);
    } else if (e.type === 'mark') {
      out.push(`mark ${mask(e.name)}`);
    } else if (e.type === 'marked') {
      out.push(`  <- marked ${mask(e.name)}${e.failed ? ` FAILED ${mask(e.failed)}` : ''}`);
    } else if (e.type === 'file') {
      const from = e.from ? `${mask(e.from)} -> ` : '';
      const rel = mask(e.rel);
      const content = e.content !== undefined ? ` #${textDigest(e.content)}` : '';
      out.push(`file ${e.op}${e.failed ? ` FAILED ${e.failed}` : ''} ${from}${rel}${content}`);
    } else if (e.type === 'line') {
      // One call's lines: the first as `<kind> <text>`, the rest as `<kind>+ <text>`, so two calls never read as one. Trailing
      // whitespace is not kept (it would not survive an editor or a diff), and an empty line prints the kind alone.
      mask(e.text).replace(/\s+$/, '').split('\n').forEach((l, i) => {
        const text = l.replace(/\s+$/, '');
        const kind = i === 0 ? e.kind : `${e.kind}+`;
        out.push(text ? `${kind} ${text}` : kind);
      });
    } else if (e.type === 'attempt') {
      out.push(`attempt ${e.attempt} after ${e.ms}ms`);
    } else if (e.type === 'timer') {
      out.push(`timer ${e.ms}ms${e.repeat ? ' (repeating)' : ''}`);
    } else if (e.type === 'settled') {
      out.push(`settled: ${e.how}`);
    }
  }
  out.push(outcomeText(result, mask));
  return out.join('\n') + '\n';
}

// ---- invariants ------------------------------------------------------------------------------------------------------------------------
// Each answers a list of violations (strings), empty when the trace holds it. They read the structured events, not the text.

// A record that marks a dispatch is written before the request it marks is handed over. The marks the kitchen-sink build writes are the
// page backend's pending-create records (host/page-ownership-records.js): "a create of this page under this id may have reached the
// environment", written BEFORE the create is sent, under the id the build minted for the page. So: the first request in the trace that
// names a pending record's page id must come after that record.
const PENDING_PAGE = /(^|\/)page-ownership\.pending\.[0-9a-f]{64}\.json$/;
function markBeforeSend(events) {
  const violations = [];
  const firstNaming = (id, from = 0) => {
    const needle = id.toLowerCase();
    for (let i = from; i < events.length; i += 1) {
      const e = events[i];
      if (e.type !== 'send') continue;
      const text = `${e.rawTarget !== undefined ? e.rawTarget : e.target} ${typeof e.body === 'string' ? e.body : Buffer.isBuffer(e.body) ? '' : JSON.stringify(e.body || '')}`.toLowerCase();
      if (text.includes(needle)) return i;
    }
    return -1;
  };
  events.forEach((e, i) => {
    if (e.type !== 'file' || !['create', 'write', 'replace'].includes(e.op) || !PENDING_PAGE.test(e.rel) || !e.content) return;
    const record = parseJson(e.content.toString('utf8'));
    if (!record || !record.pageId) return;
    const sent = firstNaming(record.pageId);
    if (sent !== -1 && sent < i) violations.push(`the pending-create record ${e.rel} was written after s${events[sent].send} (${events[sent].method} ${events[sent].target}) was already handed over`);
  });
  return violations;
}

// Nothing is sent, written or queued after the run has reported its halt, or after it released its lease.
//   The halt is reported when the run throws to its caller (the 'settled' event): from then on the caller owns the outcome, so a worker
//   still running behind it — a send, a record written — is work nobody will see the result of. After the run has answered (either way)
//   only printed lines may follow.
//   A lease is released when its lock file is removed (`*.lock` in the workspace: the build's, the pages', the apply snapshot's — written
//   with an exclusive create and removed when the holder lets go; host/apply-snapshot-store.js and host/app-operation-lease.js). Only the
//   last release counts: a run takes and lets go of short locks all the time (the apply snapshot's, a dashboard's creation record's),
//   and work between two of them is legitimate; the build's own lock is held from its first step to its last. After it, only the
//   removal of other locks may follow.
const LOCK = /(^|\/)[^/]*\.lock$/i;
function nothingAfterRelease(events) {
  const violations = [];
  let lastRelease = -1;
  events.forEach((e, i) => { if (e.type === 'file' && !e.failed && e.op === 'remove' && LOCK.test(e.rel)) lastRelease = i; });
  const settledAt = events.findIndex((e) => e.type === 'settled');
  const check = (from, what, allowLockRemoval) => {
    for (let i = from + 1; i < events.length; i += 1) {
      const e = events[i];
      if (e.type === 'send') violations.push(`s${e.send} ${e.method} ${e.target} was sent after ${what}`);
      else if (e.type === 'refused' || e.type === 'held') violations.push(`${e.method} ${e.target} was offered after ${what}`);
      else if (e.type === 'mark') violations.push(`the mark ${e.name} was asked for after ${what}`);
      else if (e.type === 'file' && !(allowLockRemoval && e.op === 'remove' && LOCK.test(e.rel))) violations.push(`${e.op} ${e.rel} after ${what}`);
    }
  };
  if (lastRelease !== -1) check(lastRelease, `the last lease release (${events[lastRelease].rel})`, true);
  if (settledAt !== -1) check(settledAt, `the run ${events[settledAt].how}`, false);
  return violations;
}

// A publish never precedes the writes it publishes: when a publish is handed over, no write the run asked for earlier is still waiting
// for its answer. (The build saves, then publishes what it saved; a write still in flight when the publish goes out may land after it,
// and stay unpublished.) Writes are every request but GET and the publishes themselves.
function publishAfterWrites(events) {
  const violations = [];
  const open = new Map();
  for (const e of events) {
    if (e.type === 'send' && isWrite(e)) open.set(e.send, e);
    else if (e.type === 'answer') open.delete(e.send);
    else if (isPublish(e) && open.size) {
      violations.push(`s${e.send} publish ${publishOf(e)} was handed over while ${[...open.values()].map((w) => `s${w.send} ${w.method} ${w.target}`).join(', ')} had no answer yet`);
    }
  }
  return violations;
}

// Every lease and lock taken is released by the end, on success and on failure: each lock file created is removed later in the trace.
function leasesReleased(events) {
  const held = new Map();
  for (const e of events) {
    if (e.type !== 'file' || e.failed || !LOCK.test(e.rel)) continue;
    if (e.op === 'create' || e.op === 'write') held.set(e.rel, e);
    else if (e.op === 'remove') held.delete(e.rel);
  }
  return [...held.keys()].map((rel) => `${rel} was taken and never released`);
}

// A re-send only follows an answer that allows it: 401 (the token is refreshed), 429 and the 5xx the client treats as transient (500,
// 502, 503, 504), and, for a read only, a lost answer. A write whose answer was lost may have committed, so this invariant holds that it
// is never re-sent; an answer the service gave (2xx, or any other 4xx) is final. This is stricter than host/sdk-http-client.js today:
// the client exempts a conditional write and a POST whose answer had begun, but re-sends an unconditional write whose connection reset
// before any answer. schedule-replay-witnesses.test.js pins that case as a known hazard, with this invariant reporting it.
const RESENDABLE = new Set(['401', '429', '500', '502', '503', '504']);
function resendAllowed(events) {
  const violations = [];
  for (const e of events) {
    if (e.type !== 'send' || !e.resendAfter) continue;
    const status = String(e.resendAfter).split(' ')[0];
    const ok = RESENDABLE.has(status) || (status === 'lost' && e.method === 'GET');
    if (!ok) violations.push(`s${e.send} ${e.method} ${e.target} was sent again after the answer "${e.resendAfter}", which does not allow it`);
  }
  return violations;
}

// No request acts as another user.
function noImpersonation(events) {
  return events.filter((e) => e.type === 'send' && e.impersonates).map((e) => `s${e.send} ${e.method} ${e.target} carries an impersonation header`);
}

// ---- what changed between two recordings -------------------------------------------------------------------------------------------
// A re-recording (scripts/tests/record-schedule-replays.js) is reviewed by what kind of change it is:
//   identical   the same text
//   reads       every write (with its answer), record operation, printed line and the outcome is the same and in the same order; only
//               reads were added, removed or moved — what a newer SDK that reads more or less is expected to do
//   reordered   the same writes, records, lines and outcome, but some in another order — expected for a seeded schedule regenerated
//               after reads changed (the chooser then releases other completions at the same step), and to be read with care otherwise
//   other       anything else: a write added, removed, reordered or with another body or answer, a record or a line changed, or the outcome
// The request numbers (s12) are left out of the comparison: a read added early renumbers every request after it. So that two writes
// with the same text stay two items, each write carries its occurrence among the writes with that text (`o2`: the second such write),
// counted over writes only, so a read added or removed does not renumber it, and its answer names the same occurrence.
// Where an answer to a WRITE arrives is part of the history — the code may write a record, or send its next write, before or after it
// — so a write's answer is an item of its own at its place in the merged order (`answer to <the write>: <the answer>`), and moving it
// is never "reads". A read's answer is kept with its read: a read's answer moving among the rest is what "reads" means, and anything
// it changed downstream shows as a change in the writes, records or lines.
// A label is a triage aid for a re-recording someone chose to make; it is not evidence that a change is order-neutral (that is a held
// replay of the unchanged stored schedules on the changed code, which must match exactly).
function traceItems(text) {
  const items = [];
  const bySend = new Map();
  const writeCounts = new Map();
  for (const line of String(text).replace(/\r\n/g, '\n').split('\n')) {
    if (!line || line.startsWith('# ')) continue;
    const send = /^s(\d+) (.*)$/.exec(line);
    if (send) {
      const body = send[2];
      const read = /^(RESEND after \S+(?: \(chosen\))? )?GET /.test(body);
      const seen = read ? 0 : (writeCounts.get(body) || 0) + 1;
      if (!read) writeCounts.set(body, seen);
      const item = { read, text: read ? body : `${body} o${seen}`, answer: '' };
      bySend.set(send[1], item);
      items.push(item);
      continue;
    }
    const answer = /^ {2}<- s(\d+) (.*)$/.exec(line);
    if (answer && bySend.has(answer[1])) {
      const sent = bySend.get(answer[1]);
      if (sent.read) sent.answer = answer[2];
      else items.push({ read: false, text: `answer to ${sent.text}: ${answer[2]}`, answer: '' });
      continue;
    }
    items.push({ read: false, text: line, answer: '' });
  }
  return items.map((i) => ({ read: i.read, text: i.answer ? `${i.text} -> ${i.answer}` : i.text }));
}
function classifyChange(before, after, { limit = 12 } = {}) {
  const norm = (t) => String(t).replace(/\r\n/g, '\n');
  if (before === null || before === undefined) return { kind: 'new', lines: ['no previous recording'] };
  if (norm(before) === norm(after)) return { kind: 'identical', lines: [] };
  const a = traceItems(before);
  const b = traceItems(after);
  const rest = (items) => items.filter((i) => !i.read).map((i) => i.text);
  const ra = rest(a);
  const rb = rest(b);
  const lines = [];
  const count = (items) => { const m = new Map(); for (const i of items) if (i.read) m.set(i.text, (m.get(i.text) || 0) + 1); return m; };
  const ca = count(a);
  const cb = count(b);
  const readChanges = [];
  for (const key of new Set([...ca.keys(), ...cb.keys()])) {
    const d = (cb.get(key) || 0) - (ca.get(key) || 0);
    if (d) readChanges.push(`${d > 0 ? '+' : ''}${d} ${key}`);
  }
  if (ra.length === rb.length && ra.every((t, i) => t === rb[i])) {
    lines.push(`identical writes, records, lines and outcome, in the same order (${ra.length} items)`);
    if (readChanges.length) lines.push(`reads added or removed (${readChanges.length} kinds):`, ...readChanges.sort().slice(0, limit * 4).map((l) => `  ${l}`));
    else lines.push('the same reads, in another order among the rest');
    return { kind: 'reads', lines };
  }
  // The first places the non-read sequences part, as a short diff.
  const multiset = (list) => [...list].sort().join('\n');
  const reordered = multiset(ra) === multiset(rb);
  let i = 0;
  while (i < ra.length && i < rb.length && ra[i] === rb[i]) i += 1;
  let j = 0;
  while (j < ra.length - i && j < rb.length - i && ra[ra.length - 1 - j] === rb[rb.length - 1 - j]) j += 1;
  lines.push(reordered
    ? `the same writes, records, lines and outcome, in another order: items ${i + 1} to ${ra.length - j} of ${ra.length} moved`
    : `writes, records, lines or outcome differ: from item ${i + 1}, ${ra.length - i - j} item(s) before, ${rb.length - i - j} after`);
  for (const t of ra.slice(i, ra.length - j).slice(0, limit)) lines.push(`  - ${t}`);
  for (const t of rb.slice(i, rb.length - j).slice(0, limit)) lines.push(`  + ${t}`);
  if (readChanges.length) lines.push(`and reads added or removed (${readChanges.length} kinds):`, ...readChanges.sort().slice(0, limit).map((l) => `  ${l}`));
  return { kind: reordered ? 'reordered' : 'other', lines };
}

// ---- a rename waited out ----------------------------------------------------------------------------------------------------------------
// On Windows the product repeats a rename refused with one of the lock codes in host/rename-retry.js (RENAME_LOCK_CODES) until the brief
// hold ends — another process (an antivirus or indexer scan, other I/O on the same volume) holding the folder just written. Which run
// meets such a hold is the machine's, not the code's, but the spies record every attempt, so a loaded machine made a replay differ from
// its recording by the refused attempt alone, e.g. the page-tree swap (host/node/page-tree-swap.js step 5) rendered as:
//   # download: 61 sends, 61 releases, 23 record operations                                   (22 without the refused attempt)
//   file rename FAILED EPERM download/.pages-replace.<pid>.75c91629.tmp/new -> download/pages   the refused attempt
//   file rename download/.pages-replace.<pid>.75c91629.tmp/new -> download/pages                the same rename, repeated, done
// foldRetriedRenames drops such refused attempts from a replay's EVENTS before they are rendered (replay-lifecycle.js), so the text a
// lifecycle replay is compared and recorded by counts the wait as the one rename it is. It reads the structured fields the spy recorded
// (schedule-replay.js moved(): op, failed = the error's code, from, rel = the destination), never the rendered line: paths are printed
// unquoted, so a path may itself read like `FAILED EPERM a` or end in ` #backup`, and text alone cannot tell a refusal from a move.
// A run of refusals is dropped only when ALL of these hold, so anything else still shows as a difference:
//   - the platform is Windows (elsewhere the product makes one attempt, so a repeat is a change of the code under test);
//   - each is a refused `rename` (a link or a copy is never repeated) with a code in RENAME_LOCK_CODES (ENOENT, EXDEV … are not waited
//     out), of the same source and destination, both known exactly: the spy records a path outside the app as `(outside)`, so two
//     different outside paths read as one and a refusal of one could not be told from a success of the other;
//   - the very next event is the successful rename of that same source to that same destination (nothing in between; a rename refused
//     for good has none);
//   - there are no more of them than the product can make before its budget runs out (renameRefusalLimit). A longer run is kept
//     whole: dropping all but its first refusals would make it read as a rename waited out once.
// A temporary file renamed into place prints its success as a `write` or `replace` of the destination (no `rename` event), which a
// write made in the rename's place would print too, so a refusal before that form is never dropped. The structured events themselves
// are not changed: the invariants (checkInvariants) still see every attempt.
const RENAME_RETRY = require('../../../../../../plugins/model-apps/scripts/host/rename-retry.js');

// How many refusals renameWithRetry can wait out before one rename succeeds: its pauses (25 ms doubling to 1 s, within a 5 s budget)
// are private to it, so the bound is read by running it, on Windows' path, against a rename that is always refused with a lock code and
// a pause that returns at once. The last attempt's refusal is thrown to the caller, so the attempts made less one is the most that can
// precede a success (10 today: 11 attempts, 10 pauses). The process-wide wait total is set aside for the probe and put back, so the
// probe neither spends nor is limited by what this process already waited; a lower per-call or process budget only makes fewer.
let refusalLimit = null;
function renameRefusalLimit() {
  if (refusalLimit !== null) return refusalLimit;
  let attempts = 0;
  const refusing = { renameSync() { attempts += 1; throw Object.assign(new Error('held'), { code: [...RENAME_RETRY.RENAME_LOCK_CODES][0] }); } };
  const waited = RENAME_RETRY.setProcessWaitedMs(0);
  const budget = RENAME_RETRY.setDefaultBudgetMs(RENAME_RETRY.RENAME_RETRY_BUDGET_MS);
  try {
    RENAME_RETRY.renameWithRetry(refusing, 'from', 'to', { platform: 'win32', pause: () => {} });
  } catch {
    // Always refused: the error it gives up with is expected.
  } finally {
    RENAME_RETRY.setProcessWaitedMs(waited);
    RENAME_RETRY.setDefaultBudgetMs(budget);
  }
  refusalLimit = attempts - 1;
  return refusalLimit;
}

const isRefusedRename = (e) => !!e && e.type === 'file' && e.op === 'rename' && typeof e.failed === 'string' && RENAME_RETRY.RENAME_LOCK_CODES.has(e.failed);
const isRename = (e) => !!e && e.type === 'file' && e.op === 'rename' && !e.failed;
// schedule-replay.js moved() records a path outside the app's folder as this placeholder, which names no one path.
const OUTSIDE = '(outside)';
const isKnownPath = (p) => typeof p === 'string' && p !== OUTSIDE;
const sameMove = (a, b) => isKnownPath(a.from) && isKnownPath(a.rel) && a.from === b.from && a.rel === b.rel;

function foldRetriedRenames(events, { platform = process.platform } = {}) {
  if (platform !== 'win32') return events;
  const kept = [];
  for (let i = 0; i < events.length; i += 1) {
    const e = events[i];
    if (isRefusedRename(e)) {
      let next = i + 1;
      while (next < events.length && isRefusedRename(events[next]) && sameMove(events[next], e)) next += 1;
      const done = events[next];
      if (next - i <= renameRefusalLimit() && isRename(done) && sameMove(done, e)) {
        i = next - 1;
        continue;
      }
      // Not waited out (too many, refused for good, or followed by something else): the whole run stays, so no tail of it is
      // folded on the next pass of this loop either.
      kept.push(...events.slice(i, next));
      i = next - 1;
      continue;
    }
    kept.push(e);
  }
  return kept.length === events.length ? events : kept;
}

const INVARIANTS = { markBeforeSend, nothingAfterRelease, publishAfterWrites, leasesReleased, resendAllowed, noImpersonation };
function checkInvariants(events, options) {
  const out = {};
  for (const [name, check] of Object.entries(INVARIANTS)) {
    const v = check(events, options);
    if (v.length) out[name] = v;
  }
  return out;
}

module.exports = { renderTrace, outcomeText, canonical, masker, checkInvariants, classifyChange, traceItems, foldRetriedRenames, renameRefusalLimit, INVARIANTS, publishOf, isPublish, isWrite, parseJson, LOCK, PENDING_PAGE };
