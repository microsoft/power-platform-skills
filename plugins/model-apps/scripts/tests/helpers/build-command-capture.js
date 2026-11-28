'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadCli } = require('./cli-harness.js');
const { makeTempDir } = require('./temp-dirs.js');
const { TOKEN } = require('./reach-cli.js');
const { ambientBuildRequires } = require('./ambient-build-route.js');
const http = require('../../lib/sdk-http-client.js');
const createClient = http.createAzHttpClient;

const scripts = path.join(__dirname, '..', '..');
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

// `script`'s command over the ambient host's captured client, socket and auth doubles; the build command's selection is made on the ambient
// route (helpers/ambient-build-route.js), the route those doubles are the edges of.
function command(script, { org, argv, trace, request: onRequest, requires = {}, authVerdict = () => ({ ok: true }) }) {
  const request = async (req) => {
    const endpoint = wirePath(req);
    return (await onRequest?.(req, endpoint)) ?? org.request(req);
  };
  const offline = { request, getToken: () => TOKEN, sleep: async () => {} };
  const auth = loadCli(path.join(scripts, 'lib', 'dataverse-auth.js'));
  const cliClients = [];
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
        preflightAuth(_env, opts) {
          trace.push('auth');
          assert.equal(opts.transport, offline);
          return authVerdict();
        },
        async dataverseRequest(env, method, endpoint, body, opts) {
          assert.equal(opts.request, request);
          const answer = await request({ method, url: `${env}/api/data/v9.2/${endpoint}`, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
          return { status: answer.statusCode, data: JSON.parse(answer.body) };
        },
      },
      ...(script === 'build-model-app.js' ? ambientBuildRequires() : {}),
      ...requires,
    },
  });
  const push = cli.stderr.push.bind(cli.stderr);
  cli.stderr.push = (text) => {
    if (text.includes('✓ build complete')) trace.push('human complete');
    return push(text);
  };
  return { cli, cliClients, offline, async run() {
    const stdoutStart = cli.stdout.length;
    const authOutStart = auth.stdout.length;
    const stderrStart = cli.stderr.length;
    const authErrStart = auth.stderr.length;
    let thrown;
    try { await cli.main(); } catch (e) {
      if (e.exitCode === undefined) {
        thrown = e;
        if (typeof cli.exports.reportMainFailure !== 'function') throw e;
        try { await cli.exports.reportMainFailure(e); } catch (exit) { if (exit.exitCode === undefined) throw exit; }
      }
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
