'use strict'; // @test area=download layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Signing in, on the download command line (download-model-app.js main → host/app-read-download.js). It words a token it could not
// get as the older read it replaced did (a missing Azure CLI, a slow one; the words asserted below are the older read's), asks a
// caller's transport for a fresh token after a 401 once, as the older client asked it, and runs the whole command as
// the one principal its first token was issued to (read from that token's own claims): a token the Azure CLI then hands out for
// another account faults the run, so nothing more is sent and nothing is written — where the older read went on as that account.
const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, appUniqueName } = require('../helpers/lifecycle-harness.js');
const { main } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
const { capturePrior, readForDownload } = require('../../../../../../plugins/model-apps/scripts/host/app-read-download.js');
const { createAzTokenSource, signInAhead, signInLoading, tokenPrincipal } = require('../../../../../../plugins/model-apps/scripts/host/node/engine-node-tokens.js');
const { runCase, EARLIER_SPEC } = require('../helpers/download-oracle.js');
const { measure } = require('../helpers/memory-budget.js');
const { installFakePac } = require('../helpers/fake-pac.js');
const { getAuthToken } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');

const roots = [];
test.after(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); roots.push(d); return d; };

let built = null;
async function builtApp() {
  if (built) return built;
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, tmp('dl-sign-in-'));
  const spec = kitchenSinkSpec();
  const step = await harness.build(spec);
  assert.equal(step.result.ok, true, JSON.stringify(step.result.steps || step.result));
  built = { org, harness, spec };
  return built;
}

// main, with the sign-in probe passed (it is not what these tests are about), its lines and results.
async function onRoute(argv, extra = {}) {
  const said = [];
  const results = [];
  const write = process.stderr.write;
  process.stderr.write = (text) => { said.push(String(text)); return true; };
  try {
    await main({
      argv,
      stderr: { write: (t) => { said.push(String(t)); return true; } },
      exit: () => {},
      emitResult: (ok, payload) => results.push({ ok, payload }),
      preflightAuth: async () => ({ ok: true }),
      ...extra,
    });
  } finally {
    process.stderr.write = write;
  }
  return { said: said.join(''), results };
}

// The process's environment with `changes` applied for the length of `body`, then put back as it was.
async function withEnv(changes, body) {
  const before = Object.fromEntries(Object.keys(changes).map((k) => [k, process.env[k]]));
  Object.assign(process.env, changes);
  try {
    return await body();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// A JWT-shaped synthetic token (not a credential) carrying the given claims: what an Azure CLI signed in as that principal prints.
const TENANT = '00000000-0000-0000-0000-0000000000aa';
const jwt = (claims) => [
  Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
  Buffer.from(JSON.stringify({ aud: 'https://contoso.crm.dynamics.com', ...claims })).toString('base64url'),
  'synthetic-signature-not-a-credential',
].join('.');
const MAKER = jwt({ tid: TENANT, oid: '00000000-0000-0000-0000-00000000000a' });
const TESTER = jwt({ tid: TENANT, oid: '00000000-0000-0000-0000-00000000000b' });

// A folder holding an Azure CLI that takes some three seconds to say nothing.
function slowCli() {
  const slow = tmp('dl-sign-in-slow-');
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(slow, 'az.cmd'), `@"${path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'ping.exe')}" -n 4 127.0.0.1 >nul\r\n`);
  } else {
    // By its full name, as ping.exe is above: PATH holds only this folder, so a bare `sleep` is not found and the CLI fails at once.
    fs.writeFileSync(path.join(slow, 'az'), '#!/bin/sh\n/bin/sleep 3\n');
    fs.chmodSync(path.join(slow, 'az'), 0o755);
  }
  return slow;
}

// The command starts its first token read before it loads the modules and the SDK its run needs, and loads them while the Azure CLI
// answers (host/node/engine-node-tokens.js signInAhead). What is pinned is the order, never a time: one start of the CLI, not waited for
// where it is started; the run's modules after it; the first connection after them, so after the token.
test('the command line starts the Azure CLI once, loads the run while it answers, and connects only then; the download is what it was', { timeout: 240000 }, async () => {
  const ran = await measure({
    command: 'download', input: 'small', traceGc: false,
    nodeFlags: ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'sign-in-order-preload.js')],
    env: (run) => ({ SIGN_IN_ORDER_FILE: path.join(run, 'order.txt') }),
    inspect: ({ run }) => ({
      order: fs.readFileSync(path.join(run, 'order.txt'), 'utf8').split('\n').filter(Boolean),
      spec: JSON.parse(fs.readFileSync(path.join(run, 'out', 'app-spec.json'), 'utf8')),
    }),
  });
  assert.equal(ran.status, 0, ran.stderr);
  const { order, spec } = ran.inspected;
  assert.deepEqual(order.filter((line) => line.startsWith('az ')), ['az spawn'], 'one start, and the command did not stand idle for it');
  const started = order.indexOf('az spawn');
  const connected = order.indexOf('connect');
  for (const file of ['engine/native-views.js', 'engine/operations/app-read.js', 'scripts/vendor/cds-maker-sdk.core.cjs']) {
    const loaded = order.indexOf(`load ${file}`);
    assert.ok(loaded > started && loaded < connected, `${file} loaded at ${loaded}, after the start at ${started} and before the first connection at ${connected}`);
  }
  assert.equal(ran.requests, 58, 'seven known collection names need no metadata lookup');
  assert.equal(spec.app.uniqueName, 'contoso_memoryreview');
});

test('the read started ahead says a missing and a slow Azure CLI in the words the check always had, and starts no second one', async () => {
  const cases = [
    ['missing', { PATH: tmp('dl-sign-in-ahead-nopath-') }, /Azure CLI \(`az`\) is not on PATH\. Install it from https:\/\/aka\.ms\/azure-cli and run `az login`\./],
    ['slow', { PATH: slowCli(), POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS: '1000' }, /`az account get-access-token` did not answer within 1 s\..*POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS=120000/],
  ];
  for (const [name, env, words] of cases) {
    await withEnv(env, async () => {
      const out = tmp(`dl-sign-in-ahead-${name}-`);
      const runs = [];
      const real = childProcess.spawnSync;
      childProcess.spawnSync = function counted(file, args, ...rest) { if (Array.isArray(args) && args.includes('--tree-call')) runs.push(args); return real.call(this, file, args, ...rest); };
      let ran;
      try {
        ran = await onRoute(['--env', `https://contoso-ahead-${name}.crm.dynamics.com`, '--app', 'contoso_app', '--out', out], { preflightAuth: undefined });
      } finally {
        childProcess.spawnSync = real;
      }
      assert.equal(ran.results.length, 1, ran.said);
      assert.equal(ran.results[0].ok, false);
      assert.match(ran.results[0].payload.error, words, JSON.stringify(ran.results[0].payload));
      assert.deepEqual(runs, [], `${name}: the read is not made again`);
      assert.deepEqual(fs.readdirSync(out), []);
    });
  }
});

// The one use of the answer, and what is asked otherwise: over an Azure CLI of the test's own on PATH, which prints a new token each time.
test('the read started ahead answers the first ask alone; asked too soon it fails without a second start, and with the token held nothing starts', async () => {
  const bin = tmp('dl-sign-in-ahead-once-');
  const az = installFakePac(bin, { name: 'az', responses: [{ match: ['account', 'get-access-token'], stdout: 'ahead-token-{{generation}}-0123456789\n' }] });
  await withEnv({ PATH: bin, FAKE_PAC_CONFIG: az.configPath }, async () => {
    const env = 'https://contoso-ahead-once.crm.dynamics.com';
    const ahead = signInAhead(env);
    ahead.begin();
    ahead.begin();
    await ahead.settled();
    const first = ahead.getToken(env);
    assert.match(first, /^ahead-token-/);
    assert.equal(ahead.getToken(env), first, 'the process holds it');
    assert.equal(az.calls().length, 1);
    assert.equal(signInAhead(env), null, 'nothing to start for a token the process holds');
    assert.notEqual(ahead.getToken(env, { fresh: true }), first, 'a fresh token is the CLI asked again');
    assert.equal(az.calls().length, 2);
    const soon = signInAhead('https://contoso-ahead-soon.crm.dynamics.com');
    soon.begin();
    assert.equal(soon.getToken('https://contoso-ahead-soon.crm.dynamics.com'), null, 'not yet answered');
    await soon.settled();
    assert.equal(az.calls().length, 3, 'one start for it, no second');
    assert.equal(signInAhead('https://contoso.example.com/not-an-origin'), null, 'no CLI is started for what is no environment');
  });
});

for (const route of ['verify', 'download']) {
  test(`${route}: a cached first token does not leave the early answer available for a 401 refresh`, async () => {
    const bin = tmp('sign-in-memo-race-');
    const env = route === 'verify' ? 'https://contoso-verify-memo-race.crm.dynamics.com' : 'https://contoso-download-memo-race.crm.dynamics.com';
    const first = 'account-b-cached-token';
    const renewed = 'account-b-renewed-token';
    const az = installFakePac(bin, { name: 'az', responses: [{ match: ['account', 'get-access-token'], sequence: [
      { stdout: 'account-a-unused-token\n' }, { stdout: `${renewed}\n` },
    ] }] });
    await withEnv({ PATH: bin, FAKE_PAC_CONFIG: az.configPath }, async () => {
      const otherCaller = () => assert.equal(getAuthToken(env, { exec: () => first }), first);
      let getToken;
      if (route === 'verify') {
        const ahead = signInAhead(env);
        ahead.begin();
        await ahead.settled();
        otherCaller();
        getToken = ahead.getToken;
      } else {
        ({ getToken } = await signInLoading(env, otherCaller));
      }
      assert.equal(getToken(env), first, 'the first request uses the process cache');
      assert.equal(getToken(env, { fresh: true }), renewed, 'a 401 always asks the CLI again');
      assert.equal(az.calls().length, 2, 'the unused read and the forced refresh each start one CLI');
    });
  });
}

test('download: a failed fresh first read cannot leave the early answer for the next run', async () => {
  const bin = tmp('sign-in-fresh-first-');
  const env = 'https://contoso-download-fresh-first.crm.dynamics.com';
  const az = installFakePac(bin, { name: 'az', responses: [{ match: ['account', 'get-access-token'], sequence: [
    { stdout: 'account-a-unused-token\n' }, { stdout: '' }, { stdout: 'account-b-renewed-token\n' },
  ] }] });
  await withEnv({ PATH: bin, FAKE_PAC_CONFIG: az.configPath }, async () => {
    const { getToken, source } = await signInLoading(env, () => {});
    assert.equal(getToken(env, { fresh: true }), null);
    assert.equal(az.calls().length, 2);
    source.openRun();
    assert.equal(getToken(env), 'account-b-renewed-token');
    assert.equal(az.calls().length, 3);
  });
});

// Each test signs in to an environment of its own: the process remembers a token per environment (host/dataverse-auth.js).
test('no Azure CLI on PATH: it says so, with how to install it, and writes nothing', async () => {
  const emptyPath = tmp('dl-sign-in-nopath-');
  await withEnv({ PATH: emptyPath }, async () => {
    {
      const route = 'engine';
      const out = tmp('dl-sign-in-missing-');
      const ran = await onRoute(['--env', 'https://contoso-engine-missing.crm.dynamics.com', '--app', 'contoso_app', '--out', out]);
      assert.equal(ran.results.length, 1, `${route}: ${ran.said}`);
      assert.equal(ran.results[0].ok, false, route);
      assert.match(ran.results[0].payload.error, /Azure CLI \(`az`\) is not on PATH\. Install it from https:\/\/aka\.ms\/azure-cli and run `az login`\./, `${route}: ${JSON.stringify(ran.results[0].payload)}`);
      assert.deepEqual(fs.readdirSync(out), [], route);
    }
  });
});

test('an Azure CLI that does not answer in time: it says how long it was given and how to allow it longer', async () => {
  const slow = slowCli();
  await withEnv({ PATH: slow, POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS: '1000' }, async () => {
    {
      const route = 'engine';
      const out = tmp('dl-sign-in-timeout-');
      const ran = await onRoute(['--env', 'https://contoso-engine-slow.crm.dynamics.com', '--app', 'contoso_app', '--out', out]);
      assert.equal(ran.results.length, 1, `${route}: ${ran.said}`);
      assert.equal(ran.results[0].ok, false, route);
      assert.match(ran.results[0].payload.error, /`az account get-access-token` did not answer within 1 s\..*POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS=120000/, `${route}: ${JSON.stringify(ran.results[0].payload)}`);
      assert.deepEqual(fs.readdirSync(out), [], route);
    }
  });
});

test('a 401 on the first request: it asks the caller\'s transport for a fresh token once, as the older client asked, and finishes', async () => {
  const { org, harness, spec } = await builtApp();
  {
    const route = 'engine';
    const asked = [];
    const base = harness.commandLineTransport();
    let refused = false;
    const transport = {
      ...base,
      getToken: (origin, options) => { asked.push(options && options.fresh === true); return base.getToken(origin, options); },
      request: async (req) => {
        if (!refused) { refused = true; return { statusCode: 401, headers: {}, body: '' }; }
        return base.request(req);
      },
    };
    const ran = await onRoute(['--env', org.origin, '--app', appUniqueName(spec), '--out', tmp('dl-sign-in-401-')], { transport });
    assert.equal(ran.results.length, 1, `${route}: ${ran.said}`);
    assert.equal(ran.results[0].ok, true, `${route}: ${JSON.stringify(ran.results[0].payload)}`);
    assert.equal(asked.filter(Boolean).length, 1, `${route}: ${JSON.stringify(asked)}`);
    assert.equal(asked[0], false, route);
  }
});

test('the command line: another account signed in while it runs, and a 401 asks for a fresh token — nothing more is sent, nothing is replaced, and it says to run it again', async () => {
  const root = tmp('dl-sign-in-spawned-');
  const sitemapRead = /\/sitemaps[?(]/;
  let refused = null;
  const ran = await runCase({
    name: 'account-changes', app: 'kitchen', extra: [], token: MAKER, earlier: { form: 'ordinary', text: EARLIER_SPEC },
    // The first read of the sitemap is refused (401) once the Azure CLI has been signed in as another account: the command asks it
    // for a fresh token, and it hands out the other account's.
    answers: ({ az }) => async (req, ask) => {
      if (refused !== null || !sitemapRead.test(req.url)) return ask();
      const config = JSON.parse(fs.readFileSync(az.configPath, 'utf8'));
      config.responses[0].stdout = `${TESTER}\n`;
      fs.writeFileSync(az.configPath, JSON.stringify(config));
      refused = req.url;
      return { statusCode: 401, headers: {}, body: '' };
    },
  }, { root });
  const { record } = ran;
  assert.equal(record.exit, 1, record.stderr);
  const answer = JSON.parse(record.stdout);
  assert.equal(answer.code, 'IDENTITY_CHANGED', record.stdout);
  assert.match(answer.error, /Run the operation again/);
  const at = record.requests.findIndex((line) => sitemapRead.test(line));
  assert.ok(at >= 0, 'the sitemap was asked for');
  assert.deepEqual(record.requests.slice(at + 1), [], 'no request leaves once the other account\'s token was refused');
  assert.ok(!JSON.stringify(record).includes(TESTER), 'the other account\'s token is never sent');
  assert.deepEqual(Object.keys(record.files).filter((name) => name.startsWith('out/')), ['out/', 'out/app-spec.json']);
  assert.equal(record.files['out/app-spec.json'].text, EARLIER_SPEC);
});

// The read of the authored columns by name (engine/features/tables/download-column-options.js) is one the download can do without, so it is
// sent once: a token refused there is not renewed, and an account the Azure CLI was switched to meanwhile is never met by it.
test('the command line: another account signed in while it runs, and a 401 to the columns asked for by name alone — the CLI is not asked, and the download is the one without the 401', async () => {
  const root = tmp('dl-sign-in-optional-');
  const LIST = /\/Attributes\/Microsoft\.Dynamics\.CRM\.StringAttributeMetadata\?\$select=LogicalName,MaxLength,FormatName,AutoNumberFormat(&\$filter=[^&]*|&\$skiptoken=2)?$/;
  const run = async (refuse) => {
    let refused = 0;
    const { record } = await runCase({
      name: 'account-changes-by-name', app: 'kitchen', extra: [], token: MAKER, earlier: { form: 'ordinary', text: EARLIER_SPEC },
      answers: ({ az }) => async (req, ask) => {
        const at = LIST.exec(req.url);
        if (!at) return ask();
        // Page two, which the fake does not page: the list again.
        if (at[1] && !at[1].startsWith('&$filter')) { req.url = req.url.slice(0, -at[1].length); return ask(); }
        if (at[1]) {
          if (!refuse) return ask();
          const config = JSON.parse(fs.readFileSync(az.configPath, 'utf8'));
          config.responses[0].stdout = `${TESTER}\n`;
          fs.writeFileSync(az.configPath, JSON.stringify(config));
          refused += 1;
          return { statusCode: 401, headers: {}, body: '' };
        }
        const whole = await ask();
        const body = typeof whole.body === 'string' || Buffer.isBuffer(whole.body) ? JSON.parse(whole.body) : whole.body;
        return { ...whole, body: JSON.stringify({ ...body, '@odata.nextLink': `${req.url}&$skiptoken=2` }) };
      },
    }, { root });
    return { record, refused };
  };
  const plain = await run(false);
  const switched = await run(true);
  assert.equal(plain.record.exit, 0, plain.record.stderr);
  assert.ok(switched.refused >= 1);
  // Each run builds its own fake, which mints its own record ids: compared with the ids masked. How many requests each sent is compared below.
  const masked = (record) => JSON.parse(JSON.stringify({ ...record, requests: null, sockets: null }).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>'));
  assert.deepEqual(masked(switched.record), masked(plain.record));
  assert.equal(switched.record.requests.length, plain.record.requests.length + switched.refused, 'the page each first page named, once more, and nothing else');
});

// The sign-in check (host/dataverse-auth.js preflightAuth, a WhoAmI) is the command's first request: its token is the command's first
// token, and a 401 there asks for a fresh one through the same source as every later request. The older read went on as whoever the
// Azure CLI then named.
test('the command line: another account signed in before the sign-in check is answered, and its 401 asks for a fresh token — it stops there, sends nothing more, replaces nothing, and says to run it again', async () => {
  const root = tmp('dl-sign-in-preflight-');
  const whoAmI = /\/WhoAmI\b/;
  let refused = false;
  const { record } = await runCase({
    name: 'account-changes-at-sign-in', app: 'kitchen', extra: [], token: MAKER, earlier: { form: 'ordinary', text: EARLIER_SPEC },
    answers: ({ az }) => async (req, ask) => {
      if (refused || !whoAmI.test(req.url)) return ask();
      const config = JSON.parse(fs.readFileSync(az.configPath, 'utf8'));
      config.responses[0].stdout = `${TESTER}\n`;
      fs.writeFileSync(az.configPath, JSON.stringify(config));
      refused = true;
      return { statusCode: 401, headers: {}, body: '' };
    },
  }, { root });
  assert.ok(refused, 'the sign-in check was sent');
  assert.equal(record.exit, 1, record.stderr);
  const answer = JSON.parse(record.stdout);
  assert.equal(answer.code, 'IDENTITY_CHANGED', record.stdout);
  assert.match(answer.error, /Run the operation again/);
  assert.equal(record.requests.length, 1, `only the refused sign-in check was sent: ${JSON.stringify(record.requests)}`);
  assert.match(record.requests[0], whoAmI);
  assert.ok(!JSON.stringify(record).includes(TESTER), 'the other account\'s token is never sent');
  assert.deepEqual(Object.keys(record.files).filter((name) => name.startsWith('out/')), ['out/', 'out/app-spec.json']);
  assert.equal(record.files['out/app-spec.json'].text, EARLIER_SPEC);
});

// A token that names no principal, before or between two that name different ones: the command's principal is the first NAMED one,
// so the third token, another account's, is refused before it is sent.
for (const [label, first, second] of [['a token that names no principal first', 'opaque-token-of-a-sign-in-0123456789', MAKER], ['a token that names no principal between two accounts', MAKER, 'opaque-token-of-a-sign-in-0123456789']]) {
  test(`the command line, ${label}: the other account's token is never sent, and it says to run it again`, async () => {
    const root = tmp('dl-sign-in-unnamed-');
    const sitemapRead = /\/sitemaps[?(]/;
    let refusals = 0;
    const { record } = await runCase({
      name: 'account-changes-unnamed', app: 'kitchen', extra: [], token: first, earlier: { form: 'ordinary', text: EARLIER_SPEC },
      // The sign-in check is refused once (the CLI then hands out `second`) and the first sitemap read once (then TESTER's).
      answers: ({ az }) => async (req, ask) => {
        const at = refusals === 0 ? /\/WhoAmI\b/ : refusals === 1 ? sitemapRead : null;
        if (!at || !at.test(req.url)) return ask();
        const config = JSON.parse(fs.readFileSync(az.configPath, 'utf8'));
        config.responses[0].stdout = `${refusals === 0 ? second : TESTER}\n`;
        fs.writeFileSync(az.configPath, JSON.stringify(config));
        refusals += 1;
        return { statusCode: 401, headers: {}, body: '' };
      },
    }, { root });
    // What the command did, in every message below: this test once failed on one CI runner (ubuntu, Node 20) with one refusal
    // instead of two, and that failure said nothing more — the exit, its words and the requests tell where the run stopped.
    const ran = JSON.stringify({ exit: record.exit, stdout: record.stdout, stderr: record.stderr, requests: record.requests });
    // The sign-in rule first, so a failure of the count below still says whether the rule held.
    assert.ok(!JSON.stringify(record).includes(TESTER), `the other account's token is never sent: ${ran}`);
    assert.equal(refusals, 2, `both refusals were sent: ${ran}`);
    assert.equal(record.exit, 1, ran);
    assert.equal(JSON.parse(record.stdout).code, 'IDENTITY_CHANGED', ran);
    const at = record.requests.findIndex((line) => sitemapRead.test(line));
    assert.deepEqual(record.requests.slice(at + 1), [], 'no request leaves once the other account\'s token was refused');
    assert.equal(record.files['out/app-spec.json'].text, EARLIER_SPEC);
  });
}

test('the command line, no Azure CLI at the sign-in check: it says so with how to install it, as the older read did, and sends nothing', async () => {
  const root = tmp('dl-sign-in-preflight-missing-');
  const { record } = await runCase({
    name: 'no-az-at-sign-in', app: 'kitchen', extra: [],
    answers: ({ bin }) => {
      for (const name of fs.readdirSync(bin)) if (/^az(\.cmd)?$/.test(name)) fs.rmSync(path.join(bin, name));
      return undefined;
    },
  }, { root });
  assert.equal(record.exit, 1, record.stderr);
  assert.match(JSON.parse(record.stdout).error, /Could not get an Azure CLI token for https:\/\/[^:]+: Azure CLI \(`az`\) is not on PATH\. Install it from https:\/\/aka\.ms\/azure-cli and run `az login`\./, record.stdout);
  assert.deepEqual(record.requests, []);
});

// The Azure CLI as the command line's run reads it (host/node/engine-node-tokens.js), signed in as `first` and then as whoever the test
// switches it to: the token the sign-in probe left in the process is the first one's, and the CLI prints the signed-in one's.
function switchingSignIn(origin, first = MAKER) {
  let signedIn = first;
  let asked = 0;
  assert.equal(getAuthToken(origin, { exec: () => signedIn, fresh: true }), first);
  const tokens = createAzTokenSource({ exec: () => { asked += 1; return signedIn; }, reuseProcessToken: true });
  return { tokens, switchTo: (token) => { signedIn = token; }, asked: () => asked };
}
const bearers = (ran, token) => ran.sent.filter((s) => s.auth === `Bearer ${token}`);

async function readAs({ org, harness, appArg, sign, onRequest }) {
  const base = harness.commandLineTransport();
  const sent = [];
  const transport = {
    ...base,
    request: async (req) => {
      const auth = Object.entries(req.headers || {}).find(([k]) => k.toLowerCase() === 'authorization');
      sent.push({ url: req.url, auth: auth ? auth[1] : null });
      const answer = await onRequest(req, sent.length);
      return answer || base.request(req);
    },
  };
  const outDir = tmp('dl-sign-in-shim-');
  const said = [];
  const answered = await readForDownload({
    env: org.origin, appArg, outDir, prior: await capturePrior(outDir), transport, tokens: sign.tokens,
    options: { allowLossy: false, resetPageKeys: false, includeCapabilities: false },
    stderr: { write: (t) => { said.push(String(t)); return true; } },
  });
  return { answered, sent, outDir, said: said.join('') };
}

test('the account changes after the probe and a 401 asks for a fresh token: the other account\'s token is refused, nothing more is sent, and the run stops', async () => {
  const { org, harness, spec } = await builtApp();
  const sign = switchingSignIn(org.origin);
  sign.switchTo(TESTER);
  const ran = await readAs({ org, harness, appArg: appUniqueName(spec), sign, onRequest: async (_req, n) => (n === 1 ? { statusCode: 401, headers: {}, body: '' } : null) });
  // The one request sent is the refused one: the client still holds the first account's token, and the faulted run sends no other.
  assert.deepEqual(ran.sent.map((s) => s.auth), [`Bearer ${MAKER}`]);
  assert.equal(ran.answered[0], false);
  assert.equal(ran.answered[1].code, 'IDENTITY_CHANGED', JSON.stringify(ran.answered[1]));
  assert.match(ran.answered[1].error, /Run the operation again/);
  assert.deepEqual(fs.readdirSync(ran.outDir), []);
});

test('an app named by its display name: the run opened again for the app it found signs with the command\'s token, and asks the Azure CLI for none', async () => {
  const { org, harness, spec } = await builtApp();
  const sign = switchingSignIn(org.origin);
  let switchedAt = null;
  const ran = await readAs({
    org, harness, appArg: spec.app.name, sign,
    onRequest: async (req, n) => {
      if (switchedAt === null && decodeURIComponent(req.url).includes('$filter=name eq \'')) { sign.switchTo(TESTER); switchedAt = n; }
      return null;
    },
  });
  assert.equal(ran.answered[0], true, JSON.stringify(ran.answered[1]));
  assert.ok(switchedAt !== null && ran.sent.length > switchedAt, JSON.stringify(ran.sent.map((s) => s.url)));
  assert.deepEqual(bearers(ran, MAKER).length, ran.sent.length, 'every request signed with the command\'s token');
  assert.equal(sign.asked(), 0, 'the sign-in probe\'s token served both runs');
});

test('the command line, an app named by its display name, the Azure CLI gone once the app was found: it finishes on the token it holds, as the older read did', async () => {
  const root = tmp('dl-sign-in-gone-');
  let removed = false;
  const { record } = await runCase({
    name: 'az-disappears', app: 'kitchen', extra: [], byDisplayName: true,
    answers: ({ bin }) => async (req, ask) => {
      if (!removed && decodeURIComponent(req.url).includes('$filter=name eq \'')) {
        for (const name of fs.readdirSync(bin)) if (/^az(\.cmd)?$/.test(name)) fs.rmSync(path.join(bin, name));
        removed = true;
      }
      return ask();
    },
  }, { root });
  assert.ok(removed, 'the app was looked up by its display name');
  assert.equal(record.exit, 0, record.stderr);
  assert.equal(JSON.parse(record.stdout).ok, true, record.stdout);
});

// The older read kept the sign-in's token until the service refused it (host/dataverse-auth.js authTokenMemo): however near its
// expiry, it never asked the Azure CLI again unless a 401 did. The command line does the same: one CLI call, one bearer on every
// request, and so the download still finishes when the CLI is gone once the sign-in was checked.
const authorizations = (record) => [...new Set(Object.values(record.headerSets).flat().filter((pair) => /^authorization:/i.test(pair)))];
const soon = (seconds) => jwt({ tid: TENANT, oid: '00000000-0000-0000-0000-00000000000a', exp: Math.floor(Date.now() / 1000) + seconds });

test('the command line, a token that expires in 30 s and is never refused: one Azure CLI call and one bearer, by unique name, id and display name, and it finishes with the CLI gone after sign-in', async () => {
  for (const named of ['uniqueName', 'byId', 'byDisplayName']) {
    const root = tmp(`dl-sign-in-expiring-${named}-`);
    const token = soon(30);
    let fake = null;
    let removed = false;
    const { record } = await runCase({
      name: `expiring-${named}`, app: 'kitchen', extra: [], token, ...(named === 'uniqueName' ? {} : { [named]: true }),
      answers: ({ az, bin }) => { fake = az; return async (req, ask) => {
        if (!removed && !req.url.includes('/WhoAmI')) {
          for (const name of fs.readdirSync(bin)) if (/^az(\.cmd)?$/.test(name)) fs.rmSync(path.join(bin, name));
          removed = true;
        }
        return ask();
      }; },
    }, { root });
    assert.ok(removed, named);
    assert.equal(record.exit, 0, `${named}: ${record.stdout}${record.stderr}`);
    assert.equal(JSON.parse(record.stdout).ok, true, named);
    assert.equal(fake.calls().length, 1, `${named}: the Azure CLI was asked once`);
    assert.deepEqual(authorizations(record), [`Authorization: Bearer ${token}`], named);
  }
});

test('the command line, an app named by its display name, a throttled lookup whose wait takes the token inside five minutes of its expiry: the run opened again signs with the token it holds', async () => {
  const root = tmp('dl-sign-in-expiring-reopen-');
  const token = soon(303);
  let fake = null;
  let throttled = false;
  let removed = false;
  const lookup = (req) => decodeURIComponent(req.url).includes('$filter=name eq \'');
  const { record } = await runCase({
    name: 'expiring-reopen', app: 'kitchen', extra: [], token, byDisplayName: true,
    answers: ({ az, bin }) => { fake = az; return async (req, ask) => {
      if (!throttled && lookup(req)) { throttled = true; return { statusCode: 429, headers: { 'retry-after': '4' }, body: '' }; }
      if (throttled && !removed && lookup(req)) {
        for (const name of fs.readdirSync(bin)) if (/^az(\.cmd)?$/.test(name)) fs.rmSync(path.join(bin, name));
        removed = true;
      }
      return ask();
    }; },
  }, { root });
  assert.ok(throttled && removed);
  assert.equal(record.exit, 0, `${record.stdout}${record.stderr}`);
  assert.equal(JSON.parse(record.stdout).ok, true);
  assert.equal(fake.calls().length, 1, 'the Azure CLI was asked once');
  assert.deepEqual(authorizations(record), [`Authorization: Bearer ${token}`]);
});

test('tokens that name no principal (not a JWT) compare by nothing: a refreshed one is accepted, as the older read accepted it', async () => {
  const { org, harness, spec } = await builtApp();
  const sign = switchingSignIn(org.origin, 'opaque-token-of-a-sign-in-0123456789');
  sign.switchTo('another-opaque-token-0123456789');
  const ran = await readAs({ org, harness, appArg: appUniqueName(spec), sign, onRequest: async (_req, n) => (n === 1 ? { statusCode: 401, headers: {}, body: '' } : null) });
  assert.equal(ran.answered[0], true, JSON.stringify(ran.answered[1]));
  assert.equal(ran.sent[0].auth, 'Bearer opaque-token-of-a-sign-in-0123456789');
  assert.equal(ran.sent[1].auth, 'Bearer another-opaque-token-0123456789');
});

// Only two principals the command can name are compared: a token that names none, followed by one that names a principal or the
// other way round, is accepted as the older read accepted every token — a limit of the comparison, not a check.
test('a sign-in whose tokens name a principal in one and none in the other: accepted either way round, as the older read accepted it', async () => {
  const { org, harness, spec } = await builtApp();
  for (const [first, refreshed] of [['opaque-token-of-a-sign-in-0123456789', MAKER], [MAKER, 'opaque-token-of-a-sign-in-0123456789'], ['opaque-token-of-a-sign-in-0123456789', TESTER]]) {
    const sign = switchingSignIn(org.origin, first);
    sign.switchTo(refreshed);
    const ran = await readAs({ org, harness, appArg: appUniqueName(spec), sign, onRequest: async (_req, n) => (n === 1 ? { statusCode: 401, headers: {}, body: '' } : null) });
    assert.equal(ran.answered[0], true, JSON.stringify(ran.answered[1]));
    assert.deepEqual([ran.sent[0].auth, ran.sent[1].auth], [`Bearer ${first}`, `Bearer ${refreshed}`]);
  }
});

// The command's principal is the first one a token NAMES: a token that names none never becomes it, so an unidentified token
// before or between two named ones cannot let the second account through as if it were the first.
test('a token that names no principal, then two that name different ones, in either order: the second account\'s token is refused before it is sent', async () => {
  const { org, harness, spec } = await builtApp();
  const OPAQUE = 'opaque-token-of-a-sign-in-0123456789';
  for (const tokens of [[OPAQUE, MAKER, TESTER], [MAKER, OPAQUE, TESTER]]) {
    const sign = switchingSignIn(org.origin, tokens[0]);
    // The first request is refused and its retry answered with the second token; the next one is refused and the CLI then hands
    // out the third.
    const ran = await readAs({ org, harness, appArg: appUniqueName(spec), sign, onRequest: async (_req, n) => {
      if (n === 1) { sign.switchTo(tokens[1]); return { statusCode: 401, headers: {}, body: '' }; }
      if (n === 3) { sign.switchTo(tokens[2]); return { statusCode: 401, headers: {}, body: '' }; }
      return null;
    } });
    assert.deepEqual(ran.sent.map((s) => s.auth), [tokens[0], tokens[1], tokens[1]].map((t) => `Bearer ${t}`), tokens.join(' → '));
    assert.equal(ran.answered[0], false);
    assert.equal(ran.answered[1].code, 'IDENTITY_CHANGED', JSON.stringify(ran.answered[1]));
    assert.deepEqual(fs.readdirSync(ran.outDir), []);
  }
});

// A token names its principal by tenant and object id, or, with no object id, by tenant and subject; the client application
// (`appid` in a v1.0 token, `azp` in a v2.0 one) is not the principal: two users of one application are two principals, and an
// app-only token carries its service principal's object id.
test('an app-only sign-in: a fresh token for the same service principal is accepted however it names its application, one for another stops the run', async () => {
  const { org, harness, spec } = await builtApp();
  const SP = '00000000-0000-0000-0000-0000000000c1';
  const app = (oid, claims) => jwt({ tid: TENANT, oid, idtyp: 'app', ...claims });
  for (const [refreshed, accepted] of [[app(SP, { azp: '11111111-1111-1111-1111-111111111111', uti: 'second' }), true], [app('00000000-0000-0000-0000-0000000000c2', { appid: '11111111-1111-1111-1111-111111111111', uti: 'second' }), false]]) {
    const sign = switchingSignIn(org.origin, app(SP, { appid: '11111111-1111-1111-1111-111111111111', uti: 'first' }));
    sign.switchTo(refreshed);
    const ran = await readAs({ org, harness, appArg: appUniqueName(spec), sign, onRequest: async (_req, n) => (n === 1 ? { statusCode: 401, headers: {}, body: '' } : null) });
    assert.equal(ran.answered[0], accepted, JSON.stringify(ran.answered[1]));
    if (accepted) assert.equal(ran.sent[1].auth, `Bearer ${refreshed}`);
    else assert.deepEqual([ran.sent.length, ran.answered[1].code, fs.readdirSync(ran.outDir)], [1, 'IDENTITY_CHANGED', []]);
  }
});

test('a delegated sign-in whose tokens carry no object id: another user of the same application is another account, and the run stops', async () => {
  const { org, harness, spec } = await builtApp();
  const user = (sub) => jwt({ tid: TENANT, sub, azp: '11111111-1111-1111-1111-111111111111', scp: 'user_impersonation' });
  const sign = switchingSignIn(org.origin, user('subject-of-the-maker'));
  sign.switchTo(user('subject-of-the-tester'));
  const ran = await readAs({ org, harness, appArg: appUniqueName(spec), sign, onRequest: async (_req, n) => (n === 1 ? { statusCode: 401, headers: {}, body: '' } : null) });
  assert.deepEqual([ran.answered[0], ran.sent.length, ran.answered[1].code, fs.readdirSync(ran.outDir)], [false, 1, 'IDENTITY_CHANGED', []], JSON.stringify(ran.answered[1]));
});

test('the principal of a token: its tenant and subject, compared as a digest; anything else is unidentified', () => {
  const oid = '00000000-0000-0000-0000-00000000000a';
  const of = tokenPrincipal(jwt({ tid: TENANT, oid, exp: 1 }));
  assert.equal(tokenPrincipal(jwt({ tid: TENANT, oid, exp: 2, uti: 'other' })), of, 'the same principal, whatever else the token says');
  assert.ok(!of.includes(oid) && !of.includes(TENANT), 'the claims are not kept');
  assert.notEqual(tokenPrincipal(jwt({ tid: TENANT, oid: '00000000-0000-0000-0000-00000000000b' })), of);
  assert.notEqual(tokenPrincipal(jwt({ tid: '00000000-0000-0000-0000-0000000000bb', oid })), of);
  assert.equal(tokenPrincipal(jwt({ tid: TENANT, oid, appid: 'x' })), of, 'a user token is named by its object id');
  assert.equal(tokenPrincipal(jwt({ tid: TENANT, oid, azp: 'y' })), of, 'nor by the application it was issued through');
  assert.equal(tokenPrincipal(jwt({ tid: TENANT, oid, sub: 's1' })), tokenPrincipal(jwt({ tid: TENANT, oid, sub: 's2' })), 'the object id names it when present');
  assert.equal(tokenPrincipal(jwt({ tid: TENANT, sub: 's1', azp: 'x' })), tokenPrincipal(jwt({ tid: TENANT, sub: 's1', azp: 'y' })), 'without one, the subject');
  assert.notEqual(tokenPrincipal(jwt({ tid: TENANT, sub: 's1', azp: 'x' })), tokenPrincipal(jwt({ tid: TENANT, sub: 's2', azp: 'x' })), 'two users of one application');
  assert.notEqual(tokenPrincipal(jwt({ tid: TENANT, sub: oid })), of, 'a subject is not an object id');
  for (const opaque of ['not-a-jwt', 'a.b.c', jwt({ oid }), jwt({ tid: TENANT }), jwt({ tid: TENANT, appid: 'x' }), jwt({ tid: TENANT, azp: 'x' }), `x.${Buffer.from('[1]').toString('base64url')}.y`, null]) {
    assert.equal(tokenPrincipal(opaque), 'unidentified', String(opaque));
  }
});
