'use strict';
// The owner service of a `records` port (engine/ports/records.js, `records.owner`): who made an entry, and whether that maker is
// provably gone. A store that offers it hands out four methods, each read once and bound:
//
//   stamp()          -> an opaque, versioned, bounded JSON value that names THIS incarnation of the process, minted by the host -
//                      never a pid the caller supplies. Its envelope, which takeOwnerStamp checks: a plain JSON object (no
//                      accessor, no class instance), nested at most 8 levels below the stamp, with a safe-integer `v`, at most
//                      OWNER_STAMP_MAX_BYTES as UTF-8 JSON.
//   judge(stamp)     -> 'alive' | 'dead' | 'unknown', never a throw. 'dead' is proof about the incarnation the stamp names (the
//                      same machine, platform and pid namespace, and an exit that is definitive or a generation that provably
//                      changed), given only for a stamp the host decodes as one it writes, in exactly a shape it knows, with
//                      only the fields it mints on the platform it runs on (a field it writes only on another platform makes
//                      the stamp 'unknown'). Beside either shape a stamp may carry one optional string `rnd`, the field a lock
//                      token adds to the stamp of its holder. A damaged stamp, another host's or another pid namespace's, one
//                      of a version or with a field the host does not know, and one that throws as it is read are all
//                      'unknown'. 'unknown' is never dead: 'alive' and 'unknown' both keep an entry's exclusion. A stamp of
//                      an older format ({ pid, at }, with at most that `rnd` beside it) is judged by the older single-machine
//                      rule (is a process with that pid running here), which is WEAKER than a full stamp's and is never
//                      upgraded to it.
//   expired(at, now) -> whether a time an entry recorded (its last heartbeat, or its creation) has expired at `now`: its age,
//                      now - at, is at least OWNER_EXPIRY_MS (age >= window); a time ahead of `now` has not expired. Expiry is
//                      not death and is a separate answer: an entry whose maker is alive may have expired, and
//                      a dead maker's entry may be fresh. An expired entry may be retired only where the record's format already
//                      retires it (a teardown in flight is live while judge(stamp) is not 'dead' AND it has not expired); expiry
//                      never reclaims a lease. A time that is not a finite number has expired.
//   uniqueName(kind) -> { name, id }: one identity of the record kind `kind`, minted BEFORE the record's bytes are encoded: a
//                      name of exactly that kind, whose id is the one it spells (takeOwnerName refuses any other). The
//                      caller writes `id` into the body (records.js identityProblem checks the two agree), reuses the same
//                      name to reconcile a lost reply, and never mints a second one for the same entry.
//
// Takers here read what each method answered; the port taker is takeRecords (records.js), which reads `owner` with readOwner.

const { PORT_PROBLEMS, problem, portObject, takeMethod, readMember, ownData, nonEmptyText, plainDataCopy, taking, trusted } = require('./shape.js');
const { recordRule } = require('./records-namespace.js');
const { utf8ByteLength } = require('../support/utf8.js');

const OWNER_VERDICTS = Object.freeze(['alive', 'dead', 'unknown']);
const OWNER_METHODS = Object.freeze(['stamp', 'judge', 'expired', 'uniqueName']);
// The window a teardown's heartbeat stays fresh in, as the snapshot format has always judged it.
const OWNER_EXPIRY_MS = 5 * 60 * 1000;
const OWNER_STAMP_MAX_BYTES = 1024;

/** Whether the time `at` has expired at `now` (see the header): the contract's own rule, which every host answers. */
function ownerExpired(at, now) {
  if (!(typeof at === 'number' && Number.isFinite(at) && typeof now === 'number' && Number.isFinite(now))) return true;
  return !(now - at < OWNER_EXPIRY_MS);
}

/**
 * Read `records.owner` off a port, once: undefined when absent, the bound methods otherwise (problems pushed for what is wrong).
 * @returns {Readonly<{ stamp: Function, judge: Function, expired: Function, uniqueName: Function }> | undefined}
 */
function readOwner(port, problems) {
  const member = readMember(port, 'owner', 'records', problems);
  if (member.unreadable || !member.present) return undefined;
  if (!portObject(member.value, 'records.owner', problems)) return undefined;
  const owner = {};
  for (const name of OWNER_METHODS) owner[name] = takeMethod(member.value, name, 'records.owner', problems);
  return Object.freeze(owner);
}

/**
 * Take what `owner.stamp()` answered: a deep frozen copy of a plain JSON object nested at most 8 levels below it, with a
 * safe-integer `v`, no larger than OWNER_STAMP_MAX_BYTES as UTF-8 JSON (the envelope the header states).
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: object | null }>}
 */
function takeOwnerStamp(value) {
  return taking('owner.stamp', (problems) => {
    const copy = plainDataCopy(value);
    if (copy === undefined || copy === null || typeof copy !== 'object' || Array.isArray(copy) || !Number.isSafeInteger(copy.v)) {
      problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'owner.stamp'));
      return null;
    }
    if (utf8ByteLength(JSON.stringify(copy)) > OWNER_STAMP_MAX_BYTES) problems.push(problem(PORT_PROBLEMS.TOO_MANY, 'owner.stamp'));
    return copy;
  });
}

/** Take what `owner.judge(stamp)` answered: one of OWNER_VERDICTS. */
function takeOwnerVerdict(value) {
  return taking('owner.judge', (problems) => {
    if (!OWNER_VERDICTS.includes(value)) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'owner.judge')); return null; }
    return value;
  });
}

/**
 * Takes what uniqueName(kind) answered: a name of exactly the record kind `kind` (TRUSTED, the kind the caller asked for) and,
 * where that kind binds an id to its name, the id the name spells - never a name of another kind, nor one of no known kind.
 */
function takeOwnerName(value, kind) {
  trusted(nonEmptyText(kind), 'takeOwnerName: (value, kind)');
  return taking('owner.uniqueName', (problems) => {
    const fields = ownData(value, 'owner.uniqueName', problems, { allowed: ['name', 'id'], required: ['name', 'id'] });
    if (!fields) return null;
    for (const key of ['name', 'id']) if (key in fields && !nonEmptyText(fields[key])) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `owner.uniqueName.${key}`));
    if (problems.length) return null;
    const rule = recordRule(fields.name);
    if (rule.kind !== kind) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'owner.uniqueName.name'));
    else if (rule.identity && rule.match.exec(fields.name)[1] !== fields.id) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'owner.uniqueName.id'));
    return Object.freeze({ name: fields.name, id: fields.id });
  });
}

module.exports = { OWNER_VERDICTS, OWNER_METHODS, OWNER_EXPIRY_MS, OWNER_STAMP_MAX_BYTES, ownerExpired, readOwner, takeOwnerStamp, takeOwnerVerdict, takeOwnerName };
