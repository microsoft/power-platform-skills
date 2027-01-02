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
const lockOnly = (labels) => Array.isArray(labels) && labels.length > 0 && labels.every((label) => String(label).endsWith(LOCK_REFUSED));

// How the label of a table ends that is withheld because a view or a form of it, which somebody changed, or a dashboard that shows it waits to be settled or asked about (build/writer/halt-debts.js
// holdWaitingTables). A dashboard is no part of the table: a publish by hand puts nothing of it live, so nothing is said against one.
const WAITS = 'waits to be settled';
const waitsLabel = ({ type, table, name }) => (type === 'dashboard' ? `the dashboard "${name}", which shows ${table}, ${WAITS}` : `a ${type} of ${table} ${WAITS}`);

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
  const waits = labels.filter((label) => String(label).endsWith(WAITS));
  const ended = labels.filter((label) => !waits.includes(label));
  const by = ended.join('; ') || 'a declared artifact';
  if (entry.dashboard) {
    if (!p && lockOnly(labels)) return `dashboard ${entry.dashboard}: ${by}, so ${NOT_CONFIRMED}. Its saved changes stay saved. ${RUN_AGAIN_AFTER_LOCK}`;
    return `dashboard ${entry.dashboard} was not published: ${by} did not settle after saving, and a publish of the dashboard would put that saved state live \u2014 its saved changes stay saved and unpublished; repair and rerun`;
  }
  if (!p && waits.length) {
    return `table ${entry.table} was not published: ${waits.join('; ')} (see the stop)${waits.every((label) => label.startsWith('the dashboard ')) ? '' : ', and a publish of the table, by hand too, would also put live what somebody else may have saved there'}. What was saved on the table stays saved; the build that settles it publishes the table${ended.length ? `. Also refused or of unknown outcome there: ${by}` : ''}`;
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

module.exports = { waitsLabel, RUN_AGAIN, RUN_AGAIN_AFTER_LOCK, NOT_CONFIRMED, notConfirmed, lookAt, LOCK_REFUSED, describeWithheld, describeWithheldApp, withPendingOwner };
