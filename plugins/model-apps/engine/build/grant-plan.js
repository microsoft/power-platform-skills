'use strict';
// A live dry run's grant lines: what the environment says now about the roles and tables the build would grant on, read as the apply's
// admission reads it (engine/build/grant-admission.js readGrantFacts) and decided as it decides (settleGrantDecision, with the keys
// the dry run was given), so the dry run and the apply cannot disagree on a fact both read.
//
// Read only: the reader handed to discovery is a GET of the dry run's own client (engine/transport/dataverse-requests.js
// requestClientOf) and nothing else, so no write capability reaches it. It runs last in engine/build/writer/plan.js annotateLivePlan;
// when that annotation fails earlier, the grant lines keep their offline text and the plan says the live plan is unavailable.
//
// What is printed, in order of precedence:
//   - a condition on which the apply would refuse (an ambiguous or missing role, a same-name role the SDK would not adopt, a business
//     unit that is not there, an approved grant whose privilege also reaches another table, and a role, caller or business unit that
//     could not be read, which the apply refuses too): that refusal, and no grant line, since no key would let the apply proceed;
//   - otherwise each line labelled with the fact read for it (engine/features/security/grant-approval.js grantPlanLines), a grant the
//     role already holds marked as needing no approval;
//   - a table that could not be read gets no label: its line needs its key, as the apply's does (an unread table is not one the
//     build can show it created), never the conditional sentence that only a confirmed-absent table earns.
// A refusal shown here is the apply's own decision over the same facts; nothing read is dropped before it is decided, so a live
// observation that would make the apply refuse is never printed as something the apply would do.
const { requestClientOf } = require('../transport/dataverse-requests.js');
const { grantPlanLines } = require('../features/security/grant-approval.js');
const { readGrantFacts, settleGrantDecision, GUARD_HEADLINE } = require('./grant-admission.js');
const { grantStanding, wholePersonas } = require('./grant-standing.js');
const { forwardedHeaders } = require('./privilege-map.js');
const { canonicalPersonaName } = require('../contract/app-spec.js');

const lower = (v) => String(v).trim().toLowerCase();

// A GET of the dry run's client, answering `{ status, data }` as admission's reader does. A thrown request becomes status 0
// (unread, rather than evidence of absence). The only caller-supplied extra header this reader forwards is `Consistency: Strong`,
// on the map request and a read of several tables' definitions (privilege-map.js `forwardedHeaders`).
function getOnly(provision) {
  const client = requestClientOf(provision);
  return async (apiPath, options) => {
    if (!client || typeof client.get !== 'function') return { status: 0, data: null };
    try {
      const headers = forwardedHeaders(apiPath, options);
      const res = await (headers ? client.get(apiPath, { headers }) : client.get(apiPath));
      return { status: res && typeof res.status === 'number' ? res.status : 0, data: res ? res.body : null };
    } catch {
      return { status: 0, data: null };
    }
  };
}


/**
 * The grant lines of a live dry run, in place of `items`' offline labels (each `{ phase: 'security', label }`).
 * @param {Array<{ phase: string, label: string }>} items the plan's grant items, replaced in place
 * @param {object} spec
 * @param {{ provision: object, approved?: Set<string>, firstBuild?: Function }} ports `firstBuild` as admission takes it (grant-first-build.js)
 */
async function labelGrantPlan(items, spec, { provision, approved, firstBuild }) {
  const read = getOnly(provision);
  const ports = {
    read,
    callerId: async () => { const who = await read('WhoAmI'); return who.status === 200 && who.data ? who.data.UserId : undefined; },
  };
  const given = { approved: approved instanceof Set ? approved : new Set() };
  const recorded = firstBuild ? firstBuild() : null;
  const seen = await readGrantFacts(spec, { ...ports, keyed: given.approved.size > 0, rows: !!recorded });
  given.made = recorded ? await require('./grant-first-build.js').firstBuildTables(spec, seen, { read, approved: given.approved, recorded }) : new Map();
  const { facts, ...decided } = await settleGrantDecision(spec, seen, ports, given);
  const refusals = decided.refusal && decided.refusal.lines[0] === GUARD_HEADLINE ? decided.refusal.lines.slice(1) : [];
  let labels;
  if (refusals.length) {
    labels = refusals.map((line) => `The apply refuses: ${line}`);
  } else {
    const personas = new Map(facts.personas.map((f) => [lower(f.name), f.state]));
    const { held } = grantStanding(spec, facts);
    const whole = await wholePersonas(spec, facts, read);
    labels = grantPlanLines(spec, {
      persona: (p) => {
        const name = lower(canonicalPersonaName(p));
        const state = personas.get(name);
        if (state === 'reuse' && whole.has(name)) return 'unchanged';
        if (state === 'reuse' && (spec.businessProcessFlows || []).some((f) => ((f && f.securityRoles && f.securityRoles.personas) || []).some((x) => lower(x) === name))) return 'withFlow';
        return state === 'new' || state === 'reuse' ? state : undefined;
      },
      held: (g) => held.has(g.key),
      firstBuild: (g) => g.source === 'persona' && given.made.has(g.table) && given.made.get(g.table).id === (facts.tables.get(g.table) || {}).metadataId,
      roleGrant: (index) => {
        const f = facts.roleGrants.find((x) => x.index === index);
        return f && f.state === 'resolved' ? `existing role${f.managed ? ', managed' : ''}` : undefined;
      },
      table: (name) => { const f = facts.tables.get(name); return f && (f.presence === 'present' || f.presence === 'absent') ? f.presence : undefined; },
    });
    // What goes, as the apply says it before it writes. A missing approval stops the apply first, and the lines above name its key.
    labels.push(...(facts.takes || []));
  }
  items.splice(0, items.length, ...labels.map((label) => ({ phase: 'security', label })));
}

module.exports = { labelGrantPlan, getOnly };
