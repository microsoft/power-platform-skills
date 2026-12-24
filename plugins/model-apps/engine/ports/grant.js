'use strict';
// The `grant` port: which rights the host's grant gives this invocation over one app. The host binds the answer to the pinned
// credential binding and the target; the engine binds the version into the approval, and checks it again at dispatch.
//
// rightsFor({ app }) -> { rights: [name, ...], version } | null (no grant). `rights` are unique, non-empty names; `version` is an
// opaque non-empty string that changes whenever the rights do. An additive grant is never delete authority: what a right means
// is the engine's to decide, not the host's. A rejection is "unknown", never "no grant".

const { PORT_PROBLEMS, problem, portObject, takeMethod, ownData, ownArray, nonEmptyText, taking, takingPort } = require('./shape.js');

/**
 * @typedef {{ rightsFor(request: { app: string }): Promise<GrantAnswer> }} GrantPort
 * @typedef {{ rights: ReadonlyArray<string>, version: string } | null} GrantAnswer null: no grant
 *
 * This implementation's limits: at most MAX_RIGHTS rights; each right and the version are opaque non-empty strings, compared
 * exactly (a right is never folded or parsed).
 */

// More rights than any grant could name: a bound on what the checker walks.
const MAX_RIGHTS = 256;

/**
 * Take a `grant` port: `rightsFor` read once and bound. Calls nothing.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<GrantPort> | null }>}
 */
function takeGrant(port) {
  return takingPort('grant', (problems) => {
    if (!portObject(port, 'grant', problems)) return null;
    return Object.freeze({ rightsFor: takeMethod(port, 'rightsFor', 'grant', problems) });
  });
}

/** Check a `grant` port's shape. */
const checkGrant = (port) => takeGrant(port).problems;

/**
 * Take what `rightsFor()` resolved with: null (no grant, answered as value null with no problem) or the rights, copied.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<NonNullable<GrantAnswer>> | null }>}
 */
function takeGrantAnswer(value) {
  return taking('grant', (problems) => {
    if (value === null) return null;
    const fields = ownData(value, 'grant', problems, { allowed: ['rights', 'version'], required: ['rights', 'version'] });
    if (!fields) return null;
    if ('version' in fields && !nonEmptyText(fields.version)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'grant.version'));
    const rights = 'rights' in fields ? ownArray(fields.rights, 'grant.rights', problems, { max: MAX_RIGHTS }) : null;
    if (!rights) return null;
    const seen = new Set();
    rights.forEach((right, i) => {
      if (!nonEmptyText(right)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `grant.rights[${i}]`));
      else if (seen.has(right)) problems.push(problem(PORT_PROBLEMS.DUPLICATE, `grant.rights[${i}]`));
      seen.add(right);
    });
    return Object.freeze({ rights: Object.freeze(rights), version: fields.version });
  });
}

/** Check what `rightsFor()` resolved with. */
const checkGrantAnswer = (value) => takeGrantAnswer(value).problems;

module.exports = { MAX_RIGHTS, checkGrant, takeGrant, checkGrantAnswer, takeGrantAnswer };
