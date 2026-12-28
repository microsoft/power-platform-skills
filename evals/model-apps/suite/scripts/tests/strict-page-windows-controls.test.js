'use strict'; // @test area=support layer=entry kind=guard
// The strict page observer's Windows controls: what the record's launches on Windows may be, proved on copies of kept receipts
// (helpers/strict-page-controls.js `prove`). Three sources:
//   - an ASCII run, the plain branch: `whoami` for the user's SID and `icacls` / `cacls` on the new folder and file only, each resolved in
//     System32 with its fixed options;
//   - a run under a root whose name the ACL tools cannot be given (outside ASCII), named as the record's fallback: one Worker on the
//     record's PowerShell helper, whose thread starts the fixed program and speaks its numbered, UTF-16-base64 protocol;
//   - the helper's real-clock proof (helpers/strict-page-helper-proof.js), which forces a start and a request that never answer, asks the
//     real program to spell a list and to refuse one, and ends each helper.
// Nothing here applies a permission to a real path: every wrong permission, target or protocol step is a change made to a captured copy.
// STRICT_PAGE_RECEIPTS=<folder> keeps every run and every proof there.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const attribution = require('./helpers/strict-page-attribution.js');
const helper = require('./helpers/strict-page-helper.js');
const rules = require('./helpers/strict-page-rules.js');
const runner = require('./helpers/strict-page-runner.js');
const { bench, scenario, editNotes, note, seq } = require('./helpers/strict-page-controls.js');

const WIN = process.platform === 'win32';
const B = WIN ? bench('windows') : null;
const { judgeControl, mayKeepRecord, runKept, slug } = runner;
const ROUTES = ['script', 'dispatch'];
const PLACED = 'upload/create-placed';
// A SID of the documented shape that is nobody's here: what a list naming someone else would carry.
const OTHER_SID = 'S-1-5-21-1000000000-2000000000-3000000000-1001';

const asVerdict = (list) => ({ ok: !list.length, rejection: list[0] || null, checks: list, legacy: null });
const ledgerOf = (sc, run, P) => asVerdict(attribution.ledger(sc, run, { P, side: 'changed', eligible: mayKeepRecord(sc) }).rejections);

// ---- the named fallback's runs ---------------------------------------------------------------------------------------------------------
// Two runs of each route under one root outside ASCII, one after the other (they share its seed): the unchanged run a changed copy is
// judged against, and the run that is copied. The root is the bench's own scratch, removed at exit.
const fallbackRoot = WIN ? fs.mkdtempSync(path.join(os.tmpdir(), 'spw-')) : null;
if (WIN) process.on('exit', () => fs.rmSync(fallbackRoot, { recursive: true, force: true, maxRetries: 5 }));
const fallbackRuns = new Map();
function fallback(key) {
  if (!fallbackRuns.has(key)) {
    const root = path.join(fallbackRoot, `r\u00e9cord-${fallbackRuns.size + 1}`);
    const kept = (name) => runKept(scenario(key), B.tree, root, path.join(B.base, 'runs', slug(`${name}-${key}`)), { fallback: true });
    fallbackRuns.set(key, kept('fallback-plain').then(async (plain) => ({ plain, positive: await kept('fallback-positive') })));
  }
  return fallbackRuns.get(key);
}

/** One row on a copy of a kept run (`from`: 'ascii' or 'fallback'), its ledger asked first, then the complete judge of the same copy. */
function row(name, key, rule, event, edit, from) {
  it(`${name} on ${key}: rejected as ${rule}, and only by it`, async () => {
    const sc = scenario(key);
    const pair = from === 'fallback' ? await fallback(key) : { plain: await B.plain(key), positive: await B.positive(key) };
    const changed = B.copy(pair.positive, slug(`${name}-${key}`));
    edit(changed);
    await B.prove({
      name: `${name}-${key}`, key, rule, side: 'changed', event, witness: [pair.plain, changed],
      judge: (P) => ledgerOf(sc, changed, P),
      complete: (P) => judgeControl(sc, pair.plain, changed, { P }),
    });
  });
}

// ---- editors ---------------------------------------------------------------------------------------------------------------------------
const marks = (run) => attribution.markRecord(seq(run).map(attribution.parse));
/** The record's own launch note of `exe` (a file name), as it is in the receipt. */
function recordLaunch(run, exe) {
  const s = seq(run);
  const e = marks(run).find((x) => x.rec && x.src === 'o' && x.kind === 'launch' && path.posix.basename(String(x.facts[2])).toLowerCase() === exe);
  assert.ok(e, `no record launch of ${exe}`);
  return s[e.i];
}
/** The SID `whoami` answered the record with: the last fact of its `launched` note. */
function sidOf(run) {
  const launch = recordLaunch(run, 'whoami.exe');
  const done = seq(run).find((e) => e[0] === 'o' && e[1] === 'launched' && e[2] === launch[2]);
  assert.ok(done && /^S-1-/.test(done[done.length - 1]), 'no SID answered');
  return done[done.length - 1];
}
const b64 = (s) => Buffer.from(s, 'utf16le').toString('base64');
const workerLaunch = note('launch', undefined, 'Worker');
const shellLaunch = note('launch');
// One protocol request, changed on both of its ends: the asking thread's `post` and the text the helper's thread wrote to the program.
function request(run, n, fn) {
  const starts = (t) => String(t).startsWith(`${n} `);
  editNotes(run, (e) => note('port', 'post')(e) && starts(e[3]), (e) => { e[3] = fn(e[3]); return e; }, { count: 1 });
  editNotes(run, (e) => note('pipe', undefined, 'in')(e) && starts(e[4]), (e) => { e[4] = `${fn(e[4].replace(/\n$/, ''))}\n`; return e; }, { thread: '1', count: 1 });
}
const words = (run, n) => {
  const e = seq(run).find((x) => note('port', 'post')(x) && String(x[3]).startsWith(`${n} `));
  assert.ok(e, `no request ${n}`);
  return String(e[3]).split(' ');
};
const lastWord = (value) => (t) => t.replace(/ \S+$/, ` ${value}`);

// ---- the plain branch: `whoami`, `icacls` and `cacls` --------------------------------------------------------------------------------
const ASCII = [
  ['acl-other-target', 'acl.target', /icacls\.exe",\["[^"]*page-create-other/, (run) => {
    const l = recordLaunch(run, 'icacls.exe');
    editNotes(run, (e) => e === l, (e) => { e[5][0] = `${e[5][0]}-other`; return e; }, { count: 1 });
  }],
  ['acl-other-sid', 'acl.sid', /icacls\.exe/, (run) => {
    const sid = sidOf(run);
    const l = recordLaunch(run, 'icacls.exe');
    editNotes(run, (e) => e === l, (e) => { e[5] = e[5].map((v) => v.split(sid).join(OTHER_SID)); return e; }, { count: 1 });
  }],
  ['other-option', 'launch.tool-options', /whoami\.exe/, (run) => {
    const l = recordLaunch(run, 'whoami.exe');
    editNotes(run, (e) => e === l, (e) => { e[6] = e[6].map((o) => (o[0] === 'timeout' ? ['timeout', ['n', '30000']] : o)); return e; }, { count: 1 });
  }],
  // The fallback is never chosen for a root the tools can be given: a helper Worker started by the record before its `whoami`.
  ['fallback-on-ascii', 'launch.fast-only', /"0:99","Worker"/, (run) => {
    const s = seq(run);
    const w = recordLaunch(run, 'whoami.exe');
    s.splice(s.indexOf(w), 0, ['o', 'launch', '0:99', 'Worker', `<PLUGIN>/${helper.WORKER}`, [], [], w[w.length - 1]], ['o', 'launched', '0:99', 'Worker', 'returned', 'started', null, null, null]);
  }],
];

// ---- the named fallback: the Worker, its program and its protocol -----------------------------------------------------------------------
const FALLBACK = [
  ['other-worker', 'launch.helper-file', /"launch","1:1"/, (run) => editNotes(run, workerLaunch, (e) => { e[4] = '<PLUGIN>/scripts/host/process-runner.js'; return e; }, { count: 1 })],
  ['other-shell', 'launch.helper-file', /cmd\.exe/, (run) => editNotes(run, shellLaunch, (e) => { e[4] = 'C:/Windows/System32/cmd.exe'; return e; }, { thread: '1', count: 1 })],
  ['other-script', 'launch.helper-script', /powershell\.exe/, (run) => editNotes(run, workerLaunch, (e) => {
    const m = e[6][0][1][3].find((k) => k[0] === 'script');
    m[2] = [m[2][0], m[2][1], '0'.repeat(16)];
    return e;
  }, { count: 1 })],
  ['other-options', 'launch.helper-options', /powershell\.exe/, (run) => editNotes(run, shellLaunch, (e) => {
    e[6] = e[6].map((o) => (o[0] === 'windowsHide' ? ['windowsHide', ['b', false]] : o));
    return e;
  }, { thread: '1', count: 1 })],
  ['other-port', 'launch.helper-port', /"Worker"/, (run) => editNotes(run, note('port', 'given'), (e) => { e[4] = 16; return e; }, { thread: '1', count: 1 })],
  ['no-startup', 'launch.helper-startup', /"ready"/, (run) => {
    const s = seq(run, 'main', '1');
    const i = s.findIndex((e) => note('port', 'answer')(e) && JSON.stringify(e[3]).includes('"ready"'));
    assert.ok(i >= 0, 'no ready answered');
    s.splice(i, 1);
  }],
  ['other-id', 'acl.helper-id', /"post","7 read /, (run) => editNotes(run, (e) => note('port', 'post')(e) && String(e[3]).startsWith('1 '), (e) => { e[3] = e[3].replace(/^1 /, '7 '); return e; }, { count: 1 })],
  ['other-verb', 'acl.helper-verb', /"post","1 read \S+ \S+"/, (run) => request(run, 1, (t) => `${t} ${t.split(' ')[2]}`)],
  ['other-encoding', 'acl.helper-encoding', /"post","1 read XAB"/, (run) => request(run, 1, lastWord('XAB'))],
  ['helper-other-target', 'acl.helper-target', /"post","1 read /, (run) => request(run, 1, lastWord(b64('C:\\elsewhere')))],
  ['other-list', 'acl.helper-list', /"post","2 replace /, (run) => request(run, 2, lastWord(b64(`D:PAI(A;OICI;FA;;;${OTHER_SID})`)))],
  // The folder read back after its replacement, asked as a second replacement with the same list instead.
  ['second-replace', 'acl.helper-retry', /"post","3 replace /, (run) => {
    const list = words(run, 2).slice(2).join(' ');
    request(run, 3, () => `3 replace ${list}`);
  }],
  ['helper-survives', 'launch.helper-drain', /"answer"/, (run) => { run.result.drain = run.result.drain.map((d) => ({ ...d, gone: false })); }],
];

// ---- the helper's real clock ---------------------------------------------------------------------------------------------------------
let clock = null;
const CLOCK = [
  ['slow-start', 'launch.helper-timeout', /start-timeout/, (r) => { r.cases.find((c) => c.kind === 'start-timeout').elapsedMs += 60000; }],
  ['other-bound', 'launch.helper-timeout', /requestMs/, (r) => { r.bounds.requestMs = 10000; }],
  ['wrong-spell', 'acl.helper-retry', /spell/, (r) => { r.cases.find((c) => c.kind === 'spell').answer = `D:PAI(A;OICI;FA;;;${OTHER_SID})`; }],
  ['refusal-as-timeout', 'acl.helper-retry', /refused/, (r) => { Object.assign(r.cases.find((c) => c.kind === 'refused'), { failure: 'timeout' }); }],
  ['lost-ack', 'launch.helper-ack', /spell/, (r) => { r.cases.find((c) => c.kind === 'spell').ack = null; }],
  ['helper-survives', 'launch.helper-drain', /refused/, (r) => { r.cases.find((c) => c.kind === 'refused').gone = false; }],
];

describe('the record\'s launches on Windows', { skip: !WIN && 'Windows only' }, () => {
  describe('the plain branch', () => {
    for (const r of ROUTES) for (const [name, rule, event, edit] of ASCII) row(name, `${r}:${PLACED}`, rule, event, edit, 'ascii');
  });

  describe('the named fallback', () => {
    for (const r of ROUTES) {
      it(`an untouched fallback run of ${r} is accepted, with its helper proved gone`, async () => {
        const { plain, positive } = await fallback(`${r}:${PLACED}`);
        assert.equal(positive.result.fallback, true);
        assert.ok(positive.result.drain.length && positive.result.drain.every((d) => d.gone === true), JSON.stringify(positive.result.drain));
        const v = judgeControl(scenario(`${r}:${PLACED}`), plain, positive, { P: rules.plan() });
        assert.equal(v.ok, true, JSON.stringify(v.rejection));
      });
      for (const [name, rule, event, edit] of FALLBACK) row(name, `${r}:${PLACED}`, rule, event, edit, 'fallback');
    }
  });

  describe('the helper\'s real clock', () => {
    before(() => {
      const file = path.join(B.base, 'helper-clock.json');
      childProcess.execFileSync(process.execPath, [path.join(__dirname, 'helpers', 'strict-page-helper-proof.js'), B.tree, file], { stdio: 'pipe', timeout: 120000 });
      clock = JSON.parse(fs.readFileSync(file, 'utf8'));
    });
    it('the untouched proof is accepted', () => {
      assert.deepEqual(helper.judgeClock(clock, { P: rules.plan(), side: 'positive' }), []);
    });
    for (const [name, rule, event, edit] of CLOCK) {
      it(`${name} in the helper's proof: rejected as ${rule}, and only by it`, async () => {
        const changed = structuredClone(clock);
        edit(changed);
        await B.prove({
          name: `clock-${name}`, key: `script:${PLACED}`, rule, side: 'changed', event, witness: [{ result: changed }],
          judge: (P) => asVerdict(helper.judgeClock(changed, { P, side: 'changed' })),
        });
      });
    }
  });
});
