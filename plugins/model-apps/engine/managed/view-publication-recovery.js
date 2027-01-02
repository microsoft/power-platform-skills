'use strict';
// A declared view's, chart's, form's or dashboard's publish whose answer, or whose read after it, an EARLIER run lost (its group's publication
// 'dispatching' or 'unconfirmed' in the store) is looked at once by the next run that opens the store, before any phase that could want that
// table or dashboard published.
//
// WHY. Nothing else reads such a dispatch in time. An unchanged view never reaches the settlement that would; a form's was read only in the
// publish phase, and the app, which is not written over it, stopped the run before that, in every run; a dashboard's was read in its phase, and
// stayed withheld for the rest of that run. So a fresh run would stop on it with the words the store's opening installed ("its publish
// may have been sent and is not yet confirmed"), never knowing whether the service had in fact applied it, and a later lease of
// the same run would say "may have been sent unconfirmed" of a publish it never sent. Both read as if this run had sent it.
//
// What this does, per table scope holding such a view dispatch:
//   - one read-only confirmation pass (managed-feature-contract.js confirmUncertainPublication): the layer readers read the
//     covered groups' layers at their bound ids, and the store settles the dispatch only on a witness, a layer that publish
//     changed. Nothing is sent. A pass that throws is a pass that proved nothing (fail closed).
//   - a proved one is done: the hold the store's opening put on it ends (binding-facts.js publishHoldOf), and the run goes on. Whatever else
//     holds the table keeps holding it.
//   - for a table with one that is not proved, the run's table publisher is told the outcome (managed-scope-publisher.js `visit`), so no later
//     point of the run reads that dispatch a second time, nor does a changed view's own settlement (the pass is marked `once`): it stops
//     with the dispatch's own approval. An unproved dashboard is left to its own phase, which says it.
//   - the words: what the run says of that table names the dispatch, says this run sent no publish, and, unproved, repeats the
//     exact `publication-risk:table:<logical>/<dispatch>` approval (managed-bindings.js blockedPublication). The dispatch rides as
//     data on the halt's cause, as every refusal over an unconfirmed publish carries it, so the CLI offers it without parsing text.
//
// Only reads: the store's snapshots, its confirmation (the one write a proof makes), and the barrier the confirmation blocks on.

//
// The managed feature contract is HANDED IN (viewPublicationRecovery({ contract })), never required: the confirmation runs on the
// contract instance of the run that hands it. The Node route hands in the one process-wide instance
// (scripts/host/view-publication-recovery.js). Its `confirmUncertainPublication` is read once, as the factory is called.

const { takePorts } = require('../support/required-ports.js');
const { blockedPublication, publishHoldOf } = require('./binding-facts.js');
const { describeWithheld, describeWithheldApp } = require('../support/publication-withheld-text.js');

const UNCERTAIN = new Set(['dispatching', 'unconfirmed']);
const CONFIRMED = new Set(['confirmed']);
const PUBLICATION_UNCONFIRMED = 'managed-publication-unconfirmed';
// The labels a stored dispatch puts on its table's block, both starting with the group's own name, e.g.
//   managed view "contoso_item/Declared Items" (its publish may have been sent and is not yet confirmed; it settles when ...)
//   managed view "contoso_item/Declared Items", managed form "contoso_item/main" (its publish may have been sent and a fresh read did not prove it ended; ...)
// (managed-bindings.js openManagedContext, managed-feature-contract.js confirmUncertainPublication). Only those are replaced
// by this module's words; every other label of the table is said as before.
const DISPATCH_LABEL = '(its publish may have been sent';
const lc = (s) => String(s == null ? '' : s).toLowerCase();

// The dispatches the store holds on table `table` in one of `states` (uncertain by default): token -> { scope, groups: [{ family,
// key }] }. A token that is not a string has no approval to name; confirmUncertainPublication already refuses to settle it, so it
// is left to the label it has.
function dispatchesOn(store, table, states = UNCERTAIN) {
  const out = new Map();
  for (const unit of store.snapshot().units()) {
    const pub = !unit.invalid && unit.group && unit.group.publication;
    if (!pub || !states.has(pub.state) || !pub.scope || pub.scope.type !== 'table' || lc(pub.scope.table) !== table) continue;
    if (typeof pub.dispatchToken !== 'string' || !pub.dispatchToken) continue;
    if (!out.has(pub.dispatchToken)) out.set(pub.dispatchToken, { scope: pub.scope, state: pub.state, groups: [] });
    out.get(pub.dispatchToken).groups.push({ family: unit.family, key: unit.key });
  }
  return out;
}

// The tables to visit: each table scope a stored, usable view, chart or form group holds an uncertain publication on, once.
const TABLE_FAMILIES = new Set(['view', 'chart', 'form']);
function tablesOf(units) {
  const tables = [];
  for (const unit of units || []) {
    const pub = unit && TABLE_FAMILIES.has(unit.family) && !unit.invalid && unit.group && unit.group.publication;
    if (!pub || !UNCERTAIN.has(pub.state) || !pub.scope || pub.scope.type !== 'table' || !pub.scope.table) continue;
    if (typeof pub.dispatchToken === 'string' && pub.dispatchToken && !tables.includes(lc(pub.scope.table))) tables.push(lc(pub.scope.table));
  }
  return tables;
}

// The dashboards to look at: [{ scope, dispatchToken, key }] of each usable dashboard group that holds an uncertain publication of its own.
const dashboardsOf = (units) => (units || []).filter((unit) => unit && unit.family === 'dashboard' && !unit.invalid && unit.group && unit.group.publication)
  .map(({ key, group: { publication: { state, scope, dispatchToken } } }) => ({ state, scope, dispatchToken, key }))
  .filter(({ state, scope, dispatchToken }) => UNCERTAIN.has(state) && scope && scope.type === 'dashboard' && typeof dispatchToken === 'string' && dispatchToken);

/**
 * Visit every table scope `units` (managed-scope-publisher.js routeStored's uncertain units) hold an uncertain view publication
 * on: one confirmation pass each, then the publisher is told the outcome. Answers null when there is none, else the words.
 * @param {{ store: object, barrier: object, client: object, units: object[], publisher: { visit: Function } }} args
 */
// The recovery's `visit` over one contract: an async function closed over it (not a bound one), so the old path exports what it
// always did, an async function `visit` of arity 1 that `util.types.isAsyncFunction` recognises.
function visitOver(contract) {
  return async function visit({ store, barrier, client, units, publisher }) {
    const { confirmUncertainPublication } = contract;
    for (const { scope, dispatchToken, key } of dashboardsOf(units)) {
      let proved = false;
      try { proved = (await confirmUncertainPublication({ store, barrier, scope, client })).confirmed.some((c) => c.family === 'dashboard' && c.key === key); } catch { /* proved nothing: its phase says it */ }
      if (proved) barrier.release(publishHoldOf(dispatchToken, 'dashboard', key));
    }
    const tables = tablesOf(units);
    if (!tables.length) return null;
    const visited = new Map();
    for (const table of tables) {
      const scope = { type: 'table', table };
      const before = dispatchesOn(store, table);
      try { await confirmUncertainPublication({ store, barrier, scope, client, once: true }); } catch { /* proved nothing: what stays uncertain is said unproved */ }
      const after = dispatchesOn(store, table);
      // Proved only where every group the dispatch covered now reads confirmed under it (managed-bindings.js confirmPublished): a
      // dispatch that left the uncertain states any other way (a group gone unreadable, say) proved nothing and is said unproved.
      const confirmed = dispatchesOn(store, table, CONFIRMED);
      const settled = (token) => before.get(token).groups.every((g) => ((confirmed.get(token) || {}).groups || []).some((c) => c.family === g.family && c.key === g.key));
      const proved = [...before.keys()].filter((token) => !after.has(token) && settled(token));
      const blocked = [...after.entries(), ...[...before.entries()].filter(([token]) => !after.has(token) && !settled(token))].map(([token, d]) => ({ groups: d.groups, sent: d.state === 'unconfirmed', ...blockedPublication(d.scope, token) }));
      for (const token of proved) for (const { family, key } of before.get(token).groups) barrier.release(publishHoldOf(token, family, key));
      if (!blocked.length) continue;
      const names = [...before.values(), ...after.values()].flatMap((d) => d.groups.map((g) => `managed ${g.family} "${g.key}"`));
      const text = blocked.map((b) => `an earlier publish may still complete (dispatch ${b.dispatchToken}); no publish was sent by this attempt; ${b.remedy}`).join('; ');
      visited.set(table, { text, blocked, ownLabel: (label) => typeof label === 'string' && label.includes(DISPATCH_LABEL) && names.some((n) => label.startsWith(n)) });
      publisher.visit(table, () => { throw Object.assign(new Error(`an earlier publish of table ${table} may still complete; no publish was sent by this attempt; ${blocked[0].remedy}`), { code: PUBLICATION_UNCONFIRMED, dispatchToken: blocked[0].dispatchToken, approval: blocked[0].approval, remedy: blocked[0].remedy, sent: blocked[0].sent }); });
    }
    return visited.size ? words(visited) : null;
  };
}

// The words for what the visit settled, in place of the generic ones for the visited tables only.
function words(visited) {
  const of = (table) => visited.get(lc(table));
  // A barrier entry for one table (withheld()): its own line, then whatever else withholds it said as before.
  function withheld(entry) {
    const v = entry && !entry.dashboard ? of(entry.table) : null;
    if (!v) return describeWithheld(entry);
    const rest = (entry.blockedBy || []).filter((l) => !v.ownLabel(l));
    const line = `table ${entry.table} was not published: ${v.text}`;
    const live = Array.isArray(entry.pending) && entry.pending.some((p) => p.live);
    if (!rest.length && !live) return line;
    // `pending` is not enumerable on a barrier entry: it is handed on as it is.
    return `${line}; also ${describeWithheld(Object.defineProperty({ ...entry, blockedBy: rest }, 'pending', { value: entry.pending }))}`;
  }
  // A refused app write (checkAppWrite's verdict).
  function app(verdict) {
    const mine = (verdict.tables || []).filter((t) => of(t));
    if (!mine.length) return describeWithheldApp(verdict);
    const why = verdict.unknownHoldings ? `the forms the app holds could not be read, so it may hold a form of ${mine.join(', ')}` : `the app holds, or this write of it adds, a form of ${mine.join(', ')}`;
    const line = `the app was not written or published: ${why}, whose publish is withheld: ${mine.map((t) => `table ${t}: ${of(t).text}`).join('; ')}`;
    const labels = (verdict.blockedBy || []).filter((l) => !mine.some((t) => of(t).ownLabel(l)));
    const others = (verdict.tables || []).filter((t) => !mine.includes(t));
    const pending = Array.isArray(verdict.pending) && verdict.pending.length;
    if (!labels.length && !others.length && !(verdict.dashboards || []).length && !pending) return line;
    const rest = Object.defineProperty({ ...verdict, tables: others.length ? others : mine, blockedBy: labels }, 'pending', { value: verdict.pending });
    return `${line}. ${describeWithheldApp(rest)}`;
  }
  // The finding of a routed table that ended this run unpaid.
  const says = (table) => (of(table) ? `table ${lc(table)}: ${of(table).text}` : null);
  // What the halt carries as its cause: the first blocked dispatch as the fields every such refusal carries (the CLI offers that
  // one approval; each table's words name its own), and (not enumerable) this run's words for a withheld table, for the CLI's own
  // warnings.
  function cause() {
    const blocked = [...visited.values()].flatMap((v) => v.blocked);
    const first = blocked[0];
    const err = Object.assign(new Error('an earlier publish may still complete; no publish was sent by this attempt'),
      { code: PUBLICATION_UNCONFIRMED, dispatchToken: first.dispatchToken, approval: first.approval, remedy: first.remedy, sent: first.sent });
    return Object.defineProperty(err, 'withheldText', { value: withheld });
  }
  return Object.freeze({ withheld, app, says, cause });
}

/**
 * The recovery over the run's managed feature contract.
 * @param {{ contract: { confirmUncertainPublication: Function } }} ports  the run's contract instance; refused (PORT_MISSING) when absent
 * @returns {{ visit: (args: object) => Promise<object|null> }}
 */
function viewPublicationRecovery(ports) {
  const { contract } = takePorts('viewPublicationRecovery', ports, { contract: ['confirmUncertainPublication'] });
  return Object.freeze({ visit: visitOver(contract) });
}

module.exports = { viewPublicationRecovery };
