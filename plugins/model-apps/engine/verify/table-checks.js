'use strict';
// Entities and their declared columns (type, status reasons, alternate keys, table flags, date behaviours, quick find) and field security.
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { relationshipSchemaName, manyToManySchemaName } = require('../contract/app-spec.js');
const { sameRelationship, compareRelationship, describeRelationship, describeIncomplete } = require('../features/tables/relationship-metadata.js');
const { isVisualizationUnsupported } = require('../features/charts/visualization-support.js');
const { answerOf, statusReasonChecks, alternateKeyChecks } = require('../features/tables/status-reasons-keys.js');
const { columnTypeChecks, declaredTableFlags, verifyTableFlags } = require('../features/tables/schema-feature-contract.js');
const { verifyDateBehaviors } = require('../features/tables/date-behavior.js');
const { quickFindCheck } = require('./view-xml.js');

// A feature check (`{ kind, target, status: pass | fail | unknown, detail }`, engine/features/tables/schema-feature-contract.js, engine/features/tables/date-behavior.js,
// engine/features/tables/field-security.js) into the report: pass and fail are checks, unknown is `unverified` with what could not be read.
function reportFeatureChecks(checks, add, unverified) {
  for (const c of checks) {
    // Named by its key without the key's first segment, e.g. `tableFlags:new_ticket.searchEnabled` -> new_ticket.searchEnabled,
    // `fieldSecurityProfile:hr:users:<id>` -> hr:users:<id>.
    const name = c.key.slice(c.key.indexOf(':') + 1);
    if (c.status === 'unknown') unverified.push(`${c.kind}:${name} (${c.detail})`);
    else add(c.kind, name, c.status === 'pass', c.status === 'pass' ? '' : c.detail);
  }
}
async function readOrNull(read) {
  try { return await read(); } catch (_) { return null; }
}

/**
 * Entities and their declared columns (type, status reasons, alternate keys, table flags, date behaviours, quick find) and field security.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerEntities(ctx) {
  const { spec, read, plan, opts } = ctx;

  // Entities + their declared columns.
  plan.each(spec.entities || [], async ({ add, unverified, checks }, entities) => {
  for (const e of entities) {
    const logical = e.schemaName.toLowerCase();
    const tbl = await read.findTable(logical);
    add('entity', e.schemaName, tbl);
    if (tbl) {
      const rows = (await read.findColumns(logical)) || [];
      const cols = new Set(rows.map((c) => String(c.logicalName || c).toLowerCase()));
      for (const c of e.columns || []) add('column', `${e.schemaName}.${c.schemaName}`, cols.has(String(c.schemaName).toLowerCase()));
      // A present column is also held to its declared type, from the rows just read for its existence - no further request. A type
      // cannot be changed in place, so a mismatch is a failed check that names both types; a row that does not state its type is
      // `unverified`, never a pass. A row that is only a name (some readers return strings) is not compared at all.
      const types = columnTypeChecks(e, rows);
      for (const m of types.failed) add('column-type', m.name, false, m.detail);
      unverified.push(...types.unverified);
      // Grid data visualization (preview). Reconciled by VALUE, not existence: the build writes a
      // specific renderer, so "a config row exists" would pass even if the deployed renderer were a
      // star rating where the spec asked for a radial dial.
      //
      // Guarded on the reader exposing the capability - most callers construct a reader with only
      // the methods they need, and an optional preview must never turn into a TypeError for them.
      // A 404 means the preview is not provisioned on this environment, which is exactly the case
      // the build SKIPS; reporting it as a failed check would flag every app on such an org for a
      // divergence the build deliberately declined to create.
      if (typeof read.columnVisualization === 'function') {
        for (const c of e.columns || []) {
          if (!c || c.visualization === undefined) continue;
          const name = `${e.schemaName}.${c.schemaName}`;
          let deployed;
          try {
            deployed = await read.columnVisualization(logical, String(c.schemaName).toLowerCase());
          } catch (err) {
            // Skip ONLY the "preview not provisioned here" case, matched on the server's
            // segment-missing phrasing rather than on the status alone. A bare `status === 404`
            // test also swallowed a row-level 404, turning a real divergence into silence.
            if (isVisualizationUnsupported(err)) continue;
            throw err;
          }
          add('column-visualization', name, deployed === c.visualization,
            deployed === c.visualization ? '' : `expected '${c.visualization}', deployed '${deployed}'`);
        }
      }
      // Status reasons and alternate keys, each declared one by its name (engine/features/tables/status-reasons-keys.js): what the build gives a reason (its
      // state, and the value the spec pins) and a key (its columns) is what is held to. Reader-gated like the rest, and read once for the
      // table, only for a table that declares any - a spec that declares neither sends no request for them. A read that fails is reported on
      // each check it was for, with the reason, and the pass goes on.
      if (Array.isArray(e.statusReasons) && e.statusReasons.length && typeof read.statusReasons === 'function') {
        const answer = await answerOf(() => read.statusReasons(logical));
        for (const c of statusReasonChecks(e, answer, { languageCode: spec.languageCode })) add('status-reason', c.name, c.present, c.detail);
      }
      if (Array.isArray(e.alternateKeys) && e.alternateKeys.length && typeof read.alternateKeys === 'function') {
        const answer = await answerOf(() => read.alternateKeys(logical));
        for (const c of alternateKeyChecks(e, answer)) {
          if (c.undecided) unverified.push(`alternate-key:${c.name} (${c.undecided})`);
          // The verify a build ends with does not fail on it: the index may have failed long ago, and the build neither caused that nor repairs it,
          // so every build of the app would end red and drop its changed-only record. The build says it as a warning; the verify command fails.
          else if (c.indexFailed && opts.insideBuild) checks.push({ kind: 'alternate-key', name: c.name, present: true, detail: '', warning: c.detail });
          else add('alternate-key', c.name, c.present, c.detail);
        }
      }
      // Date behaviours and table flags, each declared one held to a fresh read of what is deployed. Reader-gated, and read once for the
      // table only when it declares one - a spec that declares neither sends no request for them. What the read cannot state is
      // `unverified`, never a pass.
      if ((e.columns || []).some((c) => c && c.type === 'DateTime' && c.dateTimeBehavior !== undefined) && typeof read.dateBehaviors === 'function') {
        reportFeatureChecks(verifyDateBehaviors(e, await readOrNull(() => read.dateBehaviors(logical))), add, unverified);
      }
      if (Object.keys(declaredTableFlags(e)).length && typeof read.tableFlags === 'function') {
        reportFeatureChecks(verifyTableFlags(e, await readOrNull(() => read.tableFlags(logical))), add, unverified);
      }
      // Notes the App Spec asks for: without them the Timeline takes none. Inside a build its own step has read them and said so (table-notes.js).
      if (e.hasNotes === true && !opts.insideBuild && typeof read.tableNotes === 'function') {
        const notes = await readOrNull(() => read.tableNotes(logical));
        if (typeof notes !== 'boolean') unverified.push(`table-notes:${e.schemaName} (whether the table has notes could not be read)`);
        else add('table-notes', e.schemaName, notes, notes ? '' : 'hasNotes is true in the App Spec and the table has no notes, so the Timeline takes none');
      }
      // Quick Find: the declared find list, held to the table's Quick Find view (quickFindCheck). Only for a table that declares
      // one, so a spec without quickFind sends no request for it.
      if (e.quickFind && Array.isArray(e.quickFind.findColumns)) {
        if (typeof read.queryRecords === 'function') {
          const qf = await quickFindCheck(read, logical, e);
          if (qf.unverified) unverified.push(`quick-find:${e.schemaName} (${qf.unverified})`);
          else add('quick-find', e.schemaName, qf.present, qf.detail);
        } else {
          unverified.push(`quick-find:${e.schemaName} (the reader cannot read views)`);
        }
      }
    }
  }
  });

  // Secured columns, field security profiles and the users and teams given them: one check each, against what the environment holds.
  // A check of what an administrator's reads show, not of what a user without the profile can see. Only for a spec that declares any.
  const declaresFieldSecurity = (spec.fieldSecurityProfiles || []).length > 0
    || (spec.entities || []).some((e) => (e.columns || []).some((c) => c && typeof c.isSecured === 'boolean'));
  plan.each(declaresFieldSecurity && typeof read.fieldSecurity === 'function' ? [spec] : [], async ({ add, unverified }) => {
    reportFeatureChecks((await readOrNull(() => read.fieldSecurity(spec))) || [], add, unverified);
  });
}

/**
 * Relationships.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerRelationships(ctx) {
  const { spec, read, plan } = ctx;

  // Relationships. A name on the child is not proof: a 1:N and an N:N between the same pair derive
  // the same schema name, and the second create used to be skipped. Match the endpoints the build
  // sends. Plain-string rows (older test doubles) stay name-only. A read failure stays an empty
  // list, which fails closed, same as before.
  plan.section(async ({ add }) => {
  if (typeof read.entityRelationships === 'function') {
    const prefix = spec.solution && spec.solution.publisherPrefix;
    const relCache = new Map();
    for (const r of spec.relationships || []) {
      if (!r || (r.type !== 'OneToMany' && r.type !== 'ManyToMany')) continue;
      const rawSchema = r.type === 'ManyToMany' ? manyToManySchemaName(r, prefix) : relationshipSchemaName(r, prefix);
      const schema = String(rawSchema).toLowerCase();
      // A 1:N lives on the referencing (child) entity; an N:N is symmetric - check entity1.
      const child = String((r.type === 'ManyToMany' ? (r.entity1 || r.entity2) : r.referencing) || '').toLowerCase();
      if (!child) continue;
      if (!relCache.has(child)) {
        let rows = [];
        try { rows = (await read.entityRelationships(child)) || []; } catch { rows = []; }
        relCache.set(child, rows);
      }
      const rows = relCache.get(child);
      const nameOnly = rows.length > 0 && rows.every((row) => typeof row === 'string');
      if (nameOnly) {
        add('relationship', schema, rows.some((n) => String(n).toLowerCase() === schema));
        continue;
      }
      const declared = Object.assign({}, r, { schemaName: rawSchema });
      const detailed = rows.filter((row) => row && typeof row === 'object');
      const named = (row) => String(row.schemaName || row.SchemaName || '').toLowerCase() === schema;
      if (detailed.some((row) => named(row) && sameRelationship(declared, row))) {
        add('relationship', schema, true);
        continue;
      }
      // A relationship is verified only when the answer states its whole identity (compareRelationship). One that leaves a part out
      // is neither verified nor shown to be another relationship, so the check FAILS and says what the answer lacked. It is not listed
      // `unverified`: that list leaves `ok` and the exit status as they were, and a relationship nobody identified must not read as a pass.
      const unproven = (verdict) => `exists, but ${describeIncomplete(verdict.missing)}, so verify cannot prove it is the declared ${describeRelationship(declared)}`;
      const nameHit = detailed.find(named);
      if (nameHit) {
        const verdict = compareRelationship(declared, nameHit);
        add('relationship', schema, false, verdict.state === 'incomplete' ? unproven(verdict) : `exists as ${describeRelationship(nameHit)}`);
        continue;
      }
      // The typed collection on this side cannot see a holder of the other type (a 1:N is not in
      // the parent's ManyToMany list). Ask the shared exact-name lookup so the failure names it.
      if (typeof read.relationshipHolder === 'function') {
        let holder = null;
        try {
          const candidates = r.type === 'ManyToMany' ? [r.entity1, r.entity2] : [r.referenced, r.referencing];
          holder = await read.relationshipHolder(rawSchema, candidates);
        } catch (e) {
          add('relationship', schema, false, `could not read the relationship that holds '${schema}' (${(e && e.message) || e})`);
          continue;
        }
        if (holder && holder.found === true) {
          const verdict = compareRelationship(declared, holder.holder);
          if (verdict.state === 'same') { add('relationship', schema, true); continue; }
          if (verdict.state === 'incomplete') { add('relationship', schema, false, unproven(verdict)); continue; }
          const declaredKind = r.type === 'ManyToMany' ? 'N:N' : '1:N';
          add('relationship', schema, false, `${schema} exists as ${describeRelationship(holder.holder)}, not as the declared ${declaredKind}`);
          continue;
        }
        if (holder && holder.found === null) {
          add('relationship', schema, false, `could not read the relationship that holds '${schema}'${holder.status ? ` (HTTP ${holder.status})` : ''}`);
          continue;
        }
      }
      add('relationship', schema, false);
    }
  }
  });
}

module.exports = { registerEntities, registerRelationships };
