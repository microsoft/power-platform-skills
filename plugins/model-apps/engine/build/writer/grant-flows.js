'use strict';
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);
// What the process flows given to a persona add to its role, for the write boundary (./grant-boundary.js): each flow's backing table, read
// back once and kept for the whole build, and the fixed accesses the build gives on it.
//
// Replacing a persona's privileges takes away what the replacement does not name, so the access of its flows that the role holds is put into
// it. A flow that does not read back is UNKNOWN, never a flow that adds nothing: a role would lose that access on the strength of a refused
// read. What is unknown is therefore named to the caller, which then replaces nothing.
//
// A flow this run did not build has no step that gives its access. It is looked for once by its table and name, only when a role is about
// to be replaced.
const { compileRolePrivileges } = require('../../features/security/role-privileges.js');
const { canonicalEnvironment } = require('../grant-admission.js');
const { readTableFacts } = require('../grant-tables.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { hasMoreOf } = require('../../support/query-completeness.js');
const { GUID_RE, lower, WRITE_VERBS, apiRootOf, readOver } = require('./grant-requests.js');
// A flow's backing-table grant: these accesses, at organization depth (the only depth the platform allows on that org-owned table). The
// list is frozen where it is defined (contract/app-spec.js), so the privileges a flow call may carry are always those four, whenever and
// in whatever order modules load.
const FLOW_ACCESSES = require('../../contract/app-spec.js').BPF_ROLE_ACCESS;
const FLOW_SCOPE = 'organization';

/**
 * @param {{ verdict: object, checkedView: Function, flowIdOf: Function, flowTableOf: Function, Refusal: Function }} input `flowIdOf` and
 *   `flowTableOf` answer, for a recorded flow, the workflow id and the backing table this run's flow phase built or settled it with;
 *   `flowPhaseRan` is false when the run's phases leave the flow phase out
 */
function createFlowTables({ verdict, checkedView, flowIdOf, flowTableOf, flowPhaseRan = true, frozenFlows = new Map(), Refusal }) {
  // A flow -> the one grant frozen for it: the workflow id it was read by, its table's stored unique name, that table's MetadataId, and
  // the fixed accesses at organization depth. `why` is set on one known only by the table the flow phase recorded (byRecordedTable) or by an
  // earlier reading (flowGrant): it says what could not be read, and such a grant may only find the access already there. A flow is its table (lower case) and its name
  // kept as that pair (a map per table, then by name), never joined into one text: a name may hold any character a joining one would,
  // and two flows must never share a grant.
  const frozenFlow = (flow, entity) => (frozenFlows.get(lower(entity)) || new Map()).get(String(flow));
  const freezeFlow = (flow, entity, workflowId, table, fact, why) => {
    if (!frozenFlows.has(lower(entity))) frozenFlows.set(lower(entity), new Map());
    const grant = Object.freeze({ workflowId: lower(workflowId), entity: lower(entity), table, metadataId: fact.metadataId, privileges: fact.privileges, accesses: FLOW_ACCESSES, scope: FLOW_SCOPE, why });
    frozenFlows.get(lower(entity)).set(String(flow), grant);
    return grant;
  };

  // A flow's backing table, read back by the workflow id this invocation's flow phase built or settled (never by the flow's name, never
  // from a guess). The row must be that flow's DEFINITION: a business process flow (category 4), the definition and not an activated
  // copy (type 1), a business flow and not a task flow (businessprocesstype 0), on the flow's declared table - the same filter the flow
  // phase reads definitions with (engine/features/bpf/bpf-def.js). Each of the three must read back as that number: a field the row
  // leaves out, or answers as null or empty, is no evidence of its value (`Number(null)` is 0, which would pass for a business flow).
  // Its stored `uniquename` is the backing table's logical name, used as stored: a flow made elsewhere or renamed keeps its original
  // one. That table is then read, in the same reading view, and must be a process-flow table (`IsBPFEntity`); its MetadataId is kept,
  // and the grant later sent on it must find the same incarnation (grant-boundary.js expectation). Answers `{ table, fact }`, or
  // `{ why, unread }` when any of that does not read back exactly; `unread` when no answer came, rather than one that says otherwise.
  // `workflowId` undefined asks by the flow's table and name instead (the filter the flow phase finds a flow with), and then answers
  // `{ rows: 0 }` when no such flow is there; any one row is held to the same checks.
  async function readDefinition(workflowId, entity, flow) {
    const noDefinition = { why: `the definition of process flow '${flow}' could not be read`, unread: true };
    // A view of the SDK that may only read: the workflow query goes through it, and the first read names the Web API root the table
    // is then read on, so the table read is made on the same environment and API version as the SDK's own reads.
    const seen = { transport: undefined, root: undefined };
    const reader = checkedView((transport) => {
      const view = {
        get: async (...args) => {
          if (!seen.transport) { seen.transport = transport; seen.root = apiRootOf(args[0]); }
          return transport.get(...args);
        },
      };
      for (const verb of WRITE_VERBS) view[verb] = async () => { throw new Refusal('a write while a flow was read back'); };
      return view;
    });
    if (!reader) return noDefinition;
    const select = ['workflowid', 'category', 'type', 'businessprocesstype', 'primaryentity', 'uniquename'];
    const asked = workflowId === undefined
      ? { select: [...select, 'name'], filter: require('../../features/process-flows/bpf-def.js').bpfFilter(flow, entity), top: 2 }
      : { select, filter: `workflowid eq ${odataGuid(workflowId).toLowerCase()}`, top: 2 };
    let rows;
    try {
      // Read where the SDK places the member (support/sdk-families.js): the records family holds the session's own queryRecords, so
      // this is the request the member by name sent, sent at the same point; a flat test double answers itself as the family.
      rows = await familiesOf(reader).records.queryRecords('workflow', asked);
    } catch {
      return noDefinition;
    }
    if (!Array.isArray(rows)) return noDefinition;
    // An answer that names a next page is not the whole of it: no row in it does not say that the flow is not there, nor one that it is the only one.
    if (workflowId === undefined && hasMoreOf(rows) === true) return { why: `the lookup of process flow '${flow}' was cut short`, unread: true };
    if (workflowId === undefined && !rows.length) return { rows: 0 };
    if (workflowId === undefined && rows.length > 1) return { why: `more than one process flow '${flow}' is on table '${entity}'` };
    const row = rows[0] || {};
    const is = (value, n) => typeof value === 'number' && value === n;
    const definition = rows.length === 1 && is(row.category, 4) && is(row.type, 1) && is(row.businessprocesstype, 0);
    const itself = workflowId === undefined ? GUID_RE.test(row.workflowid) && lower(row.name || '') === lower(flow) : lower(row.workflowid || '') === lower(workflowId);
    if (!definition || !itself || lower(row.primaryentity || '') !== lower(entity) || typeof row.uniquename !== 'string' || !row.uniquename
      || !seen.root || canonicalEnvironment(seen.root) !== verdict.environment) return { why: `process flow '${flow}' did not read back as that flow's definition` };
    const table = lower(row.uniquename);
    const fact = await readTableFacts(readOver(seen.transport, seen.root), table, { bpf: true });
    if (fact.presence === 'unknown') return { why: `the table '${table}' of process flow '${flow}' could not be read`, unread: true };
    if (fact.presence !== 'present' || fact.bpfEntity !== true) return { why: `the table '${table}' of process flow '${flow}' did not read back as a process flow's table` };
    return { table, fact };
  }

  // One flow, as this build knows it: its frozen grant, or `{ why, unread }`. The first reading holds for the build, since a persona's
  // role may have been compared with it: a later one that names another table, or asks by another id, is refused. A later one that gets
  // no answer leaves the first standing as what the flow's table was, which shows that a role holds the access and no more: the frozen
  // grant carries `why` from then on, so its own step gives nothing a role lacks. The comparison is told `why` too, unless the flow
  // was read in this run (`readHere`; `frozenFlows` outlives a run that is made again): a role is then not replaced on the strength of an
  // earlier run's reading.
  const readHere = new Set(); // the pairs [table, flow] as JSON text, which keeps two pairs apart whatever a name holds
  async function flowGrant(workflowId, entity, flow) {
    if (typeof workflowId !== 'string' || !GUID_RE.test(workflowId) || typeof entity !== 'string' || !entity) return { why: `process flow '${flow}' was not built in this run` };
    const other = { why: `process flow '${flow}' is not the one this build read first` };
    if ((frozenFlow(flow, entity) || { workflowId: lower(workflowId) }).workflowId !== lower(workflowId)) return other;
    const now = await readDefinition(workflowId, entity, flow);
    const first = frozenFlow(flow, entity);
    const pair = JSON.stringify([lower(entity), String(flow)]);
    if (!now.table) {
      if (!now.unread || !first) return now;
      const standing = freezeFlow(flow, entity, workflowId, first.table, first, now.why);
      return readHere.has(pair) ? { ...standing, why: undefined } : standing;
    }
    if (first && (first.table !== now.table || first.metadataId !== now.fact.metadataId)) return other;
    readHere.add(pair);
    return freezeFlow(flow, entity, workflowId, now.table, now.fact);
  }
  const flowBackingTable = async (workflowId, entity, flow) => (await flowGrant(workflowId, entity, flow)).table;

  // A flow whose definition got no answer, by the table the flow phase recorded for it. That is enough to see that a role already holds
  // the flow's access, which then needs no request; it is not enough to give the access to a role that does not (`why` stays set).
  async function byRecordedTable(f, why, read) {
    const table = flowTableOf(f);
    if (typeof table !== 'string' || !table) return undefined;
    const fact = await readTableFacts(read, lower(table), { bpf: true });
    return fact.presence === 'present' && fact.bpfEntity === true ? freezeFlow(f.name, f.entity, flowIdOf(f), lower(table), fact, why) : undefined;
  }

  // A flow this run did not build, by its table and name, once for the run. None there when the flow phase was left out of the run: the
  // flow has no access to keep. None there although the flow phase ran and passed it over (an earlier change of it is not proved yet, and
  // its row may not be visible): unknown.
  const unbuilt = new Map(); // recorded flow -> the promise of its grant
  async function lookUp(f) {
    const now = await readDefinition(undefined, f.entity, f.name);
    if (now.table) return { table: now.table, metadataId: now.fact.metadataId, privileges: now.fact.privileges, accesses: FLOW_ACCESSES, scope: FLOW_SCOPE };
    if (now.rows === 0 && !flowPhaseRan) return {};
    return { why: `process flow '${f.name}' was not built in this run, and ${now.why || 'it was not found'}` };
  }
  const byName = (f) => { if (!unbuilt.has(f)) unbuilt.set(f, lookUp(f)); return unbuilt.get(f); };

  /**
   * What the recorded `flows` give a role: `added`, Map<privilege id, depth>, and `unknown`, one phrase for each flow of which that is not
   * proved. A flow in `unknown` may still be in `added` (byRecordedTable): a role that holds all of it is seen to be unchanged, and any
   * other must not be replaced. `ids`, [[table, id], ...], names every table `added` is on: the last read compares it (grant-recreated.js).
   */
  async function flowPrivileges(flows, read) {
    const added = new Map();
    const ids = [];
    const unknown = [];
    const grants = await Promise.all(flows.map((f) => (flowIdOf(f) === undefined ? byName(f) : flowGrant(flowIdOf(f), f.entity, f.name))));
    for (const [i, f] of flows.entries()) {
      const grant = grants[i].unread ? await byRecordedTable(f, grants[i].why, read) : grants[i];
      let why = grants[i].why;
      if (grant && grant.table) {
        ids.push([grant.table, grant.metadataId]);
        const requests = grant.accesses.map((access) => ({ entity: grant.table, access: [access], scope: grant.scope }));
        try { for (const [id, v] of compileRolePrivileges(requests, new Map([[grant.table, grant.privileges]]))) added.set(id, v.depth); } catch { why = why || `the privileges of the table '${grant.table}' of process flow '${f.name}' could not be read`; }
      }
      if (why) unknown.push(why);
    }
    return { added, ids, unknown };
  }

  return { frozenFlow, flowBackingTable, flowPrivileges };
}

/** The records of flow grants that are not made. `personaKeys`: persona (lower case) -> the keys its withheld call carried. */
function flowsWithheld({ recordWithheld, personaKeys }) {
  // A flow whose backing table could not be read back: no persona it names is granted access to it, and each is said in a record of its
  // own, so every persona whose access was not granted is named by a record.
  const flowWithheld = (name, personas = []) => {
    const reason = 'the flow could not be read back as that table\'s business process flow definition';
    // A flow names at least one persona (the spec gate refuses an empty list); were it none, the flow itself is still recorded.
    for (const persona of personas.length ? personas : [undefined]) {
      const whose = persona === undefined ? '' : ` for persona '${persona}'`;
      recordWithheld({ call: 'flow', name: String(name), persona, reason, lines: [`Access to the backing table of flow '${name}'${whose} was not granted: ${reason}. No request was sent for it; changes already sent may remain; the run is incomplete.`] });
    }
  };
  // A flow's grant to a persona whose own role call was withheld: it is withheld with it, and said with the keys that persona's call
  // carried, since that call is why it was not sent.
  const flowPersonaWithheld = (name, persona) => {
    const reason = `persona '${persona}' was withheld`;
    recordWithheld({ call: 'flow', name: String(name), persona, reason, keys: personaKeys.get(lower(persona)) || [], lines: [`Access to the backing table of flow '${name}' for persona '${persona}' was not granted: ${reason}. No request was sent for it; the run is incomplete.`] });
  };
  return { flowWithheld, flowPersonaWithheld };
}

// Only the exact privilege request bound to the flow's first verified table may be sent.
const sameFlowRequests = (requests, frozen) => Array.isArray(requests) && requests.length === 1 && !!requests[0] && typeof requests[0] === 'object'
  && Object.keys(requests[0]).sort().join() === 'access,entity,scope' && lower(requests[0].entity) === frozen.table && requests[0].scope === frozen.scope
  && Array.isArray(requests[0].access) && requests[0].access.length === frozen.accesses.length && requests[0].access.every((a, i) => a === frozen.accesses[i]);
module.exports = { createFlowTables, sameFlowRequests, flowsWithheld };
