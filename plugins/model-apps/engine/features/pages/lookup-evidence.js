'use strict';
// The check of a written plan's `observed` lookups against lookup metadata evidence (genpage-plan-semantics.js lookupEvidenceProblems,
// which answers it). Pure, with no I/O; a cohesive part moved out of the contract reader's own file, which is over the line budget.
// Its two small helpers are the contract reader's own, repeated so this module needs nothing from it: a problem is { code, message },
// and two values agree when their JSON does (absent and null alike).
const problem = (code, message) => ({ code, message });
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Checks every `observed` lookup of the written plan against the successful JSON answer of scripts/get-lookup-metadata.js:
//   { "ok": true, "tables": [ { "logicalName": "opportunity", "lookups": [ { "column": "customerid", "readProperty": "_customerid_value",
//     "targets": ["account", "contact"], "paths": [ { "target": "account", "navigationProperty": "customerid_account",
//     "referencedKey": "accountid" } ], "sharedPaths": [ ... ] } ] } ] }
// The column must be a lookup of that table with the same read property and the SAME COMPLETE target set, and every path the plan
// records must be one of the concrete paths read (a shared path such as Owner's `ownerid` is not a target discriminator). A bare
// `observed` claim with no such answer, a failed answer, or any mismatch is a problem: no network I/O happens here.
function lookupEvidenceProblems(writtenRead, evidence) {
  const fail = (message) => problem('invalid-lookup-metadata', message);
  if (!evidence || typeof evidence !== 'object' || evidence.ok !== true || !Array.isArray(evidence.tables)) {
    return [fail('the lookup metadata evidence is not a successful get-lookup-metadata.js answer ({ "ok": true, "tables": [...] })')];
  }
  const tables = new Map(evidence.tables.filter((table) => table && typeof table.logicalName === 'string').map((table) => [table.logicalName, table]));
  const out = [];
  for (const [file, page] of writtenRead.pages) {
    if (!page.lookups || page.lookups.sentinel) continue;
    for (const row of page.lookups.rows.values()) {
      if (row.state !== 'observed') continue;
      const label = `${file} ${row.table}.${row.column}`;
      const table = tables.get(row.table);
      const lookup = table && Array.isArray(table.lookups) ? table.lookups.find((entry) => entry && entry.column === row.column) : null;
      if (!lookup) { out.push(fail(`${label}: the lookup metadata evidence has no such lookup`)); continue; }
      if (lookup.readProperty !== row.readProperty) out.push(fail(`${label}: the evidence reads it as ${lookup.readProperty}, the plan as ${row.readProperty}`));
      const read = Array.isArray(lookup.targets) ? [...lookup.targets].sort() : [];
      if (!same(read, [...row.targets].sort())) out.push(fail(`${label}: the plan's targets (${row.targets.join(', ')}) are not the complete set read (${read.join(', ')})`));
      for (const entry of page.lookups.paths.values()) {
        if (entry.table !== row.table || entry.column !== row.column) continue;
        const measured = (Array.isArray(lookup.paths) ? lookup.paths : []).find((candidate) => candidate && candidate.target === entry.target);
        if (!measured || measured.navigationProperty !== entry.navigation || measured.referencedKey !== entry.key) {
          out.push(fail(`${label} \u2192 ${entry.target}: the path ${entry.navigation} / ${entry.key} is not a concrete path the evidence read`));
        }
      }
    }
  }
  return out;
}

module.exports = { lookupEvidenceProblems };
