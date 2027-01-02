'use strict'; // @test area=hosts layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A script that writes and then ends the process at once must make its writes blocking first (host/output-redaction.js makeWritesBlocking), or a pipe
// on Linux and macOS takes only what fits at once. result-whole-before-exit.test.js holds emitResult, the printer of an error that ends the process
// and dataverse-request.js; this file holds every printer a script has of its OWN — check-auth.js, genpage-plan-provenance.js,
// promote-intent-pages.js, check-page-files.js, genpage-worker-output.js — every usage error and last-resort handler of the scripts, the "last
// writes" a script makes right before its result, and the hooks' messages. exit-writes-inventory.test.js is a syntactic tripwire for a new exit.
//
// Each case runs as a real process, with a text a megabyte long and with a small one, and is checked two ways:
//   - THE ORDER (helpers/write-order-preload.js): the process records when it makes stdout or stderr blocking and when it writes to them, and each
//     stream it wrote to must have been made blocking before its first write. An order does not depend on the platform, the runtime or how far
//     anything reads ahead, so this is the check that fails, on every run, for a printer left without the call (or with it after its write, or on
//     the other stream). With the unchanged printers it failed on Windows under Node 20 and Node 22 alike.
//   - THE TEXT: what a reader receives is the whole text, with the exit status it always had — over the kind of pipe Linux and macOS give a script
//     (helpers/queued-stdio-preload.js), whose reader holds back: its streams are paused until the process has ended, or has written and then
//     written nothing more for a while; and over the process's own stdout and stderr (queued pipes on Linux and macOS, synchronous ones on Windows),
//     the reference the queued run must equal. Pausing stops the test from taking what arrives, not the runtime from reading ahead below it, so how
//     much a printer without the call loses here depends on the runtime: on Windows, 65,536 characters of a megabyte arrived under Node 22, and all
//     of it under Node 20. The text check shows what a reader gets; it is not what proves the fix.
// The texts are made without a command line that long (Windows allows 32,767 characters): helpers/huge-failure-preload.js makes the plugin's flag
// check answer with such a message, or its argument parser throw one; helpers/fake-auth-check-preload.js refuses check-auth.js's WhoAmI with such a
// diagnostic; plans, specs and pages are files. A small text's bytes and exit status must be what they always were.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { hugeFailureText } = require('../helpers/huge-failure-preload.js');
const { generate } = require('../helpers/memory-budget.js');
const { validateFlags } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');

const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');
const HOOKS = path.join(SCRIPTS, '..', 'hooks');
const QUEUED = path.join(SORTED_TESTS_DIR, 'helpers', 'queued-stdio-preload.js');
const ORDER = path.join(SORTED_TESTS_DIR, 'helpers', 'write-order-preload.js');
const HUGE = path.join(SORTED_TESTS_DIR, 'helpers', 'huge-failure-preload.js');
const FAKE_AUTH = path.join(SORTED_TESTS_DIR, 'helpers', 'fake-auth-check-preload.js');
const FAKE_PLATFORM = path.join(SORTED_TESTS_DIR, 'helpers', 'fake-power-platform-preload.js');
const ENV_URL = 'https://contoso.crm.dynamics.com';
// A megabyte: some eight times what a pipe and its reader's buffer take before the writer has to wait.
const BIG = 1024 * 1024;
const MODES = ['queued', 'own'];
// A held process that has written something and then written nothing more for this long, while still running, is taken to be waiting for its reader.
const QUIET_MS = 300;
const CAP_MS = 10000;

// Where each run's record of the order of its writes goes (helpers/write-order-preload.js): one file a run, in a folder of this test file's.
let orderDir = null;
let orderRuns = 0;
const orderFile = () => path.join(orderDir || (orderDir = makeTempDir('write-order-')), `${orderRuns += 1}.json`);

// Runs `node <args>` and reads what it printed, and the order of its writes (`order`). `queued`: stdout and stderr are descriptors 3 and 4 (the
// preload), held back as described above; `own`: the process's own stdout and stderr, read as they come. `input` is written to stdin (a hook's payload).
function runScript(args, { mode = 'queued', preloads = [], env = {}, cwd, input } = {}) {
  return new Promise((resolve, reject) => {
    const queued = mode === 'queued';
    const record = orderFile();
    const child = spawn(process.execPath, [...(queued ? ['--require', QUEUED] : []), ...preloads.flatMap((p) => ['--require', p]), '--require', ORDER, ...args], {
      cwd,
      env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', ...env, WRITE_ORDER_FILE: record },
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe', ...(queued ? ['pipe', 'pipe'] : [])],
    });
    if (input !== undefined) child.stdin.end(input);
    const readers = queued ? [child.stdio[3], child.stdio[4]] : [child.stdout, child.stderr];
    const read = [[], []];
    const own = [];
    readers.forEach((reader, i) => reader.on('data', (chunk) => read[i].push(chunk)));
    if (queued) for (const reader of [child.stdout, child.stderr]) reader.on('data', (chunk) => own.push(chunk));
    let held = queued;
    let timer = null;
    const release = () => {
      if (!held) return;
      held = false;
      clearInterval(timer);
      for (const reader of readers) reader.resume();
    };
    if (held) {
      for (const reader of readers) reader.pause();
      const started = Date.now();
      let seen = -1;
      let quietSince = started;
      timer = setInterval(() => {
        const taken = readers.reduce((sum, reader) => sum + reader.readableLength, 0);
        if (taken !== seen) {
          seen = taken;
          quietSince = Date.now();
        }
        if ((taken > 0 && Date.now() - quietSince >= QUIET_MS) || Date.now() - started >= CAP_MS) release();
      }, 25);
    }
    child.on('exit', release);
    child.on('error', reject);
    child.on('close', (status, signal) => resolve({
      status,
      signal,
      stdout: Buffer.concat(read[0]).toString('utf8'),
      stderr: Buffer.concat(read[1]).toString('utf8'),
      own: Buffer.concat(own).toString('utf8'),
      order: fs.existsSync(record) ? JSON.parse(fs.readFileSync(record, 'utf8')).events : null,
    }));
  });
}

// Runs `task` over `items`, at most `width` at a time — the cases are independent processes, and one after another would take long.
async function eachAtOnce(items, task, width = 6) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index], index);
    }
  }));
  return results;
}

// Compares a long text by its length and its two ends first, so that a text cut short fails with a message a person can read.
function assertSameText(actual, expected, what) {
  assert.equal(typeof actual, 'string', `${what}: nothing was read`);
  if (actual === expected) return;
  const ending = (text) => JSON.stringify(text.slice(-60));
  assert.fail(`${what}: ${actual.length} characters arrived of the ${expected.length} expected; it ends with ${ending(actual)} where the text ends with ${ending(expected)}`);
}

// Each stream the process wrote to was made blocking before its first write — the order the fix is, read from the process itself.
function assertBlockingFirst(ran, what) {
  assert.ok(Array.isArray(ran.order), `${what}: the process left no record of its writes`);
  for (const name of ['stdout', 'stderr']) {
    const firstWrite = ran.order.indexOf(`write ${name}`);
    if (firstWrite === -1) continue;
    const blocking = ran.order.indexOf(`blocking ${name}`);
    assert.ok(blocking !== -1 && blocking < firstWrite, `${what}: ${name} is made blocking before it is written to — ${blocking === -1 ? 'it never was' : 'only after'} (${ran.order.slice(0, 8).join(', ')})`);
  }
}

function assertPrinted(ran, expected, what) {
  assert.equal(ran.status, expected.status, `${what}: the exit status (${ran.own || ''}${ran.status === 0 ? '' : ran.stderr.slice(0, 300)})`);
  assertSameText(ran.stdout, expected.stdout, `${what}: stdout`);
  assertSameText(ran.stderr, expected.stderr, `${what}: stderr`);
  assertBlockingFirst(ran, what);
}

// The same script, the same text, through both kinds of stream: the queued run held back must equal the reference, both must hold `text` whole, and
// both must have made each stream blocking before writing to it.
async function assertWholeBothWays(args, { preloads, env, cwd, input, status, stream, text }, what) {
  const [queued, own] = await Promise.all(MODES.map((mode) => runScript(args, { mode, preloads, env, cwd, input })));
  for (const [ran, mode] of [[queued, 'queued'], [own, 'own']]) {
    assert.equal(ran.status, status, `${what}, ${mode}: the exit status (${ran.own}${ran.stderr.slice(0, 300)})`);
    assertBlockingFirst(ran, `${what}, ${mode}`);
    assert.ok(ran[stream].includes(text), `${what}, ${mode}: the whole text is on ${stream} — ${ran[stream].length} characters arrived, and they do not hold the ${text.length}-character text that ends it`);
    assert.ok(ran[stream].endsWith('\n'), `${what}, ${mode}: ${stream} ends with its line break`);
  }
  assertSameText(queued.stdout, own.stdout, `${what}: stdout, queued and own`);
  assertSameText(queued.stderr, own.stderr, `${what}: stderr, queued and own`);
  return { queued, own };
}

// ── check-auth.js: one JSON line on stdout, exit 0 whatever it says ─────────────────────────────────────────────────────────────────────────────────

const CHECK_AUTH = path.join(SCRIPTS, 'check-auth.js');
const CHECK_AUTH_USAGE = 'Usage: node check-auth.js --env <url> [--require-pac]';
const usageBlocker = (flagError) => ({ ok: false, blocker: 'usage', message: `${flagError}. ${CHECK_AUTH_USAGE}`, warnings: [], azUser: null, pacUser: null, envUrl: null, identitiesMatch: false, whoAmI: null });

test('check-auth.js prints a usage blocker that quotes a message of a megabyte whole, and still exits 0 — through both kinds of stream; a mistyped flag exactly as before', async () => {
  const text = hugeFailureText('flag', BIG);
  const expected = { status: 0, stdout: `${JSON.stringify(usageBlocker(text))}\n`, stderr: '' };
  for (const mode of MODES) {
    assertPrinted(await runScript([CHECK_AUTH, '--env', ENV_URL], { mode, preloads: [HUGE], env: { HUGE_FAILURE: 'flag', HUGE_FAILURE_SIZE: String(BIG) } }), expected, `a megabyte, ${mode}`);
  }
  const argv = ['--env', ENV_URL, '--requir-pac'];
  const small = { status: 0, stdout: `${JSON.stringify(usageBlocker(validateFlags(argv, { known: ['env', 'require-pac'], needValue: ['env'] })))}\n`, stderr: '' };
  for (const mode of MODES) assertPrinted(await runScript([CHECK_AUTH, ...argv], { mode }), small, `--requir-pac, ${mode}`);
});

test('check-auth.js prints a refused WhoAmI whose diagnostic is a megabyte long whole, and still exits 0; a short diagnostic exactly as before', async () => {
  for (const size of [BIG, 12]) {
    const text = hugeFailureText('whoami', size);
    const { queued } = await assertWholeBothWays([CHECK_AUTH, '--env', ENV_URL], { preloads: [FAKE_AUTH], env: { FAKE_WHOAMI_DIAGNOSTIC_SIZE: String(size) }, status: 0, stream: 'stdout', text }, `${size} characters`);
    assert.equal(queued.stdout.indexOf('\n'), queued.stdout.length - 1, 'one line');
    const result = JSON.parse(queued.stdout);
    assert.equal(result.ok, false);
    assert.equal(result.blocker, 'whoami_error');
    assert.equal(result.whoAmI.message, text, 'the service\'s whole diagnostic, as the result has always carried it');
    assert.equal(queued.stderr, '');
  }
});

// ── genpage-plan-provenance.js: a mismatch carries both change lists, exit 3 ────────────────────────────────────────────────────────────────────────

test('genpage-plan-provenance.js prints a mismatch whose two change lists are megabytes long whole, with exit 3; a mismatch of two changes exactly as before', async () => {
  const dir = makeTempDir('provenance-whole-');
  const id = '11111111-2222-3333-4444-555555555555';
  for (const changes of [12000, 2]) {
    const details = Array.from({ length: changes }, (_, i) => `- Change ${i}: update the grid, filter, empty state, row actions, and keyboard navigation for the named field.`).join('\n');
    const written = path.join(dir, `written-${changes}.md`);
    const approved = path.join(dir, `approved-${changes}.txt`);
    fs.writeFileSync(written, `# Genpage Edit Plan\n## File Being Edited\n- **Page ID:** ${id}\n## Requested Changes\n${details}\n`);
    fs.writeFileSync(approved, `## Genpage Edit Plan\n### Current State\n- **File:** ${id}/page.tsx\n### Proposed Changes\n${details}\n- Change the title.\n`);
    const lastChange = `- Change ${changes - 1}: update the grid`;
    const { queued } = await assertWholeBothWays([path.join(SCRIPTS, 'genpage-plan-provenance.js'), 'verify', '--plan', written, '--approved', `@${approved}`], { status: 3, stream: 'stdout', text: 'Change the title.' }, `${changes} changes`);
    const result = JSON.parse(queued.stdout);
    assert.equal(result.ok, false);
    assert.match(result.error, /do not match the approved Proposed Changes/);
    assert.ok(JSON.stringify(result.writtenChanges).includes(lastChange.slice(2)) && JSON.stringify(result.approvedChanges).includes('Change the title.'), 'both lists, whole');
    if (changes > 2) assert.ok(queued.stdout.length > 2 * 1024 * 1024, `megabytes were written (${queued.stdout.length})`);
  }
});

// ── promote-intent-pages.js: every failed page's diagnostics on both streams, exit 3 ─────────────────────────────────────────────────────────────────

test('promote-intent-pages.js prints the diagnostics of a page with forty thousand stray page references whole on both streams, with exit 3; one reference exactly as before', async () => {
  for (const refs of [40000, 1]) {
    const dir = makeTempDir('promote-whole-');
    fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify({ app: { name: 'Probe' }, pages: [{ key: 'overview', name: 'Overview', source: { kind: 'intent' } }] }));
    fs.writeFileSync(path.join(dir, 'overview.tsx'), `export default function Page(){ return <div>${Array.from({ length: refs }, (_, i) => `<p>PAGEREF_detail${i}</p>`).join('\n')}</div>; }\n`);
    const last = `PAGEREF_detail${refs - 1}`;
    const args = [path.join(SCRIPTS, 'promote-intent-pages.js'), '--spec', `@${path.join(dir, 'app-spec.json')}`, '--working-dir', dir];
    const { queued } = await assertWholeBothWays(args, { status: 3, stream: 'stdout', text: last, cwd: dir }, `${refs} references, stdout`);
    assert.ok(queued.stderr.includes(last) && queued.stderr.endsWith('\n'), `${refs} references: stderr whole too — ${queued.stderr.length} characters`);
    assert.match(queued.stderr, /^promotion aborted — 1 of 1 page\(s\) failed validation; app-spec\.json was NOT modified\n {2}- overview\.tsx: /);
    const result = JSON.parse(queued.stdout);
    assert.equal(result.ok, false);
    assert.deepEqual(result.promoted, []);
    assert.equal(result.failed.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'app-spec.json'), 'utf8')).pages[0].source.kind, 'intent', 'the spec was not touched');
  }
});

// ── check-page-files.js: every file and problem of the plan, exit 3 ─────────────────────────────────────────────────────────────────────────────────

test('check-page-files.js prints the files and problems of a plan of twenty thousand pages whole, with exit 3; a plan of two pages exactly as before', async () => {
  for (const pages of [20000, 2]) {
    const dir = makeTempDir('page-files-whole-');
    const plan = path.join(dir, 'genpage-plan.md');
    fs.writeFileSync(plan, `# Plan\n\n## Pages\n\n| Page | File |\n|---|---|\n${Array.from({ length: pages }, (_, i) => `| Page ${i} | ../escape-${i}.tsx |`).join('\n')}\n`);
    const { queued } = await assertWholeBothWays([path.join(SCRIPTS, 'check-page-files.js'), '--plan', plan, '--working-dir', dir], { status: 3, stream: 'stdout', text: `escape-${pages - 1}.tsx` }, `${pages} pages`);
    const result = JSON.parse(queued.stdout);
    assert.equal(result.ok, false);
    assert.equal(result.files.length, pages);
    assert.equal(result.problems.length, pages, 'a problem for every page that leaves the working directory');
  }
});

// ── genpage-worker-output.js: its result quotes the path it was given ───────────────────────────────────────────────────────────────────────────────

test('genpage-worker-output.js prints a result that quotes the longest path a command line can carry whole, with exit 3; a short one exactly as before', async () => {
  // Bounded by the command line (32,767 characters on Windows): three bytes a character make the longest text the platform allows, some 90 KB —
  // more than a pipe takes at once, though not the megabyte of the other cases.
  const dir = makeTempDir('worker-output-whole-');
  for (const name of [`${'\u20ac'.repeat(30000)}.tsx`, 'missing.tsx']) {
    const file = path.join(dir, name);
    const { queued } = await assertWholeBothWays([path.join(SCRIPTS, 'genpage-worker-output.js'), '--file', file], { status: 3, stream: 'stdout', text: JSON.stringify(file).slice(1, -1) }, `${name.length} characters`);
    const result = JSON.parse(queued.stdout);
    assert.equal(result.ok, false);
    assert.equal(result.filePath, file);
  }
});

// ── Every script's own usage error ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

// The script, and the arguments that reach its flag check (a verb where it takes one).
const USAGE_CASES = [
  ['add-page-to-solution.js'], ['ai-preflight.js'], ['apps.js', ['list']], ['build-model-app.js'], ['connector.js', ['operations']],
  ['create-connection-reference.js'], ['dataverse-request.js'], ['download-model-app.js'], ['genpage.js', ['list']], ['list-connections.js'],
  ['list-command-states.js'], ['list-custom-apis.js'], ['list-languages.js'], ['list-tables.js'], ['preview-app.js'], ['preview-form.js'],
  ['promote-intent-pages.js'], ['provision-entities.js'], ['provision-solution.js'], ['solution-settings.js', ['template']], ['teardown-model-app.js'],
  ['verify-model-app.js'], ['write-app-spec-doc.js'], ['write-page-plan.js'],
].map(([script, args = []]) => ({ script, args }));

test('every script prints a usage error that quotes a message of a megabyte whole on stderr, with exit 1 — through both kinds of stream', async () => {
  const text = hugeFailureText('flag', BIG);
  await eachAtOnce(USAGE_CASES, ({ script, args }) => assertWholeBothWays([path.join(SCRIPTS, script), ...args], {
    preloads: [HUGE], env: { HUGE_FAILURE: 'flag', HUGE_FAILURE_SIZE: String(BIG) }, status: 1, stream: 'stderr', text: `✗ ${text}\n`,
  }, script).then(({ queued }) => assert.equal(queued.stdout, '', `${script}: nothing on stdout`)));
});

test('every script\'s usage error is what it always was: the message, then the usage text, on stderr, with exit 1', async () => {
  const text = hugeFailureText('flag', 10);
  await eachAtOnce(USAGE_CASES, async ({ script, args }) => {
    const ran = await runScript([path.join(SCRIPTS, script), ...args], { preloads: [HUGE], env: { HUGE_FAILURE: 'flag', HUGE_FAILURE_SIZE: '10' } });
    assert.equal(ran.status, 1, `${script}: ${ran.own}${ran.stderr}`);
    assert.equal(ran.stdout, '', `${script}: nothing on stdout`);
    assert.match(ran.stderr, new RegExp(`^✗ ${text.replace(/[<>]/g, '\\$&')}\\n\\S[^]*\\n$`), `${script}: ${JSON.stringify(ran.stderr.slice(0, 200))}`);
    assertBlockingFirst(ran, script);
  });
});

// ── Every script's last-resort handler ───────────────────────────────────────────────────────────────────────────────────────────────────────────

// A script whose main rejects when its argument parser throws: the handlers of the scripts' own (`Error: <message>` or the message) and, for the
// scripts that hand the error to emitResult, emitResult's.
const THROW_CASES = [
  ['ai-preflight.js'], ['apps.js', ['list']], ['connector.js', ['operations']], ['genpage.js', ['list']], ['genpage-base.js', ['check']], ['genpage-upload.js'],
  ['list-command-states.js'], ['list-languages.js'], ['list-tables.js'], ['build-model-app.js'], ['download-model-app.js'], ['provision-entities.js'], ['provision-solution.js'],
  ['teardown-model-app.js'], ['verify-model-app.js'], ['write-app-spec-doc.js'],
].map(([script, args = []]) => ({ script, args }));

test('every script\'s last-resort handler prints an error of a megabyte whole on stderr, with exit 1 — through both kinds of stream', async () => {
  const text = hugeFailureText('throw', BIG);
  await eachAtOnce(THROW_CASES, ({ script, args }) => assertWholeBothWays([path.join(SCRIPTS, script), ...args], {
    preloads: [HUGE], env: { HUGE_FAILURE: 'throw', HUGE_FAILURE_SIZE: String(BIG) }, status: 1, stream: 'stderr', text: `${text}\n`,
  }, script).then(({ queued }) => assert.match(queued.stderr, /^(?:Error: )?throw-failure</, `${script}: the message, as the handler always printed it`)));
});

test('every script\'s last-resort handler prints a small error as it always did, with exit 1; solution-settings.js names only the kind of failure', async () => {
  const text = hugeFailureText('throw', 10);
  await eachAtOnce(THROW_CASES, async ({ script, args }) => {
    const ran = await runScript([path.join(SCRIPTS, script), ...args], { preloads: [HUGE], env: { HUGE_FAILURE: 'throw', HUGE_FAILURE_SIZE: '10' } });
    assert.equal(ran.status, 1, `${script}: ${ran.own}${ran.stderr}`);
    assert.match(ran.stderr, new RegExp(`^(?:Error: )?${text.replace(/[<>]/g, '\\$&')}\\n$`), `${script}: ${JSON.stringify(ran.stderr.slice(0, 200))}`);
    assertBlockingFirst(ran, script);
  });
  const settings = await runScript([path.join(SCRIPTS, 'solution-settings.js'), 'template'], { preloads: [HUGE], env: { HUGE_FAILURE: 'throw', HUGE_FAILURE_SIZE: String(BIG) } });
  assertPrinted(settings, { status: 1, stdout: '', stderr: 'Error: solution-settings.js failed unexpectedly (Error).\n' }, 'solution-settings.js');
});

// ── The hooks' messages ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

test('validate-icon-imports.js blocks a page that imports sixty thousand unverified icons with its whole message, exit 2; one unverified icon as before', async () => {
  for (const icons of [60000, 1]) {
    const dir = makeTempDir('icon-hook-whole-');
    const names = Array.from({ length: icons }, (_, i) => `NotAVerifiedIcon${i}Regular`);
    const content = `import * as React from 'react';\nimport { ${names.join(', ')} } from '@fluentui/react-icons';\nconst GeneratedComponent = () => null;\nexport default GeneratedComponent;\n`;
    const input = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: path.join(dir, 'page.tsx'), content }, cwd: dir });
    const { queued } = await assertWholeBothWays([path.join(HOOKS, 'validate-icon-imports.js')], { input, cwd: dir, status: 2, stream: 'stderr', text: `  - ${names[icons - 1]}\n` }, `${icons} icons`);
    assert.match(queued.stderr, new RegExp(`^\\[model-apps\\] The write was blocked: it imported ${icons} icon name\\(s\\)`));
    assert.equal(queued.stdout, '');
  }
});

test('validate-write-safety.js flags a write outside the project whose path is a megabyte long with its whole message, exit 1; a short path as before', async () => {
  for (const size of [BIG, 10]) {
    const dir = makeTempDir('write-safety-whole-');
    fs.writeFileSync(path.join(dir, 'app-spec.json'), '{}');
    const target = path.join(path.parse(dir).root, `outside-${'p'.repeat(size)}.tsx`);
    const input = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: target, content: '' }, cwd: dir });
    const { queued } = await assertWholeBothWays([path.join(HOOKS, 'validate-write-safety.js')], { input, cwd: dir, status: 1, stream: 'stderr', text: `targeted "${target}", which is outside your project folder` }, `${size} characters`);
    assert.match(queued.stderr, /^\[model-apps\] Heads up: a model-apps Write targeted "/);
    assert.match(queued.stderr, /Silence with MODEL_APPS_SKIP_WRITE_GUARD=1 or MODEL_APPS_DISABLE_HOOKS=1\.\n$/);
  }
});

// ── launch-playwright-mcp.js: a server that cannot be started ────────────────────────────────────────────────────────────────────────────────────

// A stand-in for a pipe whose reader is reading but has not caught up: a write puts at most `capacity` characters in the pipe at once and queues the
// rest for a later turn of the event loop — unless the handle was made blocking, when the write returns with all of it taken.
function queuingPipe(capacity = 64 * 1024) {
  const pipe = { written: '', taken: '', queued: '', blocking: false };
  pipe.stream = {
    _handle: { setBlocking(flag) { pipe.blocking = flag === true; return 0; } },
    write(chunk) {
      const text = String(chunk);
      pipe.written += text;
      if (pipe.queued) {
        pipe.queued += text;
      } else {
        const now = pipe.blocking ? text : text.slice(0, capacity);
        pipe.taken += now;
        pipe.queued = text.slice(now.length);
        if (pipe.queued) setImmediate(() => { pipe.taken += pipe.queued; pipe.queued = ''; });
      }
      return !pipe.queued;
    },
  };
  return pipe;
}

test('launch-playwright-mcp.js reports a server that cannot be started with its whole message before it exits 1 — in this process, over a pipe that queues what it cannot take at once', () => {
  const { launch } = require('../../../../../../plugins/model-apps/scripts/launch-playwright-mcp.js');
  for (const size of [BIG, 10]) {
    const message = hugeFailureText('spawn', size);
    const err = queuingPipe();
    const out = queuingPipe();
    const saved = { stdout: Object.getOwnPropertyDescriptor(process, 'stdout'), stderr: Object.getOwnPropertyDescriptor(process, 'stderr'), exit: process.exit };
    const END = new Error('process.exit');
    let ended;
    Object.defineProperty(process, 'stdout', { configurable: true, enumerable: true, get: () => out.stream });
    Object.defineProperty(process, 'stderr', { configurable: true, enumerable: true, get: () => err.stream });
    process.exit = (code) => { ended = { code, taken: err.taken }; throw END; };
    try {
      assert.throws(() => launch({ browser: 'chrome', spawnFn: () => { throw new Error(message); } }), (e) => e === END);
    } finally {
      Object.defineProperty(process, 'stdout', saved.stdout);
      Object.defineProperty(process, 'stderr', saved.stderr);
      process.exit = saved.exit;
    }
    assert.equal(ended.code, 1);
    assert.equal(ended.taken, `Failed to launch Playwright MCP server: ${message}\n`, `${size} characters: the whole message was taken before process.exit`);
  }
});

// ── The lines a command printed BEFORE its last writes: still queued when the result is printed, they must be handed on first (drainWrites) ───────────

// Every step line of a preview, `  [n/total] ▢ …`, by its number and in order.
function assertEveryStep(stderr, what) {
  const steps = [...stderr.matchAll(/^ {2}\[(\d+)\/(\d+)\] ▢ /gm)].map((m) => [Number(m[1]), Number(m[2])]);
  assert.ok(steps.length > 0, `${what}: no step line arrived — ${stderr.length} characters did`);
  const total = steps[0][1];
  assert.equal(steps.length, total, `${what}: ${steps.length} of ${total} step lines arrived`);
  steps.forEach(([n], i) => assert.equal(n, i + 1, `${what}: step ${i + 1}`));
  return total;
}

test('an offline build plan of 30,604 steps reaches a slow reader whole: every step line and the summary, then the result', { timeout: 240000 }, async () => {
  const dir = makeTempDir('plan-lines-whole-');
  const ran = await runScript([path.join(SCRIPTS, 'build-model-app.js'), '--env', ENV_URL, '--spec', `@${generate('wide', dir)}`, '--no-live-plan'], { cwd: dir });
  assert.equal(ran.status, 0, ran.stderr.slice(-400));
  assert.equal(JSON.parse(ran.stdout).ok, true);
  assert.equal(assertEveryStep(ran.stderr, 'the plan'), 30604);
  assert.match(ran.stderr, /30604 steps, spec-only [^\n]*\n$/, 'the summary is the last line');
});

test('a teardown preview reaches a slow reader whole: every step line, then the result', { timeout: 240000 }, async () => {
  const dir = makeTempDir('teardown-lines-whole-');
  fs.writeFileSync(path.join(dir, 'platform.json'), '{}');
  const ran = await runScript([path.join(SCRIPTS, 'teardown-model-app.js'), '--env', ENV_URL, '--spec', `@${generate('wide', dir)}`], {
    preloads: [FAKE_PLATFORM], env: { FAKE_PLATFORM: path.join(dir, 'platform.json'), FAKE_PLATFORM_LOG: path.join(dir, 'log.json') }, cwd: dir,
  });
  assert.equal(JSON.parse(ran.stdout).dryRun, true, ran.stdout.slice(0, 400));
  assert.ok(assertEveryStep(ran.stderr, 'the preview') > 100);
});

test('a reader that closes its end while lines are queued neither holds the command nor costs it its result', { timeout: 240000 }, async () => {
  const dir = makeTempDir('plan-lines-closed-');
  const child = spawn(process.execPath, ['--require', QUEUED, path.join(SCRIPTS, 'build-model-app.js'), '--env', ENV_URL, '--spec', `@${generate('wide', dir)}`, '--no-live-plan'], {
    cwd: dir, env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' }, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
  });
  const stdout = [];
  child.stdio[3].on('data', (chunk) => stdout.push(chunk));
  // The first line is taken only once the process has queued the rest: lines are written with no turn of its event loop between them, and the
  // process is then waiting for this reader.
  const own = [];
  child.stderr.on('data', (chunk) => own.push(chunk));
  child.stdio[4].on('error', () => {});
  child.stdio[4].pause();
  const timer = setInterval(() => { if (child.stdio[4].readableLength > 0) { clearInterval(timer); setTimeout(() => child.stdio[4].destroy(), 1500); } }, 25);
  const status = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  clearInterval(timer);
  assert.equal(status, 0, Buffer.concat(own).toString('utf8').slice(-600));
  assert.equal(JSON.parse(Buffer.concat(stdout).toString('utf8')).ok, true, 'the whole result');
});
