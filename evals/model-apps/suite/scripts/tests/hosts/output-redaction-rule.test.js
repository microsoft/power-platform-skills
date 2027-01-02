'use strict'; // @test area=hosts layer=unit kind=behaviour
// The pure rule of host/output-redaction.js (engine/contract/output-redaction.js, token-spellings.js and token-bytes.js) against its Node binding: the rule reads and masks with no
// Node built-in and no Buffer — it is run here with the global Buffer taken away — and answers what the binding answered before the split:
// the same spellings, the same text, the same masked bytes. The binding still hands bytes back as a Buffer (or the very bytes when none
// were masked), which is what every writer it guards has always been given.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { REPO_ROOT } = require('../helpers/plugin-root.js');
const { measureMs, scalingTimes } = require('../helpers/scaling-times.js');

const rule = { ...require('../../../../../../plugins/model-apps/engine/contract/output-redaction.js'), ...require('../../../../../../plugins/model-apps/engine/contract/token-bytes.js') };
const binding = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
const { TOKEN, SHAPED_JWT, SHAPED_OPAQUE, SHAPED_KEY, SHAPED_SECRETS } = require('../helpers/synthetic-token.js');

// A token as an error page, a JSON body, a query string and a log line may spell it, and its start cut at the end of a write.
const TEXTS = [
  `Authorization: Bearer ${TOKEN}`,
  JSON.stringify({ error: { message: `token ${TOKEN} refused` } }),
  `https://contoso.crm.dynamics.com/?t=${encodeURIComponent(TOKEN)}`,
  `"${TOKEN.slice(0, 40)}" +\n  "${TOKEN.slice(40)}"`,
  `cut: ${TOKEN.slice(0, 30)}`,
  'nothing secret here',
];

function withoutBuffer(run) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'Buffer');
  delete globalThis.Buffer;
  try {
    assert.equal(typeof globalThis.Buffer, 'undefined');
    return run();
  } finally {
    Object.defineProperty(globalThis, 'Buffer', saved);
  }
}

test('the rule spells, reads and masks with no Buffer in reach, and answers what the binding answers', () => {
  const expected = {
    spellings: binding.spellingsOf(TOKEN),
    texts: TEXTS.map((text) => binding.redactTokens(text, [TOKEN], { edges: true })),
    bytes: TEXTS.map((text) => binding.maskTokenBytes(Buffer.from(text, 'utf8'), [TOKEN], { edges: true })),
  };
  const inputs = TEXTS.map((text) => new Uint8Array(Buffer.from(text, 'utf8')));
  const got = withoutBuffer(() => {
    const prepared = rule.prepare([TOKEN]);
    return {
      spellings: rule.spellingsOf(TOKEN),
      texts: TEXTS.map((text) => rule.redactTokens(text, [TOKEN], { edges: true })),
      bytes: inputs.map((bytes) => rule.maskWith(prepared, bytes, true, 0)),
    };
  });
  assert.deepEqual(got.spellings, expected.spellings);
  assert.deepEqual(got.texts, expected.texts);
  assert.ok(got.texts.slice(0, 5).every((text, i) => text !== TEXTS[i]), 'every text that holds the token is changed');
  got.bytes.forEach((bytes, i) => {
    assert.ok(!Buffer.isBuffer(bytes), 'the rule answers a plain Uint8Array');
    assert.deepEqual([...bytes], [...expected.bytes[i]], TEXTS[i]);
  });
});

test('the binding hands masked bytes back as a Buffer copy, and bytes that hold no token as the very bytes', () => {
  const held = Buffer.from(`Bearer ${TOKEN}`, 'utf8');
  const masked = binding.maskTokenBytes(held, [TOKEN]);
  assert.ok(Buffer.isBuffer(masked));
  assert.notEqual(masked, held);
  assert.equal(held.toString('utf8'), `Bearer ${TOKEN}`, 'the caller\'s bytes are not written to');
  assert.equal(masked.toString('utf8'), `Bearer ${'*'.repeat(TOKEN.length)}`);
  const clean = new Uint8Array([0x61, 0x62, 0x63]);
  assert.equal(binding.maskTokenBytes(clean, [TOKEN]), clean);
});

test('the rule finds a needle\'s end at the start of a write only where the needle holds that run of bytes', () => {
  // The start of a write that is the last 30 bytes of the token is masked; 30 bytes the token does not hold in that order are not,
  // though each byte is one of the token's (a Uint8Array's own indexOf would find neither).
  const tail = TOKEN.slice(-30);
  const shuffled = tail.split('').reverse().join('');
  const prepared = rule.prepare([TOKEN]);
  const asBytes = (text) => new Uint8Array(Buffer.from(text, 'utf8'));
  assert.deepEqual(new TextDecoder().decode(rule.maskWith(prepared, asBytes(`${tail} end`), true, 0)), `${'*'.repeat(30)} end`);
  const other = asBytes(`${shuffled} end`);
  assert.equal(rule.maskWith(prepared, other, true, 0), other);
});


// ── A token known only by its shape, and the query string of a URL in error text ──────────────────────────────────────────────────────────────────────────

// A JWE of five parts whose second — the encrypted key — is EMPTY, as a token encrypted with a key agreed directly (`"alg":"dir"`) is written (RFC 7516 section 3).
const SHAPED_JWE = `${Buffer.from('{"alg":"dir","enc":"A256GCM"}').toString('base64url')}..c3ludGhldGljSVY.c3ludGhldGljQ2lwaGVydGV4dA.c3ludGhldGljVGFn`;

// A long opaque run: both cases, three groups of digits apart from each other, 25 characters, and a part that begins with a digit, as no path's or member's does.
const OPAQUE = 'Fak3~N0t.1A~R3al-Va1ue_7x';
// One value for each format, put together as the test runs, so that no scan for credentials takes the source for one.
const filler = (n) => 'Fak3NotARea1Va1ue'.repeat(6).slice(0, n);
const ISSUED = {
  'an Entra client secret': ['.Fa', '8Q', '~', filler(30), '_~.-'].join(''),
  'an Azure DevOps token': [filler(52), 'JQQ', 'J99', 'BC', filler(12), 'AAAAA', 'ZDO', 'Fak3'].join(''),
  'an npm token': ['npm', '_', filler(36)].join(''),
  ...Object.fromEntries(['ghp', 'gho', 'ghu', 'ghs', 'ghr'].map((prefix) => [`a GitHub token, ${prefix}`, [prefix, '_', filler(36)].join('')])),
  'a fine-grained GitHub token': ['github', '_pat_', filler(22), '_', filler(59)].join(''),
};
// What has a token's shape, read by the grammar of what it is in, and what it becomes: only the value is the marker, the scheme, key, quotes and the rest of the text stay.
const SHAPE_VECTORS = [
  // A JWT, by its structure.
  [`Error: the service refused ${SHAPED_JWT} for this call`, 'Error: the service refused <token> for this call'],
  [`the token was ${SHAPED_JWE}.`, 'the token was <token>.'],
  [`{"note":"line one\\n${SHAPED_JWT}"}`, '{"note":"line one\\n<token>"}'],
  // The Authorization header, of any length.
  [`Authorization: Bearer ${SHAPED_OPAQUE}`, 'Authorization: Bearer <token>'],
  ['Authorization: Bearer abc123', 'Authorization: Bearer <token>'],
  ['authorization: Basic dXNlcjpwYXNz', 'authorization: Basic <token>'],
  [`Authorization: Bearer "${SHAPED_OPAQUE}"`, 'Authorization: Bearer "<token>"'],
  ['{"Authorization":"Bearer abc123"}', '{"Authorization":"Bearer <token>"}'],
  [`authorization: bearer\t${SHAPED_JWT}, retry`, 'authorization: bearer\t<token>, retry'],
  // A terminal's escape sequence next to a value is not the value's.
  ['\x1b[1mAuthorization: Bearer abc123\x1b[0m', '\x1b[1mAuthorization: Bearer <token>\x1b[0m'],
  ['Server=x;Password=synthetic\x1b[0m', 'Server=x;Password=<token>\x1b[0m'],
  // Bearer in prose: a b64token with a digit and a letter; a sentence keeps its final dot.
  [`the service refused Bearer ${SHAPED_OPAQUE}.`, 'the service refused Bearer <token>.'],
  [`{"error":"refused\\nBearer ${SHAPED_OPAQUE}"}`, '{"error":"refused\\nBearer <token>"}'],
  // A connection string's secret field, by the connection-string grammar.
  [`DefaultEndpointsProtocol=https;AccountName=contoso;AccountKey=${SHAPED_KEY};EndpointSuffix=core.windows.net`, 'DefaultEndpointsProtocol=https;AccountName=contoso;AccountKey=<token>;EndpointSuffix=core.windows.net'],
  [`Endpoint=sb://contoso.servicebus.windows.net/;SharedAccessKeyName=root;SharedAccessKey=${SHAPED_KEY}`, 'Endpoint=sb://contoso.servicebus.windows.net/;SharedAccessKeyName=root;SharedAccessKey=<token>'],
  // A shared access signature is the secret whole: its rights and expiry are not printed beside a masked `sig`.
  ['BlobEndpoint=https://contoso.blob.core.windows.net/;SharedAccessSignature=sv=2024&sp=rl&sig=synthetic;Encrypt=true', 'BlobEndpoint=https://contoso.blob.core.windows.net/;SharedAccessSignature=<token>;Encrypt=true'],
  ['Endpoint=sb://contoso.servicebus.windows.net/;SharedAccessSignature=synthetic-opaque-value', 'Endpoint=sb://contoso.servicebus.windows.net/;SharedAccessSignature=<token>'],
  ['Server=tcp:contoso.example;User ID=maker;Password=synthetic-pass;Encrypt=true', 'Server=tcp:contoso.example;User ID=maker;Password=<token>;Encrypt=true'],
  ['Server=tcp:x;User ID=maker;Password="syn;the""tic";Encrypt=true', 'Server=tcp:x;User ID=maker;Password="<token>";Encrypt=true'],
  ["Server=tcp:x;Password='syn;thetic';Encrypt=true", "Server=tcp:x;Password='<token>';Encrypt=true"],
  ['Driver={x};Server=y;PWD={syn;thetic};', 'Driver={x};Server=y;PWD={<token>};'],
  ['Server=tcp:x;Password=syn,thetic value;Encrypt=true', 'Server=tcp:x;Password=<token>;Encrypt=true'],
  ['Server=tcp:x;Password=abc(def);Encrypt=true', 'Server=tcp:x;Password=<token>;Encrypt=true'],
  ['Password=synthetic;Server=tcp:x', 'Password=<token>;Server=tcp:x'],
  [`AccountKey=${SHAPED_KEY})`, 'AccountKey=<token>)'],
  // A form's or a URL's secret parameter, by its exact name.
  ['grant_type=client_credentials&client_secret=synthetic-secret&scope=x', 'grant_type=client_credentials&client_secret=<token>&scope=x'],
  ['client_secret=synthetic-secret&grant_type=client_credentials', 'client_secret=<token>&grant_type=client_credentials'],
  ['https://contoso.blob.core.windows.net/p/a.zip?sv=2024&sig=abc%2Bdef', 'https://contoso.blob.core.windows.net/p/a.zip?sv=2024&sig=<token>'],
  ['https://contoso.example/cb#access_token=synthetic&state=1', 'https://contoso.example/cb#access_token=<token>&state=1'],
  // A credential in its issuer's format, wherever it stands and with no name: a sentence, a path and a file's name, a member, a serialised text.
  ...Object.values(ISSUED).flatMap((value) => [
    [`the service refused ${value}, sent once`, 'the service refused <token>, sent once'],
    [`C:\\work\\client_secret=${value}.json was not found`, 'C:\\work\\client_secret=<token>.json was not found'],
    [`/work/${value}.json`, '/work/<token>.json'],
    [JSON.stringify({ file: value, said: `"${value}"\nnext` }), JSON.stringify({ file: '<token>', said: '"<token>"\nnext' })],
  ]),
  [`the service refused ${['ghs', '_12345_', SHAPED_JWT].join('')}, a stateless GitHub token`, 'the service refused <token>, a stateless GitHub token'],
  ['cloned https://maker:Synthetic2026!@contoso.com/repo', 'cloned https://maker:<token>@contoso.com/repo'],
  // After the name of an OAuth credential, as a form, a command line and code spell it, a long opaque run, in each quoting.
  ...['client_secret', 'client_assertion', 'access_token', 'refresh_token', 'id_token', 'CLIENT_SECRET', 'AZURE_CLIENT_SECRET', 'accessToken', 'client-secret'].flatMap((name) => [
    [`AADSTS7000215: ${name}=${OPAQUE} is not valid.`, `AADSTS7000215: ${name}=<token> is not valid.`],
    [`sent (${name} = ${OPAQUE}), then stopped`, `sent (${name} = <token>), then stopped`],
    [`{ ${name}: '${OPAQUE}' }`, `{ ${name}: '<token>' }`],
    [`"${name}": "${OPAQUE}", "next": 1`, `"${name}": "<token>", "next": 1`],
  ]),
  [`az --clientSecret ${OPAQUE} --output json`, 'az --clientSecret <token> --output json'],
  ...['0.', '1.', '0.AXoA/'].map((head) => [`access_token: ${head}${filler(30)} was refused`, 'access_token: <token> was refused']),
  // One identifier, however long, is not told from a run; in quotes a chain is not either.
  ['access_token: cr4f1_OAuth2TokenV1Field', 'access_token: <token>'],
  ['https://maker:12345!@contoso.com and https://maker:123456,x@contoso.com', 'https://maker:<token>@contoso.com and https://maker:<token>@contoso.com'],
  [`//registry.npmjs.org/:_authToken=${OPAQUE}`, '//registry.npmjs.org/:_authToken=<token>'],
  [`client_secret=${'0a'.repeat(16)}.`, 'client_secret=<token>.'],
  [`client_secret=${OPAQUE},client_id=7; retry`, 'client_secret=<token>,client_id=7; retry'],
  [`{"message":"sent \\u0027client_secret=${OPAQUE}\\u0027 twice"}`, '{"message":"sent \\u0027client_secret=<token>\\u0027 twice"}'],
  [JSON.stringify({ m: JSON.stringify({ accessToken: OPAQUE }) }), JSON.stringify({ m: JSON.stringify({ accessToken: '<token>' }) })],
  // Longer than a look for the next field goes, and a form's value that is a URL: masked whole, as they always were.
  [`Pwd=${'a'.repeat(1025)};Server=x`, 'Pwd=<token>;Server=x'],
  [`Pwd={${'a;b'.repeat(500)}};Server=x`, 'Pwd={<token>};Server=x'],
  [`Server=x;Pwd={${'a;b'.repeat(500)}};Mode=on`, 'Server=x;Pwd=<token>};Mode=on'],
  [`Pwd={?sig=${'a'.repeat(1030)}}tail next`, 'Pwd=<token>'],
  [`Pwd={${'a b;'.repeat(300)}Password=S=1${'x}'.repeat(520)};T=2`, 'Pwd={<token>;T=2'],
  ['refresh_token=ab&x=1', 'refresh_token=<token>&x=1'],
  ['sig=http://user:pass@host/p&grant_type=x', 'sig=<token>&grant_type=x'],
  // A JSON member that names a secret.
  ['{"client_secret":"synthetic","access_token": "syn\\"thetic"}', '{"client_secret":"<token>","access_token": "<token>"}'],
  [JSON.stringify({ error: `rejected ${SHAPED_JWT}`, header: `Bearer ${SHAPED_OPAQUE}` }), JSON.stringify({ error: 'rejected <token>', header: 'Bearer <token>' })],
];

// What has NO token's shape — code, prose, and a value a scrubber already took out — and stays the very string it was.
const NOT_SHAPES = [
  'const password = getSetting();',
  'password = form.password',
  'if (password === confirm) return;',
  'if (sig == expected) ok();',
  'const pwd = process.cwd();',
  "headers.Authorization = 'Bearer ' + token;",
  "headers.Authorization = 'Bearer '+token;",
  'headers.Authorization = `Bearer ${token}`;',
  'const cs = "Server=x;Password=" + pwd + ";";',
  'const cs = `Server=x;Password=${pwd};`;',
  'AccountKey=readAccountKey()',
  'AccountKey=configuration.storageKey',
  "const url = base + '?sig=' + sig;",
  'if (a && sig == b) {}',
  'The bearer authentication-header is required.',
  'Bearer token required',
  'the bearer\nabcdefghij0123456789',
  'PWD=/home/maker',
  'sig=1',
  'eyjhbgcioijsuzi1nij9.eyjzdwiioiixmjm0nsj9.c2lnbmf0dxjl',
  'eyJ.short.parts',
  'Authorization: Bearer <token>',
  'Bearer <token>',
  'AccountKey=<token>;',
  'Password=<redacted>',
  '"password": "<redacted>"',
  'plain',
  '',
  'contoso.crm.dynamics.com',
  TOKEN,
  'Set the password in the settings file.',
  'sig is a signature',
  // Nothing is guessed: a name, a path, an id, a short or a one-case value stays after any name, and so does what only a password's name says of it.
  ...['T001W_WERKS', 'sap001', 'crm100', 'new_fy26_q1_amt', 'getAadB2cToken', 'IHttpClientV2', `sha256:${'e3b0c442'.repeat(8)}`, 'CléAccèsRéservée', 'Käyttäjätunnus1', 'OAuth2 bearer credential', 'app-level secret', 'https://learn.microsoft.com/en-us/entra/x',
    'SECRET', 'token;', 'varToken', 'TwoOptions', 'oauth2.token', 'a1b2c3d4e5', 'notasecret', 'crb2b_playerresult.crb2b_playername', '00000000-0000-4000-8000-000000000001', '<your secret>', '${NPM_TOKEN}', '********']
    .flatMap((value) => [`access_token: ${value}`, `client_secret=${value}`, `--clientSecret ${value}`, `{ id_token: '${value}' }`, JSON.stringify({ accessToken: value }), `password=${value}`]),
  `the file ${OPAQUE} is new`,
  `client_secret="${OPAQUE} and more"`,
  `{"message":"send client_secret=","next":"${OPAQUE}"}`,
  'npm_config_registry and ghp_not_a_token',
  'https://maker@contoso.com:8080/repo and http://localhost:3000/@scope/name',
  'https://user:${password}@host',
  // A port, and what follows it in a list.
  ...['https://localhost:3000,maker@contoso.com', 'https://localhost:3000;maker@contoso.com', '(https://localhost:65535)maker@contoso.com', 'https://a:1,b@c'],
  // A path and a chain of identifiers with no quotes are a file's name and code, each part of which begins with a letter or `_`.
  ...['accessToken', 'access_token', '--clientSecret'].flatMap((name) => ['currentUser.v1Token2Step3', 'currentUser.v1Token2Step3.', 'WebResources/new_v1/Icon2_32x32.png', '_a1B/c2D/e3F.g4H/i5J.k6L7m8']
    .map((value) => (name.startsWith('--') ? `${name} ${value}` : `${name}: ${value}`))),
  '{ accessToken: currentUser.v1Token2Step3, next }',
  'password=txtPwd1.Text',
  'password=min8chars',
  'login failed, password=Synthetic2026! was refused',
  'sig=approved',
];

test('output never carries a token in any spelling: a token known only by its shape is taken out where the grammar of what it is in puts a credential — a JWT, an Authorization header, a connection string\'s secret field, a form\'s secret parameter — and the rest of the text stays', () => {
  const got = withoutBuffer(() => SHAPE_VECTORS.map(([text]) => rule.redactShapes(text)));
  assert.deepEqual(got, SHAPE_VECTORS.map(([, expected]) => expected));
  for (const text of got) for (const secret of [...SHAPED_SECRETS, SHAPED_JWE, 'abc123', 'synthetic-pass', 'syn;thetic', 'syn,thetic', 'dXNlcjpwYXNz']) assert.ok(!text.includes(secret), text);
  assert.deepEqual(SHAPE_VECTORS.map(([text]) => binding.redactShapes(text)), got, 'the binding answers what the rule answers');
});

test('code, prose and a value already taken out have no token shape: each comes back as the very string it was', () => {
  withoutBuffer(() => { for (const text of NOT_SHAPES) for (const form of ['text', 'data', 'stream']) assert.equal(rule.redactShapes(text, form), text, `${form}: ${JSON.stringify(text)}`); });
  assert.equal(rule.redactShapes(42), 42, 'what is not a text is returned as it is');
});

test('URLs in error text carry no query string: the query of every http(s) URL is taken out, a fragment stays, and every character after the URL stays', () => {
  const cases = [
    ['HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/appmodules?$select=name,appmoduleid: not found', 'HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/appmodules: not found'],
    ['Transport failure reaching https://api.bap.microsoft.com/providers/x/environments/y?api-version=2021-04-01: socket hang up', 'Transport failure reaching https://api.bap.microsoft.com/providers/x/environments/y: socket hang up'],
    ['(see https://contoso.blob.core.windows.net/p/solution.zip?sv=2024&sig=abc%2Bdef).', '(see https://contoso.blob.core.windows.net/p/solution.zip).'],
    ['"https://contoso.example/a?b=c"', '"https://contoso.example/a"'],
    ['the apps: HTTP 401 from https://contoso.crm.dynamics.com/api/data/v9.0/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=name&$filter=appmoduleid eq 2222: not a member',
      'the apps: HTTP 401 from https://contoso.crm.dynamics.com/api/data/v9.0/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple(): not a member'],
    ["HTTP 404 from https://contoso.example/apis/x?api-version=1&$filter=environment%20eq%20'1111': not found", 'HTTP 404 from https://contoso.example/apis/x: not found'],
    ["see https://contoso.example/EntityDefinitions(LogicalName='account')?$select=a and 'https://contoso.example/b?c=d'", "see https://contoso.example/EntityDefinitions(LogicalName='account') and 'https://contoso.example/b'"],
    ['Transport failure reaching https://contoso.example/a?$filter=b eq 1.\nthen https://contoso.example/c?d=e.', 'Transport failure reaching https://contoso.example/a.\nthen https://contoso.example/c.'],
    // Nothing after the URL is lost: a closing parenthesis, a note in parentheses, a quote and a comma, a second URL, the next sentence.
    ['(failed: https://contoso.example/a?b=c)', '(failed: https://contoso.example/a)'],
    ['HTTP 500 from https://contoso.example/a?$select=b (after 3 retries).', 'HTTP 500 from https://contoso.example/a (after 3 retries).'],
    ["url: 'https://contoso.example/a?b=c', next", "url: 'https://contoso.example/a', next"],
    ['https://contoso.example/a?$filter=c eq 1 and https://contoso.example/b?d=e', 'https://contoso.example/a and https://contoso.example/b'],
    ['HTTP 404 from https://contoso.example/a?$filter=b eq 1. Then retry.', 'HTTP 404 from https://contoso.example/a. Then retry.'],
    ['https://contoso.example/a?a=b() and more', 'https://contoso.example/a and more'],
    // An OData literal is read whole: a `: ` or a quote inside it is the literal's.
    ["HTTP 404 from https://contoso.example/roles?$filter=name eq 'SQL: Timeout ''Reader''' and statecode eq 0&$select=name: not found", 'HTTP 404 from https://contoso.example/roles: not found'],
    ["HTTP 404 from https://contoso.example/roles?$filter=name eq 'x': the role", 'HTTP 404 from https://contoso.example/roles: the role'],
    // The SDK's text a teardown quotes inside its own parentheses.
    ["(could not read the page manifest 'x' (Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='webresource')?$select=EntitySetName: Could not get a token.) — no page is deleted)",
      "(could not read the page manifest 'x' (Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='webresource'): Could not get a token.) — no page is deleted)"],
    // A fragment names a part of a page and stays; one that carries parameters (an OAuth answer) goes with the query.
    ['see https://learn.microsoft.com/power-apps/x?view=1#permissions.', 'see https://learn.microsoft.com/power-apps/x#permissions.'],
    ['https://contoso.example/a#access_token=abc and http://contoso.example?q=1', 'https://contoso.example/a and http://contoso.example'],
  ];
  const got = withoutBuffer(() => cases.map(([text]) => rule.withoutQueryStrings(text)));
  assert.deepEqual(got, cases.map(([, expected]) => expected));
  for (const text of ['', 'no url here?', 'did you mean https://contoso.example/a?', 'https://contoso.example/a/b', 'Install it from https://aka.ms/azure-cli and run `az login`.',
    'see https://learn.microsoft.com/power-apps/x#permissions', "EntityDefinitions(LogicalName='account')"]) {
    assert.equal(rule.withoutQueryStrings(text), text, JSON.stringify(text));
  }
  assert.equal(binding.withoutQueryStrings(cases[0][0]), cases[0][1], 'the binding answers what the rule answers');
});

test('a URL in error text ends at any Unicode white space — the word after it stays — and a filter of function predicates joined by and / or goes whole', () => {
  const cases = [
    ['HTTP 404 from https://contoso.example/a?v=1\u00a0Retry now.', 'HTTP 404 from https://contoso.example/a\u00a0Retry now.'],
    ['see https://contoso.example/a?v=1\u2003then\u3000retry', 'see https://contoso.example/a\u2003then\u3000retry'],
    ['https://contoso.example/a?v=1\u202fnext\u2028line\ufeffend', 'https://contoso.example/a\u202fnext\u2028line\ufeffend'],
    ['at https://contoso.example/a\u00a0b?c=d', 'at https://contoso.example/a\u00a0b?c=d'],
    ["HTTP 400 from https://contoso.example/accounts?$filter=contains(name,'a') and startswith(name,'b'): bad", 'HTTP 400 from https://contoso.example/accounts: bad'],
    ["https://contoso.example/a?$filter=contains(name,'a') or endswith(name,'c') and statecode eq 0&$select=name next", 'https://contoso.example/a next'],
    ["https://contoso.example/a?$filter=statecode eq 0 and contains(name,'x') then", 'https://contoso.example/a then'],
    ["https://contoso.example/a?$filter=contains(name,'a') and not startswith(name,'b') then", 'https://contoso.example/a then'],
  ];
  const got = withoutBuffer(() => cases.map(([text]) => rule.withoutQueryStrings(text)));
  assert.deepEqual(got, cases.map(([, expected]) => expected));
});

test('a member whose NAME is a credential\'s — the exact names the grammar reads in JSON — is masked whatever its value, in what the tool says about its own work; an empty value and another name stay, and the data a result carries is not read by name', () => {
  const value = { access_token: 'opaque-value-no-shape', nested: { password: 'two words', note: 'plain', sig: '' }, list: [{ client_secret: 'x' }], Password: 'kept', id_token: 42, refresh_token: 'r', client_assertion: 'a' };
  const expected = { access_token: '<token>', nested: { password: '<token>', note: 'plain', sig: '' }, list: [{ client_secret: '<token>' }], Password: 'kept', id_token: '<token>', refresh_token: '<token>', client_assertion: '<token>' };
  assert.equal(JSON.stringify(value, rule.shapeReplacer), JSON.stringify(expected));
  const result = { ...expected, nested: value.nested, list: value.list };
  assert.equal(binding.composedJson(value), JSON.stringify(result));
  assert.equal(binding.composedJson(value, (v, replacer) => JSON.stringify(v, replacer, 2)), JSON.stringify(result, null, 2));
});

test('one bracketed word after a credential\'s name is masked when it can be no name, and every placeholder stays', () => {
  const value = 'Qx7rTb9Lm';
  for (const form of ['text', 'data', 'stream']) {
    assert.equal(rule.redactShapes(`Server=tcp:x;Password=<${value}>;Encrypt=true`, form), 'Server=tcp:x;Password=<token>;Encrypt=true', form);
  }
  assert.equal(rule.redactShapes(`Server=tcp:x;Password="<${value}>";Encrypt=true`), 'Server=tcp:x;Password="<token>";Encrypt=true');
  for (const text of [`the service refused client_secret=<${value}> for this app`, `{"client_secret":"<${value}>"}`]) {
    const shown = rule.redactShapes(text, 'words');
    assert.equal(shown, text.replace(`<${value}>`, '<token>'), 'the brackets go with the value');
    assert.equal(rule.redactShapes(shown, 'words'), shown, 'read twice, changed once');
  }
  for (const word of ['password', 'your-secret-1', 'YOUR_PASSWORD', 'clientSecret2', 'OAuth2ClientSecret', 'guid', 'Pa55wordHere', 'allLettersOnly', 'region2', 'S3', 'token', 'from-key-vault', 'EnvValue1a', 'Office365Admin', 'OAuth2AppId', 'Level3Tier2Admin', 'V2rc1Build', 'Win11x64Image', 'Dynamics365v9Org']) {
    for (const text of [`Server=tcp:x;Password=<${word}>;Encrypt=true`, `Server=tcp:x;Password="<${word}>";Encrypt=true`, `client_secret=<${word}>`]) {
      for (const form of ['text', 'data', 'words', 'log']) assert.equal(rule.redactShapes(text, form), text, `${form}: ${text}`);
    }
  }
});

test('a word with a number at its end in angle brackets is a password, a word of letters and a product\'s name are not', () => {
  assert.equal(rule.redactShapes('refused client_secret=<Hunter2024> here', 'words'), 'refused client_secret=<token> here');
  for (const word of ['correcthorse', 'Office365', 'YourSecret2024', 'clientSecret22']) assert.equal(rule.redactShapes(`client_secret=<${word}>`, 'words'), `client_secret=<${word}>`);
});

// Both plugins hold the same rule (scripts/validate-plugin-copies.js); what a caller parses is checked through each one's own host module.
const HOSTS = ['model-apps', 'pcf'].map((plugin) => [plugin, require(path.join(REPO_ROOT, 'plugins', plugin, 'scripts', 'host', 'output-redaction.js')), require(path.join(REPO_ROOT, 'plugins', plugin, 'engine', 'contract', 'token-shapes.js'))]);
const QUOTES = ['words', 'named', 'log'];
const OWN = ['text', 'data', 'stream'];
const DRAWN = 'q7Rt2LmZ9w';

test('an Authorization header that a service repeats is masked whatever its scheme, its parameters, or the mark a service put over a part of it, and words after the header\'s name stay', () => {
  const masked = [
    ...['Bearer', 'Basic', 'DPoP', 'Kerberos', 'Negotiate', 'SharedKeyLite', 'Digest', 'ApiKey', 'Contoso-HMAC'].map((scheme) => [`Authorization: ${scheme} ${DRAWN}`, `Authorization: ${scheme} <token>`]),
    [`Authorization: ${DRAWN}`, 'Authorization: <token>'],
    [`Proxy-Authorization: Basic ${DRAWN}=`, 'Proxy-Authorization: Basic <token>'],
    [`Authorization: SharedKeyLite contoso:${DRAWN}`, 'Authorization: SharedKeyLite <token>'],
    // Longer than the pattern looks: whole.
    [`Authorization: Kerberos ${DRAWN.repeat(300)}`, 'Authorization: Kerberos <token>'],
    [`Authorization: SharedKey contoso:${DRAWN}`, 'Authorization: SharedKey <token>'],
    ['Authorization: Digest username="maker", realm="contoso", response="6629fae49393a05397450978507c4ef1"', 'Authorization: Digest <token>'],
    [`Authorization: Digest username = "maker", response = "${DRAWN}"`, 'Authorization: Digest <token>'],
    [`Authorization: Bearer <token>${DRAWN}`, 'Authorization: Bearer <token>'],
    [`Authorization: SharedKey <token>:${DRAWN}`, 'Authorization: SharedKey <token>'],
    [`Authorization: Basic ***${DRAWN}`, 'Authorization: Basic <token>'],
  ];
  for (const [text, shown] of masked) {
    for (const form of QUOTES) {
      assert.equal(rule.redactShapes(`refused ${text} here`, form), `refused ${shown} here`, form);
      assert.equal(rule.redactShapes(`refused ${shown} here`, form), `refused ${shown} here`, 'read twice, changed once');
    }
  }
  for (const split of [['Authorization: Digest a=', ', b=', ' c'], ['Authorization: Digest a=b, c=', 'd']]) assert.equal(JSON.parse(rule.redactShapes(JSON.stringify(split), 'log')).length, split.length, 'the quote that ends a string is the JSON\'s');
  for (const text of [
    'Authorization: none', 'Authorization: required', 'Authorization: Pending review', 'Authorization: Kerberos required', 'Authorization: Kerberos User', 'Authorization: DPoP Level3Tier2Admin',
    'Authorization: Read, Write on contoso_item2', 'Authorization: HTTP 403', 'Authorization: Error 0x80040220', 'Authorization: Contoso.Controls.StarRating_1.0.0 failed', 'Authorization: Phase2Review',
    "column 'Authorization': value 'Needs review' is not an option", 'Digest algorithm SHA-256 is not supported', 'Authorization: SharedKey <token>:hello', 'Authorization: Bearer <token>', 'Proxy-Authorization: Basic User',
  ]) for (const form of [...QUOTES, ...OWN]) assert.equal(rule.redactShapes(text, form), text, form);
  for (const text of ['Authorization: Basic is not supported', 'Authorization: Bearer token is missing']) for (const form of QUOTES) assert.equal(rule.redactShapes(text, form), text, form);
});

test('JSON a caller parses stays JSON: a number, a word or a structure after a quoted Authorization or password name is never masked, in text and in bytes', () => {
  const values = ['12345678901234567890123456789012', '-12345678901234567890123456789012345678901234567890', 'true', 'null', '[12345678901234567890123456789012]', '{"a":12345678901234567890123456789012}'];
  for (const [plugin, host, shapes] of HOSTS) {
    const written = [];
    const stream = { write: (chunk) => { written.push(Buffer.from(chunk).toString()); return true; } };
    assert.equal(host.guardShapes(stream), true);
    for (const name of ['Authorization', 'Proxy-Authorization', 'password', 'api_key']) {
      for (const value of values) {
        const json = `{"${name}":${value},"ok":true}`;
        for (const text of [json, json.replace(':', ' : '), JSON.stringify({ said: json }), JSON.stringify({ said: JSON.stringify({ said: json }) })]) {
          for (const form of ['text', 'data', 'stream', 'words', 'log']) assert.equal(shapes.redactShapes(text, form), text, `${plugin} ${form}`);
          written.length = 0;
          stream.write(text);
          stream.write(Buffer.from(text));
          assert.deepEqual(written, [text, text], plugin);
        }
      }
    }
    // A value between quotes is masked there, and the JSON around it stays the JSON it was.
    for (const scheme of ['DPoP ', 'ApiKey ', '']) {
      for (const form of QUOTES) assert.deepEqual(JSON.parse(shapes.redactShapes(JSON.stringify({ Authorization: `${scheme}${DRAWN}`, after: 1 }), form)), { Authorization: `${scheme}<token>`, after: 1 }, form);
    }
  }
});

// The four names a generated value cannot be told from, by what they are made of: they stay by the place they stand in.
const LIKE_DRAWN = ['EUWest1ToUSEast2', 'Win11ProX64Build2', 'OAuth2WebApiV2App', 'DataV1ToDataV2Job'];

test('a maker\'s own name that holds the header\'s name stays in what is copied and parsed, whatever it looks like: the key of --authorize, a row, the spec, a name written in two writes', () => {
  for (const [plugin, host] of HOSTS) {
    for (const name of [...LIKE_DRAWN.flatMap((like) => [`Authorization: ${like}`, `Authorization: Kerberos ${like}`, `Proxy-Authorization: ${like}`, `password: ${like}`]), 'Authorization: Kerberos User', 'Authorization: DPoP required fields', 'Authorization: SharedKeyLite accounts', 'Proxy-Authorization: Basic User', 'Authorization: Digest a=b, c=d']) {
      const key = `--authorize "adopt:rule:demo_task/${name}"`;
      const result = { ok: true, rows: [{ name }], appSpec: { rules: [{ name }] }, notes: [key] };
      assert.deepEqual(JSON.parse(host.composedJson(result)), result, `${plugin} ${name}`);
      const written = [];
      const stream = { write: (chunk) => { written.push(String(chunk)); return true; } };
      host.guardShapes(stream);
      stream.write(key);
      for (const part of ['Authorization: Kerberos re', 'quired']) stream.write(part);
      assert.deepEqual(written, [key, 'Authorization: Kerberos re', 'quired'], plugin);
    }
  }
});

test('the argument of a printed --authorize is changed by no rule that reads a header or a name, in a diagnostic and on stderr too, only for a credential in its issuer\'s format; the words around it are read as ever', () => {
  const said = `password: ${DRAWN}`;
  for (const [plugin, , shapes] of HOSTS) {
    for (const name of [...LIKE_DRAWN.map((like) => `Authorization: ${like}`), 'Authorization: Basic User', 'Bearer OfTheKeys2026Plan', 'client_secret=Rotation2', `password: ${DRAWN}`, 'AccountKey=Overview;Next=1']) {
      for (const flag of [`--authorize "adopt:rule:demo_task/${name}"`, `--authorize 'adopt:rule:demo_task/${name}'`, `--authorize="adopt:rule:demo_task/${name}"`, `--authorize adopt:rule:demo_task/${name.replace(/ /g, '%20')}`]) {
        for (const form of ['text', ...QUOTES]) {
          assert.equal(shapes.redactShapes(`run it again with ${flag} once`, form), `run it again with ${flag} once`, `${plugin} ${form}`);
          const json = JSON.stringify({ reason: `run it again with ${flag} once` });
          assert.equal(shapes.redactShapes(json, form), json, `${plugin} ${form}`);
        }
        for (const form of QUOTES) assert.equal(shapes.redactShapes(`${said}, then ${flag}, ${said}`, form), `password: <token>, then ${flag}, password: <token>`, `${plugin} ${form}`);
      }
    }
    for (const form of ['text', ...QUOTES]) assert.equal(shapes.redactShapes(`--authorize "adopt:rule:demo_task/${SHAPED_JWT}"`, form), '--authorize "adopt:rule:demo_task/<token>"', plugin);
    // A quote that is never closed is no argument.
    assert.equal(shapes.redactShapes(`--authorize "open ${said}`, 'words'), '--authorize "open password: <token>', plugin);
  }
});

test('data and a stream read a header as they always did: after one of seven schemes, and nothing else', () => {
  for (const [plugin, , shapes] of HOSTS) {
    for (const form of ['data', 'stream', 'text']) {
      assert.equal(shapes.redactShapes(`Authorization: Basic ${DRAWN}`, form), 'Authorization: Basic <token>', `${plugin} ${form}`);
      for (const text of [`Authorization: ${DRAWN}`, `Authorization: DPoP ${DRAWN}`, `Proxy-Authorization: Basic ${DRAWN}`, `Authorization: SharedKeyLite contoso:${DRAWN}`, `Authorization: Bearer <token>${DRAWN}`, 'Authorization: Digest a=b, c=d']) assert.equal(shapes.redactShapes(text, form), text, `${plugin} ${form}`);
    }
  }
});

test('after the plain name of a password or an API key most generated values are masked at 16 characters and nearly all at 32', () => {
  // Base64 of a fixed sequence, so the count is the same in every run.
  const value = (i, size) => crypto.createHash('sha256').update(`planted ${i}`).digest('base64').replace(/[+/=]/g, 'a').slice(0, size);
  const masked = (size) => Array.from({ length: 400 }, (_, i) => rule.redactShapes(`password=${value(i, size)}`, 'words')).filter((text) => text === 'password=<token>').length;
  assert.ok(masked(16) > 240, `16 characters: ${masked(16)} of 400`);
  assert.ok(masked(32) > 360, `32 characters: ${masked(32)} of 400`);
});

test('after the plain name of a password or an API key a drawn value is masked, in a service\'s words only, and what a maker says of such a column stays', () => {
  const V = 'q7Rt2LmZ9w';
  for (const text of [`password=${V} was refused`, `password: ${V}`, `Pwd=${V}`, `--password ${V} here`, `{"password":"${V}"}`, `x-api-key: ${V}`, `api_key="${V}"`, 'Ocp-Apim-Subscription-Key: 0f1e2d3c4b5a69788796a5b4c3d2e1f0']) {
    const shown = text.replace(/q7Rt2LmZ9w|[0-9a-f]{32}/, '<token>');
    for (const form of ['words', 'log']) assert.equal(rule.redactShapes(text, form), shown, form);
    assert.equal(rule.redactShapes(shown, 'words'), shown, 'read twice, changed once');
  }
  for (const text of ['password: required', 'field password: Text', '{"format":"password"}', 'password: Phase2Review', 'the column contoso_password is missing', 'password=contoso_item2', 'pwd: /home/maker/projects', 'password: 7f3a1c52-9f0b-4b57-8a2e-0d5f6e7a8b9c', 'apikey: Office365Admin', 'set password=<password> first', 'password = formContext.getAttribute("name")']) {
    for (const form of ['text', 'data', 'words', 'log']) assert.equal(rule.redactShapes(text, form), text, form);
  }
  assert.equal(rule.redactShapes(`password: ${V}`, 'data'), `password: ${V}`, 'a column\'s value in a maker\'s own data');
});

test('a signature of the stated format is masked in a sentence, and any other text after sig= stays', () => {
  const encoded = `${'Ab1+/'.repeat(8)}Xyz=`;
  for (const spelled of [encoded, encoded.replace(/\+/g, '%2B').replace(/\//g, '%2F').replace('=', '%3D')]) {
    for (const form of ['text', 'data', 'stream', 'words', 'log']) assert.equal(rule.redactShapes(`refused sig=${spelled} for this call`, form), 'refused sig=<token> for this call', form);
  }
  for (const text of ['sig=approved', 'if (sig == expected)', `sig=${encoded}more`, `sig=${'a'.repeat(43)}`, `design=${encoded}`]) assert.equal(rule.redactShapes(text, 'words'), text);
});

// A gateway's page or the service's own words repeat the request without its host, in any spelling of the address.
test('a Dataverse request repeated without its host carries no query string either, and a question that is no address stays', () => {
  const cases = [
    ['The requested URL /api/data/v9.2/savedqueries?$select=savedqueryid&$filter=name%20eq%20%27Open%20Projects%27&$top=2 was blocked', 'The requested URL /api/data/v9.2/savedqueries was blocked'],
    ['Refused "savedqueries?$filter=returnedtypecode eq \'contoso_project\' and name eq \'Open: it\'\'s mine\'&$top=2" for you', 'Refused "savedqueries" for you'],
    ['<p>systemforms?%24select=formid&amp;$filter=name eq \'Project Card\'&amp;$top=2</p>', '<p>systemforms</p>'],
    ['GET /api/data/v9.2/contoso_projects?fetchXml=%3Cfetch%3E%3C/fetch%3E: too long.', 'GET /api/data/v9.2/contoso_projects: too long.'],
    ['HTTP 403 from https://contoso.example/api/data/v9.0/roles?$select=name: refused (roles?$select=name&$filter=name eq \'Kitchen\'), see roles?$search=Kitchen.', 'HTTP 403 from https://contoso.example/api/data/v9.0/roles: refused (roles), see roles.'],
    ['GET contacts?fetchXml=<fetch><filter><condition attribute="fullname" operator="eq" value="Anna Kim"/></filter></fetch> was refused', 'GET contacts was refused'],
    ['GET contacts?fetchXml=<fetch><condition value="Anna Kim"/>\nTry later.', 'GET contacts\nTry later.'],
    // White space inside an option before the filter, or inside the filter itself.
    ["Refused: contacts?$select=name&$orderby=name desc&$filter=name eq 'Open Projects' for you", 'Refused: contacts for you'],
    ["Refused: contacts?$select=name, city&amp;$filter=name eq 'Open Projects'", 'Refused: contacts'],
    ["Refused: contacts?$filter=contains(name, 'Open Projects') and not (city eq 'Oslo')", 'Refused: contacts'],
    ["Refused: contacts?$expand=owner($select=name;$filter=name eq 'Open Projects';$orderby=name desc)&$top=2. Try later.", 'Refused: contacts. Try later.'],
    ['HTTP 400 from https://contoso.example/api/data/v9.0/contacts?$orderby=name desc, city&$filter=name eq \'Open Projects\': refused', 'HTTP 400 from https://contoso.example/api/data/v9.0/contacts: refused'],
    ["Refused: contacts?$orderby=name desc and then roles?$filter=name eq 'Kitchen'.", 'Refused: contacts?$orderby=name desc and then roles.'],
  ];
  for (const [text, shown] of cases) assert.equal(rule.withoutQueryStrings(text), shown);
  for (const text of ['Did it work? Set mode=1.', 'a column named $select=x', 'ready ? a=1 : b=2', 'open /home?tab=views', 'Is it a?b=c', 'why? $filter=1', 'what?', '/api/data/v9.2/roles?', 'GET /EntityDefinitions(LogicalName=\'contoso_ticket\')/Attributes?$select=LogicalName,RequiredLevel answered HTTP 500']) assert.equal(rule.withoutQueryStrings(text), text, text);
  const url = 'https://contoso.example/api/data/v9.0/roles?$select=name';
  assert.equal(rule.requestErrorText(Object.assign(new Error(`HTTP 403 from ${url}: refused roles?$select=name`), { url, statusCode: 403 })), 'HTTP 403 from https://contoso.example/api/data/v9.0/roles: refused roles', 'a service\'s own words keep none');
});

test('a URL the tool holds is quoted in a diagnostic without its query, its fragment kept', () => {
  assert.equal(rule.urlWithoutQuery('https://contoso.crm.dynamics.com/api/data/v9.2/appmodules?$select=name'), 'https://contoso.crm.dynamics.com/api/data/v9.2/appmodules');
  assert.equal(rule.urlWithoutQuery('https://contoso.example/a?b=c#section'), 'https://contoso.example/a#section');
  assert.equal(rule.urlWithoutQuery('https://contoso.example/a#section'), 'https://contoso.example/a#section');
  assert.equal(rule.urlWithoutQuery('https://contoso.example/cb?x=1#access_token=abc&state=1'), 'https://contoso.example/cb', 'a fragment that carries parameters goes with the query');
  assert.equal(rule.urlWithoutQuery('https://contoso.example/cb#access_token=abc'), 'https://contoso.example/cb');
  assert.equal(rule.urlWithoutQuery(undefined), undefined);
});

test('an SDK error is quoted with its request URL rebuilt from its own fields, without the query, and the service\'s words read apart', () => {
  const sdkError = (statusCode, url, rest) => Object.assign(new Error(`${statusCode > 0 ? `HTTP ${statusCode} from` : 'Transport failure reaching'} ${url}${rest}`), { statusCode, url });
  const filtered = "https://contoso.crm.dynamics.com/api/data/v9.2/roles?$filter=name eq 'a: b'&$select=roleid";
  // `: ` inside the quoted filter is not where the URL ends: the lead is the error's own, so nothing of the query is left.
  assert.equal(rule.requestErrorText(sdkError(404, filtered, ': Not found')), 'HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/roles: Not found');
  assert.equal(rule.requestErrorText(sdkError(0, 'https://contoso.crm.dynamics.com/api/data/v9.2/$batch?x=1', '. Retry in a minute.')),
    'Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.2/$batch. Retry in a minute.', 'the advice after the URL stays');
  assert.equal(rule.requestErrorText(sdkError(401, filtered, ': see https://aka.ms/x?token=1 and https://learn.microsoft.com/a#permissions')),
    'HTTP 401 from https://contoso.crm.dynamics.com/api/data/v9.2/roles: see https://aka.ms/x and https://learn.microsoft.com/a#permissions');
  const clean = sdkError(404, 'https://contoso.crm.dynamics.com/api/data/v9.2/roles', ': Not found');
  assert.equal(rule.requestErrorText(clean), clean.message);
  assert.equal(rule.requestErrorText(new Error('read failed at https://contoso.example/a?b=1 (twice)')), 'read failed at https://contoso.example/a (twice)', 'any other message: the backstop');
  assert.equal(rule.requestErrorText('thrown https://contoso.example/a?b=1'), 'thrown https://contoso.example/a');
  assert.equal(rule.requestErrorText(42), '42');
  assert.equal(require('../../../../../../plugins/model-apps/engine/support/err-msg.js').errMsg(sdkError(404, filtered, ': Not found')), 'HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/roles: Not found', 'the teardown\'s error text is the same');
});

test('an answer is printed with every declared diagnostic field read for a URL\'s query — the error, each entry of errors and warnings, a fallback\'s message — and its result untouched', () => {
  const failure = 'HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/appmodules?$select=name: not found';
  const plain = 'HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/appmodules: not found';
  const answer = {
    ok: false,
    result: { url: 'https://contoso.crm.dynamics.com/main.aspx?appid=1' },
    error: { code: 'OPERATION_FAILED', message: failure },
    errors: [{ step: 'pages', message: failure }, failure],
    warnings: [failure, { message: failure }],
    fallback: { code: 'X', message: failure },
    connectionsFallback: { code: 'Y', message: failure },
  };
  assert.deepEqual(binding.diagnosticsWithoutQueryStrings(answer), {
    ...answer,
    error: { code: 'OPERATION_FAILED', message: plain },
    errors: [{ step: 'pages', message: plain }, plain],
    warnings: [plain, { message: plain }],
    fallback: { code: 'X', message: plain },
    connectionsFallback: { code: 'Y', message: plain },
  });
  assert.deepEqual(binding.diagnosticsWithoutQueryStrings({ ok: false, error: failure }), { ok: false, error: plain });
  const succeeded = { ok: true, result: { url: 'https://contoso.crm.dynamics.com/main.aspx?appid=1' }, error: null };
  assert.equal(binding.diagnosticsWithoutQueryStrings(succeeded), succeeded, 'an answer whose diagnostics hold no query is the very answer');
});

test('a large output that holds no token shape is read in one pass and comes back as the very string', () => {
  const line = `{"logicalName":"new_field","url":"https://contoso.crm.dynamics.com/main.aspx?appid=00000000-0000-0000-0000-000000000000","note":"bearer of the value"}\n`;
  const large = line.repeat(Math.ceil((4 * 1024 * 1024) / line.length));
  const started = process.hrtime.bigint();
  assert.equal(rule.redactShapes(large), large);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(ms < 2000, `4 MiB took ${ms.toFixed(0)} ms`);
});

// ---- the healthy side: what the repository itself says ----

// Every file of the plugins' references, samples, skills and agents and of the evaluation fixtures that holds text people wrote, and what a key like these names in one.
const HEALTHY_ROOTS = ['plugins/model-apps/references', 'plugins/model-apps/samples', 'plugins/model-apps/skills', 'plugins/model-apps/agents', 'plugins/model-apps/docs', 'plugins/pcf/references', 'plugins/pcf/skills', 'evals/model-apps', 'evals/pcf'];
const TEXT_KEYS = /^(?:.*(?:label|name|title|description|text|formula|expression|help|tooltip|message|purpose|prompt|note|reason|placeholder|value|source|code|content)s?)$/i;
function healthyTexts() {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!['node_modules', 'vendor'].includes(entry.name)) walk(full); } else if (/\.(?:json|md|tsx?|xml|tmpl|txt|ya?ml)$/.test(entry.name)) files.push(full);
    }
  };
  for (const root of HEALTHY_ROOTS) if (fs.existsSync(path.join(REPO_ROOT, root))) walk(path.join(REPO_ROOT, root));
  const said = new Set();
  const strings = (value, key) => {
    if (typeof value === 'string') { if (TEXT_KEYS.test(key)) said.add(value); } else if (value !== null && typeof value === 'object') for (const [name, item] of Object.entries(value)) strings(item, Array.isArray(value) ? key : name);
  };
  const texts = files.map((file) => [path.relative(REPO_ROOT, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')]);
  for (const [name, text] of texts) {
    if (name.endsWith('.json')) { try { strings(JSON.parse(text), ''); } catch { /* a fixture of broken JSON is read as a text above */ } } else for (const line of text.split(/\r?\n/)) said.add(line.trim());
  }
  return { texts, said: [...said] };
}

// 24 characters or more of the alphabet with both cases and three groups of digits, or 32 hexadecimal digits or more; padding aside.
function isOpaque(value) {
  const run = value.replace(/={1,2}$/, '');
  if (/^[0-9a-f]+$/i.test(run) && run.length >= 32) return true;
  return run.length >= 24 && !/[^A-Za-z0-9+/_~.-]/.test(run) && run !== run.toLowerCase() && run !== run.toUpperCase() && run.split(/[^0-9]+/).filter(Boolean).length >= 3;
}

test('no label, description, formula, help text or page source of the repository changes: as it is, and after the name of a credential', () => {
  const { texts, said } = healthyTexts();
  assert.ok(texts.length > 600 && said.length > 10000, `the repository was read: ${texts.length} files, ${said.length} texts`);
  // As they are. A file whose recording holds a planted header, key or credential is read for the names alone: nothing after one of them is masked in it but what was planted.
  const NAME_BEFORE = /(?:client|access|refresh|id)[_-]?(?:secret|assertion|token)["'\\]*\s*[=:]?\s*["'\\]*(?:Bearer )?$/i;
  for (const [name, text] of texts) for (const form of ['text', 'data', 'stream']) {
    for (const [from, to] of rule.shapeSpans(text, form)) {
      const value = text.slice(from, to);
      assert.ok(!NAME_BEFORE.test(text.slice(Math.max(0, from - 40), from)) || isOpaque(value) || /synthetic|fake|test-token/i.test(value), `${name} (${form}): ${text.slice(Math.max(0, from - 40), to)}`);
    }
  }
  // After a name: every text, with none left out. What is masked is an opaque run by the definition, told here in other words than the rule's, or a form's first parameter.
  const changed = [];
  let masked = 0;
  for (const text of said) {
    if (rule.redactShapes(text, 'stream') !== text || rule.redactShapes(text, 'data') !== text) continue;
    for (const made of [`access_token: ${text}`, `client_secret=${text}`, `--clientSecret ${text}`, `{ id_token: '${text}' }`, JSON.stringify({ accessToken: text }), `:_authToken=${text}`]) {
      for (const form of ['data', 'stream']) for (const [from, to] of rule.shapeSpans(made, form)) {
        masked += 1;
        if (!isOpaque(made.slice(from, to)) && !/^client_secret=[^&#\s"'<>\\]+&\w[\w.-]*=/.test(made)) changed.push(`${made.slice(0, 160)} -> ${made.slice(from, to)}`);
      }
    }
  }
  assert.ok(masked > 0, 'the control: a hash among the fixtures is an opaque run');
  assert.deepEqual(changed, []);
});

// A credential in a text that was serialised: every quote around it carries backslashes, more at each depth of JSON inside JSON.
test('a header, a quoted connection-string value and a named member are read between escaped quotes at any depth, and the JSON around them stays the JSON it was', () => {
  const nested = (text, depth) => { let out = text; for (let i = 0; i < depth; i += 1) out = JSON.stringify({ e: out, ok: true }); return out; };
  const innermost = (text, depth) => { let out = text; for (let i = 0; i < depth; i += 1) { const read = JSON.parse(out); assert.deepEqual(Object.keys(read), ['e', 'ok']); out = read.e; } return out; };
  const SHARED = `acct:${'A'.repeat(42)}A=`;
  const every = ['text', 'data', 'stream'];
  const cases = [
    ['{"Authorization":"Basic dXNlcjpwYXNz","x":1}', '{"Authorization":"Basic <token>","x":1}', every],
    ['{"headers":{"authorization" : "Bearer abc123"}}', '{"headers":{"authorization" : "Bearer <token>"}}', every],
    [`Authorization: "SharedKey ${SHARED}" sent`, 'Authorization: "SharedKey <token>" sent', every],
    ['Server=x;Password="se;c""r3t";Encrypt=true', 'Server=x;Password="<token>";Encrypt=true', every],
    ['PWD="s3cr et";Server=y', 'PWD="<token>";Server=y', every],
    ["Server=x;Password='se\"cr\\3t';T=1", "Server=x;Password='<token>';T=1", every],
    ['Server=x;Pwd={se"cr\\3t};T=1', 'Server=x;Pwd={<token>};T=1', every],
    ['{"client_secret":"syn\\"the\\\\tic","n":1}', '{"client_secret":"<token>","n":1}', ['text']],
    ['{"password" : "synthetic\\\\"}', '{"password" : "<token>"}', ['text']],
  ];
  for (const [text, expected, forms] of cases) for (const form of forms) for (let depth = 1; depth <= 6; depth += 1) {
    const out = rule.redactShapes(nested(text, depth), form);
    assert.equal(innermost(out, depth).replace('=<token>}', '={<token>}'), expected, `${form} ${depth}: ${text}`);
    assert.equal(rule.redactShapes(out, form), out, 'a second pass');
  }
  // (An unquoted value may begin at the `{`: that brace goes too.) A quote spelled `\u0022`, and a serialised text as util.inspect prints it.
  for (const [text, expected] of cases.filter(([, , forms]) => forms === every)) {
    const spelled = (value) => JSON.stringify({ e: value }).replaceAll('\\"', '\\u0022');
    if (!/^[^"]*'/.test(text) && !text.includes('{se')) assert.equal(rule.redactShapes(spelled(text), 'stream'), spelled(expected));
  }
  assert.equal(rule.redactShapes("{ body: '{\"e\":\"{\\\\\"Authorization\\\\\":\\\\\"Basic dXNlcjpwYXNz\\\\\"}\"}' }", 'stream'), "{ body: '{\"e\":\"{\\\\\"Authorization\\\\\":\\\\\"Basic <token>\\\\\"}\"}' }");
  // Code, prose and columns, serialised: a string that ends after the name, a sentence, a plain word, a member of another string. Each stays, at every depth.
  for (const text of [
    'const cs = "Server=x;Password=" + pwd + ";";', 'const cs = "Server=x;Password="+pwd+";";', '{"message":"Server=S;Password=","ok":true}', '["a;Password=","b;c"]', 'f("a;Pwd=");g("x;y=1")', '<input title="a;Password="/>',
    'headers: { "Authorization": "Bearer " + token }', '{"Authorization":"Basic auth is required"}', '{ "Authorization": "Bearer token" }', '{"Authorization":"Bearer ${token}"}', '{"Authorization":"Basic <token>"}', '{"label":"Authorization","kind":"Basic"}',
    'Password="${pwd}";Server=y', 'a;Password="";b=1', '{"password_hint":"none"}', '{"columns":{"password":{"type":"string"}}}',
  ]) for (const form of every) for (let depth = 1; depth <= 5; depth += 1) assert.equal(rule.redactShapes(nested(text, depth), form), nested(text, depth), `${form} ${depth}: ${text}`);
  // A member's NAME is read in the tool's own text only: in a write a column a query aliased `sig` is the caller's.
  for (const text of ['{"sig":"approved"}', 'x="a;Pwd=\'"+p+"\'";']) assert.equal(rule.redactShapes(nested(text, 2), 'stream'), nested(text, 2));
});

test('what is masked between plain quotes is masked between escaped ones too - a value that begins with any sign, ends with a backslash or holds an apostrophe or a doubled quote - and the code and JSON between two strings stay', () => {
  const nested = (text, depth) => { let out = text; for (let i = 0; i < depth; i += 1) out = JSON.stringify({ e: out, ok: true }); return out; };
  const opened = (text, depth) => { let out = text; for (let i = 0; i < depth; i += 1) out = JSON.parse(out).e; return out; };
  const same = (text, forms = ['text', 'data', 'stream']) => {
    const plain = rule.redactShapes(text, 'text');
    assert.notEqual(plain, text, `the control: masked as it is: ${text}`);
    for (const form of forms) for (const depth of [1, 2, 3]) assert.equal(opened(rule.redactShapes(nested(text, depth), form), depth).replace('<token>}', '{<token>}').replace('{{', '{'), plain, `${form} ${depth}: ${text}`);
  };
  for (const sign of '!#$%&()*+,-./:;=?@[]^_{|}~`\'\\') for (const value of [`${sign}S3cret!x`, `${sign}Secret 123`, `Secret123${sign}`]) {
    same(`Server=x;Password="${value}";Encrypt=true`);
    same(`Password="${value}";Server=y`);
    if (!'\'{}'.includes(sign)) for (const quoted of [`'${value}'`, `{${value}}`]) same(`Server=x;Password=${quoted};Encrypt=true`);
    same(JSON.stringify({ client_secret: value, n: 1 }), ['text']);
  }
  for (const value of ['!Secret123', '%Secret123', '+Secret123', '.Secret123', 'se""cret', '!se""cret', 'a\\""b', "abc\\'def", "!abc\\'def"]) same(`Server=x;Password="${value}";Encrypt=true`);
  same(JSON.stringify({ client_secret: "abc\\'def" }), ['text']);
  same('\u001b[1mAuthorization: Bearer abc123\u001b[0m');
  same('{"Authorization":"Bearer Secret123!x"}');
  // A string that ends after the name, and what stands between it and the next one; and a placeholder.
  const open = 'a;Password=';
  for (const text of [
    `const cs = "${open}" + pwd + ";b=1";`, `"${open}"+pwd+";b=1"`, `"${open}".concat(pwd,";b=1")`, `"${open}"+pwd;\nlog("x;y=1");`, `$cs = "${open}".$pwd.";b=1";`, `cs = "${open}"&pwd&";b=1"`, `'${open}"'+pwd+'";b=1'`, `\`${open}"\`+pwd+\`";b=1\``,
    `{"m":"${open}","ok":true,"n":";b=1"}`, `{"m":"${open}"}`, `["${open}",";b=1"]`, `["${open}"]\n["b"]`, `f("${open}");g(";b=1")`, `x=="${open}"?y:";b=1"`, `if(x!=="${open}"&&y!=="b")`, `case "${open}": return "b";`, `"${open}"};\nconst z = {"b":1}`,
    `<a t="${open}"/><b t=";b=1"/>`, `<a t="${open}"><b t=";b=1">`, `<a t="${open}" u=";b=1">`, `say "${open}". Then "b".`, `"${open}"|"b"`,
    ...['${pwd}', '$pwd', '$env:PWD', '%PWD%', '!PWD!', ':pwd', '{0}', '{{pwd}}', '[password]', '(password)', '%s', '%(pwd)s', '?', '<pwd>'].map((value) => `${open}"${value}";b=1`),
  ]) for (const form of ['text', 'data', 'stream']) for (const depth of [1, 2, 3]) assert.equal(rule.redactShapes(nested(text, depth), form), nested(text, depth), `${form} ${depth}: ${text}`);
});

test('one table of values between quotes, as they are and at one and two levels of JSON: what is masked as it is is masked at every level, whole, and code between two strings and placeholders stay', () => {
  const nested = (text, depth) => { let out = text; for (let i = 0; i < depth; i += 1) out = JSON.stringify({ msg: out }); return out; };
  // Values, `""` for a quote inside one: Base64 that begins with a sign and is padded, signs at both ends, a doubled quote anywhere, a backslash at the end.
  const base64 = ['+Abc123def4567890+/==', '/dXNlcjpwYXNzMTIz==', '+totVLgQsHRIumxvIXtOgg==', '+jPqQJof+RWRaTINcwIlGA==', '/+8=', '+3kdbWqTz=', `+${'aB3x'.repeat(21)}a==`];
  const signed = ['!Secret123=', '!Sec""ret123=', '+Sec""ret123=', ',Sec""ret123==', '&Secret123==', ';Secret123=', ':S3cret!x,', '?Secret123?', '=Secret123=', '|S3cret!x|', ')Secret123(', '.Secret123.', "'Secret123'", '$ecr3t!x=', '$Secret123=', '/Secret123:',
    '{Secret123=', '[Secret123,', '(Secret123;', '!Sec ret 123=', '/a""', '!""', '%Secret123=', '!Secret123=\\', 'Sec""ret='];
  for (const value of [...base64, ...signed]) for (const [before, after] of [['Server=x;AccountKey="', '";Encrypt=true'], ['Server=x;Password="', '"'], ['Password="', '";Server=y']]) for (const form of ['text', 'data', 'stream']) {
    const masked = `${before}<token>${after}`;
    if (form !== 'stream') assert.equal(rule.redactShapes(`${before}${value}${after}`, form), masked);
    for (const depth of [1, 2]) assert.equal(rule.redactShapes(nested(`${before}${value}${after}`, depth), form), nested(masked, depth), `${form} ${depth}: ${value}`);
  }
  // What stands between a string that ends after the name and the next one; the same signs, and no value.
  const code = ['+pwd+', ' + pwd + ', '+cfg.pwd+', '+cfg.apiKey2Value+', '+getPwd2(userName)+', '+encodeURIComponent(base64Url2Buffer(t))+', '+(a?b:c)+', '+pwd==', '+pwd1+', '+a+b2+', '+x+""+y+', ',', ',true,', ',123,', ',opts.a1,', ':', ';x=', ';var b=', ').concat(', '.concat(x,', '},{',
    '?a:', '&&y==', '||y!==', '==x&&y==', '===x?', '!=', '!==', '><a t=', '/><b t=', ' u=', '.$pwd.', '..pwd..', '&pwd&', '%pwd+', '%(a,b)+', '=>', ',\n  ', ". Then "];
  for (const gap of code) for (const tail of [';b=1"', 'b"']) for (const form of ['text', 'data', 'stream']) for (const depth of [1, 2]) {
    const text = nested(`"a;Password="${gap}"${tail}`, depth);
    assert.equal(rule.redactShapes(text, form), text, `${form} ${depth}: ${gap}`);
  }
  for (const value of ['$pwd', '$Secret123', '${pwd}', '$env:PWD', '%PWD%', '!PWD!', ':pwd', '{0}', '[password]', '(password)', '%s', '?', '<pwd>', '+Secret 123=', ',abc=']) for (const depth of [1, 2]) {
    const text = nested(`Server=x;Password="${value}";Encrypt=true`, depth);
    assert.equal(rule.redactShapes(text, 'stream'), text, `${depth}: ${value}`);
  }
});

test('an angle-led password is masked whole without changing placeholders, markup or comparisons between strings', () => {
  const nested = (text, depth) => {
    let out = JSON.stringify({ msg: text });
    for (let i = 1; i < depth; i += 1) out = JSON.stringify(out);
    return out;
  };
  for (const value of ['<Secret123!', '<Secret123!>', '<your password>suffix', '!Secret123!x', ';Secret123!x', '=Secret123!x', '>Secret123!x', '?Secret123!x']) {
    for (const [before, after] of [['Server=x;Password="', '";Encrypt=true'], ['Server=x;Password="', '"'], ['Password="', '";Server=y']]) {
      const plain = `${before}${value}${after}`;
      const expected = `${before}<token>${after}`;
      for (const form of ['text', 'data', 'stream']) {
        if (form !== 'stream') assert.equal(rule.redactShapes(plain, form), expected, `${form}: ${value}`);
        for (const depth of [1, 2, 3]) assert.equal(rule.redactShapes(nested(plain, depth), form), nested(expected, depth), `${form} depth ${depth}: ${value}`);
      }
    }
  }
  for (const plain of [
    'Server=x;Password="<your password>";Encrypt=true', 'Server=x;Password="<token>";Encrypt=true',
    '<a title="a;Password="><b title=";next">', '"a;Password="<br/>";next"', '<p title="a;Password="></p><b title=";next">',
    'if ("a;Password="<";b=1") ok()', 'if ("a;Password="<=limit && value<";b=1") ok()',
  ]) for (const form of ['text', 'data', 'stream']) for (const depth of [1, 2, 3]) {
    assert.equal(rule.redactShapes(nested(plain, depth), form), nested(plain, depth), `${form} depth ${depth}: ${plain}`);
  }
  assert.equal(rule.redactShapes('Server=x;Password="<your password>";Encrypt=true'), 'Server=x;Password="<your password>";Encrypt=true');
});

test('a text read twice is changed once, in every form: values inside values, unclosed quotes, a shape that another one completes', () => {
  const pieces = ['"Authorization":"Basic ', '\\"Authorization\\":\\"Basic abc1', ';Password=\\"', '\\\\\\"', '\\u0022', '\\"password\\":\\"', 'Pwd=', 'Pwd={', 'Password="', ";Password='", ';', '}', '"', "'", '\\"', '\\', '\n', ' ', ';S=1', 'AccountKey=aaaaaaaaaa', 'Bearer a1b2c3d4e5f6a7b8c9', 'Authorization: Basic abc', '?sig=', '&sig=ab', '&x=1', 'client_secret=', 'client_secret: "', '"access_token":"',
    'refresh_token=', '--clientSecret ', '=', '@', '://u:', 'http://user:pass@host/p', 'a', '<', '<token>', '{', 'eyJhbGciOiJub25lIn0.', SHAPED_JWT, OPAQUE, 'a'.repeat(1030), 'a b;'.repeat(300), 'x}'.repeat(520), 'b"'.repeat(520), ...Object.values(ISSUED)];
  let state = 11;
  const next = (n) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return Math.floor((state / 4294967296) * n); };
  const texts = ['";Pwd={client_secret=refresh_token=\'a1b2c3d4e5"', 'Pwd={x Password="a}";S=1 };T=2', ...Array.from({ length: 10000 }, () => Array.from({ length: 1 + next(9) }, () => pieces[next(pieces.length)]).join(''))];
  for (const text of texts) for (const form of ['text', 'data', 'stream']) {
    const once = rule.redactShapes(text, form);
    if (once !== text) assert.ok(rule.mayHoldShape(text, form), `${form}: looked for in ${JSON.stringify(text)}`);
    assert.equal(rule.redactShapes(once, form), once, `${form}: ${JSON.stringify(text)}`);
  }
});

// Each of these begins what a rule reads, over and over, and never ends as the rule needs it to: a rule that looked at the rest of the text again at every name would
// take minutes on 1 MB. Four times the text may take no more than a few times the time.
test('a text made of the names of passwords and API keys is read in time that grows with the text, in both plugins', () => {
  for (const [plugin, , shapes] of HOSTS) {
    for (const unit of ['password:', 'passwd:', 'pwd:', 'api-key:', 'api_key:', 'apikey:', 'subscription-key:', 'password=<', 'password="', 'pwd=\'a', 'api_key=(', 'api_key=|||', 'authorization:', '--authorize "', '--authorize a']) {
      const timed = (size) => { const text = unit.repeat(Math.ceil(size / unit.length)); return () => measureMs(() => shapes.diagnosticText(text)); };
      timed(1 << 14)();
      const { tSmall, tLarge, ratio } = scalingTimes(timed(1 << 18), timed(1 << 20), { maxRatio: 12, minSmall: 5, maxLarge: 8000 });
      assert.ok(tLarge < 8000 && ratio < 12, `${plugin} ${unit}: 256 KB took ${tSmall.toFixed(0)} ms, 1 MB ${tLarge.toFixed(0)} ms`);
    }
  }
});

test('1 MB of near misses of a name and its value, a password and a signature is read in time that grows with the text', () => {
  const units = ['access_token=', 'access_token   =   ', 'client_secret=aB1x2y3', '--clientSecret ', 'password=abcdefgh ', 'Pwd=a ', 'Pwd={a ', ';Pwd={', ';Password={a ', 'AccountKey=abcdefgh( ', "Pwd='a Pwd=\"b ", '&sig=a ', '://a:', '://:', 'aB1', 'aaa8Q~', 'npm_', 'JQQJ9', 'ghs_1_eyJaaaaaaaa.a',
    '\\', '"', '\\"', '\\\\\\"', 'Authorization\\\\\\"', '\\"Authorization\\":\\"Basic a', ';Password=\\"a', ';Password=\\"a\\\\\\"', ';Password=\\"+a\\"\\"', ';Password=\\"+a;Pwd=', '\\"password\\":\\"a', '\\u0022password\\u0022:\\u0022a', ';Pwd={a\\\\', ";Pwd='a\\\"b", 'client_secret=\\\\"',
    ';Password=\\"<', ';Password=\\"<your password>\\";x=1',
    `;Password=${'\\'.repeat(1023)}"a`, Array.from({ length: 200 }, (_, i) => `;Password=${'\\'.repeat(i + 1)}"a`).join('')];
  const of = (unit, size) => unit.repeat(Math.ceil(size / unit.length));
  for (const form of ['text', 'stream']) for (const unit of units) {
    rule.shapeSpans(of(unit, 1 << 14), form);
    const [small, large] = [of(unit, 1 << 18), of(unit, 1 << 20)];
    const timed = (text) => measureMs(() => rule.shapeSpans(text, form));
    const { tSmall, tLarge, ratio } = scalingTimes(() => timed(small), () => timed(large), { maxRatio: 12, minSmall: 5, maxLarge: 8000 });
    assert.ok(tLarge < 8000 && ratio < 12, `${form} ${JSON.stringify(unit)}: 256 KB took ${tSmall.toFixed(0)} ms, 1 MB ${tLarge.toFixed(0)} ms`);
  }
});

test('the query of URLs is read in one pass: text dense with URLs and no query, or with quotes that open nothing, takes time that grows with its size', () => {
  const timed = (text) => {
    let out;
    const ms = measureMs(() => { out = rule.withoutQueryStrings(text); });
    if (!text.includes('?')) assert.equal(out, text);
    return ms;
  };
  const dense = (n) => 'https://contoso.example/a/b '.repeat(n);
  const quoted = (n) => `https://contoso.example/a?$filter=${"x eq 'a ".repeat(n)}`;
  for (const make of [dense, quoted]) {
    timed(make(1000));
    const [small, large] = [make(40000), make(160000)];
    const { tLarge, ratio } = scalingTimes(() => timed(small), () => timed(large), { maxRatio: 16, minSmall: 0.5, maxLarge: 2000 });
    assert.ok(tLarge < 2000, `${make.name}: ${tLarge.toFixed(0)} ms`);
    assert.ok(ratio < 16, `${make.name}: 4× the text took ${ratio.toFixed(1)}× the time`);
  }
});
