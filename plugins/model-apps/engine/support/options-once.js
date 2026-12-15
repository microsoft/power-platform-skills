'use strict';
// A caller's options, read ONCE. Each named option is read a single time, in the order named, into a fresh object of plain data
// properties that the module may then read as often as it needs. The caller's object is never written to, extended or read again,
// so an options bag that is frozen, sealed, without a prototype or behind getters works as a plain one does — the way a function
// that destructures its parameter once treats it. An inherited option is read like an own one, and a missing one is undefined.
// `names` are fixed by the calling module (never a caller's key), so no name can be `__proto__`.
//
//   const options = optionsOnce(args, ['sdk', 'spec', 'sleep']);

function optionsOnce(args, names) {
  const once = {};
  for (const name of names) once[name] = args[name];
  return once;
}

module.exports = { optionsOnce };
