'use strict';
// Credentials for a test to plant in what a service, a proxy, `pac` or a build log says, so that the test can read what a pcf command
// printed of them. None is a credential: each value is the base64 of a sentence that says so, made here when the file loads (no file
// holds one), in the length and alphabet its kind has —
//   an Azure Storage account key     64 bytes, 88 base64 characters ending `==`
//   a shared access key, a SAS `sig` 32 bytes, 44 base64 characters ending `=` (the `sig` percent-encoded, as it is in a query)
//   a JWT                            three base64url parts, the first a JSON header
// — because the rules under test know a credential by its name and by what its value is made of, never by its content. Each sentence
// begins with a code of its own, so no two values begin alike and a piece of one is never taken for a piece of another.
//
// What pcf-inventory.js, verify-pcf.js and pcf-push.js withhold (lib/pcf-credentials.js):
//   A   a value held as STRUCTURE under a credential's name                    PARAMETERS, MEMBERS
//   B1  in a text, what the shared shape grammar reads                         rows with `rule: 'B1'`
//   B2  in a text, the value after `AccountKey=`, `SharedAccessKey=`, `sig=`   rows with `rule: 'B2'`
// and nothing else. The tables, and what a row of each is for:
//   KINDS       the kinds of credential the unit was written for, a line each. A kind the rules read is withheld (`shown` is not
//               the line); a kind they do not is printed, and says which reader it would take (`needs`).
//   FORMS       more spellings that are withheld, each with exactly what is printed in its place.
//   LIMITS_AND_SHARED_KEY  limits and contiguous SharedKey values tested together in their original order.
//   ORDINARY    texts that hold no credential, many of which only look like one: printed byte for byte.
//   COLLISIONS  texts that hold no credential and are changed all the same. The guidance lists these too.
// `shown` is what pcf-inventory.js and verify-pcf.js print of a row (the row itself when it has none). pcf-push.js prints what it
// always printed of a text, with rule B2 and rule A applied last: `pushed` on a row of KINDS says what that is in a log line.
const planted = (sentence, bytes) => {
  const value = Buffer.from(sentence.padEnd(bytes, '.'));
  if (value.length !== bytes) throw new Error(`the sentence does not fit ${bytes} bytes: ${sentence}`);
  return value.toString('base64');
};
const encoded = encodeURIComponent;

const ACCOUNT_KEY = [1, 2, 3, 4, 5].map((n) => planted(`k${n}: a planted storage account key, not a real one`, 64));
const SHARED_KEY = [1, 2].map((n) => planted(`s${n}: planted, not a real key`, 32));
const SIGNATURE = [1, 2, 3].map((n) => planted(`g${n}: planted, not a real sig`, 32));
const JWT_PARTS = [
  Buffer.from('{"alg":"none"}').toString('base64url'),
  Buffer.from('{"sub":"planted jwt, not a credential"}').toString('base64url'),
  Buffer.from('planted jwt signature, not a credential').toString('base64url'),
];
const BEARER = Buffer.from('planted bearer value, not a credential').toString('base64url');
const BASIC = Buffer.from('maker:planted basic password, not a credential').toString('base64');
const CLIENT_SECRET = Buffer.from('planted client secret, not a credential').toString('base64url');

// The readers a printed row would take. None is written here: each needs a tokenizer, which belongs in the shared grammar.
const NEEDS = {
  label: 'a reader of the value after a label and `:` or `=` — where the value begins and ends there is the reader\'s to say',
  member: 'a reader of a quoted member written inside a text (`"name": "value"`), to its closing quote',
  name: 'a reader of other names than `AccountKey`, `SharedAccessKey` and `sig`, with the vocabulary of rule A',
  word: 'nothing should: a value that could be a word or an identifier is left, whatever its name says',
  query: 'a reader of a URL\'s query: its parameters, with their names decoded',
  scheme: 'nothing should: a word after a scheme no list names is a word',
  sharedKey: 'a reader that follows a signature separated from `SharedKey <account>:` by an escape',
  line: 'a reader that follows a value onto the next line',
  argument: 'a reader of a command line\'s arguments',
  opaque: 'nothing can: the name says nothing and the value has no shape of its own',
  marker: 'a reader that takes what stands against a marker for more of the same value',
  push: 'the shared grammar in place of a push\'s own pattern for the header, which takes the scheme\'s name for the value',
};

// ---- KINDS ------------------------------------------------------------------------------------------------------------------------------
const KINDS = [
  {
    id: 'a storage account key in a connection string',
    line: `DefaultEndpointsProtocol=https;AccountName=contosostore;AccountKey=${ACCOUNT_KEY[0]};EndpointSuffix=core.windows.net`,
    secrets: [ACCOUNT_KEY[0]],
    rule: 'B1',
    shown: 'DefaultEndpointsProtocol=https;AccountName=contosostore;AccountKey=<redacted>;EndpointSuffix=core.windows.net',
    // (In a push's result the shared rule's own marker stands there: the printer every other command prints through writes `<token>`.)
    pushed: 'DefaultEndpointsProtocol=https;AccountName=contosostore;AccountKey=<token>;EndpointSuffix=core.windows.net',
  },
  {
    id: 'a storage account key after a colon',
    line: `storage AccountKey: ${ACCOUNT_KEY[1]}`,
    secrets: [ACCOUNT_KEY[1]],
    needs: NEEDS.label,
  },
  {
    id: 'a storage account key as a quoted member',
    line: `{"accountName":"contosostore","accountKey":"${ACCOUNT_KEY[2]}"}`,
    secrets: [ACCOUNT_KEY[2]],
    needs: NEEDS.member,
  },
  {
    id: 'a storage account key in an environment variable',
    line: `AZURE_STORAGE_ACCOUNT_KEY=${ACCOUNT_KEY[3]}`,
    secrets: [ACCOUNT_KEY[3]],
    needs: NEEDS.name,
  },
  {
    id: 'a storage account key as a command-line argument',
    line: `az storage blob upload --account-name contosostore --account-key=${ACCOUNT_KEY[4]} --name control.zip`,
    secrets: [ACCOUNT_KEY[4]],
    needs: NEEDS.name,
  },
  {
    id: 'a shared access key in a connection string',
    line: `Endpoint=sb://contoso.servicebus.windows.net/;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=${SHARED_KEY[0]}`,
    secrets: [SHARED_KEY[0]],
    rule: 'B1',
    shown: 'Endpoint=sb://contoso.servicebus.windows.net/;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=<redacted>',
    pushed: 'Endpoint=sb://contoso.servicebus.windows.net/;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=<token>',
  },
  {
    id: 'a shared access key as a quoted member',
    line: `"keyName": "RootManageSharedAccessKey", "sharedAccessKey": "${SHARED_KEY[1]}"`,
    secrets: [SHARED_KEY[1]],
    needs: NEEDS.member,
  },
  {
    id: 'a shared access signature in a URL',
    line: `GET https://contosostore.blob.core.windows.net/drop/control.zip?sv=2024-11-04&sr=b&sp=r&sig=${encoded(SIGNATURE[0])} was refused`,
    secrets: [SIGNATURE[0], encoded(SIGNATURE[0])],
    rule: 'B1',
    shown: 'GET https://contosostore.blob.core.windows.net/drop/control.zip?sv=2024-11-04&sr=b&sp=r&sig=<redacted> was refused',
    // A push cuts a URL to its host, as it always did.
    pushed: 'GET https://contosostore.blob.core.windows.net/… was refused',
  },
  {
    id: 'a shared access signature token',
    line: `SharedAccessSignature sr=contoso.servicebus.windows.net&sig=${encoded(SIGNATURE[1])}&se=1893456000&skn=RootManageSharedAccessKey`,
    secrets: [SIGNATURE[1], encoded(SIGNATURE[1])],
    rule: 'B1',
    shown: 'SharedAccessSignature sr=contoso.servicebus.windows.net&sig=<redacted>&se=1893456000&skn=RootManageSharedAccessKey',
    pushed: 'SharedAccessSignature sr=contoso.servicebus.windows.net&sig=<redacted>&se=1893456000&skn=RootManageSharedAccessKey',
  },
  {
    id: 'a shared access signature in a connection string',
    line: `BlobEndpoint=https://contosostore.blob.core.windows.net/;SharedAccessSignature=sv=2024-11-04&ss=b&srt=sco&sp=rl&sig=${encoded(SIGNATURE[2])}`,
    secrets: [SIGNATURE[2], encoded(SIGNATURE[2])],
    rule: 'B1',
    shown: 'BlobEndpoint=https://contosostore.blob.core.windows.net/;SharedAccessSignature=<redacted>',
    // (A push's pattern for `sig=` and then the shared rule's reading of the member: two markers, as it always printed.)
    pushed: 'BlobEndpoint=https://contosostore.blob.core.windows.net/…;SharedAccessSignature=<token><redacted>',
  },
  {
    id: 'a JWT this process did not obtain',
    line: `the gateway refused ${JWT_PARTS.join('.')} for this call`,
    secrets: [JWT_PARTS.join('.'), JWT_PARTS[1], JWT_PARTS[2]],
    rule: 'B1',
    shown: 'the gateway refused <redacted-jwt> for this call',
    pushed: 'the gateway refused <redacted-jwt> for this call',
  },
  {
    id: 'a Bearer value',
    line: `Authorization: Bearer ${BEARER}`,
    secrets: [BEARER],
    rule: 'B1',
    shown: 'Authorization: Bearer <redacted>',
    pushed: 'Authorization: Bearer <redacted>',
  },
  {
    id: 'Basic credentials',
    line: `Authorization: Basic ${BASIC}`,
    secrets: [BASIC],
    rule: 'B1',
    shown: 'Authorization: Basic <redacted>',
    // STATED LIMIT of a push: its own pattern for the header withholds the word after it — the scheme's name — and prints the
    // credentials, as it always did.
    pushed: `authorization: <redacted> ${BASIC}`,
    pushNeeds: NEEDS.push,
  },
  {
    id: 'a client secret',
    line: `client_secret=${CLIENT_SECRET}`,
    secrets: [CLIENT_SECRET],
    rule: 'B1',
    shown: 'client_secret=<redacted>',
    pushed: 'client_secret=<redacted>',
  },
];

// A key typed into the form designer as a control's STATIC parameter: a value on its own, with nothing but the parameter's name to
// say what it is. `credential` says whether that name does.
const PARAMETERS = [
  { name: 'apiKey', credential: true },
  { name: 'Subscription_Key', credential: true },
  { name: 'sasToken', credential: true },
  { name: 'clientSecret', credential: true },
  { name: 'storageconnectionstring', credential: true },
  { name: 'keyboardShortcut', credential: false },
].map((parameter, at) => ({
  ...parameter,
  id: `a static parameter named ${parameter.name}`,
  value: parameter.credential ? planted(`p${at + 1}: a planted key in a static parameter, not real`, 64) : 'Ctrl+K',
})).map((parameter) => ({ ...parameter, secrets: parameter.credential ? [parameter.value] : [] }));

// ---- FORMS: more spellings that are withheld ---------------------------------------------------------------------------------------------
//
// A text a service or a tool writes, the planted value in it, and exactly what is printed in its place — the value's characters
// replaced by the marker and every other character, quotes and delimiters included, as it was.
const urlSafe = (secret) => secret.replace(/\+/g, '-').replace(/\//g, '_');
const form = (id, code, rule, write, shown) => {
  const secret = planted(`f${code}: planted, not a real key`, 32);
  const line = write(secret);
  return { id, rule, line, secrets: [secret, encoded(secret), urlSafe(secret)].filter((spelling, at, all) => line.includes(spelling) && all.indexOf(spelling) === at), shown };
};
const sharedKeyForm = (id, code, before, after) => {
  const label = Buffer.from(`l${code}: planted, not a real key`.padEnd(30, '.'));
  const signature = Buffer.concat([label, Buffer.from([0xfb, 0xff])]).toString('base64');
  return { id, rule: 'B1', line: `${before}contoso:${signature}${after}`, secrets: [signature], shown: `${before}<redacted>${after}` };
};
const FORMS = [
  form('a quoted connection-string field', 10, 'B1', (s) => `AccountName=contoso;AccountKey="c2Vj;${s}";EndpointSuffix=core.windows.net`, 'AccountName=contoso;AccountKey="<redacted>";EndpointSuffix=core.windows.net'),
  form('a signature in a list of parameters after a label', 15, 'B1', (s) => `Shared Access Signature: sv=2024-11-04&ss=b&sig=${encoded(s)}`, 'Shared Access Signature: sv=2024-11-04&ss=b&sig=<redacted>'),
  form('a quoted Bearer header', 31, 'B1', (s) => `Authorization: "Bearer ${s}"`, 'Authorization: "Bearer <redacted>"'),
  form('a quoted connection string that holds a URL with a signature', 27, 'B1', (s) => `connectionString="https://contosostore.blob.core.windows.net/drop?sv=2024-11-04&sig=${encoded(s)}"`,
    'connectionString="https://contosostore.blob.core.windows.net/drop?sv=2024-11-04&sig=<redacted>"'),
  form('an account key outside a connection string', 50, 'B1', (s) => `The emulator answered AccountKey=${s} for the account.`, 'The emulator answered AccountKey=<redacted> for the account.'),
  form('a shared access key in brackets, its name in capitals', 51, 'B1', (s) => `(SHAREDACCESSKEY=${s})`, '(SHAREDACCESSKEY=<redacted>)'),
  form('credentials named in a sentence', 55, 'B1', (s) => `refused: access_token = ${s}, refresh_token: "${s}" and --clientSecret ${s}.`,
    'refused: access_token = <redacted>, refresh_token: "<redacted>" and --clientSecret <redacted>.'),
  // The grammar reads `sig` in lower case only: these are rule B2's.
  form('a signature whose name is in capitals', 52, 'B2', (s) => `GET /drop/control.zip?sv=2024-11-04&SIG=${encoded(s)}&se=2030-01-01 was refused`, 'GET /drop/control.zip?sv=2024-11-04&SIG=<redacted>&se=2030-01-01 was refused'),
  form('a signature right after the question mark, its name capitalised', 53, 'B2', (s) => `https://contosostore.blob.core.windows.net/drop/a.zip?Sig=${encoded(s)}#section-2`, 'https://contosostore.blob.core.windows.net/drop/a.zip?Sig=<redacted>#section-2'),
  form('a signature in the URL-safe alphabet, with its padding', 54, 'B2', (s) => `the link ended &SiG=${urlSafe(s)} and was refused`, 'the link ended &SiG=<redacted> and was refused'),
];

// ---- ORDINARY: texts that hold no credential ---------------------------------------------------------------------------------------------
//
// Each is printed character for character by pcf-inventory.js and verify-pcf.js, and by pcf-push.js exactly as it always printed it.
// B1 in what says why something failed (`named`): the value a text assigns to the name of an OAuth credential, whatever it looks like, and a drawn value under the plain name of a password or an API key. In a row of data each is printed as it stands.
const NAMED_VALUES = [
  ['The service refused client_secret=hunter2 for this app', 'The service refused client_secret=<redacted> for this app'],
  ['client_assertion: abc123', 'client_assertion: <redacted>'],
  ['refresh_token = Sample9', 'refresh_token = <redacted>'],
  ['client_secret\u00a0=\u00a0Sample9', 'client_secret\u00a0=\u00a0<redacted>'],
  ['client_secret=notasecret', 'client_secret=<redacted>'],
  ['\x1b[31mclient_secret=hunter2\x1b[0m', '\x1b[31mclient_secret=<redacted>\x1b[0m'],
  ['client_secret=[MySecret99 was refused', 'client_secret=<redacted> was refused'],
  ["{'client_secret':'abc123'}", "{'client_secret':'<redacted>'}"],
  ['{"clientSecret": "changeme"}', '{"clientSecret": "<redacted>"}'],
  ['{"clientSecret": "a\'planted8"}', '{"clientSecret": "<redacted>"}'],
  // Under the plain name of a password or a key only a drawn value: `password: hunter2` and `pwd=Xy_9` are limits below.
  ['api_key: q7Rt2LmZ9w_x', 'api_key: <redacted>'],
  ['Endpoint=sb://contoso.servicebus.windows.net/;ApiKey=q7Rt2LmZ9wKd;Version=1.0', 'Endpoint=sb://contoso.servicebus.windows.net/;ApiKey=<redacted>;Version=1.0'],
  ['GET /api/controls?subscription-key=q7Rt2LmZ9wKd&user=maker', 'GET /api/controls?subscription-key=<redacted>&user=maker'],
  // A header's list of parameters, and what is left of a value a service masked in part: a row can be a maker's own text.
  ['Authorization: Digest username="maker", response="q7Rt2LmZ9w"', 'Authorization: Digest <redacted>'],
  ['Authorization: Digest username = "maker", response = "q7Rt2LmZ9w"', 'Authorization: Digest <redacted>'],
  ['Authorization: Bearer <token>q7Rt2LmZ9w', 'Authorization: Bearer <redacted>'],
].map(([line, shown]) => ({ line, shown }));
const ORDINARY = [
  'password: must be provided',
  'password: required',
  'Password: Missing',
  'Password: must be at least 8 characters long',
  'Authorization: Access is denied. Bearer token required.',
  'Missing authorization: prvReadCustomControl',
  'The bearer authentication header is missing',
  'XML namespace sig:element in schema',
  '{"sig": "approved"}',
  'Password="";Server=tcp:contoso',
  'Missing password:\nPlease configure the control.',
  'Header Authorization:\nRetry with a valid sign-in.',
  'const password = getSetting();',
  'password=getSetting()',
  '"Server=tcp:contoso;Password=" + pwd + ";"',
  'expected key=value pairs; error code=0x80040217; exit code=1; token expired at 2030-01-01T00:00:00Z; signature mismatch',
  'SharedAccessKeyName=RootManageSharedAccessKey',
  'primaryKeyColumn=accountid; tokenCount=3; keyboardShortcut=Ctrl+K; sortKey: createdon',
  // A sentence after a label, a status after a header, a sentinel, a path, a manifest's own attributes, keys and tokens that are not
  // secrets.
  'Password: 128 characters allowed',
  'Password: REQUIRED',
  'Password: non-empty string expected',
  'client_secret=undefined',
  'Authorization: HTTP 403',
  'Authorization: "Access is denied."',
  'Authorization: Code 401 Unauthorized',
  'Authorization: Error 0x80040220',
  'Authorization: Missing',
  'Authorization: Kerberos required',
  // A scheme and nothing after it but spaces.
  'Authorization: Basic   ',
  'Bearer 401 unauthorized',
  'Expected token: EOF',
  'Expected token: EOF at line 4',
  'Current pwd: /home/maker/project',
  'Current pwd: /home/maker/project (clean)',
  'Error key: PCF_001',
  'ControlManifest.Input.xml(2,10): error: <control display-name-key="StarRating" description-key="StarRating_Desc" />',
  'display-name-key: Rating_Title',
  'display-name-key=starrating; cache_key=controls; cancellation_token=none; publicKey=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A; continuationToken: page-2',
  // After a credential's label: a file's name, a control's name and version, a date, an id, a hash, a path.
  'Unexpected token: ControlManifest.Input.2025.xml was not found',
  'AccountKey: 1234567890123456789.txt was changed',
  'Authorization: Contoso.Controls.StarRating_1.0.0 failed',
  'Authorization: ControlManifest.v2.Input.xml is invalid',
  'Password: file_2026-12-07_backup.txt is missing',
  'Certificate password: my-cert-2026-12-07.pfx was not found',
  'token: f9a8a302-114e-466a-b582-6771b2ae0d92 was not found',
  'signature: 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824 mismatch',
  'Expected token: 0123456789abcdef0123456789abcdef',
  'pwd: /home/maker/projects/contoso/controls/StarRating/out/controls',
  `apiKey: ${'Ab12'.repeat(8)}.-old`,
  // A fragment, on either side of a `?`; a comparison and a word after a member; a line separator; a placeholder.
  'GET /help?lang=en#topic&s%69g=Overview',
  'GET /guide#chapter?s%69g=Overview',
  'GET /guide#chapter?SIG=Overview',
  'Token=abc; Status == true;',
  'Token=missing; Status=401',
  'Server=x;ApiKey=abc\u2028Next line is ordinary',
  'apiKey: pre<token>post',
  // Another name that only ends in one of the three; a call and a member access where a value would stand; code.
  'CustomerAccountKey=NorthAmericaRetailCustomers',
  'defaultAccountKey=ContosoStorageKeyExample',
  'AccountKey=getPrimaryStorageKeyForTenant()',
  'AccountKey=configurationSettings.storageKey',
  'SharedAccessKey=resolveSharedAccessKeyFromVault(name)',
  'ready&&sig=verify_hmac_sha256',
  'foo;sig=computeDefaultSignature()',
  'foo;sig=signatureValidator.check',
  'Server=x;sig=default_signature_value;Mode=on',
  'GET /verify?SIG=computeDefaultSignature()',
  'GET /verify?Sig=signatureValidator.check',
  // An assembly reference, as a build prints it, with its public key token where a connection string's member would stand.
  'Reference System.Xml, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089; HintPath=lib/System.Xml.dll',
  'PublicKeyToken=null; Path=out/controls',
  `publicSigningKey: ${Buffer.from('a public key: it is published, and is no credential').toString('base64')}`,
  'concurrencyToken: 0123456789abcdef0123456789abcdef0123456789abcdef',
  // A long word after a label is a word however long it is.
  `api_key: ${'abcdefghijklmnopqrstuvwxyz'.repeat(3).slice(0, 65)}`,
  // What looks like a credential and is not one: an id, a hash, a base64 payload, a control's name, a path.
  '11111111-1111-4111-8111-111111111111 and {F9A8A302-114E-466A-B582-6771B2AE0D92}',
  'sha256 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
  `payload ${Buffer.from('an ordinary payload: nothing in it to withhold').toString('base64')}`,
  'new_Contoso.Controls.StarRating 1.2.3 in C:\\work\\StarRating\\out\\controls and /home/maker/StarRating/obj/pcf-push-build.log',
  // Every private-use character but one: a text is never replaced for the characters it holds.
  `private use ${Array.from({ length: 6399 }, (_, at) => String.fromCharCode(0xe000 + at)).join('')} end`,
];

// ---- LIMITS: values that are printed -----------------------------------------------------------------------------------------------------
//
// Texts that DO hold a credential's value and are printed by pcf-inventory.js and verify-pcf.js, because neither B1 nor B2 reads the
// value — each with the reader it would take (`needs`). `shown` is what is printed when that is not the line itself (the grammar
// reads a part of some). They are data, so that what the guidance says is not withheld is what is not withheld. pcf-push.js prints
// each as it always did: several of these its own patterns withhold.
const LIMIT_VALUES = [];
const limit = (code, write, needs, shown) => {
  const value = planted(`l${code}: planted, not a real key`, 32);
  LIMIT_VALUES.push(value);
  return { line: write(value), needs, ...(shown ? { shown: shown(value) } : {}) };
};
const LIMITS_AND_SHARED_KEY = [
  // A value after a label.
  { line: 'password: tr0ub4dor was rejected', needs: NEEDS.label },
  { line: 'password: hunter', needs: NEEDS.label },
  { line: 'password: hunter2', needs: NEEDS.label },
  { line: '(password: hunter2)', needs: NEEDS.label },
  { line: 'pwd=Xy_9', needs: NEEDS.name },
  { line: 'pwd=X1; next', needs: NEEDS.name },
  { line: 'storage_account_key = c2VjcmV0a2V5', needs: NEEDS.label },
  limit(30, (s) => `Storage Account Key: ${s}`, NEEDS.label),
  limit(31, (s) => `The Shared Access Key = ${s}`, NEEDS.label),
  limit(32, (s) => `private_key_base64: ${s}`, NEEDS.label),
  limit(33, (s) => `shared_key: '${s}'`, NEEDS.label),
  form('an Authorization header with no scheme', 34, 'B1', (s) => `Authorization: ${s}`, 'Authorization: <redacted>'),
  limit(35, (s) => `(decryptionKey\t=\t${s})`, NEEDS.label),
  limit(26, (s) => `The feed refused AccountKey: ${s}.`, NEEDS.label),
  // A quoted member inside a text.
  { line: '{"password": "letmein"}', needs: NEEDS.member },
  { line: '"passphrase": "correct"', needs: NEEDS.member },
  form('a refresh token as a quoted member inside a text', 59, 'B1', (s) => `"refreshtoken": "${s}"`, '"refreshtoken": "<redacted>"'),
  limit(37, (s) => `{"apiKey":"${s} is an example, not a credential"}`, NEEDS.member),
  limit(28, (s) => `{\\"accountKey\\":\\"${s}\\"}`, NEEDS.member),
  limit(9, (s) => `{"accountKey": "a\\"${s}"}`, NEEDS.member),
  limit(3, (s) => `AccountKey: "part one ${s}"`, NEEDS.member),
  limit(10, (s) => `{\\"accountKey\\":\\"before\\\\\\"${s}\\"}`, NEEDS.member),
  // A value in quotes right after `AccountKey=`: the run of rule B2 begins at the name's `=`, and a quote is not in it.
  { line: 'AccountKey="hunter"', needs: NEEDS.label },
  limit(2, (s) => `AccountKey="part one ${s}"`, NEEDS.label),
  // Another name, in a connection string or a query; a name that is percent-encoded; a signature after `&&` or `;`.
  limit(39, (s) => `Secret=${s.slice(0, 24)};Endpoint=sb://contoso.servicebus.windows.net/`, NEEDS.name),
  limit(40, (s) => `Server=x;ApiKey= ${s.slice(0, 24)};Mode=on`, NEEDS.name),
  limit(41, (s) => `Server=x;Key=${s.slice(0, 24)};Mode=on`, NEEDS.name),
  limit(42, (s) => `key1=${s}`, NEEDS.name),
  limit(6, (s) => `access_key=${s.slice(0, 24)}`, NEEDS.name),
  limit(4, (s) => `key=${s}`, NEEDS.name),
  limit(43, (s) => `https://contosostore.blob.core.windows.net/drop/a.zip?sv=2024-11-04&s%69g=${encoded(s)}#section-2`, NEEDS.query),
  limit(44, (s) => `GET /drop/a.zip?sv=2024-11-04&%73%69%67=${encoded(s)}&se=2030-01-01 was refused`, NEEDS.query),
  limit(45, (s) => `GET /drop?p=1&&SIG=${encoded(s)}#top`, NEEDS.query),
  limit(46, (s) => `the cache key is x;SIG=${encoded(s)}`, NEEDS.query),
  // A value in quotes with more than the key in it, and what stands against a marker.
  limit(11, (s) => `AZURE_STORAGE_ACCOUNT_KEY="part1;${s}"`, NEEDS.name),
  limit(20, (s) => `AccountKey=<redacted>${s}`, NEEDS.marker),
  limit(21, (s) => `SharedAccessKey=<token>${s}`, NEEDS.marker),
  // The ends of a header's value around the marker of a token the transport withheld before the text was read (a refused request).
  { line: 'Bearer FirstPart9<token>RemainingPart9', needs: NEEDS.marker },
  // An Authorization header the grammar does not read, or reads a part of.
  { line: 'Authorization: Custom letmein', needs: NEEDS.scheme },
  form('a header of a scheme no list names', 1, 'B1', (s) => `Authorization: token ${s} was refused`, 'Authorization: token <redacted> was refused'),
  form('a DPoP header', 12, 'B1', (s) => `Authorization: DPoP ${s}`, 'Authorization: DPoP <redacted>'),
  form('a Kerberos header', 13, 'B1', (s) => `Authorization: Kerberos ${s}`, 'Authorization: Kerberos <redacted>'),
  form('a SharedKeyLite header', 14, 'B1', (s) => `Authorization: SharedKeyLite contoso:${s}`, 'Authorization: SharedKeyLite <redacted>'),
  sharedKeyForm('a quoted SharedKey header', 17, 'Authorization: "SharedKey ', '"'),
  limit(18, (s) => `Authorization="SharedKey contoso:\\"${s}"`, NEEDS.sharedKey, (s) => `Authorization="SharedKey <redacted>:\\"${s}"`),
  sharedKeyForm('a SharedKey header in parentheses', 19, '(the proxy sent Authorization: SharedKey ', ')'),
  // A value on another line than its name, an argument's value, a name that says nothing.
  limit(22, (s) => `AccountKey=\n${s}`, NEEDS.line),
  limit(23, (s) => `Storage Account Key:\n    ${s}`, NEEDS.line),
  limit(24, (s) => `AccountKey=${s.slice(0, 20)}\n    ${s.slice(20)}`, NEEDS.line, (s) => `AccountKey=<redacted>\n    ${s.slice(20)}`),
  limit(25, (s) => `az storage blob upload --account-name contosostore --account-key ${s} --name control.zip`, NEEDS.argument),
  limit(5, (s) => `settings: ${s}`, NEEDS.opaque),
];

// Two limits of the LAST STEP, stated with the others.
//
// A result is read as the structure it is; one the step cannot read back member for member is not read as a text instead (a
// member held under a credential's name would go unread), so the fixed `answer` is written in its place. `version` is such a
// value for a service to answer: the output guard writes `<token>` where a member is NAMED as the token the process obtained,
// beside a member already named `<token>`.
const WITHHELD_WHOLE = {
  limit: 'A push result or receipt whose finished JSON repeats a member name is withheld whole. Inventory and verify perform this final check only when the finished text contains a B2 name followed by `=`. When the stream step is skipped, the duplicate-name check is skipped on stdout; the receipt check still runs.',
  version: (token) => ({ '<token>': 0, [token]: 1, apiKey: 'OpaqueFixture9' }),
  answer: { ok: false, error: 'pcf: a result could not be read for credentials as the structure it is, so it was withheld whole' },
};
// The step is put on the two streams when the command starts, and every guard the command puts on later wraps around it. A
// guard that is on a stream BEFORE the command starts — beneath a host's capture it cannot be seen — would read after the step,
// so a command that finds the guard's module loaded leaves the streams alone.
const GUARD_LOADED_BEFORE_ENTRY = {
  limit: 'When the output guard\'s module was already loaded before the command\'s entry (a preload), the three patterns — and a push\'s structure by name on stdout — are not applied to the two streams: what is written there is what was written without the step. The receipt step still applies. The check assumes the same module instance and an intact module cache; a guard from another copy of the module cannot be detected.',
};
// The EDGE of what the step on the two streams promises. Whatever else was done to a stream before the command started is
// outside it.
const STREAM_STEP_EDGE = {
  limit: 'The stream step covers this process\'s stdout and stderr as Node made them, or with `write` replaced before the command started by a function on an assignable or configurable property, read with the stream\'s effective default encoding. Any other alteration of the two streams before the command started (a non-configurable `write` that is not a writable data property, a writer that splits or re-encodes what it is given, a replaced stream object that is no Writable, a module cache that was edited) is outside the step: there, what is written is what the guards and that altered stream make of it, and the receipt step still applies. If `write` is neither assignable nor configurable, the step is not put on that stream and nothing is thrown.',
};

// ---- COLLISIONS: what is changed and holds no credential ---------------------------------------------------------------------------------
const COLLISIONS = [
  { line: 'AccountKey=ContosoStorageAccountKeyValue', shown: 'AccountKey=<redacted>', why: '20 or more letters after `AccountKey=` are a word as well as the alphabet of a key' },
  { line: 'GET /guide#chapter?SIG=InstallQuickStart', shown: 'GET /guide#chapter?SIG=<redacted>', why: 'a `?` in a fragment is a `?`: nothing reads a URL to tell a fragment from a query' },
  { line: 'if (ready&SIG=verify_hmac_sha256) return', shown: 'if (ready&SIG=<redacted>) return', why: 'one `&` before `sig=` is how a query writes a parameter, and how code writes a bitwise AND' },
  { line: 'GET /verify?sig=computeDefaultSignature()', shown: 'GET /verify?sig=<redacted>', why: 'the shared grammar reads whatever follows a parameter named `sig`' },
  { line: 'Authorization: Basic https://contoso.example/private?code=PlantedSecret9', shown: 'Authorization: Basic <redacted>://contoso.example/private?code=PlantedSecret9', why: 'the shared grammar reads the word after a scheme it lists as the scheme\'s credentials' },
];

const shownOf = (item) => (item.shown === undefined ? item.line : item.shown);
const lines = (items) => items.map((item) => (typeof item === 'string' ? item : item.line)).join('\n');
const shown = (items) => items.map((item) => (typeof item === 'string' ? item : shownOf(item))).join('\n');
// Every kind in one text, a line each (no rule reaches across a line break), and what pcf-inventory.js and verify-pcf.js print of it.
const ALL_LINES = lines(KINDS);
const ALL_SHOWN = shown(KINDS);
// The kinds, by what becomes of them there and in a push's log lines.
const WITHHELD_KINDS = KINDS.filter((kind) => kind.rule);
const PRINTED_KINDS = KINDS.filter((kind) => !kind.rule);
const PUSH_WITHHELD_KINDS = KINDS.filter((kind) => kind.pushed && !kind.pushNeeds);

// MEMBERS: values held as STRUCTURE under names on both sides of the vocabulary, and what a result reports for them.
const memberKey = planted('m1: planted, not a real key', 32);
const MEMBERS = {
  // a credential's name: the whole value goes, whatever it is
  apiKeys: [memberKey, memberKey], clientSecrets: { first: memberKey }, passwords: [memberKey], accessTokens: [memberKey], refreshTokens: [memberKey], secrets: memberKey,
  signingKey: memberKey, signingkey: memberKey, sig: 20261207, publicClientRefreshToken: memberKey, key: memberKey, sharedKey: memberKey, shared_key: memberKey, decryptionKey: memberKey, privateKeyPem: memberKey, private_key_base64: memberKey,
  // not one: PCF's own manifest attributes, keys and tokens that identify, page and count, a public key, and a word that only ends in a qualifier
  'display-name-key': 'Rating_Title', 'description-key': 'Rating_Desc', resourceKey: 'Rating_Title', cacheKey: 'controls', publicKey: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A',
  partitionKey: 'p1', rowKey: 'r1', sortKey: 'createdon', columnKey: 'name', primaryKeyColumn: 'accountid', continuationToken: 'page-2', cancellationToken: 'none',
  publicSigningKey: 'MIIBCgKCAQEA', concurrencyToken: 'W/"12345"', ghostKey: 'ghost-1', maxTokens: 4096, deltaToken: 'delta-7',
};
const MEMBERS_REPORTED = {
  apiKeys: '<redacted>', clientSecrets: '<redacted>', passwords: '<redacted>', accessTokens: '<redacted>', refreshTokens: '<redacted>', secrets: '<redacted>',
  signingKey: '<redacted>', signingkey: '<redacted>', sig: '<redacted>', publicClientRefreshToken: '<redacted>', key: '<redacted>', sharedKey: '<redacted>', shared_key: '<redacted>', decryptionKey: '<redacted>', privateKeyPem: '<redacted>', private_key_base64: '<redacted>',
  'display-name-key': 'Rating_Title', 'description-key': 'Rating_Desc', resourceKey: 'Rating_Title', cacheKey: 'controls', publicKey: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A',
  partitionKey: 'p1', rowKey: 'r1', sortKey: 'createdon', columnKey: 'name', primaryKeyColumn: 'accountid', continuationToken: 'page-2', cancellationToken: 'none',
  publicSigningKey: 'MIIBCgKCAQEA', concurrencyToken: 'W/"12345"', ghostKey: 'ghost-1', maxTokens: 4096, deltaToken: 'delta-7',
};

// NAMES: what the one vocabulary says of a name, both sides.
const CREDENTIAL_NAMES = ['apiKey', 'api_key', 'API-Key', 'APIKey', 'Api Key', 'apikey', 'key1', 'mapsKey2', 'subscription-key', 'subscriptionkey', 'storagekey', 'primarykey', 'secondaryKey',
  'privatekey', 'masterkey', 'clientkey', 'Storage Account Key', 'sharedaccesskey', 'sharedaccesssignature', 'SHARED_ACCESS_SIGNATURE', 'clientSecret', 'client_secret', 'Password', 'pwd', 'passphrase',
  'passcode', 'apiKeys', 'clientSecrets', 'passwords', 'accessTokens', 'refreshTokens', 'secrets', 'tokens', 'keys', 'key', 'passphrases', 'signingKey', 'signingkey',
  'signing_keys', 'x-api-key', 'refreshToken', 'refreshtoken', 'bearertoken', 'authtoken', 'authToken1', 'idtoken', 'id_token', 'accessToken', 'sasToken', 'SAS', 'sig', 'signature', 'jwt', 'bearer', 'authorization',
  'authheader', 'credentials', 'connectionString', 'CONNECTIONSTRING', 'storageconnectionstring', 'connstring', 'connstr', 'authorization_code', 'device_code',
  // a shared and a decryption key; a private key with the word that says how it is written; a term at the end of a longer word
  'sharedKey', 'shared_key', 'sharedkey', 'decryptionKey', 'privateKeyPem', 'private_key_base64', 'privatekeypem', 'signingKeyJwk', 'encryptionKeyHex', 'x-functions-key', 'hostKey', 'dbpassword', 'contextToken',
  // a capital where no word begins: the name is still made of listed words
  'APIkey', 'SSHkey', 'SAStoken',
  // `public` says something of a key only: a public client's tokens are credentials
  'publicClientRefreshToken', 'publicAccessToken', 'public_id_token', 'publicToken'];
const ORDINARY_NAMES = ['display-name-key', 'description-key', 'resource-key', 'resourceKey', 'localizationKey', 'cacheKey', 'propertyKey', 'fieldKey', 'columnKey', 'attributeKey',
  'errorKey', 'publicKey', 'partitionKey', 'rowKey', 'sortKeys', 'continuationToken', 'cancellationToken', 'designTokens', 'hotkeys', 'canvas', 'primaryKeyColumn', 'keyField', 'sortKey', 'lookupKey', 'tokenSeparator', 'tokenCount', 'keyboardShortcut', 'hotkey', 'monkey', 'SharedAccessKeyName', 'AccountKeyVaultUri',
  'signatureless', 'canvasSize', 'max', 'value', 'name', 'version', 'code', 'description', 'control', 'static', 'type', 'reason', 'error', 'message',
  // a public key, whatever qualifies it; tokens that page, count and track a version; a word that only ENDS in a qualifier; a bare key and how it is written
  'publicSigningKey', 'public_signing_key', 'publicsigningkey', 'sshPublicKey', 'publicKeyPem', 'PublicKeyToken', 'publickeytoken', 'concurrencyToken', 'maxTokens', 'inputTokens', 'outputTokens', 'deltaToken', 'syncToken', 'resumeToken', 'nextPageToken',
  'ghostKey', 'ghostkey', 'GhostKEY', 'webappKey', 'assigningKey', 'sitemapsKey', 'canvasKey', 'myapikey', 'keyPem', 'keyValue', 'myNextToken', 'IDkey'];

// The 16-character runs of each row's secrets that no other row's secret holds: a text holding one holds a piece of THAT credential
// (the sentences the values are made of share words, so a run two rows share would name the wrong one).
const WINDOW = 16;
const windowsOf = (secret) => Array.from({ length: Math.max(1, secret.length - WINDOW + 1) }, (_, at) => secret.slice(at, at + WINDOW));
const MEMBER_ROW = { id: 'a member held under a credential\'s name', secrets: [memberKey] };
const SHARED_KEY_FORMS = LIMITS_AND_SHARED_KEY.filter((row) => row.rule === 'B1');
const OWN_WINDOWS = (() => {
  // Values outside the grammar are counted here only so that a run they share with another value is not that value's.
  const every = [...KINDS, ...PARAMETERS, ...FORMS, ...SHARED_KEY_FORMS, MEMBER_ROW, { id: 'a stated limit', secrets: LIMIT_VALUES }];
  const count = new Map();
  for (const kind of every) for (const run of new Set(kind.secrets.flatMap(windowsOf))) count.set(run, (count.get(run) || 0) + 1);
  return new Map(every.map((kind) => [kind.id, [...new Set(kind.secrets.flatMap(windowsOf))].filter((run) => count.get(run) === 1)]));
})();

/**
 * The rows whose planted credential `text` still holds: whole, or any 16-character run of it — a value cut short is still a value shown.
 * @param {unknown} text
 * @param {Array<{ id: string, secrets: string[] }>} [rows] the kinds and spellings the rules withhold in a text, the static
 *   parameters and the member, unless given
 * @returns {string[]} the ids, empty when the text holds none
 */
function plantedKindsIn(text, rows = [...WITHHELD_KINDS, ...PARAMETERS, ...FORMS, ...SHARED_KEY_FORMS, MEMBER_ROW]) {
  const read = String(text);
  return rows
    .filter((row) => row.secrets.some((secret) => read.includes(secret)) || OWN_WINDOWS.get(row.id).some((run) => read.includes(run)))
    .map((row) => row.id);
}

module.exports = {
  KINDS, WITHHELD_KINDS, PRINTED_KINDS, PUSH_WITHHELD_KINDS, PARAMETERS, FORMS, NAMED_VALUES, ORDINARY, LIMITS_AND_SHARED_KEY, COLLISIONS, WITHHELD_WHOLE, GUARD_LOADED_BEFORE_ENTRY, STREAM_STEP_EDGE, MEMBERS, MEMBERS_REPORTED, MEMBER_ROW, CREDENTIAL_NAMES, ORDINARY_NAMES,
  ALL_LINES, ALL_SHOWN, planted, plantedKindsIn, shownOf, lines, shown,
};
