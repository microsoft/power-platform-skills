'use strict'; // @test area=architecture layer=unit kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The operation catalogue (engine/operations/catalog/<id>.json, helpers/operations-catalog.js): the registry's list, the policy's two
// operation lists and the profiles' operation rows are generated from one file per operation, so parallel changes do not edit one list.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const catalog = require('../helpers/operations-catalog.js');
const OPERATIONS = require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
const { REQUEST_OPERATIONS, POLICY_ONLY_OPERATIONS, POLICY_ONLY_IN_PROFILE, OPERATION_VARIANTS } = require('../../../../../../plugins/model-apps/engine/contract/request-policy.js');
const FILE_NAME_RULE = /the engine's sources use lower-case file names without spaces/;

test('the generated operation files are what the catalogue gives', () => {
  assert.deepEqual(catalog.stale(), [], 'run `node scripts/tests/helpers/operations-catalog.js --write` from evals/model-apps/suite');
});

// Generated from the catalogue too. That the catalogue loads (its shapes and its hosting cells) is checked below.
test('the catalogue is the registry, the policy lists and the variants the engine loads', () => {
  const entries = catalog.readCatalog();
  assert.deepEqual(entries.map((e) => e.id), [...REQUEST_OPERATIONS]);
  // `policyOnly` is `true` (no module: policy only under every profile) or a list of profiles (registered, but still policy only
  // under those): the generator writes the first kind to POLICY_ONLY_OPERATIONS and the second to POLICY_ONLY_IN_PROFILE.
  assert.deepEqual(entries.filter((e) => e.policyOnly === true).map((e) => e.id), [...POLICY_ONLY_OPERATIONS]);
  for (const [profile, ids] of Object.entries(POLICY_ONLY_IN_PROFILE)) {
    assert.deepEqual(entries.filter((e) => Array.isArray(e.policyOnly) && e.policyOnly.includes(profile)).map((e) => e.id), [...ids], profile);
  }
  assert.deepEqual(entries.flatMap((e) => (Array.isArray(e.policyOnly) ? e.policyOnly : [])).filter((p) => !Object.hasOwn(POLICY_ONLY_IN_PROFILE, p)), []);
  assert.deepEqual(entries.filter((e) => e.module).map((e) => e.id), OPERATIONS.map((op) => op.id));
  assert.deepEqual(entries.flatMap((e) => e.variants).sort(), [...OPERATION_VARIANTS].sort());
});

// The engine checks a descriptor when its operation is first asked for; the catalogue's check loads and checks them all, so a defect
// in an operation no test happens to run is found here (scripts/tests/engine-core/engine-lazy-operations.test.js plants one).
test('every registered operation\'s descriptor passes the engine\'s checks', () => {
  assert.equal(catalog.checkDescriptors(), catalog.readCatalog().filter((e) => e.module).length);
});

// What a healthy checkout prints is what it printed before the check also loaded the descriptors: a script that reads the line reads the same one.
test('--check on a current tree prints the one line it always printed, and exits 0', () => {
  const { spawnSync } = require('node:child_process');
  const r = spawnSync(process.execPath, [path.join(SORTED_TESTS_DIR, 'helpers', 'operations-catalog.js'), '--check'], { encoding: 'utf8' });
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, 'operation files up to date\n', '']);
});

test('the catalogue loads: every file is well formed and no hosting cell is on unless HOSTING_NOT_OFF says so', () => {
  assert.ok(catalog.readCatalog().length > 0);
});

// A plugin-shaped folder with two operations: one registered, one policy only.
function plant() {
  const root = makeTempDir('operations-catalog-');
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  const entry = (id, order, module, extra = {}) => JSON.stringify({ id, order, module, policyOnly: module === null, variants: [], local: { [id]: 'on' }, hosting: { [id]: 'off' }, reasons: { local: {}, hosting: {} }, ...extra });
  write('engine/operations/a-run.js', 'module.exports = {};\n');
  write('engine/operations/catalog/a.run.json', entry('a.run', 10, 'a-run.js', { reasons: { local: {}, hosting: { 'a.run': 'new reason' } } }));
  write('engine/operations/catalog/b.only.json', entry('b.only', 20, null));
  const profile = (cell) => `${JSON.stringify({ name: 'p', operations: { 'b.only': cell }, features: {}, reasons: { feature: 'x', 'b.only': 'kept', rule: 'y' } }, null, 2)}\n`;
  write('engine/profiles/local.json', profile('on'));
  write('engine/profiles/hosting.json', profile('off'));
  return root;
}

test('generating writes the index, the policy lists and the profile rows, keeping every other part of a profile in place', () => {
  const root = plant();
  catalog.write(root);
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  // The operation's file is named inside a function, under its id: loading the index loads no operation.
  assert.match(read('engine/operations/index.js'), /const DESCRIPTORS = Object\.freeze\(\{\n {2}'a\.run': \(\) => require\('\.\/a-run\.js'\),\n\}\);\n(\/\/.*\n)*const IMPLEMENTATIONS = Object\.freeze\(\{\n {2}'a\.run': \(\) => \{\},\n\}\);\n(\/\/.*\n)*const PATH_TOKENS = Object\.freeze\(\{\n {2}local: Object\.freeze\(\[\]\),\n {2}hosting: Object\.freeze\(\[\]\),\n\}\);\n(\/\/.*\n)*const DECLARABLE = Object\.freeze\(\{ services: Object\.freeze\(\[\]\), uses: Object\.freeze\(\[\]\) \}\);\nmodule\.exports = \{ DESCRIPTORS, IMPLEMENTATIONS, PATH_TOKENS, DECLARABLE \};/);
  assert.match(read('engine/contract/request-operations.js'), /REQUEST_OPERATIONS = Object\.freeze\(\['a\.run', 'b\.only'\]\);\nconst POLICY_ONLY_OPERATIONS = Object\.freeze\(\['b\.only'\]\);/);
  const hosting = JSON.parse(read('engine/profiles/hosting.json'));
  assert.deepEqual(hosting.operations, { 'a.run': 'off', 'b.only': 'off' });
  // b.only's reason is dropped (its catalogue file gives none); a.run's new one goes after the last operation reason, before the rule.
  assert.deepEqual(Object.keys(hosting.reasons), ['feature', 'a.run', 'rule']);
  assert.deepEqual(catalog.stale(root), []);
});

test('an operation\'s hosted file is listed apart from its module, with what its run needs, and is held to the rules a module is', () => {
  const root = plant();
  const write = (rel, text) => fs.writeFileSync(path.join(root, rel), text);
  const file = path.join(root, 'engine/operations/catalog/a.run.json');
  const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
  const named = (hostedModule) => fs.writeFileSync(file, JSON.stringify({ ...entry, hostedModule }));
  fs.mkdirSync(path.join(root, 'engine/features'));
  write('engine/features/live.js', '');
  write('engine/operations/a-run.js', "module.exports = { id: 'a.run', input: { properties: { spec: {}, count: {} } } };\n");
  write('engine/operations/a-live.js', "const live = (...args) => require('../features/live.js').live(...args);\nmodule.exports = { id: 'a.run', live, input: { properties: { spec: {} } } };\n");
  named('a-live.js');
  catalog.write(root);
  const index = require(path.join(root, 'engine/operations/index.js'));
  assert.match(String(index.DESCRIPTORS['a.run']), /a-run\.js/);
  // In a file apart, which the index does not name: the command line loads the index.
  const hosted = require(path.join(root, 'engine/hosted-operations.js'));
  assert.match(String(hosted['a.run'].descriptor), /a-live\.js/);
  assert.match(String(hosted['a.run'].implementation), /features\/live\.js/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'engine/operations/index.js'), 'utf8'), /live|hosted/);
  assert.deepEqual([index.PATH_TOKENS.local, index.PATH_TOKENS.hosting], [['count', 'spec'], ['spec']]);
  write('engine/operations/a-live.js', "require('./a-run.js');\nmodule.exports = { id: 'a.run' };\n");
  assert.deepEqual(catalog.operationRequires(root), ['a-live.js requires a-run.js']);
  for (const name of ['a-run.js', 'nowhere.js', '../features/live.js', null]) {
    named(name);
    assert.throws(() => catalog.readCatalog(root), /hostedModule .* must match a file/, String(name));
  }
});

test('an operation\'s implementation is the requires its file makes inside a function, with those of a shared file it uses; one that requires another operation\'s file is reported', () => {
  const root = plant();
  const write = (rel, text) => fs.writeFileSync(path.join(root, rel), text);
  fs.mkdirSync(path.join(root, 'engine/contract'));
  fs.mkdirSync(path.join(root, 'engine/features'));
  for (const file of ['contract/r.js', 'features/lint.js', 'features/in-run.js', 'features/draw.js', 'features/own.js']) write(`engine/${file}`, '');
  write('engine/operations/a-run.js', [
    "const { R } = require('../contract/r.js');",
    "const lint = (...args) => require('../features/lint.js').lint(...args);",
    "// require('../features/in-a-comment.js')",
    "module.exports = { id: 'a.run', async run({ input }) { require('../features/in-run.js'); require('../features/lint.js'); return lint(input, R, 'require(\\'../x.js\\')'); } };",
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'engine/operations/catalog/c.use.json'), JSON.stringify({ id: 'c.use', order: 30, module: 'c-use.js', policyOnly: false, variants: [], local: { 'c.use': 'on' }, hosting: { 'c.use': 'off' }, reasons: { local: {}, hosting: {} } }));
  // What two operations share is a file of engine/operations/shared/: its own lazy requires, named from this folder, are part of
  // what an operation that requires it loads before it runs.
  fs.mkdirSync(path.join(root, 'engine/operations/shared'));
  write('engine/operations/shared/draw.js', "const draw = (...args) => require('../../features/draw.js').draw(...args);\nmodule.exports = { draw };\n");
  write('engine/operations/c-use.js', "const { draw } = require('./shared/draw.js');\nmodule.exports = { id: 'c.use', async run() { return require('../features/own.js'); } };\n");
  assert.deepEqual(catalog.implementationRequires(root), {
    'a.run': ['../features/lint.js', '../features/in-run.js'],
    'c.use': ['../features/own.js', '../features/draw.js'],
  });
  assert.deepEqual(catalog.operationRequires(root), []);
  // An operation's file that requires another operation's is reported, for --check to refuse: a refusal of the one would then load,
  // and depend on, the other. (Its implementation still takes in the other's, so a tree a test plants this way is generated.)
  write('engine/operations/c-use.js', "const { lint } = require('./a-run.js');\nmodule.exports = { id: 'c.use', async run() { return require('../features/own.js'); } };\n");
  assert.deepEqual(catalog.operationRequires(root), ['c-use.js requires a-run.js']);
  assert.deepEqual(catalog.implementationRequires(root)['c.use'], ['../features/own.js', '../features/lint.js', '../features/in-run.js']);
  write('engine/operations/c-use.js', "module.exports = { id: 'c.use', async run({ input }) { return require(input.which); } };\n");
  assert.deepEqual(catalog.implementationRequires(root)['c.use'], []);
  write('engine/operations/c-use.js', "module.exports = { id: 'c.use', async run() { return require('node:fs'); } };\n");
  assert.throws(() => catalog.implementationRequires(root), /a lazy require of 'node:fs' is not a relative \.js file/);
});

// What the check says of requires between operations it reads off the source with the parser, however the require is written: any
// quote, a path that needs normalising, at the top of the file or inside a function, and through any file the
// operation's own file requires — a shared one, or another of the engine's.
const SIBLING_SPELLINGS = [
  ['double quotes', 'c-use.js', 'const other = require("./a-run.js");', 'c-use.js requires a-run.js'],
  ['a template with nothing substituted', 'c-use.js', 'const other = require(`./a-run.js`);', 'c-use.js requires a-run.js'],
  ['a path that leaves the folder and comes back', 'c-use.js', "const other = require('../operations/a-run.js');", 'c-use.js requires a-run.js'],
  ['inside a function', 'c-use.js', "const other = () => require(\"./a-run.js\");", 'c-use.js requires a-run.js'],
  ['a shared file', 'shared/draw.js', 'const other = require("../a-run.js");', 'c-use.js requires a-run.js (through shared/draw.js)'],
  ['another engine file', '../features/own.js', "const other = require('../operations/a-run.js');", 'c-use.js requires a-run.js (through ../features/own.js)'],
  ['require in parentheses', 'c-use.js', 'const other = (require)("./a-run.js");', 'c-use.js requires a-run.js'],
  ['require and its argument in parentheses, twice over', 'c-use.js', 'const other = ((require))(("./a-run.js"));', 'c-use.js requires a-run.js'],
  ['module.require', 'c-use.js', 'const other = module.require("./a-run.js");', 'c-use.js requires a-run.js'],
  ['module.require, in parentheses', 'c-use.js', 'const other = ((module).require)("./a-run.js");', 'c-use.js requires a-run.js'],
];
for (const [what, file, line, said] of SIBLING_SPELLINGS) {
  test(`an operation's file that requires another operation's is reported however it is written: ${what}`, () => {
    const root = plant();
    const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, 'engine/operations', rel)), { recursive: true }); fs.writeFileSync(path.join(root, 'engine/operations', rel), text); };
    fs.writeFileSync(path.join(root, 'engine/operations/catalog/c.use.json'), JSON.stringify({ id: 'c.use', order: 30, module: 'c-use.js', policyOnly: false, variants: [], local: { 'c.use': 'on' }, hosting: { 'c.use': 'off' }, reasons: { local: {}, hosting: {} } }));
    write('a-run.js', "module.exports = { id: 'a.run' };\n");
    write('shared/draw.js', 'module.exports = {};\n');
    write('../features/own.js', 'module.exports = {};\n');
    write('c-use.js', "const shared = require('./shared/draw.js');\nmodule.exports = { id: 'c.use', async run() { return require('../features/own.js'); } };\n");
    assert.deepEqual(catalog.operationRequires(root), [], 'control: nothing is reported before the require is planted');
    const at = path.join(root, 'engine/operations', file);
    fs.writeFileSync(at, `${line}\n${fs.readFileSync(at, 'utf8')}`);
    assert.deepEqual(catalog.operationRequires(root), [said]);
    // Written where the parser reads no require — a comment, a string — it is none.
    fs.writeFileSync(at, `// ${line}\nconst text = ${JSON.stringify(line)};\n${fs.readFileSync(at, 'utf8').split('\n').slice(1).join('\n')}`);
    assert.deepEqual(catalog.operationRequires(root), []);
  });
}

// The whole of `--check` over a copy of the engine with one such require in it: the generated files are current (a require at the
// top of a file is not part of the index) and every descriptor passes, and the check still fails, naming the two files — by the
// file the require LOADS. On Windows this includes an absolute path with a lower-case drive letter.
const WINDOWS = process.platform === 'win32';
const lowerDrive = (file) => file[0].toLowerCase() + file.slice(1);
// One copy of the engine for all the cases, made at the first: each case plants what it plants and takes it out.
let copied = null;
function engineCopy() {
  if (copied) return copied;
  const { registeredEngine } = require('../../../engine/tests/helpers/registered-engine.js');
  const own = fs.readFileSync(path.join(SORTED_TESTS_DIR, '../../../../../plugins/model-apps/engine/operations/spec-lint.js'), 'utf8');
  const planted = registeredEngine({ plant: { 'operations/spec-lint.js': own } });
  copied = { root: path.dirname(planted.engineDir), engine: planted.engineDir, operations: path.join(planted.engineDir, 'operations'), own };
  return copied;
}
for (const [what, line, applies] of [
  ['in double quotes', 'require("./spec-validate.js");', true],
  ['with require in parentheses', '(require)("./spec-validate.js");', true],
  ['by its whole path, the drive letter in lower case', (operations) => `require(${JSON.stringify(lowerDrive(path.join(operations, 'spec-validate.js')))});`, WINDOWS],
  ['through module.require', 'module.require("./spec-validate.js");', true],
]) {
  test(`--check fails a tree in which an operation's file requires another's ${what}`, { skip: applies ? false : 'this platform does not make that spelling a name of the other operation\'s file' }, () => {
    const { root, operations, own } = engineCopy();
    const lint = path.join(operations, 'spec-lint.js');
    try {
      fs.writeFileSync(lint, `${own}\n${typeof line === 'function' ? line(operations) : line}\n`);
      assert.deepEqual(catalog.stale(root), [], 'control: the generated files are current');
      assert.throws(() => catalog.check(root), /spec-lint\.js requires spec-validate\.js/);
    } finally {
      // The copy is the next case's too: it is put back as it was (the check reads the files anew each time it is asked).
      fs.writeFileSync(lint, own);
    }
    assert.deepEqual(catalog.check(root), { stale: [] }, 'control: the copy passes once the require is taken out');
  });
}

// The check and the generator refuse symbolic links or aliases within the engine, whether or not anything requires them.
const CAN_LINK = (() => {
  const dir = makeTempDir('operations-catalog-link-');
  fs.writeFileSync(path.join(dir, 'a.js'), '');
  try { fs.symlinkSync('a.js', path.join(dir, 'b.js'), 'file'); return true; } catch { return false; }
})();
const SIBLING = "require('../../operations/spec-validate.js');\n";
const LINKS = [
  // [what, the files and links to make (paths from engine/), the require planted in spec-lint.js or null, what the refusal names, whether this account can make it]
  ['a symbolic link beside an operation, required by nothing', [['link', 'operations/aaa-alias.js', 'spec-validate.js']], null, ['engine/operations/aaa-alias.js (a symbolic link)'], CAN_LINK],
  ['a hard link beside an operation, required by nothing', [['hard', 'operations/aaa-alias.js', 'operations/spec-validate.js']], null, ['engine/operations/aaa-alias.js', 'engine/operations/spec-validate.js'], true],
  ['a symbolic link in another folder, required by an operation', [['link', 'features/aaa-alias.js', path.join('..', 'operations', 'spec-validate.js')]], 'require("../features/aaa-alias.js");', ['engine/features/aaa-alias.js (a symbolic link)'], CAN_LINK],
  ['a hard link in another folder, required by nothing', [['hard', 'features/aaa-alias.js', 'operations/spec-validate.js']], null, ['engine/features/aaa-alias.js', 'engine/operations/spec-validate.js'], true],
  ['a symbolic link with no extension to a helper that requires another operation, required under that name',
    [['file', 'features/row-helper.js', "require('../operations/spec-validate.js');\n"], ['link', 'features/z-helper', 'row-helper.js']], 'require("../features/z-helper");', ['engine/features/z-helper (a symbolic link)'], CAN_LINK],
  ['a hard link with no extension, required by nothing', [['hard', 'features/z-helper', 'operations/spec-validate.js']], null, ['engine/features/z-helper', 'engine/operations/spec-validate.js'], true],
  ['a catalogue declaration that is a symbolic link to a JavaScript file', [['link', 'operations/catalog/zzz.json', path.join('..', 'spec-validate.js')]], null, ['engine/operations/catalog/zzz.json (a symbolic link)'], CAN_LINK],
  ['two helpers that are one file under two folders, whose own requires load different files',
    [['file', 'features/row-a/helper.js', "require('./leaf.js');\n"], ['hard', 'features/row-b/helper.js', 'features/row-a/helper.js'], ['file', 'features/row-a/leaf.js', 'module.exports = {};\n'], ['file', 'features/row-b/leaf.js', SIBLING]],
    'require("../features/row-a/helper.js"); require("../features/row-b/helper.js");', ['engine/features/row-a/helper.js', 'engine/features/row-b/helper.js'], true],
  ['a link to a folder', [['folder', 'features/aaa-folder', 'operations']], null, ['engine/features/aaa-folder (a symbolic link)'], CAN_LINK || WINDOWS],
];
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
for (const [what, made, line, named, applies] of LINKS) {
  test(`--check and the generator refuse a tree that holds ${what}`, { skip: applies ? false : 'this account may not make a symbolic link' }, () => {
    const { root, engine, operations, own } = engineCopy();
    const lint = path.join(operations, 'spec-lint.js');
    const at = (name) => path.join(engine, ...name.split('/'));
    const created = [];
    const folders = [];
    try {
      for (const [kind, name, of] of made) {
        for (let dir = path.dirname(at(name)); !fs.existsSync(dir); dir = path.dirname(dir)) folders.unshift(dir);
        fs.mkdirSync(path.dirname(at(name)), { recursive: true });
        if (kind === 'file') fs.writeFileSync(at(name), of);
        else if (kind === 'hard') fs.linkSync(at(of), at(name));
        else if (kind === 'link') fs.symlinkSync(of, at(name), 'file');
        else fs.symlinkSync(at(of), at(name), WINDOWS ? 'junction' : 'dir');
        created.push(at(name));
      }
      if (line) fs.writeFileSync(lint, `${own}\n${line}\n`);
      for (const [asked, ask] of [['the check', () => catalog.check(root)], ['what is stale', () => catalog.stale(root)], ['the generator', () => catalog.write(root)],
        ['the requires between operations', () => catalog.operationRequires(root)], ['the implementation lists', () => catalog.implementationRequires(root)]]) {
        assert.throws(ask, (error) => {
          assert.match(error.message, /the engine's sources must be plain files/, asked);
          for (const name of named) assert.match(error.message, new RegExp(escaped(name)), `${asked} names ${name}`);
          return true;
        }, asked);
      }
    } finally {
      fs.writeFileSync(lint, own);
      // A link is taken away as a link (never through it), then the files and folders this case made.
      for (const file of created.reverse()) { try { fs.unlinkSync(file); } catch { fs.rmdirSync(file); } }
      for (const dir of folders.reverse()) fs.rmSync(dir, { recursive: true, force: true });
    }
    assert.deepEqual(catalog.check(root), { stale: [] }, 'control: the copy passes once the link is taken out');
  });
}

test('--check refuses a linked engine directory rather than walking its target', { skip: CAN_LINK || WINDOWS ? false : 'this account may not make a symbolic link' }, () => {
  const { engine } = engineCopy();
  const root = makeTempDir('catalog-root-link-');
  fs.symlinkSync(engine, path.join(root, 'engine'), WINDOWS ? 'junction' : 'dir');
  assert.throws(() => catalog.check(root), /the engine's sources must be plain files.*engine \(a symbolic link\)/);
});

test('--check accepts a second hard link outside the engine tree', () => {
  const { root, operations } = engineCopy();
  const backup = path.join(root, 'backup.js');
  fs.linkSync(path.join(operations, 'spec-validate.js'), backup);
  try {
    assert.deepEqual(catalog.check(root), { stale: [] });
  } finally {
    fs.unlinkSync(backup);
  }
});

test('--check and the generator refuse a descriptor whose name differs from the listing only by case', () => {
  const { root, operations, own } = engineCopy();
  const lint = path.join(operations, 'spec-lint.js');
  const upper = path.join(operations, 'Spec-lint.js');
  fs.unlinkSync(lint);
  try {
    fs.writeFileSync(upper, `throw new Error('descriptor ran before its name was checked');\n${own}`);
    assert.ok(fs.readdirSync(operations).includes('Spec-lint.js'));
    for (const run of [catalog.check, catalog.write]) {
      assert.throws(() => run(root), (error) => {
        assert.match(error.message, /engine\/operations\/catalog\/spec\.lint\.json:.*"spec-lint\.js"/);
        assert.match(error.message, FILE_NAME_RULE);
        return true;
      });
    }
  } finally {
    fs.unlinkSync(upper);
    fs.writeFileSync(lint, own);
  }
});

const UNSUPPORTED = [
  ['an extensionless helper', '../features/row-helper', 'features/row-helper'],
  ['a .cjs helper', '../features/row-helper.cjs', 'features/row-helper.cjs'],
  ['an on-disk .JS helper', '../features/row-helper.JS', 'features/row-helper.JS'],
  ['a request for the parent directory', '..', 'index.js'],
  ['a request for the current directory', '.', 'operations/index.js'],
  ['a directory with a .js suffix', '../features/row-helper.js', 'features/row-helper.js/index.js'],
  ['a missing .js file', '../features/row-helper.js'],
  ['a name spelt with different case', '../features/ROW-HELPER.js', 'features/row-helper.js'],
  ['a name spelt with a backslash', '.\\spec-validate.js'],
  ['an existing name with a space', './row data.json', 'operations/row data.json'],
  ['an existing name with a leading dot', './.rowdata.json', 'operations/.rowdata.json'],
  ['a parent step after a named segment', '../operations/shared/../spec-validate.js'],
  ['a source reached through another .js file', '../features/row-helper', 'features/row-helper', 'features/row-reader.js'],
];
for (const [what, request, fixture, reader] of UNSUPPORTED) {
  test(`--check and the generator refuse an unsupported request: ${what}`, () => {
    const { root, engine, operations, own } = engineCopy();
    const lint = path.join(operations, 'spec-lint.js');
    const helper = fixture && path.join(engine, fixture);
    const through = reader && path.join(engine, reader);
    const isIndex = helper && fs.existsSync(helper);
    const previous = isIndex && fs.readFileSync(helper, 'utf8');
    const line = (specifier) => `require(${JSON.stringify(specifier)});\n`;
    try {
      if (helper) {
        fs.mkdirSync(path.dirname(helper), { recursive: true });
        const toSibling = path.relative(path.dirname(helper), path.join(operations, 'spec-validate.js')).split(path.sep).join('/');
        fs.writeFileSync(helper, `${previous || ''}\n${line(toSibling.startsWith('.') ? toSibling : `./${toSibling}`)}`);
      }
      if (through) fs.writeFileSync(through, line('./row-helper'));
      // One require would fail at load time; the check must report its source diagnostic first.
      const call = line(reader ? `../${reader}` : request);
      const planted = what === 'a missing .js file' ? call : request.endsWith('.json') ? `const unused = () => ${call}` : `if (false) ${call}`;
      fs.writeFileSync(lint, `${own}\n${planted}`);
      const importing = reader ? `engine/${reader}` : 'engine/operations/spec-lint.js';
      for (const run of [catalog.check, catalog.write]) {
        assert.throws(() => run(root), (error) => {
          assert.ok(error.message.includes(importing), error.message);
          assert.ok(error.message.includes(JSON.stringify(reader ? './row-helper' : request)), error.message);
          assert.match(error.message, FILE_NAME_RULE);
          return true;
        });
      }
    } finally {
      fs.writeFileSync(lint, own);
      if (through) fs.unlinkSync(through);
      if (isIndex) fs.writeFileSync(helper, previous);
      else if (helper) {
        fs.unlinkSync(helper);
        if (what === 'a directory with a .js suffix') fs.rmdirSync(path.dirname(helper));
      }
    }
  });
}

test('--check and the generator accept an existing name with a leading underscore', () => {
  const { root, operations, own } = engineCopy();
  const lint = path.join(operations, 'spec-lint.js');
  const data = path.join(operations, '_rowdata.json');
  const index = path.join(operations, 'index.js');
  const previous = fs.readFileSync(index);
  try {
    fs.writeFileSync(data, '{}\n');
    fs.writeFileSync(lint, `${own}\nconst unused = () => require('./_rowdata.json');\n`);
    assert.deepEqual(catalog.write(root), ['engine/operations/index.js']);
    assert.match(fs.readFileSync(index, 'utf8'), /require\('\.\/_rowdata\.json'\)/);
    assert.deepEqual(catalog.check(root), { stale: [] });
  } finally {
    fs.writeFileSync(index, previous);
    fs.writeFileSync(lint, own);
    fs.unlinkSync(data);
  }
});

test('every request in the regenerated engine index has a relative prefix', () => {
  const source = catalog.generated().find(({ file }) => file.endsWith(path.join('operations', 'index.js'))).text;
  const requests = [...source.matchAll(/\brequire\('([^']*)'\)/g)].map(([, request]) => request);
  assert.ok(requests.length > catalog.readCatalog().filter(({ module }) => module).length, 'covers descriptors and preloads');
  for (const request of requests) assert.match(request, /^\.\.?\//);
});

test('the index generator refuses unsafe requests at emission', () => {
  const entries = [{ id: 'a.run', module: 'a-run.js' }];
  for (const request of ['.rowdata.json', 'row-data.json', './row data.json', './Row-data.json']) {
    assert.throws(() => catalog.renderIndex(entries, { 'a.run': [request] }), FILE_NAME_RULE);
  }
  assert.throws(() => catalog.renderIndex([{ id: 'a.run', module: 'A-run.js' }]), FILE_NAME_RULE);
});

test('--check accepts a .json request without following its contents as source', () => {
  const { root, engine, operations, own } = engineCopy();
  const lint = path.join(operations, 'spec-lint.js');
  const data = path.join(engine, 'features', 'row-data.json');
  try {
    // Deliberately not JSON: it would make a forbidden sibling edge if parsed as JavaScript. Do not execute it.
    fs.writeFileSync(data, "require('../operations/spec-validate.js');\n");
    fs.writeFileSync(lint, `${own}\nif (false) require('../features/row-data.json');\n`);
    assert.deepEqual(catalog.check(root), { stale: [] });
    fs.writeFileSync(lint, `${own}\nconst unused = () => require('../features/row-data.json');\n`);
    assert.ok(catalog.implementationRequires(root)['spec.lint'].includes('../features/row-data.json'));
  } finally {
    fs.writeFileSync(lint, own);
    fs.unlinkSync(data);
  }
});

// One reading of a call, for the check of requires between operations and for the lists the generator writes: `require(…)` and
// `module.require(…)`, in any parentheses, are the same require to both. Changing only the spelling of an operation's lazy
// require therefore leaves the generated index as it is — current — and the check passing.
test('an operation\'s lazy require written as module.require generates the list require generates, and leaves the index current', () => {
  const { root, operations, own } = engineCopy();
  const lint = path.join(operations, 'spec-lint.js');
  const written = "lazyFunctions(() => require('../features/app/lint-report.js'))";
  assert.ok(own.includes(written), 'control: spec-lint.js makes that lazy require');
  const lists = catalog.implementationRequires(root);
  try {
    for (const spelling of ["module.require('../features/app/lint-report.js')", "(require)('../features/app/lint-report.js')", "((module).require)((\"../features/app/lint-report.js\"))", 'require(`../features/app/lint-report.js`)']) {
      fs.writeFileSync(lint, own.replace(written, `lazyFunctions(() => ${spelling})`));
      assert.deepEqual(catalog.check(root), { stale: [] }, spelling);
      assert.deepEqual(catalog.implementationRequires(root), lists, spelling);
      assert.deepEqual(catalog.stale(root), [], `${spelling}: the index is current`);
    }
  } finally {
    fs.writeFileSync(lint, own);
  }
  assert.ok(lists['spec.lint'].includes('../features/app/lint-report.js'), 'control: the list holds that file');
});
test('--check passes the tree as it is', () => {
  assert.deepEqual(catalog.check(), { stale: [] });
});

test('known limits: --check treats a locally bound module.require as a sibling import', () => {
  const { root, operations, own } = engineCopy();
  const lint = path.join(operations, 'spec-lint.js');
  try {
    fs.writeFileSync(lint, `${own}\n{ const module = { require(value) { return value; } }; module.require('./spec-validate.js'); }\n`);
    assert.throws(() => catalog.check(root), /spec-lint\.js requires spec-validate\.js/);
  } finally {
    fs.writeFileSync(lint, own);
  }
});

test('known limits: --check reports nothing stale for an aliased sibling cycle that captures an export', () => {
  const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
  const { registeredEngine } = require('../../../engine/tests/helpers/registered-engine.js');
  const plant = {};
  for (const [file, injected] of [
    ['spec-validate.js', "const siblingLoader = require; siblingLoader('./spec-render.js');"],
    ['spec-render.js', "const siblingLoader = require; const siblingReady = Object.hasOwn(siblingLoader('./spec-validate.js'), 'id');"],
  ]) {
    const name = `operations/${file}`;
    let source = fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', name), 'utf8');
    if (file === 'spec-render.js') {
      const render = 'text = renderAppPreview(spec);';
      assert.ok(source.includes(render), 'control: spec-render.js assigns the guarded preview result');
      source = source.replace(render, "text = (siblingReady ? '[ready]\\n' : '[partial]\\n') + renderAppPreview(spec);");
    }
    plant[name] = source.replace(/^'use strict';/, `'use strict';\n${injected}`);
  }
  const { engineDir } = registeredEngine({ plant });
  assert.deepEqual(catalog.check(path.dirname(engineDir)), { stale: [] });
});

test('a declaration whose module and policyOnly disagree, or that lacks a profile cell, is refused before anything is written', () => {
  const root = plant();
  const file = path.join(root, 'engine/operations/catalog/b.only.json');
  const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...entry, policyOnly: false }));
  assert.throws(() => catalog.write(root), /policyOnly is true exactly when module is null/);
  fs.writeFileSync(file, JSON.stringify({ ...entry, hosting: {} }));
  assert.throws(() => catalog.write(root), /hosting\.b\.only has no cell/);
  assert.equal(fs.existsSync(path.join(root, 'engine/operations/index.js')), false);
});

test('a catalogue file cannot turn an operation on for hosting, nor write a path or a quote into the generated files', () => {
  const root = plant();
  const file = path.join(root, 'engine/operations/catalog/b.only.json');
  const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...entry, hosting: { 'b.only': 'on' } }));
  assert.throws(() => catalog.readCatalog(root), /hosting\.b\.only is 'on'; only HOSTING_NOT_OFF/);
  fs.writeFileSync(file, JSON.stringify({ ...entry, module: '../../hooks/x.js', policyOnly: false }));
  assert.throws(() => catalog.readCatalog(root), FILE_NAME_RULE);
  fs.writeFileSync(path.join(root, "engine/operations/catalog/b'x.json"), JSON.stringify({ ...entry, id: "b'x", local: { "b'x": 'on' }, hosting: { "b'x": 'off' } }));
  fs.writeFileSync(file, JSON.stringify(entry));
  assert.throws(() => catalog.readCatalog(root), /is not an operation id/);
});

// The registry checks what a descriptor declares of the engine — its services, the views of its run — against the engine's own
// lists, which it cannot require (it requires nothing above its folder): it reads a generated copy. The copy is the lists.
test('the names a descriptor may declare of the engine are generated from the engine\'s own lists, and a list that grows makes the index stale', () => {
  const engine = '../../../../../../plugins/model-apps/engine/';
  const { DECLARABLE } = require(`${engine}operations/index.js`);
  const own = { services: [...require(`${engine}services.js`).SERVICES], uses: [...require(`${engine}bindings.js`).USES] };
  assert.deepEqual({ services: [...DECLARABLE.services], uses: [...DECLARABLE.uses] }, own);
  assert.deepEqual(catalog.declarable(), own);
  assert.ok(own.services.length && own.uses.length, 'the lists are read (control)');
  const index = (declared) => catalog.renderIndex(catalog.readCatalog(), catalog.implementationRequires(), catalog.pathTokens(), declared);
  assert.equal(index(own), catalog.generated().find((g) => g.file.endsWith(path.join('operations', 'index.js'))).text);
  assert.notEqual(index({ ...own, services: [...own.services, 'clock'] }), index(own));
});

// Five operations used to require another operation's file, and so loaded that operation's implementation before their own run.
// What they shared is in engine/operations/shared/ now; what each loads before it runs is what it loaded then.
test('an operation that took in another\'s implementation still loads it before it runs', () => {
  assert.deepEqual(catalog.operationRequires(), [], 'no operation\'s file requires another\'s');
  const lists = catalog.implementationRequires();
  for (const [id, other] of [['spec.lint', 'spec.validate'], ['app.plan', 'spec.validate'], ['app.build', 'app.plan'], ['dataverse.read', 'dataverse.request'], ['spec.writeDoc', 'spec.render']]) {
    for (const spec of lists[other]) assert.ok(lists[id].includes(spec), `${id} loads ${spec}, as ${other} does`);
  }
  assert.deepEqual(lists['spec.writeDoc'], ['../contract/app-spec.js', '../support/utf8.js', '../features/app/preview.js', '../features/forms/preview.js', '../features/app/spec-doc.js', '../features/app/design-gaps.js']);
  assert.deepEqual(lists['app.build'], ['../build/apply-run.js', '../support/stages.js', '../state/content-hash.js', '../contract/app-spec.js', '../build/plan-run.js']);
});
