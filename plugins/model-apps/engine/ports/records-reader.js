'use strict';
// A READ-ONLY `records` port: the reads of a namespace, and nothing more — the store a caller that only looks at what the plugin
// kept (the teardown preview reading page-ownership receipts) is given, so that nothing it is handed could lock, write, own or grant.
//
//   { readOnly: true, read(name), list(prefix), persistent, coordination }
//
// `read` and `list` answer exactly as a full store's do (records.js: takeRecordRead, takeRecordList). There is no `probe`, no lease,
// no write capability or method, no family map, no unguarded grant and no owner service. A port that carries `readOnly` together
// with any of those is REFUSED, not attenuated: a port that is wrong about what it is must not become a valid one by ignoring what it
// says. Its offer (capabilities.js composeHost) has no family, so it can never satisfy a need for a lock, a snapshot family, an
// unguarded action or the owner service (requirements.js satisfies) — only a need for reads.
//
// takeAnyRecords picks the taker by the port's own `readOnly` member, read ONCE and handed on (a getter could answer `true` to the
// pick and something else to the taker): exactly `true`, the reader taker; any other value — absent, false, undefined, 0, 'yes' —
// the full store's taker (records.js takeRecords), so a port that makes no affirmative claim to be a reader is judged exactly as every
// records port was before readers existed. A flag that cannot be read at all is neither claim: the port is refused (PORT_UNREADABLE
// records.readOnly), never guessed into one kind. One taker per port.
// That refusal reaches a full store too: one whose `readOnly` accessor throws was taken before readers existed and is refused now —
// one read of the flag is the price of the discriminant, accepted because every full records port is this repository's own and
// declares no `readOnly` or a plain value.

const { PORT_PROBLEMS, problem, attempt, portObject, takeMethod, declared, readMember, takingPort } = require('./shape.js');
const { COORDINATION, WRITE_METHODS, takeRecords } = require('./records.js');

// Every member a reader must not have: a lease, a family map, a write capability or method, an unguarded grant, the owner service.
const READER_FORBIDDEN = Object.freeze(['withLease', 'families', 'writes', ...WRITE_METHODS.cas, ...WRITE_METHODS['under-lease'], 'unguarded', 'owner', 'publish', 'retire']);

/**
 * Take a READ-ONLY `records` port. Each method is read once and bound; `probe` is not taken.
 * @param {unknown} port
 * @param {{ readOnly: unknown }} [captured] the `readOnly` value the caller already read, so it is not read a second time
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<{ readOnly: true, read: Function, list: Function,
 *   persistent: boolean, coordination: string }> | null }>}
 */
function takeRecordReader(port, captured) {
  return takingPort('records', (problems) => {
    if (!portObject(port, 'records', problems)) return null;
    const flag = captured
      ? (captured.readOnly === undefined ? { present: false } : { present: true, value: captured.readOnly })
      : readMember(port, 'readOnly', 'records', problems);
    if (!flag.unreadable && (!flag.present || flag.value !== true)) problems.push(problem(flag.present ? PORT_PROBLEMS.BAD_VALUE : PORT_PROBLEMS.MISSING, 'records.readOnly'));
    const taken = { readOnly: true };
    for (const name of ['read', 'list']) taken[name] = takeMethod(port, name, 'records', problems);
    taken.persistent = declared(port, 'persistent', 'records', problems, [true, false]);
    taken.coordination = declared(port, 'coordination', 'records', problems, COORDINATION);
    for (const name of READER_FORBIDDEN) {
      if (readMember(port, name, 'records', problems).present) problems.push(problem(PORT_PROBLEMS.UNADVERTISED, `records.${name}`));
    }
    return Object.freeze(taken);
  });
}

/**
 * Take a `records` port of either kind, discriminated by its own `readOnly` member, read once: exactly `true`, a reader; any other
 * value, a full store; unreadable, refused.
 * @param {unknown} port
 */
function takeAnyRecords(port) {
  if ((port !== null && typeof port === 'object') || typeof port === 'function') {
    const flag = attempt(() => port.readOnly);
    if (!flag.ok) return takingPort('records', (problems) => { problems.push(problem(PORT_PROBLEMS.UNREADABLE, 'records.readOnly')); return null; });
    if (flag.value === true) return takeRecordReader(port, { readOnly: flag.value });
  }
  return takeRecords(port);
}

module.exports = { READER_FORBIDDEN, takeRecordReader, takeAnyRecords };
