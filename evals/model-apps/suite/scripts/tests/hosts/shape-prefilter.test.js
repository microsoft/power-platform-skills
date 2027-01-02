'use strict'; // @test area=hosts layer=entry kind=behaviour
// The build command's own printers skip the token-shape grammar for a string that holds no word any rule of the grammar's `data` or `stream` form needs
// (engine/contract/token-shapes.js mayHoldShape), and only they: host/output-redaction.js binds that once, while `node build-model-app.js` is still loading as
// the process's main module, and keeps it to its own serialisation of a result and its own two streams. Every other caller, serialiser, form and export reads
// every string as before, and the printed bytes are the same either way. The offline plan's own result, plain data the command made, is serialised once and that
// text read whole (readWholeOnce, mayHoldInResult): printed as it was read, or dropped and the result read string by string.
// How it is shown:
//   - the words are DERIVED from the rule sources here: every rule of the two forms has a run of fixed items that spells one of them in every way it can;
//   - children run the real command line with a probe preloaded (`--require`) that counts full grammar scans (by regular expression) and looks for the words
//     (each look begins with the first word), and records every file opened, read or written, clock, random id, port, request and child: a BOUND child is the
//     command itself; an UNBOUND twin loads the same host module first, from the preload, so the binding is never made. At exit the probe replays what was
//     written through the stream guard the command puts on, and reads the same inputs through the printers in both children, each call measured on its own.
// Every value below is synthetic (helpers/synthetic-token.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');
const { spawn } = require('node:child_process');
const { REPO_ROOT, PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { generate, ENVIRONMENT } = require('../helpers/memory-budget.js');
const { SHAPED_JWT, SHAPED_OPAQUE, SHAPED_KEY, STORAGE_SIGNATURE } = require('../helpers/synthetic-token.js');
// The helper's opaque value spells `Bearer`, one of the words; a value inside a positive must hold no word but its rule's.
const OPAQUE = SHAPED_OPAQUE.replace('Bearer', 'Shape');

// A long opaque run, which holds no word.
const GENERATED = 'Fak3~N0t.1A~R3al-Va1ue_7x';

const productOf = (root) => [path.join(root, 'engine', 'contract', 'token-shapes.js'), path.join(root, 'scripts', 'host', 'output-redaction.js'), path.join(root, 'engine', 'contract', 'output-redaction.js')];
const PRODUCT = productOf(PLUGIN_ROOT);
const PCF_PRODUCT = productOf(path.join(REPO_ROOT, 'plugins', 'pcf'));
const [SHAPES_FILE, HOST_FILE] = PRODUCT;
const BUILD = path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js');
const shapes = require(SHAPES_FILE);

// The module's own bindings, read from a second evaluation of its source, so nothing it exports is widened for a test.
function internals(file) {
  const copy = new Module(file, null);
  copy.filename = file;
  copy.paths = Module._nodeModulePaths(path.dirname(file));
  const names = ['FORMS', 'EXACT_WORDS', 'FOLDED_WORDS', 'CS_KEYS', 'CS_DISTINCT', 'FORM_KEYS', 'OAUTH_NAMES', 'FORMATS', 'ISSUED', 'ESCAPED'];
  copy._compile(`${fs.readFileSync(file, 'utf8')}\n;module.exports = { ${names.map((n) => `${n}: typeof ${n} === 'undefined' ? undefined : ${n}`).join(', ')} };`, file);
  return copy.exports;
}
const INTERNALS = internals(SHAPES_FILE);
const WORDS = { exact: INTERNALS.EXACT_WORDS, folded: INTERNALS.FOLDED_WORDS };

// A regular expression's source as the items it matches in order: an escape, a class, a group (its kind and its alternatives) or a character, each with
// whether a quantifier may let it match nothing or repeat it. Enough of the syntax for the rules in token-shapes.js, which use nothing else.
function closing(src, at) {
  let depth = 0;
  for (let i = at; i < src.length; i += 1) {
    const c = src[i];
    if (c === '\\') i += 1;
    else if (c === '[') i = classEnd(src, i);
    else if (c === '(') depth += 1;
    else if (c === ')' && (depth -= 1) === 0) return i;
  }
  throw new Error(`unbalanced group at ${at}`);
}
function classEnd(src, at) {
  for (let i = at + 1; i < src.length; i += 1) {
    if (src[i] === '\\') i += 1;
    else if (src[i] === ']') return i;
  }
  throw new Error(`unclosed class at ${at}`);
}
function alternatives(src) {
  const out = [];
  let from = 0;
  for (let i = 0, depth = 0; i < src.length; i += 1) {
    const c = src[i];
    if (c === '\\') i += 1;
    else if (c === '[') i = classEnd(src, i);
    else if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    else if (c === '|' && depth === 0) { out.push(src.slice(from, i)); from = i + 1; }
  }
  return [...out, src.slice(from)];
}
function items(src) {
  const out = [];
  for (let i = 0; i < src.length;) {
    let end;
    let item;
    if (src[i] === '\\') {
      end = i + (src[i + 1] === 'x' ? 4 : src[i + 1] === 'u' ? 6 : 2);
      item = { kind: 'atom', src: src.slice(i, end) };
    } else if (src[i] === '[') {
      end = classEnd(src, i) + 1;
      item = { kind: 'atom', src: src.slice(i, end) };
    } else if (src[i] === '(') {
      end = closing(src, i) + 1;
      const head = /^\((\?(?:[:=!]|<[=!]|<[A-Za-z]\w*>))?/.exec(src.slice(i))[0];
      const look = /^\(\?(?:[=!]|<[=!])/.test(head);
      item = { kind: look ? 'look' : 'group', src: src.slice(i, end), alts: alternatives(src.slice(i + head.length, end - 1)) };
    } else {
      end = i + 1;
      item = { kind: 'atom', src: src[i] };
    }
    const quantifier = /^(?:[*+?]|\{(\d+)(?:,\d*)?\})\??/.exec(src.slice(end));
    item.optional = quantifier !== null;
    if (quantifier) end += quantifier[0].length;
    out.push(item);
    i = end;
  }
  // A group with one alternative and no quantifier matches its items in place.
  return out.flatMap((item) => (item.kind === 'group' && !item.optional && item.alts.length === 1 ? items(item.alts[0]) : [item]));
}
// Every way an item is spelled, each a list of symbols: a character as it is (one unit), or `~x` for a letter in either case (`[Xx]`, as ci spells it). null
// for anything else: a class of more, an escape, a look, an optional or repeated item.
function spelled(item) {
  if (item.optional || item.kind === 'look') return null;
  if (item.kind === 'atom') {
    if (/^[^\\[\]().|*+?{}^$]$/.test(item.src)) return [[item.src]];
    const letter = /^\[([A-Z])([a-z])\]$/.exec(item.src);
    return letter && letter[1].toLowerCase() === letter[2] ? [[`~${letter[2]}`]] : null;
  }
  const ways = item.alts.map((alt) => spelledRun(items(alt)));
  return ways.includes(null) ? null : ways.flat();
}
function spelledRun(list) {
  let ways = [[]];
  for (const item of list) {
    const next = spelled(item);
    if (next === null) return null;
    ways = ways.flatMap((way) => next.map((more) => [...way, ...more]));
  }
  return ways;
}
// Whether a way holds a word: an exact one symbol for symbol, a folded one in either case.
function holds(way, words) {
  const exact = way.map((s) => (s.length === 1 ? s : null));
  const lower = way.map((s) => (s.length === 1 ? s.toLowerCase() : s[1]));
  const at = (list, word) => list.some((_, i) => [...word].every((c, k) => list[i + k] === c));
  return words.exact.some((word) => at(exact, word)) || words.folded.some((word) => at(lower, word));
}
// Whether every match of `rule` (one alternative of a form) holds one of `words`: some run of fixed items, between the rule's other items, spells one in every
// way it can be spelled. A look matches nothing, so the items either side of it are next to each other in what the rule matches.
function needs(rule, words) {
  const list = items(rule).filter((item) => item.kind !== 'look');
  for (let from = 0; from < list.length;) {
    let to = from;
    while (to < list.length && spelled(list[to]) !== null) to += 1;
    const ways = to > from ? spelledRun(list.slice(from, to)) : null;
    if (ways !== null && ways.every((way) => holds(way, words))) return true;
    from = to + 1;
  }
  return false;
}

test('every rule of the data and stream forms needs one of the words mayHoldShape looks for', () => {
  assert.ok(Array.isArray(WORDS.exact) && Array.isArray(WORDS.folded), 'token-shapes.js lists the words');
  for (const word of [...WORDS.exact, ...WORDS.folded]) assert.match(word, /^[\x21-\x7e]+$/, 'ASCII, as every rule is');
  for (const word of WORDS.folded) assert.equal(word, word.toLowerCase(), 'a folded word is looked for in lower case');
  for (const form of ['data', 'stream']) {
    const [grammar, ...long] = INTERNALS.FORMS[form];
    for (const shapes of [grammar, ...long]) assert.doesNotMatch(shapes.flags, /[iu]/);
    const rules = alternatives(grammar.source);
    assert.equal(rules.length, 9, `${form}: the nine rules`);
    for (const rule of [...rules, ...long.map((shapes) => shapes.source), ...alternatives(INTERNALS.FORMATS), INTERNALS.ISSUED.oauth.source, ...[INTERNALS.ESCAPED[form].header, ...INTERNALS.ESCAPED[form].fields].flatMap((shapes) => alternatives(shapes.source))]) assert.ok(needs(rule, WORDS), `${form}: no word is needed by ${rule.slice(0, 160)}`);
  }
  // A look finds each of the words, wherever it stands and however often its beginning stands before it; a URL's password has a look of its own.
  for (const word of [...WORDS.exact, ...WORDS.folded]) {
    for (const text of [`${`${word.slice(0, -1)} ${word}`} `.padEnd(90), `${'x'.repeat(90)}${word}`]) assert.equal(shapes.mayHoldShape(text, 'stream'), true, text);
  }
  const held = (text) => shapes.mayHoldShape(text, 'data');
  for (const text of ['https://a:b@c', `https://${'u'.repeat(255)}:${'p'.repeat(255)}@h`, 'see //x and https://y then https://a:b:c@d']) assert.equal(held(text), true, text);
  for (const text of ['{"@odata.context":"https://contoso.test/api","@odata.etag":"1"}', '{"url":"https://contoso.test:8080","mail":"maker@contoso.test"}', 'https://maker@contoso.test', 'maker@contoso.test, https://contoso.test:443/x', '://'.repeat(50)]) {
    assert.equal(held(text), false, text);
    assert.deepEqual(shapes.shapeSpans(text), []);
  }
  // The deriver itself: an optional, narrowed or differently cased word is not needed; a word in a longer fixed run, or either side of a look, is.
  const ci = (word) => word.replace(/[A-Za-z]/g, (c) => `[${c.toUpperCase()}${c.toLowerCase()}]`);
  assert.equal(needs('(?:x)?eyJ[A-Z]', WORDS), true);
  assert.equal(needs('e?yJ', WORDS), false);
  assert.equal(needs(ci('eyJ'), WORDS), false);
  assert.equal(needs('(?:Bearer|bearer|Xearer)', WORDS), false);
  assert.equal(needs(`;(?:${ci('Pwd')}|${ci('Password')})(?!x)=`, WORDS), true);
  assert.equal(needs(`${ci('Pwd')}=?`, WORDS), false);
});

// One positive per rule, per key and per spelling the rule accepts, holding the word of its own rule and no other (`password=` is both a form key and a
// connection-string key, so it holds both).
function positives() {
  const words = (list) => list.split('|').map((word) => word.replace(/\[([A-Z])[a-z]\]/g, '$1'));
  const spell = (word) => [word, word.toLowerCase(), [...word].map((c, i) => (i % 2 ? c.toLowerCase() : c.toUpperCase())).join('')];
  const out = [];
  for (const word of spell('AUTHORIZATION')) out.push(`${word}: Basic ${SHAPED_KEY}`);
  out.push(`Authorization: SharedKey samplestore:${STORAGE_SIGNATURE}`, `token ${SHAPED_JWT}`, `jwe ${SHAPED_JWT.split('.')[0]}..iv12.cipher12.tag12`);
  for (const word of ['Bearer', 'bearer', 'BEARER']) out.push(`${word} ${OPAQUE}`);
  for (const key of words(INTERNALS.CS_KEYS)) for (const word of spell(key)) out.push(`Server=s;${word}=${SHAPED_KEY}`, `${word}=${SHAPED_KEY};Server=s`);
  for (const key of words(INTERNALS.CS_DISTINCT)) for (const word of spell(key)) out.push(`${word}=${SHAPED_KEY}`);
  for (const key of INTERNALS.FORM_KEYS.split('|')) out.push(`https://contoso.test/p?${key}=${OPAQUE}`, `#${key}=${OPAQUE}`, `a=1&${key}=${OPAQUE}`, `${key}=${OPAQUE}&next=1`);
  for (const key of INTERNALS.OAUTH_NAMES) out.push(`sent ${key}=${GENERATED}`, `sent ${key} : "${GENERATED}"`);
  out.push(`refused sig=${'aB3'.repeat(14)}x= here`, `Server=s;Password=<${'aB3'.repeat(4)}>;`, `--clientSecret ${GENERATED}`, `//registry.test/:_authToken=${GENERATED}`, `https://maker:${GENERATED}@git.test/x`, ['the npm', `_${'aB3'.repeat(12)} sent`].join(''), ['the .Fa8Q', `~${'aB3'.repeat(11)} sent`].join(''));
  out.push(`Server=s;Password="${SHAPED_KEY}";`, `Server=s;Pwd='${SHAPED_KEY}';`, `Server=s;ClientSecret={${SHAPED_KEY}};`);
  return out;
}
const POSITIVES = positives();
// No word: each misses every rule as well (a near miss, a lookalike, a spelling no rule takes), so they must be skipped AND unchanged.
const NEAR_MISSES = [SHAPED_JWT.replaceAll('eyJ', 'eyj'), `SIG=${OPAQUE}&next=1`, `?SIG=${OPAQUE}`, `bEaReR ${OPAQUE}`, `\u017Fig=${OPAQUE}&next=1`,
  `?\u017Fig=${OPAQUE}`, `Author\u0130zation: Basic ${SHAPED_KEY}`, `Author\u0131zation: Basic ${SHAPED_KEY}`, `B\u0435arer ${OPAQUE}`, `Passphrase ${SHAPED_KEY}`,
  `AccountKey:${SHAPED_KEY}`, `sig =${OPAQUE}`, `Auth: Basic ${SHAPED_KEY}`];
// A word, but no shape (or a placeholder): the full grammar runs and leaves them as they are. A word looked for in lower case is also found where a letter
// outside ASCII lowers to one (the Kelvin sign to `k`), which no rule takes: the grammar then reads the string, and finds nothing.
const FALSE_POSITIVES = ['client_secret', 'Bearer', 'eyJ', 'password=', 'Authorization', 'AccountKey=short', 'the sig=x is fine', 'Password=${pwd};Server=s', 'Bearer <token>',
  `Bearer ${'a1'.repeat(7)}`, `Account\u212Aey=${SHAPED_KEY}`];
// Several shapes, overlapping words, escapes, terminal colours and lengths around a rule's bounds.
const MIXED = [`Bearer ${SHAPED_JWT}`, `?sig=${SHAPED_JWT}&x=1`, `Authorization: Bearer ${OPAQUE}`, `Bearer ${OPAQUE}; Password=${SHAPED_KEY};`,
  `line\\nBearer ${OPAQUE}`, `"quoted Bearer ${OPAQUE}"`, `\u001b[1mBearer ${OPAQUE}\u001b[0m`, `line\nPassword=${SHAPED_KEY};Server=s`,
  'AccountKey=abcdefg', 'AccountKey=abcdefgh', ...[15, 16, 17, 32].map((n) => `Bearer ${'a1'.repeat(n).slice(0, n)}`),
  `${'plain words '.repeat(12)}Bearer ${OPAQUE}`, `${'x'.repeat(5000)}?sig=${OPAQUE}${'y'.repeat(5000)}`];
// The name of a password or an API key: no rule of the data form reads it, but a write to stderr and a member that says what failed are read by it, so these are read.
const PLAIN_NAMED = [`Passwords ${SHAPED_KEY}`, 'password: required', 'x-api-key: q7Rt2LmZ9w'];
const MEMBER = '{"password":"member-value-0123"}';
const PLAIN = ['Project 1', 'contoso_field1', '', '\u00e9 \u2014 \u00fcn\u00efcode', 'x'.repeat(10000), '\u001b[31mred\u001b[0m', '{"name":"value"}', 'C:\\path\\to', 'eye', 'bear', 'passw0rd'];

test('the words: one rule each, ASCII spellings only, no form but data and stream is ever skipped, and no regular expression is run to find them', () => {
  // Each word once, and none that is part of another one found (`client_secret` in `client_secret=`).
  const found = (text) => [...new Set([...WORDS.exact.filter((word) => text.includes(word)), ...WORDS.folded.filter((word) => text.toLowerCase().includes(word))])].filter((word, _, all) => !all.some((other) => other !== word && other.includes(word)));
  for (const text of POSITIVES) {
    assert.equal(found(text).length, text.includes('@') ? 0 : 1, `isolated: ${text}`);
    assert.notDeepEqual(shapes.shapeSpans(text, 'data'), [], `a positive: ${text}`);
    assert.equal(shapes.mayHoldShape(text, 'data'), true, text);
  }
  for (const text of [...NEAR_MISSES, ...PLAIN]) {
    assert.equal(shapes.mayHoldShape(text, 'data'), false, `no word: ${text}`);
    assert.equal(shapes.mayHoldShape(text, 'stream'), false, `no word: ${text}`);
    assert.deepEqual(shapes.shapeSpans(text, 'data'), [], `and no shape: ${text}`);
  }
  for (const text of [...FALSE_POSITIVES, ...MIXED]) assert.equal(shapes.mayHoldShape(text, 'data'), true, text);
  for (const text of [...PLAIN_NAMED, MEMBER]) {
    for (const form of ['data', 'stream']) assert.equal(shapes.mayHoldShape(text, form), true, text);
    assert.deepEqual(shapes.shapeSpans(text, 'data'), [], text);
  }
  // A regular expression that matches leaves its match in RegExp.lastMatch; the grammar leaves it where it was for a string it finds nothing in, and so must this.
  /(z)z/.exec('zz sentinel');
  for (const text of [...FALSE_POSITIVES, ...NEAR_MISSES, ...PLAIN]) shapes.mayHoldShape(text, 'data');
  assert.deepEqual([RegExp.lastMatch, RegExp.input], ['zz', 'zz sentinel']);
  const member = '{"password":"hunter2-member-value"}';
  for (const form of ['text', undefined, 'DATA', 'Data', 'stream ', { toString: () => 'data' }, null, 1]) assert.equal(shapes.mayHoldShape(member, form), true, `form ${String(form)}`);
  for (const value of [undefined, null, 7, ['eye'], { a: 1 }]) assert.equal(shapes.mayHoldShape(value, 'data'), true);
  assert.equal(shapes.redactShapes(member), '{"password":"<token>"}');
  assert.equal(shapes.resultReplacer.length, 1);
  assert.equal(shapes.resultReplacer.name, 'resultReplacer');
});

// What the replacer changes in a value has a word in the value's own JSON: whatever the string or the member, wherever in the result it stands.
test('the text of a result with nothing to look for is the text the replacer would have made of it', () => {
  const DIAGNOSTICS = ['error', 'errors', 'warnings'];
  const places = (text) => [text, [text], { ok: true, data: [text] }, { ok: false, note: text }, { ok: false, error: text }, { ok: false, errors: [{ step: 's', message: text }] },
    { ok: true, data: [{ said: JSON.stringify({ said: text }) }] }, { ok: false, error: { said: JSON.stringify({ said: JSON.stringify([text]) }) } }];
  const named = (name) => [`member-value-${name.length}`, 7, { a: 1 }, ['x']].flatMap((value) => [{ ok: true, [name]: value }, { ok: false, error: { [name]: value } }, { ok: false, warnings: [{ in: { [name]: value } }] },
    { ok: false, note: JSON.stringify({ [name]: value }) }, { ok: true, data: [{ [name]: value }] }]);
  let changed = 0;
  let clear = 0;
  for (const value of [...[...POSITIVES, ...NEAR_MISSES, ...FALSE_POSITIVES, ...MIXED, ...PLAIN, ...PLAIN_NAMED, MEMBER].flatMap(places), ...INTERNALS.FORM_KEYS.split('|').flatMap(named)]) {
    const json = JSON.stringify(value);
    const read = JSON.stringify(value, shapes.resultReplacer(DIAGNOSTICS));
    if (read !== json) {
      changed += 1;
      assert.equal(shapes.mayHoldInResult(json), true, `read string by string: ${json.slice(0, 200)}`);
    } else if (!shapes.mayHoldInResult(json)) clear += 1;
  }
  assert.ok(changed > 200 && clear > 50, `both kinds were met (control): ${changed}, ${clear}`);
  for (const value of [undefined, null, 7]) assert.equal(shapes.mayHoldInResult(value), true, 'anything that is no text has to be read');
});

// The probe: preloaded into a child, it counts every full scan of a grammar form and every look for the words, records what the process writes and every effect
// it has (in order, with how many of each), and at exit reads its inputs through the host module the command line loaded, one measured call at a time.
function probe() {
  const fs = require('node:fs');
  const net = require('node:net');
  const crypto = require('node:crypto');
  const childProcess = require('node:child_process');
  const cfg = JSON.parse(process.env.SHAPE_PREFILTER_PROBE);
  // A path as the trace records it: the same in a bound child and its twin, and in two checkouts. String replacement only: a regular expression would move RegExp.lastMatch.
  const named = (text) => [[cfg.home, '<home>'], [cfg.dir, '<dir>'], [cfg.repo, '<repo>'], [process.execPath, '<node>']].reduce((s, [from, to]) => s.split(from).join(to), String(text)).replaceAll('\\', '/');
  const counts = { text: 0, data: 0, stream: 0, anchors: 0 };
  const exec = RegExp.prototype.exec;
  RegExp.prototype.exec = function countedExec(input) {
    if (this.lastIndex === 0 && this.flags === 'dg') {
      const src = this.source;
      const form = src.includes('(?<json>') ? 'text' : src.includes('(?<adq>') ? 'data' : src.includes('(?<jwt>') ? 'stream' : null;
      if (form !== null) counts[form] += 1;
    }
    return exec.call(this, input);
  };
  const includes = String.prototype.includes;
  String.prototype.includes = function countedIncludes(search, position) {
    if (search === cfg.firstWord) counts.anchors += 1;
    return includes.call(this, search, position);
  };
  let tracing = false;
  let watching = null;
  let children = 0;
  const trace = [];
  const event = (label, loader = false) => {
    if (label.startsWith('child.')) children += 1;
    if (watching !== null) watching.push(label);
    if (tracing) trace.push(loader ? `load ${label}` : label);
  };
  // At exit only, so no regular expression runs while a call is measured: the process id and the random parts of the names the build makes are replaced.
  const steady = (label) => label.split(`-${process.pid}-`).join('-<pid>-').split(`.${process.pid}.`).join('.<pid>.').split(`/proc/${process.pid}/`).join('/proc/<pid>/')
    .replace(/(?<=-<pid>-)[A-Za-z0-9]+/g, '<r>').replace(/(?<=\.<pid>\.)[a-z0-9]+/g, '<r>').replace(/(?<=\.hold-)[0-9a-f]+/g, '<r>')
    .replace(/\.json\.\d+\.[0-9a-f]{32}\.tmp/g, '.json.<t>.<r>.tmp')
    // The throwaway folder on Linux and macOS, made in the temporary folder itself: <home>/model-app-dtStMi (on Windows it is named by the process too).
    .replace(/(?<=\/model-app-)[A-Za-z0-9]{6}(?=\/|$)/g, '<r>');
  const traced = () => {
    const labels = trace.map(steady);
    const counted = {};
    for (const label of labels) counted[label] = (counted[label] || 0) + 1;
    return { head: labels.slice(0, 5000), total: labels.length, counts: counted, hash: crypto.createHash('sha256').update(labels.join('\n')).digest('hex') };
  };
  const touched = [];
  // Only the immediate caller counts: Node's module loader reads a module's source while the module that required it is on the stack. Returns that caller.
  const note = (label) => {
    const caller = new Error().stack.split('\n')[3] || '';
    for (const file of cfg.product) if (caller.includes(file)) touched.push(`${label} ${file}`);
    return caller;
  };
  const watch = (owner, name, label, describe = () => '') => {
    const original = owner && owner[name];
    if (typeof original !== 'function') return;
    const watched = function watched(...args) {
      // A read by Node's module loader is marked `load`: a twin loads the host before the build does, so only these move between a build and its twin.
      event(label + describe(args), note(label).includes('node:internal/modules/'));
      return new.target ? Reflect.construct(original, args, new.target) : original.apply(this, args);
    };
    for (const key of Object.getOwnPropertyNames(original)) if (!['length', 'name', 'prototype', 'arguments', 'caller'].includes(key)) watched[key] = original[key];
    owner[name] = watched;
  };
  const where = (args) => ` ${typeof args[0] === 'string' || args[0] instanceof URL || Buffer.isBuffer(args[0]) ? named(args[0]) : `<${typeof args[0]}>`}`;
  const fsNames = ['readFileSync', 'openSync', 'statSync', 'lstatSync', 'existsSync', 'readdirSync', 'accessSync', 'realpathSync', 'opendirSync', 'readFile', 'open', 'stat',
    'lstat', 'readdir', 'access', 'createReadStream', 'createWriteStream', 'writeFileSync', 'writeFile', 'appendFileSync', 'mkdirSync', 'mkdtempSync', 'rmSync', 'rmdirSync',
    'unlinkSync', 'renameSync', 'copyFileSync', 'watch'];
  for (const name of fsNames) watch(fs, name, `fs.${name}`, where);
  for (const name of ['readFile', 'open', 'stat', 'lstat', 'readdir', 'access', 'writeFile', 'mkdir', 'mkdtemp', 'rm', 'unlink', 'rename']) watch(fs.promises, name, `fs.promises.${name}`, where);
  const RealDate = Date;
  watch(RealDate, 'now', 'Date.now');
  globalThis.Date = new Proxy(RealDate, {
    construct(target, args, newTarget) { if (args.length === 0) { note('new Date'); event('new Date'); } return Reflect.construct(target, args, newTarget); },
    apply(target, self, args) { note('Date()'); event('Date()'); return Reflect.apply(target, self, args); },
  });
  watch(Math, 'random', 'Math.random');
  watch(process, 'hrtime', 'process.hrtime');
  watch(process.hrtime, 'bigint', 'process.hrtime.bigint');
  watch(globalThis.performance, 'now', 'performance.now');
  for (const name of ['randomUUID', 'randomBytes', 'randomInt', 'randomFillSync']) watch(crypto, name, `crypto.${name}`);
  // node:crypto's getRandomValues is a getter for the Web Crypto object's method: watched there.
  for (const name of ['randomUUID', 'getRandomValues']) watch(Object.getPrototypeOf(globalThis.crypto), name, `webcrypto.${name}`);
  const env = process.env;
  process.env = new Proxy(env, { get(target, key) { note(`env ${String(key)}`); return Reflect.get(target, key); } });
  let requests = 0;
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function countedConnect(...args) { requests += 1; event('net.connect'); return connect.apply(this, args); };
  watch(net, 'createServer', 'net.createServer');
  watch(net.Server.prototype, 'listen', 'net.listen');
  watch(require('node:dgram'), 'createSocket', 'dgram.createSocket');
  for (const scheme of ['http', 'https']) for (const name of ['request', 'get']) watch(require(`node:${scheme}`), name, `${scheme}.${name}`);
  watch(globalThis, 'fetch', 'fetch');
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) watch(childProcess, name, `child.${name}`, (args) => ` ${named(args[0])}`);
  // JSON.stringify, as the host module finds it when it loads: the same function, which can hand over the replacer it was last given (`holding`).
  const realStringify = JSON.stringify;
  let held = null;
  let holding = false;
  // The large texts made (the wide plan's result alone is one): as they are, or through a replacer.
  const large = { plain: 0, read: 0 };
  const stringify = function stringify(value, replacer, space) {
    if (holding) held = replacer;
    const text = realStringify(value, replacer, space);
    if (typeof text === 'string' && text.length > 1e6) large[typeof replacer === 'function' ? 'read' : 'plain'] += 1;
    return text;
  };
  JSON.stringify = stringify;
  const recorded = [];
  let collected = null;
  let given;
  let refuse = false;
  let firstModules = null;
  const moduleList = () => Object.keys(require.cache).map(named);
  const bytesOf = (chunk, enc) => (typeof chunk === 'string' ? Buffer.from(chunk, typeof enc === 'string' ? enc : 'utf8') : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  // When the guard went on: the first time each stream's write is replaced, how many writes it had taken, modules were loaded and children started.
  const wrapped = { stdout: null, stderr: null };
  const writes = { stdout: 0, stderr: 0 };
  for (const name of ['stdout', 'stderr']) {
    const base = process[name].write;
    let current = function recorderWrite(chunk, ...rest) {
      writes[name] += 1;
      firstModules ??= moduleList();
      if (collected !== null) {
        collected.push({ name, kind: typeof chunk === 'string' ? 'string' : 'bytes', enc: typeof rest[0] === 'string' ? rest[0] : null, same: chunk === given, b64: bytesOf(chunk, rest[0]).toString('base64') });
        const done = rest.find((arg) => typeof arg === 'function');
        if (done) done();
        return refuse ? false : `kept-${name}`;
      }
      if (cfg.replay) recorded.push([name, typeof chunk === 'string' ? chunk : Buffer.from(bytesOf(chunk)), typeof rest[0] === 'string' ? rest[0] : undefined]);
      return base.call(this, chunk, ...rest);
    };
    Object.defineProperty(process[name], 'write', {
      configurable: true,
      enumerable: true,
      get: () => current,
      set: (next) => {
        wrapped[name] ??= { writes: writes[name], modules: Object.keys(require.cache).length, children };
        current = next;
      },
    });
  }
  // The twin's early load is how it is made a twin, not an effect of the build: tracing starts after it.
  if (cfg.early) require(cfg.host);
  tracing = true;
  // One call, measured on its own: the full scans and looks it made, every effect it had, and the last match of a regular expression after it (set to `zz`
  // before), which a look for the words by a regular expression would move.
  const delta = (fn) => {
    const before = { ...counts };
    exec.call(/(z)z/, 'zz sentinel');
    watching = [];
    let value;
    let effects;
    try { value = fn(); } finally { effects = watching; watching = null; }
    const s = [RegExp.lastMatch, RegExp.input.slice(0, 80)];
    return { value, d: Object.fromEntries(Object.keys(counts).map((key) => [key, counts[key] - before[key]])), e: effects, s };
  };
  process.on('exit', (code) => {
    tracing = false;
    const out = { code, run: { ...counts }, large: { ...large }, requests, touched: touched.slice(), wrapped: { ...wrapped }, modules: moduleList(), firstModules, writeCounts: { ...writes },
      trace: traced() };
    const host = require(cfg.host);
    collected = [];
    if (cfg.replay) {
      const replay = delta(() => {
        host.installStreamGuard();
        let same = 0;
        for (const [name, chunk, enc] of recorded) {
          given = chunk;
          if (enc === undefined) process[name].write(chunk);
          else process[name].write(chunk, enc);
          same += collected[collected.length - 1].same ? 1 : 0;
        }
        const joined = (name, list) => Buffer.concat(list.filter((w) => w[0] === name).map((w) => bytesOf(w[1], w[2])));
        const back = (name) => Buffer.concat(collected.filter((w) => w.name === name).map((w) => Buffer.from(w.b64, 'base64')));
        return { writes: recorded.length, kept: collected.length, same, stdoutEqual: joined('stdout', recorded).equals(back('stdout')), stderrEqual: joined('stderr', recorded).equals(back('stderr')) };
      });
      collected = [];
      const positive = delta(() => { process.stderr.write(`Authorization: Bearer ${cfg.opaque}\n`); return collected.map((w) => Buffer.from(w.b64, 'base64').toString()); });
      out.replay = { ...replay, positive };
    }
    if (cfg.cases) {
      const cases = JSON.parse(fs.readFileSync(cfg.cases, 'utf8'));
      host.installStreamGuard();
      const write = (chunk, ...rest) => { collected = []; given = chunk; const returned = process.stdout.write(chunk, ...rest); return { returned, kept: collected.map(({ kind, enc, same, b64 }) => ({ kind, enc, same, b64 })) }; };
      out.json = cases.strings.map((s) => delta(() => host.composedJson({ ok: true, data: [s] })));
      out.text = cases.strings.map((s) => delta(() => host.composedText(s)));
      out.writes = cases.strings.map((s) => delta(() => write(s)));
      out.bytes = cases.bytes.map((s) => {
        const raw = Buffer.from(s);
        const wide = Buffer.concat([Buffer.from('<<'), raw, Buffer.from('>>')]);
        return [write(raw), write(new Uint8Array(wide.buffer, wide.byteOffset + 2, raw.length)), write(raw.toString('hex'), 'hex'), write(raw.toString('base64'), 'base64'),
          write(raw.toString('base64url'), 'base64url'), write(Buffer.concat([Buffer.from([0xff]), raw, Buffer.from([0xc3])])), write(`\u00e9 ${s} \u2014`), write(s, 'latin1')];
      });
      const order = [];
      out.callbacks = [write('plain one', () => order.push('a')), write('Bearer ' + cfg.opaque, 'utf8', () => order.push('b')), write(Buffer.from('plain two'), () => order.push('c'))];
      out.order = order;
      // Each write read on its own: split between a scheme and its value, inside a word, and inside a character's bytes.
      const accented = Buffer.from(`\u00e9 Bearer ${cfg.opaque}`);
      const dash = Buffer.from('\u2014 plain');
      out.split = [write('Authorization: Bearer '), write(cfg.opaque), write('Authoriza'), write(`tion: Basic ${cfg.key}`), write('Autho'), write(`rization: Bearer ${cfg.opaque}`),
        write(accented.subarray(0, 1)), write(accented.subarray(1)), write(dash.subarray(0, 2)), write(dash.subarray(2))];
      // A stream that asks the writer to wait answers `false`: the answer and the callback are the stream's own.
      const later = [];
      refuse = true;
      out.refused = [write('plain refused', () => later.push('r')), write(`Bearer ${cfg.opaque}`, 'utf8', () => later.push('s')), write(Buffer.from('plain refused bytes'), () => later.push('t'))];
      refuse = false;
      out.refusedOrder = later;
      const shared = { password: 'shared-member-value', note: 'n' };
      const payloads = [
        { ok: false, error: `failed: Bearer ${cfg.opaque}` },
        { ok: true, data: [{ sig: 'approved', password: 'column-value', client_secret: 'data-secret' }] },
        { ok: true, client_secret: 'envelope-secret-value', data: { password: 'data-pw' } },
        { ok: false, errors: [{ step: 's', message: 'm', password: 'nested-secret' }], warnings: ['w ?sig=abcdef123&x=1'] },
        [`Bearer ${cfg.opaque}`, { password: 'array-pw' }],
        { ok: true, rows: [shared], again: shared },
        { ok: false, error: 'HTTP 404 from https://contoso.test/api/data?$select=name&sig=query123: not found' },
        { ok: true, data: [`line\nPassword=${cfg.key};Server=s`] },
        { ok: true, data: { toJSON: () => ({ password: 'custom-pw', text: `Bearer ${cfg.opaque}` }) } },
        // One object met first as data, then inside a diagnostic: there it is the tool's own, and its credential-named member is masked.
        ((both) => ({ ok: false, data: [both], error: { detail: both } }))({ password: 'both-member-value' }),
      ];
      out.payloads = payloads.map((p) => delta(() => host.composedJson(p)));
      // The same payloads, and each string as data and as the tool's own words, allowed to be read whole: once, then as ever.
      const whole = (make) => {
        const p = make();
        host.readWholeOnce(p);
        const first = delta(() => host.composedJson(p));
        return { first, again: delta(() => host.composedJson(p)).d, plain: host.composedJson(make()) };
      };
      out.whole = cases.strings.map((s) => whole(() => ({ ok: true, data: [s] })));
      out.wholeOwn = [...cases.strings.map((s) => whole(() => ({ ok: false, note: s, error: s }))), ...payloads.map((p) => whole(() => (Array.isArray(p) ? [...p] : { ...p })))];
      const elsewhereSerialised = { ok: true, data: ['plain'] };
      host.readWholeOnce(elsewhereSerialised);
      out.wholeElsewhere = [delta(() => host.composedJson(elsewhereSerialised, (value, replacer) => realStringify(value, replacer))), delta(() => host.composedJson(elsewhereSerialised))];
      // A value serialised differently each time it is visited, and a serialiser of the caller's: each visited, and called, once.
      const changing = (first, second) => { let n = 0; return { visits: () => n, value: { toJSON() { n += 1; return n === 1 ? first : second; } } }; };
      const plainFirst = changing('plain stateful value', `Bearer ${cfg.opaque}`);
      const wordFirst = changing(`Bearer ${cfg.opaque}`, 'plain stateful value');
      let serialised = 0;
      const ownSerialiser = (value, replacer) => { serialised += 1; return realStringify(value, replacer); };
      out.stateful = [delta(() => host.composedJson({ ok: true, data: [{ nested: plainFirst.value }] })), delta(() => host.composedJson({ ok: true, data: [{ nested: wordFirst.value }] })),
        delta(() => host.composedJson({ ok: true, data: ['plain custom value', `Bearer ${cfg.opaque}`] }, ownSerialiser))];
      out.visits = [plainFirst.visits(), wordFirst.visits(), serialised];
      host.noteToken(cfg.known);
      const knownWhole = { ok: true, data: [`plain ${cfg.known} value`] };
      host.readWholeOnce(knownWhole);
      out.knownWhole = host.composedJson(knownWhole);
      out.known = [delta(() => host.composedJson({ ok: true, data: [`plain ${cfg.known} value`] })), delta(() => write(`plain ${cfg.known} value`))];
      // Callers that are not the command's own printers - another stream, an export, a forged form, a serialiser or replacer a caller holds, a late or other
      // copy of the module: each reads an anchor-free text in full, never looks for the words, and has no effect; each masks a positive and prints what it
      // printed before. What each needs is set up first, unmeasured.
      const control = 'plain control value';
      const result = (text) => ({ ok: true, data: [text] });
      const shapesModule = require(cfg.shapes);
      const injected = { write(chunk) { injected.last = chunk; return true; } };
      host.guardShapes(injected, true);
      const elsewhere = { write() { return true; } };
      let kept = null;
      host.composedJson(result(control), (value, replacer) => { kept = replacer; return realStringify(value, replacer); });
      holding = true;
      host.composedJson(result(control));
      holding = false;
      const heldReplacer = held;
      const fresh = (() => {
        const entry = require.cache[cfg.host];
        delete require.cache[cfg.host];
        try { return require(cfg.host); } finally { require.cache[cfg.host] = entry; }
      })();
      const otherHost = cfg.otherHost ? require(cfg.otherHost) : null;
      const reading = typeof shapesModule.resultReading === 'function' ? (names, ...rest) => shapesModule.resultReading(names, ...rest).replacer
        : typeof shapesModule.resultReplacerWith === 'function' ? shapesModule.resultReplacerWith : shapesModule.resultReplacer;
      const origin = (text) => ({
        injected: () => { injected.write(text); return String(injected.last); },
        otherThis: () => {
          collected = [];
          process.stdout.write.call(elsewhere, text);
          return collected.map((w) => Buffer.from(w.b64, 'base64').toString()).join('');
        },
        redactShapes: () => host.redactShapes(text, 'data'),
        spans: () => realStringify(shapesModule.shapeSpans(text, 'stream')),
        forgedForm: () => shapesModule.redactShapes(text, { toString: () => 'data' }),
        replacer: () => realStringify(result(text), shapesModule.resultReplacer([], (read) => read)),
        readingForged: () => ['data', true, null].map((forged) => realStringify(result(text), reading([], forged))).join(' '),
        readingFunction: () => realStringify(result(text), reading([], (read) => read)),
        serialiser: () => host.composedJson(result(text), (value, replacer) => realStringify(value, replacer)),
        keptAfter: () => realStringify(result(text), kept),
        heldAfter: () => realStringify(result(text), heldReplacer),
        patched: () => {
          JSON.stringify = (value, replacer) => realStringify(value, replacer);
          try { return host.composedJson(result(text)); } finally { JSON.stringify = stringify; }
        },
        late: () => fresh.composedJson(result(text)),
        ...(otherHost ? { otherHost: () => otherHost.composedJson(result(text)) } : {}),
      });
      const measuredOrigin = (text) => Object.fromEntries(Object.entries(origin(text)).map(([name, fn]) => [name, (({ value, d, e }) => ({ ...d, e, value }))(delta(fn))]));
      out.origin = measuredOrigin(control);
      out.originPositive = measuredOrigin(`Bearer ${cfg.opaque}`);
      // Code of the caller's that runs inside the printer (a toJSON, a getter, a proxy's trap) sees the printer's frames but none of its functions.
      const reach = { frames: 0, functions: [], callers: [] };
      const look = new Function('reach', 'product', `return function lookAround() {
        const prepare = Error.prepareStackTrace;
        const limit = Error.stackTraceLimit;
        Error.prepareStackTrace = (error, sites) => sites;
        Error.stackTraceLimit = Infinity;
        const sites = new Error().stack;
        Error.prepareStackTrace = prepare;
        Error.stackTraceLimit = limit;
        for (const site of sites) if (product.indexOf(site.getFileName()) >= 0) { reach.frames += 1; if (site.getFunction() !== undefined) reach.functions.push(String(site.getFunctionName())); }
        try { for (let fn = lookAround.caller, n = 0; fn && n < 50; fn = fn.caller, n += 1) reach.callers.push(fn.name); } catch (error) { reach.callers.push('refused'); }
      };`)(reach, cfg.product);
      const sloppy = (name, body) => new Function('look', `return function ${name}() { look(); ${body} };`)(look);
      const reached = { nested: { toJSON: sloppy('toJSON', 'return "plain reached value";') } };
      Object.defineProperty(reached, 'got', { enumerable: true, get: sloppy('got', 'return "plain got value";') });
      const value = delta(() => host.composedJson({ ok: true, password: new Proxy({ a: 1 }, { ownKeys: sloppy('ownKeys', 'return ["a"];') }), data: [reached] })).value;
      out.reach = { ...reach, value };
    }
    fs.writeFileSync(cfg.out, realStringify(out));
  });
}

// By its real name: on macOS the temporary folder is reached through a link, and a child names its folder by the real one.
const DIR = fs.realpathSync(makeTempDir('shape-prefilter-'));
const PROBE = path.join(DIR, 'probe.js');
fs.writeFileSync(PROBE, `'use strict';\n(${probe.toString()})();\n`);
const CASES = path.join(DIR, 'cases.json');
const STRINGS = [...POSITIVES, ...NEAR_MISSES, ...FALSE_POSITIVES, ...MIXED, ...PLAIN, ...PLAIN_NAMED, MEMBER];
fs.writeFileSync(CASES, JSON.stringify({ strings: STRINGS, bytes: [...MIXED.slice(0, 7), ...PLAIN.slice(0, 7), ...POSITIVES.slice(0, 12)] }));
const KNOWN = 'knownProcessTokenValueWithoutAnyWord0123456789';
const SPECS = Object.fromEntries(['small', 'wide'].map((input) => [input, generate(input, path.join(DIR, `in-${input}`))]));
const pcfLint = path.join(REPO_ROOT, 'plugins', 'pcf', 'scripts', 'lint-pcf.js');

// What a child left in its home folder (also its TEMP): every path, its size and the hash of its bytes.
function tree(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, entry.name);
      const rel = path.relative(root, at).replaceAll('\\', '/');
      if (entry.isDirectory()) {
        out.push(`${rel}/`);
        walk(at);
      } else out.push(`${rel} ${fs.statSync(at).size} ${crypto.createHash('sha256').update(fs.readFileSync(at)).digest('hex').slice(0, 16)}`);
    }
  };
  walk(root);
  return out.sort();
}

// Runs `args` (a script and its arguments) with the probe; resolves with the raw stdout and stderr bytes, the exit code, what the probe wrote and the home tree.
function run(label, args, cfg = {}) {
  const out = path.join(DIR, `${label}.json`);
  const home = path.join(DIR, `home-${label}`);
  fs.mkdirSync(home, { recursive: true });
  const probed = { host: HOST_FILE, shapes: SHAPES_FILE, product: PRODUCT, out, opaque: OPAQUE, key: SHAPED_KEY, known: KNOWN, repo: REPO_ROOT, dir: DIR, home, firstWord: (WORDS.exact || ['eyJ'])[0], ...cfg };
  const env = { ...process.env, TEMP: home, TMP: home, TMPDIR: home, HOME: home, USERPROFILE: home, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
    SHAPE_PREFILTER_PROBE: JSON.stringify(probed) };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--require', PROBE, ...args], { cwd: home, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (b) => stdout.push(b));
    child.stderr.on('data', (b) => stderr.push(b));
    child.on('error', reject);
    child.on('close', (code) => {
      const result = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null;
      resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), probed: result, tree: tree(home) });
    });
  });
}
const dry = (input) => [BUILD, '--env', ENVIRONMENT, '--spec', `@${SPECS[input]}`, '--no-live-plan'];
const foreign = path.join(DIR, 'elsewhere', 'scripts', 'build-model-app.js');
fs.mkdirSync(path.dirname(foreign), { recursive: true });
fs.writeFileSync(foreign, `require(${JSON.stringify(HOST_FILE)});\n`);
const runs = (() => {
  let started;
  return () => (started ??= Promise.all([
    run('wide-bound', dry('wide'), { replay: true }),
    run('wide-unbound', dry('wide'), { early: true }),
    run('small-bound', dry('small'), { cases: CASES, otherHost: PCF_PRODUCT[1] }),
    run('small-unbound', dry('small'), { cases: CASES, early: true }),
    run('foreign', [foreign], { cases: CASES }),
    run('hosted', ['-e', `require(${JSON.stringify(BUILD)})`], { cases: CASES }),
    run('pcf', [pcfLint, '--help'], { cases: CASES, host: PCF_PRODUCT[1], shapes: PCF_PRODUCT[0], product: PCF_PRODUCT }),
  ]).then(([wideBound, wideUnbound, smallBound, smallUnbound, foreignRun, hosted, pcf]) => ({ wideBound, wideUnbound, smallBound, smallUnbound, foreignRun, hosted, pcf })));
})();
const sorted = (list) => [...list].sort();
// The guard goes on as the command reads its arguments (host/output-redaction.js guardCommand), on every platform.
// The twin's host module was loaded by the preload, before there was a main module to know the command by, so its guard goes on before the first program the
// plan starts (host/process-runner.js): on Windows alone, where the private temporary folder is secured with whoami and icacls.
const TWIN_GUARDED = process.platform === 'win32';
// How often a string is read: once, and once more when a value was taken out of it (shapeSpans).
const readings = (text, form) => (shapes.shapeSpans(text, form).length === 0 ? 1 : 2);
// Every call the probe measured on its own.
const measured = (p) => ({ json: p.json, text: p.text, writes: p.writes, payloads: p.payloads, stateful: p.stateful, known: p.known, replay: p.replay && [p.replay, p.replay.positive],
  origin: p.origin && Object.values(p.origin), originPositive: p.originPositive && Object.values(p.originPositive) });

test('the wide plan: the same bytes, no request, its result made and read once, as one text, and no anchor-free write scanned', async () => {
  const { wideBound: bound, wideUnbound: unbound } = await runs();
  for (const r of [bound, unbound]) {
    assert.equal(r.code, 0, r.stderr.toString().slice(-2000));
    assert.equal(r.probed.requests, 0);
  }
  assert.ok(bound.stdout.equals(unbound.stdout), 'stdout, byte for byte');
  assert.ok(bound.stderr.equals(unbound.stderr), 'stderr, byte for byte');
  // The unbound twin scans every data string of the result (91,812) and, where the guard is on (TWIN_GUARDED), every write; the bound run looks for the words once
  // in the whole result and once in each guarded write, and scans none of them.
  assert.equal(unbound.probed.run.data, 91812);
  const lines = unbound.probed.writeCounts.stdout + unbound.probed.writeCounts.stderr;
  assert.ok(lines > 30000, JSON.stringify(unbound.probed.writeCounts));
  assert.equal(unbound.probed.run.stream, TWIN_GUARDED ? lines : 0, JSON.stringify(unbound.probed.run));
  assert.equal(unbound.probed.run.anchors, 0, 'the unbound twin never looks for the words');
  assert.deepEqual(bound.probed.run, { text: unbound.probed.run.text, data: 0, stream: 0, anchors: 1 + lines });
  const { plain } = unbound.probed.large;
  assert.deepEqual([bound.probed.large, unbound.probed.large], [{ plain: plain + 1, read: 0 }, { plain, read: 1 }], 'the result is serialised once, and not through a replacer');
  // Every captured write, written again through the bound guard, put on for it where the plan had none: kept as it was, and none scanned; one with a word is.
  const { value: replay, d, positive } = bound.probed.replay;
  assert.ok(replay.writes === lines && replay.kept === replay.writes && replay.same === replay.writes, JSON.stringify(replay));
  assert.ok(replay.stdoutEqual && replay.stderrEqual);
  assert.deepEqual(d, { text: 0, data: 0, stream: 0, anchors: replay.writes }, 'no anchor-free write is scanned');
  assert.deepEqual(positive.d, { text: 0, data: 0, stream: 2, anchors: 1 }, 'a write with a word is, and read again once a value was taken out of it');
  assert.deepEqual(positive.value, ['Authorization: Bearer <token>\n']);
});

test('the same effects: every file opened, read or written, clock, id, port, request and child, the guard point, the modules and the files left; none in a printer call', async () => {
  const { wideBound, wideUnbound, smallBound, smallUnbound } = await runs();
  for (const [r, twin] of [[wideBound, wideUnbound], [smallBound, smallUnbound]]) {
    assert.deepEqual(r.probed.touched, [], 'the three modules touch no file, clock, id or variable themselves');
    assert.deepEqual([r.probed.wrapped.stdout, r.probed.wrapped.stderr].map((at) => at && [at.writes, at.children]), [[0, 0], [0, 0]], 'guarded from where the arguments are read: before the first write and the first program');
    // The twin loads the host module from the preload, so the ORDER of what is loaded and read differs from the command's; what, and how often, does not.
    // One module depends on the reader and not on the run: the wait for lines a pipe has not taken yet, loaded only where stderr still holds some at the end
    // (host/drain-writes.js; never on Windows). Either of the two runs may meet that, so it is left out of both, and only it.
    const DRAIN = '<repo>/plugins/model-apps/scripts/host/drain-writes.js';
    if (process.platform === 'win32') assert.ok(![r, twin].some((run) => run.probed.modules.includes(DRAIN)), 'no line is left queued on Windows');
    const settled = (list) => sorted(list).filter((file) => file !== DRAIN);
    assert.deepEqual(settled(r.probed.modules), settled(twin.probed.modules), 'the modules at exit');
    assert.deepEqual(sorted(r.probed.firstModules), sorted(twin.probed.firstModules), 'the modules at the first write');
    const own = (counts) => Object.fromEntries(Object.entries(counts).filter(([label]) => !label.startsWith('load ')));
    // The module loader's reads are the twin's own (it loads the host early); every other effect is the build's, and is the same.
    assert.deepEqual(own(r.probed.trace.counts), own(twin.probed.trace.counts), 'every effect, as many times');
    assert.deepEqual(r.probed.trace.head.filter((label) => !label.startsWith('load ')), twin.probed.trace.head.filter((label) => !label.startsWith('load ')), 'every effect, in order');
    assert.deepEqual(r.probed.writeCounts, twin.probed.writeCounts);
    assert.deepEqual(r.tree, twin.tree, 'the files left behind');
    assert.equal(r.probed.requests, 0);
  }
  // Each call measured at exit - printers, replay and origin, their set-up apart - has no effect at all, bound or not.
  for (const r of [wideBound, smallBound, smallUnbound]) {
    for (const [key, list] of Object.entries(measured(r.probed))) for (const [i, call] of (list || []).entries()) assert.deepEqual(call.e, [], `${key} ${i}`);
  }
});

test('the printers: the same bytes, returns, callbacks and last match bound and unbound, and the bound ones scan only strings with a word', async () => {
  const { smallBound: bound, smallUnbound: unbound } = await runs();
  for (const key of ['json', 'text', 'writes', 'payloads', 'known', 'stateful']) {
    assert.deepEqual(bound.probed[key].map((x) => x.value), unbound.probed[key].map((x) => x.value), key);
    assert.deepEqual(bound.probed[key].map((x) => x.s), unbound.probed[key].map((x) => x.s), `${key}: the last match of a regular expression`);
  }
  for (const key of ['bytes', 'callbacks', 'order', 'split', 'refused', 'refusedOrder', 'visits']) assert.deepEqual(bound.probed[key], unbound.probed[key], key);
  assert.deepEqual(bound.probed.order, ['a', 'b', 'c']);
  assert.deepEqual(bound.probed.refused.map((w) => w.returned), [false, false, false]);
  assert.deepEqual(bound.probed.refusedOrder, ['r', 's', 't']);
  STRINGS.forEach((s, i) => {
    const word = shapes.mayHoldShape(s, 'data');
    assert.deepEqual(bound.probed.json[i].d, { text: 0, data: word ? readings(s, 'data') : 0, stream: 0, anchors: 1 }, `json ${s}`);
    assert.deepEqual(unbound.probed.json[i].d, { text: 0, data: s === '' ? 0 : readings(s, 'data'), stream: 0, anchors: 0 }, `json ${s}`);
    if (!word) assert.equal(bound.probed.json[i].s[0], 'zz', `json ${s}: the last match where it was`);
    assert.equal(bound.probed.writes[i].d.stream, word && s !== '' ? readings(s, 'stream') : 0, `write ${s}`);
    assert.equal(bound.probed.text[i].d.anchors, 0, 'the text form never looks for the words');
    assert.equal(bound.probed.text[i].d.text, s === '' ? 0 : readings(shapes.withoutQueryStrings(s), 'words'), 'a URL loses its query first');
  });
  POSITIVES.forEach((s, i) => {
    const printed = bound.probed.json[i].value;
    assert.notEqual(printed, JSON.stringify({ ok: true, data: [s] }), `masked: ${s}`);
    assert.match(printed, /<token>/);
  });
  const masked = (bytes) => Buffer.from(bytes.b64, 'base64').toString('latin1');
  for (const entry of [...bound.probed.bytes.flat(), ...bound.probed.refused]) for (const secret of [OPAQUE, SHAPED_KEY]) assert.ok(!entry.kept.some((k) => masked(k).includes(secret)), secret);
});

test('a result read whole is printed as one read string by string is, and only the first time; any other serialiser reads it as before', async () => {
  const { smallBound: bound, smallUnbound: unbound } = await runs();
  for (const key of ['whole', 'wholeOwn']) {
    assert.deepEqual(bound.probed[key].map((x) => x.first.value), unbound.probed[key].map((x) => x.first.value), key);
    for (const r of [bound, unbound]) for (const x of r.probed[key]) assert.equal(x.first.value, x.plain, `${key}: ${x.plain.slice(0, 200)}`);
    assert.deepEqual(bound.probed[key].map((x) => x.first.s), unbound.probed[key].map((x) => x.first.s), `${key}: the last match of a regular expression`);
    for (const x of bound.probed[key]) assert.deepEqual(x.first.e, [], key);
  }
  STRINGS.forEach((s, i) => {
    const word = shapes.mayHoldShape(s, 'data');
    // Read whole and printed: one look, no scan. With a word, or a credential's name, the whole text is dropped and the string read on its own.
    const { first, again } = bound.probed.whole[i];
    if (shapes.mayHoldInResult(JSON.stringify({ ok: true, data: [s] }))) assert.deepEqual(first.d, { text: 0, data: word ? readings(s, 'data') : 0, stream: 0, anchors: 2 }, s);
    else assert.deepEqual(first.d, { text: 0, data: 0, stream: 0, anchors: 1 }, s);
    assert.deepEqual(again, bound.probed.json[i].d, `a second time, as any other result: ${s}`);
    assert.deepEqual(unbound.probed.whole[i].first.d, unbound.probed.json[i].d, `not in the build command, so not at all: ${s}`);
  });
  // The caller's serialiser is handed the replacer, and the permission is spent on it.
  assert.deepEqual(bound.probed.wholeElsewhere.map((x) => x.d), [{ text: 0, data: 1, stream: 0, anchors: 0 }, { text: 0, data: 0, stream: 0, anchors: 1 }]);
  // A token this process obtained is taken out of the text that was read whole.
  for (const r of [bound, unbound]) assert.equal(r.probed.knownWhole, JSON.stringify({ ok: true, data: ['plain <token> value'] }));
});

test('what the printers own, the final layers and the text form stay as they were; each value is visited and serialised once', async () => {
  const { smallBound } = await runs();
  const [error, columns, envelope, nested, array, shared, query, escaped, custom, both] = smallBound.probed.payloads.map((p) => p.value);
  assert.equal(both, '{"ok":false,"data":[{"password":"both-member-value"}],"error":{"detail":{"password":"<token>"}}}');
  assert.equal(error, '{"ok":false,"error":"failed: Bearer <token>"}');
  assert.match(columns, /"sig":"approved","password":"column-value","client_secret":"data-secret"/);
  assert.doesNotMatch(envelope, /envelope-secret-value/);
  assert.match(envelope, /"password":"data-pw"/);
  assert.doesNotMatch(nested, /nested-secret|abcdef123/);
  assert.equal(array, '["Bearer <token>",{"password":"array-pw"}]');
  assert.match(shared, /shared-member-value/);
  assert.doesNotMatch(query, /query123|\$select/);
  assert.equal(escaped, JSON.stringify({ ok: true, data: ['line\nPassword=<token>;Server=s'] }));
  assert.match(custom, /"password":"custom-pw","text":"Bearer <token>"/);
  // A value read the first time it is visited, never serialised once to be looked at and again to be printed; a serialiser of the caller's called once.
  assert.deepEqual(smallBound.probed.stateful.map((x) => x.value), ['{"ok":true,"data":[{"nested":"plain stateful value"}]}',
    '{"ok":true,"data":[{"nested":"Bearer <token>"}]}', '{"ok":true,"data":["plain custom value","Bearer <token>"]}']);
  assert.deepEqual(smallBound.probed.visits, [1, 1, 1]);
  const [json, write] = smallBound.probed.known;
  assert.equal(json.value, JSON.stringify({ ok: true, data: ['plain <token> value'] }));
  assert.ok(write.value.kept.every((k) => !Buffer.from(k.b64, 'base64').toString().includes(KNOWN)));
  assert.equal(smallBound.probed.text[STRINGS.indexOf(`Bearer ${OPAQUE}`)].value, 'Bearer <token>');
  assert.equal(smallBound.probed.text[STRINGS.indexOf(MEMBER)].value, '{"password":"<token>"}', 'the text form reads a member by its name');
  assert.equal(smallBound.probed.json[STRINGS.indexOf(MEMBER)].value, JSON.stringify({ ok: true, data: [MEMBER] }), 'data is not');
  // Each write is a text, or bytes, of its own: nothing is held to be read with the next one.
  const split = smallBound.probed.split.map((w) => Buffer.concat(w.kept.map((k) => Buffer.from(k.b64, 'base64'))));
  assert.deepEqual(split.slice(0, 6).map(String), ['Authorization: Bearer ', OPAQUE, 'Authoriza', `tion: Basic ${SHAPED_KEY}`, 'Autho', 'rization: Bearer <token>']);
  assert.ok(Buffer.concat(split.slice(6, 8)).equals(Buffer.from(`\u00e9 Bearer ${'*'.repeat(OPAQUE.length)}`)), 'a write that begins inside a character');
  assert.equal(Buffer.concat(split.slice(8)).toString(), '\u2014 plain');
});

test('no other caller skips: other streams, exports, forged forms and readers, a caller\'s serialiser or the replacer it kept, a late or foreign load, a hosted build and pcf', async () => {
  const { smallBound, smallUnbound, foreignRun, hosted, pcf } = await runs();
  for (const [label, r] of Object.entries({ smallBound, smallUnbound, foreignRun, hosted, pcf })) {
    assert.ok(r.probed && r.probed.origin, `${label}: ${r.stderr.toString().slice(-1000)}`);
    const unmasked = Object.entries(r.probed.originPositive).filter(([name, d]) => d.anchors !== 0 || d.data + d.stream < 1
      || (name === 'spans' ? d.value === '[]' : !d.value.includes('<token>') || d.value.includes(OPAQUE))).map(([name, d]) => `${name} ${JSON.stringify(d)}`);
    assert.deepEqual(unmasked, [], `${label}: every entry masks a positive, read in full`);
    const skipped = Object.entries(r.probed.origin).filter(([, d]) => d.anchors !== 0 || d.data + d.stream < 1).map(([name, d]) => `${name} ${JSON.stringify(d)}`);
    assert.deepEqual(skipped, [], `${label}: every entry read in full, no word looked for`);
    // The caller's code ran inside the printer and saw its frames, but none of its functions.
    assert.ok(r.probed.reach.frames >= 3, `${label}: ${JSON.stringify(r.probed.reach)}`);
    assert.deepEqual(r.probed.reach.functions, [], label);
    assert.deepEqual(sorted(r.probed.reach.callers), ['got', 'ownKeys', 'toJSON'], label);
    assert.equal(r.probed.reach.value, '{"ok":true,"password":"<token>","data":[{"nested":"plain reached value","got":"plain got value"}]}');
    if (label !== 'smallBound') {
      assert.equal(r.probed.run.anchors, 0, `${label}: no skip anywhere`);
      r.probed.json.forEach((x) => assert.equal(x.d.anchors, 0, label));
      r.probed.writes.forEach((x) => assert.equal(x.d.anchors, 0, label));
    }
  }
  assert.ok('otherHost' in smallBound.probed.origin);
  // What each entry printed, the control and the positive, is the same in the command, its twin, every other load and pcf.
  const printed = (entries) => Object.fromEntries(Object.entries(entries).filter(([name]) => name !== 'otherHost').map(([name, d]) => [name, d.value]));
  for (const key of ['origin', 'originPositive']) {
    for (const [label, r] of Object.entries({ smallUnbound, foreignRun, hosted, pcf })) assert.deepEqual(printed(r.probed[key]), printed(smallBound.probed[key]), `${key}: ${label} printed the same`);
  }
  assert.equal(smallBound.probed.origin.serialiser.value, JSON.stringify({ ok: true, data: ['plain control value'] }));
  assert.deepEqual(pcf.probed.json.map((x) => x.value), smallBound.probed.json.map((x) => x.value));
});
