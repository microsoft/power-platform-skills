'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The recorded no-debt run, loaded when first used: the recordings' helpers load the plugin's snapshot store (see preload).
const base = () => require('../fixtures/route-oracle/teardown/scenarios.js').scenarios['no-debt'];
const APP = 'contoso_oracleprojects';
const id = (n) => `0a7c1e00-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PAGE = id(95);
const PAGE_NAME = 'Overview';
const APP_ROW = `/appmodules(${id(1)})`;
const PAGE_ROW = `/uxagentprojects(${PAGE})`;
const FIRST_RELATIONSHIP = `/RelationshipDefinitions(${id(31)})`;
const NEXT_RELATIONSHIP = `/RelationshipDefinitions(${id(32)})`;
const ORG_FILE = 'service-state.json';
const paths = (run) => path.join(run, 'app', ORG_FILE);
const opened = (value) => ({ status: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value }) });
const empty = () => ({ status: 204 });

function setup({ runDir, environment }) {
  // Required here, not at the top: the child loads this module before the plugin's own modules, and the record writer loads the
  // snapshot store, which takes its liveness check at load (host/apply-snapshot-store.js). preload must be first to it.
  const { recordPageCreation, recordPagePending, useAccount } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
  base().setup({ runDir, environment });
  const ws = path.join(runDir, 'app', '.maker-workspace');
  // Made by this user's own build: noted in the home the run is given (teardown-socket-run.js), without which a teardown keeps the page (engine/state/page-ownership-records.js, THE SECOND PROOF).
  const before = process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR;
  process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = path.join(runDir, 'home', '.power-platform-skills');
  useAccount(() => require('../../../../../../plugins/model-apps/scripts/host/made-here-account.js'));
  try {
    recordPageCreation(ws, APP, 'overview', PAGE, PAGE_NAME, environment);
    recordPagePending(ws, APP, 'overview', PAGE, PAGE_NAME, environment, 'a'.repeat(64));
  } finally {
    if (before === undefined) delete process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR; else process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = before;
  }
  fs.writeFileSync(paths(runDir), JSON.stringify({ gone: [], patched: {} }));
}

function readOrg(file) {
  const { gone, patched, exited } = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { gone: new Set(gone), patched, exited };
}

// Only the extra page and the published navigation proving it are absent from
// the recorded service fixture. An app removed by the change set is absent in both layers.
function pageAnswer(req, state) {
  if (req.method === 'GET') {
    if (req.path.startsWith('/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=uxagentprojectid,name,componentstate&')) {
      return opened(state.gone.has(PAGE_ROW) ? [] : [{ uxagentprojectid: PAGE, name: PAGE_NAME, componentstate: 0 }]);
    }
    if (req.path === `/appmodules?$select=appmoduleid,appmoduleidunique&$filter=uniquename eq '${APP}'&$top=1`) {
      return opened(state.gone.has(APP_ROW) ? [] : [{ appmoduleid: id(1), appmoduleidunique: id(2) }]);
    }
    if (req.path === `/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid&$filter=uniquename eq '${APP}'&$top=1`) {
      return opened(state.gone.has(APP_ROW) ? [] : [{ appmoduleid: id(1) }]);
    }
    if (req.path.startsWith('/appmodulecomponents?$select=objectid&') && req.path.endsWith('&$top=1')) {
      return opened([{ objectid: id(3) }]);
    }
    if (req.path === `/sitemaps?$select=sitemapxml&$filter=sitemapid eq ${id(3)}&$top=1`) {
      return opened([{ sitemapxml: `<SiteMap><Area Id="work"><Group Id="pages"><SubArea Id="overview" GenPageId="${PAGE}" /></Group></Area></SiteMap>` }]);
    }
    if (/^\/(?:systemforms(?:\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\))?|agentconversationmessages)\?/.test(req.path)) return opened([]);
    // A bundle whose deletes are guarded fetches the page (its row and its files) before its one delete; today's never reads these.
    if (req.path === `${PAGE_ROW}?$select=uxagentprojectid,name`) {
      return state.gone.has(PAGE_ROW)
        ? { status: 404, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040217', message: 'The record does not exist.' } }) }
        : { status: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ '@odata.etag': 'W/"1"', uxagentprojectid: PAGE, name: PAGE_NAME }) };
    }
    if (req.path.startsWith('/uxagentprojectfiles?$select=uxagentprojectfileid,filename,filetype&')) return opened([]);
  }
  if (req.method === 'DELETE' && req.path === PAGE_ROW) {
    state.gone.add(PAGE_ROW);
    return empty();
  }
  return null;
}

// What a restart is told of the child that was interrupted: the parent awaited that child, so its process is gone — but the
// number it ran under may already name another process (a busy machine reuses process ids), and the liveness checks are taken
// once, when the plugin's modules load (host/apply-snapshot-store.js, host/app-operation-lease.js). So the probe is fixed before any
// of them loads, and decides alone what the restart reads: `ownerAlive` false, the child is gone in every check (its lock is taken
// over and its tombstone entry dropped); true, its lock's owner stamp still reads gone (the stamp's start identity tells a reused
// id apart, host/process-owner.js ownerState) while the bare id its tombstone entry carries reads alive, as a reused id does.
function preload(ownerAlive) {
  return ({ plugin }) => {
    const { exited } = readOrg(path.join(process.cwd(), ORG_FILE));
    if (exited === undefined) return;
    const owner = plugin('scripts/host/process-owner.js');
    if (require.cache[owner]) throw new Error('teardown-rollback-scenarios: the liveness check loaded before the restart\'s probe was fixed');
    const checks = require(owner);
    const { ownerState, processAlive } = checks;
    checks.ownerState = (stamp, deps = {}) => (stamp && stamp.pid === exited
      ? ownerState(stamp, { ...deps, pid: -1, probe: () => 'gone' }) : ownerState(stamp, deps));
    checks.processAlive = (pid) => (pid === exited ? ownerAlive : processAlive(pid));
  };
}

function scenario(point, { ownerAlive = false } = {}) {
  return {
    setup,
    get argv() { return base().argv; },
    observeAnswers: 'text',
    preload: preload(ownerAlive),
    child({ plugin, note, shared, cancel }) {
      const file = path.join(process.cwd(), ORG_FILE);
      shared.state = readOrg(file);
      shared.save = () => fs.writeFileSync(file, JSON.stringify({ ...shared.state, gone: [...shared.state.gone] }));
      shared.stop = () => {
        shared.state.exited = process.pid;
        shared.save();
        note({ ev: 'interrupted', point });
        cancel();
      };
      if (point !== 'before-completion-scan') return;
      const atScan = (read) => (...args) => {
        if (shared.state.gone.has(APP_ROW) && shared.state.gone.has(PAGE_ROW)) shared.stop();
        return read(...args);
      };
      const local = require(plugin('scripts/host/page-ownership-records.js'));
      local.readPageOwnership = atScan(local.readPageOwnership);
      const host = require(plugin('scripts/host/teardown-records.js'));
      const readers = host.teardownPageReaders;
      host.teardownPageReaders = (options) => {
        const reader = readers(options);
        return { ...reader, ownership: atScan(reader.ownership) };
      };
    },
    answer(req, shared) {
      const { state } = shared;
      const isDelete = req.method === 'DELETE';
      if (point === 'before-first-delete' && req.path.startsWith('/webresourceset?$select=content&')) return shared.stop();
      if (point === 'after-app-delete' && isDelete && req.path === PAGE_ROW) return shared.stop();
      if (point === 'between-relationship-deletes' && isDelete && req.path === NEXT_RELATIONSHIP) return shared.stop();
      if (point === 'between-table-deletes' && isDelete && req.path === "/EntityDefinitions(LogicalName='contoso_task')") return shared.stop();
      if (isDelete && state.gone.has(req.path)) {
        return { status: 404, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040217', message: 'The record does not exist.' } }) };
      }
      const answer = pageAnswer(req, state) || base().answer(req, shared);
      // The fake service commits independently of the process that sent the request.
      // Save what the service actually applied before handing back an answer.
      if (isDelete || req.method === 'PATCH' || (req.method === 'POST' && req.path === '/$batch')) shared.save();
      return answer;
    },
  };
}

const cuts = ['before-first-delete', 'after-app-delete', 'before-completion-scan', 'between-relationship-deletes', 'between-table-deletes'];
const scenarios = Object.fromEntries([...cuts, 'complete'].map((point) => [point, scenario(point)]));
scenarios['complete-owner-alive'] = scenario('complete', { ownerAlive: true });
module.exports = { APP_ROW, PAGE_ROW, FIRST_RELATIONSHIP, NEXT_RELATIONSHIP, cuts, paths, readOrg, scenarios };
