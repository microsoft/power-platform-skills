'use strict';
// Scenarios for four leaves of the build writer — the app's own artifacts (app-artifacts.js) and the pages phase's identity reads,
// deployment receipts and writes in place (pages-identity.js, pages-deployment.js, pages-write-in-place.js). Each scenario hands a
// part a scripted SDK, page backend and in-memory record stores that log every request and every store effect in order, so a golden
// pins what the part answers, sends and records. Plain JavaScript that requires nothing: the parts are handed in, so the same
// scenarios run on Node and inside the bare-V8 realm (helpers/hosted-realm.js), where the stores are built in the realm too.
//
// readPageManifest decodes the stored manifest (base64 of UTF-8) the way Buffer.from(b64, 'base64').toString('utf8') did, quirks
// included, so its CONTENT vectors are the base64 / UTF-8 goldens of that call site: malformed base64 (characters outside the
// alphabet, '=' mid-text, a lone trailing character, code units above 0xFF) and ill-formed UTF-8 (lone continuation bytes,
// overlong forms, surrogates, sequences cut short, code points past U+10FFFF, a leading byte-order mark).

const ENV = 'https://contoso.crm.dynamics.com';
const WORKSPACE = '<workspace>';
const APP = 'contoso_desk';
const PAGE_A = '11111111-1111-4111-8111-111111111111';
const PAGE_B = '22222222-2222-4222-8222-222222222222';
const PAGE_C = '33333333-3333-4333-8333-333333333333';
const OTHER_APP = '44444444-4444-4444-8444-444444444444';

// A valid serialized manifest (schemaVersion 1, one page whose name holds non-ASCII letters), as base64 of its UTF-8 bytes.
const MANIFEST_B64 = 'ewogICJzY2hlbWFWZXJzaW9uIjogMSwKICAicGFnZXMiOiBbCiAgICB7CiAgICAgICJrZXkiOiAiaG9tZSIsCiAgICAgICJuYW1lIjogIkhvbWUgw5xuw68iLAogICAgICAicGFnZUlkIjogIjExMTExMTExLTExMTEtNDExMS04MTExLTExMTExMTExMTExMSIKICAgIH0KICBdCn0=';
// The same kind of manifest whose page name is the single byte 0xFF: not UTF-8, so it decodes to U+FFFD and still parses.
const MANIFEST_FF_B64 = 'eyJzY2hlbWFWZXJzaW9uIjoxLCJwYWdlcyI6W3sia2V5IjoiayIsIm5hbWUiOiL/In1dfQ==';

// [name, the row's `content`]; `undefined` rows mean "no row".
const MANIFEST_CONTENTS = [
  ['a valid manifest', MANIFEST_B64],
  ['a valid manifest split by line breaks and spaces', `${MANIFEST_B64.slice(0, 40)}\r\n${MANIFEST_B64.slice(40, 90)} \t${MANIFEST_B64.slice(90)}`],
  ['a valid manifest whose page name is not UTF-8', MANIFEST_FF_B64],
  ['the URL-safe alphabet', '8J-YgA'],
  ['both alphabets mixed', '+-/_'],
  ['an equals sign in the middle ends the text', 'QU=JD'],
  ['a lone trailing character gives no byte', 'QUJDR'],
  ['two trailing characters give one byte', 'QUJDRQ'],
  ['spare bits that are not zero', 'QR=='],
  ['characters outside the alphabet are skipped', 'Q U\nJ*D!'],
  ['nothing but characters outside the alphabet', '@@@!!!'],
  ['only padding', '===='],
  ['code units above 0xFF read by their low byte', 'Q\u0155JD\u013d\u0141'],
  ['an astral character', '\u{1F600}QUJD'],
  ['a lone surrogate code unit', 'QU\ud800JD'],
  ['a NUL code unit', 'QU\u0000JD'],
  ['bytes 0xFF 0xFE then A', '//5B'],
  ['an overlong NUL then A', 'wIBB'],
  ['an encoded surrogate', '7aCA'],
  ['a sequence cut short at the end', '4oI='],
  ['a sequence cut short before A', '4oJB'],
  ['a code point past U+10FFFF', '9JCAgA=='],
  ['a leading byte-order mark', '77u/e30='],
  ['a four-byte character', '8J+YgA=='],
  ['a five-byte form', '+IiAgIA='],
  ['lone continuation bytes', 'gIA='],
  ['a four-byte character cut short', '8J+Y'],
  ['a single space', ' '],
  ['an empty text', ''],
  ['no content', null],
  ['a number', 42],
];

// One error as JSON: the fields a caller of these parts reads. Errors made in the realm carry the realm's prototypes, so only
// own data is read.
function errorOf(e) {
  if (!e || typeof e !== 'object') return { thrown: String(e) };
  const out = { name: e.name, message: e.message };
  for (const key of ['code', 'id', 'phase', 'recoverable', 'retry', 'retryText', 'transient', 'statusCode']) {
    if (e[key] !== undefined) out[key] = e[key];
  }
  if (e.cause && typeof e.cause === 'object') out.cause = { message: e.cause.message, code: e.cause.code === undefined ? null : e.cause.code };
  return out;
}

// A value as JSON: Maps and Sets as their entries, in insertion order, errors by errorOf, functions by name.
function plain(value) {
  if (value instanceof Map) return { map: Array.from(value, ([k, v]) => [plain(k), plain(v)]) };
  if (value instanceof Set) return { set: Array.from(value, plain) };
  if (value instanceof Error) return { error: errorOf(value) };
  if (typeof value === 'function') return '[function]';
  if (value === undefined) return { undefined: true };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, plain(value[k])]));
  return value;
}

async function settle(fn) {
  try {
    return { value: plain(await fn()) };
  } catch (e) {
    return { error: errorOf(e) };
  }
}

function settleNow(fn) {
  try {
    return { value: plain(fn()) };
  } catch (e) {
    return { error: errorOf(e) };
  }
}

const unverified = (id, extra) => Object.assign(new Error(`Web resource was written, but publishing it failed (${id})`), { code: 'WEB_RESOURCE_UNVERIFIED', id }, extra);
const gone = () => Object.assign(new Error('Not Found'), { code: 'CONNECTION_ERROR', statusCode: 404 });

// A scripted SDK. `answers` by method: a value, an Error (rejected), or a function of the call's arguments. Every call is logged.
function sdkOf(log, answers) {
  const call = (method) => (...args) => {
    log.push([method, ...args.map((a) => JSON.stringify(plain(a)))]);
    const a = answers[method];
    const out = typeof a === 'function' ? a(...args) : a;
    if (out instanceof Error) return Promise.reject(out);
    return Promise.resolve(out);
  };
  return {
    queryRecords: call('queryRecords'),
    createWebResource: call('createWebResource'),
    updateWebResource: call('updateWebResource'),
    getWebResource: call('getWebResource'),
    addSolutionComponent: call('addSolutionComponent'),
  };
}

// The run's record of unconfirmed web resources (host/web-resource-records.js): idOf / note / clear, in memory.
function unconfirmedOf(log, held = {}, { noteFails = false } = {}) {
  const ids = new Map(Object.entries(held));
  return {
    idOf: (name) => ids.get(name),
    note: (name, id) => { log.push(['unconfirmed.note', name, id]); if (noteFails) return false; ids.set(name, id); return true; },
    clear: (name) => { log.push(['unconfirmed.clear', name]); ids.delete(name); },
  };
}

// The solution's membership (engine/managed/membership.js shape): has / note, in memory.
function membersOf(log, held = []) {
  const ids = new Set(held);
  return {
    has: (id, type) => { log.push(['members.has', id, type]); return Promise.resolve(ids.has(`${type}:${String(id).toLowerCase()}`)); },
    note: (id, type) => { log.push(['members.note', id, type]); ids.add(`${type}:${String(id).toLowerCase()}`); },
  };
}

async function readManifestAnswers(readPageManifest) {
  const out = [];
  for (const [name, content] of MANIFEST_CONTENTS) {
    const log = [];
    const sdk = sdkOf(log, { queryRecords: [{ webresourceid: 'm-1', content }] });
    out.push({ name, answer: await settle(() => readPageManifest(sdk, APP)), log });
  }
  for (const [name, rows] of [['no row', []], ['no rows at all', null], ['the read fails', new Error('read failed')]]) {
    const log = [];
    out.push({ name, answer: await settle(() => readPageManifest(sdkOf(log, { queryRecords: rows }), APP)), log });
  }
  return out;
}

const MANIFEST_SPEC = { app: { name: 'Contoso Desk' }, pages: [{ key: 'home', name: 'Home' }, { key: 'list', name: 'List', purpose: 'the list' }] };
const KEYS = () => new Map([['home', PAGE_A], ['list', PAGE_B]]);
const SOL = { uniqueName: 'contoso_solution' };

async function persistManifestAnswers(persistPageManifest) {
  const scenarios = [
    { name: 'a first build creates the manifest', answers: { createWebResource: { id: 'm-new' } } },
    { name: 'an unchanged manifest is not written, its membership already held', existingId: 'm-1', same: true, members: ['61:m-1'] },
    { name: 'an unchanged manifest is not written, and added to the solution', existingId: 'm-1', same: true },
    { name: 'a changed manifest is updated', existingId: 'm-1', lastContent: 'older', answers: { updateWebResource: {} } },
    { name: 'a create whose publication is unconfirmed', answers: { createWebResource: unverified('m-9') } },
    { name: 'an unconfirmed create whose record cannot be saved', noteFails: true, answers: { createWebResource: unverified('m-9', { webResourceName: `${APP}_pagemanifest` }) } },
    { name: 'an unconfirmed create whose solution add fails', answers: { createWebResource: unverified('m-9'), addSolutionComponent: Object.assign(new Error('forbidden'), { statusCode: 403 }) } },
    { name: 'the recorded row is written again by id', held: { [`${APP}_pagemanifest`]: 'm-rec' }, answers: { updateWebResource: {} } },
    { name: 'the recorded row is gone, so it is created again', held: { [`${APP}_pagemanifest`]: 'm-rec' }, answers: { updateWebResource: gone(), createWebResource: { id: 'm-new' } } },
    { name: 'the recorded row and the row found by name differ', held: { [`${APP}_pagemanifest`]: 'm-rec' }, existingId: 'm-other' },
    { name: 'the recorded and found ids differ only in case', held: { [`${APP}_pagemanifest`]: 'M-REC' }, existingId: 'm-rec', answers: { updateWebResource: {} } },
    { name: 'an update that fails otherwise', existingId: 'm-1', lastContent: 'older', answers: { updateWebResource: new Error('service unavailable') } },
    { name: 'a gone row with no record is not created again', existingId: 'm-1', lastContent: 'older', answers: { updateWebResource: gone() } },
  ];
  const out = [];
  for (const s of scenarios) {
    const log = [];
    const sdk = sdkOf(log, s.answers || {});
    const unconfirmed = unconfirmedOf(log, s.held, { noteFails: s.noteFails });
    const members = s.members ? membersOf(log, s.members) : undefined;
    // `same`: the last content is what this run writes, read from a first run of the same input.
    let lastContent = s.lastContent;
    if (s.same) {
      const probe = await persistPageManifest(sdkOf([], { createWebResource: { id: 'probe' } }), MANIFEST_SPEC, KEYS(), SOL, APP, undefined, undefined, undefined, unconfirmedOf([]));
      lastContent = probe.content;
    }
    const answer = await settle(() => persistPageManifest(sdk, MANIFEST_SPEC, KEYS(), SOL, APP, s.existingId, lastContent, members, unconfirmed));
    out.push({ name: s.name, answer, log });
  }
  return out;
}

async function appIconAnswers(ensureAppIcon) {
  const runnerOf = (log) => ({
    skip: (phase, label) => { log.push(['runner.skip', phase, label]); },
    run: async (phase, label, fn) => {
      log.push(['runner.run', phase, label]);
      try {
        const result = await fn();
        log.push(['runner.done', JSON.stringify(plain(result))]);
        return result;
      } catch (e) {
        log.push(['runner.failed', JSON.stringify(errorOf(e))]);
        throw e;
      }
    },
  });
  const spec = (icon) => ({ solution: { uniqueName: 'contoso_solution', publisherPrefix: 'contoso' }, app: icon ? { name: 'Contoso Desk', icon } : { name: 'contoso desk' } });
  const scenarios = [
    { name: 'a declared icon this run created', spec: spec('contoso_icon.svg'), created: { webResources: { 'contoso_icon.svg': 'w-1' } } },
    { name: 'a declared icon found by name', spec: spec('contoso_icon.svg'), answers: { queryRecords: [{ webresourceid: 'w-2' }] } },
    { name: 'a declared icon not found', spec: spec('contoso_icon.svg'), answers: { queryRecords: [] } },
    { name: 'a generated icon that exists', spec: spec(), answers: { queryRecords: [{ webresourceid: 'w-3' }] } },
    { name: 'a generated icon created', spec: spec(), answers: { queryRecords: [], createWebResource: { id: 'w-4' } } },
    { name: 'a generated icon whose create is unconfirmed', spec: spec(), answers: { queryRecords: [], createWebResource: unverified('w-5') } },
    { name: 'a generated icon recorded unconfirmed, written again', spec: spec(), held: 'w-6', answers: { getWebResource: (id) => ({ name: `${'contoso_contosodesk'}_icon`, id }), updateWebResource: {} } },
    { name: 'a recorded icon whose name now reads otherwise', spec: spec(), held: 'w-6', answers: { getWebResource: { name: 'contoso_other' } } },
  ];
  const out = [];
  for (const s of scenarios) {
    const log = [];
    const sdk = sdkOf(log, s.answers || {});
    const created = s.created || { webResources: {} };
    // The generated icon's name is the app's unique name and `_icon`; the held record is keyed by it, learned from the first query.
    const held = {};
    const unconfirmed = unconfirmedOf(log, held);
    if (s.held) {
      const probeLog = [];
      await ensureAppIcon(s.spec, { webResources: {} }, { provision: sdkOf(probeLog, { queryRecords: [{ webresourceid: 'x' }] }), sol: SOL, runner: runnerOf([]), unconfirmed: unconfirmedOf([]) });
      const name = /name eq '([^']*)'/.exec(probeLog[0][2])[1];
      unconfirmed.note(name, s.held);
      log.length = 0;
    }
    const answer = await settle(() => ensureAppIcon(s.spec, created, { provision: sdk, sol: SOL, runner: runnerOf(log), unconfirmed }));
    out.push({ name: s.name, answer, created: plain(created), log });
  }
  return out;
}

async function sitemapAnswers(ensureSitemapInSolution) {
  const scenarios = [
    { name: 'the sitemap is added', answers: { queryRecords: [{ sitemapid: 's-1' }] } },
    { name: 'the sitemap is already held', answers: { queryRecords: [{ sitemapid: 's-1' }] }, members: ['62:s-1'] },
    { name: 'no sitemap of that name', answers: { queryRecords: [] } },
    { name: 'the read fails, and nothing is said', answers: { queryRecords: new Error('read failed') } },
    { name: 'the add fails, and nothing is said', answers: { queryRecords: [{ sitemapid: 's-1' }], addSolutionComponent: new Error('add failed') } },
  ];
  const out = [];
  for (const s of scenarios) {
    const log = [];
    const answer = await settle(() => ensureSitemapInSolution(sdkOf(log, s.answers), SOL, APP, s.members ? membersOf(log, s.members) : undefined));
    out.push({ name: s.name, answer, log });
  }
  return out;
}

// The page creation records (host/page-ownership-records.js) the identity reads take, in memory: each read logged with its
// arguments, answering the scenario's value or throwing its error.
function pageOwnershipOf(log, { ownership, pending }) {
  const answer = (v) => { if (v instanceof Error) throw v; return v; };
  return {
    readPageOwnership: (ws, app, env) => { log.push(['pageOwnership.readPageOwnership', ws, app, env]); return answer(ownership); },
    readPendingCreations: (ws, app, env) => { log.push(['pageOwnership.readPendingCreations', ws, app, env]); return answer(pending); },
  };
}

function pageIdentityAnswers(setupPageIdentity) {
  const ownership = new Map([['home', PAGE_A]]);
  const pending = new Map([['list', { pageId: PAGE_C, name: 'List' }]]);
  const scenarios = [
    { name: 'the records are read', ownership, pending },
    { name: 'no records', ownership: new Map(), pending: new Map() },
    { name: 'the creation receipts cannot be read', ownership: new Error('EACCES: <workspace>/pages.json'), pending },
    { name: 'the pending creations cannot be read', ownership, pending: new Error('unexpected end of JSON input') },
  ];
  const out = [];
  for (const s of scenarios) {
    const log = [];
    const pagesRun = {
      spec: { pages: [{ key: 'home', name: 'Home' }, { name: 'List' }] },
      opts: { workspaceDir: WORKSPACE, env: ENV },
      appUnique: APP,
      enumd: { ids: [PAGE_A, PAGE_B.toUpperCase()], pages: [{ pageId: PAGE_A.toUpperCase(), name: 'Home' }, { pageId: PAGE_B, name: 'List' }] },
      sitemapIds: [PAGE_A.toUpperCase()],
      readId: 'm-1',
      text: '{"schemaVersion":1}',
      callInputs: { ports: { stores: { pageOwnership: pageOwnershipOf(log, s) } } },
    };
    const answer = settleNow(() => setupPageIdentity(pagesRun));
    const { callInputs, spec, opts, enumd, sitemapIds, ...state } = pagesRun;
    out.push({ name: s.name, answer, state: plain(state), log });
  }
  return out;
}

// The page publish receipts (host/page-publish-records.js), in memory: the recorded map, its writes logged; sameFileVersions compares
// two Map<row id, version> as equal sets.
function pagePublishOf(log, { published = new Map(), writeFails = false }) {
  return {
    readPublishedPages: (ws, app, env) => { log.push(['pagePublish.readPublishedPages', ws, app, env]); return new Map(published); },
    writePublishedPages: (ws, app, env, map) => {
      log.push(['pagePublish.writePublishedPages', ws, app, env, JSON.stringify(plain(map))]);
      if (writeFails) throw new Error('EPERM: the record is read-only');
    },
    sameFileVersions: (a, b) => a instanceof Map && b instanceof Map && a.size === b.size && Array.from(a).every(([k, v]) => b.get(k) === v),
  };
}

// The page backend's version and read-back calls, scripted: `files` / `rows` answer per call in order (the last repeats).
function genpageOf(log, { files, rows, differs, noVersions = false, noDiffers = false }) {
  const next = (list) => { const v = list.length > 1 ? list.shift() : list[0]; if (v instanceof Error) throw v; return v; };
  const g = {};
  if (!noVersions) {
    g.fileVersions = async (ids) => { log.push(['genpage.fileVersions', JSON.stringify(ids)]); const v = next(files); return typeof v === 'function' ? v(ids) : v; };
    g.projectVersions = async (ids) => { log.push(['genpage.projectVersions', JSON.stringify(ids)]); const v = next(rows); return typeof v === 'function' ? v(ids) : v; };
  }
  if (!noDiffers) {
    g.publishedDiffers = async (id, fields, extra) => { log.push(['genpage.publishedDiffers', id, JSON.stringify(plain(fields)), JSON.stringify(plain(extra))]); return differs(id, fields, extra); };
  }
  return g;
}

async function pageDeploymentAnswers(setupPageDeployment) {
  const fileMap = (ids, version = 'f1') => ({ ok: true, versions: new Map(ids.map((id) => [id, new Map([[`${id}-file`, version]])])) });
  const rowMap = (ids, version = 'r1') => ({ ok: true, versions: new Map(ids.map((id) => [id, version])) });
  const same = (fingerprint) => (id, fields, extra) => ({ ok: true, fingerprint, differing: [], runtimeSha256: extra.runtimeSha256 });
  const verified = (pageId, extra) => ({ pageId, fingerprint: 'fp-1', runtimeSha256: 'rt-1', publish: { kind: 'verified' }, warnings: [], ...extra });
  const page = { name: 'Home', key: 'home' };
  const fields = { name: 'Home', code: 'export default 1' };
  const scenarios = [
    {
      name: 'a verified publish is proved and recorded; a page with no record is published again',
      genpage: { files: [fileMap], rows: [rowMap], differs: same('fp-1') },
      steps: [['into', PAGE_A, { created: true }], ['into', PAGE_B.toUpperCase(), { created: false }], ['into', PAGE_A, { created: false }], ['after', page, 'created', verified(PAGE_A, { warnings: ['slow'] }), fields], ['standing']],
    },
    {
      name: 'the recorded versions still stand',
      published: new Map([[PAGE_A, { fingerprint: 'fp-0', files: new Map([[`${PAGE_A}-file`, 'f1'], [PAGE_A, 'r1']]) }], [PAGE_B, { fingerprint: 'fp-b', files: new Map([[`${PAGE_B}-file`, 'f2'], [PAGE_B, 'r1']]) }]]),
      genpage: { files: [fileMap], rows: [rowMap], differs: same('fp-1') },
      steps: [['standing']],
    },
    {
      name: 'the versions cannot be read',
      published: new Map([[PAGE_A, { fingerprint: 'fp-0', files: new Map([[PAGE_A, 'r1']]) }]]),
      genpage: { files: [new Error('versions unreadable')], rows: [rowMap], differs: same('fp-1') },
      steps: [['standing']],
    },
    {
      name: 'a backend that cannot read versions',
      published: new Map([[PAGE_A, { fingerprint: 'fp-0', files: new Map([[PAGE_A, 'r1']]) }]]),
      genpage: { noVersions: true, differs: same('fp-1') },
      steps: [['standing'], ['after', page, 'updated', verified(PAGE_A), fields]],
    },
    {
      name: 'a published copy that differs is said so and not recorded',
      genpage: { files: [fileMap], rows: [rowMap], differs: (id, f, extra) => ({ ok: true, fingerprint: 'fp-1', differing: ['code'], runtimeSha256: extra.runtimeSha256 }) },
      steps: [['after', page, 'updated', verified(PAGE_A), fields]],
    },
    {
      name: 'versions that moved during the read-back are not recorded',
      genpage: { files: [fileMap, (ids) => fileMap(ids, 'f2')], rows: [rowMap], differs: same('fp-1') },
      steps: [['after', page, 'updated', verified(PAGE_A), fields]],
    },
    {
      name: 'a read-back that names other content is not recorded',
      genpage: { files: [fileMap], rows: [rowMap], differs: same('fp-other') },
      steps: [['after', page, 'updated', verified(PAGE_A), fields]],
    },
    {
      name: 'a publish that failed with a throttled cause halts',
      genpage: { files: [fileMap], rows: [rowMap], differs: same('fp-1') },
      steps: [['after', page, 'updated', { pageId: PAGE_A, publish: { kind: 'failed', detail: 'Too Many Requests', cause: Object.assign(new Error('Too Many Requests'), { statusCode: 429 }) } }, fields]],
    },
    {
      name: 'a publish that failed with words only halts',
      genpage: { files: [fileMap], rows: [rowMap], differs: same('fp-1') },
      steps: [['after', page, 'updated', { pageId: PAGE_A, publish: { kind: 'failed', detail: 'SQL Timeout Report' } }, fields]],
    },
    {
      name: 'a publish that failed with nothing to say halts',
      genpage: { files: [fileMap], rows: [rowMap], differs: same('fp-1') },
      steps: [['after', page, 'updated', { pageId: PAGE_A, publish: { kind: 'failed' } }, fields]],
    },
    {
      name: 'a renewed receipt keeps the versions it holds',
      published: new Map([[PAGE_A, { fingerprint: 'fp-0', files: new Map([[PAGE_A, 'r1']]) }]]),
      genpage: { files: [fileMap], rows: [rowMap], differs: same('fp-1') },
      steps: [['after', page, 'updated', { pageId: PAGE_A.toUpperCase(), fingerprint: 'fp-2', receiptUpgraded: true }, fields], ['after', page, 'updated', { pageId: PAGE_B, fingerprint: 'fp-3', receiptUpgraded: true }, fields]],
    },
    {
      name: 'a record that cannot be written is said once',
      writeFails: true,
      genpage: { files: [fileMap], rows: [rowMap], differs: same('fp-1') },
      steps: [['after', page, 'created', verified(PAGE_A), fields], ['after', { name: 'List' }, 'created', verified(PAGE_B), fields]],
    },
    {
      name: 'no workspace: nothing is recorded',
      noWorkspace: true,
      genpage: { files: [fileMap], rows: [rowMap], differs: same('fp-1') },
      steps: [['after', page, 'created', verified(PAGE_A), fields]],
    },
    {
      name: 'pages that do not join the solution',
      noJoin: true,
      genpage: { files: [fileMap], rows: [rowMap], differs: same('fp-1') },
      steps: [['into', PAGE_A, { created: true }]],
    },
    {
      name: 'a membership read that fails',
      membersFail: true,
      genpage: { files: [fileMap], rows: [rowMap], differs: same('fp-1') },
      steps: [['into', PAGE_A, { created: false }], ['into', PAGE_B, { created: true }]],
    },
  ];
  const out = [];
  for (const s of scenarios) {
    const log = [];
    const warnings = [];
    const sdk = sdkOf(log, {});
    const pagesRun = {
      opts: { workspaceDir: s.noWorkspace ? undefined : WORKSPACE, env: ENV, warn: (m) => { warnings.push(m); } },
      provision: sdk,
      sol: SOL,
      genpage: genpageOf(log, s.genpage),
      appUnique: APP,
      keyToId: new Map([['home', PAGE_A], ['list', PAGE_B.toUpperCase()]]),
      pagesJoinSolution: !s.noJoin,
      pagesInSolution: new Set([PAGE_C]),
      pageMembers: s.membersFail
        ? { has: (id, type) => { log.push(['members.has', id, type]); return Promise.reject(new Error('membership unreadable')); }, note: (id, type) => { log.push(['members.note', id, type]); } }
        : membersOf(log, [`10036:${PAGE_B}`]),
      pageComponentType: 10036,
      callInputs: { ports: { stores: { pagePublish: pagePublishOf(log, s) } } },
    };
    const steps = [];
    const setup = settleNow(() => setupPageDeployment(pagesRun));
    for (const [kind, ...args] of s.steps) {
      if (setup.error) break;
      if (kind === 'into') steps.push([kind, await settle(() => pagesRun.pageIntoSolution(...args))]);
      else if (kind === 'after') steps.push([kind, await settle(() => pagesRun.afterWrite(...args))]);
      else steps.push([kind, await settle(() => pagesRun.publishesStillStanding())]);
    }
    const { callInputs, opts, provision, sol, genpage, keyToId, pageMembers, ...state } = pagesRun;
    out.push({ name: s.name, setup, steps, state: plain(state), warnings, log });
  }
  return out;
}

async function writesInPlaceAnswers(setupWritesInPlace) {
  const implemented = [{ key: 'home', name: 'Home' }, { key: 'list', name: 'List' }, { name: 'About' }, { key: 'new', name: 'New' }];
  // `raw`: a scan that rejects with a string, not an error — the report words it as it came.
  const scanOf = (log, answer) => async (ids) => {
    log.push(['scanShared', JSON.stringify(ids)]);
    if (answer instanceof Error || answer === 'raw') throw answer;
    return answer;
  };
  const scenarios = [
    { name: 'nothing written in place: no scan', updated: [] },
    { name: 'the scan fails', updated: [[PAGE_A, 'Home']], scan: Object.assign(new Error('scan failed'), { statusCode: 503 }) },
    { name: 'the scan throws a non-error', updated: [[PAGE_A, 'Home']], scan: 'raw' },
    { name: 'the scan answers not ok', updated: [[PAGE_A, 'Home']], scan: { scan: { ok: false, error: 'the app list could not be read' }, entries: null } },
    { name: 'an app is unreadable', updated: [[PAGE_A, 'Home']], scan: { scan: { ok: true, unreadable: ['contoso_other', 'contoso_third'] }, entries: null } },
    {
      name: 'pages taken into another app',
      updated: [[PAGE_A, 'Home'], [PAGE_B, 'List']],
      scan: { scan: { ok: true, unreadable: [] }, entries: [
        { id: PAGE_A.toUpperCase(), published: true, text: `${PAGE_A} (also in contoso_other)`, detach: [`node scripts/genpage.js remove-from-app --env ${ENV} --app-id ${OTHER_APP} --page-id ${PAGE_A}`] },
        { id: PAGE_C, published: false, text: `${PAGE_C} (also in contoso_third [saved, not published])`, detach: ['a', 'b'] },
      ] },
    },
    { name: 'no warn given', updated: [[PAGE_A, 'Home']], noWarn: true, scan: { scan: { ok: false, error: 'x' }, entries: null } },
    { name: 'only the selected keys', selected: ['list', 'About'], updated: [] },
  ];
  const out = [];
  for (const s of scenarios) {
    const log = [];
    const warnings = [];
    const pagesRun = {
      opts: s.noWarn ? {} : { warn: (m) => { warnings.push(m); } },
      keyToId: new Map([['home', PAGE_A], ['list', PAGE_B], ['About', PAGE_C], ['new', 'minted']]),
      scanShared: scanOf(log, s.scan),
      keyOf: (p) => p.key || p.name,
      implemented,
      selectedKeys: s.selected ? new Set(s.selected) : undefined,
      mintedKeys: new Set(['new']),
    };
    const setup = settleNow(() => setupWritesInPlace(pagesRun));
    for (const [id, name] of s.updated) pagesRun.updatedInPlace.set(id, name);
    const report = setup.error ? null : await settle(() => pagesRun.reportSharedAfterWrites());
    const { opts, keyToId, scanShared, keyOf, implemented: _i, selectedKeys, mintedKeys, ...state } = pagesRun;
    out.push({ name: s.name, setup, report, state: plain(state), warnings, log });
  }
  return out;
}

/**
 * Every scenario through the four parts, as JSON-ready answers.
 * @param {{ artifacts: object, identity: object, deployment: object, inPlace: object }} parts the modules' exports
 */
async function leafAnswers({ artifacts, identity, deployment, inPlace }) {
  return {
    readPageManifest: await readManifestAnswers(artifacts.readPageManifest),
    persistPageManifest: await persistManifestAnswers(artifacts.persistPageManifest),
    ensureAppIcon: await appIconAnswers(artifacts.ensureAppIcon),
    ensureSitemapInSolution: await sitemapAnswers(artifacts.ensureSitemapInSolution),
    setupPageIdentity: pageIdentityAnswers(identity.setupPageIdentity),
    setupPageDeployment: await pageDeploymentAnswers(deployment.setupPageDeployment),
    setupWritesInPlace: await writesInPlaceAnswers(inPlace.setupWritesInPlace),
  };
}

module.exports = { MANIFEST_CONTENTS, leafAnswers, plain, errorOf, settle, settleNow };
