'use strict';
// What a read session takes off a failure answer before its SDK sees it (read-only-session.js), kept apart so the session module
// stays within its size budget.

// The marks the HTTP client (http-client.js) hangs, non-enumerable, on the body of an answer that is not a success: the history of the
// sends that led to it and the wait its Retry-After asked. Both serve a caller that WRITES (a build re-reads an ambiguous write, waits
// out a publish lock); a read has no use for them, and with them on it its answer — a table's labels refused with 400, which the
// download reports as a warning and goes on — is not plain data, so the facade would refuse the whole read. The marks are taken off a
// copy of the body here, before the SDK sees the answer; the client's own answer is not changed, and any other symbol is left on (the
// facade still refuses it). Symbol.for, as the client makes them, so this module need not load it.
const CLIENT_MARKS = Object.freeze([Symbol.for('power-platform-skills.http-send-history'), Symbol.for('power-platform-skills.http-retry-after')]);
function withoutClientMarks(answer) {
  const body = answer !== null && typeof answer === 'object' ? answer.body : undefined;
  if (body === null || typeof body !== 'object' || !CLIENT_MARKS.some((mark) => Object.hasOwn(body, mark))) return answer;
  // An array body (a failure answered as `["failed"]`) is copied into an array, so it is still one: an object made from its prototype
  // would carry its indices and `length` as plain keys, and the reader would get an object where the older read handed an array.
  const copy = Array.isArray(body) ? [] : Object.create(Object.getPrototypeOf(body));
  for (const key of Reflect.ownKeys(body)) {
    if (!CLIENT_MARKS.includes(key)) Object.defineProperty(copy, key, Object.getOwnPropertyDescriptor(body, key));
  }
  return { ...answer, body: copy };
}

module.exports = { withoutClientMarks };
