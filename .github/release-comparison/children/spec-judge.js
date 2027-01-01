'use strict';
// Judges every spec of a file with ONE version of the plugin, in this process, and writes what was refused: node spec-judge.js <plugin> <specs.json> <out.json>
// spec-check.js starts it once for each version. Each command's own code decides, so an option only one version passes counts:
//   build     build-model-app.js buildModelApp for an apply, and the engine's app.plan for a dry run, each up to what it does next with a spec it takes: it
//             looks for the page files the spec names. Both with the step that loads the sample rows (--sample-data) and without it, which is the default
//   lint      lint-app-spec.js lintSpec, and the engine's spec.lint, which that command asks: the skills run it before every build and stop on its errors
//   validate  the engine's spec.validate
//   teardown  validateAppSpec under `structural`
//   verify    the engine's app.verify up to its first call of the environment
//   preview   the engine's spec.render, all three views, drawn
// Every command reads a spec through the migration first. Answers { <profile>: { digest, judged, refused: { <spec id>: [error, …] }, crashed: { <spec id>: error } } }.
const fs = require('node:fs');
const path = require('node:path');

const [plugin, from, to] = process.argv.slice(2);
const { validateAppSpec, migrateAppSpec } = require(path.join(plugin, 'scripts', 'host', 'app-spec.js'));
const { buildModelApp } = require(path.join(plugin, 'scripts', 'build-model-app.js'));
const { lintSpec } = require(path.join(plugin, 'scripts', 'lint-app-spec.js'));
const engine = require(path.join(plugin, 'scripts', 'host', 'engine-node-core.js')).createNodeEngine({ env: process.env });
const plan = require(path.join(plugin, 'engine', 'operations', 'app-plan.js'));
const verify = require(path.join(plugin, 'engine', 'operations', 'app-verify.js'));
const render = require(path.join(plugin, 'engine', 'operations', 'spec-render.js'));
const { version } = JSON.parse(fs.readFileSync(path.join(plugin, '.plugin', 'plugin.json'), 'utf8'));
const facts = { pluginVersion: version, parseUrl: (text) => new URL(text) };

const REACHED = new Error('the spec was taken');
const reached = () => { throw REACHED; };
const environment = new Proxy({}, { get: () => reached });
const copy = Object.assign((value) => structuredClone(value), { owned: (value) => value });
const operation = async (op, input) => {
  let refused = null;
  const failure = (code, message, { details = {} } = {}) => { refused = details.errors || [message]; return null; };
  try { await op.run({ input, ports: { environment }, warn: () => {}, failure, CODES: { SPEC_INVALID: 'SPEC_INVALID' }, copy, facts }); } catch (error) { if (error !== REACHED) throw error; }
  return refused || [];
};
const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
// The options build-model-app.js main() makes of a command line that gives none but these.
const optionsOf = (apply, sampleData) => ({ apply, sampleData, publish: false, verify: false, livePlan: false, phases: undefined, profile: apply ? 'deploy' : 'plan', env: ENVIRONMENT, workspaceDir: 'w' });
const apply = (sampleData) => async (spec) => {
  const options = Object.defineProperty(optionsOf(true, sampleData), 'appDir', { get: reached });
  try { return (await buildModelApp(migrateAppSpec(spec), options, {})).errors; } catch (error) { if (error === REACHED) return []; throw error; }
};
// What a dry run asks of its machine before it validates: nothing is there, and its plan host makes nothing.
const files = {
  report: () => {}, assertConfigurationCreatesClear: () => {}, assertLegacyConfigurationCopiesClean: () => {}, contentReaderFor: () => () => null, lastApplied: () => () => undefined,
  openPlanHost: () => ({ make: async () => ({ built: { made: { cleanup: () => {} }, settleOuter: async ({ r }) => r }, transport: {} }) }), appSourceFileErrors: reached,
};
const dryRun = (sampleData) => async (spec) => {
  const input = { spec: migrateAppSpec(spec), env: ENVIRONMENT, workspaceDir: 'w', changedOnly: false, options: optionsOf(false, sampleData) };
  try { return (await plan.run({ input, ports: { files: new Proxy(files, { get: (target, name) => target[name] || reached }) }, copy: Object.assign((value) => value, { owned: (value) => value }), facts, stockBuildCliPlan: true })).payload.errors; } catch (error) { if (error === REACHED) return []; throw error; }
};
const errorsOf = (report) => (report.ok ? [] : report.errors);
const asked = (op) => async (spec) => {
  const answer = await engine.run({ op, input: { spec } });
  if (answer.ok) return errorsOf(answer.result);
  // What the operation threw comes back as the cause of its error, and only that does: a command of the plugin throws it again (engine-node-core.js rethrow).
  if (answer.error && answer.error.cause !== undefined) throw answer.error.cause;
  return [`${op} did not answer: ${JSON.stringify(answer.error || answer)}`];
};
const validate = (profile) => (spec) => { const v = validateAppSpec(migrateAppSpec(spec), { profile }); return v.ok ? [] : v.errors; };
const PROFILES = {
  build: apply(false), 'build with sample data': apply(true), 'build dry run': dryRun(false), 'build dry run with sample data': dryRun(true),
  'lint-app-spec.js': (spec) => errorsOf(lintSpec(spec, {})), 'spec.lint': asked('spec.lint'), 'spec.validate': asked('spec.validate'), teardown: validate('structural'),
  verify: (spec) => operation(verify, { spec, env: ENVIRONMENT, specPath: 'app-spec.json', workspaceDir: 'w' }),
  'preview app': (spec) => operation(render, { spec, view: 'app' }), 'preview form': (spec) => operation(render, { spec, view: 'form' }), 'preview doc': (spec) => operation(render, { spec, view: 'doc' }),
};

// The commands are entered from the side, so each must first take a spec that is right and refuse one that is not: else a change of its inside would read as
// a verdict on every spec. The preview of the app and of the document draw whatever they are given.
const RIGHT = { solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' }, app: { name: 'Orders' }, entities: [{ schemaName: 'contoso_order', displayName: 'Order', pluralName: 'Orders', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }], appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ title: 'Orders', entity: 'contoso_order' }] }] }] } };
async function sound(command, judge) {
  const taken = await judge(structuredClone(RIGHT));
  const wrong = await judge({ ...structuredClone(RIGHT), entities: [{ schemaName: 'contoso_order' }] });
  if (![taken, wrong].every(Array.isArray) || taken.length || (!wrong.length && !/^preview (?:app|doc)$/.test(command))) throw new Error(`${command} is not judged as it runs: a right spec gave ${JSON.stringify(taken)} and a wrong one ${JSON.stringify(wrong)}, where the errors of each are to be`);
}

(async () => {
  // Said with the verdicts, so that a judge that read other specs, or did not come to all of them, is no judge that found nothing.
  const bytes = fs.readFileSync(from);
  const out = {};
  const specs = JSON.parse(bytes);
  for (const [profile, judge] of Object.entries(PROFILES)) {
    const [refused, crashed] = [{}, {}];
    let judged = 0;
    await sound(profile, judge);
    for (const [id, text] of specs) {
      // An exception is no verdict on the spec: the command ends with it, and says nothing a maker can use.
      try { const errors = await judge(JSON.parse(text)); if (errors.length) refused[id] = [...new Set(errors.map(String))]; } catch (error) { crashed[id] = `${error && error.constructor && error.constructor.name}: ${error && error.message}`; }
      judged += 1;
    }
    out[profile] = { digest: require('node:crypto').createHash('sha256').update(bytes).digest('hex').slice(0, 12), judged, refused, crashed };
  }
  fs.writeFileSync(to, JSON.stringify(out));
  // The build command's modules can hold the process open.
  process.exit(0);
})().catch((error) => { process.stderr.write(`${error.stack}\n`); process.exit(1); });