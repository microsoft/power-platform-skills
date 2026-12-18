'use strict';
// Scenarios for the three writer leaves the bare-V8 proof did not run yet: the pages phase's shared-page scan (pages-shared-scan.js),
// the form shells, sub-grids, form events and metadata-race read (run-form-grids.js), and the site map removal fence and rewrite
// (sitemap-fence.js). Each scenario hands a part a scripted SDK and a hand clock, and logs every request, every wait and what each
// answers, in order. The parts are handed in and this file requires only the plain-value helpers of writer-leaves-vectors.js, so the
// same scenarios run on Node and inside the bare-V8 realm (helpers/hosted-realm.js), where the clock is built in the realm too.
//
// The waits are driven on the hand clock one millisecond short of each, then the last millisecond: the trail records what was sent and
// how many waits were pending at each of those instants, so a wait taken early, late, twice, or on a timer of the part's own shows.

const { plain, settle, settleNow } = require('./writer-leaves-vectors.js');

const APP = 'contoso_desk';
const PAGE = '11111111-1111-4111-8111-111111111111';
const SITEMAP = '5111e0f2-0000-4000-8000-000000000001';
const layer = (i) => `c0ffee00-0000-4000-8000-${String(i).padStart(12, '0')}`;

// Enough turns of the job queue for a chain of awaits to settle; the realm has no host timer to wait a turn with.
async function flush(turns = 64) {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

// A clock port that only moves when it is told to: `sleep(ms, { cancel })` as the writer ports' clock answers it, logged with the
// time it was asked at. `advance(ms)` fires every wait due by then, earliest first, flushing the job queue after each.
function handClock(log) {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  const port = {
    now: () => now,
    sleep(ms, { cancel } = {}) {
      log.push(['sleep', ms, now, Boolean(cancel && typeof cancel.isCancelled === 'function' && !cancel.isCancelled())]);
      return new Promise((resolve) => {
        const id = nextId;
        nextId += 1;
        timers.set(id, { at: now + ms, id, fire: () => resolve({ kind: 'elapsed' }) });
      });
    },
  };
  async function advance(ms) {
    const target = now + ms;
    await flush();
    for (;;) {
      let due = null;
      for (const t of timers.values()) if (t.at <= target && (due === null || t.at < due.at)) due = t;
      if (due === null) break;
      timers.delete(due.id);
      now = due.at;
      due.fire();
      await flush();
    }
    now = target;
    await flush();
  }
  return { port, advance, pending: () => timers.size };
}

// Drive `start()` through `waits` on the clock: at each instant the trail gets [time, requests sent so far, waits pending].
async function driveWaits(clock, sent, waits, start) {
  const trail = [];
  const at = (label) => trail.push([label, sent.length, clock.pending()]);
  let outcome;
  const running = settle(start).then((r) => { outcome = r; });
  await clock.advance(0);
  at('start');
  for (const ms of waits) {
    await clock.advance(ms - 1);
    at(`${ms} - 1`);
    await clock.advance(1);
    at(`${ms}`);
  }
  await running;
  at('end');
  return { trail, outcome };
}

// ---- pages-shared-scan ---------------------------------------------------------------------------------------------------

// An environment of this app and one other. `otherXml` is the other app's stored sitemap; `published` its published one ('' = no
// XML yet, so the app reads as unreadable). `fails` makes the app list read fail.
function sharedEnv(log, { otherXml = '', fails = false } = {}) {
  const sent = [];
  const provision = {
    queryRecords: async (entity, query) => {
      sent.push(entity);
      log.push(['queryRecords', entity, plain(query)]);
      if (fails && entity === 'appmodule') throw Object.assign(new Error('Service Unavailable'), { code: 'CONNECTION_ERROR', statusCode: 503 });
      if (entity === 'appmodule') return [{ appmoduleid: 'a0', uniquename: APP, appmoduleidunique: layer(0) }, { appmoduleid: 'a1', uniquename: 'contoso_other', appmoduleidunique: layer(1) }];
      if (entity === 'appmodulecomponent') return [{ objectid: SITEMAP, componenttype: 62 }];
      if (entity === 'sitemap') return [{ sitemapxml: otherXml }];
      return [];
    },
    dataverse: {
      get: async (url) => {
        sent.push(url);
        log.push(['dataverse.get', url]);
        const value = url.startsWith('/appmodules/') ? [{ appmoduleid: 'a1', appmoduleidunique: layer(1), uniquename: 'contoso_other', componentstate: 0 }]
          : otherXml ? [{ sitemapid: SITEMAP, sitemapxml: otherXml }] : [];
        return { status: 200, body: { value } };
      },
    },
  };
  return { provision, sent };
}

function pagesRunOf(setupSharedPageScan, log, clock, envOpts, { opts = {}, keyToId = new Map(), sitemapIds = [], enumIds = [] } = {}) {
  const { provision, sent } = sharedEnv(log, envOpts);
  const pagesRun = { opts: { env: 'https://contoso.crm.dynamics.com', ...opts }, provision, appUnique: APP, enumd: { ids: enumIds }, sitemapIds, keyToId, callInputs: { ports: { clock: clock.port } } };
  setupSharedPageScan(pagesRun);
  return { pagesRun, sent };
}

const SHARED_XML = `<SiteMap><Area Id="a"><Group Id="g"><SubArea Id="s" Title="Orders" GenPageId="${PAGE}" /></Group></Area></SiteMap>`;
const scanOf = ({ scan, entries }) => ({ ok: scan.ok, unreadable: scan.unreadable, byId: plain(scan.byId), error: scan.error === undefined ? null : String(scan.error), entries: plain(entries) });

async function sharedScanAnswers(setupSharedPageScan) {
  const out = {};
  {
    // Every scan finds the other app unreadable: the whole scan is taken again after 5 s, 10 s and 20 s on the run's clock.
    const log = [];
    const clock = handClock(log);
    const { pagesRun, sent } = pagesRunOf(setupSharedPageScan, log, clock, {});
    const { trail, outcome } = await driveWaits(clock, sent, [5000, 10000, 20000], async () => scanOf(await pagesRun.scanShared([PAGE], { rescan: true })));
    out.rescanOnClock = { trail, outcome, log, pending: clock.pending() };
  }
  {
    // opts.sleep still wins: the same waits go to it, and none to the clock.
    const log = [];
    const clock = handClock(log);
    const { pagesRun } = pagesRunOf(setupSharedPageScan, log, clock, {}, { opts: { sleep: async (ms) => { log.push(['opts.sleep', ms]); } } });
    out.rescanOnOptsSleep = { outcome: await settle(async () => scanOf(await pagesRun.scanShared([PAGE], { rescan: true }))), log, pending: clock.pending() };
  }
  {
    // A scan without `rescan` never waits; the other app holds the page, so it is named with the command that detaches it.
    const log = [];
    const clock = handClock(log);
    const { pagesRun } = pagesRunOf(setupSharedPageScan, log, clock, { otherXml: SHARED_XML });
    out.sharedOnce = { outcome: await settle(async () => scanOf(await pagesRun.scanShared([PAGE]))), log, pending: clock.pending() };
  }
  {
    // sharedPagesNow over an app still unreadable after every wait halts; over a failed app list it halts at once, with no wait.
    const log = [];
    const clock = handClock(log);
    const { pagesRun, sent } = pagesRunOf(setupSharedPageScan, log, clock, {});
    out.nowUnreadable = await driveWaits(clock, sent, [5000, 10000, 20000], () => pagesRun.sharedPagesNow([PAGE]));
    out.nowUnreadable.log = log;
    const failLog = [];
    const failClock = handClock(failLog);
    const failed = pagesRunOf(setupSharedPageScan, failLog, failClock, { fails: true });
    out.nowFailed = { outcome: await settle(() => failed.pagesRun.sharedPagesNow([PAGE])), log: failLog, pending: failClock.pending() };
  }
  {
    // The removal gate: a live page the spec no longer keeps halts before any request, unless --allow-destructive.
    const gate = (opts) => {
      const log = [];
      const clock = handClock(log);
      const answer = settleNow(() => {
        const { pagesRun } = pagesRunOf(setupSharedPageScan, log, clock, {}, { opts, keyToId: new Map([['home', PAGE]]), sitemapIds: [PAGE, layer(9)], enumIds: [PAGE.toUpperCase(), layer(9)] });
        return { updateIds: pagesRun.updateIds };
      });
      return { answer, log };
    };
    out.removalGate = { halts: gate({}), allowed: gate({ allowDestructive: true }) };
  }
  return out;
}

// ---- run-form-grids ------------------------------------------------------------------------------------------------------

// A JSON pointer's tokens, and the array or object it names inside `root`.
const tokensOf = (pointer) => String(pointer).split('/').filter(Boolean);
const at = (root, tokens) => tokens.reduce((node, t) => node[Array.isArray(node) ? Number(t) : t], root);
const copy = (value) => JSON.parse(JSON.stringify(value));

// A scripted SDK holding forms in memory: the generic surface edits the stored tree as the SDK's adapter would (append, insert at
// an index, remove, move), every call logged. `reads` answers fetchArtifact in turn: an Error is thrown, anything else returned.
function formSdk(log, forms, { reads = [] } = {}) {
  let created = 0;
  const fetched = [];
  return {
    fetched,
    provision: {
      createArtifact: async (kind, init) => {
        created += 1;
        const id = `form-${created}`;
        log.push(['createArtifact', kind, plain(init), id]);
        forms.set(id, { id, name: init.name, tabs: [{ name: 'seed', columns: [{ sections: [] }] }] });
        return { id };
      },
      getArtifact: async (kind, id) => {
        log.push(['getArtifact', kind, id]);
        return forms.has(id) ? copy(forms.get(id)) : null;
      },
      addElement: async (kind, id, pointer, value, options) => {
        log.push(['addElement', kind, id, pointer, plain(value), plain(options)]);
        const list = at(forms.get(id), tokensOf(pointer));
        const index = options && options.position && Number.isInteger(options.position.index) ? options.position.index : list.length;
        list.splice(index, 0, copy(value));
      },
      removeElement: async (kind, id, pointer) => {
        log.push(['removeElement', kind, id, pointer]);
        const t = tokensOf(pointer);
        at(forms.get(id), t.slice(0, -1)).splice(Number(t[t.length - 1]), 1);
      },
      moveElement: async (kind, id, from, toList, options) => {
        log.push(['moveElement', kind, id, from, toList, plain(options)]);
        const t = tokensOf(from);
        const [moved] = at(forms.get(id), t.slice(0, -1)).splice(Number(t[t.length - 1]), 1);
        at(forms.get(id), tokensOf(toList)).splice(options.index, 0, moved);
      },
      fetchArtifact: async (kind, id) => {
        log.push(['fetchArtifact', kind, id]);
        const next = reads[fetched.length];
        fetched.push(id);
        if (next instanceof Error) throw next;
        return next === undefined ? { id, kind } : next;
      },
    },
  };
}

const SUBGRID = '{E7A81278-8635-4D9E-8D4D-59480B391C5B}';
const QUICK_VIEW = '{5C5600E0-1D6E-4205-A272-BE80DA87FD42}';
const grid = (rel) => ({ rows: [{ cells: [{ control: { classId: SUBGRID, parameters: { RelationshipName: rel } } }] }] });
const formWith = (id, sections, side = [{ name: 'side' }]) => ({ id, name: 'Main', tabs: [{ name: 'tab_general', columns: [{ sections }, { sections: side }] }] });
const race = (id) => new Error(`UNKNOWN: unknown error, open '/work/.maker-workspace/.metadata/forms/${id}.meta.json'`);

function formRun(setupFormGrids, log, clock, forms, sdkOpts) {
  const sdk = formSdk(log, forms, sdkOpts);
  const run = {
    opts: { warn: (line) => log.push(['warn', line]) },
    provision: sdk.provision,
    ports: { clock: clock.port },
    reportLayoutSkip: (line) => log.push(['reportLayoutSkip', line]),
  };
  setupFormGrids(run);
  return { run, sdk };
}

async function formGridAnswers(setupFormGrids) {
  const out = {};
  {
    // A new form: the shell is created, each tab appended, the seed tab dropped; with no tabs the seed is kept.
    const log = [];
    const forms = new Map();
    const { run } = formRun(setupFormGrids, log, handClock(log), forms);
    out.shells = {
      tabs: await settle(() => run.createFormShell({ name: 'Main', entityLogicalName: 'contoso_ticket', formType: 'main', status: 'active', description: 'The main form', tabs: [{ name: 'tab_general', columns: [{ sections: [{ name: 'general' }] }] }, { name: 'tab_more', columns: [] }] })),
      none: await settle(() => run.createFormShell({ name: 'Bare', entityLogicalName: 'contoso_ticket', formType: 'main', status: 'active', tabs: [] })),
      forms: plain(forms),
      log,
    };
  }
  {
    // Sub-grids: one already on the form is skipped, an unplaced one goes to the end of the first column, a tab-placed one to the end of
    // the column it names, an anchored one directly after its anchor; an engine grid placed elsewhere is moved; one whose anchor is not
    // on the form is reported and still added.
    const log = [];
    const forms = new Map([['f-1', formWith('f-1', [{ name: 'general' }, { name: 'section_grid_contoso_old', ...grid('contoso_old') }, { name: 'notes' }])]]);
    const { run } = formRun(setupFormGrids, log, handClock(log), forms);
    const layout = [{ name: 'tab_general', columns: [{ sections: ['general', 'notes'] }, { sections: ['side'] }] }];
    const def = {
      name: 'Main',
      __subgridLayout: layout,
      __subgrids: [
        { targetEntity: 'contoso_kept', relationshipName: 'contoso_old', label: 'Old', viewId: 'v0', placement: { resolved: { tabIndex: 0, columnIndex: 0, anchor: { side: 'after', name: 'notes' } } } },
        { targetEntity: 'contoso_line', relationshipName: 'contoso_lines', label: 'Lines', viewId: 'v1' },
        { targetEntity: 'contoso_side', relationshipName: 'contoso_sides', label: 'Sides', viewId: 'v2', placement: { resolved: { tabIndex: 0, columnIndex: 1, createColumn: 1 } } },
        { targetEntity: 'contoso_note', relationshipName: 'contoso_notes', label: 'Notes', viewId: 'v3', placement: { resolved: { tabIndex: 0, columnIndex: 0, anchor: { side: 'before', name: 'general' } } } },
        { targetEntity: 'contoso_lost', relationshipName: 'contoso_lost', label: 'Lost', viewId: 'v4', placement: { resolved: { tabIndex: 0, columnIndex: 0, anchor: { side: 'after', name: 'missing' } } } },
      ],
    };
    const first = await settle(() => run.addSubgrids('f-1', def));
    const again = await settle(() => run.addSubgrids('f-1', def));
    out.subgrids = { first, again, form: plain(forms.get('f-1')), log };
    out.quickView = [
      run.hasQuickView({ tabs: [{ columns: [{ sections: [{ rows: [{ cells: [{ control: { classId: QUICK_VIEW.toLowerCase(), fieldName: 'ParentAccountId' } }] }] }] }] }] }, 'parentaccountid'),
      run.hasQuickView({ tabs: [] }, 'parentaccountid'),
    ];
  }
  {
    // Form events: no region yet → the region is added whole; a region holding one handler → only the missing one is appended;
    // nothing wired → no request.
    const log = [];
    const forms = new Map([['f-2', { id: 'f-2', tabs: [], bag: { c: [{ i: 0, node: { n: 'tabs' } }] } }]]);
    const { run } = formRun(setupFormGrids, log, handClock(log), forms);
    const events = [{ event: 'onload', library: 'contoso_/main.js', function: 'Contoso.onLoad' }, { event: 'onsave', library: 'contoso_/main.js', function: 'Contoso.onSave' }];
    out.events = {
      added: await settle(() => run.wireFormEvents('f-2', [events[0]])),
      merged: await settle(() => run.wireFormEvents('f-2', events)),
      unchanged: await settle(() => run.wireFormEvents('f-2', events)),
      nothing: await settle(() => run.wireFormEvents('f-2', [{ event: 'onbogus', library: 'x', function: 'y' }])),
      form: plain(forms.get('f-2')),
      log,
    };
  }
  {
    // The form read after a metadata race: read again after 150, 300 and 450 ms on the run's clock; a fourth race refuses, naming it;
    // any other failure is rethrown at once, with no wait.
    const settled = async (reads, waits) => {
      const log = [];
      const clock = handClock(log);
      const { run, sdk } = formRun(setupFormGrids, log, clock, new Map(), { reads });
      const driven = await driveWaits(clock, sdk.fetched, waits, () => run.fetchFormForWiring('f-3', { name: 'Main' }));
      return { ...driven, log };
    };
    out.raceRecovers = await settled([race('f-3'), race('f-3'), race('f-3'), { id: 'f-3', kind: 'form', name: 'Main' }], [150, 300, 450]);
    out.raceRefuses = await settled([race('f-3'), race('f-3'), race('f-3'), race('f-3')], [150, 300, 450]);
    out.otherFailure = await settled([Object.assign(new Error('Forbidden'), { code: 'CONNECTION_ERROR', statusCode: 403 })], []);
  }
  return out;
}

// ---- sitemap-fence -------------------------------------------------------------------------------------------------------

const area = (subAreas, title = 'Work') => ({ id: 'area_work', title, groups: [{ id: 'group_main', title: 'Main', subAreas }] });
const LIVE_SITEMAP = { areas: [area([
  { id: 'sub_ticket', entity: 'contoso_ticket', title: 'Tickets (renamed in the designer)' },
  { id: 'sub_help', url: 'https://contoso.example/help', title: 'Help' },
  { id: 'sub_late', entity: 'contoso_late', title: 'Late' },
])] };

function fenceSdk(log, live) {
  return {
    fetchArtifact: async (kind, id, options) => { log.push(['fetchArtifact', kind, id, plain(options)]); },
    getArtifact: async (kind, id) => {
      log.push(['getArtifact', kind, id]);
      return live === undefined ? null : copy(live);
    },
  };
}

async function sitemapFenceAnswers({ assertAuthorizedSitemapRewrite, authorizedFormRemovalEntry, siteMapOverLive }) {
  const out = {};
  const approved = new Map([['{AAAAAAAA-0000-4000-8000-000000000001}', new Set(['entity:contoso_ticket'])], ['bbbbbbbb-0000-4000-8000-000000000002', new Set()]]);
  out.removalEntries = [
    settleNow(() => authorizedFormRemovalEntry(undefined, '{CCCCCCCC-0000-4000-8000-000000000003}')),
    settleNow(() => authorizedFormRemovalEntry(approved, 'aaaaaaaa-0000-4000-8000-000000000001')),
    settleNow(() => authorizedFormRemovalEntry(approved, '{BBBBBBBB-0000-4000-8000-000000000002}')),
    settleNow(() => authorizedFormRemovalEntry(approved, 'dddddddd-0000-4000-8000-000000000004', new Set(['dddddddd-0000-4000-8000-000000000004']))),
    settleNow(() => authorizedFormRemovalEntry(approved, 'eeeeeeee-0000-4000-8000-000000000005', new Set())),
  ];
  const next = { areas: [area([{ id: 'sub_ticket', entity: 'contoso_ticket', title: 'Tickets' }])] };
  const rewrite = async (authorized, live = LIVE_SITEMAP) => {
    const log = [];
    const answer = await settle(() => assertAuthorizedSitemapRewrite(fenceSdk(log, live === null ? undefined : { siteMap: live }), 'app-1', next, authorized, 'app'));
    return { answer, log };
  };
  out.rewrite = {
    unfenced: await rewrite(undefined),
    approved: await rewrite(new Set(['url:https://contoso.example/help', 'entity:contoso_late'])),
    appearedLater: await rewrite(new Set(['url:https://contoso.example/help'])),
    noLiveApp: await rewrite(new Set(), null),
  };
  const desired = { areas: [area([{ entity: 'contoso_ticket', title: 'Tickets' }, { entity: 'contoso_new', title: 'New' }], 'Work (spec)')] };
  const overLive = async (opts, live = LIVE_SITEMAP) => {
    const log = [];
    const answer = await settle(() => siteMapOverLive(fenceSdk(log, live === null ? undefined : { siteMap: live }), 'app-1', desired, { ...opts, warn: (line) => log.push(['warn', line]) }, new Map()));
    return { answer, log };
  };
  out.overLive = {
    plain: await overLive({}),
    lcid: await overLive({ preResolvedLanguageCode: 1031, languageCode: 1033 }),
    noLiveApp: await overLive({}, null),
  };
  return out;
}

async function waitAnswers({ sharedScan, formGrids, fence }) {
  return {
    sharedScan: await sharedScanAnswers(sharedScan.setupSharedPageScan),
    formGrids: await formGridAnswers(formGrids.setupFormGrids),
    fence: await sitemapFenceAnswers(fence),
  };
}

module.exports = { waitAnswers };
