'use strict';
// solution.settings over memory ports: the two ports (engine/contract/solution-settings-ports.js) answered in memory, in the
// shapes the command line's Node ports answer (scripts/host/solution-settings-node.js) — the SDK-first rule handing the plan's
// fromSdk an SDK whose actions record the request each would send, and fromPac the refusal when the plan's own rule refuses; pac
// answering from memory; the files a map. Every call a port is asked is recorded in `trail`, in order, and every file written in
// `written`, so a run can be set beside another of the same scenario.
//
// `settingsWorld` is ONE self-contained function — it reads nothing outside its own body — so the bare-V8 proof
// (engine/tests/solution-settings-bare-v8.test.js) evaluates its source in a strict realm with no Node and runs the bundled engine
// over it there, as it runs on Node. `mark` (optional) is applied to every text the environment says, so a marker test can plant
// one: a warning of the SDK's, the platform's refusal, a job log's reason.
//
// Scenarios: a read — `template` (a solution exported, then staged), `template-warned` (the same, the SDK warning that a staged
// copy stayed), `template-offline` (no environment: pac reads the zip); a write — `import`, `import-resent` (the platform refused
// the first send, the second was taken), `import-pac` (the SDK refused, pac imported); and refused writes — `import-refused` (the
// platform refused the import; its job log read for the reason) and `import-bad-settings` (the settings file is not JSON: nothing
// is sent).
function settingsWorld(scenario, mark) {
  const say = typeof mark === 'function' ? mark : (text) => text;
  const ORG = 'https://contoso.crm.dynamics.com';
  const API = `${ORG}/api/data/v9.2`;
  const PACKAGE = '/work/solution.zip';
  const SETTINGS = '/work/filled.json';
  const OUT = '/work/settings.json';
  const JOB_IDS = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
  const TEMPLATE = {
    EnvironmentVariables: [{ SchemaName: 'cto_ApiUrl', Value: '' }],
    ConnectionReferences: [{ LogicalName: 'cto_sharepoint', ConnectionId: '', ConnectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' }],
  };
  const FILLED = {
    EnvironmentVariables: [{ SchemaName: 'cto_ApiUrl', Value: 'https://api.contoso.example/v1' }],
    ConnectionReferences: [{ LogicalName: 'cto_sharepoint', ConnectionId: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', ConnectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' }],
  };
  const INPUTS = {
    template: { command: 'template', env: ORG, solution: 'ContosoCore', outPath: OUT },
    'template-offline': { command: 'template', packagePath: PACKAGE, outPath: OUT, force: true },
    import: { command: 'import', env: ORG, packagePath: PACKAGE, settingsPath: SETTINGS },
  };
  const input = INPUTS[scenario] || (scenario.startsWith('template') ? INPUTS.template : INPUTS.import);
  const trail = [];
  const written = {};
  const tokens = new Set(['memory-token-not-a-credential']);
  // The file's bytes as the files port reads them: these texts are ASCII, one byte a character.
  const ascii = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
  const failure = (code, message, extra) => Object.assign(new Error(message), { code }, extra || {});
  const send = (method, url, body) => trail.push({ request: { method, url, body: JSON.stringify(body) } });
  let observe = {};

  const sdk = {
    exportSolution: async ({ solutionName, managed }) => {
      send('POST', `${API}/ExportSolution`, { SolutionName: solutionName, Managed: managed });
      return { base64: 'UEsDBA==' };
    },
    getDeploymentSettingsTemplate: async ({ base64 }) => {
      send('POST', `${API}/StageSolution`, { CustomizationFile: base64 });
      return { settings: TEMPLATE, warnings: scenario === 'template-warned' ? [say('the staged copy 7f3e could not be deleted')] : [] };
    },
    importSolution: async (args) => {
      const body = (jobId) => ({ CustomizationFile: args.base64, ImportJobId: jobId, OverwriteUnmanagedCustomizations: args.overwriteUnmanagedCustomizations, PublishWorkflows: args.publishWorkflows, settings: args.deploymentSettings });
      send('POST', `${API}/ImportSolution`, body(args.importJobId));
      if (scenario === 'import-refused') throw failure('CONNECTION_ERROR', `HTTP 400 ${say('the import was refused')}`, { statusCode: 400, url: `${API}/ImportSolution` });
      if (scenario === 'import-pac') throw failure('SOLUTION_STAGING_UNREADABLE', say('the staging reply could not be read'));
      if (scenario === 'import-resent') {
        observe.onImportRefused({ importJobId: args.importJobId, status: 429, code: '0x80071151', waitedMs: 1000, nextImportJobId: JOB_IDS[1] });
        send('POST', `${API}/ImportSolution`, body(JOB_IDS[1]));
      }
      return { appliedSettings: { environmentVariables: ['cto_ApiUrl'], connectionReferences: ['cto_sharepoint'] }, warnings: [] };
    },
  };

  const environment = {
    sdkFirst: async (env, plan) => {
      trail.push({ port: 'sdkFirst', env });
      plan.httpClient(env);
      try {
        return { source: 'sdk', value: await plan.fromSdk(sdk) };
      } catch (error) {
        const refused = plan.refusal(error);
        if (!refused) throw error;
        trail.push({ port: 'refused', code: refused.code });
        return { source: 'pac', value: await plan.fromPac(refused), fallback: refused };
      }
    },
    httpClient: (env, observed) => {
      observe = observed || {};
      trail.push({ port: 'httpClient', env, observes: Object.keys(observe).sort() });
      return {};
    },
    readJobLogFailure: async (env, importJobId) => {
      trail.push({ port: 'readJobLogFailure', env, importJobId });
      return say('the component cto_flow failed to import');
    },
    readCleanupWarnings: () => undefined,
    templateThroughPac: async (source, refusal) => {
      trail.push({ port: 'templateThroughPac', source, refusal: refusal ? refusal.code : null });
      return { text: `${JSON.stringify(TEMPLATE, null, 2)}\n`, settings: TEMPLATE };
    },
    importThroughPac: async (request, sanitize, refusal) => {
      trail.push({ port: 'importThroughPac', packagePath: request.packagePath, settingsBytes: request.settingsBytes.length, refusal: refusal.code });
      return {};
    },
    newImportJobId: () => JOB_IDS[0],
    tokens: () => tokens,
    pathname: (url) => String(url).replace(/^[a-z]+:\/\/[^/]+/i, '').replace(/[?#].*$/, ''),
  };
  const files = {
    checkOutTarget: (outPath, force) => { trail.push({ port: 'checkOutTarget', outPath, force: force === true }); },
    inspectPackage: (packagePath, { withBytes }) => {
      trail.push({ port: 'inspectPackage', packagePath, withBytes });
      return withBytes ? { base64: 'UEsDBA==' } : {};
    },
    readSettingsBytes: (settingsPath) => {
      trail.push({ port: 'readSettingsBytes', settingsPath });
      return ascii(scenario === 'import-bad-settings' ? '{ "EnvironmentVariables": [' : JSON.stringify(FILLED));
    },
    writeOut: (outPath, text, options) => {
      trail.push({ port: 'writeOut', outPath, exclusive: options.exclusive, encoding: options.encoding });
      written[outPath] = text;
    },
  };

  // An answer as plain data, the same in either realm: an error (the cause a full-diagnostics answer keeps) as its message and its own fields.
  const plain = (value) => JSON.parse(JSON.stringify(value, (key, v) => (v && typeof v === 'object' && Object.prototype.toString.call(v) === '[object Error]'
    ? { ...v, message: v.message } : v)));
  return { input, ports: { environment, files }, trail, written, record: (answer) => JSON.stringify({ answer: plain(answer), trail, written }) };
}

const SCENARIOS = Object.freeze(['template', 'template-warned', 'template-offline', 'import', 'import-resent', 'import-pac', 'import-refused', 'import-bad-settings']);

module.exports = { settingsWorld, SCENARIOS };
