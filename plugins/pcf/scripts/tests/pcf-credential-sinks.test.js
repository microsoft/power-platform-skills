'use strict'; // @test area=hosts layer=entry kind=behaviour
// What pcf-inventory.js, verify-pcf.js and pcf-push.js print and record of a credential a service, a proxy, `pac` or a build log repeats.
// Three rules (lib/pcf-credentials.js), and nothing else:
//   A   a value held as STRUCTURE under a credential's name reads `<redacted>` after its name
//   B1  a text is read by the shared shape grammar, after the output guard (pcf-inventory.js and verify-pcf.js; a push reads its
//       texts as it always did, which includes that grammar where its printer applies it)
//   B2  the value after `AccountKey=`, `SharedAccessKey=` and a query's `sig=` reads `<redacted>`: the last step on what is written
//
// Each command is run as a REAL process — the real SDK bundle, HTTP client and printer — over stand-ins for `az` and `pac`
// (helpers/fake-cli.js) and a network that only the test answers (helpers/fake-net.js). helpers/planted-credentials.js holds the data,
// planted in every text the command reads: each field of each row, each refusal, the network failure, `pac`'s two streams, the build
// log and the form's XML. A kind or a spelling the rules read must be in nothing the run wrote — stdout, stderr or a file. Everything
// else is printed as the tables say, and that is held too: an ordinary text byte for byte, a stated limit as it is, a stated
// collision with its marker.
//
// A PUSH prints and records what it always did, with the last step after it. That is held three ways:
//   - what a push reports of every row of every table, line by line, is what its own scrubber and printer make of the line;
//   - at each place a push reports words it did not write, the run is repeated with the last step taken out, and the two are compared
//     WHOLE — every member of the result, the error line, the receipt — character for character: they differ only where the last
//     step put `<redacted>` in place of a value of rule B2 or of a member held under a credential's name;
//   - the texts a push must print exactly as before (a URL's path, a text past a cut, the name of a control) are stated literally.
// Planting in every field is what makes the tables a guard for sinks that do not exist yet: a new field, line or file that carries a
// service's or a tool's words carries the planted values with it. The last test holds the other half: every entry script is either
// run here or says why it reads nothing a service or a program wrote.
//
// NOT part of this: the build log file itself (it is the build's own: the runs below check it is byte for byte what the build left),
// the other pcf commands, and every value the three rules do not read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fakeCliEnv, resolveOnPath, spawnFakeCli, writeFakeNetRoutes } = require('./helpers/fake-cli.js');
const { composedJson } = require('../host/output-redaction.js');
const { scrubSecrets } = require('../lib/pcf-error-text.js');
const {
  KINDS, PRINTED_KINDS, PUSH_WITHHELD_KINDS, PARAMETERS, FORMS, NAMED_VALUES, ORDINARY, LIMITS_AND_SHARED_KEY, COLLISIONS, WITHHELD_WHOLE, GUARD_LOADED_BEFORE_ENTRY, STREAM_STEP_EDGE, MEMBERS, MEMBERS_REPORTED, MEMBER_ROW, ALL_LINES, ALL_SHOWN, planted, plantedKindsIn, shownOf, lines, shown,
} = require('./helpers/planted-credentials.js');

const SCRIPTS = path.join(__dirname, '..');
const FAKE_NET = path.join(__dirname, 'helpers', 'fake-net.js');
const ORG = 'https://contoso.crm.dynamics.com';
// The token the stand-in `az` hands out: three base64url parts, made here from sentences that say what they are, signed by nobody and
// valid nowhere. It must not be printed either.
const TOKEN = ['{"alg":"none"}', '{"aud":"a stand-in az token for a test, not a credential"}', 'not a signature: a stand-in for a test'].map((part) => Buffer.from(part).toString('base64url')).join('.');
const FORM_ID = '22222222-2222-4222-8222-222222222222';
const guid = (n) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const entitySet = (table, set) => ({ match: `EntityDefinitions\\(LogicalName='${table}'\\)`, body: { EntitySetName: set } });
const META = [entitySet('customcontrol', 'customcontrols'), entitySet('systemform', 'systemforms'), entitySet('solution', 'solutions'), entitySet('publisher', 'publishers')];
// A row of the control table as Dataverse answers it, with every kind planted in a column no command selects.
const controlRow = (fields = {}) => ({
  customcontrolid: guid(1), name: 'new_Contoso.Controls.StarRating', version: '1.2.3', componentstate: 0, ismanaged: false, description: ALL_LINES, ...fields,
});
const refused = (text) => ({ status: 403, body: { error: { code: '0x80040220', message: text } } });
// What follows the request a failure names (`HTTP 403 from <url>: …`).
const afterLead = (text) => text.slice(text.indexOf(': ') + 2);

const tempDirs = [];
test.after(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function filesUnder(dir, out = new Map(), root = dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) filesUnder(full, out, root);
    else out.set(path.relative(root, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8'));
  }
  return out;
}

// Runs `script` in a folder of its own. `files` is every file the run left in its home, temp and working folders (the stand-ins and
// the test's own inputs — `setup` writes them into the working folder and names them — are not the run's).
// `preload` is the source of a module the process loads before the command (after the network stand-in); `token` is what the
// stand-in `az` hands out. With `toFiles` the command's stdout and stderr are two files and not two pipes.
function run(script, args, { routes = [], suffix, pac, setup, preload, token = TOKEN, toFiles = false, encoding = 'utf8' } = {}) {
  const root = makeTempDir('pcf-credential-sinks-');
  const { env, cli } = fakeCliEnv(root, {
    PCF_FAKE_NET_ROUTES_FILE: writeFakeNetRoutes(root, routes),
    PCF_FAKE_NET_LOG: path.join(root, 'requests.log'),
    PCF_FAKE_AZ_TOKEN: token,
    ...(suffix ? { PCF_FAKE_NET_SUFFIX: suffix } : {}),
    ...(pac ? { PCF_FAKE_PAC: JSON.stringify(pac) } : {}),
  });
  for (const name of ['az', 'pac']) {
    const resolved = resolveOnPath(env, name);
    assert.equal(resolved && path.dirname(resolved), cli, `${name} resolves to the test's stand-in, not ${resolved}`);
  }
  const cwd = path.join(root, 'cwd');
  fs.mkdirSync(cwd);
  const inputs = setup ? setup(cwd) : [];
  const before = new Map(inputs.map((name) => [name, fs.readFileSync(path.join(cwd, name))]));
  const preloaded = [];
  if (preload) {
    fs.writeFileSync(path.join(root, 'preload.js'), preload);
    preloaded.push('--require', path.join(root, 'preload.js'));
  }
  const sinks = toFiles ? ['out.txt', 'err.txt'].map((name) => fs.openSync(path.join(root, name), 'w')) : [];
  let ran;
  try {
    ran = spawnFakeCli(['--require', FAKE_NET, ...preloaded, path.join(SCRIPTS, script), ...args(cwd)], { cwd, env, encoding, timeout: 120000, ...(toFiles ? { stdio: ['ignore', ...sinks] } : {}) });
  } finally {
    for (const fd of sinks) fs.closeSync(fd);
  }
  assert.equal(ran.error, undefined, `${script} could not be run: ${ran.error}`);
  if (toFiles) {
    [ran.stdout, ran.stderr] = ['out.txt', 'err.txt'].map((name) => fs.readFileSync(path.join(root, name), encoding));
  }
  // The test's own inputs are not the run's output, and the run leaves each as it was: the project's files, and the build log, which
  // is the build's own file — a push reads it and never rewrites it, so what it holds is whatever the build wrote.
  for (const [name, bytes] of before) assert.ok(fs.readFileSync(path.join(cwd, name)).equals(bytes), `${script} left ${name} as it was`);
  const files = new Map();
  for (const folder of ['home', 'tmp', 'cwd']) {
    for (const [name, text] of filesUnder(path.join(root, folder))) if (!inputs.includes(name) || folder !== 'cwd') files.set(`${folder}/${name}`, text);
  }
  // Each request the command sent, as "<METHOD> <host><path>" with the path decoded.
  const log = path.join(root, 'requests.log');
  const requests = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => decodeURIComponent(line)) : [];
  return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr, files, cwd, requests };
}

// Nothing the run wrote holds one of `rows`' planted credentials (unless given: every kind and spelling the rules withhold in a
// text, the static parameters and the member), or the token `az` handed out: not the streams, not a file.
function assertNothingPlanted(ran, where, rows) {
  const written = [['stdout', ran.stdout], ['stderr', ran.stderr], ...[...ran.files].map(([name, text]) => [`the file ${name}`, text])];
  for (const [name, text] of written) {
    assert.deepEqual(plantedKindsIn(text, rows), [], `${where}: ${name} holds a planted credential`);
    for (const part of TOKEN.split('.').slice(1)) assert.equal(text.includes(part), false, `${where}: ${name} holds the token az handed out`);
  }
}

const resultOf = (ran) => {
  const out = ran.stdout.trim().split(/\r?\n/);
  assert.equal(out.length, 1, `one JSON result on stdout: ${ran.stdout.slice(0, 300)}`);
  return JSON.parse(out[0]);
};

// ---- pcf-inventory.js ----------------------------------------------------------------------------------------------------------------

test('pcf-inventory.js, the listing refused: of the credentials the service repeated, each kind the rules read is named and not shown, and the others are printed as the table says', () => {
  const ran = run('pcf-inventory.js', () => ['--env', ORG], { routes: [...META, { match: '/customcontrols\\?', ...refused(ALL_LINES) }] });
  assertNothingPlanted(ran, 'listing refused');
  const result = resultOf(ran);
  assert.equal(ran.status, 1);
  assert.deepEqual({ ok: result.ok, controls: result.controls }, { ok: false, controls: [] });
  assert.ok(result.error.startsWith('HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.0/customcontrols: '), `the reason still names the request, without its query: ${result.error.slice(0, 200)}`);
  assert.equal(afterLead(result.error), ALL_SHOWN);
  assert.equal(ran.stderr, `${result.error}\n`, 'stderr says what the result says');
  // STATED LIMITS: the kinds no rule reads are in what was printed, whole.
  for (const kind of PRINTED_KINDS) assert.ok(result.error.includes(kind.line) && typeof kind.needs === 'string', `${kind.id} is printed, and says which reader it would take`);
});

test('pcf-inventory.js, the host not reached: a credential in the network failure is read the same way', () => {
  const ran = run('pcf-inventory.js', () => ['--env', ORG], { suffix: ALL_LINES });
  assertNothingPlanted(ran, 'host not reached');
  const result = resultOf(ran);
  assert.equal(ran.status, 1);
  const lead = "Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')";
  assert.equal(result.error, `${lead}: Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com ${ALL_SHOWN}`);
  assert.equal(ran.stderr, `${result.error}\n`);
});

test('pcf-inventory.js --where-used, the listing answered: each row and each refused dependency read is read as text, and a member held under a credential\'s name is withheld whole', () => {
  // One control per kind: its version is the kind's line, and its dependency read is refused with that line. The last control's
  // dependency read is answered: the SDK's governed read accepts only an id there, so the kinds ride in a column nothing selects.
  const rows = KINDS.map((kind, at) => controlRow({ customcontrolid: guid(at + 1), name: `new_Contoso.Controls.Kind${at + 1}`, version: kind.line }));
  // A row whose version is not a text: its members are read by their NAMES, each value whole — an array and a number as much as a string.
  // (MEMBERS holds both sides of the vocabulary: lists of credentials under plural names, and PCF's own `display-name-key`.)
  const structured = { ...MEMBERS, accountKey: [PARAMETERS[0].value, PARAMETERS[1].value], refreshtoken: { value: PARAMETERS[2].value }, note: KINDS[0].line, empty: { password: '' } };
  const answered = controlRow({ customcontrolid: guid(99), name: 'new_Contoso.Controls.Answered', version: structured });
  const dependencies = [{ dependentcomponenttype: 60, dependentcomponentobjectid: FORM_ID, requiredcomponenttype: 66, requiredcomponentobjectid: guid(99), note: ALL_LINES }];
  const routes = [
    ...META,
    { match: '/customcontrols\\?', body: { value: [...rows, answered] } },
    ...KINDS.map((kind, at) => ({ match: `RetrieveDependentComponents.*${guid(at + 1)}`, ...refused(kind.line) })),
    { match: `RetrieveDependentComponents.*${guid(99)}`, body: { value: dependencies } },
  ];
  const ran = run('pcf-inventory.js', () => ['--env', ORG, '--where-used'], { routes });
  assertNothingPlanted(ran, 'listing with where-used');
  const result = resultOf(ran);
  assert.deepEqual({ status: ran.status, stderr: ran.stderr, ok: result.ok }, { status: 0, stderr: '', ok: true });
  // (Every line is shorter than the 200 characters a where-used reason is cut to.)
  assert.deepEqual(result.controls.slice(0, KINDS.length), KINDS.map((kind, at) => ({
    name: `new_Contoso.Controls.Kind${at + 1}`, version: shownOf(kind), isManaged: false, componentState: 0, whereUsed: { ok: false, reason: `HTTP 403: ${shownOf(kind)}` },
  })));
  assert.deepEqual(result.controls.at(-1).whereUsed, { ok: true, rows: [{ type: 60, objectId: FORM_ID }] });
  assert.deepEqual(result.controls.at(-1).version, { ...MEMBERS_REPORTED, accountKey: '<redacted>', refreshtoken: '<redacted>', note: KINDS[0].shown, empty: { password: '' } });
});

test('pcf-inventory.js, a refusal that holds every table: a spelling the rules read is withheld where it stands, and every other row is printed as its table says', () => {
  const said = `${lines(FORMS)}\n${lines(ORDINARY)}`;
  const ran = run('pcf-inventory.js', () => ['--env', ORG], { routes: [...META, { match: '/customcontrols\\?', ...refused(said) }] });
  assertNothingPlanted(ran, 'spellings and ordinary texts');
  const result = resultOf(ran);
  assert.equal(ran.status, 1);
  assert.equal(afterLead(result.error), `${shown(FORMS)}\n${lines(ORDINARY)}`);
  assert.equal(ran.stderr, `${result.error}\n`);
  const kept = `${lines(LIMITS_AND_SHARED_KEY)}\n${lines(COLLISIONS)}\n${lines(NAMED_VALUES)}`;
  const plain = run('pcf-inventory.js', () => ['--env', ORG], { routes: [...META, { match: '/customcontrols\\?', ...refused(kept) }] });
  const plainResult = resultOf(plain);
  assert.equal(afterLead(plainResult.error), `${shown(LIMITS_AND_SHARED_KEY)}\n${shown(COLLISIONS)}\n${shown(NAMED_VALUES)}`);
  assertNothingPlanted(plain, 'SharedKey headers');
  assert.equal(plain.stderr, `${plainResult.error}\n`);
});

test('pcf-inventory.js, a result the output guard cannot check: it is not printed, and the run fails with the guard\'s own words', () => {
  // The guard refuses a text it cannot check rather than guess. Here one that refuses every text holding `marked` stands in for it
  // (the real refusal needs a text made to match a token almost everywhere), loaded before the command reads the guard.
  const preload = behind("whenLoaded(['host', 'output-redaction.js'], (guard) => { const real = guard.redactOutput; guard.redactOutput = (text) => { if (String(text).includes('marked')) throw new RangeError('refused for this test'); return real(text); }; });");
  const ran = run('pcf-inventory.js', () => ['--env', ORG], { routes: [...META, { match: '/customcontrols\\?', body: { value: [controlRow({ version: 'marked 1.2.3' })] } }], preload });
  assert.equal(ran.stdout.includes('marked'), false, 'the result that was not checked is not on stdout');
  assert.deepEqual({ status: ran.status, result: resultOf(ran), stderr: ran.stderr }, { status: 1, result: { ok: false, error: 'refused for this test' }, stderr: 'refused for this test\n' });
  // A text printed outside a result — a usage message that quotes what the caller typed: one the guard refuses is not read
  // further by the grammar, which would print what it left of it. The guard's own notice is written, and nothing of the text.
  const NOTICE = '[output withheld: it could not be checked for an access token]\n';
  for (const [script, args] of [
    ['pcf-inventory.js', ['--env', ORG, '--marked-flag', 'Authorization: Bearer marked1234567890123456']],
    ['verify-pcf.js', [...VERIFY, '--table', 'account', '--form', 'Information', '--column', 'new_rating', '--clients', 'Diagnostic: Authorization: Bearer marked1234567890123456']],
  ]) {
    const usage = run(script, () => args, { preload });
    assert.deepEqual({ status: usage.status, stdout: usage.stdout, stderr: usage.stderr }, { status: 1, stdout: '', stderr: NOTICE }, script);
    // The same call with a text the guard checks: the usage message, read by the grammar as before.
    const checked = run(script, () => args.map((arg) => arg.replace('marked', 'checked')), { preload });
    assert.ok(checked.status === 1 && checked.stderr.startsWith('Usage:') && /Bearer <redacted>|unknown flag\(s\): --checked-flag\n$/.test(checked.stderr), `${script}: ${checked.stderr.slice(-200)}`);
  }
});

test('pcf-inventory.js, a token this process obtained: it is one `<token>` wherever it stands and whatever its end looks like; STATED LIMIT, what stood around it in a longer value is printed', () => {
  // What the stand-in `az` hands out here ends in three dotted parts, the shape of a JWT. The output guard knows the token whole;
  // the shape grammar, read first, would know only its end and print its beginning.
  const token = `PrefixDemo9/${['{"fixture":"a stand-in az token"}', 'ok', 'ok'].map((part) => Buffer.from(part).toString('base64url')).join('.')}`;
  const said = [`the token was ${token}`, `saw ${token} alone`, `Bearer FirstPart9${token}RemainingPart9`].join('\n');
  const wanted = ['the token was <token>', 'saw <token> alone', 'Bearer FirstPart9<token>RemainingPart9'].join('\n');
  const nothingOf = (ran, where) => {
    for (const [name, written] of [['stdout', ran.stdout], ['stderr', ran.stderr]]) {
      for (const part of [token, 'PrefixDemo9', token.split('/')[1].slice(0, 16)]) assert.equal(written.includes(part), false, `${where}: ${name} holds ${part}`);
    }
  };
  // In a row the service answered: the command is given the text as it is, and the guard takes the token out before the grammar reads it.
  const answered = run('pcf-inventory.js', () => ['--env', ORG], { routes: [...META, { match: '/customcontrols\\?', body: { value: [controlRow({ version: said, description: undefined })] } }], token });
  nothingOf(answered, 'a row answered');
  assert.deepEqual({ status: answered.status, version: resultOf(answered).controls[0].version }, { status: 0, version: wanted });
  // In a refusal: the transport takes the token out of a failed request's words before the command is given them.
  const listing = run('pcf-inventory.js', () => ['--env', ORG], { routes: [...META, { match: '/customcontrols\\?', ...refused(said) }], token });
  nothingOf(listing, 'the listing refused');
  assert.equal(afterLead(resultOf(listing).error), wanted);
  assert.equal(listing.stderr, `${resultOf(listing).error}\n`);
});

// ---- verify-pcf.js -------------------------------------------------------------------------------------------------------------------

const xmlText = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
// A form whose one cell binds the control on every client, as the designer writes it. `parameters` is the XML of the control's own
// parameters; `label` the cell's label.
function boundForm(parameters, label = 'Rating', controlChildren = '') {
  const entries = [0, 1, 2].map((factor) => `<customControl formFactor="${factor}" name="new_Contoso.Controls.StarRating"><parameters><value>new_rating</value>${parameters}</parameters></customControl>`).join('');
  return `<form><tabs><tab><columns><column><sections><section><rows><row><cell><labels><label description="${xmlText(label).replace(/"/g, '&quot;')}" languagecode="1033" /></labels>`
    + `<control id="new_rating" classid="{F9A8A302-114E-466A-B582-6771B2AE0D92}" datafieldname="new_rating" uniqueid="{44444444-4444-4444-8444-444444444444}">${controlChildren}</control></cell></row></rows></section></sections></column></columns></tab></tabs>`
    + '<controlDescriptions><controlDescription forControl="{44444444-4444-4444-8444-444444444444}"><customControl id="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}"><parameters><datafieldname>new_rating</datafieldname></parameters></customControl>'
    + `${entries}</controlDescription></controlDescriptions></form>`;
}
const unboundForm = '<form><tabs><tab><columns><column><sections><section><rows><row><cell><control id="new_rating" classid="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}" datafieldname="new_rating" /></cell></row></rows></section></sections></column></columns></tab></tabs></form>';
// Static parameters as a maker types them: one per name of PARAMETERS, holding a key on its own, and one, `notes`, holding every kind.
// Both sides of the vocabulary as static parameters too (the members of MEMBERS that hold a text), and one, `plain`, holding every
// spelling, every ordinary text, every stated limit and every stated collision.
const NAMED = Object.entries(MEMBERS).filter(([, value]) => typeof value === 'string');
const PLAIN_ROWS = [...FORMS, ...ORDINARY, ...LIMITS_AND_SHARED_KEY, ...COLLISIONS];
const KEY_IN_NESTED = planted('v8: planted, not a real key', 32);
const KEY_IN_PARTS = planted('v9: planted, not a real key', 32);
const staticParameters = `${PARAMETERS.map((p) => `<${p.name} static="true" type="SingleLine.Text">${xmlText(p.value)}</${p.name}>`).join('')}<notes static="true" type="Multiple">${xmlText(ALL_LINES)}</notes>`
  + `${NAMED.map(([name, value]) => `<${name} static="true" type="SingleLine.Text">${xmlText(value)}</${name}>`).join('')}<plain static="true" type="Multiple">${xmlText(lines(PLAIN_ROWS))}</plain>`
  // A credential held deeper down: under a parameter with an ordinary name, and in the parts of one named as a credential.
  + `<options static="true" type="Multiple">intro <apiKey>${KEY_IN_NESTED}</apiKey></options><apiKeys><part>${KEY_IN_PARTS}</part></apiKeys>`;
const reportedParameters = {
  value: { static: false, value: 'new_rating' },
  ...Object.fromEntries(PARAMETERS.map((p) => [p.name, { static: true, type: 'SingleLine.Text', value: p.credential ? '<redacted>' : p.value }])),
  notes: { static: true, type: 'Multiple', value: ALL_SHOWN },
  ...Object.fromEntries(NAMED.map(([name]) => [name, { static: true, type: 'SingleLine.Text', value: MEMBERS_REPORTED[name] }])),
  plain: { static: true, type: 'Multiple', value: shown(PLAIN_ROWS) },
  options: { static: true, type: 'Multiple', value: 'intro <redacted>' },
  apiKeys: { static: false, value: '<redacted>' },
};
// The same key in the other places a form holds one: the control's own parameters inside the cell (reported as `cell.cell` and
// `cell.control`), an attribute, and a data-set parameter with its property-set.
const KEY_IN_CONTROL = planted('v1: planted, not a real key', 32);
const KEY_IN_DATA_SET = planted('v2: planted, not a real key', 32);
const KEY_IN_PROPERTY_SET = planted('v3: planted, not a real key', 32);
const KEY_IN_ATTRIBUTE = planted('v4: planted, not a real key', 32);
const KEY_IN_CHILD = planted('v5: planted, not a real key', 32);
const KEY_IN_ITEM = planted('v6: planted, not a real key', 32);
const KEY_IN_VALUE = planted('v7: planted, not a real key', 32);
const OTHER_PLACES = [KEY_IN_CONTROL, KEY_IN_DATA_SET, KEY_IN_PROPERTY_SET, KEY_IN_ATTRIBUTE, KEY_IN_CHILD, KEY_IN_ITEM, KEY_IN_VALUE, KEY_IN_NESTED, KEY_IN_PARTS];
// An element named as a credential holds its value as text, in a child, in a list of children or in an attribute; the manifest's own
// `display-name-key` is an element and an attribute beside them.
const controlChildren = `<parameters display-name-key="Rating_Title"><apiKey>${KEY_IN_CONTROL}</apiKey><signingKey><part>${KEY_IN_CHILD}</part></signingKey>`
  + `<credentials kind="list"><item>${KEY_IN_ITEM}</item><item>second</item></credentials><password value="${KEY_IN_VALUE}" /><emptySecret></emptySecret>`
  + `<description-key>Rating_Desc</description-key><ViewId>{00000000-0000-0000-00AA-000010001004}</ViewId><notes>${xmlText(lines(FORMS))}</notes><plain>${xmlText(lines(PLAIN_ROWS))}</plain></parameters>`;
// What is reported of each: [its attributes, its text].
const reportedControlChildren = {
  apiKey: [{}, '<redacted>'],
  signingKey: [{}, '<redacted>'],
  credentials: [{ kind: '<redacted>' }, '<redacted>'],
  password: [{ value: '<redacted>' }, ''],
  emptySecret: [{}, ''],
  'description-key': [{}, 'Rating_Desc'],
  ViewId: [{}, '{00000000-0000-0000-00AA-000010001004}'],
  notes: [{}, shown(FORMS)],
  plain: [{}, shown(PLAIN_ROWS)],
};
const dataSet = `<data-set name="records" sasToken="${KEY_IN_ATTRIBUTE}"><apiKey>${KEY_IN_DATA_SET}</apiKey><ViewId>new_view</ViewId><property-set name="email"><column>emailaddress1</column><clientSecret>${KEY_IN_PROPERTY_SET}</clientSecret></property-set></data-set>`;
const reportedDataSet = [{ name: 'records', apiKey: '<redacted>', ViewId: 'new_view', 'property-set': [{ name: 'email', column: 'emailaddress1', clientSecret: '<redacted>' }] }];
const VERIFY = ['--env', ORG, '--control', 'new_Contoso.Controls.StarRating', '--version', '1.2.3'];

test('verify-pcf.js, a binding found: a static parameter that names a credential is reported by name and presence, in every view of the form the result returns, and each text of the form is read as the tables say', () => {
  const formxml = boundForm(`${staticParameters}${dataSet}`, KINDS[0].line, controlChildren);
  const routes = [
    ...META,
    { match: '/customcontrols\\?', body: { value: [controlRow()] } },
    { match: '/systemforms\\?', body: { value: [{ formid: FORM_ID, name: KINDS[5].line, type: 2, description: ALL_LINES }] } },
    { match: 'systemforms\\(', body: { formxml, description: ALL_LINES } },
  ];
  // The check compares the real value: the key the form holds is the one expected here, and the binding is found.
  const ran = run('verify-pcf.js', () => [...VERIFY, '--table', 'account', '--form', 'Information', '--column', 'new_rating', '--param', `apiKey=static:${PARAMETERS[0].value}`], { routes });
  assertNothingPlanted(ran, 'binding found');
  const result = resultOf(ran);
  assert.deepEqual({ status: ran.status, stderr: ran.stderr, ok: result.ok }, { status: 0, stderr: '', ok: true });
  assert.deepEqual(result.control, { registered: { ok: true, version: '1.2.3', expected: '1.2.3', componentState: 0 } });
  const [binding] = result.bindings;
  assert.deepEqual(binding.form, { id: FORM_ID, name: KINDS[5].shown });
  for (const layer of ['draft', 'published']) {
    assert.equal(binding[layer].status, 'bound', layer);
    const [cell] = binding[layer].cells;
    assert.equal(cell.cell.children[0].children[0].attrs.description, KINDS[0].shown, `${layer}: the cell's label`);
    const entries = cell.description.entries.filter((entry) => entry.name);
    assert.equal(entries.length, 3);
    for (const entry of entries) assert.deepEqual(entry.parameters, { ...reportedParameters, 'data-set': reportedDataSet }, `${layer}, formFactor ${entry.formFactor}`);
    // The control's own parameters, in both forms the cell is reported in: the element named as a credential holds the marker, the
    // one beside it its own text, and a text is read as every text is.
    for (const control of [cell.control, cell.cell.children.find((child) => child.name === 'control')]) {
      const [parameters] = control.children;
      assert.deepEqual(parameters.attrs, { 'display-name-key': 'Rating_Title' }, layer);
      const reportedChildren = Object.fromEntries(parameters.children.map((child) => [child.name, [child.attrs, child.children.map((node) => (node.type === 'text' ? node.value : `<${node.name}>`)).join('')]]));
      assert.deepEqual(reportedChildren, reportedControlChildren, layer);
    }
  }
  for (const key of OTHER_PLACES) assert.equal(ran.stdout.includes(key.slice(0, 16)), false, 'a key held in another place of the form is not printed');
});

test('verify-pcf.js, a --param that cannot be read: it is named, or numbered when it has no name, and what it holds is not repeated', () => {
  const value = planted('u1: planted, not a real key', 32);
  const named = run('verify-pcf.js', () => [...VERIFY, '--table', 'account', '--form', 'Information', '--column', 'new_rating', '--param', `apiKey=statik:${value}`]);
  const unnamed = run('verify-pcf.js', () => [...VERIFY, '--table', 'account', '--form', 'Information', '--column', 'new_rating', '--param', 'max=static:5', '--param', `static:${value}`]);
  // A value passed alone: its only `=` are the padding at its end, so nothing stands before them that is a name.
  const bare = run('verify-pcf.js', () => [...VERIFY, '--table', 'account', '--form', 'Information', '--column', 'new_rating', '--param', value]);
  for (const ran of [named, unnamed, bare]) {
    assert.deepEqual({ status: ran.status, stdout: ran.stdout }, { status: 1, stdout: '' });
    assert.equal(ran.stderr.includes(value.slice(0, 12)), false, ran.stderr.slice(-300));
  }
  // The message is the one it always was, with the name or the number where the argument stood.
  assert.match(named.stderr, /\ninvalid --param 'apiKey'\n$/);
  assert.match(unnamed.stderr, /\ninvalid --param 2\n$/);
  assert.match(bare.stderr, /\ninvalid --param 1\n$/);
});

test('verify-pcf.js, a second binding whose form is not resolved: the error and the first binding\'s evidence are read the same way', () => {
  const intent = { bindings: [
    { table: 'account', form: 'Information', target: { column: 'new_rating' } },
    { table: 'contact', form: 'Contact', target: { column: 'new_rating' } },
  ] };
  const routes = [
    ...META,
    { match: '/customcontrols\\?', body: { value: [controlRow()] } },
    { match: "/systemforms\\?.*'account'", body: { value: [{ formid: FORM_ID, name: 'Information', type: 2 }] } },
    { match: "/systemforms\\?.*'contact'", body: { value: [KINDS[11], FORMS[6]].map((kind, at) => ({ formid: guid(at + 1), name: kind.line, type: 2 })) } },
    // The draft is bound; the published layer is not: the first binding is reported, and is not the reason the run fails.
    { match: 'systemforms\\(.*RetrieveUnpublished', body: { formxml: boundForm(staticParameters, KINDS[0].line) } },
    { match: 'systemforms\\(', body: { formxml: unboundForm } },
  ];
  const ran = run('verify-pcf.js', (cwd) => [...VERIFY, '--intent', `@${path.join(cwd, 'pcf-intent.json')}`], {
    routes,
    setup: (cwd) => { fs.writeFileSync(path.join(cwd, 'pcf-intent.json'), JSON.stringify(intent)); return ['pcf-intent.json']; },
  });
  assertNothingPlanted(ran, 'form not resolved');
  const result = resultOf(ran);
  assert.equal(ran.status, 1);
  // The first form's name is read by the grammar when the error is composed; the second by the last step, on what is written.
  assert.equal(result.error, `Several forms matched 'Contact' on table 'contact': ${KINDS[11].shown} (${guid(1)}, type 2); ${FORMS[6].shown} (${guid(2)}, type 2)`);
  assert.equal(ran.stderr, `${result.error}\n`);
  assert.equal(result.bindings.length, 1);
  assert.deepEqual([result.bindings[0].draft.status, result.bindings[0].published.status, result.bindings[0].message], ['bound', 'not-bound', 'bound but not published - publish the form']);
  assert.deepEqual(result.bindings[0].draft.cells[0].description.entries.at(-1).parameters, reportedParameters);
});

// ---- pcf-push.js ---------------------------------------------------------------------------------------------------------------------

function makeProject(cwd, { buildLog, namespace = 'Contoso.Controls', control = 'StarRating' } = {}) {
  fs.mkdirSync(path.join(cwd, 'StarRating'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'credential-sinks', version: '1.0.0' }));
  fs.writeFileSync(path.join(cwd, 'StarRating.pcfproj'), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><Name>StarRating</Name><PcfBuildMode>production</PcfBuildMode></PropertyGroup></Project>');
  fs.writeFileSync(path.join(cwd, 'StarRating', 'ControlManifest.Input.xml'), `<manifest><control namespace="${namespace}" constructor="${control}" version="1.2.3" display-name-key="StarRating" description-key="d" control-type="standard"><property name="value" display-name-key="Value" of-type="Whole.None" usage="bound" required="false" /><resources><code path="index.ts" order="1" /></resources></control></manifest>`);
  const inputs = ['package.json', 'StarRating.pcfproj', 'StarRating/ControlManifest.Input.xml'];
  if (buildLog) {
    fs.mkdirSync(path.join(cwd, 'obj'));
    fs.writeFileSync(path.join(cwd, 'obj', 'pcf-push-build.log'), buildLog);
    inputs.push('obj/pcf-push-build.log');
  }
  return inputs;
}
const pushArgs = (selector) => (cwd) => ['--project', cwd, '--env', ORG, ...selector];
const receiptOf = (ran) => JSON.parse(ran.files.get('cwd/pcf-receipt.json'));
// The answers that make a push look up its publisher prefix from a solution: `prefix` is what the service says it is.
const solutionRoutes = (prefix, controls) => [
  ...META,
  { match: '/solutions\\?', body: { value: [{ solutionid: guid(7), _publisherid_value: guid(8), ismanaged: false, description: ALL_LINES }] } },
  { match: '/publishers\\?', body: { value: [{ publisherid: guid(8), customizationprefix: prefix, description: ALL_LINES }] } },
  { match: '/customcontrols\\?', body: { value: controls } },
];
// What `pac` writes when its import succeeded and its publish lost a SQL deadlock: the push then sends the publish again itself.
const DEADLOCK = ['Importing the temporary solution wrapper into the current org: done.', 'Publishing All Customizations...', 'Error:  Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205'].join('\n');
// The source of a module a command is started behind: it brings the command to a place the stand-ins for `pac` and the network
// cannot. To exercise the stream step it must not load the command's host/output-redaction.js, directly or through another
// module, before the command starts: a command that finds that module loaded leaves its streams as they are (lib/pcf-entry.js),
// and most of the command's modules load it. `whenLoaded(parts, patch)` changes a module's exports when the COMMAND loads it
// instead: Node's CommonJS loader hands every `require` to `Module._load`, and the
// patch is made as the module's own load returns — before whoever asked for it reads what it exports.
const behind = (...sources) => [
  "const path = require('node:path');",
  "const Module = require('node:module');",
  `const scripts = ${JSON.stringify(SCRIPTS)};`,
  "const whenLoaded = (parts, patch) => { const file = require.resolve(path.join(scripts, ...parts)); const load = Module._load; let done = false; Module._load = function loadThenPatch(...given) { const loaded = load.apply(this, given); const found = require.cache[file]; if (!done && found && found.loaded) { done = true; patch(found.exports); } return loaded; }; };",
  ...sources,
].join('\n');
// The re-sent publish without its waits (five and fifteen seconds).
const NO_WAIT = "whenLoaded(['lib', 'pcf-publish-retry.js'], (retry) => { const real = retry.retryPublishAll; retry.retryPublishAll = (dataverse, options) => real(dataverse, { ...options, sleep: async () => {} }); });";
const pacAs = (answer) => `whenLoaded(['host', 'process-runner.js'], (runner) => { const real = runner.spawnResultSync; runner.spawnResultSync = (command, ...rest) => { if (command !== 'pac') return real(command, ...rest); ${answer} }; });`;
// What a push's result holds of a line of `pac`'s output or of the build log, as it always did: its own scrubber on the line, then
// the printer every command prints through (which reads each string of a result by the shared rule).
const asPushed = (text) => JSON.parse(composedJson({ lines: text.split('\n').map((line) => scrubSecrets(line)) })).lines;

test('pcf-push.js, a push confirmed: the result and the receipt hold what they held, and nothing of what the service\'s rows carried', () => {
  const ran = run('pcf-push.js', pushArgs(['--solution', 'ContosoPcf']), { routes: solutionRoutes('new', [controlRow()]), setup: makeProject });
  assertNothingPlanted(ran, 'push confirmed', [...KINDS, ...FORMS]);
  const registered = { ok: true, version: '1.2.3', expected: '1.2.3' };
  assert.deepEqual({ status: ran.status, stderr: ran.stderr }, { status: 0, stderr: '' });
  assert.deepEqual(resultOf(ran), { ok: true, stage: 'done', control: 'new_Contoso.Controls.StarRating', version: '1.2.3', registered, receipt: path.join(ran.cwd, 'pcf-receipt.json') });
  const { pushedAt, tool, ...receipt } = receiptOf(ran);
  assert.match(pushedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.deepEqual(tool, { pac: 'pac pcf push', node: process.version });
  assert.deepEqual(receipt, { schemaVersion: 1, envOrigin: ORG, control: 'new_Contoso.Controls.StarRating', version: '1.2.3', solution: 'ContosoPcf', incremental: false, registered });
  assert.deepEqual([...ran.files.keys()], ['cwd/pcf-receipt.json'], 'the receipt is the one file a push leaves');
});

test('pcf-push.js, `pac` failing with every kind in its streams and its log: each line is what a push always reported of it — a kind its scrubber or its printer reads is named and not shown', () => {
  const said = `${ALL_LINES}\n`;
  const ran = run('pcf-push.js', pushArgs(['--publisher-prefix', 'new']), {
    pac: { status: 1, stdout: `out ${said}`, stderr: `err ${said}` },
    setup: (cwd) => makeProject(cwd, { buildLog: `log ${said}` }),
  });
  assertNothingPlanted(ran, 'pac failing', PUSH_WITHHELD_KINDS);
  const result = resultOf(ran);
  assert.equal(ran.status, 1);
  assert.deepEqual({ ok: result.ok, stage: result.stage, status: result.status }, { ok: false, stage: 'push', status: 1 });
  // Stated literally for each kind (`pushed`); a kind with none is printed as it is: no rule reads it, in a push or elsewhere.
  const reported = KINDS.map((kind) => (kind.pushed === undefined ? kind.line : kind.pushed));
  assert.deepEqual(result.stdout.filter(Boolean), [`out ${reported[0]}`, ...reported.slice(1)]);
  assert.deepEqual(result.stderr.filter(Boolean), [`err ${reported[0]}`, ...reported.slice(1)]);
  assert.deepEqual(result.logTail.filter(Boolean), [`log ${reported[0]}`, ...reported.slice(1)]);
  assert.deepEqual(reported, asPushed(ALL_LINES), 'which is what its scrubber and its printer make of the lines');
  assert.deepEqual([...ran.files.keys()], [], 'a push that failed leaves no file');
  // STATED LIMIT of a push: the credentials after `Authorization: Basic`.
  const basic = KINDS.find((kind) => kind.pushNeeds);
  assert.ok(result.stdout.includes(basic.pushed) && basic.pushed.includes(basic.secrets[0]), 'the scheme\'s name is withheld and the credentials are printed, as they always were');
});

test('pcf-push.js, `pac` failing with every table in its streams and its log: each line is reported as a push always reported it', () => {
  const linesOf = (items) => items.flatMap((item) => (typeof item === 'string' ? item : item.line).split('\n'));
  // Every row of every table is in what a push reports: 60 lines of ordinary text on stdout; the other ordinary lines, the
  // spellings, the collisions and the first limits on stderr; and the other limits in the log, after enough lines that only its
  // last 40 are reported.
  const ordinary = linesOf(ORDINARY);
  const firstLimits = LIMITS_AND_SHARED_KEY.slice(0, 26);
  const lastLimits = LIMITS_AND_SHARED_KEY.slice(26);
  const earlier = Array.from({ length: 20 }, (_, at) => `build line ${at + 1}`);
  const said = { stdout: ordinary.slice(-60), stderr: [...ordinary.slice(0, -60), ...linesOf(FORMS), ...linesOf(COLLISIONS), ...linesOf(firstLimits)], log: [...earlier, ...linesOf(lastLimits)] };
  assert.ok(said.stdout.length === 60 && said.stderr.length <= 60 && linesOf(lastLimits).length <= 40 && said.log.length > 40, `the tables fit what a push reports of each: ${said.stderr.length} and ${linesOf(lastLimits).length} lines`);
  const ran = run('pcf-push.js', pushArgs(['--publisher-prefix', 'new']), {
    pac: { status: 1, stdout: said.stdout.join('\n'), stderr: said.stderr.join('\n') },
    setup: (cwd) => makeProject(cwd, { buildLog: said.log.join('\n') }),
  });
  const result = resultOf(ran);
  assert.equal(ran.status, 1);
  assert.deepEqual(result.stdout, asPushed(said.stdout.join('\n')));
  assert.deepEqual(result.stderr, asPushed(said.stderr.join('\n')));
  assert.deepEqual(result.logTail, asPushed(said.log.join('\n')).slice(-40));
  // The ordinary lines a push's own patterns leave alone are printed byte for byte; the others as those patterns always made them.
  const untouched = said.stdout.filter((line) => scrubSecrets(line) === line);
  assert.ok(untouched.length > 30, `most ordinary lines hold nothing a push's patterns read: ${untouched.length} of ${said.stdout.length}`);
  for (const line of untouched) assert.ok(result.stdout.includes(line), line.slice(0, 80));
});

test('pcf-push.js, a registration the service answered as structure: a member held under a credential\'s name is withheld whole, in the result and in the receipt', () => {
  const version = { ...MEMBERS, accountKey: [PARAMETERS[0].value], label: '1.2.3' };
  const ran = run('pcf-push.js', pushArgs(['--publisher-prefix', 'new']), { routes: [...META, { match: '/customcontrols\\?', body: { value: [controlRow({ version })] } }], setup: makeProject });
  assertNothingPlanted(ran, 'structured version', [...KINDS, ...FORMS, ...PARAMETERS, MEMBER_ROW]);
  const result = resultOf(ran);
  assert.equal(ran.status, 1);
  assert.deepEqual(result.registered.version, { ...MEMBERS_REPORTED, accountKey: '<redacted>', label: '1.2.3' });
  // The receipt's serialiser writes its own marker under the exact names of a secret it knows, as it always did (`sig` is one).
  assert.deepEqual(receiptOf(ran).registered, { ...result.registered, version: { ...result.registered.version, sig: '<token>' } });
});

// What must read exactly as it always did: these are stated literally, as a push printed them before this unit.
test('pcf-push.js prints what it always printed where a rule reads nothing: a URL\'s path, a text past a cut, the reason and the name of a control', () => {
  const key = 'Ab12'.repeat(8);
  const refusedPublish = (message, status) => run('pcf-push.js', pushArgs(['--publisher-prefix', 'new']), {
    preload: behind(NO_WAIT), pac: { status: 1, stdout: DEADLOCK, stderr: '' }, setup: makeProject,
    routes: [{ match: 'PublishAllXml', status, body: { error: { code: '0x80044150', message } } }],
  });
  // A URL in a failed publish is cut to its host, whatever its path holds.
  assert.equal(resultOf(refusedPublish(`GET https://contoso.example/f/apiKey=${key}]PrivatePath9/end`, 400)).publishRetryError, 'HTTP 400: GET https://contoso.example/…');
  // A failed publish is cut to 300 characters of what the shared rule made of it: nothing past that cut is printed.
  const long = resultOf(refusedPublish(`Server=x;Password=a;Mode=on ${'p'.repeat(266)}END9`, 400)).publishRetryError;
  assert.equal(long, `HTTP 400: Server=x;Password=<redacted>;Mode=on ${'p'.repeat(266)}`);

  // A control that is not found: the reason is the sentence a push always wrote, read whole by its scrubber.
  const missing = run('pcf-push.js', pushArgs(['--solution', 'ContosoPcf']), { routes: solutionRoutes('client_secret=FixtureWord9', []), setup: (cwd) => makeProject(cwd, { namespace: 'Demo', control: 'FixtureWord9' }) });
  assert.equal(missing.status, 1);
  assert.equal(resultOf(missing).registered.reason, "Custom control 'client_secret=<redacted> was not found after push.");
  assert.equal(receiptOf(missing).registered.reason, "Custom control 'client_secret=<redacted> was not found after push.");

  // The name of the control is made of the prefix the service answered and the manifest's names, and is reported as it is.
  const named = run('pcf-push.js', pushArgs(['--solution', 'ContosoPcf']), {
    routes: solutionRoutes('https://contoso.example/guide', [controlRow({ name: 'https://contoso.example/guide_Demo.FixtureWord9' })]),
    setup: (cwd) => makeProject(cwd, { namespace: 'Demo', control: 'FixtureWord9' }),
  });
  assert.equal(named.status, 0);
  assert.equal(resultOf(named).control, 'https://contoso.example/guide_Demo.FixtureWord9');
  assert.equal(receiptOf(named).control, 'https://contoso.example/guide_Demo.FixtureWord9');
});

// ---- pcf-push.js: every place it reports words it did not write ------------------------------------------------------------------------
//
// Each place is brought about in a real process, twice: as the command is, and with the last step taken out of it (AS_BEFORE: the
// two functions of lib/pcf-report.js a push calls do nothing). Without the step a push is the files it always was — pcf-push.js
// differs from them by those two calls and the line that asks what was loaded before it — so the second run is what a push
// printed and recorded before.
const AS_BEFORE = "whenLoaded(['lib', 'pcf-report.js'], (report) => { report.installLastStep = () => {}; report.finishedRecord = (text) => text; });";
// The clock, the same in both runs: the receipt records when the push was made.
const FIXED_CLOCK = "{ const fixed = Date.parse('2026-01-02T03:04:05.000Z'); const Real = Date; globalThis.Date = class extends Real { constructor(...args) { super(...(args.length ? args : [fixed])); } static now() { return fixed; } }; }";
// Each place: how a push is brought to it with `text`.
const PLACES = {
  'error: pac could not be started': (text) => ({ preload: [pacAs(`return { status: null, error: new Error(${JSON.stringify(text)}), stdout: '', stderr: '' };`)] }),
  'publishRetryError: no client could be made': (text) => ({ preload: [`whenLoaded(['lib', 'pcf-publish-retry.js'], (retry) => { retry.publishOnceClient = () => { throw new Error(${JSON.stringify(text)}); }; });`], pac: { status: 1, stdout: DEADLOCK, stderr: '' } }),
  'publishRetryError: the re-sent publish refused': (text) => ({ preload: [NO_WAIT], pac: { status: 1, stdout: DEADLOCK, stderr: '' }, routes: [{ match: 'PublishAllXml', status: 500, body: { error: { code: '0x80044150', message: text } } }] }),
  'reason: the receipt could not be written': (text) => ({
    preload: [`{ const fs = require('node:fs'); const real = fs.renameSync; fs.renameSync = (from, to) => { if (String(to).endsWith('pcf-receipt.json')) throw new Error(${JSON.stringify(text)}); return real(from, to); }; }`],
    routes: [...META, { match: '/customcontrols\\?', body: { value: [controlRow()] } }],
  }),
  'an unexpected failure': (text) => ({ preload: [pacAs(`throw new Error(${JSON.stringify(text)});`)] }),
  'registered.reason: the confirming read refused': (text) => ({ routes: [...META, { match: '/customcontrols\\?', ...refused(text) }] }),
  'registered.version: the version the service answered': (text) => ({ routes: [...META, { match: '/customcontrols\\?', body: { value: [controlRow({ version: text })] } }] }),
  'registered.version: answered as structure': (text) => ({ routes: [...META, { match: '/customcontrols\\?', body: { value: [controlRow({ version: { ...MEMBERS, notes: text, list: text.split('\n') } })] } }] }),
  'control and the reason that names it: the prefix the service answered': (text) => ({ selector: ['--solution', 'ContosoPcf'], routes: solutionRoutes(text.split('\n')[0], []) }),
  'stdout, stderr and logTail: pac failing': (text) => ({ pac: { status: 1, stdout: text, stderr: text }, buildLog: text }),
};
// A push at `place` with `text`, as it is and as it was before: what each run wrote, with the run's own folder named alike in both.
function bothWays(place, text) {
  const { preload = [], buildLog, selector = ['--publisher-prefix', 'new'], ...options } = PLACES[place](text);
  const once = (extra) => {
    const ran = run('pcf-push.js', pushArgs(selector), { ...options, preload: behind(FIXED_CLOCK, ...preload, ...extra), setup: (cwd) => makeProject(cwd, { buildLog }) });
    const named = (written) => written.split(JSON.stringify(ran.cwd).slice(1, -1)).join('<cwd>').split(ran.cwd).join('<cwd>');
    return { status: ran.status, stdout: named(ran.stdout), stderr: named(ran.stderr), files: Object.fromEntries([...ran.files].map(([name, written]) => [name, named(written)])) };
  };
  return { now: once([]), before: once([AS_BEFORE]) };
}

// Rule B2, written out a second time and another way — a scan here, two expressions in lib/pcf-credentials.js — so that what
// the last step may do to a text is stated by the test and not taken from the code under test. The runs of `text` that qualify:
//   after `AccountKey=` or `SharedAccessKey=` (any letter case; at the start, or after a character no name holds): 20 or more of
//   `A–Z a–z 0–9 + /`, then up to two `=`;
//   after `sig=` (any letter case; right after `?`, or after one `&`): 16 or more units — one of `A–Z a–z 0–9 + / _ -` or one
//   `%HH` — then up to two `=`;
//   unless `(`, or `.` and the start of a name, follows the run. Each place a name stands is read on the text as it is — inside
//   another run too — and runs that overlap or touch are one.
function keyValueRuns(text) {
  const holds = (set, at) => at >= 0 && at < text.length && set.includes(text[at]);
  // Whether `name` (in small letters) ends at `end`, in any letter case — of the 26 letters alone, as the patterns read it.
  const lowered = (at) => (text[at] >= 'A' && text[at] <= 'Z' ? String.fromCharCode(text.charCodeAt(at) + 32) : text[at]);
  const endsAt = (name, end) => end >= name.length && [...name].every((letter, i) => lowered(end - name.length + i) === letter);
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const BASE64 = `${LETTERS}0123456789+/`;
  const NAME = `${LETTERS}0123456789_.-`;
  const HEX = '0123456789ABCDEFabcdef';
  const base64Unit = (at) => (holds(BASE64, at) ? 1 : 0);
  const signatureUnit = (at) => (holds(`${BASE64}_-`, at) ? 1 : text[at] === '%' && holds(HEX, at + 1) && holds(HEX, at + 2) ? 3 : 0);
  const afterNoName = (at) => at === 0 || !holds(NAME, at - 1);
  const afterQuery = (at) => text[at - 1] === '?' || (text[at - 1] === '&' && text[at - 2] !== '&');
  const runs = [];
  for (const [name, stands, unit, least] of [['accountkey=', afterNoName, base64Unit, 20], ['sharedaccesskey=', afterNoName, base64Unit, 20], ['sig=', afterQuery, signatureUnit, 16]]) {
    // A name ends in `=`: each `=` of the text is where one may end.
    for (let from = text.indexOf('=') + 1; from > 0; from = text.indexOf('=', from) + 1) {
      if (!endsAt(name, from) || !stands(from - name.length)) continue;
      let to = from;
      let units = 0;
      for (let step = unit(to); step > 0; step = unit(to)) {
        to += step;
        units += 1;
      }
      if (units < least) continue;
      for (let padding = 0; padding < 2 && text[to] === '='; padding += 1) to += 1;
      if (text[to] === '(' || (text[to] === '.' && holds(`${LETTERS}_`, to + 1))) continue;
      runs.push([from, to]);
    }
  }
  runs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [from, to] of runs) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}
// `text` with each of those runs replaced by `<redacted>`: what the last step makes of a text, and all it may make of it.
function withRunsWithheld(text) {
  let out = '';
  let kept = 0;
  for (const [from, to] of keyValueRuns(text)) {
    out += `${text.slice(kept, from)}<redacted>`;
    kept = to;
  }
  return out + text.slice(kept);
}
// Whether a member's value carries anything to withhold: not `null`, a boolean, an empty text, list or object — and not a marker.
const carries = (value) => !['<redacted>', '<redacted-jwt>', '<token>'].includes(value)
  && ((typeof value === 'string' && value !== '') || typeof value === 'number' || (value !== null && typeof value === 'object' && Object.keys(value).length > 0));
// What the last step must make of a value of a result or a receipt: each text with its qualifying runs withheld (above), a member
// held under one of `names` — the credential names THIS comparison expects, said by the caller and never taken from the code
// under test or from every name a fixture holds — reading `<redacted>` when it carried something, and nothing else changed.
function expectedValue(value, names) {
  if (typeof value === 'string') return withRunsWithheld(value);
  if (Array.isArray(value)) return value.map((item) => expectedValue(item, names));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, names.includes(key) && carries(member) ? '<redacted>' : expectedValue(member, names)]));
}
// The TEXT the step must write for a result (`indent` 0) or a receipt (`indent` 2) that read `before` without it — every
// character of it, its line break included: the serialisation of the expected value, or the fixed answer when `before` is not
// the JSON such a value serialises to (a member name twice, or no JSON at all).
function expectedJson(before, names, indent) {
  const body = before.endsWith('\n') ? before.slice(0, -1) : before;
  let value;
  try {
    value = JSON.parse(body);
  } catch {
    value = undefined;
  }
  const same = value !== undefined && JSON.stringify(value, null, indent) === body;
  return JSON.stringify(same ? expectedValue(value, names) : WITHHELD_WHOLE.answer, null, indent) + before.slice(body.length);
}
// Everything a run must write, given what the run without the step wrote: the same exit status; on stdout the expected text of
// the result (a write that is no result — it does not begin as an object — is a text); stderr as TEXT, whatever it begins with:
// an error line is no result, and a member of it is no member; and each file — a receipt — as the expected text of its JSON.
function expectedOf(before, names) {
  return {
    status: before.status,
    stdout: before.stdout.startsWith('{') ? expectedJson(before.stdout, names, 0) : withRunsWithheld(before.stdout),
    stderr: withRunsWithheld(before.stderr),
    files: Object.fromEntries(Object.entries(before.files).map(([name, was]) => [name, expectedJson(was, names, 2)])),
  };
}
// Two runs compared WHOLE, and with letter case as it is: `now` must be exactly what is expected of `before`. Answers where the
// two differ — where the step withheld something.
function assertSameButWithheld({ before, now }, names, where) {
  assert.deepEqual(now, expectedOf(before, names), where);
  return ['stdout', 'stderr'].filter((stream) => now[stream] !== before[stream]).concat(Object.keys(before.files).filter((name) => now.files[name] !== before.files[name]));
}
// The credential names a structure of MEMBERS is expected to lose its values under: the ones the table reports as a marker.
const WITHHELD_MEMBERS = Object.keys(MEMBERS_REPORTED).filter((name) => MEMBERS_REPORTED[name] === '<redacted>');

test('pcf-push.js, every place it reports words it did not write: with every table there, what is printed and recorded is what it was before, whole', () => {
  // No row of these tables holds a value of rule B2 that a push's own reading leaves standing, so the two runs must be the same
  // text — every member of the result, the error line and the receipt.
  const texts = [ALL_LINES, lines([...FORMS.filter((row) => row.rule === 'B1'), ...COLLISIONS.slice(3), ...LIMITS_AND_SHARED_KEY.slice(0, 20)]), lines(ORDINARY.slice(0, 40))];
  for (const place of Object.keys(PLACES)) {
    // The prefix a service answers is one line: the first of each text.
    for (const text of texts) {
      const ways = bothWays(place, text);
      const withheld = assertSameButWithheld(ways, place.includes('structure') ? WITHHELD_MEMBERS : [], `${place}, ${JSON.stringify(text.slice(0, 40))}`);
      if (!place.includes('structure')) assert.deepEqual(withheld, [], `${place}: nothing was withheld that was not before`);
      else assert.deepEqual(withheld, ['stdout', 'cwd/pcf-receipt.json'], `${place}: the named members, in the result and in the receipt`);
    }
  }
});

test('pcf-push.js, every place it reports words it did not write: a value assigned to the name of an OAuth credential is withheld in the result, on stderr and in the receipt', () => {
  for (const place of Object.keys(PLACES)) {
    // A member of a structure is known by its name alone, and the prefix is part of a control's name, which is data.
    if (place.includes('structure') || place.includes('the prefix')) continue;
    const { now } = bothWays(place, 'the call with client_assertion=Planted7 set was refused');
    const written = [now.stdout, now.stderr, ...Object.values(now.files)].join('\n');
    assert.ok(!written.includes('Planted7'), `${place}: ${written}`);
    assert.ok(written.includes('client_assertion=<token>'), `${place}: ${written}`);
  }
});

test('pcf-push.js, every place it reports words it did not write: a value of rule B2 that a push\'s own reading left standing is withheld by the last step, and nothing else differs', () => {
  const sig = encodeURIComponent(planted('p1: planted, not a real sig', 32));
  // A signature whose name is in capitals, where a push applies none of its own patterns: the receipt that could not be written,
  // and a failure nothing expected. (Everywhere else its pattern for `sig=`, in any letter case, has always withheld it.)
  const text = `the link ended ?SIG=${sig} and &Sig=${sig}`;
  for (const place of ['reason: the receipt could not be written', 'an unexpected failure']) {
    const ways = bothWays(place, text);
    const withheld = assertSameButWithheld(ways, [], place);
    assert.ok(withheld.includes('stdout') && ways.before.stdout.includes(sig) && !ways.now.stdout.includes(sig) && !ways.now.stderr.includes(sig), `${place}: ${ways.now.stdout}`);
    assert.ok(ways.now.stdout.includes('the link ended ?SIG=<redacted> and &Sig=<redacted>'), ways.now.stdout);
  }
  // An error line is a text, even when the text is JSON: a member of it is not a member of the result. (In the result the
  // same text is one string value.)
  const jsonText = `{"apiKey":"${planted('p3: planted, not a real key', 32)} is an example, not a credential"}`;
  for (const place of ['error: pac could not be started', 'an unexpected failure']) {
    const ways = bothWays(place, jsonText);
    assert.deepEqual(ways.now, ways.before, place);
    assert.equal(ways.now.stderr, `${jsonText}\n`, place);
  }
  // A usage message quotes what the caller typed: a folder's name here. It is written to stderr as it is, and read there last.
  const key = planted('p2: planted, not a real key', 32).replace(/[+/=]/g, 'A');
  const usage = (extra) => run('pcf-push.js', (cwd) => ['--project', path.join(cwd, `AccountKey=${key}`), '--env', ORG, '--publisher-prefix', 'new'], { preload: behind(...extra) });
  // (Each run has a folder of its own: its name is written alike in both.)
  const [now, before] = [usage([]), usage([AS_BEFORE])].map((ran) => ({ ...ran, stderr: ran.stderr.split(ran.cwd).join('<cwd>') }));
  assert.deepEqual({ status: now.status, stdout: now.stdout }, { status: before.status, stdout: before.stdout });
  assert.ok(before.stderr.includes(`AccountKey=${key}'`), before.stderr.slice(-300));
  assert.equal(now.stderr, withRunsWithheld(before.stderr));
  assert.ok(now.stderr.includes("AccountKey=<redacted>'. Run from inside a PCF control project") && !now.stderr.includes(key), now.stderr.slice(-300));
  // Two names in one folder's name, the second inside the run of the first: each is read where it stands, and the two runs,
  // which touch, are one marker.
  const twoNames = run('pcf-push.js', (cwd) => ['--project', path.join(cwd, 'AccountKey=aaaaaaaaaaaaaaaaaaaa+SharedAccessKey=bbbbbbbbbbbbbbbbbbbb'), '--env', ORG, '--publisher-prefix', 'new']);
  assert.ok(twoNames.stderr.includes("AccountKey=<redacted>'. Run from inside a PCF control project") && !twoNames.stderr.includes('bbbb'), twoNames.stderr.slice(-300));

  // An error nothing caught, once the process has a token: the output guard prints it in Node's place (host/output-redaction.js
  // guardFatalErrors), through the same stream — so through the last step. (The token is noted once the command has started.)
  const uncaught = (extra) => run('pcf-push.js', pushArgs(['--publisher-prefix', 'new']), {
    setup: makeProject,
    preload: behind(`setImmediate(() => { require(path.join(scripts, 'host', 'output-redaction.js')).noteToken('a stand-in token for a test, not a credential'); throw new Error(${JSON.stringify(text)}); });`, ...extra),
  });
  // (The error's stack names the module that threw it, in the run's own folder.)
  const [thrown, thrownBefore] = [uncaught([]), uncaught([AS_BEFORE])].map((ran) => ({ status: ran.status, stdout: ran.stdout, stderr: ran.stderr.split(path.dirname(ran.cwd)).join('<run>') }));
  assert.deepEqual({ status: thrown.status, stdout: thrown.stdout }, { status: 1, stdout: '' });
  assert.equal(thrownBefore.status, 1);
  assert.ok(thrownBefore.stderr.startsWith(`Uncaught Error: ${text}`), thrownBefore.stderr.slice(0, 300));
  assert.equal(thrown.stderr, withRunsWithheld(thrownBefore.stderr));
  assert.ok(thrown.stderr.startsWith('Uncaught Error: the link ended ?SIG=<redacted> and &Sig=<redacted>') && !thrown.stderr.includes(sig), thrown.stderr.slice(0, 300));
});

test('the comparison above accepts a difference only where a value of rule B2 or a member held under an expected credential name is withheld, and compares every character written', () => {
  const key = planted('c1: planted, not a real key', 32);
  const receipt = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const wrote = ({ status = 1, stdout = '', stderr = '', files = {} } = {}) => ({ status, stdout, stderr, files });
  const accepted = (before, now, names = []) => assertSameButWithheld({ before: wrote(before), now: wrote(now) }, names, 'compared');
  // What it accepts: a run that qualifies — by its name AND its length — and a member under a name the caller expects.
  assert.deepEqual(accepted({ stdout: `{"error":"x AccountKey=${key} y"}\n`, stderr: `x AccountKey=${key} y\n` }, { stdout: '{"error":"x AccountKey=<redacted> y"}\n', stderr: 'x AccountKey=<redacted> y\n' }), ['stdout', 'stderr']);
  assert.deepEqual(accepted(
    { stdout: `{"version":{"apiKey":"${key}","label":"1"}}\n`, files: { receipt: receipt({ version: { apiKey: key, label: '1' } }) } },
    { stdout: '{"version":{"apiKey":"<redacted>","label":"1"}}\n', files: { receipt: receipt({ version: { apiKey: '<redacted>', label: '1' } }) } },
    ['apiKey'],
  ), ['stdout', 'receipt']);
  assert.deepEqual(accepted({ stdout: '{"ok":true}\n', stderr: 'done\n' }, { stdout: '{"ok":true}\n', stderr: 'done\n' }), []);
  // A result that repeats a member name is expected as the fixed answer, whole — and as nothing else.
  assert.deepEqual(accepted({ stdout: '{"a":0,"a":1,"apiKey":"OpaqueFixture9"}\n' }, { stdout: `${JSON.stringify(WITHHELD_WHOLE.answer)}\n` }, ['apiKey']), ['stdout']);
  const rejected = (before, now, names, why) => assert.throws(() => accepted(before, now, names), { name: 'AssertionError' }, why || JSON.stringify([before, now]));
  // A text: nothing but a qualifying run may be withheld, and a qualifying run must be.
  for (const [before, now] of [
    ['ordinary abc', 'ordinary <redacted>'],
    [`ordinary ${key}`, 'ordinary <redacted>'],
    [`apiKey: ${key}`, 'apiKey: <redacted>'],
    ['AccountKey=tooShort9', 'AccountKey=<redacted>'],
    [`CustomerAccountKey=${key}`, 'CustomerAccountKey=<redacted>'],
    [`AccountKey=${key} and more`, 'AccountKey=<redacted>'],
    [`AccountKey=${key}`, 'accountkey=<redacted>'],
    [`AccountKey=${key}`, `AccountKey=${key}`],
  ]) {
    rejected({ stderr: `${before}\n` }, { stderr: `${now}\n` });
    rejected({ stdout: `${JSON.stringify({ error: before })}\n` }, { stdout: `${JSON.stringify({ error: now })}\n` });
    rejected({ files: { receipt: receipt({ reason: before }) } }, { files: { receipt: receipt({ reason: now }) } });
  }
  // A member: only under a name the caller expects — not under every name the fixture holds — and only when it carried something.
  assert.ok(Object.keys(MEMBERS).includes('cacheKey') && !WITHHELD_MEMBERS.includes('cacheKey'));
  for (const [before, now, names] of [
    [{ cacheKey: 'controls' }, { cacheKey: '<redacted>' }, WITHHELD_MEMBERS],
    [{ label: key }, { label: '<redacted>' }, ['apiKey']],
    [{ apiKey: '' }, { apiKey: '<redacted>' }, ['apiKey']],
    [{ apiKey: key, label: '1' }, { apiKey: '<redacted>' }, ['apiKey']],
    [{ apiKey: key }, { apiKey: key }, ['apiKey']],
    [{ count: 1 }, { count: 2 }, []],
  ]) {
    rejected({ stdout: `${JSON.stringify(before)}\n` }, { stdout: `${JSON.stringify(now)}\n` }, names);
    rejected({ files: { receipt: receipt(before) } }, { files: { receipt: receipt(now) } }, names);
  }
  // Every character: a text that PARSES to the expected value is not the expected text.
  rejected({ stdout: '{"ok":true}\n' }, { stdout: '{"ok":false,"ok":true}\n' });
  rejected({ files: { receipt: '{\n  "ok": true\n}\n' } }, { files: { receipt: '{\n  "ok": false,\n  "ok": true\n}\n' } });
  rejected({ stdout: '{"ok":true}\n' }, { stdout: '{"ok":true}' }, [], 'the line break');
  rejected({ stdout: '{"ok":true}\n' }, { stdout: '{ "ok": true }\n' }, [], 'the spacing');
  rejected({ files: { receipt: '{\n  "ok": true\n}\n' } }, { files: { receipt: '{"ok":true}\n' } }, [], 'the indent');
  rejected({ stdout: '{"ok":true}\n' }, { stdout: `${JSON.stringify(WITHHELD_WHOLE.answer)}\n` }, [], 'withheld whole though it reads back as itself');
  // stderr is a text, even when the text is JSON: a member of it is no member of a result.
  rejected({ stderr: `{"apiKey":"${key} is an example"}\n` }, { stderr: '{"apiKey":"<redacted>"}\n' }, ['apiKey']);
  rejected({ stderr: '{"ok":true}\n' }, { stderr: '{"ok":false,"ok":true}\n' });
  // And the rest of a run: its exit status and its files.
  rejected({ status: 1 }, { status: 0 });
  rejected({ files: { receipt: receipt({ ok: true }) } }, { files: {} });
  rejected({ files: {} }, { files: { receipt: receipt({ ok: true }) } });
});

// ---- Where the last step sits ------------------------------------------------------------------------------------------------------------
//
// The step is a wrapper of each stream's `write`, put on when the command starts — around whatever writer is there: Node's own, a
// host's capture, an object that has `write` and nothing else — by assignment, or through the property's descriptor where `write`
// cannot be assigned. Every guard the command puts on later wraps around it, so the step reads what they made of a write.
// STATED LIMITS: a command that finds the output guard's module already loaded when it starts — a guard may then be on the
// streams already, beneath a capture where it cannot be seen — leaves both streams as they are: what is written there is what was
// written without the step, and the receipt is still read (GUARD_LOADED_BEFORE_ENTRY). And the step's promise has an edge
// (STREAM_STEP_EDGE): a `write` that can be neither assigned nor redefined is left as it is, and nothing is thrown.
const OBTAINED = 'ABCDEFGHIJKLMNOPQRST-After9';
const GUARD = "require(path.join(scripts, 'host', 'output-redaction.js'))";
// A host's capture of the terminal: it takes the chunk and nothing else, and never calls the stream beneath it.
const CAPTURE = "{ const fs = require('node:fs'); process.stdout.write = (chunk) => { fs.writeSync(1, chunk); return true; }; process.stderr.write = (chunk) => { fs.writeSync(2, chunk); return true; }; }";
const WRITE_ONLY = "{ const fs = require('node:fs'); for (const [name, fd] of [['stdout', 1], ['stderr', 2]]) { const sink = { write(chunk) { fs.writeSync(fd, chunk); return true; } }; Object.defineProperty(process, name, { configurable: true, enumerable: true, get: () => sink }); } }";
const NOTED = `{ ${GUARD}.noteToken(${JSON.stringify(OBTAINED)}); }`;
// `write` made read-only, and behind a getter with no setter: neither can be assigned, both can be redefined.
const READ_ONLY = "{ for (const stream of [process.stdout, process.stderr]) Object.defineProperty(stream, 'write', { value: stream.write, writable: false, configurable: true }); }";
const GETTER = "{ const fs = require('node:fs'); for (const [stream, fd] of [[process.stdout, 1], [process.stderr, 2]]) { const capture = (chunk) => { fs.writeSync(fd, chunk); return true; }; Object.defineProperty(stream, 'write', { get: () => capture, configurable: true }); } }";
// `write` that can be neither assigned nor redefined.
const FIXED = "{ for (const stream of [process.stdout, process.stderr]) Object.defineProperty(stream, 'write', { value: stream.write, writable: false, configurable: false }); }";
// A capture that carries no mark of the guard beneath it.
const FORWARD = '{ for (const stream of [process.stdout, process.stderr]) { const write = stream.write; stream.write = function forward(...given) { return write.apply(this, given); }; } }';
// `guarded`: a guard is on the streams before the command starts — it reads the usage message, which a command writes before it
// has a token of its own.
const ENTRY_STATES = {
  'nothing loaded before the command': { loaded: [], applies: true },
  'a capture of both streams': { loaded: [CAPTURE], applies: true },
  'both streams replaced by an object that has write() alone': { loaded: [WRITE_ONLY], applies: true },
  // (Without the step the command's guards cannot be put on such a `write` either — they assign it. With it they can: the step
  // leaves a value that can be assigned.)
  'write() read-only on both streams, and configurable': { loaded: [READ_ONLY], applies: true, unassignable: true },
  'write() behind a configurable getter that returns a capture': { loaded: [GETTER], applies: true, unassignable: true },
  // Outside the step: nothing is put on such a stream — by the command's guards either — and nothing is thrown.
  'write() neither assignable nor configurable': { loaded: [FIXED], applies: false, unguarded: true },
  'a capture, then the output guard': { loaded: [CAPTURE, NOTED], applies: false, guarded: true },
  'the output guard, then a capture that forwards to it': { loaded: [NOTED, FORWARD], applies: false, guarded: true },
  // (The guard of a token's shape reads what follows `AccountKey=` as a connection string's secret.)
  'the guards of a token\'s shape put on with no token noted': { loaded: [`{ ${GUARD}.installStreamGuard(); }`], applies: false, guarded: true },
  'the guard\'s module loaded and nothing else': { loaded: [`{ ${GUARD}; }`], applies: false },
};

test('the last step wraps the writer that is there when the command starts, and every guard put on later reads a write before it; with the guard\'s module loaded before the command, both streams are what they were without the step', () => {
  assert.match(GUARD_LOADED_BEFORE_ENTRY.limit, /already loaded/);
  assert.match(STREAM_STEP_EDGE.limit, /neither assignable nor configurable/);
  // stderr: a folder the caller named after a key that is, whole, the token the process may have obtained.
  const usageArgs = (cwd) => ['--project', path.join(cwd, `AccountKey=${OBTAINED}`), '--env', ORG, '--publisher-prefix', 'new'];
  // stdout and the receipt: the service answers a version with a member under a credential's name, and one that repeats the
  // token `az` handed this run after `AccountKey=`.
  const routes = [...META, { match: '/customcontrols\\?', body: { value: [controlRow({ version: { apiKey: 'OpaqueFixture9', note: `x AccountKey=${OBTAINED}` }, description: undefined })] } }];
  const RECEIPT = 'cwd/pcf-receipt.json';
  // After the command has started, something of it notes a token — the guards are put on the streams then, as when a command
  // obtains its own — and writes to both streams a text no printer composed: only the guard on the stream knows the token in it.
  const said = `raw AccountKey=${OBTAINED}\n`;
  const RAW = pacAs(`require(path.join(scripts, 'host', 'output-redaction.js')).noteToken(${JSON.stringify(OBTAINED)}); for (const stream of [process.stdout, process.stderr]) stream.write(${JSON.stringify(said)}); return { status: 1, stdout: '', stderr: '' };`);
  for (const [state, { loaded, applies, guarded = false, unguarded = false, unassignable = false }] of Object.entries(ENTRY_STATES)) {
    const both = (args, { more = [], ...options } = {}) => [[], [AS_BEFORE]].map((extra) => {
      const ran = run('pcf-push.js', args, { ...options, preload: behind(FIXED_CLOCK, ...loaded, ...more, ...extra) });
      const named = (written) => written.split(JSON.stringify(ran.cwd).slice(1, -1)).join('<cwd>').split(ran.cwd).join('<cwd>');
      return { status: ran.status, stdout: named(ran.stdout), stderr: named(ran.stderr), files: Object.fromEntries([...ran.files].map(([name, written]) => [name, named(written)])) };
    });

    // The usage message, on stderr.
    const [usage, usageBefore] = both(usageArgs);
    assert.deepEqual([usageBefore.status, usageBefore.stdout], [1, ''], state);
    assert.ok(usageBefore.stderr.endsWith(`AccountKey=${guarded ? '<token>' : OBTAINED}'. Run from inside a PCF control project or pass --project <dir>.\n`), `${state}, without the step: ${usageBefore.stderr.slice(-200)}`);
    if (applies) {
      // No guard knows the token yet: the run of the three patterns is withheld, and the rest is what it was.
      assert.deepEqual(assertSameButWithheld({ before: usageBefore, now: usage }, [], `${state}: the usage message`), ['stderr']);
      assert.ok(usage.stderr.endsWith("AccountKey=<redacted>-After9'. Run from inside a PCF control project or pass --project <dir>.\n"), `${state}: ${usage.stderr.slice(-200)}`);
    } else {
      assert.deepEqual(usage, usageBefore, `${state}: the usage message, byte for byte what it was without the step`);
    }

    // The result, on stdout, and the receipt.
    const [pushed, pushedBefore] = both(pushArgs(['--publisher-prefix', 'new']), { routes, setup: (cwd) => makeProject(cwd), token: OBTAINED });
    // Without the step: the member is printed, and the guard — which knows the token whole by now — wrote `<token>` for it.
    assert.ok(pushedBefore.stdout.includes('"version":{"apiKey":"OpaqueFixture9","note":"x AccountKey=<token>"}'), `${state}, without the step: ${pushedBefore.stdout}`);
    assert.ok(pushedBefore.files[RECEIPT].includes('"apiKey": "OpaqueFixture9"'), state);
    if (applies) {
      // The member is withheld; the token is the one `<token>` the guard made of it — the step read the write after the guard, and
      // not the 20 characters of the token that read as a key before it.
      assert.deepEqual(assertSameButWithheld({ before: pushedBefore, now: pushed }, ['apiKey'], `${state}: the result and the receipt`), ['stdout', RECEIPT]);
      assert.ok(pushed.stdout.includes('"version":{"apiKey":"<redacted>","note":"x AccountKey=<token>"}'), `${state}: ${pushed.stdout}`);
    } else {
      // Both streams are byte for byte what they were — the member is printed there, as before: the stated limit — and the
      // receipt is still read.
      assert.deepEqual([pushed.status, pushed.stdout, pushed.stderr], [pushedBefore.status, pushedBefore.stdout, pushedBefore.stderr], `${state}: stdout and stderr, byte for byte what they were without the step`);
      assert.equal(pushed.files[RECEIPT], expectedJson(pushedBefore.files[RECEIPT], ['apiKey'], 2), `${state}: the receipt`);
    }
    assert.equal(pushed.files[RECEIPT].includes('OpaqueFixture9'), false, `${state}: the receipt`);
    assert.ok(pushed.files[RECEIPT].includes('"apiKey": "<redacted>"') && pushed.files[RECEIPT].includes('"note": "x AccountKey=<token>"'), `${state}: ${pushed.files[RECEIPT]}`);
    // A token the guard knew when a text was written is not in it, nor a part of it.
    for (const written of [pushed.stdout, pushed.stderr, pushed.files[RECEIPT]]) assert.equal(written.includes('After9'), false, state);
    if (guarded) assert.equal(usage.stderr.includes('After9'), false, state);

    // A guard put on after the command started wraps AROUND the step, however the step was put on: it reads the write first and
    // the token is one `<token>`. (Read by the step first, the 20 characters of it that read as a key would be withheld and the
    // rest printed.)
    const [raw, rawBefore] = both(pushArgs(['--publisher-prefix', 'new']), { setup: (cwd) => makeProject(cwd), more: [RAW] });
    for (const stream of ['stdout', 'stderr']) {
      assert.ok(raw[stream].startsWith(unguarded ? said : 'raw AccountKey=<token>\n'), `${state}, ${stream}: ${raw[stream].slice(0, 120)}`);
      // Without the step: the same, but where no guard could be put on `write` at all — there the token was printed.
      assert.ok(rawBefore[stream].startsWith(unguarded || unassignable ? said : 'raw AccountKey=<token>\n'), `${state}, ${stream}, without the step: ${rawBefore[stream].slice(0, 120)}`);
      assert.equal(raw[stream].slice(raw[stream].indexOf('\n')), rawBefore[stream].slice(rawBefore[stream].indexOf('\n')), `${state}, ${stream}: what the command wrote after it`);
    }
    assert.deepEqual([raw.status, raw.files], [rawBefore.status, rawBefore.files], state);
  }
});

test('a string is read with the encoding the stream will give it: one set as the stream\'s default before the command started, as much as one given with the write', () => {
  // stderr was told, before the command started, that a string with no encoding spells bytes in base64. What a push writes there
  // is decoded by the stream — after the step — so the step reads what the string SPELLS.
  const ENCODED = "process.stderr.setDefaultEncoding('base64');";
  const diagnostic = 'AccountKey=aaaaaaaaaaaaaaaaaaaa';
  const spelled = (written) => Buffer.from(written).toString('base64');
  assert.equal(spelled(diagnostic), 'QWNjb3VudEtleT1hYWFhYWFhYWFhYWFhYWFhYWFhYQ==');
  const both = (options, ...sources) => [[], [AS_BEFORE]].map((extra) => run('pcf-push.js', pushArgs(['--publisher-prefix', 'new']), { ...options, setup: (cwd) => makeProject(cwd), preload: behind(FIXED_CLOCK, ENCODED, ...sources, ...extra) }));

  // write(chunk): `pac` could not be run, and a push writes the error's message — and a line break, which base64 does not count.
  const [now, before] = both({}, pacAs(`throw new Error(${JSON.stringify(spelled(diagnostic))});`));
  assert.deepEqual([before.status, before.stderr], [1, diagnostic], 'without the step the stream writes what the string spells');
  assert.deepEqual([now.status, now.stdout, now.stderr], [1, before.stdout, 'AccountKey=<redacted>']);

  // Node also uses the default when the write passes an empty encoding string.
  const [emptyEncoding, emptyEncodingBefore] = both({}, pacAs(`process.stderr.write(${JSON.stringify(spelled(diagnostic))}, ''); return { status: 1, stdout: '', stderr: '' };`));
  assert.ok(emptyEncodingBefore.stderr.startsWith(diagnostic));
  assert.deepEqual([emptyEncoding.status, emptyEncoding.stdout, emptyEncoding.stderr], [emptyEncodingBefore.status, emptyEncodingBefore.stdout, `AccountKey=<redacted>${emptyEncodingBefore.stderr.slice(diagnostic.length)}`]);

  // write(chunk, callback): the same with a callback and no encoding — the callback is the caller's, and is called. (The push goes
  // on to a publish that is sent again, so the process lives long enough for the stream to call back.)
  const called = "() => { require('node:fs').writeFileSync('callback.txt', 'called'); }";
  const [withCallback, withCallbackBefore] = both(
    { routes: [{ match: 'PublishAllXml', status: 500, body: { error: { code: '0x80044150', message: 'refused' } } }] },
    NO_WAIT,
    pacAs(`process.stderr.write(${JSON.stringify(spelled(`${diagnostic}\n`))}, ${called}); return { status: 1, stdout: ${JSON.stringify(DEADLOCK)}, stderr: '' };`),
  );
  for (const ran of [withCallback, withCallbackBefore]) assert.equal(ran.files.get('cwd/callback.txt'), 'called', 'the caller\'s callback was called');
  assert.ok(withCallbackBefore.stderr.startsWith(`${diagnostic}\n`), withCallbackBefore.stderr.slice(0, 80));
  assert.ok(withCallback.stderr.startsWith('AccountKey=<redacted>\n'), withCallback.stderr.slice(0, 80));
  // Everything else is what it was: the exit status, the result, and the rest of stderr — the stream's own decoding of a line that
  // was never base64.
  assert.deepEqual([withCallback.status, withCallback.stdout, withCallback.stderr.slice('AccountKey=<redacted>\n'.length)], [withCallbackBefore.status, withCallbackBefore.stdout, withCallbackBefore.stderr.slice(diagnostic.length + 1)]);
});

// Node's one-byte encodings write the low byte of š (U+0161) as `a`. This can complete a run or make the preceding
// character part of the name. Compare raw bytes, including ordinary non-UTF-8 bytes that must not be changed.
const LOW_BYTE_ROWS = [
  { name: 'a run completed by the encoding is withheld', input: `AccountKey=${'a'.repeat(19)}š`, before: `AccountKey=${'a'.repeat(20)}`, after: 'AccountKey=<redacted>' },
  { name: 'a name lengthened by the encoding is left alone', input: `šAccountKey=${'a'.repeat(20)}`, before: `aAccountKey=${'a'.repeat(20)}`, after: `aAccountKey=${'a'.repeat(20)}` },
];

function usageInEncoding(encoding, basename, extra) {
  const args = (cwd) => ['--project', path.join(cwd, basename), '--env', ORG, '--publisher-prefix', 'new'];
  const ran = run('pcf-push.js', args, { encoding: null, preload: behind(FIXED_CLOCK, `process.stderr.setDefaultEncoding(${JSON.stringify(encoding)});`, ...extra) });
  assert.deepEqual([ran.status, ran.stdout], [1, Buffer.alloc(0)]);
  // Latin1 here maps each byte to one character so path normalization does not change any other byte.
  return ran.stderr.toString('latin1').replace(Buffer.from(ran.cwd, encoding).toString('latin1'), '<cwd>');
}

for (const encoding of ['latin1', 'ascii', 'binary']) {
  for (const { name, input, before, after } of LOW_BYTE_ROWS) {
    test(`pcf-push.js ${encoding} write(chunk): ${name}`, () => {
      const base = usageInEncoding(encoding, input, [AS_BEFORE]);
      assert.ok(base.includes(`'<cwd>${path.sep}${before}'`));
      assert.equal(usageInEncoding(encoding, input, []), base.replace(`'<cwd>${path.sep}${before}'`, `'<cwd>${path.sep}${after}'`));
    });

    test(`pcf-push.js ${encoding} write(chunk, callback): ${name}`, () => {
      const bytesOf = (value) => Buffer.from(`é ${value} ÿ\n`, 'latin1');
      const callback = "() => { require('node:fs').writeFileSync('callback.txt', 'called', { flag: 'wx' }); }";
      // The re-send keeps the command alive for the native stderr writer to call back.
      const PAC = pacAs(`process.stderr.write(${JSON.stringify(`é ${input} ÿ\n`)}, ${callback}); return { status: 1, stdout: ${JSON.stringify(DEADLOCK)}, stderr: '' };`);
      const [now, base] = [[], [AS_BEFORE]].map((extra) => run('pcf-push.js', pushArgs(['--publisher-prefix', 'new']), {
        encoding: null,
        setup: makeProject,
        routes: [{ match: 'PublishAllXml', status: 500, body: { error: { code: '0x80044150', message: 'refused' } } }],
        preload: behind(FIXED_CLOCK, `process.stderr.setDefaultEncoding(${JSON.stringify(encoding)});`, NO_WAIT, PAC, ...extra),
      }));
      for (const ran of [now, base]) assert.equal(ran.files.get('cwd/callback.txt'), 'called');
      const prefix = bytesOf(before);
      assert.deepEqual(base.stderr.subarray(0, prefix.length), prefix);
      assert.deepEqual([now.status, now.stdout, now.stderr], [base.status, base.stdout, Buffer.concat([bytesOf(after), base.stderr.subarray(prefix.length)])]);
    });
  }
}

test('pcf-push.js latin1 leaves an ordinary diagnostic byte for byte as without the step', () => {
  const basename = 'café-š-ÿ';
  const base = usageInEncoding('latin1', basename, [AS_BEFORE]);
  assert.ok(base.includes(`'<cwd>${path.sep}café-a-ÿ'`));
  assert.equal(usageInEncoding('latin1', basename, []), base);
});

test('the last step reads what is written to a file as it reads what is written to a pipe', () => {
  const said = `${lines(FORMS)}\n${lines(ORDINARY)}`;
  const ran = run('pcf-inventory.js', () => ['--env', ORG], { routes: [...META, { match: '/customcontrols\\?', ...refused(said) }], toFiles: true });
  assertNothingPlanted(ran, 'stdout and stderr as files');
  const result = resultOf(ran);
  assert.equal(afterLead(result.error), `${shown(FORMS)}\n${lines(ORDINARY)}`);
  assert.equal(ran.stderr, `${result.error}\n`);
  // A push's usage message, to a file: the folder's name is read there too.
  const usage = run('pcf-push.js', (cwd) => ['--project', path.join(cwd, 'AccountKey=aaaaaaaaaaaaaaaaaaaa+SharedAccessKey=bbbbbbbbbbbbbbbbbbbb'), '--env', ORG, '--publisher-prefix', 'new'], { toFiles: true });
  assert.ok(usage.stderr.endsWith("AccountKey=<redacted>'. Run from inside a PCF control project or pass --project <dir>.\n"), usage.stderr.slice(-300));
});

// STATED LIMIT, of structure: a result the last step cannot read back as the structure it was written from is not read as a
// text instead — a member under a credential's name would go unread. It is withheld whole (WITHHELD_WHOLE).
test('pcf-push.js, a result whose finished JSON repeats a member name is withheld whole, on stdout and in the receipt; the exit status is what it was', () => {
  // The service answers a version with a member named `<token>` and one named as the token this process obtained. The output
  // guard writes `<token>` in the second name's place — two members of one name — and a third member holds a value under a
  // credential's name.
  const version = WITHHELD_WHOLE.version(TOKEN);
  const routes = [...META, { match: '/customcontrols\\?', body: { value: [controlRow({ version, description: undefined })] } }];
  const [now, before] = [[], [AS_BEFORE]].map((extra) => run('pcf-push.js', pushArgs(['--publisher-prefix', 'new']), { routes, setup: (cwd) => makeProject(cwd), preload: behind(FIXED_CLOCK, ...extra) }));
  assert.match(WITHHELD_WHOLE.limit, /^A push result or receipt whose finished JSON repeats a member name is withheld whole\..* When the stream step is skipped, the duplicate-name check is skipped on stdout; the receipt check still runs\.$/);
  assert.ok(before.stdout.includes('"<token>":0,"<token>":1,"apiKey":"OpaqueFixture9"'), `without the last step the result repeats a name: ${before.stdout}`);
  assert.equal(now.status, before.status, 'the exit status is unchanged');
  assert.equal(now.stdout, `${JSON.stringify(WITHHELD_WHOLE.answer)}\n`);
  assert.equal(now.files.get('cwd/pcf-receipt.json'), `${JSON.stringify(WITHHELD_WHOLE.answer, null, 2)}\n`);
  for (const [name, written] of [['stdout', now.stdout], ['stderr', now.stderr], ['the receipt', now.files.get('cwd/pcf-receipt.json')]]) assert.equal(written.includes('OpaqueFixture9'), false, name);
  assert.equal(now.stderr, before.stderr);
});

// ---- Every entry script --------------------------------------------------------------------------------------------------------------

// What each entry script prints of a service's or a program's words, and where that is held. A script not listed fails the test below:
// a new command is either added to the runs above, with a credential planted in everything it reads, or says here why it has no such text.
const ENTRY_SCRIPTS = {
  'pcf-inventory.js': 'run above',
  'verify-pcf.js': 'run above',
  'pcf-push.js': 'run above',
  'check-auth.js': "a copy of model-apps' script: prints what az, pac and a WhoAmI probe said through the shared rule (host/output-redaction.js composedJson)",
  'pcf-build.js': 'prints the local build tool\'s findings through host/dataverse-auth.js emitResult (the shared rule); reads no service',
  'pcf-gates.js': 'prints the local lint, test and build tools\' findings through emitResult (the shared rule); reads no service',
  'pcf-doctor.js': 'prints local tool versions and project findings through emitResult (the shared rule); reads no service',
  'pcf-upgrade.js': 'prints its plan and the local npm and git results through emitResult (the shared rule); reads no service',
  'pcf-scaffold.js': 'prints the files it rendered and the local npm result through emitResult (the shared rule); reads no service',
  'pcf-ci-build.js': 'a developer and CI helper over the scripts above: a gate\'s words are read by the shared rule before they are cut (composedText)',
  'write-pcf-plan.js': 'prints findings about the intent and manifest files it was given; runs no program and reads no service',
  'lint-pcf.js': 'prints findings about the manifest files it was given; runs no program and reads no service',
  'check-version.js': 'prints a fixed update notice holding two version numbers read from the plugin manifests; nothing else of what git said',
  'resolve-interaction-mode.js': 'prints one of two fixed words; reads its arguments and environment only',
  'telemetry-config.js': 'prints fixed sentences, the saved setting and the log folder; a failure through emitResult (the shared rule)',
  'run-tests.js': 'the suite runner: prints the tests\' own output',
};

test('every entry script is run above with planted credentials, or says why it prints nothing a service or a program wrote', () => {
  const scripts = fs.readdirSync(SCRIPTS, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.js')).map((entry) => entry.name).sort();
  assert.deepEqual(scripts, Object.keys(ENTRY_SCRIPTS).sort(), 'a new entry script is listed in ENTRY_SCRIPTS, and one that prints a service\'s or a tool\'s words is run above');
  for (const script of ['pcf-inventory.js', 'verify-pcf.js', 'pcf-push.js']) {
    const source = fs.readFileSync(path.join(SCRIPTS, script), 'utf8');
    // The first module of its own a command loads is the one that says whether the output guard's module was loaded before it —
    // asked before any other, since most of them load the guard.
    const [first] = source.match(/\brequire\((['"])\.[^'"]*\1\)[^\r\n]*/) || [];
    assert.equal(first, "require('./lib/pcf-entry.js').guardLoadedBeforeEntry();", `${script}: the first module of the command it loads`);
    // The last step is on the streams before the command does anything else: nothing it writes later goes round it.
    assert.match(source, /if \(require\.main === module\) \{\r?\n(?:\s*\/\/[^\n]*\n)*\s*installLastStep\(\{ (?:names: true, )?guardLoadedBeforeEntry: GUARD_LOADED_BEFORE_ENTRY \}\);\r?\n\s*main\(\)/, `${script} puts the last step on its streams, then runs`);
    assert.equal(/console\.(?:log|error|warn|info)\(/.test(source), false, `${script} prints through console`);
  }
  // The module that answers loads no module of the command itself: it could not ask what was loaded before them otherwise.
  const entryCode = fs.readFileSync(path.join(SCRIPTS, 'lib', 'pcf-entry.js'), 'utf8').split(/\r?\n/).filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line)).join('\n');
  assert.equal(/\brequire\(/.test(entryCode), false, 'lib/pcf-entry.js loads nothing');
  // pcf-inventory.js and verify-pcf.js write to a stream only what was read when it was composed (lib/pcf-report.js resultJson,
  // withoutCredentials — a usage message included, which can quote what the caller typed). A plain serialisation written to a stream
  // is a new sink. pcf-push.js prints through host/dataverse-auth.js emitResult, as it always did.
  for (const script of ['pcf-inventory.js', 'verify-pcf.js']) {
    const source = fs.readFileSync(path.join(SCRIPTS, script), 'utf8');
    const writes = source.match(/process\.(?:stdout|stderr)\.write\([^\n]*/g) || [];
    const unread = writes.filter((write) => !/resultJson\(|withoutCredentials\(|errorPayload\.error \+|'Operation failed with an unstructured error; see stdout JSON\\n'/.test(write));
    assert.deepEqual(unread, [], `${script} writes a text to a stream that was not read for credentials`);
  }
});
