'use strict';
// The earlier app-spec.json in the output folder, read through the host's `sources` port instead of the live folder: ONE confined
// capture of that one file (capturePriorSpec), and the prior-data readers readModelApp is handed over it (priorSnapshotReaders) —
// the same readers specFileReaders gives the command line over the file, answering from the capture alone, so nothing is read
// from the folder after the capture and nothing is read through a link.
//
// What the capture holds, as `state`:
//   'absent'   the host answered `missing`: there is no earlier spec, and the download keeps nothing from one;
//   'present'  its owned bytes (copied by takeSourceSnapshot / takeSourceRead), decoded as the command line decodes the file
//              (UTF-8 with replacement, a leading byte order mark kept, as fs.readFileSync(path, 'utf8') answers);
//   'unsafe'   the host refused it as a symbolic link, a hard link or a name that changed while it was read (sources.js);
//   'problem'  any other kind the host answered (`denied`, `too-large`, `not-a-file`): unreadable, said so where it is read.
// A host that answers neither the file nor a problem for it, or a shape the port contract refuses, is the host's defect and
// throws; so does a capture the host rejects. A handle is released on every exit, the read's failure included. `stopIfCancelled`
// (the run's: it throws once the run is cancelled) is asked before the snapshot and after each answer, so a cancel that came while
// the host answered starts nothing more — a handle is then released and not read.
//
// An APPROVED ACTIVATION DIFFERENCE from the command line's readers, for an 'unsafe' spec. The command line refuses such a file for
// its page keys (the WARNING "…could not be read (it is not a regular file with one name (link))…") but reads its authored
// languageCode and minimumPluginVersion floor THROUGH the link, at the pin probe before sign-in and at the late reads. These
// readers read nothing through it: they keep no page key (the same WARNING, its reason the host's kind), pin no languageCode and
// preserve no floor — the download goes on exactly as for an output folder with no earlier spec, an org language read included.
// Instead the first point that consults the spec reports ONE structured fact, right after the page-keys warning when the app has
// pages: { code: 'PRIOR_SPEC_UNSAFE_NOT_PRESERVED', notPreserved: ['languageCode', 'minimumPluginVersion'] } — no path, so a safe
// outcome may carry it; a command-line shim words it with the file's name. The final write's own replaceability check is not
// changed by this: it decides, as before, whether a linked spec may be replaced at all. Negative control: an ordinary earlier spec
// (one name, a regular file) preserves both values exactly as the command line's readers do, and reports no fact.

const { takeSourceSnapshot, takeSourceRead, MAX_SOURCE_BYTES } = require('../ports/sources.js');
const { UTF8_MODES, decodeUtf8 } = require('../support/utf8.js');
const { normalizeLanguageCode } = require('../contract/app-spec.js');
const { pageKeysRead } = require('./prior-spec.js');

const PRIOR_SPEC_PATH = 'app-spec.json';
const PRIOR_SPEC_UNSAFE_NOT_PRESERVED = 'PRIOR_SPEC_UNSAFE_NOT_PRESERVED';
const NOT_PRESERVED = Object.freeze(['languageCode', 'minimumPluginVersion']);
// The CEILING on the earlier spec's bytes for a LOCAL host's run, near what the command line's own read of the file allowed. It
// read the spec with fs.readFileSync(path, 'utf8'), which refuses a file whose byte length is at or above the longest string the
// runtime makes — 2^29 - 24 on 64-bit V8 — so the largest it read whole is one byte less. The engine cannot ask its runtime for
// that length, so this is a ceiling, not the cutoff: a Node host computes the exact bound from its own Node and passes it tighter
// (host/app-read-download.js PRIOR_MAX_BYTES). The hosting profile keeps the port's own bound (MAX_SOURCE_BYTES).
const LOCAL_PRIOR_SPEC_MAX_BYTES = 2 ** 29 - 24;

const hostDefect = (what) => new TypeError(`capturePriorSpec: the sources port ${what}`);
const portProblems = (taken, what) => {
  if (taken.problems.length) throw hostDefect(`answered ${what} the port contract refuses`);
  return taken.value;
};

// The capture's text, decoded ONCE per capture and shared by the pin (priorPinnedLanguageCode) and the readers: a run asks for both,
// and this decoder, written for a host with none of its own, builds a spec of many megabytes in pieces and then joins them, so
// each decode needs about twice the spec's size while it runs. Kept by the capture itself, under a key that is not enumerable (no
// listing, copy or comparison of a capture sees it), so it lives exactly as long as the capture, which the run holds anyway.
const TEXT = Symbol('prior spec text');

function captureOf(read) {
  const { bytes } = read;
  if (bytes) {
    let text;
    const decoded = () => (text === undefined ? (text = decodeUtf8(bytes, UTF8_MODES.REPLACE)) : text);
    return Object.freeze(Object.defineProperty({ state: 'present', bytes }, TEXT, { value: decoded }));
  }
  if (read.problem === 'missing') return Object.freeze({ state: 'absent' });
  return Object.freeze({ state: read.problem === 'unsafe' ? 'unsafe' : 'problem', kind: read.problem });
}

/**
 * The one capture of the earlier spec at the root of the folder `sources` grants (the output folder).
 * @param {{ snapshot: Function, form: 'files' | 'handle' }} sources the taken port (ports/sources.js takeSources)
 * @param {{ maxBytes?: number, stopIfCancelled?: () => void }} [options] TRUSTED: a tighter bound on the spec's bytes; the run's
 *   cancellation check
 * @returns {Promise<Readonly<{ state: 'absent' | 'present' | 'unsafe' | 'problem', bytes?: Uint8Array, kind?: string }>>}
 */
async function capturePriorSpec(sources, { maxBytes = MAX_SOURCE_BYTES, stopIfCancelled = () => {} } = {}) {
  stopIfCancelled();
  const answered = await sources.snapshot({ spec: PRIOR_SPEC_PATH, include: [], prefixes: [] });
  const snapshot = portProblems(takeSourceSnapshot(answered, { form: sources.form, maxFiles: 1, maxBytes }), 'a snapshot');
  if (snapshot.kind === 'handle') {
    try {
      stopIfCancelled();
      const read = await snapshot.read(PRIOR_SPEC_PATH);
      stopIfCancelled();
      return captureOf(portProblems(takeSourceRead(read, { maxBytes }), 'a read'));
    } finally {
      await snapshot.release();
    }
  }
  stopIfCancelled();
  const file = snapshot.files.find((entry) => entry.path === PRIOR_SPEC_PATH);
  if (file) return captureOf({ bytes: file.bytes });
  const problem = snapshot.problems.find((entry) => entry.path === PRIOR_SPEC_PATH);
  if (problem) return captureOf({ problem: problem.kind });
  throw hostDefect('answered neither the earlier spec nor a problem for it');
}

// A capture made by captureOf decodes once (TEXT); one made some other way, as a test may, is decoded each time it is asked.
const textOf = (capture) => (typeof capture[TEXT] === 'function' ? capture[TEXT]() : decodeUtf8(capture.bytes, UTF8_MODES.REPLACE));

/**
 * The prior-data readers over a capture (see the header): `pageKeys`, `exists`, `text` as specFileReaders answers them, and
 * `withheld()`, which answers the frozen fact once for an unsafe spec and null otherwise.
 */
function priorSnapshotReaders(capture) {
  let reported = false;
  // Decoded once (textOf): these readers ask for the text several times, and a spec of many megabytes takes a while to decode.
  const text = () => {
    if (capture.state === 'present') return textOf(capture);
    if (capture.state === 'absent') throw Object.assign(new Error('ENOENT: there is no earlier app-spec.json'), { code: 'ENOENT' });
    if (capture.state === 'unsafe') throw Object.assign(new Error('it is not a regular file with one name'), { code: 'UNSAFE_OUTPUT', reason: capture.kind });
    throw Object.assign(new Error(`the earlier app-spec.json could not be read (${capture.kind})`), { code: capture.kind });
  };
  return Object.freeze({
    pageKeys: (appUnique, { livePageIds } = {}) => pageKeysRead(text, appUnique, livePageIds),
    exists: () => capture.state === 'present' || capture.state === 'problem',
    text,
    withheld: () => {
      if (capture.state !== 'unsafe' || reported) return null;
      reported = true;
      return Object.freeze({ code: PRIOR_SPEC_UNSAFE_NOT_PRESERVED, notPreserved: NOT_PRESERVED });
    },
  });
}

// What the command line's pin probe (download-model-app.js readAuthoredLanguageCode) reads before sign-in, from the capture: the
// languageCode an ordinary earlier spec pins, or undefined — for no spec, an unreadable or malformed one, and an unsafe one alike.
// `decode`, TRUSTED: a host's own decoder of the bytes, answering what textOf answers (UTF-8 with replacement, a leading byte
// order mark kept), for a host that reads the pin before its run and holds the capture to the end: it decodes in one native call
// and keeps nothing, where textOf would build the text in JavaScript and keep it as long as the capture.
function priorPinnedLanguageCode(capture, { decode = textOf } = {}) {
  if (capture.state !== 'present') return undefined;
  try {
    const lcid = normalizeLanguageCode(JSON.parse(decode === textOf ? textOf(capture) : decode(capture.bytes)).languageCode);
    return lcid === null ? undefined : lcid;
  } catch {
    return undefined;
  }
}

// Hand the readers' withheld fact, when there is one still to report, to `say`: each point that consults the earlier spec calls
// this, so the first of them reports it and the rest find nothing. Readers without `withheld` (the command line's) report nothing.
function reportWithheld(prior, say) {
  if (!prior || typeof prior.withheld !== 'function') return;
  const fact = prior.withheld();
  if (fact) say(fact);
}

module.exports = {
  PRIOR_SPEC_PATH, PRIOR_SPEC_UNSAFE_NOT_PRESERVED, LOCAL_PRIOR_SPEC_MAX_BYTES, capturePriorSpec, priorSnapshotReaders, priorPinnedLanguageCode, reportWithheld,
};
