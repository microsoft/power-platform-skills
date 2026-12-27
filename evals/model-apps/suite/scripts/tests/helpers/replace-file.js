'use strict';
// Another file put in the place of `file`, holding `bytes`. It is made beside the first and then given its name, so the two have their own numbers
// on every system: Linux gives a file made after the first was removed the first one's number. Linux also stamps files with a clock that moves
// every few milliseconds, so two files written within one tick are alike in every time; a real replacement comes later, so the new file is
// written again, while the first is still there, until its time is another. With `aside` the first file is moved there instead of being replaced: whoever
// holds it open still sees a file with one name.
const fs = require('node:fs');

function replaceFile(file, bytes, { aside } = {}) {
  const was = fs.lstatSync(file, { bigint: true }).mtimeNs;
  const next = `${file}.new`;
  for (let n = 0; n < 500; n += 1) {
    fs.writeFileSync(next, bytes);
    if (fs.lstatSync(next, { bigint: true }).mtimeNs !== was) {
      if (aside) fs.renameSync(file, aside);
      fs.renameSync(next, file);
      return;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
  }
  throw new Error(`the clock of the file system under ${file} did not move`);
}

module.exports = { replaceFile };
