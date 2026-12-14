'use strict';

const PLAN_FOLDER = /^<app>\/\.data-fix\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SYSTEM32 = '<system-root>/System32/';

const matches = (probe, call, path) => probe?.[0] === call && probe[1] === path;
const tool = (probe, name) => matches(probe, 'statSync', SYSTEM32 + name);

// private-folder.js tries the full SID first and can reread once for its Windows alias. Each cacls read is guarded by two lstat
// calls to the same folder (LCL). Allow the observed second read only in the complete sequence before the file is opened:
//   W LCL [LCL] L LCL open   (existing folder; W = whoami)
//   I LCL [LCL] L W LCL open (new folder; I = icacls)
// A helper replacement adds a guard before its reread, so it must not match these sequences.
function retryEnd(probes, start) {
  const created = tool(probes[start], 'icacls.exe');
  if (!created && !tool(probes[start], 'whoami.exe')) return 0;
  const folder = probes[start + 1]?.[1];
  if (!PLAN_FOLDER.test(folder)) return 0;

  const look = (at) => matches(probes[at], 'lstatSync', folder);
  const read = (at) => look(at) && tool(probes[at + 1], 'cacls.exe') && look(at + 2);
  const last = start + (created ? 9 : 8);
  if (!read(start + 1) || !read(start + 4) || !look(start + 7) || !read(last)) return 0;
  if (created && !tool(probes[start + 8], 'whoami.exe')) return 0;

  const [call, path] = probes[last + 3] || [];
  const prefix = `${folder}/`;
  if (call !== 'openSync' || !path.startsWith(prefix) || !/^[^/]+$/.test(path.slice(prefix.length))) return 0;
  return last + 4;
}

// This is a comparison view only; the captured probes in the record stay as observed.
function comparableProbes(probes) {
  const result = [];
  for (let start = 0; start < probes.length;) {
    const end = retryEnd(probes, start);
    if (!end) {
      result.push(probes[start++]);
      continue;
    }
    result.push(...probes.slice(start, start + 4), ...probes.slice(start + 7, end));
    start = end;
  }
  return result;
}

module.exports = { comparableProbes };
