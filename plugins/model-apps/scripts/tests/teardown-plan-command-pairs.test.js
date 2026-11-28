'use strict';
// The teardown command line's PLAN MODE, old and new, on the SPAWNED command line: each scenario runs the older plan
// (helpers/teardown-plan-older-cli.js, the command line with its plan made by the code it had before the engine planned for it) and
// the command line as it is (the registered `app.teardown.plan` through scripts/host/app-teardown-plan.js), each over its own fresh
// loopback fake environment with the same answers and a fake Azure CLI, and compares what each printed, exited with and sent
// (helpers/teardown-plan-oracle.js runCase: stdout and stderr bytes, the requests, their header sets — tokens included — and the
// sockets). The recorded cases (teardown-plan-oracle.test.js) hold both routes to the oracle; these are the sends and failures the
// oracle does not record: throttles and the waits they ask (a Retry-After in each date form and either side of the two-digit-year
// pivot — 50 read as 1950 by a clock in 1950 — read in a time zone that is not UTC, by a clock frozen 20 s before each date so the
// exact wait, not the cap, is compared),
// resets, a 401 mid-run, the account changing, an Azure CLI that is missing, slow or says nothing,
// an app that is only a draft or is not there, no workspace folder, a page manifest naming a page that is gone, `--workspace`, and
// when lines are printed relative to the sends. The pairs where the page-ownership records differ are teardown-plan-command-records.test.js.
//
// Every scenario is the SAME on both routes but for the file effects (the older plan made an SDK scratch folder; the new route makes
// none, which is asserted), except the DECLARED DIFFERENCES in DECLARED below, each pinned here with what each route does:
//   - the signed-in account changes mid-run: the older plan went on as the other account; the new route stops, nothing sent with
//     the other account's token, and answers a failed preview (the download's rule, scripts/host/node-command-run.js commandTokens)
//     — also when a token that names no principal comes before or between the two accounts' tokens;
//   - an app unique name longer than an app selection admits (256 characters): the older plan planned with it; the new route
//     answers a failed preview before anything is read, saying why;
//   - a killed run's workspace in the plugin's temp folder: the older plan's scratch workspace swept it (and said so); the new route
//     makes no workspace, so it sweeps none.
// The pairs run one after the other: runCase restarts the fakes' GUID stream, which both routes of a pair must see from the start.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const oracle = require('./helpers/teardown-plan-oracle.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { WHOLE_PLAN } = require('../host/app-teardown-plan.js');

const FROZEN = path.join(__dirname, 'helpers', 'frozen-clock-preload.js');
const ORDER = path.join(__dirname, 'helpers', 'stream-order-preload.js');
const UNREADABLE_MANIFEST = path.join(__dirname, 'helpers', 'unreadable-manifest-preload.js');
const MANIFEST_VERSION = path.join(__dirname, 'helpers', 'manifest-version-preload.js');
const PROVENANCE_FAULT = path.join(__dirname, 'helpers', 'compiler-provenance-preload.js');
const INHERITED_SEND_NAMES = path.join(__dirname, 'helpers', 'inherited-send-names-preload.js');
const { HUGE_VERSIONS } = require('./helpers/huge-versions.js');
const BASE = oracle.CASES.pages;

const jwt = (claims) => ['{"alg":"none","typ":"JWT"}', JSON.stringify({ aud: 'x', exp: 4102444800, ...claims })].map((part) => Buffer.from(part).toString('base64url')).concat('sig').join('.');
const TENANT = '00000000-0000-0000-0000-0000000000aa';
const MAKER = jwt({ tid: TENANT, oid: '00000000-0000-0000-0000-00000000000a' });
const TESTER = jwt({ tid: TENANT, oid: '00000000-0000-0000-0000-00000000000b' });
const OPAQUE = 'opaque-token-of-a-sign-in-0123456789';
// The command's principal is the first one a token NAMES. Signed in as `first`, the third request refused and the CLI then signed in
// as `second`, the fifth refused and the CLI then signed in as TESTER: the older plan went on as each; the new route takes the first
// named of `first` and `second` as the command's and stops before TESTER's token is sent.
function accountChangesAround(name, first, second) {
  return {
    [name]: {
      token: first,
      answers: ({ az }) => {
        let n = 0;
        return async (request, ask) => {
          n += 1;
          if (n !== 3 && n !== 5) return ask();
          signIn(az, n === 3 ? second : TESTER);
          return UNAUTHORIZED;
        };
      },
      older({ record }) {
        assert.equal(record.exit, 0);
        assert.match(record.stdout, PLANNED);
        assert.ok(Object.values(record.headerSets).some((set) => set.includes(`Authorization: Bearer ${TESTER}`)), 'the older plan went on as the other account');
      },
      newer({ record }) {
        assert.equal(record.exit, 1);
        assert.equal(JSON.parse(record.stdout).code, 'IDENTITY_CHANGED', record.stdout);
        assert.equal(record.requests.length, 5, 'nothing after the refused fifth request');
        assert.ok(!JSON.stringify(record).includes(TESTER), 'the other account\'s token is never sent');
      },
    },
  };
}
// The fake Azure CLI's answer, changed in place: the account the next `az account get-access-token` is signed in as.
function signIn(az, token) {
  const config = JSON.parse(fs.readFileSync(az.configPath, 'utf8'));
  config.responses[0].stdout = `${token}\n`;
  fs.writeFileSync(az.configPath, JSON.stringify(config));
}
function removeAz(bin) {
  for (const name of fs.readdirSync(bin)) if (/^az(\.cmd|\.exe)?$/i.test(name)) fs.rmSync(path.join(bin, name));
}
// An Azure CLI that takes longer than the 1 s the scenario allows it (download-sign-in.test.js makes the same one).
function slowAz(bin) {
  removeAz(bin);
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(bin, 'az.cmd'), `@"${path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'ping.exe')}" -n 4 127.0.0.1 >nul\r\n`);
  } else {
    // By its full name, as ping.exe is above: PATH holds only this folder, so a bare `sleep` is not found and the CLI fails at once.
    fs.writeFileSync(path.join(bin, 'az'), '#!/bin/sh\n/bin/sleep 3\n');
    fs.chmodSync(path.join(bin, 'az'), 0o755);
  }
}
const THROTTLED = { error: { code: '0x80072322', message: 'Number of requests exceeded the limit.' } };
const throttle = (retryAfter) => ({ statusCode: 429, headers: { 'retry-after': retryAfter, 'content-type': 'application/json' }, body: THROTTLED });
const UNAUTHORIZED = { statusCode: 401, headers: {}, body: '' };
// The first `count` requests the environment is sent are answered with `reply()`; the rest are answered by the fake.
const firstAnswered = (count, reply) => () => {
  let n = 0;
  return async (request, ask) => (++n <= count ? reply() : ask());
};
// The n-th request is answered with `reply({ az, bin })`, which may also change the CLI; an empty reply lets the fake answer it.
const nthAnswered = (at, reply) => (tools) => {
  let n = 0;
  return async (request, ask) => (++n === at && reply(tools)) || ask();
};
// The page manifest's answer with one more page, which no environment holds: its content is base64 of the manifest's JSON
// (engine/features/pages/manifest.js), each page { key, name, pageId }.
const GONE_PAGE = '66666666-0000-4000-8000-0000000000dd';
// Each page manifest the environment answered, as it held it before the gone page was added: the pair checks it held a live page.
const manifestsSeen = [];
function withGonePage(answer) {
  const body = JSON.parse(Buffer.isBuffer(answer.body) ? answer.body.toString('utf8') : typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
  const [row] = body.value;
  const manifest = JSON.parse(Buffer.from(row.content, 'base64').toString('utf8'));
  manifestsSeen.push(manifest.pages.map((page) => ({ ...page })));
  manifest.pages.push({ key: 'draft', name: 'Contoso Draft', pageId: GONE_PAGE });
  return { ...answer, body: { ...body, value: [{ ...row, content: Buffer.from(JSON.stringify(manifest, null, 2)).toString('base64') }] } };
}

// The clock is frozen at this instant unless a scenario names its own (`frozenAt`), in a time zone that is not UTC, so a date
// without a zone is read as the host's local time.
const FROZEN_AT = '2025-01-01T00:00:00Z';
const ZONE = 'America/Los_Angeles';
// The plan's lines and answer, whichever the route, when the run read the whole app.
const PLANNED = /"ok":true,"dryRun":true/;
const failedRead = (why) => new RegExp(`page discovery failed: could not read the page manifest[^"]*${why}`);

// Each scenario: how its environment, CLI and arguments differ from the 'pages' case, what both routes must do (`exit`, `stdout`,
// `waits` — the waits the older client waited, to the millisecond, at a jitter of one half — `azCalls`), and `order` to compare when
// each line was printed relative to each send.
const SCENARIOS = {
  // A Retry-After date, in each form RFC 9110 section 5.6.7 has a recipient read, 20 s ahead of the frozen clock where it can be: the
  // older client's Date.parse reads each (sdk-http-client.js), and the command line's run reads it the same way (SOCKET_READING).
  'a Retry-After IMF-fixdate': { answers: firstAnswered(1, () => throttle('Wed, 01 Jan 2025 00:00:20 GMT')), waits: [20000] },
  'a Retry-After RFC 850 date': { answers: firstAnswered(1, () => throttle('Wednesday, 01-Jan-25 00:00:20 GMT')), waits: [20000] },
  // Either side of Date.parse's two-digit-year pivot, each with its clock 20 s before the date as the pivot reads it: 49 is 2049 and 50
  // is 1950, so each waits its 20 s exactly (a reader that could not read the date would wait the backoff instead). A clock in 2050
  // shows the other half: 50 is still 1950, a date in the past, so the backoff's 1 s and a quarter of it is waited, not 20 s.
  'a Retry-After RFC 850 date before the century pivot': {
    answers: firstAnswered(1, () => throttle('Friday, 01-Jan-49 00:00:20 GMT')), frozenAt: '2049-01-01T00:00:00Z', waits: [20000],
  },
  'a Retry-After RFC 850 date past the century pivot': {
    answers: firstAnswered(1, () => throttle('Sunday, 01-Jan-50 00:00:20 GMT')), frozenAt: '1950-01-01T00:00:00Z', waits: [20000],
  },
  'a Retry-After RFC 850 date past the century pivot, read in 2050': {
    answers: firstAnswered(1, () => throttle('Saturday, 01-Jan-50 00:00:20 GMT')), frozenAt: '2050-01-01T00:00:00Z', waits: [1125],
  },
  // No zone: the host's local time. The clock is frozen at local midnight (08:00 UTC), so 20 s are waited; read as UTC the date would
  // be eight hours past and the backoff would be waited instead.
  'a Retry-After asctime date': {
    answers: firstAnswered(1, () => throttle('Wed Jan  1 00:00:20 2025')), frozenAt: '2025-01-01T08:00:00Z', waits: [20000],
  },
  // No HTTP-date (it has no weekday), yet Date.parse reads it, so the command line waits the 20 s it asks.
  'a Retry-After date without its weekday': { answers: firstAnswered(1, () => throttle('01 Jan 2025 00:00:20 GMT')), waits: [20000] },
  'five throttles past the minute, then the answer': { answers: firstAnswered(5, () => throttle('90')), waits: Array(5).fill(60000) },
  'throttles until the attempts run out': { answers: firstAnswered(6, () => throttle('90')), waits: Array(5).fill(60000), exit: 1, stdout: failedRead('HTTP 429') },
  'a 503, then the answer': { answers: firstAnswered(1, () => ({ statusCode: 503, headers: {}, body: '' })), waits: [1125] },
  'a reset connection, then the answer': { answers: firstAnswered(1, () => ({ reset: true })), waits: [1125] },
  'resets until the attempts run out': { answers: firstAnswered(6, () => ({ reset: true })), waits: [1125, 2250, 4500, 9000, 9000], exit: 1, stdout: failedRead('socket hang up') },
  // The token is kept until a 401, and only then asked for again: the CLI is run twice in all.
  'a 401 mid-run': { answers: nthAnswered(3, () => UNAUTHORIZED), azCalls: 2 },
  // Tokens that name no principal cannot show the account changed: the run goes on with the new one, as the older plan did.
  'a token that names no principal, changed at a 401': {
    token: 'opaque-token-of-a-sign-in-0123456789',
    answers: nthAnswered(3, ({ az }) => { signIn(az, 'another-opaque-token-0123456789'); return UNAUTHORIZED; }),
    azCalls: 2,
  },
  // This plugin's own manifests cannot be read, so its running version is unknown: a spec that declares no minimum is planned as it
  // always was; one that declares a minimum (the built app's spec does) is refused before anything is sent, naming the minimum and
  // saying to repair the plugin rather than remove the line.
  'the plugin\'s own version unreadable, the spec declaring no minimum': {
    preloads: [UNREADABLE_MANIFEST],
    spec: (spec) => { delete spec.minimumPluginVersion; return spec; },
  },
  'the plugin\'s own version unreadable, the spec declaring a minimum': {
    preloads: [UNREADABLE_MANIFEST],
    exit: 1,
    stdout: /requires model-apps 2\.13\.0 or newer, but this plugin's own manifest version could not be read[^"]*Reinstall or repair the plugin rather than removing this line/,
    azCalls: 0,
  },
  // A write root's per-send identity travels under names no read route may look up on an object that does not own them: with a
  // getter that throws planted on Object.prototype for each, and the builtins that would make an identity planted to throw when
  // the gate run makes one, both routes plan, print and send as they always did.
  'a throwing inherited getter for each name a write root\'s send identity travels under': {
    preloads: [INHERITED_SEND_NAMES], env: { INHERITED_SEND_NAMES: '1' },
  },
  // This plugin's own manifest is readable but its version is not a version (empty, or not digits and dots): the older plan read it
  // as it was, so a spec that declares no minimum is planned and one that declares a minimum is refused in the words that version gave
  // (empty: it could not be read; anything else: the running plugin is that, and to upgrade) — the engine is never handed it as it is.
  ...Object.fromEntries([['empty', '""'], ['not a version', '"not-a-version"']].flatMap(([label, version]) => [
    [`the plugin's own version ${label}, the spec declaring no minimum`, {
      preloads: [MANIFEST_VERSION], env: { MANIFEST_VERSION: version },
      spec: (spec) => { delete spec.minimumPluginVersion; return spec; },
    }],
    [`the plugin's own version ${label}, the spec declaring a minimum`, {
      preloads: [MANIFEST_VERSION], env: { MANIFEST_VERSION: version }, exit: 1, azCalls: 0,
      stdout: version === '""'
        ? /requires model-apps 2\.13\.0 or newer, but this plugin's own manifest version could not be read[^"]*Reinstall or repair the plugin rather than removing this line/
        : /requires model-apps 2\.13\.0 or newer, but the running plugin is not-a-version\.[^"]*upgrade the plugin rather than removing this line/,
    }],
  ])),
  // A minimum of 0.0.0 is met by any version the older plan could compare — 'not-a-version' compares as 0 — but not by one it could
  // not read at all (empty).
  'the plugin\'s own version not a version, the spec declaring a minimum of 0.0.0': {
    preloads: [MANIFEST_VERSION], env: { MANIFEST_VERSION: '"not-a-version"' },
    spec: (spec) => ({ ...spec, minimumPluginVersion: '0.0.0' }),
  },
  'the plugin\'s own version empty, the spec declaring a minimum of 0.0.0': {
    preloads: [MANIFEST_VERSION], env: { MANIFEST_VERSION: '""' }, exit: 1, azCalls: 0,
    spec: (spec) => ({ ...spec, minimumPluginVersion: '0.0.0' }),
    stdout: /requires model-apps 0\.0\.0 or newer, but this plugin's own manifest version could not be read[^"]*Reinstall or repair the plugin rather than removing this line/,
  },
  // A version with text after its digits ('9oops') is no version the engine takes, yet the older plan compared it by its digits (9),
  // so it met a minimum below 9 and planned; one above is refused in that version's own words.
  ...Object.fromEntries([['no minimum', undefined], ['a minimum of 2.13.0', '2.13.0'], ['a minimum of 0.0.0', '0.0.0']].map(([label, floor]) => [
    `the plugin's own version 9oops, the spec declaring ${label}`, {
      preloads: [MANIFEST_VERSION], env: { MANIFEST_VERSION: '"9oops"' },
      spec: (spec) => { if (floor === undefined) delete spec.minimumPluginVersion; else spec.minimumPluginVersion = floor; return spec; },
    },
  ])),
  'the plugin\'s own version 9oops, the spec declaring a minimum of 9.1.0': {
    preloads: [MANIFEST_VERSION], env: { MANIFEST_VERSION: '"9oops"' }, exit: 1, azCalls: 0,
    spec: (spec) => ({ ...spec, minimumPluginVersion: '9.1.0' }),
    stdout: /requires model-apps 9\.1\.0 or newer, but the running plugin is 9oops\.[^"]*upgrade the plugin rather than removing this line/,
  },
  // Digits too many for a number, with text after them: the older plan compared each part as the Number it read as (1e21, or
  // Infinity for 310 digits), so each met every minimum and planned; the engine is handed those digits, never the Number's text.
  ...Object.fromEntries(Object.entries(HUGE_VERSIONS).flatMap(([label, version]) => [['no minimum', undefined], ['a minimum of 2.13.0', '2.13.0']].map(([minimum, floor]) => [
    `the plugin's own version ${label}, the spec declaring ${minimum}`, {
      preloads: [MANIFEST_VERSION], env: { MANIFEST_VERSION: JSON.stringify(version) },
      spec: (spec) => { if (floor === undefined) delete spec.minimumPluginVersion; else spec.minimumPluginVersion = floor; return spec; },
    },
  ]))),
  'no Azure CLI on PATH': { answers: ({ bin }) => { removeAz(bin); return undefined; }, exit: 1, stdout: failedRead('Azure CLI \\(`az`\\) is not on PATH'), azCalls: 0 },
  // The optional page compiler's provenance (scripts/vendor/typescript/PROVENANCE.json) missing: the plan compiles and parses
  // nothing, and neither route reads that file (nor any other of the compiler's), so each plans as it always did.
  'the optional compiler\'s provenance missing': { preloads: [PROVENANCE_FAULT], env: { PROVENANCE_FAULT: 'missing' } },
  'an Azure CLI slower than its timeout': {
    env: { POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS: '1000' },
    answers: ({ bin }) => { slowAz(bin); return undefined; },
    exit: 1,
    stdout: failedRead('`az account get-access-token` did not answer within 1 s\\.[^"]*POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS=120000'),
    azCalls: 0,
  },
  'an Azure CLI that answers no token': { answers: ({ az }) => { signIn(az, ''); return undefined; }, exit: 1, stdout: failedRead("Run 'az login' first") },
  // The token is read once: a CLI that is gone after the first send is never asked again.
  'the Azure CLI removed after the first send': { answers: nthAnswered(1, ({ bin }) => { removeAz(bin); return null; }), azCalls: 1 },
  'an app that is only a draft': { environment: (org) => { for (const row of org.rowsOf('appmodules').values()) Object.assign(row, { published: null, publishedVersion: null }); } },
  'an app that is not there': { environment: (org) => org.rowsOf('appmodules').clear() },
  // No workspace folder beside the spec: nothing is listed, and neither route makes the folder (the run's file effects are none).
  'no workspace folder': { workspace: () => {} },
  // The page manifest names the built page and a page that is gone: the plan lists both by id and stored name, the gone one as not
  // found, and changes nothing (page-ownership.test.js holds the older plan to this behind main's test seam). The environment is the
  // built one as it is, manifest and navigation, and no workspace is beside the spec, so the live page is the manifest's, not a receipt's.
  // The manifest is what the environment HOLDS (runCase `holds`), so the apply's candidate resolver reads it too.
  'a page manifest naming a live page and one that is gone': {
    environment: null,
    workspace: () => {},
    holds: () => (sent, answer) => (/\/webresourceset\?.*pagemanifest/.test(sent.url) ? withGonePage(answer) : answer),
    stdout: new RegExp(`^\\{"ok":true,"dryRun":true,.*${oracle.PAGES_STEP}: [0-9a-f-]{36} \\\\"Kitchen Page\\\\" \\(would delete\\).*${oracle.PAGES_STEP}: ${GONE_PAGE} \\\\"Contoso Draft\\\\" \\(not found — manifest name only\\)`),
    check(older, newer) {
      const seen = manifestsSeen.splice(0);
      assert.equal(seen.length, 4, 'each route read the page manifest once, and the apply\'s resolver once in each listing order');
      for (const pages of seen) {
        assert.equal(pages.length, 1, 'the manifest held the built page before the gone one was added');
        assert.equal(pages[0].name, 'Kitchen Page');
        assert.notEqual(pages[0].pageId, GONE_PAGE);
      }
      // The page the plan would delete is the manifest's live page, not one a receipt named (the workspace has none).
      for (const { record } of [older, newer]) assert.ok(record.stdout.includes(`: ${seen[0][0].pageId} \\"Kitchen Page\\" (would delete)`), record.stdout);
    },
  },
  'a blank app unique name': { spec: (spec) => { spec.app.uniqueName = '   '; return spec; } },
  // An --env padded with white space — a no-break space, a byte order mark, or plain spaces and a tab — is refused before anything is
  // sent, in the words the older plan's SDK connection said, with nothing on stdout.
  ...Object.fromEntries([['a no-break space', '\u00a0'], ['a byte order mark', '\ufeff'], ['spaces and a tab', ' \t']].map(([label, pad]) => [`an --env padded with ${label}`, {
    target: `${pad}${oracle.ORG}${pad}`, exit: 1, stdout: /^$/, azCalls: 0,
    stderr: /^A connection binding needs an absolute http\(s\) instance URL with no path, query, fragment or credentials\.\n$/,
  }])),
  // The page-ownership records are read from the folder --workspace names, not the app's own (left empty).
  '--workspace': {
    extra: ['--workspace', 'ws2'],
    workspace: (built, ws) => { BASE.workspace(built, path.join(ws, '..', '..', 'ws2')); fs.mkdirSync(ws); },
    stdout: /"Kitchen Page\\" \(would delete\)/,
  },
  // A warning is printed before the first request, the plan's lines after the last; the same lines, between the same sends.
  'when each line is printed': { order: true },
  'when each line is printed, with a warning': {
    order: true,
    spec: (spec) => { spec.fieldSecurityProfiles = [{ key: 'secrets', name: 'Contoso Secrets', permissions: [] }]; return spec; },
    stderr: /^⚠ teardown warning: field security profile "Contoso Secrets" kept/m,
  },
};
// Every scenario not given an exit plans, and runs the CLI once.
for (const scenario of Object.values(SCENARIOS)) {
  scenario.exit = scenario.exit || 0;
  if (!scenario.exit && !scenario.stdout) scenario.stdout = PLANNED;
  if (scenario.azCalls === undefined) scenario.azCalls = 1;
}

// The DECLARED DIFFERENCES: what each route does where they differ, asserted on the pair.
const DECLARED = {
  'the signed-in account changes at a 401': {
    token: MAKER,
    answers: nthAnswered(3, ({ az }) => { signIn(az, TESTER); return UNAUTHORIZED; }),
    older({ record, azCalls }) {
      assert.equal(record.exit, 0);
      assert.match(record.stdout, PLANNED);
      assert.ok(Object.values(record.headerSets).some((set) => set.includes(`Authorization: Bearer ${TESTER}`)), 'the older plan went on as the other account');
      assert.equal(azCalls, 2);
    },
    newer({ record, azCalls }) {
      assert.equal(record.exit, 1);
      const answer = JSON.parse(record.stdout);
      assert.deepEqual(Object.keys(answer), ['ok', 'dryRun', 'code', 'errors']);
      assert.equal(answer.ok, false);
      assert.equal(answer.dryRun, true);
      assert.equal(answer.code, 'IDENTITY_CHANGED');
      assert.equal(answer.errors[0].step, WHOLE_PLAN);
      assert.match(answer.errors[0].message, /nothing was sent with the new account's token\. Run the operation again/);
      assert.match(record.stderr, /✗ the teardown preview failed: The signed-in account changed[^\n]*Nothing was changed\.\nOperation completed with 1 error\(s\); see stdout JSON\n$/);
      // Three requests: two answered, the third refused with the 401 — and nothing after it, with either account's token.
      assert.equal(record.requests.length, 3);
      assert.ok(Object.values(record.headerSets).every((set) => set.includes(`Authorization: Bearer ${MAKER}`)), 'nothing was sent as the other account');
      assert.equal(azCalls, 2);
    },
  },
  ...accountChangesAround('a token that names no principal, then two accounts', OPAQUE, MAKER),
  ...accountChangesAround('a token that names no principal between two accounts', MAKER, OPAQUE),
  // A blank app unique name is read as the app's own name (the 'a blank app unique name' scenario plans): when the account then
  // changes, the preview says so and to run it again — not that the name is blank and nothing was read.
  'a blank app unique name, and the signed-in account changes at a 401': {
    token: MAKER,
    spec: (spec) => { spec.app.uniqueName = '   '; return spec; },
    answers: nthAnswered(2, ({ az }) => { signIn(az, TESTER); return UNAUTHORIZED; }),
    older({ record }) {
      assert.equal(record.exit, 0);
      assert.match(record.stdout, PLANNED);
    },
    newer({ record }) {
      assert.equal(record.exit, 1, `${record.stdout} ${JSON.stringify(record.requests)}`);
      const answer = JSON.parse(record.stdout);
      assert.equal(answer.code, 'IDENTITY_CHANGED');
      assert.match(answer.errors[0].message, /Run the operation again/);
      assert.doesNotMatch(record.stdout + record.stderr, /blank/);
      assert.ok(!JSON.stringify(record).includes(TESTER), 'the other account\'s token is never sent');
    },
  },
  'an app unique name longer than 256 characters': {
    spec: (spec) => { spec.app.uniqueName = 'x'.repeat(300); return spec; },
    older({ record }) {
      assert.equal(record.exit, 0);
      assert.match(record.stdout, PLANNED);
      assert.ok(record.requests.length > 0);
    },
    newer({ record, azCalls }) {
      assert.equal(record.exit, 1);
      assert.deepEqual(record.requests, []);
      assert.equal(azCalls, 0, 'the CLI is not even asked for a token');
      const answer = JSON.parse(record.stdout);
      assert.equal(answer.ok, false);
      assert.equal(answer.dryRun, true);
      assert.equal(answer.errors[0].step, WHOLE_PLAN);
      assert.match(answer.errors[0].message, /^the spec's app unique name 'x{64}…' \(300 characters\) is longer than the 256 characters an app is read by, so nothing was read$/);
      assert.match(record.stderr, /✗ the teardown preview failed: the spec's app unique name[^\n]*so nothing was read\. Nothing was changed\.\n/);
    },
  },
  // The older plan made an SDK scratch workspace (lib/temp-workspace.js makeTempWorkspace), and the first one a process makes sweeps
  // the workspaces killed runs left in the plugin's temp folder. The new route makes none, so it sweeps none: the next run that makes
  // a workspace does (a build, a download, an apply).
  "a killed run's workspace left in the plugin's temp folder": {
    answers: ({ tmp }) => { planted = plantKilledWorkspace(tmp); return undefined; },
    older({ record }) {
      assert.equal(record.exit, 0);
      assert.match(record.stderr, /^⚠ removed 1 temporary workspace left in [^\n]* by a run that is no longer running[^\n]*genpage-\d+-/m);
      assert.equal(fs.existsSync(planted), false, 'the older plan swept it');
    },
    newer({ record }, older) {
      assert.equal(record.exit, 0);
      assert.equal(record.stderr, older.record.stderr.replace(/^⚠ removed 1 temporary workspace[^\n]*\n/m, ''), 'the same, without the sweep\'s line');
      assert.equal(record.stdout, older.record.stdout);
      assert.ok(fs.existsSync(planted), 'the new route left it for the next run that makes a workspace');
    },
  },
};
// The workspace a run killed outright leaves: made by the plugin's maker in a process that is then killed (TerminateProcess on
// Windows, SIGKILL elsewhere), so no exit listener removes it. Answers its path.
let planted = null;
function plantKilledWorkspace(tmp) {
  const maker = path.join(__dirname, '..', 'lib', 'temp-workspace.js');
  const script = `process.stdout.write(require(${JSON.stringify(maker)}).makeTempWorkspace('genpage-')); process.kill(process.pid, 'SIGKILL');`;
  const ran = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp }, encoding: 'utf8' });
  assert.ok(ran.stdout && fs.existsSync(ran.stdout), `a killed run's workspace was left: ${ran.stdout} ${ran.stderr}`);
  return ran.stdout;
}

const root = makeTempDir('teardown-plan-command-pairs-');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// One route of a pair: its record, how many times it ran the CLI, and — when asked — its waits and its order of lines and sends.
async function runRoute(name, scenario, route) {
  const clock = scenario.waits !== undefined;
  const preloads = [...(clock ? [FROZEN] : []), ...(scenario.order ? [ORDER] : []), ...(scenario.preloads || [])];
  let work;
  const environ = (env, context) => {
    work = context.work;
    return {
      ...env,
      ...(scenario.env || {}),
      ...(clock ? { FROZEN_CLOCK_AT: scenario.frozenAt || FROZEN_AT, FROZEN_CLOCK_LOG: `${work}-clock.json`, TZ: ZONE } : {}),
      ...(scenario.order ? { STREAM_ORDER_LOG: `${work}-order.json` } : {}),
    };
  };
  // The new route, where its plan succeeds, is held to the apply's own page resolver: never fewer pages to delete (runCase membership).
  const ran = await oracle.runCase({ ...BASE, ...scenario, name: name.replace(/[^a-z0-9]+/gi, '-').slice(0, 40) }, {
    root, environ, preloads, ...(route === 'older' ? { entry: oracle.OLDER_PLAN } : { membership: true }),
  });
  if (ran.skipped) return ran;
  const read = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
  return { ...ran, waits: clock ? read(`${work}-clock.json`) : null, order: scenario.order ? read(`${work}-order.json`) : null };
}
// The new route's run touches no file at all: not the workspace, not even a scratch folder in TEMP.
function assertNoFileEffects(newer) {
  assert.deepEqual(oracle.fileEffectProblems(newer.record, newer.before, { scratch: false }), []);
}

for (const [name, scenario] of Object.entries(SCENARIOS)) {
  test(`${name}: the plan mode answers, waits and sends as the older plan did`, async (t) => {
    const older = await runRoute(name, scenario, 'older');
    if (older.skipped) return t.skip(older.skipped);
    const newer = await runRoute(name, scenario, 'newer');
    assert.deepEqual(oracle.neutralOf(newer.record), oracle.neutralOf(older.record));
    assertNoFileEffects(newer);
    assert.equal(older.record.exit, scenario.exit, older.record.stderr);
    assert.match(older.record.stdout, scenario.stdout);
    if (scenario.stderr) assert.match(older.record.stderr, scenario.stderr);
    assert.equal(older.azCalls, scenario.azCalls, 'the older plan ran the CLI as many times as the scenario says');
    assert.equal(newer.azCalls, older.azCalls, 'the same number of CLI runs');
    if (scenario.waits) {
      assert.deepEqual(older.waits, scenario.waits, 'the older client waited as the scenario says');
      assert.deepEqual(newer.waits, older.waits, 'the same waits');
    }
    if (scenario.check) scenario.check(older, newer);
    if (scenario.order) {
      assert.ok(older.order.some((line) => line.startsWith('send ')) && older.order.some((line) => line.startsWith('say ')), older.order.join('\n'));
      assert.deepEqual(newer.order, older.order, 'the same lines, between the same sends');
    }
  });
}

for (const [name, declared] of Object.entries(DECLARED)) {
  test(`DECLARED DIFFERENCE — ${name}: each route as declared`, async (t) => {
    const older = await runRoute(name, declared, 'older');
    if (older.skipped) return t.skip(older.skipped);
    // Each route is checked as soon as it has run: a scenario may hold what its run left (a planted folder) only until the next run.
    declared.older(older);
    const newer = await runRoute(name, declared, 'newer');
    declared.newer(newer, older);
    assertNoFileEffects(newer);
  });
}
