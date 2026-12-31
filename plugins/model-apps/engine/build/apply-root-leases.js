'use strict';

// The build root's SDK bases and its attempt leases.
//
// Bases. The two SDK instances a build works through are made by the host's `bases` part (their workspaces are the host's
// storage; build-root-bases.js is the Node one) once, at `prepare()` for a root the engine command constructs (before its journal
// opens), else when the FIRST lease is asked for, before its scope opens; over the root's one Dataverse session; and released once,
// when the root ends: a lease's end must not dispose an instance the next lease derives from.
//
// Derive. Each view the root opens (a lease's, and each scope a port opens beneath it) gets its SDKs from the bases through the
// owner's `derive`, which hands the SDK's own transport to the run's `bind` UNCHANGED: bind stamps the very object each SDK piece
// sends through, and a wrapper or a copy between them would send outside what the run tracks. `bind` is only ever called inside
// the derive, never kept: the derive runs as each view is made, so the bases must exist before the first lease's view does.
//
// Write permission. A root a stock apply composition made (write-outcome.js) is handed its `authority`: the root installs it on the two
// bases it made, once they are made, and derives each view's SDKs through the engine's own derivation, which keeps it (sdk-session.js
// AUTHORIZED_VIEW); each lease's fence marks a refusal with it (build-ports.js fence). Any other root holds none, and derives through
// `withTransport` as it always did - as does a base that has no installer.
//
// Ports. Each lease asks the six family makers (configuration, managed, workflow, publication, theme, plain) once each, in that
// order, as it is minted. A maker is called unbound, with a frozen input of its own that leads to no other family's port, to the
// bag, to the lease's task or SDKs, or to the root. The configuration maker's input holds the lease's configuration write scope
// (`runC`) and four lazy entrances to the lease's terminal port, which the root opens itself over its own members (the family never
// names a member, a store, a context or the lease's liveness; build-create-drivers.js createConfigurationInput); the publication
// and plain makers' hold the port the root built for the lease (its producer selector, its plain
// facet), which the maker answers as it is; the theme maker's holds `openNamed(name)`, the root's theme run of one of its two
// original bases by name (apply-lease-ports.js createLeaseThemes); the workflow maker's holds `runEffect(record, work)`, the build
// run's workflow effect opened beneath the lease's view, and `bindLatchedWorkflow()`, the bind of the store the owner latched
// (apply-lease-ports.js createLeaseWorkflow). Each port is checked against its family's column before the next maker is asked,
// and the six are sealed once, as one fresh frozen bag, with the command's sealer. A port that is not exactly its family's frozen
// shape - a member left out, given as undefined, added, keyed by a symbol, inherited or read through a getter (never run), or a
// surface given by another family or an earlier lease - is refused before anything is sealed or sent: it would be a family of
// writes reachable through something nobody composed, or another lease's. A maker's own failure is the lease's, as it was thrown.
//
// Readers. A lease's page backend and isolated reader are made by the host's `readers` part over a client of the lease's own
// session that the root builds (see makeReaders); the root, not the maker, adopts what they hold, so a maker gets no way to keep a
// session past its lease and no way to write from a lease that may not.
//
// Made over a host (createApplyRootLeases); the text below is the module's as it was, kept at its indent inside the factory. What it
// reads through its host, taken by createRootLeases before it reads its own arguments (portsOnUse), so a host that hands one wrongly
// is refused typed PORT_MISSING with nothing made: the create drivers' createConfigurationInput, selectedViewOf and
// managedSetOf (engine/build/apply-create-drivers.js), all three of ONE drivers instance, the one whose registries know the inputs
// it makes (on Node the process's one instance, scripts/host/build-create-drivers.js).

const { BESIDE, createAttemptLeases, LEASE_CODES, TERMINAL_CODES } = require('../gates/build-ports.js');
const { createAppThemeRun } = require('../features/app/app-theme.js');
const { joined } = require('./root-settle.js');
const { createDryOpener } = require('./dry-opener.js');
const { createViewChartPort } = require('./create-port.js');
const { createManagedLifecycle } = require('./managed-lifecycle.js');
const { decodeBase64 } = require('../support/base64.js');
const { portsOnUse } = require('../support/required-ports.js');
const { createTerminalOpener, createPlainFacet, createLeasePublication, createLeaseThemes, createLeaseWorkflow, readerClient, createPageAcquirer, createIsolatedReader } = require('./apply-lease-ports.js');
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call

const FAMILIES = Object.freeze(['configuration', 'managed', 'workflow', 'publication', 'theme', 'plain']);
// Each family's column: an object column names exactly its members, `FN` is a function. Every surface (the port and each object
// beneath it) must be frozen; `publication` is itself a frozen function.
const FN = 'function';
const COLUMNS = Object.freeze({
  configuration: { run: FN, claimValue: FN, valueWrite: FN, creates: { run: FN }, edits: { run: FN } },
  managed: { set: FN, creates: { run: FN } },
  workflow: { effect: FN, bindStore: FN },
  publication: FN,
  theme: { open: FN },
  plain: { provision: { dataverse: { get: FN, getAbsolute: FN, apiUrl: FN }, createWebResource: FN, updateWebResource: FN } },
});
// The view member the derive puts a view's SDKs under: a symbol of this module, so no role or port name can collide with it.
const SDKS = Symbol('build-root sdks');
// The SDK a view derives for each of the root's theme bases (scripts/host/app-theme-reads.js THEME_BASES): 'provision' is the
// header-less provision SDK the theme is set and verified through, 'sdk' the solution one.
const BASE_KEYS = Object.freeze({ provision: 'provisionSdk', sdk: 'sdk' });
// The families whose port the root builds itself and hands to the maker in its input, under this name: the maker answers it as it is.
const ROOT_BUILT = Object.freeze({ publication: 'producer', plain: 'facet' });
const leaseRefusal = (code, why) => Object.assign(new Error(`a reader was not handed out: ${why}`), { code });

// Checks one value of a port against its column, every member read from its own data property descriptor so no getter is run.
// `seen` holds every value of this lease's bag so far, so no value is given by two members or two families; `earlier` holds every
// surface and every function leaf of every earlier lease, at every depth, so no lease is handed another's port or any part of it.
// A function member is otherwise checked by type: it is the family's.
function checkSurface(value, column, what, seen, earlier, notComposed) {
  const isFn = column === FN;
  if (isFn ? typeof value !== 'function' : (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)) {
    throw notComposed(`${what} is not ${isFn ? 'a function' : 'a plain object'}`);
  }
  if (seen.has(value)) throw notComposed(`${what} is given by another member or family of the lease`);
  if (earlier.has(value)) throw notComposed(`${what} is an earlier lease's`);
  seen.add(value);
  if (isFn) return;
  if (!Object.isFrozen(value)) throw notComposed(`${what} is not frozen`);
  const names = Object.keys(column);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !names.includes(key)) throw notComposed(`${what} has a member '${String(key)}' that is not one of ${names.join(', ')}`);
  }
  for (const name of names) {
    const d = Object.getOwnPropertyDescriptor(value, name);
    if (d === undefined) throw notComposed(`${what} has no '${name}'`);
    if (!('value' in d)) throw notComposed(`${what} gives '${name}' as an accessor`);
    checkSurface(d.value, column[name], `${what}'s '${name}'`, seen, earlier, notComposed);
  }
}

// A family's port: an object port is checked by its column; the publication port is a function, and frozen. Its earlier-lease
// check is the one every value gets in checkSurface, ahead of the root's identity check for the ports it builds itself.
function checkPort(family, port, seen, earlier, notComposed) {
  const what = `the ${family} port`;
  checkSurface(port, COLUMNS[family], what, seen, earlier, notComposed);
  if (COLUMNS[family] === FN && !Object.isFrozen(port)) throw notComposed(`${what} is not frozen`);
}

// The lease's ordinary create port, which the engine entry hands the build body as `opts.creates` (engine/build/entry-pair.js) for the theme
// set, field security profiles and form page embeds: the host's plain allocator (the terminal part's `plainCreates()`: fresh ids,
// execute once, its failure rethrown as it is, nothing kept), taken at this lease's first create, never at its mint, so a lease that
// creates nothing asks for none. The allocator's own `run` is read once, with the allocator kept as its receiver, and that (or the
// failure of taking it) serves the lease. Every call checks the lease first: a `run` kept past its lease, or an earlier lease's,
// refuses before it reads the request, allocates or calls back. It is neither the configuration terminal's driver nor the managed
// port's `creates`, which pushes a view or chart at the id its create reserved rather than allocating one.
function leaseCreatesOf({ ready, closed, plainCreates, notComposed }) {
  let taken = null;
  const take = () => {
    if (taken === null) {
      let port;
      try {
        port = Reflect.apply(plainCreates, undefined, []);
      } catch (thrown) {
        taken = { failure: notComposed('the lease\'s create port was not made', { cause: thrown }) };
        throw taken.failure;
      }
      const d = port !== null && typeof port === 'object' ? Object.getOwnPropertyDescriptor(port, 'run') : undefined;
      taken = d && 'value' in d && typeof d.value === 'function' ? { port, run: d.value } : { failure: notComposed('the lease\'s create port is not an object with its own `run`') };
    }
    if (taken.failure) throw taken.failure;
    return taken;
  };
  return Object.freeze({
    async run(desc, execute) {
      if (!ready()) throw closed() || Object.assign(new Error('a create was not run: its lease is not working'), { code: LEASE_CODES.FINISHED });
      const { port, run } = take();
      return Reflect.apply(run, port, [desc, execute]);
    },
  });
}


const HOST = Object.freeze({ createConfigurationInput: null, selectedViewOf: null, managedSetOf: null });

function createApplyRootLeases(host) {
const take = portsOnUse('createApplyRootLeases', host, HOST);

/**
 * The leases of one build over its reserved root. `client` is the root's main Dataverse session (the bases' client); every
 * role is connected before this is called, because the root's view is made here.
 *
 * @returns {Readonly<{withAttempt: Function, cancel: Function, settle: (primary: Error|null, failed?: ReadonlyArray<object>) => Promise<object>}>}
 */
function createRootLeases(parts) {
  const { createConfigurationInput, selectedViewOf, managedSetOf } = take('createConfigurationInput', 'selectedViewOf', 'managedSetOf');
  const { root, client, compat, input, roles, makers, makeBases, readers, notComposed, terminals, barrier = null, bindLatched, inventoryFor, authority = null } = parts;
  const authorized = new WeakSet(); // the bases this root installed its write permission on (basesOnce)
  const viewOf = (sdk, wrap) => (authorized.has(sdk) ? sdk[require('../transport/write-outcome.js').AUTHORIZED_VIEW](wrap) : sdk.withTransport(wrap));
  let basesMade = null;
  let bases = null;
  const earlier = new WeakSet();
  const records = new WeakMap();
  let current = null;
  let primary = null;
  let before = [];
  // Readers whose own clean-up failed when their lease released them, kept for the end (see makeReaders).
  const released = [];
  let settling = false;

  // The root's own view is made before the bases exist, so it has no SDKs; every scope opened beneath it after does (and a `fork`
  // of a registered isolated workspace over that scope, which only the lease's publication asks for: a declared dashboard's facet).
  const derive = (_clients, bind) => (bases === null ? {} : { [SDKS]: {
    sdk: viewOf(bases.sdk, (t) => bind(t, 'dataverse')),
    provisionSdk: viewOf(bases.provisionSdk, (t) => bind(t, 'dataverse')),
    fork: (ws) => ws.withTransport((t) => bind(t, 'dataverse')),
  } });
  const top = root.views(derive);
  // One theme run per base for the life of this root, whichever lease opens it (apply-lease-ports.js createLeaseThemes).
  const themes = createLeaseThemes({ run: root.run, client });

  async function project(view, made) {
    const sdk = made.fence(view[SDKS].sdk, BESIDE);
    const provisionSdk = made.fence(view[SDKS].provisionSdk, true); // the attempt's provisioning holder: its pushes take the final-outcome veto (build-ports.js fence)
    const record = { working: false, task: null };
    const task = (name, fn) => (record.task ? record.task(name, fn) : Promise.reject(Object.assign(new Error('a task was not run: its lease is still opening'), { code: 'lease-busy' })));
    // The lease is ready only while its own work runs: not while it is being made (so a port is opened at first use, never when the
    // operations are minted), and never again once a later lease is current or it has begun to finish.
    const ready = () => current === record && record.working && leases.state() === 'ready';
    const terminal = createTerminalOpener({ port: terminals.port, ready, store: terminals.store, managed: terminals.managed, context: terminals.context });
    // The ports the root builds itself, over this lease only: its plain facet over its provision SDK, its publication over the
    // build's run, its view, the latched store and the run's publication barrier, and its theme runs opened by base name.
    const facet = createPlainFacet({ provisionSdk, ready });
    // The publication's owner taker goes straight into the lease's managed lifecycle, never named here: the lifecycle alone takes
    // owner halves, for the attempts its bound runners run. Its workspace coordinators (the selections' one registration channel)
    // and runners reach the build body through the sealer's private lease record alone; `retire` revokes them at the lease's end.
    // `ordinary` registers an ordinary (store-independent) dashboard publish, admitted only by the claim check below.
    const bases = { provision: provisionSdk, sdk };
    const provisionOf = (child) => made.fence(child[SDKS].provisionSdk);
    // The lease's ordinary registration admits a claim only as the journal issued it (host/dashboard-plain-publication.js, through
    // the terminal part's `consumeOrdinaryClaim`): for this very port and selection, this root's installed barrier, the claim's own
    // dashboard and token, and the barrier's current hold of that one dashboard; spent as it is admitted. A bare {dashboardId, token},
    // even a frozen copy of the real one while its hold is live, is no claim. Answers the hold's identity (the selection's for its
    // life: released or placed again, its permit sends nothing), else false.
    const ordinaryGuard = (claim, admitted, sel) => (ready() && barrier !== null && typeof terminals.consumeOrdinaryClaim === 'function'
      ? terminals.consumeOrdinaryClaim(claim, Object.freeze({ port: ordinaryPort, sel, barrier, dashboardId: admitted.dashboardId, token: admitted.token })) : false);
    const workflow = createLeaseWorkflow({ run: root.run, view, ready, provisionOf, bindLatched });
    // An attempt lease's private reclaim workspace (the `readers` part's `workflowReclaim`), handed to the lifecycle alone, which
    // fixes the family and row from the eligible attempt and hands each phase its one operation. Each call is a registered task of
    // this lease, so the lease's end waits for it: the private SDK's only transport is a GET-only client over this lease's fenced
    // Dataverse session and the task's own (revoked when the task settles), for the build's origin and provision authoring language
    // (no solution header, as the provision SDK has none). It answers only while the lease is working, and is checked again before
    // an answer is handed back, so nothing is handed back after the lease was cancelled or retired. No other lease kind has one.
    const reclaimWorkspace = readers && made.kind === 'attempt' ? Object.freeze((op, family, id, ...given) => task('workflow-reclaim', async (t) => {
      const gate = () => {
        const why = closedFor(record)() || (!ready() ? leaseRefusal(LEASE_CODES.FINISHED, 'its lease is not working') : null) || (t.cancelled() ? leaseRefusal(LEASE_CODES.CANCELLED, 'its lease was cancelled') : null);
        if (why) throw why;
      };
      gate();
      if (op !== 'readBody' && op !== 'prepareDraft') throw new TypeError(`no private reclaim operation '${op}'`);
      const out = await readers.workflowReclaim(readerClient(made.fence(t.client), false), input.env, input.authoringLanguageCode)[op](family, id, ...given);
      gate();
      return out;
    })) : undefined;
    // A view create's receipt runner, handed by the publication to this root alone (bindReceipt), never to one of its halves.
    let receiptRun = null;
    const leasePublication = createLeasePublication({ run: root.run, store: terminals.store, live: ready, barrier, from: view, bases, provisionOf,
      ordinaryGuard, dryFor: (binding) => dry.dryFor(binding), closed: closedFor(record), bindReceipt: (r) => { receiptRun = r; },
      forkOf: (child, ws) => made.fence(ws === provisionSdk ? child[SDKS].provisionSdk : ws === sdk ? child[SDKS].sdk : child[SDKS].fork(ws)) });
    const lifecycle = createManagedLifecycle({ ...leasePublication, receiptFrom: (...a) => receiptRun(...a), store: terminals.store, live: ready,
      bases, operation: made.kind, runManagedFeature: terminals.runManagedFeature, effects: workflow.runEffect, ...(reclaimWorkspace ? { reclaimWorkspace } : {}) });
    const { producer, workspaces, ordinary, managed: runners } = lifecycle;
    // What the body's plain record publishes through (host/dashboard-plain-publication.js publish): `register` refuses on the lease's
    // own terms before it reads anything (its typed end, or a lease other than an attempt), then hands the lease's registrar the
    // claim as given; `publication` is the lease publication's selector; `dataverseOf` the permit's scope's own provision Dataverse.
    const ordinaryPort = Object.freeze({
      register: (sel, claim) => {
        const why = closedFor(record)();
        if (why) throw why;
        if (made.kind !== 'attempt') throw Object.assign(new Error('an ordinary publish is registered in an attempt lease only'), { code: TERMINAL_CODES.REFUSED });
        ordinary(sel, claim);
      },
      publication: (sel) => producer(sel),
      dataverseOf: (child) => requestClientOf(provisionOf(child)),
    });
    record.retire = lifecycle.retire;
    const seenBase = (child, base) => made.fence(child[SDKS][BASE_KEYS[base]]);
    themes.adopt({ view, ready, sdks: { provision: provisionSdk, sdk }, seen: seenBase });
    // The lease's dry creates (engine/build/dry-opener.js): the `readers` part's dry create, made over the lease's own GET-only path (its
    // workspace and recipe stay in the part, so the root reaches no file system). Its view and chart ones are reached only through
    // the create pin below, predicting the provision SDK's push, which is the SDK those creates are sent through.
    // The publication above binds a dashboard one to each declared dashboard's receipt selection as that is registered (later).
    const capture = readers ? readers.dryCreate(readerClient(made.fence(view.dataverse), false).get, input.env) : null;
    const dry = createDryOpener({ env: input.env, closed: closedFor(record), task, store: terminals.store, capture });
    // The lease's view and chart creation port (engine/build/create-port.js), the one caller of its create pin: both are made here, once, and
    // cost nothing until a create calls them. The pin reads the draft over the create child's provision workspace (`localDraft`).
    const runCreate = createViewChartPort({ view, run: root.run, ready, store: terminals.store, provisionOf: (child) => made.fence(child[SDKS].provisionSdk, BESIDE), witness: lifecycle.viewWitness,
      pin: dry.pinFor({ run: root.run, provisionOf, localDraft: readers ? readers.localDraft : null, sdk: provisionSdk }) });
    // The lease's protected configuration port is selected through the root's hookup over this lease's own solution SDK and a reader
    // of it (GET only: the port's sends go through the lease's bindings), read when it is selected, never at the mint.
    const solutionRead = (name) => (...args) => { const dataverse = requestClientOf(sdk); return Reflect.apply(dataverse[name], dataverse, args); };
    const select = (leaseBindings) => {
      const spec = input.spec;
      const args = { spec, dataverse: Object.freeze({ get: solutionRead('get'), getAbsolute: solutionRead('getAbsolute') }), solution: spec && spec.solution && spec.solution.uniqueName, sdk };
      return terminals.selectPort(Object.freeze(args), leaseBindings);
    };
    // A plain build's row proof reads through the `readers` part's exact read (its trusted decoder) over the same solution read.
    const rowRead = readers ? (kind, id) => readers.exactRow(solutionRead('get'), kind, id) : null;
    const configuration = createConfigurationInput({
      run: root.run, view, ready, provisionOf, solutionOf: (child) => made.fence(child[SDKS].sdk), terminal, protectedContext: terminals.protectedContext,
      managed: terminals.managed, plainCreates: terminals.plainCreates, select, rowRead,
    });
    const inputs = { configuration, managed: { runSet: managedSetOf(configuration), runCreate }, workflow, publication: { producer }, theme: { openNamed: themes.openNamed(ready) }, plain: { facet } };
    const bag = {};
    const seen = new Set();
    for (const family of FAMILIES) {
      // Unbound, so a maker is not handed the makers part as its receiver. A maker's own failure refuses the lease not-composed,
      // so a caller can tell composition from work, with whatever was thrown (an Error, undefined, a string) kept as the cause,
      // unchanged and unread.
      let port;
      try {
        port = Reflect.apply(makers[family], undefined, [Object.freeze(inputs[family])]);
      } catch (thrown) {
        throw notComposed(`the ${family} maker failed`, { cause: thrown });
      }
      checkPort(family, port, seen, earlier, notComposed);
      if (Object.hasOwn(ROOT_BUILT, family) && port !== inputs[family][ROOT_BUILT[family]]) throw notComposed(`the ${family} port is not the one the root built for the lease`);
      // The managed port projects the root's own two functions (engine/build/lease-makers.js), and its `creates` is what `bound` carries to
      // the body as the creation port: compared by identity, so a forwarding look-alike of the same shape is refused.
      if (family === 'managed' && (port.set !== inputs.managed.runSet || port.creates.run !== runCreate)) throw notComposed('the managed port is not the projection of the set and creation port the root built for the lease');
      bag[family] = port;
    }
    const ops = Object.freeze(bag);
    for (const value of seen) earlier.add(value);
    const creates = leaseCreatesOf({ ready, closed: closedFor(record), plainCreates: terminals.plainCreates, notComposed });
    const state = () => (current !== record ? 'finished' : (ready() ? 'ready' : leases.state()));
    // The lease's kind is owner-fixed data beside its liveness and SDKs: the sealer may read it, no maker names it.
    // `bound` is what the root hands the build body beside the operations, through the sealer's private record only: the opener of
    // the lease's workspace coordinators (the one registration channel, each with its runner), each base workspace's runner and
    // the ordinary publish's port (answered to a call with no argument), the lease's selected protected configuration view (selectedViewOf) for the body's
    // configuration (a plain build's ready lease answers literal null, selecting and reading nothing, and lease-finished once not ready),
    // and the lease's view and chart creation port (its managed port's `creates`), which the body's stable creates are made on (asked
    // through a function, as every carried member is: engine/build/entry-pair.js carriedOf). `creates`, the lease's ordinary create port
    // (leaseCreatesOf), goes beside its SDKs: the entry hands it to the body in place of any caller's. So does the run's publication
    // barrier, the write parts' own (null when they carry none): the body publishes and reports through the barrier the root ends with.
    const sealed = input.seal(ops, Object.freeze({
      state, sdk, provisionSdk, creates, publicationBarrier: barrier, kind: made.kind, connections: inventoryFor(made.kind, task, state),
      bound: Object.freeze({ workspaces, runners, ordinary: (...given) => { if (given.length) throw Object.assign(new Error('an ordinary publish is registered through its port, never by a claim handed here'), { code: TERMINAL_CODES.REFUSED }); return ordinaryPort; }, configurationView: () => { if (terminals.managed) return selectedViewOf(configuration); if (ready()) return null; throw Object.assign(new Error('no configuration view was handed out: its lease is not ready'), { code: LEASE_CODES.FINISHED }); }, creationPort: () => ops.managed.creates }),
    }));
    records.set(sealed, record);
    if (readers) makeReaders(view, made, record, task);
    const commandStateClient = roles.commandState ? made.fence(view['command-state']) : undefined;
    // The inline verify's translation export reader (engine-build-deps.js verifyReaders): `translationExport(name)` answers the archive
    // bytes of the one ExportTranslation the run's reserved `translation-export` connection sends. The connection is POST-only and does
    // not resend by itself, but nothing refuses a second call, so this reader is what keeps the long action from running twice: it calls
    // it once, never again on a 5xx or a lost answer. It sits behind the lease's fence, so a reader kept past its lease refuses unsent.
    // It lives here, not on Built, because only a lease can fence it to the running post lease. A root that reserved no such connection
    // hands none, and the captions stay unverified: they are never exported through the provision SDK instead. The action answers 200 with
    //   { "@odata.context": "...#Microsoft.Dynamics.CRM.ExportTranslationResponse", "ExportTranslationFile": "<base64 of a zip>" }
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/exporttranslation
    // The verify's selectors below (its translation export reader and theme run) are the post lease's alone: a pre or attempt lease
    // carries neither, and admits no theme reader, so nothing the build or its identity read is handed can reach the verify's readers.
    const post = made.kind === 'post';
    const exportClient = post && roles.translationExport ? made.fence(view['translation-export']) : undefined;
    // The export goes where today's route sends it: the action's path under the provision SDK's own API root (v9.0), the root
    // host/translation-labels.js reaches through that SDK's `dataverse.post`, so the two routes cannot drift to different versions.
    // `apiUrl` only composes the url and sends nothing. It is asked here, while the lease is made, of the view's SDK: the lease's
    // fenced one refuses until the lease is ready, and the export itself never goes through either.
    const exportUrl = exportClient && requestClientOf(view[SDKS].provisionSdk).apiUrl('/solutions/Microsoft.Dynamics.CRM.ExportTranslation');
    const translationExport = exportClient && Object.freeze(async (solutionName) => {
      const answer = await exportClient.post(exportUrl, { SolutionName: solutionName });
      const file = answer.body && answer.body.ExportTranslationFile;
      if (!(answer.status >= 200 && answer.status < 300) || typeof file !== 'string') throw new Error(`HTTP ${answer.status}: the translation export answered no ExportTranslationFile`);
      // Node's lenient decode (both alphabets, characters outside them skipped, the first '=' ends it), as Node's own
      // base64 decode gave it; the archive is bytes (a Uint8Array), which is all its one reader (engine-build-deps.js verifyReaders) asks of it.
      return decodeBase64(file);
    });
    // The inline verify's theme state (verify-model-app.js readerFor `appTheme`): one fresh verification state for this post lease, made
    // at its first ask and answered to every later one, over the reads port of the root's own 'provision' run, so the verify's reads meet
    // the very checks the build's did. It carries neither the memberships that run proved nor the setting's component type it read:
    // the verify proves after the apply what the apply proved before it, or a record another maker took out of the solution since would
    // read as live. It keeps, as a copy, the apps whose theme set the build left uncertain, because a read that happens to match cannot
    // settle a set whose outcome is unknown. The root's run is neither cleared nor replaced: a later lease finds it as the build left it.
    // The verify asks with the SDK of the isolated reader it opened through THIS lease for theme reads (makeReaders), so that SDK is
    // taken by identity while it is live: each scoped read goes through the reader's own workspace and GET-only connection, seen under
    // the lease's theme read child (`seen` forks the reader over it, never the child's provision SDK). The lease's ingress is checked
    // first, so a retained selector answers the lease's own refusal; then a foreign, copied, earlier or disposed SDK is refused unsent.
    const theirs = new WeakSet();
    const themeRefused = (why) => Object.assign(new Error(`app.theme: ${why}; nothing was read or written.`), { code: 'APP_THEME_READ_INCOMPLETE' });
    record.admitTheme = post ? (reader) => {
      const seen = (child, base) => {
        if (base !== 'provision') return seenBase(child, base);
        if (!theirs.has(reader)) throw themeRefused('this reader was disposed');
        return made.fence(child[SDKS].fork(reader));
      };
      // Adopting names the lease's solution SDK again with the entry it already has: adopt takes both bases at once.
      themes.adopt({ view, ready, sdks: { provision: reader, sdk }, seen });
      theirs.add(reader);
      return () => theirs.delete(reader);
    } : null;
    let verifyRun = null;
    const themeRunFor = post ? Object.freeze((candidate) => {
      const why = closedFor(record)();
      if (why) throw why;
      if (candidate !== provisionSdk && !theirs.has(candidate)) throw themeRefused('the SDK is not a live one this lease handed the verify');
      if (verifyRun === null) {
        const producer = themes.openNamed(ready)('provision');
        verifyRun = createAppThemeRun(producer.reads);
        for (const appId of producer.unknown) verifyRun.unknown.add(appId);
      }
      return verifyRun;
    }) : undefined;
    return { sdk: made.asIs(sdk), provisionSdk: made.asIs(provisionSdk), ops: made.asIs(sealed), commandStateClient: made.asIs(commandStateClient), themeRunFor: made.asIs(themeRunFor), translationExport: made.asIs(translationExport) };
  }

  // The lease's two readers, over the lease scope's own Dataverse session behind the lease's fence (so a call is checked when it is
  // made, a method a maker saved included), each acquisition a registered task the lease's finish joins. The makers are handed only
  // that client and the environment: never the task, its client, a barrier, a raw session or the lease's adopt, which stays here.
  //   isolated reader  for every kind, GETs only; its maker is asked now for an opener, which must not send, so a lease that is
  //                    never read costs nothing; each call opens one fresh session, adopted by the lease as it is made.
  //   page backend     the ordinary authority of the session on an attempt (its sends pass the run's publication barrier, bound to
  //                    the write root, like every other send of the run), GETs only on a pre or post lease; LEASE-lived: its
  //                    acquisition task may settle, and the backend keeps working until it is disposed or the lease ends.
  // Either one completed after the lease's ingress closed is freed once and refused.
  // A reader's clean-up that fails when its lease releases it is a failed clean-up step of the build's end, as a failed release of
  // the bases is, not a failure of the lease: the lease's work is done and its result is the build's, and a failed lease would
  // refuse every later one while the end still reported a clean build. The caller that disposed it itself still sees the failure.
  // A lease's refusal once it is no longer the one being worked, else null: the build's root ended, a later lease current, or this
  // one finishing. Its readers and its dry creates check it as each call is made.
  const closedFor = (record) => () => {
    const state = leases.state();
    if (state === 'ended') return leaseRefusal(LEASE_CODES.CLOSED, 'the build\'s root has ended');
    if (current !== record || (state !== 'ready' && state !== 'finishing')) return leaseRefusal(LEASE_CODES.FINISHED, 'its lease has finished');
    return state === 'finishing' ? leaseRefusal(LEASE_CODES.FINISHING, 'its lease is finishing') : null;
  };

  function makeReaders(view, made, record, task) {
    const fenced = made.fence(view.dataverse);
    const closed = closedFor(record);
    const owned = (step) => (release) => made.adopt(() => Promise.resolve().then(release).catch((error) => { released.push(Object.freeze({ step, error })); }));
    const reader = createIsolatedReader({ open: readers.isolatedReader(readerClient(fenced, false), input.env), closed, adopt: owned('isolated-reader') });
    const acquire = createPageAcquirer({ make: () => readers.genpage(readerClient(fenced, made.kind === 'attempt'), input.env), closed, adopt: owned('page-backend') });
    // `themeReads: true` is the engine's intent, consumed here: the reader is made without the ambient theme decorator (the lease's
    // theme read child judges its reads), and admitted to the lease's theme run only once made and adopted, on a post lease only (no
    // other kind admits one, so there it is a plain reader); its dispose revokes it. The opener is told only the throwaway's NAME, from
    // that same selection and never from the caller (whose `throwawayPrefix` is dropped): `verify-theme-` for the reader this lease will
    // admit, `verify-dashboard-` for every other, as today's route names them (verify-model-app.js isolatedReaderFor).
    record.isolatedReader = Object.freeze((options) => task('isolated-reader', async () => {
      const { themeReads, throwawayPrefix: _callers, ...rest } = options || {};
      const themed = themeReads === true && typeof record.admitTheme === 'function';
      const session = await reader({ ...rest, throwawayPrefix: themed ? 'verify-theme-' : 'verify-dashboard-' });
      if (!themed) return session;
      const revoke = record.admitTheme(session.sdk);
      return Object.freeze({ sdk: session.sdk, dispose: () => { revoke(); return session.dispose(); } });
    }));
    record.genpage = Object.freeze(() => task('genpage', acquire));
  }

  async function end() {
    const settled = await root.end(primary);
    const bases = basesMade && await basesMade.catch(() => null);
    const after = [];
    if (bases) {
      try {
        // A host's release may answer with a promise: awaited here, its rejection is the end's failure rather than an escape.
        await bases.release();
      } catch (error) {
        after.push(Object.freeze({ step: 'bases', error }));
      }
    }
    return joined(settled, [...released, ...before], after);
  }

  const leases = createAttemptLeases({
    run: root.run,
    top,
    scope: () => root.run.attempt(),
    project,
    compat,
    end,
    authority,
  });

  const install = (sdk) => {
    const own = sdk[require('../transport/write-outcome.js').INSTALL_WRITE_PERMISSION];
    if (typeof own === 'function') { own(authority); authorized.add(sdk); }
  };
  // The bases are made once over the root's session, by the first lease or by the engine command's make (build-root.js), whichever
  // asks first; a failure is kept, so a later lease meets the same refusal rather than making them again.
  function basesOnce() {
    if (basesMade === null) basesMade = makeBases(input, client).then((made) => { bases = made; if (authority !== null) [made.sdk, made.provisionSdk].forEach(install); return made; });
    return basesMade;
  }

  /**
   * Runs `work(lease)` in a lease of `kind`. The first lease that fails to open (its operations refused or its sealer or reader
   * maker throwing) is final for the root: its work is not run, and every later lease is refused for the life of the root, so the
   * command must treat that first rejection as the end of the build. A lease member reaches no further than one level: what a
   * member hands out in turn (an SDK's own transport, kept past the lease) is refused by the run's gate with the gate's codes, not
   * the lease's - unsent either way. The work must not await the root's settle: an end awaits the lease's running work (an end
   * begun from outside cancels it and waits for it), so a settle awaited from inside that work would wait for itself.
   */
  async function withAttempt(kind, work) {
    // Refused by the leases themselves (no work, or a root that is ending), and before any base is made: bases made after the
    // root's end began would never be released.
    if (typeof work !== 'function' || settling) return leases.withAttempt(kind, work);
    await basesOnce();
    return leases.withAttempt(kind, async (projection) => {
      const record = records.get(projection.ops);
      record.task = projection.task;
      record.working = true;
      current = record;
      // A part the witness leaves out is undefined here, never a stand-in.
      const lease = Object.freeze({
        sdk: projection.sdk, provisionSdk: projection.provisionSdk, ops: projection.ops, commandStateClient: projection.commandStateClient, themeRunFor: projection.themeRunFor, translationExport: projection.translationExport,
        task: projection.task, isolatedReader: record.isolatedReader, genpage: record.genpage,
      });
      try {
        return await work(lease);
      } finally {
        record.working = false;
        // A selection kept past its lease answers nothing, whichever lease is current then.
        record.retire();
      }
    });
  }

  // `failed` are the clean-up failures met before the end began (the certification read's), kept ahead of the root's own.
  const settle = (thrown, failed = []) => {
    settling = true;
    if (primary === null && thrown) primary = thrown;
    if (before.length === 0) before = failed;
    return leases.settle();
  };

  // `prepare` answers nothing: the bases stay the leases' own.
  return Object.freeze({ withAttempt, cancel: () => leases.cancel(), settle, prepare: async () => { await basesOnce(); } });
}

return Object.freeze({ createRootLeases });
}

module.exports = { createApplyRootLeases, FAMILIES, HOST };
