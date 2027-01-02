'use strict';
// Teardown scenarios the route oracle has not recorded, run on the engine route by teardown-socket-scenarios.test.js over
// helpers/teardown-socket-run.js. Each is a scenario in the route oracle's shape (fixtures/route-oracle/teardown/scenarios.js:
// `setup`, `answer`, `argv`, and the child's own `child` and `jump`), built on the recorded `no-debt` environment: its app, its
// answers and its state, with the one thing the scenario is about answered first.
//   hold-before-continuation  a reset publish answered 401, and while that answer is on its way another run's attempt starts
//                           holding one of its tables: what the publish sent again carries;
//   retry-after-long        a relationship DELETE throttled with Retry-After: 600 (the clock is moved past the wait, which is
//                           written down): the wait the route takes, then the DELETE again;
//   workflow-uncertain      a business rule whose state change an earlier run sent and never saw confirmed (a persisted
//                           `unconfirmed` workflow effect on the rule's row): the rule is deactivated and deleted, and the
//                           binding store is left as it was;
//   batch-throttled         the app and sitemap change set answered with its first operation 429 (Retry-After: 1), then whole:
//                           the change set is sent again after a wait, and the run goes on to its end (below);
//   batch-deadlock          the same change set answered with its first operation 500, a SQL deadlock, then whole: it is sent once and the
//                           teardown stops with the app kept;
//   paged-read-retry        the app's sitemap link read in two pages (`@odata.nextLink`), the second answered 503 once;
//   killed-run-workspace    a killed run's temporary workspace is in the temp folder: the run removes it and says so.
// Until the older apply route was removed, each ran on both routes and the two runs had to be the same; what the engine route
// did then is kept as each scenario's expected run (evals/model-apps/engine/recordings/teardown-socket/<name>.json).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { seedManagedDebt } = require('./managed-debt.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { FIXED } = require('./route-oracle-recorder.js');
const { workspaceParent } = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');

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

// Every set-up made repeatable: it runs in the test's process, where a binding store it seeds would otherwise take random tokens and
// the time it was written, so the starting state — and the run's expected workspace — would differ each time. Ids are a counter
// of their own and the clock is the recorder's fixed time, only while the set-up runs.
function fixedSetup(setup) {
  return (args) => {
    const uuid = crypto.randomUUID;
    const RealDate = Date;
    let n = 0;
    crypto.randomUUID = () => `5e7a0000-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}`;
    function SetupDate(...a) {
      if (!new.target) return new RealDate(FIXED.time).toString();
      return a.length ? new RealDate(...a) : new RealDate(FIXED.time);
    }
    SetupDate.prototype = RealDate.prototype;
    Object.setPrototypeOf(SetupDate, RealDate);
    SetupDate.now = () => FIXED.time;
    globalThis.Date = SetupDate;
    try { return setup(args); } finally { crypto.randomUUID = uuid; globalThis.Date = RealDate; }
  };
}

const RELATIONSHIP_DELETE = `DELETE /RelationshipDefinitions(${ID(31)})`;
const workspaceOf = (runDir) => path.join(runDir, 'app', '.maker-workspace');
// host/temp-workspace.js sweepWarning, for the one workspace killed-run-workspace leaves, as helpers/teardown-socket-run.js
// normalises it. The folder's name is the platform's (POSIX adds the user id), so it is computed here, not written down.
const SWEPT_PARENT = path.join('<run>', 'temp', path.basename(workspaceParent({ os: { tmpdir: () => '' } })));
const SWEPT = `⚠ removed 1 temporary workspace left in ${SWEPT_PARENT} by a run that is no longer running — it held page source and the environment's address: teardown-<leftover>-<random> (pid <leftover>)`;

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

// Each scenario's facts (teardown-socket-scenarios.test.js brokenFacts): the part a run must show for it to count as having done the
// scenario at all, before its whole run is held to the expected one.
const op = (method, address) => `${method} ${API}${address}`;
const PUBLISH = op('POST', '/PublishXml');
const BATCH = op('POST', '/$batch');
const RELATIONSHIP = op('DELETE', `/RelationshipDefinitions(${ID(31)})`);
const RESETS = (...tables) => `<importexportxml><entities>${tables.map((t) => `<entity>${t}</entity>`).join('')}</entities></importexportxml>`;

const scenarios = {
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
  'batch-throttled': {
    setup: base.setup,
    argv: TEARDOWN,
    // The app delete is a write of a bundle that answers typed outcomes, so the client sends it once (engine/transport/
    // answer-evidence.js writesOnce): only a whole request refused 429 by the service protection limits with a wait is sent again,
    // and an operation's 429 inside the change set is not that. The SDK reads the change set as rolled back (its app delete
    // reports "atomic delete of app … was rolled back"), and the teardown sends it again after 5 s (engine/teardown/busy.js).
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: BATCH, count: 2 }, { kind: 'waited', ms: 5000 }, { kind: 'stdout-json', match: { ok: true, errors: [] } }],
    jump: { atLeastMs: 5000 },
    answer: answering((line, req, shared) => (line === 'POST /$batch' && firstTimes(shared, 'batch') && (shared.jumping = true)
      ? refusedChangeSet(1, 429, { code: '0x80072321', message: 'Number of requests exceeded the limit.' }, ['Retry-After: 1']) : null)),
  },
  'batch-deadlock': {
    setup: base.setup,
    argv: TEARDOWN,
    // Sent once for the same reason: a typed bundle's write that lost a deadlock is not sent again by the client (the rule
    // sdk-resend-layers.test.js pins for this change set), and the SDK reports it rolled back.
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: BATCH, count: 1 }, { kind: 'stdout-json', match: { ok: false, deleted: {} } }],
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
  // A run killed after it made its temporary workspace (host/temp-workspace.js) left it, with its owner record, in the temp folder
  // this run uses: a process that makes one there with the run's own host name and ends at SIGKILL. The first workspace this run
  // makes sweeps it and says so on stderr. The killed process's id is written to the transcript (`leftover`) so the run's
  // normalisation can name it as it names the run's own.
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
        `const dir = require(${JSON.stringify(plugin('scripts/host/temp-workspace.js'))}).makeTempWorkspace('teardown-');`,
        "require('node:fs').writeFileSync(require('node:path').join(dir, 'page.json'), 'the page source');",
        "process.kill(process.pid, 'SIGKILL');",
      ].join('\n');
      const killed = spawnSync(process.execPath, ['-e', made], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      if (killed.status === 0 || String(killed.stderr || '').trim()) throw new Error(`killed-run-workspace: the process that leaves the workspace did not end at its kill (${killed.status}): ${killed.stderr}`);
      note({ ev: 'leftover', pid: killed.pid });
    },
  },
};
for (const scenario of Object.values(scenarios)) scenario.setup = fixedSetup(scenario.setup);

module.exports = { scenarios, API, ID, RULE, SWEPT_PARENT };
