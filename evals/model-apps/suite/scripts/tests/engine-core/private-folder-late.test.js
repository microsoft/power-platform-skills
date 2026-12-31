'use strict'; // @test area=engine-core layer=entry kind=behaviour
// What a command says when Windows PowerShell gave no answer in time while a folder or a file was made private (host/private-folder.js: that module says what it could not check, and nothing more).
// What became of the rows, the import or the app, and what to do next, is the caller's to say, and depends on WHEN it happened: each phase of each command has its test, over the real runner and the
// real lock-down with a stand-in for the machine's programs - and where the words name a next step, that step is taken and works.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { machine, E, EF, notStarted } = require('../helpers/windows-access-stand-in.js');
const { setup, nonGets, filterFix, runnerWith } = require('../helpers/data-fix-journal-setup.js');
const HOST = path.join(PLUGIN_ROOT, 'scripts', 'host');
// The modules that keep a create's record take the lock-down when they load, so what they are given is put in its place first: the real one, unless a test says it had no answer in time.
const privateFolders = require(path.join(HOST, 'private-folder.js'));
let recordFolder = null;
for (const name of ['lockDownFolder', 'makePrivateFolder']) {
  const real = privateFolders[name];
  privateFolders[name] = (...args) => (recordFolder ? recordFolder(() => real(...args)) : real(...args));
}
const { createJournal } = require(path.join(HOST, 'app-create-journal.js'));
const { recover } = require(path.join(HOST, 'app-create-record.js'));
const { recordedPageCreate } = require(path.join(HOST, 'page-create-record.js'));
const { createPrivateFile, lockDownFolder } = privateFolders;
const { createPrivateFileInParts, appendPrivateFile } = require(path.join(HOST, 'private-file-parts.js'));
const { findingOf } = require(path.join(PLUGIN_ROOT, 'engine', 'support', 'readonly-operations.js'));

// A machine whose helper has no answer in time when a new file's list is read back. 'cacls' cannot be started for a file, so that read is the helper's.
function lateMachine(dir) {
  const m = machine({ lists: { [dir]: E() }, fail: (name, args) => {
    if (name === 'cacls' && args[0] !== dir) return notStarted('cacls');
    return name === 'helper.read' ? null : undefined;
  } });
  return m.deps({ helper: { ...m.helper, failure: () => 'timeout' } });
}
const ASCII_TEMP = !/[^\x20-\x7e]/.test(require('node:os').tmpdir());
const SKIP = { skip: !ASCII_TEMP && 'the temporary folder\'s path is not ASCII: the lock-down reads such a path through its helper, which other tests pin' };
const FILE_LATE = 'A private folder could not be checked: Windows PowerShell did not answer in time when a file\'s access list was read.';
// Every other file is made the plain way: the real one starts three programs a file, and is pinned in the lock-down's own tests.
const plain = {
  mkdirNew: (dir) => fs.mkdirSync(dir),
  createPrivate(dir, name, value) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, typeof value === 'string' ? value : [...value].join(''), { flag: 'wx', mode: 0o600 });
    return file;
  },
  appendPrivate: (file, text) => fs.appendFileSync(file, text),
};
const runner = runnerWith(plain);
// The runner whose files named by 'late' are made on that machine; every other one is made as usual. 'full' names the batch journal's records the disk refuses.
const lateRunner = (late, full = null) => runnerWith({
  ...plain,
  createPrivate(dir, name, value) {
    if (!late.test(name)) return plain.createPrivate(dir, name, value);
    return (typeof value === 'string' ? createPrivateFile : createPrivateFileInParts)(dir, name, value, lateMachine(dir));
  },
  appendPrivate(file, text) {
    if (full && full.test(text)) throw new Error('the disk is full');
    if (!late.test(path.basename(file))) return plain.appendPrivate(file, text);
    return appendPrivateFile(file, text, { ...lateMachine(path.dirname(file)), made: new Map() });
  },
});
const failureOf = (promise) => promise.then(() => assert.fail('it was to fail'), (error) => error);
const contents = (dir) => Object.fromEntries(fs.readdirSync(dir).map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')]).filter(([, text]) => text !== ''));

// --- a data fix: every verb and phase ----------------------------------------------------------------------------------------------------------------------

async function planned(rows = 3) {
  const s = setup({ rows });
  const writes = [];
  s.org.onBatch = async ({ body }) => { writes.push(...writesIn(body)); return null; };
  const plan = await runner.planDataFix({ ...s.base, request: filterFix });
  return { org: s.org, writes, folder: plan.folder, approve: { ...s.base, planId: plan.planId, approve: plan.planDigest, options: { batchSize: 1 } }, revert: { ...s.base, planId: plan.planId, options: { batchSize: 1 } } };
}
const SECOND = /"event":"intent","index":1/;
// The writes a request's change sets hold, as "<row id> <what it is set to>": PATCH /api/data/v9.2/contoso_tickets(<id>) HTTP/1.1, its headers, an empty line and the row's JSON.
const writesIn = (body) => [...String(body).matchAll(/PATCH [^\r\n]*\(([0-9a-f-]{36})\)[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n([^\r\n]*)/gi)].map((m) => `${m[1].toLowerCase()} ${m[2]}`);
// Where a run starts from.
const START = {
  planned,
  'an apply that stopped after one batch': async () => { const s = await planned(); await lateRunner(/$^/, SECOND).applyApprovedPlan(s.approve); return s; },
  'an apply whose result was not recorded': async () => {
    const s = await START.applied();
    for (const name of ['result-002-apply.json', 'journal-002-apply-result.json']) fs.rmSync(path.join(s.folder, name));
    return s;
  },
  applied: async () => { const s = await planned(); await runner.applyApprovedPlan(s.approve); return s; },
  'applied in two runs': async () => { const s = await START['an apply that stopped after one batch'](); await runner.resumeRemaining(s.approve); return s; },
};
const reviewed = (start) => async () => { const s = await START[start](); const { revertDigest } = await runner.revertApplied(s.revert); return { ...s, revert: { ...s.revert, approve: revertDigest } }; };
START['a revert, reviewed'] = reviewed('applied');
START['a revert whose result was not recorded'] = async () => {
  const s = await START['a revert, reviewed']();
  await runner.revertApplied(s.revert);
  for (const name of ['result-004-revert.json', 'journal-004-revert-result.json']) fs.rmSync(path.join(s.folder, name));
  return s;
};
START['a revert of two parts, reviewed'] = reviewed('applied in two runs');
const VERB = { apply: ['applyApprovedPlan', 'approve'], resume: ['resumeRemaining', 'approve'], revert: ['revertApplied', 'revert'] };

// What the words name is run until nothing is left to do, or until a record that cannot be told is refused by its name.
async function follow(s, message, asked) {
  for (let step = 0; step < 4; step += 1) {
    const verb = /Run .resume. with/.test(message) ? 'resume' : /Run .revert. with the same options but without --approve/.test(message) ? 'revert' : asked;
    let answer;
    try {
      // eslint-disable-next-line no-await-in-loop
      if (verb !== 'revert') answer = await runner[VERB[verb][0]](s.approve);
      else {
        const again = { ...s.revert, approve: undefined };
        // eslint-disable-next-line no-await-in-loop
        answer = await runner.revertApplied(again);
        assert.ok(!answer.approvalNeeded || fs.statSync(answer.review).size > 0, 'a review handed out is one that can be read');
        // eslint-disable-next-line no-await-in-loop
        if (answer.approvalNeeded) answer = await runner.revertApplied({ ...again, approve: answer.revertDigest });
      }
    } catch (error) {
      if (error.code === 'DATA_FIX_ALREADY_REVERTED') return error.details.operation.status;
      if (/^The batch journal batches-\d+-[a-z]+\.jsonl cannot be read .*; nothing was sent\. Plan again\.$/.test(error.message)) return 'plan again';
      const named = /recorded as (journal-\d+-[a-z]+-send\.json) has no recorded result.*Plan again/.exec(error.message);
      assert.ok(named && !/empty/.test(error.message), error.message);
      return named[1];
    }
    if (answer.operation.status !== 'partial') return answer.operation.status;
    message = 'Run `resume` with the same options';
  }
  return 'no end';
}

// [verb, where it starts, the records whose check had no answer, what the disk refused before, where the words lead]. Two records are two failures in a row.
const ENDS = { apply: 'repaired', resume: 'repaired', revert: 'reverted' };
const PHASES = [
  ['apply', 'planned', ['approval.json']],
  ['apply', 'planned', ['journal-001-apply-send.json'], null, 'journal-001-apply-send.json'],
  ['apply', 'planned', ['batches-001-apply.jsonl']],
  ['apply', 'planned', ['batches-001-apply.jsonl', 'journal-002-apply-result.json'], null, 'plan again'],
  ['apply', 'planned', ['result-002-apply.json']],
  ['apply', 'planned', ['journal-002-apply-result.json']],
  ['apply', 'planned', ['result-002-apply.json'], /"event":"outcome"/, 'unknown'],
  ['apply', 'planned', ['journal-002-apply-result.json'], /"event":"outcome"/],
  ['apply', 'an apply whose result was not recorded', ['result-002-apply.json']],
  ['apply', 'an apply whose result was not recorded', ['journal-002-apply-result.json']],
  ['resume', 'an apply that stopped after one batch', ['journal-003-resume-send.json'], null, 'journal-003-resume-send.json'],
  ['resume', 'an apply that stopped after one batch', ['batches-003-resume.jsonl']],
  ['resume', 'an apply that stopped after one batch', ['batches-003-resume.jsonl', 'journal-004-resume-result.json'], null, 'plan again'],
  ['resume', 'an apply that stopped after one batch', ['result-004-resume.json']],
  ['resume', 'an apply that stopped after one batch', ['journal-004-resume-result.json']],
  ['resume', 'an apply that stopped after one batch', ['result-004-resume.json'], /"event":"outcome"/, 'unknown'],
  ['apply', 'a revert whose result was not recorded', ['result-004-revert.json'], null, 'reverted'],
  ['resume', 'a revert whose result was not recorded', ['result-004-revert.json'], null, 'reverted'],
  ['revert', 'a revert whose result was not recorded', ['result-004-revert.json']],
  ['resume', 'an apply whose result was not recorded', ['result-002-apply.json']],
  ['resume', 'an apply whose result was not recorded', ['journal-002-apply-result.json']],
  ['revert', 'applied', ['revert-review-']],
  ['revert', 'an apply whose result was not recorded', ['result-002-apply.json']],
  ['revert', 'a revert, reviewed', ['journal-003-revert-send.json'], null, 'journal-003-revert-send.json'],
  ['revert', 'a revert, reviewed', ['batches-003-revert.jsonl']],
  ['revert', 'a revert, reviewed', ['batches-003-revert.jsonl', 'journal-004-revert-result.json'], null, 'plan again'],
  ['revert', 'a revert, reviewed', ['result-004-revert.json']],
  ['revert', 'a revert, reviewed', ['journal-004-revert-result.json']],
  ['revert', 'a revert of two parts, reviewed', ['journal-007-revert-send.json'], null, 'journal-007-revert-send.json'],
  ['revert', 'a revert of two parts, reviewed', ['batches-007-revert.jsonl']],
  ['revert', 'a revert of two parts, reviewed', ['batches-007-revert.jsonl', 'journal-008-revert-result.json'], null, 'plan again'],
  ['revert', 'a revert of two parts, reviewed', ['result-008-revert.json']],
  ['revert', 'a revert of two parts, reviewed', ['journal-008-revert-result.json']],
];

test('data fix: whatever record had no answer in time, in one failure or in two, the words say only what this run has seen, and the command they name finds out the rest', SKIP, async (t) => {
  for (const [verb, start, records, full = null, end = ENDS[verb]] of PHASES) {
    await t.test(`${verb}, from ${start}: ${full ? 'an outcome the disk refused, then ' : ''}${records.join(', then ')}`, async () => {
      const s = await START[start]();
      const before = contents(s.folder);
      const mark = s.org.requests.length;
      const [method, args] = VERB[verb];
      const error = await failureOf(lateRunner(new RegExp(`^(?:${records.map((name) => name.replace(/\./g, '\\.')).join('|')})`), full)[method](s[args]));
      const { message } = findingOf(error, 'FALLBACK');
      // What is true is asked of the service: the rows it was sent by this run - or by the earlier run whose result this one was to record.
      const sent = nonGets(s.org, mark).length > 0 || / whose result was not recorded$/.test(start);
      const next = verb === 'revert' || /^a revert/.test(start) ? '`revert` with the same options but without --approve' : sent ? '`resume` with the same options' : 'the same command again';
      assert.equal(message, `${FILE_LATE} ${sent ? 'Some rows may have been sent.' : 'This run sent no row.'} Run ${next}.`);
      const after = contents(s.folder);
      for (const [name, text] of Object.entries(before)) assert.equal(after[name], text, `${name} is as it was`);
      assert.equal(await follow(s, message, verb), end);
      const last = contents(s.folder);
      for (const [name, text] of Object.entries(after)) assert.ok(last[name].startsWith(text), `${name} was not removed or written over`);
    });
  }
  await t.test('plan', async () => {
    for (const late of [/^plan\.json$/, /^review\.txt$/]) {
      const s = setup({ rows: 2 });
      const message = findingOf(await failureOf(lateRunner(late).planDataFix({ ...s.base, request: { ...filterFix } })), 'FALLBACK').message;
      assert.equal(message, `${FILE_LATE} This run sent no row. Run the same command again.`);
      assert.ok(fs.statSync((await runner.planDataFix({ ...s.base, request: { ...filterFix } })).review).size > 0);
    }
  });
});

START['a revert that stopped after one batch'] = async () => { const s = await START['a revert, reviewed'](); await lateRunner(/$^/, SECOND).revertApplied(s.revert); return s; };
START['a revert of two parts'] = async () => { const s = await START['a revert of two parts, reviewed'](); await runner.revertApplied(s.revert); return s; };

test('data fix: an empty record is no record - with each one empty in turn, with and without its batch journal and its result file, no row is ever sent twice', async (t) => {
  for (const [start, verbs] of [
    ['an apply that stopped after one batch', ['apply', 'resume', 'resume', 'revert']],
    ['applied in two runs', ['resume', 'apply', 'resume', 'revert']],
    ['a revert that stopped after one batch', ['revert', 'revert', 'resume', 'apply']],
    ['a revert of two parts', ['revert', 'revert', 'resume', 'apply']],
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const names = fs.readdirSync((await START[start]()).folder).filter((name) => (start === 'a revert of two parts' ? /-revert\b/ : /^(?:journal|result|batches)-|^(?:approval|revert-review)/).test(name));
    for (const name of names) {
      const number = Number((/-(\d+)-/.exec(name) || [])[1]);
      const ofSend = (n) => names.filter((other) => /^batches-/.test(other) && Number(/-(\d+)-/.exec(other)[1]) === n);
      const log = /-(?:send\.json|\w+\.jsonl)$/.test(name) ? ofSend(number) : ofSend(number - 1);
      const result = names.filter((other) => /^result-/.test(other) && Number(/-(\d+)-/.exec(other)[1]) === (/-send\.json$/.test(name) ? number + 1 : number));
      const without = Number.isInteger(number) ? [[], log, result, [...log, ...result]] : [[]];
      for (const gone of without.filter((list, i) => i === 0 || (list.length && !list.includes(name)))) {
        // eslint-disable-next-line no-await-in-loop
        await t.test(`${start}: ${name} is empty${gone.length ? `, without ${gone.join(' and ')}` : ''}`, async () => {
          const s = await START[start]();
          fs.writeFileSync(path.join(s.folder, name), '');
          for (const other of gone) fs.rmSync(path.join(s.folder, other));
          // Every write the service was sent, whether it took it or refused it: what each row was to be set to.
          for (const verb of verbs) {
            const [method, args] = VERB[verb];
            // eslint-disable-next-line no-await-in-loop
            const answer = await runner[method]({ ...s[args], ...(verb === 'revert' ? { approve: undefined } : {}) }).catch((error) => error);
            // eslint-disable-next-line no-await-in-loop
            if (answer.approvalNeeded) await runner.revertApplied({ ...s.revert, approve: answer.revertDigest }).catch((error) => error);
          }
          assert.ok(s.writes.length >= 1);
          assert.deepEqual(s.writes.filter((write, i) => s.writes.indexOf(write) !== i), [], 'sent twice');
        });
      }
    }
  }
});

test('data fix: a batch journal without its send entry is a send whose record is gone - every verb refuses, names it and sends nothing', async (t) => {
  for (const start of ['applied', 'an apply that stopped after one batch', 'an apply whose result was not recorded', 'applied in two runs', 'a revert that stopped after one batch', 'a revert whose result was not recorded', 'a revert of two parts']) {
    // eslint-disable-next-line no-await-in-loop
    const names = fs.readdirSync((await START[start]()).folder);
    for (const send of names.filter((name) => /-send\.json$/.test(name))) {
      const [, number, phase] = /^journal-(\d+)-([a-z]+)-/.exec(send);
      const next = String(Number(number) + 1).padStart(3, '0');
      const [entry, result] = [`journal-${next}-${phase}-result.json`, `result-${next}-${phase}.json`];
      // As it is; with an empty result entry; and with that and no result file.
      for (const [what, act] of [['', () => {}], [', its result entry empty', (dir) => fs.writeFileSync(path.join(dir, entry), '')], [', its result entry empty and no result file', (dir) => { fs.writeFileSync(path.join(dir, entry), ''); fs.rmSync(path.join(dir, result), { force: true }); }]]) {
        // eslint-disable-next-line no-await-in-loop
        await t.test(`${start}: without ${send}${what}`, async () => {
          const s = await START[start]();
          fs.rmSync(path.join(s.folder, send));
          act(s.folder);
          const sent = s.writes.length;
          const before = fs.readdirSync(s.folder).sort();
          for (const verb of ['apply', 'resume', 'revert']) {
            const [method, args] = VERB[verb];
            // eslint-disable-next-line no-await-in-loop
            await assert.rejects(runner[method]({ ...s[args], ...(verb === 'revert' ? { approve: undefined } : {}) }), (error) => error.code === 'DATA_FIX_OUTCOME_UNKNOWN' && error.message.includes(`batches-${number}-${phase}.jsonl`), verb);
          }
          assert.equal(s.writes.length, sent);
          assert.deepEqual(fs.readdirSync(s.folder).sort(), before);
        });
      }
    }
  }
});

test('data fix: a failure that is no time-out keeps the words it had, before a send and after one', SKIP, async () => {
  const withheld = 'The operation failed; its own error text is not shown, because it can quote a record value.';
  for (const record of ['approval.json', 'journal-001-apply-send.json', 'result-002-apply.json', 'journal-002-apply-result.json']) {
    const s = await planned();
    const failing = runnerWith({ ...plain, createPrivate(dir, name, value) {
      if (name !== record) return plain.createPrivate(dir, name, value);
      const m = machine({ lists: { [dir]: E() }, fileList: `${EF()}(A;;FA;;;WD)` });
      return (typeof value === 'string' ? createPrivateFile : createPrivateFileInParts)(dir, name, value, m.deps());
    } });
    assert.deepEqual(findingOf(await failureOf(failing.applyApprovedPlan(s.approve)), 'FALLBACK'), { code: 'PRIVATE_FOLDER', message: withheld }, record);
  }
  const s = await planned();
  const refused = await failureOf(lateRunner(/$^/, /"kind"/).applyApprovedPlan(s.approve));
  assert.equal(findingOf(refused, 'FALLBACK').message, 'The SDK refused the apply before writing anything: DATA_FIX_HOST_CALLBACK_FAILED.');
});

test('the lock-down says which check had no answer: the read after a replacement, and a file\'s — never that the list is wrong, that a file is new, or that nothing was written — and removes nothing', () => {
  const parent = makeTempDir('late-');
  const dir = path.join(parent, 'caf\u00e9');
  fs.mkdirSync(dir);
  let reads = 0;
  const m = machine({ lists: { [dir]: 'D:(A;OICI;FA;;;WD)' }, fail: (name) => (name === 'helper.read' && (reads += 1) > 1 ? null : undefined) });
  const deps = m.deps({ helper: { ...m.helper, failure: () => (reads > 1 ? 'timeout' : null) } });
  assert.throws(() => lockDownFolder(dir, deps), { code: 'PRIVATE_FOLDER', late: true, reason: 'Windows PowerShell did not answer in time when the folder\'s access list was read' });
  assert.equal(m.calls.filter(([name]) => name === 'helper.replace').length, 1, 'the list was replaced');

  const folder = path.join(parent, 'plan');
  fs.mkdirSync(folder);
  // Another program writes into the file while its list is asked for: what it wrote stays.
  const busy = lateMachine(folder);
  const read = busy.helper.read;
  busy.helper.read = (...args) => { fs.appendFileSync(path.join(folder, 'plan.json'), 'theirs'); return read(...args); };
  assert.throws(() => createPrivateFile(folder, 'plan.json', 'data', busy), { late: true, reason: 'Windows PowerShell did not answer in time when a file\'s access list was read' });
  assert.equal(fs.readFileSync(path.join(folder, 'plan.json'), 'utf8'), 'theirs');
});

// --- the record of a create ---------------------------------------------------------------------------------------------------------------------------------

const lateError = (reason) => Object.assign(privateFolders.privateError(reason), { late: true });
const folderLate = () => { throw lateError('Windows PowerShell did not answer in time when the folder\'s access list was read'); };
const fileLate = (real) => ({ ...real(), verifyFile: () => { throw lateError('Windows PowerShell did not answer in time when a file\'s access list was read'); } });
async function withRecordFolder(way, run) {
  recordFolder = way;
  try { return await run(); } finally { recordFolder = null; }
}

test('app create, first run: a record that could not be checked in time leaves nothing behind and the create goes on without one, as before', async () => {
  for (const way of [folderLate, fileLate]) {
    const file = path.join(makeTempDir('late-app-'), 'model-apps', 'app-create', `${'a'.repeat(64)}.json`);
    const made = await withRecordFolder(way, () => createJournal(file, { kind: 'open' }));
    assert.deepEqual(Object.keys(made), ['unrecorded']);
    assert.ok(!fs.existsSync(file));
  }
});

test('app create, a rerun with a record: nothing is wrong with the record, so nobody is sent to clear it — the same command goes on', async () => {
  for (const [way, stop] of [
    [folderLate, 'its folder could not be made private (Windows PowerShell did not answer in time when the folder\'s access list was read)'],
    [fileLate, 'whether it is a private file of this user\'s could not be checked (Windows PowerShell did not answer in time when a file\'s access list was read)'],
  ]) {
    const file = path.join(makeTempDir('late-app-'), 'model-apps', 'app-create', `${'a'.repeat(64)}.json`);
    (await createJournal(file, { kind: 'open' })).journal.close();
    const before = fs.readFileSync(file);
    const answer = await withRecordFolder(way, () => recover(() => { throw new Error('nothing is sent'); }, file, 'https://contoso.crm.dynamics.com', {}));
    assert.deepEqual(answer, { ok: false, code: 'APP_CREATE_UNRESOLVED', record: file, error: `The record of an earlier run of this create could not be used: ${stop}. This run sent nothing and kept the record (${file}). Run the same command again.` });
    assert.deepEqual(fs.readFileSync(file), before);
  }
});

test('page create: a record that could not be checked in time leaves nothing behind and the page is sent without one, as before', async () => {
  const kept = process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR;
  try {
    for (const way of [folderLate, fileLate]) {
      process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('late-page-');
      let sent = 0;
      const pageId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
      const genpage = { create: async ({ beforeSend }) => { await beforeSend(pageId, { sourceSha256: 'a'.repeat(64) }); sent += 1; return { pageId }; } };
      const flags = { env: 'https://contoso.crm.dynamics.com', 'app-id': '0f8fad5b-d9cb-469f-a165-70867728950e', 'code-file': 'page.tsx' };
      assert.deepEqual(await withRecordFolder(way, () => recordedPageCreate(genpage, flags, { name: 'Account Metrics', source: 'export default function Page() { return null; }' })), { pageId });
      assert.equal(sent, 1);
      const dir = path.join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR, 'model-apps', 'page-create');
      assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], []);
    }
  } finally {
    if (kept === undefined) delete process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR; else process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = kept;
  }
});
