'use strict';
// A declared view's table publish whose answer an EARLIER run lost (its group's publication 'dispatching' or 'unconfirmed' in the
// store) is looked at once by the next run that opens the store, before any phase that could want that table published.
//
// WHY. Nothing else reads such a dispatch for a view: the forms phase confirms only form tables, and an unchanged view never
// reaches the settlement that would. So a fresh run would stop on it with the words the store's opening installed ("its publish
// may have been sent and is not yet confirmed"), never knowing whether the service had in fact applied it, and a later lease of
// the same run would say "may have been sent unconfirmed" of a publish it never sent. Both read as if this run had sent it.
//
// What this does, per table scope holding such a view dispatch:
//   - one read-only confirmation pass (managed-feature-contract.js confirmUncertainPublication): the layer readers read the
//     covered groups' layers at their bound ids, and the store settles the dispatch only on a witness, a layer that publish
//     changed. Nothing is sent. A pass that throws is a pass that proved nothing (fail closed).
//   - the run's table publisher is told the table's outcome (managed-scope-publisher.js `visit`), so no later point of the run
//     reads that dispatch a second time, nor does a changed view's own settlement (the pass is marked `once`): a proved table is
//     withheld for the rest of the run (the store's opening quarantined it, and that quarantine is never lifted mid-run); an
//     unproved one stops with the dispatch's own approval.
//   - the words: what the run says of that table names the dispatch, says this run sent no publish, and, unproved, repeats the
//     exact `publication-risk:table:<logical>/<dispatch>` approval (managed-bindings.js blockedPublication). The dispatch rides as
//     data on the halt's cause, as every refusal over an unconfirmed publish carries it, so the CLI offers it without parsing text.
//
// Only reads: the store's snapshots, its confirmation (the one write a proof makes), and the barrier the confirmation blocks on.

//
// The managed feature contract is HANDED IN (viewPublicationRecovery({ contract })), never required: the confirmation runs on the
// contract instance of the run that hands it. The Node route hands in the one process-wide instance
// (scripts/lib/view-publication-recovery.js). Its `confirmUncertainPublication` is read once, as the factory is called.

const { takePorts } = require('../support/required-ports.js');
const { blockedPublication } = require('./binding-facts.js');
const { describeWithheld, describeWithheldApp } = require('../support/publication-withheld-text.js');

const UNCERTAIN = new Set(['dispatching', 'unconfirmed']);
const CONFIRMED = new Set(['confirmed']);
const PUBLICATION_UNCONFIRMED = 'managed-publication-unconfirmed';
// The labels a stored dispatch puts on its table's block, both starting with the group's own name, e.g.
//   managed view "contoso_item/Declared Items" (its publish may have been sent and is not yet confirmed; it settles when …)
//   managed view "contoso_item/Declared Items", managed form "contoso_item/main" (its publish may have been sent and a fresh read did not prove it ended; …)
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

// The tables to visit: each table scope a stored, usable view group holds an uncertain publication on, once.
function tablesOf(units) {
  const tables = [];
  for (const unit of units || []) {
    const pub = unit && unit.family === 'view' && !unit.invalid && unit.group && unit.group.publication;
    if (!pub || !UNCERTAIN.has(pub.state) || !pub.scope || pub.scope.type !== 'table' || !pub.scope.table) continue;
    if (typeof pub.dispatchToken === 'string' && pub.dispatchToken && !tables.includes(lc(pub.scope.table))) tables.push(lc(pub.scope.table));
  }
  return tables;
}

/**
 * Visit every table scope `units` (managed-scope-publisher.js routeStored's uncertain units) hold an uncertain view publication
 * on: one confirmation pass each, then the publisher is told the outcome. Answers null when there is none, else the words.
 * @param {{ store: object, barrier: object, client: object, units: object[], publisher: { visit: Function } }} args
 */
async function visit({ confirmUncertainPublication }, { store, barrier, client, units, publisher }) {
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
    const names = [...before.values(), ...after.values()].flatMap((d) => d.groups.map((g) => `managed ${g.family} "${g.key}"`));
    const text = blocked.length
      ? blocked.map((b) => `an earlier publish may still complete (dispatch ${b.dispatchToken}); no publish was sent by this attempt; ${b.remedy}`).join('; ')
      : `previous publish verified (dispatch ${proved.join(', ')}); no publish sent here; rerun for withheld work`;
    visited.set(table, { text, blocked, ownLabel: (label) => typeof label === 'string' && label.includes(DISPATCH_LABEL) && names.some((n) => label.startsWith(n)) });
    publisher.visit(table, blocked.length
      ? () => { throw Object.assign(new Error(`an earlier publish of table ${table} may still complete; no publish was sent by this attempt; ${blocked[0].remedy}`), { code: PUBLICATION_UNCONFIRMED, dispatchToken: blocked[0].dispatchToken, approval: blocked[0].approval, remedy: blocked[0].remedy, sent: blocked[0].sent }); }
      : () => ({ withheld: true }));
  }
  return words(visited);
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
    const err = Object.assign(new Error(blocked.length ? 'an earlier publish may still complete; no publish was sent by this attempt' : 'a previous publish was verified; no publish was sent by this attempt'),
      { code: blocked.length ? PUBLICATION_UNCONFIRMED : 'publication-withheld' },
      first ? { dispatchToken: first.dispatchToken, approval: first.approval, remedy: first.remedy, sent: first.sent } : {});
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
  // The old path (scripts/lib/view-publication-recovery.js) exports this as it is, and its released shape was an async function
  // declaration: arity 1, named `visit`, not constructible, tagged AsyncFunction. The module's own async `visit` bound to the
  // captured contract keeps every one of those (a bound function takes its target's prototype, so its tag, and refuses `new` as
  // its target does), adds no frame and no turn to the promise the caller awaits; only its name is restored.
  return Object.freeze({ visit: Object.defineProperty(visit.bind(null, contract), 'name', { value: 'visit' }) });
}

module.exports = { viewPublicationRecovery };
