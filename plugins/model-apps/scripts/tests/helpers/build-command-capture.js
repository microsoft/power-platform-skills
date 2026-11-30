'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadCli } = require('./cli-harness.js');
const { makeTempDir } = require('./temp-dirs.js');
const { TOKEN } = require('./reach-cli.js');
const { seamRequires, seamInUse } = require('./old-route-seam.js');
const { engineAnswer } = require('./engine-answer.js');
const http = require('../../lib/sdk-http-client.js');
const createClient = http.createAzHttpClient;

const scripts = path.join(__dirname, '..', '..');
const realSdkBuild = require('../../lib/sdk-build.js');
const { entriesOver } = require('../../lib/sdk-build-entry.js');

// A test's build body is a `runSdkBuild` in the command's './lib/sdk-build.js'. The old host called that export; the engine route calls
// the body its entry closes over (createEngineEntry, lib/sdk-build-entry.js entriesOver), so on that route the same body is handed to
// the entry the way build-halt-settlement.test.js's engine arm hands it — unless the test made its own entry.
function engineBody(requires) {
  const sdk = requires['./lib/sdk-build.js'];
  if (!sdk || sdk.runSdkBuild === realSdkBuild.runSdkBuild || sdk.createEngineEntry !== realSdkBuild.createEngineEntry) return requires;
  return { ...requires, './lib/sdk-build.js': { ...sdk, createEngineEntry: entriesOver(sdk.runSdkBuild).createEngineEntry } };
}
const wirePath = (req) => decodeURIComponent(new URL(req.url).pathname).replace(/^\/api\/data\/v9\.\d/, '');
const json = (body, statusCode = 200) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

function watch(t, owner, member, before, after = () => {}) {
  const real = owner[member];
  t.mock.method(owner, member, function (...args) {
    before(args, this);
    const result = Reflect.apply(real, this, args);
    after(result, args, this);
    return result;
  });
}

// `script`'s command over captured client, socket and auth doubles. The build command runs on the host its invocation chooses, or on the
// old route seam when the test file opted into it (helpers/old-route-seam.js useOldRouteSeam). On the engine host an apply's root sends on
// a socket of its own, not through the captured client: that socket is answered by the same `request` (helpers/engine-answer.js), so
// `org` and the test's `request` hook answer the command whichever host runs it. `engine` is that answer: its `wire` and `tokens`.
function command(script, { org, argv, trace, request: onRequest, requires = {}, authVerdict = () => ({ ok: true }) }) {
  const request = async (req) => {
    const endpoint = wirePath(req);
    return (await onRequest?.(req, endpoint)) ?? org.request(req);
  };
  const offline = { request, getToken: () => TOKEN, sleep: async () => {} };
  const auth = loadCli(path.join(scripts, 'lib', 'dataverse-auth.js'));
  const cliClients = [];
  const engine = script === 'build-model-app.js' && !seamInUse() ? engineAnswer(request) : null;
  const cli = loadCli(path.join(scripts, script), {
    argv,
    env: { PATH: path.dirname(process.execPath), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    requires: {
      './host/node-transport.js': { nodeTransport(env) {
        assert.equal(env, org.origin);
        trace.push('transport');
        return offline;
      } },
      './lib/sdk-http-client.js': { ...http, createAzHttpClient(env, opts = {}) {
        const client = createClient(env, { ...opts, getToken: offline.getToken, sleep: offline.sleep });
        trace.push('client');
        cliClients.push({ opts, client });
        return client;
      } },
      './lib/dataverse-auth.js': { ...auth.exports,
        // On the engine route the sign-in check is handed the bootstrap's `request` (host/build-host-select.js engineBootstrap), and the
        // identity the changed-only flow reads later is the answer to the WhoAmI that check sent: so the check sends it, as the real one
        // does, before the verdict the test chose. A failed read stays the bootstrap's to report.
        async preflightAuth(env, opts) {
          trace.push('auth');
          assert.equal(opts.transport, offline);
          if (opts.request) await opts.request(env, 'GET', 'WhoAmI', null, { includeHeaders: true, ...opts.transport }).catch(() => {});
          return authVerdict();
        },
        async dataverseRequest(env, method, endpoint, body, opts) {
          assert.equal(opts.request, request);
          const answer = await request({ method, url: `${env}/api/data/v9.2/${endpoint}`, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
          return { status: answer.statusCode, data: JSON.parse(answer.body) };
        },
      },
      ...(script === 'build-model-app.js' ? seamRequires() : {}),
      ...(engine ? engine.host().modules : {}),
      ...(engine ? engineBody(requires) : requires),
    },
  });
  const push = cli.stderr.push.bind(cli.stderr);
  cli.stderr.push = (text) => {
    if (text.includes('✓ build complete')) trace.push('human complete');
    return push(text);
  };
  return { cli, cliClients, offline, engine, async run() {
    const stdoutStart = cli.stdout.length;
    const authOutStart = auth.stdout.length;
    const stderrStart = cli.stderr.length;
    const authErrStart = auth.stderr.length;
    let thrown;
    if (engine) engine.install();
    try { await cli.main(); } catch (e) {
      if (e.exitCode === undefined) {
        thrown = e;
        if (typeof cli.exports.reportMainFailure !== 'function') throw e;
        try { await cli.exports.reportMainFailure(e); } catch (exit) { if (exit.exitCode === undefined) throw exit; }
      }
    } finally {
      if (engine) engine.restore();
    }
    const stdout = auth.stdout.slice(authOutStart).join('') + cli.stdout.slice(stdoutStart).join('');
    const stderr = cli.stderr.slice(stderrStart).join('') + auth.stderr.slice(authErrStart).join('');
    const exit = cli.exitCode ?? auth.exitCode ?? 0;
    trace.push(`exit ${exit}`);
    return { exit, payload: stdout ? JSON.parse(stdout) : null, thrown, stderr };
  } };
}

function appFiles(spec, source = 'Kitchen') {
  const root = makeTempDir('build-command-');
  const workspace = path.join(root, '.maker-workspace');
  const specPath = path.join(root, 'app-spec.json');
  const pagePath = path.join(root, 'KitchenPage.tsx');
  const writePage = (text) => fs.writeFileSync(pagePath, `import * as React from 'react';\nexport default function KitchenPage() { return <div>${text}</div>; }\n`);
  fs.mkdirSync(workspace);
  fs.writeFileSync(specPath, JSON.stringify(spec));
  writePage(source);
  return { root, workspace, specPath, writePage };
}

module.exports = { appFiles, command, json, watch, wirePath };
