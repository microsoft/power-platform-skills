'use strict';
// Whether a replay's trace is its recording, where the platform moves the replay's seeded byte stream.
//
// The hex of a hidden sibling's name, `.<pid>.<8 hex>.tmp` once masked (lib/safe-fs.js, host/node/page-tree-swap.js), is four bytes
// of the replay's seeded byte stream (replay-determinism.js), so it says where in that stream the run was. Off Windows the stream is
// three bytes behind the Windows recordings from the first temp workspace on: on Windows a run holds the plugin's temp folder while it
// judges it, and names the hold with three random bytes (lib/temp-workspace.js holdParent), where POSIX makes no hold. No hold is in
// a trace, but every name drawn after one differs, e.g.
//   recorded (Windows)  file write download/.download-pages.<pid>.0f2259de.tmp/.pages-replace.<pid>.75c91629.tmp/new/<page>/page.tsx #…
//   replayed (POSIX)    file write download/.download-pages.<pid>.eedee40f.tmp/.pages-replace.<pid>.2259de75.tmp/new/<page>/page.tsx #…
// So off Windows each such hex is named by the order it first appears in (<seeded1>, <seeded2>, …): a name made again, or two names
// that are one, still differ; only the stream position is not compared. On Windows the trace is compared byte for byte.
const SEEDED_NAME = /(?<=\.<pid>\.)[0-9a-f]{8}(?=\.tmp(?![0-9A-Za-z]))/g;

function seededNamesInOrder(text) {
  const seen = new Map();
  return String(text).replace(SEEDED_NAME, (hex) => {
    if (!seen.has(hex)) seen.set(hex, `<seeded${seen.size + 1}>`);
    return seen.get(hex);
  });
}

function isRecordedTrace(recorded, replayed, platform = process.platform) {
  if (recorded === replayed) return true;
  return platform !== 'win32' && seededNamesInOrder(recorded) === seededNamesInOrder(replayed);
}

module.exports = { isRecordedTrace, seededNamesInOrder };
