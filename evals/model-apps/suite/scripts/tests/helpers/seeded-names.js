'use strict';
// Whether a replay's trace is its recording, where the machine moves the replay's seeded byte stream.
//
// The hex of a hidden sibling's name, `.<pid>.<8 hex>.tmp` once masked (host/safe-fs.js, host/node/page-tree-swap.js), is four bytes
// of the replay's seeded byte stream (replay-determinism.js), so it says where in that stream the run was. That position also counts
// bytes drawn for things no trace shows, in the plugin's temp folder (host/temp-workspace.js), which the machine decides:
//   - a hold: on Windows a run holds the plugin's temp folder while it judges it, and names the hold with three random bytes
//     (holdParent), where POSIX makes no hold — off Windows the stream is three bytes behind the Windows recordings;
//   - an access list: on Windows a run that finds the plugin's temp folder gone makes it again and reads its access list back through a
//     file named with six random bytes (host/windows-folder-acl.js readDacl). The folder is shared by every process of the user, and a
//     process that ends with nothing in it removes it (prune) — so on a runner where test files run side by side, another file's end
//     between two replays makes the next one draw six bytes more than the recording (seen on a Windows runner; a process removing the
//     empty folder in a loop moves every replay's names locally), and a folder that cannot be made at all moves them back.
// No hold or access-list file is in a trace, but every name drawn after one differs, e.g.
//   recorded (Windows)       file write download/.download-pages.<pid>.0f2259de.tmp/.pages-replace.<pid>.75c91629.tmp/new/<page>/page.tsx #…
//   replayed (POSIX)         file write download/.download-pages.<pid>.eedee40f.tmp/.pages-replace.<pid>.2259de75.tmp/new/<page>/page.tsx #…
//   replayed (folder made)   file write download/.download-pages.<pid>.16294e59.tmp/.pages-replace.<pid>.190b92d3.tmp/new/<page>/page.tsx #…
// So each such hex is named by the order it first appears in (<seeded1>, <seeded2>, …), on every system: a name made again, or two
// names that are one, still differ, and so does every other byte of the trace; only the stream position — how many bytes the machine's
// temp folder took before the name was drawn — is not compared.
// The machine also decides whether a rename meets a brief Windows lock that the product waits out. That is settled before the text is
// made, from the replay's structured events (replay-trace.js foldRetriedRenames, applied by replay-lifecycle.js), not here: a path in
// the text is unquoted, so the text cannot tell a refused attempt from a move whose path reads like one.
// The comparison is exact about every other byte, a carriage return included: a recording checked out with CRLF line ends (git's
// autocrlf) is made LF where it is read from disk (replay-lifecycle.js readRecording and readSidecar, record-schedule-replays.js norm),
// not here, so two traces that differ only in a CR still differ.

const SEEDED_NAME = /(?<=\.<pid>\.)[0-9a-f]{8}(?=\.tmp(?![0-9A-Za-z]))/g;

function seededNamesInOrder(text) {
  const seen = new Map();
  return String(text).replace(SEEDED_NAME, (hex) => {
    if (!seen.has(hex)) seen.set(hex, `<seeded${seen.size + 1}>`);
    return seen.get(hex);
  });
}

function isRecordedTrace(recorded, replayed) {
  return recorded === replayed || seededNamesInOrder(recorded) === seededNamesInOrder(replayed);
}

module.exports = { isRecordedTrace, seededNamesInOrder };
