'use strict';

const PLAN_FOLDER = /^<app>\/\.data-fix\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const CACLS = '<system-root>/System32/cacls.exe';

// private-folder.js guards each Windows ACL read with lstat before and after. Depending on the inherited ACL and how Windows
// spells its SID, the same private write can take another read-back or look at the folder again. Compare one guarded read per
// uninterrupted run on that plan folder. A different folder, identity lookup, ACL write, or any file I/O still breaks the run.
// Both sides use this comparison view; the captured probes in the record stay as observed.
function comparableProbes(probes) {
  const result = [];
  for (let start = 0; start < probes.length;) {
    const [call, folder] = probes[start];
    if (call !== 'lstatSync' || !PLAN_FOLDER.test(folder)) {
      result.push(probes[start++]);
      continue;
    }

    const looksAtFolder = (probe) => probe?.[0] === 'lstatSync' && probe[1] === folder;
    let acl;
    let end = start + 1;
    while (end < probes.length) {
      const [op, target] = probes[end];
      if (looksAtFolder(probes[end])) {
        end++;
      } else if (op === 'statSync' && target === CACLS && looksAtFolder(probes[end + 1])) {
        acl = probes[end];
        end += 2;
      } else break;
    }
    if (acl) result.push(probes[start], acl, probes[end - 1]);
    else result.push(...probes.slice(start, end));
    start = end;
  }
  return result;
}

module.exports = { comparableProbes };
