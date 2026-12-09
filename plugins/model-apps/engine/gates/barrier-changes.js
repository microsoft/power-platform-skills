'use strict';

// The publication barrier's record of its own changes (scripts/host/publication-barrier.js).
//
// A bound explicit gate asks the barrier to `watch` it, and then keeps the count of the barrier's changes in a number of
// its own: when it compares that count, no barrier code runs and nothing can re-enter. A change is counted inside the
// method that makes it — never by wrapping the methods, so they stay the very functions the barrier defines, with their
// own names and arities — and is told once per outermost call that changed something: a hold that also registers its ids
// is one change; a release of a hold that is not there, or a block a table already has under that label, is none.
//
// A change is told twice: `tell('changing')` when the outermost call first changes something, `tell('changed')` when it
// returns. Between the two the barrier is half changed (a hold has registered its ids, not yet its tables) and code that
// is not the barrier's can still run inside it — an id's toString, a scope list's iterator — and start a send. A gate
// told only at the return would decide that send on a count that has not moved; told 'changing', it refuses to decide
// until 'changed' (engine/gates/leave-loop.js UNSETTLED). The watchers are told one after another, and a gate may bind in
// the middle of a change, so a tell alone can come too late: an earlier watcher's callback runs before a later one is
// told, and a watcher added during a change hears only its end. `watch` therefore answers the one cell a gate reads
// itself — `open`, set before any watcher is told and cleared before 'changed' is — the same cell for every watcher.

/** The tally: `changing(run)` runs one barrier method, `changed()` marks it as having changed something, `watch(tell)`. */
function createChangeTally() {
  const watchers = [];
  let depth = 0;
  let dirty = false;
  const cell = Object.freeze({ get open() { return dirty; } });
  const tellAll = (what) => { for (const tell of watchers) tell(what); };
  function changing(run) {
    depth += 1;
    try {
      return run();
    } finally {
      depth -= 1;
      if (depth === 0 && dirty) {
        dirty = false;
        tellAll('changed');
      }
    }
  }
  function changed() {
    if (dirty) return;
    dirty = true;
    tellAll('changing');
  }
  function watch(tell) {
    if (typeof tell !== 'function') throw new TypeError('watch: a function to tell is required');
    watchers.push(tell);
    return cell;
  }
  return { changing, changed, watch };
}

/**
 * Add `label` to the entry `map` keeps for `key`, making it with `make()` when there is none (a block, a route, a blocked
 * dashboard: { blockedBy: [label], ... }). Answers whether anything was added.
 */
function addLabelled(map, key, make, label) {
  let entry = map.get(key);
  const made = !entry;
  if (made) {
    entry = make();
    map.set(key, entry);
  }
  if (label && !entry.blockedBy.includes(label)) {
    entry.blockedBy.push(label);
    return true;
  }
  return made;
}

/** Add `tables` and `dashboards` to the sets of `entry` ({ tables: Set, dashboards: Set }); answers whether either grew. */
function addScopes(entry, tables, dashboards) {
  const size = entry.tables.size + entry.dashboards.size;
  for (const t of tables) entry.tables.add(t);
  for (const d of dashboards) entry.dashboards.add(d);
  return entry.tables.size + entry.dashboards.size !== size;
}

/**
 * The cuts one explicit port (publishScreen()) decided, kept by the barrier and keyed by the very request it was shown.
 * `evidenced(screened, req)` is the port's form of a screen answer: the 204 of a publish of nothing names its `cut` - the
 * names withheld from that publish, read from the barrier's own state - and `of`, the request; every other answer is
 * returned as it is. That envelope is ordinary data, and a screen wrapping this one can write it whole, so it is not the
 * evidence: the barrier also RECORDS the cut here, privately, and `cutFor(req)` - the port member a gate keeps when it
 * binds, never read from an answer - hands that record over once (a second read answers null). A gate renders the 204 only
 * when the record for its own copy is that copy's whole target set (engine/gates/leave-loop.js): a cut the barrier never
 * decided for that request has no record, and is refused. The ambient route never sees this form: gateRequest and
 * permitted hand on `answer` alone, and record nothing.
 */
function createCutRecord() {
  const issued = new WeakMap();
  function evidenced(screened, req) {
    if (!screened.answer || !screened.hit) return screened;
    if (req !== null && typeof req === 'object') issued.set(req, Object.freeze([...screened.hit]));
    return { answer: screened.answer, cut: screened.hit, of: req };
  }
  function cutFor(req) {
    if (req === null || typeof req !== 'object' || !issued.has(req)) return null;
    const cut = issued.get(req);
    issued.delete(req);
    return cut;
  }
  return { evidenced, cutFor };
}

module.exports = { createChangeTally, addLabelled, addScopes, createCutRecord };
