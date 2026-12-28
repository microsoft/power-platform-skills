'use strict';
// The write boundary of the security phase's grants (engine/build/writer/security.js): the last check of every privilege action an
// admitted apply sends. Admission (engine/build/grant-admission.js) decided, from reads alone, which grants may be sent and on which
// role; this module makes each privilege request that actually leaves keep to that decision, because four things can change between
// the two:
//   * a table the build was to create in this invocation may not have been confirmed as created (its create's answer was lost, or
//     someone else made it meanwhile), and only this invocation's own acknowledged create of that same table (its MetadataId, kept in
//     memory beside `createdTables`) exempts a grant on it from an approval key;
//   * a role can lose access it held when admission read it, and a grant admitted without a key because the role held it would then give
//     that access anew. So what an existing role holds is read again immediately before the privilege request: a grant it still holds is
//     not sent (nothing is, when that is all the call would change), and one it no longer holds, or whose role cannot be read, is
//     refused with its key unless that key was given. The write itself carries no condition (the service offers none), so access taken
//     away after this last read can come back with a replacement that narrows something else;
//   * a table can be replaced while a call runs (the SDK reads its privilege metadata, then sends), so each needed incarnation is read
//     again immediately before the privilege request is let through. That is a check at the boundary, not an atomic server guarantee;
//   * the vendored SDK's `createPersonaRole` can select a different role after a failed create and then replaces
//     its privileges and adds memberships before it returns, so its answer is checked too late. Each persona call therefore runs over
//     its own transport view (`sdk.withTransport`) that lets through only the writes admission allowed, bound to the admitted reusable
//     role id or to the id this call's own single role POST was acknowledged with, and closes for good at its first refusal, even if the
//     SDK catches the error.
// Each view observes the SDK's send and its answer; whether a request was physically dispatched is what the tests' recorder checks.
// Nothing is counted in the client's pre-dispatch hand-off, which can run twice for one write.
const { declaredGrants, SCOPE_ORDER } = require('../../features/security/grant-approval.js');
const { compileRolePrivileges, privilegesBeyond, samePrivileges } = require('../../features/security/role-privileges.js');
const { readRolePrivileges } = require('../grant-standing.js');
const { readTableFacts, checkPrivilegeScope, isAdmitted, personaDeclaration, roleGrantDeclaration, canonicalEnvironment, SDK_ROLE_MARKER, ROLE_GRANT_UNAUTHORIZED } = require('../grant-admission.js');
const { BuildHalt } = require('./common.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { isServiceProtectionRefusal, createNotDispatched, writeNotDispatched } = require('../../transport/answer-evidence.js');
const { privilegeMapReadNeeded, readPrivilegeMap, privilegeTablesOf } = require('../privilege-map.js');
const { GUID, GUID_RE, lower, snapshotBody, snapshotOptions, WRITE_VERBS, apiPathOf, acknowledgedRoleId, apiRootOf, readOver, exactRoleCreate, exactMembership, exactPrivileges, privilegeIdOf, vectorOf, sameVector } = require('./grant-requests.js');
// A flow's backing-table grant: these accesses, at organization depth (the only depth the platform allows on that org-owned table). The
// list is frozen where it is defined (contract/app-spec.js), so the privileges a flow call may carry are always those four, whenever and
// in whatever order modules load.
const FLOW_ACCESSES = require('../../contract/app-spec.js').BPF_ROLE_ACCESS;
const FLOW_SCOPE = 'organization';

const is2xx = (res) => !!res && typeof res.status === 'number' && res.status >= 200 && res.status < 300;

const PARTIAL = 'The refused request was not sent. An earlier role create, privilege replacement or individual membership add may already have succeeded. Remaining operations were withheld; the run is incomplete.';
const LOST_CREATE = 'The role create was sent but could not be confirmed; replacement and assignments were withheld.';

// What is known about a screened request that did not complete, said from the evidence of its dispatch and its answer, never from its
// status class alone: `blocked` it was not sent (the view refused it, or the transport proved it never left); `rejected` the service
// answered a definitive refusal (a 4xx; a 429 only with the service protection limits' code, http-client.js isAmbiguousAnswer);
// `unconfirmed` it was answered but not in a way that says whether it ran (a 5xx, any other 429); `uncertain` whether it even left is
// unknown (a transport failure); `invalid` it succeeded with a result other than the one this build checked. The first outcome of a call
// is kept: a later write the SDK attempts after it (a fallback) is refused, and does not change what is said.
const TAIL = { persona: 'Remaining operations were withheld; the run is incomplete.', additive: 'Earlier changes may remain; the run is incomplete.' };
function outcomeText(outcome, call) {
  const tail = TAIL[call];
  switch (outcome && outcome.kind) {
    case 'rejected': return `The request was sent and the service rejected it (HTTP ${outcome.status}). Earlier changes may remain; ${call === 'persona' ? 'remaining operations were withheld; ' : ''}the run is incomplete.`;
    case 'unconfirmed': return `The request was sent but its result could not be confirmed; it may have been applied. ${tail}`;
    case 'uncertain': return `The request may have been sent; its result could not be confirmed. ${tail}`;
    case 'invalid': return `The request was sent, but its result did not match what this build checked; it may have been applied. ${tail}`;
    default: return call === 'persona' ? PARTIAL : 'The refused request was not sent. Changes already sent may remain; the run is incomplete.';
  }
}
const is4xx = (status) => typeof status === 'number' && status >= 400 && status < 500;
// The outcome of an answer the transport returned (`{ status, headers, body }`, http-client.js deliver), or null for a success.
function answerOutcome(res) {
  if (is2xx(res)) return null;
  const status = res && res.status;
  if (status === 429) return isServiceProtectionRefusal({ statusCode: 429, body: res.body }) ? { kind: 'rejected', status } : { kind: 'unconfirmed', status };
  if (is4xx(status)) return { kind: 'rejected', status, message: serviceMessage(res.body) };
  return { kind: 'unconfirmed', status };
}
// The service's own words for a rejection, so the author sees why (an OData error, `{ "error": { "code": "0x80040220", "message": "..." } }`).
const serviceMessage = (body) => {
  const e = body && typeof body === 'object' ? body.error || body.Error : undefined;
  return e && typeof e.message === 'string' && e.message.trim() ? e.message.trim().replace(/\.$/, '') : undefined;
};
// A thrown send is `blocked` only when the transport proved it never left (a create's mark, or any other write's); else whether it
// left is unknown. The view's transport is the SDK's own, which wraps whatever the HTTP client threw in its ConnectionError and keeps
// the client's Error as its `cause` (http-client.js transportError), so the mark is looked for on the error and on its causes. The
// marks are private fields (answer-evidence.js): a wrapper can carry one along, never make one.
const causes = (error) => { const out = []; for (let e = error, n = 0; e && typeof e === 'object' && n < 4; e = e.cause, n += 1) out.push(e); return out; };
const thrownOutcome = (error) => (causes(error).some((e) => createNotDispatched(e) || writeNotDispatched(e)) ? { kind: 'blocked' } : { kind: 'uncertain' });
// What a persona call says of its role create when the create's own result is not known: sent (an answer came that does not confirm
// it), or perhaps sent (the transport cannot say whether it left).
const createText = (outcome) => (outcome && outcome.kind === 'uncertain' ? UNCERTAIN_CREATE : LOST_CREATE);
const UNCERTAIN_CREATE = 'The role create may have been sent; its result could not be confirmed; replacement and assignments were withheld.';

// What a check answers for a checked request that would change nothing (the role holds it all already): it is not sent, and the SDK is
// answered as the platform answers a privilege action that succeeds, 204 with no body.
const ALREADY_HELD = Symbol('already held');
const NOTHING_SENT = Object.freeze({ status: 204, headers: Object.freeze({}), body: undefined });

class GrantBoundaryRefusal extends Error {
  constructor(message) {
    super(`the build withheld this request: ${message}`);
    this.name = 'GrantBoundaryRefusal';
    this.code = 'GRANT_BOUNDARY_REFUSED';
  }
}

/**
 * The boundary of one apply's security phase. `null` when there is nothing to guard (a dry run, or a spec with no persona or grant).
 * @param {{ spec: object, verdict: object, createdTableIds: Map<string,string>|undefined, provision: object }} input
 */
function createGrantBoundary({ spec, verdict, createdTableIds, provision, flowIdOf = () => undefined }) {
  if (!isAdmitted(verdict)) {
    throw new BuildHalt('the security phase was reached without an admitted verdict for its grants, so nothing was sent.', { phase: 'security', code: ROLE_GRANT_UNAUTHORIZED, recoverable: false, retry: RETRY.NEVER });
  }
  const created = createdTableIds instanceof Map ? createdTableIds : new Map();
  const grants = declaredGrants(spec);
  // Every grant this phase will send must be one the decision admitted, matched by its exact key: a grant rebuilt from a spec that
  // changed after admission is not let through as if it needed no approval.
  const admittedKeys = new Set(verdict.grants.map((g) => g.key));
  const stray = grants.filter((g) => !admittedKeys.has(g.key));
  if (stray.length) {
    throw new BuildHalt(`the security phase was handed grants that were not admitted (${stray.map((g) => g.key).join(', ')}), so nothing was sent for them.`, { phase: 'security', code: ROLE_GRANT_UNAUTHORIZED, recoverable: false, retry: RETRY.NEVER });
  }
  // Every withheld call, as a frozen record of what is known about it, said together when the grants end: which call (`persona`,
  // `role-grant` or `flow`) and its name (a flow's record also names its persona), its outcome (`kind`, one of the four the decision says a
  // withheld call is said with: blocked, rejected, unconfirmed, invalid-result; a rejection's HTTP `status`; `dispatch: 'uncertain'` beside
  // an unconfirmed one whose request may never have left), its reason, and every grant key the call carried (`keys`). Those that need an
  // approval are printed as `--authorize` lines by the call's own text; the rest follow under "Grants withheld with it:", so no key a
  // withheld call carried goes unsaid.
  const records = [];
  const PUBLIC_KIND = { invalid: 'invalid-result', uncertain: 'unconfirmed' };
  function recordWithheld({ call, name, persona, outcome, reason, keys = [], approve = [], lines }) {
    const all = [...new Set([...approve, ...keys])];
    const others = all.filter((k) => !approve.includes(k));
    const kind = (outcome && outcome.kind) || 'blocked';
    records.push(Object.freeze({
      call, name, ...(persona !== undefined ? { persona } : {}),
      kind: PUBLIC_KIND[kind] || kind, ...(kind === 'uncertain' ? { dispatch: 'uncertain' } : {}), ...(outcome && outcome.status !== undefined ? { status: outcome.status } : {}),
      reason: String(reason || ''), keys: Object.freeze(all),
      lines: Object.freeze([...lines, ...(others.length ? ['Grants withheld with it:', ...others.map((k) => `  ${k}`)] : [])]),
    }));
  }
  const keysOf = (members) => members.map((m) => m.key).filter((k) => typeof k === 'string' && k);
  // The keys a call carried when admission recorded none for it: the spec's declared grants of that persona or entry.
  const declaredKeys = (source, match) => grants.filter((g) => g.source === source && match(g)).map((g) => g.key);
  const personaKeys = new Map(); // persona name (lower case) -> the keys its withheld call carried: the cause of its flow grants' withholding
  const withheldPersonas = new Set(); // the personas whose role call was withheld: their flow grants are withheld with them
  const boundPersonaIds = new Map(); // persona name (lower case) -> the role id its call completed on, in this invocation
  // A flow -> the one grant frozen for it when its backing table was read back by the workflow id this invocation built or settled: that
  // id, the table's stored unique name, its MetadataId, and the fixed accesses at organization depth. A flow is its table (lower case)
  // and its name kept as that pair (a map per table, then by name), never joined into one text: a name may hold any character a joining
  // one would, and two flows must never share a grant.
  const frozenFlows = new Map(); // table (lower case) -> Map(flow name -> frozen grant)
  const frozenFlow = (flow, entity) => (frozenFlows.get(lower(entity)) || new Map()).get(String(flow));
  const freezeFlow = (flow, entity, grant) => {
    if (!frozenFlows.has(lower(entity))) frozenFlows.set(lower(entity), new Map());
    frozenFlows.get(lower(entity)).set(String(flow), grant);
  };
  // Each persona's flow grant is one call, made once: per flow admission recorded (its record object), the personas (lower case) whose
  // call on that flow's table was made or refused. A persona is told apart within its own flow's set, so no other pair can match it.
  const spentFlowCalls = new Map();
  const calls = verdict.calls;
  // A member whose exemption needs this invocation's own create: conditional at admission and not approved by an exact key up front.
  const needsProof = (m) => m.conditional && !m.approvedUpfront;
  const unproven = (members) => members.filter((m) => needsProof(m) && !created.has(m.table));
  const compileOne = (table, accesses, privileges) => compileRolePrivileges(accesses.map(([access, scope]) => ({ entity: table, access: [access], scope })), new Map([[table, privileges]]));
  const sameContribution = (compiled, contribution) => compiled.size === contribution.length && contribution.every(([id, depth]) => compiled.has(id) && compiled.get(id).depth === depth);

  // What one privilege request may carry, decided from the call's recorded members (verdict.calls) and read immediately before it is let
  // through. A member admission read present must still be that incarnation (its MetadataId) and must still compile to the privilege ids
  // and depths admission recorded for it; a member whose table this run creates must be this invocation's own acknowledged create of it,
  // unless its key was approved up front; every needed table is read now, the privilege scope proved on this moment's metadata, and the
  // vector is the members' compiled union. Nothing in it comes from the spec object the SDK was handed: a spec changed after admission
  // makes a request that does not match, which is refused. `bpfTables` are flow backing tables, which must be process-flow tables.
  // `roleId` is the role the request is on when that role existed before this call; what it holds is then read after the tables, and the
  // answer says which privileges of the vector are beyond it (`beyond`) and whether the role holds exactly the vector (`same`).
  async function expectation(members, read, { bpfTables = [], roleId } = {}) {
    const tables = [...new Set(members.map((m) => m.table))];
    const bpf = new Set(bpfTables.map(lower));
    const facts = new Map();
    for (const t of tables) facts.set(t, await readTableFacts(read, t, { bpf: bpf.has(t) }));
    const lost = members.filter((m) => needsProof(m) && (!created.has(m.table) || !facts.get(m.table) || facts.get(m.table).presence !== 'present' || facts.get(m.table).metadataId !== created.get(m.table)));
    if (lost.length) return { lost };
    const unread = tables.find((t) => facts.get(t).presence !== 'present');
    if (unread) return { problem: `the table '${unread}' could not be read completely` };
    const ordinary = tables.find((t) => bpf.has(t) && facts.get(t).bpfEntity !== true);
    if (ordinary) return { problem: `the table '${ordinary}' is not a business process flow's table` };
    // A flow's backing table must still be the incarnation the build read back as a process-flow table: the flag alone does not show
    // that another process-flow table has not taken its name since.
    const moved = members.find((m) => m.injected && bpf.has(m.table) && (!m.metadataId || facts.get(m.table).metadataId !== m.metadataId));
    if (moved) return { problem: `the table '${moved.table}' is not the one this build checked` };
    for (const m of members) {
      if (!m.contribution) continue;
      const now = facts.get(m.table);
      if (now.metadataId !== m.metadataId) return { problem: `the table '${m.table}' is not the one this build checked` };
      let mine;
      try {
        mine = compileOne(m.table, m.accesses, now.privileges);
      } catch (e) {
        return { problem: `the privileges could not be compiled: ${e && e.message ? e.message : e}` };
      }
      if (!sameContribution(mine, m.contribution)) return { problem: `the privileges of '${m.table}' are not the ones this build checked` };
    }
    const covered = new Map();
    const cover = (table, access, scope) => {
      if (!covered.has(table)) covered.set(table, new Map());
      const had = covered.get(table).get(access);
      if (!had || SCOPE_ORDER.indexOf(scope) > SCOPE_ORDER.indexOf(had)) covered.get(table).set(access, scope);
    };
    const requests = [];
    for (const m of members) for (const [access, scope] of m.accesses) { requests.push({ entity: m.table, access: [access], scope }); cover(m.table, access, scope); }
    const privilegesOf = (t) => (facts.get(t) ? facts.get(t).privileges : undefined);
    const metadata = new Map(tables.map((t) => [t, privilegesOf(t)]));
    let compiled;
    try {
      compiled = compileRolePrivileges(requests, metadata);
    } catch (e) {
      return { problem: `the privileges could not be compiled: ${e && e.message ? e.message : e}` };
    }
    // A role is read only when a grant could be held: one on a table this run creates cannot be, nor is the app read compared alone.
    const live = roleId && members.some((m) => !m.conditional && (!m.injected || bpf.has(m.table))) ? await readRolePrivileges(read, roleId) : null;
    const beyond = privilegesBeyond(compiled, live);
    // A grant that needed no key because the role held it goes on only while the role holds it.
    const unheld = members.filter((m) => m.held && !m.approvedUpfront && privilegesBeyond(compileOne(m.table, m.accesses, facts.get(m.table).privileges), live).size);
    if (unheld.length) return { unheld, unread: live === null };
    // The boundary reads the map afresh for each privilege action that gives a role something it does not hold; any other makes no map read.
    // A privilege can come to apply to another table while its source table keeps its MetadataId, so compare with the definitions just read.
    const ids = [...beyond];
    const mapping = privilegeMapReadNeeded(ids) ? privilegeTablesOf(await readPrivilegeMap(read), ids, new Map(tables.filter((t) => facts.get(t).presence === 'present').map((t) => [t, facts.get(t)]))) : { tables: new Map(), disagreeing: new Set() };
    const scopeProblem = checkPrivilegeScope(requests, covered, privilegesOf, (id) => mapping.tables.get(id) || null, mapping.disagreeing, live);
    if (scopeProblem) return { problem: scopeProblem };
    return { vector: new Map([...compiled].map(([id, v]) => [id, v.depth])), beyond, same: (added) => samePrivileges(compiled, live, added) };
  }
  // The access the flows given to this persona add to its role after its own call, each flow read back as its own step reads it. The
  // role of an earlier build holds it, and replacing the persona's set would take it away only to add it again. A flow that was not
  // built in this run, or does not read back, adds nothing here.
  async function flowPrivileges(roleName) {
    const facts = await Promise.all(calls.flows.filter((f) => f.personas.includes(lower(roleName))).map((f) => flowTableFact(flowIdOf(f), f.entity, f.name)));
    try { return new Map(facts.filter(Boolean).flatMap((f) => [...compileOne(f.table, FLOW_ACCESSES.map((a) => [a, FLOW_SCOPE]), f.privileges)])); } catch { return new Map(); }
  }
  // Why a grant admitted without a key, because its role held it, is not let through now.
  const unheldReason = ({ unheld, unread }) => {
    const tables = unheld.map((g) => `'${g.table}'`).join(', ');
    return unread ? `what this role holds now could not be read completely, so its access to ${tables} needs approval`
      : `this role no longer holds the access to ${tables} it held when this build checked it, so granting it needs approval`;
  };

  // A call's first outcome is kept: what it says is decided by the first request that did not complete, not by a later one.
  const close = (state, outcome, why) => {
    state.closed = true;
    if (!state.outcome) state.outcome = outcome;
    if (!state.reason) state.reason = why;
  };
  // One checked request, sent: its body is copied first (snapshotBody), `check(snapshot)` judges the copy (and may refuse) and answers
  // the exact shape it validated, rebuilt from the checked fields alone; that is what is sent, once, with the options the view already
  // copied and judged. A check that answers no shape sends nothing; one that answers ALREADY_HELD ends well without sending. A request
  // that does not complete closes the call with what is known of it.
  async function forward(state, transport, path, body, options, check, what) {
    const send = await check(snapshotBody(body));
    if (!send) throw new GrantBoundaryRefusal('a request whose shape was not validated');
    if (send === ALREADY_HELD) return NOTHING_SENT;
    state.sentAny = true;
    let res;
    try {
      res = await transport.post(path, send, options);
    } catch (e) {
      close(state, thrownOutcome(e), what);
      throw e;
    }
    const failed = answerOutcome(res);
    if (failed) close(state, failed, failed.message ? `${what}: ${failed.message}` : what);
    return res;
  }

  // A transport view that lets through reads, and of the writes only what `allow` answers for; its first refusal closes it for good. The
  // view is an explicit list, not a copy of the transport: `get` is the transport's own, `post` is screened, every other write verb of the
  // SDK's transport refuses, and nothing else the transport carries is reachable through it.
  function viewOver(state, allow) {
    return (transport) => {
      const refuse = (why) => {
        close(state, { kind: 'blocked' }, why);
        throw new GrantBoundaryRefusal(why);
      };
      const view = {
        get: typeof transport.get === 'function' ? (...args) => transport.get(...args) : undefined,
      };
      for (const verb of WRITE_VERBS) {
        view[verb] = async (...args) => {
          if (state.closed) refuse(state.reason || 'an earlier request of this call was refused');
          if (verb !== 'post' || typeof transport.post !== 'function') refuse(`a ${verb} request is not one this call may send`);
          // The options are judged and copied here, once: what `allow` checks and sends is this copy (snapshotOptions).
          const options = snapshotOptions(args[2]);
          if (options === undefined) refuse('a request with options this build did not check');
          if (!apiRootOf(args[0]) || canonicalEnvironment(args[0]) !== verdict.environment) refuse('a request to another environment than the one this build checked');
          return allow(transport, [args[0], args[1], options], refuse);
        };
      }
      // Not frozen: the SDK wraps the transport it is handed in a Proxy that returns its own wrappers, which a frozen target forbids. The
      // view is made fresh for each call and nothing outside that call holds it, so leaving it extensible lends nothing.
      return view;
    };
  }

  // The SDK client a call is sent through: a view of the provisioning SDK whose every request is handed to `wrap`. An SDK that answers
  // itself (no view of its own transport) would send unchecked, so it is treated as one with no view at all: nothing is sent.
  const checkedView = (wrap) => {
    if (typeof provision.withTransport !== 'function') return null;
    const view = provision.withTransport(wrap);
    return view && view !== provision ? view : null;
  };
  const halt = (lines) => new BuildHalt(lines.join('\n'), { phase: 'security', code: ROLE_GRANT_UNAUTHORIZED, recoverable: false, retry: RETRY.NEVER });
  const keyLines = (list) => list.map((g) => `  --authorize ${g.key}`);

  /**
   * One persona call: the SDK client to call `createPersonaRole` on, and `settle(rr, err)`, which answers the bound role id once the
   * call's own record (never the SDK's answer alone) shows it complete, else records the call as withheld and answers undefined.
   */
  function personaCall(persona, roleSpec, roleName) {
    const binding = verdict.personaRoles.get(lower(roleName));
    const record = calls.personas.find((p) => lower(p.name) === lower(roleName));
    const members = record ? record.members : [];
    const state = { closed: false, reason: undefined, createSent: false, createUnconfirmed: false, boundId: binding && binding.kind === 'reuse' ? binding.roleId : undefined, replaced: false };
    // A new role with no privilege at all gets no privilege replacement from the SDK (it returns early), and so may be assigned at once.
    const needsReplacement = !binding || binding.kind === 'reuse' || members.length > 0;
    // Who the role is assigned to is the admitted record's, never the spec object's: `assignTo` lists bare GUIDs, which the SDK may
    // receive braced; compared bare, in lower case.
    const teams = new Set(record ? record.assignTo.teams : []);
    const users = new Set(record ? record.assignTo.users : []);
    const withhold = (reason, approve) => {
      withheldPersonas.add(lower(roleName));
      const keys = record ? keysOf(members) : declaredKeys('persona', (g) => lower(g.target.name) === lower(roleName));
      personaKeys.set(lower(roleName), [...new Set([...(approve || []).map((g) => g.key), ...keys])]);
      const outcome = state.createUnconfirmed ? state.outcome || { kind: 'invalid' } : state.outcome;
      recordWithheld({
        call: 'persona', name: roleName, outcome, reason, keys, approve: (approve || []).map((g) => g.key),
        lines: [`Persona role '${roleName}': ${reason}.`, state.createUnconfirmed ? createText(state.outcome) : outcomeText(state.outcome, 'persona'), ...keyLines(approve || [])],
      });
      return undefined;
    };
    if (!binding || !record) { withhold('this build did not check this role before it wrote'); return { withheld: true }; }
    // The persona the security phase is about to send must be the one admitted: its role's business unit, its assignments, its app access
    // and its grants, compared whole before anything is sent for it.
    if (personaDeclaration(persona) !== record.declaration) { withhold('this persona is not the one this build checked before it wrote'); return { withheld: true }; }
    const early = unproven(members);
    if (early.length) { withhold(`this build could not confirm it created ${early.map((g) => `'${g.table}'`).join(', ')} in this run`, early); return { withheld: true }; }

    const wrap = viewOver(state, async (transport, [path, body, options], refuse) => {
      const p = apiPathOf(path);
      if (/^roles$/i.test(p)) {
        let res;
        try {
          res = await forward(state, transport, path, body, options, (snap) => {
            if (binding.kind !== 'new' || state.createSent) refuse('a role create this build did not check');
            const exact = exactRoleCreate(snap);
            if (!exact || exact.name !== roleName || exact.description !== SDK_ROLE_MARKER || typeof exact['businessunitid@odata.bind'] !== 'string' || lower(exact['businessunitid@odata.bind']) !== `/businessunits(${binding.businessUnitId})`) refuse('a role create other than the one this build checked');
            state.createSent = true;
            return exact;
          }, 'the role create did not complete');
        } catch (e) {
          if (state.createSent && state.outcome && state.outcome.kind === 'uncertain') state.createUnconfirmed = true;
          throw e;
        }
        if (state.outcome && state.outcome.kind === 'unconfirmed') state.createUnconfirmed = true;
        if (is2xx(res)) {
          // Only this create's own acknowledgment binds the new role; a later read of the same name never does.
          const id = acknowledgedRoleId(res, path);
          if (id) state.boundId = id;
          else { state.createUnconfirmed = true; close(state, { kind: 'invalid' }, 'the role create was not acknowledged'); }
        }
        return res;
      }
      const replace = new RegExp(`^roles\\((${GUID})\\)/Microsoft\\.Dynamics\\.CRM\\.ReplacePrivilegesRole$`, 'i').exec(p);
      if (replace) {
        if (!state.boundId || lower(replace[1]) !== state.boundId) refuse('a different role than this build checked');
        if (state.replaced) refuse('a second privilege replacement');
        const res = await forward(state, transport, path, body, options, async (snap) => {
          const exp = await expectation(members, readOver(transport, apiRootOf(path)), { roleId: binding.kind === 'reuse' ? state.boundId : undefined });
          if (exp.unheld) { state.lost = exp.unheld; refuse(unheldReason(exp)); }
          if (exp.lost) { state.lost = exp.lost; refuse(`this build could not confirm it created ${exp.lost.map((g) => `'${g.table}'`).join(', ')} in this run`); }
          if (exp.problem) refuse(exp.problem);
          if (!sameVector(vectorOf(snap), exp.vector)) refuse('privileges other than the ones this build checked');
          // The role holds exactly this set: replacing it would change nothing. Anything else, a removal or a narrower depth included, is
          // the whole replacement, as the SDK compiled it.
          const unchanged = exp.same() || (!exp.beyond.size && exp.same(await flowPrivileges(roleName)));
          return unchanged ? ALREADY_HELD : exactPrivileges(snap);
        }, 'the privilege replacement did not complete');
        if (is2xx(res)) state.replaced = true;
        return res;
      }
      const member = new RegExp(`^(teams|systemusers)\\((${GUID})\\)/(teamroles|systemuserroles)_association/\\$ref$`, 'i').exec(p);
      if (member) {
        const kind = member[1].toLowerCase();
        if ((kind === 'teams') !== (member[3].toLowerCase() === 'teamroles')) refuse('a membership this build did not check');
        if (!state.boundId) refuse('a membership of a role this build did not check');
        if (needsReplacement && !state.replaced) refuse('a membership before the role\'s privileges were set');
        if (!(kind === 'teams' ? teams : users).has(lower(member[2]))) refuse('a membership the spec does not declare');
        const root = apiRootOf(path);
        // The SDK's role membership request names the role absolutely (`{ "@odata.id": "<instance>/api/data/v9.2/roles(<id>)" }`), on the
        // origin the membership is sent to.
        const expected = root ? `${root}/roles(${state.boundId})` : undefined;
        return forward(state, transport, path, body, options, (snap) => {
          const exact = exactMembership(snap);
          if (!expected || !exact || typeof exact['@odata.id'] !== 'string' || lower(exact['@odata.id']) !== lower(expected)) refuse('a membership of a different role than this build checked');
          return exact;
        }, 'a membership add did not complete');
      }
      return refuse(`a request this call may not send (${p.split('?')[0]})`);
    });

    const settle = (rr, err) => {
      if (state.closed || state.createUnconfirmed) {
        return withhold(state.createUnconfirmed ? 'the role create was not acknowledged' : state.reason, state.lost || []);
      }
      if (err) return { error: err };
      const id = rr && typeof rr.roleId === 'string' ? lower(rr.roleId) : undefined;
      const reusedAsAdmitted = !!rr && rr.reused === (binding.kind === 'reuse');
      if (!id || id !== state.boundId || !reusedAsAdmitted || (needsReplacement && !state.replaced)) {
        // An answer that does not match is said as a sent request's result only when this call sent one; an SDK that answered
        // without sending anything sent nothing that could have been applied.
        close(state, { kind: state.sentAny ? 'invalid' : 'blocked' }, 'a different role than this build checked');
        return withhold(state.reason);
      }
      boundPersonaIds.set(lower(roleName), state.boundId);
      return { roleId: state.boundId };
    };
    // The app access the phase reconciles for this role is the admitted record's, not the spec object's.
    return { sdk: checkedView(wrap), settle, appAccess: record.appAccess };
  }

  /**
   * One additive privilege call (cds-maker-sdk `addEntityPrivilegesToRole`, which sends `AddPrivilegesRole`): a `roleGrants` entry, or
   * a flow's backing-table grant to a persona's role. Answers the SDK client to call it on, and `settle(err)`: true when it completed,
   * false when it was withheld (recorded), or `{ error }` for a failure of its own.
   */
  function additiveCall({ roleId, compare = true, roleLabel, members, bpfTables = [], what, entryProblem, call = 'role-grant', name = roleLabel, persona, keys }) {
    const state = { closed: false, reason: undefined, sent: false, ok: false };
    const early = unproven(members);
    const carried = keys || keysOf(members);
    const withhold = (lost, reason) => {
      const because = (g) => state.unheld || `this build could not confirm it created '${g.table}' in this run`;
      const lines = lost && lost.length
        ? lost.map((g) => `Role '${roleLabel}': access to '${g.table}' was not granted: ${because(g)}. Changes already sent may remain; the run is incomplete. To approve it, use: --authorize ${g.key}`)
        : [`${what || `Role '${roleLabel}'`}: ${reason}. ${outcomeText(state.outcome, 'additive')}`];
      recordWithheld({ call, name, persona, outcome: state.outcome, reason: lost && lost.length ? state.unheld || 'this build could not confirm it created the table in this run' : reason, keys: carried, approve: (lost || []).map((g) => g.key), lines });
      return false;
    };
    if (entryProblem) { withhold(undefined, entryProblem); return { withheld: true }; }
    if (early.length) { withhold(early); return { withheld: true }; }
    const wrap = viewOver(state, async (transport, [path, body, options], refuse) => {
      const p = apiPathOf(path);
      const add = new RegExp(`^roles\\((${GUID})\\)/Microsoft\\.Dynamics\\.CRM\\.AddPrivilegesRole$`, 'i').exec(p);
      if (!add || state.sent) refuse(`a request this call may not send (${p.split('?')[0]})`);
      if (lower(add[1]) !== lower(roleId)) refuse('a different role than this build checked');
      const res = await forward(state, transport, path, body, options, async (snap) => {
        const exp = await expectation(members, readOver(transport, apiRootOf(path)), { bpfTables, roleId: compare ? roleId : undefined });
        if (exp.unheld) { state.lost = exp.unheld; state.unheld = unheldReason(exp); refuse(state.unheld); }
        if (exp.lost) { state.lost = exp.lost; refuse('this build could not confirm it created the table in this run'); }
        if (exp.problem) refuse(exp.problem);
        if (!sameVector(vectorOf(snap), exp.vector)) refuse('privileges other than the ones this build checked');
        state.sent = true;
        // Only what the role does not hold: a privilege it holds deeper than declared must not be sent again at the declared depth.
        if (!exp.beyond.size) return ALREADY_HELD;
        const body = exactPrivileges(snap);
        return exactPrivileges({ Privileges: body.Privileges.filter((e) => exp.beyond.has(privilegeIdOf(e))) });
      }, 'the privilege request did not complete');
      if (is2xx(res)) state.ok = true;
      return res;
    });
    // Granted only when this call's own checked request was answered with a success: an SDK that returns without sending it, or with
    // an answer this view did not see succeed, has not granted anything this build can vouch for.
    const settle = (err) => {
      if (state.closed) return withhold(state.lost, state.reason);
      if (err) return { error: err };
      if (!state.ok) { close(state, { kind: 'blocked' }, 'no privilege request was sent for it'); return withhold(undefined, state.reason); }
      return true;
    };
    return { sdk: checkedView(wrap), settle };
  }

  // A flow's backing table, read back by the workflow id this invocation's flow phase built or settled (never by the flow's name, never
  // from a guess). The row must be that flow's DEFINITION: a business process flow (category 4), the definition and not an activated
  // copy (type 1), a business flow and not a task flow (businessprocesstype 0), on the flow's declared table - the same filter the flow
  // phase reads definitions with (engine/features/bpf/bpf-def.js). Each of the three must read back as that number: a field the row
  // leaves out, or answers as null or empty, is no evidence of its value (`Number(null)` is 0, which would pass for a business flow).
  // Its stored `uniquename` is the backing table's logical name, used as stored: a flow made elsewhere or renamed keeps its original
  // one. That table is then read, in the same reading view, and must be a process-flow table (`IsBPFEntity`); its MetadataId is kept,
  // and the grant later sent on it must find the same incarnation (expectation). Answers the table, or undefined when any of that does
  // not read back exactly.
  const flowBackingTable = async (...of) => ((await flowTableFact(...of)) || {}).table;
  async function flowTableFact(workflowId, entity, flow) {
    if (typeof workflowId !== 'string' || !GUID_RE.test(workflowId) || typeof entity !== 'string' || !entity) return undefined;
    // A flow's first reading, which its role may be compared with, holds for the build: another id, or another table (below), is refused.
    const was = frozenFlow(flow, entity);
    if (was && was.workflowId !== lower(workflowId)) return undefined;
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
      for (const verb of WRITE_VERBS) view[verb] = async () => { throw new GrantBoundaryRefusal('a write while a flow was read back'); };
      return view;
    });
    if (!reader) return undefined;
    let rows;
    try {
      // Read where the SDK places the member (support/sdk-families.js): the records family holds the session's own queryRecords, so
      // this is the request the member by name sent, sent at the same point; a flat test double answers itself as the family.
      rows = await familiesOf(reader).records.queryRecords('workflow', { select: ['workflowid', 'category', 'type', 'businessprocesstype', 'primaryentity', 'uniquename'], filter: `workflowid eq ${lower(workflowId)}`, top: 2 });
    } catch {
      return undefined;
    }
    if (!Array.isArray(rows) || rows.length !== 1) return undefined;
    const row = rows[0];
    const is = (value, n) => typeof value === 'number' && value === n;
    const definition = is(row.category, 4) && is(row.type, 1) && is(row.businessprocesstype, 0);
    if (lower(row.workflowid || '') !== lower(workflowId) || !definition || lower(row.primaryentity || '') !== lower(entity) || typeof row.uniquename !== 'string' || !row.uniquename) return undefined;
    const table = lower(row.uniquename);
    if (!seen.root || canonicalEnvironment(seen.root) !== verdict.environment) return undefined;
    const fact = await readTableFacts(readOver(seen.transport, seen.root), table, { bpf: true });
    if (fact.presence !== 'present' || fact.bpfEntity !== true) return undefined;
    const first = frozenFlow(flow, entity);
    if (first && (first.table !== table || first.metadataId !== fact.metadataId)) return undefined;
    freezeFlow(flow, entity, Object.freeze({ workflowId: lower(workflowId), entity: lower(entity), table, metadataId: fact.metadataId, accesses: FLOW_ACCESSES, scope: FLOW_SCOPE }));
    return { table, privileges: fact.privileges };
  }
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

  // Every withheld call, said together once the grants are done: the run is incomplete and is never run again on its own. `after` is a
  // failure raised after a call was withheld (securityPhase): it is said after them, and does not make the run one to run again. The
  // halt carries the frozen records (`withheld`), so a caller reads each call's outcome and keys rather than parse the words.
  let said; // the halt this boundary already threw: handed back as it is, never said a second time after itself
  function haltIfWithheld(after) {
    if (!records.length) return;
    if (said && after === said) throw said;
    const lines = records.flatMap((r) => r.lines);
    const stop = after === undefined ? halt(lines)
      : new BuildHalt([...lines, `After that, the build stopped: ${after && after.message ? after.message : after}`].join('\n'), { phase: 'security', code: ROLE_GRANT_UNAUTHORIZED, recoverable: false, retry: RETRY.NEVER, cause: after });
    stop.withheld = Object.freeze([...records]);
    said = stop;
    throw stop;
  }

  // The additive call of `roleGrants[index]`, bound to the role admission resolved and to the members it recorded: an entry changed after
  // admission (`grant`, the one the phase is about to send) is withheld unsent.
  function roleGrantCall(index, grant, roleLabel) {
    const record = calls.roleGrants.find((g) => g.index === index);
    if (!record) return additiveCall({ roleId: '', roleLabel, members: [], keys: declaredKeys('roleGrant', (g) => g.index === index), entryProblem: 'this build did not check this role before it wrote' });
    const entryProblem = roleGrantDeclaration(grant) !== record.declaration ? 'this grant is not the one this build checked before it wrote' : undefined;
    return additiveCall({ roleId: record.roleId, roleLabel, members: record.members, entryProblem });
  }

  // The privileges the security phase hands a flow call must be exactly the frozen grant: one request, on that table, with those accesses
  // in that order, at organization depth, and nothing else.
  const sameFlowRequests = (requests, frozen) => Array.isArray(requests) && requests.length === 1 && !!requests[0] && typeof requests[0] === 'object'
    && Object.keys(requests[0]).sort().join() === 'access,entity,scope' && lower(requests[0].entity) === frozen.table && requests[0].scope === frozen.scope
    && Array.isArray(requests[0].access) && requests[0].access.length === frozen.accesses.length && requests[0].access.every((a, i) => a === frozen.accesses[i]);
  // A flow's backing-table grant to one persona's role: the flow and the persona must be ones admission recorded for it, the role the one
  // that persona's own call completed on in this invocation, and the call one per persona. What the call may send is derived only from
  // the grant frozen for the flow (frozenFlows, bound to the flow's workflow id, its table and that table's MetadataId); the privileges
  // the phase hands it (`requests`) must equal it, or nothing is sent.
  function flowCall({ flow, entity, workflowId, persona, roleId, requests }) {
    const what = `Access to the backing table of flow '${flow}' for persona '${persona}'`;
    const record = calls.flows.find((f) => f.name === String(flow) && f.entity === lower(entity));
    const frozen = frozenFlow(flow, entity);
    const bound = boundPersonaIds.get(lower(persona));
    const spent = record ? spentFlowCalls.get(record) || new Set() : new Set();
    const entryProblem = !record || !record.personas.includes(lower(persona)) ? 'this flow grant is not one this build checked before it wrote'
      : !frozen || typeof workflowId !== 'string' || frozen.workflowId !== lower(workflowId) ? 'the flow\'s backing table was not read back as a process-flow table by this build'
        : spent.has(lower(persona)) ? 'this persona\'s grant on the flow\'s table was already made in this run'
          : !sameFlowRequests(requests, frozen) ? 'privileges other than the ones this build checked'
            : !bound || bound !== lower(roleId) ? 'the role is not the one this persona\'s call completed on'
              : undefined;
    // A call with no admission record is refused above whatever it carries, so only a recorded flow keeps a spent set.
    if (record) spentFlowCalls.set(record, spent.add(lower(persona)));
    // An injected member names no key and has no admitted contribution; the incarnation it must still be is the one flowBackingTable
    // read back as a process-flow table.
    const members = frozen ? [{ key: null, table: frozen.table, accesses: frozen.accesses.map((a) => [a, frozen.scope]), conditional: false, approvedUpfront: false, injected: true, metadataId: frozen.metadataId, contribution: null }] : [];
    const compare = (verdict.personaRoles.get(lower(persona)) || {}).kind === 'reuse'; // a role made in this run holds nothing on it yet
    return additiveCall({ roleId: bound || '', compare, roleLabel: persona, members, bpfTables: frozen ? [frozen.table] : [], what, entryProblem, call: 'flow', name: String(flow), persona, keys: [] });
  }

  return {
    personaCall, roleGrantCall, flowCall, flowBackingTable, flowWithheld, flowPersonaWithheld, haltIfWithheld,
    isWithheldPersona: (name) => withheldPersonas.has(lower(name)),
  };
}

module.exports = { createGrantBoundary, acknowledgedRoleId, apiPathOf, vectorOf, PARTIAL, LOST_CREATE, GrantBoundaryRefusal };
