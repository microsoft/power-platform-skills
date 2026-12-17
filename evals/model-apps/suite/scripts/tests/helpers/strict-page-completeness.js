'use strict';
// What a strict page comparison may not do without: the exact case list, every kept run complete, the candidate's record bytes, and the two
// candidate runs the same. Each check answers [] / null when it holds, otherwise { check, why, ... } named as the acceptance sheet names it.
// Nothing here is a comparison of the parent with the candidate (strict-page-attribution.js): an equal silence on both sides is still a
// failure here, because a run that never reached a boundary has nothing to compare there.
const fs = require('node:fs');
const path = require('node:path');
const platform = require('./strict-page-platform.js');
const attribution = require('./strict-page-attribution.js');

const comparison = () => require('./create-ordered-comparison.js');
const MATRIX = { total: 92, eligible: 22 };
const SIDES = ['candidate', 'candidate-again', 'parent'];
const manifestError = (why) => Object.assign(new Error(`manifest exact: ${why}`), { check: 'manifest exact' });

/**
 * The scenarios a matrix runs. With no `only`, exactly the 92 ordered scenarios (22 of them may keep a record); with `only`, each named
 * key once, all of the matrix or all of the supplemental pair, never a mix and never none. Anything else throws `manifest exact`.
 */
function selection(list, { only } = {}) {
  const { SCENARIOS, SUPPLEMENTAL, mayKeepRecord } = comparison();
  const keys = list.map((sc) => sc.key);
  if (new Set(keys).size !== keys.length) throw manifestError('a scenario is listed twice');
  if (!only) {
    if (list.length !== MATRIX.total || list.filter(mayKeepRecord).length !== MATRIX.eligible) throw manifestError(`${list.length} scenarios, ${list.filter(mayKeepRecord).length} eligible`);
    if (keys.some((k) => !SCENARIOS.some((sc) => sc.key === k))) throw manifestError('a scenario that is not of the matrix');
    return list;
  }
  if (!Array.isArray(only) || only.length === 0) throw manifestError('an empty selection');
  if (new Set(only).size !== only.length) throw manifestError('a key named twice');
  const known = (set, k) => set.some((sc) => sc.key === k);
  const unknown = only.filter((k) => !known(SCENARIOS, k) && !known(SUPPLEMENTAL, k));
  if (unknown.length) throw manifestError(`unknown ${unknown.join(', ')}`);
  if (only.some((k) => known(SCENARIOS, k)) && only.some((k) => known(SUPPLEMENTAL, k))) throw manifestError('the matrix and the supplemental pair mixed');
  if (list.length !== only.length || only.some((k) => !keys.includes(k))) throw manifestError('the selection is not the scenarios named');
  return list;
}

/** A receipts folder against the scenarios it must hold: one folder per scenario, each with its three sides and its verdict. */
function manifest(out, chosen) {
  const problems = [];
  const slug = (key) => key.replace(/[:/]/g, '_');
  const expected = chosen.map((k, i) => `${String(i + 1).padStart(3, '0')}-${slug(k)}`);
  const found = fs.existsSync(out) ? fs.readdirSync(out).filter((n) => fs.statSync(path.join(out, n)).isDirectory()).sort() : [];
  for (const name of expected) {
    if (!found.includes(name)) { problems.push({ check: 'manifest exact', why: `no receipt for ${name}` }); continue; }
    if (!fs.existsSync(path.join(out, name, 'verdict.json'))) problems.push({ check: 'manifest exact', why: `${name} has no verdict` });
    for (const side of SIDES) if (!fs.existsSync(path.join(out, name, side, 'result.json'))) problems.push({ check: 'manifest exact', why: `${name} has no ${side} result` });
  }
  for (const name of found) if (!expected.includes(name)) problems.push({ check: 'manifest exact', why: `a receipt that is not of the selection: ${name}` });
  return problems;
}

const entriesOf = (run, name) => Object.entries(run.observe[name] || {}).sort(([a], [b]) => Number(a) - Number(b)).flatMap(([, seq]) => seq || []);
const notes = (run, name, kind) => entriesOf(run, name).filter((e) => e[0] === 'o' && e[1] === kind);
const traced = (run, name = 'main') => (run.traces[name] || []);
const kinds = (run, kind, name = 'main') => traced(run, name).filter((e) => e[2] === kind);
const bkey = (e) => e.slice(2, 5).join(' ');

// The body of a request as the ordered trace writes it (page-upload-rerun-child.js asText), rebuilt from the attempt the child appended:
//   { "method": "POST", "url": "...", "headers": {...}, "body": "<text>" | { "base64": "..." } | <JSON value> | null }
function asText(body) {
  if (body === null || body === undefined) return { none: true };
  if (typeof body === 'string') return { text: body };
  if (body && typeof body === 'object' && Object.keys(body).length === 1 && typeof body.base64 === 'string') {
    const raw = Buffer.from(body.base64, 'base64');
    const text = raw.toString('utf8');
    return Buffer.from(text, 'utf8').equals(raw) ? { text } : { base64: body.base64 };
  }
  return { json: JSON.stringify(body) };
}

/** Every check of one kept run that does not need the other side. */
function complete(sc, run, { off = new Set() } = {}) {
  const out = [];
  const fail = (check, why, extra) => { if (!off.has(check)) out.push({ check, why, ...extra }); };
  if (!run.log || !run.result.service) fail('service present', 'the fake service left no readable log');

  // The trace: every line the preload wrote is mirrored once, in order, by the thread that wrote it; nothing is mirrored that is not written.
  const processes = [...new Set([...Object.keys(run.traces), ...Object.keys(run.observe)])].sort();
  for (const name of processes) {
    const file = run.traces[name];
    if (!run.observe[name]) { fail('trace complete', `process ${name} has a trace and no observer sequence`); continue; }
    const boots = Object.entries(run.observe[name]).map(([t, seq]) => [t, seq && seq[0]]);
    for (const [t, first] of boots) if (!first || first[0] !== 'o' || first[1] !== 'boot') fail('trace complete', `process ${name} thread ${t} did not start with the observer`);
    const main = run.observe[name]['0'] || [];
    const install = main.find((e) => e[0] === 'o' && e[1] === 'install');
    const ok = install && install[2].taps && install[2].taps.openSync && install[2].taps.writeSync && install[2].traceFd && install[2].restored;
    if (file && !ok) fail('trace complete', `process ${name}: the observer did not tap the trace and restore the file system`, { install: install ? install[2] : null });
    if (file && !main.some((e) => e[0] === 'o' && e[1] === 'installed')) fail('trace complete', `process ${name}: the observer never finished installing`);
    // Each thread numbers its own lines from 1 and they share one file (a worker's lines sit between the main thread's, e.g.
    // [1326,0,"worker",...] then [1,1,"load",...]), so the check is per thread: what a thread mirrored, in its order, is what it wrote.
    const written = file || [];
    const threads = [...new Set([...Object.keys(run.observe[name]).map(Number), ...written.map((e) => e[1])])].sort((a, b) => a - b);
    for (const t of threads) {
      const mirrored = (run.observe[name][String(t)] || []).filter((e) => e[0] === 't').map((e) => JSON.parse(e[1]));
      const own = written.filter((e) => e[1] === t);
      if (JSON.stringify(mirrored) !== JSON.stringify(own)) fail('trace complete', `process ${name} thread ${t}: ${mirrored.length} lines mirrored, ${own.length} written`);
      if (own.some((e, i) => e[0] !== 1 + i)) fail('trace complete', `process ${name} thread ${t}: the trace's ordinals are not contiguous`);
    }
    if (!file && name !== 'main') fail('trace complete', `process ${name} was observed and wrote no trace`);
  }
  if (!run.traces.main || !run.traces.main.length) fail('trace complete', 'no trace of the run');

  // Every child the observer started is a process it saw start; every launch it saw has its outcome; nothing outlived the run.
  for (const name of processes) {
    for (const inject of notes(run, name, 'inject')) if (!run.observe[inject[3]]) fail('launch reconciled', `${name} started ${inject[3]} and it never reported`);
    const seqs = run.observe[name] || {};
    for (const [t, seq] of Object.entries(seqs)) {
      const launches = (seq || []).filter((e) => e[0] === 'o' && (e[1] === 'launch' || e[1] === 'launched')).map((e) => e[1]);
      for (let i = 0; i < launches.length; i += 1) if (launches[i] === 'launch' && launches[i + 1] !== 'launched') fail('launch reconciled', `${name}/${t}: a launch with no outcome`);
    }
  }
  for (const name of processes) if (name !== 'main' && !notes(run, name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : 'main', 'inject').some((e) => e[3] === name)) fail('launch reconciled', `${name} reported without being started by the observer`);
  if (run.result.outlived) fail('launch reconciled', `${run.result.outlived} process(es) outlived the run`);

  // What the run reached, said by the observer itself: an equal silence on both sides is no comparison.
  const b = entriesOf(run, 'main').filter((e) => e[0] === 'o' && e[1] === 'b');
  const dispatched = kinds(run, 'dispatch').length > 0;
  if (sc.route === 'dispatch' && run.result.mode !== 'noprobe') {
    const located = notes(run, 'main', 'probe').find((e) => e[2] === 'located');
    if (!located || located.slice(3).some((v) => v !== true)) fail('reached boundary witnessed', 'the dispatcher\'s entry and ports were not located');
    if (!b.some((e) => bkey(e) === 'dispatcher call runPageLine')) fail('reached boundary witnessed', 'the dispatcher was never called');
    if (!notes(run, 'main', 'probe').some((e) => e[2] === 'hit' && e[3] === 'entry' && e[4] === 'ok')) fail('reached boundary witnessed', 'the dispatcher\'s entry was never witnessed');
    if (notes(run, 'main', 'probe').some((e) => e[2] === 'interference' || e[2] === 'unreadable')) fail('reached boundary witnessed', 'the inspector probe was interfered with');
  }
  if (sc.entry === 'upload' && dispatched) {
    if (!b.some((e) => bkey(e) === 'sdk call makeGenpageSdk')) fail('reached boundary witnessed', 'the upload sent requests and its sdk was never seen made');
    if (!b.some((e) => bkey(e) === 'upload call backendPort')) fail('reached boundary witnessed', 'the upload sent requests and its backend port was never seen asked for');
  }

  // Each request as the trace saw it handed over, as the child appended it, and as the service logged it: the same, in the same order.
  const sent = kinds(run, 'dispatch');
  const attempts = run.attempts || [];
  const logged = (run.log && run.log.requests) || [];
  if (sent.length !== attempts.length || attempts.length !== logged.length) fail('dispatch prefix', `${sent.length} dispatched, ${attempts.length} attempted, ${logged.length} logged`);
  for (let i = 0; i < Math.min(sent.length, attempts.length); i += 1) {
    const [, , , method, url, headers, body] = sent[i];
    const a = attempts[i];
    const pathOf = new URL(a.url).pathname.replace(/^\/api\/data\/v[0-9.]+/, '');
    if (method !== a.method || url !== a.url || headers !== JSON.stringify(a.headers) || body !== JSON.stringify(asText(a.body)) || logged[i] !== `${a.method} ${pathOf}`) {
      fail('dispatch prefix', `request ${i + 1} differs between the trace, the attempts and the log`); break;
    }
  }

  // The run ended as its case says: killed after the declared committed write, interrupted at the unsent write, the lost answer of an
  // applied request, or a normal end.
  const t = traced(run);
  const at = (kind) => t.findIndex((e) => e[2] === kind);
  const writesBefore = (k) => t.slice(0, k).filter((e) => e[2] === 'dispatch' && e[3] !== 'GET').length;
  const last = (k) => t.slice(0, k).reverse().find((e) => e[2] === 'dispatch' || e[2] === 'answer');
  const terminals = t.filter((e) => ['kill', 'lost', 'sigint'].includes(e[2]));
  if (sc.killAfterWrite) {
    const k = at('kill');
    if (k < 0 || t[k][3] !== sc.killAfterWrite || writesBefore(k) !== sc.killAfterWrite || !last(k) || last(k)[2] !== 'answer' || at('end') >= 0) fail('terminal match', `not killed right after write ${sc.killAfterWrite} was answered`);
  } else if (sc.sigintAtWrite) {
    const k = at('sigint');
    if (k < 0 || writesBefore(k) !== 1 || !last(k) || last(k)[2] !== 'dispatch' || t.slice(k + 1).some((e) => e[2] === 'dispatch' || e[2] === 'answer')) fail('terminal match', 'not interrupted at the first write, unsent');
  } else if (sc.loseAnswerAtWrite) {
    const k = at('lost');
    if (k < 0 || t[k][3] !== sc.loseAnswerAtWrite || writesBefore(k) !== sc.loseAnswerAtWrite || !last(k) || last(k)[2] !== 'answer' || at('end') < 0) fail('terminal match', `the answer of write ${sc.loseAnswerAtWrite} not lost after it was applied`);
  } else if (terminals.length || at('end') < 0 || at('exit') < 0) fail('terminal match', 'no normal end');
  if (terminals.length > 1) fail('terminal match', 'more than one cut');
  const end = t.find((e) => e[2] === 'end');
  if (end && run.result.exit.signal === null && end[3] !== run.result.exit.status) fail('terminal match', `ended ${end[3]} and exited ${run.result.exit.status}`);
  return out;
}

const fileOf = (run, rel) => { const f = path.join(run.dir, 'snapshot', ...rel.split('/')); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; };
const recordFiles = (run) => run.result.files.filter((f) => f.startsWith('config/model-apps/page-create/') && f !== 'config/model-apps/page-create/');

/**
 * The record a candidate made, byte for byte: the one its beforeSend minted, under the key its command line gives, at the first batch and
 * at the end - kept when the page was sent and not placed, and gone once the page is in the app's navigation or the service refused the
 * create before carrying any of it out. A run that keeps no record leaves none.
 */
function recordBytes(sc, run, { off = new Set() } = {}) {
  if (off.has('record contents')) return [];
  const out = [];
  const fail = (why, extra) => out.push({ check: 'record contents', why, ...extra });
  const { mayKeepRecord } = comparison();
  const eligible = mayKeepRecord(sc);
  const projected = run.projected || attribution.project(run, { sc, eligible, record: attribution.recordOf(sc, run) });
  const callbacks = eligible ? projected.callbacks : [];
  const first = run.result.recordsAtFirstBatch;
  const files = recordFiles(run);
  if (callbacks.length === 0) {
    if (first && first.length) fail('a record at the first batch with no create to make it', { first });
    if (files.length) fail('a record left with no create to make it', { files });
    return out;
  }
  if (callbacks.length > 1) fail(`${callbacks.length} creates recorded in one run`);
  const [id, sent] = callbacks[0];
  const pageId = id && id[0] === 's' ? id[1].toLowerCase() : null;
  const rec = attribution.recordOf(sc, run);
  const hash = ((sent && sent[0] === 'o' && sent[3]) || []).find((k) => k[0] === 'sourceSha256');
  const code = platform.flag(sc.argv, 'code-file');
  const codeBytes = typeof code === 'string' && fs.existsSync(path.join(run.dir, 'snapshot', 'work', code)) ? fs.readFileSync(path.join(run.dir, 'snapshot', 'work', code)) : null;
  if (!pageId || !hash || !codeBytes || hash[2][1] !== platform.sha256(codeBytes)) fail('the record was handed another id or source hash than the page sent');
  const text = pageId ? rec.text(pageId) : null;
  const batched = kinds(run, 'dispatch').some((e) => e[3] === 'POST' && /\/\$batch$/.test(new URL(e[4]).pathname));
  if (batched && JSON.stringify(first) !== JSON.stringify([{ name: `${rec.key}.json`, text }])) fail('the record at the first batch is not the one minted', { first });
  const app = run.log && run.log.app ? String(run.log.app.xml || '') : '';
  const placed = pageId !== null && app.toLowerCase().includes(`genpageid="${pageId}"`);
  const answers = traced(run).filter((e) => e[2] === 'dispatch' || e[2] === 'answer');
  const k = answers.findIndex((e) => e[2] === 'dispatch' && e[3] === 'POST' && /\/\$batch$/.test(new URL(e[4]).pathname));
  const refused = k >= 0 && answers[k + 1] && answers[k + 1][2] === 'answer' && answers[k + 1][3] === 400;
  const retained = !(placed || refused);
  const left = fileOf(run, `config/model-apps/page-create/${rec.key}.json`);
  if (files.some((f) => !f.startsWith(`config/model-apps/page-create/${rec.key}.json `))) fail('another file in the record folder', { files });
  if (retained && left !== text) fail(left === null ? 'the record of a page sent and not placed was not kept' : 'the kept record is not the one minted', { left });
  if (!retained && left !== null) fail('a record kept after its page was placed or refused');
  return out;
}

const bytesOf = (dir, rel) => { const f = path.join(dir, rel); return fs.existsSync(f) ? fs.readFileSync(f) : null; };
function filesUnder(dir, rel = '') {
  const at = path.join(dir, rel);
  if (!fs.existsSync(at)) return [];
  return fs.readdirSync(at).sort().flatMap((n) => (fs.statSync(path.join(at, n)).isDirectory() ? filesUnder(dir, path.join(rel, n)) : [path.join(rel, n)]));
}

/** The two candidate runs, raw: every harness file but the real process ids, both streams, the snapshot and the exit, with no exemption. */
function sameRun(c1, c2, { off = new Set() } = {}) {
  if (off.has('same run')) return null;
  const a = filesUnder(c1.dir, 'harness').filter((f) => !f.endsWith('trace.jsonl.pids'));
  const b = filesUnder(c2.dir, 'harness').filter((f) => !f.endsWith('trace.jsonl.pids'));
  if (JSON.stringify(a) !== JSON.stringify(b)) return { check: 'same run', why: 'the two candidate runs left different harness files', a, b };
  for (const rel of [...a, 'stdout.bin', 'stderr.bin', 'snapshot.json']) {
    const x = bytesOf(c1.dir, rel);
    const y = bytesOf(c2.dir, rel);
    if (!x || !y || !x.equals(y)) return { check: 'same run', why: `${rel} differs between the two candidate runs` };
  }
  if (JSON.stringify(c1.result.exit) !== JSON.stringify(c2.result.exit)) return { check: 'same run', why: 'the two candidate runs exited differently' };
  return null;
}

/**
 * Probe on against probe off (or the observer not there at all), one tree: everything the run did but the observer's own sequences, raw.
 * Against a run without the observer, the one thing the observer cannot keep from the run is its own launch variables: the product reads
 * its whole environment (an `env get` per name, in the trace), so those lines - by exact name, nothing else - are taken out of the
 * observed trace and the ordinals after them renumbered before the bytes are held equal:
 *   [339,0,"env","get","STRICT_OBSERVE_DIR"]   [1639,0,"env","get","STRICT_OBSERVE_DIR","record"]  (the legacy mark kept as written)
 */
function sameOriginal(on, offRun, { footprint = [] } = {}) {
  const strip = (dir) => filesUnder(dir, 'harness').filter((f) => !f.endsWith('trace.jsonl.pids') && !f.startsWith(`harness${path.sep}observe`));
  const own = new Set(footprint);
  const unobserved = (rel, bytes) => {
    if (!own.size || !/trace\.jsonl(\.[^.]+)*$/.test(rel) || /\.pids$/.test(rel)) return bytes;
    let seq = null;
    const kept = [];
    for (const line of bytes.toString('utf8').split('\n')) {
      if (!line) { kept.push(line); continue; }
      const e = JSON.parse(line);
      if (seq === null) seq = e[0];
      if (e[2] === 'env' && e[3] === 'get' && (e.length === 5 || (e.length === 6 && e[5] === 'record')) && own.has(e[4])) continue;
      kept.push(line.replace(/^\[\d+,/, `[${seq},`));
      seq += 1;
    }
    return Buffer.from(kept.join('\n'), 'utf8');
  };
  const a = strip(on.dir);
  const b = strip(offRun.dir);
  if (JSON.stringify(a) !== JSON.stringify(b)) return { check: 'probe parity', why: 'different harness files', a, b };
  for (const rel of [...a, 'stdout.bin', 'stderr.bin', 'snapshot.json']) {
    const x = bytesOf(on.dir, rel);
    const y = bytesOf(offRun.dir, rel);
    if (!x || !y || !unobserved(rel, x).equals(y)) return { check: 'probe parity', why: `${rel} differs with the probe on and off` };
  }
  return JSON.stringify(on.result.exit) === JSON.stringify(offRun.result.exit) ? null : { check: 'probe parity', why: 'exited differently' };
}

module.exports = { selection, manifest, complete, recordBytes, sameRun, sameOriginal, asText, MATRIX };
