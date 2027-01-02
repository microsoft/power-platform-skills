'use strict'; // @test area=hosts layer=entry kind=behaviour
// host/output-redaction.js — the access tokens a process obtained, kept out of everything it writes.
//
// The matcher reads a text as it SPELLS a token (a character itself or a JSON escape of it, with folds between the characters), so these tests hold it against the spellings a service's diagnostic can take, against a plain
// reference that shares none of its code, and against the cost of a large text. The registry, the guard on a stream and the guard on the SDK's workspace storage are held here too; what reaches a process's descriptors and files
// is read from a real process in tests/output-token-boundary.test.js, which is where a guard that is a replaced `process.stdout.write` can be measured.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');
const { spawnSync } = require('node:child_process');
const { redactTokens, needlesOf, guardStream, guardWorkspaceStorage, TOKEN_MARKER } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
const { scrub } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const bundle = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { PARTS, TOKEN, SECRETS } = require('../helpers/synthetic-token.js');
const { leaksIn } = require('../helpers/token-leaks.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const OTHER = ['otherHeaderPartNotARealCredentialAAA', 'otherPayloadPartNotARealCredentialBBB', 'otherSignaturePartNotARealCredentialC'].join('.');
const MARK = '<token>';
const unicode = (char, upper = false) => { const hex = char.charCodeAt(0).toString(16).padStart(4, '0'); return `\\u${upper ? hex.toUpperCase() : hex}`; };

// ── The matcher: a token as a text spells it ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

test('a token is taken out wherever the text has it, whole or by a part of 24 characters or more — exactly what the one scrubber does for a text that spells it plainly', () => {
  assert.equal(redactTokens(`Rejected bearer ${TOKEN} for this write`, [TOKEN]), `Rejected bearer ${MARK} for this write`);
  for (const part of PARTS) assert.equal(redactTokens(`the part ${part} is not valid`, [TOKEN]), `the part ${MARK} is not valid`, part);
  assert.equal(redactTokens(`${TOKEN} and ${TOKEN}`, [TOKEN]), `${MARK} and ${MARK}`);
  assert.equal(redactTokens(`a ${PARTS[0]}.${PARTS[2]} b`, [TOKEN]), `a ${MARK}.${MARK} b`);
  // A part shorter than 24 characters would be taken out of ordinary words, so it is left alone, as the scrubber leaves it.
  const short = 'aaa.bbb.ccc-and-a-longer-opaque-token-value';
  assert.equal(redactTokens('aaa and bbb and ccc', [short]), 'aaa and bbb and ccc');
  assert.equal(redactTokens(`bearer ${short}`, [short]), `bearer ${MARK}`);
  const texts = [`x ${TOKEN} y ${OTHER}`, `${PARTS[1]}${OTHER}`, `[${PARTS[0]}] (${OTHER.split('.')[2]})`, 'no secret here', ''];
  for (const text of texts) assert.equal(redactTokens(text, [TOKEN, OTHER]), [TOKEN, OTHER].reduce((out, token) => scrub(out, token), text), JSON.stringify(text));
});

test('a text that holds no token is the very string it was — whatever else it holds: line breaks, escapes, white space, quotes, a near miss', () => {
  // A near miss of the token spoils each of its parts (a part of 24 characters or more is taken out on its own, so one left whole would be).
  const nearMiss = PARTS.map((part) => `${part.slice(0, 12)}X${part.slice(13)}`).join('.');
  const texts = ['', 'plain', `line one\r\nline two \\u0073 \\/ \\n \\\\r ${nearMiss}`, ' \t\r\n ', PARTS[0].slice(0, 23), `${PARTS[0].slice(0, 23)}x${PARTS[0].slice(23)}`, [...PARTS[0]].reverse().join(''), "'a' +\n 'b' \"c\" `d`"];
  for (const text of texts) assert.equal(redactTokens(text, [TOKEN]), text, JSON.stringify(text));
  assert.equal(redactTokens('anything', []), 'anything', 'no token, nothing to take out');
  assert.equal(redactTokens(`bearer ${TOKEN}`, ['']), `bearer ${TOKEN}`, 'an empty token is no token');
  assert.equal(redactTokens(`bearer ${TOKEN}`, [undefined, null]), `bearer ${TOKEN}`);
  assert.equal(redactTokens(`bearer ${TOKEN}`, undefined), `bearer ${TOKEN}`);
  assert.equal(redactTokens(42, [TOKEN]), 42, 'what is not a text is returned as it is');
});

const FOLDS = ['\r\n ', '\n ', '\r\n\t', '\n', '\r\n', '  \r\n   ', ' ', '\n\n', '\u00a0', '\u2028', '\\r\\n ', '\\n', '\\r\\n\\t', '\\\\r\\\\n ', '\\u000d\\u000a ', '\\u0020'];

test('a token folded onto several lines — the obsolete line folding of RFC 9112 §5.2, a column wrapped at any width, a fold a JSON body spells with escapes — is taken out from its first character to its last', () => {
  for (const fold of FOLDS) {
    for (const width of [1, 8, 76]) {
      const folded = TOKEN.match(new RegExp(`.{1,${width}}`, 'g')).join(fold);
      assert.equal(redactTokens(`Rejected bearer ${folded} for this write`, [TOKEN]), `Rejected bearer ${MARK} for this write`, `${JSON.stringify(fold)} every ${width}`);
    }
  }
  // Each part of the token can be folded on its own, and a text can hold both the folded spelling and the plain one.
  const foldedPart = PARTS[1].match(/.{1,5}/g).join('\r\n ');
  assert.equal(redactTokens(`one ${foldedPart} two ${PARTS[0]} three`, [TOKEN]), `one ${MARK} two ${MARK} three`);
  // The line break before and after the token is not part of it.
  assert.equal(redactTokens(`before\r\n${TOKEN.match(/.{1,9}/g).join('\r\n ')}\r\nafter`, [TOKEN]), `before\r\n${MARK}\r\nafter`);
});

test('a JSON escape in the text — \\u in either case, \\/, the white space \\r \\n \\t \\f, any number of backslashes before it — is read as the character it spells', () => {
  const initials = PARTS.map((part) => `${unicode(part[0])}${part.slice(1)}`).join('.');
  assert.equal(redactTokens(`The supplied literal spelling was ${initials}`, [TOKEN]), `The supplied literal spelling was ${MARK}`);
  for (const upper of [false, true]) {
    const everyThird = [...TOKEN].map((char, i) => (i % 3 === 0 ? unicode(char, upper) : char)).join('');
    assert.equal(redactTokens(`bearer ${everyThird}.`, [TOKEN]), `bearer ${MARK}.`, `upper ${upper}`);
  }
  assert.equal(redactTokens([...TOKEN].map((char) => unicode(char)).join(''), [TOKEN]), MARK);
  // A token that holds a slash (an opaque one can) may be written `\/`.
  const slashed = 'opaque/token/with/slashes/in/it/and-enough-characters';
  assert.equal(redactTokens(`bearer ${slashed.replace(/\//g, '\\/')}`, [slashed]), `bearer ${MARK}`);
  // JSON inside JSON doubles every backslash, and so on: a run of backslashes before an escape letter is one escape.
  for (const backslashes of ['\\', '\\\\', '\\\\\\\\', '\\\\\\']) {
    const nested = [...TOKEN].map((char, i) => (i % 4 === 0 ? `${backslashes}u${char.charCodeAt(0).toString(16).padStart(4, '0')}` : char) + (i % 9 === 0 ? `${backslashes}r${backslashes}n ` : '')).join('');
    assert.equal(redactTokens(`bearer ${nested} end`, [TOKEN]), `bearer ${MARK} end`, `${backslashes.length} backslash(es)`);
  }
  // Folds and escapes in one spelling.
  const both = [...TOKEN].map((char, i) => (i % 5 === 0 ? unicode(char) : char) + (i % 7 === 0 ? '\r\n ' : '')).join('');
  assert.equal(redactTokens(`bearer ${both} end`, [TOKEN]), `bearer ${MARK} end`);
  // A backslash that is not an escape of those is a stray between two characters, which is a fold like any other; a character that is not the token's own is not.
  assert.equal(redactTokens('C:\\path\\u12 and \\x', [TOKEN]), 'C:\\path\\u12 and \\x');
  assert.equal(redactTokens(`${PARTS[0].slice(0, 10)}\\x${PARTS[0].slice(10)}`, [TOKEN]), `${PARTS[0].slice(0, 10)}\\x${PARTS[0].slice(10)}`, 'an `x` inside a token breaks it: it is not the token');
});

test('a long string printed the way util.inspect prints it — the pieces joined by a quote, a plus sign and a line break — is the token too', () => {
  const folded = TOKEN.match(/.{1,8}/g).join('\r\n ');
  for (const [subject, cut] of [[{ error: { message: `Rejected bearer ${folded}` } }, true], [new Error(`top ${folded}`), false], [[`bearer ${folded}`], true], [`bearer ${folded}`, true]]) {
    const printed = util.inspect(subject, { depth: 6 });
    // An Error's own message is part of its stack, which is printed as it is; a string held by anything else is cut after each line break.
    assert.equal(/' \+\n/.test(printed), cut, `inspect ${cut ? 'cut' : 'did not cut'} the string: ${printed}`);
    assert.deepEqual(leaksIn(redactTokens(printed, [TOKEN]), SECRETS), [], printed);
    assert.ok(redactTokens(printed, [TOKEN]).includes(MARK));
  }
  // The same with the other quotes, and only exactly so: a quote that is followed by something else is a quote.
  for (const quote of ["'", '"', '`']) assert.equal(redactTokens(`a ${PARTS[0].slice(0, 20)}${quote} +\n  ${quote}${PARTS[0].slice(20)} b`, [TOKEN]), `a ${MARK} b`, quote);
  assert.equal(redactTokens(`${PARTS[0].slice(0, 20)}' + 'x${PARTS[0].slice(20)}`, [TOKEN]), `${PARTS[0].slice(0, 20)}' + 'x${PARTS[0].slice(20)}`, 'a plus sign with no line break after it joins nothing');
  assert.equal(redactTokens(`${PARTS[0].slice(0, 20)}'\n'${PARTS[0].slice(20)}`, [TOKEN]), `${PARTS[0].slice(0, 20)}'\n'${PARTS[0].slice(20)}`, 'and neither does a line break with no plus sign');
  // A token that itself holds a quote reads it as a character.
  const quoted = "it's-an-opaque-token-with-a-quote-in-it";
  assert.equal(redactTokens(`bearer ${quoted} end`, [quoted]), `bearer ${MARK} end`);
  assert.equal(redactTokens(`bearer it's-an-opaque-token-with-a-quote-in-it' +\n 'x end`, [quoted]), `bearer ${MARK}' +\n 'x end`);
});

test('a long string printed the way util.inspect prints it IN COLOURS — each piece in its own colour codes, the codes between the quote, the plus sign and the line break — is the token too; the codes around it stay', () => {
  const folded = TOKEN.match(/.{1,8}/g).join('\r\n ');
  // A string value is cut after each line break; a key is not.
  const subjects = [
    [{ error: { message: `Rejected bearer ${folded}` } }, true],
    [[`bearer ${folded}`], true],
    [{ list: [{ note: `bearer ${folded}`, other: 'x' }], count: 2 }, true],
    [{ [`bearer ${folded}`]: 1 }, false],
  ];
  for (const [subject, cut] of subjects) {
    const printed = util.inspect(subject, { depth: 6, colors: true });
    assert.match(printed, /\u001b\[\d+m'/, 'in colours');
    assert.equal(/\u001b\[\d+m'[^'\n]*\\r\\n'\u001b\[39m \+\n\s*\u001b\[\d+m'/.test(printed), cut, `inspect ${cut ? 'cut the string and put each piece in colour codes' : 'did not cut it'}: ${JSON.stringify(printed)}`);
    const cleaned = redactTokens(printed, [TOKEN]);
    assert.deepEqual(leaksIn(cleaned, SECRETS), [], JSON.stringify(printed));
    assert.ok(cleaned.includes(MARK), 'the token stood where the marker is');
    assert.equal(util.stripVTControlCharacters(cleaned), redactTokens(util.stripVTControlCharacters(printed), [TOKEN]), 'the same text whether the colours are read away before or after');
  }
  // The string that held the token is still one coloured string: its opening code and its closing one are where they were.
  const one = util.inspect({ error: { message: `Rejected bearer ${folded}` }, other: 'x' }, { depth: 6, colors: true });
  assert.match(redactTokens(one, [TOKEN]), /message: \u001b\[32m'Rejected bearer <token>'\u001b\[39m\n  \},\n  other: \u001b\[32m'x'\u001b\[39m/);
});

test('a terminal colour code between two characters of a token is a fold — a well-formed one, and up to a bound; the codes before and after the token stay', () => {
  const inner = (i) => i % 5 === 2 && i !== 0 && i !== TOKEN.length - 1;
  const coloured = [...TOKEN].map((char, i) => (inner(i) ? `\u001b[${30 + (i % 8)};1m${char}\u001b[39m` : char)).join('');
  assert.equal(redactTokens(`\u001b[31mbearer ${coloured}\u001b[39m end`, [TOKEN]), `\u001b[31mbearer ${MARK}\u001b[39m end`);
  assert.equal(redactTokens(`bearer ${[...TOKEN].join('\u001b')} end`, [TOKEN]), `bearer ${MARK} end`, 'an ESC alone is a fold too');
  assert.equal(redactTokens(`bearer ${[...TOKEN].map((char) => `\u001b[0m${char}`).join('')} end`, [TOKEN]), `bearer \u001b[0m${MARK} end`, 'a code in front of every character');
  // Colour codes and the other folds, in one spelling.
  const last = TOKEN.length - 1;
  const mixed = [...TOKEN].map((char, i) => (i % 3 === 0 ? `\u001b[2m${char}\u001b[22m` : char) + (i < last && i % 7 === 0 ? '\r\n ' : '') + (i < last && i % 11 === 0 ? "'\u001b[39m +\n  \u001b[32m'" : '')).join('');
  assert.equal(redactTokens(`bearer ${mixed} end`, [TOKEN]), `bearer \u001b[2m${MARK} end`, 'the code in front of the first character stays; the one right after it is inside the token');
  assert.equal(redactTokens(`bearer ${mixed} end`, [TOKEN]), reference(`bearer ${mixed} end`, [TOKEN]));
  // Only a code that is well-formed and short is read: anything else is characters, and a token that has them in it is not the token.
  const opaque = 'opaque-token-without-any-dot-in-it';
  const half = opaque.length >> 1;
  assert.equal(redactTokens(`bearer ${opaque.slice(0, half)}\u001b[1;2;3m${opaque.slice(half)} end`, [opaque]), `bearer ${MARK} end`, 'a short code');
  const tooLong = `\u001b[${'1;'.repeat(40)}m`;
  assert.equal(redactTokens(`bearer ${opaque.slice(0, half)}${tooLong}${opaque.slice(half)} end`, [opaque]), `bearer ${opaque.slice(0, half)}${tooLong}${opaque.slice(half)} end`, 'a code of more than 32 parameter bytes is not read');
  // A text with colours and no token is the very string it was.
  const plain = '\u001b[32mgreen\u001b[39m and \u001b[1;31mred\u001b[0m \u001b';
  assert.equal(redactTokens(plain, [TOKEN]), plain);
});

// The synthetic token with its signature starting with a letter that is also the second character of a JSON escape, as a diagnostic that has a literal backslash right before it spells it.
const LEADING = (first) => {
  const signature = `${first}SyntheticSignaturePartNotARealCredential`;
  return { signature, token: `${PARTS[0]}.${PARTS[1]}.${signature}` };
};

test('a backslash right before a part of the token — a literal one, which JSON writes `\\\\` — does not hide the letter after it: `\\n` is a line break or a backslash and an `n`, and both are read', () => {
  for (const first of ['n', 'r', 't', 'f', 'b', 'v', 'u', 'x', 'S', '0', '-', '_']) {
    const { signature, token } = LEADING(first);
    // The span of a letter that begins an escape takes the backslashes with it — it never leaves half of an escape (a JSON `\b` is one as much as `\n`); a stray before any other character stays where it was.
    const begins = 'nrtfbv'.includes(first);
    for (const run of ['\\', '\\\\', '\\\\\\', '\\\\\\\\']) {
      const text = `Rejected signature ${run}${signature} end`;
      assert.equal(redactTokens(text, [token]), `Rejected signature ${begins ? '' : run}${MARK} end`, JSON.stringify(text));
    }
    // As JSON writes a literal backslash: the message is still read, and the JSON is still JSON.
    const json = JSON.stringify({ message: `Rejected signature \\${signature}`, note: 'kept' });
    const cleaned = redactTokens(json, [token]);
    assert.deepEqual(JSON.parse(cleaned), { message: `Rejected signature ${begins ? '' : '\\'}${MARK}`, note: 'kept' }, `${first}: ${cleaned}`);
  }
  // A line break and then a signature that really starts with `n` is read as it is: the fold is the escape, and the `n` is the character.
  const { signature, token } = LEADING('n');
  assert.equal(redactTokens(JSON.stringify(`Rejected\n${signature}`), [token]), JSON.stringify(`Rejected\n${MARK}`));
  assert.deepEqual(JSON.parse(redactTokens(JSON.stringify({ message: `Rejected\n${signature}` }), [token])), { message: `Rejected\n${MARK}` });
  // `\u` and four hex digits, or `\x` and two (util.inspect's escape of a control character), is the character they spell or the characters themselves.
  for (const hexLike of ['u00a1SyntheticSignaturePartNotARealCredential', 'x41SyntheticSignaturePartNotARealCredential']) {
    const hexToken = `${PARTS[0]}.${PARTS[1]}.${hexLike}`;
    assert.equal(redactTokens(`Rejected signature \\${hexLike} end`, [hexToken]), `Rejected signature ${MARK} end`);
    assert.equal(redactTokens(`Rejected signature \\\\${hexLike} end`, [hexToken]), `Rejected signature ${MARK} end`);
  }
  assert.equal(redactTokens(`bearer ${[...TOKEN].map((char, i) => (i % 4 === 2 ? `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}` : char)).join('')} end`, [TOKEN]), `bearer ${MARK} end`, '`\\x..` is the character it spells');
});

test('a backslash between the characters of a token, before every one of them or before some, with folds and escapes and colour codes in the same token, is the token', () => {
  const before = (text, backslashes) => [...text].map((char) => backslashes + char).join('');
  for (const backslashes of ['\\', '\\\\', '\\\\\\']) {
    const text = `bearer ${before(TOKEN, backslashes)} end`;
    const cleaned = redactTokens(text, [TOKEN]);
    assert.deepEqual(leaksIn(cleaned, SECRETS), [], JSON.stringify(text));
    assert.equal(cleaned, reference(text, [TOKEN]));
    assert.ok(cleaned.includes(MARK));
    // Some, before the characters that begin an escape most of all.
    const some = `bearer ${[...TOKEN].map((char, i) => (i % 3 === 0 || 'nrtfu'.includes(char) ? backslashes : '') + char).join('')} end`;
    assert.deepEqual(leaksIn(redactTokens(some, [TOKEN]), SECRETS), []);
    assert.equal(redactTokens(some, [TOKEN]), reference(some, [TOKEN]));
  }
  // One token that has all of them: a stray backslash before a letter that begins an escape, a real escape and a fold in the same token.
  const last = TOKEN.length - 1;
  const mixed = [...TOKEN].map((char, i) => {
    let spelled = char;
    if (i % 4 === 1) spelled = unicode(char);
    if ('nrtfu'.includes(char) && i % 2 === 0) spelled = `\\${spelled}`;
    return spelled + (i < last && i % 6 === 5 ? '\\r\\n ' : '') + (i < last && i % 9 === 8 ? '\u001b[2m' : '');
  }).join('');
  assert.equal(redactTokens(`bearer ${mixed} end`, [TOKEN]), reference(`bearer ${mixed} end`, [TOKEN]));
  assert.equal(redactTokens(`bearer ${mixed} end`, [TOKEN]), `bearer ${MARK} end`);
});

test('the text around a token is kept as it was — multi-byte characters, surrogate pairs, the escapes and white space beside it — and spellings that only touch stay two markers, as plain ones do', () => {
  const text = `Accès refusé 日本語 🧪 \\u00e9 ${TOKEN.match(/.{1,10}/g).join('\n ')} — fin \\/ 🧪`;
  assert.equal(redactTokens(text, [TOKEN]), `Accès refusé 日本語 🧪 \\u00e9 ${MARK} — fin \\/ 🧪`);
  assert.equal(redactTokens(`${TOKEN}${TOKEN}`, [TOKEN]), `${MARK}${MARK}`, 'plain spellings are each taken out, as the one scrubber takes them');
  const folded = TOKEN.match(/.{1,10}/g).join('\n ');
  assert.equal(redactTokens(`${folded}${folded}`, [TOKEN]), `${MARK}${MARK}`, 'and so are folded ones');
  assert.equal(redactTokens(`${TOKEN} ${TOKEN}`, [TOKEN]), `${MARK} ${MARK}`);
  assert.equal(redactTokens(`${TOKEN}\n${OTHER}`, [TOKEN, OTHER]), `${MARK}\n${MARK}`);
  // White space inside a token is ignored wherever it is: a column wrapped with a plain space is the token too.
  assert.equal(redactTokens(`bearer ${PARTS[0].slice(0, 23)} ${PARTS[0].slice(23)} end`, [TOKEN]), `bearer ${MARK} end`);
  // A token that has white space of its own is looked for literally, as the one scrubber looks for it.
  assert.equal(redactTokens('bearer opaque token with spaces in it end', ['opaque token with spaces in it']), `bearer ${MARK} end`);
  assert.equal(redactTokens('bearer opaque\\token\\with\\backslashes\\in it end', ['opaque\\token\\with\\backslashes\\in it']), `bearer ${MARK} end`);
});

// ── JSON stays JSON ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

// A small seeded generator, so a failure names a case that can be run again.
function generator(seed) {
  let state = seed >>> 0;
  const next = () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)] };
}

// The VALUE of a JSON string, as the SDK holds it, with the token in it spelled in one of the ways a diagnostic spells it: whole, a part, folded, with `\uXXXX` left in the decoded text (a body that was JSON inside JSON), and with
// both. The file or the stream then holds what JSON.stringify makes of it — `\r\n` for a fold, `\\u0073` for the left-over escape.
function spelledValue(random) {
  const NOISE = ['a', ' ', '"', '\\', '\\\\', '/', 'u0041', '\n', '\r\n', '\t', 'é', '日', '🧪', "'", ' +\n', '{', ']', ',', ':'];
  const GAPS = ['', '', '', ' ', '\n', '\r\n ', '\t', '\\r\\n', '\\n ', '   '];
  const token = random.pick([TOKEN, OTHER, PARTS[1]]);
  const gapRate = random.next() * 0.5;
  const escapeRate = random.next() * 0.4;
  const spelled = [...token].map((char) => (random.next() < escapeRate ? unicode(char, random.next() < 0.5) : char) + (random.next() < gapRate ? random.pick(GAPS) : '')).join('');
  let around = '';
  for (let i = 0; i < random.int(6); i += 1) around += random.pick(NOISE);
  return `${around}${spelled}${random.pick(NOISE)}`;
}

test('JSON written with a token in it is still JSON when the token is taken out — in a string, in a key, nested, pretty-printed, and JSON inside JSON — and the value no longer holds the token', () => {
  const tokens = [TOKEN, OTHER];
  for (let seed = 1; seed <= 600; seed += 1) {
    const random = generator(seed);
    const document = { list: [spelledValue(random), { [spelledValue(random)]: spelledValue(random), n: 1 }], plain: spelledValue(random), done: true };
    document.inner = JSON.stringify({ message: spelledValue(random), deeper: JSON.stringify({ message: spelledValue(random) }) });
    for (const indent of [undefined, 2]) {
      const written = JSON.stringify(document, null, indent);
      const cleaned = redactTokens(written, tokens);
      let parsed;
      assert.doesNotThrow(() => { parsed = JSON.parse(cleaned); }, `seed ${seed}, indent ${indent}: ${cleaned}`);
      assert.deepEqual(leaksIn(cleaned, [TOKEN, ...PARTS]), [], `seed ${seed}: ${cleaned}`);
      assert.equal(Object.keys(parsed).length, 4, 'the document keeps its shape');
      assert.equal(parsed.done, true);
    }
  }
});

// ── The matcher against an exact reference ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

// The text read into REGIONS, each a list of the ways it can be read — a way is the characters it spells, none at all for a fold — and every alignment of a needle followed through them with no limit on how many readings
// are followed at once. It shares no code with the module; what it holds is the specification:
//   a backslash run (any length) and then `u` and four hex digits  → the character they spell (nothing if it is white space), or the literal `u` and the four digits
//   a backslash run and then `x` and two hex digits                 → the character they spell (nothing if it is white space), or the literal `x` and the two digits
//   a backslash run and then `/`                                    → `/`
//   a backslash run and then `b` `f` `n` `r` `t` or `v`             → nothing (a control character or white space), or the literal letter
//   a backslash run and anything else, or the end of the text       → nothing: a stray backslash between two characters of a token is a fold
//   a terminal colour code (ESC [ and up to 32 bytes of 0x20–0x3f and a byte of 0x40–0x7e), or an ESC alone → nothing
//   white space → nothing; a quote that is no character of a needle and starts `util.inspect`'s join of the pieces of a long string (a quote, a plus sign and a line break, the colour codes and the indentation
//   between them) → nothing
//   anything else → itself
// A match is spelled from the first region it reads a character of to the last: the whole regions, which is what keeps half an escape from being left behind.
const COLOUR = '\\x1b\\[[\\x20-\\x3f]{0,32}[\\x40-\\x7e]';
function regionsOf(text, alphabet) {
  const regions = [];
  for (let i = 0; i < text.length;) {
    const begin = i;
    const char = text[i];
    let alternatives = [[char]];
    let end = i + 1;
    if (char === '\\') {
      end = i;
      while (text[end] === '\\') end += 1;
      const letter = text[end];
      const hex = text.slice(end + 1, end + 5);
      const two = text.slice(end + 1, end + 3);
      if (letter === 'u' && /^[0-9a-fA-F]{4}$/.test(hex)) {
        const decoded = String.fromCharCode(parseInt(hex, 16));
        alternatives = [/\s/.test(decoded) ? [] : [decoded], ['u', ...hex]];
        end += 5;
      } else if (letter === 'x' && /^[0-9a-fA-F]{2}$/.test(two)) {
        const decoded = String.fromCharCode(parseInt(two, 16));
        alternatives = [/\s/.test(decoded) ? [] : [decoded], ['x', ...two]];
        end += 3;
      } else if (letter === '/') {
        alternatives = [['/']];
        end += 1;
      } else if (letter !== undefined && 'bfnrtv'.includes(letter)) {
        alternatives = [[], [letter]];
        end += 1;
      } else {
        alternatives = [[]];
      }
    } else if (char === '\u001b') {
      const colour = new RegExp(`^${COLOUR}`).exec(text.slice(i, i + 40));
      alternatives = [[]];
      end = i + (colour ? colour[0].length : 1);
    } else if (/\s/.test(char)) {
      alternatives = [[]];
    } else if ("\"'`".includes(char) && !alphabet.has(char)) {
      const between = `(?:[ \\t]|${COLOUR})*`;
      const join = new RegExp(`^${char}${between}\\+${between}\\r?\\n${between}${char}`).exec(text.slice(i));
      if (join) {
        alternatives = [[]];
        end = i + join[0].length;
      }
    }
    regions.push({ begin, end, alternatives });
    i = end;
  }
  return regions;
}

function reference(text, tokens) {
  const needles = [...new Set(tokens.filter(Boolean).flatMap((token) => needlesOf(token)))].filter((needle) => !/[\s\\\u001b]/.test(needle));
  const regions = regionsOf(text, new Set(needles.join('')));
  const spans = [];
  for (const needle of needles) {
    // `alive` maps how many characters of the needle an alignment has spelled to where the earliest such alignment began: of two alignments in the same state only the earlier one can make a longer match, and the
    // spans of two that end together merge into the longer.
    let alive = new Map();
    for (const region of regions) {
      const after = new Map();
      for (const alternative of region.alternatives) {
        let current = new Map(alive);
        for (const char of alternative) {
          const next = new Map();
          const keep = (state, began) => { if (!next.has(state) || began < next.get(state)) next.set(state, began); };
          for (const [state, began] of [...current, [0, region.begin]]) {
            if (needle[state] !== char) continue;
            if (state + 1 === needle.length) spans.push([began, region.end]);
            else keep(state + 1, began);
          }
          current = next;
        }
        for (const [state, began] of current) if (!after.has(state) || began < after.get(state)) after.set(state, began);
      }
      alive = after;
    }
  }
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span[0] < last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push([...span]);
  }
  let out = '';
  let at = 0;
  for (const [start, end] of merged) { out += text.slice(at, start) + MARK; at = end; }
  out += text.slice(at);
  return tokens.filter((token) => token && needlesOf(token).some((needle) => /[\s\\\u001b]/.test(needle))).reduce((current, token) => scrub(current, token), out);
}

test('the matcher agrees with an exact reference over a few thousand random texts: tokens spelled with folds, escapes, stray backslashes, colour codes and continuations, near misses, noise, and three tokens at once', () => {
  const NOISE = ['a', 'Z', '0', '9', '.', '-', '_', '/', ' ', '\n', '\r\n', '\t', '\\', '\\\\', 'u', '0073', '\\u0041', '\\/', '\\n', '\\\\r', 'é', '日', '🧪', '<token>', 'Bearer ', '"', "'", "' +\n '", '{', '}', '\u00a0',
    '\u001b[32m', '\u001b[39m', '\u001b', '\\q', '\\\\\\n', "'\u001b[39m +\n  \u001b[32m'", 'n', 'r', 't', 'f', 'b', 'v', 'x', '\\b', '\\v', '\\x41', '\\x0B', '\\\\x7a', 'x0'];
  const GAPS = ['', '', '', ' ', '\n', '\r\n ', '\t', '\\r\\n', '\\n ', '\n\n', '   ', "' +\n  '", '\\\\r\\\\n ', '\\u000a',
    '\u001b[32m', '\u001b[39m', '\u001b[1;32m\u001b[4m', "'\u001b[39m +\n  \u001b[32m'", '\\', '\\\\', '\\q', '\\\\\\', '\u001b', '\\b', '\\x0b', '\\v'];
  const STRAYS = ['\\', '\\', '\\\\', '\\\\\\'];
  const tokens = [TOKEN, OTHER, 'aaa.bbb.ccc-and-a-longer-opaque-token-value'];
  for (let seed = 1; seed <= 3000; seed += 1) {
    const random = generator(seed);
    let text = '';
    for (let piece = 0; piece < 1 + random.int(6); piece += 1) {
      const roll = random.next();
      if (roll < 0.45) {
        const token = random.pick(tokens);
        const chars = [...(random.next() < 0.3 ? token.split('.')[random.int(3)] : token)];
        if (random.next() < 0.2) chars[random.int(chars.length)] = 'Q';
        const gapRate = random.next() * 0.5;
        const escapeRate = random.next() * 0.3;
        const strayRate = random.next() < 0.5 ? 0 : random.next() * 0.3;
        text += chars.map((char) => {
          let spelled = char;
          if (random.next() < escapeRate) spelled = `${random.next() < 0.3 ? '\\\\' : ''}${unicode(char, random.next() < 0.5)}`;
          else if (char === '/' && random.next() < 0.5) spelled = '\\/';
          if (random.next() < strayRate) spelled = random.pick(STRAYS) + spelled;
          return spelled + (random.next() < gapRate ? random.pick(GAPS) : '');
        }).join('');
      } else {
        for (let i = 0; i < 1 + random.int(8); i += 1) text += random.pick(NOISE);
      }
    }
    assert.equal(redactTokens(text, tokens), reference(text, tokens), `seed ${seed}: ${JSON.stringify(text)}`);
  }
});

// ── Cost ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

test('past its bound of readings followed at once the search does not guess which to drop — it fails, and a guarded stream writes a notice and not the text; a real token never comes near the bound', () => {
  // A needle that is one letter 300 times, against a text in which every escape may be that letter or nothing: every count of letters so far is a reading that is alive. Only a text made for the needle does this.
  const needle = `${'n'.repeat(300)}Z`;
  const crafted = `${'\\n'.repeat(400)}Z`;
  assert.throws(() => redactTokens(crafted, [needle]), (error) => error instanceof RangeError && /too many ways to read a token/.test(error.message));
  const stream = fakeStream();
  guardStream(stream, (text) => redactTokens(text, [needle]));
  stream.write(crafted);
  assert.equal(stream.chunks.length, 1);
  assert.match(stream.chunks[0], /^\[output withheld/, 'fail closed: what could not be checked is not written');
  // The search is whole again after the failure, with the same prepared needles.
  assert.equal(redactTokens(`a ${needle} b`, [needle]), `a ${MARK} b`);
  // Just under the bound: followed to the end, and the match found.
  const fits = `${'n'.repeat(120)}Z`;
  assert.equal(redactTokens(`${'\\n'.repeat(150)} ${fits}`, [fits]), `${'\\n'.repeat(150)} ${MARK}`);
  assert.equal(redactTokens(`${'\\n'.repeat(119)}nZ`, [fits]), MARK, 'the escapes read as the letters they are: the needle');
  // The synthetic token, spelled with every escape that can be read two ways, among text that is nothing but such escapes: far below the bound.
  const { token } = LEADING('n');
  const noisy = `${'\\n\\t\\b\\f\\r\\v\\u006e\\x6e'.repeat(20000)}${[...token].map((char) => `\\n${char}`).join('')}${'\\n'.repeat(20000)}`;
  assert.equal(redactTokens(noisy, [token]).endsWith(`${MARK}${'\\n'.repeat(20000)}`), true);
});

test('a token is found in a text of any size in time that grows with the text — a long text, a text that is nearly the token over and over, a long run of backslashes, and a text full of tokens', (t) => {
  const filler = 'The platform answered with a diagnostic that says nothing about credentials.\r\n';
  const big = filler.repeat(30000);
  const middle = big.length / 2;
  const started = Date.now();
  assert.equal(redactTokens(`${big.slice(0, middle)}${TOKEN.match(/.{1,50}/g).join('\r\n ')}${big.slice(middle)}`, [TOKEN]), `${big.slice(0, middle)}${MARK}${big.slice(middle)}`);
  assert.equal(redactTokens(big, [TOKEN]), big);
  // The text that is the needle's first 2,999 characters over and over: a matcher that restarts at every character takes seconds on it.
  const needle = `${'a'.repeat(2999)}Z`;
  const nearly = 'a'.repeat(65536);
  assert.equal(redactTokens(nearly, [needle]), nearly);
  assert.equal(redactTokens(`${nearly}${needle}`, [needle]), `${nearly}${MARK}`);
  // A run of backslashes is read once, as one item, and not again from each of them.
  const slashes = '\\'.repeat(2000000);
  assert.equal(redactTokens(`${slashes}${TOKEN}${slashes}`, [TOKEN]), `${slashes}${MARK}${slashes}`);
  assert.equal(redactTokens(`${slashes}n${slashes}u00${slashes}`, [TOKEN]), `${slashes}n${slashes}u00${slashes}`);
  // Fifty thousand tokens in one text.
  assert.equal(redactTokens(`${TOKEN}\n`.repeat(50000), [TOKEN]), `${MARK}\n`.repeat(50000));
  t.diagnostic(`${Date.now() - started} ms for all of the above`);
  assert.ok(Date.now() - started < 20000, 'a linear scan: tens of megabytes and the worst case of a restarting one finish in a moment');
});

// The signature of the synthetic token starts with `n`, so every `\n` of a text could be the first character of it: the worst text for the readings that follow both ways.
test('a backslash that can be read two ways and a colour code cost no more than the rest — a text of nothing else, one in which every escape could begin a match, a needle of one letter over and over, a code that never ends — in time that grows with the text', (t) => {
  const started = Date.now();
  const { signature, token } = LEADING('n');
  const escapes = '\\n'.repeat(1000000);
  assert.equal(redactTokens(escapes, [token]), escapes);
  const half = '\\n'.repeat(500000);
  assert.equal(redactTokens(`${half}Rejected signature \\${signature}${half}`, [token]), `${half}Rejected signature ${MARK}${half}`);
  // A needle that is `n` sixty times and then a `Z`: after each `\n` there is a reading in which it is the next `n`, and the readings that are alive could all be extended by the next one.
  const needle = `${'n'.repeat(60)}Z`;
  assert.equal(redactTokens(escapes, [needle]), escapes);
  assert.equal(redactTokens(`${escapes}${needle}${escapes}`, [needle]), `${escapes}${MARK}${escapes}`);
  assert.equal(redactTokens(`${'\\n'.repeat(30)}${needle}`, [needle]), `${'\\n'.repeat(30)}${MARK}`, 'the same on a text that is short enough to be followed in every way');
  const stray = '\\'.repeat(1000000);
  assert.equal(redactTokens(`${stray}${token}${stray}`, [token]), `${stray}${MARK}${stray}`);
  assert.equal(redactTokens(`\\n${'\\'.repeat(1000)}n`.repeat(1000), [token]), `\\n${'\\'.repeat(1000)}n`.repeat(1000));
  // Colour codes: a million of them, a million starts of one, and one that has a million parameters and no end.
  assert.equal(redactTokens('\u001b[0m'.repeat(1000000), [TOKEN]), '\u001b[0m'.repeat(1000000));
  assert.equal(redactTokens('\u001b['.repeat(1000000), [TOKEN]), '\u001b['.repeat(1000000));
  assert.equal(redactTokens(`\u001b[${'1;'.repeat(1000000)}`, [TOKEN]), `\u001b[${'1;'.repeat(1000000)}`);
  assert.equal(redactTokens(`${'\u001b[0m'.repeat(100000)}${TOKEN}${'\u001b[0m'.repeat(100000)}`, [TOKEN]), `${'\u001b[0m'.repeat(100000)}${MARK}${'\u001b[0m'.repeat(100000)}`);
  t.diagnostic(`${Date.now() - started} ms for all of the above`);
  assert.ok(Date.now() - started < 30000, 'a linear scan: the readings that are followed are bounded, and a text that is nothing but ways to read it finishes in a moment');
});

// ── The list of what is taken out of a token ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

test('needlesOf is the one list of what is taken out of a token: the token and each dot-separated part of 24 characters or more, longest first, once each', () => {
  assert.deepEqual(needlesOf(TOKEN), [TOKEN, PARTS[2], PARTS[1], PARTS[0]]);
  assert.deepEqual(needlesOf('aaa.bbb.ccc-and-a-longer-opaque-token-value'), ['aaa.bbb.ccc-and-a-longer-opaque-token-value', 'ccc-and-a-longer-opaque-token-value']);
  assert.deepEqual(needlesOf('opaque-token-without-any-dot-in-it'), ['opaque-token-without-any-dot-in-it']);
  assert.deepEqual(needlesOf(`${PARTS[0]}.${PARTS[0]}`), [`${PARTS[0]}.${PARTS[0]}`, PARTS[0]]);
  assert.equal(TOKEN_MARKER, MARK);
});

// ── The registry, in a process of its own: it is process-wide, and noting a token guards the streams ───────────────────────────────────────────────────────────

const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');
function inChild(source, env = {}) {
  const run = spawnSync(process.execPath, ['-e', source], { cwd: SCRIPTS, encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', ...env } });
  assert.equal(run.status, 0, run.stderr);
  return run;
}

test('a token is noted once, the first time installs the guards, and a value shorter than 16 characters is no token', () => {
  const run = inChild(`
    const writeBefore = [process.stdout.write, process.stderr.write];
    const listenersBefore = process.listenerCount('uncaughtException');
    const r = require('./host/output-redaction.js');
    const states = [];
    states.push(r.redactOutput('bearer ${TOKEN}'));
    r.noteToken('short-token'); r.noteToken(42); r.noteToken(undefined);
    states.push(r.obtainedTokens().length, process.stdout.write === writeBefore[0], process.listenerCount('uncaughtException') === listenersBefore);
    r.noteToken('${TOKEN}'); r.noteToken('${TOKEN}'); r.noteToken('${OTHER}');
    const after = [process.stdout.write !== writeBefore[0], process.stderr.write !== writeBefore[1], process.listenerCount('uncaughtException') === listenersBefore + 1];
    r.noteToken('${TOKEN}');
    require('node:fs').writeSync(1, JSON.stringify({ states, tokens: r.obtainedTokens().length, after, wrappedOnce: process.stdout.write.name, cleaned: r.redactOutput('bearer ${TOKEN} and ${OTHER}'), bytes: r.redactOutput(Buffer.from('${TOKEN}')).toString(), number: r.redactOutput(7) }));
  `);
  const out = JSON.parse(run.stdout);
  assert.deepEqual(out.states, ['bearer ' + TOKEN, 0, true, true], 'before a token is noted: nothing is cleaned, nothing is guarded, no listener is added');
  assert.equal(out.tokens, 2, 'two different tokens, each once');
  assert.deepEqual(out.after, [true, true, true], 'after the first: both streams are guarded and the process gets one handler for an error that ends it');
  assert.equal(out.wrappedOnce, 'writeWithoutTokens');
  assert.equal(out.cleaned, `bearer ${MARK} and ${MARK}`);
  assert.equal(out.bytes, TOKEN, 'bytes are passed as they are');
  assert.equal(out.number, 7);
});

test('a process that never notes a token is untouched: no stream is wrapped, no listener is added — loading the plugin\'s auth and client modules does not note one', () => {
  const run = inChild(`
    const before = [process.stdout.write, process.stderr.write, process.listenerCount('uncaughtException')];
    require('./host/dataverse-auth.js'); require('./host/sdk-http-client.js'); require('./host/maker-sdk.js'); require('./host/safe-fs.js');
    const { getAuthToken } = require('./host/dataverse-auth.js');
    const missing = getAuthToken('https://contoso.crm.dynamics.com', { exec: () => { throw new Error('az is not here'); } });
    const r = require('./host/output-redaction.js');
    require('node:fs').writeSync(1, JSON.stringify({ same: process.stdout.write === before[0] && process.stderr.write === before[1], listeners: process.listenerCount('uncaughtException') === before[2], missing, tokens: r.obtainedTokens().length }));
  `);
  assert.deepEqual(JSON.parse(run.stdout), { same: true, listeners: true, missing: null, tokens: 0 });
});

test('a token read from the Azure CLI — synchronously or not — and a token a client sends are noted; one that is not a token is not', async () => {
  const run = inChild(`
    (async () => {
      const auth = require('./host/dataverse-auth.js');
      const r = require('./host/output-redaction.js');
      const { createAzHttpClient } = require('./host/sdk-http-client.js');
      const seen = [];
      const url = 'https://contoso.crm.dynamics.com';
      seen.push(auth.getAuthToken(url, { exec: () => '${TOKEN}\\n' }) === '${TOKEN}', r.obtainedTokens().length);
      seen.push(await auth.getPowerAppsTokenAsync({ execFile: (cmd, args, options, done) => { done(null, '${OTHER}\\n'); return {}; } }) === '${OTHER}', r.obtainedTokens().length);
      const client = createAzHttpClient(url, { getToken: () => 'sent-by-a-client-and-long-enough', request: async () => ({ statusCode: 200, headers: {}, body: '{}' }) });
      await client.get(url + '/api/data/v9.2/WhoAmI');
      seen.push(r.obtainedTokens().includes('sent-by-a-client-and-long-enough'));
      await auth.dataverseRequest(url, 'GET', 'WhoAmI', null, { getToken: () => 'sent-by-dataverse-request-long', request: async () => ({ statusCode: 200, body: '{}' }) });
      seen.push(r.obtainedTokens().includes('sent-by-dataverse-request-long'));
      await client.get(url + '/api/data/v9.2/WhoAmI');
      auth.getAuthToken(url, { exec: () => 'short' });
      seen.push(r.obtainedTokens().length);
      require('node:fs').writeSync(1, JSON.stringify(seen));
    })();
  `);
  assert.deepEqual(JSON.parse(run.stdout), [true, 1, true, 2, true, true, 4], 'both reads from the Azure CLI, and both clients, note what they sent; a short value is no token');
});

// ── The error that ends the process ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

test('the handler for an error that ends the process is added only when nothing else handles one, and leaves the decision to a handler that is added after it', () => {
  const { guardFatalErrors } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
  const other = () => {};
  process.on('uncaughtException', other);
  try {
    const before = process.listenerCount('uncaughtException');
    assert.equal(guardFatalErrors(), false, 'a process that already has a handler (a test runner has one) keeps it alone');
    assert.equal(process.listenerCount('uncaughtException'), before);
  } finally {
    process.off('uncaughtException', other);
  }
  const run = inChild(`
    require('./host/output-redaction.js').noteToken('${TOKEN}');
    process.on('uncaughtException', (error) => { process.stdout.write('the host handled: ' + error.message + '\\n'); });
    setTimeout(() => { throw new Error('bearer ${TOKEN}'); }, 1);
    setTimeout(() => process.stdout.write('and the process went on\\n'), 50);
  `);
  assert.equal(run.stdout, `the host handled: bearer ${MARK}\nand the process went on\n`, 'the host\'s handler ran, its text was cleaned by the guard on stdout, and the process was not ended by the guard');
  assert.equal(run.stderr, '', 'and the guard printed nothing');
});

// ── A guard on a stream ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const fakeStream = () => {
  const stream = { chunks: [], writes: [], write(chunk, ...rest) { this.chunks.push(chunk); this.writes.push(rest); return 'returned'; } };
  return stream;
};
const redactToken = (text) => redactTokens(text, [TOKEN]);

test('a guarded stream is given the text with the token taken out — and everything else as it was: the encoding, the callback, what write returns, the receiver', () => {
  const stream = fakeStream();
  assert.equal(guardStream(stream, redactToken), true);
  const done = () => {};
  assert.equal(stream.write(`bearer ${TOKEN}\n`, 'utf8', done), 'returned');
  assert.deepEqual(stream.chunks, [`bearer ${MARK}\n`]);
  assert.deepEqual(stream.writes, [['utf8', done]]);
  stream.write('no token\n');
  assert.deepEqual(stream.chunks, [`bearer ${MARK}\n`, 'no token\n']);
  assert.equal(stream.write.name, 'writeWithoutTokens');
});

test('a guarded stream passes bytes and text that is not text as they are, and says so when it is already guarded or is no stream', () => {
  const stream = fakeStream();
  assert.equal(guardStream(stream, redactToken), true);
  const bytes = Buffer.from(`bearer ${TOKEN}`);
  stream.write(bytes);
  stream.write(new Uint8Array([1, 2, 3]));
  stream.write(Buffer.from(TOKEN).toString('hex'), 'hex');
  stream.write(Buffer.from(TOKEN).toString('base64'), 'base64');
  stream.write(`bearer ${TOKEN}`, 'latin1');
  assert.equal(stream.chunks[0], bytes, 'a Buffer is the very Buffer: a test runner\'s frames are bytes');
  assert.deepEqual([...stream.chunks[1]], [1, 2, 3]);
  assert.equal(stream.chunks[2], Buffer.from(TOKEN).toString('hex'));
  assert.equal(stream.chunks[3], Buffer.from(TOKEN).toString('base64'));
  assert.equal(stream.chunks[4], `bearer ${MARK}`, 'a text in another text encoding is a text');
  assert.equal(guardStream(stream, redactToken), false, 'wrapped once');
  assert.equal(guardStream({}, redactToken), false);
  assert.equal(guardStream(null, redactToken), false);
  assert.equal(guardStream({ write: 3 }, redactToken), false);
});

test('a guard that cannot clean a text writes a notice and not the text; the guard sits where the stream\'s own write was, so a caller that wraps it wraps it whole', () => {
  const stream = fakeStream();
  guardStream(stream, () => { throw new Error('the matcher failed'); });
  stream.write(`bearer ${TOKEN}`);
  assert.equal(stream.chunks.length, 1);
  assert.match(stream.chunks[0], /^\[output withheld/);
  assert.ok(!stream.chunks[0].includes(TOKEN));
  // A caller that swaps `write` swaps the guard, and one that wraps it keeps it.
  const wrapped = fakeStream();
  guardStream(wrapped, redactToken);
  const guarded = wrapped.write;
  wrapped.write = function wrapper(chunk, ...rest) { return guarded.call(this, `<${chunk}>`, ...rest); };
  wrapped.write(`bearer ${TOKEN}`);
  assert.deepEqual(wrapped.chunks, [`<bearer ${MARK}>`]);
});

// ── A guard on the SDK's workspace ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

test('a guarded workspace storage writes every text with the token taken out, and is the storage in everything else — its folder, its paths, its class, its other methods', async () => {
  const dir = makeTempDir('workspace-guard-');
  const storage = bundle.createNodeWorkspaceStorage(dir);
  const guarded = guardWorkspaceStorage(storage, redactToken);
  assert.notEqual(guarded, storage);
  await guarded.writeTextAtomic(['forms', 'one.json'], JSON.stringify({ label: `Rejected bearer ${TOKEN.match(/.{1,8}/g).join('\r\n ')}`, [TOKEN]: 1 }));
  const written = fs.readFileSync(path.join(dir, 'forms', 'one.json'), 'utf8');
  assert.deepEqual(leaksIn(written, SECRETS), []);
  assert.deepEqual(JSON.parse(written), { label: `Rejected bearer ${MARK}`, [MARK]: 1 });
  assert.equal(await guarded.readText(['forms', 'one.json']), written, 'what is read is what is on disk');
  assert.equal(await guarded.exists(['forms', 'one.json']), true);
  assert.equal(guarded.getRoot(), dir);
  assert.equal(guarded.pathFor(['forms', 'one.json']), path.join(dir, 'forms', 'one.json'));
  assert.ok(guarded instanceof bundle.NodeFileSystemStorage, 'the SDK\'s own look for a file-system storage still finds one');
  await guarded.writeTextAtomic(['forms', 'two.json'], '{"plain":true}');
  assert.equal(fs.readFileSync(path.join(dir, 'forms', 'two.json'), 'utf8'), '{"plain":true}', 'a text that holds no token is written as it is');
  await guarded.deleteFile(['forms', 'two.json']);
  assert.equal(fs.existsSync(path.join(dir, 'forms', 'two.json')), false);
  for (const value of [null, undefined, 'storage', {}, { writeTextAtomic: 3 }]) assert.equal(guardWorkspaceStorage(value, redactToken), value, 'what is no storage is returned as it is');
});

// A valid WorkspaceStorage may keep its state in `#private` fields, which a method reads only on the object it was made for: the wrapper must run every member it does not judge on the STORAGE, never on itself.
class PrivateStorage {
  #files = new Map();
  #label = 'private';
  get label() { return this.#label; }
  get size() { return this.#files.size; }
  async readText(key) { return this.#files.get(key.join('/')) ?? null; }
  async writeTextAtomic(key, text) { this.#files.set(key.join('/'), text); }
  async exists(key) { return this.#files.has(key.join('/')); }
  async ensureContainer() { this.#files.size; }
  async deleteFile(key) { this.#files.delete(key.join('/')); }
  async deleteByPrefix(prefix) { for (const name of [...this.#files.keys()]) if (name.startsWith(prefix.join('/'))) this.#files.delete(name); }
}

test('a guarded workspace storage whose methods keep private state still works — every member but the writer runs on the storage itself, an accessor too — and what it writes is clean', async () => {
  const storage = new PrivateStorage();
  const guarded = guardWorkspaceStorage(storage, redactToken);
  assert.notEqual(guarded, storage);
  await guarded.writeTextAtomic(['a.json'], JSON.stringify({ message: `Rejected bearer ${TOKEN.match(/.{1,8}/g).join('\r\n ')}` }));
  await guarded.writeTextAtomic(['b.json'], '{"plain":true}');
  assert.deepEqual(JSON.parse(await storage.readText(['a.json'])), { message: `Rejected bearer ${MARK}` }, 'the storage holds the clean text');
  assert.equal(await storage.readText(['b.json']), '{"plain":true}');
  assert.equal(await guarded.readText(['a.json']), await storage.readText(['a.json']));
  assert.equal(await guarded.exists(['b.json']), true);
  assert.equal(await guarded.ensureContainer(), undefined);
  assert.equal(guarded.size, 2, 'an accessor reads the storage\'s private state');
  assert.equal(guarded.label, 'private');
  await guarded.deleteByPrefix(['a']);
  assert.equal(await storage.exists(['a.json']), false);
  await guarded.deleteFile(['b.json']);
  assert.equal(guarded.size, 0);
  assert.ok(guarded instanceof PrivateStorage, 'and it is still one');
  assert.ok('readText' in guarded && !('nothing' in guarded));
  assert.equal(guarded.nothing, undefined);
});

test('REAL BUNDLE: the SDK made by the factory works over a storage whose methods keep private state — as it does made by the bundle — and writes its manifest through it', async () => {
  const { createMakerSdk } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  // Every verb a real HttpClient has: the SDK refuses, when it is made, a client without get, post, patch and delete.
  const none = async () => { throw new Error('no service call is expected'); };
  const httpClient = { get: none, post: none, patch: none, delete: none };
  for (const [label, create] of [['the bundle', bundle.createMakerSdk], ['the factory', createMakerSdk]]) {
    const storage = new PrivateStorage();
    const sdk = create({ workspaceStorage: storage, instanceUrl: 'https://contoso.crm.dynamics.com', httpClient });
    await sdk.initWorkspace();
    assert.equal(await storage.exists(['manifest.json']), true, `${label}: the manifest is written`);
  }
});
