'use strict';
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);
// The rules of the configuration recovery command (#807): inspect a workspace's interrupted default configuration creates, prepare a
// resolution and resolve it (accept-current, defer, cancel-unsent), or move an unreadable receipt aside (quarantine-unreadable). Moved
// from scripts/configuration-recovery.js unchanged in order and wording; the command line's contract (what it reads, prints, writes and
// exits with) is described at the head of that script and pinned by scripts/tests/configuration-recovery-pins.test.js and
// configuration-recovery-captures.test.js. It reads the environment with GETs only and changes nothing but the local receipt, a
// quarantine pair and the build lease's lock.
//
// Pure: no Node built-in, no ambient read, no module-level mutable state. Its I/O is a host (`createConfigurationRecoveryRun(host)`),
// whose members each rule takes by name before its first effect (portsOnUse; missing -> PORT_MISSING, nothing read, written or sent):
//   artifacts, bindings, plan, state, recovery
//                     () => the configuration modules (configuration-artifacts, -create-bindings, -create-plan, -create-state,
//                     -create-recovery), each member read off the module at the call, as the script read them
//   kindTable, receiptKindTable
//                     () => the plan's two kind tables, as the host read them once
//   halt, readJsonArg, dataverseOrigin, migrateAppSpec, appUniqueName, withAppBuildLease, buildLockName,
//   readOnlyHttpClient, isRestrictedSolution, guardDeclarationsOf, legacyConfigurationArtifacts, checkLegacyConfigurationPair,
//   isLegacyCopyRefusal, hasUnsyncedEdits, disposeSdk
//                     the functions of those names, called with the arguments the script called them with
//   draftKinds        () => the SDK artifact type of each receipt root kind whose workspace copy a build fetches over, as the host read
//                     it from the kind table once
//   resolvePath, joinPath, dirname, basename
//                     path work of the host's platform, each handed ONE producer of its arguments, `() => [...args]`: the host takes its
//                     platform's function first and only then calls the producer, so a function the producer's own calls replace is not
//                     the one used (the order of `path.join(path.resolve(dir), name)`)
//   exists(path), readText(file) (utf8; throws as a file read does, its `code` kept), readdirRecursive(dir) (every entry name below
//   `dir`; throws as a listing does, ENOENT kept)
//   workspaceStorage(dir), readOnlySdk(storage, origin)
//                     the workspace storage the build uses, and an SDK over it that can only compare a copy with its snapshot
//   httpClient(origin) the default Dataverse client of the engine operation, which hands it in as a default (the command line hands its own)
const { portsOnUse } = require('../../support/required-ports.js');
const { USAGE, UsageError, argumentsOf } = require('./configuration-recovery-arguments.js');
const { CONFIGURATION_RECOVER_PORTS } = require('../../contract/configuration-recover-ports.js');
const { missingAppParts } = require('../../contract/app-unique-name.js');

// The SDK's Dataverse API root (see scripts/host/app-component-scope.js: the SDK's client posts under /api/data/v9.0).
const API_ROOT = '/api/data/v9.0';

const lower = (s) => String(s).toLowerCase();

// Every host member the rules use is a function, taken where it is used (engine/contract/configuration-recover-ports.js says what each
// is). The default client is not among them: whoever runs the rules hands it in (runRecoveryLine's `defaults`).
const ON_USE = Object.freeze(Object.fromEntries(CONFIGURATION_RECOVER_PORTS.environment.filter((member) => member !== 'httpClient').map((member) => [member, null])));
// What each entry uses.
const READ_PORTS = ['bindings', 'artifacts', 'plan', 'state', 'kindTable', 'isRestrictedSolution'];
const INTENT = ['artifacts', 'plan', 'kindTable'];
const RUN = Object.keys(ON_USE);

function refusal(command, error) {
  const out = { ok: false, command, code: error.code, retry: 'never', error: error.message };
  for (const field of ['unitId', 'rootId', 'rootKind', 'reason', 'nextStep', 'transition']) {
    if (error[field] !== undefined && error[field] !== null) out[field] = error[field];
  }
  return out;
}

const halted = (e) => !!e && (e.name === 'ConfigurationCreateHalt' || (typeof e.code === 'string' && e.code.length > 0));

function haltSummary(e) {
  if (!e) return null;
  const out = { code: e.code, message: e.message };
  if (e.reason) out.reason = e.reason;
  return out;
}

const MANUAL_COMPLETION_NOTE = 'Not executed. To complete a missing row by hand, send one POST to its entity set with its recorded id in the '
  + 'id column, its recorded parent and these public fields, plus the private inputs named in privateFields supplied out of band. Never '
  + 'PATCH, upsert, use a new id, or delete and recreate. The earlier request may still run, and a duplicate-id refusal does not prove '
  + 'its side effects ran exactly once. Then run inspect again.';

function localUnitOf(unit) {
  return {
    unitId: unit.unitId,
    state: unit.state,
    root: { ...unit.root },
    rows: unit.rows.map((r) => ({ kind: r.kind, key: r.key, id: r.id, parentId: r.parentId, role: r.role, dispatch: r.dispatch })),
    publication: unit.publication ? unit.publication.dispatch : null,
  };
}

function nextStepsOf(payload, { open, deferred, local }) {
  const steps = [];
  if (payload.receipt === 'invalid') {
    steps.push('The receipt cannot be read or verified. Keep the file. Restore a trustworthy copy if you have one; otherwise run resolve --resolution quarantine-unreadable --acknowledge-unknown-dispatch to move its bytes aside under a tombstone.');
  }
  if (payload.unknownEntries > 0 || payload.orphanArchives.length > 0 || payload.quarantines.some((q) => q.status === 'invalid' || q.state === 'archiving' || !q.archive)) {
    steps.push('The workspace holds unfinished or unrecognised recovery files. If a quarantine is still archiving, run resolve --resolution quarantine-unreadable --acknowledge-unknown-dispatch --quarantine-id <id> to finish it; keep every file.');
  }
  if (open > 0 && local) steps.push('Run inspect again with --env <envUrl> to read the recorded rows from the environment.');
  if (open > 0 && !local) steps.push('For each open unit: when its outcome is match, run prepare --resolution accept-current; otherwise complete or preserve the rows as its nextStep says, or prepare --resolution defer after removing its root from the App Spec.');
  if (deferred > 0) steps.push('Deferred units stay recorded: a build stops if the App Spec brings their root back.');
  const quarantineIds = payload.quarantines.filter((q) => q.status === 'valid' && q.state === 'deferred').map((q) => q.quarantineId);
  if (quarantineIds.length) {
    steps.push(`A configuration build stops while quarantines exist. To continue, pass --acknowledge-quarantined-configuration ${quarantineIds.join(',')} to that one build, accepting it may send rows again at the ids an earlier build may already have used.`);
  }
  if (!steps.length) steps.push('Nothing to recover: no configuration create is recorded in this workspace.');
  return steps;
}

/**
 * The recovery command over a host (see the head of this file).
 * @returns {{ runRecovery, readPortsOver, currentIntentOf }}
 */
function createConfigurationRecoveryRun(host) {
  const take = portsOnUse('createConfigurationRecoveryRun', host, ON_USE);

  // -- The read ports -----------------------------------------------------------------------------------------------------------------
  // The four reads configuration-create-recovery accepts (createReadOnlyRecoveryContext refuses anything more), over a GET-only
  // Dataverse reader: `get(path)` below the API root and `getAbsolute(url)` for a continuation, each answering { status, body }.
  // The rows are read with the same readers and columns the build's own verification reads use (configuration-create-bindings
  // readDefaultConfigurationRow / readAllPages, configuration-create-plan captureConfigurationBaseline), so recovery and the build
  // judge one row the same way. A value row's or a connection reference's private column is read by the exact-id read as the build's
  // verification reads it, kept in memory only and dropped by the public projection; the child list leaves it out of the query.
  function readPortsOver(dataverse, options) {
    const ports = take(...READ_PORTS);
    return readPortsWith(ports, dataverse, options);
  }

  // The options are read once the ports are taken, as the parameter the script destructured (so a missing one throws its TypeError).
  function readPortsWith(ports, dataverse, { solutionUniqueName }) {
    const KT = ports.kindTable();
    const { bindings, artifacts, plan, state } = ports;
    let componentTypes = null;
    const typesOnce = async () => {
      if (!componentTypes || !componentTypes.complete) componentTypes = await bindings().readComponentTypes(dataverse);
      return componentTypes;
    };
    return {
      async readRow(kind, id) {
        const got = await bindings().readDefaultConfigurationRow(dataverse, KT[kind].bindingKind, id);
        if (got && got.state === 'present') return { ok: true, row: got };
        if (got && got.state === 'absent') return { ok: false, missing: true };
        return { ok: false };
      },
      async readChildren(rootKind, rootId) {
        const B = bindings();
        const children = [];
        for (const childTag of KT[rootKind].childKinds) {
          const bindingKind = KT[childTag].bindingKind;
          const k = B.KINDS[bindingKind];
          const columns = B.DEFAULT_READ_COLUMNS[bindingKind].filter((col) => col !== k.privateColumn);
          // GET /customapirequestparameters?$select=customapirequestparameterid,uniquename,...&$filter=_customapiid_value eq <api id>
          const page = await B.readAllPages(dataverse, `/${k.set}?$select=${[k.pk, ...columns].join(',')}&$filter=${k.parentColumn} eq ${odataGuid(rootId)}`);
          if (!page || page.complete !== true || !Array.isArray(page.rows)) return { ok: false };
          for (const row of page.rows) children.push({ kind: childTag, row });
        }
        return { ok: true, children };
      },
      // Solution membership of one recorded row. A value row is never a solution member (it is per-environment data), and a restricted
      // solution (Default, Active) plans no membership, so neither is required. Anything that cannot be read is unreadable, never absent.
      async readMembership(kind, id) {
        const A = artifacts();
        const bindingKind = KT[kind].bindingKind;
        const table = Object.prototype.hasOwnProperty.call(A.MEMBERSHIP_TABLES, bindingKind) ? A.MEMBERSHIP_TABLES[bindingKind] : A.CHILD_MEMBERSHIP_TABLES[bindingKind];
        if (table === undefined || ports.isRestrictedSolution(solutionUniqueName)) return { ok: true, required: false };
        let componentType = table;
        if (typeof table !== 'number') {
          const types = await typesOnce();
          if (!types.complete || !Number.isInteger(types.types[table])) return { ok: false };
          componentType = types.types[table];
        }
        const [member] = await bindings().readMembers(dataverse, { solution: solutionUniqueName, plan: { members: [{ kind: bindingKind, id, componentType }] } });
        if (!member || member.state === 'unknown') return { ok: false };
        return { ok: true, member: member.state === 'present' };
      },
      projectObserved(kind, row) {
        const k = KT[kind];
        const p = plan().publicProjectionFromObserved(kind, row);
        if (!p.ok) return null;
        const B = bindings();
        const rowId = row && row.state === 'present' ? row.id : row && row[B.KINDS[k.bindingKind].pk];
        const out = { id: state().isCanonicalGuid(lower(rowId || '')) ? lower(rowId) : null, parentId: k.root ? null : p.public.parentId, public: p.public };
        // ruleStateOf answers 'unpublished' | 'published', or null while the service is still publishing it.
        if (kind === 'duplicate-rule') out.lifecycle = p.ruleState || 'publishing';
        return out;
      },
    };
  }

  // -- The current intent -------------------------------------------------------------------------------------------------------------
  // What the App Spec asks of a recorded unit's root today, as the hash accept-current compares with the recorded one
  // (configuration-create-plan publicIntentSha256: the root's kind and key, each new row's kind, key and public fields, whether a
  // new rule must be published; no ids). It is compiled the way the build compiled the unit: a unit that preserved an existing root
  // is compiled over that root (its recorded projection standing for the baseline) with the slots it created. A data-source variable's
  // parent definition id is the recorded one only when `parentId` says it was read from the environment and found to be the parent the
  // declaration names today (verifiedParentOf); without that it is never assumed, since a declaration that now names another parent asks
  // for another intent. Answers null when the declaration is gone, no longer compiles, or names a parent not so verified: recovery then
  // refuses `configuration-create-intent-changed`.
  function currentIntentOf(spec, unit, options) {
    const ports = take(...INTENT);
    return intentWith(ports, spec, unit, options);
  }

  function intentWith(ports, spec, unit, { bindings, solution, parentId }) {
    try {
      const KT = ports.kindTable();
      const rootRow = unit.rows.find((r) => r.id === unit.root.id);
      const bindingKind = KT[unit.root.kind].bindingKind;
      const recordedParent = unit.root.kind === 'env-definition' && rootRow.public.parentDefinitionId ? rootRow.public.parentDefinitionId : null;
      let parentKey = null;
      if (recordedParent) {
        if (typeof parentId !== 'string' || lower(parentId) !== lower(recordedParent)) return null;
        const A = ports.artifacts();
        const entry = A.configurationIntentOf(spec, bindingKind, unit.root.key);
        if (typeof entry.parentSchemaName === 'string' && entry.parentSchemaName) parentKey = A.portKeyOf('environmentVariable', entry.parentSchemaName);
      }
      const boundIdOf = (k, key) => (parentKey && k === 'environmentVariable' && key === parentKey ? recordedParent : undefined);
      const options = { kind: unit.root.kind, key: unit.root.key, bindings, solution, boundIdOf };
      if (rootRow.role === 'preserved') {
        options.baseline = {
          ok: true,
          root: { kind: unit.root.kind, id: unit.root.id, public: rootRow.public, ...(unit.root.kind === 'duplicate-rule' ? { ruleState: 'unpublished' } : {}) },
          children: unit.rows.filter((r) => r.role === 'preserved' && r.id !== unit.root.id).map((r) => ({ kind: r.kind, id: r.id, parentId: r.parentId, public: r.public })),
        };
        options.additions = unit.rows.filter((r) => r.role === 'create').map((r) => r.key);
      }
      const compiled = ports.plan().compileConfigurationCreateUnit(spec, options);
      return compiled.ok ? compiled.unit.publicIntentSha256 : null;
    } catch {
      return null;
    }
  }

  /**
   * One recovery command over parsed flags ({ positional, flags } as host/dataverse-auth.js parseArgs answers them), answering
   * { ok, payload } without printing. See runRecoveryLine for `deps`, `defaults` and `track`.
   */
  async function runRecovery(positional, flags, deps = {}, defaults = {}, track = {}) {
    return runRecoveryLine(() => ({ positional, flags }), deps, defaults, track);
  }

  /**
   * One recovery command, answering { ok, payload } without printing. `read()` answers the command line as { positional, flags }; it
   * is called once the seams are taken, inside the command's own guard, so what it throws is answered as the command answers its own
   * refusals (a usage error with the usage line, a coded error as a refusal with its code; anything else is thrown on).
   *   deps.httpClient(origin) -> { get(url) }   the raw client; wrapped read-only before any use
   *   deps.warn(text), deps.invalidate(dir), deps.leaseDeps, deps.owner   seams
   *   defaults.httpClient, defaults.warn        what stands for a seam the caller hands none of
   *   track.leased  set true the moment the build lease is asked for: from then on its library may have written (it makes a missing
   *                 workspace, and takes over a lock whose owner is gone), so a receipt, a quarantine pair or the lock may have changed
   */
  async function runRecoveryLine(read, deps = {}, defaults = {}, track = {}) {
    const ports = take(...RUN);
    return run(ports, deps, defaults, track, () => {
      const { positional, flags } = read();
      return argumentsOf(positional, flags, ports.dataverseOrigin, (given) => locate(ports, given));
    });
  }

  // The App Spec and the workspace the flags name: `--spec @<app-folder>/app-spec.json` or `--app-dir`, and the build's workspace
  // (`<app-folder>/.maker-workspace` unless --workspace names another).
  function locate({ resolvePath, joinPath, dirname }, flags) {
    const specPath = flags.spec
      ? resolvePath(() => [flags.spec.startsWith('@') ? flags.spec.slice(1) : flags.spec])
      : joinPath(() => [resolvePath(() => [flags['app-dir']]), 'app-spec.json']);
    const workspaceDir = resolvePath(() => [flags.workspace || joinPath(() => [dirname(() => [specPath]), '.maker-workspace'])]);
    return { specPath, workspaceDir };
  }

  async function run(ports, deps, defaults, track, parse) {
    const {
      artifacts, bindings, state, recovery, receiptKindTable, kindTable, halt, readJsonArg, migrateAppSpec, appUniqueName, withAppBuildLease,
      buildLockName, readOnlyHttpClient, guardDeclarationsOf, legacyConfigurationArtifacts, checkLegacyConfigurationPair, isLegacyCopyRefusal,
      hasUnsyncedEdits, disposeSdk, resolvePath, joinPath, basename, exists, readText, readdirRecursive, workspaceStorage, readOnlySdk, draftKinds,
    } = ports;
    const RECEIPT_KT = receiptKindTable();
    const d = {
      httpClient: deps.httpClient || defaults.httpClient,
      warn: deps.warn || defaults.warn,
      invalidate: deps.invalidate,
      leaseDeps: deps.leaseDeps,
      owner: deps.owner,
    };

    // A GET-only Dataverse reader over the plugin's az-token client. The client is made on the first read, so a resolution that reads
    // nothing (defer, cancel-unsent, quarantine) never asks for a token. Every write method is refused by readOnlyHttpClient before it
    // is sent, and a continuation link must stay under the same API root.
    function dataverseReaderFor(origin, makeClient) {
      const root = `${origin}${API_ROOT}`;
      let wrapped = null;
      const client = () => {
        if (!wrapped) wrapped = readOnlyHttpClient(makeClient(origin));
        return wrapped.client;
      };
      return {
        get: (p) => client().get(`${root}${p}`),
        getAbsolute: (url) => {
          if (typeof url !== 'string' || !url.startsWith(`${root}/`)) return Promise.reject(new Error('a continuation outside the API root was refused'));
          return client().get(url);
        },
        stats: () => (wrapped ? { gets: wrapped.stats.gets, refusedWrites: wrapped.stats.refusedWrites } : { gets: 0, refusedWrites: 0 }),
      };
    }

    // The recorded parent definition of a data-source variable's unit, when the App Spec still names it: the recorded id is read (GET,
    // the build's own exact-id read) and its schema name compared, without regard to case, with the `parentSchemaName` declared today.
    // Answers { parentId } for a unit that records no parent ({ parentId: null }) or whose parent was so verified, and { parentId: null }
    // when the declaration names no parent or another one, or the recorded parent is gone: currentIntentOf then answers null
    // (intent-changed). A parent that cannot be read is no verdict either way and is refused as unreadable. Read only for
    // accept-current, and only once the receipt's context is the one named now, so a receipt of another environment sends no read to
    // this one.
    async function verifiedParentOf(spec, unit, readPorts) {
      const rootRow = unit.rows.find((r) => r.id === unit.root.id);
      const recorded = unit.root.kind === 'env-definition' && rootRow && rootRow.public.parentDefinitionId ? lower(rootRow.public.parentDefinitionId) : null;
      if (!recorded) return { parentId: null };
      let named = null;
      try {
        const entry = artifacts().configurationIntentOf(spec, kindTable()[unit.root.kind].bindingKind, unit.root.key);
        named = entry && typeof entry.parentSchemaName === 'string' && entry.parentSchemaName ? entry.parentSchemaName : null;
      } catch {
        named = null;
      }
      if (!named) return { parentId: null };
      const got = await readPorts.readRow('env-definition', recorded);
      if (!got.ok && got.missing) return { parentId: null };
      const observed = got.ok ? readPorts.projectObserved('env-definition', got.row) : null;
      if (!observed || typeof observed.public.schemaName !== 'string') {
        throw halt('configuration-create-graph-unreadable', { unitId: unit.unitId, rootId: unit.root.id, rootKind: unit.root.kind, reason: 'the recorded parent environment variable definition could not be read' });
      }
      return { parentId: lower(observed.public.schemaName) === lower(named) ? recorded : null };
    }

    function readSpec(specPath) {
      let raw;
      try {
        raw = readJsonArg('@' + specPath);
      } catch (err) {
        throw new UsageError(`cannot read the App Spec ${specPath} (${err && err.code ? err.code : 'not valid JSON'})`);
      }
      return migrateAppSpec(raw);
    }

    // --deployment-settings: the same file and reader the build uses (build-model-app.js). It can hold secrets, so no message quotes it:
    // a JSON error names the file only and readDeploymentBindings' errors name entries, never values. A UTF-8 BOM is dropped first.
    function readBindings(file, spec) {
      if (typeof file !== 'string') return { environmentVariables: new Map(), connectionReferences: new Map() };
      const at = resolvePath(() => [file]);
      let text;
      try {
        text = readText(at);
      } catch (err) {
        throw new UsageError(`--deployment-settings: cannot read ${at} (${(err && err.code) || 'error'})`);
      }
      let settings;
      try {
        settings = JSON.parse(text.replace(/^\uFEFF/, ''));
      } catch {
        throw new UsageError(`--deployment-settings: ${at} is not valid JSON`);
      }
      const bound = artifacts().readDeploymentBindings(settings, spec);
      if (bound.errors.length) throw new UsageError(`--deployment-settings: ${bound.errors.join('; ')}`);
      return bound;
    }

    // The app a receipt or a lease is kept for. A spec that cannot name it is the operator's to complete, so what it lacks is said as one.
    function namedApp(spec) {
      const missing = spec && spec.app && spec.app.uniqueName ? [] : missingAppParts(spec);
      if (missing.length) throw new UsageError(`the App Spec does not say which app this is: ${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} missing`);
      return appUniqueName(spec);
    }

    // The context a resolution is checked against: this environment, the App Spec's solution and app, and the language named now or,
    // when none is, the receipt's own (the build resolves the same language from the environment).
    function contextOf({ origin, spec, languageCode, saved }) {
      const language = languageCode !== undefined ? languageCode : saved ? saved.authoringLanguageCode : null;
      return state().createStateContext({
        environmentUrl: origin,
        solutionUniqueName: spec && spec.solution && spec.solution.uniqueName,
        appUniqueName: namedApp(spec),
        authoringLanguageCode: language === undefined ? null : language,
      });
    }

    // Before a receipt changes, every environment-variable or connection-reference copy an earlier plugin version left in the workspace
    // must be proved clean (workspace-configuration-memory): a copy that may hold an unsent edit is a local draft the operator must see
    // first. A Custom API's or duplicate rule's copy is the build's own workspace artifact: the build stops on one that holds an unsent
    // edit before its overwriting fetch reads the row back (configuration-artifacts refuseLocalDraft, create-completion-required), so
    // recovery must not settle the unit over it either. Both prepare and resolve run this (configuration-create-recovery
    // checkResolution), so a draft made after prepare is still refused.
    function localDraftCheck(workspaceDir, { origin, unit }) {
      return async () => {
        const storage = workspaceStorage(workspaceDir);
        for (const { folder, id } of legacyConfigurationArtifacts(storage)) await checkLegacyConfigurationPair(storage, folder, id);
        // The SDK artifact type of a Custom API's or duplicate rule's root, whose workspace copy a build fetches over (configuration-artifacts
        // refuseLocalDraft). The two sensitive kinds are never kept in a workspace by this version; their copies are the legacy pairs above.
        const type = unit && unit.root ? draftKinds()[unit.root.kind] : undefined;
        // The compare's read-only instance is ended once it answers: until disposed it keeps its storage claim (engine/transport/sdk-lifetime.js).
        const sdk = type && holdsCopyFileOf(workspaceDir, unit.root.id) ? readOnlySdk(storage, origin) : null;
        let unsynced = false;
        try { if (sdk) unsynced = await hasUnsyncedEdits(sdk, type, unit.root.id, { rethrow: isLegacyCopyRefusal }); } finally { disposeSdk(sdk); }
        if (unsynced) {
          const error = new Error(`create-completion-required: the workspace copy of the ${unit.root.kind} ${unit.root.id} holds an edit the environment has not seen, `
            + 'or cannot be compared with its last-synced snapshot. Recovery never fetches over or discards it, and changed nothing.');
          error.code = 'create-completion-required';
          error.unitId = unit.unitId;
          error.rootId = unit.root.id;
          error.rootKind = unit.root.kind;
          error.nextStep = 'Keep the copy if it holds work you want: move that change into the App Spec. Discard the copy only once nothing in it is '
            + 'needed (delete its two files in the workspace, the copy and its .metadata snapshot), then run inspect again.';
          throw error;
        }
      };
    }

    // Does the workspace hold any file of the root's copy (`<type folder>/<id>.json` or `.metadata/<type folder>/<id>.meta.json`), e.g.
    //   .maker-workspace/custom-apis/3a1702cb-....json  and  .maker-workspace/.metadata/custom-apis/3a1702cb-....meta.json
    // With none there is no draft to keep, and the SDK is not asked: over a workspace a build never initialised (no manifest.json, as
    // for a receipt written before the first fetch) its diff throws WORKSPACE_NOT_INITIALIZED, which the compare would read as a draft.
    // With any file there the SDK's diff decides, and a diff that cannot be made counts as a draft (fails closed). Ids are GUIDs; the
    // SDK writes them lower-case, so the match ignores case.
    function holdsCopyFileOf(workspaceDir, id) {
      let names;
      try {
        names = readdirRecursive(workspaceDir);
      } catch (error) {
        if (error && error.code === 'ENOENT') return false;
        throw error;
      }
      const wanted = new Set([`${id}.json`, `${id}.meta.json`].map((n) => n.toLowerCase()));
      return names.some((n) => wanted.has(basename(() => [String(n)]).toLowerCase()));
    }

    function inspectedUnitOf(inspection) {
      const KT = kindTable();
      return {
        unitId: inspection.unitId,
        state: inspection.state,
        root: { ...inspection.root },
        dispatch: inspection.dispatch,
        publication: inspection.publication,
        outcome: inspection.observation.outcome,
        observation: inspection.observation,
        halt: haltSummary(inspection.halt),
        nextStep: inspection.nextStep,
        manualCompletion: inspection.manualCompletion.map((m) => ({
          method: 'POST', entitySet: KT[m.kind].entitySet, idColumn: KT[m.kind].idColumn, ...m,
        })),
      };
    }

    async function inspect(args, spec) {
      const S = state();
      const discovery = S.discoverConfigurationCreateState(args.workspaceDir, { kindTable: RECEIPT_KT });
      const saved = discovery.sidecar.status === 'valid' ? discovery.sidecar.state : null;
      const units = saved ? saved.units : [];
      const payload = {
        ok: true,
        command: 'inspect',
        workspaceDir: args.workspaceDir,
        receipt: discovery.sidecar.status,
        ...(discovery.sidecar.status === 'invalid' ? { receiptReason: discovery.sidecar.reason } : {}),
        ...(saved ? { revision: saved.revision } : {}),
        quarantines: discovery.quarantines.map((q) => ({ ...q })),
        orphanArchives: discovery.orphanArchives.slice(),
        unknownEntries: discovery.unknownEntries,
        units: [],
        serviceReads: 0,
      };
      if (saved && args.origin && units.length) {
        // The context is compared BEFORE any read: a receipt of another environment must never send reads to the one named now.
        const context = contextOf({ origin: args.origin, spec, languageCode: args.languageCode, saved });
        if (!state().sameCreateStateContext(saved, context)) throw halt('configuration-create-context-mismatch', { reason: 'the receipt was saved for another environment, solution, app or language' });
        const reader = dataverseReaderFor(args.origin, d.httpClient);
        const R = recovery();
        const ctx = R.createReadOnlyRecoveryContext(readPortsOver(reader, { solutionUniqueName: saved.solutionUniqueName }));
        for (const unit of units) payload.units.push(inspectedUnitOf(await recovery().inspectCreateUnit(ctx, unit, { kindTable: RECEIPT_KT })));
        payload.serviceReads = reader.stats().gets;
        payload.manualCompletionNote = MANUAL_COMPLETION_NOTE;
      } else {
        payload.units = units.map(localUnitOf);
      }
      const open = units.filter((u) => u.state === 'open').length;
      payload.clear = !discovery.blocking && open === 0 && discovery.quarantines.length === 0 && units.length === 0;
      payload.nextSteps = nextStepsOf(payload, { open, deferred: units.length - open, local: !(saved && args.origin && units.length) });
      return payload;
    }

    async function resolveUnit(args, spec) {
      if (!exists(args.workspaceDir)) throw halt('configuration-create-approval-stale', { reason: 'the workspace holds no saved unit' });
      return withLease(args, spec, async () => {
        const saved = state().readConfigurationCreateState(args.workspaceDir, { kindTable: RECEIPT_KT });
        const context = contextOf({ origin: args.origin, spec, languageCode: args.languageCode, saved });
        const unit = saved && saved.units.find((u) => u.unitId === lower(args.flags.unit));
        const bound = args.resolution === 'accept-current' ? readBindings(args.flags['deployment-settings'], spec) : undefined;
        const reader = dataverseReaderFor(args.origin, d.httpClient);
        const readPorts = readPortsOver(reader, { solutionUniqueName: saved ? saved.solutionUniqueName : '' });
        const ctx = recovery().createReadOnlyRecoveryContext(readPorts);
        // A recorded parent is verified against today's declaration before the intent is computed, and only for a receipt of the
        // context named now: the recovery module refuses any other before it reads (context-mismatch), and so does this.
        const acceptCurrent = args.resolution === 'accept-current' && unit;
        const parent = acceptCurrent && state().sameCreateStateContext(saved, context) ? await verifiedParentOf(spec, unit, readPorts) : { parentId: null };
        const options = {
          workspaceDir: args.workspaceDir,
          kindTable: RECEIPT_KT,
          context,
          unitId: lower(args.flags.unit),
          mode: args.resolution,
          // Computed only when a unit is there to compare it with; an unknown unit is refused by the recovery module (approval-stale).
          currentPublicIntentSha256: acceptCurrent ? currentIntentOf(spec, unit, { bindings: bound, solution: saved.solutionUniqueName, parentId: parent.parentId }) : undefined,
          declarations: guardDeclarationsOf(spec),
          checkLocalDrafts: localDraftCheck(args.workspaceDir, { origin: args.origin, unit }),
          ...(d.invalidate ? { invalidate: d.invalidate } : {}),
          ...(d.leaseDeps ? { leaseDeps: d.leaseDeps } : {}),
        };
        if (args.command === 'prepare') {
          const prepared = await recovery().prepareConfigurationResolution(ctx, options);
          const resolve = `resolve --resolution ${args.resolution} --unit ${options.unitId} --approval-token ${prepared.token}${prepared.privateAcknowledgmentRequired ? ' --accept-current-private-state' : ''}`;
          return {
            ok: true,
            payload: {
              ok: true,
              command: 'prepare',
              unitId: options.unitId,
              resolution: args.resolution,
              approvalToken: prepared.token,
              revision: prepared.revision,
              privateAcknowledgmentRequired: prepared.privateAcknowledgmentRequired,
              observation: prepared.observation,
              serviceReads: reader.stats().gets,
              nextStep: prepared.privateAcknowledgmentRequired
                ? `Review the current private values of this unit (they were not compared and are not shown), then run ${resolve}. The token works once.`
                : `Run ${resolve}. The token works once, and only while nothing in the workspace or the environment has changed.`,
            },
          };
        }
        const done = await recovery().resolveConfigurationResolution(ctx, {
          ...options,
          token: args.flags['approval-token'],
          acceptCurrentPrivateState: args.flags['accept-current-private-state'] === true,
        });
        return {
          ok: false,
          payload: { ...refusal('resolve', done.halt), resolution: args.resolution, removed: done.removed, deferred: done.deferred, serviceReads: reader.stats().gets },
        };
      });
    }

    async function quarantine(args, spec) {
      return withLease(args, spec, async () => {
        const done = state().quarantineUnreadableReceipt(args.workspaceDir, {
          kindTable: RECEIPT_KT,
          acknowledgeUnknownDispatch: true,
          ...(args.flags['quarantine-id'] ? { quarantineId: args.flags['quarantine-id'] } : {}),
          ...(d.invalidate ? { invalidate: d.invalidate } : {}),
          ...(d.leaseDeps ? { leaseDeps: d.leaseDeps } : {}),
        });
        return {
          ok: false,
          payload: {
            ...refusal('resolve', done.halt),
            resolution: 'quarantine-unreadable',
            quarantineId: done.quarantineId,
            nextStep: `The receipt was moved aside under quarantine ${done.quarantineId}; keep both files. A build without configuration can run now. `
              + `A configuration build stops until you pass --acknowledge-quarantined-configuration ${done.quarantineId} to it, which accepts that it may send rows again at ids an earlier build may already have used.`,
            serviceReads: 0,
          },
        };
      });
    }

    // prepare and resolve hold the app's build lease, as a build and a teardown do, so no build can run while the receipt changes. A
    // held lease is the receipt's state-busy stop. Its next step says to "inspect the lock named above", so the reason names the lock
    // file: the same path the build-locked refusal quotes. A lock whose owner is proved gone is taken over by withAppBuildLease (and
    // said through `warn`); one whose owner runs or cannot be judged is never taken, so it is this stop.
    async function withLease(args, spec, fn) {
      const app = namedApp(spec);
      try {
        track.leased = true;
        return await withAppBuildLease({ workspaceDir: args.workspaceDir, appUniqueName: app, warn: d.warn, ...(d.owner ? { owner: d.owner } : {}) }, fn);
      } catch (error) {
        if (error && error.code === 'build-locked') {
          const lock = joinPath(() => [args.workspaceDir, buildLockName(app)]);
          throw halt('configuration-create-state-busy', { reason: `its lock ${lock} is held by another build, teardown or recovery of this app, or its owner could not be proved gone` });
        }
        throw error;
      }
    }

    let args;
    try {
      args = parse();
      const spec = readSpec(args.specPath);
      if (args.command === 'inspect') return { ok: true, payload: await inspect(args, spec) };
      if (args.quarantine) return await quarantine(args, spec);
      return await resolveUnit(args, spec);
    } catch (error) {
      if (error instanceof UsageError) return { ok: false, payload: { ok: false, error: `${error.message}\n${USAGE}` } };
      if (halted(error)) return { ok: false, payload: refusal(args ? args.command : null, error) };
      throw error;
    }
  }

  return { runRecovery, runRecoveryLine, readPortsOver, currentIntentOf };
}

module.exports = { createConfigurationRecoveryRun };
