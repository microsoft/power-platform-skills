'use strict';
// A child process for verify-node-handins.test.js, so what it replaces in this plugin's modules never reaches another test.
//
//   node --require <this file> scripts/verify-model-app.js …   with VERIFY_HANDINS_MODE set: a preload for the command line
//     output   the engine answers two passing checks; the first check's name, when formatted, puts another `write` on stderr, and the
//              first line's write renames the second check. Every stderr write is tagged with the writer that took it ('A|' or 'B|').
//     flags    the flag validator records what it was handed (its receiver, its argument count, whether the declaration is frozen),
//              changes it, records the engine's own table, and stops the run.
//   node <this file> dispatch   the dispatcher's app.verify (host/engine-node-host.js) with a token source, after the command was loaded
//     twice (its cache entry dropped in between); each load's workspace check refuses the workspace, naming its load. Prints one JSON
//     line: the events (the token adapter made, the workspace check called) in order, and the envelope's code.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');

const PLUGIN = path.join(PLUGIN_ROOT);
const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');
const ENTRY = path.join(SCRIPTS, 'verify-model-app.js');

function preloadOutput() {
  const core = require(path.join(SCRIPTS, 'host', 'engine-node-core.js'));
  const original = process.stderr.write;
  const second = { present: true, kind: 'table', name: 'second' };
  const tagged = (tag) => function write(chunk, ...more) {
    if (tag === 'A' && String(chunk).includes('table: first')) second.name = 'renamed';
    return original.call(this, `${tag}|${chunk}`, ...more);
  };
  const first = { present: true, kind: 'table', get name() { process.stderr.write = tagged('B'); return 'first'; } };
  process.stderr.write = tagged('A');
  core.createNodeVerifyEngine = () => ({ run: async () => ({ ok: true, warnings: [], result: { report: { ok: true, checks: [first, second], missing: [] } } }) });
}

function preloadFlags() {
  const auth = require(path.join(SCRIPTS, 'host', 'dataverse-auth.js'));
  auth.validateFlags = function validateFlags(argv, declaration) {
    const seen = {
      receiver: this === undefined ? 'bare' : 'other',
      argc: arguments.length,
      frozen: [Object.isFrozen(declaration), Object.isFrozen(declaration.known), Object.isFrozen(declaration.needValue)],
    };
    try {
      declaration.known.push('handed-in');
      declaration.needValue.length = 0;
      seen.changed = true;
    } catch {
      seen.changed = false;
    }
    const { VERIFY_FLAGS } = require(path.join(PLUGIN, 'engine', 'verify', 'verify-console.js'));
    seen.table = { frozen: Object.isFrozen(VERIFY_FLAGS) && Object.isFrozen(VERIFY_FLAGS.known) && Object.isFrozen(VERIFY_FLAGS.needValue), known: [...VERIFY_FLAGS.known], needValue: [...VERIFY_FLAGS.needValue] };
    process.stderr.write(`FLAGS ${JSON.stringify(seen)}\n`);
    return 'stopped by the test';
  };
}

async function dispatch() {
  const tokens = require(path.join(SCRIPTS, 'host', 'node', 'engine-node-tokens.js'));
  const safeFs = require(path.join(SCRIPTS, 'host', 'safe-fs.js'));
  const events = [];
  const refusal = (load) => () => {
    events.push(`workspace check (load ${load})`);
    throw Object.assign(new Error('refusing to use the workspace: it is a link'), { reason: 'link', code: 'UNSAFE_OUTPUT' });
  };
  const getter = tokens.legacyTokenGetter;
  tokens.legacyTokenGetter = function legacyTokenGetter(...args) {
    events.push(`token adapter ${this === tokens ? 'module' : 'other'} ${args.length}`);
    return getter.apply(this, args);
  };
  safeFs.assertSafeOutputDir = refusal(1);
  require(ENTRY);
  delete require.cache[ENTRY];
  safeFs.assertSafeOutputDir = refusal(2);
  require(ENTRY);
  const { createNodeEngine } = require(path.join(SCRIPTS, 'host', 'engine-node-host.js'));
  const unused = () => { throw new Error('the token source was read'); };
  const source = tokens.createAzTokenSource({ env: { AZURE_CONFIG_DIR: path.join('fake', 'azure') }, now: () => 0, readFile: unused, exec: unused });
  const spec = require(path.join(PLUGIN, 'samples', 'app-spec.project-tracker.json'));
  const envelope = await createNodeEngine({ env: {}, defaults: true, tokens: source }).run({ op: 'app.verify', input: {
    spec, env: 'https://contoso.crm.dynamics.com', specPath: path.join('fake', 'app-spec.json'), workspaceDir: path.join('fake', '.maker-workspace'),
  } });
  process.stdout.write(`${JSON.stringify({ events, ok: envelope.ok, code: envelope.ok ? null : envelope.error.code })}\n`);
}

if (require.main === module) {
  dispatch().catch((err) => { process.stdout.write(`${JSON.stringify({ failed: String(err && err.stack) })}\n`); });
} else if (process.env.VERIFY_HANDINS_MODE === 'output') {
  preloadOutput();
} else if (process.env.VERIFY_HANDINS_MODE === 'flags') {
  preloadFlags();
}
