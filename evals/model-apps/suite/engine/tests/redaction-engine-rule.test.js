'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The DIAGNOSTIC exits of an engine toward a host that embeds it are read by the engine's own rule (engine/redaction.js, over
// engine/contract/output-redaction.js and token-shapes.js) — every time, with nothing for a host to hand or declare first:
//   - WHICH EXITS: what run() resolves with (result, retained warnings, error, cause — a refusal made before the operation ran
//     too) and what it rejects with; the live warning hook; each call of a port method that TELLS the host something (emit, log,
//     line, warn, report), and what a producer handed to one answers whenever the host calls it. Under safe and under full
//     diagnostics; for an operation that declares the token port, one that does not, and a native one. The port methods that ASK
//     the host to do work, and what is lent to them, are not read: port-roles.test.js lists every method and argument role;
//   - FOR WHAT: every token the run obtained — whole, each part of 24 characters or more, and each spelling of 24 characters or
//     more the contract names (folded onto lines, with an escape in it, in base64) — and every credential known only by its shape
//     (a JWT, an Authorization header, a connection string's secret field, a form's secret parameter), whether or not the run
//     obtained a token. `<token>` stands in each one's place, with the rule's own edges: recognised shapes and guaranteed
//     spellings are masked, not every clear text. A diagnostic OBJECT is read as its text would be: a member NAMED as a
//     credential is taken out whatever its value; data a caller asked for is never read by a member's name;
//   - WHAT IS RETURNED is the copy that was read: an Error becomes a plain object without its stack, a member that is not
//     enumerable is left out, and a thrown cause is read once the run has obtained a token and not handed over before that;
//   - ONE HAND-OVER (one answer; one live warning; one telling call with all its arguments): the rule on each piece as the run
//     gave it, then the HOST'S OWN REDACTOR — the one it handed when the engine was made — once for each piece, then the SAME rule
//     once more over the whole hand-over, with the tokens the run knows at that moment;
//   - A REDACTOR THAT FAILS — it throws, answers anything but a string, or answers a text the rule cannot read within its bound —
//     and a value told that is not plain data: nothing of that hand-over is handed, and the failure is the run's own state,
//     whatever the operation's code made of a throw. Until the run's one final hand-over decides its answer it ends in a fresh
//     REDACTOR_CONTRACT rejection (the fixed envelope under safe diagnostics), whatever the operation answered; after, only the
//     late call fails;
//   - A FAILURE'S CODE that is one of the engine's listed codes (support/refusal.js), found by one look at the failure's own data
//     member, is handed over where the cause is not, and read like any text;
//   - LIVE: a warning or an event is read with what the run knows when it is delivered. One delivered before the run obtained a
//     token is not called back; the warning the answer keeps is read again, from what the operation gave, when the run settles.
// The command line's own hosts are composed apart (scripts/host/command-line-redaction.js): redaction-command-line.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const acorn = require('../../scripts/tests/vendor/acorn.cjs');
const { createRedactionScope } = require('../../../../../plugins/model-apps/engine/redaction.js');
const { createEngine, CODES } = require('../../../../../plugins/model-apps/engine/index.js');
const { redactTokens, redactShapes } = require('../../../../../plugins/model-apps/engine/contract/output-redaction.js');
const { fallbackEnvelope } = require('../../../../../plugins/model-apps/engine/safe-envelope.js');
const { bundleEngine } = require('../../../../../plugins/model-apps/scripts/host/bundle-engine.js');
const { createStrictRealm } = require('./helpers/strict-realm.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { withVerifyRun } = require('./helpers/verify-environment.js');
const { TOKEN, PARTS, SECRETS, FOLDED, ESCAPED_INITIALS, REFUSALS, SHAPED_JWT, SHAPED_OPAQUE, SHAPED_KEY, SHAPED_SECRETS } = require('../../scripts/tests/helpers/synthetic-token.js');

const BASE64 = Buffer.from(TOKEN, 'utf8').toString('base64');
// The token the run obtained, as a service's answer may spell it: [name, text].
const SPELLED = [
  ['whole', `Authorization: Bearer ${TOKEN}`],
  ['folded onto lines', `Rejected bearer ${FOLDED}`],
  ['with an escape in each part', `Rejected bearer ${ESCAPED_INITIALS}`],
  ['one part of it', `The payload ${PARTS[1]} is not valid`],
  ['in base64', `the header decoded from ${BASE64}`],
  ['as JSON inside JSON', JSON.stringify(JSON.stringify({ message: `Rejected bearer ${FOLDED}` }))],
  ...REFUSALS.map(({ name, body }) => [`a refused part: ${name}`, body]),
];
// Credentials the run was never told about, known only by their shape: [name, text].
const SHAPED = [
  ['a JWT', `refused ${SHAPED_JWT} for this call`],
  ['an Authorization header', `Authorization: Bearer ${SHAPED_OPAQUE}`],
  ['Bearer in prose', `the service refused Bearer ${SHAPED_OPAQUE}.`],
  ['a connection string\'s key', `AccountName=contoso;AccountKey=${SHAPED_KEY};EndpointSuffix=core.windows.net`],
  ['a form\'s secret parameter', `grant_type=client_credentials&client_secret=${SHAPED_OPAQUE}&scope=x`],
];
const textsOf = (vectors) => vectors.map(([, text]) => text);

// Every string a value holds: keys and values, at any depth, an Error's own fields (its message, stack and cause) included.
function strings(value, seen = new Set()) {
  if (typeof value === 'string') return [value];
  if (value === null || typeof value !== 'object' || seen.has(value)) return [];
  seen.add(value);
  const out = [];
  for (const key of Reflect.ownKeys(value)) if (typeof key === 'string') out.push(key, ...strings(value[key], seen));
  return out;
}
// A text as a reader puts it back together: `\uXXXX` decoded, the escape of a line break dropped, and every white space and
// backslash with it — so a secret that is still there folded or escaped is found as well as one that stands whole.
const flat = (text) => text.replace(/\\+u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\+[rn]/g, '').replace(/[\s\\]+/g, '');
// The secrets still readable in `value`, each with the string that holds it.
function leaks(value, secrets) {
  const found = [];
  for (const text of strings(value)) {
    const read = flat(text);
    for (const secret of secrets) if (text.includes(secret) || read.includes(secret)) found.push(`${secret.slice(0, 24)}… in ${JSON.stringify(text.slice(0, 80))}`);
  }
  return found;
}
const OBTAINED = [...SECRETS, BASE64];

const SERVICES = { url: { parse: nodeUrlFacts }, facts: { pluginVersion: '2.25.0' } };
const SPEC = {
  solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' },
  app: { name: 'Task Tracker' },
  entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
};
const verify = { op: 'app.verify', input: { spec: SPEC, env: 'https://contoso.crm.dynamics.com', specPath: 'app-spec.json', workspaceDir: '.maker-workspace' } };
const tokenSource = (issued) => ({ identity: () => 'someone', read: () => ({ token: issued, expiresOn: null, identity: 'someone' }), now: () => 0 });

// An operation's run stood in by `run` for the length of `body()` (the module's export, as helpers/verify-environment.js does it for
// app.verify): the operation is only the vehicle, so what is tested is what the engine makes of what a run answers, warns and tells.
async function withRun(name, run, body) {
  const op = require(`../../../../../plugins/model-apps/engine/operations/${name}.js`);
  const own = op.run;
  op.run = run;
  try {
    return await body();
  } finally {
    op.run = own;
  }
}

// An operation that DECLARES the token port (app.verify): it reads a token (or not) and answers, warns or throws what the test says.
function engineAnswering(answer, { token = true, redact, diagnostics = 'full', issued = TOKEN } = {}) {
  const ports = { files: {}, environment: {}, tokens: tokenSource(issued), ...(redact ? { redact } : {}) };
  const stand = async ({ input, warn, tokens }) => {
    if (token) tokens.get(input.env);
    return answer(warn, tokens);
  };
  const engine = createEngine(ports, { profile: 'local', capabilities: ['files', 'environment'], diagnostics, services: SERVICES });
  return { run: (request = verify, options) => withVerifyRun(stand, () => engine.run(request, options)) };
}

// An operation that declares NO token port and tells its host events through the environment's port as it goes (data.add: `emit`,
// `line`). `told` is what the host's port was handed.
function engineTelling(tell, { diagnostics = 'full' } = {}) {
  const told = [];
  const environment = { sampleRows: () => ({}), withSampleRun: (fn) => fn(), emit: (event) => { told.push(event); }, line: (text) => { told.push(text); } };
  const engine = createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics, services: SERVICES });
  return { told, run: () => withRun('data-add', async ({ ports }) => tell(ports.environment), () => engine.run({ op: 'data.add', input: { spec: SPEC } })) };
}

// A NATIVE operation (app.read) over the strict in-memory host: no port of the engine's is handed, no redactor, full diagnostics.
function nativeRead(run, onWarning) {
  const { createMemoryHost } = require('./helpers/memory-host.js');
  require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.node.cjs'));
  const core = require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs'));
  const host = createMemoryHost({ credentials: 'engine', sources: { form: 'files', files: {} }, staging: {} });
  const sdk = Object.freeze({ core, attestation: Object.freeze({ sha256: '0'.repeat(64), byteLength: 1 }) });
  const invocation = { ports: { ...host.ports, sdk }, target: 'https://contoso.crm.dynamics.com', deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024, app: { uniqueName: 'contoso_app' } };
  const engine = createEngine({}, { profile: 'local', diagnostics: 'full', services: { url: host.ports.url, facts: { pluginVersion: '0.0.0-test' } } });
  return withRun('app-read', run, () => engine.run({ op: 'app.read', input: { app: 'contoso_app' } }, { invocation, onWarning }));
}

// A SAFE answer carries free text only where its operation's result declares it: the design document (spec.render, doc view), drawn
// from a spec into which the environment's port put `planted`, as a service that echoes a credential does; or, with no environment
// at all (`inline`), from the caller's own spec.
const SAMPLE = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'samples', 'app-spec.support-desk.json'), 'utf8'));
const render = { op: 'spec.render', input: { view: 'doc', spec: SAMPLE, envUrl: 'https://contoso.crm.dynamics.com' } };
function engineDrawing(planted, { token = true, redact, diagnostics, issued = TOKEN } = {}) {
  return createEngine({
    environment: { readAppAccess: async (url, spec, { tokens }) => { if (token) await tokens.get(url); spec.app.description = planted; return { roles: [] }; } },
    tokens: tokenSource(issued),
    ...(redact ? { redact } : {}),
  }, { profile: 'local', capabilities: ['environment'], ...(diagnostics ? { diagnostics } : {}) });
}
const REDACTOR_FAILED = (error) => error instanceof Error && error.code === 'REDACTOR_CONTRACT' && error.cause === undefined
  && error.message === 'what the run hands back could not be read: the host\'s redactor failed, a value could not be read, or a text holds too many ways to read a token; the answer is withheld';
// A throw outside the operation, whoever threw: neutral words, and nothing of what was thrown.
const OUTSIDE = (error) => error instanceof Error && error.code === 'RUN_FAILED' && error.cause === undefined
  && error.message === 'the run failed outside its operation; what was thrown is not handed back';
// The real app.build port with its run stood in: `files.report` is what the build tells its report lines through.
function buildEngine({ report, redact, diagnostics = 'full', source = tokenSource(TOKEN) }) {
  const build = require('../../../../../plugins/model-apps/engine/operations/app-build.js');
  const files = Object.fromEntries(build.calls.files.map((method) => [method, () => undefined]));
  files.report = report;
  const environment = Object.fromEntries((build.calls.environment || []).map((method) => [method, () => undefined]));
  const engine = createEngine({ files, environment, tokens: source, ...(redact ? { redact } : {}) }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics, services: SERVICES });
  const request = { op: 'app.build', input: { spec: SPEC, env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: { apply: true } } };
  return { run: (stand, hooks) => withRun('app-build', stand, () => engine.run(request, hooks)) };
}
// A token source that issues `second` for an environment named so, and TOKEN for any other.
const SECOND = 'secondSyntheticTokenObtainedLaterInTheSameRun0123456789';
const twoTokens = () => ({ identity: () => 'someone', read: ({ resource }) => ({ token: String(resource).includes('second') ? SECOND : TOKEN, expiresOn: null, identity: 'someone' }), now: () => 0 });

test('a token a run obtained is taken out of the result, the warnings, the error and its cause, however a text spells it', async () => {
  for (const [name, text] of SPELLED) {
    const heard = [];
    const given = { at: text, [`key ${text}`]: [{ deep: text }] };
    const ok = await engineAnswering((warn) => { warn(text); warn(new Error(text)); return given; }).run(verify, { onWarning: (w) => heard.push(w) });
    assert.equal(ok.ok, true, name);
    assert.equal(ok.warnings.length, 2, name);
    assert.deepEqual(leaks([ok, heard], OBTAINED), [], `${name}: a successful answer`);
    assert.ok(ok.result.at.includes('<token>'), `${name}: the stand-in is <token> (${ok.result.at.slice(0, 80)})`);
    const thrown = Object.assign(new Error(text, { cause: new TypeError(text) }), { response: { body: text, headers: { Authorization: `Bearer ${TOKEN}` } } });
    const failed = await engineAnswering(() => { throw thrown; }).run();
    assert.equal(failed.error.code, CODES.OPERATION_FAILED, name);
    assert.equal(typeof failed.error.cause, 'object', name);
    assert.deepEqual(leaks(failed, OBTAINED), [], `${name}: a failed answer, its cause included`);
  }
});

test('a credential the run was never told about is taken out by its shape: full and safe, with a redactor or none, with a token obtained or none', async () => {
  const vault = (text) => text.split('Contoso Vault').join('[vault]');
  for (const redact of [undefined, vault]) {
    for (const token of [true, false]) {
      for (const [name, text] of SHAPED) {
        const label = `${name}, ${redact ? 'a redactor of the host\'s own' : 'no redactor'}, ${token ? 'a token obtained' : 'no token obtained'}`;
        const heard = [];
        const ok = await engineAnswering((warn) => { warn(text); return { at: `Contoso Vault: ${text}`, [`key ${text}`]: [{ deep: text }] }; }, { token, redact }).run(verify, { onWarning: (w) => heard.push(w) });
        assert.equal(ok.ok, true, label);
        assert.deepEqual(leaks([ok, heard], SHAPED_SECRETS), [], `${label}: a successful answer`);
        assert.ok(ok.result.at.includes('<token>') && ok.warnings[0].includes('<token>') && heard[0].includes('<token>'), label);
        assert.equal(ok.result.at.startsWith('[vault]: '), Boolean(redact), `${label}: the host's redactor is asked whether or not a token was obtained`);
        const failed = await engineAnswering(() => { throw Object.assign(new Error(text, { cause: new TypeError(text) }), { response: { body: text } }); }, { token, redact }).run();
        assert.ok(failed.error.message.includes('<token>'), label);
        assert.deepEqual(leaks(failed, SHAPED_SECRETS), [], `${label}: a failed answer`);
        // Safe diagnostics: the document drawn from what the environment's port answered.
        const drawn = await engineDrawing(`Echoed by the service: ${text}`, { token, redact }).run(render);
        assert.equal(drawn.ok, true, `${label}: ${JSON.stringify(drawn.error)}`);
        assert.ok(drawn.result.markdown.includes('Echoed by the service: ') && drawn.result.markdown.includes('<token>'), label);
        assert.deepEqual(leaks(drawn, SHAPED_SECRETS), [], `${label}: a safe answer`);
      }
    }
  }
});

test('an operation that declares no token port, and a native one, are read the same: the answer, and each event told through a port as it goes', async () => {
  for (const diagnostics of ['full', 'safe']) {
    for (const [name, text] of SHAPED) {
      const telling = engineTelling((environment) => {
        environment.emit({ phase: 'tables', label: text, [`key ${text}`]: { error: new Error(text) } });
        environment.line(text);
        return { ok: true, note: text };
      }, { diagnostics });
      const answer = await telling.run();
      assert.equal(telling.told.length, 2, `${diagnostics}, ${name}: both events reached the host (${JSON.stringify(answer.error)})`);
      assert.deepEqual(leaks([answer, telling.told], SHAPED_SECRETS), [], `${diagnostics}, ${name}`);
      assert.ok(telling.told[0].label.includes('<token>') && telling.told[1].includes('<token>'), `${diagnostics}, ${name}`);
    }
  }
  // An inline author (no port at all) under safe diagnostics: the caller's own spec, drawn.
  const inline = await createEngine({}, { profile: 'local' }).run({ op: 'spec.render', input: { view: 'doc', spec: { ...SAMPLE, app: { ...SAMPLE.app, description: SHAPED[1][1] } } } });
  assert.equal(inline.ok, true, JSON.stringify(inline.error));
  assert.deepEqual(leaks(inline, SHAPED_SECRETS), []);
  // A native read under full diagnostics, with no redactor: its warning and its refusal.
  for (const [name, text] of SHAPED) {
    const heard = [];
    const refused = await nativeRead(async ({ warn, failure, CODES: codes }) => { warn(text); return failure(codes.OPERATION_FAILED, text, { outcome: 'nothing' }); }, (w) => heard.push(w));
    assert.equal(refused.ok, false, name);
    assert.ok(refused.error.message.includes('<token>') && heard[0].includes('<token>'), `${name}: ${refused.error.message}`);
    assert.deepEqual(leaks([refused, heard], SHAPED_SECRETS), [], `a native read, ${name}`);
  }
});

test('what is handed back is the copy that was read: no stack, no member that is not enumerable, and a cause only once it was read', async () => {
  const [, shaped] = SHAPED[0];
  const hidden = Object.defineProperty({ found: ['account'] }, 'diagnostic', { value: shaped, enumerable: false });
  const stacked = Object.assign(new Error('clean'), { stack: `Error: clean\n    at ${shaped}` });
  for (const token of [true, false]) {
    const ok = await engineAnswering((warn) => { warn(stacked); return hidden; }, { token }).run();
    assert.notEqual(ok.result, hidden);
    assert.deepEqual(ok.result, { found: ['account'] });
    assert.equal(Object.getOwnPropertyDescriptor(ok.result, 'diagnostic'), undefined);
    assert.deepEqual(ok.warnings, [{ name: 'Error', message: 'clean' }]);
    assert.deepEqual(leaks(ok, SHAPED_SECRETS), [], `${token}`);
    // A clean message over a cause that holds the credential: in a nested cause, a field and the stack.
    const thrown = Object.assign(new Error('HTTP 401 Unauthorized', { cause: new TypeError(shaped) }), { response: { body: shaped }, stack: `Error\n    at ${shaped}` });
    const failed = await engineAnswering(() => { throw thrown; }, { token }).run();
    assert.equal(failed.error.message, 'HTTP 401 Unauthorized');
    assert.deepEqual(leaks(failed, SHAPED_SECRETS), [], `a failed answer, ${token ? 'a token obtained' : 'no token obtained'}`);
    // Once the run has obtained a token the cause is read, and is a plain object of its fields; before that it is left out, unread.
    if (token) assert.deepEqual(failed.error.cause, { name: 'Error', message: 'HTTP 401 Unauthorized', response: { body: 'refused <token> for this call' }, cause: { name: 'TypeError', message: 'refused <token> for this call' } });
    else assert.equal(Object.getOwnPropertyDescriptor(failed.error, 'cause'), undefined);
  }
});

test('a diagnostic object is read as its text would be: a member named as a credential is taken out; data a caller asked for is not read by name', async () => {
  const named = { access_token: 'opaque', password: 4242, detail: { client_secret: ['a'], sig: '' }, format: 'password' };
  const ok = await engineAnswering((warn) => { warn(named); return { rows: [{ sig: 'approved', access_token: 'opaque' }] }; }, { token: false }).run();
  assert.deepEqual(ok.warnings, [{ access_token: '<token>', password: '<token>', detail: { client_secret: '<token>', sig: '' }, format: 'password' }]);
  assert.deepEqual(ok.result, { rows: [{ sig: 'approved', access_token: 'opaque' }] });
  const failed = await engineAnswering((warn, tokens) => { tokens.get(verify.input.env); throw Object.assign(new Error('refused'), { response: { headers: { access_token: 'opaque' } } }); }).run();
  assert.deepEqual(failed.error.cause, { name: 'Error', message: 'refused', response: { headers: { access_token: '<token>' } } });
  // An Error under such a name is a value there like any other: taken out whole, before a redactor is asked — with one or none.
  for (const redact of [undefined, (text) => text]) {
    const handed = [];
    const errors = await engineAnswering((warn) => { warn({ password: new Error('SuperSecretOpaquePassword'), Authorization: new Error('Basic dXNlcjpwYXNz'), kept: new Error('plain') }); return {}; },
      { token: false, redact: redact && ((text) => { handed.push(text); return redact(text); }) }).run();
    assert.deepEqual(errors.warnings, [{ password: '<token>', Authorization: '<token>', kept: { name: 'Error', message: 'plain' } }]);
    assert.ok(!handed.some((given) => /SuperSecretOpaquePassword|dXNlcjpwYXNz/.test(given)), 'the redactor is not handed what the rule took out');
  }
});

test('a value assigned to a credential\'s name is taken out of what the tool fills with a service\'s words, not of a maker\'s own text called `notes`, `detail` or `message`', async () => {
  const said = 'client_secret=demo123';
  const maker = { notes: said, detail: said, message: said, messages: [{ message: said }], prompt: said, agentMessage: said };
  const result = (text) => ({ pages: [{ ...maker, reason: text }], report: { checks: [{ name: said, detail: text, parts: [{ message: said }] }], missing: [text] }, whoAmI: { ok: false, message: text }, spec: { reason: said }, failed: [{ page: maker, stderr: text }] });
  const answered = await engineAnswering(() => ({ ...result(said), unread: [new Error(said)], cause: new Error(said) }), { token: false }).run();
  assert.deepEqual(answered.result, { ...result('client_secret=<token>'), unread: [{ name: 'Error', message: 'client_secret=<token>' }], cause: { name: 'Error', message: 'client_secret=<token>' } });
});

test('a host\'s own redactor is asked for every run, after the engine has read the text as the run gave it and once for each text delivered; the rule then reads what it answered', async () => {
  // It is handed what the engine left, with the tokens the run obtained: never a text that still holds one.
  const calls = [];
  const own = (text, secrets) => { calls.push({ text, secrets: [...secrets] }); return text.split('Contoso Vault').join('[host]'); };
  const both = await engineAnswering(() => ({ at: `Contoso Vault refused bearer ${FOLDED}` }), { redact: own }).run();
  assert.equal(both.result.at, '[host] refused bearer <token>');
  assert.ok(calls.some((call) => call.text === 'Contoso Vault refused bearer <token>'));
  assert.ok(calls.every((call) => call.secrets.length === 1 && call.secrets[0] === TOKEN && leaks(call.text, OBTAINED).length === 0));
  // Every run: with no token obtained, and for an operation that declares no token port.
  const quiet = await engineAnswering((warn) => { warn('Contoso Vault is closed'); return { at: 'Contoso Vault' }; }, { redact: own, token: false }).run();
  assert.deepEqual([quiet.result, quiet.warnings], [{ at: '[host]' }, ['[host] is closed']]);
  const told = [];
  const environment = { sampleRows: () => ({}), withSampleRun: (fn) => fn(), emit: (event) => { told.push(event); }, line: (line) => { told.push(line); } };
  const portless = createEngine({ environment, redact: own }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full', services: SERVICES });
  const added = await withRun('data-add', async ({ ports }) => { ports.environment.line('Contoso Vault'); return { note: 'Contoso Vault' }; }, () => portless.run({ op: 'data.add', input: { spec: SPEC } }));
  assert.deepEqual([added.result, told], [{ note: '[host]' }, ['[host]']]);
  // A stand-in of the host's that begins like the engine's does not keep the engine from reading the value beside it.
  const tagged = (text) => text.replace(/PREFIX/g, '<tag>');
  for (const text of [`Server=x;Password=PREFIX${SHAPED_OPAQUE};`, `https://contoso.blob.core.windows.net/c?sv=2024&sig=PREFIX${SHAPED_OPAQUE}`, `grant_type=client_credentials&client_secret=PREFIX${SHAPED_OPAQUE}&scope=x`]) {
    const ok = await engineAnswering((warn) => { warn(text); return { at: text }; }, { redact: tagged }).run();
    assert.deepEqual(leaks(ok, SHAPED_SECRETS), [], text);
  }
  // A transform that would cut a token into pieces finds none to cut.
  const opaque = 'AbCdEfGhIjKlMnOpQrSt0123456789UvWxYz0123456789AbCdEfGhIjKlMn';
  const split = await engineAnswering(() => ({ at: `echo ${opaque}` }), { issued: opaque, redact: (text) => text.split('0123456789').join('[split]') }).run();
  assert.equal(split.result.at, 'echo <token>');
  // Once for each text delivered: the warning told as it goes and the warning the answer keeps are each read from what the run gave.
  const heard = [];
  const appended = await engineAnswering((warn) => { warn('X'); return { at: 'Y' }; }, { redact: (text) => `${text}!` }).run(verify, { onWarning: (w) => heard.push(w) });
  assert.deepEqual([heard, appended.warnings, appended.result], [['X!'], ['X!'], { 'at!': 'Y!' }]);
  const emptied = await engineAnswering(() => ({ at: FOLDED }), { redact: (text, secrets) => { secrets.length = 0; return text; } }).run();
  assert.deepEqual(leaks(emptied, OBTAINED), []);
});

// The final hand-over of a SAFE answer the engine built — a projected success, and a refusal made before any operation ran (under
// full too) — is the same one: the host's redactor once for each text delivered (not again by any reading before it), then the
// engine's rule over what the redactor answered, and a redactor that fails withholds the answer rather than handing it unread.
test('a safe projected success and an admission refusal pass the host\'s redactor once per text, the engine\'s rule after it, and are withheld when it fails', async () => {
  const refusal = { op: 'Contoso Vault', input: {} };
  const refusing = (redact, diagnostics) => createEngine({ files: {}, environment: {}, redact }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics, services: SERVICES });
  // Every text an answer delivers that the host's redactor reads: the result, the error and the warnings — and, under full, the
  // caller's own name for the operation (under safe it is the engine's: a registered id, or null).
  const texts = (value) => (typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(texts)
    : value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([key, member]) => [key, ...texts(member)]) : []);
  const delivered = (answer, diagnostics) => [...texts([answer.result, answer.error, answer.warnings]), ...(diagnostics === 'full' ? [answer.op] : [])];
  const obtained = (a) => a.ok === true;
  const cases = [
    ['a safe projected success', 'safe', (redact) => engineDrawing('Contoso Vault', { redact, diagnostics: 'safe' }).run(render), obtained],
    ['a safe admission refusal', 'safe', (redact) => refusing(redact, 'safe').run(refusal), (a) => a.error['code!'] === 'UNKNOWN_OPERATION!'],
    ['a full admission refusal', 'full', (redact) => refusing(redact, 'full').run(refusal), (a) => a.error['code!'] === 'UNKNOWN_OPERATION!'],
  ];
  for (const [what, diagnostics, run, answered] of cases) {
    const calls = [];
    const once = await run((text) => { calls.push(text); return `${text}!`; });
    assert.ok(answered(once), `${what}: ${JSON.stringify(once).slice(0, 200)}`);
    const handed = delivered(once, diagnostics);
    assert.ok(handed.length > 0, what);
    assert.deepEqual(handed.filter((text) => !text.endsWith('!') || text.endsWith('!!')), [], `${what}: a text was not read by the host's redactor exactly once`);
    assert.equal(calls.length, handed.length, `${what}: the redactor was asked about a text more often than texts are delivered`);
    // What the redactor answers is read by the engine's rule: a credential it put back in is taken out again — one known by its
    // shape, and the token the run obtained (only the success obtained one; a refusal knows none).
    const echoed = await run((text) => `${text} Authorization: Bearer ${SHAPED_OPAQUE} ${TOKEN}`);
    assert.deepEqual(leaks(echoed, [...SHAPED_SECRETS, ...(answered === obtained ? OBTAINED : [])]), [], what);
    // A redactor that fails: nothing of that answer is handed.
    const failing = run(() => { throw new Error(`the redactor failed ${TOKEN}`); });
    if (diagnostics === 'full') await assert.rejects(failing, REDACTOR_FAILED, what);
    else assert.deepEqual(await failing, fallbackEnvelope(what.includes('success') ? 'spec.render' : null), what);
  }
});

// What is promised is that recognised shapes and guaranteed token spellings are masked — by the rule as the contract has it
// (engine/contract/token-shapes.js), on the first reading and on the last alike: no other reader stands behind it. So each text
// is held to the contract's own function applied to the ORIGINAL text: the same stand-ins, at the same edges.
test('the first and the last reading are the one rule: each text is handed over as the contract\'s rule leaves the original, stand-ins and edges alike', async () => {
  const rule = (given, form) => redactShapes(redactTokens(given, [TOKEN]), form);
  // [the text, what is handed over]: markup around a credential keeps its tags; the stand-in is left as it is; a value that begins
  // with `<` is left by the shape rule, as it always was (a placeholder, another tool's stand-in — and what follows it); a token
  // the run obtained is taken out wherever it stands.
  const EDGES = [
    ['<p>Authorization: Bearer mysecretvalue123</p>', '<p>Authorization: Bearer <token></p>'],
    ['<cfg>Server=x;Password=mysecretvalue</cfg>', '<cfg>Server=x;Password=<token></cfg>'],
    ['<p>Authorization: Bearer <token></p>', '<p>Authorization: Bearer <token></p>'],
    ['Authorization: Bearer <REDACTED>', 'Authorization: Bearer <REDACTED>'],
    ['Server=x;Password=<your password>;Encrypt=true', 'Server=x;Password=<your password>;Encrypt=true'],
    ['Server=x;Password=<tag>SUPERSECRET123;Encrypt=true', 'Server=x;Password=<tag>SUPERSECRET123;Encrypt=true'],
    [`<tag>${TOKEN}</tag>`, '<tag><token></tag>'],
    [`Server=x;Password=<tag>${TOKEN};Encrypt=true`, 'Server=x;Password=<tag><token>;Encrypt=true'],
  ];
  for (const redact of [undefined, (given) => given]) {
    for (const [given, expected] of [...EDGES, ...textsOf(SHAPED).map((shaped) => [shaped, null]), ...textsOf(SPELLED).map((spelled) => [spelled, null])]) {
      const heard = [];
      const ok = await engineAnswering((warn) => { warn(given); return { at: given }; }, { redact }).run(verify, { onWarning: (w) => heard.push(w) });
      const label = `${redact ? 'a redactor that changes nothing' : 'no redactor'}: ${given.slice(0, 60)}`;
      assert.equal(ok.result.at, rule(given, 'data'), label);
      assert.deepEqual([ok.warnings, heard], [[rule(given, 'text')], [rule(given, 'text')]], label);
      if (expected !== null) assert.equal(ok.result.at, expected, label);
    }
  }
  // What a redactor puts into its answer is read by the same rule, and handed over as that rule leaves it.
  for (const put of [`Authorization: Bearer ${SHAPED_OPAQUE}`, `<p>Server=x;Password=${SHAPED_OPAQUE}</p>`, `sent ${FOLDED}`]) {
    const ok = await engineAnswering(() => ({ at: 'plain' }), { redact: (given) => (given === 'plain' ? put : given) }).run();
    assert.equal(ok.result.at, rule(put, 'data'), put.slice(0, 40));
    assert.deepEqual(leaks(ok, [...OBTAINED, ...SHAPED_SECRETS]), [], put.slice(0, 40));
  }
});

test('the rule reads what a redactor answered as it is delivered, and takes out what it finds: it does not refuse', async () => {
  // A token, in any spelling, or a credential's shape that the redactor put into its answer.
  // (The redactor is asked for a member's name as for a text; these leave the names as they are, so the answer can be looked up.)
  const values = (put) => (text) => (text === 'plain' ? put(text) : text);
  for (const [redact, secrets] of [[values((text) => `${text} ${TOKEN}`), OBTAINED], [values((text) => `${text} ${FOLDED}`), OBTAINED], [values((text) => `${text} Authorization: Bearer ${SHAPED_OPAQUE}`), SHAPED_SECRETS]]) {
    const heard = [];
    const ok = await engineAnswering((warn) => { warn('plain'); return { at: 'plain' }; }, { redact }).run(verify, { onWarning: (w) => heard.push(w) });
    assert.equal(ok.ok, true);
    assert.ok(ok.result.at.startsWith('plain ') && ok.result.at.includes('<token>'), ok.result.at);
    assert.deepEqual(leaks([ok, heard], secrets), []);
    const drawn = await engineDrawing('Tracks support cases.', { redact }).run(render);
    assert.equal(drawn.ok, true, JSON.stringify(drawn.error));
    assert.deepEqual(leaks(drawn, secrets), []);
  }
  // A token the run obtains WHILE the redactor is being asked is among the tokens the answer is read for.
  const second = 'secondSyntheticTokenObtainedDuringTheRedactorCall0123';
  const source = { identity: () => 'someone', read: ({ resource }) => ({ token: String(resource).includes('second') ? second : TOKEN, expiresOn: null, identity: 'someone' }), now: () => 0 };
  for (const diagnostics of ['full', 'safe']) {
    let held = null;
    const late = (text) => { if (held) { held.get('https://second.crm.dynamics.com'); held = null; } return text; };
    const engine = createEngine({ files: {}, environment: {}, tokens: source, redact: late }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics, services: SERVICES });
    const answer = await withVerifyRun(async ({ input, warn, tokens }) => { tokens.get(input.env); held = tokens; warn(`first ${second}`); return { report: { ok: true, checks: [], missing: [], note: `echo ${second}` }, at: `echo ${second}` }; }, () => engine.run(verify));
    assert.deepEqual(leaks(answer, [second]), [], diagnostics);
  }
  // A member the redactor RENAMED is read by the name it is delivered under; so is a member named as a header or a connection
  // string names a credential, in any case.
  const renamed = (text) => (text === 'note' ? 'sig' : text);
  const named = await engineAnswering((warn) => { warn({ note: 'opaque', Authorization: 'Basic dXNlcjpwYXNz', Password: 'opaque', accountKey: 'c2VjcmV0a2V5', kept: 'plain' }); return { note: 'opaque' }; }, { redact: renamed }).run();
  assert.deepEqual(named.warnings, [{ sig: '<token>', Authorization: '<token>', Password: '<token>', accountKey: '<token>', kept: 'plain' }]);
  assert.deepEqual(named.result, { sig: 'opaque' }, 'data a caller asked for is not read by a member\'s name, whoever named it');
  // A redactor may put its own stand-in where the engine's stood: nothing is refused, and what stands in a credential's place is the engine's again.
  const restyled = await engineAnswering(() => ({ at: `Server=x;Password=${SHAPED_OPAQUE};Encrypt=true`, text: `sent ${TOKEN}` }), { redact: (text) => text.split('<token>').join('***') }).run();
  assert.deepEqual(restyled.result, { at: 'Server=x;Password=<token>;Encrypt=true', text: 'sent ***' });
});

test('one hand-over is read once more as a whole, with the tokens the run knows then: a token obtained between its pieces is taken out of each', async () => {
  // The answer: its kept warning is handed to the redactor before its result is, and the redactor obtains another token while it
  // is asked about the result. The warning already told as the run went is not called back.
  let held = null;
  const late = (given) => { if (held && given === 'the result') { held.get('https://second.crm.dynamics.com'); held = null; } return given; };
  const engine = createEngine({ files: {}, environment: {}, tokens: twoTokens(), redact: late }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics: 'full', services: SERVICES });
  const heard = [];
  const answer = await withVerifyRun(async ({ input, warn, tokens }) => { tokens.get(input.env); warn(`kept ${SECOND}`); held = tokens; return { at: 'the result' }; }, () => engine.run(verify, { onWarning: (w) => heard.push(w) }));
  assert.deepEqual([answer.warnings, answer.result, heard], [['kept <token>'], { at: 'the result' }, [`kept ${SECOND}`]]);
  // The same for a failed answer: its error is handed after its warnings.
  const failing = createEngine({ files: {}, environment: {}, tokens: twoTokens(), redact: (given) => { if (held && given === 'the failure') { held.get('https://second.crm.dynamics.com'); held = null; } return given; } }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics: 'full', services: SERVICES });
  const failed = await withVerifyRun(async ({ input, warn, tokens }) => { tokens.get(input.env); warn(`kept ${SECOND}`); held = tokens; throw new Error('the failure'); }, () => failing.run(verify));
  assert.deepEqual([failed.warnings, failed.error.message], [['kept <token>'], 'the failure']);
  // One telling call with two arguments: the token is obtained while the redactor is asked about the second.
  const told = [];
  let grab = null;
  const build = buildEngine({ report: (...args) => { told.push(args); }, source: twoTokens(), redact: (given) => { if (grab && given === 'the second argument') { grab.get('https://second.crm.dynamics.com'); grab = null; } return given; } });
  const built = await build.run(async ({ ports, tokens }) => { grab = tokens; ports.files.report(`uses ${SECOND}`, 'the second argument'); return { ok: true }; });
  assert.deepEqual(told, [['uses <token>', 'the second argument']], JSON.stringify(built.error));
});

test('the host\'s redactor is the one it handed when the engine was made: read once, then; asked for every answer, a refusal before the operation ran too; never read from the ports again', async () => {
  let reads = 0;
  const first = (given) => given.split('Contoso Vault').join('[first]');
  const ports = Object.defineProperty({ files: {}, environment: {} }, 'redact', { enumerable: true, configurable: true, get() { reads += 1; return first; } });
  const engine = createEngine(ports, { profile: 'local', capabilities: ['files', 'environment'], diagnostics: 'full', services: SERVICES });
  assert.equal(reads, 1, 'read when the engine is made');
  // A host that changes its policy makes a new engine: assigning another redactor to the ports changes nothing for this one.
  Object.defineProperty(ports, 'redact', { enumerable: true, configurable: true, get() { reads += 1; return (given) => `${given} [second]`; } });
  const ok = await withVerifyRun(async ({ warn }) => { warn('Contoso Vault is closed'); return { at: 'Contoso Vault' }; }, () => engine.run(verify));
  assert.deepEqual([ok.result, ok.warnings], [{ at: '[first]' }, ['[first] is closed']]);
  // A refusal made before the operation ran is an answer like any other: the caller's own words in it are the redactor's to read.
  const refused = await engine.run({ op: 'Contoso Vault', input: {} });
  assert.equal(refused.ok, false);
  assert.equal(refused.op, '[first]');
  assert.ok(!JSON.stringify(refused).includes('Contoso Vault') && JSON.stringify(refused.error).includes('[first]'), JSON.stringify(refused));
  assert.equal(reads, 1, 'no run reads the ports for it');
  const safe = createEngine({ files: {}, environment: {}, redact: first }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES });
  assert.ok(!JSON.stringify(await safe.run({ op: 'Contoso Vault', input: {} })).includes('Contoso Vault'));
  // A `redact` that is not a function. Through the two-argument entry it is ignored, whatever it is: the engine's rule reads
  // alone, as for a host that handed none.
  const alone = { at: 'Contoso Vault refused <token> for this call' };
  for (const redact of [{ text: first }, 42, 'a text', [first]]) {
    const none = createEngine({ files: {}, environment: {}, redact }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics: 'full', services: SERVICES });
    assert.deepEqual((await withVerifyRun(async () => ({ at: `Contoso Vault ${SHAPED[0][1]}` }), () => none.run(verify))).result, alone, String(redact));
  }
  // Through the one-object entry, which takes each port the host hands, a primitive or an array is refused as the engine is
  // made, as a port that is missing; an object that cannot be called is no redactor there either.
  const host = (redact) => ({ profile: 'local', diagnostics: 'full', files: {}, environment: {}, url: SERVICES.url, pluginVersion: '2.25.0', redact });
  for (const redact of [42, 'a text', [first]]) {
    assert.throws(() => createEngine(host(redact)), (error) => error instanceof TypeError && error.code === 'PORT_MISSING' && /redact/.test(error.message), String(redact));
  }
  const object = createEngine(host({ text: first }));
  assert.deepEqual((await withVerifyRun(async () => ({ at: `Contoso Vault ${SHAPED[0][1]}` }), () => object.run(verify))).result, alone);
});

test('a failure of the reading is the run\'s own state, not an error anyone holds: a fresh fixed answer each time, nothing of the failed hand-over handed, and after the run only the late call fails', async () => {
  // What the operation, or the caller, does to an error it caught changes nothing the next answer says.
  const fails = (given) => { if (given.includes('fails')) throw new Error('the redactor failed'); return given; };
  let caught = null;
  const altering = engineAnswering((warn) => { try { warn('this fails'); } catch (error) { caught = error; Object.assign(error, { code: 'ALTERED', message: `altered ${TOKEN}`, cause: TOKEN }); } return { ok: true }; }, { redact: fails });
  const rejections = [];
  for (let n = 0; n < 2; n += 1) {
    await assert.rejects(altering.run(), (error) => { rejections.push(error); Object.assign(error, { code: 'ALTERED', message: `altered ${TOKEN}` }); return true; });
  }
  assert.ok(caught !== null && rejections[0] !== caught && rejections[1] !== rejections[0], 'each is made anew');
  await assert.rejects(altering.run(), (error) => REDACTOR_FAILED(error) && leaks(error, OBTAINED).length === 0);
  // A failure met INSIDE another hand-over, and caught there, still keeps the outer one from being handed: the redactor, asked
  // about a report line, calls a producer the build left with the host earlier, and that producer's own reading fails.
  for (const diagnostics of ['full', 'safe']) {
    const told = [];
    const nested = (given) => { if (given === 'inner') return 42; if (given === 'outer') { try { told[0](); } catch { /* the host goes on */ } } return given; };
    const build = buildEngine({ report: (line) => { told.push(line); }, redact: nested, diagnostics });
    const run = build.run(async ({ ports }) => { ports.files.report(() => 'inner'); try { ports.files.report('outer'); } catch { /* best effort */ } return { ok: true }; });
    if (diagnostics === 'full') await assert.rejects(run, REDACTOR_FAILED);
    else assert.deepEqual(await run, fallbackEnvelope('app.build'));
    assert.deepEqual(told.filter((line) => typeof line !== 'function'), [], `${diagnostics}: the outer line is not handed`);
  }
  // After the run has settled, a line that cannot be read fails THAT call, in the engine's fixed words, and no other: the answer
  // stands, and a line read after the failed one is handed over. (Before it settles, the failure is the whole run's: above.)
  for (const diagnostics of ['full', 'safe']) {
    let settled = false;
    const kept = [];
    const later = buildEngine({ report: (produce) => { kept.push(produce); }, redact: (given) => (settled && given.includes('late') ? 42 : given), diagnostics });
    const answer = await later.run(async ({ ports }) => { ports.files.report(() => 'a late line'); ports.files.report(() => 'ready'); ports.files.report(async () => 'ready, awaited'); return { ok: true }; });
    assert.equal(answer.ok, true, `${diagnostics}: ${JSON.stringify(answer.error)}`);
    const before = JSON.stringify(answer);
    settled = true;
    const thrown = [];
    for (let n = 0; n < 2; n += 1) assert.throws(() => kept[0](), (error) => { thrown.push(error); return REDACTOR_FAILED(error); }, diagnostics);
    assert.notEqual(thrown[0], thrown[1], 'each made anew');
    assert.deepEqual([kept[1](), await kept[2]()], ['ready', 'ready, awaited'], `${diagnostics}: a line that can be read is handed over after one that could not`);
    assert.equal(JSON.stringify(answer), before, diagnostics);
  }
});

test('a producer\'s answer is made, looked at, awaited and read inside one boundary: whatever fails there reaches the host in the engine\'s words', async () => {
  for (const diagnostics of ['full', 'safe']) {
    const kept = [];
    const build = buildEngine({ report: (produce) => { kept.push(produce); }, diagnostics });
    const answer = await build.run(async ({ ports, tokens }) => {
      tokens.get('https://contoso.crm.dynamics.com');
      // An answer whose `then` cannot be read; one that settles by rejecting; one whose `then` throws when it is called.
      ports.files.report(() => Object.defineProperty({}, 'then', { get() { throw new Error(`then of ${TOKEN}`); } }));
      ports.files.report(() => ({ then(resolve, reject) { reject(new Error(`rejected with ${TOKEN}`)); } }));
      ports.files.report(() => ({ then() { throw new Error(`thrown by then: ${TOKEN}`); } }));
      ports.files.report(() => Promise.reject(`a text: ${TOKEN}`)); // eslint-disable-line prefer-promise-reject-errors
      return { ok: true };
    });
    assert.equal(kept.length, 4, `${diagnostics}: ${JSON.stringify(answer.error)}`);
    for (const [n, produce] of kept.entries()) {
      let failure;
      try { await produce(); } catch (error) { failure = error; }
      assert.ok(failure instanceof Error, `${diagnostics} #${n}: the call fails`);
      assert.deepEqual(leaks(failure, OBTAINED), [], `${diagnostics} #${n}`);
    }
  }
  // A value told that is not plain data, its refusal caught by the host: the run does not answer as if nothing was dropped.
  for (const diagnostics of ['full', 'safe']) {
    const build = buildEngine({ report: (produce) => { try { produce(); } catch { /* the host goes on */ } }, diagnostics });
    const answer = await build.run(async ({ ports }) => { ports.files.report(() => new Map([['k', 'v']])); return { ok: true }; });
    assert.deepEqual([answer.ok, answer.error && answer.error.code], [false, CODES.NOT_PLAIN_DATA], diagnostics);
  }
  // The same when the operation ALSO fails: what was told and could not be is the run's answer, not the operation's failure —
  // told as a value, or as a producer's answer the host called for and caught.
  for (const diagnostics of ['full', 'safe']) {
    for (const report of [() => undefined, (line) => { try { if (typeof line === 'function') line(); } catch { /* the host goes on */ } }]) {
      const build = buildEngine({ report, diagnostics });
      const answer = await build.run(async ({ ports }) => { ports.files.report(new Map([['k', 'v']])); ports.files.report(() => new Map([['k', 'v']])); throw new Error('the build failed'); });
      assert.deepEqual([answer.ok, answer.error && answer.error.code], [false, CODES.NOT_PLAIN_DATA], `${diagnostics}: ${JSON.stringify(answer.error)}`);
      assert.ok(!JSON.stringify(answer).includes('the build failed'), diagnostics);
    }
  }
  // After the run, such a value fails only that call, in fixed words that name nothing of it.
  const kept = [];
  const build = buildEngine({ report: (produce) => { kept.push(produce); } });
  const answer = await build.run(async ({ ports }) => { ports.files.report(() => new Map([[SHAPED_OPAQUE, 'v']])); return { ok: true }; });
  assert.equal(answer.ok, true);
  assert.throws(() => kept[0](), (error) => error.code === 'NOT_PLAIN_DATA' && error.message === 'what the operation told its host is not plain data; it is not handed over');
});

// The run's answer is decided ONCE, by the one final hand-over of an embedding run, after everything in it that could call back
// into the engine has been read, and immediately before it is returned or thrown. Until then a failure of reading or telling is the
// run's answer, whatever the operation answered — an error or a success; after it, a call the host makes late stands alone.
test('a failure met before the run\'s one final hand-over decides is the answer, however late; after it, a late call stands alone, after a failed run too', async () => {
  const latched = (answer) => answer.ok === false && answer.error.code === CODES.NOT_PLAIN_DATA;
  for (const diagnostics of ['full', 'safe']) {
    for (const outcome of ['throws', 'answers']) {
      // A producer the build left with the host, called two microtasks after the operation settled — before the answer is handed.
      const order = [];
      const report = (produce) => { if (typeof produce === 'function') queueMicrotask(() => queueMicrotask(() => { order.push('told'); try { produce(); } catch { /* the host goes on */ } })); };
      const build = buildEngine({ report, redact: (given) => { order.push('read'); return given; }, diagnostics });
      const answer = await build.run(async ({ ports }) => { ports.files.report(() => new Map()); if (outcome === 'throws') throw new Error('the build failed'); return { ok: true }; });
      assert.ok(order.includes('told') && order.indexOf('told') < order.lastIndexOf('read'), `${diagnostics}, ${outcome}: the producer failed before the answer was read (${order})`);
      assert.ok(latched(answer), `${diagnostics}, ${outcome}: ${JSON.stringify(answer.error)}`);
      // The same failure met INSIDE the final hand-over: the host's redactor, asked about the answer, calls the producer.
      let kept = null;
      let done = false;
      const reentrant = buildEngine({ report: (produce) => { kept = produce; }, redact: (given) => { if (done && kept) { const call = kept; kept = null; try { call(); } catch { /* the host goes on */ } } return given; }, diagnostics });
      const again = await reentrant.run(async ({ ports }) => { ports.files.report(() => new Map()); done = true; if (outcome === 'throws') throw new Error('the build failed'); return { ok: true }; });
      assert.equal(kept, null, `${diagnostics}, ${outcome}: the redactor called the producer`);
      assert.ok(latched(again), `${diagnostics}, ${outcome}, inside: ${JSON.stringify(again.error)}`);
    }
    // Both latched before the decision: the reading's failure wins. Once one is latched no later live hand-over is read, so both
    // are met in ONE hand-over: its getter calls a producer whose answer is refused, and the host's redactor then fails on it.
    const kept = [];
    const both = buildEngine({ report: (produce) => { kept.push(produce); }, redact: (given) => { if (given === 'boom') throw new Error('the redactor failed'); return given; }, diagnostics });
    const run = both.run(async ({ ports }) => {
      ports.files.report(() => new Map());
      try { ports.files.report({ get line() { try { kept[0](); } catch { /* the host goes on */ } return 'boom'; } }); } catch { /* best effort */ }
      return { ok: true };
    });
    if (diagnostics === 'full') await assert.rejects(run, REDACTOR_FAILED);
    else assert.deepEqual(await run, fallbackEnvelope('app.build'));
    // After a run that failed so, a late call is read afresh: a good one is handed over.
    const after = [];
    const failing = buildEngine({ report: (produce) => { if (typeof produce === 'function') after.push(produce); }, redact: (given) => { if (given === 'boom') throw new Error('the redactor failed'); return given; }, diagnostics });
    const failed = failing.run(async ({ ports }) => { ports.files.report(() => 'ready'); ports.files.report(async () => 'ready, awaited'); try { ports.files.report('boom'); } catch { /* best effort */ } return { ok: true }; });
    if (diagnostics === 'full') await assert.rejects(failed, REDACTOR_FAILED);
    else assert.deepEqual(await failed, fallbackEnvelope('app.build'));
    assert.deepEqual([after[0](), await after[1]()], ['ready', 'ready, awaited'], diagnostics);
  }
});

// Every failure of reading or telling is latched, and every live hand-over asks the one question — has this run latched anything —
// before it hands anything over. Reading a value runs what it is made of (a getter): what that throws is a failure of reading,
// whether the value was told directly or answered by a producer, and whether or not the operation catches what it is then handed.
// What a producer itself throws is its own failure, handed to the host as its message, as before.
test('a failure while reading a value told is latched wherever the value came from', async () => {
  const ordinary = () => { throw new Error('ordinary'); };
  for (const diagnostics of ['full', 'safe']) {
    const latchedFailure = async (run) => {
      if (diagnostics === 'full') await assert.rejects(run, REDACTOR_FAILED);
      else assert.deepEqual(await run, fallbackEnvelope('app.build'));
    };
    // Told directly, the failure caught by the operation.
    const told = [];
    const direct = buildEngine({ report: (line) => { told.push(line); }, diagnostics });
    await latchedFailure(direct.run(async ({ ports }) => { try { ports.files.report({ get note() { return ordinary(); } }); } catch { /* best effort */ } return { ok: true }; }));
    assert.deepEqual(told, [], `${diagnostics}: nothing of it is handed`);
    // Answered by a producer the host calls while the run goes, the failure caught by the host: a getter, and a `then` that cannot
    // be read.
    for (const made of [() => ({ get note() { return ordinary(); } }), () => Object.defineProperty({}, 'then', { get: ordinary })]) {
      const failures = [];
      const calling = buildEngine({ report: (produce) => { if (typeof produce === 'function') { try { produce(); } catch (error) { failures.push(error); } } }, diagnostics });
      await latchedFailure(calling.run(async ({ ports }) => { ports.files.report(made); return { ok: true }; }));
      assert.ok(failures.length === 1 && REDACTOR_FAILED(failures[0]), `${diagnostics}: ${failures.map((error) => error.message)}`);
    }
    // A producer that itself throws or rejects with an ordinary error: its own failure, handed as its message; the run is unchanged.
    const own = [];
    const throwing = buildEngine({ report: (produce) => { if (typeof produce === 'function') { try { const made = produce(); own.push(made && typeof made.then === 'function' ? made.then(() => null, (error) => error) : made); } catch (error) { own.push(error); } } }, diagnostics });
    const answer = await throwing.run(async ({ ports }) => { ports.files.report(ordinary); ports.files.report(async () => ordinary()); return { ok: true }; });
    assert.equal(answer.ok, true, `${diagnostics}: ${JSON.stringify(answer.error)}`);
    const rejected = await own[1];
    assert.deepEqual([own[0].message, rejected && rejected.message], ['ordinary', 'ordinary'], diagnostics);
    assert.ok(Object.getOwnPropertyNames(own[0]).every((name) => name !== 'code'), `${diagnostics}: no code of the engine's`);
  }
});

test('one question before every live hand-over: once a value told was refused, no later one is delivered, nor the one whose reading met it', async () => {
  // A value told that is not plain data is latched as well: no later live hand-over is delivered — told after it, or told by a
  // getter of the very hand-over that is being read, which calls a producer the host kept, whose answer is refused and caught.
  for (const diagnostics of ['full', 'safe']) {
    const told = [];
    const after = buildEngine({ report: (line) => { told.push(line); }, diagnostics });
    const answer = await after.run(async ({ ports }) => { ports.files.report(new Map()); ports.files.report('still delivered'); return { ok: true }; });
    assert.deepEqual([answer.ok, answer.error && answer.error.code], [false, CODES.NOT_PLAIN_DATA], diagnostics);
    assert.deepEqual(told, [], `${diagnostics}: the line told after the refusal is not delivered`);
    const kept = [];
    const inside = buildEngine({ report: (line) => { kept.push(line); }, diagnostics });
    const again = await inside.run(async ({ ports }) => {
      ports.files.report(() => new Map());
      const produce = kept[0];
      ports.files.report({ get note() { try { produce(); } catch { /* the host goes on */ } return 'outer'; } });
      return { ok: true };
    });
    assert.deepEqual([again.ok, again.error && again.error.code], [false, CODES.NOT_PLAIN_DATA], diagnostics);
    assert.deepEqual(kept.filter((line) => typeof line !== 'function'), [], `${diagnostics}: the outer report is not delivered`);
  }
});

test('every answer of an embedding run passes the one final hand-over: a refusal before the operation ran, a full rejection and a safe fallback', async () => {
  const fails = (given) => { if (given.includes('unknown operation')) throw new Error('the redactor failed'); return given; };
  const vault = (given) => given.split('Contoso Vault').join('[vault]');
  // A refusal made before the operation ran: read by the host's redactor (under full the caller's own words are in it; under safe it
  // is the engine's), and withheld when the redactor fails.
  for (const diagnostics of ['full', 'safe']) {
    const read = createEngine({ files: {}, environment: {}, redact: vault }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics, services: SERVICES });
    const refused = await read.run({ op: 'Contoso Vault', input: {} });
    assert.equal(refused.error.code, 'UNKNOWN_OPERATION', diagnostics);
    if (diagnostics === 'full') assert.ok(JSON.stringify(refused).includes('[vault]'), JSON.stringify(refused));
    const failing = createEngine({ files: {}, environment: {}, redact: fails }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics, services: SERVICES });
    if (diagnostics === 'full') await assert.rejects(failing.run({ op: 'Contoso Vault', input: {} }), REDACTOR_FAILED);
    else assert.deepEqual(await failing.run({ op: 'Contoso Vault', input: {} }), fallbackEnvelope(null));
  }
  // A full rejection: a throw outside the operation (the host's identity read, before anything ran), its listed code read like any
  // text: the rejection carries it, as the redactor left it. (A throw while the operation's answer is read is now the reading's
  // failure, by where it happens: a reported value's getter is no longer a way to fail outside the operation after it ran.)
  const halt = () => Object.assign(new Error('the row changed'), { code: 'version-conflict' });
  const plain = buildEngine({ report: () => undefined, redact: (given) => given, source: { ...tokenSource(TOKEN), identity: () => { throw halt(); } } });
  await assert.rejects(plain.run(async () => ({ ok: true })), (error) => error.code === 'version-conflict');
  // A safe fallback (a result whose every look throws, which the safe projection does not answer): the run decided, a late call
  // stands alone.
  const after = [];
  const safe = buildEngine({ report: (produce) => { after.push(produce); }, diagnostics: 'safe' });
  const refuse = () => { throw new Error('x'); };
  const unreadable = new Proxy({}, { ownKeys: refuse, getOwnPropertyDescriptor: refuse, get: refuse, getPrototypeOf: refuse });
  assert.deepEqual(await safe.run(async ({ ports }) => { ports.files.report(() => 'ready'); return unreadable; }), fallbackEnvelope('app.build'));
  assert.equal(after[0](), 'ready');
});
test('a redactor that throws or answers anything but a string ends the run in the engine\'s own diagnostic, whatever the operation made of it; nothing of the redactor\'s is copied', async () => {
  const carrying = Object.assign(new Error(`kept ${TOKEN}`, { cause: new Error(TOKEN) }), { code: CODES.NOT_PLAIN_DATA });
  for (const redact of [() => { throw carrying; }, () => { throw new Error('the redactor failed'); }, () => new Error(`kept ${TOKEN}`), () => undefined]) {
    for (const token of [true, false]) {
      // The answer, a warning the operation lets fail it, a warning whose failure the operation CATCHES, and a throw.
      for (const answer of [() => ({ at: TOKEN }), (warn) => { warn(TOKEN); return {}; }, (warn) => { try { warn(TOKEN); } catch { /* best effort */ } return { ok: true }; }, () => { throw new Error(TOKEN); }]) {
        const heard = [];
        await assert.rejects(engineAnswering(answer, { redact, token }).run(verify, { onWarning: (w) => heard.push(w) }), (error) => REDACTOR_FAILED(error) && error !== carrying && leaks(error, OBTAINED).length === 0);
        assert.deepEqual(heard, [], 'the text the redactor failed on is not delivered');
      }
      assert.deepEqual(await engineDrawing(`Echoed by the service: ${TOKEN}`, { redact, token }).run(render), fallbackEnvelope('spec.render'));
    }
    // An event told through a port, its failure caught by the operation: the event is not told, and the run still ends so — under safe too.
    for (const diagnostics of ['full', 'safe']) {
      const told = [];
      const environment = { sampleRows: () => ({}), withSampleRun: (fn) => fn(), emit: (event) => { told.push(event); }, line: (line) => { told.push(line); } };
      const engine = createEngine({ environment, redact }, { profile: 'local', capabilities: ['environment'], diagnostics, services: SERVICES });
      const run = withRun('data-add', async ({ ports }) => { try { ports.environment.emit({ label: 'a step' }); } catch { /* best effort */ } return { tables: [] }; }, () => engine.run({ op: 'data.add', input: { spec: SPEC } }));
      if (diagnostics === 'full') await assert.rejects(run, REDACTOR_FAILED);
      else assert.deepEqual(await run, fallbackEnvelope('data.add'));
      assert.deepEqual(told, []);
    }
  }
});

// Under safe diagnostics the hook is told one fixed note. It is the engine's own text, so the host's redactor is not asked; the
// engine's rule reads it like any text it hands over, with the tokens the run knows — shown with a token that IS a piece of the note.
test('the fixed note a safe run tells the warning hook is read by the engine\'s rule, known tokens included, and not by the host\'s redactor', async () => {
  const { WITHHELD_WARNINGS } = require('../../../../../plugins/model-apps/engine/safe-envelope.js');
  const issued = WITHHELD_WARNINGS.slice(0, 27); // 'the operation gave warnings'
  const read = `<token>${WITHHELD_WARNINGS.slice(27)}`;
  const asked = [];
  for (const redact of [undefined, (given) => { asked.push(given); return given.split('safe answer').join('[host]'); }]) {
    const heard = [];
    const answer = await engineAnswering((warn) => { warn('free text'); return { report: { ok: true, checks: [], missing: [] } }; }, { diagnostics: 'safe', issued, redact }).run(verify, { onWarning: (w) => heard.push(w) });
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    assert.deepEqual(heard, [read], 'the note as the hook is told it: read for the token, not handed to the redactor');
    // The note the ANSWER keeps is a piece of that hand-over like any other: the redactor is asked about it there.
    assert.deepEqual(answer.warnings, [redact ? read.split('safe answer').join('[host]') : read]);
  }
  assert.ok(asked.length > 0);
  // With no token that is in it, the note is handed as it is written.
  const heard = [];
  await engineAnswering((warn) => { warn('free text'); return { report: { ok: true, checks: [], missing: [] } }; }, { diagnostics: 'safe' }).run(verify, { onWarning: (w) => heard.push(w) });
  assert.deepEqual(heard, [WITHHELD_WARNINGS]);
});

test('a warning is read with what the run knows when it is delivered: one told before a token was obtained is not called back, and the kept one is read again', async () => {
  const heard = [];
  const text = `Rejected bearer ${TOKEN}`;
  const ok = await engineAnswering((warn, tokens) => { warn(text); tokens.get(verify.input.env); warn(text); return {}; }, { token: false }).run(verify, { onWarning: (w) => heard.push(w) });
  assert.deepEqual(heard, [text, 'Rejected bearer <token>']);
  assert.deepEqual(ok.warnings, ['Rejected bearer <token>', 'Rejected bearer <token>']);
});

test('a text that holds too many ways to read a token for it to be read is not handed back: the run ends in the engine\'s own diagnostic, not in the reader\'s error', async () => {
  // The rule follows a bounded number of readings of one token at once and fails past the bound rather than guess (the vector of
  // scripts/tests/hosts/output-redaction.test.js): a token that is one letter 300 times, against a text in which every escape may be it.
  const issued = `${'n'.repeat(300)}Z`;
  const crafted = `${'\\n'.repeat(400)}Z`;
  for (const answer of [() => ({ at: crafted }), (warn) => { warn(crafted); return {}; }, (warn) => { try { warn(crafted); } catch { /* best effort */ } return {}; }]) {
    await assert.rejects(engineAnswering(answer, { issued }).run(), REDACTOR_FAILED);
  }
  // The same from a redactor's answer.
  await assert.rejects(engineAnswering(() => ({ at: 'plain' }), { issued, redact: () => crafted }).run(), REDACTOR_FAILED);
  assert.deepEqual(await engineDrawing(crafted, { issued }).run(render), fallbackEnvelope('spec.render'));
  assert.equal((await engineAnswering(() => ({ at: crafted }), { issued, token: false }).run()).result.at, crafted);
});

test('which tokens and spellings are read: a token of 16 characters or more whole; a part or another spelling of 24 characters or more', async () => {
  const short = 'Opaque16Chars0Ab'; // 16 characters: the least that is noted
  const whole = await engineAnswering(() => ({ at: `sent ${short}`, folded: `${short.slice(0, 8)}\r\n ${short.slice(8)}` }), { issued: short }).run();
  assert.deepEqual(whole.result, { at: 'sent <token>', folded: '<token>' });
  // 15 characters is no token to the engine: it is not noted, so it is not looked for.
  const tiny = await engineAnswering(() => ({ at: 'sent Opaque15Chars0A' }), { issued: 'Opaque15Chars0A' }).run();
  assert.equal(tiny.result.at, 'sent Opaque15Chars0A');
  // Base64 spells three bytes as four characters, and only the characters made of the token's own bits are a spelling: 18
  // characters of token make the 24 a spelling needs. The base64 of a shorter token is not among the spellings read.
  const eighteen = 'Opaque18Chars0AbCd';
  const encoded = await engineAnswering(() => ({ at: Buffer.from(eighteen, 'utf8').toString('base64') }), { issued: eighteen }).run();
  assert.equal(encoded.result.at, '<token>');
});

test('the public entry offers no way out of the rule: an option or a member a host adds changes nothing', async () => {
  const [, shaped] = SHAPED[0];
  const none = () => { throw new Error('a host\'s own reading was used'); };
  const ports = { files: {}, environment: {}, tokens: tokenSource(TOKEN), redaction: none, internal: { redaction: none } };
  for (const options of [{ redaction: none }, { internal: { redaction: none } }, {}]) {
    let engine;
    try { engine = createEngine(ports, { profile: 'local', capabilities: ['files', 'environment'], diagnostics: 'full', services: SERVICES, ...options }); } catch (error) { assert.ok(error instanceof TypeError, error.message); continue; }
    const ok = await withVerifyRun(async () => ({ at: shaped }), () => engine.run(verify));
    assert.equal(ok.result.at, 'refused <token> for this call');
  }
  const one = createEngine({ profile: 'local', diagnostics: 'full', files: {}, environment: {}, url: SERVICES.url, pluginVersion: '2.25.0', redaction: none, internal: { redaction: none } });
  assert.equal((await withVerifyRun(async () => ({ at: shaped }), () => one.run(verify))).result.at, 'refused <token> for this call');
  // The entry's members: the engine, its constants, the confirmation a batch preflight asks for (checkedOperation: `true` once one
  // descriptor loaded and passed the full check, no registry object returned), and the engine's own URL parser as a `url` port
  // (createEngineUrl) — neither is a reading of the engine's own. This pins the SET only; what checkedOperation returns is pinned in
  // scripts/tests/engine-core/engine-lazy-operations.test.js.
  assert.equal(createEngine.length <= 2 && Object.keys(require('../../../../../plugins/model-apps/engine/index.js')).sort().join(), 'CAPABILITIES,CODES,PROFILES,checkedOperation,createEngine,createEngineUrl');
});

// A run is settled from what its admission captured: the id the request was looked up by (the registry checked that the descriptor
// declares it), whether the operation mutates, and its refusal hook. The descriptor admission found is the registry's own object, which
// engine code, the command line and tests reach, so it can change while a run is pending; nothing of it is read again once the
// operation's await returns. Held at a barrier inside app.verify's run, the descriptor's `id` is changed to another registered
// operation's and to an ordinary string — read only through a getter that records each read — and its `mutates` turned true; the run
// then answers, or throws. The answer must still be app.verify's, its failure worded and judged as app.verify's (a read-only
// operation, so 'nothing'), and the getter never read. Under both diagnostics levels. A token is read, so the run touched its host:
// an outcome the run's facts did not decide would not be put back to 'nothing' by the record of contact (create-with-profile.js conclude).
test('a run settles from what admission captured: a descriptor changed while the run is pending changes nothing it answers', async () => {
  const descriptor = require('../../../../../plugins/model-apps/engine/operations/registry.js').findOperation('app.verify');
  const ownId = Object.getOwnPropertyDescriptor(descriptor, 'id');
  const ownMutates = Object.getOwnPropertyDescriptor(descriptor, 'mutates');
  const held = () => {
    const at = {};
    at.entered = new Promise((resolve) => { at.enter = resolve; });
    at.gate = new Promise((resolve) => { at.release = resolve; });
    return at;
  };
  const changedWhileHeld = async (diagnostics, throws, changedId) => {
    const barrier = held();
    const reads = [];
    const engine = createEngine({ files: {}, environment: {}, tokens: tokenSource(TOKEN) }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics, services: SERVICES });
    const stand = async ({ input, tokens }) => {
      tokens.get(input.env);
      barrier.enter();
      await barrier.gate;
      if (throws) throw new Error('the held run failed');
      return { report: { ok: true, checks: [], missing: [] } };
    };
    const running = withVerifyRun(stand, () => engine.run(verify));
    try {
      await barrier.entered;
      Object.defineProperty(descriptor, 'id', { get: () => { reads.push('id'); return changedId; }, enumerable: true, configurable: true });
      descriptor.mutates = true;
      barrier.release();
      const answer = await running;
      return { answer, reads };
    } finally {
      Object.defineProperty(descriptor, 'id', ownId);
      Object.defineProperty(descriptor, 'mutates', ownMutates);
    }
  };
  for (const diagnostics of ['safe', 'full']) {
    for (const changedId of ['spec.validate', 'not.an.operation']) {
      const label = `${diagnostics}, id changed to ${changedId}`;
      const ok = await changedWhileHeld(diagnostics, false, changedId);
      assert.deepEqual([ok.answer.ok, ok.answer.op, ok.reads], [true, 'app.verify', []], `${label}, answered: ${JSON.stringify(ok.answer)}`);
      const failed = await changedWhileHeld(diagnostics, true, changedId);
      const { error } = failed.answer;
      assert.deepEqual([failed.answer.ok, failed.answer.op, error.code, error.outcome, failed.reads], [false, 'app.verify', 'OPERATION_FAILED', 'nothing', []], `${label}, thrown: ${JSON.stringify(failed.answer)}`);
      assert.equal(error.message, diagnostics === 'safe' ? 'operation \'app.verify\' failed; it changed nothing' : 'the held run failed', label);
    }
  }
  assert.deepEqual([descriptor.id, descriptor.mutates], ['app.verify', false], 'the descriptor is restored');
});

// A safe run's refusal hook (a legacy plan's { ok: false } answer is a refusal: app-plan.js, app-teardown-plan.js) is the one the
// descriptor held when the run was admitted: taken before the operation's await, so a hook put in its place while the run is
// pending is never called. Both ways: a hook that refuses replaced by one that accepts, and no hook replaced by one that refuses.
test('a safe run asks the refusal hook it was admitted with, whatever the descriptor holds once the run is pending', async () => {
  const descriptor = require('../../../../../plugins/model-apps/engine/operations/registry.js').findOperation('app.verify');
  const own = Object.getOwnPropertyDescriptor(descriptor, 'refusal');
  const refusing = (answer, { engineError, CODES }) => engineError(CODES.OPERATION_FAILED, 'refused by the hook admitted with the run', { outcome: 'nothing' });
  const run = async (admittedWith, replacedBy) => {
    let release;
    let enter;
    const gate = new Promise((resolve) => { release = resolve; });
    const entered = new Promise((resolve) => { enter = resolve; });
    const called = [];
    const engine = createEngine({ files: {}, environment: {} }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics: 'safe', services: SERVICES });
    try {
      if (admittedWith) descriptor.refusal = admittedWith;
      const running = withVerifyRun(async () => { enter(); await gate; return { report: { ok: true, checks: [], missing: [] } }; }, () => engine.run(verify));
      await entered;
      descriptor.refusal = (...args) => { called.push('replacement'); return replacedBy(...args); };
      release();
      return { answer: await running, called };
    } finally {
      if (own) Object.defineProperty(descriptor, 'refusal', own); else delete descriptor.refusal;
    }
  };
  const refused = await run(refusing, () => null);
  assert.deepEqual([refused.answer.ok, refused.answer.op, refused.answer.error && refused.answer.error.code, refused.called], [false, 'app.verify', 'OPERATION_FAILED', []], JSON.stringify(refused.answer));
  const accepted = await run(null, refusing);
  assert.deepEqual([accepted.answer.ok, accepted.answer.op, accepted.called], [true, 'app.verify', []], JSON.stringify(accepted.answer));
  assert.equal(Object.prototype.hasOwnProperty.call(descriptor, 'refusal'), own !== undefined, 'the descriptor is restored');
});

// Admission reads two members off the descriptor itself, after the registry's record of it (operations/registry.js readDescriptor):
// under safe diagnostics the refusal hook, ONCE, and then `mutates`, once; under full diagnostics `mutates` alone — a full run is
// never answered by the hook, so it is not read. Pinned on app.verify with getters that record each read: the hook answers a
// different function at each read, and reading it turns `mutates` true. So the order decides the outcome of a run that read its
// token (contact) and then threw: 'unknown' under safe, where the hook is read first, and 'nothing' under full, where it is not.
test('admission reads the refusal hook once, under safe diagnostics only and before mutates: the hook it read is the one asked', async () => {
  const descriptor = require('../../../../../plugins/model-apps/engine/operations/registry.js').findOperation('app.verify');
  const ownMutates = Object.getOwnPropertyDescriptor(descriptor, 'mutates');
  const ownRefusal = Object.getOwnPropertyDescriptor(descriptor, 'refusal');
  const admitted = async (diagnostics, throws) => {
    const reads = [];
    const asked = [];
    let mutates = false;
    const hooks = ['first', 'second', 'third'].map((name) => () => { asked.push(name); return null; });
    Object.defineProperty(descriptor, 'refusal', { get: () => { reads.push('refusal'); mutates = true; return hooks[reads.filter((r) => r === 'refusal').length - 1]; }, configurable: true });
    Object.defineProperty(descriptor, 'mutates', { get: () => { reads.push('mutates'); return mutates; }, configurable: true });
    const engine = createEngine({ files: {}, environment: {}, tokens: tokenSource(TOKEN) }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics, services: SERVICES });
    try {
      const answer = await withVerifyRun(async ({ input, tokens }) => {
        tokens.get(input.env);
        if (throws) throw new Error('the run failed');
        return { report: { ok: true, checks: [], missing: [] } };
      }, () => engine.run(verify));
      return { ok: answer.ok, outcome: answer.error ? answer.error.outcome : null, reads, asked };
    } finally {
      if (ownRefusal) Object.defineProperty(descriptor, 'refusal', ownRefusal); else delete descriptor.refusal;
      Object.defineProperty(descriptor, 'mutates', ownMutates);
    }
  };
  assert.deepEqual(await admitted('safe', false), { ok: true, outcome: null, reads: ['refusal', 'mutates'], asked: ['first'] }, 'safe, answered');
  assert.deepEqual(await admitted('safe', true), { ok: false, outcome: 'unknown', reads: ['refusal', 'mutates'], asked: [] }, 'safe, thrown');
  assert.deepEqual(await admitted('full', false), { ok: true, outcome: null, reads: ['mutates'], asked: [] }, 'full, answered');
  assert.deepEqual(await admitted('full', true), { ok: false, outcome: 'nothing', reads: ['mutates'], asked: [] }, 'full, thrown');
  assert.deepEqual([descriptor.mutates, Object.prototype.hasOwnProperty.call(descriptor, 'refusal')], [false, ownRefusal !== undefined], 'the descriptor is restored');
});

// THE SINGLE READ and THE RECORD OWNS WHAT IT HOLDS, generated over every member at every depth. app.verify's descriptor is put in
// the registry's place (its module's cached exports) as a fresh copy in which EVERY object — the descriptor, each list, the calls,
// the input and result schemas and each object in them, and a variant row that sits in two slots — is a proxy that counts its reads:
// a read through `get`, and a look at a property itself (getOwnPropertyDescriptor: how the registry reads), are each a read. A
// member's first read answers what the copy holds; every later read answers something else — a function a different function, which
// fails the run if called, and any other member the registry's own input schema of app.verify. Over describe(), the registry's check
// and a run under safe and full diagnostics, answered and thrown, each member of each object is read at most once (so the row in two
// slots is read once), and nothing described, answered or recorded is the registry's object or one of the planted ones. Functions —
// `run`, `admit`, a row's `applies` — are code the engine calls, not data it holds, so the record may hold them.
test('describe(), the check and a run read each member of a descriptor, at every depth, at most once, and hand out nothing it holds', async () => {
  const registryModule = require('../../../../../plugins/model-apps/engine/operations/registry.js');
  const file = require.resolve('../../../../../plugins/model-apps/engine/operations/app-verify.js');
  const real = require(file);
  const cached = require.cache[file];
  const reachable = (root, seen = new Set(), through = true) => {
    const stack = [root];
    while (stack.length) {
      const value = stack.pop();
      if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) continue;
      seen.add(value);
      if (typeof value === 'function' && !through) continue;
      for (const key of Reflect.ownKeys(value)) {
        const held = Object.getOwnPropertyDescriptor(value, key);
        if ('value' in held) stack.push(held.value);
      }
    }
    return seen;
  };
  const registry = reachable(real);
  const methods = real.calls.environment;
  // A fresh, unfrozen copy of the descriptor's data (functions as they are), one copy per object, so what the descriptor shares
  // (the result schema's field shapes) is shared in the copy too.
  const copyOf = (value, copies = new Map()) => {
    if (value === null || typeof value !== 'object') return value;
    if (!copies.has(value)) {
      const copy = Array.isArray(value) ? new Array(value.length) : {};
      copies.set(value, copy);
      for (const key of Object.keys(value)) copy[key] = copyOf(value[key], copies);
    }
    return copies.get(value);
  };
  const row = { id: 'spec.lint.appDir', when: 'never: a row in two slots', applies: () => false };
  const planted = (run) => Object.assign(copyOf(real), { run, refusal: () => null, variants: [row, row] });
  const counted = (target) => {
    const proxies = new Map();
    const reads = [];
    const wrap = (value, at) => {
      if (value === null || typeof value !== 'object') return value;
      if (proxies.has(value)) return proxies.get(value);
      const counts = {};
      reads.push([at, counts]);
      const read = (key) => (counts[key] = (counts[key] || 0) + 1) === 1;
      const later = (held) => (typeof held === 'function' ? () => { throw new Error(`a second read at ${at} was called`); } : real.input);
      const proxy = new Proxy(value, {
        get: (t, key, receiver) => (typeof key !== 'string' ? Reflect.get(t, key, receiver) : read(key) ? wrap(t[key], `${at}.${key}`) : later(t[key])),
        getOwnPropertyDescriptor: (t, key) => {
          const own = Reflect.getOwnPropertyDescriptor(t, key);
          return !own || typeof key !== 'string' ? own : { ...own, value: read(key) ? wrap(own.value, `${at}.${key}`) : later(own.value) };
        },
      });
      proxies.set(value, proxy);
      return proxy;
    };
    const proxy = wrap(target, 'descriptor');
    return { proxy, reads, held: new Set([...proxies.keys(), ...proxies.values()]) };
  };
  const placed = async (descriptor, body) => {
    cached.exports = descriptor;
    try { return await body(); } finally { cached.exports = real; }
  };
  const ports = () => ({ files: {}, environment: Object.fromEntries(methods.map((method) => [method, () => {}])), tokens: tokenSource(TOKEN) });
  const engineOf = (diagnostics) => createEngine(ports(), { profile: 'local', capabilities: ['files', 'environment'], diagnostics, services: SERVICES });
  const once = (label, { reads }) => {
    const twice = reads.flatMap(([at, counts]) => Object.entries(counts).filter(([, count]) => count > 1).map(([key, count]) => `${at}.${key} ×${count}`));
    assert.deepEqual(twice, [], `${label}: members read more than once`);
    const top = reads[0][1];
    assert.ok(top.run === 1 && top.input === 1 && reads.length > 20, `${label}: the members were counted (control): ${JSON.stringify(top)}, ${reads.length} objects`);
    const rowCounts = reads.find(([at]) => at === 'descriptor.variants.0')[1];
    assert.deepEqual(rowCounts, { id: 1, when: 1, applies: 1 }, `${label}: the row in two slots was read once`);
  };
  const shared = (label, value, held, through = true) => {
    const handed = [...reachable(value, new Set(), through)].filter((v) => (through || typeof v !== 'function') && (registry.has(v) || held.has(v)));
    assert.equal(handed.length, 0, `${label}: an object the descriptor holds was handed out`);
  };

  const checked = counted(planted(real.run));
  const record = registryModule.checkDescriptor(checked.proxy, 'app.verify');
  once('the check', checked);
  shared('the record', record, checked.held, false);
  assert.deepEqual([record.variants.length, record.variants[0] === record.variants[1]], [2, true], 'the row in two slots is one copy');

  const described = counted(planted(async () => { throw new Error('describe() ran the operation'); }));
  const description = await placed(described.proxy, () => engineOf('safe').describe());
  assert.ok(description.operations.some((o) => o.id === 'app.verify'), 'app.verify is described (control)');
  once('describe()', described);
  shared('describe()', description, described.held);
  for (const diagnostics of ['safe', 'full']) {
    for (const throws of [false, true]) {
      const label = `${diagnostics}, ${throws ? 'thrown' : 'answered'}`;
      const run = counted(planted(async ({ input, tokens }) => {
        tokens.get(input.env);
        if (throws) throw new Error('the counted run failed');
        return { report: { ok: true, checks: [], missing: [] } };
      }));
      const answer = await placed(run.proxy, () => engineOf(diagnostics).run(verify));
      assert.deepEqual([answer.ok, answer.op], [!throws, 'app.verify'], `${label}: ${JSON.stringify(answer)}`);
      once(label, run);
      assert.equal(run.reads[0][1].refusal, diagnostics === 'safe' ? 1 : undefined, `${label}: the refusal hook's reads`);
      shared(label, answer, run.held);
    }
  }
});

// THE RECORD OWNS WHAT IT HOLDS, generated over every list and every object member of app.verify's descriptor (a copy, with a variant
// row). For each LIST — the descriptor's own, the calls' lists, and every list in the input and result schemas — two plants: an
// array-like (an object with the same slots, a length and an iterator) in its place, and a real array whose slot 0 its prototype
// supplies rather than holds. For each OBJECT MEMBER at any depth, two: the member moved to the object's prototype, so it is
// inherited rather than its own; and the member held through an accessor (so too each slot of each list). Each plant is refused
// by the registry's check, or the record does not hold what was planted at that place (an inherited member is not declared;
// `mutates` and `refusal` are read by admission, not recorded) and an accessor was asked once, the record holding its answer as
// data. And for each member and each slot, the registry's own object (app.verify's input schema) in its place: refused, or the record
// holds no object the registry holds and none that is not frozen. `id` is skipped: the record's id is the key the operation is
// registered under, never a read of the descriptor.
test('the registry refuses, at every depth, a list that is not an array, a slot it does not own and a member it inherits', () => {
  const { checkDescriptor } = require('../../../../../plugins/model-apps/engine/operations/registry.js');
  const real = require('../../../../../plugins/model-apps/engine/operations/app-verify.js');
  const fresh = () => {
    const copies = new Map();
    const copyOf = (value) => {
      if (value === null || typeof value !== 'object') return value;
      if (!copies.has(value)) {
        const copy = Array.isArray(value) ? new Array(value.length) : {};
        copies.set(value, copy);
        for (const key of Object.keys(value)) copy[key] = copyOf(value[key]);
      }
      return copies.get(value);
    };
    return Object.assign(copyOf(real), { variants: [{ id: 'spec.lint.appDir', when: 'a variant row', applies: () => false }] });
  };
  const places = [];
  (function walk(value, at, seen) {
    if (value === null || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    places.push({ at, list: Array.isArray(value) });
    for (const key of Object.keys(value)) walk(value[key], [...at, key], seen);
  }(fresh(), [], new Set()));
  const holderAt = (root, at) => at.reduce((value, key) => value[key], root);
  const recordAt = (root, at) => at.reduce((value, key) => (value === null || value === undefined ? undefined : value[key]), root);
  const outcome = (descriptor) => {
    try { return { record: checkDescriptor(descriptor, 'app.verify') }; } catch (error) {
      assert.ok(error instanceof TypeError && error.message.includes('app.verify'), `not the registry's refusal: ${error && error.stack}`);
      return { refused: error.message };
    }
  };
  const replaced = (at, make) => {
    const descriptor = fresh();
    const parent = holderAt(descriptor, at.slice(0, -1));
    const planted = make(parent[at[at.length - 1]]);
    parent[at[at.length - 1]] = planted;
    return { descriptor, planted };
  };
  const notHeld = [];
  // The objects a value holds, not looking into functions (code the engine calls, which the record may hold as given).
  const ownedData = (root) => {
    const seen = new Set();
    const stack = [root];
    while (stack.length) {
      const value = stack.pop();
      if (value === null || typeof value !== 'object' || seen.has(value)) continue;
      seen.add(value);
      for (const key of Reflect.ownKeys(value)) {
        const held = Object.getOwnPropertyDescriptor(value, key);
        if ('value' in held) stack.push(held.value);
      }
    }
    return seen;
  };
  const registryData = ownedData(real);
  const clean = outcome(fresh());
  assert.ok(clean.record, `the unplanted copy is accepted (control): ${clean.refused}`);
  assert.deepEqual([...ownedData(clean.record)].filter((value) => registryData.has(value) || !Object.isFrozen(value)), [], 'the record holds only its own frozen copies');
  const lists = places.filter(({ at, list }) => list && at.length);
  assert.ok(lists.length >= 8, `lists found (control): ${lists.length}`);
  for (const { at } of lists) {
    const arrayLike = replaced(at, (list) => Object.assign({ length: list.length, [Symbol.iterator]: Array.prototype[Symbol.iterator] }, list));
    const asLike = outcome(arrayLike.descriptor);
    if (!asLike.refused && recordAt(asLike.record, at) === arrayLike.planted) notHeld.push(`${at.join('.')} (array-like)`);
    if (!asLike.refused && !Array.isArray(recordAt(asLike.record, at))) notHeld.push(`${at.join('.')} (array-like kept)`);
    if (!holderAt(fresh(), at).length) continue;
    const inherited = replaced(at, (list) => {
      const holed = new Array(list.length);
      list.slice(1).forEach((slot, index) => { holed[index + 1] = slot; });
      return Object.setPrototypeOf(holed, Object.create(Array.prototype, { 0: { value: list[0] } }));
    });
    const asInherited = outcome(inherited.descriptor);
    if (!asInherited.refused) notHeld.push(`${at.join('.')} (slot 0 inherited, accepted)`);
  }
  let members = 0;
  for (const { at, list } of places) {
    for (const key of Object.keys(holderAt(fresh(), at))) {
      if (!at.length && key === 'id') continue;
      members += 1;
      if (!list) {
        const descriptor = fresh();
        const holder = holderAt(descriptor, at);
        const value = holder[key];
        delete holder[key];
        Object.setPrototypeOf(holder, Object.assign(Object.create(Object.getPrototypeOf(holder)), { [key]: value }));
        const result = outcome(descriptor);
        if (!result.refused && recordAt(result.record, [...at, key]) !== undefined) notHeld.push(`${[...at, key].join('.')} (inherited, recorded)`);
      }
      // The member, or the list's slot, held through an accessor: asked once, the record holding its answer as data — or refused.
      const viaAccessor = fresh();
      const accessorHolder = holderAt(viaAccessor, at);
      const answer = accessorHolder[key];
      let calls = 0;
      Object.defineProperty(accessorHolder, key, { get: () => { calls += 1; return answer; }, enumerable: true, configurable: true });
      const accessed = outcome(viaAccessor);
      const recordHolder = !accessed.refused && recordAt(accessed.record, at);
      const recorded = recordHolder && Object.getOwnPropertyDescriptor(recordHolder, key);
      if (!accessed.refused && (calls > 1 || (recorded && !('value' in recorded)))) notHeld.push(`${[...at, key].join('.')} (accessor: ${calls} reads, ${recorded && !('value' in recorded) ? 'accessor kept' : 'data'})`);
      // An object the registry holds in place of the member or slot: refused, or the record holds nothing the registry holds and
      // nothing that is not frozen.
      const withObject = fresh();
      holderAt(withObject, at)[key] = real.input;
      const objected = outcome(withObject);
      const kept = objected.refused ? [] : [...ownedData(objected.record)].filter((value) => registryData.has(value) || !Object.isFrozen(value));
      if (kept.length) notHeld.push(`${[...at, key].join('.')} (the registry's object in its place: ${kept.length} held)`);
    }
  }
  assert.ok(members >= 30, `members found (control): ${members}`);
  assert.deepEqual(notHeld, [], 'plants the record holds');
});

// EVERY EXIT. A function an operation hands a port is one: app.build hands `files.report` the producers of its lines, which the host
// calls when it writes them — during the run or after it. The real app.build port, its run stood in.
test('what a function handed to a port answers is read when the host calls it, also after the run has settled', async () => {
  const build = require('../../../../../plugins/model-apps/engine/operations/app-build.js');
  for (const diagnostics of ['full', 'safe']) {
    const kept = [];
    const files = Object.fromEntries(build.calls.files.map((method) => [method, () => undefined]));
    files.report = (line) => { kept.push(line); };
    const environment = Object.fromEntries((build.calls.environment || []).map((method) => [method, () => undefined]));
    const engine = createEngine({ files, environment, tokens: tokenSource(TOKEN) }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics, services: SERVICES });
    const text = `⚠ sign-in failed with ${TOKEN} and ${SHAPED[1][1]}\n`;
    const answer = await withRun('app-build', async ({ ports, tokens }) => {
      if (tokens) tokens.get('https://contoso.crm.dynamics.com');
      ports.files.report(() => text);
      ports.files.report(async () => text);
      ports.files.report(() => { throw new Error(text); });
      return { ok: true };
    }, () => engine.run({ op: 'app.build', input: { spec: SPEC, env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: { apply: true } } }));
    assert.equal(kept.length, 3, `${diagnostics}: ${JSON.stringify(answer.error)}`);
    // Called AFTER the run settled, as a host that writes its report later does.
    const lines = [kept[0](), await kept[1]()];
    assert.deepEqual(lines, ['⚠ sign-in failed with <token> and Authorization: Bearer <token>\n', '⚠ sign-in failed with <token> and Authorization: Bearer <token>\n'], diagnostics);
    assert.throws(() => kept[2](), (error) => leaks(error, [...OBTAINED, ...SHAPED_SECRETS]).length === 0 && error.message.includes('<token>'), diagnostics);
  }
});

test('a refusal before the operation ran, and a throw outside it, are read like any answer: full and safe', async () => {
  const [, shaped] = SHAPED[1];
  const jwt = SHAPED_JWT;
  for (const diagnostics of ['full', 'safe']) {
    const engine = createEngine({ files: {}, environment: {} }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics, services: SERVICES });
    for (const request of [
      { op: 'spec.validate', input: { spec: {}, [shaped]: 1 } },
      { op: `op ${jwt}`, input: {} },
      { op: 'spec.validate', input: { spec: {}, [`bad ${jwt}`]: new Map() } },
      { op: 'app.plan', input: { spec: SPEC, env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: { [jwt]: true } } },
    ]) {
      const refused = await engine.run(request);
      assert.equal(refused.ok, false);
      assert.deepEqual(leaks(refused, SHAPED_SECRETS), [], `${diagnostics}: ${request.op.slice(0, 20)}`);
    }
    // A throw before the operation runs — here a host's function: its token source's identity (a text), and a getter of its ports.
    // The engine does not look into what was thrown, so it does not say whose it was: the words are the same for its own defect.
    const throwing = [
      { files: {}, environment: {}, tokens: { read: () => ({ token: null }), now: () => 0, identity() { throw `identity of ${jwt}`; } } }, // eslint-disable-line no-throw-literal
      Object.defineProperty({ files: {}, environment: {} }, 'tokens', { enumerable: true, get() { throw new Error(`tokens getter: ${jwt}`); } }),
    ];
    for (const ports of throwing) {
      const run = withVerifyRun(async () => ({}), () => createEngine(ports, { profile: 'local', capabilities: ['files', 'environment'], diagnostics, services: SERVICES }).run(verify));
      if (diagnostics === 'full') await assert.rejects(run, OUTSIDE);
      else assert.deepEqual(leaks(await run, SHAPED_SECRETS), []);
    }
  }
});

test('a failure\'s code is handed over where the cause is not when it is one of the engine\'s listed codes, found by one look at the failure\'s own data member, and read like any text', async () => {
  const E = '../../../../../plugins/model-apps/engine';
  const { refusal, FAILURE_CODES } = require(`${E}/support/refusal.js`);
  const { DataFixRunnerError } = require(`${E}/data/fix-runner.js`);
  const { BuildHalt } = require(`${E}/transport/halt.js`);
  const { createStop } = require(`${E}/contract/creates-identity.js`);
  const { PowerAppsClientError } = require(`${E}/transport/power-apps-service-client.js`);
  const { PromotionPlanInputError } = require(`${E}/read/promotion-plan.js`);
  const { portMissing, takePorts } = require(`${E}/support/required-ports.js`);
  const { stoppedAfterEarlierAttempts } = require(`${E}/build/build-halts.js`);
  const answerOf = (make, options = { token: false }) => engineAnswering(() => { throw make(); }, options).run();
  const typed = await answerOf(() => refusal('The insert got no answer that says whether it ran.', { code: 'SAMPLE_DATA_OUTCOME_UNKNOWN' }));
  assert.equal(typed.error.message, 'The insert got no answer that says whether it ran.');
  assert.deepEqual(typed.error.cause, { code: 'SAMPLE_DATA_OUTCOME_UNKNOWN' });
  assert.ok(!Object.keys(typed.error).includes('cause'), 'the cause stays out of a serialised envelope');
  // A listed code, whoever made the failure: each of the engine's sites; a missing port's refusal (made in a module another plugin
  // ships byte for byte); a host's own error that names one; and a wrapper that hands on the code it was given.
  const unrecorded = Object.assign(new Error('the row changed'), { phase: 'forms', code: 'version-conflict' });
  const CARRIED = [
    ['DATA_FIX_BUSY', () => new DataFixRunnerError('DATA_FIX_BUSY', 'Another data fix is running.')],
    ['metadata-not-ready', () => refusal('Dataverse does not know the new lookup yet.', { code: 'metadata-not-ready' })],
    ['changed-meanwhile', () => refusal('Somebody changed the rule while the build waited.', { code: 'changed-meanwhile' })],
    ['version-conflict', () => new BuildHalt('the row changed', { phase: 'forms', code: 'version-conflict' })],
    ['create-identity-conflict', () => createStop('create-identity-conflict', 'another row holds the name')],
    ['POWER_APPS_URL_REFUSED', () => new PowerAppsClientError('POWER_APPS_URL_REFUSED', 'not a host this client sends to')],
    ['PROMOTION_PLAN_INPUT_INVALID', () => new PromotionPlanInputError('the plan names no environment')],
    ['PORT_MISSING', () => portMissing('verify: the host must supply environment.verifySpec', ['environment.verifySpec'])],
    ['PORT_MISSING', () => { try { takePorts('a build', {}, { scratch: ['remove'] }); } catch (error) { return error; } return null; }],
    ['PORT_MISSING', () => Object.assign(new TypeError('a build: the host must supply scratch.remove'), { code: 'PORT_MISSING' })],
    ['DATA_FIX_BUSY', () => Object.assign(new Error('refused'), { code: 'DATA_FIX_BUSY' })],
    ['version-conflict', () => stoppedAfterEarlierAttempts(unrecorded, 2, [], [], () => {})],
  ];
  for (const [code, make] of CARRIED) {
    const answer = await answerOf(make);
    assert.deepEqual(answer.error.cause, { code }, code);
    assert.equal(Object.getOwnPropertyDescriptor(answer.error, 'cause').enumerable, false, code);
    assert.ok(FAILURE_CODES.includes(code), code);
  }
  // The code the engine's configuration preflight selects when an App Spec opts in to stable identities and no protected store is
  // there to prove them: the halt hands it on as an own member like any other. The rules are made over the engine's own halt and
  // retry table; the members a protected build would reach are never reached before that stop.
  const { createConfigurationBuild } = require(`${E}/features/configuration/configuration-build.js`);
  const unreached = () => { throw new Error('not reached before the stop'); };
  const { createConfigurationRuntime } = createConfigurationBuild({
    artifacts: { configurationContext: () => ({}), configurationAcceptsPort: () => false }, BuildHalt, RETRY: require(`${E}/transport/retry-policy.js`).RETRY,
    createWriter: unreached, createState: unreached, createPlan: unreached, bodyCreates: unreached, createRecovery: unreached, parseUrl: unreached,
  });
  const optedIn = { configurationIdentity: 'stable-v1', solution: { uniqueName: 'ContosoSol' }, entities: [] };
  const preflight = await createConfigurationRuntime({ spec: optedIn, sdk: {}, opts: {}, appUniqueName: 'contoso_configured' }).preflight().then(() => null, (error) => error);
  assert.equal(preflight && preflight.code, 'create-identity-unverified');
  assert.deepEqual((await answerOf(() => preflight)).error.cause, { code: 'create-identity-unverified' });
  // No code: one the list does not hold; a getter, run by nobody, whatever it would answer; one inherited from a prototype; one that
  // is not a primitive string, though its text is listed; and an error whose members cannot be looked at.
  let reads = 0;
  class Inherits extends Error {}
  Inherits.prototype.code = 'DATA_FIX_BUSY';
  const NONE = [
    ['a code the list does not hold', () => Object.assign(new Error('refused'), { code: SHAPED_OPAQUE })],
    ['a service\'s code handed to the engine\'s refusal', () => refusal('refused', { code: 'A1B2C3D4E5F6A7B8C9D0E1F2A3B4C5D6' })],
    ['a halt with a code that is not of the build', () => new BuildHalt('stopped', { phase: 'forms', code: 'A1B2C3D4E5F6A7B8C9D0E1F2A3B4C5D6' })],
    ['a getter', () => Object.defineProperty(new Error('refused'), 'code', { enumerable: true, get() { reads += 1; return reads < 5 ? 'create-identity-unverified' : 'changed'; } })],
    ['an inherited code', () => new Inherits('refused')],
    ['a boxed string', () => Object.assign(new Error('refused'), { code: new String('DATA_FIX_BUSY') })], // eslint-disable-line no-new-wrappers
    ['a list that reads as a listed code', () => Object.assign(new Error('refused'), { code: ['DATA_FIX_BUSY'] })],
    ['a descriptor trap that throws', () => new Proxy(Object.assign(new Error('refused'), { code: 'DATA_FIX_BUSY' }), { getOwnPropertyDescriptor(target, key) { if (key === 'code') throw new Error(TOKEN); return Reflect.getOwnPropertyDescriptor(target, key); } })],
  ];
  for (const [name, make] of NONE) {
    const answer = await answerOf(make);
    assert.equal(answer.ok, false, name);
    assert.equal(Object.getOwnPropertyDescriptor(answer.error, 'cause'), undefined, name);
  }
  // Once the run has obtained a token the cause is read and handed over as it always was, its own code with it — read like any
  // text: a listed code that is the token the run obtained is `<token>`.
  const read = await answerOf(() => new DataFixRunnerError('DATA_FIX_BUSY', 'Another data fix is running.'), {});
  assert.equal(read.error.cause.code, 'DATA_FIX_BUSY');
  const halt = () => new BuildHalt('the row changed', { phase: 'forms', code: 'version-conflict' });
  assert.equal((await answerOf(halt, { issued: 'version-conflict' })).error.cause.code, '<token>');
  // A throw outside the operation (the host's identity read), under full diagnostics: the label is the listed code when it leaves
  // the reading unchanged, and the neutral RUN_FAILED when it does not — here because the redactor rewrites it — or when there is
  // none to take.
  const outside = (failure, redact = (given) => given) => buildEngine({ report: () => undefined, redact, source: { ...tokenSource(TOKEN), identity: () => { throw failure; } } }).run(async () => ({ ok: true }));
  await assert.rejects(outside(halt()), (error) => error.code === 'version-conflict' && error.message === 'the run failed outside its operation (version-conflict); what was thrown is not handed back');
  await assert.rejects(outside(halt(), (given) => given.split('version-conflict').join('[code]')), OUTSIDE);
  await assert.rejects(outside(Object.defineProperty(new Error('x'), 'code', { get() { throw new Error('a getter was run'); } })), OUTSIDE);
  // The same in the final hand-over itself (redaction.js finish): a listed code that is a token the run knows is no label.
  const { finish } = require('../../../../../plugins/model-apps/engine/redaction.js');
  const settled = (scope) => finish(null, halt(), { reading: null, scope, redactor: null, ownOp: true, full: true, notPlain: null, fallback: () => fallbackEnvelope('app.build') });
  const knows = createRedactionScope(undefined);
  knows.note('version-conflict');
  assert.throws(() => settled(knows), OUTSIDE);
  assert.throws(() => settled(createRedactionScope(undefined)), (error) => error.code === 'version-conflict');
});

// The list is held to the sites that name a code as they make a failure: every code the engine's code gives a failure through
// `refusal` (support/refusal.js), a data fix's refusal, a build halt made with a literal code, a create stop, the Power Apps
// client's four, the promotion plan's one and a missing port's — and it holds no other.
test('the codes a failure keeps are a closed list, generated from the sites that name them', () => {
  const { FAILURE_CODES } = require('../../../../../plugins/model-apps/engine/support/refusal.js');
  const { recordedCodes } = require('../../scripts/tests/helpers/failure-codes.js');
  const { given, unresolved } = recordedCodes(path.join(PLUGIN_ROOT, 'engine'));
  assert.deepEqual(unresolved, [], 'a code named by a constant the scan cannot find in its file');
  assert.deepEqual([...FAILURE_CODES].sort(), given, 'engine/support/refusal.js FAILURE_CODES is not what the sites give: node scripts/tests/helpers/failure-codes.js prints the list');
  assert.ok(given.includes('version-conflict') && given.includes('create-outcome-unknown') && given.includes('POWER_APPS_REQUEST_FAILED') && given.includes('PORT_MISSING') && given.includes('publish-owed'));
  assert.ok(given.includes('PUSH_OUTCOME_UNKNOWN') && given.includes('PUSH_SAVED_NOT_RECORDED'), 'both app push refusals survive redaction');
});

// A native, credential-bearing teardown plan under full diagnostics with no redactor — the REAL operation: it signs its read with
// the token the host's source issues, sends it through the strict in-memory transport, and answers from what the service said.
test('a native teardown plan is read like any run: its own signed read, answered by a service that echoes the bearer and a credential', async () => {
  const { createMemoryHost } = require('./helpers/memory-host.js');
  require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.node.cjs'));
  const core = require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs'));
  const echo = `the service refused Authorization: Bearer ${TOKEN} and ${SHAPED_JWT}`;
  // (A refusal the client does not send again: a 5xx would wait on the host's clock for its retry.)
  for (const status of [403, 400]) {
    const host = createMemoryHost({ credentials: 'engine', token: TOKEN, sources: { form: 'files', files: {} }, records: {} });
    // The first read of the preview, signed: the expectation holds the header to the token the source issued.
    host.http.expect({
      method: 'GET', path: '/api/data/v9.0/webresourceset', anyQuery: true, headers: { authorization: `Bearer ${TOKEN}` },
      reply: { status, body: { error: { code: '0x80040220', message: echo } } },
    });
    const sdk = Object.freeze({ core, attestation: Object.freeze({ sha256: '0'.repeat(64), byteLength: 1 }) });
    // The preview reads the page-ownership records a build kept, so it needs a store that outlives the process: the memory
    // host's, offered as one.
    const records = Object.freeze({ ...host.ports.records, persistent: true, coordination: 'workspace' });
    const invocation = { ports: { ...host.ports, records, sdk }, target: 'https://contoso.crm.dynamics.com', deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024, app: { uniqueName: 'contoso_tasktracker' } };
    const engine = createEngine({}, { profile: 'local', diagnostics: 'full', services: { url: host.ports.url, facts: { pluginVersion: '0.0.0-test' } } });
    const heard = [];
    const answer = await engine.run({ op: 'app.teardown.plan', input: { spec: SPEC } }, { invocation, onWarning: (w) => heard.push(w) });
    const sent = host.events.filter((event) => event.port === 'http' && event.op === 'send');
    assert.ok(sent.length >= 1 && sent[0].url.includes('/webresourceset?'), `${status}: the read was sent (${JSON.stringify(answer).slice(0, 300)})`);
    assert.ok(JSON.stringify(answer).includes('the service refused'), `${status}: the service's words are in the answer: ${JSON.stringify(answer).slice(0, 600)}`);
    assert.ok(JSON.stringify(answer).includes('<token>'), String(status));
    assert.deepEqual(leaks([answer, heard], [...OBTAINED, ...SHAPED_SECRETS]), [], String(status));
  }
});

// A failure of READING is known by WHERE it happens — inside the engine's look at a diagnostic it is preparing to hand over — and
// not by what was thrown: an error of the engine's own making, saved from an earlier run, thrown by a getter is a failure of
// reading like any other, and so is an exception whose message cannot be read. A producer that itself throws has failed, not the
// reading; reading what it threw is reading.
test('a throw while a diagnostic is read is the reading\'s failure by where it happens, whatever was thrown', async () => {
  const saved = await engineAnswering(() => ({ at: 'a text' }), { redact: () => { throw new Error('the redactor failed'); } }).run().then(() => null, (error) => error);
  assert.ok(REDACTOR_FAILED(saved), 'an error of the engine\'s, saved from an earlier run');
  const unreadable = () => Object.defineProperty(new Error(), 'message', { get() { throw new Error('the message cannot be read'); } });
  for (const diagnostics of ['full', 'safe']) {
    const failed = async (run, op) => {
      if (diagnostics === 'full') await assert.rejects(run, REDACTOR_FAILED);
      else assert.deepEqual(await run, fallbackEnvelope(op));
    };
    // A warning and a telling call whose value throws the saved error as it is read; the operation catches what it is handed.
    const heard = [];
    await failed(engineAnswering((warn) => { try { warn({ get note() { throw saved; } }); } catch { /* best effort */ } return { report: { ok: true, checks: [], missing: [] } }; }, { diagnostics }).run(verify, { onWarning: (w) => heard.push(w) }), 'app.verify');
    assert.deepEqual(heard, [], diagnostics);
    const told = [];
    await failed(buildEngine({ report: (line) => { told.push(line); }, diagnostics }).run(async ({ ports }) => { try { ports.files.report({ get note() { throw saved; } }); } catch { /* best effort */ } return { ok: true }; }), 'app.build');
    assert.deepEqual(told, [], diagnostics);
    // A producer's answer that throws the saved error as it is read; a producer that throws an exception whose message cannot be
    // read. The host, which catches the call, is handed the engine's failure — never a line — and the run fails.
    for (const produce of [() => ({ get note() { throw saved; } }), () => { throw unreadable(); }]) {
      const calls = [];
      const report = (given) => { if (typeof given === 'function') { try { calls.push({ line: given() }); } catch (error) { calls.push(error); } } };
      await failed(buildEngine({ report, diagnostics }).run(async ({ ports }) => { ports.files.report(produce); return { ok: true }; }), 'app.build');
      assert.ok(calls.length === 1 && REDACTOR_FAILED(calls[0]), `${diagnostics}: ${JSON.stringify(calls)}`);
    }
  }
  // Under full diagnostics an operation's throw is handed as its message: one that cannot be read fails the reading.
  await assert.rejects(engineAnswering(() => { throw unreadable(); }).run(), REDACTOR_FAILED);
});

// The same as the run settles: a throw while the settled answer is read is the reading's failure. A producer the host calls in
// between is withheld — the run has not decided yet — and, once it has, stands alone.
test('a throw while the settled answer is read is the reading\'s failure: a queued producer is withheld before the decision, and stands alone after it', async () => {
  const kept = [];
  const calls = [];
  const run = buildEngine({ report: (produce) => { kept.push(produce); } }).run(async ({ ports }) => {
    ports.files.report(() => 'ready');
    return { ok: true, get payload() { queueMicrotask(() => { try { calls.push(kept[0]()); } catch (error) { calls.push(error); } }); throw new Error('ordinary'); } };
  });
  await assert.rejects(run, REDACTOR_FAILED);
  assert.ok(calls.length === 1 && REDACTOR_FAILED(calls[0]), `the queued call is withheld: ${JSON.stringify(calls)}`);
  assert.equal(kept[0](), 'ready', 'after the decision a good call stands alone');
  // Under safe diagnostics the projection reads data descriptors only: a descriptor trap that throws fails the reading, and no
  // accessor is run; an accessor at a declared position is refused as not plain data, its getter not run. (`then` is read by the
  // language, as the operation's async function resolves with the answer.)
  const looked = [];
  const trapped = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('ordinary'); }, get(target, key) { if (typeof key === 'string' && key !== 'then') looked.push(key); return Reflect.get(target, key); } });
  assert.deepEqual(await engineAnswering(() => trapped, { diagnostics: 'safe' }).run(), fallbackEnvelope('app.verify'));
  assert.deepEqual(looked, [], 'the safe projection runs no accessor');
  let ran = false;
  const accessor = await engineAnswering(() => ({ get report() { ran = true; return {}; } }), { diagnostics: 'safe' }).run();
  assert.deepEqual([accessor.ok, accessor.error && accessor.error.code, ran], [false, CODES.NOT_PLAIN_DATA, false]);
});

// ONE GATE immediately before every live diagnostic transfer: the safe run's fixed note too, which bypasses only the host's redactor.
test('the safe run\'s fixed note passes the one gate: once a value told was refused while the answer was projected, no note reaches the hook', async () => {
  const heard = [];
  const answer = await engineAnswering((warn) => {
    warn('first');
    return new Proxy({ report: { ok: true, checks: [], missing: [] } }, { getOwnPropertyDescriptor(target, key) { warn(new Map()); return Reflect.getOwnPropertyDescriptor(target, key); } });
  }, { diagnostics: 'safe' }).run(verify, { onWarning: (w) => heard.push(w) });
  assert.deepEqual(heard, [], 'no note of withheld warnings reaches the host');
  assert.deepEqual([answer.ok, answer.error && answer.error.code], [false, CODES.NOT_PLAIN_DATA]);
});

// Where a live diagnostic can be transferred, pinned by structure: the five telling port methods, the reading's entry points, and
// the one call of the warning hook in each composition (the engine's reading, and the command line's branch of the safe note). A
// table of deliveries tested one by one covers its rows; this pin says there is no other.
test('the live diagnostic deliveries are pinned: five telling methods, the reading\'s entry points, one call of the warning hook in each composition', () => {
  const { SINKS, openReading } = require('../../../../../plugins/model-apps/engine/redaction.js');
  assert.deepEqual(JSON.parse(JSON.stringify(SINKS)), { environment: ['emit', 'log', 'line', 'warn'], files: ['report'] });
  assert.deepEqual(Object.keys(openReading({ redactor: () => undefined, full: true, onWarning: null })).sort(), [
    'decide', 'failure', 'isRefusal', 'note', 'ports', 'refusedWarning', 'refusedWords', 'safeResult', 'scope', 'secrets', 'settleFull', 'tell', 'warn', 'warnings',
  ]);
  const calls = [];
  // The sources are read by the suite's vendored JavaScript parser (scripts/tests/vendor/acorn.cjs), not by hand: its comments and
  // tokens are the language's own, so a `/*` inside a regular expression, a `//` inside a template literal that spans lines and code
  // after an inline block comment are each told as the language tells them. `code` is each source line with its comments blanked.
  const readJs = (text) => {
    const tokens = [];
    const comments = [];
    const options = { ecmaVersion: 'latest', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, allowHashBang: true, onToken: tokens, onComment: comments };
    try {
      acorn.parse(text, { ...options, sourceType: 'script' });
    } catch {
      tokens.length = 0;
      comments.length = 0;
      acorn.parse(text, { ...options, sourceType: 'module' });
    }
    let blanked = text;
    for (const { start, end } of comments) blanked = blanked.slice(0, start) + text.slice(start, end).replace(/[^\r\n]/g, ' ') + blanked.slice(end);
    // A token's line, counted as `code` splits the text (a CRLF is one line break), so both name the same line.
    const lineOf = (token) => text.slice(0, token.start).split('\n').length - 1;
    return { tokens, lineOf, code: blanked.split(/\r?\n/).map((line) => line.trim()) };
  };
  // The lines on which a `throw` keyword stands, each once.
  const throwLines = ({ tokens, lineOf }) => [...new Set(tokens.filter((token) => token.type === acorn.tokTypes._throw).map(lineOf))];
  // Each call of the warning hook in a source: a line on which the name `onWarning` is called (`onWarning(` or `onWarning?.(`).
  const warningCalls = (rel, text) => {
    const read = readJs(text);
    const { tokens: t } = read;
    const k = acorn.tokTypes;
    const called = t.flatMap((token, n) => (token.type === k.name && token.value === 'onWarning'
      && (t[n + 1].type === k.parenL || (t[n + 1].type === k.questionDot && t[n + 2].type === k.parenL)) ? [read.lineOf(token)] : []));
    return [...new Set(called)].map((line) => `${rel}: ${read.code[line]}`);
  };
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(at);
      else if (entry.name.endsWith('.js')) calls.push(...warningCalls(path.relative(path.join(PLUGIN_ROOT, 'engine'), at).split(path.sep).join('/'), fs.readFileSync(at, 'utf8')));
    }
  };
  visit(path.join(PLUGIN_ROOT, 'engine'));
  assert.deepEqual(calls.sort(), [
    'create-with-profile.js: if (embedding) reading.tell(onWarning, WITHHELD_WARNINGS); else onWarning(WITHHELD_WARNINGS);',
    'redaction.js: if (full && onWarning) onWarning(value);',
  ]);
  // A call after an inline block comment on its line is still a call.
  assert.deepEqual(warningCalls('planted.js', 'function deliver(value) {\n  /* a note */ onWarning(value);\n}\n'), ['planted.js: onWarning(value);']);
  // In the engine's reading, every diagnostic recipient and both settlement functions of the promise it hands back are called at
  // THE TRANSFER BOUNDARY (redaction.js `transfer`) and nowhere else, and that promise is the one the engine makes. A source scan
  // pins this code structure; it does not prove arbitrary JavaScript aliasing impossible.
  const sourceText = fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', 'redaction.js'), 'utf8');
  const source = sourceText.split(/\r?\n/);
  const read = readJs(sourceText);
  const { code } = read;

  const start = source.findIndex((line) => /^ {2}const transfer = \(prepare, to\) => \{$/.test(line));
  const end = source.findIndex((line, n) => n > start && line === '  };');
  assert.ok(start !== -1 && end > start, 'the transfer boundary');
  const inside = (pattern) => code.flatMap((line, n) => (pattern.test(line) ? [n] : []));
  // A telling method is reached only through `to.sink` (the one read of it that is not its assignment). `Reflect.apply` has two
  // permitted sites: that delivery, inside the boundary, and the one call of a producer's own `then` (production, not a delivery).
  for (const pattern of [/\bonWarning\s*\(/, /\bhook\s*\(/, /\bto\.sink\b(?!\s*=[^=])/, /\bsettle\.resolve\s*\(/, /\bsettle\.reject\s*\(/]) {
    const at = inside(pattern);
    assert.ok(at.length === 1 && at[0] > start && at[0] < end, `${pattern}: lines ${at.map((n) => n + 1).join(', ')}`);
  }
  assert.deepEqual(inside(/Reflect\.apply\s*\(/).map((n) => [n > start && n < end, code[n]]), [
    [true, 'if (to.port) return Reflect.apply(to.sink, to.port, value);'],
    [false, 'const returned = Reflect.apply(then, made, [(value) => value]);'],
  ]);
  // Its one throw hands what was read, or the fixed error of what was withheld; nothing else leaves it.
  assert.deepEqual(throwLines(read).filter((n) => n >= start && n < end).map((n) => code[n]), ['throw value;']);
  assert.deepEqual(inside(/new Promise\s*\(/).map((n) => code[n]), ['const out = new Promise((resolve, reject) => { settle = { resolve, reject }; });']);
  // Each live delivery and each outcome of a producer returns what the boundary returns.
  const producer = source.findIndex((line) => /^ {2}const producer = /.test(line));
  const portsAt = source.findIndex((line) => /^ {2}function ports\(/.test(line));
  const returns = code.slice(producer, portsAt).filter((line) => /\breturn\b/.test(line));
  assert.ok(returns.length > 0 && returns.every((line) => /^(?:if \(.*\) )?return (?:transfer\(|out;)/.test(line)), returns.join('\n'));
  // A producer throws nothing of its own outside the boundary: its one `throw` is inside a preparation handed to `transfer`, which
  // reads it as an abandoned delivery. A standalone throw there would hand the producer's caller what the engine did not read.
  const standaloneThrows = (lines) => {
    const from = lines.findIndex((line) => /^ {2}const producer = /.test(line));
    const to = lines.findIndex((line) => /^ {2}function ports\(/.test(line));
    const parsed = readJs(lines.join('\n'));
    return throwLines(parsed).filter((n) => n >= from && n < to).map((n) => parsed.code[n])
      .filter((line) => !/^return transfer\(\(\) => \{ throw \w+; \}, \{\}\);$/.test(line));
  };
  assert.deepEqual(standaloneThrows(source), []);
  assert.equal(throwLines(read).filter((n) => n >= producer && n < portsAt).length, 1);
  const planted = [...source];
  planted.splice(source.findIndex((line, n) => n > producer && /^ {4}let made;$/.test(line)) + 1, 0, "    if (args.length > 9) throw new Error('planted');");
  assert.deepEqual(standaloneThrows(planted), ["if (args.length > 9) throw new Error('planted');"]);
  // The same throw is reported wherever it stands as code: after an inline block comment on its line; on the line after a regular
  // expression whose class holds `/*` (no comment opens there); and after a template literal that spans lines and holds `//`.
  const plant = (...lines) => { const copy = [...source]; copy.splice(source.findIndex((line, n) => n > producer && /^ {4}let made;$/.test(line)) + 1, 0, ...lines); return copy; };
  assert.deepEqual(standaloneThrows(plant("    /* a note */ if (args.length > 9) throw new Error('planted');")), ["if (args.length > 9) throw new Error('planted');"]);
  assert.deepEqual(standaloneThrows(plant('    const isDelimiter = s => /[/*]/.test(s);', "    if (args.length > 9 && isDelimiter('*')) throw new Error('planted');")), ["if (args.length > 9 && isDelimiter('*')) throw new Error('planted');"]);
  assert.deepEqual(standaloneThrows(plant('    const note = `a', "// b`; if (args.length > 9 && note) throw new Error('planted');")), ["// b`; if (args.length > 9 && note) throw new Error('planted');"]);
  for (const entry of ['const warn = (message) => transfer(', 'tell: (hook, note) => transfer(', 'reads[method] = (...args) => transfer(']) {
    assert.equal(code.filter((line) => line.startsWith(entry)).length, 1, entry);
  }
});

// A producer's answer is assimilated as the language's Promise.resolve does it (as before the reading guarded it): a thenable's
// `then` is called by a job, after the producer returned; a promise of the language's own with an own `then` is that promise, and
// its `then` is called at once, with one argument.
test('a producer\'s answer is assimilated as the language does it: a thenable\'s then runs after the call returned, a promise\'s own then before, with one argument', async () => {
  const kept = [];
  const order = [];
  const answer = await buildEngine({ report: (produce) => { kept.push(produce); } }).run(async ({ ports }) => {
    ports.files.report(() => ({ then(resolve) { order.push('then'); resolve('ready'); } }));
    ports.files.report(() => {
      const made = Promise.resolve('ready, awaited');
      made.then = function then(...args) { order.push(`then(${args.length})`); return Promise.prototype.then.apply(this, args); };
      return made;
    });
    return { ok: true };
  });
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  const first = kept[0]();
  order.push('returned');
  assert.equal(await first, 'ready');
  const second = kept[1]();
  order.push('returned');
  assert.equal(await second, 'ready, awaited');
  assert.deepEqual(order, ['returned', 'then', 'then(1)', 'returned']);
});

// Each port method that TELLS the host something (engine/redaction.js SINKS; engine/tests/port-roles.test.js holds the whole
// inventory of port methods and argument roles): one call with all its arguments is one hand-over.
test('each port method that tells the host something hands over what was read: a text, an object, a producer\'s answer; a value of another kind is not told', async () => {
  const { SINKS, openReading } = require('../../../../../plugins/model-apps/engine/redaction.js');
  for (const name of Object.entries(SINKS).flatMap(([capability, methods]) => methods.map((method) => `${capability}.${method}`))) {
    const [capability, method] = name.split('.');
    const got = [];
    const reading = openReading({ redactor: () => undefined, full: true, onWarning: null });
    const pinned = reading.ports(Object.freeze({ [capability]: Object.freeze({ [method]: (...args) => { got.push(...args); } }) }));
    pinned[capability][method](SHAPED[0][1], { label: SHAPED[1][1] }, () => SHAPED[2][1]);
    assert.deepEqual(leaks([got[0], got[1], got[2]()], SHAPED_SECRETS), [], name);
    // Any other kind of argument — a function inside an object, a Map, a class instance — is not plain data: the host is not
    // told, and the run's answer says so. So an argument of a new kind cannot reach the host unread.
    for (const odd of [{ make: () => SHAPED[0][1] }, new Map([['k', SHAPED[0][1]]]), new (class Line { constructor() { this.text = SHAPED[0][1]; } })()]) {
      const before = got.length;
      pinned[capability][method](odd);
      assert.equal(got.length, before, name);
      assert.equal(reading.refusedWarning().code, 'NOT_PLAIN_DATA', name);
    }
  }
  // Each live delivery driven after a latch transfers nothing: every telling method, the warning hook, a fixed note, and a
  // producer's success and its failure, handed before the latch and called after it.
  const got = [];
  const heard = [];
  const reading = openReading({ redactor: () => undefined, full: true, onWarning: (w) => heard.push(w) });
  const record = (...args) => { got.push(...args); };
  const pinned = reading.ports(Object.freeze(Object.fromEntries(Object.entries(SINKS).map(([capability, methods]) => [capability, Object.freeze(Object.fromEntries(methods.map((method) => [method, record])))]))));
  const overridden = (then) => () => { const made = Promise.resolve('ready'); made.then = then; return made; };
  pinned.files.report(() => 'ready');
  pinned.files.report(() => { throw new Error('the producer failed'); });
  pinned.files.report(() => Promise.resolve('ready'));
  pinned.files.report(() => Promise.reject(new Error('the producer failed')));
  pinned.files.report(overridden(function then(answered) { answered('ready'); return 'ready'; }));
  pinned.files.report(overridden(function then() { throw new Error('the producer failed'); }));
  const [ready, failing, awaited, rejecting, answering, throwing] = got.splice(0);
  pinned.files.report(new Map());
  for (const [capability, methods] of Object.entries(SINKS)) for (const method of methods) pinned[capability][method]('after the latch');
  reading.warn('after the latch');
  const noted = [];
  const withheld = (error) => error.code === 'NOT_PLAIN_DATA' && error.message === 'what the operation told its host is not plain data; it is not handed over';
  // A fixed note withheld is not delivered, and returns as a delivered one does: what the caller of `tell` catches is its hook's own.
  assert.equal(reading.tell((note) => noted.push(note), 'a fixed note'), undefined);
  assert.throws(() => ready(), withheld);
  assert.throws(() => failing(), withheld);
  assert.throws(() => throwing(), withheld);
  for (const pending of [awaited, rejecting, answering]) await assert.rejects(pending(), withheld);
  assert.deepEqual([got, heard, noted], [[], [], []]);
  // The fixed notes an engine hands as they are written — nothing of a run in them — are left by the rule as they are.
  const { DROPPED_WARNINGS, WITHHELD_WARNINGS } = require('../../../../../plugins/model-apps/engine/safe-envelope.js');
  for (const note of [DROPPED_WARNINGS, WITHHELD_WARNINGS, fallbackEnvelope('app.build').error.message, fallbackEnvelope(null).error.message]) assert.equal(redactShapes(note, 'text'), note);
});

// A producer the host's redactor calls while the final hand-over reads a rejection's label (redaction.js finish), whose answer is not
// plain data: that refusal is the run's answer, not the rejection. Without it, the rejection carries the listed code as the redactor
// read it.
test('a producer the redactor calls while a rejection\'s label is read, answering what is not plain data, makes the run\'s answer that refusal', () => {
  const { openReading, finish } = require('../../../../../plugins/model-apps/engine/redaction.js');
  const halt = () => Object.assign(new Error('the row changed'), { code: 'version-conflict' });
  const notPlain = (words, warnings) => ({ ok: false, op: 'app.build', result: null, warnings, error: { code: CODES.NOT_PLAIN_DATA, message: words } });
  const settled = (reading) => finish(null, halt(), { reading, redactor: null, ownOp: true, full: true, notPlain, fallback: () => fallbackEnvelope('app.build') });
  let kept = null;
  const redact = (given) => { if (given === 'version-conflict' && kept) { const call = kept; kept = null; try { call(); } catch { /* the host goes on */ } } return given; };
  const reading = openReading({ redactor: () => redact, full: true, onWarning: null });
  reading.ports(Object.freeze({ files: Object.freeze({ report: (produce) => { kept = produce; } }) })).files.report(() => new Map());
  const answer = settled(reading);
  assert.equal(kept, null, 'the redactor called the producer');
  assert.deepEqual([answer.ok, answer.error.code], [false, CODES.NOT_PLAIN_DATA], JSON.stringify(answer));
  assert.throws(() => settled(openReading({ redactor: () => (given) => given, full: true, onWarning: null })), (error) => error.code === 'version-conflict');
});

// What a producer hands back is only what the engine read and gated (redaction.js `transfer`). A promise of the language's own whose
// `then` is its own is called at once with one argument, and what that call RETURNS or THROWS is what the producer made, even after
// it called the argument: read like any answer, never handed on as it is.
test('a promise\'s own then is production: what it returns or throws is read and gated before the host is handed anything', async () => {
  const kept = [];
  const overridden = (then) => () => { const made = Promise.resolve('ready'); made.then = then; return made; };
  const answer = await buildEngine({ report: (produce) => { kept.push(produce); } }).run(async ({ ports }) => {
    ports.files.report(overridden(function then() { return Promise.resolve(new Map()); }));
    ports.files.report(overridden(function then(answered) { answered('ready'); return Promise.resolve(new Map()); }));
    ports.files.report(overridden(function then(answered) { answered('ready'); return Promise.resolve(SHAPED[0][1]); }));
    ports.files.report(overridden(function then(answered) { answered('ready'); throw Object.assign(new Error(SHAPED[1][1]), { carried: SHAPED[2][1] }); }));
    return { ok: true };
  });
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  const notPlain = (error) => error instanceof Error && error.code === CODES.NOT_PLAIN_DATA;
  await assert.rejects(kept[0](), notPlain);
  await assert.rejects(kept[1](), notPlain);
  const read = await kept[2]();
  assert.ok(typeof read === 'string' && read.includes('<token>'), String(read));
  assert.deepEqual(leaks(read, SHAPED_SECRETS), []);
  let thrown = null;
  try { kept[3](); } catch (error) { thrown = error; }
  assert.ok(thrown instanceof Error && thrown.message.includes('<token>'), String(thrown && thrown.message));
  assert.deepEqual([Object.keys(thrown), leaks(thrown, SHAPED_SECRETS)], [[], []]);
});

// Only an actual override of `then` takes that path: an ordinary promise of the language's own is observed directly, with no job
// added, so a producer the host calls at once whose promise is already fulfilled with what is not plain data is read before the run
// is decided, and the run answers NOT_PLAIN_DATA, under safe diagnostics as under full ones.
test('a producer\'s ordinary fulfilled promise is observed directly: what is not plain data in it is the run\'s answer', async () => {
  for (const diagnostics of ['full', 'safe']) {
    const rejected = [];
    const report = (produce) => { if (typeof produce === 'function') produce().catch((error) => { rejected.push(error.code); }); };
    const answer = await buildEngine({ report, diagnostics }).run(async ({ ports }) => { ports.files.report(() => Promise.resolve(new Map())); return { ok: true }; });
    assert.deepEqual([answer.ok, answer.error && answer.error.code], [false, CODES.NOT_PLAIN_DATA], `${diagnostics}: ${JSON.stringify(answer.error)}`);
    assert.deepEqual(rejected, [CODES.NOT_PLAIN_DATA], diagnostics);
  }
});

// Attaching the engine's reaction to an ordinary promise is production too: the language's species lookup (here a second look at
// the promise's `constructor`, the first having answered Promise) can throw at once, and what it throws is a producer's failure,
// handed to the producer's caller through the transfer boundary exactly as if the producer had thrown it — never as it is.
test('a native promise whose reaction cannot be attached is a producer failure: its caller is handed what the boundary read', async () => {
  for (const diagnostics of ['full', 'safe']) {
    const outcome = async (produce) => {
      const calls = [];
      const report = (given) => { if (typeof given === 'function') { try { calls.push(['returned', given()]); } catch (error) { calls.push(['threw', error]); } } };
      const answer = await buildEngine({ report, diagnostics }).run(async ({ ports }) => { ports.files.report(produce); return { ok: true }; });
      return { answer: [answer.ok, answer.error && answer.error.code], calls };
    };
    const secret = () => Object.assign(new Error(SHAPED[1][1]), { carried: SHAPED[2][1] });
    const species = await outcome(() => {
      const made = Promise.resolve('ready');
      let looks = 0;
      return Object.defineProperty(made, 'constructor', { get() { looks += 1; if (looks === 1) return Promise; throw secret(); } });
    });
    const thrown = await outcome(() => { throw secret(); });
    assert.deepEqual(species.calls.map(([how]) => how), ['threw'], diagnostics);
    const [[, handed]] = species.calls;
    assert.ok(handed instanceof Error && handed.message === thrown.calls[0][1].message, `${diagnostics}: ${handed && handed.message}`);
    assert.deepEqual([Object.keys(handed), leaks(handed, SHAPED_SECRETS)], [[], []], diagnostics);
    assert.deepEqual(species.answer, thrown.answer, diagnostics);
  }
});

// The engine's fixed note is handed to the safe live warning hook as the base handed it: called with no receiver.
test('the safe warning hook is called unbound: a strict hook sees no receiver', async () => {
  const receivers = [];
  const answer = await engineAnswering((warn) => { warn('withheld'); return { report: { ok: true, checks: [], missing: [] } }; }, { diagnostics: 'safe' })
    .run(verify, { onWarning: function hook() { receivers.push(this); } });
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.deepEqual(receivers, [undefined]);
});

// A producer's answer whose reading meets a failure of the reading (here a telling call its getter makes, whose value cannot be read)
// and then a value that is not plain data: both are latched, the failure wins, and the producer's caller is handed REDACTOR_CONTRACT.
test('a producer\'s answer whose reading fails reentrantly and then meets what is not plain data hands its caller the reading\'s failure', async () => {
  const kept = [];
  let handed = null;
  const run = buildEngine({ report: (produce) => { kept.push(produce); } }).run(async ({ ports }) => {
    ports.files.report(() => ({ get a() { try { ports.files.report({ get x() { throw new Error('unreadable'); } }); } catch { /* best effort */ } return 1; }, b: new Map() }));
    try { handed = kept[0](); } catch (error) { handed = error; }
    return { ok: true };
  });
  await assert.rejects(run, REDACTOR_FAILED);
  assert.ok(REDACTOR_FAILED(handed), String(handed && handed.code));
});

// A live diagnostic ABANDONED because preparing it failed — here a value nested deeper than the reader's stack, whose overflow no
// `look` sees — is recorded on the run at the transfer boundary, whatever was thrown, before control returns to the operation: a
// run whose operation caught it does not succeed. At settlement the same failure of the reading is REDACTOR_CONTRACT under full
// diagnostics and the fixed envelope under safe ones.
const nested = () => { let deep = 'end'; for (let n = 0; n < 100000; n += 1) deep = [deep]; return deep; };
test('a live diagnostic that cannot be prepared is recorded at the transfer boundary: a run whose operation caught it does not succeed', async () => {
  const { openReading, finish } = require('../../../../../plugins/model-apps/engine/redaction.js');
  for (const diagnostics of ['full', 'safe']) {
    const failed = async (run, op) => {
      if (diagnostics === 'full') await assert.rejects(run, REDACTOR_FAILED);
      else assert.deepEqual(await run, fallbackEnvelope(op));
    };
    const heard = [];
    await failed(engineAnswering((warn) => { try { warn(nested()); } catch { /* best effort */ } return { report: { ok: true, checks: [], missing: [] } }; }, { diagnostics }).run(verify, { onWarning: (w) => heard.push(w) }), 'app.verify');
    assert.deepEqual(heard, [], diagnostics);
    const told = [];
    await failed(buildEngine({ report: (line) => { told.push(line); }, diagnostics }).run(async ({ ports }) => { try { ports.files.report(nested()); } catch { /* best effort */ } return { ok: true }; }), 'app.build');
    assert.deepEqual(told, [], diagnostics);
    const calls = [];
    const report = (given) => { if (typeof given === 'function') { try { calls.push(given()); } catch (error) { calls.push(error); } } };
    await failed(buildEngine({ report, diagnostics }).run(async ({ ports }) => { ports.files.report(() => nested()); return { ok: true }; }), 'app.build');
    assert.ok(calls.length === 1 && REDACTOR_FAILED(calls[0]), `${diagnostics}: ${calls.map(String)}`);
  }
  // The fixed note: its preparation failing is recorded, the hook is not called, and nothing is thrown at its caller.
  const noting = openReading({ redactor: () => undefined, full: false, onWarning: null });
  let called = 0;
  assert.equal(noting.tell(() => { called += 1; }, nested()), undefined);
  assert.ok(called === 0 && REDACTOR_FAILED(noting.failure()));
  // Settlement: the safe result, and the final hand-over of a result or of a cause read once the run knows a token.
  const settling = openReading({ redactor: () => undefined, full: false, onWarning: null });
  assert.throws(() => settling.safeResult(nested()));
  assert.ok(REDACTOR_FAILED(settling.failure()));
  await assert.rejects(buildEngine({ report: () => undefined }).run(async () => ({ ok: true, deep: nested() })), REDACTOR_FAILED);
  const outcome = (full, error) => finish(error ? { ok: false, op: 'app.build', result: null, warnings: [], error } : { ok: true, op: 'app.build', result: nested(), warnings: [] }, undefined, {
    reading: null, scope: createRedactionScope(undefined), redactor: null, ownOp: true, full, notPlain: null, fallback: () => fallbackEnvelope('app.build'),
  });
  assert.throws(() => outcome(true), REDACTOR_FAILED);
  assert.deepEqual(outcome(false), fallbackEnvelope('app.build'));
  const knowing = createRedactionScope(undefined);
  knowing.note(TOKEN);
  const caused = Object.defineProperty({ code: 'OPERATION_FAILED', message: 'failed' }, 'cause', { value: nested(), enumerable: false });
  assert.throws(() => finish({ ok: false, op: 'app.build', result: null, warnings: [], error: caused }, undefined, { reading: null, scope: knowing, redactor: null, ownOp: true, full: true, notPlain: null, fallback: () => fallbackEnvelope('app.build') }), REDACTOR_FAILED);
});

// Each value the engine reads to hand over is observed ONCE where a second look could answer otherwise: an array's length, what a
// producer threw (its message), and the operation's own failure.
test('what the engine reads to hand over is observed once: an array\'s length, a producer\'s message, the operation\'s own failure', async () => {
  let lengths = 0;
  const counted = new Proxy(['a', 'b'], { get(target, key, receiver) { if (key === 'length') lengths += 1; return Reflect.get(target, key, receiver); } });
  assert.deepEqual(createRedactionScope(undefined).scrub(counted, 'x', { form: 'text' }), ['a', 'b']);
  assert.equal(lengths, 1);
  const odd = new Proxy([], { get(target, key, receiver) { return key === 'length' ? { valueOf() { throw new Error('no number'); } } : Reflect.get(target, key, receiver); } });
  for (const diagnostics of ['full', 'safe']) {
    const run = buildEngine({ report: () => undefined, diagnostics }).run(async ({ ports }) => { try { ports.files.report(odd); } catch { /* best effort */ } return { ok: true }; });
    if (diagnostics === 'full') await assert.rejects(run, REDACTOR_FAILED);
    else assert.deepEqual(await run, fallbackEnvelope('app.build'));
  }
  let reads = 0;
  const shifting = Object.defineProperty(new Error(), 'message', { get() { reads += 1; return reads === 1 ? 'first' : { toString: () => 'second' }; } });
  const calls = [];
  const told = await buildEngine({ report: (produce) => { try { produce(); } catch (error) { calls.push(error); } } }).run(async ({ ports }) => { ports.files.report(() => { throw shifting; }); return { ok: true }; });
  assert.equal(told.ok, true, JSON.stringify(told.error));
  assert.deepEqual([calls.length, calls[0] && calls[0].message, reads], [1, 'first', 1]);
  // A message that is no text is read once too, and the delivered text is what the language's own formatting of it gives.
  let numberReads = 0;
  const numbered = Object.defineProperty(new Error(), 'message', { get() { numberReads += 1; return 42; } });
  const delivered = [];
  const numberedRun = await buildEngine({ report: (produce) => { try { produce(); } catch (error) { delivered.push(error.message); } } }).run(async ({ ports }) => { ports.files.report(() => { throw numbered; }); return { ok: true }; });
  assert.equal(numberedRun.ok, true, JSON.stringify(numberedRun.error));
  assert.deepEqual([delivered, numberReads], [['Error: 42'], 1]);
  // An Error is not recognised by the tag it displays: a genuine subclass that tags itself otherwise is formatted from one read too.
  let taggedReads = 0;
  class Tagged extends Error { get [Symbol.toStringTag]() { return 'Tagged'; } }
  const tagged = Object.defineProperty(new Tagged(), 'message', { get() { taggedReads += 1; return 42; } });
  const taggedDelivered = [];
  const taggedRun = await buildEngine({ report: (produce) => { try { produce(); } catch (error) { taggedDelivered.push(error.message); } } }).run(async ({ ports }) => { ports.files.report(() => { throw tagged; }); return { ok: true }; });
  assert.equal(taggedRun.ok, true, JSON.stringify(taggedRun.error));
  assert.deepEqual([taggedDelivered, taggedReads], [['Error: 42'], 1]);
  // The captured fields are formatted as the language formats an Error: a symbol message cannot be, so the reading fails and the
  // run is decided by that failure, under full diagnostics as under safe ones.
  for (const diagnostics of ['full', 'safe']) {
    const handed = [];
    const symbolic = () => { throw Object.defineProperty(new Error(), 'message', { value: Symbol('status') }); };
    const run = buildEngine({ report: (produce) => { try { produce(); } catch (error) { handed.push(error); } }, diagnostics }).run(async ({ ports }) => { ports.files.report(symbolic); return { ok: true }; });
    if (diagnostics === 'full') await assert.rejects(run, REDACTOR_FAILED);
    else assert.deepEqual(await run, fallbackEnvelope('app.build'));
    assert.ok(handed.length === 1 && REDACTOR_FAILED(handed[0]), `${diagnostics}: ${handed.map((error) => error && error.message)}`);
  }
  // A captured field (its name, or its message) that IS the exception is refused before any formatting, as a failure of this
  // reading: the exception's own conversion is never run, and the run is decided by the failure, under full diagnostics as under
  // safe ones.
  for (const [field, diagnostics] of [['name', 'full'], ['name', 'safe'], ['message', 'full'], ['message', 'safe']]) {
    let conversions = 0;
    const handed = [];
    const selfNamed = () => {
      const error = Object.defineProperty(new Error(), 'message', { value: 42, configurable: true });
      Object.defineProperty(error, field, { value: error });
      error[Symbol.toPrimitive] = () => { conversions += 1; return 'Parser'; };
      throw error;
    };
    const run = buildEngine({ report: (produce) => { try { produce(); } catch (error) { handed.push(error); } }, diagnostics }).run(async ({ ports }) => { ports.files.report(selfNamed); return { ok: true }; });
    if (diagnostics === 'full') await assert.rejects(run, REDACTOR_FAILED);
    else assert.deepEqual(await run, fallbackEnvelope('app.build'));
    assert.ok(handed.length === 1 && REDACTOR_FAILED(handed[0]), `${field} ${diagnostics}: ${handed.map((error) => error && error.message)}`);
    assert.equal(conversions, 0, `${field} ${diagnostics}`);
  }
  let failures = 0;
  const answered = await buildEngine({ report: () => undefined }).run(async ({ failure }) => {
    const made = failure(CODES.OPERATION_FAILED, 'the build stopped', { outcome: 'nothing' });
    const [key] = Object.getOwnPropertySymbols(made);
    const own = made[key];
    return { get [key]() { failures += 1; if (failures === 1) return own; throw new Error('read again'); } };
  });
  assert.deepEqual([answered.ok, answered.error && answered.error.code, failures], [false, CODES.OPERATION_FAILED, 1]);
});

// The same runs in a realm that has only the ECMAScript language (helpers/strict-realm.js, mode 'throw'): the engine as one bundle,
// the ports made in the realm, and only JSON text crossing. One driver, compiled in the realm and in Node, makes the same calls.
const DRIVER = `(function (engineApi) {
  'use strict';
  return function step(text) {
    const s = JSON.parse(text);
    const asked = [];
    const redactors = {
      keeps: function (t, secrets) { asked.push(secrets.length); return t; },
      appends: function (t, secrets) { asked.push(secrets.length); return t + '!'; },
      handsBack: function (t) { return t + ' ' + s.token; },
      throws: function () { throw new Error('the redactor failed ' + s.token); },
      answersAnObject: function (t) { return { text: t }; },
    };
    const ports = {
      environment: {
        readAppAccess: async function (url, spec, given) {
          if (s.obtain) await given.tokens.get(url);
          spec.app.description = s.planted;
          return { roles: [] };
        },
      },
      tokens: { identity: function () { return 'maker'; }, read: function () { return { token: s.token, expiresOn: null, identity: 'maker' }; }, now: function () { return 0; } },
    };
    if (s.redact) ports.redact = redactors[s.redact];
    const options = { profile: 'local', capabilities: ['environment'] };
    if (s.diagnostics) options.diagnostics = s.diagnostics;
    const warnings = [];
    return engineApi.createEngine(ports, options).run({ op: 'spec.render', input: { view: 'doc', spec: s.spec, envUrl: 'https://contoso.crm.dynamics.com' } }, { onWarning: function (w) { warnings.push(w); } })
      .then(function (r) { return JSON.stringify({ r: r, warnings: warnings, asked: asked.length }); }, function (e) { return JSON.stringify({ rejected: String(e && e.message), code: e && e.code }); });
  };
})`;

test('the bundled engine in a realm that has only the language answers each of these runs as the engine under Node does', async () => {
  const bundle = bundleEngine();
  assert.ok(!bundle.modules.some((module) => /command-line/.test(module.path)), 'the hosted bundle holds nothing of the command line\'s composition');
  const realm = createStrictRealm({ mode: 'throw' });
  const engineApi = realm.evaluate(bundle.code, { filename: 'engine.bundle.js', owner: 'engine', modules: bundle.modules });
  const inRealm = realm.evaluate(DRIVER, { filename: 'redaction-driver.js', owner: 'driver' })(engineApi);
  const inNode = vm.runInThisContext(DRIVER, { filename: 'redaction-driver.js' })(require('../../../../../plugins/model-apps/engine/index.js'));
  const planted = `Echoed by the service: ${[...textsOf(SPELLED), ...textsOf(SHAPED)].join(' | ')}`;
  const kinds = new Set();
  for (const diagnostics of [undefined, 'full']) {
    for (const redact of [undefined, 'keeps', 'appends', 'handsBack', 'throws', 'answersAnObject']) {
      for (const obtain of [true, false]) {
        const step = { diagnostics, redact, obtain, token: TOKEN, spec: SAMPLE, planted };
        const label = `${diagnostics || 'safe'}, redactor ${redact || 'none'}, ${obtain ? 'a token obtained' : 'no token obtained'}`;
        const [got, expected] = [JSON.parse(await inRealm(JSON.stringify(step))), JSON.parse(await inNode(JSON.stringify(step)))];
        assert.deepEqual(got, expected, label);
        assert.deepEqual(leaks(got, [...(obtain ? OBTAINED : []), ...SHAPED_SECRETS]), [], label);
        if (['throws', 'answersAnObject'].includes(redact)) {
          // The fixed envelope under safe diagnostics, the engine's own rejection under full ones: nothing of the answer either way.
          if (diagnostics === 'full') assert.equal(got.code, 'REDACTOR_CONTRACT', label);
          else assert.deepEqual(got.r, JSON.parse(JSON.stringify(fallbackEnvelope('spec.render'))), label);
          kinds.add('fails closed');
          continue;
        }
        assert.equal(got.r.ok, true, `${label}: ${JSON.stringify(got)}`);
        assert.ok(strings(got.r.result).some((text) => text.includes('Echoed by the service: ')), label);
        assert.equal(got.asked > 0, redact === 'keeps' || redact === 'appends', label);
        kinds.add(obtain ? 'token' : 'no token');
      }
    }
  }
  assert.deepEqual(await realm.drain(), [], 'work still running after the driver settled touched the host');
  assert.deepEqual(realm.leaks(), [], 'the realm trapped a read, a call or a write');
  assert.deepEqual([...kinds].sort(), ['fails closed', 'no token', 'token']);
});
