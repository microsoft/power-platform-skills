'use strict'; // @test area=support layer=unit kind=behaviour
// helpers/remove-tree.js: a folder that refuses its removal for a moment on Windows is asked again as a whole, because Node 20 and 22's own
// retry does not reach a folder inside it; anything else, and any refusal off Windows, is thrown at once.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { removeTreeSync } = require('../helpers/remove-tree.js');

// fs.rmSync answering `codes` in turn, then removing for real: what a held `run\app` inside the folder makes rm answer on Node 20 and 22.
function refusing(t, codes) {
  const real = fs.rmSync;
  let asked = 0;
  t.mock.method(fs, 'rmSync', function rmSync(...args) {
    asked += 1;
    const code = codes.shift();
    if (code) throw Object.assign(new Error(`${code}: resource busy or locked, rmdir '${path.join(String(args[0]), 'run', 'app')}'`), { code });
    return real.apply(fs, args);
  });
  return () => asked;
}

function folderWithAFile() {
  const dir = path.join(makeTempDir('remove-tree-'), 'run');
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app', 'page.tsx'), 'x');
  return dir;
}

test('a folder refused for a moment is removed once it is let go on Windows, and the refusal is thrown at once elsewhere', (t) => {
  const dir = folderWithAFile();
  const asked = refusing(t, ['EBUSY', 'EPERM', 'ENOTEMPTY']);
  if (process.platform === 'win32') {
    removeTreeSync(dir);
    assert.equal(fs.existsSync(dir), false);
    assert.equal(asked(), 4);
  } else {
    assert.throws(() => removeTreeSync(dir), { code: 'EBUSY' });
    assert.equal(asked(), 1);
  }
});

test('a refusal that is not of the moment is thrown at once, and a folder held for longer still fails', (t) => {
  const dir = folderWithAFile();
  const asked = refusing(t, ['EACCES']);
  assert.throws(() => removeTreeSync(dir), { code: 'EACCES' });
  assert.equal(asked(), 1);
  if (process.platform !== 'win32') return;
  const held = refusing(t, Array(20).fill('EBUSY'));
  assert.throws(() => removeTreeSync(dir), { code: 'EBUSY' });
  assert.equal(held(), 11);
});
