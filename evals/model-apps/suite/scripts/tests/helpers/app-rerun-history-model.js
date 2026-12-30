'use strict';
// An INDEPENDENT model of the histories an unnamed `apps.js create` can leave behind and what its rerun must then do - written from the
// supported command lines and the order the platform is written in, not from the product's own operation list, so that it can disagree
// with the product. app-rerun-histories.test.js runs every history it lists as real processes. `LEGAL` is the table of the cells a
// history can reach (operation x disposition x observation x layer), written out here by hand rather than collected from the histories,
// and `coverage` says which of them the histories that passed reached.
//
// A fixture is one supported create: one or two pages, no views or two, a draft or a publish, a custom solution or a system one. Its
// operations are the writes the create makes, in order, each named by the request that carries it at the transport:
//   app             POST /appmodules
//   sitemap         POST /sitemaps
//   attach          POST /AddAppComponents             (the navigation and every pinned view, one request)
//   role            POST /appmodules(<id>)/appmoduleroles_association/$ref
//   setting         POST /appsettings, or PATCH /appsettings(<id>) when the row is already there
//   member/app      POST /AddSolutionComponent         (the 1st; none in a system solution)
//   member/sitemap  POST /AddSolutionComponent         (the 2nd)
//   member/page/<i> POST /AddSolutionComponent         (the 3rd and on, in page order)
//   publish         POST /PublishXml                   (only when --publish)
// Three single interruptions per operation (helpers/app-rerun-preload.js does the killing):
//   U present  killed after the request reached the platform, before its answer was read: the effect is there, unproved. The rerun proves it.
//   A present  killed just after the run recorded the answer (the 'a-point': its next write in the record folder): the rerun goes on.
//   U absent   killed just before the request was sent, so after the run said it would send it: nothing is there, and nothing proves it
//              never left. The rerun stops with the record kept and sends nothing - it never sends again merely because nothing appears.
// The role is the one write whose U present the rerun cannot prove: it is made before the app is published (or with no publish at all), and
// the platform hides a draft app's role associations (the read answers 404), so what the rerun reads of it is 'hidden', which proves neither
// way. Those histories stop with the record kept, as a U absent does. That a U role IS adopted when its association can be seen is shown by
// the separate positive control (CONTROL), whose app a maker published between the runs.
// U present and A present over the eight custom-solution fixtures are the floor of 144.

const FIXTURES = [];
for (const pages of [1, 2]) {
  for (const views of [0, 2]) {
    for (const publish of [false, true]) FIXTURES.push({ id: `p${pages}-v${views}-${publish ? 'publish' : 'draft'}`, pages, views, publish, system: false });
  }
}
// A system solution (Default) holds every component already: no membership adds, the solution itself still named and read.
const SYSTEM_FIXTURES = [{ id: 'system-p1-v0-draft', pages: 1, views: 0, publish: false, system: true }, { id: 'system-p2-v2-publish', pages: 2, views: 2, publish: true, system: true }];

const ADD = '^/AddSolutionComponent$';
/** The fixture's operations in order: { op, method, path (a regular expression below /api/data/v9.x), nth (of matches of that path) }. */
function operationsOf(f, { settingPatch = false } = {}) {
  const ops = [
    { op: 'app', method: 'POST', path: '^/appmodules$' },
    { op: 'sitemap', method: 'POST', path: '^/sitemaps' },
    { op: 'attach', method: 'POST', path: '^/AddAppComponents$' },
    { op: 'role', method: 'POST', path: 'appmoduleroles_association/\\$ref$' },
    settingPatch ? { op: 'setting', method: 'PATCH', path: '^/appsettings\\(' } : { op: 'setting', method: 'POST', path: '^/appsettings$' },
  ];
  if (!f.system) {
    ops.push({ op: 'member/app', method: 'POST', path: ADD, nth: 1 }, { op: 'member/sitemap', method: 'POST', path: ADD, nth: 2 });
    for (let i = 0; i < f.pages; i += 1) ops.push({ op: `member/page/${i}`, method: 'POST', path: ADD, nth: 3 + i });
  }
  if (f.publish) ops.push({ op: 'publish', method: 'POST', path: '^/PublishXml$' });
  return ops;
}
const familyOf = (op) => op.replace(/\/\d+$/, '');
const layerOf = (f) => (f.publish ? 'published' : 'draft');
const rule = (o, answer, more = {}) => ({ method: o.method, path: o.path, ...(o.nth ? { nth: o.nth } : {}), answer, ...more });

// The legal cells, by hand. Membership adds are no cells of a system solution, which instead has its own; a draft has no publish.
const FORWARD = ['app', 'sitemap', 'attach', 'role', 'setting', 'member/app', 'member/sitemap', 'member/page', 'publish'];
const LEGAL = new Set([
  ...['draft', 'published'].flatMap((layer) => FORWARD.filter((fam) => fam !== 'publish' || layer === 'published')
    .flatMap((fam) => [fam === 'role' && layer === 'draft' ? 'role|U|hidden|draft' : `${fam}|U|present|${layer}`, `${fam}|A|present|${layer}`, `${fam}|U|absent|${layer}`])),
  'member|none|system|draft', 'member|none|system|published',
  // An optional lookup that failed (L) or found nothing (F); a coded refusal (W); an uncertain answer (U).
  'role|L|absent|published', 'role|F|absent|published', 'role|F|absent|draft', 'role|W|absent|published', 'role|U|unknown|published', 'role|U|lost|published',
  'setting|L|absent|published', 'setting|F|absent|published', 'setting|W|absent|published', 'setting|U|unknown|published', 'setting|U|lost|published',
  // A row already there: the requested value (K, no write), or another (bound, then PATCHed).
  'setting|K|present|published', 'setting|N|bound|published', 'setting|U|patched|published', 'setting|A|patched|published',
  // The SDK's own rollback after a refused forward write: a DELETE of the app, or a change set of the app and its navigation.
  'rollback|A|delete|published', 'rollback|A|batch|published', 'rollback|U|lost|published', 'rollback|U|absent|published', 'rollback|A|then-killed|published',
  'app|refused|absent|published',
  'attempt-2|U|present|published', 'attempt-2|U|absent|published', 'attempt-2|A|present|published', 'attempt-2|sitemap-U|present|published', 'attempt-3|A|finished|published',
  'retire|killed|once|published', 'retire|killed|twice|published',
]);

/** The single-interruption histories: { id, fixture, runs: [{ faults }], expect, cells }. */
function singleHistories(fixtures = FIXTURES) {
  const out = [];
  for (const f of fixtures) {
    const layer = layerOf(f);
    const system = f.system ? [`member|none|system|${layer}`] : [];
    for (const o of operationsOf(f)) {
      const fam = familyOf(o.op);
      // The role is written before any publish, so its app is a draft then whatever the fixture asks: its association is hidden.
      if (fam === 'role') out.push({ id: `${f.id} U ${o.op}`, fixture: f, runs: [{ faults: [rule(o, 'kill-after')] }], expect: 'unresolved', cells: ['role|U|hidden|draft'] });
      else out.push({ id: `${f.id} U ${o.op}`, fixture: f, runs: [{ faults: [rule(o, 'kill-after')] }], expect: 'finished', cells: [`${fam}|U|present|${layer}`, ...system] });
      out.push({ id: `${f.id} A ${o.op}`, fixture: f, runs: [{ faults: [rule(o, 'a-point')] }], expect: 'finished', cells: [`${fam}|A|present|${layer}`, ...system] });
      out.push({ id: `${f.id} unsent ${o.op}`, fixture: f, runs: [{ faults: [rule(o, 'kill-before')] }], expect: 'unresolved', cells: [`${fam}|U|absent|${layer}`] });
    }
  }
  return out;
}

const ROLE_WARNING = /^App roles: could not associate the 'System Administrator' role with the app/;
const ROLE_ABSENT = /^App roles: no 'System Administrator' role/;
const SETTING_WARNING = /^App setting 'HeaderAndNavigationRefresh' was not applied/;
const P2 = FIXTURES.find((f) => f.id === 'p2-v0-publish');
const D2 = FIXTURES.find((f) => f.id === 'p2-v0-draft');
const opOf = (f, name, opts) => operationsOf(f, opts).find((o) => o.op === name);
const ROLES = { method: 'GET', path: '^/roles\\?' };
const DEFINITIONS = { method: 'GET', path: '^/settingdefinitions\\?' };
// The SDK's read of the app's existing header setting row, before it chooses POST, PATCH or nothing.
const EXISTING = { method: 'GET', path: '^/appsettings(/Microsoft\\.Dynamics\\.CRM\\.RetrieveUnpublishedMultiple\\(\\))?\\?', nth: 1 };
const DELETE = { method: 'DELETE', path: '^/appmodules\\(' };
const BATCH = { method: 'POST', path: '^/\\$batch$' };

/**
 * The exceptional and repeated histories: each one or more runs with their own faults, then a rerun whose outcome is `expect`:
 *   'finished'    one app, finished as the fixture asks, the first run's app (`fresh`: any one app, as a create that proved it made nothing
 *                 may begin again); `absent` names what the finished app must NOT have (an optional write the first run proved it did not
 *                 make), `warning` a warning the finishing run must repeat
 *   'unresolved'  the rerun stops with APP_CREATE_UNRESOLVED, the record kept, and sends no write
 * With `uncertain` (a fault rule), whatever the rerun does, the FIRST run stopped itself at the write that rule answered: it exits 1 with
 * APP_CREATE_UNRESOLVED, keeps one record and sends no write after it. A setting write the service applied before its answer was lost is
 * then finished by the rerun, as a kill after its send is: the setting row is there, exactly, so the rerun adopts it rather than writing it
 * again. The role's lost answer stays unresolved only because a draft app's role associations cannot be read.
 */
function exceptionalHistories() {
  const roleRef = opOf(P2, 'role');
  const setting = opOf(P2, 'setting');
  const patch = opOf(P2, 'setting', { settingPatch: true });
  const list = [
    { id: 'role lookup fails coded', fixture: P2, runs: [{ faults: [rule(ROLES, { status: 500 }, { arm: true })] }], expect: 'finished', absent: ['role'], warning: ROLE_WARNING, cells: ['role|L|absent|published'] },
    { id: 'role lookup fails uncoded', fixture: P2, runs: [{ faults: [rule(ROLES, { status: 502, code: null }, { arm: true })] }], expect: 'finished', absent: ['role'], warning: ROLE_WARNING, cells: ['role|L|absent|published'] },
    { id: 'role lookup finds no role', fixture: P2, org: { roles: [] }, runs: [{ faults: [rule(ROLES, 'a-point')] }], expect: 'finished', absent: ['role'], warning: ROLE_ABSENT, cells: ['role|F|absent|published'] },
    { id: 'role lookup finds no role, draft', fixture: D2, org: { roles: [] }, runs: [{ faults: [rule(ROLES, 'a-point')] }], expect: 'finished', absent: ['role'], warning: ROLE_ABSENT, cells: ['role|F|absent|draft'] },
    { id: 'role write refused coded', fixture: P2, runs: [{ faults: [rule(roleRef, { status: 400 }, { arm: true })] }], expect: 'finished', absent: ['role'], warning: ROLE_WARNING, cells: ['role|W|absent|published'] },
    { id: 'role write answered uncoded 500', fixture: P2, runs: [{ faults: [rule(roleRef, { status: 500, code: null })] }], expect: 'unresolved', uncertain: roleRef, cells: ['role|U|unknown|published'] },
    { id: 'role write answered with an HTML page', fixture: P2, runs: [{ faults: [rule(roleRef, 'html')] }], expect: 'unresolved', uncertain: roleRef, cells: ['role|U|unknown|published'] },
    { id: 'role write answer lost', fixture: P2, runs: [{ faults: [rule(roleRef, 'lost')] }], expect: 'unresolved', uncertain: roleRef, cells: ['role|U|lost|published'] },
    { id: 'setting definition lookup fails', fixture: P2, runs: [{ faults: [rule(DEFINITIONS, { status: 500 }, { arm: true })] }], expect: 'finished', absent: ['setting'], warning: SETTING_WARNING, cells: ['setting|L|absent|published'] },
    { id: 'setting definition absent', fixture: P2, org: { settingDefinitions: [] }, runs: [{ faults: [rule(DEFINITIONS, 'a-point')] }], expect: 'finished', absent: ['setting'], warning: SETTING_WARNING, cells: ['setting|F|absent|published'] },
    { id: 'setting write refused coded', fixture: P2, runs: [{ faults: [rule(setting, { status: 400 }, { arm: true })] }], expect: 'finished', absent: ['setting'], warning: SETTING_WARNING, cells: ['setting|W|absent|published'] },
    { id: 'setting write answered uncoded 503', fixture: P2, runs: [{ faults: [rule(setting, { status: 503, code: null })] }], expect: 'unresolved', uncertain: setting, cells: ['setting|U|unknown|published'] },
    { id: 'setting write answer lost', fixture: P2, runs: [{ faults: [rule(setting, 'lost')] }], expect: 'finished', uncertain: setting, cells: ['setting|U|lost|published'] },
    { id: 'setting already holds the value', fixture: P2, org: { autoSetting: '2' }, runs: [{ faults: [rule(EXISTING, 'a-point')] }], expect: 'finished', cells: ['setting|K|present|published'] },
    { id: 'setting row bound, killed before its PATCH', fixture: P2, org: { autoSetting: '0' }, runs: [{ faults: [rule(EXISTING, 'a-point')] }], expect: 'finished', cells: ['setting|N|bound|published'] },
    { id: 'setting PATCH applied, answer unread', fixture: P2, org: { autoSetting: '0' }, runs: [{ faults: [rule(patch, 'kill-after')] }], expect: 'finished', cells: ['setting|U|patched|published'] },
    { id: 'setting PATCH answered', fixture: P2, org: { autoSetting: '0' }, runs: [{ faults: [rule(patch, 'a-point')] }], expect: 'finished', cells: ['setting|A|patched|published'] },
    { id: 'sitemap refused, app rolled back by DELETE', fixture: P2, runs: [{ faults: [rule(opOf(P2, 'sitemap'), { status: 400 })] }], expect: 'finished', cells: ['rollback|A|delete|published'] },
    { id: 'attach refused, both rolled back in a change set', fixture: P2, runs: [{ faults: [rule(opOf(P2, 'attach'), { status: 400 })] }], expect: 'finished', cells: ['rollback|A|batch|published'] },
    { id: 'attach refused, rollback change set answer lost', fixture: P2, runs: [{ faults: [rule(opOf(P2, 'attach'), { status: 400 }), rule(BATCH, 'lost')] }], expect: 'unresolved', cells: ['rollback|U|lost|published'] },
    { id: 'sitemap refused, killed before the rollback DELETE is sent', fixture: P2, runs: [{ faults: [rule(opOf(P2, 'sitemap'), { status: 400 }), rule(DELETE, 'kill-before')] }], expect: 'unresolved', cells: ['rollback|U|absent|published'] },
    { id: 'sitemap refused, killed after the rollback was recorded', fixture: P2, runs: [{ faults: [rule(opOf(P2, 'sitemap'), { status: 400 }), rule(DELETE, 'a-point')] }], expect: 'finished', cells: ['rollback|A|then-killed|published'] },
    { id: 'app write refused coded', fixture: P2, runs: [{ faults: [rule(opOf(P2, 'app'), { status: 400 })] }], expect: 'finished', fresh: true, cells: ['app|refused|absent|published'] },
    { id: 'attempt 2 app applied, answer unread', fixture: P2, runs: [{ faults: [rule(opOf(P2, 'attach'), { status: 400 })] }, { faults: [rule(opOf(P2, 'app'), 'kill-after')] }], expect: 'finished', cells: ['attempt-2|U|present|published'] },
    { id: 'attempt 2 killed before its app is sent', fixture: P2, runs: [{ faults: [rule(opOf(P2, 'attach'), { status: 400 })] }, { faults: [rule(opOf(P2, 'app'), 'kill-before')] }], expect: 'unresolved', cells: ['attempt-2|U|absent|published'] },
    { id: 'attempt 2 app answered', fixture: P2, runs: [{ faults: [rule(opOf(P2, 'attach'), { status: 400 })] }, { faults: [rule(opOf(P2, 'app'), 'a-point')] }], expect: 'finished', cells: ['attempt-2|A|present|published'] },
    { id: 'attempt 2 sitemap applied, answer unread', fixture: P2, runs: [{ faults: [rule(opOf(P2, 'attach'), { status: 400 })] }, { faults: [rule(opOf(P2, 'sitemap'), 'kill-after')] }], expect: 'finished', cells: ['attempt-2|sitemap-U|present|published'] },
    { id: 'attempt 2 rolled back as well, attempt 3 finishes', fixture: P2, runs: [{ faults: [rule(opOf(P2, 'attach'), { status: 400 })] }, { faults: [rule(opOf(P2, 'attach'), { status: 400 })] }], expect: 'finished', cells: ['attempt-3|A|finished|published'] },
    { id: 'finished, killed as its record is removed', fixture: P2, runs: [{ faults: [], killAtRetire: true }], expect: 'finished', cells: ['retire|killed|once|published'] },
    { id: 'finished, killed as its record is removed, twice', fixture: P2, runs: [{ faults: [], killAtRetire: true }, { faults: [], killAtRetire: true }], expect: 'finished', cells: ['retire|killed|twice|published'] },
  ];
  return list.map((h) => ({ ...h, id: `exceptional: ${h.id}` }));
}

// The positive control of the U role: the same interruption as `p2-v0-draft U role`, but a maker publishes the app before the rerun (`between`
// adds that PublishXml to the environment, through the fake's own publish), so the rerun reads the association it made and adopts it. The app
// is then published although the command did not ask for it (`published`).
const CONTROL = { id: 'control: a role write applied, answer unread, then the app published by a maker', fixture: D2, runs: [{ faults: [rule(opOf(D2, 'role'), 'kill-after')] }],
  between: 'publish', expect: 'finished', published: true, cells: ['role|U|present|published'] };

/** The oracle: of the legal cells, those `executed` (histories that passed) reached, those none reached, and any cell a history claims that is not legal. */
function coverage(executed) {
  const reached = new Set();
  const illegal = new Set();
  for (const h of executed) for (const c of h.cells) (LEGAL.has(c) ? reached : illegal).add(c);
  return { enumerated: LEGAL.size, executed: executed.length, distinct: new Set(executed.map((h) => h.id)).size, reached: reached.size, uncovered: [...LEGAL].filter((c) => !reached.has(c)), illegal: [...illegal] };
}

module.exports = { FIXTURES, SYSTEM_FIXTURES, LEGAL, CONTROL, operationsOf, singleHistories, exceptionalHistories, coverage, ROLE_WARNING, ROLE_ABSENT, SETTING_WARNING };
