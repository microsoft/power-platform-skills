'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// Views: each declared view's content, the view groups the build assigns rows to, and the view a subgrid resolves.
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { odataLit } = require('../contract/odata.js');
const { hasMoreOf } = require('../support/query-completeness.js');
const { hasLabelUses, resolveViewFilterLabels, describeProblem } = require('../features/tables/filter-labels.js');
const { isDeclaredView, declaredViewKey } = require('../managed/view-reconcile.js');
const { normalizeGuid } = require('../contract/declared-reconcile.js');
const { declaredViewGroups, createOwnerLedger, viewCandidates, matchDistinctRows } = require('../features/views/assignment.js');
const { expectedViewFetchParts, parseFetchXml, conditionMatches, orderMatches, formatCondition, formatOrder, layoutColumnNames, specViewColumnNames } = require('./view-xml.js');

/**
 * Views: each declared view's content, the view groups the build assigns rows to, and the view a subgrid resolves.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerViews(ctx) {
  const { spec, read, opts, plan, readChoices, viewGuid, keyedNamesake, viewIdentity, recordedOf } = ctx;
  // The content checks of one view against one savedquery row: the column, filter and sort checks the ordinary route reports, in
  // that order, as { kind, present, detail, unknown }. `unknown` marks a failure that is only that the content could not be read,
  // or that a label's options could not be (the deployed value may be the one the failed read would have named) - no contradiction
  // of the declaration. The distinct-row proof of a same-named group (below) takes a row as possible for a declaration when no check
  // fails other than unknowingly. A declaration's labels and expectations are prepared once a pass (by its position in views[]), and
  // a row's fetchxml is parsed once, so a group's graph costs no request per edge and choice metadata stays one read per table.
  const viewExpectations = new Map();
  const expectationsOf = (v, ordinal) => {
    if (!viewExpectations.has(ordinal)) {
      viewExpectations.set(ordinal, (async () => {
        const labels = readChoices && hasLabelUses(spec, v) ? await resolveViewFilterLabels(spec, [v], { read: readChoices }) : null;
        return { labels, expected: expectedViewFetchParts(spec, v, labels) };
      })());
    }
    return viewExpectations.get(ordinal);
  };
  const parsedFetch = new WeakMap();
  const fetchOf = (row) => {
    if (!parsedFetch.has(row)) parsedFetch.set(row, parseFetchXml(row.fetchxml));
    return parsedFetch.get(row);
  };
  const viewContentChecks = async (v, ordinal, row) => {
    const out = [];
    const push = (kind, present, detail, unknown = false) => out.push({ kind, present: !!present, detail, unknown });
    const specCols = specViewColumnNames(v);
    if (row.layoutxml && specCols.length) {
      // Deployed column set from the saved view's layoutxml (<cell name="..."/> per column). We require
      // spec columns subset-of deployed columns (NOT set-equality): a deployed EXTRA column (default-view
      // enrichment, or a maker's manual add) is fine; a MISSING spec column is the divergence we flag.
      const deployed = new Set(layoutColumnNames(row.layoutxml));
      const missingCols = specCols.filter((c) => !deployed.has(c));
      push('view-columns', missingCols.length === 0, missingCols.length ? `missing column(s): ${missingCols.join(', ')}` : '');
    }
    if (!Object.prototype.hasOwnProperty.call(row, 'fetchxml')) return out;
    const { labels, expected } = await expectationsOf(v, ordinal);
    // A label no option answers to cannot be proven deployed - and a deployed value equal to the label's own
    // text is the very defect - so it is reported by name, with the labels that are valid, instead.
    const unresolved = labels ? labels.problems : [];
    // A label whose option metadata could not be READ is not resolved either: what the expectation below holds
    // for it is only the build's fallback (the spec's numbering, or the label as written), which a deployed
    // value from the environment may rightly differ from. Where a different value is deployed, that is reported
    // as UNRESOLVED, with the reason - never as a missing filter, which would call a correct view wrong because
    // a read failed. Where the fallback IS deployed, it was right, and it verifies; and where the view carries
    // no condition on the attribute at all, the filter is missing, and is reported as missing.
    // Keyed `<attribute>|<value>` - the identity a deployed condition is compared by.
    const guesses = new Map((labels ? labels.inconclusive : []).map((p) => [`${p.attr}|${p.assumed}`, p]));
    // Dataverse stores savedquery.fetchxml as the authoritative query content for a system view, so
    // the verifier proves the DEPLOYED predicates/orders rather than trusting the build's intended
    // view definition. Subset semantics are deliberate: Dataverse may add platform-owned predicates
    // that the App Spec never authored, and those must not block a good app.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/savedquery
    if (!row.fetchxml && (expected.conditions.length || expected.orders.length || unresolved.length)) {
      if (expected.conditions.length || unresolved.length) push('view-filters', false, [...unresolved.map(describeProblem), ...(expected.conditions.length ? ['could not read deployed savedquery.fetchxml to prove authored filters'] : [])].join(' | '), unresolved.length === 0);
      if (expected.orders.length) push('view-sort', false, 'could not read deployed savedquery.fetchxml to prove authored sort', true);
      return out;
    }
    const actual = fetchOf(row);
    if (expected.conditions.length || unresolved.length) {
      const absent = expected.conditions.filter((want) => !actual.conditions.some((got) => conditionMatches(want, got)));
      // An absent condition is only UNRESOLVED where the view carries SOME condition on that attribute with that
      // operator - a value that may be the one the failed read would have named. A view with no such condition
      // at all is missing the filter, whatever the options are, and says so.
      const unresolvable = (c) => guesses.has(`${c.attribute}|${c.value}`)
        && actual.conditions.some((got) => got.attribute === c.attribute && got.operator === c.operator);
      const guessed = absent.filter(unresolvable);
      const missing = absent.filter((c) => !unresolvable(c));
      const notes = [
        ...unresolved.map(describeProblem),
        ...[...new Set(guessed.map((c) => guesses.get(`${c.attribute}|${c.value}`)))].map(describeProblem),
        ...(missing.length ? [`missing filter(s): ${missing.map(formatCondition).join('; ')}`] : []),
      ];
      push('view-filters', notes.length === 0, notes.join(' | '), unresolved.length === 0 && missing.length === 0);
    }
    if (expected.orders.length) {
      // Sort PRECEDENCE is the whole point of a sort, so membership is not enough: a deployed
      // `[name asc, createdon desc]` would satisfy an authored `[createdon desc, name asc]` under a
      // per-order `some(...)`, even though the two views return rows in different orders.
      //
      // Authored orders must therefore appear as an ordered SUBSEQUENCE of the deployed ones.
      // Extra platform-owned orders are still tolerated (same subset rule as the filters above),
      // but the authored ones may not be reordered relative to each other.
      let ei = 0;
      for (const got of actual.orders) {
        if (ei < expected.orders.length && orderMatches(expected.orders[ei], got)) ei++;
      }
      const satisfied = ei === expected.orders.length;
      const absent = expected.orders.filter((want) => !actual.orders.some((got) => orderMatches(want, got)));
      push('view-sort', satisfied, satisfied ? ''
        : absent.length
          ? `missing sort(s): ${absent.map(formatOrder).join('; ')}`
          : `deployed sort order does not match the authored precedence ${expected.orders.map(formatOrder).join(', ')} (deployed: ${actual.orders.map(formatOrder).join(', ')})`);
    }
    return out;
  };
  // Two views of one name on one table are told apart in what fails by their keys; every other view reports as before.
  const keyedDetail = (v, present, detail) => {
    const namesakeKey = keyedNamesake(v) ? declaredViewKey(v) : '';
    return namesakeKey && !present ? `${detail ? `${detail} ` : ''}(view key ${namesakeKey})` : detail;
  };
  // One view, found by its binding, its pin, or its name, as above, and held to its declaration. The route of every view outside a
  // same-named declared group, and of a group's bound and pinned members.
  const verifyViewByRoute = async ({ add: addCheck, unverified }, v, ordinal) => {
    const viewName = `${String(v.entity).toLowerCase()}.${v.name}`;
    const namesakeKey = keyedNamesake(v) ? declaredViewKey(v) : '';
    const add = (kind, name, present, detail) => addCheck(kind, name, present, keyedDetail(v, present, detail));
    const who = viewIdentity(v);
    if (who && who.open) { unverified.push(`view:${viewName} (${who.open})`); return; }
    if (who && who.conflict) { add('view', viewName, false, who.conflict); return; }
    // Also select layoutxml so a CONTENT check can catch a spec column the view does not carry (an
    // added or renamed column that never landed would otherwise pass an existence-only verify). It
    // cannot catch a column REMOVED from the spec: reconcileView is additive-union, so the column stays
    // deployed, and an extra deployed column is deliberately not a failure (see below). Best-effort: the
    // column check only runs when the deployed row actually carries layoutxml.
    const rowsById = (id) => read.queryRecords('savedquery', { select: ['savedqueryid', 'returnedtypecode', 'layoutxml', 'fetchxml'], filter: `savedqueryid eq ${odataGuid(id)}`, top: 1 });
    let rows = [];
    let readError = null;
    try {
      rows = who
        ? await rowsById(who.id)
        : await read.queryRecords('savedquery', { select: ['savedqueryid', 'layoutxml', 'fetchxml'], filter: `returnedtypecode eq '${odataLit(String(v.entity).toLowerCase())}' and name eq '${odataLit(v.name)}'`, top: 1 });
    } catch (error) {
      readError = error;
    }
    let row = rows && rows[0];
    // By its name, compared in this account's language: what the build recorded says which row it is where a name is another one there.
    const recorded = who || readError ? undefined : recordedOf('view', v);
    const found = row ? [row.savedqueryid] : [];
    if (recorded && require('../state/deployed-baseline.js').namesAnother(recorded, found)) {
      try {
        const [id] = await require('../features/stored-texts.js').recordedViews(read, { table: String(v.entity).toLowerCase(), name: v.name }, found, recorded);
        if (!id) row = undefined;
        else if (!row || viewGuid(id) !== viewGuid(row.savedqueryid)) [row] = await rowsById(id);
      } catch (error) { row = undefined; readError = error; }
    }
    // Read by id, the row is the view only when it IS that id (a reader that did not apply the filter answers another row), on the
    // view's own table where the row says which.
    if (who && row && (viewGuid(row.savedqueryid) !== who.id || (row.returnedtypecode != null && String(row.returnedtypecode).toLowerCase() !== String(v.entity).toLowerCase()))) row = undefined;
    add('view', viewName, row, readError ? String(readError.message || readError) : who && !row ? `${who.by} was not found on its table; a view of the same name is not taken in its place` : '');
    if (row && !who && namesakeKey) {
      unverified.push(`view-content:${viewName} (several views on ${String(v.entity).toLowerCase()} have this name, and this one (${namesakeKey}) has neither a managed binding nor a viewId, so which of the rows it is cannot be told)`);
      return;
    }
    if (row) for (const c of await viewContentChecks(v, ordinal, row)) add(c.kind, viewName, c.present, c.detail);
  };

  // #845: two or more DECLARED views that share one name on one table under distinct keys (engine/features/views/assignment.js
  // declaredViewGroups) each need a row of their own, and a read by the name answers one row for all of them. So a group that is not
  // wholly bound or pinned is proven as a group, once, by its first member's task (a promise every member, and the sub-grid check,
  // awaits - it reads only for itself, so it never waits on a task queued behind it):
  //   1. who owns which savedqueryid, settled once for the whole pass before any group reads: every declaration's binding and pin,
  //      both ids of a binding its pin contradicts, the manifest's view roots, and - under createIdentity "stable-v1" - the id the
  //      build would create each unidentified member of EVERY such group at (creates-stable-build.js stableViewIdentityFor, loaded
  //      only here). Two owners of one id that concern the group fail it before any read; a group
  //      whose members are all bound, pinned or unsettled, with no such conflict, keeps the route above, request for request;
  //   2. bound and pinned members are read and checked by their ids, as above; a stable id is read the same way and, when its row
  //      is there, is that member's row - when the read is complete and empty, the member has no row of its own yet;
  //   3. the rest are matched, all in one paginated read of the name, onto distinct rows nobody owns (matchDistinctRows). A matching
  //      proves that distinct rows exist and could hold those declarations - never which row is whose - so each is reported present
  //      with a `note` saying so, and its content as unverified; too few rows, or content no one-to-one assignment can satisfy,
  //      fails the group. An unsettled binding or a stable id that cannot be computed in the group leaves the rest unverified.
  // Every member reports into its own buffer, in spec order; what concerns the group is reported once, after its first member's own.
  const viewEntries = (spec.views || []).map((v, ordinal) => (v && v.entity != null && v.name != null
    ? { ordinal, declared: isDeclaredView(v), table: String(v.entity), name: String(v.name), key: isDeclaredView(v) ? declaredViewKey(v) : '' }
    : null));
  const viewGroupOf = declaredViewGroups(viewEntries);
  const quoted = (s) => JSON.stringify(String(s));
  const notAttributed = 'no managed binding, viewId or observed stable id identifies its row';
  // The stable id is derived from the spec alone, once per declaration a pass, and only for one no binding or pin identifies. A
  // derivation that throws is reported as unverified with its reason, never answered by a name read.
  let stableViewIdentityFor = null;
  const stableIds = new Map();
  const stableIdOf = (v, ordinal) => {
    if (!stableIds.has(ordinal)) {
      let answer;
      try {
        if (!stableViewIdentityFor) stableViewIdentityFor = ctx.ports.loadStableViewIdentity();
        const found = stableViewIdentityFor(spec, v);
        answer = { id: found ? found.id : '' };
      } catch (error) {
        answer = { error: String((error && error.message) || error) };
      }
      stableIds.set(ordinal, answer);
    }
    return stableIds.get(ordinal);
  };
  // One owner ledger for the whole pass, frozen before any group reads or matches: a row one group's declaration owns - by its
  // binding, its pin, or (under createIdentity) the stable id it was assigned, whether or not a row is there yet - is no other
  // group's witness, and two groups selecting one id are a conflict in both. A ledger per group saw only its own members' stable
  // ids, so a second group could take the first group's stable row (renamed to the second group's name, which an authoritative row
  // may be) as an anonymous witness, or select the very same id (an implicit `<table>/<name>` key and an explicit key that derive
  // one id), and both groups passed on one row (#845). Stable ids are derived only for the members of eligible groups that neither
  // a binding nor a pin identifies: a unique-name view keeps its old route, and an id a bound or pinned view would only be created
  // at is not its row.
  let passLedger = null;
  const viewPassLedger = () => {
    if (passLedger) return passLedger;
    const views = spec.views || [];
    const whoOf = new Map();
    const identityOf = (ordinal) => {
      if (!whoOf.has(ordinal)) whoOf.set(ordinal, viewIdentity(views[ordinal]));
      return whoOf.get(ordinal);
    };
    const ledger = createOwnerLedger();
    const ordinalOfKey = new Map();
    views.forEach((v, ordinal) => {
      if (!isDeclaredView(v)) return;
      const key = declaredViewKey(v);
      if (!ordinalOfKey.has(key)) ordinalOfKey.set(key, ordinal);
      const who = identityOf(ordinal);
      if (who && who.id) ledger.claim(who.id, { ordinal, key, source: who.source });
      // A binding its pin contradicts is the declaration's own failure, reported as it always was: its bound row is its claim, and
      // the row its pin names is kept out of every witness without becoming a second claim on whoever else holds it.
      if (who && who.conflict && who.ids) {
        ledger.reserve(who.ids[0]);
        ledger.claim(who.ids[1], { ordinal, key, source: 'managed binding' });
      }
    });
    // The manifest's view roots: the same owner as the declaration of that key, else a row bound to a key the spec no longer
    // declares - still not a namesake's to be matched onto. A pending entry carries a root only when its reader attached one.
    const m = opts.managedManifest;
    const ownerOf = (key, source) => (ordinalOfKey.has(key) ? { ordinal: ordinalOfKey.get(key), key, source } : { key, source });
    if (m && Array.isArray(m.groups)) for (const g of m.groups) if (g && g.family === 'view' && g.root) ledger.claim(g.root.id, ownerOf(g.key, 'managed binding'));
    if (m && Array.isArray(m.pending)) for (const p of m.pending) if (p && p.family === 'view' && p.root) ledger.claim(p.root.id, ownerOf(p.key, 'pending managed binding'));
    // Every eligible group's unidentified members, in spec order, before any group is run: a preferred id stays claimed for the
    // pass even when its read later answers that no row is there, so no group can match a row onto it.
    const stable = new Map();
    if (Object.prototype.hasOwnProperty.call(spec, 'createIdentity')) {
      views.forEach((v, ordinal) => {
        if (!viewGroupOf.has(ordinal) || identityOf(ordinal)) return;
        const s = stableIdOf(v, ordinal);
        stable.set(ordinal, s);
        if (!s.error && s.id) ledger.claim(s.id, { ordinal, key: declaredViewKey(v), source: 'stable id' });
      });
    }
    passLedger = { ledger, identityOf, stable };
    return passLedger;
  };
  const viewGroupPlans = new Map();
  const viewGroupPlan = (group) => {
    if (viewGroupPlans.has(group)) return viewGroupPlans.get(group);
    const views = spec.views || [];
    const { ledger, identityOf, stable } = viewPassLedger();
    const inGroup = new Set(group.members.map((e) => e.ordinal));
    const members = group.members.map((e) => {
      const v = views[e.ordinal];
      const mem = { ordinal: e.ordinal, key: e.key, v, label: `${String(v.entity).toLowerCase()}.${v.name}`, who: identityOf(e.ordinal) };
      const s = stable.get(e.ordinal);
      if (s && s.error) mem.deriveError = s.error;
      else if (s && s.id) mem.preferred = s.id;
      return mem;
    });
    const conflicts = ledger.conflicts((o) => inGroup.has(o.ordinal));
    const plan = { group, members, ledger, conflicts, fast: conflicts.length === 0 && members.every((mem) => !!mem.who) };
    viewGroupPlans.set(group, plan);
    return plan;
  };
  const viewGroupRuns = new Map();
  const viewGroupResult = (group) => {
    if (!viewGroupRuns.has(group)) viewGroupRuns.set(group, runViewGroup(viewGroupPlan(group)));
    return viewGroupRuns.get(group);
  };
  const newViewSink = () => {
    const sink = { checks: [], unverified: [] };
    sink.add = (kind, name, present, detail, note) => sink.checks.push({ kind, name, present: !!present, detail: detail || '', ...(note ? { note } : {}) });
    return sink;
  };
  // Answers { sinks: ordinal -> what that member reports, groupSink: what the group reports, first, identity: ordinal -> the
  // identity a sub-grid may take (viewIdentity's shape: { key, id, by } or { key, open }) }.
  const runViewGroup = async ({ group, members, ledger, conflicts }) => {
    const sinks = new Map(members.map((mem) => [mem.ordinal, newViewSink()]));
    const sinkOf = (mem) => sinks.get(mem.ordinal);
    const groupSink = newViewSink();
    const identity = new Map();
    const first = members[0];
    const done = () => ({ sinks, groupSink, identity, first: first.ordinal });
    const table = group.table;
    const name = first.v.name;
    for (const mem of members) {
      if (mem.who && mem.who.open) {
        sinkOf(mem).unverified.push(`view:${mem.label} (${mem.who.open})`);
        identity.set(mem.ordinal, mem.who);
      } else if (mem.who && mem.who.conflict) {
        sinkOf(mem).add('view', mem.label, false, keyedDetail(mem.v, false, mem.who.conflict));
        identity.set(mem.ordinal, mem.who);
      } else if (mem.deriveError) {
        const why = `its stable id could not be computed: ${mem.deriveError}`;
        sinkOf(mem).unverified.push(`view:${mem.label} (view key ${quoted(mem.key)}: ${why} \u2014 unverified, not proven correct)`);
        identity.set(mem.ordinal, { key: mem.key, open: why });
      }
    }
    if (conflicts.length) {
      const text = conflicts.map((c) => `identity conflict: savedquery ${c.id} is claimed by view keys ${c.owners.map((o) => `${quoted(o.key)} (${o.source})`).join(', ')}; each declaration needs a row of its own`).join(' | ');
      groupSink.add('view', first.label, false, text);
      for (const mem of members) identity.set(mem.ordinal, { key: mem.key, open: text });
      return done();
    }
    for (const mem of members) {
      if (!mem.who || !mem.who.id) continue;
      await verifyViewByRoute(sinkOf(mem), mem.v, mem.ordinal);
      identity.set(mem.ordinal, mem.who);
    }
    const residual = [];
    for (const mem of members) {
      if (mem.who || mem.deriveError) continue;
      if (!mem.preferred) { residual.push(mem); continue; }
      // The row at the stable id, read as a bound row is. Only a complete, empty answer says it is not there; anything else that
      // does not answer as that id on the view's table is a read that failed, never a reason to take a row of the name instead.
      let rows;
      let failure = '';
      try {
        rows = await read.queryRecords('savedquery', { select: ['savedqueryid', 'returnedtypecode', 'layoutxml', 'fetchxml'], filter: `savedqueryid eq ${odataGuid(mem.preferred)}`, top: 1 });
      } catch (error) {
        failure = String((error && error.message) || error);
      }
      let row = null;
      if (!failure) {
        if (!Array.isArray(rows)) failure = 'the read did not return a list of rows';
        else if (rows.length === 0) {
          if (hasMoreOf(rows) !== true) { residual.push(mem); continue; }
          failure = 'the read answered no row but reported more';
        } else if (!rows[0] || typeof rows[0] !== 'object') failure = 'the read did not return a view row';
        else if (normalizeGuid(rows[0].savedqueryid) !== mem.preferred) failure = `the read answered another row (${String(rows[0].savedqueryid)})`;
        else if (typeof rows[0].returnedtypecode !== 'string' || !rows[0].returnedtypecode) failure = 'the row was read without its table';
        else if (rows[0].returnedtypecode.toLowerCase() !== table) failure = `the row belongs to table '${rows[0].returnedtypecode}', not '${table}'`;
        else row = rows[0];
      }
      if (!row) {
        const text = `the view at its stable id ${mem.preferred} could not be read: ${failure}; a view of the same name is not taken in its place`;
        sinkOf(mem).add('view', mem.label, false, keyedDetail(mem.v, false, text));
        identity.set(mem.ordinal, { key: mem.key, open: `the view at its stable id ${mem.preferred} could not be read: ${failure}` });
        continue;
      }
      sinkOf(mem).add('view', mem.label, true, '');
      for (const c of await viewContentChecks(mem.v, mem.ordinal, row)) sinkOf(mem).add(c.kind, mem.label, c.present, keyedDetail(mem.v, c.present, c.detail));
      identity.set(mem.ordinal, { key: mem.key, id: mem.preferred, by: `the view at its stable id (${mem.preferred})`, source: 'stable id' });
    }
    if (!residual.length) return done();
    const keysOf = (list) => list.map((mem) => quoted(mem.key)).join(', ');
    const blocker = members.some((mem) => mem.who && mem.who.open) ? 'another declaration\'s managed binding is unsettled'
      : members.some((mem) => mem.deriveError) ? 'another declaration\'s stable identity is unresolved' : '';
    if (blocker) {
      for (const mem of residual) {
        sinkOf(mem).unverified.push(`view:${mem.label} (view key ${quoted(mem.key)}: ${blocker}, so a distinct-row assignment is not proven)`);
        identity.set(mem.ordinal, { key: mem.key, open: `${blocker}, so a distinct-row assignment is not proven` });
      }
      return done();
    }
    // Every row of the name, not the first: `hasMore` is read from the array the SDK returned, before anything copies it.
    let answer;
    let readFailure = '';
    try {
      answer = await read.queryRecords('savedquery', { select: ['savedqueryid', 'returnedtypecode', 'name', 'layoutxml', 'fetchxml'], filter: `returnedtypecode eq '${odataLit(table)}' and name eq '${odataLit(name)}'`, paginate: true });
      if (!Array.isArray(answer)) readFailure = 'the read did not return a list of rows';
    } catch (error) {
      readFailure = String((error && error.message) || error);
    }
    const failGroup = (kind, text) => {
      groupSink.add(kind, first.label, false, text);
      for (const mem of residual) identity.set(mem.ordinal, { key: mem.key, open: text });
    };
    if (readFailure) {
      failGroup('view', `the rows named ${quoted(name)} on ${table} could not be read: ${readFailure}; a distinct row for each declaration is not proven`);
      return done();
    }
    const inventory = viewCandidates(answer, { table, name, hasMore: hasMoreOf(answer) });
    const free = inventory.candidates.filter((c) => !ledger.has(c.id));
    if (free.length < residual.length) {
      failGroup('view', inventory.complete
        ? `only ${free.length} distinct unclaimed row(s) named ${quoted(name)} on ${table} were read for ${residual.length} declared view(s) (keys: ${keysOf(residual)}); each declaration needs a row of its own`
        : `a distinct row for each of the ${residual.length} declarations (keys: ${keysOf(residual)}) is not proven: the read identified only ${free.length} unclaimed row(s); ${inventory.reasons.join('; ')}`);
      return done();
    }
    for (const mem of residual) {
      sinkOf(mem).add('view', mem.label, true, '', `present only: a distinct row is available, but view key ${quoted(mem.key)} is not attributed to a row`);
      identity.set(mem.ordinal, { key: mem.key, open: notAttributed });
    }
    const edges = [];
    for (const mem of residual) {
      const ok = [];
      for (let r = 0; r < free.length; r++) {
        const checks = await viewContentChecks(mem.v, mem.ordinal, free[r].row);
        if (!checks.some((c) => !c.present && !c.unknown)) ok.push(r);
      }
      edges.push(ok);
    }
    const matched = matchDistinctRows(residual.length, edges);
    const incomplete = inventory.complete ? '' : '; the candidate read was incomplete; additional rows may exist';
    const undecided = !matched.covered && !inventory.complete ? '; a content assignment cannot be decided from this incomplete read' : '';
    const deficient = !matched.covered && inventory.complete ? new Set(matched.deficient.left) : new Set();
    if (deficient.size) {
      const short = matched.deficient.left.map((l) => residual[l]);
      groupSink.add('view-content', first.label, false, `only ${matched.deficient.right.length} distinct unclaimed row(s) can satisfy the ${short.length} declarations with keys ${keysOf(short)}; no one-to-one content assignment exists`);
    }
    residual.forEach((mem, l) => {
      if (deficient.has(l)) return;
      sinkOf(mem).unverified.push(`view-content:${mem.label} (view key ${quoted(mem.key)}: ${notAttributed}; content is not proven for this key${incomplete}${undecided})`);
    });
    return done();
  };
  plan.each(spec.views || [], async (buffers, views, index) => {
    for (const v of views) {
      const group = viewGroupOf.get(index);
      if (!group || viewGroupPlan(group).fast) { await verifyViewByRoute(buffers, v, index); continue; }
      const result = await viewGroupResult(group);
      for (const sink of index === result.first ? [result.sinks.get(index), result.groupSink] : [result.sinks.get(index)]) {
        buffers.checks.push(...sink.checks);
        buffers.unverified.push(...sink.unverified);
      }
    }
  });
  // The identity a sub-grid's view is taken by (resolveSubgridView): viewIdentity's, except for a member of a group proven as a
  // group, whose identity is what that proof found - its binding, pin or observed stable id, else the reason it has none. A
  // witnessed row is never one: a sub-grid's target is compared only with a row its declaration owns.
  const subgridViewIdentity = async (target) => {
    const ordinal = (spec.views || []).indexOf(target);
    const group = viewGroupOf.get(ordinal);
    if (!group || viewGroupPlan(group).fast) return viewIdentity(target);
    const found = (await viewGroupResult(group)).identity.get(ordinal);
    return found || { key: declaredViewKey(target), open: notAttributed };
  };
  return { subgridViewIdentity };
}

module.exports = { registerViews };
