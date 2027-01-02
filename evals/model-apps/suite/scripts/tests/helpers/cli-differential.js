'use strict';
// The command-line differential: records what the plugin's command lines do, as a maker or an agent can observe it, on two trees of this
// repository, and lists every difference that the approved-changes list (fixtures/approved-changes.json) does not explain.
//
// WHY. A change that is meant to keep the command line as it was ("KEEP") must show that it did: the same requests in the same order, the
// same output, the same exit codes and the same file effects. Unit tests pin decisions; this pins the whole observable run, so a resend
// added in a transport, a header dropped by a refactor or a file written one more time is found even when no test was written for it.
//
// HOW IT OBSERVES. Each scenario (SCENARIOS) runs in a fresh child process against the repository's stateful fake Dataverse over loopback
// TLS (helpers/memory-budget.js measure(): the same inputs, fake `az` and isolated workspace / home / temp folders). Two preloads watch the
// child and change nothing it does: helpers/cli-differential-preload.js writes a tape (the requests in the order the client dispatched
// them, their raw header blocks and body bytes, the random values and ids the process drew, the timers it asked for, the processes it
// started), and helpers/fs-effects-preload.js lists every file-system change it attempted (with the permission bits and the bytes of each
// write). The fake service reports every request that reached it; the two lists are reconciled, so a request that was sent but never
// arrived, or arrived but was never on the client's tape, is recorded too.
//
// WHAT IS RECORDED, per scenario:
//   exit      the exit code (and a run killed for taking too long, as a problem);
//   requests  every request in dispatch order: `METHOD /path?query` (with the host when it is not the environment), the raw header lines
//             in the order sent, the body (raw bytes; digested, the text kept when short), the status the client saw, how the exchange
//             ended, whether and how the service answered it, which scheduled fault answered it, and the waits armed since the request
//             before it (every timer, whatever its length and wherever it was armed, by the delay asked: retry jitter is seeded, so it
//             is compared). The order is compared everywhere, as dispatched: the fake answers one request at a time, in dispatch order,
//             once the process has done what it does in reply (answerSequencer), so reads sent side by side are followed up in the
//             same order on every run, however loaded the machine;
//   unmatched what the client sent that the service never received (a request the service received that is not on the client's tape is
//             a problem: nothing about it would be compared);
//   tokens    every call to the fake `az` (each token fetch names the generation it answered: the fake hands out a new token each time);
//   retries   after each faulted request, whether it was sent again, with which token, and after which waits;
//   spawns    every process started, with its arguments and how it ended;
//   waits     the waits armed after the last request;
//   stdout / stderr, line by line, raw (a carriage return is kept); bytes that are not UTF-8 are shown as hex;
//   fileOps   every file-system change attempted, in order, with its permission bits, the digest of the bytes written (through a
//             stream too) and its result;
//   files     every entry created, changed, removed or re-permissioned under the run's folder: its kind, mode and content digest;
//   problems  what makes the recording itself unusable (a scheduled fault that never fired, a run that was killed, a request off the tape).
//
// VOLATILE VALUES (VOLATILE below) are the only things replaced, each at a named position or as an exact match of a long value the run
// issued, and each only after it is validated (recomputed from its source, or a named elapsed time within the run's own duration): an id the
// process or the fake drew at random, a run's folder, a pid in a named file name or field, this machine's name in an owner stamp, Node's
// version in the telemetry mirror. Nothing is replaced by shape alone: a GUID or a digest that was not drawn during the run, an entity code,
// a line ending, a byte-order mark — all are compared as they are. cli-differential.test.js proves both halves, per rule.
//
// REFERENCE TREES are commits of this repository, never a folder outside it: the plugin folder (plugins/model-apps) of a commit is written
// out from git's object store byte for byte, so both sides of a comparison are read the same way whatever the checkout's settings. The
// harness (this file, the fake, the inputs) is always the current checkout's, so both trees run on the same fake. A scenario whose entry
// script a tree does not have is recorded as `absent`, not run.
//
// COMMANDS (from evals/model-apps/suite); exit code 0 PASS, 1 FAIL, 2 the comparison could not be made (an invalid list, a required
// scenario missing, a recording with a problem). A command that can pass prints one result line, RESULT: PASS, FAIL or PROBLEM, as
// its last word on the comparison — after every problem it found — and PASS only with exit code 0:
//   node scripts/tests/helpers/cli-differential.js diff --base <commit> [--head <commit>] [--scenarios a,b] [--jobs n] [--out <file>]
//       Records both commits and prints each difference the approved-changes list does not explain, and each entry that explains fewer
//       or more differences than it says. The entries applied are those in the head commit's list and not in the base commit's.
//   node scripts/tests/helpers/cli-differential.js compare <base.json> <head.json> [--approved <list.json>]
//       The same comparison of two recordings `record` wrote (no entries applied unless a list is given). Each must keep its texts, as
//       `record` without --digest and `check --out` keep them: a recording without them proves nothing, and the comparison fails. So
//       does a scenario that is neither the absence marker alone nor a run with every part the recorder writes, plain and marked.
//   node scripts/tests/helpers/cli-differential.js check [--baseline <name>|<file.json>] [--out <file>]
//       Records the baseline's commit again and compares it with the committed digests (fixtures/cli-baselines/<name>.json); --out keeps
//       the full recording, to `compare` a differing scenario with a full `record` of the same commit.
//   node scripts/tests/helpers/cli-differential.js record <commit> [--out <file>] [--digest]
//   node scripts/tests/helpers/cli-differential.js measure --trees <commit>,<commit> [--commands help,lint,dry,verify,download] [--runs 5]

// The fake service and the fake org draw their record ids with crypto.randomUUID, and take the function when they load
// (`const { randomUUID } = require('node:crypto')`). Wrapping it here, before the harness is loaded, lists every id the fakes drew, so
// the recorder renames exactly those (and the ids the recorded process drew) and compares every other GUID as it is.
const crypto = require('node:crypto');

const DRAWN_HERE = new Set();
{
  const realRandomUUID = crypto.randomUUID;
  crypto.randomUUID = function randomUUID(...args) {
    const id = realRandomUUID.apply(crypto, args);
    DRAWN_HERE.add(id.toLowerCase());
    return id;
  };
}
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { REPO_ROOT } = require('./plugin-root.js');
const { runFolderNormaliser } = require('./run-folder.js');

// A fake loaded before this file kept the unwrapped randomUUID, and the ids it draws would be compared as fixed values.
const FAKE_LOADED_FIRST = ['fake-lifecycle-org.js', 'fake-genpage-server.js', 'fake-lifecycle-metadata.js'].some((name) => Boolean(require.cache[path.join(__dirname, name)]));

const FORMAT = 6;
const FIXTURES = path.join(__dirname, '..', 'fixtures');
const APPROVED_FILE = path.join(FIXTURES, 'approved-changes.json');
const PINS_FILE = path.join(FIXTURES, 'approved-changes.pins.json');
const APPROVED_REPO_PATH = 'evals/model-apps/suite/scripts/tests/fixtures/approved-changes.json';
const PINS_REPO_PATH = 'evals/model-apps/suite/scripts/tests/fixtures/approved-changes.pins.json';
const BASELINES_DIR = path.join(FIXTURES, 'cli-baselines');
const BASELINES_REPO_PATH = 'evals/model-apps/suite/scripts/tests/fixtures/cli-baselines';
const FS_EFFECTS_PRELOAD = path.join(__dirname, 'fs-effects-preload.js');
const LOADED_MODULES_PRELOAD = path.join(__dirname, 'loaded-modules-preload.js');
const TAPE_PRELOAD = path.join(__dirname, 'cli-differential-preload.js');
const PROGRAM_FAULT_PRELOAD = path.join(__dirname, 'program-fault-preload.js');
const RECORDER_DIR = '.recorder';
const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
const ENVIRONMENT_HOST = 'contoso.crm.dynamics.com';
const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
const short = (data) => sha(data).slice(0, 16);
const SHOWN_BODY_CHARS = 600;
// The longest normalised text a recording keeps behind its digest, when it keeps them (record's `texts`).
const KEPT_TEXT_CHARS = 1024 * 1024;
// Origin marks, set only in a recording made with its texts (`diff`): a renaming of ids (renameScenario) may touch only what the
// RECORDER emitted, never text the command line wrote that merely looks like it. So beside its plain parts such a recording keeps the
// same parts made by a second normaliser that marks each span by where it came from: every ordinal name it gives (`<id 3>`, `<id 2
// source>`, `<record 1>`, `<text digest of document 4>`) as OPEN <name> CLOSE, every content digest it computes over a text it keeps
// as DIGEST_OPEN <16 hex of the marked text> '.' <16 hex of the plain text> DIGEST_CLOSE (the first names the kept text; the second is
// the digest the plain recording holds), and every digest it computes over what it does not keep — a binary digest (`bin:…`), an empty
// body, a text too long to keep — as OPAQUE_OPEN <digest> OPAQUE_CLOSE, compared as it is. Text between the marks is literal. The marks
// are Unicode private-use characters. The recorded shape (RECORDED_SHAPE, TEXT_MODES) refuses a plain part that holds one, and a marked
// part whose marks are not well formed spans, before anything is stripped; stripping them (stripMarks) must then give the plain parts
// exactly, which originEvidence checks before a recording's marks are trusted.
const ORIGIN_MARKS = Object.freeze({ open: '\uE000', close: '\uE001', digestOpen: '\uE002', digestClose: '\uE003', opaqueOpen: '\uE004', opaqueClose: '\uE005' });
const stripMarks = (text) => String(text).replace(/\uE002[0-9a-f]{16}\./g, '').replace(/[\uE000\uE001\uE003\uE004\uE005]/g, '');
// The labels of the ordinal names the recorder gives (makeNormaliser: `named`, the derived ids, the baseline digests).
const ORDINAL_LABELS = 'id nodash|id|ID|record|text digest of document|value digest of document';

// The memory harness (and the fake it starts) is loaded on first use, so the comparison and the list checks run without it.
const harness = () => require('./memory-budget.js');

// ---------------------------------------------------------------------------------------------------------------------------
// Scenarios. `command` is a memory-budget COMMANDS name or a command of the same shape ({ name, script, args(run), setup? }); `input` a
// memory-budget input; `faults` answers given in place of the fake's (FAULTS below); `entry` runs a command line as a maker types it with
// nothing to read on stdin and a minute to finish; `prepare(run)` puts what the command line needs to find into the run's folder before the run (a package, a settings file,
// a program on PATH), so it is no effect of the run; `fixedIds` derives the ids the command line draws from the scenario's seed (cli-differential-preload.js), for a
// command that prints or stores a value computed FROM an id it drew; `programFaults` makes named system programs fail in the measured run (program-fault-preload.js: the
// program is not started, and the call is answered as one that exited with a status or could not be started), to record what the command line does and says then. A command's `setup` can be a command line of its own, whose output is handed to `args(run, handed)`.

// Every command line of the plugin (plugins/model-apps/scripts/*.js): each is run with no arguments and with --help (`entry-<name>`,
// `help-<name>`), so a change to what a command line prints before it does anything is found. cli-differential.test.js fails when a
// script is missing here. None of them reaches the network when run like this: the harness's PATH holds only the fake `az`, so the two
// that start npm / npx (regenerate-verified-icons, launch-playwright-mcp) and the one that runs git (check-version) are refused at the
// start, and smoke-eval without --env prints its usage. Every TLS connection goes to the fake (memory-budget-preload.js).
const ENTRY_SCRIPTS = [
  'add-page-to-solution', 'ai-preflight', 'apps', 'build-model-app', 'capture-fixture', 'check-auth', 'check-griffel-styles', 'check-page-files',
  'check-version', 'configuration-recovery', 'connector', 'create-connection-reference', 'data-fix', 'dataverse-request', 'download-model-app',
  'feature-flags', 'generate-page-manifest', 'genpage-base', 'genpage-plan-provenance', 'genpage-shared-check', 'genpage-upload',
  'genpage-worker-output', 'genpage', 'get-lookup-metadata', 'launch-playwright-mcp', 'lint-app-spec', 'list-command-states', 'list-connections',
  'list-custom-apis', 'list-dataverse-operations', 'list-languages', 'list-tables', 'modelapps', 'plan-app-promotion', 'preview-app',
  'preview-form', 'promote-intent-pages', 'provision-entities', 'provision-solution', 'regenerate-verified-icons', 'resolve-interaction-mode',
  'smoke-eval', 'solution-settings', 'solutions', 'teardown-model-app', 'verify-model-app', 'write-app-spec-doc', 'write-page-plan',
];
const line = (name, script, args) => ({ name, script: `${script}.js`, args: () => args });
const RAW_READ = line('raw-read', 'dataverse-request', [ENVIRONMENT, 'GET', 'organizations?$select=name']);
const RAW_POST = line('raw-post', 'dataverse-request', [ENVIRONMENT, 'POST', 'contoso_projects', '--body', '{"contoso_name":"Kitchen"}']);
const teardown = (name, more) => ({ name, script: 'teardown-model-app.js', args: (run) => ['--env', ENVIRONMENT, '--spec', `@${path.join(run, 'app', 'app-spec.json')}`, '--workspace', path.join(run, 'workspace'), '--apply', ...more], setup: 'apply-input' });
const TEARDOWN_APPLY = teardown('teardown-apply', ['--allow-destructive']);
const TEARDOWN_REFUSED = teardown('teardown-refused', []);
const RETRY_NOW = { 'retry-after': '0' };
// The verify pass's read of the app's type-1 (entity) components, and not its type-62 read.
const COMPONENTS_TYPE_1 = /^\/api\/data\/v9\.\d\/appmodulecomponents\?.*componenttype%20eq%201$/;
const odataError = (code, message) => ({ error: { code, message } });
const json = { 'content-type': 'application/json' };
// Dataverse's answer when SQL Server chose the request's transaction as a deadlock victim (engine/transport/http-client.js).
const DEADLOCK = odataError('0x80044150', ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205');
// The customization lock: a publish that meets an import (or another publish) is refused with 0x80071151 (SolutionConcurrencyFailure).
// https://learn.microsoft.com/power-apps/developer/data-platform/reference/web-service-error-codes
const BUSY = odataError('0x80071151', 'Cannot start the requested operation [PublishXml] because there is another [Import] running at this moment. Use Solution History for more details.');
// A gateway's answer: HTML, not OData.
const GATEWAY_502 = '<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center></body></html>\r\n';
// Secret-shaped markers: synthetic values in the shapes a redaction must catch (a bearer JWT, a client secret, a SAS signature, a storage
// account key). None is a credential. The service answers them inside data and inside errors, so what the command line prints and keeps
// of each is recorded: a change to redaction shows as a changed line or file.
const MARKERS = [
  'Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.eyJjbGktZGlmZmVyZW50aWFsIjoibWFya2VyIn0.Y2xpLWRpZmZlcmVudGlhbC1tYXJrZXI',
  'client_secret=CliDifferentialMarker~0123456789abcdefABCDEF',
  'sig=CliDifferentialMarker%2B0123456789abcdef%3D',
  'AccountKey=Q2xpRGlmZmVyZW50aWFsTWFya2VyMDEyMzQ1Njc4OWFiY2RlZg==',
].join(' ');

// The collection read a download answers as two pages in `read-multipage` (download-column-paging.test.js reads the same one).
const COLUMN_COLLECTION = /\/Attributes\?\$select=LogicalName,Description,DisplayName,IsLogical,AttributeOf,AttributeTypeName$/;
const NEXT_PAGE = '&$skiptoken=cli-differential-page2';

// Fault schedules. A fault: { method?, path? (a RegExp on `/api/data/...?query`), token? (only a request carrying that token
// generation, counted from the measured run's first fetch), nth (the nth matching request, from 1), times (how many matching requests
// from the nth on it answers; default 1), min (how many of those must fire; default times), answer: { statusCode, headers, body } |
// { silent: true } (never answered: the client's own limit runs out) | transform(request, org) => answer | undefined, resend? (after it fires, answer only its resend next: answerSequencer) }. Every fault must fire `min` times, or the recording has a problem: a schedule that no
// longer meets its request proves nothing.
const fault = (method, pathPattern, answer, extra = {}) => ({ method, path: pathPattern, nth: 1, answer, ...extra });
// A collection read answered as two pages: the first row on the first page with a link to the second, then the rest. `second`
// (optional) is what the second page answers instead (a read cut off half way).
const pages = (pathPattern, second) => ({
  method: 'GET',
  times: 2,
  // The first page must be served; whether the command line asks for the second is what the scenario records (a tree that ignores
  // the next-page link sends one request fewer, which is a difference in its requests, not a broken schedule).
  min: 1,
  match: (subject) => pathPattern.test(subject) || (subject.endsWith(NEXT_PAGE) && pathPattern.test(subject.slice(0, -NEXT_PAGE.length))),
  transform: async (request, org) => {
    const isSecond = request.url.endsWith(NEXT_PAGE);
    if (isSecond && second) return second;
    const whole = await org.request(isSecond ? { ...request, url: request.url.slice(0, -NEXT_PAGE.length) } : request);
    const body = typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body;
    if (whole.statusCode !== 200 || !body || !Array.isArray(body.value) || body.value.length < 2) return undefined;
    return { statusCode: 200, headers: json, body: isSecond ? { value: body.value.slice(1) } : { value: body.value.slice(0, 1), '@odata.nextLink': `${request.url}${NEXT_PAGE}` } };
  },
});
// A verify's read of the app's role associations (engine/features/app/app-roles.js appRoleIdsFor) answered as two pages: every row the
// fake answers on the first, with a link to a second that holds none. A later page can only add roles the verify does not look up, and
// verify still reads it: an unread page could hold a row that fails the read. `verify-role-pages` records that it asks for both pages.
const ROLE_ASSOCIATION = /^\/api\/data\/v9\.\d\/appmodules\([^)]+\)\/appmoduleroles_association\?\$select=roleid$/;
const rolePages = {
  method: 'GET',
  times: 2,
  min: 1,
  match: (subject) => ROLE_ASSOCIATION.test(subject) || (subject.endsWith(NEXT_PAGE) && ROLE_ASSOCIATION.test(subject.slice(0, -NEXT_PAGE.length))),
  transform: async (request, org) => {
    if (request.url.endsWith(NEXT_PAGE)) return { statusCode: 200, headers: json, body: { value: [] } };
    const whole = await org.request(request);
    const body = typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body;
    if (whole.statusCode !== 200 || !body || !Array.isArray(body.value) || !body.value.length) return undefined;
    return { statusCode: 200, headers: json, body: { ...body, '@odata.nextLink': `${request.url}${NEXT_PAGE}` } };
  },
};
// The fake's own answer with every `description` text replaced by the markers.
const withMarkers = (pathPattern) => ({
  method: 'GET', path: pathPattern, nth: 1,
  transform: async (request, org) => {
    const whole = await org.request(request);
    const body = typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body;
    if (whole.statusCode !== 200 || !body || !Array.isArray(body.value) || !body.value.length) return undefined;
    return { statusCode: 200, headers: json, body: { ...body, value: body.value.map((row) => ({ ...row, description: MARKERS })) } };
  },
});

// THE DATA FIX (scripts/data-fix.js), end to end: every request of the scenario is answered by the fake of helpers/data-fix-org.js in place of the lifecycle fake — one per recording, kept for
// the set-up run and the measured one. Its rows are FIXED: a plan's digest is over the rows the plan read, so over rows drawn at random it would differ from run to run, and the apply that approves
// it — which is handed the plan's id and digest by the plan that ran before it — could not be compared. For the same reason the ids the command line draws are derived from the scenario's seed
// (`fixedIds`): the digest is over the plan, and the plan holds its own id.
const DATA_FIX_ROWS = ['aaaaaaa1-0000-4000-8000-000000000001', 'aaaaaaa2-0000-4000-8000-000000000002', 'aaaaaaa3-0000-4000-8000-000000000003'];
const dataFixSeed = () => ({
  tickets: DATA_FIX_ROWS.map((id, i) => [id, { contoso_ticketid: id, contoso_name: `Ticket ${i}`, contoso_note: `a note of ticket ${i}`, contoso_status: 'open', etag: `W/"${101 + i}"` }]),
  version: 100 + DATA_FIX_ROWS.length,
  identity: { UserId: '11111111-1111-4111-8111-111111111111', OrganizationId: '22222222-2222-4222-8222-222222222222', BusinessUnitId: '33333333-3333-4333-8333-333333333333' },
});
const dataFixOrgs = new WeakMap();
const DATA_FIX_ORG = {
  times: 1e9,
  min: 1,
  transform: (request, org) => {
    // Loaded here, after this file wrapped crypto.randomUUID: the ids the fake draws (a change set's boundary) are then known as drawn.
    if (!dataFixOrgs.has(org)) dataFixOrgs.set(org, require('./data-fix-org.js').createDataFixOrg({ seed: dataFixSeed() }));
    return dataFixOrgs.get(org).request(request);
  },
};
const dataFix = (verb, more) => (run, handed) => [verb, '--env', ENVIRONMENT, '--app-dir', path.join(run, 'app'), ...more(handed)];
const DATA_FIX_PLAN = { name: 'data-fix-plan', script: 'data-fix.js', args: dataFix('plan', () => ['--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', '{"contoso_note":"fixed"}', '--max-rows', '10']) };
// The apply approves the plan the set-up run made: its id and digest are in what that run printed.
const planned = (handed) => { const plan = JSON.parse(handed); return ['--plan-id', plan.planId, '--approve', plan.planDigest]; };
const DATA_FIX_APPLY = { name: 'data-fix-apply', script: 'data-fix.js', args: dataFix('apply', planned), setup: DATA_FIX_PLAN };
// AN APPLY RECORDED BEFORE THE BATCH JOURNAL EXISTED, resumed: the plan and the apply run as the set-up (the apply's set-up is the plan), then the folder is left as a release before the
// journal would have left a send whose end was not recorded — the send's result file stays, its result entry and the batch journal (which that release never wrote) are taken away — and
// the resume, which approves the plan the first set-up printed, is measured. The command line refuses it as it always did (DATA_FIX_OUTCOME_UNKNOWN): no journal is not evidence of one.
const DATA_FIX_RESUME_LEGACY = { name: 'data-fix-resume-legacy', script: 'data-fix.js', args: (run, handed, printed) => dataFix('resume', () => planned(printed[0]))(run), setup: DATA_FIX_APPLY };
function prepareLegacyResume(run) {
  const root = path.join(run, 'app', '.data-fix');
  for (const plan of fs.readdirSync(root)) {
    for (const name of ['batches-001-apply.jsonl', 'journal-002-apply-result.json']) fs.rmSync(path.join(root, plan, name), { force: true });
  }
}

// A SOLUTION IMPORT THAT PAC DOES (scripts/solution-settings.js import): the settings file has a feature the SDK does not apply (a non-empty Workflows list), which the SDK says before it sends
// anything, so the import is handed to pac — with a PRIVATE COPY of the settings, in a folder of the run's own that is locked down first (host/private-folder.js). No request is sent. `pac` is the
// fake program the harness's `az` is, put beside it and answering from the same configuration, so its call is listed with the token fetches (as `az solution import …`).
const IMPORT_SETTINGS = JSON.stringify({ EnvironmentVariables: [{ SchemaName: 'new_Secret', Value: 'synthetic-private-value', TypeId: 100000005 }], ConnectionReferences: [], Workflows: [{ WorkflowId: '1' }] });
const SOLUTION_IMPORT = {
  name: 'solution-import',
  script: 'solution-settings.js',
  args: (run) => ['import', '--env', ENVIRONMENT, '--package', path.join(run, 'app', 'solution.zip'), '--settings', path.join(run, 'app', 'settings.json')],
};
function prepareImport(run) {
  // What a package starts with (a zip's local file header signature), and no more: the fake stages whatever bytes it is sent.
  fs.writeFileSync(path.join(run, 'app', 'solution.zip'), Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(' a solution package')]));
  fs.writeFileSync(path.join(run, 'app', 'settings.json'), IMPORT_SETTINGS);
  const bin = path.join(run, 'az');
  const pac = require('./fake-pac.js').installFakePac(bin, { responses: [{ match: ['solution', 'import'], status: 0, stdout: 'Solution Imported successfully.\n' }] });
  // One configuration answers for both programs (FAKE_PAC_CONFIG names one file): pac's answers are added to az's.
  const azConfig = path.join(bin, 'az-config.json');
  const config = JSON.parse(fs.readFileSync(azConfig, 'utf8'));
  config.responses.push(...JSON.parse(fs.readFileSync(pac.configPath, 'utf8')).responses);
  fs.writeFileSync(azConfig, JSON.stringify(config));
}

// A PRIVATE FOLDER WHEN A SYSTEM PROGRAM REFUSES. A private folder is locked down by system programs (host/private-folder.js), and what the command line says when one of them fails is part
// of what a maker and an agent read. Two folders, which are locked down in two ways:
//   the folder of an import's private copy   is MADE by the lock-down (in place of the workspace maker's mkdtemp: the same name), and takes one call of icacls — where the release before
//                                            this made three: a reset, inheritance off, the grant. When the call fails the list is replaced whole by the one Windows PowerShell helper of
//                                            the process; and where the folder cannot be made private in the plugin's own temporary folder, the workspace's maker makes it in the
//                                            temporary folder itself, as it always did — so a fault names the folder in either place.
//   the folder of a data fix's plan          is MADE by the lock-down too, and goes the same way.
// Each scenario fails one program for that folder alone: `icacls` as exiting with status 5 or as a program that cannot be started, and — `NO_HELPER` — Windows PowerShell as a program that
// cannot be started, which is the machine the module's header states a limit for. A call BEFORE the failing one is answered as done without being run (`done`): run for real, that release left
// the folder — reset, its inheritance off, nothing granted — with a list that lets nobody in, this recorder included.
const PRIVATE_COPY_FOLDER = '[\\\\/]solution-settings-[^\\\\/]+$';
const PLAN_FOLDER = '[\\\\/]\\.data-fix[\\\\/][^\\\\/]+$';
const icaclsFails = (target, how) => ({ program: 'icacls.exe', target, ...how });
const NO_HELPER = { program: 'powershell.exe', script: '\\[Console\\]::In\\.ReadLine', missing: 'ENOENT' };
const done = (arg) => icaclsFails(PRIVATE_COPY_FOLDER, { arg, status: 0 });
const importWhen = (id, programFaults) => ({ id, command: { ...SOLUTION_IMPORT, name: id }, input: 'small', prepare: prepareImport, programFaults, privateFolder: true });
const planWhen = (id, programFaults) => ({ id, command: { ...DATA_FIX_PLAN, name: id }, input: 'small', faults: [DATA_FIX_ORG], fixedIds: true, programFaults, privateFolder: true });
const PRIVATE_FOLDER_FAULTS = [
  // The import: the release before fails at the call that is failed, and names it; since, the one call fails, the list cannot be replaced, and what is said keeps what icacls ended with.
  importWhen('import-private-reset', [icaclsFails(PRIVATE_COPY_FOLDER, { without: '/save', status: 5 }), NO_HELPER]),
  importWhen('import-private-inheritance', [icaclsFails(PRIVATE_COPY_FOLDER, { arg: '/inheritance:r', status: 5 }), done('/reset'), NO_HELPER]),
  importWhen('import-private-grant', [icaclsFails(PRIVATE_COPY_FOLDER, { arg: '/grant:r', status: 5 }), done('/reset'), done('/inheritance:r'), NO_HELPER]),
  importWhen('import-private-not-started', [icaclsFails(PRIVATE_COPY_FOLDER, { without: '/save', missing: 'ENOENT' }), NO_HELPER]),
  // The grant fails, the helper is there: the release before fails; since, the list is replaced whole and the import goes through.
  importWhen('import-private-recovers', [icaclsFails(PRIVATE_COPY_FOLDER, { arg: '/grant:r', status: 5 }), done('/reset'), done('/inheritance:r')]),
  // Nothing fails but Windows PowerShell, which this import does not start — the release before did not, and since, the folder is made by the lock-down in the plugin's own temporary folder,
  // where it holds only what that folder hands down and one call of icacls makes it the user's alone: the import goes through on both sides.
  importWhen('import-private-no-powershell', [NO_HELPER]),
  // The plan: the one call fails and the list cannot be replaced either — what icacls ended with is in what is said; with the helper there, the plan is made.
  planWhen('plan-private-refused', [icaclsFails(PLAN_FOLDER, { status: 5 }), NO_HELPER]),
  planWhen('plan-private-not-started', [icaclsFails(PLAN_FOLDER, { missing: 'ENOENT' }), NO_HELPER]),
  planWhen('plan-private-recovers', [icaclsFails(PLAN_FOLDER, { status: 5 })]),
];

// A service that echoes the bearer it was sent inside a SUCCESSFUL answer, in data the command line then quotes in what it prints: the
// credential of the request, without its scheme, so that the text holds the run's own token and nothing a shape would name.
const bearerOf = (request) => String(request.headers.authorization).replace(/^Bearer /, '');
// The same token as a service may spell it: folded onto lines every eight characters (the line break and space of a wrapped header),
// with its first character as a JSON escape, and its longest dot-separated part alone.
const SPELLINGS = [
  (bearer) => bearer.match(/.{1,8}/g).join('\r\n '),
  (bearer) => `\\u${bearer.charCodeAt(0).toString(16).padStart(4, '0')}${bearer.slice(1)}`,
  (bearer) => bearer.split('.').sort((a, b) => b.length - a.length)[0],
];
// The fake's own rows of a collection read, each `name` followed by the bearer as `spell(bearer, index)` writes it. A download lists
// the views it does not rebuild by these names, in its note on stderr and in its result.
const namesWithBearer = (pathPattern, spell) => ({
  method: 'GET', path: pathPattern, nth: 1, times: 50, min: 1,
  transform: async (request, org) => {
    const whole = await org.request(request);
    const body = typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body;
    if (whole.statusCode !== 200 || !body || !Array.isArray(body.value) || !body.value.length) return undefined;
    return { statusCode: 200, headers: json, body: { ...body, value: body.value.map((row, i) => (typeof row.name === 'string' ? { ...row, name: `${row.name} ${spell(bearerOf(request), i)}` } : row)) } };
  },
});
const VIEWS = /^\/api\/data\/v9\.\d\/savedqueries\?/;
// A download whose app is found by no unique name and by two apps of its display name, one of them with the bearer for a unique
// name: the refusal lists both unique names.
const APPS_BY_UNIQUE_NAME = /^\/api\/data\/v9\.\d\/appmodules\?.*uniquename%20eq/;
const APPS_BY_DISPLAY_NAME = /^\/api\/data\/v9\.\d\/appmodules\?.*filter=name%20eq/;
const twoAppsOfOneName = [
  fault('GET', APPS_BY_UNIQUE_NAME, { statusCode: 200, headers: json, body: { value: [] } }),
  { method: 'GET', path: APPS_BY_DISPLAY_NAME, nth: 1, transform: async (request) => ({ statusCode: 200, headers: json, body: { value: [
    { appmoduleid: '11111111-1111-4111-8111-111111111111', uniquename: bearerOf(request), name: 'contoso_memoryreview' },
    { appmoduleid: '22222222-2222-4222-8222-222222222222', uniquename: 'contoso_other', name: 'contoso_memoryreview' },
  ] } }) },
];
// A download whose app is found by its display name alone, under a unique name that holds the bearer in another spelling (its
// URL-safe base64, which reads as a name): the read is refused for the app the command opened it for and names the app it found, and
// the command opens the read again for THAT name. Which requests the second read makes is what the scenario records: here the name
// is USED to choose a request, not only printed, so a stand-in in it would send the command elsewhere. Each answer must be given
// once; whether the command asks a second time is what is recorded (a tree that does not open the read again asks once: a difference
// in its requests, not a broken schedule).
const oneAppNamedByBearer = [
  { ...fault('GET', APPS_BY_UNIQUE_NAME, { statusCode: 200, headers: json, body: { value: [] } }), times: 2, min: 1 },
  { method: 'GET', path: APPS_BY_DISPLAY_NAME, nth: 1, times: 2, min: 1, transform: async (request, org) => {
    const whole = await org.request({ ...request, url: request.url.replace('filter=name%20eq', 'filter=uniquename%20eq') });
    const body = typeof whole.body === 'string' ? JSON.parse(whole.body) : whole.body;
    if (whole.statusCode !== 200 || !body || !Array.isArray(body.value) || body.value.length !== 1) return undefined;
    return { statusCode: 200, headers: json, body: { value: [{ ...body.value[0], uniquename: `contoso_${Buffer.from(bearerOf(request), 'utf8').toString('base64url')}` }] } };
  } },
];
// A teardown plan whose page manifest (a web resource: base64 of JSON, engine/features/pages/manifest.js) names one page, by a name
// that holds the bearer: the plan quotes the name in the page step's line. (It quotes it in the step's error too, when the page
// cannot be looked up; that text also quotes the URL of the failed read, so it is not a scenario here — the output rule leaves a
// quoted URL's query out, an approved change, and the scenario could not compare equal with a tree from before it.
// scripts/tests/cli/bearer-echo-stand-in.test.js records that run itself.)
const PAGE_MANIFEST = /^\/api\/data\/v9\.\d\/webresourceset\?\$select=content/;
const manifestWithBearer = {
  method: 'GET', path: PAGE_MANIFEST, nth: 1,
  transform: async (request) => ({ statusCode: 200, headers: json, body: { value: [{
    content: Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'echo', name: `Echo ${bearerOf(request)}`, pageId: '33333333-3333-4333-8333-333333333333' }] }), 'utf8').toString('base64'),
  }] } }),
};

const ENTRY_SCENARIOS = ENTRY_SCRIPTS.flatMap((name) => [
  { id: `entry-${name}`, command: line(`entry-${name}`, name, []), input: 'small', entry: true },
  { id: `help-${name}`, command: line(`help-${name}`, name, ['--help']), input: 'small', entry: true },
]);
const SCENARIOS = [
  ...ENTRY_SCENARIOS,
  { id: 'describe', command: line('describe', 'modelapps', ['--describe']), input: 'small', entry: true },
  { id: 'lint-structural', command: 'lint', input: 'small' },
  { id: 'lint-default', command: 'lintdef', input: 'persona' },
  { id: 'preview', command: 'preview', input: 'pages3' },
  { id: 'plan-dry', command: 'dry', input: 'persona' },
  { id: 'plan-live', command: 'live', input: 'small' },
  { id: 'apply-cold', command: 'cold', input: 'persona' },
  { id: 'apply-pages', command: 'cold', input: 'pages3' },
  { id: 'apply-again', command: 'again', input: 'small' },
  { id: 'apply-changed-only', command: 'noop', input: 'small' },
  { id: 'verify', command: 'verify', input: 'small' },
  { id: 'download', command: 'download', input: 'small' },
  { id: 'read-multipage', command: 'download', input: 'small', faults: [pages(COLUMN_COLLECTION)] },
  { id: 'read-interrupted', command: 'download', input: 'small', faults: [pages(COLUMN_COLLECTION, { statusCode: 403, headers: json, body: odataError('0x80040220', 'Principal user is missing prvReadAttribute privilege.') })] },
  { id: 'verify-role-pages', command: 'verify', input: 'persona', faults: [rolePages] },
  { id: 'teardown-plan', command: 'tdplan', input: 'small' },
  { id: 'teardown-apply', command: TEARDOWN_APPLY, input: 'small' },
  { id: 'teardown-refused', command: TEARDOWN_REFUSED, input: 'small' },
  { id: 'data-fix-plan', command: DATA_FIX_PLAN, input: 'small', faults: [DATA_FIX_ORG], fixedIds: true, privateFolder: true },
  { id: 'data-fix-apply', command: DATA_FIX_APPLY, input: 'small', faults: [DATA_FIX_ORG], fixedIds: true, privateFolder: true },
  // The same apply on a clock that moves at every read (`tickingClock`): one more read of the clock, anywhere in the run, is a time written differently.
  { id: 'data-fix-apply-ticking', command: { ...DATA_FIX_APPLY, name: 'data-fix-apply-ticking' }, input: 'small', faults: [DATA_FIX_ORG], fixedIds: true, privateFolder: true, tickingClock: true },
  { id: 'data-fix-resume-legacy', command: DATA_FIX_RESUME_LEGACY, input: 'small', faults: [DATA_FIX_ORG], fixedIds: true, privateFolder: true, prepare: prepareLegacyResume },
  { id: 'solution-import', command: SOLUTION_IMPORT, input: 'small', prepare: prepareImport, privateFolder: true },
  ...PRIVATE_FOLDER_FAULTS,
  { id: 'raw-read', command: RAW_READ, input: 'small' },
  { id: 'raw-read-401', command: RAW_READ, input: 'small', faults: [fault('GET', null, { statusCode: 401, headers: json, body: odataError('0x80072560', 'Unauthorized') }, { token: 1 })] },
  { id: 'raw-read-429', command: RAW_READ, input: 'small', faults: [fault('GET', null, { statusCode: 429, headers: { ...json, ...RETRY_NOW }, body: odataError('0x80072322', 'Too many requests') })] },
  { id: 'raw-read-500', command: RAW_READ, input: 'small', faults: [fault('GET', null, { statusCode: 500, headers: json, body: odataError('0x80040216', 'An unexpected error occurred.') })] },
  { id: 'raw-read-502', command: RAW_READ, input: 'small', faults: [fault('GET', null, { statusCode: 502, headers: { 'content-type': 'text/html' }, body: GATEWAY_502 })] },
  { id: 'raw-read-503', command: RAW_READ, input: 'small', faults: [fault('GET', null, { statusCode: 503, headers: RETRY_NOW, body: '' })] },
  { id: 'raw-post-500', command: RAW_POST, input: 'small', faults: [fault('POST', null, { statusCode: 500, headers: json, body: odataError('0x80040216', 'An unexpected error occurred.') })] },
  // The verify pass reads side by side (engine/verify/check-plan.js, VERIFY_CONCURRENCY), so each fault below targets ONE read: the 401 the
  // pass's last read (its site map), and once a read the pass sends while sibling reads are open (its app-module lookup), so the token
  // refresh happens with other requests in flight; the 429s the type-1 component read alone (the pattern once matched the type-62 read too).
  // `resend: true`: after the fault, the recorder answers only the faulted request's resend (answerSequencer), so the sibling reads are
  // answered after it on every run and which token each carries is the command's doing, not the scheduler's.
  { id: 'verify-401', command: 'verify', input: 'small', faults: [fault('GET', /^\/api\/data\/v9\.\d\/sitemaps\?/, { statusCode: 401, headers: json, body: odataError('0x80072560', 'Unauthorized') }, { token: 1, resend: true })] },
  { id: 'verify-401-in-flight', command: 'verify', input: 'small', faults: [fault('GET', /^\/api\/data\/v9\.\d\/appmodules\?/, { statusCode: 401, headers: json, body: odataError('0x80072560', 'Unauthorized') }, { token: 1, resend: true })] },
  { id: 'verify-429', command: 'verify', input: 'small', faults: [fault('GET', COMPONENTS_TYPE_1, { statusCode: 429, headers: { ...json, ...RETRY_NOW }, body: odataError('0x80072322', 'Too many requests') }, { resend: true })] },
  // A positive Retry-After, longer than the engine client's first backoff (engine/transport/http-client.js throttleBackoffMs: 1 s and up
  // to 25% more), so the wait recorded with the faulted attempt (`timeout 3000`) is the service's ask honoured, not the client's own backoff.
  // (The raw request command, scripts/host/dataverse-auth.js, backs off a fixed 2 s per attempt and reads no Retry-After: raw-read-429.)
  { id: 'verify-429-delay', command: 'verify', input: 'small', faults: [fault('GET', COMPONENTS_TYPE_1, { statusCode: 429, headers: { ...json, 'retry-after': '3' }, body: odataError('0x80072322', 'Too many requests') }, { resend: true })] },
  { id: 'verify-503', command: 'verify', input: 'small', faults: [fault('GET', /^\/api\/data\/v9\.\d\/sitemaps\?/, { statusCode: 503, headers: RETRY_NOW, body: '' }, { resend: true })] },
  { id: 'apply-write-429', command: 'cold', input: 'small', faults: [fault('POST', null, { statusCode: 429, headers: { ...json, ...RETRY_NOW }, body: odataError('0x80072322', 'Too many requests') })] },
  { id: 'apply-write-503', command: 'cold', input: 'small', faults: [fault('POST', null, { statusCode: 503, headers: RETRY_NOW, body: '' })] },
  { id: 'apply-write-deadlock', command: 'cold', input: 'small', faults: [{ ...fault('POST', null, { statusCode: 500, headers: json, body: DEADLOCK }), nth: 2 }] },
  { id: 'publish-busy', command: 'cold', input: 'small', faults: [fault('POST', /^\/api\/data\/v9\.\d\/PublishXml$/, { statusCode: 429, headers: json, body: BUSY })] },
  { id: 'markers-success', command: RAW_READ, input: 'small', faults: [fault('GET', null, { statusCode: 200, headers: json, body: { value: [{ name: MARKERS }] } })] },
  { id: 'markers-error', command: RAW_READ, input: 'small', faults: [fault('GET', null, { statusCode: 400, headers: json, body: odataError('0x80040203', `Invalid argument: ${MARKERS}`) })] },
  { id: 'markers-apply-error', command: 'cold', input: 'small', faults: [fault('POST', null, { statusCode: 400, headers: json, body: odataError('0x80040203', `Invalid argument: ${MARKERS}`) })] },
  { id: 'markers-download', command: 'download', input: 'small', faults: [withMarkers(/^\/api\/data\/v9\.\d\/appmodules\?/)] },
  // The service echoes the bearer it was sent inside a successful answer, in data a download or a teardown plan quotes: what stands in
  // for it in a warning, a result, a refusal and a plan line is recorded — whole, and spelled another way.
  { id: 'bearer-echo-download-warning', command: 'download', input: 'small', faults: [namesWithBearer(VIEWS, (bearer) => bearer)] },
  { id: 'bearer-echo-download-spelled', command: 'download', input: 'small', faults: [namesWithBearer(VIEWS, (bearer, i) => SPELLINGS[i % SPELLINGS.length](bearer))] },
  { id: 'bearer-echo-download-error', command: 'download', input: 'small', faults: twoAppsOfOneName },
  { id: 'bearer-echo-teardown-plan', command: 'tdplan', input: 'small', faults: [manifestWithBearer] },
  { id: 'bearer-echo-download-retry', command: 'download', input: 'small', faults: oneAppNamedByBearer },
  // The service echoes the credential it was sent in its refusal, as some proxies do: whether the command line prints it is recorded.
  { id: 'markers-auth-echo', command: RAW_READ, input: 'small', faults: [{ method: 'GET', nth: 1, token: 1, transform: async (request) => ({ statusCode: 401, headers: json, body: odataError('0x80072560', `Rejected credential: ${request.headers.authorization}`) }) }] },
];

// What no scenario covers yet. The unit that changes one of these paths adds its scenario first, in its own commit, so the
// comparison of that unit has a recording to compare (plugins/model-apps/AGENTS.md "Command-line differential").
const NOT_COVERED = [
  'a connection reset, or an answer whose body is cut off, in the middle of a request',
  'a command line killed in the middle of a write and run again',
  'the genpage page-turn workflow (genpage.js and its workers) end to end',
  'the data-fix workflow (data-fix.js) beyond a plan, the apply that approves it, the same apply on a ticking clock and the resume of an apply recorded before the batch journal (data-fix-plan, data-fix-apply, data-fix-apply-ticking, data-fix-resume-legacy): a resume after a journal, revert, a refused or lost batch',
  'the solution settings workflow (solution-settings.js) beyond an import that pac does (solution-import): the template, an import the SDK does',
  'the publish workflow beyond one refused PublishXml (publish-busy)',
];

// ---------------------------------------------------------------------------------------------------------------------------
// Volatile values. Applied in this order to every text recorded (a request line, header and body, an output line, a file's path and
// content, a token call, a process's arguments). Each rule replaces a value only
//   (a) at a NAMED position (`where`: a JSON field, a file-name pattern of one named artifact, a stack frame), or
//   (b) as an EXACT match of a value this run issued that is long enough not to collide with ordinary text (`where` says the minimum),
// and only after the value is validated (`check`): a derived value is recomputed from its source. No time is replaced: the recorded
// process and its children read the recorder's clock (cli-differential-clock.js), so a time is the same in every run of a tree and is
// compared as it is — one second off is a difference. Nothing is replaced by shape alone, and no short value (a 3- or 4-character random
// draw, a pid, a port, a user or host name) is searched for anywhere: the random draws are made deterministic by the preload instead,
// and the rest have named positions.
// A value is renamed by the order it first appears in the scenario (`<id 3>`), so the same value keeps one name and a value used in
// another place shows as a difference. Each recording counts the replacements per rule (volatileHits), and cli-differential.test.js
// fails when a rule is never applied in a committed baseline of its platform, and proves on a counterexample per rule that a value it
// must not replace is compared.
const VOLATILE = [
  { id: 'plugin', why: 'the reference tree is written out under the temporary folder: its path is <PLUGIN>', where: 'anywhere, exact', check: 'the folder this recording wrote the tree to, in each spelling (run-folder.js); a path of tens of characters' },
  { id: 'node', why: 'the Node executable that runs the scenario, which the command line starts again by its path, is <NODE>', where: 'anywhere, exact', check: 'process.execPath in each spelling' },
  { id: 'run', why: 'each run has its own folder (workspace, home, temp): its path is <RUN>; the POSIX `-<uid>` suffix of the plugin temp folder is kept and compared', where: 'anywhere, exact', check: 'the folder the harness made for this run, in each spelling' },
  { id: 'mkdtemp', why: 'a folder fs.mkdtemp made ends in 6 random characters: each name fs-effects-preload.js saw made (in the set-up runs too) is <mkdtemp N> / <setup mkdtemp N>', where: 'anywhere, exact, between non-alphanumerics', check: 'the basename of a folder this run made with fs.mkdtemp, of at least 10 characters (the prefix and the 6 random ones)' },
  { id: 'ownership-record-name', why: 'a page-ownership record is named by a hash over the random page id: the 64 hex digits are <record N>; the record\'s content is compared', where: 'the hash in `page-ownership.<created|teardown|pending>.<64 hex>.json`', check: 'recomputed (ownershipRecordName, the recipe of engine/features/pages/ownership-records.js) from a record the run wrote or holds, of the same kind' },
  { id: 'baseline-digest', why: 'a download keeps digests of records that hold random ids; the records are compared themselves', where: 'the value of a "baselineRawDigest" / "baselineCanonicalDigest" field of one JSON object: <text digest of document N> / <value digest of document N>', check: 'the raw one is recomputed (the SDK\'s text recipe) from a document the run wrote or holds, which it names; the canonical one must be THAT document\'s value digest (the SDK\'s canonical recipe)' },
  { id: 'token', why: 'the fake az hands out a new token at each fetch: it is <token gN> counted from the measured run\'s first fetch, or <setup token gN>, so a resend with a refreshed token reads differently from one with the old token', where: 'the whole synthetic token, 103 characters or more, between non-alphanumerics', check: 'the fake\'s exact shape `memory-budget-fake-token-g<n>-` + its fixed 64-digit tail, and a generation the fake issued in this run (1 … the number of fetches)' },
  { id: 'encoded-content', why: 'a web resource\'s "content" is base64 of a text that holds a drawn id (the page manifest): it is compared as that text, normalised', where: 'the value of a JSON "content" field', check: 'it decodes to UTF-8 that encodes back to the same base64 and holds a drawn id; any other "content" is compared byte for byte' },
  { id: 'id-keyed-order', why: 'a JSON object whose members are all keyed by drawn ids (page-published.*.json) is written in the order of the random ids: its members are compared in the order of their values', where: 'a JSON document\'s object whose every key is a drawn id', check: 'the document re-serialises to itself (compact or two-space), so its formatting is still compared' },
  { id: 'id', why: 'record ids are random: each GUID crypto.randomUUID returned in the recorded process, its set-up runs, or the fake service, and each version-4 id the SDK made of 16 drawn bytes, is <id N> (<ID N> in capitals, `nodash` without hyphens)', where: 'anywhere, exact: 36 characters, or 32 hex digits without the hyphens', check: 'drawn in this run (listed by the tape or by the recorder\'s own randomUUID); a GUID nobody drew is compared' },
  { id: 'sdk-derived-id', why: 'the bundled maker SDK derives a page\'s file row ids and a turn\'s message ids from the page / turn id: such an id is <id N source>, <id N user> …, named after the id it came from', where: 'anywhere, exact: 36 characters', check: 'recomputed (sdkDerivedIds) from an id the recorded process drew' },
  { id: 'pid', why: 'the process id of the recorded run (<pid>) or of a set-up run (<setup pid>)', where: 'a "pid" field, and the pid in the temporary and lock file names of PID_POSITIONS', check: 'the run\'s pid or a set-up run\'s pid, whole (a dot, a dash or a field on both sides)' },
  { id: 'host', why: 'the owner stamp of a temporary folder names this machine (scripts/host/process-owner.js)', where: 'the value of a "host" field', check: 'equals os.hostname()' },
  { id: 'machine-hash', why: 'a run\'s hold on the temporary folder names this machine by a hash (scripts/host/temp-workspace.js machineOf)', where: 'the 8 hex digits of `.hold-<8 hex>-<pid>-<6 hex>`', check: 'equals the first 8 hex digits of sha256(os.hostname())' },
  { id: 'user-sid', platforms: ['win32'], why: 'the command line restricts its temporary folder to the user by that user\'s security id (icacls /grant:r *<sid>:…)', where: 'the sid of an icacls grant, `*<sid>:`', check: 'equals the sid `whoami /user` answers' },
  { id: 'boot-start', platforms: ['linux'], why: 'an owner stamp\'s `start` is the boot id and the process\'s start time in clock ticks (scripts/host/process-owner.js)', where: 'the value of a "start" field, `<boot id>:<ticks>`', check: 'the boot id equals /proc/sys/kernel/random/boot_id, and the ticks are those a recorded process listed for itself (the preload\'s `proc` line, from /proc/self/stat): <start ticks> the measured run\'s, <setup start ticks> a set-up run\'s' },
  { id: 'duration', why: 'elapsed time in the local telemetry mirror', where: 'the value of a "durationMs" field', check: 'a number no larger than the scenario\'s time window' },
  { id: 'node-version', why: 'Node\'s version, which the telemetry mirror ("nodeVersion": the major only) and a crash footer (`Node.js v22.1.0`) name', where: 'the value of a "nodeVersion" field; a whole `Node.js v<x.y.z>` line', check: 'equals process.version or its major (`v22`)' },
  { id: 'os-release', why: 'the operating system\'s release, which the telemetry mirror names', where: 'the value of an "osVersion" field', check: 'equals os.release()' },
  { id: 'node-internal-frame', why: 'a stack frame inside Node itself moves with each Node release, and so do its function\'s name and how many of them follow the plugin\'s frames', where: 'a stack frame line whose location is `node:internal/…:<line>:<col>`; a run of them is one line `at <node internals>`', check: 'the location starts with node:internal/; the plugin\'s frames and where the run of Node frames sits among them are compared' },
];
const VOLATILE_IDS = VOLATILE.map((rule) => rule.id);

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// No hex boundary around a GUID: in a URL it follows `%20` (`eq%2004a92a2e-…`), whose `0` is hex. The dashes fix where a GUID starts,
// and only a GUID that is one of the drawn ids is renamed, so a hex neighbour cannot make a wrong match count.
const GUID = /[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}/g;
// A drawn id without its hyphens has no dash to anchor it: every 32-character window of a run of hex is looked up.
const HEX_RUN = /[0-9A-Fa-f]{32,}/g;

const MIB = 1024 * 1024;
// memory-budget.js measure({ tokenGenerations }): `memory-budget-fake-token-g<n>-` and this fixed tail, the whole value.
const TOKEN_TAIL = '0123456789abcdef'.repeat(4);
const TOKEN_IN_TEXT = new RegExp(`(?<![0-9A-Za-z-])memory-budget-fake-token-g([1-9]\\d*)-${TOKEN_TAIL}(?![0-9A-Za-z])`, 'g');
const NODE_INTERNAL_FRAME = /(node:internal\/[\w/.-]+):\d+:\d+/g;
// The function a frame inside Node names is Node's own and is renamed between releases, e.g. Node 22 and Node 26 print one frame as
//     at Function._load (node:internal/modules/cjs/loader:1104:12)
//     at Module._load (node:internal/modules/cjs/loader:1307:12)
// so in a frame whose location is node:internal the function is <node function>; a frame in the plugin keeps its name.
const NODE_INTERNAL_FRAME_FUNCTION = /(\bat )[^\s(][^(\n]*? \((node:internal\/)/g;
// Node 20 and Node 22 also print a different number of its own frames under the plugin's last one, e.g. for one crash
//     at <node function> (node:internal/modules/cjs/loader:<line>:<col>)
//     at <node function> (node:internal/modules/run_main:<line>:<col>) {        (Node 22: two frames)
//     at node:internal/main/run_main_module:<line>:<col> {                       (Node 20: one more, unnamed)
// so a run of consecutive Node frames, after the two rules above, is one line `at <node internals>`, keeping the brace that opens
// the error's own fields and the line's CR. The plugin's frames, and where a run of Node frames sits among them, are compared.
const NODE_INTERNAL_FRAME_LINE = /^([ \t]*)at (?:<node function> \()?node:internal\/[\w/.-]+:<line>:<col>\)?( \{)?(\r?)$/;
function collapseNodeFrames(text) {
  if (!text.includes('node:internal/')) return text;
  const out = [];
  let inRun = false; // the last line out is a collapsed run that has not been closed by a brace
  for (const line of text.split('\n')) {
    const m = NODE_INTERNAL_FRAME_LINE.exec(line);
    if (!m) { out.push(line); inRun = false; continue; }
    const collapsed = `${m[1]}at <node internals>${m[2] || ''}${m[3]}`;
    if (inRun) out[out.length - 1] = collapsed;
    else out.push(collapsed);
    inRun = !m[2];
  }
  return out.join('\n');
}
const BASELINE_DIGEST_FIELD = /("baseline(?:Raw|Canonical)Digest"\s*:\s*")(sha256:[0-9a-f]{64})(")/g;
const DURATION_FIELD = /("durationMs"\s*:\s*)(\d+(?:\.\d+)?)(?![0-9.])/g;
const NODE_VERSION_FIELD = /("nodeVersion"\s*:\s*")(v\d+(?:\.\d+){0,2})(")/g;
// The footer Node prints under an uncaught error: a line of its own, `Node.js v22.11.0`.
const NODE_VERSION_FOOTER = /^(Node\.js )(v\d+\.\d+\.\d+)(\r?)$/gm;
const OS_VERSION_FIELD = /("osVersion"\s*:\s*")([^"\\]+)(")/g;
// A member named by a GUID: the cheap test before a text is parsed for id-keyed-order.
const ID_KEY = /"[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}"\s*:/;
// page-ownership.<created|teardown|pending>.<sha256 of JSON [fingerprint, app, key, pageId, …]>.json (engine/features/pages/ownership-records.js)
const OWNERSHIP_RECORD_NAME = /(page-ownership\.)(created|teardown|pending)\.([0-9a-f]{64})(\.json)/g;
// The positions a pid has in what the command line writes, each `(before)PID(after)`, with the product code that makes it:
const PID_POSITIONS = [
  // owner stamps and teardown records (scripts/host/process-owner.js): {"v":1,"pid":4242,…}
  ['("pid"\\s*:\\s*)', '(?![0-9])'],
  // the region cache's temporary file, `${file}.tmp.${pid}.${seq}`
  ['(\\.tmp\\.)', '(\\.\\d+)(?![0-9])'],
  // a temporary file beside its target: `.${base}.${pid}.${8 hex}.tmp` (safe-fs, page-manifest-node, page-tree-swap),
  // `${target}.${pid}.${Date.now()}.${base 36}.tmp` (apply snapshots, records, receipts), `${file}.${pid}.${base 36}.tmp`
  // (temp-workspace), `${spec}.${pid}.promote.tmp`. The dot before the pid stops a longer number ending in it from matching.
  ['(\\.)', '(\\.(?:1\\d{12}\\.)?[0-9a-z]+\\.tmp)(?![0-9A-Za-z])'],
  // the folder access list read back on Windows, `power-platform-skills-acl-${pid}-${12 hex}.txt`
  ['(power-platform-skills-acl-)', '(-[0-9a-f]{12}\\.txt)'],
  // a folder moved aside before it is removed, `${target}.cleared-${pid}-${base 36}`
  ['(\\.cleared-)', '(-[0-9a-z]+)'],
  // a snapshot's and an owner record's id, the JSON string `"${pid}.${Date.now()}.${base 36}"`
  ['(")', '(\\.1\\d{12}\\.[0-9a-z]+")'],
  // the access-list probe files, `access-list-${pid}-${n}.tmp`, `access-list-probe-${pid}-${n}.tmp`
  ['(access-list(?:-probe)?-)', '(-\\d+\\.tmp)'],
  // a workspace in the plugin's temporary folder, `power-platform-skills-model-apps[-<uid>]/${prefix}${pid}-${6 mkdtemp characters}`,
  // and the `${prefix}${pid}-` mkdtemp is given (scripts/host/temp-workspace.js makeTempWorkspace; the prefix ends in a hyphen, e.g.
  // `model-app-storage-`). The separator is `/`, `\` or the `\\` of a JSON string.
  ['(power-platform-skills-model-apps(?:-\\d+)?(?:/|\\\\{1,2})[a-z][a-z0-9-]*?-)', '(-)'],
  // a run's hold on the temporary folder, `.hold-${machine}-${pid}-${6 hex}` (scripts/host/temp-workspace.js)
  ['(\\.hold-[0-9a-f]{8}-)', '(-[0-9a-f]{6})(?![0-9A-Za-z])'],
];

/**
 * The ids the bundled maker SDK (scripts/vendor/cds-maker-sdk.core.cjs) derives from an id it was given, by drawn id:
 *   file row   the page id's 32 hex digits XOR a fixed mask per file (page.tsx, page.compiled, config.json, firstPrompt.json), then
 *              version 4 / variant 10 set — so a re-sent create meets the same rows;
 *   message    the turn id XOR a fixed mask, the same way, and its last 12 digits taken mod 2^47 (+1 for the agent's message).
 * These are pure functions of a drawn id, so naming them after it keeps the relation compared: a file row derived from ANOTHER page's id
 * reads differently. The masks are the SDK's own constants; an SDK that changes them changes the ids it sends, which is a difference.
 */
const SDK_FILE_MASKS = { source: '6f1c2a4e9b3d47a1b85c0e2f7d914a63', output: 'a8e53d17c2f64b09a1d7e4b8c3f2069d', config: '3b97f0c64e2a4d8f95b1c7a0e6d3f814', prompt: 'd24e8b51f7a34c6e8b09d5f1a2c7e3b6' };
const SDK_TURN_MASK = '9c3e7a15d2b84f6e8a01c5d7b3f9e240';
function sdkDerivedIds(ids) {
  const xor = (id, mask) => {
    const hex = id.replace(/-/g, '');
    const nibbles = [];
    for (let i = 0; i < 32; i += 1) nibbles.push(parseInt(hex[i], 16) ^ parseInt(mask[i], 16));
    nibbles[12] = 4;
    nibbles[16] = (nibbles[16] & 3) | 8;
    const h = nibbles.map((n) => n.toString(16)).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
  const derived = new Map();
  for (const id of ids) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) continue;
    for (const [kind, mask] of Object.entries(SDK_FILE_MASKS)) derived.set(xor(id, mask), { parent: id, kind });
    const turn = xor(id, SDK_TURN_MASK);
    for (const [kind, add] of [['user', 0], ['agent', 1]]) {
      const tail = ((parseInt(turn.slice(24), 16) % 2 ** 47) + add).toString(16).padStart(12, '0');
      derived.set(`${turn.slice(0, 24)}${tail}`, { parent: id, kind });
    }
  }
  for (const id of ids) derived.delete(id);
  return derived;
}

// The name a page-ownership record is stored under (engine/features/pages/ownership-records.js recordName): its kind and the sha256 of the
// JSON of what it identifies.
const OWNERSHIP_KINDS = new Set(['created', 'teardown', 'pending']);
function ownershipRecordName(r) {
  const identity = [r.environmentFingerprint, r.appUniqueName, r.key, r.pageId, ...(r.kind === 'pending' ? [r.name, r.sourceSha256] : [])];
  return `page-ownership.${r.kind}.${sha(JSON.stringify(identity))}.json`;
}
// The bundled maker SDK's raw and canonical baseline digests (a text's, and a value's through its canonical JSON):
//   text   'sha256:' + sha256hex(UTF-8 of 'cds-workspace-baseline-text-v1\n' + text)
//   value  'sha256:' + sha256hex(UTF-8 of 'cds-workspace-baseline-value-v1\n' + canonical JSON), keys sorted by code unit, undefined
//          members dropped, an undefined array item null, a non-finite number refused.
// The SDK writes a record as `JSON.stringify(value, null, 2) + '\n'`.
function sdkCanonicalJson(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return `[${v.map((x) => sdkCanonicalJson(x === undefined ? null : x)).join(',')}]`;
  if (typeof v === 'object') return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)).map((k) => `${JSON.stringify(k)}:${sdkCanonicalJson(v[k])}`).join(',')}}`;
  if (typeof v === 'number' && !Number.isFinite(v)) throw new TypeError('a non-finite number');
  return JSON.stringify(v);
}
const sdkTextDigest = (text) => `sha256:${sha(Buffer.from(`cds-workspace-baseline-text-v1\n${text}`, 'utf8'))}`;
const sdkValueDigest = (value) => `sha256:${sha(Buffer.from(`cds-workspace-baseline-value-v1\n${sdkCanonicalJson(value)}`, 'utf8'))}`;

/**
 * The values a run's documents derive, for the rules that recompute before they replace: { ownershipNames (Set of `<kind>.<64 hex>`),
 * baselineDocs (Map: a document's text digest → its value digest, or undefined when it is not JSON the SDK digests) }. `texts`: every
 * document the run held or wrote (the files before and after, the bytes of every write, in the set-up runs too). A record's inline
 * `snapshot` is a document too, as the SDK writes it.
 */
function derivedFacts(texts) {
  const ownershipNames = new Set();
  const baselineDocs = new Map();
  const valueDigest = (v) => { try { return sdkValueDigest(v); } catch { return undefined; } };
  const doc = (text, value) => {
    const key = sdkTextDigest(text);
    if (baselineDocs.get(key) === undefined) baselineDocs.set(key, value === undefined ? undefined : valueDigest(value));
  };
  for (const text of texts) {
    if (typeof text !== 'string' || !text) continue;
    const first = text.replace(/^\ufeff/, '').trimStart()[0];
    let parsed;
    // A JSON reader skips a leading BOM; JSON.parse refuses it. The text digest is of the text as it is, BOM included.
    try { parsed = first === '{' || first === '[' ? JSON.parse(text.replace(/^\ufeff/, '')) : undefined; } catch { parsed = undefined; }
    doc(text, parsed);
    if (parsed === undefined) continue;
    const walk = (v) => {
      if (Array.isArray(v)) { v.forEach(walk); return; }
      if (!v || typeof v !== 'object') return;
      if (OWNERSHIP_KINDS.has(v.kind) && typeof v.environmentFingerprint === 'string') ownershipNames.add(ownershipRecordName(v).slice('page-ownership.'.length, -'.json'.length));
      if (v.snapshot !== undefined && v.snapshot !== null && typeof v.snapshot === 'object') doc(`${JSON.stringify(v.snapshot, null, 2)}\n`, v.snapshot);
      Object.values(v).forEach(walk);
    };
    walk(parsed);
  }
  return { ownershipNames, baselineDocs };
}
/**
 * The normaliser of one scenario's texts. `facts` (every field optional): { plugin, run, nodePath (folders), ids (Set of lower-case
 * GUIDs drawn), derived (sdkDerivedIds), mkdtemps / setupMkdtemps (paths), ownershipNames / baselineDocs (derivedFacts), pid,
 * setupPids, setupTokens (how many tokens the set-up runs fetched), issuedTokens (how many the fake issued in all), window [from, to]
 * (ms), host, sid, bootId, startTicks (Map: a recorded process's start ticks to its placeholder), nodeVersion, osRelease, marks (wrap
 * each ordinal name given in ORIGIN_MARKS) }. Answers { norm, blank, hits }: `norm` names each value by its first appearance;
 * `blank` replaces them by their kind alone, for sorting texts before any name is given; `hits` counts what `norm` replaced, by rule.
 */
function makeNormaliser(facts = {}) {
  const steps = [];
  const hits = {};
  const ordinals = new Map();
  const counters = new Map();
  let blanking = false;
  const hit = (id) => { if (!blanking) hits[id] = (hits[id] || 0) + 1; };
  // `facts.marks`: wrap each ordinal name this normaliser gives in the origin marks (ORIGIN_MARKS). Never while blanking.
  const marked = (span) => (facts.marks ? `${ORIGIN_MARKS.open}${span}${ORIGIN_MARKS.close}` : span);
  const number = (kind, value) => {
    const key = `${kind}\u0000${value}`;
    if (!ordinals.has(key)) {
      const n = (counters.get(kind) || 0) + 1;
      counters.set(kind, n);
      ordinals.set(key, n);
    }
    return ordinals.get(key);
  };
  const named = (kind, value, label = kind) => (blanking ? `<${label}>` : marked(`<${label} ${number(kind, value)}>`));
  // A rule that replaces in one pass, `(match, ...groups) => replacement | null` (null: validated false, left as it is).
  const rule = (id, pattern, replace) => steps.push((t) => t.replace(pattern, (...m) => {
    const out = replace(...m);
    if (out === null || out === undefined) return m[0];
    hit(id);
    return out;
  }));

  for (const [id, dir, token] of [['plugin', facts.plugin, '<PLUGIN>'], ['node', facts.nodePath, '<NODE>'], ['run', facts.run, '<RUN>']]) {
    if (!dir) continue;
    const replace = runFolderNormaliser(dir, token);
    steps.push((t) => { const out = replace(t); if (out !== t) hit(id); return out; });
  }
  // The run's folder is compared with its POSIX `-<uid>` suffix as it is: the suffix is the same for every run on one machine, and a
  // command line that dropped it would share its temporary folder between users.
  const temps = [
    ...(facts.mkdtemps || []).map((p, i) => [path.basename(p), `<mkdtemp ${i + 1}>`]),
    ...(facts.setupMkdtemps || []).map((p, i) => [path.basename(p), `<setup mkdtemp ${i + 1}>`]),
  ].filter(([name]) => name && name.length >= 10);
  if (temps.length) {
    const byName = new Map(temps);
    const pattern = new RegExp(`(?<![0-9A-Za-z])(?:${[...byName.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')})(?![0-9A-Za-z])`, 'g');
    rule('mkdtemp', pattern, (m) => (blanking ? '<mkdtemp>' : byName.get(m)));
  }
  const ownership = facts.ownershipNames || new Set();
  rule('ownership-record-name', OWNERSHIP_RECORD_NAME, (m, head, kind, hex, tail) => (ownership.has(`${kind}.${hex}`) ? `${head}${kind}.${named('record', hex)}${tail}` : null));
  // baseline-digest. A record keeps the two digests of one document side by side: the raw one is the text digest of the document's
  // bytes, the canonical one the value digest of what they parse to. The raw one must be the text digest of a document the run held
  // (it names that document, by first appearance), and the canonical one must be THAT document's value digest — a digest of another
  // document, or the canonical digest moved into the raw field, is compared as it is. The fields are paired per JSON object: the k-th
  // field the pattern meets is the k-th the parse walks, and a text whose counts differ (not JSON, or a field in a string) is left as it is.
  const docs = facts.baselineDocs || new Map();
  steps.push((t) => {
    if (!t.includes('"baselineRawDigest"') && !t.includes('"baselineCanonicalDigest"')) return t;
    let parsed;
    try { parsed = JSON.parse(t.replace(/^\ufeff/, '')); } catch { return t; }
    const replacements = [];
    const walk = (v) => {
      if (Array.isArray(v)) { v.forEach(walk); return; }
      if (!v || typeof v !== 'object') return;
      const raw = v.baselineRawDigest;
      const known = typeof raw === 'string' && docs.has(raw);
      for (const [key, value] of Object.entries(v)) {
        if (key === 'baselineRawDigest') replacements.push(known ? ['text', raw] : null);
        else if (key === 'baselineCanonicalDigest') replacements.push(known && docs.get(raw) !== undefined && value === docs.get(raw) ? ['value', raw] : null);
        else walk(value);
      }
    };
    walk(parsed);
    const matches = t.match(BASELINE_DIGEST_FIELD) || [];
    if (matches.length !== replacements.length) return t;
    let k = 0;
    return t.replace(BASELINE_DIGEST_FIELD, (m, head, digest, tail) => {
      const r = replacements[k];
      k += 1;
      if (!r) return m;
      hit('baseline-digest');
      if (blanking) return `${head}sha256:<${r[0]} digest>${tail}`;
      return `${head}sha256:${marked(`<${r[0]} digest of document ${number('document', r[1])}>`)}${tail}`;
    });
  });  const setupTokens = facts.setupTokens || 0;
  const issued = facts.issuedTokens === undefined ? Infinity : facts.issuedTokens;
  rule('token', TOKEN_IN_TEXT, (m, g) => {
    const generation = Number(g);
    if (!(generation >= 1 && generation <= issued)) return null;
    if (blanking) return '<token>';
    return generation > setupTokens ? `<token g${generation - setupTokens}>` : `<setup token g${generation}>`;
  });

  const ids = facts.ids || new Set();
  const derived = facts.derived || new Map();
  if (ids.size || derived.size) {
    // A derived id is named after the drawn id it was made from (`<id 3 source>`), so a row id made from another page's id still differs.
    const nameOf = (lower, label) => {
      if (ids.has(lower)) { hit('id'); return named('id', lower, label); }
      const { parent, kind } = derived.get(lower);
      hit('sdk-derived-id');
      if (blanking) return `<${label} ${kind}>`;
      return marked(`<${label} ${number('id', parent)} ${kind}>`);
    };
    const known = (lower) => ids.has(lower) || derived.has(lower);
    const holdsId = (text) => (text.match(GUID) || []).some((m) => known(m.toLowerCase()));
    // encoded-content. (A member over 1 MiB, a benchmark's padding, is not decoded: it holds no id, and decoding it at every comparison is slow.)
    rule('encoded-content', /("content"\s*:\s*")([A-Za-z0-9+/]{8,}={0,2})(")/g, (m, head, b64, tail) => {
      if (b64.length > MIB) return null;
      const decoded = textOf(Buffer.from(b64, 'base64'));
      if (decoded === null || Buffer.from(decoded, 'utf8').toString('base64') !== b64 || !holdsId(decoded)) return null;
      return `${head}<base64 of> ${JSON.stringify(apply(decoded)).slice(1, -1)}${tail}`;
    });
    // id-keyed-order: only a text that re-serialises to itself (compact or two-space JSON) is rewritten, so its formatting is still compared.
    steps.push((t) => {
      const first = t.trimStart()[0];
      if (first !== '{' && first !== '[') return t;
      if (!ID_KEY.test(t)) return t;
      let parsed;
      try { parsed = JSON.parse(t); } catch { return t; }
      const end = /\r?\n$/.exec(t);
      const ending = end ? end[0] : '';
      const style = [undefined, 2].find((indent) => JSON.stringify(parsed, null, indent) + ending === t);
      if (style === undefined && JSON.stringify(parsed) + ending !== t) return t;
      let changed = false;
      const walk = (value) => {
        if (Array.isArray(value)) return value.map(walk);
        if (!value || typeof value !== 'object') return value;
        const entries = Object.entries(value).map(([k, v]) => [k, walk(v)]);
        if (entries.length > 1 && entries.every(([k]) => known(k.toLowerCase()))) {
          // Marks an earlier step left in a value are dropped from its sort key, so a marked text sorts exactly as the plain one does.
          const keyOf = ([, v]) => blankOf(facts.marks ? stripMarks(JSON.stringify(v)) : JSON.stringify(v));
          entries.sort((x, y) => (keyOf(x) < keyOf(y) ? -1 : keyOf(x) > keyOf(y) ? 1 : 0));
          changed = true;
        }
        return Object.fromEntries(entries);
      };
      const out = walk(parsed);
      if (!changed) return t;
      hit('id-keyed-order');
      return JSON.stringify(out, null, style) + ending;
    });
    steps.push((t) => t.replace(GUID, (m) => (known(m.toLowerCase()) ? nameOf(m.toLowerCase(), m === m.toUpperCase() && /[A-F]/.test(m) ? 'ID' : 'id') : m)));
    const dashed = (lower) => `${lower.slice(0, 8)}-${lower.slice(8, 12)}-${lower.slice(12, 16)}-${lower.slice(16, 20)}-${lower.slice(20)}`;
    steps.push((t) => t.replace(HEX_RUN, (run) => {
      let out = '';
      let i = 0;
      while (i < run.length) {
        const lower = run.slice(i, i + 32).toLowerCase();
        if (lower.length === 32 && known(dashed(lower))) { out += nameOf(dashed(lower), 'id nodash'); i += 32; } else { out += run[i]; i += 1; }
      }
      return out;
    }));
  }

  const pids = new Map();
  for (const p of facts.setupPids || []) if (p) pids.set(String(p), '<setup pid>');
  if (facts.pid) pids.set(String(facts.pid), '<pid>');
  if (pids.size) {
    const alternatives = `(${[...pids.keys()].map(escapeRegExp).join('|')})`;
    for (const [before, after] of PID_POSITIONS) rule('pid', new RegExp(`${before}${alternatives}${after}`, 'g'), (m, head, pid, tail) => `${head}${pids.get(pid)}${typeof tail === 'string' ? tail : ''}`);
  }
  if (facts.host) {
    rule('host', new RegExp(`("host"\\s*:\\s*")${escapeRegExp(facts.host)}(")`, 'g'), (m, head, tail) => `${head}<host>${tail}`);
    const machine = sha(facts.host).slice(0, 8);
    rule('machine-hash', /(\.hold-)([0-9a-f]{8})(?=-(?:\d{1,10}|<pid>|<setup pid>)-[0-9a-f]{6}(?![0-9A-Za-z]))/g, (m, head, hash) => (hash === machine ? `${head}<machine>` : null));
  }
  if (facts.sid) rule('user-sid', new RegExp(`(\\*)${escapeRegExp(facts.sid)}(:)`, 'g'), (m, head, tail) => `${head}<user sid>${tail}`);
  // Only the ticks a recorded process listed (its `proc` tape line) are replaced: a stamp naming another process, or one tick off, is compared.
  if (facts.bootId && facts.startTicks) rule('boot-start', new RegExp(`("start"\\s*:\\s*")${escapeRegExp(facts.bootId)}:(\\d+)(")`, 'g'), (m, head, ticks, tail) => (facts.startTicks.has(ticks) ? `${head}<boot id>:${facts.startTicks.get(ticks)}${tail}` : null));
  if (facts.window) {
    const [from, to] = facts.window;
    rule('duration', DURATION_FIELD, (m, head, ms) => (Number(ms) <= to - from ? `${head}<ms>` : null));
  }
  const nodeVersion = facts.nodeVersion || process.version;
  const nodeVersions = new Set([nodeVersion, nodeVersion.split('.')[0]]);
  rule('node-version', NODE_VERSION_FIELD, (m, head, v, tail) => (nodeVersions.has(v) ? `${head}<node version>${tail}` : null));
  rule('node-version', NODE_VERSION_FOOTER, (m, head, v, cr) => (v === nodeVersion ? `${head}<node version>${cr}` : null));
  const osRelease = facts.osRelease || os.release();
  rule('os-release', OS_VERSION_FIELD, (m, head, v, tail) => (v === osRelease ? `${head}<os release>${tail}` : null));
  steps.push((t) => {
    const out = collapseNodeFrames(t.replace(NODE_INTERNAL_FRAME_FUNCTION, '$1<node function> ($2').replace(NODE_INTERNAL_FRAME, '$1:<line>:<col>'));
    if (out !== t) hit('node-internal-frame');
    return out;
  });
  const apply = (input) => steps.reduce((text, step) => step(text), String(input));
  const blankOf = (input) => {
    const was = blanking;
    blanking = true;
    try { return apply(input); } finally { blanking = was; }
  };
  return { norm: apply, blank: blankOf, hits };
}

// The facts about this machine that a run's texts may hold at a named position (VOLATILE host, machine-hash, user-sid, boot-start).
let factsOfThisMachine = null;
function machineFacts() {
  if (factsOfThisMachine) return factsOfThisMachine;
  // The command line restricts its temporary folder to the user who runs it, by that user's security id (icacls /grant:r *<sid>:…), which
  // it reads from `whoami /user /fo csv /nh`, answered as:  "contoso\maker","S-1-5-21-1111111111-2222222222-3333333333-1001"
  let sid = null;
  if (process.platform === 'win32') {
    const r = spawnSync('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
    sid = (/"(S-1-[0-9-]+)"\s*$/.exec(String(r.stdout || '')) || [])[1] || null;
  }
  // `cat /proc/sys/kernel/random/boot_id` → a random UUID made at each boot (scripts/host/process-owner.js).
  let bootId = null;
  if (process.platform === 'linux') {
    try { bootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null; } catch { bootId = null; }
  }
  factsOfThisMachine = { host: os.hostname(), sid, bootId, nodePath: process.execPath };
  return factsOfThisMachine;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Reference trees: plugins/model-apps of a commit, written out from git's object store into a cache folder named by the full commit id.
function git(args, options = {}) {
  const r = spawnSync('git', args, { cwd: REPO_ROOT, encoding: options.encoding === undefined ? 'utf8' : options.encoding, maxBuffer: 1 << 30, input: options.input, windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${String(r.stderr).trim()}`);
  return r.stdout;
}
const resolveCommit = (ref) => git(['rev-parse', '--verify', `${ref}^{commit}`]).trim();
// A file at a commit, or null when the commit does not have it.
function showAt(commit, repoPath) {
  const r = spawnSync('git', ['show', `${commit}:${repoPath}`], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  return r.status === 0 ? r.stdout : null;
}

function extractTree(commit, cacheRoot = path.join(os.tmpdir(), 'model-apps-cli-differential')) {
  const full = resolveCommit(commit);
  const dest = path.join(cacheRoot, full);
  const plugin = path.join(dest, 'plugins', 'model-apps');
  const done = path.join(dest, 'complete');
  if (fs.existsSync(done)) return { commit: full, plugin };
  fs.rmSync(dest, { recursive: true, force: true });
  // `git ls-tree -r -z` lines: `<mode> SP <type> SP <object> TAB <path> NUL`, e.g. `100644 blob 1f2e…\tplugins/model-apps/x.js`.
  const entries = git(['ls-tree', '-r', '-z', full, '--', 'plugins/model-apps']).split('\0').filter(Boolean).map((entryLine) => {
    const tab = entryLine.indexOf('\t');
    const [mode, type, object] = entryLine.slice(0, tab).split(' ');
    return { mode, type, object, file: entryLine.slice(tab + 1) };
  });
  if (!entries.length) throw new Error(`commit ${full} has no plugins/model-apps`);
  const blobs = entries.filter((e) => e.type === 'blob');
  // `git cat-file --batch` answers each object as `<object> SP blob SP <size> LF <bytes> LF`, in the order asked.
  const out = git(['cat-file', '--batch'], { input: Buffer.from(blobs.map((e) => e.object).join('\n') + '\n'), encoding: 'buffer' });
  let at = 0;
  for (const entry of blobs) {
    const lf = out.indexOf(10, at);
    const [object, , size] = out.subarray(at, lf).toString('utf8').split(' ');
    if (object !== entry.object) throw new Error(`git cat-file answered ${object} for ${entry.object}`);
    const bytes = out.subarray(lf + 1, lf + 1 + Number(size));
    at = lf + 1 + Number(size) + 1;
    const target = path.join(dest, ...entry.file.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes, { mode: entry.mode === '100755' ? 0o755 : 0o644 });
  }
  fs.writeFileSync(done, `${full}\n`);
  return { commit: full, plugin };
}

// Size and modification time of every entry of a tree: a recording that changed the reference tree (a command line that writes into its
// own plugin folder) would change what the next scenario runs, so record() fails when this differs after it.
function treeState(dir) {
  const parts = [];
  const walk = (at, rel) => {
    for (const e of fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(at, e.name);
      const st = fs.lstatSync(p);
      parts.push(`${rel}/${e.name} ${st.size} ${st.mtimeMs} ${st.mode}`);
      if (e.isDirectory()) walk(p, `${rel}/${e.name}`);
    }
  };
  walk(dir, '');
  return sha(parts.join('\n'));
}

// ---------------------------------------------------------------------------------------------------------------------------
// One scenario on one plugin folder.

// What the harness itself keeps in the run's folder, never the command's: the fake `az`, the recorder's logs, the heap samples.
const HARNESS_ENTRY = (rel) => rel === 'az' || rel.startsWith('az/') || rel === RECORDER_DIR || rel.startsWith(`${RECORDER_DIR}/`) || rel === 'peak.txt' || rel === 'peak-rss.txt';
// ONE FILE that is not the command's either: the start-up profile WINDOWS POWERSHELL writes for itself in the user's local application data. It writes it when it gets to it — some seconds
// after it started, if it is still there — and with a content of its own, so whether a run that started it has one, and what is in it, is that program's timing and not the command's. Only
// that regular file, on Windows, is left out: a file beside it, a folder in that folder, a link, a file of that name anywhere else are recorded, as are the folders it makes on its start.
const POWERSHELL_STARTUP_PROFILE = 'home/AppData/Local/Microsoft/Windows/PowerShell/StartupProfileData-NonInteractive';

// Every entry under a folder, by '/'-separated relative path: { kind, mode, size, digest of the raw bytes, link target }. An entry that
// cannot be read fails the recording: an unreadable file recorded as empty would hide the very change it holds.
function snapshot(dir, skip, accessOf = null) {
  const out = new Map();
  const access = accessOf ? accessOf(dir) : null;
  const walk = (at, rel) => {
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (skip(r)) continue;
      const p = path.join(at, e.name);
      const st = fs.lstatSync(p);
      if (process.platform === 'win32' && r === POWERSHELL_STARTUP_PROFILE && st.isFile()) continue;
      // Permission bits only: the file type is `kind`. On Windows Node reports 0o666 / 0o444 (read-only) for files and 0o777 for folders.
      const mode = (st.mode & 0o7777).toString(8);
      if (st.isSymbolicLink()) out.set(r, { kind: 'symlink', mode, target: fs.readlinkSync(p) });
      else if (st.isDirectory()) { out.set(r, { kind: 'dir', mode }); walk(p, r); } else if (st.isFile()) {
        const bytes = fs.readFileSync(p);
        out.set(r, { kind: 'file', mode, raw: sha(bytes), bytes });
      } else out.set(r, { kind: 'other', mode });
    }
  };
  walk(dir, '');
  if (access) for (const [rel, e] of out) e.access = access.get(rel) || 'not read';
  return out;
}

// `ignoreBOM`: a leading byte-order mark is kept in the text (the decoder drops it by default), so a BOM added or removed is compared.
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
// The text of some bytes, or null when they are not UTF-8 (a zip, an image): those are compared by their raw digest, never normalised.
function textOf(bytes) {
  try { return UTF8.decode(bytes); } catch { return null; }
}
// A body, a write's data or a file's content: `<16 hex>` of the normalised text, or `bin:<16 hex>` of the raw bytes.
function contentDigest(bytes, norm) {
  if (!bytes || bytes.length === 0) return 'empty';
  const text = textOf(bytes);
  return text === null ? `bin:${short(bytes)}` : short(norm(text));
}
// Output, line by line: split on LF only, so a CR stays in its line; the last element is '' when the output ended with a newline.
function outputLines(bytes, norm) {
  if (!bytes || bytes.length === 0) return [];
  const text = textOf(bytes);
  if (text === null) return [`<not UTF-8> ${bytes.toString('hex')}`];
  return norm(text).split('\n');
}

function readJsonLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l, i) => {
    try { return JSON.parse(l); } catch (error) { throw new Error(`${file}:${i + 1} is not JSON (${error.message})`); }
  });
}

// The fault schedule of one scenario, as the fake's `answer` hook. `fired[i]` counts the requests fault i answered.
function faultAnswerer(scenario, arrivals, tokenBase) {
  const faults = scenario.faults || [];
  const seen = faults.map(() => 0);
  const fired = faults.map(() => 0);
  const answer = async (request, org) => {
    const subject = request.url.slice(ENVIRONMENT.length);
    const generation = (/memory-budget-fake-token-g(\d+)-/.exec(String(request.headers.authorization || '')) || [])[1];
    for (const [i, f] of faults.entries()) {
      if (f.method && f.method !== request.method) continue;
      if (f.path && !f.path.test(subject)) continue;
      if (f.match && !f.match(subject)) continue;
      if (f.token !== undefined && Number(generation) - tokenBase() !== f.token) continue;
      seen[i] += 1;
      const from = f.nth || 1;
      if (seen[i] < from || seen[i] >= from + (f.times || 1)) continue;
      const given = f.transform ? await f.transform(request, org) : f.answer;
      if (!given) continue;
      fired[i] += 1;
      // The arrival this answers is the one whose headers object this is (startService hands both the same `req.headers`).
      const arrival = [...arrivals].reverse().find((a) => a.headers === request.headers);
      if (arrival) arrival.fault = i + 1;
      if (given.silent) return { silent: true }; // never answered: the client's own limit runs out (cli-differential-preload.js, NO ANSWER)
      const body = given.body === undefined || given.body === null ? '' : given.body;
      return { statusCode: given.statusCode, headers: given.headers || {}, body };
    }
    return undefined;
  };
  const least = (f) => (f.min === undefined ? f.times || 1 : f.min);
  return { answer, fired, problems: () => faults.flatMap((f, i) => (fired[i] >= least(f) ? [] : [`fault ${i + 1} fired ${fired[i]} of ${least(f) === (f.times || 1) ? '' : 'at least '}${least(f)} times`])) };
}

// The tape (cli-differential-preload.js) as requests, in dispatch order: { requests: [{ n, method, scheme, host, path, open (how many
// other requests of the process were open when it was dispatched), header, body (Buffer), status, how, timeouts, waits }], waits }. Each
// wait the process armed (every timer, by the delay asked) belongs to the request dispatched after it: `waits` of a request are those
// armed since the request before it was dispatched, in the order armed, so a wait that moves to another attempt, or a resend's
// Retry-After, is compared where it is. The waits after the last request are `waits`. Nothing is reordered: the recorder's fake answers
// in dispatch order (answerSequencer), so the dispatch order is the command's own on every run, and `diff` and `check` compare it as it is.
function requestsOfTape(tape) {
  const byN = new Map();
  const requests = [];
  let waits = [];
  for (const e of tape) {
    if (e.e === 'wait') waits.push(`${e.kind} ${e.ms}`);
    else if (e.e === 'request') {
      const r = { n: e.n, method: e.method, scheme: e.scheme, host: e.host, path: e.path, open: Array.isArray(e.open) ? e.open.length : 0, header: null, body: null, status: null, how: 'not ended', timeouts: 0, waits };
      waits = [];
      byN.set(e.n, r);
      requests.push(r);
    } else if (byN.has(e.n)) {
      const r = byN.get(e.n);
      if (e.e === 'sent') { r.header = e.header; r.body = Buffer.from(e.body || '', 'base64'); } else if (e.e === 'response') r.status = e.status;
      else if (e.e === 'done') r.how = e.code ? `${e.how} ${e.code}` : e.how;
      else if (e.e === 'timeout') r.timeouts += 1;
    }
  }
  return { requests, waits };
}

// The requests a recording compares, in the order it compares them: the dispatch order, always.
const requestsCompared = (scenarioId, tape) => requestsOfTape(tape).requests;

// ANSWER ORDER. A command that sends reads side by side and sends each follow-up when ITS read answers (the verify pass, the apply
// discovery) dispatches in the order the service answered: on a loaded machine that is the scheduler's order, and one tree read two ways
// round. So the fake answers the measured run's requests one at a time, in dispatch order, and answers the next only once the process has
// done everything it does in reply (the preload's `settled`): the request released is the lowest one on the tape that is neither answered
// nor done, and only when every request released or done before it is settled. After a fault scheduled with `resend: true` fires, the
// only request released is its resend (the same method, path and body, dispatched later): the sibling reads wait, so whatever the
// client's back-off, they are answered after it on every run. A request that reached the service but is not on the tape is released after
// OFF_TAPE_MS (it is a problem of the recording anyway); a request the service answers without the hook (another host) counts as released
// once it is on the tape. If nothing moves for STALL_MS (no release, no tape line) while a request waits, the lowest request waiting is released and the recording is unusable:
// the answer order was not controlled. A scenario with `unsequenced: true` (the self-test's control) is answered as requests arrive.
const SEQUENCE_POLL_MS = 2;
const OFF_TAPE_MS = 2000;
const STALL_MS = 20000;
// Whether every character of a path is printable ASCII: what the scenarios of a private folder need of their work folder (recordScenario).
const asciiPath = (target) => !/[^\x20-\x7e]/.test(String(target));

function answerSequencer(scenario) {
  const problems = [];
  const resendFaults = new Set((scenario.faults || []).flatMap((f, i) => (f.resend ? [i + 1] : [])));
  const bodyKey = (bytes) => (bytes && bytes.length ? sha(bytes) : '');
  let file = null;
  let offset = 0;
  let partial = Buffer.alloc(0);
  let starts = 0;
  let off = Boolean(scenario.unsequenced);
  const tape = new Map();
  const order = [];
  const matched = new Set();
  const queue = [];
  const released = new Set();
  let hold = null;
  let poll = null;
  // The last time anything moved: a request released, or the process wrote to its tape.
  let lastProgress = Date.now();
  const onLine = (line) => {
    if (line === '{"e":"start"}') {
      starts += 1;
      if (starts > 1 && !off) {
        off = true;
        problems.push('answer order not controlled: a second process wrote the measured tape');
      }
      return;
    }
    let e;
    try { e = JSON.parse(line); } catch { return; }
    if (e.e === 'request') { tape.set(e.n, { method: e.method, path: e.path, host: e.host || '', body: null, done: false, settled: false }); order.push(e.n); return; }
    const r = tape.get(e.n);
    if (!r) return;
    if (e.e === 'sent') r.body = bodyKey(Buffer.from(e.body || '', 'base64'));
    else if (e.e === 'done') r.done = true;
    else if (e.e === 'settled') r.settled = true;
  };
  const read = () => {
    if (!file) return;
    let fd;
    try { fd = fs.openSync(file, 'r'); } catch { return; }
    try {
      const size = fs.fstatSync(fd).size;
      if (size <= offset) return;
      const chunk = Buffer.alloc(size - offset);
      fs.readSync(fd, chunk, 0, chunk.length, offset);
      offset = size;
      lastProgress = Date.now();
      const all = Buffer.concat([partial, chunk]);
      const end = all.lastIndexOf(10);
      partial = end < 0 ? all : all.subarray(end + 1);
      if (end >= 0) for (const line of all.subarray(0, end).toString('utf8').split('\n')) if (line) onLine(line);
    } finally { fs.closeSync(fd); }
  };
  const match = (q) => {
    const a = q.arrival;
    const key = bodyKey(a.body);
    const n = order.find((m) => {
      const r = tape.get(m);
      return !matched.has(m) && r.body !== null && r.method === a.method && r.path === a.url && r.host === a.host && r.body === key;
    });
    if (n !== undefined) { matched.add(n); q.n = n; }
  };
  const release = (q) => {
    queue.splice(queue.indexOf(q), 1);
    if (q.n !== undefined) released.add(q.n);
    lastProgress = Date.now();
    if (q.resolve) q.resolve();
  };
  const choose = () => {
    if (hold) return queue.find((q) => q.resolve && q.n !== undefined && q.n > hold.after && q.arrival.method === hold.method && q.arrival.url === hold.url && bodyKey(q.arrival.body) === hold.body) || null;
    for (const n of released) if (!tape.get(n).settled) return null;
    for (const n of order) { const r = tape.get(n); if (r.done && !r.settled) return null; }
    const next = order.find((n) => !tape.get(n).done && !released.has(n));
    return next === undefined ? null : queue.find((q) => q.n === next && q.resolve) || null;
  };
  const pump = () => {
    read();
    for (const q of queue) if (q.n === undefined) match(q);
    const now = Date.now();
    for (const q of queue.slice()) {
      // Another host's request, answered without the hook: released as soon as it is placed on the tape.
      if (!q.resolve && q.n !== undefined) release(q);
      else if (off && q.resolve) release(q);
      // The client gave up on it (it is done on the tape): nothing waits for its answer's order.
      else if (q.resolve && q.n !== undefined && tape.get(q.n).done) release(q);
      else if (q.resolve && q.n === undefined && now - q.since > OFF_TAPE_MS) release(q);
    }
    const next = choose();
    if (next) {
      hold = null;
      release(next);
    }
    const waiting = queue.filter((q) => q.resolve);
    if (waiting.length && now - lastProgress > STALL_MS) {
      const lowest = waiting.slice().sort((x, y) => (x.n === undefined ? Infinity : x.n) - (y.n === undefined ? Infinity : y.n))[0];
      problems.push(`answer order not controlled: nothing could be answered for ${STALL_MS / 1000} s; released ${lowest.arrival.method} ${lowest.arrival.url}`);
      hold = null;
      release(lowest);
    }
    if (!queue.length) { clearInterval(poll); poll = null; }
  };
  const wake = () => { if (!poll) poll = setInterval(pump, SEQUENCE_POLL_MS); };
  return {
    problems,
    // The set-up is done: the measured run's tape is the one to follow.
    start(tapeFile) { file = tapeFile; },
    observe(arrival) {
      if (!file || off || !arrival.foreign || !arrival.complete) return;
      queue.push({ arrival, since: Date.now() });
      wake();
    },
    // Resolves when `arrival` may be answered; `then(fault)` is told which fault answered it (0: none).
    async hold(arrival) {
      if (!file || off || !arrival) return () => {};
      const q = { arrival, since: Date.now() };
      await new Promise((resolve) => { q.resolve = resolve; queue.push(q); wake(); pump(); });
      return (fault) => {
        if (fault && resendFaults.has(fault) && q.n !== undefined) hold = { method: arrival.method, url: arrival.url, body: bodyKey(arrival.body), after: q.n };
      };
    },
  };
}
// A request's raw header block, `GET /p HTTP/1.1\r\nHost: x\r\n…\r\n\r\n`, as its header lines in the order sent (the request line is
// the request's `line`; the block's own CRLFs are the protocol's, so they are not part of a line).
function headerLines(block) {
  if (typeof block !== 'string') return ['<no header block>'];
  const lines = block.split('\r\n');
  lines.shift();
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

// `accessOf` (optional): (the run's folder) => Map of path to who may open it, asked for before and after the run; each file recorded then says it (`… access <text>`), and one whose access alone changed is recorded.
async function recordScenario(plugin, scenario, { root, texts = false, accessOf = null } = {}) {
  if (FAKE_LOADED_FIRST) throw new Error('cli-differential.js must be loaded before the fake service (its ids would not be known as drawn)');
  const script = typeof scenario.command === 'string' ? harness().COMMANDS[scenario.command].script : scenario.command.script;
  if (!fs.existsSync(path.join(plugin, 'scripts', script))) return { absent: `scripts/${script}` };
  const arrivals = [];
  let setupTokens = 0;
  const faults = faultAnswerer(scenario, arrivals, () => setupTokens);
  const sequencer = answerSequencer(scenario);
  const recorder = (run) => path.join(run, RECORDER_DIR);
  const azLog = (run) => path.join(run, 'az', 'az-calls.jsonl');
  let before = null;
  let azBefore = 0;
  const started = Date.now();
  // A scenario that makes a PRIVATE FOLDER is recorded only under a work folder whose path is ASCII: on Windows the lock-down names a path to `cacls` and `icacls` only when it is, and reads
  // any other through its helper (host/private-folder.js) — the programs it starts, and so the record, would be another one, and a fault put on `icacls` would name a call that is never made.
  // That route has tests of its own (private-folder-lockdown.test.js); here an unsuitable folder is refused, not recorded.
  const under = root || os.tmpdir();
  if (scenario.privateFolder && !asciiPath(under)) throw new Unusable(`scenario ${scenario.id} makes a private folder, and is recorded only under a work folder whose path is ASCII: set TEMP to one (this one is ${JSON.stringify(under)})`);
  // `fixedIds`: the ids the command line draws are derived from the scenario's seed (cli-differential-preload.js), for a scenario that prints or stores a value computed from one.
  const fixedIds = scenario.fixedIds ? { CLI_DIFFERENTIAL_FIXED_IDS: '1' } : {};
  // `tickingClock`: the measured run's clock moves 1 ms at every read (cli-differential-preload.js); the set-up's keeps the frozen clock.
  const ticking = scenario.tickingClock ? { CLI_DIFFERENTIAL_CLOCK_TICK: '1' } : {};
  const result = await harness().measure({
    command: scenario.command,
    input: scenario.input,
    plugin,
    root,
    traceGc: false,
    tokenGenerations: true,
    closeStdin: Boolean(scenario.entry),
    timeoutMs: scenario.entry ? 60000 : 600000,
    // The fault preload first: the recorder's then wraps it, and lists a faulted call with how it "ended".
    nodeFlags: [...(scenario.programFaults ? ['--require', PROGRAM_FAULT_PRELOAD] : []), '--require', TAPE_PRELOAD, '--require', FS_EFFECTS_PRELOAD],
    setupNodeFlags: ['--require', TAPE_PRELOAD, '--require', FS_EFFECTS_PRELOAD],
    setupEnv: (run) => {
      fs.mkdirSync(recorder(run), { recursive: true });
      return { CLI_DIFFERENTIAL_TAPE: path.join(recorder(run), 'setup-tape.jsonl'), CLI_DIFFERENTIAL_SEED: `${scenario.id}:setup`, FS_EFFECTS_LOG: path.join(recorder(run), 'setup-fs.json'), FS_EFFECTS_DETAIL: '1', ...fixedIds };
    },
    // The measured run's clock continues from the set-up's (CLI_DIFFERENTIAL_CLOCK_FROM): a time it reads is after every time the set-up wrote.
    env: (run) => ({ CLI_DIFFERENTIAL_TAPE: path.join(recorder(run), 'tape.jsonl'), CLI_DIFFERENTIAL_CLOCK_FROM: path.join(recorder(run), 'setup-tape.jsonl'), CLI_DIFFERENTIAL_SEED: scenario.id, FS_EFFECTS_LOG: path.join(recorder(run), 'fs-effects.json'), FS_EFFECTS_DETAIL: '1', ...fixedIds, ...ticking, ...(scenario.programFaults ? { PROGRAM_FAULTS: JSON.stringify(scenario.programFaults) } : {}) }),
    prepare: (run) => {
      fs.mkdirSync(recorder(run), { recursive: true });
      // What the scenario's command line needs to find (a package, a settings file, a program on PATH) is there before the run, so it is no effect of the run.
      if (scenario.prepare) scenario.prepare(run);
      before = snapshot(run, HARNESS_ENTRY, accessOf);
      const calls = readJsonLines(azLog(run));
      azBefore = calls.length;
      setupTokens = calls.filter((c) => c.generation).length;
      sequencer.start(path.join(recorder(run), 'tape.jsonl'));
    },
    observe: (arrival) => { arrivals.push(arrival); sequencer.observe(arrival); },
    answer: async (request, org) => {
      // The arrival this answers is the one whose headers object this is (startService hands both the same `req.headers`).
      const arrival = [...arrivals].reverse().find((a) => a.headers === request.headers);
      const then = await sequencer.hold(arrival);
      const given = await faults.answer(request, org);
      then(arrival && arrival.fault);
      return given;
    },
    inspect: ({ run, result: r, setupPids }) => inspectRun({ run, r, setupPids, plugin, scenario, arrivals, before, azBefore, setupTokens, started, faults, sequencer, keepTexts: texts, accessOf }),
  });
  return { exit: result.status, ...result.inspected };
}

function inspectRun({ run, r, setupPids, plugin, scenario, arrivals, before, azBefore, setupTokens, started, faults, sequencer, keepTexts = false, accessOf = null }) {
  const dir = path.join(run, RECORDER_DIR);
  const tape = readJsonLines(path.join(dir, 'tape.jsonl'));
  const setupTape = readJsonLines(path.join(dir, 'setup-tape.jsonl'));
  const readEffects = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
  const effects = readEffects(path.join(dir, 'fs-effects.json'));
  const setupEffects = readEffects(path.join(dir, 'setup-fs.json'));
  const after = snapshot(run, HARNESS_ENTRY, accessOf);
  const ids = new Set(DRAWN_HERE);
  const drawnByProduct = new Set();
  for (const e of [...tape, ...setupTape]) if (e.e === 'uuid') drawnByProduct.add(String(e.v).toLowerCase());
  for (const id of drawnByProduct) ids.add(id);
  // A version-4 id made from 16 filled bytes (RFC 9562 §5.4: the version nibble set to 4, the variant bits to 10).
  for (const e of [...tape, ...setupTape]) {
    if (e.e !== 'fill' || e.hex.length !== 32) continue;
    const b = Buffer.from(e.hex, 'hex');
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = b.toString('hex');
    ids.add(`${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`);
  }
  // Every document the run held or wrote, for the rules that recompute a value before they replace it.
  const documents = [];
  for (const state of [before, after]) for (const e of state.values()) if (e.bytes && e.bytes.length <= 16 * MIB) documents.push(textOf(e.bytes));
  for (const list of [effects, setupEffects]) for (const c of (list ? list.calls : [])) if (c.data !== undefined) documents.push(textOf(Buffer.from(c.data, 'base64')));
  const calls = readJsonLines(path.join(run, 'az', 'az-calls.jsonl'));
  const facts = {
    ...machineFacts(),
    // Only the product derives (a page or turn id it drew itself), so only its own draws are derived from: the fake service's are thousands.
    plugin, run, ids, derived: sdkDerivedIds(drawnByProduct),
    mkdtemps: effects ? effects.mkdtemp : [],
    setupMkdtemps: setupEffects ? setupEffects.mkdtemp : [],
    ...derivedFacts(documents.filter((t) => t !== null)),
    pid: r.pid, setupPids, setupTokens, issuedTokens: calls.filter((c) => c.generation).length,
    window: [started, Date.now()],
    startTicks: new Map([...setupTape.filter((e) => e.e === 'proc').map((e) => [String(e.ticks), '<setup start ticks>']), ...tape.filter((e) => e.e === 'proc').map((e) => [String(e.ticks), '<start ticks>'])]),
  };
  const plainNormaliser = makeNormaliser(facts);

  // Requests in dispatch order, each reconciled with what the
  // service received: the first unmatched arrival with the same method, host, path and body bytes.
  const taped = requestsOfTape(tape);
  const tapeRequests = requestsCompared(scenario.id, tape);
  const pending = arrivals.slice();
  const bodyKey = (bytes) => (bytes && bytes.length ? sha(bytes) : '');
  for (const t of tapeRequests) {
    const host = t.host || '';
    const i = pending.findIndex((a) => a.method === t.method && a.host === host && a.url === t.path && bodyKey(a.body) === bodyKey(t.body));
    if (i >= 0) { t.arrival = pending[i]; pending.splice(i, 1); }
  }
  const subjectOf = (method, scheme, host, p) => `${method} ${host === ENVIRONMENT_HOST && scheme === 'https' ? '' : `${scheme}://${host}`}${p}`;
  const generationOf = (t) => Number((/memory-budget-fake-token-g(\d+)-/.exec(t.header || '') || [])[1]) || null;

  // The compared parts of the run, written by one normaliser (`norm`, `blank`) and one content digest (`digest(bytes)`). The plain
  // recording is this with the plain normaliser and contentDigest; a recording made with its texts also describes the run a second
  // time, with a normaliser that marks its names by origin and a digest that marks and keeps its texts (ORIGIN_MARKS). Both normalisers
  // see the same texts in the same order, so they give every value the same name.
  const describe = ({ norm, blank }, digest) => {
    const problems = [...faults.problems(), ...sequencer.problems];
    if (r.timedOut) problems.push('the run was killed: it did not end in time');
    // Said for an unchanged file too, which is in no other part of the recording.
    for (const [when, held] of [['before', before], ['after', after]]) for (const [rel, e] of held) if (e.access === 'not read') problems.push(`who may open ${norm(rel)} was not read ${when} the run`);
    if (!tape.some((e) => e.e === 'start')) problems.push('the recorded process wrote no tape (the preload did not load)');
    const requests = tapeRequests.map((t) => {
      const text = t.body && t.body.length ? textOf(t.body) : null;
      const item = {
        line: norm(subjectOf(t.method, t.scheme, t.host, t.path)),
        headers: headerLines(t.header).map((h) => norm(h)),
        body: t.body && t.body.length ? digest(t.body) : null,
        status: t.status,
        how: t.how,
        arrived: t.arrival ? (t.arrival.answered === undefined ? 'unanswered' : t.arrival.answered) : 'no',
      };
      if (text !== null && text.length <= SHOWN_BODY_CHARS) item.bodyText = norm(text);
      if (t.arrival && t.arrival.fault) item.fault = t.arrival.fault;
      if (t.timeouts) item.timeouts = t.timeouts;
      if (t.waits.length) item.waits = t.waits;
      return item;
    });
    const unmatched = tapeRequests.filter((t) => !t.arrival && t.how !== 'not ended').map((t) => norm(`sent, never arrived: ${subjectOf(t.method, t.scheme, t.host, t.path)} body ${digest(t.body)}`));
    // A request the service received that the client's tape does not hold was sent past what the preload watches (a raw socket, a process
    // without the preload): its order, headers and timing are not recorded, so nothing about it would be compared. The recording is unusable.
    for (const a of pending) {
      problems.push(norm(`arrived, not on the tape: ${a.method} ${a.foreign ? `https://${a.host}` : ''}${a.url} body ${digest(a.body)}${a.complete ? '' : ' (incomplete)'} answered ${a.answered === undefined ? 'never' : a.answered}`));
    }

    // Tokens: the measured run's calls to the fake az.
    const tokens = calls.slice(azBefore).map((c) => norm(`az ${(c.args || []).join(' ')}${c.generation ? ` -> <token g${c.generation - setupTokens}>` : ''}`));

    // Retries: after each faulted request, the next request with the same line and body, the token it carried, and the waits armed
    // between the two, in order (a Retry-After honoured is a wait of at least its seconds before the resend).
    const retries = [];
    tapeRequests.forEach((t, i) => {
      if (!t.arrival || !t.arrival.fault) return;
      const j = tapeRequests.findIndex((u, k) => k > i && u.method === t.method && u.path === t.path && bodyKey(u.body) === bodyKey(t.body));
      const again = j < 0 ? null : tapeRequests[j];
      const was = generationOf(t);
      const how = !again ? 'not sent again' : generationOf(again) === was ? 'sent again with the same token' : generationOf(again) > was ? 'sent again with a newer token' : 'sent again with an older token';
      // The waits armed after the faulted request was dispatched, up to the resend; and how many other requests were open when it was sent.
      const waited = !again ? [] : tapeRequests.slice(i + 1, j + 1).flatMap((u) => u.waits);
      const others = again ? ` (${again.open} other request${again.open === 1 ? '' : 's'} open)` : '';
      retries.push(norm(`after fault ${t.arrival.fault} (${t.arrival.answered}) on ${subjectOf(t.method, t.scheme, t.host, t.path)}: ${how}${again ? ` after ${waited.length ? waited.join(', ') : 'no wait'}${others}` : ''}`));
    });

    const spawns = [];
    const exits = new Map(tape.filter((e) => e.e === 'spawn-exit').map((e) => [e.n, e]));
    for (const e of tape.filter((x) => x.e === 'spawn')) {
      const x = exits.get(e.n);
      const ended = !x ? 'did not end' : x.error ? `error ${x.error}` : x.signal ? `signal ${x.signal}` : `exit ${x.code}`;
      spawns.push(norm(`${e.sync ? `${e.sync} ` : ''}${e.file} ${JSON.stringify(e.args || [])} -> ${ended}`));
    }
    const waits = taped.waits;

    const stdout = outputLines(r.stdoutBytes, norm);
    const stderr = outputLines(r.stderrBytes, norm);

    let fileOps = null;
    if (effects) {
      fileOps = effects.calls.map((c) => {
        const parts = [norm(c.line)];
        if (c.mode !== undefined) parts.push(`mode ${c.mode}`);
        if (c.flags !== undefined) parts.push(`flags ${c.flags}`);
        if (c.data !== undefined) parts.push(`data ${digest(Buffer.from(c.data, 'base64'))}`);
        parts.push(`-> ${c.result === undefined ? 'unsettled' : c.result}`);
        if (c.n > 1) parts.push(`×${c.n}`);
        return parts.join(' ');
      });
    }

    // Files: every entry created, changed, removed or re-permissioned. Paths in a fixed order before they are normalised (by their text
    // and content with every volatile value blanked), so a file named by an id gets the same name each run.
    const describeEntry = (e) => (e.kind === 'file' ? `file ${e.mode} ${digest(e.bytes)}` : e.kind === 'symlink' ? `symlink ${norm(e.target)}` : `${e.kind} ${e.mode}`) + (e.access ? ` access ${e.access}` : '');
    const changedEntry = (x, y) => x.kind !== y.kind || x.mode !== y.mode || x.raw !== y.raw || x.target !== y.target || x.access !== y.access;
    const touched = [...after.keys()].filter((rel) => !before.has(rel) || changedEntry(before.get(rel), after.get(rel)));
    const sortKey = (rel) => `${blank(rel)}\u0000${after.get(rel).bytes ? blank(after.get(rel).bytes.toString('latin1')) : ''}`;
    const files = {};
    const put = (rel, value) => {
      const key = norm(rel);
      if (key in files) throw new Error(`two entries are named ${key} once normalised: a volatile rule is too broad`);
      files[key] = value;
    };
    for (const rel of touched.sort((x, y) => (sortKey(x) < sortKey(y) ? -1 : sortKey(x) > sortKey(y) ? 1 : 0))) {
      const was = before.get(rel);
      const now = after.get(rel);
      if (!was) put(rel, `created ${describeEntry(now)}`);
      else if (was.kind === now.kind && was.raw === now.raw && was.target === now.target) put(rel, `mode ${was.mode} -> ${now.mode}${now.access ? ` access ${now.access}` : ''}`);
      else put(rel, `changed ${describeEntry(now)}${was.mode !== now.mode ? ` (mode was ${was.mode})` : ''}`);
    }
    for (const rel of [...before.keys()].sort()) if (!after.has(rel)) put(rel, `removed ${before.get(rel).kind}`);
    return {
      requests, unmatched, tokens, retries, spawns, waits, stdout, stderr, fileOps,
      files: Object.fromEntries(Object.entries(files).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))),
      problems,
    };
  };
  const plain = describe(plainNormaliser, (bytes) => contentDigest(bytes, plainNormaliser.norm));
  // On request (`diff`), the run is described a second time with its names and digests marked by origin, and the marked normalised text
  // behind each marked digest is kept, so that a renaming of ids can be proven over the content itself and applied only to what the
  // recorder emitted (renameScenario). A digest over what is not kept — binary bytes, an empty body, a text whose plain form is over
  // KEPT_TEXT_CHARS — is marked opaque, and is compared as it is.
  let origins = null;
  if (keepTexts) {
    const markedNormaliser = makeNormaliser({ ...facts, marks: true });
    const texts = {};
    const opaque = (digest) => `${ORIGIN_MARKS.opaqueOpen}${digest}${ORIGIN_MARKS.opaqueClose}`;
    const markedDigest = (bytes) => {
      if (!bytes || bytes.length === 0) return opaque('empty');
      const text = textOf(bytes);
      if (text === null) return opaque(`bin:${short(bytes)}`);
      const markedText = markedNormaliser.norm(text);
      const plainText = stripMarks(markedText);
      if (plainText.length > KEPT_TEXT_CHARS) return opaque(short(plainText));
      const key = short(markedText);
      texts[key] = markedText;
      return `${ORIGIN_MARKS.digestOpen}${key}.${short(plainText)}${ORIGIN_MARKS.digestClose}`;
    };
    origins = { marked: describe(markedNormaliser, markedDigest), texts };
  }
  return {
    timedOut: Boolean(r.timedOut),
    ...plain,
    ...(origins ? { origins } : {}),
    volatileHits: Object.fromEntries(Object.entries(plainNormaliser.hits).sort(([x], [y]) => (x < y ? -1 : 1))),
  };
}

/** Records every scenario (or those named) on a plugin folder, `jobs` at a time. */
async function record(plugin, { scenarios = SCENARIOS, jobs = 8, root, onScenario, texts = false } = {}) {
  const stateBefore = treeState(plugin);
  const out = {};
  const queue = scenarios.slice();
  const worker = async () => {
    while (queue.length) {
      const scenario = queue.shift();
      const t0 = Date.now();
      out[scenario.id] = await recordScenario(plugin, scenario, { root, texts });
      if (onScenario) onScenario(scenario.id, Date.now() - t0, out[scenario.id]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, scenarios.length)) }, worker));
  if (treeState(plugin) !== stateBefore) throw new Error(`a scenario changed the reference tree ${plugin}: a command line wrote into its own plugin folder`);
  const ordered = {};
  for (const s of scenarios) ordered[s.id] = out[s.id];
  return { format: FORMAT, platform: process.platform, scenarios: ordered };
}

// A scenario's `problems` are read only where they are a list: one of another kind is not of the recorded shape, and the comparison
// refuses it (shapeOf).
// A malformed problem (e.g. { toString: null }) is already a shape refusal. Do not coerce it and lose the report on intact parts.
const problemsOf = (recording) => Object.entries(recording.scenarios).flatMap(([id, s]) => (s && Array.isArray(s.problems) ? s.problems.filter(isText).map((p) => `${id}: ${p}`) : []));

// ---------------------------------------------------------------------------------------------------------------------------
// Comparison. A difference is { scenario, part, change: 'added' | 'removed' | 'changed' | 'moved', subject, before, after }: `subject` names what
// differs (a request's line, with ` headers`, ` body`, ` status`, … for a changed field; an output line; a file's path; `exit`), and
// `before` / `after` are the two values (null on the side that does not have it). An approved entry names all of them.

// Longest common subsequence of two key lists: the pairs [i, j] kept in order. Quadratic, which the recorded lists (hundreds) allow.
function lcs(a, b) {
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { pairs.push([i, j]); i += 1; j += 1; } else if (table[i + 1][j] >= table[i][j + 1]) i += 1; else j += 1;
  }
  return pairs;
}

function sequenceDiff(scenario, part, a, b, { key = (x) => x, subject = (x) => x, value = (x) => x, fields = null } = {}) {
  const out = [];
  const pairs = lcs(a.map(key), b.map(key));
  let i = 0;
  let j = 0;
  const flush = (ti, tj) => {
    for (; i < ti; i += 1) out.push({ scenario, part, change: 'removed', subject: subject(a[i]), before: value(a[i]), after: null, at: i, item: a[i] });
    for (; j < tj; j += 1) out.push({ scenario, part, change: 'added', subject: subject(b[j]), before: null, after: value(b[j]), at: j, item: b[j] });
  };
  for (const [pi, pj] of pairs) {
    flush(pi, pj);
    if (fields) for (const d of fields(a[pi], b[pj])) out.push({ scenario, part, change: 'changed', at: pj, ...d });
    i = pi + 1;
    j = pj + 1;
  }
  flush(a.length, b.length);
  return out;
}

const REQUEST_FIELDS = ['headers', 'status', 'how', 'arrived', 'fault', 'timeouts', 'waits'];
function requestFields(a, b) {
  const out = [];
  for (const field of REQUEST_FIELDS) {
    const x = a[field] === undefined ? null : a[field];
    const y = b[field] === undefined ? null : b[field];
    if (JSON.stringify(x) !== JSON.stringify(y)) out.push({ subject: `${b.line} ${field}`, before: x, after: y });
  }
  return out;
}
const requestValue = (r) => short(JSON.stringify(r));

// The requests in dispatch order. A request is the same request when
// its line and body are; its other fields are compared with its counterpart.
// A request removed and one added with the same line and body, anywhere in the scenario, is one request that moved (the requests between
// them may have changed too, a wait that went with the position for one); with the same line at the same place and another body, it is
// one request whose body changed.
function requestDiff(scenario, base, head, value = requestValue) {
  const key = (r) => `${r.line}\u0000${r.body}`;
  const all = sequenceDiff(scenario, 'requests', base, head, { key, subject: (r) => r.line, value, fields: requestFields });
  const movedTo = new Map();
  const taken = new Set();
  for (const rm of all.filter((d) => d.change === 'removed')) {
    const ad = all.find((d) => d.change === 'added' && !taken.has(d) && key(d.item) === key(rm.item));
    if (ad) { taken.add(ad); movedTo.set(rm, ad); }
  }
  const diffs = [];
  for (const d of all) {
    if (taken.has(d)) continue;
    if (!movedTo.has(d)) { diffs.push(d); continue; }
    const ad = movedTo.get(d);
    diffs.push({ scenario, part: 'requests', change: 'moved', subject: d.item.line, before: d.at, after: ad.at });
    for (const f of requestFields(d.item, ad.item)) diffs.push({ scenario, part: 'requests', change: 'changed', at: ad.at, ...f });
  }
  const out = [];
  for (let k = 0; k < diffs.length; k += 1) {
    const d = diffs[k];
    if (d.change !== 'removed') { out.push(d); continue; }
    // A run of removals followed by a run of additions: pair them by line, in order.
    let end = k;
    while (end < diffs.length && diffs[end].change === 'removed') end += 1;
    let addEnd = end;
    while (addEnd < diffs.length && diffs[addEnd].change === 'added') addEnd += 1;
    const removed = diffs.slice(k, end);
    const added = diffs.slice(end, addEnd);
    const usedAdded = new Set();
    for (const rm of removed) {
      const match = added.find((ad) => !usedAdded.has(ad) && ad.item.line === rm.item.line);
      if (!match) { out.push(rm); continue; }
      usedAdded.add(match);
      out.push({ scenario, part: 'requests', change: 'changed', subject: `${rm.item.line} body`, before: rm.item.body, after: match.item.body, at: match.at });
      for (const f of requestFields(rm.item, match.item)) out.push({ scenario, part: 'requests', change: 'changed', at: match.at, ...f });
    }
    for (const ad of added) if (!usedAdded.has(ad)) out.push(ad);
    k = addEnd - 1;
  }
  return out;
}

const TEXT_PARTS = ['unmatched', 'tokens', 'retries', 'spawns', 'waits', 'stdout', 'stderr', 'problems'];

// ---------------------------------------------------------------------------------------------------------------------------
// The recorded shape, as ONE table (RECORDED_SHAPE): for each level of a recording, the own keys it must hold, those it may hold, and
// the shape of each value. It is read before any comparison, and every comparison path is chosen from it and from nothing else:
//   - the recording itself (recordingProblems) is read first (compareRenumbered): one this recorder does not write now — another
//     format, a platform it does not run on, no scenario, a scenario it does not define, a key it never writes — is not compared at
//     all (exit 2, no result line);
//   - each scenario (shapeOf) is either the recorder's standalone absence marker (`absent` alone: the entry script is not in that
//     tree, so the scenario did not run; recordScenario) or a run with every part the recorder writes (recordScenario, inspectRun),
//     plain and marked by origin, each of its kind. Anything else is refused (the comparison fails), and a part it leaves out is never
//     read as empty.
// A key is a recording's OWN key (`has`, ownKeys), never one found through a prototype: a field named after a property every object
// inherits (`valueOf`, `toString`, `__proto__`) is undeclared like any other, so refused, and a file of that name is a file. A key
// whose value is undefined is one JSON cannot hold, so it is not there. A text is read in its MODE (TEXT_MODES) before any mark is
// stripped: a plain text holds no origin mark; a marked text holds marks only as whole recorder spans (ORIGIN_MARKS) — none unmatched,
// none nested, none around something the recorder never writes there; a kept text holds ordinal spans only (a digest is computed over
// a kept text, never inside one).
//
//   level      must hold                                     may hold               value shape
//   recording  format, platform, scenarios                   commit                 FORMAT; win32 | linux | darwin; a non-empty
//                                                                                   map of scenario ids this recorder defines (each
//                                                                                   scenario: absent or run); 40 or 64 hex
//   absent     absent                                        -                      a non-empty text
//   run        exit, timedOut, requests, unmatched, tokens,  volatileHits, origins  null | integer; boolean; [request]; [plain
//              retries, spawns, waits, stdout, stderr,                              text] each; null | [plain text]; map plain
//              problems, fileOps, files                                             name -> plain text; map VOLATILE_IDS ->
//                                                                                   count; origins
//   request    line, headers, body, status, how, arrived     bodyText, fault,       text; [text]; null | text; null | number;
//                                                            timeouts, waits        text; text | number; text; number; number;
//                                                                                   [text] (texts in the mode of their run part)
//   origins    marked, texts                                 -                      marked; map 16 hex -> kept text whose digest
//                                                                                   is its key
//   marked     requests, unmatched, tokens, retries, spawns, -                      as in run, every text marked
//              waits, stdout, stderr, problems, fileOps,
//              files
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const has = (object, key) => own(object, key) && object[key] !== undefined;
const ownKeys = (object) => Object.keys(object).filter((key) => object[key] !== undefined);
const isMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string';
const MARK_CHARACTER = /[\uE000-\uE005]/;
// The spans the recorder writes (see ORIGIN_MARKS and recordScenario's `markedDigest`): an ordinal name, a digest over a kept text
// (`<16 hex of the marked text>.<16 hex of the plain text>`), and an opaque digest (`empty`, `bin:<16 hex>` or `<16 hex>`).
const ORDINAL_SPAN = new RegExp(`\\uE000<(?:${ORDINAL_LABELS}) \\d+(?: [a-z]+)*>\\uE001`, 'g');
const RECORDER_SPAN = new RegExp(`${ORDINAL_SPAN.source}|\\uE002[0-9a-f]{16}\\.[0-9a-f]{16}\\uE003|\\uE004(?:empty|bin:[0-9a-f]{16}|[0-9a-f]{16})\\uE005`, 'g');
// One pass removes every well-formed span; a mark left after it is unmatched, nested, or around something that is not such a span.
const TEXT_MODES = {
  plain: (text) => !MARK_CHARACTER.test(text),
  marked: (text) => !MARK_CHARACTER.test(text.replace(RECORDER_SPAN, '')),
  kept: (text) => !MARK_CHARACTER.test(text.replace(ORDINAL_SPAN, '')),
};
const MODE_PROBLEM = {
  plain: 'holds an origin mark character, so where a span came from is ambiguous',
  marked: 'holds origin marks that are not well formed (a mark unmatched, nested, or not around a span the recorder writes)',
  kept: 'holds origin marks that are not well formed (a kept text holds recorder names only)',
};

// The value shapes: (value, mode) => null when the value is of its shape, else a phrase saying what it is instead, or a list of whole
// problems for a level checked inside it.
const textShape = (value, mode) => (!isText(value) ? 'is not a text' : TEXT_MODES[mode](value) ? null : MODE_PROBLEM[mode]);
const textsShape = (kind) => (value, mode) => (!Array.isArray(value) || !value.every(isText) ? `is not ${kind}` : value.every((text) => TEXT_MODES[mode](text)) ? null : MODE_PROBLEM[mode]);
const SHAPES = {
  text: textShape,
  nullOrText: (value, mode) => (value === null ? null : textShape(value, mode)),
  textOrNumber: (value, mode) => (typeof value === 'number' ? null : textShape(value, mode)),
  number: (value) => (typeof value === 'number' ? null : 'is not a number'),
  nullOrNumber: (value) => (value === null || typeof value === 'number' ? null : 'is not null or a number'),
  texts: textsShape('a list of texts'),
  nullOrTexts: (value, mode) => (value === null ? null : textsShape('null or a list of texts')(value, mode)),
  exit: (value) => (value === null || Number.isInteger(value) ? null : 'is not null or an exit code'),
  timedOut: (value) => (typeof value === 'boolean' ? null : 'is not true or false'),
  requests: (value, mode) => {
    if (!Array.isArray(value)) return 'are not a list of requests';
    for (const [i, request] of value.entries()) {
      const why = isMap(request) ? problemsAt(request, 'request', mode, requestSay(i + 1))[0] : `request ${i + 1} is not a request`;
      if (why) return `are not of the recorded shape: ${why}`;
    }
    return null;
  },
  files: (value, mode) => {
    if (!isMap(value) || !ownKeys(value).every((name) => isText(value[name]))) return 'is not a map of name to text';
    return ownKeys(value).every((name) => TEXT_MODES[mode](name) && TEXT_MODES[mode](value[name])) ? null : MODE_PROBLEM[mode];
  },
  volatileHits: (value) => {
    if (!isMap(value) || !ownKeys(value).every((rule) => Number.isInteger(value[rule]) && value[rule] >= 0)) return 'are not a map of rule to count';
    const unknown = ownKeys(value).filter((rule) => !VOLATILE_IDS.includes(rule));
    return unknown.length ? `hold a rule the recorder never writes: ${unknown.join(', ')}` : null;
  },
  // A run's origins are read apart (originsProblems), so that a problem in them is a problem of its origins.
  origins: () => null,
  marked: (value) => (isMap(value) ? problemsAt(value, 'marked', 'marked', SAY.marked) : ['its origins hold no marked parts of the recorded shape']),
  kept: (value) => {
    if (!isMap(value) || !ownKeys(value).every((key) => isText(value[key]))) return 'are not a map of digest to text';
    for (const key of ownKeys(value)) {
      if (!/^[0-9a-f]{16}$/.test(key) || short(value[key]) !== key) return `are not of the recorded shape: a content digest (${key}) does not match its kept text`;
      if (!TEXT_MODES.kept(value[key])) return MODE_PROBLEM.kept;
    }
    return null;
  },
  format: (value) => (value === FORMAT ? null : `is not ${FORMAT}, the format this recorder writes (${JSON.stringify(value)})`),
  platform: (value) => (PLATFORMS.has(value) ? null : `is not one this recorder runs on (${JSON.stringify(value)})`),
  scenarios: (value) => {
    if (!isMap(value)) return 'are not a map of scenario to its recording';
    if (!ownKeys(value).length) return 'are none: a recording holds at least one scenario';
    const unknown = ownKeys(value).filter((id) => !SCENARIOS.some((s) => s.id === id));
    return unknown.length ? `hold scenarios this recorder does not define: ${unknown.join(', ')}` : null;
  },
  commit: (value) => (isText(value) && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value) ? null : 'is not a commit'),
};
const COMPARED_PARTS = ['requests', ...TEXT_PARTS, 'fileOps', 'files'];
const RECORDED_SHAPE = {
  recording: { required: { format: SHAPES.format, platform: SHAPES.platform, scenarios: SHAPES.scenarios }, optional: { commit: SHAPES.commit } },
  absent: { required: { absent: (value) => (isText(value) && value ? null : 'does not name an entry script') }, optional: {} },
  run: {
    required: {
      exit: SHAPES.exit,
      timedOut: SHAPES.timedOut,
      requests: SHAPES.requests,
      ...Object.fromEntries(TEXT_PARTS.map((part) => [part, SHAPES.texts])),
      fileOps: SHAPES.nullOrTexts,
      files: SHAPES.files,
    },
    optional: { volatileHits: SHAPES.volatileHits, origins: SHAPES.origins },
  },
  request: {
    required: { line: SHAPES.text, headers: SHAPES.texts, body: SHAPES.nullOrText, status: SHAPES.nullOrNumber, how: SHAPES.text, arrived: SHAPES.textOrNumber },
    optional: { bodyText: SHAPES.text, fault: SHAPES.number, timeouts: SHAPES.number, waits: SHAPES.texts },
  },
  origins: { required: { marked: SHAPES.marked, texts: SHAPES.kept }, optional: {} },
  marked: {
    required: Object.fromEntries(COMPARED_PARTS.map((part) => [part, part === 'requests' ? SHAPES.requests : part === 'fileOps' ? SHAPES.nullOrTexts : part === 'files' ? SHAPES.files : SHAPES.texts])),
    optional: {},
  },
};
// How each level names a problem: a key it lacks, a key it never holds, a value of another shape.
const SAY = {
  recording: { missing: (key) => `it has no ${key}`, undeclared: (key) => `it has a key this recorder never writes: ${key}`, why: (key, phrase) => `its ${key} ${phrase}` },
  run: { missing: (key) => `it has no ${key}`, undeclared: (key) => `it has a part the recorder never writes: ${key}`, why: (key, phrase) => `its ${key} ${phrase}` },
  marked: { missing: (key) => `it has no marked ${key}`, undeclared: (key) => `it has a marked part the recorder never writes: ${key}`, why: (key, phrase) => `its marked ${key} ${phrase}` },
  origins: {
    missing: (key) => (key === 'marked' ? 'its origins hold no marked parts of the recorded shape' : 'its origins hold no kept texts'),
    undeclared: (key) => `its origins hold a key the recorder never writes: ${key}`,
    why: (key, phrase) => `its kept texts ${phrase}`,
  },
};
const requestSay = (n) => ({ missing: (key) => `request ${n} has no ${key}`, undeclared: (key) => `request ${n} has a field the recorder never writes: ${key}`, why: (key, phrase) => `request ${n}'s ${key} ${phrase}` });

// The problems of `value` (a map) at `level` of RECORDED_SHAPE, its texts read in `mode`: each key it must hold and lacks, each own key
// the level does not declare, each value not of its shape. The only reader of the table.
function problemsAt(value, level, mode, say) {
  const { required, optional } = RECORDED_SHAPE[level];
  const out = [];
  for (const key of Object.keys(required)) if (!has(value, key)) out.push(say.missing(key));
  for (const key of ownKeys(value)) {
    const shape = own(required, key) ? required[key] : own(optional, key) ? optional[key] : null;
    if (!shape) { out.push(say.undeclared(key)); continue; }
    const why = shape(value[key], mode);
    if (Array.isArray(why)) out.push(...why);
    else if (why) out.push(say.why(key, why));
  }
  return out;
}

// Why a recording is not one this recorder writes now, as a list (empty when it is). Its scenarios are read apart (shapeOf).
const recordingProblems = (recording) => (isMap(recording) ? problemsAt(recording, 'recording', 'plain', SAY.recording) : ['it is not a recording']);

/**
 * The shape of a recording's scenario: { kind: 'missing' } (not in that recording), { kind: 'absent' } (did not run), { kind: 'run' }
 * (a run of the recorded shape whose origins are proven), or { kind: 'refused', plain, origins } with the reasons it is neither — `plain`
 * for its plain parts, `origins` for its origins — each a list (empty when that half holds).
 */
function shapeOf(s) {
  const shape = plainShapeOf(s);
  if (shape.kind === 'missing' || shape.kind === 'absent') return shape;
  // An absence marker beside other keys, or a value that is no scenario, has no origins to read: its plain reason is the whole of it.
  if (!isMap(s) || has(s, 'absent')) return { ...shape, origins: [] };
  const origins = originsProblems(s);
  // The evidence is read only from a run whose plain and marked parts are both of the recorded shape.
  if (shape.kind === 'run' && !origins.length) {
    const why = originEvidence(s);
    if (why) origins.push(why);
  }
  return shape.kind === 'run' && !origins.length ? shape : { kind: 'refused', plain: shape.plain || [], origins };
}

// The plain half of shapeOf: { kind: 'missing' | 'absent' | 'run' }, or { kind: 'refused', plain } with the reasons.
function plainShapeOf(s) {
  if (s === undefined) return { kind: 'missing' };
  if (!isMap(s)) return { kind: 'refused', plain: ['it is not a scenario'] };
  if (has(s, 'absent')) {
    const others = ownKeys(s).filter((key) => !own(RECORDED_SHAPE.absent.required, key));
    const plain = [];
    if (RECORDED_SHAPE.absent.required.absent(s.absent)) plain.push('its absence marker does not name an entry script');
    if (others.length) plain.push(`it holds an absence marker beside the parts of a run (${others.join(', ')})`);
    return plain.length ? { kind: 'refused', plain } : { kind: 'absent' };
  }
  const plain = problemsAt(s, 'run', 'plain', SAY.run);
  return plain.length ? { kind: 'refused', plain } : { kind: 'run' };
}

// Why a run's origins are not of the recorded shape, as a list. Without them, or with origins not of the shape the recorder writes,
// nothing can tell literal text from a recorder id or digest that reads the same, so nothing about the run is proven — whatever its plain
// parts say.
function originsProblems(s) {
  if (!has(s, 'origins') || s.origins === null) return ['it was recorded without its texts, so where its spans came from is not known'];
  if (!isMap(s.origins)) return ['its origins are not of the recorded shape'];
  return problemsAt(s.origins, 'origins', 'marked', SAY.origins);
}

// The differences of one compared part of two runs of the recorded shape (or two projections of them, `tagged`), in the order
// compareScenario lists them.
function partDifferences(id, part, a, b, tagged) {
  const [x, y] = [a[part], b[part]];
  if (part === 'exit') return x === y ? [] : [{ scenario: id, part: 'exit', change: 'changed', subject: 'exit', before: x, after: y }];
  if (part === 'timedOut') return x === y ? [] : [{ scenario: id, part: 'exit', change: 'changed', subject: 'timed out', before: x, after: y }];
  // A request's value is the plain request's digest in both modes, so an approved entry names a request the same way in both.
  if (part === 'requests') return requestDiff(id, x, y, tagged ? (r) => requestValue(unmarkDeep(r)) : requestValue);
  if (part === 'fileOps') {
    if ((x === null) !== (y === null)) return [{ scenario: id, part: 'fileOps', change: 'changed', subject: 'fileOps recorded', before: x !== null, after: y !== null }];
    return x === null ? [] : sequenceDiff(id, 'fileOps', x, y);
  }
  if (part !== 'files') return sequenceDiff(id, part, x, y);
  // Files in the order of their plain names, so a comparison by origin lists them as a plain one does. A file is looked up by its own
  // name only: a file named `toString` is not the function every object inherits.
  const byPlainName = (p, q) => {
    const [m, n] = [stripMarks(p), stripMarks(q)];
    return m < n ? -1 : m > n ? 1 : p < q ? -1 : p > q ? 1 : 0;
  };
  const fileOf = (files, name) => (own(files, name) ? files[name] : undefined);
  const out = [];
  for (const name of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort(tagged ? byPlainName : undefined)) {
    const [before, after] = [fileOf(x, name), fileOf(y, name)];
    if (before === after) continue;
    out.push({ scenario: id, part: 'files', change: before === undefined ? 'added' : after === undefined ? 'removed' : 'changed', subject: name, before: before === undefined ? null : before, after: after === undefined ? null : after });
  }
  return out;
}
const RUN_COMPARED = ['exit', 'timedOut', ...COMPARED_PARTS];

// The raw record of what differs in a scenario one side of which is not of the recorded shape. A compared part that is of its recorded
// shape on BOTH sides is compared as any part is (partDifferences): its lines, requests and files one by one. A part that is not — left
// out on a side, of another kind, holding marks — is named once, as a part, with a digest of each side's value (null on a side that does
// not have it, never an empty part in its place); so is every other key. Its origins are not compared.
function rawDifferences(id, a, b) {
  if (!isMap(a) || !isMap(b)) {
    const shown = (s) => (s === undefined ? null : short(JSON.stringify(s)));
    return JSON.stringify(a) === JSON.stringify(b) ? [] : [{ scenario: id, part: 'scenario', change: 'changed', subject: id, before: shown(a), after: shown(b) }];
  }
  const intact = (key) => own(RECORDED_SHAPE.run.required, key) && [a, b].every((s) => has(s, key) && RECORDED_SHAPE.run.required[key](s[key], 'plain') === null);
  const keys = [...new Set([...ownKeys(a), ...ownKeys(b)])].filter((key) => key !== 'origins' && key !== 'volatileHits');
  // An invalid part can be parseable JSON yet too deep to serialize. Keep its failure distinct from both a missing part and a digest.
  const notSerializable = Symbol('not serializable');
  const valueOf = (s, key) => {
    if (!has(s, key)) return null;
    try { return short(JSON.stringify(s[key])); } catch { return notSerializable; }
  };
  const shown = (value) => (value === notSerializable ? '<not serializable>' : value);
  const out = [];
  for (const key of keys) {
    if (intact(key)) { out.push(...partDifferences(id, key, a, b, false).map(({ item, ...d }) => d)); continue; }
    const [x, y] = [valueOf(a, key), valueOf(b, key)];
    if (x === y && x !== notSerializable) continue;
    const part = key === 'timedOut' ? 'exit' : own(RECORDED_SHAPE.run.required, key) ? key : 'scenario';
    out.push({ scenario: id, part, change: x === null ? 'added' : y === null ? 'removed' : 'changed', subject: `${id} ${key}`, before: shown(x), after: shown(y) });
  }
  return out;
}

// `tagged`: `a` and `b` are projections marked by origin (projectionOf; see "Comparison by origin" below). Equality is decided on them,
// marks included, and only the differences found are rendered plain (renderTagged). Without `tagged`, a side that is not of the recorded
// shape (plainShapeOf) is compared part by part (rawDifferences) rather than read as if its missing parts were empty.
function compareScenario(id, a, b, { tagged = false } = {}) {
  if (!tagged) {
    const [ka, kb] = [plainShapeOf(a).kind, plainShapeOf(b).kind];
    if (ka === 'refused' || kb === 'refused') return rawDifferences(id, a, b);
    if (ka === 'missing' || kb === 'missing') {
      if (ka === kb) return [];
      return [{ scenario: id, part: 'scenario', change: kb === 'missing' ? 'removed' : 'added', subject: id, before: ka === 'missing' ? null : short(JSON.stringify(a)), after: kb === 'missing' ? null : short(JSON.stringify(b)) }];
    }
    if (ka === 'absent' || kb === 'absent') {
      if (JSON.stringify(a) === JSON.stringify(b)) return [];
      return [{ scenario: id, part: 'scenario', change: 'changed', subject: `${id} entry script`, before: ka === 'absent' ? `absent ${a.absent}` : short(JSON.stringify(a)), after: kb === 'absent' ? `absent ${b.absent}` : short(JSON.stringify(b)) }];
    }
  }
  const out = RUN_COMPARED.flatMap((part) => partDifferences(id, part, a, b, tagged));
  return tagged ? renderTagged(out) : out.map(({ item, ...d }) => d);
}

// The differences of a comparison by origin, rendered plain once they are decided: the subject and the two values with the marks
// dropped. A difference whose two sides render alike — a value that changed only in where its spans came from, or a line removed and
// the same line added — is a change of origin: it is marked `origin: 'changed'`, and the report says so (describe).
function renderTagged(list) {
  const out = list.map(({ item, ...d }) => ({ ...d, subject: unmarkDeep(d.subject), before: unmarkDeep(d.before), after: unmarkDeep(d.after) }));
  const alike = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  for (const d of out) if (d.change === 'changed' && alike(d.before, d.after)) d.origin = 'changed';
  const paired = new Set();
  for (const removed of out.filter((d) => d.change === 'removed')) {
    const added = out.find((d) => d.change === 'added' && !paired.has(d) && d.part === removed.part && d.subject === removed.subject && alike(d.after, removed.before));
    if (!added) continue;
    paired.add(added);
    removed.origin = 'changed';
    added.origin = 'changed';
  }
  return out;
}

// The plain raw record of what differs between two recordings, scenario by scenario. It proves nothing (compareRenumbered decides).
function compare(base, head) {
  if (base.format !== head.format) throw new Error(`recordings of different formats (${base.format}, ${head.format}) cannot be compared`);
  if (base.platform !== head.platform) throw new Error(`recordings of different platforms (${base.platform}, ${head.platform}) cannot be compared`);
  const ids = [...new Set([...Object.keys(base.scenarios), ...Object.keys(head.scenarios)])];
  const of = (recording, id) => (own(recording.scenarios, id) ? recording.scenarios[id] : undefined);
  return ids.flatMap((id) => compareScenario(id, of(base, id), of(head, id)));
}

// ---------------------------------------------------------------------------------------------------------------------------
// Comparison by origin, and renumbering. makeNormaliser names an id by the order it first appears in a scenario (`<id 3>`), so a request
// added BEFORE the ids — a read added at the start of an apply — renames every id after it, and each later request, line and file that
// holds one differs although only the names changed. compareRenumbered proves such a renaming before it uses it, and only then.
//
// It compares ONE projection of each side (projectionOf): the parts marked by origin (`origins`, kept by a recording made with its
// texts; see ORIGIN_MARKS), in which every span is literal text, a recorder id, a digest over a kept text, or an opaque digest. Equality
// is decided on that projection, marks included, for every part — requests, every text part, file names and file contents — on both
// sides, and only the differences found are rendered plain (renderTagged). So literal text and a recorder id or digest that print alike
// are still different, a scenario whose plain parts are equal is still compared by origin, and a difference that renders alike on both
// sides is reported as a change of origin. The projection is trusted only when its evidence holds (originEvidence). Where the two
// projections differ, a renaming of ids may explain part of it (renameScenario):
//   1. it pairs what the two projections share once every recorder name is blanked (`<id #>`, keeping its label and suffix): the
//      requests in dispatch order by line and by the blanked text behind the body digest, the lines of every text part in order, the
//      files by blanked name and content;
//   2. it reads, place by place in each pair, which name of the head stands for which name of the base — the MAPPING — and refuses the
//      renaming when one name of the head stands for two of the base, or two of the head for one (it is one-to-one, per kind of name);
//   3. it renames only the recorder ids of the head's projection (a name the base never had is `<id new N>`), recomputes each digest
//      over a kept text from its renamed text with the marks kept — so a literal that changed inside the text, or a span whose origin
//      changed, still changes the digest — leaves literal text and opaque digests as they are, and compares the result with the base's
//      projection by origin as above.
// What is left is a difference like any other: an added read is still added, a changed body still changed, and the approved list must
// explain it. A renaming that is refused (not one-to-one, two files of one name, origins missing or not proven) is not applied: no
// renaming is certified, every raw difference stays, and the verdict fails. This keeps the recorder's own rule — an id is known only by
// the places it appears: a one-to-one renaming keeps every id's places, and an id used in another place either breaks the mapping or is
// left as a difference.
const RECORDER_ORDINAL = new RegExp(`\\uE000<(${ORDINAL_LABELS}) (\\d+)((?: [a-z]+)*)>\\uE001`, 'g');
const RECORDER_DIGEST = /\uE002([0-9a-f]{16})\.([0-9a-f]{16})\uE003/g;
const ordinalKind = (label) => (label === 'record' ? 'record' : label.endsWith('document') ? 'document' : 'id');
// Blanked recorder names keep their marks, so a blanked recorder name never equals literal text that reads the same.
const blankOrdinals = (text) => String(text).replace(RECORDER_ORDINAL, (m, label, n, rest) => `${ORIGIN_MARKS.open}<${label} #${rest}>${ORIGIN_MARKS.close}`);
const ordinalsIn = (text) => [...String(text).matchAll(RECORDER_ORDINAL)].map((m) => `${ordinalKind(m[1])} ${m[2]}`);
const digestKeysIn = (text) => [...String(text).matchAll(RECORDER_DIGEST)].map((m) => m[1]);
// The compared parts a recording's marks are checked against, and renamed: the requests' normalised fields, every text part, the files.
const MARKED_TEXT_PARTS = [...TEXT_PARTS, 'fileOps'];
const unmarkDeep = (value) => (typeof value === 'string' ? stripMarks(value)
  : Array.isArray(value) ? value.map(unmarkDeep)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [stripMarks(k), unmarkDeep(v)])) : value);
const comparedParts = (s) => ({ requests: s.requests, ...Object.fromEntries(MARKED_TEXT_PARTS.map((part) => [part, s[part]])), files: s.files });
const projectionOf = (s) => ({ exit: s.exit, timedOut: s.timedOut, ...comparedParts(s.origins.marked) });

// Why a recording's origins cannot be trusted, or null when they can: its marked parts, with the marks dropped, must be exactly its
// plain parts; and every digest over a kept text must name a kept text whose digest is its first half and whose text without the marks
// digests to its second half. It is read only from a run whose plain and marked parts are of the recorded shape (shapeOf), so its plain
// texts hold no mark and its marked texts hold only whole recorder spans: stripping them here cannot hide a mark that was not one.
function originEvidence(s) {
  // A literal "<id 1>.txt" and "\uE000<id 1>\uE001.txt" are distinct keys until unmarkDeep rebuilds the file map.
  const filenames = Object.keys(s.origins.marked.files);
  if (new Set(filenames.map(stripMarks)).size !== filenames.length) return 'two of its marked files have the same name after stripping origin marks';
  if (JSON.stringify(unmarkDeep(comparedParts(s.origins.marked))) !== JSON.stringify(comparedParts(s))) return 'its marked parts do not reduce to its plain parts';
  const texts = s.origins.texts;
  for (const [, key, plain] of JSON.stringify(comparedParts(s.origins.marked)).matchAll(RECORDER_DIGEST)) {
    const text = own(texts, key) ? texts[key] : undefined;
    if (typeof text !== 'string') return `a content digest (${key}) has no kept text`;
    if (short(text) !== key || short(stripMarks(text)) !== plain) return `a content digest (${key}) does not match its kept text`;
  }
  return null;
}

// The renaming of the head's projection `mb` onto the base's `ma` (step 1 to 3 above), with the kept texts `ta` and `tb` (each digest
// has its text: originEvidence held): null when no name needs renaming, { refused } when it cannot be applied, else { head, proof }.
function renameScenario(ma, mb, ta, tb) {
  // A value blanked, each recorder digest in it standing for its own blanked text.
  const blankIn = (texts) => (value) => blankOrdinals(String(value).replace(RECORDER_DIGEST, (d, key) => `${ORIGIN_MARKS.digestOpen}<text ${short(blankOrdinals(texts[key]))}>${ORIGIN_MARKS.digestClose}`));
  const blankA = blankIn(ta);
  const blankB = blankIn(tb);
  const toBase = new Map();
  const toHead = new Map();
  const conflicts = [];
  const link = (x, y) => {
    if (toBase.has(y) && toBase.get(y) !== x) conflicts.push(`<${y}> of the head stands for <${toBase.get(y)}> and <${x}> of the base`);
    else if (toHead.has(x) && toHead.get(x) !== y) conflicts.push(`<${x}> of the base is <${toHead.get(x)}> and <${y}> of the head`);
    else { toBase.set(y, x); toHead.set(x, y); }
  };
  // Two values equal once blanked: their names place by place, then the names in the texts behind their digests.
  const pair = (x, y, depth = 0) => {
    const ys = ordinalsIn(y);
    ordinalsIn(x).forEach((name, i) => link(name, ys[i]));
    if (depth) return;
    const dy = digestKeysIn(y);
    digestKeysIn(x).forEach((d, i) => { if (dy[i] !== undefined) pair(ta[d], tb[dy[i]], 1); });
  };
  const pairLists = (xs, ys) => {
    for (const [i, j] of lcs(xs.map(blankA), ys.map(blankB))) pair(xs[i], ys[j]);
  };
  const requestKey = (blank) => (r) => `${blank(r.line)}\u0000${r.body === null ? '' : blank(r.body)}`;
  for (const [i, j] of lcs(ma.requests.map(requestKey(blankA)), mb.requests.map(requestKey(blankB)))) {
    const x = ma.requests[i];
    const y = mb.requests[j];
    pair(x.line, y.line);
    if (x.body !== null) pair(x.body, y.body);
    pairLists(x.headers, y.headers);
  }
  // Every part is a list (shapeOf), but fileOps, which is null where the file-system calls were not recorded: nothing in it to pair.
  for (const part of MARKED_TEXT_PARTS) if (ma[part] !== null && mb[part] !== null) pairLists(ma[part], mb[part]);
  const unused = new Map();
  for (const name of Object.keys(mb.files)) {
    const key = `${blankB(name)}\u0000${blankB(mb.files[name])}`;
    if (!unused.has(key)) unused.set(key, []);
    unused.get(key).push(name);
  }
  for (const name of Object.keys(ma.files)) {
    const list = unused.get(`${blankA(name)}\u0000${blankA(ma.files[name])}`);
    if (!list || !list.length) continue;
    const other = list.shift();
    pair(name, other);
    pair(ma.files[name], mb.files[other]);
  }
  if (conflicts.length) return { refused: `the renaming is not one-to-one: ${conflicts[0]}${conflicts.length > 1 ? ` (and ${conflicts.length - 1} more)` : ''}` };
  const mapping = Object.fromEntries([...toBase].filter(([y, x]) => y !== x));
  if (!Object.keys(mapping).length) return null;
  const fresh = new Map();
  const counters = new Map();
  // Only a recorder id is renamed, keeping its label (its form) and its suffix: literal text and opaque digests are left as they are.
  const rename = (text) => String(text).replace(RECORDER_ORDINAL, (m, label, n, rest) => {
    const name = `${ordinalKind(label)} ${n}`;
    if (toBase.has(name)) return `${ORIGIN_MARKS.open}<${label} ${toBase.get(name).split(' ')[1]}${rest}>${ORIGIN_MARKS.close}`;
    if (!fresh.has(name)) {
      const kind = ordinalKind(label);
      counters.set(kind, (counters.get(kind) || 0) + 1);
      fresh.set(name, counters.get(kind));
    }
    return `${ORIGIN_MARKS.open}<${label} new ${fresh.get(name)}${rest}>${ORIGIN_MARKS.close}`;
  });
  // A digest over a kept text is recomputed over its renamed text, marks included, in the form the recorder gives it: equal to the
  // base's only when the two marked texts are equal, so every literal and every span's origin inside the text is compared too.
  const recomputed = new Map();
  const renamedDigest = (d, key, plainDigest) => {
    if (!recomputed.has(key)) {
      const text = rename(tb[key]);
      const plainNow = short(stripMarks(text));
      recomputed.set(key, { was: plainDigest, now: plainNow, span: `${ORIGIN_MARKS.digestOpen}${short(text)}.${plainNow}${ORIGIN_MARKS.digestClose}` });
    }
    return recomputed.get(key).span;
  };
  const renameValue = (value) => rename(String(value).replace(RECORDER_DIGEST, renamedDigest));
  const values = (list) => (Array.isArray(list) ? list.map(renameValue) : list);
  const files = Object.entries(mb.files).map(([name, value]) => [renameValue(name), renameValue(value)]);
  // Two files of the head that read the same once renamed (a renamed recorder name now spelt as another file's literal name) cannot both
  // be compared, nor reported apart: the renaming is not applied.
  if (new Set(files.map(([name]) => stripMarks(name))).size !== files.length) return { refused: 'the renaming gives two files of the head the same name' };
  const head = {
    exit: mb.exit,
    timedOut: mb.timedOut,
    requests: mb.requests.map((r) => ({
      ...r,
      line: renameValue(r.line),
      headers: values(r.headers),
      body: r.body === null ? null : renameValue(r.body),
      ...(r.bodyText !== undefined ? { bodyText: rename(r.bodyText) } : {}),
    })),
    ...Object.fromEntries(MARKED_TEXT_PARTS.map((part) => [part, values(mb[part])])),
    files: Object.fromEntries(files),
  };
  return { head, proof: { mapping, kept: toBase.size - Object.keys(mapping).length, newIds: fresh.size, digests: [...recomputed.values()].filter((r) => r.was !== r.now).length } };
}

// One scenario compared by origin: { differences, refused?, proof? }. The path is chosen from the shape of both sides (shapeOf), decided
// first, and from nothing else. The plain comparison (compareScenario without `tagged`) is only the raw record of what differs, kept and
// reported when the comparison by origin cannot be made; it is never a proof of equality. Every side that ran must be a run of the
// recorded shape with proven origins, whatever the other side holds: a side that is not — a part left out of its plain or its marked
// parts, a part of another kind, a key the recorder never writes, an absence marker beside the parts of a run, origins missing or not
// proven — refuses the scenario (every side's reasons are named), keeps the raw differences, and a refusal fails the verdict. Only a side
// that did not run — a scenario missing from one recording, or the absence marker alone (its entry script is not in that tree) — has no
// output whose origin needs proof.
function compareByOrigin(id, a, b) {
  const sides = [['base', shapeOf(a)], ['head', shapeOf(b)]];
  const reasons = sides.flatMap(([side, shape]) => (shape.kind !== 'refused' ? [] : [
    ...(shape.plain.length ? [`the ${side} recording is not of the recorded shape: ${shape.plain.join(', ')}`] : []),
    ...(shape.origins.length ? [`the ${side} recording's origins are not proven: ${shape.origins.join(', ')}`] : []),
  ]));
  if (reasons.length) return { differences: compareScenario(id, a, b), refused: reasons.join('; ') };
  // One side did not run: a difference of the scenario itself, which only the approved list can explain.
  if (!sides.every(([, shape]) => shape.kind === 'run')) return { differences: compareScenario(id, a, b) };
  const pa = projectionOf(a);
  const pb = projectionOf(b);
  // Plain equality is no reason to stop: only projections that agree by origin are equal.
  const unrenamed = compareScenario(id, pa, pb, { tagged: true });
  if (!unrenamed.length) return { differences: [] };
  const renaming = renameScenario(pa, pb, a.origins.texts, b.origins.texts);
  if (!renaming) return { differences: unrenamed };
  if (renaming.refused) return { differences: unrenamed, refused: renaming.refused };
  const differences = compareScenario(id, pa, renaming.head, { tagged: true });
  return { differences, proof: { ...renaming.proof, before: unrenamed.length, after: differences.length } };
}

/**
 * compare(), by origin, with each scenario's renaming of ids proven and applied first (see "Comparison by origin" above): { differences,
 * renumbered: [{ scenario, mapping (head name -> base name), kept, newIds, digests (recomputed and changed), before, after }], refused:
 * [{ scenario, reason }] }. A difference that is only a change of origin carries `origin: 'changed'`.
 * Both recordings are read against the recorded shape first (recordingProblems): one this recorder does not write now, two of different
 * platforms, or two that do not hold the same scenarios are not compared at all — it throws Unusable (exit 2, no result line).
 */
function compareRenumbered(base, head) {
  const unusable = [['base', base], ['head', head]].flatMap(([side, recording]) => {
    const problems = recordingProblems(recording);
    return problems.length ? [`the ${side} recording is not one this recorder writes: ${problems.join(', ')}`] : [];
  });
  if (unusable.length) throw new Unusable(unusable.join('; '));
  if (base.platform !== head.platform) throw new Unusable(`recordings of different platforms (${base.platform}, ${head.platform}) cannot be compared`);
  // A scenario one recording holds and the other does not was not recorded there (a recording of other --scenarios): nothing says what
  // it did, so the two are not compared. A scenario that did not run is in both, as its absence marker.
  const [inBase, inHead] = [ownKeys(base.scenarios), ownKeys(head.scenarios)];
  const only = (side, ids, other) => (ids.some((id) => !other.includes(id)) ? [`only the ${side} recording holds ${ids.filter((id) => !other.includes(id)).join(', ')}`] : []);
  const unpaired = [...only('base', inBase, inHead), ...only('head', inHead, inBase)];
  if (unpaired.length) throw new Unusable(`the two recordings do not hold the same scenarios (${unpaired.join('; ')}): record both with the same --scenarios`);
  const differences = [];
  const renumbered = [];
  const refused = [];
  for (const id of inBase) {
    const result = compareByOrigin(id, base.scenarios[id], head.scenarios[id]);
    if (result.refused) refused.push({ scenario: id, reason: result.refused });
    if (result.proof) renumbered.push({ scenario: id, ...result.proof });
    differences.push(...result.differences);
  }
  return { differences, renumbered, refused };
}

// ---------------------------------------------------------------------------------------------------------------------------
// The approved-changes list. Each entry approves an exact set of differences, and only those:
//   { id: 'CLI-<n>', unit, match: { scenarios: [ids], part, change, subject | subjectPattern, platform? }, before, after, count,
//     why, affected, changelog: '<line>' | null, test }
// A difference is explained by an entry when its scenario is listed, its part, change and subject are the entry's (a subjectPattern is a
// whole-subject pattern with no open-ended wildcard), and its before and after values are the entry's. The entry must explain exactly
// `count` differences IN EACH scenario it lists, counted per scenario and never pooled: fewer in one is stale there, more is over-broad
// there, and both fail. A difference two entries explain fails as ambiguous.
// PLATFORM. The programs a command line starts and the file-system calls it makes are the platform's (icacls on Windows, chmod elsewhere), so an entry about them is a record of ONE platform. Such an
// entry names it (`match.platform`: win32, linux or darwin) and applies to a comparison recorded there and to no other: elsewhere it explains nothing and is owed nothing (it is not stale), so that
// platform's own differences are UNEXPLAINED — the comparison fails — until entries recorded there are added. An entry without it applies everywhere. No other part of a comparison is relaxed.
// Entries are pinned (approved-changes.pins.json: id -> sha256 of the entry): an entry merged once is never edited or deleted.
// `access`: who may open a file left, taken out of `files` by a reader that asked for it (recordScenario `accessOf`).
const PARTS = new Set(['scenario', 'exit', 'requests', 'unmatched', 'tokens', 'retries', 'spawns', 'waits', 'stdout', 'stderr', 'fileOps', 'files', 'access', 'problems']);
const CHANGES = new Set(['added', 'removed', 'changed', 'moved']);
const ENTRY_FIELDS = ['id', 'unit', 'match', 'before', 'after', 'count', 'why', 'affected', 'changelog', 'test'];
const MATCH_FIELDS = ['scenarios', 'part', 'change', 'subject', 'subjectPattern', 'platform'];
// The platforms a recording is made on (process.platform).
const PLATFORMS = new Set(['win32', 'linux', 'darwin']);
// A pattern that holds one of these matches an open-ended run of anything, which would approve differences nobody looked at.
const OPEN_ENDED = /\.\*|\.\+|\.\{|\\S[*+{]|\\s[*+{]|\\w[*+{]|\\W[*+{]|\\D[*+{]|\[\^[^\]]*\][*+{]|\[\\s\\S\]|\[\\S\\s\]|\[\\d\\D\]|\[\\w\\W\]/;
const GENERIC_PROBES = ['', 'x', 'exit', 'GET /', 'POST /api/data/v9.2/x', 'a b c'];

// Keys sorted at every level, so the same entry always has the same text and the same pin.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
const pinOf = (entry) => sha(canonical(entry));

function validateApproved(list, { scenarioIds = SCENARIOS.map((s) => s.id) } = {}) {
  const problems = [];
  if (!list || typeof list !== 'object' || !Array.isArray(list.entries)) return ['the list must be an object with an `entries` array'];
  const known = new Set(scenarioIds);
  const ids = new Set();
  for (const [i, e] of list.entries.entries()) {
    const at = `entry ${i + 1}${e && e.id ? ` (${e.id})` : ''}`;
    if (!e || typeof e !== 'object') { problems.push(`${at}: not an object`); continue; }
    for (const field of ENTRY_FIELDS) if (!(field in e)) problems.push(`${at}: missing ${field}`);
    for (const field of Object.keys(e)) if (!ENTRY_FIELDS.includes(field)) problems.push(`${at}: unknown field ${field}`);
    if (typeof e.id !== 'string' || !/^CLI-\d+$/.test(e.id)) problems.push(`${at}: id must be CLI-<n>`);
    else if (ids.has(e.id)) problems.push(`${at}: id used twice`);
    ids.add(e.id);
    if (typeof e.unit !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(e.unit)) problems.push(`${at}: unit must be a lower-case slug`);
    for (const field of ['why', 'affected', 'test']) if (typeof e[field] !== 'string' || !e[field].trim()) problems.push(`${at}: ${field} must be text`);
    if (e.changelog !== null && (typeof e.changelog !== 'string' || !e.changelog.trim())) problems.push(`${at}: changelog must be a line or null`);
    if (!Number.isInteger(e.count) || e.count < 1) problems.push(`${at}: count must be the number of differences it explains (1 or more)`);
    for (const field of ['before', 'after']) if (!(field in e) || e[field] === undefined) problems.push(`${at}: ${field} must be the value (null when that side has none)`);
    const m = e.match;
    if (!m || typeof m !== 'object') { problems.push(`${at}: missing match`); continue; }
    for (const field of Object.keys(m)) if (!MATCH_FIELDS.includes(field)) problems.push(`${at}: unknown match field ${field}`);
    if (!Array.isArray(m.scenarios) || !m.scenarios.length || !m.scenarios.every((x) => typeof x === 'string')) problems.push(`${at}: match.scenarios must be a list of scenario ids`);
    else for (const s of m.scenarios) if (!known.has(s)) problems.push(`${at}: match.scenarios names an unknown scenario ${s}`);
    if (!PARTS.has(m.part)) problems.push(`${at}: match.part must be one of ${[...PARTS].join(', ')}`);
    if (!CHANGES.has(m.change)) problems.push(`${at}: match.change must be one of ${[...CHANGES].join(', ')}`);
    if (m.platform !== undefined && !PLATFORMS.has(m.platform)) problems.push(`${at}: match.platform must be the platform the entry was recorded on, one of ${[...PLATFORMS].join(', ')}`);
    // An exact subject may be the EMPTY line: the line after an output's last line end is a line of the output, and an output that is gone loses it too.
    const hasSubject = typeof m.subject === 'string';
    const hasPattern = typeof m.subjectPattern === 'string' && m.subjectPattern.length > 0;
    if (hasSubject === hasPattern) problems.push(`${at}: match needs exactly one of subject (the exact subject) and subjectPattern`);
    if (hasPattern) {
      const p = m.subjectPattern;
      let re = null;
      if (!p.startsWith('^') || !p.endsWith('$')) problems.push(`${at}: match.subjectPattern must be anchored (^…$)`);
      if (OPEN_ENDED.test(p)) problems.push(`${at}: match.subjectPattern holds an open-ended wildcard`);
      try { re = new RegExp(p); } catch (error) { problems.push(`${at}: match.subjectPattern is not a pattern (${error.message})`); }
      if (re && GENERIC_PROBES.some((probe) => re.test(probe))) problems.push(`${at}: match.subjectPattern matches a generic subject`);
    }
  }
  return problems;
}

/** Problems with the pins: an entry without its pin, a pin that does not match its entry (an edit), a pin without its entry (a deletion). */
function validatePins(list, pins) {
  const problems = [];
  if (!pins || typeof pins !== 'object' || Array.isArray(pins)) return ['the pins must be an object of id -> sha256'];
  const byId = new Map(list.entries.map((e) => [e.id, e]));
  for (const [id, e] of byId) {
    if (!(id in pins)) problems.push(`${id}: no pin (add "${id}": "${pinOf(e)}" to approved-changes.pins.json)`);
    else if (pins[id] !== pinOf(e)) problems.push(`${id}: the entry was edited after it was pinned`);
  }
  for (const id of Object.keys(pins)) if (!byId.has(id)) problems.push(`${id}: a pinned entry was deleted`);
  return problems;
}

function matchesEntry(entry, d) {
  const m = entry.match;
  if (!m.scenarios.includes(d.scenario) || m.part !== d.part || m.change !== d.change) return false;
  if (m.subject !== undefined ? m.subject !== d.subject : !new RegExp(m.subjectPattern).test(d.subject)) return false;
  return canonical(entry.before) === canonical(d.before === undefined ? null : d.before) && canonical(entry.after) === canonical(d.after === undefined ? null : d.after);
}

/**
 * Splits `differences` into those the entries explain and those they do not. Each entry is counted per scenario it lists: an (entry,
 * scenario) that explains fewer than `count` differences is stale, more is over-broad, and an over-broad one explains nothing there (its
 * differences are unexplained), so two differences in one scenario cannot be paid for by none in another. `platform` is the platform the compared recordings were made on: an entry that names
 * another (`match.platform`) is not applied — it explains nothing here and is not stale here.
 */
function applyApproved(differences, listed, platform = process.platform) {
  const entries = listed.filter((e) => e.match.platform === undefined || e.match.platform === platform);
  const at = (id, scenario) => `${id}\u0000${scenario}`;
  const counts = new Map();
  for (const e of entries) for (const s of e.match.scenarios) counts.set(at(e.id, s), 0);
  const explained = [];
  const unexplained = [];
  const ambiguous = [];
  for (const d of differences) {
    const hits = entries.filter((e) => matchesEntry(e, d));
    if (hits.length === 1) { counts.set(at(hits[0].id, d.scenario), counts.get(at(hits[0].id, d.scenario)) + 1); explained.push({ ...d, entry: hits[0].id }); } else if (hits.length > 1) ambiguous.push({ ...d, entries: hits.map((e) => e.id) });
    else unexplained.push(d);
  }
  const stale = [];
  const overBroad = [];
  for (const e of entries) {
    for (const scenario of [...new Set(e.match.scenarios)]) {
      const n = counts.get(at(e.id, scenario));
      if (n < e.count) stale.push({ id: e.id, scenario, explained: n, count: e.count });
      else if (n > e.count) overBroad.push({ id: e.id, scenario, explained: n, count: e.count });
    }
  }
  const broad = new Set(overBroad.map((o) => at(o.id, o.scenario)));
  const isBroad = (d) => broad.has(at(d.entry, d.scenario));
  return { explained: explained.filter((d) => !isBroad(d)), unexplained: [...unexplained, ...explained.filter(isBroad).map(({ entry, ...d }) => d)], ambiguous, stale, overBroad };
}
const failed = (v) => Boolean(v.unexplained.length || v.ambiguous.length || v.stale.length || v.overBroad.length);

/** The approved-changes list and its pins at a commit (`null`: the working tree's files); a commit before the list existed has none. */
function approvedAt(commit) {
  const text = commit === null ? fs.readFileSync(APPROVED_FILE, 'utf8') : showAt(commit, APPROVED_REPO_PATH);
  if (text === null) return { entries: [], pins: {} };
  const list = JSON.parse(text);
  const pinsText = commit === null ? (fs.existsSync(PINS_FILE) ? fs.readFileSync(PINS_FILE, 'utf8') : null) : showAt(commit, PINS_REPO_PATH);
  return { ...list, pins: pinsText === null ? null : JSON.parse(pinsText) };
}

/**
 * The entries a comparison of `base` with `head` applies (those in head's list and not in base's), and the problems of head's list: its
 * own checks, its pins, and every base entry that head edited or deleted.
 */
function entriesBetween(baseList, headList, options = {}) {
  const problems = [...validateApproved(headList, options)];
  if (headList.pins !== undefined) problems.push(...(headList.pins === null ? ['approved-changes.pins.json is missing'] : validatePins(headList, headList.pins)));
  const headById = new Map(headList.entries.map((e) => [e.id, e]));
  for (const e of baseList.entries) {
    if (!headById.has(e.id)) problems.push(`${e.id}: an entry of the base was deleted`);
    else if (canonical(headById.get(e.id)) !== canonical(e)) problems.push(`${e.id}: an entry of the base was edited`);
  }
  const baseIds = new Set(baseList.entries.map((e) => e.id));
  return { entries: headList.entries.filter((e) => !baseIds.has(e.id)), problems };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Required scenarios: every scenario a committed baseline holds, in this checkout and in the base commit, must still be defined, so a
// scenario cannot be dropped to make a comparison pass.
function requiredScenarioIds(commit = null) {
  const ids = new Set();
  const add = (text) => { if (text) for (const id of Object.keys(JSON.parse(text).scenarios || {})) ids.add(id); };
  for (const name of ['engine', 'released-2.28.0']) {
    const file = path.join(BASELINES_DIR, `${name}.json`);
    if (fs.existsSync(file)) add(fs.readFileSync(file, 'utf8'));
    if (commit) add(showAt(commit, `${BASELINES_REPO_PATH}/${name}.json`));
  }
  return ids;
}
const missingScenarios = (required, defined = SCENARIOS.map((s) => s.id)) => [...required].filter((id) => !defined.includes(id)).sort();

// ---------------------------------------------------------------------------------------------------------------------------
// Digests: the committed baseline keeps, per scenario, the exit code, counts and one digest per part — small enough to commit, and enough to
// show that a recording made later of the same commit is the same recording. Nothing in it names this machine or this Node.
const DIGEST_PARTS = ['requests', 'unmatched', 'tokens', 'retries', 'spawns', 'waits', 'stdout', 'stderr', 'fileOps', 'files'];
// The digest keeps every part in the order the recording has it, requests too: `check` is ordered like `diff`, in dispatch order.
// `volatileHits` sums, over the scenarios, how many values each volatile rule replaced; it is not
// compared (a recording that differs shows in its parts), but cli-differential.test.js requires every rule to be applied in a baseline.
function digestOf(recording) {
  const scenarios = {};
  const volatileHits = {};
  for (const [id, s] of Object.entries(recording.scenarios)) {
    // A digest is made only of what the recorder writes: a scenario of any other shape is an error, not a digest of empty parts.
    const shape = plainShapeOf(s);
    if (shape.kind === 'missing' || shape.kind === 'refused') throw new Error(`scenario ${id} is not of the recorded shape: ${shape.kind === 'missing' ? 'it holds nothing' : shape.plain.join(', ')}`);
    if (shape.kind === 'absent') { scenarios[id] = { absent: s.absent }; continue; }
    for (const [rule, n] of Object.entries(s.volatileHits || {})) volatileHits[rule] = (volatileHits[rule] || 0) + n;
    scenarios[id] = {
      exit: s.exit,
      requests: s.requests.length,
      writes: s.requests.filter((r) => !/^(GET|HEAD) /.test(r.line)).length,
      tokens: s.tokens.length,
      fileOps: s.fileOps ? s.fileOps.length : null,
      files: Object.keys(s.files).length,
      digest: Object.fromEntries(DIGEST_PARTS.map((part) => [part, short(JSON.stringify(s[part]))])),
    };
  }
  return { format: recording.format, platform: recording.platform, volatileHits: Object.fromEntries(Object.entries(volatileHits).sort(([x], [y]) => (x < y ? -1 : 1))), scenarios };
}

function compareDigests(committed, fresh) {
  const out = [];
  const ids = [...new Set([...Object.keys(committed.scenarios), ...Object.keys(fresh.scenarios)])];
  for (const id of ids) {
    const a = committed.scenarios[id];
    const b = fresh.scenarios[id];
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ scenario: id, before: a, after: b });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Printing.
// One line per difference; a long one (a whole JSON document printed as one line) is cut, as `--out` keeps it whole.
const SHOWN_CHARS = 400;
function describe(d) {
  const where = d.at === undefined ? '' : ` #${d.at + 1}`;
  const values = d.change === 'changed' ? `: ${JSON.stringify(d.before)} -> ${JSON.stringify(d.after)}` : '';
  // A change of origin renders alike on both sides, so the line says what changed.
  const origin = d.origin === 'changed' ? ' (origin changed: the plain text is the same, but which of its spans the recorder emitted is not)' : '';
  // Only the values are cut: the reason is printed whole after them, however long the line.
  const text = `${d.scenario} ${d.part}${where} ${d.change} ${d.subject}${values}`;
  return `${text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS)}… (${text.length} characters)` : text}${origin}`;
}

// The differences and the verdict on them. It prints no result: the command prints its one result line (conclude) once every problem
// of its list and its recordings and every refused renaming is known and printed.
function report(differences, verdict, write = (text) => process.stdout.write(`${text}\n`)) {
  write(`differences: ${differences.length}; explained: ${verdict.explained.length}; unexplained: ${verdict.unexplained.length}; ambiguous: ${verdict.ambiguous.length}; stale entries: ${verdict.stale.length}; over-broad entries: ${verdict.overBroad.length}`);
  for (const d of verdict.unexplained.slice(0, 200)) write(`  UNEXPLAINED ${describe(d)}`);
  if (verdict.unexplained.length > 200) write(`  … ${verdict.unexplained.length - 200} more`);
  for (const d of verdict.ambiguous) write(`  AMBIGUOUS (${d.entries.join(', ')}) ${describe(d)}`);
  for (const e of verdict.stale) write(`  STALE ${e.id} in ${e.scenario}: explains ${e.explained} of the ${e.count} differences it names there`);
  for (const e of verdict.overBroad) write(`  OVER-BROAD ${e.id} in ${e.scenario}: matches ${e.explained} differences, names ${e.count}`);
  for (const d of verdict.explained.slice(0, 50)) write(`  explained by ${d.entry}: ${describe(d)}`);
}

// A command's one result line and its exit code, written last, from everything that can fail it: a problem (RESULT: PROBLEM, exit 2),
// else a failure (RESULT: FAIL, with its reason when one is given; exit 1), else RESULT: PASS (exit 0). This is the only place a result
// is printed, so a command that exits other than 0 never prints PASS.
function conclude(write, { problems, failure }) {
  const [line, code] = problems ? ['RESULT: PROBLEM', 2] : failure ? [`RESULT: FAIL${typeof failure === 'string' ? ` (${failure})` : ''}`, 1] : ['RESULT: PASS', 0];
  write(line);
  return code;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Measuring: the memory harness's measure() with the module preload, trees alternated so drift on a busy machine falls on both.
const MEASURE_COMMANDS = {
  help: { command: line('help', 'build-model-app', []), input: 'small' },
  lint: { command: 'lint', input: 'small' },
  dry: { command: 'dry', input: 'small' },
  verify: { command: 'verify', input: 'small' },
  download: { command: 'download', input: 'small' },
  rebuild200: { command: 'again', input: 'pages' },
};
const median = (xs) => {
  const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!s.length) return null;
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

async function measureOnce(plugin, name, { root } = {}) {
  const { command, input } = MEASURE_COMMANDS[name];
  const r = await harness().measure({
    command, input, plugin, root,
    // Without V8's trace lines, which are printed on stdout and would be the run's first output.
    traceGc: false,
    nodeFlags: ['--require', LOADED_MODULES_PRELOAD],
    env: (run) => ({ LOADED_MODULES_FILE: path.join(run, RECORDER_DIR, 'modules.jsonl') }),
    prepare: (run) => fs.mkdirSync(path.join(run, RECORDER_DIR), { recursive: true }),
    inspect: ({ run }) => {
      const file = path.join(run, RECORDER_DIR, 'modules.jsonl');
      // One JSON array per process that exited; the first line is the command's own process (helpers/loaded-modules-preload.js).
      const first = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)[0] : null;
      return { modules: first ? JSON.parse(first).length : null };
    },
  });
  return { exit: r.status, seconds: r.seconds, firstOutputMs: r.firstOutputMs, peakMiB: r.peakMiB, rssMiB: r.rssMiB, modules: r.inspected.modules, requests: r.requests };
}

async function measureTrees(trees, commands, runs, { root, onRun } = {}) {
  const samples = {};
  for (let i = 0; i < runs; i += 1) {
    for (const name of commands) {
      for (const tree of trees) {
        const one = await measureOnce(tree.plugin, name, { root });
        ((samples[tree.commit] ||= {})[name] ||= []).push(one);
        if (onRun) onRun(tree.commit, name, one);
      }
    }
  }
  const out = {};
  for (const tree of trees) {
    out[tree.commit] = {};
    for (const name of commands) {
      const s = samples[tree.commit][name];
      out[tree.commit][name] = { exit: [...new Set(s.map((x) => x.exit))], ...Object.fromEntries(['firstOutputMs', 'seconds', 'peakMiB', 'rssMiB', 'modules', 'requests'].map((k) => [k, median(s.map((x) => x[k]))])) };
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Command line.
class Unusable extends Error {}
function option(rest, name, fallback) {
  const i = rest.indexOf(name);
  if (i < 0) return fallback;
  const value = rest[i + 1];
  rest.splice(i, 2);
  return value;
}
function chosen(names) {
  if (!names) return SCENARIOS;
  const wanted = names.split(',');
  const unknown = wanted.filter((n) => !SCENARIOS.some((s) => s.id === n));
  if (unknown.length) throw new Unusable(`unknown scenario(s): ${unknown.join(', ')}`);
  return SCENARIOS.filter((s) => wanted.includes(s.id));
}
const progress = (label) => (id, ms, rec) => process.stderr.write(`  ${label} ${id}: ${rec.absent ? 'absent' : `exit ${rec.exit}, ${rec.requests.length} requests`}, ${Math.round(ms / 100) / 10}s\n`);
// A file named on the command line that is missing or is not JSON is a usage problem (exit 2), reported in one line, not a stack.
function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) { throw new Unusable(`cannot read ${file} (${error.code || error.message})`); }
  try { return JSON.parse(text); } catch (error) { throw new Unusable(`${file} is not JSON (${error.message})`); }
}

// The comparison of two recordings, its report, and its outcome ({ problems, failure }), for the command to conclude once everything it
// writes is written. compareRenumbered reads both recordings against the recorded shape before anything else is read from them.
function verdictOf(a, b, entries, listProblems, write) {
  const { differences, renumbered, refused } = compareRenumbered(a, b);
  const runProblems = [...problemsOf(a).map((p) => `base ${p}`), ...problemsOf(b).map((p) => `head ${p}`)];
  // compareRenumbered has refused recordings of two platforms: both are of this one.
  const verdict = applyApproved(differences, entries, a.platform);
  for (const r of renumbered) write(`  RENUMBERED ${r.scenario}: ${Object.keys(r.mapping).length} ids renamed one-to-one (${r.kept} kept, ${r.newIds} new), ${r.digests} content digests recomputed over the renamed text; ${r.before} differences before, ${r.after} after`);
  for (const r of refused) write(`  NOT RENUMBERED ${r.scenario}: ${r.reason}`);
  report(differences, verdict, write);
  const problems = [...listProblems, ...runProblems];
  for (const p of problems) write(`  PROBLEM ${p}`);
  // The refused renamings fail the result whatever the list explains: their raw differences are reported above.
  const failure = failed(verdict) || (refused.length ? `${refused.length} renaming${refused.length === 1 ? '' : 's'} refused` : false);
  return { differences, verdict, renumbered, refused, outcome: { problems: problems.length > 0, failure } };
}

/**
 * Runs a command and prints its one result line LAST: after every output it writes (`--out`, the report) and after `cleanup` (the CLI
 * removes its runs' folder there). A command that fails at any of them throws — exit 2 — and prints no result line at all, so a result
 * line is never followed by a failure. Answers the exit code.
 */
async function main(argv, root, write = (text) => process.stdout.write(`${text}\n`), { cleanup = () => {} } = {}) {
  let outcome;
  try {
    outcome = await runCommand(argv, root, write);
  } catch (error) {
    // The command's own error is the one reported; a clean-up that also fails is not allowed to hide it.
    try { cleanup(); } catch { /* the command's error is thrown below */ }
    throw error;
  }
  cleanup();
  return outcome.verdict ? conclude(write, outcome.verdict) : outcome.code;
}

// A command: { code } for a command that prints no result line (record, measure), or { verdict: { problems, failure } } for one that does.
async function runCommand(argv, root, write) {
  const [verb, ...rest] = argv;
  const jobs = Number(option(rest, '--jobs', '8'));
  const out = option(rest, '--out', null);
  const scenarios = chosen(option(rest, '--scenarios', null));
  const started = Date.now();
  if (verb === 'record') {
    const digest = rest.includes('--digest');
    const commit = rest.filter((a) => a !== '--digest')[0] || 'HEAD';
    const tree = extractTree(commit);
    // A full recording keeps its texts, so `compare` can prove its origins (a recording without them is refused); a digest does not
    // read them (digestOf), so a baseline is recorded without.
    const recording = { commit: tree.commit, ...(await record(tree.plugin, { scenarios, jobs, root, onScenario: progress(tree.commit.slice(0, 9)), texts: !digest })) };
    const problems = problemsOf(recording);
    if (digest && problems.length) throw new Unusable(`the recording has problems, so it is not a baseline:\n  ${problems.join('\n  ')}`);
    const shown = digest ? { commit: tree.commit, ...digestOf(recording) } : recording;
    if (out) fs.writeFileSync(out, `${JSON.stringify(shown, null, 2)}\n`);
    else write(JSON.stringify(shown, null, 2));
    process.stderr.write(`recorded ${Object.keys(recording.scenarios).length} scenarios of ${tree.commit} in ${Math.round((Date.now() - started) / 1000)} s; values replaced, by rule: ${JSON.stringify(digestOf(recording).volatileHits)}${problems.length ? `; problems:\n  ${problems.join('\n  ')}` : ''}\n`);
    return { code: problems.length ? 2 : 0 };
  }
  if (verb === 'compare') {
    const [baseFile, headFile] = rest.filter((a) => !a.startsWith('--'));
    const approvedFile = option(rest, '--approved', null);
    if (!baseFile || !headFile) throw new Unusable('compare needs <base.json> <head.json>');
    let entries = [];
    let listProblems = [];
    if (approvedFile) {
      const list = readJson(approvedFile);
      ({ entries, problems: listProblems } = entriesBetween({ entries: [] }, list));
    }
    return { verdict: verdictOf(readJson(baseFile), readJson(headFile), entries, listProblems, write).outcome };
  }
  if (verb === 'diff') {
    const baseRef = option(rest, '--base', null);
    if (!baseRef) throw new Unusable('diff needs --base <commit>');
    const base = extractTree(baseRef);
    const head = extractTree(option(rest, '--head', 'HEAD'));
    const missing = missingScenarios(requiredScenarioIds(base.commit));
    if (missing.length) throw new Unusable(`required scenario(s) no longer defined: ${missing.join(', ')}`);
    const { entries, problems: listProblems } = entriesBetween(approvedAt(base.commit), approvedAt(head.commit));
    write(`base ${base.commit}\nhead ${head.commit}\napproved entries applied: ${entries.map((e) => e.id).join(', ') || 'none'}`);
    const [a, b] = await Promise.all([
      record(base.plugin, { scenarios, jobs: Math.max(1, Math.floor(jobs / 2)), root, onScenario: progress('base'), texts: true }),
      record(head.plugin, { scenarios, jobs: Math.max(1, Math.ceil(jobs / 2)), root, onScenario: progress('head'), texts: true }),
    ]);
    const result = verdictOf(a, b, entries, listProblems, write);
    if (out) fs.writeFileSync(out, `${JSON.stringify({ base: base.commit, head: head.commit, entries: entries.map((e) => e.id), differences: result.differences, renumbered: result.renumbered, refused: result.refused, ...result.verdict }, null, 2)}\n`);
    write(`${scenarios.length} scenarios on two trees in ${Math.round((Date.now() - started) / 1000)} s`);
    return { verdict: result.outcome };
  }
  if (verb === 'check') {
    const name = option(rest, '--baseline', 'engine');
    const file = name.endsWith('.json') ? path.resolve(name) : path.join(BASELINES_DIR, `${name}.json`);
    const committed = readJson(file);
    if (!isMap(committed) || !isMap(committed.scenarios)) throw new Unusable(`baseline ${name} is not one this recorder writes: it holds no map of scenarios`);
    const missing = missingScenarios(new Set([...requiredScenarioIds(), ...Object.keys(committed.scenarios)]));
    if (missing.length) throw new Unusable(`required scenario(s) no longer defined: ${missing.join(', ')}`);
    if (committed.format !== FORMAT) throw new Unusable(`baseline ${name} is of format ${committed.format}; this recorder writes ${FORMAT}: record it again`);
    if (committed.platform !== process.platform) {
      // Paths, permission bits and file-system calls differ by platform, so a baseline recorded on one cannot be compared on another.
      // This is not a pass: `diff` compares two commits on any platform.
      write(`SKIPPED, NOT PASSED: baseline ${name} was recorded on ${committed.platform}; this is ${process.platform}. Compare two commits with \`diff\` instead.`);
      return { code: 2 };
    }
    // The scenarios are recorded from the tree of the baseline's commit, which a shallow clone (a CI checkout) does not have: the workflow fetches each baseline's commit, and here a clone
    // without it is told which one to fetch and how, before anything is recorded — not left with git's own "fatal: Needed a single revision".
    if (spawnSync('git', ['cat-file', '-e', `${committed.commit}^{commit}`], { cwd: REPO_ROOT, windowsHide: true }).status !== 0) {
      throw new Unusable(`baseline ${name} was recorded at ${committed.commit}, which this clone does not have (a shallow checkout has only its own commit): fetch it with \`git fetch --no-tags --depth=1 origin ${committed.commit}\``);
    }
    const tree = extractTree(committed.commit);
    // The recording --out keeps holds its texts, so `compare` can prove its origins; the digests compared here do not read them.
    const recording = await record(tree.plugin, { scenarios: SCENARIOS.filter((s) => own(committed.scenarios, s.id)), jobs, root, onScenario: progress(name), texts: Boolean(out) });
    const problems = problemsOf(recording);
    const differing = compareDigests(committed, digestOf(recording));
    // The baseline holds digests only, so a differing scenario cannot be shown from it: --out keeps this run's full recording, to `compare`
    // with a full recording of the baseline's commit (`record <commit> --scenarios <id>`).
    if (out) fs.writeFileSync(out, `${JSON.stringify({ commit: tree.commit, ...recording }, null, 2)}\n`);
    for (const d of differing) write(`  DIFFERS ${d.scenario}: committed ${JSON.stringify(d.before)}\n            recorded  ${JSON.stringify(d.after)}`);
    for (const p of problems) write(`  PROBLEM ${p}`);
    // A scenario that is defined and has no digest in the baseline was not recorded above, so nothing of it was compared: that is a
    // baseline that no longer covers the command line, and it fails — a scenario added without its digest must not pass unseen.
    const undigested = SCENARIOS.filter((s) => !own(committed.scenarios, s.id)).map((s) => s.id);
    for (const id of undigested) write(`  NO DIGEST ${id}: a scenario of this recorder with no digest in baseline ${name}; record ${committed.commit.slice(0, 9)} again with --digest and commit it`);
    write(`baseline ${name} (${committed.commit}): ${Object.keys(committed.scenarios).length} scenarios, ${differing.length} differ, ${undigested.length} without a digest; ${Math.round((Date.now() - started) / 1000)} s`);
    return { verdict: { problems: problems.length > 0, failure: differing.length > 0 || undigested.length > 0 } };
  }
  if (verb === 'measure') {
    const trees = option(rest, '--trees', 'HEAD').split(',').map((c) => extractTree(c));
    const commands = option(rest, '--commands', 'help,lint,dry,verify,download').split(',');
    for (const c of commands) if (!MEASURE_COMMANDS[c]) throw new Unusable(`unknown measure command ${c} (known: ${Object.keys(MEASURE_COMMANDS).join(', ')})`);
    const runs = Number(option(rest, '--runs', '5'));
    const figures = await measureTrees(trees, commands, runs, { root, onRun: (commit, n, one) => process.stderr.write(`  ${commit.slice(0, 9)} ${n}: ${JSON.stringify(one)}\n`) });
    const shown = { node: process.version, platform: process.platform, arch: process.arch, runs, figures };
    if (out) fs.writeFileSync(out, `${JSON.stringify(shown, null, 2)}\n`);
    write(JSON.stringify(shown, null, 2));
    return { code: 0 };
  }
  throw new Unusable('usage: cli-differential.js diff --base <commit> [--head <commit>] | compare <base.json> <head.json> [--approved <list>] | check [--baseline <name>|<file>] [--out <full recording>] | record <commit> [--digest] | measure --trees <c1,c2> [--commands ...] [--runs n]  (with [--scenarios a,b] [--jobs n] [--out file])');
}

if (require.main === module) {
  // The runs' folders go in a folder of this process's own, removed at the end. The harness's helpers load node:test (to clean up
  // after a test file), whose runner would print an empty test summary when this process ends: the process ends once its output is
  // written instead.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-differential-'));
  // The folder is removed by main, before the result line, so a removal that fails is the command's failure, not a line after PASS.
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  const finish = (code) => process.stderr.write('', () => process.stdout.write('', () => process.exit(code)));
  main(process.argv.slice(2), root, undefined, { cleanup }).then(finish, (error) => {
    process.stderr.write(`${error instanceof Unusable ? `cli-differential: ${error.message}` : error && error.stack ? error.stack : error}\n`);
    finish(2);
  });
}

module.exports = {
  SCENARIOS, ENTRY_SCRIPTS, NOT_COVERED, VOLATILE, VOLATILE_IDS, MEASURE_COMMANDS, FORMAT, MARKERS, ORIGIN_MARKS, stripMarks,
  extractTree, resolveCommit, snapshot, HARNESS_ENTRY, recordScenario, record, makeNormaliser, machineFacts, derivedFacts, ownershipRecordName, sdkTextDigest, sdkValueDigest, requestsOfTape, requestsCompared, answerSequencer, headerLines, outputLines, contentDigest,
  compare, compareRenumbered, requestDiff, sdkDerivedIds, validateApproved, validatePins, pinOf, canonical, applyApproved, approvedAt, entriesBetween, requiredScenarioIds, missingScenarios,
  digestOf, compareDigests, report, describe, measureTrees, main, problemsOf,
};
