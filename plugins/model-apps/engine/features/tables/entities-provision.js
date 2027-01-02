'use strict';
// entities.provision's rules and its run: check a provisioning document, plan it (a dry run), or provision it - the solution, then
// the data model (tables, columns, choices, keys, relationships), then the sample rows when asked - and assemble the structured
// result from what the environment answered. Moved from scripts/provision-entities.js unchanged in order and wording; the command
// line's contract (what it sends, prints and exits with) is pinned by scripts/tests/write-faults-provision-entities.test.js.
//
// Pure: no Node built-in, no ambient read, no module-level mutable state. Its I/O is the operation's environment port
// (engine/contract/entities-provision-ports.js), each method read once here (takePorts) when a run first needs it: a dry run and a
// refused document take none.
const { takePorts } = require('../../support/required-ports.js');
const { ENTITIES_PROVISION_PORTS, ENTITIES_PROVISION_ROW_CHECK } = require('../../contract/entities-provision-ports.js');
const { validateProvisionInput } = require('./provision-input.js');
const { makeRunner, relationshipsInCreateOrder } = require('./entity-provision.js');
const { idStatedTwice, idTwiceNote, sampleKeyTables, unkeyedSampleTables } = require('../../support/lazy-functions.js').lazyFunctions(() => require('./unkeyed-sample-rows.js'));
const { quickCreateEnabledFor, askedPrimaryNameLength, keyWaitsForNameLength, sampleKeyNote } = require('../../contract/app-spec.js');
const { keyWaitsForLookup } = require('../../contract/_graph.js');
const { statesOwnIds } = require('../../contract/sample-row-key.js');
const { inactiveStatusRows } = require('../../support/lazy-functions.js').lazyFunctions(() => require('../../contract/sample-row-values.js'));

// Count the total steps in the plan for makeRunner's [n/total] narration.
function computeTotal(input, opts) {
  let total = 1; // solution

  // entities + columns + status reasons + alternate keys
  for (const e of input.entities || []) {
    total += 1; // table
    // primary name column length step - MUST match provisionDataModel's condition (entity-provision.js) and buildPlan below:
    // one narrated step (run, or skipped with the reason) whenever the input gives the name column a length.
    if (askedPrimaryNameLength(e) !== undefined) total += 1;
    // quick-create enable step - MUST match provisionDataModel's condition (entity-provision.js) and
    // buildPlan below, or [n/total] drifts. This CLI's input has no forms[], so quickCreateEnabledFor
    // fires only on an explicit entities[].quickCreate === true.
    if (quickCreateEnabledFor(input, e)) total += 1;
    total += (e.columns || []).filter((c) => c.type !== 'Lookup').length; // columns (Lookup comes from relationships)
    total += (e.statusReasons || []).length; // status reasons
    total += (e.alternateKeys || []).length; // alternate keys
  }

  // relationships
  total += (input.relationships || []).length;

  // global choices
  total += (input.globalChoices || []).length;

  // sample data (if requested)
  if (opts.sampleData && input.sampleData) {
    total += Object.keys(input.sampleData).length;
  }

  return total;
}

// Build a dry-run plan (list of steps that would be executed).
function buildPlan(input, opts) {
  const plan = [];

  plan.push(`solution ${input.solution.uniqueName}`);

  for (const gc of input.globalChoices || []) {
    plan.push(`global choice ${gc.name}`);
  }

  for (const e of input.entities || []) {
    plan.push(`table ${e.schemaName}`);
    if (quickCreateEnabledFor(input, e)) plan.push(`enable quick create on ${String(e.schemaName).toLowerCase()}`);
    for (const c of e.columns || []) {
      if (c.type !== 'Lookup') {
        plan.push(`column ${e.schemaName}.${c.schemaName} (${c.type || 'Text'})`);
      }
    }
    for (const sr of e.statusReasons || []) {
      plan.push(`status reason ${e.schemaName}: ${sr.label}`);
    }
    for (const k of e.alternateKeys || []) {
      if (!keyWaitsForNameLength(e, k) && !keyWaitsForLookup(input, e, k)) plan.push(`alt key ${e.schemaName}.${k.schemaName}`);
    }
  }

  // In the order the apply creates them - a lookup labelled in several languages goes first - so the plan lists
  // the steps in the order the run takes them (entity-provision.js relationshipsInCreateOrder).
  for (const rel of relationshipsInCreateOrder(input)) {
    if (rel.type === 'OneToMany') {
      plan.push(`relationship 1:N ${rel.referenced}->${rel.referencing}`);
    } else if (rel.type === 'ManyToMany') {
      plan.push(`relationship N:N ${rel.entity1}<->${rel.entity2}`);
    }
  }

  // The alternate keys over a lookup one of them makes.
  for (const e of input.entities || []) {
    for (const k of e.alternateKeys || []) if (!keyWaitsForNameLength(e, k) && keyWaitsForLookup(input, e, k)) plan.push(`alt key ${e.schemaName}.${k.schemaName}`);
  }

  // After the relationships: where provisionDataModel sets the length of a table it creates (computeTotal counts the step too).
  for (const e of input.entities || []) {
    if (askedPrimaryNameLength(e) !== undefined) plan.push(`primary column length ${e.schemaName}.${e.primaryAttribute.schemaName}`);
  }
  // Then the alternate keys over a name column whose length is set: the apply makes such a key once that length is right
  // (keyWaitsForNameLength, which depends on what the key's label is sent as and not on the language), where a table it creates has it.
  // A key labelled in several languages that the environment made the name column too long to fit beside is made there too, which only the
  // environment can say, so the plan lists it with its table and the apply makes it after the length step. computeTotal counts them with the other keys.
  for (const e of input.entities || []) {
    for (const k of e.alternateKeys || []) {
      if (keyWaitsForNameLength(e, k)) plan.push(`alt key ${e.schemaName}.${k.schemaName}`);
    }
  }

  if (opts.sampleData && input.sampleData) {
    // A key on a column the document does not declare is said first: the run reads its type, and what it finds decides how the rows are found.
    const tables = sampleKeyTables(input);
    const unkeyed = new Set(unkeyedSampleTables(input, tables).map((t) => t.table));
    const notes = new Map(tables.map((t) => [t.table, (sampleKeyNote(t.e, t.records, input) || (unkeyed.has(t.table) ? ` (${statesOwnIds(t.e, t.records) ? 'not found by the ids they state' : 'no key'}: added only while the table is empty)` : '')) + idTwiceNote(t.e, t.records)]));
    for (const [entityKey, records] of Object.entries(input.sampleData)) {
      if (Array.isArray(records) && records.length > 0) {
        plan.push(`${records.length} record(s) -> ${entityKey}${notes.get(entityKey) || ''}`);
      }
    }
  }

  return plan;
}

// The structured result from the captured maps.
// dataModel.entities is { [schemaName]: { logicalName, entitySetName, metadataId? } }, turned into the array shape
// [{ schemaName, logicalName, entitySetName, metadataId? }]; the columns and relationships are the captured values, with a fallback
// derived from the input for one that existed already (and so was not captured).
function assembleResult(spec, dataModel, sampleResult) {
  const entities = Object.entries(dataModel.entities || {}).map(([schemaName, data]) => ({
    schemaName,
    logicalName: data.logicalName,
    entitySetName: data.entitySetName,
    metadataId: data.metadataId,
  }));

  const columns = [];
  for (const e of spec.entities) {
    const capturedCols = dataModel.columns[e.schemaName] || [];
    const capturedMap = new Map(capturedCols.map((c) => [c.schemaName, c]));
    for (const c of e.columns || []) {
      if (c.type !== 'Lookup') {
        const captured = capturedMap.get(c.schemaName);
        if (captured) {
          columns.push({
            table: e.schemaName.toLowerCase(),
            schemaName: c.schemaName,
            logicalName: captured.logicalName,
            metadataId: captured.metadataId,
          });
        } else {
          // Fallback for existing/uncaptured columns
          columns.push({
            table: e.schemaName.toLowerCase(),
            schemaName: c.schemaName,
            logicalName: c.schemaName.toLowerCase(),
          });
        }
      }
    }
  }

  const relationships = [];
  const capturedRelMap = new Map(dataModel.relationships.map((r) => [r.schemaName.toLowerCase(), r]));
  for (const r of spec.relationships || []) {
    let schema;
    if (r.type === 'OneToMany') {
      schema = r.schemaName || `${r.referenced}_${r.referencing}`;
      const captured = capturedRelMap.get(schema.toLowerCase());
      if (captured) {
        relationships.push({
          kind: '1n',
          schemaName: captured.schemaName,
          metadataId: captured.metadataId,
          lookupLogicalName: captured.lookupLogicalName,
        });
      } else {
        // Fallback for existing/uncaptured relationships
        relationships.push({
          kind: '1n',
          schemaName: schema,
        });
      }
    } else if (r.type === 'ManyToMany') {
      schema = r.schemaName || `${r.entity1}_${r.entity2}`;
      const captured = capturedRelMap.get(schema.toLowerCase());
      if (captured) {
        relationships.push({
          kind: 'nn',
          schemaName: captured.schemaName,
          metadataId: captured.metadataId,
        });
      } else {
        // Fallback for existing/uncaptured relationships
        relationships.push({
          kind: 'nn',
          schemaName: schema,
        });
      }
    }
  }

  return {
    ok: true,
    solution: spec.solution.uniqueName,
    entities,
    columns,
    relationships,
    records: sampleResult.records || {},
  };
}

/** Whether a run of `document` adds sample rows without a key, with one on an undeclared column, two that state one id, or some with an inactive status reason, which the environment's checkSampleRows decides on before the first write. */
const checksSampleRows = (document, sampleData) => Boolean(sampleData && document.sampleData && sampleKeyTables(document).some((t) => t.ask || (t.problem && t.problem.kind === 'unkeyed') || idStatedTwice(t.e, t.records, t.table) || inactiveStatusRows(document, t.e, t.records).length > 0));

/**
 * The run over the operation's ports, each method read once here (takePorts).
 * @param {object} ports - { environment } (engine/contract/entities-provision-ports.js)
 * @returns {{ provision(request: object): Promise<object> }} provision({ document, sampleData, languageCode }) - `document` a
 *   checked document the run may hand on (its own copy) - answers the assembled result
 */
function entitiesProvisionRun(ports) {
  const { environment } = takePorts('entitiesProvisionRun', ports, ENTITIES_PROVISION_PORTS);
  async function provision({ document: input, sampleData, languageCode }) {
    const opts = { sampleData };
    const rowCheck = checksSampleRows(input, sampleData) ? takePorts('entitiesProvisionRun', ports, ENTITIES_PROVISION_ROW_CHECK).environment : null;
    const total = computeTotal(input, opts);
    const runner = makeRunner({ emit: (event) => environment.emit(event), total });

    // Convert input to spec shape expected by the shared core
    const spec = {
      solution: input.solution,
      entities: input.entities,
      relationships: input.relationships || [],
      globalChoices: input.globalChoices || [],
      sampleData: input.sampleData,
      // Carried through so a caller can pin the label LCID here exactly as an App Spec can. Without
      // it the field would be silently dropped on this path while working on the build path.
      ...(input.languageCode !== undefined ? { languageCode: input.languageCode } : {}),
    };

    // A localized label in a language the organization has not provisioned stops here, before the publisher and the
    // solution are created, rather than in the data-model phase after them (same check and halt as there; an
    // unreadable language list does not stop the build). The data-model phase is told, so the list is read once.
    await environment.checkLocalizedLabelLanguages(spec);

    // Sample rows with no key are asked about here too, before the solution: a table that cannot be read stops the run with nothing written.
    const addsRows = Boolean(opts.sampleData && spec.sampleData);
    const unkeyed = rowCheck ? await rowCheck.checkSampleRows(spec) : null;

    await environment.provisionSolution({ runner, solution: spec.solution });

    // The host threads its `warn`, so a fallback to the default label LCID is REPORTED here too: this command is the genpage
    // create flow's data-model path, so without it a non-English org would hit an opaque "language code 1033 is not a valid
    // language for this organization" with no diagnostic. An explicit override the org has not provisioned fails before any
    // write (the host's provisioned-language read), as on the build path.
    const dataModel = await environment.provisionDataModel({ runner, spec, apply: true, languageCode, localizedLabelsChecked: true });

    let sampleResult = { records: {} };
    if (addsRows) {
      sampleResult = await environment.provisionSampleData({ runner, spec, dataModel, unkeyed });
    }

    return assembleResult(spec, dataModel, sampleResult);
  }
  return Object.freeze({ provision });
}

module.exports = { validateProvisionInput, computeTotal, buildPlan, assembleResult, checksSampleRows, entitiesProvisionRun };
