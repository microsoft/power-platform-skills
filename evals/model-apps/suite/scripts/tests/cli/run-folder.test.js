'use strict'; // @test area=cli layer=unit kind=behaviour
// helpers/run-folder.js names a run's folder, and the plugin's temp folder, the same way whatever machine the run was on — the process pins
// (page-upload-pins, page-dispatch-pins, the page fault pins) record what a run printed, sent and touched through it, and a golden recorded
// on one platform must hold on the others. The platform and the folder's other spellings are handed in, so both shapes are tested here on
// any machine: POSIX (a temp folder reached through a link, /tmp -> /private/tmp and /var -> /private/var on macOS; the plugin's folder
// named with the user's uid) and Windows (a short 8.3 name that the real path writes out, either letter case of a drive, both separators,
// JSON's doubled backslash, a checkout on another drive).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runFolderNormaliser, runFolderRelative, slashRunPaths, withoutUid, workspacesLeftIn } = require('../helpers/run-folder.js');

const posix = (real) => ({ platform: 'linux', realpaths: [() => real] });
const darwin = (real) => ({ platform: 'darwin', realpaths: [() => real] });
const win32 = (real) => ({ platform: 'win32', realpaths: [() => real] });
const norm = (dir, deps) => { const toRun = runFolderNormaliser(dir, '<RUN>', deps); return (text) => withoutUid(slashRunPaths(toRun(text))); };

test('POSIX: the run folder is <RUN> as made and through the link it is reached by, the longer spelling first', () => {
  const tmp = norm('/tmp/x', posix('/private/tmp/x'));
  assert.equal(tmp('/private/tmp/x/page.tsx and /tmp/x/app/a.json'), '<RUN>/page.tsx and <RUN>/app/a.json');
  const dir = '/var/folders/ab/cd1234/T/model-apps-tests-AbC/page-upload-pins-XyZ/args-draft-false/work';
  const mac = norm(dir, darwin(`/private${dir}`));
  assert.equal(mac(`open '/private${dir}/prompt.txt'`), "open '<RUN>/prompt.txt'");
  assert.equal(mac(`${dir}/page.tsx`), '<RUN>/page.tsx');
  // Letter case counts on POSIX: a folder that differs from the run's only in case is another folder.
  assert.equal(mac(`${dir.toUpperCase()}/page.tsx`), `${dir.toUpperCase()}/page.tsx`);
});

test('POSIX: a path the run named is relative to the run folder in whichever spelling it used; outside it is null', () => {
  const dir = '/var/folders/ab/cd1234/T/model-apps-tests-AbC/page-upload-pins-XyZ/args-draft-false/work';
  const rel = runFolderRelative(dir, darwin(`/private${dir}`));
  // As recorded on a macOS runner before: '../../../../../../../../..<RUN>/prompt.txt'.
  assert.equal(rel(`/private${dir}/prompt.txt`), 'prompt.txt');
  assert.equal(rel(`${dir}/app/.maker-workspace/pages-contoso_review.lock`), 'app/.maker-workspace/pages-contoso_review.lock');
  assert.equal(rel(dir), '');
  assert.equal(rel(`${dir}2/page.tsx`), null, 'a sibling whose name starts with the folder\'s is not in it');
  assert.equal(rel('/private/var/folders/ab/cd1234/T/other/page.tsx'), null);
  assert.equal(rel(42), null);
  const tmp = runFolderRelative('/tmp/x', posix('/private/tmp/x'));
  assert.equal(tmp('/private/tmp/x/a/b.json'), 'a/b.json');
  assert.equal(tmp('/TMP/x/a/b.json'), null);
});

test('POSIX: the plugin\'s temp folder loses its -<uid> suffix, and nothing else that looks like it is touched', () => {
  assert.equal(withoutUid('/tmp/power-platform-skills-model-apps-501/genpage-4242-AbC123'), '/tmp/power-platform-skills-model-apps/genpage-4242-AbC123');
  assert.equal(withoutUid('/private/var/folders/ab/T/power-platform-skills-model-apps-1001'), '/private/var/folders/ab/T/power-platform-skills-model-apps');
  assert.equal(withoutUid('C:\\T\\power-platform-skills-model-apps\\genpage-4242-AbC123'), 'C:\\T\\power-platform-skills-model-apps\\genpage-4242-AbC123');
});

test('Windows: a short 8.3 name, its real path, either drive letter case, both separators and JSON\'s doubled backslash are all <RUN>', () => {
  const made = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\model-apps-tests-iA3\\page-upload-pins-QWD\\args-draft-false\\work';
  const real = made.replace('RUNNER~1', 'runneradmin');
  const n = norm(made, win32(real));
  assert.equal(n(`${real}\\.page.tsx.genpage-base.json`), '<RUN>/.page.tsx.genpage-base.json');
  assert.equal(n(`${made}\\page.tsx`), '<RUN>/page.tsx');
  assert.equal(n(JSON.stringify(`${real}\\app\\page.tsx`)), '"<RUN>/app/page.tsx"');
  assert.equal(n(`${real.replace(/\\/g, '/')}/app/page.tsx`), '<RUN>/app/page.tsx');
  assert.equal(n(`c${real.slice(1)}\\page.tsx`), '<RUN>/page.tsx');
  assert.equal(n(`${real.toUpperCase()}\\page.tsx`), '<RUN>/page.tsx');
  assert.equal(n('D:\\a\\other\\page.tsx'), 'D:\\a\\other\\page.tsx');
});

test('Windows: a path the run named through the real path is relative to the folder as made — no climb out of it, no drive letter', () => {
  const made = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\model-apps-tests-iA3\\page-upload-pins-QWD\\args-draft-false\\work';
  const real = made.replace('RUNNER~1', 'runneradmin');
  const rel = runFolderRelative(made, win32(real));
  // As recorded on a Windows runner before: '../../../../../../../../runneradmin/AppData/Local/Temp/.../work/.page.tsx.genpage-base.json'.
  assert.equal(rel(`${real}\\.page.tsx.genpage-base.json`), '.page.tsx.genpage-base.json');
  assert.equal(rel(`${made}\\app\\.maker-workspace\\app-build.lock`), 'app/.maker-workspace/app-build.lock');
  assert.equal(rel(`c${real.slice(1)}\\page.tsx`), 'page.tsx');
  assert.equal(rel(`${real.replace(/\\/g, '/')}/app/x.json`), 'app/x.json');
  assert.equal(rel(made), '');
  assert.equal(rel(`${real}2\\page.tsx`), null);
  assert.equal(rel('D:\\a\\_temp\\args-draft-false\\work\\page.tsx'), null, 'the same folder names on another drive are another folder');
});

test('Windows: a run folder on another drive than the checkout is <RUN> in either letter case and separator', () => {
  const dir = 'D:\\a\\_temp\\model-apps-tests-x\\page-dispatch-pins-y\\script-upload-create\\work';
  const n = norm(dir, win32(dir));
  assert.equal(n(`${dir}\\page.tsx and d${dir.slice(1).replace(/\\/g, '/')}/app`), '<RUN>/page.tsx and <RUN>/app');
  assert.equal(runFolderRelative(dir, win32(dir))(`d${dir.slice(1)}\\app\\page.tsx`), 'app/page.tsx');
});

test('a spelling that cannot be read is the folder as made', () => {
  const gone = () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); };
  assert.equal(runFolderNormaliser('/tmp/x', '<RUN>', { platform: 'linux', realpaths: [gone] })('/tmp/x/a'), '<RUN>/a');
  assert.equal(runFolderRelative('/tmp/x', { platform: 'linux', realpaths: [gone] })('/tmp/x/a'), 'a');
});

test('the workspaces a run left are counted in the plugin\'s temp folder by its name on either platform', (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'run-folder-test-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const tmpOf = (name, entries) => {
    const tmp = fs.mkdtempSync(path.join(scratch, 'tmp-'));
    if (name) for (const e of entries) fs.mkdirSync(path.join(tmp, name, e), { recursive: true });
    return tmp;
  };
  assert.equal(workspacesLeftIn(path.join(scratch, 'not-there')), 0);
  assert.equal(workspacesLeftIn(tmpOf(null)), 0);
  // POSIX: `<temp>/power-platform-skills-model-apps-<uid>` — the name an exact match on the Windows name read as no folder at all.
  assert.equal(workspacesLeftIn(tmpOf('power-platform-skills-model-apps-501', ['genpage-4242-AbC123', 'genpage-4242-DeF456'])), 2);
  assert.equal(workspacesLeftIn(tmpOf('power-platform-skills-model-apps', ['genpage-4242-AbC123'])), 1);
  const decoys = tmpOf('power-platform-skills-model-apps-old', ['genpage-1-a']);
  fs.mkdirSync(path.join(decoys, 'power-platform-skills-model-apps-501.removing'));
  assert.equal(workspacesLeftIn(decoys), 0, 'a name that only starts like the plugin\'s folder is not it');
  const both = tmpOf('power-platform-skills-model-apps', ['genpage-1-a']);
  fs.mkdirSync(path.join(both, 'power-platform-skills-model-apps-501'));
  assert.throws(() => workspacesLeftIn(both), /more than one plugin temp folder/);
});
