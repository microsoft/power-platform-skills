'use strict'; // @test area=build layer=root kind=behaviour
// The wait a service protection refusal asks for, in each of the three HTTP date forms a recipient accepts
// (https://www.rfc-editor.org/rfc/rfc9110#section-5.6.7), met by a publish the build watches and by one it does not: the client waits it out
// and sends the publish once more, as release 2.30.0 does. The watched one used to be read by a reader that knew the first form only, so it
// was sent once and left owed. The clock is fixed and the process stands outside UTC, since an asctime date names no zone: it is UTC, and the
// watched publish waits by that. Every other request keeps release 2.30.0's reading, the host's local time, and its minute's cap.
process.env.TZ = 'America/New_York';
const test = require('node:test');
const assert = require('node:assert/strict');
const { publishSession, DONE, PROTECTED } = require('../helpers/publish-session.js');
const { FIXED_NOW } = require('../helpers/observed-publish-answers.js');

const FORMS = {
  'IMF-fixdate': 'Mon, 01 Jan 2035 00:00:30 GMT',
  'RFC 850': 'Monday, 01-Jan-35 00:00:30 GMT',
  asctime: 'Mon Jan  1 00:00:30 2035',
};
for (const [form, date] of Object.entries(FORMS)) {
  for (const how of ['governed', 'direct']) {
    test(`Retry-After as an ${form} date: a ${how} publish waits and is sent once more`, async () => {
      const s = publishSession({ answers: { contoso_task: [PROTECTED(date), DONE] }, now: () => FIXED_NOW });
      const answered = await s[how]('contoso_task');
      assert.equal(answered.status, 204);
      assert.deepEqual(s.sent, ['contoso_task', 'contoso_task']);
      assert.deepEqual(s.waits, [form === 'asctime' && how === 'direct' ? 60000 : 30000]);
    });
  }
}

// What is told of an answer that is handed back - the delay it asked and the moment it ends, which the build's own wait reads - is the delay the
// client waited by, not the date read again as local time (five hours more here).
test('a governed publish throttled until its sends run out is handed back with the delay it was waited by', async () => {
  const { HTTP_RETRY_AFTER } = require('../../../../../../plugins/model-apps/engine/transport/http-client.js');
  for (const [form, date] of Object.entries(FORMS)) {
    const s = publishSession({ answers: { contoso_task: [PROTECTED(date)] }, now: () => FIXED_NOW });
    const answered = await s.governed('contoso_task');
    assert.equal(answered.status, 429, form);
    assert.deepEqual(s.waits, Array(5).fill(30000), form);
    assert.deepEqual(answered.body[HTTP_RETRY_AFTER], { askedMs: 30000, notBefore: FIXED_NOW + 30000 }, form);
  }
});

test('a date in an obsolete form that asks no wait - past, on another weekday or on no real day - leaves a governed publish open: one send, no wait', async () => {
  for (const date of ['Sunday, 31-Dec-34 23:59:59 GMT', 'Sun Dec 31 23:59:59 2034', 'Tuesday, 01-Jan-35 00:00:30 GMT', 'Tue Jan  1 00:00:30 2035', 'Friday, 30-Feb-35 15:00:00 GMT', 'Mon Jan  1 23:59:60 2035']) {
    const s = publishSession({ answers: { contoso_task: [PROTECTED(date), DONE] }, now: () => FIXED_NOW });
    const answered = await s.governed('contoso_task');
    assert.equal(answered.status, 429, date);
    assert.deepEqual([s.sent, s.waits], [['contoso_task'], []], date);
  }
});
