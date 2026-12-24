'use strict';
// What host/dataverse-auth.js dataverseRequest reads of each answer it is handed, in order (engine/tests/helpers/observation-recorder.js):
// every field of the answer and of the headers it carries, and Node's clock (`Date.now`, a property read here). Its backoff is Node's
// own setTimeout: a 2 s or 4 s wait is recorded and made to elapse at once.
//
// `authPath` is the host module under test - this checkout's, or another's (an older commit's, checked out apart) - and the private
// marks are stamped with that checkout's own answer-evidence.js, as its socket would.
//   spec: { method, path, body?, opts?, nowMs?, answers: [{ plan, evidence?, retryAfter? }] }   (seam: the answers are scripted)
// `socket` (optional) makes each answer a real socket's instead: the plan is then read off what the socket answered, field for field,
// and its private marks are carried onto the watched answer.
const path = require('node:path');
const { observationRecorder } = require('../../../engine/tests/helpers/observation-recorder.js');

const ORG = 'https://contoso.crm.dynamics.com';
const ANSWER_FIELDS = ['error', 'code', 'incompleteResponse', 'statusCode', 'body', 'headers'];

function planOf(answer, label) {
  const plan = {};
  for (const key of ANSWER_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(answer, key)) plan[key] = ['$undefined'];
    else if (key === 'headers') plan[key] = [{ $watch: `${label}.headers`, plan: Object.fromEntries(Object.entries(answer.headers).map(([name, value]) => [name, [value]])) }];
    else plan[key] = [Buffer.isBuffer(answer[key]) ? answer[key].toString('utf8') : answer[key]];
  }
  return plan;
}

async function observeRequest(authPath, spec, socket) {
  const auth = require(authPath);
  const evidence = require(path.join(path.dirname(authPath), '..', '..', 'engine', 'transport', 'answer-evidence.js'));
  const rec = observationRecorder(true);
  const waits = [];
  const tokenReads = [];
  let sent = 0;
  let inSocket = false;
  const watched = async (options) => {
    const label = `answer${sent}`;
    const scripted = spec.answers ? spec.answers[Math.min(sent, spec.answers.length - 1)] : null;
    sent += 1;
    let made;
    if (socket) {
      inSocket = true;
      let real;
      try { real = await socket(options); } finally { inSocket = false; }
      made = rec.watch(label, planOf(real, label));
      const proved = evidence.answerEvidence(real);
      if (proved) evidence.stampAnswerEvidence(made, proved);
      const kept = evidence.answerRetryAfter ? evidence.answerRetryAfter(real) : null;
      if (kept) evidence.stampRetryAfter(made, kept);
      return made;
    }
    made = rec.watch(label, scripted.plan);
    if (scripted.evidence) evidence.stampAnswerEvidence(made, scripted.evidence);
    if (scripted.retryAfter) evidence.stampRetryAfter(made, scripted.retryAfter);
    return made;
  };
  const ownNow = Object.getOwnPropertyDescriptor(Date, 'now');
  const realNow = Date.now;
  const realSetTimeout = global.setTimeout;
  Object.defineProperty(Date, 'now', {
    configurable: true,
    get() {
      if (inSocket) return realNow;
      rec.trace.push('Date.now');
      return spec.nowMs === undefined ? realNow : () => spec.nowMs;
    },
  });
  global.setTimeout = (fn, ms, ...rest) => {
    if (inSocket || (ms !== 2000 && ms !== 4000)) return realSetTimeout(fn, ms, ...rest);
    waits.push(ms);
    return realSetTimeout(fn, 0, ...rest);
  };
  let ended;
  try {
    ended = await auth.dataverseRequest(ORG, spec.method, spec.path, spec.body === undefined ? null : spec.body, {
      getToken: (_origin, { fresh }) => { tokenReads.push(fresh); return 'tok'; },
      request: watched,
      ...(spec.opts || {}),
    }).then(
      (answer) => ({ status: answer.status, data: answer.data, headers: answer.headers === undefined ? 'none' : 'given' }),
      (error) => ({ error: String(error.message) }),
    );
  } finally {
    Object.defineProperty(Date, 'now', ownNow);
    global.setTimeout = realSetTimeout;
  }
  return { trace: rec.trace.slice(), ended, sent, waits, tokenReads };
}

module.exports = { observeRequest, ORG };
