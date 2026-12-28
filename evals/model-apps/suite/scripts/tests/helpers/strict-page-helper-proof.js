'use strict';
// The real-clock proof of the record's PowerShell helper (Windows only): the bounds the matrix cannot see, because the ordered preload freezes
// `Date.now()` while the asking thread sleeps in `Atomics.wait`. Run as its own process, with no preload, against the helper module of the
// tree under test:
//
//   node strict-page-helper-proof.js <extracted plugin tree> <receipt.json> [<access list to spell>]
//
// It reads the module's own bounds before anything is changed, then, through the module's documented test seam (`limits`: "so that the tests
// of the bounds can have a start that never comes and an answer that is none"), forces a start that never says `ready` and a request that is
// never answered, each with a short bound, and asks the real program to spell a list and to end. Every helper's program id is looked for until
// it is gone. The seam is restored before the receipt is written; the receipt is judged by strict-page-helper.js judgeClock. Nothing here
// applies a list to any path: the only request a real program answers is `spell`, which reads.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const threads = require('node:worker_threads');

const SHORT_MS = 1500;
// A program that never says `ready`, and one that says it and then answers nothing: what the seam is documented for.
const SILENT = 'Start-Sleep -Seconds 120';
const MUTE = "[Console]::Out.WriteLine('ready');while(($l=[Console]::In.ReadLine()) -ne $null){}";

async function gone(pid, ms) {
  const started = Date.now();
  for (;;) {
    try { process.kill(pid, 0); } catch (err) { return { gone: err.code === 'ESRCH', ms: Date.now() - started }; }
    if (Date.now() - started >= ms) return { gone: false, ms: Date.now() - started };
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function main([tree, receiptFile, given]) {
  const helper = require(path.join(tree, 'scripts', 'host', 'windows-access-helper.js'));
  const pick = (l) => ({ startMs: l.startMs, requestMs: l.requestMs, endMs: l.endMs, lineBytes: l.lineBytes, queued: l.queued });
  const bounds = pick(helper.limits);
  const original = { ...helper.limits };
  const scriptSha = crypto.createHash('sha256').update(helper.limits.script).digest('hex');
  // What the helper's thread hands over, seen where the module takes it (node:worker_threads is looked up at each take): its program id, its
  // `ready`, and the acknowledgement of an end - with the real time each was taken.
  const taken = [];
  const receive = threads.receiveMessageOnPort;
  threads.receiveMessageOnPort = function observed(port) {
    const got = receive.call(this, port);
    if (got) taken.push({ at: Date.now(), message: got.message });
    return got;
  };
  const cases = [];
  const list = given || 'D:PAI(A;OICI;FA;;;WD)';
  async function one(kind, setup, act, boundMs, phaseFrom) {
    Object.assign(helper.limits, original, setup);
    const from = taken.length;
    const t0 = Date.now();
    const answer = act();
    const t1 = Date.now();
    const mine = taken.slice(from);
    const pids = mine.filter((m) => m.message && Number.isInteger(m.message.pid)).map((m) => m.message.pid);
    const ready = mine.find((m) => m.message && m.message.line === 'ready');
    const ack = mine.find((m) => m.message && m.message.ended !== undefined);
    const start = phaseFrom === 'ready' && ready ? ready.at : t0;
    const ends = [];
    for (const pid of pids) ends.push({ pid, ...(await gone(pid, original.endMs)) });
    cases.push({ kind, boundMs, elapsedMs: t1 - start, failure: helper.failure(), phase: helper.phase(), answer, ack: ack ? ack.message.ended : null, pids: ends.length, gone: ends.length > 0 && ends.every((e) => e.gone) });
  }
  try {
    await one('start-timeout', { startMs: SHORT_MS, script: SILENT }, () => helper.spell(list), SHORT_MS, 'call');
    await one('request-timeout', { requestMs: SHORT_MS, script: MUTE }, () => helper.spell(list), SHORT_MS, 'ready');
    // After a time-out the caller asks once more, of a new helper (host/private-folder.js writtenAs): the real program, the real bounds.
    await one('spell', {}, () => { const a = helper.spell(list); helper.end(); return a; }, original.requestMs, 'ready');
    await one('refused', {}, () => { const a = helper.spell('not a list'); helper.end(); return a; }, original.requestMs, 'ready');
  } finally {
    Object.assign(helper.limits, original);
    threads.receiveMessageOnPort = receive;
  }
  const receipt = { node: process.version, bounds, restored: pick(helper.limits), scriptSha, scriptRestored: helper.limits.script === original.script, list, cases };
  fs.writeFileSync(receiptFile, JSON.stringify(receipt, null, 1));
}

if (require.main === module) main(process.argv.slice(2)).then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
module.exports = { SHORT_MS };
