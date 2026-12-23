'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The raw request's send rule (engine/transport/answer-evidence.js RAW_REQUEST.judgeAttempt): what one attempt of a raw POST the rule
// governs leads to - sent again, handed back, a failure, or an outcome that is unknown - decided on facts the port reads through
// RAW_REQUEST.factsOf, which caches each fact path it requests. The Node port (host/dataverse-auth.js) and the in-memory one (helpers/memory-environment.js) both decide by
// it; every other request runs each port's own older loop, and the observation oracles and port conformance cases run both end to end.
const test = require('node:test');
const assert = require('node:assert/strict');
const { RAW_REQUEST } = require('../../../../../plugins/model-apps/engine/transport/answer-evidence.js');

const NOW = Date.UTC(2026, 0, 1);
const ORIGIN = 'https://contoso.crm.dynamics.com';
const ROOT = '/api/data/v9.2/';
// The path after the Web API root as the port sends it: what the URL parser makes of the target, its query left out.
const wireRest = (target) => {
  if (target === null) return null;
  const path = new URL(ORIGIN + ROOT + target).pathname;
  return path.startsWith(ROOT) ? path.slice(ROOT.length) : null;
};
// A port over a plain answer: `evidence` is the private stamp, `retryAfter` what the socket kept privately (undefined: none kept),
// `now` the host's time (a function may throw), `data` the body as host/raw-post-send.js reads it. `asked` records each fact the
// rule asks for, in order.
function attempt(answer, { attempt: at = 0, attempts = 3, target = 'accounts', evidence = null, refreshOn401 = true, retryAfter, now = NOW } = {}) {
  const asked = [];
  const fact = RAW_REQUEST.factsOf((name) => {
    asked.push(name);
    if (name === 'evidence') return evidence === null ? undefined : evidence;
    if (name.startsWith('evidence.')) return evidence[name.slice('evidence.'.length)];
    if (name === 'retryAfter') return retryAfter;
    if (name === 'data') {
      const text = fact.kept('body');
      if (!text) return null;
      try { return JSON.parse(text); } catch { return text; }
    }
    if (name === 'now') return typeof now === 'function' ? now() : now;
    return answer[name];
  });
  return { decided: RAW_REQUEST.judgeAttempt({ attempt: at, attempts, refreshOn401, rest: wireRest(target), fact }), asked };
}
const decide = (answer, more) => attempt(answer, more).decided;
const odata = (code, message, extra = {}) => JSON.stringify({ error: { code, message, ...extra } });
const TRAILER = 'CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205';
const DEADLOCK = odata('0x80044150', ` Sql error: Generic SQL error. ${TRAILER}`);
const ROW_READ = 'Settle it with GET accounts(<primary-key>) before resending.';
const unknown = (what, guidance = ROW_READ) => ({ act: 'unknown', words: `POST outcome unknown (${what}); this attempt was not retried. ${guidance}`, sent: true });
const RETRY = (waitMs) => ({ act: 'retry', waitMs, refresh: false, sent: true });
const RETURN = { act: 'return', sent: true };
const REFRESH = { act: 'retry', waitMs: 0, refresh: true, sent: true };
const FAIL = { act: 'fail', sent: false };
const RESEND_UNSENT = { act: 'retry', waitMs: 0, refresh: false, sent: false };

test('a POST answered with any status from 500 to 599 that is not a proved deadlock has an unknown outcome, on every attempt', () => {
  for (let status = 500; status <= 599; status++) {
    for (const attempt of [0, 1, 2]) {
      assert.deepEqual(decide({ statusCode: status, headers: {}, body: '' }, { attempt }), unknown(`HTTP ${status}`), `HTTP ${status}, attempt ${attempt}`);
      assert.deepEqual(decide({ statusCode: status, headers: {}, body: odata('0x80040216', 'An unexpected error occurred.') }, { attempt }), unknown(`HTTP ${status}`));
    }
    // The deadlock's own body proves a rollback only on the status the service answers it with.
    if (status !== 500) assert.deepEqual(decide({ statusCode: status, headers: {}, body: DEADLOCK }), unknown(`HTTP ${status}`), `deadlock body on HTTP ${status}`);
  }
});

test('a POST answered 500 is sent again only when the service\'s own error proves it was rolled back as a deadlock victim', () => {
  assert.deepEqual(decide({ statusCode: 500, headers: {}, body: DEADLOCK }), RETRY(2000));
  assert.deepEqual(decide({ statusCode: 500, headers: {}, body: DEADLOCK }, { attempt: 1 }), RETRY(4000));
  assert.deepEqual(decide({ statusCode: 500, headers: {}, body: JSON.stringify({ Error: { code: '0x80044150', message: TRAILER } }) }), RETRY(2000));
  assert.deepEqual(decide({ statusCode: 500, headers: {}, body: odata('0x80044150', `Sql error: Generic SQL error. ${TRAILER}\r\n`) }), RETRY(2000));
  // The last attempt hands the 500 back as the result: the request was rolled back, so nothing is unknown about it.
  assert.deepEqual(decide({ statusCode: 500, headers: {}, body: DEADLOCK }, { attempt: 2 }), RETURN);
  assert.deepEqual(decide({ statusCode: 500, headers: {}, body: DEADLOCK }, { attempts: 1 }), RETURN);
  const notProof = {
    'another code': odata('0x80040216', ` Sql error: Generic SQL error. ${TRAILER}`),
    'no code': JSON.stringify({ error: { message: TRAILER } }),
    'the number quoted in the row text, another number last': odata('0x80044150', 'Sql error: Cannot insert duplicate key. The duplicate key value is (Sql Number: 1205). CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 2627'),
    'the number quoted at the end without the trailer': odata('0x80044150', 'Sql error: Cannot insert duplicate key. The duplicate key value is (Sql Number: 1205)'),
    'only the inner error says it': odata('0x80044150', 'Sql error: Generic SQL error.', { innererror: { message: TRAILER } }),
    'a later SQL number after the trailer': odata('0x80044150', `${TRAILER} then CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 2627`),
    'text that is not JSON': `{"error":{"code":"0x80044150","message":"${TRAILER}"}`,
    'the trailer as plain text': `Sql error: Generic SQL error. ${TRAILER}`,
    'a message that is not text': JSON.stringify({ error: { code: '0x80044150', message: [TRAILER] } }),
    'a field that only ends like the service\'s own': odata('0x80044150', ' Sql error: Generic SQL error. NotCRM ErrorCode: 0 Sql ErrorCode: 0 Sql Number: 1205'),
    'the field joined to the text before it': odata('0x80044150', ` Sql error: Generic SQL error.${TRAILER}`),
  };
  for (const [name, body] of Object.entries(notProof)) assert.deepEqual(decide({ statusCode: 500, headers: {}, body }), unknown('HTTP 500'), name);
});

test('a POST answered 429 is sent again only for a service protection code that asked for a positive wait', () => {
  const at = (ms) => new Date(NOW + ms).toUTCString();
  const protection = ['0x80072322', '0x80072321', '0x80072326'];
  const codes = [...protection, '0x80071151', '0x80040216', undefined];
  const waits = {
    absent: [undefined, false],
    'seconds 7': ['7', true],
    'seconds 0': ['0', false],
    'negative seconds': ['-3', false],
    'seconds with a fraction': ['1.5', false],
    words: ['soon', false],
    empty: ['', false],
    'a date ahead': [at(30000), true],
    'a date passed': [at(-30000), false],
    'the date now': [at(0), false],
    'a list of one': [['7'], true],
  };
  for (const code of codes) {
    for (const [name, [value, positive]] of Object.entries(waits)) {
      for (const headerName of ['retry-after', 'Retry-After']) {
        const headers = value === undefined ? {} : { [headerName]: value };
        const body = code === undefined ? '' : odata(code, 'Rate limit exceeded.');
        const expected = positive && protection.includes(code) ? RETRY(2000) : RETURN;
        assert.deepEqual(decide({ statusCode: 429, headers, body }), expected, `${code} with ${name} (${headerName})`);
      }
    }
  }
  // The wait is the attempt's, whatever the service asked; an exhausted budget hands the 429 back.
  const throttled = { statusCode: 429, headers: { 'retry-after': '120' }, body: odata('0x80072322', 'Number of requests exceeded the limit.') };
  assert.deepEqual(decide(throttled, { attempt: 1 }), RETRY(4000));
  assert.deepEqual(decide(throttled, { attempt: 2 }), RETURN);
  assert.deepEqual(decide(throttled, { attempts: 1 }), RETURN);
});

test('a service protection 429 asks for a wait only in Retry-After\'s own two forms: delay-seconds, or an HTTP-date ahead of now', () => {
  const throttled = (value) => ({ statusCode: 429, headers: value === undefined ? {} : { 'retry-after': value }, body: odata('0x80072322', 'Number of requests exceeded the limit.') });
  // RFC 9110 section 10.2.3: Retry-After = HTTP-date / delay-seconds; HTTP-date (section 5.6.7) is an IMF-fixdate, or one of the two
  // obsolete forms a recipient reads too: rfc850-date (its two-digit year read against now) and asctime-date (UTC).
  const forms = {
    7: true,
    ' 7\t': true,
    '07': true,
    0: false,
    '+7': false,
    '7.0': false,
    '1e3': false,
    '0x10': false,
    '7 s': false,
    '\uff17': false,
    'Thu, 01 Jan 2026 00:00:30 GMT': true,
    'Wed, 30 Sep 2026 10:00:20 GMT': true,
    'Wednesday, 30-Sep-26 10:00:20 GMT': true,
    'Wed Sep 30 10:00:20 2026': true,
    'Thu Sep  3 10:00:20 2026': true,
    'Monday, 30-Sep-75 10:00:20 GMT': true,
    'Saturday, 30-Sep-75 10:00:20 GMT': false,
    'Tuesday, 30-Sep-80 10:00:20 GMT': false,
    'Thu, 30 Sep 2026 10:00:20 GMT': false,
    'Wed, 31 Dec 2025 23:59:59 GMT': false,
    'Thu, 01 Jan 2026 00:00:00 GMT': false,
    '2099-01-01': false,
    '2099-01-01T00:00:00Z': false,
    'December 17, 2099 03:24:00': false,
    'Wed, 30 Sep 2099 10:00:20 UTC': false,
    'Wed, 30 Sep 2099 10:00:20 +0000': false,
    'Wed,30 Sep 2099 10:00:20 GMT': false,
    'wed, 30 sep 2099 10:00:20 gmt': false,
    'Wed, 30 Sept 2099 10:00:20 GMT': false,
    'Wed, 30 Sep 2099 10:00 GMT': false,
    'Wed, 30 Sep 99 10:00:20 GMT': false,
    'Wed, 31 Feb 2099 10:00:20 GMT': false,
    'Wed, 30 Sep 2099 24:00:00 GMT': false,
    'Wed, 30 Sep 2099 23:59:60 GMT': true,
    'Wed, 30 Sep 2099 23:58:60 GMT': false,
    'Wed Sep 3 10:00:20 2099': false,
  };
  for (const [value, positive] of Object.entries(forms)) {
    assert.deepEqual(decide(throttled(value)), positive ? RETRY(2000) : RETURN, JSON.stringify(value));
  }
  // What the port read past the headers its caller sees (a Retry-After beyond the header lines it hands back) is read in their place.
  assert.deepEqual(decide(throttled(undefined), { retryAfter: ['7'] }), RETRY(2000));
  assert.deepEqual(decide(throttled(undefined), { retryAfter: ['Thu, 01 Jan 2026 00:00:30 GMT', '0'] }), RETRY(2000));
  assert.deepEqual(decide(throttled(undefined), { retryAfter: ['soon'] }), RETURN);
  assert.deepEqual(decide(throttled(undefined), { retryAfter: [] }), RETURN);
});

// The clock is read for an rfc850-date only when some century makes that date a real one on its weekday: the Gregorian calendar repeats
// every 400 years, so the four centuries a two-digit year can name decide it, and a date none of them makes possible asks no time.
test('an rfc850-date that no century makes a real date on its weekday asks no time; one that some century does asks it once', () => {
  const reads = (value) => {
    let n = 0;
    const waits = RAW_REQUEST.asksWait(value, () => { n += 1; return NOW; });
    return [waits, n];
  };
  assert.deepEqual(reads('Tuesday, 31-Feb-15 12:00:00 GMT'), [false, 0]);
  assert.deepEqual(reads('Friday, 30-Sep-26 10:00:20 GMT'), [false, 0]);
  assert.deepEqual(reads('Wednesday, 30-Sep-26 10:00:20 GMT'), [true, 1]);
  assert.deepEqual(reads('Monday, 30-Sep-26 10:00:20 GMT'), [false, 1]);
});

test('dispatch evidence decides a POST\'s failure before its words: a status, or a body begun, is an unknown outcome however the failure is worded', () => {
  const notSent = { kind: 'not-sent', cause: 'refused', diagnosed: true };
  // An empty `error` is a failure, never a complete answer with a status.
  assert.deepEqual(decide({ error: '', incompleteResponse: true, statusCode: 401 }), unknown('incomplete response'), 'a cut 401');
  assert.deepEqual(decide({ error: '', incompleteResponse: true, statusCode: 201 }), unknown('incomplete response'), 'a cut 201');
  assert.deepEqual(decide({ error: '', statusCode: 401 }), unknown('incomplete response'), 'an empty failure with a 401');
  assert.deepEqual(decide({ error: '' }, { evidence: { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 401, diagnosed: true } }), unknown('incomplete response'));
  assert.deepEqual(decide({ error: '' }, { evidence: { kind: 'no-answer', cause: 'reset', phase: 'before-headers', diagnosed: true } }), unknown('transport failure'));
  assert.deepEqual(decide({ error: '' }), unknown('transport failure'), 'no words and no evidence');
  assert.deepEqual(decide({ error: null }), unknown('transport failure'), 'a present null error');
  // A status the failure carries beats a stamp that says nothing left, with or without incompleteResponse.
  assert.deepEqual(decide({ error: 'connect ECONNREFUSED 127.0.0.1:443', statusCode: 401 }, { evidence: notSent }), unknown('incomplete response'));
  assert.deepEqual(decide({ error: 'connect ECONNREFUSED 127.0.0.1:443' }, { evidence: { ...notSent, phase: 'during-body' } }), unknown('incomplete response'));
  assert.deepEqual(decide({ error: 'connect ECONNREFUSED 127.0.0.1:443' }, { evidence: notSent }), RESEND_UNSENT);
});

test('a governed attempt asks each fact once, in the fixed order, and only while it can still change the outcome', () => {
  const SHAPE = ['evidence', 'error', 'incompleteResponse', 'statusCode'];
  const throttled = (value) => ({ statusCode: 429, headers: { 'retry-after': value }, body: odata('0x80072322', 'Number of requests exceeded the limit.') });
  const clockThrows = () => { throw new Error('the clock was read'); };
  const cases = [
    ['a 201', { statusCode: 201, body: '{}' }, {}, RETURN, SHAPE],
    ['a 503', { statusCode: 503, body: '{}' }, {}, unknown('HTTP 503'), SHAPE],
    ['a 401', { statusCode: 401 }, {}, REFRESH, SHAPE],
    ['a cut answer stops before its status', { error: 'aborted', incompleteResponse: true, statusCode: 200 }, {}, unknown('incomplete response'), ['evidence', 'error', 'incompleteResponse']],
    ['a stamped status stops at once', { error: 'reset' }, { evidence: { kind: 'no-answer', status: 200 } }, unknown('incomplete response'), ['evidence', 'evidence.status']],
    ['a stamped body begun stops at once', { error: 'reset' }, { evidence: { kind: 'no-answer', phase: 'during-body' } }, unknown('incomplete response'), ['evidence', 'evidence.status', 'evidence.phase']],
    ['a stamped never-sent', { error: 'refused' }, { evidence: { kind: 'not-sent', cause: 'refused' } }, RESEND_UNSENT,
      ['evidence', 'evidence.status', 'evidence.phase', 'evidence.kind', 'evidence.cause', 'error', 'incompleteResponse', 'statusCode']],
    ['a stamped no-answer reads no cause', { error: 'reset' }, { evidence: { kind: 'no-answer', cause: 'reset' } }, unknown('transport failure'),
      ['evidence', 'evidence.status', 'evidence.phase', 'evidence.kind', 'error', 'incompleteResponse', 'statusCode']],
    ['a 500 on the last attempt is still classified', { statusCode: 500, body: DEADLOCK }, { attempt: 2 }, RETURN, [...SHAPE, 'data', 'body']],
    ['a 429 on the last attempt reads no body', throttled('7'), { attempt: 2 }, RETURN, SHAPE],
    ['a lock\'s 429 reads no Retry-After', { statusCode: 429, body: odata('0x80071151', 'locked'), headers: { 'retry-after': '7' } }, {}, RETURN, [...SHAPE, 'data', 'body']],
    ['delay-seconds ask no time', throttled('7'), { now: clockThrows }, RETRY(2000), [...SHAPE, 'data', 'body', 'retryAfter', 'headers']],
    ['a kept Retry-After is read in place of the public one', throttled('soon'), { retryAfter: ['7'] }, RETRY(2000), [...SHAPE, 'data', 'body', 'retryAfter']],
    ['a kept empty Retry-After is authoritative', throttled('7'), { retryAfter: [] }, RETURN, [...SHAPE, 'data', 'body', 'retryAfter']],
    ['a date asks the time once', throttled('Thu, 01 Jan 2026 00:00:30 GMT'), {}, RETRY(2000), [...SHAPE, 'data', 'body', 'retryAfter', 'headers', 'now']],
    ['a date on a clock that fails waits for nothing', throttled('Thu, 01 Jan 2026 00:00:30 GMT'), { now: clockThrows }, RETURN, [...SHAPE, 'data', 'body', 'retryAfter', 'headers', 'now']],
    ['a wrong weekday asks no time', throttled('Fri, 01 Jan 2026 00:00:30 GMT'), { now: clockThrows }, RETURN, [...SHAPE, 'data', 'body', 'retryAfter', 'headers']],
  ];
  for (const [name, answer, more, expected, expectedAsked] of cases) {
    const { decided, asked } = attempt(answer, more);
    assert.deepEqual(decided, expected, name);
    assert.deepEqual(asked, expectedAsked, `${name}: the facts asked`);
  }
});

test('a fact is read once: its value, undefined, or the error its read threw, is what every later ask answers', () => {
  const reads = [];
  const values = { a: undefined, b: 0 };
  const fact = RAW_REQUEST.factsOf((name) => {
    reads.push(name);
    if (name === 'c') throw new Error('unreadable');
    return values[name];
  });
  for (let i = 0; i < 3; i++) {
    assert.equal(fact('a'), undefined);
    assert.equal(fact('b'), 0);
    assert.equal(fact('c'), RAW_REQUEST.UNREADABLE);
    assert.throws(() => fact.kept('c'), /unreadable/);
  }
  assert.deepEqual(reads, ['a', 'b', 'c']);
  // A fact that could not be read never authorises a resend: unreadable evidence or status is an unknown outcome, an unreadable
  // body is no deadlock and no service protection refusal.
  const unreadable = (name, answer) => RAW_REQUEST.judgeAttempt({ attempt: 0, attempts: 3, rest: 'accounts', fact: RAW_REQUEST.factsOf((n) => {
    if (n === name) throw new Error('unreadable');
    return answer[n];
  }) });
  assert.deepEqual(unreadable('evidence', { statusCode: 401 }), unknown('transport failure'));
  assert.deepEqual(unreadable('statusCode', {}), unknown('transport failure'));
  assert.deepEqual(unreadable('incompleteResponse', { statusCode: 401 }), unknown('incomplete response'));
  assert.deepEqual(unreadable('data', { statusCode: 500 }), unknown('HTTP 500'));
  assert.deepEqual(unreadable('data', { statusCode: 429 }), RETURN);
});

test('a POST whose answer was cut off, or that may have left without one, has an unknown outcome; one proved never sent is sent again', () => {
  const cut = (statusCode) => ({ error: 'Connection closed before the response completed', incompleteResponse: true, statusCode });
  assert.deepEqual(decide(cut(201)), unknown('incomplete response'));
  assert.deepEqual(decide(cut(401)), unknown('incomplete response'));
  assert.deepEqual(decide({ error: 'read ECONNRESET', code: 'ECONNRESET' }, { evidence: { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 200, diagnosed: true } }), unknown('incomplete response'));
  // Evidence of a status beats a stamp that says nothing left.
  assert.deepEqual(decide({ error: 'getaddrinfo EAI_AGAIN', incompleteResponse: true, statusCode: 200 }, { evidence: { kind: 'not-sent', cause: 'dns-temporary', diagnosed: true } }), unknown('incomplete response'));
  for (const [answer, evidence] of [
    [{ error: 'socket hang up' }, null],
    [{ error: 'read ECONNRESET', code: 'ECONNRESET' }, null],
    [{ error: 'getaddrinfo ENOTFOUND contoso.crm.dynamics.com', code: 'ENOTFOUND' }, null],
    [{ error: 'connect ECONNREFUSED 127.0.0.1:443', code: 'ECONNREFUSED' }, null],
    [{ error: 'Request timed out' }, null],
    [{ error: 'read ECONNRESET', code: 'ECONNRESET' }, { kind: 'no-answer', cause: 'reset', phase: 'before-headers', diagnosed: true }],
    [{ error: 'Request timed out' }, { kind: 'no-answer', cause: 'timeout', phase: 'before-headers', diagnosed: false }],
    [{ error: 'getaddrinfo EAI_AGAIN contoso.crm.dynamics.com' }, { kind: 'no-answer', cause: 'dns-temporary', diagnosed: true }],
  ]) {
    for (const attempt of [0, 2]) assert.deepEqual(decide(answer, { attempt, evidence }), unknown('transport failure'), `${answer.error} (${JSON.stringify(evidence)})`);
  }
  const notSent = (cause) => ({ kind: 'not-sent', cause, diagnosed: true });
  assert.deepEqual(decide({ error: 'getaddrinfo ENOTFOUND x' }, { evidence: notSent('dns') }), RESEND_UNSENT);
  assert.deepEqual(decide({ error: 'connect ECONNREFUSED 127.0.0.1:443' }, { evidence: notSent('refused'), attempt: 1 }), RESEND_UNSENT);
  assert.deepEqual(decide({ error: 'getaddrinfo ENOTFOUND x' }, { evidence: notSent('dns'), attempt: 2 }), FAIL);
  assert.deepEqual(decide({ error: 'getaddrinfo ENOTFOUND x' }, { evidence: notSent('dns'), attempts: 1 }), FAIL);
  // The invocation itself ended before the hand-over: every later send would end the same way.
  assert.deepEqual(decide({ error: 'The operation was aborted' }, { evidence: notSent('cancelled') }), FAIL);
  assert.deepEqual(decide({ error: 'Request timed out' }, { evidence: { kind: 'not-sent', cause: 'timeout', diagnosed: false } }), FAIL);
});

test('a POST answered 401 refreshes the token and is sent again while the budget lasts; every other complete answer is handed back', () => {
  assert.deepEqual(decide({ statusCode: 401, headers: {}, body: '' }), REFRESH);
  assert.deepEqual(decide({ statusCode: 401, headers: {}, body: '' }, { attempt: 1 }), REFRESH);
  assert.deepEqual(decide({ statusCode: 401, headers: {}, body: '' }, { attempt: 2 }), RETURN);
  assert.deepEqual(decide({ statusCode: 401, headers: {}, body: '' }, { refreshOn401: false }), RETURN);
  for (const status of [200, 201, 204, 302, 400, 403, 404, 408, 412, 425, 499]) {
    assert.deepEqual(decide({ statusCode: status, headers: {}, body: '' }), RETURN, `HTTP ${status}`);
  }
});

test('the guidance names the one read that settles a POST, from templates only, or says that none can be named', () => {
  const NONE = 'No single settling read can be determined; verify the action\'s effect before resending.';
  const cases = {
    EntityDefinitions: 'Settle it with GET EntityDefinitions(LogicalName=\'<table>\') before resending.',
    'EntityDefinitions/': 'Settle it with GET EntityDefinitions(LogicalName=\'<table>\') before resending.',
    'entitydefinitions?$select=LogicalName': 'Settle it with GET EntityDefinitions(LogicalName=\'<table>\') before resending.',
    'EntityDefinitions(LogicalName=\'contoso_secret\')/Attributes': 'Settle it with GET EntityDefinitions(LogicalName=\'<table>\')/Attributes(LogicalName=\'<column>\') before resending.',
    'EntityDefinitions(70816501-edb9-4740-a16c-6a5efbc05d84)/Attributes/': 'Settle it with GET EntityDefinitions(LogicalName=\'<table>\')/Attributes(LogicalName=\'<column>\') before resending.',
    RelationshipDefinitions: 'Settle it with GET RelationshipDefinitions(SchemaName=\'<schema>\') before resending.',
    accounts: ROW_READ,
    'accounts/': ROW_READ,
    'accounts?$select=name&token=planted-secret': ROW_READ,
    savedqueries: 'Settle it with GET savedqueries(<primary-key>) before resending.',
    contacts: 'Settle it with GET contacts(<primary-key>) before resending.',
    'x/../accounts': ROW_READ,
    'x%2F..%2Faccounts': NONE,
    contoso_projects: NONE,
    doit: NONE,
    widgets: NONE,
    Accounts: NONE,
    WhoAmI: NONE,
    PublishXml: NONE,
    'Microsoft.Dynamics.CRM.PublishAllXml': NONE,
    'accounts(1)/Microsoft.Dynamics.CRM.Merge': NONE,
    'accounts(1)/contact_customer_accounts': NONE,
    'accounts/x': NONE,
    '/accounts': NONE,
    'EntityDefinitions(LogicalName=\'account\')': NONE,
    $batch: 'No single settling read can be determined; verify each batch operation before resending.',
    '$batch?x=1': 'No single settling read can be determined; verify each batch operation before resending.',
  };
  for (const [target, guidance] of Object.entries(cases)) {
    const decided = decide({ statusCode: 502, headers: {}, body: '' }, { target });
    assert.deepEqual(decided, unknown('HTTP 502', guidance), target);
    assert.ok(!/secret|name&|\$select/.test(decided.words), `${target}: no query or name is repeated`);
  }
  assert.deepEqual(decide({ statusCode: 502, headers: {}, body: '' }, { target: null }), unknown('HTTP 502', NONE));
});

test('only the root AddSolutionComponent action, as the path sent spells it, is exempt; whatever else is on the wire is governed', () => {
  for (const rest of ['AddSolutionComponent', 'addsolutioncomponent', 'ADDSOLUTIONCOMPONENT/']) assert.equal(RAW_REQUEST.isExempt(rest), true, rest);
  for (const rest of ['accounts', 'WhoAmI', '$batch', 'NotAddSolutionComponent', 'accounts(1)/AddSolutionComponent', 'AddSolutionComponent/x',
    'AddSolutionComponents', 'Microsoft.Dynamics.CRM.AddSolutionComponent', '/AddSolutionComponent', 'AddSolutionComponent//', 'x%2F..%2FAddSolutionComponent',
    'x%5c..%5cAddSolutionComponent', '%41ddSolutionComponent', 'AddSolutionComponent%2F', 'AddSolutionComponent%20', 'Add\u017FolutionComponent', 'AddSolution\u212Aomponent', '', null, undefined]) {
    assert.equal(RAW_REQUEST.isExempt(rest), false, JSON.stringify(rest));
  }
  // The URL parser's own work (dot segments, a backslash, a query, a fragment, tabs) happens before the path is read: what it sends
  // as the root action is the root action. An encoded separator or letter is sent as it is, so it is governed.
  const sent = {
    'x/../AddSolutionComponent': true,
    'x/%2e%2E/AddSolutionComponent': true,
    './AddSolutionComponent': true,
    'AddSolutionComponent/x/..': true,
    'x\\..\\AddSolutionComponent': true,
    'AddSolutionComponent?$select=id': true,
    'AddSolutionComponent#x': true,
    'AddSolution\tComponent': true,
    '/AddSolutionComponent': false,
    'x%2F..%2FAddSolutionComponent': false,
    '%41ddSolutionComponent': false,
    'AddSolutionComponent%2Fx': false,
    'accounts(1)/x/../AddSolutionComponent': false,
    '../v9.0/AddSolutionComponent': false,
  };
  for (const [target, isExempt] of Object.entries(sent)) assert.equal(RAW_REQUEST.isExempt(wireRest(target)), isExempt, JSON.stringify(target));
  // Guidance reads the same path sent: a collection is never inferred from a spelling the URL parser did not resolve.
  assert.deepEqual(decide({ statusCode: 502, headers: {}, body: '' }, { target: 'x/../accounts' }), unknown('HTTP 502'));
  assert.deepEqual(decide({ statusCode: 502, headers: {}, body: '' }, { target: 'x%2F..%2Faccounts' }), unknown('HTTP 502', 'No single settling read can be determined; verify the action\'s effect before resending.'));
});
