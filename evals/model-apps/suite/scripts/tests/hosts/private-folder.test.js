'use strict'; // @test area=hosts layer=entry kind=behaviour
// A folder, and a file in it, that only the current user can use (host/private-folder.js): the settings copy the pac import fallback is given holds values the maker has not shared, and a temporary folder is
// the least private place there is — what it grants is inherited by everything made inside it. Here: what is read of the one line `whoami /user` prints, and the POSIX route — with a stand-in for the
// file system, for the cases a real one will not give on demand, and with the real one (permission bits). The Windows route is in private-folder-lockdown.test.js, and with the real import in
// solution-settings-snapshot.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPrivateFile, lockDownFolder, parseUserSid } = require('../../../../../../plugins/model-apps/scripts/host/private-folder.js');

const SID = 'S-1-12-1-1111111111-2222222222-3333333333-4444444444';
const WINDOWS = process.platform === 'win32';
const BYTES = Buffer.from('{"EnvironmentVariables":[{"SchemaName":"new_Secret","Value":"synthetic-private-value"}]}');

const dirs = [];
function folder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'private-folder-test-'));
  dirs.push(dir);
  return dir;
}
test.after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
// A refusal is the module's own error, with a reason that names no path and no value.
const refused = (fn) => (error) => error.code === 'PRIVATE_FOLDER' && typeof error.reason === 'string' && !/[()]/.test(error.reason) && fn(error);

// --- reading what the tools print --------------------------------------------------------------------------------------------------------------------

test('the SID is the last field of the one CSV line `whoami /user /fo csv /nh` prints — a domain account, a local one, an Azure AD one, a name with quotes in it', () => {
  assert.strictEqual(parseUserSid(`"contoso\\maker","${SID}"\r\n`), SID);
  assert.strictEqual(parseUserSid('"DESKTOP-ABC123\\maker","S-1-5-21-1111111111-2222222222-3333333333-1001"'), 'S-1-5-21-1111111111-2222222222-3333333333-1001');
  assert.strictEqual(parseUserSid('"NT AUTHORITY\\SYSTEM","S-1-5-18"\n'), 'S-1-5-18');
  assert.strictEqual(parseUserSid('"CONTOSO\\the ""quoted"" one","S-1-5-21-1-2-3-500"'), 'S-1-5-21-1-2-3-500', 'a quote in the name is doubled, as CSV writes it');
});

test('anything else is no SID — empty output, a header, two lines, a third column, a SID that is not one, text around it', () => {
  for (const output of ['', '\r\n', '"UserName","SID"', `"a\\b","${SID}"\n"c\\d","${SID}"`, `"a\\b","${SID}","extra"`, '"a\\b","S-1-"', '"a\\b","S-2-5-21-1"', '"a\\b","not-a-sid"', `x "a\\b","${SID}"`, `"a\\b","${SID}" y`, undefined, null]) {
    assert.strictEqual(parseUserSid(output), null, JSON.stringify(output));
  }
});

// --- POSIX ---------------------------------------------------------------------------------------------------------------------------------------------

const POSIX_O = { O_RDONLY: 0, O_DIRECTORY: 0o200000, O_NOFOLLOW: 0o400000 };
const FOLDER_FLAGS = POSIX_O.O_RDONLY | POSIX_O.O_DIRECTORY | POSIX_O.O_NOFOLLOW;
function fakeFs({ dirMode = 0o700, chmodKeeps = false, fileMode = 0o600, fchmodKeeps = false, uid = 1000, fileUid = uid, isLink = false, nlink = 1, openError } = {}) {
  const log = [];
  const state = { dirMode, fileMode, written: null };
  const dirStat = () => ({ isSymbolicLink: () => false, isDirectory: () => true, mode: 0o040000 | state.dirMode, uid, dev: 5, ino: 11 });
  return {
    constants: POSIX_O,
    log,
    state,
    lstatSync: (target) => { log.push(['lstat', target]); return dirStat(); },
    openSync: (target, flags, mode) => {
      if (typeof flags === 'number') {
        log.push(['open', target, flags]);
        if (isLink) throw Object.assign(new Error('ELOOP: too many symbolic links encountered'), { code: 'ELOOP' });
        return 40;
      }
      log.push(['open', target, flags, mode.toString(8)]);
      if (openError) throw openError;
      return 77;
    },
    fchmodSync: (fd, mode) => {
      log.push(['fchmod', fd, mode.toString(8)]);
      if (fd === 40) { if (!chmodKeeps) state.dirMode = mode; } else if (!fchmodKeeps) state.fileMode = mode;
    },
    fstatSync: (fd) => { log.push(['fstat', fd]); return fd === 40 ? dirStat() : { isFile: () => true, mode: 0o100000 | state.fileMode, uid: fileUid, nlink }; },
    writeFileSync: (fd, bytes) => { log.push(['write', fd]); state.written = Buffer.from(bytes); },
    closeSync: (fd) => { log.push(['close', fd]); },
  };
}
const POSIX = (fsx, extra = {}) => ({ platform: 'linux', fs: fsx, getuid: () => 1000, ...extra });
const POSIX_DIR = path.join(path.sep, 'tmp', 'solution-settings-AbC123');

test('POSIX: the folder is set to 0700 and the file is created exclusively as 0600 and set to 0600, each read back — the folder before the file exists, the file before its bytes', () => {
  const fsx = fakeFs();
  const file = createPrivateFile(POSIX_DIR, 'settings.json', BYTES, POSIX(fsx));
  assert.strictEqual(file, path.join(POSIX_DIR, 'settings.json'));
  assert.deepStrictEqual(fsx.log, [
    ['open', POSIX_DIR, FOLDER_FLAGS],
    ['fstat', 40],
    ['fchmod', 40, '700'],
    ['fstat', 40],
    ['lstat', POSIX_DIR],
    ['close', 40],
    ['open', file, 'wx', '600'],
    ['fchmod', 77, '600'],
    ['fstat', 77],
    ['write', 77],
    ['close', 77],
  ]);
  assert.ok(fsx.state.written.equals(BYTES));
});

test('POSIX: whatever the folder and the file turn out to be after they were set — wrong bits, somebody else\'s, a link, a second name — is refused with nothing written, and the descriptor is closed', () => {
  const cases = [
    ['a mount that ignores chmod: the folder is 0755', { dirMode: 0o755, chmodKeeps: true }, /folder's permissions are not 0700/, false],
    ['the folder belongs to another user', { uid: 0 }, /folder is not the current user's/, false],
    ['the folder is a link', { isLink: true }, /not a plain folder/, false],
    ['the file keeps the bits it was made with', { fileMode: 0o644, fchmodKeeps: true }, /file's permissions are not 0600/, true],
    ['the file belongs to another user', { fileUid: 0 }, /file is not the current user's/, true],
    ['the file has another name', { nlink: 2 }, /file has another name/, true],
  ];
  for (const [what, options, reason, opened] of cases) {
    const fsx = fakeFs(options);
    assert.throws(() => createPrivateFile(POSIX_DIR, 'settings.json', BYTES, POSIX(fsx)), refused((error) => reason.test(error.reason)), what);
    assert.strictEqual(fsx.state.written, null, `${what}: nothing was written`);
    assert.strictEqual(fsx.log.some((entry) => entry[0] === 'open' && entry[2] === 'wx'), opened, `${what}: the file is made only after the folder passed`);
    assert.strictEqual(fsx.log.some((entry) => entry[0] === 'close' && entry[1] === 77), opened, `${what}: the descriptor that was opened is closed`);
    assert.strictEqual(fsx.log.filter((entry) => entry[0] === 'open' && entry[1] === POSIX_DIR && !options.isLink).length, fsx.log.filter((entry) => entry[0] === 'close' && entry[1] === 40).length, `${what}: and so is the folder's`);
  }
});

test('POSIX: a link in the folder\'s place is refused BEFORE anything is changed — by the open itself, which does not follow one: a chmod by name would change the permissions of what it points at', () => {
  const fsx = fakeFs({ isLink: true });
  assert.throws(() => lockDownFolder(POSIX_DIR, POSIX(fsx)), refused(() => true));
  assert.deepStrictEqual(fsx.log, [['open', POSIX_DIR, FOLDER_FLAGS]]);
});

test('POSIX: a name that is already there is not written through — a failure of the system, with its code — and where the system cannot say who the current user is the folder is refused: its owner cannot be checked', () => {
  const exists = Object.assign(new Error('EEXIST: file already exists'), { code: 'EEXIST' });
  const fsx = fakeFs({ openError: exists });
  assert.throws(() => createPrivateFile(POSIX_DIR, 'settings.json', BYTES, POSIX(fsx)), (error) => error === exists);
  assert.strictEqual(fsx.state.written, null);
  const noIds = fakeFs({ uid: 0, fileUid: 0 });
  assert.throws(() => createPrivateFile(POSIX_DIR, 'settings.json', BYTES, { platform: 'linux', fs: noIds, getuid: undefined }), refused((error) => /owner cannot be checked/.test(error.reason)));
  assert.strictEqual(noIds.state.written, null);
});

test('POSIX: with the real file system — a folder made 0777, a file made under a hostile umask — the folder is 0700 and the file 0600, owned by the current user, and holds exactly the bytes', { skip: WINDOWS && 'Windows has no permission bits to read' }, (t) => {
  const old = process.umask(0o277);
  t.after(() => process.umask(old));
  const dir = folder();
  fs.chmodSync(dir, 0o777);
  const file = createPrivateFile(dir, 'settings.json', BYTES);
  const [f, d] = [fs.lstatSync(file), fs.lstatSync(dir)];
  assert.deepStrictEqual([f.mode & 0o777, d.mode & 0o777], [0o600, 0o700]);
  assert.deepStrictEqual([f.uid, d.uid], [process.getuid(), process.getuid()]);
  assert.ok(fs.readFileSync(file).equals(BYTES));
  assert.throws(() => createPrivateFile(dir, 'settings.json', BYTES), (error) => error.code === 'EEXIST', 'and a second file by that name is refused');
});
