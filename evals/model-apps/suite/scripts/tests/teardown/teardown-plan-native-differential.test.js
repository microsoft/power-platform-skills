'use strict'; // @test area=teardown layer=recorded kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// THE REGISTERED app.teardown.plan HELD TO THE COMMITTED RECORD OF THE COMMAND LINE'S PLAN, whole: every case of the plan's oracle
// (golden/teardown-plan-oracle, recorded from the command line in a process of its own before any of the plan moved) against the
// operation run natively (`createEngine(...).run` in Node, full diagnostics), compared on
//   - both streams, byte for byte: the operation's answer printed with the command line's own printers (cliEmit for the plan's lines,
//     each warning as `⚠ teardown warning: …` first, the result as one line of JSON on stdout and, when it failed, the summary line
//     dataverse-auth.js emitResult writes), normalised as the record was (its folder `<work>`);
//   - the exit the command line takes for that result;
//   - every request: its method and URL, and its header pairs AS THE OPERATION SENT THEM — raw names in their case and in their
//     order, against the record's raw pairs. `Host` and `Connection` are not the client's: Node's http module writes them under
//     either client, and the record has them last; the host's own port is held to them where it sends (the switched command line);
//   - the token's identity: the host's credential port issues a new token at each read, and every request carries exactly the one
//     issued last — one read for a run, and one more after each 401 (as the command line's client replaces its token, held in
//     process: its own token source counted the same way);
//   - the warnings, their order and when they come (before the first request).
// The approved differences, each held here as the exact pair of committed streams and the streams the operation's answer prints:
//   record-name  a record the plan cannot read is named by its record name, not by the absolute path of the folder it is in
//                (malformed-receipt, misnamed-receipt);
//   refused      incomplete ownership evidence the command line read past is a failed preview that stops at the pages step: a name
//                spelt like a record in another case (alias-receipt), and more page-ownership names than a hosted runtime's
//                listing reads (overflow);
//   envelope     a spec the structural validation refuses is the engine's SPEC_INVALID, its errors the command line's (invalid-spec);
//   query        a failed request is quoted without its query, in both streams (unauthorized: helpers/teardown-plan-oracle.js withoutQuotedQuery).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CASES, APPROVED, withoutQuotedQuery } = require('../helpers/teardown-plan-oracle.js');
const { normalizer } = require('../helpers/download-oracle.js');
const { recordPlan, planBuilds, runPlanInNode, wire } = require('../helpers/teardown-plan-replay.js');
const { hostAnswering } = require('../helpers/app-read-replay.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { onRoute } = require('../helpers/guarded-route.js');
const { recordWithoutKnownLookups, firstReadOf, refusedAtFirstRead, isPreflightRead, assertRefusedInPreflight } = require('../helpers/known-lookups.js');
const { cliEmit } = require('../../../../../../plugins/model-apps/scripts/teardown-model-app.js');

// The cases plan over builds made once for the file (helpers/teardown-plan-replay.js planBuilds): a dry run changes nothing there.
const BUILDS = planBuilds(makeTempDir('teardown-plan-native-builds-'));

const GOLDEN_DIR = path.join(SORTED_TESTS_DIR, 'golden', 'teardown-plan-oracle');
// The golden as recorded on today's route, read on the loaded bundle's (helpers/guarded-route.js: the page manifest planned last).
// The committed records are older than the session's list of platform tables' collection names, whose lookups are no longer sent.
const recordedGolden = (name) => JSON.parse(fs.readFileSync(path.join(GOLDEN_DIR, `${name}.json`), 'utf8'));
// `unauthorized` was refused at a lookup that is no longer sent, so it is refused at the read the lookup was for.
const golden = (name) => recordWithoutKnownLookups(refusedAtFirstRead(onRoute.golden(recordedGolden(name)), firstReadOf(recordedGolden('pages'))));
const PAGES_STEP = 'generative pages proven for this app';
const WORKSPACE = '<work>/app/.maker-workspace/';
// The two headers below the client, which the record has last on every request.
const BELOW_THE_CLIENT = ['Host: 127.0.0.1:<port>', 'Connection: keep-alive'];

// What the command line prints for a result: the warnings, the plan's lines (cliEmit, apply off), and emitResult's streams.
function streamsOf(result, lines, warnings) {
  const err = [];
  for (const w of warnings) err.push(`⚠ teardown warning: ${w}`);
  const emit = cliEmit((line) => err.push(line), { apply: false });
  for (const line of lines) emit({ ...line, status: 'plan' });
  const stdout = `${JSON.stringify(result)}\n`;
  if (!result.ok && Array.isArray(result.errors)) err.push(`Operation completed with ${result.errors.length} error(s); see stdout JSON`);
  return { exit: result.ok ? 0 : 1, stdout, stderr: err.map((line) => `${line}\n`).join('') };
}

// A token source that issues a new token at each read, as a credential port may: `current` is the one issued last.
function countingTokens(prefix) {
  const issued = [];
  return {
    issued,
    current: () => issued[issued.length - 1],
    next: () => { issued.push(`${prefix}-${issued.length + 1}-0123456789abcdefghij`); return issued[issued.length - 1]; },
  };
}

async function nativeRun(t, name, { spec } = {}) {
  const root = makeTempDir('teardown-plan-native-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // The command line's own token source, counted: a new token on its first need and whenever its client asks for a fresh one.
  const cli = countingTokens('cli-token');
  const cliTokens = [];
  const recorded = await recordPlan(name, {
    root,
    builds: BUILDS,
    ...(spec ? { spec } : {}),
    clientDeps: { getToken: (_url, options) => (options && options.fresh) || !cli.current() ? cli.next() : cli.current() },
    serve: async (sent, served) => {
      const header = Object.entries(sent.headers || {}).find(([key]) => key.toLowerCase() === 'authorization');
      cliTokens.push(header ? String(header[1]) : null);
      return served(sent);
    },
  });
  if (recorded.skipped) return { skipped: recorded.skipped };
  const answering = hostAnswering(recorded.sent);
  const host = countingTokens('host-token');
  const sends = [];
  const events = [];
  const ports = (p) => ({
    ...p,
    http: {
      ...p.http,
      tokens: Object.freeze({
        identity: p.http.tokens.identity,
        read: (resource) => ({ ...p.http.tokens.read(resource), token: host.next() }),
      }),
      send: (request) => {
        sends.push({ method: request.method, url: request.url, headers: Object.entries(request.headers || {}), token: host.current() });
        events.push(`send ${sends.length}`);
        return p.http.send(request);
      },
    },
  });
  const { answer, warnings } = await runPlanInNode(answering, recorded, {
    diagnostics: 'full', ports, onWarning: () => events.push(`warning after ${sends.length} sends`),
  });
  const normalize = normalizer({ work: path.join(root, 'case'), port: 0 });
  return { recorded, answering, answer, warnings, sends, events, host, cli, cliTokens, normalize };
}

// The header pairs a request carried, raw, the token it carried masked as the record masks the one the fake `az` printed.
const pairsOf = (send) => send.headers.map(([key, value]) => `${key}: ${String(value).split(send.token).join('<token>')}`);

for (const name of Object.keys(CASES)) {
  test(`${name}: the operation's whole answer, requests and token are the committed record's, or an approved pair`, async (t) => {
    const ran = await nativeRun(t, name);
    if (ran.skipped) { t.skip(ran.skipped); return; }
    const { answer, warnings, sends, host, cli, cliTokens, normalize, recorded } = ran;
    const g = golden(name);
    if (name === 'unauthorized') {
      const { lines, ...result } = answer.result;
      assertRefusedInPreflight({ ...streamsOf(result, lines, warnings), requests: sends.map((s) => `${s.method} ${normalize(wire(s.url))}`) }, g);
      return;
    }
    assert.deepEqual(warnings, [], 'no committed case has a warning, and the operation warns none');

    // Requests, in order, with their raw header pairs.
    const expected = g.requests.map((line) => {
      const [, request, set] = /^(.*) \[(h\d+)\]$/.exec(line);
      return { request, pairs: g.headerSets[set] };
    });
    for (const e of expected) assert.deepEqual(e.pairs.slice(-2), BELOW_THE_CLIENT, 'the record has the two headers below the client last');
    const refused = name === 'alias-receipt' || name === 'overflow';
    const envelope = name === 'invalid-spec';
    if (refused || envelope) {
      // Approved pair: the command line sent these; the operation stops before the first, with only the preflight's reads made.
      assert.ok(refused ? expected.length > 0 : expected.length === 0);
      assert.deepEqual(sends.filter((s) => !isPreflightRead(s.url)), []);
    } else {
      // The preflight's reads (engine/teardown/preflight.js), which the committed record is older than, come first.
      const asked = sends.filter((s) => isPreflightRead(s.url)).length;
      assert.ok(asked >= 3 && sends.slice(0, asked).every((s) => isPreflightRead(s.url)), 'the preflight comes first');
      const own = sends.slice(asked);
      assert.deepEqual(own.map((s) => `${s.method} ${normalize(wire(s.url))}`), expected.map((e) => e.request), 'the same requests, in order');
      assert.deepEqual(own.map(pairsOf), expected.map((e) => e.pairs.slice(0, -2)), 'the same raw header pairs, in order and case');
    }

    // Token identity: each request carries the token issued last; a new one is read for the run and after each 401, exactly as the
    // command line's client asks its source for one.
    for (const s of sends) assert.equal(s.headers.find(([key]) => key === 'Authorization')[1], `Bearer ${s.token}`);
    // A request that follows a 401 is the one sent with a replaced token (the last 401 of a run is followed by none).
    const replaced = recorded.sent.filter((x, i) => i > 0 && recorded.sent[i - 1].status === 401).length;
    if (sends.length && !refused) {
      assert.equal(host.issued.length, 1 + replaced, 'one token for the run, and one more for each request that follows a 401');
      assert.equal(cli.issued.length, host.issued.length, 'as many as the command line\'s client asked for');
      const position = (tokens, list) => tokens.map((token) => list.findIndex((x) => token.endsWith(x)));
      assert.deepEqual(position(sends.map((s) => `Bearer ${s.token}`), host.issued), position(cliTokens, cli.issued), 'the n-th token on the same requests');
    }

    // Both streams, byte for byte, and the exit.
    if (envelope) {
      // Approved pair: the command line's structural refusal is printed as its result; the operation answers SPEC_INVALID carrying
      // the same errors, and nothing else — the switched command line prints it (pinned with the switch).
      assert.equal(g.exit, 1);
      assert.equal(answer.ok, false);
      assert.equal(answer.error.code, 'SPEC_INVALID');
      assert.deepEqual(JSON.parse(g.stdout), { ok: false, errors: answer.error.details.errors });
      return;
    }
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    const { lines, ...result } = answer.result;
    const printed = streamsOf(result, lines, warnings);
    const now = { exit: printed.exit, stdout: normalize(printed.stdout), stderr: normalize(printed.stderr) };
    if (name === 'malformed-receipt' || name === 'misnamed-receipt') {
      // Approved pair: the command line names the record by its path, the operation by its name.
      assert.ok(g.stdout.includes(WORKSPACE) && g.stderr.includes(WORKSPACE));
      assert.deepEqual(now, { exit: g.exit, stdout: g.stdout.split(WORKSPACE).join(''), stderr: g.stderr.split(WORKSPACE).join('') });
    } else if (refused) {
      // Approved pair: incomplete ownership evidence the command line read past (exit 0) is a failed preview: the pages step fails
      // with its reason, the summary line follows, the exit is 1; every other line is the record's.
      assert.equal(g.exit, 0);
      const why = result.errors[0].message;
      assert.deepEqual(result.errors, [{ step: PAGES_STEP, message: why }]);
      const old = JSON.parse(g.stdout);
      const pagesAt = old.plan.findIndex((label) => label.startsWith(PAGES_STEP));
      const failedLabel = `${PAGES_STEP} (page discovery failed: ${why})`;
      const plan = old.plan.map((label, i) => (i === pagesAt ? failedLabel : label));
      const oldLine = g.stderr.split('\n').find((line) => line.includes(`▢ ${old.plan[pagesAt]}`));
      assert.ok(oldLine);
      const stderr = g.stderr.replace(oldLine, oldLine.replace(old.plan[pagesAt], failedLabel)) + `Operation completed with 1 error(s); see stdout JSON\n`;
      assert.deepEqual(now, { exit: 1, stdout: `${JSON.stringify({ ok: false, dryRun: true, plan, errors: result.errors })}\n`, stderr });
    } else if (APPROVED[name].includes('query')) {
      // Approved pair: the failed request the record quotes with its query is quoted without it; every other character is the record's.
      assert.notEqual(withoutQuotedQuery(g.stdout), g.stdout);
      assert.deepEqual(now, { exit: g.exit, stdout: withoutQuotedQuery(g.stdout), stderr: withoutQuotedQuery(g.stderr) });
    } else {
      assert.deepEqual(now, { exit: g.exit, stdout: g.stdout, stderr: g.stderr });
    }
  });
}

// No committed case carries a warning, so their order and timing are held to the command line in process: a spec declaring what a
// teardown never deletes (an environment variable, a connection reference, a field security profile) is named in the command line's
// order and words — first of all the command line prints, and by the operation before its first request. Both are also held to
// WARNING_TRACE, an independent expectation frozen from today's command line: the `pages` case's dry run (helpers/teardown-plan-replay.js
// recordPlan, apply off) with this spec, its `⚠ teardown warning: ` lines copied verbatim. A shared change of their order (the
// configuration notes, which both sides print) moves both sides alike and passes the live comparison; it fails against the trace.
const WARNING_TRACE = Object.freeze([
  'environment variable contoso_ApiBase kept: a teardown does not delete configuration items it cannot prove this app owns',
  'connection reference contoso_sp kept: a teardown does not delete configuration items it cannot prove this app owns',
  'field security profile "Kitchen Secrets" kept: a teardown does not delete field security profiles, which users and teams can hold beyond this app; remove it yourself once no one needs it',
]);
test('the warnings a teardown names are the command line\'s, in its order, before anything else', async (t) => {
  const spec = (s) => ({
    ...s,
    environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', name: 'API base', defaultValue: 'https://default.contoso.example' }],
    connectionReferences: [{ logicalName: 'contoso_sp', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' }],
    fieldSecurityProfiles: [{ key: 'secrets', name: 'Kitchen Secrets', permissions: [] }],
  });
  const ran = await nativeRun(t, 'pages', { spec });
  const { recorded, warnings, events } = ran;
  const cliWarnings = recorded.log.filter((line) => line.startsWith('⚠ teardown warning: ')).map((line) => line.slice('⚠ teardown warning: '.length));
  assert.deepEqual(cliWarnings, WARNING_TRACE, 'the command line warns the frozen trace, in its order');
  assert.deepEqual(recorded.log.slice(0, cliWarnings.length).map((line) => line.slice('⚠ teardown warning: '.length)), cliWarnings, 'the command line warns first');
  assert.deepEqual(warnings, WARNING_TRACE, 'the operation warns the frozen trace, in its order');
  assert.deepEqual(warnings, cliWarnings, 'the same warnings, in the same order');
  assert.deepEqual(events.slice(0, warnings.length), warnings.map(() => 'warning after 0 sends'), 'each before the first request');
  assert.equal(ran.answer.ok, true, JSON.stringify(ran.answer.error));
  assert.deepEqual(ran.answer.result.plan, recorded.result.plan);
});

// The file's cases plan over BUILDS rather than a build each; for a case on each environment change the oracle has, the dry run over
// the shared build sends what it sends over a build of its own — every request whole and each status — and answers and prints the
// same. A reply's body is not compared: the build creates the app's forms concurrently, so their ids and order differ between two
// builds of its own as well, and the dry run sends nothing that depends on them.
test('a case plans over the file\'s shared build as over a build of its own', async (t) => {
  for (const name of ['pages', 'pages-navigated']) {
    const seen = [];
    for (const builds of [null, BUILDS]) {
      const root = makeTempDir('teardown-plan-native-build-');
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      const recorded = await recordPlan(name, { root, ...(builds ? { builds } : {}) });
      const normalize = normalizer({ work: root, port: 0 });
      const sent = recorded.sent.map(({ method, url, headers, body, status }) => ({ method, url, headers, body: body && body.toString('base64'), status }));
      seen.push(JSON.parse(normalize(JSON.stringify({ sent, result: recorded.result, log: recorded.log }))));
    }
    assert.ok(seen[0].sent.length > 0);
    assert.deepEqual(seen[1], seen[0], `${name}: the same dry run`);
  }
});
