'use strict'; // @test area=support layer=entry kind=guard
// The strict page observer's receipt controls: a kept run of the checked-in plugin, copied to a folder of its own and changed there in one
// deliberate way, judged against an unchanged run of the same scenario (helpers/strict-page-controls.js `prove`). Each change is what a run
// that left wrong or less evidence would look like; it must be rejected first by the rule named for it, at the event where it was made, and
// with only that rule left out the same assertion must fail while an unrelated change is still rejected.
//
// Where later rules would reject the same change anyway (a receipt edited by hand no longer mirrors its trace, for one), a row asks one part
// of the judge of an otherwise valid receipt - the record's file operations, its contents, the run's terminal or its request prefix - and
// then shows the whole judge rejects the change too. The source receipt is never changed: every row edits its own copy.
//
// Receipt entries (helpers/strict-page-boundaries.js): ["t", "<trace line>", frames, runtime frame] for a mirrored trace line,
// ["c", ordinal, class, op, target, fd, extra, outcome] for a file capture, ["o", kind, ...facts] for an observer note. A capture's proof
// line is [ordinal, pid, fd, identity, base64 bytes].
// STRICT_PAGE_RECEIPTS=<folder> keeps every run and every proof there.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const attribution = require('./helpers/strict-page-attribution.js');
const completeness = require('./helpers/strict-page-completeness.js');
const effects = require('./helpers/strict-page-effects.js');
const rules = require('./helpers/strict-page-rules.js');
const runner = require('./helpers/strict-page-runner.js');
const { bench, scenario, dropNotes, editNotes, note, seq } = require('./helpers/strict-page-controls.js');

const B = bench('receipts');
const { judgeControl, mayKeepRecord, slug } = runner;
const ROUTES = ['script', 'dispatch'];
const PLACED = 'upload/create-placed';
const LOST = 'upload/placed-lost-batch';
const MAJOR = Number(process.versions.node.split('.')[0]);

// ---- the parts of the judge a focused row asks ------------------------------------------------------------------------------------------
const asVerdict = (list) => ({ ok: !list.length, rejection: list[0] || null, checks: list, legacy: null });
const ledgerOf = (sc, run, P) => attribution.ledger(sc, run, { P, side: 'changed', eligible: mayKeepRecord(sc) });
const FOCUS = {
  complete: (sc, plain, run, P) => judgeControl(sc, plain, run, { P }),
  own: (sc, plain, run, P) => asVerdict(completeness.complete(sc, run, { P, side: 'changed' })),
  ledger: (sc, plain, run, P) => asVerdict(ledgerOf(sc, run, P).rejections),
  record: (sc, plain, run, P) => asVerdict(effects.recordContents(sc, run, {
    P, side: 'changed', eligible: mayKeepRecord(sc), ledger: ledgerOf(sc, run, rules.plan()), record: attribution.recordOf(sc, run),
  })),
  terminal: (sc, plain, run, P) => asVerdict(effects.terminal(sc, run, { P, side: 'changed' })),
  prefix: (sc, plain, run, P) => asVerdict(effects.prefix(sc, run, { P, side: 'changed' })),
};

/**
 * One row: a copy of the positive of `key` (or of `source.run()`), changed by `edit(copy, sc)`, judged by `focus` against the unchanged run.
 * `more`: { focus, label, judgedAs (the scenario the copy is judged as), source: { plain, run }, equal (the same edit on a copy of the
 * unchanged run too must still be rejected by the rule), only (run only where this answers true) }.
 */
function tamper(name, key, rule, event, edit, more = {}) {
  const run = more.only === undefined || more.only ? it : it.skip;
  run(`${name} on ${key}: rejected as ${rule}, and only by it`, async () => {
    const sc = more.judgedAs ? more.judgedAs(scenario(key)) : scenario(key);
    const plain = await (more.source ? more.source.plain() : B.plain(key));
    const changed = B.copy(await (more.source ? more.source.run() : B.positive(key)), slug(`${name}-${key}`));
    edit(changed, sc);
    const focus = more.focus || 'complete';
    const judge = (P) => FOCUS[focus](sc, plain, changed, P);
    const witness = [plain, changed];
    let also;
    if (more.equal) {
      const both = B.copy(plain, slug(`${name}-plain-${key}`));
      edit(both, sc);
      witness.push(both);
      also = () => {
        const v = judgeControl(sc, both, changed, { P: rules.plan() });
        assert.ok(v.rejection, 'the same omission on both sides was accepted');
        assert.equal(v.rejection.rule, rule, JSON.stringify(v.rejection));
      };
    }
    await B.prove({
      name: `${name}-${key}`, key, rule, label: more.label, side: 'changed', event, witness, judge, also,
      complete: focus === 'complete' ? undefined : (P) => judgeControl(sc, plain, changed, { P }),
    });
  });
}

// ---- editors ---------------------------------------------------------------------------------------------------------------------------
// The thread's entries parsed and marked as the ledger marks them (`rec`: inside the record module), at the same indices as the receipt.
const marks = (run) => attribution.markRecord(seq(run).map(attribution.parse));
function at(run, pick, from = 0) {
  const p = marks(run);
  for (let i = from; i < p.length; i += 1) if (pick(p[i])) return i;
  assert.fail('the edit found nothing to change');
}
const recFs = (op, mode) => (e) => e.rec && e.src === 't' && e.kind === 'fs' && e.ev[1] === op && String(e.ev[2]).includes('page-create/') && (mode === undefined || e.ev[3] === mode);
const recNote = (kind) => (e) => e.rec && e.src === 'o' && e.kind === kind;
const lineOf = (e) => JSON.parse(e[1]);
// A traced file operation's capture: the nearest capture of the same op just before it.
function capOf(run, ti) {
  const s = seq(run);
  const op = lineOf(s[ti])[3];
  for (let j = ti - 1; j >= Math.max(0, ti - 4); j -= 1) if (s[j][0] === 'c' && s[j][3] === op) return j;
  return assert.fail(`no capture for ${op}`);
}
const without = (run, idxs) => { const gone = new Set(idxs); run.observe.main['0'] = seq(run).filter((_, i) => !gone.has(i)); };
const dropOp = (run, ti) => without(run, [capOf(run, ti), ti]);
const proofOf = (run, ti) => run.proof.main['0'].find((p) => p[0] === seq(run)[capOf(run, ti)][1]);
// One more of the same operation (its capture under a new ordinal, with a proof line of its own) placed after entry `after`.
function repeatOp(run, ti, after) {
  const s = seq(run);
  const c = structuredClone(s[capOf(run, ti)]);
  const old = c[1];
  c[1] = old + 100000;
  const p = run.proof.main['0'].find((x) => x[0] === old);
  if (p) run.proof.main['0'].push([c[1], ...structuredClone(p.slice(1))]);
  s.splice(after + 1, 0, c, structuredClone(s[ti]));
}
const written = (run) => at(run, recFs('writeSync'));

// The record's file operations, changed after the fact (each row on both routes).
const FD = [
  ['no-verify', 'fd.verified', /writeSync/, (run) => dropOp(run, at(run, recFs('fstatSync'), at(run, recFs('openSync', 'wx'))))],
  // The write moved before the file's own permission check: just after the folder's last lstat ahead of the file's cacls launch.
  ['write-early', 'fd.verify-before-write', /writeSync/, (run) => {
    const w = written(run);
    const s = seq(run);
    const pair = [s[capOf(run, w)], s[w]];
    const launch = s[at(run, (e) => recNote('launch')(e) && /cacls\.exe$/i.test(String(e.facts[2])) && /\.json$/.test(String(e.facts[3][0])))];
    without(run, [capOf(run, w), w]);
    const s2 = seq(run);
    let j = s2.indexOf(launch);
    while (!(s2[j][0] === 't' && lineOf(s2[j])[3] === 'lstatSync')) j -= 1;
    s2.splice(j + 1, 0, ...pair);
  }],
  ['slice-hole', 'fd.slices', /writeSync/, (run) => { seq(run)[capOf(run, written(run))][6][3] = 1; }],
  ['slice-twice', 'fd.slices', /writeSync/, (run) => { const w = written(run); repeatOp(run, w, w); }],
  ['short-total', 'fd.total', /closeSync/, (run) => {
    const w = written(run);
    const c = seq(run)[capOf(run, w)];
    c[6][0] = c[6][1] = c[6][0] - 15;
    const p = proofOf(run, w);
    p[4] = Buffer.from(p[4], 'base64').subarray(0, c[6][0]).toString('base64');
  }],
  ['no-size', 'fd.size', /closeSync/, (run) => dropOp(run, at(run, recFs('fstatSync'), written(run)))],
  ['no-fsync', 'fd.flush-before-close', /./, (run) => dropOp(run, at(run, recFs('fsyncSync')))],
  ['fsync-after-close', 'fd.live', /fsyncSync/, (run) => { const f = at(run, recFs('fsyncSync')); repeatOp(run, f, at(run, recFs('closeSync'), f)); }],
  ['no-close', 'fd.drain', /./, (run) => dropOp(run, at(run, recFs('closeSync'), written(run)))],
  ['unchecked-unlink', 'fd.unlink-name', /unlinkSync/, (run) => dropOp(run, at(run, recFs('lstatSync'), written(run)))],
  ['no-recheck', 'fd.unlink-recheck', /./, (run) => dropOp(run, at(run, recFs('fstatSync'), at(run, recFs('openSync', 'r'))))],
  ['changed-bytes', 'fd.unlink-bytes', /./, (run) => {
    const k = at(run, (e) => e.rec && e.src === 't' && e.kind === 'fs' && e.ev[1] === 'readFileSync' && e.ev[2] === 'number', at(run, recFs('openSync', 'r')));
    const p = proofOf(run, k);
    const b = Buffer.from(p[4], 'base64');
    b[0] ^= 1;
    p[4] = b.toString('base64');
  }],
  ['no-final-name', 'fd.unlink-final-name', /./, (run) => dropOp(run, at(run, recFs('lstatSync'), at(run, recFs('openSync', 'r'))))],
  // The read-back left out after a completed write: the cleanup a failed partial write alone may take.
  ['cleanup-shortcut', 'fd.unlink-shortcut', /./, (run) => {
    const l = at(run, recFs('lstatSync'), written(run));
    const from = capOf(run, l);
    const to = at(run, recFs('closeSync'), l);
    run.observe.main['0'] = seq(run).filter((_, i) => i < from || i > to);
  }],
];

describe('the record\'s descriptor, by its file operations', () => {
  for (const r of ROUTES) for (const [name, rule, event, edit] of FD) tamper(name, `${r}:${PLACED}`, rule, event, edit, { focus: 'ledger', label: 'handle lifetime' });
});

// ---- the environment copy Node makes inside the record's launch -------------------------------------------------------------------------
// Node 20 and 22 copy the environment in JavaScript inside spawnSync (strict-page-platform.js `copyProfile`), Node 26 natively; a copy
// access is one with the runtime frame of node:child_process. The record's launch interval runs from its `beneath` to its `launched`.
const COPY_RT = ['node:child_process', 'normalizeSpawnArguments'];
const copyAccesses = (run) => {
  const p = marks(run);
  const from = p.findIndex(recNote('beneath'));
  const to = p.findIndex((e, i) => i > from && recNote('launched')(e));
  return p.slice(from, to).filter((e) => e.rec && e.src === 't' && e.kind === 'env' && Array.isArray(e.rt) && e.rt[0] === COPY_RT[0]).map((e) => e.i);
};
// A copy access made up from the record's own launch: its frames, a runtime frame in Node's copy, a key every process has.
const madeUpCopy = (run) => ['t', JSON.stringify([99999, 0, 'env', 'get', 'PATH', 'record']), seq(run)[at(run, (e) => e.rec && e.src === 't' && e.kind === 'spawn')][2], COPY_RT];
const ENV = MAJOR >= 26 ? [
  ['copy-on-26', 'env.copy-version', (run) => seq(run).splice(at(run, recNote('beneath')) + 1, 0, madeUpCopy(run))],
  ['copy-outside', 'env.copy-interval', (run) => seq(run).splice(at(run, recNote('launch')), 0, madeUpCopy(run))],
] : [
  ['copy-short', 'env.copy-complete', (run) => { const c = copyAccesses(run); without(run, [c[c.length - 1]]); }],
  ['copy-repeated', 'env.copy-cursor', (run) => { const c = copyAccesses(run); seq(run).splice(c[1] + 1, 0, structuredClone(seq(run)[c[1]])); }],
  ['copy-reordered', 'env.copy-cursor', (run) => { const c = copyAccesses(run); const s = seq(run); [s[c[1]], s[c[2]]] = [s[c[2]], s[c[1]]]; }],
  ['copy-outside', 'env.copy-interval', (run) => {
    const c = copyAccesses(run);
    const s = seq(run);
    const moved = s[c[0]];
    without(run, [c[0]]);
    seq(run).splice(at(run, recNote('launch')), 0, moved);
  }],
];
describe('the environment copy inside the record\'s launch', () => {
  for (const r of ROUTES) for (const [name, rule, edit] of ENV) tamper(name, `${r}:${PLACED}`, rule, /"env"|launched/, edit, { focus: 'ledger', label: 'environment event' });
});

// ---- reached boundaries ----------------------------------------------------------------------------------------------------------------
const bnote = (site, what, key) => note('b', site, what, key);
describe('reached boundaries', () => {
  const key = `dispatch:${PLACED}`;
  tamper('no-ports-hit', key, 'stage.ports-hit', /^probe hit ports$/, (run) => dropNotes(run, note('probe', 'hit', 'ports')), { equal: true });
  tamper('no-ports-members', key, 'stage.ports-members', /^probe ports$/, (run) => dropNotes(run, note('probe', 'ports')), { equal: true });
  tamper('no-files-port', key, 'stage.files-port', /^files call$/, (run) => dropNotes(run, bnote('upload', 'call', 'filesPort')), { equal: true });
  tamper('no-marker', key, 'stage.marker', /^files call openMarker$/, (run) => dropNotes(run, bnote('files', 'call', 'openMarker')), { equal: true });
  for (const r of ROUTES) {
    const k = `${r}:${PLACED}`;
    tamper('no-getter', k, 'stage.getter', /^port call read$/, (run) => dropNotes(run, bnote('port', 'get', 'read')), { equal: true });
    tamper('no-member', k, 'stage.member', /^port call read$/, (run) => dropNotes(run, bnote('backend', 'call', 'read')), { equal: true });
    tamper('no-return', k, 'stage.return', /^port call read$/, (run) => dropNotes(run, bnote('port', 'return', 'read')), { equal: true });
    tamper('no-backend-port', k, 'stage.backend-port', /^upload call backendPort$/, (run) => dropNotes(run, bnote('upload', 'call', 'backendPort')), { equal: true });
  }
});

// ---- Worker threads --------------------------------------------------------------------------------------------------------------------
// A harmless Worker in the principal thread (STRICT_PERTURB worker-fixture), the same on both sides: the copy is changed in its thread's
// evidence only. The thread's trace lines share the main trace file, numbered per thread.
const FIXTURE = { strictPerturb: { kind: 'worker-fixture', mb: 32 } };
const fixtureRuns = new Map();
const fixtureOf = (key) => ({
  plain: () => B.plain(key, FIXTURE),
  run: () => { if (!fixtureRuns.has(key)) fixtureRuns.set(key, B.run(key, `worker-second-${slug(key)}`, FIXTURE)); return fixtureRuns.get(key); },
});
const launchOf = (e) => e[0] === 'o' && ['launch', 'launched', 'thread'].includes(e[1]) && e[2] === '0:1';
const WORKER = [
  ['thread-gone', 'launch.thread', /^main\/0 0:1$/, (run) => { delete run.observe.main['1']; run.traces.main = run.traces.main.filter((e) => e[1] !== 1); }],
  ['thread-id', 'launch.thread', /^main\/0 0:1$/, (run) => editNotes(run, note('thread', '0:1'), (e) => { e[3] = 7; return e; })],
  ['orphan', 'launch.reverse', /^main\/1$/, (run) => dropNotes(run, launchOf)],
  // The Worker's end and the process's own exit line both gone, the main thread's later lines renumbered so its trace stays contiguous.
  ['no-end', 'launch.terminal', /^main\/0 0:1$/, (run) => {
    const exit = run.traces.main.find((e) => e[1] === 0 && e[2] === 'exit');
    const fix = (l) => (l[1] === 0 && l[0] > exit[0] ? [l[0] - 1, ...l.slice(1)] : l);
    dropNotes(run, note('ended', '0:1'));
    run.observe.main['0'] = seq(run).filter((e) => !(e[0] === 't' && lineOf(e)[1] === 0 && lineOf(e)[0] === exit[0]))
      .map((e) => (e[0] === 't' ? [e[0], JSON.stringify(fix(lineOf(e))), ...e.slice(2)] : e));
    run.traces.main = run.traces.main.filter((e) => e !== exit).map(fix);
  }],
  ['no-taps', 'run.worker-install', /^main\/1$/, (run) => editNotes(run, note('install'), (e) => { e[2].taps.openSync = false; return e; }, { thread: '1' })],
  ['mirror-cut', 'run.mirror', /^main\/1$/, (run) => {
    const s = seq(run, 'main', '1');
    const last = s.map((e) => e[0]).lastIndexOf('t');
    s.splice(last, 1);
  }],
];
describe('Worker threads', () => {
  for (const r of ROUTES) for (const [name, rule, event, edit] of WORKER) tamper(name, `${r}:${PLACED}`, rule, event, edit, { source: fixtureOf(`${r}:${PLACED}`) });
});

// ---- the record's contents -------------------------------------------------------------------------------------------------------------
const OTHER_ID = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const batchAttempts = (run, fn) => {
  let n = 0;
  for (const a of run.attempts) {
    if (!/\$batch$/.test(a.url)) continue;
    if (typeof a.body === 'string') a.body = fn(a.body);
    else a.body = { base64: Buffer.from(fn(Buffer.from(a.body.base64, 'base64').toString('utf8')), 'utf8').toString('base64') };
    n += 1;
  }
  assert.ok(n > 0, 'no batch attempt');
};
// One byte of the kept record changed on the copy's disk, its snapshot inventories made to agree (the file's size and digest).
function retainedByte(run) {
  const prefix = 'config/model-apps/page-create/';
  const i = run.result.files.findIndex((f) => f.startsWith(prefix) && f !== prefix);
  const rel = run.result.files[i].split(' ')[0];
  const file = path.join(run.dir, 'snapshot', ...rel.split('/'));
  const b = fs.readFileSync(file);
  b[b.indexOf('"pageId"') + 2] ^= 0x20;
  fs.writeFileSync(file, b);
  const h = crypto.createHash('sha256').update(b).digest('hex');
  run.result.files[i] = `${rel} ${h.slice(0, 16)}:${b.length}`;
  fs.writeFileSync(path.join(run.dir, 'result.json'), JSON.stringify(run.result));
  const inv = JSON.parse(fs.readFileSync(path.join(run.dir, 'snapshot.json'), 'utf8')).map((e) => (e[0] === rel ? [rel, b.length, h] : e));
  fs.writeFileSync(path.join(run.dir, 'snapshot.json'), JSON.stringify(inv));
  run.snapshot = inv;
}
describe('the record\'s contents', () => {
  for (const r of ROUTES) {
    const k = `${r}:${PLACED}`;
    tamper('no-record', k, 'rec.presence', /^batch 1$/, (run) => { dropNotes(run, bnote('backend', 'callback', 'beforeSend')); run.result.recordsAtFirstBatch = []; }, { focus: 'record' });
    tamper('other-id', k, 'rec.mime-id', /^batch 1$/, (run) => {
      let id;
      editNotes(run, bnote('backend', 'callback', 'beforeSend'), (e) => { id = e[7][0][1]; e[7][0][1] = OTHER_ID; return e; });
      run.result.recordsAtFirstBatch = run.result.recordsAtFirstBatch.map((x) => ({ ...x, text: x.text.split(id).join(OTHER_ID) }));
    }, { focus: 'record' });
    tamper('no-create-id', k, 'rec.cardinality', /^batch 1$/, (run) => batchAttempts(run, (t) => t.replace('"uxagentprojectid"', '"uxagentprojectkey"')), { focus: 'record' });
    tamper('retained-byte', `${r}:${LOST}`, 'rec.retained', /^snapshot$/, retainedByte, { focus: 'record' });
  }
});

// ---- the cut and what the service shows of it ------------------------------------------------------------------------------------------
const cutWrite = (run, sc) => effects.serviceOf(run).order.filter((x) => x.method !== 'GET')[(sc.killAfterWrite || sc.loseAnswerAtWrite) - 1];
const svcNote = (what, id) => (e) => e[0] === 'o' && e[1] === 'svc' && e[2] === what && e[3] === id;
const setText = (body, fn) => (typeof body.text === 'string' ? { text: fn(body.text) } : { base64: Buffer.from(fn(Buffer.from(body.base64, 'base64').toString('utf8')), 'utf8').toString('base64') });
// The state after the cut write made the state before it: a write answered and never applied.
const unapplied = (run, sc) => {
  const id = cutWrite(run, sc).id;
  const states = seq(run).filter(svcNote('state', id));
  assert.equal(states.length, 2);
  states[1][4] = states[0][4];
};
const WRITE_AT = /^svc request \d+ POST \S+\$batch$/;
describe('the cut and what the service shows of it', () => {
  for (const r of ROUTES) {
    const k = `${r}:${LOST}`;
    tamper('outer-400', k, 'term.outer', WRITE_AT, (run, sc) => editNotes(run, svcNote('answer', cutWrite(run, sc).id), (e) => { e[4] = 400; return e; }), { focus: 'terminal' });
    tamper('inner-400', k, 'term.inner', WRITE_AT, (run, sc) => editNotes(run, svcNote('answer', cutWrite(run, sc).id), (e) => {
      e[6] = setText(e[6], (t) => t.replace(/HTTP\/1\.1 2\d\d[^\r\n]*/, 'HTTP/1.1 400 Bad Request'));
      return e;
    }), { focus: 'terminal' });
    tamper('create-unapplied', k, 'term.effect', WRITE_AT, unapplied, { focus: 'terminal' });
    // The interrupted write applied after all: the service ends in another state than it started in.
    tamper('interrupt-applied', `${r}:upload/sigint-placed`, 'term.unsent', /^svc end$/, (run) => {
      const states = seq(run).filter((e) => e[0] === 'o' && e[1] === 'svc' && e[2] === 'state');
      const last = states[states.length - 1];
      const s = JSON.parse(last[4]);
      s.messages = [...(s.messages || []), 'applied'];
      last[4] = JSON.stringify(s);
    }, { focus: 'terminal' });
    // A request the service served in another place than the trace dispatched it: the second request names the third's address.
    tamper('join-moved', k, 'prefix.join', /"dispatch"/, (run) => {
      const req = seq(run).filter((e) => e[0] === 'o' && e[1] === 'svc' && e[2] === 'request');
      req[1][5] = req[2][5];
    }, { focus: 'prefix' });
  }
  tamper('update-unapplied', 'script:upload/update-lost-batch', 'term.effect', WRITE_AT, unapplied, { focus: 'terminal' });
  tamper('turn-unapplied', 'script:upload/turn-lost-batch', 'term.effect', WRITE_AT, unapplied, { focus: 'terminal' });
  tamper('publish-unapplied', 'script:upload/placed-killed-after-publish', 'term.effect', /^svc request \d+ POST \S+PublishXml$/, unapplied, { focus: 'terminal' });
});

// ---- a run that left less evidence -----------------------------------------------------------------------------------------------------
describe('a run that left less evidence', () => {
  tamper('no-service-log', `script:${PLACED}`, 'run.service', /^log\.json$/, (run) => { run.log = null; run.result.service = null; });
  tamper('trace-cut-to-exit', `dispatch:${PLACED}`, 'run.mirror', /^main\/0$/, (run) => { run.traces.main = run.traces.main.filter((e) => e[2] === 'exit' || e[2] === 'end'); });
  tamper('child-never-reported', `script:${LOST}`, 'launch.injected', /run-1/, (run) => { delete run.observe['run-1']; delete run.traces['run-1']; });
  tamper('attempt-dropped', `dispatch:${LOST}`, 'prefix.counts', /^\[/, (run) => { run.attempts.pop(); });
  tamper('judged-as-second-write', 'script:upload/placed-killed-after-batch', 'term.cut', /"kill"/, () => {}, { focus: 'terminal', judgedAs: (sc) => ({ ...sc, killAfterWrite: 2 }) });
  tamper('judged-as-normal-end', 'dispatch:upload/sigint-placed', 'term.cut', /"sigint"/, () => {}, { focus: 'terminal', judgedAs: (sc) => ({ ...sc, sigintAtWrite: false }) });
});

// ---- POSIX only ------------------------------------------------------------------------------------------------------------------------
// The record's POSIX path (strict-page-fs-lifecycle.js): the folder opened O_RDONLY|O_DIRECTORY|O_NOFOLLOW as the folder just made, given
// 0700 and read back through that descriptor; the file opened "wx" 0600, given 0600 and read back as a plain file of the current user with
// one link; and no launch at all. Proof identities are [dev, ino, nlink, mode, size, uid]. Registered only where the record takes that path.
if (process.platform !== 'win32') {
  const folderOpen = (run) => at(run, (e) => e.rec && e.src === 't' && e.kind === 'fs' && e.ev[1] === 'openSync' && !['wx', 'r'].includes(e.ev[3]));
  // The read-back stat of the record's file: the fstat right after the file's own fchmod.
  const fileReadback = (run) => at(run, recFs('fstatSync'), at(run, recFs('fchmodSync'), at(run, recFs('openSync', 'wx'))));
  const identity = (run, ti, fn) => { const p = proofOf(run, ti); p[3] = fn([...p[3]]); };
  const POSIX = [
    ['no-nofollow', 'fd.posix-flags', /openSync/, (run) => { const c = seq(run)[capOf(run, folderOpen(run))]; c[6][0] = Number(c[6][0]) & ~fs.constants.O_NOFOLLOW; }],
    ['other-folder', 'fd.posix-dir', /openSync/, (run) => identity(run, folderOpen(run), (id) => { id[1] = `${id[1]}9`; return id; })],
    ['wrong-mode', 'acl.posix-mode', /fstatSync/, (run) => identity(run, fileReadback(run), (id) => { id[3] = String((Number(id[3]) & ~0o7777) | 0o644); return id; })],
    ['other-owner', 'acl.posix-mode', /fstatSync/, (run) => identity(run, fileReadback(run), (id) => { id[5] = String(Number(id[5]) + 1); return id; })],
    ['two-links', 'acl.posix-mode', /fstatSync/, (run) => identity(run, fileReadback(run), (id) => { id[2] = 2; return id; })],
    ['no-readback', 'acl.posix-readback', /writeSync/, (run) => dropOp(run, fileReadback(run))],
    ['record-launch', 'launch.posix-none', /"launch"/, (run) => {
      const open = at(run, recFs('openSync', 'wx'));
      const frames = seq(run)[open][2];
      seq(run).splice(capOf(run, open), 0, ['o', 'launch', '0:99', 'spawnSync', '/bin/true', [], [], frames], ['o', 'launched', '0:99', 'spawnSync', 'returned', 0, null, null, null]);
    }],
  ];
  const LABEL = { fd: 'handle lifetime', acl: 'ACL', launch: 'executable' };
  describe('the record\'s POSIX path', () => {
    for (const r of ROUTES) for (const [name, rule, event, edit] of POSIX) tamper(name, `${r}:${PLACED}`, rule, event, edit, { focus: 'ledger', label: LABEL[rule.split('.')[0]] });
  });
}
