'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { FAKE_TOKEN, sha256, writeInputs } = require('./route-oracle-recorder.js');
const { recordingsDir } = require('./recordings-dir.js');
const { differences, wireOp } = require('./teardown-both-routes.js');
const { gateAtEntryClient } = require('./teardown-scenario-dispositions.js');

const dir = path.join(recordingsDir('route-oracle'), 'teardown');
const scenarios = {};
const keyOf = ({ op, call, attempt }) => JSON.stringify([op, call, attempt]);
const headersOf = (headers) => headers.map(([name, , value]) => `${name}: ${value}`);
const digest = ({ bytes, sha256 }) => ({ bytes, sha256 });

function fromRecording(name, [head, ...rows]) {
  const { inputs } = head;
  assert.equal(inputs.cwd, '<run>/app');
  assert.equal(inputs.credentials.token, FAKE_TOKEN);
  const sends = rows.filter((row) => row.ev === 'send');
  const answers = new Map(rows.filter((row) => row.ev === 'answer').map((row) => [keyOf(row), row]));
  const completions = new Map(head.completions.map((row) => [keyOf(row), row]));
  assert.equal(completions.size, answers.size, `${name}: each scripted completion has a recorded answer`);

  const disposition = name === 'gate-at-entry-client' ? gateAtEntryClient : null;
  if (disposition) {
    const { index, offer, method, url, body } = disposition.omitted;
    const [omitted] = sends.splice(index, 1);
    assert.deepEqual({ offer: omitted.offer, method: omitted.method, url: omitted.url, body: omitted.body?.text }, { offer, method, url, body });
  }

  const occurrences = new Map();
  for (const send of sends) {
    const op = wireOp(send.op);
    if (!occurrences.has(op)) occurrences.set(op, []);
    occurrences.get(op).push(send);
  }
  const cancel = inputs.cancel && {
    op: inputs.cancel.op,
    call: occurrences.get(wireOp(inputs.cancel.op)).findIndex((send) => keyOf(send) === keyOf(inputs.cancel)) + 1,
  };
  if (cancel) assert.ok(cancel.call > 0, `${name}: the cancellation cuts off a recorded send`);

  return {
    argv: inputs.argv,
    probes: inputs.probes,
    seed: head.replaySeed,
    cancel,
    observeAnswers: true,
    noHistory: true,
    setup: (run) => writeInputs({ run }, inputs.files),
    answer({ op, call }) {
      // The socket counts physical occurrences, while the recording keys its
      // completions by logical call and attempt (for example 1/1, 1/2, 2/1).
      const send = occurrences.get(op)?.[call - 1];
      return send && completions.get(keyOf(send));
    },
    compare(run) {
      const responseRows = run.transcript.filter(({ ev }) => ev === 'socket-answer');
      const responses = new Map(responseRows.map(({ n, ev, ...answer }) => [n, answer]));
      assert.equal(responses.size, responseRows.length, `${name}: duplicate request/answer join`);
      const expected = sends.map((send) => {
        const answer = answers.get(keyOf(send));
        return {
          method: send.method,
          url: new URL(send.url).href,
          headers: headersOf(send.headers),
          body: send.body && digest(send.body),
          answer: answer ? { status: answer.status, headers: headersOf(answer.headers), body: digest(answer.body) } : null,
        };
      });
      const actual = run.transcript.filter(({ ev }) => ev === 'request').sort((a, b) => a.n - b.n).map((req) => {
        const framing = /^(host|connection|content-length|transfer-encoding)$/i;
        const headers = req.rawHeaders.filter(([name]) => !framing.test(name)).map(([k, v]) => `${k}: ${v}`);
        const bytes = typeof req.body === 'string' ? Buffer.from(req.body) : req.body && Buffer.from(req.body.base64, 'base64');
        const answer = responses.get(req.n) ?? null;
        responses.delete(req.n);
        return { method: req.method, url: req.url, headers, body: bytes ? { bytes: bytes.length, sha256: sha256(bytes) } : null, answer };
      });
      assert.deepEqual([...responses], [], `${name}: an answer did not join a request`);
      const end = rows.find(({ ev }) => ev === 'end');
      const text = (kind) => rows.filter(({ ev }) => ev === kind).map((row) => row.text).join('');
      const diffs = [
        ...differences(expected, actual, 'requests'),
        ...differences(text('stdout'), run.stdout, 'stdout'),
        ...differences(text('stderr'), run.stderr, 'stderr'),
        ...differences(end.cancelled ? [{ ev: 'cancel', signal: end.cancelled, handled: false }] : end.status,
          end.cancelled ? run.cancel : run.status, 'end'),
        ...differences([], run.refused, 'refused'),
      ];
      if (end.cancelled) assert.deepEqual([run.status, run.signal], process.platform === 'win32' ? [1, null] : [null, 'SIGINT']);
      if (disposition) {
        const local = run.calls.filter(({ ev, o }) => o === disposition.omitted.offer && (ev === 'settle' || ev === 'no-send'));
        diffs.push(...differences(disposition.engineEndings, local, 'trimmed publish'));
      }
      return diffs;
    },
  };
}

for (const file of fs.readdirSync(dir).filter((file) => file.endsWith('.jsonl'))) {
  const rows = fs.readFileSync(path.join(dir, file), 'utf8').trimEnd().split('\n').map(JSON.parse);
  const name = path.basename(file, '.jsonl');
  // The remaining recording calls its client directly. It has no teardown entry to run.
  if (rows[0].source.level === 'below-entry') {
    assert.equal(name, 'gate-below-entry');
  } else {
    scenarios[name] = fromRecording(name, rows);
  }
}

module.exports = { scenarios };
