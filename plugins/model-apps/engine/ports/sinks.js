'use strict';
// The `warn` and `progress` sinks: where the engine reports what a maker may want to see while an operation runs. They are not
// durable acknowledgments of anything - a host may drop, batch or reorder what it is handed, and the engine never waits on one.
// Each is a function the engine calls with one plain entry: { code, ...fields }, `code` an upper-case identifier and every field a
// scalar, so an entry carries no object a sink could keep a reference into.
//
// Which fields an entry may carry is decided per code, by a RULE TABLE the engine owns and passes as a trusted option:
//   { CODE: { field: 'text' | 'count' | 'number' | 'flag', ... }, ... }
//     text    a string of at most MAX_SINK_TEXT UTF-16 units with no control character (U+0000-U+001F or U+007F-U+009F), so an entry cannot
//             carry a payload or forge a line in whatever the host prints;
//     count   a non-negative safe integer;  number  a finite number;  flag  a boolean.
// Every field is optional; a field the code's rule does not name is UNKNOWN_PROPERTY (by ordinal: the key is the entry's), a
// code the table does not register is BAD_VALUE `entry.code` and its other fields are not judged. ANY_SINK_CODE in place of a
// table admits any upper-case code with scalar fields (string within the same bounds, finite number, boolean or null) - the
// shape alone, for a test host that does not know the engine's codes.

const { PORT_PROBLEMS, problem, ownData, taking, takingPort, trusted, frozenRecord } = require('./shape.js');

/**
 * @typedef {(entry: Readonly<SinkEntry>) => void} Sink
 * @typedef {{ code: string } & Record<string, string | number | boolean | null>} SinkEntry
 * @typedef {Record<string, Record<string, 'text' | 'count' | 'number' | 'flag'>>} SinkRules
 */

const SINK_CODE = /^[A-Z][A-Z0-9_]*$/;
const SINK_NAMES = Object.freeze(['warn', 'progress']);
const FIELD_TYPES = Object.freeze(['text', 'count', 'number', 'flag']);
// More fields than any entry carries: a bound on what the checker walks.
const MAX_SINK_FIELDS = 32;
// The longest text a field may carry.
const MAX_SINK_TEXT = 256;
// The shape-only table (see the header).
const ANY_SINK_CODE = Object.freeze(Object.create(null));

// The control characters: U+0000-U+001F and U+007F-U+009F.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const isSinkText = (value) => typeof value === 'string' && value.length <= MAX_SINK_TEXT && !CONTROL.test(value);
const FIELD_RULES = Object.freeze({
  text: isSinkText,
  count: (value) => Number.isSafeInteger(value) && value >= 0,
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  flag: (value) => typeof value === 'boolean',
});
const isScalar = (value) => value === null || isSinkText(value) || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));

/**
 * Take one sink: a plain function, called with the entry alone (no receiver). `at` is trusted: 'warn' or 'progress'.
 * @param {unknown} sink
 * @param {'warn' | 'progress'} at
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Sink | null }>}
 */
function takeSink(sink, at) {
  trusted(SINK_NAMES.includes(at), "takeSink: at must be 'warn' or 'progress'");
  return takingPort(at, (problems) => {
    if (typeof sink !== 'function') {
      problems.push(problem(sink === undefined ? PORT_PROBLEMS.MISSING : PORT_PROBLEMS.NOT_A_FUNCTION, at));
      return null;
    }
    return (entry) => { Reflect.apply(sink, undefined, [entry]); };
  });
}

/** Check one sink. */
const checkSink = (sink, at) => takeSink(sink, at).problems;

function checkRules(rules) {
  if (rules === ANY_SINK_CODE) return;
  trusted(rules !== null && typeof rules === 'object', 'checkSinkEntry: rules must be a table of codes, or ANY_SINK_CODE');
  for (const code of Object.keys(rules)) {
    trusted(SINK_CODE.test(code), 'checkSinkEntry: a rule code must be an upper-case identifier');
    const fields = rules[code];
    trusted(fields !== null && typeof fields === 'object', 'checkSinkEntry: a rule must map fields to types');
    const names = Object.keys(fields);
    trusted(names.length < MAX_SINK_FIELDS, 'checkSinkEntry: a rule names too many fields');
    for (const field of names) trusted(field !== 'code' && FIELD_TYPES.includes(fields[field]), 'checkSinkEntry: a field type must be text, count, number or flag');
  }
}

/**
 * Take an entry the engine is about to hand a sink, against `rules` (trusted; see the header). Answers a frozen copy.
 * @param {unknown} value
 * @param {SinkRules | typeof ANY_SINK_CODE} rules
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<SinkEntry> | null }>}
 */
function takeSinkEntry(value, rules) {
  checkRules(rules);
  return taking('entry', (problems) => {
    const fields = ownData(value, 'entry', problems, { allowed: null, required: ['code'], maxKeys: MAX_SINK_FIELDS });
    if (!fields) return null;
    const keys = Object.keys(fields);
    const code = fields.code;
    if ('code' in fields && !(typeof code === 'string' && SINK_CODE.test(code))) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'entry.code'));
    if (problems.length) return null;
    if (rules === ANY_SINK_CODE) {
      keys.forEach((key, i) => { if (!isScalar(fields[key])) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `entry#${i}`)); });
      return frozenRecord(fields);
    }
    if (!Object.prototype.hasOwnProperty.call(rules, code)) {
      problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'entry.code'));
      return null;
    }
    const rule = rules[code];
    keys.forEach((key, i) => {
      if (key === 'code') return;
      if (!Object.prototype.hasOwnProperty.call(rule, key)) problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, `entry#${i}`));
      else if (!FIELD_RULES[rule[key]](fields[key])) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `entry.${key}`));
    });
    return frozenRecord(fields);
  });
}

/** Check an entry the engine is about to hand a sink. */
const checkSinkEntry = (value, rules) => takeSinkEntry(value, rules).problems;

module.exports = { MAX_SINK_FIELDS, MAX_SINK_TEXT, ANY_SINK_CODE, checkSink, takeSink, checkSinkEntry, takeSinkEntry };
