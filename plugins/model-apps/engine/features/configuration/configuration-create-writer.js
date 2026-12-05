'use strict';
// The default build's writer for NEW configuration rows (#807): environment variable definitions and values, connection
// references, Custom APIs with their request parameters and response properties, and duplicate-detection rules with their
// conditions. Every new row is ONE flat POST at the stable id host/configuration-create-plan.js compiled for it, sent once:
//
//   prepare the unit (host/configuration-create-state.js prepareCreateUnit: a durable receipt BEFORE anything is sent)
//   for each new row, in the compiled order (a root before its children):
//     seal the row as dispatched (saved and read back BEFORE the socket call: from here on it is "possibly sent")
//     POST /<entity set>   the compiled body, byte for byte, through withConfigurationWriteView's view (no HTTP retry of any kind)
//     accept only a direct acknowledgment of THAT id (classifyCreateAcknowledgment)
//     GET the exact row and compare its public projection with what was sent; then mark the row verified
//   observe the whole root graph again (new rows, preserved rows, parent links, no unexpected child; a rule reads unpublished)
//   prove solution membership through the caller's existing membership helpers (never for a value row)
//   a NEW rule whose intended state is published: one header-free PublishDuplicateRule action (publishNewRuleOnce)
//   observe the graph a last time (a rule reads the state its unit declared), then remove the unit from the receipt
//
// Nothing here pushes an SDK artifact, calls updateElement, or retries on an answer: a 4xx after the seal, a mismatched read, a
// lost answer the row's own read cannot settle, or a failed receipt transition stops the build with a configuration-create-* code
// and leaves the receipt, which the next build's preflight (host/configuration-create-recovery.js preflightConfigurationCreates)
// refuses to continue past. A row create whose answer was LOST is read back at its id in the same invocation: present, it is
// proved and the build goes on; absent at two reads a pause apart, it is sent once more (its stable id makes a second row
// impossible); anything else stops as above. A 404 for a row an EARLIER build dispatched never authorizes a second POST.
//
// Requests go through the build's own authenticated HttpClient (host/sdk-http-client.js createAzHttpClient), not the SDK's
// solution-scoped client: that client adds MSCRM.SolutionUniqueName to every write, and a value row or the publication
// action must never carry it. build-model-app.js makeSdk attaches that client to the build's SDK through
// host/configuration-create-bridge.js.
//
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/create-entity-web-api
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/publishduplicaterule

// The rules are made over a host (createConfigurationCreateWriter). The members the module took when it loaded are taken when
// the instance is made:
//   plan                         the configuration create plan module, held whole: its members are read off it at each use (its
//                                two kind tables once, here, as the module read them when it loaded)
//   bindings                     the configuration create bindings module, held whole the same way
//   state                        the configuration create state module, held whole the same way
//   withConfigurationWriteView   the configuration transport's, called with no receiver as the module called it
// and the one the module did not take is taken by the operation that uses it, before its first effect (portsOnUse):
//   wait(ms)                     a promise settled after about `ms` milliseconds: the default pause between publication reads
//                                when the caller hands no `sleep` (on Node, setTimeout looked up at each wait, as before)
// The create bridge is not part of these rules: the Node binding re-exports configuration-create-bridge.js's own functions.
const { takePorts, portsOnUse, HELD } = require('../../support/required-ports.js');
const { isRestrictedSolution } = require('../../managed/system-solutions.js');
const { canonicalJson, normalizeGuid } = require('../../contract/declared-reconcile.js');
const { writeAnswerLost } = require('../../transport/answer-evidence.js');

const HOST = Object.freeze({ plan: HELD, bindings: HELD, state: HELD, withConfigurationWriteView: null });
const ON_USE = Object.freeze({ wait: null });

function createConfigurationCreateWriter(host) {
const { plan: P, bindings: B, state: S, withConfigurationWriteView } = takePorts('createConfigurationCreateWriter', host, HOST);
const take = portsOnUse('createConfigurationCreateWriter', host, ON_USE);

const KIND_TABLE = P.CONFIGURATION_CREATE_KIND_TABLE;
const RECEIPT_KIND_TABLE = P.CONFIGURATION_CREATE_RECEIPT_KIND_TABLE;
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const lower = (v) => String(v).toLowerCase();


// ---------------------------------------------------------------------------------------------
// Acknowledgments

// A header of an answer, by name, case-insensitively (the client hands headers over as the transport gave them).
function headerOf(headers, name) {
  if (!isPlain(headers)) return undefined;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  const value = key === undefined ? undefined : headers[key];
  return Array.isArray(value) ? value[0] : value;
}
// An OData error arrives as { "error": { "code": "0x80040217", "message": "..." } }, and some surfaces capitalize it as
// "Error". The member is refused whatever its value holds: { "error": "..." }, { "Error": 7 } and { "error": null } are not
// the shape of any acknowledgment measured for these requests, so none of them may be read as one.
const hasErrorEnvelope = (body) => isPlain(body) && (Object.prototype.hasOwnProperty.call(body, 'error') || Object.prototype.hasOwnProperty.call(body, 'Error'));
// What a 204 may carry: nothing. The client answers undefined for an empty body; null, '' and {} are the same nothing from
// other transports. A text or a non-empty object under 204 is not a No Content answer.
const isBodyless = (body) => body === undefined || body === null || body === '' || (isPlain(body) && !Object.keys(body).length);
const isMultipart = (headers) => /^\s*multipart\//i.test(String(headerOf(headers, 'content-type') || ''));
// The id the OData-EntityId (or, without it, the Location) header names, as the service writes it for a created row:
//   OData-EntityId: https://contoso.crm.dynamics.com/api/data/v9.2/duplicaterules(0b7c6f5e-0000-4000-8000-000000000001)
// Only the last parenthesized segment is read, and only a GUID counts. Answers { present, id }: `present` when either header
// is there at all, so a header that names something unreadable is told apart from no header.
function entityIdOf(headers) {
  const entityId = headerOf(headers, 'odata-entityid');
  const raw = entityId !== undefined ? entityId : headerOf(headers, 'location');
  if (raw === undefined) return { present: false, id: null };
  const m = typeof raw === 'string' ? /\(([^()]+)\)\s*$/.exec(raw) : null;
  return { present: true, id: m ? normalizeGuid(m[1]) || null : null };
}

/**
 * Whether the direct answer to one flat create acknowledges the create of `id`:
 *   classifyCreateAcknowledgment(answer, { id, idColumn }) -> { ok: true } | { ok: false, reason }
 * Accepted, as measured live for these tables: 204 No Content with no error envelope, whose OData-EntityId (when present)
 * names `id`; or 201 Created whose body or OData-EntityId names `id`. Refused: any other status (202 Accepted, 207
 * Multi-Status, every 3xx/4xx/5xx), a multipart body, an `error`/`Error` member of any type, a 204 with a body, a body that
 * is not an object for a 201, an OData-EntityId/Location header or an id column that is present but holds no GUID, or an id
 * that is not `id`. A refusal is never a proof that nothing was created.
 */
function classifyCreateAcknowledgment(answer, { id, idColumn } = {}) {
  const expected = normalizeGuid(id);
  if (!expected) throw new TypeError('classifyCreateAcknowledgment: id must be a GUID');
  const no = (reason) => ({ ok: false, reason });
  if (!isPlain(answer) || !Number.isInteger(answer.status)) return no('the create was not answered');
  const { status, headers, body } = answer;
  if (status !== 201 && status !== 204) return no(`the create was answered ${status}, not as a direct acknowledgment`);
  if (isMultipart(headers)) return no('the create was answered with a multipart body');
  if (hasErrorEnvelope(body)) return no('the create was answered with an error');
  const header = entityIdOf(headers);
  if (header.present && !header.id) return no('the create answer names no readable id');
  const named = header.id;
  if (named && named !== expected) return no('the create answer names another row');
  if (status === 204) {
    if (!isBodyless(body)) return no('a 204 answer carried a body');
    return { ok: true };
  }
  if (!isPlain(body)) return no('the 201 answer has no readable body');
  // A 201 representation names its row in the id column, e.g. { "duplicateruleid": "0b7c6f5e-...", "name": "..." }. The
  // column may be absent (a $select without it), but when it is there it must be a GUID: an unreadable id is not an
  // absent one, and a header naming the right row does not make it readable.
  const hasIdColumn = nonEmpty(idColumn) && Object.prototype.hasOwnProperty.call(body, idColumn);
  const bodyId = hasIdColumn && typeof body[idColumn] === 'string' ? normalizeGuid(body[idColumn]) || null : null;
  if (hasIdColumn && !bodyId) return no('the create answer names an unreadable id');
  if (bodyId && bodyId !== expected) return no('the create answer names another row');
  if (!bodyId && !named) return no('the 201 answer names no row');
  return { ok: true };
}

/**
 * Whether the direct answer to the one PublishDuplicateRule action acknowledges it:
 *   classifyNewRulePublicationAcknowledgment(answer) -> { ok: true } | { ok: false, reason }
 * Accepted: a complete 200 with a JSON object body, or a 204 with no body, and no `error`/`Error` member. Live, the action
 * answers 200 with the asyncoperation row it queued, e.g.
 *   { "@odata.context": "...", "asyncoperationid": "...", "name": "...", "operationtype": 7, "statecode": 0, "statuscode": 0 }
 * (no JobId is read or kept). Refused: any other status (202, 207 included), a multipart body, an error member of any type,
 * a 200 whose body is not a JSON object, or a 204 that carries a body.
 */
function classifyNewRulePublicationAcknowledgment(answer) {
  const no = (reason) => ({ ok: false, reason });
  if (!isPlain(answer) || !Number.isInteger(answer.status)) return no('the publication was not answered');
  const { status, headers, body } = answer;
  if (status !== 200 && status !== 204) return no(`the publication was answered ${status}`);
  if (isMultipart(headers)) return no('the publication was answered with a multipart body');
  if (hasErrorEnvelope(body)) return no('the publication was answered with an error');
  if (status === 200 && !isPlain(body)) return no('the publication answer is not readable');
  if (status === 204 && !isBodyless(body)) return no('a 204 publication answer carried a body');
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// The writer

// The membership kinds of the unit's rows: a value row is per-environment data and never a solution component.
const membershipItemsOf = (unit) => unit.rows
  .filter((r) => KIND_TABLE[r.kind] && KIND_TABLE[r.kind].solutionHeader)
  .map((r) => ({ kind: KIND_TABLE[r.kind].bindingKind, key: r.kind === unit.root.kind && r.id === unit.root.id ? unit.root.key : `${unit.root.key}|${r.key}`, id: r.id }));

const sameJson = (a, b) => canonicalJson(a) === canonicalJson(b);

/**
 * The default build's create capability, over the build's durable workspace and its raw client:
 *   createDefaultConfigurationWriter({ bridge, dataverse, workspaceDir, context, leaseDeps?, sleep?, publicationReads?, publicationDelayMs? })
 * `bridge` is configurationCreateBridgeOf(the build's SDK); `dataverse` the SDK's reader (`get`/`getAbsolute`, GET only);
 * `context` a createStateContext. Answers { executeCreateUnit, publishNewRuleOnce }.
 */
// The host's `wait` is taken first, before the options are read: a host without it is refused by name with nothing done.
function createDefaultConfigurationWriter(options = {}) {
  const { wait: hostWait } = take('wait');
  const { bridge, dataverse, workspaceDir, context, leaseDeps, sleep, publicationReads = 10, publicationDelayMs = 3000 } = options;
  if (!bridge || !bridge.httpClient || typeof bridge.httpClient.post !== 'function' || typeof bridge.apiUrl !== 'function') throw new TypeError('createDefaultConfigurationWriter: a bridge is required');
  if (!dataverse || typeof dataverse.get !== 'function') throw new TypeError('createDefaultConfigurationWriter: a dataverse reader is required');
  if (!nonEmpty(workspaceDir)) throw new TypeError('createDefaultConfigurationWriter: the durable workspace is required');
  if (!isPlain(context)) throw new TypeError('createDefaultConfigurationWriter: the state context is required');
  const wait = typeof sleep === 'function' ? sleep : hostWait;
  // A compiled handle is executed at most once in this process, whatever happens to it (a second call is refused before
  // anything is read or sent).
  const executed = new WeakSet();

  // One compiled request, as compiled: its path, its body bytes and a header set this function decides alone. The solution
  // header is the unit's solution, only for a kind that carries it and only for a solution that is not a system one; a value
  // row and the publication action carry none (and nothing else may add one: there are no caller headers).
  async function sendCompiledRow(request, solution) {
    const headers = {};
    if (request.solutionHeader === true && nonEmpty(solution) && !isRestrictedSolution(solution)) headers['MSCRM.SolutionUniqueName'] = solution;
    return withConfigurationWriteView((view) => view(poster(bridge.httpClient)).post(bridge.apiUrl(request.path), request.body, { headers }));
  }
  // The bridge's raw client may post and nothing else (configuration-build.js leaseCreateBridge), and a view is made of a client
  // that reads (request-scope.js scopedClient): it is lent a read that is never called, since only a POST is sent here.
  const poster = (client) => ({ get: () => { throw new TypeError('the configuration create writer only posts'); }, post: (...args) => client.post(...args) });

  const ids = (unit, stateHandle) => ({ unitId: stateHandle ? stateHandle.unitId : undefined, rootId: unit.root.id, rootKind: unit.root.kind });
  const halt = (code, unit, stateHandle, details) => S.configurationCreateHalt(code, { ...ids(unit, stateHandle), ...details });

  // A receipt transition. B's own halts (persistence-uncertain, state-invalid, ...) are passed through as they are.
  function transition(fn) {
    fn();
  }

  // The exact row at its id, compared with what was sent for it (`seen`: the read a lost answer's reconcile already made of it).
  async function proveRow(handle, unit, row, stateHandle, seen = null) {
    const k = KIND_TABLE[row.kind];
    const read = seen !== null ? seen : await B.readDefaultConfigurationRow(dataverse, k.bindingKind, row.id);
    if (!isPlain(read) || read.state === 'unknown') throw halt('configuration-create-graph-unreadable', unit, stateHandle, { reason: `the new ${row.kind} row could not be read`, dispatched: true });
    if (read.state === 'absent') throw halt('configuration-create-row-missing', unit, stateHandle, { reason: `the new ${row.kind} row is not there`, dispatched: true });
    if (normalizeGuid(read.id) !== row.id) throw halt('configuration-create-graph-unreadable', unit, stateHandle, { reason: 'the read answered another row', dispatched: true });
    const observed = P.publicProjectionFromObserved(row.kind, read);
    if (!observed.ok) throw halt('configuration-create-graph-unreadable', unit, stateHandle, { reason: `the new ${row.kind} row cannot be read completely`, dispatched: true });
    const sent = P.publicProjectionFromPost(handle, row.id);
    if (!sent.ok || !sameJson(observed.public, sent.public)) throw halt('configuration-create-content-conflict', unit, stateHandle, { reason: `the new ${row.kind} row does not hold what was sent`, dispatched: true });
    return observed;
  }

  // Whether a row found at its id after its create's answer was lost holds exactly what THIS request sent. Another maker building
  // the same declaration compiles the same stable id and the same public fields but sends its own default, value or connection,
  // and the public proof (proveRow) cannot tell those rows apart. So every column the body carries is compared with the row's
  // read (readDefaultConfigurationRow selects every one of them), the private ones included; a private input the body does not
  // carry (a reference sent unbound) must read empty. A column that cannot be read, or holds anything else, is no proof. The
  // values are compared here, in memory, and go nowhere else: no receipt, record, hash, log or stop reason holds them.
  function holdsWhatWasSent(row, request, read) {
    const k = B.KINDS[KIND_TABLE[row.kind].bindingKind];
    const got = isPlain(read) && read.state === 'present' && isPlain(read.decoded) ? read.decoded : null;
    let body;
    try { body = JSON.parse(request.body); } catch { return false; }
    // The parent and connector binds are public (parentId, parentDefinitionId, customConnectorId), proved by proveRow.
    const columns = isPlain(body) ? Object.fromEntries(Object.entries(body).filter(([col]) => !col.endsWith('@odata.bind') && col !== k.pk)) : null;
    const sent = columns && B.decodeConfigurationRow(KIND_TABLE[row.kind].bindingKind, columns, 'create');
    if (!got || !sent || !isPlain(got.fields) || !isPlain(got.private)) return false;
    for (const col of Object.keys(columns)) {
      const spec = k.columns[col];
      if (col === k.privateColumn) { if (!got.private.present || got.private.value !== columns[col]) return false; continue; }
      if (!Array.isArray(spec) || !Object.prototype.hasOwnProperty.call(got.fields, spec[0]) || !sameJson(sent.fields[spec[0]], got.fields[spec[0]])) return false;
    }
    if (k.privateColumn && !Object.prototype.hasOwnProperty.call(columns, k.privateColumn)) {
      const v = got.private.value;
      if (!got.private.present || !(v === null || v === '')) return false;
    }
    return true;
  }

  // The read-back of a row whose create's answer was lost: the row at its id, up to twice, `publicationDelayMs` apart while it reads
  // absent. Answers the read that shows it present, the second absent read, or null when a read cannot tell (unknown, or it throws).
  async function readBackLostRow(row) {
    const k = KIND_TABLE[row.kind];
    let read = null;
    for (let look = 0; look < 2; look++) {
      if (look > 0) await wait(publicationDelayMs);
      try {
        read = await B.readDefaultConfigurationRow(dataverse, k.bindingKind, row.id);
      } catch {
        return null;
      }
      if (!isPlain(read) || (read.state !== 'present' && read.state !== 'absent')) return null;
      if (read.state === 'present') return read;
    }
    return read;
  }

  // The whole root graph: the root and every child of its kinds, to the last page. Every row of the unit must be there with
  // its public projection, and no other child may be.
  async function observeGraph(unit, stateHandle) {
    const graph = await P.captureConfigurationBaseline(dataverse, { kind: unit.root.kind, rootId: unit.root.id });
    if (!graph.ok) throw halt(graph.code, unit, stateHandle, { reason: graph.reason, dispatched: true });
    const observed = new Map([[graph.root.id, { kind: graph.root.kind, public: graph.root.public }], ...graph.children.map((c) => [c.id, { kind: c.kind, public: c.public }])]);
    for (const row of unit.rows) {
      const seen = observed.get(row.id);
      if (!seen) throw halt('configuration-create-row-missing', unit, stateHandle, { reason: `a ${row.kind} row of the unit is not there`, dispatched: true });
      if (seen.kind !== row.kind || !sameJson(seen.public, row.public)) throw halt('configuration-create-content-conflict', unit, stateHandle, { reason: `a ${row.kind} row of the unit changed`, dispatched: true });
      observed.delete(row.id);
    }
    if (observed.size) throw halt('configuration-create-content-conflict', unit, stateHandle, { reason: 'the root holds a row the unit does not name', dispatched: true });
    return graph;
  }

  // A rule's lifecycle at a graph read. The graph's root carries ruleState: 'unpublished' (statecode 0, statuscode 0),
  // 'published' (1/2) or null for anything else, a publication in flight (0/1) included. Before the publication action every
  // rule of a unit must read unpublished: a rule created moments ago that already reads published or publishing was changed
  // by someone else, and publishing it again (or completing a unit that declared it unpublished) would hide that. After it,
  // the rule must read what the unit declared. A mismatch keeps the unit, so the next build's preflight stops on it:
  //   the unit publishes the rule     -> publication-pending (the maker accepts it if it is published, or publishes it;
  //                                      nothing is published again automatically)
  //   the unit keeps it unpublished   -> content-conflict (it reads published or publishing; recovery reads it the same way)
  // A read is only an observation: it never stands in for the action's own acknowledgment.
  function assertRuleState(graph, unit, stateHandle, expected, step) {
    if (unit.root.kind !== 'duplicate-rule') return;
    const observed = (graph.root && graph.root.ruleState) || null;
    if (observed === expected) return;
    const reason = `the rule reads ${observed || 'neither unpublished nor published (a publication in flight)'} where ${expected} is required`;
    if (unit.publicationRequired) throw halt('configuration-create-publication-pending', unit, stateHandle, { reason, transition: step, dispatched: true });
    throw halt('configuration-create-content-conflict', unit, stateHandle, { reason, transition: step, dispatched: true });
  }

  /**
   * Publish a NEW rule once, after its content and membership are proven:
   *   publishNewRuleOnce(compiledHandle, stateHandle) -> resolves when the rule reads published
   * Seals the publication slot (saved before the socket call), sends the one fixed action, records an acknowledged answer,
   * then reads the rule (GET only) up to `publicationReads` times, `publicationDelayMs` apart. Anything else is
   * configuration-create-publication-pending, and the action is never sent again.
   */
  async function publishNewRuleOnce(handle, stateHandle) {
    const unit = P.compiledUnitOf(handle);
    const request = P.compiledPublicationRequest(handle);
    if (!request || unit.root.kind !== 'duplicate-rule') throw halt('configuration-create-shape-refused', unit, stateHandle, { reason: 'the unit needs no publication', transition: 'publication-seal', dispatched: false });
    transition(() => S.sealNewRulePublication(stateHandle));
    let answer;
    try {
      answer = await sendCompiledRow(request, null);
    } catch (e) {
      // The action's answer lost: the new rule was created unpublished, so it reading published proves the action ran. Read as an
      // answered action is read; anything else is the same stop as before, and the action is never sent again (a publication is
      // asynchronous, so "not published yet" never proves it did not run).
      if (writeAnswerLost(e) && await readsPublished(unit).catch(() => false)) { transition(() => S.markNewRulePublicationAcknowledged(stateHandle)); return; }
      throw halt('configuration-create-publication-pending', unit, stateHandle, { reason: 'the publication was not answered', transition: 'publication-acknowledge', dispatched: true });
    }
    const ack = classifyNewRulePublicationAcknowledgment(answer);
    if (!ack.ok) throw halt('configuration-create-publication-pending', unit, stateHandle, { reason: ack.reason, transition: 'publication-acknowledge', dispatched: true });
    transition(() => S.markNewRulePublicationAcknowledged(stateHandle));
    if (await readsPublished(unit)) return;
    throw halt('configuration-create-publication-pending', unit, stateHandle, { reason: 'the rule does not read published yet', transition: 'publication-acknowledge', dispatched: true });
  }

  // The new rule read (GET only) up to `publicationReads` times, `publicationDelayMs` apart, until it reads published.
  async function readsPublished(unit) {
    for (let i = 0; i < publicationReads; i++) {
      if (i > 0) await wait(publicationDelayMs);
      const read = await B.readDefaultConfigurationRow(dataverse, 'duplicateRule', unit.root.id);
      if (isPlain(read) && read.state === 'present') {
        const observed = P.publicProjectionFromObserved('duplicate-rule', read);
        if (observed.ok && observed.ruleState === 'published') return true;
      }
    }
    return false;
  }

  /**
   * Execute one compiled unit (compileConfigurationCreateUnit's { handle, unit }) in this invocation:
   *   executeCreateUnit({ handle, unit }, { membership? }) -> { rootId, childIds: { <slot>: id }, created: [rowId] }
   * `membership(items)` is the caller's existing ensure-and-prove over [{ kind, key, id }] (value rows are never passed);
   * it answers the items NOT proven members, and any is configuration-create-membership-incomplete. Every stop throws a
   * configuration-create-* halt (host/configuration-create-state.js configurationCreateHalt).
   */
  async function executeCreateUnit(compiled, { membership } = {}) {
    const handle = compiled && compiled.handle;
    // Only a handle this process's compiler issued holds requests (a copy or a look-alike holds none): anything else is a
    // closed refusal like every other stop here, before anything is saved, read or sent.
    let unit;
    try {
      unit = P.compiledUnitOf(handle);
    } catch {
      throw S.configurationCreateHalt('configuration-create-shape-refused', { reason: 'the unit was not compiled by this build', transition: 'prepare', dispatched: false });
    }
    if (executed.has(handle)) throw halt('configuration-create-shape-refused', unit, null, { reason: 'this compiled unit was already executed', transition: 'prepare', dispatched: false });
    executed.add(handle);
    if (lower(unit.solution) !== lower(context.solutionUniqueName)) {
      throw halt('configuration-create-context-mismatch', unit, null, { reason: 'the unit was compiled for another solution', transition: 'prepare', dispatched: false });
    }
    const stateHandle = S.prepareCreateUnit(workspaceDir, {
      kindTable: RECEIPT_KIND_TABLE,
      context,
      unit: { root: { ...unit.root }, publicIntentSha256: unit.publicIntentSha256, publicPlanSha256: unit.publicPlanSha256, publicationRequired: unit.publicationRequired, rows: unit.rows.map((r) => ({ ...r })) },
      ...(leaseDeps ? { leaseDeps } : {}),
    });
    const created = unit.rows.filter((r) => r.role === 'create');
    for (const row of created) {
      const request = P.compiledRowRequest(handle, row.id);
      transition(() => S.sealCreateRow(stateHandle, row.id));
      const unanswered = () => halt('configuration-create-pending', unit, stateHandle, { reason: `the ${row.kind} create was not answered`, transition: 'verify', dispatched: true });
      let answer;
      let seen = null;
      try {
        answer = await sendCompiledRow(request, unit.solution);
      } catch (e) {
        // A create whose answer was LOST (the transport's mark, never its words) is read back at its own id before anything else:
        // there, it landed and is proved below like an answered one; absent at two reads a pause apart (so a read that lags the
        // create once is not taken for it), it is sent once more, which cannot make a second row (the id is the request's own, so a
        // create that lands late refuses the re-send as a duplicate key and stops here); unreadable, it stops as it always did.
        if (!writeAnswerLost(e)) throw unanswered();
        const read = await readBackLostRow(row);
        if (read === null) throw unanswered();
        if (read.state === 'present') seen = read;
        else {
          try {
            answer = await sendCompiledRow(request, unit.solution);
          } catch {
            throw unanswered();
          }
          // The re-send answered "already exists" (412): the first create landed after both reads and holds the id now. Read once
          // more: found, it is the row this unit sent and is proved below like an answered one; otherwise the 412 stops it as before.
          if (isPlain(answer) && answer.status === 412) {
            let again = null;
            try {
              again = await B.readDefaultConfigurationRow(dataverse, KIND_TABLE[row.kind].bindingKind, row.id);
            } catch {
              again = null;
            }
            if (isPlain(again) && again.state === 'present') seen = again;
          }
        }
        // A row found is adopted only when it is the one this run sent (holdsWhatWasSent); any other stops as a lost answer
        // always did, before anything is verified, written under it or reported created.
        if (seen !== null && !holdsWhatWasSent(row, request, seen)) throw unanswered();
      }
      if (seen === null) {
        const ack = classifyCreateAcknowledgment(answer, { id: row.id, idColumn: KIND_TABLE[row.kind].idColumn });
        if (!ack.ok) throw halt('configuration-create-pending', unit, stateHandle, { reason: ack.reason, transition: 'verify', dispatched: true });
      }
      await proveRow(handle, unit, row, stateHandle, seen);
      transition(() => S.markCreateRowVerified(stateHandle, row.id));
    }
    assertRuleState(await observeGraph(unit, stateHandle), unit, stateHandle, 'unpublished', unit.publicationRequired ? 'publication-seal' : 'complete');
    if (typeof membership === 'function') {
      let unproven;
      try {
        unproven = await membership(membershipItemsOf(unit));
      } catch {
        unproven = null;
      }
      if (!Array.isArray(unproven) || unproven.length) throw halt('configuration-create-membership-incomplete', unit, stateHandle, { reason: 'a row of the unit is not proven a member of the solution', dispatched: true });
    }
    if (unit.publicationRequired) await publishNewRuleOnce(handle, stateHandle);
    assertRuleState(await observeGraph(unit, stateHandle), unit, stateHandle, unit.publicationRequired ? 'published' : 'unpublished', 'complete');
    transition(() => S.completeCreateUnit(stateHandle));
    const childIds = {};
    for (const row of created) if (row.id !== unit.root.id) childIds[row.key] = row.id;
    return { rootId: unit.root.id, childIds, created: created.map((r) => r.id) };
  }

  return { executeCreateUnit, publishNewRuleOnce };
}

return Object.freeze({ createDefaultConfigurationWriter, classifyCreateAcknowledgment, classifyNewRulePublicationAcknowledgment });
}

module.exports = { createConfigurationCreateWriter };
