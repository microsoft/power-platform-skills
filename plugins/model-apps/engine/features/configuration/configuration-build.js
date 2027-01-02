'use strict';
// The build's runtime for the configuration kinds (host/configuration-artifacts.js): environment variables, connection
// references, Custom APIs, duplicate-detection rules and the solution's version. sdk-build.js constructs ONE runtime
// per build, only when the App Spec uses these fields, and calls it at three points:
//   apply('solution')        right after the solution step: the solution's version
//   apply('data-model')      after the tables, columns and relationships: every other kind, in dependency order
//   beforePages(pages)       before the first page that names a reference or a Custom API is written
// and stops the build with throwIfIncomplete(step) when requested work did not happen.
//
// Why a separate module: the helper is pure feature logic (plan, apply, read back, observe) and must stay usable
// outside the build (the standalone connection-reference writer, verify, download). What only the build has - its
// create port, its managed-artifact recorder, its BuildHalt and retry policy, the maker's --authorize tokens - is
// closed over here, once, so the build calls three methods and holds no configuration state of its own. This module
// never requires sdk-build.js (that would be a cycle: sdk-build requires this).

// The rules are made over a host (createConfigurationBuild). The members the module took when it loaded are taken when the
// instance is made:
//   artifacts    the configuration artifacts module, held whole: its members are read off it at each use, as they were
//   BuildHalt    the halt class the module took from entity-provision.js, held as itself and constructed
//   RETRY        the retry policy's table, held whole: NEVER is read off it at each use, as it was
// and the rest by a runtime when it is made, before anything is checked or kept (portsOnUse):
//   createWriter, createState, createPlan, bodyCreates, createRecovery
//                suppliers of the modules the module required lazily, each called where it required it, so a build without
//                configuration creates loads none of them
//   parseUrl(produce)   the URL produce() names, made as `new URL` makes it (the global read before its argument)
const { flagWithin } = require('../../contract/cli-failure.js');
const { takePorts, portsOnUse, HELD } = require('../../support/required-ports.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call

const HOST = Object.freeze({ artifacts: HELD, BuildHalt: HELD, RETRY: HELD });
const ON_USE = Object.freeze({ createWriter: null, createState: null, createPlan: null, bodyCreates: null, createRecovery: null, parseUrl: null });
const RUNTIME_PORTS = Object.freeze(Object.keys(ON_USE));

function createConfigurationBuild(host) {
const { artifacts: C, BuildHalt, RETRY } = takePorts('createConfigurationBuild', host, HOST);
const take = portsOnUse('createConfigurationBuild', host, ON_USE);

const lower = (v) => String(v).toLowerCase();

// The intent of every declared item is computed BEFORE any write: two entries with the same identity (or an entry
// the helper cannot select) stop the build in preflight, not halfway through the data-model phase.
function precomputeIntents(spec) {
  const lists = [
    ['environmentVariable', spec.environmentVariables, 'schemaName'],
    ['connectionReference', spec.connectionReferences, 'logicalName'],
    ['customApi', spec.customApis, 'uniqueName'],
    ['duplicateRule', spec.duplicateDetectionRules, 'key'],
  ];
  for (const [kind, list, field] of lists) {
    for (const entry of Array.isArray(list) ? list : []) {
      if (!entry || typeof entry[field] !== 'string') continue;
      try {
        C.configurationIntentOf(spec, kind, entry[field]);
      } catch (error) {
        throw new BuildHalt(`configuration ${kind} ${entry[field]} cannot be built: ${error.code}. Each item must be declared exactly once. The build stopped before writing anything.`, {
          phase: 'preflight', code: 'configuration-intent-invalid', recoverable: false, cause: error, retry: RETRY.NEVER,
        });
      }
    }
  }
}

// The declarations a set of pages names: a reference by connectorBindings[].logicalName, a Custom API by
// actionBindings[].name (`pages` is what page-binding-targets.js pagesStatingBindings answers).
function namedByPages(pages) {
  const references = new Set();
  const apis = new Set();
  for (const page of pages || []) {
    for (const b of (page && page.connectorBindings) || []) if (b && b.logicalName != null) references.add(lower(b.logicalName));
    for (const b of (page && page.actionBindings) || []) if (b && b.name != null) apis.add(lower(b.name));
  }
  return { references, apis };
}

// Every stop before the build's first write: the same plan stops again, so it is RETRY.NEVER.
const preflightHalt = (preflightCode, message) => new BuildHalt(message, { phase: 'preflight', code: preflightCode, recoverable: false, retry: RETRY.NEVER });

/**
 * The default build's create capability (#807), or an unavailable one with the reason (never a fallback to another route):
 *   { available: true, writer, spec, dataverse, workspaceDir, context, kindTable }  |  { available: false, reason }
 * Made from the bridge build-model-app.js makeSdk attaches to the build's SDK (host/configuration-create-writer.js): the raw
 * client, the durable app workspace the receipt lives in, the header-less reader and the receipt's context; on a build root's
 * lease from `leaseBridge` alone (leaseCreateBridge). The modules load only here, so a build without configuration loads none of them.
 */
function createUnitsFor({ spec, sdk, provision, opts = {}, appUniqueName }, leaseBridge) {
  const W = take('createWriter').createWriter();
  const S = take('createState').createState();
  const P = take('createPlan').createPlan();
  const bridge = leaseBridge || W.configurationCreateBridgeOf(sdk) || W.configurationCreateBridgeOf(provision);
  if (!bridge) return { available: false, reason: 'the build has no configuration create writer (its SDK carries no create bridge)' };
  const workspaceDir = bridge.workspaceDir || (typeof opts.workspaceDir === 'string' && opts.workspaceDir ? opts.workspaceDir : null);
  if (!workspaceDir) return { available: false, reason: 'the build has no durable app workspace for the create receipt' };
  const reader = bridge.reader || provision || sdk;
  const dataverse = reader && requestClientOf(reader);
  if (!dataverse || typeof dataverse.get !== 'function') return { available: false, reason: 'the build has no reader for the verification reads' };
  // The receipt's context: the environment origin, the solution, the app and the authoring language. The language is what
  // the build authors labels in (build-model-app.js runBuildCommand authoringLanguageCode), handed over with the bridge;
  // a caller that made its own bridge may name it as opts.preResolvedLanguageCode. A unit saved under another language is
  // refused (configuration-create-context-mismatch), never continued.
  const language = Number.isSafeInteger(bridge.authoringLanguageCode) ? bridge.authoringLanguageCode
    : Number.isSafeInteger(opts.preResolvedLanguageCode) ? opts.preResolvedLanguageCode : null;
  let context;
  try {
    const origin = take('parseUrl').parseUrl(() => bridge.environmentUrl || bridge.apiUrl('/')).origin;
    context = S.createStateContext({ environmentUrl: origin, solutionUniqueName: spec.solution && spec.solution.uniqueName, appUniqueName, authoringLanguageCode: language });
  } catch (error) {
    return { available: false, reason: error && error.reason ? error.reason : 'the configuration create context could not be made' };
  }
  const writer = W.createDefaultConfigurationWriter({ bridge, dataverse, workspaceDir, context, ...(bridge.sleep ? { sleep: bridge.sleep } : {}) });
  return Object.freeze({ available: true, writer, spec, dataverse, workspaceDir, context, kindTable: P.CONFIGURATION_CREATE_RECEIPT_KIND_TABLE });
}

// The default writer's bridge on a build root's lease, never a bridge an SDK carries (one attached to an SDK would send on that SDK's
// client, outside the lease). Each compiled row is posted through the configuration-write
// child the lease's write scope hands its function: the child view's raw client (`{ status, headers, body }` per request) sends with
// the lease's lineage and sends a mutation once. Not the lease's SDK inside the scope: that SDK is bound to the lease's own view, not
// the child, so its write is retried. The receipt's workspace and language come from opts (workspaceDir, preResolvedLanguageCode).
const leaseCreateBridge = (sdk, scope) => Object.freeze({
  httpClient: Object.freeze({ post: (url, body, options) => scope.write((child) => child.dataverse.post(url, body, options)) }),
  apiUrl: (path) => requestClientOf(sdk).apiUrl(path),
});

// The App Spec's configuration roots as the receipt guard matches them (host/configuration-create-recovery.js
// assertDeferredUnitsExcluded): kind tag, port key, every name the root answers to, and the root a declaration depends on
// (a data-source variable's parent definition). A declaration that reintroduces or depends on a deferred unit's root stops.
function createDeclarationsOf(spec) {
  const out = [];
  const each = (list, fn) => { for (const e of Array.isArray(list) ? list : []) if (e && typeof e === 'object') fn(e); };
  each(spec.environmentVariables, (e) => {
    if (typeof e.schemaName !== 'string') return;
    const parent = typeof e.parentSchemaName === 'string' && e.parentSchemaName ? [{ kind: 'env-definition', key: lower(e.parentSchemaName), name: e.parentSchemaName }] : [];
    out.push({ kind: 'env-definition', key: lower(e.schemaName), names: [e.schemaName], ...(parent.length ? { dependsOn: parent } : {}) });
  });
  each(spec.connectionReferences, (e) => { if (typeof e.logicalName === 'string') out.push({ kind: 'connection-reference', key: lower(e.logicalName), names: [e.logicalName] }); });
  each(spec.customApis, (e) => { if (typeof e.uniqueName === 'string') out.push({ kind: 'custom-api', key: lower(e.uniqueName), names: [e.uniqueName] }); });
  each(spec.duplicateDetectionRules, (e) => {
    if (typeof e.key !== 'string') return;
    out.push({ kind: 'duplicate-rule', key: e.key, names: [e.key, ...(typeof e.name === 'string' && e.name ? [e.name] : [])] });
  });
  return out;
}

// Why the sweep let an undeclared attempt go (pendingSweep `retired[].how`), as the build's notice says it.
const RETIRED_WHY = {
  unsent: 'it was never sent',
  'not-started': 'the service refused it and nothing was created',
  approved: 'as approved; rows it may have created stay in the environment, unmanaged',
};

/**
 * The binding store's own configuration debt (host/configuration-protected.js pendingSweep, answered by the build's hookup
 * `opts.protectedConfiguration.sweep`), read before the build's first service change: an attempt an earlier build left
 * unfinished for an item this App Spec no longer declares stops the build here, with nothing sent. It runs whatever the
 * App Spec declares - sdk-build.js calls it directly for an App Spec that uses no configuration kind, and the runtime's
 * preflight calls it first otherwise - so omitting a declaration never bypasses its debt. An attempt the store let go there
 * (proved never sent, or under the maker's `retire:` approval) does not stop the build; `opts.warn` names it. No hookup,
 * nothing to read.
 */
function sweepPendingConfiguration(spec, opts = {}) {
  const sweep = opts.protectedConfiguration && opts.protectedConfiguration.sweep;
  if (typeof sweep !== 'function') return { halts: [] };
  const { halts, retired = [] } = sweep({ spec });
  // An undeclared attempt the store let go (proved never sent, or under the maker's retire approval) is named once, so a
  // maker sees what the store stopped tracking.
  if (typeof opts.warn === 'function') {
    for (const r of retired) opts.warn(`configuration: the binding store no longer tracks the unfinished attempt for ${r.kind} ${r.key}, which this App Spec no longer declares (${RETIRED_WHY[r.how] || r.how})`);
  }
  if (!halts.length) return { halts };
  // Each further possibly-sent attempt keeps its own exact approval in the one stop, so one run can settle them all.
  const others = halts.slice(1).map((h) => `${h.kind} ${h.key}${Array.isArray(h.authorize) && h.authorize.length ? ` (or stop tracking it with ${flagWithin(C.authorizeFlags(h.authorize))})` : ''}`);
  throw preflightHalt(halts[0].code, `${halts[0].kind} ${halts[0].key}: ${halts[0].message}${others.length ? ` Also held: ${others.join(', ')}.` : ''}`);
}

/**
 * @param {object} parts
 * @param {object} parts.spec           the App Spec (normalized, validated)
 * @param {object} parts.sdk            the build's solution-scoped maker SDK (header-ful). Its workspace MUST be initialised: every item is
 *                                      written and read back as an artifact. The build command prepares a throwaway one for a spec
 *                                      that uses these kinds (build-model-app.js makeSdk); an SDK made elsewhere must call initWorkspace()
 * @param {object} [parts.provision]    the header-less client; reads only (unused for writes: the creates must join the solution)
 * @param {object} parts.opts           the build's opts: creates, managed, managedIdOf, configurationBindings, authorizedDestructive (Set), connections
 * @param {string} parts.appUniqueName  the app's unique name (sdk-build appUniqueName(spec)), for the management records
 */
function createConfigurationRuntime(parts = {}, view = undefined, scope) {
  take(...RUNTIME_PORTS);
  if (scope !== undefined && view === undefined) throw Object.assign(new TypeError('createConfigurationRuntime: a write scope comes with its lease\'s view (null on a plain lease), never alone, so the build\'s options are never its hookup'), { code: 'not-composed' });
  const { spec, sdk, provision, opts = {}, appUniqueName } = parts;
  if (!spec || !sdk) throw new TypeError('createConfigurationRuntime: spec and sdk are required');
  precomputeIntents(spec);
  // Protected configuration (`configurationIdentity: "stable-v1"`) is loaded only when the App Spec opts in, so a build
  // without the opt-in loads none of its modules and sends exactly what it sent before. Under the opt-in the build hands
  // over its hookup (`opts.protectedConfiguration`, host/configuration-protected.js createProtectedConfiguration over the
  // build's binding store, send-once gate and managed create context); without it nothing protected can be proved, so the
  // preflight stops the build before any write (create-identity-unverified) rather than fall back to name lookup.
  const protectedOptIn = spec.configurationIdentity === 'stable-v1', selected = VIEWS.has(view) ? view : null;
  // A view of literal null is the engine body on a plain lease: no protected source at all, never the build's options' hookup.
  const hookup = selected ? (protectedOptIn ? selected : null) : view !== null && protectedOptIn && opts.protectedConfiguration && typeof opts.protectedConfiguration.port === 'function' ? opts.protectedConfiguration : null;
  // `sdk` is the workspace the build reads protected rows into: the preflight refuses to read over a local copy with edits.
  const protectedArgs = () => ({ spec, dataverse: requestClientOf(sdk), solution: spec.solution && spec.solution.uniqueName, bindings: opts.configurationBindings, sdk });
  const protectedPort = hookup ? (selected ? selected.port : hookup.port(protectedArgs())) : null;
  // The hookup's read-only advice for a stopped duplicate rule whose first publication is not confirmed (#808), captured
  // once with the port: a reader installed on the hookup later is not consulted.
  const publicationHint = hookup && typeof hookup.publicationHint === 'function' ? hookup.publicationHint : null;
  // One stop's advice, or '' (today's text). The reader decides from the hookup's own state; a throw or a non-string
  // answer is no advice, never a failed build.
  const hintFor = (query) => {
    if (!publicationHint) return '';
    try {
      const text = publicationHint({ spec, ...query });
      return typeof text === 'string' && text ? text : '';
    } catch {
      return '';
    }
  };
  const ctx = C.configurationContext({
    sdk,
    // The build's create port only when it can stand in for the configuration kinds' own (it protects every one of
    // them and resolves: C.configurationAcceptsPort). The build's port protects the kinds of its own catalog or none
    // (the plain pass-through), and half using it would send these creates under random ids; otherwise the helper
    // uses its default, the plain pass-through (host/creates-passthrough.js): without the protected opt-in the
    // configuration kinds load no stable-id module. Ordinary creation never depends on a port being supplied. Under the
    // protected opt-in the port is the protected one, always: exact ids from the binding store, never a name. Over a lease (scope) the
    // options' port is never read: there it is the root's own ordinary allocator (theme, field security, page embeds), and the lease
    // decides the configuration kinds' creates - its selected port, or the default writer over the lease's write scope.
    creates: protectedPort || (scope === undefined && C.configurationAcceptsPort(opts.creates) ? opts.creates : undefined),
    managed: opts.managed,
    bindings: opts.configurationBindings,
    solutionUniqueName: spec.solution && spec.solution.uniqueName,
    authorizedDestructive: opts.authorizedDestructive,
    connections: opts.connections,
    // The id the managed-artifacts manifest records for an item (synchronous), so a bound item keeps its id.
    boundIdOf: opts.managedIdOf,
  });
  // Whether this runtime's create port was ever swapped (#808). Fixed when it happens, never inferred from what
  // ctx.creates holds once a step is done: a stand-in that puts the protected port back before calling it and then throws
  // a stop of its own would otherwise look like the port's own stop. `creates` reads and writes as a plain property does,
  // so every step calls whatever is there exactly as before; only the first write of another port is remembered, and the
  // accessor is not configurable, so it cannot be taken out and put back round the marker.
  let portSwapped = false;
  if (protectedPort) {
    let current = ctx.creates;
    Object.defineProperty(ctx, 'creates', {
      enumerable: true,
      configurable: false,
      get: () => current,
      set: (value) => {
        if (value !== protectedPort) portSwapped = true;
        current = value;
      },
    });
  }
  // The protected port's own methods as the hookup issued it: a step that starts with any other one is not explained.
  const protectedMethods = protectedPort ? { resolve: protectedPort.resolve, run: protectedPort.run } : null;
  // The default build's new rows (#807): closed singleton creates at stable ids through a durable receipt in the app
  // workspace (host/configuration-create-writer.js), never the SDK's deep insert and never the plain pass-through
  // (configuration-artifacts.js defaultCreates). It is its own property, so the protected port above (ctx.creates) is never
  // replaced or wrapped. A protected build and a caller that hands over a port of its own keep their route. A build whose SDK
  // carries no bridge (made by build-model-app.js makeSdk for an apply) still classifies its plan, and any new row then
  // stops the step with nothing sent (configuration-create-shape-refused): there is no fallback. A build root's lease (`scope`) posts
  // through its own write scope, whatever bridge its SDK carries (leaseCreateBridge).
  const createUnits = !protectedOptIn && !ctx.creates ? createUnitsFor({ spec, sdk, provision, opts, appUniqueName }, scope && leaseCreateBridge(sdk, scope)) : null;
  if (createUnits) Object.defineProperty(ctx, 'createUnits', { value: createUnits, enumerable: false });
  // A build root's lease hands its own write scope and edit terminal (the third argument; read only when given, never from
  // opts): an edit then pushes through the lease's terminal (configuration-artifacts.js editsOf). Never the create port.
  if (scope !== undefined) Object.defineProperties(ctx, { write: { value: scope.write }, edits: { value: scope.edits } });
  // An opted-in body on a selected view creates through the lease's creation entrance (scope.creates), bound privately to this context
  // (configuration-body-creates.js): `ctx.creates` stays the selected port, which still plans, resolves and proves every item.
  if (scope !== undefined && selected && protectedOptIn) take('bodyCreates').bodyCreates().bindBodyCreates(ctx, scope.creates);
  const portIntact = () => Boolean(protectedPort) && !portSwapped && ctx.creates === protectedPort
    && protectedPort.resolve === protectedMethods.resolve && protectedPort.run === protectedMethods.run;
  // What this run last observed of each item a page can name, `<kind>:<lower key>` -> blocker | null. Filled by
  // apply('data-model') from its own reads and by beforePages from fresh reads; an apply replaces what it covers.
  const observed = new Map();
  let applied = false;

  const remember = (kinds, keysOf, blocking) => {
    for (const [kind, keys] of kinds) for (const key of keys) observed.set(`${kind}:${key}`, null);
    for (const b of blocking) if (keysOf.has(b.kind)) observed.set(`${b.kind}:${lower(b.key)}`, b);
  };

  // Record what this run confirmed BEFORE any halt: a step that created two items and then met an unknown third
  // must still remember the two. A record that cannot be kept is reported, never swallowed.
  async function record(outcome) {
    if (!opts.managed || typeof opts.managed.recordApplied !== 'function') return;
    let records;
    try {
      records = C.configurationManagedRecords(outcome, spec);
    } catch {
      records = null;
    }
    if (!records) {
      for (const b of outcome.managedBindings) outcome.unknown.push({ kind: b.kind, key: b.key, id: b.id, code: 'CONFIGURATION_RECORD_UNCONFIRMED', unit: 'management' });
      return;
    }
    for (const rec of records) {
      try {
        await opts.managed.recordApplied({ ...rec, appUniqueName });
      } catch {
        // A child's record is as required as its root's: a child nobody recorded is one no later build can account for.
        outcome.unknown.push({ kind: rec.kind, key: rec.key, id: rec.id, code: 'CONFIGURATION_RECORD_UNCONFIRMED', unit: 'management' });
      }
    }
  }

  return {
    ctx,
    // The protected configuration's whole-plan, read-only preflight (host/configuration-protected.js), run by the build
    // before its first write - the solution, its version, a table, a variable. Without the opt-in it reads only the binding
    // store the build handed over, if any (nothing is sent). Under it, an item the binding store cannot locate exactly, or an edit the protected path cannot
    // make, stops the build here with nothing sent; every such stop is RETRY.NEVER, as the same plan stops again.
    async preflight() {
      const fail = preflightHalt;
      // The store's own debt first, whatever this App Spec still declares (sweepPendingConfiguration).
      sweepPendingConfiguration(spec, selected || view === null ? { warn: opts.warn, protectedConfiguration: selected } : opts);
      if (!protectedOptIn) {
        // The default build's create receipt (#807), a local read of the app workspace only: an open unit, an invalid or
        // foreign receipt, a declaration that brings back a deferred unit's root, or an unacknowledged quarantine stops the
        // build here, before its first service change. Never replayed: the operator resolves it with configuration-recovery.js.
        if (ctx.createUnits && ctx.createUnits.available) {
          const units = ctx.createUnits;
          try {
            take('createRecovery').createRecovery().preflightConfigurationCreates({
              workspaceDir: units.workspaceDir,
              context: units.context,
              kindTable: units.kindTable,
              declarations: createDeclarationsOf(spec),
              configurationWork: true,
              quarantineAcknowledgment: opts.configurationQuarantineAcknowledgment,
            });
          } catch (error) {
            if (!error || error.name !== 'ConfigurationCreateHalt') throw error;
            throw fail(error.code, `${error.message} No service changes were sent by this build.`);
          }
        }
        // Removing the opt-in is not a migration: a declared item the build's binding store still holds (committed, or an
        // attempt pending) would go back to name lookup, where a namesake could stand in for its bound row. A local store
        // read only, and only when the build handed its hookup over; an App Spec that never opted in has nothing there.
        // The hookup answers it itself (createProtectedConfiguration obligations), so a default build never requires the
        // protected modules from here.
        const obligations = selected ? selected.obligations : view !== null && opts.protectedConfiguration && opts.protectedConfiguration.obligations;
        if (typeof obligations !== 'function') return { halts: [] };
        const { halts } = obligations({ spec });
        if (!halts.length) return { halts };
        const others = halts.slice(1).map((h) => `${h.kind} ${h.key}`);
        throw fail(halts[0].code, `${halts[0].kind} ${halts[0].key}: ${halts[0].message}${others.length ? ` Also held: ${others.join(', ')}.` : ''}`);
      }
      if (!hookup) {
        throw fail('create-identity-unverified', 'configurationIdentity "stable-v1" needs the binding store for protected configuration, and it is not available to this build. No service changes were sent by this build.');
      }
      // The maker's overwrite approvals reach only the preflight: the one step that may replace a protected item's local copy.
      const result = await hookup.preflight({ ...protectedArgs(), authorizedOverwrite: opts.authorizedOverwrite });
      const { halts } = result;
      if (!halts.length) return { halts };
      // A stopped rule whose first publication is not confirmed says how to finish it (#808), asked of the preflight
      // result that judged it; every other stop reads as before.
      const hint = (h) => {
        const text = hintFor({ source: result, kind: h.kind, key: h.key, code: h.code, guardId: h.id });
        return text ? ` (${text})` : '';
      };
      // The edit refusal leads when there is one: it is the halt a maker acts on first, and its text is fixed.
      const first = halts.find((h) => h.code === 'configuration-edit-unsupported') || halts[0];
      const others = halts.filter((h) => h !== first).map((h) => `${h.kind} ${h.key} (${h.code})${hint(h)}`);
      // A row of an earlier, unfinished create that no answer proved this build's own is adopted only under the maker's
      // exact approval token, one per row (managed-create-context.js judgeRows), never wholesale.
      const approvals = [...new Set(halts.filter((h) => !h.adoption).flatMap((h) => h.approvals || []))];
      const approve = approvals.length ? ` Its rows are bound only under these exact approvals, given after checking those rows are yours: ${approvals.map((t) => JSON.stringify(t)).join(', ')}.` : '';
      // A namesake made before the opt-in (configuration-protected.js adoptionHalt) is adopted only under its own exact
      // approvals, and they are printed for EVERY such item of the stop with what they approve - its kind, key and id,
      // the id of each row (in the approvals themselves) and every field the build would then change - never a bare
      // token for an item whose own sentence is not the one shown.
      const adoptions = halts.filter((h) => h.adoption).map((h) => ` Adopt ${h.kind} ${h.key} at its id ${h.adoption.id} (the build would then change ${h.adoption.change}) only under these exact approvals, given after checking those rows are yours: ${h.adoption.approvals.map((t) => JSON.stringify(t)).join(', ')}.`).join('');
      throw fail(first.code, `${first.kind} ${first.key}: ${first.message}${hint(first)}${others.length ? ` Also stopped: ${others.join(', ')}.` : ''}${approve}${adoptions}`);
    },
    // Plan, apply and observe ONE phase's items. Returns {outcome, blocking, halt, plan}.
    async apply(phase) {
      if (phase !== 'solution' && phase !== 'data-model') throw new TypeError(`configuration runtime: unknown phase ${phase}`);
      // Captured before the step runs and carried to the formatting below (#808): a step that did not start on the
      // protected port's own methods gets today's text, whatever is in place once it ends.
      const intactAtStart = portIntact();
      const step = await C.runConfigurationStep(spec, ctx, phase);
      const before = step.outcome.unknown.length;
      await record(step.outcome);
      let halt = step.halt;
      if (step.outcome.unknown.length > before) {
        const items = [...(halt ? halt.items : []), ...step.outcome.unknown.slice(before).map(({ kind, key, code }) => ({ kind, key, code }))];
        // A stopped create unit keeps its own configuration-create-* code: it names the receipt the next build is held by.
        const created = C.configurationCreateHaltOf(step.outcome);
        halt = created
          ? { phase, code: created.code, retry: 'never', items, message: `${created.message} (${C.configurationHaltMessage(items)})` }
          : { phase, code: 'configuration-incomplete', retry: 'never', items, message: C.configurationHaltMessage(items) };
      }
      // A stopped rule whose first publication is not confirmed says how to finish it (#808). Asked only when the stop is
      // this runtime's protected port's own: exactly one unknown outcome for the item, carrying its id, from exactly one
      // planning source (its plan read, or its one create). The step's own halt is left as it was; a new one carries the
      // advice, and only when there is any.
      if (halt && publicationHint && intactAtStart && portIntact()) {
        const same = (p) => (f) => f && f.kind === p.kind && f.key === p.key;
        const extraHint = (p) => {
          const found = step.outcome.unknown.filter((f) => same(p)(f) && f.code === p.code);
          if (found.length !== 1 || typeof found[0].id !== 'string') return '';
          const plan = step.plan || {};
          const planned = (plan.unknown || []).filter((f) => same(p)(f) && f.code === p.code).length
            + (plan.operations || []).filter((op) => same(p)(op) && op.action === 'create').length;
          if (planned !== 1) return '';
          return hintFor({ source: protectedPort, kind: p.kind, key: p.key, code: p.code, guardId: found[0].id });
        };
        const message = C.configurationHaltMessage(halt.items, extraHint);
        if (message !== halt.message) halt = { ...halt, message };
      }
      if (phase === 'data-model') {
        applied = true;
        const keys = (list, field) => (Array.isArray(list) ? list.map((e) => lower(e[field])) : []);
        remember([['connectionReference', keys(spec.connectionReferences, 'logicalName')], ['customApi', keys(spec.customApis, 'uniqueName')]],
          new Set(['connectionReference', 'customApi']), step.blocking);
      }
      return { outcome: step.outcome, blocking: step.blocking, halt, plan: step.plan };
    },

    // Stop the build when a step left requested work undone. Every configuration halt is RETRY.NEVER: an unknown
    // outcome is inspected by its handle, never replayed by a whole-build retry, and a refusal will refuse again.
    throwIfIncomplete(step) {
      if (!step || !step.halt) return;
      const { phase, code: haltCode, message } = step.halt;
      throw new BuildHalt(message, { phase, code: haltCode, recoverable: false, retry: RETRY.NEVER });
    },

    // Gate the pages that name a reference or a Custom API on what was OBSERVED (never on the settings): items this
    // run's data-model step read back are taken from that read; any other item the pages name is read now (GET
    // only). Call it before the first page write, and again for a page found later (a changed-only target).
    async beforePages(pages) {
      const { references, apis } = namedByPages(pages);
      const declared = (list, field, wanted) => (Array.isArray(list) ? list.filter((e) => e && wanted.has(lower(e[field])) && !observed.has(`${field === 'logicalName' ? 'connectionReference' : 'customApi'}:${lower(e[field])}`)) : []);
      const freshReferences = declared(spec.connectionReferences, 'logicalName', references);
      const freshApis = declared(spec.customApis, 'uniqueName', apis);
      if (freshReferences.length || freshApis.length) {
        const blocking = await C.configurationBlocking({ connectionReferences: freshReferences, customApis: freshApis }, ctx);
        remember([['connectionReference', freshReferences.map((e) => lower(e.logicalName))], ['customApi', freshApis.map((e) => lower(e.uniqueName))]],
          new Set(['connectionReference', 'customApi']), blocking);
      }
      const blocking = [...observed.values()].filter(Boolean);
      const blockers = C.configurationPageBlockers(blocking, pages);
      if (!blockers.length) return { blockers, applied };
      const first = blockers[0];
      throw new BuildHalt(
        `page "${first.page}" cannot be written: ${blockers.map((b) => `${b.kind} ${b.key} (${b.cause})`).join(', ')}. ${applied ? 'The configuration step did not leave it usable.' : 'This run did not apply configuration; run the data-model phase (or fix the item) first.'}`,
        { phase: 'pages', code: 'configuration-prerequisite-not-applied', recoverable: false, retry: RETRY.NEVER },
      );
    },
  };
}

// The engine body's entry (a build root's lease only): the same runtime over the view the root selected for that lease -
// its one port, made once through the lease's own bindings, and the preflight, sweep, obligations and publication hint of
// the hookup that made it - so the body never makes a second port and never takes a hookup from opts. Exactly those five
// own data members (the port an object, the rest functions), each read once, or a typed refusal before anything is read.
// A carried answer must also be frozen (each descriptor already read: no second read, no getter run), as the root's selection is.
const VIEWS = new WeakSet(), VIEW_KEYS = ['port', 'preflight', 'sweep', 'obligations', 'publicationHint'];
function viewOf(view, frozen) {
  const got = view !== null && typeof view === 'object' && Object.getPrototypeOf(view) === Object.prototype ? VIEW_KEYS.map((k) => Object.getOwnPropertyDescriptor(view, k)) : null;
  const fit = (d, i) => d && 'value' in d && (VIEW_KEYS[i] === 'port' ? d.value !== null && typeof d.value === 'object' : typeof d.value === 'function') && !(frozen && (d.writable || d.configurable));
  if (!got || !got.every(fit) || Reflect.ownKeys(view).length !== VIEW_KEYS.length || (frozen && Object.isExtensible(view))) throw Object.assign(new TypeError(`the engine's configuration runtime needs exactly { ${VIEW_KEYS.join(', ')} }`), { code: 'configuration-view-incomplete' });
  const selected = Object.freeze(Object.fromEntries(VIEW_KEYS.map((k, i) => [k, got[i].value])));
  VIEWS.add(selected);
  return selected;
}
// The runtime's ports are taken before the view is checked and remembered (viewOf), so a host without one is refused with nothing kept.
const createEngineConfigurationRuntime = (parts, view, scope) => {
  take(...RUNTIME_PORTS);
  return createConfigurationRuntime(parts, viewOf(view, false), scope);
};

// The engine body's configuration (sdk-build.js, only when it runs over a lease's operations): the lease's carrier asked once per
// run of the phases, whether or not the App Spec uses a configuration kind, and the write scope and edit terminal of the lease's
// configuration port (never as the context's create port), and its creation entrance as a frozen `{ run }` over the lease's own (on its own
// receiver), for the protected body creates alone. Literal null is a plain lease (`=== null`, never a falsy answer); anything else is
// checked whole before any member is run, and a carrier's own refusal (lease-finished, protected-store-missing) propagates. Every
// member is taken as an own data member, so no getter is run to obtain one.
const dataOf = (o, k) => { const d = o !== null && typeof o === 'object' ? Object.getOwnPropertyDescriptor(o, k) : undefined; return d && 'value' in d ? d.value : undefined; };
function carriedConfiguration(bound, ops) {
  const port = dataOf(ops, 'configuration'), [write, edits, creates] = ['run', 'edits', 'creates'].map((k) => dataOf(port, k));
  const configurationView = dataOf(bound, 'configurationView'), createsRun = dataOf(creates, 'run');
  // A non-function `run` would leave the artifacts' write scope to fall back to the ambient one (writeScopeOf), so the port's
  // scope, edit terminal and creation entrance are checked here with the carrier rather than discovered mid-build.
  if (typeof configurationView !== 'function' || typeof write !== 'function' || typeof dataOf(edits, 'run') !== 'function' || typeof createsRun !== 'function') {
    throw Object.assign(new TypeError('the engine build was not handed its lease\'s configuration carrier and port'), { code: 'configuration-carrier-missing' });
  }
  const answer = Reflect.apply(configurationView, bound, []);
  return { view: answer === null ? null : viewOf(answer, true), scope: { write, edits, creates: Object.freeze({ run: (desc, work) => Reflect.apply(createsRun, creates, [desc, work]) }) } };
}

return Object.freeze({ createConfigurationRuntime, createEngineConfigurationRuntime, carriedConfiguration, sweepPendingConfiguration, namedByPages });
}

module.exports = { createConfigurationBuild };
