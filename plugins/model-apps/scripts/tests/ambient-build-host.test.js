'use strict';
// The ambient build host (host/ambient-build-host.js) makes one build invocation's SDKs, clients and gates as the build command
// always has, from what the command hands it (build-model-app.js ambientCaptured). Two things keep that move from changing what a
// test or a maker sees:
//   - Containment: the four modules a test replaces at the command's entry (maker-sdk, temp-workspace, workspace-binding and the
//     verifier) reach the host only through the command's named loaders. The host requires none of them itself, and every require it
//     has names its module literally, so the host can load nothing else through the entry.
//   - The loaders are the ones used: a stub installed at the entry is what the host builds with. The command-level proof is
//     build-lease-cli.test.js ('the SDK cannot be made'), whose maker-sdk stub (helpers/build-command-harness.js, './lib/maker-sdk.js')
//     is installed at the entry and is the one whose failure the run reports; the cases below pin the same at the host's own boundary.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tokenize, scanSource } = require('./helpers/architecture.js');
const { makeAmbientBuild, ambientBuildHost } = require('../host/ambient-build-host.js');

const SCRIPTS = path.join(__dirname, '..');
const HOST = path.join(SCRIPTS, 'host', 'ambient-build-host.js');
const COMMAND = path.join(SCRIPTS, 'build-model-app.js');
// The modules a test stubs at the build command's entry and that makeSdk loads: the host must reach each only through a loader.
const ENTRY_LOADED = /(^|\/)(maker-sdk|temp-workspace|workspace-binding|verify-model-app|verify-spec)(\.js)?$/;

// What the containment rule finds wrong with one source: a require of an entry-loaded module, a require whose argument is not a
// literal, `require` used other than as a direct call (passed on, aliased, `module.require`, `require.main`, `require.cache`,
// `require.resolve`, `createRequire`), or any other door to a loader: `import()`, `process.mainModule` (dotted or bracketed),
// a member of `module` other than `exports`, a computed member of `process`, and `eval` or `Function`, which can spell a name.
function containmentProblems(src) {
  const problems = [];
  const facts = scanSource(src);
  for (const r of facts.requires) if (ENTRY_LOADED.test(r.spec)) problems.push(`line ${r.line}: requires ${r.spec} itself`);
  for (const line of facts.dynamicRequires) problems.push(`line ${line}: a require whose argument is not a literal`);
  const tokens = tokenize(src);
  for (const t of tokens) if (t.type === 'string' && /mainModule/.test(t.value)) problems.push(`line ${t.line}: process.mainModule by name`);
  tokens.forEach((t, k) => {
    if (t.type !== 'name') return;
    const before = tokens[k - 1];
    const after = tokens[k + 1];
    const member = before && before.type === 'punct' && (before.value === '.' || before.value === '?.');
    if (t.value === 'createRequire') problems.push(`line ${t.line}: createRequire`);
    if (t.value === 'import' && after && after.type === 'punct' && after.value === '(') problems.push(`line ${t.line}: a dynamic import`);
    if (t.value === 'mainModule') problems.push(`line ${t.line}: process.mainModule`);
    if (!member && (t.value === 'eval' || t.value === 'Function')) problems.push(`line ${t.line}: ${t.value}`);
    if (!member && t.value === 'process' && after && after.type === 'punct' && (after.value === '[' || (after.value === '?.' && tokens[k + 2] && tokens[k + 2].value === '['))) problems.push(`line ${t.line}: a computed member of process`);
    if (!member && t.value === 'module' && after && after.type === 'punct' && after.value !== '=' && after.value !== ';') {
      const name = tokens[k + 2];
      if (!(after.value === '.' && name && name.type === 'name' && name.value === 'exports')) problems.push(`line ${t.line}: a member of module other than exports`);
    }
    if (t.value !== 'require') return;
    if (member) problems.push(`line ${t.line}: a member require`);
    else if (!(after && after.type === 'punct' && after.value === '(')) problems.push(`line ${t.line}: require used as a value`);
  });
  return problems;
}

// `captured.<name>()` calls in the host, and the loaders the command defines: `<name>: () => require('<literal>')`, loaded when the host
// reaches it, or `<name>: () => ({ a, b })`, handing back names the command took from its own top-level `require('<literal>')` at start-up.
const hostLoaderCalls = (src) => [...new Set([...src.matchAll(/\bcaptured\.(\w+)\(\)/g)].map((m) => m[1]))].sort();
// The loaders the command hands the host: those in its ambientCaptured literal, not every `name: () => require(...)` elsewhere in the command.
const capturedLiteral = (src) => src.slice(src.indexOf('const ambientCaptured = '), src.indexOf('\n});', src.indexOf('const ambientCaptured = ')));
const topLevelSpecs = (src) => {
  const specOf = {};
  for (const m of src.matchAll(/^const \{ ([^}]+) \} = require\('([^']+)'\);$/gm)) for (const name of m[1].split(',')) specOf[name.trim()] = m[2];
  return specOf;
};
const commandLoaders = (src) => {
  const literal = capturedLiteral(src);
  const specOf = topLevelSpecs(src);
  const loaders = Object.fromEntries([...literal.matchAll(/\b(\w+): \(\) => require\('([^']+)'\)/g)].map((m) => [m[1], m[2]]));
  for (const m of literal.matchAll(/\b(\w+): \(\) => \(\{ ([\w, ]+) \}\)/g)) {
    const specs = [...new Set(m[2].split(',').map((n) => specOf[n.trim()] || `${n.trim()} is not from a top-level require`))];
    loaders[m[1]] = specs.length === 1 ? specs[0] : specs.join(' + ');
  }
  return loaders;
};

test('the ambient build host requires none of the entry-loaded modules, and names every module it requires literally', () => {
  const src = fs.readFileSync(HOST, 'utf8');
  assert.deepEqual(containmentProblems(src), []);
  assert.ok(scanSource(src).requires.length > 0, 'the scan reads the host\u2019s requires (control)');
});

test('the containment check goes red on each way out: an entry module required directly, a computed require, require passed on, any other loader door', () => {
  const src = fs.readFileSync(HOST, 'utf8');
  const plants = {
    direct: "\nconst m = require('../lib/maker-sdk.js');\n",
    verifier: "\nconst v = require('../verify-model-app.js');\n",
    computed: "\nconst name = '../lib/temp-workspace.js'; const t = require(name);\n",
    aliased: '\nconst load = require; load(1);\n',
    member: "\nconst w = module.require('../lib/workspace-binding.js');\n",
    created: "\nconst r = require('node:module').createRequire(__filename);\n",
    imported: "\nconst v = import('../verify-model-app.js');\n",
    mainModule: "\nconst w = process.mainModule.require('../lib/workspace-binding.js');\n",
    mainModuleBracketed: "\nconst w = process['mainModule']['require']('../lib/workspace-binding.js');\n",
    mainModuleComputed: "\nconst w = process['main' + 'Module'].require('../lib/workspace-binding.js');\n",
    moduleComputed: "\nconst w = module['requ' + 'ire']('../lib/workspace-binding.js');\n",
    moduleOptional: "\nconst w = module?.require('../lib/workspace-binding.js');\n",
    requireMain: "\nconst w = require.main.require('../lib/workspace-binding.js');\n",
    requireCache: "\nconst w = Object.values(require.cache)[0];\n",
    requireResolve: "\nconst w = require(require.resolve('../lib/temp-workspace.js'));\n",
    processOptional: "\nconst w = process?.['mainMod' + 'ule'];\n",
    evaluated: "\nconst w = eval('requ' + 'ire')('../lib/temp-workspace.js');\n",
    constructed: "\nconst w = new Function('return this')();\n",
  };
  for (const [name, plant] of Object.entries(plants)) {
    assert.notDeepEqual(containmentProblems(src + plant), [], name);
  }
});

test('every loader the host calls is one the command defines, each handing back one entry-loaded module the command requires literally', () => {
  const host = fs.readFileSync(HOST, 'utf8');
  const command = fs.readFileSync(COMMAND, 'utf8');
  const called = hostLoaderCalls(host);
  const defined = commandLoaders(command);
  assert.ok(called.length > 0, 'the host calls its loaders (control)');
  assert.deepEqual(called, Object.keys(defined).sort(), 'the host calls exactly the loaders the command hands it');
  for (const [name, spec] of Object.entries(defined)) assert.match(spec, ENTRY_LOADED, `${name} loads an entry-loaded module`);
  assert.deepEqual(Object.values(defined).map((s) => s.replace(/^.*\//, '')).sort(), ['maker-sdk.js', 'temp-workspace.js', 'verify-model-app.js', 'workspace-binding.js'], 'one loader per entry-loaded module');
  assert.equal([...command.matchAll(/\bambientCaptured\(/g)].length, 1, 'made at one place: the build\u2019s selection point');
});

// A captured bag of doubles: each loader counts its calls; the maker-sdk double builds with `make` (or throws what it is given).
function capturedDoubles({ make } = {}) {
  const calls = { makerSdk: 0, tempWorkspace: 0, workspaceBinding: 0, verifySpec: 0, createHttpClient: 0, cleanup: 0, workflow: 0, managed: 0, sdks: 0 };
  const reader = { isolated: true };
  const runner = async () => ({ ok: true });
  const captured = Object.freeze({
    createHttpClient: () => { calls.createHttpClient += 1; return { get: async () => { throw new Error('no request is sent'); } }; },
    nodeTransport: { request: async () => { throw new Error('no request is sent'); } },
    runner,
    makerSdk: () => {
      calls.makerSdk += 1;
      return {
        createNodeWorkspaceStorage: (dir) => ({ dir }),
        createMakerSdk: () => { calls.sdks += 1; if (make) return make(); return { initWorkspace: async () => {} }; },
      };
    },
    tempWorkspace: () => {
      calls.tempWorkspace += 1;
      return { makeTempWorkspace: () => path.join(__dirname, 'never-made'), sdkWorkspace: () => ({ holdSdk: (s) => s, cleanup: () => { calls.cleanup += 1; } }) };
    },
    workspaceBinding: () => {
      calls.workspaceBinding += 1;
      return { workspaceBindingError: () => null, probeWorkspaceBindingNote: async () => 'the folder note' };
    },
    verifySpec: () => { calls.verifySpec += 1; return { isolatedReaderFor: () => reader }; },
    predicates: Object.freeze({ workflow: () => { calls.workflow += 1; return false; }, managed: () => { calls.managed += 1; return false; } }),
  });
  return { captured, calls, reader, runner };
}

const input = (captured) => ({
  route: 'ambient', env: 'https://contoso.crm.dynamics.com', spec: {}, workspaceDir: __dirname, authoringLanguageCode: undefined,
  throttle: undefined, persistent: true, apply: false, previewPush: false, captured,
});

test('the host builds with what its loaders return, each loaded once, and hands back the frozen result the command wires', async () => {
  const { captured, calls, reader, runner } = capturedDoubles();
  const built = await makeAmbientBuild(input(captured));
  assert.ok(Object.isFrozen(built));
  assert.strictEqual(built.latchBindingGroups({ store: {} }), undefined, 'the ambient host latches nothing');
  const r = { ok: true }; const primary = new Error('primary');
  assert.strictEqual(built.settleOuter({ r, thrown: null }), r, 'the outer net hands back the outcome as it is');
  assert.throws(() => built.settleOuter({ r: null, thrown: { error: primary } }), (e) => e === primary);
  assert.deepStrictEqual(await built.settle({ r, thrown: null }), { status: 'ok', error: null, cleanup: [] });
  assert.equal(built.route, 'ambient');
  assert.equal(built.made.isolatedReader, reader, 'the verifier\u2019s reader is the loaded one');
  assert.equal(built.runBuild, runner, 'the runner is the command\u2019s');
  assert.equal(built.connections, undefined);
  assert.deepEqual(calls, { makerSdk: 1, tempWorkspace: 1, workspaceBinding: 1, verifySpec: 1, createHttpClient: 1, cleanup: 0, workflow: 1, managed: 1, sdks: 2 });
  assert.equal(ambientBuildHost.make, makeAmbientBuild, 'the host\u2019s identity carries the same make');
  assert.ok(Object.isFrozen(ambientBuildHost));
});

test('a maker-sdk loader whose SDK cannot be made stops the host with its own error, and the throwaway workspace is cleaned once', async () => {
  const sentinel = new Error('the SDK could not be made');
  const { captured, calls } = capturedDoubles({ make: () => { throw sentinel; } });
  await assert.rejects(makeAmbientBuild(input(captured)), (e) => e === sentinel);
  assert.equal(calls.makerSdk, 1);
  assert.equal(calls.sdks, 1);
  assert.equal(calls.cleanup, 1);
});

// The standalone commands' ambient construction (host/ambient-ports.js) is built only from what the entry hands it: the module
// requires nothing, so a client factory or transport stubbed at the entry (standalone-command-setup.test.js) is the one used.
test('the standalone ambient port requires nothing, builds with the factory and transport it is handed, and each entry selects it', () => {
  const PORTS = path.join(SCRIPTS, 'host', 'ambient-ports.js');
  const src = fs.readFileSync(PORTS, 'utf8');
  assert.deepEqual(scanSource(src).requires, []);
  assert.deepEqual(containmentProblems(src), []);
  assert.ok(!/\brequire\b/.test(src.replace(/\/\/.*$/gm, '')), 'no require of any kind outside comments');
  const { ambientPorts } = require('../host/ambient-ports.js');
  assert.equal(ambientPorts.route, 'ambient');
  assert.ok(Object.isFrozen(ambientPorts));
  const made = [];
  const createAzHttpClient = (env, options) => { made.push({ env, options }); return { client: made.length }; };
  const nodeTransport = (env) => ({ transport: env.name });
  const sendOnce = () => true;
  const getToken = async () => 'token';
  const env = { name: 'env' };
  assert.deepEqual(ambientPorts.standaloneClient({ createAzHttpClient, nodeTransport }, env, { sendOnce }), { client: 1 });
  assert.deepEqual(ambientPorts.standaloneClient({ createAzHttpClient, nodeTransport }, env, { sendOnce, getToken }), { client: 2 });
  assert.deepEqual(made[0].options, { transport: 'env', sendOnce });
  assert.ok(!('getToken' in made[0].options), 'no token override unless one is given, as before');
  assert.deepEqual(made[1].options, { transport: 'env', sendOnce, getToken });
  assert.equal(made[0].env, env);
  for (const entry of ['verify-model-app.js', 'create-connection-reference.js']) {
    const text = fs.readFileSync(path.join(SCRIPTS, entry), 'utf8');
    assert.match(text, /ambientPorts\.standaloneClient\(\{ createAzHttpClient, nodeTransport \}, env, /, entry);
    assert.doesNotMatch(text, /createAzHttpClient\(env, \{ \.\.\.nodeTransport/, entry + ' makes no client of its own beside the port');
  }
});
