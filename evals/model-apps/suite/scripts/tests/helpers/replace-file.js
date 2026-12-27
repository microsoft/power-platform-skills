'use strict';
// Another file put in the place of `file`, holding `bytes`: removed and made again, as another program would. Linux gives the new file the
// number of the one just removed, and stamps files with a clock that moves every few milliseconds, so two files made within one tick are alike
// in every mark. A real replacement comes later than that: the file is made again until its time is another. With `aside` the first file is moved
// there instead of removed: whoever holds it open still sees a file with one name.
const fs = require('node:fs');

function replaceFile(file, bytes, { aside } = {}) {
  const was = fs.lstatSync(file, { bigint: true }).mtimeNs;
  for (let n = 0; n < 500; n += 1) {
    if (aside && n === 0) fs.renameSync(file, aside);
    else fs.unlinkSync(file);
    fs.writeFileSync(file, bytes);
    if (fs.lstatSync(file, { bigint: true }).mtimeNs !== was) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
  }
  throw new Error(`the clock of the file system under ${file} did not move`);
}

module.exports = { replaceFile };
