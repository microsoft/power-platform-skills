'use strict'; // @test area=features layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Every ordered pair of interruptions of an unnamed `apps.js create`: a first run interrupted at one point, its rerun interrupted at a second,
// then one more run. The pairs are enumerated here from the finite runs each fixture of helpers/app-rerun-history-model.js can make, and each
// pair's end is predicted by the rules a rerun follows, written out below from the order of writes and what each read can prove - not taken
// from the interpreter, so that it can disagree with it. Every pair is then executed through the real interpreter (create-resume.js
// `resumeCreate`, with its `fold`, `observe` and `decide`) over an in-memory environment: the second run killed at its point, the last run in
// full. No process, no file and no network.
//
// A run is a list of steps: a journal line written, or a write the environment applied. A first interruption is any point of a first run (a
// prefix of its steps that leaves a record); a second is any point of the rerun the rules predict from it. Killed after a write was
// announced, a run may have stopped before or after the environment applied it: both are points. A refused navigation or attachment ends the
// first run at the SDK's rollback, and its rerun begins the next attempt: that whole course is one list, so the first point may lie in the
// next attempt too. app-rerun-repeated.test.js runs some of these pairs as real processes; each of its histories is mapped below to its pair.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN = process.env.APP_RERUN_PLUGIN_ROOT || path.join(SORTED_TESTS_DIR, '..', '..', '..', '..', '..', 'plugins', 'model-apps');
const FEATURE = path.join(PLUGIN, 'engine', 'features', 'app');
const K = require(path.join(FEATURE, 'create-contract.js'));
const O = require(path.join(FEATURE, 'create-observe.js'));
const { resumeCreate, LOOKUP_PATHS } = require(path.join(FEATURE, 'create-resume.js'));
const M = require('../helpers/app-rerun-history-model.js');

const SERVICE = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const id = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-00000000abcd`;
const [APP, NAV, SOLUTION, ROLE, DEFINITION, ROW, LAYER] = [id(1), id(2), id(5), id(6), id(7), id(10), id(40)];
const PAGE_TYPE = 10372;
const ETAG = 'W/"2001"';
const XML = `<SiteMap IntroducedVersion="7.0.0.0"><Area Id="area_0" ShowGroups="true"><Titles><Title LCID="1033" Title="Main" /></Titles>`
  + `<Group Id="group_0"><Titles><Title LCID="1033" Title="Pages" /></Titles><SubArea Id="sub_0" GenPageId="${id(20)}" VectorIcon="/WebResources/x.svg">`
  + `<Titles><Title LCID="1033" Title="Overview" /></Titles></SubArea></Group></Area></SiteMap>`;
const ICON = '953b9fac-1e5e-e611-80d6-00155ded156f';

const FIXTURES = [...M.FIXTURES, ...M.SYSTEM_FIXTURES];
const keysOf = (f) => M.operationsOf(f).map((o) => o.op);
const isPage = (key) => key.startsWith('member/page/');

function manifestOf(f) {
  const pages = Array.from({ length: f.pages }, (_, i) => ({ id: id(20 + i), type: f.system ? null : PAGE_TYPE }));
  return {
    service: SERVICE,
    app: { id: APP, name: 'Account Metrics', uniqueName: 'account_metrics_d6b69259', description: '', clientType: 4, formFactor: 1, navigationType: 0, icon: ICON },
    sitemap: { id: NAV, uniqueName: 'account_metrics_d6b69259', name: 'account_metrics_d6b69259', profile: 'genpage-nav-1', xml: XML },
    views: f.views ? [id(3), id(4)] : [],
    pages,
    solution: f.system ? { id: SOLUTION, uniqueName: 'Default', system: true } : { id: SOLUTION, uniqueName: 'ContosoCore', system: false },
    publish: f.publish,
    report: { languageCode: 1033, titles: pages.map((_, i) => `Page ${i}`), dataSources: ['account'], pinWarnings: [] },
  };
}

// ---- the environment ------------------------------------------------------------------------------------------------------------------
// What an org holds before the create: a System Administrator role, the header setting's definition, and whether the platform makes the
// app's row of that setting with the app (holding another value, or the value the create asks for).
const ORGS = {
  default: { roles: true, defs: true, auto: null },
  'row-other-value': { roles: true, defs: true, auto: '0' },
  'row-same-value': { roles: true, defs: true, auto: K.SETTING_VALUE },
  'no-role': { roles: false, defs: true, auto: null },
  'no-definition': { roles: true, defs: false, auto: null },
};
// The first runs: one per org as the org answers, and one per failure the first run alone meets (its rerun finds the org answering again).
const BRANCHES = [
  { name: 'healthy', org: 'default' },
  { name: 'row-other-value', org: 'row-other-value' },
  { name: 'row-same-value', org: 'row-same-value' },
  { name: 'no-role', org: 'no-role' },
  { name: 'no-definition', org: 'no-definition' },
  { name: 'role-lookup-failed', org: 'default', fail: { roleLookup: true } },
  { name: 'role-refused', org: 'default', fail: { refuse: 'role' } },
  { name: 'definition-lookup-failed', org: 'default', fail: { definitionLookup: true } },
  { name: 'setting-refused', org: 'default', fail: { refuse: 'setting' } },
  { name: 'navigation-refused', org: 'default', fail: { refuse: 'sitemap' } },
  { name: 'attach-refused', org: 'default', fail: { refuse: 'attach' } },
];

const freshEnv = (org) => ({ org, app: null, nav: false, attached: false, assoc: false, setting: null, members: new Set(), applies: [] });
const cloneEnv = (e) => ({ ...e, setting: e.setting && { ...e.setting }, members: new Set(e.members), applies: [...e.applies] });
function envApply(e, what) {
  e.applies.push(what);
  switch (what) {
    case 'app': e.app = 'draft'; if (e.org.auto) e.setting = { value: e.org.auto }; break;
    case 'sitemap': e.nav = true; break;
    case 'attach': e.attached = true; break;
    case 'role': e.assoc = true; break;
    case 'setting': e.setting = { value: K.SETTING_VALUE }; break;
    case 'publish': e.app = 'published'; break;
    // The DELETE removes the app and what hangs on it; the change set the app and the navigation.
    case 'rollback-delete': Object.assign(e, { app: null, attached: false, assoc: false, setting: null }); break;
    case 'rollback-batch': Object.assign(e, { app: null, nav: false, attached: false, assoc: false, setting: null }); break;
    default: e.members.add(what);
  }
}

// The platform as the interpreter reads and writes it: each declared read answered from the environment as it is at that moment, each write
// applied and answered as the Web API answers it. Anything else is a read or write no rerun makes, and fails loudly.
function readOf(m, e) {
  const coll = (value) => ({ status: 200, body: { value } });
  const appRow = (componentstate) => ({ appmoduleid: APP, appmoduleidunique: LAYER, name: m.app.name, uniquename: m.app.uniqueName, description: null, componentstate,
    clienttype: 4, formfactor: 1, navigationtype: 0, webresourceid: ICON });
  const row = () => (e.app && e.setting ? [{ appsettingid: ROW, value: e.setting.value, _settingdefinitionid_value: DEFINITION, _parentappmoduleid_value: APP }] : []);
  const roles = () => coll(e.org.roles ? [{ roleid: ROLE, _parentrootroleid_value: ROLE }] : []);
  const defs = () => coll(e.org.defs ? [{ settingdefinitionid: DEFINITION, uniquename: K.SETTING_NAME }] : []);
  const answers = new Map([
    [O.READS.app(m), () => coll(e.app ? [appRow(e.app === 'published' ? 0 : 1)] : [])],
    [O.READS.sitemap(m), () => coll(e.nav ? [{ sitemapid: NAV, sitemapnameunique: m.sitemap.uniqueName, sitemapname: m.sitemap.name, sitemapxml: XML.replace(/"/g, "'") }] : [])],
    [O.READS.components(LAYER, K.SITEMAP_TYPE), () => coll(e.app && e.attached ? [{ objectid: NAV, componenttype: K.SITEMAP_TYPE }] : [])],
    [O.READS.components(LAYER, K.VIEW_TYPE), () => coll(e.app && e.attached ? m.views.map((v) => ({ objectid: v, componenttype: K.VIEW_TYPE })) : [])],
    [O.READS.roles(), roles], [LOOKUP_PATHS.role(), roles],
    [O.READS.association(m), () => (e.app === 'draft' ? { status: 404, body: { error: { code: '0x80040217', message: 'not found' } } } : coll(e.assoc ? [{ roleid: ROLE }] : []))],
    [O.READS.definitions(), defs], [LOOKUP_PATHS.definition(), defs],
    [O.READS.settings(m, DEFINITION), () => coll(row())],
    [LOOKUP_PATHS.existing(m, { definitionId: DEFINITION }), () => coll(row().map((r) => ({ appsettingid: r.appsettingid, value: r.value })))],
    [O.READS.solution(m), () => coll([{ solutionid: SOLUTION, uniquename: m.solution.uniqueName, ismanaged: false }])],
    [O.READS.pageType(), () => ({ status: 200, body: { ObjectTypeCode: PAGE_TYPE } })],
  ]);
  if (!m.solution.system) {
    for (const [key, type, oid] of [['member/app', K.APP_TYPE, APP], ['member/sitemap', K.SITEMAP_TYPE, NAV], ...m.pages.map((p, i) => [`member/page/${i}`, p.type, p.id])]) {
      answers.set(O.READS.member(m, type, oid), () => coll(e.members.has(key) ? [{ solutioncomponentid: id(50), componenttype: type, objectid: oid }] : []));
    }
  }
  return (p) => {
    if (!answers.has(p)) throw new Error(`a read no rerun makes: ${p}`);
    return answers.get(p)();
  };
}
function writeKeyOf(m, req) {
  const where = String(req.url).startsWith(`${SERVICE}/`) ? String(req.url).slice(SERVICE.length) : null;
  const body = req.body || {};
  if (req.method === 'POST' && where === '/appmodules') return 'app';
  if (req.method === 'POST' && where === '/sitemaps?$select=sitemapid') return 'sitemap';
  if (req.method === 'POST' && where === '/AddAppComponents') return 'attach';
  if (req.method === 'POST' && where === `/appmodules(${APP})/appmoduleroles_association/$ref`) return 'role';
  if ((req.method === 'POST' && where === '/appsettings') || (req.method === 'PATCH' && where === `/appsettings(${ROW})`)) return 'setting';
  if (req.method === 'POST' && where === '/PublishXml') return 'publish';
  if (req.method === 'POST' && where === '/AddSolutionComponent') {
    if (body.ComponentType === K.APP_TYPE) return 'member/app';
    if (body.ComponentType === K.SITEMAP_TYPE) return 'member/sitemap';
    const i = m.pages.findIndex((p) => p.id === body.ComponentId);
    if (i >= 0) return `member/page/${i}`;
  }
  throw new Error(`a write no rerun sends: ${req.method} ${req.url}`);
}
function answerOf(key) {
  if (key === 'app') return { status: 204, headers: { 'OData-EntityId': `${SERVICE}/appmodules(${APP})` }, body: '' };
  if (key === 'sitemap') return { status: 201, headers: {}, body: JSON.stringify({ sitemapid: NAV, '@odata.etag': ETAG }) };
  if (key === 'setting') return { status: 204, headers: { 'OData-EntityId': `${SERVICE}/appsettings(${ROW})` }, body: '' };
  if (key.startsWith('member/')) return { status: 200, headers: {}, body: JSON.stringify({ id: id(50) }) };
  return { status: 204, headers: {}, body: '' };
}

// One run of the real interpreter over `lines` and the environment `env` (both copied). `killAt`: the run dies as it is about to take its
// step number killAt + 1 - a line it would write, or a write it would send - so nothing from that step on happens.
const KILLED = new Error('the process was killed here');
async function runReal(m, lines, env, killAt = Infinity) {
  const e = cloneEnv(env);
  const out = lines.map((l) => ({ ...l }));
  const steps = [];
  let dead = false;
  const step = (s) => {
    if (dead || steps.length >= killAt) { dead = true; throw KILLED; }
    steps.push(s);
  };
  const read = readOf(m, e);
  const result = await resumeCreate({
    lines: out.map((l) => ({ ...l })),
    append: (payload) => {
      const line = JSON.parse(JSON.stringify(payload));
      step({ line });
      out.push({ seq: out.length + 1, ...line });
    },
    read: async (p) => { if (dead) throw KILLED; return read(p); },
    send: async (req) => {
      const key = writeKeyOf(m, req);
      step({ apply: key });
      envApply(e, key);
      return answerOf(key);
    },
  });
  return { result: dead ? null : result, killed: dead, steps, lines: out, env: e };
}

// ---- the rules ------------------------------------------------------------------------------------------------------------------------
// The record as the rules read it: the attempt, its rollback, each operation's disposition (N until settled; U while announced), the facts
// bound. Written from the journal's line kinds, not from the interpreter's fold.
function stateOf(lines) {
  const s = { attempt: 1, rollback: null, disp: new Map(), pending: null, bind: {} };
  for (const l of lines) apply(s, l);
  return s;
}
function apply(s, l) {
  const bound = (k) => s.bind[k] || (s.bind[k] = {});
  switch (l.kind) {
    case 'open': s.pending = 'app'; break;
    case 'announce': s.pending = l.key; break;
    case 'bind': Object.assign(bound(l.key), l.facts); break;
    case 'settle': case 'outcome':
      s.disp.set(l.key, { d: l.disposition, warning: l.warning });
      if (l.facts) Object.assign(bound(l.key), l.facts);
      if (l.kind === 'settle') s.pending = null;
      break;
    case 'corroborate':
      if (s.pending === l.key || l.provenance === 'observed') s.disp.set(l.key, { d: 'A' });
      if (s.pending === l.key) s.pending = null;
      Object.assign(bound(l.key), l.facts);
      break;
    case 'rollback-announce': s.rollback = { kind: l.rollback, st: 'U' }; break;
    case 'rollback-settle': s.rollback.st = l.disposition; break;
    case 'next-attempt':
      // A page membership belongs to the solution, not to the attempt: it survives the rollback.
      s.disp = new Map([...s.disp].filter(([k]) => isPage(k)));
      Object.assign(s, { attempt: l.attempt, rollback: null, pending: 'app', bind: {} });
      break;
    default: throw new Error(`no line is of kind ${l.kind}`);
  }
}

// What a rerun can prove of an operation from the environment: equal, absent, hidden (a draft app's role association is not shown), or
// preimage (the app's setting row still holding the value the platform made it with, which the create has not written over).
function observed(s, e, key) {
  if (key === 'app') return e.app ? 'equal' : 'absent';
  if (key === 'sitemap') return e.nav ? 'equal' : 'absent';
  if (key === 'attach') return e.app && e.attached ? 'equal' : 'absent';
  if (key === 'publish') return e.app === 'published' ? 'equal' : 'absent';
  if (key === 'role') return !e.app ? 'absent' : e.app === 'draft' ? 'hidden' : e.assoc ? 'equal' : 'absent';
  if (key === 'setting') {
    if (!e.app || !e.org.defs || !e.setting) return 'absent';
    if (e.setting.value === K.SETTING_VALUE) return 'equal';
    const b = s.bind.setting || {};
    // Another value than the one the create found (or one where it found none) is not a state of this create: the rerun cannot read it.
    return !b.method || (b.method === 'PATCH' && b.preimage === e.setting.value) ? 'preimage' : 'unreadable';
  }
  return e.members.has(key) ? 'equal' : 'absent';
}

// Why a rerun stops, in the words it reports them.
const WHY = {
  rollback: /^the SDK's rollback was sent and its outcome is not proved$/,
  unproved: (state) => new RegExp(`^the \\S+ write was sent and its effect is ${state}$`),
  hiddenRole: /^a draft's association cannot be seen, so the uncertain role write is not proved$/,
  thereUnsent: (state) => new RegExp(`^\\S+ was never sent but is ${state}$`),
  pastResume: /^\S+ is already there though it was never sent$/,
};

// The decision of a rerun: stop (key, why), begin the next attempt, or carry on from the first operation never sent, adopting each pending
// write proved equal. Past that first point nothing was sent, so each later effect must be proved absent - or, for the setting, still at the
// value the platform made it with, as at that point itself; a page membership already there belongs to the solution and is adopted.
function decideByRules(f, s, e) {
  if (s.rollback && s.rollback.st === 'U') return { stop: { key: 'rollback', why: WHY.rollback } };
  if (s.rollback && s.rollback.st === 'A') return e.app || e.nav ? { stop: { key: e.app ? 'app' : 'sitemap', why: /is not proved absent/ } } : { nextAttempt: true };
  const dOf = (k) => (s.pending === k ? 'U' : (s.disp.get(k) || { d: 'N' }).d);
  // A setting POST that has reached the platform but whose record names no row yet: a rerun that proves the row binds it, even if it stops.
  const keys = keysOf(f);
  const sb = s.bind.setting || {};
  const durable = e.app && keys.slice(0, keys.indexOf('setting')).every((k) => dOf(k) !== 'N') && ['A', 'U'].includes(dOf('setting'))
    && sb.definitionId && sb.method === 'POST' && !sb.rowId && observed(s, e, 'setting') === 'equal';
  const stopAt = (key, why) => ({ stop: { key, why }, ...(durable ? { durable: { rowId: ROW } } : {}) });
  const draft = e.app === 'draft';
  const adopt = new Map(); const warnings = [];
  let from = null; let preimagePast = false;
  for (const key of keys) {
    const d = dOf(key);
    const o = observed(s, e, key);
    if (o === 'unreadable') return stopAt(key, /./);
    const hidden = o === 'hidden' && draft;
    const patch = key === 'setting' && (s.bind.setting || {}).method === 'PATCH';
    if (from) {
      if (d !== 'N') return stopAt(key, /after an operation never sent/);
      if (o === 'absent' || hidden) continue;
      if (key === 'setting' && o === 'preimage') { preimagePast = true; continue; }
      if (isPage(key) && o === 'equal') { adopt.set(key, { facts: {}, observed: true }); continue; }
      return stopAt(key, WHY.pastResume);
    }
    if (d === 'A') { if (o === 'equal' || hidden) continue; return stopAt(key, /^the acknowledged /); }
    if (d === 'U') {
      if (o === 'equal') { adopt.set(key, { facts: key === 'setting' && !(s.bind.setting || {}).rowId ? { rowId: ROW } : {} }); continue; }
      return stopAt(key, o === 'hidden' ? WHY.hiddenRole : WHY.unproved(o));
    }
    if (['W', 'F', 'L'].includes(d)) {
      const none = d === 'W' ? o === (patch ? 'preimage' : 'absent') : o === 'absent' || (patch && o === 'preimage');
      if (none || hidden) { warnings.push(s.disp.get(key).warning); continue; }
      return stopAt(key, /has an effect/);
    }
    if (d === 'K') { if (o === 'equal') continue; return stopAt(key, /held its value/); }
    if (isPage(key) && o === 'equal') { adopt.set(key, { facts: {}, observed: true }); continue; }
    if (o === 'absent' || hidden || (key === 'setting' && o === 'preimage')) { from = key; continue; }
    return stopAt(key, WHY.thereUnsent(o));
  }
  return { adopt, warnings, preimagePast };
}

// One operation sent forward as the SDK sends it: its lookups first (the role; the setting's definition, then its row), each recorded; then
// announced (the app never is), applied, and settled. `fail` is a failure only a first run meets.
function sendForward(key, s, e, emit, applyWrite, warnings, fail = {}) {
  const warn = (line) => { emit(line); warnings.push(line.warning); };
  if (key === 'role' && !(s.bind.role || {}).roleId) {
    if (fail.roleLookup) return warn({ kind: 'outcome', key, disposition: 'L', warning: K.warningOf(key, 'HTTP 500') });
    if (!e.org.roles) return warn({ kind: 'outcome', key, disposition: 'F', warning: K.ROLE_ABSENT });
    emit({ kind: 'bind', key, facts: { roleId: ROLE, roleRoot: ROLE } });
  }
  if (key === 'setting') {
    if (!(s.bind.setting || {}).definitionId) {
      if (fail.definitionLookup) return warn({ kind: 'outcome', key, disposition: 'L', warning: K.warningOf(key, 'HTTP 500') });
      if (!e.org.defs) return warn({ kind: 'outcome', key, disposition: 'F', warning: K.SETTING_ABSENT });
      emit({ kind: 'bind', key, facts: { definitionId: DEFINITION } });
    }
    if (!(s.bind.setting || {}).method) {
      const row = e.app && e.setting;
      if (row && row.value === K.SETTING_VALUE) return emit({ kind: 'outcome', key, disposition: 'K', warning: null, facts: { rowId: ROW } });
      emit({ kind: 'bind', key, facts: row ? { rowId: ROW, method: 'PATCH', preimage: row.value } : { method: 'POST' } });
    }
  }
  if (key !== 'app') emit({ kind: 'announce', key });
  if (fail.refuse === key) {
    if (key === 'role' || key === 'setting') {
      const refusal = { code: '0x80040203', message: 'refused' };
      return warn({ kind: 'settle', key, disposition: 'W', refusal, warning: K.warningOf(key, refusal.message) });
    }
    emit({ kind: 'settle', key, disposition: 'N', provenance: 'refused' });
    return 'refused';
  }
  applyWrite(key);
  const facts = key === 'sitemap' ? { etag: ETAG } : key === 'setting' ? { rowId: ROW } : null;
  emit({ kind: 'settle', key, disposition: 'A', ...(facts ? { facts } : {}) });
  return undefined;
}

// A recorder of steps over a copy of a record and an environment.
function recorder(lines, env) {
  const s = stateOf(lines); const e = cloneEnv(env);
  const steps = []; const sends = [];
  return {
    s, e, steps, sends,
    emit: (line) => { steps.push({ line }); apply(s, line); },
    applyWrite: (key) => { steps.push({ apply: key }); envApply(e, key); sends.push(key); },
  };
}

// The run the rules predict from the record `lines` and the environment `env`: its steps, then { stop } or { finish: { sends, warnings } }.
// `preimagePast`: its decision passed a setting still at its earlier value past the point it carries on from.
function runByRules(f, lines, env) {
  const r = recorder(lines, env);
  const d = decideByRules(f, r.s, r.e);
  if (d.stop) {
    if (d.durable) r.emit({ kind: 'corroborate', key: 'setting', facts: d.durable });
    return { steps: r.steps, stop: d.stop, preimagePast: false };
  }
  const warnings = [...(d.warnings || [])];
  if (d.nextAttempt) r.emit({ kind: 'next-attempt', attempt: r.s.attempt + 1 });
  const adopt = d.adopt || new Map();
  for (const key of keysOf(f)) {
    const entry = r.s.disp.get(key);
    if (r.s.pending !== key && entry && entry.d !== 'N') continue;
    const a = adopt.get(key);
    if (a) { r.emit({ kind: 'corroborate', key, facts: a.facts, ...(a.observed ? { provenance: 'observed' } : {}) }); continue; }
    sendForward(key, r.s, r.e, r.emit, r.applyWrite, warnings);
  }
  return { steps: r.steps, finish: { sends: r.sends, warnings }, preimagePast: Boolean(d.preimagePast) };
}

// A first run's whole course: the open, then each operation as the branch's org and failure make it. A refused navigation or attachment is
// settled refused and rolled back by the SDK (`boundary`: the run ends there), and its rerun begins the next attempt and finishes it.
function firstCourse(f, branch) {
  const m = manifestOf(f);
  const r = recorder([], freshEnv(ORGS[branch.org]));
  r.emit({ kind: 'open', manifest: m });
  let boundary = null;
  for (const key of keysOf(f)) {
    if (sendForward(key, r.s, r.e, r.emit, r.applyWrite, [], branch.fail) !== 'refused') continue;
    const kind = key === 'sitemap' ? 'delete' : 'batch';
    r.emit({ kind: 'rollback-announce', rollback: kind });
    r.applyWrite(`rollback-${kind}`);
    r.emit({ kind: 'rollback-settle', disposition: 'A' });
    boundary = r.steps.length;
    r.emit({ kind: 'next-attempt', attempt: 2 });
    for (const again of keysOf(f)) sendForward(again, r.s, r.e, r.emit, r.applyWrite, []);
    break;
  }
  return { m, org: ORGS[branch.org], steps: r.steps, boundary };
}

const linesOf = (steps, from = []) => [...from, ...steps.filter((x) => x.line).map((x) => x.line)].map((l, i) => { const { seq, ...rest } = l; return { seq: i + 1, ...rest }; });
function envAfter(org, steps, from = null) {
  const e = from ? cloneEnv(from) : freshEnv(org);
  for (const x of steps) if (x.apply) envApply(e, x.apply);
  return e;
}
const labelOf = (x) => (x.apply ? `apply ${x.apply}` : [x.line.kind, x.line.key, x.line.facts && x.line.facts.method].filter(Boolean).join(' '));

// ---- the one place the interpreter departs from the rules -------------------------------------------------------------------------------
// Past the point a rerun carries on from, the rules take the setting still at the value the platform made its row with (the create has not
// written it yet) as they take it at that point: nothing of the create's is there. The interpreter stops there instead, saying the setting is
// already there though it was never sent, and writes and sends nothing - in the rerun that meets it, and in each rerun after. Every pair whose
// rerun meets that ends as written here; when the interpreter follows the rules, this entry becomes null and only those pairs change.
const SETTING_AT_EARLIER_VALUE_PAST_RESUME = { stop: { key: 'setting', why: WHY.pastResume } };

// ---- the enumeration ------------------------------------------------------------------------------------------------------------------
const EXCLUDED = {
  'no record': 'the first point is before any line: the first run left nothing to rerun',
  'second point at the start': 'the second run interrupted before its first step leaves the record and the environment as the first point did',
  'second point at its own stop': 'the second run ends there by itself, unresolved: that is no interruption',
  'healthy prefix': 'a first run that fails only later is, up to that failure, the healthy run of the same fixture, step for step',
};

function enumerate() {
  const pairs = [];
  const excluded = Object.fromEntries(Object.keys(EXCLUDED).map((k) => [k, 0]));
  const firstPoints = [];
  for (const f of FIXTURES) {
    const healthy = firstCourse(f, BRANCHES[0]);
    for (const branch of BRANCHES) {
      const course = branch === BRANCHES[0] ? healthy : firstCourse(f, branch);
      // Where a first-run-only failure makes its first step of its own.
      let diverge = 0;
      if (branch.fail) while (diverge < course.steps.length && labelOf(course.steps[diverge]) === labelOf(healthy.steps[diverge])) diverge += 1;
      for (let p1 = 0; p1 <= course.steps.length; p1 += 1) {
        if (p1 === 0) { excluded['no record'] += 1; continue; }
        const lines = linesOf(course.steps.slice(0, p1));
        const env = envAfter(course.org, course.steps.slice(0, p1));
        const second = runByRules(f, lines, env);
        if (branch.fail && p1 <= diverge) { excluded['healthy prefix'] += second.steps.length + 1; continue; }
        const point = { f, branch, course, p1, lines, env, second };
        firstPoints.push(point);
        for (let p2 = 0; p2 <= second.steps.length; p2 += 1) {
          if (p2 === 0) { excluded['second point at the start'] += 1; continue; }
          if (second.stop && p2 === second.steps.length) { excluded['second point at its own stop'] += 1; continue; }
          const lines2 = linesOf(second.steps.slice(0, p2), lines);
          const env2 = envAfter(course.org, second.steps.slice(0, p2), env);
          const last = runByRules(f, lines2, env2);
          const preimage = second.preimagePast || last.preimagePast;
          const expected = preimage && SETTING_AT_EARLIER_VALUE_PAST_RESUME ? { ...SETTING_AT_EARLIER_VALUE_PAST_RESUME, steps: [] } : last;
          pairs.push({ id: `${f.id} | ${branch.name} | ${p1} | ${p2}`, point, p2, lines2, env2, expected, preimage, cls: classOf(course, p1, second, p2) });
        }
      }
    }
  }
  return { pairs, excluded, firstPoints };
}

// The six kinds of second point app-rerun-repeated.test.js names, read from the steps around the two points. A pair may be of more than one
// (a rerun that ends with the proof of its last write is also killed as it removes its record); most are of none.
const CLASSES = [
  'just after a rerun proved what the first run left',
  'after a lookup result is recorded, before its write',
  'after the rollback is recorded, before the next attempt',
  'inside the next attempt, at a later write',
  'just after a later run proved a write of the next attempt',
  'as a finished rerun removes its record, then another rerun',
];
function classOf(course, p1, second, p2) {
  const last = second.steps[p2 - 1];
  const before = p2 >= 2 ? second.steps[p2 - 2] : course.steps[p1 - 1];
  const kindOf = (x) => x && x.line && x.line.kind;
  const inNext = course.boundary !== null && p1 > course.boundary;
  const out = [];
  if (kindOf(last) === 'corroborate') out.push(inNext ? 4 : 0);
  if (['bind', 'outcome'].includes(kindOf(last)) || (kindOf(last) === 'announce' && kindOf(before) === 'bind')) out.push(1);
  if (course.boundary === p1) out.push(kindOf(last) === 'next-attempt' || last.apply === 'app' ? 2 : 3);
  if (second.finish && p2 === second.steps.length) out.push(5);
  return out;
}

// ---- execution --------------------------------------------------------------------------------------------------------------------------
// The environment a finished create leaves: each write of the last attempt applied once, every effect there, an optional write the create
// proved it did not make absent.
function unfinished(f, lines, e) {
  const s = stateOf(lines);
  const out = [];
  const lastRollback = Math.max(e.applies.lastIndexOf('rollback-delete'), e.applies.lastIndexOf('rollback-batch'));
  const attempt = e.applies.slice(lastRollback + 1);
  for (const key of new Set(attempt)) if (attempt.filter((k) => k === key).length > 1) out.push(`${key} applied twice`);
  if (e.app !== (f.publish ? 'published' : 'draft')) out.push(`the app is ${e.app}`);
  if (!e.nav || !e.attached) out.push('the navigation is not there and attached');
  for (const key of keysOf(f).filter((k) => k.startsWith('member/'))) if (!e.members.has(key)) out.push(`${key} is missing`);
  const d = (k) => (s.disp.get(k) || {}).d;
  if (e.assoc !== (d('role') === 'A')) out.push(`the role association is ${e.assoc} with the role ${d('role')}`);
  const value = e.setting && e.setting.value;
  if (['A', 'K'].includes(d('setting')) ? value !== K.SETTING_VALUE : value === K.SETTING_VALUE) out.push(`the setting holds ${value} with the setting ${d('setting')}`);
  return out;
}
const sameSteps = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const REPORTED = /^The create's (\S+) could not be proved: (.*)\.$/;

function outcomeProblems(f, expected, real) {
  if (expected.stop) {
    const got = real.result && REPORTED.exec(real.result.unresolved || '');
    if (!got || got[1] !== expected.stop.key || !expected.stop.why.test(got[2])) return [`stops at ${expected.stop.key} (${expected.stop.why}), not ${JSON.stringify(real.result)}`];
    return sameSteps(real.steps, expected.steps) ? [] : [`writes or sends ${real.steps.map(labelOf).join(', ') || 'nothing'} before it stops, not ${expected.steps.map(labelOf).join(', ') || 'nothing'}`];
  }
  const out = [];
  if (!real.result || real.result.done !== true) return [`finishes, not ${JSON.stringify(real.result)}`];
  if (!sameSteps(real.steps, expected.steps)) out.push(`takes ${real.steps.map(labelOf).join(', ')}, not ${expected.steps.map(labelOf).join(', ')}`);
  const sends = real.steps.filter((x) => x.apply).map((x) => x.apply);
  if (!sameSteps(sends, expected.finish.sends)) out.push(`sends ${sends.join(', ')}, not ${expected.finish.sends.join(', ')}`);
  if (!sameSteps(real.result.result.warnings || [], expected.finish.warnings)) out.push(`warns ${JSON.stringify(real.result.result.warnings || [])}`);
  out.push(...unfinished(f, real.lines, real.env));
  return out;
}

let run = null;
async function executeAll() {
  if (run) return run;
  const { pairs, excluded, firstPoints } = enumerate();
  const executed = new Map();
  const drift = [];
  // The second run in full, once per first point: the steps the rules predict, or - where it meets the setting at its earlier value past the
  // point it carries on from - the stop written above, with nothing written or sent.
  for (const point of firstPoints) {
    const real = await runReal(point.second ? manifestOf(point.f) : null, point.lines, point.env);
    const want = point.second.preimagePast && SETTING_AT_EARLIER_VALUE_PAST_RESUME ? { ...SETTING_AT_EARLIER_VALUE_PAST_RESUME, steps: [] } : point.second;
    const problems = want.stop ? outcomeProblems(point.f, want, real) : sameSteps(real.steps, want.steps) && real.result && real.result.done ? [] : [`takes ${real.steps.map(labelOf).join(', ')} and ends ${JSON.stringify(real.result)}`];
    if (problems.length) drift.push(`${point.f.id} | ${point.branch.name} | ${point.p1}: ${problems.join('; ')}`);
  }
  for (const pair of pairs) {
    const { f, lines, env } = pair.point;
    const m = manifestOf(f);
    const second = await runReal(m, lines, env, pair.p2);
    // The second run killed at its point leaves what the rules say it wrote and applied up to there (nothing, where it stopped at once).
    const wantLines = pair.preimage && SETTING_AT_EARLIER_VALUE_PAST_RESUME ? lines : pair.lines2;
    const problems = [];
    if (!sameSteps(second.lines, wantLines)) problems.push(`the second run leaves ${second.lines.length} lines, not ${wantLines.length}`);
    const last = await runReal(m, second.lines, second.env);
    problems.push(...outcomeProblems(f, pair.expected, last));
    executed.set(pair.id, problems);
  }
  run = { pairs, excluded, firstPoints, executed, drift };
  return run;
}

test('the first runs are records the interpreter reads, and the rules are not taken from it', async () => {
  const { firstPoints } = await executeAll();
  assert.ok(firstPoints.length > 0);
  // Each whole first course folds: a first run's steps are lines a real run writes.
  for (const f of FIXTURES) for (const branch of BRANCHES) {
    const c = firstCourse(f, branch);
    const real = await runReal(c.m, linesOf(c.steps), envAfter(c.org, c.steps));
    assert.equal(real.result && real.result.done, true, `${f.id} | ${branch.name}: the whole course is a finished record: ${JSON.stringify(real.result)}`);
    assert.deepEqual(real.steps, [], `${f.id} | ${branch.name}: a finished record is retired with nothing sent`);
  }
});

test('the second run from every first point takes the steps the rules predict', async () => {
  const { drift } = await executeAll();
  assert.deepEqual(drift, [], 'every second run takes the steps the rules predict');
});

test('every legal pair of interruptions is executed and ends as the rules say', async () => {
  const { pairs, excluded, executed } = await executeAll();
  const enumerated = new Set(pairs.map((p) => p.id));
  assert.equal(enumerated.size, pairs.length, 'no pair is listed twice');
  const notExecuted = [...enumerated].filter((x) => !executed.has(x));
  const notEnumerated = [...executed.keys()].filter((x) => !enumerated.has(x));
  assert.deepEqual(notExecuted, [], 'every enumerated pair was executed');
  assert.deepEqual(notEnumerated, [], 'every executed pair was enumerated');
  const wrong = [...executed].filter(([, problems]) => problems.length).map(([x, problems]) => `${x}: ${problems.join('; ')}`);
  assert.deepEqual(wrong.slice(0, 20), [], `every pair ends as its rules say (${wrong.length} do not)`);
  const finish = pairs.filter((p) => p.expected.finish).length;
  const preimage = pairs.filter((p) => p.preimage).length;
  const ex = Object.values(excluded).reduce((a, b) => a + b, 0);
  process.stdout.write(`# pairs: fixtures=${FIXTURES.length} branches=${BRANCHES.length} enumerated=${pairs.length} executed=${executed.size} excluded=${ex} `
    + `finish=${finish} stop=${pairs.length - finish} preimage=${preimage}\n`);
  process.stdout.write(`# excluded: ${Object.entries(excluded).map(([k, v]) => `${k}=${v}`).join(' ')}\n`);
  const byClass = CLASSES.map((c, i) => `${i + 1}=${pairs.filter((p) => p.cls.includes(i)).length}`).join(' ');
  process.stdout.write(`# classes: ${byClass} other=${pairs.filter((p) => !p.cls.length).length}\n`);
  const kinds = new Map();
  for (const p of pairs) {
    const k = p.preimage ? 'stop setting (earlier value past the resume point)' : p.expected.finish ? 'finish' : `stop ${p.expected.stop.key}`;
    kinds.set(k, (kinds.get(k) || 0) + 1);
  }
  process.stdout.write(`# outcomes: ${[...kinds].map(([k, v]) => `${k}=${v}`).join('; ')}\n`);
});

// ---- the real processes ------------------------------------------------------------------------------------------------------------------
// Each history of app-rerun-repeated.test.js (fixture p2-v0-publish) as its pair: the first run's branch, the step its first point ends at
// (after the next attempt begins, with `inNext`), the step the second ends at in the rerun the rules predict (`full`: its whole course), the
// kind of point it names, and its end.
const P2 = FIXTURES.find((f) => f.id === 'p2-v0-publish');
const P2_KEYS = keysOf(P2);
const after = (key) => P2_KEYS.slice(P2_KEYS.indexOf(key) + 1);
const NEXT = ['attach', 'role', 'setting', 'member/app', 'member/sitemap', 'member/page/0', 'member/page/1', 'publish'];
const PROVED = ['app', 'sitemap', 'attach', 'setting', 'member/app', 'member/sitemap', 'member/page/0', 'member/page/1', 'publish'];
const REAL = [
  { id: 'app applied unread, then the rerun killed just after it proved the app', branch: 'healthy', p1: 'apply app', p2: 'corroborate app', cls: 0, sent: after('app') },
  { id: 'app applied unread, then the rerun killed with the role it found recorded and not yet written', branch: 'healthy', p1: 'apply app', p2: 'bind role', cls: 1, sent: after('attach') },
  { id: 'app applied unread, then the rerun killed with the setting POST recorded and not yet sent', branch: 'healthy', p1: 'apply app', p2: 'bind setting POST', cls: 1, sent: after('role') },
  { id: 'setting PATCH recorded by the first run, then the rerun killed after announcing it and before sending it', branch: 'row-other-value', p1: 'bind setting PATCH', p2: 'announce setting', cls: 1, stop: 'setting', sent: [] },
  { id: 'navigation refused, killed after its rollback by DELETE was recorded, then the next attempt\'s app applied unread', branch: 'navigation-refused', p1: 'rollback-settle', p2: 'apply app', cls: 2, sent: after('app') },
  { id: 'attach refused, killed after its rollback by change set was recorded, then the next attempt\'s app applied unread', branch: 'attach-refused', p1: 'rollback-settle', p2: 'apply app', cls: 2, sent: after('app') },
  ...NEXT.map((key) => ({ id: `attach refused and rolled back, then the next attempt's ${key} applied unread`, branch: 'attach-refused', p1: 'rollback-settle', p2: `apply ${key}`, cls: 3,
    ...(key === 'role' ? { stop: 'role', sent: [] } : { sent: after(key) }) })),
  ...PROVED.map((key) => ({ id: `attach refused and rolled back, the next attempt's ${key} applied unread, then a rerun killed just after it proved it`, branch: 'attach-refused',
    p1: `apply ${key}`, inNext: true, p2: `corroborate ${key}`, cls: 4, sent: after(key) })),
  { id: 'app applied unread, then the rerun finished and was killed removing its record', branch: 'healthy', p1: 'apply app', p2: 'full', cls: 5, sent: [] },
];

test('each real-process history is one enumerated pair, ends as that pair, and the six kinds of point are each reached by one', async () => {
  const { pairs, executed } = await executeAll();
  // The histories named here are those the real-process file runs: the same ids, and the same lists of writes it builds two families from.
  const src = fs.readFileSync(path.join(SORTED_TESTS_DIR, 'cli/app-rerun-repeated.test.js'), 'utf8').replace(/\\'/g, '\'');
  for (const [name, list] of [['NEXT', NEXT], ['PROVED', PROVED]]) assert.ok(src.includes(`const ${name} = [${list.map((k) => `'${k}'`).join(', ')}];`), `${name} is the real-process list`);
  for (const h of REAL) {
    const template = h.id.replace(/the next attempt's (\S+) applied/, 'the next attempt\'s ${key} applied');
    assert.ok(src.includes(h.id) || src.includes(template), `${h.id} is a real-process history`);
  }
  assert.equal(new Set(REAL.map((h) => h.id)).size, 24, 'the 24 histories, each once');
  const mapped = new Map();
  for (const h of REAL) {
    const course = firstCourse(P2, BRANCHES.find((b) => b.name === h.branch));
    const start = h.inNext ? course.steps.findIndex((x) => x.line && x.line.kind === 'next-attempt') : 0;
    const p1 = course.steps.findIndex((x, i) => i >= start && labelOf(x) === h.p1) + 1;
    const candidates = pairs.filter((p) => p.point.f === P2 && p.point.branch.name === h.branch && p.point.p1 === p1);
    const pair = h.p2 === 'full' ? candidates.find((p) => p.p2 === p.point.second.steps.length) : candidates.find((p) => labelOf(p.point.second.steps[p.p2 - 1]) === h.p2);
    assert.ok(pair, `${h.id}: its pair is enumerated`);
    assert.equal(mapped.has(pair.id), false, `${h.id}: no other history is this pair`);
    mapped.set(pair.id, h.id);
    assert.deepEqual(executed.get(pair.id), [], `${h.id}: ${pair.id} was executed and ended as its rules say`);
    assert.ok(pair.cls.includes(h.cls), `${h.id}: ${pair.id} is a point of the kind '${CLASSES[h.cls]}'`);
    if (h.stop) assert.equal(pair.expected.stop && pair.expected.stop.key, h.stop, `${h.id}: it ends unresolved at ${h.stop}`);
    else assert.deepEqual(pair.expected.finish && pair.expected.finish.sends, h.sent, `${h.id}: the last run sends only what no earlier run applied`);
  }
  const reached = new Set(REAL.map((h) => h.cls));
  process.stdout.write(`# real: mapped=${mapped.size}/${REAL.length} classes=${reached.size}/${CLASSES.length}\n`);
  assert.deepEqual(CLASSES.filter((_, i) => !reached.has(i)), [], 'each kind of point has a real-process history');
});
