'use strict';
// One download scenario in a process of its own, for download-managed-on-demand.test.js: what the managed restore's modules
// (MANAGED_MODULES, the ten scripts/host/app-read-download.js loads only for --include-managed) do to a download, in a module cache
// no other test has filled. Prints ONE JSON line on stdout and exits 0 whatever the download did.
//
//   node managed-load-probe.js <scenario> <outDir> <store> [--damage <file>] [--stage-owner <pid>]
//
//   whoami   a managed download (main, --include-managed --managed-manifest <store>) over a transport that answers WhoAmI and
//            404s the rest: { first, loadedAtFirst } - the first request's path and which of the ten were loaded when it was sent
//   double   a managed download handed a double of the older read (makeDownloadSdk): { error, requests, emitted }
//   prior    a managed download whose <outDir> holds an earlier spec that cannot be read: { error, requests, emitted }
//   direct   scripts/host/app-read-download.js readForDownload called directly with managed options: { error, requests }
//
// --damage <file> makes every load of scripts/host/<file> (or scripts/<file>) throw, as a damaged installation would, before the
// scenario loads anything of the plugin: what a scenario then reports is where that load failed, and what had happened before.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const MANAGED_MODULES = Object.freeze([
  'scripts/host/declared-form-io.js', 'scripts/host/declared-dashboard-io.js', 'scripts/host/declared-rule-io.js', 'scripts/host/declared-bpf-io.js',
  'scripts/host/declared-view-io.js', 'scripts/host/declared-chart-io.js', 'scripts/host/declared-configuration-io.js',
  'scripts/host/managed-restore-report.js', 'scripts/host/managed-fragments.js', 'scripts/list-connections.js',
]);
const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const pluginFile = (rel) => path.join(path.resolve(PLUGIN_ROOT), ...rel.split('/'));

function damage(name) {
  const broken = new Set([pluginFile(`scripts/host/${name}`), pluginFile(`scripts/${name}`)].map((f) => f.toLowerCase()));
  const realLoad = Module._load;
  Module._load = function damagedLoad(request, parent, isMain) {
    let file = null;
    try { file = Module._resolveFilename(request, parent, isMain); } catch { /* left to the real load */ }
    if (file && broken.has(file.toLowerCase())) throw new Error(`managed-load-probe: ${name} is damaged`);
    return realLoad.apply(this, arguments);
  };
}

const loadedNow = () => MANAGED_MODULES.filter((rel) => require.cache[pluginFile(rel)]);

// Cleanup is intentionally silent. Observe the real owner check and deletion attempts so a retained stage says why.
function observeStage(outDir, pid) {
  const owner = require(pluginFile('scripts/host/process-owner.js'));
  const { probeProcess } = owner;
  const { rmSync } = fs;
  const stage = path.join(fs.realpathSync(outDir), `.download-pages.${pid}.0a1b2c3d.tmp`);
  const seen = { ranAs: process.pid, owner: 'not checked', removals: [] };
  owner.probeProcess = (candidate) => {
    const verdict = probeProcess(candidate);
    if (candidate === pid) seen.owner = verdict;
    return verdict;
  };
  fs.rmSync = (target, ...args) => {
    if (target !== stage) return rmSync(target, ...args);
    try {
      const result = rmSync(target, ...args);
      seen.removals.push('ok');
      return result;
    } catch (error) {
      seen.removals.push(error.code || error.name);
      throw error;
    }
  };
  return seen;
}

async function main([scenario, outDir, store, ...rest]) {
  const at = rest.indexOf('--damage');
  if (at !== -1) damage(rest[at + 1]);
  const ownerAt = rest.indexOf('--stage-owner');
  const stage = ownerAt === -1 ? null : observeStage(outDir, Number(rest[ownerAt + 1]));
  const sent = [];
  let loadedAtFirst = null;
  const request = async (req) => {
    const url = new URL(req.url);
    if (sent.length === 0) loadedAtFirst = loadedNow();
    sent.push(url.pathname);
    if (/\/WhoAmI(\(\))?$/.test(url.pathname)) {
      return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ UserId: '00000000-0000-4000-8000-000000000001', BusinessUnitId: '00000000-0000-4000-8000-000000000002', OrganizationId: '00000000-0000-4000-8000-000000000003' }) };
    }
    return { statusCode: 404, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040217', message: 'managed-load-probe: not answered' } }) };
  };
  const transport = { request, getToken: () => 'managed-load-probe-token-0123456789abcdef', sleep: async () => {} };
  const managed = ['--include-managed', '--managed-manifest', store];
  const emitted = [];
  const io = { stderr: { write: () => true }, exit: () => {}, emitResult: (ok, payload) => emitted.push({ ok, code: payload && payload.code }) };
  const argv = ['--env', ENV, '--app', APP, '--out', outDir, ...managed];
  let error = null;
  try {
    if (scenario === 'direct') {
      const { capturePrior, readForDownload } = require('../../../../../../plugins/model-apps/scripts/host/app-read-download.js');
      const prior = await capturePrior(outDir);
      await readForDownload({
        env: ENV, appArg: APP, outDir, prior, managedManifestFile: store, transport, stderr: io.stderr,
        options: { allowLossy: false, resetPageKeys: false, includeCapabilities: false, includeManaged: true },
      });
    } else {
      const download = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
      const doubles = scenario === 'double' ? { makeDownloadSdk: async () => { throw new Error('managed-load-probe: the double was called'); } } : {};
      // The command's own sign-in check (WhoAmI over the transport), signed with the probe's token rather than one from `az`.
      const { preflightAuth } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
      const signIn = (env, options) => preflightAuth(env, { ...options, getToken: transport.getToken, azIdentity: () => null });
      await download.main({ argv, ...io, preflightAuth: signIn, transport, ...doubles });
    }
  } catch (e) {
    error = (e && e.message) || String(e);
  }
  const answer = scenario === 'whoami' ? { first: sent[0] || null, loadedAtFirst } : { error, requests: sent.length, emitted };
  if (stage) answer.stage = stage;
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}

if (require.main === module) {
  main(process.argv.slice(2)).then(() => process.exit(0), (e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
}

module.exports = { MANAGED_MODULES };
