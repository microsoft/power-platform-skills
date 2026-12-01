'use strict';
// Both real SDK bundles behind the compat entry, over a scripted Dataverse and a workspace store with injectable faults — the
// harness of compat-push-result-differential.test.js.
//
// `today`  the vendored bundle (scripts/vendor/cds-maker-sdk.v2.*.cjs), as lib/sdk-bundle.js runs it.
// `trial`  the bundle of a newer SDK, from the folder MODEL_APPS_TRIAL_SDK_VENDOR names (its cds-maker-sdk.v2.core.cjs and
//          .v2.node.cjs). Never copied into the plugin: a test that needs it skips, and says why, where the variable is unset.
// Each is loaded once per process; both install the same headless `window`, which each core only reads.
//
// Requests go through the plugin's own HTTP client (lib/sdk-http-client.js createAzHttpClient), so a send count is what the
// plugin's re-send rules make of an answer, not what a stub would. The scripted org answers each request by the first rule that
// matches it; a rule may answer a sequence (one entry per send) and may run a side effect (`onSend`), such as arming a store fault.
const fs = require('node:fs');
const path = require('node:path');
const { createAzHttpClient } = require('../../lib/sdk-http-client.js');
const { createCompatMakerSdkFactory } = require('../../../engine/compat/sdk-v1-over-v2.js');
const { makeTempDir } = require('./temp-dirs.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const TODAY_VENDOR = path.join(__dirname, '..', '..', 'vendor');
const TRIAL_ENV = 'MODEL_APPS_TRIAL_SDK_VENDOR';

const bundles = new Map();
function bundleAt(dir) {
  if (!bundles.has(dir)) {
    // The Node adapters first: they install the headless `window` the core reads while it loads.
    const node = require(path.join(dir, 'cds-maker-sdk.v2.node.cjs'));
    const v2 = require(path.join(dir, 'cds-maker-sdk.v2.core.cjs'));
    bundles.set(dir, { dir, node, v2, createMakerSdk: createCompatMakerSdkFactory(v2, { parseUrl: (text) => new URL(text) }) });
  }
  return bundles.get(dir);
}

const today = () => bundleAt(TODAY_VENDOR);
const trialDir = () => process.env[TRIAL_ENV] || null;
function trial() {
  const dir = trialDir();
  if (!dir) return null;
  for (const file of ['cds-maker-sdk.v2.core.cjs', 'cds-maker-sdk.v2.node.cjs']) {
    if (!fs.existsSync(path.join(dir, file))) throw new Error(`${TRIAL_ENV} names ${dir}, which has no ${file}`);
  }
  return bundleAt(path.resolve(dir));
}
const skipWithoutTrial = () => (trialDir() ? false : `${TRIAL_ENV} is not set: the newer SDK's bundle is not loaded (point it at a folder holding cds-maker-sdk.v2.core.cjs and cds-maker-sdk.v2.node.cjs)`);

const json = (statusCode, body, headers = {}) => ({ statusCode, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? '' : JSON.stringify(body) });
const dataverseError = (statusCode, code, message, headers = {}) => json(statusCode, { error: { code, message } }, headers);
const LOST = Object.freeze({ error: 'socket hang up' });

// A scripted org: `rules` are { method, path: RegExp, answer: answer | answer[] | (request) => answer, onSend? }. Each request keeps
// its headers, so an answer can depend on a precondition as Dataverse's does: a rule answering 412 must check the If-Match the SDK
// sent (headerOf), or an unconditional write would be "refused" here although the service would have applied it.
function scriptedOrg(rules) {
  const requests = [];
  const counts = new Map();
  async function request({ url, method, body, headers }) {
    const u = new URL(url);
    const at = decodeURIComponent(u.pathname + u.search).replace(/^\/api\/data\/v9\.\d+/, '');
    const sent = { method, path: at, body: typeof body === 'string' && body ? safeJson(body) : body, headers: { ...(headers || {}) } };
    requests.push(sent);
    const rule = rules.find((r) => (!r.method || r.method === method) && r.path.test(at));
    if (!rule) return json(200, { value: [] });
    const n = counts.get(rule) || 0;
    counts.set(rule, n + 1);
    if (rule.onSend) rule.onSend(sent, n);
    const answer = typeof rule.answer === 'function' ? rule.answer(sent, n) : Array.isArray(rule.answer) ? rule.answer[Math.min(n, rule.answer.length - 1)] : rule.answer;
    return answer;
  }
  return { request, requests, writes: () => requests.filter((r) => r.method !== 'GET'), sends: (method, re) => requests.filter((r) => r.method === method && re.test(r.path)).length };
}
function safeJson(text) { try { return JSON.parse(text); } catch { return text; } }
// A request header by name, as HTTP reads one: case-insensitive. Undefined when it was not sent.
function headerOf(sent, name) {
  const key = Object.keys(sent.headers || {}).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : sent.headers[key];
}
// EVERY value a request carried for a header name, in any casing. A socket library keeps one of several casings of a name (Node's keeps the
// last), so a check that reads only the first (headerOf) can pass for a request whose wire value is another one.
function headersOf(sent, name) {
  return Object.keys(sent.headers || {}).filter((k) => k.toLowerCase() === name.toLowerCase()).map((k) => sent.headers[k]);
}

// The workspace store of a bundle, with a fault that can be armed: while armed, every call of the store member `fault.on`
// (`writeTextAtomic`, failing as a full disk does, or `readText`, as a failing disk does) whose key `fault.only` matches —
// any key when it is unset — throws. So a push whose write the server acknowledged can be kept from recording it. `fault.code`
// replaces the error's code: 'ETIMEDOUT' (a network share that timed out) is the case that matters, because it is also a code the
// plugin's retry policy reads as a transport fault worth running again.
function faultyStore(bundle, dir) {
  const inner = bundle.node.createNodeWorkspaceStorage(dir);
  const fault = { armed: false, on: 'writeTextAtomic', only: null, code: null, failed: 0, paths: [] };
  const store = new Proxy(inner, {
    get(target, name) {
      const member = target[name];
      if (name === 'writeTextAtomic' || name === 'readText') {
        return async (...args) => {
          const at = [].concat(args[0]).join('/');
          if (name === 'writeTextAtomic') fault.paths.push(at);
          if (fault.armed && fault.on === name && (!fault.only || fault.only.test(at))) {
            fault.failed += 1;
            if (fault.code) throw Object.assign(new Error(`${fault.code}: the workspace store did not answer, ${name}`), { code: fault.code });
            throw name === 'readText'
              ? Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })
              : Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
          }
          return member.apply(target, args);
        };
      }
      return typeof member === 'function' ? member.bind(target) : member;
    },
  });
  return { store, fault };
}

// A compat SDK made by `bundle` over `org`, with a store whose fault the scenario arms. `httpClient` replaces the scripted org's
// (a stateful fake server's transport), and `pageCompiler` gives the SDK the vendored TypeScript compiler as lib/maker-sdk.js
// does, which a generative page's push needs.
async function sdkOver(bundle, org, options = {}) {
  const { httpClient: given, pageCompiler = false, ...rest } = options;
  const dir = makeTempDir('push-result-diff-');
  const { store, fault } = faultyStore(bundle, dir);
  const httpClient = given || createAzHttpClient(ORIGIN, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
  const make = pageCompiler ? require('../../lib/maker-sdk.js').withVendoredCompiler(bundle.createMakerSdk) : bundle.createMakerSdk;
  const sdk = make({ workspaceStorage: store, instanceUrl: ORIGIN, httpClient, ...rest });
  await sdk.initWorkspace();
  return { sdk, fault };
}

// A call's settled answer: the value it resolved with, or the error it threw.
async function settled(promise) {
  try { return { value: await promise }; } catch (error) { return { error }; }
}

module.exports = { ORIGIN, TRIAL_ENV, today, trial, skipWithoutTrial, scriptedOrg, headerOf, headersOf, sdkOver, settled, json, dataverseError, LOST };
