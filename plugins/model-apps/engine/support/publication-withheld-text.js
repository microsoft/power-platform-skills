'use strict';
// The words a build prints for what the publication barrier (publication-barrier.js) withheld. Pure: each takes the plain
// entry or verdict the barrier answers and returns text; nothing here decides what is withheld.

// What the maker does after a publish the customization lock refused (another customization - a solution import or another publish - was
// running): the one instruction every stop on such a publish ends with, proved by busy-publish-rerun.test.js.
// The same instruction for a stop another cause made, once it is gone; what the run does then follows it.
const RUN_AGAIN = 'Once the cause is cleared, run the same command again';
const RUN_AGAIN_AFTER_LOCK = 'When the other customization has finished, run the same command again: it publishes that and goes on with the rest of the build.';
// What is said of the published copy when the answer to a publish is no proof that nothing of it was applied - the customization lock's 429 included, which
// can come after the publish ran (transport/governed-answer.js, the rule) - and what the maker looks at.
const notConfirmed = (what) => `whether ${what} was published is not confirmed`;
const NOT_CONFIRMED = notConfirmed('it');
const lookAt = (what) => `Look in Power Apps whether ${what} is published.`;
// How the label of a scope blocked by such a refusal ends (dashboard-plain-publication.js), so that the lines below say that instruction and
// not that something is to be repaired. It chooses words only: what is withheld was decided when the scope was blocked.
const LOCK_REFUSED = '(its publish was refused by the customization lock, HTTP 429, and was not sent again)';
// How the label of a table ends that holds another maker's unpublished change (build/writer/others-work.js). Nothing of this run ended there, and the stop itself names each
// change and the ways on, so the line says only that.
const OTHERS_CHANGE = '(another account saved a change to it and did not publish it)';
// The same of a form or dashboard that has unpublished changes, whoever saved them (build/writer/unpublished-forms.js).
const UNPUBLISHED_CHANGE = '(it has unpublished changes)';
const endsWithAny = (labels, ends) => labels.length > 0 && labels.every((label) => ends.some((end) => String(label).endsWith(end)));
const lockOnly = (labels) => Array.isArray(labels) && labels.length > 0 && labels.every((label) => String(label).endsWith(LOCK_REFUSED));

/**
 * The line a build reports for one withheld table or dashboard (an entry of `withheld()`). A change the store keeps pending (a table's
 * `pending`) is unfinished, not ended after saving, so it is said as the app's halt says it (describePendingApp) and never among the
 * labels that ended refused or unknown; one whose hold has ended (not `live`) no longer withholds the table and is not named.
 */
function describeWithheld(entry) {
  const pending = Array.isArray(entry.pending) ? entry.pending : [];
  const live = pending.filter((p) => p.live);
  const labels = (entry.blockedBy || []).filter((l) => !pending.some((p) => p.label === l));
  const p = live.length ? unfinished(live) : null;
  if (p && !labels.length) return `table ${entry.table} was not published because ${p.owners} still ${p.has}; keep your saved work, finish or recover ${p.that} and run the build again`;
  if (!p && !entry.dashboard && endsWithAny(labels, [OTHERS_CHANGE])) return `table ${entry.table} was not published: it holds what another account saved and did not publish`;
  if (!p && endsWithAny(labels, [OTHERS_CHANGE, UNPUBLISHED_CHANGE])) return `${entry.dashboard ? `dashboard ${entry.dashboard}` : `table ${entry.table}`} was not published: it has unpublished changes`;
  const by = labels.join('; ') || 'a declared artifact';
  if (entry.dashboard) {
    if (!p && lockOnly(labels)) return `dashboard ${entry.dashboard}: ${by}, so ${NOT_CONFIRMED}. Its saved changes stay saved. ${RUN_AGAIN_AFTER_LOCK}`;
    return `dashboard ${entry.dashboard} was not published: ${by} did not settle after saving, and a publish of the dashboard would put that saved state live \u2014 its saved changes stay saved and unpublished; repair and rerun`;
  }
  const line = `table ${entry.table} was not published: ${by} ended refused or unknown after saving, and a publish of the table would put that saved state live \u2014 its saved changes stay saved and unpublished; repair and rerun`;
  return p ? `${line}; ${p.owners} also still ${p.has}, so finish or recover ${p.that} too` : line;
}

/** The message of the halt a build raises for an app write checkAppWrite refused (a verdict with ok: false). */
function describeWithheldApp(verdict) {
  if (Array.isArray(verdict.pending) && verdict.pending.length) return describePendingApp(verdict);
  const names = [...(verdict.tables || []), ...(verdict.dashboards || []).map((d) => `dashboard ${d}`)];
  const tables = names.join(', ');
  const by = (verdict.blockedBy || []).join('; ') || 'a declared artifact';
  const why = verdict.unknownHoldings
    ? `the forms the app holds could not be read, so it may hold a form of ${tables}`
    : `the app holds, or this write of it adds, a form of ${tables}`;
  if (lockOnly(verdict.blockedBy)) {
    return `the app was not written or published: it goes live only after ${by}. Everything saved stays saved. The app is not published, and ${notConfirmed('that dashboard')}. ${RUN_AGAIN_AFTER_LOCK}`;
  }
  return `the app was not written or published: ${why}, whose publish is withheld because ${by} ended refused or unknown after saving. An app publish puts the saved changes of the forms it holds live ahead of their table's publish, which would leave them unpublished for good. Everything saved stays saved${/may have been applied/.test(by) ? '' : ' and unpublished'}; repair and rerun`;
}

// Which pending store attempt a barrier hold stands for: the coverage protocol (managed-feature-contract.js publishManagedScope) puts
// it on the scopes it hands `hold`, and the barrier keeps it on that hold for these words only. It is never parsed back out of text
// and decides nothing. A registered symbol: the barrier names it by the same key, and a second copy (a bundle) reads what one wrote.
const PENDING_OWNER = Symbol.for('model-apps.publication.pending-owner');

/** `scopes` again (a copy), carrying the pending attempt `{ family, key }` the hold placed with them is for. */
function withPendingOwner(scopes, { family, key }) {
  return Object.defineProperty([...(scopes || [])], PENDING_OWNER, { value: Object.freeze({ family, key }) });
}

// An app write refused while the only thing withholding the tables it may put live is a change the store still keeps pending
// (checkAppWrite's `pending`, read from those holds): that change is unfinished rather than failed, so the maker is told to finish or
// recover it, and nothing here claims the change saved anything or that the build's earlier writes did not run. Plain ASCII quotes
// around the key, like the hold labels' (theirs are double).
function describePendingApp(verdict) {
  const tables = (verdict.tables || []).join(', ');
  const one = (verdict.tables || []).length === 1;
  const p = unfinished(verdict.pending);
  const why = verdict.unknownHoldings ? `its holdings could not be read and may include ${tables}` : `the app holds or would add a form of ${tables}`;
  return `This app write was not sent: ${why}. ${one ? 'Table' : 'Tables'} ${tables} ${one ? 'was' : 'were'} not published because ${p.owners} still ${p.has}. Keep your saved work; finish or recover ${p.that} and run the build again.`;
}

// The pending attempts that withhold a table, as both lines name them.
function unfinished(pending) {
  const single = pending.length === 1;
  return { owners: pending.map((o) => `managed ${o.family} '${o.key}'`).join(', '), has: single ? 'has an unfinished change' : 'have unfinished changes', that: single ? 'that change' : 'those changes' };
}

// The stops that say what somebody saved and did not publish (build/writer/others-work.js). What they leave saved is somebody's, so the clean-up after one does not advise to publish it.
const UNPUBLISHED_WORK_STOPS = Object.freeze(['unpublished-form-changes', 'others-unpublished-work', 'unpublished-changes-unread']);

module.exports = { OTHERS_CHANGE, UNPUBLISHED_CHANGE, UNPUBLISHED_WORK_STOPS, RUN_AGAIN, RUN_AGAIN_AFTER_LOCK, NOT_CONFIRMED, notConfirmed, lookAt, LOCK_REFUSED, describeWithheld, describeWithheldApp, withPendingOwner };
