'use strict'; // @test area=hosts layer=unit kind=behaviour
// The pure rule of host/output-redaction.js (engine/contract/output-redaction.js, token-spellings.js and token-bytes.js) against its Node binding: the rule reads and masks with no
// Node built-in and no Buffer — it is run here with the global Buffer taken away — and answers what the binding answered before the split:
// the same spellings, the same text, the same masked bytes. The binding still hands bytes back as a Buffer (or the very bytes when none
// were masked), which is what every writer it guards has always been given.

const test = require('node:test');
const assert = require('node:assert/strict');

const rule = { ...require('../../../../../plugins/model-apps/engine/contract/output-redaction.js'), ...require('../../../../../plugins/model-apps/engine/contract/token-bytes.js') };
const binding = require('../../../../../plugins/model-apps/scripts/host/output-redaction.js');
const { TOKEN, SHAPED_JWT, SHAPED_OPAQUE, SHAPED_KEY, SHAPED_SECRETS, STORAGE_SIGNATURE } = require('./helpers/synthetic-token.js');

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
  // A name and its value in a sentence: each OAuth name, with white space around `=` or `:`, in each quoting, and the rest of the sentence kept.
  ...['client_secret', 'client_assertion', 'access_token', 'refresh_token', 'id_token'].flatMap((name) => [
    [`AADSTS7000215: ${name}=synthetic-named-1 is not valid.`, `AADSTS7000215: ${name}=<token> is not valid.`],
    [`sent (${name} = synthetic-named-1), then stopped`, `sent (${name} = <token>), then stopped`],
    [`sent ${name} : "synthetic-named-1 and more", then stopped`, `sent ${name} : "<token>", then stopped`],
    [`{ ${name}: 'synthetic-named-1' }`, `{ ${name}: '<token>' }`],
  ]),
  ['client_secret=synthetic-named-1,client_id=7; retry', 'client_secret=<token>,client_id=7; retry'],
  ['client_secret=synthetic-named-1,and-2 was refused', 'client_secret=<token> was refused'],
  ['client_secret=notasecret', 'client_secret=<token>'],
  ["'access_token': 'synthetic-named-1'", "'access_token': '<token>'"],
  ['access_token=Bearer synthetic-named-1 was refused', 'access_token=Bearer <token> was refused'],
  ['access_token: Bearer synthetic1 was refused', 'access_token: Bearer <token> was refused'],
  ['client_secret="synthetic\\"named-1" was refused', 'client_secret="<token>" was refused'],
  ['client_secret="synthetic-named-1', 'client_secret="<token>'],
  ['{"message":"line\\nclient_secret=synthetic-named-1\\nnext"}', '{"message":"line\\nclient_secret=<token>\\nnext"}'],
  ['{"message":"sent client_secret=\\"synthetic-named-1 x\\" twice"}', '{"message":"sent client_secret=\\"<token>\\" twice"}'],
  ['{"message":"sent \\u0027client_secret=synthetic-named-1\\u0027 twice"}', '{"message":"sent \\u0027client_secret=<token>\\u0027 twice"}'],
  // A password right after its name, and a signature that is the Base64 of 32 bytes, plain and percent-encoded.
  ['login failed, password=synthetic-named-1! was refused', 'login failed, password=<token> was refused'],
  ['login failed, Password="synthetic-named-1&x"; retry', 'login failed, Password="<token>"; retry'],
  [`the link said sig=${STORAGE_SIGNATURE}, refused`, 'the link said sig=<token>, refused'],
  [`the link said sig=${encodeURIComponent(STORAGE_SIGNATURE)} and ended`, 'the link said sig=<token> and ended'],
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
  // A placeholder, a call, a member, a word that says there is no value or what kind it is, a sentence, another name: after an OAuth name.
  'client_secret=<your secret>',
  'client_secret=${secret}',
  'client_secret={client_secret}',
  'client_secret=YOUR_CLIENT_SECRET',
  'client_secret=%CLIENT_SECRET%',
  'client_secret=$env:CLIENT_SECRET',
  'client_secret=********',
  'client_secret=undefined',
  'const access_token = await signIn2();',
  'access_token=session.tokens.access;',
  "'client_secret=' + value1 + '&scope=x'",
  '"client_secret=".concat(value1)',
  'if (access_token == expected1) ok();',
  'access_token: Text(4000)',
  'id_token: must be provided',
  'access_token: Bearer token required',
  'The columns are access_token, refresh_token and id_token.',
  'contoso_access_token=abc12345',
  '{"message":"send client_secret=","next":"abc12345"}',
  // `password` and `sig` are words: code, prose, placeholders, short values and values with no digit stay.
  'password=getSetting1()',
  'password=form.password1',
  'password = field12345',
  'password: at least 8 characters',
  'password=<your password 1>',
  'password="must have 8 characters"',
  'password=abc1234',
  'password=correcthorse',
  'sig=approved',
  'sig=verify_hmac_sha256_of_the_request_body_text_1()',
];

test('output never carries a token in any spelling: a token known only by its shape is taken out where the grammar of what it is in puts a credential — a JWT, an Authorization header, a connection string\'s secret field, a form\'s secret parameter — and the rest of the text stays', () => {
  const got = withoutBuffer(() => SHAPE_VECTORS.map(([text]) => rule.redactShapes(text)));
  assert.deepEqual(got, SHAPE_VECTORS.map(([, expected]) => expected));
  for (const text of got) for (const secret of [...SHAPED_SECRETS, SHAPED_JWE, 'abc123', 'synthetic-pass', 'syn;thetic', 'syn,thetic', 'dXNlcjpwYXNz']) assert.ok(!text.includes(secret), text);
  assert.deepEqual(SHAPE_VECTORS.map(([text]) => binding.redactShapes(text)), got, 'the binding answers what the rule answers');
});

test('code, prose and a value already taken out have no token shape: each comes back as the very string it was', () => {
  withoutBuffer(() => { for (const text of NOT_SHAPES) assert.equal(rule.redactShapes(text), text, JSON.stringify(text)); });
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
  assert.equal(require('../../../../../plugins/model-apps/engine/support/err-msg.js').errMsg(sdkError(404, filtered, ': Not found')), 'HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.2/roles: Not found', 'the teardown\'s error text is the same');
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

// Each of these begins what a rule reads, over and over, and never ends as the rule needs it to: a rule that looked at the rest of the text again at every name would
// take minutes on 1 MB. Four times the text may take no more than a few times the time.
test('1 MB of near misses of a name and its value, a password and a signature is read in time that grows with the text', () => {
  const units = ['access_token=', 'access_token   =   ', 'access_token: must be ', 'client_secret=undefined ', 'client_secret=a.b ', 'client_secret=\\"', 'client_secret="', "client_secret='\\", 'id_token=your-', 'password=', 'password=abcdefgh ',
    'password=abcdefg1( ', 'Password=a ', 'Password={a ', ';Password={', 'AccountKey=abcdefgh( ', 'sig=', `sig=${'A'.repeat(42)} `];
  const timed = (text, form) => {
    const started = process.hrtime.bigint();
    rule.shapeSpans(text, form);
    return Number(process.hrtime.bigint() - started) / 1e6;
  };
  const of = (unit, size) => unit.repeat(Math.ceil(size / unit.length));
  for (const form of ['text', 'stream']) for (const unit of units) {
    timed(of(unit, 1 << 14), form);
    const small = Math.max(timed(of(unit, 1 << 18), form), 5);
    const large = timed(of(unit, 1 << 20), form);
    assert.ok(large < 8000 && large / small < 12, `${form} ${JSON.stringify(unit)}: 256 KB took ${small.toFixed(0)} ms, 1 MB ${large.toFixed(0)} ms`);
  }
});

test('the query of URLs is read in one pass: text dense with URLs and no query, or with quotes that open nothing, takes time that grows with its size', () => {
  const timed = (text) => {
    const started = process.hrtime.bigint();
    const out = rule.withoutQueryStrings(text);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    if (!text.includes('?')) assert.equal(out, text);
    return ms;
  };
  const dense = (n) => 'https://contoso.example/a/b '.repeat(n);
  const quoted = (n) => `https://contoso.example/a?$filter=${"x eq 'a ".repeat(n)}`;
  for (const make of [dense, quoted]) {
    timed(make(1000));
    const small = Math.max(timed(make(40000)), 0.5);
    const large = timed(make(160000));
    assert.ok(large < 2000, `${make.name}: ${large.toFixed(0)} ms`);
    assert.ok(large / small < 16, `${make.name}: 4× the text took ${(large / small).toFixed(1)}× the time`);
  }
});
