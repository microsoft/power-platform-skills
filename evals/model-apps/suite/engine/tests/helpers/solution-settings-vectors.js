'use strict';
// solution.settings over memory ports: the two ports (engine/contract/solution-settings-ports.js) answered in memory, in the
// shapes the command line's Node ports answer (scripts/host/solution-settings-node.js). The environment's client is the REAL
// long-action policy (engine/features/solution/settings-transport.js longActionHandlers, sendImport included) laid over a memory
// socket that answers each request as the platform would — so a refusal sent again, a lost answer and the reads of a job are the
// transport's own decisions, not a scenario's script. An SDK stand-in sends its actions through that client as the SDK does (a
// client's throw kept as the `cause` of its own transport failure; a status outside 2xx its HTTP failure); the SDK-first rule hands
// the plan's fromSdk that SDK, and fromPac the refusal when the plan's own rule refuses; pac answers from memory; the files are a map.
// Every request at the socket, every wait, and every call a port is asked is recorded in `trail`, in order, and every file written
// in `written`, so a run can be set beside another of the same scenario.
//
// `settingsWorldOver(transport, scenario, mark)` is ONE self-contained function — it reads nothing outside its own body but the
// transport module it is handed — so the bare-V8 proof (engine/tests/solution-settings-bare-v8.test.js) evaluates its source in a
// strict realm with no Node and runs it over the transport bundled with the engine there, as `settingsWorld` runs it on Node over
// the module the engine itself loads. `mark` (optional) is applied to every text the environment says, so a marker test can plant
// one: a warning of the SDK's, the platform's refusal, a job log's reason.
//
// Scenarios: a read — `template` (a solution exported, then staged), `template-warned` (the same, the SDK warning that a staged
// copy stayed), `template-offline` (no environment: pac reads the zip), `template-async` (the files port answers promises, the
// write settling many turns later); a write — `import`, `import-resent` (the platform answers 429 SolutionConcurrencyFailure, the
// refused job reads 404, the import is sent again under a new job and taken), `import-pac` (the SDK refused, pac imported),
// `import-lost` (the import got no answer: the job's log is read, and finds nothing); refused writes — `import-refused` (the
// platform refused the import; its job log read for the reason), `import-bad-settings` (the settings file is not JSON),
// `template-out-refused-async` / `template-write-refused-async` (a files hand-in that rejects later: the out file is there; the
// write fails), `import-tokens-null` (the host's tokens() answers null), `import-tokens-proxy` / `import-tokens-lookalike` (a proxy
// around the Set; an object tagged as one); and requests the command cannot run — `import-empty`,
// `template-empty`, `template-both` (a template naming a solution AND a package), and blank values: `import-blank`, `template-blank-out`,
// `template-blank-env`.
function settingsWorldOver(transport, scenario, mark) {
  const say = typeof mark === 'function' ? mark : (text) => text;
  const ORG = 'https://contoso.crm.dynamics.com';
  const API = `${ORG}/api/data/v9.2`;
  const PACKAGE = '/work/solution.zip';
  const SETTINGS = '/work/filled.json';
  const OUT = '/work/settings.json';
  const TOKEN = 'memory-token-not-a-credential';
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
    'template-empty': { command: 'template' },
    'template-both': { command: 'template', env: ORG, solution: 'ContosoCore', packagePath: PACKAGE, outPath: OUT },
    import: { command: 'import', env: ORG, packagePath: PACKAGE, settingsPath: SETTINGS },
    'import-empty': { command: 'import' },
    // Blank values: what the command line refuses as a flag that "requires a value" (validateFlags), the operation refuses too.
    'import-blank': { command: 'import', env: ' ', packagePath: '', settingsPath: '\t' },
    'template-blank-out': { command: 'template', env: ORG, solution: 'ContosoCore', outPath: '  ' },
    'template-blank-env': { command: 'template', env: '', solution: 'ContosoCore', outPath: OUT },
  };
  const input = INPUTS[scenario] || (scenario.startsWith('template') ? INPUTS.template : INPUTS.import);
  const trail = [];
  const written = {};
  const tokens = new Set([TOKEN]);
  // The file's bytes as the files port reads them: these texts are ASCII, one byte a character.
  const ascii = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
  const failure = (code, message, extra) => Object.assign(new Error(message), { code }, extra || {});
  const pathname = (url) => String(url).replace(/^[a-z]+:\/\/[^/]+/i, '').replace(/[?#].*$/, '');
  // A hand-in that completes on a later turn of the microtask queue — `turns` of them — and one that rejects on the next.
  const later = (turns, then) => { let p = Promise.resolve(); for (let i = 0; i < turns; i += 1) p = p.then(() => undefined); return p.then(then); };
  const rejectLater = (code, message) => later(1, () => { throw failure(code, message); });

  // The platform, as the socket meets it: a raw transport answer — `{ statusCode, headers, body }`, or `{ error }` for a request
  // that got none — for each request, the way the host's transport hands one to settings-transport.js.
  const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });
  let importSends = 0;
  function platform(method, url) {
    const where = pathname(url);
    if (/\/ExportSolution$/.test(where)) return json(200, { ExportSolutionFile: 'UEsDBA==' });
    if (/\/StageSolution$/.test(where)) return json(200, { StageSolutionResults: { StageSolutionStatus: 0 } });
    if (/\/importjobs\(/.test(where)) {
      return scenario === 'import-refused' ? json(200, { data: '<importexportxml/>' }) : json(404, { error: { code: '0x80040217', message: 'importjob Does Not Exist' } });
    }
    if (/\/ImportSolution$/.test(where)) {
      importSends += 1;
      if (scenario === 'import-lost') return { error: 'socket hang up' };
      if (scenario === 'import-refused') return json(400, { error: { code: '0x80048d19', message: say('the import was refused') } });
      if (scenario === 'import-resent' && importSends === 1) {
        return json(429, { error: { code: '0x80071151', message: 'Cannot start another [Import] because there is a previous [Import] running at this moment.' } });
      }
      return json(204, {});
    }
    return json(404, { error: { code: '0x80060888', message: `${method} ${where} is not a resource here` } });
  }
  const socket = (options) => {
    trail.push({ request: { method: options.method, url: options.url, headers: options.headers || {}, body: options.body === undefined ? null : options.body, ...(options.timeout === undefined ? {} : { timeout: options.timeout }) } });
    return Promise.resolve(platform(options.method, options.url));
  };
  // The host's half of the long-action policy (host/solution-settings-node.js solutionHttpClient), in memory: a clock that a wait
  // moves, a wait that is recorded and returns at once, the next job id, and the job read — a GET at the socket, read once.
  let clock = 0;
  const host = {
    send: socket,
    sleep: (ms) => { trail.push({ wait: ms }); clock += ms; return Promise.resolve(); },
    now: () => clock,
    parseDate: () => NaN,
    newId: () => JOB_IDS[1],
    readJob: (importJobId, select) => socket({ method: 'GET', url: `${API}/importjobs(${importJobId})?$select=${select}`, headers: { Authorization: `Bearer ${TOKEN}` } })
      .then((res) => ({ status: res.statusCode, body: res.body ? JSON.parse(res.body) : null })),
    pathname,
  };

  // The SDK's half: each action a POST through the run's client, its body the SDK's JSON text (the import's job id once in it, as
  // the transport finds it: settings-transport.js importJobIdOf).
  const post = async (client, action, payload) => {
    const url = `${API}/${action}`;
    let res;
    try {
      res = await client.request({ method: 'POST', url, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    } catch (cause) {
      throw failure('CONNECTION_ERROR', `Transport failure reaching ${url}: ${cause.message}`, { statusCode: 0, url, cause });
    }
    if (res.statusCode < 200 || res.statusCode > 299) {
      throw failure('CONNECTION_ERROR', `HTTP ${res.statusCode} from ${url}: ${JSON.parse(res.body).error.message}`, { statusCode: res.statusCode, url });
    }
    return JSON.parse(res.body);
  };
  const sdkOver = (client) => ({
    exportSolution: async ({ solutionName, managed }) => ({ base64: (await post(client, 'ExportSolution', { SolutionName: solutionName, Managed: managed })).ExportSolutionFile }),
    getDeploymentSettingsTemplate: async ({ base64 }) => {
      await post(client, 'StageSolution', { CustomizationFile: base64 });
      return { settings: TEMPLATE, warnings: scenario === 'template-warned' ? [say('the staged copy 7f3e could not be deleted')] : [] };
    },
    importSolution: async (args) => {
      if (scenario === 'import-pac') throw failure('SOLUTION_STAGING_UNREADABLE', say('the staging reply could not be read'));
      await post(client, 'ImportSolution', {
        OverwriteUnmanagedCustomizations: args.overwriteUnmanagedCustomizations,
        PublishWorkflows: args.publishWorkflows,
        ImportJobId: args.importJobId,
        CustomizationFile: args.base64,
        DeploymentSettings: args.deploymentSettings,
      });
      return { appliedSettings: { environmentVariables: ['cto_ApiUrl'], connectionReferences: ['cto_sharepoint'] }, warnings: [] };
    },
  });

  const environment = {
    sdkFirst: async (env, plan) => {
      trail.push({ port: 'sdkFirst', env });
      const sdk = sdkOver(plan.httpClient(env));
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
      trail.push({ port: 'httpClient', env, observes: Object.keys(observed || {}).sort() });
      return { ...transport.longActionHandlers(host, observed || {}) };
    },
    readJobLogFailure: async (env, importJobId) => {
      trail.push({ port: 'readJobLogFailure', env, importJobId });
      const res = await socket({ method: 'GET', url: `${API}/importjobs(${importJobId})?$select=data`, headers: { Authorization: `Bearer ${TOKEN}` } });
      return res.statusCode === 200 ? say('the component cto_flow failed to import') : null;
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
    // A proxy around the live Set, and an object that only says it is one: both pass a look at the type tag, and neither can be
    // iterated as a Set is — the run would fail after its sends.
    tokens: () => (scenario === 'import-tokens-null' ? null
      : scenario === 'import-tokens-proxy' ? new Proxy(tokens, {})
        : scenario === 'import-tokens-lookalike' ? { [Symbol.toStringTag]: 'Set', [Symbol.iterator]: () => { throw new TypeError('not iterable'); } }
          : tokens),
    pathname,
  };
  const files = {
    checkOutTarget: (outPath, force) => {
      trail.push({ port: 'checkOutTarget', outPath, force: force === true });
      if (scenario === 'template-out-refused-async') return rejectLater('OUT_EXISTS', `--out: ${outPath} already exists.`);
      return scenario === 'template-async' ? later(3, () => undefined) : undefined;
    },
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
      if (scenario === 'template-write-refused-async') return rejectLater('IO_ERROR', 'the volume refused the write');
      // Installed a hundred turns later: a run that reported before awaiting it would answer with nothing written.
      if (scenario === 'template-async') return later(100, () => { written[outPath] = text; });
      written[outPath] = text;
      return undefined;
    },
  };

  // An answer as plain data, the same in either realm: an error (the cause a full-diagnostics answer keeps) as its message and its own fields.
  const plain = (value) => JSON.parse(JSON.stringify(value, (key, v) => (v && typeof v === 'object' && Object.prototype.toString.call(v) === '[object Error]'
    ? { ...v, message: v.message } : v)));
  return { input, ports: { environment, files }, trail, written, record: (answer) => JSON.stringify({ answer: plain(answer), trail, written }) };
}

/** The memory world on Node, over the transport module the engine itself loads. */
function settingsWorld(scenario, mark) {
  return settingsWorldOver(require('../../../../../../plugins/model-apps/engine/features/solution/settings-transport.js'), scenario, mark);
}

const SCENARIOS = Object.freeze([
  'template', 'template-warned', 'template-offline', 'template-async', 'import', 'import-resent', 'import-pac', 'import-lost', 'import-refused', 'import-bad-settings',
  'template-out-refused-async', 'template-write-refused-async', 'import-tokens-null', 'import-empty', 'template-empty', 'template-both',
  'import-tokens-proxy', 'import-tokens-lookalike', 'import-blank', 'template-blank-out', 'template-blank-env',
]);

module.exports = { settingsWorld, settingsWorldOver, SCENARIOS };
