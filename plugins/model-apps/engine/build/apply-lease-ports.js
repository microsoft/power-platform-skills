'use strict';

// The ports of one build lease that no feature family's member list decides. Each is made per lease, over what the build root
// owns for that lease (its liveness, its SDKs), and handed out frozen at every level; none of them carries that state as a member,
// so what a family is handed cannot be turned back into the root's own.

const { TERMINAL_CODES } = require('../gates/build-ports.js');
const { createBuildDispatch, createBuildPermit, createLeaseReader, DISPATCH_CODES } = require('../gates/build-dispatch.js');
const { dashboardKey } = require('../gates/publication-answers.js');
const { themeRunsOver, THEME_BASES } = require('../features/app/app-theme-reads.js');
const { createDeclaredDashboard } = require('./dashboard-facet.js');
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call

const notComposed = (message) => Object.assign(new Error(`the lease port was not composed: ${message}`), { code: TERMINAL_CODES.NOT_COMPOSED });
const finished = () => Object.assign(new Error('the lease that made this port has finished'), { code: TERMINAL_CODES.LEASE });

// The members a family supplies for its lease's terminal port (engine/gates/build-ports.js `TerminalLease`). The lease's liveness,
// its managed binding store and whether the build is protected-eligible are the root's to fix, never a family's: a family that
// could name them could open a port over a lease that is not ready, over a store the build never latched, or open a plain port
// in a protected build. They are not among the members, so a family that gives one is refused as giving an unknown member. The
// context whose `claimValue` the authority calls at every value write is the root's too, bound by it to its one checked context.
const TERMINAL_MEMBERS = Object.freeze(['valueSet', 'open', 'protectedDriver', 'plainDriver', 'openManagedSet', 'push', 'rowSeen', 'readRow']);

// Reads the family's members as own data properties of a plain object, each exactly once: a getter is refused without being run,
// because a member read through an accessor could answer differently when the authority reads it than when it was checked here.
function terminalMembers(given) {
  if (given === null || typeof given !== 'object' || Object.getPrototypeOf(given) !== Object.prototype) throw notComposed('the terminal members are not a plain object');
  for (const key of Reflect.ownKeys(given)) {
    if (typeof key !== 'string' || !TERMINAL_MEMBERS.includes(key)) throw notComposed(`the terminal members have a member '${String(key)}' that is not one of ${TERMINAL_MEMBERS.join(', ')}`);
  }
  const read = {};
  for (const name of TERMINAL_MEMBERS) {
    const d = Object.getOwnPropertyDescriptor(given, name);
    if (d === undefined) throw notComposed(`the terminal members have no '${name}'`);
    if (!('value' in d)) throw notComposed(`the terminal members give '${name}' as an accessor`);
    if (typeof d.value !== 'function') throw notComposed(`the terminal members' '${name}' is not a function`);
    read[name] = d.value;
  }
  return read;
}

/**
 * The terminal opener of one lease: `open(members)` answers the lease's terminal port, made by the root's authority over the
 * family's members and the lease's liveness, store, managed flag and context as the root fixes them - at most once per lease. An open while
 * the lease is not ready (while it is still being made, or once it has finished) is refused `lease-finished`, and one whose members
 * are refused `not-composed`; neither reaches the authority or spends the opener. The opener holds the authority's `port` only in
 * its closure, so nothing it is or answers reaches the authority.
 *
 * @param {{port: (lease: object) => object, ready: () => boolean, store: () => object|null, managed: boolean, context: {claimValue: Function}}} parts
 * @returns {Readonly<{open: (members: object) => object}>}
 */
function createTerminalOpener({ port, ready, store, managed, context } = {}) {
  if (typeof port !== 'function' || typeof ready !== 'function' || typeof store !== 'function' || typeof managed !== 'boolean' || !context || typeof context.claimValue !== 'function') {
    throw notComposed('the terminal opener needs the authority\'s port, the lease\'s liveness, its store, its managed flag and its context');
  }
  let spent = false;
  function open(members) {
    if (!ready()) throw finished();
    if (spent) throw Object.assign(new Error('the lease\'s terminal port is opened once'), { code: TERMINAL_CODES.REFUSED });
    const read = terminalMembers(members);
    // Spent before the authority is asked: a second open from inside the port's making finds the opener taken.
    spent = true;
    // Frozen and owned here: the authority reads these members when each call is made, and keys its records by this object.
    return port(Object.freeze({ ...read, context, ready, store, managed }));
  }
  return Object.freeze({ open });
}

// The members of the provision SDK the web resource reconcile calls (engine/features/web-resources/web-resource-reconcile.js): its reads go through
// the Dataverse client's `get` / `getAbsolute` (with `apiUrl` only to name a request in an error), its writes through the SDK's
// web resource create and update. Nothing else of the provision SDK is reachable through the facet.
const DATAVERSE_MEMBERS = Object.freeze(['get', 'getAbsolute', 'apiUrl']);
const WRITE_MEMBERS = Object.freeze(['createWebResource', 'updateWebResource']);

function memberOf(owner, name, what) {
  const member = owner[name];
  if (typeof member !== 'function') throw notComposed(`the provision SDK's ${what}'${name}' is not a function`);
  return member;
}

// `fn` behind `ready`: refused unsent, before its arguments are read, once the lease is no longer the one being worked. The lease
// fences its provision SDK one level deep only, so its Dataverse client, read through it, would otherwise outlive the lease here.
const live = (ready, owner, fn) => (...args) => (ready() ? fn.apply(owner, args) : Promise.reject(finished()));

/**
 * The plain facet of a lease: the provision SDK as the web resource reconcile uses it, each sending member refused once the lease
 * is not ready. The members are read once, when the facet is made, so what was checked is what is called.
 *
 * @param {{provisionSdk: object, ready: () => boolean}} parts - the lease's provision SDK and the root's liveness of that lease
 * @returns {Readonly<{provision: Readonly<{dataverse: Readonly<{get: Function, getAbsolute: Function, apiUrl: Function}>,
 *   createWebResource: Function, updateWebResource: Function}>}>}
 */
function createPlainFacet({ provisionSdk, ready } = {}) {
  if (typeof ready !== 'function') throw notComposed('the lease\'s liveness is not a function');
  if (provisionSdk === null || typeof provisionSdk !== 'object') throw notComposed('the lease has no provision SDK');
  const dataverse = requestClientOf(provisionSdk);
  if (dataverse === null || typeof dataverse !== 'object') throw notComposed('the provision SDK has no Dataverse client');
  const client = {};
  for (const name of DATAVERSE_MEMBERS) {
    const member = memberOf(dataverse, name, 'Dataverse client\'s ');
    // `apiUrl` only composes a URL from its argument and sends nothing, so a request kept past its lease can still be named in
    // the error that reports it.
    client[name] = name === 'apiUrl' ? (path) => member.call(dataverse, path) : live(ready, dataverse, member);
  }
  const provision = { dataverse: Object.freeze(client) };
  for (const name of WRITE_MEMBERS) provision[name] = live(ready, provisionSdk, memberOf(provisionSdk, name, ''));
  return Object.freeze({ provision: Object.freeze(provision) });
}

// No store latched means no managed dispatch: a protected selection's receipt, permit and owner take are refused with this at
// their use, before any mark, callback or send, and a protected-eligible build is never given a plain publish in their place.
const storeMissing = () => Object.assign(new Error('no publication was made: the managed binding store is not latched'), { code: TERMINAL_CODES.STORE_MISSING });
const DASHBOARD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The publication of one lease over the build's dispatch (engine/gates/build-dispatch.js), one dispatch per REGISTERED selection.
 * The two halves of a selection's dispatch are separate values, each asked for by its own call, and never travel in one object.
 * createLeasePublication(parts) answers the root alone {publication, takeOwner, workspaces, retire}:
 * - publication, a frozen function with no members, (sel) => producer half: {ready, receiptReady, receipt(args, fn),
 *   permit(args, fn)} (and `dry`, below), each taken for the lease's own view, the same half for every call with one selection.
 *   `ready()` means a live, store-backed dispatch: while no store is latched it is false, and the receipt, permit and owner take
 *   are refused protected-store-missing (the store is read again at each use, so an early miss never poisons the later latch);
 * - `takeOwner(publication, sel)` answers that selection's owner half {window, commit, endCommitted, membership}, for the managed attempt's
 *   owner only, at most once per selection of the lease: a second take is refused, so the owner half has exactly one holder, and a
 *   code that took it first leaves the managed owner refused rather than sharing its windows. A producer that held the owner half
 *   could end a window its commit never earned, so no owner taker is exported: the root keeps this one and hands no maker the pair;
 * - `workspaces({purpose, operation, base})` opens a coordinator {register(sel, workspace), close()} for one workspace scope: its
 *   first registration is the base's own SDK (the source workspace), its one later registration an isolated workspace made from
 *   it, which revokes the source; its close (the scope's exit) revokes what it registered. A dashboard scope over the provision
 *   base may name its declared create `target` (one row id, fixed as the scope opens): each selection it registers then has a
 *   fifth producer member, `dry(kind, id, artifact)`, the lease's dry create (engine/build/dry-opener.js) bound to that selection's
 *   workspace, the dashboard kind and that row, refused by the lease's `closed` first, then once revoked. The owner never has it.
 *   A dashboard scope's selection runs its permit's and receipt's work as `work(facet)`, never with the dispatch's child: the
 *   facet is its registered workspace as `forkOf(child, workspace)` forks it, narrowed to one row (engine/build/dashboard-facet.js);
 * - `ordinary(sel, {dashboardId, token})` registers a selection for an ORDINARY publish: one plain dashboard's, under its own
 *   journal's hold token, refused first by the lease's `closed`, then admitted only when the root's `ordinaryGuard(claim, own
 *   copy, sel)` answers the identity of that claim's hold (false or none: refused). The selection keeps it: a permit, and its mark
 *   before dispatch, send nothing once the barrier's hold of it (`publishScreen().ordinaryHold`) is not that very one.
 *   Its producer has no managed dispatch (never ready, no receipt, no owner half) and its permit needs no store: the run's own
 *   permit over the same barrier, for exactly that dashboard and token. Ordinary is what the root registered, never what a
 *   permit's arguments, a missing store or `ready()` suggest: a protected selection without a store refuses whatever it names.
 *   A registration is ONE physical publish: its first admitted dispatch (the permit's mark) spends it, even should that mark
 *   then fail, and a later permit on it is refused before anything is marked, run or sent (a withheld or refused permit spends
 *   nothing). One claim registers once per lease (its dashboard compared as the run compares one: case and braces aside), so a
 *   needed re-publish is a NEW claim, under the journal's next hold token;
 * - `retire()` revokes every selection and coordinator of the lease, at the lease's end.
 *
 * Both halves only LOOK UP a selection: presenting an object registers nothing. A selection is a key the trusted workspace code
 * mints and registers, and it is never read (no member, no prototype, no trap): an object that was never registered, a copy of a
 * registered one, another lease's or a revoked one is refused before any dispatch is made for it or any take is spent, so a
 * producer cannot make a dispatch of its own by inventing a key, and a key kept past its scope or its lease answers nothing.
 *
 * What the root fixes, so neither half can choose it: the store (the one the build latched, read when a selection's dispatch is
 * first made, never named by a caller), the lease's liveness, the run's publication barrier, the view a receipt or permit is
 * taken for, and the bases a source workspace must be. Only `bindReceipt` is handed, once, the runner `(sel, child, descriptor,
 * fn)` of a window's prepared receipt opened from a view create's own `child` (its refusal witness), which no half carries.
 *
 * @param {{run: object, store: () => object|null, live: () => boolean, barrier?: object|null, from: object, bindReceipt?: (runner: Function) => void,
 *   bases: {provision: object, sdk: object}, ordinaryGuard?: (claim: object, admitted: {dashboardId: string, token: string}, sel: object) => object|false, provisionOf?: Function, dryFor?: Function, closed?: () => Error|null, forkOf?: (child: object, workspace: object) => object}} parts
 * @returns {Readonly<{publication: (sel: object) => Readonly<{ready: Function, receiptReady: Function, receipt: Function, permit: Function, dry?: Function}>,
 *   takeOwner: (publication: Function, sel: object) => Readonly<{window: Function, commit: Function, endCommitted: Function, membership: Function}>,
 *   workspaces: (scope: {purpose: string, operation: string, base: 'provision'|'sdk', target?: string}) => Readonly<{register: Function, close: Function}>,
 *   ordinary: (sel: object, claim: {dashboardId: string, token: string}) => void, retire: () => void}>}
 */
// The two SDKs of a lease a workspace scope starts from: the provision SDK (the dashboards' source) and the build's own SDK.
const LEASE_BASES = Object.freeze(['provision', 'sdk']);

function createLeasePublication({ run, store, live, barrier = null, from, bases, ordinaryGuard = null, provisionOf = null, dryFor = null, closed = () => null, forkOf = null, bindReceipt = null } = {}) {
  if (!run || typeof run.pending !== 'function' || typeof run.runPublishPermit !== 'function' || typeof store !== 'function' || typeof live !== 'function') {
    throw notComposed('a lease publication needs the run, the latched store and the lease\'s liveness');
  }
  if (bases === null || typeof bases !== 'object' || !LEASE_BASES.every((b) => bases[b] !== null && typeof bases[b] === 'object')) {
    throw notComposed('a lease publication needs the lease\'s provision and build SDKs as its workspace bases');
  }
  const base = Object.freeze({ provision: bases.provision, sdk: bases.sdk });
  // The lease's view, checked once against the run that will take its receipts: the run looks it up in its own records and reads
  // nothing of it, so a view of another run is refused here rather than at the first publish.
  try {
    if (from === null || typeof from !== 'object') throw new TypeError('not a view');
    run.pending(from);
  } catch {
    throw notComposed('a lease publication is taken for a view of the build\'s own run');
  }
  let retired = false;
  // Registered selections, each keyed by the object the trusted code minted. The key is only ever a WeakMap key: its identity is
  // what selects, so nothing of it is read and a Proxy's traps never run.
  const registered = new WeakMap();
  const refused = (why) => Object.assign(new Error(`this publication is not open to the selection: ${why}`), { code: TERMINAL_CODES.REFUSED });
  const isKey = (sel) => sel !== null && (typeof sel === 'object' || typeof sel === 'function');
  function lookup(sel) {
    if (!isKey(sel)) throw notComposed('a publication is selected by an object');
    const entry = registered.get(sel);
    if (!entry || !entry.active || entry.scope.closed || retired) throw refused('it was never registered for this lease, or its workspace scope has ended');
    return entry;
  }
  // A registered selection's dispatch is made at its first use and kept on its entry, so the producer and the owner of one
  // selection share one dispatch (the owner's windows and the producers' receipts note to one store), and another selection gets
  // its own. Until the build latches a store none is made (the store is read again at each use until then).
  function dispatchOf(entry) {
    if (entry.dispatch) return entry.dispatch;
    const latched = store();
    if (!latched) return null;
    entry.dispatch = createBuildDispatch({ run, store: latched, live, barrier });
    return entry.dispatch;
  }
  // A protected selection's producer, one per selection whether or not a store is latched yet: each use asks for the dispatch, so
  // the first use after the latch is real. A store that throws is not an absent one: its own failure is the caller's answer (a
  // rejection, for the receipt and the permit), never protected-store-missing.
  const producerOf = (entry) => {
    const port = () => { const made = dispatchOf(entry); return made ? made.port : null; };
    const use = (name, args, fn) => {
      let made;
      try { made = port(); } catch (error) { return Promise.reject(error); }
      if (!made) return Promise.reject(storeMissing());
      return entry.scope.purpose === 'dashboard' || (entry.scope.purpose === 'managed-table' && name === 'permit') ? (entry.scope.purpose === 'dashboard' ? declared : tablePermit)(entry, name, args, fn, (given, adapt) => made[name](from, given, adapt)) : made[name](from, args, fn);
    };
    return Object.freeze({
      ready: () => live() === true && port() !== null,
      receiptReady: (token, sendEpoch) => { const made = port(); return made !== null && made.receiptReady(token, sendEpoch); },
      receipt: (args, fn) => use('receipt', args, fn),
      permit: (args, fn) => use('permit', args, fn),
      // The lease's own refusal first (finishing, finished, the root's end: what its dry creates answer), then the selection
      // looked up again, so a face kept past its lease answers as they do, and one revoked in a live lease works nothing out.
      ...(entry.dry ? { dry: Object.freeze((kind, id, artifact) => { const why = closed(); return why ? Promise.reject(why) : (entry.active && !retired ? entry.dry(kind, id, artifact) : Promise.reject(refused('its workspace scope has ended'))); }) } : {}),
    });
  };
  // The one permit implementation the managed dispatch uses too (engine/gates/build-dispatch.js createBuildPermit), over the
  // same run and so the same installed barrier: an ordinary publish is never given the ambient permit, a store or a window.
  const sharedPermit = createBuildPermit({ run, live });
  // The lease's liveness (exactly true) checked before anything of a permit's arguments is read, and a caller's own `role` refused,
  // here rather than left to the shared permit's own, separate checks.
  const permitIngress = (args) => (live() !== true ? Object.assign(new Error('nothing was sent: the lease is not live'), { code: DISPATCH_CODES.NOT_LIVE })
    : args !== null && typeof args === 'object' && Object.hasOwn(args, 'role') ? Object.assign(new Error('the permit was not taken: its role is the build\'s, not the caller\'s'), { code: DISPATCH_CODES.OWNER_KEY }) : null);
  // A dashboard scope's selection runs its permit's and receipt's work over its own workspace's facet (engine/build/dashboard-facet.js),
  // never the dispatch's child; `forkOf(child, workspace)` is the root's fork of a registered workspace over that child.
  const declared = createDeclaredDashboard({ forkOf, closed, live, active: (entry) => entry.active && !entry.scope.closed && !retired, ingress: permitIngress, refused, notComposed });
  // A managed table scope's permit (host/managed-scope-publisher.js) hands its work no gate child: ONE frozen {post} over that
  // child's provision Dataverse client (`provisionOf(child)`, the scope's own lineage, so its send is the permit's), which sends
  // only the codec's request (engine/codec/publish-xml.js: POST /PublishXml with a string ParameterXml) and nothing once the work
  // has settled, nor once its selection or the lease has ended. The table the request names is still the run's gate's to screen.
  function tablePermit(entry, _name, args, work, send) {
    const stop = permitIngress(args) || (entry.active && !entry.scope.closed && !retired ? null : refused('its workspace scope has ended'));
    if (stop) return Promise.reject(stop);
    const target = args !== null && typeof args === 'object' ? args.scope : null;
    if (target === null || typeof target !== 'object' || target.type !== 'table' || typeof target.table !== 'string' || target.table === '' || typeof work !== 'function') {
      return Promise.reject(refused('a managed table permit names one table, and its work'));
    }
    // The root's own frozen copy goes to the run, so what was checked is what the gate reads.
    const given = Object.freeze({ token: args.token, scope: Object.freeze({ type: 'table', table: target.table }), onDispatch: args.onDispatch, onWithheld: args.onWithheld, onRefused: args.onRefused });
    try {
      return send(given, (child) => {
        const dataverse = typeof provisionOf === 'function' ? Object(requestClientOf(provisionOf(child))) : {};
        if (typeof dataverse.post !== 'function') throw notComposed('the managed table scope has no provision Dataverse client; nothing was sent');
        let open = true;
        const post = Object.freeze((path, body) => {
          if (!open || !entry.active || entry.scope.closed || retired || live() !== true) return Promise.reject(refused('its workspace scope, its lease or its work has ended'));
          const xml = body !== null && typeof body === 'object' ? Object.getOwnPropertyDescriptor(body, 'ParameterXml') : undefined;
          if (path !== '/PublishXml' || !xml || !('value' in xml) || typeof xml.value !== 'string') return Promise.reject(refused('a managed table publish sends one PublishXml request with its ParameterXml'));
          try { return dataverse.post('/PublishXml', { ParameterXml: xml.value }); } catch (error) { return Promise.reject(error); }
        });
        const end = () => { open = false; };
        let out;
        try { out = work(Object.freeze({ post })); } catch (error) { end(); throw error; }
        // Settled by the promise's own internal state, never its (overridable) `then`: anything else ends the work as it returns.
        try { return Promise.prototype.then.call(out, (value) => { end(); return value; }, (error) => { end(); throw error; }); } catch { end(); return out; }
      });
    } catch (error) {
      return Promise.reject(error);
    }
  }
  // An ordinary selection's producer: not a managed dispatch, so never ready and without a receipt, its permit for exactly the
  // dashboard and hold token the root registered, past `permitIngress`, and only while the barrier's hold is the one it was admitted under.
  const heldNow = (scope, token) => (barrier !== null && typeof barrier === 'object' ? barrier.publishScreen().ordinaryHold(token, scope.id) : null);
  const ordinaryProducer = (entry, scope, token) => Object.freeze({
    ready: () => false,
    receiptReady: () => false,
    receipt: () => Promise.reject(refused('an ordinary publish takes no receipt')),
    permit: (args, fn) => {
      const stop = permitIngress(args);
      if (stop) return Promise.reject(stop);
      try {
        if (retired || !entry.active) throw refused('the lease has ended');
        if (entry.spent) throw refused('an ordinary registration is one publish, and it was dispatched');
        if (heldNow(scope, token) !== entry.held) throw refused('its permit was not taken: the hold its registration was admitted under was released or placed again');
        if (args === null || typeof args !== 'object') throw refused('a permit names its token and scope');
        const { token: given, scope: target, onDispatch, onWithheld, onRefused } = args;
        if (given !== token || target === null || typeof target !== 'object' || target.type !== 'dashboard' || dashboardKey(target.id) !== dashboardKey(scope.id)) {
          throw refused('an ordinary permit is for the dashboard and hold token the root registered');
        }
        // Spent as the run admits the dispatch, before the caller's mark runs: a second permit already under way when the first is
        // admitted fails its own mark, so it sends nothing.
        const mark = typeof onDispatch !== 'function' ? onDispatch : function mark(...marked) {
          if (entry.spent) throw refused('an ordinary registration is one publish, and it was dispatched');
          if (heldNow(scope, token) !== entry.held) throw refused('nothing was marked: the hold its registration was admitted under was released or placed again');
          entry.spent = true;
          return onDispatch.apply(this, marked);
        };
        // The root's own frozen scope goes to the run, not the caller's object, so what was checked is what the run reads.
        return sharedPermit(from, Object.freeze({ token, scope, onDispatch: mark, onWithheld, onRefused }), fn);
      } catch (error) {
        return Promise.reject(error);
      }
    },
  });
  // A claim is two own data properties, read by descriptor so a getter never runs.
  const claimOf = (claim) => {
    const own = (key) => { const d = claim !== null && typeof claim === 'object' ? Object.getOwnPropertyDescriptor(claim, key) : undefined; return d && 'value' in d ? d.value : undefined; };
    const [dashboardId, token] = [own('dashboardId'), own('token')];
    if (!DASHBOARD_ID.test(dashboardKey(dashboardId)) || typeof token !== 'string' || token === '') {
      throw refused('an ordinary publish is claimed for one dashboard id and its journal hold token, each given as a value');
    }
    return Object.freeze({ dashboardId, token });
  };
  // The claims registered in this lease, each its dashboard's key and its hold token.
  const claimed = new Set();
  const ordinary = Object.freeze((sel, claim) => {
    const why = closed();
    if (why) throw why;
    if (!isKey(sel)) throw notComposed('a publication is selected by an object');
    if (retired) throw refused('the lease has ended');
    if (registered.has(sel)) throw refused('a selection is registered once');
    const admitted = claimOf(claim);
    const claimKey = `${dashboardKey(admitted.dashboardId)}\n${admitted.token}`;
    if (claimed.has(claimKey)) throw refused('a claim registers once: a re-publish is a new claim, under the journal\'s next hold token');
    const held = typeof ordinaryGuard === 'function' ? ordinaryGuard(claim, admitted, sel) : false;
    if (!held) throw refused('the root admitted no ordinary publish of this dashboard under this hold token');
    claimed.add(claimKey);
    const entry = { scope: { closed: false }, active: true, ordinary: true, dispatch: null, taken: false, spent: false, held };
    entry.producer = ordinaryProducer(entry, Object.freeze({ type: 'dashboard', id: admitted.dashboardId }), admitted.token);
    registered.set(sel, entry);
  });
  // Each half's call reads its selection only: a second argument (a store, a view) is never read. A protected selection's dispatch
  // is made when it is selected once a store is latched (an ordinary one has none to make).
  const publication = Object.freeze((sel) => { const entry = lookup(sel); if (!entry.ordinary) dispatchOf(entry); return entry.producer; });
  const takeOwner = Object.freeze((pub, sel) => {
    if (pub !== publication) throw notComposed('the owner half is taken from its own lease publication');
    const entry = lookup(sel);
    if (entry.ordinary) throw refused('an ordinary publish has no owner half');
    if (live() !== true) throw finished();
    if (entry.taken) throw refused('the owner half of this publication is taken once');
    const made = dispatchOf(entry);
    // Refused for want of a store, the take is not spent: the selection's owner half is still taken once, after the latch.
    if (!made) throw storeMissing();
    entry.taken = true;
    return Object.freeze({ ...made.owner, membership: (handle, { ids } = {}, work) => membership(made, handle, ids, work) });
  });
  // The owner's membership callback over its closed window: beneath the lease's view, in the window's membership scope (engine/gates/
  // build-dispatch.js), granted only while `work` runs (the scope's lineage closes as it settles, and refuses every later request
  // before its hand-off); its child is exactly that scope's provision SDK's {addSolutionComponent}.
  async function membership(made, handle, ids, work) {
    return await from.withScope(made.membershipGrant(handle, { ids }), (child) => {
      const sdk = typeof provisionOf === 'function' ? Object(provisionOf(child)) : {};
      if (typeof sdk.addSolutionComponent !== 'function') throw Object.assign(new Error('the membership scope has no addSolutionComponent; nothing was sent'), { code: 'membership-port-incomplete' });
      return work(Object.freeze({ addSolutionComponent: (...a) => sdk.addSolutionComponent(...a) }));
    });
  }
  const workspaces = Object.freeze(({ purpose, operation, base: scopeBase, target } = {}) => {
    if (retired) throw refused('the lease has ended');
    if (typeof purpose !== 'string' || !purpose || typeof operation !== 'string' || !operation || !LEASE_BASES.includes(scopeBase)) {
      throw notComposed(`a workspace scope names its purpose, its operation and its base (one of ${LEASE_BASES.join(', ')})`);
    }
    if (target !== undefined && (purpose !== 'dashboard' || scopeBase !== 'provision' || !DASHBOARD_ID.test(dashboardKey(target)) || typeof dryFor !== 'function')) {
      throw notComposed('a declared create target is named by a dashboard scope over the provision base, as one row id, of a lease with dry creates');
    }
    const scope = { purpose, operation, base: scopeBase, target, closed: false, entries: [] };
    const register = (sel, workspace) => {
      if (!isKey(sel)) throw notComposed('a publication is selected by an object');
      if (retired || scope.closed) throw refused('its workspace scope has ended');
      if (registered.has(sel)) throw refused('a selection is registered once');
      if (scope.entries.length === 0) {
        if (workspace !== base[scope.base]) throw refused(`a scope's first workspace is its base's own ${scope.base} SDK`);
      } else if (scope.entries.length === 1) {
        if (workspace === null || typeof workspace !== 'object' || LEASE_BASES.some((b) => workspace === base[b])) throw refused('an isolated workspace is one made from the source, not a base');
      } else {
        throw refused('a workspace scope isolates once');
      }
      // Bound before the source is revoked, so a binding that throws leaves the source the scope's registered selection.
      const entry = { scope, workspace, active: true, dispatch: null, taken: false, dry: target === undefined ? null : dryFor({ kinds: ['dashboard'], sdk: workspace, id: dashboardKey(target) }) };
      if (scope.entries.length === 1) scope.entries[0].active = false;
      entry.producer = producerOf(entry);
      scope.entries.push(entry);
      registered.set(sel, entry);
    };
    const close = () => { scope.closed = true; for (const entry of scope.entries) entry.active = false; };
    return Object.freeze({ register: Object.freeze(register), close: Object.freeze(close) });
  });
  const retire = Object.freeze(() => { retired = true; });
  if (typeof bindReceipt === 'function') bindReceipt(Object.freeze((sel, child, descriptor, fn) =>
    dispatchOf(lookup(sel))?.port.receipt(child, descriptor, fn) ?? Promise.reject(storeMissing())));
  return Object.freeze({ publication, takeOwner, workspaces, ordinary, retire });
}

// The code app.theme refuses a read it cannot place with (engine/gates/session-admission.js THEME_SCOPE_FOREIGN; the explicit
// route's engine/gates/theme-read-session.js refuses a foreign SDK with it too).
const themeRefused = (why) => Object.assign(new Error(`app.theme: ${why}; nothing was read or written.`), { code: 'APP_THEME_READ_INCOMPLETE' });

/**
 * The theme runs of one build root (scripts/host/app-theme-reads.js `themeRunsOver`): one run per ORIGINAL base of the root, made at
 * that base's first open and kept for the root's life, so a later lease and a retry find what an earlier lease learned (a theme
 * left unknown, the setting type, the memberships proven), as the ambient route's run per SDK does. The inline verify is not handed
 * a run: it reads through a fresh state of its own over a run's reads port (build-root-leases.js themeRunFor). What one base
 * learned stays its own; the key proof is shared by both, because both are answered with the root's one Dataverse session.
 *
 * A base is named, never handed: `openNamed(ready)` answers the lease's frozen `(name) => run`, refused once that lease is not the
 * one being worked, and the name is mapped to its base here. A run's reads port (`guarded(sdk)`, `open(sdk, descriptor, work)`)
 * recognises only an SDK a lease of this root was handed FOR THAT BASE, and opens the theme scope under the lease that SDK was
 * handed by - never whichever lease is current, so a run kept from a finished lease refuses that lease's SDK unsent. `work` reads
 * through the SDK seen by its own scope, behind its lease's fence.
 *
 * @param {{run: object, client: object}} parts - the build's gate run (its `themeRead` facet) and the root's one Dataverse session
 * @returns {Readonly<{adopt: Function, openNamed: (ready: () => boolean) => (name: string) => object}>}
 */
function createLeaseThemes({ run, client } = {}) {
  if (!run || typeof run.themeRead !== 'function' || client === null || typeof client !== 'object') {
    throw notComposed('the theme runs need the build\'s run and the root\'s Dataverse session');
  }
  // Each SDK a lease was handed -> { base, view, ready, seen }: keyed by the very object the lease hands out, so a copy or a wrapper
  // of it is no lease's SDK.
  const handed = new WeakMap();
  function readsOf(base) {
    const entryOf = (candidate) => {
      const entry = handed.get(candidate);
      return entry !== undefined && entry.base === base ? entry : null;
    };
    return Object.freeze({
      guarded: (candidate) => entryOf(candidate) !== null,
      open(candidate, descriptor, work) {
        const entry = entryOf(candidate);
        if (entry === null) return Promise.reject(themeRefused(`this SDK is not one a lease of this build was handed for its '${base}' base`));
        if (!entry.ready()) return Promise.reject(finished());
        if (typeof work !== 'function') return Promise.reject(new TypeError('themeReads.open: work is a function'));
        // The scope's reader as engine/gates/theme-read-session.js hands it: its counters, its first incomplete and failed reads,
        // its definitions; `join` waits for every read of it still in flight, `seal` waits and closes it in the same turn.
        return entry.view.withScope(run.themeRead(descriptor), (child) => {
          const reader = child.themeRead;
          const scope = Object.freeze({
            get writes() { return reader.writes; },
            get reads() { return reader.reads; },
            get incomplete() { return reader.incomplete; },
            get failedRead() { return reader.failedRead; },
            definitions: reader.definitions,
            join: () => run.drain(child),
            seal: () => run.seal(child, () => Object.freeze({
              writes: reader.writes, reads: reader.reads, incomplete: reader.incomplete, failedRead: reader.failedRead,
            })),
          });
          return work(scope, entry.seen(child));
        });
      },
    });
  }
  const runs = themeRunsOver((base) => Object.freeze({ reads: readsOf(base), client }));
  return Object.freeze({
    // A lease's SDKs, each for the base it is: `sdks` maps a base name to the SDK the lease hands out, `seen(child, base)` answers
    // that base's SDK as a scope opened beneath the lease's `view` sees it.
    adopt({ view, ready, sdks, seen }) {
      for (const base of THEME_BASES) handed.set(sdks[base], Object.freeze({ base, view, ready, seen: (child) => seen(child, base) }));
    },
    openNamed: (ready) => Object.freeze((name) => {
      if (!ready()) throw finished();
      return runs.open(name);
    }),
  });
}

/**
 * The workflow family's input over one lease: `runEffect(record, work)` opens the build run's workflow effect for `record` beneath
 * the lease's own `view`, and hands `work` the child of exactly the two ways a workflow write reaches the service, each read from
 * the provision SDK that scope derives, so each request carries that effect:
 *   - `provision.pushPrepared(prep)`, the SDK's prepared push (a rule's or process flow's create or body);
 *   - `raw.patchIfMatch(url, body, etag)`, a state change as a PATCH carrying the row version (`If-Match`), sent through the client
 *     that SDK sends through, as scripts/host/workflow-drive.js sends it today.
 * A member that SDK lacks is left out of the child rather than made to fail when called, so the driver's check of the child
 * (`workflow-port-incomplete`) refuses the write before anything is sent. `bindLatchedWorkflow()` binds the build's workflow gate to
 * the store its owner latched (engine/gates/write-root.js `workflow.bind`): no store is ever handed in. Both refuse once the lease
 * is not ready, before anything runs.
 *
 * @param {{run: {workflowEffect: Function}, view: {withScope: Function}, ready: () => boolean, provisionOf: (child: object) => object,
 *   bindLatched: () => boolean}} parts
 * @returns {Readonly<{runEffect: (record: object, work: (child: object) => Promise<any>) => Promise<any>, bindLatchedWorkflow: () => boolean}>}
 */
function createLeaseWorkflow({ run, view, ready, provisionOf, bindLatched } = {}) {
  if (!run || typeof run.workflowEffect !== 'function' || !view || typeof view.withScope !== 'function' || typeof ready !== 'function'
    || typeof provisionOf !== 'function' || typeof bindLatched !== 'function') {
    throw notComposed('the workflow port needs the build\'s run, the lease\'s view and liveness, and the owner\'s latch');
  }
  function childOf(provision) {
    const push = provision !== null && typeof provision === 'object' ? provision.pushPrepared : undefined;
    const http = provision !== null && typeof provision === 'object' ? Object(requestClientOf(provision)).httpClient : undefined;
    const patch = http !== null && typeof http === 'object' ? http.patch : undefined;
    const pushes = typeof push === 'function' ? { pushPrepared: (prep) => push.call(provision, prep) } : {};
    const patches = typeof patch === 'function' ? { patchIfMatch: (url, body, etag) => patch.call(http, url, body, { headers: { 'If-Match': etag } }) } : {};
    return Object.freeze({ provision: Object.freeze(pushes), raw: Object.freeze(patches) });
  }
  return Object.freeze({
    runEffect(record, work) {
      if (!ready()) return Promise.reject(finished());
      if (typeof work !== 'function') return Promise.reject(new TypeError('workflow.effect: work is a function'));
      return view.withScope(run.workflowEffect(record), (child) => work(childOf(provisionOf(child))));
    },
    // Takes no store, as the family's bindStore does, so a maker that answers this as its bindStore refuses one too.
    bindLatchedWorkflow(...given) {
      if (given.length !== 0) throw new TypeError('bindLatchedWorkflow takes no store: it binds the store the build\'s owner latched');
      if (!ready()) throw finished();
      return bindLatched();
    },
  });
}
// The verbs of a view's client (engine/context/scope-lineage.js `METHODS`): every one an SDK may call on its HTTP client.
const CLIENT_METHODS = Object.freeze(['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw']);
const READER_CODES = Object.freeze({ GET_ONLY: 'reader-get-only' });

/**
 * The client a reader maker builds its SDK over: the lease's own Dataverse session (`fenced`, the lease scope's `dataverse` behind
 * the lease's fence, so every call is checked as it is made, by a saved method too). `writes` false answers every verb but GET with a
 * refusal that sends nothing and reads none of its arguments - a `$batch` is a POST, so no write rides inside one either.
 *
 * A fresh, unfrozen object on every call: the SDK puts its lifetime guard (a Proxy) around the client it is given, and a Proxy may
 * not answer its own function for a frozen property. Being fresh, a maker that changes its copy changes no other maker's.
 */
function readerClient(fenced, writes) {
  const client = {};
  for (const m of CLIENT_METHODS) {
    client[m] = m === 'get' || writes
      ? (...args) => fenced[m](...args)
      : () => Promise.reject(Object.assign(new Error(`a ${m.toUpperCase()} was not sent: this reader sends Dataverse GETs only`), { code: READER_CODES.GET_ONLY }));
  }
  return client;
}

// The backend handed on: its functions, bound to it, and `dispose` the one release the lease shares. Frozen, so the command cannot
// swap a member, and holding no reference to the backend object itself. A getter is not run.
function backendFace(backend, dispose) {
  const face = {};
  for (let o = backend; o !== null && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const key of Reflect.ownKeys(o)) {
      if (key === 'constructor' || key === 'dispose' || Object.hasOwn(face, key)) continue;
      const d = Object.getOwnPropertyDescriptor(o, key);
      if (d && typeof d.value === 'function') face[key] = d.value.bind(backend);
    }
  }
  face.dispose = dispose;
  return Object.freeze(face);
}

/**
 * The lease's page backend acquisition. `make()` asks the maker for one backend over the lease's page client; the backend is the
 * LEASE's from then on, not the acquisition's: it is adopted before it is handed out, so the lease releases it at its end when the
 * caller does not, and the caller's `dispose` and the lease's release share one disposal and its settlement (its real result,
 * `{ left }` included, or its failure). `closed()` answers the lease's refusal once its ingress has closed: an acquisition that
 * completes after that disposes the backend once and is refused, never handed a backend nobody may use.
 *
 * @param {{make: () => Promise<object>, closed: () => Error|null, adopt: (release: () => unknown) => void}} parts
 * @returns {() => Promise<Readonly<object>>}
 */
function createPageAcquirer({ make, closed, adopt }) {
  return async () => {
    const backend = await make();
    if (backend === null || typeof backend !== 'object' || typeof backend.dispose !== 'function') {
      throw notComposed('the page backend maker answered no backend with a dispose');
    }
    let settlement = null;
    const release = () => {
      if (settlement === null) settlement = Promise.resolve().then(() => backend.dispose());
      return settlement;
    };
    const why = closed();
    try {
      if (why) throw why;
      adopt(release);
    } catch (error) {
      // Freed here, once; the refusal is what the caller is told, not a failure of that disposal.
      try { await release(); } catch { /* the refusal stands */ }
      throw error;
    }
    return backendFace(backend, release);
  };
}

/**
 * The lease's isolated reader over the maker's opener (`open(options)` -> one fresh throwaway `{ sdk, dispose }` per call). Each one
 * made is adopted by the lease AS IT IS MADE (engine/gates/build-dispatch.js `createLeaseReader`), and only while the lease's ingress
 * is open: the lease's own adopt still accepts while the lease drains, so a session that completes then would otherwise be handed
 * out into a lease that is finishing. Refused then, it is released once and never returned.
 */
function createIsolatedReader({ open, closed, adopt }) {
  if (typeof open !== 'function') throw notComposed('the isolated reader maker answered no opener');
  const opened = async (options) => {
    const session = await open(options);
    if (session === null || typeof session !== 'object' || typeof session.dispose !== 'function') throw notComposed('the isolated reader\'s opener answered no session with a dispose');
    return session;
  };
  return createLeaseReader(opened, (release) => {
    const why = closed();
    if (why) throw why;
    adopt(release);
  });
}

module.exports = { createPlainFacet, createTerminalOpener, createLeasePublication, createLeaseThemes, createLeaseWorkflow, readerClient, createPageAcquirer, createIsolatedReader, READER_CODES };
