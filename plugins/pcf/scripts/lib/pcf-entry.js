'use strict';
// What a command asks before it loads any module of its own: was the output guard's module loaded already?
//
// WHY. pcf-inventory.js, verify-pcf.js and pcf-push.js put a last step on stdout and stderr when they start
// (lib/pcf-report.js installLastStep): a wrapper of each stream's `write`. Every guard the command puts on later
// (host/output-redaction.js installStreamGuard — at the first token, or before the first program is started) wraps around that
// wrapper, so the step reads what the guards made of a write and nothing reads the text after it. That order is the point: a
// guard knows a token this process obtained WHOLE, and a step that read first would withhold the part of it that looks like a
// key and print the rest.
//
// The order holds only for guards put on AFTER the command started. One that is on a stream before — a host that loaded this
// plugin's guard and noted a token before running the command in its own process — would be beneath the step and read after
// it. It cannot be looked for on the stream: a guard marks its own wrapper, and a host's capture put on over it hides the mark;
// the list of tokens can be empty with both guards on. What can be known is whether the guard's MODULE is loaded — nothing can
// put its guards on without loading it — so that is what is asked, and it is asked FIRST: most of a command's own modules load
// the guard, and after the first of them the answer would always be yes. This module therefore loads nothing itself.
//
// A command that is told yes leaves both streams as they are: what it writes there is what it wrote before the step existed.
// That is deliberate even for a module that was loaded and never used — the uncertain case is treated as the unsafe one.
//
// LIMITS. The same module instance and an intact module cache are assumed: a guard from another copy of the module (another
// install of the plugin, or this file reached by a path that differs in letter case on Windows), or one whose cache entry was
// deleted, cannot be seen from here. See: https://nodejs.org/api/modules.html#requirecache

/**
 * Whether host/output-redaction.js — this plugin's copy, as a command of this plugin resolves it — is in the module cache.
 * Asking loads nothing: `require.resolve` only finds the file.
 * @returns {boolean}
 */
function guardLoadedBeforeEntry() {
  return require.cache[require.resolve('../host/output-redaction.js')] !== undefined;
}

module.exports = { guardLoadedBeforeEntry };
