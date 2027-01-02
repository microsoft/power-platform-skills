'use strict';
// unseen-publication.js - the covered groups of a publish of which nothing says whether their saved row is the published one. An account can be answered the published
// captions of a form in one language and the saved ones in another (formxml-layers.js agreeWhereBothAnswer), and then only the folder's record tells. What a release up to
// 2.32.0 recorded does not: nothing, or a hash that leaves out the languages which were not answered just then. Neither is evidence, that the row is live or that somebody
// changed it. Evidence is a read that can compare the layers, or the maker's word. Loaded only for a publish that meets such a group or has a record to bring up to date.
const { authorizeFlag } = require('../contract/cli-failure.js');
const { intentSha256 } = require('../contract/declared-reconcile.js');

/**
 * Brings the records of `covered` (publishManagedScope's reads) up to date (store.recordLive), or stops the publish:
 *   liveSha256   both layers were seen alike: the row is recorded, and later runs go by it;
 *   unrecorded   nothing says anything of the row. Every such group of the scope is named in one stop, with one approval, `publication-unseen:<scope>/<digits>.<digits>`:
 *                the digits of each of them, over its id and its saved row as read. An approval is judged group by group, as which of them can be compared changes from
 *                read to read: one that was approved and is unchanged is recorded, and published along, whoever else is asked about; one saved since has other digits.
 * A group somebody is seen to have changed is the caller's stop, which comes first. `approvals()`: the publication approvals the maker gave (a Set), if any.
 * Answers whether an approval was recorded: the caller then reads the scope again, so that nothing is written between its last reading and the publish.
 */
function settleUnseen({ store, gate, scope, want, covered, approvals, names, stop }) {
  const record = (list, of) => { if (list.length) store.recordLive(list.map((o) => ({ family: o.family, key: o.key, generation: o.group.generation, savedSha256: of(o) }))); };
  record(covered.filter((o) => o.safe && o.liveSha256 !== undefined), (o) => o.liveSha256);
  const unseen = covered.filter((o) => o.unrecorded);
  if (!unseen.length) return false;
  const prefix = `publication-unseen:${want}/`;
  const digitsOf = (o) => intentSha256([String(o.group.root.id).toLowerCase(), o.rowSha256]).slice(0, 16);
  const given = new Set([...((typeof approvals === 'function' && approvals()) || [])].filter((key) => key.startsWith(prefix)).flatMap((key) => key.slice(prefix.length).split('.')));
  const approved = unseen.filter((o) => given.has(digitsOf(o)));
  record(approved, (o) => o.rowSha256);
  if (covered.some((o) => !o.safe && !o.unrecorded)) { for (const o of unseen) o.safe = true; return false; } // not sent: the caller stops over the changed one
  const asked = unseen.filter((o) => !approved.includes(o));
  if (!asked.length) return true;
  const approval = `${prefix}${asked.map(digitsOf).sort().join('.')}`;
  const [it, form] = asked.length > 1 ? ['them', 'these forms'] : ['it', 'this form'];
  gate.blockScope(scope, `${names(asked)} (neither this account nor this folder can tell what is published on ${it})`);
  throw stop(`this account is not shown what is published on ${names(asked)}, and this folder has no record that says it (an earlier release of this plugin bound ${it}). Nobody is said to have changed anything, but the publish of its ${want.replace(':', ' ')} puts every saved form of the table live, so it was not sent. Look at ${form} in the maker first. If what is saved there may go live, run the build again with ${authorizeFlag(approval)}: it is published along and recorded, and not asked again. Without it the build goes on by itself once Dataverse answers the published captions in a language it can compare`);
}

module.exports = { settleUnseen };
