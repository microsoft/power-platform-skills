'use strict';
// Time as text, from numbers a caller supplies: the engine has no clock of its own (no Date.now(), no argument-less new Date()), so a
// host hands it a millisecond count and these helpers only format and parse.
//
// isoUtcFromMs is Date.prototype.toISOString (ECMA-262 section 21.4.4.36) on new Date(ms), with the calendar arithmetic written out (Howard
// Hinnant's days-from-civil algorithms, http://howardhinnant.github.io/date_algorithms.html, proleptic Gregorian as ECMAScript's is):
//   - TimeClip first: a fraction is dropped toward zero and -0 is +0 (section 21.4.1.31);
//   - a count beyond +/-8.64e15 ms, NaN, or anything that is not a number is refused (SUPPORT_BAD_TIME) where Date would throw a RangeError
//     or coerce: a string or a Date handed in is a caller's mistake here, not a value to read;
//   - years 0000-9999 are four digits; others are a sign and six digits ('+010000', '-000001'), section 21.4.1.32.
//
// parseHttpDate reads the HTTP-date of a Retry-After header (RFC 9110 section 5.6.7, https://www.rfc-editor.org/rfc/rfc9110#section-5.6.7).
// Today the HTTP client (engine/transport/http-client.js) hands the trimmed header to the parseDate its host supplies (Date.parse on the command line, scripts/host/sdk-http-client.js) and reads NaN as "no wait"; no caller is switched to
// this helper yet, and it is shaped so that a switch cannot quietly turn "the server asked us to wait" into "no wait":
//   - its answer is never a bare null. It is { kind: 'time', ms, form, tolerances } for a date it read, or { kind: 'unreadable',
//     reason } for text that is present but names no instant this helper will vouch for. "No header" is the caller's own case, and
//     what it does with 'unreadable' (a bounded fallback wait, say) is a decision the caller must make out loud;
//   - it takes `now` (milliseconds), because RFC 9110 reads a two-digit year against the clock: "a timestamp that appears to be more
//     than 50 years in the future" is "the most recent year in the past that had the same last two digits". The engine has no clock.
// The forms, each named in the answer's `form`:
//   'imf-fixdate'   Sun, 06 Nov 1994 08:49:37 GMT
//   'rfc850-date'   Sunday, 06-Nov-94 08:49:37 GMT      the year is the one ending in those digits that is not more than 50 years after
//                                                     `now` (calendar years, to the second), else the century before
//   'asctime-date'  Sun Nov  6 08:49:37 1994            no zone: UTC, as RFC 9110 says
//   'iso-instant'   2026-11-18T00:01:00Z                a tolerance (below), not an HTTP-date
// Names of days and months, and GMT, are read in any case, and a day name may be the short or the long one in any form, because
// Date.parse reads them so and names the same instant; the day name is not checked against the date, as Date.parse does not check it.
// Tolerances, each named in the answer's `tolerances` when used, are the forms Date.parse reads today that a real server could
// plausibly send, read as the same instant Date.parse reads:
//   'utc-zone'               UTC (any case) in place of GMT, in the first two forms
//   'offset-zone'            +0000 in place of GMT, in the first two forms
//   'no-space-after-comma'   'Sun,06 Nov 1994 ...' in the first two forms
//   'iso-instant'            YYYY-MM-DDTHH:MM[:SS[.fraction]]Z, T and Z in any case, the fraction cut to milliseconds as V8 cuts it
// Everything else is the grammar exactly, single spaces included, and is 'unreadable' with one of these reasons:
//   'not-a-real-instant'     a date that is not real or a time past 23:59:59, which Date.parse silently moves (31 Feb into March,
//                            24:00:00 into the next day, a leap second 23:59:60 back to 23:59:00)
//   'beyond-time-range'      an instant past +/-8.64e15 ms, which no Date holds and isoUtcFromMs refuses (only a two-digit year
//                            read against a `now` at the very end of the range lands there)
//   'ambiguous-year'         a four-digit year 0000-0099 in the first or third form, which Date.parse reads as 2000-2049 or 1950-1999
//   'not-an-http-date'       anything else
// It does not trim; the caller trims, and reads the delay-seconds form ('120') itself.
//
// Where the answer still differs from Date.parse - the list a caller switching from Date.parse must present as its change:
//   1. an asctime-date is UTC here; Date.parse reads it as the host's local time (a different instant on each host);
//   2. a date Date.parse shifts (31 Feb, 24:00:00, 23:59:60, :61) is 'unreadable' here; Date.parse waits until the shifted instant;
//   3. a four-digit year 0000-0099 is 'unreadable' here; Date.parse reads it as 19xx or 20xx;
//   4. a two-digit year follows RFC 9110's sliding window here; Date.parse fixes 00-49 as 20xx and 50-99 as 19xx (the two agree only
//      while `now` is in 1999);
//   5. what Date.parse reads beyond the grammar and the tolerances is 'unreadable' here: other zones (EST, -0000, UT, GMT+0100), no zone
//      in the first two forms (local time), an ISO date with no time or no Z, a missing second, a one-digit field, 'Sept', extra
//      spaces, surrounding white space.

const { SUPPORT_CODES, supportError } = require('./errors.js');

const MAX_TIME = 8.64e15;
const MS_PER_DAY = 86400000;
const MONTHS = Object.freeze(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']);
const DAY_NAMES = Object.freeze(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']);


// Days from 1970-01-01 to the civil date y-m-d (m 1-12).
function daysFromCivil(y, m, d) {
  const year = m <= 2 ? y - 1 : y;
  const era = Math.floor(year / 400);
  const yoe = year - era * 400;
  const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

// The civil date [y, m (1-12), d] of a day count from 1970-01-01.
function civilFromDays(days) {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}

const pad = (n, width) => String(n).padStart(width, '0');

/**
 * `ms` (milliseconds since 1970-01-01T00:00:00Z) as ISO 8601 UTC text, exactly as new Date(ms).toISOString() writes it.
 * @param {number} ms
 * @returns {string}
 */
function isoUtcFromMs(ms) {
  if (typeof ms !== 'number' || !(Math.abs(ms) <= MAX_TIME)) {
    throw supportError(SUPPORT_CODES.BAD_TIME, 'the time must be a number of milliseconds within \u00b18.64e15');
  }
  const t = Math.trunc(ms) + 0;
  const days = Math.floor(t / MS_PER_DAY);
  let rest = t - days * MS_PER_DAY;
  const [y, m, d] = civilFromDays(days);
  const hour = Math.floor(rest / 3600000);
  rest -= hour * 3600000;
  const minute = Math.floor(rest / 60000);
  rest -= minute * 60000;
  const second = Math.floor(rest / 1000);
  const milli = rest - second * 1000;
  const year = y >= 0 && y <= 9999 ? pad(y, 4) : (y < 0 ? '-' : '+') + pad(Math.abs(y), 6);
  return `${year}-${pad(m, 2)}-${pad(d, 2)}T${pad(hour, 2)}:${pad(minute, 2)}:${pad(second, 2)}.${pad(milli, 3)}Z`;
}

function daysInMonth(y, m) {
  if (m === 2) return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}

const ZONE = /^(?:([Gg][Mm][Tt])|([Uu][Tt][Cc])|(\+0000))$/;
const IMF_FIXDATE = /^([A-Za-z]+),( ?)([0-9]{2}) ([A-Za-z]{3}) ([0-9]{4}) ([0-9]{2}):([0-9]{2}):([0-9]{2}) (\S+)$/;
const RFC850_DATE = /^([A-Za-z]+),( ?)([0-9]{2})-([A-Za-z]{3})-([0-9]{2}) ([0-9]{2}):([0-9]{2}):([0-9]{2}) (\S+)$/;
const ASCTIME_DATE = /^([A-Za-z]+) ([A-Za-z]{3}) ( [0-9]|[0-9]{2}) ([0-9]{2}):([0-9]{2}):([0-9]{2}) ([0-9]{4})$/;
const ISO_INSTANT = /^([0-9]{4})-([0-9]{2})-([0-9]{2})[Tt]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]+))?)?[Zz]$/;

const unreadable = (reason) => Object.freeze({ kind: 'unreadable', reason });

// The instant of the written fields, or null when they name no real date and time.
function fieldsInstant(y, m, d, hour, minute, second) {
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m) || hour > 23 || minute > 59 || second > 59) return null;
  return daysFromCivil(y, m, d) * MS_PER_DAY + hour * 3600000 + minute * 60000 + second * 1000;
}

function answer(ms, form, tolerances) {
  if (ms === null) return unreadable('not-a-real-instant');
  if (!(Math.abs(ms) <= MAX_TIME)) return unreadable('beyond-time-range');
  return Object.freeze({ kind: 'time', ms, form, tolerances: Object.freeze(tolerances) });
}

// The month (1-12) a three-letter name names, or 0; and whether a day name is one Date.parse reads.
const monthOf = (name) => MONTHS.indexOf(name.toLowerCase()) + 1;
const isDayName = (name) => DAY_NAMES.includes(name.toLowerCase());

// The year an rfc850-date's two digits name, read against `now` by RFC 9110's rule: the year ending in `yy` at or after now's year,
// unless that instant is more than 50 calendar years after `now`, when it is the one a century earlier.
function slidingYear(yy, m, d, hour, minute, second, now) {
  const nowDays = Math.floor(now / MS_PER_DAY);
  const [nowYear, nowMonth, nowDay] = civilFromDays(nowDays);
  const upcoming = nowYear + ((((yy - nowYear) % 100) + 100) % 100);
  const fiftyOn = daysFromCivil(nowYear + 50, nowMonth, Math.min(nowDay, daysInMonth(nowYear + 50, nowMonth))) * MS_PER_DAY + (now - nowDays * MS_PER_DAY);
  const at = fieldsInstant(upcoming, m, d, hour, minute, second);
  // A date that is not real in the upcoming year (29 Feb) may be real a century earlier; either way it is judged by the year it lands in.
  if (at !== null ? at > fiftyOn : upcoming - nowYear > 50) return upcoming - 100;
  return upcoming;
}

/**
 * What the HTTP-date `text` names, read against `now` (see above): { kind: 'time', ms, form, tolerances } or { kind: 'unreadable',
 * reason }, both frozen.
 * @param {string} text the trimmed header value
 * @param {{ now: number }} options `now` in milliseconds since the epoch
 * @returns {{ kind: 'time', ms: number, form: string, tolerances: string[] } | { kind: 'unreadable', reason: string }}
 */
function parseHttpDate(text, options) {
  if (typeof text !== 'string') throw supportError(SUPPORT_CODES.NOT_TEXT, 'an HTTP-date is a string');
  const now = options && options.now;
  if (typeof now !== 'number' || !(Math.abs(now) <= MAX_TIME)) {
    throw supportError(SUPPORT_CODES.BAD_TIME, 'parseHttpDate needs { now }, a number of milliseconds within \u00b18.64e15');
  }
  for (const [form, pattern] of [['imf-fixdate', IMF_FIXDATE], ['rfc850-date', RFC850_DATE]]) {
    const match = pattern.exec(text);
    if (!match) continue;
    const [, dayName, space, day, monthName, year, hour, minute, second, zoneText] = match;
    const zone = ZONE.exec(zoneText);
    const m = monthOf(monthName);
    if (!zone || !isDayName(dayName) || m === 0) return unreadable('not-an-http-date');
    const tolerances = [];
    if (space === '') tolerances.push('no-space-after-comma');
    if (zone[2]) tolerances.push('utc-zone');
    if (zone[3]) tolerances.push('offset-zone');
    const fields = [m, Number(day), Number(hour), Number(minute), Number(second)];
    let y = Number(year);
    if (form === 'imf-fixdate' && y < 100) return unreadable('ambiguous-year');
    if (form === 'rfc850-date') y = slidingYear(y, ...fields, now);
    return answer(fieldsInstant(y, ...fields), form, tolerances);
  }
  let match = ASCTIME_DATE.exec(text);
  if (match) {
    const [, dayName, monthName, day, hour, minute, second, year] = match;
    const m = monthOf(monthName);
    if (!isDayName(dayName) || m === 0) return unreadable('not-an-http-date');
    if (Number(year) < 100) return unreadable('ambiguous-year');
    return answer(fieldsInstant(Number(year), m, Number(day.trim()), Number(hour), Number(minute), Number(second)), 'asctime-date', []);
  }
  match = ISO_INSTANT.exec(text);
  if (match) {
    const [, year, month, day, hour, minute, second = '0', fraction = ''] = match;
    const at = fieldsInstant(Number(year), Number(month), Number(day), Number(hour), Number(minute), Number(second));
    return answer(at === null ? null : at + Number(fraction.slice(0, 3).padEnd(3, '0')), 'iso-instant', ['iso-instant']);
  }
  return unreadable('not-an-http-date');
}

module.exports = { isoUtcFromMs, parseHttpDate, MAX_TIME };
