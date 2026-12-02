'use strict';
// The cases the command-state run is pinned on: a dry run's plan, an apply's every step, and every way the steps stop — an approval that is
// missing or does not match the row any more, a row that changed after it was read (before the commands phase, or between rows), a write the
// platform refused, answered with no usable answer or never answered, a row that drifted after its write or by the end of the build, a table
// whose publication was never seen, and a retry of the build with the same observer. Each case records the exact requests the run's client was
// handed (method, url, body, headers, in order), what each step returned or how it stopped (the halt's name, code, phase, retry policy, message
// and the approval display it carries off its message), and the run's result.
//
// Each case is made and run inside the realm that calls this — a Node realm, or the hosting worker's bare V8 (helpers/hosted-realm.js) — from
// the modules it is handed, so the answers compare across realms as one JSON text. It requires nothing, so either realm can load it; the
// environment is an in-memory Dataverse below, which answers the reads of the feature in the platform's shapes
// (scripts/tests/helpers/command-state-org.js is the one the build tests reach through the real raw client).
//
// `mode` says how the two modules are called:
//   'lib'       both as the library calls them, with no port (the run and transport bound to Node's URL parser)
//   'lib-run'   the run as the library calls it; the transport handed the url port below
//   'engine'    both handed the url port below
// `urlTableText`, for 'lib-run' and 'engine', is the JSON of { text: facts | null } for every text of PARSED_TEXTS, as a url port answers
// them (the engine's url-facts contract): an in-memory url port, so the realm that runs it needs no URL parser of its own.

const ORIGIN = 'https://contoso.crm.dynamics.com';
const API = `${ORIGIN}/api/data/v9.0`;
const APP_ID = '11111111-1111-4111-8111-111111111111';
const LAYER_ID = '22222222-2222-4222-8222-222222222222';
const T1 = 'new_ticket';
const T2 = 'new_order';
const MD1 = '44444444-4444-4444-8444-444444444444';
const MD2 = '55555555-5555-4555-8555-555555555555';
const R1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const R2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const R3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MISSING = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const ORIGINS = [ORIGIN, 'HTTPS://Contoso.CRM.Dynamics.com/', 'http://contoso.crm.dynamics.com', 'not a url', 'undefined', ''];
// Every text a url port is asked by these cases: the origins a run is made with, and the API root the transport is made over.
const PARSED_TEXTS = [...ORIGINS, API];

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

// The columns every row read selects (ROW_SELECT), said once in the recording and shortened in each request after it, so the recording stays
// small: a request is recorded below the API root (every url the client is handed starts with it, or is recorded whole), with this list
// as ROW_COLUMNS. Any other list is recorded as it was sent.
const ROW_COLUMNS = 'appactionid,name,uniquename,buttonlabeltext,context,contextvalue,_contextentity_value,_appmoduleid_value,location,type,origin,'
  + 'statecode,statuscode,ismanaged,iscustomizable,_parentappactionid_value,hidden,isdisabled,visibilitytype,visibilityformulacomponentlibrary,'
  + '_visibilityformulacomponentlibraryid_value,visibilityformulacomponentname,visibilityformulafunctionname,onclickeventtype';
const shortUrl = (url) => (typeof url === 'string' && url.startsWith(`${API}/`) ? `~${url.slice(API.length)}`.replace(`$select=${ROW_COLUMNS}`, '$select=ROW_COLUMNS') : url);

// An ordinary top-level, table-scoped, active, unmanaged JavaScript button, as the platform answers it; `extra` overrides.
function commandRow(id, table, metadataId, extra) {
  return Object.assign({
    '@odata.etag': 'W/"1001"', appactionid: id, name: `contoso_${id.slice(0, 4)}`, uniquename: `contoso_${id.slice(0, 4)}`, buttonlabeltext: 'Escalate',
    context: 1, contextvalue: table, _contextentity_value: metadataId, _appmoduleid_value: null, location: 0, type: 0, origin: 0, statecode: 0,
    statuscode: 1, ismanaged: false, iscustomizable: { Value: true, CanBeChanged: true, ManagedPropertyLogicalName: 'iscustomizableanddeletable' },
    _parentappactionid_value: null, hidden: false, isdisabled: false, visibilitytype: null, visibilityformulacomponentlibrary: null,
    _visibilityformulacomponentlibraryid_value: null, visibilityformulacomponentname: null, visibilityformulafunctionname: null, onclickeventtype: 2,
  }, extra || {});
}

const answer = (status, body) => ({ status, headers: {}, body: clone(body) });
const dvError = (status, code, message) => answer(status, { error: { code, message } });
const notFound = () => dvError(404, '0x80040217', 'appaction With Id = x Does Not Exist');
const lostError = () => Object.assign(new Error('socket hang up while talking to contoso'), { code: 'ECONNRESET' });

/**
 * An in-memory Dataverse for the client the transport is made over: `get(url)` and `patch(url, body, options)`, answering the platform's
 * `{ status, headers, body }` with the body parsed. Paths are read below API with string matching only (no URL), and `sent` records every
 * request as it was handed over. `overrides(req, org)` may answer first (an answer, or `{ throws: true }` for a request with no answer);
 * `afterPatch(req, row, org)` may replace the answer to a PATCH that was stored, or `{ throws: true }`.
 */
function memoryOrg({ rows = [], tables = { [T1]: MD1, [T2]: MD2 }, inApp = [MD1, MD2], concurrency = true, pageSize = 2, apps, overrides, afterPatch } = {}) {
  const appRows = apps || [{ appmoduleid: APP_ID, uniquename: 'contoso_Support' }];
  const sent = [];
  const unexpected = [];
  const page = (all, path, base) => {
    const m = /&\$skiptoken=(\d+)$/.exec(path);
    const at = m ? Number(m[1]) : 0;
    const body = { value: all.slice(at, at + pageSize) };
    if (at + pageSize < all.length) body['@odata.nextLink'] = `${API}${base}&$skiptoken=${at + pageSize}`;
    return answer(200, body);
  };
  const strip = (path) => path.replace(/&\$skiptoken=\d+$/, '');
  async function handle(method, url, body, options) {
    sent.push(method === 'GET' ? `GET ${shortUrl(url)}` : [method, shortUrl(url), clone(body), clone(options)]);
    const req = { method, url, path: url.startsWith(API) ? decodeURIComponent(url.slice(API.length)) : null, body, options };
    if (overrides) {
      const early = await overrides(req, org);
      if (early && early.throws) throw lostError();
      if (early) return early;
    }
    const p = req.path;
    let m;
    if (p === null) { unexpected.push(url); return dvError(400, '0x0', 'unexpected origin'); }
    if (method === 'PATCH' && (m = /^\/appactions\(([0-9a-f-]{36})\)$/.exec(p))) {
      const row = rows.find((r) => r.appactionid === m[1]);
      if (!row) return notFound();
      const ifMatch = options && options.headers && options.headers['If-Match'];
      if (ifMatch && ifMatch !== '*' && ifMatch !== row['@odata.etag']) return dvError(412, '0x80060882', 'The version of the existing record does not match the RowVersion property provided.');
      for (const k of Object.keys(body)) row[k] = body[k];
      row['@odata.etag'] = `W/"${Number(/\d+/.exec(row['@odata.etag'])[0]) + 1}"`;
      const replaced = afterPatch ? await afterPatch(req, row, org) : undefined;
      if (replaced && replaced.throws) throw lostError();
      return replaced || answer(204, null);
    }
    if (method !== 'GET') { unexpected.push(url); return dvError(400, '0x0', 'unexpected write'); }
    if ((m = /^\/appmodules\?\$select=appmoduleid,uniquename&\$filter=uniquename eq '(.*)'$/.exec(strip(p)))) {
      const name = m[1].replace(/''/g, "'").toLowerCase();
      return page(appRows.filter((a) => a.uniquename.toLowerCase() === name), p, strip(p));
    }
    if ((m = /^\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=appmoduleid,appmoduleidunique,componentstate&\$filter=appmoduleid eq ([0-9a-f-]{36})$/.exec(strip(p)))) {
      return page(appRows.filter((a) => a.appmoduleid === m[1]).map((a) => ({ appmoduleid: a.appmoduleid, appmoduleidunique: LAYER_ID, componentstate: 0 })), p, strip(p));
    }
    if ((m = /^\/appmodulecomponents\?\$select=objectid,componenttype&\$filter=_appmoduleidunique_value eq ([0-9a-f-]{36}) and componenttype eq 1$/.exec(strip(p)))) {
      return page(m[1] === LAYER_ID ? inApp.map((id) => ({ objectid: id, componenttype: 1 })) : [], p, strip(p));
    }
    if (p === "/EntityDefinitions(LogicalName='appaction')?$select=IsOptimisticConcurrencyEnabled") {
      return answer(200, concurrency === 'omit' ? { MetadataId: 'x' } : { IsOptimisticConcurrencyEnabled: concurrency });
    }
    if ((m = /^\/EntityDefinitions\(LogicalName='([a-z0-9_]+)'\)\?\$select=MetadataId,EntitySetName$/.exec(p))) {
      return tables[m[1]] ? answer(200, { MetadataId: tables[m[1]], EntitySetName: `${m[1]}s` }) : dvError(404, '0x80060888', 'no such table');
    }
    if ((m = /^\/appactions\(([0-9a-f-]{36})\)\?\$select=[a-z_,]+$/.exec(p))) {
      const row = rows.find((r) => r.appactionid === m[1]);
      return row ? answer(200, row) : notFound();
    }
    unexpected.push(url);
    return dvError(400, '0x0', 'unexpected request');
  }
  const org = {
    rows, sent, unexpected,
    client: { get: (url) => handle('GET', url), patch: (url, body, options) => handle('PATCH', url, body, options) },
    row: (id) => rows.find((r) => r.appactionid === id),
    // Someone else edits a row: its flags as given, and a new version.
    edit: (id, flags) => {
      const row = rows.find((r) => r.appactionid === id);
      Object.assign(row, flags);
      row['@odata.etag'] = `W/"${Number(/\d+/.exec(row['@odata.etag'])[0]) + 100}"`;
    },
  };
  return org;
}

function errorOf(error) {
  if (!error || typeof error !== 'object') return { thrown: String(error) };
  const out = { name: error.name, code: error.code, message: error.message };
  for (const key of ['phase', 'recoverable', 'retry', 'transient', 'retryText', 'statusCode', 'approvalDisplay']) {
    if (error[key] !== undefined) out[key] = error[key];
  }
  if (error.cause) out.cause = { name: error.cause.name, code: error.cause.code, message: error.cause.message, detail: clone(error.cause.detail) };
  if (error.ports) out.ports = error.ports;
  return out;
}

/**
 * @param {object} runModule - a module exporting the command-state run (createCommandStateRun and its vocabulary)
 * @param {object} transportModule - a module exporting createCommandStateTransport
 * @param {'lib'|'lib-run'|'engine'} mode
 * @param {string} [urlTableText]
 * @returns {Promise<string>} every answer, as one JSON text; with a url port, `asked` lists each text the port was asked that the table lacks
 */
async function runCommandStateRunCases(runModule, transportModule, mode, urlTableText) {
  const table = urlTableText === undefined ? null : JSON.parse(urlTableText);
  const asked = [];
  const port = table && Object.freeze({
    parse: (text) => {
      if (!Object.prototype.hasOwnProperty.call(table, text)) { if (!asked.includes(text)) asked.push(text); return null; }
      return clone(table[text]);
    },
  });
  const ports = port ? { url: port } : undefined;
  const R = runModule;
  const makeRun = (options) => (mode === 'engine' ? R.createCommandStateRun(options, ports) : R.createCommandStateRun(options));
  const makeTransport = (client) => (mode === 'lib'
    ? transportModule.createCommandStateTransport({ client, apiUrl: (path) => `${API}${path}` })
    : transportModule.createCommandStateTransport({ client, apiUrl: (path) => `${API}${path}` }, ports));

  const spec = (states, extra) => Object.assign({
    minimumPluginVersion: '2.24.0', app: { name: 'Support', uniqueName: 'contoso_Support' },
    entities: [{ schemaName: T1 }, { schemaName: T2 }], commandStates: states,
  }, extra || {});
  const ONE = [{ entity: T1, location: 'MainTab', scope: 'table', rowId: R1, hidden: true }];
  const THREE = [
    { entity: T1, location: 'MainTab', scope: 'table', rowId: R1, hidden: true },
    { entity: T1, location: 'MainTab', scope: 'table', rowId: R2, hidden: false, disabled: true },
    { entity: T2, location: 'MainTab', scope: 'table', rowId: R3, hidden: true },
  ];
  const threeRows = () => [commandRow(R1, T1, MD1), commandRow(R2, T1, MD1, { buttonlabeltext: 'Close' }), commandRow(R3, T2, MD2, { hidden: true, buttonlabeltext: null })];

  // One case: an org, the steps run in order on the runs made for it (stopping at the first that throws), and what each step said.
  async function scenario(name, options) {
    const { states = THREE, specExtra, orgOptions, approve = 'all', publish, observer: withObserver = true, script } = options;
    // An origin given as undefined is a run made with no origin, not the default one.
    const origin = 'origin' in options ? options.origin : ORIGIN;
    const org = memoryOrg(Object.assign({ rows: threeRows() }, orgOptions || {}));
    const transport = makeTransport(org.client);
    const theSpec = spec(states, specExtra);
    const steps = [];
    const observer = withObserver ? R.createCommandStatePublicationObserver() : null;
    let approvals = {};
    if (approve !== 'none') {
      const planned = await makeRun({ spec: theSpec, transport, origin }).plan();
      approvals = {
        rows: new Set(approve === 'tables' ? [] : planned.rows.map((r) => r.approval).filter(Boolean)),
        tables: new Set(approve === 'rows' ? [] : planned.tables.map((t) => t.token)),
      };
      org.sent.length = 0;
    }
    const make = (extra) => makeRun(Object.assign({ spec: theSpec, transport, origin, approvals, observer }, publish === undefined ? {} : { publish }, extra || {}));
    const ctx = {
      org, observer, transport, make,
      async step(run, what, label) {
        const at = org.sent.length;
        let entry;
        try {
          const value = await run[what]();
          entry = { step: label || what, value: value === undefined ? '<undefined>' : clone(value) };
        } catch (error) {
          entry = { step: label || what, error: errorOf(error) };
          if (observer) {
            observer.attachFailure(error);
            // The rows it carries are the run's results as they stood (recorded in full at the end of the case): their outcomes are enough here.
            if (error && error.commandStates) {
              entry.attached = { rows: error.commandStates.rows.map((r) => `${r.outcome}${r.before ? ` after ${r.before}` : ''}${r.code ? ` [${r.code}]` : ''}`), publication: clone(error.commandStates.publication) };
            }
            if (error && error.commandStatePublicationError) entry.publicationError = clone(error.commandStatePublicationError);
          }
        }
        entry.sent = clone(org.sent.slice(at));
        steps.push(entry);
        return !entry.error;
      },
      async apply(run, between) {
        for (const what of ['preflight', 'recheckAll', 'applyRows']) {
          if (between && between[what]) await between[what]();
          if (!(await ctx.step(run, what))) return false;
        }
        if (between && between.publish) await between.publish();
        else if (observer) observer.observePlain([...new Set(run.requiredTables())], { ok: true });
        if (between && between.assertComplete) await between.assertComplete();
        return ctx.step(run, 'assertComplete');
      },
    };
    const run = make();
    await script(ctx, run);
    return {
      name, steps, result: clone(run.result()), unexpected: org.unexpected.slice(),
      observer: observer ? { unconfirmed: observer.unconfirmed(), declared: observer.declaredTables(), describe: observer.describeUnconfirmed(), snapshot: clone(observer.snapshot()) } : null,
    };
  }

  const cases = [];
  const add = async (name, options) => cases.push(await scenario(name, options));

  await add('plan without approvals', { approve: 'none', observer: false, script: async ({ step }, run) => { await step(run, 'plan'); } });
  await add('plan with approvals', { observer: false, script: async ({ step }, run) => { await step(run, 'plan'); } });
  await add('plan of one row, paged reads', { states: ONE, approve: 'none', observer: false, orgOptions: { pageSize: 1, apps: [{ appmoduleid: APP_ID, uniquename: 'contoso_Support' }] },
    script: async ({ step }, run) => { await step(run, 'plan'); } });
  await add('apply, every step', { script: async (ctx, run) => { await ctx.apply(run); } });
  await add('apply without publishing needs no table approval', { approve: 'rows', publish: false, script: async (ctx, run) => { await ctx.apply(run); } });
  await add('approval required', { approve: 'none', script: async (ctx, run) => { await ctx.apply(run); } });
  await add('publication approval required', { approve: 'rows', script: async (ctx, run) => { await ctx.apply(run); } });
  await add('approval that does not match the row (changed before the build)', {
    script: async (ctx, run) => { ctx.org.edit(R1, { isdisabled: true }); await ctx.apply(run); },
  });
  await add('approval for another intent', {
    script: async (ctx) => {
      const other = ctx.make({ spec: spec([THREE[0], THREE[1], { ...THREE[2], hidden: false }]) });
      await ctx.apply(other);
    },
  });
  await add('row changed after preflight, before the commands phase', {
    script: async (ctx, run) => { await ctx.apply(run, { recheckAll: async () => ctx.org.edit(R2, { hidden: true }) }); },
  });
  await add('row changed between rows, before its own write', {
    orgOptions: { afterPatch: async (req, row, org) => { if (row.appactionid === R1) org.edit(R2, { hidden: true }); } },
    script: async (ctx, run) => { await ctx.apply(run); },
  });
  await add('write refused 412: the row changed after its own read', {
    orgOptions: { overrides: async (req) => (req.method === 'PATCH' && req.path === `/appactions(${R1})` ? dvError(412, '0x80060882', 'version mismatch') : undefined) },
    script: async (ctx, run) => { await ctx.apply(run); },
  });
  await add('write refused 403 in the middle', {
    orgOptions: { overrides: async (req) => (req.method === 'PATCH' && req.path === `/appactions(${R2})` ? dvError(403, '0x80040220', 'principal user is missing prvWriteappaction') : undefined) },
    script: async (ctx, run) => { await ctx.apply(run); },
  });
  await add('write answered 404: the row is gone', {
    orgOptions: { overrides: async (req) => (req.method === 'PATCH' ? notFound() : undefined) },
    script: async (ctx, run) => { await ctx.apply(run); },
  });
  await add('write answered 503 and not saved: outcome unknown', {
    orgOptions: { overrides: async (req) => (req.method === 'PATCH' && req.path === `/appactions(${R2})` ? dvError(503, '0x80072321', 'unavailable') : undefined) },
    script: async (ctx, run) => { await ctx.apply(run); },
  });
  await add('write answered 429 and saved: held after a write with no usable answer', {
    orgOptions: { afterPatch: async (req, row) => (row.appactionid === R1 ? dvError(429, '0x80072322', 'too many') : undefined) },
    script: async (ctx, run) => { await ctx.apply(run); },
  });
  await add('write got no answer, saved: observed matching', {
    orgOptions: { afterPatch: async (req, row) => (row.appactionid === R1 ? { throws: true } : undefined) },
    script: async (ctx, run) => { await ctx.apply(run); },
  });
  await add('write got no answer, not saved: outcome unknown', {
    orgOptions: { overrides: async (req) => (req.method === 'PATCH' && req.path === `/appactions(${R1})` ? { throws: true } : undefined) },
    script: async (ctx, run) => { await ctx.apply(run); },
  });
  await add('write acknowledged, read back without the flags', {
    orgOptions: { overrides: async (req) => (req.method === 'PATCH' && req.path === `/appactions(${R2})` ? answer(204, null) : undefined) },
    script: async (ctx, run) => { await ctx.apply(run); },
  });
  await add('a written row drifts before every row is read again', {
    orgOptions: { afterPatch: async (req, row, org) => { if (row.appactionid === R2) org.edit(R1, { hidden: false }); } },
    script: async (ctx, run) => { await ctx.apply(run); },
  });
  await add('publication never seen', { script: async (ctx, run) => { await ctx.apply(run, { publish: async () => {} }); } });
  await add('publication refused, then a row drifts by the end', {
    script: async (ctx, run) => {
      await ctx.apply(run, {
        publish: async () => ctx.observer.observePlain([T1, T2], { ok: false }),
        assertComplete: async () => ctx.org.edit(R3, { hidden: false }),
      });
    },
  });
  await add('every row read at the end, two drift', {
    script: async (ctx, run) => { await ctx.apply(run, { assertComplete: async () => { ctx.org.edit(R1, { hidden: false }); ctx.org.edit(R2, { isdisabled: false }); } }); },
  });
  await add('the managed and sdk publications confirm', {
    script: async (ctx, run) => {
      await ctx.apply(run, { publish: async () => { ctx.observer.observeManaged({ published: [T1], withheld: [T2], failed: [] }); ctx.observer.observeSdk([T2]); } });
    },
  });
  await add('a row that does not exist', { states: [{ ...THREE[0], rowId: MISSING }], approve: 'none', script: async (ctx, run) => { await ctx.step(run, 'plan'); await ctx.step(run, 'preflight'); } });
  await add('a row that is not a candidate', {
    orgOptions: { rows: [commandRow(R1, T1, MD1, { ismanaged: true, _appmoduleid_value: APP_ID }), commandRow(R2, T1, MD1, { location: 1 }), commandRow(R3, T2, MD2)] },
    approve: 'none', script: async (ctx, run) => { await ctx.step(run, 'plan'); },
  });
  await add('a row that has no version', {
    states: ONE, orgOptions: { rows: [commandRow(R1, T1, MD1, { '@odata.etag': undefined })] }, approve: 'none', script: async (ctx, run) => { await ctx.step(run, 'plan'); },
  });
  await add('a table not in the app', { states: ONE, orgOptions: { inApp: [MD2] }, approve: 'none', script: async (ctx, run) => { await ctx.step(run, 'plan'); } });
  await add('row versions off', { orgOptions: { concurrency: false }, approve: 'none', script: async (ctx, run) => { await ctx.step(run, 'plan'); await ctx.step(run, 'preflight'); } });
  await add('row versions not said', { orgOptions: { concurrency: 'omit' }, approve: 'none', script: async (ctx, run) => { await ctx.step(run, 'plan'); } });
  await add('no such app', { orgOptions: { apps: [] }, approve: 'none', script: async (ctx, run) => { await ctx.step(run, 'plan'); } });
  await add('the app read refused', {
    approve: 'none',
    orgOptions: { overrides: async (req) => (req.path && req.path.startsWith('/appmodules?') ? dvError(500, '0x80040216', 'An unexpected error occurred: <secret>') : undefined) },
    script: async (ctx, run) => { await ctx.step(run, 'plan'); },
  });
  await add('a row read with no answer', {
    approve: 'none', orgOptions: { overrides: async (req) => (req.path && req.path.startsWith(`/appactions(${R2})?`) ? { throws: true } : undefined) },
    script: async (ctx, run) => { await ctx.step(run, 'plan'); },
  });
  await add('a retry with the same observer: the row holds its flags after a lost write, but a read since it did not', {
    states: ONE, orgOptions: { overrides: async (req, org) => (req.method === 'PATCH' && !org.retried ? dvError(503, '0x80072321', 'unavailable') : undefined) },
    script: async (ctx, run) => {
      await ctx.apply(run);
      ctx.org.retried = true;
      ctx.org.edit(R1, { hidden: true });
      await ctx.apply(ctx.make(), {});
    },
  });
  await add('a retry with the same observer: the earlier write lost, the row still without its flags', {
    states: ONE, orgOptions: { overrides: async (req) => (req.method === 'PATCH' ? dvError(503, '0x80072321', 'unavailable') : undefined) },
    script: async (ctx, run) => { await ctx.apply(run); await ctx.apply(ctx.make()); },
  });
  await add('rows applied before they were planned', { script: async (ctx, run) => { await ctx.step(run, 'applyRows'); await ctx.step(run, 'assertComplete'); } });
  await add('a dry run asserts nothing at the end', { observer: false, approve: 'none', script: async (ctx, run) => { await ctx.step(run, 'assertComplete'); await ctx.step(run, 'requiredTables'); } });
  for (const origin of ORIGINS.slice(1).concat([undefined])) {
    await add(`a run made for the origin ${JSON.stringify(origin)}`, { approve: 'none', origin, script: async (ctx, run) => { await ctx.step(run, 'plan'); await ctx.step(run, 'preflight'); } });
  }
  await add('no transport, and one that cannot write', {
    approve: 'none',
    script: async (ctx) => {
      await ctx.step(ctx.make({ transport: null }), 'plan');
      await ctx.step(ctx.make({ transport: undefined }), 'preflight');
      const t = ctx.transport;
      const readOnly = { get: t.get, getAbsolute: t.getAbsolute, apiUrl: t.apiUrl };
      await ctx.step(ctx.make({ transport: readOnly }), 'plan', 'plan (read only)');
      await ctx.step(ctx.make({ transport: readOnly }), 'preflight', 'preflight (read only)');
      await ctx.step(ctx.make({ transport: { get: t.get, apiUrl: t.apiUrl, patchRow: t.patchRow } }), 'recheckAll', 'recheckAll (no continuation)');
    },
  });
  // Every row already holds its declared flags: an apply writes nothing (no row approval is asked for, none is printed), still asks for the
  // table's publication approval, and proves every row at the end.
  await add('apply where every row is already as declared', {
    approve: 'tables',
    orgOptions: { rows: [commandRow(R1, T1, MD1, { hidden: true }), commandRow(R2, T1, MD1, { buttonlabeltext: 'Close', isdisabled: true }), commandRow(R3, T2, MD2, { hidden: true, buttonlabeltext: null })] },
    script: async (ctx, run) => { await ctx.apply(run); },
  });

  // The runs made with what is no options at all: the parameters are destructured as the library always did.
  const made = [];
  for (const options of [undefined, {}, { spec: spec(ONE) }]) {
    try { const run = makeRun(options); made.push({ keys: Object.keys(run) }); } catch (error) { made.push({ error: errorOf(error) }); }
  }

  // The pure vocabulary and its checks.
  const specs = [
    spec(ONE), spec([]), spec(undefined), { commandStates: null }, spec([{ ...ONE[0], scope: 'app' }]), spec([{ ...ONE[0], rowId: 'x', isdisabled: true }]),
    spec(ONE, { minimumPluginVersion: '2.0.0' }), null,
  ];
  const modeArgs = [
    undefined, { apply: true }, { apply: true, publish: true }, { apply: true, publish: true, phases: ['data'] }, { apply: true, phases: ['data'] },
    { apply: true, publish: true, changedOnlyFast: true }, { apply: true, publish: true, phases: ['entities', 'commands'] }, { apply: true, publish: true, phases: null },
  ];
  const keyedSpecs = [spec(ONE, { commands: [{ key: 'x' }] }), spec(ONE, { commands: [{ children: [{ key: 'y' }] }] }), spec(ONE, { commands: [{ label: 'z' }] }), spec(ONE, { commands: 'no' })];
  const modes = [];
  for (const s of specs) for (const a of modeArgs) modes.push(R.commandStateMode(s, a));
  for (const s of keyedSpecs) modes.push(R.commandStateMode(s, { apply: true, publish: true }));
  const specHalts = specs.filter(Boolean).map((s) => { const h = R.commandStateSpecHalt(s); return h === null ? null : errorOf(h); });
  const plain = new Error('not this feature\'s');
  const halts = { plain: R.commandStateHalt(plain, 'commands') === plain, nothing: R.commandStateHalt(undefined, 'commands') === undefined };
  const F = (attempt, kind, extra) => Object.assign({ attempt, kind }, extra);
  const histories = [
    [], [F(1, 'read', { phase: 'plan', result: 'matched', hidden: true, disabled: false })],
    [F(1, 'read', { phase: 'preflight', result: 'differed', hidden: false, disabled: false }), F(1, 'send', { answer: 'acknowledged', status: 204, flags: { hidden: true } }),
      F(1, 'read', { phase: 'readback', result: 'matched', hidden: true, disabled: false })],
    [F(1, 'send', { answer: 'lost', flags: { hidden: true } }), F(1, 'read', { phase: 'readback', result: 'matched' }), F(2, 'read', { phase: 'final', result: 'differed', hidden: false, disabled: true })],
    [F(1, 'send', { answer: 'lost', status: 503, flags: {} }), F(1, 'read', { phase: 'readback', result: 'unreadable', code: 'command-state-row-unreadable' })],
    [F(1, 'send', { answer: 'refused', status: 403, flags: {} })], [F(1, 'send', { answer: 'refused', flags: {} })],
    [F(1, 'send', { answer: 'acknowledged', status: 200, flags: {} }), F(1, 'read', { phase: 'after-every-row', result: 'differed', hidden: false, disabled: false })],
    [F(1, 'read', { phase: 'x', result: 'matched' }), F(1, 'read', { phase: 'final', result: 'unreadable' })], null,
  ];
  const records = [];
  const outcomes = [...R.ROW_OUTCOMES, 'nonsense', undefined];
  for (const facts of histories) {
    for (const outcome of outcomes) {
      for (const before of [undefined, ...R.DRIFT_BEFORE]) {
        try { R.checkRowRecord({ outcome, before }, facts === null ? undefined : facts); records.push('ok'); } catch (error) { records.push(`${error.name}: ${error.message}`); }
      }
    }
  }
  const rowsOfTable = histories.filter(Boolean).map((facts) => ({ entity: T1, location: 'MainTab', rowId: R1, outcome: 'unknown', changed: ['hidden'], code: 'c', facts }));
  const vocabulary = {
    CODES: R.CODES, REMEDY: R.REMEDY, ROW_OUTCOMES: R.ROW_OUTCOMES, DRIFT_BEFORE: R.DRIFT_BEFORE, READ_PHASES: R.READ_PHASES, KIND_WHOLE: R.KIND_WHOLE,
    phrases: Object.fromEntries(Object.entries(R.ROW_PHRASES).map(([k, v]) => [k, typeof v === 'function' ? [v(503), v(undefined)] : v])),
    frozen: ['CODES', 'REMEDY', 'ROW_OUTCOMES', 'DRIFT_BEFORE', 'ROW_PHRASES', 'READ_PHASES', 'KIND_WHOLE', 'ROW_MESSAGES'].map((k) => Object.isFrozen(R[k])),
    histories: histories.map((facts) => R.renderRowHistory(facts)), kinds: histories.map((facts) => R.rowKind(facts)), records,
    messages: [R.ROW_MESSAGES.publicationTable(T1, []), R.ROW_MESSAGES.publicationTable(T1, rowsOfTable), R.ROW_MESSAGES.publicationTable(T1, rowsOfTable.slice(1, 2)),
      R.ROW_MESSAGES.postWriteMismatch(rowsOfTable[2]), R.ROW_MESSAGES.lateNote(rowsOfTable.slice(0, 2)), R.ROW_MESSAGES.finalDrift(rowsOfTable[3]),
      ...rowsOfTable.map((r) => R.ROW_MESSAGES.resultLine(r)), R.ROW_MESSAGES.resultLine({ ...rowsOfTable[0], outcome: 'drifted', before: 'unchanged', changed: [], code: undefined, facts: undefined })],
    store: R.createCommandStateRowStore(),
  };
  const recorded = { ROW_COLUMNS, cases, made, modes, specHalts, halts, vocabulary };
  return JSON.stringify(table ? { ...recorded, asked } : recorded);
}

module.exports = { runCommandStateRunCases, PARSED_TEXTS, memoryOrg, commandRow };
