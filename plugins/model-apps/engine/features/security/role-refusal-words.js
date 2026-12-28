'use strict';

// Plain words for the SDK's refusal to author a persona's security role, so a maker whose build stops on a role reads what
// happened and what to do - not the SDK's wording, which speaks of markers and identities.
//
// The SDK reuses a same-name role only when it is the SDK's own and nobody else touched it; otherwise createPersonaRole refuses
// before it writes anything, with an InvalidArgumentError (code INVALID_ARGUMENT, no HTTP status: no request was sent) worded:
//   "A role named '<name>' already exists in this business unit and was not created by the SDK; refusing to modify or assign it. Choose a different persona/role name."
//   "A role named '<name>' in this business unit carries the SDK marker but was created by another identity; refusing to modify or assign it. Delete or rename that role, or run as the identity that created it."
//   "A role named '<name>' in this business unit carries the SDK marker but was last modified by another identity; refusing to modify or assign it. Check the role and its members, then delete or rename it."
// The bundle vendored today words the first two; the newer one adds the third (a rebuild after an administrator edited the
// role now stops). A role that changed between the SDK's read and its write answers VERSION_CONFLICT (HTTP 412).
// Words count only on the SDK's own refusal, the same rule teardown keeps (engine/teardown/delete-outcomes.js): a 403 or a 500
// whose text happens to quote them is not that refusal, and keeps the SDK's message. "last modified" is tested before "created"
// because both name "another identity".
const KEEP = 'so the build will not change the role or give it to anyone';
const WORDED = Object.freeze([
  [/last modified by another identity/i, (n) => `someone else (an administrator, say) changed security role "${n}" after this tooling made it, ${KEEP}: check the role and who holds it, then delete or rename it, and run the build again`],
  [/created by another identity/i, (n) => `security role "${n}" was made by another sign-in, ${KEEP}: delete or rename that role, or run the build signed in as whoever made it`],
  [/was not created by the SDK|lacks the SDK marker/i, (n) => `a security role named "${n}" already exists and this tooling did not make it, ${KEEP}: give the persona another name in the spec, or remove that role by hand`],
]);

const statusOf = (e) => (e.statusCode != null ? e.statusCode : e.status);

/** The plain words for a role refusal anywhere on err's cause chain, or null when err is not one (the caller keeps the SDK's message). */
function roleRefusalWords(roleName, err) {
  const seen = [];
  for (let e = err; e && typeof e === 'object' && seen.length < 6 && !seen.includes(e); e = e.cause) {
    seen.push(e);
    if (e.code === 'VERSION_CONFLICT') return `security role "${roleName}" changed on the server while the build was updating it, so the build stopped rather than overwrite that change: check the role, then run the build again`;
    if (e.code !== 'INVALID_ARGUMENT' || ![undefined, null, 0].includes(statusOf(e))) continue;
    const hit = WORDED.find(([re]) => re.test(String(e.message || '')));
    if (hit) return hit[1](roleName);
  }
  return null;
}

// A build never makes a role `roleGrants` names, so no approval helps when that role is gone.
const NOT_REMADE = 'If the role was deleted, restore it first or name another role: a build does not make a role that roleGrants names, and an approval cannot replace it.';

module.exports = { NOT_REMADE, roleRefusalWords };
