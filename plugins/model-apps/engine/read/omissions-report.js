'use strict';
// What an app download could not bring back (the not-round-tripped report): the artifacts the spec does not reconstruct, counted
// by kind and named, so a maker knows what a rebuild from the downloaded folder would not carry.
const { compareText } = require('../contract/compare-text.js');

// Which of the app's DEPLOYED artifact classes this download does not reconstruct. AB#6686423.
//
// `forms[]`, `views[]` and `charts[]` are emitted EMPTY by hydrateSpec (see the note there for why
// each is blocked). The artifacts themselves are already captured - `descriptionInventory` in the
// written app-spec.json lists every one of them by id, name and table - but until this reporter
// existed nothing SAID they were missing from the rebuildable part of the spec. The reported
// symptom was exactly that: "it emitted empty forms and views ... with nothing reporting the loss".
//
// This is a REPORT, not a gate. Blocking would be wrong: every app has forms and views, so a
// failure here would break every download, and the omission is not destructive in the environment
// the app was downloaded from - a rebuild there does not delete artifacts the spec omits. The loss
// is real only when rebuilding into a DIFFERENT environment, and the message says so rather than
// stating a blanket "dropped".
//
// Returns null when there is nothing to report, so a caller can skip the warning entirely.
function notRoundTrippedSummary(inventory) {
  // Data-driven, and the set is derived from what `hydrateSpec` actually emits - NOT from what is
  // convenient to format. `hydrateSpec` returns `views: []`, `charts: []`, `forms: []`,
  // `commands: []` and no `businessRules`/`globalChoices` key at all, so all of these are absent
  // from the rebuildable spec. Reporting only forms/views/charts contradicted the report's own
  // purpose and left a business rule - a real cross-environment loss - silent.
  //
  // `entityScoped: false` for global choices because they are ORG-wide: grouping one under a table
  // would invent a relationship the platform does not have.
  //
  // `commands` are the command-bar customisations of the app's tables (readCommandInventory). They were
  // missing until the download read them: a class with no read behind it would have reported a permanent
  // "0 commands", the false reassurance the `incomplete` channel exists to avoid.
  const CLASSES = [
    { key: 'forms', label: 'form', entityScoped: true },
    { key: 'views', label: 'view', entityScoped: true },
    { key: 'charts', label: 'chart', entityScoped: true },
    { key: 'commands', label: 'command', entityScoped: true },
    { key: 'businessRules', label: 'business rule', entityScoped: true },
    { key: 'globalChoices', label: 'global choice', entityScoped: false },
  ];
  const classes = [];
  const orgScoped = []; // [{ key, label, names: [] }] - classes with no owning table
  const byEntity = new Map(); // table logical -> { <classKey>: [names] }
  const blankEntityRow = () => Object.fromEntries(CLASSES.filter((c) => c.entityScoped).map((c) => [c.key, []]));
  for (const { key, label, entityScoped } of CLASSES) {
    const rows = (inventory && Array.isArray(inventory[key]) ? inventory[key] : []).filter((r) => r && r.name);
    if (!rows.length) continue;
    classes.push({ kind: key, count: rows.length, label });
    if (!entityScoped) {
      orgScoped.push({ kind: key, label, names: rows.map((r) => String(r.name)).sort(compareText) });
      continue;
    }
    for (const r of rows) {
      const entity = String(r.entity || 'unknown').toLowerCase();
      if (!byEntity.has(entity)) byEntity.set(entity, blankEntityRow());
      byEntity.get(entity)[key].push(r.name);
    }
  }
  // A class whose read FAILED is reported too, and is the reason this cannot simply return null on an
  // empty inventory: "no forms were found" and "the forms query returned 403" look identical from
  // here, and treating the second as the first is precisely the silent-loss bug being fixed. An
  // UNKNOWN class is worse than a known-omitted one, so it is surfaced even when nothing was read.
  const incomplete = (inventory && Array.isArray(inventory.incomplete) ? inventory.incomplete : [])
    .filter((i) => i && i.kind)
    .map((i) => ({ kind: i.kind, reason: i.reason || 'read failed' }))
    .sort((a, b) => compareText(a.kind, b.kind) || compareText(a.reason, b.reason));
  if (!classes.length && !incomplete.length) return null;
  // Sorted at EVERY level, not just the table one. The rows arrive from `queryRecords`, i.e. in
  // whatever order Dataverse returned them, which carries no ordering guarantee - so two downloads
  // of an unchanged app could emit the same artifacts in a different order. This block is written
  // into the operator's output and compared between runs, so an unstable order reads as a change
  // that did not happen, which is the opposite of the point: the report exists to make a real
  // difference visible. `classes` is already deterministic (built from the fixed CLASSES list). The order is compareText's - by
  // code units, not the host's collation - so the report reads the same on every machine.
  const entityKeys = CLASSES.filter((c) => c.entityScoped).map((c) => c.key);
  return {
    classes,
    total: classes.reduce((n, c) => n + c.count, 0),
    entities: [...byEntity.entries()]
      .sort(([a], [b]) => compareText(a, b))
      .map(([entity, v]) => ({
        entity,
        ...Object.fromEntries(entityKeys.map((k) => [k, [...(v[k] || [])].sort(compareText)])),
      })),
    ...(orgScoped.length ? { orgScoped } : {}),
    ...(incomplete.length ? { incomplete } : {}),
  };
}

// Drop from the not-round-tripped inventory the global choices this download DOES now reconstruct
// (#564). The report's whole value is that its claims are true: a shared set emitted into
// `spec.globalChoices[]` IS carried forward, so listing it as "not round-tripped" would be the same
// class of false statement the report exists to prevent. Every other set in the inventory - which
// holds only sets the app's solution owns or its columns bind (#586 item 5) - stays listed: the spec
// does not declare it, so a rebuild genuinely will not recreate it. `declared` is any collection with
// `has(lowerCasedName)` and `size`.
function roundTrippedAware(inventory, globalChoiceDecls) {
  if (!inventory || !Array.isArray(inventory.globalChoices) || !globalChoiceDecls || !globalChoiceDecls.size) return inventory;
  const declared = globalChoiceDecls;
  const remaining = inventory.globalChoices.filter((g) => !(g && g.name && declared.has(String(g.name).toLowerCase())));
  // Drop the key entirely when nothing is left: `notRoundTrippedSummary` skips an empty class, and an
  // empty array would otherwise be indistinguishable from "the read returned no rows".
  const { globalChoices, ...rest } = inventory;
  void globalChoices;
  return remaining.length ? { ...rest, globalChoices: remaining } : rest;
}

// The not-round-tripped report of a download: its inventory less the global choices the spec declares (roundTrippedAware), with the
// app-membership notes. One function for the two places that compute it - readModelApp, and main once the managed download has put
// some of the inventory back into the spec (host/managed-restore-report.js subtractRestored) - so the two can never disagree.
//
// Round-tripped means DECLARED in the emitted spec, so subtract `spec.globalChoices` - not the raw
// `globalChoiceDecls` candidates, which also hold sets bound only by a filtered attribute or a
// dropped table. Subtracting those hid a set the spec never re-declares: a silent loss in the one
// report whose job is naming them.
function notRoundTrippedReport(inventory, spec, membershipNotes) {
  const declaredGlobalChoices = new Set((spec.globalChoices || []).map((g) => String(g && g.name).toLowerCase()));
  const summary = notRoundTrippedSummary(roundTrippedAware(inventory, declaredGlobalChoices));
  if (!membershipNotes.length) return summary;
  return { ...(summary || { classes: [], total: 0, entities: [] }), appMembership: membershipNotes };
}

// Render `notRoundTrippedSummary` as the operator-facing warning. Kept separate from the computation
// so the wording is testable without a download, and so the same summary can be emitted as JSON.
function notRoundTrippedWarning(summary) {
  if (!summary) return '';
  const lines = [];
  if (summary.classes.length) {
    const counts = summary.classes.map((c) => `${c.count} ${c.label}${c.count === 1 ? '' : 's'}`).join(', ');
    // The class list is rendered from the summary rather than hardcoded. It used to read
    // "forms[], views[] or charts[]" regardless of what was actually reported, so once business
    // rules and global choices joined the inventory the sentence named the wrong things - a report
    // about silent loss quietly misdescribing its own contents.
    const names = summary.classes.map((c) => (c.kind === 'globalChoices' ? 'globalChoices[]' : `${c.kind}[]`)).join(', ');
    const tables = summary.entities.length;
    lines.push(
      `NOTE: this download does not reconstruct ${names} \u2014 ${counts}${tables ? ` on ${tables} table(s)` : ''} are absent from the rebuildable spec.`,
      '  They are NOT lost: every one is listed under `descriptionInventory` in app-spec.json, and they remain on the deployed app.',
      '  Rebuilding into THIS environment leaves them untouched. Rebuilding into a DIFFERENT environment will NOT recreate them \u2014',
      `  re-declare the ones you need in ${names}, or copy them with a solution export.`,
    );
    for (const e of summary.entities) {
      const parts = [];
      for (const c of summary.classes) {
        const list = e[c.kind];
        if (Array.isArray(list) && list.length) parts.push(`${c.kind}: ${list.join(', ')}`);
      }
      if (parts.length) lines.push(`    ${e.entity} \u2014 ${parts.join('; ')}`);
    }
    // Org-scoped classes are listed separately and WITHOUT a table, because they do not belong to
    // one; filing a global choice under a table would assert a relationship Dataverse does not have.
    for (const o of summary.orgScoped || []) {
      lines.push(`    (environment-wide) ${o.kind}: ${o.names.join(', ')}`);
    }
  }
  if (summary.incomplete && summary.incomplete.length) {
    lines.push(
      `WARNING: ${summary.incomplete.length} artifact class(es) could NOT be inventoried, so this download cannot say what it left behind:`,
    );
    for (const i of summary.incomplete) lines.push(`    ${i.kind} \u2014 ${i.reason}`);
    lines.push('  Treat an empty list for those classes as UNKNOWN, not as "the app has none".');
  }
  for (const note of summary.appMembership || []) {
    lines.push(`NOTE: app membership not round-tripped${note.table ? ` (${note.table})` : ''}: ${note.reason}`);
  }
  return `${lines.join('\n')}\n`;
}

module.exports = { notRoundTrippedSummary, roundTrippedAware, notRoundTrippedReport, notRoundTrippedWarning };
