'use strict'; // @test area=hosts layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Where a token known only by its SHAPE is taken out, and where it is not (engine/contract/token-shapes.js; host/output-redaction.js).
// Two kinds of sink:
//   composed  text the tool writes about its own work — stdout, stderr, a result, the line that ends a process, the build journal: every token shape is taken out,
//             from the first line of every process that can print what another program said, with no token noted and no pac run;
//   artifact  bytes that are the maker's — page source, a solution's or a web resource's content, a download, anything whose hash is reported: written exactly as
//             before the shapes were read (only the tokens the process obtained are taken out), so code such as `const password = getSetting();` and a JWT a page
//             really holds come back byte for byte, hash for hash.
// Every value below is synthetic (helpers/synthetic-token.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { PLUGIN_ROOT, REPO_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { SHAPED_JWT, SHAPED_OPAQUE, SHAPED_KEY, SHAPED_SECRETS, STORAGE_SIGNATURE } = require('../helpers/synthetic-token.js');
const { measureMs, scalingTimes } = require('../helpers/scaling-times.js');
const { namesCredential } = require('../../../../../../plugins/model-apps/engine/contract/token-shapes.js');
const redaction = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');

const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');
const ENV = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };
const inChild = (source, encoding = 'utf8') => spawnSync(process.execPath, ['-e', source], { cwd: SCRIPTS, encoding, env: ENV });
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const noSecret = (label, text) => { for (const secret of SHAPED_SECRETS) assert.ok(!text.includes(secret), `${label}: ${text}`); };

const STORAGE_PREFIX = 'Authorization: SharedKey ';
const STORAGE_VALUE = `samplestore:${STORAGE_SIGNATURE}`;
const STORAGE_HEADER = `Authorization: SharedKey ${STORAGE_VALUE}`;
const MASKED_HEADER = 'Authorization: SharedKey <token>';
const GRAMMAR_FORMS = ['text', 'data', 'stream'];
for (const plugin of ['model-apps', 'pcf']) {
  const { redactShapes, shapeSpans } = require(path.join(REPO_ROOT, 'plugins', plugin, 'engine', 'contract', 'token-shapes.js'));
  test(`${plugin} preserves SharedKey lookalikes and account-only forms`, () => {
    const cases = [
      ['SharedKey authorization is required.', 'SharedKey authorization is required.'],
      [`Authorization: SharedKeyLite ${STORAGE_VALUE}`, `Authorization: SharedKeyLite ${STORAGE_VALUE}`],
      [`account and signature: ${STORAGE_VALUE}`, `account and signature: ${STORAGE_VALUE}`],
      ['Authorization: SharedKey <account>:+/8=', 'Authorization: SharedKey <account>:+/8='],
      ['Authorization: SharedKey ${storageValue}', 'Authorization: SharedKey ${storageValue}'],
      ['Authorization: SharedKey samplestore:', 'Authorization: SharedKey <token>:'],
      ['Authorization: SharedKey samplestore: +/8=', 'Authorization: SharedKey <token>: +/8='],
      [String.raw`Authorization="SharedKey samplestore:\"+/8="`, String.raw`Authorization="SharedKey <token>:\"+/8="`],
      [`Authorization: Basic ${STORAGE_VALUE}`, `Authorization: Basic <token>:${STORAGE_SIGNATURE}`],
      [`Authorization: SharedKey samplestore:${SHAPED_JWT}`, 'Authorization: SharedKey <token>:<token>'],
    ];
    for (const form of GRAMMAR_FORMS) {
      for (const [input, expected] of cases) assert.equal(redactShapes(input, form), expected, `${form}: ${input}`);
    }
  });

  test(`${plugin} preserves SharedKey continuations that are not storage signatures`, () => {
    const continuations = [
      '/* note */', 'hello', '/a/b',
      STORAGE_SIGNATURE.slice(0, -1), `${STORAGE_SIGNATURE}=`, `${STORAGE_SIGNATURE}A`,
      `${STORAGE_SIGNATURE.slice(0, -2)}9=`,
    ];
    for (const form of GRAMMAR_FORMS) {
      for (const continuation of continuations) {
        assert.equal(redactShapes(`${STORAGE_PREFIX}samplestore:${continuation}`, form), `${MASKED_HEADER}:${continuation}`, `${form}: ${continuation}`);
      }
    }
  });

  test(`${plugin} masks the complete SharedKey value without changing its surroundings`, () => {
    const surrounds = [
      ['Authorization: SharedKey ', ', next'],
      ['Authorization = "sHaReDkEy\t ', '".'],
      ['{"Authorization":"SharedKey ', '","note":"kept"}'],
      ['(proxy sent Authorization: SharedKey ', ').'],
      ['Authorization: SharedKey ', '.'],
    ];
    for (const form of GRAMMAR_FORMS) {
      for (const [before, after] of surrounds) {
        const input = before + STORAGE_VALUE + after;
        const expected = before + '<token>' + after;
        assert.deepEqual(shapeSpans(input, form), [[before.length, before.length + STORAGE_VALUE.length]], `${form}: ${input}`);
        assert.equal(redactShapes(input, form), expected);
        assert.equal(redactShapes(expected, form), expected);
      }
    }
  });
}

// ---- artifact bytes: as before ---------------------------------------------------------------------------------------------------------------------------------

// A page's source as a maker writes it: code whose words are a credential's (`password =`, `Authorization`, `sig ==`), a sample JWT and connection string it really
// holds, and markup with a signed URL.
const NAMED = 'Fak3~N0t.1A~R3al-Va1ue_7x';
const PAGE_SOURCE = [
  'const password = getSetting();',
  "headers.Authorization = 'Bearer ' + token;",
  'if (sig == expected && password === confirm) ok();',
  `const sample = '${SHAPED_JWT}';`,
  `// Authorization: Bearer ${SHAPED_OPAQUE}`,
  `// client_secret=${NAMED} password=${NAMED}`,
  `const body = { client_secret: '${NAMED}' };`,
  `const cs = 'DefaultEndpointsProtocol=https;AccountName=contoso;AccountKey=${SHAPED_KEY};';`,
  '<a href="https://contoso.blob.core.windows.net/p/a.zip?sv=2024&sig=abc%2Bdef">download</a>',
  '',
].join('\r\n');
// Binary content whose bytes spell the same shapes, among every byte value.
const BINARY = Buffer.concat([Buffer.from([0, 255, 0x1b, 0x5b]), Buffer.from(`${SHAPED_JWT}\u0000Password=x;AccountKey=${SHAPED_KEY}`, 'latin1'), Buffer.from([...Array(256).keys()])]);
const OBTAINED = 'obtainedTokenOfThisProcess0123456789abcdefghijklmn';

test('a maker\'s artifact is written byte for byte, hash for hash, when it holds a token\'s shape — code, a sample JWT, a connection string, binary bytes — once pac ran and a token was noted; only a token this process obtained is taken out of it, as before', () => {
  const dir = makeTempDir('shape-artifacts-');
  const run = inChild(`
    const path = require('node:path');
    const { runPac } = require('./host/pac-fallback.js');
    const { noteToken } = require('./host/output-redaction.js');
    const { writeFileSafe, appendFileSafe } = require('./host/safe-fs.js');
    const { writeFileAtomic } = require('./host/apply-snapshot-store.js');
    const dir = ${JSON.stringify(dir)};
    const source = ${JSON.stringify(PAGE_SOURCE)};
    const binary = Buffer.from(${JSON.stringify(BINARY.toString('base64'))}, 'base64');
    (async () => {
      await runPac(['solution', 'list'], { label: 'pac solution list', spawn: () => ({ status: 0, stdout: 'Done.', stderr: '' }) });
      noteToken(${JSON.stringify(OBTAINED)});
      writeFileSafe(path.join(dir, 'page.js'), source);
      writeFileSafe(path.join(dir, 'blob.bin'), binary);
      appendFileSafe(path.join(dir, 'append.js'), source);
      writeFileAtomic(path.join(dir, 'atomic.js'), source);
      writeFileSafe(path.join(dir, 'obtained.txt'), 'said ' + ${JSON.stringify(OBTAINED)} + ' twice');
    })();
  `);
  assert.equal(run.status, 0, run.stderr);
  for (const [name, expected] of [['page.js', Buffer.from(PAGE_SOURCE)], ['append.js', Buffer.from(PAGE_SOURCE)], ['atomic.js', Buffer.from(PAGE_SOURCE)], ['blob.bin', BINARY]]) {
    const written = fs.readFileSync(path.join(dir, name));
    assert.equal(sha256(written), sha256(expected), `${name}: ${written.toString('latin1').slice(0, 400)}`);
  }
  assert.equal(fs.readFileSync(path.join(dir, 'obtained.txt'), 'utf8'), 'said <token> twice', 'a token the process obtained is still taken out of what it writes');
});

// ---- composed text: the result, read value by value -------------------------------------------------------------------------------------------------------------

test('a result is read value by value before it is serialised, in a process that ran nothing and noted nothing: a shape after a line break goes, its diagnostics lose a URL\'s query, its data keeps one, and code stays', () => {
  const failure = 'HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/appmodules?$select=name: refused';
  const payload = {
    ok: false,
    error: `${failure}\nBearer ${SHAPED_OPAQUE}`,
    errors: [{ step: 'pages', message: `read failed at https://contoso.example/a?b=1\n${SHAPED_JWT}` }, 'plain'],
    warnings: ['see https://learn.microsoft.com/power-apps/x?view=1#permissions'],
    fallback: { code: 'PAC', message: `pac said AccountKey=${SHAPED_KEY};` },
    result: { url: 'https://contoso.crm.dynamics.com/main.aspx?appid=1', source: 'const password = getSetting();', said: `{"note":"x"}\nAuthorization: Bearer ${SHAPED_OPAQUE}` },
  };
  const run = inChild(`require('./host/dataverse-auth.js').emitResult(false, ${JSON.stringify(payload)});`);
  assert.equal(run.status, 1, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), {
    ok: false,
    error: 'HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/appmodules: refused\nBearer <token>',
    errors: [{ step: 'pages', message: 'read failed at https://contoso.example/a\n<token>' }, 'plain'],
    warnings: ['see https://learn.microsoft.com/power-apps/x#permissions'],
    fallback: { code: 'PAC', message: 'pac said AccountKey=<token>;' },
    result: { url: 'https://contoso.crm.dynamics.com/main.aspx?appid=1', source: 'const password = getSetting();', said: '{"note":"x"}\nAuthorization: Bearer <token>' },
  });
  assert.equal(run.stderr, 'Operation completed with 2 error(s); see stdout JSON\n');
  const failed = inChild(`require('./host/dataverse-auth.js').emitResult(false, { ok: false, error: ${JSON.stringify(payload.error)} });`);
  assert.equal(failed.stderr, 'HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/appmodules: refused\nBearer <token>\n');
  const ascii = inChild(`require('./host/dataverse-auth.js').emitResult(true, { note: 'é — refused\\nBearer ${SHAPED_OPAQUE}' }, { ascii: true });`);
  assert.equal(ascii.status, 0, ascii.stderr);
  assert.match(ascii.stdout, /^[\x00-\x7e]*$/, 'still ASCII');
  assert.deepEqual(JSON.parse(ascii.stdout), { note: 'é — refused\nBearer <token>' });
  for (const text of [run.stdout, run.stderr, failed.stdout, failed.stderr, ascii.stdout]) noSecret('result', text);
});

test('the build journal is read value by value before each line is serialised: a step\'s error that repeats what pac said keeps its line breaks and loses the shapes', () => {
  const dir = makeTempDir('shape-journal-');
  const { openJournal } = require('../../../../../../plugins/model-apps/scripts/host/build-journal.js');
  const journal = openJournal(dir, { app: 'contoso_app' });
  journal.record({ phase: 'solution', label: 'import', status: 'failed', error: `pac said:\nBearer ${SHAPED_OPAQUE} and ${SHAPED_JWT}`, source: 'const password = getSetting();' });
  journal.close({ status: 'halt' });
  const log = fs.readFileSync(path.join(dir, 'build-log.jsonl'), 'utf8');
  const status = fs.readFileSync(path.join(dir, 'build-status.json'), 'utf8');
  noSecret('journal', log + status);
  const step = log.trim().split('\n').map((line) => JSON.parse(line)).find((line) => line.event === 'step');
  assert.equal(step.error, 'pac said:\nBearer <token> and <token>');
  assert.equal(step.source, 'const password = getSetting();');
});

test('the build journal masks a member named as a credential whatever its value looks like: the line and the status file', () => {
  const dir = makeTempDir('shape-journal-key-');
  const { openJournal } = require('../../../../../../plugins/model-apps/scripts/host/build-journal.js');
  const journal = openJournal(dir, { app: 'contoso_app', client_secret: 'opaque value with no shape' });
  journal.record({ phase: 'auth', label: 'token', status: 'failed', detail: { access_token: 'opaque', note: 'kept' } });
  journal.close({ status: 'halt' });
  const log = fs.readFileSync(path.join(dir, 'build-log.jsonl'), 'utf8');
  const status = fs.readFileSync(path.join(dir, 'build-status.json'), 'utf8');
  assert.ok(!log.includes('opaque') && !status.includes('opaque'), log + status);
  const step = log.trim().split('\n').map((line) => JSON.parse(line)).find((line) => line.event === 'step');
  assert.deepEqual(step.detail, { access_token: '<token>', note: 'kept' });
});

// ---- composed text: the offline lint's envelopes ------------------------------------------------------------------------------------------------------------------

test('the offline lint prints its --json envelopes through the composed serialiser — a usage error and a report — and exits as before', () => {
  const lint = (...args) => spawnSync(process.execPath, [path.join(SCRIPTS, 'lint-app-spec.js'), ...args], { cwd: SCRIPTS, encoding: 'utf8', env: ENV });
  const usage = lint('--json', '--spec', `Bearer ${SHAPED_OPAQUE}`, 'stray');
  assert.equal(usage.status, 1, usage.stderr);
  const envelope = JSON.parse(usage.stdout);
  assert.equal(envelope.ok, false);
  assert.match(envelope.errors[0], /^usage: unexpected argument\(s\): stray --spec was parsed as 'Bearer <token>'/);
  assert.match(usage.stderr, /--spec was parsed as 'Bearer <token>'/);
  const dir = makeTempDir('shape-lint-');
  const spec = path.join(dir, 'app-spec.json');
  fs.writeFileSync(spec, JSON.stringify({ schemaVersion: '1.0', solution: { uniqueName: 'x', publisherPrefix: 'x' }, app: { name: 'x', uniqueName: 'x' }, entities: [{ schemaName: `Bearer ${SHAPED_OPAQUE}` }] }));
  const report = lint('--json', '--spec', spec);
  assert.equal(report.status, 1, report.stderr);
  const answer = JSON.parse(report.stdout);
  assert.equal(answer.ok, false);
  assert.ok(answer.errors.some((e) => e.includes('entity Bearer <token>')), report.stdout);
  for (const text of [usage.stdout, usage.stderr, report.stdout, report.stderr]) noSecret('lint', text);
});

function lintUsage(header, expectedHeader) {
  const run = spawnSync(process.execPath, [path.join(SCRIPTS, 'lint-app-spec.js'), '--json', '--spec', header, 'stray'], { cwd: SCRIPTS, encoding: 'utf8', env: ENV });
  const usage = `unexpected argument(s): stray --spec was parsed as '${expectedHeader}' — if the path contains spaces, quote it: --spec "@C:\\path with spaces\\app-spec.json"\n`
    + 'Usage: node lint-app-spec.js --spec @<path-to-app-spec.json> [--profile design|plan|deploy|structural] [--strict] [--json]';
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.stdout, `${JSON.stringify({ ok: false, profile: null, errors: [`usage: ${usage}`], warnings: [] })}\n`);
  assert.equal(run.stderr, `${usage}\n`);
}

test('lint JSON usage diagnostics mask a SharedKeyLite value and keep an existing marker', () => {
  lintUsage(MASKED_HEADER, MASKED_HEADER);
  lintUsage(`Authorization: SharedKeyLite ${STORAGE_VALUE}`, 'Authorization: SharedKeyLite <token>');
});

test('lint JSON usage diagnostics mask the full SharedKey value', () => {
  lintUsage(`(${STORAGE_HEADER})`, `(${MASKED_HEADER})`);
});

// ---- a name and its value in a sentence: a service's words and a maker's, wherever they are printed ----------------------------------------------------------------------

test('REAL PROCESS: a credential named in a service\'s error or a description is masked in a result, in what is written to either stream as text and as bytes, and in the error that ends the process', () => {
  const said = `AADSTS7000215: client_secret=${NAMED} is not valid`;
  const masked = 'AADSTS7000215: client_secret=<token> is not valid';
  const emitted = inChild(`require('./host/dataverse-auth.js').emitResult(false, ${JSON.stringify({ ok: false, error: said, apps: [{ name: 'contoso_app', description: said, access_token: 'a column' }, { accessToken: NAMED }] })});`);
  assert.deepEqual(JSON.parse(emitted.stdout), { ok: false, error: masked, apps: [{ name: 'contoso_app', description: masked, access_token: 'a column' }, { accessToken: '<token>' }] });
  assert.equal(emitted.stderr, `${masked}\n`);
  const streams = inChild(`
    require('./host/output-redaction.js').noteToken(${JSON.stringify(OBTAINED)});
    process.stdout.write(${JSON.stringify(JSON.stringify({ description: `"${said}"` }))});
    process.stderr.write(Buffer.from(${JSON.stringify(`${said}\n`)}));
    throw new Error(${JSON.stringify(said)});
  `);
  assert.deepEqual(JSON.parse(streams.stdout), { description: `"${masked}"` });
  assert.ok(streams.stderr.startsWith(`${said.replace(NAMED, '*'.repeat(NAMED.length))}\nUncaught `) && streams.stderr.includes(`Error: ${masked}\n`), streams.stderr);
  assert.equal(streams.stderr.includes(NAMED), false, streams.stderr);
});

test('the previews of a spec and a usage error, printed by a process that obtained no token, mask a credential a description or an argument holds; the spec file stays as it is', () => {
  const dir = makeTempDir('shape-preview-');
  const file = path.join(dir, 'app-spec.json');
  const spec = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'evals', 'model-apps', 'app-builder', 'fixtures', '1-support-desk', 'app-spec.json'), 'utf8'));
  const said = `Desk client_secret=${NAMED} end`;
  spec.app.name = said;
  spec.entities[0].columns[0].displayName = said;
  fs.writeFileSync(file, JSON.stringify(spec));
  const before = fs.readFileSync(file);
  const run = (script, ...args) => spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd: dir, encoding: 'utf8', env: ENV });
  for (const script of ['preview-app.js', 'preview-form.js']) {
    const preview = run(script, '--spec', `@${file}`);
    assert.equal(preview.status, 0, preview.stderr);
    assert.ok(preview.stdout.includes('Desk client_secret=<token> end') && !preview.stdout.includes(NAMED), `${script}: ${preview.stdout.slice(0, 600)}`);
  }
  assert.deepEqual(fs.readFileSync(file), before);
  for (const args of [['apps.js', 'list', 'x'], ['genpage.js', 'list', 'x'], ['genpage-shared-check.js'], ['list-tables.js'], ['list-command-states.js'], ['get-lookup-metadata.js'], ['connector.js'], ['solution-settings.js'], ['plan-app-promotion.js'], ['solutions.js'], ['data-fix.js'], ['genpage-plan-provenance.js', 'verify']]) {
    const usage = run(...args.filter((arg) => arg !== 'x'), `client_secret=${NAMED}`);
    assert.equal(usage.status, 1, usage.stderr);
    const said = `${usage.stdout}${usage.stderr}`;
    assert.ok(said.includes("'client_secret=<token>'") && !said.includes(NAMED), `${args[0]}: ${said}`);
  }
  // A file that is no JSON, or that cannot be read: Node prints the source line of an error nothing catches, which for JSON.parse's own is the file's.
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, `{ "app": client_secret=${NAMED} }`);
  for (const args of [['preview-app.js', '--spec', `@${broken}`], ['preview-form.js', '--spec', `@${broken}`], ['write-page-plan.js', '--working-dir', dir, '--spec', `@${broken}`], ['dataverse-request.js', 'https://contoso.crm.dynamics.com', 'POST', 'x', '--body', `@${broken}`],
    ['preview-app.js', '--spec', `@${path.join(dir, `client_secret=${NAMED}`)}`], ['build-model-app.js', '--env', 'https://contoso.crm.dynamics.com', '--spec', `@${file}`, '--authorize', `client_secret=${NAMED}`],
    ['build-model-app.js', '--env', 'https://contoso.crm.dynamics.com', '--spec', `@${file}`, '--no-live-plan', '--deployment-settings', path.join(dir, `client_secret=${NAMED}`)]]) {
    const failed = run(...args);
    assert.equal(failed.status, 1, `${args[0]}: ${failed.stderr}`);
    assert.ok(failed.stderr.length > 0 && !`${failed.stdout}${failed.stderr}`.includes(NAMED), `${args.join(' ')}: ${failed.stderr}`);
  }
});

// ---- a value ASSIGNED to a credential's name in a service's words, whatever it looks like ---------------------------------------------------------------------------------------

const REFUSAL = 'The service refused client_secret=hunter2 for this app, refresh_token = Sample9';
const REFUSAL_SHOWN = 'The service refused client_secret=<token> for this app, refresh_token = <token>';

test('a value assigned to an OAuth name in a service\'s words is taken out, whatever it looks like, and what is no value, a maker\'s data and other names stay', () => {
  const { redactShapes, diagnosticText, resultReplacer } = require('../../../../../../plugins/model-apps/engine/contract/token-shapes.js');
  const ID = '<token>';
  const assigned = [
    [REFUSAL, REFUSAL_SHOWN], ['client_assertion: abc123', `client_assertion: ${ID}`], ["{'client_secret':'abc123'}", `{'client_secret':'${ID}'}`], ['client_secret=hunter.', `client_secret=${ID}.`], ['(id_token=p@ss1)', `(id_token=${ID})`],
    ['--client-secret abc123 given', `--client-secret ${ID} given`], ['AZURE_CLIENT_SECRET=ab;c1, retry', `AZURE_CLIENT_SECRET=${ID}, retry`], ['client_secret=abc,client_id=7; retry', `client_secret=${ID},client_id=7; retry`],
    ['//registry.test/:_authToken=abc1', `//registry.test/:_authToken=${ID}`], ['access_token="a\\"b1" x', `access_token="${ID}" x`], ["client_secret: 'abc12", `client_secret: '${ID}`], ['client_secret=$3cr3t!', `client_secret=${ID}`], ['x\\nclientSecret=abc1\\ny', `x\\nclientSecret=${ID}\\ny`],
    [JSON.stringify(JSON.stringify({ accessToken: 'abc 1'.replace(' ', '') })), JSON.stringify(JSON.stringify({ accessToken: ID }))], ['client_secret\u00a0=\u00a0Sample9', `client_secret\u00a0=\u00a0${ID}`],
    // A name right after a terminal's colour or an escape in digits, and a colour of its own around the sign and the value: as they are, and serialised.
    ...['\x1b[31mclient_secret=@\x1b[0m', '\x1b[1;31mclient_secret\x1b[0m=\x1b[33m@\x1b[0m rest', '\x1b[36mrefresh_token\x1b[0m: "@"'].flatMap((text) => [text, JSON.stringify({ error: text }), JSON.stringify(JSON.stringify({ error: text }))]).map((text) => [text.replace('@', 'hunter2'), text.replace('@', ID)]),
    ['{"error":"\\u0022clientSecret\\u0022:\\u0022hunter2\\u0022"}', `{"error":"\\u0022clientSecret\\u0022:\\u0022${ID}\\u0022"}`],
    // What only begins like a placeholder is a value.
    ...['*MySecret99', '[MySecret99', '(MySecret99', '{MySecret99', '<MySecret99', '${MySecret99', '****Secret99', 'XKJHGQWERTYUIOPASDFGHJKL', 'ABCD-EFGH-IJKL', 'MySecret(99', 'your-secret99'].flatMap((value) => [[`client_secret=${value} was refused`, `client_secret=${ID} was refused`], [`"client_secret":"${value}"`, `"client_secret":"${ID}"`]]),
    ['<p>client_secret=<b>hunter2</b></p>', `<p>client_secret=<b>${ID}</b></p>`],
  ];
  for (const [text, shown] of assigned) {
    for (const form of ['words', 'log']) {
      assert.equal(redactShapes(text, form), shown, form);
      assert.equal(redactShapes(shown, form), shown, 'a second reading changes nothing');
    }
    assert.equal(diagnosticText(text), shown);
    // The same text in what a maker asked for, and in a write to stdout.
    for (const form of ['data', 'stream']) assert.equal(redactShapes(text, form), text, form);
  }
  for (const text of [
    'client_secret=undefined', 'client_secret=null', 'client_secret="missing"', 'the client_secret: required', 'client_secret: must be set', 'access_token: OAuth2 bearer credential', 'client_secret: app-level secret', 'access_token: TwoOptions', 'client_secret=not-configured',
    'client_secret=getSecret()', 'client_secret=process.env.SECRET', 'const access_token = token;', '{ access_token: varToken }', "'client_secret='+value1+'&x'", 'client_secret == x1', 'client_secret=${SECRET}', 'client_secret=%PWD%', 'client_secret=<your secret1>', 'client_secret=YOUR_SECRET', 'client_secret=...',
    'client_secret=CLIENT_SECRET', 'client_secret=YOURSECRET', 'client_secret=YOUR-SECRET', 'client_secret=<secret>', '"client_secret":"<secret1>"', 'client_secret=***', 'client_secret=********, x', 'client_secret=***REDACTED***', 'client_secret=[redacted1]', 'client_secret=(optional, string1)', 'client_secret={{secret1}}',
    'client_secret=%(secret1)s', 'client_secret="${PREFIX1}x"', 'client_secret=your-secret-here', 'client_secret=getSecret(a, b1) x', 'client_secret=tokens1[0]', 'access_token = getToken1(\n', '{"access_token":{"a1":1},"id_token":[1,2]}', '\x1b[31mclient_secret=<token>\x1b[0m',
    'client_secret: https://learn.microsoft.com/entra/x1', 'access_token: 401 Unauthorized', 'client_secret: AADSTS7000215: Invalid client secret', 'id_token: RS256 is not supported', 'client_secret= was empty', 'client_secret_id=abc1', '{"message":"send client_secret=","next":"a1"}', '{"access_token":12345,"a":1}',
    'sig=approved1', 'sig == expected', 'password=hunter2', 'password: hunter2', 'password = getSetting()',
  ]) for (const form of ['words', 'log']) assert.equal(redactShapes(text, form), text, form);
  // A result: what says why something failed is read as words, at any depth; the rows, the spec and the texts a caller asked for are not, whatever a column is called.
  const said = 'client_secret=hunter2';
  const result = {
    ok: false, error: said, errors: [{ message: said, details: { clientSecret: 'hunter2', clientId: 'x' } }], text: said, plan: [{ label: said, stateWhy: said, reason: said }], unverified: [`form:x (${said})`],
    data: { value: [{ reason: said, error: said, message: said }] }, spec: { rules: [{ message: said }] }, rows: [{ warning: said }], pages: [{ source: said, name: said }],
  };
  const shown = 'client_secret=<token>';
  assert.deepEqual(JSON.parse(redaction.composedJson(result)), {
    ...result, error: shown, errors: [{ message: shown, details: { clientSecret: '<token>', clientId: 'x' } }], plan: [{ label: said, stateWhy: shown, reason: shown }], unverified: [`form:x (${shown})`],
  });
  assert.equal(JSON.stringify([{ reason: said }], resultReplacer([])), JSON.stringify([{ reason: said }]), 'a result that is a list is data');
});

test('only a member the tool fills with a service\'s or another program\'s words is read as words: a maker\'s own text called `notes`, `detail` or `message` stays', () => {
  const said = 'client_secret=demo123';
  const shown = 'client_secret=<token>';
  const makers = { notes: said, note: said, detail: said, message: said, messages: [{ sender: 'user', message: said }], prompt: said, agentMessage: said, userMessage: said, kept: said, blockers: [said] };
  const result = (text) => ({
    pages: [{ ...makers, reason: text }], notes: [said],
    // Each as the command that fills it does: a check of a verify, what a teardown left, an unconfirmed write, a page whose publish failed, the answer of WhoAmI, what a program printed.
    report: { checks: [{ kind: 'form', name: said, detail: text }], missing: [`verify-unrunnable:${text}`] }, skipped: [{ id: '1', reason: 'failed', detail: text }], unknown: [{ key: said, code: 'x', message: text }],
    upload: { publish: { kind: 'failed', detail: text } }, whoAmI: { ok: false, status: 403, message: text }, gate: { summary: { stdout: text, stderr: text }, logTail: [text] },
    failed: [{ page: { ...makers }, error: text }],
  });
  assert.deepEqual(JSON.parse(redaction.composedJson({ ok: false, message: said, detail: said, ...result(said) })), { ok: false, message: shown, detail: shown, ...result(shown) });
});

test('the journal and the status file of a build take out a value assigned to a credential\'s name in a step\'s error', () => {
  const dir = makeTempDir('named-journal-');
  const { openJournal } = require('../../../../../../plugins/model-apps/scripts/host/build-journal.js');
  const journal = openJournal(dir, { app: 'contoso_app' });
  journal.record({ phase: 'solution', label: 'import', status: 'failed', error: REFUSAL, source: 'const access_token = token;' });
  journal.close({ status: 'halt', error: REFUSAL });
  for (const name of ['build-log.jsonl', 'build-status.json']) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.ok(text.includes(REFUSAL_SHOWN) && !/hunter2|Sample9/.test(text), `${name}: ${text}`);
  }
  assert.ok(fs.readFileSync(path.join(dir, 'build-log.jsonl'), 'utf8').includes('const access_token = token;'));
});

test('REAL PROCESS: a service that refuses every request in words that hold a credential - build, verify, download, page upload and the rest - and nothing printed or written holds it', () => {
  const dir = makeTempDir('named-refusal-');
  fs.copyFileSync(path.join(REPO_ROOT, 'evals', 'model-apps', 'app-builder', 'fixtures', '1-support-desk', 'app-spec.json'), path.join(dir, 'app-spec.json'));
  for (const name of ['page.tsx', 'prompt.txt', 'message.txt']) fs.writeFileSync(path.join(dir, name), 'export default function Page() { return null; }\n');
  const env = 'https://contoso.crm.dynamics.com';
  const [app, page] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const spec = ['--env', env, '--spec', '@app-spec.json'];
  // The one read a download needs before it reads the app.
  const routes = JSON.stringify([{ match: '^GET .*/organizations', body: { value: [{ languagecode: 1033, organizationid: app }] } }]);
  const upload = ['--code-file', 'page.tsx', '--prompt-file', 'prompt.txt', '--agent-message-file', 'message.txt'];
  for (const args of [
    ['build-model-app.js', ...spec, '--language-code', '1033'], ['verify-model-app.js', ...spec], ['download-model-app.js', '--env', env, '--app', 'contoso_app', '--out', 'out'], ['teardown-model-app.js', ...spec, '--apply', '--allow-destructive'],
    ['genpage-upload.js', '--env', env, '--name', 'Page', ...upload], ['genpage-upload.js', '--env', env, '--app-id', app, '--page-id', page, ...upload], ['genpage.js', 'download', '--env', env, '--page-id', page, '--output-directory', 'pages'], ['genpage.js', 'list', '--env', env],
    ['apps.js', 'list', '--env', env], ['list-tables.js', '--env', env], ['ai-preflight.js', '--env', env], ['add-page-to-solution.js', env, app, page], ['dataverse-request.js', env, 'GET', 'accounts'],
  ]) {
    const run = spawnSync(process.execPath, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'fake-refusal-preload.js'), path.join(SCRIPTS, args[0]), ...args.slice(1)], { cwd: dir, encoding: 'utf8', timeout: 120000, env: { ...ENV, FAKE_REFUSAL: REFUSAL, FAKE_REFUSAL_ROUTES: routes } });
    const printed = `${run.stdout}${run.stderr}`;
    assert.notEqual(run.status, 97, `${args.slice(0, 2).join(' ')} started a real CLI (helpers/fake-refusal-preload.js): ${printed}`);
    assert.ok(printed.includes('client_secret=<token>'), `${args.slice(0, 2).join(' ')} prints the reason: ${printed.slice(0, 600)}`);
    assert.ok(!/hunter2|Sample9/.test(printed), `${args.slice(0, 2).join(' ')}: ${printed}`);
  }
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) if (entry.isFile()) assert.ok(!/hunter2|Sample9/.test(fs.readFileSync(path.join(entry.parentPath || entry.path, entry.name), 'utf8')), entry.name);
});

test('REAL PROCESS: a live build plan whose reads are refused in words that repeat the request says the status, the address and the reason on both streams, and nothing of the query or of a credential', () => {
  const dir = makeTempDir('plan-refused-');
  const text = (value) => ({ 1033: value });
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify({
    schemaVersion: 2, solution: { uniqueName: 'ContosoPlan', publisherPrefix: 'contoso', displayName: 'Contoso Plan' }, app: { name: 'Quarterly Layoffs', uniqueName: 'contoso_quarterlylayoffs' },
    entities: [{ schemaName: 'contoso_project', displayName: text('Project'), pluralName: text('Projects'), primaryAttribute: { schemaName: 'contoso_name', displayName: text('Name') }, columns: [] }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Work', subAreas: [{ entity: 'contoso_project', title: 'Projects' }] }] }] },
  }));
  const refused = 'Principal lacks a privilege for';
  for (const repeated of ["/api/data/v9.0/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20%27contoso_quarterlylayoffs%27", '"appmodules?$filter=uniquename eq \'contoso_quarterlylayoffs\'&$top=1"', 'https://contoso.crm.dynamics.com/api/data/v9.0/appmodules?$select=appmoduleid&$filter=uniquename eq \'contoso_quarterlylayoffs\'']) {
    const run = spawnSync(process.execPath, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'fake-refusal-preload.js'), path.join(SCRIPTS, 'build-model-app.js'), '--env', 'https://contoso.crm.dynamics.com', '--spec', '@app-spec.json', '--workspace', 'workspace'], { cwd: dir, encoding: 'utf8', timeout: 120000, env: { ...ENV, FAKE_REFUSAL: `${refused} ${repeated} here` } });
    for (const [name, printed] of [['stdout', run.stdout], ['stderr', run.stderr]]) {
      assert.ok(/HTTP 403 from https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0\/appmodules: Principal lacks a privilege for \S*appmodules\S* here/.test(printed), `${name} keeps the reason: ${printed.slice(-800)}`);
      assert.doesNotMatch(printed, /\$select|\$filter|\$top|uniquename(?: |%20)eq/, name);
    }
  }
  // The credentials a gateway repeats in the same place.
  for (const [said, shown] of [
    ['Authorization: DPoP q7Rt2LmZ9w, Authorization: Bearer <token>q7Rt2LmZ9w, client_secret=<Hunter2024>', 'Authorization: DPoP <token>, Authorization: Bearer <token>, client_secret=<token>'],
    ['password: q7Rt2LmZ9w', 'password: <token>'], ['x-api-key: q7Rt2LmZ9w', 'x-api-key: <token>'], ['Authorization: Digest username="maker", response="q7Rt2LmZ9w"', 'Authorization: Digest <token>'],
  ]) {
    const run = spawnSync(process.execPath, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'fake-refusal-preload.js'), path.join(SCRIPTS, 'build-model-app.js'), '--env', 'https://contoso.crm.dynamics.com', '--spec', '@app-spec.json', '--workspace', 'workspace'], { cwd: dir, encoding: 'utf8', timeout: 120000, env: { ...ENV, FAKE_REFUSAL: `${refused} ${said} here` } });
    for (const [name, printed] of [['stdout', run.stdout], ['stderr', run.stderr]]) {
      assert.ok(printed.includes(`${shown} here`), `${name}: ${printed.slice(-800)}`);
      assert.doesNotMatch(printed, /q7Rt2LmZ9w|Hunter2024/, name);
    }
  }
});

test('REAL PROCESS: stdout keeps what a maker asked for - an answer of a request, byte for byte - and stderr takes out what an error it prints itself assigns to a credential\'s name', () => {
  const answered = { value: [{ name: REFUSAL, reason: REFUSAL, error: 'client_secret=hunter2' }] };
  const ran = (source) => spawnSync(process.execPath, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'fake-refusal-preload.js'), path.join(SCRIPTS, 'dataverse-request.js'), 'https://contoso.crm.dynamics.com', 'GET', source], { encoding: 'utf8', env: { ...ENV, FAKE_REFUSAL: REFUSAL, FAKE_REFUSAL_ROUTES: JSON.stringify([{ match: 'accounts', body: answered }]) } });
  assert.deepEqual(JSON.parse(ran('accounts').stdout), { status: 200, data: answered });
  assert.deepEqual(JSON.parse(ran('contacts').stdout), { status: 403, data: { error: { code: '0x80040220', message: REFUSAL_SHOWN } } });
  const streams = inChild(`require('./host/output-redaction.js').installStreamGuard(); for (const stream of [process.stdout, process.stderr]) { stream.write(${JSON.stringify(REFUSAL)}); stream.write(Buffer.from(${JSON.stringify(REFUSAL)})); }`);
  assert.equal(streams.stdout, REFUSAL + REFUSAL);
  assert.equal(streams.stderr, REFUSAL_SHOWN + REFUSAL.replace('hunter2', '*******').replace('Sample9', '*******'));
});

test('1 MB of near misses of a name and its value in a service\'s words is read in time that grows with the text', () => {
  const { shapeSpans } = require('../../../../../../plugins/model-apps/engine/contract/token-shapes.js');
  const slashes = Array.from({ length: 300 }, (_, i) => `client_secret=${'\\'.repeat(i + 1)}"a`).join('');
  for (const unit of ['client_secret=', 'client_secret: ', 'client_secret   ', 'client_secret="', 'client_secret="a client_secret=\'a ', 'client_secret=\\"a', '--client-secret ', 'client_secret=a,', ',', 'a.b/', 'client_secret=a1', 'client_secret=[', 'client_secret=<a', 'client_secret=a(b', '\x1b[31mclient_secret=', '\x1b[31m', '\\', '"', `client_secret=${'\\'.repeat(1023)}`, slashes]) {
    for (const head of ['', 'client_secret=', 'client_secret="']) {
      const timed = (size) => { const text = head + unit.repeat(Math.ceil(size / unit.length)); return () => measureMs(() => shapeSpans(text, 'words')); };
      timed(1 << 14)();
      const { tSmall, tLarge, ratio } = scalingTimes(timed(1 << 18), timed(1 << 20), { maxRatio: 12, minSmall: 5, maxLarge: 8000 });
      assert.ok(tLarge < 8000 && ratio < 12, `${JSON.stringify([head, unit.slice(0, 40)])}: 256 KB took ${tSmall.toFixed(0)} ms, 1 MB ${tLarge.toFixed(0)} ms`);
    }
  }
});

// ---- composed text: the streams, write by write ---------------------------------------------------------------------------------------------------------------------

// A process that has started a program: a recorder is put on each stream's own `write` BEFORE the guards, so it sees what the guards pass on, and when.
const RECORDED = (writes, out) => `
  const fs = require('node:fs');
  const log = [];
  for (const name of ['stdout', 'stderr']) {
    const stream = process[name];
    const write = stream.write;
    stream.write = function recorded(chunk, ...rest) {
      log.push([name, typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('latin1')]);
      return write.call(this, chunk, ...rest);
    };
  }
  require('./host/process-runner.js').spawnResultSync(process.execPath, ['-e', '0']);
  const passed = [];
  for (const [name, kind, text] of ${JSON.stringify(writes)}) {
    if (kind === 'note') { require('./host/output-redaction.js').noteToken(text); continue; }
    const before = log.length;
    process[name].write(kind === 'bytes' ? Buffer.from(text, 'latin1') : text);
    passed.push(log.slice(before));
  }
  fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify(passed));
`;

test('REAL PROCESS: once a program was started, every write to stdout and stderr is passed on AT ONCE, once and in order — a prompt with no line break, the start of a credential, a piece of a shape — as before the guard; a whole shape in ONE write is masked, text and bytes, and a token the process obtained is taken out as before', () => {
  const out = path.join(makeTempDir('shape-order-'), 'passed.json');
  const writes = [
    ['stdout', 'text', 'Password: '],
    ['stderr', 'text', 'warning: Authorization: '],
    ['stdout', 'text', 'Bearer'],
    ['stderr', 'text', ' retry\n'],
    ['stdout', 'bytes', 'eyJ'],
    ['stdout', 'text', `Authorization: Bearer ${SHAPED_OPAQUE}\n`],
    ['stderr', 'bytes', `token ${SHAPED_JWT}\n`],
    ['stdout', 'note', OBTAINED],
    ['stdout', 'text', 'Enter the code: '],
    ['stderr', 'text', `said ${OBTAINED}\n`],
    ['stdout', 'text', 'done\n'],
  ];
  const run = inChild(RECORDED(writes, out));
  assert.equal(run.status, 0, run.stderr);
  const shown = (name, text) => [[name, text]];
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), [
    shown('stdout', 'Password: '),
    shown('stderr', 'warning: Authorization: '),
    shown('stdout', 'Bearer'),
    shown('stderr', ' retry\n'),
    shown('stdout', 'eyJ'),
    shown('stdout', 'Authorization: Bearer <token>\n'),
    shown('stderr', `token ${'*'.repeat(SHAPED_JWT.length)}\n`),
    shown('stdout', 'Enter the code: '),
    shown('stderr', 'said <token>\n'),
    shown('stdout', 'done\n'),
  ]);
  assert.equal(run.stdout, 'Password: BearereyJAuthorization: Bearer <token>\nEnter the code: done\n');
  for (const text of [run.stdout, run.stderr]) noSecret('stream', text);
});

test('REAL PROCESS: a prompt with no line break on stdout reaches a file it shares with stderr before the stderr line written after it', () => {
  const file = path.join(makeTempDir('shape-shared-fd-'), 'both.txt');
  const fd = fs.openSync(file, 'w');
  try {
    const run = spawnSync(process.execPath, ['-e', `
      require('./host/process-runner.js').spawnResultSync(process.execPath, ['-e', '0']);
      process.stdout.write('Password: ');
      process.stderr.write('warning: retry\\n');
      process.stdout.write('ok\\n');
    `], { cwd: SCRIPTS, env: ENV, stdio: ['ignore', fd, fd] });
    assert.equal(run.status, 0);
  } finally {
    fs.closeSync(fd);
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'Password: warning: retry\nok\n');
});

test('a stream masks a complete SharedKey value in one write without holding split writes', () => {
  const out = path.join(makeTempDir('shape-storage-order-'), 'passed.json');
  const start = `${STORAGE_PREFIX}samplestore:`;
  const writes = [
    ['stdout', 'text', `${STORAGE_HEADER}\n`],
    ['stderr', 'bytes', `${STORAGE_HEADER}\n`],
    ['stdout', 'text', start],
    ['stderr', 'bytes', start],
    ['stdout', 'text', `${STORAGE_SIGNATURE}\n`],
    ['stderr', 'bytes', `${STORAGE_SIGNATURE}\n`],
  ];
  const run = inChild(RECORDED(writes, out));
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), [
    [['stdout', `${MASKED_HEADER}\n`]],
    [['stderr', `${STORAGE_PREFIX}${'*'.repeat(STORAGE_VALUE.length)}\n`]],
    [['stdout', `${MASKED_HEADER}:`]],
    [['stderr', `${STORAGE_PREFIX}${'*'.repeat('samplestore'.length)}:`]],
    [['stdout', `${STORAGE_SIGNATURE}\n`]],
    [['stderr', `${STORAGE_SIGNATURE}\n`]],
  ]);
});

test('a shape right after an escape two writes share is read: the letter that finishes the escape is not the first of a word', () => {
  for (const [first, next, expected] of [
    ['{"m":"x\\', `nBearer ${SHAPED_OPAQUE}"}`, '{"m":"x\\nBearer <token>"}'],
    ['{"m":"x\\u00', `0aBearer ${SHAPED_OPAQUE}"}`, '{"m":"x\\u000aBearer <token>"}'],
    ['x\\', 'nPassword=synthetic;Server=y', 'x\\nPassword=<token>;Server=y'],
    ['a ', 'nPassword=synthetic;Server=y', 'a nPassword=synthetic;Server=y'],
    ['a\\', 'nBear with me', 'a\\nBear with me'],
  ]) for (const bytes of [false, true]) {
    const written = [];
    const stream = { write(chunk) { written.push(chunk.toString('latin1')); return true; } };
    redaction.guardShapes(stream);
    for (const piece of [first, next]) stream.write(bytes ? Buffer.from(piece) : piece);
    assert.equal(written.join('').replace(/\*+/g, '<token>'), expected);
  }
});

test('REAL PROCESS: a process that started a program through the runner and then fails prints what Node prints — the same bytes as one that started it directly', () => {
  const dir = makeTempDir('shape-fatal-');
  const script = path.join(dir, 'fails.js');
  fs.writeFileSync(script, [
    `if (process.argv[2] === 'runner') require(${JSON.stringify(path.join(SCRIPTS, 'host', 'process-runner.js'))}).spawnResultSync(process.execPath, ['-e', '0']);`,
    "else require('node:child_process').spawnSync(process.execPath, ['-e', '0']);",
    "throw new Error('the read failed at https://contoso.crm.dynamics.com/api/data/v9.2/appmodules?$select=name');",
    '',
  ].join('\n'));
  const fails = (how) => spawnSync(process.execPath, [script, how], { cwd: dir, encoding: 'utf8', env: ENV });
  const viaRunner = fails('runner');
  const direct = fails('direct');
  assert.equal(viaRunner.status, 1);
  assert.equal(direct.status, 1);
  assert.equal(viaRunner.stderr, direct.stderr);
  assert.match(viaRunner.stderr, /^throw new Error/m, 'Node\'s source excerpt');
});

// A stream as Node's: it records what it was handed and calls a callback.
function fakeStream() {
  const seen = [];
  return {
    seen,
    write(chunk, ...rest) {
      seen.push(chunk);
      const callback = rest.find((arg) => typeof arg === 'function');
      if (callback) callback();
      return true;
    },
  };
}

test('the shape layer of a stream reads each write on its own and holds nothing: a write with no shape is the very chunk, handed on before write returns, with its callback; a whole shape is masked, text as <token> and bytes byte for byte', () => {
  const stream = fakeStream();
  assert.equal(redaction.guardShapes(stream), true);
  assert.equal(redaction.guardShapes(stream), false, 'guarded once');
  const clean = Buffer.from('a line with no shape\n');
  stream.write(clean);
  assert.equal(stream.seen[0], clean, 'the very chunk');
  let called = 0;
  stream.write('\x1b[1mAuthorization: Bearer ', () => { called += 1; });
  assert.equal(called, 1);
  assert.equal(stream.seen[1], '\x1b[1mAuthorization: Bearer ', 'the start of a credential is not held');
  stream.write('Authorization: Bearer abc123\x1b[0m\n');
  assert.equal(stream.seen[2], 'Authorization: Bearer <token>\x1b[0m\n');
  stream.write(Buffer.from('Authorization: Bearer abc123\n'));
  assert.equal(Buffer.from(stream.seen[3]).toString('latin1'), 'Authorization: Bearer ******\n');
  stream.write('417574686f72697a6174696f6e3a2042656172657220616263', 'hex');
  assert.equal(Buffer.from(stream.seen[4]).toString('latin1'), 'Authorization: Bearer ***');
  assert.equal(stream.seen.length, 5);
});

// ---- the per-write pass never changes what JSON says -------------------------------------------------------------------------------------------------------------

// What a write through the shape layer of a stream becomes, as text and as bytes (both must agree).
function throughShapes(text) {
  const asText = fakeStream();
  const asBytes = fakeStream();
  redaction.guardShapes(asText);
  redaction.guardShapes(asBytes);
  asText.write(text);
  asBytes.write(Buffer.from(text, 'utf8'));
  const bytes = Buffer.from(asBytes.seen[0]).toString('utf8');
  return { text: asText.seen[0], bytes };
}

test('composed JSON and guarded string and Buffer writes mask the full SharedKey value', () => {
  const message = `(é, ${STORAGE_HEADER})`;
  const masked = `(é, ${MASKED_HEADER})`;
  const payload = (value) => ({ ok: false, error: value, data: { message: value, ok: true } });
  const composed = redaction.composedJson(payload(message));
  assert.equal(composed, JSON.stringify(payload(masked)), 'composed result bytes');
  assert.deepEqual(throughShapes(composed), { text: composed, bytes: composed }, 'a second pass preserves existing markers');
  const written = throughShapes(JSON.stringify(payload(message)));
  assert.equal(written.text, JSON.stringify(payload(masked)), 'guarded string bytes');
  assert.equal(written.bytes, JSON.stringify(payload(message.replace(STORAGE_VALUE, '*'.repeat(STORAGE_VALUE.length)))), 'guarded Buffer bytes');
  assert.deepEqual(JSON.parse(written.text), payload(masked), 'adjacent members survive');
});

// A seeded generator of objects whose keys and string values hold pieces of a credential's grammar, quotes, commas and braces.
function generatedObjects(count, seed) {
  let state = seed;
  const next = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
  const pick = (list) => list[Math.floor(next() * list.length)];
  const PIECES = ['Password=', 'Password="', "Password='", 'Pwd={', ';Password=', 'Server=S;Password=', 'Server=S;Password="a;b""c";x=1', 'AccountKey=', 'AccountKey=c2VjcmV0a2V5MTIz',
    'Bearer ', `Bearer ${SHAPED_OPAQUE}`, 'Authorization: Basic ', 'Authorization: Bearer abc123', 'sig=', '?sig=', '&sig=abc', 'access_token=a&b=c', 'client_secret=', 'client_secret: ', 'id_token="', `refresh_token = ${NAMED}`, `client_secret='${NAMED}`, `"accessToken": "${NAMED}\\"x"`, "access_token='", `password=${NAMED}`, '"', "'", ',', '{', '}', '[', ']', ';', ':',
    '\\', '\n', ' ', 'x', 'value', 'é', 'à', '\u00a0', 'eyJhbGciOiJub25lIn0.', SHAPED_JWT, '"access_token":"', '{"sig":"x"}', '\\"', '=', '\\n'];
  const KEYS = ['message', 'ok', 'note', 'data', 'rows', 'error', 'errors', 'warnings', 'detail', 'password', 'sig', 'access_token', 'Password', 'x"y', 'a,b', '{k}', 'Server=S;Password='];
  const text = () => Array.from({ length: 1 + Math.floor(next() * 5) }, () => pick(PIECES)).join('');
  const value = (depth) => {
    const roll = next();
    if (depth > 2 || roll < 0.45) return text();
    if (roll < 0.55) return pick([0, 12345, true, false, null]);
    if (roll < 0.75) return Array.from({ length: Math.floor(next() * 3) }, () => value(depth + 1));
    const out = {};
    for (let i = Math.floor(next() * 4); i >= 0; i -= 1) out[pick(KEYS)] = value(depth + 1);
    return out;
  };
  return Array.from({ length: count }, () => { const out = {}; for (let i = 1 + Math.floor(next() * 4); i > 0; i -= 1) out[pick(KEYS)] = value(0); return out; });
}

// Every leaf of `parsed` against `original`: the same keys and types, every value that is not a text the same, and every text that holds no shape of its own the same.
function sameExceptShapes(parsed, original, where = '$') {
  if (typeof original === 'string') {
    assert.equal(typeof parsed, 'string', where);
    if (redaction.redactShapes(original) === original && !namesCredential(where.slice(where.lastIndexOf('.') + 1), original)) assert.equal(parsed, original, where);
    return;
  }
  if (original === null || typeof original !== 'object') { assert.equal(parsed, original, where); return; }
  assert.equal(Array.isArray(parsed), Array.isArray(original), where);
  assert.deepEqual(Object.keys(parsed), Object.keys(original), where);
  for (const key of Object.keys(original)) sameExceptShapes(parsed[key], original[key], `${where}.${key}`);
}

test('the shape layer of a stream never turns JSON into something else: the composed serialiser\'s output passes it unchanged, and any JSON keeps its structure and every member with no shape', () => {
  const exact = redaction.composedJson({ message: 'Configure Server=S;Password=', ok: true });
  for (const out of Object.values(throughShapes(exact))) assert.deepEqual(JSON.parse(out), { message: 'Configure Server=S;Password=', ok: true }, out);
  const ascii = (value, replacer) => JSON.stringify(value, replacer).replace(/[^\x00-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  for (const [i, object] of generatedObjects(400, 7).entries()) {
    for (const serialise of [JSON.stringify, ascii]) {
      const composed = redaction.composedJson(object, serialise);
      for (const out of Object.values(throughShapes(composed))) assert.deepEqual(JSON.parse(out), JSON.parse(composed), `object ${i}: ${composed}`);
      const raw = serialise(object);
      for (const out of Object.values(throughShapes(raw))) sameExceptShapes(JSON.parse(out), object, `object ${i}`);
    }
  }
});

// ---- a member's NAME is read only in the tool's own structures --------------------------------------------------------------------------------------------------

test('a member named as a credential is masked whatever its value in what the tool says about its own work, and never in the data a caller asked for — nor a schema that describes a password', () => {
  const payload = {
    ok: false,
    access_token: 12345,
    error: { message: 'refused', password: 4242, client_secret: { kept: 'no' }, sig: ['a', 'b'], id_token: null, refresh_token: '', format: 'password' },
    warnings: [{ message: 'w', client_assertion: [1] }],
    data: { value: [{ sig: 'approved', password: 7, access_token: { a: 1 } }], '@odata.context': 'x' },
    spec: { tables: [{ columns: { password: { type: 'text', format: 'password' } } }] },
  };
  assert.deepEqual(JSON.parse(redaction.composedJson(payload)), {
    ...payload,
    access_token: '<token>',
    error: { message: 'refused', password: '<token>', client_secret: '<token>', sig: '<token>', id_token: null, refresh_token: '', format: 'password' },
    warnings: [{ message: 'w', client_assertion: '<token>' }],
  });
  const dir = makeTempDir('shape-journal-any-');
  const { openJournal } = require('../../../../../../plugins/model-apps/scripts/host/build-journal.js');
  const journal = openJournal(dir, { app: 'contoso_app' });
  journal.record({ phase: 'auth', status: 'failed', detail: { password: 987654, sig: { v: 'x' }, format: 'password' } });
  journal.close({ status: 'halt' });
  const step = fs.readFileSync(path.join(dir, 'build-log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)).find((line) => line.event === 'step');
  assert.deepEqual(step.detail, { password: '<token>', sig: '<token>', format: 'password' });
  assert.ok(!fs.readFileSync(path.join(dir, 'build-status.json'), 'utf8').includes('987654'));
});

// ---- a service's malformed field is read for shapes whole, before it is cut ----------------------------------------------------------------------------------------

test('a malformed field a service answered is read for shapes WHOLE before a diagnostic quotes the first 40 characters of it: the app\'s component list and the saved-not-published read', async () => {
  const { appComponentRows } = require('../../../../../../plugins/model-apps/engine/managed/app-components.js');
  const { readSavedNotPublished } = require('../../../../../../plugins/model-apps/engine/managed/table-publish.js');
  const answering = (rows) => ({ get: async () => ({ status: 200, body: { value: rows } }) });
  const app = '44444444-0000-4000-8000-000000000012';
  // A JWT whose header is short enough that a cut at 40 characters falls in its second part, before the second dot: no longer a shape once cut.
  const jwt = 'eyJhbGciOiJub25lIn0.c2Vjb25kUGFydFNlY3JldA.c2lnbmF0dXJl';
  const leaked = (text) => ['syntheticOpaque', 'c2Vjb25k'].filter((piece) => String(text).includes(piece));
  const fields = [{ access_token: SHAPED_OPAQUE }, `state ${jwt}`];
  for (const field of fields) {
    await assert.rejects(appComponentRows(answering([{ objectid: field, componenttype: 60 }]), app, 60, { strict: true }), (e) => assert.deepEqual(leaked(e.message), [], e.message) || true);
    await assert.rejects(appComponentRows(answering([{ objectid: app, componenttype: field }]), app, 60, { strict: true }), (e) => assert.deepEqual(leaked(e.message), [], e.message) || true);
    const read = await readSavedNotPublished(answering([{ componentstate: field }]), ['contoso_task']);
    assert.equal(read.ok, false);
    assert.deepEqual(leaked(read.reason), [], read.reason);
  }
});

test('the other cuts of a value a service answered read it WHOLE first: a sitemap page id that is no GUID, and the reason a configuration create halts with', () => {
  const { navigationGenPageIds } = require('../../../../../../plugins/model-apps/engine/features/app/sitemap-pages.js');
  const { configurationCreateHalt } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-create-state.js');
  const jwt = 'eyJhbGciOiJub25lIn0.c2Vjb25kUGFydFNlY3JldA.c2lnbmF0dXJl';
  // Each cut falls eight characters into the JWT's second part: what is left of it is no shape.
  const sitemap = `<SiteMap><Area Id="a"><Group Id="g"><SubArea Id="s" GenPageId="${'p'.repeat(51)} ${jwt}" /></Group></Area></SiteMap>`;
  const read = navigationGenPageIds(sitemap);
  assert.equal(read.ok, false);
  assert.equal(read.detail.includes('c2Vjb25k'), false, read.detail);
  const halt = configurationCreateHalt('configuration-create-pending', { reason: `${'r'.repeat(568)} ${jwt}`, dispatched: true });
  assert.equal(`${halt.message}${halt.reason}`.includes('c2Vjb25k'), false, halt.reason);
});

// ---- third-party error text is scrubbed before it is cut ----------------------------------------------------------------------------------------------------------

// Every place in the plugin that cuts an error's message to a length: the message is read for shapes and queries BEFORE the cut (a JWT cut before its second dot,
// a Bearer value cut below 16 characters, is no longer a shape). A tripwire over the source, so a new cut site is seen. A cut is of 16 characters or more (the
// first few entries of a LIST, `.slice(0, 3)`, cut no text); `_vendor-build/` is the developer's build of the vendored bundle, run by no skill.
test('every cut of an error\'s message to a length reads it for shapes and queries first', () => {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!['vendor', 'node_modules', '_vendor-build'].includes(entry.name)) walk(full); continue; }
      if (!entry.name.endsWith('.js')) continue;
      fs.readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
        if (/\.message\b/.test(line) && /\.slice\(0, ?(?:1[6-9]|[2-9]\d|\d{3,})\)/.test(line) && !/diagnosticText\(|composedText\(/.test(line)) offenders.push(`${path.relative(PLUGIN_ROOT, full).split(path.sep).join('/')}:${i + 1}`);
      });
    }
  };
  walk(path.join(PLUGIN_ROOT, 'engine'));
  walk(SCRIPTS);
  assert.deepEqual(offenders, []);
});
