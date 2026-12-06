'use strict';
// What the configuration recovery command (scripts/configuration-recovery.js) takes, and when, where an export or a Node function is
// replaced DURING a run: values and identities only (which function answered, what argument it was handed), never the order modules
// load in. Run as a process of its own from the plugin root (`node scripts/tests/helpers/configuration-recovery-restores-probe.js`); it
// prints one JSON object. Recorded from the code before the command's rules moved into the engine, so it must run there unchanged: it
// uses only the test helpers that code had (configuration-fold-vectors.js, configuration-foldb-vectors.js).
//
//   validator    host/dataverse-auth.js validateFlags, replaced before the command loads: is the declaration it is handed fresh and
//                mutable on each call, and what a refusal it throws WITH a code answers (the command's refusal, fulfilled)
//   pathTakes    a node:path function replaced while the command evaluates the arguments of another (path.resolve swapping path.join,
//                path.dirname swapping path.resolve, the lease's buildLockName swapping path.join, a directory entry's toString
//                swapping path.basename): the replacement answers only a call whose function was taken after it
//   draftKind    the Custom API kind's bindingKind changed once the command has loaded: the draft compare is handed the one it read then
//   loads        what the command required at a use through its own `require` (maker SDK, workspace upgrade, HTTP client, transport)
//   reloaded     a command loaded again after host/app-spec.js's migrateAppSpec was replaced runs the new one; the first load the old
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const ENTRY = path.join(PLUGIN, 'scripts', 'configuration-recovery.js');
// A library module that moved, unchanged, to scripts/host/ is read there.
const lib = (name) => require(fs.existsSync(path.join(PLUGIN, 'scripts', 'lib', `${name}.js`)) ? path.join(PLUGIN, 'scripts', 'lib', `${name}.js`) : path.join(PLUGIN, 'scripts', 'host', `${name}.js`));
const host = (name) => require(path.join(PLUGIN, 'scripts', 'host', `${name}.js`));

async function main() {
  const V = require('./configuration-fold-vectors.js');
  const W = require('./configuration-foldb-vectors.js');
  const settle = (p) => p.then((value) => ({ value }), (e) => ({ error: String(e && e.message) }));
  const codeOf = (r) => (r.error !== undefined ? `threw: ${r.error}` : r.value.payload && (r.value.payload.code || (r.value.ok ? 'ok' : 'usage')));

  // ── Replaced before the command loads ─────────────────────────────────────────────────────────────────────────────────────────────
  const auth = lib('dataverse-auth');
  const realValidate = auth.validateFlags;
  let validatorThrows = false;
  const declarations = [];
  auth.validateFlags = (argv, rules) => {
    const seen = {
      sameAsLast: declarations.length > 0 && declarations[declarations.length - 1] === rules,
      sameKnownAsLast: declarations.length > 0 && declarations[declarations.length - 1].known === rules.known,
      frozen: [Object.isFrozen(rules), Object.isFrozen(rules.known), Object.isFrozen(rules.needValue)],
      lengths: [rules.known.length, rules.needValue.length],
    };
    try {
      rules.known.push('probe-added');
      rules.needValue.push('probe-added');
      seen.mutated = true;
    } catch {
      seen.mutated = false;
    }
    declarations.push(rules);
    declarationInfo.push(seen);
    if (validatorThrows) throw Object.assign(new Error('fixture refusal'), { code: 'ETEST' });
    return realValidate(argv, rules);
  };
  const declarationInfo = [];

  const plan = lib('configuration-create-plan');
  const realTable = plan.CONFIGURATION_CREATE_KIND_TABLE;
  const realDraftKind = realTable['custom-api'].bindingKind;
  let draftKindChanged = false;
  plan.CONFIGURATION_CREATE_KIND_TABLE = {
    ...realTable,
    'custom-api': Object.defineProperty({ ...realTable['custom-api'] }, 'bindingKind', { enumerable: true, get: () => (draftKindChanged ? 'probe-changed-kind' : realDraftKind) }),
  };
  const memory = host('workspace-configuration-memory');
  const realLegacy = memory.legacyConfigurationArtifacts;
  let armLegacy = false;
  memory.legacyConfigurationArtifacts = (...args) => {
    // The first step of the draft check: the kind changes now, after the command loaded and before it names the draft's type.
    if (armLegacy) draftKindChanged = true;
    return realLegacy(...args);
  };
  const unsynced = require(path.join(PLUGIN, 'engine', 'support', 'unsynced-edits.js'));
  const realUnsynced = unsynced.hasUnsyncedEdits;
  const draftTypes = [];
  unsynced.hasUnsyncedEdits = (...args) => {
    draftTypes.push(args[1] === realDraftKind ? 'as loaded' : args[1]);
    draftKindChanged = false;
    return realUnsynced(...args);
  };
  const lease = lib('app-operation-lease');
  const realLockName = lease.buildLockName;
  let onLockName = null;
  lease.buildLockName = (...args) => {
    if (onLockName) {
      onLockName();
      onLockName = null;
    }
    return realLockName(...args);
  };
  let org = null;
  const http = lib('sdk-http-client');
  const realCreate = http.createAzHttpClient;
  http.createAzHttpClient = (origin, deps = {}) => realCreate(origin, { ...deps, getToken: () => 'test-token-0123456789abcdef', sleep: async () => {}, request: (req) => org.request(req) });

  // ── The command, and the specifiers its own `require` is asked for from now on ────────────────────────────────────────────────────
  const first = require(ENTRY);
  const loads = new Set();
  const entryModule = require.cache[ENTRY];
  const ownRequire = entryModule.require;
  entryModule.require = function probeRequire(id) {
    loads.add(id);
    return ownRequire.call(this, id);
  };

  const restore = V.fastTimers();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'configuration-recovery-restores-'));
  const out = {};
  try {
    const env = () => {
      const caseDir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
      return { makeTemp: (prefix) => fs.mkdtempSync(path.join(caseDir, prefix)), norm: W.caseNorm([caseDir]) };
    };

    // ── validator ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    const usage = [await settle(first.runRecoveryCommand(['inspect'])), await settle(first.runRecoveryCommand(['inspect']))].map(codeOf);
    validatorThrows = true;
    const coded = await settle(first.runRecoveryCommand(['inspect']));
    validatorThrows = false;
    out.validator = { declarations: declarationInfo, usage, coded };

    // ── pathTakes ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    const empty = fs.mkdtempSync(path.join(tmpRoot, 'empty-'));
    // A call Node makes itself is neither a trigger nor an answer: Node 20's fs resolves a file name through the exported
    // path.resolve on Windows (toNamespacedPath), where later versions do not, so only the command's own calls are counted. The
    // caller is the fourth line of the stack: "Error", byNode, the replacement, then e.g. "    at Object.toNamespacedPath (node:path:…)".
    const byNode = () => /\(node:|^\s*at node:/.test(String(new Error().stack).split('\n')[3] || '');
    // `member` is replaced on node:path the first time `trigger` is called while armed; the replacement records the base name of the
    // last argument of each call it answers, and forwards.
    async function swapDuring(trigger, member, run) {
      const realTrigger = path[trigger];
      const realMember = path[member];
      const answered = [];
      let armed = true;
      path[trigger] = function probeTrigger(...args) {
        if (armed && !byNode()) {
          armed = false;
          path[member] = (...a) => {
            if (!byNode()) answered.push(path.win32.basename(String(a[a.length - 1])));
            return realMember(...a);
          };
        }
        return realTrigger.apply(this, args);
      };
      try {
        const r = await run();
        return { answered, code: codeOf(r) };
      } finally {
        path[trigger] = realTrigger;
        path[member] = realMember;
      }
    }
    out.pathTakes = {
      resolveSwapsJoin: await swapDuring('resolve', 'join', () => settle(first.runRecoveryCommand(['inspect', '--app-dir', empty]))),
      dirnameSwapsResolve: await swapDuring('dirname', 'resolve', () => settle(first.runRecoveryCommand(['inspect', '--app-dir', empty]))),
    };

    // A faulted first build whose open units include a Custom API (a lost answer at the 4th write).
    const h = await W.appHarness(env(), { kind: 'lost', at: 4 });
    const spec = W.defaultSpec();
    await W.protectedPass(h, W.caseNorm(h.dirs), spec, { configurationBindings: W.bindingsOf(spec, 'https://v1.contoso.com', undefined), connections: async () => [{ connectionId: 'conn-1', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' }], workspaceDir: h.workspaceDir });
    h.state.fault = null;
    org = h.org;
    const httpClient = (origin) => realCreate(origin, { getToken: () => 'test-token-0123456789abcdef', request: (r) => h.org.request(r), sleep: async () => {} });
    const seams = { httpClient, warn: () => {} };
    const inspected = await first.runRecoveryCommand(['inspect', '--app-dir', h.appDir, '--env', h.org.origin], seams);
    const unit = inspected.payload.units.find((u) => u.state === 'open' && u.root && u.root.kind === 'custom-api');
    if (!unit) throw new Error(`no open Custom API unit: ${JSON.stringify(inspected.payload.units.map((u) => [u.state, u.root && u.root.kind]))}`);

    // The lease held by this process: the command's build-locked stop names the lock, joined after buildLockName answered.
    const { appUniqueName } = require(path.join(PLUGIN, 'engine', 'contract', 'app-unique-name.js'));
    const prepare = ['prepare', '--app-dir', h.appDir, '--env', h.org.origin, '--unit', unit.unitId, '--resolution', 'defer'];
    out.pathTakes.lockNameSwapsJoin = await lease.withAppBuildLease({ workspaceDir: h.workspaceDir, appUniqueName: appUniqueName(spec), warn: () => {} }, async () => {
      const realJoin = path.join;
      const answered = [];
      onLockName = () => {
        path.join = (...a) => {
          if (!byNode()) answered.push(path.win32.basename(String(a[a.length - 1])));
          return realJoin(...a);
        };
      };
      try {
        return { answered, code: codeOf(await settle(first.runRecoveryCommand(prepare, seams))) };
      } finally {
        onLockName = null;
        path.join = realJoin;
      }
    });

    // The draft check of the Custom API unit, with a copy of its root in the workspace (the maker removed it from the App Spec first).
    fs.writeFileSync(path.join(h.appDir, 'app-spec.json'), JSON.stringify({ ...spec, customApis: [] }));
    fs.mkdirSync(path.join(h.workspaceDir, 'custom-apis'), { recursive: true });
    fs.writeFileSync(path.join(h.workspaceDir, 'custom-apis', `${unit.root.id}.json`), '{}');
    const realReaddir = fs.readdirSync;
    const realBasename = path.basename;
    const trace = { trigger: null, replacementSawTrigger: false };
    fs.readdirSync = function probeReaddir(dir, options, ...rest) {
      const names = realReaddir.call(this, dir, options, ...rest);
      if (!(options && options.recursive) || path.resolve(String(dir)) !== path.resolve(h.workspaceDir)) return names;
      return names.map((name) => ({
        toString() {
          if (trace.trigger === null) {
            trace.trigger = String(name);
            path.basename = (...a) => {
              if (String(a[0]) === trace.trigger) trace.replacementSawTrigger = true;
              return realBasename(...a);
            };
          }
          return String(name);
        },
      }));
    };
    armLegacy = true;
    let drafted;
    try {
      drafted = await settle(first.runRecoveryCommand(prepare, seams));
    } finally {
      armLegacy = false;
      draftKindChanged = false;
      fs.readdirSync = realReaddir;
      path.basename = realBasename;
    }
    out.pathTakes.entryToStringSwapsBasename = { triggered: trace.trigger !== null, replacementSawTrigger: trace.replacementSawTrigger, code: codeOf(drafted) };
    out.draftKind = { handed: draftTypes, code: codeOf(drafted) };

    // ── loads: an inspect with no seams builds the default client ─────────────────────────────────────────────────────────────────
    const unseamed = await settle(first.runRecoveryCommand(['inspect', '--app-dir', h.appDir, '--env', h.org.origin]));
    out.loads = { specifiers: [...loads].sort(), unseamed: codeOf(unseamed) };

    // ── reloaded ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    const appSpec = host('app-spec');
    const realMigrate = appSpec.migrateAppSpec;
    let replacedCalls = 0;
    appSpec.migrateAppSpec = (...args) => {
      replacedCalls += 1;
      return realMigrate(...args);
    };
    delete require.cache[ENTRY];
    const second = require(ENTRY);
    const secondCode = codeOf(await settle(second.runRecoveryCommand(['inspect', '--app-dir', h.appDir], seams)));
    const bySecond = replacedCalls;
    const firstCode = codeOf(await settle(first.runRecoveryCommand(['inspect', '--app-dir', h.appDir], seams)));
    out.reloaded = { secondRunsReplaced: bySecond > 0, firstRunsReplaced: replacedCalls > bySecond, secondCode, firstCode };
    appSpec.migrateAppSpec = realMigrate;
  } finally {
    restore();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  return out;
}

main().then((out) => process.stdout.write(`${JSON.stringify(out)}\n`), (e) => {
  process.stderr.write(String(e && e.stack));
  process.exit(1);
});
