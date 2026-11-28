'use strict';
// What create-one may do for one platform kind, read from the register (engine/contract/create-kinds.json, `clientIds`)
// and never chosen at a call site: a create is built for a KIND, and the kind's register entry says whether it may be
// sent at all, whether a create whose earlier send is unproved may be sent again, and whether the platform's answer to
// a create says what happened.
//
//   - a kind the register does not hold is refused before anything is sent (CREATE_KIND_REFUSED);
//   - a kind whose client id the platform ignores (live.idHonoured false, or live.class unique-key: the relationship,
//     whose schema name is the key) is refused too: create-one recovers by reading the row at the id, and for such a
//     kind the row is never at the id, so recovery by id could only re-send and make a second row;
//   - resendWhenAbsent: true only for a live-verified kind whose duplicate-id refusal is proven (the register's own
//     rule); otherwise an absent row holds, which is always safe;
//   - answersAreEvidence: false for a kind whose answers do not say what happened (live.class hold-only: the app
//     answered "not found" for a create that committed). A refusal from such a kind does not discharge the request.
//
// `register` defaults to the shipped register; a test passes its own to add a kind that exists only in the test.

const REGISTER = require('./create-kinds.json');

const CREATE_KIND_REFUSED = 'CREATE_KIND_REFUSED';
const own = (o, k) => Boolean(o) && Object.prototype.hasOwnProperty.call(o, k);
const refused = (message) => Object.assign(new Error(message), { code: CREATE_KIND_REFUSED });

/**
 * @param {string} kind  a clientIds key of the register, e.g. 'view'
 * @returns {boolean}
 */
function resendWhenAbsentFor(kind, register = REGISTER) {
  const entry = own(register.clientIds, kind) ? register.clientIds[kind] : null;
  return Boolean(entry && entry.liveVerified && entry.resendWhenAbsent === true);
}

/**
 * Why create-one may not send `kind`, or null when it may. The same answer decides what the journal classifier
 * (engine/journal/entry-state.js) understands: an entry of a kind create-one could not have sent is not one it reads.
 */
function kindProblem(kind, register = REGISTER) {
  if (typeof kind !== 'string' || !own(register.clientIds, kind)) return `${JSON.stringify(kind)} is not a kind the create register holds`;
  const live = register.clientIds[kind].live;
  if (live && (live.idHonoured === false || live.class === 'unique-key')) return `the platform does not honour a client id for ${kind}`;
  return null;
}

/**
 * The create policy of `kind`: { kind, resendWhenAbsent, answersAreEvidence }. Throws CREATE_KIND_REFUSED for a kind
 * create-one must not send.
 */
function createPolicyFor(kind, register = REGISTER) {
  const problem = kindProblem(kind, register);
  if (problem && !(typeof kind === 'string' && own(register.clientIds, kind))) {
    throw refused(`create-one needs a kind the create register holds; ${JSON.stringify(kind)} is not one, and nothing was sent`);
  }
  if (problem) throw refused(`${problem}, so a create of it is never recovered by its id; nothing was sent`);
  const live = register.clientIds[kind].live;
  return { kind, resendWhenAbsent: resendWhenAbsentFor(kind, register), answersAreEvidence: !(live && live.class === 'hold-only') };
}

module.exports = { resendWhenAbsentFor, createPolicyFor, kindProblem, CREATE_KIND_REFUSED };
