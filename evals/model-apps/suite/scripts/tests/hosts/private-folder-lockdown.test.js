'use strict'; // @test area=hosts layer=entry kind=behaviour
// How a private folder gets its access rules (host/private-folder.js lockDownFolder, makePrivateFolder): what is looked at before anything is changed, the ONE change, and what is read back.
//
// Why one change. A private folder is locked down again for every file put in it — a data fix writes its plan, its review, its journal and its results into one folder — so the way it is locked down runs
// while the folder already holds business data. A lock-down made of several steps has states between them: a list reset to what the parent folder hands down is WIDER than the private one it replaces, and a
// process stopped between two steps leaves the folder in one of those states. One change has none: the folder's rules are what they were, or the current user's alone.
//
// Windows: the rule is that NOTHING reads a list — a folder is the user's alone when a program's whole reply is exactly the one record expected, and any other folder is given the user's list whole.
// The route is driven here by a stand-in for the machine (helpers/windows-access-stand-in.js: the programs, and the helper) that keeps a path's list as text, so the tests run on every platform; the
// POSIX route by a stand-in for `fs`. The real programs and the real file system are used where the platform has them (the tests say which).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { untilPidGone } = require('../helpers/pid-gone.js');
const { PARENT_KINDS, whatOneCallLeaves } = require('../helpers/windows-parent-kinds.js');

const PRIVATE_FOLDER = path.join(PLUGIN_ROOT, 'scripts', 'host', 'private-folder.js');
const { createPrivateFile, lockDownFolder, makePrivateFolder, makePrivateTempFolder } = require(PRIVATE_FOLDER);
const HELPER = path.join(PLUGIN_ROOT, 'scripts', 'host', 'windows-access-helper.js');
const { machine, SID, WIN_ENV, E, EF, exited, notStarted } = require('../helpers/windows-access-stand-in.js');

const WINDOWS = process.platform === 'win32';
const BYTES = Buffer.from('{"synthetic":"private value"}');
// A refusal is one of the module's own texts, WHOLE: a test names the text a maker reads.
const refused = (reason) => (error) => error.code === 'PRIVATE_FOLDER' && (reason instanceof RegExp ? reason.test(error.reason) : error.reason === reason);
const REPLACE_FAILED = 'the folder\'s access list could not be replaced';
const NOT_ALONE = 'the folder\'s access list is not the current user\'s alone';
const FILE_NOT_ALONE = 'the file\'s access list is not the current user\'s alone';
const OVERFLOW = 'the access helper printed more than an answer can be';
const NOT_MADE = 'the folder is not the folder that was made';
const NOT_ASKED = 'how this machine writes the current user\'s account could not be asked';
const WHOAMI = ['whoami', '/user', '/fo', 'csv', '/nh'];
const read = (target) => ['cacls', target, '/S', '/L'];
const literal = (target) => path.toNamespacedPath(target);
// What a folder made in a user's temporary folder has: nothing of its own, and what its parent hands down.
const FROM_PARENT = `D:AI(A;OICIID;FA;;;BA)(A;OICIID;FA;;;SY)(A;OICIID;FA;;;${SID})`;
// The stand-in tests name their folders to `cacls`, which takes a name only when the whole path is ASCII (host/private-folder.js namedForFastPath): under a temporary folder that is not, the
// lock-down rightly goes another way than these tests pin.
const ASCII_TEMP = !/[^\x20-\x7e]/.test(require('node:os').tmpdir());
const NEEDS_ASCII = !ASCII_TEMP && 'the temporary folder\'s path is not ASCII: the lock-down reads such a path through its helper, which other tests pin';
const there = (name = 'plan') => {
  const dir = path.join(makeTempDir('private-lockdown-'), name);
  fs.mkdirSync(dir);
  return dir;
};

// --- Windows: the rule -------------------------------------------------------------------------------------------------------------------------------------

test('Windows: a folder this module has itself just made takes ONE call of icacls — inheritance off and the user\'s grant, in one write — and is read back; nothing else is started', { skip: NEEDS_ASCII }, () => {
  const dir = path.join(makeTempDir('private-lockdown-'), 'plan');
  const m = machine();
  const folder = makePrivateFolder(dir, m.deps());
  assert.ok(fs.statSync(dir).isDirectory(), 'the folder is made');
  assert.deepStrictEqual(m.calls, [WHOAMI, ['icacls', dir, '/inheritance:r', '/grant:r', `*${SID}:(OI)(CI)F`, '/L'], read(dir)]);
  assert.strictEqual(m.state.get(dir), E());
  assert.strictEqual(folder.dir, dir);
});

test('Windows: the make is exclusive and not recursive — a folder that is there, or whose parent is not, is the system\'s own error, and no program is started for it', () => {
  const dir = there();
  const m = machine({ lists: { [dir]: FROM_PARENT } });
  assert.throws(() => makePrivateFolder(dir, m.deps()), (error) => error.code === 'EEXIST');
  assert.throws(() => makePrivateFolder(path.join(dir, 'a', 'b'), m.deps()), (error) => error.code === 'ENOENT');
  assert.deepStrictEqual(m.calls, [], 'nothing was asked, and nothing changed');
  assert.strictEqual(fs.existsSync(path.join(dir, 'a')), false, 'no parent was made');
});

// Every list a folder that was there can have, and every text a program can print for it: each is "not the user's alone", and none is read any further.
const NOT_E = {
  'what its parent hands down': FROM_PARENT,
  'another account beside the user': `${E()}(A;OICI;FA;;;BA)`,
  'a deny beside the user': `${E()}(D;OICI;DC;;;WD)`,
  'the user, with less than full control': `D:PAI(A;OICI;0x1200a9;;;${SID})`,
  'the user alone, not protected': `D:AI(A;OICI;FA;;;${SID})`,
  'the user alone, not handed down': `D:PAI(A;;FA;;;${SID})`,
  'a file\'s list': EF(),
  'another account alone': E('S-1-5-18'),
  'no list at all, which lets everyone in': 'D:NO_ACCESS_CONTROL',
  'a protected folder with no list': 'D:PAINO_ACCESS_CONTROL',
  'an empty list': 'D:PAI',
  'no access section': '',
  'an entry whose SID has a hexadecimal authority': `${E()}(A;OICI;FA;;;S-1-0x100000000-1)`,
  'an entry with a condition, for the user': `D:PAI(XA;OICI;FA;;;${SID};(@USER.Title == "x"))`,
  'an entry for an object': `D:PAI(OA;OICI;FA;00000000-0000-0000-0000-000000000000;;${SID})`,
  'the right text in another case': E().toLowerCase(),
  'the right text and a space': `${E()} `,
  'the right text twice': `${E()}${E()}`,
  'text that is no list': 'Access is denied.',
};

test('Windows: a folder that was there and is not EXACTLY the user\'s alone — whatever its list is, and whatever a program prints for it — is given the user\'s list whole: no icacls, and the same one write whatever was read', { skip: NEEDS_ASCII }, () => {
  for (const [what, list] of Object.entries(NOT_E)) {
    const dir = there();
    const m = machine({ lists: { [dir]: list } });
    lockDownFolder(dir, m.deps());
    assert.deepStrictEqual(m.calls, [WHOAMI, read(dir), ['helper.replace', literal(dir), E()], read(dir)], what);
    assert.strictEqual(m.state.get(dir), E(), what);
  }
});

test('Windows: a reply of `cacls` certifies only when the WHOLE of it is the one record for the path that was asked — a record with more in it, or a status, is not that, and the folder is replaced; a reply that does not name the path as it was asked is no record of it, and the helper is asked by the literal name', { skip: NEEDS_ASCII }, () => {
  const notThat = (dir) => ({
    'two records': exited(0, `${dir} "${E()}"\r\n${dir} "${E()}"\r\n\r\n`),
    'text after the record': exited(0, `${dir} "${E()}"\r\nSuccessfully processed 1 files\r\n`),
    'the record, and a status': exited(1, `${dir} "${E()}"\r\n\r\n`),
    'output that is no text': exited(0, null),
  });
  const anotherName = (dir) => ({
    'a record for another path': exited(0, `${dir}x "${E()}"\r\n\r\n`),
    'the path in another case': exited(0, `${dir.toUpperCase() === dir ? dir.toLowerCase() : dir.toUpperCase()} "${E()}"\r\n\r\n`),
    'a line before the record': exited(0, `\r\n${dir} "${E()}"\r\n\r\n`),
    'no quotes': exited(0, `${dir} ${E()}\r\n\r\n`),
    'no output': exited(0, ''),
  });
  for (const [replies, after] of [[notThat, ['helper.replace', 'cacls']], [anotherName, ['helper.read']]]) {
    for (const what of Object.keys(replies('x'))) {
      const dir = there();
      let asked = 0;
      // The folder IS the user's alone: only the first reply about it is not the record.
      const m = machine({ lists: { [dir]: E() }, fail: (name) => { if (name !== 'cacls') return undefined; asked += 1; return asked === 1 ? replies(dir)[what] : undefined; } });
      lockDownFolder(dir, m.deps());
      assert.deepStrictEqual(m.calls.map((call) => call[0]), ['whoami', 'cacls', ...after], what);
      if (after[0] === 'helper.read') assert.deepStrictEqual(m.calls[2], ['helper.read', literal(dir)], what);
    }
  }
});

test('Windows: a path is named to the programs, and compared, in its ABSOLUTE form — `cacls` prints the absolute path for a relative one — and what is handed back is the path as it was given', { skip: NEEDS_ASCII }, () => {
  const dir = there();
  const relative = path.relative(process.cwd(), dir);
  if (path.isAbsolute(relative)) return; // another drive: there is no relative name for it
  const m = machine({ lists: { [dir]: FROM_PARENT } });
  const file = createPrivateFile(relative, 'plan.json', BYTES, m.deps());
  assert.deepStrictEqual(m.calls, [WHOAMI, read(dir), ['helper.replace', literal(dir), E()], read(dir), read(path.join(dir, 'plan.json'))]);
  assert.strictEqual(file, path.join(relative, 'plan.json'), 'the caller gets the name it gave');
  const made = `${relative}-made`;
  const forMade = machine();
  makePrivateFolder(made, forMade.deps());
  assert.deepStrictEqual(forMade.calls.slice(1), [['icacls', path.resolve(made), '/inheritance:r', '/grant:r', `*${SID}:(OI)(CI)F`, '/L'], read(path.resolve(made))]);
});

test('Windows: a folder asked for in another letter case than it is stored in — `cacls` prints the stored spelling — is read back through the helper, by the literal name, and equality is what it was: exact', { skip: NEEDS_ASCII }, () => {
  const dir = there();
  const stored = (asked) => asked.split(dir).join(`${dir}-AS-STORED`);
  const m = machine({ lists: { [dir]: FROM_PARENT }, prints: stored });
  const file = createPrivateFile(dir, 'plan.json', BYTES, m.deps());
  assert.deepStrictEqual(m.calls.map((call) => call[0]), ['whoami', 'cacls', 'helper.read', 'helper.replace', 'cacls', 'helper.read', 'cacls', 'helper.read']);
  assert.strictEqual(m.state.get(dir), E());
  assert.ok(fs.readFileSync(file).equals(BYTES));
  // Without Windows PowerShell there is no literal reader: such a folder is refused, and is as it was.
  const other = there();
  const without = machine({ powershell: false, lists: { [other]: E() }, prints: (asked) => asked.split(other).join(`${other}-AS-STORED`) });
  assert.throws(() => lockDownFolder(other, without.deps()), refused(REPLACE_FAILED));
  assert.strictEqual(without.state.get(other), E());
});

test('Windows: a folder that is already the user\'s alone is not changed at all — a second and a third file read its list and leave it; an ordinary user is never asked about', { skip: NEEDS_ASCII }, () => {
  const dir = there();
  const m = machine({ lists: { [dir]: E() } });
  for (const name of ['plan.json', 'review.txt', 'result.json']) {
    m.calls.length = 0;
    const file = createPrivateFile(dir, name, BYTES, m.deps());
    assert.deepStrictEqual(m.calls, [WHOAMI, read(dir), read(file)], name);
    assert.ok(fs.readFileSync(file).equals(BYTES));
  }
  assert.strictEqual(m.state.get(dir), E());
});

test('Windows: when the one call leaves another list — a folder made where nothing is inherited keeps its maker\'s default list — or does not work, the folder is given the user\'s list whole', { skip: NEEDS_ASCII }, () => {
  const outcomes = {
    'the default list stays beside the grant': { icaclsLeaves: () => `${E()}(A;;FA;;;SY)(A;;FA;;;BA)` },
    'icacls exits 5': { fail: (name) => (name === 'icacls' ? exited(5, 'Access is denied.') : undefined) },
    'icacls exits 1332': { fail: (name) => (name === 'icacls' ? exited(1332) : undefined) },
    'icacls cannot be started': { fail: (name) => (name === 'icacls' ? notStarted('icacls') : undefined) },
  };
  for (const [what, options] of Object.entries(outcomes)) {
    const dir = path.join(makeTempDir('private-lockdown-'), 'plan');
    const m = machine(options);
    makePrivateFolder(dir, m.deps());
    assert.deepStrictEqual(m.calls.map((call) => call[0]), ['whoami', 'icacls', 'cacls', 'helper.replace', 'cacls'], what);
    assert.deepStrictEqual(m.calls[3], ['helper.replace', literal(dir), E()], what);
    assert.strictEqual(m.state.get(dir), E(), what);
  }
});

test('Windows: where the list cannot be replaced — Windows PowerShell cannot be used — the folder is refused in one text, which keeps what icacls ended with; and no file is made', { skip: NEEDS_ASCII }, () => {
  const made = (fail, reason) => {
    const dir = path.join(makeTempDir('private-lockdown-'), 'plan');
    const m = machine({ powershell: false, fail });
    assert.throws(() => makePrivateFolder(dir, m.deps()), refused(reason), reason);
    assert.deepStrictEqual(m.calls.map((call) => call[0]), ['whoami', 'icacls', 'cacls', 'helper.replace']);
  };
  made((name) => (name === 'icacls' ? exited(5) : undefined), `${REPLACE_FAILED}: icacls exited 5`);
  made((name) => (name === 'icacls' ? notStarted('icacls') : undefined), `${REPLACE_FAILED}: icacls could not be started: ENOENT`);
  // A folder that was there is never given the call, so there is nothing of icacls to say.
  const dir = there();
  const m = machine({ powershell: false, lists: { [dir]: FROM_PARENT } });
  assert.throws(() => createPrivateFile(dir, 'plan.json', BYTES, m.deps()), refused(REPLACE_FAILED));
  assert.deepStrictEqual(m.calls, [WHOAMI, read(dir), ['helper.replace', literal(dir), E()]]);
  assert.strictEqual(m.state.get(dir), FROM_PARENT, 'the folder is as it was');
  assert.deepStrictEqual(fs.readdirSync(dir), [], 'and holds nothing');
});

test('Windows: a replacement that is said to be done is believed only when the list reads back the user\'s alone — else the folder is refused, and no file is made', { skip: NEEDS_ASCII }, () => {
  const dir = there();
  const m = machine({ lists: { [dir]: FROM_PARENT }, fail: (name) => (name === 'helper.replace' ? true : undefined) });
  assert.throws(() => createPrivateFile(dir, 'plan.json', BYTES, m.deps()), refused(NOT_ALONE));
  assert.deepStrictEqual(m.calls.map((call) => call[0]), ['whoami', 'cacls', 'helper.replace', 'cacls']);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('Windows: a folder whose name `cacls` and `icacls` cannot take — a trailing dot or space, a name outside ASCII — is never named to them, made here or not: it is read and replaced by its literal path', () => {
  for (const name of ['plan.', 'sp ', 'caf\u00e9', '\u8cc7\u6599']) {
    const dir = path.join(makeTempDir('private-lockdown-'), name);
    const m = machine();
    makePrivateFolder(dir, m.deps());
    assert.deepStrictEqual(m.calls, [WHOAMI, ['helper.read', literal(dir)], ['helper.replace', literal(dir), E()], ['helper.read', literal(dir)]], JSON.stringify(name));
    m.calls.length = 0;
    const file = createPrivateFile(dir, 'plan.json', BYTES, m.deps());
    assert.deepStrictEqual(m.calls, [WHOAMI, ['helper.read', literal(dir)], ['helper.read', literal(file)]], `${JSON.stringify(name)}: a file in it`);
  }
});

test('Windows: a FILE whose name `cacls` cannot take is read by its literal path, in a folder that is read by `cacls`', { skip: NEEDS_ASCII }, () => {
  const dir = there();
  const m = machine({ lists: { [dir]: E() } });
  for (const name of ['review.', 'caf\u00e9.json']) {
    m.calls.length = 0;
    const file = createPrivateFile(dir, name, BYTES, m.deps());
    assert.deepStrictEqual(m.calls, [WHOAMI, read(dir), ['helper.read', literal(file)]], JSON.stringify(name));
  }
});

test('Windows: what the helper read certifies only when it names the very path that was asked AND its access section is exactly the expected one — a folder is replaced otherwise, a file is refused and stays empty', () => {
  const answers = (asked) => ({
    'another path': { name: `${asked}x`, access: E() },
    'no path': { access: E() },
    'an empty access section': { name: asked, access: '' },
    'no access section': { name: asked },
    'the whole descriptor, not its access section': { name: asked, access: `O:BAG:BA${E()}` },
    'no answer': null,
  });
  for (const what of Object.keys(answers('x'))) {
    const dir = there('plan.');
    let asked = 0;
    const m = machine({ lists: { [dir]: E() }, fail: (name, [target]) => { if (name !== 'helper.read') return undefined; asked += 1; return asked === 1 ? answers(target)[what] : undefined; } });
    lockDownFolder(dir, m.deps());
    assert.deepStrictEqual(m.calls.map((call) => call[0]), ['whoami', 'helper.read', 'helper.replace', 'helper.read'], `the folder, ${what}`);
    // And a file: the folder is the user's alone, and what is read about the file is not the record.
    const fileFolder = there('plan.');
    const file = path.join(fileFolder, 'plan.json');
    const forFile = machine({ lists: { [fileFolder]: E() }, fail: (name, [target]) => (name === 'helper.read' && target === literal(file) ? answers(target)[what] : undefined) });
    assert.throws(() => createPrivateFile(fileFolder, 'plan.json', BYTES, forFile.deps()), refused(FILE_NOT_ALONE), `a file, ${what}`);
    assert.strictEqual(fs.statSync(file).size, 0, `a file, ${what}: no byte was written`);
  }
});

test('Windows: where `cacls` cannot be started the lists are read through the helper, from then on — and a `cacls` that ran and exited with a status is not that: its folder is replaced', { skip: NEEDS_ASCII }, () => {
  const dir = there();
  const gone = machine({ lists: { [dir]: E() }, fail: (name) => (name === 'cacls' ? notStarted('cacls') : undefined) });
  const first = createPrivateFile(dir, 'plan.json', BYTES, gone.deps());
  assert.deepStrictEqual(gone.calls, [WHOAMI, read(dir), ['helper.read', literal(dir)], ['helper.read', literal(first)]]);
  gone.calls.length = 0;
  const second = createPrivateFile(dir, 'review.txt', BYTES, gone.deps());
  assert.deepStrictEqual(gone.calls, [WHOAMI, ['helper.read', literal(dir)], ['helper.read', literal(second)]], 'it is not tried again by this process');
  const other = there();
  const exits = machine({ lists: { [other]: E() }, fail: (name, [target]) => (name === 'cacls' && target === other ? exited(1) : undefined) });
  assert.throws(() => lockDownFolder(other, exits.deps()), refused(NOT_ALONE));
  assert.deepStrictEqual(exits.calls.map((call) => call[0]), ['whoami', 'cacls', 'helper.replace', 'cacls']);
});

test('Windows: a helper that printed more than an answer can be is the END of the lock-down — not "not the user\'s alone": no replacement is made and no file, whichever request it was', () => {
  const overflow = () => { throw Object.assign(new Error('more output than a helper has'), { code: 'HELPER_OVERFLOW' }); };
  for (const [request, calls] of [['helper.read', ['whoami', 'helper.read']], ['helper.replace', ['whoami', 'helper.read', 'helper.replace']]]) {
    // A folder read by its literal name, which holds what its parent hands down: a read, and then the replacement, would follow.
    const dir = there('plan.');
    const m = machine({ lists: { [dir]: FROM_PARENT }, fail: (name) => (name === request ? overflow() : undefined) });
    assert.throws(() => createPrivateFile(dir, 'plan.json', BYTES, m.deps()), refused(OVERFLOW), request);
    assert.deepStrictEqual(m.calls.map((call) => call[0]), calls, request);
    assert.strictEqual(m.state.get(dir), FROM_PARENT, `${request}: the folder is as it was`);
    assert.deepStrictEqual(fs.readdirSync(dir), [], `${request}: no file was made`);
  }
  // A file's read: the file stays empty.
  const dir = there('plan.');
  const m = machine({ lists: { [dir]: E() }, fail: (name, [target]) => (name === 'helper.read' && target !== literal(dir) ? overflow() : undefined) });
  assert.throws(() => createPrivateFile(dir, 'plan.json', BYTES, m.deps()), refused(OVERFLOW));
  assert.strictEqual(fs.statSync(path.join(dir, 'plan.json')).size, 0);
});

// --- Windows: how the user is written ------------------------------------------------------------------------------------------------------------------------

// The machine's own account domain, and the five accounts the system writes by a two-letter name.
const MACHINE = 'S-1-5-21-1111111111-2222222222-3333333333';
const TWO_LETTER = [['S-1-5-18', 'SY'], ['S-1-5-19', 'LS'], ['S-1-5-20', 'NS'], [`${MACHINE}-500`, 'LA'], [`${MACHINE}-501`, 'LG']];

test('Windows: a user the system may write by a two-letter name is tried by the SID in full FIRST — a folder that holds it so is the user\'s alone, and the machine is not asked, with Windows PowerShell or without', { skip: NEEDS_ASCII }, () => {
  for (const [sid] of TWO_LETTER) {
    for (const powershell of [true, false]) {
      const dir = there();
      const m = machine({ sid, powershell, lists: { [dir]: E(sid) } });
      const file = createPrivateFile(dir, 'plan.json', BYTES, m.deps());
      assert.deepStrictEqual(m.calls, [WHOAMI, read(dir), read(file)], `${sid}, PowerShell ${powershell}`);
      const made = path.join(makeTempDir('private-lockdown-'), 'plan');
      const forMade = machine({ sid, powershell });
      makePrivateFolder(made, forMade.deps());
      assert.deepStrictEqual(forMade.calls.map((call) => call[0]), ['whoami', 'icacls', 'cacls'], `${sid}: a folder made here`);
    }
  }
});

test('Windows: where the folder does not hold the SID in full the machine is asked — ONCE, without a file — how it writes the user, and a folder that reads back by that name is the user\'s alone; from then on that name is tried first', { skip: NEEDS_ASCII }, () => {
  for (const [sid, name] of TWO_LETTER) {
    const dir = there();
    const m = machine({ sid, writes: () => name, lists: { [dir]: E(name) } });
    const first = createPrivateFile(dir, 'plan.json', BYTES, m.deps());
    assert.deepStrictEqual(m.calls, [WHOAMI, read(dir), ['helper.spell', E(sid)], read(dir), read(first)], `${name}: the SID in full is not there, the machine is asked, and nothing is changed`);
    m.calls.length = 0;
    const second = createPrivateFile(dir, 'review.txt', BYTES, m.deps());
    assert.deepStrictEqual(m.calls, [WHOAMI, read(dir), read(second)], `${name}: asked once`);
  }
});

test('Windows: the same RID proves nothing — a folder that reads back `LA` is another account\'s when the machine writes the user in full, and is given the user\'s list, which is always written with the SID in full', { skip: NEEDS_ASCII }, () => {
  const sid = 'S-1-5-21-8888888888-7777777777-6666666666-500';
  const named = there();
  const other = machine({ sid, lists: { [named]: E('LA') } });
  lockDownFolder(named, other.deps());
  assert.deepStrictEqual(other.calls, [WHOAMI, read(named), ['helper.spell', E(sid)], ['helper.replace', literal(named), E(sid)], read(named)]);
  assert.strictEqual(other.state.get(named), E(sid));
  // And on the machine whose own Administrator it is, what is WRITTEN is still the SID in full: the name is never put into a call.
  const own = there();
  const mine = machine({ sid, writes: () => 'LA', lists: { [own]: FROM_PARENT } });
  lockDownFolder(own, mine.deps());
  assert.deepStrictEqual(mine.calls.find((call) => call[0] === 'helper.replace'), ['helper.replace', literal(own), E(sid)]);
  assert.strictEqual(mine.state.get(own), E('LA'), 'which the machine writes its own way, and which reads back the user\'s alone');
});

test('Windows: an inexact helper spelling is not kept, and an unavailable probe leaves the target unchanged', { skip: NEEDS_ASCII }, () => {
  for (const [sid, name] of TWO_LETTER) {
    const others = TWO_LETTER.map(([, other]) => other).filter((other) => other !== name);
    const answers = [...others.map((other) => E(other)), E('ZZ'), E('BA'), `${E(name)}(A;;FA;;;WD)`, `${E(name)} `, E(name).toLowerCase(), `D:(A;;FA;;;${name})`, EF(name), E(`${MACHINE}-1001`), '', null];
    for (const answer of answers) {
      const dir = there();
      let wrong = true;
      const m = machine({ sid, writes: () => name, lists: { [dir]: FROM_PARENT }, fail: (program) => {
        if (program === 'helper.spell' && wrong) return answer;
        if (program === 'icacls') return notStarted('icacls');
        return undefined;
      } });
      assert.throws(() => lockDownFolder(dir, m.deps()), refused(NOT_ASKED), `${name}: ${JSON.stringify(answer)}`);
      assert.deepStrictEqual(m.calls.slice(0, 3), [WHOAMI, read(dir), ['helper.spell', E(sid)]]);
      assert.deepStrictEqual(m.calls.slice(3).map(([program, , flag]) => [program, flag]), [['icacls', '/reset']]);
      assert.strictEqual(m.state.get(dir), FROM_PARENT, `${name}: ${JSON.stringify(answer)}: nothing changed`);
      wrong = false;
      m.calls.length = 0;
      lockDownFolder(dir, m.deps());
      assert.deepStrictEqual(m.calls.map((call) => call[0]), ['whoami', 'cacls', 'helper.spell', 'cacls', 'helper.replace', 'cacls'], `${name}: ${JSON.stringify(answer)} was not kept: the machine is asked again`);
      assert.strictEqual(m.state.get(dir), E(name));
    }
  }
});

// --- Windows: identity first ---------------------------------------------------------------------------------------------------------------------------------

// The real file system, with what the folder's NAME is at each look given by the test: 'same' (the folder that was looked at first), 'other' (another folder), 'link', 'gone'.
const looks = (sequence) => {
  let n = 0;
  const lstatSync = () => {
    const at = sequence[Math.min(n, sequence.length - 1)];
    n += 1;
    if (at === 'gone') throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return { isSymbolicLink: () => at === 'link', isDirectory: () => at !== 'link', dev: 5n, ino: at === 'other' ? 12n : 11n };
  };
  return { ...fs, lstatSync };
};
const NOT_PLAIN = 'the folder is not a plain folder';
const NOT_SAME = 'the folder is not the folder that was looked at';

test('Windows, identity first: a name that is a link, or another folder, at any look — before a change, before a read or after one — ends the lock-down there: no write follows it, whatever was read', { skip: NEEDS_ASCII }, () => {
  const S = 'same';
  // A folder that was there and holds what its parent hands down: every step a lock-down has would follow.
  const cases = [
    [['link'], NOT_PLAIN, []],
    [['gone'], 'the folder could not be looked at: ENOENT', []],
    [[S, 'other'], NOT_SAME, ['whoami']],
    [[S, S, 'link'], NOT_PLAIN, ['whoami', 'cacls']],
    [[S, S, S, 'other'], NOT_SAME, ['whoami', 'cacls']],
    [[S, S, S, S, 'link'], NOT_PLAIN, ['whoami', 'cacls', 'helper.replace']],
    [[S, S, S, S, S, 'other'], NOT_SAME, ['whoami', 'cacls', 'helper.replace', 'cacls']],
  ];
  for (const [sequence, reason, programs] of cases) {
    const dir = there();
    const m = machine({ lists: { [dir]: FROM_PARENT } });
    assert.throws(() => createPrivateFile(dir, 'plan.json', BYTES, m.deps({ fs: looks(sequence) })), refused(reason), sequence.join(' '));
    assert.deepStrictEqual(m.calls.map((call) => call[0]), programs, sequence.join(' '));
    assert.deepStrictEqual(fs.readdirSync(dir), [], `${sequence.join(' ')}: no file was made`);
  }
  // A folder made here: the one call is not made for a name that is no longer that folder.
  const made = path.join(makeTempDir('private-lockdown-'), 'plan');
  const m = machine();
  assert.throws(() => makePrivateFolder(made, m.deps({ fs: looks([S, S, 'link']) })), refused(NOT_PLAIN));
  assert.deepStrictEqual(m.calls, [WHOAMI]);
});

test('Windows, identity first: a file\'s list is read between two looks at the folder too — a folder put at the name while the file\'s list was read is refused, and the file stays empty', { skip: NEEDS_ASCII }, () => {
  for (const sequence of [['same', 'same', 'same', 'other'], ['same', 'same', 'same', 'same', 'link']]) {
    const dir = there();
    const m = machine({ lists: { [dir]: E() } });
    assert.throws(() => createPrivateFile(dir, 'plan.json', BYTES, m.deps({ fs: looks(sequence) })), refused(sequence.includes('link') ? NOT_PLAIN : NOT_SAME));
    assert.strictEqual(fs.statSync(path.join(dir, 'plan.json')).size, 0, 'no byte was written');
  }
});

// --- Windows: a folder that cannot be looked at ----------------------------------------------------------------------------------------------------------------

// The real file system, for a folder whose list lets the user in nowhere as Node 20 finds it: the folder cannot be looked at (EPERM) until it has the user's list. `listing` is what the
// folder's PARENT lists, when the test says so: entries as a listing with file types gives them. `open` is the list that lets the user look at it: the user's alone, as the machine writes the user.
const CLOSED = 'D:PAI';
const entry = (name, kind) => ({ name, isDirectory: () => kind === 'dir', isSymbolicLink: () => kind === 'link', isFile: () => kind === 'file' });
function closedFs(m, dir, { listing, code = 'EPERM', open = E() } = {}) {
  const asked = { listings: 0 };
  const lstatSync = (target, options) => {
    if (m.state.get(dir) !== open) throw Object.assign(new Error(`${code}: operation not permitted, lstat`), { code });
    return fs.lstatSync(target, options);
  };
  const readdirSync = (target, options) => {
    asked.listings += 1;
    assert.deepStrictEqual([target, options], [path.dirname(dir), { withFileTypes: true }], 'the parent, with the kind of each entry');
    return listing ? listing(asked.listings) : fs.readdirSync(target, options);
  };
  return { fsx: { ...fs, lstatSync, readdirSync }, asked };
}
const NOT_LOOKED_AT = 'the folder could not be looked at: EPERM';

test('Windows: a folder that refuses the look itself is looked at through its PARENT — listed once, as a directory — and only then given the user\'s list whole; from there on it is looked at, read back and written in as any folder', { skip: NEEDS_ASCII }, () => {
  const dir = there();
  const m = machine({ lists: { [dir]: CLOSED } });
  const { fsx, asked } = closedFs(m, dir);
  const made = createPrivateFile(dir, 'plan.json', BYTES, m.deps({ fs: fsx }));
  assert.deepStrictEqual(m.calls, [WHOAMI, ['helper.replace', literal(dir), E()], read(dir), read(made)], 'no icacls, and nothing is read before the folder can be looked at');
  assert.strictEqual(asked.listings, 2, 'the parent is listed when the look fails, and again right before the change');
  assert.strictEqual(m.state.get(dir), E());
  assert.ok(fs.readFileSync(made).equals(BYTES));
});

test('Windows: what the parent does not list exactly once as a plain directory — a link, a file, no entry, two entries that differ in case, a parent that cannot be listed — is refused with the look\'s own failure, and nothing is asked or changed', { skip: NEEDS_ASCII }, () => {
  const listings = {
    'a link (a junction and a symbolic link are both listed so)': (name) => [entry(name, 'link')],
    'a file': (name) => [entry(name, 'file')],
    'no entry of that name': () => [entry('other', 'dir')],
    'two entries that differ only in case': (name) => [entry(name, 'dir'), entry(name.toUpperCase(), 'dir')],
    'a parent that cannot be listed': () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); },
  };
  for (const [what, listing] of Object.entries(listings)) {
    const dir = there();
    const m = machine({ lists: { [dir]: CLOSED } });
    const { fsx } = closedFs(m, dir, { listing: () => listing(path.basename(dir)) });
    assert.throws(() => createPrivateFile(dir, 'plan.json', BYTES, m.deps({ fs: fsx })), refused(NOT_LOOKED_AT), what);
    assert.deepStrictEqual(m.calls, [], what);
    assert.strictEqual(m.state.get(dir), CLOSED, what);
  }
  // A name that is a plain directory at the first listing and a link at the second — right before the change — is not changed.
  const swapped = there();
  const m = machine({ lists: { [swapped]: CLOSED } });
  const { fsx } = closedFs(m, swapped, { listing: (nth) => [entry(path.basename(swapped), nth === 1 ? 'dir' : 'link')] });
  assert.throws(() => lockDownFolder(swapped, m.deps({ fs: fsx })), refused(NOT_LOOKED_AT));
  assert.deepStrictEqual(m.calls, [WHOAMI]);
  // The parent is asked only about a look the folder REFUSED: any other failure of the look is the end, as it was.
  for (const code of ['ENOENT', 'EACCES', 'EBUSY']) {
    const dir = there();
    const other = machine({ lists: { [dir]: CLOSED } });
    const { fsx: failing, asked } = closedFs(other, dir, { code });
    assert.throws(() => lockDownFolder(dir, other.deps({ fs: failing })), refused(`the folder could not be looked at: ${code}`));
    assert.strictEqual(asked.listings, 0, code);
    assert.deepStrictEqual(other.calls, []);
  }
  // And where the list cannot be replaced, the folder is refused as any folder is, and is as it was.
  const dir = there();
  const without = machine({ powershell: false, lists: { [dir]: CLOSED } });
  assert.throws(() => lockDownFolder(dir, without.deps({ fs: closedFs(without, dir).fsx })), refused(REPLACE_FAILED));
  assert.deepStrictEqual(without.calls, [WHOAMI, ['helper.replace', literal(dir), E()]]);
  assert.strictEqual(without.state.get(dir), CLOSED);
});

test('Windows: a just-made folder whose first look returns EPERM uses the parent listings and exact replacement before it can be looked at and read back', { skip: NEEDS_ASCII }, () => {
  for (const temporary of [false, true]) {
    const start = path.join(makeTempDir('private-lockdown-'), 'work-');
    const dir = temporary ? `${start}AAAAAA` : start;
    const m = machine({ lists: { [dir]: CLOSED } });
    const { fsx, asked } = closedFs(m, dir);
    const trace = [];
    const lookup = fsx.lstatSync;
    fsx.lstatSync = (...args) => { trace.push(['look', m.state.get(dir)]); return lookup(...args); };
    const list = fsx.readdirSync;
    fsx.readdirSync = (...args) => { trace.push(['list', m.calls.length]); return list(...args); };
    const deps = m.deps({ fs: fsx, randomBytes: () => Buffer.alloc(6, 0) });
    assert.strictEqual(temporary ? makePrivateTempFolder(start, deps) : makePrivateFolder(start, deps).dir, dir);
    assert.deepStrictEqual(m.calls, [WHOAMI, ['helper.replace', literal(dir), E()], read(dir)]);
    assert.strictEqual(asked.listings, 2);
    assert.deepStrictEqual(trace.slice(0, 4), [['look', CLOSED], ['list', 0], ['list', 1], ['look', E()]]);
    assert.strictEqual(m.state.get(dir), E());
  }
});

test('Windows: a just-made folder with EPERM is refused unchanged if either parent listing sees a link at the name', { skip: NEEDS_ASCII }, () => {
  for (const linkAt of [1, 2]) {
    const start = path.join(makeTempDir('private-lockdown-'), 'work-');
    const dir = `${start}AAAAAA`;
    const m = machine({ lists: { [dir]: CLOSED } });
    const { fsx, asked } = closedFs(m, dir, { listing: (nth) => [entry(path.basename(dir), nth === linkAt ? 'link' : 'dir')] });
    let removed = 0;
    fsx.rmdirSync = () => { removed += 1; };
    const deps = m.deps({ fs: fsx, randomBytes: () => Buffer.alloc(6, 0) });
    assert.throws(() => makePrivateTempFolder(start, deps), refused(NOT_LOOKED_AT));
    assert.strictEqual(asked.listings, linkAt);
    assert.deepStrictEqual(m.calls, linkAt === 1 ? [] : [WHOAMI]);
    assert.strictEqual(m.state.get(dir), CLOSED);
    assert.strictEqual(removed, 0, 'an unidentified folder must not be removed');
  }
});

test('Windows: after replacing the list of a just-made folder with EPERM, cleanup uses only the first identity it could read', { skip: NEEDS_ASCII }, () => {
  for (const changed of [false, true]) {
    const start = path.join(makeTempDir('private-lockdown-'), 'work-');
    const dir = `${start}AAAAAA`;
    // Neither read-back certifies; the replacement did succeed and a device and file number can now be read.
    let reads = 0;
    const m = machine({ lists: { [dir]: CLOSED }, fail: (name) => {
      if (name !== 'cacls') return undefined;
      reads += 1;
      return exited(5);
    } });
    const { fsx } = closedFs(m, dir);
    const lookup = fsx.lstatSync;
    let afterFinalRead = 0;
    let removed = 0;
    fsx.lstatSync = (...args) => {
      const st = lookup(...args);
      // The first look after the final read is its identity check; the next is cleanup.
      if (reads === 2) afterFinalRead += 1;
      return changed && afterFinalRead > 1 ? { dev: st.dev, ino: st.ino + 1n, isDirectory: () => true, isSymbolicLink: () => false } : st;
    };
    fsx.rmdirSync = (name) => { assert.strictEqual(name, dir); removed += 1; };
    const deps = m.deps({ fs: fsx, randomBytes: () => Buffer.alloc(6, 0) });
    assert.throws(() => makePrivateTempFolder(start, deps), refused(NOT_ALONE));
    assert.strictEqual(removed, changed ? 0 : 1);
  }
});

// --- a temporary folder made by the lock-down --------------------------------------------------------------------------------------------------------------------

test('a temporary folder made by the lock-down is named as mkdtemp names one — the start and six letters or digits — and is made by the module\'s own mkdir: on Windows it takes the ONE call of icacls, and no helper', { skip: NEEDS_ASCII }, () => {
  const root = makeTempDir('private-lockdown-');
  const start = path.join(root, 'solution-settings-4242-');
  const m = machine();
  const dir = makePrivateTempFolder(start, m.deps());
  assert.match(dir.slice(start.length), /^[A-Za-z0-9]{6}$/);
  assert.strictEqual(dir.slice(0, start.length), start);
  assert.ok(fs.statSync(dir).isDirectory());
  assert.deepStrictEqual(m.calls, [WHOAMI, ['icacls', dir, '/inheritance:r', '/grant:r', `*${SID}:(OI)(CI)F`, '/L'], read(dir)]);
  // A second one has another name; and a file in it finds the folder the user's alone.
  assert.notStrictEqual(makePrivateTempFolder(start, m.deps()), dir);
  m.calls.length = 0;
  const made = createPrivateFile(dir, 'settings.json', BYTES, m.deps());
  assert.deepStrictEqual(m.calls, [WHOAMI, read(dir), read(made)]);
});

test('a temporary folder: a name that is there already is not used — another is drawn, a bounded number of times — and a folder that was made and could not be made private is taken away again', { skip: NEEDS_ASCII }, () => {
  const root = makeTempDir('private-lockdown-');
  const start = path.join(root, 'work-');
  // The bytes a name is drawn from, as the test gives them: 0 is `A`, so six of them are `AAAAAA`.
  const drawn = (...values) => { let n = 0; return () => { const value = values[Math.min(n, values.length - 1)]; n += 1; return Buffer.alloc(6, value); }; };
  fs.mkdirSync(`${start}AAAAAA`);
  fs.writeFileSync(path.join(`${start}AAAAAA`, 'theirs.txt'), 'x');
  const m = machine();
  assert.strictEqual(makePrivateTempFolder(start, m.deps({ randomBytes: drawn(0, 0, 1) })), `${start}BBBBBB`, 'the third name drawn is free');
  assert.deepStrictEqual(m.calls.map((call) => call[0]), ['whoami', 'icacls', 'cacls'], 'nothing is started for a name that was taken');
  let draws = 0;
  assert.throws(() => makePrivateTempFolder(start, m.deps({ randomBytes: () => { draws += 1; return Buffer.alloc(6, 0); } })), (error) => error.code === 'EEXIST');
  assert.strictEqual(draws, 10, 'bounded');
  assert.deepStrictEqual(fs.readdirSync(`${start}AAAAAA`), ['theirs.txt'], 'and the folder that was there is as it was');
  // Made, and then not private: gone again.
  const failing = machine({ powershell: false, fail: (name) => (name === 'icacls' ? exited(5) : undefined) });
  assert.throws(() => makePrivateTempFolder(start, failing.deps({ randomBytes: drawn(2) })), refused(`${REPLACE_FAILED}: icacls exited 5`));
  assert.strictEqual(fs.existsSync(`${start}CCCCCC`), false, 'the folder this call made is not left behind');
  // POSIX: the same name, made by one mkdir and set to 0700 through its handle.
  const fsx = posixFs();
  const mkdirs = [];
  fsx.mkdirSync = (...args) => { mkdirs.push(args); };
  const dir = makePrivateTempFolder(path.join(path.sep, 'tmp', 'work-'), posix(fsx, { randomBytes: drawn(3) }));
  assert.strictEqual(dir, path.join(path.sep, 'tmp', 'work-DDDDDD'));
  assert.deepStrictEqual(mkdirs, [[dir, { mode: 0o700 }]], 'made 0700: private from its first instant, whatever the umask — as mkdtemp makes a folder');
  assert.strictEqual(fsx.state.mode & 0o7777, 0o700);
});

test('POSIX, the real file system: under a umask of 022 a temporary folder made by the lock-down is 0700 the moment it exists — before anything is set on it', { skip: WINDOWS && 'permission bits are POSIX' }, () => {
  const root = makeTempDir('private-lockdown-');
  const before = process.umask(0o022);
  try {
    const seen = [];
    const fsx = { ...fs, mkdirSync: (...args) => { const made = fs.mkdirSync(...args); seen.push(fs.statSync(args[0]).mode & 0o7777); return made; } };
    const dir = makePrivateTempFolder(path.join(root, 'work-'), { fs: fsx });
    assert.deepStrictEqual(seen, [0o700], 'right after mkdir');
    assert.strictEqual(fs.statSync(dir).mode & 0o7777, 0o700);
  } finally {
    process.umask(before);
  }
});

test('a folder made here is locked down only as the folder that was MADE: a substitute put at the name between its making and the lock-down\'s first look is refused before anything is asked or changed, and is not removed', { skip: NEEDS_ASCII }, () => {
  const root = makeTempDir('private-lockdown-');
  // The name is one folder when it is made and another at the lock-down's first look.
  const swapped = () => { let looked = 0; return { ...fs, lstatSync: () => { looked += 1; return { isSymbolicLink: () => false, isDirectory: () => true, dev: 5n, ino: looked === 1 ? 11n : 12n }; } }; };
  const start = path.join(root, 'work-');
  const m = machine();
  assert.throws(() => makePrivateTempFolder(start, m.deps({ fs: swapped(), randomBytes: () => Buffer.alloc(6, 0) })), refused(NOT_MADE));
  assert.deepStrictEqual(m.calls, [], 'nothing was asked: the substitute is not given the call that is for a folder made here');
  assert.ok(fs.existsSync(`${start}AAAAAA`), 'and what is at the name is not removed');
  const plan = path.join(root, 'plan');
  assert.throws(() => makePrivateFolder(plan, m.deps({ fs: swapped() })), refused(NOT_MADE));
  assert.deepStrictEqual(m.calls, []);
  // The name might even look like the original again: don't ask it or remove it after seeing a substitute link.
  let looks = 0;
  const linked = { ...fs, lstatSync: (dir, opts) => {
    looks += 1;
    return looks === 2 ? { isSymbolicLink: () => true } : fs.lstatSync(dir, opts);
  } };
  const linkStart = path.join(root, 'link-');
  assert.throws(() => makePrivateTempFolder(linkStart, m.deps({ fs: linked, randomBytes: () => Buffer.alloc(6, 0) })), refused(NOT_PLAIN));
  assert.deepStrictEqual(m.calls, []);
  assert.ok(fs.existsSync(`${linkStart}AAAAAA`), 'no cleanup by name after the link was seen');
  assert.strictEqual(looks, 2);
  // POSIX: the folder that is opened is not the one that was made — nothing is set on it.
  const fsx = posixFs({ named: [{ ino: 12 }] });
  fsx.mkdirSync = () => {};
  assert.throws(() => makePrivateTempFolder(path.join(path.sep, 'tmp', 'work-'), posix(fsx, { randomBytes: () => Buffer.alloc(6, 0) })), refused(NOT_MADE));
  assert.deepStrictEqual(fsx.log.filter((call) => /chmod|rmdir/.test(call[0])), []);
});

test('a temporary folder that could not be made private is removed only while the name is still the folder this call made — an empty substitute at the name survives', { skip: NEEDS_ASCII }, () => {
  const root = makeTempDir('private-lockdown-');
  const start = path.join(root, 'work-');
  const dir = `${start}AAAAAA`;
  // The name is another folder from the lock-down's second look on: the lock-down says so, and the cleanup finds it so.
  let looked = 0;
  const lstatSync = () => { looked += 1; return { isSymbolicLink: () => false, isDirectory: () => true, dev: 5n, ino: looked <= 2 ? 11n : 12n }; };
  const m = machine();
  assert.throws(() => makePrivateTempFolder(start, m.deps({ fs: { ...fs, lstatSync }, randomBytes: () => Buffer.alloc(6, 0) })), refused('the folder is not the folder that was looked at'));
  assert.ok(fs.existsSync(dir), 'what is at the name now was not made by this call, and is not removed');
  assert.deepStrictEqual(m.calls, [WHOAMI], 'and nothing was changed');
});

test('POSIX: a temporary folder whose name vanishes at the final check is not looked up again or removed, even if it reappears and close fails', () => {
  for (const code of ['ENOENT', 'ENOTDIR']) {
    for (const closeFails of [false, true]) {
      const fsx = posixFs();
      let looked = 0;
      let removed = 0;
      const lookup = fsx.lstatSync;
      const close = fsx.closeSync;
      fsx.mkdirSync = () => {};
      fsx.lstatSync = (dir) => {
        looked += 1;
        // After the final check fails, the original directory is at the name again.
        if (looked === 2) throw systemError(code);
        return lookup(dir);
      };
      fsx.closeSync = (fd) => { close(fd); if (closeFails) throw systemError('EIO'); };
      fsx.rmdirSync = () => { removed += 1; };
      const deps = posix(fsx, { randomBytes: () => Buffer.alloc(6, 0) });
      assert.throws(() => makePrivateTempFolder(POSIX_DIR, deps), refused(`the folder could not be looked at: ${code}`));
      assert.deepStrictEqual(fsx.log.at(-1), ['close', DIR_FD]);
      assert.strictEqual(looked, 2, 'no path lookup after the final check');
      assert.strictEqual(removed, 0, 'no removal even when the name is back');
    }
  }
});

// --- Windows: the file, the programs, the user -----------------------------------------------------------------------------------------------------------------

test('Windows: a file is created exclusively, EMPTY, and its list is read back before the first byte is written; one whose list is not the one entry the folder hands down is refused and stays empty', { skip: NEEDS_ASCII }, () => {
  const dir = there();
  const sizes = [];
  const m = machine({ lists: { [dir]: E() }, fail: (name, [target]) => { if (name === 'cacls' && target !== dir) sizes.push(fs.statSync(target).size); return undefined; } });
  const file = createPrivateFile(dir, 'plan.json', BYTES, m.deps());
  assert.deepStrictEqual(sizes, [0], 'the file was there, and empty, when its list was read');
  assert.ok(fs.readFileSync(file).equals(BYTES));
  assert.throws(() => createPrivateFile(dir, 'plan.json', Buffer.from('other bytes'), m.deps()), (error) => error.code === 'EEXIST', 'a name that is there is never written through');
  assert.ok(fs.readFileSync(file).equals(BYTES));
  for (const fileList of [FROM_PARENT, E(), `${EF()}(A;ID;FA;;;BA)`, '', 'D:NO_ACCESS_CONTROL']) {
    const other = there();
    const wide = machine({ lists: { [other]: E() }, fileList });
    assert.throws(() => createPrivateFile(other, 'plan.json', BYTES, wide.deps()), refused(FILE_NOT_ALONE), fileList);
    assert.strictEqual(fs.statSync(path.join(other, 'plan.json')).size, 0, 'no byte was written');
  }
  for (const name of ['', '.', '..', 'a/b', 'a\\b', '../plan.json']) {
    const calls = m.calls.length;
    assert.throws(() => createPrivateFile(dir, name, BYTES, m.deps()), refused('the file name is not a plain file name'), JSON.stringify(name));
    assert.strictEqual(m.calls.length, calls, 'nothing is asked for a name that is not one');
  }
});

test('Windows: the programs are looked up in the Windows folder\'s System32 and nowhere else — never on the PATH — as .exe files, started without a shell and without a window', { skip: NEEDS_ASCII }, () => {
  const dir = path.join(makeTempDir('private-lockdown-'), 'plan');
  const m = machine();
  makePrivateFolder(dir, m.deps());
  assert.deepStrictEqual(m.lookups.map((call) => call.name), ['whoami', 'icacls', 'cacls']);
  for (const { lookup, options } of m.lookups) {
    assert.deepStrictEqual(lookup, { platform: 'win32', env: { PATH: 'C:\\Windows\\System32', PATHEXT: '.EXE', SystemRoot: 'C:\\Windows' } }, 'not the PATH of the environment, which names a folder a user can write');
    assert.strictEqual(options.shell, undefined);
    assert.strictEqual(options.windowsHide, true);
    assert.ok(options.timeout > 0, 'and with a bound');
  }
});

test('Windows: when the current user cannot be identified nothing is asked about the folder and nothing is done to it', { skip: NEEDS_ASCII }, () => {
  const cases = [[exited(1), 'whoami exited 1'], [notStarted('whoami', 'EACCES'), 'whoami could not be started: EACCES'], [exited(0, 'contoso\\maker\r\n'), 'whoami did not give the current user\'s SID'], [exited(0, `"a","${SID}"\r\n"b","${SID}"\r\n`), 'whoami did not give the current user\'s SID']];
  for (const [answer, reason] of cases) {
    const dir = there();
    const m = machine({ lists: { [dir]: FROM_PARENT }, fail: (name) => (name === 'whoami' ? answer : undefined) });
    assert.throws(() => createPrivateFile(dir, 'plan.json', BYTES, m.deps()), refused(reason));
    assert.deepStrictEqual(m.calls, [WHOAMI]);
    assert.deepStrictEqual(fs.readdirSync(dir), []);
  }
});

test('Windows: a caller that gives its own programs and no helper is given none — the machine\'s own Windows PowerShell is never started on behalf of a stand-in', { skip: NEEDS_ASCII }, () => {
  const dir = there();
  const m = machine({ lists: { [dir]: FROM_PARENT } });
  assert.throws(() => lockDownFolder(dir, { platform: 'win32', run: m.run, env: WIN_ENV }), refused(REPLACE_FAILED));
  assert.deepStrictEqual(m.calls, [WHOAMI, read(dir)]);
  assert.strictEqual(require(HELPER).pid(), null, 'no helper was started');
});

// --- Windows: the calls the real-tools tests expect, for every kind of account and parent ------------------------------------------------------------------

// The real-tools tests below run as whatever account the machine runs them as, in whatever temporary folder it has, and two things about those change the calls a lock-down makes — not where it
// ends, which is the user's alone, EXACTLY, everywhere:
//   - the ACCOUNT (`account`), one of three (host/private-folder.js userAlone and writtenAs; the table is twoLetterName):
//       'ordinary'  a SID the table gives no two-letter name — a domain's, a local or an Azure AD user, a member of Administrators, elevated or not: checked by the SID in full, once. The
//                   machine is never asked how it writes the user.
//       'in full'   a SID the table COULD name (S-1-5-18, -19, -20, or an Administrator or Guest: RID 500, 501) that this machine writes in full — another domain's Administrator or Guest.
//                   Checked by the SID in full first. Where that check matches (`mine`: the folder is the user's alone already), nothing is asked. Where it does not, the machine is asked
//                   (`helper.spell`), answers the SID in full, and the check is NOT made again: the folder is not the user's alone, and is given the user's list whole.
//       'by name'   one the machine writes by a two-letter name — its OWN Administrator, `LA`, the account a hosted Windows runner runs as. The check by the SID in full never matches, the
//                   machine is asked, and the check is made again by the name, whether or not the folder then turns out to be the user's alone.
//     The answer is kept per set of tools (machineOf), so it is asked at most once of a test's tools; from then on the account's own spelling is tried first, and nothing is asked.
//   - the PARENT (`oneCall`): a folder made where the parent's list is auto-inherited holds only entries marked inherited, which the one call of icacls takes away: it is the user's alone after
//     that call. Made where the parent's list is NOT auto-inherited, it holds the same entries in a list not marked auto-inherited, which the call keeps on NTFS (a hosted runner's temporary
//     folder): it is then given the user's list whole. On ReFS the call takes them away there too (helpers/windows-parent-kinds.js), so a real-tools test asks what the call leaves on a folder made
//     beside its own (whatOneCallLeaves) rather than reading it off the parent's list.
// `first` is the read of the first check (`cacls`; `cacls` and then the helper, for a reply that does not name the path as it was asked; the helper alone, for a path `cacls` cannot take), and
// `again` the read of the same check by the name (the helper alone, once `cacls` could not be started), and `mine` whether the folder is the user's alone already when it is first checked.
const firstCheck = (kind, first, { again = first, mine = false } = {}) => {
  if (kind.account === 'by name') return [...first, 'helper.spell', ...again];
  return kind.account === 'in full' && !mine ? [...first, 'helper.spell'] : first;
};
// A folder made: the one call of icacls, and its check — which matches where the call leaves the user's alone; where it leaves the entries the folder was made with, the user's list given
// whole, and its check.
const madeCalls = (kind, read = ['cacls']) => ['icacls', ...firstCheck(kind, read, { mine: kind.oneCall }), ...(kind.oneCall ? [] : ['helper.replace', ...read])];
// Each kind as the stand-in plays it: how the machine writes the user, and what the one call of icacls leaves. Each is a test of its own, so that each shows red or green by itself.
const ACCOUNTS = [
  ['an ordinary user', { account: 'ordinary', sid: SID }],
  ['another domain\'s Administrator, which the machine writes in full', { account: 'in full', sid: 'S-1-5-21-8888888888-7777777777-6666666666-500' }],
  ['the machine\'s own Administrator, which it writes `LA`', { account: 'by name', sid: `${MACHINE}-500` }],
];
const PARENTS = [['under a parent whose list is auto-inherited', true], ['under a parent whose list is not auto-inherited, on NTFS', false]];
const KINDS = ACCOUNTS.flatMap(([who, account]) => PARENTS.map(([where, oneCall]) => ({ what: `${who}, ${where}`, ...account, oneCall })));
function kindMachine(kind, options = {}) {
  const name = kind.account === 'by name' ? 'LA' : kind.sid;
  const icaclsLeaves = kind.oneCall ? undefined : () => `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${name})`;
  return { m: machine({ sid: kind.sid, writes: () => name, icaclsLeaves, ...options }), mine: E(name) };
}
const callNames = (m) => m.calls.map((call) => call[0]);

for (const kind of KINDS) {
  test(`Windows: the calls the real-tools tests expect, for ${kind.what}, are the lock-down's own — and every folder ends the user's alone`, { skip: NEEDS_ASCII }, () => {
    const { what } = kind;
    const made = path.join(makeTempDir('private-lockdown-'), 'plan');
    let { m, mine } = kindMachine(kind);
    makePrivateFolder(made, m.deps());
    createPrivateFile(made, 'plan.json', BYTES, m.deps());
    assert.deepStrictEqual(callNames(m), ['whoami', ...madeCalls(kind), 'whoami', 'cacls', 'cacls'], `${what}: a folder made, and a file in it`);
    assert.strictEqual(m.state.get(made), mine, what);

    const ends = (dir, lists, act, expected, options = {}) => {
      ({ m, mine } = kindMachine(kind, options));
      m.state.set(dir, lists === 'mine' ? mine : lists);
      act(dir, m);
      const names = callNames(m);
      assert.deepStrictEqual(options.prefix ? names.slice(0, expected.length) : names, expected, `${what}: ${options.prefix ? 'starts' : 'calls'}`);
      assert.strictEqual(m.state.get(dir), mine, `${what}: ends the user's alone`);
    };
    const file = (dir, ma) => createPrivateFile(dir, 'plan.json', BYTES, ma.deps());
    ends(there(), 'mine', file, ['whoami', ...firstCheck(kind, ['cacls'], { mine: true }), 'cacls']);
    ends(there(), FROM_PARENT, file, ['whoami', ...firstCheck(kind, ['cacls']), 'helper.replace', 'cacls', 'cacls']);
    ends(there(), FROM_PARENT, file, ['whoami', ...firstCheck(kind, ['cacls', 'helper.read'], { again: ['helper.read'] }), 'helper.replace', 'helper.read', 'helper.read'], { fail: (name) => (name === 'cacls' ? notStarted('cacls') : undefined) });
    ends(there('plan.'), FROM_PARENT, file, ['whoami', ...firstCheck(kind, ['helper.read']), 'helper.replace', 'helper.read', 'helper.read']);
    ends(there('review'), 'mine', (dir, ma) => createPrivateFile(dir, 'review.', BYTES, ma.deps()), ['whoami', ...firstCheck(kind, ['cacls'], { mine: true }), 'helper.read']);
    // Asked for in another letter case than it is stored in: `cacls` prints the stored spelling.
    const upper = there('REVIEW');
    const stored = path.join(path.dirname(upper), 'Review');
    ends(upper, FROM_PARENT, file, ['whoami', ...firstCheck(kind, ['cacls', 'helper.read']), 'helper.replace'], { prefix: true, prints: (asked) => (asked.startsWith(upper) ? stored + asked.slice(upper.length) : asked) });
    // A folder that cannot be looked at until it has the user's list (Node 20): given it first, and only then checked — the user's alone by then.
    ends(there(), CLOSED, (dir, ma) => createPrivateFile(dir, 'plan.json', BYTES, ma.deps({ fs: closedFs(ma, dir, { open: mine }).fsx })), ['whoami', 'helper.replace', ...firstCheck(kind, ['cacls'], { mine: true }), 'cacls']);
  });
}

// --- Windows, the real tools ---------------------------------------------------------------------------------------------------------------------------

const NOT_WINDOWS = !WINDOWS && 'icacls, cacls and whoami are Windows programs';
// The real programs are named the folders of the test's temporary folder: where that is not ASCII the lock-down reads through its helper instead, which the tests of such names pin.
const NOT_REAL = NOT_WINDOWS || NEEDS_ASCII;
const RUNNER = path.join(PLUGIN_ROOT, 'scripts', 'host', 'process-runner.js');
const system32 = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const icacls = (...args) => spawnSync(path.join(system32(), 'icacls.exe'), args, { encoding: 'utf8', windowsHide: true });
const cacls = (...args) => spawnSync(path.join(system32(), 'cacls.exe'), args, { encoding: 'utf8', windowsHide: true });
// The access list of `target` as SDDL, as `cacls` prints it: the path, a space, and the list in double quotes.
function listOf(target) {
  const done = cacls(target, '/S', '/L');
  assert.strictEqual(done.status, 0, 'fixture: cacls prints the list');
  return /"(D:.*)"\s*$/s.exec(done.stdout)[1];
}
const mySid = () => /"(S-1-\d+(?:-\d+)+)"/.exec(spawnSync(path.join(system32(), 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }).stdout)[1];
const powershellExe = () => path.join(system32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe');
// Windows PowerShell as a test starts it: without the module path of a newer PowerShell this process may have been started from, which it cannot load its own modules with.
function powershell(script, values = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));
  return spawnSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 60000, env: { ...env, ...values } });
}
// The list of a folder that is the current user's alone, EXACTLY: protected, one entry, full control handed down, for the user as this machine writes the user's SID (the SID in full; `LA` for a
// runner's administrator account that is the machine's own). The machine is asked — .NET's own writer of SDDL, not the code under test — once.
let mineAlone;
function privateList() {
  if (!mineAlone) {
    const asked = powershell("(New-Object System.Security.AccessControl.RawSecurityDescriptor ('D:PAI(A;OICI;FA;;;' + $env:USER_SID + ')')).GetSddlForm('Access')", { USER_SID: mySid() });
    assert.strictEqual(asked.status, 0, 'fixture: the machine writes the list of a folder that is the user\'s alone');
    mineAlone = asked.stdout.trim();
    assert.match(mineAlone, /^D:PAI\(A;OICI;FA;;;[^();]+\)$/, 'fixture: one protected entry');
  }
  return mineAlone;
}
const isMineAlone = (line) => line === privateList();
// And the list of a file made in such a folder: that one entry, marked inherited, and nothing else.
const isMyFile = (line) => line === privateList().replace('D:PAI(A;OICI;', 'D:AI(A;ID;');
// The kind of account and parent a test meets here (see "the calls the real-tools tests expect", above): 'by name' where the machine writes the user by a two-letter name — its list of a folder
// that is the user's alone is then not the one made from the SID in full; 'in full' where it writes in full a SID the table could name (COULD_BE_NAMED); 'ordinary' otherwise — and whether the
// one call of icacls leaves a folder made in `parent` the user's alone.
const COULD_BE_NAMED = /^S-1-5-(?:18|19|20|21-\d+-\d+-\d+-50[01])$/;
const kindOf = (parent) => ({
  account: privateList() !== `D:PAI(A;OICI;FA;;;${mySid()})` ? 'by name' : COULD_BE_NAMED.test(mySid()) ? 'in full' : 'ordinary',
  oneCall: whatOneCallLeaves(parent) === privateList(),
});
// The access list of the folder or file that is LITERALLY named `target` — a name Win32 would spell another way included — read by .NET through the `\\?\` form of the path, which nothing re-spells.
function literalListOf(target) {
  const asked = powershell("$p = $env:LITERAL; if (Test-Path -LiteralPath $p -PathType Container) { [IO.Directory]::GetAccessControl($p, 'Access').GetSecurityDescriptorSddlForm('Access') } else { [IO.File]::GetAccessControl($p, 'Access').GetSecurityDescriptorSddlForm('Access') }", { LITERAL: `\\\\?\\${target}` });
  assert.strictEqual(asked.status, 0, 'fixture: the list of the literal path is read');
  return asked.stdout.trim();
}
// A fixture's list, given to a folder as it is — by .NET, not by the code under test.
function giveList(dir, list) {
  const given = powershell("$a = New-Object System.Security.AccessControl.DirectorySecurity; $a.SetSecurityDescriptorSddlForm($env:LIST, 'Access'); [IO.Directory]::SetAccessControl($env:DIR, $a)", { DIR: dir, LIST: list });
  assert.strictEqual(given.status, 0, `fixture: the folder is given the list: ${given.stderr}`);
}
// The real programs and the real helper, with every program started and every request made noted by its name. How the machine writes the user is asked of the helper (`helper.spell`) once per
// set of tools — the answer is kept by the helper object a lock-down is given (host/private-folder.js machineOf) — so once per noting(), and only for a user the machine may write by a two-letter
// name, after the check by the SID in full has not matched (firstCheck): it is noted like every other request.
function noting(failing = () => undefined) {
  const { spawnResultSync } = require(RUNNER);
  const helper = require(HELPER);
  const names = [];
  const run = (name, ...rest) => { names.push(name); const instead = failing(name); return instead === undefined ? spawnResultSync(name, ...rest) : instead; };
  const asked = (verb) => (...args) => { names.push(`helper.${verb}`); return helper[verb](...args); };
  return { names, deps: { run, helper: { read: asked('read'), replace: asked('replace'), spell: asked('spell') } } };
}
test.after(() => { if (WINDOWS) require(HELPER).end(); });

test('Windows, the real tools, pinned: what the three calls of the releases before this leave on a folder, as `cacls` prints it, is EXACTLY the record that certifies — a folder such a release made private is found private, and not touched', { skip: NOT_REAL }, () => {
  const dir = there();
  const sid = mySid();
  for (const step of [['/reset'], ['/inheritance:r'], ['/grant:r', `*${sid}:(OI)(CI)F`]]) assert.strictEqual(icacls(dir, ...step).status, 0, step[0]);
  const printed = cacls(dir, '/S', '/L');
  assert.strictEqual(printed.stdout, `${dir} "${privateList()}"\r\n\r\n`, 'the whole reply: the path, a space, the list in quotes, CR LF and an empty line');
  // For every user but the five the system writes by a two-letter name, the list is the text made from the SID, and the machine is not asked.
  if (!COULD_BE_NAMED.test(sid)) assert.strictEqual(privateList(), `D:PAI(A;OICI;FA;;;${sid})`);
  const real = noting();
  const file = createPrivateFile(dir, 'plan.json', BYTES, real.deps);
  assert.deepStrictEqual(real.names, ['whoami', ...firstCheck(kindOf(path.dirname(dir)), ['cacls'], { mine: true }), 'cacls'], 'the folder read, and the file read: nothing was changed');
  assert.strictEqual(cacls(dir, '/S', '/L').stdout, printed.stdout);
  assert.ok(isMyFile(listOf(file)));
});

for (const [parentKind, makeParent] of PARENT_KINDS) {
  test(`Windows, the real tools, under ${parentKind}: a folder made by makePrivateFolder is the user's alone after ONE call of icacls where that call takes away what its parent handed down (a parent whose list is auto-inherited), and after the user's list is given whole where it keeps it (one whose list is not, on NTFS); each file made in it has the one entry it hands down`, { skip: NOT_REAL }, () => {
    const dir = path.join(makeParent('private-lockdown-'), 'plan');
    const kind = kindOf(path.dirname(dir));
    const real = noting();
    makePrivateFolder(dir, real.deps);
    assert.deepStrictEqual(real.names, ['whoami', ...madeCalls(kind)]);
    assert.strictEqual(listOf(dir), privateList());
    for (const name of ['plan.json', 'review.txt']) {
      real.names.length = 0;
      const file = createPrivateFile(dir, name, BYTES, real.deps);
      assert.deepStrictEqual(real.names, ['whoami', 'cacls', 'cacls'], name);
      assert.ok(isMyFile(listOf(file)), name);
      assert.ok(fs.readFileSync(file).equals(BYTES));
    }
    assert.strictEqual(listOf(dir), privateList(), 'still, after the files');
  });
}

test('Windows, the real tools: where the helper\'s answer is longer than a line may be, the lock-down is refused — the folder keeps its list, no file is made, and no second helper is started to change it', { skip: NOT_WINDOWS }, () => {
  const helper = require(HELPER);
  const was = helper.limits.lineBytes;
  // A folder read by its literal name: the helper is asked first, and its answer — a path and a list — is longer than 64 bytes.
  const dir = there('plan.');
  const before = literalListOf(dir);
  helper.end();
  helper.limits.lineBytes = 64;
  try {
    assert.throws(() => createPrivateFile(dir, 'plan.json', BYTES), refused(OVERFLOW));
    assert.strictEqual(helper.pid(), null, 'the helper is ended, and no other was started');
  } finally {
    helper.limits.lineBytes = was;
    helper.end();
  }
  assert.strictEqual(literalListOf(dir), before);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

// The SID of this machine's own Guest account — the account SDDL writes `LG` — as the system itself resolves that name. (The SID is not printed anywhere.)
let guest;
function machineGuest() {
  if (!guest) {
    const asked = powershell("(New-Object System.Security.AccessControl.RawSecurityDescriptor 'D:(A;;FA;;;LG)').DiscretionaryAcl[0].SecurityIdentifier.Value");
    assert.strictEqual(asked.status, 0, 'fixture: Windows PowerShell says which account LG is');
    guest = asked.stdout.trim();
  }
  return guest;
}
// What a folder that was THERE can hold, each a list the reader of the release before this got wrong — it refused the folder, or changed it in steps. Each ends the user's alone, EXACTLY.
const HARD_LISTS = {
  'no list at all, which lets everyone in': () => 'D:NO_ACCESS_CONTROL',
  'an entry whose SID has a hexadecimal authority': () => 'D:(A;OICI;FA;;;S-1-0x100000000-1)(A;OICI;FA;;;BA)',
  'an entry with a condition, for the current user': () => `D:(XA;OICI;FA;;;${mySid()};(@USER.Title == "x"))(A;OICI;FA;;;BA)`,
  // The Guest account is a member of Guests: the allow of its own lets it in the moment the deny is gone.
  'a deny for a group and an allow of its own for a member of it': () => `D:(D;OICI;0x1200a9;;;BG)(A;OICI;0x1200a9;;;${machineGuest()})(A;OICI;FA;;;BA)`,
  'entries for accounts that no longer exist': () => `D:PAI(A;OICI;FA;;;${mySid()})${Array.from({ length: 140 }, (unused, i) => `(A;OICI;0x1200a9;;;S-1-5-21-1111111111-2222222222-3333333333-${5001 + i})`).join('')}`,
};
test('Windows, the real tools: a folder that was there ends the user\'s alone, EXACTLY, whatever it held — no list at all, a SID with a hexadecimal authority, a condition for the current user, a deny beside an overlapping allow — by one replacement and no call of icacls', { skip: NOT_REAL }, () => {
  for (const [what, list] of Object.entries(HARD_LISTS)) {
    const dir = there();
    giveList(dir, list());
    assert.notStrictEqual(listOf(dir), privateList(), `fixture, ${what}: the folder does not start private`);
    const real = noting();
    const file = createPrivateFile(dir, 'plan.json', BYTES, real.deps);
    assert.deepStrictEqual(real.names, ['whoami', ...firstCheck(kindOf(path.dirname(dir)), ['cacls']), 'helper.replace', 'cacls', 'cacls'], what);
    assert.strictEqual(listOf(dir), privateList(), what);
    assert.ok(isMyFile(listOf(file)), what);
    assert.ok(fs.readFileSync(file).equals(BYTES), what);
  }
});

// A folder that cannot be looked at. The three calls of the releases before this, stopped between the second and the third, leave a folder whose list lets the user in nowhere. Node 20 opens
// a folder to look at it, and cannot look at that one; Node 22 and later ask the folder's parent, and can. Either way it ends the user's alone.
const looksAt = (target) => { try { fs.lstatSync(target); return true; } catch (error) { assert.strictEqual(error.code, 'EPERM'); return false; } };
test('Windows, the real tools: a folder left with an empty list by an interrupted lock-down of an earlier release ends the user\'s alone — also where Node cannot look at it (Node 20), by way of what its parent lists', { skip: NOT_REAL }, () => {
  const dir = there();
  for (const step of [['/reset'], ['/inheritance:r']]) assert.strictEqual(icacls(dir, ...step).status, 0, step[0]);
  assert.strictEqual(listOf(dir), 'D:PAI', 'fixture: protected, and no entry');
  const looked = looksAt(dir);
  const kind = kindOf(path.dirname(dir));
  const real = noting();
  try {
    const file = createPrivateFile(dir, 'plan.json', BYTES, real.deps);
    assert.deepStrictEqual(real.names, looked ? ['whoami', ...firstCheck(kind, ['cacls']), 'helper.replace', 'cacls', 'cacls'] : ['whoami', 'helper.replace', ...firstCheck(kind, ['cacls'], { mine: true }), 'cacls'], looked ? 'looked at, read, replaced' : 'looked at through its parent, replaced, and then looked at and read');
    assert.strictEqual(listOf(dir), privateList());
    assert.ok(isMyFile(listOf(file)));
    assert.ok(fs.readFileSync(file).equals(BYTES));
  } finally {
    // Should it not have worked: what cannot be looked at cannot be removed either, and its owner gives it back what its parent hands down.
    if (listOf(dir) === 'D:PAI') icacls(dir, '/reset');
  }
});

test('Windows, the real tools: a junction or a symbolic link whose OWN list lets the user in nowhere is listed by its parent as a link, and is refused — where Node can look at it and where it cannot; what it points at, and the link, keep their lists', { skip: NOT_REAL }, (t) => {
  const root = makeTempDir('private-lockdown-');
  const target = path.join(root, 'elsewhere');
  fs.mkdirSync(target);
  const kinds = [['junction', 'junction']];
  try {
    fs.symlinkSync(target, path.join(root, 'symbolic'), 'dir');
    kinds.push(['symbolic', null]);
  } catch (error) {
    t.diagnostic(`a symbolic link cannot be made here (${error.code}): only the junction is tested`);
  }
  fs.symlinkSync(target, path.join(root, 'junction'), 'junction');
  const before = listOf(target);
  for (const [name] of kinds) {
    const link = path.join(root, name);
    // The link's own list, emptied: `/L` keeps icacls on the link.
    assert.strictEqual(icacls(link, '/inheritance:r', '/L').status, 0);
    const closed = listOf(link);
    try {
      const listed = fs.readdirSync(root, { withFileTypes: true }).find((one) => one.name === name);
      assert.ok(listed.isSymbolicLink() && !listed.isDirectory(), `${name}: its parent lists it as a link, not as a directory`);
      const looked = looksAt(link);
      const real = noting();
      assert.throws(() => createPrivateFile(link, 'plan.json', BYTES, real.deps), refused(looked ? 'the folder is not a plain folder' : 'the folder could not be looked at: EPERM'), name);
      assert.deepStrictEqual(real.names, [], `${name}: nothing was asked`);
      assert.strictEqual(listOf(link), closed, `${name}: the link's list is as it was`);
      assert.strictEqual(listOf(target), before, `${name}: and so is the list of what it points at`);
      assert.deepStrictEqual(fs.readdirSync(target), []);
    } finally {
      icacls(link, '/reset', '/L');
    }
  }
});

for (const [parentKind, makeParent] of PARENT_KINDS) {
  test(`Windows, the real tools, under ${parentKind}: a temporary folder made by the lock-down is the user's alone after ONE call of icacls where that call takes away what its parent handed down (a parent whose list is auto-inherited), and after the user's list is given whole where it keeps it (one whose list is not, on NTFS); no Windows PowerShell is started for the file made in it`, { skip: NOT_REAL }, () => {
    const parent = makeParent('private-lockdown-');
    const kind = kindOf(parent);
    const real = noting();
    const dir = makePrivateTempFolder(path.join(parent, 'solution-settings-4242-'), real.deps);
    const file = createPrivateFile(dir, 'settings.json', BYTES, real.deps);
    assert.deepStrictEqual(real.names, ['whoami', ...madeCalls(kind), 'whoami', 'cacls', 'cacls']);
    assert.strictEqual(listOf(dir), privateList());
    assert.ok(isMyFile(listOf(file)));
  });
}

test('Windows, the real tools: a junction in the folder\'s place is refused, and the folder it points at keeps its list', { skip: NOT_REAL }, () => {
  const root = makeTempDir('private-lockdown-');
  const target = path.join(root, 'elsewhere');
  fs.mkdirSync(target);
  const before = listOf(target);
  fs.symlinkSync(target, path.join(root, 'plan'), 'junction');
  assert.throws(() => createPrivateFile(path.join(root, 'plan'), 'plan.json', BYTES), refused('the folder is not a plain folder'));
  assert.strictEqual(listOf(target), before);
  assert.deepStrictEqual(fs.readdirSync(target), []);
});

// The kill test. A child locks the folder down with the real programs and the real helper and stops itself — as a kill does, with no clean-up — right after its Nth step has returned (a program it
// started, or a request of the helper — every request, `spell` included), for every N a lock-down has. It says which process its helper is before it stops, so that the test can see that process go.
const STOP_AFTER_STEP = `
const [, runner, privateFolder, helperFile, dir, stopAfter, make] = process.argv;
const { spawnResultSync } = require(runner);
const helper = require(helperFile);
const { lockDownFolder, makePrivateFolder } = require(privateFolder);
let steps = 0;
const step = (result) => {
  steps += 1;
  if (steps === Number(stopAfter)) {
    require('node:fs').writeSync(1, 'helper ' + helper.pid() + '\\n');
    process.kill(process.pid, 'SIGKILL');
  }
  return result;
};
const deps = { run: (...args) => step(spawnResultSync(...args)), helper: { read: (...a) => step(helper.read(...a)), replace: (...a) => step(helper.replace(...a)), spell: (...a) => step(helper.spell(...a)) } };
(make === 'make' ? makePrivateFolder : lockDownFolder)(dir, deps);
process.stdout.write('done after ' + steps);
`;
// One lock-down per number of steps, each stopped after that many, until one runs to its end, each in a folder of `root`. Answers what the folder was after each stop, and the helpers the stopped
// runs had. `describe(after, made)` names a list that is neither as made nor the user's alone.
function stoppedAfterEveryStep(prepare, describe, make = '', root = makeTempDir('private-lockdown-')) {
  const seen = [];
  const helpers = [];
  for (let stopAfter = 1; ; stopAfter += 1) {
    const dir = path.join(root, `plan-${stopAfter}`);
    const made = prepare(dir);
    const child = spawnSync(process.execPath, ['-e', STOP_AFTER_STEP, RUNNER, PRIVATE_FOLDER, HELPER, dir, String(stopAfter), make], { encoding: 'utf8', windowsHide: true });
    const helper = /^helper (\d+)$/m.exec(child.stdout);
    if (helper) helpers.push(Number(helper[1]));
    const after = fs.existsSync(dir) ? listOf(dir) : 'not made';
    const state = after === made ? 'as made' : isMineAlone(after) ? 'private' : describe(after, made);
    seen.push(state);
    // A folder left between the two would have a list nobody can use, the test's own clean-up included: its owner can still give it back the list its parent hands down.
    if (state !== 'as made' && state !== 'private') icacls(dir, '/reset');
    if (child.status === 0) {
      assert.match(child.stdout, /^done after \d+$/);
      assert.ok(isMineAlone(after), 'a lock-down that ran to its end leaves the folder private');
      return { seen, helpers };
    }
    assert.ok(stopAfter < 12, `fixture: a lock-down has fewer steps than this: ${seen.join(', ')}`);
  }
}
test('Windows, the real tools: a lock-down stopped after any of its steps leaves a folder that was there as it was or the user\'s alone — never between, never wider — and no helper outlives a run that was killed', { skip: NOT_REAL }, async () => {
  const guestWithoutDeny = (line) => /\(A;[A-Z]*;[^;]*;;;LG\)/.test(line) && !/\(D;[A-Z]*;[^;]*;;;BG\)/.test(line);
  const { seen, helpers } = stoppedAfterEveryStep((dir) => {
    fs.mkdirSync(dir);
    giveList(dir, HARD_LISTS['a deny for a group and an allow of its own for a member of it']());
    return listOf(dir);
  }, (after) => (guestWithoutDeny(after) ? 'WIDER' : 'between'));
  assert.deepStrictEqual(seen.filter((state) => state !== 'as made' && state !== 'private'), [], `the folder after each stop: ${seen.join(', ')}`);
  assert.ok(seen.includes('as made') && seen.includes('private'), `fixture: the stops fell on both sides of the change: ${seen.join(', ')}`);
  assert.ok(helpers.length > 0, 'fixture: a run was stopped while it had a helper');
  for (const pid of helpers) await untilPidGone(pid);
});

// FROZEN: the very entries a folder being made was made with — what its parent hands down — now the folder's own and protected, so that a later change to the parent no longer reaches it. A stop
// between the one call of icacls and the user's list given whole leaves it so where the call keeps those entries (a parent whose list is not auto-inherited, as observed on NTFS: the entries are
// not in a list marked auto-inherited, so `/inheritance:r` takes none away, and `/grant:r` only writes the user's own entry again). It is never wider than the folder as it was made: the SAME
// ENTRIES IN THE SAME ORDER — each with the same rights and flags, not one more and not one fewer, and none moved, for Windows reads the entries in order, and an allow moved ahead of a deny it
// overlaps lets in whom the deny kept out — and nothing that could be read another way (a list with any other part, or an entry with a condition, is not matched at all). Under a parent whose
// list is auto-inherited it cannot be (the second condition): the folder holds inherited entries only, which the one call takes all away, writing the user's in the same write.
const listParts = (list) => /^D:([A-Z]*)((?:\([^()]*\))+)$/.exec(list);
function isFrozen(after, made) {
  const [a, m] = [listParts(after), listParts(made)];
  return Boolean(a && m) && a[1] === 'PAI' && !m[1].includes('AI') && a[2] === m[2];
}
test('the frozen state of a folder being made is EXACTLY the entries it was made with, in the same order, now protected — an allow moved ahead of an overlapping deny, an entry more, fewer or wider, and a list still open to its parent are not', () => {
  const me = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
  // A deny for Guests (BG) ahead of an allow for the machine's Guest (LG), a member of it: Windows reads the entries in order, so the Guest is kept out.
  const made = `D:(D;OICI;FA;;;BG)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FR;;;LG)(A;OICI;FA;;;${me})`;
  assert.strictEqual(isFrozen(`D:PAI(D;OICI;FA;;;BG)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FR;;;LG)(A;OICI;FA;;;${me})`, made), true, 'the same entries, in the same order, now protected');
  for (const [why, after] of [
    ['the allow for the Guest moved ahead of the deny for Guests: the Guest is let in', `D:PAI(A;OICI;FR;;;LG)(D;OICI;FA;;;BG)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${me})`],
    ['an entry more', `D:PAI(D;OICI;FA;;;BG)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FR;;;LG)(A;OICI;FA;;;${me})(A;OICI;FR;;;BU)`],
    ['an entry fewer: the deny is gone', `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FR;;;LG)(A;OICI;FA;;;${me})`],
    ['an entry wider: the Guest may write', `D:PAI(D;OICI;FA;;;BG)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;LG)(A;OICI;FA;;;${me})`],
    ['an entry with other flags', `D:PAI(D;CI;FA;;;BG)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FR;;;LG)(A;OICI;FA;;;${me})`],
    ['not protected: still open to its parent', `D:AI(D;OICI;FA;;;BG)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FR;;;LG)(A;OICI;FA;;;${me})`],
  ]) assert.strictEqual(isFrozen(after, made), false, why);
  assert.strictEqual(isFrozen(`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${me})`, `D:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;${me})`), false, 'never from a list marked auto-inherited');
  assert.strictEqual(isFrozen(`D:PAI(XA;OICI;FA;;;${me};(Member_of {SID(BA)}))`, `D:(XA;OICI;FA;;;${me};(Member_of {SID(BA)}))`), false, 'never an entry with a condition');
});

for (const [parentKind, makeParent] of PARENT_KINDS) {
  test(`Windows, the real tools, under ${parentKind}: a folder being made that is stopped after any of its steps is as it was made — holding what its parent hands down, and nothing yet — the same grants frozen, or the user's alone`, { skip: NOT_REAL }, () => {
    const parent = makeParent('private-lockdown-');
    // Frozen is accepted only where the system, asked independently on a folder made beside (the one call of icacls, run here and not by the code under test), leaves exactly that state: where
    // the one call leaves the user's alone (an auto-inherited parent; a parent that is not, on ReFS), a frozen folder would be the lock-down's own doing, and is refused.
    const probe = whatOneCallLeaves(parent);
    let inherited = null;
    const { seen } = stoppedAfterEveryStep((dir) => {
      // What a folder made beside it holds: what this one holds between its make and its one call.
      if (inherited === null) {
        const sibling = path.join(path.dirname(dir), 'sibling');
        fs.mkdirSync(sibling);
        inherited = listOf(sibling);
      }
      return inherited;
    }, (after, made) => (after === probe && probe !== privateList() && isFrozen(after, made) ? 'frozen' : 'between'), 'make', parent);
    // A CLOSED list, in the order a lock-down goes: as made, then (only where the call keeps the entries) frozen, then the user's alone — and nothing else, and never back.
    const ORDER = ['as made', 'frozen', 'private'];
    assert.deepStrictEqual(seen.filter((state) => !ORDER.includes(state)), [], `the folder after each stop: ${seen.join(', ')}`);
    assert.deepStrictEqual(seen.map((state) => ORDER.indexOf(state)), seen.map((state) => ORDER.indexOf(state)).sort((a, b) => a - b), `in order: ${seen.join(', ')}`);
    assert.ok(seen.includes('as made') && seen.includes('private'), `fixture: the stops fell on both sides of the change: ${seen.join(', ')}`);
  });
}

// A reader that polls the folder's list as fast as it can, in a process of its own, while the folder is given entries and locked down, over and over. It says `ready` when it starts to poll, and every
// list it saw is kept WITH THE PHASE it saw it in: the test says what it is doing by the NAME of a file in a folder of its own (`phase(name)`; no file: nothing that counts), the reader lists that
// folder before and after each list it reads, and a list counts for a phase only when both listings were that phase, so a list read while the phase changed is of no phase. (A name, and not a file's
// content: a file the reader has open cannot be written.)
const POLLER = `
$seen = @{}; $polls = 0
[Console]::Out.WriteLine('ready'); [Console]::Out.Flush()
while (-not (Test-Path -LiteralPath $env:POLL_STOP)) {
  try {
    $before = [IO.Directory]::GetFiles($env:POLL_PHASE) -join '|'
    $s = [IO.Directory]::GetAccessControl($env:POLL_DIR, 'Access').GetSecurityDescriptorSddlForm('Access')
    $after = [IO.Directory]::GetFiles($env:POLL_PHASE) -join '|'
    $polls++
    if ($before -ne '' -and $before -eq $after) { $seen[[IO.Path]::GetFileName($before) + [char]9 + $s] = 1 }
  } catch {}
}
"polls $polls"; $seen.Keys
`;
// Starts the reader and waits for its `ready`: nothing is done to the folder before the reader polls. `finish()` tells it to stop and waits for it to have ended — it settles on a reader that could not be
// started as on one that exited — and a reader that is still there after that is ended; `seen()` is what it printed: how often it polled, and each (phase, list) it saw.
async function polling(dir, stop) {
  const phases = `${stop}.phases`;
  fs.mkdirSync(phases);
  const phase = (name) => {
    for (const earlier of fs.readdirSync(phases)) fs.rmSync(path.join(phases, earlier), { force: true });
    if (name) fs.writeFileSync(path.join(phases, name), '');
  };
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));
  const poller = spawn(powershellExe(), ['-NoProfile', '-NonInteractive', '-Command', POLLER], { env: { ...env, POLL_DIR: dir, POLL_STOP: stop, POLL_PHASE: phases }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  let announce;
  const ready = new Promise((resolve) => { announce = resolve; });
  poller.stdout.on('data', (chunk) => { out += chunk; if (/^ready\r?$/m.test(out)) announce('ready'); });
  const ended = new Promise((resolve) => {
    poller.once('error', (error) => resolve(`could not be started: ${error.code || error.name}`));
    poller.once('exit', (code, signal) => resolve(`ended with ${signal || code}`));
  });
  ended.then(announce);
  const late = setTimeout(() => announce('did not say it was ready in a minute'), 60000);
  // Telling the reader to stop is part of what is guarded: when the stop file cannot be written the reader is ended all the same.
  const finish = async () => {
    const patience = setTimeout(() => poller.kill('SIGKILL'), 30000);
    try {
      fs.writeFileSync(stop, '');
      return await ended;
    } finally {
      clearTimeout(patience);
      // Ended, and WAITED FOR: also when the stop file could not be written, so that no reader outlives its test.
      if (poller.exitCode === null && poller.signalCode === null) poller.kill('SIGKILL');
      await ended;
    }
  };
  const announced = await ready;
  clearTimeout(late);
  if (announced !== 'ready') {
    if (poller.exitCode === null && poller.signalCode === null) poller.kill('SIGKILL');
    await ended;
    assert.fail(`the reader ${announced}`);
  }
  const seen = () => {
    const lines = out.split(/\r?\n/).filter((line) => line.trim() && line.trim() !== 'ready');
    const polls = Number((/^polls (\d+)$/.exec(lines[0] || '') || [])[1]);
    if (!(polls > 0)) assert.fail('the reader did not read a list (Windows PowerShell could not read one here)');
    // A line is `<phase>`, a tab, `<list>` — and the list is empty for a folder that has none at all.
    return { polls, samples: lines.slice(1).map((line) => (line.includes('\t') ? [line.slice(0, line.indexOf('\t')), line.slice(line.indexOf('\t') + 1).trim()] : [line.trim(), ''])) };
  };
  return { finish, seen, phase };
}
test('Windows, the real tools, never wider: a reader polling the list while a folder is locked down, round after round — each round from another list — sees, in each round, THAT round\'s list or the current user\'s alone, and nothing else', { skip: NOT_REAL }, async () => {
  const root = makeTempDir('private-lockdown-');
  const dir = path.join(root, 'plan');
  fs.mkdirSync(dir);
  // Each round starts from another list: a sample is compared with the list of the round it was seen in, so one round's list seen in another is found.
  const starts = Object.entries(HARD_LISTS).filter(([what]) => !/no longer exist/.test(what));
  const reader = await polling(dir, path.join(root, 'stop'));
  const original = new Map();
  try {
    for (let round = 0; round < 10; round += 1) {
      assert.strictEqual(icacls(dir, '/reset').status, 0);
      giveList(dir, starts[round % starts.length][1]());
      const phase = `round-${round}`;
      // As the reader reads it: the access section, by .NET.
      original.set(phase, literalListOf(dir));
      reader.phase(phase);
      lockDownFolder(dir);
      reader.phase(null);
      assert.strictEqual(listOf(dir), privateList(), phase);
    }
  } finally {
    await reader.finish();
  }
  const { polls, samples } = reader.seen();
  assert.ok(polls >= 200, `the reader polled ${polls} times`);
  const others = samples.filter(([phase, list]) => !original.has(phase) || (list !== original.get(phase) && !isMineAlone(list)));
  assert.deepStrictEqual(others.map(([phase]) => phase), [], `${polls} polls, ${samples.length} different (round, list) pairs: each list is its round's own or the user's alone`);
  assert.ok(samples.some(([phase, list]) => list === original.get(phase)) && samples.some(([, list]) => isMineAlone(list)), 'fixture: it saw the folder both ways');
  assert.ok(new Set(original.values()).size > 1, 'fixture: the rounds started from different lists');
});

test('Windows, the real tools: with `cacls` out of reach the lists are read through the helper, and a folder with entries of its own for others still ends the user\'s alone', { skip: NOT_REAL }, () => {
  const dir = there();
  assert.strictEqual(icacls(dir, '/grant', '*S-1-5-4:(OI)(CI)RX').status, 0);
  // A runner of its own: that `cacls` cannot be started is remembered for the runner that found it so.
  const real = noting((name) => (name === 'cacls' ? notStarted('cacls') : undefined));
  const file = createPrivateFile(dir, 'plan.json', BYTES, real.deps);
  assert.deepStrictEqual(real.names, ['whoami', ...firstCheck(kindOf(path.dirname(dir)), ['cacls', 'helper.read'], { again: ['helper.read'] }), 'helper.replace', 'helper.read', 'helper.read'], 'the folder read, replaced and read back, and the file read');
  assert.strictEqual(listOf(dir), privateList());
  assert.ok(isMyFile(listOf(file)));
  assert.ok(fs.readFileSync(file).equals(BYTES));
});

// --- Windows, the real tools: names the programs cannot take -----------------------------------------------------------------------------------------------

test('Windows, the real tools: a folder named by a RELATIVE path, and one named in ANOTHER LETTER CASE than it is stored in, end the user\'s alone as they did before — and the caller is handed back the path it gave', { skip: NOT_REAL }, () => {
  const root = makeTempDir('private-lockdown-');
  const kind = kindOf(root);
  const from = process.cwd();
  process.chdir(root);
  try {
    fs.mkdirSync('plan');
    assert.strictEqual(icacls(path.join(root, 'plan'), '/grant', '*S-1-5-4:(OI)(CI)RX').status, 0);
    const real = noting();
    const file = createPrivateFile('plan', 'plan.json', BYTES, real.deps);
    assert.deepStrictEqual(real.names, ['whoami', ...firstCheck(kind, ['cacls']), 'helper.replace', 'cacls', 'cacls'], 'named to cacls in its absolute form, which is what cacls prints');
    assert.strictEqual(file, path.join('plan', 'plan.json'));
    assert.strictEqual(listOf(path.join(root, 'plan')), privateList());
    assert.ok(isMyFile(listOf(path.join(root, 'plan', 'plan.json'))));
  } finally {
    // The helper this started has the folder for its current directory, as any program started from here has: it is ended before the folder is left, so that the folder can be removed.
    require(HELPER).end();
    process.chdir(from);
  }
  const stored = path.join(root, 'Review');
  fs.mkdirSync(stored);
  assert.strictEqual(icacls(stored, '/grant', '*S-1-5-4:(OI)(CI)RX').status, 0);
  const asked = path.join(root, 'REVIEW');
  assert.match(cacls(asked, '/S', '/L').stdout, /\\Review "/, 'fixture: asked for REVIEW, cacls prints the stored spelling');
  const real = noting();
  const file = createPrivateFile(asked, 'review.txt', BYTES, real.deps);
  const replaced = ['whoami', ...firstCheck(kind, ['cacls', 'helper.read']), 'helper.replace'];
  assert.deepStrictEqual(real.names.slice(0, replaced.length), replaced, 'the reply names the stored spelling, so the list is read by the literal name — and replaced');
  assert.ok(!real.names.includes('icacls'));
  assert.strictEqual(file, path.join(asked, 'review.txt'));
  assert.strictEqual(listOf(stored), privateList());
  assert.ok(isMyFile(listOf(path.join(stored, 'review.txt'))));
  assert.ok(fs.readFileSync(file).equals(BYTES));
});

test('Windows, the real tools: of two folders named `plan` and `plan.` — which cacls and icacls both take for `plan` — the one that is named is the one made private and written in, with the `\\\\?\\` prefix or without; the other keeps its list and gets no file', { skip: NOT_REAL }, () => {
  const root = makeTempDir('private-lockdown-');
  const sibling = path.join(root, 'plan');
  const dotted = path.join(root, 'plan.');
  fs.mkdirSync(sibling);
  fs.mkdirSync(dotted);
  assert.deepStrictEqual(fs.readdirSync(root).sort(), ['plan', 'plan.'], 'fixture: Node makes both');
  assert.strictEqual(icacls(sibling, '/grant', '*S-1-5-4:(OI)(CI)RX').status, 0);
  const before = listOf(sibling);
  assert.strictEqual(listOf(dotted), before, 'fixture: asked about `plan.`, cacls prints the list of `plan`');
  const real = noting();
  const first = createPrivateFile(dotted, 'plan.json', BYTES, real.deps);
  assert.deepStrictEqual(real.names, ['whoami', ...firstCheck(kindOf(root), ['helper.read']), 'helper.replace', 'helper.read', 'helper.read'], 'neither cacls nor icacls is named the folder');
  const second = createPrivateFile(`\\\\?\\${dotted}`, 'review.txt', BYTES);
  assert.deepStrictEqual(fs.readdirSync(dotted).sort(), ['plan.json', 'review.txt'], 'both files are in the folder that was named');
  assert.deepStrictEqual(fs.readdirSync(sibling), [], 'and none in its sibling');
  assert.strictEqual(listOf(sibling), before, 'whose list is as it was');
  assert.ok(isMineAlone(literalListOf(dotted)), 'the folder that was named is the user\'s alone');
  for (const file of [first, second]) {
    assert.ok(isMyFile(literalListOf(file.replace(/^\\\\\?\\/, ''))), 'and each file has the one entry it hands down');
    assert.ok(fs.readFileSync(file).equals(BYTES));
  }
});

test('Windows, the real tools: a folder named outside ASCII — `caf\u00e9`, and one outside the Latin range —, made here or there already, is made private and written in by its literal path: `cacls` and `icacls`, whose replies cannot name it, are not started', { skip: NOT_WINDOWS }, () => {
  const root = makeTempDir('private-lockdown-');
  const kind = kindOf(root);
  for (const name of ['caf\u00e9', '\u8cc7\u6599']) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    assert.strictEqual(icacls(dir, '/grant', '*S-1-5-4:(OI)(CI)RX').status, 0);
    const real = noting();
    const file = createPrivateFile(dir, 'plan.json', BYTES, real.deps);
    assert.deepStrictEqual(real.names, ['whoami', ...firstCheck(kind, ['helper.read']), 'helper.replace', 'helper.read', 'helper.read'], `${JSON.stringify(name)}: the folder read, replaced and read back, and the file read`);
    assert.ok(isMineAlone(literalListOf(dir)), `${JSON.stringify(name)}: the folder is the user's alone`);
    assert.ok(isMyFile(literalListOf(file)), `${JSON.stringify(name)}: and the file has the one entry it hands down`);
    assert.ok(fs.readFileSync(file).equals(BYTES));
    real.names.length = 0;
    const made = path.join(dir, 'made');
    makePrivateFolder(made, real.deps);
    assert.deepStrictEqual(real.names, ['whoami', 'helper.read', 'helper.replace', 'helper.read'], `${JSON.stringify(name)}: a folder made under it`);
    assert.ok(isMineAlone(literalListOf(made)));
    real.names.length = 0;
    createPrivateFile(made, 'plan.json', BYTES, real.deps);
    assert.deepStrictEqual(real.names, ['whoami', 'helper.read', 'helper.read'], `${JSON.stringify(name)}: a file in a folder that is private already costs two reads, and no program but whoami`);
    // And a folder there that holds no list at all, which lets everyone in: read by its literal path, that is an empty access section — not the record — and it ends the user's alone as well.
    const open = path.join(root, `${name}-open`);
    fs.mkdirSync(open);
    giveList(open, 'D:NO_ACCESS_CONTROL');
    assert.strictEqual(literalListOf(open), '', 'fixture: no list at all');
    createPrivateFile(open, 'plan.json', BYTES);
    assert.ok(isMineAlone(literalListOf(open)), `${JSON.stringify(name)}: a folder with no list at all`);
  }
});

test('Windows, the real tools: a path of 260 characters or more, which `cacls` refuses, is made private and written in by its literal name — the folder, or only the file in it — as the releases before did', { skip: NOT_REAL }, (t) => {
  const root = makeTempDir('private-long-');
  const long = (dir) => path.toNamespacedPath(dir);
  t.after(() => fs.rmSync(long(root), { recursive: true, force: true }));
  let parent = root;
  while (parent.length < 200) { parent = path.join(parent, 'x'.repeat(30)); fs.mkdirSync(long(parent)); }
  for (const length of [259, 260, 300]) {
    for (const make of [(dir) => fs.mkdirSync(long(dir)), (dir) => makePrivateFolder(dir)]) {
      const dir = path.join(parent, 'y'.repeat(length - parent.length - 1));
      assert.strictEqual(dir.length, length);
      make(dir);
      const file = createPrivateFile(dir, 'plan.json', 'data');
      assert.strictEqual(fs.readFileSync(long(file), 'utf8'), 'data');
      const access = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'windows-access-helper.js')).read(long(dir)).access;
      assert.strictEqual(access, privateList(), `${length} characters: the user's alone`);
      fs.rmSync(long(dir), { recursive: true });
    }
  }
});

test('Windows, the real tools: of two files named `review` and `review.` in an ordinary folder — which cacls takes for one — the one that is named is the one made, private, and the other is as it was; the file\'s list is read by the literal path', { skip: NOT_REAL }, () => {
  const dir = there();
  createPrivateFile(dir, 'review', Buffer.from('the sibling'));
  const before = listOf(path.join(dir, 'review'));
  const real = noting();
  const file = createPrivateFile(dir, 'review.', BYTES, real.deps);
  assert.deepStrictEqual(real.names, ['whoami', ...firstCheck(kindOf(path.dirname(dir)), ['cacls'], { mine: true }), 'helper.read'], 'the folder, the user\'s alone already, is read by cacls; the file, whose name cacls would take for its sibling\'s, by the literal path');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['review', 'review.'], 'both files are there');
  assert.ok(fs.readFileSync(file).equals(BYTES), 'the one that was named holds the bytes');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'review'), 'utf8'), 'the sibling', 'and its sibling holds what it held');
  assert.ok(isMyFile(literalListOf(file)), 'the file that was named has the one entry the folder hands down');
  assert.strictEqual(listOf(path.join(dir, 'review')), before);
});

// --- POSIX: one handle ------------------------------------------------------------------------------------------------------------------------------------

const O = { O_RDONLY: 0, O_DIRECTORY: 0o200000, O_NOFOLLOW: 0o400000 };
const DIR_FD = 40;
const FILE_FD = 77;
/**
 * A stand-in for `fs` on a POSIX system. The folder is reached two ways, as on a real one: by its NAME (lstat, and what a path-taking chmod would change) and through a HANDLE on it (open, fstat, fchmod).
 * `named` is what the name answers at each look; `keeps` are permission bits a change leaves set (a mount that ignores them); `openError` is what opening the folder answers instead.
 */
function posixFs({ mode = 0o755, keeps = 0, uid = 1000, ino = 11, named = [{}], openError, fileMode = 0o644, fileKeeps = 0, constants = O } = {}) {
  const log = [];
  const state = { mode, fileMode, written: null };
  const folder = (extra = {}) => ({ isSymbolicLink: () => Boolean(extra.link), isDirectory: () => !extra.link && !extra.file, isFile: () => Boolean(extra.file), mode: 0o040000 | state.mode, uid, dev: 5, ino: extra.ino || ino });
  let looks = 0;
  return {
    constants,
    log,
    state,
    lstatSync: (target) => { log.push(['lstat', target]); const answer = named[Math.min(looks, named.length - 1)]; looks += 1; return folder(answer); },
    chmodSync: (target, bits) => { log.push(['chmod', target, bits.toString(8)]); state.mode = bits | keeps; },
    openSync: (target, flags, bits) => {
      log.push(bits === undefined ? ['open', target, flags] : ['open', target, flags, bits.toString(8)]);
      if (typeof flags === 'number') {
        if (openError) throw openError;
        return DIR_FD;
      }
      return FILE_FD;
    },
    fchmodSync: (fd, bits) => { log.push(['fchmod', fd, bits.toString(8)]); if (fd === DIR_FD) state.mode = bits | keeps; else state.fileMode = bits | fileKeeps; },
    fstatSync: (fd) => { log.push(['fstat', fd]); return fd === DIR_FD ? folder() : { isFile: () => true, mode: 0o100000 | state.fileMode, uid, nlink: 1 }; },
    writeFileSync: (fd, bytes) => { log.push(['write', fd]); state.written = Buffer.from(bytes); },
    closeSync: (fd) => { log.push(['close', fd]); },
  };
}
const POSIX_DIR = path.join(path.sep, 'tmp', 'plan-AbC123');
const posix = (fsx, extra = {}) => ({ platform: 'linux', fs: fsx, getuid: () => 1000, ...extra });
const systemError = (code) => Object.assign(new Error(code), { code });

test('POSIX: the folder is opened without following a link, looked at, changed and read back through that ONE handle, and its name must still be that folder — nothing is changed by name', () => {
  const fsx = posixFs();
  createPrivateFile(POSIX_DIR, 'plan.json', BYTES, posix(fsx));
  assert.deepStrictEqual(fsx.log.slice(0, 6), [
    ['open', POSIX_DIR, O.O_RDONLY | O.O_DIRECTORY | O.O_NOFOLLOW],
    ['fstat', DIR_FD],
    ['fchmod', DIR_FD, '700'],
    ['fstat', DIR_FD],
    ['lstat', POSIX_DIR],
    ['close', DIR_FD],
  ]);
  assert.ok(!fsx.log.some((call) => call[0] === 'chmod'), 'a chmod by name follows a link that took the folder\'s place after it was looked at');
  assert.ok(fsx.state.written.equals(BYTES));
});

test('POSIX: what is not a plain folder of the current user\'s is refused BEFORE anything is changed, and the handle is closed', () => {
  for (const [what, options, reason, opened] of [
    ['a link at the name: the open itself refuses it', { openError: systemError('ELOOP') }, /^the folder is not a plain folder$/, false],
    ['something that is not a folder', { openError: systemError('ENOTDIR') }, /^the folder is not a plain folder$/, false],
    ['a folder that cannot be opened', { openError: systemError('EACCES') }, /^the folder could not be opened: EACCES$/, false],
    ['another user\'s folder', { uid: 0 }, /^the folder is not the current user's$/, true],
  ]) {
    const fsx = posixFs(options);
    assert.throws(() => createPrivateFile(POSIX_DIR, 'plan.json', BYTES, posix(fsx)), refused(reason), what);
    assert.ok(!fsx.log.some((call) => call[0] === 'fchmod' || call[0] === 'chmod'), `${what}: nothing was changed`);
    assert.strictEqual(fsx.log.some((call) => call[0] === 'close' && call[1] === DIR_FD), opened, `${what}: a handle that was opened is closed`);
    assert.strictEqual(fsx.state.written, null, `${what}: nothing was written`);
  }
});

test('POSIX: every permission bit is read back, the special ones too — a folder or a file left with a set-id or sticky bit is not 0700 or 0600', () => {
  for (const [what, options, reason] of [
    ['a folder that keeps its set-group-id bit', { mode: 0o2775, keeps: 0o2000 }, /^the folder's permissions are not 0700 after they were set$/],
    ['a folder that keeps its sticky bit', { mode: 0o1777, keeps: 0o1000 }, /^the folder's permissions are not 0700 after they were set$/],
    ['a file that keeps a set-user-id bit', { fileKeeps: 0o4000 }, /^the file's permissions are not 0600 after they were set$/],
  ]) {
    const fsx = posixFs(options);
    assert.throws(() => createPrivateFile(POSIX_DIR, 'plan.json', BYTES, posix(fsx)), refused(reason), what);
    assert.strictEqual(fsx.state.written, null, `${what}: nothing was written`);
  }
});

test('POSIX: a folder whose name is another folder, or a link, once it was set is refused — the one that was set is not the one a file would be made in', () => {
  for (const [what, named] of [['another folder at the name', [{ ino: 99 }]], ['a link at the name', [{ link: true }]]]) {
    const fsx = posixFs({ named });
    assert.throws(() => createPrivateFile(POSIX_DIR, 'plan.json', BYTES, posix(fsx)), refused(/^the folder is not a plain folder$/), what);
    assert.ok(!fsx.log.some((call) => call[0] === 'open' && call[2] === 'wx'), `${what}: no file was made`);
    assert.ok(fsx.log.some((call) => call[0] === 'close' && call[1] === DIR_FD), `${what}: the handle is closed`);
  }
});

test('POSIX: a system that cannot open a folder without following a link is refused, and nothing is opened', () => {
  const fsx = posixFs({ constants: { O_RDONLY: 0 } });
  assert.throws(() => lockDownFolder(POSIX_DIR, posix(fsx)), refused(/^this system cannot open a folder without following a link$/));
  assert.deepStrictEqual(fsx.log, []);
});

test('POSIX, the real file system: a link in the folder\'s place is refused and what it points at keeps its permissions; a folder with special bits ends 0700', { skip: WINDOWS && 'Windows has no permission bits to read' }, () => {
  const root = makeTempDir('private-lockdown-');
  const target = path.join(root, 'elsewhere');
  fs.mkdirSync(target);
  fs.chmodSync(target, 0o755);
  fs.symlinkSync(target, path.join(root, 'plan'), 'dir');
  assert.throws(() => createPrivateFile(path.join(root, 'plan'), 'plan.json', BYTES), refused(/^the folder is not a plain folder$/));
  assert.strictEqual(fs.statSync(target).mode & 0o7777, 0o755);
  assert.deepStrictEqual(fs.readdirSync(target), []);
  const dir = path.join(root, 'shared');
  fs.mkdirSync(dir);
  fs.chmodSync(dir, 0o3777);
  const file = createPrivateFile(dir, 'plan.json', BYTES);
  assert.strictEqual(fs.lstatSync(dir).mode & 0o7777, 0o700);
  assert.strictEqual(fs.lstatSync(file).mode & 0o7777, 0o600);
});

// --- names, owners that cannot be checked, errors, and the limit of a name --------------------------------------------------------------------------------

test('a folder named with a trailing separator is the same folder: a link named that way is still refused, on either platform\'s route', () => {
  const root = makeTempDir('private-lockdown-');
  const target = path.join(root, 'elsewhere');
  fs.mkdirSync(target);
  fs.symlinkSync(target, path.join(root, 'plan'), WINDOWS ? 'junction' : 'dir');
  for (const tail of [path.sep, `${path.sep}${path.sep}`, '/']) {
    const named = `${path.join(root, 'plan')}${tail}`;
    const { deps, calls } = machine();
    assert.throws(() => createPrivateFile(named, 'plan.json', BYTES, deps()), refused(/^the folder is not a plain folder$/), JSON.stringify(tail));
    assert.deepStrictEqual(calls, [], 'and no tool was run');
  }
  assert.deepStrictEqual(fs.readdirSync(target), []);
  // POSIX: the name is opened without its trailing separators (with one, the system resolves a link before it looks at the last name).
  const fsx = posixFs();
  createPrivateFile(`${POSIX_DIR}//`, 'plan.json', BYTES, posix(fsx));
  assert.deepStrictEqual(fsx.log[0], ['open', POSIX_DIR, O.O_RDONLY | O.O_DIRECTORY | O.O_NOFOLLOW]);
  assert.ok(fsx.log.some((call) => call[0] === 'open' && call[1] === path.join(POSIX_DIR, 'plan.json')), 'and the file is made in that folder');
});

test('POSIX: where the system cannot say who the current user is, the folder\'s owner cannot be checked, and the folder is refused before anything is opened', () => {
  for (const getuid of [undefined, null]) {
    const fsx = posixFs();
    assert.throws(() => createPrivateFile(POSIX_DIR, 'plan.json', BYTES, { platform: 'linux', fs: fsx, getuid }), refused(/^the folder's owner cannot be checked on this system$/));
    assert.deepStrictEqual(fsx.log, []);
  }
});

test('POSIX: a failure of the system while the folder or the file is looked at or set is this module\'s error — its code and the system\'s code, never a path', () => {
  const cases = [
    ['fstatSync', 'EIO', /^the folder could not be looked at: EIO$/],
    ['fchmodSync', 'EROFS', /^the folder's permissions could not be set: EROFS$/],
    ['lstatSync', 'ENOENT', /^the folder could not be looked at: ENOENT$/],
  ];
  for (const [call, code, reason] of cases) {
    const fsx = posixFs();
    fsx[call] = () => { throw Object.assign(new Error(`${code}: something, ${call} '${POSIX_DIR}'`), { code, path: POSIX_DIR }); };
    assert.throws(() => createPrivateFile(POSIX_DIR, 'plan.json', BYTES, posix(fsx)), (error) => refused(reason)(error) && !error.message.includes(POSIX_DIR), call);
    assert.ok(fsx.log.some((entry) => entry[0] === 'close' && entry[1] === DIR_FD), `${call}: the handle is closed`);
    assert.strictEqual(fsx.state.written, null);
  }
  // The file's own: its permissions cannot be set, or it cannot be looked at.
  for (const [call, reason] of [['fchmodSync', /^the file's permissions could not be set: EPERM$/], ['fstatSync', /^the file could not be looked at: EPERM$/]]) {
    const fsx = posixFs();
    const real = fsx[call];
    fsx[call] = (fd, ...rest) => { if (fd === FILE_FD) throw Object.assign(new Error(`EPERM: ${call} '${POSIX_DIR}'`), { code: 'EPERM' }); return real(fd, ...rest); };
    assert.throws(() => createPrivateFile(POSIX_DIR, 'plan.json', BYTES, posix(fsx)), (error) => refused(reason)(error) && !error.message.includes(POSIX_DIR), call);
    assert.strictEqual(fsx.state.written, null);
  }
});

// A STATED LIMIT, pinned so that it is known and not assumed (host/private-folder.js, "WHAT THIS CANNOT BIND"). The folder is checked through a handle, but the file is made by NAME, and Node has no way
// to make a file relative to a handle: an account that may rename entries in the folder's PARENT can put another folder at the name after the check. The file is then made in that other folder. What still
// holds is the file's own rules (0600, the current user's, one name); what does not is that it lies in the folder that was set. The lock-down protects a folder whose parent others cannot write.
test('POSIX, the real file system, a stated limit: a folder put at the name after the lock-down is the folder the file is made in — the file is 0600, the folder is not the one that was set', { skip: WINDOWS && 'Windows has no permission bits to read' }, () => {
  const root = makeTempDir('private-lockdown-');
  const dir = path.join(root, 'plan');
  fs.mkdirSync(dir);
  let swapped = false;
  // The swap happens where a parent's writer could make it: after the folder passed, before the file is created by name.
  const fsx = { ...fs, openSync: (target, flags, ...rest) => {
    if (flags === 'wx' && !swapped) {
      swapped = true;
      fs.renameSync(dir, path.join(root, 'the-one-that-was-set'));
      fs.mkdirSync(dir);
      fs.chmodSync(dir, 0o777);
    }
    return fs.openSync(target, flags, ...rest);
  } };
  const file = createPrivateFile(dir, 'plan.json', BYTES, { fs: fsx });
  assert.strictEqual(fs.lstatSync(path.join(root, 'the-one-that-was-set')).mode & 0o7777, 0o700, 'the folder that was set is private, and empty');
  assert.deepStrictEqual(fs.readdirSync(path.join(root, 'the-one-that-was-set')), []);
  assert.strictEqual(fs.lstatSync(dir).mode & 0o777, 0o777, 'the folder at the name is the other one');
  assert.strictEqual(fs.lstatSync(file).mode & 0o7777, 0o600, 'the file in it is still the current user\'s alone to read');
  assert.strictEqual(fs.lstatSync(file).uid, process.getuid());
});

// --- the platform's own separators ------------------------------------------------------------------------------------------------------------------------------

test('POSIX: a backslash is a character of a name, not a separator — a folder named `plan\\` is that folder, and the one name that is checked is the name the file is made under', () => {
  const named = '/work/plan\\';
  const fsx = posixFs();
  createPrivateFile(named, 'plan.json', BYTES, posix(fsx));
  assert.deepStrictEqual(fsx.log[0], ['open', named, O.O_RDONLY | O.O_DIRECTORY | O.O_NOFOLLOW], 'the folder that is opened is the one named, backslash and all');
  assert.ok(fsx.log.some((call) => call[0] === 'lstat' && call[1] === named));
  assert.strictEqual(fsx.log.find((call) => call[0] === 'open' && call[2] === 'wx')[1], path.join(named, 'plan.json'));
  // A trailing slash is a separator there, and is dropped — for the check and for the file alike.
  const slashed = posixFs();
  createPrivateFile('/work/plan//', 'plan.json', BYTES, posix(slashed));
  assert.deepStrictEqual(slashed.log[0], ['open', '/work/plan', O.O_RDONLY | O.O_DIRECTORY | O.O_NOFOLLOW]);
  assert.strictEqual(slashed.log.find((call) => call[0] === 'open' && call[2] === 'wx')[1], path.join('/work/plan', 'plan.json'));
});

test('POSIX, the real file system: of two folders named `plan` and `plan\\`, the one that is named is the one made private and written in; the other is untouched', { skip: WINDOWS && 'a backslash cannot be in a name on Windows' }, () => {
  const root = makeTempDir('private-lockdown-');
  const plain = path.join(root, 'plan');
  const odd = path.join(root, 'plan\\');
  fs.mkdirSync(plain);
  fs.mkdirSync(odd);
  fs.chmodSync(plain, 0o755);
  fs.chmodSync(odd, 0o755);
  const file = createPrivateFile(odd, 'plan.json', BYTES);
  assert.strictEqual(path.dirname(file), odd);
  assert.strictEqual(fs.lstatSync(odd).mode & 0o7777, 0o700);
  assert.deepStrictEqual(fs.readdirSync(odd), ['plan.json']);
  assert.strictEqual(fs.lstatSync(plain).mode & 0o7777, 0o755, 'the folder without the backslash keeps its permissions');
  assert.deepStrictEqual(fs.readdirSync(plain), []);
});

test('POSIX: a folder made by makePrivateFolder is made by ONE exclusive, non-recursive mkdir and then set to 0700 through its handle, as a folder that was there is; a make that fails is the system\'s own error, and nothing follows it', () => {
  const fsx = posixFs();
  const made = [];
  fsx.mkdirSync = (...args) => { made.push(args); };
  const folder = makePrivateFolder(POSIX_DIR, posix(fsx));
  assert.deepStrictEqual(made, [[POSIX_DIR]], 'the name alone: no option makes it recursive');
  assert.strictEqual(fsx.state.mode & 0o7777, 0o700);
  assert.strictEqual(folder.dir, POSIX_DIR);
  const there = posixFs();
  there.mkdirSync = () => { throw systemError('EEXIST'); };
  assert.throws(() => makePrivateFolder(POSIX_DIR, posix(there)), (error) => error.code === 'EEXIST');
  assert.deepStrictEqual(there.log, [], 'nothing is opened or changed');
});
