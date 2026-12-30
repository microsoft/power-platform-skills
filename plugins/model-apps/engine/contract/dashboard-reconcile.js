'use strict';
// The pure App Spec contract half of scripts/host/dashboard-reconcile.js, which re-exports these names.
const { normalizeGuid } = require('./reconcile-common.js');

const KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
// The <parameters> a spec tile AUTHORS, per tile type. The rest of what dashboardComponent emits (IsUserView,
// ChartGridMode, RecordsPerPage) are creation defaults: owning them would reset a maker's per-tile settings on
// every rebuild.
const OWNED_PARAMS = {
  chart: ['TargetEntityType', 'ViewId', 'VisualizationId'],
  list: ['TargetEntityType', 'ViewId'],
  iframe: ['Url'],
  webresource: ['WebResourceName'],
};

const lc = (s) => String(s == null ? '' : s).toLowerCase();
const positiveInt = (v) => Number.isInteger(v) && v > 0;

function isDeclaredDashboard(d) {
  return !!d && d.reconcile === 'declared';
}

function dashboardKey(dashboard) {
  return dashboard && typeof dashboard.key === 'string' && dashboard.key ? dashboard.key : lc(String((dashboard && dashboard.name) || '').trim());
}

/** Shape errors of a declared dashboard (validation surfaces the same list). */
function validateDeclaredDashboard(dashboard) {
  const errors = [];
  const seen = new Set();
  const pinnedIds = new Map();
  if (dashboard && dashboard.description !== undefined && typeof dashboard.description !== 'string') {
    errors.push('description must be a string; omit it to keep the live description, or set "" to clear it');
  }
  const tiles = dashboard && Array.isArray(dashboard.tiles) ? dashboard.tiles : [];
  if (!tiles.length) errors.push('tiles[] is required in declared mode');
  tiles.forEach((t, i) => {
    const at = `tiles[${i}]`;
    if (!t || typeof t.key !== 'string' || !KEY_RE.test(t.key)) errors.push(`${at}: key is required in declared mode (letters, digits, '_', '.', '-'; at most 64)`);
    else if (seen.has(t.key)) errors.push(`${at}: key '${t.key}' is used twice`);
    else seen.add(t.key);
    if (t && t.componentId !== undefined && !normalizeGuid(t.componentId)) errors.push(`${at}: componentId must be a GUID`);
    else if (t && t.componentId !== undefined) {
      const cid = normalizeGuid(t.componentId);
      if (pinnedIds.has(cid)) errors.push(`${at}: componentId '${cid}' is already pinned by tiles[${pinnedIds.get(cid)}]; one control belongs to one key`);
      else pinnedIds.set(cid, i);
    }
    if (t && !OWNED_PARAMS[t.type]) errors.push(`${at}: type must be one of ${Object.keys(OWNED_PARAMS).join('|')}`);
    if (t && t.name !== undefined && (typeof t.name !== 'string' || !t.name)) errors.push(`${at}: name must be a non-empty string when set`);
    for (const span of ['colspan', 'rowspan']) {
      if (t && t[span] !== undefined && !positiveInt(t[span])) errors.push(`${at}: ${span} must be a positive integer when set`);
    }
  });
  return errors;
}

// The maker's keys, one family, its own strict parser (never handed on to another --authorize family):
//   resume:dashboard-create:<id>/<32 hex>  keep:dashboard-create:<id>/<32 hex>  relinquish:dashboard-create:<id>/<32 hex>
//   relinquish:dashboard-record:<64 hex>
// Answers null when no token is of this family; { error } when one is but the set is not exactly one well-formed key of it; else the key.
const KEY = /^(resume|keep|relinquish):dashboard-create:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{32})$/;
const RECORD_KEY = /^relinquish:dashboard-record:([0-9a-f]{64})$/;
const ours = (t) => /^(resume|keep|relinquish):/i.test(t) || /:dashboard-(create|record):/i.test(t);
function parseDashboardDecision(tokens) {
  const all = (tokens || []).map((t) => String(t).trim()).filter(Boolean);
  const mine = all.filter(ours);
  if (!mine.length) return null;
  const token = mine[0];
  if (mine.length > 1) return { token, error: 'more than one dashboard key was given' };
  if (all.length > 1) return { token, error: 'a dashboard key must be given alone, without other --authorize keys' };
  if (/[*?]/.test(token)) return { token, error: 'a dashboard key names exactly one id; wildcards are not accepted' };
  const m = KEY.exec(token);
  if (m) return { token, action: m[1], id: m[2], decision: m[3] };
  const r = RECORD_KEY.exec(token);
  if (r) return { token, action: 'set-aside', hash: r[1] };
  return { token, error: 'it is not a dashboard key as the build prints it (lower case, exactly as shown)' };
}

// The dashboard key a build's command line gives, or null: every --authorize value, in either spelling, read by the parser above, e.g.
//   --authorize keep:dashboard-create:<id>/<32 hex>     --authorize=keep:dashboard-create:<id>/<32 hex>
function dashboardDecisionOf(argv) {
  const tokens = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--authorize') { tokens.push(argv[i + 1]); i += 1; } else if (typeof argv[i] === 'string' && argv[i].startsWith('--authorize=')) tokens.push(argv[i].slice('--authorize='.length));
  }
  return parseDashboardDecision(tokens);
}

module.exports = {
  OWNED_PARAMS,
  lc,
  isDeclaredDashboard,
  dashboardKey,
  validateDeclaredDashboard,
  parseDashboardDecision,
  dashboardDecisionOf,
};
