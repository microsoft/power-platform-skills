'use strict';
// The record's NAMED Windows fallback, judged from what the observer saw on both ends of it: the Windows PowerShell helper that
// scripts/host/private-folder.js asks through scripts/host/windows-access-helper.js when a path cannot be named to `cacls`/`icacls` (one
// outside ASCII). The ordinary run never takes it (strict-page-platform.js `launch.fast-only`); a run takes it only when its runner was told
// to give the record a non-ASCII root (`result.fallback`), never because it happened.
//
// What one helper is, as the two modules make it (the observer's notes, helpers/strict-page-boundaries.js):
//   asking thread   ["o","launch",call,"Worker",<worker module>,[],[["workerData",{port,signal,env,script,lineBytes,queued}],["transferList",[port]]]]
//                   ["o","launched",call,"Worker","returned","started",...]  ["o","thread",call,<threadId>]
//                   ["o","port","take",null|message] ...  ["o","port","post","<n> <verb> <value>..."|null]
//   helper thread   ["o","boot",<node>,<threadId>,...]  ["o","install",{traced,restored,...}]  ["o","port","given",keys,12,1048576,16,<script sha>,envKeys]
//                   ["o","launch",call,"spawn",<System32>/WindowsPowerShell/v1.0/powershell.exe,["-NoProfile","-NonInteractive","-Command",<script>],options]
//                   ["o","port","answer",{pid}]  ["o","pipe",call,"out","data","ready\r\n"]  ["o","port","answer",{line:"ready"}]
//                   ["o","pipe",call,"in","<n> read <b64>\n"]  ["o","pipe",call,"out","data","<n> ok <b64> <b64>\r\n"]  ["o","port","answer",{line}]
// A value is base64 of UTF-16LE text ('-' for an empty one). A message longer than 160 characters is shaped ["S", length, sha256/16] by
// the observer, so a take is matched to its answer, and an answer to the line the program printed, by length and digest.
// The upload ends no helper itself: the helper's thread is unref'd and ends with the process, and the program's input closes with it. That
// end is proved independently, after the process has exited, by the runner (`result.drain`: every program id looked for until it is gone).
const crypto = require('node:crypto');
const path = require('node:path');
const platform = require('./strict-page-platform.js');

const HOST = (n) => `<PLUGIN>/scripts/host/${n}.js`;
const ASKER = HOST('windows-access-helper');
const WORKER = platform.HELPER.worker;
// The program the helper runs: windows-access-helper.js SCRIPT, pinned by its SHA-256 and length (the Windows positive checks the pin
// against the module of the tree under test).
const SCRIPT = { sha: '2a7becf9874a043ccd18c617f63c3195899025bda2e0e59f30be3c739d3dd501', length: 1139 };
const BOUNDS = platform.HELPER.bounds;
const ARITY = { read: [1, 2], replace: [2, 1], spell: [1, 1] };
const DATA_KEYS = ['port', 'signal', 'env', 'script', 'lineBytes', 'queued'];

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const slash = (p) => String(p).replace(/\\/g, '/');
const shellPath = () => slash(platform.HELPER.shell());
const topPlugin = (frames) => (frames || []).find((f) => String(f[0]).startsWith('<PLUGIN>/')) || null;
/** Whether an event of the asking thread was made by the helper's own module (its waits read the clock; its start copies the environment). */
const fromAsker = (frames, fns) => { const f = topPlugin(frames); return Boolean(f && f[0] === ASKER && (!fns || fns.includes(f[1]))); };

// windows-access-helper.js `decoded`: whole UTF-16 units, written the one way base64 writes those bytes.
function canonical(value) {
  if (value === '-') return true;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length > 0 && bytes.length % 2 === 0 && bytes.toString('base64') === value;
}
const text = (value) => (value === '-' ? '' : Buffer.from(value, 'base64').toString('utf16le'));
const member = (shape, name) => (shape && shape[0] === 'o' && Array.isArray(shape[3]) ? shape[3].find((m) => m[0] === name) : undefined);
/** A port message as it can be compared across the two threads: {pid}, {line}, {ended}, without the observer's object numbers. */
function message(shape) {
  if (!shape || shape[0] !== 'o' || !Array.isArray(shape[3]) || shape[3].length !== 1) return ['other', shape];
  const [name, , value] = shape[3][0];
  return [name, value];
}
const lineMatches = (value, line) => Array.isArray(value) && ((value[0] === 's' && value[1] === line) || (value[0] === 'S' && value[1] === line.length && value[2] === sha(line).slice(0, 16)));

/** The record folder and file as the helper is asked for them: the literal `\\?\` path under the run's real root (`record`: its file token). */
function literals(run, record) {
  const root = run.result && run.result.root;
  if (!root) return null;
  const real = (tok) => path.win32.resolve(String(tok).replace(/^<ROOT>/, root).replace(/\//g, '\\'));
  return { folder: `\\\\?\\${real(platform.DIRS.folder)}`, file: `\\\\?\\${real(record.file)}` };
}

/** Which of the record's verifications a request of the helper is: 'file' (a read of the record file), 'folder', or null. */
function aclOfPost(e, lits) {
  if (!lits || e.kind !== 'port' || e.facts[0] !== 'post' || typeof e.facts[1] !== 'string') return null;
  const f = e.facts[1].split(' ');
  if (f[1] !== 'read' || f.length !== 3 || !canonical(f[2])) return null;
  const t = text(f[2]);
  return t === lits.file ? 'file' : t === lits.folder ? 'folder' : null;
}

/**
 * The helper's copy of the environment it hands its thread (windows-access-helper.js start: `{ ...process.env }`): one `keys`, then one
 * `get` of each key the process has, in the process's own order, complete before the helper's Worker is made. Each such read is marked
 * `helperCopy` (strict-page-platform.js envAuthorize leaves it to this rule). Answers [rejection].
 */
function envCopy(events, { P, side, where, keys }) {
  const out = [];
  const mine = events.filter((e) => e.rec && e.src === 't' && e.kind === 'env' && fromAsker(e.frames, ['start']));
  for (const e of mine) e.helperCopy = true;
  if (!P.on('env.helper-copy')) return out;
  const launches = events.filter((e) => e.rec && e.src === 'o' && e.kind === 'launch' && e.facts[1] === 'Worker');
  const want = [['keys'], ...keys.map((k) => ['get', k])];
  for (let k = 0; k < Math.max(launches.length, Math.ceil(mine.length / want.length)); k += 1) {
    const copy = mine.slice(k * want.length, (k + 1) * want.length);
    const L = launches[k];
    const before = k ? launches[k - 1].i : -1;
    const bad = want.findIndex((w, j) => !copy[j] || !same(copy[j].ev.slice(1), w));
    if (bad >= 0 || !L || copy[0].i < before || copy[copy.length - 1].i > L.i) {
      const e = (bad >= 0 && copy[bad]) || copy[0] || L || null;
      out.push(P.reject('env.helper-copy', { event: e ? JSON.stringify(e.key) : null, side, where, why: `the helper's environment copy ${k + 1} is not one keys and one read of each of the process's ${keys.length} keys, before its Worker` }));
      break;
    }
  }
  return out;
}

/**
 * Every helper the record started in one run, judged end to end. `seqs`: { "<process>": { "<thread>": [parsed event] } } (attribution.js
 * parse); `ctx`: { P, side, record (strict-page-platform.js expectedRecord), run, sid (whoami's answer in the asking thread), envKeys }.
 */
function judge(seqs, ctx) {
  const { P, side } = ctx;
  const out = [];
  const R = (id, where, e, why) => out.push(P.reject(id, { event: e ? JSON.stringify(e.key) : null, side, why, where }));
  const lits = literals(ctx.run, ctx.record);
  const drained = new Map(((ctx.run.result && ctx.run.result.drain) || []).map((d) => [String(d.pid), d]));
  for (const [name, threads] of Object.entries(seqs)) {
    for (const [thread, seq] of Object.entries(threads)) {
      const launches = seq.map((e, i) => [e, i]).filter(([e]) => e.src === 'o' && e.kind === 'launch' && e.facts[1] === 'Worker' && fromAsker(e.frames, ['start']));
      let requests = 0;
      for (let k = 0; k < launches.length; k += 1) {
        const [L, at] = launches[k];
        const until = k + 1 < launches.length ? launches[k + 1][1] : seq.length;
        requests = one(name, thread, seq.slice(at, until), L, threads, requests, ctx.envKeys[name] || []);
      }
    }
  }
  return out;

  function one(name, thread, mine, L, threads, requests, envKeys) {
    const where = `${name}/${thread}`;
    const [call, , file, , options] = L.facts;
    const tidNote = mine.find((e) => e.src === 'o' && e.kind === 'thread' && e.call === call);
    const tid = tidNote ? String(tidNote.facts[1]) : null;
    const W = tid !== null && threads[tid] ? threads[tid] : [];
    const wWhere = `${name}/${tid}`;
    // ---- what was launched ---------------------------------------------------------------------------------------------------------
    const spawns = W.filter((e) => e.src === 'o' && e.kind === 'launch');
    const spawn = spawns[0] || null;
    if (P.on('launch.helper-file') && (file !== WORKER || spawns.length !== 1 || spawn.facts[1] !== 'spawn' || spawn.facts[2] !== shellPath())) {
      R('launch.helper-file', where, spawn || L, 'the helper is not the worker module running System32\'s Windows PowerShell v1.0, once');
    }
    const data = Array.isArray(options) && options[0] && options[0][0] === 'workerData' ? options[0][1] : null;
    const given = W.find((e) => e.src === 'o' && e.kind === 'port' && e.facts[0] === 'given');
    const script = member(data, 'script');
    if (P.on('launch.helper-script')) {
      const args = spawn ? spawn.facts[3] : null;
      const ok = script && same(script[2], ['S', SCRIPT.length, SCRIPT.sha.slice(0, 16)]) && given && given.facts[5] === SCRIPT.sha
        && Array.isArray(args) && typeof args[3] === 'string' && sha(args[3]) === SCRIPT.sha;
      if (!ok) R('launch.helper-script', where, spawn || L, 'the helper is not handed, and does not run, the fixed program');
    }
    if (P.on('launch.helper-port')) {
      const port = member(data, 'port');
      const signal = member(data, 'signal');
      const list = options && options[1] && options[1][0] === 'transferList' ? options[1][1] : null;
      const ok = options.length === 2 && port && port[2][2] === 'MessagePort' && signal && signal[2][2] === 'SharedArrayBuffer'
        && list && list[0] === 'a' && list[2] === 1 && same(list[3], [port[2]]) && given && given.facts[2] === BOUNDS.signal;
      if (!ok) R('launch.helper-port', where, L, 'the helper is not handed exactly its own transferred port and a 12-byte signal');
    }
    if (P.on('launch.helper-options')) {
      const names = data && data[0] === 'o' && Array.isArray(data[3]) ? data[3].map((m) => m[0]) : null;
      const env = member(data, 'env');
      const removed = envKeys.filter((key) => key.toLowerCase() === 'psmodulepath');
      const wantOptions = [['env', ['object', [], [], removed]], ['windowsHide', ['b', true]], ['stdio', ['a', '#', 3, [['s', 'pipe'], ['s', 'pipe'], ['s', 'ignore']]]], ['shell', ['b', false]]];
      const spawnOptions = spawn ? JSON.parse(JSON.stringify(spawn.facts[4]).replace(/\["a",\d+,/g, '["a","#",')) : null;
      const ok = same(names, DATA_KEYS) && env && env[2][2] === 'Object' && same(member(data, 'lineBytes')[2], ['n', String(BOUNDS.lineBytes)])
        && same(member(data, 'queued')[2], ['n', String(BOUNDS.queued)]) && given && same(given.facts[1], DATA_KEYS)
        && given.facts[3] === BOUNDS.lineBytes && given.facts[4] === BOUNDS.queued && same([...(given.facts[6] || [])].sort(), [...envKeys].sort())
        && spawn && same(spawn.facts[3].slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']) && spawn.facts[3].length === 4 && same(spawnOptions, wantOptions);
      if (!ok) R('launch.helper-options', where, spawn || L, 'the helper\'s inputs or its program\'s options are not the fixed ones (inherited environment less PSModulePath, hidden, no shell, pipe/pipe/ignore)');
    }
    // ---- its start ---------------------------------------------------------------------------------------------------------------------
    const answers = W.filter((e) => e.src === 'o' && e.kind === 'port' && e.facts[0] === 'answer').map((e) => [e, message(e.facts[1])]);
    const takes = mine.filter((e) => e.src === 'o' && e.kind === 'port' && e.facts[0] === 'take' && e.facts[1] !== null).map((e) => [e, message(e.facts[1])]);
    const posts = mine.filter((e) => e.src === 'o' && e.kind === 'port' && e.facts[0] === 'post');
    const firstPost = mine.findIndex((e) => e.src === 'o' && e.kind === 'port' && e.facts[0] === 'post');
    const boot = W.find((e) => e.src === 'o' && e.kind === 'boot');
    const install = W.find((e) => e.src === 'o' && e.kind === 'install');
    const launched = mine.find((e) => e.src === 'o' && e.kind === 'launched' && e.call === call);
    const spawned = spawn ? W.find((e) => e.src === 'o' && e.kind === 'launched' && e.call === spawn.call) : null;
    const pid = answers[0] && answers[0][1][0] === 'pid' ? answers[0][1][1] : null;
    if (P.on('launch.helper-startup')) {
      const ok = launched && launched.facts[3] === 'started' && boot && String(boot.facts[1]) === tid && install && install.facts[0].traced === true && install.facts[0].restored === true
        && W.some((e) => e.src === 'o' && e.kind === 'installed') && spawned && spawned.facts[3] === 'started' && pid
        && answers[1] && same(answers[1][1], ['line', ['s', 'ready']]) && takes.length >= 2 && same(takes[0][1], answers[0][1]) && same(takes[1][1], answers[1][1])
        && (firstPost < 0 || mine.indexOf(takes[1][0]) < firstPost);
      if (!ok) R('launch.helper-startup', where, takes[1] ? takes[1][0] : L, 'the helper\'s thread, program, process id and `ready` are not each seen, in order, on both ends before the first request');
    }
    // ---- its requests, on both ends ------------------------------------------------------------------------------------------------
    const pipeIn = W.filter((e) => e.src === 'o' && e.kind === 'pipe' && e.facts[1] === 'in').map((e) => e.facts[2]);
    const printed = W.filter((e) => e.src === 'o' && e.kind === 'pipe' && e.facts[1] === 'out' && e.facts[2] === 'data').map((e) => e.facts[3]).join('').split('\n').filter((l, i, a) => i < a.length - 1).map((l) => l.replace(/\r$/, ''));
    const lines = answers.filter(([, m]) => m[0] === 'line');
    const seen = new Map();
    let replaced = 0;
    let n = 0;
    for (const post of posts) {
      if (post.facts[1] === null) continue;
      const f = String(post.facts[1]).split(' ');
      requests += 1;
      n += 1;
      const [id, verb, ...values] = f;
      if (P.on('acl.helper-id') && (id !== String(requests) || pipeIn[n - 1] !== `${post.facts[1]}\n`)) { R('acl.helper-id', where, post, `request ${id} where ${requests} is next, or not what the program was given`); continue; }
      if (P.on('acl.helper-verb') && !(ARITY[verb] && ARITY[verb][0] === values.length)) { R('acl.helper-verb', where, post, `a request ${verb} with ${values.length} value(s)`); continue; }
      if (P.on('acl.helper-encoding') && !values.every(canonical)) { R('acl.helper-encoding', where, post, 'a value that is not canonical base64 of UTF-16LE text'); continue; }
      const target = values.length ? text(values[0]) : null;
      if (P.on('acl.helper-target') && verb !== 'spell' && !(lits && (target === lits.folder || (verb === 'read' && target === lits.file)))) { R('acl.helper-target', where, post, 'a request for another path than the record\'s folder or file, by its literal name'); continue; }
      const sidList = `D:PAI(A;OICI;FA;;;${ctx.sid})`;
      if (P.on('acl.helper-list') && verb === 'replace' && !(ctx.sid && text(values[1]) === sidList)) { R('acl.helper-list', where, post, 'a replacement list that is not the current user\'s alone'); continue; }
      // The same request again is a retry unless a replacement came between (the folder is read before it is replaced, and read back after).
      const again = `${replaced}|${verb} ${values.join(' ')}`;
      if (verb === 'replace') replaced += 1;
      if (P.on('acl.helper-retry') && ((verb === 'replace' && replaced > 1) || (seen.has(again) && !(verb === 'spell' && seen.get(again) === 'timeout')))) { R('acl.helper-retry', where, post, `${verb} asked again`); continue; }
      // The answer: the line the program printed for this request, handed on, and taken by the asking thread.
      const line = printed[n];
      const answer = lines[n];
      const take = takes[n + 1];
      seen.set(again, line === undefined ? 'timeout' : 'answered');
      if (P.on('acl.helper-id') && !(line !== undefined && answer && lineMatches(answer[1][1], line) && take && same(take[1], answer[1]) && line.split(' ')[0] === id)) { R('acl.helper-id', where, post, `request ${id} has no answer of its own on both ends`); continue; }
      const a = line.split(' ');
      if (a[1] === 'no' && a.length === 2) continue;
      if (P.on('acl.helper-verb') && !(a[1] === 'ok' && a.length === 2 + ARITY[verb][1])) { R('acl.helper-verb', where, take[0], `an answer to ${verb} with ${a.length - 2} value(s)`); continue; }
      if (P.on('acl.helper-encoding') && !a.slice(2).every(canonical)) { R('acl.helper-encoding', where, take[0], 'an answer value that is not canonical base64 of UTF-16LE text'); continue; }
      if (P.on('acl.helper-target') && verb !== 'spell' && text(a[2]) !== target) { R('acl.helper-target', where, take[0], 'the helper answered for another path spelling than it was asked'); continue; }
      if (P.on('acl.helper-list') && verb === 'read' && replaced > 0 && lits) {
        const want = target === lits.folder ? sidList : `D:AI(A;ID;FA;;;${ctx.sid})`;
        if (text(a[3]) !== want) { R('acl.helper-list', where, take[0], 'what the helper read back is not the current user\'s list alone'); continue; }
      }
    }
    // ---- its end -----------------------------------------------------------------------------------------------------------------------
    const ended = posts.some((e) => e.facts[1] === null);
    if (ended && P.on('launch.helper-ack')) {
      const ack = answers.find(([, m]) => m[0] === 'ended');
      if (!(ack && same(ack[1], ['ended', ['s', 'ended']]) && takes.some(([, m]) => same(m, ack[1])))) R('launch.helper-ack', where, posts.find((e) => e.facts[1] === null), 'the request to end the helper was not acknowledged on both ends');
    }
    if (P.on('launch.helper-drain')) {
      const d = pid ? drained.get(String(pid[1])) : null;
      if (!(d && d.gone === true)) R('launch.helper-drain', where, answers[0] ? answers[0][0] : L, 'the helper\'s program is not proved gone after the process ended');
    }
    // ---- nothing else of the helper's thread ---------------------------------------------------------------------------------------
    if (P.on('op.forbidden')) {
      let inSpawn = false;
      for (const e of W) {
        if (e.src === 'c') continue;
        if (e.src === 'o' && e.kind === 'beneath') { inSpawn = true; continue; }
        if (e.src === 'o' && e.kind === 'launched') { inSpawn = false; continue; }
        if (e.src === 'o') continue;
        if (e.kind === 'load' || e.kind === 'spawn') continue;
        if (e.kind === 'fs' && e.ev[1] === 'statSync' && slash(e.ev[2]) === shellPath()) continue;
        if (e.kind === 'env' && inSpawn && e.ev[1] === 'get' && e.ev[2] === 'NODE_V8_COVERAGE') continue;
        R('op.forbidden', wWhere, e, `the helper's thread may not ${e.ev.join(' ').slice(0, 120)}`);
      }
    }
    return requests;
  }
}

/**
 * The real-clock proof of the helper's bounds (strict-page-helper-proof.js; the matrix runs under a frozen clock): { bounds: the module's own
 * limits before any change, restored, scriptSha, scriptRestored, list, cases: [{ kind, boundMs, elapsedMs, failure, phase, answer, ack, pids,
 * gone }] }. A forced start and a forced request each end as a time-out of their own phase within their bound and the end's; the real program
 * spells the list as it was given; a list it cannot read is refused (not a time-out, so never asked again); every end is acknowledged and every
 * program is gone.
 */
function judgeClock(receipt, { P, side = 'positive' }) {
  const out = [];
  const R = (id, why, c) => out.push(P.reject(id, { event: JSON.stringify(c ? c.kind : receipt.bounds || null), side, why, where: 'helper' }));
  const cases = new Map((receipt.cases || []).map((c) => [c.kind, c]));
  const slack = BOUNDS.endMs + 2000;
  const within = (c) => c && c.elapsedMs >= c.boundMs && c.elapsedMs < c.boundMs + slack;
  if (P.on('launch.helper-timeout')) {
    const b = receipt.bounds || {};
    const fixed = ['startMs', 'requestMs', 'endMs', 'lineBytes', 'queued'].every((k) => b[k] === BOUNDS[k]) && same(receipt.restored, receipt.bounds) && receipt.scriptSha === SCRIPT.sha && receipt.scriptRestored === true;
    const st = cases.get('start-timeout');
    const rq = cases.get('request-timeout');
    if (!fixed) R('launch.helper-timeout', 'the helper\'s bounds are not 30 s to start, 20 s a request, 5 s to end, 1 MiB a line and 16 messages, or its program is not the fixed one, restored');
    else if (!(within(st) && st.failure === 'timeout' && st.phase === 'startup' && st.answer === null)) R('launch.helper-timeout', 'a start that never said ready did not end as a start time-out within its bound', st);
    else if (!(within(rq) && rq.failure === 'timeout' && rq.phase === 'request' && rq.answer === null)) R('launch.helper-timeout', 'a request never answered did not end as a request time-out within its bound', rq);
  }
  if (P.on('acl.helper-retry')) {
    const sp = cases.get('spell');
    const no = cases.get('refused');
    if (!(sp && sp.answer === receipt.list && sp.failure === null)) R('acl.helper-retry', 'the real program, asked again after a time-out, did not spell the list as given', sp);
    else if (!(no && no.answer === null && no.failure === 'refused')) R('acl.helper-retry', 'a list the program cannot read is not refused (a refusal is not a time-out, and is not asked again)', no);
  }
  if (P.on('launch.helper-ack')) {
    const bad = (receipt.cases || []).find((c) => c.ack !== 'ended');
    if (bad || !receipt.cases || !receipt.cases.length) R('launch.helper-ack', 'an end of the helper was not acknowledged by its thread', bad);
  }
  if (P.on('launch.helper-drain')) {
    const bad = (receipt.cases || []).find((c) => !(c.pids === 1 && c.gone === true));
    if (bad || !receipt.cases || !receipt.cases.length) R('launch.helper-drain', 'a helper\'s program is not proved gone after its end', bad);
  }
  return out;
}

module.exports = { judge, judgeClock, envCopy, aclOfPost, literals, fromAsker, canonical, shellPath, SCRIPT, BOUNDS, ASKER, WORKER };
