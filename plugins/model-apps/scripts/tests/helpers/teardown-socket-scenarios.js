'use strict';
// Teardown scenarios the route oracle has not recorded, for the both-route comparison (teardown-scenarios-both-routes.test.js)
// only. Each is a scenario in the route oracle's shape (fixtures/route-oracle/teardown/scenarios.js: `setup`, `answer`, `argv`,
// and the child's own `cancel`, `probes`, `child`, `jump`, `runLimitMs`), built on the recorded `no-debt` environment: its app,
// its answers and its state, with the one thing the scenario is about answered first. They are not recordings: the retained older route is
// tied to them only by running beside the engine route here.
//   delete-401-once         a record DELETE answered 401 once: the token is asked for again and the DELETE sent again;
//   delete-401-repeat       the same DELETE answered 401 every time: how often it is sent, and how the run ends;
//   hold-before-continuation  a reset publish answered 401, and while that answer is on its way another run's attempt starts
//                           holding one of its tables: what the publish sent again carries;
//   retry-after-long        a relationship DELETE throttled with Retry-After: 600 (the clock is moved past the wait, which is
//                           written down): the wait each route takes, then the DELETE again;
//   workflow-uncertain      a business rule whose state change an earlier run sent and never saw confirmed (a persisted
//                           `unconfirmed` workflow effect on the rule's row): the rule is deactivated and deleted, and the
//                           binding store is left as it was;
//   unreadable-inline       the binding store unreadable and an SDK without the batched publish (publishArtifacts and
//                           publishArtifact hidden, as teardown-managed-debt.test.js hides them): the resets publish inline;
//   http-101                the icon web resource DELETE answered `101 Switching Protocols`;
//   batch-throttled         the app and sitemap change set answered with its first operation 429 (Retry-After: 1), then whole;
//   batch-deadlock          the same change set answered with its first operation 500, a SQL deadlock, then whole;
//   paged-read-retry        the app's sitemap link read in two pages (`@odata.nextLink`), the second answered 503 once.
//   page-records-ambiguous  two of this app's page-ownership receipts name one page under two keys by two names;
//   page-records-overflow   two receipts for two pages, past a records listing bound lowered to one;
//   page-record-not-json    a file named as a page-ownership record whose text is not JSON;
//   earlier-teardown-listed the workspace's tombstone lists another teardown whose process id is in use: the snapshot is kept;
//   killed-run-workspace    a killed run's temporary workspace is in the temp folder: the run removes it and says so.
const fs = require('node:fs');
const path = require('node:path');
const { seedManagedDebt } = require('./managed-debt.js');
const { openManagedBindings } = require('../../lib/managed-bindings.js');
const { recordPageCreation } = require('../../lib/page-ownership-records.js');
const { tombstoneSnapshot } = require('../../lib/apply-snapshot-store.js');
const { FIXED } = require('./route-oracle-recorder.js');
const { workspaceParent } = require('../../lib/temp-workspace.js');

const recorded = require('../fixtures/route-oracle/teardown/scenarios.js').scenarios;
const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
const API = `${ENVIRONMENT}/api/data/v9.0`;
const STORE = { environment: ENVIRONMENT, appUniqueName: 'contoso_oracleprojects', solutionUniqueName: 'ContosoOracle' };
const ID = (n) => `0a7c1e00-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEARDOWN = ['--env', ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--allow-destructive'];
const base = recorded['no-debt'];

const JSON_HEADERS = { 'Content-Type': 'application/json; odata.metadata=minimal', 'OData-Version': '4.0' };
const json = (status, body, headers = {}) => ({ status, headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(body) });
const rows = (value) => json(200, { value });
const noContent = () => ({ status: 204, headers: { 'OData-Version': '4.0' }, body: '' });
// Dataverse's OData error envelope: { "error": { "code": "0x…", "message": "…" } }
const odataError = (status, code, message, headers = {}) => json(status, { error: { code, message } }, headers);
const THROTTLED = (retryAfter) => odataError(429, '0x80072321', 'Number of requests exceeded the limit.', { 'Retry-After': String(retryAfter) });
const UNAUTHORIZED = () => ({ status: 401, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"', 'Content-Length': '0' }, body: '' });

// A change set answered with its failing operation alone, as the platform answers one it refused (nothing in it applied):
//   --batchresponse_<b>
//   Content-Type: multipart/mixed; boundary=changesetresponse_<c>
//
//   --changesetresponse_<c>
//   Content-Type: application/http
//   Content-Transfer-Encoding: binary
//   Content-ID: 1
//
//   HTTP/1.1 429 Too Many Requests
//   Retry-After: 1
//   …
// fixtures/route-oracle/teardown/scenarios.js batchAnswer answers 204 and 412 only; this one the two transient refusals.
const STATUS_TEXT = { 429: 'Too Many Requests', 500: 'Internal Server Error' };
function refusedChangeSet(id, status, error, headers = []) {
  const lines = ['--batchresponse_0a7c1e00', 'Content-Type: multipart/mixed; boundary=changesetresponse_0a7c1e00', '',
    '--changesetresponse_0a7c1e00', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${id}`, '',
    `HTTP/1.1 ${status} ${STATUS_TEXT[status]}`, 'OData-Version: 4.0', ...headers, 'Content-Type: application/json; odata.metadata=minimal', '',
    JSON.stringify({ error }), '--changesetresponse_0a7c1e00--', '--batchresponse_0a7c1e00--', ''];
  return { status: 200, headers: { 'Content-Type': 'multipart/mixed; boundary=batchresponse_0a7c1e00', 'OData-Version': '4.0' }, body: lines.join('\r\n') };
}
// SQL Server's deadlock victim (error 1205) as Dataverse reports it.
const DEADLOCK = { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' };

// The recorded environment with `first(line, req, shared)` answering before it; `line` is "METHOD /path?query" (decoded).
const answering = (first) => (req, shared) => {
  shared.tries = shared.tries || {};
  return first(`${req.method} ${req.path}`, req, shared) || base.answer(req, shared);
};
// True the first n times `key` is asked.
const firstTimes = (shared, key, n = 1) => { shared.tries[key] = (shared.tries[key] || 0) + 1; return shared.tries[key] <= n; };

const RELATIONSHIP_DELETE = `DELETE /RelationshipDefinitions(${ID(31)})`;
const workspaceOf = (runDir) => path.join(runDir, 'app', '.maker-workspace');
// lib/temp-workspace.js sweepWarning, for the one workspace killed-run-workspace leaves, as the comparison normalises it.
const SWEPT = `⚠ removed 1 temporary workspace left in ${path.join('<run>', 'temp', path.basename(workspaceParent({ os: { tmpdir: () => '' } })))} by a run that is no longer running — it held page source and the environment's address: teardown-<leftover>-<random> (pid <leftover>)`;

// The business rule of workflow-uncertain: one ACTIVE definition row on contoso_task, the row an earlier run's state change named.
const RULE = { id: ID(41), name: 'Require title', table: 'contoso_task' };
const H = (c) => c.repeat(64);
function seedUnconfirmedEffect(runDir) {
  const store = openManagedBindings({ workspaceDir: workspaceOf(runDir), ...STORE });
  const key = `${RULE.table}/require-title`;
  const attempt = store.prepareAttempt({ family: 'rule', key, baseGeneration: null, root: { kind: 'business-rule', key, id: RULE.id }, knownScopes: [], declarationSha256: H('e') });
  store.markSending(attempt, { proofVersion: 1, proofSchema: 'rule-v1', rootId: RULE.id, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
  const effect = store.recordWorkflowEffect({ attemptToken: attempt, baseGeneration: null, family: 'rule', key, rowId: RULE.id, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active', expectedVersion: 'W/"9041"' });
  store.markEffectDispatching(effect.token, ID(42));
  store.noteEffectOutcome(effect.token, 'unconfirmed');
}

// The rule declared in the app's spec, so teardown owns it (engine/teardown/plan.js: one step per spec.businessRules entry).
function declareRule(runDir) {
  const file = path.join(runDir, 'app', 'app-spec.json');
  const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  spec.businessRules = [{ entity: RULE.table, name: RULE.name,
    conditions: [{ key: 'draft', field: 'contoso_title', operator: 'Equals', value: 'draft', dataType: 'String' }],
    actions: [{ key: 'hide', type: 'SetVisibility', field: 'contoso_title', visible: false }] }];
  fs.writeFileSync(file, `${JSON.stringify(spec, null, 2)}\n`);
}

const HIDDEN = new Set(['publishArtifacts', 'publishArtifact']);

// The page-ownership records of the page-record scenarios, written by the command line's own writer (lib/page-ownership-records.js)
// as a build of this app leaves them. Their pages are gone from the environment (the saved-layer read answers no row), so the older
// route, which reads every record as it is, goes on to delete the app; the engine route's checked readers refuse the records first.
const PAGES = { overview: { id: ID(51), name: 'Overview' }, details: { id: ID(52), name: 'Details' } };
const RECEIPTS = {
  'page-records-ambiguous': [['overview', PAGES.overview], ['elsewhere', { ...PAGES.overview, name: 'Another Page' }]],
  'page-records-overflow': [['overview', PAGES.overview], ['details', PAGES.details]],
};
const writeReceipts = (workspaceDir, name) => { for (const [key, { id, name: pageName }] of RECEIPTS[name]) recordPageCreation(workspaceDir, STORE.appUniqueName, key, id, pageName, ENVIRONMENT); };
const BROKEN_RECORD = `page-ownership.created.${'f'.repeat(64)}.json`;
const NOT_JSON = '{ not json';
const pagesGone = answering((line) => (line.startsWith('GET /uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?') ? rows([]) : null));
// Each scenario's facts (helpers/teardown-both-routes.js brokenFacts): what the retained older route does in it, the part a run must show
// for it to count as having done the scenario at all. A declared difference gives the engine route's own
// (teardown-scenarios-both-routes.test.js); otherwise both routes must keep these.
const op = (method, address) => `${method} ${API}${address}`;
const PUBLISH = op('POST', '/PublishXml');
const BATCH = op('POST', '/$batch');
const RELATIONSHIP = op('DELETE', `/RelationshipDefinitions(${ID(31)})`);
const RESETS = (...tables) => `<importexportxml><entities>${tables.map((t) => `<entity>${t}</entity>`).join('')}</entities></importexportxml>`;
// The page-record scenarios' older route: the app torn down whole.
const DELETED = [{ kind: 'end', status: 0 }, { kind: 'sends', op: BATCH, count: 1 }, { kind: 'stdout-json', match: { ok: true, errors: [] } }];

const scenarios = {
  'delete-401-once': {
    setup: base.setup,
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: RELATIONSHIP, count: 2 }, { kind: 'reauthenticated', op: RELATIONSHIP }, { kind: 'stdout-json', match: { ok: true, errors: [] } }],
    answer: answering((line, req, shared) => (line === RELATIONSHIP_DELETE && firstTimes(shared, 'delete') ? UNAUTHORIZED() : null)),
  },
  'delete-401-repeat': {
    setup: base.setup,
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 1 }, { kind: 'reauthenticated', op: RELATIONSHIP }, { kind: 'stdout-json', match: { ok: false } }],
    answer: answering((line) => (line === RELATIONSHIP_DELETE ? UNAUTHORIZED() : null)),
  },
  'hold-before-continuation': {
    setup: base.setup,
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: PUBLISH, count: 2, bodyIncludes: [RESETS('contoso_task', 'contoso_milestone')] }, { kind: 'reauthenticated', op: PUBLISH }],
    answer: answering((line, req, shared) => {
      if (line !== 'POST /PublishXml' || !firstTimes(shared, 'publish')) return null;
      // Another run's attempt on contoso_task, written to the store this run reads, while the 401 is on its way back.
      seedManagedDebt({ workspaceDir: path.join(process.cwd(), '.maker-workspace'), ...STORE }, { key: 'contoso_task/held', table: 'contoso_task', id: ID(91) });
      return UNAUTHORIZED();
    }),
  },
  'retry-after-long': {
    setup: base.setup,
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: RELATIONSHIP, count: 2 }, { kind: 'waited', ms: 60000 }, { kind: 'stdout-json', match: { ok: true, errors: [] } }],
    jump: { atLeastMs: 30000 },
    answer: answering((line, req, shared) => {
      if (line !== RELATIONSHIP_DELETE || !firstTimes(shared, 'delete')) return null;
      shared.jumping = true;
      return THROTTLED(600);
    }),
  },
  'workflow-uncertain': {
    setup: ({ runDir }) => { base.setup({ runDir }); declareRule(runDir); seedUnconfirmedEffect(runDir); },
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: op('PATCH', `/workflows(${RULE.id})`), count: 1, bodyIncludes: ['"statecode":0'] }, { kind: 'sends', op: op('DELETE', `/workflows(${RULE.id})`), count: 1 }],
    answer: answering((line, req, shared) => {
      const gone = shared.state && shared.state.gone.has(`/workflows(${RULE.id})`);
      if (line === `GET /workflows?$select=workflowid,name,type,statecode&$filter=primaryentity eq '${RULE.table}' and category eq 2 and (type eq 1 or type eq 2)`) {
        return rows(gone ? [] : [{ workflowid: RULE.id, name: RULE.name, type: 1, statecode: 1 }]);
      }
      if (line === `GET /workflows?$select=workflowid,statecode,type,_parentworkflowid_value&$filter=category eq 2 and (type eq 1 or type eq 2) and name eq '${RULE.name}' and primaryentity eq '${RULE.table}'&$top=50`) {
        return rows(gone ? [] : [{ workflowid: RULE.id, statecode: 1, type: 1, _parentworkflowid_value: null }]);
      }
      if (line === `PATCH /workflows(${RULE.id})`) return noContent();
      if (line === `DELETE /workflows(${RULE.id})`) { shared.state.gone.add(`/workflows(${RULE.id})`); return noContent(); }
      return null;
    }),
  },
  'unreadable-inline': {
    setup: recorded['debt-unreadable'].setup,
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: PUBLISH, count: 2, bodyIncludes: [RESETS('contoso_task'), RESETS('contoso_milestone')] }, { kind: 'sends', op: BATCH, count: 1 }],
    answer: base.answer,
    child: ({ plugin }) => {
      const makerSdk = require(plugin('scripts/lib/maker-sdk.js'));
      const create = makerSdk.createMakerSdk;
      makerSdk.createMakerSdk = (...args) => new Proxy(create(...args), { get: (sdk, key, receiver) => (HIDDEN.has(key) ? undefined : Reflect.get(sdk, key, receiver)) });
    },
  },
  'http-101': {
    setup: base.setup,
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 0, pending: op('DELETE', `/webresourceset(${ID(5)})`) }, { kind: 'sends', op: op('DELETE', `/webresourceset(${ID(5)})`), count: 1 }],
    // The older route never settles a DELETE answered 101 (its socket is handed over and never answered again): with nothing
    // left to keep it alive, the process exits by itself, status 0 and no output, that offer still open. The engine route
    // goes on to a failed end. The limit is only a guard: a run that reaches it is rejected, not compared.
    runLimitMs: 15000,
    answer: answering((line) => (line === `DELETE /webresourceset(${ID(5)})` ? { raw: 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n' } : null)),
  },
  'batch-throttled': {
    setup: base.setup,
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: BATCH, count: 2 }, { kind: 'stdout-json', match: { ok: true, errors: [] } }],
    answer: answering((line, req, shared) => (line === 'POST /$batch' && firstTimes(shared, 'batch')
      ? refusedChangeSet(1, 429, { code: '0x80072321', message: 'Number of requests exceeded the limit.' }, ['Retry-After: 1']) : null)),
  },
  'batch-deadlock': {
    setup: base.setup,
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: BATCH, count: 2 }, { kind: 'stdout-json', match: { ok: true, errors: [] } }],
    answer: answering((line, req, shared) => (line === 'POST /$batch' && firstTimes(shared, 'batch') ? refusedChangeSet(1, 500, DEADLOCK) : null)),
  },
  'paged-read-retry': {
    setup: base.setup,
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 0 }, { kind: 'retried', op: op('GET', `/appmodulecomponents?$select=objectid&$filter=_appmoduleidunique_value%20eq%20${ID(2)}%20and%20componenttype%20eq%2062&$skiptoken=2`) }, { kind: 'stdout-json', match: { ok: true, errors: [] } }],
    answer: (req, shared) => {
      shared.tries = shared.tries || {};
      const link = `GET /appmodulecomponents?$select=objectid&$filter=_appmoduleidunique_value eq ${ID(2)} and componenttype eq 62`;
      const line = `${req.method} ${req.path}`;
      if (line === link) return json(200, { value: [], '@odata.nextLink': `${req.url}&$skiptoken=2` });
      if (line === `${link}&$skiptoken=2`) {
        if (firstTimes(shared, 'page2')) return odataError(503, '0x80040216', 'The service is temporarily unavailable.');
        const url = req.url.slice(0, -'&$skiptoken=2'.length);
        return base.answer({ ...req, url, path: req.path.slice(0, -'&$skiptoken=2'.length) }, shared);
      }
      return base.answer(req, shared);
    },
  },
  // The page as the second key names it differs from the first's, so which name decides the page depends on the order the records
  // are read in: the older route reads them in the folder's order and goes on; the engine refuses (engine/features/pages/ownership-records.js).
  'page-records-ambiguous': {
    setup: ({ runDir }) => { base.setup({ runDir }); writeReceipts(workspaceOf(runDir), 'page-records-ambiguous'); },
    argv: TEARDOWN,
    facts: DELETED,
    answer: pagesGone,
  },
  // Two receipts, each for a page of its own, past the bound on how many records one listing reads. The bound this machine uses
  // (host/node-command-run.js LOCAL_RECORD_LIMITS, 65,536) is far past any workspace, so the run lowers it to one before the entry
  // loads, as teardown-apply-page-readers.test.js does: the engine route runs the real composition (host/teardown-records.js) with
  // only that bound lowered. The older route reads every name the folder holds, whatever the bound.
  'page-records-overflow': {
    setup: ({ runDir }) => { base.setup({ runDir }); writeReceipts(workspaceOf(runDir), 'page-records-overflow'); },
    argv: TEARDOWN,
    facts: DELETED,
    answer: pagesGone,
    child: ({ plugin }) => {
      const run = require(plugin('scripts/host/node-command-run.js'));
      run.LOCAL_RECORD_LIMITS = Object.freeze({ ...run.LOCAL_RECORD_LIMITS, matches: 1 });
    },
  },
  // Both routes refuse a record they cannot parse before the app is deleted; they say it in other words.
  'page-record-not-json': {
    setup: ({ runDir }) => { base.setup({ runDir }); fs.mkdirSync(workspaceOf(runDir), { recursive: true }); fs.writeFileSync(path.join(workspaceOf(runDir), BROKEN_RECORD), NOT_JSON); },
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: BATCH, count: 0 }, { kind: 'stdout-json', match: { ok: false } }],
    answer: base.answer,
  },
  // The workspace's tombstone already lists another teardown, seen at the run's starting time, whose process id is in use (this
  // test's own process, which outlives both runs). Both routes delete the app and keep the snapshot; they say it in other words.
  'earlier-teardown-listed': {
    setup: ({ runDir }) => {
      base.setup({ runDir });
      const listed = tombstoneSnapshot(workspaceOf(runDir), { pid: process.pid, now: () => FIXED.time });
      if (!listed.ok) throw new Error(`earlier-teardown-listed: ${listed.reason}`);
    },
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: BATCH, count: 1 }, { kind: 'stdout-json', match: { ok: true, errors: [] } }],
    answer: base.answer,
  },
  // A run killed after it made its temporary workspace (lib/temp-workspace.js) left it, with its owner record, in the temp folder
  // this run uses: a process that makes one there with the run's own host name and ends at SIGKILL. The first workspace this run
  // makes sweeps it and says so on stderr. The killed process's id is written to the transcript (`leftover`) so the comparison
  // can name it as it names the run's own.
  'killed-run-workspace': {
    setup: base.setup,
    argv: TEARDOWN,
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: BATCH, count: 1 }, { kind: 'stdout-json', match: { ok: true, errors: [] } }, { kind: 'stderr', line: SWEPT }],
    answer: base.answer,
    child: ({ plugin, note }) => {
      const os = require('node:os');
      const { spawnSync } = require('node:child_process');
      const made = [
        `require('node:os').hostname = () => ${JSON.stringify(os.hostname())};`,
        `const dir = require(${JSON.stringify(plugin('scripts/lib/temp-workspace.js'))}).makeTempWorkspace('teardown-');`,
        "require('node:fs').writeFileSync(require('node:path').join(dir, 'page.json'), 'the page source');",
        "process.kill(process.pid, 'SIGKILL');",
      ].join('\n');
      const killed = spawnSync(process.execPath, ['-e', made], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      if (killed.status === 0 || String(killed.stderr || '').trim()) throw new Error(`killed-run-workspace: the process that leaves the workspace did not end at its kill (${killed.status}): ${killed.stderr}`);
      note({ ev: 'leftover', pid: killed.pid });
    },
  },
};

module.exports = { scenarios, API, PAGES, writeReceipts, BROKEN_RECORD, NOT_JSON };
