'use strict';
// The create decisions the first two goldens did not hold (create-decisions-golden.test.js, push-outcome-golden.test.js), answered
// by the modules under one plugin root: a create's id from a name given as bytes, the identity mode an app spec selects, the
// pass-through's rethrow and its port probes, the build's reading of a transport error the port STAMPED (never dispatched, or its
// answer begun), and a push read with `ownCreate: false` or reported as unpublished. Each one decides whether a create is sent, sent
// again, or under which id, so its answers are recorded from the code before the fold (`node scripts/tests/helpers/create-gap-answers.js
// <plugin root of a checkout at the fold's base>`, each module at its path there) and the test compares today's modules to that record.
//
//   node scripts/tests/helpers/create-gap-answers.js <pluginRoot>   → the answers as JSON on stdout
const fs = require('node:fs');
const path = require('node:path');
const D = require('../../../engine/tests/helpers/create-decisions-vectors.js');
const P = require('../../../engine/tests/helpers/push-outcome-vectors.js');
const { readMoves } = require('./module-history.js');

// Each module by its home today, or else by the path it had before it moved into engine/ (helpers/module-history.js): a root at
// the fold's base holds the old file. The pass-through and push-outcome keep their library path (each split, its binding stayed).
const HOMES = {
  identity: 'engine/contract/creates-identity.js',
  passthrough: 'scripts/host/creates-passthrough.js',
  unanswered: 'engine/transport/unanswered-create.js',
  evidence: 'engine/transport/answer-evidence.js',
  pushOutcome: 'scripts/host/push-outcome.js',
};
const homesOf = (home) => [home, ...[...readMoves()].filter(([, to]) => to === home).map(([before]) => before)];
function modulesUnder(root) {
  return Object.fromEntries(Object.entries(HOMES).map(([name, today]) => {
    const homes = homesOf(today);
    const home = homes.find((h) => fs.existsSync(path.join(root, h)));
    if (!home) throw new Error(`${name}: none of ${homes.join(', ')} under ${root}`);
    return [name, require(path.join(root, home))];
  }));
}

const NS = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';
const caught = (fn) => {
  try {
    return ['v', fn()];
  } catch (e) {
    return ['t', e && typeof e === 'object' ? [e.name, e.code === undefined ? null : e.code, e.message] : String(e)];
  }
};
const haltOf = (h) => (h === null || h === undefined ? null
  : [h.name, h.code === undefined ? null : h.code, typeof h.retry === 'symbol' ? String(h.retry) : h.retry === undefined ? null : h.retry, h.phase === undefined ? null : h.phase, h.recoverable === undefined ? null : h.recoverable, h.message]);

// Names as Node Buffers, which the old code hashed as bytes — including views into a larger pool (a non-zero byteOffset), as
// Buffer.from of a short string usually is, so only the view's own bytes may be hashed.
function bufferNames() {
  const pooled = Buffer.from('xx{"kind":"view","key":"k"}yy', 'utf8').subarray(2, 27);
  return [Buffer.alloc(0), Buffer.from('abc', 'utf8'), Buffer.from([0, 255, 128, 1]), Buffer.from('Ünïcødé 😀', 'utf8'), pooled, Buffer.from(JSON.stringify({ a: 1 }), 'utf8')];
}
const MODE_SPECS = [undefined, null, 'x', {}, { createIdentity: 'stable-v1' }, { createIdentity: 'v1' }, { createIdentity: null }, { createIdentity: undefined }, { createIdentity: 1 }, Object.create({ createIdentity: 'stable-v1' })];

// The port shapes the build may be handed: none, one that protects nothing, one that protects only views (with and without ids).
function ports() {
  return [null, undefined, {}, { protects: 'yes' }, { protects: () => true }, { protects: () => 1 }, { protects: (k) => k === 'view' },
    { protects: (k) => k === 'view', identityFor: (k, key) => ({ id: `${k}:${key}` }) }, { protects: () => false, identityFor: () => ({ id: 'never' }) }];
}

// A transport answer as the port leaves it on a failed create, stamped with what its outcome proves, and the Error the build reads.
const EVIDENCE = [null,
  { kind: 'not-sent', cause: 'dns-permanent', diagnosed: false }, { kind: 'not-sent', cause: 'cancelled', diagnosed: false }, { kind: 'not-sent', cause: 'timeout', diagnosed: false },
  { kind: 'not-sent', cause: 'connect-refused', diagnosed: true }, { kind: 'no-answer', cause: 'reset', phase: 'before-headers', diagnosed: false },
  { kind: 'no-answer', cause: 'dns-temporary', phase: 'during-body', status: 200, diagnosed: true }, { kind: 'no-answer', cause: 'timeout', diagnosed: false }];
const ANSWERS = [{}, { code: 'ECONNRESET', error: 'socket hang up' }, { error: 'socket hang up' }, { error: 'cut', incompleteResponse: true, statusCode: 200 }, { code: 'ENOTFOUND', statusCode: 0 }];
const STAMPED_CONNECTIONS = D.connectionInputs().filter((c) => [0, 200, 503].includes(c.statusCode) && [null, 'ECONNRESET', 'ENOTFOUND'].includes(c.cause)
  && ['Request failed: socket hang up', 'Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com'].includes(c.message));

function gapAnswers(M) {
  const identity = {
    bufferNames: bufferNames().map((name) => caught(() => M.identity.uuidV5(NS, name))),
    modes: MODE_SPECS.map((spec) => caught(() => M.identity.readCreateIdentityMode(spec))),
  };
  const probes = ports().map((port) => ['view', 'form'].map((kind) => [caught(() => M.passthrough.portProtects(port, kind)), caught(() => M.passthrough.portIdentityFor(port, kind, 'k1'))]));
  const stamped = [];
  for (const input of STAMPED_CONNECTIONS) {
    for (const evidence of EVIDENCE) {
      for (const answer of ANSWERS) {
        for (const mark of ['markRowCreateFailure', 'markBulkCreateFailure']) {
          for (const on of ['error', 'cause']) {
            const error = D.connectionErrorOf(input);
            const target = on === 'error' ? error : error.cause;
            if (!target) continue;
            const stampedAnswer = { ...answer };
            if (evidence) M.evidence.stampAnswerEvidence(stampedAnswer, evidence);
            M.evidence[mark](target, stampedAnswer);
            stamped.push([caught(() => M.unanswered.unansweredCreateOf(error)), caught(() => M.unanswered.createProvedUnsent(error))]);
          }
        }
      }
    }
  }
  const pushes = P.pushResults().map((result) => {
    const warned = [];
    const unowned = caught(() => { const r = M.pushOutcome.requireSuccessfulPush(result, 'view All Projects', (w) => warned.push(w), { ownCreate: false }); return r === result ? 'the result' : r; });
    const unnamed = caught(() => { M.pushOutcome.requireSuccessfulPush(result, undefined, () => {}, { ownCreate: false }); return 'returned'; });
    const partial = [];
    M.pushOutcome.reportPartialPush(result, 'app Contoso', (w) => partial.push(w), false);
    return [unowned, warned, unnamed, partial];
  });
  return { identity, probes, stamped, pushes, rethrow: null };
}

// A create whose execute throws: the very error reaches the caller, once, with the ids drawn before execute ran.
async function rethrowAnswers(M) {
  const out = [];
  for (const thrown of [new Error('boom'), Object.assign(new TypeError('t'), { code: 'X' }), 'a string', null, undefined]) {
    let n = 0;
    const creates = M.passthrough.createPassthroughCreates({ newId: () => `id-${(n += 1)}` });
    let seen;
    const sentinel = {};
    let got = sentinel;
    try {
      await creates.run({ kind: 'view', key: 'k', childKeys: ['a'] }, async (ids) => { seen = ids; throw thrown; });
    } catch (e) {
      got = e;
    }
    out.push([got === thrown, got === sentinel, n, JSON.parse(JSON.stringify(seen === undefined ? null : seen))]);
  }
  return out;
}

async function answersUnder(root) {
  const M = modulesUnder(root);
  const answers = gapAnswers(M);
  answers.rethrow = await rethrowAnswers(M);
  return JSON.parse(JSON.stringify(answers));
}

module.exports = { answersUnder, HOMES };

if (require.main === module) {
  answersUnder(path.resolve(process.argv[2])).then((a) => process.stdout.write(`${JSON.stringify(a)}\n`), (e) => { console.error(e); process.exit(1); });
}
