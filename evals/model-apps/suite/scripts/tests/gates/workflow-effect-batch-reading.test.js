'use strict'; // @test area=gates layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start

// The workflow effect gate reads every `$batch` body the command line sends (engine/context/workflow-effect-gate.js,
// parseBatchText), so its reading must stay linear in the body: a run of white space inside one line of a 32 KB body
// once took about two seconds, because the delimiter test trimmed each line with /\s+$/, which restarts at every white
// space character of a run and scans to the run's end.
//
// The work is counted, not timed: a child node runs the reader under V8's regular expression interpreter with its
// bytecode trace on, and the steps between two marker patterns are the reader's regular expression work. Node 20 and 22
// do not print that trace in their release builds; there the bound is pinned by what makes it hold — no regular
// expression but the line split reads the line that holds the run.
//
// The answer must not change: fixtures/workflow-effect-batch-reader.base.js is a FROZEN ORACLE — do not edit. It is the
// reader as it was before (REQUEST_LINE and parseBatchText, byte for byte); its SHA-256 is pinned below, so any edit to
// it fails. The live reader and it must answer alike for every `$batch` body in the committed route recordings and for
// generated bodies with runs of white space wherever a line can hold one.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createWorkflowEffectKit } = require('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js');
const { recordingsDir, recordingsSkip } = require('../helpers/recordings-dir.js');

const BASE_FILE = path.join(SORTED_TESTS_DIR, 'fixtures', 'workflow-effect-batch-reader.base.js');
const BASE_SHA256 = 'a68de1dee92043d56c27c6c2773b2463d885fcf47aaa49ff7defd1b99d25d3e3';
const GATE = require.resolve('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js');
const RUN_LIMIT = 65536;

const kit = createWorkflowEffectKit({
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  newToken: () => 'dispatch-1',
  decodeText: (raw) => (Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)),
  pathnameOf: (url) => { try { return new URL(url, 'https://contoso.crm.dynamics.com').pathname; } catch { return null; } },
});

// One PATCH in a change set; `line` is its JSON body line, `delim` the change set's first delimiter line as sent.
function batchBody({ line = '{"statecode":1}', delim = '--changeset_1', eol = '\r\n' } = {}) {
  return ['--batch_1', 'Content-Type: multipart/mixed; boundary=changeset_1', '', delim, 'Content-Type: application/http',
    'Content-Transfer-Encoding: binary', 'Content-ID: 1', '', 'PATCH https://contoso.crm.dynamics.com/api/data/v9.2/workflows(1) HTTP/1.1',
    'Content-Type: application/json', '', line, '--changeset_1--', '--batch_1--', ''].join(eol);
}

// Runs the live reader over a body whose JSON line holds `n` spaces in a child under the bytecode trace and answers the
// interpreter steps between the markers, or null when this runtime prints no trace. The trace is about 100 bytes a
// step, so it is counted as it streams rather than buffered.
function readerSteps(n) {
  const script = [
    `const { createWorkflowEffectKit } = require(${JSON.stringify(GATE)});`,
    'const kit = createWorkflowEffectKit({ sha256Hex: () => "", newToken: () => "", decodeText: String, pathnameOf: () => null });',
    `const body = ${batchBody.toString()}({ line: '{"a":"x' + ' '.repeat(${n}) + 'y"}' });`,
    '/^START_MARK\\d*$/.exec("START_MARK1"); const read = kit.parseBatch(body, "batch_1"); /^END_MARK\\d*$/.exec("END_MARK1");',
    // The steps count only if the reader read the body: one PATCH, its body line whole.
    'if (!read || read.error || read.parts.length !== 1 || read.parts[0].method !== "PATCH" || !read.parts[0].body.endsWith("y\\"}")) process.exit(3);',
  ].join('\n');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--regexp-interpret-all', '--no-regexp-tier-up', '--trace-regexp-bytecodes', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    let state = 0;
    let steps = 0;
    let carry = '';
    child.stdout.setEncoding('latin1');
    child.stdout.on('data', (chunk) => {
      const lines = (carry + chunk).split('\n');
      carry = lines.pop();
      for (const l of lines) {
        if (state === 0 && l.includes('Pattern /^START_MARK')) state = 1;
        else if (state === 1 && l.includes('Pattern /^END_MARK')) state = 2;
        else if (state === 1 && l.startsWith('pc = ')) steps += 1;
      }
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(state === 2 ? steps : null) : reject(new Error(`the counting child exited ${code}`))));
  });
}

// A work bound holds only for work that was observed: a probe that answered no count (null, 0, not an integer) fails here
// rather than passing a `<=` comparison.
function observed(steps, what) {
  assert.ok(Number.isInteger(steps) && steps > 0, `${what}: the trace counted the reader (got ${steps})`);
  return steps;
}

test('a run of white space inside a $batch line costs the reader no regular expression work that grows with the run', async () => {
  const small = await readerSteps(250);
  if (small === null) {
    // Every regular expression run reaches RegExp.prototype.exec (ECMAScript RegExpExec), so a wrapper sees this reader's
    // own expressions; it is no measure of other work, so the claim holds only with the witnesses below.
    const run = ' '.repeat(RUN_LIMIT);
    const body = batchBody({ line: `{"a":"x${run}y"}` });
    const seen = new Set();
    const exec = RegExp.prototype.exec;
    RegExp.prototype.exec = function (s) { if (!seen.has(this.source) && String(s).includes(run)) seen.add(this.source); return exec.call(this, s); };
    let read;
    try { read = kit.parseBatch(body, 'batch_1'); } finally { RegExp.prototype.exec = exec; }
    assert.ok(read && !read.error && read.parts.length === 1 && read.parts[0].method === 'PATCH' && read.parts[0].body.includes(run), 'the reader read the PATCH and its line whole');
    assert.ok(seen.has('\\r?\\n'), 'the wrapper saw the line split read the body');
    assert.deepEqual([...seen].filter((s) => s !== '\\r?\\n'), [], 'only the line split may read the line that holds the run');
    return;
  }
  observed(small, 'a run of 250');
  // Twice the run must not cost twice the steps (a scan from each character of the run costs four times as many).
  assert.equal(observed(await readerSteps(500), 'a run of 500'), small, 'the steps do not grow with the run');
  assert.ok(observed(await readerSteps(RUN_LIMIT), 'a 64 KB run') <= small + RUN_LIMIT, 'a 64 KB run costs at most one step a character');
});

test('the frozen reader is the one pinned', () => {
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(BASE_FILE, 'utf8').replace(/\r\n/g, '\n'), 'utf8').digest('hex'), BASE_SHA256);
});

test('the live reader answers as the frozen one for every recorded $batch body and for runs of white space anywhere', { skip: recordingsSkip('route-oracle') }, () => {
  const { parseBatchText } = require(BASE_FILE);
  const bodies = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.jsonl')) {
        for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
          if (!line.includes('"ev":"send"') || !line.includes('$batch')) continue;
          const r = JSON.parse(line);
          if (r.method !== 'POST' || !/\/\$batch$/.test(r.url) || !r.body || typeof r.body.text !== 'string') continue;
          const ct = (r.headers.find(([name]) => /^content-type$/i.test(name)) || [])[2] || '';
          const declared = /boundary="?([^";]+)"?/i.exec(ct);
          bodies.push([`${e.name}#${r.op}#${r.call}`, r.body.text, declared ? declared[1].trim() : null]);
        }
      }
    }
  };
  walk(recordingsDir('route-oracle'));
  assert.ok(bodies.length >= 20, `the recordings hold the batches the build, data and teardown routes send (found ${bodies.length})`);
  for (const [name, text] of bodies.slice()) {
    // The recorded bodies with their trailing white space varied, so the delimiter test is crossed both ways.
    bodies.push([`${name} + trailing tabs`, text.replace(/\r\n/g, '\t \t\r\n'), null]);
    bodies.push([`${name} + LF ends`, text.replace(/\r\n/g, '\n'), null]);
  }
  // Runs inside a line stay at 4 KB: the frozen reader is quadratic there. A 64 KB run sits where it is linear, at a line end.
  const runs = ['', ' ', '\t', '  \t ', '\r', ' \r', '\u00a0', '\u2028', '\ufeff', '\u3000 \t', ' '.repeat(4096), '\t \r'.repeat(1365)];
  const limit = ' '.repeat(RUN_LIMIT);
  bodies.push(['64 KB run ending a body line', batchBody({ line: `{"a":1}${limit}` }), 'batch_1'],
    ['64 KB body line of only spaces', batchBody({ line: limit }), 'batch_1'],
    ['64 KB run ending a delimiter', batchBody({ delim: `--changeset_1${limit}` }), 'batch_1'],
    ['64 KB run ending the close delimiter', batchBody().replace('--batch_1--', `--batch_1--${limit}`), 'batch_1']);
  for (const ws of runs) {
    const label = JSON.stringify(ws.length > 8 ? `${ws.length} spaces` : ws);
    bodies.push([`body line inner ${label}`, batchBody({ line: `{"a":"x${ws}y"}` }), 'batch_1']);
    bodies.push([`body line leading and trailing ${label}`, batchBody({ line: `${ws}{"a":1}${ws}` }), 'batch_1']);
    bodies.push([`body line of only ${label}`, batchBody({ line: ws }), 'batch_1']);
    bodies.push([`delimiter trailing ${label}`, batchBody({ delim: `--changeset_1${ws}` }), 'batch_1']);
    bodies.push([`delimiter leading ${label}`, batchBody({ delim: `${ws}--changeset_1` }), 'batch_1']);
    bodies.push([`delimiter inner ${label}`, batchBody({ delim: `--change${ws}set_1` }), 'batch_1']);
    bodies.push([`close delimiter trailing ${label}`, batchBody().replace('--changeset_1--', `--changeset_1--${ws}`), null]);
    bodies.push([`body line ${label} with LF ends`, batchBody({ line: `x${ws}`, eol: '\n' }), null]);
    bodies.push([`body line ${label} with CR CR LF ends`, batchBody({ line: `x${ws}`, eol: '\r\r\n' }), null]);
  }
  bodies.push(['empty', '', null], ['only white space', ' \t\r\n \r\n', null], ['no white space', '--b--', null], ['null', null, null]);
  for (const [name, text, boundary] of bodies) {
    assert.deepEqual(kit.parseBatch(text, boundary), parseBatchText(text, boundary), name);
    if (boundary !== null) assert.deepEqual(kit.parseBatch(text, null), parseBatchText(text, null), `${name} (no header boundary)`);
  }
});
