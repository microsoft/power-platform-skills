'use strict';

/**
 * Mask the PID only where a run uses it. Treating every delimited number as a PID rewrites fixed GUIDs when a group happens to
 * match, e.g. `00000000-0000-4000-8000-000000000003` with PID 8000. The sites are:
 *   - `{"pid":1234}` and `pid=1234` (lock and owner records);
 *   - `<name>.<pid>.<suffix>.tmp` in one segment (atomic writes), and `<file>.tmp.<pid>.<n>` (telemetry region cache);
 *   - `<prefix><pid>-<6 characters>` (workspaces and holds), and the `cleared-<pid>-`, `access-list-<pid>-`,
 *     `access-list-probe-<pid>-` and `skills-acl-<pid>-` names (snapshots and private folder checks);
 *   - `/proc/<pid>/stat` (host/process-owner.js reads the process's start time on Linux).
 */
function pidSites(pid) {
  const id = String(pid);
  if (!/^\d+$/.test(id)) throw new Error(`trace-pid: a process id is digits, got ${JSON.stringify(pid)}`);
  return new RegExp([
    `(["']?pid["']?\\s*[:=]\\s*)${id}\\b`,
    `(?<=\\.)${id}(?=\\.[^\\s/\\\\"']*\\.tmp(?![0-9A-Za-z]))`,
    `(?<=\\.tmp\\.)${id}(?=\\.\\d)`,
    `(?<=[0-9A-Za-z]-)${id}(?=-[0-9A-Za-z]{6}(?![0-9A-Za-z]))`,
    `(?<=(?:cleared|access-list|access-list-probe|skills-acl)-)${id}(?=-)`,
    `(?<=^/proc/)${id}(?=/stat$)`,
  ].join('|'), 'g');
}

function tracePidMasker(pid) {
  const pattern = pidSites(pid);
  return (text) => text.replace(pattern, (_, label) => (label ? `${label}<pid>` : '<pid>'));
}

module.exports = { tracePidMasker };
