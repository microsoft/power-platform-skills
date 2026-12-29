'use strict'; // @test area=hosts layer=unit kind=behaviour
// lib/pcf-credentials.js and lib/pcf-report.js: what pcf-inventory.js, verify-pcf.js and pcf-push.js withhold of a credential, rule
// by rule, without a process. tests/pcf-credential-sinks.test.js runs the three commands for real with the same tables
// (helpers/planted-credentials.js).
//   A   a value held as structure under a credential's name      the vocabulary; a result's members
//   B1  the shared shape grammar, after the output guard         each row with `rule: 'B1'`; the order of the two readings
//   B2  the value after `AccountKey=`, `SharedAccessKey=`, `sig=` the two patterns, by the rule's own examples
//   the last step                                                where B2 (and, for a push, A) is applied to what is written
const test = require('node:test');
const assert = require('node:assert/strict');
const { Writable } = require('node:stream');

const { namesCredential, reportCopy, withoutShapes, withoutKeyValues, CREDENTIAL_TERMS, KEY_QUALIFIERS, KEY_ENCODINGS, NEVER_WITH, TOKEN_NOT_AFTER, SAS_QUALIFIERS } = require('../lib/pcf-credentials.js');
const { withoutCredentials, resultJson, finishedOutput, finishedRecord, installLastStep } = require('../lib/pcf-report.js');
const { guardLoadedBeforeEntry } = require('../lib/pcf-entry.js');
const { noteToken, composedJson, composedText, guardShapes, guardStream } = require('../host/output-redaction.js');
const {
  KINDS, FORMS, NAMED_VALUES, ORDINARY, LIMITS_AND_SHARED_KEY, COLLISIONS, WITHHELD_WHOLE, MEMBERS, MEMBERS_REPORTED, CREDENTIAL_NAMES, ORDINARY_NAMES, planted, plantedKindsIn, shownOf,
} = require('./helpers/planted-credentials.js');

// What pcf-inventory.js and verify-pcf.js print of a text: read when the result is composed (the guard, then B1), then by the last
// step (B2).
const printed = (text) => finishedOutput(withoutCredentials(text));
const ROWS = [...KINDS, ...FORMS, ...LIMITS_AND_SHARED_KEY, ...COLLISIONS];
const LIMITS = LIMITS_AND_SHARED_KEY.filter((row) => !row.rule);

// ---- A: structure, by name ---------------------------------------------------------------------------------------------------------------

test('one vocabulary says which names are a credential\'s: a name is read by its whole words, in every spelling, singular or plural', () => {
  assert.deepEqual(CREDENTIAL_NAMES.filter((name) => !namesCredential(name)), [], 'names that say credential');
  assert.deepEqual(ORDINARY_NAMES.filter((name) => namesCredential(name)), [], 'names that do not');
  // Joined, separated, cased and plural: one answer.
  const spellings = (words) => [words.join(''), words.join('_'), words.join('-'), words.join(' '), words.map((word, at) => (at ? word[0].toUpperCase() + word.slice(1) : word)).join(''), words.join('_').toUpperCase(), `${words.join('')}s`, `${words.join('_')}s`];
  for (const [words, credential] of [[['signing', 'key'], true], [['api', 'key'], true], [['refresh', 'token'], true], [['client', 'secret'], true], [['shared', 'access', 'signature'], true],
    [['shared', 'key'], true], [['decryption', 'key'], true], [['private', 'key', 'pem'], true],
    [['display', 'name', 'key'], false], [['description', 'key'], false], [['cache', 'key'], false], [['public', 'key'], false], [['sort', 'key'], false], [['continuation', 'token'], false],
    [['public', 'signing', 'key'], false], [['concurrency', 'token'], false]]) {
    for (const name of spellings(words)) assert.equal(namesCredential(name), credential, name);
  }
  // A qualifier is a whole word: a word that only ENDS in one qualifies nothing, however the name is spelled.
  for (const name of ['ghostKey', 'ghost_key', 'ghostkey', 'GHOSTKEY', 'webappKey', 'bitmapsKey', 'assigningKey', 'canvasSig', 'unsharedSas']) assert.equal(namesCredential(name), false, name);
  // Every term and every listed word says why it is there, and reads as the table says.
  for (const [term, why] of CREDENTIAL_TERMS) {
    assert.equal(namesCredential(term), true, term);
    assert.ok(typeof why === 'string' && why.trim() !== '', term);
  }
  for (const [word, why] of KEY_QUALIFIERS) assert.ok(namesCredential(`${word}Key`) && namesCredential(`${word}key`) && why.trim() !== '', `${word} key`);
  for (const [word, why] of NEVER_WITH) {
    assert.ok(!namesCredential(`${word}SigningKey`) && !namesCredential(`signing_${word}_key`) && !namesCredential(`${word}Key`) && !namesCredential(`${word}KeyToken`) && why.trim() !== '', `${word} key`);
    // The word says something of a key only: a token that is no key's is a credential whatever stands before it.
    assert.ok(namesCredential(`${word}ClientRefreshToken`) && namesCredential(`${word}AccessToken`) && namesCredential(`${word}_client_id_token`), `${word} client's token`);
  }
  for (const [word, why] of KEY_ENCODINGS) {
    assert.ok(namesCredential(`private_key_${word}`) && namesCredential(`signingKey_${word}`) && why.trim() !== '', `a private key as ${word}`);
    // Not a public key, and not a bare key: `key_pem` says how some key is written, not which.
    assert.ok(!namesCredential(`public_key_${word}`) && !namesCredential(`key_${word}`), `a public or a bare key as ${word}`);
  }
  for (const [word, why] of TOKEN_NOT_AFTER) assert.ok(!namesCredential(`${word}Token`) && !namesCredential(`${word}Tokens`) && why.trim() !== '', `${word} token`);
  for (const [word, why] of SAS_QUALIFIERS) assert.ok(namesCredential(`${word}Sas`) && why.trim() !== '', `${word} sas`);
});

test('in a result the name decides: a member held under a credential\'s name is withheld whole, whatever it is, and the original is not changed', () => {
  const key = KINDS[1].secrets[0];
  const payload = {
    ok: true,
    controls: [{ name: 'new_Contoso.StarRating', version: { accountKey: [key, key], sig: 20261207, refreshtoken: { value: key }, primaryKeyColumn: 'accountid', empty: { password: '', token: null, apiKey: [], secret: {}, key1: false } } }],
    note: KINDS[0].line,
    __proto__: null,
  };
  const before = JSON.stringify(payload);
  assert.deepEqual(JSON.parse(resultJson(payload)), {
    ok: true,
    controls: [{ name: 'new_Contoso.StarRating', version: { accountKey: '<redacted>', sig: '<redacted>', refreshtoken: '<redacted>', primaryKeyColumn: 'accountid', empty: { password: '', token: null, apiKey: [], secret: {}, key1: false } } }],
    note: KINDS[0].shown,
  });
  assert.equal(JSON.stringify(payload), before, 'the result itself is as it was');
  assert.equal(resultJson(payload).includes(key), false);
  // Both sides of the vocabulary, held as structure; and a value that is a marker already is left as it is.
  assert.deepEqual(JSON.parse(resultJson({ version: MEMBERS })), { version: MEMBERS_REPORTED });
  assert.deepEqual(reportCopy({ sig: '<token>', apiKey: '<redacted>', password: '<redacted-jwt>' }, (text) => text), { sig: '<token>', apiKey: '<redacted>', password: '<redacted-jwt>' });
  // With no names read (the last step of the two commands whose names were read when the result was composed), only texts are.
  assert.deepEqual(reportCopy({ apiKey: 'kept', note: 'read' }, (text) => text.toUpperCase(), { names: false }), { apiKey: 'KEPT', note: 'READ' });
});

test('a result the output guard cannot check is not returned: resultJson fails as the guard does, and never hands back the unchecked text', () => {
  // lib/pcf-report.js loaded over a guard that refuses every text that holds `marked`, as the real one refuses a text it cannot
  // check. (The real refusal needs a text made to match a token almost everywhere.)
  const guardPath = require.resolve('../host/output-redaction.js');
  const libPath = require.resolve('../lib/pcf-report.js');
  const guard = require(guardPath);
  const real = guard.redactOutput;
  const loaded = require.cache[libPath];
  let refusing;
  try {
    guard.redactOutput = (text) => {
      if (String(text).includes('marked')) throw new RangeError('refused for this test');
      return real(text);
    };
    delete require.cache[libPath];
    refusing = require(libPath);
  } finally {
    guard.redactOutput = real;
    require.cache[libPath] = loaded;
  }
  assert.throws(() => refusing.resultJson({ ok: true, version: 'marked 1.0.0' }), /refused for this test/);
  assert.throws(() => refusing.resultJson({ ok: true, version: 'marked Authorization: Bearer abcdefghijklmnopqrstuvwxyz' }), /refused for this test/);
  assert.equal(refusing.resultJson({ ok: true, version: '1.0.0' }), '{"ok":true,"version":"1.0.0"}', 'a result the guard checks is returned as before');
  // A text printed outside a result: one the guard refuses is not read further — what the grammar would leave of it is no
  // checked text. The guard's own notice stands in its place, as on the stream such a text used to be written to.
  for (const refused of ['Diagnostic: Authorization: Bearer marked1234567890123456', 'marked Authorization: Bearer abcdefghijklmnopqrstuvwxyz', 'marked']) {
    assert.equal(refusing.withoutCredentials(refused), '[output withheld: it could not be checked for an access token]', refused);
  }
  assert.equal(refusing.withoutCredentials('Diagnostic: Authorization: Bearer abcdefghijklmnopqrstuvwxyz'), 'Diagnostic: Authorization: Bearer <redacted>', 'a text the guard checks is read as before');
});

// ---- B1 and B2: text ----------------------------------------------------------------------------------------------------------------------

test('each row of the tables is printed as the table says: a kind and a spelling the rules read is withheld where it stands, by the rule the row names', () => {
  const rows = [...KINDS, ...FORMS, ...LIMITS_AND_SHARED_KEY.filter((row) => row.rule)];
  for (const row of rows) {
    assert.equal(printed(row.line), shownOf(row), row.id);
    if (!row.rule) continue;
    assert.deepEqual(plantedKindsIn(printed(row.line), [row]), [], `${row.id}: no part of the value is left`);
    // Which rule: B1 is the shared grammar alone; a B2 row is one the grammar reads nothing in.
    const byGrammar = withoutShapes(row.line);
    assert.equal(row.rule === 'B1' ? byGrammar : withoutKeyValues(row.line), row.shown, `${row.id}: by ${row.rule}`);
    if (row.rule === 'B2') assert.equal(byGrammar, row.line, `${row.id}: the grammar reads nothing in it`);
  }
  // The same in a result: each string of it is read when the result is composed.
  assert.deepEqual(JSON.parse(finishedOutput(`${resultJson({ ok: false, rows: rows.map((row) => row.line) })}\n`)).rows, rows.map(shownOf));
});

test('each ordinary text is printed byte for byte, each stated limit and each stated collision as the table says, and a text read twice is changed once', () => {
  for (const text of ORDINARY) {
    assert.equal(printed(text), text, text.slice(0, 80));
    assert.equal(withoutKeyValues(text), text, `B2 alone: ${text.slice(0, 80)}`);
    assert.equal(JSON.parse(finishedOutput(`${resultJson({ note: text })}\n`)).note, text, text.slice(0, 80));
  }
  for (const row of [...LIMITS, ...COLLISIONS]) assert.equal(printed(row.line), shownOf(row), `${row.line.slice(0, 80)}: ${row.needs || row.why}`);
  // Every limit says which reader it would take, and every collision why it is one.
  for (const row of LIMITS) assert.ok(typeof row.needs === 'string' && row.needs !== '', row.line.slice(0, 60));
  for (const row of COLLISIONS) assert.ok(row.shown !== row.line && typeof row.why === 'string' && row.why !== '', row.line.slice(0, 60));
  for (const row of [...ROWS.map((item) => item.line), ...ORDINARY]) assert.equal(printed(printed(row)), printed(row), `read twice: ${row.slice(0, 80)}`);
});

test('the value a text assigns to the name of an OAuth credential is withheld, whatever it looks like, in what says why something failed; in a row it is printed as it stands', () => {
  for (const { line, shown } of NAMED_VALUES) {
    assert.equal(printed(line), shown);
    assert.equal(printed(shown), shown, 'read twice');
    assert.deepEqual(JSON.parse(resultJson({ ok: false, error: line, controls: [{ version: line, whereUsed: { ok: false, reason: line } }] })), { ok: false, error: shown, controls: [{ version: line, whereUsed: { ok: false, reason: shown } }] });
  }
});

test('a maker\'s own text is printed as it stands, whatever the member that holds it is called: only the error and the reason a control\'s uses could not be read are a service\'s words', () => {
  const line = 'client_secret=demo123';
  const held = { notes: line, detail: line, reason: line, warnings: [line], error: line };
  const payload = { ok: true, pages: [held], bindings: [{ message: line, draft: { cells: [{ attributes: held, parameters: held }], issues: [{ message: line }] } }], controls: [{ name: line, ...held }] };
  assert.deepEqual(JSON.parse(resultJson(payload)), payload);
});

test('the grammar reads a text the output guard has already read: a token this process obtained is one `<token>`, whatever its end looks like', () => {
  // A token whose end has the shape of a JWT. Read by the grammar first, the end would be a marker and the beginning printed.
  const obtained = `PrefixDemo9/${['{"fixture":"a stand-in az token"}', 'ok', 'ok'].map((part) => Buffer.from(part).toString('base64url')).join('.')}`;
  noteToken(obtained);
  assert.equal(withoutCredentials(`the service repeated ${obtained} once`), 'the service repeated <token> once');
  assert.equal(resultJson({ ok: true, controls: [{ name: obtained, version: `1.0 ${obtained}` }] }), '{"ok":true,"controls":[{"name":"<token>","version":"1.0 <token>"}]}');
  // Beside a shape of its own, each is read: the token by the guard, the header by the grammar.
  const bearer = planted('b1: planted, not a real key', 32);
  assert.equal(withoutCredentials(`Authorization: Bearer ${bearer}; then ${obtained}`), 'Authorization: Bearer <redacted>; then <token>');
  // STATED LIMIT: a longer value that HOLDS such a token. The token is taken out first — here by the guard, and for a refused
  // request by the transport before the command is given the text — and what stood around it is no shape the grammar reads.
  assert.equal(withoutCredentials(`Bearer FirstPart9${obtained}RemainingPart9`), 'Bearer FirstPart9<token>RemainingPart9');
});

test('the value after AccountKey=, SharedAccessKey= and a query\'s sig= is known by what it is made of: the whole run, or nothing', () => {
  const key = planted('b2: planted, not a real key', 32);
  const sig = encodeURIComponent(planted('b3: planted, not a real sig', 32));
  for (const [text, shown] of [
    // The two names, in any letter case, at the start of a text or after a character no name holds.
    [`AccountKey=${key}`, 'AccountKey=<redacted>'],
    [`accountkey=${key};EndpointSuffix=core.windows.net`, 'accountkey=<redacted>;EndpointSuffix=core.windows.net'],
    [`x SHAREDACCESSKEY=${key}, retry`, 'x SHAREDACCESSKEY=<redacted>, retry'],
    [`"AccountKey=${key}"`, '"AccountKey=<redacted>"'],
    [`line one\nSharedAccessKey=${key}\nline three`, 'line one\nSharedAccessKey=<redacted>\nline three'],
    // Another name that ends in one of them is another name.
    [`CustomerAccountKey=${key}`, `CustomerAccountKey=${key}`],
    [`default_AccountKey=${key}`, `default_AccountKey=${key}`],
    [`my-SharedAccessKey=${key}`, `my-SharedAccessKey=${key}`],
    [`settings.AccountKey=${key}`, `settings.AccountKey=${key}`],
    [`SharedAccessKeyName=${key}`, `SharedAccessKeyName=${key}`],
    // 20 characters or more of the base64 alphabet, and up to two `=`: the run ends where the alphabet does.
    [`AccountKey=${'a'.repeat(19)}`, `AccountKey=${'a'.repeat(19)}`],
    [`AccountKey=${'a'.repeat(20)}`, 'AccountKey=<redacted>'],
    [`AccountKey=${'a'.repeat(20)}-tail_9`, 'AccountKey=<redacted>-tail_9'],
    [`AccountKey=${'a'.repeat(20)}===`, 'AccountKey=<redacted>='],
    [`AccountKey=${'a'.repeat(20)}. Next sentence`, 'AccountKey=<redacted>. Next sentence'],
    [`AccountKey= ${key}`, `AccountKey= ${key}`],
    [`AccountKey="${key}"`, `AccountKey="${key}"`],
    // A call and a member access are code: nothing is replaced — not the run less its last character either.
    ['AccountKey=getPrimaryStorageKeyForTenant()', 'AccountKey=getPrimaryStorageKeyForTenant()'],
    ['AccountKey=configurationSettings.storageKey', 'AccountKey=configurationSettings.storageKey'],
    [`AccountKey=${key}(`, `AccountKey=${key}(`],
    [`AccountKey=${'a'.repeat(30)}==(`, `AccountKey=${'a'.repeat(30)}==(`],
    [`AccountKey=${'a'.repeat(30)}._private`, `AccountKey=${'a'.repeat(30)}._private`],
    // A signature: `sig=` in any letter case, right after `?` or one `&`; 16 units or more, a percent-escape being one unit.
    [`GET /drop/a.zip?sv=2024-11-04&SIG=${sig}&se=2030-01-01`, 'GET /drop/a.zip?sv=2024-11-04&SIG=<redacted>&se=2030-01-01'],
    [`https://contoso.example/a?Sig=${sig}#section`, 'https://contoso.example/a?Sig=<redacted>#section'],
    ['?sig=abcdefghijklmno', '?sig=abcdefghijklmno'],
    ['?sig=abcdefghijklmnop', '?sig=<redacted>'],
    ['?sig=%2B%2F%3D%2B%2F%3D%2B%2F%3D%2B%2F%3D%2B%2F%3D%2B', '?sig=<redacted>'],
    ['?sig=abcdefghijklmnop%2', '?sig=<redacted>%2'],
    ['?sig=abcdefghijklmnop%zz&x=1', '?sig=<redacted>%zz&x=1'],
    ['?sig=abc-def_ghi+jkl/mno==&x=1', '?sig=<redacted>&x=1'],
    // Not after `&&`, not after `;`, not after anything else; and not a call or a member access.
    [`ready&&sig=${sig}`, `ready&&sig=${sig}`],
    [`x;sig=${sig}`, `x;sig=${sig}`],
    [`the sig=${sig}`, `the sig=${sig}`],
    [`?design=${sig}`, `?design=${sig}`],
    ['?sig=computeDefaultSignature()', '?sig=computeDefaultSignature()'],
    ['?sig=signatureValidator.check', '?sig=signatureValidator.check'],
    // A marker is no value: what was withheld stays as it is.
    ['AccountKey=<redacted>;SharedAccessKey=<token>;?sig=<redacted-jwt>', 'AccountKey=<redacted>;SharedAccessKey=<token>;?sig=<redacted-jwt>'],
    // A name inside another name's run is read where it stands, on the text as it was given: the first run ends with the `=` of
    // the second name, the second begins right after it, and two runs that touch are ONE marker.
    [`AccountKey=${'a'.repeat(20)}+SharedAccessKey=${'b'.repeat(20)}`, 'AccountKey=<redacted>'],
    [`x AccountKey=${'a'.repeat(20)}/accountkey=${'b'.repeat(20)};EndpointSuffix=core.windows.net`, 'x AccountKey=<redacted>;EndpointSuffix=core.windows.net'],
    [`AccountKey=${'a'.repeat(20)}+SharedAccessKey=${'b'.repeat(20)}/AccountKey=${'c'.repeat(20)}== end`, 'AccountKey=<redacted> end'],
    [`https://contoso.example/a?sig=${'a'.repeat(16)}/AccountKey=${'b'.repeat(20)}&se=2030-01-01`, 'https://contoso.example/a?sig=<redacted>&se=2030-01-01'],
    [`SharedAccessKey=${'a'.repeat(20)}?sig=${'b'.repeat(16)}&x=1`, 'SharedAccessKey=<redacted>?sig=<redacted>&x=1'],
    [`?sig=${'a'.repeat(16)}&sig=${'b'.repeat(16)}`, '?sig=<redacted>&sig=<redacted>'],
    // The second name's value is too short to be one: the first run is withheld, with the name in it, and the rest stays.
    [`AccountKey=${'a'.repeat(20)}+SharedAccessKey=${'b'.repeat(19)}`, `AccountKey=<redacted>${'b'.repeat(19)}`],
    // Inside a run, too, another name that ends in one of them is another name.
    [`AccountKey=${'a'.repeat(20)}AccountKey=${'b'.repeat(20)}`, `AccountKey=<redacted>${'b'.repeat(20)}`],
    // The second run is a call: only the first is withheld.
    [`AccountKey=${'a'.repeat(20)}+SharedAccessKey=getPrimaryKeyForTenantNow()`, 'AccountKey=<redacted>getPrimaryKeyForTenantNow()'],
  ]) {
    assert.equal(withoutKeyValues(text), shown, text.slice(0, 80));
    assert.equal(withoutKeyValues(shown), shown, `read twice: ${text.slice(0, 80)}`);
  }
  // A megabyte of the alphabet with a call after it is read once and left as it is; so is a megabyte of names in each other's runs.
  const long = `AccountKey=${'a'.repeat(1 << 20)}(`;
  assert.equal(withoutKeyValues(long), long);
  assert.equal(withoutKeyValues(`AccountKey=${`${'a'.repeat(20)}+AccountKey=`.repeat(1 << 15)}${'a'.repeat(20)}; end`), 'AccountKey=<redacted>; end');
  // (The last name is followed by a call: the run that ends in that name is not withheld, and every run before it is.)
  assert.equal(withoutKeyValues(`AccountKey=${`${'a'.repeat(20)}+AccountKey=`.repeat(1 << 15)}(`), `AccountKey=<redacted>${'a'.repeat(20)}+AccountKey=(`);
  assert.equal(withoutKeyValues(`?sig=${'%2B'.repeat(1 << 18)}.next`), `?sig=${'%2B'.repeat(1 << 18)}.next`);
  // Anything that is not a text is passed on.
  for (const value of [undefined, null, 7, '']) assert.equal(withoutKeyValues(value), value);
});

// ---- The last step -----------------------------------------------------------------------------------------------------------------------

test('the last step reads a result value by value and any other write as text, and hands back the very chunk when it replaces nothing', () => {
  const key = planted('b4: planted, not a real key', 32);
  // A result: one line of JSON. In its serialised text the character before the name is the `n` of `\n` — a letter.
  const result = `${JSON.stringify({ ok: false, error: `the service said\nAccountKey=${key}`, rows: [{ note: `x SharedAccessKey=${key}` }, 7, null] })}\n`;
  assert.equal(finishedOutput(result), `${JSON.stringify({ ok: false, error: 'the service said\nAccountKey=<redacted>', rows: [{ note: 'x SharedAccessKey=<redacted>' }, 7, null] })}\n`);
  // Any other text, as it is.
  assert.equal(finishedOutput(`refused: AccountKey=${key}\n`), 'refused: AccountKey=<redacted>\n');
  // A result is read as the structure it is, or it is not written: one that does not serialise back to itself is withheld whole,
  // and never read as a text — a text has no members, so one held under a credential's name would be passed on.
  const answer = `${JSON.stringify(WITHHELD_WHOLE.answer)}\n`;
  // The case that was seen: the same member name twice (the output guard wrote `<token>` in place of a name).
  const twice = '{"ok":true,"registered":{"ok":false,"version":{"<token>":0,"<token>":1,"apiKey":"OpaqueFixture9"}}}\n';
  assert.equal(finishedOutput(twice, { names: true }), answer);
  assert.equal(finishedOutput(`{"apiKey":"OpaqueFixture9","note":"x","note":"y AccountKey=${key}"}\n`), answer, 'the other two commands: a result that is read at all');
  // JSON written another way than a command writes it, and a text that begins as an object and is no JSON.
  for (const other of [`{ "error": "x AccountKey=${key}" }`, `{"error":"x AccountKey=${key}"} `, `{"apiKey":"OpaqueFixture9","error":"x AccountKey=${key}"`, `{"apiKey":"OpaqueFixture9"}{"apiKey":"OpaqueFixture9"}`]) {
    assert.equal(finishedOutput(`${other}\n`, { names: true }), answer, other);
  }
  assert.equal(finishedOutput(`{ "error": "x AccountKey=${key}" }\n`), answer);
  // The other two commands' result is read here only when it holds one of the three names: without one it is passed on as it is.
  assert.equal(finishedOutput(twice), twice);
  // What is no result: the output guard's own notice (which begins with `[`) and any other text are read as text.
  for (const said of ['[output withheld: it could not be checked for an access token]\n', 'pcf: a line of text\n', '[1,2] and more\n']) assert.equal(finishedOutput(said, { names: true }), said);
  assert.equal(finishedOutput(`[warning] AccountKey=${key}\n`, { names: true }), '[warning] AccountKey=<redacted>\n');
  // Nothing to replace: the very chunk, bytes and anything that is no text included.
  for (const chunk of [`${JSON.stringify({ ok: true, controls: [{ name: 'new_Contoso.StarRating' }] })}\n`, 'Usage: …\n', '{"sig":"approved"}\n', '', Buffer.from(`AccountKey=${key}`), undefined]) assert.equal(finishedOutput(chunk), chunk);

  // A push: a member held under a credential's name is withheld as well, whatever it holds; one that is a marker already stays.
  const pushed = `${JSON.stringify({ ok: false, registered: { ok: false, version: { apiKey: key, sharedKey: [key], sig: '<token>', label: '1.2.3', note: `x AccountKey=${key}` } } })}\n`;
  assert.equal(finishedOutput(pushed, { names: true }), `${JSON.stringify({ ok: false, registered: { ok: false, version: { apiKey: '<redacted>', sharedKey: '<redacted>', sig: '<token>', label: '1.2.3', note: 'x AccountKey=<redacted>' } } })}\n`);
  assert.equal(finishedOutput(pushed), pushed.replace(`x AccountKey=${key}`, 'x AccountKey=<redacted>'), 'the other two commands read names when they compose the result');
  const plain = `${JSON.stringify({ ok: true, stage: 'done', control: 'new_Contoso.Controls.StarRating', registered: { ok: true, version: '1.2.3' } })}\n`;
  assert.equal(finishedOutput(plain, { names: true }), plain);
  // An error line is a text, even when the text is JSON: its members are not a result's, and it is read by rule B2 alone.
  const line = `{"apiKey":"${key} is an example","note":"x AccountKey=${key}"}\n`;
  assert.equal(finishedOutput(line, { names: true, result: false }), `{"apiKey":"${key} is an example","note":"x AccountKey=<redacted>"}\n`);
  assert.equal(finishedOutput(`{"apiKey":"${key} is an example"}\n`, { names: true, result: false }), `{"apiKey":"${key} is an example"}\n`);

  // The receipt a push records: JSON with an indent of two.
  const receipt = `${JSON.stringify({ schemaVersion: 1, control: 'new_Contoso.Controls.StarRating', registered: { ok: false, version: { apiKey: key }, reason: `x AccountKey=${key}` } }, null, 2)}\n`;
  assert.equal(finishedRecord(receipt), `${JSON.stringify({ schemaVersion: 1, control: 'new_Contoso.Controls.StarRating', registered: { ok: false, version: { apiKey: '<redacted>' }, reason: 'x AccountKey=<redacted>' } }, null, 2)}\n`);
  const kept = `${JSON.stringify({ schemaVersion: 1, registered: { ok: true, version: '1.2.3' } }, null, 2)}\n`;
  assert.equal(finishedRecord(kept), kept);
  // A receipt is structure and nothing else: one that is not the JSON a push writes is withheld whole.
  const noReceipt = `${JSON.stringify(WITHHELD_WHOLE.answer, null, 2)}\n`;
  for (const other of ['{\n  "<token>": 0,\n  "<token>": 1,\n  "apiKey": "OpaqueFixture9"\n}\n', '{"apiKey":"OpaqueFixture9"}\n', '{\n  "apiKey": "OpaqueFixture9"\n', 'apiKey: OpaqueFixture9\n', '']) {
    assert.equal(finishedRecord(other), other.endsWith('\n') ? noReceipt : noReceipt.slice(0, -1), JSON.stringify(other));
  }
  assert.equal(finishedRecord(noReceipt), noReceipt, 'the fixed answer is itself a text the step leaves as it is');
  assert.equal(finishedOutput(answer, { names: true }), answer);
});

test('the last step comes after everything else a command does to its output: a query that was taken out and a token that was replaced stay so', async () => {
  const sig = 'Ab12Ab12Ab12Ab12';
  // The printer takes the query out of a URL a failure quotes. A marker put into the query first would end the URL there.
  const failure = `GET https://contoso.example/blob?sig=${sig}&extra=Hidden9 failed`;
  const composed = `${composedJson({ ok: false, error: failure })}\n`;
  assert.equal(composed, '{"ok":false,"error":"GET https://contoso.example/blob failed"}\n');
  assert.equal(finishedOutput(composed, { names: true }), composed);
  assert.equal(finishedOutput(`${composedText(failure)}\n`, { names: true }), 'GET https://contoso.example/blob failed\n');
  // A token this process obtained that begins like a key: the guard knows it whole. Read first, its beginning alone would be
  // replaced and its end printed.
  const obtained = 'Ab12Ab12Ab12Ab12Ab12A-TailSecret999';
  noteToken(obtained);
  assert.equal(finishedOutput(`${composedText(`the service repeated AccountKey=${obtained}`)}\n`), 'the service repeated AccountKey=<token>\n');

  // On a stream the step is a wrapper of `write`, put on first — around whatever writer is there — so every guard put on later
  // reads a write before it does. Three writers: a stream of Node's, a host's capture, an object with `write` and nothing else.
  const writers = {
    'a stream.Writable': () => {
      const written = [];
      const stream = new Writable({ write(chunk, encoding, done) { written.push(chunk); done(); } });
      return { stream, written, calls: null };
    },
    'a capture that replaced write()': () => {
      const written = [];
      const calls = [];
      const stream = new Writable({ write(chunk, encoding, done) { done(); } });
      stream.write = function capture(chunk, ...rest) { calls.push([this, ...rest]); written.push(chunk); for (const given of rest) if (typeof given === 'function') given(); return 'the capture\'s own answer'; };
      return { stream, written, calls };
    },
    'an object with write() alone': () => {
      const written = [];
      const calls = [];
      const stream = { write(chunk, ...rest) { calls.push([this, ...rest]); written.push(chunk); for (const given of rest) if (typeof given === 'function') given(); return false; } };
      return { stream, written, calls };
    },
  };
  const shaped = `refused: Authorization: Bearer ${planted('b5: planted, not a real key', 32)}; ?SIG=${sig}\n`;
  let called = 0;
  // What a writer was handed, as text.
  const said = (written) => written.splice(0).map((chunk) => chunk.toString());
  const done = () => { called += 1; };
  for (const [name, make] of Object.entries(writers)) {
    const { stream, written, calls } = make();
    const original = stream.write;
    installLastStep({ names: true }, { out: stream, err: null });
    const stepped = stream.write;
    assert.notEqual(stepped, original, `${name}: the step is on write()`);
    installLastStep({ names: true }, { out: stream, err: null });
    assert.equal(stream.write, stepped, `${name}: put on once`);
    // The receiver, the callback in both forms it is given in, and the answer are the writer's own.
    const answers = [stream.write('{"apiKey":"held under a name"}\n', done), stream.write(`x ?SIG=${sig}\n`, 'utf8', done), stream.write('plain\n')];
    assert.deepEqual(said(written), ['{"apiKey":"<redacted>"}\n', 'x ?SIG=<redacted>\n', 'plain\n'], name);
    if (calls) {
      assert.deepEqual(answers, Array(3).fill(original.call(stream, '')), `${name}: the writer's own answer`);
      written.splice(0);
      assert.deepEqual(calls.splice(0).slice(0, 3), [[stream, done], [stream, 'utf8', done], [stream]], `${name}: the receiver and the arguments`);
    } else {
      assert.deepEqual(answers, [true, true, true], name);
    }
    // Bytes are read as the text they are — a Buffer, a byte array, and a string that spells bytes (`hex`, `base64`). What the
    // step rewrote into bytes is passed on without the encoding it decoded: the writer would decode the bytes again.
    stream.write(Buffer.from(`é ?SIG=${sig} é`));
    stream.write(new Uint8Array(Buffer.from(`?SIG=${sig}`)), done);
    stream.write(Buffer.from(`?SIG=${sig}`).toString('hex'), 'hex', done);
    stream.write(Buffer.from(`?SIG=${sig}`).toString('base64'), 'base64');
    assert.deepEqual(said(written), ['é ?SIG=<redacted> é', '?SIG=<redacted>', '?SIG=<redacted>', '?SIG=<redacted>'], name);
    if (calls) assert.deepEqual(calls.splice(0), [[stream], [stream, done], [stream, done], [stream]], `${name}: a decoded encoding is not passed on`);
    // Bytes the step leaves as they are are passed on as they were given, encoding and all; bytes that are no UTF-8 keep every
    // byte that is not withheld.
    const untouched = Buffer.from('plain bytes');
    stream.write(untouched);
    stream.write(Buffer.from('plain').toString('hex'), 'hex', done);
    if (calls) {
      assert.deepEqual(calls.splice(0), [[stream], [stream, 'hex', done]], name);
      assert.equal(written[0], untouched, `${name}: the very bytes`);
      assert.deepEqual(said(written), ['plain bytes', Buffer.from('plain').toString('hex')], name);
    } else {
      assert.deepEqual(said(written), ['plain bytes', 'plain'], name);
    }
    stream.write(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`?SIG=${sig}`), Buffer.from([0x80])]));
    assert.deepEqual([...written.splice(0)[0]], [0xff, 0xfe, ...Buffer.from('?SIG=<redacted>'), 0x80], name);

    // Every guard put on after the step reads a write before it: a token's shape, and the token this process obtained — whole,
    // and not the 20 characters of it that read as a key.
    guardShapes(stream);
    guardStream(stream);
    assert.notEqual(stream.write, stepped, `${name}: the guards wrap the step`);
    stream.write(shaped, 'utf8', done);
    stream.write(`Could not find AccountKey=${obtained}'. Run again\n`);
    stream.write(Buffer.from(`Could not find AccountKey=${obtained}'. Run again\n`));
    assert.deepEqual(said(written), ['refused: Authorization: Bearer <token>; ?SIG=<redacted>\n', "Could not find AccountKey=<token>'. Run again\n", `Could not find AccountKey=${'*'.repeat(obtained.length)}'. Run again\n`], name);
    // A write the step cannot read is not written: a fixed sentence is, with the caller's callback. (A result nested too deep
    // to be serialised again.)
    const deep = `${'['.repeat(200000)}${']'.repeat(200000)}\n`;
    stream.write(deep, 'utf8', done);
    stream.write(Buffer.from(deep));
    assert.deepEqual(said(written), Array(2).fill('pcf: a text could not be read for credentials before it was written, so it was not written\n'), name);
  }
  // Every callback that was given was called, once: by the writer, or by the stream it is.
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.equal(called, 3 * 7, 'the callbacks');

  // stdout carries the result, read member by member; stderr a text, read as one.
  const [out, err] = [writers['an object with write() alone'](), writers['an object with write() alone']()];
  installLastStep({ names: true }, { out: out.stream, err: err.stream });
  out.stream.write('{"apiKey":"held under a name"}\n');
  err.stream.write('{"apiKey":"an error line that is JSON"}\n');
  assert.deepEqual([said(out.written), said(err.written)], [['{"apiKey":"<redacted>"}\n'], ['{"apiKey":"an error line that is JSON"}\n']]);
  // What has no write() is left alone, and nothing is thrown: there is nothing to put the step on.
  installLastStep({ names: true }, { out: {}, err: null });

  // A command that found the output guard's module loaded before it started leaves both streams as they are.
  const left = writers['an object with write() alone']();
  const leftWrite = left.stream.write;
  installLastStep({ names: true, guardLoadedBeforeEntry: true }, { out: left.stream, err: left.stream });
  assert.equal(left.stream.write, leftWrite);
  left.stream.write('{"apiKey":"as it was"}\n');
  assert.deepEqual(said(left.written), ['{"apiKey":"as it was"}\n']);
});

test('a command asks whether the output guard\'s module was loaded before it, by the module cache and nothing else', () => {
  const guardPath = require.resolve('../host/output-redaction.js');
  const loaded = require.cache[guardPath];
  assert.ok(loaded, 'this test file loaded the guard');
  assert.equal(guardLoadedBeforeEntry(), true);
  try {
    delete require.cache[guardPath];
    assert.equal(guardLoadedBeforeEntry(), false, 'not loaded: the command puts the step on its streams');
    assert.equal(require.cache[guardPath], undefined, 'asking loads nothing');
  } finally {
    require.cache[guardPath] = loaded;
  }
  assert.equal(guardLoadedBeforeEntry(), true);
});

test('the last step reads a string with the encoding that will apply to it: the one given with the write, else the stream\'s own default', async () => {
  const sig = 'Ab12Ab12Ab12Ab12';
  let called = 0;
  const done = () => { called += 1; };
  for (const encoding of ['base64', 'hex', 'base64url']) {
    const spelled = (said) => Buffer.from(said).toString(encoding);
    // A stream of Node's, told that a string with no encoding spells bytes.
    const written = [];
    const stream = new Writable({ write(chunk, given, callback) { written.push(chunk.toString()); callback(); } });
    stream.setDefaultEncoding(encoding);
    installLastStep({ names: true }, { out: null, err: stream });
    stream.write(spelled(`one ?SIG=${sig}\n`));
    stream.write(spelled(`two ?SIG=${sig}\n`), done);
    // An encoding given with the write is the one that applies: a text given as text is read as text.
    stream.write(`three ?SIG=${sig}\n`, 'utf8', done);
    stream.write(spelled(`four ?SIG=${sig}\n`), encoding, done);
    // What the step does not change is passed on as it was given, for the stream to decode.
    stream.write(spelled('plain\n'), done);
    assert.deepEqual(written, ['one ?SIG=<redacted>\n', 'two ?SIG=<redacted>\n', 'three ?SIG=<redacted>\n', 'four ?SIG=<redacted>\n', 'plain\n'], encoding);

    // The same stream behind a capture: what is passed on. Rewritten bytes drop the ENCODING that was given with the string —
    // they would be decoded a second time — and never the callback.
    const calls = [];
    const captured = new Writable({ write(chunk, given, callback) { callback(); } });
    captured.setDefaultEncoding(encoding);
    captured.write = function capture(chunk, ...rest) { calls.push([Buffer.isBuffer(chunk) ? chunk.toString() : chunk, ...rest]); for (const given of rest) if (typeof given === 'function') given(); return true; };
    installLastStep({ names: true }, { out: null, err: captured });
    captured.write(spelled(`one ?SIG=${sig}\n`));
    captured.write(spelled(`two ?SIG=${sig}\n`), done);
    captured.write(spelled(`three ?SIG=${sig}\n`), encoding, done);
    captured.write(spelled('plain\n'), done);
    assert.deepEqual(calls, [['one ?SIG=<redacted>\n'], ['two ?SIG=<redacted>\n', done], ['three ?SIG=<redacted>\n', done], [spelled('plain\n'), done]], encoding);

    // What the step cannot read is replaced by its fixed sentence — as bytes, so that the stream does not decode the sentence.
    const refused = [];
    const out = new Writable({ write(chunk, given, callback) { refused.push(chunk.toString()); callback(); } });
    out.setDefaultEncoding(encoding);
    installLastStep({ names: true }, { out, err: null });
    out.write(spelled(`${'['.repeat(200000)}${']'.repeat(200000)}\n`), done);
    assert.deepEqual(refused, ['pcf: a text could not be read for credentials before it was written, so it was not written\n'], encoding);
  }
  // The byte path still keeps ordinary bytes around a withheld run.
  const text = [];
  const latin = new Writable({ write(chunk, given, callback) { text.push(chunk.toString('latin1')); callback(); } });
  latin.setDefaultEncoding('latin1');
  installLastStep({ names: true }, { out: null, err: latin });
  latin.write(`é ?SIG=${sig}\n`, done);
  assert.deepEqual(text, [`é ?SIG=<redacted>\n`]);
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.equal(called, 3 * 8 + 1, 'every callback that was given was called, once');
});

test('the last step is put on a write() that cannot be assigned, through the property; one that cannot be redefined either is left as it is, and nothing is thrown', () => {
  const key = planted('b6: planted, not a real key', 32);
  const sinkOf = (define) => {
    const written = [];
    const capture = function capture(chunk) { written.push(String(chunk)); return true; };
    const stream = define(capture);
    return { stream, written, capture };
  };
  const own = (descriptor) => (capture) => Object.defineProperty({}, 'write', descriptor(capture));
  const wrappable = {
    'a writable value that cannot be redefined': own((capture) => ({ value: capture, writable: true, configurable: false, enumerable: false })),
    'a read-only value that can be redefined': own((capture) => ({ value: capture, writable: false, configurable: true, enumerable: false })),
    'a getter with no setter': own((capture) => ({ get: () => capture, configurable: true, enumerable: true })),
    // The setter is not used: what it does with a function is the host's own, and the step is put on through the property.
    'a getter and a setter': own((capture) => { let held = capture; return { get: () => (chunk) => held(chunk), set: (given) => { held = given; }, configurable: true, enumerable: true }; }),
    'a getter on the prototype': (capture) => Object.create(Object.defineProperty({}, 'write', { get: () => capture, configurable: false })),
    'a read-only value on the prototype': (capture) => Object.create(Object.defineProperty({}, 'write', { value: capture, writable: false, configurable: false })),
  };
  for (const [name, define] of Object.entries(wrappable)) {
    const { stream, written } = sinkOf(define);
    const before = Object.getOwnPropertyDescriptor(stream, 'write');
    installLastStep({ names: true }, { out: stream, err: null });
    stream.write('{"apiKey":"held under a name"}\n');
    assert.deepEqual(written.splice(0), ['{"apiKey":"<redacted>"}\n'], name);
    const after = Object.getOwnPropertyDescriptor(stream, 'write');
    assert.deepEqual([typeof after.value, after.writable, after.configurable, after.enumerable], ['function', true, before?.configurable ?? true, before?.enumerable ?? true], `${name}: a value that can be assigned with the same descriptor flags`);
    // A guard put on later wraps around the step, by plain assignment: it reads a write first.
    const stepped = stream.write;
    assert.equal(guardShapes(stream), true, name);
    assert.notEqual(stream.write, stepped, name);
    stream.write(`refused: Authorization: Bearer ${key}; ?SIG=${'Ab12'.repeat(4)}\n`);
    assert.deepEqual(written.splice(0), ['refused: Authorization: Bearer <token>; ?SIG=<redacted>\n'], name);
  }
  const fixed = {
    'a read-only value that cannot be redefined': own((capture) => ({ value: capture, writable: false, configurable: false })),
    'a getter that cannot be redefined': own((capture) => ({ get: () => capture, configurable: false })),
    'an object that is frozen': (capture) => Object.freeze({ write: capture }),
    'an object that takes no new property, with write() read-only on its prototype': (capture) => Object.preventExtensions(Object.create(Object.defineProperty({}, 'write', { value: capture, writable: false }))),
  };
  for (const [name, define] of Object.entries(fixed)) {
    const { stream, written, capture } = sinkOf(define);
    installLastStep({ names: true }, { out: stream, err: stream });
    assert.equal(stream.write, capture, `${name}: left as it is`);
    stream.write('{"apiKey":"as it was"}\n');
    assert.deepEqual(written, ['{"apiKey":"as it was"}\n'], name);
  }
});
