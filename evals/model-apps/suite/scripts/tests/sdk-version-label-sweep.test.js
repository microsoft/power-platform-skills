'use strict'; // @test area=architecture layer=root kind=guard
// THE SDK VERSION-LABEL SWEEP. The plugins run on one SDK, built by one vendor build: its core is `cds-maker-sdk.core.cjs`, its build
// has no version switch, and a page turn's compiler identity has no runtime label. A version label left behind - in a file name, a
// path a file names, the build's banner or flags, a new identity, or a name in the code - says there is another SDK to choose, and the
// name `cds-maker-sdk.cjs` belongs to the retired single-file bundle (sdk-retired-bundle-not-loaded.test.js).
//
// One matcher (helpers/sdk-version-label-sweep.js) reads every path the repository tracks and every tracked file's raw bytes - binary
// and vendored files, release notes, evals, any extension -, and a tracked file missing on disk fails. Nothing is parsed: an
// occurrence passes only when an exception below names its file, rule, line number and line text (or, for a long recorded line, that
// line's sha256), and each exception must find exactly its count there. A line moved (even unchanged), duplicated, edited or removed
// fails, and an exception whose file the repository no longer has is stale. There is no directory, whole-file or whole-rule
// exemption. The cost: an edit above an excepted line moves it, and its exception's line number is updated in the same change. The
// exceptions are:
//   - the engine's stored-identity key list and the suite's one name for that key, once each;
//   - the build's refusal of its retired switch, and the release note that announced the switch's removal;
//   - the suite's negative assertions that the build refuses the switch, with the exact refusal it prints;
//   - historical inputs: the retired paths the recorded module history, the recorded workspace's provenance, the ungated trace and
//     the recorded route trail name, each on its recorded line;
//   - the binding store's audit-list key of another version, which is not an SDK name;
//   - the label key inside an identity that turns stored under a shipped build: in each vendored provenance, only inside an alias
//     whose whole identity is a shipped build's identity (helpers/shipped-compiler-identity.js, written down from that build), on the
//     line that key takes in the provenance as the build writes it, and in the compiler-identity goldens only while the recording is
//     byte-for-byte the one committed (its sha256 below).
// This file spells every label through `v()` and LABEL, so it holds none of what it sweeps for.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { execFileSync } = require('node:child_process');
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const { LABEL, v, sweepFile, sweep } = require('./helpers/sdk-version-label-sweep.js');
const { LABEL_KEY, SHIPPED_IDENTITY } = require('./helpers/shipped-compiler-identity.js');

const ROOT = path.resolve(PLUGIN_ROOT, '..', '..');
const T = (name) => `evals/model-apps/suite/scripts/tests/${name}`;
const PROVENANCE = ['plugins/model-apps/scripts/vendor/cds-maker-sdk.provenance.json', 'plugins/pcf/scripts/vendor/cds-maker-sdk.provenance.json'];
const GOLDENS = T('fixtures/compiler-identity-goldens.json');
// The goldens as recorded (line ends read as LF). The label inside their 'bundled' answer is history only while this holds.
const GOLDENS_SHA256 = '76e1853ed410069fbd5b1f1079deaf1f9b23a096fc6ee15ac1e94507931a374f';
const GOLDENS_LINE = 7;
const SWITCH = `--${v(2)}`;
const bytesOf = (file) => fs.readFileSync(path.join(ROOT, ...file.split('/')));
const read = (file) => bytesOf(file).toString('utf8').replace(/\r\n/g, '\n');
const sha256 = (text) => crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
const asBytes = (content) => (typeof content === 'string' ? Buffer.from(content, 'utf8') : content);

// The retired paths the recorded history names, what each became, and the line each is recorded on.
const MOVES = [
  [`engine/compat/sdk-${v(1)}-over-${v(2)}.js`, 'engine/transport/sdk-facade.js', 7, ','],
  [`scripts/tests/sdk-${v(1)}-not-loaded.test.js`, 'scripts/tests/sdk-retired-bundle-not-loaded.test.js', 427, ','],
  [`scripts/tests/sdk-${v(1)}-over-${v(2)}-slice.test.js`, 'scripts/tests/sdk-facade-slice.test.js', 428, ','],
  [`scripts/tests/vendor-sdk-${v(2)}-split.test.js`, 'scripts/tests/vendor-sdk-split.test.js', 429, ''],
];
const BASE = `sdk-${v(1)}-over-${v(2)}.js`;

const FIXED = [
  { file: 'plugins/model-apps/engine/features/pages/compiler-identity.js', rule: 'label', line: 15, count: 1,
    text: `const STORED_IDENTITY_KEYS = new Set(['kind', '${LABEL}', 'sdkCoreSha256', 'sdkNodeSha256', 'typescriptVersion', 'typescriptSha256']);`,
    why: 'the engine reads a stored identity through one key list' },
  { file: T('helpers/shipped-compiler-identity.js'), rule: 'label', line: 4, text: `const LABEL_KEY = '${LABEL}';`, count: 1,
    why: 'the suite names that key once' },
  { file: 'plugins/model-apps/scripts/_vendor-build/build.js', rule: 'switch', line: 29, text: `const RETIRED_SWITCH = '${SWITCH}';`, count: 1,
    why: 'the build refuses its retired switch in one place' },
  { file: 'plugins/model-apps/CHANGELOG.md', rule: 'switch', line: 24, count: 1,
    text: `- Internal: the SDK build no longer has a \`${SWITCH}\` switch.`, why: 'the release note that announces the switch is gone' },
  { file: T('vendor-build-check.test.js'), rule: 'switch', line: 579, text: `  for (const args of [['${SWITCH}', '--check'], ['--check', '${SWITCH}']]) {`,
    count: 2, why: 'a negative assertion: the switch, before and after --check' },
  { file: T('vendor-build-check.test.js'), rule: 'switch', line: 582, count: 1, why: 'a negative assertion: the refusal the build prints',
    text: `    assert.equal(r.stderr, 'REFUSING: ${SWITCH} is retired; the build has no switch that chooses the SDK files (build.js\\'s header lists its flags)\\n');` },
  ...MOVES.map(([from, to, line, comma]) => ({ file: T('fixtures/module-history.json'), rule: 'name', line, text: `    "${from}": "${to}"${comma}`,
    count: 1, why: 'the recorded module history names the module it retired' })),
  { file: T('fixtures/ws1/provenance.json'), rule: 'name', line: 13, count: 1, why: 'how the recorded workspace was made, then',
    textSha256: '1a1c9f6b30abc9688085ad1d2d898ca1c4db7a432b759d75702b832c4ac485b1' },
  { file: T('fixtures/sdk-route-trail.recorded.json'), rule: 'name', line: 2, count: 1, why: 'the test that made the recording',
    textSha256: '2994723aa4bb6353e0de0f05c809cab0fe97a37827adef5b5d9cb5df3cc484ac' },
  { file: T('helpers/ungated-sdk-trace.js'), rule: 'name', line: 24, text: `const BASE_FILES = ['${BASE}', 'push-result.js', 'push-result-reading.js'];`,
    count: 1, why: 'the file name of a module the trace rebuilds from history' },
  { file: T('helpers/ungated-sdk-trace.js'), rule: 'name', line: 130, text: `  return require(path.join(out, '${BASE}'));`,
    count: 1, why: 'the file name of a module the trace rebuilds from history' },
  { file: T('managed-bindings.test.js'), rule: 'name', line: 2004, count: 1, why: 'the binding store\'s audit-list key of another version, not an SDK name',
    text: `  writeRaw(bs, (d) => { d.retiredGroups = [old(0)]; d.retiredGroups${v(2).toUpperCase()} = []; });` },
];

/**
 * The exceptions for the swept `files` (`[file, bytes]`): the fixed list, and the label key of each identity that history holds,
 * granted only where that history is authenticated. In a provenance, an alias's label is history when its whole identity is a
 * shipped build's, and it is admitted on the one line that key takes when the build writes the provenance (two-space JSON, one LF at
 * the end): a provenance not written that way, the current identity, an alias of no shipped build or another field admits nothing.
 * In the goldens, the recorded 'bundled' identity's label is history, on its recorded line, while the recording is the one committed.
 */
function exceptionsFor(files) {
  const out = [...FIXED];
  for (const [file, bytes] of files) {
    if (!bytes) continue;
    const text = bytes.toString('utf8').replace(/\r\n/g, '\n');
    if (PROVENANCE.includes(file)) {
      let parsed = null;
      try { parsed = JSON.parse(text); } catch { parsed = null; }
      if (!parsed || `${JSON.stringify(parsed, null, 2)}\n` !== text) continue;
      const lines = text.split('\n');
      (parsed.identityAliases || []).forEach((alias, i) => {
        if (!alias || !isDeepStrictEqual(alias.identity, SHIPPED_IDENTITY)) return;
        // The line the key takes, found by writing the provenance again with a marker as its value.
        const marked = structuredClone(parsed);
        marked.identityAliases[i].identity[LABEL] = '\u0000marker';
        const line = `${JSON.stringify(marked, null, 2)}\n`.split('\n').findIndex((l) => l.includes('\\u0000marker')) + 1;
        out.push({ file, rule: 'label', line, text: lines[line - 1], count: 1, why: 'a turn paused under the shipped build hashed this identity' });
      });
    }
    if (file === GOLDENS && sha256(text) === GOLDENS_SHA256) {
      out.push({ file, rule: 'label', line: GOLDENS_LINE, text: `    "${LABEL}": ${JSON.stringify(SHIPPED_IDENTITY[LABEL])},`, count: 1,
        why: 'the identity as the build that recorded the golden answered it' });
    }
  }
  return out;
}

const failures = (files) => {
  const swept = files.map(([file, content]) => [file, content === null ? null : asBytes(content)]);
  const { findings, counts } = sweep(swept, exceptionsFor(swept));
  return [...findings, ...counts];
};

test('the sweep and the suite name the same label key', () => {
  assert.equal(LABEL, LABEL_KEY);
  assert.ok(LABEL in SHIPPED_IDENTITY, 'the shipped identity carries the label');
});

test('a label planted anywhere is found: a path, a NUL-holding or binary file, any script variant or extension, a written path, a name, a vendor script, a release note, an eval', () => {
  const V = 2;
  const found = (file, content) => sweepFile(file, asBytes(content)).map(({ rule }) => rule);
  // A tracked path, whatever its contents, by every rule.
  assert.deepEqual(found(`plugins/model-apps/scripts/host/sdk-v${V}-loader.js`, ''), ['path']);
  assert.deepEqual(found(`plugins/model-apps/scripts/vendor/cds-maker-sdk.v${V}.core.cjs.br`, Buffer.from([0, 1, 2])), ['file']);
  assert.deepEqual(found(`lib/${SWITCH}.bin`, Buffer.from([0xff, 0])), ['switch']);
  assert.deepEqual(found(`x/${LABEL}.png`, Buffer.from([0x89, 0x50, 0x4e, 0x47])), ['label']);
  // A file's raw bytes: a NUL, an invalid UTF-8 sequence or a binary run before a label hides nothing.
  for (const prefix of [Buffer.from([0]), Buffer.from([0xff, 0xfe, 0x00, 0xc3]), Buffer.from('\u0000\u0000PNG\r\n', 'latin1')]) {
    for (const [label, rule] of [[`retiredV${1}Identity`, 'name'], [SWITCH, 'switch'], [LABEL, 'label'], [`cds-maker-sdk.v${V}.core.cjs`, 'file']]) {
      assert.deepEqual(found('plugins/model-apps/assets/logo.bin', Buffer.concat([prefix, Buffer.from(` ${label} `, 'latin1'), prefix])), [rule], label);
    }
  }
  // Every script variant and any other extension: the bytes are read the same whatever the file is.
  for (const ext of ['js', 'cjs', 'mjs', 'ts', 'tsx', 'jsx', 'mts', 'cts', 'd.ts', 'vue', 'svelte', 'yml', 'ps1', 'txt', 'unknownext']) {
    assert.deepEqual(found(`plugins/model-apps/scripts/x.${ext}`, `const SDKV${V} = 1;`), ['name'], ext);
    assert.deepEqual(found(`plugins/model-apps/scripts/x.${ext}`, `<div>{/* ${SWITCH} */}</div>`), ['switch'], ext);
  }
  // A path written in a file, with either separator, with or without an extension.
  assert.deepEqual(found('README.md', `moved from engine/compat/sdk-v${V}-loader.js`), ['name']);
  assert.deepEqual(found('README.md', `moved from engine\\compat\\sdk-v${V}-loader.js`), ['name']);
  assert.deepEqual(found('notes.txt', `see scripts\\host\\retired-core-v${V}`), ['name']);
  // A module specifier with no extension, and one with a dotted version.
  assert.deepEqual(found('plugins/model-apps/scripts/x.js', `const m = require('./sdk-v${V}-loader');`), ['name']);
  assert.deepEqual(found('plugins/model-apps/scripts/x.js', `const m = require('../vendor/core.v${V}.cjs');`), ['name']);
  // Names: an acronym run into its version, an ordinary identifier, a constant, a private name, a regular expression, JSX text.
  for (const name of [`SDKV${V}`, `retiredV${1}Identity`, `RETIRED_V${1}_SHA256`, `makerSdkV${V}`, `COREV${V}`]) {
    assert.deepEqual(found('plugins/model-apps/scripts/x.js', `const ${name} = 1;`), ['name'], name);
  }
  assert.deepEqual(found('plugins/model-apps/scripts/x.js', `class A { #sdkV${V}Core = 1; }`), ['name']);
  assert.deepEqual(found('plugins/model-apps/scripts/x.js', `const re = /sdkV${V}/;`), ['name']);
  assert.deepEqual(found('plugins/model-apps/scripts/x.tsx', `const c = <p>makerSdkV${V}</p>;`), ['name']);
  // `$` is an identifier character (a bundler writes it): a name joined by it is one name.
  for (const name of [`SDK$V${V}`, `$sdkV${V}`, `core$v${V}$`]) assert.deepEqual(found('plugins/model-apps/scripts/x.js', `const ${name} = 1;`), ['name'], name);
  // The retired file name, banner, switch and label key, wherever they are written.
  assert.deepEqual(found('plugins/model-apps/scripts/x.js', `require('../vendor/cds-maker-sdk.v${V}.core.cjs');`), ['file']);
  assert.deepEqual(found('plugins/model-apps/scripts/x.js', ` * Vendored build of the Maker SDK (v${V}). Generated`), ['banner']);
  assert.deepEqual(found('plugins/model-apps/scripts/x.js', `// rebuild with build.js ${SWITCH}`), ['switch']);
  assert.deepEqual(found('plugins/model-apps/scripts/x.js', `const id = { kind: 'bundled', ${LABEL}: 'v${V}' };`), ['label']);
  // The stated boundary: nothing is decoded, so a label spelled with escapes or computed at run time is a disguise, not read.
  for (const text of [`const \\u0073dkV${V} = 1;`, `f('sdk' + 'V${V}');`]) assert.deepEqual(found('plugins/model-apps/scripts/x.js', text), [], text);

  // In files nothing excepts: the vendored core, a release note, an eval, an active identity in the engine.
  const plant = (file, text) => failures([[file, text]]);
  const core = 'plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs';
  assert.deepEqual(failures([[core, bytesOf(core)]]), [], 'the vendored core holds no label');
  assert.equal(plant(core, `${read(core)}\nvar retiredV${1}Identity = 1;\n`).length, 1);
  const changelog = 'plugins/model-apps/CHANGELOG.md';
  assert.equal(plant(changelog, read(changelog).replace('## [Unreleased]\n', `## [Unreleased]\n\n- The SDK is now cds-maker-sdk.v${V}.core.cjs.\n`)).length, 3,
    'the planted note, and the excepted note that moved and so is not admitted');
  assert.equal(plant(changelog.replace('model-apps', 'pcf'), `${read(changelog.replace('model-apps', 'pcf'))}\n- Built with ${SWITCH}.\n`).length, 1);
  assert.equal(plant('evals/model-apps/genpage/lib/tsx-structure.js', `${read('evals/model-apps/genpage/lib/tsx-structure.js')}\nconst SDKV${V} = 1;\n`).length, 1);
  const engine = 'plugins/model-apps/engine/features/pages/compiler-identity.js';
  const active = read(engine).replace("bundled = Object.freeze({ kind: 'bundled', ", `bundled = Object.freeze({ kind: 'bundled', ${LABEL}: 'v${V}', `);
  assert.notEqual(active, read(engine));
  assert.equal(plant(engine, active).length, 1, 'a label on the identity a new turn binds');
});

test('other versions are not the SDK\'s, and prose keeps its words apart', () => {
  const found = (text, file = 'plugins/model-apps/scripts/x.js') => sweepFile(file, Buffer.from(text, 'utf8'));
  for (const text of [
    'const isV2 = spec.version === 2; stableCreateIdV1();',
    'M.identity.uuidV5(NS, name);',
    "const api = 'v9.2'; const read = 'PROVENANCE.v2.json';",
    '// https://github.com/microsoft/TypeScript/blob/v5.8.3/src/compiler/parser.ts',
    '// node_modules/zod/v4/core/json-schema.js',
    '// https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code',
    "const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.write-root-sdk-probe';",
    '// the retired v1 SDK bundle, and the core of v2 of the spec',
  ]) assert.deepEqual(found(text), [], text);
});

test('an exception admits its occurrences on its line with its text, and nothing moved, added, duplicated or removed', () => {
  const V = 2;
  const fails = (file, edit) => {
    const before = read(file);
    const after = edit(before);
    assert.notEqual(after, before, `${file}: the edit applies`);
    assert.deepEqual(failures([[file, before]]), [], `${file}: as committed`);
    return failures([[file, after]]);
  };
  const keyed = 'plugins/model-apps/engine/features/pages/compiler-identity.js';
  const keyList = (text) => text.match(/^const STORED_IDENTITY_KEYS = .*$/m)[0];
  for (const [what, edit] of [
    ['moved to another declaration', (t) => t.replace(`'${LABEL}', `, '').replace(keyList(t), `${keyList(t).replace(`'${LABEL}', `, '')}\nconst LABEL = '${LABEL}';`)],
    ['a sibling', (t) => t.replace(keyList(t), `${keyList(t)}\nconst STORED_LABEL = '${LABEL}';`)],
    ['duplicated on its line', (t) => t.replace(`'${LABEL}', `, `'${LABEL}', '${LABEL}', `)],
    ['a second declaration on its line', (t) => t.replace(keyList(t), `${keyList(t)} const OTHER = '${LABEL}';`)],
    ['removed (stale)', (t) => t.replace(`'${LABEL}', `, '')],
  ]) assert.ok(fails(keyed, edit).length > 0, `the stored key list: ${what}`);

  const build = 'plugins/model-apps/scripts/_vendor-build/build.js';
  for (const [what, edit] of [
    ['moved', (t) => t.replace(`const RETIRED_SWITCH = '${SWITCH}';`, `const RETIRED = '${SWITCH}';\nconst RETIRED_SWITCH = RETIRED;`)],
    ['a sibling', (t) => t.replace(`const RETIRED_SWITCH = '${SWITCH}';`, `const RETIRED_SWITCH = '${SWITCH}';\nconst OLD = '${SWITCH}';`)],
    ['duplicated on its line', (t) => t.replace(`const RETIRED_SWITCH = '${SWITCH}';`, `const RETIRED_SWITCH = '${SWITCH}'; // ${SWITCH}`)],
  ]) assert.ok(fails(build, edit).length > 0, `the retired switch: ${what}`);

  const changelog = 'plugins/model-apps/CHANGELOG.md';
  const note = `- Internal: the SDK build no longer has a \`${SWITCH}\` switch.`;
  for (const [what, edit] of [
    ['moved under a released version', (t) => t.replace(`${note}\n`, '').replace('## [2.30.0]\n', `## [2.30.0]\n\n${note}\n`)],
    ['duplicated on its line', (t) => t.replace(note, `${note} (${SWITCH})`)],
    ['a sibling', (t) => t.replace(note, `${note}\n${note}`)],
    ['removed (stale)', (t) => t.replace(`${note}\n`, '')],
  ]) assert.ok(fails(changelog, (t) => edit(t.replace(/\r\n/g, '\n'))).length > 0, `the release note: ${what}`);

  const helper = T('helpers/shipped-compiler-identity.js');
  assert.ok(fails(helper, (t) => t.replace(`[LABEL_KEY]: 'v${V}'`, `${LABEL}: 'v${V}'`)).length > 0, 'the suite\'s key written into the identity');

  const refusal = T('vendor-build-check.test.js');
  assert.ok(fails(refusal, (t) => t.replace(`[['${SWITCH}', '--check'], ['--check', '${SWITCH}']]`, `[['${SWITCH}', '--check'], ['--check', '${SWITCH}'], ['${SWITCH}']]`)).length > 0,
    'a third negative assertion');

  const history = T('fixtures/module-history.json');
  assert.ok(fails(history, (t) => t.replace('"moves": {', `"moves": {\n    "engine/compat/sdk-v${V}-other.js": "engine/x.js",`)).length > 0, 'another retired path');
  assert.ok(fails(history, (t) => t.replace(`"${MOVES[1][0]}"`, `"${MOVES[1][0].replace('scripts/tests/', 'scripts/old/')}"`)).length > 0, 'a recorded path edited');

  // Provenance: the label is history only inside an alias whose whole identity is a shipped build's.
  for (const file of PROVENANCE) {
    const json = (edit) => (t) => { const p = JSON.parse(t); edit(p); return `${JSON.stringify(p, null, 2)}\n`; };
    assert.deepEqual(failures([[file, json(() => {})(read(file))]]), [], `${file}: rewritten unchanged`);
    for (const [what, edit] of [
      ['on the top level', (p) => { p[LABEL] = `v${V}`; }],
      ['in the files', (p) => { Object.values(p.files)[0][LABEL] = `v${V}`; }],
      ['in an alias\'s evidence', (p) => { p.identityAliases[0].evidence[LABEL] = `v${V}`; }],
      ['on an alias of no shipped build', (p) => { p.identityAliases[0].identity.sdkCoreSha256 = '0'.repeat(64); }],
      ['on a second alias of no shipped build', (p) => { p.identityAliases.push({ ...p.identityAliases[0], identity: { ...p.identityAliases[0].identity, typescriptVersion: '0.0.0' } }); }],
      ['with another value', (p) => { p.identityAliases[0].identity[LABEL] = 'v9'; }],
      ['moved out of the alias\'s identity', (p) => { delete p.identityAliases[0].identity[LABEL]; p.identityAliases[0][LABEL] = SHIPPED_IDENTITY[LABEL]; }],
    ]) assert.ok(failures([[file, json(edit)(read(file))]]).length > 0, `${file}: ${what}`);
    // Written in any other layout than the build's, the provenance admits nothing: its key is not on a line the build put it on.
    assert.ok(failures([[file, `${JSON.stringify(JSON.parse(read(file)), null, 4)}\n`]]).length > 0, `${file}: another layout`);
    assert.ok(failures([[file, read(file).replace(`"${LABEL}": `, `"${LABEL}":  `)]]).length > 0, `${file}: a space added on the key's line`);
  }

  // Goldens: the recorded identity's label is history while the recording is the one committed; any edit withdraws it.
  for (const [what, edit] of [
    ['in another answer', (t) => t.replace('"label": "bundled, no adapter hash",', `"label": "bundled, no adapter hash",\n  "${LABEL}": "v${V}",`)],
    ['beside the recorded one', (t) => t.replace(`"${LABEL}": "v${V}",`, `"${LABEL}": "v${V}",\n    "${LABEL}Copy": "v${V}",`)],
    ['another byte anywhere', (t) => t.replace('"label": "bundled, no adapter hash"', '"label": "bundled, no adapter hash."')],
  ]) assert.ok(fails(GOLDENS, (t) => edit(t.replace(/\r\n/g, '\n'))).length > 0, `the goldens: ${what}`);
});

// Generated over every fixed exception: its count listed one more or one fewer, or its line, unchanged, moved down or up by one,
// moved to the end of the file, copied to the next line, copied onto its own line, or removed - each fails. As committed (with CRLF or LF line ends), each excepted file passes.
test('an exception admits its occurrences on its reviewed line with its text, and an unchanged line moved, duplicated or removed fails', () => {
  let generated = 0;
  for (const file of [...new Set(FIXED.map((entry) => entry.file))]) {
    const lines = read(file).split('\n');
    const join = (ls) => ls.join('\n');
    assert.deepEqual(failures([[file, join(lines)]]), [], `${file}: as committed`);
    assert.deepEqual(failures([[file, join(lines).replace(/\n/g, '\r\n')]]), [], `${file}: as committed, with CRLF`);
    for (const entry of FIXED.filter((e) => e.file === file)) {
      // The count is exact: an exception that lists one more or one fewer than its line holds fails.
      for (const count of [entry.count - 1, entry.count + 1]) {
        generated += 1;
        const listed = FIXED.map((e) => (e === entry ? { ...e, count } : e));
        assert.ok(sweep([[file, bytesOf(file)]], listed).counts.length > 0, `${file}:${entry.line}: count ${count}`);
      }
      const at = entry.line - 1;
      const without = lines.filter((_, i) => i !== at);
      for (const [what, edited] of [
        ['moved down by one', [...lines.slice(0, at), '', ...lines.slice(at)]],
        ['moved to the end', [...without, lines[at]]],
        ['moved up by one', at > 0 ? [...lines.slice(0, at - 1), lines[at], lines[at - 1], ...lines.slice(at + 1)] : null],
        ['copied to the next line', [...lines.slice(0, at + 1), lines[at], ...lines.slice(at + 1)]],
        ['copied onto its own line', [...lines.slice(0, at), `${lines[at]} ${lines[at]}`, ...lines.slice(at + 1)]],
        ['removed', without],
      ]) {
        if (!edited) continue;
        generated += 1;
        assert.ok(failures([[file, join(edited)]]).length > 0, `${file}:${entry.line}: ${what}`);
      }
    }
  }
  assert.ok(generated >= 8 * FIXED.length - 1, `generated ${generated}`);
});

// A file renamed or deleted leaves its exceptions stale, and a tracked file missing on disk fails: generated over every excepted
// file, each one left out of a complete sweep makes exactly its own exceptions stale, and each one tracked but missing on disk fails
// both as a missing file and as its exceptions' file.
test('in the complete sweep, a tracked file missing on disk fails, and each excepted file left out or missing makes exactly its exceptions stale', () => {
  const files = [...new Set(FIXED.map((entry) => entry.file))].map((file) => [file, bytesOf(file)]);
  assert.ok(files.length >= 8, `${files.length} excepted files`);
  assert.deepEqual(sweep(files, FIXED, { complete: true }), { findings: [], counts: [] }, 'every excepted file swept');
  const missing = sweep([...files, ['plugins/model-apps/scripts/gone.js', null]], FIXED, { complete: true });
  assert.deepEqual(missing.findings, ['plugins/model-apps/scripts/gone.js: tracked, but missing on disk']);
  for (const [file] of files) {
    const mine = FIXED.filter((entry) => entry.file === file);
    const { counts } = sweep(files.filter(([f]) => f !== file), FIXED, { complete: true });
    assert.equal(counts.length, mine.length, file);
    assert.ok(counts.every((line) => line.startsWith(`${file}:`) && line.includes('the file is not in the sweep')), file);
    // A sweep of some files (complete: false) checks only the exceptions of the files it sweeps - or names but cannot read.
    assert.deepEqual(sweep(files.filter(([f]) => f !== file), FIXED).counts, [], file);
    const gone = sweep(files.map(([f, b]) => [f, f === file ? null : b]), FIXED);
    assert.deepEqual(gone.findings, [`${file}: tracked, but missing on disk`], file);
    assert.equal(gone.counts.length, mine.length, file);
  }
});

test('no tracked file carries an SDK version label outside its exceptions, and every exception is found exactly as listed', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  assert.ok(tracked.length > 1000, `the sweep is the repository (${tracked.length} files)`);
  // Every tracked file's raw bytes; one missing on disk is swept as missing, and fails.
  const files = tracked.map((file) => {
    const abs = path.join(ROOT, ...file.split('/'));
    return [file, fs.existsSync(abs) ? fs.readFileSync(abs) : null];
  });
  assert.ok(files.some(([, bytes]) => bytes && bytes.includes(0)), 'binary files are swept by their bytes too');
  const exceptions = exceptionsFor(files);
  const { findings, counts } = sweep(files, exceptions, { complete: true });
  assert.deepEqual(findings, []);
  assert.deepEqual(counts, []);
  // Each provenance holds the shipped build's identity as an alias, so its label is admitted there and nowhere else.
  for (const file of PROVENANCE) assert.equal(exceptions.filter((entry) => entry.file === file).length, 1, file);
  assert.equal(exceptions.filter((entry) => entry.file === GOLDENS).length, 1, 'the goldens are the recording as committed');
});
