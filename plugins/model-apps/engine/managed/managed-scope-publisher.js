'use strict';
// The build's table publishes over a managed binding store (engine/managed/managed-bindings.js): every publish of a table a committed
// managed group publishes in goes through the managed coverage protocol (managed-feature-contract.js publishManagedScope),
// whoever in the build asked for it - a declared view's or chart's own debt, a reconciled form or view of the same table, the
// default-view enrichment, the publish phase, or the tables published before the app.
//
// WHY. A table publish ships the saved layer of EVERYTHING on the table (PublishXml, entity scope). A managed group on that
// table may have a saved layer its store did not prove - a maker's draft saved since, or a change of this tool whose outcome
// was lost - or a publish of it may already have been sent with no confirmation. A plain publish would put that live, or send
// it a second time. So the build routes such a table (publication-barrier.js `route`): a plain publish of it is refused at
// every path and remembered as wanted, and this publisher sends it once, after publishManagedScope has read every covered group
// with its family's shared reader and shown each one safe, confirming every debt the send pays in one store write.
//
// Which tables are routed: at the store's opening, every table scope a stored unit targets (routeStored); during the run, the
// table of every group a declared view or chart commits (host/creates-stable-build.js). A build with no store file routes
// nothing, so it sends the requests it always sent.
//
// A refusal stops the build (the caller's halt), and leaves the table as publishManagedScope left it: a scope that is not shown
// safe, or whose send is not confirmed, is blocked for the rest of the run, and its debt stays in the store for the next run.
//
// Every publish is sent with `carry`, so the store journals it whether or not it pays debt: every covered group the send does
// not pay - owed and unpaid, confirmed, or not-needed with or without a desired hash - is marked dispatching under the send's
// token in the same write as any debt, with its published and saved layers read just before the send (carried). A publish
// whose answer is lost therefore fences its table across runs: the next build sends neither a change of a managed group on
// that table nor another publish of it. Only a fresh read that shows a layer the send changed settles it; a publish that
// changed nothing visible (every carried layer was already live) stays blocked until the maker accepts that risk with the
// dispatch's typed approval. A routed table with no committed group on it has nothing to journal: its pending attempts fence it.

//
// The managed feature contract is HANDED IN (managedScopePublisher({ contract })), never required: the publish runs on the
// contract instance of the run that hands it, so its halt-once memory and the pins of a second attempt are that instance's. The
// Node route hands in the one process-wide instance (scripts/host/managed-scope-publisher.js); a host without one cannot build a
// publisher. Its `publishManagedScope` is read once, as the factory is called.

const { takePorts } = require('../support/required-ports.js');
const { classifyPersisted } = require('./binding-facts.js');
const { publishTablesXml } = require('./table-publish.js');
const { withPublishAnswer } = require('../transport/retry-policy.js');
const PUBLISH_RESPONSE = Symbol.for('power-platform-skills.model-apps.publish-response'); // transport/governed-answer.js

const lc = (s) => String(s == null ? '' : s).toLowerCase();

/**
 * @param {{ store: object, barrier: object, client: object, halt: (phase: string, label: string, code: string, extra: object) => Error }} args
 *   store    the run's managed binding store;
 *   barrier  the run's publication barrier, the same one the build's transport is gated by (gateRequest): the managed publish
 *            passes it under its send permit;
 *   client   the Dataverse client the layers are read and the publish is sent with (`get(path)` / `post(path, body)`
 *            answering { status, body });
 *   halt     the build's halt factory, for a publish the protocol refused;
 *   sendLater  optional, answers the build's wait for what Dataverse does not know yet of what this build made (build/writer/steps.js publishLater), or null;
 *   settle   optional, the pacing of the read-back after each publish (publishManagedScope `settle`); only a test sets it.
 */
function createManagedTablePublisher({ publishManagedScope }, { store, barrier, client, halt, settle, sendLater } = {}, wiring = undefined) {
  if (!store || !barrier || typeof barrier.route !== 'function' || !client || typeof halt !== 'function') {
    throw new TypeError('createManagedTablePublisher needs the store, the barrier, a client and the halt factory');
  }
  let chain = Promise.resolve();
  const wired = wiring === undefined ? null : () => wiredOf(wiring, barrier);
  /** Route every table scope a stored unit targets: from now on only this publisher puts it live. Answers the units whose publish may have been sent (classifyPersisted 'uncertain'), or null when there is none, so a caller with none reads nothing more. */
  function routeStored() {
    let uncertain = null;
    for (const unit of store.snapshot().units()) {
      const c = classifyPersisted(unit); if (c.kind === 'uncertain') (uncertain || (uncertain = [])).push(unit);
      for (const s of (c.targets && c.targets.scopes) || []) if (s && s.type === 'table' && s.table) barrier.route(lc(s.table), `managed ${unit.family} "${unit.key}"`);
    }
    return uncertain;
  }

  const routed = (table) => barrier.routedTables().includes(lc(table));

  // The committed groups of `table` whose publication is owed and not dispatched: the debt this publish pays.
  function owedOn(table) {
    const out = [];
    for (const unit of store.snapshot().units()) {
      const pub = !unit.invalid && !unit.attempt && unit.group && unit.group.publication;
      if (pub && pub.state === 'owed' && pub.dispatchToken === null && pub.scope && pub.scope.type === 'table' && lc(pub.scope.table) === table) {
        out.push({ family: unit.family, key: unit.key });
      }
    }
    return out;
  }

  // The routed tables some committed group still owes a publish of.
  function owedTables() {
    const out = [];
    for (const t of barrier.routedTables()) if (owedOn(t).length && !out.includes(t)) out.push(t);
    return out;
  }

  /**
   * Publish `tables` (those of them that are routed) through the managed coverage protocol, one at a time and one
   * publish each. Answers { published: [table], withheld: [table] }; throws the halt for a refusal. Serialized: two
   * flushes never interleave, so a table is never published twice in parallel.
   * `onHalt(partial)`, optional: told, just before a table's halt is thrown, what this flush settled before it -
   * { published, withheld, failed } where `failed` names that table when its publish was handed to the transport (an
   * observer must not report it as never sent). It is only told: what it does or throws never changes the halt.
   * `sayRefusal(outcome)`, optional: words a refused or unanswered PublishXml (publishTablesXml's `{ ok: false, facts }`, asked for its
   * checked facts) for the error the halt carries, in place of its reason. A build with commandStates passes it (sdk-build.js
   * createTablePublication): a failure the client met before the request was dispatched is thrown as it is (publishManagedScope), so the
   * reason, which quotes the service's text, would reach the halt's finding. Without it the call and the error are the ones 2.23.0 made.
   */
  function flush(tables, { phase = 'publish', path = 'managed publication', onHalt, sayRefusal } = {}) {
    const run = chain.then(async () => {
      const published = [];
      const withheld = [];
      for (const table of [...new Set((tables || []).map(lc))].filter(routed)) {
        const label = `the publish of table ${table}`;
        let out;
        let handed = false;
        try {
          const send = (early) => scoped((publication) => publishManagedScope({
            store, barrier, client, path, settle, publication,
            scope: { type: 'table', table },
            groups: owedOn(table),
            carry: true,
            publish: sendOf(async function publish(given = parent, view, client = view ? view(given) : given) { // `view`: publishManagedScope's permit view, when it hands one
              // A refused PublishXml is RETURNED (the client answers { status }, publishTablesXml { ok: false }), so it is
              // thrown here: returning normally would let the read-back "confirm" a carried group live before the send.
              // Never `definiteNoStart`: an answer, or the lack of one, is not proof the publish never started.
              if (!wired) handed = true; // wired, only the permit's dispatch mark tells it (scoped), never this entry
              const words = typeof sayRefusal === 'function';
              // The answer's status and code ride on the error, unprinted, so the stop can say a customization lock refused it (host/retry-policy.js lockRefusalText).
              const r = await publishTablesXml(client, [table], { facts: true });
              if (!r.ok) throw early(r, withPublishAnswer(Object.assign(new Error((words ? sayRefusal(r) : r.reason) || `the publish of table ${table} was refused`), { code: 'publish-failed' }), r.facts));
            }),
          }), () => { handed = true; });
          if (visited && visited.has(table)) out = visited.get(table)(); else { const late = lateOf(); try { out = await send(late.early); } catch (stop) { out = await waitedOut(late.of(stop), send); } }
        } catch (err) {
          const stop = halt(phase, label, (err && err.code) || 'managed-not-settled', { cause: err, findings: [{ key: table, code: (err && err.code) || 'managed-not-settled', message: String((err && err.message) || err) }] });
          if (typeof onHalt === 'function') {
            try { onHalt({ published: [...published], withheld: [...withheld], failed: handed ? [table] : [] }); } catch { /* told only */ }
          }
          throw stop;
        }
        if (out.withheld) withheld.push(table);
        else { published.push(table); barrier.routePaid(table); }
      }
      return { published, withheld };
    });
    chain = run.catch(() => undefined);
    return run;
  }

  // One publish refused because Dataverse does not know a column or a table yet that this build made a moment ago. That answer is a refusal of the request as it stands, so the dispatch is recorded as not started, which leaves
  // the debt owed, and after the wait the WHOLE protocol runs again under a new token: the coverage, the reads, the drift check. Without this one such answer fenced the table, in every later run too, until the
  // maker accepted a risk. `early(outcome, error)` marks the error of such an answer; `of(stop)`: the answer behind a stop, or the stop thrown on, which stays what it was. Nothing here runs for a publish that is accepted.
  function lateOf() {
    let marked = null;
    return {
      early(outcome, error) {
        const later = outcome.answered && outcome.answered.status === 400 && sendLater ? sendLater() : null;
        if (!later || !later.names(outcome)) return error;
        marked = { later, outcome, error: Object.assign(error, { definiteNoStart: true, cause: outcome[PUBLISH_RESPONSE].body }) };
        return error;
      },
      of(stop) {
        if (!marked || Object(stop).cause !== marked.error) throw stop; // the record of it failed, or something else did
        return Object.assign(marked.outcome, { stop, later: marked.later });
      },
    };
  }
  async function waitedOut(first, send) {
    const end = await first.later.again(first, async () => { const late = lateOf(); try { return { out: await send(late.early) }; } catch (stop) { return late.of(stop); } });
    if (end.stop) throw end.stop;
    return end.out;
  }

  // On the engine route (`wiring` given, sdk-build.js) a routed table's publish is the lease's: each table's publish opens one
  // short-lived provision workspace scope of purpose 'managed-table', registers a fresh selection in it, and hands
  // publishManagedScope that selection's producer, whose permit runs the publish with ONE {post} over the permit's own child
  // (engine/build/apply-lease-ports.js tablePermit). The scope is closed as that publish settles, whatever its outcome, so the selection
  // answers nothing after. Coverage and the read-back stay on `client`: they only read. Without wiring nothing here runs, and
  // the call is exactly the one the build always made (no extra turn: the publish's own promise is returned as it is).
  // `sent()` is told once the contract's dispatch mark has answered "recorded" (undefined, or a promise of it) at the send, the
  // permit handing the PublishXml to the wire right after: the moment the contract itself counts it dispatched. Never on entry
  // to the publish: a post the gate refused, a withheld scope or a failed mark sent nothing, and is not reported failed.
  function scoped(run, sent) {
    if (!wired) return run(undefined);
    const { publication, workspaces, provision } = wired();
    const coordinator = workspaces(MANAGED_TABLE_SCOPE);
    const told = (mark) => () => {
      const answer = mark();
      if (answer === undefined) return void sent();
      return Promise.resolve(answer).then((value) => { if (value === undefined) sent(); return value; });
    };
    // The producer's permit is read once, as sendPermitOf reads it; one that is not a function is handed on as it is, so the
    // contract refuses it exactly as before.
    const tapped = (producer) => {
      const permit = producer !== null && (typeof producer === 'object' || typeof producer === 'function') ? producer.permit : undefined;
      if (typeof permit !== 'function') return producer;
      return Object.freeze({
        permit: (args, work) => Reflect.apply(permit, producer, [args !== null && typeof args === 'object' && typeof args.onDispatch === 'function' ? { ...args, onDispatch: told(args.onDispatch) } : args, work]),
      });
    };
    return (async () => {
      try {
        const selection = Object.freeze(Object.create(null));
        coordinator.register(selection, provision);
        return await run(tapped(publication(selection)));
      } finally {
        coordinator.close();
      }
    })();
  }
  // The publish callback sends over the permit's facet on the engine route, NEVER the parent client: a POST of the parent
  // would not be the permit's send, so it would be refused, or worse, leave unjournaled. Today the barrier's permit calls it
  // with nothing, so it is handed back as it is (the same `publish` frame the route oracle records) and its default is the
  // parent; wired, the facet always takes the default's place (a missing one is null, which publishes nothing).
  const parent = client;
  const sendOf = (send) => (wired ? (facet) => send(facet === undefined ? null : facet) : send);

  // A table whose earlier, uncertain publish this run already looked at once (view-publication-recovery.js): its outcome stands
  // for the rest of the run, so it is never read a second time nor sent. `outcome()` answers { withheld: true } for a dispatch
  // the read proved, or throws the coded refusal naming the dispatch it did not. Nothing is visited unless that module runs.
  let visited = null;
  function visit(table, outcome) { (visited || (visited = new Map())).set(lc(table), outcome); }

  return { routeStored, routed, flush, owedTables, visit, wanted: () => barrier.routedWanted() };
}

// The one workspace scope a managed table publish opens (engine/build/apply-lease-ports.js: its permit is specialized for it).
const MANAGED_TABLE_SCOPE = Object.freeze({ purpose: 'managed-table', operation: 'build', base: 'provision' });

// The engine route's wiring (sdk-build.js): the lease's publication selector, its workspace scopes and the provision SDK a scope
// starts from, on the run's own publication barrier (the one the publisher routes on). Checked whole as a routed table's publish
// begins, before any of its work (a build that publishes no table never asks): a missing, malformed or look-alike part is
// `not-composed`, never a quiet fall back to the barrier's permit and the parent client.
function wiredOf(wiring, barrier) {
  const { publication, workspaces, provision, barrier: given } = wiring !== null && typeof wiring === 'object' ? wiring : {};
  if (typeof publication !== 'function' || typeof workspaces !== 'function' || provision === null || typeof provision !== 'object' || given !== barrier) {
    throw Object.assign(new Error('the managed table publish needs the lease\'s publication, its workspaces, the provision SDK and the run\'s own barrier; nothing was published'), { code: 'not-composed' });
  }
  return Object.freeze({ publication, workspaces, provision });
}

/**
 * The publisher over the run's managed feature contract.
 * @param {{ contract: { publishManagedScope: Function } }} ports  the run's contract instance; refused (PORT_MISSING) when absent
 * @returns {{ createManagedTablePublisher: (args: object, wiring?: object) => object }}
 */
function managedScopePublisher(ports) {
  const { contract } = takePorts('managedScopePublisher', ports, { contract: ['publishManagedScope'] });
  // The old path (scripts/host/managed-scope-publisher.js) exports this function as it is, and its released shape was an ordinary
  // function declaration: `new createManagedTablePublisher(args)` answered the publisher itself (the object it returns), its
  // `.length` was 0 (a defaulted first parameter) and it owns a prototype. So this is an ordinary function with that parameter
  // shape, never an arrow, forwarding to the module's publisher over the one contract captured here.
  return Object.freeze({
    createManagedTablePublisher: function createManagedTablePublisher(args = {}, wiring = undefined) { return publisherOver(contract, args, wiring); },
  });
}
// The module's own publisher, under a second name: inside the forwarding function its own name is the forwarder.
const publisherOver = createManagedTablePublisher;

module.exports = { managedScopePublisher };
