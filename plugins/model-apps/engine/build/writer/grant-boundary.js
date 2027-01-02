'use strict';
// The write boundary of the security phase's grants (engine/build/writer/security.js): the last check of every privilege action an
// admitted apply sends. Admission (engine/build/grant-admission.js) decided, from reads alone, which grants may be sent and on which
// role; this module makes each privilege request that actually leaves keep to that decision, because five things can change between
// the two:
//   * a table the build was to create in this invocation may not have been confirmed as created (its create's answer was lost, or
//     someone else made it meanwhile), and only this invocation's own acknowledged create of that same table (its MetadataId, kept in
//     memory beside `createdTables`) exempts a grant on it from an approval key; a key given before the table was there counts for no other;
//   * a role can lose access it held when admission read it, and a grant admitted without a key because the role held it would then give
//     that access anew. So what an existing role holds is read again immediately before the privilege request: a grant it still holds is
//     not sent (nothing is, when that is all the call would change), and one it no longer holds, or whose role cannot be read, is
//     refused with its key unless that key was given. The write itself carries no condition (the service offers none), so access taken
//     away after this last read can come back with a replacement that narrows something else;
//   * a table of the app's first build can be given rows since: its grant goes on only while grant-first-build.js still proves it, read last;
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
const { compileRolePrivileges, privilegesBeyond } = require('../../features/security/role-privileges.js');
const { readRolePrivileges, holdsExactly } = require('../grant-standing.js');
const { readTableFacts, readTablesFacts, readTablesAlone, entityPrivilegesOf, definitionOf, exposesNoPrivileges } = require('../grant-tables.js');
const { checkPrivilegeScope, isAdmitted, personaDeclaration, roleGrantDeclaration, canonicalEnvironment, SDK_ROLE_MARKER, ROLE_GRANT_UNAUTHORIZED } = require('../grant-admission.js');
const { BuildHalt } = require('./common.js');
const { createFlowTables, sameFlowRequests } = require('./grant-flows.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { tableCheck, notAsRead, RERUN } = require('./grant-recreated.js');
const { createRoleChanges } = require('./grant-changes.js');
const { GrantBoundaryRefusal, is2xx, PARTIAL, LOST_CREATE, outcomeText, answerOutcome, thrownOutcome, createText, unheldReason } = require('./grant-outcomes.js');
const { privilegeMapReadNeeded, readPrivilegeMap, privilegeTablesOf } = require('../privilege-map.js');
const { GUID, lower, snapshotBody, snapshotOptions, WRITE_VERBS, apiPathOf, acknowledgedRoleId, apiRootOf, readOver, ROOT_BUSINESS_UNIT_READ, CALLER_READ, preparationReads, exactRoleCreate, exactMembership, exactPrivileges, privilegeIdOf, vectorOf, sameVector, compileOne, sameContribution, compiledOver } = require('./grant-requests.js');
// What a check answers for a checked request that would change nothing (the role holds it all already): it is not sent, and the SDK is
// answered as the platform answers a privilege action that succeeds, 204 with no body.
const ALREADY_HELD = Symbol('already held');
const NOTHING_SENT = Object.freeze({ status: 204, headers: Object.freeze({}), body: undefined });

/**
 * The boundary of one apply's security phase. `null` when there is nothing to guard (a dry run, or a spec with no persona or grant).
 * @param {{ spec: object, verdict: object, createdTableIds: Map<string,string>|undefined, provision: object }} input
 */
function createGrantBoundary({ spec, verdict, createdTableIds, provision, flowIdOf = () => undefined, flowTableOf = () => undefined, flowPhaseRan = true, frozenFlows, sampleIdsOf = () => [], warn = () => {} }) {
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
  // A flow grants access once per admitted persona, even if the SDK proposes it again.
  const spentFlowCalls = new Map();
  const calls = verdict.calls;
  const tablesEnd = tableCheck({ recordWithheld, incomplete: () => records.length > 0 }); // every settled call, and the last look at its tables
  const admittedDefinition = (table) => { const f = verdict.tables.get(table); return f && f.presence === 'present' && verdict.readByName.has(table) ? definitionOf(table, f.privileges) : undefined; };
  const serviceKept = new Map(); // the ids answered as what the service keeps in every role (grant-standing.js holdsExactly)
  const changes = createRoleChanges({ warn, serviceKept, rootUnit: verdict.rootUnit }); // what is said of a role that was there before the run
  const prepare = preparationReads((url) => canonicalEnvironment(url) === verdict.environment);
  // A member whose table admission did not read there. An approval counts only for a table this build checked or made, so, with its key or
  // without, its table must be the one this invocation's own create was answered with, or the one read back right after this invocation made
  // the process flow the platform makes it with (created-table-identities.js).
  const needsProof = (m) => !m.injected && !m.contribution;
  const unproven = (members) => members.filter((m) => needsProof(m) && !created.has(m.table));
  // The tables among those that no role can be granted at all: the table of an N:N relationship this run made. Read once, before the first
  // grant, and only for a table the spec does not declare as one of its own, so a build whose tables are all accounted for reads nothing.
  const ungrantable = new Set();
  async function findUngrantable() {
    const names = new Set([...calls.personas, ...calls.roleGrants].flatMap((c) => unproven(c.members)).filter((m) => !m.conditional).map((m) => m.table));
    const read = names.size ? require('../grant-plan.js').getOnly(provision) : null;
    for (const table of names) if ((await readTableFacts(read, table)).exposesNone) ungrantable.add(table);
  }

  // What one privilege request may carry, decided from the call's recorded members (verdict.calls) and read immediately before it is let
  // through. A member admission read present must still be that incarnation (its MetadataId), since an approval counts only for the table that
  // was checked, and must still compile to the privilege ids
  // and depths admission recorded for it; a member whose table this run creates must be this invocation's own acknowledged create of it,
  // whether its key was approved up front or not; every needed table is read now, the privilege scope proved on this moment's metadata, and the
  // vector is the members' compiled union. Nothing in it comes from the spec object the SDK was handed: a spec changed after admission
  // makes a request that does not match, which is refused. `bpfTables` are flow backing tables, which must be process-flow tables.
  // `roleId` is the role the request is on when that role existed before this call; what it holds is then read after the tables, and the
  // answer says which privileges of the vector are beyond it (`beyond`) and whether the role holds exactly the vector (`same`).
  // [[table, id], ...] of a call's tables, for the last read (grant-recreated.js). The app's own table is the platform's and is not deleted.
  const idsOf = (members, idOf) => members.filter((m) => !m.injected || m.checked).map((m) => [m.table, idOf(m)]);
  // Why a call is not made when a table it needs was not confirmed as made here. A key it already has does not help: the next run checks the table.
  const notConfirmed = (list) => `this build could not confirm it created ${list.map((g) => `'${g.table}'`).join(', ')} in this run${list.some((g) => g.approvedUpfront) ? `, and an approval counts only for a table it made or checked. ${RERUN.slice(0, -1)}` : ''}`;
  const notMade = (list) => {
    const rest = list.filter((g) => !ungrantable.has(g.table));
    return [...new Set(list.filter((g) => ungrantable.has(g.table)).map((g) => exposesNoPrivileges(g.table))), ...(rest.length ? [notConfirmed(rest)] : [])].join('; ');
  };
  const keyless = (list) => list.filter((g) => !g.approvedUpfront);
  const replaced = (table) => `the table '${table}' is not the one this build checked: it was deleted and made again since. ${RERUN.slice(0, -1)}`;
  async function expectation(members, read, facts, { bpfTables = [], roleId } = {}) {
    const tables = [...facts.keys()];
    const bpf = new Set(bpfTables.map(lower));
    const unread = tables.find((t) => facts.get(t).presence !== 'present');
    if (unread) return { problem: `the table '${unread}' could not be read completely. ${RERUN.slice(0, -1)}` };
    const another = members.find((m) => needsProof(m) && facts.get(m.table).metadataId !== created.get(m.table));
    if (another) return { problem: replaced(another.table) };
    const ordinary = tables.find((t) => bpf.has(t) && facts.get(t).bpfEntity !== true);
    if (ordinary) return { problem: `the table '${ordinary}' is not a business process flow's table` };
    // A flow's backing table must still be the incarnation the build read back as a process-flow table: the flag alone does not show
    // that another process-flow table has not taken its name since.
    const moved = members.find((m) => m.injected && bpf.has(m.table) && (!m.metadataId || facts.get(m.table).metadataId !== m.metadataId));
    if (moved) return { problem: replaced(moved.table) };
    for (const m of members) {
      if (!m.contribution) continue;
      const now = facts.get(m.table);
      if (now.metadataId !== m.metadataId) return { problem: replaced(m.table) };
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
    return { ...changes.wordsOf(members, facts), vector: new Map([...compiled].map(([id, v]) => [id, v.depth])), beyond, live, ids: idsOf(members, (m) => facts.get(m.table).metadataId) };
  }
  // What a privilege request the SDK proposed (`snap`) may become: the `expectation` of this moment, with the `body` to send when the two
  // agree. The tables are read from the service for this one request, whatever the SDK's preparation was answered with (grant-requests.js
  // preparationReads), in one read when they are several; nothing is refused on that one before each table was asked for by name.
  // A proposal the SDK worked out from privileges kept from an earlier call (`state.kept`) can carry ids that are stale by now. When it is
  // what those give, and nothing else, it asks for the access that was checked, so the same access goes out under the ids just read.
  // When the role holds all of it already, nothing is given and the tables are not read once more (`standing`).
  async function agreed(state, members, read, snap, options = {}) {
    const tables = [...new Set(members.map((m) => m.table))];
    const bpf = new Set((options.bpfTables || []).map(lower));
    const proposed = vectorOf(snap);
    const stands = await standing(members, read, proposed, options.roleId);
    if (stands && await (options.enough || (() => true))(stands)) return { ...stands, body: exactPrivileges(snap) };
    let facts = bpf.size ? new Map() : await readTablesFacts(read, tables);
    if (bpf.size) for (const t of tables) facts.set(t, await readTableFacts(read, t, { bpf: bpf.has(t) }));
    let exp = await expectation(members, read, facts, options);
    const alone = sameVector(proposed, exp.vector) ? null : await readTablesAlone(read, facts);
    if (alone) exp = await expectation(members, read, facts = alone, options);
    if (!exp.vector) return exp;
    if (sameVector(proposed, exp.vector)) return { ...exp, body: exactPrivileges(snap) };
    const stale = state.kept.size ? compiledOver(members, (t) => state.kept.get(t) || facts.get(t).privileges) : null;
    if (!sameVector(proposed, stale)) return { problem: 'privileges other than the ones this build checked' };
    return { ...exp, body: exactPrivileges({ Privileges: [...exp.vector].map(([PrivilegeId, Depth]) => ({ Depth, PrivilegeId })) }) };
  }
  // What the role holds now, when the SDK proposed exactly what this build checked on each table's own definition and the role holds all of it;
  // else null. The role is read now, by its id. Deleting a table removes its own privilege IDs from every role; IDs shared by several tables can
  // remain. So this does not show that a table is still the one that was read: that is looked at once, for every role, when the grants
  // end (grant-recreated.js). A role with no declared grant is not compared (expectation).
  async function standing(members, read, proposed, roleId) {
    if (!roleId || !members.some((m) => !m.injected || m.checked) || !members.every((m) => m.checked || (m.contribution && verdict.readByName.has(m.table)))) return null;
    const vector = new Map(members.flatMap((m) => [...(m.checked || m.contribution)]));
    if (!sameVector(proposed, vector)) return null;
    const live = await readRolePrivileges(read, roleId);
    const beyond = privilegesBeyond(vector, live);
    return live && !beyond.size ? { vector, beyond, live, ids: idsOf(members, (m) => m.metadataId) } : null;
  }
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
    // A 400 or 404 can say that a privilege of a table replaced since it was read is not there: then the table is named too.
    const over = failed && state.settles && [400, 404].includes(failed.status) ? await notAsRead(state.settles) : [];
    if (failed) close(state, failed, [failed.message ? `${what}: ${failed.message}` : what, ...over.map(({ table, why }) => `the table '${table}' ${why}. ${RERUN.slice(0, -1)}`)].join('; '));
    return res;
  }

  // A transport view that lets through reads, and of the writes only what `allow` answers for; its first refusal closes it for good. The
  // view is an explicit list, not a copy of the transport: `get` is the transport's own but for the SDK's preparation reads already
  // answered in this phase or in `known` (preparationReads), `post` is screened, every other write verb of the SDK's transport refuses,
  // and nothing else the transport carries is reachable through it.
  function viewOver(state, members, allow, { known, seed } = {}) {
    // Whether a table's kept privileges give this call every access it asks for on it. One persona's read of a table can be older than
    // what the next persona needs of it, and the SDK would then stop on a privilege that is there by now.
    const fits = (table, privileges) => {
      if (state.freshOnly) return false;
      const mine = members.filter((m) => m.table === table);
      try {
        const kept = entityPrivilegesOf(privileges);
        for (const m of mine) compileOne(table, m.accesses, kept);
        if (mine.length) state.kept.set(table, kept);
        return mine.length > 0;
      } catch {
        return false;
      }
    };
    return (transport) => {
      const refuse = (why) => {
        close(state, { kind: 'blocked' }, why);
        throw new GrantBoundaryRefusal(why);
      };
      const view = {
        get: typeof transport.get === 'function' ? (...args) => prepare(transport, args, { known, seed, fits }) : undefined,
      };
      for (const verb of WRITE_VERBS) {
        view[verb] = async (...args) => {
          state.proposed = true;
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
  // The SDK client of one call, for its one `method`. Kept privileges are judged table by table (`fits`), but two tables can share a
  // privilege and ask for it at different depths, which the SDK refuses only once it has them both. Privileges kept from an earlier call
  // may say so when the service no longer does, so a preparation that used any and was refused by the SDK itself (its INVALID_ARGUMENT, not
  // an answer of the service) is made once more, over a view of its own with every table read again. Never after a write was proposed.
  const { frozenFlow, flowBackingTable, flowPrivileges } = createFlowTables({ verdict, checkedView, flowIdOf, flowTableOf, flowPhaseRan, frozenFlows, Refusal: GrantBoundaryRefusal });
  const preparedView = (state, wrap, method) => {
    const sdk = checkedView(wrap);
    return sdk && {
      [method]: async (...args) => {
        try {
          return await sdk[method](...args);
        } catch (e) {
          if (!state.kept.size || state.proposed || state.closed || !e || e.code !== 'INVALID_ARGUMENT') throw e;
          state.freshOnly = true;
          state.kept.clear();
          return checkedView(wrap)[method](...args);
        }
      },
    };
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
    const state = { closed: false, reason: undefined, createSent: false, createUnconfirmed: false, boundId: binding && binding.kind === 'reuse' ? binding.roleId : undefined, replaced: false, kept: new Map() };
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
    if (early.length) { withhold(notMade(early), keyless(early)); return { withheld: true }; }

    const known = {
      // Admission read the root for a persona that names no unit, and the role create below may name no other unit than that one.
      ...(record.businessUnitId && !persona.businessUnitId ? { [ROOT_BUSINESS_UNIT_READ]: { value: [{ businessunitid: record.businessUnitId }] } } : {}),
      // The SDK asks who it is to judge a role that already has this name. For a role this call creates that judgment grants nothing: only
      // the create's own acknowledgment binds a role, so a role found by name is never written to. A role admission is REUSING is changed
      // on the strength of that judgment, and a token replaced during the run may be another account's, so there the service is asked.
      ...(binding.kind === 'new' && verdict.caller ? { [CALLER_READ]: { UserId: verdict.caller } } : {}),
    };
    const wrap = viewOver(state, members, async (transport, [path, body, options], refuse) => {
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
          const read = readOver(transport, apiRootOf(path));
          const last = async (send) => { const why = await require('../grant-first-build.js').firstBuildProblem(members, verdict, read, sampleIdsOf); if (why) refuse(why); return send; };
          let flows;
          const missed = new Set();
          const holdsAll = async (exp) => {
            flows = flows || await flowPrivileges(calls.flows.filter((f) => f.personas.includes(lower(roleName))), read);
            return holdsExactly(read, exp.vector, exp.live, flows.added, serviceKept, missed, changes.names);
          };
          let exp = await agreed(state, members, read, snap, { roleId: binding.kind === 'reuse' ? state.boundId : undefined, enough: holdsAll });
          if (exp.unheld) { state.lost = exp.unheld; refuse(unheldReason(exp)); }
          if (exp.problem) refuse(exp.problem);
          state.settles = { read, ids: exp.ids };
          // The role holds exactly this set: replacing it would change nothing. Anything else, a removal or a narrower depth included, is
          // the whole replacement, as the SDK compiled it.
          if (binding.kind !== 'reuse') return last(exp.body);
          let already = await holdsAll(exp);
          state.settles.ids = [...exp.ids, ...flows.ids]; // what the role holds or is sent of its flows' access is on their tables
          // What the role holds was not read for its own grants (all on tables this run makes), or that read got no answer. Its flows' access
          // is only kept when it is read, so a role with flows is read once more, and is not replaced without a complete answer.
          if (!already && flows.added.size && !exp.live) {
            exp = { ...exp, live: await readRolePrivileges(read, state.boundId) };
            already = await holdsAll(exp);
          }
          if (already) return ALREADY_HELD;
          if (flows.added.size && !exp.live) flows.unknown.push('what this role holds now could not be read completely');
          if (flows.unknown.length) refuse(`${flows.unknown.join('; ')}, so the access this role must keep is not known and its privileges were not replaced${flowPhaseRan ? '' : '; run a full build, which reads each flow it builds'}`);
          // A replacement takes away what it does not name. So what the role was read to hold just now of its flows' access is in it, once and
          // at the depth the flow gives it: left to the flow's own step, that access would be gone until then, and for good if the run stopped.
          // What the role does not hold is not given here: that is the flow's step, with its own checks, which sends nothing when none is missing.
          const carried = new Map([...flows.added].filter(([id, depth]) => exp.live && exp.live.get(id) === depth && exp.vector.get(id) !== depth));
          state.taken = await changes.replacing({ id: state.boundId, label: `persona role '${roleName}'`, unit: record.businessUnitId }, exp, { ofFlows: flows.added, missed }, read);
          return last(exactPrivileges({ Privileges: [...exp.body.Privileges.filter((e) => !carried.has(privilegeIdOf(e))), ...[...carried].map(([PrivilegeId, Depth]) => ({ Depth, PrivilegeId }))] }));
        }, 'the privilege replacement did not complete');
        if (is2xx(res)) { state.replaced = true; changes.replaced(state.taken); }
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
    }, { known, seed: admittedDefinition });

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
      tablesEnd.note({ call: 'persona', name: roleName, keys: keysOf(members), ...state.settles });
      return { roleId: state.boundId };
    };
    // The app access the phase reconciles for this role is the admitted record's, not the spec object's.
    return { sdk: preparedView(state, wrap, 'createPersonaRole'), settle, appAccess: record.appAccess };
  }

  /**
   * One additive privilege call (cds-maker-sdk `addEntityPrivilegesToRole`, which sends `AddPrivilegesRole`): a `roleGrants` entry, or
   * a flow's backing-table grant to a persona's role. Answers the SDK client to call it on, and `settle(err)`: true when it completed,
   * false when it was withheld (recorded), or `{ error }` for a failure of its own.
   */
  function additiveCall({ roleId, compare = true, roleLabel, members, bpfTables = [], what, entryProblem, call = 'role-grant', name = roleLabel, persona, keys, onlyHeld, seed, unit }) {
    const state = { closed: false, reason: undefined, sent: false, ok: false, kept: new Map() };
    const early = unproven(members);
    const carried = keys || keysOf(members);
    const withhold = (lost, reason) => {
      const because = (g) => state.unheld || notMade([g]);
      const lines = lost && lost.length
        ? lost.map((g) => `Role '${roleLabel}': access to '${g.table}' was not granted: ${because(g)}. Changes already sent may remain; the run is incomplete.${g.approvedUpfront ? '' : ` To approve it, use: --authorize ${g.key}`}`)
        : [`${what || `Role '${roleLabel}'`}: ${reason}. ${outcomeText(state.outcome, 'additive')}`];
      recordWithheld({ call, name, persona, outcome: state.outcome, reason: lost && lost.length ? state.unheld || (lost.some((g) => ungrantable.has(g.table)) ? notMade(lost) : 'this build could not confirm it created the table in this run') : reason, keys: carried, approve: keyless(lost || []).map((g) => g.key), lines });
      return false;
    };
    if (entryProblem) { withhold(undefined, entryProblem); return { withheld: true }; }
    if (early.length) { withhold(early); return { withheld: true }; }
    const wrap = viewOver(state, members, async (transport, [path, body, options], refuse) => {
      const p = apiPathOf(path);
      const add = new RegExp(`^roles\\((${GUID})\\)/Microsoft\\.Dynamics\\.CRM\\.AddPrivilegesRole$`, 'i').exec(p);
      if (!add || state.sent) refuse(`a request this call may not send (${p.split('?')[0]})`);
      if (lower(add[1]) !== lower(roleId)) refuse('a different role than this build checked');
      const res = await forward(state, transport, path, body, options, async (snap) => {
        const read = readOver(transport, apiRootOf(path));
        const exp = await agreed(state, members, read, snap, { bpfTables, roleId: compare ? roleId : undefined });
        if (exp.unheld) { state.lost = exp.unheld; state.unheld = unheldReason(exp); refuse(state.unheld); }
        if (exp.problem) refuse(exp.problem);
        state.sent = true;
        state.settles = { read, ids: exp.ids };
        // Only what the role does not hold: a privilege it holds deeper than declared must not be sent again at the declared depth.
        if (onlyHeld && exp.beyond.size) refuse(`${onlyHeld}, and this role does not hold that access already`);
        if (!exp.beyond.size) return ALREADY_HELD;
        if (compare) await changes.adding({ id: lower(roleId), label: `${call === 'flow' ? 'persona role' : 'role'} '${roleLabel}'`, unit }, exp, exp.live, exp.beyond, read);
        return exactPrivileges({ Privileges: exp.body.Privileges.filter((e) => exp.beyond.has(privilegeIdOf(e))) });
      }, 'the privilege request did not complete');
      if (is2xx(res)) state.ok = true;
      return res;
    }, { seed: seed || admittedDefinition });
    // Granted only when this call's own checked request was answered with a success: an SDK that returns without sending it, or with
    // an answer this view did not see succeed, has not granted anything this build can vouch for.
    const settle = (err) => {
      if (state.closed) return withhold(state.lost, state.reason);
      if (err) return { error: err };
      if (!state.ok) { close(state, { kind: 'blocked' }, 'no privilege request was sent for it'); return withhold(undefined, state.reason); }
      tablesEnd.note({ call, name, persona, keys: carried, ...state.settles });
      return true;
    };
    return { sdk: preparedView(state, wrap, 'addEntityPrivilegesToRole'), settle };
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
    // Another run finds the tables this one made there already, and access to them that was not given is then new access on a table that is
    // there. So neither "run the same command again" nor the key asked for here is the whole of it then.
    const keys = new Set(records.flatMap((r) => r.keys));
    const later = [...new Set(verdict.grants.filter((g) => keys.has(g.key) && !verdict.approved.has(g.key) && created.has(g.table)).map((g) => g.table))];
    if (later.length) lines.push(`The next run may ask you to approve access to ${later.length === 1 ? 'a table' : 'tables'} this run already made: ${later.map((t) => `'${t}'`).join(', ')}.`);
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
    return additiveCall({ roleId: record.roleId, roleLabel, members: record.members, entryProblem, unit: record.businessUnitId });
  }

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
    const members = frozen ? [{ key: null, table: frozen.table, accesses: frozen.accesses.map((a) => [a, frozen.scope]), conditional: false, approvedUpfront: false, injected: true, metadataId: frozen.metadataId, contribution: null, checked: compiledOver([{ table: frozen.table, accesses: frozen.accesses.map((a) => [a, frozen.scope]) }], () => frozen.privileges) }] : [];
    const { kind, businessUnitId: unit } = verdict.personaRoles.get(lower(persona)) || {};
    const compare = kind === 'reuse'; // a role made in this run holds nothing on it yet
    return additiveCall({ roleId: bound || '', compare, unit, roleLabel: persona, members, bpfTables: frozen ? [frozen.table] : [], what, entryProblem, call: 'flow', name: String(flow), persona, keys: [], onlyHeld: frozen && frozen.why, seed: (table) => (frozen && table === frozen.table ? definitionOf(table, frozen.privileges) : undefined) });
  }

  return {
    personaCall, roleGrantCall, flowCall, flowBackingTable, flowWithheld, flowPersonaWithheld, haltIfWithheld, findUngrantable, checkTables: tablesEnd.check, changesOf: changes.of,
    isWithheldPersona: (name) => withheldPersonas.has(lower(name)),
  };
}

module.exports = { createGrantBoundary, acknowledgedRoleId, apiPathOf, vectorOf, PARTIAL, LOST_CREATE, GrantBoundaryRefusal };
