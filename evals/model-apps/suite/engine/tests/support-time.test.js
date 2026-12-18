'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/time.js against Date. isoUtcFromMs must be new Date(ms).toISOString() for every millisecond count a Date can hold,
// including negative years and the far edges. parseHttpDate is meant to replace the Date.parse the command line hands engine/transport/http-client.js for its
// Retry-After reading (no caller is switched yet): for every RFC 9110 HTTP-date that names a real instant, and every named tolerance, its
// time is Date.parse's, and the corpus lists, class by class, where it answers 'unreadable' and what Node does there
// (fixtures/support/corpus.json, httpDates):
//   tolerated         not an HTTP-date, but Date.parse reads it and a real server could send it: read as the same instant, tolerance named.
//   nodeAlsoRefuses   Date.parse is NaN too.
//   nodeReinterprets  Date.parse answers an instant that is not the one written (31 Feb rolls into March, 24:00:00 into the next day,
//                     23:59:60 back to 23:59:00, a four-digit year 0000–0099 into 19xx/20xx, no zone into the host's local time).
//   notHttpDate       Date.parse reads it, but it is neither an HTTP-date nor a tolerance (another zone, a missing or extra field or space).
// An asctime-date has no zone and RFC 9110 says it is UTC; Date.parse reads it as local time, so its expected instant is Date.parse of
// the same text with ' GMT' added (the helper is right on every host, Node only on a UTC one). A two-digit year is read against `now`;
// V8's fixed 1950–2049 reading is RFC 9110's sliding window only while `now` is in 1999, so the Node comparisons pass such a `now`.

const test = require('node:test');
const assert = require('node:assert/strict');
const { CORPUS, seeded, int, bareSupport } = require('./helpers/support-corpus.js');
const { isoUtcFromMs, parseHttpDate } = require('../../../../../plugins/model-apps/engine/support/time.js');

const MAX = 8.64e15;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LONG_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ASCTIME = /^[A-Za-z]{3} [A-Za-z]{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/;

const nodeInstant = (text) => Date.parse(ASCTIME.test(text) ? `${text} GMT` : text);

test('isoUtcFromMs is new Date(ms).toISOString() across the whole range a Date can hold', () => {
  const next = seeded(801);
  const values = [...CORPUS.times, -0];
  for (let i = 0; i < 4000; i += 1) values.push(Math.round((next() * 2 - 1) * MAX), (next() * 2 - 1) * 1e13, Math.round((next() * 2 - 1) * 4e14) + next());
  for (const edge of [MAX, -MAX, 253402300800000, -62167219200000]) for (let d = -3; d <= 3; d += 1) if (Math.abs(edge + d) <= MAX) values.push(edge + d);
  for (const ms of values) assert.equal(isoUtcFromMs(ms), new Date(ms).toISOString(), String(ms));
  assert.equal(isoUtcFromMs(-0), '1970-01-01T00:00:00.000Z');
  assert.equal(isoUtcFromMs(-0.5), '1970-01-01T00:00:00.000Z', 'a fraction is dropped toward zero (TimeClip)');
});

test('a count that names no instant is refused, where Date would throw', () => {
  for (const ms of [NaN, Infinity, -Infinity, MAX + 1, -MAX - 1]) {
    assert.throws(() => new Date(ms).toISOString(), RangeError);
    assert.throws(() => isoUtcFromMs(ms), { code: 'SUPPORT_BAD_TIME' });
  }
  // Date would read these as numbers; the helper takes only a number, so a string or a Date is a caller's mistake.
  for (const ms of ['0', null, undefined, new Date(0), 0n]) assert.throws(() => isoUtcFromMs(ms), { code: 'SUPPORT_BAD_TIME' });
});

// A `now` at which RFC 9110's window for two-digit years is V8's fixed one: 1950–2049.
const NODE_WINDOW_NOW = Date.UTC(1999, 11, 31, 23, 59, 59, 999);
const read = (text, now = NODE_WINDOW_NOW) => parseHttpDate(text, { now });
const timeOf = (text, now) => {
  const answer = read(text, now);
  return answer.kind === 'time' ? answer.ms : answer;
};

test('every HTTP-date in the corpus is the instant Date.parse reads', () => {
  for (const text of CORPUS.httpDates.accepted) {
    const want = nodeInstant(text);
    assert.ok(Number.isFinite(want), text);
    assert.equal(timeOf(text), want, text);
    assert.deepEqual(read(text).tolerances, [], text);
  }
});

test('seeded HTTP-dates in all three forms, any case, are the instant Date.parse reads', () => {
  const next = seeded(802);
  const lo = Date.UTC(100, 0, 1);
  const hi = Date.UTC(9999, 11, 31, 23, 59, 59);
  const recase = (s) => [...s].map((c) => (next() < 0.2 ? (next() < 0.5 ? c.toUpperCase() : c.toLowerCase()) : c)).join('');
  const two = (n) => String(n).padStart(2, '0');
  let checked = 0;
  for (let i = 0; i < 3000; i += 1) {
    const d = new Date(Math.floor((lo + next() * (hi - lo)) / 1000) * 1000);
    const [Y, M, D, h, m, s, w] = [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCDay()];
    const time = `${two(h)}:${two(m)}:${two(s)}`;
    const forms = [
      `${DAYS[w]}, ${two(D)} ${MONTHS[M]} ${String(Y).padStart(4, '0')} ${time} GMT`,
      `${DAYS[w]} ${MONTHS[M]} ${String(D).padStart(2, ' ')} ${time} ${String(Y).padStart(4, '0')}`,
    ];
    if (Y >= 1950 && Y <= 2049) forms.push(`${LONG_DAYS[w]}, ${two(D)}-${MONTHS[M]}-${two(Y % 100)} ${time} GMT`);
    for (const form of forms) {
      const text = recase(form);
      assert.equal(timeOf(text), d.getTime(), text);
      assert.equal(timeOf(text), nodeInstant(text), text);
      checked += 1;
    }
  }
  assert.ok(checked > 6000);
});

test('the corpus\'s refusals are unreadable, never a bare null, and each class is what Node really does there', () => {
  const { nodeAlsoRefuses, nodeReinterprets, notHttpDate } = CORPUS.httpDates.refused;
  for (const text of nodeAlsoRefuses) {
    assert.ok(Number.isNaN(Date.parse(text)), text);
    assert.equal(read(text).kind, 'unreadable', text);
  }
  for (const text of [...nodeReinterprets, ...notHttpDate]) {
    assert.ok(Number.isFinite(Date.parse(text)), `Node reads ${JSON.stringify(text)}`);
    assert.equal(read(text).kind, 'unreadable', text);
  }
  for (const text of notHttpDate) assert.equal(read(text).reason, 'not-an-http-date', text);
  for (const text of nodeReinterprets) {
    assert.ok(['not-a-real-instant', 'ambiguous-year', 'not-an-http-date'].includes(read(text).reason), text);
  }
  assert.equal(Date.parse('Wed, 31 Feb 2026 10:00:20 GMT'), Date.UTC(2026, 2, 3, 10, 0, 20), 'Node rolls 31 Feb into March');
  assert.equal(Date.parse('Mon, 01 Jan 0099 00:00:00 GMT'), Date.UTC(1999, 0, 1), 'Node reads the year 0099 as 1999');
  for (const bad of [null, 7, new Date(0)]) assert.throws(() => read(bad), { code: 'SUPPORT_NOT_TEXT' });
  for (const options of [undefined, {}, { now: '0' }, { now: NaN }, { now: 8.64e15 + 1 }]) {
    assert.throws(() => parseHttpDate('Wed, 30 Sep 2026 10:00:20 GMT', options), { code: 'SUPPORT_BAD_TIME' });
  }
});

test('the tolerated forms are the instant Date.parse reads, and each answer names its tolerance', () => {
  for (const text of CORPUS.httpDates.tolerated) {
    const answer = read(text);
    assert.equal(answer.kind, 'time', text);
    assert.equal(answer.ms, Date.parse(text), text);
    assert.ok(answer.tolerances.length > 0, text);
  }
  const next = seeded(803);
  const two = (n) => String(n).padStart(2, '0');
  for (let i = 0; i < 2000; i += 1) {
    const d = new Date(Math.floor((Date.UTC(1950, 0, 1) + next() * (Date.UTC(2049, 11, 31) - Date.UTC(1950, 0, 1))) / 1000) * 1000);
    const date = `${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    const time = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
    const comma = next() < 0.5 ? ',' : ', ';
    const zone = ['UTC', 'utc', '+0000', 'GMT'][int(next, 4)];
    for (const text of [`${DAYS[d.getUTCDay()]}${comma}${date} ${time} ${zone}`, d.toISOString(), d.toISOString().replace('.000Z', 'Z')]) {
      assert.equal(timeOf(text), Date.parse(text), text);
      assert.equal(timeOf(text), d.getTime(), text);
    }
  }
});

test('Retry-After counterexamples: what Node waits for is a time, and what Node shifts is unreadable, not "no wait"', () => {
  const now = 1794960000000; // 2026-11-18T00:00:00Z
  const expected = {
    'Wed, 18 Nov 2026 00:01:00 UTC': ['imf-fixdate', ['utc-zone']],
    'Wed, 18 Nov 2026 00:01:00 +0000': ['imf-fixdate', ['offset-zone']],
    'Wed,18 Nov 2026 00:01:00 GMT': ['imf-fixdate', ['no-space-after-comma']],
    '2026-11-18T00:01:00Z': ['iso-instant', ['iso-instant']],
  };
  for (const [text, [form, tolerances]] of Object.entries(expected)) {
    assert.equal(Date.parse(text) - now, 60000, `Node waits a minute for ${text}`);
    assert.deepEqual({ ...parseHttpDate(text, { now }) }, { kind: 'time', ms: now + 60000, form, tolerances }, text);
  }
  assert.equal(Date.parse('Wed, 18 Nov 2026 24:00:00 GMT') - now, 86400000, 'Node shifts 24:00:00 into the next day');
  assert.deepEqual({ ...parseHttpDate('Wed, 18 Nov 2026 24:00:00 GMT', { now }) }, { kind: 'unreadable', reason: 'not-a-real-instant' });
  assert.deepEqual({ ...parseHttpDate('Wed, 31 Feb 2026 00:00:00 GMT', { now }) }, { kind: 'unreadable', reason: 'not-a-real-instant' });
  // Every answer is a frozen object, never null, so a caller cannot read "unreadable" as "absent".
  for (const text of ['', 'soon', 'Wed, 18 Nov 2026 00:01:00 EST', ...Object.keys(expected)]) {
    const answer = parseHttpDate(text, { now });
    assert.ok(answer && Object.isFrozen(answer) && ['time', 'unreadable'].includes(answer.kind), text);
  }
});

test('a two-digit year is read by RFC 9110\'s rule against now: more than 50 years ahead is the century before', () => {
  const now = 1794960000000; // 2026-11-18T00:00:00Z
  assert.equal(timeOf('Wednesday, 18-Nov-50 00:01:00 GMT', now), 2552342460000, '2050, not 1950');
  assert.equal(Date.parse('Wednesday, 18-Nov-50 00:01:00 GMT'), -603417540000, 'V8 reads 1950');
  assert.equal(timeOf('Wednesday, 18-Nov-76 00:00:00 GMT', now), Date.UTC(2076, 10, 18), 'exactly 50 years ahead is still ahead');
  assert.equal(timeOf('Wednesday, 18-Nov-76 00:00:01 GMT', now), Date.UTC(1976, 10, 18, 0, 0, 1), 'a second more is the century before');
  assert.equal(timeOf('Tuesday, 17-Nov-26 00:00:00 GMT', now), Date.UTC(2026, 10, 17), 'this year, just past');
  assert.equal(timeOf('Saturday, 01-Jan-00 00:00:00 GMT', Date.UTC(2099, 0, 1)), Date.UTC(2100, 0, 1), 'near a century end, the next one');
  // 29 Feb is real in 2000 but not in 2100: the rule picks the year first, and the date is then judged in that year.
  assert.equal(read('Tuesday, 29-Feb-00 00:00:00 GMT', Date.UTC(2060, 0, 1)).reason, 'not-a-real-instant');
  assert.equal(timeOf('Tuesday, 29-Feb-00 00:00:00 GMT', Date.UTC(2040, 0, 1)), Date.UTC(2000, 1, 29));
  const next = seeded(804);
  for (let i = 0; i < 3000; i += 1) {
    const at = Math.floor((Date.UTC(1900, 0, 1) + next() * (Date.UTC(2200, 0, 1) - Date.UTC(1900, 0, 1))) / 1000) * 1000;
    const nowYear = new Date(at).getUTCFullYear();
    const yy = int(next, 100);
    const text = `Monday, 15-Jun-${String(yy).padStart(2, '0')} 12:00:00 GMT`;
    const year = new Date(timeOf(text, at)).getUTCFullYear();
    assert.equal(year % 100, yy, text);
    // The answer is the most recent year with those digits that is not more than 50 years ahead of now.
    const limit = new Date(at);
    limit.setUTCFullYear(nowYear + 50);
    assert.ok(Date.UTC(year, 5, 15, 12) <= limit.getTime(), text);
    assert.ok(Date.UTC(year + 100, 5, 15, 12) > limit.getTime(), text);
  }
});

test('a date that resolves past the range a Date can hold is unreadable, and every time answered is one the formatter writes', () => {
  // The input: at the very end of the range, the sliding window puts '99' in the year after it.
  const MAX = 8640000000000000;
  assert.deepEqual(parseHttpDate('Sunday, 31-Dec-99 00:00:00 GMT', { now: MAX }), { kind: 'unreadable', reason: 'beyond-time-range' });
  assert.equal(new Date(MAX + 1240099200000).getTime(), NaN, 'Node cannot hold the instant either');
  const next = seeded(78);
  for (let i = 0; i < 4000; i += 1) {
    const now = i % 2 ? (next() < 0.5 ? -MAX : MAX) - Math.sign(next() - 0.5) * int(next, 200 * 365 * 86400000) : int(next, 2 * MAX) - MAX;
    const yy = String(int(next, 100)).padStart(2, '0');
    const text = `Sunday, ${String(1 + int(next, 28)).padStart(2, '0')}-${['Jan', 'Jun', 'Dec'][int(next, 3)]}-${yy} 23:59:59 GMT`;
    const got = parseHttpDate(text, { now: Math.max(-MAX, Math.min(MAX, now)) });
    if (got.kind === 'time') assert.equal(isoUtcFromMs(got.ms), new Date(got.ms).toISOString(), text);
    else assert.equal(got.reason, 'beyond-time-range', text);
  }
});

test('the time helpers run in a bare V8 context with no Node global', () => {
  const { module } = bareSupport('time');
  assert.equal(module.isoUtcFromMs(-62198755200001), new Date(-62198755200001).toISOString());
  assert.equal(module.parseHttpDate('Wed, 30 Sep 2026 10:00:20 GMT', { now: 0 }).ms, Date.UTC(2026, 8, 30, 10, 0, 20));
});
