'use strict';

const PLAN_FOLDER = /^<app>\/\.data-fix\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SYSTEM32 = '<system-root>/System32/';

const matches = (probe, call, path) => probe?.[0] === call && probe[1] === path;
const tool = (probe, name) => matches(probe, 'statSync', SYSTEM32 + name);

// Each read in private-folder.js is guarded by two looks at the same folder (LCL). Allow the observed alias retry and, only
// after icacls, its single replacement guard and reread if neither spelling certified the new folder:
//   W LCL [LCL]       L LCL open   (existing folder; W = whoami)
//   I LCL [LCL]       L W LCL open (new folder; I = icacls)
//   I LCL [LCL L LCL] L W LCL open (new folder, needed exact ACL replacement)
// The brackets are the extra probes. Require the complete context through the open, and never elide probes after it.
function retryWindow(probes, start) {
  const created = tool(probes[start], 'icacls.exe');
  if (!created && !tool(probes[start], 'whoami.exe')) return null;
  const folder = probes[start + 1]?.[1];
  if (!PLAN_FOLDER.test(folder)) return null;

  const look = (at) => matches(probes[at], 'lstatSync', folder);
  const read = (at) => look(at) && tool(probes[at + 1], 'cacls.exe') && look(at + 2);
  if (!read(start + 1) || !read(start + 4)) return null;
  let kept = start + 7;
  if (created && look(kept) && read(kept + 1)) kept += 4;
  const last = kept + (created ? 2 : 1);
  if (!look(kept) || !read(last) || (created && !tool(probes[kept + 1], 'whoami.exe'))) return null;

  const [call, path] = probes[last + 3] || [];
  const prefix = `${folder}/`;
  if (call !== 'openSync' || !path.startsWith(prefix) || !/^[^/]+$/.test(path.slice(prefix.length))) return null;
  return { kept, end: last + 4 };
}

// This is a comparison view only; the captured probes in the record stay as observed.
function comparableProbes(probes) {
  const result = [];
  for (let start = 0; start < probes.length;) {
    const window = retryWindow(probes, start);
    if (!window) {
      result.push(probes[start++]);
      continue;
    }
    result.push(...probes.slice(start, start + 4), ...probes.slice(window.kept, window.end));
    start = window.end;
  }
  return result;
}

module.exports = { comparableProbes };
