'use strict';
// plan-app-promotion.js's flags as the promotion.plan operation's input, and the input's files read ahead of the throwaway folders —
// the script's own mapping and order, kept out of the entry script so it stays flags in, one call, the answer out.

// The flags as the operation's input, read as before: settings and requirements count when truthy, a switch only when `true`. A value
// of another type maps to one refused in the same words: a non-string app is a missing one, a mode an unknown one, a file an unreadable one.
// Each flag is read as often and in the order it always was (a caller's bag can be backed by getters): package, app, mode, settings,
// requirements, the switches.
function inputOf(flags) {
  const pkg = flags.package;
  const app = flags.app;
  const mode = flags.mode;
  const settings = flags.settings ? flags.settings : undefined;
  const requirements = flags.requirements ? flags.requirements : undefined;
  const named = (key, value) => (value ? { [key]: typeof value === 'string' ? value : '' } : {});
  return {
    ...(typeof pkg === 'string' ? { package: pkg } : {}),
    ...(typeof app === 'string' ? { app } : {}),
    ...(mode !== undefined ? { mode: typeof mode === 'string' ? mode : '' } : {}),
    ...named('settings', settings),
    ...named('requirements', requirements),
    acknowledgeNonAtomicImport: flags['acknowledge-non-atomic-import'] === true,
    overwriteUnmanagedCustomizations: flags['overwrite-unmanaged-customizations'] === true,
    publishWorkflows: flags['publish-workflows'] === true,
    publishApp: flags['publish-app'] === true,
  };
}

// The input's files, read once and in the operation's order (package, settings, requirements) BEFORE the throwaway folders exist: the
// script always read them first, so a missing or malformed file is refused with no folder made. The operation then reads them through
// a port that replays these reads — the same bytes, or the same error — so its refusals are its own. `refusesEarly` says the operation
// will refuse its input on a file before it reaches either environment.
function preReadFiles(files, input) {
  const reads = new Map();
  const read = (method, file) => {
    const key = `${method}:${file}`;
    if (!reads.has(key)) {
      try {
        reads.set(key, { value: files[method](file) });
      } catch (error) {
        reads.set(key, { error });
      }
    }
    const done = reads.get(key);
    if (done.error) throw done.error;
    return done.value;
  };
  const readable = (file) => {
    try {
      JSON.parse(read('readText', file).replace(/^\uFEFF/, ''));
      return true;
    } catch {
      return false;
    }
  };
  let refusesEarly = typeof input.package !== 'string';
  if (!refusesEarly) {
    try {
      read('readBytes', input.package);
    } catch {
      refusesEarly = true;
    }
  }
  if (!refusesEarly && input.settings !== undefined) refusesEarly = !readable(input.settings);
  if (!refusesEarly && input.requirements !== undefined) refusesEarly = !readable(input.requirements);
  return { refusesEarly, port: { readBytes: (file) => read('readBytes', file), readText: (file) => read('readText', file) } };
}

module.exports = { inputOf, preReadFiles };
