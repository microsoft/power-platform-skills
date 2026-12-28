'use strict';
// A product of the facts a batch journal's outcome record carries, and what a resume does with each (data-fix-batch-journal-outcomes.test.js).
//
// An outcome record says the transport outcome, `sent`, the HTTP status, each row's disposition and shape - and, by how many rows its
// batch holds, the kind of send (one row a batch, which the SDK's batch and direct modes both write; or several, which only its batch
// mode writes). CASES is every combination of the SELECTED values below - not every value each fact can take: OUTCOMES x SENT x STATUSES
// x the row tokens, for a batch of one row (each token) and for a batch of two (PAIRS: 53 selected pairs, not every pair of tokens).
// STATUSES holds a 3xx (302) and a status above 599 (600), both of which the SDK's transport passes on, beside values it never gives.
//
// `emitted` sorts each combination into one of three classes, in this file's own words, from what applyDataFix (scripts/vendor/
// cds-maker-sdk.core.cjs, SDK commit c46595334094) hands its afterBatch:
//   'left'      the SDK writes it, and this build resumes it: the rows it left not attempted are sent, then the rows after it, in order;
//   'deferred'  the SDK writes it, but recovery from it is deferred: a resume is refused (DATA_FIX_JOURNAL_UNREADABLE), nothing sent or
//               written. Two answers: a row answered 3xx (written `unknown` with that status, KTe), in a `$batch` answered row by row
//               or sent alone; and an answer above 599 (a `$batch`'s, every row `unknown` with it, or a row's sent alone).
//               data-fix-batch-journal-deferred.test.js runs both from the SDK's own output;
//   null        the SDK cannot write it: refused the same way.
// The classes are written from reading the SDK, not read from the code that decides (engine/data/fix-batch-reader.js OUTCOME_TABLE), so a
// combination either side admits that the other does not fails the test. They are not a proof that no other combination is written:
// only the combinations of the selected values are run.
//
// Run as a process of its own (`node data-fix-batch-outcomes.js <batchSize> <keepResult> <slice> <of>`, forked by the test) it resumes
// every `of`-th case from `slice` and sends back what went otherwise than listed: the resumes spend most of their time in the private
// file checks' child processes (on Windows), so the test runs its cases in several processes at once.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROWS = 3;
const OUTCOMES = ['done', 'refused', 'unknown', 'applied'];
const SENT = ['absent', false, true];
const STATUSES = ['absent', 100, 200, 302, 401, 403, 404, 412, 429, 500, 99, 600, 200.5, '429'];

// A row of the outcome, by token, for the row `id` of a batch answered `status` ('absent': none). '=' rows carry the batch's own status.
const ROW_TOKENS = {
  NA: (id) => ({ id, status: 'notAttempted' }),
  AP: (id) => ({ id, status: 'applied', verification: 'asPlanned', revertible: true, etag: 'W/"900"', stored: { contoso_note: 'fixed' } }),
  AU: (id) => ({ id, status: 'applied', verification: 'unverified', revertible: false, diagnostic: 'echoMissing' }),
  CF: (id) => ({ id, httpStatus: 412, code: '0x80060882', message: 'The version of the existing record does not match.', status: 'conflict' }),
  'F=': (id, status) => ({ id, ...(status === 'absent' ? {} : { httpStatus: status }), code: '0x80040220', message: 'Refused.', status: 'failed' }),
  F404: (id) => ({ id, httpStatus: 404, code: '0x80040217', message: 'Not found.', status: 'failed' }),
  UA: (id) => ({ id, httpStatus: 500, code: '0x80040216', message: 'An unexpected error occurred.', status: 'unknown' }),
  'UA=': (id, status) => ({ id, ...(status === 'absent' ? {} : { httpStatus: status }), code: '0x80040216', message: 'An unexpected error occurred.', status: 'unknown' }),
  UA0: (id) => ({ id, code: '0x80040216', message: 'An unexpected error occurred.', status: 'unknown' }),
  U: (id) => ({ id, status: 'unknown' }),
  'U=': (id, status) => ({ id, status: 'unknown', ...(status === 'absent' ? {} : { httpStatus: status }) }),
  U502: (id) => ({ id, status: 'unknown', httpStatus: 502 }),
  // A row answered 302 inside a `$batch` (no error body), as the SDK writes it: recovery from it is deferred.
  UA3: (id) => ({ id, httpStatus: 302, status: 'unknown' }),
  // Shapes no path of the SDK makes.
  NAx: (id) => ({ id, status: 'notAttempted', httpStatus: 429 }),
  APx: (id) => ({ id, status: 'applied', verification: 'asPlanned', revertible: true, etag: 'W/"900"', stored: { contoso_other: 'fixed' } }),
  Sx: (id) => ({ status: 'unknown', id }),
};
const TOKENS = Object.keys(ROW_TOKENS);
// A batch of one row: every token. A batch of two: each token twice, each beside a row not attempted (both orders), and mixes of
// unknown rows and of answers.
const PAIRS = [
  ...TOKENS.map((t) => [t, t]),
  ...TOKENS.filter((t) => t !== 'NA').flatMap((t) => [[t, 'NA'], ['NA', t]]),
  ['U', 'U='], ['U=', 'U'], ['U', 'U502'], ['AP', 'CF'], ['CF', 'UA'], ['F404', 'AU'], ['UA0', 'U'],
];

// What the SDK's transport passes on as a status (any three digits), and the part of it this build recovers from.
const isAnswer = (s) => Number.isSafeInteger(s) && s >= 100 && s <= 999;
const isStatus = (s) => Number.isSafeInteger(s) && s >= 100 && s <= 599;
const isRedirect = (s) => s >= 300 && s <= 399;
const REFUSED_BEFORE_IT_RAN = [401, 403, 429];
// The class of a combination (above): 'left', 'deferred' or null. `tokens` are the batch's rows.
function emitted(outcome, sent, status, tokens) {
  if (sent === true || !['done', 'refused', 'unknown'].includes(outcome)) return null;
  if (status !== 'absent' && !isAnswer(status)) return null;
  const one = tokens.length === 1;
  const all = (...these) => tokens.every((t) => these.includes(t));
  if (outcome === 'refused') {
    // Not sent - a request it could not build, a stop before it, a caller's own refusal - every row not attempted, with no status.
    if (all('NA') && status === 'absent') return 'left';
    if (sent === false) return null;
    // Sent and refused before it ran: the whole `$batch` (access refused, throttled), or, in direct mode, a row sent alone, as failed
    // with that status.
    if (all('NA') && REFUSED_BEFORE_IT_RAN.includes(status)) return 'left';
    if (one && tokens[0] === 'F=' && REFUSED_BEFORE_IT_RAN.includes(status)) return 'left';
    return null;
  }
  if (sent === false) return null;
  if (outcome === 'done') {
    // A `$batch` answered: every row by its own answer, or not attempted (a throttle of the row inside the batch), with no status.
    // A row answered 3xx among them is written too; recovery from it is deferred.
    if (status === 'absent') {
      if (!all('NA', 'AP', 'AU', 'CF', 'F404', 'UA', 'UA=', 'UA0', 'U', 'U=', 'UA3')) return null;
      return tokens.includes('UA3') ? 'deferred' : 'left';
    }
    // A row sent alone, by the answer to its PATCH.
    if (!one) return null;
    const [t] = tokens;
    if (status >= 200 && status <= 299) return t === 'AP' || t === 'AU' ? 'left' : null;
    if (status === 412) return t === 'CF' ? 'left' : null;
    if (status >= 400 && status <= 499 && !REFUSED_BEFORE_IT_RAN.includes(status)) return t === 'F=' || (t === 'F404' && status === 404) ? 'left' : null;
    return null;
  }
  // unknown: no readable answer - every row unknown with the batch's status (deferred when that status is above 599); or, sent alone, a
  // row's own answer with no readable outcome (no status, one outside 200..499, a 408, or a 429 with no proof that the row was refused; deferred when it is a 3xx or above 599).
  if (all('U=') || (status === 'absent' && all('U', 'U='))) return status === 'absent' || isStatus(status) ? 'left' : 'deferred';
  if (!one) return null;
  const [t] = tokens;
  if ((t === 'UA0' || t === 'UA=') && status === 'absent') return 'left';
  if ((t === 'UA=' || t === 'UA3') && (isRedirect(status) || !isStatus(status))) return t === 'UA=' || status === 302 ? 'deferred' : null;
  if ((t === 'UA=' && (status < 200 || status > 499 || status === 408 || status === 429)) || (t === 'UA' && status === 500)) return 'left';
  return null;
}

const CASES = [];
for (const batchSize of [1, 2]) {
  for (const tokens of batchSize === 1 ? TOKENS.map((t) => [t]) : PAIRS) {
    for (const outcome of OUTCOMES) for (const sent of SENT) for (const status of STATUSES) CASES.push({ batchSize, tokens, outcome, sent, status, action: emitted(outcome, sent, status, tokens) });
  }
}
const label = (c) => `${c.outcome} sent:${c.sent} status:${JSON.stringify(c.status)} rows:${c.tokens.join('+')} (a batch of ${c.batchSize})`;
// The cases one run resumes. With a result written before the stop: every case but those this build resumes ('left') - for those, the
// result kept is one the stopped run wrote for ANOTHER outcome (the apply's own), so a refusal would test that mismatch, not the outcome;
// their results are run from the SDK's own output in data-fix-batch-journal-settle.test.js ("the claims"). A refusal must not depend on
// the result, so every 'deferred' and never-written case runs with it too.
const casesOf = (batchSize, keepResult) => CASES.filter((c) => c.batchSize === batchSize && (!keepResult || c.action !== 'left'));

function outcomeRecord(ids, c) {
  return {
    event: 'outcome', index: 0, outcome: c.outcome,
    ...(c.status === 'absent' ? {} : { httpStatus: c.status }),
    ...(c.sent === 'absent' ? {} : { sent: c.sent }),
    ids,
    rows: c.tokens.map((t, i) => ROW_TOKENS[t](ids[i], c.status)),
  };
}

// Resumes every `of`-th case of (batchSize, keepResult) from `slice`, each as the outcome of the first batch of ONE real apply of ROWS
// rows in batches of `batchSize`, made to look stopped right after that batch's intent (its result file kept when `keepResult`). Each case
// starts from the folder's kept bytes. Answers what went otherwise than listed.
async function resumeCases(batchSize, keepResult, slice = 0, of = 1) {
  const runner = require('../../../../../../plugins/model-apps/scripts/host/data-fix-runner.js');
  const { LOG, setup, filterFix, journalLines, sentBy, nonGets, runnerWith } = require('./data-fix-journal-setup.js');
  const bytesOf = (folder) => Object.fromEntries(fs.readdirSync(folder).sort().map((n) => [n, crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, n))).digest('hex')]));
  const s = setup({ rows: ROWS });
  const planned = await runner.planDataFix({ ...s.base, request: filterFix });
  const folder = planned.folder;
  const order = JSON.parse(fs.readFileSync(path.join(folder, 'plan.json'), 'utf8')).plan.rows.map((r) => r.id.toLowerCase());
  const approve = { planId: planned.planId, approve: planned.planDigest };
  await runner.applyApprovedPlan({ ...s.base, ...approve, options: { batchSize } });
  fs.rmSync(path.join(folder, 'journal-002-apply-result.json'));
  if (!keepResult) fs.rmSync(path.join(folder, 'result-002-apply.json'));
  const [header, intent] = journalLines(folder);
  assert.deepEqual(intent.ids.map((id) => id.toLowerCase()), order.slice(0, batchSize));
  const kept = new Map(fs.readdirSync(folder).map((n) => [n, fs.readFileSync(path.join(folder, n))]));
  const sent = sentBy(s.org);
  // A resume that sent changed the folder, and its runner's port holds the identity of each file its appends made: the next case starts
  // from the kept bytes - every file written back over (so each keeps its mode), any file the resume added removed - on a runner of its
  // own. A refusal left each byte where it was (checked).
  let resumer = runnerWith({});
  let restore = false;
  const failures = [];
  const cases = casesOf(batchSize, keepResult).filter((_, i) => i % of === slice);
  for (const c of cases) {
    if (restore) {
      for (const name of fs.readdirSync(folder)) if (!kept.has(name)) fs.rmSync(path.join(folder, name));
      for (const [name, bytes] of kept) fs.writeFileSync(path.join(folder, name), bytes);
      resumer = runnerWith({});
    }
    fs.writeFileSync(path.join(folder, LOG), `${[header, intent, outcomeRecord(intent.ids, c)].map((r) => JSON.stringify(r)).join('\n')}\n`);
    const before = bytesOf(folder);
    const mark = s.org.requests.length;
    sent.length = 0;
    let err = null;
    // eslint-disable-next-line no-await-in-loop
    try { await resumer.resumeRemaining({ ...s.base, ...approve }); } catch (e) { err = e; }
    // A case that sent or changed the folder - listed or not - would leave the next case resuming a finished folder, so each such case is
    // followed by a restore: one wrong acceptance is reported once, as itself, not as every case after it.
    restore = c.action === 'left' || !err || nonGets(s.org, mark).length > 0 || JSON.stringify(bytesOf(folder)) !== JSON.stringify(before);
    if (c.action === 'left') {
      const expected = [...c.tokens.flatMap((t, i) => (t === 'NA' ? [i] : [])), ...order.slice(batchSize).map((_, i) => batchSize + i)];
      const places = sent.map((id) => order.indexOf(id));
      if (err || JSON.stringify(places) !== JSON.stringify(expected)) failures.push(`${label(c)}: sent ${JSON.stringify(places)}, expected ${JSON.stringify(expected)}${err ? ` (${err.code})` : ''}`);
    } else {
      const writes = nonGets(s.org, mark).length;
      const same = JSON.stringify(bytesOf(folder)) === JSON.stringify(before);
      if (!err || err.code !== 'DATA_FIX_JOURNAL_UNREADABLE' || writes || !same) failures.push(`${label(c)}: ${err ? err.code : 'not refused'}, ${writes} writes, folder ${same ? 'as it was' : 'changed'}`);
    }
  }
  return { resumed: cases.length, failures };
}

if (require.main === module) {
  const [batchSize, keepResult, slice, of] = process.argv.slice(2).map(Number);
  resumeCases(batchSize, keepResult === 1, slice, of).then(
    (answer) => process.send(answer),
    (err) => process.send({ resumed: 0, failures: [`the run could not be made: ${err && err.stack}`] }),
  );
}

module.exports = { CASES, emitted, label, casesOf, resumeCases };
